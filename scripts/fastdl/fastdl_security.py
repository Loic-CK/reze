import contextlib
import errno
import ipaddress
import json
import os
import re
import stat
import threading
import time
import urllib.parse


ALLOWED_TOP_DIRS = frozenset({"maps", "models", "sound", "sprites", "gfx", "overviews"})
ALLOWED_EXTENSIONS = frozenset({
    ".bsp", ".res", ".txt", ".wad", ".mdl",
    ".wav", ".mp3", ".spr", ".tga", ".bmp",
})
MAX_FASTDL_RELPATH_LEN = 256
MAX_FASTDL_PATH_PARTS = 8
MAX_SESSION_FILE_BYTES = 512 * 1024
MAX_BRIDGE_RESPONSE_BYTES = 256 * 1024
MAX_WEBHOOK_SECRET_BYTES = 16 * 1024
STALE_BRIDGE_FILE_TTL_SEC = 60.0
_MAX_QUERY_UNQUOTE_ROUNDS = 5

# RPG web sessions are minted by the game server as 24-64 lowercase hex chars.
TOKEN_RE = re.compile(r"^[0-9a-f]{24,64}$")

# Session tokens carried in query strings must never land in access logs.
_SENSITIVE_QUERY_KEYS = frozenset({"t", "token"})
_REDACT_FALLBACK_RE = re.compile(r"([?&;][^?=&;\s#]+=)[^&\s#;]+")


def _is_sensitive_query_key(key: str) -> bool:
    """Return True if a decoded query key (even multi-encoded) is a session token."""
    candidate = str(key or "").strip().lower()
    if candidate in _SENSITIVE_QUERY_KEYS:
        return True
    current = candidate
    for _ in range(_MAX_QUERY_UNQUOTE_ROUNDS):
        unquoted = urllib.parse.unquote_plus(current).strip().lower()
        if unquoted in _SENSITIVE_QUERY_KEYS:
            return True
        if unquoted == current:
            break
        current = unquoted
    return False


def _redact_query_target(target: str) -> str:
    """Redact sensitive token query parameters from a request target string."""
    if not target or ("?" not in target and "=" not in target):
        return target
    try:
        parsed = urllib.parse.urlsplit(target)
    except ValueError:
        return _REDACT_FALLBACK_RE.sub(r"\1REDACTED", target)
    query = parsed.query
    if not query:
        return target
    if ";" in query:
        return _REDACT_FALLBACK_RE.sub(r"\1REDACTED", target)
    try:
        pairs = urllib.parse.parse_qsl(query, keep_blank_values=True)
    except ValueError:
        return _REDACT_FALLBACK_RE.sub(r"\1REDACTED", target)
    if not pairs and "=" in query:
        return _REDACT_FALLBACK_RE.sub(r"\1REDACTED", target)
    redacted_pairs = [
        (k, "REDACTED" if _is_sensitive_query_key(k) else v)
        for k, v in pairs
    ]
    new_query = urllib.parse.urlencode(redacted_pairs, doseq=True)
    return urllib.parse.urlunsplit(
        (parsed.scheme, parsed.netloc, parsed.path, new_query, parsed.fragment)
    )


def redact_request_line(request_line: str) -> str:
    """Redact session tokens (?t=, ?token=, percent-encoded/mixed-case) from a request line."""
    line = str(request_line or "")
    parts = line.split(" ")
    return " ".join(
        _redact_query_target(part) if ("?" in part or "=" in part) else part
        for part in parts
    )

RPG_ACTIONS = frozenset({"allocate", "refund", "respec", "register", "login", "refresh"})

# Credential material that must never leave the server over HTTP.
RPG_SENSITIVE_KEYS = frozenset({"salt", "passHash", "tokenHashes"})

RPG_WEB_ASSETS = frozenset({
    "core.js",
    "state-api.js",
    "tree-emblems.js",
    "tree-paths.js",
    "profile.js",
    "tree-render.js",
    "tree-interaction.js",
    "tree-inspector.js",
    "features.js",
    "settings.js",
    "chrome.css",
    "skill-tree.css",
    "panels.css",
    "responsive.css",
})


def _sanitize_snapshot(snap):
    """Recursively strip credential fields (salt/passHash/tokenHashes) from a snapshot."""
    if isinstance(snap, dict):
        return {k: _sanitize_snapshot(v) for k, v in snap.items() if k not in RPG_SENSITIVE_KEYS}
    if isinstance(snap, list):
        return [_sanitize_snapshot(v) for v in snap]
    return snap


def open_regular_file_nofollow(path: str, max_bytes=None):
    """Atomically open a regular non-symlink file with O_NOFOLLOW.

    Returns ``(fd, stat_result)``. Raises ``OSError`` on missing/symlink/IO
    failure and ``ValueError`` when not a regular file or larger than
    ``max_bytes``. Always closes ``fd`` on error.
    """
    flags = os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_NONBLOCK", 0)
    fd = os.open(path, flags)
    try:
        st = os.fstat(fd)
        if not stat.S_ISREG(st.st_mode):
            raise ValueError("not a regular file")
        if max_bytes is not None and st.st_size > max_bytes:
            raise ValueError(f"exceeds {max_bytes}-byte cap")
        return fd, st
    except Exception:
        os.close(fd)
        raise


def read_text_file_nofollow(path: str, max_bytes: int) -> str:
    """Read a regular non-symlink UTF-8 text file bounded by ``max_bytes``."""
    fd, _st = open_regular_file_nofollow(path, max_bytes=max_bytes)
    with os.fdopen(fd, "rb") as fh:
        # Read max_bytes + 1 in case the file grew between fstat() and read().
        raw = fh.read(max_bytes + 1)
    if len(raw) > max_bytes:
        raise ValueError(f"exceeds {max_bytes}-byte cap")
    return raw.decode("utf-8")


def read_json_file_nofollow(path: str, max_bytes: int):
    """Read and parse a regular non-symlink JSON file bounded by ``max_bytes``."""
    return json.loads(read_text_file_nofollow(path, max_bytes=max_bytes))


def _is_sweepable_bridge_file(name: str) -> bool:
    if name.startswith("."):
        return False
    if name.startswith("req_"):
        return name.endswith(".json") or name.endswith(".json.tmp")
    if name.startswith("res_"):
        return name.endswith(".json")
    return False


def sweep_stale_bridge_files(
    bridge_dir: str,
    max_age_sec: float = STALE_BRIDGE_FILE_TTL_SEC,
    now=None,
) -> int:
    """Remove orphaned stale ``req_*.json(.tmp)`` and ``res_*.json`` files.

    Skips hidden files, symlinks, non-regular entries, and files newer than
    ``max_age_sec`` so in-flight RPCs are never disturbed.
    """
    cutoff = (time.time() if now is None else float(now)) - max(0.0, float(max_age_sec))
    try:
        entries = os.listdir(bridge_dir)
    except OSError:
        return 0
    removed = 0
    for name in entries:
        if not _is_sweepable_bridge_file(name):
            continue
        path = os.path.join(bridge_dir, name)
        try:
            st = os.lstat(path)
        except OSError:
            continue
        if not stat.S_ISREG(st.st_mode) or st.st_mtime >= cutoff:
            continue
        try:
            os.remove(path)
            removed += 1
        except OSError:
            pass
    return removed


def poll_bridge_response(res_path: str, timeout: float = 2.5):
    """Poll ``res_path`` safely via O_NOFOLLOW + S_ISREG + strict size cap.

    Returns ``(found, result, error_reason)`` where ``error_reason`` is
    ``None`` on success, ``"invalid_bridge_response"`` on symlink/non-regular/
    oversized files, or ``"server_timeout"`` when the deadline expires.
    """
    deadline = time.monotonic() + timeout
    poll_delay = 0.01
    while time.monotonic() < deadline:
        try:
            fd, _st = open_regular_file_nofollow(res_path, max_bytes=MAX_BRIDGE_RESPONSE_BYTES)
        except FileNotFoundError:
            pass
        except OSError as exc:
            if exc.errno == errno.ELOOP:
                return False, None, "invalid_bridge_response"
        except ValueError:
            with contextlib.suppress(OSError):
                if stat.S_ISREG(os.lstat(res_path).st_mode):
                    os.remove(res_path)
            return False, None, "invalid_bridge_response"
        else:
            try:
                with os.fdopen(fd, "rb") as fh:
                    raw = fh.read(MAX_BRIDGE_RESPONSE_BYTES + 1)
                if len(raw) > MAX_BRIDGE_RESPONSE_BYTES:
                    with contextlib.suppress(OSError):
                        if stat.S_ISREG(os.lstat(res_path).st_mode):
                            os.unlink(res_path)
                    return False, None, "invalid_bridge_response"
                result = json.loads(raw.decode("utf-8"))
            except (OSError, ValueError):
                pass  # Partial write by the game server; keep polling.
            else:
                with contextlib.suppress(OSError):
                    os.remove(res_path)
                return True, result, None
        time.sleep(poll_delay)
        poll_delay = min(0.05, poll_delay * 2)
    return False, None, "server_timeout"


def _load_valid_session(bridge_dir: str, token):
    """Return the parsed session dict for a well-formed, unexpired token, else None."""
    if not token or not TOKEN_RE.match(token):
        return None
    session_path = os.path.join(bridge_dir, "sessions", f"{token}.json")
    try:
        sess = read_json_file_nofollow(session_path, MAX_SESSION_FILE_BYTES)
    except (OSError, ValueError):
        return None
    if not isinstance(sess, dict):
        return None
    try:
        if float(sess.get("expiresAt", 0)) <= time.time():
            return None
    except (TypeError, ValueError):
        return None
    return sess


def is_allowed_fastdl_relpath(rel: str) -> bool:
    """Return whether a relative path is an allowed GoldSrc FastDL asset path."""
    if not rel or len(rel) > MAX_FASTDL_RELPATH_LEN or "\\" in rel or "\x00" in rel:
        return False

    parts = rel.split("/")
    if len(parts) > MAX_FASTDL_PATH_PARTS:
        return False
    for part in parts:
        if not part or part in (".", "..") or part.startswith("."):
            return False

    lower_rel = rel.lower()
    base_rel = lower_rel[:-4] if lower_rel.endswith(".bz2") else lower_rel
    _, ext = os.path.splitext(base_rel)

    if len(parts) == 1:
        # Top-level cstrike/: ONLY allow *.wad (and *.wad.bz2)
        return ext == ".wad"

    top_dir = parts[0].lower()
    if top_dir not in ALLOWED_TOP_DIRS:
        return False

    return ext in ALLOWED_EXTENSIONS


def normalize_peer_ip(raw_ip):
    """Parse ``raw_ip`` and unwrap IPv4-mapped IPv6 addresses, or return ``None``."""
    try:
        addr = ipaddress.ip_address(raw_ip)
    except (AttributeError, TypeError, ValueError):
        return None
    if isinstance(addr, ipaddress.IPv6Address) and addr.ipv4_mapped is not None:
        return addr.ipv4_mapped
    return addr


def resolve_case_insensitive(base_dir: str, rel: str):
    """Resolve ``rel`` below ``base_dir`` case-insensitively, or return ``None``."""
    cur = base_dir
    for part in rel.split("/"):
        exact = os.path.join(cur, part)
        if os.path.exists(exact):
            cur = exact
            continue
        if not os.path.isdir(cur):
            return None
        part_lower = part.lower()
        matches = [e for e in os.listdir(cur) if e.lower() == part_lower]
        if not matches:
            return None
        cur = os.path.join(cur, matches[0])
    return cur


class _TokenBucket:
    """Minimal thread-safe token bucket (capacity + refill tokens/sec)."""

    def __init__(self, capacity: float, refill_per_sec: float):
        self.capacity = float(capacity)
        self.refill_per_sec = float(refill_per_sec)
        self.tokens = float(capacity)
        self.last = time.monotonic()
        self.lock = threading.Lock()

    def try_consume(self, n: float = 1.0) -> bool:
        with self.lock:
            now = time.monotonic()
            self.tokens = min(self.capacity, self.tokens + (now - self.last) * self.refill_per_sec)
            self.last = now
            if self.tokens >= n:
                self.tokens -= n
                return True
            return False

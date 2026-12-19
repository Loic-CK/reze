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

# RPG web sessions are minted by the game server as 24-64 lowercase hex chars.
TOKEN_RE = re.compile(r"^[0-9a-f]{24,64}$")

# Session tokens carried in query strings must never land in access logs.
_SENSITIVE_QUERY_KEYS = frozenset({"t", "token"})
_REDACT_TOKEN_RE = re.compile(r"([?&](?:t|token)=)[^&\s]+", re.IGNORECASE)
_REDACT_FALLBACK_RE = re.compile(r"([?&;][^=&;\s#]+=)[^&\s#;]+")


def _is_sensitive_query_key(key: str) -> bool:
    """Return True if a decoded query key (even double-encoded) is a session token."""
    candidate = str(key or "").strip().lower()
    if candidate in _SENSITIVE_QUERY_KEYS:
        return True
    unquoted = urllib.parse.unquote(candidate).strip().lower()
    return unquoted in _SENSITIVE_QUERY_KEYS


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


def _load_valid_session(bridge_dir: str, token):
    """Return the parsed session dict for a well-formed, unexpired token, else None."""
    if not token or not TOKEN_RE.match(token):
        return None
    session_path = os.path.join(bridge_dir, "sessions", f"{token}.json")
    try:
        if os.path.islink(session_path):
            return None
        fd = os.open(session_path, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0))
    except OSError:
        return None
    try:
        st = os.fstat(fd)
        if not stat.S_ISREG(st.st_mode) or st.st_size > MAX_SESSION_FILE_BYTES:
            os.close(fd)
            return None
        with os.fdopen(fd, "r", encoding="utf-8") as fh:
            sess = json.load(fh)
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

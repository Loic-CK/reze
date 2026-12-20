from __future__ import annotations

from datetime import datetime, timezone
import inspect
import json
import logging
import os
import re
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request

_SCRIPTS_LIB_DIR = os.path.normpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "lib"))
if _SCRIPTS_LIB_DIR not in sys.path:
    sys.path.insert(0, _SCRIPTS_LIB_DIR)

from fastdl_config import _secure_dir, _webhook_bridge_dir
from fastdl_process import _LOG
from fastdl_security import MAX_WEBHOOK_SECRET_BYTES, read_json_file_nofollow
from ipc_stats import count_dead_letter_files  # noqa: E402

ALLOWED_DISCORD_HOSTS = frozenset({
    "discord.com",
    "discordapp.com",
    "ptb.discord.com",
    "canary.discord.com",
})
_LOCALHOST_HOSTS = frozenset({"localhost", "127.0.0.1", "::1"})
_REDACT_WEBHOOK_RE = re.compile(r"(/api/webhooks/\d+/)[^\s/\"']+")
_WEBHOOK_PATH_RE = re.compile(r"^/api/webhooks/\d+/[A-Za-z0-9._-]+$")
_ALLOWED_WEBHOOK_QUERY_KEYS = frozenset({"wait", "thread_id"})

USER_AGENT = "ReZE-FastDL-Bridge/1.0"
DEFAULT_SERVER_NAME = "ReZE Zombie Escape"
DEFAULT_EMBED_COLOR = 0x3498DB
DEFAULT_MAX_RETRY_AFTER = 60.0
DEFAULT_MAX_RETRIES = 3
# Outbox/dead-letter hardening caps.
MAX_OUTBOX_FILE_BYTES = 64 * 1024
MAX_DEAD_LETTER_FILES = 200
DEFAULT_DEAD_LETTER_WARN_INTERVAL = 300.0


def redact_webhook_secrets(text) -> str:
    """Replace Discord webhook tokens in ``text`` with ``REDACTED``."""
    if text is None:
        return ""
    return _REDACT_WEBHOOK_RE.sub(r"\1REDACTED", str(text))


def validate_discord_webhook_url(url, allow_custom_url: bool = False) -> bool:
    """Validate that ``url`` is an HTTPS Discord webhook endpoint (or localhost test URL)."""
    if not isinstance(url, str):
        return False
    candidate = url.strip()
    if not candidate or any(ord(ch) < 32 or ch.isspace() for ch in candidate):
        return False
    try:
        parsed = urllib.parse.urlsplit(candidate)
    except ValueError:
        return False

    if parsed.username or parsed.password or not parsed.netloc:
        return False
    if parsed.fragment:
        return False

    scheme = (parsed.scheme or "").lower()
    host = (parsed.hostname or "").lower()

    if allow_custom_url and scheme in ("http", "https") and host in _LOCALHOST_HOSTS:
        return True

    if scheme != "https":
        return False
    if host not in ALLOWED_DISCORD_HOSTS:
        return False
    if parsed.port not in (None, 443):
        return False
    # Strict shape: /api/webhooks/<digits>/<token>, no traversal segments,
    # and only allowlisted query keys (Discord's ?wait / ?thread_id).
    if not _WEBHOOK_PATH_RE.match(parsed.path):
        return False
    if any(segment == ".." for segment in parsed.path.split("/")):
        return False
    if parsed.query:
        for pair in parsed.query.split("&"):
            if pair.split("=", 1)[0] not in _ALLOWED_WEBHOOK_QUERY_KEYS:
                return False
    return True


def resolve_webhook_url(bridge_dir: str) -> str:
    """Resolve webhook URL from ``REZE_DISCORD_WEBHOOK_URL`` or ``webhook.secret.json``."""
    env_url = os.environ.get("REZE_DISCORD_WEBHOOK_URL", "").strip()
    if env_url:
        return env_url

    secret_path = os.path.join(bridge_dir, "webhook.secret.json")
    try:
        data = read_json_file_nofollow(secret_path, MAX_WEBHOOK_SECRET_BYTES)
    except FileNotFoundError:
        return ""
    except (OSError, ValueError) as exc:
        _emit_log(
            logging.WARNING,
            f"[fastdl] Failed to read Discord webhook secret file {secret_path}: {exc}",
        )
        return ""

    if not isinstance(data, dict):
        return ""
    raw_url = data.get("webhook_url")
    return str(raw_url).strip() if isinstance(raw_url, str) else ""


def _normalize_color(raw_color) -> int:
    if isinstance(raw_color, int) and not isinstance(raw_color, bool):
        if 0 <= raw_color <= 0xFFFFFF:
            return raw_color
    elif isinstance(raw_color, str):
        text = raw_color.strip().lstrip("#")
        if text:
            try:
                val = int(text, 16 if raw_color.strip().startswith(("#", "0x", "0X")) else 10)
                if 0 <= val <= 0xFFFFFF:
                    return val
            except ValueError:
                pass
    return DEFAULT_EMBED_COLOR


def _normalize_fields(raw_fields) -> list[dict]:
    if not isinstance(raw_fields, list):
        return []
    out = []
    for entry in raw_fields:
        if not isinstance(entry, dict):
            continue
        name = str(entry.get("name") if entry.get("name") is not None else "").strip() or "-"
        value = str(entry.get("value") if entry.get("value") is not None else "").strip() or "-"
        out.append({
            "name": name[:256],
            "value": value[:1024],
            "inline": bool(entry.get("inline", False)),
        })
        if len(out) >= 25:
            break
    return out


def _build_player_report_fields(meta: dict) -> list[dict]:
    suspect = str(meta.get("suspectName") or "Unknown").strip() or "Unknown"
    slot = meta.get("suspectSlot")
    suspect_label = f"{suspect} (#{slot})" if slot else suspect
    reporter = str(meta.get("reporterName") or "Server Console").strip() or "Server Console"
    map_name = str(meta.get("mapName") or "unknown").strip() or "unknown"
    round_num = meta.get("round") or 1
    auth_id = (str(meta.get("suspectAuthId") or "unknown").strip() or "unknown").replace("`", "")
    verified = "verified" if meta.get("suspectVerified") else "unverified"
    hwid = (str(meta.get("suspectHwid") or "").strip() or "(none)").replace("`", "")
    reason = str(meta.get("reason") or "-").strip() or "-"
    history = meta.get("history") if isinstance(meta.get("history"), list) else []
    timeline_lines = []
    for entry in history[-12:]:
        if not isinstance(entry, dict):
            continue
        t = entry.get("timeSec", 0)
        r = entry.get("round", 1)
        lbl = str(entry.get("label") or "object")
        etype = str(entry.get("type") or "")
        ent_id = entry.get("entityId", 0)
        if etype == "trigger":
            timeline_lines.append(f"[{t:.1f}s R{r}] trigger: {lbl}")
        elif etype == "breakable_killed":
            timeline_lines.append(f"[{t:.1f}s R{r}] broke #{ent_id}: {lbl}")
        else:
            dmg = int(entry.get("damage") or 0)
            timeline_lines.append(f"[{t:.1f}s R{r}] dmg #{ent_id} ({dmg}): {lbl}")
    timeline = "\n".join(timeline_lines) if timeline_lines else "None recorded"
    return [
        {"name": "Suspect", "value": suspect_label, "inline": True},
        {"name": "Reporter", "value": reporter, "inline": True},
        {"name": "Map / Round", "value": f"{map_name} • R{round_num}", "inline": True},
        {
            "name": "AuthID / HWID",
            "value": f"Auth: `{auth_id}`\nNextClient: {verified}\nHWID: `{hwid}`",
            "inline": False,
        },
        {"name": "Reason", "value": reason, "inline": False},
        {"name": "Recent Triggers / Breakables", "value": timeline, "inline": False},
    ]


def format_discord_payload(event_dict: dict) -> dict:
    """Format an outbox event dictionary into a Discord webhook JSON payload."""
    data = event_dict if isinstance(event_dict, dict) else {}
    server_name = (
        str(data.get("serverName") or data.get("server_name") or DEFAULT_SERVER_NAME).strip()
        or DEFAULT_SERVER_NAME
    )
    event_type = str(data.get("eventType") or data.get("event_type") or "event").strip() or "event"
    title = str(data.get("title") or "").strip()
    if not title:
        if event_type == "player_report":
            title = "Anti-Grief Player Report"
        else:
            title = f"ReZE: {event_type.replace('_', ' ').title()}"

    raw_desc = data.get("description")
    if raw_desc is None:
        raw_desc = data.get("message")
    description = str(raw_desc) if raw_desc is not None else ""

    raw_fields = data.get("fields")
    if (not isinstance(raw_fields, list) or not raw_fields) and event_type == "player_report":
        meta = data.get("reportMeta")
        if isinstance(meta, dict):
            raw_fields = _build_player_report_fields(meta)

    color = (
        _normalize_color(data.get("color"))
        if data.get("color") is not None
        else (0xE67E22 if event_type == "player_report" else DEFAULT_EMBED_COLOR)
    )

    raw_footer = data.get("footer")
    if isinstance(raw_footer, dict):
        footer_text = str(raw_footer.get("text") or "").strip()
    elif isinstance(raw_footer, str):
        footer_text = raw_footer.strip()
    else:
        footer_text = ""
    if not footer_text:
        map_name = str(data.get("mapName") or data.get("map_name") or "").strip()
        footer_text = f"ReZE Native • {map_name}" if map_name else "ReZE Native"

    raw_ts = data.get("timestamp")
    if isinstance(raw_ts, str) and raw_ts.strip():
        timestamp = raw_ts.strip()
    else:
        timestamp = datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")

    return {
        "username": server_name[:80],
        # Never let server-controlled text trigger Discord @mentions.
        "allowed_mentions": {"parse": []},
        "embeds": [
            {
                "title": title[:256],
                "description": description[:4096],
                "color": color,
                "fields": _normalize_fields(raw_fields),
                "footer": {"text": footer_text[:2048]},
                "timestamp": timestamp,
            }
        ],
    }


def _emit_log(level: int, message: str) -> None:
    safe = redact_webhook_secrets(message)
    if _LOG.handlers:
        _LOG.log(level, safe)
    else:
        stream = sys.stderr if level >= logging.WARNING else sys.stdout
        stream.write(safe + "\n")
        stream.flush()


class _NoRedirectHandler(urllib.request.HTTPRedirectHandler):
    """Never follow redirects: a 3xx is surfaced as an HTTPError delivery
    failure (SSRF / scheme-downgrade guard), never re-requested."""

    def http_error_301(self, req, fp, code, msg, headers):
        raise urllib.error.HTTPError(req.full_url, code, msg, headers, fp)

    http_error_302 = http_error_303 = http_error_307 = http_error_301


def _default_post(url: str, body_bytes: bytes, headers: dict, timeout: float):
    opener = urllib.request.build_opener(_NoRedirectHandler())
    req = urllib.request.Request(url, data=body_bytes, headers=headers, method="POST")
    try:
        with opener.open(req, timeout=timeout) as resp:
            resp_headers = dict(resp.headers.items()) if resp.headers else {}
            return int(resp.status), resp_headers
    except urllib.error.HTTPError as exc:
        try:
            resp_headers = dict(exc.headers.items()) if exc.headers else {}
            return int(exc.code), resp_headers
        finally:
            exc.close()


def _normalize_post_result(result) -> tuple[int, dict]:
    if isinstance(result, int):
        return result, {}
    if isinstance(result, tuple):
        status = int(result[0])
        headers = dict(result[1]) if len(result) > 1 and result[1] else {}
        return status, headers
    status = int(getattr(result, "status", 0))
    raw_headers = getattr(result, "headers", None)
    headers = dict(raw_headers.items()) if hasattr(raw_headers, "items") else dict(raw_headers or {})
    return status, headers


class WebhookBridgeWorker:
    """Daemon-thread outbox poller that delivers queued ReZE events to Discord."""

    def __init__(
        self,
        cstrike_dir: str,
        webhook_url: str | None = None,
        poll_interval: float = 1.0,
        max_retries: int = DEFAULT_MAX_RETRIES,
        request_timeout: float = 5.0,
        max_retry_after: float = DEFAULT_MAX_RETRY_AFTER,
        allow_custom_url: bool = False,
        post_fn=None,
        sleep_fn=None,
        bridge_dir: str | None = None,
        dead_letter_warn_interval: float = DEFAULT_DEAD_LETTER_WARN_INTERVAL,
    ):
        self.cstrike_dir = os.path.realpath(cstrike_dir)
        self.bridge_dir = (
            os.path.realpath(bridge_dir)
            if bridge_dir
            else _webhook_bridge_dir(self.cstrike_dir)
        )
        self.outbox_dir = os.path.join(self.bridge_dir, "outbox")
        self.dead_letter_dir = os.path.join(self.bridge_dir, "dead_letter")
        self.poll_interval = max(0.05, float(poll_interval))
        self.max_retries = max(0, int(max_retries))
        self.request_timeout = max(0.5, float(request_timeout))
        self.max_retry_after = max(0.0, float(max_retry_after))
        self.allow_custom_url = bool(allow_custom_url)
        self._explicit_webhook_url = webhook_url
        self._post_fn = post_fn or _default_post
        self._sleep_fn = sleep_fn
        self._stop_event = threading.Event()
        self._thread: threading.Thread | None = None
        self._retry_counts: dict[str, int] = {}
        self._invalid_url_logged = False
        self._dead_letter_warn_interval = max(0.0, float(dead_letter_warn_interval))
        self._last_dead_letter_count = 0
        self._last_dead_letter_warn_at: float | None = None
        self.sent_count = 0
        self.dead_letter_count = 0
        self.retry_count = 0
        self._post_accepts_timeout = self._check_post_timeout_arity(self._post_fn)
        self.ensure_dirs()

    @staticmethod
    def _check_post_timeout_arity(fn) -> bool:
        try:
            sig = inspect.signature(fn)
        except (TypeError, ValueError):
            return True
        params = list(sig.parameters.values())
        if any(p.kind == inspect.Parameter.VAR_POSITIONAL for p in params):
            return True
        positional = [
            p
            for p in params
            if p.kind in (inspect.Parameter.POSITIONAL_ONLY, inspect.Parameter.POSITIONAL_OR_KEYWORD)
        ]
        return len(positional) >= 4

    def ensure_dirs(self) -> None:
        """Create bridge, outbox, and dead_letter directories with 0700 permissions."""
        for path in (self.bridge_dir, self.outbox_dir, self.dead_letter_dir):
            os.makedirs(path, exist_ok=True)
            _secure_dir(path)

    def get_webhook_url(self) -> str:
        """Return the configured webhook URL from override, env var, or secret file."""
        if self._explicit_webhook_url is not None:
            return str(self._explicit_webhook_url).strip()
        return resolve_webhook_url(self.bridge_dir)

    def has_webhook_url(self) -> bool:
        """Return True when a valid webhook URL is configured."""
        url = self.get_webhook_url()
        return bool(url) and validate_discord_webhook_url(
            url, allow_custom_url=self.allow_custom_url
        )

    def _sleep(self, delay: float) -> None:
        if delay <= 0:
            return
        if self._sleep_fn is not None:
            self._sleep_fn(delay)
        else:
            self._stop_event.wait(delay)

    def _parse_retry_after(self, headers: dict) -> float:
        lower = {str(k).lower(): v for k, v in (headers or {}).items()}
        raw = lower.get("retry-after") or lower.get("x-ratelimit-reset-after")
        delay = 1.0
        if raw is not None:
            try:
                parsed = float(str(raw).strip())
                if parsed > 0:
                    delay = parsed
            except ValueError:
                pass
        return min(delay, self.max_retry_after)

    def _move_to_dead_letter(self, src_path: str, filename: str) -> str:
        self.ensure_dirs()
        dst_path = os.path.join(self.dead_letter_dir, filename)
        if os.path.exists(dst_path):
            stem, ext = os.path.splitext(filename)
            suffix = 1
            while os.path.exists(dst_path):
                dst_path = os.path.join(self.dead_letter_dir, f"{stem}.{suffix}{ext}")
                suffix += 1
        os.replace(src_path, dst_path)
        self._retry_counts.pop(filename, None)
        self.dead_letter_count += 1
        self._prune_dead_letter()
        self._check_dead_letter_growth()
        return dst_path

    def _count_dead_letter_files(self) -> int:
        return count_dead_letter_files(self.dead_letter_dir)

    def _check_dead_letter_growth(self, now: float | None = None) -> int:
        count = self._count_dead_letter_files()
        ts = time.time() if now is None else float(now)
        if count > 0 and count > self._last_dead_letter_count:
            if (
                self._last_dead_letter_warn_at is None
                or (ts - self._last_dead_letter_warn_at) >= self._dead_letter_warn_interval
            ):
                _emit_log(
                    logging.WARNING,
                    f"[fastdl] Discord webhook dead_letter queue grew ({self._last_dead_letter_count} -> {count} files)",
                )
                self._last_dead_letter_warn_at = ts
        self._last_dead_letter_count = count
        return count

    def _prune_dead_letter(self) -> None:
        """Keep at most MAX_DEAD_LETTER_FILES files in dead_letter/."""
        try:
            entries = [
                name for name in os.listdir(self.dead_letter_dir)
                if not name.startswith(".")
            ]
        except OSError:
            return
        excess = len(entries) - MAX_DEAD_LETTER_FILES
        if excess <= 0:
            return
        for name in sorted(entries)[:excess]:
            try:
                os.remove(os.path.join(self.dead_letter_dir, name))
            except OSError:
                pass

    def _invoke_post(self, url: str, body_bytes: bytes, headers: dict) -> tuple[int, dict]:
        try:
            if self._post_accepts_timeout:
                res = self._post_fn(url, body_bytes, headers, self.request_timeout)
            else:
                res = self._post_fn(url, body_bytes, headers)
            return _normalize_post_result(res)
        except urllib.error.HTTPError as exc:
            resp_headers = dict(exc.headers.items()) if exc.headers else {}
            return int(exc.code), resp_headers

    def _record_retry_or_dead_letter(
        self,
        inflight_path: str,
        outbox_path: str,
        filename: str,
        reason: str,
    ) -> None:
        attempts = self._retry_counts.get(filename, 0) + 1
        self._retry_counts[filename] = attempts
        self.retry_count += 1
        if attempts > self.max_retries:
            _emit_log(
                logging.ERROR,
                f"[fastdl] Discord webhook event {filename} exceeded max retries ({self.max_retries}): {reason}",
            )
            self._move_to_dead_letter(inflight_path, filename)
        else:
            _emit_log(
                logging.WARNING,
                f"[fastdl] Discord webhook transient failure ({attempts}/{self.max_retries}) for {filename}: {reason}",
            )
            try:
                os.replace(inflight_path, outbox_path)
            except OSError:
                pass

    def _process_file(self, url: str, filename: str) -> tuple[bool, bool]:
        """Atomically claim and deliver one outbox JSON file."""
        file_path = os.path.join(self.outbox_dir, filename)
        inflight_path = os.path.join(
            self.outbox_dir, f".inflight.{os.getpid()}.{id(self)}.{filename}"
        )
        try:
            os.replace(file_path, inflight_path)
        except FileNotFoundError:
            return False, False
        except OSError:
            return False, False

        try:
            # Atomic O_NOFOLLOW + S_ISREG + MAX_OUTBOX_FILE_BYTES read.
            event_dict = read_json_file_nofollow(inflight_path, MAX_OUTBOX_FILE_BYTES)
        except FileNotFoundError:
            return False, False
        except (OSError, ValueError) as exc:
            _emit_log(
                logging.WARNING,
                f"[fastdl] Moving malformed or oversized outbox file {filename} to dead_letter: {exc}",
            )
            try:
                self._move_to_dead_letter(inflight_path, filename)
            except OSError:
                pass
            return False, False

        if not isinstance(event_dict, dict):
            _emit_log(
                logging.WARNING,
                f"[fastdl] Moving non-object outbox file {filename} to dead_letter",
            )
            self._move_to_dead_letter(inflight_path, filename)
            return False, False

        try:
            payload = format_discord_payload(event_dict)
            body_bytes = json.dumps(payload, allow_nan=False).encode("utf-8")
        except Exception as exc:
            _emit_log(
                logging.WARNING,
                f"[fastdl] Moving unformattable outbox file {filename} to dead_letter: {exc}",
            )
            try:
                self._move_to_dead_letter(inflight_path, filename)
            except OSError:
                pass
            return False, False
        headers = {
            "Content-Type": "application/json; charset=utf-8",
            "User-Agent": USER_AGENT,
        }

        try:
            status, resp_headers = self._invoke_post(url, body_bytes, headers)
        except Exception as exc:
            self._record_retry_or_dead_letter(inflight_path, file_path, filename, str(exc))
            return False, False

        if 200 <= status < 300:
            try:
                os.remove(inflight_path)
            except FileNotFoundError:
                pass
            self._retry_counts.pop(filename, None)
            self.sent_count += 1
            return True, False

        if status == 429:
            delay = self._parse_retry_after(resp_headers)
            self._record_retry_or_dead_letter(
                inflight_path, file_path, filename, f"HTTP 429 (retry_after={delay:.2f}s)"
            )
            if not os.path.exists(file_path):
                return False, False
            self._sleep(delay)
            return False, True

        if 400 <= status < 500 and status != 408:
            _emit_log(
                logging.ERROR,
                f"[fastdl] Permanent Discord webhook HTTP {status} for {filename}; moving to dead_letter",
            )
            self._move_to_dead_letter(inflight_path, filename)
            return False, False

        self._record_retry_or_dead_letter(inflight_path, file_path, filename, f"HTTP {status}")
        return False, False

    def poll_once(self) -> int:
        """Scan outbox once in sorted order and deliver queued events."""
        self.ensure_dirs()
        self._check_dead_letter_growth()
        url = self.get_webhook_url()
        if not url:
            self._invalid_url_logged = False
            return 0
        if not validate_discord_webhook_url(url, allow_custom_url=self.allow_custom_url):
            if not self._invalid_url_logged:
                _emit_log(
                    logging.WARNING,
                    "[fastdl] Configured Discord webhook URL failed validation; skipping delivery",
                )
                self._invalid_url_logged = True
            return 0
        self._invalid_url_logged = False

        try:
            entries = sorted(os.listdir(self.outbox_dir))
        except OSError as exc:
            _emit_log(logging.ERROR, f"[fastdl] Failed listing webhook outbox: {exc}")
            return 0

        delivered = 0
        for name in entries:
            if self._stop_event.is_set():
                break
            if name.startswith(".") or not name.endswith(".json"):
                continue
            full_path = os.path.join(self.outbox_dir, name)
            if os.path.islink(full_path) or not os.path.isfile(full_path):
                continue
            ok, pause = self._process_file(url, name)
            if ok:
                delivered += 1
            if pause:
                break
        return delivered

    def _run_loop(self) -> None:
        while not self._stop_event.is_set():
            try:
                self.poll_once()
            except Exception as exc:
                _emit_log(logging.ERROR, f"[fastdl] Discord webhook worker loop error: {exc}")
            self._stop_event.wait(self.poll_interval)

    def start(self) -> None:
        """Start the daemon poller thread (non-blocking)."""
        if self._thread is not None and self._thread.is_alive():
            return
        self.ensure_dirs()
        self._stop_event.clear()

        url = self.get_webhook_url()
        if not url:
            _emit_log(
                logging.INFO,
                "[fastdl] Discord webhook bridge: idle (no webhook URL configured)",
            )
        elif not validate_discord_webhook_url(url, allow_custom_url=self.allow_custom_url):
            _emit_log(
                logging.WARNING,
                "[fastdl] Discord webhook bridge: configured URL failed validation; waiting for valid URL",
            )
            self._invalid_url_logged = True
        else:
            _emit_log(logging.INFO, "[fastdl] Discord webhook bridge: worker active")

        self._thread = threading.Thread(
            target=self._run_loop,
            name="reze-discord-webhook",
            daemon=True,
        )
        self._thread.start()

    def stop(self, timeout: float = 2.0) -> None:
        """Signal the daemon poller thread to stop and wait briefly for exit."""
        self._stop_event.set()
        if self._thread is not None:
            self._thread.join(timeout=timeout)
            self._thread = None

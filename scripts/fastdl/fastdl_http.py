import hashlib
import http.server
import json
import math
import os
import secrets
import shutil
import socket
import stat
import sys
import time
import urllib.parse

_SCRIPTS_LIB_DIR = os.path.normpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "lib"))
if _SCRIPTS_LIB_DIR not in sys.path:
    sys.path.insert(0, _SCRIPTS_LIB_DIR)

from fastdl_config import (
    _rpg_bridge_dir,
    _secure_dir,
    _webhook_bridge_dir,
    web_css_path,
    web_html_path,
    web_js_path,
    web_rpg_dir,
)
from fastdl_security import (
    MAX_SESSION_FILE_BYTES,
    _load_valid_session,
    _sanitize_snapshot,
    is_allowed_fastdl_relpath,
    normalize_peer_ip,
    redact_request_line,
    resolve_case_insensitive,
    RPG_ACTIONS,
    RPG_WEB_ASSETS,
    TOKEN_RE,
)
from fastdl_process import _LOG
from fastdl_server import BoundedThreadingMixIn, FastDLServer
from ipc_stats import count_regular_files  # noqa: E402

__all__ = ["BoundedThreadingMixIn", "FastDLRequestHandler", "FastDLServer"]


class FastDLRequestHandler(http.server.BaseHTTPRequestHandler):
    server_version = "ReZE-FastDL/1.0"

    # Connection errors/timeouts that mean "the client went away or stalled";
    # these are handled quietly instead of producing noisy stderr tracebacks.
    CONN_ERRORS = (BrokenPipeError, ConnectionResetError, TimeoutError, socket.timeout, OSError)

    def send_response(self, code, message=None):
        # Security headers on EVERY response: never leak ?t=<token> via the
        # Referer header, never let browsers sniff a different content type,
        # and never allow this server to be framed (clickjacking).
        super().send_response(code, message)
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("X-Frame-Options", "DENY")
        if self._is_secure_rpg_request():
            self.send_header(
                "Strict-Transport-Security",
                "max-age=31536000; includeSubDomains",
            )

    def setup(self):
        # Apply the per-connection timeout BEFORE super().setup():
        # socketserver.StreamRequestHandler.setup() calls
        # self.request.settimeout(self.timeout) when creating rfile/wfile.
        self.timeout = getattr(self.server, "socket_timeout", 15.0)
        super().setup()
        try:
            self.request.settimeout(self.timeout)
        except OSError:
            pass

    def _peer_address(self):
        return normalize_peer_ip(self.client_address[0] if self.client_address else None)

    def _peer_is_loopback(self) -> bool:
        peer = self._peer_address()
        return bool(peer and peer.is_loopback)

    def _peer_is_trusted_proxy(self) -> bool:
        peer = self._peer_address()
        return bool(
            peer
            and any(peer.version == net.version and peer in net
                    for net in self.server.trusted_proxy_networks)
        )

    def _rpg_client_ip(self) -> str:
        if self._peer_is_trusted_proxy():
            # Walk X-Forwarded-For RIGHT to LEFT: entries to the left of the
            # first trusted hop may be attacker-controlled, so the rightmost
            # untrusted address is the best approximation of the real client.
            forwarded = str(self.headers.get("X-Forwarded-For") or "")
            for entry in reversed(forwarded.split(",")):
                addr = normalize_peer_ip(entry.strip())
                if addr is None:
                    continue
                if any(addr.version == net.version and addr in net
                       for net in self.server.trusted_proxy_networks):
                    continue
                return str(addr)
        peer = self._peer_address()
        return str(peer) if peer else ""

    def _host_name(self) -> str:
        raw = str(self.headers.get("Host") or "").strip()
        if not raw:
            return ""
        try:
            return (urllib.parse.urlsplit(f"//{raw}").hostname or "").lower()
        except ValueError:
            return ""

    def _is_secure_rpg_request(self) -> bool:
        # The loopback plain-HTTP exemption is only for direct local clients.
        # When forwarding headers are present the request traversed a reverse
        # proxy, so HTTPS enforcement must not be bypassed via loopback.
        has_forwarding_headers = bool(
            self.headers.get("X-Forwarded-For")
            or self.headers.get("X-Forwarded-Proto")
            or self.headers.get("Forwarded")
        )
        if (
            not has_forwarding_headers
            and self._peer_is_loopback()
            and self._host_name() in ("localhost", "127.0.0.1", "::1")
        ):
            return True
        if not self.server.public_origin:
            return False
        # The rightmost X-Forwarded-Proto entry is the one appended by our
        # own trusted proxy; left entries may be client-supplied.
        forwarded = str(self.headers.get("X-Forwarded-Proto") or "").rsplit(",", 1)[-1]
        public = urllib.parse.urlparse(self.server.public_origin)
        public_host = (public.hostname or "").lower()
        return (
            self._peer_is_trusted_proxy()
            and forwarded.strip().lower() == "https"
            and self._host_name() == public_host
        )

    def _is_allowed_rpg_request(self) -> bool:
        if self._is_secure_rpg_request():
            return True
        if not getattr(self.server, "allow_http_ip", False):
            return False
        if self.server.public_origin.startswith("https://"):
            return False
        return True

    def _require_secure_rpg_request(self) -> bool:
        if self._is_allowed_rpg_request():
            return True
        self._send_json(
            426,
            {"ok": False, "reason": "https_required"},
            cache_control="no-store",
        )
        return False

    def _session_ip_allowed(self, sess, client_ip: str) -> bool:
        # Over direct non-loopback HTTP (allow_http_ip), every session MUST be
        # locked to the connected player's IP so a leaked token cannot be replayed
        # from another host.
        if self._is_secure_rpg_request():
            return True
        sess_ip = normalize_peer_ip(sess.get("clientIp"))
        req_ip = normalize_peer_ip(client_ip)
        return bool(sess_ip is not None and req_ip is not None and sess_ip == req_ip)

    def _bearer_token(self) -> str:
        auth = str(self.headers.get("Authorization") or "").strip()
        scheme, separator, token = auth.partition(" ")
        if not separator or scheme.lower() != "bearer":
            return ""
        return token.strip()

    def handle(self):
        # Slowloris-style slow-header clients hit the socket timeout while
        # reading the request line; disconnect them cleanly and quietly.
        try:
            super().handle()
        except self.CONN_ERRORS:
            self.close_connection = True

    def _send_empty(self, code: int, body: bytes = b"", content_type: str = "text/plain; charset=utf-8", cache_control: str = "", extra_headers=()):
        try:
            self.send_response(code)
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(body)))
            if cache_control:
                self.send_header("Cache-Control", cache_control)
            for key, value in extra_headers:
                self.send_header(key, value)
            self.send_header("Connection", "close")
            self.end_headers()
            if body and self.command != "HEAD":
                self.wfile.write(body)
        except self.CONN_ERRORS:
            self.close_connection = True

    def _send_json(self, code: int, obj, cache_control: str = "no-store"):
        body = json.dumps(obj).encode("utf-8")
        try:
            self.send_response(code)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", cache_control)
            self.send_header("Connection", "close")
            self.end_headers()
            if self.command != "HEAD":
                self.wfile.write(body)
        except self.CONN_ERRORS:
            self.close_connection = True

    def _handle_rpg_page(self):
        try:
            with open(web_html_path, "r", encoding="utf-8") as fh:
                html = fh.read()
            if "/* __INLINE_CSS__ */" in html and os.path.isfile(web_css_path):
                with open(web_css_path, "r", encoding="utf-8") as fh:
                    html = html.replace("/* __INLINE_CSS__ */", fh.read(), 1)
            if "/* __INLINE_JS__ */" in html and os.path.isfile(web_js_path):
                with open(web_js_path, "r", encoding="utf-8") as fh:
                    html = html.replace("/* __INLINE_JS__ */", fh.read(), 1)
            body = html.encode("utf-8")
        except OSError:
            self._send_empty(404, b"404 Not Found\n")
            return
        try:
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            # The /rpg page and its authored assets are same-origin only.
            # 'unsafe-inline' remains required for the inlined legacy UI.
            self.send_header(
                "Content-Security-Policy",
                "default-src 'self'; script-src 'self' 'unsafe-inline'; "
                "style-src 'self' 'unsafe-inline'; img-src 'self' data:; "
                "connect-src 'self'; frame-ancestors 'none'; base-uri 'none'",
            )
            self.send_header("Connection", "close")
            self.end_headers()
            if self.command != "HEAD":
                self.wfile.write(body)
        except self.CONN_ERRORS:
            self.close_connection = True

    def _handle_rpg_asset(self, rel: str):
        if (not rel or rel not in RPG_WEB_ASSETS or "/" in rel or
                "\\" in rel or "\x00" in rel):
            self._send_empty(403, b"403 Forbidden\n")
            return

        web_root = os.path.realpath(web_rpg_dir)
        candidate = os.path.join(web_root, rel)
        if os.path.islink(candidate):
            self._send_empty(403, b"403 Forbidden\n")
            return

        real_target = os.path.realpath(candidate)
        if not real_target.startswith(web_root + os.sep):
            self._send_empty(403, b"403 Forbidden\n")
            return
        if not os.path.isfile(real_target):
            self._send_empty(404, b"404 Not Found\n")
            return

        try:
            fh = open(real_target, "rb")
        except OSError:
            self._send_empty(404, b"404 Not Found\n")
            return

        with fh:
            digest = hashlib.sha256()
            for chunk in iter(lambda: fh.read(65536), b""):
                digest.update(chunk)
            fh.seek(0)
            size = os.fstat(fh.fileno()).st_size
            content_type = (
                "application/javascript; charset=utf-8"
                if rel.endswith(".js")
                else "text/css; charset=utf-8"
            )
            etag = f'"{digest.hexdigest()}"'
            cache_control = "public, max-age=0, must-revalidate"
            if self.headers.get("If-None-Match") == etag:
                try:
                    self.send_response(304)
                    self.send_header("ETag", etag)
                    self.send_header("Cache-Control", cache_control)
                    self.end_headers()
                except self.CONN_ERRORS:
                    self.close_connection = True
                return
            try:
                self.send_response(200)
                self.send_header("Content-Type", content_type)
                self.send_header("Content-Length", str(size))
                self.send_header("ETag", etag)
                self.send_header("Cache-Control", cache_control)
                self.send_header("Connection", "close")
                self.end_headers()
                if self.command != "HEAD":
                    shutil.copyfileobj(fh, self.wfile, length=65536)
            except self.CONN_ERRORS:
                self.close_connection = True

    # Session files are written by the game server; anything larger is
    # corrupt or hostile and must not be fed to json.load().
    MAX_SESSION_FILE_BYTES = MAX_SESSION_FILE_BYTES
    DEFAULT_READYZ_MAX_AGE_SEC = 120.0

    def _is_direct_loopback(self) -> bool:
        return self._peer_is_loopback() and not any(
            self.headers.get(h) for h in ("X-Forwarded-For", "X-Forwarded-Proto", "Forwarded")
        )

    def _snapshot_max_age_sec(self) -> float:
        raw = getattr(self.server, "readyz_max_snapshot_age", None)
        if raw is None:
            raw = os.environ.get("FASTDL_READYZ_MAX_AGE_SECONDS", self.DEFAULT_READYZ_MAX_AGE_SEC)
        try:
            val = float(raw)
            return val if math.isfinite(val) and val >= 0 else self.DEFAULT_READYZ_MAX_AGE_SEC
        except (TypeError, ValueError):
            return self.DEFAULT_READYZ_MAX_AGE_SEC

    def _read_server_snapshot(self):
        snap_path = os.path.join(self.server.cstrike_dir, "addons", "reze", "data", "discord_server_state.json")
        if not os.path.lexists(snap_path):
            return None, None, "absent"
        try:
            if os.path.islink(snap_path) or not os.path.isfile(snap_path) or os.path.getsize(snap_path) > self.MAX_SESSION_FILE_BYTES:
                return None, None, "invalid"
            with open(snap_path, "r", encoding="utf-8") as fh:
                data = json.load(fh)
            updated = float(data.get("updatedAt")) if isinstance(data, dict) else float("nan")
            if not math.isfinite(updated) or updated <= 0:
                return None, None, "invalid"
            return data, max(0.0, time.time() - updated), "ok"
        except (OSError, ValueError, TypeError):
            return None, None, "invalid"

    @staticmethod
    def _safe_nonneg_int(val) -> int:
        if isinstance(val, bool):
            return 0
        try:
            num = int(val)
            return num if num >= 0 else 0
        except (TypeError, ValueError):
            return 0

    @staticmethod
    def _count_bridge_files(directory: str, suffix: str = "") -> int:
        return count_regular_files(directory, suffix=suffix)

    def _readyz_require_snapshot(self) -> bool:
        raw = getattr(self.server, "readyz_require_snapshot", None)
        if raw is not None:
            return bool(raw)
        env = os.environ.get("FASTDL_REQUIRE_SNAPSHOT", "1").strip().lower()
        return env not in ("0", "false", "no")

    def _handle_readyz(self):
        self.server.refresh_web_base_url()
        max_age = self._snapshot_max_age_sec()
        _data, age, status = self._read_server_snapshot()
        if status == "absent":
            if self._readyz_require_snapshot():
                self._send_json(503, {"ok": False, "ready": False, "reason": "snapshot_absent", "snapshotPresent": False, "maxSnapshotAgeSeconds": max_age})
            else:
                self._send_json(200, {"ok": True, "ready": True, "snapshotPresent": False})
        elif status != "ok" or age is None:
            self._send_json(503, {"ok": False, "ready": False, "reason": "snapshot_invalid", "snapshotPresent": True, "maxSnapshotAgeSeconds": max_age})
        elif age > max_age:
            self._send_json(503, {"ok": False, "ready": False, "reason": "snapshot_stale", "snapshotPresent": True, "snapshotAgeSeconds": round(age, 3), "maxSnapshotAgeSeconds": max_age})
        else:
            self._send_json(200, {"ok": True, "ready": True, "snapshotPresent": True, "snapshotAgeSeconds": round(age, 3), "maxSnapshotAgeSeconds": max_age})

    def _handle_metrics(self):
        if not self._is_direct_loopback():
            self._send_empty(403, b"403 Forbidden\n")
            return
        bridge_dir = _webhook_bridge_dir(self.server.cstrike_dir)
        dead_letter = self._count_bridge_files(os.path.join(bridge_dir, "dead_letter"))
        outbox = self._count_bridge_files(os.path.join(bridge_dir, "outbox"), suffix=".json")
        lines = [
            "# HELP reze_fastdl_up Whether the FastDL HTTP sidecar is serving.",
            "# TYPE reze_fastdl_up gauge",
            "reze_fastdl_up 1",
            "# HELP reze_discord_dead_letter_count Files quarantined in webhook_bridge/dead_letter.",
            "# TYPE reze_discord_dead_letter_count gauge",
            f"reze_discord_dead_letter_count {dead_letter}",
            "# HELP reze_discord_outbox_pending Pending JSON events in webhook_bridge/outbox.",
            "# TYPE reze_discord_outbox_pending gauge",
            f"reze_discord_outbox_pending {outbox}",
            "# HELP reze_hlds_snapshot_age_seconds Age in seconds of discord_server_state.json.",
            "# TYPE reze_hlds_snapshot_age_seconds gauge",
            "# HELP reze_hlds_players Total players reported by the HLDS snapshot.",
            "# TYPE reze_hlds_players gauge",
            "# HELP reze_hlds_max_players Max player slots reported by the HLDS snapshot.",
            "# TYPE reze_hlds_max_players gauge",
        ]
        snap, age, status = self._read_server_snapshot()
        if status == "ok" and snap is not None and age is not None:
            total = snap.get("totalPlayers")
            if total is None:
                total = self._safe_nonneg_int(snap.get("humanCount")) + self._safe_nonneg_int(snap.get("botCount"))
            lines.extend([
                f"reze_hlds_snapshot_age_seconds {age:.3f}",
                f"reze_hlds_players {self._safe_nonneg_int(total)}",
                f"reze_hlds_max_players {self._safe_nonneg_int(snap.get('maxPlayers'))}",
            ])
        body = ("\n".join(lines) + "\n").encode("utf-8")
        self._send_empty(200, body, "text/plain; version=0.0.4; charset=utf-8", cache_control="no-store")

    def _handle_rpg_state(self):
        # Per-client polling cap also bounds unauthenticated hammering.
        # Only a trusted proxy may supply X-Forwarded-For.
        client_ip = self._rpg_client_ip()
        if self.server.state_rate_limited(f"client:{client_ip}"):
            self._send_json(429, {"ok": False, "reason": "rate_limited"})
            return

        token = self._bearer_token()
        bridge_dir = _rpg_bridge_dir(self.server.cstrike_dir)
        sess = _load_valid_session(bridge_dir, token)
        if sess is None:
            self._send_json(401, {"ok": False, "reason": "invalid_or_expired_session"})
            return
        if not self._session_ip_allowed(sess, client_ip):
            self._send_json(403, {"ok": False, "reason": "ip_mismatch"})
            return
        if self.server.state_rate_limited(f"session:{token}"):
            self._send_json(429, {"ok": False, "reason": "rate_limited"})
            return
        self._send_json(200, {"ok": True, "snapshot": _sanitize_snapshot(sess.get("snapshot"))})

    def _handle_rpg_action(self):
        # POST /api/rpg/action must be a JSON request from this origin.
        content_type = (self.headers.get("Content-Type") or "").split(";", 1)[0].strip().lower()
        if content_type != "application/json":
            self._send_json(415, {"ok": False, "reason": "unsupported_media_type"})
            return
        origin = self.headers.get("Origin")
        if origin:
            origin_host = urllib.parse.urlparse(origin).netloc.lower()
            host_header = (self.headers.get("Host") or "").lower()
            if not origin_host or origin_host != host_header:
                self._send_json(403, {"ok": False, "reason": "cross_origin_forbidden"})
                return

        try:
            length = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            length = 0
        if length > 4096:
            self._send_json(413, {"ok": False, "reason": "payload_too_large"})
            return
        try:
            raw = self.rfile.read(length) if length > 0 else b""
            body = json.loads(raw.decode("utf-8")) if raw else {}
        except (ValueError, UnicodeDecodeError):
            self._send_json(400, {"ok": False, "reason": "invalid_json"})
            return
        if not isinstance(body, dict):
            self._send_json(400, {"ok": False, "reason": "invalid_json"})
            return

        # Global per-client cap also bounds invalid-token discovery attempts.
        # Only a trusted proxy may supply X-Forwarded-For.
        client_ip = self._rpg_client_ip()
        if self.server.action_rate_limited(f"client:{client_ip}"):
            self._send_json(429, {"ok": False, "reason": "rate_limited"})
            return

        token = self._bearer_token() or str(body.get("token") or "")
        bridge_dir = _rpg_bridge_dir(self.server.cstrike_dir)
        sess = _load_valid_session(bridge_dir, token)
        if sess is None:
            self._send_json(401, {"ok": False, "reason": "invalid_or_expired_session"})
            return
        if not self._session_ip_allowed(sess, client_ip):
            self._send_json(403, {"ok": False, "reason": "ip_mismatch"})
            return
        if self.server.action_rate_limited(
            f"session:{token}",
            self.server.session_action_rate_per_min,
        ):
            self._send_json(429, {"ok": False, "reason": "rate_limited"})
            return

        action = str(body.get("action") or "")
        if action not in RPG_ACTIONS:
            self._send_json(400, {"ok": False, "reason": "invalid_action"})
            return
        if action in ("register", "login") and not self._is_secure_rpg_request():
            self._send_json(426, {"ok": False, "reason": "https_required_for_auth"})
            return

        # Per-session cap tied to the 16-slot action_semaphore: a single
        # session may hold at most a quarter of the bridge slots.
        if not self.server.session_inflight_acquire(token):
            self._send_json(429, {"ok": False, "reason": "rate_limited"})
            return

        # Concurrency cap (M11): never queue unbounded bridge requests.
        sem = self.server.action_semaphore
        if not sem.acquire(blocking=False):
            self.server.session_inflight_release(token)
            self._send_json(429, {"ok": False, "reason": "server_busy"})
            return

        req_id = secrets.token_hex(12)
        payload = {
            "reqId": req_id,
            "token": token,
            "action": action,
            "treeKey": body.get("treeKey", ""),
            "nodeId": body.get("nodeId", ""),
            "username": body.get("username", ""),
            "password": body.get("password", ""),
        }
        os.makedirs(bridge_dir, exist_ok=True)
        _secure_dir(bridge_dir)
        _secure_dir(os.path.join(bridge_dir, "sessions"))
        req_path = os.path.join(bridge_dir, f"req_{req_id}.json")
        tmp_path = req_path + ".tmp"
        try:
            try:
                # Owner-only (0600) request file (H9).
                fd = os.open(tmp_path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
                with os.fdopen(fd, "w", encoding="utf-8") as fh:
                    json.dump(payload, fh)
                os.replace(tmp_path, req_path)
            except OSError:
                try:
                    os.remove(tmp_path)
                except OSError:
                    pass
                self._send_json(500, {"ok": False, "reason": "bridge_write_failed"})
                return

            res_path = os.path.join(bridge_dir, f"res_{req_id}.json")
            timeout = getattr(self.server, "rpg_rpc_timeout", 2.5)
            deadline = time.monotonic() + timeout
            poll_delay = 0.01
            result = None
            while time.monotonic() < deadline:
                if os.path.exists(res_path):
                    try:
                        with open(res_path, "r", encoding="utf-8") as fh:
                            result = json.load(fh)
                        os.remove(res_path)
                        break
                    except (OSError, ValueError):
                        # Partial write by the game server; keep polling.
                        pass
                time.sleep(poll_delay)
                poll_delay = min(0.05, poll_delay * 2)

            # Remove req_path before sending the HTTP response so callers that
            # inspect bridge_dir immediately after receiving 200/504 cannot
            # race with the finally block cleanup.
            try:
                os.remove(req_path)
            except OSError:
                pass

            if result is not None:
                if isinstance(result, dict):
                    result = dict(result)
                    if "snapshot" in result:
                        result["snapshot"] = _sanitize_snapshot(result.get("snapshot"))
                    self._send_json(200, result)
                else:
                    self._send_json(200, {"ok": True, "result": result})
            else:
                self._send_json(504, {"ok": False, "reason": "server_timeout"})
        finally:
            # Always clean up the bridge request file and release the slots
            # (H9/M11 + per-session inflight cap).
            try:
                os.remove(req_path)
            except OSError:
                pass
            sem.release()
            self.server.session_inflight_release(token)

    def _handle_request(self, send_body: bool):
        raw_path = self.path.split("?", 1)[0].split("#", 1)[0]
        path = urllib.parse.unquote(raw_path)

        if path == "/healthz":
            self.server.refresh_web_base_url()
            self._send_empty(200, b"ok\n", extra_headers=(("X-ReZE-Service", "fastdl"),))
            return

        if path == "/readyz":
            self._handle_readyz()
            return

        if path == "/metrics":
            self._handle_metrics()
            return

        if path in ("/rpg", "/rpg/"):
            if not self._require_secure_rpg_request():
                return
            self._handle_rpg_page()
            return

        if path.startswith("/rpg/assets/"):
            if not self._require_secure_rpg_request():
                return
            self._handle_rpg_asset(path[len("/rpg/assets/"):])
            return

        if path == "/api/rpg/state":
            if not self._require_secure_rpg_request():
                return
            self._handle_rpg_state()
            return

        if not path.startswith("/cstrike/"):
            self._send_empty(403, b"403 Forbidden\n")
            return

        rel = path[len("/cstrike/"):].lstrip("/")
        if not is_allowed_fastdl_relpath(rel):
            self._send_empty(403, b"403 Forbidden\n")
            return

        cstrike_root = self.server.cstrike_dir
        candidate = resolve_case_insensitive(cstrike_root, rel)
        if candidate is None:
            self._send_empty(404, b"404 Not Found\n")
            return

        real_target = os.path.realpath(candidate)
        try:
            contained = os.path.commonpath([cstrike_root, real_target]) == cstrike_root
        except ValueError:
            contained = False
        if not contained:
            self._send_empty(403, b"403 Forbidden\n")
            return

        # Symlink allowlist enforcement (H8): the resolved target must itself
        # be an allowlisted FastDL asset, not merely live under cstrike/.
        real_rel = os.path.relpath(real_target, cstrike_root).replace(os.sep, "/")
        if not is_allowed_fastdl_relpath(real_rel):
            self._send_empty(403, b"403 Forbidden\n")
            return

        # Open with O_NOFOLLOW and validate through fstat so the descriptor
        # we serve is exactly the file we inspected (no TOCTOU window).
        try:
            fd = os.open(real_target, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0))
        except OSError:
            self._send_empty(404, b"404 Not Found\n")
            return
        try:
            st = os.fstat(fd)
            if not stat.S_ISREG(st.st_mode):
                raise ValueError("not a regular file")
        except (OSError, ValueError):
            os.close(fd)
            self._send_empty(404, b"404 Not Found\n")
            return
        fh = os.fdopen(fd, "rb")

        with fh:
            self.send_response(200)
            self.send_header("Content-Type", "application/octet-stream")
            self.send_header("Content-Length", str(st.st_size))
            self.send_header("Cache-Control", "public, max-age=3600")
            self.send_header("Connection", "close")
            self.end_headers()
            if send_body:
                try:
                    shutil.copyfileobj(fh, self.wfile, length=65536)
                except self.CONN_ERRORS:
                    self.close_connection = True

    def do_GET(self):
        self._handle_request(send_body=True)

    def do_HEAD(self):
        self._handle_request(send_body=False)

    def do_POST(self):
        raw_path = self.path.split("?", 1)[0].split("#", 1)[0]
        path = urllib.parse.unquote(raw_path)
        if path != "/api/rpg/action":
            self._send_json(404, {"ok": False, "reason": "not_found"})
            return
        if not self._require_secure_rpg_request():
            return
        self._handle_rpg_action()

    def log_request(self, code="-", size="-"):
        # Redact session tokens (?t= / ?token=, case- and encoding-insensitive) from access logs (H10).
        self.log_message('"%s" %s %s',
                         redact_request_line(self.requestline),
                         str(code), str(size))

    def log_message(self, fmt, *args):
        line = "%s - - [%s] %s" % (
            self.address_string(),
            self.log_date_time_string(),
            fmt % args,
        )
        if _LOG.handlers:
            _LOG.info(line)
        else:
            sys.stdout.write(line + "\n")
            sys.stdout.flush()

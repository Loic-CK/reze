import hashlib
import http.server
import ipaddress
import json
import os
import secrets
import shutil
import socket
import socketserver
import sys
import threading
import time
import urllib.parse

from fastdl_config import (
    _rpg_bridge_dir,
    _secure_dir,
    web_css_path,
    web_html_path,
    web_js_path,
    web_rpg_dir,
)
from fastdl_security import (
    _REDACT_TOKEN_RE,
    _TokenBucket,
    _load_valid_session,
    _sanitize_snapshot,
    is_allowed_fastdl_relpath,
    resolve_case_insensitive,
    RPG_ACTIONS,
    RPG_WEB_ASSETS,
)
from fastdl_process import _LOG


class BoundedThreadingMixIn(socketserver.ThreadingMixIn):
    """ThreadingMixIn with a hard cap on concurrent connections.

    When the cap (max_connections) is reached, the new connection is answered
    with 503 and closed instead of spawning another thread. The slot is
    always released when the worker thread finishes.
    """

    daemon_threads = True

    def __init__(self, *args, **kwargs):
        self.max_connections = int(os.environ.get("FASTDL_MAX_CONNECTIONS", "32"))
        self._conn_slots = threading.BoundedSemaphore(self.max_connections)
        super().__init__(*args, **kwargs)

    def process_request(self, request, client_address):
        if not self._conn_slots.acquire(blocking=False):
            self._reject_saturated(request)
            return
        super().process_request(request, client_address)

    def process_request_thread(self, request, client_address):
        try:
            super().process_request_thread(request, client_address)
        finally:
            self._conn_slots.release()

    def _reject_saturated(self, request):
        body = b"503 server saturated\n"
        try:
            request.sendall(
                b"HTTP/1.1 503 Service Unavailable\r\n"
                b"Content-Type: text/plain; charset=utf-8\r\n"
                + f"Content-Length: {len(body)}\r\n".encode("ascii")
                + b"Connection: close\r\n"
                b"Referrer-Policy: no-referrer\r\n"
                b"X-Content-Type-Options: nosniff\r\n"
                b"X-Frame-Options: DENY\r\n"
                b"\r\n" + body
            )
        except OSError:
            pass
        finally:
            self.shutdown_request(request)


class FastDLServer(BoundedThreadingMixIn, http.server.HTTPServer):
    allow_reuse_address = True

    def __init__(
        self,
        server_address,
        handler_class,
        cstrike_dir: str,
        socket_timeout: float = 15.0,
        public_origin: str = "",
    ):
        self.cstrike_dir = os.path.realpath(cstrike_dir)
        self.socket_timeout = socket_timeout
        configured_origin = ""
        config_path = os.path.join(
            self.cstrike_dir, "addons", "reze", "configs", "rpg.json"
        )
        try:
            with open(config_path, "r", encoding="utf-8") as fh:
                config = json.load(fh)
            configured_origin = str(
                config.get("web", {}).get("base_url", "") or ""
            ).strip()
        except FileNotFoundError:
            pass
        except (OSError, ValueError, AttributeError) as exc:
            raise ValueError(f"Invalid FastDL RPG config at {config_path}: {exc}") from exc
        self.public_origin = (
            str(public_origin or "").strip().rstrip("/")
            or configured_origin.rstrip("/")
        )
        trusted = os.environ.get(
            "FASTDL_TRUSTED_PROXIES",
            "127.0.0.0/8,::1/128",
        )
        try:
            self.trusted_proxy_networks = [
                ipaddress.ip_network(item.strip(), strict=False)
                for item in trusted.split(",")
                if item.strip()
            ]
        except ValueError as exc:
            raise ValueError("FASTDL_TRUSTED_PROXIES contains an invalid CIDR") from exc
        if self.public_origin:
            parsed = urllib.parse.urlparse(self.public_origin)
            if (
                parsed.scheme.lower() != "https"
                or not parsed.netloc
                or parsed.path not in ("", "/")
                or parsed.query
                or parsed.fragment
            ):
                raise ValueError(
                    "FastDL public origin must be an absolute HTTPS origin"
                )
        self.rpg_rpc_timeout = 2.5
        # Cap concurrent /api/rpg/action bridge round-trips (M11).
        self.action_semaphore = threading.BoundedSemaphore(16)
        # Per-client discovery cap plus a tighter per-session action budget.
        self.action_rate_per_min = float(
            os.environ.get("FASTDL_ACTION_RATE_PER_MIN", "120")
        )
        self.session_action_rate_per_min = float(
            os.environ.get("FASTDL_SESSION_ACTION_RATE_PER_MIN", "12")
        )
        self._rate_lock = threading.Lock()
        self._rate_buckets = {}  # client IP -> _TokenBucket
        # Per-session cap on in-flight actions, tied to the 16 action slots:
        # one session can never occupy more than a quarter of the pool.
        self._session_lock = threading.Lock()
        self._session_inflight = {}  # session token -> in-flight count
        self._max_session_inflight = max(1, 16 // 4)
        self._last_web_base_url = None
        # A bind host containing ":" is an IPv6 literal (e.g. "::" or "::1"),
        # so the listening socket must be created with AF_INET6.
        bind_host = str(server_address[0] or "")
        if ":" in bind_host:
            self.address_family = socket.AF_INET6
        super().__init__(server_address, handler_class)
        self.refresh_web_base_url()

    def action_rate_limited(self, key: str, rate_per_min=None) -> bool:
        """True when a client or session has exhausted its POST action budget."""
        rate = (
            self.action_rate_per_min
            if rate_per_min is None
            else rate_per_min
        )
        refill = rate / 60.0
        with self._rate_lock:
            bucket = self._rate_buckets.get(key)
            if bucket is None:
                if len(self._rate_buckets) > 4096:
                    now = time.monotonic()
                    self._rate_buckets = {
                        ip: b for ip, b in self._rate_buckets.items()
                        if now - b.last < 120.0
                    }
                bucket = _TokenBucket(rate, refill)
                self._rate_buckets[key] = bucket
            return not bucket.try_consume()

    def session_inflight_acquire(self, token: str) -> bool:
        with self._session_lock:
            n = self._session_inflight.get(token, 0)
            if n >= self._max_session_inflight:
                return False
            self._session_inflight[token] = n + 1
            return True

    def session_inflight_release(self, token: str) -> None:
        with self._session_lock:
            n = self._session_inflight.get(token, 0)
            if n <= 1:
                self._session_inflight.pop(token, None)
            else:
                self._session_inflight[token] = n - 1

    def refresh_web_base_url(self) -> str:
        """Publish the configured RPG origin, or the loopback development origin."""
        host, port = self.server_address[0], int(self.server_address[1])
        if self.public_origin:
            url = self.public_origin
        else:
            if not host or host in ("0.0.0.0", "::"):
                host = "127.0.0.1"
            elif ":" in host and not host.startswith("["):
                host = f"[{host}]"
            url = f"http://{host}:{port}"
        bridge_dir = _rpg_bridge_dir(self.cstrike_dir)
        target = os.path.join(bridge_dir, "web_base_url.txt")
        # Avoid churn/race on /healthz: skip the rewrite when the URL is
        # unchanged and the file is still on disk (L13).
        if self._last_web_base_url == url and os.path.isfile(target):
            return url
        tmp = f"{target}.{secrets.token_hex(4)}.tmp"
        try:
            os.makedirs(bridge_dir, exist_ok=True)
            _secure_dir(bridge_dir)
            _secure_dir(os.path.join(bridge_dir, "sessions"))
            fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
            with os.fdopen(fd, "w", encoding="utf-8") as fh:
                fh.write(url + "\n")
            os.replace(tmp, target)
            self._last_web_base_url = url
        except OSError:
            pass
        return url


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
        try:
            return ipaddress.ip_address(self.client_address[0])
        except (AttributeError, ValueError):
            return None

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
            forwarded = str(self.headers.get("X-Forwarded-For") or "").split(",", 1)[0]
            try:
                return str(ipaddress.ip_address(forwarded.strip()))
            except ValueError:
                pass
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
        if self._peer_is_loopback() and self._host_name() in ("localhost", "127.0.0.1", "::1"):
            return True
        if not self.server.public_origin:
            return False
        forwarded = str(self.headers.get("X-Forwarded-Proto") or "").split(",", 1)[0]
        public = urllib.parse.urlparse(self.server.public_origin)
        public_host = (public.hostname or "").lower()
        return (
            self._peer_is_trusted_proxy()
            and forwarded.strip().lower() == "https"
            and self._host_name() == public_host
        )

    def _require_secure_rpg_request(self) -> bool:
        if self._is_secure_rpg_request():
            return True
        self._send_json(
            426,
            {"ok": False, "reason": "https_required"},
            cache_control="no-store",
        )
        return False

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

    def _send_empty(self, code: int, body: bytes = b"", content_type: str = "text/plain; charset=utf-8"):
        try:
            self.send_response(code)
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(body)))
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

    def _handle_rpg_state(self):
        token = self._bearer_token()
        bridge_dir = _rpg_bridge_dir(self.server.cstrike_dir)
        sess = _load_valid_session(bridge_dir, token)
        if sess is None:
            self._send_json(401, {"ok": False, "reason": "invalid_or_expired_session"})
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
            self._send_empty(200, b"ok\n")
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
        if not real_target.startswith(cstrike_root + os.sep):
            self._send_empty(403, b"403 Forbidden\n")
            return

        # Symlink allowlist enforcement (H8): the resolved target must itself
        # be an allowlisted FastDL asset, not merely live under cstrike/.
        real_rel = os.path.relpath(real_target, cstrike_root).replace(os.sep, "/")
        if not is_allowed_fastdl_relpath(real_rel):
            self._send_empty(403, b"403 Forbidden\n")
            return

        if not os.path.isfile(real_target):
            self._send_empty(404, b"404 Not Found\n")
            return

        try:
            st = os.stat(real_target)
            fh = open(real_target, "rb")
        except OSError:
            self._send_empty(404, b"404 Not Found\n")
            return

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
        # Redact session tokens (?t= / ?token=) from access logs (H10).
        self.log_message('"%s" %s %s',
                         _REDACT_TOKEN_RE.sub(r"\1REDACTED", self.requestline),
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

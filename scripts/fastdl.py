#!/usr/bin/env python3
"""
ReZE Local HTTP FastDL Sidecar Server for Counter-Strike 1.6 (GoldSrc).

Serves /cstrike/<relpath> from hlds/cstrike/<relpath> with a strict security
allowlist so only game assets (maps, models, sound, sprites, gfx, overviews,
top-level .wad files) are exposed while server configs, addons, logs, and
credentials return 403 Forbidden.
"""

import argparse
import http.server
import json
import os
import re
import secrets
import shutil
import socket
import socketserver
import subprocess
import sys
import threading
import time
import urllib.parse

ALLOWED_TOP_DIRS = frozenset({"maps", "models", "sound", "sprites", "gfx", "overviews"})
ALLOWED_EXTENSIONS = frozenset({
    ".bsp", ".res", ".txt", ".wad", ".mdl",
    ".wav", ".mp3", ".spr", ".tga", ".bmp",
})

# Self-contained RPG web UI (PoE-style skill tree SPA) served at /rpg.
_WEB_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "web")
web_html_path = os.path.join(_WEB_DIR, "rpg_tree.html")
web_css_path = os.path.join(_WEB_DIR, "rpg_tree.css")
web_js_path = os.path.join(_WEB_DIR, "rpg_tree.js")

# RPG web sessions are minted by the game server as 24-64 lowercase hex chars.
TOKEN_RE = re.compile(r"^[0-9a-f]{24,64}$")

# Session tokens carried in query strings must never land in access logs.
_REDACT_TOKEN_RE = re.compile(r"([?&](?:t|token)=)[^&\s]+")

RPG_ACTIONS = frozenset({"allocate", "refund", "respec", "register", "login", "refresh"})

# Credential material that must never leave the server over HTTP.
RPG_SENSITIVE_KEYS = frozenset({"salt", "passHash", "tokenHashes"})


def _rpg_bridge_dir(cstrike_dir: str) -> str:
    return os.path.join(cstrike_dir, "addons", "reze", "data", "rpg_bridge")


def _secure_dir(path: str) -> None:
    """Best-effort owner-only (0700) permissions on a sensitive bridge directory."""
    try:
        os.chmod(path, 0o700)
    except OSError:
        pass


def _detect_lan_ip() -> str:
    """Return the host's primary outbound LAN IPv4 without sending packets."""
    try:
        sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        try:
            sock.connect(("1.1.1.1", 80))
            ip = sock.getsockname()[0]
            if ip and not ip.startswith("127."):
                return ip
        finally:
            sock.close()
    except OSError:
        pass
    return "127.0.0.1"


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
        with open(session_path, "r", encoding="utf-8") as fh:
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


def resolve_default_cstrike_dir() -> str:
    script_dir = os.path.dirname(os.path.abspath(__file__))
    root_dir = os.path.dirname(script_dir)

    env_root = os.environ.get("REZE_HLDS_ROOT")
    if env_root and os.path.isdir(os.path.join(env_root, "hlds", "cstrike")):
        return os.path.realpath(os.path.join(env_root, "hlds", "cstrike"))

    direct = os.path.join(root_dir, "hlds", "cstrike")
    if os.path.isdir(direct):
        return os.path.realpath(direct)

    try:
        git_common = subprocess.check_output(
            ["git", "-C", root_dir, "rev-parse", "--git-common-dir"],
            text=True,
            stderr=subprocess.DEVNULL,
        ).strip()
        if not os.path.isabs(git_common):
            git_common = os.path.join(root_dir, git_common)
        main_root = os.path.dirname(os.path.abspath(git_common))
        candidate = os.path.join(main_root, "hlds", "cstrike")
        if os.path.isdir(candidate):
            return os.path.realpath(candidate)
    except Exception:
        pass

    return os.path.realpath(direct)


def is_allowed_fastdl_relpath(rel: str) -> bool:
    if not rel or "\\" in rel or "\x00" in rel:
        return False

    parts = rel.split("/")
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


def resolve_case_insensitive(base_dir: str, rel: str):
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


class FastDLServer(socketserver.ThreadingMixIn, http.server.HTTPServer):
    daemon_threads = True
    allow_reuse_address = True

    def __init__(self, server_address, handler_class, cstrike_dir: str, socket_timeout: float = 15.0):
        self.cstrike_dir = os.path.realpath(cstrike_dir)
        self.socket_timeout = socket_timeout
        self.rpg_rpc_timeout = 2.5
        # Cap concurrent /api/rpg/action bridge round-trips (M11).
        self.action_semaphore = threading.BoundedSemaphore(16)
        self._last_web_base_url = None
        # A bind host containing ":" is an IPv6 literal (e.g. "::" or "::1"),
        # so the listening socket must be created with AF_INET6.
        bind_host = str(server_address[0] or "")
        if ":" in bind_host:
            self.address_family = socket.AF_INET6
        super().__init__(server_address, handler_class)
        self.refresh_web_base_url()

    def refresh_web_base_url(self) -> str:
        """Publish FastDL's active HTTP origin for the in-game /rpg MOTD launcher."""
        host, port = self.server_address[0], int(self.server_address[1])
        if not host or host in ("0.0.0.0", "::"):
            host = _detect_lan_ip()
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
            self.send_header("Connection", "close")
            self.end_headers()
            if self.command != "HEAD":
                self.wfile.write(body)
        except self.CONN_ERRORS:
            self.close_connection = True

    def _handle_rpg_state(self):
        query = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query)
        token = (query.get("t") or [""])[0]
        bridge_dir = _rpg_bridge_dir(self.server.cstrike_dir)
        sess = _load_valid_session(bridge_dir, token)
        if sess is None:
            self._send_json(401, {"ok": False, "reason": "invalid_or_expired_session"})
            return
        self._send_json(200, {"ok": True, "snapshot": _sanitize_snapshot(sess.get("snapshot"))})

    def _handle_rpg_action(self):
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

        token = str(body.get("token") or "")
        bridge_dir = _rpg_bridge_dir(self.server.cstrike_dir)
        sess = _load_valid_session(bridge_dir, token)
        if sess is None:
            self._send_json(401, {"ok": False, "reason": "invalid_or_expired_session"})
            return

        action = str(body.get("action") or "")
        if action not in RPG_ACTIONS:
            self._send_json(400, {"ok": False, "reason": "invalid_action"})
            return

        # Concurrency cap (M11): never queue unbounded bridge requests.
        sem = self.server.action_semaphore
        if not sem.acquire(blocking=False):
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
            deadline = time.time() + timeout
            result = None
            while time.time() < deadline:
                if os.path.exists(res_path):
                    try:
                        with open(res_path, "r", encoding="utf-8") as fh:
                            result = json.load(fh)
                        os.remove(res_path)
                        break
                    except (OSError, ValueError):
                        # Partial write by the game server; keep polling.
                        pass
                time.sleep(0.025)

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
            # Always clean up the bridge request file and release the slot (H9/M11).
            try:
                os.remove(req_path)
            except OSError:
                pass
            sem.release()

    def _handle_request(self, send_body: bool):
        raw_path = self.path.split("?", 1)[0].split("#", 1)[0]
        path = urllib.parse.unquote(raw_path)

        if path == "/healthz":
            self.server.refresh_web_base_url()
            self._send_empty(200, b"ok\n")
            return

        if path in ("/rpg", "/rpg/"):
            self._handle_rpg_page()
            return

        if path == "/api/rpg/state":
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
        self._handle_rpg_action()

    def log_request(self, code="-", size="-"):
        # Redact session tokens (?t= / ?token=) from access logs (H10).
        self.log_message('"%s" %s %s',
                         _REDACT_TOKEN_RE.sub(r"\1REDACTED", self.requestline),
                         str(code), str(size))

    def log_message(self, fmt, *args):
        sys.stdout.write("%s - - [%s] %s\n" % (
            self.address_string(),
            self.log_date_time_string(),
            fmt % args,
        ))
        sys.stdout.flush()


def daemonize(pid_file: str, log_file: str):
    pid = os.fork()
    if pid > 0:
        if pid_file:
            with open(pid_file, "w", encoding="utf-8") as pf:
                pf.write(f"{pid}\n")
        os._exit(0)

    os.setsid()
    os.umask(0o022)

    devnull_fd = os.open(os.devnull, os.O_RDONLY)
    os.dup2(devnull_fd, 0)
    if devnull_fd > 2:
        os.close(devnull_fd)

    if log_file:
        os.makedirs(os.path.dirname(os.path.abspath(log_file)), exist_ok=True)
        log_fd = os.open(log_file, os.O_WRONLY | os.O_CREAT | os.O_APPEND, 0o644)
    else:
        log_fd = os.open(os.devnull, os.O_WRONLY)

    os.dup2(log_fd, 1)
    os.dup2(log_fd, 2)
    if log_fd > 2:
        os.close(log_fd)


def main():
    parser = argparse.ArgumentParser(description="ReZE Local HTTP FastDL Sidecar")
    parser.add_argument("--bind", default=os.environ.get("FASTDL_BIND", "0.0.0.0"), help="Bind address (default: 0.0.0.0)")
    parser.add_argument("--port", type=int, default=int(os.environ.get("FASTDL_PORT", "8080")), help="Listen port (default: 8080)")
    parser.add_argument("--cstrike-dir", default=resolve_default_cstrike_dir(), help="Path to hlds/cstrike directory")
    parser.add_argument("--timeout", type=float, default=float(os.environ.get("FASTDL_TIMEOUT", "15.0")), help="Per-connection socket timeout in seconds (default: FASTDL_TIMEOUT env or 15.0)")
    parser.add_argument("--daemon", action="store_true", help="Fork into background after binding socket")
    parser.add_argument("--pid-file", default="", help="Write PID to file")
    parser.add_argument("--log-file", default="", help="Redirect stdout/stderr to log file when daemonized")
    args = parser.parse_args()

    if not os.path.isdir(args.cstrike_dir):
        print(f"[fastdl] ERROR: cstrike directory not found: {args.cstrike_dir}", file=sys.stderr)
        sys.exit(1)

    server = FastDLServer((args.bind, args.port), FastDLRequestHandler, args.cstrike_dir, socket_timeout=args.timeout)

    if args.daemon:
        daemonize(args.pid_file, args.log_file)
    elif args.pid_file:
        with open(args.pid_file, "w", encoding="utf-8") as pf:
            pf.write(f"{os.getpid()}\n")

    print(f"[fastdl] Serving {server.cstrike_dir} at http://{args.bind}:{args.port}/cstrike/ (pid={os.getpid()})")
    sys.stdout.flush()

    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()

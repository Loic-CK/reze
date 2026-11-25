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
import os
import shutil
import socket
import socketserver
import subprocess
import sys
import urllib.parse

ALLOWED_TOP_DIRS = frozenset({"maps", "models", "sound", "sprites", "gfx", "overviews"})
ALLOWED_EXTENSIONS = frozenset({
    ".bsp", ".res", ".txt", ".wad", ".mdl",
    ".wav", ".mp3", ".spr", ".tga", ".bmp",
})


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
        super().__init__(server_address, handler_class)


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

    def _handle_request(self, send_body: bool):
        raw_path = self.path.split("?", 1)[0].split("#", 1)[0]
        path = urllib.parse.unquote(raw_path)

        if path == "/healthz":
            self._send_empty(200, b"ok\n")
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

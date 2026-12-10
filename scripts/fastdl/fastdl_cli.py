import argparse
import os
import sys

from fastdl_config import CSTRIKE_DIR_TRIED, resolve_default_cstrike_dir
from fastdl_http import FastDLRequestHandler, FastDLServer
from fastdl_process import _write_pid_file, configure_logging, daemonize
from fastdl_webhooks import WebhookBridgeWorker


def main():
    """Run the FastDL HTTP sidecar until shutdown; exit with status 1 for a missing tree."""
    parser = argparse.ArgumentParser(description="ReZE Local HTTP FastDL Sidecar")
    parser.add_argument(
        "--bind",
        default=os.environ.get("FASTDL_BIND", "0.0.0.0"),
        help="Bind address for FastDL assets (default: 0.0.0.0; /rpg stays loopback/HTTPS-only)",
    )
    parser.add_argument("--port", type=int, default=int(os.environ.get("FASTDL_PORT", "8080")), help="Listen port (default: 8080)")
    parser.add_argument(
        "--public-origin",
        default=os.environ.get("FASTDL_PUBLIC_URL", ""),
        help="Public HTTPS origin for an operator-managed TLS reverse proxy",
    )
    parser.add_argument("--cstrike-dir", default=None,
                        help="Path to hlds/cstrike directory (default: auto-detect; honors CSTRIKE_DIR / REZE_HLDS_ROOT env vars)")
    parser.add_argument("--timeout", type=float, default=float(os.environ.get("FASTDL_TIMEOUT", "15.0")), help="Per-connection socket timeout in seconds (default: FASTDL_TIMEOUT env or 15.0)")
    parser.add_argument("--daemon", action="store_true", help="Fork into background after binding socket")
    parser.add_argument("--pid-file", default="", help="Write PID to file (0600)")
    parser.add_argument("--log-file", default="", help="Rotating log file (0600, 5 MiB x 3 backups); used in daemon and foreground mode")
    args = parser.parse_args()

    explicit_cstrike = args.cstrike_dir is not None
    cstrike_dir = args.cstrike_dir or resolve_default_cstrike_dir()

    if not os.path.isdir(cstrike_dir):
        print(f"[fastdl] ERROR: cstrike directory not found: {cstrike_dir}", file=sys.stderr)
        if not explicit_cstrike:
            print("[fastdl] Locations tried:", file=sys.stderr)
            for cand in CSTRIKE_DIR_TRIED:
                print(f"[fastdl]   - {cand}", file=sys.stderr)
            print("[fastdl] Set CSTRIKE_DIR (or REZE_HLDS_ROOT) or pass --cstrike-dir "
                  "pointing at your hlds/cstrike directory.", file=sys.stderr)
        sys.exit(1)

    if args.log_file:
        configure_logging(args.log_file)

    try:
        server = FastDLServer(
            (args.bind, args.port),
            FastDLRequestHandler,
            cstrike_dir,
            socket_timeout=args.timeout,
            public_origin=args.public_origin,
        )
    except ValueError as exc:
        print(f"[fastdl] ERROR: {exc}", file=sys.stderr)
        sys.exit(2)

    if args.daemon:
        daemonize(args.pid_file, args.log_file)
    elif args.pid_file:
        _write_pid_file(args.pid_file, os.getpid())

    published = server.refresh_web_base_url()
    print(f"[fastdl] Serving {server.cstrike_dir} at http://{args.bind}:{args.port}/cstrike/ "
          f"(RPG origin {published}, pid={os.getpid()})")
    sys.stdout.flush()

    webhook_worker = WebhookBridgeWorker(server.cstrike_dir)

    try:
        webhook_worker.start()
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        webhook_worker.stop(timeout=2.0)
        server.server_close()

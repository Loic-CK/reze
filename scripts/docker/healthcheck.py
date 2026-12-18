#!/usr/bin/env python3
"""Container healthcheck for ReZE HLDS (and optional FastDL sidecar).

Checks:
  1. A non-zombie ``hlds_linux`` process exists in /proc.
  2. An A2S_INFO UDP query to 127.0.0.1:<PORT> receives a valid GoldSrc
     response (0x49/0x6d), handling S2C_CHALLENGE (0x41) retry cleanly.
  3. When FASTDL=1, GET http://127.0.0.1:<FASTDL_PORT>/healthz returns 200 ok.

Exits 0 when healthy, 1 otherwise with a concise single-line reason on stderr.
"""

from __future__ import annotations

import argparse
import os
from pathlib import Path
import socket
import struct
import sys
import time
import urllib.error
import urllib.request

A2S_HEADER = b"\xff\xff\xff\xff"
A2S_INFO_QUERY = A2S_HEADER + b"TSource Engine Query\x00"
A2S_CHALLENGE = 0x41
A2S_INFO_NEW = 0x49
A2S_INFO_OLD = 0x6D


def _parse_port(raw: str | None, fallback: int) -> int:
    if raw is None or raw.strip() == "":
        return fallback
    value = int(raw.strip())
    if not (1 <= value <= 65535):
        raise ValueError(f"port out of range: {value}")
    return value


def _resolve_fastdl_port(explicit: int | None) -> int:
    if explicit is not None:
        return explicit
    env_port = os.environ.get("FASTDL_PORT", "").strip()
    if env_port:
        return _parse_port(env_port, 8080)
    port_file_env = os.environ.get("FASTDL_PORT_FILE", "").strip()
    if port_file_env:
        port_file = Path(port_file_env)
    else:
        runtime_dir = os.environ.get("FASTDL_RUNTIME_DIR", "").strip()
        if runtime_dir:
            port_file = Path(runtime_dir) / "fastdl.port"
        else:
            data_dir = os.environ.get("REZE_DATA_DIR", "/data").strip() or "/data"
            port_file = (
                Path(data_dir)
                / "hlds"
                / "cstrike"
                / "addons"
                / "reze"
                / "data"
                / "fastdl"
                / "fastdl.port"
            )
    try:
        recorded = port_file.read_text(encoding="utf-8").strip()
        if recorded.isdigit():
            return _parse_port(recorded, 8080)
    except (OSError, ValueError):
        pass
    return 8080


def find_hlds_pid(proc_dir: Path | str = "/proc") -> int | None:
    """Return the PID of a live (non-zombie) hlds_linux process, or None."""
    root = Path(proc_dir)
    try:
        entries = list(root.iterdir())
    except OSError:
        return None
    for entry in entries:
        if not entry.name.isdigit():
            continue
        try:
            comm = (entry / "comm").read_text(encoding="utf-8", errors="ignore").strip()
            if comm != "hlds_linux":
                continue
            stat_text = (entry / "stat").read_text(encoding="utf-8", errors="ignore")
            rparen = stat_text.rfind(")")
            if rparen != -1:
                fields = stat_text[rparen + 2 :].split()
                if fields and fields[0] == "Z":
                    continue
            return int(entry.name)
        except (OSError, ValueError):
            continue
    return None


def probe_a2s(host: str, port: int, timeout: float = 2.0) -> tuple[bool, str]:
    """Send an A2S_INFO query and verify a valid GoldSrc reply."""
    deadline = time.monotonic() + max(0.1, timeout)
    challenge_sent = False
    payload = A2S_INFO_QUERY
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sock:
        try:
            sock.connect((host, port))
            for _ in range(2):
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    return False, f"a2s timeout on {host}:{port}"
                sock.settimeout(remaining)
                sock.send(payload)
                data = sock.recv(4096)
                if len(data) < 5 or data[:4] != A2S_HEADER:
                    return False, f"invalid a2s header from {host}:{port}"
                packet_type = data[4]
                if packet_type in (A2S_INFO_NEW, A2S_INFO_OLD):
                    if len(data) <= 5:
                        return False, f"truncated a2s info from {host}:{port}"
                    return True, "ok"
                if packet_type == A2S_CHALLENGE:
                    if challenge_sent:
                        return False, f"repeated a2s challenge from {host}:{port}"
                    if len(data) < 9:
                        return False, f"truncated a2s challenge from {host}:{port}"
                    # Validate 4-byte challenge field exists and echo it back.
                    challenge = struct.unpack("<4s", data[5:9])[0]
                    payload = A2S_INFO_QUERY + challenge
                    challenge_sent = True
                    continue
                return False, f"unexpected a2s packet 0x{packet_type:02x} from {host}:{port}"
        except TimeoutError:
            return False, f"a2s timeout on {host}:{port}"
        except OSError as exc:
            return False, f"a2s error on {host}:{port}: {exc}"
    return False, f"a2s query failed on {host}:{port}"


def probe_fastdl(host: str, port: int, timeout: float = 1.5) -> tuple[bool, str]:
    """Probe the local FastDL /healthz endpoint."""
    url = f"http://{host}:{port}/healthz"
    req = urllib.request.Request(url, method="GET")
    try:
        with urllib.request.urlopen(req, timeout=max(0.1, timeout)) as resp:
            status = getattr(resp, "status", resp.getcode())
            body = resp.read(64).decode("utf-8", errors="replace").strip()
            if status != 200:
                return False, f"fastdl healthz HTTP {status} on {host}:{port}"
            if body != "ok":
                return False, f"fastdl healthz unexpected body on {host}:{port}"
            return True, "ok"
    except urllib.error.HTTPError as exc:
        code = exc.code
        exc.close()
        return False, f"fastdl healthz HTTP {code} on {host}:{port}"
    except (urllib.error.URLError, TimeoutError, OSError) as exc:
        return False, f"fastdl healthz error on {host}:{port}: {exc}"


def run_healthcheck(
    host: str,
    port: int,
    timeout: float,
    fastdl_enabled: bool,
    fastdl_port: int,
    fastdl_timeout: float = 1.5,
    proc_dir: Path | str = "/proc",
) -> tuple[bool, str]:
    """Execute all container health checks."""
    if find_hlds_pid(proc_dir) is None:
        return False, "hlds_linux process not running"
    ok, reason = probe_a2s(host, port, timeout=timeout)
    if not ok:
        return False, reason
    if fastdl_enabled:
        ok, reason = probe_fastdl(host, fastdl_port, timeout=fastdl_timeout)
        if not ok:
            return False, reason
    return True, "ok"


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="ReZE container healthcheck")
    parser.add_argument("--host", default="127.0.0.1", help="loopback host to probe")
    parser.add_argument("--port", type=int, default=None, help="game UDP port (default: $PORT or 27099)")
    parser.add_argument("--timeout", type=float, default=2.0, help="A2S UDP timeout in seconds")
    parser.add_argument("--fastdl", action="store_true", default=None, help="force FastDL /healthz probe")
    parser.add_argument("--fastdl-port", type=int, default=None, help="FastDL HTTP port override")
    parser.add_argument("--fastdl-timeout", type=float, default=1.5, help="FastDL HTTP timeout in seconds")
    args = parser.parse_args(argv)

    try:
        port = args.port if args.port is not None else _parse_port(os.environ.get("PORT"), 27099)
        if not (1 <= port <= 65535):
            raise ValueError(f"port out of range: {port}")
        if args.fastdl is True:
            fastdl_enabled = True
        else:
            fastdl_enabled = os.environ.get("FASTDL", "0").strip() == "1"
        fastdl_port = _resolve_fastdl_port(args.fastdl_port)
        if not (1 <= fastdl_port <= 65535):
            raise ValueError(f"fastdl port out of range: {fastdl_port}")
    except ValueError as exc:
        print(f"reze-healthcheck: invalid config: {exc}", file=sys.stderr)
        return 1

    ok, reason = run_healthcheck(
        host=args.host,
        port=port,
        timeout=args.timeout,
        fastdl_enabled=fastdl_enabled,
        fastdl_port=fastdl_port,
        fastdl_timeout=args.fastdl_timeout,
    )
    if not ok:
        print(f"reze-healthcheck: {reason}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

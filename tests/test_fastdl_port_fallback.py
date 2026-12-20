#!/usr/bin/env python3
"""Tests for FastDL port-collision detection, fallback selection, and start.sh wiring."""

import http.client
import http.server
import os
import re
import socket
import stat
import subprocess
import tempfile
import threading
import unittest

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SCRIPTS_DIR = os.path.join(REPO_ROOT, "scripts")
FASTDL_SH = os.path.join(SCRIPTS_DIR, "fastdl.sh")
FASTDL_PY = os.path.join(SCRIPTS_DIR, "fastdl.py")
START_SH = os.path.join(REPO_ROOT, "start.sh")


def _reserve_contiguous_ports(count: int = 2):
    """Find `count` contiguous free loopback ports and return the first one."""
    for _ in range(50):
        socks = []
        base_sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        base_sock.bind(("127.0.0.1", 0))
        base_port = base_sock.getsockname()[1]
        if base_port > 65500:
            base_sock.close()
            continue
        socks.append(base_sock)
        ok = True
        for offset in range(1, count):
            s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
            try:
                s.bind(("127.0.0.1", base_port + offset))
                socks.append(s)
            except OSError:
                s.close()
                ok = False
                break
        for s in socks:
            s.close()
        if ok:
            return base_port
    raise RuntimeError("Unable to reserve contiguous free loopback ports")


def _start_dummy_http(port: int, healthz_status: int = 404, healthz_body: bytes = b"not found\n"):
    class Handler(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            if self.path == "/healthz":
                self.send_response(healthz_status)
                self.send_header("Content-Type", "text/plain; charset=utf-8")
                self.send_header("Content-Length", str(len(healthz_body)))
                self.end_headers()
                self.wfile.write(healthz_body)
            else:
                self.send_response(404)
                self.end_headers()

        def log_message(self, format, *args):  # noqa: A002
            pass

    server = http.server.ThreadingHTTPServer(("127.0.0.1", port), Handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    return server, thread


def _http_get(port: int, path: str):
    conn = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
    try:
        conn.request("GET", path)
        resp = conn.getresponse()
        return resp.status, resp.read()
    finally:
        conn.close()


class FastDLPortFallbackTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.cstrike = os.path.join(self.tmp.name, "hlds", "cstrike")
        self.maps_dir = os.path.join(self.cstrike, "maps")
        os.makedirs(self.maps_dir)
        with open(os.path.join(self.maps_dir, "de_test.bsp"), "wb") as fh:
            fh.write(b"BSPDATA")
        self.runtime_dir = os.path.join(self.cstrike, "addons", "reze", "data", "fastdl")

    def _stop_server(self, server, thread):
        server.shutdown()
        server.server_close()
        thread.join(timeout=5)

    def _write_patched_fastdl_sh(self, default_port: int) -> str:
        """Copy fastdl.sh with only the default port literal and FASTDL_PY path adjusted."""
        with open(FASTDL_SH, "r", encoding="utf-8") as fh:
            src = fh.read()
        src = src.replace('FASTDL_PY="$ROOT_DIR/scripts/fastdl.py"', f'FASTDL_PY="{FASTDL_PY}"', 1)
        src = src.replace('FASTDL_PORT="${FASTDL_PORT:-8080}"', f'FASTDL_PORT="${{FASTDL_PORT:-{default_port}}}"', 1)
        patched = os.path.join(self.tmp.name, "fastdl_patched.sh")
        with open(patched, "w", encoding="utf-8") as fh:
            fh.write(src)
        os.chmod(patched, 0o755)
        return patched

    def _run_fastdl(self, script_path: str, action: str, env_overrides: dict):
        env = {
            "PATH": os.environ.get("PATH", ""),
            "CSTRIKE_DIR": self.cstrike,
            "FASTDL_BIND": "127.0.0.1",
            "FASTDL_RUNTIME_DIR": self.runtime_dir,
            **env_overrides,
        }
        return subprocess.run(
            [script_path, action],
            capture_output=True,
            text=True,
            env=env,
            timeout=20,
        )

    def _extract_resolve_fastdl_url(self) -> str:
        with open(START_SH, "r", encoding="utf-8") as fh:
            lines = fh.read().splitlines()
        fn_lines = []
        in_fn = False
        for line in lines:
            if line.startswith("resolve_fastdl_url()"):
                in_fn = True
            if in_fn:
                fn_lines.append(line)
                if line == "}":
                    break
        return "\n".join(fn_lines)

    def _run_resolve_url(self, env_vars: dict) -> str:
        fn_src = self._extract_resolve_fastdl_url()
        script = (
            "set -euo pipefail\n"
            f'CSTRIKE_DIR="{self.cstrike}"\n'
            "FASTDL_STARTED=1\n"
            'FASTDL_URL="${FASTDL_URL:-}"\n'
            f"{fn_src}\n"
            "resolve_fastdl_url\n"
        )
        env = {"PATH": os.environ.get("PATH", ""), **env_vars}
        res = subprocess.run(["bash", "-c", script], capture_output=True, text=True, env=env, check=True)
        return res.stdout.strip()

    def test_explicit_port_occupied_by_unrelated_service_fails_cleanly(self):
        port = _reserve_contiguous_ports(1)
        dummy, thread = _start_dummy_http(port, healthz_status=404, healthz_body=b"nope\n")
        self.addCleanup(self._stop_server, dummy, thread)

        res = self._run_fastdl(FASTDL_SH, "start", {"FASTDL_PORT": str(port)})
        self.assertNotEqual(res.returncode, 0)
        self.assertIn(f"port {port} is already in use", res.stderr)
        # Conflicting server must remain untouched.
        status, _ = _http_get(port, "/healthz")
        self.assertEqual(status, 404)

    def test_explicit_port_with_non_fastdl_healthz_is_rejected(self):
        port = _reserve_contiguous_ports(1)
        dummy, thread = _start_dummy_http(port, healthz_status=200, healthz_body=b'{"status":"ok"}\n')
        self.addCleanup(self._stop_server, dummy, thread)

        res = self._run_fastdl(FASTDL_SH, "start", {"FASTDL_PORT": str(port)})
        self.assertNotEqual(res.returncode, 0)
        self.assertIn(f"port {port} is already in use", res.stderr)

    def test_foreign_service_returning_ok_without_identity_header_is_not_adopted(self):
        base_port = _reserve_contiguous_ports(2)
        expected_fallback = base_port + 1
        dummy, thread = _start_dummy_http(base_port, healthz_status=200, healthz_body=b"ok\n")
        self.addCleanup(self._stop_server, dummy, thread)

        # Explicit port must fail instead of adopting the foreign service.
        explicit_res = self._run_fastdl(FASTDL_SH, "start", {"FASTDL_PORT": str(base_port)})
        self.assertNotEqual(explicit_res.returncode, 0)
        self.assertIn(f"port {base_port} is already in use", explicit_res.stderr)

        # Unpinned default port must fall back rather than adopting the foreign service.
        patched_sh = self._write_patched_fastdl_sh(base_port)
        self.addCleanup(self._run_fastdl, patched_sh, "stop", {})
        fallback_res = self._run_fastdl(patched_sh, "start", {})
        self.assertEqual(fallback_res.returncode, 0, msg=fallback_res.stdout + fallback_res.stderr)
        self.assertIn(f"using fallback port {expected_fallback}", fallback_res.stderr)
        self.assertIn("not a verified ReZE FastDL instance", fallback_res.stderr)
        status, body = _http_get(expected_fallback, "/healthz")
        self.assertEqual((status, body), (200, b"ok\n"))

    def test_unpinned_default_port_collision_falls_back_and_propagates_url(self):
        base_port = _reserve_contiguous_ports(3)
        expected_fallback = base_port + 1
        dummy, thread = _start_dummy_http(base_port, healthz_status=404, healthz_body=b"not fastdl\n")
        self.addCleanup(self._stop_server, dummy, thread)

        patched_sh = self._write_patched_fastdl_sh(base_port)
        self.addCleanup(self._run_fastdl, patched_sh, "stop", {})

        start_res = self._run_fastdl(patched_sh, "start", {})
        self.assertEqual(start_res.returncode, 0, msg=start_res.stdout + start_res.stderr)
        self.assertIn(f"using fallback port {expected_fallback}", start_res.stderr)

        port_file = os.path.join(self.runtime_dir, "fastdl.port")
        self.assertTrue(os.path.isfile(port_file))
        self.assertEqual(stat.S_IMODE(os.stat(port_file).st_mode), 0o600)
        with open(port_file, "r", encoding="utf-8") as fh:
            self.assertEqual(fh.read().strip(), str(expected_fallback))

        # The fallback daemon must actually serve FastDL assets and /healthz.
        status, body = _http_get(expected_fallback, "/healthz")
        self.assertEqual(status, 200)
        self.assertEqual(body, b"ok\n")
        status, body = _http_get(expected_fallback, "/cstrike/maps/de_test.bsp")
        self.assertEqual(status, 200)
        self.assertEqual(body, b"BSPDATA")

        # start.sh's resolve_fastdl_url() must pick up the fallback port automatically.
        self.assertEqual(
            self._run_resolve_url({"FASTDL_BIND": "127.0.0.1"}),
            f"http://127.0.0.1:{expected_fallback}/cstrike/",
        )
        # Explicit FASTDL_PORT still wins over the recorded fallback port file.
        self.assertEqual(
            self._run_resolve_url({"FASTDL_BIND": "127.0.0.1", "FASTDL_PORT": "19999"}),
            "http://127.0.0.1:19999/cstrike/",
        )

        # Repeated unpinned start must reuse the running fallback daemon without changing PID.
        pid_file = os.path.join(self.runtime_dir, "fastdl.pid")
        with open(pid_file, "r", encoding="utf-8") as fh:
            first_pid = fh.read().strip()

        second_start = self._run_fastdl(patched_sh, "start", {})
        self.assertEqual(second_start.returncode, 0, msg=second_start.stdout + second_start.stderr)
        self.assertIn(f"Already running (pid={first_pid})", second_start.stdout)
        with open(pid_file, "r", encoding="utf-8") as fh:
            self.assertEqual(fh.read().strip(), first_pid)

        # status reports RUNNING on the fallback port.
        status_res = self._run_fastdl(patched_sh, "status", {})
        self.assertEqual(status_res.returncode, 0, msg=status_res.stdout + status_res.stderr)
        self.assertIn(f":{expected_fallback}/cstrike/", status_res.stdout)

        # stop cleans up pid, hash, and port files.
        stop_res = self._run_fastdl(patched_sh, "stop", {})
        self.assertEqual(stop_res.returncode, 0, msg=stop_res.stdout + stop_res.stderr)
        for name in ("fastdl.pid", "fastdl.sha256", "fastdl.port"):
            self.assertFalse(os.path.exists(os.path.join(self.runtime_dir, name)))

    def test_unpinned_default_port_with_fake_healthz_falls_back(self):
        base_port = _reserve_contiguous_ports(2)
        expected_fallback = base_port + 1
        dummy, thread = _start_dummy_http(base_port, healthz_status=200, healthz_body=b'{"status":"ok"}\n')
        self.addCleanup(self._stop_server, dummy, thread)

        patched_sh = self._write_patched_fastdl_sh(base_port)
        self.addCleanup(self._run_fastdl, patched_sh, "stop", {})

        res = self._run_fastdl(patched_sh, "start", {})
        self.assertEqual(res.returncode, 0, msg=res.stdout + res.stderr)
        self.assertIn(f"using fallback port {expected_fallback}", res.stderr)
        status, body = _http_get(expected_fallback, "/healthz")
        self.assertEqual((status, body), (200, b"ok\n"))

    def test_unpinned_with_public_url_or_fastdl_url_does_not_fallback(self):
        base_port = _reserve_contiguous_ports(2)
        dummy, thread = _start_dummy_http(base_port, healthz_status=404)
        self.addCleanup(self._stop_server, dummy, thread)

        patched_sh = self._write_patched_fastdl_sh(base_port)
        for extra_env in (
            {"FASTDL_PUBLIC_URL": "https://reze.example"},
            {"FASTDL_URL": "http://reze.example:8080/cstrike/"},
        ):
            res = self._run_fastdl(patched_sh, "start", extra_env)
            self.assertNotEqual(res.returncode, 0)
            self.assertIn(f"port {base_port} is already in use", res.stderr)

    def test_existing_live_fastdl_is_reused_without_touching_its_pid_file(self):
        base_port = _reserve_contiguous_ports(2)
        live_runtime = os.path.join(self.tmp.name, "live_runtime")
        live_pid_file = os.path.join(live_runtime, "fastdl.pid")
        live_res = self._run_fastdl(
            FASTDL_SH,
            "start",
            {"FASTDL_PORT": str(base_port), "FASTDL_RUNTIME_DIR": live_runtime},
        )
        self.assertEqual(live_res.returncode, 0, msg=live_res.stdout + live_res.stderr)
        self.addCleanup(
            self._run_fastdl,
            FASTDL_SH,
            "stop",
            {"FASTDL_PORT": str(base_port), "FASTDL_RUNTIME_DIR": live_runtime},
        )
        with open(live_pid_file, "r", encoding="utf-8") as fh:
            live_pid = fh.read().strip()

        # Seed a stale port file in the *second* instance's runtime dir.
        os.makedirs(self.runtime_dir, exist_ok=True)
        stale_port_file = os.path.join(self.runtime_dir, "fastdl.port")
        with open(stale_port_file, "w", encoding="utf-8") as fh:
            fh.write(f"{base_port + 5}\n")

        patched_sh = self._write_patched_fastdl_sh(base_port)
        reuse_res = self._run_fastdl(patched_sh, "start", {})
        self.assertEqual(reuse_res.returncode, 0, msg=reuse_res.stdout + reuse_res.stderr)
        self.assertIn(f"already responding at http://127.0.0.1:{base_port}/cstrike/", reuse_res.stdout)
        self.assertFalse(os.path.exists(stale_port_file))

        # The existing live FastDL PID file and process must be completely intact.
        with open(live_pid_file, "r", encoding="utf-8") as fh:
            self.assertEqual(fh.read().strip(), live_pid)
        status, body = _http_get(base_port, "/healthz")
        self.assertEqual((status, body), (200, b"ok\n"))

    def test_start_sh_passes_fallback_port_to_hlds_command(self):
        base_port = _reserve_contiguous_ports(2)
        expected_fallback = base_port + 1
        dummy, thread = _start_dummy_http(base_port, healthz_status=404)
        self.addCleanup(self._stop_server, dummy, thread)

        # Build an isolated fake HLDS root with a stub hlds_run that prints argv.
        hlds_root = os.path.join(self.tmp.name, "fake_root")
        cstrike = os.path.join(hlds_root, "hlds", "cstrike")
        os.makedirs(os.path.join(cstrike, "maps"))
        with open(os.path.join(cstrike, "maps", "ze_jurassicpark4.bsp"), "wb") as fh:
            fh.write(b"BSP")
        hlds_run = os.path.join(hlds_root, "hlds", "hlds_run")
        with open(hlds_run, "w", encoding="utf-8") as fh:
            fh.write('#!/usr/bin/env bash\nprintf "%s\\n" "$@"\n')
        os.chmod(hlds_run, 0o755)

        # Create a disposable repo-like wrapper so start.sh invokes the patched fastdl.sh.
        wrap_root = os.path.join(self.tmp.name, "wrap_repo")
        os.makedirs(os.path.join(wrap_root, "scripts", "lib"))
        os.symlink(os.path.join(SCRIPTS_DIR, "lib", "paths.sh"), os.path.join(wrap_root, "scripts", "lib", "paths.sh"))
        with open(FASTDL_SH, "r", encoding="utf-8") as fh:
            fsrc = fh.read()
        fsrc = fsrc.replace('FASTDL_PY="$ROOT_DIR/scripts/fastdl.py"', f'FASTDL_PY="{FASTDL_PY}"', 1)
        fsrc = fsrc.replace('FASTDL_PORT="${FASTDL_PORT:-8080}"', f'FASTDL_PORT="${{FASTDL_PORT:-{base_port}}}"', 1)
        wrap_fastdl = os.path.join(wrap_root, "scripts", "fastdl.sh")
        with open(wrap_fastdl, "w", encoding="utf-8") as fh:
            fh.write(fsrc)
        os.chmod(wrap_fastdl, 0o755)
        with open(START_SH, "r", encoding="utf-8") as fh:
            ssrc = fh.read()
        ssrc = ssrc.replace('fport="${fport:-8080}"', f'fport="${{fport:-{base_port}}}"', 1)
        wrap_start = os.path.join(wrap_root, "start.sh")
        with open(wrap_start, "w", encoding="utf-8") as fh:
            fh.write(ssrc)
        os.chmod(wrap_start, 0o755)

        runtime_dir = os.path.join(self.tmp.name, "custom_fastdl_runtime")
        env = {
            "PATH": os.environ.get("PATH", ""),
            "REZE_HLDS_ROOT": hlds_root,
            "PORT": "27099",
            "FASTDL": "1",
            "FASTDL_BIND": "127.0.0.1",
            "FASTDL_RUNTIME_DIR": runtime_dir,
            "DISCORD_BOT": "0",
        }
        self.addCleanup(
            subprocess.run,
            [wrap_fastdl, "stop"],
            capture_output=True,
            text=True,
            env={**env, "CSTRIKE_DIR": cstrike},
        )
        res = subprocess.run([wrap_start], capture_output=True, text=True, env=env, timeout=20)
        self.assertEqual(res.returncode, 0, msg=res.stdout + res.stderr)
        match = re.search(r"sv_downloadurl=([^\s]+)", res.stdout)
        self.assertIsNotNone(match, msg=res.stdout + res.stderr)
        self.assertEqual(match.group(1), f"http://127.0.0.1:{expected_fallback}/cstrike/")
        self.assertIn(f'"http://127.0.0.1:{expected_fallback}/cstrike/"', res.stdout)

    def test_start_sh_warns_on_private_auto_detected_ip(self):
        fn_src = self._extract_resolve_fastdl_url()
        stub_bin = os.path.join(self.tmp.name, "ip-stub-bin")
        os.makedirs(stub_bin, exist_ok=True)
        for probed_ip, should_warn in (
            ("10.0.0.5", True),
            ("172.16.4.2", True),
            ("192.168.1.20", True),
            ("169.254.10.1", True),
            ("127.0.0.1", True),
            ("198.51.100.42", False),
        ):
            with self.subTest(ip=probed_ip):
                stub_py = os.path.join(stub_bin, "python3")
                with open(stub_py, "w", encoding="utf-8") as fh:
                    fh.write(f"#!/usr/bin/env bash\necho {probed_ip}\n")
                os.chmod(stub_py, 0o755)
                script = (
                    "set -euo pipefail\n"
                    f'CSTRIKE_DIR="{self.cstrike}"\n'
                    "FASTDL_STARTED=1\n"
                    'FASTDL_URL="${FASTDL_URL:-}"\n'
                    f"{fn_src}\n"
                    "resolve_fastdl_url\n"
                )
                env = {"PATH": f"{stub_bin}:{os.environ.get('PATH', '')}", "FASTDL_BIND": "0.0.0.0"}
                res = subprocess.run(["bash", "-c", script], capture_output=True, text=True, env=env, check=True)
                self.assertEqual(res.stdout.strip(), f"http://{probed_ip}:8080/cstrike/")
                if should_warn:
                    self.assertIn("private/link-local/loopback", res.stderr)
                else:
                    self.assertEqual(res.stderr, "")

    def test_deploy_sh_exits_nonzero_when_amxxpc_fails(self):
        hlds_root = os.path.join(self.tmp.name, "deploy_root")
        scripting_dir = os.path.join(hlds_root, "hlds", "cstrike", "addons", "amxmodx", "scripting")
        os.makedirs(scripting_dir, exist_ok=True)
        fake_amxxpc = os.path.join(scripting_dir, "amxxpc")
        with open(fake_amxxpc, "w", encoding="utf-8") as fh:
            fh.write('#!/usr/bin/env bash\necho "fatal compile boom" >&2\nexit 1\n')
        os.chmod(fake_amxxpc, 0o755)

        deploy_sh = os.path.join(SCRIPTS_DIR, "deploy.sh")
        env = {"PATH": os.environ.get("PATH", ""), "REZE_HLDS_ROOT": hlds_root}
        res = subprocess.run(["bash", deploy_sh], capture_output=True, text=True, env=env, timeout=20)
        self.assertNotEqual(res.returncode, 0)
        self.assertIn("xvars=compile-failed", res.stdout)
        self.assertIn("fatal compile boom", res.stderr)
        self.assertIn("Deploy finished with errors", res.stderr)


if __name__ == "__main__":
    unittest.main()

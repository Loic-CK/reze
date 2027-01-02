#!/usr/bin/env python3
"""Tests for network-accessible FastDL hardening, peer normalization, and URL resolution."""

import collections
import email.message
import http.client
import ipaddress
import json
import os
import socket
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from unittest import mock

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SCRIPTS_DIR = os.path.join(REPO_ROOT, "scripts")
FASTDL_DIR = os.path.join(SCRIPTS_DIR, "fastdl")
for path in (SCRIPTS_DIR, FASTDL_DIR):
    if path not in sys.path:
        sys.path.insert(0, path)

import fastdl  # noqa: E402
import fastdl_cli  # noqa: E402
import fastdl_security  # noqa: E402

VALID_TOKEN = "a1b2c3d4e5f6a7b8c9d0e1f2"


class FastDLAccessAndSecurityTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.cstrike = os.path.join(self.tmp.name, "cstrike")
        os.makedirs(os.path.join(self.cstrike, "maps"))
        with open(os.path.join(self.cstrike, "maps", "de_test.bsp"), "wb") as fh:
            fh.write(b"BSPDATA")
        self.bridge = fastdl._rpg_bridge_dir(self.cstrike)
        self.sessions = os.path.join(self.bridge, "sessions")
        os.makedirs(self.sessions)
        with open(os.path.join(self.sessions, VALID_TOKEN + ".json"), "w", encoding="utf-8") as fh:
            json.dump(
                {
                    "token": VALID_TOKEN,
                    "playerId": "test-player",
                    "expiresAt": time.time() + 3600,
                    "snapshot": {"playerId": "test-player", "profile": {"lastName": "Tester"}},
                },
                fh,
            )

    def _start_server(self, handler_cls=None, max_per_ip="8", trusted_proxies=None):
        env_patch = {"FASTDL_MAX_CONNECTIONS_PER_IP": str(max_per_ip)}
        if trusted_proxies is not None:
            env_patch["FASTDL_TRUSTED_PROXIES"] = trusted_proxies
        with mock.patch.dict(os.environ, env_patch, clear=False):
            server = fastdl.FastDLServer(
                ("127.0.0.1", 0),
                handler_cls or fastdl.FastDLRequestHandler,
                self.cstrike,
                socket_timeout=5.0,
            )
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()

        def stop():
            server.shutdown()
            server.server_close()
            thread.join(timeout=5)

        self.addCleanup(stop)
        return server

    def _http_request(self, port, method, path, body=None, headers=None):
        conn = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
        try:
            conn.request(method, path, body=body, headers=headers or {})
            resp = conn.getresponse()
            return resp.status, dict(resp.getheaders()), resp.read()
        finally:
            conn.close()

    def test_cli_defaults_to_wildcard_bind(self):
        fake_server = mock.MagicMock()
        fake_server.cstrike_dir = self.cstrike
        fake_server.refresh_web_base_url.return_value = "http://127.0.0.1:8080"
        fake_worker = mock.MagicMock()
        with mock.patch.object(sys, "argv", ["fastdl_cli.py", "--cstrike-dir", self.cstrike]), \
             mock.patch.dict(os.environ, {}, clear=False), \
             mock.patch.object(fastdl_cli, "FastDLServer", return_value=fake_server) as srv_cls, \
             mock.patch.object(fastdl_cli, "WebhookBridgeWorker", return_value=fake_worker):
            os.environ.pop("FASTDL_BIND", None)
            os.environ.pop("FASTDL_PORT", None)
            fastdl_cli.main()
        self.assertEqual(srv_cls.call_args.args[0], ("0.0.0.0", 8080))

    def test_non_loopback_and_ipv4_mapped_peer_access_rules(self):
        peer_state = {"ip": "203.0.113.5"}

        class PeerOverrideHandler(fastdl.FastDLRequestHandler):
            def __init__(self, request, client_address, server):
                super().__init__(request, (peer_state["ip"], client_address[1]), server)

        server = self._start_server(handler_cls=PeerOverrideHandler)
        port = server.server_address[1]

        for remote_ip in ("203.0.113.5", "::ffff:203.0.113.5"):
            peer_state["ip"] = remote_ip
            status, _h, data = self._http_request(port, "GET", "/cstrike/maps/de_test.bsp")
            self.assertEqual(status, 200, remote_ip)
            self.assertEqual(data, b"BSPDATA")

            status, _h, _d = self._http_request(port, "GET", "/cstrike/addons/reze/config.json")
            self.assertEqual(status, 403, remote_ip)

            spoof_headers = {
                "Host": "127.0.0.1",
                "X-Forwarded-Proto": "https",
                "Authorization": f"Bearer {VALID_TOKEN}",
            }
            for method, route, body in (
                ("GET", "/rpg?t=test", None),
                ("GET", "/rpg/assets/core.js", None),
                ("GET", "/api/rpg/state", None),
                ("POST", "/api/rpg/action", b'{"action":"refresh"}'),
            ):
                req_headers = dict(spoof_headers)
                if method == "POST":
                    req_headers["Content-Type"] = "application/json"
                status, _h, resp_body = self._http_request(
                    port, method, route, body=body, headers=req_headers
                )
                self.assertEqual(status, 426, (remote_ip, route))
                self.assertEqual(json.loads(resp_body)["reason"], "https_required")

        peer_state["ip"] = "::ffff:127.0.0.1"
        status, _h, _d = self._http_request(
            port, "GET", "/rpg?t=test", headers={"Host": "127.0.0.1"}
        )
        self.assertEqual(status, 200)
        status, _h, body = self._http_request(
            port,
            "GET",
            "/api/rpg/state",
            headers={"Host": "127.0.0.1", "Authorization": f"Bearer {VALID_TOKEN}"},
        )
        self.assertEqual(status, 200)
        self.assertTrue(json.loads(body)["ok"])

    def test_per_ip_connection_cap_enforced_and_isolated(self):
        server = self._start_server(max_per_ip=2, trusted_proxies="")
        port = server.server_address[1]
        held = []
        try:
            for _ in range(2):
                sock = socket.create_connection(("127.0.0.1", port), timeout=5)
                sock.sendall(b"GET /healthz HTTP/1.1\r\n")
                held.append(sock)

            deadline = time.monotonic() + 2.0
            while time.monotonic() < deadline:
                with server._per_ip_lock:
                    if server._per_ip_counts.get("127.0.0.1", 0) == 2:
                        break
                time.sleep(0.01)
            self.assertEqual(server._per_ip_counts.get("127.0.0.1"), 2)

            status, _h, body = self._http_request(port, "GET", "/cstrike/maps/de_test.bsp")
            self.assertEqual(status, 503)
            self.assertIn(b"503 server saturated", body)

            # A distinct client IP is unaffected by 127.0.0.1's per-IP cap.
            s_srv, s_cli = socket.socketpair()
            try:
                server.process_request(s_srv, ("198.51.100.10", 50000))
                s_cli.settimeout(5.0)
                s_cli.sendall(b"GET /cstrike/maps/de_test.bsp HTTP/1.1\r\nHost: localhost\r\n\r\n")
                chunks = []
                while True:
                    chunk = s_cli.recv(4096)
                    if not chunk:
                        break
                    chunks.append(chunk)
                raw_resp = b"".join(chunks)
                self.assertIn(b"200 OK", raw_resp)
                self.assertTrue(raw_resp.endswith(b"BSPDATA"))
            finally:
                s_cli.close()
        finally:
            for sock in held:
                sock.close()

        deadline = time.monotonic() + 3.0
        while time.monotonic() < deadline:
            with server._per_ip_lock:
                if server._per_ip_counts.get("127.0.0.1", 0) == 0:
                    break
            time.sleep(0.02)
        self.assertEqual(server._per_ip_counts.get("127.0.0.1", 0), 0)

        status, _h, data = self._http_request(port, "GET", "/cstrike/maps/de_test.bsp")
        self.assertEqual(status, 200)
        self.assertEqual(data, b"BSPDATA")

    def test_rpg_client_ip_walks_xff_right_to_left(self):
        # A spoofed leftmost X-Forwarded-For entry must be ignored when the
        # peer is a trusted proxy: the rightmost untrusted hop is the client.
        def handler_for(peer, xff):
            inst = fastdl.FastDLRequestHandler.__new__(fastdl.FastDLRequestHandler)
            inst.client_address = (peer, 40000)
            srv = mock.MagicMock()
            srv.trusted_proxy_networks = [
                ipaddress.ip_network("127.0.0.0/8"),
                ipaddress.ip_network("::1/128"),
            ]
            inst.server = srv
            inst.headers = email.message.Message()
            if xff is not None:
                inst.headers["X-Forwarded-For"] = xff
            return inst

        spoofed = "203.0.113.99, 198.51.100.7, 127.0.0.1"
        self.assertEqual(handler_for("127.0.0.1", spoofed)._rpg_client_ip(), "198.51.100.7")
        # An all-trusted chain falls back to the peer address.
        self.assertEqual(
            handler_for("127.0.0.1", "127.0.0.2, 127.0.0.1")._rpg_client_ip(),
            "127.0.0.1",
        )
        # An untrusted peer's X-Forwarded-For is ignored entirely.
        self.assertEqual(
            handler_for("203.0.113.50", spoofed)._rpg_client_ip(),
            "203.0.113.50",
        )

    def test_rate_buckets_lru_is_bounded_and_normalizes_ipv6(self):
        server = self._start_server()
        for i in range(5000):
            server.action_rate_limited(
                f"client:10.{i // 65536}.{(i // 256) % 256}.{i % 256}"
            )
        self.assertIsInstance(server._rate_buckets, collections.OrderedDict)
        self.assertLessEqual(len(server._rate_buckets), server._max_rate_buckets)

        # Two hosts inside the same IPv6 /64 share a single bucket, so
        # high-cardinality IPv6 keys cannot churn the LRU table.
        server2 = self._start_server()
        server2.action_rate_limited("client:2001:db8:abcd:0000::1")
        server2.action_rate_limited("client:2001:db8:abcd:0000::2")
        keys = [k for k in server2._rate_buckets if "2001:db8" in k]
        self.assertEqual(len(keys), 1)
        self.assertIn("2001:db8:abcd", keys[0])

    def test_fastdl_path_bounds_and_ip_normalization(self):
        self.assertTrue(
            fastdl_security.is_allowed_fastdl_relpath("models/a/b/c/d/e/f/test.mdl")
        )
        self.assertFalse(
            fastdl_security.is_allowed_fastdl_relpath("maps/a/b/c/d/e/f/g/h.bsp")
        )
        overlong = "maps/" + ("a" * 250) + ".bsp"
        self.assertGreater(len(overlong), fastdl_security.MAX_FASTDL_RELPATH_LEN)
        self.assertFalse(fastdl_security.is_allowed_fastdl_relpath(overlong))

        self.assertEqual(str(fastdl_security.normalize_peer_ip("::ffff:127.0.0.1")), "127.0.0.1")
        self.assertEqual(str(fastdl_security.normalize_peer_ip("::ffff:192.0.2.5")), "192.0.2.5")
        self.assertIsNone(fastdl_security.normalize_peer_ip("not-an-ip"))

    def test_start_sh_resolve_fastdl_url_cases(self):
        start_sh = os.path.join(REPO_ROOT, "start.sh")
        with open(start_sh, "r", encoding="utf-8") as fh:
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
        fn_src = "\n".join(fn_lines)

        stub_bin = os.path.join(self.tmp.name, "stub-bin")
        os.makedirs(stub_bin)
        stub_py = os.path.join(stub_bin, "python3")
        with open(stub_py, "w", encoding="utf-8") as fh:
            fh.write("#!/usr/bin/env bash\necho 198.51.100.42\n")
        os.chmod(stub_py, 0o755)

        def run_resolve(env_vars, web_base_url=None):
            base_file = os.path.join(self.bridge, "web_base_url.txt")
            if web_base_url is None:
                if os.path.exists(base_file):
                    os.remove(base_file)
            else:
                with open(base_file, "w", encoding="utf-8") as fh:
                    fh.write(web_base_url + "\n")
            script = (
                "set -euo pipefail\n"
                f'CSTRIKE_DIR="{self.cstrike}"\n'
                "FASTDL_STARTED=1\n"
                'FASTDL_URL="${FASTDL_URL:-}"\n'
                f"{fn_src}\n"
                "resolve_fastdl_url\n"
            )
            env = {
                "PATH": f"{stub_bin}:{os.environ.get('PATH', '')}",
                **env_vars,
            }
            res = subprocess.run(
                ["bash", "-c", script],
                capture_output=True,
                text=True,
                env=env,
                check=True,
            )
            return res.stdout.strip(), res.stderr

        url, err = run_resolve({"FASTDL_PUBLIC_URL": "https://reze.example"})
        self.assertEqual(url, "https://reze.example/cstrike/")
        self.assertIn("https://", err)
        self.assertIn("legacy CS 1.6", err)

        url, err = run_resolve({"FASTDL_PUBLIC_URL": "https://reze.example/"})
        self.assertEqual(url, "https://reze.example/cstrike/")
        self.assertIn("https://", err)

        url, err = run_resolve({"FASTDL_URL": "http://fastdl.example/cstrike"})
        self.assertEqual(url, "http://fastdl.example/cstrike/")
        self.assertEqual(err, "")

        url, err = run_resolve({"FASTDL_URL": "https://fastdl.example/cstrike/"})
        self.assertEqual(url, "https://fastdl.example/cstrike/")
        self.assertIn("https://", err)

        url, err = run_resolve({"FASTDL_BIND": "0.0.0.0"}, web_base_url="http://127.0.0.1:8080")
        self.assertEqual(url, "http://198.51.100.42:8080/cstrike/")
        self.assertEqual(err, "")

        url, err = run_resolve({"FASTDL_BIND": "0.0.0.0"}, web_base_url="http://fastdl.example:8080")
        self.assertEqual(url, "http://fastdl.example:8080/cstrike/")
        self.assertEqual(err, "")

        url, err = run_resolve({"FASTDL_BIND": "0.0.0.0"}, web_base_url="https://rpg.example")
        self.assertEqual(url, "https://rpg.example/cstrike/")
        self.assertIn("https://", err)
        self.assertIn("legacy CS 1.6", err)

        url, err = run_resolve({"FASTDL_BIND": "127.0.0.1"}, web_base_url="http://127.0.0.1:8080")
        self.assertEqual(url, "http://127.0.0.1:8080/cstrike/")
        self.assertEqual(err, "")

    def test_fastdl_sh_current_hash_changes_with_bind(self):
        fastdl_sh = os.path.join(SCRIPTS_DIR, "fastdl.sh")
        with open(fastdl_sh, "r", encoding="utf-8") as fh:
            lines = fh.read().splitlines()
        fn_lines = []
        in_fn = False
        for line in lines:
            if line.startswith("current_hash()"):
                in_fn = True
            if in_fn:
                fn_lines.append(line)
                if line == "}":
                    break
        fn_src = "\n".join(fn_lines)

        def get_hash(bind):
            script = (
                "set -euo pipefail\n"
                f'ROOT_DIR="{REPO_ROOT}"\n'
                f'FASTDL_PY="{os.path.join(SCRIPTS_DIR, "fastdl.py")}"\n'
                f'FASTDL_BIND="{bind}"\n'
                'FASTDL_PORT="8080"\n'
                'FASTDL_PUBLIC_URL=""\n'
                f"{fn_src}\n"
                "current_hash\n"
            )
            return subprocess.run(
                ["bash", "-c", script], capture_output=True, text=True, check=True
            ).stdout.strip()

        self.assertNotEqual(get_hash("127.0.0.1"), get_hash("0.0.0.0"))

    def test_allow_http_ip_enforces_client_ip_lock_and_blocks_cleartext_auth(self):
        cfg_dir = os.path.join(self.cstrike, "addons", "reze", "configs")
        os.makedirs(cfg_dir, exist_ok=True)
        with open(os.path.join(cfg_dir, "rpg.json"), "w", encoding="utf-8") as fh:
            json.dump({"web": {"enabled": True, "base_url": "", "allow_http_ip": True}}, fh)
        with open(os.path.join(self.sessions, VALID_TOKEN + ".json"), "w", encoding="utf-8") as fh:
            json.dump(
                {
                    "token": VALID_TOKEN,
                    "playerId": "test-player",
                    "clientIp": "192.168.1.42",
                    "expiresAt": time.time() + 3600,
                    "snapshot": {"playerId": "test-player", "profile": {"lastName": "Tester"}},
                },
                fh,
            )

        peer_state = {"ip": "192.168.1.42"}

        class PeerOverrideHandler(fastdl.FastDLRequestHandler):
            def __init__(self, request, client_address, server):
                super().__init__(request, (peer_state["ip"], client_address[1]), server)

        server = self._start_server(handler_cls=PeerOverrideHandler)
        port = server.server_address[1]

        # Matching clientIp works over direct HTTP (no domain/HTTPS required) without HSTS.
        status, headers, _body = self._http_request(port, "GET", "/rpg", headers={"Host": "192.168.1.10:8080"})
        self.assertEqual(status, 200)
        self.assertNotIn("Strict-Transport-Security", headers)

        status, _h, body = self._http_request(
            port,
            "GET",
            "/api/rpg/state",
            headers={"Host": "192.168.1.10:8080", "Authorization": f"Bearer {VALID_TOKEN}"},
        )
        self.assertEqual(status, 200)
        self.assertTrue(json.loads(body)["ok"])

        # Account register/login actions remain blocked over plaintext HTTP.
        for auth_action in ("register", "login"):
            status, _h, body = self._http_request(
                port,
                "POST",
                "/api/rpg/action",
                body=json.dumps({"action": auth_action, "username": "u", "password": "secret"}).encode("utf-8"),
                headers={
                    "Host": "192.168.1.10:8080",
                    "Content-Type": "application/json",
                    "Authorization": f"Bearer {VALID_TOKEN}",
                },
            )
            self.assertEqual(status, 426)
            self.assertEqual(json.loads(body)["reason"], "https_required_for_auth")

        # A different IP attempting to replay the session token is rejected with 403 ip_mismatch.
        peer_state["ip"] = "192.168.1.99"
        status, _h, body = self._http_request(
            port,
            "GET",
            "/api/rpg/state",
            headers={"Host": "192.168.1.10:8080", "Authorization": f"Bearer {VALID_TOKEN}"},
        )
        self.assertEqual(status, 403)
        self.assertEqual(json.loads(body)["reason"], "ip_mismatch")

    def test_redact_request_line_handles_encoding_case_and_malformed_queries(self):
        secret = "deadbeef0123456789abcdef"
        cases = (
            f"GET /rpg?t={secret} HTTP/1.1",
            f"GET /rpg?token={secret}&view=tree HTTP/1.1",
            f"GET /rpg?%74={secret} HTTP/1.1",
            f"GET /rpg?%74oken={secret}&view=tree HTTP/1.1",
            f"GET /rpg?T={secret} HTTP/1.1",
            f"GET /rpg?TOKEN={secret} HTTP/1.1",
            f"GET /rpg?%2574={secret} HTTP/1.1",
            f"GET /rpg?%2574oken={secret}&view=tree HTTP/1.1",
            f"GET /rpg?%252574={secret} HTTP/1.1",
            f"GET /rpg?%252574oken={secret}&view=tree HTTP/1.1",
            f"GET /rpg?a=1;%74={secret} HTTP/1.1",
            f"GET /rpg?a=1;?t={secret} HTTP/1.1",
            f"GET http://[bad/rpg?a?t={secret} HTTP/1.1",
            f"GET http://[bad/rpg?t={secret} HTTP/1.1",
        )
        for line in cases:
            with self.subTest(line=line):
                redacted = fastdl_security.redact_request_line(line)
                self.assertNotIn(secret, redacted)
                self.assertIn("REDACTED", redacted)
        self.assertEqual(
            fastdl_security.redact_request_line("GET /rpg?view=tree HTTP/1.1"),
            "GET /rpg?view=tree HTTP/1.1",
        )
        self.assertFalse(hasattr(fastdl_security, "_REDACT_TOKEN_RE"))
        self.assertFalse(hasattr(fastdl, "_REDACT_TOKEN_RE"))

    def test_redact_request_line_avoids_polynomial_redos(self):
        padding = "?" * 20000
        for line, expect_exact in (
            (f"GET http://[bad/rpg?&{padding} HTTP/1.1", True),
            (f"GET /rpg?;&{padding} HTTP/1.1", True),
            (f"GET /rpg?&{padding} HTTP/1.1", False),
        ):
            with self.subTest(prefix=line[:28]):
                start = time.monotonic()
                redacted = fastdl_security.redact_request_line(line)
                elapsed = time.monotonic() - start
                if expect_exact:
                    self.assertEqual(redacted, line)
                else:
                    self.assertNotIn("REDACTED", redacted)
                self.assertLess(elapsed, 0.5, f"redact_request_line took {elapsed:.3f}s")

    def test_load_valid_session_rejects_symlink_and_oversized(self):
        real = os.path.join(self.tmp.name, "real_sess.json")
        with open(real, "w", encoding="utf-8") as fh:
            json.dump({"token": VALID_TOKEN, "expiresAt": time.time() + 3600}, fh)
        sym_tok = "b" * 24
        os.symlink(real, os.path.join(self.sessions, f"{sym_tok}.json"))
        self.assertIsNone(fastdl_security._load_valid_session(self.bridge, sym_tok))

        big_tok = "c" * 24
        with open(os.path.join(self.sessions, f"{big_tok}.json"), "w", encoding="utf-8") as fh:
            json.dump(
                {"expiresAt": time.time() + 3600, "pad": "x" * (fastdl_security.MAX_SESSION_FILE_BYTES + 64)},
                fh,
            )
        self.assertIsNone(fastdl_security._load_valid_session(self.bridge, big_tok))


if __name__ == "__main__":
    unittest.main()

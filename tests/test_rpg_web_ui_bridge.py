#!/usr/bin/env python3
"""Tests for FastDL RPG RPC bridge actions, security hardening, and IPv6 binding."""

import http.client
import json
import os
import socket
import stat
import sys
import threading
import time
import unittest

TESTS_DIR = os.path.dirname(os.path.abspath(__file__))
if TESTS_DIR not in sys.path:
    sys.path.insert(0, TESTS_DIR)

from test_rpg_web_ui import (  # noqa: E402
    SENSITIVE_SNAPSHOT,
    VALID_TOKEN,
    FastDLWebUITestBase,
    fastdl,
)


class FastDLWebUIBridgeTest(FastDLWebUITestBase):
    def test_action_roundtrip_cleans_bridge(self):
        self.write_session(VALID_TOKEN)
        self.start_responder(SENSITIVE_SNAPSHOT)
        status, headers, body = self.post_json("/api/rpg/action", {
            "token": VALID_TOKEN,
            "action": "allocate",
            "treeKey": "human",
            "nodeId": "h_firepower_r1_0",
        })
        self.assertEqual(status, 200)
        self.assertEqual(headers.get("Cache-Control"), "no-store")
        self.assertTrue(body["ok"])
        self.assertEqual(body["action"], "allocate")
        self.assert_no_sensitive(body["snapshot"])
        self.assertNotIn("SALTSECRET", json.dumps(body))
        # req_ and res_ files are cleaned up after a successful round-trip.
        deadline = time.time() + 2
        while time.time() < deadline and (self.bridge_files("req_") or self.bridge_files("res_")):
            time.sleep(0.02)
        self.assertEqual(self.bridge_files("req_"), [])
        self.assertEqual(self.bridge_files("res_"), [])
        # The .tmp file is gone too.
        self.assertEqual(self.bridge_files("req_"), [])
        self.assertFalse(any(f.endswith(".tmp") for f in os.listdir(self.bridge)))

    def test_action_rejects_bad_token_and_action(self):
        self.write_session(VALID_TOKEN)
        self.start_responder(SENSITIVE_SNAPSHOT)
        # Invalid token -> 401.
        status, _h, body = self.post_json("/api/rpg/action", {
            "token": "not-a-token", "action": "allocate"})
        self.assertEqual(status, 401)
        self.assertEqual(body["reason"], "invalid_or_expired_session")
        # Valid token but invalid action -> 400.
        status, _h, body = self.post_json("/api/rpg/action", {
            "token": VALID_TOKEN, "action": "nuke_everything"})
        self.assertEqual(status, 400)
        self.assertFalse(body["ok"])
        # Unknown POST path -> 404 JSON.
        status, _h, body = self.post_json("/api/other", {"token": VALID_TOKEN})
        self.assertEqual(status, 404)
        self.assertFalse(body["ok"])
        # Oversized payload -> 413.
        status, _h, body = self.post_json(
            "/api/rpg/action", None,
            raw_body=json.dumps({"token": VALID_TOKEN, "action": "refresh",
                                 "pad": "x" * 5000}).encode("utf-8"))
        self.assertEqual(status, 413)
        self.assertEqual(body["reason"], "payload_too_large")

    def test_action_timeout_504_and_cleans_req(self):
        self.write_session(VALID_TOKEN)
        old_timeout = self.server.rpg_rpc_timeout
        self.server.rpg_rpc_timeout = 0.15
        try:
            status, _h, body = self.post_json("/api/rpg/action", {
                "token": VALID_TOKEN, "action": "refresh"})
        finally:
            self.server.rpg_rpc_timeout = old_timeout
        self.assertEqual(status, 504)
        self.assertEqual(body, {"ok": False, "reason": "server_timeout"})
        # Orphaned req_*.json is removed on timeout.
        deadline = time.time() + 2
        while time.time() < deadline and self.bridge_files("req_"):
            time.sleep(0.02)
        self.assertEqual(self.bridge_files("req_"), [])

    def test_unit_helpers(self):
        self.assertIsNone(fastdl._load_valid_session(self.bridge, ""))
        self.assertIsNone(fastdl._load_valid_session(self.bridge, "ABC123"))
        self.assertIsNone(fastdl._load_valid_session(self.bridge, "../etc/passwd"))
        self.assertTrue(fastdl.TOKEN_RE.match(VALID_TOKEN))
        self.assertFalse(fastdl.TOKEN_RE.match("A" * 24))
        self.assertFalse(fastdl.TOKEN_RE.match("a" * 23))
        self.assertTrue(fastdl.TOKEN_RE.match("a" * 64))
        self.assertFalse(fastdl.TOKEN_RE.match("a" * 65))
        sanitized = fastdl._sanitize_snapshot(SENSITIVE_SNAPSHOT)
        self.assert_no_sensitive(sanitized)
        self.assertEqual(sanitized["profile"]["account"]["username"], "tester")
        self.assertEqual(fastdl._rpg_bridge_dir("/x/cstrike"),
                         os.path.join("/x/cstrike", "addons", "reze", "data", "rpg_bridge"))
        self.assertEqual(self.server.rpg_rpc_timeout, 2.5)

    def test_web_base_url_written_and_blocked_from_fastdl(self):
        base_file = os.path.join(self.bridge, "web_base_url.txt")
        self.assertTrue(os.path.isfile(base_file))
        with open(base_file, "r", encoding="utf-8") as fh:
            self.assertEqual(fh.read().strip(), f"http://127.0.0.1:{self.port}")
        # Re-creates on /healthz if removed while running.
        os.remove(base_file)
        status, _h, _d = self.request("GET", "/healthz")
        self.assertEqual(status, 200)
        self.assertTrue(os.path.isfile(base_file))
        with open(base_file, "r", encoding="utf-8") as fh:
            self.assertEqual(fh.read().strip(), f"http://127.0.0.1:{self.port}")
        # Sensitive bridge metadata stays 403 over /cstrike/.
        status, _h, _d = self.request("GET", "/cstrike/addons/reze/data/rpg_bridge/web_base_url.txt")
        self.assertEqual(status, 403)

    def test_symlink_allowlist_bypass_blocked(self):
        # A forbidden file at the cstrike root, reachable only via symlink.
        cfg_path = os.path.join(self.cstrike, "server.cfg")
        with open(cfg_path, "w", encoding="utf-8") as fh:
            fh.write('rcon_password "supersecret"\n')
        # Symlink inside an allowed dir (maps/*.res passes the URL allowlist)
        # but resolves to server.cfg, which is NOT an allowlisted FastDL asset.
        os.symlink("../server.cfg", os.path.join(self.cstrike, "maps", "leak.res"))
        status, _h, data = self.request("GET", "/cstrike/maps/leak.res")
        self.assertEqual(status, 403)
        self.assertIn(b"403", data)
        # Symlink resolving into the RPG bridge sessions dir must also be 403.
        os.symlink(
            os.path.join("..", "addons", "reze", "data", "rpg_bridge", "sessions", "abc.json"),
            os.path.join(self.cstrike, "maps", "sess.res"))
        status, _h, _d = self.request("GET", "/cstrike/maps/sess.res")
        self.assertEqual(status, 403)
        # Sanity: the real allowlisted asset is still served.
        status, _h, data = self.request("GET", "/cstrike/maps/de_test.bsp")
        self.assertEqual(status, 200)
        self.assertEqual(data, b"BSPDATA")

    def test_token_redacted_in_logs(self):
        self.write_session(VALID_TOKEN)
        records = []
        original = fastdl.FastDLRequestHandler.log_message

        def capture(_handler_self, fmt, *args):
            records.append(fmt % args)

        fastdl.FastDLRequestHandler.log_message = capture
        try:
            status, _h, _body = self.request(
                "GET",
                f"/api/rpg/state?t={VALID_TOKEN}",
                headers={"Authorization": f"Bearer {VALID_TOKEN}"},
            )
        finally:
            fastdl.FastDLRequestHandler.log_message = original
        self.assertEqual(status, 200)
        self.assertTrue(records, "expected at least one access-log line")
        logs = "\n".join(records)
        self.assertIn("t=REDACTED", logs)
        self.assertNotIn(VALID_TOKEN, logs)

    def test_action_req_file_mode_0600(self):
        self.write_session(VALID_TOKEN)
        modes = []
        seen = set()
        stop = threading.Event()

        def loop():
            while not stop.is_set():
                try:
                    for name in os.listdir(self.bridge):
                        if name.startswith("req_") and name.endswith(".json"):
                            req_id = name[len("req_"):-len(".json")]
                            if req_id in seen:
                                continue
                            seen.add(req_id)
                            req_path = os.path.join(self.bridge, name)
                            try:
                                st = os.stat(req_path)
                                modes.append(stat.S_IMODE(st.st_mode))
                                with open(req_path, "r", encoding="utf-8") as fh:
                                    req = json.load(fh)
                            except (OSError, ValueError):
                                continue
                            res = {"ok": True, "reqId": req.get("reqId", req_id),
                                   "action": req.get("action")}
                            res_path = os.path.join(self.bridge, f"res_{req_id}.json")
                            tmp_path = res_path + ".tmp"
                            with open(tmp_path, "w", encoding="utf-8") as fh:
                                json.dump(res, fh)
                            os.replace(tmp_path, res_path)
                except OSError:
                    pass
                time.sleep(0.005)

        t = threading.Thread(target=loop, daemon=True)
        t.start()
        self.addCleanup(stop.set)
        status, _h, body = self.post_json("/api/rpg/action", {
            "token": VALID_TOKEN,
            "action": "refresh",
        })
        self.assertEqual(status, 200)
        self.assertTrue(body["ok"])
        self.assertEqual(modes, [0o600])

    def test_fastdl_ipv6_bind_family(self):
        # FastDLServer must infer the socket address family from the bind
        # address: an ("::1", 0) bind has to produce an AF_INET6 server that
        # still serves /healthz over IPv6 HTTP. Until that fix lands, the
        # AF_INET-only HTTPServer raises OSError on "::1" and we skip.
        try:
            srv = fastdl.FastDLServer(("::1", 0), fastdl.FastDLRequestHandler, self.cstrike)
        except OSError:
            self.skipTest("IPv6 loopback unavailable")
        self.assertEqual(srv.address_family, socket.AF_INET6)
        thread = threading.Thread(target=srv.serve_forever, daemon=True)
        thread.start()
        try:
            port = srv.server_address[1]
            conn = http.client.HTTPConnection("::1", port, timeout=10)
            try:
                conn.request("GET", "/healthz")
                resp = conn.getresponse()
                data = resp.read()
            finally:
                conn.close()
            self.assertEqual(resp.status, 200)
            self.assertIn(b"ok", data)
        finally:
            srv.shutdown()
            srv.server_close()
            thread.join(timeout=5)

    def test_stale_orphaned_bridge_files_swept_on_startup_and_periodically(self):
        old_ts = time.time() - 120.0
        stale_names = ("req_deadbeef01.json", "req_deadbeef02.json.tmp", "res_deadbeef03.json")
        for name in stale_names:
            path = os.path.join(self.bridge, name)
            with open(path, "w", encoding="utf-8") as fh:
                fh.write('{"password":"secret"}')
            os.utime(path, (old_ts, old_ts))

        fresh_req = os.path.join(self.bridge, "req_fresh0001.json")
        with open(fresh_req, "w", encoding="utf-8") as fh:
            fh.write("{}")
        dot_file = os.path.join(self.bridge, ".req_hidden.json")
        with open(dot_file, "w", encoding="utf-8") as fh:
            fh.write("{}")
        os.utime(dot_file, (old_ts, old_ts))
        ext_target = os.path.join(self.tmp.name, "ext.json")
        with open(ext_target, "w", encoding="utf-8") as fh:
            fh.write("{}")
        os.utime(ext_target, (old_ts, old_ts))
        sym_req = os.path.join(self.bridge, "req_symlink.json")
        os.symlink(ext_target, sym_req)

        # Startup sweep removes stale regular req_/res_ files only.
        srv = fastdl.FastDLServer(("127.0.0.1", 0), fastdl.FastDLRequestHandler, self.cstrike)
        try:
            for name in stale_names:
                self.assertFalse(os.path.exists(os.path.join(self.bridge, name)), name)
            self.assertTrue(os.path.exists(fresh_req))
            self.assertTrue(os.path.exists(dot_file))
            self.assertTrue(os.path.islink(sym_req))
            self.assertTrue(os.path.exists(ext_target))
            self.assertTrue(os.path.exists(os.path.join(self.bridge, "web_base_url.txt")))

            # Periodic sweep is throttled, then removes newly expired files when elapsed.
            late_req = os.path.join(self.bridge, "req_late0001.json")
            with open(late_req, "w", encoding="utf-8") as fh:
                fh.write("{}")
            os.utime(late_req, (old_ts, old_ts))
            self.assertEqual(srv.maybe_sweep_stale_bridge_files(interval_sec=30.0), 0)
            self.assertTrue(os.path.exists(late_req))
            srv._last_bridge_sweep = time.monotonic() - 31.0
            self.assertEqual(srv.maybe_sweep_stale_bridge_files(interval_sec=30.0), 1)
            self.assertFalse(os.path.exists(late_req))
        finally:
            srv.server_close()


if __name__ == "__main__":
    unittest.main()

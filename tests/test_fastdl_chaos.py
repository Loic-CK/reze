#!/usr/bin/env python3
"""No-HLDS chaos & fault-injection tests for the FastDL <-> QuickJS file bridge."""

import collections
import http.client
import json
import os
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

import fastdl_http  # noqa: E402
import fastdl_security  # noqa: E402
import fastdl_server  # noqa: E402
import fastdl_webhooks  # noqa: E402

VALID_TOKEN = "a" * 32
TEST_WEBHOOK_URL = "http://127.0.0.1:18080/webhook"


def _write_file(path, data):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    mode = "wb" if isinstance(data, (bytes, bytearray)) else "w"
    kwargs = {} if "b" in mode else {"encoding": "utf-8"}
    with open(path, mode, **kwargs) as fh:
        fh.write(data)


def _write_session(cstrike_dir, token=VALID_TOKEN, expires_offset=3600, client_ip="127.0.0.1"):
    path = os.path.join(cstrike_dir, "addons", "reze", "data", "rpg_bridge", "sessions", f"{token}.json")
    _write_file(
        path,
        json.dumps({
            "token": token,
            "playerId": 1,
            "profileId": "chaos_profile",
            "expiresAt": time.time() + expires_offset,
            "clientIp": client_ip,
            "snapshot": {"playerId": 1, "salt": "secret", "passHash": "hash"},
        }),
    )
    return path


class _FastDLServerMixin:
    def _start_server(self, cstrike_dir):
        server = fastdl_server.FastDLServer(
            ("127.0.0.1", 0), fastdl_http.FastDLRequestHandler, cstrike_dir
        )
        server.rpg_rpc_timeout = 0.6
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        self.addCleanup(self._stop_server, server, thread)
        return server, server.server_address[1]

    @staticmethod
    def _stop_server(server, thread):
        server.shutdown()
        server.server_close()
        thread.join(timeout=5)


class WebhookOutboxChaosTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="reze-chaos-wh-")
        self.addCleanup(self.tmp.cleanup)
        self.cstrike = os.path.join(self.tmp.name, "cstrike")
        os.makedirs(self.cstrike, exist_ok=True)

    def _make_worker(self, post_fn, **kwargs):
        return fastdl_webhooks.WebhookBridgeWorker(
            self.cstrike,
            webhook_url=TEST_WEBHOOK_URL,
            allow_custom_url=True,
            post_fn=post_fn,
            sleep_fn=lambda _d: None,
            **kwargs,
        )

    def test_malformed_truncated_non_object_and_oversized_outbox_files(self):
        delivered = []

        def post_fn(_url, body_bytes, _headers, _timeout):
            delivered.append(json.loads(body_bytes.decode("utf-8")))
            return 204, {}

        worker = self._make_worker(post_fn)
        _write_file(os.path.join(worker.outbox_dir, "01_truncated.json"), '{"title": "cut')
        _write_file(os.path.join(worker.outbox_dir, "02_bad_utf8.json"), b"\xff\xfe\x00notjson")
        _write_file(os.path.join(worker.outbox_dir, "03_array.json"), "[1, 2, 3]")
        oversized = json.dumps({"title": "x" * (fastdl_webhooks.MAX_OUTBOX_FILE_BYTES + 256)})
        _write_file(os.path.join(worker.outbox_dir, "04_huge.json"), oversized)
        _write_file(os.path.join(worker.outbox_dir, "05_valid.json"), json.dumps({"title": "survived"}))

        count = worker.poll_once()
        self.assertEqual(count, 1)
        self.assertEqual(len(delivered), 1)
        self.assertEqual(delivered[0]["embeds"][0]["title"], "survived")
        self.assertEqual(worker.dead_letter_count, 4)
        dl_files = sorted(os.listdir(worker.dead_letter_dir))
        self.assertEqual(
            dl_files,
            ["01_truncated.json", "02_bad_utf8.json", "03_array.json", "04_huge.json"],
        )
        self.assertEqual(os.listdir(worker.outbox_dir), [])

    def test_dead_letter_queue_pruned_at_cap(self):
        worker = self._make_worker(lambda *_a: (204, {}))
        total = fastdl_webhooks.MAX_DEAD_LETTER_FILES + 25
        for i in range(total):
            _write_file(os.path.join(worker.dead_letter_dir, f"evt_{i:04d}.json"), "{}")
        _write_file(os.path.join(worker.outbox_dir, "overflow.json"), "{bad")
        worker.poll_once()
        remaining = [n for n in os.listdir(worker.dead_letter_dir) if not n.startswith(".")]
        self.assertEqual(len(remaining), fastdl_webhooks.MAX_DEAD_LETTER_FILES)

    def test_stale_inflight_dotfiles_and_symlinks_are_ignored(self):
        delivered = []

        def post_fn(_url, body_bytes, _headers, _timeout):
            delivered.append(json.loads(body_bytes.decode("utf-8")))
            return 204, {}

        worker = self._make_worker(post_fn)
        stale_inflight = os.path.join(worker.outbox_dir, ".inflight.99999.1.old.json")
        _write_file(stale_inflight, json.dumps({"title": "stale"}))
        _write_file(os.path.join(worker.outbox_dir, "partial.tmp"), '{"title": "tmp"}')

        outside_secret = os.path.join(self.tmp.name, "outside.json")
        _write_file(outside_secret, json.dumps({"title": "secret"}))
        os.symlink(outside_secret, os.path.join(worker.outbox_dir, "00_link.json"))
        _write_file(os.path.join(worker.outbox_dir, "01_real.json"), json.dumps({"title": "real"}))

        self.assertEqual(worker.poll_once(), 1)
        self.assertEqual([d["embeds"][0]["title"] for d in delivered], ["real"])
        self.assertTrue(os.path.exists(stale_inflight))
        self.assertEqual(worker.dead_letter_count, 0)

    def test_poison_pill_report_dead_letters_without_stranding_inflight(self):
        delivered = []

        def post_fn(_url, body_bytes, _headers, _timeout):
            delivered.append(json.loads(body_bytes.decode("utf-8")))
            return 204, {}

        worker = self._make_worker(post_fn)
        bad_time = {
            "eventType": "player_report",
            "reportMeta": {"history": [{"type": "trigger", "timeSec": "bad", "round": 1, "label": "door"}]},
        }
        bad_damage = {
            "eventType": "player_report",
            "reportMeta": {"history": [{"type": "dmg", "timeSec": 1.5, "round": 1, "damage": "bad", "label": "glass"}]},
        }
        _write_file(os.path.join(worker.outbox_dir, "01_bad_time.json"), json.dumps(bad_time))
        _write_file(os.path.join(worker.outbox_dir, "02_bad_dmg.json"), json.dumps(bad_damage))
        _write_file(os.path.join(worker.outbox_dir, "03_valid.json"), json.dumps({"title": "ok"}))

        self.assertEqual(worker.poll_once(), 1)
        self.assertEqual([d["embeds"][0]["title"] for d in delivered], ["ok"])
        self.assertEqual(worker.dead_letter_count, 2)
        self.assertEqual(sorted(os.listdir(worker.dead_letter_dir)), ["01_bad_time.json", "02_bad_dmg.json"])
        self.assertEqual(os.listdir(worker.outbox_dir), [])

    def test_player_report_escapes_backticks_in_auth_and_hwid(self):
        payload = fastdl_webhooks.format_discord_payload({
            "eventType": "player_report",
            "reportMeta": {
                "suspectName": "Griefer",
                "suspectAuthId": "STEAM_0:1:123` ```@everyone```",
                "suspectHwid": "abcd`1234`efgh",
            },
        })
        fields = {f["name"]: f["value"] for f in payload["embeds"][0]["fields"]}
        auth_field = fields["AuthID / HWID"]
        self.assertNotIn("```", auth_field)
        # Exactly 4 backticks remain: one wrapping pair each for Auth and HWID.
        self.assertEqual(auth_field.count("`"), 4)
        self.assertIn("Auth: `STEAM_0:1:123 @everyone`", auth_field)
        self.assertIn("HWID: `abcd1234efgh`", auth_field)

    def test_corrupt_and_symlinked_secret_file_returns_empty_url(self):
        bridge_dir = os.path.join(self.tmp.name, "bridge")
        secret_path = os.path.join(bridge_dir, "webhook.secret.json")
        _write_file(secret_path, "{broken")
        with mock.patch.dict(os.environ, {"REZE_DISCORD_WEBHOOK_URL": ""}, clear=False):
            self.assertEqual(fastdl_webhooks.resolve_webhook_url(bridge_dir), "")
            _write_file(secret_path, json.dumps(["not-a-dict"]))
            self.assertEqual(fastdl_webhooks.resolve_webhook_url(bridge_dir), "")
            huge_secret = json.dumps({
                "webhook_url": "https://discord.com/api/webhooks/1/tok",
                "pad": "x" * (fastdl_security.MAX_WEBHOOK_SECRET_BYTES + 64),
            })
            _write_file(secret_path, huge_secret)
            self.assertEqual(fastdl_webhooks.resolve_webhook_url(bridge_dir), "")
            os.remove(secret_path)
            real = os.path.join(self.tmp.name, "real_secret.json")
            _write_file(real, json.dumps({"webhook_url": "https://discord.com/api/webhooks/1/tok"}))
            os.symlink(real, secret_path)
            self.assertEqual(fastdl_webhooks.resolve_webhook_url(bridge_dir), "")

    def test_concurrent_workers_claim_each_outbox_event_exactly_once(self):
        lock = threading.Lock()
        seen = []
        n_events = 40
        n_workers = 6
        barrier = threading.Barrier(n_workers)

        def post_fn(_url, body_bytes, _headers, _timeout):
            title = json.loads(body_bytes.decode("utf-8"))["embeds"][0]["title"]
            time.sleep(0.002)
            with lock:
                seen.append(title)
            return 204, {}

        seed = self._make_worker(post_fn)
        expected = {f"event_{i:03d}" for i in range(n_events)}
        for title in expected:
            _write_file(os.path.join(seed.outbox_dir, f"{title}.json"), json.dumps({"title": title}))
        # Mix in malformed files that must not cause duplicates or crashes.
        for i in range(4):
            _write_file(os.path.join(seed.outbox_dir, f"z_bad_{i}.json"), "{trunc")

        errors = []

        def run_worker():
            try:
                worker = self._make_worker(post_fn)
                barrier.wait(timeout=5)
                while True:
                    worker.poll_once()
                    remaining = [
                        n for n in os.listdir(worker.outbox_dir)
                        if not n.startswith(".") and n.endswith(".json")
                    ]
                    if not remaining:
                        break
            except Exception as exc:  # pragma: no cover
                with lock:
                    errors.append(exc)

        threads = [threading.Thread(target=run_worker) for _ in range(n_workers)]
        for t in threads:
            t.start()
        for t in threads:
            t.join(timeout=15)

        self.assertEqual(errors, [])
        counts = collections.Counter(seen)
        self.assertEqual(set(counts.keys()), expected)
        duplicates = {k: v for k, v in counts.items() if v != 1}
        self.assertEqual(duplicates, {}, f"duplicate deliveries detected: {duplicates}")


class HttpBridgeChaosTests(_FastDLServerMixin, unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="reze-chaos-http-")
        self.addCleanup(self.tmp.cleanup)
        self.cstrike = os.path.join(self.tmp.name, "cstrike")
        os.makedirs(self.cstrike, exist_ok=True)

    def _req(self, port, method, path, body=None, headers=None):
        conn = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
        try:
            conn.request(method, path, body=body, headers=headers or {})
            resp = conn.getresponse()
            raw = resp.read()
            return resp.status, raw
        finally:
            conn.close()

    def test_corrupt_and_oversized_session_and_snapshot_files(self):
        _server, port = self._start_server(self.cstrike)
        sess_path = _write_session(self.cstrike)
        _write_file(sess_path, '{"broken":')
        status, _ = self._req(port, "GET", "/api/rpg/state", headers={"Authorization": f"Bearer {VALID_TOKEN}"})
        self.assertEqual(status, 401)

        huge_session = json.dumps({"expiresAt": time.time() + 3600, "pad": "x" * (fastdl_http.FastDLRequestHandler.MAX_SESSION_FILE_BYTES + 128)})
        _write_file(sess_path, huge_session)
        status, _ = self._req(port, "GET", "/api/rpg/state", headers={"Authorization": f"Bearer {VALID_TOKEN}"})
        self.assertEqual(status, 401)

        snap_path = os.path.join(self.cstrike, "addons", "reze", "data", "discord_server_state.json")
        _write_file(snap_path, "{truncated")
        status, raw = self._req(port, "GET", "/readyz")
        self.assertEqual(status, 503)
        self.assertEqual(json.loads(raw)["reason"], "snapshot_invalid")

        huge_snap = json.dumps({"updatedAt": time.time(), "pad": "x" * (fastdl_http.FastDLRequestHandler.MAX_SESSION_FILE_BYTES + 128)})
        _write_file(snap_path, huge_snap)
        status, raw = self._req(port, "GET", "/readyz")
        self.assertEqual(status, 503)
        self.assertEqual(json.loads(raw)["reason"], "snapshot_invalid")

    def test_action_oversized_payload_rejected_without_bridge_write(self):
        _server, port = self._start_server(self.cstrike)
        _write_session(self.cstrike)
        payload = json.dumps({"token": VALID_TOKEN, "action": "refresh", "pad": "x" * 5000})
        status, raw = self._req(
            port, "POST", "/api/rpg/action", body=payload,
            headers={"Content-Type": "application/json"},
        )
        self.assertEqual(status, 413)
        self.assertEqual(json.loads(raw)["reason"], "payload_too_large")
        bridge_dir = os.path.join(self.cstrike, "addons", "reze", "data", "rpg_bridge")
        leftovers = [n for n in os.listdir(bridge_dir) if n.startswith("req_")]
        self.assertEqual(leftovers, [])

    def test_action_recovers_from_partial_response_write(self):
        _server, port = self._start_server(self.cstrike)
        _write_session(self.cstrike)
        bridge_dir = os.path.join(self.cstrike, "addons", "reze", "data", "rpg_bridge")
        stop = threading.Event()

        def responder():
            while not stop.is_set():
                for name in os.listdir(bridge_dir):
                    if name.startswith("req_") and name.endswith(".json"):
                        req_id = name[len("req_"):-len(".json")]
                        res_path = os.path.join(bridge_dir, f"res_{req_id}.json")
                        # First expose a truncated partial write, then atomically replace with valid JSON.
                        _write_file(res_path, '{"ok": true, "reason": "partial')
                        time.sleep(0.06)
                        tmp_res = res_path + ".tmp"
                        _write_file(
                            tmp_res,
                            json.dumps({
                                "ok": True,
                                "reason": "refreshed",
                                "snapshot": {"playerId": 1, "salt": "leak", "passHash": "leak"},
                            }),
                        )
                        os.replace(tmp_res, res_path)
                        return
                time.sleep(0.01)

        t = threading.Thread(target=responder, daemon=True)
        t.start()
        try:
            body = json.dumps({"token": VALID_TOKEN, "action": "refresh"})
            status, raw = self._req(
                port, "POST", "/api/rpg/action", body=body,
                headers={"Content-Type": "application/json"},
            )
        finally:
            stop.set()
            t.join(timeout=3)

        self.assertEqual(status, 200)
        data = json.loads(raw)
        self.assertTrue(data["ok"])
        self.assertEqual(data["reason"], "refreshed")
        self.assertNotIn("salt", data["snapshot"])
        self.assertNotIn("passHash", data["snapshot"])
        leftovers = [n for n in os.listdir(bridge_dir) if n.startswith(("req_", "res_"))]
        self.assertEqual(leftovers, [])

    def test_metrics_ignores_inflight_and_symlink_files(self):
        _server, port = self._start_server(self.cstrike)
        outbox = os.path.join(self.cstrike, "addons", "reze", "data", "webhook_bridge", "outbox")
        os.makedirs(outbox, exist_ok=True)
        _write_file(os.path.join(outbox, ".inflight.1.2.a.json"), "{}")
        _write_file(os.path.join(outbox, "real.json"), "{}")
        target = os.path.join(self.tmp.name, "ext.json")
        _write_file(target, "{}")
        os.symlink(target, os.path.join(outbox, "link.json"))

        status, raw = self._req(port, "GET", "/metrics")
        self.assertEqual(status, 200)
        self.assertIn("reze_discord_outbox_pending 1", raw.decode("utf-8"))

    def test_symlink_and_traversal_rejection(self):
        _server, port = self._start_server(self.cstrike)
        maps_dir = os.path.join(self.cstrike, "maps")
        os.makedirs(maps_dir, exist_ok=True)
        secret = os.path.join(self.cstrike, "server.cfg")
        _write_file(secret, 'rcon_password "secret"\n')
        os.symlink(secret, os.path.join(maps_dir, "evil.bsp"))

        status, _ = self._req(port, "GET", "/cstrike/maps/evil.bsp")
        self.assertEqual(status, 403)
        status, _ = self._req(port, "GET", "/cstrike/maps/%2e%2e/server.cfg")
        self.assertEqual(status, 403)

        # Symlinked RPG web asset must also be rejected with 403.
        fake_rpg_dir = os.path.join(self.tmp.name, "rpg_assets")
        os.makedirs(fake_rpg_dir, exist_ok=True)
        outside_js = os.path.join(self.tmp.name, "outside.js")
        _write_file(outside_js, "console.log('nope');")
        os.symlink(outside_js, os.path.join(fake_rpg_dir, "core.js"))
        with mock.patch.object(fastdl_http, "web_rpg_dir", fake_rpg_dir):
            status, _ = self._req(port, "GET", "/rpg/assets/core.js")
        self.assertEqual(status, 403)

        # In-directory symlinked RPG asset must also be rejected via O_NOFOLLOW.
        _write_file(os.path.join(fake_rpg_dir, "settings.js"), "/* legit */")
        os.symlink("settings.js", os.path.join(fake_rpg_dir, "chrome.css"))
        with mock.patch.object(fastdl_http, "web_rpg_dir", fake_rpg_dir):
            status, _ = self._req(port, "GET", "/rpg/assets/chrome.css")
        self.assertEqual(status, 403)

    def test_action_rejects_symlink_and_oversized_res_path(self):
        _server, port = self._start_server(self.cstrike)
        _write_session(self.cstrike)
        bridge_dir = os.path.join(self.cstrike, "addons", "reze", "data", "rpg_bridge")
        outside_res = os.path.join(self.tmp.name, "outside_res.json")
        _write_file(outside_res, json.dumps({"ok": True, "leaked": "secret"}))

        for mode in ("symlink", "oversized"):
            with self.subTest(mode=mode):
                stop = threading.Event()
                created_res = []

                def responder():
                    while not stop.is_set():
                        for name in os.listdir(bridge_dir):
                            if name.startswith("req_") and name.endswith(".json"):
                                req_id = name[len("req_"):-len(".json")]
                                res_path = os.path.join(bridge_dir, f"res_{req_id}.json")
                                created_res.append(res_path)
                                if mode == "symlink":
                                    os.symlink(outside_res, res_path)
                                else:
                                    _write_file(
                                        res_path,
                                        json.dumps({"ok": True, "pad": "x" * (fastdl_security.MAX_BRIDGE_RESPONSE_BYTES + 64)}),
                                    )
                                return
                        time.sleep(0.01)

                t = threading.Thread(target=responder, daemon=True)
                t.start()
                try:
                    status, raw = self._req(
                        port,
                        "POST",
                        "/api/rpg/action",
                        body=json.dumps({"token": VALID_TOKEN, "action": "refresh"}),
                        headers={"Content-Type": "application/json"},
                    )
                finally:
                    stop.set()
                    t.join(timeout=3)
                self.assertEqual(status, 502)
                self.assertEqual(json.loads(raw), {"ok": False, "reason": "invalid_bridge_response"})
                self.assertEqual([n for n in os.listdir(bridge_dir) if n.startswith("req_")], [])
                if mode == "oversized":
                    self.assertTrue(created_res)
                    self.assertFalse(os.path.exists(created_res[0]))
                else:
                    self.assertTrue(os.path.exists(outside_res))
                    for rp in created_res:
                        if os.path.islink(rp):
                            os.unlink(rp)

    def test_readyz_dangling_symlink_reports_snapshot_invalid(self):
        _server, port = self._start_server(self.cstrike)
        snap_path = os.path.join(self.cstrike, "addons", "reze", "data", "discord_server_state.json")
        os.makedirs(os.path.dirname(snap_path), exist_ok=True)
        os.symlink(os.path.join(self.tmp.name, "missing.json"), snap_path)
        status, raw = self._req(port, "GET", "/readyz")
        self.assertEqual(status, 503)
        self.assertEqual(json.loads(raw)["reason"], "snapshot_invalid")


class SecurityValidationChaosTests(unittest.TestCase):
    def test_fastdl_relpath_rejects_traversal_and_malformed_inputs(self):
        bad_paths = [
            "",
            "../server.cfg",
            "maps/../../etc/passwd",
            "maps\\ze_test.bsp",
            "maps/ze_test.bsp\x00.txt",
            "maps/.hidden.bsp",
            ".hidden.wad",
            "addons/reze/data/rpg_bridge/sessions/abc.json",
            "maps/ze_test.cfg",
            "maps/ze_test.so",
            "a/" * (fastdl_security.MAX_FASTDL_PATH_PARTS + 1) + "x.bsp",
            "maps/" + ("a" * fastdl_security.MAX_FASTDL_RELPATH_LEN) + ".bsp",
        ]
        for rel in bad_paths:
            with self.subTest(rel=rel):
                self.assertFalse(fastdl_security.is_allowed_fastdl_relpath(rel))

        for rel in ("maps/ze_test.bsp", "maps/ze_test.bsp.bz2", "custom.wad", "custom.wad.bz2"):
            with self.subTest(rel=rel):
                self.assertTrue(fastdl_security.is_allowed_fastdl_relpath(rel))

    def test_load_valid_session_rejects_traversal_tokens(self):
        with tempfile.TemporaryDirectory(prefix="reze-chaos-sec-") as bridge_dir:
            bad_tokens = [
                "",
                "../" + "a" * 24,
                "A" * 32,
                "a" * 23,
                "a" * 65,
                "a" * 31 + "\x00",
            ]
            for tok in bad_tokens:
                with self.subTest(tok=tok):
                    self.assertIsNone(fastdl_security._load_valid_session(bridge_dir, tok))

    def test_token_bucket_concurrent_cap(self):
        bucket = fastdl_security._TokenBucket(capacity=10.0, refill_per_sec=0.0)
        granted = []
        lock = threading.Lock()
        barrier = threading.Barrier(8)

        def hammer():
            barrier.wait(timeout=5)
            local = sum(1 for _ in range(10) if bucket.try_consume(1.0))
            with lock:
                granted.append(local)

        threads = [threading.Thread(target=hammer) for _ in range(8)]
        for t in threads:
            t.start()
        for t in threads:
            t.join(timeout=5)
        self.assertEqual(sum(granted), 10)

    def test_poll_bridge_response_lstats_before_unlinking_oversized_file(self):
        with tempfile.TemporaryDirectory(prefix="reze-chaos-res-") as tmp:
            res_path = os.path.join(tmp, "res_toctou.json")
            outside = os.path.join(tmp, "outside.json")
            _write_file(outside, json.dumps({"ok": True}))
            _write_file(res_path, json.dumps({"ok": True}))

            real_fdopen = os.fdopen

            def swap_to_symlink_on_fdopen(fd, *args, **kwargs):
                fh = real_fdopen(fd, *args, **kwargs)
                orig_read = fh.read

                def read_and_swap(n=-1):
                    _ = orig_read(n)
                    os.unlink(res_path)
                    os.symlink(outside, res_path)
                    return b"x" * (fastdl_security.MAX_BRIDGE_RESPONSE_BYTES + 1)

                fh.read = read_and_swap
                return fh

            with mock.patch.object(fastdl_security.os, "fdopen", side_effect=swap_to_symlink_on_fdopen):
                found, result, reason = fastdl_security.poll_bridge_response(res_path, timeout=0.5)
            self.assertEqual((found, result, reason), (False, None, "invalid_bridge_response"))
            self.assertTrue(os.path.islink(res_path))
            self.assertTrue(os.path.exists(outside))
            os.unlink(res_path)

            # Regular file returning oversized bytes on read must still be unlinked.
            _write_file(res_path, json.dumps({"ok": True}))

            def oversized_read_on_fdopen(fd, *args, **kwargs):
                fh = real_fdopen(fd, *args, **kwargs)
                fh.read = lambda _n=-1: b"x" * (fastdl_security.MAX_BRIDGE_RESPONSE_BYTES + 1)
                return fh

            with mock.patch.object(fastdl_security.os, "fdopen", side_effect=oversized_read_on_fdopen):
                found, result, reason = fastdl_security.poll_bridge_response(res_path, timeout=0.5)
            self.assertEqual((found, result, reason), (False, None, "invalid_bridge_response"))
            self.assertFalse(os.path.exists(res_path))


if __name__ == "__main__":
    unittest.main()

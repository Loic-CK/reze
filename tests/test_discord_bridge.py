#!/usr/bin/env python3
"""Unit and integration tests for the ReZE Discord Webhook Bridge & FastDL worker."""

import http.server
import json
import os
from pathlib import Path
import shutil
import stat
import subprocess
import sys
import tempfile
import threading
import unittest
import urllib.error

REPO_ROOT = Path(__file__).resolve().parents[1]
SCRIPTS_DIR = REPO_ROOT / "scripts"
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

import fastdl  # noqa: E402
import fastdl_webhooks  # noqa: E402
from fastdl_webhooks import (  # noqa: E402
    USER_AGENT,
    WebhookBridgeWorker,
    format_discord_payload,
    redact_webhook_secrets,
    resolve_webhook_url,
    validate_discord_webhook_url,
)


class DiscordBridgeTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.cstrike = os.path.join(self.tmp.name, "cstrike")
        os.makedirs(self.cstrike, exist_ok=True)
        self.bridge_dir = fastdl._webhook_bridge_dir(self.cstrike)
        self.outbox_dir = os.path.join(self.bridge_dir, "outbox")
        self.dead_letter_dir = os.path.join(self.bridge_dir, "dead_letter")

    def _enqueue(self, filename: str, payload) -> str:
        os.makedirs(self.outbox_dir, exist_ok=True)
        path = os.path.join(self.outbox_dir, filename)
        with open(path, "w", encoding="utf-8") as fh:
            if isinstance(payload, str):
                fh.write(payload)
            else:
                json.dump(payload, fh)
        return path

    def test_js_discord_bridge_outbox_commands_and_sdk(self):
        node = shutil.which("node")
        self.assertIsNotNone(node, "Node.js is required for discord_bridge tests")
        proc = subprocess.run(
            [node, "--no-warnings", "tests/discord_bridge_test.mjs"],
            cwd=REPO_ROOT,
            capture_output=True,
            text=True,
            timeout=30,
            check=False,
        )
        self.assertEqual(proc.returncode, 0, proc.stdout + proc.stderr)
        self.assertIn("PASS: Discord Bridge Outbox, Cooldowns, Commands & SDK", proc.stdout)

    def test_js_discord_link_index_and_atomic_inbox(self):
        node = shutil.which("node")
        self.assertIsNotNone(node, "Node.js is required for discord_link_inbox tests")
        proc = subprocess.run(
            [node, "--no-warnings", "--experimental-vm-modules", "tests/discord_link_inbox_test.mjs"],
            cwd=REPO_ROOT,
            capture_output=True,
            text=True,
            timeout=30,
            check=False,
        )
        self.assertEqual(proc.returncode, 0, proc.stdout + proc.stderr)
        self.assertIn("PASS: Discord Link Index & Atomic Inbox Poller", proc.stdout)

    def test_bridge_dir_and_reexports(self):
        expected = os.path.join(self.cstrike, "addons", "reze", "data", "webhook_bridge")
        self.assertEqual(fastdl._webhook_bridge_dir(self.cstrike), expected)
        self.assertIs(fastdl.WebhookBridgeWorker, WebhookBridgeWorker)

    def test_validate_discord_webhook_url(self):
        for host in ("discord.com", "discordapp.com", "ptb.discord.com", "canary.discord.com"):
            self.assertTrue(
                validate_discord_webhook_url(f"https://{host}/api/webhooks/123456/secret_tok")
            )

        bad_urls = [
            "",
            None,
            "http://discord.com/api/webhooks/123456/secret_tok",
            "https://evil.example.com/api/webhooks/123456/secret_tok",
            "https://discord.com/api/v10/channels/123",
            "https://discord.com/api/webhooks/",
            "https://user:pass@discord.com/api/webhooks/123456/secret_tok",
            "https://discord.com:8443/api/webhooks/123456/secret_tok",
            "http://127.0.0.1:9000/api/webhooks/123456/secret_tok",
        ]
        for url in bad_urls:
            self.assertFalse(validate_discord_webhook_url(url), f"Expected rejection for {url!r}")

        self.assertTrue(
            validate_discord_webhook_url(
                "http://127.0.0.1:9000/webhook", allow_custom_url=True
            )
        )
        self.assertTrue(
            validate_discord_webhook_url(
                "http://localhost:8080/api/webhooks/1/tok", allow_custom_url=True
            )
        )
        self.assertFalse(
            validate_discord_webhook_url(
                "http://evil.example.com/webhook", allow_custom_url=True
            )
        )

    def test_validate_discord_webhook_url_strict_shape(self):
        # Traversal segments, extra subpaths, fragments, and non-allowlisted
        # query keys are all rejected.
        bad_urls = [
            "https://discord.com/api/webhooks/123/../secret",
            "https://discord.com/api/webhooks/123/..",
            "https://discord.com/api/webhooks/123/secret/extra",
            "https://discord.com/api/webhooks/123/secret#frag",
            "https://discord.com/api/webhooks/123/secret?token=x",
            "https://discord.com/api/webhooks/123/secret?wait=true&evil=1",
            "https://discord.com/api/webhooks/abc/secret",
            "https://discord.com/api/webhooks//secret",
            "https://discord.com/api/webhooks/123/secret%2Fextra",
        ]
        for url in bad_urls:
            self.assertFalse(validate_discord_webhook_url(url), f"Expected rejection for {url!r}")

        good_urls = [
            "https://discord.com/api/webhooks/123/secret",
            "https://discord.com/api/webhooks/123/secret-with.dots-1",
            "https://discord.com/api/webhooks/123/secret?wait=true",
            "https://discord.com/api/webhooks/123/secret?wait=true&thread_id=456",
        ]
        for url in good_urls:
            self.assertTrue(validate_discord_webhook_url(url), f"Expected acceptance for {url!r}")

    def test_redact_webhook_secrets(self):
        raw = (
            "POST https://discord.com/api/webhooks/9876543210/mySuperSecretToken_XYZ "
            "failed with error '/api/webhooks/111/abcDEF-123'"
        )
        redacted = redact_webhook_secrets(raw)
        self.assertNotIn("mySuperSecretToken_XYZ", redacted)
        self.assertNotIn("abcDEF-123", redacted)
        self.assertIn("/api/webhooks/9876543210/REDACTED", redacted)
        self.assertIn("/api/webhooks/111/REDACTED", redacted)

    def test_secret_resolution_env_and_secret_file_only(self):
        os.makedirs(self.bridge_dir, exist_ok=True)
        secret_file = os.path.join(self.bridge_dir, "webhook.secret.json")
        with open(secret_file, "w", encoding="utf-8") as fh:
            json.dump({"webhook_url": "https://discord.com/api/webhooks/222/file_tok"}, fh)

        # Config files must never be consulted for secrets.
        cfg_dir = os.path.join(self.cstrike, "addons", "reze", "configs")
        os.makedirs(cfg_dir, exist_ok=True)
        with open(os.path.join(cfg_dir, "retention.json"), "w", encoding="utf-8") as fh:
            json.dump({"discord": {"webhook_url": "https://discord.com/api/webhooks/999/bad"}}, fh)

        old_env = os.environ.pop("REZE_DISCORD_WEBHOOK_URL", None)
        try:
            self.assertEqual(
                resolve_webhook_url(self.bridge_dir),
                "https://discord.com/api/webhooks/222/file_tok",
            )
            os.environ["REZE_DISCORD_WEBHOOK_URL"] = "https://discord.com/api/webhooks/111/env_tok"
            self.assertEqual(
                resolve_webhook_url(self.bridge_dir),
                "https://discord.com/api/webhooks/111/env_tok",
            )
            os.remove(secret_file)
            os.environ.pop("REZE_DISCORD_WEBHOOK_URL", None)
            self.assertEqual(resolve_webhook_url(self.bridge_dir), "")
        finally:
            if old_env is not None:
                os.environ["REZE_DISCORD_WEBHOOK_URL"] = old_env
            else:
                os.environ.pop("REZE_DISCORD_WEBHOOK_URL", None)

    def test_format_discord_payload_handles_full_and_minimal_events(self):
        full = format_discord_payload({
            "eventType": "boss_kill",
            "serverName": "ZE EU #1",
            "mapName": "ze_jurassicpark4",
            "title": "Boss Defeated!",
            "description": "Gargantua fell",
            "color": 0xE67E22,
            "fields": [{"name": "Killer", "value": "Alice", "inline": True}],
            "footer": {"text": "ReZE Native • ze_jurassicpark4"},
            "timestamp": "2026-12-07T12:00:00Z",
        })
        self.assertEqual(full["username"], "ZE EU #1")
        self.assertEqual(full["allowed_mentions"], {"parse": []})
        embed = full["embeds"][0]
        self.assertEqual(embed["title"], "Boss Defeated!")
        self.assertEqual(embed["description"], "Gargantua fell")
        self.assertEqual(embed["color"], 0xE67E22)
        self.assertEqual(embed["fields"], [{"name": "Killer", "value": "Alice", "inline": True}])
        self.assertEqual(embed["footer"], {"text": "ReZE Native • ze_jurassicpark4"})
        self.assertEqual(embed["timestamp"], "2026-12-07T12:00:00Z")

        minimal = format_discord_payload({"eventType": "map_start"})
        self.assertEqual(minimal["username"], "ReZE Zombie Escape")
        self.assertEqual(minimal["allowed_mentions"], {"parse": []})
        min_embed = minimal["embeds"][0]
        self.assertEqual(min_embed["title"], "ReZE: Map Start")
        self.assertEqual(min_embed["description"], "")
        self.assertEqual(min_embed["fields"], [])
        self.assertIn("text", min_embed["footer"])
        self.assertTrue(min_embed["timestamp"].endswith("Z"))

    def test_worker_creates_secure_dirs_orders_and_deletes_on_204(self):
        delivered = []

        def fake_post(url, body_bytes, headers, timeout):
            delivered.append((url, json.loads(body_bytes.decode("utf-8")), headers, timeout))
            return 204, {}

        worker = WebhookBridgeWorker(
            self.cstrike,
            webhook_url="https://discord.com/api/webhooks/12345/secretTokenABC",
            post_fn=fake_post,
        )
        for d in (self.bridge_dir, self.outbox_dir, self.dead_letter_dir):
            self.assertTrue(os.path.isdir(d))
            self.assertEqual(stat.S_IMODE(os.stat(d).st_mode), 0o700)

        self._enqueue("0002_0001_escape_win.json", {"eventType": "escape_win", "title": "Second"})
        self._enqueue("0001_0001_map_start.json", {"eventType": "map_start", "title": "First"})
        self._enqueue(".hidden.tmp", "ignore me")

        count = worker.poll_once()
        self.assertEqual(count, 2)
        self.assertEqual(worker.sent_count, 2)
        self.assertEqual([d[1]["embeds"][0]["title"] for d in delivered], ["First", "Second"])
        self.assertEqual(delivered[0][2]["User-Agent"], USER_AGENT)
        self.assertEqual(
            [f for f in os.listdir(self.outbox_dir) if f.endswith(".json")],
            [],
        )

    def test_worker_honors_429_retry_after_capped_and_retries_to_dead_letter(self):
        sleeps = []
        responses = [
            (429, {"Retry-After": "120"}),
            (204, {}),
        ]

        def rate_limit_post(_url, _body, _headers, _timeout):
            return responses.pop(0)

        worker = WebhookBridgeWorker(
            self.cstrike,
            webhook_url="https://discord.com/api/webhooks/12345/secretTokenABC",
            max_retries=3,
            max_retry_after=60.0,
            post_fn=rate_limit_post,
            sleep_fn=sleeps.append,
        )
        self._enqueue("0001_0001_map_start.json", {"eventType": "map_start", "title": "RateLimited"})

        self.assertEqual(worker.poll_once(), 0)
        self.assertEqual(sleeps, [60.0])
        self.assertTrue(os.path.exists(os.path.join(self.outbox_dir, "0001_0001_map_start.json")))

        self.assertEqual(worker.poll_once(), 1)
        self.assertFalse(os.path.exists(os.path.join(self.outbox_dir, "0001_0001_map_start.json")))

        # Transient failures retry up to max_retries=3 then move to dead_letter/
        logs = []
        orig_emit = sys.modules["fastdl_webhooks"]._emit_log
        sys.modules["fastdl_webhooks"]._emit_log = lambda level, msg: logs.append(
            redact_webhook_secrets(msg)
        )
        try:
            def failing_post(url, _body, _headers, _timeout):
                raise urllib.error.URLError(f"cannot connect to {url}")

            fail_worker = WebhookBridgeWorker(
                self.cstrike,
                webhook_url="https://discord.com/api/webhooks/55555/topSecretXYZ",
                max_retries=3,
                post_fn=failing_post,
            )
            self._enqueue("0003_0001_boss_kill.json", {"eventType": "boss_kill", "title": "Fail"})

            for _ in range(3):
                self.assertEqual(fail_worker.poll_once(), 0)
                self.assertTrue(
                    os.path.exists(os.path.join(self.outbox_dir, "0003_0001_boss_kill.json"))
                )
                self.assertEqual(os.listdir(self.dead_letter_dir), [])

            # 4th failure exhausts 3 retries and dead-letters the file
            self.assertEqual(fail_worker.poll_once(), 0)
            self.assertFalse(
                os.path.exists(os.path.join(self.outbox_dir, "0003_0001_boss_kill.json"))
            )
            self.assertEqual(os.listdir(self.dead_letter_dir), ["0003_0001_boss_kill.json"])
            self.assertEqual(fail_worker.dead_letter_count, 1)
            self.assertTrue(any("/api/webhooks/55555/REDACTED" in line for line in logs), logs)
            self.assertFalse(any("topSecretXYZ" in line for line in logs), logs)
        finally:
            sys.modules["fastdl_webhooks"]._emit_log = orig_emit

    def test_default_post_never_follows_redirects(self):
        # SSRF guard: a 3xx response is a delivery failure, never re-requested.
        hits = []

        class Redirector(http.server.BaseHTTPRequestHandler):
            def do_POST(self):
                length = int(self.headers.get("Content-Length") or 0)
                self.rfile.read(length)
                hits.append(self.path)
                if self.path.startswith("/start"):
                    self.send_response(302)
                    self.send_header("Location", "/target")
                    self.end_headers()
                else:
                    self.send_response(204)
                    self.end_headers()

            def log_message(self, *_args):
                pass

        httpd = http.server.HTTPServer(("127.0.0.1", 0), Redirector)
        http_thread = threading.Thread(target=httpd.serve_forever, daemon=True)
        http_thread.start()
        self.addCleanup(lambda: (httpd.shutdown(), httpd.server_close(), http_thread.join(timeout=2)))
        port = httpd.server_address[1]

        status, _headers = fastdl_webhooks._default_post(
            f"http://127.0.0.1:{port}/start", b"{}", {}, 5.0
        )
        self.assertEqual(status, 302)
        self.assertEqual(hits, ["/start"])

    def test_worker_dead_letters_oversized_outbox_file(self):
        worker = WebhookBridgeWorker(
            self.cstrike,
            webhook_url="https://discord.com/api/webhooks/12345/secretTokenABC",
        )
        self._enqueue("0001_0001_huge.json", {"eventType": "map_start", "pad": "x" * (80 * 1024)})
        self.assertEqual(worker.poll_once(), 0)
        self.assertEqual([f for f in os.listdir(self.outbox_dir) if f.endswith(".json")], [])
        self.assertEqual(os.listdir(self.dead_letter_dir), ["0001_0001_huge.json"])

    def test_dead_letter_dir_pruned_to_newest_200(self):
        worker = WebhookBridgeWorker(
            self.cstrike,
            webhook_url="https://discord.com/api/webhooks/12345/secretTokenABC",
        )
        os.makedirs(self.dead_letter_dir, exist_ok=True)
        for i in range(205):
            with open(os.path.join(self.dead_letter_dir, f"{i:04d}_old.json"), "w", encoding="utf-8") as fh:
                fh.write("{}")
        # A malformed outbox file dead-letters normally, then pruning keeps
        # only the newest MAX_DEAD_LETTER_FILES entries.
        self._enqueue("9999_0001_new.json", "not-json{{{")
        worker.poll_once()
        names = os.listdir(self.dead_letter_dir)
        self.assertEqual(len(names), 200)
        self.assertIn("9999_0001_new.json", names)
        self.assertNotIn("0000_old.json", names)

    def test_worker_daemon_live_http_round_trip(self):
        received = []
        done = threading.Event()

        class Receiver(http.server.BaseHTTPRequestHandler):
            def do_POST(self):
                length = int(self.headers.get("Content-Length") or 0)
                body = self.rfile.read(length)
                received.append((dict(self.headers.items()), json.loads(body.decode("utf-8"))))
                self.send_response(204)
                self.end_headers()
                done.set()

            def log_message(self, *_args):
                pass

        httpd = http.server.HTTPServer(("127.0.0.1", 0), Receiver)
        http_thread = threading.Thread(target=httpd.serve_forever, daemon=True)
        http_thread.start()
        self.addCleanup(lambda: (httpd.shutdown(), httpd.server_close(), http_thread.join(timeout=2)))

        port = httpd.server_address[1]
        worker = WebhookBridgeWorker(
            self.cstrike,
            webhook_url=f"http://127.0.0.1:{port}/api/webhooks/1/test",
            poll_interval=0.05,
            allow_custom_url=True,
        )
        self._enqueue("0001_0001_test.json", {"eventType": "test", "title": "Live HTTP Test"})
        worker.start()
        self.addCleanup(worker.stop)

        self.assertTrue(done.wait(timeout=3.0), "WebhookBridgeWorker did not deliver live event")
        worker.stop(timeout=2.0)

        headers, payload = received[0]
        lower_headers = {k.lower(): v for k, v in headers.items()}
        self.assertEqual(lower_headers.get("user-agent"), USER_AGENT)
        self.assertEqual(payload["embeds"][0]["title"], "Live HTTP Test")
        self.assertEqual(os.listdir(self.outbox_dir), [])

    def test_format_discord_payload_player_report_meta_fallback(self):
        payload = format_discord_payload({
            "eventType": "player_report",
            "serverName": "ZE EU #1",
            "mapName": "ze_jurassicpark4",
            "description": "**Suspect** reported by **Reporter**",
            "reportMeta": {
                "suspectName": "Suspect",
                "suspectSlot": 5,
                "suspectAuthId": "STEAM_0:1:4242",
                "suspectVerified": True,
                "suspectHwid": "deadbeef" * 8,
                "reporterName": "Reporter",
                "reason": "Pressed elevator button early",
                "mapName": "ze_jurassicpark4",
                "round": 3,
                "history": [
                    {"type": "trigger", "timeSec": 45.2, "round": 3, "entityId": 12, "label": "Elevator"},
                    {"type": "breakable_damage", "timeSec": 47.0, "round": 3, "entityId": 88, "damage": 90, "label": "wood_wall"},
                ],
            },
        })
        self.assertEqual(payload["allowed_mentions"], {"parse": []})
        embed = payload["embeds"][0]
        self.assertEqual(embed["title"], "Anti-Grief Player Report")
        self.assertEqual(embed["color"], 0xE67E22)
        fields = {f["name"]: f["value"] for f in embed["fields"]}
        self.assertEqual(fields["Suspect"], "Suspect (#5)")
        self.assertIn("STEAM_0:1:4242", fields["AuthID / HWID"])
        self.assertIn("deadbeef", fields["AuthID / HWID"])
        self.assertIn("Elevator", fields["Recent Triggers / Breakables"])
        self.assertIn("dmg #88 (90)", fields["Recent Triggers / Breakables"])

    def test_worker_atomic_claim_prevents_duplicate_delivery_across_workers(self):
        delivered = []
        worker2_holder = []

        def worker1_post(url, body_bytes, _headers, _timeout):
            delivered.append(("w1", json.loads(body_bytes.decode("utf-8"))["embeds"][0]["title"]))
            # Simulate a second concurrent worker polling while Worker 1's HTTP POST is in flight.
            worker2_holder[0].poll_once()
            return 204, {}

        def worker2_post(url, body_bytes, _headers, _timeout):
            delivered.append(("w2", json.loads(body_bytes.decode("utf-8"))["embeds"][0]["title"]))
            return 204, {}

        worker1 = WebhookBridgeWorker(
            self.cstrike,
            webhook_url="https://discord.com/api/webhooks/12345/secretTokenABC",
            post_fn=worker1_post,
        )
        worker2 = WebhookBridgeWorker(
            self.cstrike,
            webhook_url="https://discord.com/api/webhooks/12345/secretTokenABC",
            post_fn=worker2_post,
        )
        worker2_holder.append(worker2)

        self._enqueue("0001_0001_map_start.json", {"eventType": "map_start", "title": "Single Delivery"})
        self.assertEqual(worker1.poll_once(), 1)
        self.assertEqual(delivered, [("w1", "Single Delivery")])
        self.assertEqual(os.listdir(self.outbox_dir), [])


if __name__ == "__main__":
    unittest.main()

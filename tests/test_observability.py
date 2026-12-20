#!/usr/bin/env python3
"""Unit tests for Phase 4 observability: /metrics, /readyz, dead-letter warnings, and bot heartbeat."""

import http.client
import json
import os
from pathlib import Path
import stat
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from unittest import mock

REPO_ROOT = Path(__file__).resolve().parents[1]
SCRIPTS_DIR = REPO_ROOT / "scripts"
FASTDL_DIR = SCRIPTS_DIR / "fastdl"
BOT_DIR = SCRIPTS_DIR / "discord_bot"
for _p in (str(SCRIPTS_DIR), str(FASTDL_DIR), str(BOT_DIR)):
    if _p not in sys.path:
        sys.path.insert(0, _p)

import fastdl_http  # noqa: E402
import fastdl_webhooks  # noqa: E402
from config import BotConfig  # noqa: E402
from state import BotState  # noqa: E402
from workers import OutboxWorker, write_heartbeat_file  # noqa: E402


class _NullLogger:
    def __init__(self):
        self.warnings = []

    def warning(self, msg, *args):
        self.warnings.append(msg % args if args else str(msg))

    def info(self, msg, *args):
        pass


class _DummyApi:
    def create_message(self, _channel_id, _body):
        return {"id": "1"}


def _start_server(cstrike_dir: str, max_age: float = 120.0):
    server = fastdl_http.FastDLServer(("127.0.0.1", 0), fastdl_http.FastDLRequestHandler, cstrike_dir=cstrike_dir)
    server.readyz_max_snapshot_age = max_age
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    return server, thread


def _get(port: int, path: str, headers=None):
    conn = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
    try:
        conn.request("GET", path, headers=headers or {})
        resp = conn.getresponse()
        body = resp.read().decode("utf-8", errors="replace")
        return resp.status, dict(resp.getheaders()), body
    finally:
        conn.close()


class FastDLObservabilityTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.cstrike = os.path.join(self.tmp.name, "cstrike")
        self.data_dir = os.path.join(self.cstrike, "addons", "reze", "data")
        self.bridge_dir = os.path.join(self.data_dir, "webhook_bridge")
        self.outbox_dir = os.path.join(self.bridge_dir, "outbox")
        self.dl_dir = os.path.join(self.bridge_dir, "dead_letter")
        os.makedirs(self.outbox_dir, exist_ok=True)
        os.makedirs(self.dl_dir, exist_ok=True)
        self.snap_path = os.path.join(self.data_dir, "discord_server_state.json")
        self.server, self.thread = _start_server(self.cstrike, max_age=120.0)
        self.port = self.server.server_address[1]
        self.addCleanup(self._stop_server)

    def _stop_server(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(timeout=2)

    def _write_snapshot(self, payload):
        with open(self.snap_path, "w", encoding="utf-8") as fh:
            json.dump(payload, fh)

    def test_healthz_unchanged(self):
        status, headers, body = _get(self.port, "/healthz")
        self.assertEqual(status, 200)
        self.assertEqual(body, "ok\n")
        self.assertIn("text/plain", headers.get("Content-Type", ""))
        self.assertEqual(headers.get("X-ReZE-Service"), "fastdl")

    def test_readyz_absent_fresh_stale_and_invalid(self):
        status, _h, body = _get(self.port, "/readyz")
        self.assertEqual(status, 503)
        data = json.loads(body)
        self.assertFalse(data["ok"])
        self.assertFalse(data["ready"])
        self.assertEqual(data["reason"], "snapshot_absent")
        self.assertFalse(data["snapshotPresent"])
        self.assertEqual(data["maxSnapshotAgeSeconds"], 120.0)

        with mock.patch.dict(os.environ, {"FASTDL_REQUIRE_SNAPSHOT": "0"}, clear=False):
            status, _h, body = _get(self.port, "/readyz")
            self.assertEqual(status, 200)
            data = json.loads(body)
            self.assertTrue(data["ok"])
            self.assertTrue(data["ready"])
            self.assertFalse(data["snapshotPresent"])

        self._write_snapshot({"updatedAt": time.time() - 5, "totalPlayers": 4, "maxPlayers": 32})
        status, _h, body = _get(self.port, "/readyz")
        self.assertEqual(status, 200)
        data = json.loads(body)
        self.assertTrue(data["ready"])
        self.assertTrue(data["snapshotPresent"])

        self._write_snapshot({"updatedAt": time.time() - 240, "totalPlayers": 4, "maxPlayers": 32})
        status, _h, body = _get(self.port, "/readyz")
        self.assertEqual(status, 503)
        data = json.loads(body)
        self.assertFalse(data["ready"])
        self.assertEqual(data["reason"], "snapshot_stale")

        with open(self.snap_path, "w", encoding="utf-8") as fh:
            fh.write("{corrupt json")
        status, _h, body = _get(self.port, "/readyz")
        self.assertEqual(status, 503)
        self.assertEqual(json.loads(body)["reason"], "snapshot_invalid")

        os.unlink(self.snap_path)
        target = os.path.join(self.tmp.name, "target.json")
        with open(target, "w", encoding="utf-8") as fh:
            json.dump({"updatedAt": time.time()}, fh)
        os.symlink(target, self.snap_path)
        status, _h, body = _get(self.port, "/readyz")
        self.assertEqual(status, 503)
        self.assertEqual(json.loads(body)["reason"], "snapshot_invalid")

    def test_metrics_loopback_format_and_no_secret_leak(self):
        self._write_snapshot({
            "updatedAt": time.time() - 12,
            "totalPlayers": 7,
            "maxPlayers": 32,
            "rcon_password": "SUPER_SECRET_RCON_VALUE",
            "players": [{"name": "SecretNick", "authId": "STEAM_0:1:99999"}],
        })
        with open(os.path.join(self.bridge_dir, "webhook.secret.json"), "w", encoding="utf-8") as fh:
            json.dump({"webhook_url": "https://discord.com/api/webhooks/123456/SECRET_TOKEN"}, fh)
        with open(os.path.join(self.dl_dir, "failed_1.json"), "w", encoding="utf-8") as fh:
            fh.write("{}")
        with open(os.path.join(self.dl_dir, "failed_2.json"), "w", encoding="utf-8") as fh:
            fh.write("{}")
        with open(os.path.join(self.dl_dir, ".hidden"), "w", encoding="utf-8") as fh:
            fh.write("{}")
        with open(os.path.join(self.outbox_dir, "evt_1.json"), "w", encoding="utf-8") as fh:
            fh.write("{}")

        status, headers, body = _get(self.port, "/metrics")
        self.assertEqual(status, 200)
        self.assertEqual(headers.get("Content-Type"), "text/plain; version=0.0.4; charset=utf-8")
        self.assertIn("reze_fastdl_up 1", body)
        self.assertIn("reze_discord_dead_letter_count 2", body)
        self.assertIn("reze_discord_outbox_pending 1", body)
        self.assertIn("reze_hlds_snapshot_age_seconds ", body)
        self.assertIn("reze_hlds_players 7", body)
        self.assertIn("reze_hlds_max_players 32", body)
        for forbidden in ("SUPER_SECRET_RCON_VALUE", "SECRET_TOKEN", "STEAM_0:1:99999", "SecretNick"):
            self.assertNotIn(forbidden, body)

    def test_metrics_rejects_non_loopback_and_forwarded_requests(self):
        status, _h, _b = _get(self.port, "/metrics", headers={"X-Forwarded-For": "203.0.113.9"})
        self.assertEqual(status, 403)

        # Direct unit check simulating non-loopback peer IP in client_address.
        handler = fastdl_http.FastDLRequestHandler.__new__(fastdl_http.FastDLRequestHandler)
        handler.client_address = ("203.0.113.10", 54321)
        handler.headers = {}
        sent = []
        handler._send_empty = lambda code, body=b"", *a, **kw: sent.append(code)
        handler._handle_metrics()
        self.assertEqual(sent, [403])

    def test_metrics_survives_corrupt_snapshot(self):
        with open(self.snap_path, "w", encoding="utf-8") as fh:
            fh.write("{not-json")
        status, _h, body = _get(self.port, "/metrics")
        self.assertEqual(status, 200)
        self.assertIn("reze_fastdl_up 1", body)
        self.assertNotIn("\nreze_hlds_players ", body)


class DeadLetterAndHeartbeatTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.cstrike = os.path.join(self.tmp.name, "cstrike")
        self.bot_dir = os.path.join(self.cstrike, "addons", "reze", "data", "discord_bot")
        self.bridge_dir = os.path.join(self.cstrike, "addons", "reze", "data", "webhook_bridge")
        self.outbox_dir = os.path.join(self.bridge_dir, "outbox")
        self.dl_dir = os.path.join(self.bridge_dir, "dead_letter")
        os.makedirs(self.bot_dir, exist_ok=True)
        os.makedirs(self.outbox_dir, exist_ok=True)
        os.makedirs(self.dl_dir, exist_ok=True)

    def test_fastdl_webhook_dead_letter_warning_is_throttled(self):
        worker = fastdl_webhooks.WebhookBridgeWorker(
            self.cstrike, webhook_url="", dead_letter_warn_interval=300.0
        )
        logs = []
        with mock.patch.object(fastdl_webhooks, "_emit_log", side_effect=lambda lvl, msg: logs.append((lvl, msg))):
            self.assertEqual(worker._check_dead_letter_growth(now=100.0), 0)
            self.assertEqual(logs, [])
            with open(os.path.join(self.dl_dir, "a.json"), "w", encoding="utf-8") as fh:
                fh.write("{}")
            self.assertEqual(worker._check_dead_letter_growth(now=110.0), 1)
            self.assertEqual(len(logs), 1)
            self.assertIn("0 -> 1", logs[0][1])

            with open(os.path.join(self.dl_dir, "b.json"), "w", encoding="utf-8") as fh:
                fh.write("{}")
            self.assertEqual(worker._check_dead_letter_growth(now=200.0), 2)
            self.assertEqual(len(logs), 1, "growth within throttle window must not repeat warning")

            with open(os.path.join(self.dl_dir, "c.json"), "w", encoding="utf-8") as fh:
                fh.write("{}")
            self.assertEqual(worker._check_dead_letter_growth(now=420.0), 3)
            self.assertEqual(len(logs), 2)
            self.assertIn("2 -> 3", logs[1][1])

    def test_bot_outbox_dead_letter_warning_and_heartbeat_file(self):
        cfg = BotConfig(
            cstrike_dir=self.cstrike,
            bot_dir=self.bot_dir,
            inbox_dir=os.path.join(self.tmp.name, "inbox"),
            pending_path=os.path.join(self.tmp.name, "pending.json"),
            bot_token="fake-token",
            guild_id="123456789012345678",
            outbox_dir=self.outbox_dir,
        )
        state = BotState(os.path.join(self.bot_dir, "state.json"), guild_id=cfg.guild_id)
        logger = _NullLogger()
        hb_counts = []
        worker = OutboxWorker(
            cfg, state, _DummyApi(), logger=logger,
            heartbeat_callback=lambda count: hb_counts.append(count),
            dead_letter_warn_interval=300.0,
        )
        worker.poll_once(now=100.0)
        self.assertEqual(logger.warnings, [])
        self.assertEqual(hb_counts, [0])

        with open(os.path.join(self.dl_dir, "d1.json"), "w", encoding="utf-8") as fh:
            fh.write("{}")
        worker.poll_once(now=110.0)
        self.assertEqual(len(logger.warnings), 1)
        self.assertEqual(hb_counts, [0, 1])

        with open(os.path.join(self.dl_dir, "d2.json"), "w", encoding="utf-8") as fh:
            fh.write("{}")
        worker.poll_once(now=150.0)
        self.assertEqual(len(logger.warnings), 1)
        self.assertEqual(hb_counts, [0, 1, 2])

        worker.poll_once(now=420.0)
        with open(os.path.join(self.dl_dir, "d3.json"), "w", encoding="utf-8") as fh:
            fh.write("{}")
        worker.poll_once(now=421.0)
        self.assertEqual(len(logger.warnings), 2)

        hb_path = os.path.join(self.bot_dir, "heartbeat.json")
        self.assertTrue(write_heartbeat_file(hb_path, gateway_connected=True, dead_letter_count=3, now=1234.5))
        self.assertEqual(stat.S_IMODE(os.stat(hb_path).st_mode), 0o600)
        with open(hb_path, "r", encoding="utf-8") as fh:
            hb = json.load(fh)
        self.assertEqual(hb, {"updatedAt": 1234.5, "gatewayConnected": True, "deadLetterCount": 3})

    def test_discord_bot_sh_status_heartbeat_and_dead_letter(self):
        script = str(SCRIPTS_DIR / "discord-bot.sh")
        hb_path = os.path.join(self.bot_dir, "heartbeat.json")
        env = dict(os.environ)
        env.update({
            "CSTRIKE_DIR": self.cstrike,
            "DISCORD_BOT_RUNTIME_DIR": self.bot_dir,
            "DISCORD_BOT_DEAD_LETTER_DIR": self.dl_dir,
            "DISCORD_BOT_HEARTBEAT_FILE": hb_path,
            "DISCORD_BOT_HEARTBEAT_MAX_AGE": "120",
        })

        # Stopped with missing heartbeat
        res = subprocess.run(["bash", script, "status"], env=env, capture_output=True, text=True)
        self.assertEqual(res.returncode, 1)
        self.assertIn("STOPPED", res.stdout)
        self.assertIn("heartbeat=missing (WARN)", res.stdout)
        self.assertIn("dead_letter=0", res.stdout)

        # Fresh heartbeat + no dead letters
        write_heartbeat_file(hb_path, gateway_connected=True, dead_letter_count=0, now=time.time() - 5)
        res = subprocess.run(["bash", script, "status"], env=env, capture_output=True, text=True)
        self.assertIn("heartbeat=ok (", res.stdout)
        self.assertIn("gateway=connected", res.stdout)
        self.assertNotIn("WARN", res.stdout)

        # Stale heartbeat + dead letters present
        write_heartbeat_file(hb_path, gateway_connected=False, dead_letter_count=2, now=time.time() - 300)
        with open(os.path.join(self.dl_dir, "x1.json"), "w", encoding="utf-8") as fh:
            fh.write("{}")
        with open(os.path.join(self.dl_dir, "x2.json"), "w", encoding="utf-8") as fh:
            fh.write("{}")
        res = subprocess.run(["bash", script, "status"], env=env, capture_output=True, text=True)
        self.assertIn("heartbeat=STALE", res.stdout)
        self.assertIn("WARN", res.stdout)
        self.assertIn("dead_letter=2 (WARN)", res.stdout)

        # Corrupt heartbeat
        with open(hb_path, "w", encoding="utf-8") as fh:
            fh.write("{bad")
        res = subprocess.run(["bash", script, "status"], env=env, capture_output=True, text=True)
        self.assertIn("heartbeat=invalid (WARN)", res.stdout)


class FastDLProcessRotationTests(unittest.TestCase):
    def test_stdio_fds_follow_rollover_and_sighup(self):
        with tempfile.TemporaryDirectory() as tmp:
            log_path = os.path.join(tmp, "daemon.log")
            code = f"""
import logging
import os
import signal
import stat
import sys

sys.path.insert(0, {str(FASTDL_DIR)!r})
import fastdl_process

log_path = {log_path!r}
fastdl_process._STDIO_LOG_PATH = os.path.abspath(log_path)
fastdl_process._install_sighup_handler()
fd = os.open(log_path, fastdl_process._LOG_OPEN_FLAGS, 0o600)
os.dup2(fd, 1)
os.dup2(fd, 2)
os.close(fd)

logger = logging.getLogger("rot-test")
logger.setLevel(logging.INFO)
handler = fastdl_process._SecureRotatingFileHandler(log_path, maxBytes=1024, backupCount=2)
logger.addHandler(handler)

os.write(1, b"stdout-before\\n")
os.write(2, b"stderr-before\\n")
ino_before = os.fstat(1).st_ino
assert ino_before == os.fstat(2).st_ino == os.stat(log_path).st_ino

handler.doRollover()
ino_after = os.stat(log_path).st_ino
assert ino_after != ino_before
assert os.fstat(1).st_ino == ino_after
assert os.fstat(2).st_ino == ino_after
assert stat.S_IMODE(os.stat(log_path).st_mode) == 0o600
os.write(1, b"stdout-after\\n")
os.write(2, b"stderr-after\\n")

# Simulate external logrotate rename + SIGHUP.
os.rename(log_path, log_path + ".ext")
os.kill(os.getpid(), signal.SIGHUP)
ino_hup = os.stat(log_path).st_ino
assert ino_hup != ino_after
assert os.fstat(1).st_ino == ino_hup
assert os.fstat(2).st_ino == ino_hup
assert stat.S_IMODE(os.stat(log_path).st_mode) == 0o600
os.write(1, b"stdout-hup\\n")
logger.info("handler-hup")
handler.flush()
assert os.fstat(handler.stream.fileno()).st_ino == ino_hup
"""
            res = subprocess.run([sys.executable, "-B", "-c", code], capture_output=True, text=True)
            self.assertEqual(res.returncode, 0, msg=res.stderr)

            with open(log_path + ".1", "r", encoding="utf-8") as fh:
                rotated = fh.read()
            self.assertIn("stdout-before", rotated)
            self.assertIn("stderr-before", rotated)
            self.assertNotIn("stdout-after", rotated)

            with open(log_path + ".ext", "r", encoding="utf-8") as fh:
                ext_rotated = fh.read()
            self.assertIn("stdout-after", ext_rotated)
            self.assertIn("stderr-after", ext_rotated)
            self.assertNotIn("stdout-hup", ext_rotated)

            with open(log_path, "r", encoding="utf-8") as fh:
                current = fh.read()
            self.assertIn("stdout-hup", current)
            self.assertIn("handler-hup", current)


if __name__ == "__main__":
    unittest.main()

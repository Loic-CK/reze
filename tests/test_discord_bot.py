"""Unit tests for the zero-dependency Discord companion bot package."""

import base64
import hashlib
import http.server
import json
import os
import socket
import struct
import sys
import tempfile
import threading
import unittest

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(REPO_ROOT, "scripts", "discord_bot"))
sys.path.insert(0, os.path.join(REPO_ROOT, "scripts", "fastdl"))

from bot import DiscordBotRunner, INTENT_GUILDS, INTENT_GUILD_MEMBERS  # noqa: E402
from bridge import DiscordLinkBridge  # noqa: E402
from commands import (  # noqa: E402
    CUSTOM_ID_MODAL_SUBMIT,
    CUSTOM_ID_OPEN_MODAL,
    InteractionRouter,
)
from config import (  # noqa: E402
    BotConfig,
    ConfigError,
    load_bot_config,
    redact_bot_token,
    validate_api_base,
    validate_gateway_url,
)
from discord_api import DiscordApiError, DiscordRestClient  # noqa: E402
from ws_client import StdlibWebSocket, WebSocketClosed, WebSocketError  # noqa: E402

_WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"


def _ws_server_send(conn, opcode: int, payload: bytes, fin: bool = True) -> None:
    b1 = (0x80 if fin else 0x00) | (opcode & 0x0F)
    length = len(payload)
    if length < 126:
        hdr = bytes([b1, length])
    elif length < 65536:
        hdr = bytes([b1, 126]) + struct.pack("!H", length)
    else:
        hdr = bytes([b1, 127]) + struct.pack("!Q", length)
    conn.sendall(hdr + payload)


def _ws_server_recv(conn) -> tuple[int, bytes]:
    def _exact(n: int) -> bytes:
        buf = bytearray()
        while len(buf) < n:
            chunk = conn.recv(n - len(buf))
            if not chunk:
                raise EOFError("client closed")
            buf.extend(chunk)
        return bytes(buf)

    b1, b2 = _exact(2)
    opcode = b1 & 0x0F
    masked = bool(b2 & 0x80)
    length = b2 & 0x7F
    if length == 126:
        (length,) = struct.unpack("!H", _exact(2))
    elif length == 127:
        (length,) = struct.unpack("!Q", _exact(8))
    mask = _exact(4) if masked else b""
    data = _exact(length) if length else b""
    if masked:
        data = bytes(data[i] ^ mask[i & 3] for i in range(length))
    return opcode, data


def _ws_server_handshake(conn, extra_initial_bytes: bytes = b"") -> None:
    raw = bytearray()
    while b"\r\n\r\n" not in raw:
        chunk = conn.recv(4096)
        if not chunk:
            raise EOFError("handshake EOF")
        raw.extend(chunk)
    headers = {}
    for line in raw.decode("latin-1").split("\r\n")[1:]:
        if ":" in line:
            k, v = line.split(":", 1)
            headers[k.strip().lower()] = v.strip()
    key = headers["sec-websocket-key"]
    accept = base64.b64encode(hashlib.sha1((key + _WS_GUID).encode("ascii")).digest()).decode("ascii")
    resp = (
        "HTTP/1.1 101 Switching Protocols\r\n"
        "Upgrade: websocket\r\n"
        "Connection: Upgrade\r\n"
        f"Sec-WebSocket-Accept: {accept}\r\n\r\n"
    ).encode("ascii")
    conn.sendall(resp + extra_initial_bytes)


class FakeApi:
    def __init__(self, role_error=None):
        self.role_error = role_error
        self.added_roles = []
        self.removed_roles = []
        self.responses = []
        self.synced = []

    def add_member_role(self, guild_id, user_id, role_id):
        if self.role_error:
            raise self.role_error
        self.added_roles.append((guild_id, user_id, role_id))
        return True

    def remove_member_role(self, guild_id, user_id, role_id):
        if self.role_error:
            raise self.role_error
        self.removed_roles.append((guild_id, user_id, role_id))
        return True

    def respond_interaction(self, iid, token, payload):
        self.responses.append((iid, token, payload))

    def sync_guild_commands(self, app_id, guild_id, commands):
        self.synced.append((app_id, guild_id, commands))
        return commands


class ConfigTests(unittest.TestCase):
    def test_load_secret_env_override_and_redaction(self):
        with tempfile.TemporaryDirectory() as tmp:
            cstrike = os.path.join(tmp, "cstrike")
            bot_dir = os.path.join(cstrike, "addons", "reze", "data", "discord_bot")
            os.makedirs(bot_dir, exist_ok=True)
            secret_file = os.path.join(bot_dir, "bot.secret.json")
            with open(secret_file, "w", encoding="utf-8") as fh:
                json.dump(
                    {
                        "bot_token": "tok_secret_value",
                        "guild_id": "111222333444555666",
                        "verified_role_id": "999888777666555444",
                        "auto_unlink_on_leave": False,
                    },
                    fh,
                )

            cfg = load_bot_config(
                cstrike_dir=cstrike,
                env={
                    "REZE_DISCORD_BOT_TOKEN": "Bot override_tok_123",
                    "REZE_DISCORD_AUTO_UNLINK_ON_LEAVE": "true",
                },
            )
            self.assertEqual(cfg.bot_token, "override_tok_123")
            self.assertEqual(cfg.guild_id, "111222333444555666")
            self.assertEqual(cfg.verified_role_id, "999888777666555444")
            self.assertTrue(cfg.auto_unlink_on_leave)
            self.assertEqual(
                redact_bot_token("Authorization: Bot override_tok_123 failed", "override_tok_123"),
                "Authorization: Bot REDACTED failed",
            )
            self.assertEqual(
                redact_bot_token("POST /interactions/123456/secretIntTok/callback failed"),
                "POST /interactions/123456/REDACTED/callback failed",
            )

    def test_gateway_url_validation(self):
        self.assertTrue(validate_gateway_url("wss://gateway.discord.gg/?v=10&encoding=json"))
        self.assertTrue(validate_gateway_url("wss://us-east1-b.discord.gg/?compress=zlib-stream&v=10"))
        self.assertFalse(validate_gateway_url("wss://evil.example/?v=10"))
        self.assertFalse(validate_gateway_url("ws://gateway.discord.gg/?v=10"))
        self.assertFalse(validate_gateway_url("ws://127.0.0.1:9999/?v=10", allow_localhost=False))
        self.assertTrue(validate_gateway_url("ws://127.0.0.1:9999/?v=10", allow_localhost=True))

    def test_rejects_symlink_and_invalid_guild_or_api_base(self):
        with tempfile.TemporaryDirectory() as tmp:
            cstrike = os.path.join(tmp, "cstrike")
            bot_dir = os.path.join(cstrike, "addons", "reze", "data", "discord_bot")
            os.makedirs(bot_dir, exist_ok=True)
            real_target = os.path.join(tmp, "real.json")
            with open(real_target, "w", encoding="utf-8") as fh:
                json.dump({"bot_token": "abc", "guild_id": "111222333444555666"}, fh)
            os.symlink(real_target, os.path.join(bot_dir, "bot.secret.json"))

            with self.assertRaises(ConfigError):
                load_bot_config(cstrike_dir=cstrike, env={})

        self.assertTrue(validate_api_base("https://discord.com/api/v10"))
        self.assertTrue(validate_api_base("http://127.0.0.1:9999/api/v10"))
        self.assertFalse(validate_api_base("http://discord.com/api/v10"))
        self.assertFalse(validate_api_base("https://evil.example/api/v10"))


class WebSocketClientTests(unittest.TestCase):
    def test_handshake_overread_fragmentation_ping_pong_and_close(self):
        server = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        server.bind(("127.0.0.1", 0))
        server.listen(1)
        port = server.getsockname()[1]
        observed = {}

        def _serve():
            conn, _ = server.accept()
            with conn:
                hello = json.dumps({"op": 10, "d": {"heartbeat_interval": 5000}}).encode("utf-8")
                initial_frame = bytes([0x81, len(hello)]) + hello
                _ws_server_handshake(conn, extra_initial_bytes=initial_frame)
                op, data = _ws_server_recv(conn)
                observed["client_msg"] = (op, data.decode("utf-8"))

                # Ping then fragmented large (>126 bytes) message
                _ws_server_send(conn, 0x9, b"hb")
                pong_op, pong_data = _ws_server_recv(conn)
                observed["pong"] = (pong_op, pong_data)

                big_payload = ("X" * 220).encode("utf-8")
                _ws_server_send(conn, 0x1, big_payload[:100], fin=False)
                _ws_server_send(conn, 0x0, big_payload[100:], fin=True)

                # Close with custom Discord code 4004
                _ws_server_send(conn, 0x8, struct.pack("!H", 4004) + b"Authentication failed")

        t = threading.Thread(target=_serve, daemon=True)
        t.start()
        try:
            ws = StdlibWebSocket(allow_insecure_localhost=True)
            ws.connect(f"ws://127.0.0.1:{port}/?v=10&encoding=json", timeout=3.0)
            first = json.loads(ws.recv_text(timeout=3.0))
            self.assertEqual(first["op"], 10)
            ws.send_json({"op": 2, "d": {"token": "t"}})
            big = ws.recv_text(timeout=3.0)
            self.assertEqual(big, "X" * 220)
            with self.assertRaises(WebSocketClosed) as ctx:
                ws.recv_text(timeout=3.0)
            self.assertEqual(ctx.exception.code, 4004)
            ws.close()
        finally:
            t.join(timeout=2.0)
            server.close()

        self.assertEqual(observed["client_msg"][0], 0x1)
        self.assertEqual(observed["pong"], (0xA, b"hb"))


class BridgeAndRouterTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.cstrike = os.path.join(self.tmp.name, "cstrike")
        os.makedirs(self.cstrike, exist_ok=True)
        self.cfg = BotConfig(
            cstrike_dir=self.cstrike,
            bot_dir=os.path.join(self.cstrike, "addons", "reze", "data", "discord_bot"),
            inbox_dir=os.path.join(self.cstrike, "addons", "reze", "data", "discord_links_inbox"),
            pending_path=os.path.join(self.cstrike, "addons", "reze", "data", "discord_links_pending.json"),
            bot_token="secret_tok",
            guild_id="111222333444555666",
            verified_role_id="777666555444333222",
            auto_unlink_on_leave=True,
        )
        self.bridge = DiscordLinkBridge(self.cstrike, timeout_sec=0.8, poll_interval_sec=0.01)

    def tearDown(self):
        self.tmp.cleanup()

    def _spawn_responder(self, fn):
        stop = threading.Event()

        def _loop():
            inbox = self.bridge.inbox_dir
            while not stop.is_set():
                if os.path.isdir(inbox):
                    for name in sorted(os.listdir(inbox)):
                        if not (name.startswith("req_") and name.endswith(".json")):
                            continue
                        req_id = name[4:-5]
                        req_path = os.path.join(inbox, name)
                        try:
                            with open(req_path, "r", encoding="utf-8") as fh:
                                req = json.load(fh)
                            os.unlink(req_path)
                        except (OSError, ValueError):
                            continue
                        res = fn(req)
                        if req.get("noReply") is not True and res is not None:
                            with open(os.path.join(inbox, f"res_{req_id}.json"), "w", encoding="utf-8") as fh:
                                json.dump(res, fh)
                stop.wait(0.01)

        t = threading.Thread(target=_loop, daemon=True)
        t.start()
        return stop, t

    def test_bridge_roundtrip_and_timeout_cleanup(self):
        # Timeout when HLDS isn't polling removes stale req_*.json and reports server_offline
        fast_bridge = DiscordLinkBridge(self.cstrike, timeout_sec=0.12, poll_interval_sec=0.01)
        res = fast_bridge.confirm_link("abcd1234", "999888777666555444")
        self.assertEqual(res, {"ok": False, "reason": "server_offline"})
        leftover = [f for f in os.listdir(fast_bridge.inbox_dir) if f.startswith("req_")]
        self.assertEqual(leftover, [])

        # Fire-and-forget noReply writes req_ with noReply=True
        queued = fast_bridge.unlink_discord("999888777666555444", wait_response=False)
        self.assertTrue(queued["ok"])
        req_files = [f for f in os.listdir(fast_bridge.inbox_dir) if f.startswith("req_")]
        self.assertEqual(len(req_files), 1)

        # Inbox cap enforces queue_full without writing past max_pending_requests
        capped_bridge = DiscordLinkBridge(
            self.cstrike, timeout_sec=0.1, poll_interval_sec=0.01, max_pending_requests=1
        )
        capped = capped_bridge.confirm_link("abcd1234", "999888777666555444")
        self.assertEqual(capped, {"ok": False, "reason": "queue_full"})

    def test_bridge_fsyncs_request_before_atomic_replace(self):
        from unittest import mock

        events = []
        real_fsync = os.fsync
        real_replace = os.replace

        def _track_fsync(fd):
            events.append("fsync")
            return real_fsync(fd)

        def _track_replace(src, dst):
            events.append("replace")
            return real_replace(src, dst)

        with mock.patch("os.fsync", side_effect=_track_fsync), mock.patch("os.replace", side_effect=_track_replace):
            res = self.bridge.unlink_discord("999888777666555444", wait_response=False)
        self.assertTrue(res["ok"])
        self.assertIn("fsync", events)
        self.assertIn("replace", events)
        self.assertLess(events.index("fsync"), events.index("replace"))

    def test_bridge_bad_response_partial_race_symlink_and_oversized(self):
        fast = DiscordLinkBridge(self.cstrike, timeout_sec=0.25, poll_interval_sec=0.01, max_response_bytes=1024)

        def _write_mode_responder(mode):
            stop = threading.Event()
            seen = {"n": 0}

            def _loop():
                inbox = fast.inbox_dir
                while not stop.is_set():
                    if os.path.isdir(inbox):
                        for name in sorted(os.listdir(inbox)):
                            if not (name.startswith("req_") and name.endswith(".json")):
                                continue
                            rid = name[4:-5]
                            res_path = os.path.join(inbox, f"res_{rid}.json")
                            if mode == "corrupt":
                                os.unlink(os.path.join(inbox, name))
                                with open(res_path, "w", encoding="utf-8") as fh:
                                    fh.write("{truncated")
                            elif mode == "partial_then_ok":
                                seen["n"] += 1
                                if seen["n"] == 1:
                                    with open(res_path, "w", encoding="utf-8") as fh:
                                        fh.write("{partial")
                                elif seen["n"] == 2:
                                    os.unlink(os.path.join(inbox, name))
                                    with open(res_path, "w", encoding="utf-8") as fh:
                                        json.dump({"ok": True, "recovered": True}, fh)
                            elif mode == "symlink":
                                os.unlink(os.path.join(inbox, name))
                                tgt = os.path.join(self.tmp.name, "secret_target.json")
                                with open(tgt, "w", encoding="utf-8") as fh:
                                    json.dump({"ok": True}, fh)
                                os.symlink(tgt, res_path)
                            elif mode == "oversized":
                                os.unlink(os.path.join(inbox, name))
                                with open(res_path, "w", encoding="utf-8") as fh:
                                    fh.write(json.dumps({"ok": True, "pad": "x" * 2048}))
                    stop.wait(0.008)

            t = threading.Thread(target=_loop, daemon=True)
            t.start()
            return stop, t

        # Persistent corrupt JSON returns bad_response and cleans up file
        stop, t = _write_mode_responder("corrupt")
        try:
            self.assertEqual(fast.confirm_link("AAAA1111", "123"), {"ok": False, "reason": "bad_response"})
            self.assertEqual([f for f in os.listdir(fast.inbox_dir) if f.startswith("res_")], [])
        finally:
            stop.set()
            t.join(timeout=1.0)

        # Transient partial read recovers cleanly
        stop, t = _write_mode_responder("partial_then_ok")
        try:
            self.assertEqual(fast.confirm_link("AAAA1111", "123"), {"ok": True, "recovered": True})
        finally:
            stop.set()
            t.join(timeout=1.0)

        # Symlink response rejected and symlink unlinked without deleting target
        stop, t = _write_mode_responder("symlink")
        try:
            self.assertEqual(fast.confirm_link("AAAA1111", "123"), {"ok": False, "reason": "bad_response"})
            self.assertTrue(os.path.isfile(os.path.join(self.tmp.name, "secret_target.json")))
            self.assertEqual([f for f in os.listdir(fast.inbox_dir) if f.startswith("res_")], [])
        finally:
            stop.set()
            t.join(timeout=1.0)

        # Oversized response rejected and cleaned up
        stop, t = _write_mode_responder("oversized")
        try:
            self.assertEqual(fast.confirm_link("AAAA1111", "123"), {"ok": False, "reason": "bad_response"})
            self.assertEqual([f for f in os.listdir(fast.inbox_dir) if f.startswith("res_")], [])
        finally:
            stop.set()
            t.join(timeout=1.0)

    def test_bridge_stale_response_sweep_and_queue_accounting(self):
        import time

        capped = DiscordLinkBridge(
            self.cstrike, timeout_sec=0.1, poll_interval_sec=0.01,
            max_pending_requests=1, stale_response_ttl_sec=60.0,
        )
        capped._ensure_inbox_dir()
        orphan = os.path.join(capped.inbox_dir, "res_orphan1.json")
        with open(orphan, "w", encoding="utf-8") as fh:
            json.dump({"ok": True}, fh)
        # Fresh orphan response counts toward max_pending_requests
        self.assertEqual(capped.confirm_link("AAAA1111", "123"), {"ok": False, "reason": "queue_full"})
        self.assertTrue(os.path.isfile(orphan))
        # Stale orphan response is swept and frees queue capacity
        old_ts = time.time() - 120.0
        os.utime(orphan, (old_ts, old_ts))
        queued = capped.unlink_discord("123", wait_response=False)
        self.assertTrue(queued["ok"])
        self.assertFalse(os.path.exists(orphan))

    def test_router_slash_commands_modal_permissions_and_leave(self):
        def _responder(req):
            if req["action"] == "confirm":
                if req["code"] == "GOOD1234":
                    return {"ok": True, "profileId": "p1", "playerName": "PlayerOne", "freeVipFlags": "t"}
                if req["code"] == "DUPE1234":
                    return {"ok": False, "reason": "discord_already_linked"}
                return {"ok": False, "reason": "invalid_or_expired_code"}
            if req["action"] == "status":
                return {"ok": True, "linked": True, "profileId": "p1", "playerName": "PlayerOne", "freeVipFlags": "t"}
            if req["action"] == "unlink":
                return {"ok": True, "profileId": "p1"}
            return {"ok": False, "reason": "unknown_action"}

        stop, t = self._spawn_responder(_responder)
        try:
            api = FakeApi()
            router = InteractionRouter(self.cfg, self.bridge, api, rate_limit_max_calls=20)
            base = {"guild_id": self.cfg.guild_id, "member": {"user": {"id": "888777666555444333"}}}

            # /link success + role add
            out = router.handle_interaction({
                **base,
                "type": 2,
                "data": {"name": "link", "options": [{"name": "code", "value": "good1234"}]},
            })
            self.assertIn("PlayerOne", out["data"]["content"])
            self.assertEqual(out["data"]["flags"], 64)
            self.assertEqual(api.added_roles, [(self.cfg.guild_id, "888777666555444333", self.cfg.verified_role_id)])

            # Non-fatal role error still succeeds link
            err_router = InteractionRouter(self.cfg, self.bridge, FakeApi(role_error=DiscordApiError(403, "Missing Permissions")))
            out_err_role = err_router.handle_interaction({
                **base,
                "type": 2,
                "data": {"name": "link", "options": [{"name": "code", "value": "GOOD1234"}]},
            })
            self.assertIn("PlayerOne", out_err_role["data"]["content"])
            self.assertIn("verified role sync failed", out_err_role["data"]["content"])

            # /link error mappings
            out_dup = router.handle_interaction({
                **base,
                "type": 2,
                "data": {"name": "link", "options": [{"name": "code", "value": "DUPE1234"}]},
            })
            self.assertIn("already linked", out_dup["data"]["content"])

            # Button opens Type 9 modal
            modal = router.handle_interaction({**base, "type": 3, "data": {"custom_id": CUSTOM_ID_OPEN_MODAL}})
            self.assertEqual(modal["type"], 9)
            self.assertEqual(modal["data"]["custom_id"], CUSTOM_ID_MODAL_SUBMIT)

            # Modal submit links account
            submitted = router.handle_interaction({
                **base,
                "type": 5,
                "data": {
                    "custom_id": CUSTOM_ID_MODAL_SUBMIT,
                    "components": [{"type": 1, "components": [{"custom_id": "code", "value": "GOOD1234"}]}],
                },
            })
            self.assertIn("Free-VIP (`t`)", submitted["data"]["content"])

            # /linkstatus & /unlink
            status_out = router.handle_interaction({**base, "type": 2, "data": {"name": "linkstatus"}})
            self.assertIn("Active Free-VIP flags: `t`", status_out["data"]["content"])
            unlink_out = router.handle_interaction({**base, "type": 2, "data": {"name": "unlink"}})
            self.assertIn("unlinked", unlink_out["data"]["content"])
            self.assertEqual(api.removed_roles, [(self.cfg.guild_id, "888777666555444333", self.cfg.verified_role_id)])

            # /verify-panel permission enforcement + wrong guild rejection
            denied = router.handle_interaction({
                "guild_id": self.cfg.guild_id,
                "member": {"permissions": "0", "user": {"id": "888777666555444333"}},
                "type": 2,
                "data": {"name": "verify-panel"},
            })
            self.assertIn("Manage Server", denied["data"]["content"])
            panel = router.handle_interaction({
                "guild_id": self.cfg.guild_id,
                "member": {"permissions": "32", "user": {"id": "888777666555444333"}},
                "type": 2,
                "data": {"name": "verify-panel"},
            })
            self.assertEqual(panel["data"]["components"][0]["components"][0]["custom_id"], CUSTOM_ID_OPEN_MODAL)
            wrong = router.handle_interaction({"guild_id": "999", "member": {"user": {"id": "888777666555444333"}}, "type": 2, "data": {"name": "linkstatus"}})
            self.assertIn("configured Discord server", wrong["data"]["content"])

            # Member leave queues noReply unlink
            stop.set()
            t.join(timeout=1.0)
            router.handle_member_remove({"guild_id": self.cfg.guild_id, "user": {"id": "888777666555444333"}})
            req_files = [f for f in os.listdir(self.bridge.inbox_dir) if f.startswith("req_")]
            self.assertEqual(len(req_files), 1)
            with open(os.path.join(self.bridge.inbox_dir, req_files[0]), "r", encoding="utf-8") as fh:
                leave_req = json.load(fh)
            self.assertEqual(leave_req["action"], "unlink")
            self.assertTrue(leave_req["noReply"])
        finally:
            stop.set()
            t.join(timeout=1.0)


class RunnerEndToEndTests(unittest.TestCase):
    def test_gateway_ready_interaction_4014_fallback_and_4004_stop(self):
        with tempfile.TemporaryDirectory() as tmp:
            cstrike = os.path.join(tmp, "cstrike")
            os.makedirs(cstrike, exist_ok=True)

            ws_srv = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
            ws_srv.bind(("127.0.0.1", 0))
            ws_srv.listen(4)
            ws_port = ws_srv.getsockname()[1]

            rest_calls = []

            class _RestHandler(http.server.BaseHTTPRequestHandler):
                def log_message(self, *_args):
                    pass

                def do_GET(self):
                    if self.path.endswith("/gateway/bot"):
                        self.send_response(200)
                        self.send_header("Content-Type", "application/json")
                        self.end_headers()
                        self.wfile.write(json.dumps({"url": f"ws://127.0.0.1:{ws_port}"}).encode("utf-8"))
                        return
                    self.send_response(404)
                    self.end_headers()

                def do_PUT(self):
                    length = int(self.headers.get("Content-Length") or 0)
                    body = self.rfile.read(length).decode("utf-8") if length else ""
                    rest_calls.append(("PUT", self.path, json.loads(body) if body else None))
                    self.send_response(200)
                    self.send_header("Content-Type", "application/json")
                    self.end_headers()
                    self.wfile.write(b"[]")

                def do_POST(self):
                    length = int(self.headers.get("Content-Length") or 0)
                    body = self.rfile.read(length).decode("utf-8") if length else ""
                    rest_calls.append(("POST", self.path, json.loads(body) if body else None))
                    self.send_response(204)
                    self.end_headers()

            httpd = http.server.ThreadingHTTPServer(("127.0.0.1", 0), _RestHandler)
            api_port = httpd.server_address[1]
            http_thread = threading.Thread(target=httpd.serve_forever, daemon=True)
            http_thread.start()

            cfg = BotConfig(
                cstrike_dir=cstrike,
                bot_dir=os.path.join(cstrike, "addons", "reze", "data", "discord_bot"),
                inbox_dir=os.path.join(cstrike, "addons", "reze", "data", "discord_links_inbox"),
                pending_path=os.path.join(cstrike, "addons", "reze", "data", "discord_links_pending.json"),
                bot_token="bot_secret_e2e",
                guild_id="111222333444555666",
                auto_unlink_on_leave=True,
                api_base=f"http://127.0.0.1:{api_port}/api/v10",
            )
            bridge = DiscordLinkBridge(cstrike, timeout_sec=1.5, poll_interval_sec=0.01)
            api = DiscordRestClient(cfg.bot_token, api_base=cfg.api_base)
            runner = DiscordBotRunner(cfg, api=api, bridge=bridge)
            intents_seen = []

            def _ws_sessions():
                # Session 1: server rejects GUILD_MEMBERS with 4014 -> runner falls back to INTENT_GUILDS
                c1, _ = ws_srv.accept()
                with c1:
                    _ws_server_handshake(c1)
                    _ws_server_send(c1, 0x1, json.dumps({"op": 10, "d": {"heartbeat_interval": 10000}}).encode())
                    _, ident1 = _ws_server_recv(c1)
                    intents_seen.append(json.loads(ident1)["d"]["intents"])
                    _ws_server_send(c1, 0x8, struct.pack("!H", 4014) + b"Disallowed intent(s)")

                # Session 2: READY + INTERACTION_CREATE /link -> then 4004 auth stop
                c2, _ = ws_srv.accept()
                with c2:
                    _ws_server_handshake(c2)
                    _ws_server_send(c2, 0x1, json.dumps({"op": 10, "d": {"heartbeat_interval": 10000}}).encode())
                    _, ident2 = _ws_server_recv(c2)
                    intents_seen.append(json.loads(ident2)["d"]["intents"])
                    _ws_server_send(c2, 0x1, json.dumps({
                        "op": 0, "s": 1, "t": "READY",
                        "d": {
                            "session_id": "sess-1",
                            "resume_gateway_url": f"ws://127.0.0.1:{ws_port}",
                            "application": {"id": "app-1"},
                        },
                    }).encode())
                    _ws_server_send(c2, 0x1, json.dumps({
                        "op": 0, "s": 2, "t": "INTERACTION_CREATE",
                        "d": {
                            "id": "int-1",
                            "token": "int-tok",
                            "type": 2,
                            "guild_id": cfg.guild_id,
                            "member": {"user": {"id": "555444333222111000"}},
                            "data": {"name": "link", "options": [{"name": "code", "value": "ZXCV1234"}]},
                        },
                    }).encode())

                    # Answer the inbox request written by DiscordLinkBridge
                    inbox = bridge.inbox_dir
                    answered = False
                    for _ in range(150):
                        if os.path.isdir(inbox):
                            for name in os.listdir(inbox):
                                if name.startswith("req_") and name.endswith(".json"):
                                    rid = name[4:-5]
                                    os.unlink(os.path.join(inbox, name))
                                    with open(os.path.join(inbox, f"res_{rid}.json"), "w", encoding="utf-8") as fh:
                                        json.dump({"ok": True, "playerName": "RunnerHero", "freeVipFlags": "t"}, fh)
                                    answered = True
                                    break
                        if answered:
                            break
                        threading.Event().wait(0.01)

                    # Give callback HTTP POST a moment before closing with 4004
                    threading.Event().wait(0.1)
                    _ws_server_send(c2, 0x8, struct.pack("!H", 4004) + b"Invalid token")

            ws_thread = threading.Thread(target=_ws_sessions, daemon=True)
            ws_thread.start()
            try:
                rc = runner.run_forever(max_sessions=3)
                self.assertEqual(rc, 1)
            finally:
                ws_thread.join(timeout=3.0)
                ws_srv.close()
                httpd.shutdown()
                httpd.server_close()

            self.assertEqual(intents_seen, [INTENT_GUILDS | INTENT_GUILD_MEMBERS, INTENT_GUILDS])
            put_cmds = [c for c in rest_calls if c[0] == "PUT"]
            post_cb = [c for c in rest_calls if c[0] == "POST"]
            self.assertEqual(len(put_cmds), 1)
            self.assertEqual(len(post_cb), 1)
            self.assertIn("RunnerHero", post_cb[0][2]["data"]["content"])

    def test_gateway_url_query_preserves_params_and_blocks_untrusted_resume(self):
        with tempfile.TemporaryDirectory() as tmp:
            cstrike = os.path.join(tmp, "cstrike")
            os.makedirs(cstrike, exist_ok=True)
            cfg = BotConfig(
                cstrike_dir=cstrike,
                bot_dir=os.path.join(cstrike, "addons", "reze", "data", "discord_bot"),
                inbox_dir=os.path.join(cstrike, "addons", "reze", "data", "discord_links_inbox"),
                pending_path=os.path.join(cstrike, "addons", "reze", "data", "discord_links_pending.json"),
                bot_token="tok",
                guild_id="111222333444555666",
            )
            runner = DiscordBotRunner(cfg)
            runner.session_id = "sess-1"
            runner.resume_gateway_url = "wss://us-east1-b.discord.gg/?shard=1"
            self.assertEqual(
                runner._gateway_url(),
                "wss://us-east1-b.discord.gg/?shard=1&v=10&encoding=json",
            )
            runner.resume_gateway_url = "wss://attacker.example"
            with self.assertRaises(WebSocketError):
                runner._gateway_url()
            self.assertEqual(runner.resume_gateway_url, "")

    def test_router_rate_limit_and_markdown_sanitization(self):
        with tempfile.TemporaryDirectory() as tmp:
            cstrike = os.path.join(tmp, "cstrike")
            os.makedirs(cstrike, exist_ok=True)
            cfg = BotConfig(
                cstrike_dir=cstrike,
                bot_dir=os.path.join(cstrike, "addons", "reze", "data", "discord_bot"),
                inbox_dir=os.path.join(cstrike, "addons", "reze", "data", "discord_links_inbox"),
                pending_path=os.path.join(cstrike, "addons", "reze", "data", "discord_links_pending.json"),
                bot_token="tok",
                guild_id="111222333444555666",
            )

            class _StubBridge:
                def __init__(self):
                    self.calls = 0

                def confirm_link(self, _code, _uid):
                    self.calls += 1
                    return {
                        "ok": True,
                        "profileId": "p1",
                        "playerName": "**[click](https://evil.test)** @everyone",
                        "freeVipFlags": "t",
                    }

            stub = _StubBridge()
            router = InteractionRouter(cfg, stub, FakeApi(), rate_limit_max_calls=2, rate_limit_window_sec=60.0)
            ev = {
                "guild_id": cfg.guild_id,
                "member": {"user": {"id": "888777666555444333"}},
                "type": 2,
                "data": {"name": "link", "options": [{"name": "code", "value": "ABCD1234"}]},
            }
            first = router.handle_interaction(ev)
            self.assertIn("\\*\\*\\[click\\]\\(https://evil.test\\)\\*\\*", first["data"]["content"])
            self.assertNotIn("@everyone", first["data"]["content"])
            second = router.handle_interaction(ev)
            self.assertIn("Linked to CS 1.6 profile", second["data"]["content"])
            third = router.handle_interaction(ev)
            self.assertIn("Too many requests", third["data"]["content"])
            self.assertEqual(stub.calls, 2)


if __name__ == "__main__":
    unittest.main()

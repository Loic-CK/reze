"""Unit tests for Discord Companion Bot v2: state, /setup, workers, triage, community commands."""

import json
import os
import stat
import sys
import tempfile
import time
import unittest

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
TESTS_DIR = os.path.dirname(os.path.abspath(__file__))
if TESTS_DIR not in sys.path:
    sys.path.insert(0, TESTS_DIR)
sys.path.insert(0, os.path.join(REPO_ROOT, "scripts", "discord_bot"))
sys.path.insert(0, os.path.join(REPO_ROOT, "scripts", "fastdl"))

from _helpers import run_node_mjs  # noqa: E402

from commands import InteractionRouter  # noqa: E402
from config import BotConfig, redact_bot_token  # noqa: E402
from discord_api import DiscordApiError  # noqa: E402
from state import BotState, read_server_state  # noqa: E402
from workers import OutboxWorker, StatusSyncWorker  # noqa: E402

GUILD = "111222333444555666"
USER = "888777666555444333"
STAFF_ROLE = "777666555444333222"
POP_ROLE = "999888777666555444"
FEED = "300000000000000001"
REPORTS = "300000000000000002"
MODLOG = "300000000000000003"
HWID = "ab" * 32


def make_config(tmp, **over):
    cstrike = os.path.join(tmp, "cstrike")
    os.makedirs(cstrike, exist_ok=True)
    data = os.path.join(cstrike, "addons", "reze", "data")
    return BotConfig(cstrike_dir=cstrike, bot_dir=os.path.join(data, "discord_bot"),
                     inbox_dir=os.path.join(data, "discord_links_inbox"),
                     pending_path=os.path.join(data, "discord_links_pending.json"),
                     bot_token="tok_secret_v2", guild_id=GUILD, state_path=os.path.join(tmp, "state.json"),
                     server_state_path=os.path.join(tmp, "server_state.json"),
                     outbox_dir=os.path.join(tmp, "outbox"), **over)


def write_json(path, data, ts=None):
    payload = dict(data, **({"updatedAt": ts} if ts is not None else {}))
    with open(path, "w", encoding="utf-8") as fh:
        json.dump(payload, fh)


def write_snapshot(cfg, data, ts):
    write_json(cfg.server_state_path, data, ts=ts)


def slash(name, options=None, perms="8", roles=None, channel_id=""):
    data = {"name": name, "options": options} if options is not None else {"name": name}
    return {"guild_id": GUILD, "channel_id": channel_id, "type": 2,
            "member": {"permissions": perms, "user": {"id": USER}, "roles": roles or []}, "data": data}


def sub(name, options=None):
    return {"type": 1, "name": name, "options": options or []}


def component(custom_id, perms="0", roles=None):
    return {"guild_id": GUILD, "type": 3, "channel_id": REPORTS, "message": {"id": "300000000000000009"},
            "member": {"permissions": perms, "user": {"id": USER}, "roles": roles or []},
            "data": {"custom_id": custom_id}}


class FakeApi:
    def __init__(self):
        self.guild_channels, self.created_channels, self.messages, self.edited = [], [], [], []
        self.guild_roles, self.created_roles, self.channel_perms = [], [], []
        self.roles_added, self.roles_removed, self.responses = [], [], []
        self.edit_error = None
        self._n = 0

    def get_guild_roles(self, guild_id):
        return list(self.guild_roles)

    def create_guild_role(self, guild_id, payload):
        self.created_roles.append(dict(payload))
        self._n += 1
        role = {"id": f"8{self._n:017d}", "name": payload.get("name", "")}
        self.guild_roles.append(role)
        return role

    def put_channel_permission(self, channel_id, overwrite_id, payload):
        self.channel_perms.append((channel_id, overwrite_id, dict(payload)))

    def get_guild_channels(self, guild_id):
        return list(self.guild_channels)

    def create_guild_channel(self, guild_id, payload):
        self.created_channels.append(dict(payload))
        self._n += 1
        ch = {"id": f"9{self._n:017d}", "type": payload.get("type", 0),
              "name": payload.get("name", ""), "parent_id": payload.get("parent_id", "")}
        self.guild_channels.append(ch)
        return ch

    def create_message(self, channel_id, payload):
        self.messages.append((channel_id, payload))
        self._n += 1
        return {"id": f"7{self._n:017d}"}

    def edit_message(self, channel_id, message_id, payload):
        if self.edit_error is not None:
            raise DiscordApiError(self.edit_error, "edit failed")
        self.edited.append((channel_id, message_id, payload))
        return {"id": message_id}

    def add_member_role(self, g, u, r):
        self.roles_added.append((g, u, r))
        return True

    def remove_member_role(self, g, u, r):
        self.roles_removed.append((g, u, r))
        return True

    def respond_interaction(self, iid, token, payload):
        self.responses.append((iid, token, payload))


class FakeBridge:
    def __init__(self):
        self.calls = []

    def _ok(self, name, **extra):
        self.calls.append(name)
        return {"ok": True, "result": f"{name} ok", **extra}

    def get_server_status(self, timeout_sec=2.0):
        return self._ok("server_status", state={"mapName": "ze_live", "humanCount": 3, "maxPlayers": 32, "botCount": 0})

    def get_profile_stats(self, discord_id="", query="", timeout_sec=4.0):
        return self._ok("profile_stats", profile={"lastName": "Hero", "level": 9})

    def get_leaderboard(self, metric="level", limit=10, timeout_sec=4.0):
        return self._ok("leaderboard", metric=metric, entries=[{"name": "Hero", "level": 9}])

    def get_rpg_info(self, discord_id, timeout_sec=4.0):
        return self._ok("rpg_info", lastName="Hero", level=9, credits=100, online=True, webUrl="https://rpg.test/tree?u=1")

    def mod_kick(self, target, reason, actor, timeout_sec=4.0):
        self.calls.append(("mod_kick", target, reason))
        return {"ok": True, "result": "kicked"}

    def mod_ban_hwid(self, target="", hwid="", reason="", actor="", timeout_sec=4.0):
        self.calls.append(("mod_ban_hwid", hwid or target, reason))
        return {"ok": True, "result": "banned"}

    def mod_unban_hwid(self, hwid, actor, timeout_sec=4.0):
        return self._ok("mod_unban_hwid")

    def mod_map(self, map_name, actor, timeout_sec=4.0):
        return self._ok("mod_map")

    def mod_announce(self, message, actor, timeout_sec=4.0):
        return self._ok("mod_announce")

    def mod_lookup(self, query, timeout_sec=4.0):
        return self._ok("mod_lookup", matches=[])

    def sync_role_flags(self, discord_id, flags, wait_response=False):
        self.calls.append(("role_sync", discord_id, flags))
        return {"ok": True, "queued": True}


class StateTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.path = os.path.join(self.tmp.name, "state.json")
        self.state = BotState(self.path, guild_id=GUILD)

    def tearDown(self):
        self.tmp.cleanup()

    def test_atomic_0600_persistence_reload_and_symlink_rejection(self):
        self.state.set_channels({"feed": FEED})
        self.state.add_map_subscription(USER, "Ze_Map")
        self.assertEqual(stat.S_IMODE(os.stat(self.path).st_mode), 0o600)
        reloaded = BotState(self.path, guild_id=GUILD)
        self.assertEqual(reloaded.get_channel("feed"), FEED)
        self.assertEqual(reloaded.get_user_subscriptions(USER)["maps"], ["ze_map"])
        real = os.path.join(self.tmp.name, "real.json")
        write_json(real, {})
        link = os.path.join(self.tmp.name, "link.json")
        os.symlink(real, link)
        with self.assertRaises(ValueError):
            BotState(link)

    def test_map_subscriptions_cap_duplicate_and_case(self):
        for i in range(10):
            self.assertEqual(self.state.add_map_subscription(USER, f"ze_map{i}"), (True, "added"))
        self.assertEqual(self.state.add_map_subscription(USER, "ze_map10"), (False, "limit_reached"))
        self.assertEqual(self.state.add_map_subscription(USER, "ZE_MAP0"), (False, "already_subscribed"))
        self.assertTrue(self.state.remove_map_subscription(USER, "ze_map0"))
        self.assertFalse(self.state.remove_map_subscription(USER, "ze_map0"), "second removal must fail")

    def test_happy_hour_toggle_list_and_clear(self):
        self.assertTrue(self.state.toggle_happy_hour_subscription(USER))
        self.assertFalse(self.state.toggle_happy_hour_subscription(USER))
        self.assertTrue(self.state.toggle_happy_hour_subscription(USER))
        self.assertTrue(self.state.get_user_subscriptions(USER)["happy_hour"])
        self.state.add_map_subscription(USER, "ze_a")
        self.assertEqual(self.state.clear_user_subscriptions(USER), 2)
        self.assertEqual(self.state.get_user_subscriptions(USER), {"maps": [], "happy_hour": False})

    def test_subscriber_cooldown_enforcement(self):
        self.state.add_map_subscription("u1", "ze_map")
        self.state.toggle_happy_hour_subscription("u2")
        self.assertEqual(self.state.get_map_subscribers("ze_map", cooldown_sec=600, now=1000.0), ["u1"])
        self.assertEqual(self.state.get_map_subscribers("ze_map", cooldown_sec=600, now=1100.0), [])
        self.assertEqual(self.state.get_map_subscribers("ze_map", cooldown_sec=600, now=1601.0), ["u1"])
        self.assertEqual(self.state.get_happy_hour_subscribers(cooldown_sec=1800, now=2000.0), ["u2"])
        self.assertEqual(self.state.get_happy_hour_subscribers(cooldown_sec=1800, now=3000.0), [])
        self.assertEqual(self.state.get_happy_hour_subscribers(cooldown_sec=1800, now=3801.0), ["u2"])

    def test_offender_hit_reports_and_reset_bindings(self):
        keys = [HWID, "STEAM_0:1:1", "Griefer"]
        self.assertEqual(self.state.record_offender_hit(keys, now=1000.0), 1)
        self.assertEqual(self.state.record_offender_hit(keys, now=1001.0), 2)
        self.assertEqual(self.state.record_offender_hit(["other"], now=1002.0), 1)
        self.state.save_report("r1", {"reportId": "r1", "status": "open"})
        self.assertEqual(self.state.update_report("r1", status="claimed", claimedBy=USER)["status"], "claimed")
        self.assertIsNone(self.state.update_report("missing", status="x"))
        self.state.set_category_id("123")
        self.state.set_channels({"feed": FEED})
        self.state.set_roles({"staff": STAFF_ROLE})
        self.state.set_status_panel("c", "m")
        self.state.set_server_address("1.2.3.4:27015")
        self.state.add_map_subscription(USER, "ze_a")
        self.state.reset_bindings()
        self.assertEqual(self.state.get_category_id(), "")
        self.assertEqual(self.state.get_channels(), {k: "" for k in ("status", "feed", "reports", "modlog", "verify")})
        self.assertEqual(self.state.get_roles()["staff"], "")
        self.assertEqual(self.state.get_status_panel(), ("", ""))
        self.assertEqual(self.state.get_server_address(), "")
        # subscriptions and reports survive a bindings reset
        self.assertEqual(self.state.get_user_subscriptions(USER)["maps"], ["ze_a"])
        self.assertIsNotNone(self.state.get_report("r1"))

    def test_read_server_state_fresh_stale_missing(self):
        path = os.path.join(self.tmp.name, "snap.json")
        self.assertEqual(read_server_state(path, now=1000.0), {"online": False, "stale": True, "data": {}})
        write_json(path, {"mapName": "ze_x"}, ts=1000.0)
        fresh = read_server_state(path, stale_after_sec=45.0, now=1010.0)
        stale = read_server_state(path, stale_after_sec=45.0, now=1100.0)
        self.assertTrue(fresh["online"] and not fresh["stale"])
        self.assertTrue(stale["stale"] and not stale["online"])


class SetupCommandTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.cfg = make_config(self.tmp.name)
        self.state = BotState(self.cfg.state_path, guild_id=GUILD)
        self.api = FakeApi()
        self.router = InteractionRouter(self.cfg, FakeBridge(), self.api, state=self.state,
                                        bot_user_id="123456789012345678")

    def tearDown(self):
        self.tmp.cleanup()

    def _run_setup(self, sub_name, options=None, perms="8"):
        res = self.router.handle_interaction(slash("setup", [sub(sub_name, options)], perms=perms))
        return res[1]() if isinstance(res, tuple) else res

    def test_administrator_gate_rejects_manage_guild_only(self):
        res = self._run_setup("auto", perms="32")
        self.assertIn("Administrator", res["data"]["content"])
        self.assertEqual(self.api.created_channels, [])

    def test_setup_auto_creates_channels_panels_and_is_idempotent(self):
        payload = self._run_setup("auto", [{"name": "server_address", "value": "1.2.3.4:27015"}])
        self.assertEqual(payload["embeds"][0]["title"], "ReZE Setup Complete")
        cats = [c for c in self.api.created_channels if c.get("type") == 4]
        texts = [c for c in self.api.created_channels if c.get("type") == 0]
        self.assertEqual(len(cats), 1)
        self.assertEqual({c["name"] for c in texts},
                         {"server-status", "server-feed", "verify", "staff-reports", "mod-log"})
        by_name = {c["name"]: c for c in texts}
        for name in ("staff-reports", "mod-log"):
            deny = next(o for o in by_name[name]["permission_overwrites"] if o["type"] == 0 and o["id"] == GUILD)["deny"]
            self.assertEqual(deny, str(0x400))
        for name in ("server-status", "server-feed", "verify"):
            ow = next(o for o in by_name[name]["permission_overwrites"] if o["type"] == 0 and o["id"] == GUILD)
            self.assertEqual(ow["deny"], str(0x800))
            self.assertTrue(int(ow["allow"]) & 0x400)
        chans = self.state.get_channels()
        self.assertTrue(all(chans[k] for k in ("status", "feed", "verify", "reports", "modlog")))
        self.assertTrue(self.state.get_category_id())
        self.assertTrue(self.state.get_status_panel()[0] == chans["status"] and self.state.get_status_panel()[1])
        posted = {ch for ch, _ in self.api.messages}
        self.assertIn(chans["status"], posted)
        self.assertIn(chans["verify"], posted)
        self.assertEqual(len(self.api.created_roles), 3)
        self.assertEqual({r["name"] for r in self.api.created_roles}, {"ReZE Staff", "ReZE Verified", "ZE Pop Alerts"})
        roles = self.state.get_roles()
        self.assertTrue(all(roles[k] for k in ("staff", "verified", "pop_alert")))
        for name in ("staff-reports", "mod-log"):
            ow_ids = {o["id"] for o in by_name[name]["permission_overwrites"]}
            self.assertIn(roles["staff"], ow_ids)
        self.assertEqual(self.state.get_server_address(), "1.2.3.4:27015")
        before_ch, before_roles = len(self.api.created_channels), len(self.api.created_roles)
        again = self._run_setup("auto")
        self.assertEqual(len(self.api.created_channels), before_ch)
        self.assertEqual(len(self.api.created_roles), before_roles)
        self.assertEqual({c for c, oid, _ in self.api.channel_perms if oid == roles["staff"]},
                         {chans["reports"], chans["modlog"]})
        self.assertEqual(again["embeds"][0]["title"], "ReZE Setup Complete")

    def test_setup_channels_binds_snowflakes_and_posts_panels(self):
        opts = [{"name": "status_channel", "value": "100000000000000001"},
                {"name": "verify_channel", "value": "100000000000000002"},
                {"name": "feed_channel", "value": "100000000000000003"},
                {"name": "staff_role", "value": STAFF_ROLE},
                {"name": "post_panels", "value": True}]
        res = self._run_setup("channels", opts)
        self.assertEqual(self.state.get_channel("status"), "100000000000000001")
        self.assertEqual(self.state.get_channel("feed"), "100000000000000003")
        self.assertEqual(self.state.get_role("staff"), STAFF_ROLE)
        posted = {ch for ch, _ in self.api.messages}
        self.assertIn("100000000000000001", posted)
        self.assertIn("100000000000000002", posted)
        self.assertEqual(self.state.get_status_panel()[0], "100000000000000001")
        self.assertEqual(res["embeds"][0]["title"], "ReZE Discord Bot — Setup Status")

    def test_setup_status_and_reset(self):
        write_snapshot(self.cfg, {"mapName": "ze_x"}, ts=time.time())
        self.state.set_channels({"feed": FEED})
        res = self._run_setup("status")
        self.assertEqual(res["type"], 4)
        fields = {f["name"]: f["value"] for f in res["data"]["embeds"][0]["fields"]}
        self.assertEqual(fields["HLDS Snapshot"], "online")
        self.assertEqual(fields["Feed Channel"], f"<#{FEED}>")
        self.state.add_map_subscription(USER, "ze_a")
        res = self._run_setup("reset")
        self.assertIn("reset", res["data"]["content"])
        self.assertEqual(self.state.get_channel("feed"), "")
        self.assertEqual(self.state.get_user_subscriptions(USER)["maps"], ["ze_a"])  # subs preserved

    def test_verify_panel_fails_closed_on_missing_or_invalid_permissions(self):
        for member in ({}, {"user": {"id": USER}}, {"user": {"id": USER}, "permissions": None},
                       {"user": {"id": USER}, "permissions": ""}, {"user": {"id": USER}, "permissions": "abc"}):
            with self.subTest(member=member):
                res = self.router.handle_interaction({
                    "guild_id": GUILD, "type": 2, "user": {"id": USER}, "member": member,
                    "data": {"name": "verify-panel"},
                })
                self.assertIn("Manage Server", res["data"]["content"])
        # Missing member object entirely
        res = self.router.handle_interaction({
            "guild_id": GUILD, "type": 2, "user": {"id": USER},
            "data": {"name": "verify-panel"},
        })
        self.assertIn("Manage Server", res["data"]["content"])
        # Valid Manage Server / Administrator succeeds
        for perms in ("32", "8"):
            ok = self.router.handle_interaction(slash("verify-panel", perms=perms))
            self.assertIn("components", ok["data"])


class OutboxWorkerTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.cfg = make_config(self.tmp.name)
        os.makedirs(self.cfg.outbox_dir, exist_ok=True)
        self.state = BotState(self.cfg.state_path, guild_id=GUILD)
        self.api = FakeApi()
        self.worker = OutboxWorker(self.cfg, self.state, self.api)

    def tearDown(self):
        self.tmp.cleanup()

    def _write_event(self, name, obj):
        with open(os.path.join(self.cfg.outbox_dir, name), "w", encoding="utf-8") as fh:
            fh.write(obj if isinstance(obj, str) else json.dumps(obj))

    def _bind(self):
        self.state.set_channels({"feed": FEED, "reports": REPORTS, "modlog": MODLOG})

    def test_noop_without_channels_leaves_files_untouched(self):
        self._write_event("ev1.json", {"eventType": "map_start", "mapName": "ze_x"})
        self.assertEqual(self.worker.poll_once(now=1000.0), 0)
        self.assertEqual(os.listdir(self.cfg.outbox_dir), ["ev1.json"])
        self.assertEqual(self.api.messages, [])  # no channels bound: outbox untouched

    def test_player_report_routing_repeat_count_and_record(self):
        self._bind()
        meta = {"reportId": "rep1", "suspectName": "Griefer", "suspectSlot": 3, "suspectAuthId": "STEAM_0:1:1",
                "suspectHwid": HWID, "suspectVerified": True, "reporterName": "Victim", "mapName": "ze_map",
                "round": 2, "reason": "grief"}
        self._write_event("r1.json", {"eventType": "player_report", "timestamp": "t1", "reportMeta": meta})
        self.assertEqual(self.worker.poll_once(now=1000.0), 1)
        ch, body = self.api.messages[0]
        self.assertEqual(ch, REPORTS)
        self.assertEqual(len(body["components"][0]["components"]), 4)
        repeat = next(f for f in body["embeds"][0]["fields"] if f["name"] == "Repeat Offender")
        self.assertEqual(repeat["value"], "1 report(s) in 7d")
        rec = self.state.get_report("rep1")
        self.assertEqual(rec["channelId"], REPORTS)
        self.assertTrue(rec["messageId"])
        self._write_event("r2.json", {"eventType": "player_report", "timestamp": "t2", "reportMeta": meta})
        self.worker.poll_once(now=1001.0)
        repeat2 = next(f for f in self.api.messages[-1][1]["embeds"][0]["fields"] if f["name"] == "Repeat Offender")
        self.assertEqual(repeat2["value"], "2 report(s) in 7d")

    def test_alert_map_and_happy_hour_routing_with_pings(self):
        self._bind()
        self.state.add_map_subscription("555000000000000001", "ze_jurassicpark4")
        self.state.toggle_happy_hour_subscription("555000000000000002")
        self._write_event("a.json", {"eventType": "admin_alert", "title": "Alert!"})
        self._write_event("m.json", {"eventType": "map_start", "mapName": "ze_jurassicpark4", "title": "Map"})
        self._write_event("h.json", {"eventType": "happy_hour", "title": "HH"})
        self.assertEqual(self.worker.poll_once(now=100000.0), 3)
        by_ch = {}
        for ch, body in self.api.messages:
            by_ch.setdefault(ch, []).append(body)
        self.assertIn(MODLOG, by_ch)
        pings = [b for b in by_ch.get(FEED, []) if b.get("allowed_mentions", {}).get("users")]
        self.assertEqual(len(pings), 2)
        users = {u for b in pings for u in b["allowed_mentions"]["users"]}
        self.assertEqual(users, {"555000000000000001", "555000000000000002"})

    def test_malformed_json_dead_lettered_without_inflight_prefix(self):
        self._bind()
        self._write_event("bad.json", "{not json")
        self.assertEqual(self.worker.poll_once(now=1000.0), 0)
        self.assertEqual(os.listdir(self.cfg.outbox_dir), [])
        dl = os.path.join(os.path.dirname(self.cfg.outbox_dir), "dead_letter")
        self.assertEqual(os.listdir(dl), ["bad.json"])  # original name, no .inflight.* prefix

    def test_dead_letter_move_failure_retains_src_and_logs_error(self):
        from unittest import mock

        src = os.path.join(self.cfg.outbox_dir, "keepme.json")
        with open(src, "w", encoding="utf-8") as fh:
            fh.write("{}")
        with mock.patch("workers.os.replace", side_effect=OSError("disk full")), \
                self.assertLogs("reze.discord.workers", level="ERROR") as logs:
            self.worker._move_to_dead_letter(src, self.cfg.outbox_dir, "keepme.json")
        self.assertTrue(os.path.isfile(src))
        self.assertTrue(any("disk full" in m and "retaining" in m for m in logs.output))

    def test_dead_letter_prune_logs_warning_with_evicted_count(self):
        from workers import MAX_DEAD_LETTER_FILES

        dl = os.path.join(os.path.dirname(self.cfg.outbox_dir), "dead_letter")
        os.makedirs(dl, exist_ok=True)
        for i in range(MAX_DEAD_LETTER_FILES + 3):
            p = os.path.join(dl, f"ev_{i:04d}.json")
            with open(p, "w", encoding="utf-8") as fh:
                fh.write("{}")
            os.utime(p, (1_700_000_000 + i, 1_700_000_000 + i))
        with self.assertLogs("reze.discord.workers", level="WARNING") as logs:
            self.worker._prune_dead_letter(dl)
        self.assertEqual(len(os.listdir(dl)), MAX_DEAD_LETTER_FILES)
        self.assertTrue(any("evicted 3" in m and str(MAX_DEAD_LETTER_FILES) in m for m in logs.output))


class StatusSyncWorkerTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.cfg = make_config(self.tmp.name)
        self.state = BotState(self.cfg.state_path, guild_id=GUILD)
        self.api = FakeApi()
        self.presence = []
        self.worker = StatusSyncWorker(self.cfg, self.state, self.api,
                                       presence_callback=lambda t, s: self.presence.append((t, s)))

    def tearDown(self):
        self.tmp.cleanup()

    def test_presence_online_and_offline(self):
        snap = {"mapName": "ze_jurassicpark4", "humanCount": 14, "maxPlayers": 32, "botCount": 4}
        write_snapshot(self.cfg, snap, ts=1000.0)
        self.worker.sync_once(now=1005.0)
        self.assertEqual(self.presence[-1], ("ze_jurassicpark4 • 14/32 (4 bots)", "online"))
        write_snapshot(self.cfg, snap, ts=900.0)
        self.worker.sync_once(now=1005.0)
        self.assertEqual(self.presence[-1], ("Server Offline", "idle"))

    def test_panel_patch_and_404_clears_binding_only(self):
        self.state.set_status_panel("400000000000000001", "400000000000000002")
        write_snapshot(self.cfg, {"mapName": "ze_x", "humanCount": 1, "maxPlayers": 32}, ts=1000.0)
        self.worker.sync_once(now=1005.0)
        self.assertEqual(self.api.edited[0][:2], ("400000000000000001", "400000000000000002"))
        self.api.edit_error = 404
        self.worker.sync_once(now=1006.0)
        self.assertEqual(self.state.get_status_panel(), ("", ""))
        self.api.edit_error = 500
        self.state.set_status_panel("400000000000000001", "400000000000000002")
        self.worker.sync_once(now=1007.0)  # non-404 error keeps the binding
        self.assertEqual(self.state.get_status_panel(), ("400000000000000001", "400000000000000002"))

    def test_pop_alert_one_shot_threshold_and_cooldown(self):
        self.state.set_channels({"feed": FEED})
        self.state.set_roles({"pop_alert": POP_ROLE})
        self.state.set_pop_alert_config(threshold=10)
        write_snapshot(self.cfg, {"mapName": "ze_x", "humanCount": 14, "maxPlayers": 32}, ts=100000.0)
        self.worker.sync_once(now=100000.0)
        alerts = [b for _, b in self.api.messages if "<@&" in str(b.get("content") or "")]
        self.assertEqual(len(alerts), 1)
        self.assertEqual(alerts[0]["content"], f"<@&{POP_ROLE}>")
        self.assertEqual(alerts[0]["allowed_mentions"], {"roles": [POP_ROLE]})
        # re-crossing the threshold inside the cooldown must not re-alert
        self.worker.sync_once(now=100100.0)
        write_snapshot(self.cfg, {"mapName": "ze_x", "humanCount": 5, "maxPlayers": 32}, ts=100200.0)
        self.worker.sync_once(now=100200.0)
        write_snapshot(self.cfg, {"mapName": "ze_x", "humanCount": 14, "maxPlayers": 32}, ts=100300.0)
        self.worker.sync_once(now=100300.0)
        alerts = [b for _, b in self.api.messages if "<@&" in str(b.get("content") or "")]
        self.assertEqual(len(alerts), 1)


class ReportTriageTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.cfg = make_config(self.tmp.name)
        self.state = BotState(self.cfg.state_path, guild_id=GUILD)
        self.state.set_channels({"modlog": MODLOG, "reports": REPORTS})
        self.api = FakeApi()
        self.bridge = FakeBridge()
        self.router = InteractionRouter(self.cfg, self.bridge, self.api, state=self.state)
        base = {"channelId": REPORTS, "createdAt": "t", "status": "open"}
        self.state.save_report("rep1", {**base, "reportId": "rep1", "suspectName": "Griefer", "suspectSlot": 3,
                                        "suspectAuthId": "STEAM_0:1:1", "suspectHwid": HWID, "suspectVerified": True,
                                        "reporterName": "Victim", "mapName": "ze_map", "round": 1, "reason": "grief",
                                        "messageId": "300000000000000009"})
        self.state.save_report("rep2", {**base, "reportId": "rep2", "suspectName": "NoHwid", "suspectSlot": 4,
                                        "messageId": "300000000000000010"})

    def tearDown(self):
        self.tmp.cleanup()

    def _modal(self, custom_id, reason="grief"):
        return self.router.handle_interaction({
            "guild_id": GUILD, "type": 5, "channel_id": REPORTS, "message": {"id": "300000000000000009"},
            "member": {"permissions": "32", "user": {"id": USER}},
            "data": {"custom_id": custom_id,
                     "components": [{"type": 1, "components": [{"custom_id": "reason", "value": reason}]}]}})

    def test_non_staff_blocked(self):
        res = self.router.handle_interaction(component("reze:rpt:claim:rep1", perms="0"))
        self.assertIn("Only staff", res["data"]["content"])

    def test_claim_updates_state_and_patches_message(self):
        res = self.router.handle_interaction(component("reze:rpt:claim:rep1", perms="32"))
        self.assertIn("Claimed report", res[1]()["content"])
        rec = self.state.get_report("rep1")
        self.assertEqual((rec["status"], rec["claimedBy"]), ("claimed", USER))
        self.assertEqual(self.api.edited[0][:2], (REPORTS, "300000000000000009"))

    def test_kick_modal_flow_resolves_disables_and_logs(self):
        modal = self.router.handle_interaction(component("reze:rpt:kick:rep1", perms="32"))
        self.assertEqual(modal["type"], 9)
        self.assertEqual(modal["data"]["custom_id"], "reze:rptmodal:kick:rep1")
        out = self._modal("reze:rptmodal:kick:rep1")[1]()
        self.assertIn("resolved", out["content"])
        self.assertIn(("mod_kick", "#3", "grief"), self.bridge.calls)
        rec = self.state.get_report("rep1")
        self.assertEqual((rec["status"], rec["resolutionAction"]), ("resolved", "kick"))
        buttons = self.api.edited[-1][2]["components"][0]["components"]
        self.assertTrue(all(b.get("disabled") for b in buttons))
        self.assertTrue(any(ch == MODLOG for ch, _ in self.api.messages))

    def test_hwidban_requires_hwid_then_bans(self):
        res = self.router.handle_interaction(component("reze:rpt:hwidban:rep2", perms="32"))
        self.assertIn("no verified NextClient HWID", res["data"]["content"])
        modal = self.router.handle_interaction(component("reze:rpt:hwidban:rep1", perms="32"))
        self.assertEqual(modal["data"]["custom_id"], "reze:rptmodal:hwidban:rep1")
        out = self._modal("reze:rptmodal:hwidban:rep1")[1]()
        self.assertIn("resolved", out["content"])
        self.assertIn(("mod_ban_hwid", HWID, "grief"), self.bridge.calls)
        self.assertEqual(self.state.get_report("rep1")["resolutionAction"], "hwid_ban")

    def test_dismiss_marks_disables_and_logs(self):
        res = self.router.handle_interaction(component("reze:rpt:dismiss:rep1", perms="32"))
        self.assertIn("Dismissed", res[1]()["content"])
        self.assertEqual(self.state.get_report("rep1")["status"], "dismissed")
        buttons = self.api.edited[-1][2]["components"][0]["components"]
        self.assertTrue(all(b.get("disabled") for b in buttons))
        self.assertTrue(any(ch == MODLOG for ch, _ in self.api.messages))


class CommunityCommandTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.cfg = make_config(self.tmp.name, role_flag_map=(("555000000000000001", "t"),))
        self.state = BotState(self.cfg.state_path, guild_id=GUILD)
        self.state.set_channels({"feed": FEED, "modlog": MODLOG})
        self.api = FakeApi()
        self.bridge = FakeBridge()
        self.router = InteractionRouter(self.cfg, self.bridge, self.api, state=self.state, rate_limit_max_calls=50)

    def tearDown(self):
        self.tmp.cleanup()

    def test_server_fresh_immediate_and_stale_deferred_rpc(self):
        write_snapshot(self.cfg, {"mapName": "ze_live", "humanCount": 2, "maxPlayers": 32}, ts=time.time())
        res = self.router.handle_interaction(slash("server", perms="0"))
        self.assertEqual(res["type"], 4)
        self.assertIn("ONLINE", res["data"]["embeds"][0]["fields"][0]["value"])
        write_snapshot(self.cfg, {"mapName": "ze_old"}, ts=time.time() - 500)
        res = self.router.handle_interaction(slash("server", perms="0"))
        self.assertIsInstance(res, tuple)
        out = res[1]()
        self.assertIn("3/32 (0 bots)", json.dumps(out))
        self.assertIn("server_status", self.bridge.calls)

    def test_status_panel_command_posts_binds_and_gates(self):
        res = self.router.handle_interaction(slash("status-panel", perms="32", channel_id="400000000000000001"))
        self.assertIn("status panel", res[1]()["content"])
        self.assertEqual(self.state.get_status_panel()[0], "400000000000000001")
        denied = self.router.handle_interaction(slash("status-panel", perms="0", channel_id="x"))
        self.assertIn("Manage Server", denied["data"]["content"])

    def test_notify_subcommands(self):
        def notify(name, opts):
            return self.router.handle_interaction(slash("notify", [sub(name, opts)], perms="0"))["data"]["content"]
        self.assertIn("Subscribed", notify("map", [{"name": "map", "value": "ze_a"}]))
        self.assertIn("already subscribed", notify("map", [{"name": "map", "value": "ZE_A"}]))
        self.assertIn("ze_a", notify("list", []))
        self.assertIn("Removed", notify("unmap", [{"name": "map", "value": "ze_a"}]))
        self.assertIn("now be pinged", notify("happyhour", []))
        self.assertIn("disabled", notify("happyhour", []))
        self.state.add_map_subscription(USER, "ze_b")
        self.assertIn("Cleared 1", notify("clear", []))

    def test_stats_leaderboard_and_rpg(self):
        out = self.router.handle_interaction(slash("stats", [], perms="0"))[1]()
        self.assertIn("Stats", out["embeds"][0]["title"])
        lb = slash("leaderboard", [{"name": "metric", "value": "level"}], perms="0")
        self.assertIn("Leaderboard", self.router.handle_interaction(lb)[1]()["embeds"][0]["title"])
        res = self.router.handle_interaction(slash("rpg", perms="0"))
        self.assertEqual(res[0]["data"]["flags"], 64)
        self.assertIn("https://rpg.test/tree?u=1", res[1]()["embeds"][0]["description"])

    def test_status_buttons_refresh_and_pop_role_toggle(self):
        self.state.set_status_panel("400000000000000001", "400000000000000002")
        write_snapshot(self.cfg, {"mapName": "ze_x", "humanCount": 1, "maxPlayers": 32}, ts=time.time())
        res = self.router.handle_interaction(component("reze:status:refresh", perms="0"))
        self.assertIn("refreshed", res[1]()["content"])
        self.assertEqual(self.api.edited[-1][:2], ("400000000000000001", "400000000000000002"))
        self.state.set_roles({"pop_alert": POP_ROLE})
        res = self.router.handle_interaction(component("reze:status:toggle_pop_role", perms="0", roles=[]))
        self.assertIn("Added population alert role", res[1]()["content"])
        self.assertEqual(self.api.roles_added, [(GUILD, USER, POP_ROLE)])

    def test_autocomplete_maps_and_online_players(self):
        write_snapshot(self.cfg, {"availableMaps": ["ze_b", "ze_a"],
                                 "players": [{"name": "Hero", "id": 1, "bot": False},
                                             {"name": "BotGuy", "id": 2, "bot": True}]}, ts=time.time())
        maps_ac = {"guild_id": GUILD, "type": 4, "member": {"permissions": "0", "user": {"id": USER}},
                   "data": {"name": "notify", "options": [sub("map", [{"name": "map", "value": "ze", "focused": True}])]}}
        res = self.router.handle_interaction(maps_ac)
        self.assertEqual([c["name"] for c in res["data"]["choices"]], ["ze_a", "ze_b"])
        mod_ac = {"guild_id": GUILD, "type": 4, "member": {"permissions": "0", "user": {"id": USER}},
                  "data": {"name": "mod", "options": [sub("kick", [{"name": "target", "value": "", "focused": True}])]}}
        res = self.router.handle_interaction(mod_ac)
        self.assertEqual([c["name"] for c in res["data"]["choices"]], ["Hero (#1)"])

    def test_mod_gating_and_modlog_audit(self):
        kick = [sub("kick", [{"name": "target", "value": "#3"}, {"name": "reason", "value": "grief"}])]
        denied = self.router.handle_interaction(slash("mod", kick, perms="0"))
        self.assertIn("Staff role or Manage Server", denied["data"]["content"])
        out = self.router.handle_interaction(slash("mod", kick, perms="32"))[1]()
        self.assertIn("Done", out["content"])
        self.assertIn(("mod_kick", "#3", "grief"), self.bridge.calls)
        self.assertTrue(any(ch == MODLOG for ch, _ in self.api.messages))  # #mod-log audit entry

    def test_member_update_syncs_role_flags_and_token_redaction(self):
        self.router.handle_member_update({"guild_id": GUILD, "user": {"id": USER}, "roles": ["555000000000000001"]})
        self.assertIn(("role_sync", USER, "t"), self.bridge.calls)
        self.assertNotIn("tokABC", redact_bot_token("POST /webhooks/123/tokABC failed"))
        redacted = redact_bot_token("POST /api/webhooks/123/tokXYZ failed")
        self.assertNotIn("tokXYZ", redacted)
        self.assertIn("REDACTED", redacted)

    def test_guild_delete_and_reinvite_resyncs_commands(self):
        from concurrent.futures import ThreadPoolExecutor
        from bot import DiscordBotRunner

        class _SyncApi(FakeApi):
            def __init__(self):
                super().__init__()
                self.synced = []

            def sync_guild_commands(self, app_id, guild_id, cmds):
                self.synced.append((app_id, guild_id, len(cmds)))
                return cmds

        api = _SyncApi()
        runner = DiscordBotRunner(self.cfg, api=api, bridge=self.bridge, state=self.state, enable_workers=False)
        with ThreadPoolExecutor(max_workers=2) as ex:
            runner._handle_dispatch("READY", {"session_id": "s1", "application": {"id": "app1"}, "user": {"id": "bot1"}}, ex)
            runner._handle_dispatch("GUILD_CREATE", {"id": GUILD}, ex)  # debounced right after READY
            runner._handle_dispatch("GUILD_DELETE", {"id": GUILD, "unavailable": False}, ex)
            runner._handle_dispatch("GUILD_CREATE", {"id": GUILD}, ex)  # re-invited: must re-sync
        self.assertEqual(len(api.synced), 2)

    def test_js_discord_inbox_v2_bot_actions_and_state(self):
        proc = run_node_mjs("tests/discord_inbox_v2_test.mjs", cwd=REPO_ROOT, timeout=30)
        self.assertEqual(proc.returncode, 0, proc.stdout + proc.stderr)
        self.assertIn("PASS: Discord Inbox v2 Bot Actions, Server State & Report IDs", proc.stdout)


if __name__ == "__main__":
    unittest.main()

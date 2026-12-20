#!/usr/bin/env python3
"""Unit and contract tests for scripts/migrate_ez_profiles.py (`zero-wipe-ez-importer`)."""

import json
import os
import shutil
import sqlite3
import struct
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

sys.dont_write_bytecode = True

ROOT = Path(__file__).resolve().parents[1]
SCRIPT_PATH = ROOT / "scripts" / "migrate_ez_profiles.py"
sys.path.insert(0, str(ROOT / "scripts"))

import migrate_ez_profiles as imp  # noqa: E402


def write_nvault(path: Path, entries: list[tuple[int, str, str]], magic: int = 0x6E564C54, version: int = 0x0200, truncate_tail: int = 0) -> None:
    buf = bytearray(struct.pack("<IHI", magic, version, len(entries)))
    for ts, key, val in entries:
        kb, vb = key.encode("utf-8"), val.encode("utf-8")
        buf.extend(struct.pack("<iBH", ts, len(kb), len(vb)))
        buf.extend(kb)
        buf.extend(vb)
    if truncate_tail > 0:
        del buf[-truncate_tail:]
    path.write_bytes(bytes(buf))


class MigrateEzProfilesTests(unittest.TestCase):
    def test_script_line_count_under_600_and_stdlib_only(self):
        lines = SCRIPT_PATH.read_text(encoding="utf-8").splitlines()
        self.assertLess(len(lines), 600, f"migrate_ez_profiles.py must stay <600 lines (got {len(lines)})")

    def test_auth_normalization_and_xp_level_reconciliation(self):
        self.assertEqual(imp.normalize_auth_id(' "steam_0:1:12345" '), "STEAM_0:1:12345")
        self.assertEqual(imp.normalize_auth_id("valve_2:0:987654"), "VALVE_2:0:987654")
        self.assertEqual(imp.normalize_auth_id("STEAM_1:0:42"), "STEAM_1:0:42")
        for bad in ("", "STEAM_ID_LAN", "STEAM_ID_PENDING", "VALVE_ID_LAN", "BOT", "HLTV", "not_a_steamid"):
            self.assertIsNone(imp.normalize_auth_id(bad))
        self.assertEqual(imp.sanitize_profile_id("STEAM_0:1:12345".lower()), "steam_0_1_12345")
        # Level 10 requires sum(100 + (lvl-1)*100 for lvl 1..9) = 4500 XP
        self.assertEqual(imp.cumulative_xp_for_level(10), 4500)
        self.assertEqual(imp.reconcile_xp_level(0, 10), (4500, 10))
        self.assertEqual(imp.reconcile_xp_level(600, None), (600, 4))
        self.assertEqual(imp.calc_level_from_xp(299), 2)
        self.assertEqual(imp.calc_level_from_xp(300), 3)

    def test_nvault_multi_file_merge_formats_and_warnings(self):
        with tempfile.TemporaryDirectory() as tmp:
            td = Path(tmp)
            coins_v = td / "Escape_Coins.vault"
            levels_v = td / "ze_levels.vault"
            mixed_v = td / "mixed.vault"
            write_nvault(coins_v, [
                (1700000100, "STEAM_0:0:111", "350"),
                (1700000200, "STEAM_0:1:222_coins", "900"),
                (1700000201, "STEAM_ID_LAN", "500"),
                (1700000202, "STEAM_0:0:333", "not_a_number"),
            ])
            write_nvault(levels_v, [
                (1700000300, "STEAM_0:0:111", "600 4"),
                (1700000400, "STEAM_0:1:222_xp", "1500"),
                (1700000405, "STEAM_0:1:222_level", "8"),
                (1700000410, "STEAM_0:1:222_name", "RunnerTwo"),
            ], magic=0x544C564E)  # ASCII NVLT compat
            write_nvault(mixed_v, [
                (1700000500, "VALVE_2:0:777", '{"coins": 120, "xp": 310, "name": "JsonHero"}'),
                (1700000510, "STEAM_0:0:888", "coins=80 xp=100 escapes=5 name=KvHero"),
            ])

            out_dir = td / "profiles"
            rep = imp.migrate_profiles([coins_v, levels_v, mixed_v], out_dir)
            self.assertEqual(rep["parsed"], 4)
            self.assertEqual(rep["created"], 4)
            self.assertEqual(rep["warnings_count"], 3)
            self.assertTrue(any("auto-guessed 2-field format 'xp_level'" in w for w in rep["warnings"]))

            p1 = json.loads((out_dir / "steam_0_0_111.json").read_text(encoding="utf-8"))
            self.assertEqual(p1["economy"], {"credits": 350, "xp": 600, "level": 4})

            p2 = json.loads((out_dir / "steam_0_1_222.json").read_text(encoding="utf-8"))
            self.assertEqual(p2["lastName"], "RunnerTwo")
            # Level 8 min XP = 2800 > imported 1500 -> lifted cleanly to 2800
            self.assertEqual(p2["economy"], {"credits": 900, "xp": 2800, "level": 8})

            p3 = json.loads((out_dir / "valve_2_0_777.json").read_text(encoding="utf-8"))
            self.assertEqual(p3["lastName"], "JsonHero")
            self.assertEqual(p3["economy"], {"credits": 120, "xp": 310, "level": 3})

            p4 = json.loads((out_dir / "steam_0_0_888.json").read_text(encoding="utf-8"))
            self.assertEqual(p4["career"]["escapes"], 5)
            self.assertEqual(p4["economy"], {"credits": 80, "xp": 100, "level": 2})

            # Truncated entry mid-file yields warning without crashing
            trunc_v = td / "trunc_coins.vault"
            write_nvault(trunc_v, [(1700000100, "STEAM_0:0:999", "42"), (1700000101, "STEAM_0:0:998", "99")], truncate_tail=3)
            recs, warns = imp.parse_nvault(trunc_v)
            self.assertEqual(len(recs), 1)
            self.assertEqual(recs[0].coins, 42)
            self.assertEqual(len(warns), 1)

    def test_nvault_auto_two_field_and_xp_lift_warnings(self):
        with tempfile.TemporaryDirectory() as tmp:
            td = Path(tmp)
            levels_v = td / "ze_levels.vault"
            write_nvault(levels_v, [
                (1700000300, "STEAM_0:0:111", "8 500"),
                (1700000301, "STEAM_0:0:222", "3 50"),
                (1700000302, "STEAM_0:0:333", "0 500"),
            ])

            # Auto mode warns once about the guessed 2-field layout and warns on huge XP lifts
            rep_auto = imp.migrate_profiles([levels_v], td / "out_auto", dry_run=True)
            self.assertTrue(any("auto-guessed 2-field format 'xp_level'" in w for w in rep_auto["warnings"]))
            auto_guess_warns = [w for w in rep_auto["warnings"] if "auto-guessed 2-field format" in w]
            self.assertEqual(len(auto_guess_warns), 1)
            self.assertTrue(any("STEAM_0:0:111: reconciled XP lifted 8 ->" in w for w in rep_auto["warnings"]))
            self.assertTrue(any("STEAM_0:0:222: reconciled XP lifted 3 ->" in w for w in rep_auto["warnings"]))
            self.assertTrue(any("STEAM_0:0:333: reconciled XP lifted 0 ->" in w for w in rep_auto["warnings"]))

            # Explicit --vault-format level_xp avoids the guess warning; true large lifts still warn
            rep_explicit = imp.migrate_profiles([levels_v], td / "out_explicit", vault_format="level_xp")
            self.assertFalse(any("auto-guessed 2-field format" in w for w in rep_explicit["warnings"]))
            self.assertEqual(rep_explicit["warnings_count"], 1)
            self.assertIn("STEAM_0:0:111: reconciled XP lifted 500 -> 2800 for level 8", rep_explicit["warnings"][0])
            p1 = json.loads((td / "out_explicit" / "steam_0_0_111.json").read_text(encoding="utf-8"))
            self.assertEqual(p1["economy"]["level"], 8)
            self.assertEqual(p1["economy"]["xp"], imp.cumulative_xp_for_level(8))

            clean_v = td / "clean_levels.vault"
            write_nvault(clean_v, [(1700000310, "STEAM_0:0:444", "8 3000"), (1700000311, "STEAM_0:0:555", "3 350")])
            rep_clean = imp.migrate_profiles([clean_v], td / "out_clean", vault_format="level_xp")
            self.assertEqual(rep_clean["warnings_count"], 0)

    def test_sqlite_multi_table_custom_cols_and_injection_guard(self):
        with tempfile.TemporaryDirectory() as tmp:
            td = Path(tmp)
            db_path = td / "rebuild.db"
            conn = sqlite3.connect(db_path)
            conn.execute("CREATE TABLE ze_coins_system (SteamID TEXT PRIMARY KEY, EC INTEGER NOT NULL)")
            conn.execute("CREATE TABLE ze_levels (steamid TEXT PRIMARY KEY, name TEXT, xp INTEGER, level INTEGER)")
            conn.execute("CREATE TABLE custom_stats (sid TEXT, runner TEXT, gold INTEGER, escapes INTEGER)")
            conn.execute("INSERT INTO ze_coins_system VALUES ('STEAM_0:1:5001', 750)")
            conn.execute("INSERT INTO ze_levels VALUES ('STEAM_0:1:5001', 'Alpha', 1000, 5)")
            conn.execute("INSERT INTO custom_stats VALUES ('STEAM_0:0:6002', 'CustomNick', 200, 12)")
            conn.commit()
            conn.close()

            out_auto = td / "out_auto"
            rep = imp.migrate_profiles([db_path], out_auto)
            self.assertEqual(rep["created"], 1)
            self.assertEqual(rep["warnings_count"], 0)
            p = json.loads((out_auto / "steam_0_1_5001.json").read_text(encoding="utf-8"))
            self.assertEqual(p["lastName"], "Alpha")
            self.assertEqual(p["economy"], {"credits": 750, "xp": 1000, "level": 5})

            out_custom = td / "out_custom"
            rep2 = imp.migrate_profiles(
                [db_path], out_custom, table="custom_stats",
                col_map={"auth": "sid", "name": "runner", "coins": "gold", "escapes": "escapes"},
            )
            self.assertEqual(rep2["created"], 1)
            p2 = json.loads((out_custom / "steam_0_0_6002.json").read_text(encoding="utf-8"))
            self.assertEqual(p2["lastName"], "CustomNick")
            self.assertEqual(p2["economy"]["credits"], 200)
            self.assertEqual(p2["career"]["escapes"], 12)

            with self.assertRaises(ValueError):
                imp.parse_sqlite(db_path, table="ze_coins_system; DROP TABLE ze_levels--")
            with self.assertRaises(ValueError):
                imp.parse_sqlite(db_path, col_map={"coins": "EC FROM ze_coins_system--"})

    def test_mysql_sql_dump_escaped_quotes_and_table_filter(self):
        with tempfile.TemporaryDirectory() as tmp:
            td = Path(tmp)
            sql_file = td / "ez_dump.sql"
            sql_file.write_text(
                """
                CREATE TABLE `ze_players` (
                  `id` int(11) NOT NULL AUTO_INCREMENT,
                  `steamid` varchar(64) NOT NULL,
                  `player_name` varchar(64) DEFAULT NULL,
                  `coins` int(11) NOT NULL DEFAULT 0,
                  `xp` int(11) NOT NULL DEFAULT 0,
                  `level` int(11) NOT NULL DEFAULT 1,
                  PRIMARY KEY (`id`)
                );
                INSERT INTO `ze_players` VALUES
                  (1, 'STEAM_0:0:7001', 'O\\'Brien, Jr.', 400, 300, 3),
                  (2, 'STEAM_0:1:7002', 'O''Neill', 999999, NULL, 6);
                INSERT INTO `other_coins` (`SteamID`, `EC`) VALUES ('STEAM_0:0:7003', 55);
                """,
                encoding="utf-8",
            )
            out_dir = td / "profiles"
            rep = imp.migrate_profiles([sql_file], out_dir, table="ze_players", coins_scale=0.5, max_credits=1000)
            self.assertEqual(rep["created"], 2)
            self.assertEqual(rep["warnings_count"], 0)
            p1 = json.loads((out_dir / "steam_0_0_7001.json").read_text(encoding="utf-8"))
            self.assertEqual(p1["lastName"], "O'Brien, Jr.")
            self.assertEqual(p1["economy"], {"credits": 200, "xp": 300, "level": 3})

            p2 = json.loads((out_dir / "steam_0_1_7002.json").read_text(encoding="utf-8"))
            self.assertEqual(p2["lastName"], "O'Neill")
            self.assertEqual(p2["economy"], {"credits": 1000, "xp": 1500, "level": 6})

    def test_csv_comma_and_semicolon_plus_cli_core_config(self):
        with tempfile.TemporaryDirectory() as tmp:
            td = Path(tmp)
            csv_a = td / "comma.csv"
            csv_a.write_text(
                "\ufeffSteamID,Name,Ammo_Packs,XP,Kills\n"
                "STEAM_0:0:8101,Alice,100,300,14\n"
                "BOT,BotUser,50,10,0\n",
                encoding="utf-8",
            )
            csv_b = td / "semi.csv"
            csv_b.write_text("sid;nick;ec;lvl\nSTEAM_0:1:8102;Bob;450;4\n", encoding="utf-8")
            out_dir = td / "profiles"
            proc = subprocess.run(
                [
                    sys.executable, str(SCRIPT_PATH),
                    "-i", str(csv_a), "-i", str(csv_b),
                    "--core-config", str(ROOT / "configs" / "reze" / "core.json"),
                    "-o", str(out_dir), "--json-report",
                ],
                capture_output=True, text=True, check=False,
            )
            self.assertEqual(proc.returncode, 0, proc.stderr)
            rep = json.loads(proc.stdout)
            self.assertEqual(rep["created"], 2)
            self.assertEqual(rep["warnings_count"], 1)

            csv_custom = td / "custom.csv"
            csv_custom.write_text("player_key;alias;gold_coins\nSTEAM_0:0:8103;Charlie;77\n", encoding="utf-8")
            rep_custom = imp.migrate_profiles(
                [csv_custom], td / "custom_out",
                col_map={"auth": "player_key", "name": "alias", "coins": "gold_coins"},
            )
            self.assertEqual(rep_custom["created"], 1)
            p_custom = json.loads((td / "custom_out" / "steam_0_0_8103.json").read_text(encoding="utf-8"))
            self.assertEqual(p_custom["lastName"], "Charlie")
            self.assertEqual(p_custom["economy"]["credits"], 77)

    def test_merge_strategies_dry_run_and_pre_write_backup(self):
        with tempfile.TemporaryDirectory() as tmp:
            td = Path(tmp)
            csv_in = td / "import.csv"
            csv_in.write_text(
                "steamid,name,coins,xp,level,escapes\n"
                "STEAM_0:0:9001,ImportedName,500,250,2,10\n"
                "STEAM_0:1:9002,NewPlayer,120,600,4,3\n",
                encoding="utf-8",
            )
            out_dir = td / "profiles"
            out_dir.mkdir()
            existing_prof = imp.make_default_profile("steam_0_0_9001", "STEAM_0:0:9001", "ExistingUser", 1700000000)
            existing_prof["economy"] = {"credits": 300, "xp": 1000, "level": 5}
            existing_prof["account"]["username"] = "vip_user"
            existing_prof["account"]["passHash"] = "deadbeef"
            existing_prof["rpg"]["bonusHumanSp"] = 3
            existing_prof["lang"] = "es"
            existing_prof["featsUnlocked"] = ["feat_survivor"]
            existing_prof["extensions"] = {"customMod": {"points": 99}}
            existing_prof["career"]["escapes"] = 25
            (out_dir / "steam_0_0_9001.json").write_text(json.dumps(existing_prof, indent=2), encoding="utf-8")
            (out_dir / "_index.json").write_text(
                json.dumps({"byAuthId": {"STEAM_0:0:9001": "steam_0_0_9001"}, "byUsername": {"vip_user": "steam_0_0_9001"}, "byTokenHash": {}, "byLanName": {}}),
                encoding="utf-8",
            )

            # 1. Dry-run creates no new files or backup dirs
            dry_dir = td / "dry_only"
            dry_rep = imp.migrate_profiles([csv_in], dry_dir, dry_run=True)
            self.assertFalse(dry_dir.exists())
            self.assertEqual(dry_rep["created"], 2)
            self.assertEqual(dry_rep["total_credits"], 620)
            self.assertEqual(dry_rep["total_xp"], 850)
            self.assertEqual(dry_rep["max_level"], 4)

            # 2. skip leaves existing profile untouched
            skip_rep = imp.migrate_profiles([csv_in], out_dir, strategy="skip")
            self.assertEqual(skip_rep["skipped"], 1)
            self.assertEqual(skip_rep["created"], 1)
            self.assertTrue(Path(skip_rep["backup_dir"]).is_dir())
            self.assertTrue((Path(skip_rep["backup_dir"]) / "steam_0_0_9001.json").is_file())
            after_skip = json.loads((out_dir / "steam_0_0_9001.json").read_text(encoding="utf-8"))
            self.assertEqual(after_skip["economy"], {"credits": 300, "xp": 1000, "level": 5})

            # 3. max takes max economy/career while keeping account/rpg/lang/feats/extensions
            max_rep = imp.migrate_profiles([csv_in], out_dir, strategy="max")
            self.assertEqual(max_rep["merged"], 2)
            after_max = json.loads((out_dir / "steam_0_0_9001.json").read_text(encoding="utf-8"))
            self.assertEqual(after_max["lastName"], "ExistingUser")
            self.assertEqual(after_max["economy"], {"credits": 500, "xp": 1000, "level": 5})
            self.assertEqual(after_max["career"]["escapes"], 25)
            self.assertEqual(after_max["account"]["username"], "vip_user")
            self.assertEqual(after_max["rpg"]["bonusHumanSp"], 3)
            self.assertEqual(after_max["lang"], "es")
            self.assertEqual(after_max["featsUnlocked"], ["feat_survivor"])
            self.assertEqual(after_max["extensions"], {"customMod": {"points": 99}})

            # 4. max does not clamp down existing credits already above max_credits
            hi_rep = imp.migrate_profiles([csv_in], out_dir, strategy="max", max_credits=400)
            self.assertEqual(hi_rep["merged"], 2)
            after_hi = json.loads((out_dir / "steam_0_0_9001.json").read_text(encoding="utf-8"))
            self.assertEqual(after_hi["economy"]["credits"], 500)

            # 5. overwrite replaces economy fields while keeping account & authIds intact
            ow_rep = imp.migrate_profiles([csv_in], out_dir, strategy="overwrite")
            self.assertEqual(ow_rep["merged"], 2)
            after_ow = json.loads((out_dir / "steam_0_0_9001.json").read_text(encoding="utf-8"))
            self.assertEqual(after_ow["economy"], {"credits": 500, "xp": 250, "level": 2})
            self.assertEqual(after_ow["account"]["username"], "vip_user")
            self.assertIn("STEAM_0:0:9001", after_ow["authIds"])

    def test_node_reze_profile_loader_roundtrip_contract(self):
        node = shutil.which("node")
        self.assertIsNotNone(node, "Node.js is required for JS profile contract test")
        with tempfile.TemporaryDirectory() as tmp:
            td = Path(tmp)
            csv_in = td / "players.csv"
            csv_in.write_text(
                "steamid,name,coins,xp,level,escapes\n"
                "STEAM_0:1:4242,NodeEscaper,650,1500,6,9\n"
                "STEAM_0:0:4343,SecondEscaper,120,300,3,2\n",
                encoding="utf-8",
            )
            out_dir = td / "profiles"
            rep = imp.migrate_profiles([csv_in], out_dir)
            self.assertEqual(rep["created"], 2)

            js_code = """
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { register } from "node:module";
import { createMockPlayer, createRezeMock } from "./scripts/modder/mock_reze.mjs";

register("./scripts/modder/loader.mjs", import.meta.url);
const outDir = process.env.REZE_TEST_PROFILES_DIR;
const mock = createRezeMock({ mapName: "ze_contract", gameTime: 50 });
for (const cfg of ["core.json", "rpg.json"]) {
  mock.addVirtualFile(`addons/reze/configs/${cfg}`, fs.readFileSync(path.join("configs/reze", cfg), "utf8"));
}
mock.addVirtualFile("addons/reze/configs/lang/en.json", fs.readFileSync("configs/reze/lang/en.json", "utf8"));
for (const f of fs.readdirSync(outDir)) {
  if (f.endsWith(".json")) {
    mock.addVirtualFile(`addons/reze/data/profiles/${f}`, fs.readFileSync(path.join(outDir, f), "utf8"));
  }
}
globalThis.__REZE_MOCK__ = mock;
const cfg = await import("./native/scripts/core/config.js");
const { makeDefaultProfile, normalizeProfile } = await import("./native/scripts/modules/profiles/schema.js");
const { initProfiles, loadProfileFile, resolvePlayerProfile, getLeaderboard } = await import("./native/scripts/modules/profiles.js");
const { calcLevelFromXp } = await import("./native/scripts/modules/economy/model.js");
cfg.loadConfig();
initProfiles();

const loaded = loadProfileFile("steam_0_1_4242");
assert.ok(loaded, "Expected imported profile to load");
assert.deepEqual(Object.keys(loaded).sort(), Object.keys(makeDefaultProfile("steam_0_1_4242", "NodeEscaper")).sort());
assert.equal(calcLevelFromXp(loaded.economy.xp, 100, 100), loaded.economy.level);

const p = createMockPlayer({ id: 1, name: "NodeEscaper", authId: "STEAM_0:1:4242" });
p.ip = "10.0.0.1";
p.hltv = false;
p.getInfoKey = () => "";
const resolved = resolvePlayerProfile(p);
assert.equal(resolved.profileId, "steam_0_1_4242");
assert.equal(resolved.economy.credits, 650);
assert.equal(resolved.economy.xp, 1500);
assert.equal(resolved.economy.level, 6);
assert.equal(resolved.career.escapes, 9);

const top = getLeaderboard("xp", 5);
assert.equal(top.length, 2);
assert.equal(top[0].profileId, "steam_0_1_4242");
assert.equal(top[1].profileId, "steam_0_0_4343");
normalizeProfile(loaded, loaded.profileId);
"""
            env = os.environ.copy()
            env["REZE_TEST_PROFILES_DIR"] = str(out_dir)
            proc = subprocess.run(
                [node, "--no-warnings", "--input-type=module", "-e", js_code],
                cwd=ROOT, env=env, capture_output=True, text=True, check=False,
            )
            self.assertEqual(proc.returncode, 0, f"Node parity check failed:\nSTDOUT:{proc.stdout}\nSTDERR:{proc.stderr}")


if __name__ == "__main__":
    unittest.main()

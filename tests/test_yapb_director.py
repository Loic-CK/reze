from pathlib import Path
import json
import shutil
import subprocess
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))
import install_assets as ia  # noqa: E402


class YapbDirectorTest(unittest.TestCase):
    def test_native_mask_limits_stuck_recovery(self):
        # Expose the fixture's bot API in memory so the real hazards loop sees changing ownership.
        fixture = (ROOT / "tests/yapb_director_fixture.mjs").read_text(encoding="utf-8")
        script = fixture.replace("    source,", "    source, bots,", 1) + """
            import assert from "node:assert/strict";
            const f = await fixture({stateOverrides: {1: {stuckTime: 9}, 2: {stuckTime: 9}}});
            const brain = {active: true};
            f.bots.brainStatus = () => brain;
            f.emit("tick_1hz"); // Legacy hosts control every bot.
            brain.controlledMask = 3;
            f.emit("tick_1hz");
            assert.deepEqual(f.unstucks, []);
            brain.controlledMask = 1;
            f.players[1].alive = false;
            f.emit("tick_1hz");
            assert.deepEqual(f.unstucks, []);
            f.players[1].alive = true;
            f.emit("tick_1hz");
            assert.deepEqual(f.unstucks, [2]);
            assert.equal(f.source.namespace.getStatus().brain.controlledMask, 1);
        """
        result = subprocess.run(
            ["node", "--experimental-vm-modules", "--input-type=module"], input=script,
            cwd=ROOT / "tests", capture_output=True, text=True, timeout=30,
        )
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)

    def test_yapb_director_contract(self):
        node = shutil.which("node")
        self.assertIsNotNone(node, "Node.js is required for YaPB director tests")
        result = subprocess.run(
            [node, "--no-warnings", "--experimental-vm-modules", "tests/yapb_director_test.mjs"],
            cwd=ROOT,
            capture_output=True,
            text=True,
            timeout=30,
        )
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("PASS: YaPB director", result.stdout)

    def test_yapb_combat_safety_contract(self):
        node = shutil.which("node")
        self.assertIsNotNone(node, "Node.js is required for YaPB combat safety tests")
        result = subprocess.run(
            [node, "--no-warnings", "--experimental-vm-modules", "tests/yapb_combat_safety_test.mjs"],
            cwd=ROOT,
            capture_output=True,
            text=True,
            timeout=30,
        )
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("PASS: YaPB combat safety", result.stdout)

    def test_yapb_navigation_contract(self):
        node = shutil.which("node")
        self.assertIsNotNone(node, "Node.js is required for YaPB navigation tests")
        result = subprocess.run(
            [node, "--no-warnings", "--experimental-vm-modules", "tests/yapb_navigation_test.mjs"],
            cwd=ROOT,
            capture_output=True,
            text=True,
            timeout=30,
        )
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("PASS: YaPB navigation", result.stdout)

    def test_yapb_perch_bypass_contract(self):
        node = shutil.which("node")
        self.assertIsNotNone(node, "Node.js is required for YaPB perch bypass tests")
        result = subprocess.run(
            [node, "--no-warnings", "--experimental-vm-modules", "tests/yapb_perch_bypass_test.mjs"],
            cwd=ROOT,
            capture_output=True,
            text=True,
            timeout=30,
        )
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("PASS: YaPB zombie inaccessible-perch bypass", result.stdout)

    def test_yapb_breakable_barrier_contract(self):
        node = shutil.which("node")
        self.assertIsNotNone(node, "Node.js is required for YaPB breakable barrier tests")
        result = subprocess.run(
            [node, "--no-warnings", "--experimental-vm-modules", "tests/yapb_breakable_barrier_test.mjs"],
            cwd=ROOT,
            capture_output=True,
            text=True,
            timeout=30,
        )
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("PASS: YaPB blocking breakable barrier", result.stdout)

    def test_yapb_narrow_beam_contract(self):
        node = shutil.which("node")
        self.assertIsNotNone(node, "Node.js is required for YaPB narrow beam tests")
        result = subprocess.run(
            [node, "--no-warnings", "--experimental-vm-modules", "tests/yapb_narrow_beam_test.mjs"],
            cwd=ROOT,
            capture_output=True,
            text=True,
            timeout=30,
        )
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("PASS: YaPB narrow beam and pipe walker", result.stdout)

    def test_yapb_runtime_config_contract(self):
        with tempfile.TemporaryDirectory() as tmp:
            cfg = Path(tmp) / "yapb.cfg"
            cfg.write_text(
                'yb_quota "8"\n'
                'yb_join_after_player "1"\n'
                'yb_show_latency "2"\n'
                'yb_show_avatars "1"\n',
                encoding="utf-8",
            )
            ia.patch_yapb_cfg(str(cfg), preserve_quota=True)
            text = cfg.read_text(encoding="utf-8")
        self.assertIn('yb_quota "8"', text)
        self.assertIn('yb_join_after_player "1"', text)
        self.assertNotIn('yb_show_latency "2"', text)
        for expected in (
            'yb_preferred_personality "rusher"',
            'yb_difficulty "3"',
            'yb_difficulty_auto "0"',
            'yb_difficulty_lock "0"',
            'yb_dont_shoot "0"',
            'yb_ignore_enemies "0"',
            'yb_ignore_enemies_after_spawn_time "0"',
            'yb_stab_close_enemies "1"',
            'yb_has_team_semiclip "1"',
            'yb_botbuy "0"',
            'yb_economics_rounds "0"',
            'yb_radio_mode "0"',
            'yb_check_darkness "0"',
            'yb_path_astar_post_smooth "0"',
            'yb_breakable_health_limit "500.0"',
            'yb_freeze_bots "0"',
            'yb_show_latency "1"',
            'yb_show_avatars "0"',
        ):
            self.assertIn(expected, text)

    def test_bots_seeding_config_and_schema_contract(self):
        bots_cfg = json.loads((ROOT / "configs/reze/bots.json").read_text(encoding="utf-8"))
        seeding = bots_cfg.get("seeding")
        self.assertIsInstance(seeding, dict)
        self.assertEqual(seeding.get("preset"), "transparent_dead_hour")
        self.assertIs(seeding.get("join_after_player"), False)
        self.assertIs(seeding.get("transparent_bot_tag"), True)
        self.assertIs(seeding.get("forbid_fake_ping"), True)
        self.assertEqual(seeding.get("name_prefix"), "")

        bots_schema = json.loads((ROOT / "configs/schemas/bots.schema.json").read_text(encoding="utf-8"))
        seeding_props = bots_schema["properties"]["seeding"]["properties"]
        self.assertEqual(
            seeding_props["preset"]["enum"],
            ["transparent_dead_hour", "human_triggered", "off"],
        )
        self.assertEqual(seeding_props["forbid_fake_ping"]["type"], "boolean")
        self.assertEqual(seeding_props["transparent_bot_tag"]["type"], "boolean")
        self.assertEqual(seeding_props["join_after_player"]["type"], "boolean")
        self.assertEqual(seeding_props["name_prefix"]["type"], "string")


if __name__ == "__main__":
    unittest.main()

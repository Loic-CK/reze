from pathlib import Path
import shutil
import subprocess
import unittest

ROOT = Path(__file__).resolve().parents[1]

NODE_SUITES = {
    "bot_brain_runtime_test.mjs": "PASS: bot brain runtime",
    "boss_ai_targeting_test.mjs": "PASS: Boss AI targeting",
    "boss_test_mode_test.mjs": "PASS: boss testMode isolation",
    "bosses_zones_runtime_test.mjs": "PASS: bosses_zones_runtime",
    "core_no_zombie_respawn_test.mjs": (
        "PASS: Zombie respawn completely removed across config, core, and round lifecycle"
    ),
    "custom_weapons_test.mjs": "PASS: Custom Weapons, Alt-Fire & Skins",
    "director_core_test.mjs": "PASS: director_core",
    "escape_controller_test.mjs": "PASS: escape victory",
    "ez_compat_events_test.mjs": "PASS: ez_compat_events",
    "lasers_lifecycle_test.mjs": "lasers_lifecycle_test: ALL PASS",
    "lifecycle_cleanup_ratchet_test.mjs": "Lifecycle cleanup OK for 12 modules",
    "profiles_auth_runtime_test.mjs": "PASS: profiles_auth_runtime",
    "rpg_menu_lifecycle_test.mjs": "PASS: rpg_menu_lifecycle",
    "rpg_web_bridge_js_test.mjs": "PASS: rpg_web_bridge_js",
    "startup_diagnostics_console_test.mjs": "PASS: startup_diagnostics_console",
    "startup_diagnostics_test.mjs": "PASS: startup_diagnostics",
}

DEFAULT_FLAGS = ("--no-warnings", "--experimental-vm-modules")
FLAG_OVERRIDES = {
    "core_no_zombie_respawn_test.mjs": ("--no-warnings",),
    "custom_weapons_test.mjs": ("--no-warnings",),
    "escape_controller_test.mjs": (),
}

HYBRID_OWNED_MJS = {
    "discord_bridge_test.mjs",  # test_discord_bridge.py
    "discord_inbox_v2_test.mjs",  # test_discord_bot_v2.py
    "discord_link_inbox_test.mjs",  # test_discord_bridge.py
    "ez_compat_lifecycle_test.mjs",  # test_ez_compat.py
    "i18n_test.mjs",  # test_i18n.py
    "nextclient_security_test.mjs",  # test_nextclient.py
    "nextclient_test.mjs",  # test_nextclient.py
    "retention_test.mjs",  # test_retention.py
    "stripper_test.mjs",  # test_stripper.py
    "yapb_breakable_barrier_test.mjs",  # test_yapb_director.py
    "yapb_combat_safety_test.mjs",  # test_yapb_director.py
    "yapb_director_test.mjs",  # test_yapb_director.py
    "yapb_map_hazards_test.mjs",  # test_bot_map_hazards.py
    "yapb_narrow_beam_test.mjs",  # test_yapb_director.py
    "yapb_navigation_test.mjs",  # test_yapb_director.py
    "yapb_perch_bypass_test.mjs",  # test_yapb_director.py
    "yapb_vehicle_boarding_test.mjs",  # test_bot_vehicles.py
}


class NodeSuitesTest(unittest.TestCase):
    def test_all_mjs_suites_are_registered_once(self):
        suites = {path.name for path in (ROOT / "tests").glob("*_test.mjs")}
        self.assertFalse(NODE_SUITES.keys() & HYBRID_OWNED_MJS)
        self.assertSetEqual(suites, NODE_SUITES.keys() | HYBRID_OWNED_MJS)


def make_suite_test(filename, marker):
    def run_suite(self):
        node = shutil.which("node")
        self.assertIsNotNone(node, f"Node.js is required for {filename}")
        flags = FLAG_OVERRIDES.get(filename, DEFAULT_FLAGS)
        result = subprocess.run(
            [node, *flags, f"tests/{filename}"],
            cwd=ROOT,
            capture_output=True,
            text=True,
            timeout=None if filename == "lifecycle_cleanup_ratchet_test.mjs" else 30,
        )
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn(marker, result.stdout)

    run_suite.__name__ = f"test_{Path(filename).stem}"
    return run_suite


for filename, marker in NODE_SUITES.items():
    method = make_suite_test(filename, marker)
    setattr(NodeSuitesTest, method.__name__, method)


if __name__ == "__main__":
    unittest.main()

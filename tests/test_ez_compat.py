#!/usr/bin/env python3
"""Unit and ABI verification tests for Escapers-Zone Zombie Escape compatibility."""

import json
import os
import re
import subprocess
import sys
import tempfile
import unittest

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
NATIVE_DIR = os.path.join(REPO_ROOT, "native")
BUILD_DIR = os.path.join(REPO_ROOT, "build", "native")
EZ_HOST_CPP = os.path.join(NATIVE_DIR, "src", "bridge", "ez_compat_host.cpp")
EZ_TEST_CPP = os.path.join(REPO_ROOT, "tests", "ez_compat_host_test.cpp")
EZ_AMXX_SO = os.path.join(BUILD_DIR, "reze_ez_amxx_i386.so")
REZE_MM_SO = os.path.join(BUILD_DIR, "reze_mm_i386.so")

REQUIRED_NATIVES = {
    # ze_core.inc
    "ze_is_user_zombie", "ze_set_user_human", "ze_set_user_zombie",
    "ze_is_last_human", "ze_is_last_zombie", "ze_force_set_user_human",
    "ze_force_set_user_zombie", "ze_set_user_speed", "ze_reset_user_speed",
    "ze_set_zombie_knockback", "ze_get_zombie_knockback", "ze_add_user_frags",
    "ze_add_user_deaths", "ze_res_ambience_register", "ze_res_ambience_play",
    "ze_res_ambx_register", "ze_res_ambx_play", "ze_res_menu_sound",
    "ze_get_user_coins", "ze_set_user_coins", "ze_show_coins_message",
    "ze_user_in_frost", "ze_set_user_frost", "ze_set_user_frost_ex",
    "ze_user_in_fire", "ze_set_user_fire", "ze_set_user_fire_ex",
    "ze_hud_info_set", "ze_round_end", "ze_is_zombie_frozen",
    # ze_items_manager.inc
    "ze_item_register", "ze_register_item", "ze_item_register_ex",
    "ze_item_get_name", "ze_item_get_cost", "ze_item_get_limit",
    "ze_item_get_level", "ze_item_get_glimit", "ze_item_get_num_pur",
    "ze_item_get_index", "ze_item_add_text", "ze_item_force_buy",
    "ze_item_is_valid", "ze_item_set_name", "ze_item_set_cost",
    "ze_item_set_limit", "ze_item_set_level", "ze_item_set_glimit",
    "ze_item_set_num_pur", "ze_item_show_menu",
    # ze_levels.inc
    "ze_get_user_xp", "ze_set_user_xp", "ze_get_user_level",
    "ze_set_user_level", "ze_get_user_maxxp", "ze_set_user_maxxp",
    "ze_get_user_rank",
    # ze_class_human.inc (+ ze_hclass_set_armor from .sma)
    "ze_hclass_register", "ze_hclass_get_current", "ze_hclass_get_next",
    "ze_hclass_is_valid", "ze_hclass_get_name", "ze_hclass_get_desc",
    "ze_hclass_get_model", "ze_hclass_get_health", "ze_hclass_get_armor",
    "ze_hclass_is_speed_factor", "ze_hclass_get_speed", "ze_hclass_get_gravity",
    "ze_hclass_get_level", "ze_hclass_get_index", "ze_hclass_set_current",
    "ze_hclass_set_next", "ze_hclass_set_name", "ze_hclass_set_desc",
    "ze_hclass_set_health", "ze_hclass_set_armor", "ze_hclass_set_speed_factor",
    "ze_hclass_set_speed", "ze_hclass_set_gravity", "ze_hclass_set_level",
    "ze_hclass_add_text", "ze_hclass_show_menu",
    # ze_class_zombie.inc
    "ze_zclass_register", "ze_zclass_get_current", "ze_zclass_get_next",
    "ze_zclass_is_valid", "ze_zclass_get_name", "ze_zclass_get_desc",
    "ze_zclass_get_model", "ze_zclass_get_melee", "ze_zclass_get_health",
    "ze_zclass_get_speed", "ze_zclass_get_gravity", "ze_zclass_get_knockback",
    "ze_zclass_get_level", "ze_zclass_get_index", "ze_zclass_set_current",
    "ze_zclass_set_next", "ze_zclass_set_name", "ze_zclass_set_desc",
    "ze_zclass_set_health", "ze_zclass_set_speed", "ze_zclass_set_gravity",
    "ze_zclass_set_knockback", "ze_zclass_set_level", "ze_zclass_add_text",
    "ze_zclass_show_menu",
    # ze_class_nemesis.inc & ze_class_survivor.inc
    "ze_is_user_nemesis", "ze_set_user_nemesis", "ze_remove_user_nemesis",
    "ze_is_user_survivor", "ze_set_user_survivor", "ze_remove_user_survivor",
    # ze_gamemodes.inc
    "ze_gamemode_register", "ze_gamemode_set_default", "ze_gamemode_get_current",
    "ze_gamemode_set_next", "ze_gamemode_get_name", "ze_gamemode_get_id",
    "ze_gamemode_start", "ze_gamemode_get_count", "ze_gamemode_get_next",
    "ze_gamemode_is_valid",
    # ze_weap_models_api.inc
    "ze_set_user_view_model", "ze_set_user_weap_model",
    "ze_remove_user_view_model", "ze_remove_user_weap_model",
    # ze_weapons_menu.inc
    "ze_auto_buy_enabled", "ze_set_auto_buy", "ze_show_weapons_menu",
    # Classic Zombie Escape 1.x (zombie_escape.inc)
    "ze_get_round_number", "ze_set_human_speed_factor", "ze_reset_human_speed",
    "ze_set_zombie_speed", "ze_reset_zombie_speed", "ze_get_user_knockback",
    "ze_set_user_knockback", "ze_reset_user_knockback", "ze_set_user_gravity",
    "ze_reset_user_gravity", "ze_remove_zombie_freeze_msg", "ze_get_escape_coins",
    "ze_set_escape_coins", "ze_get_escape_leader_id", "ze_stop_mod_rendering",
    "ze_set_fire_grenade", "ze_zombie_in_fire", "ze_set_frost_grenade",
    "ze_zombie_in_forst", "ze_zombie_in_frost", "ze_zombie_in_madness",
    "ze_show_items_menu", "ze_force_buy_item", "ze_get_item_id",
    "ze_get_item_cost", "ze_add_text_to_item", "ze_get_item_limit",
    "ze_get_item_global_limit", "ze_is_valid_itemid", "ze_get_item_name",
    "ze_set_item_level", "ze_get_item_level", "ze_set_item_vip",
    "ze_get_item_vip", "ze_show_weapon_menu", "ze_is_auto_buy_enabled",
    "ze_disable_auto_buy", "ze_set_starting_sounds", "ze_is_starting_sounds_enabled",
    "ze_set_ambiance_sounds", "ze_is_ambiance_sounds_enabled",
    # Classic cs_weap_models_api.inc
    "cs_set_player_view_model", "cs_set_player_weap_model",
    "cs_reset_player_view_model", "cs_reset_player_weap_model",
    # Classic ze_vip.inc / ze_multijump.inc / ze_parachute.inc
    "ze_get_vip_flags", "ze_set_vip_flags",
    "ze_give_user_multijump", "ze_remove_user_multijump",
    "ze_give_user_parachute", "ze_remove_user_parachute",
}

REQUIRED_FORWARDS = {
    "ze_game_started_pre", "ze_game_started",
    "ze_user_humanized_pre", "ze_user_humanized",
    "ze_user_infected_pre", "ze_user_infected", "ze_user_infected_ex",
    "ze_user_spawn_post", "ze_user_killed_post",
    "ze_user_last_human", "ze_user_last_zombie",
    "ze_user_authorized", "ze_user_namechanged", "ze_user_disconnected",
    "ze_roundend",
    "ze_frost_freeze_start", "ze_frost_freeze_end",
    "ze_fire_burn_start", "ze_fire_burn_end",
    "ze_res_fw_zombie_sound", "ze_zombie_appear", "ze_zombie_release",
    "ze_grenade_exploded", "ze_take_knockback",
    "ze_select_item_pre", "ze_select_item_post",
    "ze_select_hclass_pre", "ze_select_hclass_post",
    "ze_select_zclass_pre", "ze_select_zclass_post",
    "ze_gamemode_chosen_pre", "ze_gamemode_chosen",
    # Classic ZE 1.x forwards
    "ze_fire_pre", "ze_frost_pre", "ze_frost_unfreeze", "ze_player_disconnect",
}


class EzCompatTest(unittest.TestCase):
    def _require_native_binaries(self):
        """CI gate: REZE_REQUIRE_NATIVE_BINARIES=1 turns missing .so files into
        hard failures instead of silent skips, so ABI checks actually execute."""
        if os.environ.get("REZE_REQUIRE_NATIVE_BINARIES") != "1":
            return
        missing = [p for p in (EZ_AMXX_SO, REZE_MM_SO) if not os.path.isfile(p)]
        if missing:
            self.fail(
                "REZE_REQUIRE_NATIVE_BINARIES=1 but native binaries are missing: %s "
                "(build them first, e.g. ./scripts/deploy.sh --build-native --clean)"
                % ", ".join(missing)
            )

    def test_all_escapers_zone_natives_registered(self):
        found = set()
        for fn in ("natives_core.cpp", "natives_items.cpp", "natives_classes.cpp", "natives_legacy.cpp"):
            path = os.path.join(NATIVE_DIR, "ez_compat", fn)
            with open(path, "r", encoding="utf-8") as fh:
                src = fh.read()
            found.update(re.findall(r'\{"((?:ze|cs)_[a-zA-Z0-9_]+)"\s*,', src))
        missing = REQUIRED_NATIVES - found
        self.assertEqual(missing, set(), f"Missing Escapers-Zone natives: {sorted(missing)}")

    def test_all_escapers_zone_forwards_registered(self):
        path = os.path.join(NATIVE_DIR, "ez_compat", "forwards.cpp")
        with open(path, "r", encoding="utf-8") as fh:
            src = fh.read()
        found = set(re.findall(r'reg\("(ze_[a-zA-Z0-9_]+)"', src))
        missing = REQUIRED_FORWARDS - found
        self.assertEqual(missing, set(), f"Missing Escapers-Zone forwards: {sorted(missing)}")

    def test_config_section_present_and_valid(self):
        with open(os.path.join(REPO_ROOT, "configs", "reze", "core.json"), "r", encoding="utf-8") as fh:
            cfg = json.load(fh)
        self.assertIn("ez_compat", cfg)
        sec = cfg["ez_compat"]
        self.assertIsInstance(sec["enabled"], bool)
        self.assertIsInstance(sec["sync_coins_to_credits"], bool)
        self.assertIsInstance(sec["sync_levels_to_economy"], bool)
        self.assertIsInstance(sec["expose_items_in_shop"], bool)
        self.assertTrue(isinstance(sec["ranks"], list) and len(sec["ranks"]) > 0)

    def test_xvars_companion_plugin_has_all_xvars(self):
        with open(os.path.join(REPO_ROOT, "configs", "amxx", "reze_ez_xvars.sma"), "r", encoding="utf-8") as fh:
            src = fh.read()
        for xvar in (
            "x_iRoundNum", "x_iRoundTime", "x_bFixSpawn", "x_bGameStarted",
            "x_bGameChosen", "x_bRespawnAsZombie", "x_bUpdateAvailable",
            "x_bBlockInfectEff", "x_i3DSkyEnt", "x_bFreezeZombie",
            "x_bWeaponsDisabled", "x_iMaxItems", "x_bItemsDisabled", "x_iNumGames",
        ):
            self.assertIn(f"public {xvar}", src)

    def test_cpp_host_and_amxx_module_abi(self):
        if sys.platform == "darwin":
            self.skipTest("32-bit Linux AMXX ABI binaries are validated by mac-dev cross-build")
        self._require_native_binaries()
        with tempfile.TemporaryDirectory() as tmp:
            exe = os.path.join(tmp, "ez_compat_host_test")
            cmd = [
                "g++", "-m32", "-std=c++20", "-Wall", "-Wextra", "-rdynamic",
                "-I", os.path.join(NATIVE_DIR, "src"),
                "-I", NATIVE_DIR,
                EZ_TEST_CPP, EZ_HOST_CPP,
                "-ldl", "-o", exe,
            ]
            res = subprocess.run(cmd, capture_output=True, text=True)
            self.assertEqual(res.returncode, 0, f"Compile failed:\n{res.stdout}\n{res.stderr}")

            args = [exe]
            if os.path.isfile(EZ_AMXX_SO):
                args.append(EZ_AMXX_SO)
            run = subprocess.run(args, capture_output=True, text=True)
            self.assertEqual(run.returncode, 0, f"Test binary failed:\n{run.stdout}\n{run.stderr}")
            self.assertIn("ALL PASS", run.stdout)

    def test_built_shared_libraries_export_abi_symbols(self):
        self._require_native_binaries()
        if not (os.path.isfile(REZE_MM_SO) and os.path.isfile(EZ_AMXX_SO)):
            self.skipTest("Native .so binaries not built yet")
        mm_syms = subprocess.check_output(["nm", "-D", "--defined-only", REZE_MM_SO], text=True)
        self.assertIn("Reze_GetEzCompatHost", mm_syms)
        ez_syms = subprocess.check_output(["nm", "-D", "--defined-only", EZ_AMXX_SO], text=True)
        for sym in (
            "AMXX_Query", "AMXX_CheckGame", "AMXX_Attach", "AMXX_Detach",
            "AMXX_PluginsLoaded", "AMXX_PluginsUnloading", "AMXX_PluginsUnloaded",
        ):
            self.assertIn(sym, ez_syms)

    def test_js_lifecycle_roundtrip(self):
        test_mjs = os.path.join(REPO_ROOT, "tests", "ez_compat_lifecycle_test.mjs")
        res = subprocess.run(
            ["node", "--no-warnings", "--experimental-vm-modules", test_mjs],
            cwd=REPO_ROOT,
            capture_output=True,
            text=True,
        )
        self.assertEqual(res.returncode, 0, f"{res.stdout}\n{res.stderr}")
        self.assertIn("ALL PASS", res.stdout)


if __name__ == "__main__":
    unittest.main()

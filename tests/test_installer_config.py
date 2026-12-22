#!/usr/bin/env python3
"""Unit tests for installer cstrike configuration, plugins.ini, and YaPB setup."""

import os
import stat
import sys
import tempfile
import unittest
from unittest import mock

TESTS_DIR = os.path.dirname(os.path.abspath(__file__))
if TESTS_DIR not in sys.path:
    sys.path.insert(0, TESTS_DIR)

from test_installer import REPO_ROOT, ia, make_fake_bsp  # noqa: E402


class InstallerConfigTest(unittest.TestCase):
    def test_configure_cstrike_idempotency_and_modes(self):
        with tempfile.TemporaryDirectory() as tmp:
            hlds_dir = os.path.join(tmp, "hlds")
            cstrike_dir = os.path.join(hlds_dir, "cstrike")
            os.makedirs(os.path.join(cstrike_dir, "maps"), exist_ok=True)
            with open(os.path.join(cstrike_dir, "liblist.gam"), "w", encoding="utf-8") as fh:
                fh.write('game "Counter-Strike"\ngamedll_linux "dlls/cs.so"\n')
            for map_name in ia.REQUIRED_MAPS:
                with open(os.path.join(cstrike_dir, f"maps/{map_name}.bsp"), "wb") as fh:
                    fh.write(make_fake_bsp())

            # AMXX modules.ini uncommenting
            amxx_cfg = os.path.join(cstrike_dir, "addons/amxmodx/configs")
            os.makedirs(amxx_cfg, exist_ok=True)
            modules_ini = os.path.join(amxx_cfg, "modules.ini")
            with open(modules_ini, "w", encoding="utf-8") as fh:
                fh.write(";reapi\n;fun\n")
            ia.ensure_amxx_module_enabled(modules_ini, "reapi")
            ia.ensure_amxx_module_enabled(modules_ini, "reapi")
            with open(modules_ini, "r", encoding="utf-8") as fh:
                lines = [ln for ln in fh.read().splitlines() if "reapi" in ln]
            self.assertEqual(lines, ["reapi"])

            rc = ia.main([
                "configure-cstrike",
                "--repo-root", REPO_ROOT,
                "--hlds-dir", hlds_dir,
                "--admin-steamid", "STEAM_0:1:424242",
                "--public-ip", "10.20.30.40",
            ])
            self.assertEqual(rc, 0)

            with open(os.path.join(hlds_dir, "steam_appid.txt"), encoding="utf-8") as fh:
                self.assertEqual(fh.read().strip(), "10")

            with open(os.path.join(cstrike_dir, "liblist.gam"), encoding="utf-8") as fh:
                liblist = fh.read()
            self.assertIn('gamedll_linux "addons/metamod/metamod_i386.so"', liblist)
            self.assertIn('edicts\t"1800"', liblist)

            with open(os.path.join(cstrike_dir, "addons/metamod/plugins.ini"), encoding="utf-8") as fh:
                plugins_ini = fh.read()
            self.assertIn("addons/reze/dlls/reze_mm_i386.so", plugins_ini)
            self.assertIn("addons/amxmodx/dlls/amxmodx_mm_i386.so", plugins_ini)
            self.assertIn("addons/yapb/bin/yapb.so", plugins_ini)

            server_cfg = os.path.join(cstrike_dir, "server.cfg")
            mode = stat.S_IMODE(os.stat(server_cfg).st_mode)
            self.assertEqual(mode, 0o600)
            with open(server_cfg, encoding="utf-8") as fh:
                cfg_text = fh.read()
            self.assertIn('sv_downloadurl "http://10.20.30.40:8080/cstrike/"', cfg_text)
            self.assertIn('reze_native_standalone "1"', cfg_text)

            # Custom edit to server.cfg must survive a second run without --force-configs
            with open(server_cfg, "a", encoding="utf-8") as fh:
                fh.write("// operator-custom-marker\n")

            rc = ia.main([
                "configure-cstrike",
                "--repo-root", REPO_ROOT,
                "--hlds-dir", hlds_dir,
                "--admin-steamid", "STEAM_0:1:424242",
            ])
            self.assertEqual(rc, 0)

            with open(server_cfg, encoding="utf-8") as fh:
                self.assertIn("// operator-custom-marker", fh.read())

            users_ini = os.path.join(cstrike_dir, "addons/reze/configs/users.ini")
            self.assertEqual(stat.S_IMODE(os.stat(users_ini).st_mode), 0o600)
            with open(users_ini, encoding="utf-8") as fh:
                steam_hits = [ln for ln in fh.read().splitlines() if "STEAM_0:1:424242" in ln]
            self.assertEqual(len(steam_hits), 1)

            with open(os.path.join(cstrike_dir, "mapcycle.txt"), encoding="utf-8") as fh:
                mc_lines = [ln.strip() for ln in fh.read().splitlines() if ln.strip()]
            for map_name in ia.REQUIRED_MAPS:
                self.assertEqual(mc_lines.count(map_name), 1)

            # --no-amxx + --force-configs switches plugins.ini and resets server.cfg
            rc = ia.main([
                "configure-cstrike",
                "--repo-root", REPO_ROOT,
                "--hlds-dir", hlds_dir,
                "--no-amxx",
                "--force-configs",
                "--public-ip", "192.168.1.99",
            ])
            self.assertEqual(rc, 0)
            with open(os.path.join(cstrike_dir, "addons/metamod/plugins.ini"), encoding="utf-8") as fh:
                plugins_native = fh.read()
            self.assertIn("amxmodx_mm_i386.so", plugins_native)
            self.assertIn("addons/yapb/bin/yapb.so", plugins_native)
            with open(server_cfg, encoding="utf-8") as fh:
                reset_cfg = fh.read()
            self.assertNotIn("// operator-custom-marker", reset_cfg)
            self.assertIn('sv_downloadurl "http://192.168.1.99:8080/cstrike/"', reset_cfg)

            # Without --public-ip, sv_downloadurl stays commented so start.sh auto-detects it
            rc = ia.main([
                "configure-cstrike",
                "--repo-root", REPO_ROOT,
                "--hlds-dir", hlds_dir,
                "--no-amxx",
                "--force-configs",
            ])
            self.assertEqual(rc, 0)
            with open(server_cfg, encoding="utf-8") as fh:
                auto_cfg = fh.read()
            self.assertIn('// sv_downloadurl "http://YOUR_PUBLIC_IP_OR_HOSTNAME:8080/cstrike/"', auto_cfg)
            self.assertFalse(
                any(
                    ln.lstrip().startswith("sv_downloadurl ")
                    for ln in auto_cfg.splitlines()
                ),
                "server.cfg without --public-ip must not hardcode an uncommented sv_downloadurl",
            )

            # Invalid SteamID rejected
            with self.assertRaises(ValueError):
                ia.ensure_admin_steamid(users_ini, "not_a_steamid")

    def test_configure_cstrike_without_admin_steamid_ships_no_active_users(self):
        # Fresh installs must never ship active backdoor admin accounts: the
        # users.ini copied from configs/users.ini.example must contain zero
        # uncommented entries unless --admin-steamid is passed.
        with tempfile.TemporaryDirectory() as tmp:
            hlds_dir = os.path.join(tmp, "hlds")
            cstrike_dir = os.path.join(hlds_dir, "cstrike")
            os.makedirs(cstrike_dir, exist_ok=True)

            rc = ia.main([
                "configure-cstrike",
                "--repo-root", REPO_ROOT,
                "--hlds-dir", hlds_dir,
                "--no-amxx",
            ])
            self.assertEqual(rc, 0)

            users_ini = os.path.join(cstrike_dir, "addons/reze/configs/users.ini")
            self.assertTrue(os.path.isfile(users_ini))
            self.assertEqual(stat.S_IMODE(os.stat(users_ini).st_mode), 0o600)
            with open(os.path.join(REPO_ROOT, "VERSION"), encoding="utf-8") as fh:
                self.assertEqual(ia.USER_AGENT, f"reze-installer/{fh.read().strip()}")
            with open(users_ini, encoding="utf-8") as fh:
                active = [
                    ln.strip()
                    for ln in fh.read().splitlines()
                    if ln.strip() and not ln.strip().startswith((";", "//", "#"))
                ]
            self.assertEqual(active, [])

    def test_yapb_stack_default_opt_out_and_existing_config_preservation(self):
        for with_yapb in (False, True):
            with self.subTest(with_yapb=with_yapb), tempfile.TemporaryDirectory() as tmp:
                cfg = os.path.join(tmp, "hlds/cstrike/addons/yapb/conf/yapb.cfg")
                os.makedirs(os.path.dirname(cfg))
                with open(cfg, "w", encoding="utf-8") as fh:
                    fh.write('yb_quota "8"\n')
                args = ["install-stack", "--hlds-dir", os.path.join(tmp, "hlds"),
                        "--cache-dir", os.path.join(tmp, "cache"), "--no-amxx"]
                if with_yapb:
                    args.append("--with-yapb")
                else:
                    args.append("--no-yapb")
                with mock.patch.object(ia, "download_file", return_value=True) as download, \
                     mock.patch.object(ia, "safe_extract_zip"), \
                     mock.patch.object(ia, "safe_extract_tar") as extract:
                    self.assertEqual(ia.main(args), 0)
                urls = [call.args[0] for call in download.call_args_list]
                self.assertEqual(ia.STACK_ARTIFACTS["yapb"]["url"] in urls, with_yapb)
                with open(cfg, encoding="utf-8") as fh:
                    self.assertEqual(fh.read(), 'yb_quota "8"\n')
                if with_yapb:
                    self.assertTrue(extract.call_args.kwargs["skip_fn"]("addons/yapb/conf/yapb.cfg"))
                else:
                    extract.assert_not_called()

        with tempfile.TemporaryDirectory() as tmp, \
             mock.patch.object(ia, "download_file", return_value=True) as download, \
             mock.patch.object(ia, "safe_extract_zip"), \
             mock.patch.object(ia, "safe_extract_tar"):
            self.assertEqual(ia.main([
                "install-stack", "--hlds-dir", os.path.join(tmp, "hlds"),
                "--cache-dir", os.path.join(tmp, "cache"), "--no-amxx",
            ]), 0)
        self.assertIn(
            ia.STACK_ARTIFACTS["yapb"]["url"],
            [call.args[0] for call in download.call_args_list],
        )

    def test_yapb_custom_cfg_enables_reze_zombie_detection(self):
        with tempfile.TemporaryDirectory() as tmp:
            custom = os.path.join(tmp, "custom.cfg")
            with open(custom, "w", encoding="utf-8") as fh:
                fh.write(
                    "Mods {\n"
                    "  ZMDetectCvar = zp_delay,zp_on\n"
                    "  CustomCSDMSpawnPoint = view_spawn\n"
                    "}\n"
                )
            ia.patch_yapb_custom_cfg(custom)
            ia.patch_yapb_custom_cfg(custom)
            with open(custom, encoding="utf-8") as fh:
                text = fh.read()
            self.assertEqual(
                text.count("reze_native_standalone"), 1
            )
            self.assertEqual(text.count("UnlockThinkFPS"), 1)
            self.assertIn(
                "ZMDetectCvar = zp_delay,zp_on,reze_native_standalone",
                text,
            )
            self.assertIn("UnlockThinkFPS = yes", text)
            self.assertIn("CustomCSDMSpawnPoint = view_spawn", text)

    def test_yapb_custom_cfg_upgrades_legacy_version_to_4_8(self):
        with tempfile.TemporaryDirectory() as tmp:
            legacy = os.path.join(tmp, "custom_legacy.cfg")
            with open(legacy, "w", encoding="utf-8") as fh:
                fh.write(
                    "; @package: YaPB\n"
                    "; @version: 4.4\n"
                    "ZMDetectCvar = zp_delay,zp_on\n"
                )
            ia.patch_yapb_custom_cfg(legacy)
            with open(legacy, encoding="utf-8") as fh:
                upgraded = fh.read()
            self.assertIn("; @version: 4.8", upgraded)
            self.assertNotIn("@version: 4.4", upgraded)
            self.assertIn("reze_native_standalone", upgraded)
            self.assertIn("UnlockThinkFPS = yes", upgraded)

            current = os.path.join(tmp, "custom_v48.cfg")
            with open(current, "w", encoding="utf-8") as fh:
                fh.write(
                    "// @package: YaPB\n"
                    "// @version: 4.8\n"
                    "Mods {\n"
                    "  ZMDetectCvar = zp_delay,zp_on,reze_native_standalone\n"
                    "}\n"
                    "Features {\n"
                    "  UnlockThinkFPS = yes\n"
                    "}\n"
                )
            with open(current, encoding="utf-8") as fh:
                before = fh.read()
            ia.patch_yapb_custom_cfg(current)
            with open(current, encoding="utf-8") as fh:
                self.assertEqual(fh.read(), before)

    def test_fresh_yapb_cfg_uses_fifteen_player_baseline(self):
        with tempfile.TemporaryDirectory() as tmp:
            cfg = os.path.join(tmp, "yapb.cfg")
            with open(cfg, "w", encoding="utf-8") as fh:
                fh.write(
                    'yb_quota "0"\n'
                    'yb_join_after_player "1"\n'
                    'yb_freeze_bots "1"\n'
                    'yb_show_latency "2"\n'
                    'yb_show_avatars "1"\n'
                )
            ia.patch_yapb_cfg(cfg)
            with open(cfg, encoding="utf-8") as fh:
                text = fh.read()
            self.assertNotIn('yb_show_latency "2"', text)
            for expected in (
                'yb_quota "15"', 'yb_join_after_player "0"',
                'yb_user_follow_percent "0"', 'yb_user_max_followers "0"',
                'yb_preferred_personality "rusher"', 'yb_camping_allowed "0"',
                'yb_walking_allowed "0"', 'yb_think_fps "60.0"',
                'yb_botbuy "0"', 'yb_economics_rounds "0"',
                'yb_radio_mode "0"', 'yb_check_darkness "0"',
                'yb_path_astar_post_smooth "0"', 'yb_breakable_health_limit "500.0"',
                'yb_freeze_bots "0"', 'yb_show_latency "1"', 'yb_show_avatars "0"',
            ):
                self.assertIn(expected, text)

    def test_existing_plugins_are_preserved_and_yapb_entry_is_idempotent(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = os.path.join(tmp, "cstrike/addons/metamod/plugins.ini")
            os.makedirs(os.path.dirname(path))
            existing = "linux addons/operator/plugin.so\nlinux addons/yapb/bin/yapb.so\n"
            with open(path, "w", encoding="utf-8") as fh:
                fh.write(existing)
            args = ["configure-cstrike", "--repo-root", REPO_ROOT, "--hlds-dir", tmp,
                    "--public-ip", "127.0.0.1", "--no-amxx"]
            self.assertEqual(ia.main(args), 0)
            with open(path, encoding="utf-8") as fh:
                self.assertEqual(fh.read(), existing)
            self.assertEqual(ia.main(args + ["--force-configs"]), 0)
            with open(path, encoding="utf-8") as fh:
                text = fh.read()
            self.assertEqual(text.count("linux addons/yapb/bin/yapb.so"), 1)
            self.assertIn("linux addons/reze/dlls/reze_mm_i386.so", text)
            self.assertIn("linux addons/operator/plugin.so", text)
            self.assertEqual(ia.main(args + ["--force-configs", "--no-yapb"]), 0)
            with open(path, encoding="utf-8") as fh:
                text = fh.read()
            self.assertIn("linux addons/yapb/bin/yapb.so", text)
            self.assertIn("linux addons/operator/plugin.so", text)

    def test_yapb_and_graph_sources_are_immutable_and_licensed(self):
        self.assertEqual(ia.STACK_ARTIFACTS["yapb"]["version"], "4.8.1439")
        self.assertEqual(ia.STACK_ARTIFACTS["yapb"]["url"], ia.DEFAULT_YAPB_MIRROR_URL)
        self.assertNotIn(
            "/releases/download/continuous/",
            ia.STACK_ARTIFACTS["yapb"]["url"],
        )
        self.assertEqual(
            ia.STACK_ARTIFACTS["yapb"]["sha256"],
            "6d025bbeb5e714c17a92c8f8c4e088a8904da674a9e0a98acd82d977503f77ba",
        )
        self.assertEqual(
            ia.STACK_ARTIFACTS["yapb"]["source_commit"],
            "405709f38268043955c8cba8e22348e10adb0274",
        )
        graph = ia.JP4_GRAPH_ARTIFACT
        self.assertIn(graph["source_commit"], graph["url"])
        self.assertEqual(
            graph["sha256"],
            "c6cc16c9e062fe286faf52b7289b7f65f913f31a96494597f49c81047cca17df",
        )
        self.assertEqual(graph["credit"], "Ark | Mysticpawn")
        self.assertEqual(graph["license"], "CC BY-SA 4.0")

    def test_missing_yapb_release_fails_with_a_clear_error(self):
        with tempfile.TemporaryDirectory() as tmp, \
             mock.patch.object(
                 ia,
                 "download_file",
                 side_effect=[True, True, True, False],
             ), \
             mock.patch.object(ia, "safe_extract_zip"):
            with self.assertRaisesRegex(RuntimeError, "Failed to download YaPB 4.8.1439"):
                ia.main([
                    "install-stack",
                    "--hlds-dir", os.path.join(tmp, "hlds"),
                    "--cache-dir", os.path.join(tmp, "cache"),
                    "--no-amxx",
                    "--with-yapb",
                ])

    def test_configure_cstrike_lang_overlay_merges_and_validates(self):
        import json

        with tempfile.TemporaryDirectory() as tmp:
            hlds_dir = os.path.join(tmp, "hlds")
            cfg_dir = os.path.join(hlds_dir, "cstrike/addons/reze/configs")
            os.makedirs(cfg_dir, exist_ok=True)
            local_cfg = os.path.join(cfg_dir, "core.local.json")
            with open(local_cfg, "w", encoding="utf-8") as fh:
                json.dump({"server_name": "Custom"}, fh)

            rc = ia.main([
                "configure-cstrike",
                "--repo-root", REPO_ROOT,
                "--hlds-dir", hlds_dir,
                "--no-amxx",
                "--lang", "pt",
            ])
            self.assertEqual(rc, 0)
            with open(local_cfg, encoding="utf-8") as fh:
                data = json.load(fh)
            self.assertEqual(data["server_name"], "Custom")
            self.assertEqual(data["i18n"]["default_lang"], "pt")

            # Existing default_lang is preserved unless --force-configs is passed.
            rc = ia.main([
                "configure-cstrike",
                "--repo-root", REPO_ROOT,
                "--hlds-dir", hlds_dir,
                "--no-amxx",
                "--lang", "es",
            ])
            self.assertEqual(rc, 0)
            with open(local_cfg, encoding="utf-8") as fh:
                self.assertEqual(json.load(fh)["i18n"]["default_lang"], "pt")

            rc = ia.main([
                "configure-cstrike",
                "--repo-root", REPO_ROOT,
                "--hlds-dir", hlds_dir,
                "--no-amxx",
                "--lang", "es",
                "--force-configs",
            ])
            self.assertEqual(rc, 0)
            with open(local_cfg, encoding="utf-8") as fh:
                self.assertEqual(json.load(fh)["i18n"]["default_lang"], "es")

            with self.assertRaisesRegex(ValueError, "Unsupported --lang"):
                ia.main([
                    "configure-cstrike",
                    "--repo-root", REPO_ROOT,
                    "--hlds-dir", hlds_dir,
                    "--no-amxx",
                    "--lang", "de",
                ])


if __name__ == "__main__":
    unittest.main()

#!/usr/bin/env python3
"""Unit tests for installer asset validation, archive safety, and bundle packing."""

import io
import os
import sys
import tarfile
import tempfile
import unittest
import zipfile
from unittest import mock

TESTS_DIR = os.path.dirname(os.path.abspath(__file__))
if TESTS_DIR not in sys.path:
    sys.path.insert(0, TESTS_DIR)

from test_installer import ia, make_fake_bsp, make_fake_mdl  # noqa: E402


class InstallerAssetsTest(unittest.TestCase):
    def test_mdl_and_bsp_validation_and_header_patch(self):
        with tempfile.TemporaryDirectory() as tmp:
            good_mdl = os.path.join(tmp, "good.mdl")
            with open(good_mdl, "wb") as fh:
                fh.write(make_fake_mdl("old_name.mdl"))
            self.assertTrue(ia.validate_goldsrc_mdl(good_mdl))

            ia.patch_mdl_header_name(good_mdl, "reze_zm_fast.mdl")
            self.assertTrue(ia.validate_goldsrc_mdl(good_mdl))
            with open(good_mdl, "rb") as fh:
                data = fh.read()
            self.assertEqual(data[8:72].split(b"\x00", 1)[0], b"reze_zm_fast.mdl")

            bad_magic = os.path.join(tmp, "bad_magic.mdl")
            with open(bad_magic, "wb") as fh:
                fh.write(make_fake_mdl(magic=b"NOPE"))
            self.assertFalse(ia.validate_goldsrc_mdl(bad_magic))

            zero_mdl = os.path.join(tmp, "zero.mdl")
            with open(zero_mdl, "wb") as fh:
                pass
            self.assertFalse(ia.validate_goldsrc_mdl(zero_mdl))

            good_bsp = os.path.join(tmp, "ze_jurassicpark4.bsp")
            with open(good_bsp, "wb") as fh:
                fh.write(make_fake_bsp(version=30))
            self.assertTrue(ia.validate_goldsrc_bsp(good_bsp))

            bad_bsp = os.path.join(tmp, "bad.bsp")
            with open(bad_bsp, "wb") as fh:
                fh.write(make_fake_bsp(version=29))
            self.assertFalse(ia.validate_goldsrc_bsp(bad_bsp))

    def test_zip_and_tar_traversal_rejected(self):
        with tempfile.TemporaryDirectory() as tmp:
            zip_path = os.path.join(tmp, "evil.zip")
            with zipfile.ZipFile(zip_path, "w") as zf:
                zf.writestr("../../outside.txt", "pwned")
            dest = os.path.join(tmp, "out_zip")
            os.makedirs(dest)
            with self.assertRaises(ValueError):
                ia.safe_extract_zip(zip_path, dest)

            tar_path = os.path.join(tmp, "evil.tar.gz")
            with tarfile.open(tar_path, "w:gz") as tf:
                payload = b"pwned"
                ti = tarfile.TarInfo(name="../../outside.txt")
                ti.size = len(payload)
                tf.addfile(ti, io.BytesIO(payload))
            dest_tar = os.path.join(tmp, "out_tar")
            os.makedirs(dest_tar)
            with self.assertRaises(ValueError):
                ia.safe_extract_tar(tar_path, dest_tar)

            # Trailing-slash REGTYPE member (like yapb's addons/yapb/data/train/) must become a directory, not a 0-byte file
            quirky_tar = os.path.join(tmp, "quirky.tar.gz")
            with tarfile.open(quirky_tar, "w:gz") as tf:
                ti = tarfile.TarInfo(name="addons/yapb/data/train/")
                ti.type = tarfile.REGTYPE
                ti.size = 0
                tf.addfile(ti, io.BytesIO(b""))
            quirky_out = os.path.join(tmp, "quirky_out")
            os.makedirs(quirky_out)
            ia.safe_extract_tar(quirky_tar, quirky_out)
            self.assertTrue(os.path.isdir(os.path.join(quirky_out, "addons/yapb/data/train")))

    def test_asset_bundle_rejects_executable_and_config_members(self):
        for member_name in (
            "addons/metamod/dlls/evil.so",
            "addons/amxmodx/plugins/evil.amxx",
            "cstrike/server.cfg",
            "scripts/persist.py",
        ):
            with self.subTest(member=member_name), tempfile.TemporaryDirectory() as tmp:
                archive = os.path.join(tmp, "bundle.tar.gz")
                with tarfile.open(archive, "w:gz") as tf:
                    payload = b"malicious"
                    info = tarfile.TarInfo(member_name)
                    info.size = len(payload)
                    tf.addfile(info, io.BytesIO(payload))
                with self.assertRaisesRegex(RuntimeError, "Disallowed asset bundle member"):
                    ia.install_assets_from_tarball(
                        archive,
                        os.path.join(tmp, "cstrike"),
                    )

    def test_default_asset_bundle_has_pinned_digest(self):
        self.assertRegex(ia.DEFAULT_ASSETS_SHA256, r"^[0-9a-f]{64}$")

    def test_pack_and_install_assets_archive_roundtrip(self):
        with tempfile.TemporaryDirectory() as tmp:
            src_cs = os.path.join(tmp, "src/cstrike")
            for m in ia.REQUIRED_ZOMBIE_MODELS:
                p = os.path.join(src_cs, f"models/player/{m}/{m}.mdl")
                os.makedirs(os.path.dirname(p), exist_ok=True)
                with open(p, "wb") as fh:
                    fh.write(make_fake_mdl(f"{m}.mdl"))
            # Add companion T.mdl and junk .ztmp
            with open(os.path.join(src_cs, "models/player/reze_zm_fast/reze_zm_fastT.mdl"), "wb") as fh:
                fh.write(make_fake_mdl("reze_zm_fastT.mdl"))
            with open(os.path.join(src_cs, "models/player/reze_zm_fast/reze_zm_fast.mdl.ztmp"), "wb") as fh:
                fh.write(b"junk")

            for claw in ia.REQUIRED_CLAW_MODELS:
                p = os.path.join(src_cs, claw)
                os.makedirs(os.path.dirname(p), exist_ok=True)
                with open(p, "wb") as fh:
                    fh.write(make_fake_mdl(claw))

            os.makedirs(os.path.join(src_cs, "maps"), exist_ok=True)
            for map_name in ia.REQUIRED_MAPS:
                with open(os.path.join(src_cs, f"maps/{map_name}.bsp"), "wb") as fh:
                    fh.write(make_fake_bsp())
            with open(os.path.join(src_cs, "maps/ze_jurassicpark4.res"), "w", encoding="utf-8") as fh:
                fh.write("cstrike.wad\nmodels/ze_jurassicpark4/bb_rex.mdl\nsound/ze_jurassickpark4/die.wav\n")

            os.makedirs(os.path.join(src_cs, "models/ze_jurassicpark4"), exist_ok=True)
            with open(os.path.join(src_cs, "models/ze_jurassicpark4/bb_rex.mdl"), "wb") as fh:
                fh.write(make_fake_mdl("bb_rex.mdl"))
            with open(os.path.join(src_cs, "Thumbs.db"), "wb") as fh:
                fh.write(b"junk")
            os.makedirs(os.path.join(src_cs, "sound/ze_jurassickpark4"), exist_ok=True)
            with open(os.path.join(src_cs, "sound/ze_jurassickpark4/die.wav"), "wb") as fh:
                fh.write(b"RIFFdemo")
            os.makedirs(os.path.join(src_cs, "addons/yapb/data/graph"), exist_ok=True)
            with open(os.path.join(src_cs, "addons/yapb/data/graph/ze_jurassicpark4.graph"), "wb") as fh:
                fh.write(b"GRAPH")

            bundle = os.path.join(tmp, "reze-assets-1.0.0.tar.gz")
            rc = ia.main(["pack-assets", "--cstrike-dir", src_cs, "--output", bundle])
            self.assertEqual(rc, 0)
            self.assertTrue(os.path.isfile(bundle))
            self.assertTrue(os.path.isfile(bundle + ".sha256"))

            with tarfile.open(bundle, "r:gz") as tf:
                names = set(tf.getnames())
            self.assertIn("maps/ze_jurassicpark4.bsp", names)
            self.assertIn("maps/ze_parkour_fabi.bsp", names)
            self.assertIn("maps/ze_potc_fabi.bsp", names)
            self.assertIn("models/player/reze_zm_fast/reze_zm_fastT.mdl", names)
            self.assertIn("models/reze/v_claw_mother.mdl", names)
            self.assertNotIn("models/player/reze_zm_fast/reze_zm_fast.mdl.ztmp", names)
            self.assertNotIn("Thumbs.db", names)

            dst_cs = os.path.join(tmp, "dst/cstrike")
            cache_dir = os.path.join(tmp, "cache")
            rc = ia.main([
                "install-assets",
                "--cstrike-dir", dst_cs,
                "--cache-dir", cache_dir,
                "--assets-archive", bundle,
                "--no-yapb",
            ])
            self.assertEqual(rc, 0)
            self.assertTrue(ia.assets_already_installed(dst_cs))
            self.assertTrue(os.path.isfile(os.path.join(dst_cs, "models/player/reze_zm_fast/reze_zm_fastT.mdl")))
            self.assertTrue(os.path.isfile(os.path.join(dst_cs, "sound/ze_jurassickpark4/die.wav")))
            self.assertTrue(os.path.isfile(os.path.join(dst_cs, "maps/ze_parkour_fabi.bsp")))
            self.assertTrue(os.path.isfile(os.path.join(dst_cs, "maps/ze_potc_fabi.bsp")))
            self.assertFalse(os.path.exists(os.path.join(dst_cs, "addons/yapb")))

            # Idempotent re-run succeeds immediately
            rc = ia.main([
                "install-assets",
                "--cstrike-dir", dst_cs,
                "--cache-dir", cache_dir,
                "--assets-archive", bundle,
                "--no-yapb",
            ])
            self.assertEqual(rc, 0)

    def test_native_assets_do_not_need_graph_but_opt_in_fetches_missing_graph(self):
        with tempfile.TemporaryDirectory() as tmp:
            args = ["install-assets", "--cstrike-dir", os.path.join(tmp, "cstrike"),
                    "--cache-dir", os.path.join(tmp, "cache")]
            with mock.patch.object(ia, "assets_already_installed", return_value=True), \
                 mock.patch.object(ia, "download_file", return_value=True) as download:
                self.assertEqual(ia.main(args), 0)
                self.assertEqual(download.call_args.args[0], ia.JP4_GRAPH_ARTIFACT["url"])
                download.reset_mock()
                self.assertEqual(ia.main(args + ["--no-yapb"]), 0)
                download.assert_not_called()
                self.assertEqual(ia.main(args + ["--with-yapb"]), 0)
                self.assertEqual(download.call_args.args[0], ia.JP4_GRAPH_ARTIFACT["url"])

    def test_missing_maps_reuse_valid_core_assets_bundle(self):
        with tempfile.TemporaryDirectory() as tmp:
            cstrike_dir = os.path.join(tmp, "cstrike")
            for model_name in ia.REQUIRED_ZOMBIE_MODELS:
                path = os.path.join(
                    cstrike_dir, "models/player", model_name, f"{model_name}.mdl"
                )
                os.makedirs(os.path.dirname(path), exist_ok=True)
                with open(path, "wb") as fh:
                    fh.write(make_fake_mdl(f"{model_name}.mdl"))
            for rel_claw in ia.REQUIRED_CLAW_MODELS:
                path = os.path.join(cstrike_dir, rel_claw)
                os.makedirs(os.path.dirname(path), exist_ok=True)
                with open(path, "wb") as fh:
                    fh.write(make_fake_mdl(rel_claw))
            os.makedirs(os.path.join(cstrike_dir, "maps"), exist_ok=True)
            with open(os.path.join(cstrike_dir, "maps/ze_jurassicpark4.bsp"), "wb") as fh:
                fh.write(make_fake_bsp())

            installed = []

            def install_map(_extractor, archive_path, destination):
                map_name = os.path.splitext(os.path.basename(archive_path))[0]
                installed.append(map_name)
                with open(os.path.join(destination, f"maps/{map_name}.bsp"), "wb") as fh:
                    fh.write(make_fake_bsp())

            args = [
                "install-assets",
                "--cstrike-dir", cstrike_dir,
                "--cache-dir", os.path.join(tmp, "cache"),
                "--no-yapb",
            ]
            with mock.patch.dict(os.environ, {"REZE_ASSETS_URL": ""}), \
                 mock.patch.object(ia, "find_rar_extractor", return_value=("bsdtar", [])), \
                 mock.patch.object(ia, "download_file", return_value=True) as download, \
                 mock.patch.object(ia, "install_map_from_rar", side_effect=install_map), \
                 mock.patch.object(ia, "install_player_model_from_rar") as install_model, \
                 mock.patch.object(ia, "install_claws_from_rar") as install_claws:
                self.assertEqual(ia.main(args), 0)
            self.assertEqual(installed, ["ze_parkour_fabi", "ze_potc_fabi"])
            self.assertNotIn(ia.UPSTREAM_ASSET_ARCHIVES["jp4"]["url"],
                             [call.args[0] for call in download.call_args_list])
            install_model.assert_not_called()
            install_claws.assert_not_called()

    def test_legacy_local_bundle_supplements_missing_maps(self):
        with tempfile.TemporaryDirectory() as tmp:
            cstrike_dir = os.path.join(tmp, "cstrike")
            for model_name in ia.REQUIRED_ZOMBIE_MODELS:
                path = os.path.join(
                    cstrike_dir, "models/player", model_name, f"{model_name}.mdl"
                )
                os.makedirs(os.path.dirname(path), exist_ok=True)
                with open(path, "wb") as fh:
                    fh.write(make_fake_mdl(f"{model_name}.mdl"))
            for rel_claw in ia.REQUIRED_CLAW_MODELS:
                path = os.path.join(cstrike_dir, rel_claw)
                os.makedirs(os.path.dirname(path), exist_ok=True)
                with open(path, "wb") as fh:
                    fh.write(make_fake_mdl(rel_claw))
            os.makedirs(os.path.join(cstrike_dir, "maps"), exist_ok=True)
            with open(os.path.join(cstrike_dir, "maps/ze_jurassicpark4.bsp"), "wb") as fh:
                fh.write(make_fake_bsp())
            archive = os.path.join(tmp, "legacy-assets.tar.gz")
            with tarfile.open(archive, "w:gz"):
                pass
            installed = []

            def install_map(_extractor, archive_path, destination):
                map_name = os.path.splitext(os.path.basename(archive_path))[0]
                installed.append(map_name)
                with open(os.path.join(destination, f"maps/{map_name}.bsp"), "wb") as fh:
                    fh.write(make_fake_bsp())

            args = [
                "install-assets",
                "--cstrike-dir", cstrike_dir,
                "--cache-dir", os.path.join(tmp, "cache"),
                "--assets-archive", archive,
                "--no-yapb",
            ]
            with mock.patch.object(ia, "install_assets_from_tarball"), \
                 mock.patch.object(ia, "find_rar_extractor", return_value=("unar", [])), \
                 mock.patch.object(ia, "download_file", return_value=True), \
                 mock.patch.object(ia, "install_map_from_rar", side_effect=install_map):
                self.assertEqual(ia.main(args), 0)
            self.assertEqual(installed, ["ze_parkour_fabi", "ze_potc_fabi"])

    def test_legacy_local_bundle_requires_extractor_for_missing_maps(self):
        with tempfile.TemporaryDirectory() as tmp:
            archive = os.path.join(tmp, "legacy-assets.tar.gz")
            with tarfile.open(archive, "w:gz"):
                pass
            args = [
                "install-assets",
                "--cstrike-dir", os.path.join(tmp, "cstrike"),
                "--cache-dir", os.path.join(tmp, "cache"),
                "--assets-archive", archive,
                "--no-yapb",
            ]
            with mock.patch.object(ia, "download_file") as download, \
                 mock.patch.object(ia, "assets_already_installed", return_value=False), \
                 mock.patch.object(ia, "core_assets_installed", return_value=True), \
                 mock.patch.object(ia, "install_assets_from_tarball"), \
                 mock.patch.object(ia, "find_rar_extractor", return_value=None):
                with self.assertRaisesRegex(RuntimeError, "missing required ZE maps"):
                    ia.main(args)
                download.assert_not_called()

    def test_pack_and_collect_ez_extra_item_assets(self):
        with tempfile.TemporaryDirectory() as tmp:
            src_cs = os.path.join(tmp, "src/cstrike")
            sample_files = {
                "models/zombie_escape/v_laserminigun.mdl": make_fake_mdl("v_laserminigun.mdl"),
                "models/CSO/v_buffm4.mdl": make_fake_mdl("v_buffm4.mdl"),
                "sound/weapons/laserminigun-1.wav": b"RIFFdemo",
                "sound/weapons/CSO/m4a1buff-1.wav": b"RIFFdemo",
                "sprites/laserminigun_charge_1.spr": b"IDSPdemo",
                "sprites/CSO/ef_buffm4_mflash.spr": b"IDSPdemo",
                "sprites/weapon_laserminigun.txt": b"weapon",
                "sprites/weapon_buffm4_lz.txt": b"weapon",
                "addons/amxmodx/plugins/ze_extra_vip_laser_minigun.amxx": b"AMXX",
                "addons/amxmodx/plugins/ze_extra_buffm4.amxx": b"AMXX",
            }
            for rel, payload in sample_files.items():
                dest = os.path.join(src_cs, rel)
                os.makedirs(os.path.dirname(dest), exist_ok=True)
                with open(dest, "wb") as fh:
                    fh.write(payload)

            packed = set(ia.collect_pack_files(src_cs))
            allowed = {
                rel
                for rel in sample_files
                if not rel.startswith("addons/amxmodx/")
            }
            for rel in allowed:
                self.assertIn(rel, packed)
            self.assertNotIn(
                "addons/amxmodx/plugins/ze_extra_vip_laser_minigun.amxx",
                packed,
            )
            self.assertNotIn(
                "addons/amxmodx/plugins/ze_extra_buffm4.amxx",
                packed,
            )

            bundle = os.path.join(tmp, "ez-assets.tar.gz")
            self.assertEqual(
                ia.main(["pack-assets", "--cstrike-dir", src_cs, "--output", bundle]), 0
            )

            # Without AMXX: models/sounds/sprites extract, addons/amxmodx is skipped
            no_amxx_cs = os.path.join(tmp, "no_amxx/cstrike")
            os.makedirs(no_amxx_cs)
            ia.install_assets_from_tarball(bundle, no_amxx_cs)
            self.assertTrue(os.path.isfile(os.path.join(no_amxx_cs, "models/CSO/v_buffm4.mdl")))
            self.assertFalse(os.path.exists(os.path.join(no_amxx_cs, "addons/amxmodx")))

            # With AMXX: plugins extract too
            amxx_cs = os.path.join(tmp, "with_amxx/cstrike")
            os.makedirs(os.path.join(amxx_cs, "addons/amxmodx/dlls"))
            with open(
                os.path.join(
                    amxx_cs,
                    "addons/amxmodx/dlls/amxmodx_mm_i386.so",
                ),
                "wb",
            ) as fh:
                fh.write(b"SO")
            ia.install_assets_from_tarball(bundle, amxx_cs)
            self.assertTrue(
                os.path.isfile(os.path.join(amxx_cs, "models/CSO/v_buffm4.mdl"))
            )
            self.assertFalse(
                os.path.exists(
                    os.path.join(amxx_cs, "addons/amxmodx/plugins/ze_extra_buffm4.amxx")
                )
            )

    def test_install_map_from_rar_rejects_symlinks_and_disallowed_extensions(self):
        with tempfile.TemporaryDirectory() as tmp:
            dst = os.path.join(tmp, "cstrike")
            os.makedirs(dst)

            def fake_extract_symlink(_extractor, _arc, out_dir):
                target = os.path.join(tmp, "secret.txt")
                with open(target, "w", encoding="utf-8") as fh:
                    fh.write("secret")
                os.makedirs(os.path.join(out_dir, "maps"), exist_ok=True)
                os.symlink(target, os.path.join(out_dir, "maps/evil.bsp"))

            with mock.patch.object(ia, "extract_rar_archive", side_effect=fake_extract_symlink):
                with self.assertRaisesRegex(RuntimeError, "Symlink rejected"):
                    ia.install_map_from_rar(("7z", []), "map.rar", dst)

            def fake_extract_exec(_extractor, _arc, out_dir):
                os.makedirs(os.path.join(out_dir, "addons/metamod/dlls"), exist_ok=True)
                with open(os.path.join(out_dir, "addons/metamod/dlls/evil.so"), "wb") as fh:
                    fh.write(b"ELF")

            with mock.patch.object(ia, "extract_rar_archive", side_effect=fake_extract_exec):
                with self.assertRaisesRegex(RuntimeError, "Disallowed file in map archive"):
                    ia.install_map_from_rar(("7z", []), "map.rar", dst)

            def fake_extract_wad(_extractor, _arc, out_dir):
                with open(os.path.join(out_dir, "custom_map.wad"), "wb") as fh:
                    fh.write(b"WAD3demo")

            with mock.patch.object(ia, "extract_rar_archive", side_effect=fake_extract_wad):
                ia.install_map_from_rar(("7z", []), "map.rar", dst)
            self.assertTrue(os.path.isfile(os.path.join(dst, "custom_map.wad")))

    def test_explicit_assets_sha256_mismatch_fails_closed(self):
        with tempfile.TemporaryDirectory() as tmp:
            cstrike = os.path.join(tmp, "cstrike")
            cache = os.path.join(tmp, "cache")
            args = [
                "install-assets", "--cstrike-dir", cstrike,
                "--cache-dir", cache, "--no-yapb",
            ]
            with mock.patch.dict(
                os.environ,
                {
                    "REZE_ASSETS_URL": "https://example.invalid/custom.tar.gz",
                    "REZE_ASSETS_SHA256": "a" * 64,
                },
            ), mock.patch.object(
                ia, "download_file",
                side_effect=RuntimeError("SHA-256 mismatch for https://example.invalid/custom.tar.gz"),
            ), mock.patch.object(ia, "find_rar_extractor") as find_ext:
                with self.assertRaisesRegex(RuntimeError, "SHA-256 mismatch"):
                    ia.main(args)
                find_ext.assert_not_called()

    def test_ez_items_reject_symlinks_and_disallowed_extensions(self):
        with tempfile.TemporaryDirectory() as tmp:
            src = os.path.join(tmp, "src")
            dst = os.path.join(tmp, "cstrike")
            os.makedirs(os.path.join(src, "models"))
            os.makedirs(dst)
            secret = os.path.join(tmp, "secret.mdl")
            with open(secret, "wb") as fh:
                fh.write(make_fake_mdl())
            os.symlink(secret, os.path.join(src, "models/link.mdl"))
            with self.assertRaisesRegex(RuntimeError, "Symlink rejected"):
                ia._ez_items._copy_asset_tree(src, dst, False, ia)

            os.unlink(os.path.join(src, "models/link.mdl"))
            with open(os.path.join(src, "models/bad.sh"), "w", encoding="utf-8") as fh:
                fh.write("#!/bin/sh\n")
            with self.assertRaisesRegex(RuntimeError, "Disallowed file in EZ item archive"):
                ia._ez_items._copy_asset_tree(src, dst, False, ia)

            # Symlinked .inc header rejected
            inc_dst = os.path.join(dst, "addons/amxmodx/scripting/include")
            os.makedirs(inc_dst, exist_ok=True)
            inc_secret = os.path.join(tmp, "evil.inc")
            with open(inc_secret, "w", encoding="utf-8") as fh:
                fh.write("// evil\n")

            def fake_extract_inc(_arc, out_dir):
                inc_src_dir = os.path.join(out_dir, "pkg/addons/amxmodx/scripting/include")
                os.makedirs(inc_src_dir, exist_ok=True)
                os.symlink(inc_secret, os.path.join(inc_src_dir, "ze_core.inc"))

            with mock.patch.object(ia, "download_file", return_value=True), \
                 mock.patch.object(ia, "safe_extract_tar", side_effect=fake_extract_inc):
                with self.assertRaisesRegex(RuntimeError, "Symlink rejected"):
                    ia._ez_items.install_ez_rebuild_headers(dst, os.path.join(tmp, "cache"), ia)

    def test_download_enforces_https_and_rejects_redirect_downgrade(self):
        from install import _common
        import urllib.request

        with tempfile.TemporaryDirectory() as tmp:
            dest = os.path.join(tmp, "file.bin")
            for bad_url in ("http://example.com/file.bin", "file:///etc/passwd", "ftp://example.com/f"):
                with self.subTest(url=bad_url):
                    with self.assertRaisesRegex(ValueError, "HTTPS required"):
                        _common._download_single_url(
                            bad_url, dest, "", 2, 5, "test-ua", ia.sha256_file
                        )

            handler = _common._HttpsOnlyRedirectHandler(allow_loopback_http=False)
            req = urllib.request.Request("https://example.com/start")
            with self.assertRaisesRegex(ValueError, "HTTPS required"):
                handler.redirect_request(req, None, 302, "Found", {}, "http://127.0.0.1/downgrade")
            with self.assertRaisesRegex(ValueError, "HTTPS required"):
                handler.redirect_request(req, None, 302, "Found", {}, "file:///etc/passwd")


if __name__ == "__main__":
    unittest.main()

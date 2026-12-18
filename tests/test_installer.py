#!/usr/bin/env python3
"""Unit tests for scripts/install.sh and scripts/install_assets.py."""

import io
import os
import stat
import struct
import subprocess
import sys
import tarfile
import tempfile
import unittest
import zipfile
from types import SimpleNamespace
from unittest import mock

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SCRIPTS_DIR = os.path.join(REPO_ROOT, "scripts")
INSTALL_SH = os.path.join(SCRIPTS_DIR, "install.sh")

sys.dont_write_bytecode = True
sys.path.insert(0, SCRIPTS_DIR)
import install_assets as ia  # noqa: E402


def make_fake_mdl(name: str = "test.mdl", size: int = 300, magic: bytes = b"IDST", version: int = 10) -> bytes:
    buf = bytearray(size)
    buf[0:4] = magic
    struct.pack_into("<I", buf, 4, version)
    raw = name.encode("ascii")[:63].ljust(64, b"\x00")
    buf[8:72] = raw
    return bytes(buf)


def make_fake_bsp(size: int = 2048, version: int = 30) -> bytes:
    buf = bytearray(size)
    struct.pack_into("<I", buf, 0, version)
    return bytes(buf)


class InstallerTest(unittest.TestCase):
    def test_prebuilt_install_requires_exact_checkout_version(self):
        with tempfile.TemporaryDirectory() as tmp:
            with open(os.path.join(tmp, "VERSION"), "w", encoding="utf-8") as fh:
                fh.write("3.0.0-beta.1\n")
            cache_dir = os.path.join(tmp, "cache")
            api = mock.Mock()
            api.DEFAULT_GITLAB_PROJECT_ID = "project"
            api.download_file.return_value = False

            with self.assertRaisesRegex(
                RuntimeError, "exact checkout tag v3\\.0\\.0-beta\\.1"
            ):
                ia._provision.cmd_install_prebuilt_reze(
                    SimpleNamespace(repo_root=tmp, cache_dir=cache_dir), api
                )

            self.assertEqual(api.download_file.call_count, 1)
            self.assertIn(
                "/v3.0.0-beta.1/SHA256SUMS.txt",
                api.download_file.call_args.args[0],
            )

    def test_prebuilt_install_stages_ez_amxx_module_when_present(self):
        with tempfile.TemporaryDirectory() as tmp:
            with open(os.path.join(tmp, "VERSION"), "w", encoding="utf-8") as fh:
                fh.write("3.0.0-beta.2\n")
            cache_dir = os.path.join(tmp, "cache")
            api = mock.Mock()
            api.DEFAULT_GITLAB_PROJECT_ID = "project"

            def fake_download(url, dest, **kwargs):
                if url.endswith("SHA256SUMS.txt"):
                    with open(dest, "w", encoding="utf-8") as fh:
                        fh.write(f"{'a' * 64}  reze-native-v3.0.0-beta.2.tar.gz\n")
                return True

            api.download_file.side_effect = fake_download

            def make_extractor(members):
                def fake_extract(arc, dest, **kwargs):
                    for member in members:
                        path = os.path.join(dest, member)
                        os.makedirs(os.path.dirname(path), exist_ok=True)
                        with open(path, "wb") as fh:
                            fh.write(b"\x7fELF fake\n")
                return fake_extract

            # Bundle with the AMXX compat module: staged for deploy.sh, which
            # installs it into addons/amxmodx/modules/ where AMXX is enabled.
            api.safe_extract_tar.side_effect = make_extractor([
                "addons/reze/dlls/reze_mm_i386.so",
                "addons/amxmodx/modules/reze_ez_amxx_i386.so",
            ])
            rc = ia._provision.cmd_install_prebuilt_reze(
                SimpleNamespace(repo_root=tmp, cache_dir=cache_dir), api
            )
            self.assertEqual(rc, 0)
            self.assertTrue(
                os.path.isfile(os.path.join(tmp, "build/native/reze_mm_i386.so"))
            )
            ez_path = os.path.join(tmp, "build/native/reze_ez_amxx_i386.so")
            self.assertTrue(os.path.isfile(ez_path))
            self.assertEqual(os.stat(ez_path).st_mode & stat.S_IXUSR, stat.S_IXUSR)

            # Bundle without the compat module still installs the core binary.
            os.remove(ez_path)
            api.safe_extract_tar.side_effect = make_extractor([
                "addons/reze/dlls/reze_mm_i386.so",
            ])
            rc = ia._provision.cmd_install_prebuilt_reze(
                SimpleNamespace(repo_root=tmp, cache_dir=cache_dir), api
            )
            self.assertEqual(rc, 0)
            self.assertFalse(os.path.exists(ez_path))

    def test_steamcmd_prefers_available_64bit_client_and_preserves_override(self):
        with open(INSTALL_SH, encoding="utf-8") as fh:
            source = fh.read()
        function = source[source.index("run_steamcmd() {"):source.index("install_steamcmd_and_hlds() {")]
        with tempfile.TemporaryDirectory() as tmp:
            wrapper = os.path.join(tmp, "steamcmd.sh")
            with open(wrapper, "w", encoding="utf-8") as fh:
                fh.write('#!/bin/bash\nprintf "%s\\n" "${STEAM_PLATFORM:-auto}" "$@"\n')
            os.chmod(wrapper, 0o755)
            env = {"PATH": os.environ["PATH"], "STEAMCMD_DIR": tmp}
            command = ["bash", "-c", function + '\nuname() { echo x86_64; }\nrun_steamcmd +quit']
            before = subprocess.run(command, env=env, capture_output=True, text=True, check=True)
            self.assertEqual(before.stdout.splitlines(), ["auto", "+quit"])
            os.makedirs(os.path.join(tmp, "linux64"))
            binary = os.path.join(tmp, "linux64/steamcmd")
            with open(binary, "w", encoding="utf-8") as fh:
                fh.write("#!/bin/bash\n")
            os.chmod(binary, 0o755)
            after = subprocess.run(command, env=env, capture_output=True, text=True, check=True)
            self.assertEqual(after.stdout.splitlines(), ["linux64", "+quit"])
            override = subprocess.run(command, env={**env, "STEAM_PLATFORM": "linux32"},
                                      capture_output=True, text=True, check=True)
            self.assertEqual(override.stdout.splitlines(), ["linux32", "+quit"])

    def test_steamcmd_manifest_accepts_only_expected_checksummed_packages(self):
        packages = ("steamcmd_public_all", "steamcmd_bins_linux",
                    "steamcmd_siteserverui_linux", "steamcmd_linux")
        manifest = '"linux"\n{\n"version" "1792617903"\n'
        for package in packages:
            manifest += (
                f'"{package}" {{ "file" "{package}.zip.{"a" * 40}" '
                f'"size" "42" "sha2" "{"b" * 64}" }}\n'
            )
        manifest += "}\n"
        entries = ia.parse_steamcmd_manifest(manifest)
        self.assertEqual(len(entries), 4)
        self.assertTrue(all(entry["sha256"] == "b" * 64 for entry in entries))
        modern = manifest.replace("linux", "steamrt64")
        self.assertEqual(len(ia.parse_steamcmd_manifest(modern, "steamrt64")), 4)
        for bad in (
            manifest.replace("steamcmd_bins_linux.zip.", "../steamcmd_bins_linux.zip."),
            manifest.replace('"sha2"', '"missing_hash"', 1),
            manifest.replace('"steamcmd_linux" {', '"unexpected" {'),
        ):
            with self.subTest(manifest=bad):
                with self.assertRaises(ValueError):
                    ia.parse_steamcmd_manifest(bad)

    def test_rar_extractor_prefers_7zip_over_libarchive(self):
        with mock.patch.object(ia.shutil, "which", side_effect=lambda name: f"/usr/bin/{name}"):
            extractor = ia.find_rar_extractor()
        with tempfile.TemporaryDirectory() as tmp:
            with mock.patch.object(ia.subprocess, "run") as run:
                run.return_value = subprocess.CompletedProcess([], 0, "", "")
                ia.extract_rar_archive(extractor, "zombified_leet.rar", tmp)
            self.assertEqual(
                run.call_args.args[0],
                ["7z", "x", "-y", "zombified_leet.rar", f"-o{tmp}"],
            )

    def test_unar_failure_explains_recovery(self):
        failure = subprocess.CompletedProcess(
            [], 1, "", "Attempted to read more data than was available"
        )
        with tempfile.TemporaryDirectory() as tmp:
            with mock.patch.object(ia.subprocess, "run", return_value=failure):
                with self.assertRaisesRegex(RuntimeError, "apt-get install -y unar"):
                    ia.extract_rar_archive(("unar", []), "zombified_leet.rar", tmp)

    def test_unsupported_7zip_archive_falls_back_to_unar(self):
        results = [
            subprocess.CompletedProcess([], 2, "", "ERROR: Unsupported Method"),
            subprocess.CompletedProcess([], 0, "", ""),
        ]
        with tempfile.TemporaryDirectory() as tmp, \
             mock.patch.object(ia.shutil, "which", side_effect=lambda name:
                               f"/usr/bin/{name}" if name == "unar" else None), \
             mock.patch.object(ia.subprocess, "run", side_effect=results) as run:
            ia.extract_rar_archive(("7z", []), "ze_parkour_fabi.rar", tmp)
        self.assertEqual(run.call_args_list[0].args[0][0], "7z")
        self.assertEqual(run.call_args_list[1].args[0][0], "unar")

    def test_unar_only_requires_system_dependencies(self):
        with open(INSTALL_SH, encoding="utf-8") as fh:
            source = fh.read()
        functions = source[source.index("has_rar_extractor() {"):source.index("install_system_deps() {")]
        res = subprocess.run(
            ["bash", "-c", functions + """
command() {
    [[ "$*" != "-v 7z" && "$*" != "-v 7za" && "$*" != "-v bsdtar" && "$*" != "-v unrar" ]]
}
has_32bit_loader() { return 0; }
has_multilib_cxx() { return 0; }
WITH_MODELS=1
ASSETS_ARCHIVE=""
MODE=prebuilt
needs_system_deps
"""],
            capture_output=True, text=True, check=False,
        )
        self.assertEqual(res.returncode, 0, res.stderr)

    def test_7zip_without_unar_requires_system_dependencies(self):
        with open(INSTALL_SH, encoding="utf-8") as fh:
            source = fh.read()
        functions = source[source.index("has_rar_extractor() {"):source.index("install_system_deps() {")]
        res = subprocess.run(
            ["bash", "-c", functions + """
command() {
    [[ "$*" == "-v 7z" ]]
}
has_32bit_loader() { return 0; }
has_multilib_cxx() { return 0; }
WITH_MODELS=1
ASSETS_ARCHIVE=""
MODE=prebuilt
needs_system_deps
"""],
            capture_output=True, text=True, check=False,
        )
        self.assertEqual(res.returncode, 0, res.stderr)

    def test_install_sh_help(self):
        res = subprocess.run([INSTALL_SH, "--help"], capture_output=True, text=True, check=False)
        self.assertEqual(res.returncode, 0, res.stderr)
        for flag in (
            "--start",
            "--prebuilt",
            "--from-source",
            "--with-amxx",
            "--no-amxx",
            "--with-yapb",
            "--no-yapb",
            "--pack-assets",
            "--publish-assets",
            "--admin-steamid",
            "--hlds-root",
            "--assets-archive",
        ):
            self.assertIn(flag, res.stdout)

    def test_install_cli_enables_yapb_by_default_and_supports_opt_out(self):
        cli_path = os.path.join(SCRIPTS_DIR, "install/cli.sh")
        res = subprocess.run(
            [
                "bash",
                "-c",
                f'source "{cli_path}"; MODE=auto; WITH_YAPB=0; parse_cli_args; '
                'printf "%s" "$WITH_YAPB"',
            ],
            capture_output=True,
            text=True,
            check=True,
        )
        self.assertEqual(res.stdout, "1")
        res = subprocess.run(
            [
                "bash",
                "-c",
                f'source "{cli_path}"; MODE=auto; WITH_YAPB=1; '
                'parse_cli_args --no-yapb; printf "%s" "$WITH_YAPB"',
            ],
            capture_output=True,
            text=True,
            check=True,
        )
        self.assertEqual(res.stdout, "0")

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

    def test_yapb_and_graph_sources_are_immutable_and_licensed(self):
        self.assertEqual(ia.STACK_ARTIFACTS["yapb"]["version"], "4.8.1437")
        self.assertEqual(
            ia.STACK_ARTIFACTS["yapb"]["url"],
            "https://github.com/yapb/yapb/releases/download/continuous/"
            "yapb-4.8.1437-linux.tar.xz",
        )
        self.assertEqual(
            ia.STACK_ARTIFACTS["yapb"]["sha256"],
            "b4f5b30b43e800e1b8e8cc4206533b452ad56a35f88028d39498ed77845f5a32",
        )
        self.assertEqual(
            ia.STACK_ARTIFACTS["yapb"]["source_commit"],
            "fc697e0735d061152b8fa1dda9b150d506765878",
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
            with self.assertRaisesRegex(RuntimeError, "Failed to download YaPB 4.8.1437"):
                ia.main([
                    "install-stack",
                    "--hlds-dir", os.path.join(tmp, "hlds"),
                    "--cache-dir", os.path.join(tmp, "cache"),
                    "--no-amxx",
                    "--with-yapb",
                ])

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
            ]
            with mock.patch.object(ia, "assets_already_installed", return_value=False), \
                 mock.patch.object(ia, "core_assets_installed", return_value=True), \
                 mock.patch.object(ia, "install_assets_from_tarball"), \
                 mock.patch.object(ia, "find_rar_extractor", return_value=None):
                with self.assertRaisesRegex(RuntimeError, "missing required ZE maps"):
                    ia.main(args)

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


if __name__ == "__main__":
    unittest.main()

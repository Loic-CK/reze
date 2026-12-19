#!/usr/bin/env python3
"""Unit tests for scripts/install.sh and scripts/install_assets.py."""

import os
import stat
import struct
import subprocess
import sys
import tempfile
import unittest
from types import SimpleNamespace
from unittest import mock

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SCRIPTS_DIR = os.path.join(REPO_ROOT, "scripts")
INSTALL_SH = os.path.join(SCRIPTS_DIR, "install.sh")

sys.dont_write_bytecode = True
if SCRIPTS_DIR not in sys.path:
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

    def test_prebuilt_install_rejects_invalid_version(self):
        for bad in ("../evil", "3.0.0-beta.01", "main", "3.0", "3.0.0-alpha.1", ""):
            with self.subTest(version=bad), tempfile.TemporaryDirectory() as tmp:
                with open(os.path.join(tmp, "VERSION"), "w", encoding="utf-8") as fh:
                    fh.write(f"{bad}\n")
                api = mock.Mock()
                with self.assertRaisesRegex(RuntimeError, "Invalid VERSION value"):
                    ia._provision.cmd_install_prebuilt_reze(
                        SimpleNamespace(repo_root=tmp, cache_dir=os.path.join(tmp, "cache")),
                        api,
                    )
                api.download_file.assert_not_called()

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


if __name__ == "__main__":
    unittest.main()

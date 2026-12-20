#!/usr/bin/env python3
"""Unit tests for scripts/backup.sh and scripts/docker/healthcheck.py."""

from __future__ import annotations

import hashlib
import http.server
import importlib.util
import io
import os
from pathlib import Path
import socket
import stat
import subprocess
import sys
import tarfile
import tempfile
import threading
import unittest
from unittest import mock

ROOT = Path(__file__).resolve().parent.parent
BACKUP_SH = ROOT / "scripts/backup.sh"
HEALTHCHECK_PY = ROOT / "scripts/docker/healthcheck.py"

sys.dont_write_bytecode = True
_SPEC = importlib.util.spec_from_file_location("reze_healthcheck", HEALTHCHECK_PY)
healthcheck = importlib.util.module_from_spec(_SPEC)
_SPEC.loader.exec_module(healthcheck)


def _write_file(path: Path, data: bytes, mode: int = 0o644) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(data)
    os.chmod(path, mode)


def _build_custom_archive(path: Path, entries: list[tuple[str, str, bytes, int]]) -> Path:
    """Create a .tar.gz + matching .sha256 with arbitrary tar members."""
    with tarfile.open(path, mode="w:gz", format=tarfile.PAX_FORMAT) as tf:
        for kind, name, payload, mode in entries:
            ti = tarfile.TarInfo(name=name)
            ti.mode = mode
            if kind == "file":
                ti.type = tarfile.REGTYPE
                ti.size = len(payload)
                tf.addfile(ti, io.BytesIO(payload))
            elif kind == "dir":
                ti.type = tarfile.DIRTYPE
                tf.addfile(ti)
            elif kind == "sym":
                ti.type = tarfile.SYMTYPE
                ti.linkname = payload.decode("utf-8")
                tf.addfile(ti)
            elif kind == "hard":
                ti.type = tarfile.LNKTYPE
                ti.linkname = payload.decode("utf-8")
                tf.addfile(ti)
            elif kind == "fifo":
                ti.type = tarfile.FIFOTYPE
                tf.addfile(ti)
    digest = hashlib.sha256(path.read_bytes()).hexdigest()
    Path(f"{path}.sha256").write_text(f"{digest}  {path.name}\n", encoding="utf-8")
    return path


class BackupScriptTest(unittest.TestCase):
    def _run(self, *args: str) -> subprocess.CompletedProcess[str]:
        return subprocess.run(
            [str(BACKUP_SH), *args],
            capture_output=True,
            text=True,
            check=False,
        )

    def _populate_cstrike(self, cstrike: Path) -> None:
        _write_file(cstrike / "server.cfg", b'rcon_password "secret"\n', 0o644)
        _write_file(cstrike / "addons/metamod/plugins.ini", b"linux addons/reze/reze_mm_i386.so\n", 0o644)
        _write_file(cstrike / "addons/reze/configs/users.ini", b'"STEAM_0:0:1" "" "z"\n', 0o644)
        _write_file(cstrike / "addons/reze/configs/rpg.local.json", b'{"xp":2}\n', 0o644)
        _write_file(cstrike / "addons/reze/configs/maps/ze_test.local.json", b'{"boss":true}\n', 0o644)
        _write_file(cstrike / "addons/reze/configs/custom/override.json", b'{"ok":1}\n', 0o644)
        _write_file(cstrike / "addons/reze/scripts/custom/hook.js", b"export const x = 1;\n", 0o755)
        _write_file(cstrike / "addons/reze/data/discord_bot/bot.secret.json", b'{"token":"x"}\n', 0o644)
        _write_file(cstrike / "addons/reze/data/players.db", b"player-data", 0o644)
        # Ephemeral runtime files that MUST be excluded from backups
        _write_file(cstrike / "addons/reze/data/fastdl/fastdl.pid", b"123\n", 0o600)
        _write_file(cstrike / "addons/reze/data/fastdl/fastdl.log", b"log\n", 0o600)
        _write_file(cstrike / "addons/reze/data/discord_bot/bot.pid", b"456\n", 0o600)
        _write_file(cstrike / "addons/reze/data/discord_bot/bot.sha256", b"abc\n", 0o600)
        _write_file(cstrike / "addons/reze/data/discord_bot/bot.log", b"bot\n", 0o600)
        _write_file(cstrike / "addons/reze/data/discord_bot/bot.log.1", b"old\n", 0o600)
        _write_file(cstrike / "addons/reze/data/discord_bot/heartbeat.json", b"{}\n", 0o600)
        # Unmanaged files that should NOT be backed up
        _write_file(cstrike / "maps/de_dust2.bsp", b"map-bytes", 0o644)
        _write_file(cstrike / "addons/reze/configs/rpg.json", b'{"managed":true}\n', 0o644)

    def test_backup_verify_restore_roundtrip_and_modes(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            src = root / "cstrike"
            out = root / "backups"
            dst = root / "restored"
            self._populate_cstrike(src)
            # Stray symlink inside data dir must be skipped cleanly.
            (src / "addons/reze/data/evil_link").symlink_to("/etc/passwd")

            res = self._run("backup", "--source", str(src), "--out", str(out))
            self.assertEqual(res.returncode, 0, res.stderr)
            self.assertIn("skipping symlink", res.stderr)

            archives = sorted(out.glob("reze-backup-*.tar.gz"))
            self.assertEqual(len(archives), 1)
            archive = archives[0]
            sha_file = Path(f"{archive}.sha256")
            self.assertTrue(sha_file.is_file())
            self.assertEqual(stat.S_IMODE(archive.stat().st_mode), 0o600)
            self.assertEqual(stat.S_IMODE(sha_file.stat().st_mode), 0o600)

            with tarfile.open(archive, mode="r:gz") as tf:
                names = set(tf.getnames())
            self.assertIn("server.cfg", names)
            self.assertIn("addons/metamod/plugins.ini", names)
            self.assertIn("addons/reze/configs/users.ini", names)
            self.assertIn("addons/reze/configs/rpg.local.json", names)
            self.assertIn("addons/reze/configs/maps/ze_test.local.json", names)
            self.assertIn("addons/reze/configs/custom/override.json", names)
            self.assertIn("addons/reze/scripts/custom/hook.js", names)
            self.assertIn("addons/reze/data/discord_bot/bot.secret.json", names)
            for ephemeral in (
                "addons/reze/data/fastdl/fastdl.pid",
                "addons/reze/data/fastdl/fastdl.log",
                "addons/reze/data/discord_bot/bot.pid",
                "addons/reze/data/discord_bot/bot.sha256",
                "addons/reze/data/discord_bot/bot.log",
                "addons/reze/data/discord_bot/bot.log.1",
                "addons/reze/data/discord_bot/heartbeat.json",
            ):
                self.assertNotIn(ephemeral, names)
            self.assertIn("addons/reze/data/discord_bot/bot.secret.json", names)
            self.assertIn("addons/reze/data/players.db", names)
            self.assertNotIn("addons/reze/data/evil_link", names)
            self.assertNotIn("maps/de_dust2.bsp", names)
            self.assertNotIn("addons/reze/configs/rpg.json", names)

            ver = self._run("verify", str(archive))
            self.assertEqual(ver.returncode, 0, ver.stderr)
            self.assertIn("SHA-256 OK", ver.stdout)

            rst = self._run("restore", str(archive), "--dest", str(dst))
            self.assertEqual(rst.returncode, 0, rst.stderr)
            self.assertEqual((dst / "server.cfg").read_bytes(), b'rcon_password "secret"\n')
            self.assertEqual((dst / "addons/reze/data/players.db").read_bytes(), b"player-data")
            # Sensitive files must be forced to 0600 on restore.
            for sensitive in (
                dst / "server.cfg",
                dst / "addons/reze/configs/users.ini",
                dst / "addons/reze/data/discord_bot/bot.secret.json",
            ):
                self.assertEqual(stat.S_IMODE(sensitive.stat().st_mode), 0o600, str(sensitive))

            # Refuses overwriting non-empty existing file without --yes.
            refused = self._run("restore", str(archive), "--dest", str(dst))
            self.assertNotEqual(refused.returncode, 0)
            self.assertIn("--yes", refused.stderr)

            # Succeeds when --yes is passed.
            forced = self._run("restore", str(archive), "--dest", str(dst), "--yes")
            self.assertEqual(forced.returncode, 0, forced.stderr)

    def test_backup_skips_missing_optional_paths(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            src = root / "empty_cstrike"
            out = root / "backups"
            src.mkdir()
            _write_file(src / "server.cfg", b"hostname Test\n", 0o600)
            res = self._run("backup", "--source", str(src), "--out", str(out))
            self.assertEqual(res.returncode, 0, res.stderr)
            archive = next(out.glob("reze-backup-*.tar.gz"))
            self.assertEqual(self._run("verify", str(archive)).returncode, 0)

    def test_verify_rejects_tampered_and_missing_sidecar(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            archive = _build_custom_archive(
                root / "reze-backup-test.tar.gz",
                [("file", "server.cfg", b"ok\n", 0o600)],
            )
            self.assertEqual(self._run("verify", str(archive)).returncode, 0)

            # Tamper with archive bytes -> fail closed.
            archive.write_bytes(archive.read_bytes() + b"\x00")
            tampered = self._run("verify", str(archive))
            self.assertNotEqual(tampered.returncode, 0)
            self.assertIn("SHA-256 mismatch", tampered.stderr)

            # Missing sidecar -> fail closed.
            Path(f"{archive}.sha256").unlink()
            missing = self._run("verify", str(archive))
            self.assertNotEqual(missing.returncode, 0)
            self.assertIn("missing checksum sidecar", missing.stderr)

    def test_verify_and_restore_reject_unsafe_tar_members(self):
        unsafe_cases = [
            ("abs", [("file", "/etc/passwd", b"x", 0o600)]),
            ("traversal", [("file", "../escape.txt", b"x", 0o600)]),
            ("nested_traversal", [("file", "addons/../../escape.txt", b"x", 0o600)]),
            ("symlink", [("sym", "server.cfg", b"/etc/passwd", 0o777)]),
            ("hardlink", [("hard", "server.cfg", b"other", 0o600)]),
            ("fifo", [("fifo", "addons/reze/data/pipe", b"", 0o600)]),
        ]
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            for label, entries in unsafe_cases:
                with self.subTest(label=label):
                    archive = _build_custom_archive(root / f"{label}.tar.gz", entries)
                    ver = self._run("verify", str(archive))
                    self.assertNotEqual(ver.returncode, 0, f"verify should reject {label}")
                    dst = root / f"dst_{label}"
                    rst = self._run("restore", str(archive), "--dest", str(dst), "--yes")
                    self.assertNotEqual(rst.returncode, 0, f"restore should reject {label}")
                    self.assertFalse(dst.exists())

    def test_restore_rejects_symlink_and_root_destinations(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            archive = _build_custom_archive(
                root / "ok.tar.gz",
                [("file", "server.cfg", b"ok\n", 0o600)],
            )
            real = root / "real"
            real.mkdir()
            link = root / "link"
            link.symlink_to(real)

            res_link = self._run("restore", str(archive), "--dest", str(link))
            self.assertNotEqual(res_link.returncode, 0)
            self.assertIn("symlink", res_link.stderr)

            res_root = self._run("restore", str(archive), "--dest", "/")
            self.assertNotEqual(res_root.returncode, 0)
            self.assertIn("root", res_root.stderr)

            # Symlink inside destination along member path.
            dst = root / "dst_inner_link"
            dst.mkdir()
            (dst / "server.cfg").symlink_to(real / "target")
            res_inner = self._run("restore", str(archive), "--dest", str(dst), "--yes")
            self.assertNotEqual(res_inner.returncode, 0)
            self.assertIn("symlink", res_inner.stderr)

    def test_backup_keep_retention_pruning(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            src = root / "cstrike"
            out = root / "backups"
            _write_file(src / "server.cfg", b"v1\n", 0o600)

            for i in range(4):
                res = self._run("backup", "--source", str(src), "--out", str(out), "--keep", "2")
                self.assertEqual(res.returncode, 0, res.stderr)
                # Ensure distinct mtimes for deterministic ordering across fast filesystems.
                for idx, arc in enumerate(sorted(out.glob("reze-backup-*.tar.gz"))):
                    ts = 1_700_000_000 + i * 10 + idx
                    os.utime(arc, (ts, ts))

            remaining = sorted(out.glob("reze-backup-*.tar.gz"))
            sidecars = sorted(out.glob("reze-backup-*.tar.gz.sha256"))
            self.assertEqual(len(remaining), 2)
            self.assertEqual(len(sidecars), 2)
            for arc in remaining:
                self.assertTrue(Path(f"{arc}.sha256").is_file())

    def test_restore_preserves_existing_dest_mode(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            archive = _build_custom_archive(
                root / "ok.tar.gz",
                [("file", "server.cfg", b"ok\n", 0o600)],
            )
            dst = root / "existing_cstrike"
            dst.mkdir()
            os.chmod(dst, 0o755)
            res = self._run("restore", str(archive), "--dest", str(dst))
            self.assertEqual(res.returncode, 0, res.stderr)
            self.assertEqual(stat.S_IMODE(dst.stat().st_mode), 0o755)
            self.assertEqual(stat.S_IMODE((dst / "server.cfg").stat().st_mode), 0o600)

    def test_backup_volume_uses_minimal_dac_read_search_cap(self):
        script = BACKUP_SH.read_text(encoding="utf-8")
        self.assertIn(
            "--read-only --network none --cap-drop ALL --cap-add DAC_READ_SEARCH --security-opt no-new-privileges",
            script,
        )
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            fake_bin = root / "bin"
            fake_bin.mkdir()
            log_file = root / "docker.args"
            fake_docker = fake_bin / "docker"
            fake_docker.write_text(
                "#!/usr/bin/env python3\n"
                "import io, sys, tarfile\n"
                f"log = open({str(log_file)!r}, 'a', encoding='utf-8')\n"
                "log.write(' '.join(sys.argv[1:]) + '\\n')\n"
                "log.close()\n"
                "if sys.argv[1:3] == ['volume', 'inspect']:\n"
                "    sys.exit(0)\n"
                "if sys.argv[1] == 'run':\n"
                "    with tarfile.open(fileobj=sys.stdout.buffer, mode='w|') as tf:\n"
                "        data = b'hostname Vol\\n'\n"
                "        ti = tarfile.TarInfo('server.cfg')\n"
                "        ti.size = len(data)\n"
                "        ti.mode = 0o600\n"
                "        tf.addfile(ti, io.BytesIO(data))\n"
                "    sys.exit(0)\n"
                "sys.exit(1)\n",
                encoding="utf-8",
            )
            os.chmod(fake_docker, 0o755)
            out = root / "backups"
            env = os.environ.copy()
            env["PATH"] = f"{fake_bin}:{env.get('PATH', '')}"
            res = subprocess.run(
                [str(BACKUP_SH), "backup", "--volume", "reze-test-data", "--out", str(out)],
                env=env,
                capture_output=True,
                text=True,
                check=False,
            )
            self.assertEqual(res.returncode, 0, res.stderr)
            logged = log_file.read_text(encoding="utf-8")
            self.assertIn("--cap-drop ALL --cap-add DAC_READ_SEARCH", logged)
            self.assertIn("--read-only --network none", logged)
            self.assertIn("source=reze-test-data,target=/source,readonly", logged)
            archive = next(out.glob("reze-backup-*.tar.gz"))
            self.assertEqual(self._run("verify", str(archive)).returncode, 0)
            # Ensure no uncompressed staging tar was left behind.
            self.assertEqual(list(out.glob(".reze-volume-stream.*")), [])

    def test_backup_volume_empty_and_docker_failure_safety(self):
        script = BACKUP_SH.read_text(encoding="utf-8")
        self.assertNotIn("TMP_STREAM", script)
        for mode, expect_rc in (("empty", 0), ("fail_empty", 1), ("fail_after_tar", 1)):
            with self.subTest(mode=mode), tempfile.TemporaryDirectory() as tmp:
                root = Path(tmp)
                fake_bin = root / "bin"
                fake_bin.mkdir()
                fake_docker = fake_bin / "docker"
                if mode == "empty":
                    body = "import sys, tarfile\nwith tarfile.open(fileobj=sys.stdout.buffer, mode='w|'): pass\nsys.exit(0)\n"
                elif mode == "fail_empty":
                    body = "import sys\nsys.stderr.write('boom\\n')\nsys.exit(2)\n"
                else:
                    body = (
                        "import io, sys, tarfile\n"
                        "with tarfile.open(fileobj=sys.stdout.buffer, mode='w|') as tf:\n"
                        "    d = b'rcon_password x\\n'\n"
                        "    ti = tarfile.TarInfo('server.cfg'); ti.size = len(d); ti.mode = 0o600\n"
                        "    tf.addfile(ti, io.BytesIO(d))\n"
                        "sys.exit(1)\n"
                    )
                fake_docker.write_text(
                    "#!/usr/bin/env python3\nimport sys\n"
                    "if sys.argv[1:3] == ['volume', 'inspect']: sys.exit(0)\n"
                    f"if sys.argv[1] == 'run':\n    exec({body!r})\n"
                    "sys.exit(1)\n",
                    encoding="utf-8",
                )
                os.chmod(fake_docker, 0o755)
                out = root / "backups"
                env = os.environ.copy()
                env["PATH"] = f"{fake_bin}:{env.get('PATH', '')}"
                res = subprocess.run(
                    [str(BACKUP_SH), "backup", "--volume", "reze-test-data", "--out", str(out)],
                    env=env, capture_output=True, text=True, check=False,
                )
                if expect_rc == 0:
                    self.assertEqual(res.returncode, 0, res.stderr)
                    self.assertEqual(len(list(out.glob("reze-backup-*.tar.gz"))), 1)
                else:
                    self.assertNotEqual(res.returncode, 0)
                    self.assertIn("docker volume stream failed", res.stderr)
                    self.assertEqual(list(out.glob("reze-backup-*")), [])
                    self.assertEqual(list(out.glob(".*.tmp")), [])
                    self.assertEqual(list(out.glob(".reze-volume-status.*")), [])

    def test_unencrypted_warning_and_usage_security_note(self):
        hlp = self._run("--help")
        self.assertEqual(hlp.returncode, 0)
        self.assertIn("Security note", hlp.stdout)
        self.assertIn("rcon_password", hlp.stdout)
        self.assertIn("--encrypt", hlp.stdout)
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            src = root / "cstrike"
            out = root / "backups"
            _write_file(src / "server.cfg", b"hostname Warn\n", 0o600)
            res = self._run("backup", "--source", str(src), "--out", str(out))
            self.assertEqual(res.returncode, 0, res.stderr)
            self.assertIn("unencrypted", res.stderr.lower())

    def test_encrypted_backup_verify_restore_roundtrip_and_wrong_passphrase(self):
        secret = "s3cr3t-passphrase-for-test"
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            src = root / "cstrike"
            out = root / "backups"
            dst = root / "restored"
            self._populate_cstrike(src)
            pass_file = root / "pass.txt"
            _write_file(pass_file, f"{secret}\n".encode("utf-8"), 0o600)
            wrong_file = root / "wrong.txt"
            _write_file(wrong_file, b"wrong-passphrase\n", 0o600)

            res = self._run("backup", "--source", str(src), "--out", str(out), "--encrypt", "--passphrase-file", str(pass_file))
            self.assertEqual(res.returncode, 0, res.stderr)
            self.assertNotIn(secret, res.stdout + res.stderr)
            archive = next(out.glob("reze-backup-*.tar.gz.enc"))
            sha_file = Path(f"{archive}.sha256")
            self.assertEqual(stat.S_IMODE(archive.stat().st_mode), 0o600)
            self.assertEqual(stat.S_IMODE(sha_file.stat().st_mode), 0o600)
            # Ciphertext must use the versioned REZEENC1 Encrypt-then-MAC envelope.
            raw = archive.read_bytes()
            self.assertTrue(raw.startswith(b"REZEENC1"))
            self.assertNotEqual(raw[:2], b"\x1f\x8b")
            self.assertNotEqual(raw[:8], b"Salted__")

            # Missing passphrase fails closed.
            self.assertNotEqual(self._run("verify", str(archive)).returncode, 0)
            # Wrong passphrase fails closed cleanly via HMAC before decryption.
            bad = self._run("verify", str(archive), "--passphrase-file", str(wrong_file))
            self.assertNotEqual(bad.returncode, 0)
            self.assertIn("authentication failed", bad.stderr.lower())
            self.assertNotIn(secret, bad.stdout + bad.stderr)
            # Correct passphrase file verifies.
            ver = self._run("verify", str(archive), "--passphrase-file", str(pass_file))
            self.assertEqual(ver.returncode, 0, ver.stderr)
            self.assertIn("SHA-256 OK", ver.stdout)
            # Restore via --passphrase-env works and preserves 0600 on sensitive files.
            env = os.environ.copy()
            env["REZE_TEST_PASS"] = secret
            rst = subprocess.run(
                [str(BACKUP_SH), "restore", str(archive), "--dest", str(dst), "--passphrase-env", "REZE_TEST_PASS"],
                env=env, capture_output=True, text=True, check=False,
            )
            self.assertEqual(rst.returncode, 0, rst.stderr)
            self.assertNotIn(secret, rst.stdout + rst.stderr)
            self.assertEqual((dst / "server.cfg").read_bytes(), b'rcon_password "secret"\n')
            self.assertEqual(stat.S_IMODE((dst / "server.cfg").stat().st_mode), 0o600)
            self.assertEqual(stat.S_IMODE((dst / "addons/reze/data/discord_bot/bot.secret.json").stat().st_mode), 0o600)
            # Tampered ciphertext fails SHA-256 sidecar verification.
            archive.write_bytes(raw + b"\x00")
            tampered = self._run("verify", str(archive), "--passphrase-file", str(pass_file))
            self.assertNotEqual(tampered.returncode, 0)
            self.assertIn("SHA-256 mismatch", tampered.stderr)

    def test_encrypted_archive_tamper_detection_with_recomputed_sidecar(self):
        secret = "tamper-test-passphrase"
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            src = root / "cstrike"
            out = root / "backups"
            _write_file(src / "server.cfg", b'rcon_password "s"\n', 0o600)
            pass_file = root / "pass.txt"
            _write_file(pass_file, f"{secret}\n".encode("utf-8"), 0o600)
            res = self._run("backup", "--source", str(src), "--out", str(out), "--encrypt", "--passphrase-file", str(pass_file))
            self.assertEqual(res.returncode, 0, res.stderr)
            archive = next(out.glob("reze-backup-*.tar.gz.enc"))
            orig = bytearray(archive.read_bytes())

            def write_with_sidecar(data: bytes) -> None:
                archive.write_bytes(data)
                digest = hashlib.sha256(data).hexdigest()
                Path(f"{archive}.sha256").write_text(f"{digest}  {archive.name}\n", encoding="utf-8")

            # Flipped ciphertext byte (after 8B magic + 16B salt).
            flipped_ct = bytearray(orig)
            flipped_ct[24] ^= 0x01
            # Flipped salt byte.
            flipped_salt = bytearray(orig)
            flipped_salt[8] ^= 0x01
            # Flipped MAC tag byte (last 32B).
            flipped_mac = bytearray(orig)
            flipped_mac[-1] ^= 0x01
            cases = [
                ("flipped_ciphertext", bytes(flipped_ct), "authentication failed"),
                ("flipped_salt", bytes(flipped_salt), "authentication failed"),
                ("flipped_mac", bytes(flipped_mac), "authentication failed"),
                ("truncated_short", bytes(orig[:40]), "invalid or truncated"),
                ("truncated_unaligned", bytes(orig[:-1]), "invalid or truncated"),
                ("legacy_format", b"Salted__" + (b"\x00" * 72), "unsupported encrypted archive format"),
            ]
            for label, payload, expected in cases:
                with self.subTest(label=label):
                    write_with_sidecar(payload)
                    ver = self._run("verify", str(archive), "--passphrase-file", str(pass_file))
                    self.assertNotEqual(ver.returncode, 0)
                    self.assertIn(expected, ver.stderr.lower())
                    dst = root / f"dst_{label}"
                    rst = self._run("restore", str(archive), "--dest", str(dst), "--passphrase-file", str(pass_file))
                    self.assertNotEqual(rst.returncode, 0)
                    self.assertFalse(dst.exists())

    def test_encrypted_backup_drains_large_stderr_and_uses_fd_pass(self):
        import shutil

        real_openssl = shutil.which("openssl")
        self.assertIsNotNone(real_openssl)
        secret = "stderr-drain-passphrase"
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            src = root / "cstrike"
            out = root / "backups"
            fake_bin = root / "bin"
            fake_bin.mkdir()
            log_file = root / "openssl.argv"
            _write_file(src / "server.cfg", b"hostname Drain\n", 0o600)
            pass_file = root / "pass.txt"
            _write_file(pass_file, f"{secret}\n".encode("utf-8"), 0o600)
            wrapper = fake_bin / "openssl"
            wrapper.write_text(
                "#!/usr/bin/env python3\n"
                "import os, sys\n"
                f"with open({str(log_file)!r}, 'a', encoding='utf-8') as f:\n"
                "    f.write(' '.join(sys.argv[1:]) + '\\n')\n"
                "sys.stderr.write('W' * 196608)\n"
                "sys.stderr.flush()\n"
                f"os.execv({real_openssl!r}, [{real_openssl!r}, *sys.argv[1:]])\n",
                encoding="utf-8",
            )
            os.chmod(wrapper, 0o755)
            env = os.environ.copy()
            env["PATH"] = f"{fake_bin}:{env.get('PATH', '')}"
            bkp = subprocess.run(
                [str(BACKUP_SH), "backup", "--source", str(src), "--out", str(out), "--encrypt", "--passphrase-file", str(pass_file)],
                env=env, capture_output=True, text=True, timeout=15, check=False,
            )
            self.assertEqual(bkp.returncode, 0, bkp.stderr)
            archive = next(out.glob("reze-backup-*.tar.gz.enc"))
            ver = subprocess.run(
                [str(BACKUP_SH), "verify", str(archive), "--passphrase-file", str(pass_file)],
                env=env, capture_output=True, text=True, timeout=15, check=False,
            )
            self.assertEqual(ver.returncode, 0, ver.stderr)
            logged = log_file.read_text(encoding="utf-8")
            self.assertIn("-pass fd:", logged)
            self.assertNotIn(secret, logged)


class _MockA2SServer:
    def __init__(self, mode: str) -> None:
        self.mode = mode
        self.sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        self.sock.bind(("127.0.0.1", 0))
        self.sock.settimeout(0.2)
        self.port = self.sock.getsockname()[1]
        self._stop = threading.Event()
        self._thread = threading.Thread(target=self._serve, daemon=True)

    def __enter__(self) -> "_MockA2SServer":
        self._thread.start()
        return self

    def __exit__(self, *exc) -> None:
        self._stop.set()
        self._thread.join(timeout=1.0)
        self.sock.close()

    def _serve(self) -> None:
        challenge = b"\x11\x22\x33\x44"
        while not self._stop.is_set():
            try:
                data, addr = self.sock.recvfrom(2048)
            except TimeoutError:
                continue
            except OSError:
                break
            if self.mode == "timeout":
                continue
            if self.mode == "bad_header":
                self.sock.sendto(b"BAD!", addr)
            elif self.mode == "info_new":
                self.sock.sendto(b"\xff\xff\xff\xffI\x30ReZE\x00", addr)
            elif self.mode == "info_old":
                self.sock.sendto(b"\xff\xff\xff\xffm127.0.0.1:27099\x00", addr)
            elif self.mode == "challenge_then_info":
                if data == healthcheck.A2S_INFO_QUERY:
                    self.sock.sendto(b"\xff\xff\xff\xffA" + challenge, addr)
                elif data == healthcheck.A2S_INFO_QUERY + challenge:
                    self.sock.sendto(b"\xff\xff\xff\xffI\x30ReZE\x00", addr)
            elif self.mode == "challenge_loop":
                self.sock.sendto(b"\xff\xff\xff\xffA" + challenge, addr)


class _MockFastDLHandler(http.server.BaseHTTPRequestHandler):
    status_code = 200
    body = b"ok\n"

    def do_GET(self):  # noqa: N802
        if self.path == "/healthz":
            self.send_response(self.status_code)
            self.end_headers()
            self.wfile.write(self.body)
            return
        self.send_response(404)
        self.end_headers()

    def log_message(self, format, *args):  # noqa: A002
        return


class HealthcheckTest(unittest.TestCase):
    def _make_fake_proc(self, root: Path, pid: int, comm: str, state: str = "S") -> None:
        p = root / str(pid)
        p.mkdir(parents=True)
        (p / "comm").write_text(f"{comm}\n", encoding="utf-8")
        (p / "stat").write_text(f"{pid} ({comm}) {state} 1 1 1 0\n", encoding="utf-8")

    def test_find_hlds_pid(self):
        with tempfile.TemporaryDirectory() as tmp:
            proc = Path(tmp)
            self._make_fake_proc(proc, 100, "bash")
            self._make_fake_proc(proc, 200, "hlds_linux", state="Z")
            self.assertIsNone(healthcheck.find_hlds_pid(proc))
            self._make_fake_proc(proc, 300, "hlds_linux", state="S")
            self.assertEqual(healthcheck.find_hlds_pid(proc), 300)

    def test_probe_a2s_variants(self):
        for mode in ("info_new", "info_old", "challenge_then_info"):
            with self.subTest(mode=mode), _MockA2SServer(mode) as srv:
                ok, reason = healthcheck.probe_a2s("127.0.0.1", srv.port, timeout=1.0)
                self.assertTrue(ok, reason)

        for mode, needle in (
            ("timeout", "timeout"),
            ("bad_header", "invalid"),
            ("challenge_loop", "repeated"),
        ):
            with self.subTest(mode=mode), _MockA2SServer(mode) as srv:
                ok, reason = healthcheck.probe_a2s("127.0.0.1", srv.port, timeout=0.35)
                self.assertFalse(ok)
                self.assertIn(needle, reason)

    def test_probe_fastdl(self):
        server = http.server.HTTPServer(("127.0.0.1", 0), _MockFastDLHandler)
        port = server.server_address[1]
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            _MockFastDLHandler.status_code = 200
            _MockFastDLHandler.body = b"ok\n"
            self.assertEqual(healthcheck.probe_fastdl("127.0.0.1", port, timeout=1.0), (True, "ok"))

            _MockFastDLHandler.status_code = 503
            ok, reason = healthcheck.probe_fastdl("127.0.0.1", port, timeout=1.0)
            self.assertFalse(ok)
            self.assertIn("503", reason)

            _MockFastDLHandler.status_code = 200
            _MockFastDLHandler.body = b"nope\n"
            ok, reason = healthcheck.probe_fastdl("127.0.0.1", port, timeout=1.0)
            self.assertFalse(ok)
            self.assertIn("unexpected body", reason)
        finally:
            server.shutdown()
            server.server_close()
            thread.join(timeout=1.0)

    def test_run_healthcheck_and_cli_env(self):
        with tempfile.TemporaryDirectory() as tmp:
            proc = Path(tmp)
            with _MockA2SServer("challenge_then_info") as a2s:
                ok, reason = healthcheck.run_healthcheck(
                    "127.0.0.1", a2s.port, 1.0, False, 0, proc_dir=proc
                )
                self.assertFalse(ok)
                self.assertIn("not running", reason)

                self._make_fake_proc(proc, 4242, "hlds_linux", state="S")
                ok, reason = healthcheck.run_healthcheck(
                    "127.0.0.1", a2s.port, 1.0, False, 0, proc_dir=proc
                )
                self.assertTrue(ok, reason)

                server = http.server.HTTPServer(("127.0.0.1", 0), _MockFastDLHandler)
                fdl_port = server.server_address[1]
                _MockFastDLHandler.status_code = 200
                _MockFastDLHandler.body = b"ok\n"
                thread = threading.Thread(target=server.serve_forever, daemon=True)
                thread.start()
                try:
                    with mock.patch.dict(
                        os.environ,
                        {"PORT": str(a2s.port), "FASTDL": "1", "FASTDL_PORT": str(fdl_port)},
                        clear=False,
                    ), mock.patch.object(healthcheck, "find_hlds_pid", return_value=4242):
                        self.assertEqual(healthcheck.main([]), 0)
                finally:
                    server.shutdown()
                    server.server_close()
                    thread.join(timeout=1.0)


if __name__ == "__main__":
    unittest.main()

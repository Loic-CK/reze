#!/usr/bin/env python3
"""Container CLI tests: no real Docker daemon or runtime is needed."""

import importlib.util
import io
import os
from pathlib import Path
import re
import shlex
import shutil
import subprocess
import sys
import tarfile
import tempfile
import unittest
from unittest import mock


ROOT = Path(__file__).resolve().parent.parent
sys.dont_write_bytecode = True
SPEC = importlib.util.spec_from_file_location("reze_docker", ROOT / "scripts/docker.py")
docker = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(docker)


class DockerTest(unittest.TestCase):
    def test_help_does_not_require_docker(self):
        result = subprocess.run(["bash", str(ROOT / "scripts/docker.sh"), "--help"],
                                capture_output=True, text=True, check=False)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("provision", result.stdout)
        self.assertIn("verify", result.stdout)
        self.assertIn("cross-build", result.stdout)
        result = subprocess.run([str(ROOT / "scripts/mac-dev.sh"), "help"],
                                capture_output=True, text=True, check=False)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("No command switches the global Docker context", result.stdout)

    def test_missing_cli_and_daemon_have_actionable_errors(self):
        with mock.patch.object(docker.shutil, "which", return_value=None):
            with self.assertRaisesRegex(RuntimeError, "Docker CLI not found"):
                docker.require_docker()
        with mock.patch.object(docker.shutil, "which", return_value="/usr/bin/docker"), \
             mock.patch.object(docker.subprocess, "run",
                               return_value=subprocess.CompletedProcess([], 1, "", "connection refused")):
            with self.assertRaisesRegex(RuntimeError, "Start Docker Desktop/Engine"):
                docker.require_docker()

    def test_run_is_amd64_nonprivileged_and_has_no_host_mount_or_published_port(self):
        args = docker.parser().parse_args(["--volume", "reze-test", "test"])
        command = docker.run_arguments(args, "test", list(docker.DEFAULT_SCENARIOS))
        self.assertEqual(command[command.index("--platform") + 1], "linux/amd64")
        self.assertIn("type=volume,source=reze-test,target=/workspace", command)
        self.assertIn("reze-test-runner", command)
        self.assertIn("no-new-privileges", command)
        self.assertIn("ALL", command)
        for unsafe in ("--privileged", "--network=host", "-p", "--publish", "-v", "/var/run/docker.sock"):
            self.assertNotIn(unsafe, command)

    def test_cross_build_is_arm64_and_uses_isolated_volume(self):
        args = docker.parser().parse_args([
            "--volume", "reze-test", "--cross-image", "reze-cross:test", "cross-build",
        ])
        command = docker.run_arguments(
            args, "cross-build", [], "linux/arm64", args.cross_image, "reze-test-cross")
        self.assertEqual(command[command.index("--platform") + 1], "linux/arm64")
        self.assertIn("reze-cross:test", command)
        self.assertIn("type=volume,source=reze-test-cross,target=/workspace", command)
        self.assertNotIn("type=volume,source=reze-test,target=/workspace", command)

    def test_watchdog_scale_is_forwarded_only_when_explicit(self):
        args = docker.parser().parse_args(["--watchdog-scale", "4", "test"])
        command = docker.run_arguments(args, "test", list(docker.DEFAULT_SCENARIOS))
        self.assertIn("REZE_JS_WATCHDOG_SCALE=4", command)
        with self.assertRaisesRegex(ValueError, "1..16"):
            docker.main(["--watchdog-scale", "17", "volume"])

    def test_volume_paths_and_scenario_options_are_rejected_before_docker(self):
        for args in (["--volume", "/host/runtime", "build"], ["--jobs", "0", "build"],
                     ["test", "../start.sh"], ["test", "tests/../../start.sh"],
                     ["test", "/etc/passwd"]):
            with self.subTest(args=args), mock.patch.object(docker, "require_docker") as require:
                with self.assertRaises(ValueError):
                    docker.main(args)
                require.assert_not_called()

    def test_snapshot_uses_working_contents_and_excludes_runtime_and_credentials(self):
        with tempfile.TemporaryDirectory(dir=ROOT) as tmp:
            root = Path(tmp)
            files = {
                "VERSION": "9.8.7\n", "scripts/deploy.sh": "#!/bin/bash\n",
                "scripts/install.sh": "#!/bin/bash\n", "native/src/new.cpp": "changed source\n",
                ".git/config": "credentials", ".env": "secret", "hlds/server.cfg": "rcon secret",
                "sdk/header.h": "vendor", "build/native/plugin.so": "binary",
            }
            for name, content in files.items():
                target = root / name
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_text(content)
            listed = b"\0".join(os.fsencode(name) for name in [*files, "native/src/deleted.cpp"])
            output = io.BytesIO()
            with mock.patch.object(docker.subprocess, "check_output", return_value=listed) as listing:
                docker.write_snapshot(root, output, False)
                self.assertNotIn("--others", listing.call_args.args[0])
            with tarfile.open(fileobj=io.BytesIO(output.getvalue())) as archive:
                self.assertEqual(set(archive.getnames()), {
                    "source/VERSION", "source/scripts/deploy.sh",
                    "source/scripts/install.sh", "source/native/src/new.cpp",
                })
                self.assertEqual(archive.extractfile("source/native/src/new.cpp").read(),
                                 b"changed source\n")
            with mock.patch.object(docker.subprocess, "check_output", return_value=listed) as listing:
                docker.write_snapshot(root, io.BytesIO(), True)
                self.assertIn("--others", listing.call_args.args[0])
                self.assertIn("--exclude-standard", listing.call_args.args[0])

    def test_snapshot_rejects_source_symlinks(self):
        with tempfile.TemporaryDirectory(dir=ROOT) as tmp:
            root = Path(tmp)
            (root / "scripts").mkdir()
            (root / "secret").write_text("not a source")
            (root / "scripts/link.py").symlink_to(root / "secret")
            with mock.patch.object(docker.subprocess, "check_output", return_value=b"scripts/link.py"):
                with self.assertRaisesRegex(ValueError, "symlinks"):
                    docker.source_paths(root, False)

    def test_failed_container_exit_is_propagated(self):
        image = subprocess.CompletedProcess([], 0)
        process = mock.MagicMock()
        process.wait.return_value = 37
        process.__enter__.return_value = process
        with mock.patch.object(docker, "require_docker"), \
             mock.patch.object(docker, "write_snapshot") as write, \
             mock.patch.object(docker.subprocess, "run", return_value=image), \
             mock.patch.object(docker.subprocess, "Popen", return_value=process) as run:
            self.assertEqual(docker.main(["test"]), 37)
            self.assertIs(write.call_args.args[1], process.stdin)
            process.stdin.close.assert_called_once()
            self.assertEqual(run.call_args.args[0][-3:], list(docker.DEFAULT_SCENARIOS))

    def test_image_context_is_only_container_support_directory(self):
        with mock.patch.object(docker, "require_docker"), \
             mock.patch.object(docker, "docker_platform",
                               return_value=("linux/amd64", "server-amd64")), \
             mock.patch.object(docker.subprocess, "call", return_value=0) as call:
            self.assertEqual(docker.main(["image"]), 0)
            self.assertEqual(call.call_count, 2)
            commands = [item.args[0] for item in call.call_args_list]
            self.assertEqual(commands[0][-1], str(ROOT / "scripts/docker"))
            self.assertIn("linux/amd64", commands[0])
            self.assertIn("server-amd64", commands[1])
            self.assertIn("linux/amd64", commands[1])

    def test_server_runtime_publishes_only_requested_ports(self):
        args = docker.parser().parse_args([
            "--volume", "reze-test", "server", "--game-port", "27123",
            "--fastdl-url", "https://play.example/cstrike/", "--fastdl-port", "8088",
        ])
        command = docker.runtime_arguments(args, "linux/amd64")
        self.assertIn("27123:27123/udp", command)
        self.assertIn("27123:27123/tcp", command)
        self.assertIn("8088:8088/tcp", command)
        self.assertIn("FASTDL_URL=https://play.example/cstrike/", command)
        self.assertIn("FASTDL_BIND=0.0.0.0", command)
        self.assertIn("FASTDL_PUBLIC_URL=https://play.example", command)
        self.assertFalse(any(
            item.startswith("FASTDL_TRUSTED_PROXIES=")
            for item in command
        ))
        self.assertIn("no-new-privileges", command)
        self.assertNotIn("--network=host", command)
        self.assertNotIn("27015", " ".join(command))

        scaled = docker.parser().parse_args([
            "--watchdog-scale", "4", "server", "--game-port", "27123",
        ])
        self.assertIn("REZE_JS_WATCHDOG_SCALE=4",
                      docker.runtime_arguments(scaled, "linux/amd64"))

    def test_server_rejects_live_port_and_private_fastdl_url(self):
        for command in (
            ["server", "--game-port", "27015"],
            ["server", "--fastdl-url", "play.example"],
            ["server", "--game-port", "8080", "--fastdl-url", "https://play.example"],
        ):
            args = docker.parser().parse_args(command)
            with self.assertRaises(ValueError):
                docker.validate_server_options(args)

    def test_docker_platform_rejects_arm_emulation(self):
        with mock.patch.object(docker.subprocess, "run", return_value=subprocess.CompletedProcess(
                [], 0, "linux/aarch64\n", "")):
            with self.assertRaisesRegex(RuntimeError, "filesystem module"):
                docker.docker_platform()

    def test_prebuilt_commands_preserve_no_build_contract(self):
        args = docker.parser().parse_args([
            "test", "--no-native-build", "tests/reze_native_phase_a.scenario",
        ])
        image = subprocess.CompletedProcess([], 0)
        process = mock.MagicMock()
        process.wait.return_value = 0
        process.__enter__.return_value = process
        with mock.patch.object(docker, "require_docker"), \
             mock.patch.object(docker.subprocess, "run", return_value=image), \
             mock.patch.object(docker.subprocess, "Popen", return_value=process) as run, \
             mock.patch.object(docker, "write_snapshot"):
            self.assertEqual(docker.main([
                "test", "--no-native-build", "tests/reze_native_phase_a.scenario",
            ]), 0)
        command = run.call_args.args[0]
        self.assertEqual(command[-2:], ["--no-native-build", "tests/reze_native_phase_a.scenario"])

        parsed = docker.parser().parse_args(["server", "--no-prepare", "--game-port", "27123"])
        self.assertTrue(parsed.no_prepare)
        with mock.patch.object(docker, "container_running", return_value=(False, False)), \
             mock.patch.object(docker, "run_dev", return_value=0) as run_dev, \
             mock.patch.object(docker.subprocess, "run",
                               return_value=subprocess.CompletedProcess([], 0, "id\n", "")), \
             mock.patch.object(docker, "server_logs", return_value=(
                       "ReGameDLL version: 5.30\nMetamod-r v1.3\n")):
            with mock.patch.object(docker.time, "monotonic",
                                   side_effect=[0, 1, 25, 25, 25]):
                self.assertEqual(docker.start_server(parsed, "linux/amd64"), 0)
        run_dev.assert_called_once_with(parsed, "deploy", [])

    def test_container_entrypoint_shell_syntax(self):
        subprocess.run(["bash", "-n", str(ROOT / "scripts/docker/entrypoint.sh")], check=True)
        subprocess.run(["bash", "-n", str(ROOT / "scripts/docker/server-entrypoint.sh")], check=True)
        subprocess.run(["bash", "-n", str(ROOT / "scripts/mac-dev.sh")], check=True)
        dockerfile = (ROOT / "scripts/docker/Dockerfile").read_text()
        entrypoint = (ROOT / "scripts/docker/entrypoint.sh").read_text()
        self.assertIn("AS cross", dockerfile)
        self.assertIn("g++-i686-linux-gnu", dockerfile)
        self.assertIn('REZE_BUILD_TYPE=RelWithDebInfo', dockerfile)
        self.assertIn("reze-source-tree.txt", entrypoint)
        self.assertIn("require_prebuilt_tree", entrypoint)

    def test_production_image_is_release_driven_and_first_run_bootstraps_steam(self):
        dockerfile = (ROOT / "scripts/docker/production.Dockerfile").read_text()
        entrypoint = (ROOT / "scripts/docker/production-entrypoint.sh").read_text()
        ci = (ROOT / ".github/workflows/release.yml").read_text()
        self.assertIn("build/docker/reze-native.tar.gz", dockerfile)
        self.assertIn("build/docker/reze-assets.tar.gz", dockerfile)
        self.assertIn("install-stack", dockerfile)
        self.assertIn("install-assets", dockerfile)
        self.assertIn("--no-amxx", dockerfile)
        self.assertIn(
            "COPY scripts/docker/healthcheck.py /usr/local/bin/reze-healthcheck",
            dockerfile,
        )
        self.assertIn("/usr/local/bin/reze-healthcheck", dockerfile.split("RUN chmod 755", 1)[1].split("&&", 1)[0])
        self.assertIn("--start-period=15m", dockerfile)
        self.assertIn('CMD ["/usr/local/bin/reze-healthcheck"]', dockerfile)
        self.assertNotIn("+app_update 90", dockerfile)
        self.assertIn("+app_update 90 -beta steam_legacy validate", entrypoint)
        self.assertIn(
            "python3 /opt/reze/scripts/install_assets.py configure-cstrike",
            entrypoint,
        )
        self.assertNotIn('if [[ ! -f "$CSTRIKE_DIR/server.cfg" ]]; then', entrypoint)
        # Upgrade syncs must refresh tracked configs while protecting only
        # user-local files, and reconcile JS modules with --delete.
        self.assertNotIn('--exclude="/cstrike/addons/reze/configs/"', entrypoint)
        self.assertIn('--exclude="/cstrike/addons/reze/configs/users.ini"', entrypoint)
        self.assertIn('--exclude="/cstrike/addons/reze/configs/*.local.json"', entrypoint)
        self.assertIn('--exclude="/cstrike/addons/reze/configs/maps/*.local.json"', entrypoint)
        self.assertIn('--exclude="/cstrike/addons/reze/configs/custom/"', entrypoint)
        self.assertIn("rsync -a --delete", entrypoint)
        self.assertIn('--filter="protect /custom/**"', entrypoint)
        self.assertIn('${IMAGE}:${CHANNEL_TAG}', ci)
        self.assertIn('CHANNEL_TAG="latest"', ci)
        self.assertIn("Build, boot-smoke, scan, SBOM & export server image", ci)
        # Stable install-stack/install-assets layer must precede volatile reze-native.tar.gz
        self.assertLess(
            dockerfile.index("install-assets"),
            dockerfile.index("build/docker/reze-native.tar.gz"),
        )
        subprocess.run(["bash", "-n", str(ROOT / "scripts/docker/production-entrypoint.sh")],
                       check=True)

    def test_root_dockerignore_excludes_bloat_and_allows_all_copy_sources(self):
        dockerignore = ROOT / ".dockerignore"
        self.assertTrue(dockerignore.is_file(), "root .dockerignore must exist")
        rules: list[tuple[bool, re.Pattern[str]]] = []
        for raw in dockerignore.read_text(encoding="utf-8").splitlines():
            line = raw.strip()
            if not line or line.startswith("#"):
                continue
            negated = line.startswith("!")
            pat = line[1:] if negated else line
            pat = pat.removeprefix("./").rstrip("/")
            # Translate Docker .dockerignore globs (**/, **, *, ?) to regex.
            regex = "^"
            i = 0
            while i < len(pat):
                if pat.startswith("**/", i):
                    regex += "(?:.*/)?"
                    i += 3
                elif pat.startswith("**", i):
                    regex += ".*"
                    i += 2
                elif pat[i] == "*":
                    regex += "[^/]*"
                    i += 1
                elif pat[i] == "?":
                    regex += "[^/]"
                    i += 1
                else:
                    regex += re.escape(pat[i])
                    i += 1
            regex += "(?:/.*)?$"
            rules.append((negated, re.compile(regex)))

        def is_ignored(rel_path: str) -> bool:
            ignored = False
            for negated, rx in rules:
                if rx.match(rel_path):
                    ignored = not negated
            return ignored

        for excluded in (
            ".git/config",
            "hlds/cstrike/server.cfg",
            "steamcmd/steamcmd.sh",
            "sdk/quickjs-ng/quickjs.c",
            "native/src/js_host.cpp",
            "build/native/reze_mm_i386.so",
            "build/installer-cache/yapb.tar.xz",
            "build/reze-assets-1.0.0.tar.gz",
            "build/docker/other.tar.gz",
            "tests/test_docker.py",
            "docs/OPERATIONS.md",
            ".cache/item",
            ".agents/skills/reze-roadmap/SKILL.md",
            ".idea/workspace.xml",
            ".freebuff/state",
            ".env",
            ".env.local",
            "configs/reze/rpg.local.json",
            "configs/reze/discord.secret.json",
            "configs/server.cfg",
            "configs/users.ini",
            "scripts/discord_bot/__pycache__/bot.cpython-314.pyc",
            "scripts/install/_common.pyc",
        ):
            self.assertTrue(is_ignored(excluded), f"expected ignored: {excluded}")

        self.assertFalse(is_ignored("build/docker"), "build/docker must be traversable")
        for df_name in ("production.Dockerfile", "ci-builder.Dockerfile"):
            df_text = (ROOT / "scripts/docker" / df_name).read_text(encoding="utf-8")
            copy_sources = self._extract_build_context_copy_sources(df_text)
            self.assertTrue(copy_sources, df_name)
            for src in copy_sources:
                self.assertFalse(
                    src.startswith("/opt/sonar-scanner"),
                    f"{df_name} multi-stage COPY source leaked into context check: {src}",
                )
                rel = src.rstrip("/")
                self.assertFalse(is_ignored(rel), f"{df_name} COPY source ignored: {src}")
                disk_path = ROOT / rel
                if disk_path.is_dir():
                    for child in disk_path.rglob("*"):
                        if child.is_file() and "__pycache__" not in child.parts and child.suffix != ".pyc":
                            child_rel = child.relative_to(ROOT).as_posix()
                            self.assertFalse(
                                is_ignored(child_rel),
                                f"{df_name} directory child ignored: {child_rel}",
                            )

    @staticmethod
    def _extract_build_context_copy_sources(dockerfile_text: str) -> list[str]:
        logical_lines: list[str] = []
        buf = ""
        for raw in dockerfile_text.splitlines():
            stripped = raw.rstrip()
            if stripped.endswith("\\"):
                buf += stripped[:-1] + " "
                continue
            logical_lines.append((buf + stripped).strip())
            buf = ""
        copy_sources: list[str] = []
        for line in logical_lines:
            if not line.startswith("COPY "):
                continue
            raw_tokens = shlex.split(line[5:])
            if any(t == "--from" or t.startswith("--from=") for t in raw_tokens):
                continue
            tokens = [t for t in raw_tokens if not t.startswith("--")]
            copy_sources.extend(tokens[:-1])
        return copy_sources

    def test_extract_build_context_copy_sources_skips_multistage_from(self):
        with tempfile.TemporaryDirectory() as external_dir:
            df_text = "\n".join([
                "FROM alpine AS stage",
                f"COPY --from=stage {external_dir}/ /opt/dest/",
                f"COPY --from stage {external_dir}/file /opt/file",
                "COPY --chown=reze:reze scripts/fetch-sdk.sh /tmp/fetch-sdk.sh",
                "COPY start.sh VERSION /opt/reze/",
            ])
            self.assertEqual(
                self._extract_build_context_copy_sources(df_text),
                ["scripts/fetch-sdk.sh", "start.sh", "VERSION"],
            )
        ci_df = (ROOT / "scripts/docker/ci-builder.Dockerfile").read_text(encoding="utf-8")
        ci_sources = self._extract_build_context_copy_sources(ci_df)
        self.assertEqual(ci_sources, ["scripts/fetch-sdk.sh", "scripts/lib/paths.sh"])

    @unittest.skipUnless(shutil.which("rsync"), "rsync not installed")
    def test_production_entrypoint_configs_rsync_preserves_operator_files(self):
        entrypoint = (ROOT / "scripts/docker/production-entrypoint.sh").read_text(encoding="utf-8")
        match = re.search(
            r'rsync -a --delete \\\n((?:[ \t]+--[^\n]+\\\n)+)'
            r'[ \t]+"\$SEED_DIR/hlds/cstrike/addons/reze/configs/" \\\n'
            r'[ \t]+"\$HLDS_DIR/cstrike/addons/reze/configs/"',
            entrypoint,
        )
        self.assertIsNotNone(match, "configs rsync -a --delete block not found")
        flag_tokens = shlex.split(match.group(1).replace("\\\n", " "))
        with tempfile.TemporaryDirectory() as tmp:
            src = Path(tmp) / "src"
            dst = Path(tmp) / "dst"
            src_files = {
                "users.ini": "SEED_USERS_INI\n",
                "foo.local.json": '{"from":"seed"}\n',
                "maps/ze_test.local.json": '{"from":"seed"}\n',
                "custom/x.json": '{"from":"seed"}\n',
                "managed.json": '{"version":2}\n',
                "new.json": '{"added":true}\n',
            }
            dst_files = {
                "users.ini": "OWNER_ADMIN_STEAMID\n",
                "foo.local.json": '{"from":"owner"}\n',
                "maps/ze_test.local.json": '{"from":"owner"}\n',
                "custom/x.json": '{"from":"owner"}\n',
                "custom/owner_only.json": '{"only":"owner"}\n',
                "owner_only.local.json": '{"only":"owner"}\n',
                "maps/owner_only.local.json": '{"only":"owner"}\n',
                "managed.json": '{"version":1}\n',
                "old.json": '{"retired":true}\n',
                "maps/ze_old.json": '{"retired":true}\n',
            }
            for root_dir, files in ((src, src_files), (dst, dst_files)):
                for rel, content in files.items():
                    path = root_dir / rel
                    path.parent.mkdir(parents=True, exist_ok=True)
                    path.write_text(content, encoding="utf-8")
            # Ensure src files have a newer mtime than dst (same-size, same-second
            # writes would otherwise be skipped by rsync -a quick-check).
            os.utime(dst / "managed.json", (1_700_000_000, 1_700_000_000))
            os.utime(src / "managed.json", (1_700_000_100, 1_700_000_100))
            subprocess.run(
                ["rsync", "-a", "--delete", *flag_tokens, f"{src}/", f"{dst}/"],
                check=True,
                capture_output=True,
                text=True,
            )
            for rel, expected in (
                ("users.ini", "OWNER_ADMIN_STEAMID\n"),
                ("foo.local.json", '{"from":"owner"}\n'),
                ("maps/ze_test.local.json", '{"from":"owner"}\n'),
                ("custom/x.json", '{"from":"owner"}\n'),
                ("custom/owner_only.json", '{"only":"owner"}\n'),
                ("owner_only.local.json", '{"only":"owner"}\n'),
                ("maps/owner_only.local.json", '{"only":"owner"}\n'),
                ("managed.json", '{"version":2}\n'),
                ("new.json", '{"added":true}\n'),
            ):
                self.assertEqual((dst / rel).read_text(encoding="utf-8"), expected, rel)
            for retired in ("old.json", "maps/ze_old.json"):
                self.assertFalse((dst / retired).exists(), f"expected deleted: {retired}")

    def test_production_entrypoint_replaces_stock_server_cfg_on_fresh_volume(self):
        entrypoint = (ROOT / "scripts/docker/production-entrypoint.sh").read_text(encoding="utf-8")
        self.assertIn("grep -qiE 'reze|rcon_password'", entrypoint)
        self.assertIn("docker exec <container> grep '^rcon_password'", entrypoint)
        self.assertIn('REZE_LANG', entrypoint)
        self.assertIn('--lang "$REZE_LANG"', entrypoint)
        # Extract the fresh-volume server.cfg guard and verify both stock & custom cases.
        match = re.search(
            r'(?ms)(    local generated_server_cfg=0\n.*?    fi)',
            entrypoint,
        )
        self.assertIsNotNone(match, "fresh-volume server.cfg guard not found")
        snippet = match.group(1)
        with tempfile.TemporaryDirectory() as tmp:
            cfg = Path(tmp) / "server.cfg"

            def run_guard(previous: str, content: str | None) -> tuple[bool, str]:
                if content is None:
                    cfg.unlink(missing_ok=True)
                else:
                    cfg.write_text(content, encoding="utf-8")
                script = (
                    "set -euo pipefail\n"
                    f'CSTRIKE_DIR="{tmp}"\n'
                    f'previous="{previous}"\n'
                    "fn() {\n"
                    f"{snippet}\n"
                    'echo "$generated_server_cfg"\n'
                    "}\n"
                    "fn\n"
                )
                proc = subprocess.run(["bash", "-c", script], capture_output=True, text=True, check=True)
                return cfg.exists(), proc.stdout.strip()

            # Stock Valve server.cfg on fresh volume is removed so configure-cstrike generates ReZE's.
            exists, flag = run_guard("", "sv_lan 0\nhostname \"Counter-Strike 1.6\"\n")
            self.assertFalse(exists)
            self.assertEqual(flag, "1")
            # Operator-supplied server.cfg with rcon_password is preserved.
            exists, flag = run_guard("", 'rcon_password "custom"\n')
            self.assertTrue(exists)
            self.assertEqual(flag, "0")
            # Operator-supplied server.cfg referencing ReZE is preserved.
            exists, flag = run_guard("", "// ReZE custom config\n")
            self.assertTrue(exists)
            self.assertEqual(flag, "0")
            # Existing volume (non-empty previous marker) never removes server.cfg.
            exists, flag = run_guard("3.0.0-beta.3", "sv_lan 0\n")
            self.assertTrue(exists)
            self.assertEqual(flag, "0")

    def test_dockerfiles_pin_digests_and_keep_build_stages_on_bullseye(self):
        pin_re = re.compile(r"^FROM\s+([^\s]+@sha256:[0-9a-f]{64})(?:\s+AS\s+(\S+))?$", re.MULTILINE)

        # production.Dockerfile: runtime on digest-pinned debian:trixie-slim, no archive.debian.org
        prod = (ROOT / "scripts/docker/production.Dockerfile").read_text(encoding="utf-8")
        prod_froms = pin_re.findall(prod)
        self.assertEqual(len(prod_froms), 1)
        self.assertTrue(prod_froms[0][0].startswith("debian:trixie-slim@sha256:"))
        self.assertNotIn("bullseye", prod)
        self.assertNotIn("archive.debian.org", prod)
        self.assertNotIn("Check-Valid-Until=false", prod)
        self.assertNotIn("cacert.pem", prod)
        self.assertNotIn("apt-get upgrade", prod)
        self.assertGreater(prod.index("ARG REZE_TAG"), prod.index("install-assets"))
        self.assertGreater(
            prod.index("chown -R reze:reze /opt/reze-seed"),
            prod.index("configure-cstrike"),
        )

        # .github/workflows/release.yml must verify every file under /opt/reze-seed is readable as UID 1000
        release_ci = (ROOT / ".github/workflows/release.yml").read_text(encoding="utf-8")
        self.assertIn('find /opt/reze-seed ! -readable', release_ci)

        # Dockerfile: server-base on digest-pinned trixie-slim; node/dev/cross stay on bullseye-slim
        dev_df = (ROOT / "scripts/docker/Dockerfile").read_text(encoding="utf-8")
        dev_stages = {alias: image for image, alias in pin_re.findall(dev_df)}
        self.assertTrue(dev_stages["node"].startswith("node:22-bullseye-slim@sha256:"))
        self.assertTrue(dev_stages["dev"].startswith("debian:bullseye-slim@sha256:"))
        self.assertTrue(dev_stages["cross"].startswith("debian:bullseye-slim@sha256:"))
        self.assertTrue(dev_stages["server-base"].startswith("debian:trixie-slim@sha256:"))
        self.assertRegex(dev_df, r"(?m)^FROM server-base AS server-amd64$")
        self.assertNotIn("cacert.pem", dev_df)
        self.assertNotIn("https://archive.debian.org", dev_df)
        self.assertNotIn("http://", dev_df)
        server_base_block = dev_df.split("AS server-base", 1)[1].split("AS server-amd64", 1)[0]
        self.assertNotIn("archive.debian.org", server_base_block)
        self.assertNotIn("Check-Valid-Until=false", server_base_block)
        self.assertIn("apt-get upgrade", server_base_block)

        # ci-builder.Dockerfile: both bases digest-pinned, no mutable cacert.pem, python3-yaml in ci-lint
        ci_df = (ROOT / "scripts/docker/ci-builder.Dockerfile").read_text(encoding="utf-8")
        all_froms = re.findall(r"(?m)^FROM\s+.+$", ci_df)
        ci_stages = {alias: image for image, alias in pin_re.findall(ci_df)}
        self.assertEqual(len(ci_stages), len(all_froms), "every FROM in ci-builder.Dockerfile must be digest-pinned")
        self.assertTrue(ci_stages["ci-lint"].startswith("node:24-trixie-slim@sha256:"))
        self.assertTrue(ci_stages["ci-native"].startswith("debian:bullseye-slim@sha256:"))
        self.assertNotIn("cacert.pem", ci_df)
        ci_lint_block = ci_df.split("AS ci-lint", 1)[1].split("AS ci-native", 1)[0]
        self.assertIn("python3-yaml", ci_lint_block)
        self.assertNotIn("archive.debian.org", ci_lint_block)
        self.assertNotIn("Check-Valid-Until=false", ci_lint_block)

    def test_production_entrypoint_writes_marker_atomically_after_configure(self):
        entrypoint = (ROOT / "scripts/docker/production-entrypoint.sh").read_text(encoding="utf-8")
        cfg_idx = entrypoint.index("configure-cstrike")
        mv_idx = entrypoint.index('mv -f "$marker_tmp" "$MARKER"')
        self.assertLess(cfg_idx, mv_idx)
        self.assertNotIn('printf \'%s\\n\' "$VERSION" > "$MARKER"', entrypoint)

        with tempfile.TemporaryDirectory() as tmp:
            data = Path(tmp) / "data"
            seed = Path(tmp) / "seed"
            opt = Path(tmp) / "opt"
            for d in (
                data / "hlds/cstrike/addons/reze/scripts",
                data / "hlds/cstrike/addons/reze/configs",
                data / "home",
                seed / "hlds/cstrike/addons/reze/scripts",
                seed / "hlds/cstrike/addons/reze/configs",
                opt / "scripts",
            ):
                d.mkdir(parents=True, exist_ok=True)
            marker = data / ".reze-seeded-version"
            fn_src = entrypoint.split("seed_reze() {", 1)[1].split("\n}\n", 1)[0]
            stub = opt / "scripts/install_assets.py"
            stub.write_text("import sys; sys.exit(int(sys.argv[-1]))\n", encoding="utf-8")

            def run_seed(rc: int) -> subprocess.CompletedProcess[str]:
                script = (
                    "set -euo pipefail\n"
                    f'DATA_DIR="{data}"\nSEED_DIR="{seed}"\n'
                    f'HLDS_DIR="{data}/hlds"\nCSTRIKE_DIR="{data}/hlds/cstrike"\n'
                    f'HOME="{data}/home"\nMARKER="{marker}"\nVERSION="3.0.0-test"\n'
                    # First seed only copies an empty tree. The lint image lacks rsync.
                    'rsync() { [[ "$#" == 3 && "$1" == -a ]] && cp -a "$2." "$3"; }\n'
                    "seed_reze() {"
                    + fn_src.replace(
                        "/opt/reze/scripts/install_assets.py configure-cstrike \"${cfg_args[@]}\"",
                        f'"{stub}" {rc}',
                    )
                    + "\n}\nseed_reze\n"
                )
                return subprocess.run(["bash", "-c", script], capture_output=True, text=True)

            failed = run_seed(1)
            self.assertEqual(failed.returncode, 1, failed.stderr)
            self.assertFalse(marker.exists(), "marker must not be written when configure-cstrike fails")

            succeeded = run_seed(0)
            self.assertEqual(succeeded.returncode, 0, succeeded.stderr)
            self.assertEqual(marker.read_text(encoding="utf-8").strip(), "3.0.0-test")
            self.assertEqual(list(data.glob(".reze-seeded-version.tmp.*")), [])

    def test_compose_has_healthcheck_and_caddyfile_example_exists(self):
        compose = (ROOT / "deploy/compose.yaml").read_text(encoding="utf-8")
        self.assertIn("${REZE_TAG:-beta}", compose)
        self.assertIn("/usr/local/bin/reze-healthcheck", compose)
        self.assertTrue((ROOT / "deploy/Caddyfile.example").is_file())
        backup = (ROOT / "scripts/backup.sh").read_text(encoding="utf-8")
        self.assertRegex(backup, r'debian:trixie-slim@sha256:[0-9a-f]{64}')


if __name__ == "__main__":
    unittest.main()

#!/usr/bin/env python3
"""Container CLI tests: no real Docker daemon or runtime is needed."""

import importlib.util
import io
import os
from pathlib import Path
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
        ci = (ROOT / "cloudbuild.release.yaml").read_text()
        self.assertIn("build/docker/reze-native.tar.gz", dockerfile)
        self.assertIn("build/docker/reze-assets.tar.gz", dockerfile)
        self.assertIn("install-stack", dockerfile)
        self.assertIn("install-assets", dockerfile)
        self.assertIn("--no-amxx", dockerfile)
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
        self.assertIn('server:$${CHANNEL_TAG}', ci)
        self.assertIn('CHANNEL_TAG=latest', ci)
        self.assertIn("publish-server-image", ci)
        # Stable install-stack/install-assets layer must precede volatile reze-native.tar.gz
        self.assertLess(
            dockerfile.index("install-assets"),
            dockerfile.index("build/docker/reze-native.tar.gz"),
        )
        subprocess.run(["bash", "-n", str(ROOT / "scripts/docker/production-entrypoint.sh")],
                       check=True)


if __name__ == "__main__":
    unittest.main()

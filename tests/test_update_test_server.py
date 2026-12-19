import os
from pathlib import Path
import stat
import subprocess
import tempfile
import unittest


ROOT = Path(__file__).resolve().parents[1]
SCRIPT = ROOT / "scripts" / "update-test-server.sh"


class UpdateTestServerTest(unittest.TestCase):
    def fake_docker_path(self, tmp: Path) -> tuple[Path, Path]:
        bin_dir = tmp / "bin"
        bin_dir.mkdir()
        docker_log = tmp / "docker.log"
        state_file = tmp / "container.state"
        state_file.write_text("running\n", encoding="utf-8")
        docker = bin_dir / "docker"
        docker.write_text(
            """#!/usr/bin/env bash
set -euo pipefail
printf '%q ' "$@" >> "$FAKE_DOCKER_LOG"
printf '\\n' >> "$FAKE_DOCKER_LOG"
if [[ "$1" == "image" && "$2" == "pull" ]]; then
  exit 0
fi
if [[ "$1" == "volume" && "$2" == "create" ]]; then
  printf '%s\\n' "$3"
  exit 0
fi
if [[ "$1" == "container" && "$2" == "inspect" ]]; then
  [[ -f "$FAKE_DOCKER_STATE" ]] || exit 1
  if [[ "${3:-}" == "--format" ]]; then
    if [[ "$4" == *"HostConfig.PortBindings"* ]]; then
      if [[ "${FAKE_DOCKER_LIVE:-0}" == "1" ]]; then
        echo '{"27099/tcp":[{"HostIp":"0.0.0.0","HostPort":"27015"}]}'
      else
        echo '{"27099/tcp":[{"HostIp":"0.0.0.0","HostPort":"27099"}]}'
      fi
    elif [[ "$4" == *"HostConfig.NetworkMode"* ]]; then
      if [[ "${FAKE_DOCKER_HOST_NETWORK:-0}" == "1" ]]; then
        echo '"host"'
      else
        echo '"default"'
      fi
    else
      echo "true 0"
    fi
  fi
  exit 0
fi
if [[ "$1" == "container" && "$2" == "rm" ]]; then
  rm -f "$FAKE_DOCKER_STATE"
  exit 0
fi
if [[ "$1" == "container" && "$2" == "run" ]]; then
  printf 'running\\n' > "$FAKE_DOCKER_STATE"
  echo 1234567890abcdef
  exit 0
fi
if [[ "$1" == "image" && "$2" == "inspect" ]]; then
  echo 2.0.7
  exit 0
fi
if [[ "$1" == "container" && "$2" == "logs" ]]; then
  exit 0
fi
echo "unexpected docker args: $*" >&2
exit 1
""",
            encoding="utf-8",
        )
        docker.chmod(docker.stat().st_mode | stat.S_IXUSR)
        return bin_dir, docker_log

    def run_script(self, tmp: Path, *args: str) -> subprocess.CompletedProcess[str]:
        bin_dir, docker_log = self.fake_docker_path(tmp)
        env = os.environ.copy()
        env.update(
            {
                "PATH": f"{bin_dir}:{env['PATH']}",
                "FAKE_DOCKER_LOG": str(docker_log),
                "FAKE_DOCKER_STATE": str(tmp / "container.state"),
                "REZE_TEST_STARTUP_WAIT": "1",
            }
        )
        return subprocess.run(
            [str(SCRIPT), *args],
            cwd=ROOT,
            env=env,
            capture_output=True,
            text=True,
            timeout=10,
            check=False,
        )

    def test_pulls_replaces_and_reuses_named_volume(self):
        with tempfile.TemporaryDirectory() as raw_tmp:
            tmp = Path(raw_tmp)
            result = self.run_script(
                tmp,
                "--tag",
                "v2.0.7",
                "--port",
                "27123",
                "--map",
                "de_dust2",
                "--maxplayers",
                "16",
            )
            self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
            calls = (tmp / "docker.log").read_text(encoding="utf-8").splitlines()
            joined = "\n".join(calls)
            self.assertIn(
                "image pull registry.gitlab.com/reze-cs/reze/server:v2.0.7",
                joined,
            )
            self.assertIn("container rm --force reze-test", joined)
            self.assertIn("volume create reze-test-data", joined)
            self.assertIn("27123:27099/udp", joined)
            self.assertIn("reze-test-data:/data", joined)
            self.assertIn("MAP=de_dust2", joined)
            self.assertIn("MAXPLAYERS=16", joined)
            # Hardened container defaults: init reaping, dropped capabilities,
            # and no privilege escalation.
            self.assertIn("--init", joined)
            self.assertIn("--cap-drop ALL", joined)
            self.assertIn("--security-opt no-new-privileges", joined)
            self.assertIn("version=2.0.7", result.stdout)

    def test_refuses_live_server_port(self):
        with tempfile.TemporaryDirectory() as raw_tmp:
            tmp = Path(raw_tmp)
            result = self.run_script(tmp, "--port", "27015")
            self.assertNotEqual(result.returncode, 0)
            self.assertIn("reserved for the live server", result.stderr)
            docker_log = tmp / "docker.log"
            self.assertTrue(not docker_log.exists() or docker_log.read_text(encoding="utf-8") == "")

    def test_refuses_replacing_existing_live_container(self):
        with tempfile.TemporaryDirectory() as raw_tmp:
            tmp = Path(raw_tmp)
            bin_dir, docker_log = self.fake_docker_path(tmp)
            env = os.environ.copy()
            env.update(
                {
                    "PATH": f"{bin_dir}:{env['PATH']}",
                    "FAKE_DOCKER_LOG": str(docker_log),
                    "FAKE_DOCKER_STATE": str(tmp / "container.state"),
                    "FAKE_DOCKER_LIVE": "1",
                    "REZE_TEST_STARTUP_WAIT": "1",
                }
            )
            result = subprocess.run(
                [str(SCRIPT), "--name", "reze"],
                cwd=ROOT,
                env=env,
                capture_output=True,
                text=True,
                timeout=10,
                check=False,
            )
            self.assertNotEqual(result.returncode, 0)
            self.assertIn("bound to live port 27015", result.stderr)
            self.assertNotIn("container rm", docker_log.read_text(encoding="utf-8"))

    def test_refuses_replacing_host_network_container(self):
        with tempfile.TemporaryDirectory() as raw_tmp:
            tmp = Path(raw_tmp)
            bin_dir, docker_log = self.fake_docker_path(tmp)
            env = os.environ.copy()
            env.update(
                {
                    "PATH": f"{bin_dir}:{env['PATH']}",
                    "FAKE_DOCKER_LOG": str(docker_log),
                    "FAKE_DOCKER_STATE": str(tmp / "container.state"),
                    "FAKE_DOCKER_HOST_NETWORK": "1",
                    "REZE_TEST_STARTUP_WAIT": "1",
                }
            )
            result = subprocess.run(
                [str(SCRIPT)],
                cwd=ROOT,
                env=env,
                capture_output=True,
                text=True,
                timeout=10,
                check=False,
            )
            self.assertNotEqual(result.returncode, 0)
            self.assertIn("host networking", result.stderr)
            self.assertNotIn("container rm", docker_log.read_text(encoding="utf-8"))

    def test_refuses_option_like_image_and_tag_values(self):
        for args in (("--image", "--evil-flag"), ("--tag", "-latest")):
            with self.subTest(args=args), tempfile.TemporaryDirectory() as raw_tmp:
                result = self.run_script(Path(raw_tmp), *args)
                self.assertNotEqual(result.returncode, 0)
                self.assertIn("must not start with '-'", result.stderr)

    def test_custom_image_env_file_and_hlds_args(self):
        with tempfile.TemporaryDirectory() as raw_tmp:
            tmp = Path(raw_tmp)
            env_file = tmp / "reze-test.env"
            env_file.write_text("MAXPLAYERS=20\n", encoding="utf-8")
            result = self.run_script(
                tmp,
                "--image",
                "registry.example.test/reze/server:custom",
                "--env-file",
                str(env_file),
                "--",
                "+sv_cheats",
                "0",
            )
            self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
            calls = (tmp / "docker.log").read_text(encoding="utf-8")
            self.assertIn("registry.example.test/reze/server:custom", calls)
            self.assertIn(f"--env-file {env_file}", calls)
            self.assertIn("+sv_cheats 0", calls)


if __name__ == "__main__":
    unittest.main()

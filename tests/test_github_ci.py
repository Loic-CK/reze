"""Contract and behavior tests for GitHub Actions CI/CD workflows & helpers."""

from __future__ import annotations

import http.server
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile
import threading
import unittest

import yaml


ROOT = Path(__file__).resolve().parent.parent
WORKFLOWS = ROOT / ".github/workflows"
SHA40_RE = re.compile(r"@[0-9a-f]{40}$")


def _assert_all_actions_pinned(tc: unittest.TestCase, data: dict, name: str) -> None:
    for job_name, job in data.get("jobs", {}).items():
        for step in job.get("steps", []):
            uses = step.get("uses")
            if uses and not uses.startswith("./"):
                tc.assertRegex(
                    uses,
                    SHA40_RE,
                    f"{name} ({job_name}): action must be pinned to 40-char SHA, got {uses!r}",
                )


class TestGitHubCiConfig(unittest.TestCase):
    def test_retired_gitlab_and_cloudbuild_files_are_removed(self):
        for rel in (
            ".gitlab-ci.yml",
            "cloudbuild.yaml",
            "cloudbuild.release.yaml",
            "cloudbuild.ci-builder.yaml",
            "cloudbuild.sonar.yaml",
            "cloudbuild.website-sync.yaml",
            ".github/workflows/mirror-release.yml",
            ".github/workflows/sonar.yml",
            "sonar-project.properties",
            "docs/SONARQUBE.md",
            "scripts/ci/release-gitlab.sh",
            "scripts/ci/gcs_cache.py",
            "scripts/gcp-ci-setup.sh",
        ):
            self.assertFalse((ROOT / rel).exists(), f"Expected retired file to be removed: {rel}")

    def test_ci_workflow_is_secretless_and_pinned(self):
        data = yaml.safe_load((WORKFLOWS / "ci.yml").read_text(encoding="utf-8"))
        self.assertEqual(data["permissions"], {"contents": "read"})
        self.assertIn("cancel-in-progress", data["concurrency"])
        images_sh = (ROOT / "scripts/ci/images.sh").read_text(encoding="utf-8")
        self.assertRegex(
            images_sh,
            r'CI_LINT_IMAGE="\$\{CI_LINT_IMAGE:-ghcr\.io/loic-ck/reze/ci-lint:trixie@sha256:[0-9a-f]{64}\}"',
        )
        self.assertRegex(
            images_sh,
            r'CI_NATIVE_IMAGE="\$\{CI_NATIVE_IMAGE:-ghcr\.io/loic-ck/reze/ci-native:bullseye@sha256:[0-9a-f]{64}\}"',
        )
        _assert_all_actions_pinned(self, data, "ci.yml")
        raw = (WORKFLOWS / "ci.yml").read_text(encoding="utf-8")
        self.assertNotIn("secrets.", raw)
        self.assertNotIn("secret-scan", data["jobs"])
        self.assertNotIn("ghcr.io/gitleaks/gitleaks:", raw)
        self.assertNotIn("needs", data["jobs"]["hygiene-and-tests"])
        native_job = data["jobs"]["build-and-verify-native"]
        self.assertEqual(native_job["needs"], ["check-changes"])
        self.assertIn("skip_native", native_job["if"])
        dep_job = data["jobs"]["dependency-review"]
        self.assertEqual(dep_job["if"], "github.event_name == 'pull_request'")
        self.assertTrue(
            any(
                (s.get("uses") or "").startswith("actions/dependency-review-action@")
                for s in dep_job["steps"]
            )
        )
        self.assertIn("scripts/ci/ensure-ci-image.sh", raw)
        self.assertIn("./.github/actions/run-in-ci-image", raw)
        self.assertNotIn("ghcr.io/loic-ck/reze/ci-lint:trixie@sha256:", raw)
        self.assertNotIn("ghcr.io/loic-ck/reze/ci-native:bullseye@sha256:", raw)
        self.assertIn("check-release-line.sh", raw)
        self.assertIn("should-skip-branch-build.sh", raw)
        self.assertIn("gitops-check.sh --skip-build", raw)
        self.assertIn("package-smoke.sh", raw)
        self.assertIn("REZE_REQUIRE_NATIVE_BINARIES=1", raw)
        self.assertIn("REZE_REQUIRE_SDK_TESTS=1", raw)

        action_path = ROOT / ".github/actions/run-in-ci-image/action.yml"
        action_raw = action_path.read_text(encoding="utf-8")
        action_data = yaml.safe_load(action_raw)
        self.assertEqual(action_data["runs"]["using"], "composite")
        self.assertIn("scripts/ci/ensure-ci-image.sh", action_raw)
        for step in action_data["runs"]["steps"]:
            uses = step.get("uses")
            if uses and not uses.startswith("./"):
                self.assertRegex(uses, SHA40_RE, f"run-in-ci-image: unpinned action {uses!r}")
            if step.get("run"):
                subprocess.run(["bash", "-n"], input=step["run"], text=True, check=True)
        for job in data.get("jobs", {}).values():
            for step in job.get("steps", []):
                if step.get("run"):
                    subprocess.run(["bash", "-n"], input=step["run"], text=True, check=True)
                cmd = (step.get("with") or {}).get("command")
                if cmd:
                    subprocess.run(["bash", "-n"], input=cmd, text=True, check=True)

        release_raw = (WORKFLOWS / "release.yml").read_text(encoding="utf-8")
        self.assertIn("scripts/ci/ensure-ci-image.sh", release_raw)
        self.assertIn("./.github/actions/run-in-ci-image", release_raw)
        self.assertNotIn("ghcr.io/loic-ck/reze/ci-lint:trixie@sha256:", release_raw)
        self.assertNotIn("ghcr.io/loic-ck/reze/ci-native:bullseye@sha256:", release_raw)
        self.assertIn("scripts/ci/run_tests_parallel.py", release_raw)

    def test_ci_builder_and_website_sync_workflows_are_pinned(self):
        builder = yaml.safe_load((WORKFLOWS / "ci-builder.yml").read_text(encoding="utf-8"))
        self.assertEqual(builder["permissions"], {"contents": "read", "packages": "write"})
        self.assertEqual(builder["env"]["GHCR_IMAGE_PREFIX"], "ghcr.io/loic-ck/reze")
        _assert_all_actions_pinned(self, builder, "ci-builder.yml")

        ws = yaml.safe_load((WORKFLOWS / "website-sync.yml").read_text(encoding="utf-8"))
        self.assertEqual(ws["permissions"], {"contents": "read"})
        self.assertEqual(ws["jobs"]["trigger-website-build"]["environment"], "website-sync")
        _assert_all_actions_pinned(self, ws, "website-sync.yml")
        ws_raw = (WORKFLOWS / "website-sync.yml").read_text(encoding="utf-8")
        self.assertIn("CF_WEBSITE_DEPLOY_HOOK", ws_raw)
        self.assertIn("scripts/ci/trigger-website-sync.sh", ws_raw)

        nightly = yaml.safe_load((WORKFLOWS / "nightly-e2e.yml").read_text(encoding="utf-8"))
        _assert_all_actions_pinned(self, nightly, "nightly-e2e.yml")
        nightly_raw = (WORKFLOWS / "nightly-e2e.yml").read_text(encoding="utf-8")
        self.assertIn("GITHUB_STEP_SUMMARY", nightly_raw)
        self.assertIn("build/nightly/stress.md", nightly_raw)

    def test_ci_builder_dockerfile_preserves_glibc_231_and_prebakes_sdk(self):
        text = (ROOT / "scripts/docker/ci-builder.Dockerfile").read_text(encoding="utf-8")
        self.assertIn("FROM debian:bullseye-slim@", text)
        self.assertIn("FROM node:24-trixie-slim@", text)
        self.assertIn("REZE_PREBAKED_SDK_DIR=/opt/reze-sdk", text)
        self.assertIn(".fetch-sdk.sha256", text)
        self.assertNotIn("sonar-scanner", text)
        self.assertNotIn("default-jre-headless", text)

    def test_build_native_exports_compile_commands(self):
        text = (ROOT / "scripts/build-native.sh").read_text(encoding="utf-8")
        self.assertIn("-DCMAKE_EXPORT_COMPILE_COMMANDS=ON", text)

    def test_build_and_package_hashes_fetch_sdk_and_paths_helper(self):
        text = (ROOT / "scripts/ci/build-and-package.sh").read_text(encoding="utf-8")
        self.assertIn("sha256sum scripts/fetch-sdk.sh scripts/lib/paths.sh", text)

    def test_release_build_rejects_tag_version_mismatch(self):
        proc = subprocess.run(
            ["bash", "scripts/ci/build-and-package.sh", "v99.99.99"],
            cwd=ROOT,
            capture_output=True,
            text=True,
        )
        self.assertNotEqual(proc.returncode, 0)
        self.assertIn("does not match VERSION", proc.stderr)

    def test_branch_skip_logic_handles_docs_prod_and_compare_api(self):
        requests: list[str] = []
        response_data: dict[str, object] = {}

        class MockGitHubHandler(http.server.BaseHTTPRequestHandler):
            def do_GET(self):  # noqa: N802
                requests.append(self.path)
                body = json.dumps(response_data).encode("utf-8")
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def log_message(self, format, *args):  # noqa: A002
                pass

        server = http.server.HTTPServer(("127.0.0.1", 0), MockGitHubHandler)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        skip_flag = ROOT / ".ci-skip-native"
        base_env = {
            **os.environ,
            "GITHUB_API_URL": f"http://127.0.0.1:{server.server_address[1]}",
            "GITHUB_REPO": "Loic-CK/reze",
            "REZE_CI_CHECK_GITHUB_API": "1",
        }
        try:
            # 1. Docs-only compare diff skips native build.
            response_data = {"files": [{"filename": "README.md"}]}
            requests.clear()
            env = {**base_env, "PREV_SHA": "deadbeef1", "COMMIT_SHA": "deadbeef2"}
            subprocess.run(
                ["bash", "scripts/ci/should-skip-branch-build.sh"],
                cwd=ROOT, env=env, check=True, capture_output=True, text=True,
            )
            self.assertTrue(skip_flag.exists())
            self.assertEqual(requests, ["/repos/Loic-CK/reze/compare/deadbeef1...deadbeef2"])

            # 2. Discord bot / production file triggers full native build.
            response_data = {"files": [{"filename": "scripts/discord_bot/bot.py"}]}
            subprocess.run(
                ["bash", "scripts/ci/should-skip-branch-build.sh"],
                cwd=ROOT, env=env, check=True, capture_output=True, text=True,
            )
            self.assertFalse(skip_flag.exists())

            # 3. Truncated (>=300 files) diff fails open.
            response_data = {"files": [{"filename": f"docs/f{i}.md"} for i in range(300)]}
            subprocess.run(
                ["bash", "scripts/ci/should-skip-branch-build.sh"],
                cwd=ROOT, env=env, check=True, capture_output=True, text=True,
            )
            self.assertFalse(skip_flag.exists())
        finally:
            skip_flag.unlink(missing_ok=True)
            server.shutdown()
            server.server_close()
            thread.join(timeout=2)

    def test_trigger_website_sync_posts_without_leaking_hook_url(self):
        received: list[str] = []

        class Handler(http.server.BaseHTTPRequestHandler):
            def do_POST(self):  # noqa: N802
                received.append(self.path)
                body = b'{"success":true,"result":{"build_uuid":"abc-123"}}'
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def log_message(self, format, *args):  # noqa: A002
                pass

        server = http.server.HTTPServer(("127.0.0.1", 0), Handler)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        secret_path = "/hook/super-secret-token"
        try:
            proc = subprocess.run(
                ["bash", "scripts/ci/trigger-website-sync.sh"],
                cwd=ROOT,
                env={
                    **os.environ,
                    "CF_WEBSITE_DEPLOY_HOOK": f"http://127.0.0.1:{server.server_address[1]}{secret_path}",
                    "REZE_ALLOW_TEST_HOOK_URL": "1",
                },
                capture_output=True,
                text=True,
                check=True,
            )
            self.assertEqual(received, [secret_path])
            self.assertIn("abc-123", proc.stdout)
            self.assertNotIn(secret_path, proc.stdout)
            self.assertNotIn(secret_path, proc.stderr)
        finally:
            server.shutdown()
            server.server_close()
            thread.join(timeout=2)

    def test_pre_commit_runs_optional_gitleaks_when_available(self):
        hook = (ROOT / ".githooks/pre-commit").read_text(encoding="utf-8")
        self.assertIn("gitleaks", hook)

    def test_ensure_ci_image_handles_pull_bootstrap_and_errors(self):
        script = ROOT / "scripts/ci/ensure-ci-image.sh"
        with tempfile.TemporaryDirectory() as tmpdir:
            tmp = Path(tmpdir)
            bin_dir = tmp / "bin"
            bin_dir.mkdir()
            calls_log = tmp / "docker.log"
            gh_env = tmp / "github_env"
            docker_stub = bin_dir / "docker"
            docker_stub.write_text(
                "#!/usr/bin/env bash\n"
                "set -euo pipefail\n"
                f'echo "$*" >> "{calls_log}"\n'
                'if [[ "${1:-}" == "pull" && "${FAIL_PULL:-0}" == "1" ]]; then exit 1; fi\n'
                'if [[ "${1:-}" == "build" && "${FAIL_BUILD:-0}" == "1" ]]; then exit 1; fi\n'
                'if [[ "${1:-}" == "build" ]]; then\n'
                '  prev=""\n'
                '  for arg in "$@"; do\n'
                '    if [[ "$prev" == "-t" && "$arg" == *@* ]]; then echo "invalid digest tag: $arg" >&2; exit 1; fi\n'
                '    prev="$arg"\n'
                '  done\n'
                'fi\n'
                "exit 0\n",
                encoding="utf-8",
            )
            docker_stub.chmod(0o755)
            base_env = {**os.environ, "PATH": f"{bin_dir}:{os.environ['PATH']}", "GITHUB_ENV": str(gh_env)}

            # 1. Unknown target fails with exit 2.
            bad = subprocess.run(["bash", str(script), "unknown"], cwd=ROOT, env=base_env, capture_output=True, text=True)
            self.assertEqual(bad.returncode, 2)

            # 2. Successful parallel pull exports full digest-pinned refs.
            gh_env.write_text("", encoding="utf-8")
            calls_log.write_text("", encoding="utf-8")
            subprocess.run(["bash", str(script), "ci-lint", "ci-native"], cwd=ROOT, env=base_env, check=True)
            env_lines = dict(line.split("=", 1) for line in gh_env.read_text(encoding="utf-8").splitlines() if line)
            self.assertIn("@sha256:", env_lines["CI_LINT_IMAGE"])
            self.assertIn("@sha256:", env_lines["CI_NATIVE_IMAGE"])

            # 3. Failed pull falls back to docker build with tag (no @sha256:) and exports that tag.
            gh_env.write_text("", encoding="utf-8")
            calls_log.write_text("", encoding="utf-8")
            subprocess.run(
                ["bash", str(script), "ci-lint"],
                cwd=ROOT,
                env={**base_env, "FAIL_PULL": "1"},
                check=True,
            )
            env_lines = dict(line.split("=", 1) for line in gh_env.read_text(encoding="utf-8").splitlines() if line)
            self.assertEqual(env_lines["CI_LINT_IMAGE"], "ghcr.io/loic-ck/reze/ci-lint:trixie")
            self.assertIn("build --platform linux/amd64 --target ci-lint", calls_log.read_text(encoding="utf-8"))

            # 4. Failed bootstrap build fails closed in parallel mode.
            fail = subprocess.run(
                ["bash", str(script), "ci-lint", "ci-native"],
                cwd=ROOT,
                env={**base_env, "FAIL_PULL": "1", "FAIL_BUILD": "1"},
                capture_output=True,
                text=True,
            )
            self.assertNotEqual(fail.returncode, 0)


if __name__ == "__main__":
    unittest.main()

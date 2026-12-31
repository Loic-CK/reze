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
            "scripts/ci/release-gitlab.sh",
            "scripts/ci/gcs_cache.py",
            "scripts/gcp-ci-setup.sh",
        ):
            self.assertFalse((ROOT / rel).exists(), f"Expected retired file to be removed: {rel}")

    def test_ci_workflow_is_secretless_and_pinned(self):
        data = yaml.safe_load((WORKFLOWS / "ci.yml").read_text(encoding="utf-8"))
        self.assertEqual(data["permissions"], {"contents": "read"})
        self.assertIn("cancel-in-progress", data["concurrency"])
        self.assertRegex(
            data["env"]["CI_LINT_IMAGE"],
            r"^ghcr\.io/loic-ck/reze/ci-lint:trixie@sha256:[0-9a-f]{64}$",
        )
        self.assertRegex(
            data["env"]["CI_NATIVE_IMAGE"],
            r"^ghcr\.io/loic-ck/reze/ci-native:bullseye@sha256:[0-9a-f]{64}$",
        )
        _assert_all_actions_pinned(self, data, "ci.yml")
        raw = (WORKFLOWS / "ci.yml").read_text(encoding="utf-8")
        self.assertNotIn("secrets.", raw)
        self.assertIn("ghcr.io/gitleaks/gitleaks:", raw)
        self.assertIn("check-release-line.sh", raw)
        self.assertIn("should-skip-branch-build.sh", raw)
        self.assertIn("gitops-check.sh --skip-build", raw)
        self.assertIn("package-smoke.sh", raw)
        self.assertIn("REZE_REQUIRE_NATIVE_BINARIES=1", raw)
        self.assertIn("REZE_REQUIRE_SDK_TESTS=1", raw)

    def test_ci_builder_and_website_sync_workflows_are_pinned(self):
        builder = yaml.safe_load((WORKFLOWS / "ci-builder.yml").read_text(encoding="utf-8"))
        self.assertEqual(builder["permissions"], {"contents": "read", "packages": "write"})
        self.assertEqual(builder["env"]["GHCR_IMAGE_PREFIX"], "ghcr.io/loic-ck/reze")
        _assert_all_actions_pinned(self, builder, "ci-builder.yml")

        ws = yaml.safe_load((WORKFLOWS / "website-sync.yml").read_text(encoding="utf-8"))
        self.assertEqual(ws["permissions"], {"contents": "read"})
        _assert_all_actions_pinned(self, ws, "website-sync.yml")
        ws_raw = (WORKFLOWS / "website-sync.yml").read_text(encoding="utf-8")
        self.assertIn("CF_WEBSITE_DEPLOY_HOOK", ws_raw)
        self.assertIn("scripts/ci/trigger-website-sync.sh", ws_raw)

    def test_ci_builder_dockerfile_preserves_glibc_231_and_prebakes_sdk(self):
        text = (ROOT / "scripts/docker/ci-builder.Dockerfile").read_text(encoding="utf-8")
        self.assertIn("FROM debian:bullseye-slim@", text)
        self.assertIn("FROM node:24-trixie-slim@", text)
        self.assertIn("REZE_PREBAKED_SDK_DIR=/opt/reze-sdk", text)
        self.assertIn(".fetch-sdk.sha256", text)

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


if __name__ == "__main__":
    unittest.main()

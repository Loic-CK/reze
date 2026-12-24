"""Contract and behavior tests for the GCP Cloud Build CI migration."""

from __future__ import annotations

import http.server
import json
import os
from pathlib import Path
import re
import shlex
import shutil
import subprocess
import tempfile
import threading
import unittest

import yaml


ROOT = Path(__file__).resolve().parent.parent


class TestGcpCiConfig(unittest.TestCase):
    def test_gitlab_ci_disables_shared_runner_pipelines(self):
        text = (ROOT / ".gitlab-ci.yml").read_text(encoding="utf-8")
        self.assertIn("workflow:", text)
        self.assertIn("when: never", text)
        self.assertNotIn("docker:27-dind", text)

    def test_cloudbuild_branch_pipeline_is_free_tier_and_secretless(self):
        text = (ROOT / "cloudbuild.yaml").read_text(encoding="utf-8")
        self.assertIn("logging: CLOUD_LOGGING_ONLY", text)
        self.assertNotIn("machineType:", text)
        self.assertNotIn("availableSecrets:", text)
        self.assertNotIn("secretEnv:", text)
        self.assertIn("id: 'secret-scan'", text)
        self.assertIn("id: 'check-skip'", text)
        self.assertIn("id: 'check-release-line'", text)
        self.assertIn("id: 'hygiene-and-tests'", text)
        self.assertIn("id: 'build-native'", text)
        self.assertIn("id: 'native-sdk-tests'", text)
        self.assertIn("id: 'package-smoke'", text)
        self.assertRegex(text, r"ghcr\.io/gitleaks/gitleaks:v[0-9]+\.[0-9]+\.[0-9]+@sha256:[0-9a-f]{64}")
        self.assertIn("gitleaks dir . --config .gitleaks.toml --no-banner --redact --exit-code 1", text)
        self.assertIn("gitleaks dir . --no-banner --redact --exit-code 1", text)
        self.assertIn("_BASE_BRANCH: ''", text)
        self.assertIn("BASE_BRANCH=$_BASE_BRANCH", text)
        self.assertIn("REZE_REQUIRE_SDK_TESTS=1", text)
        self.assertIn("REZE_SDK_ROOT=/opt/reze-sdk", text)
        self.assertIn("test_cpp_train_unblock_cabin_nudge_and_semiclip", text)
        self.assertRegex(text, r"_CI_LINT_IMAGE_REF:\s*'ci-lint:trixie@sha256:[0-9a-f]{64}'")
        self.assertRegex(text, r"_CI_NATIVE_IMAGE_REF:\s*'ci-native:bullseye@sha256:[0-9a-f]{64}'")
        self.assertIn("${_REGISTRY_IMAGE}/${_CI_LINT_IMAGE_REF}", text)
        self.assertIn("${_REGISTRY_IMAGE}/${_CI_NATIVE_IMAGE_REF}", text)
        self.assertIn("scripts/run-nightly-e2e.sh", text)
        # Wave 1 starts both independent checks; hygiene and native build run concurrently after check-skip.
        self.assertEqual(text.count("waitFor: ['-']"), 2)
        self.assertIn("./scripts/gitops-check.sh --skip-build\n        python3 scripts/ci/run_tests_parallel.py", text)
        self.assertIn("CCACHE_DIR=/workspace/.ccache", text)
        self.assertEqual(text.count("waitFor: ['check-skip']"), 2)
        self.assertNotIn(".ci-skip-all", text)
        self.assertNotIn(".ci-release-tag", text)
        self.assertNotRegex(text, r"(?<!\$)\$REF_NAME\b")

    def test_native_cache_only_saved_for_main_push(self):
        steps = yaml.safe_load((ROOT / "cloudbuild.yaml").read_text())["steps"]
        step = next(step for step in steps if step["id"] == "build-native")
        for entry in ("PROJECT_ID=$PROJECT_ID", "BRANCH_NAME=$BRANCH_NAME",
                      "BASE_BRANCH=$_BASE_BRANCH", "SHORT_SHA=$SHORT_SHA"):
            self.assertIn(entry, step["env"])
        script = step["args"][-1]
        cache = ('--bucket "$${PROJECT_ID}_cloudbuild" --object reze-cache/ccache-bullseye.tar.gz '
                 '--dir "$$CCACHE_DIR" || true')
        self.assertIn("export CCACHE_DIR=/workspace/.ccache CCACHE_MAXSIZE=250M", script)
        self.assertIn(f"python3 scripts/ci/gcs_cache.py restore {cache}", script)
        self.assertIn(f"python3 scripts/ci/gcs_cache.py save {cache}", script)
        # Execute the actual guard with stub tools and no workspace writes.
        stubs = """
        python3() { echo "$2"; }
        ccache() { echo "$1"; }
        build() { echo build; }
        """
        script = script.replace("$$", "$").replace("./scripts/ci/build-and-package.sh", "build")
        with tempfile.TemporaryDirectory() as tmp:
            for branch, base in (("main", ""), ("main", "main"), ("feature", ""), ("feature", "main")):
                env = dict(os.environ, PROJECT_ID="project", SHORT_SHA="abc", BRANCH_NAME=branch, BASE_BRANCH=base)
                result = subprocess.check_output(["bash", "-euc", stubs + script], cwd=tmp, env=env, text=True)
                expected = ["restore", "build", "-s"]
                if branch == "main" and not base:
                    expected.extend(["-c", "save"])
                self.assertEqual(result.splitlines(), expected)

    def test_cloudbuild_inline_scripts_escape_shell_variables(self):
        builtin_subs = ("REF_NAME", "BRANCH_NAME", "TAG_NAME", "SHORT_SHA", "COMMIT_SHA",
                        "PROJECT_ID", "BASE_BRANCH", "CCACHE_DIR")
        block_re = re.compile(r"(?m)^(?P<indent>\s*)-\s*\|\s*\n(?P<body>(?:(?P=indent)\s+.*\n|\s*\n)*)")
        assign_re = re.compile(r"(?m)^\s*([A-Za-z_][A-Za-z0-9_]*)=")
        for name in (
            "cloudbuild.yaml",
            "cloudbuild.sonar.yaml",
            "cloudbuild.release.yaml",
            "cloudbuild.ci-builder.yaml",
            "cloudbuild.website-sync.yaml",
        ):
            text = (ROOT / name).read_text(encoding="utf-8")
            for match in block_re.finditer(text):
                body = match.group("body")
                vars_to_check = set(builtin_subs)
                vars_to_check.update(assign_re.findall(body))
                for var in sorted(vars_to_check):
                    unescaped = re.search(rf"(?<!\$)\$(?:\{{{var}\}}|{var}\b)", body)
                    self.assertIsNone(
                        unescaped,
                        f"{name}: unescaped ${var} inside inline script block would be "
                        "expanded by Cloud Build instead of bash",
                    )

    def test_cloudbuild_release_pipeline_publishes_packages_image_and_release(self):
        text = (ROOT / "cloudbuild.release.yaml").read_text(encoding="utf-8")
        self.assertIn("logging: CLOUD_LOGGING_ONLY", text)
        self.assertNotIn("machineType:", text)
        self.assertIn("availableSecrets:", text)
        self.assertIn("BUILDKIT_INLINE_CACHE=1", text)
        self.assertIn("--cache-from", text)
        self.assertIn("DOCKER_BUILDKIT=1", text)
        self.assertIn("immutable release image tag already exists", text)
        self.assertIn('release tag ${REF_NAME} does not match VERSION', (
            ROOT / "scripts/ci/build-and-package.sh"
        ).read_text(encoding="utf-8"))
        self.assertIn('CHANNEL_TAG=latest', text)
        self.assertIn('CHANNEL_TAG="$${CHANNEL_TAG%%.*}"', text)
        self.assertIn('server:$${CHANNEL_TAG}', text)
        for step_id in (
            "hygiene-and-tests",
            "check-changelog",
            "build-native",
            "native-abi-contract",
            "fetch-assets",
            "package-smoke",
            "upload-packages",
            "publish-server-image",
            "upload-sbom",
            "verify-release-tag",
            "release-gitlab",
        ):
            self.assertIn(f"id: '{step_id}'", text)
        # Wave 1 steps start immediately in parallel.
        self.assertEqual(text.count("waitFor: ['-']"), 5)

    def test_ci_builder_dockerfile_preserves_glibc_231_and_prebakes_sdk(self):
        text = (ROOT / "scripts/docker/ci-builder.Dockerfile").read_text(encoding="utf-8")
        self.assertRegex(text, r"FROM node:24-trixie-slim@sha256:[0-9a-f]{64} AS ci-lint")
        self.assertRegex(text, r"FROM debian:bullseye-slim@sha256:[0-9a-f]{64} AS ci-native")
        self.assertIn("REZE_SDK_ROOT=/opt/reze-sdk", text)
        self.assertIn(".fetch-sdk.sha256", text)

    def test_build_and_package_hashes_fetch_sdk_and_paths_helper(self):
        build_sh = (ROOT / "scripts/ci/build-and-package.sh").read_text(encoding="utf-8")
        dockerfile = (ROOT / "scripts/docker/ci-builder.Dockerfile").read_text(encoding="utf-8")
        build_match = re.search(r'^FETCH_SHA="\$\((.+)\)"$', build_sh, re.MULTILINE)
        df_match = re.search(r'^\s*&&\s+(.+?)\s*>\s*/opt/reze-sdk/\.fetch-sdk\.sha256\b', dockerfile, re.MULTILINE)
        self.assertIsNotNone(build_match)
        self.assertIsNotNone(df_match)
        build_cmd = build_match.group(1)
        df_cmd = df_match.group(1).replace("/tmp/reze-sdk-fetch/", "")
        self.assertEqual(build_cmd, df_cmd)
        self.assertIn("scripts/fetch-sdk.sh", build_cmd)
        self.assertIn("scripts/lib/paths.sh", build_cmd)

    def test_branch_skip_logic_tracks_discord_bot_inputs(self):
        script_src = ROOT / "scripts/ci/should-skip-branch-build.sh"
        with tempfile.TemporaryDirectory() as tmp:
            repo = Path(tmp)
            (repo / "scripts/ci").mkdir(parents=True)
            shutil.copy2(script_src, repo / "scripts/ci/should-skip-branch-build.sh")
            env = {
                **os.environ,
                "REZE_CI_CHECK_GITLAB_TAGS": "0",
                "GIT_AUTHOR_NAME": "ReZE Dev",
                "GIT_AUTHOR_EMAIL": "reze-dev@localhost",
                "GIT_COMMITTER_NAME": "ReZE Dev",
                "GIT_COMMITTER_EMAIL": "reze-dev@localhost",
            }
            git = lambda *args: subprocess.run(
                ["git", *args], cwd=repo, env=env, check=True, capture_output=True, text=True
            )
            git("init", "-q")
            (repo / "README.md").write_text("init\n", encoding="utf-8")
            git("add", "README.md")
            git("commit", "-q", "-m", "chore: init")
            for rel in ("scripts/discord_bot.py", "scripts/discord-bot.sh", "scripts/discord_bot/bot.py"):
                target = repo / rel
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_text("# bot\n", encoding="utf-8")
                git("add", rel)
                git("commit", "-q", "-m", f"fix(discord): touch {rel}")
                subprocess.run(
                    [str(repo / "scripts/ci/should-skip-branch-build.sh")],
                    cwd=repo, env=env, check=True, capture_output=True, text=True,
                )
                self.assertFalse((repo / ".ci-skip-native").exists(), rel)

    def test_release_build_rejects_tag_version_mismatch(self):
        version = (ROOT / "VERSION").read_text(encoding="utf-8").strip()
        failed = subprocess.run(
            [str(ROOT / "scripts/ci/build-and-package.sh"), "v9.9.9"],
            cwd=ROOT,
            capture_output=True,
            text=True,
        )
        self.assertNotEqual(failed.returncode, 0)
        self.assertIn(f"does not match VERSION {version}", failed.stderr)

    def test_gcp_ci_setup_dry_run_emits_expected_triggers(self):
        proc = subprocess.run(
            [
                str(ROOT / "scripts/gcp-ci-setup.sh"),
                "--project", "reze-demo-123",
                "--region", "us-central1",
                "--connection", "gitlab-main",
                "--repo", "reze",
                "--dry-run",
            ],
            cwd=ROOT,
            capture_output=True,
            text=True,
            check=True,
        )
        out = proc.stdout
        self.assertIn("cloudbuild.googleapis.com", out)
        self.assertIn("secretmanager.googleapis.com", out)
        self.assertIn("reze-ci-main", out)
        self.assertIn("reze-ci-mr", out)
        self.assertIn("reze-release-tag", out)
        self.assertIn("reze-ci-images", out)
        mr_line = next(line for line in out.splitlines() if "--name=reze-ci-mr" in line)
        mr_tokens = shlex.split(mr_line)
        self.assertIn("--pull-request-pattern=^main$", mr_tokens)
        self.assertIn("--comment-control=COMMENTS_ENABLED_FOR_EXTERNAL_CONTRIBUTORS_ONLY", mr_tokens)
        self.assertIn("--build-config=cloudbuild.yaml", mr_tokens)
        self.assertIn("--build-config=cloudbuild.yaml", out)
        self.assertIn("--build-config=cloudbuild.release.yaml", out)
        self.assertIn("--build-config=cloudbuild.ci-builder.yaml", out)
        ci_images_line = next(line for line in out.splitlines() if "--name=reze-ci-images" in line)
        ci_images_tokens = shlex.split(ci_images_line)
        self.assertIn(
            "--included-files=scripts/docker/ci-builder.Dockerfile,scripts/fetch-sdk.sh,scripts/lib/paths.sh",
            ci_images_tokens,
        )
        self.assertIn("beta", out)
        self.assertIn("rc", out)
        self.assertIn("[1-9", out)

    def test_branch_skip_logic_handles_docs_prod_and_release_tags(self):
        script_src = ROOT / "scripts/ci/should-skip-branch-build.sh"
        with tempfile.TemporaryDirectory() as tmp:
            repo = Path(tmp)
            (repo / "scripts/ci").mkdir(parents=True)
            shutil.copy2(script_src, repo / "scripts/ci/should-skip-branch-build.sh")
            env = {
                **os.environ,
                "REZE_CI_CHECK_GITLAB_TAGS": "0",
                "GIT_AUTHOR_NAME": "ReZE Dev",
                "GIT_AUTHOR_EMAIL": "reze-dev@localhost",
                "GIT_COMMITTER_NAME": "ReZE Dev",
                "GIT_COMMITTER_EMAIL": "reze-dev@localhost",
            }
            git = lambda *args: subprocess.run(
                ["git", *args], cwd=repo, env=env, check=True, capture_output=True, text=True
            )
            run_skip = lambda: subprocess.run(
                [str(repo / "scripts/ci/should-skip-branch-build.sh")],
                cwd=repo,
                env=env,
                check=True,
                capture_output=True,
                text=True,
            )

            git("init", "-q")
            (repo / "README.md").write_text("init\n", encoding="utf-8")
            git("add", "README.md")
            git("commit", "-q", "-m", "chore: init")

            # 1. Docs-only commit -> skips native build, keeps lint/tests.
            (repo / "docs").mkdir()
            (repo / "docs/NOTE.md").write_text("docs change\n", encoding="utf-8")
            git("add", "docs/NOTE.md")
            git("commit", "-q", "-m", "docs: add note")
            run_skip()
            self.assertFalse((repo / ".ci-skip-all").exists())
            self.assertTrue((repo / ".ci-skip-native").exists())

            # 2. Production file commit -> runs full CI (neither marker set).
            (repo / "native/src").mkdir(parents=True)
            (repo / "native/src/demo.cpp").write_text("// code\n", encoding="utf-8")
            git("add", "native/src/demo.cpp")
            git("commit", "-q", "-m", "fix(native): touch cpp")
            run_skip()
            self.assertFalse((repo / ".ci-skip-all").exists())
            self.assertFalse((repo / ".ci-skip-native").exists())

            # 3. Annotated release tag on HEAD still runs branch checks; only the
            # native skip remains controlled by the changed production inputs.
            git("tag", "-a", "v2.0.99", "-m", "Release v2.0.99")
            run_skip()
            self.assertFalse((repo / ".ci-skip-all").exists())
            self.assertFalse((repo / ".ci-skip-native").exists())

            # 4. A prerelease tag still runs branch checks and does not emit
            # .ci-release-tag (reze-release-tag owns prerelease publication).
            (repo / "VERSION").write_text("3.0.0-beta.1\n", encoding="utf-8")
            git("add", "VERSION")
            git("commit", "-q", "-m", "chore: beta release")
            git("tag", "-a", "v3.0.0-beta.1", "-m", "Beta v3.0.0-beta.1")
            run_skip()
            self.assertFalse((repo / ".ci-skip-all").exists())
            self.assertFalse((repo / ".ci-skip-native").exists())
            self.assertFalse((repo / ".ci-release-tag").exists())

    def test_branch_skip_logic_handles_large_gitlab_diff_on_shallow_clone(self):
        script_src = ROOT / "scripts/ci/should-skip-branch-build.sh"
        large_patch = "+" + ("x" * 220_000) + "\n"
        diff_payload: list[dict[str, str]] = []

        class MockGitLabHandler(http.server.BaseHTTPRequestHandler):
            # Commit metadata served for /repository/commits/<sha>. The
            # shallow-clone skip logic trusts a single-commit diff only for
            # root commits (no parents); tests override parent_ids to simulate
            # multi-commit histories.
            parent_ids: list = []

            def do_GET(self):  # noqa: N802
                if self.path.endswith("/refs?type=tag"):
                    body = b"[]"
                elif "/diff" in self.path:
                    body = json.dumps(diff_payload).encode("utf-8")
                elif "/commits/" in self.path:
                    body = json.dumps(
                        {"id": "0" * 40, "parent_ids": type(self).parent_ids}
                    ).encode("utf-8")
                else:
                    self.send_response(404)
                    self.end_headers()
                    return
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def log_message(self, format, *args):  # noqa: A002
                pass

        server = http.server.HTTPServer(("127.0.0.1", 0), MockGitLabHandler)
        port = server.server_address[1]
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            with tempfile.TemporaryDirectory() as tmp:
                repo = Path(tmp)
                (repo / "scripts/ci").mkdir(parents=True)
                shutil.copy2(script_src, repo / "scripts/ci/should-skip-branch-build.sh")
                env = {
                    **os.environ,
                    "GITLAB_API_URL": f"http://127.0.0.1:{port}",
                    "REZE_CI_CHECK_GITLAB_TAGS": "1",
                    "GIT_AUTHOR_NAME": "ReZE Dev",
                    "GIT_AUTHOR_EMAIL": "reze-dev@localhost",
                    "GIT_COMMITTER_NAME": "ReZE Dev",
                    "GIT_COMMITTER_EMAIL": "reze-dev@localhost",
                }
                subprocess.run(["git", "init", "-q"], cwd=repo, env=env, check=True)
                (repo / "README.md").write_text("shallow\n", encoding="utf-8")
                subprocess.run(["git", "add", "README.md"], cwd=repo, env=env, check=True)
                subprocess.run(
                    ["git", "commit", "-q", "-m", "chore: shallow commit"],
                    cwd=repo,
                    env=env,
                    check=True,
                )

                # 1. >200 KiB docs-only diff exceeds Linux MAX_ARG_STRLEN (128 KiB).
                diff_payload[:] = [
                    {
                        "old_path": "docs/NOTE.md",
                        "new_path": "docs/NOTE.md",
                        "diff": large_patch,
                    }
                ]
                proc = subprocess.run(
                    [str(repo / "scripts/ci/should-skip-branch-build.sh")],
                    cwd=repo,
                    env=env,
                    capture_output=True,
                    text=True,
                )
                self.assertEqual(proc.returncode, 0, proc.stderr)
                self.assertFalse((repo / ".ci-skip-all").exists())
                self.assertTrue((repo / ".ci-skip-native").exists())

                # 2. >200 KiB production-file diff runs full CI without skipping native.
                diff_payload[:] = [
                    {
                        "old_path": "native/src/js_host.cpp",
                        "new_path": "native/src/js_host.cpp",
                        "diff": large_patch,
                    }
                ]
                proc = subprocess.run(
                    [str(repo / "scripts/ci/should-skip-branch-build.sh")],
                    cwd=repo,
                    env=env,
                    capture_output=True,
                    text=True,
                )
                self.assertEqual(proc.returncode, 0, proc.stderr)
                self.assertFalse((repo / ".ci-skip-all").exists())
                self.assertFalse((repo / ".ci-skip-native").exists())

                # 3. Shallow clone whose HEAD has parents but no base range:
                # the single-commit diff cannot prove a single-commit push,
                # so a docs-only HEAD must still run full CI.
                MockGitLabHandler.parent_ids = ["a" * 40]
                diff_payload[:] = [
                    {
                        "old_path": "docs/NOTE.md",
                        "new_path": "docs/NOTE.md",
                        "diff": "+docs\n",
                    }
                ]
                proc = subprocess.run(
                    [str(repo / "scripts/ci/should-skip-branch-build.sh")],
                    cwd=repo,
                    env=env,
                    capture_output=True,
                    text=True,
                )
                self.assertEqual(proc.returncode, 0, proc.stderr)
                self.assertFalse((repo / ".ci-skip-all").exists())
                self.assertFalse((repo / ".ci-skip-native").exists())
                self.assertIn("multi-commit pushes", proc.stdout)
                MockGitLabHandler.parent_ids = []
        finally:
            server.shutdown()
            server.server_close()
            thread.join(timeout=2)

    def test_branch_skip_logic_uses_prev_sha_base_range(self):
        script_src = ROOT / "scripts/ci/should-skip-branch-build.sh"
        with tempfile.TemporaryDirectory() as tmp:
            repo = Path(tmp)
            (repo / "scripts/ci").mkdir(parents=True)
            shutil.copy2(script_src, repo / "scripts/ci/should-skip-branch-build.sh")
            env = {
                **os.environ,
                "REZE_CI_CHECK_GITLAB_TAGS": "0",
                "GIT_AUTHOR_NAME": "ReZE Dev",
                "GIT_AUTHOR_EMAIL": "reze-dev@localhost",
                "GIT_COMMITTER_NAME": "ReZE Dev",
                "GIT_COMMITTER_EMAIL": "reze-dev@localhost",
            }
            git = lambda *args: subprocess.run(
                ["git", *args], cwd=repo, env=env, check=True, capture_output=True, text=True
            )
            run_skip = lambda extra_env=None: subprocess.run(
                [str(repo / "scripts/ci/should-skip-branch-build.sh")],
                cwd=repo,
                env={**env, **(extra_env or {})},
                check=True,
                capture_output=True,
                text=True,
            )

            git("init", "-q")
            (repo / "README.md").write_text("init\n", encoding="utf-8")
            git("add", "README.md")
            git("commit", "-q", "-m", "chore: init")
            init_sha = git("rev-parse", "HEAD").stdout.strip()

            (repo / "native/src").mkdir(parents=True)
            (repo / "native/src/demo.cpp").write_text("// code\n", encoding="utf-8")
            git("add", "native/src/demo.cpp")
            git("commit", "-q", "-m", "fix(native): touch cpp")

            (repo / "docs").mkdir()
            (repo / "docs/NOTE.md").write_text("docs change\n", encoding="utf-8")
            git("add", "docs/NOTE.md")
            git("commit", "-q", "-m", "docs: add note")
            docs_base = git("rev-parse", "HEAD~1").stdout.strip()

            # A multi-commit push ending in docs must NOT skip when the base
            # range reveals an earlier production commit, even though the
            # local HEAD~1..HEAD diff alone would look docs-only.
            run_skip({"PREV_SHA": init_sha})
            self.assertFalse((repo / ".ci-skip-native").exists())

            # BEFORE_SHA alias with a docs-only range skips as usual.
            run_skip({"BEFORE_SHA": docs_base})
            self.assertTrue((repo / ".ci-skip-native").exists())
            (repo / ".ci-skip-native").unlink()

            # All-zero "new ref" sentinels are treated as no base range and
            # fall back to the local HEAD~1 diff (docs-only -> skip).
            run_skip({"BEFORE_SHA": "0" * 40})
            self.assertTrue((repo / ".ci-skip-native").exists())

    def test_gcp_ci_setup_updates_existing_triggers_idempotently(self):
        with tempfile.TemporaryDirectory() as tmp:
            tmp_dir = Path(tmp)
            bin_dir = tmp_dir / "bin"
            bin_dir.mkdir()
            log_path = tmp_dir / "gcloud_calls.jsonl"
            imported_path = tmp_dir / "imported_trigger.json"
            fake_gcloud = bin_dir / "gcloud"
            fake_gcloud.write_text(
                """#!/usr/bin/env python3
import json
import os
import pathlib
import sys

args = sys.argv[1:]
with open(os.environ["FAKE_GCLOUD_LOG"], "a", encoding="utf-8") as fh:
    fh.write(json.dumps(args) + "\\n")

if args[:2] == ["projects", "describe"]:
    print("123456")
    sys.exit(0)

if args[:3] == ["builds", "triggers", "describe"]:
    trigger_name = args[3]
    if trigger_name == "reze-release-tag":
        print(json.dumps({
            "id": "d8544c4f-3fc9-45af-9428-e11f919b68a8",
            "name": "reze-release-tag",
            "description": "Old release description",
            "filename": "cloudbuild.release.yaml",
            "createTime": "2026-12-04T15:05:13.734787952Z",
            "resourceName": "projects/reze-demo-123/locations/us-central1/triggers/d8544c4f-3fc9-45af-9428-e11f919b68a8",
            "serviceAccount": "projects/reze-demo-123/serviceAccounts/reze-ci@reze-demo-123.iam.gserviceaccount.com",
            "repositoryEventConfig": {
                "repository": "projects/reze-demo-123/locations/us-central1/connections/gitlab-main/repositories/reze",
                "repositoryType": "GITLAB_ENTERPRISE",
                "push": {"tag": "^v[0-9]+\\\\.[0-9]+\\\\.[0-9]+$"},
            },
            "substitutions": {"_GITLAB_TOKEN_SECRET": "gitlab-ci-token"},
            "disabled": True,
        }))
        sys.exit(0)
    if trigger_name == "reze-ci-mr":
        print(json.dumps({
            "id": "mr-trigger-id",
            "name": "reze-ci-mr",
            "repositoryEventConfig": {
                "repository": "projects/reze-demo-123/locations/us-central1/connections/gitlab-main/repositories/reze",
                "repositoryType": "GITLAB_ENTERPRISE",
                "push": {"branch": "^old$"},
            },
        }))
        sys.exit(0)
    sys.exit(1)

if args[:3] == ["builds", "triggers", "import"]:
    for arg in args[3:]:
        if arg.startswith("--source="):
            src = pathlib.Path(arg.split("=", 1)[1])
            data = json.loads(src.read_text(encoding="utf-8"))
            out_dir = pathlib.Path(os.environ["FAKE_GCLOUD_IMPORTED"])
            out_dir.mkdir(parents=True, exist_ok=True)
            (out_dir / f"{data['name']}.json").write_text(json.dumps(data), encoding="utf-8")
    sys.exit(0)

sys.exit(0)
""",
                encoding="utf-8",
            )
            fake_gcloud.chmod(0o755)

            env = {
                **os.environ,
                "PATH": f"{bin_dir}:{os.environ.get('PATH', '')}",
                "FAKE_GCLOUD_LOG": str(log_path),
                "FAKE_GCLOUD_IMPORTED": str(imported_path),
            }
            proc = subprocess.run(
                [
                    str(ROOT / "scripts/gcp-ci-setup.sh"),
                    "--project", "reze-demo-123",
                    "--region", "us-central1",
                    "--connection", "gitlab-main",
                    "--repo", "reze",
                    "--skip-image-build",
                ],
                cwd=ROOT,
                env=env,
                capture_output=True,
                text=True,
                check=True,
            )
            self.assertIn("Creating or updating 2nd-gen GitLab Cloud Build triggers", proc.stdout)

            calls = [
                json.loads(line)
                for line in log_path.read_text(encoding="utf-8").splitlines()
                if line.strip()
            ]
            create_calls = [c for c in calls if c[:4] == ["builds", "triggers", "create", "gitlab"]]
            import_calls = [c for c in calls if c[:3] == ["builds", "triggers", "import"]]

            created_names = [
                next((a.split("=", 1)[1] for a in c if a.startswith("--name=")), None)
                for c in create_calls
            ]
            self.assertEqual(created_names, ["reze-ci-main", "reze-ci-images"])
            self.assertEqual(len(import_calls), 2)

            mr_imported = json.loads((imported_path / "reze-ci-mr.json").read_text(encoding="utf-8"))
            self.assertEqual(mr_imported["id"], "mr-trigger-id")
            self.assertNotIn("push", mr_imported["repositoryEventConfig"])
            self.assertEqual(
                mr_imported["repositoryEventConfig"]["pullRequest"],
                {
                    "branch": "^main$",
                    "commentControl": "COMMENTS_ENABLED_FOR_EXTERNAL_CONTRIBUTORS_ONLY",
                },
            )

            imported = json.loads((imported_path / "reze-release-tag.json").read_text(encoding="utf-8"))
            self.assertEqual(imported["id"], "d8544c4f-3fc9-45af-9428-e11f919b68a8")
            self.assertEqual(imported["name"], "reze-release-tag")
            self.assertEqual(
                imported["serviceAccount"],
                "projects/reze-demo-123/serviceAccounts/reze-ci@reze-demo-123.iam.gserviceaccount.com",
            )
            self.assertEqual(imported["filename"], "cloudbuild.release.yaml")
            self.assertEqual(imported["repositoryEventConfig"]["repositoryType"], "GITLAB_ENTERPRISE")
            self.assertIn("beta|rc", imported["repositoryEventConfig"]["push"]["tag"])
            self.assertEqual(imported["substitutions"]["_GITLAB_TOKEN_SECRET"], "gitlab-ci-token")
            self.assertNotIn("disabled", imported)
            self.assertNotIn("createTime", imported)
            self.assertNotIn("resourceName", imported)

    def test_branch_skip_logic_uses_base_branch_and_shallow_deepen(self):
        script_src = ROOT / "scripts/ci/should-skip-branch-build.sh"
        seen_paths: list[str] = []
        compare_diffs: list[dict[str, str]] = []

        class MockCompareHandler(http.server.BaseHTTPRequestHandler):
            def do_GET(self):  # noqa: N802
                seen_paths.append(self.path)
                if "/compare?" in self.path:
                    body = json.dumps({"diffs": compare_diffs}).encode("utf-8")
                elif "/commits/" in self.path:
                    body = json.dumps({"id": "0" * 40, "parent_ids": ["a" * 40]}).encode("utf-8")
                else:
                    self.send_response(404)
                    self.end_headers()
                    return
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def log_message(self, format, *args):  # noqa: A002
                pass

        server = http.server.HTTPServer(("127.0.0.1", 0), MockCompareHandler)
        port = server.server_address[1]
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            with tempfile.TemporaryDirectory() as tmp:
                origin = Path(tmp) / "origin"
                shallow = Path(tmp) / "shallow"
                origin.mkdir()
                base_env = {
                    **os.environ,
                    "GITLAB_API_URL": f"http://127.0.0.1:{port}",
                    "GIT_AUTHOR_NAME": "ReZE Dev",
                    "GIT_AUTHOR_EMAIL": "reze-dev@localhost",
                    "GIT_COMMITTER_NAME": "ReZE Dev",
                    "GIT_COMMITTER_EMAIL": "reze-dev@localhost",
                }
                git = lambda cwd, *args: subprocess.run(
                    ["git", *args], cwd=cwd, env=base_env, check=True, capture_output=True, text=True
                )
                git(origin, "init", "-q", "-b", "main")
                (origin / "README.md").write_text("init\n", encoding="utf-8")
                git(origin, "add", "README.md")
                git(origin, "commit", "-q", "-m", "chore: init")
                (origin / "docs").mkdir()
                (origin / "docs/GUIDE.md").write_text("doc\n", encoding="utf-8")
                git(origin, "add", "docs/GUIDE.md")
                git(origin, "commit", "-q", "-m", "docs: update guide")

                git(Path(tmp), "clone", "-q", "--depth=1", f"file://{origin}", str(shallow))
                (shallow / "scripts/ci").mkdir(parents=True)
                shutil.copy2(script_src, shallow / "scripts/ci/should-skip-branch-build.sh")
                run_skip = lambda extra: subprocess.run(
                    [str(shallow / "scripts/ci/should-skip-branch-build.sh")],
                    cwd=shallow, env={**base_env, **extra}, check=True, capture_output=True, text=True,
                )

                # 1. BASE_BRANCH uses compare API (straight=false, URL-encoded).
                compare_diffs[:] = [{"old_path": "docs/GUIDE.md", "new_path": "docs/GUIDE.md"}]
                run_skip({"BASE_BRANCH": "release/3.0", "REZE_CI_CHECK_GITLAB_TAGS": "1"})
                self.assertTrue((shallow / ".ci-skip-native").exists())
                self.assertTrue(any("from=release%2F3.0" in p and "straight=false" in p for p in seen_paths))

                # 2. Without opt-in, shallow push without BASE_SHA/BASE_BRANCH fails open.
                out = run_skip({"REZE_CI_CHECK_GITLAB_TAGS": "1"}).stdout
                self.assertFalse((shallow / ".ci-skip-native").exists())
                self.assertIn("multi-commit pushes", out)

                # 3. With REZE_CI_ALLOW_SHALLOW_PARENT_DIFF=1, deepens HEAD~1 cleanly.
                run_skip({"REZE_CI_CHECK_GITLAB_TAGS": "0", "REZE_CI_ALLOW_SHALLOW_PARENT_DIFF": "1"})
                self.assertTrue((shallow / ".ci-skip-native").exists())

                # 4. Local origin/main merge-base detects earlier prod commit in multi-commit MR.
                git(origin, "checkout", "-q", "-b", "feat/demo")
                (origin / "native/src").mkdir(parents=True)
                (origin / "native/src/x.cpp").write_text("// code\n", encoding="utf-8")
                git(origin, "add", "native/src/x.cpp")
                git(origin, "commit", "-q", "-m", "fix: cpp")
                (origin / "docs/GUIDE.md").write_text("doc2\n", encoding="utf-8")
                git(origin, "add", "docs/GUIDE.md")
                git(origin, "commit", "-q", "-m", "docs: trailing")
                git(shallow, "fetch", "-q", "origin", "feat/demo", "--depth=3")
                git(shallow, "checkout", "-q", "FETCH_HEAD")
                run_skip({"BASE_BRANCH": "main", "REZE_CI_CHECK_GITLAB_TAGS": "0"})
                self.assertFalse((shallow / ".ci-skip-native").exists())
        finally:
            server.shutdown()
            server.server_close()
            thread.join(timeout=2)

    def test_release_trigger_regex_matches_only_supported_semver_tags(self):
        proc = subprocess.run(
            [
                str(ROOT / "scripts/gcp-ci-setup.sh"),
                "--project", "reze-demo-123",
                "--dry-run",
            ],
            cwd=ROOT,
            capture_output=True,
            text=True,
            check=True,
        )
        pattern = next(
            token.split("=", 1)[1]
            for line in proc.stdout.splitlines()
            for token in shlex.split(line)
            if token.startswith("--tag-pattern=")
        )
        for tag in (
            "v3.0.0",
            "v3.0.0-beta.0",
            "v3.0.0-beta.12",
            "v3.0.0-rc.1",
        ):
            self.assertIsNotNone(re.fullmatch(pattern, tag), tag)
        for tag in (
            "3.0.0",
            "v03.0.0",
            "v3.0.0-beta",
            "v3.0.0-beta.01",
            "v3.0.0-dev.1",
        ):
            self.assertIsNone(re.fullmatch(pattern, tag), tag)

    def test_cloudbuild_website_sync_is_free_tier_and_uses_secret(self):
        text = (ROOT / "cloudbuild.website-sync.yaml").read_text(encoding="utf-8")
        self.assertIn("logging: CLOUD_LOGGING_ONLY", text)
        self.assertNotIn("machineType:", text)
        self.assertIn("cf-website-deploy-hook", text)
        self.assertIn("CF_WEBSITE_DEPLOY_HOOK", text)
        self.assertIn("scripts/ci/trigger-website-sync.sh", text)

    def test_gcp_ci_setup_dry_run_emits_website_sync_when_enabled(self):
        with tempfile.NamedTemporaryFile("w", encoding="utf-8") as fh:
            fh.write("https://api.cloudflare.com/client/v4/workers/builds/deploy_hooks/demo\n")
            fh.flush()
            proc = subprocess.run(
                [
                    str(ROOT / "scripts/gcp-ci-setup.sh"),
                    "--project", "reze-demo-123",
                    "--region", "us-central1",
                    "--connection", "gitlab-main",
                    "--repo", "reze",
                    "--website-hook-file", fh.name,
                    "--dry-run",
                ],
                cwd=ROOT,
                capture_output=True,
                text=True,
                check=True,
            )
        out = proc.stdout
        self.assertIn("cf-website-deploy-hook", out)
        self.assertIn("reze-website-sync", out)
        self.assertIn("--build-config=cloudbuild.website-sync.yaml", out)
        self.assertIn("--included-files=README.md", out)
        self.assertIn("configs/reze/rpg.json", out)

    def test_trigger_website_sync_posts_without_leaking_hook_url(self):
        recorded = []

        class Handler(http.server.BaseHTTPRequestHandler):
            def do_POST(self):
                recorded.append(self.path)
                if self.path == "/fail":
                    body = json.dumps({"success": False, "errors": ["bad hook"]}).encode("utf-8")
                else:
                    body = json.dumps({
                        "success": True,
                        "result": {"build_uuid": "build-1234"},
                    }).encode("utf-8")
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def log_message(self, format, *args):
                return

        server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            port = server.server_address[1]
            secret_token = "secret-hook-token-value"
            ok_url = f"http://127.0.0.1:{port}/{secret_token}"
            env = {
                **os.environ,
                "CF_WEBSITE_DEPLOY_HOOK": ok_url,
                "REZE_ALLOW_TEST_HOOK_URL": "1",
            }
            ok = subprocess.run(
                [str(ROOT / "scripts/ci/trigger-website-sync.sh")],
                cwd=ROOT,
                env=env,
                capture_output=True,
                text=True,
                check=True,
            )
            self.assertIn("build_uuid=build-1234", ok.stdout)
            self.assertNotIn(secret_token, ok.stdout + ok.stderr)
            self.assertEqual(recorded, [f"/{secret_token}"])

            fail_env = {
                **os.environ,
                "CF_WEBSITE_DEPLOY_HOOK": f"http://127.0.0.1:{port}/fail",
                "REZE_ALLOW_TEST_HOOK_URL": "1",
            }
            rejected = subprocess.run(
                [str(ROOT / "scripts/ci/trigger-website-sync.sh")],
                cwd=ROOT,
                env=fail_env,
                capture_output=True,
                text=True,
            )
            self.assertNotEqual(rejected.returncode, 0)
            self.assertIn("rejected", rejected.stderr)
        finally:
            server.shutdown()
            server.server_close()

    def test_pre_commit_runs_optional_gitleaks_when_available(self):
        with tempfile.TemporaryDirectory() as tmp:
            repo = Path(tmp) / "repo"
            bin_dir = Path(tmp) / "bin"
            no_gl_bin = Path(tmp) / "no_gl_bin"
            for d in (repo / ".githooks", repo / "scripts", bin_dir, no_gl_bin):
                d.mkdir(parents=True)
            shutil.copy2(ROOT / ".githooks/pre-commit", repo / ".githooks/pre-commit")
            stub_check = repo / "scripts/gitops-check.sh"
            stub_check.write_text("#!/usr/bin/env bash\nexit 0\n", encoding="utf-8")
            stub_check.chmod(0o755)
            log_path = Path(tmp) / "gitleaks_args.txt"
            stub_gl = bin_dir / "gitleaks"
            stub_gl.write_text(
                f"#!/usr/bin/env bash\nprintf '%s\\n' \"$*\" >> {shlex.quote(str(log_path))}\n",
                encoding="utf-8",
            )
            stub_gl.chmod(0o755)
            for tool in ("bash", "git", "grep", "uname"):
                src = shutil.which(tool)
                if src:
                    (no_gl_bin / tool).symlink_to(src)

            subprocess.run(["git", "init", "-q"], cwd=repo, check=True)

            # 1. Absent gitleaks emits [INFO] and succeeds.
            absent = subprocess.run(
                ["bash", ".githooks/pre-commit"],
                cwd=repo,
                env={"PATH": str(no_gl_bin), "HOME": str(tmp)},
                capture_output=True,
                text=True,
                check=True,
            )
            self.assertIn("[INFO] gitleaks not found in PATH", absent.stdout)

            # 2. Present gitleaks runs staged redacted scan (with --config when .gitleaks.toml exists).
            gl_env = {**os.environ, "PATH": f"{bin_dir}:{os.environ.get('PATH', '')}"}
            subprocess.run(["bash", ".githooks/pre-commit"], cwd=repo, env=gl_env, check=True)
            (repo / ".gitleaks.toml").write_text("[extend]\nuseDefault = true\n", encoding="utf-8")
            subprocess.run(["bash", ".githooks/pre-commit"], cwd=repo, env=gl_env, check=True)
            calls = [c for c in log_path.read_text(encoding="utf-8").splitlines() if c != "git --help"]
            self.assertEqual(calls[0], "git --staged --no-banner --redact")
            self.assertEqual(
                calls[1],
                f"git --staged --no-banner --redact --config {repo.resolve()}/.gitleaks.toml",
            )


if __name__ == "__main__":
    unittest.main()

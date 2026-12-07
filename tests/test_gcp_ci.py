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
        self.assertIn("id: 'check-skip'", text)
        self.assertIn("id: 'check-release-line'", text)
        self.assertIn("id: 'hygiene-and-tests'", text)
        self.assertIn("id: 'build-native'", text)
        self.assertIn("id: 'package-smoke'", text)
        self.assertIn("ci-lint:bookworm", text)
        self.assertIn("ci-native:bullseye", text)
        # Hygiene and native build run concurrently after check-skip.
        self.assertEqual(text.count("waitFor: ['check-skip']"), 2)
        self.assertNotIn(".ci-skip-all", text)
        self.assertNotIn(".ci-release-tag", text)
        self.assertNotRegex(text, r"(?<!\$)\$REF_NAME\b")

    def test_cloudbuild_inline_scripts_escape_shell_variables(self):
        builtin_subs = ("REF_NAME", "BRANCH_NAME", "TAG_NAME", "SHORT_SHA", "COMMIT_SHA")
        block_re = re.compile(r"(?m)^(?P<indent>\s*)-\s*\|\s*\n(?P<body>(?:(?P=indent)\s+.*\n|\s*\n)*)")
        assign_re = re.compile(r"(?m)^\s*([A-Za-z_][A-Za-z0-9_]*)=")
        for name in (
            "cloudbuild.yaml",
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
            "build-native",
            "fetch-assets",
            "package-smoke",
            "upload-packages",
            "publish-server-image",
            "verify-release-tag",
            "release-gitlab",
        ):
            self.assertIn(f"id: '{step_id}'", text)
        # Wave 1 steps start immediately in parallel.
        self.assertEqual(text.count("waitFor: ['-']"), 4)

    def test_ci_builder_dockerfile_preserves_glibc_231_and_prebakes_sdk(self):
        text = (ROOT / "scripts/docker/ci-builder.Dockerfile").read_text(encoding="utf-8")
        self.assertIn("FROM node:22-bookworm-slim AS ci-lint", text)
        self.assertIn("FROM debian:bullseye-slim AS ci-native", text)
        self.assertIn("REZE_SDK_ROOT=/opt/reze-sdk", text)
        self.assertIn(".fetch-sdk.sha256", text)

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
        self.assertIn("reze-release-tag", out)
        self.assertIn("reze-ci-images", out)
        self.assertIn("--build-config=cloudbuild.yaml", out)
        self.assertIn("--build-config=cloudbuild.release.yaml", out)
        self.assertIn("--build-config=cloudbuild.ci-builder.yaml", out)
        self.assertIn("beta", out)
        self.assertIn("rc", out)
        self.assertIn("[1-9", out)

    def test_release_notes_renderer_extracts_matching_changelog_section(self):
        with tempfile.TemporaryDirectory() as tmp:
            changelog = Path(tmp) / "CHANGELOG.md"
            out_file = Path(tmp) / "notes.md"
            changelog.write_text(
                "# Changelog\n\n"
                "## [Unreleased]\n\n"
                "## [2.0.8] - 2026-12-04\n\n"
                "### Fixed\n\n"
                "- Example fix entry.\n\n"
                "## [2.0.7] - 2026-12-04\n\n"
                "- Older entry.\n",
                encoding="utf-8",
            )
            subprocess.run(
                [
                    str(ROOT / "scripts/ci/release-gitlab.sh"),
                    "render-notes",
                    "v2.0.8",
                    str(out_file),
                    str(changelog),
                ],
                cwd=ROOT,
                check=True,
                capture_output=True,
                text=True,
            )
            rendered = out_file.read_text(encoding="utf-8")
            self.assertIn("Example fix entry.", rendered)
            self.assertNotIn("Older entry.", rendered)
            self.assertIn("registry.gitlab.com/loicck/reze/server:v2.0.8", rendered)
            self.assertIn("reze-native-v2.0.8.tar.gz", rendered)
            self.assertIn("or `:latest`", rendered)

    def test_release_notes_renderer_labels_beta_channel(self):
        with tempfile.TemporaryDirectory() as tmp:
            changelog = Path(tmp) / "CHANGELOG.md"
            out_file = Path(tmp) / "notes.md"
            changelog.write_text(
                "# Changelog\n\n"
                "## [Unreleased]\n\n"
                "## [3.0.0-beta.1] - 2026-12-06\n\n"
                "### Changed\n\n"
                "- Beta release.\n",
                encoding="utf-8",
            )
            subprocess.run(
                [
                    str(ROOT / "scripts/ci/release-gitlab.sh"),
                    "render-notes",
                    "v3.0.0-beta.1",
                    str(out_file),
                    str(changelog),
                ],
                cwd=ROOT,
                check=True,
                capture_output=True,
                text=True,
            )
            rendered = out_file.read_text(encoding="utf-8")
            self.assertIn("Beta release.", rendered)
            self.assertIn("server:v3.0.0-beta.1", rendered)
            self.assertIn("or `:beta`", rendered)
            self.assertNotIn("or `:latest`", rendered)

            beta_zero = subprocess.run(
                [
                    str(ROOT / "scripts/ci/release-gitlab.sh"),
                    "render-notes",
                    "v3.0.0-beta.0",
                    str(out_file),
                    str(changelog),
                ],
                cwd=ROOT,
                check=True,
                capture_output=True,
                text=True,
            )
            self.assertEqual(beta_zero.returncode, 0)

            for invalid in ("v3.0.0-beta.01", "v03.0.0-beta.1", "v3.0.0-beta."):
                failed = subprocess.run(
                    [
                        str(ROOT / "scripts/ci/release-gitlab.sh"),
                        "render-notes",
                        invalid,
                        str(out_file),
                        str(changelog),
                    ],
                    cwd=ROOT,
                    capture_output=True,
                    text=True,
                )
                self.assertNotEqual(failed.returncode, 0, invalid)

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
            def do_GET(self):  # noqa: N802
                if self.path.endswith("/refs?type=tag"):
                    body = b"[]"
                elif "/diff" in self.path:
                    body = json.dumps(diff_payload).encode("utf-8")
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
        finally:
            server.shutdown()
            server.server_close()
            thread.join(timeout=2)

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
    sys.exit(1)

if args[:3] == ["builds", "triggers", "import"]:
    for arg in args[3:]:
        if arg.startswith("--source="):
            src = pathlib.Path(arg.split("=", 1)[1])
            pathlib.Path(os.environ["FAKE_GCLOUD_IMPORTED"]).write_text(
                src.read_text(encoding="utf-8"), encoding="utf-8"
            )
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
            self.assertEqual(len(import_calls), 1)

            imported = json.loads(imported_path.read_text(encoding="utf-8"))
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

    def test_release_line_guard_requires_current_gitlab_tag(self):
        class TagHandler(http.server.BaseHTTPRequestHandler):
            status_code = 404
            payload = b'{"message":"404 Tag Not Found"}'

            def do_GET(self):  # noqa: N802
                body = type(self).payload
                self.send_response(type(self).status_code)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def log_message(self, format, *args):  # noqa: A002
                pass

        server = http.server.HTTPServer(("127.0.0.1", 0), TagHandler)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        env = {
            **os.environ,
            "GITLAB_API_URL": f"http://127.0.0.1:{server.server_address[1]}",
            "REZE_RELEASE_LINE_IGNORE_LOCAL": "1",
        }
        try:
            version = (ROOT / "VERSION").read_text(encoding="utf-8").strip()
            tag = f"v{version}"
            missing = subprocess.run(
                [str(ROOT / "scripts/ci/check-release-line.sh")],
                cwd=ROOT,
                env=env,
                capture_output=True,
                text=True,
            )
            self.assertNotEqual(missing.returncode, 0)
            self.assertIn(f"GitLab tag {tag} was not pushed", missing.stderr)

            TagHandler.status_code = 200
            TagHandler.payload = (
                f'{{"name":"{tag}","target":"tag-object",'
                f'"message":"Release {tag}",'
                f'"commit":{{"id":"commit-object"}}}}'
            ).encode("utf-8")
            found = subprocess.run(
                [str(ROOT / "scripts/ci/check-release-line.sh")],
                cwd=ROOT,
                env=env,
                capture_output=True,
                text=True,
                check=True,
            )
            self.assertIn(f"GitLab annotated release tag {tag} exists", found.stdout)

            TagHandler.payload = (
                f'{{"name":"{tag}","target":"commit-object",'
                f'"message":null,"commit":{{"id":"commit-object"}}}}'
            ).encode("utf-8")
            lightweight = subprocess.run(
                [str(ROOT / "scripts/ci/check-release-line.sh")],
                cwd=ROOT,
                env=env,
                capture_output=True,
                text=True,
            )
            self.assertNotEqual(lightweight.returncode, 0)
            self.assertIn("is not annotated", lightweight.stderr)
        finally:
            server.shutdown()
            server.server_close()
            thread.join(timeout=2)

    def test_release_pipeline_rejects_lightweight_gitlab_tag(self):
        class TagHandler(http.server.BaseHTTPRequestHandler):
            annotated = True

            def do_GET(self):  # noqa: N802
                if type(self).annotated:
                    body = (
                        b'{"name":"v3.0.0-beta.1","target":"tag-object",'
                        b'"message":"Release v3.0.0-beta.1",'
                        b'"commit":{"id":"commit-object"}}'
                    )
                else:
                    body = (
                        b'{"name":"v3.0.0-beta.1","target":"commit-object",'
                        b'"message":null,"commit":{"id":"commit-object"}}'
                    )
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def log_message(self, format, *args):  # noqa: A002
                pass

        server = http.server.HTTPServer(("127.0.0.1", 0), TagHandler)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        env = {
            **os.environ,
            "GITLAB_API_URL": f"http://127.0.0.1:{server.server_address[1]}",
            "GITLAB_TOKEN": "test-token",
        }
        try:
            valid = subprocess.run(
                [
                    str(ROOT / "scripts/ci/release-gitlab.sh"),
                    "verify-release-tag",
                    "v3.0.0-beta.1",
                ],
                cwd=ROOT,
                env=env,
                capture_output=True,
                text=True,
                check=True,
            )
            self.assertIn("Verified annotated GitLab release tag", valid.stdout)

            TagHandler.annotated = False
            lightweight = subprocess.run(
                [
                    str(ROOT / "scripts/ci/release-gitlab.sh"),
                    "verify-release-tag",
                    "v3.0.0-beta.1",
                ],
                cwd=ROOT,
                env=env,
                capture_output=True,
                text=True,
            )
            self.assertNotEqual(lightweight.returncode, 0)
            self.assertIn("is not annotated", lightweight.stderr)
        finally:
            server.shutdown()
            server.server_close()
            thread.join(timeout=2)

    def test_pre_push_requires_matching_annotated_tag_for_version_change(self):
        with tempfile.TemporaryDirectory() as tmp:
            repo = Path(tmp)
            hook = repo / ".githooks/pre-push"
            hook.parent.mkdir()
            shutil.copy2(ROOT / ".githooks/pre-push", hook)
            env = {
                **os.environ,
                "GIT_AUTHOR_NAME": "ReZE Dev",
                "GIT_AUTHOR_EMAIL": "reze-dev@localhost",
                "GIT_COMMITTER_NAME": "ReZE Dev",
                "GIT_COMMITTER_EMAIL": "reze-dev@localhost",
            }
            git = lambda *args, **kwargs: subprocess.run(
                ["git", *args],
                cwd=repo,
                env=env,
                capture_output=True,
                text=True,
                **kwargs,
            )
            self.assertEqual(git("init", "-q").returncode, 0)
            (repo / "VERSION").write_text("1.0.0\n", encoding="utf-8")
            self.assertEqual(git("add", "VERSION").returncode, 0)
            self.assertEqual(git("commit", "-q", "-m", "chore(release): v1.0.0").returncode, 0)
            initial = git("rev-parse", "HEAD").stdout.strip()

            (repo / "VERSION").write_text("1.1.0\n", encoding="utf-8")
            self.assertEqual(git("add", "VERSION").returncode, 0)
            self.assertEqual(git("commit", "-q", "-m", "chore(release): v1.1.0").returncode, 0)
            release = git("rev-parse", "HEAD").stdout.strip()

            missing = subprocess.run(
                ["bash", ".githooks/pre-push"],
                cwd=repo,
                env=env,
                capture_output=True,
                text=True,
                input=(
                    f"refs/heads/main {release} refs/heads/main {initial}\n"
                ),
            )
            self.assertNotEqual(missing.returncode, 0)
            self.assertIn("without pushing v1.1.0", missing.stderr)

            self.assertEqual(
                git("tag", "-a", "v1.1.0", "-m", "Release v1.1.0").returncode, 0
            )
            tag_object = git("rev-parse", "refs/tags/v1.1.0").stdout.strip()
            valid = subprocess.run(
                ["bash", ".githooks/pre-push"],
                cwd=repo,
                env=env,
                capture_output=True,
                text=True,
                input=(
                    f"refs/heads/main {release} refs/heads/main {initial}\n"
                    f"refs/tags/v1.1.0 {tag_object} refs/tags/v1.1.0 {'0' * 40}\n"
                ),
            )
            self.assertEqual(valid.returncode, 0, valid.stderr)

            alternate_ref = subprocess.run(
                ["bash", ".githooks/pre-push"],
                cwd=repo,
                env=env,
                capture_output=True,
                text=True,
                input=(
                    f"refs/heads/release {release} refs/heads/main {initial}\n"
                ),
            )
            self.assertNotEqual(alternate_ref.returncode, 0)
            self.assertIn("without pushing v1.1.0", alternate_ref.stderr)

            lightweight = git("tag", "v1.2.0").returncode
            self.assertEqual(lightweight, 0)
            lightweight_sha = git("rev-parse", "refs/tags/v1.2.0").stdout.strip()
            invalid = subprocess.run(
                ["bash", ".githooks/pre-push"],
                cwd=repo,
                env=env,
                capture_output=True,
                text=True,
                input=(
                    f"refs/tags/v1.2.0 {lightweight_sha} "
                    f"refs/tags/v1.2.0 {'0' * 40}\n"
                ),
            )
            self.assertNotEqual(invalid.returncode, 0)
            self.assertIn("must be annotated", invalid.stderr)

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


if __name__ == "__main__":
    unittest.main()

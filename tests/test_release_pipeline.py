"""Contract and behavior tests for the ReZE release pipeline (notes & tags)."""

from __future__ import annotations

import http.server
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import threading
import unittest


ROOT = Path(__file__).resolve().parent.parent


class TestReleasePipeline(unittest.TestCase):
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
                    str(ROOT / "scripts/ci/release-github.sh"),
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
            self.assertIn("ghcr.io/loic-ck/reze/server:v2.0.8", rendered)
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
                    str(ROOT / "scripts/ci/release-github.sh"),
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
                    str(ROOT / "scripts/ci/release-github.sh"),
                    "render-notes",
                    "v3.0.0-beta.0",
                    str(out_file),
                    str(changelog),
                ],
                cwd=ROOT,
                capture_output=True,
                text=True,
            )
            self.assertNotEqual(beta_zero.returncode, 0)
            self.assertIn("no non-empty section for v3.0.0-beta.0", beta_zero.stderr)

            for invalid in ("v3.0.0-beta.01", "v03.0.0-beta.1", "v3.0.0-beta."):
                failed = subprocess.run(
                    [
                        str(ROOT / "scripts/ci/release-github.sh"),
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

    def test_release_notes_renderer_rejects_missing_changelog_section(self):
        with tempfile.TemporaryDirectory() as tmp:
            changelog = Path(tmp) / "CHANGELOG.md"
            out_file = Path(tmp) / "notes.md"
            changelog.write_text(
                "# Changelog\n\n## [Unreleased]\n\n- work in progress\n",
                encoding="utf-8",
            )
            for tag, section in (
                ("v2.0.8", None),
                ("v2.0.9", "## [2.0.9]\n\n"),
            ):
                if section is not None:
                    changelog.write_text(
                        "# Changelog\n\n" + section + "## [2.0.8] - 2026-12-04\n\n- old\n",
                        encoding="utf-8",
                    )
                failed = subprocess.run(
                    [
                        str(ROOT / "scripts/ci/release-github.sh"),
                        "render-notes",
                        tag,
                        str(out_file),
                        str(changelog),
                    ],
                    cwd=ROOT,
                    capture_output=True,
                    text=True,
                )
                self.assertNotEqual(failed.returncode, 0, tag)
                self.assertIn(f"no non-empty section for {tag}", failed.stderr)
                self.assertFalse(out_file.exists())

    def test_release_line_guard_requires_current_github_tag(self):
        mode = {"state": "missing"}
        version = (ROOT / "VERSION").read_text(encoding="utf-8").strip()
        tag = f"v{version}"

        class TagHandler(http.server.BaseHTTPRequestHandler):
            def do_GET(self):  # noqa: N802
                if mode["state"] == "missing":
                    code, body = 404, b'{"message":"Not Found"}'
                elif "/git/ref/tags/" in self.path:
                    obj_type = "tag" if mode["state"] == "annotated" else "commit"
                    code = 200
                    body = (
                        f'{{"ref":"refs/tags/{tag}","object":{{"type":"{obj_type}","sha":"abc123",'
                        f'"url":"http://127.0.0.1:{server.server_address[1]}/repos/Loic-CK/reze/git/tags/abc123"}}}}'
                    ).encode("utf-8")
                else:
                    code = 200
                    body = f'{{"tag":"{tag}","message":"Release {tag}"}}'.encode("utf-8")
                self.send_response(code)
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
            "GITHUB_API_URL": f"http://127.0.0.1:{server.server_address[1]}",
            "REZE_RELEASE_LINE_IGNORE_LOCAL": "1",
        }
        try:
            missing = subprocess.run(
                [str(ROOT / "scripts/ci/check-release-line.sh")],
                cwd=ROOT, env=env, capture_output=True, text=True,
            )
            self.assertNotEqual(missing.returncode, 0)
            self.assertIn(f"GitHub tag {tag} was not pushed", missing.stderr)

            mode["state"] = "annotated"
            found = subprocess.run(
                [str(ROOT / "scripts/ci/check-release-line.sh")],
                cwd=ROOT, env=env, capture_output=True, text=True, check=True,
            )
            self.assertIn(f"GitHub annotated release tag {tag} exists", found.stdout)

            mode["state"] = "lightweight"
            lightweight = subprocess.run(
                [str(ROOT / "scripts/ci/check-release-line.sh")],
                cwd=ROOT, env=env, capture_output=True, text=True,
            )
            self.assertNotEqual(lightweight.returncode, 0)
            self.assertIn("is not annotated", lightweight.stderr)
        finally:
            server.shutdown()
            server.server_close()
            thread.join(timeout=2)

    def test_release_pipeline_rejects_lightweight_github_tag(self):
        state = {"annotated": True}

        class TagHandler(http.server.BaseHTTPRequestHandler):
            def do_GET(self):  # noqa: N802
                if "/git/ref/tags/" in self.path:
                    obj_type = "tag" if state["annotated"] else "commit"
                    body = (
                        f'{{"ref":"refs/tags/v3.0.0-beta.1","object":{{"type":"{obj_type}","sha":"abc123",'
                        f'"url":"http://127.0.0.1:{server.server_address[1]}/repos/Loic-CK/reze/git/tags/abc123"}}}}'
                    ).encode("utf-8")
                else:
                    body = b'{"tag":"v3.0.0-beta.1","message":"Release v3.0.0-beta.1"}'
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
            "GITHUB_API_URL": f"http://127.0.0.1:{server.server_address[1]}",
            "REZE_RELEASE_TAG_USE_API": "1",
        }
        try:
            valid = subprocess.run(
                [str(ROOT / "scripts/ci/release-github.sh"), "verify-release-tag", "v3.0.0-beta.1"],
                cwd=ROOT, env=env, capture_output=True, text=True, check=True,
            )
            self.assertIn("Verified annotated GitHub release tag", valid.stdout)

            state["annotated"] = False
            lightweight = subprocess.run(
                [str(ROOT / "scripts/ci/release-github.sh"), "verify-release-tag", "v3.0.0-beta.1"],
                cwd=ROOT, env=env, capture_output=True, text=True,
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
                cwd=repo, env=env, capture_output=True, text=True,
                input=f"refs/heads/main {release} refs/heads/main {initial}\n",
            )
            self.assertNotEqual(missing.returncode, 0)
            self.assertIn("without pushing v1.1.0", missing.stderr)

            self.assertEqual(git("tag", "-a", "v1.1.0", "-m", "Release v1.1.0").returncode, 0)
            tag_object = git("rev-parse", "refs/tags/v1.1.0").stdout.strip()
            valid = subprocess.run(
                ["bash", ".githooks/pre-push"],
                cwd=repo, env=env, capture_output=True, text=True,
                input=(
                    f"refs/heads/main {release} refs/heads/main {initial}\n"
                    f"refs/tags/v1.1.0 {tag_object} refs/tags/v1.1.0 {'0' * 40}\n"
                ),
            )
            self.assertEqual(valid.returncode, 0, valid.stderr)

            alternate_ref = subprocess.run(
                ["bash", ".githooks/pre-push"],
                cwd=repo, env=env, capture_output=True, text=True,
                input=f"refs/heads/release {release} refs/heads/main {initial}\n",
            )
            self.assertNotEqual(alternate_ref.returncode, 0)
            self.assertIn("without pushing v1.1.0", alternate_ref.stderr)

            self.assertEqual(git("tag", "v1.2.0").returncode, 0)
            lightweight_sha = git("rev-parse", "refs/tags/v1.2.0").stdout.strip()
            invalid = subprocess.run(
                ["bash", ".githooks/pre-push"],
                cwd=repo, env=env, capture_output=True, text=True,
                input=f"refs/tags/v1.2.0 {lightweight_sha} refs/tags/v1.2.0 {'0' * 40}\n",
            )
            self.assertNotEqual(invalid.returncode, 0)
            self.assertIn("must be annotated", invalid.stderr)

            deleted = subprocess.run(
                ["bash", ".githooks/pre-push"],
                cwd=repo, env=env, capture_output=True, text=True,
                input=f"refs/tags/v1.1.0 {'0' * 40} refs/tags/v1.1.0 {tag_object}\n",
            )
            self.assertNotEqual(deleted.returncode, 0)
            self.assertIn("refusing to delete release tag v1.1.0", deleted.stderr)

            replaced = subprocess.run(
                ["bash", ".githooks/pre-push"],
                cwd=repo, env=env, capture_output=True, text=True,
                input=f"refs/tags/v1.2.0 {lightweight_sha} refs/tags/v1.2.0 {tag_object}\n",
            )
            self.assertNotEqual(replaced.returncode, 0)
            self.assertIn("refusing to replace existing release tag v1.2.0", replaced.stderr)

    def test_release_github_usage_and_check_changelog(self):
        script = str(ROOT / "scripts/ci/release-github.sh")
        usage = subprocess.run([script, "bogus"], cwd=ROOT, capture_output=True, text=True)
        self.assertEqual(usage.returncode, 2)
        self.assertIn("verify-release-tag", usage.stderr)
        self.assertIn("check-changelog", usage.stderr)
        self.assertIn("check-release-absent", usage.stderr)

        with tempfile.TemporaryDirectory() as tmp:
            changelog = Path(tmp) / "CHANGELOG.md"
            changelog.write_text(
                "# Changelog\n\n"
                "## [v3.0.0-beta.1] - 2026-12-06\n\n- First beta.\n\n"
                "## [3.0.0-beta.2] - 2026-12-07\n\n- Second beta.\n\n"
                "## [3.0.0-beta.3] - 2026-12-08\n\n",
                encoding="utf-8",
            )
            for tag in ("v3.0.0-beta.1", "v3.0.0-beta.2"):
                ok = subprocess.run(
                    [script, "check-changelog", tag, str(changelog)],
                    cwd=ROOT, capture_output=True, text=True, check=True,
                )
                self.assertIn(f"Verified non-empty CHANGELOG.md section for {tag}", ok.stdout)
            for tag in ("v3.0.0-beta.3", "v9.9.9"):
                bad = subprocess.run(
                    [script, "check-changelog", tag, str(changelog)],
                    cwd=ROOT, capture_output=True, text=True,
                )
                self.assertNotEqual(bad.returncode, 0, tag)
                self.assertIn(f"no non-empty section for {tag}", bad.stderr)


if __name__ == "__main__":
    unittest.main()

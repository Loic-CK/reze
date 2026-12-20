"""Contract and behavior tests for the ReZE release pipeline.

Covers CHANGELOG-gated release notes rendering, Generic Package upload gates,
GitLab release-tag verification, and pre-push release-tag immutability.
Split from test_gcp_ci.py (AGENTS.md §6 file-size ceiling) by cohesive
responsibility; discovery pattern test_*.py picks it up automatically.
"""

from __future__ import annotations

import http.server
import json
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
            self.assertIn("registry.gitlab.com/reze-cs/reze/server:v2.0.8", rendered)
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

            # beta.0 is a valid tag format, but without a matching CHANGELOG
            # section the renderer must now fail (placeholder notes are banned).
            beta_zero = subprocess.run(
                [
                    str(ROOT / "scripts/ci/release-gitlab.sh"),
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

    def test_release_notes_renderer_rejects_missing_changelog_section(self):
        with tempfile.TemporaryDirectory() as tmp:
            changelog = Path(tmp) / "CHANGELOG.md"
            out_file = Path(tmp) / "notes.md"
            changelog.write_text(
                "# Changelog\n\n## [Unreleased]\n\n- work in progress\n",
                encoding="utf-8",
            )
            for tag, section in (
                # No matching section at all.
                ("v2.0.8", None),
                # Matching header but empty body: placeholder notes are banned.
                ("v2.0.9", "## [2.0.9]\n\n"),
            ):
                if section is not None:
                    changelog.write_text(
                        "# Changelog\n\n" + section + "## [2.0.8] - 2026-12-04\n\n- old\n",
                        encoding="utf-8",
                    )
                failed = subprocess.run(
                    [
                        str(ROOT / "scripts/ci/release-gitlab.sh"),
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

    def test_upload_packages_gates_on_changelog_and_existing_package(self):
        version = (ROOT / "VERSION").read_text(encoding="utf-8").strip()
        release_tag = f"v{version}"

        class PackageHandler(http.server.BaseHTTPRequestHandler):
            package_exists = True

            def do_GET(self):  # noqa: N802
                if "/packages" not in self.path:
                    self.send_response(404)
                    self.end_headers()
                    return
                packages = (
                    [{
                        "name": "reze-native",
                        "version": release_tag,
                        "package_type": "generic",
                    }]
                    if type(self).package_exists
                    else []
                )
                body = json.dumps(packages).encode("utf-8")
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def do_PUT(self):  # noqa: N802
                self.send_response(404)
                self.end_headers()

            def log_message(self, format, *args):  # noqa: A002
                pass

        server = http.server.HTTPServer(("127.0.0.1", 0), PackageHandler)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        env = {
            **os.environ,
            "GITLAB_API_URL": f"http://127.0.0.1:{server.server_address[1]}",
            "GITLAB_TOKEN": "test-token",
        }
        try:
            # 1. Tags without a real CHANGELOG.md section never upload.
            missing = subprocess.run(
                [
                    str(ROOT / "scripts/ci/release-gitlab.sh"),
                    "upload-packages",
                    "v9.9.9",
                ],
                cwd=ROOT,
                env=env,
                capture_output=True,
                text=True,
            )
            self.assertNotEqual(missing.returncode, 0)
            self.assertIn("no non-empty section for v9.9.9", missing.stderr)

            # 2. Published Generic Package versions are immutable.
            dupe = subprocess.run(
                [
                    str(ROOT / "scripts/ci/release-gitlab.sh"),
                    "upload-packages",
                    release_tag,
                ],
                cwd=ROOT,
                env=env,
                capture_output=True,
                text=True,
            )
            self.assertNotEqual(dupe.returncode, 0)
            self.assertIn("already exists", dupe.stderr)

            # 3. With no existing package the gate passes and the upload loop
            # proceeds (it then fails on missing local artifacts, never on the
            # gate checks).
            PackageHandler.package_exists = False
            advanced = subprocess.run(
                [
                    str(ROOT / "scripts/ci/release-gitlab.sh"),
                    "upload-packages",
                    release_tag,
                ],
                cwd=ROOT,
                env=env,
                capture_output=True,
                text=True,
            )
            self.assertNotEqual(advanced.returncode, 0)
            self.assertNotIn("already exists", advanced.stderr)
            self.assertNotIn("no non-empty section", advanced.stderr)
        finally:
            server.shutdown()
            server.server_close()
            thread.join(timeout=2)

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

            # Published SemVer release tags are immutable: deletions and
            # replacements of existing remote tags must be refused.
            deleted = subprocess.run(
                ["bash", ".githooks/pre-push"],
                cwd=repo,
                env=env,
                capture_output=True,
                text=True,
                input=(
                    f"refs/tags/v1.1.0 {'0' * 40} "
                    f"refs/tags/v1.1.0 {tag_object}\n"
                ),
            )
            self.assertNotEqual(deleted.returncode, 0)
            self.assertIn("refusing to delete release tag v1.1.0", deleted.stderr)

            replaced = subprocess.run(
                ["bash", ".githooks/pre-push"],
                cwd=repo,
                env=env,
                capture_output=True,
                text=True,
                input=(
                    f"refs/tags/v1.2.0 {lightweight_sha} "
                    f"refs/tags/v1.2.0 {tag_object}\n"
                ),
            )
            self.assertNotEqual(replaced.returncode, 0)
            self.assertIn("refusing to replace existing release tag v1.2.0", replaced.stderr)

    def test_release_gitlab_usage_and_check_changelog(self):
        script = str(ROOT / "scripts/ci/release-gitlab.sh")
        usage = subprocess.run([script, "bogus"], cwd=ROOT, capture_output=True, text=True)
        self.assertEqual(usage.returncode, 2)
        self.assertIn("verify-release-tag", usage.stderr)
        self.assertIn("check-changelog", usage.stderr)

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
                    cwd=ROOT,
                    capture_output=True,
                    text=True,
                    check=True,
                )
                self.assertIn(f"Verified non-empty CHANGELOG.md section for {tag}", ok.stdout)
            for tag in ("v3.0.0-beta.3", "v9.9.9"):
                bad = subprocess.run(
                    [script, "check-changelog", tag, str(changelog)],
                    cwd=ROOT,
                    capture_output=True,
                    text=True,
                )
                self.assertNotEqual(bad.returncode, 0, tag)
                self.assertIn(f"no non-empty section for {tag}", bad.stderr)

    def test_upload_packages_filters_and_paginates_immutability_check(self):
        from urllib.parse import parse_qs, urlparse

        version = (ROOT / "VERSION").read_text(encoding="utf-8").strip()
        release_tag = f"v{version}"
        requests: list[dict[str, list[str]]] = []
        mode = {"name": "header_page2_hit"}

        class PagedHandler(http.server.BaseHTTPRequestHandler):
            def do_GET(self):  # noqa: N802
                parsed = urlparse(self.path)
                qs = parse_qs(parsed.query)
                requests.append(qs)
                page = int(qs.get("page", ["1"])[0])
                hit = {"name": "reze-native", "version": release_tag, "package_type": "generic"}
                filler = [{"name": f"other-{i}", "version": "v1.0.0"} for i in range(100)]
                next_hdr = ""
                send_next_hdr = True
                if mode["name"] == "header_page2_hit":
                    payload = filler if page == 1 else [hit]
                    next_hdr = "2" if page == 1 else ""
                elif mode["name"] == "header_page2_empty":
                    payload = filler if page == 1 else []
                    next_hdr = "2" if page == 1 else ""
                else:  # fallback without X-Next-Page header
                    send_next_hdr = False
                    payload = filler if page == 1 else [hit]
                body = json.dumps(payload).encode("utf-8")
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                if send_next_hdr:
                    self.send_header("X-Next-Page", next_hdr)
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def log_message(self, format, *args):  # noqa: A002
                pass

        server = http.server.HTTPServer(("127.0.0.1", 0), PagedHandler)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        env = {
            **os.environ,
            "GITLAB_API_URL": f"http://127.0.0.1:{server.server_address[1]}",
            "GITLAB_TOKEN": "test-token",
        }
        script = str(ROOT / "scripts/ci/release-gitlab.sh")
        try:
            for case, expect_collision in (
                ("header_page2_hit", True),
                ("fallback_no_header_page2_hit", True),
                ("header_page2_empty", False),
            ):
                requests.clear()
                mode["name"] = case
                proc = subprocess.run(
                    [script, "upload-packages", release_tag],
                    cwd=ROOT,
                    env=env,
                    capture_output=True,
                    text=True,
                )
                self.assertNotEqual(proc.returncode, 0, case)
                self.assertEqual(len(requests), 2, f"{case}: {requests}")
                for idx, qs in enumerate(requests, start=1):
                    self.assertEqual(qs.get("package_type"), ["generic"])
                    self.assertEqual(qs.get("package_name"), ["reze-native"])
                    self.assertEqual(qs.get("package_version"), [release_tag])
                    self.assertEqual(qs.get("page"), [str(idx)])
                if expect_collision:
                    self.assertIn("already exists", proc.stderr, case)
                else:
                    self.assertNotIn("already exists", proc.stderr, case)
        finally:
            server.shutdown()
            server.server_close()
            thread.join(timeout=2)

    def test_create_release_put_uses_url_encode_helper(self):
        version = (ROOT / "VERSION").read_text(encoding="utf-8").strip()
        release_tag = f"v{version}"
        script_text = (ROOT / "scripts/ci/release-gitlab.sh").read_text(encoding="utf-8")
        self.assertIn('encoded_tag="$(url_encode "$tag")"', script_text)
        self.assertIn('"${releases_url}/${encoded_tag}"', script_text)
        self.assertNotIn('"${releases_url}/${tag}"', script_text)

        # Verify url_encode itself percent-encodes reserved characters.
        fn_block = script_text.split("url_encode() {", 1)[1].split("\n}\n", 1)[0]
        encoded = subprocess.run(
            ["bash", "-c", f"url_encode() {{{fn_block}\n}}\nurl_encode 'v1.0.0+rc/1 a'"],
            capture_output=True,
            text=True,
            check=True,
        ).stdout.strip()
        self.assertEqual(encoded, "v1.0.0%2Brc%2F1%20a")

        calls: list[tuple[str, str]] = []
        post_bodies: list[dict] = []

        class ReleaseHandler(http.server.BaseHTTPRequestHandler):
            def do_POST(self):  # noqa: N802
                calls.append(("POST", self.path))
                raw = self.rfile.read(int(self.headers.get("Content-Length", "0")))
                post_bodies.append(json.loads(raw.decode("utf-8")))
                self.send_response(409)
                self.end_headers()

            def do_PUT(self):  # noqa: N802
                calls.append(("PUT", self.path))
                self.rfile.read(int(self.headers.get("Content-Length", "0")))
                self.send_response(200)
                self.end_headers()

            def log_message(self, format, *args):  # noqa: A002
                pass

        server = http.server.HTTPServer(("127.0.0.1", 0), ReleaseHandler)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        desc_path = ROOT / "build/release/release_description.md"
        existed = desc_path.exists()
        prev_desc = desc_path.read_bytes() if existed else None
        env = {
            **os.environ,
            "GITLAB_API_URL": f"http://127.0.0.1:{server.server_address[1]}",
            "GITLAB_TOKEN": "test-token",
        }
        try:
            proc = subprocess.run(
                [str(ROOT / "scripts/ci/release-gitlab.sh"), "create-release", release_tag],
                cwd=ROOT, env=env, capture_output=True, text=True, check=True,
            )
            self.assertIn(f"Updated GitLab Release {release_tag}", proc.stdout)
            self.assertEqual(
                calls,
                [
                    ("POST", "/projects/reze-cs%2Freze/releases"),
                    ("PUT", f"/projects/reze-cs%2Freze/releases/{release_tag}"),
                ],
            )
            link_urls = [item["url"] for item in post_bodies[0]["assets"]["links"]]
            self.assertTrue(any(u.endswith(f"/reze-server-sbom/{release_tag}/reze-server-{release_tag}.cdx.json") for u in link_urls))
            self.assertTrue(any(u.endswith(f"/reze-server-sbom/{release_tag}/reze-server-{release_tag}.cdx.json.sha256") for u in link_urls))
        finally:
            server.shutdown()
            server.server_close()
            thread.join(timeout=2)
            if existed and prev_desc is not None:
                desc_path.write_bytes(prev_desc)
            elif not existed and desc_path.exists():
                desc_path.unlink()

    def test_cloudbuild_release_dag_gates_abi_and_publish(self):
        import ast
        import re

        text = (ROOT / "cloudbuild.release.yaml").read_text(encoding="utf-8")
        steps: dict[str, str] = {}
        chunks = re.split(r"(?m)^  - id: '([^']+)'\s*$", text)
        for i in range(1, len(chunks), 2):
            steps[chunks[i]] = chunks[i + 1]

        def wait_for(step_id: str) -> set[str]:
            m = re.search(r"(?m)^\s*waitFor:\s*(\[.*\])\s*$", steps[step_id])
            self.assertIsNotNone(m, f"Missing waitFor on {step_id}")
            return set(ast.literal_eval(m.group(1)))

        wave1 = {sid for sid in steps if wait_for(sid) == {"-"}}
        self.assertEqual(
            wave1,
            {"hygiene-and-tests", "build-native", "fetch-assets", "verify-release-tag", "check-changelog"},
        )
        self.assertEqual(wait_for("package-smoke"), {"build-native"})
        self.assertEqual(wait_for("native-abi-contract"), {"build-native"})
        self.assertIn(
            "REZE_REQUIRE_NATIVE_BINARIES=1 python3 -m unittest tests/test_ez_compat.py -v",
            steps["native-abi-contract"],
        )
        self.assertIn("ci-lint:bookworm", steps["native-abi-contract"])
        self.assertIn("ci-lint:bookworm", steps["check-changelog"])
        self.assertIn("check-changelog", steps["check-changelog"])
        self.assertIn("upload-packages", wait_for("publish-server-image"))
        self.assertIn("native-abi-contract", wait_for("publish-server-image"))
        self.assertIn("check-changelog", wait_for("publish-server-image"))
        self.assertIn("native-abi-contract", wait_for("upload-packages"))
        self.assertIn("check-changelog", wait_for("upload-packages"))
        self.assertEqual(wait_for("upload-sbom"), {"publish-server-image"})
        self.assertIn("upload-sbom", steps["upload-sbom"])
        self.assertEqual(wait_for("release-gitlab"), {"upload-packages", "publish-server-image", "upload-sbom"})

        publish = steps["publish-server-image"]
        build_idx = publish.index("docker build")
        smoke_idx = publish.index("--entrypoint /bin/sh")
        trivy_idx = publish.index("ghcr.io/aquasecurity/trivy:")
        syft_idx = publish.index("ghcr.io/anchore/syft:")
        push_idx = publish.index("docker push")
        self.assertLess(build_idx, smoke_idx)
        self.assertLess(smoke_idx, trivy_idx)
        self.assertLess(trivy_idx, syft_idx)
        self.assertLess(syft_idx, push_idx)
        for token in (
            "--cap-drop ALL",
            "--security-opt no-new-privileges",
            "--network none",
            'test "$$(id -u)" = "1000"',
            "test -x /usr/local/bin/reze-entrypoint",
            "bash -n /usr/local/bin/reze-entrypoint",
            "/opt/reze-seed/hlds/cstrike/addons/reze/dlls/reze_mm_i386.so",
            "/opt/reze-seed/hlds/cstrike/addons/amxmodx/modules/reze_ez_amxx_i386.so",
            "/opt/reze-seed/hlds/cstrike/addons/reze/scripts",
            "/opt/reze-seed/hlds/cstrike/addons/reze/configs",
            "test ! -e /opt/reze-seed/hlds/cstrike/server.cfg",
            "/var/run/docker.sock:/var/run/docker.sock",
            "--no-progress",
            "--ignore-unfixed",
            "--severity CRITICAL,HIGH",
            "--exit-code 1",
            "-o cyclonedx-json",
            "build/release/reze-server-$${TAG_NAME}.cdx.json",
            "build/release/reze-server-$${TAG_NAME}.cdx.json.sha256",
            "sha256sum \"reze-server-$${TAG_NAME}.cdx.json\"",
        ):
            self.assertIn(token, publish)
        self.assertRegex(
            publish,
            r"ghcr\.io/aquasecurity/trivy:[0-9]+\.[0-9]+\.[0-9]+@sha256:[0-9a-f]{64}",
        )
        self.assertRegex(
            publish,
            r"ghcr\.io/anchore/syft:v[0-9]+\.[0-9]+\.[0-9]+@sha256:[0-9a-f]{64}",
        )
        # Validate rendered shell syntax (Cloud Build unescapes $$ -> $).
        script_body = publish.split("- |\n", 1)[1].replace("$$", "$")
        subprocess.run(["bash", "-n"], input=script_body, text=True, check=True)

    def test_renovate_config_valid_and_matches_repo_pins(self):
        import re

        cfg = json.loads((ROOT / "renovate.json").read_text(encoding="utf-8"))
        self.assertEqual(cfg["$schema"], "https://docs.renovatebot.com/renovate-schema.json")
        self.assertIn("config:recommended", cfg["extends"])
        self.assertIs(cfg["automerge"], False)
        self.assertIs(cfg["dependencyDashboard"]["enabled"], True)
        self.assertTrue(cfg["schedule"])
        self.assertEqual(cfg["prConcurrentLimit"], 2)
        self.assertTrue(cfg["dockerfile"]["enabled"])
        self.assertTrue(cfg["github-actions"]["enabled"])
        self.assertTrue(cfg["customManagers"])

        sample_files = {
            "scripts/fetch-sdk.sh": (ROOT / "scripts/fetch-sdk.sh").read_text(encoding="utf-8"),
            "scripts/install_assets.py": (ROOT / "scripts/install_assets.py").read_text(encoding="utf-8"),
            "cloudbuild.yaml": (ROOT / "cloudbuild.yaml").read_text(encoding="utf-8"),
            "cloudbuild.release.yaml": (ROOT / "cloudbuild.release.yaml").read_text(encoding="utf-8"),
            "cloudbuild.sonar.yaml": (ROOT / "cloudbuild.sonar.yaml").read_text(encoding="utf-8"),
        }
        matched_total = 0
        for mgr in cfg["customManagers"]:
            self.assertEqual(mgr["customType"], "regex")
            if mgr.get("datasourceTemplate") == "git-refs":
                pkg_url = mgr.get("packageNameTemplate", "")
                self.assertTrue(pkg_url.startswith("https://github.com/"), pkg_url)
                self.assertTrue(pkg_url.endswith(".git"), pkg_url)
            for pattern in mgr["matchStrings"]:
                py_pattern = re.sub(r"\(\?<([A-Za-z_][A-Za-z0-9_]*)>", r"(?P<\1>", pattern)
                rx = re.compile(py_pattern)
                hits = [
                    rel for rel, content in sample_files.items()
                    if any(re.search(fp.strip("/"), rel) for fp in mgr["managerFilePatterns"])
                    and rx.search(content)
                ]
                self.assertTrue(hits, f"Renovate pattern matched no files: {pattern}")
                matched_total += len(hits)
        self.assertGreaterEqual(matched_total, 8)

        rules = cfg["packageRules"]
        bullseye_rule = next(r for r in rules if r.get("matchCurrentValue") == "/bullseye/")
        bullseye_rx = re.compile(bullseye_rule["allowedVersions"].strip("/"))
        self.assertRegex("bullseye-slim", bullseye_rx)
        self.assertRegex("22-bullseye-slim", bullseye_rx)
        self.assertNotRegex("bookworm-slim", bullseye_rx)
        for target in ("scripts/fetch-sdk.sh", "scripts/install_assets.py"):
            rule = next(r for r in rules if target in r.get("matchFileNames", ()))
            self.assertIs(rule.get("dependencyDashboardApproval"), True)

    def test_reproducible_packaging_and_opt_in_ccache(self):
        pkg = (ROOT / "scripts/ci/build-and-package.sh").read_text(encoding="utf-8")
        for token in (
            "export SOURCE_DATE_EPOCH=",
            "--sort=name",
            '--mtime="@${SOURCE_DATE_EPOCH}"',
            "--owner=0",
            "--group=0",
            "--numeric-owner",
            "gzip -n",
            "check-glibc.sh",
            "SHA256SUMS.txt",
            "scripts/lib/ipc_stats.py",
        ):
            self.assertIn(token, pkg)

        build = (ROOT / "scripts/build-native.sh").read_text(encoding="utf-8")
        for token in (
            "REZE_CCACHE",
            "-DCMAKE_C_COMPILER_LAUNCHER=ccache",
            "-DCMAKE_CXX_COMPILER_LAUNCHER=ccache",
            "[INFO] ccache enabled",
            "[INFO] ccache disabled",
            "SOURCE_DATE_EPOCH",
        ):
            self.assertIn(token, build)

    def test_deploy_manifests_are_hardened(self):
        import yaml

        compose = yaml.safe_load((ROOT / "deploy/compose.yaml").read_text(encoding="utf-8"))
        reze = compose["services"]["reze"]
        self.assertIs(reze["init"], True)
        self.assertIn("ALL", reze["cap_drop"])
        self.assertIn("no-new-privileges:true", reze["security_opt"])
        self.assertEqual(reze["environment"]["PORT"], "${REZE_PORT:-27099}")
        self.assertIn("reze-data:/data", reze["volumes"])
        self.assertIn("reze-data", compose["volumes"])
        caddy = compose["services"]["caddy"]
        self.assertIn("fastdl", caddy["profiles"])
        self.assertIn("ALL", caddy["cap_drop"])
        self.assertIn("no-new-privileges:true", caddy["security_opt"])
        self.assertRegex(caddy["image"], r"^caddy:[0-9]+\.[0-9]+\.[0-9]+-alpine@sha256:[0-9a-f]{64}$")

        unit = (ROOT / "deploy/reze.service").read_text(encoding="utf-8")
        for line in (
            "User=reze",
            "NoNewPrivileges=true",
            "ProtectSystem=strict",
            "PrivateTmp=true",
            "Restart=on-failure",
            "WorkingDirectory=/opt/reze",
            "Environment=FASTDL=0",
            "Environment=DISCORD_BOT=0",
            "ExecStart=/opt/reze/start.sh",
        ):
            self.assertIn(line, unit)

        for name, script in (
            ("reze-fastdl.service", "/opt/reze/scripts/fastdl.py"),
            ("reze-discord.service", "/opt/reze/scripts/discord_bot.py"),
        ):
            companion = (ROOT / "deploy" / name).read_text(encoding="utf-8")
            for line in (
                "BindsTo=reze.service",
                "PartOf=reze.service",
                "After=reze.service",
                "User=reze",
                "NoNewPrivileges=true",
                "ProtectSystem=strict",
                "PrivateTmp=true",
                "Restart=on-failure",
                "ReadWritePaths=/opt/reze/hlds/cstrike/addons/reze/data",
                script,
            ):
                self.assertIn(line, companion, name)
            exec_line = next(line for line in companion.splitlines() if line.startswith("ExecStart="))
            self.assertNotIn("--daemon", exec_line, name)

    def test_upload_sbom_checks_immutability_and_uploads_pair(self):
        version = (ROOT / "VERSION").read_text(encoding="utf-8").strip()
        release_tag = f"v{version}"
        uploads: list[tuple[str, bytes]] = []
        state = {"exists": True}

        class SbomHandler(http.server.BaseHTTPRequestHandler):
            def do_GET(self):  # noqa: N802
                payload = (
                    [{"name": "reze-server-sbom", "version": release_tag, "package_type": "generic"}]
                    if state["exists"]
                    else []
                )
                body = json.dumps(payload).encode("utf-8")
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def do_PUT(self):  # noqa: N802
                length = int(self.headers.get("Content-Length", "0"))
                uploads.append((self.path, self.rfile.read(length)))
                self.send_response(201)
                self.end_headers()

            def log_message(self, format, *args):  # noqa: A002
                pass

        server = http.server.HTTPServer(("127.0.0.1", 0), SbomHandler)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        rel_dir = ROOT / "build/release"
        rel_dir_existed = rel_dir.exists()
        sbom = rel_dir / f"reze-server-{release_tag}.cdx.json"
        sbom_sha = rel_dir / f"reze-server-{release_tag}.cdx.json.sha256"
        env = {
            **os.environ,
            "GITLAB_API_URL": f"http://127.0.0.1:{server.server_address[1]}",
            "GITLAB_TOKEN": "test-token",
        }
        script = str(ROOT / "scripts/ci/release-gitlab.sh")
        try:
            dupe = subprocess.run(
                [script, "upload-sbom", release_tag],
                cwd=ROOT, env=env, capture_output=True, text=True,
            )
            self.assertNotEqual(dupe.returncode, 0)
            self.assertIn("reze-server-sbom", dupe.stderr)
            self.assertIn("already exists", dupe.stderr)

            state["exists"] = False
            missing = subprocess.run(
                [script, "upload-sbom", release_tag],
                cwd=ROOT, env=env, capture_output=True, text=True,
            )
            self.assertNotEqual(missing.returncode, 0)
            self.assertIn("missing or empty", missing.stderr)

            rel_dir.mkdir(parents=True, exist_ok=True)
            sbom.write_text('{"bomFormat":"CycloneDX"}\n', encoding="utf-8")
            sbom_sha.write_text(f"{'0' * 64}  {sbom.name}\n", encoding="utf-8")
            ok = subprocess.run(
                [script, "upload-sbom", release_tag],
                cwd=ROOT, env=env, capture_output=True, text=True, check=True,
            )
            self.assertIn(sbom.name, ok.stdout)
            self.assertEqual(
                [p for p, _ in uploads],
                [
                    f"/projects/reze-cs%2Freze/packages/generic/reze-server-sbom/{release_tag}/{sbom.name}",
                    f"/projects/reze-cs%2Freze/packages/generic/reze-server-sbom/{release_tag}/{sbom_sha.name}",
                ],
            )
        finally:
            server.shutdown()
            server.server_close()
            thread.join(timeout=2)
            sbom.unlink(missing_ok=True)
            sbom_sha.unlink(missing_ok=True)
            if not rel_dir_existed and rel_dir.exists() and not any(rel_dir.iterdir()):
                rel_dir.rmdir()


if __name__ == "__main__":
    unittest.main()

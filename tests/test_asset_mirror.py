"""Unit and contract tests for multi-URL asset mirrors and release mirroring."""

from __future__ import annotations

import hashlib
import http.server
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import threading
import unittest
from unittest import mock

import yaml

ROOT = Path(__file__).resolve().parent.parent
SCRIPTS_DIR = ROOT / "scripts"
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

import install_assets as ia  # noqa: E402
from install import _common  # noqa: E402


def _sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


class _FixtureServer:
    """Loopback HTTP server serving fixed status/body responses per path."""

    def __init__(self, routes: dict[str, tuple[int, bytes]]) -> None:
        self.routes = routes
        self.requests: list[str] = []
        outer = self

        class Handler(http.server.BaseHTTPRequestHandler):
            def do_GET(self):  # noqa: N802
                outer.requests.append(self.path)
                status, body = outer.routes.get(self.path, (404, b"not found"))
                self.send_response(status)
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def log_message(self, format, *args):  # noqa: A002
                pass

        self.server = http.server.HTTPServer(("127.0.0.1", 0), Handler)
        self.port = self.server.server_address[1]
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)

    def url(self, path: str) -> str:
        return f"http://127.0.0.1:{self.port}{path}"

    def __enter__(self) -> "_FixtureServer":
        self.thread.start()
        return self

    def __exit__(self, *exc_info) -> None:
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(timeout=2)


class TestMultiUrlDownloadFallback(unittest.TestCase):
    def test_first_404_falls_back_to_second_and_verifies_sha256(self):
        payload = b"valid-yapb-archive-bytes"
        expected = _sha256_bytes(payload)
        routes = {
            "/missing": (404, b""),
            "/mirror": (200, payload),
        }
        with _FixtureServer(routes) as srv, tempfile.TemporaryDirectory() as tmp:
            dest = os.path.join(tmp, "artifact.tar.xz")
            ok = _common.download_file(
                [srv.url("/missing"), srv.url("/mirror")],
                dest,
                expected_sha256=expected,
                retries=1,
            )
            self.assertTrue(ok)
            self.assertEqual(srv.requests, ["/missing", "/mirror"])
            self.assertEqual(Path(dest).read_bytes(), payload)

    def test_bad_sha256_rejects_first_and_succeeds_on_valid_second(self):
        good = b"authentic-release-tarball"
        bad = b"corrupted-or-tampered-bytes"
        expected = _sha256_bytes(good)
        routes = {
            "/tampered": (200, bad),
            "/good": (200, good),
        }
        with _FixtureServer(routes) as srv, tempfile.TemporaryDirectory() as tmp:
            dest = os.path.join(tmp, "artifact.tar.xz")
            ok = _common.download_file(
                srv.url("/tampered"),
                dest,
                expected_sha256=expected,
                retries=1,
                fallback_urls=[srv.url("/good")],
            )
            self.assertTrue(ok)
            self.assertEqual(srv.requests, ["/tampered", "/good"])
            self.assertEqual(Path(dest).read_bytes(), good)
            # No stray temp files left behind
            self.assertEqual(os.listdir(tmp), ["artifact.tar.xz"])

    def test_all_bad_sha256_fails_closed_without_writing_dest(self):
        expected = _sha256_bytes(b"expected-bytes")
        routes = {
            "/bad1": (200, b"wrong-one"),
            "/bad2": (200, b"wrong-two"),
        }
        with _FixtureServer(routes) as srv, tempfile.TemporaryDirectory() as tmp:
            dest = os.path.join(tmp, "artifact.tar.xz")
            with self.assertRaisesRegex(RuntimeError, "SHA-256 mismatch"):
                _common.download_file(
                    [srv.url("/bad1"), srv.url("/bad2")],
                    dest,
                    expected_sha256=expected,
                    retries=1,
                )
            self.assertFalse(os.path.exists(dest))

    def test_all_404_returns_false(self):
        expected = _sha256_bytes(b"expected-bytes")
        with _FixtureServer({}) as srv, tempfile.TemporaryDirectory() as tmp:
            dest = os.path.join(tmp, "artifact.tar.xz")
            ok = _common.download_file(
                [srv.url("/missing1"), srv.url("/missing2")],
                dest,
                expected_sha256=expected,
                retries=1,
            )
            self.assertFalse(ok)
            self.assertFalse(os.path.exists(dest))

    def test_multi_url_requires_expected_sha256(self):
        with tempfile.TemporaryDirectory() as tmp:
            dest = os.path.join(tmp, "artifact.tar.xz")
            with self.assertRaisesRegex(ValueError, "expected_sha256 is required"):
                _common.download_file(
                    ["http://127.0.0.1:1/a", "http://127.0.0.1:1/b"],
                    dest,
                    expected_sha256="",
                )


class TestYapbMirrorConfig(unittest.TestCase):
    def test_yapb_artifact_and_mirror_order(self):
        yapb = ia.STACK_ARTIFACTS["yapb"]
        self.assertEqual(yapb["version"], "4.8.1437")
        self.assertEqual(
            yapb["sha256"],
            "b4f5b30b43e800e1b8e8cc4206533b452ad56a35f88028d39498ed77845f5a32",
        )
        self.assertIn(ia.DEFAULT_YAPB_MIRROR_URL, yapb["fallback_urls"])
        self.assertIn("yapb/4.8.1437/yapb-4.8.1437-linux.tar.xz", ia.DEFAULT_YAPB_MIRROR_URL)

        with mock.patch.dict(os.environ, {}, clear=False):
            os.environ.pop("REZE_YAPB_MIRROR_URL", None)
            self.assertEqual(
                ia.get_yapb_urls(),
                [yapb["url"], ia.DEFAULT_YAPB_MIRROR_URL],
            )

        custom = "https://mirror.example.invalid/yapb-4.8.1437-linux.tar.xz"
        with mock.patch.dict(os.environ, {"REZE_YAPB_MIRROR_URL": custom}):
            self.assertEqual(
                ia.get_yapb_urls(),
                [custom, yapb["url"], ia.DEFAULT_YAPB_MIRROR_URL],
            )

    def test_download_file_facade_wires_yapb_mirror_fallback(self):
        payload = b"mirrored-yapb"
        expected = _sha256_bytes(payload)
        with _FixtureServer({"/yapb.tar.xz": (200, payload)}) as srv, \
                tempfile.TemporaryDirectory() as tmp:
            mirror_url = srv.url("/yapb.tar.xz")
            dest = os.path.join(tmp, "yapb.tar.xz")
            with mock.patch.dict(os.environ, {"REZE_YAPB_MIRROR_URL": mirror_url}):
                ok = ia.download_file(
                    ia.STACK_ARTIFACTS["yapb"]["url"],
                    dest,
                    expected_sha256=expected,
                    retries=1,
                )
            self.assertTrue(ok)
            self.assertEqual(srv.requests, ["/yapb.tar.xz"])
            self.assertEqual(Path(dest).read_bytes(), payload)


class TestMirrorReleaseWorkflow(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.workflow_path = ROOT / ".github/workflows/mirror-release.yml"
        cls.text = cls.workflow_path.read_text(encoding="utf-8")
        cls.data = yaml.safe_load(cls.text)
        cls.steps = {
            step["name"]: step
            for step in cls.data["jobs"]["mirror-release"]["steps"]
        }

    def test_checkout_is_pinned_by_full_commit_sha(self):
        uses = self.steps["Checkout tag"]["uses"]
        self.assertRegex(
            uses,
            r"^actions/checkout@[0-9a-f]{40}$",
            f"actions/checkout must be pinned to a 40-char SHA, got {uses!r}",
        )

    def test_changelog_gate_fails_closed_without_placeholder(self):
        run = self.steps["Render release notes from CHANGELOG.md"]["run"]
        self.assertIn("./scripts/ci/release-gitlab.sh extract-changelog", run)
        self.assertNotIn("awk ", run)
        self.assertNotIn("mirrored from GitLab.", run)

    def test_sidecar_checksum_verification_handles_all_formats(self):
        run = self.steps["Wait for GitLab Generic Packages and verify SHA256"]["run"]
        self.assertIn("SIDECAR_SHA=", run)
        self.assertIn('sha256sum -c -', run)
        self.assertIn('"$HTTP_CODE" == "404"', run)

        # Extract and execute the actual sidecar validation block on temp files.
        match = re.search(
            r'(?ms)(NON_EMPTY="\$\(sed.*?sha256sum -c -\))',
            run,
        )
        self.assertIsNotNone(match, "Could not locate sidecar verification block")
        verify_block = match.group(1)

        with tempfile.TemporaryDirectory() as tmp:
            dist = Path(tmp) / "dist-mirror"
            dist.mkdir()
            tarball_name = "reze-native-v3.0.0-beta.1.tar.gz"
            content = b"reze-release-bundle-test"
            (dist / tarball_name).write_bytes(content)
            digest = _sha256_bytes(content)
            sidecar = dist / f"{tarball_name}.sha256"

            def run_check(sidecar_text: str) -> subprocess.CompletedProcess[str]:
                sidecar.write_text(sidecar_text, encoding="utf-8")
                script = (
                    "set -euo pipefail\n"
                    f'TARBALL="{tarball_name}"\n'
                    f'SIDECAR="{tarball_name}.sha256"\n'
                    f"{verify_block}\n"
                )
                return subprocess.run(
                    ["bash", "-c", script],
                    cwd=tmp,
                    capture_output=True,
                    text=True,
                )

            # Accepted formats: standard two-space, binary asterisk, bare hash, uppercase/CRLF
            for valid_text in (
                f"{digest}  {tarball_name}\n",
                f"{digest} *{tarball_name}\n",
                f"{digest}\n",
                f"{digest.upper()}  {tarball_name}\r\n",
            ):
                proc = run_check(valid_text)
                self.assertEqual(proc.returncode, 0, f"{valid_text!r}: {proc.stderr}")

            # Rejected cases: wrong hash, wrong filename, garbage, multiple lines
            wrong_digest = "0" * 64
            for bad_text in (
                f"{wrong_digest}  {tarball_name}\n",
                f"{digest}  other-file.tar.gz\n",
                "not-a-checksum\n",
                f"{digest}  {tarball_name}\n{digest}  {tarball_name}\n",
                "",
                "   \r\n",
            ):
                proc = run_check(bad_text)
                self.assertNotEqual(proc.returncode, 0, f"Should reject {bad_text!r}")
                if not bad_text.strip():
                    self.assertIn("Expected exactly one checksum line", proc.stderr)


if __name__ == "__main__":
    unittest.main()

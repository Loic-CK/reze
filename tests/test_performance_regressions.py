import http.client
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import threading
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))

import fastdl  # noqa: E402


class PerformanceRegressionTests(unittest.TestCase):
    def test_leaderboard_query_cache(self):
        node = shutil.which("node")
        self.assertIsNotNone(node, "Node.js is required for leaderboard tests")
        result = subprocess.run(
            [
                node,
                "--no-warnings",
                "--experimental-vm-modules",
                "tests/profile_leaderboard_performance.mjs",
            ],
            cwd=ROOT,
            capture_output=True,
            text=True,
            timeout=30,
        )
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("PASS: leaderboard performance cache", result.stdout)

    def test_hidden_rpg_panels_render_lazily(self):
        core = (ROOT / "scripts/web/rpg/core.js").read_text(encoding="utf-8")
        settings = (ROOT / "scripts/web/rpg/settings.js").read_text(encoding="utf-8")
        features = (ROOT / "scripts/web/rpg/features.js").read_text(encoding="utf-8")
        self.assertIn("var DIRTY_PANEL = { feats: true, lb: true };", core)
        self.assertIn('if (name === "feats" && DIRTY_PANEL.feats && STATE)', settings)
        self.assertIn('if (name === "lb" && DIRTY_PANEL.lb && STATE)', settings)
        self.assertNotIn("\n  renderFeats();\n  renderLeaderboard();", settings)
        self.assertIn("DIRTY_PANEL.feats = false;", features)
        self.assertIn("DIRTY_PANEL.lb = false;", features)

    def test_rpg_assets_support_conditional_revalidation(self):
        with tempfile.TemporaryDirectory(prefix="reze-fastdl-cache-") as cstrike:
            server = fastdl.FastDLServer(
                ("127.0.0.1", 0), fastdl.FastDLRequestHandler, cstrike
            )
            thread = threading.Thread(target=server.serve_forever, daemon=True)
            thread.start()
            try:
                port = server.server_address[1]
                conn = http.client.HTTPConnection("127.0.0.1", port, timeout=10)
                conn.request("GET", "/rpg/assets/core.js")
                response = conn.getresponse()
                body = response.read()
                etag = response.getheader("ETag")
                cache_control = response.getheader("Cache-Control")
                conn.close()
                self.assertEqual(response.status, 200)
                self.assertTrue(body)
                self.assertTrue(etag)
                self.assertIn("must-revalidate", cache_control)

                conn = http.client.HTTPConnection("127.0.0.1", port, timeout=10)
                conn.request(
                    "GET",
                    "/rpg/assets/core.js",
                    headers={"If-None-Match": etag},
                )
                cached = conn.getresponse()
                cached_body = cached.read()
                conn.close()
                self.assertEqual(cached.status, 304)
                self.assertEqual(cached_body, b"")
                self.assertEqual(cached.getheader("ETag"), etag)
            finally:
                server.shutdown()
                server.server_close()
                thread.join(timeout=5)


if __name__ == "__main__":
    unittest.main()

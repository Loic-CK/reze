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
    def test_timer_pump_avoids_repeated_scans_and_shift_compaction(self):
        pump = (ROOT / "native/src/js_host.cpp").read_text(encoding="utf-8")
        dispatch = (ROOT / "native/src/js/dispatch.cpp").read_text(encoding="utf-8")
        self.assertIn("std::vector<size_t> dueIndices;", pump)
        self.assertIn("for (const size_t index : dueIndices)", pump)
        self.assertNotIn("for (uint32_t tid : dueIds)", pump)
        self.assertNotIn("it = vec.erase(it)", pump)
        self.assertIn("vec[liveCount] = vec[i];", pump)
        self.assertIn("const double nowSec = js_host::NowMonotonicSec();", dispatch)
        self.assertNotIn("LastFrameTime()", dispatch)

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
        self.assertIn("if (name === ACTIVE_TAB) return;", settings)

    def test_rpg_bridge_polling_and_assets_are_throttled(self):
        web = (ROOT / "native/scripts/addons/rpg/web.js").read_text(encoding="utf-8")
        html = (ROOT / "scripts/web/rpg_tree.html").read_text(encoding="utf-8")
        entrypoint = (ROOT / "scripts/web/rpg_tree.js").read_text(encoding="utf-8")
        self.assertIn("const ACTIVE_BRIDGE_POLL_INTERVAL_MS = 250;", web)
        self.assertIn("const IDLE_BRIDGE_POLL_INTERVAL_MS = 1000;", web)
        self.assertNotIn("pollIdleSubTick", web)
        self.assertIn('reze.on("tick_10hz", pollWebBridgeOnTick);', web)
        self.assertIn('<script defer src="/rpg/assets/core.js"></script>', html)
        self.assertIn('window.addEventListener("load", function () { init(); })', entrypoint)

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

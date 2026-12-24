from pathlib import Path
import shutil
import subprocess
import unittest

ROOT = Path(__file__).resolve().parents[1]


class RpgWebBridgeJsTest(unittest.TestCase):
    def test_rpg_web_bridge_js_contract(self):
        node = shutil.which("node")
        self.assertIsNotNone(node, "Node.js is required for rpg_web_bridge_js tests")
        result = subprocess.run(
            [node, "--no-warnings", "--experimental-vm-modules", "tests/rpg_web_bridge_js_test.mjs"],
            cwd=ROOT,
            capture_output=True,
            text=True,
            timeout=30,
        )
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("PASS: rpg_web_bridge_js", result.stdout)


if __name__ == "__main__":
    unittest.main()

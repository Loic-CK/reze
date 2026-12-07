from pathlib import Path
import shutil
import subprocess
import unittest

ROOT = Path(__file__).resolve().parents[1]


class CustomWeaponsTest(unittest.TestCase):
    def test_custom_weapons_altfire_skins_and_precache_contracts(self):
        node = shutil.which("node")
        self.assertIsNotNone(node, "Node.js is required for custom weapons tests")
        result = subprocess.run(
            [node, "--no-warnings", "tests/custom_weapons_test.mjs"],
            cwd=ROOT,
            capture_output=True,
            text=True,
            timeout=30,
        )
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("PASS: Custom Weapons, Alt-Fire & Skins", result.stdout)


if __name__ == "__main__":
    unittest.main()

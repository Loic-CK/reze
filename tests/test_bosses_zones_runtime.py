from pathlib import Path
import shutil
import subprocess
import unittest

ROOT = Path(__file__).resolve().parents[1]


class BossesZonesRuntimeTest(unittest.TestCase):
    def test_bosses_zones_runtime_contract(self):
        node = shutil.which("node")
        self.assertIsNotNone(node, "Node.js is required for bosses_zones_runtime tests")
        result = subprocess.run(
            [node, "--no-warnings", "--experimental-vm-modules", "tests/bosses_zones_runtime_test.mjs"],
            cwd=ROOT,
            capture_output=True,
            text=True,
            timeout=30,
        )
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("PASS: bosses_zones_runtime", result.stdout)


if __name__ == "__main__":
    unittest.main()

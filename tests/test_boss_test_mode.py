from pathlib import Path
import shutil
import subprocess
import unittest

ROOT = Path(__file__).resolve().parents[1]


class BossTestModeAndLifecycleTest(unittest.TestCase):
    def test_boss_test_mode_and_lifecycle_symmetry(self):
        node = shutil.which("node")
        self.assertIsNotNone(node, "Node.js is required for boss testMode regression tests")
        result = subprocess.run(
            [node, "--no-warnings", "--experimental-vm-modules", "tests/boss_test_mode_test.mjs"],
            cwd=ROOT,
            capture_output=True,
            text=True,
            timeout=30,
        )
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("PASS: boss testMode isolation", result.stdout)


if __name__ == "__main__":
    unittest.main()

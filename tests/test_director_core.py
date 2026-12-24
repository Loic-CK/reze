from pathlib import Path
import shutil
import subprocess
import unittest

ROOT = Path(__file__).resolve().parents[1]


class DirectorCoreTest(unittest.TestCase):
    def test_director_core_contract(self):
        node = shutil.which("node")
        self.assertIsNotNone(node, "Node.js is required for director_core tests")
        result = subprocess.run(
            [node, "--no-warnings", "--experimental-vm-modules", "tests/director_core_test.mjs"],
            cwd=ROOT,
            capture_output=True,
            text=True,
            timeout=30,
        )
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("PASS: director_core", result.stdout)


if __name__ == "__main__":
    unittest.main()

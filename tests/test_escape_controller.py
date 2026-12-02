from pathlib import Path
import shutil
import subprocess
import unittest

ROOT = Path(__file__).resolve().parents[1]


class EscapeControllerTest(unittest.TestCase):
    def test_escape_kills_remaining_zombies(self):
        node = shutil.which("node")
        self.assertIsNotNone(node, "Node.js is required for escape controller tests")
        result = subprocess.run(
            [node, "tests/escape_controller_test.mjs"],
            cwd=ROOT, capture_output=True, text=True, timeout=30,
        )
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("PASS: escape victory", result.stdout)


if __name__ == "__main__":
    unittest.main()

from pathlib import Path
import shutil
import subprocess
import unittest

ROOT = Path(__file__).resolve().parents[1]


class EzCompatEventsTest(unittest.TestCase):
    def test_ez_compat_events(self):
        node = shutil.which("node")
        self.assertIsNotNone(node, "Node.js is required for ez_compat_events tests")
        result = subprocess.run(
            [node, "--no-warnings", "--experimental-vm-modules", "tests/ez_compat_events_test.mjs"],
            cwd=ROOT,
            capture_output=True,
            text=True,
            timeout=30,
        )
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("PASS: ez_compat_events", result.stdout)


if __name__ == "__main__":
    unittest.main()

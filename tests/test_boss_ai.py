from pathlib import Path
import shutil
import subprocess
import unittest

ROOT = Path(__file__).resolve().parents[1]


class BossAiTest(unittest.TestCase):
    def test_boss_ai_targeting_contract(self):
        node = shutil.which("node")
        self.assertIsNotNone(node, "Node.js is required for Boss AI targeting tests")
        result = subprocess.run(
            [node, "--no-warnings", "--experimental-vm-modules", "tests/boss_ai_targeting_test.mjs"],
            cwd=ROOT,
            capture_output=True,
            text=True,
            timeout=30,
        )
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("PASS: Boss AI targeting", result.stdout)


if __name__ == "__main__":
    unittest.main()

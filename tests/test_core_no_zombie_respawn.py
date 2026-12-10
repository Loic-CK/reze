import pathlib
import shutil
import subprocess
import unittest

ROOT = pathlib.Path(__file__).resolve().parents[1]


class CoreNoZombieRespawnTests(unittest.TestCase):
    def test_zombie_respawn_completely_removed(self):
        node = shutil.which("node")
        self.assertIsNotNone(node, "Node.js is required for core_no_zombie_respawn_test")
        result = subprocess.run(
            [node, "--no-warnings", "tests/core_no_zombie_respawn_test.mjs"],
            cwd=ROOT,
            capture_output=True,
            text=True,
            timeout=30,
        )
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn(
            "PASS: Zombie respawn completely removed across config, core, and round lifecycle",
            result.stdout,
        )


if __name__ == "__main__":
    unittest.main()

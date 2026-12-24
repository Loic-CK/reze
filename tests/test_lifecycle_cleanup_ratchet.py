import subprocess
import unittest
from pathlib import Path


class LifecycleCleanupTests(unittest.TestCase):
    def test_cleanup_and_reinitialization(self):
        subprocess.run(
            ["node", "--no-warnings", "--experimental-vm-modules",
             "tests/lifecycle_cleanup_ratchet_test.mjs"],
            cwd=Path(__file__).resolve().parents[1],
            check=True,
        )

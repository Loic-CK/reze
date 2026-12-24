from pathlib import Path
import shutil
import subprocess
import unittest

ROOT = Path(__file__).resolve().parents[1]


class StartupDiagnosticsConsoleTest(unittest.TestCase):
    def test_startup_diagnostics_console_contract(self):
        node = shutil.which("node")
        self.assertIsNotNone(node, "Node.js is required for startup_diagnostics_console tests")
        result = subprocess.run(
            [node, "--no-warnings", "--experimental-vm-modules", "tests/startup_diagnostics_console_test.mjs"],
            cwd=ROOT,
            capture_output=True,
            text=True,
            timeout=30,
        )
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("PASS: startup_diagnostics_console", result.stdout)


if __name__ == "__main__":
    unittest.main()

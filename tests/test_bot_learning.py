"""Run the native learning module through its production capture/persistence interface."""
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]


class BotLearningTest(unittest.TestCase):
    def test_capture_persistence_and_navigation_publication(self):
        compiler = shutil.which("c++")
        self.assertIsNotNone(compiler, "a C++20 compiler is required")
        with tempfile.TemporaryDirectory(prefix="reze-learning-") as tmp:
            binary = str(Path(tmp) / "learning-test")
            subprocess.run(
                [compiler, "-std=c++20", "-pthread", "-Wall", "-Wextra", "-Werror",
                 "-I", str(ROOT / "native/src"),
                 str(ROOT / "tests/bot_learning_test.cpp"),
                 str(ROOT / "native/src/bot_telemetry.cpp"), "-o", binary],
                check=True, cwd=ROOT, timeout=120,
            )
            result = subprocess.run([binary, str(Path(tmp) / "fixture")],
                                    text=True, capture_output=True, timeout=20)
            self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
            self.assertIn("PASS: real-only capture", result.stdout)


if __name__ == "__main__":
    unittest.main()

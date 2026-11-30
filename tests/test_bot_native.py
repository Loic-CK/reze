"""Compile the production nav/motor against deterministic engine stubs, without HLSDK."""
import os
from pathlib import Path
import shlex
import subprocess
import tempfile
import unittest


ROOT = Path(__file__).resolve().parents[1]


class NativeBotTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.scratch = tempfile.TemporaryDirectory(prefix=".bot-native-", dir=ROOT / "tests")
        cls.addClassCleanup(cls.scratch.cleanup)
        cls.binaries = {}
        for name in ("navigation", "motor"):
            binary = Path(cls.scratch.name) / name
            command = [
                *shlex.split(os.environ.get("CXX", "c++")),
                "-std=c++20", "-pthread", "-O1", "-g", "-Wall", "-Wextra", "-Werror",
                str(ROOT / "tests" / f"bot_{name}_test.cpp"), "-o", str(binary),
            ]
            compiled = subprocess.run(command, cwd=ROOT, capture_output=True, text=True, timeout=120)
            if compiled.returncode:
                raise RuntimeError(compiled.stdout + compiled.stderr)
            cls.binaries[name] = binary

    def run_native(self, name):
        result = subprocess.run(
            [str(self.binaries[name])], cwd=ROOT, capture_output=True, text=True, timeout=30
        )
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)

    def test_navigation(self):
        self.run_native("navigation")

    def test_motor(self):
        self.run_native("motor")


if __name__ == "__main__":
    unittest.main()

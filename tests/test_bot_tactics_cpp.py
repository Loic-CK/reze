#!/usr/bin/env python3
"""Compile and run the SDK-free ReZE bot tactics host suite."""

import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

TESTS = Path(__file__).resolve().parent
if str(TESTS) not in sys.path:
    sys.path.insert(0, str(TESTS))
from _helpers import m32_supported  # noqa: E402

SRC = TESTS.parent / "native" / "src"
BRAIN = SRC / "bots" / "brain"


class BotTacticsCppTest(unittest.TestCase):
    def test_bot_tactics_compile_and_pass(self):
        if not shutil.which("g++"):
            self.skipTest("g++ not available")
        flags = ["g++", "-std=c++20", "-Wall", "-Wextra", "-Wshadow", "-Wconversion", "-Werror"]
        sources = [TESTS / "bot_tactics_host_test.cpp"]
        sources.extend(BRAIN / name for name in (
            "nav_io.cpp", "nav_flow.cpp", "smart_objects.cpp", "influence.cpp",
            "iaus.cpp", "steering.cpp",
        ))
        with tempfile.TemporaryDirectory() as tmp:
            exe = Path(tmp) / "bot_tactics_host_test"
            for arch in ([[], ["-m32"]] if m32_supported() else [[]]):
                with self.subTest(arch=arch or "host"):
                    cmd = flags + arch + ["-I", SRC, *sources, "-o", exe]
                    build = subprocess.run(cmd, capture_output=True, text=True, timeout=120)
                    self.assertEqual(build.returncode, 0, build.stdout + build.stderr)
                    run = subprocess.run([exe], capture_output=True, text=True, cwd=tmp, timeout=120)
                    self.assertEqual(run.returncode, 0, run.stdout + run.stderr)
                    self.assertIn("ALL PASS", run.stdout)


if __name__ == "__main__":
    unittest.main()

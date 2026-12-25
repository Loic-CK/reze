#!/usr/bin/env python3
"""Compile and run the SDK-free ReZE bot brain host suite."""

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


class BotBrainCppTest(unittest.TestCase):
    def test_bot_brain_compile_and_pass(self):
        if not shutil.which("g++"):
            self.skipTest("g++ not available")
        flags = ["g++", "-std=c++20", "-Wall", "-Wextra", "-Werror", "-pthread"]
        if m32_supported():
            flags.append("-m32")
        sources = [TESTS / "bot_brain_host_test.cpp"]
        sources.extend(BRAIN / name for name in (
            "nav_io.cpp", "nav_flow.cpp", "steering.cpp", "traversal_fsm.cpp", "smart_objects.cpp",
            "influence.cpp", "iaus.cpp", "ghost_io.cpp", "demo_recorder.cpp", "trace_ring.cpp", "brain_host.cpp",
        ))
        with tempfile.TemporaryDirectory() as tmp:
            exe = Path(tmp) / "bot_brain_host_test"
            cmd = flags + ["-I", SRC, *sources, "-o", exe]
            build = subprocess.run(cmd, capture_output=True, text=True, timeout=120)
            self.assertEqual(build.returncode, 0, build.stdout + build.stderr)
            run = subprocess.run([exe], capture_output=True, text=True, cwd=tmp, timeout=120)
            self.assertEqual(run.returncode, 0, run.stdout + run.stderr)
            self.assertIn("ALL PASS", run.stdout)


if __name__ == "__main__":
    unittest.main()

#!/usr/bin/env python3
"""Compile and run the SDK-free ReZE bot trace host suite."""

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


class BotTraceCppTest(unittest.TestCase):
    def run_trace(self, *arch):
        if not shutil.which("g++"):
            self.skipTest("g++ not available")
        with tempfile.TemporaryDirectory() as tmp:
            exe = Path(tmp) / "bot_trace_host_test"
            subprocess.run([
                "g++", *arch, "-std=c++20", "-O2", "-Wall", "-Wextra", "-Wshadow",
                "-Wconversion", "-Werror", "-pthread", "-I", SRC,
                TESTS / "bot_trace_host_test.cpp", BRAIN / "trace_ring.cpp", "-o", exe,
            ], check=True, timeout=120)
            result = subprocess.run([exe], cwd=tmp, capture_output=True, text=True, timeout=60)
            self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
            self.assertIn("ALL PASS", result.stdout)
            print(result.stdout.strip())

    def test_host(self):
        self.run_trace()

    def test_m32(self):
        if not m32_supported():
            self.skipTest("32-bit binaries unavailable")
        self.run_trace("-m32")


if __name__ == "__main__":
    unittest.main()

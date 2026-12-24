#!/usr/bin/env python3
"""Compile and run the SDK-free ReZE bot combat host suite."""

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
FORBIDDEN = {
    "_Znwj", "_Znwm", "_Znaj", "_Znam", "malloc", "calloc", "realloc",
    "fsync", "fdatasync", "open", "open64", "fopen", "fopen64",
}


@unittest.skipUnless(shutil.which("g++"), "g++ not available")
class BotCombatCppTest(unittest.TestCase):
    def checked(self, cmd, cwd):
        result = subprocess.run(cmd, capture_output=True, text=True, cwd=cwd, timeout=120)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        return result.stdout

    def build_and_run(self, *arch):
        flags = ["g++", "-std=c++20", "-Wall", "-Wextra", "-Wshadow", "-Wconversion",
                 "-Werror", *arch, "-I", SRC]
        with tempfile.TemporaryDirectory() as tmp:
            obj = Path(tmp) / "combat.cpp.o"
            exe = Path(tmp) / "bot_combat_host_test"
            self.checked([*flags, "-c", BRAIN / "combat.cpp", "-o", obj], tmp)
            if shutil.which("nm"):
                output = self.checked(["nm", "-u", obj], tmp)
                symbols = {line.split()[-1].split("@")[0] for line in output.splitlines()
                           if line.strip()}
                self.assertFalse(symbols & FORBIDDEN, output)
            self.checked([*flags, TESTS / "bot_combat_host_test.cpp", obj, "-o", exe], tmp)
            self.assertIn("ALL PASS", self.checked([exe], tmp))

    def test_host(self):
        self.build_and_run()

    def test_m32(self):
        if not m32_supported():
            self.skipTest("32-bit toolchain or runtime unavailable")
        self.build_and_run("-m32")


if __name__ == "__main__":
    unittest.main()

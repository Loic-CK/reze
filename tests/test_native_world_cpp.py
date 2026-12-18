#!/usr/bin/env python3
"""Offline host compile+run tests for the SDK-free native world/parser modules.

Compiles tests/native_world_host_test.cpp together with native/src/world/{mini_json,
bsp_entity_parser,bsp_causal,stripper,unprecacher}.cpp using plain g++ -std=c++20
(no HLSDK/QuickJS needed) and runs the resulting binary. Mirrors the g++
invocation style of tests/test_ez_compat.py, preferring -m32 on Linux x86_64 so
the 32-bit int semantics of the shipped plugin are exercised, and falling back
to the host architecture when multilib is unavailable or on macOS.
"""

import os
import shutil
import subprocess
import sys
import tempfile
import unittest

TESTS_DIR = os.path.dirname(os.path.abspath(__file__))
if TESTS_DIR not in sys.path:
    sys.path.insert(0, TESTS_DIR)
from _helpers import m32_supported  # noqa: E402

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
NATIVE_SRC = os.path.join(REPO_ROOT, "native", "src")
TEST_CPP = os.path.join(REPO_ROOT, "tests", "native_world_host_test.cpp")
WORLD_MODULES = [
    os.path.join(NATIVE_SRC, "world", name)
    for name in (
        "mini_json.cpp",
        "bsp_entity_parser.cpp",
        "bsp_causal.cpp",
        "stripper.cpp",
        "unprecacher.cpp",
    )
]


class NativeWorldCppTest(unittest.TestCase):
    def test_world_modules_compile_and_pass(self):
        if shutil.which("g++") is None:
            self.skipTest("g++ not available")
        self.assertTrue(os.path.isfile(TEST_CPP), f"missing {TEST_CPP}")
        for module in WORLD_MODULES:
            self.assertTrue(os.path.isfile(module), f"missing {module}")

        flags = ["g++", "-std=c++20", "-Wall", "-Wextra"]
        if m32_supported():
            # Mirror the shipped i386 plugin's 32-bit int semantics.
            flags.append("-m32")

        with tempfile.TemporaryDirectory() as tmp:
            exe = os.path.join(tmp, "native_world_host_test")
            cmd = flags + ["-I", NATIVE_SRC, TEST_CPP] + WORLD_MODULES + ["-o", exe]
            res = subprocess.run(cmd, capture_output=True, text=True)
            self.assertEqual(res.returncode, 0, f"Compile failed:\n{res.stdout}\n{res.stderr}")

            run = subprocess.run([exe], capture_output=True, text=True, timeout=120)
            self.assertEqual(run.returncode, 0, f"Test binary failed:\n{run.stdout}\n{run.stderr}")
            self.assertIn("ALL PASS", run.stdout)


if __name__ == "__main__":
    unittest.main()
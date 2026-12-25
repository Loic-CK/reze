#!/usr/bin/env python3
"""Exercise GoldSrc clip hulls offline on native and available i386 hosts."""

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


class BspCollisionCppTest(unittest.TestCase):
    @unittest.skipUnless(shutil.which("g++"), "g++ not available")
    def test_bsp_collision(self):
        flags = ["g++", "-std=c++20", "-Wall", "-Wextra", "-Wshadow",
                 "-Wconversion", "-Werror"]
        sources = [TESTS / "bsp_collision_host_test.cpp", BRAIN / "bsp_geometry.cpp",
                   BRAIN / "bsp_collision.cpp"]
        architectures = [[], ["-m32"]] if m32_supported() else [[]]
        for arch in architectures:
            with self.subTest(arch=arch), tempfile.TemporaryDirectory() as tmp:
                exe = Path(tmp) / "bsp_collision_host_test"
                subprocess.run([*flags, *arch, "-I", SRC, *sources, "-o", exe],
                               check=True, timeout=120)
                output = subprocess.check_output([exe, TESTS.parent, Path(tmp) / "clip.bsp"],
                                                 cwd=tmp, text=True, timeout=30)
                self.assertIn("ALL PASS", output)


if __name__ == "__main__":
    unittest.main()

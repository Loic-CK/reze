#!/usr/bin/env python3
"""Build the offline verifier on the host and validate its JSON reports."""

import json
import subprocess
import tempfile
import unittest
from pathlib import Path

TESTS = Path(__file__).resolve().parent
SRC = TESTS.parent / "native" / "src"
BRAIN = SRC / "bots" / "brain"


class NavVerifyCppTest(unittest.TestCase):
    def test_nav_verify(self):
        flags = ["g++", "-std=c++20", "-Wall", "-Wextra", "-Wshadow", "-Wconversion", "-Werror"]
        sources = [BRAIN / name for name in (
            "nav_io.cpp", "nav_flow.cpp", "steering.cpp", "bsp_geometry.cpp", "bsp_collision.cpp",
            "nav_baker.cpp", "nav_baker_links.cpp", "nav_verify.cpp",
        )]
        with tempfile.TemporaryDirectory() as tmp:
            exe = Path(tmp) / "nav_verify_host_test"
            subprocess.run([*flags, "-I", SRC, TESTS / "nav_verify_host_test.cpp",
                            *sources, "-o", exe], check=True, timeout=120)
            output = subprocess.check_output([exe], cwd=tmp, text=True, timeout=30)
        room, escaped = map(json.loads, output.splitlines())
        self.assertIs(room["passed"], True)
        self.assertEqual(room["warnings"], [])
        self.assertGreater(room["reachablePolys"], 0)
        self.assertEqual(room["spawnCoveragePct"], 100)
        self.assertIs(room["preferredGoalReached"], True)
        self.assertEqual(room["reachableSpawns"], 1)
        self.assertEqual(escaped["mapName"], 'map"\\\n')
        self.assertEqual(escaped["warnings"], ['Disconnected objective 2 bad"\\\n\t'])
        self.assertEqual(escaped["totalObjectives"], 3)


if __name__ == "__main__":
    unittest.main()

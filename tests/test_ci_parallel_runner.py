"""Behavioral checks in a disposable copy of the runner's directory layout."""

from pathlib import Path
import importlib.util
import os
import shutil
import subprocess
import sys
import tempfile
import unittest

from scripts.ci import run_tests_parallel as runner


class ParallelRunnerTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.tests = self.root / "tests"
        self.tests.mkdir()
        (self.tests / "__init__.py").touch()
        self.script = self.root / "scripts/ci/run_tests_parallel.py"
        self.script.parent.mkdir(parents=True)
        shutil.copyfile(runner.__file__, self.script)

    def invoke(self, *args):
        return subprocess.run([sys.executable, self.script, *args], cwd=self.root,
                              capture_output=True, text=True, timeout=20)

    def test_discovery_and_slow_first(self):
        for name in ("test_z.py", "test_backup.py", "other.py", "test_a.py",
                     "test_fuzz_and_nightly.py", "test_b.txt"):
            (self.tests / name).touch()
        (self.tests / "test_directory.py").mkdir()
        self.assertEqual(runner.discover(self.tests), [
            "test_fuzz_and_nightly.py", "test_backup.py", "test_a.py", "test_z.py",
        ])

    def test_parallel_workers_overlap(self):
        for name, peer in (("a", "b"), ("b", "a")):
            (self.tests / f"test_{name}.py").write_text(f"""
from pathlib import Path
import time
import unittest

class Rendezvous(unittest.TestCase):
    def test_peer(self):
        Path('{name}').touch()
        deadline = time.monotonic() + 5
        while not Path('{peer}').exists():
            self.assertLess(time.monotonic(), deadline)
            time.sleep(0.01)
""")
        result = self.invoke("--workers", "2", "--verbose")
        self.assertEqual(result.returncode, 0, result)
        self.assertEqual(result.stdout.count("[PASS]"), 2)
        self.assertIn("test_peer", result.stdout)

    def test_failure_is_sticky_and_prints_both_streams(self):
        (self.tests / "test_a.py").write_text("""
import sys
import unittest

class Broken(unittest.TestCase):
    def test_failure(self):
        print('stdout marker')
        print('stderr marker', file=sys.stderr)
        self.fail('synthetic failure')
""")
        (self.tests / "test_b.py").write_text("""
import unittest

class Healthy(unittest.TestCase):
    def test_success(self):
        self.assertTrue(True)
""")
        result = self.invoke("--workers", "1")
        self.assertEqual(result.returncode, 1, result)
        for marker in ("stdout marker", "stderr marker", "synthetic failure",
                       "[FAIL] test_a.py", "[PASS] test_b.py"):
            self.assertIn(marker, result.stdout)

    def test_invalid_args(self):
        (self.tests / "test_valid.py").touch()
        for args in (("--coverage-dir",), ("--coverage-dir", ""),
                     ("--coverage-dir", self.script), ("--workers", "0")):
            with self.subTest(args=args):
                result = self.invoke(*args)
                self.assertEqual(result.returncode, 2, result)
                self.assertIn(args[0], result.stderr)

    def test_empty_suite_fails(self):
        self.assertNotEqual(self.invoke().returncode, 0)

    @unittest.skipUnless(importlib.util.find_spec("coverage"), "coverage.py is optional")
    def test_coverage_combines_modules(self):
        scripts = self.root / "scripts"
        (scripts / "__init__.py").touch()
        for name in ("alpha", "beta"):
            (scripts / f"{name}.py").write_text("value = 1\n")
            (self.tests / f"test_{name}.py").write_text(f"""
import unittest
from scripts import {name}

class Covered(unittest.TestCase):
    def test_value(self):
        self.assertEqual({name}.value, 1)
""")
        result = self.invoke("--coverage-dir", "reports")
        self.assertEqual(result.returncode, 0, result)
        for extension in ("xml", "txt"):
            report = (self.root / f"reports/python-coverage.{extension}").read_text()
            self.assertIn("alpha.py", report)
            self.assertIn("beta.py", report)

    def test_coverage_shell_waits_for_both_jobs(self):
        script = self.root / "scripts/run-coverage.sh"
        shutil.copyfile(runner.ROOT / "scripts/run-coverage.sh", script)
        (self.tests / "example_test.mjs").touch()
        for name, body in (
            ("python3", 'if [ "$1" = -m ]; then exit 0; fi\nexit "$PY_RC"'),
            ("node", 'echo "end_of_record"\nexit "$NODE_RC"'),
        ):
            tool = self.root / name
            tool.write_text("#!/bin/sh\n" + body + "\n")
            tool.chmod(0o755)
        for py, node in ((0, 0), (1, 0), (0, 2), (1, 2)):
            with self.subTest(python=py, node=node):
                env = dict(os.environ, PATH=f"{self.root}:{os.environ['PATH']}",
                           PY_RC=str(py), NODE_RC=str(node))
                result = subprocess.run(["bash", script, "--ci", "--out", "reports"],
                                        env=env, cwd=self.root, capture_output=True,
                                        text=True, timeout=10)
                self.assertEqual(result.returncode, int(bool(py or node)), result)
                self.assertIn("[FAIL] Python" if py else "[PASS] Python", result.stdout)
                self.assertIn("[FAIL] Node" if node else "[PASS] Node", result.stdout)

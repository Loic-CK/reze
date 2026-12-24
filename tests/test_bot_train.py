"""Offline behavior checks for the ReZE bot training CLI."""

import io
import json
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

from scripts import bot_train as train

BRAIN = "[ReZE Brain] loaded ze_a.rezenav polys=45 links=7 objs=4 zones=3 vehicles=2"
GHOST = " ghost=1(nodes=23,links=22,causals=8)"
BOTS = "[ReZE YaPB] backend=yapb bots=8 quota=8/8 moved=6 travel_max=1250 stuck=2"
LOG = f"{BRAIN}{GHOST}\n{BOTS}\namx_perflog_ms=1.25\namx_perflog_ms 0.4"


class BotTrainTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        self.bsp = self.root / "ze_a.bsp"
        self.nav = self.root / "ze_a.rezenav"
        self.demo = self.root / "run.dem"
        self.out = self.root / "out.json"
        for path in (self.bsp, self.nav, self.demo):
            path.touch()
        mock_run = patch("scripts.bot_train.subprocess.run")
        self.run = mock_run.start()
        self.addCleanup(mock_run.stop)
        self.run.return_value = subprocess.CompletedProcess([], 0, LOG, "")

    def test_ports(self):
        for port in (27099, 27500, 27999):
            self.assertEqual(train.validate_test_port(port), port)
        for port in (27098, 28000, 0, True, -1, 27099.0, "27099"):
            with self.subTest(port=port), self.assertRaises(ValueError):
                train.validate_test_port(port)

    def test_paths(self):
        self.assertEqual(train.validate_input_path(str(self.nav)), self.nav)
        self.assertEqual(train.validate_input_path(str(self.root), expect_dir=True), self.root)
        link = self.root / "link"
        link.symlink_to(self.nav)
        parent = self.root / "parent"
        parent.symlink_to(self.root)
        for bad in ("", "a\0b", self.root / ".." / self.root.name / self.nav.name,
                    link, self.out, self.root, parent / self.nav.name):
            with self.subTest(path=bad), self.assertRaises(ValueError):
                train.validate_input_path(str(bad))
        with self.assertRaises(ValueError):
            train.validate_input_path(self.nav, expect_dir=True)

    def test_log(self):
        row = train.parse_qa_log(LOG)
        self.assertTrue(row["brain_loaded"] and row["ghost_loaded"])
        self.assertEqual(row["map"], "ze_a")
        self.assertEqual([row[k] for k in ("polys", "links", "objs", "zones", "vehicles",
                                          "ghost_nodes", "ghost_links", "ghost_causals")],
                         [45, 7, 4, 3, 2, 23, 22, 8])
        self.assertEqual([row[k] for k in ("bots", "moved", "travel_max", "stuck")],
                         [8, 6, 1250, 2])
        self.assertEqual(row["max_frame_ms"], 1.25)
        self.assertEqual(row["score"], 60 + 12.5 - 30 - 100 + 20 + 10)
        self.assertEqual(train.parse_qa_log("")["score"], 0)
        clean = train.parse_qa_log(BRAIN + "\n" + BOTS.replace("1250", "8000"))
        self.assertFalse(clean["ghost_loaded"])
        self.assertEqual(clean["score"], 90)
        spike = "performance issue. Function f executed more than 1.0ms"
        self.assertEqual(train.parse_qa_log(spike)["score"], -100)
        self.assertEqual(train.parse_qa_log("Zero amx_perflog_ms spikes >= 1.0ms")["score"], 0)

        self.assertEqual(train.parse_qa_log("[amx_perflog_ms] spike: 2.4ms")["max_frame_ms"], 2.4)

    def test_log_symlink(self):
        self.out.symlink_to(self.demo)
        with self.assertRaises(OSError):
            train._read_log(self.out)

    def test_bake(self):
        dest = self.root / "meshes"
        (self.root / "ze_link.bsp").symlink_to(self.bsp)
        (self.root / "other.bsp").touch()
        self.assertEqual(train.cmd_bake(self.root, dest), 0)
        self.run.assert_called_once_with(["reze_navbake", str(self.bsp),
                                          str(dest / self.nav.name), "--dump-stats"], shell=False)
        self.run.reset_mock()
        (self.root / "ze_b.bsp").touch()
        self.run.return_value.returncode = 2
        self.assertEqual(train.cmd_bake(self.root, dest, workers=1), 1)
        self.assertEqual(self.run.call_count, 2)
        for bad in ("../*.bsp", "absent*.bsp"):
            with self.assertRaises(ValueError):
                train.cmd_bake(self.root, dest, bad)

    def test_mine(self):
        second = self.root / "second.dem"
        second.touch()
        self.assertEqual(train.cmd_mine(self.nav, self.out, [self.demo, second]), 0)
        self.run.assert_called_once_with(["reze_navmine", str(self.nav), str(self.out),
                                          str(self.demo), str(second), "--dump-stats"], shell=False)
        self.run.return_value.returncode = 1
        self.assertEqual(train.cmd_mine(self.nav, self.out, [self.demo]), 1)
        self.run.reset_mock()
        with self.assertRaises(ValueError):
            train.cmd_mine(self.nav, self.out, [self.demo, self.root / "missing"])
        with self.assertRaises(ValueError):
            train.cmd_mine(self.nav, self.demo, [self.demo])
        self.out.symlink_to(self.nav)
        with self.assertRaises(ValueError):
            train.cmd_mine(self.nav, self.out, [self.demo])
        self.run.assert_not_called()

    def test_qa(self):
        runner = Mock(return_value=BOTS)
        names = ["ze_a", "ze_b", "ze_c"]
        self.assertEqual(train.cmd_qa(names, 27998, 2, runner, self.out), 0)
        rows = json.loads(self.out.read_text())["results"]
        self.assertEqual([row["map"] for row in rows], names)
        self.assertEqual([row["port"] for row in rows], [27998, 27999, 27998])
        self.assertTrue(all(row["score"] == 42.5 for row in rows))
        runner.assert_any_call("ze_c", 27998)
        runner.reset_mock()
        for maps, port, workers in [(names, 27098, 1), (["ze_a"], 27999, 2),
                                    (names, 27099, 0), (["../x"], 27099, 1)]:
            with self.assertRaises(ValueError):
                train.cmd_qa(maps, port, workers, runner)
        runner.assert_not_called()
        self.run.assert_not_called()

    def test_optimize(self):
        objective = train.default_benchmark_score
        result = train.optimize_profile(objective, seed=7)
        self.assertEqual(result, train.optimize_profile(objective, seed=7))
        self.assertGreater(result["best_score"], objective(train.DEFAULT_PROFILE))
        self.assertEqual(result["best_score"], objective(result["best_profile"]))
        self.assertEqual(len(result["history"]), 20)
        self.assertEqual(result["history"][-1], {"iter": 19, "score": result["best_score"]})

        def check_bounds(profile):
            self.assertEqual(set(profile), set(train.PROFILE_KEYS))
            self.assertTrue(all(0.25 <= v <= 2.5 for v in profile.values()))
            return sum(profile.values())

        train.optimize_profile(check_bounds, initial={"commitBonus": 10, "vehicleBias": -2},
                               step_size=10, iterations=2)
        self.run.assert_not_called()

    def test_cli_tools(self):
        self.assertEqual(train.main(["bake", str(self.root), str(self.root)]), 0)
        self.assertEqual(train.main(["mine", str(self.nav), str(self.out), str(self.demo)]), 0)
        self.assertEqual(self.run.call_count, 2)

    def test_cli_qa(self):
        def harness(args, **kwargs):
            self.assertEqual(Path(args[0]).name, "run_server_test.sh")
            self.assertEqual(args[args.index("--map") + 1], "ze_a")
            self.assertEqual(kwargs["env"]["PORT"], "27500")
            self.assertEqual(kwargs["env"]["FASTDL"], "0")
            self.assertIs(kwargs["shell"], False)
            directory = Path(args[args.index("--log-dir") + 1])
            (directory / "stdout.log").write_text(BOTS)
            return subprocess.CompletedProcess(args, 1, BRAIN, "")

        self.run.side_effect = harness
        args = ["qa", "ze_a", "--port-base", "27500", "--out", str(self.out)]
        self.assertEqual(train.main(args), 1)
        row = json.loads(self.out.read_text())["results"][0]
        self.assertEqual(row["returncode"], 1)
        self.assertEqual(row["score"], 62.5)

    def test_cli_optimize(self):
        with patch("sys.stdout", new_callable=io.StringIO) as stdout:
            self.assertEqual(train.main(["optimize", "--dry-run", "--iterations", "3"]), 0)
            self.assertEqual(len(json.loads(stdout.getvalue())["history"]), 3)
        with patch("sys.stderr", new_callable=io.StringIO):
            self.assertEqual(train.main(["optimize", "--step-size", "-1"]), 1)
        self.run.assert_not_called()


if __name__ == "__main__":
    unittest.main()

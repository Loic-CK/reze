"""Offline regression coverage for profile search, paired gates and their CLI."""

import io
import json
import math
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from scripts import bot_train as train
from scripts.bot_qa import _botorch, curriculum, optimize, sprt


def row(progress, passed=True, **metrics):
    kpis = dict(flow_progress_pct=progress, stall_ratio=0.0, action_thrashing_hz=0.0,
                colr_pct=0.0, p99_tick_cpu_us=100)
    kpis.update(metrics)
    return dict(kpis=kpis, passed=passed, layer="CLEAN")


def invalid_rows(keys):
    yield {"kpis": row(50)["kpis"]}
    yield row(50, passed=1)
    yield {"kpis": [], "passed": True}
    for key in keys:
        missing = row(50)
        del missing["kpis"][key]
        yield missing
        for value in (None, "0", False, math.nan, math.inf):
            yield row(50, **{key: value})


class PairedTests(unittest.TestCase):
    def test_bounds_and_normal_decisions(self):
        upper, lower = sprt.wald_bounds()
        self.assertAlmostEqual(upper, math.log(18))
        self.assertAlmostEqual(lower, math.log(0.1 / 0.95))
        for diff, count, label in [(20, 4, "ACCEPT"), (-10, 4, "REJECT"),
                                   (1, 1, "INCONCLUSIVE"), (0, 0, "INCONCLUSIVE")]:
            result = sprt.evaluate_sprt([sprt.PairedSample("a", i, 50, 50 + diff) for i in range(count)])
            self.assertEqual(result.decision, label)
            self.assertEqual(result.promoted, label == "ACCEPT")
            self.assertAlmostEqual(result.llr, count * (diff - 2.5) / 20)
            self.assertFalse(result.vetoes)

    def test_bernoulli_ties_are_losses(self):
        wins = [sprt.PairedSample("a", i, 10, 11) for i in range(16)]
        result = sprt.evaluate_sprt(wins + [sprt.PairedSample("b", 17, 0, 0)], mode="bernoulli")
        self.assertTrue(result.promoted)
        self.assertAlmostEqual(result.llr, 15 * math.log(0.55 / 0.45))

    def test_paired_telemetry_required_on_both_arms(self):
        keys = ("flow_progress_pct", "p99_tick_cpu_us", "stall_ratio", "colr_pct")
        for bad in invalid_rows(keys):
            for base, cand in ((bad, row(100)), (row(0), bad)):
                with self.subTest(base=base, candidate=cand), self.assertRaises(ValueError):
                    sprt.run_paired_sprt(["a"], base, cand, lambda profile, maps, seed: {"a": profile},
                                         max_pairs=1)

    def test_accept_requires_map_coverage(self):
        def evaluate(progress, maps, seed):
            return {maps[0]: row(progress)}

        result, _ = sprt.run_paired_sprt(["a", "b"], 0, 100, evaluate, max_pairs=1)
        self.assertGreater(result.llr, result.upper_bound)
        self.assertEqual(result.decision, "INCONCLUSIVE")
        self.assertFalse(result.promoted)

    def test_bernoulli_budget_must_allow_accept(self):
        def evaluate(progress, maps, seed):
            return {maps[0]: row(progress)}

        kwargs = dict(mode="bernoulli", p0=0.45, p1=0.55)
        with self.assertRaisesRegex(ValueError, "max_pairs too small to reach Bernoulli ACCEPT bound"):
            sprt.run_paired_sprt(["a"], 0, 100, evaluate, max_pairs=12, **kwargs)
        result, _ = sprt.run_paired_sprt(["a"], 0, 100, evaluate, max_pairs=16, **kwargs)
        self.assertEqual((result.decision, result.pairs), ("ACCEPT", 15))

    def test_vetoes_override_positive_evidence(self):
        wins = [sprt.PairedSample("a", i, 0, 90) for i in range(2)]
        for kwargs in (dict(cand_stall_ratio=0.041), dict(cand_colr_pct=21), dict(cand_passed=False)):
            samples = wins + [sprt.PairedSample("b", 1, 0, 1, **kwargs)]
            self.assertEqual(sprt.evaluate_sprt(samples).decision, "REJECT")
            self.assertTrue(sprt.evaluate_sprt(samples, enforce_constraints=False).promoted)
        for loss in (sprt.PairedSample("b", 2, 11, 0), sprt.PairedSample("b", 2, 0, 70, 650)):
            result = sprt.evaluate_sprt(wins + [loss], enforce_constraints=False)
            self.assertGreater(result.llr, result.upper_bound)
            self.assertTrue(result.vetoes)
            self.assertEqual(result.decision, "REJECT")

    def test_invalid_inputs(self):
        for kwargs in (dict(mode="unknown"), dict(sigma=0), dict(mu1=0), dict(p1=1),
                       dict(p0=0.6), dict(beta=0.5), dict(alpha=0), dict(max_map_regression=-1),
                       dict(max_p99_cpu_us=0), dict(max_stall_ratio=math.nan), dict(mu0=math.inf)):
            with self.assertRaises(ValueError):
                sprt.evaluate_sprt([], **kwargs)
        for field in ("seed", "base_score", "cand_score", "cand_p99_cpu_us",
                      "cand_stall_ratio", "cand_colr_pct"):
            sample = sprt.PairedSample("a", 1, 0, 1)
            setattr(sample, field, math.nan)
            with self.assertRaises(ValueError):
                sprt.evaluate_sprt([sample])

    def test_bad_baseline_and_schedule(self):
        def failed(profile, maps, seed):
            return {"a": dict(row(0, False), layer="RUNNER_ERROR")}

        with self.assertRaisesRegex(ValueError, "baseline runner"):
            sprt.run_paired_sprt(["a"], {}, {}, failed)
        for kwargs in (dict(max_pairs=0), dict(seeds=[1]), dict(max_pairs=1, seeds=[math.nan])):
            with self.assertRaises(ValueError):
                sprt.run_paired_sprt(["a"], {}, {}, None, **kwargs)

    def test_behavior_veto_stops_before_map_cycle(self):
        def evaluate(candidate, maps, seed):
            return {maps[0]: row(90 if candidate else 0, stall_ratio=0.03)}

        decision, _ = sprt.run_paired_sprt(["a", "b"], False, True, evaluate, max_stall_ratio=0.02)
        self.assertEqual((decision.decision, decision.pairs), ("REJECT", 1))

    def test_crn_schedule_and_immediate_veto(self):
        calls = []

        def evaluate(profile, maps, seed):
            calls.append((profile, maps[0], seed))
            return {maps[0]: row(profile, p99_tick_cpu_us=cpu)}

        cpu = 100
        result, samples = sprt.run_paired_sprt(["a", "b"], 0, 100, evaluate)
        self.assertTrue(result.promoted)
        self.assertEqual(len(samples), 2)
        self.assertEqual(calls, [(0, "a", 1000), (100, "a", 1000), (0, "b", 1001), (100, "b", 1001)])
        cpu = 650
        result, samples = sprt.run_paired_sprt(["a", "b"], 0, 100, evaluate)
        self.assertEqual(result.pairs, 1)
        self.assertFalse(result.promoted)
        cpu = 100
        _, samples = sprt.run_paired_sprt(["a", "b"], 0, 1, evaluate, seeds=[5, 6, 7], max_pairs=3)
        self.assertEqual([(s.map_name, s.seed) for s in samples], [("a", 5), ("b", 6), ("a", 7)])


class SearchTests(unittest.TestCase):
    def test_profile(self):
        self.assertEqual(len(optimize.PROFILE_SPECS), 14)
        self.assertEqual(optimize.validate_profile({}), {})
        self.assertEqual(optimize.validate_profile({}, fill_defaults=True), optimize.DEFAULT_BRAIN_PROFILE)
        for key, (_, lo, hi) in optimize.PROFILE_SPECS.items():
            for value in (lo, hi):
                self.assertEqual(optimize.profile_to_cli_args({key: value}), [f"{key}={value:.6g}"])
            for value in (lo - 1, hi + 1, True, "1", math.nan, math.inf):
                with self.assertRaises(ValueError):
                    optimize.validate_profile({key: value})
            self.assertEqual(optimize.clip_profile({key: hi + 1})[key], hi)
        for bad in ([], {"other": 1}):
            with self.assertRaises(ValueError):
                optimize.validate_profile(bad)

    def test_splits(self):
        for n, sizes in enumerate([(1, 0, 0), (2, 0, 0), (2, 1, 0), (2, 1, 1),
                                   (3, 1, 1), (4, 1, 1)], 1):
            names = list("abcdef"[:n])
            pools = optimize.partition_maps(names)
            self.assertEqual(pools, optimize.partition_maps(names))
            self.assertEqual(tuple(map(len, pools.values())), sizes)
            self.assertCountEqual(sum(pools.values(), ()), names)
        for bad in ([], ["a", "a"], ["../map"], ["-bad"], ["a\n"]):
            with self.assertRaises(ValueError):
                optimize.partition_maps(bad)
        with self.assertRaises(ValueError):
            optimize.partition_maps([], train_maps=["a"], val_maps=["b"], holdout_maps=["b"])

    def test_aggregate_requires_complete_telemetry_and_status(self):
        for bad in (None, {"kpis": {}}, *invalid_rows(row(50)["kpis"])):
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                optimize.aggregate_objectives([bad])

    def test_state_count_and_archive_descriptors(self):
        for count in (9, 10.0, True, None):
            with self.subTest(count=count):
                metrics = optimize.aggregate_objectives([row(80, state_count=count)])
                self.assertFalse(metrics["all_clean"])
                self.assertFalse(metrics["feasible"])
        a = row(80, stall_ratio=0.04, colr_pct=20, hold_duty_cycle=0.2, state_count=10)
        b = row(40)
        metrics = optimize.aggregate_objectives([a, b])
        self.assertTrue(metrics["feasible"])
        self.assertAlmostEqual(metrics["hold_duty_cycle"], 0.9)
        self.assertAlmostEqual(metrics["escape_speed"], 0.6 * 0.98)
        b["kpis"]["hold_duty_cycle"] = 0.6
        self.assertAlmostEqual(optimize.aggregate_objectives([a, b])["hold_duty_cycle"], 0.4)
        b["kpis"]["hold_duty_cycle"] = 2
        self.assertEqual(optimize.aggregate_objectives([a, b])["hold_duty_cycle"], 1.0)

    def test_botorch_skips_constant_objectives(self):
        a = dict(objectives=(50, 30, -0.5))
        b = dict(objectives=(60, 30, -0.1))
        self.assertEqual(_botorch._varying_objectives([]), [])
        self.assertEqual(_botorch._varying_objectives([a, a]), [])
        self.assertEqual(_botorch._varying_objectives([a, b]), [0, 2])

    def test_tail_and_feasibility(self):
        self.assertEqual(optimize.compute_cvar([50, 10, 80, 20, 90]), 15)
        for values, alpha in (([], 1), ([1], 0), ([1], 1.1)):
            with self.assertRaises(ValueError):
                optimize.compute_cvar(values, alpha)
        clean = row(90, stall_ratio=0.04, colr_pct=20, action_thrashing_hz=1)
        metrics = optimize.aggregate_objectives([clean, row(30)])
        self.assertEqual(metrics["objectives"][:2], (60, 30))
        self.assertAlmostEqual(metrics["pathology"], 0.17)
        self.assertTrue(metrics["feasible"])
        for bad in (row(90, False), row(90, p99_tick_cpu_us=650), row(90, stall_ratio=0.05),
                    row(90, colr_pct=21)):
            self.assertFalse(optimize.aggregate_objectives([clean, bad])["feasible"])

    def test_pareto_and_volume(self):
        a, b, c, d = [dict(objectives=p, feasible=i < 3) for i, p in enumerate(
            [(2, 1, 0), (1, 2, -1), (1, 1, -1), (4, 4, 0)])]
        self.assertEqual(optimize.pareto_front([a, b, c, d]), [a, b])
        self.assertEqual(optimize.pareto_front([d]), [d])
        points = [t["objectives"] for t in (a, b, c, d)]
        self.assertEqual([optimize.hypervolume_3d(points[:i]) for i in range(5)], [0, 4, 5, 5, 32])
        self.assertEqual(optimize.hypervolume_3d([(0, 5, 6), (5, 3, -3)]), 0)

    def test_archive(self):
        archive = optimize.QualityDiversityArchive((2, 2), 0.5)
        self.assertTrue(archive.insert({}, 10, (1, 1)))
        self.assertTrue(archive.insert({}, 7, (0.9, 0.9)))
        self.assertFalse(archive.insert({}, 6, (1, 1)))
        report = archive.to_dict()
        self.assertEqual(report["coverage"], 0.25)
        self.assertEqual(report["best_score"], 10)
        self.assertEqual(report["elites"][0]["threshold"], 6)

    def test_sealed_holdout_and_plateau(self):
        calls = []

        def spy(profile, maps, seed):
            self.assertNotIn("sealed", maps)
            calls.append(maps)
            return {m: row(50) for m in maps}

        result = optimize.run_optimization(["a"], spy, val_maps=["b"], holdout_maps=["sealed"],
                                           init_samples=2, patience=2, backend="sobol_pareto", val_interval=2)
        self.assertEqual(result["stopped_reason"], "patience")
        self.assertEqual(len(result["trials"]), 4)
        self.assertIn(["b"], calls)
        self.assertEqual(result["best_trial"]["val_cvar25"], 50)

    def test_validation_prefers_safe_finalist(self):
        def evaluate(profile, maps, seed):
            baseline = profile == optimize.DEFAULT_BRAIN_PROFILE
            if maps == ["val"]:
                return {"val": row(95 if baseline else 60, p99_tick_cpu_us=650 if baseline else 400)}
            return {"a": row(80 if baseline else 70, colr_pct=15 if baseline else 5)}

        report = optimize.run_optimization(["a"], evaluate, val_maps=["val"], budget=2,
                                           backend="sobol_pareto")
        self.assertEqual(len(report["pareto_front"]), 2)
        self.assertEqual(report["best_trial"]["trial"], 1)

    def test_infeasible_finalist_never_runs_sprt(self):
        def evaluate(profile, maps, seed):
            return {name: row(90, passed=name != failed_pool) for name in maps}

        upper, lower = sprt.wald_bounds(alpha=0.02, beta=0.15)
        for failed_pool in ("train", "val"):
            with self.subTest(failed_pool=failed_pool), patch.object(sprt, "run_paired_sprt") as paired:
                report = optimize.run_optimization(
                    ["train"], evaluate, val_maps=["val"], holdout_maps=["sealed"], budget=1,
                    backend="sobol_pareto", run_sprt=True, sprt_kwargs=dict(alpha=0.02, beta=0.15, max_pairs=1))
                paired.assert_not_called()
                self.assertEqual(report["sprt"], dict(
                    decision="REJECT", promoted=False, llr=0.0, upper_bound=upper, lower_bound=lower,
                    pairs=0, mean_diff=0.0, per_map_diffs={}, vetoes=["candidate infeasible before SPRT"]))

    def test_gate_after_search(self):
        calls = []

        def spy(profile, maps, seed):
            calls.append((maps, seed))
            return optimize.synthetic_map_evaluator(profile, maps, seed)

        report = optimize.run_optimization(["a"], spy, val_maps=["b"], holdout_maps=["sealed"],
                                           budget=5, init_samples=2, backend="sobol_pareto",
                                           enable_archive=True, run_sprt=True)
        self.assertEqual(report["trials"][0]["profile"], optimize.DEFAULT_BRAIN_PROFILE)
        self.assertGreater(report["archive"]["coverage"], 0)
        self.assertIn("sealed", report["sprt"]["per_map_diffs"])
        self.assertTrue(all(seed >= 1000 for maps, seed in calls if "sealed" in maps))
        json.dumps(report, allow_nan=False)


class IntegrationTests(unittest.TestCase):
    def test_scenario(self):
        expected = r"""TIMEOUT 110
METAMOD_REPLACE
LOAD_METAMOD addons/reze/dlls/reze_mm_i386.so
WAIT_FOR Log file started 25
SLEEP 1
CMD host_framerate 0.001
CMD reze_bot_testmode reset
CMD reze_bot_quota 8
CMD reze_bot_backend native
CMD reze_bot_trace start 42
WAIT_FOR entered the game 20
SLEEP 20
CMD reze_bot_status
CMD reze_bot_trace stop
WAIT_FOR \[ReZE Brain\] stopped=1 10
CMD host_framerate 0
CMD quit
EXPECT \[ReZE Brain\] testmode=reset
EXPECT \[ReZE Brain\] Trace started
EXPECT \[ReZE Bots\] backend=native available=true .*bots=8 quota=
"""
        args = (curriculum.STAGES[2], 42, True, 20)
        self.assertEqual(curriculum._scenario(*args, profile=None), expected)
        scenario = curriculum._scenario(*args, profile={"defendBias": 2, "combatSprintSuppress": 1e-6})
        self.assertIn("testmode reset\nCMD reze_bot_profile defendBias=2 combatSprintSuppress=0.000001\n",
                      scenario)
        self.assertIn(r"EXPECT \[ReZE Brain\] profile=ok", scenario)
        packed = curriculum._scenario(*args, profile=optimize.DEFAULT_BRAIN_PROFILE)
        self.assertIn('testmode reset\nCMD reze_bot_profile pack "1,1,1,1,1,1.15,1,0.6,5,2000,1.5,1.5,40,0"\n',
                      packed)
        self.assertTrue(all(len(line) <= 200 for line in packed.splitlines()))
        worst = dict.fromkeys(optimize.PROFILE_SPECS, 1.23456)
        worst.update(triggerRadius=2123.45, stuckDecayPerSec=123.456, combatSprintSuppress=0.123456)
        self.assertTrue(all(len(line) <= 200 for line in curriculum._scenario(*args, profile=worst).splitlines()))

    def test_stage_rows(self):
        with patch.object(curriculum, "_server", return_value=(None, None, 1)) as server:
            evaluate = optimize.make_curriculum_evaluator(stages=[0, 2])
            result = evaluate({"triggerBias": 1}, ["a"], 32)["a"]
            self.assertEqual(server.call_args.kwargs["profile"], {"triggerBias": 1})
            self.assertEqual(result["stage"], 2)
            self.assertIn("stall_ratio", result["kpis"])
            self.assertFalse(result["passed"])
        mixed = {"results": [
            dict(row(0, False), map="a", stage=0),
            dict(row(50), map="a", stage=2),
        ]}
        with patch.object(curriculum, "run_curriculum", return_value=mixed):
            result = optimize.make_curriculum_evaluator(stages=[0, 2])({}, ["a"], 7)["a"]
            self.assertEqual(result["stage"], 2)
            self.assertFalse(result["passed"])

    def test_stage_lists(self):
        with patch.object(curriculum, "run_curriculum", return_value={"passed": True}) as run, \
                patch("sys.stdout", new_callable=io.StringIO):
            for args in (["--stages", "-1,0,1,2"], ["--stages=-1,0,1,2"], ["--stages", "0", "1", "2"]):
                self.assertEqual(train.main(["curriculum", "a", *args, "--seed", "9"]), 0)
                self.assertEqual(run.call_args.kwargs["stages"], [0, 1, 2] if len(args) == 4 else [-1, 0, 1, 2])
                self.assertEqual(run.call_args.kwargs["seed"], 9)

    def test_optimize_cli(self):
        with patch("sys.stdout", new_callable=io.StringIO) as stdout:
            self.assertEqual(train.main("optimize --maps ze_a ze_b ze_c --dry-run --budget 6 "
                                        "--init-samples 3 --archive --sprt".split()), 0)
        report = json.loads(stdout.getvalue())
        self.assertEqual(len(report["trials"]), 6)
        for bad in (["--sprt"], ["--archive"], ["--budget", "5"], ["--val-maps", "ze_b"], ["--stages", "2"]):
            with self.subTest(bad=bad), patch("sys.stderr", new_callable=io.StringIO):
                self.assertEqual(train.main(["optimize", *bad]), 1)
        self.assertIn("archive", report)
        self.assertIn("sprt", report)

    def test_sprt_files_and_exit_codes(self):
        middle = {k: (lo + hi) / 2 for k, (_, lo, hi) in optimize.PROFILE_SPECS.items()}
        with tempfile.TemporaryDirectory() as temp, patch("sys.stderr", new_callable=io.StringIO):
            base, cand, link, out = [Path(temp) / name for name in ("base", "cand", "link", "report")]
            train._report(middle, cand)
            train._report({}, base)
            link.symlink_to(cand)

            def run(candidate, baseline, dest=out):
                return train.main(["sprt", str(candidate), "--baseline", str(baseline),
                                   "--maps", "ze_a", "--dry-run", "--out", str(dest)])

            for candidate, baseline, code, label in ((cand, base, 0, "ACCEPT"), (base, cand, 1, "REJECT"),
                                                     (base, base, 2, "INCONCLUSIVE")):
                self.assertEqual(run(candidate, baseline), code)
                self.assertEqual(json.loads(train._read_log(out))["decision"], label)
            self.assertEqual(train.main(["optimize", "--baseline", str(base), "--out", str(base)]), 1)
            self.assertEqual(run(link, base), 1)
            self.assertEqual(run(cand, link), 1)
            self.assertEqual(run(cand, base, cand), 1)
            self.assertEqual(run(cand, base, base), 1)
            self.assertEqual(json.loads(train._read_log(cand)), middle)
            self.assertEqual(json.loads(train._read_log(base)), {})

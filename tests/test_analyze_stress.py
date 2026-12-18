#!/usr/bin/env python3
"""Unit tests for tests/analyze_stress.py (ReZE stress telemetry analyzer)."""

import json
import os
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import analyze_stress as az  # noqa: E402


GOOD_SUMMARY_IDLE = (
    'REZE_PERF_SUMMARY:{"tag":"idle_0p","frames":800,"durationMs":8000.0,'
    '"wallMs":{"avg":1.00,"p95":1.20,"p99":1.50,"max":2.00},'
    '"jsMs":{"avg":0.10,"p95":0.20,"p99":0.30,"max":0.80},'
    '"lasers":{"p99":0.01,"max":0.05},'
    '"buckets":{"wall>1.5ms":10,"wall>2ms":2,"wall>5ms":0,"wall>10ms":0,'
    '"js>0.25ms":5,"js>0.5ms":1,"js>1ms":0,"js>2ms":0,"js>5ms":0},'
    '"memory":{"heapMB":48.5},"vm":{"watchdogTrips":0}}'
)

GOOD_SUMMARY_COMBAT = (
    'REZE_PERF_SUMMARY:{"tag":"bots_30p_combat","frames":1500,"durationMs":15000.0,'
    '"wallMs":{"avg":1.20,"p95":1.60,"p99":2.50,"max":6.00},'
    '"jsMs":{"avg":0.30,"p95":0.60,"p99":1.20,"max":4.00},'
    '"lasers":{"p99":0.05,"max":0.20},'
    '"buckets":{"wall>1.5ms":300,"wall>2ms":120,"wall>5ms":4,"wall>10ms":0,'
    '"js>0.25ms":700,"js>0.5ms":200,"js>1ms":40,"js>2ms":5,"js>5ms":0},'
    '"memory":{"heapMB":64.0},"vm":{"watchdogTrips":0}}'
)

BAD_SUMMARY_MAYHEM = (
    'REZE_PERF_SUMMARY:{"tag":"bots_30p_mayhem","frames":1500,"durationMs":15000.0,'
    '"wallMs":{"avg":2.00,"p95":3.00,"p99":6.00,"max":15.00},'
    '"jsMs":{"avg":0.80,"p95":1.50,"p99":4.00,"max":12.00},'
    '"lasers":{"p99":0.30,"max":1.00},'
    '"buckets":{"wall>1.5ms":900,"wall>2ms":500,"wall>5ms":60,"wall>10ms":3,'
    '"js>0.25ms":1200,"js>0.5ms":600,"js>1ms":200,"js>2ms":80,"js>5ms":6},'
    '"memory":{"heapMB":80.0},"vm":{"watchdogTrips":1}}'
)

CLEAN_SUMMARY_16P = (
    'REZE_PERF_SUMMARY:{"tag":"bots_16p","frames":1200,"durationMs":12000.0,'
    '"wallMs":{"avg":1.10,"p95":1.40,"p99":1.80,"max":3.00},'
    '"jsMs":{"avg":0.20,"p95":0.40,"p99":0.90,"max":2.00},'
    '"lasers":{"p99":0.02,"max":0.10},'
    '"buckets":{"wall>1.5ms":100,"wall>2ms":20,"wall>5ms":0,"wall>10ms":0,'
    '"js>0.25ms":300,"js>0.5ms":50,"js>1ms":0,"js>2ms":0,"js>5ms":0},'
    '"memory":{"heapMB":56.0},"vm":{"watchdogTrips":0}}'
)

STATS_HEADER = "CPU    In    Out   Uptime  Users   FPS    Players"


def sample_log(with_errors=True):
    lines = [
        "L 0] SV_StartSound: cl_consistency",
        # stats sample BEFORE any BEGIN -> must attach to the upcoming phase
        STATS_HEADER,
        " 0.00  0.00  0.00      0     1  1000.00      1",
        "REZE_PERF_BEGIN:idle_0p",
        GOOD_SUMMARY_IDLE,
        STATS_HEADER,
        " 0.00  0.00  0.00      1     1  1000.00      1",
        'REZE_PERF_EVENT:{"name":"onFrame","calls":800,"totalMs":80.0,"avgMs":0.10,'
        '"p95Ms":0.20,"p99Ms":0.30,"maxMs":0.80}',
        'REZE_PERF_EVENT:{"name":"hud.tick","calls":800,"totalMs":40.0,"avgMs":0.05,'
        '"p95Ms":0.10,"p99Ms":0.15,"maxMs":0.40}',
        'REZE_PERF_PROBE:{"name":"hud.render","calls":800,"totalMs":40.0,"avgMs":0.05,'
        '"p95Ms":0.10,"p99Ms":0.20,"maxMs":0.50}',
        'REZE_PERF_SUMMARY:{"truncated": ',  # corrupt line must be skipped
        "REZE_PERF_END:idle_0p",
        "REZE_PERF_BEGIN:bots_30p_combat",
        GOOD_SUMMARY_COMBAT,
        STATS_HEADER,
        " 5.00  1.00  2.00      2    31   950.50     30",
        STATS_HEADER,
        " 6.00  1.10  2.10      3    31   940.00     30",
        'REZE_PERF_EVENT:{"name":"onFrame","calls":1500,"totalMs":450.0,'
        '"p99Ms":1.20,"maxMs":4.0}',
        'REZE_PERF_EVENT:{"name":"combat.resolve","calls":300,"totalMs":600.0,'
        '"p99Ms":5.0,"maxMs":9.0}',
        'REZE_PERF_PROBE:{"name":"combat.sim","calls":300,"totalMs":300.0,"avgMs":1.0,'
        '"p95Ms":2.0,"p99Ms":4.0,"maxMs":8.0}',
        "REZE_PERF_END:bots_30p_combat",
        "REZE_PERF_BEGIN:bots_30p_mayhem",
        BAD_SUMMARY_MAYHEM,
        STATS_HEADER,
        " 9.00  2.00  4.00      4    31   500.00     31",
        'REZE_PERF_EVENT:{"name":"mayhem.tick","calls":1500,"totalMs":900.0,'
        '"p99Ms":6.0,"maxMs":12.0}',
        'REZE_PERF_EVENT:{"name":"onFrame","calls":1500,"totalMs":300.0,'
        '"p99Ms":1.0,"maxMs":2.0}',
        'REZE_PERF_PROBE:{"name":"mayhem.sim","calls":1500,"totalMs":700.0,'
        '"p99Ms":3.0,"maxMs":6.0}',
        "REZE_PERF_END:bots_30p_mayhem",
        # A numeric row NOT preceded by a header must be ignored.
        " 1.00  2.00  3.00      4     5   6.00      7",
    ]
    if with_errors:
        lines.insert(len(lines) - 1, "[ReZE-JS ERROR] boom at foo.js:1")
    return "\n".join(lines) + "\n"


CLEAN_LOG = "\n".join([
    "REZE_PERF_BEGIN:idle_0p",
    GOOD_SUMMARY_IDLE,
    "REZE_PERF_END:idle_0p",
    "REZE_PERF_BEGIN:bots_16p",
    CLEAN_SUMMARY_16P,
    STATS_HEADER,
    " 1.00  0.50  0.50      2    17   990.00     16",
    "REZE_PERF_END:bots_16p",
]) + "\n"

PROC_CSV = (
    "timestamp_sec,pid,cpu_pct,rss_mb,threads\n"
    "1000,4242,50.0,512.0,8\n"
    "1001,4242,70.0,640.0,10\n"
    "1002,4242,60.0,576.0,9\n"
)


def write_tmp(tmpdir, name, content):
    path = os.path.join(tmpdir, name)
    with open(path, "w", encoding="utf-8") as fh:
        fh.write(content)
    return path


class ParseLogTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.log = write_tmp(self.tmp.name, "stdout.log", sample_log())

    def test_phases_blocks_events_probes(self):
        parsed = az.parse_log(self.log)
        self.assertEqual(
            list(parsed["phases"].keys()),
            ["idle_0p", "bots_30p_combat", "bots_30p_mayhem"],
        )
        idle = parsed["phases"]["idle_0p"]
        self.assertEqual(idle["frames"], 800)
        self.assertAlmostEqual(idle["wall"]["avg"], 1.00)
        self.assertAlmostEqual(idle["wall"]["p99"], 1.50)
        self.assertAlmostEqual(idle["js"]["p99"], 0.30)
        self.assertAlmostEqual(idle["jsPctOfWall"], 10.0)
        self.assertAlmostEqual(idle["heapMB"], 48.5)
        self.assertEqual(idle["watchdogTrips"], 0)
        self.assertEqual(len(idle["events"]), 2)
        self.assertEqual(len(idle["probes"]), 1)
        self.assertTrue(idle["beginSeen"] and idle["endSeen"])
        mayhem = parsed["phases"]["bots_30p_mayhem"]
        self.assertEqual(mayhem["watchdogTrips"], 1)
        self.assertAlmostEqual(mayhem["js"]["avg"], 0.80)

    def test_stats_rows_associated_with_phases(self):
        parsed = az.parse_log(self.log)
        idle = parsed["phases"]["idle_0p"]
        combat = parsed["phases"]["bots_30p_combat"]
        mayhem = parsed["phases"]["bots_30p_mayhem"]
        # 1 sample before BEGIN (pending) + 1 inside the idle block.
        self.assertEqual(len(idle["statsSamples"]), 2)
        self.assertAlmostEqual(idle["statsFpsAvg"], 1000.0)
        self.assertEqual(idle["statsPlayersMax"], 1)
        self.assertEqual(len(combat["statsSamples"]), 2)
        self.assertAlmostEqual(combat["statsFpsAvg"], (950.5 + 940.0) / 2)
        self.assertEqual(combat["statsPlayersMax"], 30)
        self.assertEqual(len(mayhem["statsSamples"]), 1)
        self.assertEqual(mayhem["statsPlayersMax"], 31)
        # The bare numeric row (no header) must not be counted:
        # 1 pending (pre-BEGIN) + 1 idle + 2 combat + 1 mayhem = 5.
        self.assertEqual(parsed["statsSampleCount"], 5)

    def test_js_errors_and_malformed_lines(self):
        parsed = az.parse_log(self.log)
        self.assertEqual(parsed["jsErrorCount"], 1)
        self.assertGreaterEqual(parsed["malformedLines"], 1)

    def test_truncated_and_corrupt_lines_do_not_crash(self):
        corrupt = "\n".join([
            "REZE_PERF_BEGIN:x",
            "REZE_PERF_SUMMARY:{",
            "REZE_PERF_EVENT:{\"name\":",
            "REZE_PERF_PROBE:{\"name\":",
            "REZE_PERF_SUMMARY:{\"frames\":10,\"jsMs\":[0.1, 0.2, 0.3, 0.4]}",
            "REZE_PERF_END:x",
            "garbage line without markers",
        ]) + "\n"
        path = write_tmp(self.tmp.name, "corrupt.log", corrupt)
        parsed = az.parse_log(path)
        self.assertEqual(list(parsed["phases"].keys()), ["x"])
        ph = parsed["phases"]["x"]
        # The one well-formed summary (raw sample list) is used.
        self.assertEqual(ph["frames"], 10)
        self.assertAlmostEqual(ph["js"]["avg"], 0.25)
        self.assertAlmostEqual(ph["js"]["p99"], 0.397, places=2)
        self.assertEqual(ph["events"], [])
        self.assertEqual(ph["probes"], [])
        self.assertGreaterEqual(parsed["malformedLines"], 3)


class ProcCsvTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)

    def test_parse_proc_csv(self):
        path = write_tmp(self.tmp.name, "proc_metrics.csv", PROC_CSV)
        proc = az.parse_proc_csv(path)
        self.assertIsNotNone(proc)
        self.assertEqual(proc["samples"], 3)
        self.assertEqual(proc["pids"], [4242])
        self.assertAlmostEqual(proc["durationSec"], 2.0)
        self.assertAlmostEqual(proc["cpuPctAvg"], 60.0)
        self.assertAlmostEqual(proc["cpuPctMax"], 70.0)
        self.assertAlmostEqual(proc["rssMbAvg"], 576.0)
        self.assertAlmostEqual(proc["rssMbMax"], 640.0)
        self.assertEqual(proc["threadsMax"], 10)
        self.assertEqual(proc["threadsLast"], 9)

    def test_missing_or_garbage_proc_csv(self):
        self.assertIsNone(az.parse_proc_csv(os.path.join(self.tmp.name, "nope.csv")))
        garbage = write_tmp(self.tmp.name, "garbage.csv", "timestamp_sec,pid,cpu_pct,rss_mb,threads\nnot,a,row\n")
        self.assertIsNone(az.parse_proc_csv(garbage))


class NumericHelperTests(unittest.TestCase):
    def test_percentile(self):
        self.assertAlmostEqual(az.percentile([1, 2, 3, 4], 50), 2.5)
        self.assertAlmostEqual(az.percentile([5], 99), 5.0)
        self.assertEqual(az.percentile([], 95), 0.0)
        self.assertAlmostEqual(az.percentile([0.1, 0.2, 0.3, 0.4], 99), 0.397, places=3)

    def test_bucket_normalization_and_lookup(self):
        buckets = az._normalize_buckets({
            "wall>1.5ms": 10, "wall_gt_2ms": 3, "JS>0.5MS": 7, "noise": 99,
        })
        self.assertEqual(az._bucket_count(buckets, "wall", 1.5), 10)
        self.assertEqual(az._bucket_count(buckets, "wall", 2.0), 3)
        self.assertEqual(az._bucket_count(buckets, "js", 0.5), 7)
        self.assertEqual(az._bucket_count(buckets, "wall", 5.0), 0)


class ReportTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.log = write_tmp(self.tmp.name, "stdout.log", sample_log())
        self.csv = write_tmp(self.tmp.name, "proc_metrics.csv", PROC_CSV)
        self.args = az.build_arg_parser().parse_args(["--log", self.log])

    def _report(self, args=None):
        parsed = az.parse_log(self.log)
        proc = az.parse_proc_csv(self.csv)
        return az.build_report(parsed, proc, args or self.args)

    def test_heaviest_phase_event_ranking(self):
        report = self._report()
        totals = report["topEventsByTotalMs"]
        self.assertEqual([e["name"] for e in totals[:3]],
                         ["mayhem.tick", "onFrame", "combat.resolve"])
        self.assertTrue(all(
            totals[i]["totalMs"] >= totals[i + 1]["totalMs"] for i in range(len(totals) - 1)
        ))
        # onFrame merged across combat+mayhem: 450 + 300 = 750 total, calls 3000.
        on_frame = next(e for e in totals if e["name"] == "onFrame")
        self.assertEqual(on_frame["calls"], 3000)
        self.assertAlmostEqual(on_frame["totalMs"], 750.0)
        self.assertAlmostEqual(on_frame["avgMs"], 0.25)
        p99s = report["topEventsByP99Ms"]
        self.assertEqual(p99s[0]["name"], "mayhem.tick")
        self.assertAlmostEqual(p99s[0]["p99Ms"], 6.0)
        self.assertEqual(p99s[1]["name"], "combat.resolve")
        self.assertEqual([p["name"] for p in report["topProbes"][:2]],
                         ["mayhem.sim", "combat.sim"])

    def test_diagnosis_status_fail_with_findings(self):
        report = self._report()
        diag = report["diagnosis"]
        self.assertEqual(diag["status"], "fail")
        self.assertTrue(any("mayhem.tick" in f for f in diag["findings"]))
        self.assertTrue(any("combat.resolve" in f for f in diag["findings"]))
        budget = report["budget"]
        self.assertTrue(budget["jsAvgExceeded"])   # 0.80 > 0.5
        self.assertTrue(budget["jsP99Exceeded"])   # 4.0 > 3.0
        self.assertEqual(budget["worstJsAvgPhase"], "bots_30p_mayhem")
        self.assertEqual(budget["jsErrorCount"], 1)
        self.assertEqual(budget["watchdogTripsTotal"], 1)
        self.assertTrue(budget["failed"])

    def test_markdown_and_json_rendering(self):
        report = self._report()
        md = az.render_markdown(report)
        self.assertIn("## Phase comparison", md)
        self.assertIn("## Frame spike buckets per phase", md)
        self.assertIn("## Top 15 JS events by totalMs", md)
        self.assertIn("## Top 10 JS events by p99Ms", md)
        self.assertIn("## Top reze.perf probes by totalMs", md)
        self.assertIn("## Bottleneck diagnosis", md)
        self.assertIn("| idle_0p | 800 |", md)
        self.assertIn("| bots_30p_mayhem |", md)
        self.assertIn("wall >1.5ms", md)
        self.assertIn("JS >0.25ms", md)
        self.assertIn("**FAIL**", md)
        # Event ranking: mayhem.tick row appears before onFrame row in the totalMs table.
        self.assertLess(md.index("| mayhem.tick |"), md.index("| onFrame |"))
        # Proc summary present.
        self.assertIn("cpu% avg", az.render_stdout_summary(report))

        json_path = os.path.join(self.tmp.name, "out.json")
        rc = az.main(["--log", self.log, "--proc-csv", self.csv,
                      "--json-out", json_path])
        self.assertEqual(rc, 0)  # no --fail-on-budget -> exit 0 despite violations
        with open(json_path, "r", encoding="utf-8") as fh:
            data = json.load(fh)
        self.assertIn("phases", data)
        self.assertIn("diagnosis", data)
        self.assertEqual(data["jsErrorCount"], 1)
        self.assertEqual(data["proc"]["samples"], 3)
        phase0 = data["phases"][0]
        self.assertEqual(phase0["tag"], "idle_0p")
        self.assertEqual(phase0["buckets"]["wall>1.5ms"], 10)
        self.assertEqual(phase0["buckets"]["js>0.5ms"], 1)
        self.assertEqual(data["topEventsByTotalMs"][0]["name"], "mayhem.tick")


class ReportingEdgeCaseTests(unittest.TestCase):
    """Empty-log FAIL semantics and top-p99 spike findings (Batch 13)."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)

    def test_empty_log_reports_fail_not_silent_pass(self):
        log = write_tmp(
            self.tmp.name, "empty.log",
            "L 0] some server noise without any REZE_PERF markers\n",
        )
        args = az.build_arg_parser().parse_args(["--log", log])
        report = az.build_report(az.parse_log(log), None, args)
        diag = report["diagnosis"]
        self.assertEqual(diag["status"], "fail")
        self.assertTrue(report["budget"]["failed"])
        self.assertTrue(
            any("No REZE_PERF phases parsed" in f for f in diag["findings"]),
            diag["findings"],
        )

    def test_empty_log_fail_on_budget_exits_nonzero(self):
        log = write_tmp(self.tmp.name, "empty2.log", "no telemetry here\n")
        rc = az.main(["--log", log, "--fail-on-budget"])
        self.assertEqual(rc, 1)
        # Without --fail-on-budget the analyzer still exits 0, but the report
        # itself must carry the FAIL status.
        json_path = os.path.join(self.tmp.name, "out.json")
        rc = az.main(["--log", log, "--json-out", json_path])
        self.assertEqual(rc, 0)
        with open(json_path, "r", encoding="utf-8") as fh:
            data = json.load(fh)
        self.assertEqual(data["diagnosis"]["status"], "fail")
        self.assertTrue(data["budget"]["failed"])

    def test_top_p99_spike_outside_top_totals_is_diagnosed(self):
        # 16 filler events keep "spike.tick" out of the top-15 totalMs ranking,
        # but its huge p99 lands it in the top-10 p99 ranking; the deduplicated
        # union of both rankings must still surface it as a finding.
        lines = [
            "REZE_PERF_BEGIN:bots_30p_combat",
            'REZE_PERF_SUMMARY:{"frames":1000,"durationMs":10000.0,'
            '"wallMs":{"avg":1.0,"p99":1.2},"jsMs":{"avg":0.2,"p99":0.5,"max":1.0},'
            '"vm":{"watchdogTrips":0}}',
        ]
        for i in range(16):
            lines.append(
                'REZE_PERF_EVENT:{"name":"filler_%02d","calls":100,"totalMs":50.0,'
                '"avgMs":0.5,"p95Ms":0.6,"p99Ms":0.7,"maxMs":0.9}' % i
            )
        lines.append(
            'REZE_PERF_EVENT:{"name":"spike.tick","calls":2,"totalMs":0.1,'
            '"avgMs":0.05,"p95Ms":9.0,"p99Ms":12.0,"maxMs":12.0}'
        )
        lines.append("REZE_PERF_END:bots_30p_combat")
        log = write_tmp(self.tmp.name, "spike.log", "\n".join(lines) + "\n")

        args = az.build_arg_parser().parse_args(["--log", log])
        report = az.build_report(az.parse_log(log), None, args)

        # Sanity: the spike is NOT in the top-15 totalMs table...
        self.assertNotIn(
            "spike.tick", [e["name"] for e in report["topEventsByTotalMs"]]
        )
        # ...but it IS in the top-p99 table and diagnosed via the union.
        self.assertIn(
            "spike.tick", [e["name"] for e in report["topEventsByP99Ms"]]
        )
        findings = report["diagnosis"]["findings"]
        self.assertTrue(
            any("spike.tick" in f and "p99Ms" in f for f in findings), findings
        )
        # Budgets are fine here: the spike alone must not flip the budget.
        self.assertFalse(report["budget"]["failed"])
        self.assertEqual(report["diagnosis"]["status"], "warn")


class BudgetExitCodeTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)

    def _run(self, log_content, extra_args):
        log = write_tmp(self.tmp.name, "stdout.log", log_content)
        args = ["--log", log] + extra_args
        return az.main(args), log

    def test_budget_pass_returns_zero(self):
        rc, _ = self._run(CLEAN_LOG, ["--fail-on-budget"])
        self.assertEqual(rc, 0)

    def test_violations_without_flag_return_zero(self):
        rc, _ = self._run(sample_log(), [])
        self.assertEqual(rc, 0)

    def test_fail_on_budget_returns_nonzero(self):
        rc, _ = self._run(sample_log(), ["--fail-on-budget"])
        self.assertEqual(rc, 1)

    def test_js_avg_budget_alone_triggers_failure(self):
        hot = "\n".join([
            "REZE_PERF_BEGIN:bots_30p_combat",
            'REZE_PERF_SUMMARY:{"frames":100,"jsMs":{"avg":0.9,"p99":1.0,"max":2.0},'
            '"wallMs":{"avg":2.0},"vm":{"watchdogTrips":0}}',
            "REZE_PERF_END:bots_30p_combat",
        ]) + "\n"
        rc, _ = self._run(hot, ["--fail-on-budget"])
        self.assertEqual(rc, 1)
        rc, _ = self._run(hot, ["--fail-on-budget", "--max-js-avg-ms", "2.0"])
        self.assertEqual(rc, 0)

    def test_watchdog_alone_triggers_failure(self):
        wd = "\n".join([
            "REZE_PERF_BEGIN:bots_30p_combat",
            'REZE_PERF_SUMMARY:{"frames":100,"jsMs":{"avg":0.1,"p99":0.5,"max":1.0},'
            '"wallMs":{"avg":2.0},"vm":{"watchdogTrips":2}}',
            "REZE_PERF_END:bots_30p_combat",
        ]) + "\n"
        rc, _ = self._run(wd, ["--fail-on-budget"])
        self.assertEqual(rc, 1)

    def test_js_error_alone_triggers_failure(self):
        err = "\n".join([
            "REZE_PERF_BEGIN:bots_30p_combat",
            'REZE_PERF_SUMMARY:{"frames":100,"jsMs":{"avg":0.1,"p99":0.5,"max":1.0},'
            '"wallMs":{"avg":2.0},"vm":{"watchdogTrips":0}}',
            "[ReZE-JS ERROR] kaboom",
            "REZE_PERF_END:bots_30p_combat",
        ]) + "\n"
        rc, _ = self._run(err, ["--fail-on-budget"])
        self.assertEqual(rc, 1)

    def test_missing_log_returns_2(self):
        rc = az.main(["--log", os.path.join(self.tmp.name, "missing.log")])
        self.assertEqual(rc, 2)

    def test_missing_proc_csv_is_graceful(self):
        log = write_tmp(self.tmp.name, "stdout.log", CLEAN_LOG)
        json_path = os.path.join(self.tmp.name, "out.json")
        rc = az.main(["--log", log,
                      "--proc-csv", os.path.join(self.tmp.name, "nope.csv"),
                      "--json-out", json_path, "--fail-on-budget"])
        self.assertEqual(rc, 0)
        with open(json_path, "r", encoding="utf-8") as fh:
            data = json.load(fh)
        self.assertIsNone(data["proc"])

    def test_markdown_out_written(self):
        log = write_tmp(self.tmp.name, "stdout.log", CLEAN_LOG)
        md_path = os.path.join(self.tmp.name, "report.md")
        rc = az.main(["--log", log, "--markdown-out", md_path])
        self.assertEqual(rc, 0)
        with open(md_path, "r", encoding="utf-8") as fh:
            md = fh.read()
        self.assertIn("# ReZE Native Stress Test", md)
        self.assertIn("| bots_16p |", md)
        self.assertIn("**PASS**", md)


CPP_SUMMARY_IDLE = (
    'REZE_PERF_SUMMARY:{"tag":"idle_0p","windowSec":8.012,"frames":{"count":7991,'
    '"avgFps":997.38,"wallAvgMs":1.002,"wallP50Ms":1.0,"wallP95Ms":1.05,"wallP99Ms":1.12,'
    '"wallMaxMs":2.31,"jsAvgMs":0.045,"jsP50Ms":0.03,"jsP95Ms":0.11,"jsP99Ms":0.18,'
    '"jsMaxMs":0.42,"jsSharePct":4.49,"startFrameAvgMs":0.02,"startFrameP99Ms":0.09,'
    '"lasersAvgMs":0.001,"lasersP99Ms":0.002,"lasersMaxMs":0.01},'
    '"memory":{"mallocBytes":5242880,"mallocCount":12000,"usedBytes":4194304,'
    '"objCount":18000,"strCount":6000,"atomCount":4000},'
    '"vm":{"eventsDispatched":500,"exceptionsCaught":0,"watchdogTrips":0,"activeTimers":6,'
    '"reloadCount":0,"lastReloadMs":32.5,"peakEventMs":0.42}}'
)

CPP_BUCKETS = (
    'REZE_PERF_BUCKETS:{"wallOver1_5ms":12,"wallOver2ms":1,"wallOver5ms":0,"wallOver10ms":0,'
    '"wallOver16_6ms":0,"jsOver0_25ms":8,"jsOver0_5ms":0,"jsOver1ms":0,"jsOver2ms":0,'
    '"jsOver5ms":0,"jsOver10ms":0}'
)

CPP_EVENT = (
    'REZE_PERF_EVENT:{"name":"tick_10hz","calls":80,"listeners":4,"totalMs":12.3,'
    '"avgMs":0.15,"p50Ms":0.14,"p95Ms":0.22,"p99Ms":0.28,"maxMs":0.35}'
)

CPP_PROBE = (
    'REZE_PERF_PROBE:{"label":"core.tick_10hz","calls":80,"totalMs":9.1,"avgMs":0.11,'
    '"p95Ms":0.18,"p99Ms":0.21,"maxMs":0.29}'
)

# Exact console output shape emitted by reze_js_perf_dump (js_host.cpp).
CPP_SCHEMA_LOG = "\n".join([
    "REZE_PERF_BEGIN:idle_0p",
    CPP_SUMMARY_IDLE,
    CPP_BUCKETS,
    CPP_EVENT,
    CPP_PROBE,
    "REZE_PERF_END:idle_0p",
    # BUCKETS arriving BEFORE SUMMARY must still merge into the phase buckets.
    "REZE_PERF_BEGIN:bots_16p",
    'REZE_PERF_BUCKETS:{"wallOver5ms":3,"jsOver1ms":2}',
    'REZE_PERF_SUMMARY:{"tag":"bots_16p","windowSec":12.0,"frames":{"count":11900,'
    '"avgFps":991.6,"wallAvgMs":1.008,"wallP95Ms":1.1,"wallP99Ms":1.2,"wallMaxMs":3.0,'
    '"jsAvgMs":0.05,"jsP95Ms":0.12,"jsP99Ms":0.2,"jsMaxMs":0.5,"jsSharePct":4.96},'
    '"buckets":{"wallOver5ms":1},'
    '"memory":{"mallocBytes":8388608,"usedBytes":6291456},"vm":{"watchdogTrips":0}}',
    "REZE_PERF_END:bots_16p",
]) + "\n"


class CppProfilerSchemaTests(unittest.TestCase):
    """Parse the exact REZE_PERF_* JSON schema emitted by js_host.cpp."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.log = write_tmp(self.tmp.name, "stdout.log", CPP_SCHEMA_LOG)

    def test_summary_nested_frames_object(self):
        parsed = az.parse_log(self.log)
        idle = parsed["phases"]["idle_0p"]
        self.assertEqual(idle["frames"], 7991)
        self.assertAlmostEqual(idle["engineFps"], 997.38)
        self.assertAlmostEqual(idle["durationMs"], 8012.0)  # windowSec * 1000
        self.assertAlmostEqual(idle["wall"]["avg"], 1.002)
        self.assertAlmostEqual(idle["wall"]["p50"], 1.0)
        self.assertAlmostEqual(idle["wall"]["p95"], 1.05)
        self.assertAlmostEqual(idle["wall"]["p99"], 1.12)
        self.assertAlmostEqual(idle["wall"]["max"], 2.31)
        self.assertAlmostEqual(idle["js"]["avg"], 0.045)
        self.assertAlmostEqual(idle["js"]["p99"], 0.18)
        self.assertAlmostEqual(idle["js"]["max"], 0.42)
        self.assertAlmostEqual(idle["jsPctOfWall"], 4.49)  # jsSharePct passthrough
        self.assertAlmostEqual(idle["lasers"]["avg"], 0.001)
        self.assertAlmostEqual(idle["lasers"]["p99"], 0.002)
        self.assertAlmostEqual(idle["lasers"]["max"], 0.01)
        self.assertAlmostEqual(idle["startFrame"]["avg"], 0.02)
        self.assertAlmostEqual(idle["startFrame"]["p99"], 0.09)
        # memory.usedBytes -> MB (4194304 / 1048576 == 4.0)
        self.assertAlmostEqual(idle["heapMB"], 4.0)
        self.assertEqual(idle["watchdogTrips"], 0)
        self.assertEqual(idle["vm"]["eventsDispatched"], 500)
        self.assertAlmostEqual(idle["vm"]["lastReloadMs"], 32.5)

    def test_buckets_line_merged_after_summary(self):
        parsed = az.parse_log(self.log)
        idle = parsed["phases"]["idle_0p"]
        # C++ "wallOver1_5ms" must normalize to threshold 1.5 (not 15).
        self.assertEqual(az._bucket_count(idle["buckets"], "wall", 1.5), 12)
        self.assertEqual(az._bucket_count(idle["buckets"], "wall", 2.0), 1)
        self.assertEqual(az._bucket_count(idle["buckets"], "wall", 5.0), 0)
        self.assertEqual(az._bucket_count(idle["buckets"], "wall", 10.0), 0)
        self.assertEqual(az._bucket_count(idle["buckets"], "wall", 16.6), 0)
        self.assertEqual(az._bucket_count(idle["buckets"], "js", 0.25), 8)
        self.assertEqual(az._bucket_count(idle["buckets"], "js", 0.5), 0)

    def test_buckets_line_merged_before_summary(self):
        parsed = az.parse_log(self.log)
        bots = parsed["phases"]["bots_16p"]
        # 3 from REZE_PERF_BUCKETS + 1 from the summary's own buckets dict.
        self.assertEqual(az._bucket_count(bots["buckets"], "wall", 5.0), 4)
        self.assertEqual(az._bucket_count(bots["buckets"], "js", 1.0), 2)
        self.assertAlmostEqual(bots["heapMB"], 6.0)  # usedBytes 6291456 -> 6 MB
        self.assertAlmostEqual(bots["engineFps"], 991.6)

    def test_event_and_probe_entries(self):
        parsed = az.parse_log(self.log)
        idle = parsed["phases"]["idle_0p"]
        self.assertEqual(len(idle["events"]), 1)
        ev = idle["events"][0]
        self.assertEqual(ev["name"], "tick_10hz")
        self.assertEqual(ev["calls"], 80)
        self.assertAlmostEqual(ev["totalMs"], 12.3)
        self.assertAlmostEqual(ev["avgMs"], 0.15)
        self.assertAlmostEqual(ev["p99Ms"], 0.28)
        self.assertAlmostEqual(ev["maxMs"], 0.35)
        self.assertEqual(len(idle["probes"]), 1)
        probe = idle["probes"][0]
        self.assertEqual(probe["name"], "core.tick_10hz")  # "label" key
        self.assertAlmostEqual(probe["totalMs"], 9.1)
        self.assertAlmostEqual(probe["p99Ms"], 0.21)

    def test_cpp_schema_report_and_budget_pass(self):
        args = az.build_arg_parser().parse_args(["--log", self.log])
        parsed = az.parse_log(self.log)
        report = az.build_report(parsed, None, args)
        self.assertEqual(report["diagnosis"]["status"], "pass")
        self.assertFalse(report["budget"]["failed"])
        md = az.render_markdown(report)
        self.assertIn("| idle_0p | 7991 | 997.4 |", md)
        json_path = os.path.join(self.tmp.name, "out.json")
        rc = az.main(["--log", self.log, "--json-out", json_path, "--fail-on-budget"])
        self.assertEqual(rc, 0)
        with open(json_path, "r", encoding="utf-8") as fh:
            data = json.load(fh)
        phase0 = data["phases"][0]
        self.assertEqual(phase0["buckets"]["wall>1.5ms"], 12)
        self.assertEqual(phase0["buckets"]["js>0.25ms"], 8)


class BaselineComparisonTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.base_log = write_tmp(self.tmp.name, "base.log", CLEAN_LOG)

    def _make_regressed_log(self, js_avg=0.25, js_p99=1.10, wall_p99=2.20, watchdogs=0, js_err=False):
        lines = [
            "REZE_PERF_BEGIN:idle_0p",
            GOOD_SUMMARY_IDLE,
            "REZE_PERF_END:idle_0p",
            "REZE_PERF_BEGIN:bots_16p",
            json.dumps({
                "tag": "bots_16p",
                "frames": 1200,
                "durationMs": 12000.0,
                "wallMs": {"avg": 1.10, "p95": 1.40, "p99": wall_p99, "max": 3.00},
                "jsMs": {"avg": js_avg, "p95": 0.40, "p99": js_p99, "max": 2.00},
                "lasers": {"p99": 0.02, "max": 0.10},
                "memory": {"heapMB": 56.0},
                "vm": {"watchdogTrips": watchdogs},
            }).replace("{", "REZE_PERF_SUMMARY:{", 1),
            "REZE_PERF_END:bots_16p",
        ]
        if js_err:
            lines.append("[ReZE-JS ERROR] regression boom")
        return write_tmp(self.tmp.name, "cur.log", "\n".join(lines) + "\n")

    def test_write_and_pass_baseline_within_threshold(self):
        baseline_path = os.path.join(self.tmp.name, "baseline.json")
        self.assertEqual(az.main(["--log", self.base_log, "--write-baseline", baseline_path]), 0)
        with open(baseline_path, "r", encoding="utf-8") as fh:
            saved = json.load(fh)
        self.assertEqual(saved["schemaVersion"], 1)
        self.assertIn("bots_16p", saved["phases"])
        self.assertAlmostEqual(saved["phases"]["bots_16p"]["jsAvgMs"], 0.20)
        # +10% jsAvgMs (0.20 -> 0.22) is within default 15% limit.
        cur_log = self._make_regressed_log(js_avg=0.22, js_p99=0.95, wall_p99=1.90)
        json_out = os.path.join(self.tmp.name, "report.json")
        md_out = os.path.join(self.tmp.name, "report.md")
        rc = az.main([
            "--log", cur_log, "--baseline", baseline_path,
            "--max-regression-pct", "15", "--json-out", json_out, "--markdown-out", md_out,
        ])
        self.assertEqual(rc, 0)
        with open(json_out, "r", encoding="utf-8") as fh:
            data = json.load(fh)
        self.assertFalse(data["baseline"]["failed"])
        with open(md_out, "r", encoding="utf-8") as fh:
            self.assertIn("## Baseline comparison", fh.read())

    def test_baseline_fails_on_metric_regression_and_accepts_full_json_out(self):
        prev_json = os.path.join(self.tmp.name, "prev.json")
        self.assertEqual(az.main(["--log", self.base_log, "--json-out", prev_json]), 0)
        # +25% jsAvgMs (0.20 -> 0.25) and +22% wallP99Ms (1.80 -> 2.20) exceed 15%.
        cur_log = self._make_regressed_log(js_avg=0.25, js_p99=0.95, wall_p99=2.20)
        json_out = os.path.join(self.tmp.name, "diff.json")
        rc = az.main([
            "--log", cur_log, "--baseline", prev_json,
            "--max-regression-pct", "15", "--json-out", json_out,
        ])
        self.assertEqual(rc, 1)
        with open(json_out, "r", encoding="utf-8") as fh:
            b = json.load(fh)["baseline"]
        self.assertTrue(b["failed"])
        regressed = {(r["scope"], r["metric"]) for r in b["regressions"]}
        self.assertIn(("bots_16p", "jsAvgMs"), regressed)
        self.assertIn(("bots_16p", "wallP99Ms"), regressed)

    def test_baseline_fails_on_count_regressions_and_no_overlap(self):
        baseline_path = os.path.join(self.tmp.name, "baseline.json")
        self.assertEqual(az.main(["--log", self.base_log, "--write-baseline", baseline_path]), 0)
        wd_log = self._make_regressed_log(js_avg=0.20, js_p99=0.90, wall_p99=1.80, watchdogs=1, js_err=True)
        self.assertEqual(az.main(["--log", wd_log, "--baseline", baseline_path]), 1)
        renamed = write_tmp(
            self.tmp.name, "renamed.log",
            "REZE_PERF_BEGIN:other_phase\n" + CLEAN_SUMMARY_16P + "\nREZE_PERF_END:other_phase\n",
        )
        self.assertEqual(az.main(["--log", renamed, "--baseline", baseline_path]), 1)

    def test_baseline_invalid_inputs_return_2(self):
        self.assertEqual(az.main(["--log", self.base_log, "--baseline", os.path.join(self.tmp.name, "missing.json")]), 2)
        bad = write_tmp(self.tmp.name, "bad.json", "{not json")
        self.assertEqual(az.main(["--log", self.base_log, "--baseline", bad]), 2)
        self.assertEqual(az.main(["--log", self.base_log, "--max-regression-pct", "-1"]), 2)


if __name__ == "__main__":
    unittest.main()

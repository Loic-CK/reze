from .baseline import render_baseline_diff
from .metrics import WALL_BUCKET_MS, JS_BUCKET_MS, _bucket_count


def _fmt(value, spec=".2f", na="-"):
    if value is None:
        return na
    try:
        return format(float(value), spec)
    except (TypeError, ValueError):
        return na


def _stat_cell(stats):
    return "{}/{}/{}/{}".format(
        _fmt(stats["avg"]), _fmt(stats["p95"]), _fmt(stats["p99"]), _fmt(stats["max"])
    )


def _md_table(headers, rows):
    lines = [
        "| " + " | ".join(headers) + " |",
        "|" + "|".join(" --- " for _ in headers) + "|",
    ]
    for row in rows:
        lines.append("| " + " | ".join(str(c) for c in row) + " |")
    return lines


def render_markdown(report):
    phases = report["phases"]
    budget = report["budget"]
    diag = report["diagnosis"]
    lines = []
    lines.append("# ReZE Native Stress Test — Telemetry Report")
    lines.append("")
    lines.append("- Log: `{}`".format(report["log"]))
    lines.append("- `[ReZE-JS ERROR]` lines: **{}**".format(report["jsErrorCount"]))
    lines.append("- Malformed perf JSON lines skipped: {}".format(report["malformedLines"]))
    lines.append("- HLDS `stats` samples parsed: {}".format(report["statsSampleCount"]))
    lines.append("- Diagnosis status: **{}**".format(diag["status"].upper()))
    lines.append("")

    lines.append("## Phase comparison")
    lines.append("")
    headers = [
        "Phase", "Frames", "Engine FPS (avg)", "HLDS stats FPS (avg)", "HLDS Players",
        "Frame Wall avg/p95/p99/max (ms)", "JS avg/p95/p99/max (ms)", "JS % of Wall",
        "Lasers p99/max (ms)", "JS Heap MB", "Watchdogs",
    ]
    rows = []
    for p in phases:
        rows.append([
            p["tag"],
            p["frames"],
            _fmt(p["engineFps"], ".1f"),
            _fmt(p["statsFpsAvg"], ".1f"),
            _fmt(p["statsPlayersMax"], ".0f"),
            _stat_cell(p["wall"]),
            _stat_cell(p["js"]),
            _fmt(p["jsPctOfWall"], ".1f"),
            "{}/{}".format(_fmt(p["lasers"]["p99"]), _fmt(p["lasers"]["max"])),
            _fmt(p["heapMB"], ".1f"),
            p["watchdogTrips"],
        ])
    lines.extend(_md_table(headers, rows))
    lines.append("")

    if report["proc"]:
        proc = report["proc"]
        lines.append("## OS process (/proc sampler)")
        lines.append("")
        lines.extend(_md_table(
            ["Samples", "Duration (s)", "PID(s)", "CPU % avg", "CPU % max",
             "RSS MB avg", "RSS MB max", "Threads max", "Threads last"],
            [[
                proc["samples"], _fmt(proc["durationSec"], ".0f"),
                ",".join(str(p) for p in proc["pids"]),
                _fmt(proc["cpuPctAvg"]), _fmt(proc["cpuPctMax"]),
                _fmt(proc["rssMbAvg"], ".1f"), _fmt(proc["rssMbMax"], ".1f"),
                proc["threadsMax"], proc["threadsLast"],
            ]],
        ))
        lines.append("")

    lines.append("## Frame spike buckets per phase")
    lines.append("")
    bucket_headers = ["Phase"] + [
        "wall >{}ms".format(t) for t in WALL_BUCKET_MS
    ] + [
        "JS >{}ms".format(t) for t in JS_BUCKET_MS
    ]
    bucket_rows = []
    for p in phases:
        row = [p["tag"]]
        row += [_bucket_count(p["buckets"], "wall", t) for t in WALL_BUCKET_MS]
        row += [_bucket_count(p["buckets"], "js", t) for t in JS_BUCKET_MS]
        bucket_rows.append(row)
    lines.extend(_md_table(bucket_headers, bucket_rows))
    lines.append("")

    lines.append("## Top 15 JS events by totalMs (phases: {})".format(
        ", ".join(diag["heaviestPhaseTags"]) or "n/a"))
    lines.append("")
    lines.extend(_md_table(
        ["Event", "Calls", "totalMs", "avgMs", "p95Ms", "p99Ms", "maxMs"],
        [[e["name"], e["calls"], _fmt(e["totalMs"], ".1f"), _fmt(e["avgMs"]),
          _fmt(e["p95Ms"]), _fmt(e["p99Ms"]), _fmt(e["maxMs"])]
         for e in report["topEventsByTotalMs"]],
    ))
    lines.append("")

    lines.append("## Top 10 JS events by p99Ms spike")
    lines.append("")
    lines.extend(_md_table(
        ["Event", "Calls", "totalMs", "avgMs", "p99Ms", "maxMs"],
        [[e["name"], e["calls"], _fmt(e["totalMs"], ".1f"), _fmt(e["avgMs"]),
          _fmt(e["p99Ms"]), _fmt(e["maxMs"])]
         for e in report["topEventsByP99Ms"]],
    ))
    lines.append("")

    lines.append("## Top reze.perf probes by totalMs")
    lines.append("")
    lines.extend(_md_table(
        ["Probe", "Calls", "totalMs", "avgMs", "p95Ms", "p99Ms", "maxMs"],
        [[p["name"], p["calls"], _fmt(p["totalMs"], ".1f"), _fmt(p["avgMs"]),
          _fmt(p["p95Ms"]), _fmt(p["p99Ms"]), _fmt(p["maxMs"])]
         for p in report["topProbes"]],
    ))
    lines.append("")

    lines.append("## Bottleneck diagnosis")
    lines.append("")
    lines.append("- Status: **{}**".format(diag["status"].upper()))
    lines.append("- Budget: JS avg limit {} ms (worst active phase `{}`: {} ms) — {}".format(
        _fmt(budget["maxJsAvgMs"], ".2f"), budget["worstJsAvgPhase"],
        _fmt(budget["worstJsAvgMs"]), "EXCEEDED" if budget["jsAvgExceeded"] else "ok"))
    lines.append("- Budget: JS p99 limit {} ms (worst active phase `{}`: {} ms) — {}".format(
        _fmt(budget["maxJsP99Ms"], ".2f"), budget["worstJsP99Phase"],
        _fmt(budget["worstJsP99Ms"]), "EXCEEDED" if budget["jsP99Exceeded"] else "ok"))
    lines.append("- `[ReZE-JS ERROR]` count: {} — {}".format(
        budget["jsErrorCount"], "FAIL" if budget["jsErrorCount"] > 0 else "ok"))
    lines.append("- Watchdog trips: {} — {}".format(
        budget["watchdogTripsTotal"], "FAIL" if budget["watchdogTripsTotal"] > 0 else "ok"))
    if diag["findings"]:
        lines.append("- Findings:")
        for f in diag["findings"]:
            lines.append("  - " + f)
    else:
        lines.append("- Findings: none (no event/probe dominates JS time or spikes p99 >= 1.0ms)")
    lines.append("")
    if report.get("baseline"):
        lines.extend(render_baseline_diff(report["baseline"], markdown=True))
    return "\n".join(lines)


def render_stdout_summary(report):
    lines = []
    lines.append("=== ReZE stress telemetry summary ===")
    lines.append("log: {}".format(report["log"]))
    lines.append("[ReZE-JS ERROR] lines: {} | malformed perf lines: {} | stats samples: {}".format(
        report["jsErrorCount"], report["malformedLines"], report["statsSampleCount"]))
    header = (
        "{:<18} {:>7} {:>10} {:>10} {:>8} {:>24} {:>24} {:>8} {:>14} {:>9} {:>5}".format(
            "Phase", "Frames", "EngFPS", "statsFPS", "Players",
            "Wall avg/p95/p99/max", "JS avg/p95/p99/max", "JS%Wall",
            "Lasers p99/max", "HeapMB", "Wd"))
    lines.append(header)
    lines.append("-" * len(header))
    for p in report["phases"]:
        lines.append(
            "{:<18} {:>7} {:>10} {:>10} {:>8} {:>24} {:>24} {:>8} {:>14} {:>9} {:>5}".format(
                p["tag"], p["frames"],
                _fmt(p["engineFps"], ".1f"), _fmt(p["statsFpsAvg"], ".1f"),
                _fmt(p["statsPlayersMax"], ".0f"),
                _stat_cell(p["wall"]), _stat_cell(p["js"]),
                _fmt(p["jsPctOfWall"], ".1f"),
                "{}/{}".format(_fmt(p["lasers"]["p99"]), _fmt(p["lasers"]["max"])),
                _fmt(p["heapMB"], ".1f"), p["watchdogTrips"]))
    if report["proc"]:
        proc = report["proc"]
        lines.append("")
        lines.append("OS process: samples={} duration={:.0f}s pids={} cpu% avg={:.1f} max={:.1f} "
                     "rssMB avg={:.1f} max={:.1f} threads max={}".format(
                         proc["samples"], proc["durationSec"],
                         ",".join(str(x) for x in proc["pids"]),
                         proc["cpuPctAvg"], proc["cpuPctMax"],
                         proc["rssMbAvg"], proc["rssMbMax"], proc["threadsMax"]))
    budget = report["budget"]
    diag = report["diagnosis"]
    lines.append("")
    lines.append("Diagnosis: {} | worst active phase JS avg {:.3f} ms (limit {:.2f}) "
                 "p99 {:.3f} ms (limit {:.2f}) | JS errors {} | watchdogs {}".format(
                     diag["status"].upper(),
                     budget["worstJsAvgMs"], budget["maxJsAvgMs"],
                     budget["worstJsP99Ms"], budget["maxJsP99Ms"],
                     budget["jsErrorCount"], budget["watchdogTripsTotal"]))
    for f in diag["findings"]:
        lines.append("  finding: " + f)
    if budget["failOnBudget"]:
        lines.append("Budget enforcement (--fail-on-budget): {}".format(
            "FAILED" if budget["failed"] else "ok"))
    if report.get("baseline"):
        lines.extend(render_baseline_diff(report["baseline"], markdown=False))
    return "\n".join(lines)

#!/usr/bin/env python3
"""ReZE Native stress-test telemetry analyzer.

Parses the captured HLDS stdout of tests/reze_stress_32p.scenario and produces
a phase-by-phase performance report (stdout summary, optional Markdown report,
optional JSON summary) plus an automated bottleneck diagnosis with pass/warn/fail
budget status.

Log grammar (emitted by reze_js_perf_reset / reze_js_perf_dump <tag>):

    REZE_PERF_BEGIN:<tag>
    REZE_PERF_SUMMARY:{...json...}      wall/js/lasers stats + buckets + memory + vm
    REZE_PERF_EVENT:{...json...}        per-event breakdown (repeatable)
    REZE_PERF_PROBE:{...json...}        per-reze.perf probe breakdown (repeatable)
    REZE_PERF_END:<tag>

Also extracted from the same log:

  - HLDS `stats` console rows: a header line matching
    "CPU  In  Out  Uptime  Users  FPS  Players" followed by one numeric row
    (cpu, net_in, net_out, uptime, users, fps, players). Each sample is
    associated with the active phase block (or the upcoming phase if seen
    before the next REZE_PERF_BEGIN).
  - Count of "[ReZE-JS ERROR]" lines.
  - Optional OS /proc sampler CSV (--proc-csv):
    timestamp_sec,pid,cpu_pct,rss_mb,threads

Exit status is non-zero ONLY when --fail-on-budget is given AND at least one of:
  - [ReZE-JS ERROR] count > 0
  - any phase watchdogTrips > 0
  - the worst active phase exceeds --max-js-avg-ms / --max-js-p99-ms
"""

import argparse
import json
import math
import os
import re
import sys
from collections import OrderedDict

# ---------------------------------------------------------------------------
# Log line grammar
# ---------------------------------------------------------------------------

RE_PERF_BEGIN = re.compile(r"REZE_PERF_BEGIN:([^\s]+)")
RE_PERF_END = re.compile(r"REZE_PERF_END:([^\s]+)")
RE_PERF_SUMMARY = re.compile(r"REZE_PERF_SUMMARY:(\s*\{)")
RE_PERF_BUCKETS = re.compile(r"REZE_PERF_BUCKETS:(\s*\{)")
RE_PERF_EVENT = re.compile(r"REZE_PERF_EVENT:(\s*\{)")
RE_PERF_PROBE = re.compile(r"REZE_PERF_PROBE:(\s*\{)")

# HLDS `stats` header + the single numeric row that follows it.
RE_STATS_HEADER = re.compile(r"CPU\s+In\s+Out\s+Uptime\s+Users\s+FPS\s+Players")
RE_STATS_ROW = re.compile(
    r"^\s*([0-9]+(?:\.[0-9]+)?)\s+"      # cpu
    r"([0-9]+(?:\.[0-9]+)?)\s+"          # net in
    r"([0-9]+(?:\.[0-9]+)?)\s+"          # net out
    r"([0-9]+(?:\.[0-9]+)?)\s+"          # uptime
    r"([0-9]+(?:\.[0-9]+)?)\s+"          # users
    r"([0-9]+(?:\.[0-9]+)?)\s+"          # fps
    r"([0-9]+(?:\.[0-9]+)?)\s*$"         # players
)

RE_JS_ERROR = re.compile(r"\[ReZE-JS ERROR\]")

RE_PROC_HEADER = re.compile(r"^timestamp_sec\s*,", re.IGNORECASE)
RE_PROC_ROW = re.compile(
    r"^\s*([0-9]+(?:\.[0-9]+)?)\s*,\s*([0-9]+)\s*,\s*([0-9]+(?:\.[0-9]+)?)\s*,"
    r"\s*([0-9]+(?:\.[0-9]+)?)\s*,\s*([0-9]+)\s*$"
)

# Canonical spike-bucket thresholds (ms).
WALL_BUCKET_MS = (1.5, 2.0, 5.0, 10.0)
JS_BUCKET_MS = (0.25, 0.5, 1.0, 2.0, 5.0)

_DECODER = json.JSONDecoder()


# ---------------------------------------------------------------------------
# Small numeric helpers
# ---------------------------------------------------------------------------

def percentile(values, pct):
    """Percentile with linear interpolation (numpy 'linear' method)."""
    vals = sorted(float(v) for v in values)
    n = len(vals)
    if n == 0:
        return 0.0
    if n == 1:
        return vals[0]
    k = (n - 1) * (pct / 100.0)
    lo = int(math.floor(k))
    hi = int(math.ceil(k))
    if lo == hi:
        return vals[lo]
    return vals[lo] + (vals[hi] - vals[lo]) * (k - lo)


def stat_block(values):
    """avg/p95/p99/max (+min/total) for a raw sample list."""
    vals = [float(v) for v in values]
    if not vals:
        return {"avg": 0.0, "p50": 0.0, "p95": 0.0, "p99": 0.0, "max": 0.0, "min": 0.0, "total": 0.0, "count": 0}
    return {
        "avg": sum(vals) / len(vals),
        "p50": percentile(vals, 50),
        "p95": percentile(vals, 95),
        "p99": percentile(vals, 99),
        "max": max(vals),
        "min": min(vals),
        "total": sum(vals),
        "count": len(vals),
    }


def _as_float(value, default=0.0):
    try:
        if value is None:
            return default
        return float(value)
    except (TypeError, ValueError):
        return default


def _first_key(mapping, *names, default=None):
    lowered = {str(k).lower(): k for k in mapping.keys()}
    for name in names:
        key = lowered.get(name.lower())
        if key is not None and mapping.get(key) is not None:
            return mapping.get(key)
    return default


def _parse_json_object(line, marker_match):
    """Extract the JSON object starting at the marker's '{'.

    Tolerates trailing junk after the object and returns None on malformed JSON.
    """
    start = marker_match.end() - 1  # position of '{'
    text = line[start:]
    try:
        obj, _end = _DECODER.raw_decode(text)
    except ValueError:
        return None
    return obj if isinstance(obj, dict) else None


# ---------------------------------------------------------------------------
# Summary / event / probe normalization (resilient to schema drift)
# ---------------------------------------------------------------------------

def _normalize_stat_group(value):
    """Normalize a wall/js/lasers group to {avg,p95,p99,max,total,count}.

    Accepts: a dict with avg/p95/p99/max keys, a dict with a samples list,
    or a plain list of numbers.
    """
    if value is None:
        return stat_block([])
    if isinstance(value, (list, tuple)):
        return stat_block(value)
    if isinstance(value, dict):
        samples = _first_key(value, "samples", "values", "data")
        if isinstance(samples, (list, tuple)) and samples:
            return stat_block(samples)
        avg = _first_key(value, "avg", "mean", "average")
        if avg is not None or "p99" in {str(k).lower() for k in value}:
            return {
                "avg": _as_float(_first_key(value, "avg", "mean", "average")),
                "p50": _as_float(_first_key(value, "p50", "p50ms", "p_50")),
                "p95": _as_float(_first_key(value, "p95", "p95ms", "p_95")),
                "p99": _as_float(_first_key(value, "p99", "p99ms", "p_99")),
                "max": _as_float(_first_key(value, "max", "peak")),
                "min": _as_float(_first_key(value, "min")),
                "total": _as_float(_first_key(value, "total", "sum")),
                "count": int(_as_float(_first_key(value, "count", "n", "calls"))),
            }
        # Unknown shape: treat numeric values as samples.
        nums = [v for v in value.values() if isinstance(v, (int, float))]
        if nums:
            return stat_block(nums)
    if isinstance(value, (int, float)):
        return stat_block([value])
    return stat_block([])


def _normalize_buckets(value):
    """Normalize a buckets dict to {(kind, threshold_ms): count}."""
    out = {}
    if not isinstance(value, dict):
        return out
    for key, count in value.items():
        k = str(key).lower().replace(" ", "")
        # C++ js_host.cpp spells decimal thresholds with an underscore: "wallOver1_5ms" == 1.5ms
        k = re.sub(r"([0-9])_([0-9])", r"\1.\2", k)
        k = k.replace("_", "")
        kind = None
        if "wall" in k or "frame" in k:
            kind = "wall"
        elif "js" in k:
            kind = "js"
        if kind is None:
            continue
        m = re.search(r"([0-9]+(?:\.[0-9]+)?)", k)
        if not m:
            continue
        try:
            thr = round(float(m.group(1)), 3)
            out[(kind, thr)] = out.get((kind, thr), 0) + int(_as_float(count))
        except (TypeError, ValueError):
            continue
    return out


def _merge_buckets_into(dst, src):
    for key, count in src.items():
        dst[key] = dst.get(key, 0) + count


def _bucket_count(buckets, kind, threshold):
    thr = round(float(threshold), 3)
    if (kind, thr) in buckets:
        return buckets[(kind, thr)]
    for (k, t), count in buckets.items():
        if k == kind and abs(t - thr) < 0.001:
            return count
    return 0


def _count_buckets_from_samples(samples, kind_thresholds):
    out = {}
    for kind, thresholds in kind_thresholds:
        for thr in thresholds:
            out[(kind, round(float(thr), 3))] = sum(
                1 for s in samples if float(s) > thr
            )
    return out


def normalize_summary(tag, raw):
    """Normalize a REZE_PERF_SUMMARY payload into a canonical phase summary.

    Supports both the js_host.cpp schema (nested "frames" object with
    wallAvgMs/jsAvgMs/... plus "windowSec" and byte-based "memory") and the
    older flat/mock schema (top-level wallMs/jsMs/... + durationMs + heapMB).
    """
    if not isinstance(raw, dict):
        raw = {}

    frames_raw = _first_key(raw, "frames", "framecount", "numframes", "n")
    frames_obj = frames_raw if isinstance(frames_raw, dict) else None
    if frames_obj is not None:
        frames = int(_as_float(_first_key(frames_obj, "count", "frames", "n")))
    else:
        frames = int(_as_float(frames_raw))

    duration_ms = _as_float(_first_key(raw, "durationms", "duration", "wallclockms"))
    if duration_ms == 0.0:
        window_sec = _first_key(raw, "windowsec", "window")
        if window_sec is not None:
            duration_ms = _as_float(window_sec) * 1000.0

    if frames_obj is not None:
        # js_host.cpp nested frames object.
        wall = _normalize_stat_group({
            "avg": frames_obj.get("wallAvgMs"),
            "p50": frames_obj.get("wallP50Ms"),
            "p95": frames_obj.get("wallP95Ms"),
            "p99": frames_obj.get("wallP99Ms"),
            "max": frames_obj.get("wallMaxMs"),
        })
        js = _normalize_stat_group({
            "avg": frames_obj.get("jsAvgMs"),
            "p50": frames_obj.get("jsP50Ms"),
            "p95": frames_obj.get("jsP95Ms"),
            "p99": frames_obj.get("jsP99Ms"),
            "max": frames_obj.get("jsMaxMs"),
        })
        lasers = _normalize_stat_group({
            "avg": frames_obj.get("lasersAvgMs"),
            "p99": frames_obj.get("lasersP99Ms"),
            "max": frames_obj.get("lasersMaxMs"),
        })
        start_frame = _normalize_stat_group({
            "avg": frames_obj.get("startFrameAvgMs"),
            "p99": frames_obj.get("startFrameP99Ms"),
        })
        js_pct_override = frames_obj.get("jsSharePct")
        engine_fps = _first_key(frames_obj, "avgfps", "fps")
    else:
        wall = _normalize_stat_group(
            _first_key(raw, "wallms", "wall", "framems", "frame", "frametime")
        )
        js = _normalize_stat_group(_first_key(raw, "jsms", "js", "jstime", "jscost"))
        lasers = _normalize_stat_group(_first_key(raw, "lasers", "laser"))
        start_frame = _normalize_stat_group(
            _first_key(raw, "startframe", "startframems")
        )
        js_pct_override = None
        engine_fps = _first_key(raw, "enginefps", "fps")

    wall_samples = _first_key(raw, "wallsamples", "framesamples", "wallsamplesms")
    js_samples = _first_key(raw, "jssamples", "jssamplesms")
    if isinstance(wall_samples, (list, tuple)) and wall_samples:
        wall = stat_block(wall_samples)
    if isinstance(js_samples, (list, tuple)) and js_samples:
        js = stat_block(js_samples)

    buckets = _normalize_buckets(
        _first_key(raw, "buckets", "spikes", "spikebuckets", default={})
    )
    if isinstance(wall_samples, (list, tuple)) and wall_samples:
        for key, count in _count_buckets_from_samples(
            wall_samples, [("wall", WALL_BUCKET_MS)]
        ).items():
            buckets[key] = max(buckets.get(key, 0), count)
    if isinstance(js_samples, (list, tuple)) and js_samples:
        for key, count in _count_buckets_from_samples(
            js_samples, [("js", JS_BUCKET_MS)]
        ).items():
            buckets[key] = max(buckets.get(key, 0), count)

    mem = _first_key(raw, "memory", "mem", default={})
    if not isinstance(mem, dict):
        mem = {}
    heap_mb = _first_key(mem, "heapmb", "heap_mb", "heap")
    if heap_mb is None:
        heap_mb = _first_key(raw, "heapmb", "heap_mb")
    if heap_mb is not None:
        heap_mb = _as_float(heap_mb)
    else:
        # Byte-based fields (js_host.cpp memory block): heapBytes, then
        # usedBytes, then mallocBytes, converted to MB.
        heap_bytes = _first_key(mem, "heapbytes", "heap_bytes")
        if heap_bytes is None:
            heap_bytes = _first_key(mem, "usedbytes", "used_bytes")
        if heap_bytes is None:
            heap_bytes = _first_key(mem, "mallocbytes", "malloc_bytes")
        heap_mb = _as_float(heap_bytes) / (1024.0 * 1024.0) if heap_bytes is not None else 0.0

    vm = _first_key(raw, "vm", "quickjs", "runtime", default={})
    if not isinstance(vm, dict):
        vm = {}
    watchdogs = _first_key(
        vm, "watchdogtrips", "watchdog_trips", "watchdogs", "watchdog"
    )
    if watchdogs is None:
        watchdogs = _first_key(raw, "watchdogtrips", "watchdog_trips", "watchdogs")
    watchdogs = int(_as_float(watchdogs))

    if engine_fps is None and frames > 0 and duration_ms > 0:
        engine_fps = frames / (duration_ms / 1000.0)

    js_total = js["total"] if js["total"] > 0 else js["avg"] * frames
    if js_pct_override is not None:
        js_pct = _as_float(js_pct_override)
    else:
        js_pct = (js["avg"] / wall["avg"] * 100.0) if wall["avg"] > 0 else 0.0

    return {
        "tag": tag,
        "frames": frames,
        "durationMs": duration_ms,
        "engineFps": _as_float(engine_fps) if engine_fps is not None else None,
        "wall": wall,
        "js": js,
        "jsTotalMs": js_total,
        "jsPctOfWall": js_pct,
        "lasers": lasers,
        "startFrame": start_frame,
        "buckets": buckets,
        "heapMB": heap_mb,
        "watchdogTrips": watchdogs,
        "vm": vm,
    }


def _normalize_timed_entry(raw, fallback_name):
    """Normalize a REZE_PERF_EVENT / REZE_PERF_PROBE payload."""
    if not isinstance(raw, dict):
        return None
    name = _first_key(raw, "name", "event", "label", "id", "probe")
    if name is None:
        name = fallback_name
    calls = int(_as_float(_first_key(raw, "calls", "count", "n")))
    total = _as_float(_first_key(raw, "totalms", "total", "sum", "ms"))
    avg = _first_key(raw, "avgms", "avg", "mean")
    if avg is None:
        avg = (total / calls) if calls > 0 else 0.0
    return {
        "name": str(name),
        "calls": calls,
        "totalMs": total,
        "avgMs": _as_float(avg),
        "p95Ms": _as_float(_first_key(raw, "p95ms", "p95")),
        "p99Ms": _as_float(_first_key(raw, "p99ms", "p99")),
        "maxMs": _as_float(_first_key(raw, "maxms", "max", "peak")),
    }


def merge_entries(entries):
    """Merge same-named entries (sum calls/totalMs, max of percentiles)."""
    merged = OrderedDict()
    for e in entries:
        if e is None:
            continue
        key = e["name"]
        if key in merged:
            m = merged[key]
            m["calls"] += e["calls"]
            m["totalMs"] += e["totalMs"]
            m["p95Ms"] = max(m["p95Ms"], e["p95Ms"])
            m["p99Ms"] = max(m["p99Ms"], e["p99Ms"])
            m["maxMs"] = max(m["maxMs"], e["maxMs"])
            m["avgMs"] = (m["totalMs"] / m["calls"]) if m["calls"] > 0 else 0.0
        else:
            merged[key] = dict(e)
    return list(merged.values())


# ---------------------------------------------------------------------------
# Log parsing
# ---------------------------------------------------------------------------

def parse_log(path):
    """Parse a captured HLDS stdout log.

    Returns a dict with phases (OrderedDict tag -> phase data), jsErrorCount,
    malformedLines and statsSampleCount.
    """
    phases = OrderedDict()
    js_errors = 0
    malformed = 0
    current_tag = None
    pending_stats = []
    stats_samples = 0
    expect_stats_row = False

    def get_phase(tag):
        if tag not in phases:
            phases[tag] = {
                "tag": tag,
                "summary": None,
                "events": [],
                "probes": [],
                "stats": [],
                "pending_buckets": {},
                "beginSeen": False,
                "endSeen": False,
            }
        return phases[tag]

    with open(path, "r", encoding="utf-8", errors="replace") as fh:
        for line in fh:
            line = line.rstrip("\r\n")

            if RE_JS_ERROR.search(line):
                js_errors += 1

            m = RE_PERF_BEGIN.search(line)
            if m:
                current_tag = m.group(1)
                ph = get_phase(current_tag)
                ph["beginSeen"] = True
                if pending_stats:
                    ph["stats"].extend(pending_stats)
                    pending_stats = []
                expect_stats_row = False
                continue

            m = RE_PERF_END.search(line)
            if m:
                tag = m.group(1)
                ph = get_phase(tag)
                ph["endSeen"] = True
                if current_tag == tag:
                    current_tag = None
                expect_stats_row = False
                continue

            if current_tag is not None:
                ph = get_phase(current_tag)
                m = RE_PERF_SUMMARY.search(line)
                if m:
                    obj = _parse_json_object(line, m)
                    if obj is None:
                        malformed += 1
                    else:
                        ph["summary"] = normalize_summary(current_tag, obj)
                    expect_stats_row = False
                    continue
                m = RE_PERF_BUCKETS.search(line)
                if m:
                    obj = _parse_json_object(line, m)
                    if obj is None:
                        malformed += 1
                    else:
                        # Accumulate centrally; merged into the summary exactly
                        # once in the final loop (works whether BUCKETS arrives
                        # before or after SUMMARY).
                        _merge_buckets_into(ph["pending_buckets"], _normalize_buckets(obj))
                    expect_stats_row = False
                    continue
                m = RE_PERF_EVENT.search(line)
                if m:
                    obj = _parse_json_object(line, m)
                    if obj is None:
                        malformed += 1
                    else:
                        entry = _normalize_timed_entry(obj, "event")
                        if entry is not None:
                            ph["events"].append(entry)
                    expect_stats_row = False
                    continue
                m = RE_PERF_PROBE.search(line)
                if m:
                    obj = _parse_json_object(line, m)
                    if obj is None:
                        malformed += 1
                    else:
                        entry = _normalize_timed_entry(obj, "probe")
                        if entry is not None:
                            ph["probes"].append(entry)
                    expect_stats_row = False
                    continue

            if RE_STATS_HEADER.search(line):
                expect_stats_row = True
                continue

            if expect_stats_row:
                expect_stats_row = False
                m = RE_STATS_ROW.match(line)
                if m:
                    sample = {
                        "cpu": float(m.group(1)),
                        "netIn": float(m.group(2)),
                        "netOut": float(m.group(3)),
                        "uptime": float(m.group(4)),
                        "users": int(float(m.group(5))),
                        "fps": float(m.group(6)),
                        "players": int(float(m.group(7))),
                    }
                    stats_samples += 1
                    if current_tag is not None:
                        get_phase(current_tag)["stats"].append(sample)
                    else:
                        pending_stats.append(sample)

    # Normalize phases that only saw a SUMMARY without BEGIN (defensive).
    result_phases = OrderedDict()
    for tag, ph in phases.items():
        summary = ph["summary"]
        if summary is None:
            summary = normalize_summary(tag, {})
        if ph["pending_buckets"]:
            _merge_buckets_into(summary["buckets"], ph["pending_buckets"])
        summary["statsSamples"] = ph["stats"]
        if ph["stats"]:
            summary["statsFpsAvg"] = sum(s["fps"] for s in ph["stats"]) / len(ph["stats"])
            summary["statsFpsMin"] = min(s["fps"] for s in ph["stats"])
            summary["statsPlayersMax"] = max(
                (s["players"] if s["players"] > 0 else s["users"]) for s in ph["stats"]
            )
            summary["statsPlayersAvg"] = (
                sum((s["players"] if s["players"] > 0 else s["users"]) for s in ph["stats"]) / len(ph["stats"])
            )
        else:
            summary["statsFpsAvg"] = None
            summary["statsFpsMin"] = None
            summary["statsPlayersMax"] = None
            summary["statsPlayersAvg"] = None
        summary["events"] = ph["events"]
        summary["probes"] = ph["probes"]
        summary["beginSeen"] = ph["beginSeen"]
        summary["endSeen"] = ph["endSeen"]
        result_phases[tag] = summary

    return {
        "path": path,
        "phases": result_phases,
        "jsErrorCount": js_errors,
        "malformedLines": malformed,
        "statsSampleCount": stats_samples,
    }


def parse_proc_csv(path):
    """Parse the optional /proc sampler CSV. Returns None if missing/invalid."""
    if not path or not os.path.isfile(path):
        return None
    rows = []
    with open(path, "r", encoding="utf-8", errors="replace") as fh:
        for line in fh:
            line = line.strip()
            if not line or RE_PROC_HEADER.match(line):
                continue
            m = RE_PROC_ROW.match(line)
            if not m:
                continue
            rows.append({
                "ts": float(m.group(1)),
                "pid": int(m.group(2)),
                "cpuPct": float(m.group(3)),
                "rssMB": float(m.group(4)),
                "threads": int(m.group(5)),
            })
    if not rows:
        return None
    cpus = [r["cpuPct"] for r in rows]
    rss = [r["rssMB"] for r in rows]
    threads = [r["threads"] for r in rows]
    duration = rows[-1]["ts"] - rows[0]["ts"]
    return {
        "samples": len(rows),
        "pids": sorted({r["pid"] for r in rows}),
        "durationSec": duration,
        "cpuPctAvg": sum(cpus) / len(cpus),
        "cpuPctMax": max(cpus),
        "rssMbAvg": sum(rss) / len(rss),
        "rssMbMax": max(rss),
        "threadsMax": max(threads),
        "threadsLast": threads[-1],
    }


# ---------------------------------------------------------------------------
# Report building
# ---------------------------------------------------------------------------

def _heaviest_phase_tags(phases):
    """Tags whose events/probes feed the 'Top JS' tables.

    Prefers the combat phases (bots_30p_combat / bots_30p_mayhem); falls back
    to the single phase with the highest total JS time.
    """
    combat = [t for t in phases if ("combat" in t or "mayhem" in t)]
    if combat:
        return combat
    if not phases:
        return []
    heaviest = max(phases.values(), key=lambda p: p["jsTotalMs"])
    return [heaviest["tag"]]


def _active_phases(phases):
    """Phases with bots/load (i.e. not the idle baseline)."""
    active = [p for p in phases.values() if not p["tag"].startswith("idle")]
    return active if active else list(phases.values())


def build_report(parsed, proc, args):
    phases = parsed["phases"]
    report_tags = _heaviest_phase_tags(phases)

    events = merge_entries(
        e for tag in report_tags for e in phases[tag]["events"]
    )
    probes = merge_entries(
        p for tag in report_tags for p in phases[tag]["probes"]
    )
    top_events_total = sorted(events, key=lambda e: e["totalMs"], reverse=True)[:15]
    top_events_p99 = sorted(events, key=lambda e: e["p99Ms"], reverse=True)[:10]
    top_probes = sorted(probes, key=lambda p: p["totalMs"], reverse=True)[:15]

    total_event_ms = sum(e["totalMs"] for e in events) or 0.0
    total_probe_ms = sum(p["totalMs"] for p in probes) or 0.0

    findings = []
    for e in top_events_total:
        share = (e["totalMs"] / total_event_ms * 100.0) if total_event_ms > 0 else 0.0
        if share >= 10.0 or e["p99Ms"] >= 1.0:
            reasons = []
            if share >= 10.0:
                reasons.append("{:.1f}% of JS event time".format(share))
            if e["p99Ms"] >= 1.0:
                reasons.append("p99Ms {:.2f} >= 1.0ms".format(e["p99Ms"]))
            findings.append(
                "EVENT {} — {} (totalMs={:.1f}, p99Ms={:.2f}, maxMs={:.2f})".format(
                    e["name"], ", ".join(reasons), e["totalMs"], e["p99Ms"], e["maxMs"]
                )
            )
    for p in top_probes:
        share = (p["totalMs"] / total_probe_ms * 100.0) if total_probe_ms > 0 else 0.0
        if share >= 10.0 or p["p99Ms"] >= 1.0:
            reasons = []
            if share >= 10.0:
                reasons.append("{:.1f}% of probe time".format(share))
            if p["p99Ms"] >= 1.0:
                reasons.append("p99Ms {:.2f} >= 1.0ms".format(p["p99Ms"]))
            findings.append(
                "PROBE {} — {} (calls={}, totalMs={:.1f}, p99Ms={:.2f})".format(
                    p["name"], ", ".join(reasons), p["calls"], p["totalMs"], p["p99Ms"]
                )
            )

    active = _active_phases(phases)
    worst_avg = max(active, key=lambda p: p["js"]["avg"]) if active else None
    worst_p99 = max(active, key=lambda p: p["js"]["p99"]) if active else None
    js_avg_exceeded = (
        worst_avg is not None and worst_avg["js"]["avg"] > args.max_js_avg_ms
    )
    js_p99_exceeded = (
        worst_p99 is not None and worst_p99["js"]["p99"] > args.max_js_p99_ms
    )
    watchdog_total = sum(p["watchdogTrips"] for p in phases.values())
    js_errors = parsed["jsErrorCount"]

    budget_failed = (
        js_errors > 0 or watchdog_total > 0 or js_avg_exceeded or js_p99_exceeded
    )
    if js_errors > 0 or watchdog_total > 0 or js_avg_exceeded or js_p99_exceeded:
        status = "fail"
    elif findings:
        status = "warn"
    else:
        status = "pass"

    budget = {
        "maxJsAvgMs": args.max_js_avg_ms,
        "maxJsP99Ms": args.max_js_p99_ms,
        "failOnBudget": bool(args.fail_on_budget),
        "jsErrorCount": js_errors,
        "watchdogTripsTotal": watchdog_total,
        "worstJsAvgPhase": worst_avg["tag"] if worst_avg else None,
        "worstJsAvgMs": worst_avg["js"]["avg"] if worst_avg else 0.0,
        "worstJsP99Phase": worst_p99["tag"] if worst_p99 else None,
        "worstJsP99Ms": worst_p99["js"]["p99"] if worst_p99 else 0.0,
        "jsAvgExceeded": js_avg_exceeded,
        "jsP99Exceeded": js_p99_exceeded,
        "failed": budget_failed,
    }

    diagnosis = {
        "status": status,
        "findings": findings,
        "heaviestPhaseTags": report_tags,
        "budget": budget,
    }

    return {
        "log": parsed["path"],
        "jsErrorCount": js_errors,
        "malformedLines": parsed["malformedLines"],
        "statsSampleCount": parsed["statsSampleCount"],
        "phases": list(phases.values()),
        "proc": proc,
        "topEventsByTotalMs": top_events_total,
        "topEventsByP99Ms": top_events_p99,
        "topProbes": top_probes,
        "diagnosis": diagnosis,
        "budget": budget,
    }


# ---------------------------------------------------------------------------
# Rendering
# ---------------------------------------------------------------------------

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
    return "\n".join(lines)


# ---------------------------------------------------------------------------
# CLI
# ---------------------------------------------------------------------------

def build_arg_parser():
    parser = argparse.ArgumentParser(
        description="Analyze a ReZE Native stress-test HLDS stdout log."
    )
    parser.add_argument("--log", required=True, help="Path to captured HLDS stdout log")
    parser.add_argument("--proc-csv", default=None,
                        help="Optional /proc sampler CSV (timestamp_sec,pid,cpu_pct,rss_mb,threads)")
    parser.add_argument("--markdown-out", default=None,
                        help="Write a full Markdown report to this path")
    parser.add_argument("--json-out", default=None,
                        help="Write a structured JSON summary to this path")
    parser.add_argument("--max-js-avg-ms", type=float, default=0.5,
                        help="Budget for worst active phase JS avg frame time (default 0.5)")
    parser.add_argument("--max-js-p99-ms", type=float, default=3.0,
                        help="Budget for worst active phase JS p99 frame time (default 3.0)")
    parser.add_argument("--fail-on-budget", action="store_true",
                        help="Exit non-zero when JS errors, watchdog trips, or JS budgets are exceeded")
    return parser


def main(argv=None):
    args = build_arg_parser().parse_args(argv)

    if not os.path.isfile(args.log):
        print("analyze_stress: log not found: {}".format(args.log), file=sys.stderr)
        return 2

    parsed = parse_log(args.log)
    proc = parse_proc_csv(args.proc_csv) if args.proc_csv else None
    if args.proc_csv and proc is None:
        print("analyze_stress: WARNING: no usable rows in --proc-csv {}".format(
            args.proc_csv), file=sys.stderr)

    report = build_report(parsed, proc, args)

    print(render_stdout_summary(report))

    if args.markdown_out:
        md = render_markdown(report)
        with open(args.markdown_out, "w", encoding="utf-8") as fh:
            fh.write(md)
        print("Markdown report written to {}".format(args.markdown_out))

    if args.json_out:
        serializable = dict(report)
        serializable["phases"] = [
            {k: v for k, v in p.items() if k != "buckets"} | {
                "buckets": {"{}>{}ms".format(kind, thr): count
                             for (kind, thr), count in p["buckets"].items()}
            }
            for p in report["phases"]
        ]
        with open(args.json_out, "w", encoding="utf-8") as fh:
            json.dump(serializable, fh, indent=2, default=str)
        print("JSON summary written to {}".format(args.json_out))

    if args.fail_on_budget and report["budget"]["failed"]:
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())

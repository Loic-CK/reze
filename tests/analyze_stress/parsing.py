"""Log and process-sample parsing for the ReZE stress analyzer."""

import json
import os
import re
from collections import OrderedDict

from .correlation import _normalize_timed_entry
from .metrics import _merge_buckets_into, _normalize_buckets, normalize_summary


RE_PERF_BEGIN = re.compile(r"REZE_PERF_BEGIN:([^\s]+)")
RE_PERF_END = re.compile(r"REZE_PERF_END:([^\s]+)")
RE_PERF_SUMMARY = re.compile(r"REZE_PERF_SUMMARY:(\s*\{)")
RE_PERF_BUCKETS = re.compile(r"REZE_PERF_BUCKETS:(\s*\{)")
RE_PERF_EVENT = re.compile(r"REZE_PERF_EVENT:(\s*\{)")
RE_PERF_PROBE = re.compile(r"REZE_PERF_PROBE:(\s*\{)")
RE_STATS_HEADER = re.compile(r"CPU\s+In\s+Out\s+Uptime\s+Users\s+FPS\s+Players")
RE_STATS_ROW = re.compile(
    r"^\s*([0-9]+(?:\.[0-9]+)?)\s+"
    r"([0-9]+(?:\.[0-9]+)?)\s+"
    r"([0-9]+(?:\.[0-9]+)?)\s+"
    r"([0-9]+(?:\.[0-9]+)?)\s+"
    r"([0-9]+(?:\.[0-9]+)?)\s+"
    r"([0-9]+(?:\.[0-9]+)?)\s+"
    r"([0-9]+(?:\.[0-9]+)?)\s*$"
)
RE_JS_ERROR = re.compile(r"\[ReZE-JS ERROR\]")
RE_PROC_HEADER = re.compile(r"^timestamp_sec\s*,", re.IGNORECASE)
RE_PROC_ROW = re.compile(
    r"^\s*([0-9]+(?:\.[0-9]+)?)\s*,\s*([0-9]+)\s*,\s*([0-9]+(?:\.[0-9]+)?)\s*,"
    r"\s*([0-9]+(?:\.[0-9]+)?)\s*,\s*([0-9]+)\s*$"
)

_DECODER = json.JSONDecoder()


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

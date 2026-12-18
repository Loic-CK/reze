"""Baseline snapshot serialization and delta-regression comparison."""

import json
import os


DEFAULT_MAX_REGRESSION_PCT = 15.0

# (baseline key, getter(phase_dict)) — higher values indicate regression.
PHASE_METRICS = (
    ("jsAvgMs", lambda p: float(p["js"]["avg"])),
    ("jsP95Ms", lambda p: float(p["js"]["p95"])),
    ("jsP99Ms", lambda p: float(p["js"]["p99"])),
    ("jsMaxMs", lambda p: float(p["js"]["max"])),
    ("wallAvgMs", lambda p: float(p["wall"]["avg"])),
    ("wallP99Ms", lambda p: float(p["wall"]["p99"])),
    ("heapMB", lambda p: float(p["heapMB"])),
)

COUNT_METRICS = (
    ("jsErrorCount", lambda src: int(src.get("jsErrorCount", 0))),
    ("watchdogTripsTotal", lambda src: int(src.get("watchdogTripsTotal", 0))),
)


def _extract_phase_snapshot(phase):
    """Extract normalized scalar metrics from either a report phase or baseline phase."""
    if not isinstance(phase, dict):
        return None
    if "jsAvgMs" in phase or "wallAvgMs" in phase:
        snap = {}
        for key, _getter in PHASE_METRICS:
            val = phase.get(key)
            if val is not None:
                snap[key] = float(val)
        snap["watchdogTrips"] = int(phase.get("watchdogTrips", 0))
        return snap
    # Full report phase dict (with nested js/wall dicts).
    snap = {}
    for key, getter in PHASE_METRICS:
        try:
            snap[key] = getter(phase)
        except (KeyError, TypeError, ValueError):
            continue
    snap["watchdogTrips"] = int(phase.get("watchdogTrips", 0))
    return snap


def build_baseline(report):
    """Build a compact JSON-serializable baseline snapshot from a report."""
    phases = {}
    for phase in report.get("phases", []):
        tag = phase.get("tag")
        if not tag:
            continue
        phases[tag] = _extract_phase_snapshot(phase)
    budget = report.get("budget") or {}
    return {
        "schemaVersion": 1,
        "jsErrorCount": int(report.get("jsErrorCount", 0)),
        "watchdogTripsTotal": int(budget.get("watchdogTripsTotal", 0)),
        "phases": phases,
    }


def load_baseline(path):
    """Load a baseline JSON file (either compact baseline or full --json-out report)."""
    if not path or not os.path.isfile(path):
        raise FileNotFoundError(f"baseline not found: {path}")
    with open(path, "r", encoding="utf-8") as fh:
        data = json.load(fh)
    if not isinstance(data, dict):
        raise ValueError("baseline JSON must be an object")

    raw_phases = data.get("phases")
    phases = {}
    if isinstance(raw_phases, dict):
        for tag, phase in raw_phases.items():
            snap = _extract_phase_snapshot(phase)
            if snap is not None:
                phases[str(tag)] = snap
    elif isinstance(raw_phases, list):
        for phase in raw_phases:
            if isinstance(phase, dict) and phase.get("tag"):
                snap = _extract_phase_snapshot(phase)
                if snap is not None:
                    phases[str(phase["tag"])] = snap
    else:
        raise ValueError("baseline JSON is missing 'phases'")

    budget = data.get("budget") if isinstance(data.get("budget"), dict) else {}
    wd_total = data.get("watchdogTripsTotal")
    if wd_total is None:
        wd_total = budget.get("watchdogTripsTotal")
    if wd_total is None:
        wd_total = sum(p.get("watchdogTrips", 0) for p in phases.values())
    return {
        "path": path,
        "jsErrorCount": int(data.get("jsErrorCount", budget.get("jsErrorCount", 0))),
        "watchdogTripsTotal": int(wd_total),
        "phases": phases,
    }


def compare_baseline(report, baseline, max_regression_pct=DEFAULT_MAX_REGRESSION_PCT):
    """Compare a report against a loaded baseline snapshot."""
    threshold = float(max_regression_pct)
    cur_phases = {
        p["tag"]: _extract_phase_snapshot(p)
        for p in report.get("phases", [])
        if p.get("tag")
    }
    base_phases = baseline.get("phases", {})
    cur_budget = report.get("budget") or {}
    cur_counts = {
        "jsErrorCount": int(report.get("jsErrorCount", 0)),
        "watchdogTripsTotal": int(cur_budget.get("watchdogTripsTotal", 0)),
    }

    deltas = []
    regressions = []
    missing_phases = []

    for metric, getter in COUNT_METRICS:
        base_val = getter(baseline)
        cur_val = getter(cur_counts)
        regressed = cur_val > base_val
        entry = {
            "scope": "global",
            "metric": metric,
            "baseline": base_val,
            "current": cur_val,
            "delta": cur_val - base_val,
            "deltaPct": None,
            "regressed": regressed,
        }
        deltas.append(entry)
        if regressed:
            regressions.append(entry)

    matched_phases = 0
    for tag, base_snap in base_phases.items():
        if tag not in cur_phases:
            missing_phases.append(tag)
            continue
        matched_phases += 1
        cur_snap = cur_phases[tag]
        for key, _getter in PHASE_METRICS:
            if key not in base_snap or key not in cur_snap:
                continue
            base_val = float(base_snap[key])
            cur_val = float(cur_snap[key])
            delta = cur_val - base_val
            if base_val <= 0.0:
                continue
            delta_pct = (delta / base_val) * 100.0
            regressed = delta_pct > threshold
            entry = {
                "scope": tag,
                "metric": key,
                "baseline": base_val,
                "current": cur_val,
                "delta": delta,
                "deltaPct": delta_pct,
                "regressed": regressed,
            }
            deltas.append(entry)
            if regressed:
                regressions.append(entry)

        base_wd = int(base_snap.get("watchdogTrips", 0))
        cur_wd = int(cur_snap.get("watchdogTrips", 0))
        if cur_wd > base_wd:
            entry = {
                "scope": tag,
                "metric": "watchdogTrips",
                "baseline": base_wd,
                "current": cur_wd,
                "delta": cur_wd - base_wd,
                "deltaPct": None,
                "regressed": True,
            }
            deltas.append(entry)
            regressions.append(entry)

    no_overlap = matched_phases == 0
    failed = bool(regressions) or no_overlap
    return {
        "baselinePath": baseline.get("path", ""),
        "maxRegressionPct": threshold,
        "matchedPhases": matched_phases,
        "missingPhases": missing_phases,
        "noOverlap": no_overlap,
        "deltas": deltas,
        "regressions": regressions,
        "failed": failed,
    }


def render_baseline_diff(comparison, markdown=False):
    """Render a concise baseline comparison diff block for stdout or Markdown."""
    if not comparison:
        return []
    status = "FAIL" if comparison["failed"] else "PASS"
    lines = []
    if markdown:
        lines.append("## Baseline comparison")
        lines.append("")
        lines.append(
            "- Baseline: `{}` (max regression: {:.1f}%) — **{}**".format(
                comparison["baselinePath"], comparison["maxRegressionPct"], status
            )
        )
        if comparison["noOverlap"]:
            lines.append("- No overlapping phases between baseline and current log.")
        if comparison["missingPhases"]:
            lines.append(
                "- Missing baseline phases: {}".format(
                    ", ".join(f"`{t}`" for t in comparison["missingPhases"])
                )
            )
        if comparison["regressions"]:
            lines.append("")
            lines.append("| Scope | Metric | Baseline | Current | Delta | Delta % |")
            lines.append("| --- | --- | --- | --- | --- | --- |")
            for r in comparison["regressions"]:
                pct = f"{r['deltaPct']:+.1f}%" if r["deltaPct"] is not None else "n/a"
                lines.append(
                    "| {} | {} | {:.3f} | {:.3f} | {:+.3f} | {} |".format(
                        r["scope"], r["metric"],
                        float(r["baseline"]), float(r["current"]),
                        float(r["delta"]), pct,
                    )
                )
        lines.append("")
        return lines

    lines.append("")
    lines.append(
        "Baseline comparison ({}): {} | matched={} missing={} regressions={} (limit {:.1f}%)".format(
            comparison["baselinePath"], status,
            comparison["matchedPhases"], len(comparison["missingPhases"]),
            len(comparison["regressions"]), comparison["maxRegressionPct"],
        )
    )
    if comparison["noOverlap"]:
        lines.append("  regression: no overlapping phases between baseline and current log")
    for r in comparison["regressions"]:
        if r["deltaPct"] is not None:
            lines.append(
                "  regression: {} {} {:.3f} -> {:.3f} ({:+.3f}, {:+.1f}% > {:.1f}%)".format(
                    r["scope"], r["metric"],
                    float(r["baseline"]), float(r["current"]),
                    float(r["delta"]), r["deltaPct"], comparison["maxRegressionPct"],
                )
            )
        else:
            lines.append(
                "  regression: {} {} {} -> {} ({:+d})".format(
                    r["scope"], r["metric"],
                    r["baseline"], r["current"], int(r["delta"]),
                )
            )
    return lines

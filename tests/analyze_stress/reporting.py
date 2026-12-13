from .correlation import merge_entries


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
    if not phases:
        findings.append(
            "No REZE_PERF phases parsed — the log is empty or unparsable; "
            "refusing to report a silent PASS"
        )

    # Diagnose the deduplicated union of the top-totalMs and top-p99Ms event
    # rankings so rare high-p99 spike events outside the top-15 totalMs list
    # are still surfaced as findings.
    event_candidates = list(top_events_total)
    seen_event_names = {e["name"] for e in event_candidates}
    for e in top_events_p99:
        if e["name"] not in seen_event_names:
            seen_event_names.add(e["name"])
            event_candidates.append(e)
    for e in event_candidates:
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
        not phases
        or js_errors > 0
        or watchdog_total > 0
        or js_avg_exceeded
        or js_p99_exceeded
    )
    if budget_failed:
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

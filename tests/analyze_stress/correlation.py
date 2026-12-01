from collections import OrderedDict

from .metrics import _as_float, _first_key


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

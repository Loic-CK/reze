import math
import re


# Canonical spike-bucket thresholds (ms).
WALL_BUCKET_MS = (1.5, 2.0, 5.0, 10.0)
JS_BUCKET_MS = (0.25, 0.5, 1.0, 2.0, 5.0)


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

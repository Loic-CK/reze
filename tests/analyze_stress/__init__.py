"""ReZE Native stress-test telemetry analyzer compatibility facade."""

import sys

from .baseline import (
    DEFAULT_MAX_REGRESSION_PCT,
    build_baseline,
    compare_baseline,
    load_baseline,
    render_baseline_diff,
)
from .cli import build_arg_parser, main
from .correlation import _normalize_timed_entry, merge_entries
from .metrics import (
    JS_BUCKET_MS,
    WALL_BUCKET_MS,
    _as_float,
    _bucket_count,
    _count_buckets_from_samples,
    _first_key,
    _merge_buckets_into,
    _normalize_buckets,
    _normalize_stat_group,
    normalize_summary,
    percentile,
    stat_block,
)
from .parsing import (
    RE_JS_ERROR,
    RE_PERF_BEGIN,
    RE_PERF_BUCKETS,
    RE_PERF_END,
    RE_PERF_EVENT,
    RE_PERF_PROBE,
    RE_PERF_SUMMARY,
    RE_PROC_HEADER,
    RE_PROC_ROW,
    RE_STATS_HEADER,
    RE_STATS_ROW,
    _DECODER,
    _parse_json_object,
    parse_log,
    parse_proc_csv,
)
from .rendering import (
    _fmt,
    _md_table,
    _stat_cell,
    render_markdown,
    render_stdout_summary,
)
from .reporting import _active_phases, _heaviest_phase_tags, build_report

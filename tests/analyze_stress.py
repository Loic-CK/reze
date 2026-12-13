#!/usr/bin/env python3
"""ReZE Native stress-test telemetry analyzer entrypoint.

Parses captured HLDS stdout and produces phase-by-phase performance reports.
The compatibility facade preserves the historical `analyze_stress` imports;
implementation details live under tests/analyze_stress/.
"""

import sys

from analyze_stress import *
from analyze_stress import (
    _DECODER,
    _active_phases,
    _as_float,
    _bucket_count,
    _count_buckets_from_samples,
    _first_key,
    _fmt,
    _heaviest_phase_tags,
    _md_table,
    _merge_buckets_into,
    _normalize_buckets,
    _normalize_stat_group,
    _normalize_timed_entry,
    _parse_json_object,
    _stat_cell,
)


if __name__ == "__main__":
    sys.exit(main())

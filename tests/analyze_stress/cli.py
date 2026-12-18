import argparse
import json
import os
import sys

from .baseline import (
    DEFAULT_MAX_REGRESSION_PCT,
    build_baseline,
    compare_baseline,
    load_baseline,
)
from .parsing import parse_log, parse_proc_csv
from .reporting import build_report
from .rendering import render_markdown, render_stdout_summary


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
    parser.add_argument("--baseline", default=None,
                        help="Compare telemetry against a baseline JSON (compact or full --json-out) and exit non-zero on regression")
    parser.add_argument("--write-baseline", default=None,
                        help="Write a compact baseline JSON snapshot for future --baseline comparisons")
    parser.add_argument("--max-regression-pct", type=float, default=DEFAULT_MAX_REGRESSION_PCT,
                        help="Allowed percentage increase over --baseline before failing (default 15.0)")
    return parser


def main(argv=None):
    args = build_arg_parser().parse_args(argv)

    if args.max_regression_pct < 0:
        print("analyze_stress: --max-regression-pct must be >= 0", file=sys.stderr)
        return 2

    if not os.path.isfile(args.log):
        print("analyze_stress: log not found: {}".format(args.log), file=sys.stderr)
        return 2

    baseline = None
    if args.baseline:
        try:
            baseline = load_baseline(args.baseline)
        except (OSError, ValueError) as exc:
            print("analyze_stress: failed to load --baseline {}: {}".format(
                args.baseline, exc), file=sys.stderr)
            return 2

    parsed = parse_log(args.log)
    proc = parse_proc_csv(args.proc_csv) if args.proc_csv else None
    if args.proc_csv and proc is None:
        print("analyze_stress: WARNING: no usable rows in --proc-csv {}".format(
            args.proc_csv), file=sys.stderr)

    report = build_report(parsed, proc, args)
    baseline_result = None
    if baseline is not None:
        baseline_result = compare_baseline(report, baseline, args.max_regression_pct)
        report["baseline"] = baseline_result

    print(render_stdout_summary(report))

    if args.write_baseline:
        with open(args.write_baseline, "w", encoding="utf-8") as fh:
            json.dump(build_baseline(report), fh, indent=2)
        print("Baseline snapshot written to {}".format(args.write_baseline))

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
    if baseline_result is not None and baseline_result["failed"]:
        return 1
    return 0

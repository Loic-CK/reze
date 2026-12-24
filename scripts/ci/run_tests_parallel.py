#!/usr/bin/env python3
"""Run unittest modules in isolated interpreters, longest expected jobs first."""

import argparse
from concurrent.futures import ThreadPoolExecutor, as_completed
import os
from pathlib import Path
import subprocess
import sys
import time

ROOT = Path(__file__).resolve().parents[2]
SLOW_FIRST = (
    "test_generate_reze_api.py",
    "test_fuzz_and_nightly.py",
    "test_rpg_web_ui_bridge.py",
    "test_backup.py",
    "test_fastdl_port_fallback.py",
    "test_rpg_web_ui.py",
    "test_fastdl_chaos.py",
    "test_asset_mirror.py",
    "test_native_world_cpp.py",
    "test_nextclient.py",
    "test_observability.py",
    "test_release_pipeline_publish.py",
    "test_fastdl_access.py",
)


def discover(directory, exclude=()):
    excluded = set(exclude)
    rank = {name: index for index, name in enumerate(SLOW_FIRST)}
    return sorted(
        (path.name for path in directory.glob("test_*.py") if path.is_file() and path.name not in excluded),
        key=lambda name: (rank.get(name, len(rank)), name),
    )


def clear_stale_coverage(directory):
    for name in (".coverage",):
        path = directory / name
        if path.exists():
            path.unlink()
    for path in directory.glob(".coverage.*"):
        if path.is_file():
            path.unlink()


def run_module(name, coverage_dir, verbose):
    command = [sys.executable]
    if coverage_dir:
        command.extend([
            "-m", "coverage", "run", "--parallel-mode", "--source=scripts",
            "--omit=tests/*", "--data-file", str(coverage_dir / ".coverage"),
        ])
    command.extend(["-m", "unittest", f"tests.{Path(name).stem}"])
    if verbose:
        command.append("-v")
    start = time.monotonic()
    result = subprocess.run(command, cwd=ROOT, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
    return result.returncode, result.stdout, time.monotonic() - start


def report(directory):
    env = dict(os.environ, COVERAGE_FILE=str(directory / ".coverage"))

    def coverage(*args, stdout=None):
        subprocess.run([sys.executable, "-m", "coverage", *args], cwd=ROOT,
                       env=env, stdout=stdout, check=True)

    coverage("combine", directory)
    coverage("xml", "-o", directory / "python-coverage.xml")
    with (directory / "python-coverage.txt").open("w") as stream:
        coverage("report", stdout=stream)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--workers", type=int, default=min(4, max(2, os.cpu_count() or 2)))
    parser.add_argument("--coverage-dir", help="Collect coverage.py data and reports here")
    parser.add_argument("--exclude", action="append", default=[], help="Test module filename to skip (repeatable)")
    parser.add_argument("--verbose", action="store_true")
    args = parser.parse_args()
    if args.workers < 1:
        parser.error("--workers must be positive")
    directory = None
    if args.coverage_dir is not None:
        if not args.coverage_dir.strip():
            parser.error("--coverage-dir cannot be empty")
        directory = Path(args.coverage_dir).absolute()
        try:
            directory.mkdir(parents=True, exist_ok=True)
            clear_stale_coverage(directory)
        except OSError as exc:
            parser.error(f"--coverage-dir: {exc}")

    modules = discover(ROOT / "tests", exclude=args.exclude)
    if not modules:
        parser.error("no tests/test_*.py modules found")
    failures = 0
    with ThreadPoolExecutor(max_workers=args.workers) as pool:
        jobs = {pool.submit(run_module, name, directory, args.verbose): name for name in modules}
        for job in as_completed(jobs):
            name = jobs[job]
            code, output, elapsed = job.result()
            print(f"[{'FAIL' if code else 'PASS'}] {name} ({elapsed:.2f}s)", flush=True)
            if code or args.verbose:
                sys.stdout.buffer.write(output)
                sys.stdout.buffer.flush()
            if code:
                failures += 1
    print(f"{len(modules)} modules, {failures} failed", flush=True)
    if directory and failures == 0:
        try:
            report(directory)
        except (OSError, subprocess.CalledProcessError) as exc:
            print(f"Coverage failed: {exc}", file=sys.stderr)
            return 1
    return int(failures > 0)


if __name__ == "__main__":
    sys.exit(main())

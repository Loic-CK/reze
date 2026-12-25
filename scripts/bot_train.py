#!/usr/bin/env python3
"""Offline ReZE navigation tools, isolated bot QA and analytical profile search."""

import argparse
import json
import math
import os
import random
import re
import stat
import subprocess
import sys
import tempfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

PROFILE_KEYS = ("retreatBias", "defendBias", "triggerBias", "barrierBias",
                "vehicleBias", "commitBonus", "congestionWeight")
DEFAULT_PROFILE = dict.fromkeys(PROFILE_KEYS, 1.0)
DEFAULT_PROFILE["commitBonus"] = 1.15


def validate_test_port(port: int) -> int:
    if not isinstance(port, int) or isinstance(port, bool) or not 27099 <= port <= 27999:
        raise ValueError("isolated test port must be an integer in 27099..27999")
    return port


def _safe_path(value):
    raw = os.fspath(value)
    if not raw or "\0" in raw or ".." in Path(raw).parts:
        raise ValueError(f"invalid path: {raw!r}")
    path = Path(raw)
    if any(p.is_symlink() for p in (path, *path.parents)):
        raise ValueError(f"symlink in path: {path}")
    return path


def validate_input_path(path_str: str, *, expect_dir: bool = False) -> Path:
    path = _safe_path(path_str)
    check = stat.S_ISDIR if expect_dir else stat.S_ISREG
    try:
        if check(path.lstat().st_mode):
            return path
    except OSError as exc:
        raise ValueError(f"cannot access {path}: {exc}") from exc
    raise ValueError(f"unexpected file type: {path}")


def _output(value):
    path = _safe_path(value)
    validate_input_path(path.parent, expect_dir=True)
    if path.exists():
        validate_input_path(path)
    return path


def _report(data, out_path):
    payload = json.dumps(data, indent=2, allow_nan=False) + "\n"
    if out_path is None:
        sys.stdout.write(payload)
        return
    path = _output(out_path)
    with tempfile.NamedTemporaryFile(mode="w", dir=path.parent, delete=False) as tmp:
        try:
            tmp.write(payload)
            tmp.close()
            os.replace(tmp.name, path)
        finally:
            Path(tmp.name).unlink(missing_ok=True)


_BRAIN = re.compile(
    r"\[ReZE Brain\] loaded (\S+)\.rezenav polys=(\d+) links=(\d+) objs=(\d+) "
    r"zones=(\d+) vehicles=(\d+)(?: ghost=1\(nodes=(\d+),links=(\d+),causals=(\d+)\))?")
_BOTS = re.compile(r"\[ReZE (?:YaPB|Bots)\].*?\bbots=(\d+).*?\bmoved=(\d+) travel_max=(\d+) stuck=(\d+)")
_FRAME = re.compile(
    r"(?:\bamx_perflog_ms\b\]?\s*(?:spike\b\s*)?[:=]?\s*(?:max_frame_ms=)?|executed more than )(\d+(?:\.\d+)?)")


def parse_qa_log(text: str) -> dict:
    """Use the last complete status snapshots and the worst measured frame."""
    counts = ("polys", "links", "objs", "zones", "vehicles",
              "ghost_nodes", "ghost_links", "ghost_causals")
    movement = ("bots", "moved", "travel_max", "stuck")
    result = dict.fromkeys(counts + movement, 0)
    result.update(brain_loaded=False, ghost_loaded=False, max_frame_ms=0.0)
    for line in text.splitlines():
        if match := _BRAIN.search(line):
            result.update(brain_loaded=True, ghost_loaded=bool(match[7]), map=match[1])
            result.update(zip(counts, map(int, match.groups("0")[1:])))
        if match := _BOTS.search(line):
            result.update(zip(movement, map(int, match.groups())))
        for ms in _FRAME.findall(line):
            result["max_frame_ms"] = max(result["max_frame_ms"], float(ms))
    result["score"] = (result["moved"] * 10 + min(result["travel_max"], 4000) / 100
                       - result["stuck"] * 15 - 100 * (result["max_frame_ms"] >= 1.0)
                       + 20 * result["brain_loaded"] + 10 * result["ghost_loaded"])
    return result


def cmd_bake(maps_dir, out_dir, pattern="ze_*.bsp", navbake="reze_navbake", workers=2) -> int:
    maps = validate_input_path(maps_dir, expect_dir=True)
    dest = _safe_path(out_dir)
    if not pattern or "/" in pattern or "\0" in pattern or pattern == "..":
        raise ValueError("expected a filename glob")
    files = [validate_input_path(p) for p in sorted(maps.glob(pattern))
             if p.suffix == ".bsp" and not p.is_symlink() and p.is_file()]
    if not files:
        raise ValueError("no matching BSP files")
    dest.mkdir(parents=True, exist_ok=True)
    validate_input_path(dest, expect_dir=True)
    jobs = [[navbake, str(p), str(_output(dest / p.with_suffix(".rezenav").name)),
             "--dump-stats"] for p in files]

    def bake(args):
        return subprocess.run(args, shell=False).returncode

    with ThreadPoolExecutor(max_workers=workers) as pool:
        codes = list(pool.map(bake, jobs))
    return int(any(codes))


def cmd_mine(nav_path, out_path, demos, navmine="reze_navmine") -> int:
    nav = validate_input_path(nav_path)
    out = _output(out_path)
    files = [validate_input_path(demo) for demo in demos]
    if not files or any(out.exists() and out.samefile(p) for p in [nav, *files]):
        raise ValueError("expected demos and a separate output file")
    args = [navmine, str(nav), str(out), *map(str, files), "--dump-stats"]
    return int(subprocess.run(args, shell=False).returncode != 0)


def _read_log(path):
    def nofollow(name, flags):
        return os.open(name, flags | os.O_NOFOLLOW | os.O_NONBLOCK)

    limit = 16 * 1024 * 1024
    with open(path, "rb", opener=nofollow) as stream:
        if not stat.S_ISREG(os.fstat(stream.fileno()).st_mode):
            raise ValueError(f"unexpected log type: {path}")
        data = stream.read(limit + 1)
    if len(data) > limit:
        raise ValueError(f"QA log exceeds {limit} bytes: {path}")
    return data.decode(errors="replace")


def _run_server(name, port):
    validate_test_port(port)
    tests = Path(__file__).resolve().parents[1] / "tests"
    with tempfile.TemporaryDirectory() as logs:
        args = [str(tests / "run_server_test.sh"), "--map", name, "--log-dir", logs,
                str(tests / "reze_yapb_bots.scenario")]
        proc = subprocess.run(args, env=dict(os.environ, FASTDL="0", PORT=str(port)),
                              capture_output=True, text=True, errors="replace", shell=False)
        parts = [proc.stdout, proc.stderr]
        for filename in ("stdout.log", "amxx_delta.log"):
            path = Path(logs) / filename
            try:
                parts.append(_read_log(path))
            except FileNotFoundError:
                continue
        return proc.returncode, "\n".join(parts)


def cmd_qa(maps, port_base=27099, workers=1, runner=None, out_path=None) -> int:
    """Run one sequential queue per port. Injected runner(map, port) returns log text."""
    validate_test_port(port_base)
    if workers < 1:
        raise ValueError("expected positive worker count")
    ports = [validate_test_port(port_base + i) for i in range(workers)]
    if not maps or any(not re.fullmatch(r"[a-zA-Z0-9_][a-zA-Z0-9_-]*", m) for m in maps):
        raise ValueError("expected map names without paths or extensions")
    if out_path is not None:
        _output(out_path)
    results = [None] * len(maps)

    def run_queue(index):
        port = ports[index]
        for i in range(index, len(maps), workers):
            name = maps[i]
            if runner is None:
                code, log = _run_server(name, port)
            else:
                code, log = 0, runner(name, port)
            results[i] = dict(parse_qa_log(log), map=name, port=port, returncode=code)

    with ThreadPoolExecutor(max_workers=workers) as pool:
        list(pool.map(run_queue, range(min(workers, len(maps)))))
    _report({"results": results}, out_path)
    return int(any(row["returncode"] for row in results))


def default_benchmark_score(profile: dict) -> float:
    """Synthetic balanced target for offline search, independent of server telemetry."""
    target = dict(DEFAULT_PROFILE, retreatBias=1.15, defendBias=1.2, commitBonus=1.3)
    return 100.0 - 25.0 * sum((profile[k] - target[k]) ** 2 for k in PROFILE_KEYS)


def optimize_profile(evaluate_fn, iterations=20, seed=42, step_size=0.25, initial=None) -> dict:
    if iterations < 0 or not math.isfinite(step_size) or step_size <= 0:
        raise ValueError("expected nonnegative iterations and a finite positive step")

    def clamp(value):
        return max(0.25, min(2.5, value))

    rng = random.Random(seed)
    start = {**DEFAULT_PROFILE, **(initial or {})}
    best = {k: clamp(start[k]) for k in PROFILE_KEYS}
    score = evaluate_fn(best.copy())
    history = []
    for i in range(iterations):
        for key in rng.sample(PROFILE_KEYS, len(PROFILE_KEYS)):
            center = best[key]
            for delta in (-step_size, step_size):
                candidate = dict(best, **{key: clamp(center + delta)})
                value = evaluate_fn(candidate.copy())
                if value > score:
                    best, score = candidate, value
        history.append({"iter": i, "score": score})
        step_size *= 0.92
    return {"best_profile": best, "best_score": score, "history": history}


def cmd_triage(input_path, stage, llm_url, model, out_path):
    if __package__:
        from .bot_qa import invariants, trace_reader, triage
    else:
        from bot_qa import invariants, trace_reader, triage
    path = validate_input_path(input_path)
    if out_path is not None and _output(out_path).resolve() == path.resolve():
        raise ValueError("report would overwrite the triage input")
    if path.suffix.lower() == ".rezetrace":
        trace = trace_reader.load_trace_file(path)
        kpis = invariants.compute_kpis(trace)
        checkpoints = invariants.evaluate_checkpoints(trace)
        attr = invariants.attribute_failure(kpis, stage=stage, checkpoint_report=checkpoints)
        bundle = triage.build_triage_bundle(trace, kpis, attr, stage=stage)
    else:
        row = json.loads(_read_log(path))
        if not isinstance(row, dict):
            raise ValueError("expected a curriculum stage object")
        bundle = triage.build_triage_bundle(row, row.get("kpis"), row.get("attribution"),
                                            stage=stage, verify_report=row.get("verify_report"))
    result = triage.run_llm_triage(bundle, llm_url=llm_url, model=model)
    _report(dict(bundle=bundle, bundle_bytes=triage.bundle_bytes(bundle), triage=result), out_path)
    return 0


def _parse_stages(argv):
    """Expand comma lists before argparse classifies a leading minus as an option."""
    result = []
    for arg in argv:
        if arg.startswith("--stages="):
            result.extend(["--stages", *arg.partition("=")[2].split(",")])
        elif result and result[-1] == "--stages" and "," in arg:
            result.extend(arg.split(","))
        else:
            result.append(arg)
    return result


def _search(command, args):
    if __package__:
        from .bot_qa import optimize, sprt
    else:
        from bot_qa import optimize, sprt
    out = args.pop("out_path")
    dest = _output(out) if out is not None else None

    def load_profile(value):
        path = validate_input_path(value)
        if dest is not None and dest.exists() and dest.samefile(path):
            raise ValueError("report would overwrite an input profile")
        data = json.loads(_read_log(path))
        if isinstance(data, dict) and "best_profile" in data and "trials" in data:
            data = data["best_profile"]
        return optimize.validate_profile(data, fill_defaults=True)

    baseline = args.pop("baseline")
    base = load_profile(baseline) if baseline is not None else optimize.DEFAULT_BRAIN_PROFILE
    maps = args.pop("maps")
    port, workers = validate_test_port(args.pop("port_base")), args.pop("workers")
    stages = args.pop("stages") if command == "optimize" else [args.pop("stage")]
    if any(s not in range(-1, 4) for s in stages) or len(set(stages)) != len(stages):
        raise ValueError("expected distinct stages in -1..3")
    duration = args.pop("stage_sec")
    if workers < 1 or not math.isfinite(duration) or duration <= 0:
        raise ValueError("expected positive worker count and stage duration")
    validate_test_port(port + workers - 1)
    if args.pop("dry_run"):
        evaluator = optimize.synthetic_map_evaluator
    else:
        evaluator = optimize.make_curriculum_evaluator(stages=stages, port_base=port,
                                                       workers=workers, stage_sec=duration)
    if command == "sprt":
        candidate = load_profile(args.pop("candidate_json"))
        pools = optimize.partition_maps((), train_maps=maps)
        decision, _ = sprt.run_paired_sprt(pools["train"], base, candidate, evaluator, **args)
        _report(decision.to_dict(), dest)
        return {"ACCEPT": 0, "REJECT": 1, "INCONCLUSIVE": 2}[decision.decision]

    val, holdout = args.pop("val_maps"), args.pop("holdout_maps")
    pools = optimize.partition_maps(maps, train_maps=maps if val or holdout else None,
                                    val_maps=val, holdout_maps=holdout, seed=args["seed"])
    result = optimize.run_optimization(pools["train"], evaluator, val_maps=pools["val"],
                                       holdout_maps=pools["holdout"], baseline_profile=base, **args)
    _report(result, dest)
    return 0


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    bake = commands.add_parser("bake", help="build navigation meshes")
    bake.add_argument("maps_dir")
    bake.add_argument("out_dir")
    bake.add_argument("--pattern", default="ze_*.bsp")
    bake.add_argument("--navbake", default="reze_navbake")
    bake.add_argument("--workers", type=int, default=2)
    mine = commands.add_parser("mine", help="extract ghost data from demos")
    mine.add_argument("nav_path")
    mine.add_argument("out_path")
    mine.add_argument("demos", nargs="+")
    mine.add_argument("--navmine", default="reze_navmine")
    gate = commands.add_parser("ghost-gate", help="inspect Stage 0 ghost candidates offline")
    gate.add_argument("ghost_path")
    gate.add_argument("--map", dest="map_name", required=True)
    gate.add_argument("--trials", type=int, default=5)
    gate.add_argument("--timeout", dest="timeout_sec", type=float, default=3.0)
    gate.add_argument("--port-base", type=int, default=27099)
    gate.add_argument("--dry-run", action="store_true", help="skip solo checks and quarantine all links")
    qa = commands.add_parser("qa", help="launch isolated YaPB server tests")
    qa.add_argument("maps", nargs="+")
    qa.add_argument("--port-base", type=int, default=27099)
    qa.add_argument("--workers", type=int, default=1)
    curriculum = commands.add_parser("curriculum", help="verify meshes and run staged native bot QA")
    curriculum.add_argument("maps", nargs="+")
    curriculum.add_argument("--stages", nargs="+", type=int, default=argparse.SUPPRESS)
    curriculum.add_argument("--maps-dir", default=argparse.SUPPRESS)
    curriculum.add_argument("--nav-dir", default=argparse.SUPPRESS)
    curriculum.add_argument("--navbake", default="reze_navbake")
    curriculum.add_argument("--workers", type=int, default=1)
    curriculum.add_argument("--port-base", type=int, default=27099)
    curriculum.add_argument("--seed", type=int, default=42)
    curriculum.add_argument("--fast-sim", action=argparse.BooleanOptionalAction, default=True)
    curriculum.add_argument("--stage-sec", type=float)
    curriculum.add_argument("--out-dir", "--out")
    opt = commands.add_parser("optimize", help="search bot profiles")
    opt.add_argument("--iterations", type=int, default=20)
    opt.add_argument("--seed", type=int, default=42)
    opt.add_argument("--step-size", type=float, default=0.25)
    opt.add_argument("--val-maps", nargs="+", default=argparse.SUPPRESS)
    opt.add_argument("--holdout-maps", nargs="+", default=argparse.SUPPRESS)
    opt.add_argument("--stages", nargs="+", type=int, default=argparse.SUPPRESS)
    opt.add_argument("--budget", type=int, default=argparse.SUPPRESS)
    opt.add_argument("--init-samples", type=int, default=argparse.SUPPRESS)
    opt.add_argument("--backend", choices=("auto", "sobol_pareto", "botorch"), default=argparse.SUPPRESS)
    opt.add_argument("--archive", dest="enable_archive", action="store_true", default=argparse.SUPPRESS)
    opt.add_argument("--sprt", dest="run_sprt", action="store_true", default=argparse.SUPPRESS)
    opt.add_argument("--patience", type=int, default=argparse.SUPPRESS)
    paired = commands.add_parser("sprt", help="compare two profiles on paired seeds")
    paired.add_argument("candidate_json")
    paired.add_argument("--stage", type=int, default=2)
    paired.add_argument("--max-pairs", type=int, default=6)
    for sub in (opt, paired):
        sub.add_argument("--maps", nargs="+", required=sub is paired)
        sub.add_argument("--baseline", default=argparse.SUPPRESS if sub is opt else None)
        sub.add_argument("--port-base", type=int, default=argparse.SUPPRESS if sub is opt else 27099)
        sub.add_argument("--workers", type=int, default=argparse.SUPPRESS if sub is opt else 1)
        sub.add_argument("--stage-sec", type=float, default=argparse.SUPPRESS if sub is opt else 20.0)
        sub.add_argument("--dry-run", action="store_true", help="use synthetic scores offline")
    triage = commands.add_parser("triage", help="diagnose a trace or curriculum stage JSON")
    triage.add_argument("input_path")
    triage.add_argument("--stage", type=int, default=0)
    triage.add_argument("--llm-url", help="optional loopback Ollama endpoint")
    triage.add_argument("--model", default="qwen2.5-coder:32b")
    for sub in (qa, opt, paired, gate, triage):
        sub.add_argument("--out", "--output", dest="out_path", help="JSON file (default stdout)")
    args = vars(parser.parse_args(_parse_stages(sys.argv[1:] if argv is None else argv)))
    command = args.pop("command")
    try:
        if command == "ghost-gate":
            if __package__:
                from .bot_qa import ghost_gate
            else:
                from bot_qa import ghost_gate
            path = validate_input_path(args.pop("ghost_path"))
            out = args.pop("out_path")
            if out is not None and path.resolve() == Path(out).resolve():
                raise ValueError("report would overwrite the ghost file")
            links = ghost_gate.load_ghost_links(path)
            _report(ghost_gate.evaluate_candidate_links(links, **args), out)
            return 0
        if command == "curriculum":
            if __package__:
                from .bot_qa.curriculum import run_curriculum
            else:
                from bot_qa.curriculum import run_curriculum
            summary = run_curriculum(**args)
            _report(summary, None)
            return int(not summary["passed"])
        if command == "sprt":
            return _search(command, args)
        if command == "optimize":
            legacy = {key: args.pop(key) for key in ("iterations", "step_size")}
            if args["maps"]:
                defaults = dict(val_maps=None, holdout_maps=None, stages=[2], budget=24, init_samples=8,
                                backend="auto", enable_archive=False, run_sprt=False, patience=15,
                                baseline=None, port_base=27099, workers=1, stage_sec=20.0)
                return _search(command, {**defaults, **args})
            extra = sorted(k for k in args if k not in ("maps", "seed", "dry_run", "out_path"))
            if extra:
                flag = {"run_sprt": "sprt", "enable_archive": "archive"}.get(extra[0], extra[0].replace("_", "-"))
                raise ValueError(f"--{flag} requires --maps")
            _report(optimize_profile(default_benchmark_score, seed=args["seed"], **legacy), args["out_path"])
            return 0
        return {"bake": cmd_bake, "mine": cmd_mine, "qa": cmd_qa, "triage": cmd_triage}[command](**args)
    except (OSError, ValueError) as exc:
        print(f"{command}: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())

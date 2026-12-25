"""Offline navigation verification and isolated native bot trace runs."""

import json
import math
import os
import re
import subprocess
import tempfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import NamedTuple

from . import invariants, report_html, trace_reader

if __package__ == "bot_qa":
    import bot_train as train
else:
    from .. import bot_train as train

ROOT = Path(__file__).resolve().parents[2]
HLDS = Path(os.environ.get("REZE_HLDS_ROOT", ROOT)) / "hlds"
MAPS_DIR = HLDS / "cstrike/maps"
NAV_DIR = Path("nav")
DEFAULT_STAGES = (-1, 0, 1, 2)
FAST_SIM_TIMESCALE = 8
_STOPPED = re.compile(r"\[ReZE Brain\] stopped=1\b[^\r\n]*? path=([^\r\n]+?\.rezetrace)(?=\s|$)")


class Stage(NamedTuple):
    quota: int
    testmode: str
    sim_sec: int


STAGES = {
    0: Stage(1, "stage0", 25),
    1: Stage(4, "stage1", 30),
    2: Stage(8, "reset", 35),
    3: Stage(16, "reset", 40),
}


def _verify(name, maps_dir, nav_dir, navbake):
    bsp = train.validate_input_path(Path(maps_dir) / f"{name}.bsp")
    dest = train._safe_path(nav_dir)
    dest.mkdir(parents=True, exist_ok=True)
    nav = train._output(dest / f"{name}.rezenav")
    proc = subprocess.run([navbake, str(bsp), str(nav), "--verify-json"],
                          capture_output=True, text=True, errors="replace")
    if not proc.stdout.strip():
        raise ValueError(proc.stderr.strip() or "missing navbake verification")
    report = json.loads(proc.stdout)
    if not isinstance(report, dict) or type(report.get("passed")) is not bool:
        raise ValueError("invalid navbake verification")
    if report.get("mapName", name) != name:
        raise ValueError("navbake map mismatch")
    for field in invariants.VERIFY_COUNTS:
        if type(report.get(field, 0)) is not int:
            raise ValueError(f"invalid verification field {field}")
    discrepancy = report.get("voxelDiscrepancyPct", 0)
    if type(discrepancy) is not int and (type(discrepancy) is not float or not math.isfinite(discrepancy)):
        raise ValueError("invalid verification field voxelDiscrepancyPct")
    return report, None, proc.returncode


# ReHLDS dedicated servers skip host_framerate in Host_FilterTime. Live tests with
# sys_timescale 8 showed ~5.5x wall-clock speedup with ~17-18 ms pm_msec physics.
def _scenario(spec, seed, fast_sim, wall_sec, *, profile: dict[str, float] | None = None):
    lines = [
        f"TIMEOUT {90 + math.ceil(wall_sec)}",
        "METAMOD_REPLACE",
        "LOAD_METAMOD addons/reze/dlls/reze_mm_i386.so",
        "WAIT_FOR Log file started 25",
        "SLEEP 1",
    ]
    if fast_sim:
        lines.append(f"CMD sys_timescale {FAST_SIM_TIMESCALE}")
    # Set quota before switching backends so reconciliation never seeds the default roster.
    lines.append(f"CMD reze_bot_testmode {spec.testmode}")
    if profile is not None:
        from . import optimize
        args = optimize.profile_to_cli_args(profile)
        cmd = "CMD reze_bot_profile " + (" ".join(args) or "reset")
        if len(cmd) > 200:
            # Quote so GoldSrc COM_Parse keeps commas inside a single argv token.
            cmd = f'CMD reze_bot_profile pack "{optimize.profile_to_pack_arg(profile)}"'
        lines.append(cmd)
    lines.extend([
        f"CMD reze_bot_quota {spec.quota}",
        "CMD reze_bot_backend native",
        f"CMD reze_bot_trace start {seed}",
        "WAIT_FOR entered the game 20",
        f"SLEEP {wall_sec:g}",
        "CMD reze_bot_status",
        "CMD reze_bot_trace stop",
        r"WAIT_FOR \[ReZE Brain\] stopped=1 10",
    ])
    if fast_sim:
        lines.append("CMD sys_timescale 1")
    lines.extend([
        "CMD quit",
        rf"EXPECT \[ReZE Brain\] testmode={spec.testmode}",
        r"EXPECT \[ReZE Brain\] Trace started",
        rf"EXPECT \[ReZE Bots\] backend=native available=true .*bots={spec.quota} quota=",
    ])
    if profile is not None:
        lines.append(r"EXPECT \[ReZE Brain\] profile=ok")
    return "\n".join(lines) + "\n"


def _server(stage, name, port, seed, fast_sim, stage_sec, *, profile: dict[str, float] | None = None):
    spec = STAGES[stage]
    with tempfile.TemporaryDirectory() as logs:
        scenario = train._output(Path(logs) / "curriculum.scenario")
        content = _scenario(spec, seed, fast_sim, stage_sec or spec.sim_sec, profile=profile)
        with os.fdopen(os.open(scenario, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600),
                       "w") as stream:
            stream.write(content)
        args = [str(ROOT / "tests/run_server_test.sh"), "--port", str(train.validate_test_port(port)),
                "--map", name, "--log-dir", logs, str(scenario)]
        proc = subprocess.run(args, env=dict(os.environ, FASTDL="0", PORT=str(port)),
                              capture_output=True, text=True, errors="replace")
        log = Path(logs) / "stdout.log"
        text = train._read_log(log) if log.exists() else proc.stdout
        paths = _STOPPED.findall(text)
        if not paths:
            return None, None, proc.returncode or 1
        path = Path(paths[-1])
        if not path.is_absolute():
            path = HLDS / path
        return None, path, proc.returncode


def _validate(maps, stages, port_base, workers, seed, stage_sec):
    train.validate_test_port(port_base)
    if type(workers) is not int or workers < 1:
        raise ValueError("expected positive worker count")
    train.validate_test_port(port_base + workers - 1)
    if not maps or any(not isinstance(m, str) or not re.fullmatch(r"[a-zA-Z0-9_][a-zA-Z0-9_-]*", m)
                       for m in maps):
        raise ValueError("expected map names without paths or extensions")
    if not stages or any(type(s) is not int or s not in range(-1, 4) for s in stages):
        raise ValueError("expected stages -1..3")
    if len(set(maps)) != len(maps) or len(set(stages)) != len(stages):
        raise ValueError("duplicate map or stage")
    if type(seed) is not int or not 0 <= seed <= 0xffffffff:
        raise ValueError("expected uint32 seed")
    if stage_sec is not None and (type(stage_sec) not in (int, float)
                                  or not math.isfinite(stage_sec) or stage_sec <= 0):
        raise ValueError("stage duration must be finite and positive")


def _attribution(stage, kpis, verify, code, error, checkpoints=None):
    if error or code:
        return invariants.Attribution(0, "RUNNER_ERROR", False, [error or f"exit status {code}"])
    if stage != -1:
        return invariants.attribute_failure(kpis, verify, stage=stage, checkpoint_report=checkpoints)
    # Verification has no trace frames. Apply the topology checks without an INSUFFICIENT_EVIDENCE failure.
    reasons = invariants.verification_failures(verify)
    if reasons:
        return invariants.Attribution(1, "NAVMESH_TOPOLOGY", False, reasons)
    return invariants.Attribution(0, "CLEAN", True, [])


def run_curriculum(maps, stages=DEFAULT_STAGES, maps_dir=MAPS_DIR, nav_dir=NAV_DIR,
                   port_base=27099, workers=1, seed=42, fast_sim=True, stage_sec=None,
                   out_dir=None, navbake="reze_navbake", stage_runner=None,
                   profile: dict[str, float] | None = None) -> dict:
    """Keep each map on one port and carry its verification through all later stages."""
    maps, stages = tuple(maps), tuple(stages)
    _validate(maps, stages, port_base, workers, seed, stage_sec)
    if profile is not None:
        from . import optimize
        profile = optimize.validate_profile(profile)
    if out_dir is not None:
        out_dir = train._safe_path(out_dir)
        out_dir.mkdir(parents=True, exist_ok=True)
    results = [None] * len(maps)

    def run_map(name, port):
        rows = []
        verify = None
        for stage in stages:
            path, code, error = None, 0, None
            trace = trace_reader.TraceData(trace_reader.TraceHeader(b"RZTR", 1, 0, seed, 64, 0, name), [], [])
            try:
                if stage_runner is not None:
                    report, path, code = stage_runner(stage, name, port, seed, verify)
                elif stage == -1:
                    report, path, code = _verify(name, maps_dir, nav_dir, navbake)
                else:
                    report, path, code = _server(stage, name, port, seed, fast_sim, stage_sec, profile=profile)
                if stage == -1:
                    if report is None:
                        raise ValueError("missing verification report")
                    verify = report
                elif path is not None:
                    loaded = trace_reader.load_trace_file(path)
                    if stage_runner is None and loaded.header.seed != seed:
                        raise ValueError("trace seed mismatch")
                    if loaded.header.map_name != name:
                        raise ValueError("trace map mismatch")
                    trace = loaded
                else:
                    raise ValueError("missing stopped trace path")
            except (OSError, ValueError, subprocess.SubprocessError) as exc:
                code, error = code or 1, str(exc)
            kpis = invariants.compute_kpis(trace)
            checkpoints = invariants.evaluate_checkpoints(trace) if stage != -1 else None
            attr = _attribution(stage, kpis, verify, code, error, checkpoints)
            row = dict(map=name, stage=stage, port=port, seed=seed, returncode=code,
                       trace_path=str(path) if path else None, passed=attr.passed,
                       checkpoints=checkpoints, nav_hash=trace.header.nav_hash,
                       layer=attr.layer_name, attribution=attr.to_dict(), kpis=kpis.to_dict())
            rows.append(row)
            if out_dir is not None:
                base = f"{name}_stage{stage}"
                train._report(dict(row, verify_report=verify), out_dir / f"{base}.json")
                html = report_html.generate_html_report(trace, kpis, attr, verify)
                report_html.write_html_report(out_dir / f"{base}.html", html)
        return rows

    def queue(worker):
        for i in range(worker, len(maps), workers):
            results[i] = run_map(maps[i], port_base + worker)

    with ThreadPoolExecutor(max_workers=workers) as pool:
        list(pool.map(queue, range(min(workers, len(maps)))))
    rows = [row for group in results for row in group]
    summary = {"passed": all(row["passed"] for row in rows), "results": rows}
    if out_dir is not None:
        train._report(summary, out_dir / "summary.json")
    return summary

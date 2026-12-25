"""Constrained profile search with sealed holdouts and optional paired promotion."""

import math
import random
import re
from decimal import Decimal
from statistics import fmean

from . import curriculum, sprt

PROFILE_SPECS = {
    "retreatBias": (1.0, 0.1, 4.0),
    "defendBias": (1.0, 0.1, 4.0),
    "triggerBias": (1.0, 0.1, 4.0),
    "barrierBias": (1.0, 0.1, 4.0),
    "vehicleBias": (1.0, 0.1, 4.0),
    "commitBonus": (1.15, 0.1, 4.0),
    "congestionWeight": (1.0, 0.1, 4.0),
    "bailoutMarginSec": (0.6, 0.0, 4.0),
    "cooldownExponent": (5.0, 1.0, 12.0),
    "triggerRadius": (2000.0, 400.0, 4000.0),
    "steerDangerHorizon": (1.5, 0.4, 3.5),
    "laserHorizonSec": (1.5, 0.5, 3.5),
    "stuckDecayPerSec": (40.0, 5.0, 200.0),
    "combatSprintSuppress": (0.0, 0.0, 1.0),
}
DEFAULT_BRAIN_PROFILE = {k: v[0] for k, v in PROFILE_SPECS.items()}


def _profile(profile, fill_defaults, clip):
    if not isinstance(profile, dict) or profile.keys() - PROFILE_SPECS.keys():
        raise ValueError("expected a profile with known keys")
    result = DEFAULT_BRAIN_PROFILE.copy() if fill_defaults else {}
    for key, value in profile.items():
        _, lo, hi = PROFILE_SPECS[key]
        if type(value) not in (int, float) or (type(value) is float and not math.isfinite(value)):
            raise ValueError(f"expected a finite number for {key}")
        if not clip and not lo <= value <= hi:
            raise ValueError(f"{key} outside [{lo}, {hi}]")
        result[key] = float(min(hi, max(lo, value)))
    return result


def validate_profile(profile: dict, *, fill_defaults=False) -> dict[str, float]:
    return _profile(profile, fill_defaults, False)


def clip_profile(profile: dict) -> dict[str, float]:
    return _profile(profile, True, True)


def _fmt_decimal(value: float) -> str:
    text = f"{value:.6g}"
    return f"{Decimal(text):f}" if "e" in text else text


def profile_to_cli_args(profile: dict) -> list[str]:
    return [f"{k}={_fmt_decimal(v)}" for k, v in validate_profile(profile).items()]


def profile_to_pack_arg(profile: dict) -> str:
    full = validate_profile(profile, fill_defaults=True)
    return ",".join(_fmt_decimal(full[k]) for k in PROFILE_SPECS)


def partition_maps(maps, *, train_maps=None, val_maps=None, holdout_maps=None, seed=42):
    if any(isinstance(pool, (str, bytes)) for pool in (maps, train_maps, val_maps, holdout_maps)):
        raise ValueError("expected map collections")
    if train_maps is None:
        if val_maps or holdout_maps:
            raise ValueError("explicit validation or holdout requires train_maps")
        names = list(maps)
        random.Random(seed).shuffle(names)
        n = len(names)
        train = round(n * 0.6) if n >= 5 else min(2, n)
        val = max(1, round(n * 0.2)) if n >= 5 else int(n >= 3)
        train_maps, val_maps, holdout_maps = names[:train], names[train:train+val], names[train+val:]
    pools = dict(train=tuple(train_maps), val=tuple(val_maps or ()), holdout=tuple(holdout_maps or ()))
    names = [name for pool in pools.values() for name in pool]
    if not pools["train"] or any(not isinstance(m, str) or not re.fullmatch(
            r"[a-zA-Z0-9_][a-zA-Z0-9_-]*", m) for m in names):
        raise ValueError("expected valid map names and a training pool")
    if len(set(names)) != len(names):
        raise ValueError("duplicate or overlapping maps")
    return pools


def compute_cvar(values, alpha=0.25) -> float:
    values = sorted(x for x in values if math.isfinite(x))
    if not values or not 0 < alpha <= 1:
        raise ValueError("expected finite values and alpha in (0, 1]")
    return fmean(values[:max(1, math.ceil(len(values) * alpha))])


def _unit(value):
    return min(1.0, max(0.0, value))


def aggregate_objectives(per_map_rows) -> dict:
    rows = list(per_map_rows.values() if isinstance(per_map_rows, dict) else per_map_rows)
    if not rows:
        raise ValueError("missing map results")

    clean = True
    for row in rows:
        if not isinstance(row, dict) or not isinstance(row.get("kpis"), dict):
            raise ValueError("expected a map result with a KPI dictionary")
        if type(row.get("passed")) is not bool:
            raise ValueError("expected a boolean passed status")
        if not row["passed"]:
            clean = False
        if "state_count" in row["kpis"]:
            sc = row["kpis"]["state_count"]
            if type(sc) is not int or sc < 10:
                clean = False

    def metric(key):
        return [sprt.kpi_value(row["kpis"], key) for row in rows]

    progress = metric("flow_progress_pct")
    stalls, colr = metric("stall_ratio"), metric("colr_pct")
    cpu = max(metric("p99_tick_cpu_us"))
    mean_stall, mean_colr = fmean(stalls), fmean(colr)
    pathology = mean_stall + fmean(metric("action_thrashing_hz")) / 10 + mean_colr / 100
    mean, tail = fmean(progress), compute_cvar(progress)
    hold = (fmean(metric("hold_duty_cycle")) if all("hold_duty_cycle" in row["kpis"] for row in rows)
            else 1.0 - mean_colr / 100.0)
    return dict(mean_progress=mean, cvar25_progress=tail, pathology=pathology,
                objectives=(mean, tail, -pathology), max_stall_ratio=max(stalls),
                max_colr_pct=max(colr), max_p99_cpu_us=cpu, all_clean=clean,
                feasible=clean and max(stalls) <= 0.04 and max(colr) <= 20 and cpu < 650,
                hold_duty_cycle=_unit(hold), escape_speed=_unit((mean / 100.0) * max(0.0, 1.0 - mean_stall)))


def pareto_front(trials) -> list[dict]:
    trials = list(trials)
    pool = [t for t in trials if t["feasible"]] or trials

    def dominates(a, b):
        pairs = list(zip(a["objectives"], b["objectives"]))
        return all(x >= y for x, y in pairs) and any(x > y for x, y in pairs)

    return [t for t in pool if not any(dominates(other, t) for other in pool)]


def hypervolume_3d(points, ref_point=(0.0, 0.0, -2.0)) -> float:
    """Integrate the union of anchored rectangles between successive z levels."""
    rx, ry, rz = ref_point
    layers = sorted(((z, x, y) for x, y, z in points if x > rx and y > ry and z > rz),
                    reverse=True)
    active = []
    volume = 0.0
    for i, (z, x, y) in enumerate(layers):
        active.append((x, y))
        below = layers[i + 1][0] if i + 1 < len(layers) else rz
        if z == below:
            continue
        top, area = ry, 0.0
        for right, height in sorted(active, reverse=True):
            if height > top:
                area += (right - rx) * (height - top)
                top = height
        volume += (z - below) * area
    return volume


class QualityDiversityArchive:
    """Anneal acceptance thresholds independently of the best observed elites."""

    def __init__(self, bins=(6, 6), learning_rate=0.05):
        if len(bins) != 2 or any(type(n) is not int or n < 1 for n in bins):
            raise ValueError("expected two positive bin counts")
        if not 0 < learning_rate <= 1:
            raise ValueError("invalid learning rate")
        self.bins = tuple(bins)
        self.learning_rate = learning_rate
        self.cells = {}
        # Use the same cell layout as pyribs when available. Keep thresholds
        # separate so accepting a weaker sample never discards the best elite.
        try:
            from ribs.archives import GridArchive
        except ImportError:
            self.grid = None
        else:
            self.grid = GridArchive(solution_dim=len(PROFILE_SPECS), dims=self.bins,
                                    ranges=[(0.0, 1.0), (0.0, 1.0)])

    def insert(self, profile, score, descriptors) -> bool:
        if len(descriptors) != 2 or not all(0 <= d <= 1 for d in descriptors) or not math.isfinite(score):
            raise ValueError("invalid archive observation")
        if self.grid is None:
            cell = tuple(min(n - 1, int(n * d)) for n, d in zip(self.bins, descriptors))
        else:
            cell = divmod(int(self.grid.index_of_single(descriptors)), self.bins[1])
        elite = self.cells.get(cell)
        threshold = elite["threshold"] if elite else min(0.0, score)
        if elite and score <= threshold:
            return False
        if not elite or score > elite["score"]:
            elite = dict(cell=cell, profile=profile.copy(), score=score, descriptors=tuple(descriptors))
            self.cells[cell] = elite
        elite["threshold"] = (1 - self.learning_rate) * threshold + self.learning_rate * score
        return True

    def to_dict(self):
        elites = list(self.cells.values())
        return dict(bins=self.bins, learning_rate=self.learning_rate, elites=elites,
                    coverage=len(elites) / math.prod(self.bins),
                    best_score=max((e["score"] for e in elites), default=None))


def _halton(index, base):
    fraction, value = 1.0, 0.0
    while index:
        index, digit = divmod(index, base)
        fraction /= base
        value += digit * fraction
    return value


def _initial(index):
    primes = (2, 3, 5, 7, 11, 13, 17, 19, 23, 29, 31, 37, 41, 43)
    return {k: lo + (hi - lo) * _halton(index, p)
            for (k, (_, lo, hi)), p in zip(PROFILE_SPECS.items(), primes)}


def _perturb(parent, rng):
    return clip_profile({k: rng.gauss(parent[k], 0.09 * (hi - lo))
                         for k, (_, lo, hi) in PROFILE_SPECS.items()})


def run_optimization(train_maps, evaluator, *, val_maps=(), holdout_maps=(), budget=24,
                     init_samples=8, seed=42, patience=15, hv_tol=0.005, val_interval=10,
                     backend="auto", enable_archive=False, run_sprt=False,
                     baseline_profile=None, sprt_kwargs=None) -> dict:
    pools = partition_maps((), train_maps=train_maps, val_maps=val_maps, holdout_maps=holdout_maps)
    if any(type(n) is not int or n < 1 for n in (budget, init_samples, patience, val_interval)):
        raise ValueError("expected positive iteration counts")
    if type(seed) is not int or not 0 <= seed <= 0xffffffff or not math.isfinite(hv_tol) or hv_tol < 0:
        raise ValueError("invalid seed or hypervolume tolerance")
    if backend not in ("auto", "sobol_pareto", "botorch"):
        raise ValueError("unknown backend")
    if backend != "sobol_pareto":
        try:
            from ._botorch import load_proposer
            propose = load_proposer()
        except ImportError as exc:
            if backend == "botorch":
                raise ValueError("botorch backend requires Optuna and BoTorch") from exc
            backend = "sobol_pareto"
        else:
            backend = "botorch"

    baseline = validate_profile({} if baseline_profile is None else baseline_profile, fill_defaults=True)
    rng = random.Random(seed)
    archive = QualityDiversityArchive() if enable_archive else None
    trials, front = [], []
    volume, best_val, stale = 0.0, -math.inf, 0
    reason = "budget"

    def measure(profile, pool, trial_seed):
        rows = evaluator(profile.copy(), list(pool), trial_seed)
        return aggregate_objectives([rows[name] for name in pool])

    def validate(candidates):
        nonlocal best_val
        previous = best_val
        for trial in candidates:
            if "validation" not in trial:
                metrics = measure(trial["profile"], pools["val"], seed)
                trial.update(validation=metrics, val_cvar25=metrics["cvar25_progress"])
            if trial["feasible"] and trial["validation"]["feasible"]:
                best_val = max(best_val, trial["val_cvar25"])
        return best_val > previous

    for i in range(budget):
        if i == 0:
            profile = baseline
        elif i < init_samples:
            profile = _initial(seed + i)
        elif backend == "botorch":
            proposal = propose(trials, PROFILE_SPECS, seed + i)
            profile = clip_profile(proposal) if proposal is not None else _perturb(rng.choice(front)["profile"], rng)
        else:
            profile = _perturb(rng.choice(front)["profile"], rng)
        metrics = measure(profile, pools["train"], (seed + i) % (2**32))
        trial = dict(metrics, trial=i, profile=profile, train_cvar25=metrics["cvar25_progress"])
        trials.append(trial)
        if archive and trial["feasible"]:
            archive.insert(profile, trial["train_cvar25"], (trial["hold_duty_cycle"], trial["escape_speed"]))
        front = pareto_front(trials)
        previous = volume
        volume = hypervolume_3d(t["objectives"] for t in front if t["feasible"])
        trial["hypervolume"] = volume
        gain = (volume - previous) / max(previous, 1e-12)
        improved = pools["val"] and (i + 1) % val_interval == 0 and validate(front)
        if i >= init_samples:
            stale = stale + 1 if gain < hv_tol and not improved else 0
            if stale >= patience:
                reason = "patience"
                break

    if pools["val"]:
        validate(front)
    best = max(front, key=lambda t: (t["feasible"] and t.get("validation", t)["feasible"],
                                     t.get("val_cvar25", t["train_cvar25"]), t["mean_progress"]))
    result = dict(backend=backend, splits=pools, trials=trials, pareto_front=front,
                  hypervolume=volume, stopped_reason=reason, best_profile=best["profile"], best_trial=best)
    if archive:
        result["archive"] = archive.to_dict()
    if run_sprt:
        if not best["feasible"] or (pools["val"] and not best.get("validation", {}).get("feasible", False)):
            upper, lower = sprt.wald_bounds(**{k: v for k, v in (sprt_kwargs or {}).items() if k in ("alpha", "beta")})
            result["sprt"] = dict(decision="REJECT", promoted=False, llr=0.0, upper_bound=upper,
                                  lower_bound=lower, pairs=0, mean_diff=0.0, per_map_diffs={},
                                  vetoes=["candidate infeasible before SPRT"])
            return result
        gate = pools["val"] + pools["holdout"] or pools["train"]
        decision, _ = sprt.run_paired_sprt(gate, baseline, best["profile"], evaluator, **(sprt_kwargs or {}))
        result["sprt"] = decision.to_dict()
    return result


def make_curriculum_evaluator(*, stages=(2,), port_base=27099, workers=1, fast_sim=True,
                              stage_sec=20.0, maps_dir=None, nav_dir=None, navbake="reze_navbake"):
    stages = tuple(stages)
    curriculum.train.validate_test_port(port_base)
    if type(workers) is not int or workers < 1:
        raise ValueError("expected positive worker count")
    curriculum.train.validate_test_port(port_base + workers - 1)

    def evaluate(profile, maps, seed):
        summary = curriculum.run_curriculum(
            maps, stages=stages, port_base=port_base, workers=workers, seed=seed,
            fast_sim=fast_sim, stage_sec=stage_sec, navbake=navbake, profile=profile,
            maps_dir=curriculum.MAPS_DIR if maps_dir is None else maps_dir,
            nav_dir=curriculum.NAV_DIR if nav_dir is None else nav_dir)
        merged = {}
        for row in summary["results"]:
            name = row["map"]
            prev = merged.get(name)
            passed = bool(row.get("passed", False)) and (True if prev is None else bool(prev.get("passed", False)))
            merged[name] = dict(row, passed=passed)
        return merged

    return evaluate


def synthetic_map_evaluator(profile, maps, seed):
    """Stable map targets and shared seed noise for offline paired experiments."""
    profile = validate_profile(profile, fill_defaults=True)
    rows = {}
    for name in maps:
        target = random.Random(name)
        noise = random.Random(f"{name}:{seed}")
        errors = [abs((profile[k] - lo) / (hi - lo) - target.uniform(0.3, 0.75))
                  for k, (_, lo, hi) in PROFILE_SPECS.items()]
        loss = fmean(errors)
        progress = 100 * _unit(1.05 - 1.4 * loss + noise.uniform(-0.02, 0.02))
        kpis = dict(flow_progress_pct=progress, stall_ratio=0.07 * loss,
                    action_thrashing_hz=2 * loss, colr_pct=38 * loss,
                    p99_tick_cpu_us=300 + 650 * loss, state_count=100)
        rows[name] = dict(kpis=kpis, passed=True, layer="CLEAN")
    return rows

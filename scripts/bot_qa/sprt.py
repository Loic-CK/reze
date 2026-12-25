"""Paired sequential profile comparison with per-map and runtime vetoes."""

import math
from collections import defaultdict
from dataclasses import asdict, dataclass
from statistics import fmean


def _finite(*values):
    if any(type(x) not in (int, float) or not math.isfinite(x) for x in values):
        raise ValueError("expected finite numbers")


def kpi_value(kpis, key):
    """Read a required numeric KPI without coercing booleans or strings."""
    value = kpis.get(key)
    if type(value) not in (int, float):
        raise ValueError(f"missing or invalid KPI: {key}")
    try:
        value = float(value)
    except OverflowError as exc:
        raise ValueError(f"out-of-range KPI: {key}") from exc
    if not math.isfinite(value):
        raise ValueError(f"nonfinite KPI: {key}")
    return value


def wald_bounds(alpha=0.05, beta=0.10) -> tuple[float, float]:
    """Return the upper (promotion) and lower (rejection) log boundaries."""
    _finite(alpha, beta)
    if not (0 < alpha < 0.5 and 0 < beta < 0.5 and alpha + beta < 1):
        raise ValueError("invalid Wald error probabilities")
    return math.log((1.0 - beta) / alpha), math.log(beta / (1.0 - alpha))


@dataclass
class PairedSample:
    map_name: str
    seed: int
    base_score: float
    cand_score: float
    cand_p99_cpu_us: float = 0.0
    cand_stall_ratio: float = 0.0
    cand_colr_pct: float = 0.0
    cand_passed: bool = True


@dataclass
class SprtDecision:
    decision: str
    promoted: bool
    llr: float
    upper_bound: float
    lower_bound: float
    pairs: int
    mean_diff: float
    per_map_diffs: dict[str, float]
    vetoes: list[str]

    def to_dict(self):
        return asdict(self)


def _hard_vetoes(sample, *, max_p99_cpu_us=650.0, max_stall_ratio=0.04, max_colr_pct=20.0,
                 enforce_constraints=True, **_):
    vetoes = []
    label = f"{sample.map_name} seed={sample.seed}"
    if sample.cand_p99_cpu_us >= max_p99_cpu_us:
        vetoes.append(f"CPU p99 at {label}: {sample.cand_p99_cpu_us:g} us")
    if enforce_constraints:
        if not sample.cand_passed:
            vetoes.append(f"constraint failed at {label}")
        if sample.cand_stall_ratio > max_stall_ratio:
            vetoes.append(f"stall_ratio at {label}: {sample.cand_stall_ratio:g}")
        if sample.cand_colr_pct > max_colr_pct:
            vetoes.append(f"colr_pct at {label}: {sample.cand_colr_pct:g}")
    return vetoes


def evaluate_sprt(samples, *, mode="normal", mu0=0.0, mu1=5.0, sigma=10.0,
                  p0=0.45, p1=0.55, alpha=0.05, beta=0.10, max_map_regression=10.0,
                  max_p99_cpu_us=650.0, max_stall_ratio=0.04, max_colr_pct=20.0,
                  enforce_constraints=True, required_maps=None) -> SprtDecision:
    """Evaluate the entire prefix, applying hard vetoes before Wald boundaries."""
    upper, lower = wald_bounds(alpha, beta)
    _finite(mu0, mu1, sigma, p0, p1, max_map_regression, max_p99_cpu_us,
            max_stall_ratio, max_colr_pct)
    if mode not in ("normal", "bernoulli"):
        raise ValueError("unknown SPRT mode")
    if mu1 <= mu0 or sigma <= 0 or not 0 < p0 < p1 < 1:
        raise ValueError("invalid SPRT hypotheses")
    if (max_map_regression < 0 or max_p99_cpu_us <= 0 or not 0 <= max_stall_ratio <= 1
            or not 0 <= max_colr_pct <= 100 or type(enforce_constraints) is not bool):
        raise ValueError("invalid SPRT constraints")

    by_map = defaultdict(list)
    increments = []
    vetoes = []
    for sample in samples:
        _finite(sample.seed, sample.base_score, sample.cand_score, sample.cand_p99_cpu_us,
                sample.cand_stall_ratio, sample.cand_colr_pct)
        if type(sample.cand_passed) is not bool:
            raise ValueError("expected boolean candidate status")
        d = sample.cand_score - sample.base_score
        by_map[sample.map_name].append(d)
        if mode == "normal":
            increment = ((d - mu0)**2 - (d - mu1)**2) / (2.0 * sigma**2)
        else:
            increment = math.log(p1 / p0) if d > 0 else math.log((1 - p1) / (1 - p0))
        _finite(d, increment)
        increments.append(increment)

        vetoes.extend(_hard_vetoes(sample, max_p99_cpu_us=max_p99_cpu_us,
                                   enforce_constraints=enforce_constraints,
                                   max_stall_ratio=max_stall_ratio, max_colr_pct=max_colr_pct))

    means = {name: fmean(values) for name, values in by_map.items()}
    for name, diff in means.items():
        if diff < -max_map_regression:
            vetoes.append(f"map regression on {name}: {diff:g} pp")
    llr = math.fsum(increments)
    if vetoes:
        decision = "REJECT"
    elif increments and llr >= upper and (required_maps is None or means.keys() >= set(required_maps)):
        decision = "ACCEPT"
    elif increments and llr <= lower:
        decision = "REJECT"
    else:
        decision = "INCONCLUSIVE"
    mean = fmean(d for group in by_map.values() for d in group) if increments else 0.0
    return SprtDecision(decision, decision == "ACCEPT", llr, upper, lower,
                        len(increments), mean, means, vetoes)


def _measure(evaluator, profile, name, seed):
    """Fail closed on missing telemetry or an invalid evaluator response."""
    rows = evaluator(profile, [name], seed)
    if not isinstance(rows, dict) or not isinstance(rows.get(name), dict):
        raise ValueError(f"missing result for {name}")
    row = rows[name]
    kpis = row.get("kpis")
    if not isinstance(kpis, dict) or type(row.get("passed")) is not bool:
        raise ValueError(f"invalid result for {name}")
    if "state_count" in kpis and (type(kpis["state_count"]) is not int or kpis["state_count"] < 10):
        raise ValueError(f"insufficient state_count for {name}")
    keys = ("flow_progress_pct", "p99_tick_cpu_us", "stall_ratio", "colr_pct")
    return row, tuple(kpi_value(kpis, key) for key in keys)


def run_paired_sprt(maps, base_profile, cand_profile, evaluator, *, seeds=None,
                    max_pairs=12, **sprt_kwargs) -> tuple[SprtDecision, list[PairedSample]]:
    """Replay the same map and seed for each arm before moving to the next map."""
    if isinstance(maps, (str, bytes)):
        raise ValueError("expected a collection of maps")
    maps = tuple(maps)
    if not maps or type(max_pairs) is not int or max_pairs < 1:
        raise ValueError("expected maps and a positive pair budget")
    decision = evaluate_sprt([], required_maps=maps, **sprt_kwargs)
    if sprt_kwargs.get("mode") == "bernoulli":
        p0, p1 = sprt_kwargs.get("p0", 0.45), sprt_kwargs.get("p1", 0.55)
        if max_pairs * math.log(p1 / p0) < decision.upper_bound:
            raise ValueError("max_pairs too small to reach Bernoulli ACCEPT bound")
    if seeds is None:
        seeds = tuple(1000 + i for i in range(max_pairs))
    else:
        seeds = tuple(seeds)
        if len(seeds) < max_pairs:
            raise ValueError("expected one seed per pair")
    for seed in seeds[:max_pairs]:
        if type(seed) is not int or not 0 <= seed <= 0xffffffff:
            raise ValueError("expected uint32 seeds")
    samples = []
    for i in range(max_pairs):
        name, seed = maps[i % len(maps)], seeds[i]
        base_row, base = _measure(evaluator, base_profile, name, seed)
        if base_row.get("layer") == "RUNNER_ERROR":
            raise ValueError(f"baseline runner failed on {name}")
        row, candidate = _measure(evaluator, cand_profile, name, seed)
        sample = PairedSample(name, seed, base[0], *candidate, row["passed"])
        samples.append(sample)
        decision = evaluate_sprt(samples, required_maps=maps, **sprt_kwargs)
        # Regression means can recover. A per-sample SLA failure cannot.
        if _hard_vetoes(sample, **sprt_kwargs):
            break
        if len(samples) >= len(maps) and decision.decision in ("ACCEPT", "REJECT"):
            break
    return decision, samples

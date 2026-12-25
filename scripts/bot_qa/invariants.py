"""Per-bot temporal checks over millisecond ticks and ordered failure attribution."""

import math
from collections import Counter, defaultdict, deque
from dataclasses import asdict, dataclass
from statistics import median

from .trace_reader import EventRecord, StateFrame, TraceData

HOLD_DEFEND_BIT = 2  # Bit 0 records hysteresis, independent of DefendChoke.
BOARD_VEHICLE_ACTION = 4  # Matches BotActionId::BoardVehicle.
VERIFY_COUNTS = ("disconnectedSpawns", "offMeshInvalid", "solidPolyCenters", "invalidReverseLinks")

MAP_CHECKPOINTS = {
    "ze_jurassicpark4": (
        lambda pos: pos[1] >= -3450,
        lambda pos: pos[1] >= -2850 and pos[2] <= -500,
        lambda pos: pos[1] >= -2280 and pos[2] >= -590,
        lambda pos: pos[1] >= -1936,  # C3: crossed Log 1
        lambda pos: pos[1] >= -992,   # C4: crossed Log 2
        lambda pos: pos[1] >= -450,
        lambda pos: pos[1] >= 400,
        lambda pos: pos[1] >= 1600,
    ),
}


def evaluate_checkpoints(trace: TraceData) -> dict:
    """Track independent hits across all frames, with -1 for bots that never reach C0."""
    predicates = MAP_CHECKPOINTS.get(trace.header.map_name)
    if not predicates:
        return dict(has_checkpoints=False, bot_count=0, highest_by_bot={}, median_checkpoint=0,
                    checkpoint_rates={}, c3_rate=0.0, c4_rate=0.0)

    reached = defaultdict(set)
    for frame in trace.states:
        hits = reached[frame.bot_id]
        for index, predicate in enumerate(predicates):
            if index not in hits and predicate(frame.pos):
                hits.add(index)

    highest = {bot: max(hits, default=-1) for bot, hits in reached.items()}
    counts = Counter(index for hits in reached.values() for index in hits)
    rates = {f"C{i}": counts[i] / max(1, len(reached)) for i in range(len(predicates))}
    return dict(has_checkpoints=True, bot_count=len(reached), highest_by_bot=highest,
                median_checkpoint=int(median(highest.values())) if highest else 0,
                checkpoint_rates=rates, c3_rate=rates["C3"], c4_rate=rates["C4"])


@dataclass
class TraceKpis:
    state_count: int = 0
    event_count: int = 0
    bot_count: int = 0
    flow_disconnect_ratio: float = 0.0
    flow_progress_pct: float = 0.0
    median_flow_progress_pct: float = 0.0
    spawn_dwell_sec: float = 0.0
    colr_pct: float = 0.0
    colr_p95_pct: float = 0.0
    action_thrashing_hz: float = 0.0
    path_tortuosity: float = 0.0
    tortuosity_livelock: bool = False
    stall_ratio: float = 0.0
    unmasked_zero_ratio: float = 0.0
    mean_steer_div_deg: float = 0.0
    zero_cons_ratio: float = 0.0
    p99_tick_cpu_us: float = 0.0
    max_tick_cpu_us: int = 0
    tick_spikes_700us: int = 0
    so_interact_timeouts: int = 0
    link_failures: int = 0
    flow_disconnect_events: int = 0
    stuck_transitions: int = 0
    laser_dodges: int = 0
    nav_hash: int = 0
    stage_triggers_fired: int = 0
    infections_or_deaths: int = 0

    def to_dict(self):
        return asdict(self)


@dataclass
class Attribution:
    layer_num: int
    layer_name: str
    passed: bool
    reasons: list[str]

    def to_dict(self):
        return asdict(self)


def disconnected(f: StateFrame) -> bool:
    return not math.isfinite(f.flow_dist) or f.nav_poly_id == 0xFFFF


def stalled(f: StateFrame) -> bool:
    return not (f.hold_state_flags & HOLD_DEFEND_BIT) and f.stall_ms >= 400 and math.hypot(*f.vel) < 20


def interaction_failed(e: EventRecord) -> bool:
    # Interpret flag bit 0 or a nonzero detail status as timeout (SO) / failure (link).
    return e.event_type in (2, 3) and bool(e.flags & 1 or e.detail0)


def _percentile(samples, fraction):
    if not samples:
        return 0.0
    return sorted(samples)[math.ceil(len(samples) * fraction) - 1]


def _motion(frames):
    """Cumulative spawn time and trailing four-second arc/chord ratio."""
    spawn = frames[0].pos
    dwell_ms = 0
    worst = arc = 0.0
    window = deque()
    previous = frames[0]
    for f in frames:
        delta = f.tick - previous.tick
        previous = f
        if not (f.hold_state_flags & HOLD_DEFEND_BIT) and math.dist(spawn, f.pos) <= 512:
            dwell_ms += delta if 0 < delta <= 500 else 50
        if (
            (f.hold_state_flags & HOLD_DEFEND_BIT)
            or (math.isfinite(f.flow_dist) and f.flow_dist <= 64.0)
            or (f.iaus_win_id == BOARD_VEHICLE_ACTION and math.isfinite(f.flow_dist) and f.flow_dist <= 512.0)
        ):
            window.clear()
            arc = 0.0
            continue
        if not all(map(math.isfinite, f.pos)):
            window.clear()
            arc = 0.0
            continue
        if window:
            step = math.dist(window[-1][0].pos, f.pos)
            if step > 80.0:
                # A respawn or teleport starts a new path at this frame.
                window.clear()
                arc = 0.0
            else:
                arc += step
        window.append((f, arc))
        while f.tick - window[0][0].tick > 4000:
            window.popleft()
        first, start_arc = window[0]
        length = arc - start_arc
        net = math.dist(first.pos, f.pos)
        if length > 96 and net < 96:
            # Closed loops need a finite value for JSON consumers.
            worst = max(worst, length / (net or 1.0))
    return dwell_ms / 1000, worst


def _switch_rate(events):
    switches = defaultdict(list)
    for e in events:
        if e.event_type == 1:
            switches[e.bot_id].append(e.tick)
    peak = 0
    for ticks in switches.values():
        ticks.sort()
        left = 0
        for right, tick in enumerate(ticks):
            while tick - ticks[left] >= 3000:
                left += 1
            peak = max(peak, right - left + 1)
    return peak / 3.0


def compute_kpis(trace: TraceData) -> TraceKpis:
    states, events = trace.states, trace.events
    k = TraceKpis(state_count=len(states), event_count=len(events), nav_hash=trace.header.nav_hash)
    counts = Counter(e.event_type for e in events)
    failures = Counter(e.event_type for e in events if interaction_failed(e))
    k.so_interact_timeouts, k.link_failures = failures[2], failures[3]
    k.stuck_transitions, k.flow_disconnect_events, k.laser_dodges = counts[4], counts[5], counts[6]
    k.stage_triggers_fired, k.infections_or_deaths = counts[7], counts[8]
    k.action_thrashing_hz = _switch_rate(events)

    bots = defaultdict(list)
    spikes = {e.tick for e in events if e.event_type == 9}
    for f in states:
        bots[f.bot_id].append(f)
        if f.tick_cpu_us > 700:
            spikes.add(f.tick)
    k.tick_spikes_700us = len(spikes)
    k.bot_count = len(bots)
    if not states:
        return k

    progress = []
    for frames in bots.values():
        frames.sort(key=lambda f: f.tick)
        start = frames[0].flow_dist
        if math.isfinite(start):
            best = min(f.flow_dist for f in frames if math.isfinite(f.flow_dist))
            progress.append(100 * (start - best) / max(1.0, start))
        dwell, ratio = _motion(frames)
        k.spawn_dwell_sec = max(k.spawn_dwell_sec, dwell)
        k.path_tortuosity = max(k.path_tortuosity, ratio)
    k.tortuosity_livelock = k.path_tortuosity > 3
    if progress:
        progress.sort()
        mid = len(progress) // 2
        k.median_flow_progress_pct = (progress[mid] + progress[~mid]) / 2
        k.flow_progress_pct = progress[-1]

    n = len(states)
    k.flow_disconnect_ratio = sum(map(disconnected, states)) / n
    k.stall_ratio = sum(map(stalled, states)) / n
    k.unmasked_zero_ratio = sum(
        f.unmasked_sectors == 0 and (f.danger_max_q8 > 0 or f.interest_max_q8 > 0)
        for f in states
    ) / n
    k.mean_steer_div_deg = sum(f.steer_div_deg for f in states) / n
    k.zero_cons_ratio = sum(f.zero_cons_id != 0 for f in states) / n
    colr = [f.colr_pct for f in states if not (f.hold_state_flags & HOLD_DEFEND_BIT)]
    k.colr_pct = sum(colr) / max(1, len(colr))
    k.colr_p95_pct = _percentile(colr, .95)
    cpu = [f.tick_cpu_us for f in states]
    k.p99_tick_cpu_us = _percentile(cpu, .99)
    k.max_tick_cpu_us = max(cpu)
    return k


def verification_failures(verify: dict) -> list[str]:
    reasons = [f"{key} = {verify[key]}" for key in VERIFY_COUNTS if verify.get(key, 0) > 0]
    if verify.get("voxelDiscrepancyPct", 0) > 10.0:
        reasons.append(f"voxelDiscrepancyPct = {verify['voxelDiscrepancyPct']} exceeds 10%")
    if verify.get("passed") is False:
        reasons.append("Stage -1 verification failed")
    return reasons


def _stage_failures(k, stage, checkpoint_report):
    reasons = []
    min_bots = (1, 2, 4, 4)[stage]
    if k.bot_count < min_bots:
        reasons.append(f"Stage {stage} bot_count {k.bot_count} < {min_bots}")
    if stage == 0:
        if k.flow_progress_pct < 15:
            reasons.append(f"Stage 0 flow_progress_pct {k.flow_progress_pct:g} < 15%")
        if k.link_failures > 2:
            reasons.append(f"Stage 0 link_failures {k.link_failures} > 2")
    else:
        minimum = 15 if stage == 1 else 10
        if k.median_flow_progress_pct < minimum:
            reasons.append(f"Stage {stage} median_flow_progress_pct {k.median_flow_progress_pct:g} < {minimum}%")
    if stage in (0, 1) and checkpoint_report and checkpoint_report.get("has_checkpoints"):
        rate = checkpoint_report.get("c3_rate", 0.0)
        required = 1.0 if stage == 0 else 0.5
        if rate < required:
            reasons.append(f"Stage {stage} C3 (Log 1) c3_rate {rate:g} < {required:g}")
    return reasons


def attribute_failure(kpis: TraceKpis | dict, verify_report: dict | None = None, *,
                      stage: int | None = None, checkpoint_report: dict | None = None) -> Attribution:
    k = TraceKpis(**kpis) if isinstance(kpis, dict) else kpis
    if k.state_count < 10:
        return Attribution(0, "INSUFFICIENT_EVIDENCE", False, ["Insufficient telemetry frames (<10)"])
    if k.p99_tick_cpu_us >= 650:
        return Attribution(0, "PERF_BUDGET", False, [f"p99 CPU {k.p99_tick_cpu_us} µs ≥ 650 µs"])

    reasons = verification_failures(verify_report or {})
    if k.flow_disconnect_ratio > .05:
        reasons.append("Flow disconnected on >5% of frames")
    if reasons:
        return Attribution(1, "NAVMESH_TOPOLOGY", False, reasons)
    if k.so_interact_timeouts:
        return Attribution(2, "SMARTOBJECT_BSP_BINDING", False,
                           [f"{k.so_interact_timeouts} smart object timeouts"])
    if k.action_thrashing_hz > 2.5:
        reasons.append("Action switches exceeded 2.5 Hz over three seconds")
    if k.zero_cons_ratio > .30 and k.flow_progress_pct < 25:
        reasons.append("Zero consideration on >30% of frames with <25% progress")
    if reasons:
        return Attribution(3, "IAUS_TACTICAL_ARBITER", False, reasons)
    if k.stall_ratio > .04:
        reasons.append("Stalled on >4% of frames")
    if k.unmasked_zero_ratio > .05:
        reasons.append("No unmasked sectors on >5% of frames")
    if k.mean_steer_div_deg > 75:
        reasons.append("Mean steering divergence exceeded 75°")
    if k.tortuosity_livelock:
        reasons.append("Path tortuosity exceeded 3×")
    if k.spawn_dwell_sec > 12.0 and k.flow_progress_pct < 5.0:
        reasons.append("Spawn dwell >12s with negligible progress")
    if stage in (0, 1, 2, 3):
        reasons.extend(_stage_failures(k, stage, checkpoint_report))
    if reasons:
        return Attribution(4, "LOCOMOTION_STEERING", False, reasons)
    if k.colr_pct > 25 and k.flow_progress_pct < 25:
        reasons.append("COLR exceeded 25% with <25% progress")
    if k.spawn_dwell_sec > 12 and k.colr_pct > 10:
        reasons.append("Spawn dwell exceeded 12 seconds with COLR >10%")
    if reasons:
        return Attribution(5, "COMBAT_OVERRIDE", False, reasons)
    return Attribution(0, "CLEAN", True, [])

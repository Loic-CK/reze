"""Stage 0 solo-traversal evidence for discovered RZGH v1 links."""

import math
import os
import re
import stat
from struct import Struct

# Packed fields in ghost_io.cpp Graph(), without C++ alignment padding.
_HEADER = Struct("<4sII4H")
_NODE = Struct("<3fH2fHB")
_EDGE = Struct("<HB8sH")
_LINK = Struct("<6fHHffHBBh")
_CAUSAL = Struct("<64s3fHfH")
_MAX_BYTES = 16 * 1024 * 1024
_MAX_POLYS = 4096


def load_ghost_links(ghost_path) -> list[dict]:
    """Decode only complete, structurally valid v1 graphs."""
    fd = os.open(ghost_path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    try:
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode) or not _HEADER.size <= info.st_size <= _MAX_BYTES:
            raise ValueError("invalid ghost file type or size")
        with os.fdopen(fd, "rb", closefd=False) as src:
            header = src.read(_HEADER.size)
            if len(header) != _HEADER.size:
                raise ValueError("truncated ghost header")
            magic, version, _, nodes, edges, links, causals = _HEADER.unpack(header)
            if magic != b"RZGH" or version != 1:
                raise ValueError("expected RZGH v1")
            if nodes > 512 or edges > 1536 or links > 128 or causals > 64:
                raise ValueError("ghost count exceeds capacity")
            size = (nodes * _NODE.size + edges * _EDGE.size
                    + links * _LINK.size + causals * _CAUSAL.size)
            if info.st_size != _HEADER.size + size or len(data := src.read(size + 1)) != size:
                raise ValueError("incorrect ghost payload size")
    finally:
        os.close(fd)

    offset = 0

    def record(layout):
        nonlocal offset
        fields = layout.unpack_from(data, offset)
        offset += layout.size
        if any(isinstance(v, float) and not math.isfinite(v) for v in fields):
            raise ValueError("nonfinite ghost field")
        return fields

    for _ in range(nodes):
        _, _, _, poly, _, _, first, count = record(_NODE)
        if (poly >= _MAX_POLYS and poly != 0xffff) or first + count > edges:
            raise ValueError("invalid ghost node")
    for _ in range(edges):
        target, action, _, _ = record(_EDGE)
        if target >= nodes or action >= 8:
            raise ValueError("invalid ghost edge")

    result = []
    for _ in range(links):
        *xyz, start, end, radius, speed, flags, kind, both, vehicle = record(_LINK)
        if (max(start, end) >= _MAX_POLYS or min(radius, speed) < 0
                or kind > 4 or both > 1 or not -1 <= vehicle < 16):
            raise ValueError("invalid discovered link")
        result.append(dict(start=xyz[:3], end=xyz[3:], start_poly=start, end_poly=end,
                           radius=radius, takeoff_speed=speed, flags=flags, type=kind,
                           bidirectional=bool(both), vehicle_idx=vehicle))
    for _ in range(causals):
        name, _, _, _, door, delay, _ = record(_CAUSAL)
        if b"\0" not in name or door >= _MAX_POLYS or delay < 0:
            raise ValueError("invalid ghost causal")
    return result


def _valid_seconds(value):
    return type(value) in (float, int) and math.isfinite(value) and value >= 0


def evaluate_candidate_links(links, *, map_name, trials=5, timeout_sec=3.0,
                             port_base=27099, trial_runner=None, dry_run=False) -> dict:
    """Run consecutive zero-based trials per link. Dry runs collect no evidence."""
    if not isinstance(map_name, str) or not re.fullmatch(r"[a-zA-Z0-9_][a-zA-Z0-9_-]*", map_name):
        raise ValueError("invalid map name")
    if type(port_base) is not int or not 27099 <= port_base <= 27999:
        raise ValueError("invalid isolated test port")
    if type(trials) is not int or trials < 1:
        raise ValueError("trials must be a positive integer")
    if not _valid_seconds(timeout_sec) or timeout_sec == 0:
        raise ValueError("timeout must be finite and positive")
    if not dry_run and not callable(trial_runner):
        raise ValueError("solo checks require a trial_runner via Python or use --dry-run")

    admitted, quarantined = [], []
    for link in links:
        if dry_run:
            quarantined.append(dict(link=link, successes=0, max_elapsed=None,
                                    reason="DRY_RUN_SKIPPED", status="DRY_RUN_SKIPPED"))
            continue
        successes, longest = 0, 0.0
        for index in range(trials):
            reached, elapsed = trial_runner(link, index, port_base)
            if type(reached) is not bool or not _valid_seconds(elapsed):
                raise ValueError("invalid solo trial result")
            successes += reached
            longest = max(longest, elapsed)
        entry = dict(link=link, successes=successes, max_elapsed=longest)
        if successes == trials and longest <= timeout_sec:
            admitted.append(entry)
        else:
            entry["reason"] = "TIMEOUT" if successes == trials else "REQUIRES_BOOST"
            quarantined.append(entry)

    return dict(map=map_name, trials=trials, timeout_sec=timeout_sec,
                total=len(admitted) + len(quarantined), admitted=len(admitted),
                quarantined=len(quarantined), admitted_links=admitted,
                quarantined_links=quarantined)

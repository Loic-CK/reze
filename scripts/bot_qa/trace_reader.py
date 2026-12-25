"""Little-endian v1 records from native/src/bots/brain/trace_types.h."""

import os
import stat
import struct
from dataclasses import dataclass
from pathlib import Path

HEADER_STRUCT = struct.Struct("<4sIIIII64s")
STATE_STRUCT = struct.Struct("<I3ff3hhhHHHHHHHHHBBBBBBBBBBBB4s")
EVENT_STRUCT = struct.Struct("<II3fIIHHHHBBBB4s15sB4s")
RECORD_KIND_STATE = 1
RECORD_KIND_EVENT = 2
EVENT_NAMES = {
    1: "IausSwitch", 2: "SoInteract", 3: "LinkTraverse", 4: "StuckTransition",
    5: "FlowDisconnect", 6: "LaserDodge", 7: "StageTriggerFired",
    8: "InfectionOrDeath", 9: "TickBudgetSpike",
}
MAX_BYTES = 128 * 1024 * 1024


@dataclass(slots=True)
class TraceHeader:
    magic: bytes
    version: int
    bsp_checksum: int
    seed: int
    record_size: int
    reserved: int
    map_name: str

    @property
    def nav_hash(self) -> int:
        return self.reserved


@dataclass(slots=True)
class StateFrame:
    tick: int
    pos: tuple[float, float, float]
    flow_dist: float
    vel: tuple[int, int, int]
    view_yaw_q: int
    move_yaw_q: int
    nav_poly_id: int
    target_so_id: int
    win_score_q16: int
    runup_score_q16: int
    steer_div_deg_q8: int
    stall_ms: int
    ground_ent_id: int
    active_link_id: int
    tick_cpu_us: int
    bot_id: int
    team_flags: int
    iaus_win_id: int
    iaus_runup_id: int
    colr_pct: int
    danger_max_q8: int
    interest_max_q8: int
    unmasked_sectors: int
    zero_cons_id: int
    hold_state_flags: int
    combat_target_id: int
    record_kind: int
    reserved: bytes

    @property
    def pm_msec(self) -> int:
        return self.reserved[0]

    @property
    def pm_flags(self) -> int:
        return self.reserved[1]

    @property
    def steer_div_deg(self):
        return self.steer_div_deg_q8 / 256.0

    @property
    def win_score(self):
        return self.win_score_q16 * 4.0 / 65535

    @property
    def runup_score(self):
        return self.runup_score_q16 * 4.0 / 65535


@dataclass(slots=True)
class EventRecord:
    tick: int
    entity_or_link_id: int
    pos: tuple[float, float, float]
    aux0: int
    aux1: int
    score0_q16: int
    score1_q16: int
    flags: int
    detail0: int
    bot_id: int
    event_type: int
    action_old: int
    action_new: int
    cons_q8: bytes
    pad: bytes
    record_kind: int
    reserved: bytes

    @property
    def name(self):
        return EVENT_NAMES.get(self.event_type, f"Unknown ({self.event_type})")


@dataclass(slots=True)
class TraceData:
    header: TraceHeader
    states: list[StateFrame]
    events: list[EventRecord]


def parse_trace_bytes(data: bytes) -> TraceData:
    if len(data) < HEADER_STRUCT.size:
        raise ValueError("truncated trace header")
    *fields, raw_name = HEADER_STRUCT.unpack_from(data)
    header = TraceHeader(*fields, raw_name.split(b"\0", 1)[0].decode("utf-8", "replace"))
    if header.magic != b"RZTR":
        raise ValueError("bad trace magic")
    if header.version != 1:
        raise ValueError("unsupported trace version")
    if header.record_size != STATE_STRUCT.size:
        raise ValueError("invalid trace record size")
    if (len(data) - HEADER_STRUCT.size) % header.record_size:
        raise ValueError("truncated trace record")

    trace = TraceData(header, [], [])
    for offset in range(HEADER_STRUCT.size, len(data), header.record_size):
        kind = data[offset + 59]
        if kind == RECORD_KIND_STATE:
            s = STATE_STRUCT.unpack_from(data, offset)
            trace.states.append(StateFrame(s[0], s[1:4], s[4], s[5:8], *s[8:]))
        elif kind == RECORD_KIND_EVENT:
            e = EVENT_STRUCT.unpack_from(data, offset)
            trace.events.append(EventRecord(e[0], e[1], e[2:5], *e[5:]))
        else:
            raise ValueError(f"unknown record kind {kind} at offset {offset}")
    return trace


def _open_parent(path: Path) -> int:
    """Pin each directory without following even intermediate symlinks."""
    if not path.name or ".." in path.parts or "\0" in str(path):
        raise ValueError("invalid file path")
    flags = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_NONBLOCK
    parent = os.open(path.anchor or ".", flags)
    try:
        for part in path.parent.parts[bool(path.anchor):]:
            child = os.open(part, flags, dir_fd=parent)
            os.close(parent)
            parent = child
        return parent
    except BaseException:
        os.close(parent)
        raise


def load_trace_file(path) -> TraceData:
    path = Path(path)
    try:
        parent = _open_parent(path)
        try:
            fd = os.open(path.name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=parent)
        finally:
            os.close(parent)
        try:
            info = os.fstat(fd)
            if not stat.S_ISREG(info.st_mode) or info.st_size > MAX_BYTES:
                raise ValueError("expected a regular trace file up to 128 MiB")
            with os.fdopen(fd, "rb", closefd=False) as stream:
                data = stream.read(info.st_size + 1)
            if len(data) != info.st_size:
                raise ValueError("trace size changed during read")
        finally:
            os.close(fd)
    except OSError as exc:
        raise ValueError(f"cannot open or read trace: {exc}") from exc
    return parse_trace_bytes(data)

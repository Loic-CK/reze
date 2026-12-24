"""Standalone, script-free bot diagnostics."""

import html
import json
import math
import os
import stat
from collections import defaultdict
from pathlib import Path

from .invariants import Attribution, TraceKpis, disconnected, interaction_failed, stalled
from .trace_reader import TraceData, _open_parent

_STYLE = """
:root{color-scheme:dark;font:16px/1.5 system-ui;background:#0b1220;color:#e3edf8}
body{max-width:1080px;margin:auto;padding:3vw;overflow-wrap:anywhere}
h1,h2,p{margin:.5em 0}h2{font-size:1.15rem}p,th{color:#acbfd6}
section,header{background:#121e30;border:1px solid #293c53;border-radius:12px;
padding:1rem;margin:1rem 0;overflow:auto}
header{border-left:5px solid #ff6978}header.pass{border-color:#47dfab}
svg{width:100%;background:#09111c;border-radius:8px}
table{width:100%;border-collapse:collapse;font-variant-numeric:tabular-nums}
th,td{text-align:left;padding:.35rem .6rem;border-bottom:1px solid #293c53}
td:last-child{text-align:right}pre{white-space:pre-wrap}
.green{color:#47dfab}.gold{color:#ffcb54}.red{color:#ff6978}
"""


def _esc(value):
    return html.escape(str(value), quote=True)


def _plot(states):
    bots = defaultdict(list)
    for f in states:
        if math.isfinite(f.pos[0]) and math.isfinite(f.pos[1]):
            bots[f.bot_id].append(f)
    if not bots:
        return "<p>No finite XY samples.</p>"

    def bounds(axis):
        values = [f.pos[axis] for frames in bots.values() for f in frames]
        return min(values), max(values)

    xmin, xmax = bounds(0)
    ymin, ymax = bounds(1)
    scale = min(920 / max(1, xmax - xmin), 460 / max(1, ymax - ymin))

    def xy(f):
        x = 480 + (f.pos[0] - (xmin + xmax) / 2) * scale
        y = 250 - (f.pos[1] - (ymin + ymax) / 2) * scale
        return f"{x:.2f}", f"{y:.2f}"

    lines = ['<svg viewBox="0 0 960 500" xmlns="http://www.w3.org/2000/svg" role="img">',
             '<title>Bot trajectories in world XY</title>']
    markers = []

    def mark(f, color, radius, label):
        x, y = xy(f)
        title = _esc(f"Bot {f.bot_id} · tick {f.tick} · {label}")
        markers.append(f'<circle cx="{_esc(x)}" cy="{_esc(y)}" r="{_esc(radius)}" '
                       f'fill="{_esc(color)}"><title>{title}</title></circle>')

    for bot, frames in sorted(bots.items()):
        frames.sort(key=lambda f: f.tick)
        points = " ".join(",".join(xy(f)) for f in frames)
        hue = (bot * 137 + 65) % 360
        lines.append(f'<polyline fill="none" stroke="hsl({_esc(hue)},75%,70%)" stroke-width="2" '
                     f'points="{_esc(points)}"><title>Bot {_esc(bot)}</title></polyline>')
        mark(frames[0], "#47dfab", 8, "start")
        best = min((f for f in frames if math.isfinite(f.flow_dist)),
                   key=lambda f: f.flow_dist, default=None)
        if best:
            mark(best, "#ffcb54", 6, "best flow")
        for f in frames:
            if disconnected(f) or stalled(f):
                mark(f, "#ff6978", 3, "flow disconnect" if disconnected(f) else "stall")
    return "".join(lines + markers) + "</svg>"


def _events(events):
    # Bound the shortlist even when the input contains millions of events.
    top = []
    for e in events:
        if interaction_failed(e) or e.event_type == 5:
            priority = 0
        elif e.event_type == 9:
            priority = 1
        elif e.event_type in (4, 8, 1, 6):
            priority = {4: 2, 8: 3, 1: 4, 6: 5}[e.event_type]
        else:
            continue
        key = (priority, -e.detail0 if priority == 1 else 0, e.tick, e.bot_id)
        if len(top) < 25 or key < top[-1][0]:
            top.append((key, e))
            top.sort(key=lambda item: item[0])
            del top[25:]
    if not top:
        return "<p>No anomalous events.</p>"
    rows = []
    for _, e in top:
        cells = (e.tick, e.bot_id, e.name, e.entity_or_link_id, e.flags, e.detail0)
        rows.append("<tr>" + "".join(f"<td>{_esc(v)}</td>" for v in cells) + "</tr>")
    return ("<table><tr><th>Tick</th><th>Bot</th><th>Event</th><th>Entity / link</th>"
            "<th>Flags</th><th>Detail</th></tr>" + "".join(rows) + "</table>")


def generate_html_report(trace: TraceData, kpis: TraceKpis, attribution: Attribution,
                         verify_report: dict | None = None) -> str:
    name = _esc(trace.header.map_name)
    status = "pass" if attribution.passed else "fail"
    reasons = "".join(f"<li>{_esc(r)}</li>" for r in attribution.reasons)
    verify = ""
    if verify_report is not None:
        summary = json.dumps(verify_report, ensure_ascii=False, indent=2)
        verify = f"<section><h2>Stage -1 verification</h2><pre>{_esc(summary)}</pre></section>"
    rows = []
    for key, value in kpis.to_dict().items():
        display = f"{value:.6g}" if isinstance(value, float) else value
        rows.append(f"<tr><th>{_esc(key)}</th><td>{_esc(display)}</td></tr>")
    return f"""<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>ReZE · {name}</title><style>{_STYLE}</style></head>
<body><main><p>ReZE / BOT QA · Seed {_esc(trace.header.seed)}</p><h1>{name}</h1>
<header class="{_esc(status)}"><strong>{_esc(status.upper())} · Layer {_esc(attribution.layer_num)}
— {_esc(attribution.layer_name)}</strong><ul>{reasons}</ul></header>
<section><h2>Trajectories · XY</h2>
<p><span class="green">● Start</span> · <span class="gold">● Best flow</span> ·
<span class="red">● Stall or flow disconnect</span></p>{_plot(trace.states)}</section>
{verify}<section><h2>Trace KPIs</h2><table>{"".join(rows)}</table></section>
<section><h2>Top 25 anomalous events</h2>{_events(trace.events)}</section>
</main></body></html>"""


def write_html_report(path, html_text: str) -> Path:
    path = Path(path)
    try:
        parent = _open_parent(path)
        try:
            try:
                mode = os.stat(path.name, dir_fd=parent, follow_symlinks=False).st_mode
            except FileNotFoundError:
                pass
            else:
                if not stat.S_ISREG(mode):
                    raise ValueError("report destination must be a regular file")
            tmp = ".bot-qa-" + os.urandom(16).hex()
            flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW
            fd = os.open(tmp, flags, 0o600, dir_fd=parent)
            try:
                with os.fdopen(fd, "w", encoding="utf-8") as stream:
                    stream.write(html_text)
                    stream.flush()
                    os.fsync(stream.fileno())
                os.replace(tmp, path.name, src_dir_fd=parent, dst_dir_fd=parent)
            except BaseException:
                os.unlink(tmp, dir_fd=parent)
                raise
        finally:
            os.close(parent)
    except OSError as exc:
        raise ValueError(f"cannot write report: {exc}") from exc
    return path

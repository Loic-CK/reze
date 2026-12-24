"""Pack by native byte offsets independently of the reader's format strings."""

import math
import os
import struct
import unittest
from pathlib import Path

from scripts.bot_qa import trace_reader as reader
from scripts.bot_qa.invariants import TraceKpis, attribute_failure, compute_kpis
from scripts.bot_qa.report_html import generate_html_report, write_html_report


def header(magic=b"RZTR", version=1, size=64, name=b"ze_test"):
    return struct.pack("<4s5I64s", magic, version, 0xFFFFFFFF, 123, size, 42, name)


def state(tick=0, bot=1, x=0, flow=100, poly=9, speed=0, cpu=100,
          stall=0, hold=0, colr=0, sectors=4, zero=0, steer=0):
    b = bytearray(64)
    struct.pack_into("<I4f", b, 0, tick, x, 20, -8, flow)
    struct.pack_into("<5h", b, 20, speed, -1, 2, -18000, 17500)
    struct.pack_into("<9H", b, 30, poly, 12, 65535, 32768, steer, stall, 13, 14, cpu)
    struct.pack_into("<12B", b, 48, bot, 129, 2, 3, colr, 211, 210, sectors, zero, hold, 8, 1)
    b[60:] = b"tail"
    return bytes(b)


def event(kind, tick=0, bot=1, flags=0, detail=0):
    b = bytearray(64)
    struct.pack_into("<II3fII", b, 0, tick, 4000000000, 1, 2, 3, 41, 42)
    struct.pack_into("<4H4B", b, 28, 55555, 44444, flags, detail, bot, kind, 6, 7)
    struct.pack_into("<4s15sB4s", b, 40, b"cons", b"p" * 15, 2, b"tail")
    return bytes(b)


def trace(*records):
    return reader.parse_trace_bytes(header() + b"".join(records))


class BinaryTests(unittest.TestCase):
    def test_native_offsets(self):
        for fmt, size in [(reader.HEADER_STRUCT, 88), (reader.STATE_STRUCT, 64),
                          (reader.EVENT_STRUCT, 64)]:
            self.assertEqual(struct.calcsize(fmt.format), size)
        data = trace(event(9, 123, 32, 50000, 710), state(456, 30, speed=-32768,
                                                        cpu=65535, steer=19264))
        h = data.header
        self.assertEqual((h.bsp_checksum, h.seed, h.reserved, h.map_name),
                         (0xFFFFFFFF, 123, 42, "ze_test"))
        f, = data.states
        self.assertEqual((f.tick, f.pos, f.vel, f.view_yaw_q, f.move_yaw_q),
                         (456, (0, 20, -8), (-32768, -1, 2), -18000, 17500))
        self.assertEqual((f.win_score, f.steer_div_deg, f.tick_cpu_us, f.bot_id, f.reserved),
                         (4, 75.25, 65535, 30, b"tail"))
        self.assertAlmostEqual(f.runup_score, 32768 * 4 / 65535)
        e, = data.events
        self.assertEqual((e.tick, e.entity_or_link_id, e.pos, e.aux0, e.aux1),
                         (123, 4000000000, (1, 2, 3), 41, 42))
        self.assertEqual((e.score0_q16, e.score1_q16, e.flags, e.detail0, e.bot_id, e.name),
                         (55555, 44444, 50000, 710, 32, "TickBudgetSpike"))
        self.assertEqual((e.action_old, e.action_new, e.cons_q8, e.pad, e.record_kind, e.reserved),
                         (6, 7, b"cons", b"p" * 15, 2, b"tail"))

    def test_invalid(self):
        for data in [header()[:-1], header(b"FAIL"), header(version=2), header(size=63),
                     header() + state()[:-1], header() + bytes(64)]:
            with self.subTest(data=data), self.assertRaises(ValueError):
                reader.parse_trace_bytes(data)


class FileTests(unittest.TestCase):
    def setUp(self):
        self.root = Path("/tmp") / ("reze-qa-" + os.urandom(16).hex())
        self.root.mkdir(mode=0o700)
        self.addCleanup(self.root.rmdir)

    def path(self, name):
        path = self.root / name
        self.addCleanup(path.unlink, missing_ok=True)
        return path

    def test_hardened_read(self):
        src = self.path("bot.rezetrace")
        src.write_bytes(header() + state())
        self.assertEqual(len(reader.load_trace_file(src).states), 1)
        link = self.path("link")
        link.symlink_to(src)
        parent = self.path("dirlink")
        parent.symlink_to(self.root)
        fifo = self.path("fifo")
        os.mkfifo(fifo)
        huge = self.path("large")
        huge.touch()
        os.truncate(huge, 128 * 1024**2 + 1)
        for path in [link, parent / src.name, fifo, huge, self.root, self.root / "missing",
                     self.root / ".." / self.root.name / src.name, str(src) + "\0"]:
            with self.subTest(path=path), self.assertRaises(ValueError):
                reader.load_trace_file(path)

    @unittest.skipUnless(Path("/proc/self/fd").is_dir(), "requires procfs")
    def test_directory_rejection_closes_descriptor(self):
        before = len(os.listdir("/proc/self/fd"))
        with self.assertRaises(ValueError):
            reader.load_trace_file(self.root)
        self.assertEqual(len(os.listdir("/proc/self/fd")), before)

    def test_atomic_report(self):
        dst = self.path("report.html")
        self.assertEqual(write_html_report(dst, "old"), dst)
        inode = dst.stat().st_ino
        write_html_report(dst, "new")
        self.assertNotEqual(dst.stat().st_ino, inode)
        link = self.path("redirect")
        link.symlink_to(dst)
        with self.assertRaises(ValueError):
            write_html_report(link, "bad")
        with self.assertRaises(ValueError):
            write_html_report(dst, "\ud800")
        self.assertEqual(dst.read_text(), "new")


class InvariantTests(unittest.TestCase):
    def test_gate_and_layers(self):
        cases = [
            ("NO_DATA", trace(event(5))),
            ("PERF_BUDGET", trace(state(cpu=650, poly=65535))),
            ("NAVMESH_TOPOLOGY", trace(state(flow=math.inf), event(2, flags=1))),
            ("SMARTOBJECT_BSP_BINDING", trace(state(zero=1), event(2, detail=1))),
            ("IAUS_TACTICAL_ARBITER", trace(state(zero=1, sectors=0))),
            ("LOCOMOTION_STEERING", trace(state(stall=400, colr=55))),
            ("COMBAT_OVERRIDE", trace(state(colr=26))),
            ("CLEAN", trace(state(cpu=649))),
        ]
        for number, (name, data) in enumerate(cases):
            with self.subTest(name=name):
                a = attribute_failure(compute_kpis(data))
                self.assertEqual(a.layer_name, name)
                self.assertEqual(a.layer_num, number - 1 if 2 <= number <= 6 else 0)
                self.assertEqual(a.to_dict()["passed"], name == "CLEAN")
                self.assertEqual(bool(a.reasons), not a.passed)

    def test_thresholds(self):
        k = TraceKpis(state_count=1, flow_disconnect_ratio=.05, action_thrashing_hz=2.5,
                      zero_cons_ratio=.30, stall_ratio=.04, unmasked_zero_ratio=.05,
                      mean_steer_div_deg=75, colr_pct=25, spawn_dwell_sec=12)
        self.assertTrue(attribute_failure(k, {"passed": True}).passed)
        for report in [{"passed": False}, {"offMeshInvalid": 1}, {"disconnectedSpawns": 1}]:
            self.assertEqual(attribute_failure(k, report).layer_num, 1)
        k.spawn_dwell_sec += .01
        self.assertEqual(attribute_failure(k).layer_num, 5)
        k.mean_steer_div_deg += .01
        self.assertEqual(attribute_failure(k).layer_num, 4)

    def test_progress_and_counts(self):
        k = compute_kpis(trace(state(flow=200), state(bot=2), state(50, flow=40),
                               state(50, bot=2, flow=80), state(bot=3, flow=math.nan),
                               state(100, poly=65535), event(2), event(3, flags=1),
                               event(4), event(5), event(6)))
        self.assertEqual((k.state_count, k.event_count, k.bot_count), (6, 5, 3))
        self.assertEqual((k.flow_progress_pct, k.median_flow_progress_pct), (80, 50))
        self.assertAlmostEqual(k.flow_disconnect_ratio, 1 / 3)
        self.assertEqual((k.so_interact_timeouts, k.link_failures, k.flow_disconnect_events,
                          k.stuck_transitions, k.laser_dodges), (0, 1, 1, 1, 1))

    def test_hold_gating(self):
        held = [state(i * 50, hold=2, stall=500, colr=98) for i in range(300)]
        k = compute_kpis(trace(*held))
        self.assertTrue(attribute_failure(k).passed)
        self.assertEqual((k.spawn_dwell_sec, k.colr_pct, k.colr_p95_pct, k.stall_ratio), (0, 0, 0, 0))
        k = compute_kpis(trace(state(), state(10, bot=2), state(300, x=512, colr=20),
                               state(500, x=513), state(1200)))
        self.assertAlmostEqual(k.spawn_dwell_sec, .4)
        self.assertEqual((k.colr_pct, k.colr_p95_pct), (4, 20))

    def test_rolling_windows(self):
        switches = [event(1, i * 375) for i in range(9)]
        k = compute_kpis(trace(state(), *switches, event(1, 100, 2)))
        self.assertAlmostEqual(k.action_thrashing_hz, 8 / 3)
        self.assertEqual(attribute_failure(k).layer_num, 3)
        for tick, expected in [(4000, 19), (4001, 0)]:
            k = compute_kpis(trace(state(), state(2000, x=100), state(tick, x=10)))
            self.assertEqual(k.path_tortuosity, expected)
            self.assertEqual(k.tortuosity_livelock, bool(expected))

    def test_cpu_and_quantization(self):
        k = compute_kpis(trace(*(state(t, steer=256) for t in range(99)),
                               state(99, cpu=701, steer=256), event(9, 99), event(9, 100)))
        self.assertEqual((k.p99_tick_cpu_us, k.max_tick_cpu_us, k.tick_spikes_700us), (100, 701, 2))
        self.assertEqual(k.to_dict()["mean_steer_div_deg"], 1)

    def test_report(self):
        xss = "<script>alert(1)</script>"
        data = reader.parse_trace_bytes(header(name=xss.encode()) + state(stall=500)
                                        + state(50, x=100) + event(5) * 30)
        k = compute_kpis(data)
        out = generate_html_report(data, k, attribute_failure(k), {"warnings": [xss]})
        self.assertTrue(out.lower().startswith("<!doctype html>"))
        for part in ["<svg", "<polyline", "<circle", "Stage -1", "LOCOMOTION_STEERING", "</html>"]:
            self.assertIn(part, out)
        self.assertNotIn(xss, out)
        self.assertGreaterEqual(out.count("&lt;script&gt;alert(1)&lt;/script&gt;"), 3)
        self.assertEqual(out.count("FlowDisconnect"), 25)


if __name__ == "__main__":
    unittest.main()

"""Pack by native byte offsets independently of the reader's format strings."""

import io
import json
import math
import os
import struct
import subprocess
import tempfile
import unittest
from unittest.mock import Mock, patch
from pathlib import Path

from scripts import bot_train
from scripts.bot_qa import curriculum, ghost_gate, triage
from scripts.bot_qa import trace_reader as reader
from scripts.bot_qa.invariants import TraceKpis, attribute_failure, compute_kpis, evaluate_checkpoints, stalled
from scripts.bot_qa.report_html import generate_html_report, write_html_report


def header(magic=b"RZTR", version=1, size=64, name=b"ze_test"):
    return struct.pack("<4s5I64s", magic, version, 0xFFFFFFFF, 123, size, 42, name)


def state(tick=0, bot=1, x=0, flow=100, poly=9, speed=0, cpu=100,
          stall=0, hold=0, colr=0, sectors=4, zero=0, steer=0,
          y=20, danger=211, interest=210, z=-8, iaus=2):
    b = bytearray(64)
    struct.pack_into("<I4f", b, 0, tick, x, y, z, flow)
    struct.pack_into("<5h", b, 20, speed, -1, 2, -18000, 17500)
    struct.pack_into("<9H", b, 30, poly, 12, 65535, 32768, steer, stall, 13, 14, cpu)
    struct.pack_into("<12B", b, 48, bot, 129, iaus, 3, colr, danger, interest, sectors, zero, hold, 8, 1)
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


def frames(count=10, **kwargs):
    return [state(i * 50, **kwargs) for i in range(count)]


def moving_frames(bots=1):
    return [state(i * 50, bot=bot, x=10 * i, y=48 * bot, flow=200 - 10 * i, speed=200)
            for i in range(12) for bot in range(1, bots + 1)]


class GhostGateTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.path = Path(tmp.name) / "route.rezeghost"
        data = bytearray(20 + 25 + 13 + 42 + 84)
        struct.pack_into("<4sII4H", data, 0, b"RZGH", 1, 123, 1, 1, 1, 1)
        struct.pack_into("<HffHB", data, 32, 7, .5, .25, 0, 1)
        struct.pack_into("<HB", data, 45, 0, 2)
        struct.pack_into("<6f", data, 58, 1, 2, 3, 4, 5, 6)
        struct.pack_into("<HHff", data, 82, 7, 9, 16, 250)
        struct.pack_into("<HBBh", data, 94, 513, 1, 0, -1)
        struct.pack_into("<64s", data, 100, b"lever")
        struct.pack_into("<HfH", data, 176, 9, 1.5, 2)
        self.path.write_bytes(data)

    def test_links(self):
        self.assertEqual(ghost_gate.load_ghost_links(self.path), [
            dict(start=[1, 2, 3], end=[4, 5, 6], start_poly=7, end_poly=9,
                 radius=16, takeoff_speed=250, flags=513, type=1, bidirectional=False,
                 vehicle_idx=-1)])
        alias = self.path.with_suffix(".link")
        alias.symlink_to(self.path)
        with self.assertRaises(OSError):
            ghost_gate.load_ghost_links(alias)
        data = self.path.read_bytes()
        for bad in (data[:-1], data + b"x", data[:90] + struct.pack("<f", math.nan) + data[94:]):
            self.path.write_bytes(bad)
            with self.assertRaises(ValueError):
                ghost_gate.load_ghost_links(self.path)

    def test_solo_trials(self):
        calls = []

        def trial(link, index, port):
            calls.append((link, index, port))
            return link != 1 or index != 2, 3.5 if link and index == 2 else 3.0

        result = ghost_gate.evaluate_candidate_links(range(3), map_name="ze_test", trial_runner=trial)
        self.assertEqual(calls, [(link, i, 27099) for link in range(3) for i in range(5)])
        self.assertEqual(result["admitted"], 1)
        self.assertEqual(result["admitted_links"][0]["link"], 0)
        self.assertEqual(result["quarantined"], 2)
        self.assertEqual([(row["successes"], row["reason"]) for row in result["quarantined_links"]],
                         [(4, "REQUIRES_BOOST"), (5, "TIMEOUT")])

    def test_invalid_gate(self):
        for opts in (dict(port_base=27098), dict(port_base=28000), dict(map_name="../route"),
                     dict(trials=0), dict(timeout_sec=math.nan), dict(timeout_sec=0)):
            with self.assertRaises(ValueError):
                ghost_gate.evaluate_candidate_links([], dry_run=True, **{"map_name": "route", **opts})
        with self.assertRaises(ValueError):
            ghost_gate.evaluate_candidate_links([{}], map_name="route")
        with self.assertRaises(ValueError):
            ghost_gate.evaluate_candidate_links([{}], map_name="route",
                                                trial_runner=lambda *_: (True, math.nan))

    def test_gate_cli(self):
        out = self.path.with_suffix(".json")
        args = ["ghost-gate", str(self.path), "--map", "route", "--out", str(out),
                "--trials", "6", "--timeout", "2.5", "--port-base", "27099"]
        with patch("sys.stderr", new_callable=io.StringIO):
            self.assertEqual(bot_train.main(args), 1)
            self.assertEqual(bot_train.main(args + ["--dry-run", "--out", str(self.path)]), 1)
        self.assertFalse(out.exists())
        self.assertEqual(bot_train.main(args + ["--dry-run"]), 0)
        report = json.loads(out.read_text())
        self.assertEqual((report["trials"], report["timeout_sec"]), (6, 2.5))
        self.assertEqual((report["admitted"], report["quarantined"]), (0, 1))
        self.assertEqual(report["quarantined_links"][0]["reason"], "DRY_RUN_SKIPPED")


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
    def test_insufficient_evidence(self):
        self.assertEqual(attribute_failure({}).layer_name, "INSUFFICIENT_EVIDENCE")
        for count in (0, 1, 9):
            with self.subTest(count=count):
                result = attribute_failure(compute_kpis(trace(*frames(count))))
                self.assertEqual(result.to_dict(), dict(
                    layer_num=0, layer_name="INSUFFICIENT_EVIDENCE", passed=False,
                    reasons=["Insufficient telemetry frames (<10)"]))

    def test_stationary_spawn_without_combat(self):
        k = compute_kpis(trace(*frames(600, hold=0, colr=0)))
        self.assertEqual((k.spawn_dwell_sec, k.flow_progress_pct, k.colr_pct), (30, 0, 0))
        result = attribute_failure(k)
        self.assertFalse(result.passed)
        self.assertEqual(result.layer_name, "LOCOMOTION_STEERING")
        self.assertEqual(result.reasons, ["Spawn dwell >12s with negligible progress"])

    def test_skipped_steering_is_not_saturation(self):
        skipped = frames(sectors=0, danger=0, interest=0)
        k = compute_kpis(trace(*skipped))
        self.assertEqual(k.unmasked_zero_ratio, 0.0)
        self.assertTrue(attribute_failure(k).passed)
        mixed = trace(*skipped, state(500, sectors=0, danger=1, interest=0),
                      state(550, sectors=0, danger=0, interest=1))
        self.assertEqual(compute_kpis(mixed).unmasked_zero_ratio, 2 / 12)

    def test_tortuosity_resets_on_respawn_but_detects_orbits(self):
        runs = [state(i * 50, x=10 * (i % 13)) for i in range(26)]
        self.assertLessEqual(compute_kpis(trace(*runs)).path_tortuosity, 1.5)
        orbit = [state(i * 50, x=32 * math.cos(i * math.pi / 8),
                       y=32 * math.sin(i * math.pi / 8)) for i in range(16)]
        self.assertGreater(compute_kpis(trace(*orbit)).path_tortuosity, 3.0)

    def test_tortuosity_excludes_defend_arrival_and_board_vehicle(self):
        def orbit(**kwargs):
            return [state(i * 50, x=32 * math.cos(i * math.pi / 8),
                          y=32 * math.sin(i * math.pi / 8), **kwargs) for i in range(16)]

        for label, kwargs in (
            ("hold_defend", dict(hold=2, flow=5000, iaus=0)),
            ("arrival_wait", dict(flow=64, iaus=0)),
            ("board_vehicle_near", dict(flow=512, iaus=4)),
        ):
            with self.subTest(case=label):
                k = compute_kpis(trace(*orbit(**kwargs)))
                self.assertFalse(k.tortuosity_livelock)
                self.assertEqual(k.path_tortuosity, 0.0)

        mid_track = compute_kpis(trace(*orbit(flow=5000, iaus=0)))
        self.assertTrue(mid_track.tortuosity_livelock)
        self.assertGreater(mid_track.path_tortuosity, 3.0)

    def test_gate_and_layers(self):
        cases = [
            ("INSUFFICIENT_EVIDENCE", trace(event(5))),
            ("PERF_BUDGET", trace(*frames(cpu=650, poly=65535))),
            ("NAVMESH_TOPOLOGY", trace(*frames(flow=math.inf), event(2, flags=1))),
            ("SMARTOBJECT_BSP_BINDING", trace(*frames(zero=1), event(2, detail=1))),
            ("IAUS_TACTICAL_ARBITER", trace(*frames(zero=1, sectors=0))),
            ("LOCOMOTION_STEERING", trace(*frames(stall=400, colr=55))),
            ("COMBAT_OVERRIDE", trace(*frames(colr=26))),
            ("CLEAN", trace(*frames(cpu=649))),
        ]
        for number, (name, data) in enumerate(cases):
            with self.subTest(name=name):
                a = attribute_failure(compute_kpis(data))
                self.assertEqual(a.layer_name, name)
                self.assertEqual(a.layer_num, number - 1 if 2 <= number <= 6 else 0)
                self.assertEqual(a.to_dict()["passed"], name == "CLEAN")
                self.assertEqual(bool(a.reasons), not a.passed)

    def test_thresholds(self):
        k = TraceKpis(state_count=10, flow_disconnect_ratio=.05, action_thrashing_hz=2.5,
                      zero_cons_ratio=.30, stall_ratio=.04, unmasked_zero_ratio=.05,
                      mean_steer_div_deg=75, colr_pct=25, spawn_dwell_sec=12)
        self.assertTrue(attribute_failure(k, {"passed": True}).passed)
        self.assertEqual(attribute_failure(k.to_dict()), attribute_failure(k))
        for report in [{"passed": False}, {"offMeshInvalid": 1}, {"disconnectedSpawns": 1}]:
            self.assertEqual(attribute_failure(k, report).layer_num, 1)
        k.spawn_dwell_sec += .01
        self.assertEqual(attribute_failure(k).layer_num, 4)
        k.flow_progress_pct = 5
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

    def test_hysteresis_is_not_defense(self):
        for flags in (1, 2, 3):
            with self.subTest(flags=flags):
                data = trace(*(state(i * 50, hold=flags, stall=500, colr=80) for i in range(10)))
                self.assertEqual(stalled(data.states[0]), flags == 1)
                k = compute_kpis(data)
                self.assertEqual((k.spawn_dwell_sec, k.colr_pct, k.stall_ratio),
                                 (.5, 80, 1) if flags == 1 else (0, 0, 0))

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
        k = compute_kpis(trace(*frames(), *switches, event(1, 100, 2)))
        self.assertAlmostEqual(k.action_thrashing_hz, 8 / 3)
        self.assertEqual(attribute_failure(k).layer_num, 3)
        for tick, expected in [(4000, 15), (4001, 0)]:
            k = compute_kpis(trace(state(), state(2000, x=80), state(tick, x=10)))
            self.assertEqual(k.path_tortuosity, expected)
            self.assertEqual(k.tortuosity_livelock, bool(expected))

    def test_cpu_and_quantization(self):
        k = compute_kpis(trace(*(state(t, steer=256) for t in range(99)),
                               state(99, cpu=701, steer=256), event(9, 99), event(9, 100)))
        self.assertEqual((k.p99_tick_cpu_us, k.max_tick_cpu_us, k.tick_spikes_700us), (100, 701, 2))
        self.assertEqual(k.to_dict()["mean_steer_div_deg"], 1)

    def test_report(self):
        xss = "<script>alert(1)</script>"
        data = reader.parse_trace_bytes(header(name=xss.encode()) + b"".join(frames(stall=500))
                                        + state(500, x=50) + event(5) * 30)
        k = compute_kpis(data)
        out = generate_html_report(data, k, attribute_failure(k), {"warnings": [xss]})
        self.assertTrue(out.lower().startswith("<!doctype html>"))
        for part in ["<svg", "<polyline", "<circle", "Stage -1", "LOCOMOTION_STEERING", "</html>"]:
            self.assertIn(part, out)
        self.assertNotIn(xss, out)
        self.assertGreaterEqual(out.count("&lt;script&gt;alert(1)&lt;/script&gt;"), 3)
        self.assertEqual(out.count("FlowDisconnect"), 25)


class CurriculumTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.trace = self.root / "ze_test.rezetrace"
        self.trace.write_bytes(header() + b"".join(moving_frames()))

    def test_guards_before_dispatch(self):
        runner = Mock()
        for opts in ({"port_base": 27098}, {"port_base": 28000}, {"port_base": True},
                     {"port_base": 27999, "workers": 2}, {"workers": 0}, {"stages": [4]},
                     {"stage_sec": math.nan}, {"seed": "1\nCMD quit"}):
            with self.subTest(opts=opts), self.assertRaises(ValueError):
                curriculum.run_curriculum(["ze_test"], stage_runner=runner, **opts)
        for name in ("../ze_test", "/test", "-map", "a.bsp", "a\n", "a;quit"):
            with self.subTest(name=name), self.assertRaises(ValueError):
                curriculum.run_curriculum([name], stage_runner=runner)
        runner.assert_not_called()

    def test_injected_reports(self):
        verify = {"passed": False, "disconnectedSpawns": 1}

        def runner(stage, name, port, seed, previous):
            self.assertEqual((name, port, seed), ("ze_test", 27099, 123))
            if stage == -1:
                self.assertIsNone(previous)
                return verify, None, 0
            self.assertEqual(previous, verify)
            return None, self.trace, 0

        out = self.root / "reports"
        summary = curriculum.run_curriculum(["ze_test"], seed=123, stage_runner=runner, out_dir=out)
        self.assertEqual(json.loads((out / "summary.json").read_text()), summary)
        self.assertFalse(summary["passed"])
        self.assertEqual([r["stage"] for r in summary["results"]], [-1, 0, 1, 2])
        for row in summary["results"]:
            self.assertEqual(row["layer"], "NAVMESH_TOPOLOGY")
            base = f"ze_test_stage{row['stage']}"
            self.assertIn("NAVMESH_TOPOLOGY", (out / f"{base}.html").read_text())
            report = json.loads((out / f"{base}.json").read_text())
            self.assertEqual(report["verify_report"], verify)
            self.assertEqual(report["kpis"]["state_count"], 12 if row["stage"] >= 0 else 0)

    def test_offline_verification(self):
        bsp = self.root / "ze_test.bsp"
        bsp.touch()
        nav = self.root / "nav"
        with patch.object(subprocess, "run") as run:
            for payload, layer in [('{"passed":true}', "CLEAN"),
                                   ('{"passed":false}', "NAVMESH_TOPOLOGY"),
                                   ('{"passed":true,"invalidReverseLinks":"1"}', "RUNNER_ERROR"),
                                   ('{"passed":true,"voxelDiscrepancyPct":NaN}', "RUNNER_ERROR"),
                                   ('invalid', "RUNNER_ERROR")]:
                run.return_value = subprocess.CompletedProcess([], 0, payload, "")
                result = curriculum.run_curriculum(["ze_test"], [-1], self.root, nav)
                self.assertEqual(run.call_args.args[0], ["reze_navbake", str(bsp),
                                                         str(nav / "ze_test.rezenav"), "--verify-json"])
                self.assertEqual(result["results"][0]["layer"], layer)

    def test_worker_assignment(self):
        def runner(stage, name, port, seed, previous):
            return {"passed": True}, None, 0

        summary = curriculum.run_curriculum(["a", "b", "c"], [-1], port_base=27998,
                                            workers=2, stage_runner=runner)
        self.assertEqual([r["port"] for r in summary["results"]], [27998, 27999, 27998])
        self.assertTrue(summary["passed"])

    def test_native_scenarios(self):
        scenarios = []

        def harness(argv, env, **kwargs):
            self.assertEqual(env["FASTDL"], "0")
            self.assertEqual(argv[1:6], ["--port", "27099", "--map", "ze_test", "--log-dir"])
            scenarios.append(Path(argv[-1]).read_text().splitlines())
            quota = next(int(line.split()[-1]) for line in scenarios[-1] if line.startswith("CMD reze_bot_quota "))
            run = moving_frames(quota)
            self.trace.write_bytes(header() + b"".join(run))
            (Path(argv[6]) / "stdout.log").write_text(
                f"[ReZE Brain] stopped=1 written={len(run)} dropped=0 path={self.trace}\n")
            return subprocess.CompletedProcess(argv, 0, "", "")

        with patch.object(subprocess, "run", harness):
            result = curriculum.run_curriculum(["ze_test"], [0, 1, 2, 3], seed=123)
            self.assertTrue(result["passed"])
            for row in result["results"]:
                self.assertEqual(row["kpis"]["flow_progress_pct"], 55)
                self.assertEqual(row["nav_hash"], 42)
                self.assertFalse(row["checkpoints"]["has_checkpoints"])
            curriculum.run_curriculum(["ze_test"], [3], fast_sim=False, stage_sec=2, seed=123)
        slow = scenarios.pop()
        self.assertIn("SLEEP 2", slow)
        self.assertFalse(any("sys_timescale" in line for line in slow))
        self.assertFalse(any("host_framerate" in line for line in slow))
        for lines, quota, mode, duration in zip(scenarios, [1, 4, 8, 16],
                                               ["stage0", "stage1", "reset", "reset"], [25, 30, 35, 40]):
            self.assertIn("METAMOD_REPLACE", lines)
            self.assertEqual([s for s in lines if s.startswith("LOAD_METAMOD")],
                             ["LOAD_METAMOD addons/reze/dlls/reze_mm_i386.so"])
            order = [lines.index(s) for s in ["CMD sys_timescale 8", f"CMD reze_bot_testmode {mode}",
                                              f"CMD reze_bot_quota {quota}", "CMD reze_bot_backend native",
                                              "CMD reze_bot_trace start 123", "WAIT_FOR entered the game 20",
                                              f"SLEEP {duration}", "CMD reze_bot_trace stop",
                                              "CMD sys_timescale 1", "CMD quit"]]
            self.assertEqual(order, sorted(order))

    def test_dispatch_and_status(self):
        with patch.object(curriculum, "run_curriculum", return_value={"passed": True}) as run, \
                patch("sys.stdout", new_callable=io.StringIO):
            self.assertEqual(bot_train.main(["curriculum", "ze_test", "--stages", "-1", "3",
                                             "--no-fast-sim", "--stage-sec", "2"]), 0)
            self.assertEqual(run.call_args.kwargs["stages"], [-1, 3])
            self.assertFalse(run.call_args.kwargs["fast_sim"])
        for prefix in ("YaPB", "Bots"):
            log = f"[ReZE {prefix}] bots=4 quota=4/4 moved=3 travel_max=120 stuck=1"
            self.assertEqual(bot_train.parse_qa_log(log)["moved"], 3)


class FaultInjectionTests(unittest.TestCase):
    def run_stages(self, stages, records, name="ze_test", verify=None):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "test.rezetrace"
            path.write_bytes(header(name=name.encode()) + b"".join(records))

            def runner(stage, *_):
                return (verify, None, 0) if stage == -1 else (None, path, 0)

            return curriculum.run_curriculum([name], stages, stage_runner=runner)["results"]

    def test_one_frame_fails_all_stages(self):
        for row in self.run_stages([0, 1, 2, 3], [state()]):
            with self.subTest(stage=row["stage"]):
                self.assertFalse(row["passed"])
                self.assertEqual(row["layer"], "INSUFFICIENT_EVIDENCE")

    def test_stationary_spawn_without_combat(self):
        row, = self.run_stages([0], frames(600, colr=0))
        self.assertEqual((row["kpis"]["spawn_dwell_sec"], row["kpis"]["colr_pct"]), (30, 0))
        self.assertFalse(row["passed"])
        self.assertEqual(row["layer"], "LOCOMOTION_STEERING")
        self.assertIn("Spawn dwell >12s with negligible progress", row["attribution"]["reasons"])

    def test_stuck_before_log_one(self):
        records = [state(i * 50, bot=bot, x=bot * 48, y=min(-2448 + i * 10, -2048),
                         z=-550, flow=2000 - min(i, 40) * 10)
                   for i in range(61) for bot in (1, 2)]
        row, = self.run_stages([1], records, "ze_jurassicpark4")
        self.assertEqual(row["kpis"]["median_flow_progress_pct"], 20)
        self.assertEqual(row["checkpoints"]["highest_by_bot"], {1: 2, 2: 2})
        self.assertEqual(row["checkpoints"]["c3_rate"], 0.0)
        self.assertFalse(row["passed"])
        self.assertEqual(row["layer"], "LOCOMOTION_STEERING")
        reason, = row["attribution"]["reasons"]
        self.assertIn("C3", reason)

    def test_link_failure_limit(self):
        run = moving_frames() + [event(3, flags=1), event(3, detail=1), event(3)]
        clean, = self.run_stages([0], run)
        self.assertTrue(clean["passed"])
        row, = self.run_stages([0], run + [event(3, flags=1)])
        self.assertEqual(row["kpis"]["link_failures"], 3)
        self.assertFalse(row["passed"])
        self.assertEqual(row["layer"], "LOCOMOTION_STEERING")
        self.assertIn("link_failures", row["attribution"]["reasons"][0])

    def test_verification_failures_carry_forward(self):
        for key, value in (("solidPolyCenters", 1), ("invalidReverseLinks", 1),
                           ("voxelDiscrepancyPct", 10.01)):
            rows = self.run_stages([-1, 0], moving_frames(), verify={"passed": True, key: value})
            for row in rows:
                with self.subTest(field=key, stage=row["stage"]):
                    self.assertFalse(row["passed"])
                    self.assertEqual(row["layer"], "NAVMESH_TOPOLOGY")
                    self.assertIn(key, row["attribution"]["reasons"][0])
        rows = self.run_stages([-1, 0], moving_frames(), verify={"passed": True, "voxelDiscrepancyPct": 10})
        self.assertTrue(all(row["passed"] for row in rows))

    def test_trace_metadata_and_events(self):
        data = trace(state()[:60] + b"\x05\x81\x00\x00", event(7), event(8), event(7))
        frame, = data.states
        self.assertEqual((data.header.nav_hash, data.header.reserved), (42, 42))
        self.assertEqual((frame.pm_msec, frame.pm_flags, frame.reserved), (5, 129, b"\x05\x81\x00\x00"))
        k = compute_kpis(data)
        self.assertEqual((k.nav_hash, k.stage_triggers_fired, k.infections_or_deaths), (42, 2, 1))

    def test_checkpoint_hits_are_independent_and_persistent(self):
        records = [state(bot=1, y=-3451), state(bot=2, y=-2850, z=-500),
                   state(bot=2, y=-1936, z=-600), state(bot=3, y=1600, z=-590),
                   state(50, bot=3, y=1600, z=-490), state(100, bot=3, y=-3500)]
        data = reader.parse_trace_bytes(header(name=b"ze_jurassicpark4") + b"".join(records))
        report = evaluate_checkpoints(data)
        self.assertEqual(report["bot_count"], 3)
        self.assertEqual(report["highest_by_bot"], {1: -1, 2: 3, 3: 7})
        self.assertEqual(report["median_checkpoint"], 3)
        self.assertEqual(report["checkpoint_rates"], dict(C0=2/3, C1=2/3, C2=1/3, C3=2/3,
                                                          C4=1/3, C5=1/3, C6=1/3, C7=1/3))
        self.assertEqual((report["c3_rate"], report["c4_rate"]), (2/3, 1/3))

    def test_checkpoint_boundaries(self):
        prefix = header(name=b"ze_jurassicpark4")
        for index, y in enumerate((-3450, -2850, -2280, -1936, -992, -450, 400, 1600)):
            with self.subTest(checkpoint=index):
                data = reader.parse_trace_bytes(prefix + state(bot=1, y=y - 1, z=-550)
                                                + state(bot=2, y=y, z=-550))
                report = evaluate_checkpoints(data)
                self.assertEqual(report["highest_by_bot"], {1: index - 1, 2: index})
                self.assertEqual(report["checkpoint_rates"][f"C{index}"], .5)
        data = reader.parse_trace_bytes(prefix + state(bot=1, y=-2850, z=-499)
                                        + state(bot=2, y=-2280, z=-591))
        self.assertEqual(evaluate_checkpoints(data)["highest_by_bot"], {1: 0, 2: 1})

    def test_stage_thresholds(self):
        for stage, bots, progress in ((0, 1, 15), (1, 2, 15), (2, 4, 10), (3, 4, 10)):
            with self.subTest(stage=stage):
                k = TraceKpis(state_count=20, bot_count=bots, flow_progress_pct=progress if stage == 0 else 90,
                              median_flow_progress_pct=progress if stage else 0)
                checkpoints = dict(has_checkpoints=True, c3_rate=(1, .5, 0, 0)[stage])
                self.assertTrue(attribute_failure(k, stage=stage, checkpoint_report=checkpoints).passed)
                if stage < 2:
                    checkpoints["c3_rate"] -= .01
                    self.assertEqual(attribute_failure(k, stage=stage, checkpoint_report=checkpoints).layer_num, 4)
                k.bot_count -= 1
                self.assertEqual(attribute_failure(k, stage=stage).layer_num, 4)
                k.bot_count += 1
                if stage == 0:
                    k.flow_progress_pct -= .01
                else:
                    k.median_flow_progress_pct -= .01
                self.assertEqual(attribute_failure(k, stage=stage).layer_num, 4)


class TriageTests(unittest.TestCase):
    def setUp(self):
        self.bundle = triage.build_triage_bundle(trace(), TraceKpis(), attribute_failure(TraceKpis()))
        self.valid = dict(bucket="CPP_LOGIC_BUG", confidence=.75, summary="Check CPU",
                          suspected_files=[], proposed_checks=["Replay"])

    def test_bundle_budget(self):
        data = trace(event(1), *(event(5, tick=i) for i in range(2000)))
        kpis = compute_kpis(data)
        attr = attribute_failure(kpis)
        for char in ("x", "🚧"):
            report = dict(warnings=[char * 300] * 32, passed=False)
            bundle = triage.build_triage_bundle(data, kpis, attr, verify_report=report)
            self.assertLessEqual(len(json.dumps(bundle, separators=(",", ":")).encode("utf-8")), 4096)
            self.assertEqual(bundle["kpis"]["event_count"], 2001)
            self.assertFalse(bundle["verify_summary"]["passed"])
            self.assertLessEqual(len(bundle["top_events"]), 5)
            self.assertEqual(bundle["top_events"][0]["event_type"], 5)
            self.assertEqual(len(report["warnings"]), 32)
        huge = "🚧" * 10000
        bundle = triage.build_triage_bundle({"map": huge}, {}, dict(layer_name=huge, reasons=[huge] * 20))
        self.assertLessEqual(len(json.dumps(bundle, separators=(",", ":")).encode()), 4096)

    def test_layers(self):
        for layer, index in (("NAVMESH_TOPOLOGY", 0), ("SMARTOBJECT_BSP_BINDING", 1),
                             ("IAUS_TACTICAL_ARBITER", 3), ("LOCOMOTION_STEERING", 3),
                             ("COMBAT_OVERRIDE", 3), ("PERF_BUDGET", 2), ("CLEAN", 2),
                             ("NO_DATA", 2), ("INSUFFICIENT_EVIDENCE", 2), ("UNKNOWN", 2)):
            result = triage.classify_deterministic({"attribution": {"layer_name": layer}})
            self.assertEqual(result["source"], "deterministic")
            self.assertEqual(triage.validate_triage_response(result)["bucket"], triage.TRIAGE_BUCKETS[index])

    def test_schema(self):
        for key in self.valid:
            with self.assertRaises(ValueError):
                triage.validate_triage_response({k: v for k, v in self.valid.items() if k != key})
        for change in (dict(bucket="unknown"), dict(confidence=math.nan), dict(confidence=-.1),
                       dict(confidence=1.1), dict(confidence=True), dict(summary=" "),
                       dict(proposed_checks=[""]), dict(suspected_files=["a"] * 17)):
            with self.assertRaises(ValueError):
                triage.validate_triage_response({**self.valid, **change})

    def test_loopback(self):
        for url in ("http://127.0.0.1:11434/api/generate", "http://localhost:8080/v1",
                    "http://[::1]:11434/api/generate", "https://localhost/"):
            self.assertEqual(triage.validate_loopback_url(url), url)
        for url in ("http://169.254.169.254/", "https://evil.example/", "file:///etc/passwd",
                    "http://user:pass@127.0.0.1/", "http://localhost/#fragment", "ftp://localhost/",
                    "http://[::1].evil.example/", "http://localhost:99999/"):
            with self.assertRaises(ValueError):
                triage.validate_loopback_url(url)

    def test_ollama(self):
        url = "http://localhost:11434/api/generate"
        for payload in (self.valid, {"response": json.dumps(self.valid)}):
            opener = Mock(return_value=io.BytesIO(json.dumps(payload).encode()))
            result = triage.run_llm_triage(self.bundle, llm_url=url, opener=opener)
            self.assertEqual(result, dict(self.valid, source="llm"))
            request, = opener.call_args.args
            self.assertEqual(request.get_method(), "POST")
            body = json.loads(request.data)
            self.assertEqual((body["format"], body["stream"], body["model"]), ("json", False, "qwen2.5-coder:32b"))
        with self.assertRaises(ValueError):
            triage.run_llm_triage(self.bundle, llm_url=url, opener=Mock(return_value=io.BytesIO(b'{"response":"{}"}')))

    def test_redirect_blocked(self):
        reply = io.BytesIO()
        reply.code, reply.msg = 302, "Found"
        reply.info = lambda: {"location": "https://evil.example/"}
        with patch("urllib.request.HTTPHandler.http_open", return_value=reply) as send:
            with self.assertRaisesRegex(ValueError, "redirect"):
                triage.run_llm_triage(self.bundle, llm_url="http://localhost:11434/api/generate")
            send.assert_called_once()

    def test_admission(self):
        for candidate, replay, delta, expected in (
                (self.valid, True, 0, (True, True, True)), ({}, True, 1, (False, True, True)),
                (self.valid, False, 1, (True, False, True)), (self.valid, True, -.01, (True, True, False)),
                (self.valid, True, math.inf, (True, True, False)), (self.valid, True, math.nan, (True, True, False))):
            gate = triage.check_scbt_admission_gate(candidate, replay_passed=replay, margin_delta=delta)
            self.assertEqual(gate, dict(admitted=all(expected), schema_ok=expected[0],
                                        replay_ok=expected[1], margin_ok=expected[2]))

    def test_triage_cli(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "stage.rezetrace"
            path.write_bytes(header() + b"".join(frames(cpu=700)) + event(9))
            out = path.with_suffix(".json")
            self.assertEqual(bot_train.main(["triage", str(path), "--stage", "2", "--out", str(out)]), 0)
            report = json.loads(out.read_text())
            bundle = report["bundle"]
            self.assertEqual((bundle["map"], bundle["stage"]), ("ze_test", 2))
            self.assertEqual(report["bundle_bytes"], len(json.dumps(bundle, separators=(",", ":")).encode()))
            self.assertEqual(report["triage"]["source"], "deterministic")
            self.assertEqual(bundle["attribution"]["layer_name"], "PERF_BUDGET")
            out.write_text(json.dumps(dict(bundle, verify_report={"warnings": ["blocked"]})))
            with patch("sys.stdout", new_callable=io.StringIO) as stdout:
                self.assertEqual(bot_train.main(["triage", str(out)]), 0)
            stage = json.loads(stdout.getvalue())["bundle"]
            self.assertEqual(stage["verify_summary"]["warnings"], ["blocked"])
            self.assertEqual(stage["kpis"], bundle["kpis"])


if __name__ == "__main__":
    unittest.main()

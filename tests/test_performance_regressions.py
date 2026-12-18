import http.client
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import threading
import unittest

ROOT = Path(__file__).resolve().parents[1]
SCRIPTS_DIR = ROOT / "scripts"
FASTDL_DIR = SCRIPTS_DIR / "fastdl"
TESTS_DIR = ROOT / "tests"
for p in (SCRIPTS_DIR, FASTDL_DIR, TESTS_DIR):
    s = str(p)
    if s not in sys.path:
        sys.path.insert(0, s)

import analyze_stress as az  # noqa: E402
import fastdl  # noqa: E402
import fastdl_security  # noqa: E402


def _run_node(script: str) -> subprocess.CompletedProcess:
    node = shutil.which("node")
    if node is None:
        raise unittest.SkipTest("Node.js is required for JS performance tests")
    return subprocess.run(
        [node, "--no-warnings", "--experimental-vm-modules", "--input-type=module", "-e", script],
        cwd=ROOT,
        capture_output=True,
        text=True,
        timeout=30,
    )


class PerformanceRegressionTests(unittest.TestCase):
    def test_timer_pump_avoids_repeated_scans_and_shift_compaction(self):
        pump = (ROOT / "native/src/js_host.cpp").read_text(encoding="utf-8")
        dispatch = (ROOT / "native/src/js/dispatch.cpp").read_text(encoding="utf-8")
        self.assertIn("std::vector<size_t> dueIndices;", pump)
        self.assertIn("for (const size_t index : dueIndices)", pump)
        self.assertNotIn("for (uint32_t tid : dueIds)", pump)
        self.assertNotIn("it = vec.erase(it)", pump)
        self.assertIn("vec[liveCount] = vec[i];", pump)
        self.assertIn("const double nowSec = js_host::NowMonotonicSec();", dispatch)
        self.assertNotIn("LastFrameTime()", dispatch)

    def test_leaderboard_query_cache(self):
        node = shutil.which("node")
        self.assertIsNotNone(node, "Node.js is required for leaderboard tests")
        result = subprocess.run(
            [
                node,
                "--no-warnings",
                "--experimental-vm-modules",
                "tests/profile_leaderboard_performance.mjs",
            ],
            cwd=ROOT,
            capture_output=True,
            text=True,
            timeout=30,
        )
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("PASS: leaderboard performance cache", result.stdout)

    def test_leaderboard_cache_scales_with_zero_resorts_on_repeated_queries(self):
        script = r"""
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const src = fs.readFileSync("native/scripts/modules/profiles/leaderboard.js", "utf8");
const ctx = vm.createContext({ console });
vm.runInContext(
  "globalThis.__sorts = 0;" +
  "const __origSort = Array.prototype.sort;" +
  "Array.prototype.sort = function () { globalThis.__sorts += 1; return __origSort.apply(this, arguments); };",
  ctx
);
const mod = new vm.SourceTextModule(src, { context: ctx });
await mod.link(() => { throw new Error("unexpected import"); });
await mod.evaluate();

let now = 10_000;
const store = mod.namespace.createLeaderboardStore({
  listProfileIds: () => [],
  loadProfile: () => null,
  nowMs: () => now,
});
for (let i = 1; i <= 500; i++) {
  store.index({
    profileId: `p_${i}`,
    lastName: `Player ${i}`,
    economy: { level: (i * 7) % 100, xp: i * 13 },
    career: { escapes: i % 40, infects: i % 30, bossKills: i % 15, totalDamage: i * 29 },
  });
}
const first = store.query("level", 10);
assert.equal(first.length, 10);
const afterFirst = ctx.__sorts;
assert.equal(afterFirst, 1);
for (let q = 0; q < 200; q++) {
  assert.equal(store.query("level", 10)[0].profileId, first[0].profileId);
}
assert.equal(ctx.__sorts, afterFirst, "200 repeated queries must hit cache with 0 extra sorts");
// Even a single unrelated query for a different metric sorts only once.
store.query("damage", 10);
assert.equal(ctx.__sorts, afterFirst + 1);
"""
        result = _run_node(script)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)

    def test_hidden_rpg_panels_render_lazily_behavioral(self):
        script = r"""
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

function makeEl(id) {
  return {
    id,
    className: "",
    style: {},
    firstChild: null,
    children: [],
    setAttribute() {},
    getAttribute(k) { return k === "data-tab" ? this._tab || null : null; },
    appendChild(c) { this.children.push(c); if (!this.firstChild) this.firstChild = c; return c; },
    removeChild(c) { this.children = this.children.filter(x => x !== c); this.firstChild = this.children[0] || null; },
    insertBefore(c) { this.children.unshift(c); this.firstChild = this.children[0]; return c; },
    addEventListener() {},
  };
}
const nodes = new Map();
for (const id of ["tab-human","tab-zombie","tab-feats","tab-lb","tab-account","career-tiles","preset-tile","preset-list","feat-filters","feat-list","lb-toggle","lb-table"]) {
  nodes.set(id, makeEl(id));
}
const buttons = ["human","zombie","feats","lb","account"].map(t => { const b = makeEl("btn-" + t); b._tab = t; return b; });
const sandbox = {
  window: { addEventListener() {} },
  document: {
    body: { className: "" },
    getElementById: (id) => nodes.get(id) || null,
    getElementsByTagName: (tag) => tag === "button" ? buttons : [],
    createElement: (tag) => makeEl(tag),
    createElementNS: (_ns, tag) => makeEl(tag),
    createTextNode: (txt) => ({ nodeValue: txt }),
  },
  setTimeout, clearTimeout,
};
vm.createContext(sandbox);
for (const file of ["scripts/web/rpg/core.js", "scripts/web/rpg/settings.js", "scripts/web/rpg/features.js"]) {
  vm.runInContext(fs.readFileSync(file, "utf8"), sandbox, { filename: file });
}
let treeRenders = 0, inspRenders = 0;
sandbox.renderTree = () => { treeRenders += 1; };
sandbox.renderInspector = () => { inspRenders += 1; };
sandbox.profile = () => ({ profileId: "u1", lastName: "Alice", career: {}, featsUnlocked: [] });
sandbox.econ = () => ({ level: 5 });
sandbox.feats = () => [{ id: "f1", name: "First", target: 1, progress: { current: 1, target: 1, unlocked: true } }];
sandbox.featProgress = () => ({ current: 0, target: 1, unlocked: false });

sandbox.STATE = { leaderboard: { level: [{ profileId: "u1", name: "Alice", level: 5 }] } };

// Re-selecting active tab is a no-op.
sandbox.showTab("human");
assert.equal(treeRenders, 0);

// Switching to feats renders feats once and clears dirty flag, never touching lb or trees.
let featRenders = 0, lbRenders = 0;
const origFeats = sandbox.renderFeats;
const origLb = sandbox.renderLeaderboard;
sandbox.renderFeats = () => { featRenders += 1; return origFeats(); };
sandbox.renderLeaderboard = () => { lbRenders += 1; return origLb(); };

sandbox.showTab("feats");
assert.equal(featRenders, 1);
assert.equal(lbRenders, 0);
assert.equal(treeRenders, 0);
assert.equal(sandbox.DIRTY_PANEL.feats, false);
assert.equal(sandbox.DIRTY_PANEL.lb, true);

// Returning to a clean feats tab must not re-render.
sandbox.showTab("account");
assert.equal(lbRenders, 0);
sandbox.showTab("feats");
assert.equal(featRenders, 1);

// First visit to lb renders once and clears DIRTY_PANEL.lb.
sandbox.showTab("lb");
assert.equal(lbRenders, 1);
assert.equal(sandbox.DIRTY_PANEL.lb, false);
sandbox.showTab("account");
sandbox.showTab("lb");
assert.equal(lbRenders, 1);

// Switching to zombie renders only the zombie tree once.
sandbox.showTab("zombie");
assert.equal(treeRenders, 1);
assert.equal(inspRenders, 1);
assert.equal(sandbox.DIRTY_TREE.zombie, false);
sandbox.showTab("account");
sandbox.showTab("zombie");
assert.equal(treeRenders, 1);
"""
        result = _run_node(script)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)

    def test_rpg_bridge_polling_throttle_behavioral_and_deferred_assets(self):
        script = r"""
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

let fakeNow = 10_000;
let pollCalls = 0;
let bridgeListDirCalls = 0;
const listeners = new Map();
const fakeReze = {
  on(ev, fn) { listeners.set(ev, fn); },
  perf: {
    begin(label) { if (label === "rpg.pollWebBridge") pollCalls += 1; return 0; },
    end() {},
  },
  server: {
    listDir(dir) { if (dir === "addons/reze/data/rpg_bridge") bridgeListDirCalls += 1; return []; },
    readFile() { return ""; },
    writeFileAtomic() {},
    deleteFile() {},
    mkdir() {},
    error() {},
    sha256() { return "0".repeat(64); },
  },
  players: { byId() { return null; } },
};
const stubMap = {
  "reze": fakeReze,
  "../../core/config.js": {},
  "../../core/i18n.js": {},
  "../../modules/economy.js": {},
  "../../modules/profiles.js": {},
  "./config.js": { getFeatDefs: () => [], getRpgConfig: () => ({}), isRpgEnabled: () => true, num: (v) => Number(v) || 0 },
  "./menu.js": { openRpgMenu() {} },
  "./progression.js": {
    allocateNode() {}, canRespecNow() {}, ensureProfileShape() {}, getFeatProgress() {},
    refundNode() {}, respecApCost() {}, respecTree() {}, treeSnapshot() {},
  },
};
const ctx = vm.createContext({
  Date: { now: () => fakeNow },
  Map, Set, Array, Object, String, Number, Boolean, Math, JSON, Error, RegExp, console,
});
const webSrc = fs.readFileSync("native/scripts/addons/rpg/web.js", "utf8");
const mod = new vm.SourceTextModule(webSrc, { context: ctx, identifier: "web.js" });
await mod.link(async (spec) => {
  const ns = stubMap[spec];
  if (!ns) throw new Error("unexpected import: " + spec);
  const keys = Object.keys(ns);
  const synth = new vm.SyntheticModule(keys, function () {
    for (const k of keys) this.setExport(k, ns[k]);
  }, { context: ctx, identifier: spec });
  if (spec === "reze") {
    const rKeys = Object.keys(fakeReze);
    return new vm.SyntheticModule(rKeys, function () {
      for (const k of rKeys) this.setExport(k, fakeReze[k]);
    }, { context: ctx, identifier: spec });
  }
  return synth;
});
await mod.evaluate();
mod.namespace.registerRpgWebListeners();
const onTick = listeners.get("tick_10hz");
assert.equal(typeof onTick, "function");

// Idle mode: 1000ms interval -> 10 ticks spanning 900ms invoke pollWebBridge only once.
for (let i = 0; i < 10; i++) {
  onTick();
  fakeNow += 100;
}
assert.equal(pollCalls, 1, "idle bridge polling must throttle to 1 poll per 1000ms");
const callsAfterFirst = bridgeListDirCalls;
assert.ok(callsAfterFirst >= 1);
onTick(); // fakeNow is now +1000ms
assert.equal(pollCalls, 2);
assert.equal(bridgeListDirCalls, callsAfterFirst + 1);
// Next 10 ticks spanning another 1000ms trigger exactly one more poll.
for (let i = 0; i < 10; i++) {
  fakeNow += 100;
  onTick();
}
assert.equal(pollCalls, 3);
"""
        result = _run_node(script)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)

        html = (ROOT / "scripts/web/rpg_tree.html").read_text(encoding="utf-8")
        entrypoint = (ROOT / "scripts/web/rpg_tree.js").read_text(encoding="utf-8")
        self.assertIn('<script defer src="/rpg/assets/core.js"></script>', html)
        self.assertIn('window.addEventListener("load", function () { init(); })', entrypoint)

    def test_analyze_stress_handles_large_event_stream_deterministically(self):
        with tempfile.TemporaryDirectory(prefix="reze-stress-scale-") as tmpdir:
            log_path = Path(tmpdir) / "scale.log"
            num_events = 2000
            lines = [
                "REZE_PERF_BEGIN:bots_30p_combat",
                'REZE_PERF_SUMMARY:{"tag":"bots_30p_combat","frames":10000,"durationMs":10000.0,'
                '"wallMs":{"avg":1.0,"p95":1.2,"p99":1.4,"max":2.0},'
                '"jsMs":{"avg":0.2,"p95":0.3,"p99":0.5,"max":0.9},'
                '"memory":{"heapMB":40.0},"vm":{"watchdogTrips":0}}',
            ]
            for i in range(num_events):
                ev_name = f"ev_{i % 20}"
                lines.append(
                    "REZE_PERF_EVENT:" + json.dumps({
                        "name": ev_name, "calls": 1, "totalMs": 0.5, "p95Ms": 0.5, "p99Ms": 0.5, "maxMs": 0.5
                    })
                )
            lines.append("REZE_PERF_END:bots_30p_combat")
            log_path.write_text("\n".join(lines) + "\n", encoding="utf-8")

            parsed = az.parse_log(str(log_path))
            args = az.build_arg_parser().parse_args(["--log", str(log_path)])
            report = az.build_report(parsed, None, args)
            self.assertEqual(len(report["topEventsByTotalMs"]), 15)
            # Each of the 20 bucket names appeared 100 times with totalMs 0.5 -> 50.0ms each.
            for ev in report["topEventsByTotalMs"]:
                self.assertEqual(ev["calls"], 100)
                self.assertAlmostEqual(ev["totalMs"], 50.0)

    def test_fastdl_path_filter_and_token_bucket_scaling(self):
        # Verify deterministic rejection/acceptance across a large batch of paths.
        valid = [f"maps/ze_map_{i}.bsp" for i in range(250)]
        invalid = [f"maps/../addons/secret_{i}.cfg" for i in range(250)]
        self.assertTrue(all(fastdl_security.is_allowed_fastdl_relpath(p) for p in valid))
        self.assertFalse(any(fastdl_security.is_allowed_fastdl_relpath(p) for p in invalid))

        bucket = fastdl_security._TokenBucket(capacity=5.0, refill_per_sec=0.0)
        results = [bucket.try_consume(1.0) for _ in range(100)]
        self.assertEqual(sum(results), 5)

    def test_rpg_assets_support_conditional_revalidation(self):
        with tempfile.TemporaryDirectory(prefix="reze-fastdl-cache-") as cstrike:
            server = fastdl.FastDLServer(
                ("127.0.0.1", 0), fastdl.FastDLRequestHandler, cstrike
            )
            thread = threading.Thread(target=server.serve_forever, daemon=True)
            thread.start()
            try:
                port = server.server_address[1]
                conn = http.client.HTTPConnection("127.0.0.1", port, timeout=10)
                conn.request("GET", "/rpg/assets/core.js")
                response = conn.getresponse()
                body = response.read()
                etag = response.getheader("ETag")
                cache_control = response.getheader("Cache-Control")
                conn.close()
                self.assertEqual(response.status, 200)
                self.assertTrue(body)
                self.assertTrue(etag)
                self.assertIn("must-revalidate", cache_control)

                conn = http.client.HTTPConnection("127.0.0.1", port, timeout=10)
                conn.request(
                    "GET",
                    "/rpg/assets/core.js",
                    headers={"If-None-Match": etag},
                )
                cached = conn.getresponse()
                cached_body = cached.read()
                conn.close()
                self.assertEqual(cached.status, 304)
                self.assertEqual(cached_body, b"")
                self.assertEqual(cached.getheader("ETag"), etag)
            finally:
                server.shutdown()
                server.server_close()
                thread.join(timeout=5)


if __name__ == "__main__":
    unittest.main()

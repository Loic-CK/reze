from html.parser import HTMLParser
import http.client
import json
from pathlib import Path
import re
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


def _strip_cpp_comments(source: str) -> str:
    """Strip C/C++ line and block comments while preserving string literals."""
    pattern = re.compile(
        r'"(?:\\.|[^"\\])*"|\'(?:\\.|[^\'\\])*\'|//[^\n]*|/\*.*?\*/',
        re.DOTALL,
    )
    return pattern.sub(lambda m: m.group(0) if m.group(0)[0] in ('"', "'") else " ", source)


def _extract_cpp_function(source: str, name_pattern: str) -> str:
    """Extract a C++ function body matching name_pattern using brace balancing."""
    match = re.search(name_pattern, source)
    if not match:
        raise AssertionError(f"function matching {name_pattern!r} not found")
    brace = source.find("{", match.end() - 1)
    if brace < 0:
        raise AssertionError(f"opening brace not found for {name_pattern!r}")
    depth = 0
    for i in range(brace, len(source)):
        ch = source[i]
        if ch == "{":
            depth += 1
        elif ch == "}":
            depth -= 1
            if depth == 0:
                return source[match.start() : i + 1]
    raise AssertionError(f"unbalanced braces for {name_pattern!r}")


class _RpgScriptParser(HTMLParser):
    """Collect <script> tags in document order with src/defer/async metadata."""

    def __init__(self) -> None:
        super().__init__()
        self.scripts: list[dict] = []
        self._current: dict | None = None

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        if tag.lower() != "script":
            return
        attr_map = {k.lower(): v for k, v in attrs}
        self._current = {
            "src": attr_map.get("src"),
            "defer": "defer" in attr_map,
            "async": "async" in attr_map,
            "inline": "",
        }

    def handle_data(self, data: str) -> None:
        if self._current is not None:
            self._current["inline"] += data

    def handle_endtag(self, tag: str) -> None:
        if tag.lower() == "script" and self._current is not None:
            self.scripts.append(self._current)
            self._current = None


class PerformanceRegressionTests(unittest.TestCase):
    @unittest.skipUnless(shutil.which("g++"), "requires g++")
    def test_listener_lookup_accepts_non_terminated_views(self):
        source = """
#include "js/listener_map.h"
int main() {
    reze::js_host::ListenerMap<int> listeners;
    listeners[std::string("player_spawn")] = 42;
    const auto& registered = listeners;
    auto it = registered.find(std::string_view("player_spawn_extra", 12));
    return it == registered.end() || it->second != 42 ||
           registered.find(std::string_view("player")) != registered.end();
}
"""
        # C++17 exercises the fallback even on newer libstdc++ installations.
        for standard in ("c++17", "c++20"):
            with self.subTest(standard=standard), tempfile.TemporaryDirectory() as tmp:
                exe = Path(tmp) / "listeners"
                subprocess.run(
                    ["g++", f"-std={standard}", "-I", ROOT / "native/src",
                     "-x", "c++", "-", "-o", exe],
                    input=source, text=True, check=True,
                )
                subprocess.run([exe], check=True)

    def test_timer_pump_avoids_repeated_scans_and_shift_compaction(self):
        pump_src = _strip_cpp_comments(
            (ROOT / "native/src/js_host.cpp").read_text(encoding="utf-8")
        )
        dispatch_src = _strip_cpp_comments(
            (ROOT / "native/src/js/dispatch.cpp").read_text(encoding="utf-8")
        )
        pump_fn = _extract_cpp_function(pump_src, r"\bvoid\s+PumpFrame\s*\([^)]*\)\s*\{")
        add_timer_fn = _extract_cpp_function(dispatch_src, r"\buint32_t\s+AddTimer\s*\([^)]*\)\s*\{")

        # 1. Due timers must be collected as vector<size_t> indices and dispatched
        #    directly by index — never by ID lookup with a nested scan loop.
        due_vec = re.search(r"std::vector<\s*(?:std::)?size_t\s*>\s+(\w+)\s*;", pump_fn)
        self.assertIsNotNone(
            due_vec,
            "PumpFrame must collect due timers into a std::vector<size_t> index buffer",
        )
        due_var = re.escape(due_vec.group(1))
        dispatch_loop = re.search(
            rf"for\s*\([^:(){{}}]+:\s*{due_var}\s*\)\s*\{{",
            pump_fn,
        )
        self.assertIsNotNone(
            dispatch_loop,
            "PumpFrame must iterate over the collected due-timer index buffer",
        )
        dispatch_body = _extract_cpp_function(pump_fn[dispatch_loop.start() :], r"for\s*\(")
        dispatch_inner = dispatch_body[dispatch_body.find("{") + 1 : -1]
        self.assertRegex(
            dispatch_inner,
            r"timers\s*\[\s*\w+\s*\]",
            "PumpFrame dispatch loop must index directly into timers[]",
        )
        self.assertNotRegex(
            dispatch_inner,
            r"\bfor\s*\([^)]*\)\s*\{[^}]*\.id\s*==",
            "PumpFrame dispatch loop must not linearly re-scan timers by id",
        )

        # 2. Pruning cancelled timers must be O(n) in-place compaction (write-cursor
        #    + resize, or std::remove_if/std::erase_if), never single-element erase().
        self.assertNotRegex(
            pump_fn,
            r"\b\w+\s*=\s*\w+\.erase\s*\(\s*\w+\s*\)",
            "PumpFrame must not compact timers with O(n^2) single-element erase() in a loop",
        )
        has_in_place_compaction = bool(
            re.search(
                r"\b(\w+)\s*=\s*0\s*;.*?\b(\w+)\s*\[\s*\1\s*\]\s*=\s*(?:std::move\s*\(\s*)?\2\s*\[\s*\w+\s*\].*?\b\2\.resize\s*\(\s*\1\s*\)",
                pump_fn,
                re.DOTALL,
            )
            or re.search(r"\bstd::(?:erase_if|remove_if)\s*\(", pump_fn)
        )
        self.assertTrue(
            has_in_place_compaction,
            "PumpFrame must prune cancelled timers with O(n) in-place compaction + resize (or remove_if/erase_if)",
        )

        # 3. Timer scheduling and firing must use the monotonic clock, never LastFrameTime().
        for label, fn_body in (("PumpFrame", pump_fn), ("AddTimer", add_timer_fn)):
            self.assertRegex(
                fn_body,
                r"\bNowMonotonicSec\s*\(",
                f"{label} must read the monotonic clock via NowMonotonicSec()",
            )
            self.assertNotRegex(
                fn_body,
                r"\bLastFrameTime\s*\(",
                f"{label} must not use LastFrameTime() (causes timer drift)",
            )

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
        parser = _RpgScriptParser()
        parser.feed(html)
        asset_indices = [
            i for i, s in enumerate(parser.scripts)
            if (s["src"] or "").startswith("/rpg/assets/")
        ]
        self.assertTrue(asset_indices, "rpg_tree.html must load /rpg/assets/* scripts")
        self.assertEqual(
            parser.scripts[asset_indices[0]]["src"],
            "/rpg/assets/core.js",
            "core.js must be the first deferred /rpg/assets/* script",
        )
        for idx in asset_indices:
            tag = parser.scripts[idx]
            self.assertTrue(
                tag["defer"],
                f"asset script must use defer to avoid blocking render: {tag['src']}",
            )
            self.assertFalse(
                tag["async"],
                f"asset script must not use async (breaks ordered load): {tag['src']}",
            )
        inline_indices = [
            i for i, s in enumerate(parser.scripts)
            if not s["src"] and "__INLINE_JS__" in s["inline"]
        ]
        self.assertEqual(len(inline_indices), 1, "expected single inline entrypoint script")
        self.assertGreater(
            inline_indices[0],
            asset_indices[-1],
            "inline entrypoint must appear after all deferred /rpg/assets/* scripts",
        )

        bootstrap_check = r"""
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const listeners = new Map();
let initCalls = 0;
const sandbox = {
  window: {
    addEventListener(ev, fn) {
      if (!listeners.has(ev)) listeners.set(ev, []);
      listeners.get(ev).push(fn);
    },
  },
  init() { initCalls += 1; },
};
vm.createContext(sandbox);
const src = fs.readFileSync("scripts/web/rpg_tree.js", "utf8");
vm.runInContext(src, sandbox, { filename: "rpg_tree.js" });

assert.ok(sandbox.window.STAT_META && typeof sandbox.window.STAT_META === "object");
assert.equal(initCalls, 0, "init() must not execute synchronously before window load");
const loadHandlers = listeners.get("load") || [];
assert.ok(loadHandlers.length >= 1, "entrypoint must register a window load handler");
for (const fn of loadHandlers) fn();
assert.equal(initCalls, 1, "window load must invoke init() exactly once");
"""
        boot_result = _run_node(bootstrap_check)
        self.assertEqual(boot_result.returncode, 0, boot_result.stdout + boot_result.stderr)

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

    @unittest.skipUnless(shutil.which("g++"), "requires g++")
    def test_async_file_writer_cpp_coalescing_ordering_durability_and_shutdown(self):
        source = r"""
#include "js_bindings/file_writer.h"

#include <sys/stat.h>

#include <cassert>
#include <chrono>
#include <cstdlib>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <sstream>
#include <string>
#include <vector>

namespace fs = std::filesystem;
using reze::vm_internal::AsyncFileWriter;
using reze::vm_internal::ValidateWriteTargetPaths;
using reze::vm_internal::WriteFileAtomicDisk;

static std::string ReadAll(const fs::path& p) {
    std::ifstream f(p, std::ios::binary);
    assert(f.is_open());
    std::ostringstream ss;
    ss << f.rdbuf();
    return ss.str();
}

static mode_t FileMode(const fs::path& p) {
    struct stat st{};
    assert(::stat(p.c_str(), &st) == 0);
    return st.st_mode & 0777;
}

int main(int argc, char** argv) {
    assert(argc == 2);
    const fs::path dir(argv[1]);
    fs::create_directories(dir);

    // 1. Durable async write + .bak creation + 0600 permissions + no leftover .tmp
    {
        AsyncFileWriter writer;
        const fs::path p1 = dir / "p1.json";
        std::string spawnErr;
        assert(writer.Enqueue(p1, "{\"v\":1}", true, spawnErr));
        writer.DrainPath(p1);
        assert(writer.TakePendingError().empty());
        assert(ReadAll(p1) == "{\"v\":1}");
        assert(FileMode(p1) == 0600);
        assert(!fs::exists(p1.string() + ".tmp"));

        assert(writer.Enqueue(p1, "{\"v\":2}", true, spawnErr));
        writer.DrainPath(p1.string() + ".bak");
        assert(ReadAll(p1) == "{\"v\":2}");
        assert(ReadAll(p1.string() + ".bak") == "{\"v\":1}");
        assert(FileMode(p1.string() + ".bak") == 0600);

        // 2. Coalescing rapid writes to the same path: prime the worker first
        //    so queued overwrites coalesce while the worker is busy.
        const uint64_t beforeCoalesce = writer.CompletedWrites();
        const fs::path pHot = dir / "hot.json";
        assert(writer.Enqueue(dir / "prime.json", "{\"prime\":true}", true, spawnErr));
        for (int i = 0; i < 40; ++i) {
            assert(writer.Enqueue(pHot, "{\"seq\":" + std::to_string(i) + "}", true, spawnErr));
        }
        writer.DrainAll();
        const uint64_t totalDelta = writer.CompletedWrites() - beforeCoalesce;
        assert(ReadAll(pHot) == "{\"seq\":39}");
        assert(totalDelta >= 2 && totalDelta < 41);

        // 2b. Coalescing keepBackup=true followed by keepBackup=false preserves durability.
        const fs::path pBakKeep = dir / "bak_keep.json";
        assert(writer.Enqueue(pBakKeep, "{\"v\":1}", true, spawnErr));
        writer.DrainPath(pBakKeep);
        assert(writer.Enqueue(dir / "prime_bak.json", "{\"prime\":true}", true, spawnErr));
        assert(writer.Enqueue(pBakKeep, "{\"v\":2}", true, spawnErr));
        assert(writer.Enqueue(pBakKeep, "{\"v\":3}", false, spawnErr));
        writer.DrainPath(pBakKeep);
        assert(ReadAll(pBakKeep) == "{\"v\":3}");
        assert(ReadAll(pBakKeep.string() + ".bak") == "{\"v\":1}");

        // 2c. DrainDir drains both direct children and nested subdirectories.
        const fs::path pDirect = dir / "direct.json";
        const fs::path pNested = dir / "nested" / "sub.json";
        assert(writer.Enqueue(pDirect, "{\"direct\":true}", true, spawnErr));
        assert(writer.Enqueue(pNested, "{\"nested\":true}", true, spawnErr));
        writer.DrainDir(dir);
        assert(fs::exists(dir / "nested"));
        assert(ReadAll(pDirect) == "{\"direct\":true}");
        assert(ReadAll(pNested) == "{\"nested\":true}");

        // 2d. DrainPath(base) drains a queued sibling .bak write symmetrically.
        const fs::path pSymBase = dir / "sym_base.json";
        const fs::path pSymBak = pSymBase.string() + ".bak";
        assert(writer.Enqueue(pSymBak, "{\"bak\":true}", false, spawnErr));
        writer.DrainPath(pSymBase);
        assert(ReadAll(pSymBak) == "{\"bak\":true}");

        // 3. Delete immediately after async write drains first so file is not resurrected.
        const fs::path pDel = dir / "del.json";
        assert(writer.Enqueue(pDel, "{\"del\":true}", true, spawnErr));
        writer.DrainPath(pDel);
        assert(fs::remove(pDel));
        writer.DrainAll();
        assert(!fs::exists(pDel));

        // 4. 32-player burst enqueue latency on main thread stays non-blocking.
        double maxEnqueueMs = 25.0;
        if (const char* envMax = std::getenv("REZE_CPP_ENQUEUE_MAX_MS")) {
            maxEnqueueMs = std::stod(envMax);
        }
        const std::string payload(1024, 'x');
        const auto t0 = std::chrono::steady_clock::now();
        for (int i = 0; i < 32; ++i) {
            assert(writer.Enqueue(dir / ("player_" + std::to_string(i) + ".json"),
                                  payload, true, spawnErr));
        }
        const double enqueueMs =
            std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t0).count();
        assert(enqueueMs < maxEnqueueMs);

        // 5. Shutdown drains remaining queued writes and joins cleanly; restart works.
        writer.Shutdown();
        for (int i = 0; i < 32; ++i) {
            assert(ReadAll(dir / ("player_" + std::to_string(i) + ".json")) == payload);
        }
        const fs::path pAfter = dir / "after_restart.json";
        assert(writer.Enqueue(pAfter, "{\"restarted\":true}", true, spawnErr));
        // Destructor must drain and join cleanly without calling DrainAll().
    }
    assert(ReadAll(dir / "after_restart.json") == "{\"restarted\":true}");

    // 6. Symlink rejection on target, .tmp, and .bak paths.
    {
        const fs::path victim = dir / "victim.txt";
        {
            std::ofstream out(victim, std::ios::binary);
            out << "untouched";
        }
        const fs::path symTarget = dir / "sym_target.json";
        fs::create_symlink(victim, symTarget);
        assert(!ValidateWriteTargetPaths(symTarget, true));
        std::string err;
        assert(!WriteFileAtomicDisk(symTarget, "clobber", true, err));
        assert(ReadAll(victim) == "untouched");

        const fs::path goodFile = dir / "good_with_sym_bak.json";
        {
            std::ofstream out(goodFile, std::ios::binary);
            out << "existing";
        }
        fs::create_symlink(victim, goodFile.string() + ".bak");
        assert(!ValidateWriteTargetPaths(goodFile, true));
        assert(!WriteFileAtomicDisk(goodFile, "new", true, err));
        assert(ReadAll(victim) == "untouched");

        const fs::path tmpSymFile = dir / "good_with_sym_tmp.json";
        fs::create_symlink(victim, tmpSymFile.string() + ".tmp");
        assert(!ValidateWriteTargetPaths(tmpSymFile, true));
        assert(!WriteFileAtomicDisk(tmpSymFile, "new", true, err));
        assert(ReadAll(victim) == "untouched");

        // 7. Async worker errors are captured and cleared by TakePendingError().
        AsyncFileWriter errWriter;
        std::string spawnErr;
        assert(errWriter.Enqueue(goodFile, "async-fail", true, spawnErr));
        errWriter.DrainPath(goodFile);
        assert(!errWriter.TakePendingError().empty());
        assert(errWriter.TakePendingError().empty());
        assert(ReadAll(victim) == "untouched");
    }

    std::cout << "PASS: async_file_writer_cpp\n";
    return 0;
}
"""
        with tempfile.TemporaryDirectory(prefix="reze-file-writer-test-") as tmp:
            exe = Path(tmp) / "file_writer_test"
            work_dir = Path(tmp) / "data"
            subprocess.run(
                [
                    "g++",
                    "-std=c++20",
                    "-O2",
                    "-Wall",
                    "-Wextra",
                    "-Wshadow",
                    "-Wconversion",
                    "-Werror",
                    "-pthread",
                    "-I",
                    str(ROOT / "native/src"),
                    "-x",
                    "c++",
                    "-",
                    "-o",
                    str(exe),
                ],
                input=source,
                text=True,
                check=True,
            )
            result = subprocess.run(
                [str(exe), str(work_dir)],
                capture_output=True,
                text=True,
                timeout=30,
                check=True,
            )
            self.assertIn("PASS: async_file_writer_cpp", result.stdout)

    def test_profile_async_writes_and_disconnect_dedup_regression(self):
        node = shutil.which("node")
        self.assertIsNotNone(node, "Node.js is required for profile persistence benchmark")
        import os
        env = dict(os.environ)
        env.setdefault("REZE_BENCH_MAX_MS", "10.0")
        result = subprocess.run(
            [
                node,
                "--no-warnings",
                "--experimental-vm-modules",
                "tests/bench_sync_profile_writes.mjs",
            ],
            cwd=ROOT,
            env=env,
            capture_output=True,
            text=True,
            timeout=30,
        )
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("PASS: bench_sync_profile_writes", result.stdout)

        # Verify native C++ drain/shutdown ordering hooks stay wired.
        server_src = _strip_cpp_comments(
            (ROOT / "native/src/js_bindings/server.cpp").read_text(encoding="utf-8")
        )
        for fn_pat in (
            r"\bJSValue\s+Server_readFile\s*\(",
            r"\bJSValue\s+Server_fileExists\s*\(",
            r"\bJSValue\s+Server_deleteFile\s*\(",
            r"\bJSValue\s+WriteFileImpl\s*\(",
        ):
            body = _extract_cpp_function(server_src, fn_pat)
            self.assertIn("DrainFileWriterForPath(", body)
        self.assertIn(
            "DrainFileWriterForDir(",
            _extract_cpp_function(server_src, r"\bJSValue\s+Server_listDir\s*\("),
        )

        state_src = _strip_cpp_comments(
            (ROOT / "native/src/js/state.cpp").read_text(encoding="utf-8")
        )
        self.assertIn(
            "DrainFileWriter();",
            _extract_cpp_function(state_src, r"\bvoid\s+BeginReloadTransaction\s*\("),
        )
        host_src = _strip_cpp_comments(
            (ROOT / "native/src/js_host.cpp").read_text(encoding="utf-8")
        )
        self.assertIn(
            "ShutdownFileWriter();",
            _extract_cpp_function(host_src, r"\bvoid\s+Shutdown\s*\("),
        )
        events_src = _strip_cpp_comments(
            (ROOT / "native/src/js/events.cpp").read_text(encoding="utf-8")
        )
        self.assertIn(
            "DrainFileWriter();",
            _extract_cpp_function(events_src, r"\bvoid\s+OnMapEnd\s*\("),
        )
        self.assertIn(
            "ReapFileWriterStatus();",
            _extract_cpp_function(events_src, r"\bvoid\s+OnFrameTick1Hz\s*\("),
        )


if __name__ == "__main__":
    unittest.main()

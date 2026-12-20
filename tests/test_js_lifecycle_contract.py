import pathlib
import re
import subprocess
import unittest


ROOT = pathlib.Path(__file__).resolve().parents[1]


class JsLifecycleContractTests(unittest.TestCase):
    def test_registry_behavior(self):
        script = r"""
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const source = readFileSync("native/scripts/core/lifecycle.js", "utf8");
const url = `data:text/javascript;base64,${Buffer.from(source).toString("base64")}`;
const { createLifecycleRegistry } = await import(url);

{
  const registry = createLifecycleRegistry();
  const calls = [];
  registry.register({
    id: "dependent",
    dependencies: ["base"],
    initialize: () => calls.push("dependent:init"),
  });
  registry.register({
    id: "base",
    dependencies: [],
    initialize: () => calls.push("base:init"),
  });
  registry.initializeAll();
  registry.initializeAll();
  assert.deepEqual(calls, ["base:init", "dependent:init"]);
  assert.throws(
    () => registry.register({ id: "base", initialize: () => {} }),
    /Duplicate lifecycle module/
  );
}

{
  const registry = createLifecycleRegistry();
  const calls = [];
  const snapshots = new Map([["base", "before"]]);
  registry.register({
    id: "base",
    dependencies: [],
    initialize: () => calls.push("init"),
    snapshot: () => {
      calls.push("snapshot");
      snapshots.set("base", "persisted");
    },
    restore: () => {
      calls.push(`restore:${snapshots.get("base")}`);
      snapshots.delete("base");
    },
  });
  registry.initializeAll();
  assert.equal(registry.snapshotAll(), 1);
  assert.equal(registry.restoreAll(), 1);
  assert.equal(registry.restoreAll(), 0);
  assert.deepEqual(calls, ["init", "snapshot", "restore:persisted"]);
}

{
  const registry = createLifecycleRegistry();
  const calls = [];
  registry.register({
    id: "base",
    dependencies: [],
    initialize: () => calls.push("base:init"),
    cleanup: () => calls.push("base:cleanup"),
  });
  registry.register({
    id: "broken",
    dependencies: ["base"],
    initialize: () => {
      calls.push("broken:init");
      throw new Error("candidate rejected");
    },
    cleanup: () => calls.push("broken:cleanup"),
  });
  assert.throws(() => registry.initializeAll(), /candidate rejected/);
  assert.deepEqual(
    calls,
    ["base:init", "broken:init", "broken:cleanup", "base:cleanup"]
  );
  assert.equal(
    registry.diagnostics().modules.every((module) => !module.initialized),
    true
  );
  assert.match(
    registry.diagnostics().modules.find((module) => module.id === "broken").error,
    /candidate rejected/
  );
}
"""
        result = subprocess.run(
            [
                "node",
                "--input-type=module",
                "--eval",
                script,
            ],
            cwd=ROOT,
            text=True,
            capture_output=True,
            check=False,
        )
        self.assertEqual(result.returncode, 0, result.stderr or result.stdout)

    def test_migrated_modules_use_the_registry_surface(self):
        main = (ROOT / "native/scripts/main.js").read_text()
        migrated = [
            ROOT / "native/scripts/core/engine/runtime.js",
            ROOT / "native/scripts/modules/combat/lifecycle.js",
            ROOT / "native/scripts/modules/economy/listeners.js",
            ROOT / "native/scripts/modules/profiles/runtime.js",
            ROOT / "native/scripts/modules/shop.js",
            ROOT / "native/scripts/addons/rpg/web.js",
        ]
        migrated_source = "\n".join(path.read_text() for path in migrated)

        for module_id in ("core", "combat", "profiles", "economy", "shop", "rpg"):
            self.assertIn(f'id: "{module_id}"', main)
        self.assertIn("stackLifecycle.initializeAll()", main)
        self.assertIn("stackLifecycle.snapshotAll()", main)
        self.assertIn("stackLifecycle.restoreAll()", main)
        self.assertIn("stackLifecycle.cleanupAll()", main)
        self.assertNotIn('reze.on("prepare_reload"', migrated_source)
        self.assertNotIn('reze.on("after_reload"', migrated_source)
        self.assertNotIn('reze.on("before_reload"', migrated_source)

    def test_director_init_preserves_escape_zones_across_reload_preparation(self):
        script = r"""
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const directorUrl = new URL("./native/scripts/modules/director.js", `file://${process.cwd()}/`);
const handlers = new Map();
const reloadListeners = [];
const savedState = new Map([["director.escapeZoneIds", [42]]]);
let removed = [];
let created = [];
let nextId = 100;
let reloadPreparation = true;

const reze = {
  server: { gameTime: 10, roundElapsed: 0, maxPlayers: 32 },
  state: {
    get: (k) => savedState.get(k),
    set: (k, v) => savedState.set(k, v),
  },
  players: { all: () => [], alive: () => [], byId: () => null },
  bsp: { getMapData: () => ({ valid: false, objectives: [] }) },
  entities: {
    byId: (id) => ({
      id,
      valid: true,
      remove() {
        if (reloadPreparation) {
          throw new TypeError("entity removal is not permitted during reload preparation");
        }
        removed.push(id);
      },
    }),
    createTriggerBox: (_mins, _maxs, label) => {
      if (reloadPreparation) {
        throw new TypeError("entity creation is not permitted during reload preparation");
      }
      const id = nextId++;
      created.push({ id, label });
      return { id, valid: true };
    },
    findByClass: () => [],
  },
  semiclip: { setMode() {}, setPlayerTeam() {} },
  hud: { chat() {} },
  WinStatus: { CTs: 2 },
  on: (name, cb) => {
    if (!handlers.has(name)) handlers.set(name, []);
    handlers.get(name).push(cb);
  },
};
const cfg = {
  get: (_path, fallback) => fallback,
  onReload: (cb) => reloadListeners.push(cb),
};
const core = {
  Team: { HUMAN: 1, ZOMBIE: 2 },
  State: { ACTIVE: "active" },
  WinReason: { HUMANS_ESCAPED: "humans_escaped" },
  InfectReason: { LATE_JOIN: "late_join" },
  on() {},
  emit() {},
  getTeam: () => core.Team.HUMAN,
  getState: () => core.State.ACTIVE,
  getCounts: () => ({ aliveHumans: 0, aliveZombies: 0 }),
  isHuman: () => false,
  isZombie: () => false,
  endRound: () => true,
};
const mapprofile = {
  ensureProfile: () => ({
    escapeZones: [{ label: "ESCAPE", mins: { x: 0, y: 0, z: 0 }, maxs: { x: 1, y: 1, z: 1 } }],
    triggers: [],
    breakables: [],
  }),
  toTriggerRules: () => [],
  toBossRules: () => [],
  toEscapeZones: (p) => p.escapeZones,
  profileCurrentMap() {},
};
const context = vm.createContext({ console });
const modules = new Map();
const synthetic = (url, exports) => {
  if (modules.has(url)) return modules.get(url);
  const mod = new vm.SyntheticModule(Object.keys(exports), function () {
    for (const [k, v] of Object.entries(exports)) this.setExport(k, v);
  }, { context, identifier: url });
  modules.set(url, mod);
  return mod;
};
const load = (specifier, referring) => {
  if (specifier === "reze") return synthetic("reze", reze);
  const url = new URL(specifier, referring.identifier);
  const mocks = new Map([
    [new URL("../core/config.js", directorUrl).href, cfg],
    [new URL("../core/engine.js", directorUrl).href, core],
    [new URL("./mapprofile.js", directorUrl).href, mapprofile],
  ]);
  const mock = mocks.get(url.href);
  if (mock) return synthetic(url.href, mock);
  const mod = new vm.SourceTextModule(fs.readFileSync(url, "utf8"), {
    context,
    identifier: url.href,
    initializeImportMeta() {},
  });
  modules.set(url.href, mod);
  return mod;
};
const source = new vm.SourceTextModule(fs.readFileSync(directorUrl, "utf8"), {
  context,
  identifier: directorUrl.href,
});
await source.link(load);
await source.evaluate();

// Must not remove restored escape zone 42 or spawn boxes during reload prep
source.namespace.initDirector();
assert.deepEqual(removed, []);
assert.deepEqual(created, []);
assert.deepEqual(savedState.get("director.escapeZoneIds"), [42]);

// Once active, map_start and cfg.onReload safely replace the restored box
reloadPreparation = false;
for (const cb of handlers.get("map_start") || []) cb();
assert.deepEqual(Array.from(removed), [42]);
assert.equal(created.length, 1);
assert.deepEqual(Array.from(savedState.get("director.escapeZoneIds")), [100]);
"""
        result = subprocess.run(
            ["node", "--no-warnings", "--experimental-vm-modules", "--input-type=module", "--eval", script],
            cwd=ROOT,
            text=True,
            capture_output=True,
            check=False,
        )
        self.assertEqual(result.returncode, 0, result.stderr or result.stdout)

    def test_main_reload_and_config_deduplication_contracts(self):
        main = (ROOT / "native/scripts/main.js").read_text()
        config_src = (ROOT / "native/scripts/core/config.js").read_text()
        diag_src = (ROOT / "native/scripts/core/startup_diagnostics.js").read_text()

        # Single consolidated after_reload registration in main.js
        after_reload_calls = re.findall(r'reze\.on\(\s*["\']after_reload["\']', main)
        self.assertEqual(len(after_reload_calls), 1, after_reload_calls)

        # Canonical config constants exported once from core/config.js
        for const_name in ("CONFIG_DIRS", "DOMAINS", "SAFE_CUSTOM_CONFIG_RE", "SAFE_LOCAL_CUSTOM_RE"):
            self.assertRegex(config_src, rf"export const {const_name}\b")
        for dup_name in ("CONFIG_DIRS", "LOCAL_CONFIG_DOMAINS", "SAFE_LOCAL_CUSTOM_RE"):
            self.assertNotRegex(main, rf"\bconst {dup_name}\b")
        self.assertRegex(
            diag_src,
            r'import\s*\{[^}]*\bCONFIG_DIRS\b[^}]*\bDOMAINS\b[^}]*\bSAFE_LOCAL_CUSTOM_RE\b[^}]*\}\s*from\s*["\']\./config\.js["\']',
        )

        # main.js stays below the 700 LOC target
        self.assertLess(len(main.splitlines()), 700)

        # Extract lifecycle manifest blocks for owned modules and verify full symmetry + cleanup
        for mod_id, expected_hooks in {
            "core": ("core.snapshotCoreLifecycle", "core.restoreCoreLifecycle", "core.cleanupCore"),
            "director": ("director.snapshotDirector", "director.restoreDirector", "director.cleanupDirector"),
            "profiles": ("profiles.snapshotProfiles", "profiles.restoreProfiles", "profiles.cleanupProfiles"),
        }.items():
            pattern = rf'\{{[^{{}}]*id:\s*"{mod_id}"[^{{}}]*\}}'
            match = re.search(pattern, main, re.DOTALL)
            self.assertIsNotNone(match, f"Missing lifecycle entry for {mod_id}")
            block = match.group(0)
            self.assertIn(f"snapshot: {expected_hooks[0]}", block)
            self.assertIn(f"restore: {expected_hooks[1]}", block)
            self.assertIn(f"cleanup: {expected_hooks[2]}", block)

    def test_core_director_profiles_lifecycle_hooks_behavior(self):
        script = r"""
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

function makeMockBus() {
  const subs = new Map();
  let nextSub = 0;
  return {
    subs,
    on(name, cb) {
      const id = ++nextSub;
      if (!subs.has(name)) subs.set(name, new Map());
      subs.get(name).set(id, cb);
      return () => {
        const m = subs.get(name);
        if (m) m.delete(id);
      };
    },
    emit() {},
    count() {
      let total = 0;
      for (const m of subs.values()) total += m.size;
      return total;
    },
  };
}

function makeLoader(urlMap) {
  const context = vm.createContext({ console, Map, Set, Array, Object, Number, String, Boolean, Math, JSON, Date, Int32Array, Float64Array, Uint8Array, RegExp, Error, TypeError });
  const modules = new Map();
  const synthetic = (id, exports) => {
    if (modules.has(id)) return modules.get(id);
    const mod = new vm.SyntheticModule(Object.keys(exports), function () {
      for (const [k, v] of Object.entries(exports)) this.setExport(k, v);
    }, { context, identifier: id });
    modules.set(id, mod);
    return mod;
  };
  const load = (specifier, referring) => {
    if (urlMap.has(specifier)) return synthetic(specifier, urlMap.get(specifier));
    const url = new URL(specifier, referring.identifier);
    if (urlMap.has(url.href)) return synthetic(url.href, urlMap.get(url.href));
    if (modules.has(url.href)) return modules.get(url.href);
    const mod = new vm.SourceTextModule(fs.readFileSync(url, "utf8"), {
      context,
      identifier: url.href,
      initializeImportMeta() {},
    });
    modules.set(url.href, mod);
    return mod;
  };
  return { context, load };
}

// 1. core: cleanupCore unsubscribes all reze.on and cfg.onReload hooks
{
  const coreUrl = new URL("./native/scripts/core/engine.js", `file://${process.cwd()}/`);
  const rezeBus = makeMockBus();
  let cfgReloadSubs = 0;
  const saved = new Map();
  const reze = {
    server: { mapName: "ze_test", gameTime: 10, maxPlayers: 32, gameStarted: false, log() {}, error() {}, setCvarFloat() {}, setCvarString() {}, getCvarString: () => "", getCvarFloat: () => 0, precacheSound() {} },
    state: { get: (k) => saved.get(k), set: (k, v) => saved.set(k, v), del: (k) => saved.delete(k) },
    players: { all: () => [], alive: () => [], byId: () => null },
    bsp: { getMapData: () => ({ valid: false, entities: [], objectives: [] }) },
    entities: { findByClass: () => [] },
    sound: { sendAudio() {} },
    hud: { chat() {} },
    perf: { begin: () => 0, end() {}, snapshot: () => ({}) },
    CsTeam: { CT: 2, Terrorist: 1 },
    WinStatus: { Draw: 0, CTs: 2, Terrorists: 1 },
    on: rezeBus.on,
    registerCommand() {},
  };
  const cfg = {
    loadConfig() {},
    reloadConfig() {},
    get: (_k, fb) => fb,
    getInt: (_k, fb) => fb,
    getFloat: (_k, fb) => fb,
    getBool: (_k, fb) => fb,
    getString: (_k, fb) => fb,
    getRevision: () => 1,
    onReload: () => { cfgReloadSubs += 1; return () => { cfgReloadSubs -= 1; }; },
  };
  const i18n = { t: (_id, k) => k, broadcastChat() {} };
  const { context, load } = makeLoader(new Map([
    ["reze", reze],
    [new URL("./native/scripts/core/config.js", `file://${process.cwd()}/`).href, cfg],
    [new URL("./native/scripts/core/i18n.js", `file://${process.cwd()}/`).href, i18n],
  ]));
  const mod = new vm.SourceTextModule(fs.readFileSync(coreUrl, "utf8"), { context, identifier: coreUrl.href });
  await mod.link(load);
  await mod.evaluate();

  mod.namespace.initCore();
  assert.ok(rezeBus.count() > 0);
  assert.equal(cfgReloadSubs, 1);
  mod.namespace.cleanupCore();
  assert.equal(rezeBus.count(), 0);
  assert.equal(cfgReloadSubs, 0);
  // Can re-initialize cleanly after cleanup
  mod.namespace.initCore();
  assert.ok(rezeBus.count() > 0);
  assert.equal(cfgReloadSubs, 1);
  mod.namespace.cleanupCore();
  assert.equal(rezeBus.count(), 0);
}

// 2. director: snapshotDirector / restoreDirector / cleanupDirector
{
  const directorUrl = new URL("./native/scripts/modules/director.js", `file://${process.cwd()}/`);
  const rezeBus = makeMockBus();
  const coreBus = makeMockBus();
  let cfgReloadSubs = 0;
  let removed = 0;
  const saved = new Map([["director.escapeZoneIds", [77]]]);
  const reze = {
    server: { gameTime: 10, maxPlayers: 32 },
    state: { get: (k) => saved.get(k), set: (k, v) => saved.set(k, v), del: (k) => saved.delete(k) },
    players: { all: () => [], alive: () => [], byId: (id) => (id === 3 ? { id: 3, connected: true, alive: true, name: "Lead" } : null) },
    bsp: { getMapData: () => ({ valid: false, objectives: [] }) },
    entities: { byId: (id) => ({ id, valid: true, remove() { removed += 1; } }), createTriggerBox: () => ({ id: 90, valid: true }), findByClass: () => [] },
    semiclip: { setMode() {}, setPlayerTeam() {} },
    hud: { chat() {} },
    WinStatus: { CTs: 2 },
    on: rezeBus.on,
  };
  const cfg = {
    get: (_k, fb) => fb,
    onReload: () => { cfgReloadSubs += 1; return () => { cfgReloadSubs -= 1; }; },
  };
  const core = {
    Team: { HUMAN: 1, ZOMBIE: 2 },
    State: { ACTIVE: "active" },
    WinReason: { HUMANS_ESCAPED: "humans_escaped" },
    InfectReason: { LATE_JOIN: "late_join" },
    on: coreBus.on,
    emit: coreBus.emit,
    getTeam: () => 1,
    getState: () => "active",
    getCounts: () => ({ aliveHumans: 1, aliveZombies: 0 }),
    isHuman: () => true,
    isZombie: () => false,
    endRound: () => true,
  };
  const mapprofile = {
    ensureProfile: () => ({ escapeZones: [], triggers: [], breakables: [] }),
    toTriggerRules: () => [],
    toBossRules: () => [],
    toEscapeZones: () => [],
    profileCurrentMap() {},
  };
  const i18n = { t: (_id, k) => k, broadcastChat() {} };
  const { context, load } = makeLoader(new Map([
    ["reze", reze],
    [new URL("./native/scripts/core/config.js", `file://${process.cwd()}/`).href, cfg],
    [new URL("./native/scripts/core/engine.js", `file://${process.cwd()}/`).href, core],
    [new URL("./native/scripts/core/i18n.js", `file://${process.cwd()}/`).href, i18n],
    [new URL("./native/scripts/modules/mapprofile.js", `file://${process.cwd()}/`).href, mapprofile],
  ]));
  const mod = new vm.SourceTextModule(fs.readFileSync(directorUrl, "utf8"), { context, identifier: directorUrl.href });
  await mod.link(load);
  await mod.evaluate();

  mod.namespace.initDirector();
  mod.namespace.setStage(3, "Bridge");
  assert.equal(mod.namespace.setLeader(3), true);
  assert.ok(rezeBus.count() > 0);
  assert.ok(coreBus.count() > 0);
  assert.equal(cfgReloadSubs, 1);

  mod.namespace.snapshotDirector();
  assert.equal(saved.get("director.stage"), 3);
  assert.equal(saved.get("director.stageName"), "Bridge");
  assert.equal(saved.get("director.leader"), 3);
  assert.deepEqual(Array.from(saved.get("director.escapeZoneIds")), [77]);

  mod.namespace.cleanupDirector();
  assert.equal(rezeBus.count(), 0);
  assert.equal(coreBus.count(), 0);
  assert.equal(cfgReloadSubs, 0);
  // Cleanup must NOT delete live escape zone trigger boxes
  assert.equal(removed, 0);
  assert.deepEqual(Array.from(saved.get("director.escapeZoneIds")), [77]);

  mod.namespace.initDirector();
  mod.namespace.restoreDirector();
  assert.equal(mod.namespace.getStage(), 3);
  assert.equal(mod.namespace.getStageName(), "Bridge");
  assert.equal(mod.namespace.getLeader(), 3);
}

// 3. profiles: snapshotProfiles / restoreProfiles / cleanupProfiles
{
  const profilesUrl = new URL("./native/scripts/modules/profiles.js", `file://${process.cwd()}/`);
  const rezeBus = makeMockBus();
  const coreBus = makeMockBus();
  const saved = new Map();
  const files = new Map();
  const player = { id: 1, connected: true, bot: false, hltv: false, name: "Alice", authId: "STEAM_0:1:1234", ip: "127.0.0.1", getInfoKey: () => "" };
  const reze = {
    server: {
      listDir: () => [...files.keys()].filter((p) => p.startsWith("addons/reze/data/profiles/")).map((p) => p.split("/").pop()),
      readFile: (p) => files.get(p) ?? null,
      fileExists: (p) => files.has(p),
      writeFileAtomic: (p, data) => { files.set(p, data); return true; },
      deleteFile: (p) => { files.delete(p); },
      sha256: (s) => `h_${s}`,
      print() {},
      error() {},
    },
    state: { get: (k) => saved.get(k), set: (k, v) => saved.set(k, v), del: (k) => saved.delete(k) },
    players: { all: () => [player], byId: (id) => (id === 1 ? player : null) },
    storage: { load: () => null },
    on: rezeBus.on,
    registerCommand() {},
  };
  const cfg = { get: (_k, fb) => fb };
  const core = { on: coreBus.on, emit: coreBus.emit };
  const econ = { reloadPlayerFromStorage() {} };
  const i18n = { t: (_id, k) => k };
  const { context, load } = makeLoader(new Map([
    ["reze", reze],
    [new URL("./native/scripts/core/config.js", `file://${process.cwd()}/`).href, cfg],
    [new URL("./native/scripts/core/engine.js", `file://${process.cwd()}/`).href, core],
    [new URL("./native/scripts/core/i18n.js", `file://${process.cwd()}/`).href, i18n],
    [new URL("./native/scripts/modules/economy.js", `file://${process.cwd()}/`).href, econ],
  ]));
  const mod = new vm.SourceTextModule(fs.readFileSync(profilesUrl, "utf8"), { context, identifier: profilesUrl.href });
  await mod.link(load);
  await mod.evaluate();

  mod.namespace.initProfiles();
  const prof = mod.namespace.resolvePlayerProfile(player);
  assert.ok(prof && prof.profileId);
  mod.namespace.markDirty(prof.profileId);
  assert.ok(rezeBus.count() > 0);
  assert.ok(coreBus.count() > 0);

  const flushed = mod.namespace.snapshotProfiles();
  assert.equal(flushed, 1);
  assert.ok(saved.has("profiles.reloadBindings"));

  mod.namespace.cleanupProfiles();
  assert.equal(rezeBus.count(), 0);
  assert.equal(coreBus.count(), 0);
  assert.equal(mod.namespace.getLoadedProfile(1), null);

  mod.namespace.initProfiles();
  mod.namespace.restoreProfiles();
  assert.equal(saved.has("profiles.reloadBindings"), false);
  const restored = mod.namespace.getLoadedProfile(1);
  assert.ok(restored && restored.profileId === prof.profileId);
  mod.namespace.cleanupProfiles();
}
"""
        result = subprocess.run(
            ["node", "--no-warnings", "--experimental-vm-modules", "--input-type=module", "--eval", script],
            cwd=ROOT,
            text=True,
            capture_output=True,
            check=False,
        )
        self.assertEqual(result.returncode, 0, result.stderr or result.stdout)


if __name__ == "__main__":
    unittest.main()

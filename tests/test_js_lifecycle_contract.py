import pathlib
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


if __name__ == "__main__":
    unittest.main()

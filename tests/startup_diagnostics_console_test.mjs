import assert from "node:assert/strict";
import { eventBus, moduleLoader } from "./reze_vm_fixture.mjs";

const bus = eventBus();
const lines = [];
const pos = { x: 10, y: 20, z: 30 };
const stage = { order: 1, position: pos, label: "Dock", classname: "trigger_once",
  defendSeconds: 8, isEscape: true };
const bsp = {
  valid: true, mapName: "ZE_Dock", bspVersion: 30, parseTimeMs: 1.234,
  objectives: [stage],
  entities: [
    { bspIndex: 1, classname: "func_button", hasBrushBounds: true, centroid: pos,
      target: "gate", health: 99.7, message: "Ready",
      outputs: Array.from({ length: 7 }, (_, i) => ({ target: "lift", delaySec: i })) },
    { bspIndex: 2, classname: "info_target", targetname: "Boat", origin: pos },
  ],
};
let data = bsp;
let profile = { ...bsp, entityCount: 2, stages: [stage],
  spawns: { human: [pos], zombie: [], count: 1 },
  breakables: [{ isBossCandidate: true, bspIndex: 7, centroid: pos, health: 500 }, {}] };
const players = [
  { id: 1, name: "Ann", team: 2, alive: true, health: 81.9, origin: pos },
  { id: 2, name: "Bot", team: 1, bot: true, health: 0, origin: pos },
];
const server = {
  print: line => lines.push(line), mapName: bsp.mapName, version: "fixture",
  gameTime: 9.91, maxPlayers: 32,
  apiVersions: { rehldsMajor: 3, rehldsMinor: 1, regameMajor: 5, regameMinor: 2 },
  fileExists: path => /\/(users.ini|core.local.json|bots.local.json|maps\/ze_dock.local.json|lang\/en.local.json)$/.test(path),
  listDir: () => ["extra.local.json", "../bad.local.json", "other.json", null],
  readFile: () => [
    "; comment", "# comment", "// comment", "short", "STEAM_1 x a c",
    "192.0.2.1 x a d", '"Two Words" x ab a', "Guest x z", "Open x a e",
  ].join("\n"),
};
const config = { "admin.steamids": [" steam_1 ", "STEAM_1", ""], "bots.target_total": 44 };
const load = moduleLoader({
  reze: {
    server, on: bus.on, state: new Map([["reze.reloadCount", 3]]),
    bsp: { getMapData: () => data },
    players: { all: () => players, alive: () => players.filter(p => p.alive) },
    semiclip: { getMode: () => "humans" }, physics: { isFastBhop: () => true },
    hide: { getMode: id => id === 1 ? { mode: "distance", radius: 99.9 } : { mode: "off" } },
    perf: { snapshot: () => ({ tick: { calls: 5, avgMs: 0.125, maxMs: 0.25 } }) },
  },
  "core/config.js": {
    CONFIG_DIRS: ["a", "b"], DOMAINS: ["bots"], SAFE_LOCAL_CUSTOM_RE: /^[\w-]+\.local\.json$/,
    get: (key, fallback) => config[key] ?? fallback,
  },
});
const diagnostics = await load("core/startup_diagnostics.js");
const forced = [];
const runtimeMode = { standalone: true };
const commands = diagnostics.createStartupDiagnostics({
  runtimeMode, modeLabel: "Standalone",
  stackLifecycle: { diagnostics: () => ({
    initializationOrder: ["core", "hud"],
    modules: [
      { id: "core", initialized: true, dependencies: [], restored: true },
      { id: "hud", dependencies: ["core"], error: "missing API" },
    ],
  }) },
  i18n: { getDefaultLang: () => "EN" },
  mapprofile: {
    ensureProfile: () => profile,
    getBalance: () => ({ winCondition: "escape", escapeCount: 1, totalDefendSeconds: 8 }),
    profileCurrentMap(force) { forced.push(force); return profile; },
  },
});
function output(fn, arg) {
  lines.length = 0;
  fn(arg);
  return lines.join("\n");
}

const banner = output(commands.logStartupSummary, "reload");
assert.match(banner, /fixture\) — reload/);
assert.match(banner, /ZE_Dock \| Boots: 1 \| Reloads: 3/);
assert.match(banner, /admins=3 bots_target=32 overlays=bots.local.json,core.local.json,custom\/extra.local.json,lang\/en.local.json,maps\/ze_dock.local.json/);
assert.match(banner, /win=escape stages=1 escape=1 defend=8s spawns=1/);
runtimeMode.standalone = false;
assert.doesNotMatch(output(commands.logStartupSummary, "boot"), /Config:|Profile:/);
config["admin.allow_name_no_password"] = true;
assert.equal(diagnostics.countConfiguredAdmins(), 4);
for (const [value, expected] of [[-1, 0], ["invalid", 15], [6.9, 6]]) {
  config["bots.target_total"] = value;
  assert.equal(diagnostics.getEffectiveBotsTarget(), expected);
}
const lifecycle = output(commands.handleLifecycleStatus);
assert.match(lifecycle, /Order: core -> hud/);
assert.match(lifecycle, /core: ready restored deps=-/);
assert.match(lifecycle, /hud: inactive deps=core error=missing API/);
const status = output(commands.handleNativeStatus);
assert.match(status, /Connected=2 .*Alive=1 .*Active \/hide=1/);
assert.match(status, /Ann .*hp=82 hide=distance\(100u\)/);
assert.match(status, /tick +calls=5 +avg=0.125ms +max=0.250ms/);

const dump = output(commands.handleBspDump);
assert.match(dump, /pos=\(10, 20, 30\) msg="Ready" hp=100 outputs=.*lift@5s, \.\.\./);
assert.doesNotMatch(dump, /lift@6s|info_target/);
assert.match(dump, /defend=8s, ESCAPE/);
assert.match(output(commands.handleBspDump, [" BOAT "]), /info_target.*Boat/);
for (const term of ["gate", "Ready", "button"]) {
  assert.match(output(commands.handleBspDump, [term]), /Matched Entities: 1 \/ 2/);
}
assert.match(output(commands.handleBspDump, ["unknown"]), /Matched Entities: 0/);
data = { valid: false, bspPath: "bad.bsp" };
assert.match(output(commands.handleBspDump), /No valid BSP.*bad.bsp/);
data = null;
assert.match(output(commands.handleBspDump), /No valid BSP/);
const report = output(commands.handleMapProfile, ["json", "rebuild"]);
assert.match(report, /1 boss candidates/);
assert.match(report, /hp=500 pos=/);
assert.match(report, /Dock.*defend=8s, ESCAPE/);
assert.deepEqual(JSON.parse(lines.at(-1)), profile);
profile = null;
assert.match(output(commands.handleMapProfile, 42), /unavailable/);
assert.deepEqual(forced, [true, false]);
bus.assertEmpty();
console.log("PASS: startup_diagnostics_console");

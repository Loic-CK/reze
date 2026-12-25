import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const context = vm.createContext({});
const domain = {};
const state = new Map(), cvars = [], settings = [];
let backend;
const cvar = name => { cvars.push(name); return 0; };
const handlers = new Map(), commands = new Map(), calls = [], prints = [], switches = [];
const on = (name, fn) => handlers.set(name, fn);
const emit = (name, payload = {}) => handlers.get(name)(payload);
let enabled, hold, countdown = false, navLoaded = true, quota = 0, x = 0;
let ghostLoaded = false, recording = false, target;
let traceSeed, testOverrides;
const traceStats = { written: 77, dropped: 2, path: "ze_test.rezetrace" };
const profiles = [];
const bots = {
  setBrainProfile(p) { profiles.push({ ...p }); return p.triggerRadius !== 399; },
  setTestOverrides(spec) { testOverrides = spec && { ...spec }; return true; },
  startTrace(seed) { traceSeed = seed; return true; },
  traceStatus() { return { ...traceStats, active: traceSeed !== undefined }; },
  stopTrace() {
    const stopped = traceSeed !== undefined;
    traceSeed = undefined;
    return { ...traceStats, stopped };
  },
  setBackend(mode) { backend = mode; return true; },
  setNativeConfig: (...args) => settings.push(["native", ...args]),
  setDifficulty: (...args) => settings.push(["difficulty", ...args]),
  setPersonality: (...args) => settings.push(["personality", ...args]),
  getChatMode: () => "off",
  setChatMode: (...args) => settings.push(["chat", ...args]),
  hasGraph: () => false,
  count: () => 1,
  startRecording(id) {
    target = id;
    if (recording || id > 32) return false;
    return recording = true;
  },
  stopRecording(save) {
    const stopped = recording;
    recording = false;
    return { stopped, saved: stopped && save, path: stopped && save ? "map_1.rezedemo" : "", samples: stopped ? 12 : 0 };
  },
  available: () => true,
  list: () => [1],
  quota: () => quota,
  setQuota: value => { quota = value; },
  getState: () => ({ alive: true, origin: { x, y: 0, z: 0 } }),
  setBrainEnabled(value) {
    switches.push(["enabled", value]);
    return enabled = value;
  },
  setBrainHold(value) {
    switches.push(["hold", value]);
    return hold = value;
  },
  brainStatus: () => ({
    ghostLoaded, ghostNodes: 9, ghostLinks: 3, recording, recordedSamples: recording ? 12 : 0,
    enabled, navLoaded, active: enabled && !hold && navLoaded, polyCount: 123, objectCount: 7,
  }),
};
const mocks = {
  reze: {
    bots, on, CsTeam: { CT: 2, Terrorist: 1 }, players: { all: () => [] },
    state: { set: (k, v) => state.set(k, v), get: k => state.get(k), del: k => state.delete(k) },
    server: {
      print: line => prints.push(line), getCvarFloat: cvar, getCvarString: cvar,
      setCvarFloat: cvar, setCvarString: cvar,
    },
    registerCommand: (key, fn) => commands.set(key, fn),
  },
  "../../core/config.js": {
    getDomain: () => domain, get: (_, fallback) => fallback,
    onReload: fn => on("reload", fn),
  },
  "../../core/engine.js": { on, isCountdownHold: () => countdown },
  "../../core/constants.js": { INTERACTIVE_BUTTON_CLASSNAMES: [] },
  "../../core/utils.js": { clamp: (x, lo, hi) => Math.min(hi, Math.max(x, lo)) },
};
const chat = [], resets = [];
for (const name of ["Hazards", "Vehicles", "Navigation", "Tactics", "Progression"]) {
  const sub = {
    getDesiredPersonality: (_, fallback) => fallback,
    getRecoveryCount: () => 0, getPhase: () => "RUSH",
    onDefendStart: (_, only) => chat.push(["start", only]),
    onDefendEnd: (_, only) => chat.push(["end", only]),
  };
  for (const method of ["tick10Hz", "tick1Hz", "tickHumans", "tickZombies", "tickStuckRecovery",
                        "pressActiveButton", "onLeaderMarker"]) {
    sub[method] = () => calls.push(name + "." + method);
  }
  for (const method of ["onRoundStartPre", "resetRound", "onBotCleared", "markActivated",
                        "invalidateBspCache", "invalidateTargetCache", "onLeaderMarkerCleared"]) {
    sub[method] = () => {};
  }
  sub.onRoundStartPre = () => resets.push(name);
  mocks["./" + name.toLowerCase() + ".js"] = { ["create" + name]: () => sub };
}

const modules = new Map();
function source(name) {
  const url = new URL("../native/scripts/addons/bots/" + name, import.meta.url);
  return new vm.SourceTextModule(fs.readFileSync(url, "utf8"), { context, identifier: url.href });
}
const runtime = source("runtime.js");
function linkModule(key) {
  if (!modules.has(key)) {
    const mock = mocks[key] ?? {};
    modules.set(key, key === "./config.js" ? source(key) :
      new vm.SyntheticModule(Object.keys(mock), function () {
        for (const [k, v] of Object.entries(mock)) this.setExport(k, v);
      }, { context }));
  }
  return modules.get(key);
}
await runtime.link(linkModule);
await runtime.evaluate();
const api = runtime.namespace;
api.initBots();
assert.deepEqual(switches, [["enabled", true], ["hold", false]]);
assert.equal(api.getStatus().brain.active, true);
commands.get("reze_bot_status")();
assert.match(prints.at(-1), /brain=native\(polys=123,objs=7\)$/);

const profile = commands.get("reze_bot_profile");
profile();
assert.match(prints.at(-1), /Usage: reze_bot_profile reset \| pack v1,\.\.\.,v14 \| key=value \.\.\.$/);
profile(["reset"]);
assert.match(prints.at(-1), /profile=ok$/);
profile(["triggerRadius=400", "combatSprintSuppress=0.75", "defendBias=1"]);
assert.match(prints.at(-1), /profile=ok$/);
profile(["pack", "1.1,1.2,1.3,1.4,1.5,1.6,1.7,0.8,6,1800,1.4,1.6,55,0.25"]);
assert.match(prints.at(-1), /profile=ok$/);
for (const args of [["nope=1"], ["triggerRadius=500", "triggerRadius=600"], ["reset", "triggerBias=1"],
                    ["pack"], ["pack", "1,2,3"], ["pack", "1,1,1,1,1,1,1,1,1,1,1,1,1,bad"],
                    ["pack", "1,1,1,1,1,1,1,1,1,1,1,1,1,1e0"], ["pack", "1,1,1,1,1,1,1,1,1,1,1,1,1,1", "extra"],
                    ["triggerBias"], ["triggerBias=.5"], ["triggerBias=2e0"], ["triggerBias=" + "9".repeat(400)]]) {
  profile(args);
  assert.match(prints.at(-1), /profile=invalid$/);
}
profile(["triggerRadius=399"]);
assert.match(prints.at(-1), /profile=invalid$/);
assert.deepEqual(profiles, [
  {},
  { triggerRadius: 400, combatSprintSuppress: 0.75, defendBias: 1 },
  {
    retreatBias: 1.1, defendBias: 1.2, triggerBias: 1.3, barrierBias: 1.4, vehicleBias: 1.5,
    commitBonus: 1.6, congestionWeight: 1.7, bailoutMarginSec: 0.8, cooldownExponent: 6,
    triggerRadius: 1800, steerDangerHorizon: 1.4, laserHorizonSec: 1.6, stuckDecayPerSec: 55,
    combatSprintSuppress: 0.25,
  },
  { triggerRadius: 399 },
]);

ghostLoaded = true;
commands.get("reze_bot_status")();
assert.match(prints.at(-1), /ghost=1\(nodes=9,links=3\)$/);
ghostLoaded = false;
// Exercise countdown and activation against the real core state and gameplay modules.
const players = [];
mocks.reze.players.all = mocks.reze.players.alive = () => players;
mocks["../constants.js"] = { FL_DUCKING: 2, FL_FROZEN: 32 };
mocks["../utils.js"] = { makeCancellable: x => x };
mocks["../i18n.js"] = { broadcastChat() {} };
const engineState = source("../../core/engine/state.js");
modules.set("./state.js", engineState);
const gameplay = source("../../core/engine/gameplay.js");
await gameplay.link(linkModule);
await gameplay.evaluate();
const { live, State, Team } = engineState.namespace;
const testMode = commands.get("reze_bot_testmode");
for (const mode of ["stage0", "stage1"]) {
  testMode([mode]);
  const count = mode === "stage0" ? 1 : 4;
  while (players.length < count) {
    const id = players.length + 1;
    players.push({ id, alive: true, team: 2, resetMaxSpeed() { this.released = true; } });
    live.playerTeam[id] = Team.HUMAN;
  }
  Object.assign(live, { gameState: State.COUNTDOWN, countdownHold: true, stateEndTime: 15 });
  Object.assign(live.settings, { minPlayers: 2, freezeUntilSeconds: 10 });
  gameplay.namespace.updateStateMachine1Hz(0);
  assert.equal(live.countdownHold, false);
  assert.ok(players.every(p => p.released));
  gameplay.namespace.beginActiveRound();
  assert.equal(live.gameState, State.ACTIVE);
  assert.equal(live.countsCache.aliveHumans, count);
  assert.equal(live.roundEnded, false);
  assert.deepEqual(testOverrides, { disableCombat: true, bypassDoors: mode === "stage0" });
  assert.equal(state.get("bots.test_no_infect"), true);
  assert.equal(prints.at(-1), `[ReZE Brain] testmode=${mode}`);
}
for (const args of [[], ["stage2"], ["reset", "extra"]]) {
  testMode(args);
  assert.match(prints.at(-1), /Usage: reze_bot_testmode stage0\|stage1\|reset/);
  assert.equal(state.get("bots.test_no_infect"), true);
  assert.equal(testOverrides.bypassDoors, false);
}
testMode(["reset"]);
players.length = 0;
assert.equal(testOverrides, null);
assert.equal(state.has("bots.test_no_infect"), false);
assert.equal(prints.at(-1), "[ReZE Brain] testmode=reset");

const trace = commands.get("reze_bot_trace");
for (const args of [["start"], ["start", "42"], ["start", "4294967295"]]) {
  trace(args);
  assert.equal(traceSeed, Number(args[1] ?? 0));
  assert.match(prints.at(-1), /Trace started/);
  trace(["status"]);
  assert.match(prints.at(-1), /active=1 written=77 dropped=2 path=ze_test.rezetrace/);
  trace(["stop"]);
  assert.match(prints.at(-1), /stopped=1 written=77 dropped=2/);
}
for (const args of [[], ["bad"], ["stop", "1"], ["status", "1"], ["start", "1", "2"],
  ["start", "-1"], ["start", "4294967296"], ["start", "1.5"], ["start", "NaN"]]) {
  trace(args);
  assert.match(prints.at(-1), /Usage: reze_bot_trace/);
  assert.equal(traceSeed, undefined);
}

const record = commands.get("reze_bot_record");
record();
assert.match(prints.at(-1), /Usage/);
record(["start"]);
assert.equal(target, 0);
assert.match(prints.at(-1), /Recording started/);
record(["status"]);
assert.match(prints.at(-1), /recording=1 samples=12/);
record(["start", "33"]);
assert.match(prints.at(-1), /start failed/);
for (const args of [["start", "-1"], ["stop", "bad"], ["stop", "nosave", "extra"]]) {
  record(args);
  assert.match(prints.at(-1), /Usage/);
}
record(["stop"]);
assert.match(prints.at(-1), /stopped=1 saved=1 samples=12 path=map_1\.rezedemo$/);
record(["start", "7"]);
assert.equal(target, 7);
record(["stop", "nosave"]);
assert.match(prints.at(-1), /stopped=1 saved=0 samples=12 path=$/);
record(["status"]);
assert.match(prints.at(-1), /recording=0 samples=0/);
record(["stop"]);
assert.match(prints.at(-1), /stopped=0 saved=0 samples=0/);

function runEvents() {
  calls.length = 0;
  for (const event of ["map_start", "round_start", "countdown_tick", "stage_changed", "trigger_activated",
                       "defend_start", "defend_end", "leader_marker", "leader_marker_cleared",
                       "humanize_post", "boss_spawned", "tick_10hz", "tick_1hz"]) emit(event, { id: 2 });
}
runEvents();
assert.deepEqual(calls, []);
assert.deepEqual(chat, [["start", true], ["end", true]]);
quota = 0;
x = 200;
emit("tick_1hz");
assert.equal(quota, 15);
assert.equal(api.getStatus().moved, 1);
countdown = true;
emit("countdown_tick");
assert.deepEqual(switches.at(-1), ["hold", true]);
assert.equal(api.getStatus().brain.active, false);
countdown = false;
resets.length = 0;
emit("tick_10hz");
assert.deepEqual(resets, ["Hazards", "Vehicles", "Navigation", "Tactics"]);
assert.equal(hold, false);
assert.deepEqual(calls, []);

domain.brain = { enabled: false };
emit("reload");
assert.deepEqual(switches.at(-2), ["enabled", false]);
assert.equal(api.getStatus().brain.enabled, false);
commands.get("reze_bot_status")();
assert.match(prints.at(-1), /brain=yapb$/);
runEvents();
assert.deepEqual(chat.slice(-2), [["start", false], ["end", false]]);
const fallback = [...calls];
for (const tick of ["Hazards.tick10Hz", "Vehicles.tick10Hz", "Navigation.tick10Hz", "Tactics.tick10Hz",
                    "Progression.pressActiveButton", "Vehicles.tick1Hz", "Hazards.tick1Hz", "Navigation.tick1Hz",
                    "Tactics.tickHumans", "Tactics.tickZombies", "Hazards.tickStuckRecovery", "Tactics.onLeaderMarker"]) {
  assert.ok(calls.includes(tick), tick);
}
domain.brain.enabled = true;
navLoaded = false;
runEvents();
assert.deepEqual(calls, fallback);
const select = commands.get("reze_bot_backend");
assert.equal(backend, "yapb");
assert.ok(cvars.includes("yb_show_latency"));
navLoaded = true;
domain.backend = "native";
domain.seeding = { name_prefix: "[ZE] " };
domain.behavior = { difficulty: 4, think_fps: 45 };
settings.length = cvars.length = 0;
emit("reload");
assert.equal(backend, "native");
assert.deepEqual(settings, [
  ["native", 4, 1, 45, "[ZE] "], ["difficulty", 1, 4], ["personality", 1, 1], ["chat", 1, "manual"],
]);
assert.equal(api.getStatus().transparent, true);
select();
assert.equal(prints.at(-1), "[ReZE Bots] backend=native available=true");
assert.deepEqual(cvars, []);
select(["invalid"]);
assert.match(prints.at(-1), /Usage/);
assert.equal(backend, "native");
select(["yapb"]);
assert.equal(backend, "yapb");
assert.ok(cvars.includes("yb_show_latency"));
api.snapshotBots();
assert.equal(state.get("bots.backend_override"), "yapb");
api.cleanupBots();
api.initBots();
assert.equal(backend, "yapb");
api.restoreBots();
assert.equal(api.getStatus().backend, "yapb");
assert.equal(state.has("bots.backend_override"), false);
select(["reset"]);
assert.equal(backend, "native");
api.snapshotBots();
assert.equal(state.has("bots.backend_override"), false);
domain.backend = "unknown";
emit("reload");
assert.equal(backend, "yapb");
cvars.length = 0;
select(["native"]);
emit("reload");
assert.equal(api.getStatus().backend, "native");
prints.length = 0;
emit("tick_1hz");
assert.deepEqual(cvars, []);
assert.ok(!prints.some(line => line.includes("Warning")));
select(["reset"]);
assert.equal(backend, "yapb");
navLoaded = false;
delete bots.setBrainEnabled;
delete bots.setBrainHold;
delete bots.brainStatus;
runEvents();
assert.deepEqual(calls, fallback);
assert.equal(api.getStatus().brain.active, false);
commands.get("reze_bot_status")();
assert.match(prints.at(-1), /brain=yapb$/);
api.cleanupBots();
console.log("PASS: bot brain runtime");

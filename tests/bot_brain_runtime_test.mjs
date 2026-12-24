import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const context = vm.createContext({});
const domain = {};
const handlers = new Map(), commands = new Map(), calls = [], prints = [], switches = [];
const on = (name, fn) => handlers.set(name, fn);
const emit = (name, payload = {}) => handlers.get(name)(payload);
let enabled, hold, countdown = false, navLoaded = true, quota = 0, x = 0;
let ghostLoaded = false, recording = false, target;
const bots = {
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
    bots, on, players: { all: () => [] },
    server: { print: line => prints.push(line) },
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
await runtime.link(key => {
  if (!modules.has(key)) {
    const mock = mocks[key] ?? {};
    modules.set(key, key === "./config.js" ? source(key) :
      new vm.SyntheticModule(Object.keys(mock), function () {
        for (const [k, v] of Object.entries(mock)) this.setExport(k, v);
      }, { context }));
  }
  return modules.get(key);
});
await runtime.evaluate();
const api = runtime.namespace;
api.initBots();
assert.deepEqual(switches, [["enabled", true], ["hold", false]]);
assert.equal(api.getStatus().brain.active, true);
commands.get("reze_bot_status")();
assert.match(prints.at(-1), /brain=native\(polys=123,objs=7\)$/);

ghostLoaded = true;
commands.get("reze_bot_status")();
assert.match(prints.at(-1), /ghost=1\(nodes=9,links=3\)$/);
ghostLoaded = false;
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

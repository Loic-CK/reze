import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const entryUrl = new URL("../native/scripts/addons/bots.js", import.meta.url);

async function fixture({
  available = true,
  targetTotal = 15,
  maxPlayers = 32,
  taskById = {},
} = {}) {
  const handlers = new Map();
  const commands = new Map();
  const errors = [];
  const goals = [];
  const kicks = [];
  const taskCounts = taskById;
  const cvars = new Map([
    ["yb_user_follow_percent", 20],
    ["yb_user_max_followers", 1],
    ["yb_camping_allowed", 1],
    ["yb_walking_allowed", 1],
    ["yb_think_fps", 40],
    ["yb_preferred_personality", "normal"],
  ]);
  const state = new Map();
  let quota = 0;
  let stage = 2;
  const players = [
    { id: 1, connected: true, alive: true, bot: true, hltv: false, team: 2 },
    { id: 2, connected: true, alive: true, bot: true, hltv: false, team: 1 },
    { id: 3, connected: true, alive: true, bot: false, hltv: false, team: 2 },
    { id: 4, connected: true, alive: true, bot: false, hltv: true, team: 2 },
  ];
  const bots = {
    available: () => available,
    version: () => "4.5.0",
    list: () => [1, 2],
    count: () => 2,
    isBot: (id) => id === 1 || id === 2,
    add: () => 0,
    kick: (id) => { kicks.push(id); return true; },
    quota: () => quota,
    setQuota: (value) => { quota = value; return true; },
    setGoal: (id, origin) => { goals.push({ id, origin: { ...origin } }); return true; },
    getState: (id) => ({
      alive: id === 1 || id === 2,
      origin: { x: id * 100, y: 0, z: 0 },
      task: taskCounts[id] ?? 0,
      stuckTime: 0,
    }),
  };
  const reze = {
    bots,
    players: {
      all: () => players,
      byId: (id) => players.find((player) => player.id === id) || null,
    },
    bsp: {
      getEntities: () => [{
        targetname: "gate_two",
        centroid: { x: 100, y: 200, z: 36 },
        origin: { x: 0, y: 0, z: 0 },
      }],
    },
    server: {
      realTime: 100,
      maxPlayers,
      print() {},
      error: (message) => errors.push(message),
      getCvarFloat: (name) => Number(cvars.get(name) ?? 0),
      getCvarString: (name) => String(cvars.get(name) ?? ""),
      setCvarFloat: (name, value) => cvars.set(name, value),
      setCvarString: (name, value) => cvars.set(name, value),
    },
    registerCommand: (name, callback) => commands.set(name, callback),
    state: {
      get: (key) => state.get(key),
      set: (key, value) => state.set(key, value),
      del: (key) => state.delete(key),
    },
    on: (name, callback) => {
      if (!handlers.has(`reze:${name}`)) handlers.set(`reze:${name}`, []);
      handlers.get(`reze:${name}`).push(callback);
    },
  };
  const cfg = {
    get: (path, fallback) => path === "bots.target_total" ? targetTotal : fallback,
    getDomain: () => ({ backend: "yapb", target_total: targetTotal }),
  };
  const core = {
    isZombie: (id) => id === 2,
    on: (name, callback) => {
      if (!handlers.has(name)) handlers.set(name, []);
      handlers.get(name).push(callback);
    },
  };
  const director = {
    getStage: () => stage,
    getStageFlow: () => ({
      total: 2,
      stages: [{ order: 2, targetname: "gate_two" }],
    }),
  };
  const mocks = new Map([
    [new URL("reze", entryUrl).href, reze],
    [new URL("../core/config.js", entryUrl).href, cfg],
    [new URL("../core/engine.js", entryUrl).href, core],
    [new URL("../modules/director.js", entryUrl).href, director],
  ]);
  const context = vm.createContext({ console });
  const modules = new Map();
  const synthetic = (url, exports) => {
    if (modules.has(url)) return modules.get(url);
    const module = new vm.SyntheticModule(Object.keys(exports), function () {
      for (const [name, value] of Object.entries(exports)) this.setExport(name, value);
    }, { context, identifier: url });
    modules.set(url, module);
    return module;
  };
  const load = (specifier, referring) => {
    const url = new URL(specifier, referring.identifier);
    const mock = mocks.get(url.href);
    if (mock) return synthetic(url.href, mock);
    const module = new vm.SourceTextModule(fs.readFileSync(url, "utf8"), {
      context,
      identifier: url.href,
      initializeImportMeta() {},
    });
    modules.set(url.href, module);
    return module;
  };
  const source = new vm.SourceTextModule(fs.readFileSync(entryUrl, "utf8"), {
    context,
    identifier: entryUrl.href,
  });
  await source.link(load);
  await source.evaluate();
  source.namespace.initBots();
  const emit = (name) => {
    for (const callback of handlers.get(name) || []) callback({});
  };
  return { source, players, goals, kicks, errors, commands, state, cvars, get quota() { return quota; }, emit };
}

{
  const f = await fixture({ targetTotal: 15 });
  assert.equal(f.quota, 14, "quota targets total players minus real players");
  assert.deepEqual([...f.commands.keys()], [
    "reze_bot_status",
    "reze_bot_diagnostic",
    "reze_bot_quota",
  ]);
  assert.equal(f.cvars.get("yb_user_follow_percent"), 0);
  assert.equal(f.cvars.get("yb_user_max_followers"), 0);
  assert.equal(f.cvars.get("yb_preferred_personality"), "rusher");
  assert.equal(f.cvars.get("yb_camping_allowed"), 0);
  assert.equal(f.cvars.get("yb_walking_allowed"), 0);
  assert.equal(f.cvars.get("yb_think_fps"), 60);
}

{
  const f = await fixture({ targetTotal: 15 });
  f.commands.get("reze_bot_quota")(["3"]);
  assert.equal(f.quota, 3, "manual quota applies when non-negative");
  f.commands.get("reze_bot_quota")(["-1"]);
  assert.equal(f.quota, 14, "minus one clears the override");
}

{
  const f = await fixture({ targetTotal: 99, maxPlayers: 8 });
  assert.equal(f.quota, 6, "quota leaves capacity for real players and one reserved slot");
}

{
  const f = await fixture({ available: false });
  assert.equal(f.quota, 0);
  assert.match(f.errors[0], /YaPB backend unavailable/);
  assert.equal(f.source.namespace.getStatus().available, false);
  f.emit("tick_1hz");
  assert.equal(f.errors.length, 1, "unavailable status is throttled");
}

{
  const f = await fixture();
  f.emit("round_start_pre");
  f.emit("stage_changed");
  f.emit("tick_1hz");
  assert.equal(f.goals.length, 1, "human bot receives one goal per stage/round");
  assert.deepEqual(f.goals[0], { id: 1, origin: { x: 100, y: 200, z: 36 } });
  f.players[0].id = 10;
  f.emit("stage_changed");
  assert.equal(f.goals.length, 1, "goals are not repeatedly reassigned");
}

{
  const f = await fixture({ targetTotal: 15 });
  f.commands.get("reze_bot_quota")(["4"]);
  f.emit("reze:before_reload");
  assert.equal(f.state.get("bots.yapb.quota_override"), 4, "manual quota is saved before reload");
  f.source.namespace.initBots();
  assert.equal(f.quota, 4, "manual quota is restored after reload");
  assert.equal(f.state.has("bots.yapb.quota_override"), false, "saved override is consumed");
}

{
  const f = await fixture();
  f.emit("stage_changed");
  assert.equal(f.goals.some((goal) => goal.id === 2), false, "zombies are never overridden");
  assert.deepEqual(Object.keys(f.source.namespace).sort(), ["getStatus", "initBots"]);
}

{
  const f = await fixture({ taskById: { 1: 3, 2: 2 } });
  f.emit("tick_1hz");
  assert.deepEqual(f.kicks, [1], "active FollowUser tasks are retired");
  f.emit("tick_1hz");
  assert.deepEqual(f.kicks, [1], "a retiring bot is only kicked once");
}

console.log("PASS: YaPB director quota, availability, goals, and facade contract");

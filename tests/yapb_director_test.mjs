import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const entryUrl = new URL("../native/scripts/addons/bots.js", import.meta.url);

async function fixture({
  available = true,
  targetTotal = 15,
  maxPlayers = 32,
  taskById = {},
  buttonClassname = "func_button",
  countdownHold = false,
  stageFlow = {
    total: 2,
    stages: [{ order: 2, targetname: "gate_two" }],
  },
  objectives = [],
  causalButtons = [],
} = {}) {
  const handlers = new Map();
  const commands = new Map();
  const errors = [];
  const goals = [];
  const kicks = [];
  const kickOptions = [];
  const uses = [];
  const difficultySets = [];
  const personalitySets = [];
  const chatModeSets = [];
  const chatModes = new Map([[1, "auto"], [2, "auto"]]);
  let findByClassCalls = 0;
  let hold = countdownHold;
  const taskCounts = taskById;
  const cvars = new Map([
    ["yb_user_follow_percent", 20],
    ["yb_user_max_followers", 1],
    ["yb_difficulty", 1],
    ["yb_difficulty_auto", 1],
    ["yb_difficulty_lock", 1],
    ["yb_dont_shoot", 1],
    ["yb_ignore_enemies", 1],
    ["yb_ignore_enemies_after_spawn_time", 5],
    ["yb_stab_close_enemies", 0],
    ["yb_camping_allowed", 1],
    ["yb_walking_allowed", 1],
    ["yb_has_team_semiclip", 0],
    ["yb_think_fps", 40],
    ["yb_preferred_personality", "normal"],
    ["yb_botbuy", 1],
    ["yb_economics_rounds", 1],
    ["yb_radio_mode", 2],
    ["yb_check_darkness", 1],
    ["yb_path_astar_post_smooth", 0],
    ["yb_breakable_health_limit", 500],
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
    kick: (id, opts) => {
      kicks.push(id);
      kickOptions.push({
        id,
        opts: opts && typeof opts === "object"
          ? { silent: Boolean(opts.silent), reduceQuota: Boolean(opts.reduceQuota) }
          : opts,
      });
      return true;
    },
    quota: () => quota,
    setQuota: (value) => { quota = value; return true; },
    setGoal: (id, origin) => { goals.push({ id, origin: { ...origin } }); return true; },
    setGoalNode: () => true,
    setMovement: () => true,
    setLookAt: () => true,
    getPathNode: () => -1,
    setDifficulty: (id, difficulty) => { difficultySets.push({ id, difficulty }); return true; },
    setPersonality: (id, personality) => { personalitySets.push({ id, personality }); return true; },
    hasGraph: () => true,
    nodeCount: () => 128,
    findNearestNode: () => 0,
    getNodeOrigin: () => ({ x: 0, y: 0, z: 0 }),
    getNodeFlags: () => 0,
    isNodeReachable: () => true,
    getNodeDistance: () => 64,
    getChatMode: (id) => chatModes.get(id) || "invalid",
    setChatMode: (id, mode) => {
      chatModes.set(id, mode);
      chatModeSets.push({ id, mode });
      return true;
    },
    sendChat: () => true,
    getState: (id) => ({
      alive: id === 1 || id === 2,
      origin: { x: id * 100, y: 0, z: 0 },
      task: taskCounts[id] ?? 0,
      difficulty: 1,
      personality: 0,
      moving: true,
      pathLength: 3,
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
        bspIndex: 7,
        classname: buttonClassname,
        targetname: "gate_two",
        centroid: { x: 100, y: 200, z: 36 },
        origin: { x: 0, y: 0, z: 0 },
      }],
      getObjectives: () => objectives,
      getCausalGraph: () => ({ buttons: causalButtons }),
    },
    entities: {
      findByClass: (classname) => {
        findByClassCalls += 1;
        return classname === buttonClassname ? [{
          id: 40,
          valid: true,
          classname,
          targetname: "gate_two",
        }] : [];
      },
      traceLine: () => ({
        endPos: { x: 0, y: 0, z: 0 },
        planeNormal: { x: 0, y: 0, z: 1 },
        fraction: 1,
        hitEnt: 40,
        allSolid: false,
        startSolid: false,
      }),
      useEntity: (entityId, activatorId) => {
        uses.push({ entityId, activatorId });
        return true;
      },
    },
    server: {
      realTime: 100,
      gameTime: 100,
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
    isCountdownHold: () => hold,
    on: (name, callback) => {
      if (!handlers.has(name)) handlers.set(name, []);
      handlers.get(name).push(callback);
    },
  };
  const director = {
    getStage: () => stage,
    getStageFlow: () => stageFlow,
  };
  const mocks = new Map([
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
    if (specifier === "reze") return synthetic("reze", reze);
    const url = new URL(specifier, referring.identifier);
    if (modules.has(url.href)) return modules.get(url.href);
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
  const emit = (name, payload = {}) => {
    for (const callback of handlers.get(name) || []) callback(payload);
  };
  return {
    source,
    players,
    goals,
    kicks,
    kickOptions,
    uses,
    difficultySets,
    personalitySets,
    chatModeSets,
    errors,
    commands,
    state,
    cvars,
    get findByClassCalls() { return findByClassCalls; },
    setCountdownHold(value) { hold = Boolean(value); },
    get quota() { return quota; },
    emit,
  };
}

async function directorEventFixture() {
  const directorUrl = new URL("../native/scripts/modules/director.js", import.meta.url);
  const handlers = new Map();
  const emitted = [];
  const savedState = new Map();
  const player = {
    id: 1,
    name: "bot-1",
    connected: true,
    alive: true,
    hltv: false,
    bot: true,
  };
  const reze = {
    server: {
      gameTime: 100,
      roundElapsed: 0,
      maxPlayers: 32,
    },
    state: {
      get: (key) => savedState.get(key),
      set: (key, value) => savedState.set(key, value),
    },
    players: {
      all: () => [player],
      alive: () => [player],
      byId: (id) => id === player.id ? player : null,
    },
    bsp: {
      getMapData: () => ({
        valid: true,
        objectives: [{
          targetname: "gate_two",
          label: "Gate Two",
          defendSeconds: 0,
          isEscape: true,
        }],
      }),
    },
    entities: {
      byId: () => null,
      createTriggerBox: () => null,
      findByClass: () => [],
    },
    semiclip: {
      setMode() {},
      setPlayerTeam() {},
    },
    hud: {
      chat() {},
    },
    WinStatus: { CTs: 2 },
    on: (name, callback) => {
      if (!handlers.has(name)) handlers.set(name, []);
      handlers.get(name).push(callback);
    },
  };
  const cfg = {
    get: (_path, fallback) => fallback,
    onReload() {},
  };
  const core = {
    Team: { HUMAN: 1, ZOMBIE: 2 },
    State: { ACTIVE: "active" },
    WinReason: { HUMANS_ESCAPED: "humans_escaped" },
    InfectReason: { LATE_JOIN: "late_join" },
    on() {},
    emit: (name, event) => emitted.push({ name, event }),
    getTeam: () => core.Team.HUMAN,
    getState: () => core.State.ACTIVE,
    getCounts: () => ({ aliveHumans: 1, aliveZombies: 0 }),
    isHuman: () => true,
    isZombie: () => false,
    endRound: () => true,
  };
  const mapprofile = {
    ensureProfile: () => null,
    toTriggerRules: () => [],
    toBossRules: () => [],
    toEscapeZones: () => [],
    profileCurrentMap() {},
  };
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
    if (specifier === "reze") return synthetic("reze", reze);
    const url = new URL(specifier, referring.identifier);
    const mocks = new Map([
      [new URL("../core/config.js", directorUrl).href, cfg],
      [new URL("../core/engine.js", directorUrl).href, core],
      [new URL("./mapprofile.js", directorUrl).href, mapprofile],
    ]);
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
  const source = new vm.SourceTextModule(fs.readFileSync(directorUrl, "utf8"), {
    context,
    identifier: directorUrl.href,
  });
  await source.link(load);
  await source.evaluate();
  source.namespace.initDirector();
  return {
    emitted,
    emitEntityUse(entity) {
      for (const callback of handlers.get("entity_use") || []) {
        callback({ entity, activator: player.id, cancelled: false });
      }
    },
  };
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
  assert.equal(f.cvars.get("yb_difficulty"), 3);
  assert.equal(f.cvars.get("yb_difficulty_auto"), 0);
  assert.equal(f.cvars.get("yb_difficulty_lock"), 0);
  assert.equal(f.cvars.get("yb_dont_shoot"), 0);
  assert.equal(f.cvars.get("yb_ignore_enemies"), 0);
  assert.equal(f.cvars.get("yb_ignore_enemies_after_spawn_time"), 0);
  assert.equal(f.cvars.get("yb_stab_close_enemies"), 1);
  assert.equal(f.cvars.get("yb_camping_allowed"), 0);
  assert.equal(f.cvars.get("yb_walking_allowed"), 0);
  assert.equal(f.cvars.get("yb_has_team_semiclip"), 1);
  assert.equal(f.cvars.get("yb_think_fps"), 60);
  assert.equal(f.cvars.get("yb_botbuy"), 0);
  assert.equal(f.cvars.get("yb_economics_rounds"), 0);
  assert.equal(f.cvars.get("yb_radio_mode"), 0);
  assert.equal(f.cvars.get("yb_check_darkness"), 0);
  assert.equal(f.cvars.get("yb_path_astar_post_smooth"), 1);
  assert.equal(f.cvars.get("yb_breakable_health_limit"), 2000);
  assert.deepEqual(f.difficultySets, [
    { id: 1, difficulty: 3 },
    { id: 2, difficulty: 3 },
  ]);
  assert.deepEqual(f.personalitySets, [
    { id: 1, personality: 1 },
    { id: 2, personality: 1 },
  ]);
  assert.deepEqual(f.chatModeSets, [
    { id: 1, mode: "manual" },
    { id: 2, mode: "manual" },
  ]);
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
  f.emit("reze:prepare_reload");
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
  const f = await fixture();
  f.players[0].origin = { x: 130, y: 200, z: 36 };
  f.players[0].viewOfs = { x: 0, y: 0, z: 28 };
  f.emit("tick_10hz");
  f.emit("tick_10hz");
  assert.deepEqual(
    f.uses,
    [{ entityId: 40, activatorId: 1 }],
    "a visible nearby active-stage button is used once before retry cooldown"
  );
}

{
  const f = await fixture({ buttonClassname: "func_rot_button" });
  f.players[0].origin = { x: 130, y: 200, z: 36 };
  f.players[0].viewOfs = { x: 0, y: 0, z: 28 };
  f.emit("tick_10hz");
  assert.deepEqual(
    f.uses,
    [{ entityId: 40, activatorId: 1 }],
    "a rotating escape button is usable by a nearby human bot"
  );
}

{
  const f = await directorEventFixture();
  f.emitEntityUse({
    id: 40,
    valid: true,
    classname: "func_rot_button",
    targetname: "gate_two",
  });
  assert.equal(
    f.emitted.filter(({ name }) => name === "escape_triggered").length,
    1,
    "the real director processes rotating-button escape events"
  );
}

{
  const f = await fixture({
    stageFlow: { total: 0, stages: [] },
    objectives: [
      { bspIndex: 12, classname: "trigger_once", targetname: "exit_trigger", position: { x: 10, y: 10, z: 10 }, isEscape: true },
    ],
    causalButtons: [
      {
        bspIndex: 8,
        targetname: "exit_button",
        classname: "func_button",
        position: { x: 30, y: 40, z: 50 },
        method: "use",
        targetBspIndices: [12],
      },
    ],
  });
  f.emit("stage_changed");
  assert.deepEqual(
    f.goals,
    [{ id: 1, origin: { x: 30, y: 40, z: 50 } }],
    "a unique causal escape-button link is used as the fallback objective"
  );
}

{
  const f = await fixture({
    stageFlow: { total: 0, stages: [] },
    objectives: [
      { bspIndex: 10, classname: "func_button", targetname: "exit_a", position: { x: 10, y: 10, z: 10 }, isEscape: true },
      { bspIndex: 11, classname: "func_button", targetname: "exit_b", position: { x: 20, y: 20, z: 20 }, isEscape: true },
    ],
    causalButtons: [
      { bspIndex: 10, targetname: "exit_a", classname: "func_button", position: { x: 10, y: 10, z: 10 }, method: "use" },
      { bspIndex: 11, targetname: "exit_b", classname: "func_button", position: { x: 20, y: 20, z: 20 }, method: "use" },
    ],
  });
  f.emit("tick_10hz");
  assert.equal(f.goals.length, 0, "ambiguous escape buttons do not become fallback goals");
  assert.equal(f.uses.length, 0, "ambiguous escape buttons are never assisted");
}

{
  const f = await fixture({ taskById: { 1: 3, 2: 2 } });
  const goalsBefore = f.goals.length;
  f.emit("tick_1hz");
  assert.deepEqual(f.kicks, [], "first FollowUser tick re-assigns goal before kicking");
  assert.equal(f.goals.length, goalsBefore + 1, "first FollowUser tick re-assigns stage goal");
  f.emit("tick_1hz");
  assert.deepEqual(f.kicks, [1], "persisted FollowUser task is silent-kicked on second tick");
  assert.deepEqual(
    f.kickOptions,
    [{ id: 1, opts: { silent: true, reduceQuota: false } }],
    "FollowUser kick is silent and preserves quota"
  );
  f.emit("tick_1hz");
  assert.deepEqual(f.kicks, [1], "a retiring bot is only kicked once");
}

{
  const f = await fixture({ countdownHold: true });
  f.players[0].origin = { x: 130, y: 200, z: 36 };
  f.players[0].viewOfs = { x: 0, y: 0, z: 28 };
  f.emit("round_start");
  f.emit("tick_10hz");
  assert.equal(f.goals.length, 0, "goals are withheld during countdown hold");
  assert.equal(f.uses.length, 0, "buttons are not pressed during countdown hold");

  f.setCountdownHold(false);
  f.emit("countdown_tick");
  f.emit("tick_10hz");
  f.emit("tick_10hz");
  assert.equal(f.goals.length, 1, "goals assign once countdown hold releases");
  assert.equal(f.uses.length, 1, "button is usable once countdown hold releases");
  assert.equal(f.findByClassCalls, 1, "live stage button lookup is cached across 10Hz ticks");
}

console.log("PASS: YaPB director quota, combat, goals, buttons, and facade contract");

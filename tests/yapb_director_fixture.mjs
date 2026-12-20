import fs from "node:fs";
import vm from "node:vm";

const entryUrl = new URL("../native/scripts/addons/bots.js", import.meta.url);

export async function fixture({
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
  causalDoors = [],
  causalTeleports = [],
  causalVehicles = [],
  defendState = { active: false, label: "", remaining: 0, total: 0 },
  customPlayers = null,
  customBotIds = null,
  stateOverrides = {},
  seedingOverrides = {},
  tacticsOverrides = {},
  hazardsOverrides = {},
  bossState = { active: false, ent: 0, name: "", hp: 0, maxHp: 0 },
  scriptedBosses = {},
  extraEntities = {},
  activeLasers = [],
  hullVacant = true,
} = {}) {
  const handlers = new Map();
  const reloadHandlers = [];
  const commands = new Map();
  const prints = [];
  const errors = [];
  const goals = [];
  const kicks = [];
  const kickOptions = [];
  const uses = [];
  const lookAts = [];
  const chats = [];
  const unstucks = [];
  const bossDamages = [];
  const sparks = [];
  const difficultySets = [];
  const personalitySets = [];
  const chatModeSets = [];
  const chatModes = new Map();
  let findByClassCalls = 0;
  let hold = countdownHold;
  let loadoutProvider = null;
  let currentGameTime = 100;
  let curDefend = { ...defendState };
  let curBoss = { ...bossState };
  let curLasers = activeLasers;
  let curGameState = "active";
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
    ["yb_path_astar_post_smooth", 1],
    ["yb_breakable_health_limit", 1500],
    ["yb_freeze_bots", 1],
    ["yb_show_latency", 2],
    ["yb_show_avatars", 1],
    ["yb_join_after_player", 1],
    ["yb_name_prefix", "[SPOOF] "],
  ]);
  const state = new Map();
  let quota = 0;
  let stage = 2;
  const players = customPlayers || [
    { id: 1, connected: true, alive: true, bot: true, hltv: false, team: 2 },
    { id: 2, connected: true, alive: true, bot: true, hltv: false, team: 1 },
    { id: 3, connected: true, alive: true, bot: false, hltv: false, team: 2 },
    { id: 4, connected: true, alive: true, bot: false, hltv: true, team: 2 },
  ];
  const botIds = customBotIds || [1, 2];
  for (const id of botIds) chatModes.set(id, "auto");
  const bots = {
    available: () => available,
    version: () => "4.5.0",
    list: () => botIds,
    count: () => botIds.length,
    isBot: (id) => botIds.includes(id),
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
    setLookAt: (id, origin) => {
      lookAts.push({ id, origin: origin ? { ...origin } : null });
      return true;
    },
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
    sendChat: (id, message, teamOnly, force) => {
      chats.push({ id, message, teamOnly, force });
      return true;
    },
    getState: (id) => {
      const ov = stateOverrides[id] || {};
      return {
        alive: botIds.includes(id),
        origin: { x: id * 100, y: 0, z: 0 },
        goal: -1,
        task: taskCounts[id] ?? 0,
        difficulty: 1,
        personality: 0,
        enemy: 0,
        enemyReachable: false,
        moving: true,
        pathLength: 3,
        stuckTime: 0,
        ...ov,
      };
    },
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
      getCausalGraph: () => ({
        buttons: causalButtons,
        doors: causalDoors,
        teleports: causalTeleports,
        vehicles: causalVehicles,
      }),
    },
    entities: {
      byId: (id) => extraEntities[id] || null,
      isHullVacant: () => hullVacant,
      findByClass: (classname) => {
        findByClassCalls += 1;
        if (classname === buttonClassname) {
          return [{ id: 40, valid: true, classname, targetname: "gate_two" }];
        }
        return Object.values(extraEntities).filter((e) => e?.classname === classname);
      },
      traceLine: (start, end) => ({
        endPos: { x: 0, y: 0, z: 0 },
        planeNormal: { x: 0, y: 0, z: 1 },
        fraction: start && end && start.x === end.x && start.y === end.y && start.z - end.z === 64 ? 0.56 : 1,
        hitEnt: 40,
        allSolid: false,
        startSolid: false,
      }),
      useEntity: (entityId, activatorId) => {
        uses.push({ entityId, activatorId });
        return true;
      },
    },
    lasers: {
      list: () => curLasers,
    },
    fx: {
      sparks: (pos) => sparks.push({ ...pos }),
    },
    server: {
      realTime: 100,
      get gameTime() { return currentGameTime; },
      maxPlayers,
      print: (message) => prints.push(String(message)),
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
      const key = `reze:${name}`;
      if (!handlers.has(key)) handlers.set(key, []);
      handlers.get(key).push(callback);
      return () => {
        const list = handlers.get(key);
        const idx = list ? list.indexOf(callback) : -1;
        if (idx !== -1) list.splice(idx, 1);
      };
    },
  };
  const cfg = {
    get: (path, fallback) => {
      if (path === "bots.target_total") return targetTotal;
      if (path.startsWith("bots.seeding.")) {
        const k = path.slice("bots.seeding.".length);
        if (k in seedingOverrides) return seedingOverrides[k];
      }
      if (path.startsWith("bots.tactics.")) {
        const k = path.slice("bots.tactics.".length);
        if (k in tacticsOverrides) return tacticsOverrides[k];
      }
      if (path.startsWith("bots.hazards.")) {
        const k = path.slice("bots.hazards.".length);
        if (k in hazardsOverrides) return hazardsOverrides[k];
      }
      return fallback;
    },
    getDomain: () => ({
      backend: "yapb",
      target_total: targetTotal,
      seeding: seedingOverrides,
      tactics: tacticsOverrides,
      hazards: hazardsOverrides,
    }),
    onReload: (cb) => {
      reloadHandlers.push(cb);
      return () => {
        const idx = reloadHandlers.indexOf(cb);
        if (idx !== -1) reloadHandlers.splice(idx, 1);
      };
    },
  };
  const core = {
    State: { WAITING: "waiting", ACTIVE: "active" },
    getState: () => curGameState,
    isZombie: (id) => {
      const p = players.find((pl) => pl.id === id);
      return p ? p.team === 1 : id === 2;
    },
    isCountdownHold: () => hold,
    on: (name, callback) => {
      if (!handlers.has(name)) handlers.set(name, []);
      handlers.get(name).push(callback);
      return () => {
        const list = handlers.get(name);
        const idx = list ? list.indexOf(callback) : -1;
        if (idx !== -1) list.splice(idx, 1);
      };
    },
  };
  const director = {
    getStage: () => stage,
    getStageFlow: () => stageFlow,
    getDefendState: () => curDefend,
    getBossState: () => curBoss,
    unstuckPlayer: (id) => {
      unstucks.push(id);
      return true;
    },
  };
  const weapons = {
    setBotLoadoutProvider: (fn) => { loadoutProvider = fn; },
  };
  const bosses = {
    getBoss: (entId) => scriptedBosses[entId] || null,
    damageBoss: (entId, attackerId, dmg) => {
      bossDamages.push({ entId, attackerId, dmg });
      return 100;
    },
  };
  const mocks = new Map([
    [new URL("../core/config.js", entryUrl).href, cfg],
    [new URL("../core/engine.js", entryUrl).href, core],
    [new URL("../modules/director.js", entryUrl).href, director],
    [new URL("../addons/weapons.js", entryUrl).href, weapons],
    [new URL("../addons/bosses.js", entryUrl).href, bosses],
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
  const triggerReload = () => {
    for (const callback of reloadHandlers) callback();
  };
  return {
    source,
    players,
    goals,
    kicks,
    kickOptions,
    uses,
    lookAts,
    chats,
    unstucks,
    bossDamages,
    sparks,
    difficultySets,
    personalitySets,
    chatModeSets,
    prints,
    errors,
    commands,
    handlers,
    reloadHandlers,
    state,
    cvars,
    stateOverrides,
    get loadoutProvider() { return loadoutProvider; },
    get findByClassCalls() { return findByClassCalls; },
    setCountdownHold(value) { hold = Boolean(value); },
    setDefendState(next) { curDefend = { ...next }; },
    setBossState(next) { curBoss = { ...next }; },
    setLasers(next) { curLasers = next; },
    setGameState(next) { curGameState = next; },
    setGameTime(t) { currentGameTime = t; },
    get quota() { return quota; },
    emit,
    triggerReload,
  };
}

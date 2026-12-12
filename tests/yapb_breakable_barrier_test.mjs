import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const FL_ONGROUND = 1 << 9;
const entryUrl = new URL("../native/scripts/addons/bots.js", import.meta.url);

async function createBarrierFixture({
  players = [],
  botIds = [],
  stateById = {},
  bspEntities = [],
  objectives = [{ targetname: "esc_end", isEscape: true, position: { x: 4000, y: 0, z: 1800 } }],
  liveEntities = [],
  nodes = [],
  findNearestNodeFn = null,
  isNodeReachableFn = () => true,
  getPathNodeFn = () => -1,
  isHullVacantFn = () => true,
  traceLineFn = () => ({ fraction: 1, startSolid: false, allSolid: false, hitEnt: 0 }),
  traceHullFn = null,
} = {}) {
  const handlers = new Map();
  const goals = [];
  const nodeGoals = [];
  const combatOverrides = [];
  const zombieIds = new Set(players.filter((p) => p.team === 1).map((p) => p.id));
  let gameTime = 100;

  const reze = {
    bots: {
      available: () => true,
      version: () => "4.8.1432",
      quota: () => botIds.length,
      setQuota() {},
      list: () => [...botIds],
      count: () => botIds.length,
      isBot: (id) => botIds.includes(id),
      hasGraph: () => true,
      nodeCount: () => nodes.length,
      getNodeOrigin: (idx) => (idx >= 0 && idx < nodes.length ? { ...nodes[idx] } : null),
      findNearestNode: (org, maxD = 256) => {
        if (findNearestNodeFn) return findNearestNodeFn(org, maxD);
        let best = -1;
        let bestD = maxD;
        for (let i = 0; i < nodes.length; i += 1) {
          const n = nodes[i];
          const d = Math.hypot(org.x - n.x, org.y - n.y, org.z - n.z);
          if (d <= bestD) {
            bestD = d;
            best = i;
          }
        }
        return best;
      },
      isNodeReachable: isNodeReachableFn,
      getPathNode: getPathNodeFn,
      setGoal: (id, origin) => goals.push({ id, origin: { ...origin } }),
      setGoalNode: (id, node) => nodeGoals.push({ id, node }),
      setCombatOverride: (id, spec) =>
        combatOverrides.push({ id, spec: spec ? { ...spec } : null }),
      setLookAt() {},
      setDifficulty() {},
      setPersonality() {},
      setChatMode() {},
      getChatMode: () => "manual",
      getState: (id) => stateById[id] || null,
    },
    players: {
      all: () => players,
      byId: (id) => players.find((p) => p.id === id) || null,
    },
    bsp: {
      getObjectives: () => objectives,
      getCausalGraph: () => ({ buttons: [], doors: [], teleports: [], vehicles: [] }),
      getEntities: () => bspEntities,
    },
    entities: {
      findByClass: (cls) => liveEntities.filter((e) => e.classname === cls),
      byId: (id) => liveEntities.find((e) => e.id === id) || null,
      isHullVacant: isHullVacantFn,
      traceLine: traceLineFn,
      ...(traceHullFn ? { traceHull: traceHullFn } : {}),
      useEntity: () => true,
    },
    server: {
      realTime: 100,
      get gameTime() { return gameTime; },
      maxPlayers: 32,
      print() {},
      error() {},
      getCvarFloat: () => 0,
      getCvarString: () => "rusher",
      setCvarFloat() {},
      setCvarString() {},
    },
    registerCommand() {},
    state: { get() {}, set() {}, del() {} },
    on: (name, cb) => {
      if (!handlers.has(`reze:${name}`)) handlers.set(`reze:${name}`, []);
      handlers.get(`reze:${name}`).push(cb);
    },
  };

  const cfg = {
    get: (path, fallback) => fallback,
    getDomain: () => ({ backend: "yapb", target_total: 15 }),
  };

  const core = {
    State: { ACTIVE: "active" },
    getState: () => "active",
    isCountdownHold: () => false,
    isZombie: (id) => zombieIds.has(id),
    on: (name, cb) => {
      if (!handlers.has(`core:${name}`)) handlers.set(`core:${name}`, []);
      handlers.get(`core:${name}`).push(cb);
    },
  };

  const director = {
    getStageFlow: () => null,
    getDefendState: () => ({ active: false, remaining: 0 }),
    getBossState: () => ({ active: false, ent: 0 }),
  };

  const mocks = new Map([
    [new URL("../core/config.js", entryUrl).href, cfg],
    [new URL("../core/engine.js", entryUrl).href, core],
    [new URL("../modules/director.js", entryUrl).href, director],
    [new URL("../addons/weapons.js", entryUrl).href, { setBotLoadoutProvider() {} }],
    [
      new URL("../addons/bosses.js", entryUrl).href,
      { damageBoss: () => false, getBoss: () => null, getActiveBosses: () => [] },
    ],
  ]);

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
    if (modules.has(url.href)) return modules.get(url.href);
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

  const botsMod = new vm.SourceTextModule(fs.readFileSync(entryUrl, "utf8"), {
    context,
    identifier: entryUrl.href,
  });
  await botsMod.link(load);
  await botsMod.evaluate();
  botsMod.namespace.initBots();

  return {
    goals,
    nodeGoals,
    combatOverrides,
    getDiagnostic: () => botsMod.namespace.getStatus(),
    setGameTime: (t) => { gameTime = t; },
    emitCore: (name, payload) => {
      for (const cb of handlers.get(`core:${name}`) || []) cb(payload);
    },
    emitReze: (name, payload) => {
      for (const cb of handlers.get(`reze:${name}`) || []) cb(payload);
    },
  };
}

function makeBreakableEvent(entity, attackerId) {
  let cancelled = false;
  return {
    entity,
    attacker: attackerId ? { id: attackerId } : null,
    get cancelled() { return cancelled; },
    cancel() { cancelled = true; },
  };
}

{
  // 1. Overhead stairwell planks (ze_parkour_fabi *1 style): actively targeted in BREAK mode,
  // damage never cancelled, and breaking them never triggers bridge_detour.
  const plank1 = {
    id: 51,
    valid: true,
    classname: "func_breakable",
    bspIndex: 1,
    model: "*1",
    health: 50,
    solid: 4,
    spawnflags: 0,
    hasBrushBounds: true,
    origin: { x: 0, y: 0, z: 0 },
    mins: { x: -132, y: -2583, z: -396 },
    maxs: { x: 40, y: -2411, z: -392 },
  };
  const nodes = [
    { x: -10, y: -2520, z: -450 }, // 0: on stairs underneath plank *1
    { x: -10, y: -2440, z: -360 }, // 1: above plank *1 at stairwell exit
    { x: 300, y: -2100, z: -360 }, // 2: onward route
  ];
  const bot = {
    id: 1,
    connected: true,
    alive: true,
    bot: true,
    hltv: false,
    team: 2,
    origin: { x: -10, y: -2510, z: -450 },
    viewOfs: { x: 0, y: 0, z: 28 },
    activeWeaponId: 22,
    flags: FL_ONGROUND,
  };
  const state = { alive: true, origin: bot.origin, enemy: 0, pathLength: 2, stuckTime: 0.2, task: 2 };
  const f = await createBarrierFixture({
    botIds: [1],
    players: [bot],
    stateById: { 1: state },
    bspEntities: [plank1],
    liveEntities: [plank1],
    nodes,
    objectives: [{ targetname: "esc_end", isEscape: true, position: nodes[2] }],
    getPathNodeFn: (id, off) => (id === 1 && off < 2 ? off : -1),
    traceLineFn: (start, end) => ({
      fraction: 0.4,
      startSolid: false,
      allSolid: false,
      hitEnt: 51,
      endPos: { x: (start.x + end.x) * 0.5, y: -2490, z: -396 },
    }),
  });

  f.emitCore("tick_10hz");
  const ov = f.combatOverrides.filter((o) => o.id === 1).at(-1)?.spec;
  assert.ok(ov && ov.fire === true && ov.aimPos.z <= -390, "targets overhead stairwell plank in BREAK mode");

  const dmgEv = makeBreakableEvent(plank1, 1);
  f.emitReze("entity_breakable_damage", dmgEv);
  assert.equal(dmgEv.cancelled, false, "human bot damage on overhead passage plank is NOT cancelled");

  plank1.health = 0;
  f.emitReze("entity_breakable_killed", { entity: plank1, attacker: { id: 1 } });
  assert.equal(f.combatOverrides.filter((o) => o.id === 1).at(-1)?.spec, null, "releases BREAK once plank breaks");

  f.setGameTime(102);
  f.nodeGoals.length = 0;
  f.emitCore("tick_1hz");
  assert.equal(f.nodeGoals.length, 0, "broken overhead plank never triggers bridge_detour");
}

{
  // 2. Walkable breakable bridge (*50 style) remains protected from gunfire & triggers bridge_detour;
  // overhead plank with a teammate standing on top is also protected.
  const walkableBridge = {
    id: 77,
    valid: true,
    classname: "func_breakable",
    bspIndex: 50,
    model: "*50",
    health: 800,
    solid: 4,
    spawnflags: 0,
    hasBrushBounds: true,
    origin: { x: 0, y: 0, z: 0 },
    mins: { x: 2240, y: -336, z: -592 },
    maxs: { x: 2720, y: -304, z: -584 },
  };
  const overheadPlank = {
    id: 78,
    valid: true,
    classname: "func_breakable",
    bspIndex: 51,
    model: "*51",
    health: 50,
    solid: 4,
    spawnflags: 0,
    hasBrushBounds: true,
    origin: { x: 0, y: 0, z: 0 },
    mins: { x: 100, y: 100, z: -400 },
    maxs: { x: 260, y: 260, z: -396 },
  };
  const nodes = [
    { x: 2300, y: -320, z: -548 }, // on top of walkable bridge
    { x: 2624, y: -320, z: -548 }, // across walkable bridge
    { x: 3159, y: 466, z: -540 },  // safe detour
    { x: 4000, y: 466, z: -540 },  // escape
  ];
  const botUnderTeammate = {
    id: 1,
    connected: true,
    alive: true,
    bot: true,
    hltv: false,
    team: 2,
    origin: { x: 180, y: 180, z: -470 },
    flags: FL_ONGROUND,
  };
  const teammateOnPlank = {
    id: 3,
    connected: true,
    alive: true,
    bot: false,
    hltv: false,
    team: 2,
    origin: { x: 180, y: 180, z: -360 },
    flags: FL_ONGROUND,
  };
  const pitBot = {
    id: 2,
    connected: true,
    alive: true,
    bot: true,
    hltv: false,
    team: 2,
    origin: { x: 2480, y: -320, z: -988 }, // 396u below bridge *50 -> outside overhead 210u reach
    flags: FL_ONGROUND,
  };
  const f = await createBarrierFixture({
    botIds: [1, 2],
    players: [botUnderTeammate, pitBot, teammateOnPlank],
    stateById: {
      1: { alive: true, origin: botUnderTeammate.origin, enemy: 0, pathLength: 2, stuckTime: 1.0, task: 2 },
      2: { alive: true, origin: pitBot.origin, enemy: 0, pathLength: 2, stuckTime: 1.0, task: 2 },
    },
    bspEntities: [walkableBridge, overheadPlank],
    liveEntities: [walkableBridge, overheadPlank],
    nodes,
    objectives: [{ targetname: "esc_end", isEscape: true, position: nodes[3] }],
    traceLineFn: (_s, _e, ignoreEnt) => ({
      fraction: 0.5,
      startSolid: false,
      allSolid: false,
      hitEnt: ignoreEnt === 1 ? 78 : 77,
    }),
  });

  f.emitCore("tick_10hz");
  assert.equal(
    f.combatOverrides.length,
    0,
    "never targets walkable bridge from far below OR overhead plank with teammate standing on top"
  );

  const dmgPit = makeBreakableEvent(walkableBridge, 2);
  f.emitReze("entity_breakable_damage", dmgPit);
  assert.equal(dmgPit.cancelled, true, "walkable bridge damage from deep pit bot remains cancelled");

  const dmgTeammateTop = makeBreakableEvent(overheadPlank, 1);
  f.emitReze("entity_breakable_damage", dmgTeammateTop);
  assert.equal(dmgTeammateTop.cancelled, true, "overhead plank protected while human teammate stands on top");
}

{
  // 3. False-positive CLIMB suppression vs genuine pit ladder CLIMB
  const distantLadder = {
    classname: "func_ladder",
    bspIndex: 52,
    model: "*52",
    hasBrushBounds: true,
    mins: { x: 870, y: -1230, z: -480 },
    maxs: { x: 890, y: -1220, z: -236 },
  };
  const nodes = [
    { x: 150, y: -2500, z: -520 }, // 0: start stairwell (botNode)
    { x: 878, y: -1220, z: -200 }, // 1: distant ladder topExit (already reachable from 0)
    { x: 318, y: -884, z: 1802 },  // 2: escape node (unreachable only due to breakable barrier ahead)
    { x: 200, y: -2500, z: -560 }, // 3: isolated pit node whose ladder top reaches escape 2
  ];
  const runner = {
    id: 1,
    connected: true,
    alive: true,
    bot: true,
    hltv: false,
    team: 2,
    origin: { x: 150, y: -2500, z: -520 },
    flags: FL_ONGROUND,
  };
  const pitVictim = {
    id: 2,
    connected: true,
    alive: true,
    bot: true,
    hltv: false,
    team: 2,
    origin: { x: -2000, y: 2000, z: -520 },
    flags: FL_ONGROUND,
  };
  const ladderPit = {
    classname: "func_ladder",
    bspIndex: 99,
    model: "*99",
    hasBrushBounds: true,
    mins: { x: -1920, y: 1990, z: -560 },
    maxs: { x: -1900, y: 2010, z: -300 },
  };
  const nodesWithPit = [
    nodes[0],
    nodes[1],
    nodes[2],
    { x: -2000, y: 2000, z: -520 }, // 3: isolated pit node whose ladder top reaches escape 2
    { x: -1910, y: 2040, z: -264 }, // 4: top of ladder 99
  ];
  const f = await createBarrierFixture({
    botIds: [1, 2],
    players: [runner, pitVictim],
    stateById: {
      1: { alive: true, origin: runner.origin, enemy: 0, pathLength: 235, stuckTime: 0, task: 2 },
      2: { alive: true, origin: pitVictim.origin, enemy: 0, pathLength: 0, stuckTime: 0, task: 2 },
    },
    bspEntities: [distantLadder, ladderPit],
    nodes: nodesWithPit,
    objectives: [{ targetname: "goldb", isEscape: true, position: nodesWithPit[2] }],
    findNearestNodeFn: (org) => {
      if (org.x < -1500 && org.z < -400) return 3;
      if (org.x < -1500 && org.z >= -290) return 4;
      if (org.z < -400) return 0;
      if (org.z >= -290 && org.z < 0) return 1;
      if (org.z >= 1000) return 2;
      return -1;
    },
    isNodeReachableFn: (src, dst) => {
      if (src === 0 && dst === 1) return true;  // bot already reaches distant ladder normally
      if (src === 1 && dst === 2) return false; // distant ladder wouldn't even fix escape
      if (src === 3 && dst === 4) return false; // isolated pit cannot reach ladder 99 top via graph
      if (src === 4 && dst === 2) return true;  // ladder 99 top DOES reach escape
      return src === dst;
    },
  });

  f.emitCore("tick_1hz");
  assert.equal(
    f.combatOverrides.some((o) => o.id === 1),
    false,
    "suppresses false-positive CLIMB hijack onto distant reachable ladder"
  );
  const pitOv = f.combatOverrides.filter((o) => o.id === 2).at(-1)?.spec;
  assert.ok(pitOv && pitOv.fire === false, "isolated pit bot still enters ladder CLIMB mode");
}

{
  // 4. Vertical barricade *11: breaks on path, backs off on 3.5s zero-damage stall, yields to close enemy
  const wall11 = {
    id: 61,
    valid: true,
    classname: "func_breakable",
    bspIndex: 11,
    model: "*11",
    health: 30,
    solid: 4,
    spawnflags: 0,
    hasBrushBounds: true,
    origin: { x: 0, y: 0, z: 0 },
    mins: { x: 208, y: -2208, z: -400 },
    maxs: { x: 456, y: -2198, z: -224 },
  };
  const nodes = [
    { x: 332, y: -2260, z: -364 },
    { x: 332, y: -2140, z: -364 },
  ];
  const bot = {
    id: 1,
    connected: true,
    alive: true,
    bot: true,
    hltv: false,
    team: 2,
    origin: { x: 332, y: -2270, z: -364 },
    viewOfs: { x: 0, y: 0, z: 28 },
    activeWeaponId: 22,
    flags: FL_ONGROUND,
  };
  const enemyZombie = {
    id: 2,
    connected: true,
    alive: true,
    bot: true,
    hltv: false,
    team: 1,
    origin: { x: 1000, y: -2270, z: -364 },
    flags: FL_ONGROUND,
  };
  const state = { alive: true, origin: bot.origin, enemy: 0, pathLength: 2, stuckTime: 0, task: 2 };
  const f = await createBarrierFixture({
    botIds: [1],
    players: [bot, enemyZombie],
    stateById: { 1: state },
    bspEntities: [wall11],
    liveEntities: [wall11],
    nodes,
    objectives: [{ targetname: "esc_end", isEscape: true, position: nodes[1] }],
    getPathNodeFn: (id, off) => (id === 1 && off < 2 ? off : -1),
    traceLineFn: () => ({
      fraction: 0.5,
      startSolid: false,
      allSolid: false,
      hitEnt: 61,
      endPos: { x: 332, y: -2203, z: -312 },
    }),
  });

  // Engages vertical barricade
  f.emitCore("tick_10hz");
  assert.equal(f.combatOverrides.at(-1)?.spec?.fire, true, "targets vertical barricade blocking path");

  // Yield immediately when zombie enemy closes within 240u
  enemyZombie.origin = { x: 450, y: -2270, z: -364 };
  state.enemy = 2;
  f.setGameTime(100.5);
  f.emitCore("tick_10hz");
  assert.equal(f.combatOverrides.at(-1)?.spec, null, "yields BREAK mode to close enemy threat");

  // Resume targeting once zombie is far again, then verify 3.5s zero-damage cooldown backoff
  state.enemy = 0;
  enemyZombie.origin = { x: 2000, y: -2270, z: -364 };
  f.setGameTime(101.0);
  f.emitCore("tick_10hz");
  assert.equal(f.combatOverrides.at(-1)?.spec?.fire, true, "re-engages vertical barricade when threat clears");

  f.setGameTime(104.6);
  f.emitCore("tick_10hz");
  assert.equal(f.combatOverrides.at(-1)?.spec, null, "backs off and cooldowns after 3.5s without damage progress");
}

console.log("PASS: YaPB blocking breakable barrier");

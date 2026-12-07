import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const FL_ONGROUND = 1 << 9;
const entryUrl = new URL("../native/scripts/addons/bots.js", import.meta.url);

async function createCombatFixture({
  players = [],
  botIds = [],
  stateById = {},
  bspEntities = [],
  objectives = [{ targetname: "esc_end", isEscape: true, position: { x: 2000, y: 0, z: 0 } }],
  causalGraph = { buttons: [], doors: [], teleports: [], vehicles: [] },
  liveEntities = [],
  nodeNearestFn = () => 42,
  nodeReachableFn = null,
  bossState = { active: false, ent: 0, name: "", hp: 0, maxHp: 0 },
  scriptedBosses = {},
  withCombatOverride = false,
  traceFn = () => ({ fraction: 0.5, startSolid: false, allSolid: false, hitEnt: 0 }),
  tacticsOverrides = {},
  hazardsOverrides = {},
} = {}) {
  const handlers = new Map();
  const goals = [];
  const nodeGoals = [];
  const unstucks = [];
  const uses = [];
  const lookAts = [];
  const combatOverrides = [];
  const bossDamages = [];
  const cvars = new Map([["yb_ignore_enemies", 0]]);
  let gameTime = 100;
  let curBoss = { ...bossState };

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
      nodeCount: () => 569,
      findNearestNode: nodeNearestFn,
      ...(nodeReachableFn ? { isNodeReachable: nodeReachableFn } : {}),
      setGoal: (id, origin) => goals.push({ id, origin: { ...origin } }),
      setGoalNode: (id, node) => nodeGoals.push({ id, node }),
      setLookAt: (id, origin) => lookAts.push({ id, origin: origin ? { ...origin } : null }),
      ...(withCombatOverride
        ? {
            setCombatOverride: (id, spec) =>
              combatOverrides.push({ id, spec: spec ? { ...spec } : null }),
          }
        : {}),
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
      getCausalGraph: () => causalGraph,
      getEntities: () => bspEntities,
    },
    entities: {
      findByClass: (cls) => liveEntities.filter((e) => e.classname === cls),
      byId: (id) => liveEntities.find((e) => e.id === id) || null,
      traceLine: traceFn,
      useEntity: (entityId, activatorId) => {
        uses.push({ entityId, activatorId });
        return true;
      },
    },
    fx: {
      sparks() {},
    },
    server: {
      realTime: 100,
      get gameTime() { return gameTime; },
      maxPlayers: 32,
      print() {},
      error() {},
      getCvarFloat: (k) => (cvars.has(k) ? cvars.get(k) : 0),
      getCvarString: () => "rusher",
      setCvarFloat: (k, v) => cvars.set(k, v),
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
    get: (path, fallback) => {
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
    getDomain: () => ({ backend: "yapb", target_total: 15 }),
  };

  const core = {
    State: { WAITING: "waiting", ACTIVE: "active" },
    getState: () => "active",
    isZombie: (id) => {
      const p = players.find((pl) => pl.id === id);
      return p ? p.team === 1 : false;
    },
    isCountdownHold: () => false,
    on: (name, cb) => {
      if (!handlers.has(name)) handlers.set(name, []);
      handlers.get(name).push(cb);
    },
  };

  const director = {
    getStage: () => 1,
    getStageFlow: () => null,
    getDefendState: () => ({ active: false, remaining: 0 }),
    getBossState: () => curBoss,
    unstuckPlayer: (id) => {
      unstucks.push(id);
      return true;
    },
  };

  const mocks = new Map([
    [new URL("../core/config.js", entryUrl).href, cfg],
    [new URL("../core/engine.js", entryUrl).href, core],
    [new URL("../modules/director.js", entryUrl).href, director],
    [new URL("../addons/weapons.js", entryUrl).href, { setBotLoadoutProvider() {} }],
    [
      new URL("../addons/bosses.js", entryUrl).href,
      {
        getActiveBosses: () => Object.values(scriptedBosses),
        getBoss: (entId) => scriptedBosses[entId] || null,
        damageBoss: (entId, attackerId, dmg) => bossDamages.push({ entId, attackerId, dmg }),
      },
    ],
  ]);

  const context = vm.createContext({ console });
  const modules = new Map();
  const synthetic = (url, exports) => {
    if (modules.has(url)) return modules.get(url);
    const module = new vm.SyntheticModule(Object.keys(exports), function () {
      for (const [k, v] of Object.entries(exports)) this.setExport(k, v);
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

  return {
    goals,
    nodeGoals,
    unstucks,
    uses,
    lookAts,
    combatOverrides,
    bossDamages,
    cvars,
    setGameTime: (t) => { gameTime = t; },
    setBossState: (next) => { curBoss = { ...next }; },
    clearScriptedBosses: () => {
      for (const k of Object.keys(scriptedBosses)) delete scriptedBosses[k];
    },
    emit: (name, payload) => {
      for (const cb of handlers.get(name) || []) cb(payload);
    },
    emitReze: (name, payload) => {
      for (const cb of handlers.get(`reze:${name}`) || []) cb(payload);
    },
  };
}

function makeBreakableEvent(entityId, model, attackerId) {
  let cancelled = false;
  return {
    entity: { id: entityId, valid: true, model },
    attacker: attackerId ? { id: attackerId } : null,
    get cancelled() { return cancelled; },
    cancel() { cancelled = true; },
  };
}

{
  // 1. Walkable breakable bridge protection
  const f = await createCombatFixture({
    botIds: [1, 2],
    players: [
      { id: 1, connected: true, alive: true, bot: true, hltv: false, team: 2, origin: { x: 0, y: 0, z: 0 } },
      { id: 2, connected: true, alive: true, bot: true, hltv: false, team: 1, origin: { x: 0, y: 0, z: 0 } },
      { id: 3, connected: true, alive: true, bot: false, hltv: false, team: 2, origin: { x: 0, y: 0, z: 0 } },
    ],
    stateById: {
      1: { alive: true, origin: { x: 0, y: 0, z: 0 }, goal: 10, enemy: 0, task: 2 },
      2: { alive: true, origin: { x: 0, y: 0, z: 0 }, goal: 10, enemy: 0, task: 2 },
    },
    bspEntities: [
      {
        classname: "func_breakable",
        health: 800,
        spawnflags: 0,
        model: "*50",
        hasBrushBounds: true,
        mins: { x: 2240, y: -336, z: -592 },
        maxs: { x: 2720, y: -304, z: -584 },
      },
      {
        classname: "func_breakable",
        health: 100,
        spawnflags: 0,
        model: "*49",
        hasBrushBounds: true,
        mins: { x: 1280, y: 1184, z: -576 },
        maxs: { x: 1456, y: 1200, z: -368 },
      },
    ],
  });

  const plankHitByBot = makeBreakableEvent(150, "*50", 1);
  f.emitReze("entity_breakable_damage", plankHitByBot);
  assert.equal(plankHitByBot.cancelled, true, "human bot cannot break walkable horizontal plank");

  const wallHitByBot = makeBreakableEvent(149, "*49", 1);
  f.emitReze("entity_breakable_damage", wallHitByBot);
  assert.equal(wallHitByBot.cancelled, false, "human bot can still break vertical barricade walls");

  const plankHitByHuman = makeBreakableEvent(150, "*50", 3);
  f.emitReze("entity_breakable_damage", plankHitByHuman);
  assert.equal(plankHitByHuman.cancelled, false, "real human player can break planks");

  const plankHitByZombieBot = makeBreakableEvent(150, "*50", 2);
  f.emitReze("entity_breakable_damage", plankHitByZombieBot);
  assert.equal(plankHitByZombieBot.cancelled, false, "zombie bot can still break planks");

  f.setBossState({ active: true, ent: 150, name: "plank_boss", hp: 800, maxHp: 800 });
  const plankBossHit = makeBreakableEvent(150, "*50", 1);
  f.emitReze("entity_breakable_damage", plankBossHit);
  assert.equal(plankBossHit.cancelled, false, "active boss entity is never cancelled");
}

{
  // 2. Active enemy protects human goal-reassert and close pit zombie combat
  const stateById = {
    1: { alive: true, origin: { x: 0, y: 0, z: 0 }, node: 10, goal: 99, enemy: 0, pathLength: 0, task: 0, stuckTime: 0 },
    2: { alive: true, origin: { x: 120, y: 0, z: 0 }, node: 11, goal: 12, enemy: 1, enemyReachable: false, pathLength: 0, task: 2, stuckTime: 3.0 },
  };
  const f = await createCombatFixture({
    botIds: [1, 2],
    players: [
      { id: 1, connected: true, alive: true, bot: true, hltv: false, team: 2, origin: { x: 0, y: 0, z: 0 }, flags: FL_ONGROUND },
      { id: 2, connected: true, alive: true, bot: true, hltv: false, team: 1, origin: { x: 120, y: 0, z: 0 }, flags: FL_ONGROUND },
    ],
    stateById,
    tacticsOverrides: { goal_reassert_sec: 1.0 },
  });

  f.emit("tick_1hz");
  assert.equal(f.goals.length, 1, "human without enemy receives initial goal; close pit zombie with enemy yields");
  assert.equal(f.goals[0].id, 1);

  f.goals.length = 0;
  f.nodeGoals.length = 0;
  stateById[1].enemy = 2;
  stateById[1].stuckTime = 4.0;
  f.setGameTime(105);
  f.emit("tick_1hz");
  assert.equal(f.goals.length, 0, "issueGoal does not interrupt human with active enemy");
  assert.equal(f.nodeGoals.length, 0, "stuck recovery does not override zombie fighting close enemy");
  assert.equal(f.unstucks.length, 0, "stuck recovery skips bots with active enemy");
}

{
  // 3. Narrow-ledge drop guard suppresses jump impulse during stuck recovery
  const stateById = {
    1: { alive: true, origin: { x: 2480, y: -320, z: -550 }, node: 10, goal: 10, enemy: 0, pathLength: 10, task: 2, stuckTime: 3.0 },
  };
  const human = {
    id: 1,
    connected: true,
    alive: true,
    bot: true,
    hltv: false,
    team: 2,
    origin: { x: 2480, y: -320, z: -550 },
    flags: FL_ONGROUND,
    velocity: { x: 100, y: 0, z: 0 },
  };
  const f = await createCombatFixture({
    botIds: [1],
    players: [human],
    stateById,
    traceFn: (start) => {
      const sideDrop = Math.abs(start.y - -320) > 10;
      return { fraction: sideDrop ? 1.0 : 0.2, startSolid: false, allSolid: false, hitEnt: 0 };
    },
  });

  f.emit("tick_1hz");
  assert.equal(human.velocity.z, 0, "stuck recovery skips jump impulse near narrow ledge drop-off");
}

{
  // 4. Unnamed buttons, toggle doors, and escape helicopter progression (ze_jurassicpark4 layout)
  const human = {
    id: 1,
    connected: true,
    alive: true,
    bot: true,
    hltv: false,
    team: 2,
    origin: { x: 3000, y: -3300, z: 72 },
    viewOfs: { x: 0, y: 0, z: 28 },
    flags: FL_ONGROUND,
  };
  const liveBtn = {
    id: 201,
    valid: true,
    classname: "func_button",
    targetname: "",
    target: "rescate_jp",
    model: "*57",
    origin: { x: 0, y: 0, z: 0 },
  };
  const f = await createCombatFixture({
    botIds: [1],
    players: [human],
    stateById: {
      1: { alive: true, origin: human.origin, goal: -1, node: 10, enemy: 0, pathLength: 5, task: 2 },
    },
    objectives: [
      { bspIndex: 141, classname: "func_button", targetname: "", position: { x: 3256, y: 3688, z: -216 }, isEscape: false, order: 1 },
      { bspIndex: 190, classname: "func_button", targetname: "", position: { x: -3176, y: -2976, z: -860 }, isEscape: false, order: 2 },
    ],
    bspEntities: [
      { classname: "func_door", bspIndex: 143, targetname: "puerta_ff", spawnflags: 32 },
      { classname: "func_button", bspIndex: 190, targetname: "", model: "*57", target: "rescate_jp", centroid: { x: -3176, y: -2976, z: -860 } },
    ],
    causalGraph: {
      doors: [{ bspIndex: 143, targetname: "puerta_ff", startOpen: false }],
      breakables: [],
      teleports: [],
      vehicles: [
        { bspIndex: 131, classname: "func_tracktrain", targetname: "rampa_0001", model: "*39", boardingOrigin: { x: 3136, y: 3648, z: -196 }, isEscapeVehicle: true, activators: [] },
        { bspIndex: 7, classname: "func_tracktrain", targetname: "rescate_jp", model: "*7", boardingOrigin: { x: 1540, y: -3072, z: -360 }, isEscapeVehicle: true, activators: [{ activatorTargetname: "", activatorBspIndex: 190 }] },
      ],
      buttons: [
        { bspIndex: 142, classname: "func_button", targetname: "", target: "puerta_ff", model: "*46", position: { x: -124, y: -732, z: -460 }, method: "use", targetBspIndices: [143] },
        { bspIndex: 167, classname: "func_button", targetname: "", target: "puerta_ff", model: "*52", position: { x: -1024, y: -1148, z: -460 }, method: "use", targetBspIndices: [143] },
        { bspIndex: 141, classname: "func_button", targetname: "", target: "rampa_0001", model: "*45", position: { x: 3256, y: 3688, z: -216 }, method: "use", targetBspIndices: [131] },
        { bspIndex: 190, classname: "func_button", targetname: "", target: "rescate_jp", model: "*57", position: { x: -3176, y: -2976, z: -860 }, method: "use", targetBspIndices: [7] },
      ],
    },
    liveEntities: [liveBtn],
    traceFn: () => ({ fraction: 0.9, hitEnt: 201, startSolid: false, allSolid: false }),
  });

  f.emit("round_start");
  assert.equal(f.goals.length, 1);
  assert.deepEqual(f.goals[0].origin, { x: -3176, y: -2976, z: -860 }, "skips toggle door and optional tram to target escape helicopter summon button");

  human.origin = { x: -3150, y: -2960, z: -860 };
  f.emit("tick_10hz");
  assert.deepEqual(f.uses, [{ entityId: 201, activatorId: 1 }], "unnamed summon button *57 is pressed by model lookup");

  f.emitReze("entity_use", { cancelled: false, entity: liveBtn });
  f.goals.length = 0;
  f.setGameTime(105);
  f.emit("tick_10hz");
  assert.equal(f.uses.length, 1, "summon button is not re-pressed after entity_use activation");

  f.emit("tick_1hz");
  if (f.goals.length > 0) {
    assert.deepEqual(f.goals[0].origin, { x: -3176, y: -2976, z: -860 }, "bot holds at landing pad while summoned heli approaches, never backtracking to rampa_0001");
  }
}

{
  // 5. Duplicate unnamed buttons targeting the same non-toggle door satisfy each other
  const f = await createCombatFixture({
    botIds: [1],
    players: [{ id: 1, connected: true, alive: true, bot: true, hltv: false, team: 2, origin: { x: 0, y: 0, z: 0 } }],
    stateById: { 1: { alive: true, origin: { x: 0, y: 0, z: 0 }, goal: -1, node: 1, enemy: 0, pathLength: 5, task: 2 } },
    objectives: [
      { bspIndex: 90, classname: "trigger_once", targetname: "escape_exit", position: { x: 2500, y: 0, z: 0 }, isEscape: true, order: 2 },
    ],
    bspEntities: [
      { classname: "func_door", bspIndex: 50, targetname: "gate_main", spawnflags: 0 },
      { classname: "func_button", bspIndex: 10, targetname: "", model: "*10", target: "gate_main", centroid: { x: 400, y: 0, z: 0 } },
      { classname: "func_button", bspIndex: 11, targetname: "", model: "*11", target: "gate_main", centroid: { x: 450, y: 0, z: 0 } },
    ],
    causalGraph: {
      doors: [{ bspIndex: 50, targetname: "gate_main", startOpen: false }],
      breakables: [],
      teleports: [],
      vehicles: [],
      buttons: [
        { bspIndex: 10, classname: "func_button", targetname: "", model: "*10", position: { x: 400, y: 0, z: 0 }, method: "use", targetBspIndices: [50] },
        { bspIndex: 11, classname: "func_button", targetname: "", model: "*11", position: { x: 450, y: 0, z: 0 }, method: "use", targetBspIndices: [50] },
      ],
    },
  });

  f.emit("round_start");
  assert.equal(f.goals[0].origin.x, 400, "targets first gate button initially");

  f.emitReze("entity_use", {
    cancelled: false,
    entity: { id: 77, valid: true, classname: "func_button", targetname: "", model: "*10", origin: { x: 400, y: 0, z: 0 } },
  });
  f.goals.length = 0;
  f.setGameTime(105);
  f.emit("tick_1hz");
  assert.equal(f.goals[0].origin.x, 2500, "pressing unnamed gate button *10 marks target door open and advances to escape");
}

{
  // 6. Zombie pit-drop avoidance (ignores lone pit straggler even if enemy=pitHuman; chases when last survivor)
  const players = [
    { id: 1, connected: true, alive: true, bot: true, hltv: false, team: 2, origin: { x: 2450, y: -320, z: -1020 } },
    { id: 2, connected: true, alive: true, bot: true, hltv: false, team: 2, origin: { x: 3000, y: -320, z: -588 } },
    { id: 3, connected: true, alive: true, bot: true, hltv: false, team: 2, origin: { x: 3200, y: -320, z: -588 } },
    { id: 4, connected: true, alive: true, bot: true, hltv: false, team: 2, origin: { x: 3400, y: -320, z: -588 } },
    { id: 5, connected: true, alive: true, bot: true, hltv: false, team: 1, origin: { x: 2400, y: -320, z: -588 } },
    { id: 6, connected: true, alive: true, bot: true, hltv: false, team: 1, origin: { x: 2420, y: -300, z: -588 } },
    { id: 7, connected: true, alive: true, bot: true, hltv: false, team: 1, origin: { x: 2430, y: -340, z: -588 } },
  ];
  const stateById = {
    5: { alive: true, origin: players[4].origin, enemy: 1, enemyReachable: true, pathLength: 5, task: 2 },
    6: { alive: true, origin: players[5].origin, enemy: 0, enemyReachable: false, pathLength: 5, task: 2 },
    7: { alive: true, origin: players[6].origin, enemy: 0, enemyReachable: false, pathLength: 5, task: 2 },
  };
  const f = await createCombatFixture({
    botIds: [1, 2, 3, 4, 5, 6, 7],
    players,
    stateById,
    objectives: [{ targetname: "esc_end", isEscape: true, position: { x: 5000, y: -320, z: -588 } }],
  });

  f.emit("tick_1hz");
  const zmGoals = f.goals.filter((g) => g.id >= 5);
  assert.equal(zmGoals.length, 3, "all three zombies receive main-pack goals instead of diving into pit");
  assert.ok(
    zmGoals.every((g) => g.origin.z > -700),
    "no zombie targets fallen pit human while upper humans remain"
  );

  // Only fallen pit human survives -> zombies now target him
  players[1].alive = false;
  players[2].alive = false;
  players[3].alive = false;
  stateById[5].enemy = 0;
  f.goals.length = 0;
  f.setGameTime(106);
  f.emit("tick_1hz");
  assert.ok(
    f.goals.some((g) => g.id >= 5 && g.origin.z === -1020),
    "zombies target fallen pit human once no upper humans remain"
  );
}

{
  // 7. Anti-dogpile: at most one zombie chases a lagging straggler when leading humans exist
  const players = [
    { id: 1, connected: true, alive: true, bot: true, hltv: false, team: 2, origin: { x: 400, y: 0, z: 0 } },
    { id: 2, connected: true, alive: true, bot: true, hltv: false, team: 2, origin: { x: 1800, y: 0, z: 0 } },
    { id: 3, connected: true, alive: true, bot: true, hltv: false, team: 2, origin: { x: 1900, y: 0, z: 0 } },
    { id: 4, connected: true, alive: true, bot: true, hltv: false, team: 1, origin: { x: 100, y: 0, z: 0 } },
    { id: 5, connected: true, alive: true, bot: true, hltv: false, team: 1, origin: { x: 110, y: 0, z: 0 } },
    { id: 6, connected: true, alive: true, bot: true, hltv: false, team: 1, origin: { x: 120, y: 0, z: 0 } },
  ];
  const f = await createCombatFixture({
    botIds: [1, 2, 3, 4, 5, 6],
    players,
    stateById: {
      4: { alive: true, origin: players[3].origin, enemy: 0, pathLength: 5, task: 2 },
      5: { alive: true, origin: players[4].origin, enemy: 0, pathLength: 5, task: 2 },
      6: { alive: true, origin: players[5].origin, enemy: 0, pathLength: 5, task: 2 },
    },
    objectives: [{ targetname: "esc_end", isEscape: true, position: { x: 2500, y: 0, z: 0 } }],
  });

  f.emit("tick_1hz");
  const stragglerChasers = f.goals.filter((g) => g.id >= 4 && g.origin.x === 400);
  const packChasers = f.goals.filter((g) => g.id >= 4 && g.origin.x >= 1800);
  assert.equal(stragglerChasers.length, 1, "at most one zombie peels off for lagging straggler");
  assert.equal(packChasers.length, 2, "remaining zombies push forward toward leading human pack");
}

{
  // 8. Pit ladder climb-out: trapped pit zombie routes approach -> topExit of nearby func_ladder
  const zm = { id: 2, connected: true, alive: true, bot: true, hltv: false, team: 1, origin: { x: 2600, y: -890, z: -1020 }, flags: FL_ONGROUND };
  const zmState = { alive: true, origin: zm.origin, enemy: 0, pathLength: 0, stuckTime: 0, task: 2 };
  const f = await createCombatFixture({
    botIds: [1, 2],
    players: [
      { id: 1, connected: true, alive: true, bot: true, hltv: false, team: 2, origin: { x: 3000, y: -320, z: -588 } },
      zm,
    ],
    stateById: {
      1: { alive: true, origin: { x: 3000, y: -320, z: -588 }, enemy: 0, pathLength: 5, task: 2 },
      2: zmState,
    },
    bspEntities: [
      {
        classname: "func_ladder",
        bspIndex: 14,
        hasBrushBounds: true,
        mins: { x: 3200, y: -892, z: -976 },
        maxs: { x: 3232, y: -888, z: -576 },
      },
    ],
    objectives: [{ targetname: "esc_end", isEscape: true, position: { x: 4000, y: -320, z: -588 } }],
  });

  f.emit("tick_1hz");
  const g1 = f.goals.find((g) => g.id === 2);
  assert.deepEqual(g1?.origin, { x: 3216, y: -854, z: -956 }, "pit zombie first approaches ladder front");

  f.goals.length = 0;
  zm.origin = { x: 3216, y: -860, z: -950 };
  zmState.origin = zm.origin;
  f.setGameTime(106);
  f.emit("tick_1hz");
  const g2 = f.goals.find((g) => g.id === 2);
  assert.deepEqual(g2?.origin, { x: 3216, y: -930, z: -540 }, "at ladder base, zombie targets ladder top exit");
}

{
  // 9. Button pressing passes ignoreMonsters=true and uses AABB surface distance + target fallback
  const traceCalls = [];
  const human = {
    id: 1,
    connected: true,
    alive: true,
    bot: true,
    hltv: false,
    team: 2,
    origin: { x: -3020, y: -2976, z: -850 },
    viewOfs: { x: 0, y: 0, z: 28 },
    flags: FL_ONGROUND,
  };
  const liveBtn = {
    id: 290,
    valid: true,
    classname: "func_button",
    targetname: "",
    target: "rescate_jp",
    model: "",
    origin: { x: 0, y: 0, z: 0 },
    mins: { x: -3220, y: -2992, z: -864 },
    maxs: { x: -3140, y: -2960, z: -856 },
  };
  const f = await createCombatFixture({
    botIds: [1],
    players: [human],
    stateById: {
      1: { alive: true, origin: human.origin, goal: 558, node: 558, enemy: 0, pathLength: 1, task: 2 },
    },
    causalGraph: {
      doors: [],
      breakables: [],
      teleports: [],
      vehicles: [
        { bspIndex: 7, classname: "func_tracktrain", targetname: "rescate_jp", model: "*7", boardingOrigin: { x: 1540, y: -3072, z: -360 }, isEscapeVehicle: true, activators: [] },
      ],
      buttons: [
        { bspIndex: 190, classname: "func_button", targetname: "", target: "rescate_jp", model: "*57", position: { x: -3180, y: -2976, z: -860 }, method: "use", targetBspIndices: [7] },
      ],
    },
    liveEntities: [liveBtn],
    traceFn: (start, end, ignoreEnt, ignoreMonsters) => {
      traceCalls.push({ ignoreEnt, ignoreMonsters });
      return { fraction: 0.9, hitEnt: 290, startSolid: false, allSolid: false };
    },
  });

  f.emit("round_start");
  f.emit("tick_10hz");
  assert.deepEqual(f.uses, [{ entityId: 290, activatorId: 1 }], "button reached via AABB surface distance + target/centroid fallback");
  assert.equal(traceCalls[0]?.ignoreMonsters, true, "pressActiveButton passes ignoreMonsters=true to traceLine");
}

{
  // 10. Arena boss focus uses native setCombatOverride, skips out-of-arena setGoal, allows close boss bbox hit, and suppresses caged zombies
  const bossEnt = { id: 90, valid: true, classname: "info_target", origin: { x: -2807, y: -2176, z: -824 } };
  const human = { id: 1, connected: true, alive: true, bot: true, hltv: false, team: 2, origin: { x: -2807, y: -2550, z: -824 }, viewOfs: { x: 0, y: 0, z: 28 } };
  const cagedZm = { id: 2, connected: true, alive: true, bot: true, hltv: false, team: 1, origin: { x: -703, y: -2777, z: -768 } };
  const f = await createCombatFixture({
    botIds: [1, 2],
    players: [human, cagedZm],
    stateById: {
      1: { alive: true, origin: human.origin, weapon: 22, clip: 30, enemy: 0, pathLength: 5, task: 2 },
      2: { alive: true, origin: cagedZm.origin, enemy: 0, pathLength: 0, task: 2 },
    },
    liveEntities: [bossEnt],
    scriptedBosses: {
      90: { entId: 90, state: "active", curHp: 6000, maxHp: 6000, origin: { x: -2807, y: -2176, z: -824 }, arenaRadius: 573, preset: { name: "Gargantua", maxs: { x: 40, y: 40, z: 128 } } },
    },
    withCombatOverride: true,
    // Simulate trace hitting the boss's own SOLID_BBOX at fraction 0.70 (must still count as clear LOS)
    traceFn: () => ({ fraction: 0.7, hitEnt: 90, startSolid: false, allSolid: false }),
  });

  f.emit("tick_1hz");
  f.emit("tick_10hz");
  assert.equal(f.goals.filter((g) => g.id === 1).length, 0, "does not dispatch out-of-arena nav goal while native combat override owns bot");
  const lastOv = f.combatOverrides.filter((o) => o.id === 1).at(-1);
  assert.ok(lastOv?.spec?.fire === true && lastOv.spec.aimPos?.x === -2807 && lastOv.spec.aimPos?.z === -760, "native combat override aims and fires at active arena boss");
  assert.ok(lastOv.spec.moveGoal && Math.hypot(lastOv.spec.moveGoal.x - -2807, lastOv.spec.moveGoal.y - -2176) <= 505, "combat override moveGoal stays clamped inside arena");
  assert.equal(f.bossDamages.length, 0, "skips synthetic burst damage when real CS combat override is active");
  assert.equal(f.cvars.get("yb_ignore_enemies"), 1, "suppresses caged-zombie targeting during arena boss fight");

  cagedZm.origin = { x: -2807, y: -2300, z: -824 };
  f.setGameTime(102);
  f.emit("tick_1hz");
  assert.equal(f.cvars.get("yb_ignore_enemies"), 0, "restores zombie targeting when a zombie threatens inside arena");

  f.clearScriptedBosses();
  f.setGameTime(103);
  f.emit("tick_1hz");
  assert.equal(f.cvars.get("yb_ignore_enemies"), 0, "restores enemy targeting when boss is cleared");
  assert.equal(f.combatOverrides.filter((o) => o.id === 1).at(-1)?.spec, null, "clears native combat override when boss ends");
  assert.equal(f.lookAts.filter((l) => l.id === 1).at(-1)?.origin, null, "clears boss look override when boss ends");
}

{
  // 11. Boss LOS check uses ignoreMonsters=true so teammates in front do not break boss focus
  const bossTraces = [];
  const bossEnt = { id: 90, valid: true, classname: "info_target", origin: { x: 400, y: 0, z: 0 } };
  const f = await createCombatFixture({
    botIds: [1],
    players: [
      { id: 1, connected: true, alive: true, bot: true, hltv: false, team: 2, origin: { x: 0, y: 0, z: 0 }, viewOfs: { x: 0, y: 0, z: 28 } },
    ],
    stateById: { 1: { alive: true, origin: { x: 0, y: 0, z: 0 }, weapon: 22, clip: 30, enemy: 0, pathLength: 5, task: 2 } },
    liveEntities: [bossEnt],
    scriptedBosses: {
      90: { entId: 90, state: "active", curHp: 2000, maxHp: 2000, origin: { x: 400, y: 0, z: 0 }, arenaRadius: 500, preset: { name: "Gargantua", maxs: { x: 40, y: 40, z: 128 } } },
    },
    traceFn: (_start, _end, ignoreEnt, ignoreMonsters) => {
      bossTraces.push({ ignoreEnt, ignoreMonsters });
      return { fraction: 1.0, hitEnt: 0, startSolid: false, allSolid: false };
    },
  });
  f.emit("tick_1hz");
  assert.ok(bossTraces.length >= 1 && bossTraces.every((t) => t.ignoreMonsters === true), "boss LOS probe sets ignoreMonsters=true");
}

console.log("PASS: YaPB combat safety");

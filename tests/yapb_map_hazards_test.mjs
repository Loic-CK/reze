import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const FL_DUCKING = 1 << 14;
const FL_ONGROUND = 1 << 9;
const entryUrl = new URL("../native/scripts/addons/bots.js", import.meta.url);

async function createMapHazardsFixture({
  players = [],
  botIds = [],
  stateById = {},
  bspEntities = [],
  causalGraph = { buttons: [], doors: [], teleports: [], vehicles: [] },
  objectives = [{ targetname: "esc_end", isEscape: true, position: { x: 2000, y: -3400, z: 1298 } }],
  liveEntities = [],
  nodes = [],
  isNodeReachableFn = () => true,
  getPathNodeFn = () => -1,
  isHullVacantFn = () => true,
  traceLineFn = () => ({ fraction: 1, startSolid: false, allSolid: false, hitEnt: 0 }),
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
      getCausalGraph: () => causalGraph,
      getEntities: () => bspEntities,
    },
    entities: {
      findByClass: (cls) => liveEntities.filter((e) => e.classname === cls),
      byId: (id) => liveEntities.find((e) => e.id === id) || null,
      isHullVacant: isHullVacantFn,
      traceLine: traceLineFn,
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
    get: (_path, fallback) => fallback,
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
  // 1. ze_potc_fabi defensive trap pillar (bela -> belki -> kamien):
  //    never targeted by BREAK, protected from premature human-bot damage,
  //    and allowed only when all humans are past & zombie is pursuing behind.
  const bela = {
    id: 10,
    valid: true,
    classname: "func_breakable",
    bspIndex: 10,
    targetname: "bela",
    target: "belki",
    model: "*10",
    health: 400,
    solid: 4,
    spawnflags: 0,
    hasBrushBounds: true,
    origin: { x: 0, y: 0, z: 0 },
    mins: { x: 1300, y: -3416, z: 1262 },
    maxs: { x: 1320, y: -3398, z: 1373 },
  };
  const belki = {
    id: 11,
    valid: true,
    classname: "func_breakable",
    bspIndex: 11,
    targetname: "belki",
    target: "kamien",
    model: "*11",
    health: 50,
    solid: 4,
    spawnflags: 1,
    hasBrushBounds: true,
    origin: { x: 0, y: 0, z: 0 },
    mins: { x: 1182, y: -3416, z: 1333 },
    maxs: { x: 1433, y: -3398, z: 1373 },
  };
  const kamien = {
    id: 12,
    valid: true,
    classname: "func_door",
    bspIndex: 12,
    targetname: "kamien",
    model: "*12",
    solid: 4,
    spawnflags: 0,
    props: { dmg: "50000" },
    hasBrushBounds: true,
    origin: { x: 0, y: 0, z: 0 },
    mins: { x: 1214, y: -3475, z: 1368 },
    maxs: { x: 1406, y: -3338, z: 1589 },
  };
  const nodes = [
    { x: 1150, y: -3407, z: 1298 },
    { x: 1480, y: -3407, z: 1298 },
    { x: 2000, y: -3407, z: 1298 },
  ];
  const ctBot = {
    id: 1,
    connected: true,
    alive: true,
    bot: true,
    hltv: false,
    team: 2,
    origin: { x: 1220, y: -3407, z: 1298 },
    viewOfs: { x: 0, y: 0, z: 28 },
    activeWeaponId: 22,
    flags: FL_ONGROUND,
  };
  const ctHumanPlayer = {
    id: 3,
    connected: true,
    alive: true,
    bot: false,
    hltv: false,
    team: 2,
    origin: { x: 1160, y: -3407, z: 1298 },
    flags: FL_ONGROUND,
  };
  const zm = {
    id: 2,
    connected: true,
    alive: true,
    bot: true,
    hltv: false,
    team: 1,
    origin: { x: 950, y: -3407, z: 1298 },
    flags: FL_ONGROUND,
  };
  const f = await createMapHazardsFixture({
    botIds: [1],
    players: [ctBot, zm, ctHumanPlayer],
    stateById: { 1: { alive: true, origin: ctBot.origin, enemy: 0, pathLength: 2, stuckTime: 0.8, task: 2 } },
    bspEntities: [bela, belki, kamien],
    liveEntities: [bela, belki, kamien],
    nodes,
    getPathNodeFn: (id, off) => (id === 1 && off < 2 ? off : -1),
    traceLineFn: () => ({
      fraction: 0.4,
      startSolid: false,
      allSolid: false,
      hitEnt: 10,
      endPos: { x: 1310, y: -3407, z: 1318 },
    }),
  });

  f.emitCore("tick_10hz");
  assert.equal(f.combatOverrides.length, 0, "defensive trap pillar bela is never targeted in BREAK mode");

  const dmgPremature = makeBreakableEvent(bela, 1);
  f.emitReze("entity_breakable_damage", dmgPremature);
  assert.equal(dmgPremature.cancelled, true, "cancels human-bot damage when humans are upstream/inside trap");

  // Human bot passes, but human teammate is still under kamien crush box -> still cancelled
  ctBot.origin = { x: 1620, y: -3407, z: 1298 };
  ctHumanPlayer.origin = { x: 1350, y: -3407, z: 1298 };
  const dmgCrushRisk = makeBreakableEvent(bela, 1);
  f.emitReze("entity_breakable_damage", dmgCrushRisk);
  assert.equal(dmgCrushRisk.cancelled, true, "cancels damage while a human is inside kamien crush zone");

  // Real human player shooting bela is never cancelled
  const dmgRealPlayer = makeBreakableEvent(bela, 3);
  f.emitReze("entity_breakable_damage", dmgRealPlayer);
  assert.equal(dmgRealPlayer.cancelled, false, "real human player damage on trap pillar is allowed");

  // All humans safely past kamien and zombie pursuing within 700u -> tactical trap shot allowed
  ctHumanPlayer.origin = { x: 1640, y: -3407, z: 1298 };
  zm.origin = { x: 1050, y: -3407, z: 1298 };
  const dmgTactical = makeBreakableEvent(bela, 1);
  f.emitReze("entity_breakable_damage", dmgTactical);
  assert.equal(dmgTactical.cancelled, false, "allows trap shot once all humans are past and zombie pursues");
}

{
  // 2. Fallen rock wall (kamien) closed-door detour:
  //    (a) Probe-based crouch tunnel when graph only goes through main corridor;
  //    (b) Graph-based bypass when side tunnel node exists;
  //    (c) Normal unopened gate without bypass never detours.
  const kamien = {
    id: 12,
    valid: true,
    classname: "func_door",
    bspIndex: 12,
    targetname: "kamien",
    model: "*12",
    solid: 4,
    spawnflags: 0,
    props: { dmg: "50000" },
    hasBrushBounds: true,
    origin: { x: 0, y: 0, z: 0 }, // raised above corridor initially
    mins: { x: 1214, y: -3475, z: 1368 },
    maxs: { x: 1406, y: -3338, z: 1589 },
  };
  const normalGate = {
    id: 29,
    valid: true,
    classname: "func_door",
    bspIndex: 29,
    targetname: "wrota",
    model: "*28",
    solid: 4,
    spawnflags: 0,
    props: { dmg: "0" },
    hasBrushBounds: true,
    origin: { x: 0, y: 0, z: 0 },
    mins: { x: 3000, y: -3475, z: 1260 },
    maxs: { x: 3030, y: -3338, z: 1420 },
  };
  const nodes = [
    { x: 1150, y: -3406, z: 1298 }, // 0: in front of kamien
    { x: 1310, y: -3406, z: 1298 }, // 1: inside fallen kamien footprint
    { x: 1520, y: -3406, z: 1298 }, // 2: past kamien
    { x: 2000, y: -3406, z: 1298 }, // 3: objective
    { x: 2940, y: -3406, z: 1298 }, // 4: before wrota
  ];
  const zm = {
    id: 2,
    connected: true,
    alive: true,
    bot: true,
    hltv: false,
    team: 1,
    origin: { x: 1140, y: -3406, z: 1298 },
    velocity: { x: 200, y: 0, z: 0 },
    flags: FL_ONGROUND,
  };
  const zmState = { alive: true, origin: zm.origin, enemy: 0, pathLength: 3, stuckTime: 0, task: 2 };
  const f = await createMapHazardsFixture({
    botIds: [2],
    players: [zm],
    stateById: { 2: zmState },
    bspEntities: [
      { ...kamien },
      { ...normalGate },
    ],
    liveEntities: [kamien, normalGate],
    nodes,
    objectives: [{ targetname: "esc_end", isEscape: true, position: nodes[3] }],
    getPathNodeFn: (id, off) => (id === 2 && off < 3 ? off : -1),
    isHullVacantFn: (pt, duck) => {
      // Left diamond crouch tunnel at y in [-3320, -3270], x in [1140, 1490]:
      // standing hull fails (low ceiling), ducking hull fits!
      if (pt.y >= -3330 && pt.y <= -3260 && pt.x >= 1140 && pt.x <= 1445) {
        return Boolean(duck);
      }
      // Solid rock walls on right (y < -3475) and beyond left crouch tunnel (y > -3260)
      if (pt.y < -3475 || (pt.y > -3260 && pt.x >= 1160 && pt.x <= 1450)) return false;
      if (pt.x >= 1214 && pt.x <= 1406 && pt.y >= -3475 && pt.y <= -3338 && kamien.origin.z < -50) return false;
      if (pt.x >= 3000 && pt.x <= 3030) return false;
      return true;
    },
    traceLineFn: (start, end) => {
      if (end.z < start.z - 20) {
        return { fraction: 0.35, startSolid: false, allSolid: false, hitEnt: 0 };
      }
      return { fraction: 1, startSolid: false, allSolid: false, hitEnt: 0 };
    },
  });

  // Raised kamien -> no detour
  f.emitCore("tick_1hz");
  assert.equal(f.combatOverrides.length, 0, "raised kamien overhead does not trigger detour");

  // Drop kamien -> seals corridor -> zombie detours into left diamond crouch tunnel & ducks
  kamien.origin = { x: 0, y: 0, z: -109 };
  f.setGameTime(101);
  f.emitCore("tick_1hz");
  const ovEntry = f.combatOverrides.at(-1)?.spec;
  assert.ok(ovEntry && ovEntry.moveGoal.y > -3338, "routes zombie into left crouch tunnel beside fallen kamien");

  // Advance to crouch tunnel midpoint -> bot ducks cleanly
  zm.origin = { x: 1310, y: -3300, z: 1298 };
  zmState.origin = zm.origin;
  f.setGameTime(101.2);
  f.emitCore("tick_10hz");
  assert.notEqual(zm.flags & FL_DUCKING, 0, "sets FL_DUCKING while traversing diamond crouch tunnel");
  assert.equal(zm.origin.z, 1280, "lowers origin by 18u when ducking in crouch tunnel");

  // Exit far side of kamien -> stands back up and releases DETOUR
  zm.origin = { x: 1465, y: -3300, z: 1280 };
  zmState.origin = zm.origin;
  f.setGameTime(101.5);
  f.emitCore("tick_10hz");
  assert.equal(zm.flags & FL_DUCKING, 0, "restores standing hull once clear of crouch tunnel");
  assert.equal(f.combatOverrides.at(-1)?.spec, null, "releases DETOUR steering override after exiting tunnel");

  // Also test normal gate without bypass -> no detour
  f.combatOverrides.length = 0;
  f.nodeGoals.length = 0;
  zm.origin = { x: 2940, y: -3406, z: 1298 };
  zmState.origin = zm.origin;
  f.setGameTime(103);
  f.emitCore("tick_1hz");
  assert.equal(f.combatOverrides.length, 0, "normal closed gate without bypass does not detour");
}

{
  // 2b. Graph-based door detour when crouch tunnel HAS graph nodes
  const kamien = {
    id: 12,
    valid: true,
    classname: "func_door",
    bspIndex: 12,
    targetname: "kamien",
    model: "*12",
    solid: 4,
    spawnflags: 0,
    props: { dmg: "50000" },
    hasBrushBounds: true,
    origin: { x: 0, y: 0, z: -109 },
    mins: { x: 1214, y: -3475, z: 1368 },
    maxs: { x: 1406, y: -3338, z: 1589 },
  };
  const nodes = [
    { x: 1150, y: -3406, z: 1298 }, // 0: start
    { x: 1310, y: -3406, z: 1298 }, // 1: inside kamien (blocked)
    { x: 1180, y: -3290, z: 1298 }, // 2: left crouch tunnel entrance node
    { x: 1520, y: -3406, z: 1298 }, // 3: objective
  ];
  const zm = {
    id: 2,
    connected: true,
    alive: true,
    bot: true,
    hltv: false,
    team: 1,
    origin: { x: 1150, y: -3406, z: 1298 },
    velocity: { x: 180, y: 0, z: 0 },
    flags: FL_ONGROUND,
  };
  const f = await createMapHazardsFixture({
    botIds: [2],
    players: [zm],
    stateById: { 2: { alive: true, origin: zm.origin, enemy: 0, pathLength: 2, stuckTime: 0, task: 2 } },
    bspEntities: [{ ...kamien, origin: { x: 0, y: 0, z: 0 } }],
    liveEntities: [kamien],
    nodes,
    objectives: [{ targetname: "esc_end", isEscape: true, position: nodes[3] }],
    getPathNodeFn: (id, off) => (id === 2 && off < 2 ? off : -1),
    isNodeReachableFn: (src, dst) => !(src === 0 && dst === 3),
    isHullVacantFn: (pt, duck) => (pt.y >= -3320 && pt.y <= -3260 ? Boolean(duck) : true),
  });

  f.emitCore("tick_1hz");
  assert.equal(f.nodeGoals.at(-1)?.node, 2, "reroutes onto graph crouch-tunnel bypass node");
}

{
  // 3. ze_parkour_fabi narrow-beam braking, 72u beam detection, and ledge overshoot guard
  const nodes = [
    { x: 200, y: -120, z: 100 }, // 0: right turn along wide ledge for cornerBot
    { x: 200, y: 0, z: 100 },    // 1: parkour beam along +X (width 72u: y in [-36, +36])
  ];
  const cornerBot = {
    id: 1,
    connected: true,
    alive: true,
    bot: true,
    hltv: false,
    team: 2,
    origin: { x: -120, y: -110, z: 100 },
    velocity: { x: 0, y: 260, z: 0 }, // sprinting north straight past corner toward abyss
    flags: FL_ONGROUND,
  };
  const beamBot = {
    id: 2,
    connected: true,
    alive: true,
    bot: true,
    hltv: false,
    team: 2,
    origin: { x: 40, y: 26, z: 100 }, // on wide approach ledge misaligned from 72u beam
    velocity: { x: 260, y: 0, z: 0 },
    flags: FL_ONGROUND,
  };
  const f = await createMapHazardsFixture({
    botIds: [1, 2],
    players: [cornerBot, beamBot],
    stateById: {
      1: { alive: true, origin: cornerBot.origin, enemy: 0, pathLength: 2, stuckTime: 0, task: 2 },
      2: { alive: true, origin: beamBot.origin, enemy: 0, pathLength: 2, stuckTime: 0, task: 2 },
    },
    nodes,
    objectives: [{ targetname: "esc_end", isEscape: true, position: nodes[1] }],
    getPathNodeFn: (id, off) => (id === 1 && off === 0 ? 0 : id === 2 && off === 0 ? 1 : -1),
    traceLineFn: (start, end) => {
      if (end.z < start.z - 20) {
        // Wide approach ledge for beamBot: x in [-20, 60], y in [-80, +80]
        if (start.x >= -20 && start.x <= 60 && start.y >= -80 && start.y <= 80) {
          return { fraction: 0.4, endPos: { x: start.x, y: start.y, z: 64 }, planeNormal: { x: 0, y: 0, z: 1 }, startSolid: false, allSolid: false, hitEnt: 0 };
        }
        // 72u wide beam along +X: x > 60, y in [-36, +36]
        if (start.x > 60 && start.x <= 400 && start.y >= -36 && start.y <= 36) {
          return { fraction: 0.4, endPos: { x: start.x, y: start.y, z: 64 }, planeNormal: { x: 0, y: 0, z: 1 }, startSolid: false, allSolid: false, hitEnt: 0 };
        }
        // Wide platform around cornerBot: x in [-200, 300], y in [-250, -100]
        if (start.x >= -200 && start.x <= 300 && start.y >= -250 && start.y <= -100) {
          return { fraction: 0.4, endPos: { x: start.x, y: start.y, z: 64 }, planeNormal: { x: 0, y: 0, z: 1 }, startSolid: false, allSolid: false, hitEnt: 0 };
        }
        // Abyss elsewhere
        return { fraction: 1, endPos: { ...end }, planeNormal: { x: 0, y: 0, z: 1 }, startSolid: false, allSolid: false, hitEnt: 0 };
      }
      return { fraction: 1, endPos: { ...end }, planeNormal: { x: 0, y: 0, z: 1 }, startSolid: false, allSolid: false, hitEnt: 0 };
    },
  });

  // cornerBot near platform edge moving fast perpendicular to path node 0 -> brakes!
  f.emitCore("tick_10hz");
  assert.ok(cornerBot.velocity.y < 150, "ledge overshoot guard brakes velocity diverging toward drop");

  // beamBot detected 72u-wide beam and braked forward speed while aligning laterally
  const beamOv = f.combatOverrides.filter((o) => o.id === 2).at(-1)?.spec;
  assert.ok(beamOv && beamOv.fire === false, "72u parkour beam enters BEAM mode");
  assert.ok(beamBot.velocity.x <= 100, "brakes forward speed at approach ledge while aligning onto 72u beam");

  // Straight parkour gap jump aligned with path node 0 -> does NOT brake!
  cornerBot.origin = { x: 50, y: -120, z: 100 };
  cornerBot.velocity = { x: 260, y: 0, z: 0 };
  f.setGameTime(100.3);
  f.emitCore("tick_10hz");
  assert.equal(cornerBot.velocity.x, 260, "does not brake straight running jump aligned with path node");
}

{
  // 4. reconcileDoors edge cases:
  //    (a) Door becoming non-solid clears stale desc.box so tick10Hz stops steering around it;
  //    (b) Two func_doors sharing targetname with distinct models (*12, *13) stay tracked independently.
  const doorA = {
    id: 12, valid: true, classname: "func_door", bspIndex: 12, targetname: "shared_rock",
    model: "*12", solid: 4, spawnflags: 0, props: { dmg: "50000" }, hasBrushBounds: true,
    origin: { x: 0, y: 0, z: 0 }, mins: { x: 1214, y: -3475, z: 1259 }, maxs: { x: 1406, y: -3338, z: 1480 },
  };
  const doorB = {
    id: 13, valid: true, classname: "func_door", bspIndex: 13, targetname: "shared_rock",
    model: "*13", solid: 4, spawnflags: 0, props: { dmg: "50000" }, hasBrushBounds: true,
    origin: { x: 0, y: 0, z: 0 }, mins: { x: 2214, y: -3475, z: 1259 }, maxs: { x: 2406, y: -3338, z: 1480 },
  };
  const nodes = [
    { x: 1150, y: -3406, z: 1298 }, // 0: near doorA
    { x: 1310, y: -3406, z: 1298 }, // 1: inside doorA
    { x: 1180, y: -3290, z: 1298 }, // 2: bypass for doorA
    { x: 1520, y: -3406, z: 1298 }, // 3: mid
    { x: 2150, y: -3406, z: 1298 }, // 4: near doorB
    { x: 2310, y: -3406, z: 1298 }, // 5: inside doorB
    { x: 2180, y: -3290, z: 1298 }, // 6: bypass for doorB
    { x: 2520, y: -3406, z: 1298 }, // 7: objective
  ];
  const zm = {
    id: 2, connected: true, alive: true, bot: true, hltv: false, team: 1,
    origin: { x: 1150, y: -3406, z: 1298 }, velocity: { x: 200, y: 0, z: 0 }, flags: FL_ONGROUND,
  };
  let pathSet = 0;
  const f = await createMapHazardsFixture({
    botIds: [2],
    players: [zm],
    stateById: { 2: { alive: true, origin: zm.origin, enemy: 0, pathLength: 2, stuckTime: 0, task: 2 } },
    bspEntities: [{ ...doorA }, { ...doorB }],
    liveEntities: [doorA, doorB],
    nodes,
    objectives: [{ targetname: "esc_end", isEscape: true, position: nodes[7] }],
    getPathNodeFn: (id, off) => {
      if (id !== 2) return -1;
      if (pathSet === 0) return off < 2 ? off : -1;
      return off < 2 ? off + 4 : -1;
    },
    isNodeReachableFn: (src, dst) => !(src === 0 && dst === 7) && !(src === 4 && dst === 7),
  });

  // DoorA triggers graph detour onto node 2; then doorA becomes non-solid -> stale box cleared -> DETOUR clears
  f.emitCore("tick_1hz");
  assert.equal(f.nodeGoals.at(-1)?.node, 2, "detours around doorA (*12)");
  doorA.solid = 0;
  f.setGameTime(101);
  f.emitCore("tick_1hz");
  f.combatOverrides.length = 0;
  f.emitCore("tick_10hz");
  assert.equal(f.combatOverrides.length, 0, "non-solid doorA clears stale desc.box so tick10Hz stops steering");

  // Bot reaches doorB (*13) which shares targetname='shared_rock' -> tracked independently, detours onto node 6!
  pathSet = 1;
  zm.origin = { x: 2150, y: -3406, z: 1298 };
  f.setGameTime(102);
  f.emitCore("tick_1hz");
  assert.equal(f.nodeGoals.at(-1)?.node, 6, "doorB (*13) with duplicate targetname stays tracked independently");
}

console.log("PASS: YaPB map hazards (potc trap/door detour & parkour ledges)");

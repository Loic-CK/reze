import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const FL_ONGROUND = 1 << 9;
const entryUrl = new URL("../native/scripts/addons/bots.js", import.meta.url);

async function createBeamFixture({
  players = [],
  botIds = [],
  stateById = {},
  bspEntities = [],
  objectives = [{ targetname: "esc_end", isEscape: true, position: { x: 332, y: -1500, z: -410 } }],
  liveEntities = [],
  nodes = [],
  findNearestNodeFn = null,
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
    setGameTime: (t) => { gameTime = t; },
    emitCore: (name, payload) => {
      for (const cb of handlers.get(`core:${name}`) || []) cb(payload);
    },
    emitReze: (name, payload) => {
      for (const cb of handlers.get(`reze:${name}`) || []) cb(payload);
    },
  };
}

function dualPipeTrace(start, end) {
  const x = start.x;
  const y = start.y;
  if (end.z < start.z - 20) {
    // Approach ledge [-2387, -2176] and landing ledge [-1818, -1600]
    if (y >= -2387 && y <= -2176 && x >= 128 && x <= 536) {
      const z = -400;
      return { fraction: (start.z - z) / (start.z - end.z), endPos: { x, y, z }, planeNormal: { x: 0, y: 0, z: 1 }, startSolid: false, allSolid: false, hitEnt: 0 };
    }
    if (y >= -1818 && y <= -1600 && x >= 0 && x <= 512) {
      const z = -447;
      return { fraction: (start.z - z) / (start.z - end.z), endPos: { x, y, z }, planeNormal: { x: 0, y: 0, z: 1 }, startSolid: false, allSolid: false, hitEnt: 0 };
    }
    // Dual red surf-pipes y=[-2176, -1818]
    if (y > -2176 && y < -1818) {
      const t = (y - (-2176)) / (-1818 - (-2176));
      const z = -400 - t * 47;
      if ((x >= 247 && x <= 281) || (x >= 377 && x <= 411)) {
        return { fraction: (start.z - z) / (start.z - end.z), endPos: { x, y, z }, planeNormal: { x: 0.38, y: 0.12, z: 0.92 }, startSolid: false, allSolid: false, hitEnt: 0 };
      }
      if ((x >= 240 && x < 247) || (x > 281 && x <= 288) || (x >= 370 && x < 377) || (x > 411 && x <= 418)) {
        return { fraction: (start.z - (z - 12)) / (start.z - end.z), endPos: { x, y, z: z - 12 }, planeNormal: { x: 0.92, y: 0.05, z: 0.38 }, startSolid: false, allSolid: false, hitEnt: 0 };
      }
    }
    // Abyss elsewhere
    return { fraction: 1, endPos: { ...end }, planeNormal: { x: 0, y: 0, z: 1 }, startSolid: false, allSolid: false, hitEnt: 0 };
  }
  return { fraction: 1, endPos: { ...end }, planeNormal: { x: 0, y: 0, z: 1 }, startSolid: false, allSolid: false, hitEnt: 0 };
}

{
  // 1. Dual parallel surf-pipes: aligns laterally on ledge first, PD-centers on pipe crown, releases on far floor
  const nodes = [
    { x: 332, y: -2200, z: -364 },
    { x: 394, y: -2150, z: -366 },
    { x: 394, y: -1820, z: -410 },
    { x: 332, y: -1700, z: -411 },
  ];
  const botEven = {
    id: 2,
    connected: true,
    alive: true,
    bot: true,
    hltv: false,
    team: 2,
    origin: { x: 332, y: -2200, z: -364 },
    velocity: { x: 0, y: 200, z: 0 },
    flags: FL_ONGROUND,
  };
  const bState = { alive: true, origin: botEven.origin, enemy: 0, pathLength: 4, stuckTime: 0, task: 2 };
  const f = await createBeamFixture({
    botIds: [2],
    players: [botEven],
    stateById: { 2: bState },
    nodes,
    objectives: [{ targetname: "esc_end", isEscape: true, position: nodes[3] }],
    getPathNodeFn: (id, off) => (id === 2 && off < 3 ? off + 1 : -1),
    traceLineFn: dualPipeTrace,
  });

  f.emitCore("tick_10hz");
  const ovAlign = f.combatOverrides.filter((o) => o.id === 2).at(-1)?.spec;
  assert.ok(ovAlign && ovAlign.fire === false, "enters BEAM mode before stepping onto dual surf-pipes");
  assert.ok(
    ovAlign.moveGoal.y <= -2195 && ovAlign.moveGoal.y >= -2220,
    "stays on solid approach ledge while aligning laterally"
  );
  assert.ok(
    Math.abs(ovAlign.moveGoal.x - 264) <= 10 || Math.abs(ovAlign.moveGoal.x - 394) <= 10,
    "aligns laterally onto a pipe centerline before stepping forward"
  );

  // Move onto left pipe centerline slightly nudged right -> PD correction steers left
  const pickedRightPipe = ovAlign.moveGoal.x > 330;
  const pipeCenterX = pickedRightPipe ? 394 : 264;
  botEven.origin = { x: pipeCenterX + 8, y: -2000, z: -386 };
  botEven.velocity = { x: 20, y: 200, z: 0 };
  bState.origin = botEven.origin;
  f.setGameTime(100.2);
  f.emitCore("tick_10hz");
  const ovCenter = f.combatOverrides.filter((o) => o.id === 2).at(-1)?.spec;
  assert.ok(ovCenter && ovCenter.moveGoal.x < pipeCenterX, "PD centering counter-steers back toward pipe crown");
  assert.ok(ovCenter.moveGoal.z <= botEven.origin.z + 8, "moveGoal.z stays below Hook_PM_Move auto-jump threshold");

  // Reach wide far floor -> releases BEAM override cleanly
  botEven.origin = { x: 332, y: -1780, z: -411 };
  bState.origin = botEven.origin;
  f.setGameTime(101.0);
  f.emitCore("tick_10hz");
  assert.equal(f.combatOverrides.filter((o) => o.id === 2).at(-1)?.spec, null, "releases BEAM upon reaching wide far floor");
}

{
  // 2. Normal hallway and wall-bounded stairs never trigger BEAM mode
  const nodes = [
    { x: 0, y: 0, z: 36 },
    { x: 0, y: 200, z: 100 },
  ];
  const bot = {
    id: 1,
    connected: true,
    alive: true,
    bot: true,
    hltv: false,
    team: 2,
    origin: { x: 0, y: 0, z: 36 },
    flags: FL_ONGROUND,
  };
  const f = await createBeamFixture({
    botIds: [1],
    players: [bot],
    stateById: { 1: { alive: true, origin: bot.origin, enemy: 0, pathLength: 2, stuckTime: 0, task: 2 } },
    nodes,
    objectives: [{ targetname: "esc_end", isEscape: true, position: nodes[1] }],
    getPathNodeFn: (id, off) => (id === 1 && off === 0 ? 1 : -1),
    traceLineFn: (start, end) => {
      // Side walls at |x| >= 24 return startSolid (wall-bounded narrow stairs, NOT drop hazard)
      if (Math.abs(start.x) >= 24) {
        return { fraction: 0, endPos: { ...start }, planeNormal: { x: 0, y: 0, z: 1 }, startSolid: true, allSolid: true, hitEnt: 0 };
      }
      const z = start.y * 0.25;
      return { fraction: 0.5, endPos: { x: start.x, y: start.y, z }, planeNormal: { x: 0, y: -0.24, z: 0.97 }, startSolid: false, allSolid: false, hitEnt: 0 };
    },
  });

  f.emitCore("tick_10hz");
  assert.equal(f.combatOverrides.length, 0, "wall-bounded narrow stairs never falsely trigger BEAM mode");
}

{
  // 3. Start-area regressions: no backward plank snap, no spawn pathLength===0 CLIMB hijack,
  //    and wall-oscillating CLIMB aborts after 6s when approach distance does not decrease.
  const plankBehind = {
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
    mins: { x: -40, y: -2500, z: -400 },
    maxs: { x: 40, y: -2420, z: -396 },
  };
  const distantLadder = {
    classname: "func_ladder",
    bspIndex: 52,
    model: "*52",
    hasBrushBounds: true,
    mins: { x: 870, y: -1230, z: -480 },
    maxs: { x: 890, y: -1220, z: -236 },
  };
  const nodes = [
    { x: 0, y: -2380, z: -364 },   // 0: past stairwell planks on top floor
    { x: 0, y: -2220, z: -364 },   // 1: forward hallway node
    { x: 150, y: -2500, z: -520 }, // 2: start spawn node (pathLen=0 at tick 0)
    { x: 878, y: -1220, z: -200 }, // 3: top of distant ladder 52
    { x: 318, y: -884, z: 1802 },  // 4: high final escape
  ];
  const botTop = {
    id: 1,
    connected: true,
    alive: true,
    bot: true,
    hltv: false,
    team: 2,
    origin: { x: 0, y: -2380, z: -364 },
    flags: FL_ONGROUND,
  };
  const botSpawn = {
    id: 2,
    connected: true,
    alive: true,
    bot: true,
    hltv: false,
    team: 2,
    origin: { x: 150, y: -2500, z: -520 },
    flags: FL_ONGROUND,
  };
  const f = await createBeamFixture({
    botIds: [1, 2],
    players: [botTop, botSpawn],
    stateById: {
      1: { alive: true, origin: botTop.origin, enemy: 0, pathLength: 2, stuckTime: 0, task: 2 },
      2: { alive: true, origin: botSpawn.origin, enemy: 0, pathLength: 0, stuckTime: 0, task: 0 },
    },
    bspEntities: [plankBehind, distantLadder],
    liveEntities: [plankBehind],
    nodes,
    objectives: [{ targetname: "goldb", isEscape: true, position: nodes[4] }],
    getPathNodeFn: (id, off) => (id === 1 && off === 0 ? 1 : -1),
    isNodeReachableFn: (src, dst) => {
      if (src === 3 && dst === 4) return true;
      return src === dst;
    },
    traceLineFn: () => ({ fraction: 1, endPos: { x: 0, y: 0, z: -364 }, planeNormal: { x: 0, y: 0, z: 1 }, startSolid: false, allSolid: false, hitEnt: 0 }),
  });

  f.emitCore("tick_1hz");
  f.emitCore("tick_10hz");
  assert.equal(f.combatOverrides.filter((o) => o.id === 1).length, 0, "does not snap backward to overhead plank behind bot");
  assert.equal(f.combatOverrides.filter((o) => o.id === 2).length, 0, "transient pathLen=0 spawn bot does not hijack onto distant ladder 1250u away");

  // Also test genuine pit climb session aborting after 6s if bot oscillates sideways without getting closer
  const pitLadder = {
    classname: "func_ladder",
    bspIndex: 99,
    model: "*99",
    hasBrushBounds: true,
    mins: { x: -2000, y: 2300, z: -560 },
    maxs: { x: -1980, y: 2310, z: -300 },
  };
  const pitBot = {
    id: 3,
    connected: true,
    alive: true,
    bot: true,
    hltv: false,
    team: 2,
    origin: { x: -1700, y: 2000, z: -520 },
    flags: FL_ONGROUND,
  };
  const pitState = { alive: true, origin: pitBot.origin, enemy: 0, pathLength: 0, stuckTime: 0, task: 0 };
  const fPit = await createBeamFixture({
    botIds: [3],
    players: [pitBot],
    stateById: { 3: pitState },
    bspEntities: [pitLadder],
    nodes: [{ x: -1990, y: 2350, z: -264 }],
    findNearestNodeFn: (org) => (org.z >= -290 ? 0 : -1),
    traceLineFn: () => ({ fraction: 1, endPos: { x: 0, y: 0, z: -520 }, planeNormal: { x: 0, y: 0, z: 1 }, startSolid: false, allSolid: false, hitEnt: 0 }),
  });

  fPit.emitCore("tick_1hz");
  assert.ok(fPit.combatOverrides.filter((o) => o.id === 3).at(-1)?.spec, "pit bot enters CLIMB session");

  // Slide sideways (>= 24u) along a circle without getting closer to ladder.approach -> must timeout at 6.5s
  pitBot.origin = { x: -1650, y: 2070, z: -520 };
  pitState.origin = pitBot.origin;
  fPit.setGameTime(104.0);
  fPit.emitCore("tick_1hz");
  assert.ok(fPit.combatOverrides.filter((o) => o.id === 3).at(-1)?.spec, "still climbing before 6s timeout");

  fPit.setGameTime(106.5);
  fPit.emitCore("tick_1hz");
  assert.equal(fPit.combatOverrides.filter((o) => o.id === 3).at(-1)?.spec, null, "aborts wall-oscillating CLIMB approach after 6s");
}

{
  // 4. Rooftop boarded-up ladder & vertical side-breakable parapet regressions:
  //    active path never hijacks onto boarded-up ladder, stuckTime >= 2.5 skips breakable-blocked
  //    ladders when botNode >= 0, unblocked ladder still climbs, and stepping up a +33u parapet
  //    does not trigger Probe 2 proximity break against a vertical side breakable.
  const boardedLadder = {
    classname: "func_ladder",
    bspIndex: 52,
    model: "*41",
    hasBrushBounds: true,
    mins: { x: 852, y: -1228, z: -480 },
    maxs: { x: 905, y: -1226, z: -236 },
  };
  const ladderPlank42 = {
    id: 84,
    valid: true,
    classname: "func_breakable",
    bspIndex: 53,
    model: "*42",
    health: 500,
    solid: 4,
    spawnflags: 0,
    hasBrushBounds: true,
    origin: { x: 0, y: 0, z: 0 },
    mins: { x: 834, y: -1233, z: -367 },
    maxs: { x: 923, y: -1227, z: -314 },
  };
  const unblockedLadder = {
    classname: "func_ladder",
    bspIndex: 98,
    model: "*98",
    hasBrushBounds: true,
    mins: { x: 2852, y: -1228, z: -480 },
    maxs: { x: 2905, y: -1226, z: -236 },
  };
  const nodes = [
    { x: 960, y: -1300, z: -444 },  // 0: rooftop near boarded ladder
    { x: 1030, y: -1240, z: -411 }, // 1: +33u parapet leading onto right planks
    { x: 878, y: -1180, z: -200 },  // 2: boarded ladder top
    { x: 318, y: -884, z: 1802 },   // 3: escape target
    { x: 2960, y: -1300, z: -444 }, // 4: second pit near unblocked ladder
    { x: 2878, y: -1180, z: -200 }, // 5: unblocked ladder top
  ];
  const botActive = {
    id: 1,
    connected: true,
    alive: true,
    bot: true,
    hltv: false,
    team: 2,
    origin: { x: 940, y: -1290, z: -444 },
    viewOfs: { x: 0, y: 0, z: 28 },
    activeWeaponId: 22,
    flags: FL_ONGROUND,
  };
  const botUnblocked = {
    id: 2,
    connected: true,
    alive: true,
    bot: true,
    hltv: false,
    team: 2,
    origin: { x: 2940, y: -1290, z: -444 },
    flags: FL_ONGROUND,
  };
  const activeState = { alive: true, origin: botActive.origin, enemy: 0, pathLength: 190, stuckTime: 0, task: 2 };
  const f = await createBeamFixture({
    botIds: [1, 2],
    players: [botActive, botUnblocked],
    stateById: {
      1: activeState,
      2: { alive: true, origin: botUnblocked.origin, enemy: 0, pathLength: 0, stuckTime: 2.5, task: 2 },
    },
    bspEntities: [boardedLadder, ladderPlank42, unblockedLadder],
    liveEntities: [ladderPlank42],
    nodes,
    objectives: [{ targetname: "goldb", isEscape: true, position: nodes[3] }],
    getPathNodeFn: (id, off) => (id === 1 && off === 0 ? 1 : -1),
    isNodeReachableFn: (src, dst) => {
      if (src === 2 && dst === 3) return true;
      if (src === 5 && dst === 3) return true;
      return src === dst;
    },
    traceLineFn: (start, end) => {
      if (end.z >= start.z - 20) {
        return { fraction: 1, endPos: { ...end }, planeNormal: { x: 0, y: 0, z: 1 }, startSolid: false, allSolid: false, hitEnt: 0 };
      }
      return { fraction: 0.5, endPos: { x: start.x, y: start.y, z: -480 }, planeNormal: { x: 0, y: 0, z: 1 }, startSolid: false, allSolid: false, hitEnt: 0 };
    },
  });

  // Active rooftop bot with +33u parapet step-up near vertical side breakable *42 does NOT CLIMB or BREAK
  f.emitCore("tick_1hz");
  f.emitCore("tick_10hz");
  assert.equal(f.combatOverrides.filter((o) => o.id === 1).length, 0, "rooftop bot with active path skips CLIMB and vertical side-breakable BREAK");

  // Even when stalled (stuckTime >= 2.5), botNode >= 0 refuses breakable-blocked ladder *41
  activeState.stuckTime = 2.5;
  f.setGameTime(102);
  f.emitCore("tick_1hz");
  assert.equal(f.combatOverrides.filter((o) => o.id === 1).length, 0, "stalled rooftop bot does not climb breakable-blocked ladder");

  // Meanwhile, stalled bot near unblocked pit ladder still enters CLIMB
  const unblockedOv = f.combatOverrides.filter((o) => o.id === 2).at(-1)?.spec;
  assert.ok(unblockedOv && unblockedOv.fire === false, "stalled bot near unblocked ladder still enters CLIMB");
}

console.log("PASS: YaPB narrow beam and pipe walker");

import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const FL_ONGROUND = 1 << 9;
const entryUrl = new URL("../native/scripts/addons/bots.js", import.meta.url);

async function createNavFixture({
  players = [],
  botIds = [],
  stateById = {},
  bspEntities = [],
  objectives = [{ targetname: "esc_end", isEscape: true, position: { x: 4000, y: -320, z: -860 } }],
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
    setZombie: (id, flag) => {
      if (flag) zombieIds.add(id);
      else zombieIds.delete(id);
    },
    emitCore: (name, payload) => {
      for (const cb of handlers.get(`core:${name}`) || []) cb(payload);
    },
    emitReze: (name, payload) => {
      for (const cb of handlers.get(`reze:${name}`) || []) cb(payload);
    },
  };
}

function segmentHitsRect(a, b, r) {
  let t0 = 0;
  let t1 = 1;
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const clip = (p, q) => {
    if (Math.abs(p) < 1e-6) return q >= 0;
    const u = q / p;
    if (p < 0) {
      if (u > t1) return false;
      if (u > t0) t0 = u;
    } else {
      if (u < t0) return false;
      if (u < t1) t1 = u;
    }
    return true;
  };
  return clip(-dx, a.x - r.minX) && clip(dx, r.maxX - a.x) && clip(-dy, a.y - r.minY) && clip(dy, r.maxY - a.y);
}

const LADDER_14 = {
  classname: "func_ladder",
  bspIndex: 14,
  model: "*14",
  hasBrushBounds: true,
  mins: { x: 3200, y: -892, z: -976 },
  maxs: { x: 3232, y: -888, z: -576 },
};

{
  // 1. Human bot in start pit steers around rock pillar, climbs ladder *14 past maxZ lip, exits & resumes
  const human = {
    id: 1,
    connected: true,
    alive: true,
    bot: true,
    hltv: false,
    team: 2,
    origin: { x: 2500, y: -320, z: -988 },
    flags: FL_ONGROUND,
  };
  const hState = { alive: true, origin: human.origin, enemy: 0, pathLength: 0, stuckTime: 0, task: 2 };
  const pillar = { minX: 2624, maxX: 3008, minY: -512, maxY: -128 };
  const f = await createNavFixture({
    botIds: [1],
    players: [human],
    stateById: { 1: hState },
    bspEntities: [LADDER_14],
    objectives: [{ targetname: "esc_end", isEscape: true, position: { x: 4000, y: -320, z: -860 } }],
    findNearestNodeFn: (org) => (org.z >= -650 ? 121 : -1),
    isHullVacantFn: (pt) => pt.y > -888 || pt.z > -560,
    traceLineFn: (start, end) => {
      if (start.z < -700 && segmentHitsRect(start, end, pillar)) {
        return { fraction: 0.3, startSolid: false, allSolid: false, hitEnt: 0 };
      }
      if (Math.abs(end.y - start.y) < 1 && end.z < start.z - 20) {
        return { fraction: 0.5, startSolid: false, allSolid: false, hitEnt: 0 };
      }
      return { fraction: 1, startSolid: false, allSolid: false, hitEnt: 0 };
    },
  });

  f.emitCore("tick_1hz");
  const ovApproach = f.combatOverrides.at(-1)?.spec;
  assert.ok(ovApproach && ovApproach.fire === false, "pit human uses non-firing steer override");
  assert.ok(
    !segmentHitsRect(human.origin, ovApproach.moveGoal, pillar),
    "initial approach waypoint detours around center pillar"
  );

  // Move to ladder base -> switches to climb phase
  human.origin = { x: 3216, y: -860, z: -950 };
  hState.origin = human.origin;
  f.setGameTime(100.2);
  f.emitCore("tick_10hz");
  const ovClimbLow = f.combatOverrides.at(-1)?.spec;
  assert.ok(ovClimbLow && ovClimbLow.aimPos.z > human.origin.z + 100, "at base, aims upward along ladder");

  // At maxZ + 8 (-568), feet are still below cliff (-576) -> must keep climbing, NOT exit early
  human.origin = { x: 3216, y: -872, z: -568 };
  hState.origin = human.origin;
  f.setGameTime(101.2);
  f.emitCore("tick_10hz");
  const ovClimbLip = f.combatOverrides.at(-1)?.spec;
  assert.ok(ovClimbLip && ovClimbLip.aimPos.z > -400, "keeps upward climb pitch until feet clear top lip");

  // Above maxZ + 24 (-550) -> transitions to exit walking onto south cliff (-930, -540)
  human.origin = { x: 3216, y: -872, z: -550 };
  hState.origin = human.origin;
  f.setGameTime(101.5);
  f.emitCore("tick_10hz");
  const ovExit = f.combatOverrides.at(-1)?.spec;
  assert.equal(ovExit?.moveGoal?.x, 3216, "steers onto south cliff topExit.x");
  assert.equal(ovExit?.moveGoal?.y, -930, "steers onto south cliff topExit.y");
  assert.equal(ovExit?.moveGoal?.z, -540, "steers onto south cliff topExit.z");

  // Landed on cliff top -> clears steering override & hands back to YaPB escape route
  f.goals.length = 0;
  human.origin = { x: 3216, y: -930, z: -540 };
  hState.origin = human.origin;
  f.setGameTime(102.3);
  f.emitCore("tick_10hz");
  assert.equal(f.combatOverrides.at(-1)?.spec, null, "clears override once landed on cliff");
  assert.ok(f.goals.some((g) => g.id === 1 && g.origin.x === 4000), "resumes escape goal at cliff top");
}

{
  // 2. Pit zombie climbs ladder *14 even when packCentroid.z is low (-860), pauses only for nearby pit human
  const human = {
    id: 1,
    connected: true,
    alive: true,
    bot: true,
    hltv: false,
    team: 2,
    origin: { x: 4000, y: -320, z: -860 },
    flags: FL_ONGROUND,
  };
  const trapHuman = {
    id: 3,
    connected: true,
    alive: true,
    bot: true,
    hltv: false,
    team: 2,
    origin: { x: 2680, y: -860, z: -988 },
    flags: FL_ONGROUND,
  };
  const zm = {
    id: 2,
    connected: true,
    alive: true,
    bot: true,
    hltv: false,
    team: 1,
    origin: { x: 2600, y: -890, z: -988 },
    flags: FL_ONGROUND,
  };
  const zmState = { alive: true, origin: zm.origin, enemy: 0, pathLength: 0, stuckTime: 0, task: 2 };
  const f = await createNavFixture({
    botIds: [1, 2, 3],
    players: [human, zm, trapHuman],
    stateById: {
      1: { alive: true, origin: human.origin, enemy: 0, pathLength: 5, task: 2 },
      2: zmState,
      3: { alive: true, origin: trapHuman.origin, enemy: 0, pathLength: 0, stuckTime: 0, task: 2 },
    },
    bspEntities: [LADDER_14],
    findNearestNodeFn: (org) => (org.z >= -650 ? 121 : -1),
    isHullVacantFn: (pt) => pt.y > -888 || pt.z > -560,
  });

  // While trapHuman is alive within 200u in the pit, zombie stays to infect them
  f.emitCore("tick_1hz");
  assert.equal(
    f.combatOverrides.filter((o) => o.id === 2).length,
    0,
    "zombie defers climb while live human is within melee pit range"
  );

  // Once trapHuman is infected, both remaining zombies climb ladder *14 despite low packCentroid.z (-860)
  f.setZombie(3, true);
  f.setGameTime(102);
  f.emitCore("tick_1hz");
  const zmOv = f.combatOverrides.filter((o) => o.id === 2).at(-1)?.spec;
  assert.ok(zmOv && zmOv.fire === false && zmOv.moveGoal.x > 3000, "pit zombie climbs ladder *14");
}

{
  // 3. Broken walkable plank *50: blocks plank nodes, detours to safe node, and activates edge guard
  const plank50 = {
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
  const nodes = [
    { x: 2624, y: -325, z: -548 }, // 0: on plank *50
    { x: 2835, y: -293, z: -556 }, // 1: east lip next to plank *50
    { x: 3159, y: 466, z: -540 },  // 2: safe north plank route
    { x: 4000, y: 466, z: -540 },  // 3: objective side
  ];
  const zm = {
    id: 2,
    connected: true,
    alive: true,
    bot: true,
    hltv: false,
    team: 1,
    origin: { x: 2760, y: -320, z: -548 },
    velocity: { x: -200, y: 0, z: 0 },
    flags: FL_ONGROUND,
  };
  const zmState = { alive: true, origin: zm.origin, enemy: 1, enemyReachable: true, pathLength: 2, stuckTime: 0, task: 2 };
  const f = await createNavFixture({
    botIds: [2],
    players: [zm],
    stateById: { 2: zmState },
    bspEntities: [plank50],
    liveEntities: [plank50],
    nodes,
    objectives: [{ targetname: "esc_end", isEscape: true, position: nodes[3] }],
    getPathNodeFn: (id, off) => (id === 2 && off === 0 ? 0 : -1),
  });

  // Alive first -> no detour
  f.emitCore("tick_1hz");
  assert.equal(f.nodeGoals.length, 0, "intact bridge does not trigger detour");

  // Break plank *50 -> kill event + tick_1hz detours onto node 2 and tick_10hz edge-guards away from gap
  plank50.health = 0;
  f.emitReze("entity_breakable_killed", { entity: plank50, attacker: { id: 1 } });
  f.setGameTime(102);
  f.emitCore("tick_1hz");
  assert.equal(f.nodeGoals.at(-1)?.node, 2, "broken bridge detours bot to safe bypass node");

  f.emitCore("tick_10hz");
  const edgeOv = f.combatOverrides.filter((o) => o.id === 2).at(-1)?.spec;
  assert.equal(edgeOv?.moveGoal?.x, nodes[2].x, "edge guard steers bot moving toward broken plank gap (x)");
  assert.equal(edgeOv?.moveGoal?.y, nodes[2].y, "edge guard steers bot moving toward broken plank gap (y)");
  assert.equal(edgeOv?.moveGoal?.z, nodes[2].z, "edge guard steers bot moving toward broken plank gap (z)");

  // Once far enough away (> 135u from bridge box), edge-guard override releases cleanly
  zm.origin = { x: 2950, y: -250, z: -548 };
  zmState.origin = zm.origin;
  f.setGameTime(102.2);
  f.emitCore("tick_10hz");
  assert.equal(
    f.combatOverrides.filter((o) => o.id === 2).at(-1)?.spec,
    null,
    "edge-guard releases once clear of missing bridge"
  );
}

{
  // 4. Water exit recovery: rejects sheer walkway walls and routes to sloped shore ramp
  const waterEnt = {
    classname: "func_water",
    bspIndex: 128,
    model: "*36",
    hasBrushBounds: true,
    origin: { x: 0, y: 0, z: 0 },
    mins: { x: -3400, y: -3400, z: -1152 },
    maxs: { x: -768, y: -1280, z: -928 },
  };
  const nodes = [
    { x: -2000, y: -3008, z: -860 }, // 0: sheer walkway next to deep water (drop 68u)
    { x: -750, y: -3008, z: -860 },  // 1: sloped crate/shore exit ramp (incremental <= 24u steps)
    { x: -3176, y: -2976, z: -860 }, // 2: escape target on dry ground
  ];
  const human = {
    id: 1,
    connected: true,
    alive: true,
    bot: true,
    hltv: false,
    team: 2,
    origin: { x: -2400, y: -3150, z: -940 },
    velocity: { x: 0, y: 0, z: 0 },
    flags: 1 << 10, // FL_INWATER
  };
  const hState = { alive: true, origin: human.origin, enemy: 0, pathLength: 0, stuckTime: 2.0, task: 2 };
  const f = await createNavFixture({
    botIds: [1],
    players: [human],
    stateById: { 1: hState },
    bspEntities: [waterEnt],
    liveEntities: [],
    nodes,
    objectives: [{ targetname: "esc_water", isEscape: true, position: nodes[2] }],
    traceLineFn: (start, end) => {
      // Vertical floor probe for ramp climbability
      if (Math.abs(start.x - end.x) < 1 && Math.abs(start.y - end.y) < 1 && end.z < start.z) {
        const span = start.z - end.z;
        let floorZ = -1040;
        if (start.x >= -960) {
          // Smooth ramp from x=-960 (-932) up to x=-750 (-896)
          const t = Math.max(0, Math.min(1, (start.x - (-960)) / (-750 - (-960))));
          floorZ = -932 + t * 36;
        } else if (Math.abs(start.y - (-3008)) <= 64 && start.x <= -1940 && start.x >= -2060) {
          // Sheer walkway edge jumping straight to -896 (> 30u step!)
          floorZ = -896;
        }
        return { fraction: (start.z - floorZ) / span, hitEnt: 0, startSolid: false, allSolid: false };
      }
      return { fraction: 1, hitEnt: 0, startSolid: false, allSolid: false };
    },
  });

  f.emitCore("tick_1hz");
  const ovSwim = f.combatOverrides.filter((o) => o.id === 1).at(-1)?.spec;
  assert.ok(ovSwim && ovSwim.moveGoal.x > -1000 && ovSwim.moveGoal.z >= -928 + 10, "swims east toward sloped shore ramp instead of sheer walkway");

  human.origin = { x: -750, y: -3008, z: -860 };
  human.flags = FL_ONGROUND;
  hState.origin = human.origin;
  f.setGameTime(102.2);
  f.emitCore("tick_10hz");
  assert.equal(f.combatOverrides.filter((o) => o.id === 1).at(-1)?.spec, null, "releases WATER override once back on dry ground");
}

console.log("PASS: YaPB navigation recovery & bridge detour");

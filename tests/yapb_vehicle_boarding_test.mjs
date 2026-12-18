import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const entryUrl = new URL("../native/scripts/addons/bots.js", import.meta.url);

async function createVehicleFixture({
  players = [],
  botIds = [],
  stateById = {},
  bspEntities = [],
  objectives = [],
  causalGraph = { buttons: [], doors: [], teleports: [], vehicles: [] },
  liveEntities = [],
  isHullVacantFn = () => true,
  traceLineFn = () => ({ fraction: 1, startSolid: false, allSolid: false, hitEnt: 0 }),
  withCombatOverride = true,
} = {}) {
  const handlers = new Map();
  const goals = [];
  const combatOverrides = [];
  const uses = [];
  const unstucks = [];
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
      hasGraph: () => false,
      nodeCount: () => 0,
      setGoal: (id, origin) => goals.push({ id, origin: { ...origin } }),
      setLookAt() {},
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
      isHullVacant: isHullVacantFn,
      traceLine: traceLineFn,
      useEntity: (entityId, activatorId) => {
        uses.push({ entityId, activatorId });
        return true;
      },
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
  const api = botsMod.namespace;
  api.initBots();

  return {
    goals,
    combatOverrides,
    uses,
    unstucks,
    getBotDiagnostic: (id) => {
      // Trigger status or expose internal behavior via goals/overrides
      return api.getStatus();
    },
    setGameTime: (t) => { gameTime = t; },
    emitCore: (name, payload) => {
      for (const cb of handlers.get(`core:${name}`) || []) cb(payload);
    },
    emitReze: (name, payload) => {
      for (const cb of handlers.get(`reze:${name}`) || []) cb(payload);
    },
  };
}

const BUTTON_57 = {
  bspIndex: 190,
  classname: "func_button",
  targetname: "",
  target: "rescate_jp",
  model: "*57",
  position: { x: -3176, y: -2976, z: -860 },
  method: "use",
  targetBspIndices: [7],
};

const PATT6_SKY = { origin: { x: -3392, y: -3296, z: -480 }, speed: 150 };
const PATT7_PAD = { origin: { x: -2912, y: -2304, z: -712 }, speed: 10 };
const PATT8_PAD = { origin: { x: -2720, y: -2240, z: -712 }, speed: 100 };

const HELI_7 = {
  bspIndex: 7,
  classname: "func_tracktrain",
  targetname: "rescate_jp",
  model: "*7",
  speed: 100,
  boardingOrigin: { x: -972, y: -488, z: -360 },
  mins: { x: -388, y: -200, z: -104 },
  maxs: { x: 388, y: 200, z: 104 },
  safeDeckMins: { x: -376, y: -188, z: -96 },
  safeDeckMaxs: { x: 376, y: 188, z: 88 },
  isEscapeVehicle: true,
  activators: [{ activatorBspIndex: 190, model: "*57", targetname: "" }],
  waypoints: [PATT6_SKY, PATT7_PAD, PATT8_PAD],
};

function worldToHeliLocal(org, yawDeg, pt) {
  const rad = (yawDeg * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  const dx = pt.x - org.x;
  const dy = pt.y - org.y;
  return { x: dx * c + dy * s, y: -dx * s + dy * c, z: pt.z - org.z };
}

{
  // 1. Progression targets summon button *57 before press, then advances to helipad waypoint patt7
  const human = { id: 1, connected: true, alive: true, bot: true, hltv: false, team: 2, origin: { x: -3120, y: -2976, z: -860 } };
  const f = await createVehicleFixture({
    botIds: [1],
    players: [human],
    stateById: { 1: { alive: true, origin: human.origin, task: 2, goal: 558, pathLength: 3 } },
    causalGraph: { buttons: [BUTTON_57], doors: [], teleports: [], vehicles: [HELI_7] },
  });

  f.emitCore("round_start");
  assert.equal(f.goals.at(-1)?.origin?.x, -3176, "before press, bot routes to summon button *57");

  f.goals.length = 0;
  f.emitReze("entity_use", {
    cancelled: false,
    entity: { id: 290, valid: true, classname: "func_button", targetname: "", target: "rescate_jp", model: "*57", origin: BUTTON_57.position },
  });
  f.setGameTime(105);
  f.emitCore("tick_1hz");
  assert.equal(f.goals.at(-1)?.origin?.x, -2912, "after pressing *57, progression targets helipad patt7 (-2912)");
  assert.equal(f.goals.at(-1)?.origin?.y, -2304, "after pressing *57, progression targets helipad patt7 (-2304)");
}

{
  // 2. Dynamic helicopter cabin/doorway probe + rotated boarding even near zombies + flight retention
  const human = { id: 1, connected: true, alive: true, bot: true, hltv: false, team: 2, origin: { x: -2912, y: -2500, z: -796 } };
  const zm = { id: 2, connected: true, alive: true, bot: true, hltv: false, team: 1, origin: { x: -2912, y: -2600, z: -796 } };
  const heliEnt = {
    id: 50,
    valid: true,
    classname: "func_tracktrain",
    targetname: "rescate_jp",
    model: "*7",
    origin: { x: -3392, y: -3296, z: -480 }, // High in the sky at patt6!
    angles: { x: 0, y: 18, z: 0 },
  };
  const hState = { alive: true, origin: human.origin, task: 2, enemy: 0, pathLength: 2 };
  const f = await createVehicleFixture({
    botIds: [1, 2],
    players: [human, zm],
    stateById: { 1: hState, 2: { alive: true, origin: zm.origin, task: 2 } },
    causalGraph: { buttons: [BUTTON_57], doors: [], teleports: [], vehicles: [HELI_7] },
    liveEntities: [heliEnt],
    isHullVacantFn: (wp) => {
      const l = worldToHeliLocal(heliEnt.origin, heliEnt.angles.y, wp);
      return l.x >= -268 && l.x <= 84 && l.y >= -60 && l.y <= 60 && l.z >= -56 && l.z <= 48;
    },
    traceLineFn: (start, end) => {
      const ls = worldToHeliLocal(heliEnt.origin, heliEnt.angles.y, start);
      const le = worldToHeliLocal(heliEnt.origin, heliEnt.angles.y, end);
      // Downward floor probe inside cabin hits floor at z=-56
      if (le.z < ls.z - 20 && Math.abs(ls.x - le.x) < 1) {
        if (ls.x >= -324 && ls.x <= 84 && ls.y >= -60 && ls.y <= 60 && ls.z > -56 && le.z <= -56) {
          return { fraction: (ls.z - (-56)) / (ls.z - le.z), hitEnt: 50, startSolid: false, allSolid: false };
        }
        return { fraction: 1, hitEnt: 0, startSolid: false, allSolid: false };
      }
      // Upward roof probe inside cabin hits ceiling at z=+48
      if (le.z > ls.z + 20 && Math.abs(ls.x - le.x) < 1) {
        if (ls.x >= -268 && ls.x <= 84 && ls.y >= -60 && ls.y <= 60 && ls.z < 48 && le.z >= 48) {
          return { fraction: (48 - ls.z) / (le.z - ls.z), hitEnt: 50, startSolid: false, allSolid: false };
        }
        return { fraction: 1, hitEnt: 0, startSolid: false, allSolid: false };
      }
      // Horizontal side walls at y=+-60..64 EXCEPT doorway X[-172..-68]
      const crossPosY = (ls.y < 60 && le.y > 60) || (ls.y > 60 && le.y < 60);
      const crossNegY = (ls.y > -60 && le.y < -60) || (ls.y < -60 && le.y > -60);
      if (crossPosY || crossNegY) {
        const yWall = crossPosY ? 60 : -60;
        const t = (yWall - ls.y) / (le.y - ls.y);
        const hx = ls.x + (le.x - ls.x) * t;
        if (hx < -172 || hx > -68) {
          return { fraction: Math.max(0.05, Math.min(0.9, t)), hitEnt: 50, startSolid: false, allSolid: false };
        }
      }
      return { fraction: 1, hitEnt: 0, startSolid: false, allSolid: false };
    },
  });

  // Activate summon button while helicopter is still high at patt6 (z=-480) -> stays in STAGE defense on pad, must NOT steer toward sky heli
  f.emitReze("entity_use", {
    cancelled: false,
    entity: { id: 290, valid: true, classname: "func_button", targetname: "", model: "*57", origin: BUTTON_57.position },
  });
  f.emitCore("tick_1hz");
  const ovSkyStage = f.combatOverrides.filter((o) => o.id === 1).at(-1)?.spec;
  assert.ok(
    !ovSkyStage || (ovSkyStage.fire === true && Math.hypot(ovSkyStage.moveGoal.x - (-2912), ovSkyStage.moveGoal.y - (-2304)) < 500),
    "does not enter direct helicopter BOARD override while still in the sky"
  );

  // Helicopter descends to patt7 (-2912, -2304, -712) at 18deg yaw; human is facing solid front wall (local x=20, y=-150)
  heliEnt.origin = { x: -2912, y: -2304, z: -712 };
  const wallSidePos = {
    x: -2912 + 20 * Math.cos((18 * Math.PI) / 180) - (-150) * Math.sin((18 * Math.PI) / 180),
    y: -2304 + 20 * Math.sin((18 * Math.PI) / 180) + (-150) * Math.cos((18 * Math.PI) / 180),
    z: -796,
  };
  human.origin = wallSidePos;
  hState.origin = wallSidePos;
  f.setGameTime(106);
  f.emitCore("tick_1hz");

  const ovDoorApproach = f.combatOverrides.filter((o) => o.id === 1).at(-1)?.spec;
  assert.ok(ovDoorApproach && ovDoorApproach.fire === false, "engages boarding steer even with zombie 100u behind");
  const localTarget1 = worldToHeliLocal(heliEnt.origin, heliEnt.angles.y, ovDoorApproach.moveGoal);
  assert.ok(localTarget1.x < -68 && localTarget1.x > -172 && localTarget1.y < -100, "routes around solid wall to open side doorway");

  // Bot reaches doorway lane outside helicopter -> steers straight into cabin seat inside!
  human.origin = {
    x: ovDoorApproach.moveGoal.x,
    y: ovDoorApproach.moveGoal.y,
    z: -780,
  };
  hState.origin = human.origin;
  f.setGameTime(106.5);
  f.emitCore("tick_10hz");
  const ovEnterCabin = f.combatOverrides.filter((o) => o.id === 1).at(-1)?.spec;
  const localSeat = worldToHeliLocal(heliEnt.origin, heliEnt.angles.y, ovEnterCabin.moveGoal);
  assert.ok(Math.abs(localSeat.y) < 40 && localSeat.z > -35, "steers inside cabin floor seat over skids");

  // Once inside the cabin, as helicopter lifts off far away from helipad, bot keeps holding inside seat!
  heliEnt.origin = { x: 576, y: -1296, z: -160 };
  human.origin = {
    x: heliEnt.origin.x + localSeat.x * Math.cos((18 * Math.PI) / 180) - localSeat.y * Math.sin((18 * Math.PI) / 180),
    y: heliEnt.origin.y + localSeat.x * Math.sin((18 * Math.PI) / 180) + localSeat.y * Math.cos((18 * Math.PI) / 180),
    z: heliEnt.origin.z - 20,
  };
  hState.origin = human.origin;
  f.setGameTime(115);
  f.emitCore("tick_1hz");
  f.emitCore("tick_10hz");
  const ovFlight = f.combatOverrides.filter((o) => o.id === 1).at(-1)?.spec;
  assert.ok(ovFlight && Math.hypot(ovFlight.moveGoal.x - 576, ovFlight.moveGoal.y - (-1296)) < 250, "tracks moving helicopter cabin in flight");

  // Under-belly recovery: bot wedged underneath skid/ramp (local z=-125 < floorZ-28) steers out to outsideW!
  heliEnt.origin = { x: -2912, y: -2304, z: -712 };
  heliEnt.angles = { x: 0, y: 0, z: 0 };
  human.origin = { x: -2912 - 120, y: -2304 - 120, z: -712 - 125 };
  hState.origin = human.origin;
  f.setGameTime(116);
  f.emitCore("tick_1hz");
  const ovUnder = f.combatOverrides.filter((o) => o.id === 1).at(-1)?.spec;
  assert.ok(ovUnder && Math.abs(ovUnder.moveGoal.y - (-2304)) >= 170, "routes wedged under-belly bot out to outsideW");

  // Doorway-height trace ignores low skid obstruction when aligned outside: routes inward to entryW!
  human.origin = { x: ovUnder.moveGoal.x, y: ovUnder.moveGoal.y, z: -837 };
  hState.origin = human.origin;
  f.setGameTime(116.2);
  f.emitCore("tick_10hz");
  const ovAlignedLow = f.combatOverrides.filter((o) => o.id === 1).at(-1)?.spec;
  assert.ok(ovAlignedLow && Math.abs(ovAlignedLow.moveGoal.y - (-2304)) < 40, "aligned outside bot steers straight into doorway despite low start z");
}

{
  // 3. pressActiveButton fires only once per tick when multiple bots stand in reach
  const p1 = { id: 1, connected: true, alive: true, bot: true, hltv: false, team: 2, origin: { x: -3130, y: -2976, z: -860 } };
  const p2 = { id: 2, connected: true, alive: true, bot: true, hltv: false, team: 2, origin: { x: -3125, y: -2970, z: -860 } };
  const btnEnt = {
    id: 290,
    valid: true,
    classname: "func_button",
    targetname: "",
    target: "rescate_jp",
    model: "*57",
    origin: BUTTON_57.position,
    mins: { x: -16, y: -16, z: -4 },
    maxs: { x: 16, y: 16, z: 4 },
  };
  const f = await createVehicleFixture({
    botIds: [1, 2],
    players: [p1, p2],
    stateById: {
      1: { alive: true, origin: p1.origin, task: 2 },
      2: { alive: true, origin: p2.origin, task: 2 },
    },
    causalGraph: { buttons: [BUTTON_57], doors: [], teleports: [], vehicles: [HELI_7] },
    liveEntities: [btnEnt],
  });
  f.emitCore("tick_10hz");
  assert.equal(f.uses.length, 1, "pressActiveButton breaks after first bot presses button");
}

{
  // 4. Helipad staging hold while helicopter approaches + zombie release + corrupted safeDeckMins fallback
  const human = { id: 1, connected: true, alive: true, bot: true, hltv: false, team: 2, origin: { x: -2800, y: -2000, z: -796 } };
  const zmFar = { id: 2, connected: true, alive: true, bot: true, hltv: false, team: 1, origin: { x: 1000, y: 1000, z: -796 } };
  const corruptedHeli = {
    ...HELI_7,
    mins: { x: -388, y: -200, z: -104 },
    maxs: { x: 388, y: 200, z: 104 },
    safeDeckMins: { x: -376, y: -188, z: 1488 },
    safeDeckMaxs: { x: 376, y: 188, z: 1496 },
  };
  const heliEnt = {
    id: 50,
    valid: true,
    classname: "func_tracktrain",
    targetname: "rescate_jp",
    model: "*7",
    origin: { x: -3392, y: -3296, z: -480 },
    angles: { x: 0, y: 0, z: 0 },
  };
  const f = await createVehicleFixture({
    botIds: [1, 2],
    players: [human, zmFar],
    stateById: {
      1: { alive: true, origin: human.origin, task: 0, enemy: 0 },
      2: { alive: true, origin: zmFar.origin, task: 2 },
    },
    causalGraph: { buttons: [BUTTON_57], doors: [], teleports: [], vehicles: [corruptedHeli] },
    liveEntities: [heliEnt],
    isHullVacantFn: () => false,
    traceLineFn: (start, end) => {
      if (end.z < start.z - 20) {
        return { fraction: (-832 - start.z) / (end.z - start.z), hitEnt: 0, startSolid: false, allSolid: false };
      }
      return { fraction: 1, hitEnt: 0, startSolid: false, allSolid: false };
    },
  });
  f.emitReze("entity_use", {
    cancelled: false,
    entity: { id: 290, valid: true, classname: "func_button", targetname: "", model: "*57", origin: BUTTON_57.position },
  });
  f.setGameTime(105);
  f.emitCore("tick_1hz");
  const ovStage = f.combatOverrides.filter((o) => o.id === 1).at(-1)?.spec;
  assert.ok(ovStage && ovStage.fire === false && Math.hypot(ovStage.moveGoal.x - (-2912), ovStage.moveGoal.y - (-2304)) < 500, "holds human on helipad while awaiting helicopter");

  // Zombie rushes within range and LOS -> stays in STAGE defense on helipad, fires at zombie without leaving pad
  zmFar.origin = { x: -2800, y: -2350, z: -796 };
  f.setGameTime(105.2);
  f.emitCore("tick_10hz");
  const ovStageFight = f.combatOverrides.filter((o) => o.id === 1).at(-1)?.spec;
  assert.ok(
    ovStageFight &&
      ovStageFight.fire === true &&
      ovStageFight.aimPos?.x === -2800 &&
      Math.hypot(ovStageFight.moveGoal.x - (-2912), ovStageFight.moveGoal.y - (-2304)) < 500,
    "stays on helipad in STAGE defense and shoots visible zombies"
  );

  // Helicopter descends onto patt7 even with corrupted safeDeckMins -> fallback bounds still allow boarding
  zmFar.origin = { x: 1000, y: 1000, z: -796 };
  heliEnt.origin = { x: -2912, y: -2304, z: -712 };
  f.setGameTime(107);
  f.emitCore("tick_1hz");
  const ovCorruptFallback = f.combatOverrides.filter((o) => o.id === 1).at(-1)?.spec;
  assert.ok(ovCorruptFallback && Math.hypot(ovCorruptFallback.moveGoal.x - (-2912), ovCorruptFallback.moveGoal.y - (-2304)) < 250, "out-of-range safeDeckMins falls back to vehicle mins/maxs and boards");
}

{
  // 5. Parked tracktrain at path1 behind closed door + wall occlusion + far stagingWait guards
  const PATH1_PARK = { origin: { x: 1540, y: -3072, z: -360 }, speed: 100 };
  const PATT2_GATE = { origin: { x: 1040, y: -3072, z: -360 }, speed: 100 };
  const heliWithPath1 = {
    ...HELI_7,
    waypoints: [PATH1_PARK, PATT2_GATE, PATT6_SKY, PATT7_PAD, PATT8_PAD],
  };
  const humanOnLedge = {
    id: 1,
    connected: true,
    alive: true,
    bot: true,
    hltv: false,
    team: 2,
    origin: { x: 665, y: -2899, z: -476 },
  };
  const heliEnt = {
    id: 50,
    valid: true,
    classname: "func_tracktrain",
    targetname: "rescate_jp",
    model: "*7",
    origin: { ...PATH1_PARK.origin },
    velocity: { x: 0, y: 0, z: 0 },
    angles: { x: 0, y: 0, z: 0 },
  };

  let doorClosed = true;
  const f = await createVehicleFixture({
    botIds: [1],
    players: [humanOnLedge],
    stateById: { 1: { alive: true, origin: humanOnLedge.origin, task: 2, goal: 415, pathLength: 25 } },
    causalGraph: { buttons: [BUTTON_57], doors: [], teleports: [], vehicles: [heliWithPath1] },
    liveEntities: [heliEnt],
    traceLineFn: () =>
      doorClosed
        ? { fraction: 0.25, hitEnt: 187, startSolid: false, allSolid: false }
        : { fraction: 1, hitEnt: 0, startSolid: false, allSolid: false },
  });

  // 5a. Before *57 press: parked at path1 (3603u from Hammer boardingOrigin) must NOT enter BOARD
  f.emitCore("round_start");
  assert.equal(f.combatOverrides.length, 0, "parked tracktrain at path1 does not hijack ledge bot into BOARD");
  assert.equal(f.goals.at(-1)?.origin?.x, -3176, "ledge bot still routes down to *57");

  // 5b. Even if activated, closed door / solid wall occlusion prevents BOARD hijack
  f.emitReze("entity_use", {
    cancelled: false,
    entity: { id: 290, valid: true, classname: "func_button", targetname: "", model: "*57", origin: BUTTON_57.position },
  });
  heliEnt.origin = { ...PATT2_GATE.origin };
  heliEnt.velocity = { x: -100, y: 0, z: 0 };
  f.setGameTime(102);
  f.emitCore("tick_1hz");
  assert.equal(f.combatOverrides.length, 0, "wall/door-occluded or far-in-transit vehicle does not hijack ledge bot into BOARD");

  // 5c. With open LOS (door broken) while stagingWait targets patt7 >1200u away, straggler is not hijacked;
  //     once a bot is already onDeck, flight overrides continue even >1200u from patt7.
  doorClosed = false;
  humanOnLedge.origin = { x: 640, y: -3072, z: -476 };
  f.setGameTime(103);
  f.emitCore("tick_1hz");
  assert.equal(f.combatOverrides.length, 0, "far-in-transit stagingWait vehicle does not hijack ledge straggler");

  humanOnLedge.origin = { ...PATT2_GATE.origin, z: PATT2_GATE.origin.z - 20 };
  f.setGameTime(104);
  f.emitCore("tick_1hz");
  const ovOnDeck = f.combatOverrides.filter((o) => o.id === 1).at(-1)?.spec;
  assert.ok(ovOnDeck && Math.hypot(ovOnDeck.moveGoal.x - PATT2_GATE.origin.x, ovOnDeck.moveGoal.y - PATT2_GATE.origin.y) < 250, "bot already onDeck retains flight override");
}

{
  // 6. Settled onDeck bot stops moveGoal jostling, shoots visible zombies, ignores occluded zombies, and skips stuck recovery
  const heliEnt = {
    id: 50,
    valid: true,
    classname: "func_tracktrain",
    targetname: "rescate_jp",
    model: "*7",
    origin: { x: -2912, y: -2304, z: -712 },
    angles: { x: 0, y: 0, z: 0 },
  };
  // Seat for id=1 in default/probed cabin: place bot squarely inside cabin interior at seat
  const human = { id: 1, connected: true, alive: true, bot: true, hltv: false, team: 2, origin: { x: -2912 - 144, y: -2304 - 16, z: -732 } };
  const zmVisible = { id: 2, connected: true, alive: true, bot: true, hltv: false, team: 1, origin: { x: -2912 - 120, y: -2304 - 220, z: -796 } };
  const zmBlocked = { id: 3, connected: true, alive: true, bot: true, hltv: false, team: 1, origin: { x: -2912 + 40, y: -2304 + 220, z: -796 } };
  const hState = { alive: true, origin: human.origin, task: 2, enemy: 0, stuckTime: 10.0, moving: true };

  const f = await createVehicleFixture({
    botIds: [1, 2, 3],
    players: [human, zmVisible, zmBlocked],
    stateById: {
      1: hState,
      2: { alive: true, origin: zmVisible.origin, task: 2 },
      3: { alive: true, origin: zmBlocked.origin, task: 2 },
    },
    causalGraph: { buttons: [BUTTON_57], doors: [], teleports: [], vehicles: [HELI_7] },
    liveEntities: [heliEnt],
    isHullVacantFn: (wp) => {
      const l = worldToHeliLocal(heliEnt.origin, heliEnt.angles.y, wp);
      return l.x >= -268 && l.x <= 84 && l.y >= -60 && l.y <= 60 && l.z >= -56 && l.z <= 48;
    },
    traceLineFn: (start, end) => {
      const ls = worldToHeliLocal(heliEnt.origin, heliEnt.angles.y, start);
      const le = worldToHeliLocal(heliEnt.origin, heliEnt.angles.y, end);
      if (le.z < ls.z - 20 && Math.abs(ls.x - le.x) < 1) {
        if (ls.x >= -268 && ls.x <= 84 && ls.y >= -60 && ls.y <= 60 && ls.z > -56 && le.z <= -56) {
          return { fraction: (ls.z - (-56)) / (ls.z - le.z), hitEnt: 50, startSolid: false, allSolid: false };
        }
        return { fraction: 1, hitEnt: 0, startSolid: false, allSolid: false };
      }
      if (le.z > ls.z + 20 && Math.abs(ls.x - le.x) < 1) {
        if (ls.x >= -268 && ls.x <= 84 && ls.y >= -60 && ls.y <= 60 && ls.z < 48 && le.z >= 48) {
          return { fraction: (48 - ls.z) / (le.z - ls.z), hitEnt: 50, startSolid: false, allSolid: false };
        }
        return { fraction: 1, hitEnt: 0, startSolid: false, allSolid: false };
      }
      const crossPosY = (ls.y < 60 && le.y > 60) || (ls.y > 60 && le.y < 60);
      const crossNegY = (ls.y > -60 && le.y < -60) || (ls.y < -60 && le.y > -60);
      if (crossPosY || crossNegY) {
        const yWall = crossPosY ? 60 : -60;
        const t = (yWall - ls.y) / (le.y - ls.y);
        const hx = ls.x + (le.x - ls.x) * t;
        if (hx < -172 || hx > -68) {
          return { fraction: Math.max(0.05, Math.min(0.9, t)), hitEnt: 50, startSolid: false, allSolid: false };
        }
      }
      return { fraction: 1, hitEnt: 0, startSolid: false, allSolid: false };
    },
  });

  f.emitReze("entity_use", {
    cancelled: false,
    entity: { id: 290, valid: true, classname: "func_button", targetname: "", model: "*57", origin: BUTTON_57.position },
  });
  f.setGameTime(108);
  f.emitCore("tick_1hz");
  f.emitCore("tick_10hz");
  const ovShoot = f.combatOverrides.filter((o) => o.id === 1).at(-1)?.spec;
  assert.ok(ovShoot, "onDeck bot retains combat override");
  assert.equal(ovShoot.fire, true, "onDeck bot shoots visible zombie through open doorway");
  assert.equal(ovShoot.aimPos.x, zmVisible.origin.x, "onDeck bot aims at visible zombie X");
  assert.equal(ovShoot.aimPos.y, zmVisible.origin.y, "onDeck bot aims at visible zombie Y");
  assert.equal(ovShoot.moveGoal, undefined, "settled onDeck bot omits moveGoal to stop cabin wall jostling");
  assert.equal(f.unstucks.length, 0, "BOARD mode skips stuck_recovery even when stuckTime is high");

  // Move visible zombie far away, leaving only wall-occluded zombie -> holds fire and stays settled during heli turn/flight
  zmVisible.origin = { x: 2000, y: 2000, z: -796 };
  heliEnt.origin = { x: -1200, y: -1500, z: -300 };
  heliEnt.angles = { x: 0, y: 45, z: 0 };
  const rad = (45 * Math.PI) / 180;
  human.origin = {
    x: heliEnt.origin.x + (-144) * Math.cos(rad) - (-16) * Math.sin(rad),
    y: heliEnt.origin.y + (-144) * Math.sin(rad) + (-16) * Math.cos(rad),
    z: heliEnt.origin.z - 20,
  };
  hState.origin = human.origin;
  f.setGameTime(110);
  f.emitCore("tick_1hz");
  f.emitCore("tick_10hz");
  const ovOccluded = f.combatOverrides.filter((o) => o.id === 1).at(-1)?.spec;
  assert.equal(ovOccluded.fire, false, "onDeck bot does not shoot through solid cabin wall at occluded zombie");
  assert.equal(ovOccluded.moveGoal, undefined, "settled state persists across flight/rotation and tick_1hz");

  // Bot drifts onto doorway sill -> re-engages inward moveGoal while still shooting visible zombie
  zmVisible.origin = {
    x: heliEnt.origin.x + (-120) * Math.cos(rad) - (-220) * Math.sin(rad),
    y: heliEnt.origin.y + (-120) * Math.sin(rad) + (-220) * Math.cos(rad),
    z: heliEnt.origin.z - 20,
  };
  human.origin = {
    x: heliEnt.origin.x + (-120) * Math.cos(rad) - (-52) * Math.sin(rad),
    y: heliEnt.origin.y + (-120) * Math.sin(rad) + (-52) * Math.cos(rad),
    z: heliEnt.origin.z - 20,
  };
  hState.origin = human.origin;
  f.setGameTime(110.2);
  f.emitCore("tick_10hz");
  const ovEdge = f.combatOverrides.filter((o) => o.id === 1).at(-1)?.spec;
  assert.equal(ovEdge.fire, true, "edge onDeck bot still shoots visible zombie while stepping inward");
  assert.ok(ovEdge.moveGoal !== undefined, "onDeck bot near doorway edge gets inward moveGoal back toward cabin seat");
}

console.log("PASS: YaPB escape vehicle boarding");

import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const entryUrl = new URL("../native/scripts/addons/bots.js", import.meta.url);
const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
const vec = {
  distance, add: (a, b) => ({ x: a.x + b.x, y: a.y + b.y, z: a.z + b.z }),
  sub: (a, b) => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z }),
  scale: (a, k) => ({ x: a.x * k, y: a.y * k, z: a.z * k }),
  dot: (a, b) => a.x * b.x + a.y * b.y + a.z * b.z,
  length2D: (a) => Math.hypot(a.x, a.y),
  normalize: (a) => { const d = Math.hypot(a.x, a.y, a.z) || 1; return vec.scale(a, 1 / d); },
};

function player(id, team = 2, bot = true) {
  return { id, team, bot, hltv: false, alive: true, connected: true, name: `P${id}`,
    origin: { x: 0, y: 0, z: 36 }, velocity: { x: 0, y: 0, z: 0 },
    viewOfs: { x: 0, y: 0, z: 17 }, viewAngles: { x: 0, y: 0, z: 0 },
    flags: 512, health: 100, maxHealth: 100, armor: 100, activeWeaponId: 22,
    ammo: new Map(), inventory: new Set(),
    getBpAmmo(id) { return this.ammo.get(id) || 0; },
    hasItem(name) { return this.inventory.has(name); }, centerText() {},
  };
}

async function fixture(watchdogScale = 1) {
  const handlers = new Map(), native = new Map(), commands = new Map(), serverCommands = new Map();
  const settings = new Map(), reloads = [], outcomes = [], purchases = [], casts = [], errors = [];
  const loadoutSwitches = [];
  const players = [player(1)], managed = [1], store = new Map();
  let now = 0, state = 3, visible = true, held = null, lasers = [], loadoutProvider = null;
  let activeBosses = [];
  const afkTimes = new Map();
  const State = { WAITING: 0, WARMUP: 1, COUNTDOWN: 2, ACTIVE: 3, ROUND_END: 4 };
  const byId = (id) => players.find((p) => p.id === id) || null;
  const on = (map) => (name, fn) => { if (!map.has(name)) map.set(name, []); map.get(name).push(fn); };
  const emit = (map, name, value) => { for (const cb of map.get(name) || []) cb(value); };
  const motor = { activeWeaponId: 22, aimingOnTarget: true, firing: false, stuckTime: 0, groundEntity: 0 };
  const reze = {
    vec, CsTeam: { CT: 2, Terrorist: 1, Spectator: 3, Unassigned: 0 },
    on: on(native), registerCommand: (name, cb) => serverCommands.set(name, cb),
    players: { byId, all: () => players, alive: () => players.filter((p) => p.alive) },
    state: { get: (k) => store.get(k), set: (k, v) => store.set(k, v), del: (k) => store.delete(k) },
    bsp: { getMapData: () => ({ valid: false }) },
    entities: { traceLine: (_a, b, _id) => ({ fraction: visible ? 1 : 0.2, startSolid: false, allSolid: false, hitEnt: 0, endPos: b }),
      byId: (id) => id === 80 && activeBosses.length
        ? { valid: true, origin: { x: 700, y: 0, z: 60 }, health: 5000 }
        : null },
    lasers: { list: () => lasers }, hud: { chat() {} }, fx: { beamPointsTo() {} },
    server: { get gameTime() { return now; }, get realTime() { return now; }, maxPlayers: 32,
      vmStats: () => ({ watchdogScale }),
      getCvarString: () => "", print() {}, log() {}, error: (x) => errors.push(x), precacheModel: () => 1 },
    bots: { list: () => managed.slice(), create: () => 0, kick(id) {
      managed.splice(managed.indexOf(id), 1); return true;
    }, setProfile: () => true, getState: () => motor,
    setCommand: (id, cmd) => commands.set(id, cmd),
    configureLearning() {}, setLearningContext() {}, beginLearningRound() {}, invalidatePlayerLearning() {},
    setPlayerTrust() {}, resetMapGraph() {}, getLearningStats: () => ({}),
    recordOutcome: (...args) => outcomes.push(args), getTacticalHint: () => null,
    getProgressionTargets: () => [], pickRoamTarget: (from) => ({ ...from, x: from.x + 256 }),
    getWorldSnapshot: () => ({ valid: true, buttons: [], breakables: [], doors: [], teleports: [], vehicles: [] }),
    planPath: (_from, to) => ({ valid: true, partial: false, totalCost: 256,
      waypoints: [to], waypointKinds: ["walk"], subGoals: [] }),
    },
  };
  const core = { State, Team: { HUMAN: 2, ZOMBIE: 1 }, WinReason: { DRAW: 0 },
    on: on(handlers), getState: () => state, getTeam: (id) => byId(id)?.team,
    isHuman: (id) => byId(id)?.team === 2, isZombie: (id) => byId(id)?.team === 1,
    isFirstZombieFrozen: () => false, isPendingRespawn: () => false, isCountdownHold: () => false,
    endRound: () => { state = 4; },
  };
  const item = { enabled: true, adminOnly: false, adminFlags: 0, cost: 10, limitPerRound: 2, limitGlobalRound: 0 };
  const imports = {
    reze,
    "../core/config.js": { get: (path, fallback) => settings.has(path) ? settings.get(path) : fallback,
      getDomain: () => ({}), onReload: (cb) => reloads.push(cb) },
    "../core/engine.js": core,
    "../modules/classes.js": { findClass: () => null, setNextClass() {} },
    "../modules/director.js": { getStage: () => 1, getBossState: () => null, getDefendState: () => null,
      getAfkTime: (id) => afkTimes.get(id) || 0 },
    "../modules/mapprofile.js": { ensureProfile: () => ({ stages: [] }) },
    "./weapons.js": {
      setBotLoadoutProvider(fn) { loadoutProvider = fn; },
      switchBotLoadout(...args) { loadoutSwitches.push(args); return true; },
    },
    "./bosses.js": { getActiveBosses: () => activeBosses },
    "./boss_abilities.js": { getBossAbilityState: () => null },
    "../modules/shop.js": { findItem: () => item, getPlayerPurchases: () => 0,
      buyItem: (...args) => { purchases.push(args); return true; } },
    "../modules/economy.js": { getCredits: () => 100, getLevel: () => 1 },
    "./materia.js": { getPlayerMateria: () => held, getActiveMateriaInstances: () => [],
      castPlayerMateria: (id) => { casts.push(id); return { ok: true }; } },
  };
  const mockUrls = new Map(
    Object.entries(imports).map(([specifier, mock]) => [
      new URL(specifier, entryUrl).href,
      mock,
    ])
  );
  const math = Object.create(Math); math.random = () => 0.5;
  const context = vm.createContext({ Math: math, console });
  const modules = new Map();
  const mocks = new Map();
  const synthetic = (url, mock) => {
    if (mocks.has(url)) return mocks.get(url);
    const module = new vm.SyntheticModule(Object.keys(mock), function () {
      for (const [name, value] of Object.entries(mock)) this.setExport(name, value);
    }, { context, identifier: url });
    mocks.set(url, module);
    return module;
  };
  const sourceModule = (url) => {
    const key = url.href;
    if (modules.has(key)) return modules.get(key);
    const module = new vm.SourceTextModule(fs.readFileSync(url, "utf8"), {
      context,
      identifier: key,
    });
    modules.set(key, module);
    return module;
  };
  const module = sourceModule(entryUrl);
  await module.link((specifier, referencingModule) => {
    const url = specifier === "reze"
      ? specifier
      : new URL(specifier, referencingModule.identifier);
    const mock = specifier === "reze"
      ? imports.reze
      : mockUrls.get(url.href);
    if (mock) return synthetic(String(url), mock);
    assert.ok(specifier.startsWith(".") && String(url.pathname).includes("/addons/bots/"),
      `unexpected import ${specifier}`);
    return sourceModule(url);
  });
  await module.evaluate();
  module.namespace.initBots();
  const tick = (time) => { now = time; emit(handlers, "tick_10hz", { gameTime: time }); return commands.get(1); };
  return { reze, core, players, motor, commands, outcomes, purchases, casts, errors, settings, managed, item,
    loadoutSwitches,
    module: module.namespace, tick,
    native: (name, ev) => emit(native, name, ev),
    emit: (name, ev) => emit(handlers, name, ev),
    reload: () => reloads.forEach((cb) => cb()),
    second(time) { now = time; emit(handlers, "tick_1hz", { gameTime: time }); },
    sight(value) { visible = value; }, held(value) { held = value; }, lasers(value) { lasers = value; },
    afk(id, value) { afkTimes.set(id, value); },
    bosses(value) { activeBosses = value; },
    loadoutProvider(id = 1) { return loadoutProvider ? loadoutProvider(id) : null; },
  };
}

{
  const f = await fixture();
  const position = { x: 60, y: 0, z: 36 };
  f.reze.bots.getProgressionTargets = () => [{
    kind: "breakable", bspIndex: 6, entId: 66, position, label: "progress_door",
  }];
  f.reze.bots.getWorldSnapshot = () => ({
    valid: true, doors: [], vehicles: [], teleports: [], buttons: [],
    breakables: [{
      entId: 66, bspIndex: 6, kind: "obstacle", isBroken: false, triggerOnly: false,
      center: position, absMin: { x: 48, y: -24, z: 0 }, absMax: { x: 72, y: 24, z: 72 },
      targetname: "progress_door",
    }],
  });
  f.reze.bots.planPath = () => ({ valid: false, partial: false, waypoints: [], subGoals: [] });
  const command = f.tick(1);
  assert.equal(command.targetEnt, 66, "breakables retain the entity ID for surface-hit visibility");
  assert.equal(command.fire, true, "nearby breakable barriers are destroyed instead of becoming roam targets");
  assert.equal(f.module.getBotMeta(1).progressionInteractions, 1,
    "a safe-height interaction counts as real progression");
}
{
  const f = await fixture();
  const position = { x: 600, y: 0, z: 36 };
  f.reze.bots.getProgressionTargets = () => [{
    kind: "objective", bspIndex: 112, entId: 70, position, label: "duplicate_objective",
  }];
  f.reze.bots.getWorldSnapshot = () => ({
    valid: true, doors: [], vehicles: [], teleports: [], buttons: [],
    breakables: [{
      entId: 70, bspIndex: 112, kind: "obstacle", isBroken: false, triggerOnly: false,
      center: position, absMin: { x: 588, y: -24, z: 0 }, absMax: { x: 612, y: 24, z: 72 },
      targetname: "duplicate_objective",
    }],
  });
  const command = f.tick(1);
  assert.equal(command.targetEnt, 70,
    "an objective duplicated by a live breakable keeps entity-hit visibility");
  assert.equal(command.fire, true,
    "a visible progression breakable is fired at long range from a safe plank");
  assert.ok(distance(f.players[0].origin, position) < 960);
}
{
  const f = await fixture();
  const position = { x: 300, y: 0, z: 36 };
  f.reze.bots.getProgressionTargets = () => [{
    kind: "breakable", bspIndex: 61, entId: 61, position, label: "visible_progress_door",
  }];
  f.reze.bots.getWorldSnapshot = () => ({
    valid: true, doors: [], vehicles: [], teleports: [], buttons: [],
    breakables: [{
      entId: 61, bspIndex: 61, kind: "obstacle", isBroken: false, triggerOnly: false,
      center: position, absMin: { x: 288, y: -24, z: 0 }, absMax: { x: 312, y: 24, z: 72 },
      targetname: "visible_progress_door",
    }],
  });
  f.reze.bots.planPath = () => ({ valid: false, partial: false, waypoints: [], subGoals: [] });
  const command = f.tick(1);
  assert.equal(command.targetEnt, 61, "visible blockers retain entity-hit visibility");
  assert.equal(command.fire, true);
}
{
  const f = await fixture();
  const position = { x: 700, y: 4, z: 36 };
  f.reze.bots.getProgressionTargets = () => [
    { kind: "breakable", bspIndex: 71, entId: 71, position, label: "blocked_a" },
    { kind: "breakable", bspIndex: 72, entId: 72, position, label: "blocked_b" },
  ];
  f.reze.bots.getWorldSnapshot = () => ({
    valid: true, doors: [], vehicles: [], teleports: [], buttons: [],
    breakables: [
      { entId: 71, bspIndex: 71, kind: "obstacle", isBroken: false, triggerOnly: false,
        center: position, absMin: { x: 688, y: -8, z: 0 }, absMax: { x: 712, y: 16, z: 72 } },
      { entId: 72, bspIndex: 72, kind: "obstacle", isBroken: false, triggerOnly: false,
        center: position, absMin: { x: 688, y: -8, z: 0 }, absMax: { x: 712, y: 16, z: 72 } },
    ],
  });
  f.sight(false);
  f.reze.bots.planPath = (_from, _to, opts) => opts.targetKey === "breakable:72:22,0"
    ? { valid: true, partial: false, totalCost: 700, waypoints: [position],
      waypointKinds: ["walk"], subGoals: [] }
    : { valid: false, partial: false, waypoints: [], subGoals: [] };
  f.tick(1);
  assert.equal(f.module.getBotMeta(1).activeTargetKey, "breakable:72:22,0",
    "same-cell interactions do not alias cached plans");
}
{
  const f = await fixture();
  const position = { x: 60, y: 0, z: 36 };
  f.reze.bots.getProgressionTargets = () => [{
    kind: "breakable", bspIndex: 7, entId: 67, position, label: "occluded_door",
  }];
  f.reze.bots.getWorldSnapshot = () => ({
    valid: true, doors: [], vehicles: [], teleports: [], buttons: [],
    breakables: [{
      entId: 67, bspIndex: 7, kind: "obstacle", isBroken: false, triggerOnly: false,
      center: position, absMin: { x: 48, y: -24, z: 0 }, absMax: { x: 72, y: 24, z: 72 },
      targetname: "occluded_door",
    }],
  });
  f.sight(false);
  f.reze.bots.planPath = () => ({
    valid: true, partial: false, totalCost: 80, waypoints: [{ x: 40, y: 0, z: 36 }],
    waypointKinds: ["walk"], subGoals: [{
      action: "break", position, entId: 67, label: "occluded_door",
    }],
  });
  const command = f.tick(1);
  assert.equal(command.mode, "run_to", "an occluded nearby breakable is approached");
  assert.equal(f.module.getBotMeta(1).activeSubGoal, "break:occluded_door");
}
{
  const f = await fixture();
  const afkHuman = player(2, 2, false);
  afkHuman.origin = { x: 180, y: 0, z: 36 };
  f.players.push(afkHuman);
  f.afk(afkHuman.id, 30);
  const command = f.tick(1);
  assert.notEqual(f.module.getBotMeta(1).activeSubGoal, "follow_ally",
    "bots do not abandon map progression to trail an AFK human");
  assert.notEqual(command.moveGoal?.x, afkHuman.origin.x,
    "the AFK human is not used as a movement target");
}
{
  const f = await fixture();
  const activeHuman = player(2, 2, false);
  activeHuman.origin = { x: 400, y: 0, z: 36 };
  f.players.push(activeHuman);
  f.reze.bots.getProgressionTargets = () => [{
    kind: "objective", bspIndex: 8, position: { x: 1000, y: 0, z: 36 }, label: "exit",
  }];
  f.reze.bots.planPath = (_from, to) => ({
    valid: to.x < 1000,
    partial: to.x >= 1000,
    totalCost: 400,
    waypoints: to.x < 1000 ? [to] : [],
    waypointKinds: to.x < 1000 ? ["walk"] : [],
    subGoals: [],
  });
  f.native("map_start", {});
  const command = f.tick(1);
  assert.notEqual(f.module.getBotMeta(1).activeSubGoal, "follow_ally",
    "bots roam independently when an objective route is temporarily unavailable");
  assert.equal(f.module.getBotMeta(1).activeSubGoal, "roam",
    "bots return to autonomous roaming instead of following an active human");
  assert.notEqual(command.moveGoal?.x, activeHuman.origin.x,
    "active human players are not used as fallback movement targets");
}
{
  const f = await fixture();
  f.players[0].team = 1;
  const human = player(2, 2); human.origin.x = 400; f.players.push(human);
  f.reze.bots.planPath = () => ({ valid: true, partial: false, totalCost: 400,
    waypoints: [{ x: 50, y: 0, z: 84 }, human.origin], waypointKinds: ["jump", "walk"], subGoals: [] });
  const command = f.tick(1);
  assert.equal(command.moveGoal.x, 50, "close jump landing is not skipped before reaching its height");
  assert.equal(command.jump, true, "incoming movement metadata reaches the motor");
}
{
  const f = await fixture();
  const enemy = player(2, 1); enemy.origin.x = 300; f.players.push(enemy);
  f.reze.bots.getWorldSnapshot = () => ({ valid: true, buttons: [], breakables: [], doors: [], teleports: [],
    vehicles: [{ valid: true, isEscapeVehicle: true, reachedDestination: false, hasDeparted: false,
      boardPoint: { x: 500, y: 0, z: 36 }, entId: 40, activators: [],
      safeDeckWorldMin: { x: 450, y: -100, z: 0 }, safeDeckWorldMax: { x: 550, y: 100, z: 80 } }] });
  f.reze.bots.planPath = () => ({ valid: false, partial: false, waypoints: [], subGoals: [] });
  const command = f.tick(1);
  assert.equal(command.hasMoveGoal, false, "combat boarding does not invent a route across an unreachable gap");
  assert.equal(command.fire, true, "missing route still permits visible self-defense");
}
{
  const f = await fixture();
  const enemy = player(2, 1); enemy.origin.x = 300; f.players.push(enemy);
  f.sight(false);
  assert.equal(f.tick(1).fire, false, "no shooting through walls");
  f.sight(true);
  assert.equal(f.tick(2).fire, true, "visible threat is engaged");
  f.native("player_blind", { player: f.players[0], untilTime: 5, alpha: 255 });
  assert.equal(f.tick(3).fire, false, "flash blindness suppresses fire");
  f.emit("round_end", {});
  assert.equal(f.commands.get(1).hasMoveGoal, false, "round end clears commands immediately");
  f.settings.set("bots.enabled", false); f.reload();
  assert.equal(f.managed.length, 0, "disabling native bots removes managed population");
}
{
  const f = await fixture();
  f.players[0].team = 1;
  const human = player(2, 2); human.origin.x = 400; f.players.push(human);
  f.tick(1);
  f.sight(false); human.origin.x = 900;
  const command = f.tick(2);
  assert.equal(command.targetEnt, 0, "remembered enemies are not live entity targets");
  assert.equal(command.moveGoal.x, 400, "pursuit uses last-seen location, not hidden movement");
  assert.equal(command.fire, false);
}
{
  const f = await fixture();
  for (let id = 2; id <= 5; id++) {
    const bot = player(id, 2);
    bot.origin.x = id * 4;
    f.players.push(bot);
    f.managed.push(id);
  }
  f.reze.bots.getProgressionTargets = () => [
    { kind: "objective", bspIndex: 91, position: { x: 900, y: 0, z: 36 }, label: "first" },
    { kind: "objective", bspIndex: 92, position: { x: 1200, y: 0, z: 36 }, label: "second" },
    { kind: "objective", bspIndex: 93, position: { x: 1500, y: 0, z: 36 }, label: "third" },
  ];
  f.reze.bots.planPath = () => ({ valid: false, partial: false, waypoints: [], subGoals: [] });
  f.tick(1);
  const deferred = f.module.getBotMeta(1);
  assert.equal(Object.keys(deferred.blockedTargets).length, 0,
    "planner budget exhaustion is not recorded as objective unreachability");
}
{
  const f = await fixture();
  f.reze.bots.getProgressionTargets = () => [{
    kind: "objective", bspIndex: 103, position: { x: 1200, y: 0, z: 36 }, label: "frontier",
  }];
  f.reze.bots.planPath = () => ({
    valid: true, partial: true, totalCost: 500,
    waypoints: [{ x: 600, y: 0, z: 36 }],
    waypointKinds: ["walk"], waypointNarrow: [false], subGoals: [],
  });
  const command = f.tick(1);
  const meta = f.module.getBotMeta(1);
  assert.equal(command.hasMoveGoal, true, "a partial route is useful when it advances toward progression");
  assert.equal(meta.activeSubGoal, "progress_frontier");
  assert.equal(meta.activeTargetKey, "objective:103:38,0");
  assert.equal(Object.keys(meta.blockedTargets).length, 0,
    "the usable frontier is not marked as unreachable");
}
{
  const f = await fixture();
  f.reze.bots.getProgressionTargets = () => [{
    kind: "objective", bspIndex: 110, position: { x: 1200, y: 0, z: -588 }, label: "bad_pool",
  }];
  f.reze.bots.planPath = () => ({
    valid: true, partial: true, totalCost: 500,
    waypoints: [{ x: 800, y: 0, z: -988 }],
    waypointKinds: ["swim"], waypointNarrow: [false], subGoals: [],
  });
  const command = f.tick(1);
  assert.notEqual(f.module.getBotMeta(1).activeSubGoal, "progress_frontier",
    "a partial frontier in a 400-unit-deeper pool is not accepted as progression");
  assert.notEqual(f.module.getBotMeta(1).activeTargetKey, "objective:110:38,0",
    "the bad pool target is not retained as active progression");
}
{
  const f = await fixture();
  f.reze.bots.getProgressionTargets = () => [{
    kind: "objective", bspIndex: 114, position: { x: 1200, y: 0, z: -588 }, label: "deep_full_route",
  }];
  f.reze.bots.planPath = () => ({
    valid: true, partial: false, totalCost: 500,
    waypoints: [{ x: 400, y: 0, z: -988 }, { x: 1200, y: 0, z: -588 }],
    waypointKinds: ["swim", "walk"], waypointNarrow: [false, false], subGoals: [],
  });
  const command = f.tick(1);
  assert.notEqual(f.module.getBotMeta(1).activeSubGoal, "progress_frontier",
    "a full route through a deeper pool is not accepted");
  assert.equal(f.module.getBotMeta(1).activeTargetKey, "",
    "a never-started bad route does not become active progression");
}
{
  const f = await fixture();
  const target = { x: 1200, y: 0, z: -588 };
  const safe = { x: 800, y: 0, z: -540 };
  f.reze.bots.getProgressionTargets = () => [{
    kind: "objective", bspIndex: 111, position: target, label: "dry_recovery",
  }];
  f.tick(0.1);
  f.players[0].origin.z = -988;
  f.motor.inWater = true;
  f.module.getBotMeta(1).activeTargetKey = "objective:111:38,0";
  f.module.getBotMeta(1).lastDryTargetKey = "objective:111:38,0";
  f.module.getBotMeta(1).lastDryWaypoint = safe;
  f.reze.bots.planPath = () => ({
    valid: true, partial: true, totalCost: 500,
    waypoints: [{ x: 600, y: 0, z: -988 }],
    waypointKinds: ["swim"], waypointNarrow: [false], subGoals: [],
  });
  const command = f.tick(1);
  assert.equal(f.module.getBotMeta(1).activeSubGoal, "recover_dry_route");
  assert.equal(command.mode, "swim");
  assert.equal(command.moveGoal.x, safe.x);
  assert.equal(command.moveGoal.y, safe.y);
  assert.equal(command.moveGoal.z, safe.z);
}
{
  const f = await fixture();
  const target = { x: 1200, y: 0, z: 36 };
  f.reze.bots.getProgressionTargets = () => [{
    kind: "objective", bspIndex: 109, position: target, label: "same_level_gap",
  }];
  f.tick(0.1);
  f.module.getBotMeta(1).activeTargetKey = "objective:109:38,0";
  f.module.getBotMeta(1).lastRouteTargetKey = "objective:109:38,0";
  f.module.getBotMeta(1).lastRouteDirection = { x: 0, y: 1, z: 0 };
  f.reze.bots.planPath = () => ({
    valid: false, partial: false, totalCost: 0,
    waypoints: [], waypointKinds: [], subGoals: [],
  });
  const command = f.tick(1);
  assert.equal(f.module.getBotMeta(1).activeSubGoal, "progress_gap");
  assert.equal(command.mode, "run_to");
  assert.ok(distance(command.moveGoal, f.players[0].origin) <= 256.1,
    "same-level missing graph gaps use bounded local movement");
  assert.equal(command.moveGoal.y, 256,
    "missing graph gaps continue the successful route tangent rather than cutting to the objective");
}
{
  const f = await fixture();
  const target = { x: 1200, y: 0, z: -588 };
  f.reze.bots.getProgressionTargets = () => [{
    kind: "objective", bspIndex: 113, position: target, label: "retention_timeout",
  }];
  f.reze.bots.planPath = () => ({
    valid: true, partial: true, totalCost: 500,
    waypoints: [{ x: 800, y: 0, z: -988 }],
    waypointKinds: ["swim"], waypointNarrow: [false], subGoals: [],
  });
  f.tick(0.1);
  const meta = f.module.getBotMeta(1);
  meta.activeTargetKey = "objective:113:38,0";
  f.tick(1);
  assert.equal(meta.activeSubGoal, "await_progress_route");
  f.tick(10);
  assert.notEqual(meta.activeTargetKey, "objective:113:38,0",
    "an unusable retained target expires instead of holding forever");
}
{
  const f = await fixture();
  f.tick(0.1);
  const meta = f.module.getBotMeta(1);
  meta.waterRouteActive = true;
  meta.navPlan = { waypoints: [], waypointKinds: [], waypointNarrow: [] };
  f.tick(1);
  assert.equal(meta.waterRouteActive, false,
    "leaving dry terrain clears stale water-route state");
}
{
  const f = await fixture();
  f.motor.inWater = true;
  f.players[0].origin.z = -300;
  const target = { x: 1200, y: 0, z: -240 };
  f.reze.bots.getProgressionTargets = () => [{
    kind: "objective", bspIndex: 104, position: target, label: "surface_exit",
  }];
  f.reze.bots.planPath = () => ({
    valid: true, partial: true, totalCost: 500,
    waypoints: [{ x: 600, y: 0, z: -300 }],
    waypointKinds: ["swim"], waypointNarrow: [false], subGoals: [],
  });
  const command = f.tick(1);
  assert.equal(command.mode, "swim");
  assert.deepEqual(command.moveGoal, target,
    "a submerged frontier continues toward the elevated objective");
  assert.equal(f.module.getBotMeta(1).activeSubGoal, "water_exit_frontier");
}
{
  const f = await fixture();
  f.reze.bots.getProgressionTargets = () => [{
    kind: "objective", bspIndex: 106, position: { x: 1200, y: 0, z: 36 }, label: "swim_steps",
  }];
  f.reze.bots.planPath = () => ({
    valid: true, partial: false, totalCost: 500,
    waypoints: [
      { x: 0, y: 0, z: -32 },
      { x: 100, y: 0, z: -24 },
    ],
    waypointKinds: ["swim", "walk"], waypointNarrow: [false, false], subGoals: [],
  });
  f.players[0].origin.z = -64;
  const command = f.tick(1);
  assert.equal(command.moveGoal.x, 100,
    "swim transitions advance once within the bot-body vertical tolerance");
}
{
  const f = await fixture();
  const enemy = player(2, 1); enemy.origin.x = 300; f.players.push(enemy);
  f.players[0].inventory.add("weapon_flashbang"); f.players[0].ammo.set(25, 1);
  let command = f.tick(1);
  assert.equal(command.weaponPref, "grenade");
  f.motor.activeWeaponId = 25;
  command = f.tick(1.3);
  assert.equal(command.fire, true, "pin is held while aligning");
  f.motor.firing = true;
  f.tick(1.6);
  command = f.tick(1.9);
  assert.equal(command.fire, false, "throw releases attack rather than holding indefinitely");
  assert.equal(command.weaponPref, "grenade", "weapon remains selected until actual throw");
  f.native("grenade_throw", { player: f.players[0], grenadeEnt: 99 });
  assert.equal(f.tick(2.2).weaponPref, "primary", "actual throw returns to combat");
}
{
  const f = await fixture();
  f.players[0].origin = { x: 1300, y: 60, z: 36 };
  f.lasers([{ id: 1, curA: { x: -1600, y: 0, z: 8 }, curB: { x: 1600, y: 0, z: 8 },
    velocity: { x: 0, y: 200, z: 0 }, elapsedSec: 1, telegraphSec: 0, active: true }]);
  assert.equal(f.tick(1).jump, true, "predicts beam collision near an endpoint far from midpoint");
}
{
  const f = await fixture();
  for (const id of [2, 3]) { const z = player(id, 1); z.origin.x = 250 + id; f.players.push(z); }
  f.tick(1); f.module.getBotMeta(1).nextBuyAt = 0;
  f.item.limitGlobalRound = 1; f.settings.set("bots.shop.allow_global_limit_items", false); f.reload();
  f.tick(2);
  assert.equal(f.purchases.length, 0, "global-limit opt-out is respected");
  f.item.limitGlobalRound = 0; f.module.getBotMeta(1).nextBuyAt = 0;
  f.tick(3);
  assert.equal(f.purchases.length, 1);
  assert.equal(f.purchases[0].length, 2, "normal purchase path, no free/admin bypass");
  f.held({ materiaType: "heal", radius: 260 }); f.players[0].health = 40;
  f.tick(5); assert.equal(f.casts.length, 1, "healing Materia used when needed");
  f.players[0].health = 100;
  f.tick(7); assert.equal(f.casts.length, 1, "healthy allies do not waste charges");
}
{
  const f = await fixture();
  const real = player(2, 2, false); f.players.push(real);
  f.native("grenade_throw", { player: real, grenadeEnt: 88 });
  f.emit("grenade_effect", { ownerId: 2, grenadeEnt: 88, affectedCount: 0 });
  f.second(8); assert.equal(f.outcomes.length, 0, "missed throws cannot teach grenade spots");
  f.native("grenade_throw", { player: real, grenadeEnt: 89 });
  f.emit("grenade_effect", { ownerId: 2, grenadeEnt: 89, affectedCount: 2 });
  f.second(10); assert.equal(f.outcomes.length, 0, "successful throw still requires survival");
  f.second(15); assert.equal(f.outcomes.length, 1);
  assert.equal(f.outcomes[0][1], "grenade");
}
{
  const f = await fixture();
  const position = { x: 300, y: 0, z: 36 };
  f.reze.bots.getProgressionTargets = () => [{ kind: "button", bspIndex: 5, entId: 64, position, label: "gate" }];
  f.reze.bots.getWorldSnapshot = () => ({ valid: true, doors: [], vehicles: [], teleports: [], breakables: [],
    buttons: [{ bspIndex: 5, entId: 64, method: "shoot", isUsable: true, onCooldown: false }] });
  const command = f.tick(1);
  assert.equal(command.fire, true, "damage-activated buttons are shot, not repeatedly used");
  assert.equal(command.targetEnt, 64);
}
{
  const f = await fixture();
  f.players.push(player(2, 2));
  f.managed.push(2);
  f.module.setExternalControl(1, true);
  f.settings.set("bots.fill.target_total", 1);
  f.reload();
  f.second(2);
  assert.equal(f.managed.includes(1), true, "externally controlled bot must not be kicked by quota");
  assert.equal(f.managed.includes(2), false, "unprotected quota bot is removed when over target_total");
}
{
  const f = await fixture();
  f.tick(0.1);
  f.module.getBotMeta(1).tier = "casual";
  const enemy = player(2, 1);
  enemy.origin.x = 300;
  enemy.flags = 0;
  enemy.velocity.z = 120;
  const elevatedHuman = player(3, 2, false);
  elevatedHuman.origin = { x: 450, y: 0, z: 180 };
  f.players.push(enemy, elevatedHuman);
  assert.equal(f.tick(1).fire, false, "all skill tiers honor anti-boost safety");
}
{
  const f = await fixture();
  f.tick(0.1);
  f.module.getBotMeta(1).humanArch = "defender";
  f.reze.bots.getProgressionTargets = () => [{
    kind: "objective", bspIndex: 1, position: { x: 1500, y: 0, z: 36 }, label: "escape",
    isEscape: true,
  }];
  f.reze.bots.getWorldSnapshot = () => ({
    valid: true, buttons: [], doors: [], vehicles: [], teleports: [],
    breakables: [{
      entId: 41, bspIndex: 4, kind: "denial_bridge", isBroken: false, triggerOnly: false,
      center: { x: 500, y: 0, z: 36 },
      absMin: { x: 450, y: -100, z: 0 }, absMax: { x: 550, y: 100, z: 80 },
      targetname: "bridge",
    }],
  });
  for (let id = 2; id <= 12; id++) {
    const h = player(id, 2);
    h.origin.x = 1000 + id;
    f.players.push(h);
  }
  const zombie = player(20, 1);
  zombie.origin.x = 950;
  f.players.push(zombie);
  f.reze.bots.planPath = (from, to) => ({
    valid: true, partial: false,
    totalCost: from.x >= 450 && from.x <= 550 ? 800 : 100,
    waypoints: [to], waypointKinds: ["walk"], subGoals: [],
  });
  f.tick(1);
  assert.notEqual(f.module.getBotMeta(1).activeSubGoal, "deny:bridge",
    "large crews are assessed within the query budget");
  const command = f.tick(2);
  assert.equal(command.fire, true, "bridge denial completes over bounded planner ticks");
  assert.equal(f.module.getBotMeta(1).activeSubGoal, "deny:bridge");
}
{
  const f = await fixture();
  assert.notEqual(f.loadoutProvider().primaryKeys[0], "awp", "ordinary rounds keep archetype loadouts");
  f.bosses([{ state: "active", entId: 80, curHp: 5000 }]);
  assert.equal(f.loadoutProvider().primaryKeys[0], "awp", "boss spawn selects long-range damage");
  f.tick(1);
  assert.equal(f.loadoutSwitches.at(-1)[1][0], "awp", "active boss stages switch the existing bot loadout");
  f.bosses([]);
  f.tick(2);
  assert.notEqual(f.loadoutSwitches.at(-1)[1][0], "awp", "boss completion restores the archetype loadout");
}
{
  const f = await fixture();
  f.tick(0.1);
  for (const id of [2, 3]) {
    const z = player(id, 1);
    z.origin.x = 300 + id;
    f.players.push(z);
  }
  f.players[0].armor = 10;
  f.module.getBotMeta(1).nextBuyAt = 0;
  f.tick(1);
  assert.equal(f.purchases.at(-1)[1], "anti_armor", "shop utility prioritizes missing infection armor");
  f.held({ materiaType: "heal", radius: 260 });
  f.players[0].health = 68;
  f.module.getBotMeta(1).nextMateriaAt = 0;
  f.tick(2);
  assert.equal(f.casts.length, 0, "heal Materia respects the 65% threshold");
}
{
  const f = await fixture(16);
  for (let id = 2; id <= 6; id++) {
    const bot = player(id, 2);
    f.players.push(bot);
    f.managed.push(id);
  }
  f.tick(1);
  assert.equal(f.commands.size, 1,
    "scaled runtimes start with one bot planner decision per callback");
  const plannedId = f.commands.keys().next().value;
  const firstCommandAt = f.module.getBotMeta(plannedId).lastCommandAt;
  f.tick(2);
  assert.equal(f.module.getBotMeta(plannedId).lastCommandAt, 2,
    "waiting bots renew cached commands before the native TTL expires");
  assert.notEqual(f.module.getBotMeta(plannedId).lastCommandAt, firstCommandAt);
}
{
  const f = await fixture();
  f.reze.bots.getProgressionTargets = () => [{
    kind: "objective", bspIndex: 107, position: { x: 1200, y: 0, z: 36 }, label: "escape_run",
  }];
  f.tick(0.1);
  const enemy = player(2, 1); enemy.origin.x = 700; f.players.push(enemy);
  const command = f.tick(1);
  assert.equal(command.hasMoveGoal, true,
    "a distant zombie does not preempt traversal progression");
  assert.notEqual(f.module.getBotMeta(1).activeSubGoal, "backpedal_nav");
}
{
  const f = await fixture();
  f.reze.bots.getProgressionTargets = () => [{
    kind: "objective", bspIndex: 108, position: { x: 1200, y: 0, z: 36 }, label: "leader_route",
  }];
  const leader = player(2, 2);
  leader.origin.x = 900;
  f.players.push(leader);
  f.managed.push(2);
  f.tick(0.1);
  const targetKey = "objective:108:38,0";
  f.module.getBotMeta(1).activeTargetKey = targetKey;
  f.module.getBotMeta(2).activeTargetKey = targetKey;
  f.reze.bots.planPath = (_from, to) => ({
    valid: true, partial: true, totalCost: 300,
    waypoints: [to], waypointKinds: ["walk"], waypointNarrow: [false], subGoals: [],
  });
  f.tick(1);
  assert.ok(
    f.module.getBotMeta(1).activeSubGoal === "follow_progress:2" ||
      f.module.getBotMeta(1).activeSubGoal === "follow_safe_anchor",
    "lagging bots inherit an advanced teammate or its shared safe anchor",
  );
  assert.equal(f.commands.get(1).moveGoal.x, 900,
    "lagging bots inherit a materially advanced bot's proven route");

  const fallen = player(3, 2);
  fallen.origin = { x: 1150, y: 0, z: -900 };
  f.players.push(fallen);
  f.managed.push(3);
  f.tick(1.5);
  f.module.getBotMeta(1).activeTargetKey = targetKey;
  f.module.getBotMeta(3).activeTargetKey = targetKey;
  f.tick(2);
  assert.notEqual(f.module.getBotMeta(1).activeSubGoal, "follow_progress:3",
    "a vertically displaced bot is not treated as a progression leader");

  f.reze.bots.getProgressionTargets = () => [
    { kind: "objective", bspIndex: 108, position: { x: 1200, y: 0, z: 36 }, label: "leader_route" },
    { kind: "breakable", bspIndex: 1081, position: { x: 1400, y: 0, z: 36 }, label: "next_stage" },
  ];
  f.module.getBotMeta(2).activeTargetKey = "breakable:1081:44,0";
  f.tick(3);
  assert.ok(
    f.module.getBotMeta(1).activeSubGoal === "follow_progress:2" ||
      f.module.getBotMeta(1).activeSubGoal === "follow_safe_anchor",
    "a lagging bot follows a teammate or safe anchor that already advanced to a later route",
  );
}
{
  const f = await fixture();
  for (const id of [2, 3]) {
    const bot = player(id, 2);
    bot.origin.x = id * 2;
    f.players.push(bot);
    f.managed.push(id);
  }
  f.reze.bots.getProgressionTargets = () => [{
    kind: "objective", bspIndex: 101, position: { x: 800, y: 0, z: 36 }, label: "narrow_exit",
  }];
  f.reze.bots.planPath = (_from, to) => ({
    valid: true, partial: false, totalCost: 400,
    waypoints: [{ x: 120, y: 0, z: 36 }, to],
    waypointKinds: ["walk", "walk"],
    waypointNarrow: [true, true],
    subGoals: [],
  });
  f.native("map_start", {});
  f.tick(1);
  for (const id of [1, 2, 3]) {
    assert.equal(f.commands.get(id).hasMoveGoal, true, "collisionless bots all continue across narrow terrain");
    assert.equal(f.commands.get(id).narrowTraversal, true,
    "narrow path metadata reaches the native motor as an explicit command");
  }
  assert.equal(f.module.getBotMeta(2).narrowLeader, 2);
}
{
  const f = await fixture();
  f.tick(0.1);
  const meta = f.module.getBotMeta(1);
  meta.navPlan = {
    waypoints: [{ x: 120, y: 0, z: 36 }],
    waypointKinds: ["walk"], waypointNarrow: [true],
  };
  meta.navWpIdx = 0;
  meta.lastCommand = { mode: "hold", hasMoveGoal: false };
  f.tick(1);
  assert.equal(meta.narrowSegment, "");
}
{
  const f = await fixture();
  f.reze.bots.getProgressionTargets = () => [{
    kind: "objective", bspIndex: 102, position: { x: 900, y: 0, z: 36 }, label: "ordinary_route",
  }];
  let plans = 0;
  f.reze.bots.planPath = (_from, to) => {
    plans += 1;
    return {
      valid: true, partial: false, totalCost: 300,
      waypoints: [to], waypointKinds: ["walk"], subGoals: [],
    };
  };
  f.native("map_start", {});
  f.tick(1);
  const before = plans;
  f.motor.stuckTime = 2.1;
  f.tick(2.2);
  const meta = f.module.getBotMeta(1);
  assert.ok(plans > before, "ordinary stuck progress clears and replans the route near two seconds");
  assert.equal(Object.keys(meta.blockedTargets).length, 0,
    "a locally stuck route does not immediately mark the objective unreachable");
  assert.equal(meta.activeTargetKey, "objective:102:28,0",
    "ordinary-route recovery retains the active objective");
  assert.ok(meta.lastRouteReplanAt >= 2.2 - 1e-9, "recovery records the route replanning diagnostic");
}
console.log("PASS: perception, lifecycle, safety, navigation, loadouts, economy, Materia and learning");

import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const entryUrl = new URL("../native/scripts/addons/boss_ai.js", import.meta.url);

async function createBossAiFixture({
  players = [],
  arenaRadius = 573,
  bossOrigin = { x: -2807, y: -2176, z: -824 },
  editingIds = new Set(),
  abilityBehavior = () => ({ movementLocked: false }),
} = {}) {
  let gameTime = 100;
  let motorCmd = null;
  const abilitiesCalledWith = [];

  const bossEnt = {
    id: 90,
    valid: true,
    origin: { ...bossOrigin },
    angles: { x: 0, y: 0, z: 0 },
    setAnim() {},
    setRendering() {},
  };

  const normalizedPlayers = players.map((p) => ({
    screenFade() {},
    screenShake() {},
    ...p,
  }));

  const reze = {
    server: {
      get gameTime() { return gameTime; },
      maxPlayers: 32,
    },
    players: {
      alive: () => normalizedPlayers.filter((p) => p.connected && p.alive),
      byId: (id) => normalizedPlayers.find((p) => p.id === id) || null,
    },
    entities: {
      byId: (id) => (id === 90 ? bossEnt : null),
      traceLine: () => ({ fraction: 1.0, startSolid: false, allSolid: false, hitEnt: 0 }),
    },
    vec: {
      distance: (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z),
      length: (v) => Math.hypot(v?.x || 0, v?.y || 0, v?.z || 0),
    },
    fx: {
      tempSprite() {},
      beamPoints() {},
      beamCylinder() {},
      dlight() {},
      sparks() {},
    },
    sound: { emitAt() {} },
    bossMotor: {
      register() { return true; },
      unregister() {},
      clear() {},
      setCommand: (_id, cmd) => { motorCmd = cmd; },
      getState: () => ({ active: true, floorZ: bossOrigin.z - 8, yaw: 0, speed2D: 120, wallBlocked: false }),
      pushNearby() {},
    },
  };

  const cfg = {
    get: (_k, def) => def,
  };
  const core = {
    isHuman: (id) => {
      const p = normalizedPlayers.find((pl) => pl.id === id);
      return p ? p.team === 2 : false;
    },
  };
  const zoneEditor = {
    isEditing: (id) => editingIds.has(id),
  };
  const objectives = {
    computePatrolSteering: (_boss, _orig, target) => ({
      goalX: target?.origin?.x ?? bossOrigin.x,
      goalY: target?.origin?.y ?? bossOrigin.y,
      leashCenterX: bossOrigin.x,
      leashCenterY: bossOrigin.y,
      leashRadius: arenaRadius,
      moving: Boolean(target),
    }),
  };

  const mocks = new Map([
    [new URL("../core/config.js", entryUrl).href, cfg],
    [new URL("../core/engine.js", entryUrl).href, core],
    [new URL("../modules/zone_editor.js", entryUrl).href, zoneEditor],
    [new URL("../addons/boss_objectives.js", entryUrl).href, objectives],
  ]);

  const context = vm.createContext({ console, Math });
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
  const bossAi = source.namespace;

  const boss = {
    entId: 90,
    presetKey: "gargantua",
    preset: {
      name: "Gargantua",
      mins: { x: -40, y: -40, z: 0 },
      maxs: { x: 40, y: 40, z: 128 },
      hoverZ: 0,
      seq: { idle: 2, walk: 4, run: 5, attack: 8, die: 14, stomp: 9, cast: 6, enrage: 7, flinch: 12 },
      meleeRange: 115,
      meleeDamage: 28,
      meleeKnockback: 420,
      color: { r: 255, g: 90, b: 30 },
    },
    origin: { ...bossOrigin },
    floorZ: bossOrigin.z - 8,
    arenaRadius,
    baseHp: 6000,
    curHp: 6000,
    maxHp: 6000,
    moveSpeed: 175,
    baseMoveSpeed: 175,
    enraged: false,
    testMode: false,
    patrolMode: "arena",
    waypoints: [],
    structures: [],
    gate: null,
  };

  bossAi.initBossAiState(boss, gameTime, null);
  const ctx = {
    abilities: {
      tickBossAbilities: (b, tgt, now, opts) => {
        abilitiesCalledWith.push({ targetId: tgt?.id || 0, now, opts });
        return abilityBehavior(now, tgt);
      },
    },
    sounds: {},
    sprShockwave: 0,
    fallbackSound: "",
  };

  return {
    bossAi,
    boss,
    ctx,
    abilitiesCalledWith,
    getMotorCmd: () => motorCmd,
    setGameTime: (t) => { gameTime = t; },
  };
}

{
  // 1. Boss targets human bots too and rolls across multiple targets despite human DPS threat
  const players = [
    { id: 1, connected: true, alive: true, bot: false, hltv: false, team: 2, origin: { x: -2600, y: -2176, z: -824 }, velocity: { x: 0, y: 0, z: 0 } },
    { id: 2, connected: true, alive: true, bot: true, hltv: false, team: 2, origin: { x: -2980, y: -2176, z: -824 }, velocity: { x: 0, y: 0, z: 0 } },
    { id: 3, connected: true, alive: true, bot: true, hltv: false, team: 2, origin: { x: -2807, y: -1960, z: -824 }, velocity: { x: 0, y: 0, z: 0 } },
    { id: 4, connected: true, alive: true, bot: true, hltv: false, team: 2, origin: { x: -2807, y: -2390, z: -824 }, velocity: { x: 0, y: 0, z: 0 } },
  ];
  const f = await createBossAiFixture({ players });

  // Heavy human damage + modest bot damage
  f.bossAi.onBossDamagedAi(f.boss, 1, 3000, 100);
  f.bossAi.onBossDamagedAi(f.boss, 2, 44, 100);
  f.bossAi.onBossDamagedAi(f.boss, 3, 44, 100);
  f.bossAi.onBossDamagedAi(f.boss, 4, 44, 100);

  const seenTargets = new Set();
  const seenBots = new Set();
  for (let i = 0; i < 12; i++) {
    const t = 103 + i * 6;
    f.setGameTime(t);
    f.bossAi.tickBossAi(f.boss, t, f.ctx);
    const snap = f.bossAi.getBossAiSnapshot(f.boss.entId);
    assert.ok(snap.targetId >= 1 && snap.targetId <= 4, `expected valid target, got ${snap.targetId}`);
    seenTargets.add(snap.targetId);
    if (snap.targetId >= 2) seenBots.add(snap.targetId);
  }
  assert.ok(seenBots.size >= 1, `boss must target human bots too, saw: ${[...seenTargets]}`);
  assert.ok(seenTargets.size >= 3, `boss must roll across multiple targets, saw only: ${[...seenTargets]}`);
}

{
  // 2. Boss switches targets on focus expiry and right after an ability cast completes
  let lockAbility = false;
  const players = [
    { id: 1, connected: true, alive: true, bot: false, hltv: false, team: 2, origin: { x: -2550, y: -2176, z: -824 }, velocity: { x: 0, y: 0, z: 0 } },
    { id: 2, connected: true, alive: true, bot: true, hltv: false, team: 2, origin: { x: -3050, y: -2176, z: -824 }, velocity: { x: 0, y: 0, z: 0 } },
  ];
  const f = await createBossAiFixture({
    players,
    abilityBehavior: () => ({ movementLocked: lockAbility }),
  });

  // Initial tick enters engage after spawn_intro (now=103)
  f.setGameTime(103);
  f.bossAi.tickBossAi(f.boss, 103, f.ctx);
  const firstId = f.bossAi.getBossAiSnapshot(f.boss.entId).targetId;
  assert.ok(firstId === 1 || firstId === 2, "initial target picked");

  // Expire focus window -> must roll to the other eligible target
  f.setGameTime(110);
  f.bossAi.tickBossAi(f.boss, 110, f.ctx);
  const secondId = f.bossAi.getBossAiSnapshot(f.boss.entId).targetId;
  assert.notEqual(secondId, firstId, "focus expiry rolls to another target");

  // Cast an ability (locked), then finish it -> next tick immediately rolls to another target even before 3.5s
  lockAbility = true;
  f.setGameTime(111);
  f.bossAi.tickBossAi(f.boss, 111, f.ctx);
  lockAbility = false;
  f.setGameTime(111.5);
  f.bossAi.tickBossAi(f.boss, 111.5, f.ctx);
  f.setGameTime(111.6);
  f.bossAi.tickBossAi(f.boss, 111.6, f.ctx);
  const afterCastId = f.bossAi.getBossAiSnapshot(f.boss.entId).targetId;
  assert.notEqual(afterCastId, secondId, "post-ability transition rolls to another target");
}

{
  // 3. Boss ignores zombies, dead players, HLTV, and zone editors
  const players = [
    { id: 1, connected: true, alive: true, bot: true, hltv: false, team: 1, origin: { x: -2800, y: -2176, z: -824 } }, // zombie
    { id: 2, connected: true, alive: false, bot: false, hltv: false, team: 2, origin: { x: -2800, y: -2176, z: -824 } }, // dead human
    { id: 3, connected: true, alive: true, bot: false, hltv: true, team: 2, origin: { x: -2800, y: -2176, z: -824 } }, // hltv
    { id: 4, connected: true, alive: true, bot: false, hltv: false, team: 2, origin: { x: -2800, y: -2176, z: -824 } }, // editor
    { id: 5, connected: true, alive: true, bot: true, hltv: false, team: 2, origin: { x: -2950, y: -2176, z: -824 } }, // valid human bot
  ];
  const f = await createBossAiFixture({ players, editingIds: new Set([4]) });
  f.setGameTime(104);
  f.bossAi.tickBossAi(f.boss, 104, f.ctx);
  const snap = f.bossAi.getBossAiSnapshot(f.boss.entId);
  assert.equal(snap.targetId, 5, "only alive non-editing human bot is targeted");
}

{
  // 4. check_win_conditions cancels vanilla Game_Commencing during active/warmup/countdown even when gameStarted=false
  const engineUrl = new URL("../native/scripts/core/engine.js", import.meta.url);
  const rezeHandlers = new Map();
  let gameStarted = false;
  const rezeCoreMock = {
    CsTeam: { Unassigned: 0, Terrorist: 1, CT: 2, Spectator: 3 },
    WinStatus: { None: 0, CTs: 1, Terrorists: 2, Draw: 3 },
    ArmorType: { None: 0, Kevlar: 1, VestHelm: 2 },
    GiveType: { Append: 0, Replace: 1, DropAndReplace: 2 },
    server: {
      get gameStarted() { return gameStarted; },
      gameTime: 100,
      setCvarFloat() {},
      setCvarString() {},
      precacheSound() {},
      endRound() { return true; },
      print() {},
      log() {},
    },
    players: {
      all: () => [],
      alive: () => [],
      byId: () => null,
    },
    bsp: { getEntities: () => [], getMapData: () => null },
    entities: { findByClass: () => [] },
    hud: { chat() {}, dhud() {}, centerText() {} },
    sound: { sendAudio() {}, emit() {} },
    state: { get: () => null, set() {}, del() {} },
    on: (name, cb) => {
      if (!rezeHandlers.has(name)) rezeHandlers.set(name, []);
      rezeHandlers.get(name).push(cb);
    },
    registerCommand() {},
  };
  const cfgCoreMock = {
    loadConfig() {},
    reloadConfig() {},
    get: (_k, def) => def,
    getRevision: () => 1,
    onReload() {},
  };
  const ctx = vm.createContext({ console, Math });
  const mods = new Map();
  const syn = (url, ex) => {
    if (mods.has(url)) return mods.get(url);
    const m = new vm.SyntheticModule(Object.keys(ex), function () {
      for (const [k, v] of Object.entries(ex)) this.setExport(k, v);
    }, { context: ctx, identifier: url });
    mods.set(url, m);
    return m;
  };
  const coreMod = new vm.SourceTextModule(fs.readFileSync(engineUrl, "utf8"), { context: ctx, identifier: engineUrl.href });
  await coreMod.link((spec, ref) => {
    if (spec === "reze") return syn("reze", rezeCoreMock);
    const u = new URL(spec, ref.identifier);
    if (mods.has(u.href)) return mods.get(u.href);
    if (u.href === new URL("../core/config.js", engineUrl).href) return syn(u.href, cfgCoreMock);
    const m = new vm.SourceTextModule(fs.readFileSync(u, "utf8"), { context: ctx, identifier: u.href });
    mods.set(u.href, m);
    return m;
  });
  await coreMod.evaluate();
  const engine = coreMod.namespace;
  engine.initCore();

  const fireCheckWin = () => {
    const ev = { cancelled: false, cancel() { this.cancelled = true; } };
    for (const cb of rezeHandlers.get("check_win_conditions") || []) cb(ev);
    return ev.cancelled;
  };

  // In WAITING with gameStarted=false, vanilla Game_Commencing is allowed
  assert.equal(fireCheckWin(), false, "WAITING allows initial Game_Commencing");

  // Transition through COUNTDOWN -> ACTIVE (with gameStarted still false) -> must cancel
  for (const cb of rezeHandlers.get("round_start_pre") || []) cb({ completeReset: false });
  rezeCoreMock.players.all = () => [
    { id: 1, connected: true, alive: true, team: 2, origin: { x: 0, y: 0, z: 0 }, viewAngles: { x: 0, y: 0, z: 0 }, removeAllItems() {}, giveItem() {}, setArmor() {}, setTeam() {}, resetMaxSpeed() {} },
    { id: 2, connected: true, alive: true, team: 2, origin: { x: 10, y: 0, z: 0 }, viewAngles: { x: 0, y: 0, z: 0 }, removeAllItems() {}, giveItem() {}, setArmor() {}, setTeam() {}, resetMaxSpeed() {} },
  ];
  for (const cb of rezeHandlers.get("round_start") || []) cb({ completeReset: false });
  assert.equal(engine.getState(), engine.State.WARMUP);
  assert.equal(fireCheckWin(), true, "WARMUP blocks vanilla CheckWinConditions even if gameStarted=false");

  // Jump directly into ACTIVE via countdown expiration path: warmup_seconds=0 style round_start
  const stateUrl = new URL("../native/scripts/core/engine/state.js", import.meta.url).href;
  const stateNs = mods.get(stateUrl).namespace;
  stateNs.setGameState(engine.State.ACTIVE);
  assert.equal(fireCheckWin(), true, "ACTIVE blocks vanilla CheckWinConditions/Game_Commencing on player death even if gameStarted=false");
}

console.log("PASS: Boss AI targeting");

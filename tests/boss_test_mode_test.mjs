import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const bossesUrl = new URL("../native/scripts/addons/bosses.js", import.meta.url);
const bossObjectivesUrl = new URL("../native/scripts/addons/boss_objectives.js", import.meta.url);
const rpgUrl = new URL("../native/scripts/addons/rpg.js", import.meta.url);

function createEventBus() {
  const map = new Map();
  return {
    on(event, fn) {
      let list = map.get(event);
      if (!list) {
        list = [];
        map.set(event, list);
      }
      list.push(fn);
      return () => {
        const idx = list.indexOf(fn);
        if (idx >= 0) list.splice(idx, 1);
      };
    },
    emit(event, payload = {}) {
      const list = map.get(event);
      if (!list) return payload;
      for (const fn of list.slice()) fn(payload);
      return payload;
    },
    count(event) {
      return (map.get(event) || []).length;
    },
    total() {
      let n = 0;
      for (const list of map.values()) n += list.length;
      return n;
    },
  };
}

async function createFixture({ mockObjectives = true } = {}) {
  const rezeBus = createEventBus();
  const coreBus = createEventBus();
  const reloadListeners = new Set();

  let nowMs = 1_000_000;
  let gameTime = 100;
  let nextEntId = 200;
  let nextTimerId = 1;
  const timers = new Map();
  const ents = new Map();
  const files = new Map();
  const deletedFiles = [];
  const commands = new Map();
  const econCredits = [];
  const econXp = [];
  const emittedEvents = [];
  const savedProfiles = [];
  const fxCalls = { sparks: 0, dlight: 0, beamCylinder: 0, soundEmitAt: 0 };
  const abCalls = { cleaned: [], cleanedAll: 0 };
  const aiCalls = { init: 0, dying: 0, cleaned: [], cleanedAll: 0 };
  const objCalls = { activated: 0, defeated: 0, released: [], releasedAll: 0 };
  const hudProviders = [];
  let shopSpProvider = undefined;

  const players = [
    {
      id: 1,
      name: "Alice",
      ip: "127.0.0.1",
      connected: true,
      alive: true,
      bot: false,
      hltv: false,
      team: 1,
      health: 100,
      maxHealth: 100,
      origin: { x: 100, y: 0, z: 0 },
      viewOfs: { x: 0, y: 0, z: 16 },
      viewAngles: { x: 0, y: 0, z: 0 },
      chat() {},
      showMenu() {},
      showMotd() {},
    },
    {
      id: 2,
      name: "Bob",
      ip: "127.0.0.1",
      connected: true,
      alive: true,
      bot: false,
      hltv: false,
      team: 1,
      health: 100,
      maxHealth: 100,
      origin: { x: 140, y: 0, z: 0 },
      viewOfs: { x: 0, y: 0, z: 16 },
      viewAngles: { x: 0, y: 0, z: 0 },
      chat() {},
      showMenu() {},
      showMotd() {},
    },
  ];

  const makeProfile = (id, name) => ({
    profileId: `p_${id}`,
    lastName: name,
    playtimeSec: 0,
    economy: { credits: 0, xp: 0, level: 5 },
    career: { bossDamage: 0, bossKills: 0, bossKillsByPreset: {} },
    rpg: { humanAllocated: [], zombieAllocated: [], bonusSpHuman: 0, bonusSpZombie: 0 },
    featsUnlocked: [],
  });
  const profileMap = new Map([
    [1, makeProfile(1, "Alice")],
    [2, makeProfile(2, "Bob")],
  ]);

  const dateProxy = new Proxy(Date, {
    get(target, prop, receiver) {
      if (prop === "now") return () => nowMs;
      return Reflect.get(target, prop, receiver);
    },
  });

  const reze = {
    server: {
      get gameTime() { return gameTime; },
      mapName: "ze_test",
      maxPlayers: 32,
      print() {},
      error(msg) { throw new Error(`unexpected reze.server.error: ${msg}`); },
      precacheModel: () => 42,
      precacheSound: (p) => p,
      fileExists: () => true,
      getCvarString: () => "",
      randomHex: (n) => "a".repeat(n * 2),
      sha256: (s) => String(s).slice(0, 64).padEnd(64, "0"),
      readFile: (p) => (files.has(p) ? files.get(p) : null),
      writeFileAtomic: (p, data) => { files.set(p, String(data)); return true; },
      deleteFile: (p) => { deletedFiles.push(p); files.delete(p); return true; },
      listDir: (dir) => {
        const prefix = dir.endsWith("/") ? dir : `${dir}/`;
        const names = new Set();
        for (const key of files.keys()) {
          if (!key.startsWith(prefix)) continue;
          const rest = key.slice(prefix.length);
          if (!rest.includes("/")) names.add(rest);
        }
        return [...names];
      },
    },
    players: {
      all: () => players,
      alive: () => players.filter((p) => p.connected && p.alive),
      byId: (id) => players.find((p) => p.id === id) || null,
    },
    entities: {
      byId: (id) => ents.get(id) || null,
      createBoss: (opts) => {
        const id = nextEntId++;
        const ent = {
          id,
          valid: true,
          origin: { ...opts.origin },
          velocity: { x: 0, y: 0, z: 0 },
          setAnim() {},
          setRendering() {},
          remove() { this.valid = false; ents.delete(id); },
        };
        ents.set(id, ent);
        return ent;
      },
      destroyBoss: (id) => {
        const ent = ents.get(id);
        if (ent) { ent.valid = false; ents.delete(id); }
      },
      createTriggerBox: () => ({ id: nextEntId++, valid: true, remove() {} }),
      traceLine: (_a, b) => ({ fraction: 0.5, startSolid: false, allSolid: false, endPos: { ...b, z: 0 } }),
      traceHull: () => ({ fraction: 1.0, startSolid: false, allSolid: false }),
    },
    vec: { distance: (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z) },
    fx: {
      sparks: () => { fxCalls.sparks++; },
      dlight: () => { fxCalls.dlight++; },
      beamCylinder: () => { fxCalls.beamCylinder++; },
      beamPointsTo() {},
    },
    sound: { emitAt: () => { fxCalls.soundEmitAt++; } },
    worldUi: { precache() {}, recordBossDamage() {}, setBossBar() {}, removeBossBar() {}, clear() {} },
    perf: { begin: () => 0, end() {} },
    setTimeout: (fn, ms) => {
      const id = nextTimerId++;
      timers.set(id, { fn, ms });
      return id;
    },
    clearTimer: (id) => { timers.delete(id); },
    on: (ev, fn) => rezeBus.on(ev, fn),
    registerCommand: (name, fn) => { commands.set(name, (commands.get(name) || 0) + 1); void fn; },
  };

  const cfg = {
    get: (key, def) => {
      const map = {
        "bosses.enabled": true,
        "bosses.hit_zombies": false,
        "bosses.kill_reward_ap": 25,
        "bosses.kill_reward_xp": 60,
        "bosses.top_damager_bonus_ap": 10,
        "bosses.top_damager_bonus_xp": 20,
        "rpg.enabled": true,
        "rpg.web.enabled": true,
        "rpg.web.base_url": "http://127.0.0.1:8080",
      };
      return key in map ? map[key] : def;
    },
    onReload: (fn) => {
      reloadListeners.add(fn);
      return () => { reloadListeners.delete(fn); };
    },
  };

  const core = {
    State: { WAITING: 0, ACTIVE: 3 },
    Team: { HUMAN: 1, ZOMBIE: 2 },
    WinReason: { HUMANS_ESCAPED: 1 },
    HumanReason: { SPAWN: 0 },
    getState: () => 3,
    isHuman: (id) => players.some((p) => p.id === id && p.team === 1),
    isZombie: (id) => players.some((p) => p.id === id && p.team === 2),
    getTeam: (id) => (players.find((p) => p.id === id)?.team ?? 0),
    on: (ev, fn) => coreBus.on(ev, fn),
    emit: (ev, payload = {}) => {
      emittedEvents.push({ event: ev, payload });
      return coreBus.emit(ev, payload);
    },
  };

  const econ = {
    addCredits: (pid, amount, reason, flag) => { econCredits.push({ pid, amount, reason, flag }); },
    addXp: (pid, amount, reason) => { econXp.push({ pid, amount, reason }); },
    getNextLevelXp: () => 100,
  };

  const hud = {
    BannerPriority: { OBJECTIVE: 1, SURVIVAL: 2 },
    showBanner() {},
    registerBossSummaryProvider: (fn) => { hudProviders.push(fn); },
  };
  const admin = { isAdmin: () => true };
  const zoneEditor = {
    registerZoneType() {},
    getRegisteredZoneTypes: () => ["boss"],
    loadZones: () => [],
    isEditing: () => false,
    enterEditor: () => true,
  };
  const director = { startDefend() {} };
  const i18n = { t: (_id, key) => key, broadcastChat() {} };
  const classes = { Stat: { SPEED: 1, KNOCKBACK_TAKEN: 2 }, addModifier() {}, clearModifiers() {} };
  const shop = { setRpgSpProvider: (fn) => { shopSpProvider = fn; } };
  const profiles = {
    getProfile: (id) => profileMap.get(id) || null,
    getLoadedProfile: (id) => profileMap.get(id) || null,
    saveProfileNow: (p) => { savedProfiles.push(p.profileId); },
    isProfileLocked: () => false,
    getLeaderboard: () => [],
  };
  const abilities = {
    PRESET_ABILITIES: {},
    ABILITY_KEYS: [],
    initBossAbilities() {},
    onBossEnrageCheck() {},
    cleanupBossAbilities: (id) => { abCalls.cleaned.push(id); },
    cleanupAllBossAbilities: () => { abCalls.cleanedAll++; },
    triggerBossAbility: () => false,
    getBossAbilityState: () => null,
    registerBossAbility() {},
    getAbilityKeys: () => [],
  };
  const bossAi = {
    initBossAiState: () => { aiCalls.init++; },
    onBossDamagedAi() {},
    onBossDyingAi: () => { aiCalls.dying++; },
    cleanupBossAiState: (id) => { aiCalls.cleaned.push(id); },
    cleanupAllBossAiStates: () => { aiCalls.cleanedAll++; },
    tickBossAi() {},
    getBossAiSnapshot: () => null,
  };
  const objectives = {
    initBossObjectives() {},
    normalizePatrolMode: (v) => v || "arena",
    normalizeWaypoints: (v) => (Array.isArray(v) ? v : []),
    normalizeGate: (v) => v || null,
    normalizeStructures: (v) => (Array.isArray(v) ? v : []),
    normalizeTeleportPoint: (v) => v || null,
    activateBossObjectives: () => { objCalls.activated++; },
    onBossDefeatedObjectives: () => { objCalls.defeated++; },
    releaseBossObjectives: (id) => { objCalls.released.push(id); },
    releaseAllBossObjectives: () => { objCalls.releasedAll++; },
    isEscapeLockedByBoss: () => false,
    getActiveBossLockCount: () => 0,
    getActiveBossStructureCount: () => 0,
    getHeldTriggerCount: () => 0,
    syncHoldZones() {},
    renderObjectivesWireframe() {},
    getBossObjectivesMenuItems: () => [],
    handleBossObjectivesMenuAction() {},
    renderObjectivesDraftOverlay() {},
  };

  const mocks = new Map([
    [new URL("../native/scripts/core/config.js", import.meta.url).href, cfg],
    [new URL("../native/scripts/core/engine.js", import.meta.url).href, core],
    [new URL("../native/scripts/core/i18n.js", import.meta.url).href, i18n],
    [new URL("../native/scripts/modules/economy.js", import.meta.url).href, econ],
    [new URL("../native/scripts/modules/hud.js", import.meta.url).href, hud],
    [new URL("../native/scripts/modules/admin.js", import.meta.url).href, admin],
    [new URL("../native/scripts/modules/zone_editor.js", import.meta.url).href, zoneEditor],
    [new URL("../native/scripts/modules/director.js", import.meta.url).href, director],
    [new URL("../native/scripts/modules/classes.js", import.meta.url).href, classes],
    [new URL("../native/scripts/modules/shop.js", import.meta.url).href, shop],
    [new URL("../native/scripts/modules/profiles.js", import.meta.url).href, profiles],
    [new URL("../native/scripts/addons/boss_abilities.js", import.meta.url).href, abilities],
    [new URL("../native/scripts/addons/boss_ai.js", import.meta.url).href, bossAi],
  ]);

  if (mockObjectives) {
    mocks.set(bossObjectivesUrl.href, objectives);
  }

  const context = vm.createContext({ console, Math, Date: dateProxy, Number, String, Boolean, Array, Object, Map, Set, JSON, RegExp, Error, TypeError, parseInt, isFinite });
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
    const url = new URL(specifier, referring.identifier).href;
    if (modules.has(url)) return modules.get(url);
    if (mocks.has(url)) return synthetic(url, mocks.get(url));
    const mod = new vm.SourceTextModule(fs.readFileSync(new URL(url), "utf8"), {
      context,
      identifier: url,
      initializeImportMeta() {},
    });
    modules.set(url, mod);
    return mod;
  };
  async function importMod(url) {
    const mod = load(url.href, { identifier: url.href });
    await mod.link(load);
    await mod.evaluate();
    return mod.namespace;
  }

  const bossObjectives = await importMod(bossObjectivesUrl);
  const bosses = await importMod(bossesUrl);
  const rpg = await importMod(rpgUrl);

  return {
    bosses, bossObjectives, rpg, rezeBus, coreBus, reloadListeners, files, deletedFiles, commands,
    timers, econCredits, econXp, emittedEvents, savedProfiles, profileMap, fxCalls,
    abCalls, aiCalls, objCalls,
    advanceMs: (ms) => { nowMs += ms; },
    getShopSpProvider: () => shopSpProvider,
  };
}

// 1. Test boss.testMode reward/RPG isolation + makeCancellable + cleanup
{
  const fx = await createFixture();
  fx.rpg.initRpg();
  fx.bosses.initBosses();

  let doneCount = 0;
  const testBoss = fx.bosses.spawnBoss({
    preset: "gargantua",
    origin: { x: 0, y: 0, z: 0 },
    floorZ: 0,
    baseHp: 1000,
    hpPerHuman: 0,
    testMode: true,
    onDone: () => { doneCount++; },
  });
  assert.ok(testBoss && testBoss.testMode === true);

  // Verify boss_damage_pre uses makeCancellable and blocks damage when cancelled
  const unsubCancel = fx.coreBus.on("boss_damage_pre", (ev) => {
    assert.equal(ev.cancelled, false);
    assert.equal(typeof ev.cancel, "function");
    ev.cancel();
  });
  assert.equal(fx.bosses.damageBoss(testBoss.entId, 1, 250), 1000);
  unsubCancel();

  // Deal partial + lethal damage to the testMode boss
  assert.equal(fx.bosses.damageBoss(testBoss.entId, 1, 400), 600);
  assert.equal(fx.bosses.damageBoss(testBoss.entId, 2, 700), 0);

  // Visual/sound death FX, cleanup, and onDone must still fire
  assert.equal(doneCount, 1);
  assert.ok(fx.fxCalls.beamCylinder >= 2);
  assert.ok(fx.fxCalls.soundEmitAt >= 1);
  assert.ok(fx.abCalls.cleaned.includes(testBoss.entId));
  assert.equal(fx.aiCalls.dying, 1);
  assert.equal(fx.objCalls.defeated, 1);

  // Zero rewards, zero RPG career inflation, zero boss_damage_post / boss_defeated_participants
  assert.equal(fx.econCredits.length, 0);
  assert.equal(fx.econXp.length, 0);
  assert.equal(fx.emittedEvents.filter((e) => e.event === "boss_damage_post").length, 0);
  assert.equal(fx.emittedEvents.filter((e) => e.event === "boss_defeated_participants").length, 0);
  assert.equal(fx.savedProfiles.length, 0);
  assert.equal(fx.profileMap.get(1).career.bossDamage, 0);
  assert.equal(fx.profileMap.get(1).career.bossKills, 0);
  assert.equal(fx.profileMap.get(2).career.bossDamage, 0);
  assert.equal(fx.profileMap.get(2).career.bossKills, 0);

  // 2. Non-test boss MUST still emit events, update RPG career stats, and pay AP/XP + top bonus
  const realBoss = fx.bosses.spawnBoss({
    preset: "gargantua",
    origin: { x: 0, y: 0, z: 0 },
    floorZ: 0,
    baseHp: 1000,
    hpPerHuman: 0,
    testMode: false,
  });
  assert.equal(fx.bosses.damageBoss(realBoss.entId, 1, 700), 300);
  assert.equal(fx.bosses.damageBoss(realBoss.entId, 2, 400), 0);

  assert.equal(fx.emittedEvents.filter((e) => e.event === "boss_damage_post").length, 2);
  const defeatEvents = fx.emittedEvents.filter((e) => e.event === "boss_defeated_participants");
  assert.equal(defeatEvents.length, 1);
  assert.deepEqual(defeatEvents[0].payload.participants, [1, 2]);
  assert.deepEqual(fx.econCredits, [
    { pid: 1, amount: 25, reason: "boss_kill", flag: true },
    { pid: 1, amount: 10, reason: "boss_top_damager", flag: true },
    { pid: 2, amount: 25, reason: "boss_kill", flag: true },
  ]);
  assert.deepEqual(fx.econXp, [
    { pid: 1, amount: 60, reason: "boss_kill" },
    { pid: 1, amount: 20, reason: "boss_top_damager" },
    { pid: 2, amount: 60, reason: "boss_kill" },
  ]);
  assert.equal(fx.profileMap.get(1).career.bossDamage, 700);
  assert.equal(fx.profileMap.get(2).career.bossDamage, 400);
  assert.equal(fx.profileMap.get(1).career.bossKills, 1);
  assert.equal(fx.profileMap.get(1).career.bossKillsByPreset.gargantua, 1);
  assert.equal(fx.profileMap.get(2).career.bossKills, 1);
  assert.ok(fx.savedProfiles.includes("p_1") && fx.savedProfiles.includes("p_2"));

  // 3. Bosses & RPG cleanup symmetry (unsubscribe all listeners, clear state, safe re-init)
  const bossCmdCount = fx.commands.get("reze_boss_start");
  const rpgCmdCount = fx.commands.get("reze_rpg");
  assert.equal(bossCmdCount, 1);
  assert.equal(rpgCmdCount, 1);

  const sess = fx.rpg.createWebSession(1);
  assert.ok(sess && sess.token);
  const resFile = "addons/reze/data/rpg_bridge/res_12345678.json";
  fx.files.set(resFile, JSON.stringify({ ok: true }));
  // First poll populates lastSessionSweepMs, lastBridgePollMs, and resSeenAt[res_12345678.json]
  fx.rezeBus.emit("tick_10hz");
  assert.ok(fx.files.has(resFile));

  fx.bosses.cleanupBosses();
  fx.rpg.cleanupRpg();

  assert.equal(fx.rezeBus.total(), 0, "expected all reze listeners unsubscribed");
  assert.equal(fx.coreBus.total(), 0, "expected all core listeners unsubscribed");
  assert.equal(fx.reloadListeners.size, 0, "expected all cfg.onReload listeners unsubscribed");
  assert.equal(fx.bosses.getActiveBosses().length, 0);
  assert.equal(fx.timers.size, 0);
  assert.equal(fx.getShopSpProvider(), null);
  assert.ok(!fx.files.has(`addons/reze/data/rpg_bridge/sessions/${sess.token}.json`));

  // Advance clock >30s, re-init RPG, and tick immediately:
  // If resSeenAt was NOT cleared, resFile would be deleted on the first sweep.
  // If lastBridgePollMs / lastSessionSweepMs were NOT reset, tick_10hz would skip polling/sweeping.
  fx.advanceMs(35_000);
  fx.rpg.initRpg();
  fx.bosses.initBosses();
  fx.rezeBus.emit("tick_10hz");
  assert.ok(fx.files.has(resFile), "resSeenAt must be cleared by cleanupRpgWebSessions");
  // Advance another 31s -> now the freshly recorded entry expires cleanly
  fx.advanceMs(31_000);
  fx.rezeBus.emit("tick_10hz");
  assert.ok(!fx.files.has(resFile), "resSeenAt sweep must resume cleanly after re-init");

  // Re-init must not duplicate console command registrations
  assert.equal(fx.commands.get("reze_boss_start"), 1);
  assert.equal(fx.commands.get("reze_rpg"), 1);
  assert.equal(typeof fx.getShopSpProvider(), "function");

  // Final cleanup check
  fx.bosses.cleanupBosses();
  fx.rpg.cleanupRpg();
  assert.equal(fx.rezeBus.total(), 0);
  assert.equal(fx.coreBus.total(), 0);
  assert.equal(fx.reloadListeners.size, 0);
}

// 4. Real boss_objectives.js: onBossDefeatedObjectives suppresses boss_defeated for testMode bosses
{
  const fx = await createFixture({ mockObjectives: false });
  fx.bossObjectives.onBossDefeatedObjectives(
    {
      entId: 301,
      zoneId: "z_test",
      presetKey: "gargantua",
      preset: { name: "Gargantua" },
      lockEscape: false,
      autoWinOnKill: false,
      gate: null,
      testMode: true,
    },
    1
  );
  assert.equal(
    fx.emittedEvents.filter((e) => e.event === "boss_defeated").length,
    0,
    "expected boss_defeated to be suppressed for testMode === true"
  );

  fx.bossObjectives.onBossDefeatedObjectives(
    {
      entId: 302,
      zoneId: "z_real",
      presetKey: "gargantua",
      preset: { name: "Gargantua" },
      lockEscape: false,
      autoWinOnKill: false,
      gate: null,
      testMode: false,
    },
    2
  );
  const realDefeats = fx.emittedEvents.filter((e) => e.event === "boss_defeated");
  assert.equal(realDefeats.length, 1, "expected boss_defeated to fire for testMode === false");
  assert.deepEqual({ ...realDefeats[0].payload }, {
    entId: 302,
    zoneId: "z_real",
    presetKey: "gargantua",
    name: "Gargantua",
    killerId: 2,
  });
}

console.log("PASS: boss testMode isolation and bosses/rpg lifecycle symmetry");

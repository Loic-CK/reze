import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const entryUrl = new URL("../native/scripts/addons/ez_compat.js", import.meta.url);
const stateUrl = new URL("../native/scripts/addons/ez_compat/state.js", import.meta.url);

async function createFixture() {
  const rezeListeners = new Map();
  const coreListeners = new Map();
  const reloadListeners = new Set();
  const store = new Map();
  const clearedTimers = [];
  const actionHandlerCalls = [];
  const registryHandlerCalls = [];

  const addListener = (map, name, fn) => {
    if (!map.has(name)) map.set(name, new Set());
    map.get(name).add(fn);
    return () => map.get(name)?.delete(fn);
  };

  const reze = {
    server: { gameTime: 42.5, log() {}, print() {}, error() {} },
    players: { all: () => [], alive: () => [], byId: () => null },
    state: {
      get: (k) => store.get(k),
      set: (k, v) => store.set(k, JSON.parse(JSON.stringify(v))),
      del: (k) => store.delete(k),
      has: (k) => store.has(k),
    },
    clearTimer: (id) => clearedTimers.push(id),
    on: (name, fn) => addListener(rezeListeners, name, fn),
    ezCompat: {
      isAttached: () => true,
      setActionHandler: (fn) => actionHandlerCalls.push(fn),
      setRegistryHandler: (fn) => registryHandlerCalls.push(fn),
      getItems: () => [],
      getHumanClasses: () => [],
      getZombieClasses: () => [],
      getGamemodes: () => ({ defaultId: -1, currentId: -1, nextId: -1 }),
      setGamemodeState() {},
      syncXVars() {},
      fireForward: () => 0,
    },
  };

  const cfg = {
    get: (_k, fallback) => fallback,
    onReload: (fn) => {
      reloadListeners.add(fn);
      return () => reloadListeners.delete(fn);
    },
  };

  const core = {
    State: { WAITING: "waiting", COUNTDOWN: "countdown", ACTIVE: "active" },
    WinReason: { DRAW: "draw", HUMANS_ESCAPED: "humans_escaped", ZOMBIES_INFECTED_ALL: "zombies_infected_all" },
    getState: () => "active",
    getRoundNumber: () => 1,
    getRoundElapsed: () => 5,
    isFirstZombieFrozen: () => false,
    isHuman: () => false,
    isZombie: () => false,
    on: (name, fn) => addListener(coreListeners, name, fn),
  };

  const noopModule = {
    syncAllEzItems() {},
    syncEzItemToShop() {},
    syncAllEzClasses() {},
    syncEzHumanClass() {},
    syncEzZombieClass() {},
    syncAllEzGamemodes() {},
    resolveEzGamemodeIdForRezeMode: () => -1,
    handleEzAction: () => 0,
  };

  const mocks = new Map([
    [new URL("../native/scripts/core/config.js", import.meta.url).href, cfg],
    [new URL("../native/scripts/core/engine.js", import.meta.url).href, core],
    [new URL("../native/scripts/core/constants.js", import.meta.url).href, { MAX_SLOTS: 33 }],
    [new URL("../native/scripts/addons/ez_compat/items.js", import.meta.url).href, noopModule],
    [new URL("../native/scripts/addons/ez_compat/classes.js", import.meta.url).href, noopModule],
    [new URL("../native/scripts/addons/ez_compat/gamemodes.js", import.meta.url).href, noopModule],
    [new URL("../native/scripts/addons/ez_compat/actions.js", import.meta.url).href, noopModule],
  ]);

  const context = vm.createContext({ console });
  const modules = new Map();
  const synthetic = (url, exports) => {
    if (modules.has(url)) return modules.get(url);
    const mod = new vm.SyntheticModule(
      Object.keys(exports),
      function () {
        for (const [k, v] of Object.entries(exports)) this.setExport(k, v);
      },
      { context, identifier: url }
    );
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

  const entryMod = new vm.SourceTextModule(fs.readFileSync(entryUrl, "utf8"), {
    context,
    identifier: entryUrl.href,
  });
  await entryMod.link(load);
  await entryMod.evaluate();

  const stateMod = modules.get(stateUrl.href);
  const countListeners = (map) => {
    let total = 0;
    for (const set of map.values()) total += set.size;
    return total;
  };

  return {
    ezCompat: entryMod.namespace,
    ezState: stateMod.namespace.ezState,
    EZ_COMPAT_STATE_KEY: stateMod.namespace.EZ_COMPAT_STATE_KEY,
    resetAllPlayerSlots: stateMod.namespace.resetAllPlayerSlots,
    store,
    clearedTimers,
    actionHandlerCalls,
    registryHandlerCalls,
    rezeListenerCount: () => countListeners(rezeListeners),
    coreListenerCount: () => countListeners(coreListeners),
    reloadListenerCount: () => reloadListeners.size,
  };
}

// 1. Round-trip snapshot -> reset -> restore preserves all 21 per-player fields
{
  const f = await createFixture();
  f.ezCompat.initEzCompat();

  const s = f.ezState;
  const p = 3;
  s.playerCoinsLocal[p] = 750;
  s.playerXpLocal[p] = 12345;
  s.playerLevelLocal[p] = 18;
  s.playerMaxXpOverride[p] = 9999;
  s.playerKnockback[p] = 312.5;
  s.playerSpeedFactor[p] = 1;
  s.playerSpeedBonus[p] = 45.25;
  s.playerHClassCur[p] = 2;
  s.playerHClassNext[p] = 4;
  s.playerZClassCur[p] = 1;
  s.playerZClassNext[p] = 5;
  s.playerIsNemesis[p] = 1;
  s.playerIsSurvivor[p] = 1;
  s.playerStopModRendering[p] = 1;
  s.playerStartingSounds[p] = 0;
  s.playerAmbianceSounds[p] = 0;
  s.playerVipFlags[p] = 17;
  s.playerMultijump[p] = 2;
  s.playerParachute[p] = 1;
  s.playerLastName[p] = "EscaperOne";
  s.playerJoinTime[p] = 123.75;

  // Slot 7 tests boundary values of 0 for fields whose defaults are -1 or 1
  s.playerHClassCur[7] = 0;
  s.playerVipFlags[7] = 0;
  s.playerStartingSounds[7] = 0;

  f.ezCompat.snapshotEzCompat();
  assert.equal(f.store.has(f.EZ_COMPAT_STATE_KEY), true, "snapshot key stored in reze.state");

  f.resetAllPlayerSlots();
  assert.equal(s.playerCoinsLocal[p], 0);
  assert.equal(s.playerLevelLocal[p], 1);
  assert.equal(s.playerLastName[p], "");
  assert.equal(s.playerStartingSounds[p], 1);
  assert.equal(s.playerVipFlags[p], -1);

  assert.equal(f.ezCompat.restoreEzCompat(), true);
  assert.equal(f.store.has(f.EZ_COMPAT_STATE_KEY), false, "snapshot key consumed on restore");

  assert.equal(s.playerCoinsLocal[p], 750);
  assert.equal(s.playerXpLocal[p], 12345);
  assert.equal(s.playerLevelLocal[p], 18);
  assert.equal(s.playerMaxXpOverride[p], 9999);
  assert.equal(s.playerKnockback[p], 312.5);
  assert.equal(s.playerSpeedFactor[p], 1);
  assert.equal(s.playerSpeedBonus[p], 45.25);
  assert.equal(s.playerHClassCur[p], 2);
  assert.equal(s.playerHClassNext[p], 4);
  assert.equal(s.playerZClassCur[p], 1);
  assert.equal(s.playerZClassNext[p], 5);
  assert.equal(s.playerIsNemesis[p], 1);
  assert.equal(s.playerIsSurvivor[p], 1);
  assert.equal(s.playerStopModRendering[p], 1);
  assert.equal(s.playerStartingSounds[p], 0);
  assert.equal(s.playerAmbianceSounds[p], 0);
  assert.equal(s.playerVipFlags[p], 17);
  assert.equal(s.playerMultijump[p], 2);
  assert.equal(s.playerParachute[p], 1);
  assert.equal(s.playerLastName[p], "EscaperOne");
  assert.equal(s.playerJoinTime[p], 123.75);

  assert.equal(s.playerHClassCur[7], 0);
  assert.equal(s.playerVipFlags[7], 0);
  assert.equal(s.playerStartingSounds[7], 0);
  // Default slot remains untouched
  assert.equal(s.playerLevelLocal[1], 1);
  assert.equal(s.playerStartingSounds[1], 1);
  assert.equal(s.playerVipFlags[1], -1);
}

// 2. Snapshot validation clamps bounds and ignores invalid types/slots
{
  const f = await createFixture();
  f.store.set(f.EZ_COMPAT_STATE_KEY, {
    version: 1,
    slots: {
      0: { playerCoinsLocal: 999 },
      33: { playerCoinsLocal: 999 },
      2: {
        playerCoinsLocal: -50,
        playerLevelLocal: 0,
        playerVipFlags: -99,
        playerMultijump: 999,
        playerLastName: 12345,
        playerKnockback: "bad",
        playerJoinTime: 55.5,
      },
    },
  });
  assert.equal(f.ezCompat.restoreEzCompat(), true);
  assert.equal(f.store.has(f.EZ_COMPAT_STATE_KEY), false);
  assert.equal(f.ezState.playerCoinsLocal[2], 0);
  assert.equal(f.ezState.playerLevelLocal[2], 1);
  assert.equal(f.ezState.playerVipFlags[2], -1);
  assert.equal(f.ezState.playerMultijump[2], 255);
  assert.equal(f.ezState.playerLastName[2], "");
  assert.equal(f.ezState.playerKnockback[2], 200);
  assert.equal(f.ezState.playerJoinTime[2], 55.5);
}

// 3. cleanupEzCompat unsubscribes listeners, clears ambience timer, clears native handlers, allows re-init
{
  const f = await createFixture();
  f.ezCompat.initEzCompat();
  assert.ok(f.rezeListenerCount() > 0);
  assert.ok(f.coreListenerCount() > 0);
  assert.equal(f.reloadListenerCount(), 1);
  assert.equal(typeof f.actionHandlerCalls.at(-1), "function");
  assert.equal(typeof f.registryHandlerCalls.at(-1), "function");

  f.ezState.ambienceTimerId = 77;
  f.ezState.playerCoinsLocal[4] = 500;
  f.ezCompat.snapshotEzCompat();
  f.ezCompat.cleanupEzCompat();

  assert.equal(f.rezeListenerCount(), 0, "all reze listeners unsubscribed");
  assert.equal(f.coreListenerCount(), 0, "all core listeners unsubscribed");
  assert.equal(f.reloadListenerCount(), 0, "cfg.onReload unsubscribed");
  assert.deepEqual(f.clearedTimers, [77], "ambience timer cleared");
  assert.equal(f.ezState.ambienceTimerId, 0);
  assert.equal(f.actionHandlerCalls.at(-1), null, "action handler detached");
  assert.equal(f.registryHandlerCalls.at(-1), null, "registry handler detached");
  assert.equal(f.ezState.initialized, false);
  assert.equal(f.ezState.playerCoinsLocal[4], 0);

  // Re-initialize and restore from saved snapshot
  f.ezCompat.initEzCompat();
  assert.equal(f.ezCompat.restoreEzCompat(), true);
  assert.equal(f.ezState.playerCoinsLocal[4], 500);
  assert.equal(f.ezState.initialized, true);
}

// 4. Empty snapshot deletes stale key instead of leaving junk in reze.state
{
  const f = await createFixture();
  f.store.set(f.EZ_COMPAT_STATE_KEY, { version: 1, slots: { 1: { playerCoinsLocal: 10 } } });
  f.ezCompat.snapshotEzCompat();
  assert.equal(f.store.has(f.EZ_COMPAT_STATE_KEY), false);
}

console.log("ez_compat_lifecycle_test: ALL PASS");

import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const entryUrl = new URL("../native/scripts/addons/lasers.js", import.meta.url);
const commandsUrl = new URL("../native/scripts/core/commands.js", import.meta.url);

async function createFixture() {
  const rezeListeners = new Map();
  const coreListeners = new Map();
  const reloadListeners = new Set();
  const serverCommands = new Map();
  const removedEnts = [];
  const prints = [];
  const chats = [];
  let adminIds = new Set([1]);
  let laserClearCalls = 0;

  const addListener = (map, name, fn) => {
    if (!map.has(name)) map.set(name, new Set());
    map.get(name).add(fn);
    return () => map.get(name)?.delete(fn);
  };

  const makePlayer = (id, name = `P${id}`) => ({
    id,
    name,
    connected: true,
    alive: true,
    bot: false,
    hltv: false,
    origin: { x: 0, y: 0, z: 0 },
    chat: (m) => chats.push({ id, m }),
    consolePrint: (m) => prints.push({ id, m }),
  });
  const players = new Map([
    [1, makePlayer(1, "Admin")],
    [2, makePlayer(2, "Guest")],
  ]);

  const reze = {
    server: {
      maxPlayers: 32,
      gameTime: 50,
      fileExists: () => true,
      precacheModel: () => 1,
      precacheSound: (s) => s,
      print: (m) => prints.push({ id: 0, m }),
      error: (m) => prints.push({ id: 0, m }),
    },
    players: {
      all: () => [...players.values()],
      alive: () => [...players.values()],
      byId: (id) => players.get(id) || null,
    },
    entities: {
      byId: (id) => ({
        id,
        valid: true,
        remove: () => removedEnts.push(id),
      }),
      createTriggerBox: () => ({ id: 90, valid: true }),
      traceLine: () => ({ fraction: 1, allSolid: false }),
    },
    lasers: {
      spawn: () => 1,
      clearAll: () => { laserClearCalls += 1; },
      list: () => [],
    },
    perf: { begin: () => 0, end() {} },
    setTimeout: () => 1,
    clearTimer() {},
    registerCommand: (name, fn) => serverCommands.set(name, fn),
    on: (name, fn) => addListener(rezeListeners, name, fn),
  };

  const cfg = {
    get: (k, fallback) => {
      if (k === "lasers.enabled") return true;
      return fallback;
    },
    onReload: (fn) => {
      reloadListeners.add(fn);
      return () => reloadListeners.delete(fn);
    },
  };

  const core = {
    State: { WAITING: "waiting", ACTIVE: "active" },
    getState: () => "active",
    isHuman: () => true,
    isZombie: () => false,
    on: (name, fn) => addListener(coreListeners, name, fn),
  };

  const admin = { isAdmin: (id) => adminIds.has(id) };
  const zoneEditor = {
    registerZoneType() {},
    loadZones: () => [],
    isEditing: () => false,
    enterEditor: () => true,
    matchesBspSource: () => false,
  };
  const i18n = {
    t: (_id, key) => key,
    broadcastChat() {},
  };

  const mocks = new Map([
    [new URL("../native/scripts/core/config.js", import.meta.url).href, cfg],
    [new URL("../native/scripts/core/engine.js", import.meta.url).href, core],
    [new URL("../native/scripts/core/i18n.js", import.meta.url).href, i18n],
    [new URL("../native/scripts/modules/mapprofile.js", import.meta.url).href, { getProfile: () => null }],
    [new URL("../native/scripts/modules/director.js", import.meta.url).href, { getStage: () => 0, getStageName: () => "idle" }],
    [new URL("../native/scripts/modules/economy.js", import.meta.url).href, { addCredits() {}, addXp() {} }],
    [new URL("../native/scripts/modules/hud.js", import.meta.url).href, { center() {}, hudMsg() {} }],
    [new URL("../native/scripts/modules/admin.js", import.meta.url).href, admin],
    [new URL("../native/scripts/modules/zone_editor.js", import.meta.url).href, zoneEditor],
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

  const commandsMod = modules.get(commandsUrl.href).namespace;
  commandsMod.initCommands();
  commandsMod.setAdminChecker((id) => adminIds.has(id));

  const emitClientCmd = (playerId, command, args = "") => {
    let cancelled = false;
    const ev = {
      player: players.get(playerId),
      command,
      args,
      get cancelled() { return cancelled; },
      cancel() { cancelled = true; },
    };
    for (const fn of rezeListeners.get("client_command") || []) fn(ev);
    return cancelled;
  };

  const countListeners = (map) => {
    let total = 0;
    for (const set of map.values()) total += set.size;
    return total;
  };

  return {
    lasers: entryMod.namespace,
    commands: commandsMod,
    serverCommands,
    prints,
    chats,
    emitClientCmd,
    getLaserClearCalls: () => laserClearCalls,
    rezeListenerCount: () => countListeners(rezeListeners),
    coreListenerCount: () => countListeners(coreListeners),
    reloadListenerCount: () => reloadListeners.size,
  };
}

{
  const f = await createFixture();
  const baseRezeCount = f.rezeListenerCount();
  f.lasers.initLasers();

  assert.ok(f.rezeListenerCount() > baseRezeCount, "reze listeners registered");
  assert.ok(f.coreListenerCount() > 0, "core listeners registered");
  assert.equal(f.reloadListenerCount(), 1, "cfg.onReload registered");

  const cmdIds = Array.from(f.commands.listCommands(), (c) => c.id).sort();
  assert.deepEqual(cmdIds, [
    "lasers.chat",
    "lasers.here",
    "lasers.start",
    "lasers.status",
    "lasers.stop",
  ]);

  // Non-admin can run status and /lasers, but is blocked from admin console commands
  assert.equal(f.emitClientCmd(2, "reze_laser_status"), true);
  assert.equal(f.chats.some((c) => c.id === 2 && c.m === "events.laser_status_inactive"), true);

  assert.equal(f.emitClientCmd(2, "reze_laser_start"), true);
  assert.equal(f.prints.some((p) => p.id === 2 && p.m.includes("permission")), true);

  assert.equal(f.emitClientCmd(2, "say", '"/lasers"'), true);
  assert.equal(f.emitClientCmd(1, "say", '"!lasers status"'), true);

  // Server command for reze_laser_here reports admin-only message cleanly
  f.serverCommands.get("reze_laser_here")([]);
  assert.equal(f.prints.some((p) => p.m.includes("reze_laser_here must be run by an in-game admin")), true);

  // Cleanup removes all addon listeners and unregisters all unified commands
  const clearsBefore = f.getLaserClearCalls();
  f.lasers.cleanupLasers();
  assert.equal(f.rezeListenerCount(), baseRezeCount, "all lasers reze listeners unsubscribed");
  assert.equal(f.coreListenerCount(), 0, "all lasers core listeners unsubscribed");
  assert.equal(f.reloadListenerCount(), 0, "cfg.onReload unsubscribed");
  assert.equal(f.commands.listCommands().length, 0, "all lasers commands unregistered");
  assert.ok(f.getLaserClearCalls() >= clearsBefore);

  // Re-init works cleanly after cleanup
  f.lasers.initLasers();
  assert.equal(f.commands.listCommands().length, 5);
}

console.log("lasers_lifecycle_test: ALL PASS");

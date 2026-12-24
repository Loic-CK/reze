import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const root = new URL("../native/scripts/", import.meta.url);
const listeners = new Set();
const timers = new Set();
const player = { id: 1, connected: true, alive: true, removeSlot() {}, showMenu() {} };
let balance = 40;
let timerId = 0;
const fallback = (_, value) => value;
function subscribe(event, fn) {
  const entry = { event, fn };
  listeners.add(entry);
  return () => listeners.delete(entry);
}

const mocks = {
  reze: {
    on: subscribe, registerCommand() {},
    players: { all: () => [player], byId: id => id === 1 ? player : null },
    server: {
      readFile: () => null, maxPlayers: 32, gameTime: 10, log() {}, precacheSound() {},
      precacheModel: () => 1, fileExists: () => false, setCvarFloat() {},
    },
    physics: { setDoubleJump() {}, setFastBhop() {}, setNoJumpSlowdown() {} },
    setTimeout() { timers.add(++timerId); return timerId; },
    clearTimer(id) { timers.delete(id); },
  },
  "core/config.js": {
    get: fallback, getBool: fallback, getInt: fallback, getDomain: () => ({}),
    onReload: fn => subscribe("config", fn),
  },
  "core/engine.js": {
    on: subscribe, isHuman: () => true, registerMode() {}, setOpenMainMenuHandler() {},
    Team: { NONE: 0, HUMAN: 1, ZOMBIE: 2 },
    Role: { NONE: 0, HUMAN: 1, ZOMBIE: 2, HERO: 3, FIRST_ZOMBIE: 4, BOSS: 5 },
    emit(event, ev) {
      if (event === "econ_load_pre") { ev.credits = balance; ev.cancel(); }
      if (event === "econ_save_pre") { balance = ev.credits; ev.cancel(); }
    },
  },
  "core/i18n.js": { t: (_, key) => key, broadcastChat() {} },
  "modules/admin.js": {},
  "modules/admin/permissions.js": { isAdmin: () => false },
  "modules/director.js": {},
  "modules/profiles.js": {},
  "modules/hud.js": { BannerPriority: {}, showBanner() {}, registerZoneEditorCheck: fn => subscribe("editor", fn) },
  "addons/custom_weapons/registry.js": { clearCustomWeaponSlot() {} },
  "addons/materia/instance.js": { getPlayerMateria() {} },
};

const modules = new Map();
function load(spec, parent = root) {
  const url = spec === "reze" ? spec : new URL(spec, parent.identifier ?? parent).href;
  if (!modules.has(url)) {
    const mock = mocks[url.replace(root.href, "")];
    const mod = mock
      ? new vm.SyntheticModule(Object.keys(mock), function () {
          for (const [key, value] of Object.entries(mock)) this.setExport(key, value);
        })
      : new vm.SourceTextModule(readFileSync(new URL(url), "utf8"), { identifier: url });
    modules.set(url, mod);
  }
  return modules.get(url);
}

for (const [path, name] of [
  ["modules/classes", "Classes"], ["modules/combat", "Combat"],
  ["modules/mapprofile", "MapProfiler"], ["modules/economy", "Economy"],
  ["modules/shop", "Shop"], ["modules/stagehud", "StageHud"],
  ["addons/rounds", "Rounds"], ["addons/weapons", "Weapons"],
  ["addons/items", "Items"], ["addons/leader", "Leader"],
  ["modules/zone_editor", "ZoneEditor"], ["addons/mapvote", "MapVote"],
]) {
  const mod = load(path + ".js");
  if (mod.status === "unlinked") await mod.link(load);
  await mod.evaluate();
  const api = mod.namespace;
  const init = api["init" + name];
  const cleanup = api["cleanup" + name];
  let expected;
  for (let cycle = 0; cycle < 2; cycle++) {
    init();
    expected ??= listeners.size;
    assert.ok(expected > 0, path);
    assert.equal(listeners.size, expected, path);
    init();
    assert.equal(listeners.size, expected, path);
    if (name === "Economy") {
      assert.equal(api.getCredits(1), balance);
      balance += 10; // Profile binding changes after initialization.
      api.restoreEconomy();
      assert.equal(api.getCredits(1), balance);
      api.addCredits(1, 7);
      api.restoreEconomy();
      assert.equal(api.getCredits(1), balance + 7);
      api.saveAllPlayers();
      assert.equal(balance, 57 + 17 * cycle);
    }
    if (name === "Combat") {
      api.trackImpactGrenade(42);
      assert.ok(api.isImpactGrenadeTracked(42));
    }
    if (name === "MapVote") {
      assert.ok(api.startMapVote());
      assert.equal(timers.size, 1);
    }
    if (name === "Weapons") {
      const spawn = [...listeners].find(entry => entry.event === "player_spawn_post");
      spawn.fn({ id: 1, player, team: 1 });
      assert.equal(timers.size, 1);
    }
    cleanup();
    if (name === "Combat") assert.equal(api.isImpactGrenadeTracked(42), false);
    if (name === "MapVote") assert.equal(api.getRtvStatus().active, false);
    assert.equal(listeners.size, 0, path);
    assert.equal(timers.size, 0, path);
    if (name === "Economy") assert.equal(api.isLoaded(1), false);
    cleanup();
  }
}
console.log("Lifecycle cleanup OK for 12 modules");

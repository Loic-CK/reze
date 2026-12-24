import assert from "node:assert/strict";
import { eventBus, moduleLoader } from "./reze_vm_fixture.mjs";

const native = eventBus(), core = eventBus();
let failUnsubscribe = false;
function onNative(name, fn) {
  const remove = native.on(name, fn);
  return () => {
    remove();
    if (failUnsubscribe) throw new Error("native hook already gone");
  };
}
const server = { gameTime: 50, maxPlayers: 4, mapName: "ze_test" };
const messages = [], menus = [], saved = [], modifiers = [], perf = [];
const stats = [], armor = [], evaluated = [], bonuses = [], actions = [];
const players = [1, 2, 3, 4].map(id => ({
  id, connected: true, alive: true, health: 500, maxHealth: 1000,
  origin: { x: (id - 2) * 220, y: 0, z: 0 },
  chat: msg => messages.push(msg),
  showMenu: (menu, select) => menus.push({ ...menu, select }),
}));
const profiles = players.map(p => ({
  id: p.id, career: {}, economy: { level: 8, xp: 33, credits: 70 },
  featsUnlocked: [0], rpg: { humanAllocated: ["a"], zombieAllocated: [] },
}));
const getProfile = id => profiles[id - 1];
const feats = Array.from({ length: 8 }, (_, id) => ({ id, name: "Feat " + id, bonusSp: 3 }));
const nodes = Array.from({ length: 9 }, (_, i) => ({
  id: "n:" + i, name: "Skill " + i, sector: "core", x: i, y: 0,
  allocated: i < 2, canRefund: { ok: i === 0 }, canAllocate: { ok: i !== 2, reason: "locked" },
  cost: 2, reqLevel: 4, reqFeat: "runner",
})).reverse();
let allowed = true, cost = 0;
const action = name => (...args) => {
  actions.push([name, ...args]);
  return { ok: allowed, reason: "blocked" };
};
const trees = {
  human: {
    perks: new Set(["adrenaline_surge"]),
    stats: { boss_dmg: 0.25, materia_cd_red: 0.8, ap_mult: 0.25, xp_mult: 0.5 },
  },
  zombie: {
    perks: new Set(["blood_rush", "plague_lord"]),
    stats: { armor_shred: 0.5, ap_mult: 0.5, xp_mult: 0.25, regen_hps: 10 },
  },
};
const load = moduleLoader({
  reze: {
    on: onNative, server,
    players: { byId: id => players[id - 1], all: () => players, alive: () => players.filter(p => p.alive) },
    perf: { begin: name => name, end: token => perf.push(token) },
  },
  "core/engine.js": {
    on: core.on, isHuman: id => id === 1, isZombie: id => id >= 2,
    WinReason: { HUMANS_ESCAPED: "escape" }, HumanReason: { SPAWN: "spawn" },
  },
  "core/config.js": { getDomain: () => ({ feats, caps: { materia_cd_red_max: 0.5 } }) },
  "core/i18n.js": { t: (id, key, args) => ({ key, ...args }) },
  "modules/profiles.js": { getProfile, getLoadedProfile: getProfile, saveProfileNow: p => saved.push(p.id) },
  "modules/classes.js": {
    Stat: { SPEED: "speed", KNOCKBACK_TAKEN: "kb" },
    addModifier: (...args) => modifiers.push(args),
  },
  "addons/rpg/progression.js": {
    ensureProfileShape: p => assert.ok(p.career),
    treeSnapshot: () => ({ nodes }),
    getFeatProgress: (p, id) => ({ unlocked: p.featsUnlocked.includes(id), current: id ? 1 : 5, target: 5 }),
    getAvailableSp: (p, team) => team === "human" ? 4 : 7,
    computeTreeBonuses: (p, team) => trees[team],
    canRespecNow: () => ({ ok: allowed, reason: "in combat" }),
    respecApCost: () => cost,
    allocateNode: action("allocate"), refundNode: action("refund"), respecTree: action("reset"),
    printPlayerBonusesChat: id => bonuses.push(id),
    applyPlayerRpgStats: id => stats.push(id),
    grantSpawnArmor: id => armor.push(id),
    evaluateFeats: id => evaluated.push(id),
  },
});
const menu = await load("addons/rpg/menu.js");
const gameplay = await load("addons/rpg/lifecycle.js");
const { getRpgConfig } = await load("addons/rpg/config.js");
const current = () => menus.at(-1);
const ids = () => Array.from(current().items, item => item.id);
function select(id) {
  const idx = ids().indexOf(id);
  assert.ok(idx >= 0 && current().items[idx].enabled, id);
  current().select(idx, id);
}

function testMenu() {
  assert.equal(menu.openRpgMenu(99), false);
  players[0].bot = true;
  assert.equal(menu.openRpgMenu(1), false);
  players[0].bot = false;
  getRpgConfig().enabled = false;
  assert.equal(menu.openRpgMenu(1), false);
  assert.equal(messages.at(-1).key, "rpg.disabled");
  getRpgConfig().enabled = true;
  const last = profiles.pop();
  assert.equal(menu.openRpgMenu(4), false);
  assert.equal(messages.at(-1).key, "rpg.no_profile");
  profiles.push(last);
  assert.equal(menu.openRpgMenu(1, "unknown"), false);
  assert.equal(messages.at(-1).key, "rpg.nothing_to_show");
  assert.equal(menus.length, 0);

  assert.equal(menu.openRpgMenu(1), true);
  assert.deepEqual(current().title, { key: "rpg.title_root", spH: 4, spZ: 7, level: 8 });
  assert.equal(current().exitOption, true);
  assert.deepEqual(ids(), ["view:human", "view:zombie", "view:feats", "view:profile", "view:respec"]);
  for (const team of ["human", "zombie"]) {
    select("view:" + team);
    assert.equal(current().title.key, "rpg.title_" + team);
    assert.equal(current().items.length, 9);
    const [refund, locked, unavailable, available] = current().items;
    assert.equal(refund.id, "refund:" + team + ":n:0");
    assert.equal(locked.enabled, false);
    assert.equal(unavailable.enabled, false);
    assert.match(unavailable.label, /locked Lv4 feat:runner/);
    assert.match(available.label, /2 SP Lv4 feat:runner/);
    select(refund.id);
    assert.deepEqual(actions.at(-1), ["refund", 1, team, "n:0"]);
    assert.equal(messages.at(-1).key, "rpg.refunded");
    allowed = false;
    select(refund.id);
    assert.equal(messages.at(-1).key, "rpg.cannot_refund");
    select("page:" + team + ":1");
    const page = ids();
    assert.deepEqual(page, ["alloc:" + team + ":n:7", "alloc:" + team + ":n:8", "page:" + team + ":0", "view:root"]);
    select(page[0]);
    assert.equal(messages.at(-1).key, "rpg.cannot_allocate");
    allowed = true;
    select(page[0]);
    assert.deepEqual(actions.at(-1), ["allocate", 1, team, "n:7"]);
    assert.equal(messages.at(-1).key, "rpg.allocated");
    assert.deepEqual(ids(), page);
    menu.openRpgMenu(1, team, 999);
    assert.deepEqual(ids(), page);
    select(page[2]);
    assert.equal(ids()[0], refund.id);
    select("view:root");
  }

  select("view:feats");
  assert.equal(current().title.total, 8);
  assert.match(current().items[0].label, /5\/5.*\+3 SP/);
  assert.match(current().items[1].label, /1\/5/);
  assert.ok(current().items.slice(0, 7).every(item => !item.enabled));
  select("page:feats:1");
  assert.deepEqual(ids(), ["featinfo:7", "page:feats:0", "view:root"]);
  select("page:feats:0");
  select("view:root");
  select("view:profile");
  assert.equal(current().title.ap, 70);
  assert.equal(current().items[2].label.alloc, 1);
  assert.equal(current().items.filter(item => !item.enabled).length, 6);
  select("view:root");

  allowed = false;
  select("view:respec");
  assert.equal(current().items[0].enabled, false);
  assert.equal(current().items[0].label.cost.key, "rpg.cost_free");
  assert.equal(current().items[2].label.reason, "in combat");
  cost = 50;
  for (const ok of [false, true]) {
    allowed = true;
    menu.openRpgMenu(1, "respec");
    assert.equal(current().items[0].label.cost, "50 AP");
    allowed = ok;
    select("respec:zombie");
    assert.deepEqual(actions.at(-1), ["reset", 1, "zombie"]);
    assert.equal(messages.at(-1).key, ok ? "rpg.respecced" : "rpg.respec_failed");
    assert.equal(current().title.key, "rpg.title_root");
  }
}

function testMenuListeners() {
  const opened = [];
  const hooks = { openRpgMotd: id => opened.push(id) };
  menu.registerRpgMenuListeners(hooks);
  menu.registerRpgMenuListeners(hooks);
  core.emit("open_rpg_menu", { player: players[1] });
  for (const args of ['"/RPG"', "!tree", "/stats", "!bonuses", "/rpgmenu", "!feats", "/other"]) {
    let count = 0;
    native.emit("client_command", { player: players[0], command: "say_team", args, cancel: () => count++ });
    assert.equal(count, args === "/other" ? 0 : 1);
  }
  assert.deepEqual(opened, [2, 1, 1]);
  assert.deepEqual(bonuses, [1, 1]);
  assert.deepEqual(menus.slice(-2).map(m => m.title.key), ["rpg.title_root", "rpg.title_feats"]);
  // A native teardown error must not strand the remaining core hook.
  failUnsubscribe = true;
  menu.cleanupRpgMenuListeners();
  failUnsubscribe = false;
  menu.cleanupRpgMenuListeners();
  core.assertEmpty();
  native.assertEmpty();
}

function testCareer() {
  const { emit } = core;
  emit("show_rpg_bonuses", { playerId: 2 });
  assert.equal(bonuses.at(-1), 2);
  emit("profile_loaded", { playerId: 1 });
  emit("player_spawn_post", { player: players[1] });
  emit("humanize_post", { id: 1, reason: "spawn" });
  emit("humanize_post", { id: 1, reason: "cure" });
  assert.deepEqual(stats, [1, 2, 1, 1]);
  assert.deepEqual(armor, [2, 1]);
  emit("damage_dealt", { attacker: players[0], damage: 33 });
  emit("damage_dealt", { attackerId: 1, damage: -5 });
  emit("player_killed_post", { attackerId: 1, headshot: true });
  emit("assist", { assisterId: 1 });
  emit("boss_damage_post", { attackerId: 1, damage: 50 });
  emit("boss_defeated_participants", { participants: [1, 2, 99], presetKey: "dragon" });
  emit("laser_survived", { playerId: 1 });
  emit("materia_cast", { playerId: 1 });
  emit("econ_level_up", { playerId: 1, newLevel: 9 });
  assert.deepEqual(messages.at(-1), { key: "rpg.level_up_sp", level: 9, spH: 4, spZ: 7 });
  emit("round_end", { reason: "escape" });
  assert.deepEqual(structuredClone(profiles[0].career), {
    totalDamage: 33, kills: 1, headshots: 1, assists: 1, bossDamage: 50, bossKills: 1,
    bossKillsByPreset: { dragon: 1 }, laserSurvivals: 1, materiaCasts: 1,
    escapes: 1, mapEscapes: { ze_test: 1 },
  });
  assert.deepEqual(structuredClone(profiles[1].career), { bossKills: 1, bossKillsByPreset: { dragon: 1 } });
  assert.deepEqual(saved, [1, 2, 1, 1, 1, 2, 3, 4]);
  assert.ok(evaluated.includes(2));
}

function testRewards() {
  const { emit } = core;
  for (const [event, human, zombie] of [["credits_change_pre", 12, 15], ["xp_change_pre", 15, 12]]) {
    const reward = (playerId, reason, delta = 10) => emit(event, { playerId, reason, delta }).delta;
    assert.equal(reward(1, "kill"), human);
    assert.equal(reward(2, "kill"), zombie);
    assert.equal(reward(1, "kill", -10), -10);
    for (const reason of ["purchase", "admin", "rpg_respec", "selftest", "quest", "refund", "api", "happy_hour", "selftest_restore"]) {
      assert.equal(reward(1, reason), 10, reason);
    }
  }
  assert.equal(emit("boss_damage_pre", { attackerId: 1, damage: 100 }).damage, 125);
  assert.equal(emit("boss_damage_pre", { attackerId: 2, damage: 100 }).damage, 100);
  assert.equal(emit("armor_drain_pre", { attackerId: 2, drain: 12 }).drain, 18);
  const cooldown = baseCooldown => emit("materia_cd_calc", { playerId: 1, baseCooldown }).effectiveCooldown;
  assert.equal(cooldown(20), 10);
  assert.equal(cooldown(3), 2);
}

function testPerks() {
  const { emit } = core;
  const surge = () => emit("armor_absorbed", { victimId: 1 });
  surge();
  surge();
  assert.deepEqual(modifiers, [[1, "speed", "rpg_adrenaline", "ADD", 45, 2.5, 50]]);
  emit("damage_dealt", { victimId: 2, damage: 10 });
  server.gameTime += 3.9;
  emit("tick_1hz");
  assert.equal(players[1].health, 500);
  server.gameTime = 54;
  players[1].health = 995;
  emit("tick_1hz");
  assert.equal(players[1].health, 1000);
  assert.equal(players[0].health, 500);
  assert.deepEqual(perf, ["rpg.tick_1hz", "rpg.tick_1hz"]);
  server.gameTime = 60;
  surge();
  native.emit("player_disconnect", { playerId: 1 });
  surge();
  emit("damage_dealt", { victimId: 2, damage: 10 });
  players[1].health = 900;
  server.gameTime = 0;
  native.emit("map_start");
  surge();
  assert.equal(modifiers.length, 4);
  emit("tick_1hz");
  assert.equal(players[1].health, 910);

  const infect = () => emit("infect_post", { attackerId: 2, victimId: 3 });
  players[2].health = players[3].health = 500;
  infect();
  assert.equal(stats.at(-1), 3);
  assert.deepEqual(players.map(p => p.health), [500, 910, 650, 500]);
  assert.deepEqual(modifiers.slice(-2), [
    [2, "speed", "rpg_blood_rush", "ADD", 40, 3.5, 50],
    [2, "kb", "rpg_blood_rush", "MUL", 0.8, 3.5, 50],
  ]);
  infect();
  emit("round_start");
  assert.deepEqual(stats.slice(-4), [1, 2, 3, 4]);
  infect();
  assert.equal(profiles[1].career.infects, 3);
  assert.equal(profiles[1].career.bestRoundInfects, 2);
}

testMenu();
testMenuListeners();
gameplay.registerRpgGameplayListeners();
gameplay.registerRpgGameplayListeners();
testCareer();
testRewards();
testPerks();
gameplay.cleanupRpgGameplayListeners();
gameplay.cleanupRpgGameplayListeners();
core.assertEmpty();
native.assertEmpty();
console.log("PASS: rpg_menu_lifecycle");

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { register } from "node:module";
import { fileURLToPath } from "node:url";
import { createMockPlayer, createRezeMock, CsTeam } from "../scripts/modder/mock_reze.mjs";

register("../scripts/modder/loader.mjs", import.meta.url);

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "..");

const WEAPON_IDS = {
  weapon_p228: 1,
  weapon_scout: 3,
  weapon_hegrenade: 4,
  weapon_xm1014: 5,
  weapon_mac10: 7,
  weapon_aug: 8,
  weapon_smokegrenade: 9,
  weapon_elite: 10,
  weapon_fiveseven: 11,
  weapon_ump45: 12,
  weapon_sg550: 13,
  weapon_galil: 14,
  weapon_famas: 15,
  weapon_usp: 16,
  weapon_glock18: 17,
  weapon_awp: 18,
  weapon_mp5navy: 19,
  weapon_m249: 20,
  weapon_m3: 21,
  weapon_m4a1: 22,
  weapon_tmp: 23,
  weapon_g3sg1: 24,
  weapon_flashbang: 25,
  weapon_deagle: 26,
  weapon_sg552: 27,
  weapon_ak47: 28,
  weapon_knife: 29,
  weapon_p90: 30,
};

function createTestMock() {
  const mock = createRezeMock({ mapName: "ze_custom_weapons_test", gameTime: 100.0 });
  const fxCalls = [];
  const soundCalls = [];
  const entityMap = new Map();
  let nextEntId = 200;
  let reloadPrecacheCalls = 0;
  let extraPrecacheStats = {
    engineModels: 12,
    engineSounds: 20,
    engineGeneric: 4,
    unprecacherEnabled: true,
    unprecacherRules: 3,
    blockedModels: 2,
    blockedSounds: 1,
    blockedGeneric: 0,
    replacedModels: 1,
    replacedSounds: 0,
    replacedGeneric: 0,
  };

  for (const fn of ["core.json", "weapons.json", "classes.json", "items.json", "rpg.json", "bots.json"]) {
    const raw = fs.readFileSync(path.join(REPO_ROOT, "configs/reze", fn), "utf8");
    mock.addVirtualFile(`addons/reze/configs/${fn}`, raw);
  }

  mock.server.realTime = 100.0;
  mock.server.log = (msg) => mock._prints.push(String(msg ?? ""));
  mock.server.apiVersions = { rehldsMajor: 3, rehldsMinor: 14, regameMajor: 5, regameMinor: 28 };
  mock.server.setCvarFloat = (k, v) => mock._cvars.set(k, String(v));
  mock.server.setCvarString = (k, v) => mock._cvars.set(k, String(v));
  mock.server.writeFileAtomic = (p, c) => mock.server.writeFile(p, c);
  mock.server.deleteFile = (p) => mock._files.delete(p);
  mock.server.sha256 = (s) => `sha256_${s}`;
  mock.server.reloadPrecacheRules = () => { reloadPrecacheCalls += 1; };
  mock.server.precacheStats = () => ({
    open: mock._precacheOpen,
    models: mock._precachedModels.size,
    sounds: mock._precachedSounds.size,
    generic: mock._precachedGeneric.size,
    maxModels: 512,
    maxSounds: 512,
    maxGeneric: 512,
    lateBlocked: mock._lateBlocked.length,
    ...extraPrecacheStats,
  });

  mock.vec = {
    add: (a, b) => ({ x: a.x + b.x, y: a.y + b.y, z: a.z + b.z }),
    sub: (a, b) => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z }),
    scale: (a, s) => ({ x: a.x * s, y: a.y * s, z: a.z * s }),
    dot: (a, b) => a.x * b.x + a.y * b.y + a.z * b.z,
    length: (a) => Math.hypot(a.x, a.y, a.z),
    length2D: (a) => Math.hypot(a.x, a.y),
    distance: (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z),
    normalize: (a) => {
      const l = Math.hypot(a.x, a.y, a.z) || 1;
      return { x: a.x / l, y: a.y / l, z: a.z / l };
    },
  };

  mock.entities.byId = (id) => entityMap.get(id) || null;
  mock.entities.getWeaponIdByName = (cls) => WEAPON_IDS[String(cls || "").toLowerCase()] || 0;
  mock.entities.getWeaponClip = () => 0;
  mock.entities.setWeaponClip = () => {};
  mock.entities.getWeaponMaxBpAmmo = (wid) => (wid === WEAPON_IDS.weapon_p90 ? 100 : 200);
  mock.entities.getWeaponMaxClip = () => 30;
  mock.entities.createTriggerBox = () => ({ id: nextEntId++, valid: true, remove() {} });

  mock.fx = {
    beamCylinder: (origin, radius, spr, opts) => fxCalls.push({ kind: "beamCylinder", origin, radius, spr, opts }),
    beamFollow: () => {},
    beamPoints: (start, end, spr, life, width, color) => fxCalls.push({ kind: "beamPoints", start, end, spr, color }),
    beamPointsTo: () => {},
    beamEnts: () => {},
    killBeam: () => {},
    dlight: (origin, radius, color) => fxCalls.push({ kind: "dlight", origin, radius, color }),
    tempSprite: (origin, spr) => fxCalls.push({ kind: "tempSprite", origin, spr }),
    sparks: (origin) => fxCalls.push({ kind: "sparks", origin }),
  };

  mock.sound = {
    emit: (ent, rec, ch, sample) => { soundCalls.push({ kind: "emit", ent, sample }); return true; },
    emitAt: (origin, sample) => { soundCalls.push({ kind: "emitAt", origin, sample }); return true; },
    sendAudio: () => {},
  };

  mock.hud = {
    chat() {}, centerText() {}, hud() {}, dhud() {}, barTime2() {},
    scenarioIcon() {}, statusIcon() {}, money() {}, screenFade() {},
    screenShake() {}, statusText() {}, deathMessage() {},
  };
  mock.semiclip = { setMode() {}, getMode: () => "humans", setPlayerTeam() {} };
  mock.physics = {
    setFastBhop() {}, isFastBhop: () => false,
    setNoJumpSlowdown() {}, isNoJumpSlowdown: () => false,
    setDoubleJump() {},
  };
  mock.hide = { setMode() {}, getMode: () => ({ mode: "off", radius: 0 }), refresh() {} };
  mock.bsp = { getMapData: () => ({ valid: false, bspVersion: 30, entities: [], objectives: [], parseTimeMs: 0 }) };

  function makePlayer(opts) {
    const p = createMockPlayer(opts);
    const inv = new Set(["weapon_knife"]);
    const bpAmmo = new Map();
    const wepEnt = nextEntId++;
    entityMap.set(wepEnt, { id: wepEnt, valid: true, body: 0, skin: 0 });

    p.userId = opts.id;
    p.ip = `127.0.0.${opts.id}`;
    p.hltv = false;
    p.origin = opts.origin || { x: 0, y: 0, z: 0 };
    p.velocity = opts.velocity || { x: 0, y: 0, z: 0 };
    p.viewAngles = opts.viewAngles || { x: 0, y: 0, z: 0 };
    p.viewOfs = { x: 0, y: 0, z: 18 };
    p.activeWeaponId = opts.activeWeaponId ?? WEAPON_IDS.weapon_knife;
    p.activeWeaponEnt = opts.activeWeaponEnt ?? wepEnt;
    p.weaponAnims = [];
    p.infoKeys = { ...(opts.infoKeys || {}) };
    p.inventory = inv;
    p.bpAmmoMap = bpAmmo;
    p.getInfoKey = (k) => p.infoKeys[k] || "";
    p.hasItem = (cls) => inv.has(cls);
    p.removeItem = (cls) => inv.delete(cls);
    p.removeSlot = () => true;
    p.removeAllItems = () => { inv.clear(); return true; };
    p.dropItem = () => 0;
    p.giveItem = (cls) => {
      p.givenItems.push(String(cls));
      inv.add(String(cls));
      const wid = WEAPON_IDS[String(cls).toLowerCase()];
      if (wid) p.activeWeaponId = wid;
      return wepEnt;
    };
    p.getBpAmmo = (wid) => bpAmmo.get(wid) || 0;
    p.setBpAmmo = (wid, amt) => bpAmmo.set(wid, amt);
    p.resetMaxSpeed = () => {};
    p.forceJoinTeam = () => true;
    p.centerText = () => {};
    p.barTime2 = () => {};
    p.money = () => {};
    p.statusIcon = () => {};
    p.scenarioIcon = () => {};
    p.statusText = () => {};
    p.sendWeaponAnim = (anim, body = 0) => {
      p.weaponAnims.push({ anim, body });
    };
    p.applyKnockback = (delta, attackerId, maxSpeed, maxZ) => {
      p.knockbacks.push({ delta, attackerId, maxSpeed, maxZ });
    };
    return p;
  }

  return {
    mock,
    fxCalls,
    soundCalls,
    entityMap,
    makePlayer,
    getReloadPrecacheCalls: () => reloadPrecacheCalls,
    setExtraPrecacheStats: (s) => { extraPrecacheStats = s; },
  };
}

const harness = createTestMock();
globalThis.__REZE_MOCK__ = harness.mock;

const cfg = await import("../native/scripts/core/config.js");
const commands = await import("../native/scripts/core/commands.js");
const assets = await import("../native/scripts/core/assets.js");
const core = await import("../native/scripts/core/engine.js");
const classes = await import("../native/scripts/modules/classes.js");
const combat = await import("../native/scripts/modules/combat.js");
const profiles = await import("../native/scripts/modules/profiles.js");
const economy = await import("../native/scripts/modules/economy.js");
const shop = await import("../native/scripts/modules/shop.js");
const admin = await import("../native/scripts/modules/admin.js");
const grenades = await import("../native/scripts/addons/grenades.js");
const materia = await import("../native/scripts/addons/materia.js");
const customWeapons = await import("../native/scripts/addons/custom_weapons.js");
const sdk = await import("../native/scripts/sdk/index.js");

// 1. Config reload invokes reloadPrecacheRules safely & precache domain validates
const callsBefore = harness.getReloadPrecacheCalls();
cfg.loadConfig();
assert.equal(harness.getReloadPrecacheCalls(), callsBefore + 1, "loadConfig notifies native precache rules");
cfg.reloadConfig();
assert.equal(harness.getReloadPrecacheCalls(), callsBefore + 2, "reloadConfig notifies native precache rules");

const weaponsCfg = cfg.getDomain("weapons");
assert.equal(weaponsCfg.custom_weapons.length, 3, "3 preset custom weapons in weapons.json");
assert.equal(weaponsCfg.skins.length, 1, "1 starter skin in weapons.json");

// Boot stack
core.initCore();
commands.initCommands();
assets.initAssets();
classes.initClasses();
combat.initCombat();
profiles.initProfiles();
economy.initEconomy();
shop.initShop();
admin.initAdmin();
grenades.initGrenades();
customWeapons.initCustomWeapons();

// Verify precache zero-cost out of the box for preset empty models
assert.equal(harness.mock._precachedModels.has(""), false, "empty preset models must not precache");

// 2. reze_precache_status output with full engine/unprecacher stats & older mock fallback
harness.mock._prints.length = 0;
harness.mock.runServerCommand("reze_precache_status", []);
const fullStatus = harness.mock._prints.join("");
assert.match(fullStatus, /Engine Total\s*:\s*models=12\/512 sounds=20\/512 generic=4\/512/);
assert.match(fullStatus, /Unprecacher\s*:\s*ON \(rules=3\) \| blocked: m=2 s=1 g=0 \| replaced: m=1 s=0 g=0/);

harness.setExtraPrecacheStats({});
harness.mock._prints.length = 0;
harness.mock.runServerCommand("reze_precache_status", []);
const legacyStatus = harness.mock._prints.join("");
assert.doesNotMatch(legacyStatus, /undefined|NaN/);
assert.match(legacyStatus, /Budget\s*:/);

// 3. Connect players, enter active state
const human = harness.makePlayer({
  id: 1, name: "Alice", authId: "STEAM_0:0:101", team: CsTeam.CT,
  origin: { x: 0, y: 0, z: 0 }, viewAngles: { x: 0, y: 0, z: 0 },
});
const vipHuman = harness.makePlayer({
  id: 2, name: "VipBob", authId: "STEAM_0:0:202", team: CsTeam.CT, adminFlags: "b",
  origin: { x: 400, y: 0, z: 0 },
});
const nearZombie = harness.makePlayer({
  id: 3, name: "ZedNear", authId: "STEAM_0:0:303", team: CsTeam.Terrorist,
  origin: { x: 100, y: 0, z: 0 }, health: 1000, maxHealth: 1000,
});
const farZombie = harness.makePlayer({
  id: 4, name: "ZedFar", authId: "STEAM_0:0:404", team: CsTeam.Terrorist,
  origin: { x: 800, y: 0, z: 0 }, health: 1000, maxHealth: 1000,
});
harness.mock._players.push(human, vipHuman, nearZombie, farZombie);
for (const p of [human, vipHuman, nearZombie, farZombie]) {
  harness.mock.emit("player_connect", p);
  harness.mock.emit("player_putinserver", p);
}
core.setRole(1, core.Role.HUMAN);
core.setRole(2, core.Role.HUMAN);
core.setRole(3, core.Role.ZOMBIE);
core.setRole(4, core.Role.ZOMBIE);
// Move core state to ACTIVE via engine state module
const engineState = await import("../native/scripts/core/engine/state.js");
engineState.setGameState(core.State.ACTIVE);

// 4. Shop registration, purchase & giveCustomWeapon
assert.ok(shop.findItem("cw_cryo_p90"), "cryo_p90 registered in shop");
assert.ok(shop.findItem("cw_vulcan_m249"), "vulcan_m249 registered in shop");
assert.ok(shop.findItem("cw_thunder_deagle"), "thunder_deagle registered in shop");

economy.setCredits(1, 200);
assert.equal(shop.buyItem(1, "cw_cryo_p90", false), true, "human buys Cryo P90");
assert.equal(economy.getCredits(1), 175, "25 AP deducted");
assert.equal(customWeapons.getPlayerCustomWeapon(1, WEAPON_IDS.weapon_p90)?.key, "cryo_p90");
assert.equal(human.getBpAmmo(WEAPON_IDS.weapon_p90), 220, "bpammo set to preset 220");

// Buying another primary replaces primary slot custom weapon, while secondary stays independent
assert.equal(shop.buyItem(1, "cw_vulcan_m249", false), true, "human buys Vulcan M249");
assert.equal(customWeapons.getPlayerCustomWeapon(1, WEAPON_IDS.weapon_p90), null, "replaced primary clears old p90");
assert.equal(customWeapons.getPlayerCustomWeapon(1, WEAPON_IDS.weapon_m249)?.key, "vulcan_m249");
assert.equal(shop.buyItem(1, "cw_thunder_deagle", false), true, "human buys Thunder Deagle in slot 2");
assert.equal(customWeapons.getPlayerCustomWeapon(1, WEAPON_IDS.weapon_deagle)?.key, "thunder_deagle");
assert.equal(customWeapons.getPlayerCustomWeapon(1, WEAPON_IDS.weapon_m249)?.key, "vulcan_m249");

// 5. Register custom weapon & skin with models/body/skin, test deploy precedence + Materia protection
const customGoldAk = sdk.customWeapons.registerWeapon({
  key: "gold_ak",
  name: "Golden AK-47",
  base_weapon: "weapon_ak47",
  damage_mult: 1.5,
  knockback_mult: 2.0,
  bpammo: 210,
  cost: 0,
  alt_fire: "custom_nova",
  alt_cooldown: 8.0,
  view_model: "models/custom/v_gold_ak.mdl",
  world_model: "models/custom/p_gold_ak.mdl",
  view_body: 3,
  skin: 2,
});
assert.equal(harness.mock._precachedModels.has("models/custom/v_gold_ak.mdl"), true, "non-empty view_model precached");
assert.equal(harness.mock._precachedModels.has("models/custom/p_gold_ak.mdl"), true, "non-empty world_model precached");

sdk.customWeapons.registerSkin({
  key: "ak_camo",
  name: "Urban Camo AK",
  weapon: "weapon_ak47",
  view_model: "models/skins/v_ak_camo.mdl",
  world_model: "models/skins/p_ak_camo.mdl",
  view_body: 1,
  skin: 4,
  vip_only: false,
  min_level: 0,
});
sdk.customWeapons.registerSkin({
  key: "knife_vip",
  name: "VIP Obsidian Knife",
  weapon: "weapon_knife",
  view_body: 5,
  skin: 1,
  vip_only: true,
  min_level: 3,
});

// VIP + level gating on skin
assert.equal(customWeapons.equipSkin(1, "knife_vip").ok, false, "non-VIP rejected");
assert.equal(customWeapons.equipSkin(2, "knife_vip").ok, false, "VIP below min_level 3 rejected");
economy.setLevel(2, 3);
vipHuman.activeWeaponId = WEAPON_IDS.weapon_knife;
const vipEquip = customWeapons.equipSkin(2, "knife_vip");
assert.equal(vipEquip.ok, true, "VIP at level 3 equips knife_vip");
assert.deepEqual(vipHuman.weaponAnims.at(-1), { anim: 0, body: 5 }, "sendWeaponAnim called immediately while holding knife");

// Persistence in weapon_skins profile extension
const vipProfile = profiles.getProfileForPlayerId(2);
assert.equal(vipProfile.extensions.weapon_skins.equipped.weapon_knife, "knife_vip");

// Equip AK skin on human 1, give gold_ak -> custom weapon overrides skin on deploy!
assert.equal(customWeapons.equipSkin(1, "ak_camo").ok, true);
assert.equal(customWeapons.giveCustomWeapon(1, "gold_ak"), true);

const deployCustom = {
  player: human,
  weaponEnt: human.activeWeaponEnt,
  weaponId: WEAPON_IDS.weapon_ak47,
  viewModel: "models/v_ak47.mdl",
  weaponModel: "models/p_ak47.mdl",
  viewBody: 0,
  skin: 0,
  cancelled: false,
  cancel() { this.cancelled = true; },
};
harness.mock.emit("weapon_deploy", deployCustom);
assert.equal(deployCustom.viewModel, "models/custom/v_gold_ak.mdl", "custom weapon viewModel overrides skin");
assert.equal(deployCustom.weaponModel, "models/custom/p_gold_ak.mdl", "custom weapon worldModel overrides skin");
assert.equal(deployCustom.viewBody, 3);
assert.equal(deployCustom.skin, 2);
assert.equal(harness.entityMap.get(human.activeWeaponEnt).body, 3);
assert.equal(harness.entityMap.get(human.activeWeaponEnt).skin, 2);

// Zombie deploy NEVER clobbers claws
const deployZombie = {
  player: nearZombie,
  weaponEnt: nearZombie.activeWeaponEnt,
  weaponId: WEAPON_IDS.weapon_knife,
  viewModel: "models/zombie/v_claw.mdl",
  weaponModel: "",
  viewBody: 0,
  skin: 0,
  cancelled: false,
  cancel() { this.cancelled = true; },
};
harness.mock.emit("weapon_deploy", deployZombie);
assert.equal(deployZombie.viewModel, "models/zombie/v_claw.mdl", "zombie claw untouched");

// After custom weapon cleared, skin applies cleanly on deploy
customWeapons.clearPlayerWeapons(1);
const deploySkin = {
  player: human,
  weaponEnt: human.activeWeaponEnt,
  weaponId: WEAPON_IDS.weapon_ak47,
  viewModel: "models/v_ak47.mdl",
  weaponModel: "models/p_ak47.mdl",
  viewBody: 0,
  skin: 0,
  cancelled: false,
  cancel() { this.cancelled = true; },
};
harness.mock.emit("weapon_deploy", deploySkin);
assert.equal(deploySkin.viewModel, "models/skins/v_ak_camo.mdl", "equipped skin applies when no custom weapon active");
assert.equal(deploySkin.viewBody, 1);
assert.equal(deploySkin.skin, 4);

// Materia Slot 2 weapon_p228 protection
sdk.customWeapons.registerSkin({ key: "p228_skin", name: "P228 Skin", weapon: "weapon_p228", view_body: 7 });
assert.equal(customWeapons.equipSkin(1, "p228_skin").ok, true);
assert.ok(materia.giveMateriaToPlayer(1, "heal", { force: true }), "human picks up materia");
const deployMateria = {
  player: human,
  weaponEnt: human.activeWeaponEnt,
  weaponId: WEAPON_IDS.weapon_p228,
  viewModel: "models/v_p228.mdl",
  weaponModel: "models/p_p228.mdl",
  viewBody: 0,
  skin: 0,
  cancelled: false,
  cancel() { this.cancelled = true; },
};
harness.mock.emit("weapon_deploy", deployMateria);
assert.equal(deployMateria.viewBody, 0, "materia Slot 2 weapon_p228 never clobbered");

// 6. Interactive /skins menu via chat command
const beforeMenus = vipHuman.menus.length;
harness.mock.emit("client_command", {
  player: vipHuman,
  command: "say",
  args: '"/skins"',
  cancelled: false,
  cancel() { this.cancelled = true; },
});
assert.equal(vipHuman.menus.length, beforeMenus + 1, "/skins opens interactive menu");
const menuObj = vipHuman.menus.at(-1);
menuObj.cb(0, "skin:knife_default");
assert.equal(customWeapons.getEquippedSkin(2, "weapon_knife")?.key, "knife_default");

// 7. damage_pre & knockback_pre scaling for custom weapons
// Baseline shot with regular weapon_ak47 from human 1 at identical distance
customWeapons.clearPlayerWeapons(1);
human.activeWeaponId = WEAPON_IDS.weapon_ak47;
nearZombie.knockbacks.length = 0;

const dmgBaseEv = {
  victim: nearZombie,
  attacker: human,
  inflictor: human.id,
  damage: 100,
  hitgroup: 2,
  damageBits: 0,
  cancelled: false,
  cancel() { this.cancelled = true; },
};
harness.mock.emit("player_take_damage", dmgBaseEv);
const baseDamage = dmgBaseEv.damage;
const baseKb = nearZombie.knockbacks.at(-1).delta;
const baseKbLen = Math.hypot(baseKb.x, baseKb.y, baseKb.z);

assert.equal(customWeapons.giveCustomWeapon(1, "gold_ak"), true);
human.activeWeaponId = WEAPON_IDS.weapon_ak47;
nearZombie.knockbacks.length = 0;
let observedKbForce = 0;
const unsubKbInspect = core.on("knockback_pre", (ev) => {
  observedKbForce = ev.force;
});
const dmgCustomEv = {
  victim: nearZombie,
  attacker: human,
  inflictor: human.id,
  damage: 100,
  hitgroup: 2,
  damageBits: 0,
  cancelled: false,
  cancel() { this.cancelled = true; },
};
harness.mock.emit("player_take_damage", dmgCustomEv);
unsubKbInspect();
const customKb = nearZombie.knockbacks.at(-1).delta;
const customKbLen = Math.hypot(customKb.x, customKb.y, customKb.z);

assert.ok(Math.abs(dmgCustomEv.damage - baseDamage * 1.5) < 0.01, "damage_pre applies 1.5x custom damage_mult");
// Knockback scales with both damage (1.5x) and knockback_mult (2.0x) => 3.0x base force
assert.ok(Math.abs(observedKbForce - baseKbLen * 3.0) < 0.5, "knockback_pre ev.force scaled by 2.0x * 1.5x");
assert.ok(Math.abs(customKbLen - baseKbLen * 3.0) < 0.5, "knockback_pre scales applied delta by knockback_mult");

// Human -> Zombie damage_pre rawOverride bypasses class stat scaling
const unsubRaw = core.on("damage_pre", (ev) => {
  if (ev.attackerId === 2) {
    ev.damage = 777;
    ev.rawOverride = true;
  }
});
const dmgRawEv = {
  victim: nearZombie,
  attacker: vipHuman,
  inflictor: vipHuman.id,
  damage: 50,
  hitgroup: 2,
  damageBits: 0,
  cancelled: false,
  cancel() { this.cancelled = true; },
};
harness.mock.emit("player_take_damage", dmgRawEv);
unsubRaw();
assert.equal(dmgRawEv.damage, 777, "Human -> Zombie damage_pre honors rawOverride");

// 8. Alt-fire trigger, cooldown enforcement & expiry, built-ins, and custom JS registerAltFire
let customAltCalls = 0;
customWeapons.registerAltFire("custom_nova", (ctx) => {
  customAltCalls += 1;
  assert.equal(ctx.weaponKey, "gold_ak");
  return { ok: true };
});

const altEv1 = { player: human, weaponEnt: human.activeWeaponEnt, weaponId: WEAPON_IDS.weapon_ak47, cancelled: false, cancel() { this.cancelled = true; } };
harness.mock.emit("weapon_alt_fire", altEv1);
assert.equal(altEv1.cancelled, true);
assert.equal(customAltCalls, 1, "custom JS alt-fire invoked");
assert.equal(customWeapons.getAltFireCooldownLeft(1, "gold_ak"), 8.0);

// Cooldown blocks immediate second trigger
const altEv2 = { player: human, weaponEnt: human.activeWeaponEnt, weaponId: WEAPON_IDS.weapon_ak47, cancelled: false, cancel() { this.cancelled = true; } };
harness.mock.emit("weapon_alt_fire", altEv2);
assert.equal(customAltCalls, 1, "cooldown prevents duplicate fire");

// Advancing gameTime past cooldown allows firing again
harness.mock._gameTime += 9.0;
assert.equal(customWeapons.getAltFireCooldownLeft(1, "gold_ak"), 0);
harness.mock.emit("weapon_alt_fire", { player: human, weaponEnt: human.activeWeaponEnt, weaponId: WEAPON_IDS.weapon_ak47, cancelled: false, cancel() { this.cancelled = true; } });
assert.equal(customAltCalls, 2, "alt-fire succeeds after cooldown expires");

// Built-in frost_burst, incendiary_burst, shockwave_push
assert.equal(customWeapons.giveCustomWeapon(1, "cryo_p90"), true);
harness.fxCalls.length = 0;
harness.mock.emit("weapon_alt_fire", { player: human, weaponEnt: human.activeWeaponEnt, weaponId: WEAPON_IDS.weapon_p90, cancelled: false, cancel() { this.cancelled = true; } });
assert.equal(classes.hasModifier(3, classes.Stat.SPEED, "cw_frost_burst"), true, "frost_burst chills nearby zombie");
assert.equal(classes.hasModifier(4, classes.Stat.SPEED, "cw_frost_burst"), false, "frost_burst ignores distant zombie");
assert.ok(harness.fxCalls.some((f) => f.kind === "beamCylinder"), "frost_burst emits cylinder FX");

assert.equal(customWeapons.giveCustomWeapon(1, "vulcan_m249"), true);
const hpBefore = nearZombie.health;
nearZombie.knockbacks.length = 0;
harness.mock.emit("weapon_alt_fire", { player: human, weaponEnt: human.activeWeaponEnt, weaponId: WEAPON_IDS.weapon_m249, cancelled: false, cancel() { this.cancelled = true; } });
assert.ok(nearZombie.health < hpBefore, "incendiary_burst deals burst damage");
assert.equal(grenades.isBurning(3), true, "incendiary_burst ignites nearby zombie");
assert.ok(nearZombie.knockbacks.length >= 1, "incendiary_burst applies knockback");

assert.equal(customWeapons.giveCustomWeapon(1, "thunder_deagle"), true);
nearZombie.knockbacks.length = 0;
harness.mock.emit("weapon_alt_fire", { player: human, weaponEnt: human.activeWeaponEnt, weaponId: WEAPON_IDS.weapon_deagle, cancelled: false, cancel() { this.cancelled = true; } });
assert.ok(nearZombie.knockbacks.length >= 1, "shockwave_push applies radial knockback");

// 9. Snapshot & restore across simulated reze_js_reload
harness.mock._gameTime += 2.0;
customWeapons.snapshotCustomWeaponsLifecycle();
const savedSnap = harness.mock.state.get("customWeapons.runtime");
assert.ok(savedSnap && savedSnap.ownership.length > 0, "snapshot captures active ownership");
customWeapons.cleanupCustomWeapons();
customWeapons.initCustomWeapons();
assert.equal(customWeapons.getPlayerCustomWeapon(1, WEAPON_IDS.weapon_deagle), null);
customWeapons.restoreCustomWeaponsLifecycle();
assert.equal(customWeapons.getPlayerCustomWeapon(1, WEAPON_IDS.weapon_deagle)?.key, "thunder_deagle", "restore recovers ownership");
assert.ok(customWeapons.getAltFireCooldownLeft(1, "thunder_deagle") > 0, "restore recovers cooldown");
assert.equal(customWeapons.getPlayerCustomWeapons(1).length, 2, "both primary and secondary custom weapons restored");

// 10. Vanilla deploy (empty view_model/world_model) keeps stock models intact
const deployVanilla = {
  player: vipHuman,
  weaponEnt: vipHuman.activeWeaponEnt,
  weaponId: WEAPON_IDS.weapon_knife,
  viewModel: "models/v_knife.mdl",
  weaponModel: "models/p_knife.mdl",
  viewBody: 9,
  skin: 9,
  cancelled: false,
  cancel() { this.cancelled = true; },
};
harness.mock.emit("weapon_deploy", deployVanilla);
assert.equal(deployVanilla.viewModel, "models/v_knife.mdl");
assert.equal(deployVanilla.weaponModel, "models/p_knife.mdl");
assert.equal(deployVanilla.viewBody, 0);
assert.equal(deployVanilla.skin, 0);

// 11. /skin reset command + cleanup on infect, death, disconnect, and round reset
harness.mock.emit("client_command", {
  player: vipHuman,
  command: "say",
  args: '"/skin reset weapon_knife"',
  cancelled: false,
  cancel() { this.cancelled = true; },
});
assert.equal(customWeapons.getEquippedSkin(2, "weapon_knife"), null, "/skin reset clears equipped skin");

core.emit("infect_post", { victim: 1, attacker: 3, reason: core.InfectReason.CLAW });
assert.equal(customWeapons.getPlayerCustomWeapon(1, WEAPON_IDS.weapon_deagle), null, "infect clears custom weapons");

assert.equal(customWeapons.giveCustomWeapon(2, "cryo_p90"), true);
core.emit("player_killed_post", { victim: 2, attacker: 3 });
assert.equal(customWeapons.getPlayerCustomWeapon(2, WEAPON_IDS.weapon_p90), null, "death clears custom weapons");

assert.equal(customWeapons.giveCustomWeapon(2, "cryo_p90"), true);
harness.mock.emit("player_disconnect", { playerId: 2, reason: "quit" });
assert.equal(customWeapons.getPlayerCustomWeapon(2, WEAPON_IDS.weapon_p90), null, "disconnect clears custom weapons");

core.emit("round_end", { reason: core.WinReason.HUMANS_SURVIVED });
assert.equal(customWeapons.getPlayerCustomWeapons(2).length, 0, "round_end clears custom weapons");

customWeapons.cleanupCustomWeapons();
console.log("PASS: Custom Weapons, Alt-Fire & Skins");

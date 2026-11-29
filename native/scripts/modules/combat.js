/**
 * ReZE Native — Combat Engine: Knockback, Infection, Damage/Assists & Custom Grenades
 * (`modules/combat.js`)
 *
 * Native implementation:
 * - Knockback: per-weapon KB (`weapons.json` + `core.json`), hitgroup, ducking/airborne,
 *   distance falloff curve, class & stat-modifier scaling, pain-shock control, velocity/Z clamp,
 *   and cancellable/mutable `knockback_pre`
 * - 1-Slash 0-Armor Infection & Damage: armor-breaks-first vs instant-infect, anti-re-infect
 *   spawn/humanize grace, `FL_FROZEN` / First-Zombie frozen attack suppression, Boss kill mode,
 *   friendly-fire & pre-active damage block, per-round Damage & Assist tracker
 * - Pluggable Custom Grenade Registry: `grenade_throw` / `grenade_explode` (trails, custom fuse,
 *   impact detonation), preserving human `napalm`/`frost` bindings across `round_start`
 */

import * as reze from "reze";
import * as cfg from "../core/config.js";
import * as core from "../core/engine.js";
import * as classes from "./classes.js";

// ============================================================================
// Constants
// ============================================================================

const MAX_SLOTS = 33;
const MAX_WEAPONS = 32;

const FL_ONGROUND = 1 << 9;
const FL_FROZEN = 1 << 12;
const FL_DUCKING = 1 << 14;

const DMG_BLAST = 1 << 6;
const DMG_GRENADE = 1 << 24;

const HITGROUP_GENERIC = 0;
const HITGROUP_HEAD = 1;
const HITGROUP_CHEST = 2;
const HITGROUP_STOMACH = 3;
const HITGROUP_LEFTARM = 4;
const HITGROUP_RIGHTARM = 5;
const HITGROUP_LEFTLEG = 6;
const HITGROUP_RIGHTLEG = 7;
const HITGROUP_SHIELD = 8;

const WEAPON_NONE = 0;
const WEAPON_HEGRENADE = 4;
const WEAPON_SMOKEGRENADE = 9;
const WEAPON_FLASHBANG = 25;

const DEFAULT_TRAIL_SPRITE = "sprites/laserbeam.spr";
const ARMOR_HIT_SOUND = "player/bhit_kevlar-1.wav";

const SLOT_WEAPON_MAP = {
  [0]: { classname: "weapon_hegrenade", weaponId: WEAPON_HEGRENADE },
  [1]: { classname: "weapon_flashbang", weaponId: WEAPON_FLASHBANG },
  [2]: { classname: "weapon_smokegrenade", weaponId: WEAPON_SMOKEGRENADE },
};

// ============================================================================
// Module State
// ============================================================================

let initialized = false;

// Cached Knockback configuration
let kbEnabled = true;
let kbBaseScale = 140.0;
let kbRefDamage = 25.0;
let kbDuckMult = 0.75;
let kbAirMult = 1.2;
let kbFalloffMin = 200.0;
let kbFalloffMax = 1400.0;
let kbFalloffMinMul = 0.35;
let kbZBoost = 18.0;
let kbMaxVelocity = 900.0;
let kbMaxZVel = 420.0;
let kbPainShock = 0.85;

const hitgroupMult = new Float32Array([
  1.0,  // HITGROUP_GENERIC
  1.35, // HITGROUP_HEAD
  1.0,  // HITGROUP_CHEST
  1.0,  // HITGROUP_STOMACH
  0.85, // HITGROUP_LEFTARM
  0.85, // HITGROUP_RIGHTARM
  0.75, // HITGROUP_LEFTLEG
  0.75, // HITGROUP_RIGHTLEG
  0.5,  // HITGROUP_SHIELD
]);

const weaponKb = new Float32Array(MAX_WEAPONS);

// Cached Infection & Combat configuration
let blockFriendlyFire = true;
let blockPreActiveDmg = true;
let armorProtects = true;
let armorDrainMult = 1.0;
let armorDrainFixed = 0; // 0 = use damage*armor_drain_mult formula (AMXX default)
let blockHumanFlash = true;
let bossKillsHuman = true;

// AMXX HC_PlayerBlind_Pre (reze_combat.sma:552-560): humans immune to flashbangs when configured.
// Exported for direct unit testing from the standalone self-test suite.
export function onPlayerBlind(ev) {
  if (!blockHumanFlash) return;
  const p = ev.player;
  if (!p || !core.isHuman(p.id)) return;
  ev.cancel();
}
let lastHumanKill = false;
let spawnGraceSec = 0.0;
let humanizeGraceSec = 3.0;
let assistMinRatio = 0.15;

// Per-player trace cache for exact directional bullet knockback
const lastTrace = Array.from({ length: MAX_SLOTS }, () => ({
  dir: { x: 0, y: 0, z: 0 },
  time: 0,
  attackerId: 0,
}));

// Per-round damage & assist tracking
const roundDamage = new Float64Array(MAX_SLOTS);
const damageTo = Array.from({ length: MAX_SLOTS }, () => new Float64Array(MAX_SLOTS));

// Anti-re-infection grace timestamps
const infectGraceUntil = new Float64Array(MAX_SLOTS);

// Pluggable Custom Grenade Registry
/** @type {Array<object>} */
const grenades = [];
/** @type {Map<string, number>} */
const grenadeKeyToId = new Map();
/** @type {Array<Array<number>>} */
const playerGrenades = Array.from({ length: MAX_SLOTS }, () => [-1, -1, -1]);
/** @type {Set<number>} */
const impactGrenadeEnts = new Set();

let trailSpriteIndex = 0;
let hasArmorSound = false;

// ============================================================================
// Helpers
// ============================================================================

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function isValidPlayerId(id) {
  return Number.isInteger(id) && id >= 1 && id <= reze.server.maxPlayers && id < MAX_SLOTS;
}

function normalizeSlot(slot) {
  if (typeof slot === "number" && slot >= 0 && slot <= 2) return slot;
  const s = String(slot || "").trim().toLowerCase();
  if (s === "he" || s === "hegrenade" || s === "fire" || s === "napalm") return 0;
  if (s === "flash" || s === "flashbang" || s === "frost") return 1;
  if (s === "smoke" || s === "smokegrenade" || s === "flare" || s === "jumpbomb") return 2;
  return -1;
}

function normalizeRgb(rgb, fallback = { r: 0, g: 0, b: 0 }) {
  if (!rgb) return fallback;
  if (Array.isArray(rgb) && rgb.length >= 3) {
    return {
      r: clamp(Math.round(Number(rgb[0]) || 0), 0, 255),
      g: clamp(Math.round(Number(rgb[1]) || 0), 0, 255),
      b: clamp(Math.round(Number(rgb[2]) || 0), 0, 255),
    };
  }
  if (typeof rgb === "object") {
    return {
      r: clamp(Math.round(Number(rgb.r) || 0), 0, 255),
      g: clamp(Math.round(Number(rgb.g) || 0), 0, 255),
      b: clamp(Math.round(Number(rgb.b) || 0), 0, 255),
    };
  }
  return fallback;
}

function resolveWeaponIdByName(name) {
  let full = String(name || "").trim().toLowerCase();
  if (!full) return 0;
  if (!full.startsWith("weapon_")) full = `weapon_${full}`;
  const wid = reze.entities.getWeaponIdByName(full);
  return wid > 0 && wid < MAX_WEAPONS ? wid : 0;
}

function resolveAttackWeapon(attacker, inflictor, damageBits) {
  if (attacker && inflictor === attacker.id) {
    return attacker.activeWeaponId || WEAPON_NONE;
  }
  if ((damageBits & (DMG_GRENADE | DMG_BLAST)) !== 0) {
    return WEAPON_HEGRENADE;
  }
  return WEAPON_NONE;
}

function isFrozenAttacker(attacker) {
  if (!attacker) return false;
  if ((attacker.flags & FL_FROZEN) !== 0) return true;
  if (core.isFirstZombieFrozen(attacker.id)) return true;
  return false;
}

function computeDistanceFalloff(dist) {
  if (dist <= kbFalloffMin || kbFalloffMax <= kbFalloffMin) return 1.0;
  if (dist >= kbFalloffMax) return kbFalloffMinMul;
  const t = (dist - kbFalloffMin) / (kbFalloffMax - kbFalloffMin);
  return 1.0 + (kbFalloffMinMul - 1.0) * t;
}

function scaleCombatDamage(attackerId, victimId, damage) {
  const dealt = classes.getStat(attackerId, classes.Stat.DAMAGE_DEALT);
  const taken = classes.getStat(victimId, classes.Stat.DAMAGE_TAKEN);
  return Math.max(0.0, damage * dealt * taken);
}

function clearPlayerGrenades(id) {
  if (id < 1 || id >= MAX_SLOTS) return;
  playerGrenades[id][0] = -1;
  playerGrenades[id][1] = -1;
  playerGrenades[id][2] = -1;
}

function resetPlayerCombatState(id, shouldClearGrenades = true) {
  if (id < 1 || id >= MAX_SLOTS) return;
  lastTrace[id].dir.x = 0;
  lastTrace[id].dir.y = 0;
  lastTrace[id].dir.z = 0;
  lastTrace[id].time = 0;
  lastTrace[id].attackerId = 0;

  roundDamage[id] = 0.0;
  infectGraceUntil[id] = 0.0;
  damageTo[id].fill(0.0);

  if (shouldClearGrenades) {
    clearPlayerGrenades(id);
  }
}

// ============================================================================
// Weapon Knockback Defaults & Config Loading
// ============================================================================

function initDefaultWeaponKb() {
  weaponKb.fill(1.0);
  // Pistols
  weaponKb[1] = 1.05;  // P228
  weaponKb[10] = 1.15; // ELITE
  weaponKb[11] = 1.05; // FIVESEVEN
  weaponKb[16] = 1.05; // USP
  weaponKb[17] = 1.0;  // GLOCK18
  weaponKb[26] = 1.65; // DEAGLE
  // Shotguns
  weaponKb[21] = 2.4;  // M3
  weaponKb[5] = 2.1;   // XM1014
  // SMGs
  weaponKb[7] = 1.15;  // MAC10
  weaponKb[12] = 1.3;  // UMP45
  weaponKb[19] = 1.25; // MP5N
  weaponKb[23] = 1.15; // TMP
  weaponKb[30] = 1.35; // P90
  // Rifles
  weaponKb[8] = 1.4;   // AUG
  weaponKb[14] = 1.3;  // GALIL
  weaponKb[15] = 1.3;  // FAMAS
  weaponKb[22] = 1.4;  // M4A1
  weaponKb[27] = 1.4;  // SG552
  weaponKb[28] = 1.45; // AK47
  // Snipers & MG
  weaponKb[3] = 1.8;   // SCOUT
  weaponKb[13] = 1.55; // SG550
  weaponKb[18] = 2.25; // AWP
  weaponKb[20] = 1.45; // M249
  weaponKb[24] = 1.55; // G3SG1
  // Utility / Melee
  weaponKb[29] = 0.6;  // KNIFE
  weaponKb[4] = 2.0;   // HEGRENADE
}

function applyWeaponKbMap(mapObj) {
  if (!mapObj || typeof mapObj !== "object" || Array.isArray(mapObj)) return;
  for (const [k, v] of Object.entries(mapObj)) {
    const num = Number(v);
    if (!Number.isFinite(num) || num < 0) continue;
    const wid = resolveWeaponIdByName(k);
    if (wid > 0 && wid < MAX_WEAPONS) {
      weaponKb[wid] = num;
    }
  }
}

function applyWeaponKbArray(arr) {
  if (!Array.isArray(arr)) return;
  for (const entry of arr) {
    if (!entry || typeof entry !== "object") continue;
    const wpnName = entry.weapon || entry.classname || "";
    const kb = Number(entry.knockback);
    if (!wpnName || !Number.isFinite(kb) || kb < 0) continue;
    const wid = resolveWeaponIdByName(wpnName);
    if (wid > 0 && wid < MAX_WEAPONS) {
      weaponKb[wid] = kb;
    }
  }
}

function loadCombatConfig() {
  initDefaultWeaponKb();

  kbEnabled = Boolean(cfg.get("combat.knockback.enabled", true));
  kbBaseScale = Number(cfg.get("combat.knockback.base_scale", 140.0)) || 140.0;
  kbRefDamage = Math.max(1.0, Number(cfg.get("combat.knockback.reference_damage", 25.0)) || 25.0);
  kbDuckMult = Number(cfg.get("combat.knockback.duck_mult", 0.75));
  kbAirMult = Number(cfg.get("combat.knockback.airborne_mult", 1.2));
  kbFalloffMin = Number(cfg.get("combat.knockback.falloff_min_dist", 200.0));
  kbFalloffMax = Number(cfg.get("combat.knockback.falloff_max_dist", 1400.0));
  kbFalloffMinMul = clamp(Number(cfg.get("combat.knockback.falloff_min_mult", 0.35)), 0.0, 2.0);
  kbZBoost = Number(cfg.get("combat.knockback.z_boost", 18.0));
  kbMaxVelocity = Math.max(100.0, Number(cfg.get("combat.knockback.max_velocity", 900.0)) || 900.0);
  kbMaxZVel = Math.max(100.0, Number(cfg.get("combat.knockback.max_z_velocity", 420.0)) || 420.0);
  kbPainShock = clamp(Number(cfg.get("combat.knockback.pain_shock", 0.85)), 0.1, 1.0);

  hitgroupMult[HITGROUP_GENERIC] = Number(cfg.get("combat.knockback.hitgroup.generic", 1.0));
  hitgroupMult[HITGROUP_HEAD] = Number(cfg.get("combat.knockback.hitgroup.head", 1.35));
  hitgroupMult[HITGROUP_CHEST] = Number(cfg.get("combat.knockback.hitgroup.chest", 1.0));
  hitgroupMult[HITGROUP_STOMACH] = Number(cfg.get("combat.knockback.hitgroup.stomach", 1.0));
  const armMult = Number(cfg.get("combat.knockback.hitgroup.arms", 0.85));
  const legMult = Number(cfg.get("combat.knockback.hitgroup.legs", 0.75));
  hitgroupMult[HITGROUP_LEFTARM] = armMult;
  hitgroupMult[HITGROUP_RIGHTARM] = armMult;
  hitgroupMult[HITGROUP_LEFTLEG] = legMult;
  hitgroupMult[HITGROUP_RIGHTLEG] = legMult;

  blockFriendlyFire = Boolean(cfg.get("combat.block_friendly_fire", true));
  blockPreActiveDmg = Boolean(cfg.get("combat.block_pre_active_damage", true));
  armorProtects = Boolean(cfg.get("combat.infection.armor_protects", true));
  armorDrainMult = Math.max(0.0, Number(cfg.get("combat.infection.armor_drain_mult", 1.0)) || 0.0);
  // AMXX default 0 = "use damage*mult formula" (reze_combat.sma:1089)
  armorDrainFixed = Math.max(0, Math.round(Number(cfg.get("combat.infection.armor_drain_per_hit", 0)) || 0));
  blockHumanFlash = Boolean(cfg.get("combat.grenades.block_human_flash", true));
  bossKillsHuman = Boolean(cfg.get("combat.infection.boss_kills_human", true));
  lastHumanKill = Boolean(cfg.get("combat.infection.last_human_kill", false));
  spawnGraceSec = Math.max(0.0, Number(cfg.get("combat.infection.spawn_grace", 0.0)) || 0.0);
  humanizeGraceSec = Math.max(0.0, Number(cfg.get("combat.infection.humanize_grace", 3.0)) || 0.0);
  assistMinRatio = clamp(Number(cfg.get("combat.assist.min_ratio", 0.15)) || 0.15, 0.01, 1.0);

  // Per-weapon knockback overrides from core/map JSON and weapons.json domain
  const weaponsDom = cfg.getDomain("weapons");
  if (weaponsDom && typeof weaponsDom === "object") {
    applyWeaponKbMap(weaponsDom.knockback || weaponsDom.knockback_powers);
    applyWeaponKbArray(weaponsDom.primary || weaponsDom.primaries);
    applyWeaponKbArray(weaponsDom.secondary || weaponsDom.secondaries);
    applyWeaponKbArray(weaponsDom.weapons);
  }
  applyWeaponKbMap(cfg.get("combat.knockback.weapons", null));
}

function precacheCombatAssets() {
  const trailPath = String(cfg.get("combat.grenades.trail_sprite", DEFAULT_TRAIL_SPRITE) || DEFAULT_TRAIL_SPRITE);
  // DEFAULT_TRAIL_SPRITE lives in valve/, outside the cstrike/ tree fileExists()
  // scans — never guard base valve/ assets; only verify custom overrides.
  const effectiveTrail =
    trailPath === DEFAULT_TRAIL_SPRITE || reze.server.fileExists(trailPath) ? trailPath : DEFAULT_TRAIL_SPRITE;
  trailSpriteIndex = reze.server.precacheModel(effectiveTrail);

  if (reze.server.fileExists(`sound/${ARMOR_HIT_SOUND}`)) {
    reze.server.precacheSound(ARMOR_HIT_SOUND);
    hasArmorSound = true;
  }
}

// ============================================================================
// Public Knockback, Damage, Assist & Grace API
// ============================================================================

export function getWeaponKb(weaponId) {
  const wid = Number(weaponId);
  return wid >= 0 && wid < MAX_WEAPONS ? weaponKb[wid] : 1.0;
}

export function setWeaponKb(weaponId, power) {
  const wid = Number(weaponId);
  const pwr = Number(power);
  if (wid < 0 || wid >= MAX_WEAPONS || !Number.isFinite(pwr) || pwr < 0) return false;
  weaponKb[wid] = pwr;
  return true;
}

export function applyKnockback(victimId, attackerId, force, dir, zBoost = 0.0) {
  if (!isValidPlayerId(victimId) || force <= 0.0 || !dir) return;
  const victim = reze.players.byId(victimId);
  if (!victim || !victim.alive) return;

  const norm = reze.vec.normalize(dir);
  if (reze.vec.length(norm) < 0.0001) return;

  const delta = {
    x: norm.x * force,
    y: norm.y * force,
    z: norm.z * force + zBoost,
  };
  victim.applyKnockback(delta, attackerId || 0, kbMaxVelocity, kbMaxZVel);
}

export function getRoundDamage(id) {
  return isValidPlayerId(id) ? roundDamage[id] : 0.0;
}

export function getDamageTo(attackerId, victimId) {
  if (!isValidPlayerId(attackerId) || !isValidPlayerId(victimId)) return 0.0;
  return damageTo[attackerId][victimId];
}

export function getTopDamager() {
  const maxPlayers = Math.min(reze.server.maxPlayers, MAX_SLOTS - 1);
  let bestId = 0;
  let bestDamage = 0.0;
  for (let id = 1; id <= maxPlayers; id++) {
    const p = reze.players.byId(id);
    if (p && p.connected && roundDamage[id] > bestDamage) {
      bestDamage = roundDamage[id];
      bestId = id;
    }
  }
  return { id: bestId, damage: bestDamage };
}

export function getAssister(victimId, killerId = 0, minRatio = assistMinRatio) {
  if (!isValidPlayerId(victimId)) return 0;

  let maxHp = classes.getStat(victimId, classes.Stat.MAX_HEALTH);
  if (maxHp <= 0.0) {
    const vp = reze.players.byId(victimId);
    maxHp = vp && vp.maxHealth > 0 ? vp.maxHealth : 100.0;
  }

  const threshold = maxHp * Math.max(0.0, Number(minRatio) || 0.0);
  const maxPlayers = Math.min(reze.server.maxPlayers, MAX_SLOTS - 1);
  let bestId = 0;
  let bestDmg = 0.0;

  for (let id = 1; id <= maxPlayers; id++) {
    if (id === killerId || id === victimId) continue;
    const p = reze.players.byId(id);
    if (!p || !p.connected) continue;
    const dmg = damageTo[id][victimId];
    if (dmg > bestDmg && dmg >= threshold) {
      bestDmg = dmg;
      bestId = id;
    }
  }

  return bestId;
}

export function hasGrace(id) {
  if (!isValidPlayerId(id)) return false;
  return infectGraceUntil[id] > reze.server.gameTime;
}

export function setGrace(id, seconds) {
  if (!isValidPlayerId(id)) return;
  const dur = Number(seconds) || 0.0;
  infectGraceUntil[id] = dur > 0.0 ? reze.server.gameTime + dur : 0.0;
}

// ============================================================================
// Knockback Computation
// ============================================================================

function processKnockbackV2(victim, attacker, weaponId, damage, hitgroup) {
  const wpnKbVal = weaponId >= 0 && weaponId < MAX_WEAPONS ? weaponKb[weaponId] : 1.0;
  if (wpnKbVal <= 0.0) return;

  const hgMult = hitgroup >= 0 && hitgroup < hitgroupMult.length ? hitgroupMult[hitgroup] : 1.0;
  const flags = victim.flags;
  const stanceMult = (flags & FL_DUCKING) !== 0 ? kbDuckMult : 1.0;
  const airMult = (flags & FL_ONGROUND) === 0 ? kbAirMult : 1.0;

  const attOrigin = attacker.origin;
  const vicOrigin = victim.origin;
  const dist = reze.vec.distance(attOrigin, vicOrigin);
  const distMult = computeDistanceFalloff(dist);

  const kbDealt = classes.getStat(attacker.id, classes.Stat.KNOCKBACK_DEALT);
  const kbTaken = classes.getStat(victim.id, classes.Stat.KNOCKBACK_TAKEN);

  let force =
    kbBaseScale *
    wpnKbVal *
    (damage / kbRefDamage) *
    hgMult *
    stanceMult *
    airMult *
    distMult *
    kbDealt *
    kbTaken;

  const preEv = core.emit("knockback_pre", {
    victimId: victim.id,
    attackerId: attacker.id,
    victim,
    attacker,
    weaponId,
    hitgroup,
    force,
    cancelled: false,
    cancel() {
      this.cancelled = true;
    },
  });

  if (!preEv || preEv.cancelled) return;
  force = Number(preEv.force);
  if (!Number.isFinite(force) || force <= 0.0) return;

  const tr = lastTrace[victim.id];
  let dir;
  if (tr.attackerId === attacker.id && reze.server.gameTime - tr.time <= 0.05) {
    dir = tr.dir;
  } else {
    dir = reze.vec.sub(vicOrigin, attOrigin);
  }

  const zBoost = (flags & FL_ONGROUND) !== 0 ? kbZBoost : 0.0;
  applyKnockback(victim.id, attacker.id, force, dir, zBoost);
}

// ============================================================================
// Pluggable Custom Grenade Registry
// ============================================================================

export function registerGrenade(spec) {
  if (!spec || typeof spec !== "object") return -1;
  const key = String(spec.key || "").trim();
  const slot = normalizeSlot(spec.slot);
  if (!key || slot === -1) return -1;

  const def = {
    id: -1,
    key,
    name: String(spec.name || key),
    slot,
    trailRgb: normalizeRgb(spec.trailRgb ?? spec.trail_rgb, { r: 255, g: 255, b: 255 }),
    glowRgb: normalizeRgb(spec.glowRgb ?? spec.glow_rgb, { r: 0, g: 0, b: 0 }),
    fuseTime: spec.fuseTime !== undefined ? Number(spec.fuseTime) : Number(spec.fuse_time ?? -1.0),
    detonateOnImpact: Boolean(spec.detonateOnImpact ?? spec.detonate_on_impact ?? spec.impact_detonate ?? false),
    onThrow: typeof spec.onThrow === "function" ? spec.onThrow : null,
    onExplode: typeof spec.onExplode === "function" ? spec.onExplode : null,
  };

  const existingId = grenadeKeyToId.get(key);
  if (existingId !== undefined) {
    def.id = existingId;
    grenades[existingId] = def;
    return existingId;
  }

  const newId = grenades.length;
  def.id = newId;
  grenades.push(def);
  grenadeKeyToId.set(key, newId);
  return newId;
}

export function findGrenade(keyOrId) {
  if (typeof keyOrId === "number") {
    return keyOrId >= 0 && keyOrId < grenades.length ? grenades[keyOrId] : null;
  }
  const id = grenadeKeyToId.get(String(keyOrId || ""));
  return id !== undefined ? grenades[id] : null;
}

export function setPlayerGrenade(id, slot, keyOrId) {
  if (!isValidPlayerId(id)) return false;
  const s = normalizeSlot(slot);
  if (s === -1) return false;

  if (keyOrId === null || keyOrId === undefined || keyOrId === "" || keyOrId === -1) {
    playerGrenades[id][s] = -1;
    return true;
  }

  const g = findGrenade(keyOrId);
  if (!g || g.slot !== s) return false;
  playerGrenades[id][s] = g.id;
  return true;
}

export function getPlayerGrenade(id, slot) {
  if (!isValidPlayerId(id)) return null;
  const s = normalizeSlot(slot);
  if (s === -1) return null;
  const gid = playerGrenades[id][s];
  return gid >= 0 && gid < grenades.length ? grenades[gid].key : null;
}

export function giveGrenade(id, keyOrId, count = 1) {
  if (!isValidPlayerId(id) || count <= 0) return false;
  const p = reze.players.byId(id);
  if (!p || !p.alive) return false;
  const g = findGrenade(keyOrId);
  if (!g) return false;

  const slotInfo = SLOT_WEAPON_MAP[g.slot];
  if (!slotInfo) return false;

  playerGrenades[id][g.slot] = g.id;
  const curAmmo = p.getBpAmmo(slotInfo.weaponId);
  if (!p.hasItem(slotInfo.classname)) {
    p.giveItem(slotInfo.classname, 0); // GiveType.Append
  }
  p.setBpAmmo(slotInfo.weaponId, curAmmo + count);
  return true;
}

export function getEntityGrenade(entId) {
  const ent = reze.entities.byId(entId);
  if (!ent || !ent.valid) return null;
  const tag = ent.getIntUser(4);
  if (tag <= 0) return null;
  const gid = tag - 1;
  return gid >= 0 && gid < grenades.length ? grenades[gid] : null;
}

// Test-inspection helpers for impactGrenadeEnts (worldspawn touch regression tests)
export function trackImpactGrenade(entId) {
  if (entId > 0) impactGrenadeEnts.add(entId);
}

export function isImpactGrenadeTracked(entId) {
  return impactGrenadeEnts.has(entId);
}

// ============================================================================
// Module Initialization & Event Hooks
// ============================================================================

export function initCombat() {
  if (initialized) return;
  initialized = true;

  loadCombatConfig();
  precacheCombatAssets();

  cfg.onReload(() => {
    loadCombatConfig();
  });

  reze.on("map_start", () => {
    impactGrenadeEnts.clear();
    loadCombatConfig();
    precacheCombatAssets();
  });

  reze.on("player_putinserver", (p) => {
    if (p) resetPlayerCombatState(p.id, true);
  });

  reze.on("player_disconnect", (ev) => {
    const id = ev.playerId;
    resetPlayerCombatState(id, true);
    for (let i = 1; i < MAX_SLOTS; i++) {
      damageTo[i][id] = 0.0;
    }
  });

  // Preserve custom grenade slot bindings applied during spawn inside RestartRound!
  core.on("round_start", () => {
    impactGrenadeEnts.clear();
    for (let id = 1; id < MAX_SLOTS; id++) {
      resetPlayerCombatState(id, false);
    }
  });

  // Persist per-player custom grenade bindings across reze_js_reload: this
  // module's playerGrenades table is rebuilt on every JS eval, but reze.state
  // survives the context swap. Stored by grenade key (not id) so the registry
  // rebuild order cannot corrupt the mapping.
  reze.on("before_reload", () => {
    reze.state.set(
      "combat.playerGrenadeBinds",
      playerGrenades.map((row) => row.map((gid) => (gid >= 0 && grenades[gid] ? grenades[gid].key : null)))
    );
  });
  reze.on("after_reload", () => {
    const snap = reze.state.get("combat.playerGrenadeBinds");
    if (Array.isArray(snap)) {
      for (let id = 0; id < MAX_SLOTS && id < snap.length; id++) {
        const row = snap[id];
        if (!Array.isArray(row)) continue;
        for (let s = 0; s < row.length && s < 3; s++) {
          if (row[s]) setPlayerGrenade(id, s, row[s]);
        }
      }
    }
    if (typeof reze.state.delete === "function") reze.state.delete("combat.playerGrenadeBinds");
    else reze.state.del("combat.playerGrenadeBinds");
  });

  core.on("player_spawn_post", ({ id, team }) => {
    if (!isValidPlayerId(id)) return;
    if (team === core.Team.HUMAN && spawnGraceSec > 0.0) {
      setGrace(id, spawnGraceSec);
    } else if (team === core.Team.ZOMBIE) {
      infectGraceUntil[id] = 0.0;
    }
  });

  core.on("infect_pre", (ev) => {
    const victimId = ev.victim ?? ev.id;
    const attackerId = ev.attacker ?? 0;
    const reason = ev.reason;
    if (!isValidPlayerId(victimId)) return;

    if (reason === core.InfectReason.CLAW && isValidPlayerId(attackerId)) {
      const att = reze.players.byId(attackerId);
      if (isFrozenAttacker(att)) {
        ev.cancel();
        return;
      }
    }

    if (
      (reason === core.InfectReason.CLAW || reason === core.InfectReason.GRENADE) &&
      hasGrace(victimId)
    ) {
      ev.cancel();
    }
  });

  core.on("infect_post", ({ victim, attacker }) => {
    if (!isValidPlayerId(victim)) return;

    if (isValidPlayerId(attacker) && attacker !== victim) {
      const assisterId = getAssister(victim, attacker, assistMinRatio);
      if (assisterId > 0) {
        core.emit("assist", {
          assisterId,
          killerId: attacker,
          victimId: victim,
          damageDealt: damageTo[assisterId][victim],
        });
      }
    }

    for (let i = 1; i < MAX_SLOTS; i++) {
      damageTo[i][victim] = 0.0;
    }
    infectGraceUntil[victim] = 0.0;
    clearPlayerGrenades(victim);
  });

  core.on("humanize_post", ({ id, reason }) => {
    if (!isValidPlayerId(id)) return;
    if (reason === core.HumanReason.SPAWN) {
      if (spawnGraceSec > 0.0) setGrace(id, spawnGraceSec);
    } else if (humanizeGraceSec > 0.0) {
      setGrace(id, humanizeGraceSec);
    }

    for (let i = 1; i < MAX_SLOTS; i++) {
      damageTo[i][id] = 0.0;
    }
    if (reason !== core.HumanReason.SPAWN) {
      clearPlayerGrenades(id);
    }
  });

  core.on("player_killed_post", ({ victim, attacker }) => {
    const victimId = typeof victim === "number" ? victim : victim?.id;
    const attackerId = typeof attacker === "number" ? attacker : attacker?.id || 0;
    if (!isValidPlayerId(victimId)) return;

    const assisterId = getAssister(victimId, attackerId, assistMinRatio);
    if (assisterId > 0) {
      core.emit("assist", {
        assisterId,
        killerId: attackerId,
        victimId,
        damageDealt: damageTo[assisterId][victimId],
      });
    }

    for (let i = 1; i < MAX_SLOTS; i++) {
      damageTo[i][victimId] = 0.0;
    }
  });

  // ==========================================================================
  // Native ReGameDLL Combat Hooks
  // ==========================================================================

  reze.on("player_trace_attack", (ev) => {
    if (!ev.victim || !ev.attacker) return;
    const vid = ev.victim.id;
    if (vid < 1 || vid >= MAX_SLOTS) return;
    lastTrace[vid].dir = { x: ev.dir.x, y: ev.dir.y, z: ev.dir.z };
    lastTrace[vid].time = reze.server.gameTime;
    lastTrace[vid].attackerId = ev.attacker.id;
  });

  reze.on("player_take_damage_impulse", (ev) => {
    if (!ev.victim || !ev.attacker) return;
    if (core.isZombie(ev.victim.id) && core.isHuman(ev.attacker.id)) {
      if (kbEnabled) {
        ev.knockbackForce = 0.0;
      }
      ev.velModifier = kbPainShock;
    }
  });

  reze.on("player_take_damage", (ev) => {
    const victim = ev.victim;
    const attacker = ev.attacker;
    if (!victim || !victim.alive || !attacker || attacker.id === victim.id) return;

    // Suppress PvP damage prior to ACTIVE state
    if (blockPreActiveDmg) {
      const st = core.getState();
      if (st === core.State.WAITING || st === core.State.WARMUP || st === core.State.COUNTDOWN) {
        ev.cancel();
        return;
      }
    }

    const victimTeam = core.getTeam(victim.id);
    const attackerTeam = core.getTeam(attacker.id);

    // Suppress same-team friendly fire
    if (blockFriendlyFire && victimTeam !== core.Team.NONE && victimTeam === attackerTeam) {
      ev.cancel();
      return;
    }

    // Zombie -> Human melee / infection handling
    if (attackerTeam === core.Team.ZOMBIE && victimTeam === core.Team.HUMAN) {
      // Frozen zombies (First-Zombie in_place_freeze or Frost Grenade) cannot damage or infect
      if (isFrozenAttacker(attacker)) {
        ev.cancel();
        return;
      }

      const dmgPre = core.emit("damage_pre", {
        victimId: victim.id,
        attackerId: attacker.id,
        victim,
        attacker,
        damage: ev.damage,
        rawOverride: false,
        hitgroup: ev.hitgroup,
        damageBits: ev.damageBits,
      });
      const baseDmg = dmgPre ? Number(dmgPre.damage) : Number(ev.damage);
      const scaledDmg =
        dmgPre && dmgPre.rawOverride
          ? Math.max(0.0, Number.isFinite(baseDmg) ? baseDmg : 0.0)
          : scaleCombatDamage(attacker.id, victim.id, Number.isFinite(baseDmg) ? baseDmg : ev.damage);

      // Boss/Nemesis kills instead of infecting when configured
      if (bossKillsHuman && core.isBoss(attacker.id)) {
        ev.damage = scaledDmg;
        if (scaledDmg > 0.0) {
          roundDamage[attacker.id] += scaledDmg;
          damageTo[attacker.id][victim.id] += scaledDmg;
          core.emit("damage_dealt", {
            victimId: victim.id,
            attackerId: attacker.id,
            victim,
            attacker,
            weaponId: resolveAttackWeapon(attacker, ev.inflictor, ev.damageBits),
            damage: scaledDmg,
            hitgroup: ev.hitgroup,
            damageBits: ev.damageBits,
          });
        }
        return;
      }

      // Optional last-human lethal kill mode — still tracked as damage (AMXX HC_TakeDamage_Post:468-503)
      if (lastHumanKill && core.getCounts().aliveHumans <= 1) {
        ev.damage = scaledDmg;
        if (scaledDmg > 0.0) {
          roundDamage[attacker.id] += scaledDmg;
          damageTo[attacker.id][victim.id] += scaledDmg;
          core.emit("damage_dealt", {
            victimId: victim.id,
            attackerId: attacker.id,
            victim,
            attacker,
            weaponId: resolveAttackWeapon(attacker, ev.inflictor, ev.damageBits),
            damage: scaledDmg,
            hitgroup: ev.hitgroup,
            damageBits: ev.damageBits,
          });
        }
        return;
      }

      // Anti-re-infection grace window
      if (hasGrace(victim.id)) {
        ev.cancel();
        return;
      }

      // Armor-breaks-first shield mode (0 armor = immediate 1-slash infection!)
      if (armorProtects) {
        const curArmor = victim.armor;
        if (curArmor > 0) {
          const baseDrain = armorDrainFixed > 0 ? armorDrainFixed : Math.max(15, Math.round(scaledDmg * armorDrainMult));
          const drainEv = core.emit("armor_drain_pre", { victimId: victim.id, attackerId: attacker.id, drain: baseDrain });
          const drain = Math.max(0, Math.round(drainEv ? Number(drainEv.drain) || 0 : baseDrain));
          const nextArmor = Math.max(0, curArmor - drain);
          victim.setArmor(nextArmor, nextArmor > 0 ? victim.armorType : 0);

          if (hasArmorSound) {
            reze.sound.emit(victim.id, 0, 6, ARMOR_HIT_SOUND, 1.0, 0.8, 0, 100);
          }
          // AMXX EmitArmorShieldEffect (reze_combat.sma:725-740): TE_SPARKS at victim origin
          reze.fx.sparks(victim.origin);

          const absorbed = curArmor - nextArmor;
          if (absorbed > 0) {
            roundDamage[attacker.id] += absorbed;
            damageTo[attacker.id][victim.id] += absorbed;
            core.emit("armor_absorbed", { victimId: victim.id, attackerId: attacker.id, absorbed, remainingArmor: nextArmor });
          }

          ev.cancel();
          return;
        }
      }

      // 0 armor -> immediate 1-slash infection; suppress raw claw damage
      core.infect(victim.id, attacker.id, core.InfectReason.CLAW, false);
      ev.cancel();
      return;
    }

    // Human -> Zombie damage scaling, tracking & Knockback
    if (attackerTeam === core.Team.HUMAN && victimTeam === core.Team.ZOMBIE) {
      const scaledDmg = scaleCombatDamage(attacker.id, victim.id, ev.damage);
      ev.damage = scaledDmg;

      if (scaledDmg > 0.0) {
        const weaponId = resolveAttackWeapon(attacker, ev.inflictor, ev.damageBits);
        roundDamage[attacker.id] += scaledDmg;
        damageTo[attacker.id][victim.id] += scaledDmg;

        core.emit("damage_dealt", {
          victimId: victim.id,
          attackerId: attacker.id,
          victim,
          attacker,
          weaponId,
          damage: scaledDmg,
          hitgroup: ev.hitgroup,
          damageBits: ev.damageBits,
        });

        if (kbEnabled) {
          processKnockbackV2(victim, attacker, weaponId, scaledDmg, ev.hitgroup);
        }
      }
    }
  });

  // AMXX HC_PlayerBlind_Pre (reze_combat.sma:552-560): humans immune to flashbangs when configured
  reze.on("player_blind", onPlayerBlind);

  // ==========================================================================
  // Pluggable Custom Grenade Hooks
  // ==========================================================================

  reze.on("grenade_throw", (ev) => {
    const p = ev.player;
    if (!p || !isValidPlayerId(p.id)) return;
    const slot = ev.slot;
    if (slot < 0 || slot > 2) return;

    const gid = playerGrenades[p.id][slot];
    if (gid < 0 || gid >= grenades.length) return;

    const def = grenades[gid];
    const ent = reze.entities.byId(ev.grenadeEnt);
    if (!ent || !ent.valid) return;

    // Tag grenade entity with 1-based custom grenade ID
    ent.setIntUser(4, gid + 1);

    // Optional glow shell (AMXX reze_combat.sma:838-847: renderfx=GlowShell, renderamt=16)
    if (def.glowRgb.r !== 0 || def.glowRgb.g !== 0 || def.glowRgb.b !== 0) {
      ent.setRendering(19, def.glowRgb, 0, 16); // kRenderFxGlowShell=19, kRenderNormal=0
    }

    // Optional beam trail
    if (
      trailSpriteIndex > 0 &&
      (def.trailRgb.r !== 0 || def.trailRgb.g !== 0 || def.trailRgb.b !== 0)
    ) {
      reze.fx.beamFollow(ev.grenadeEnt, trailSpriteIndex, 10, 6, def.trailRgb, 200);
    }

    // Optional custom fuse duration
    if (def.fuseTime >= 0.0) {
      ev.fuseTime = def.fuseTime;
    }

    if (def.detonateOnImpact) {
      impactGrenadeEnts.add(ev.grenadeEnt);
    }

    const payload = {
      id: p.id,
      player: p,
      entId: ev.grenadeEnt,
      entity: ent,
      grenadeId: gid,
      grenadeKey: def.key,
      slot,
    };
    if (def.onThrow) {
      try {
        def.onThrow(payload);
      } catch (err) {
        reze.server.error(`[ReZE Combat] Grenade '${def.key}' onThrow error: ${err}`);
      }
    }
    core.emit("grenade_throw", payload);
  });

  // Impact detonation support for custom impact grenades (e.g. Jump Bomb)
  // AMXX Grenade_ImpactTouch (reze_combat.sma:879-897): forces BOTH dmgtime=now and nextthink=now+0.001
  reze.on("entity_touch", (ev) => {
    // O(1) idle guard first — zero native property access on non-grenade touches
    if (impactGrenadeEnts.size === 0 || !ev || !ev.entity) return;
    if (!impactGrenadeEnts.has(ev.entity.id)) return;
    if (ev.other === ev.entity.owner) return;

    impactGrenadeEnts.delete(ev.entity.id);
    const now = reze.server.gameTime;
    ev.entity.dmgtime = now;
    ev.entity.setNextThink(now + 0.001);
  });

  reze.on("grenade_explode", (ev) => {
    impactGrenadeEnts.delete(ev.grenadeEnt);
    const def = getEntityGrenade(ev.grenadeEnt);
    if (!def) return;

    const ownerId = ev.owner ? ev.owner.id : 0;
    const payload = {
      ownerId,
      owner: ev.owner,
      entId: ev.grenadeEnt,
      grenadeId: def.id,
      grenadeKey: def.key,
      slot: ev.slot,
      origin: ev.origin,
      cancelled: false,
      cancel() {
        this.cancelled = true;
      },
    };

    if (def.onExplode) {
      try {
        def.onExplode(payload);
      } catch (err) {
        reze.server.error(`[ReZE Combat] Grenade '${def.key}' onExplode error: ${err}`);
      }
    }

    core.emit("grenade_explode", payload);

    if (payload.cancelled) {
      const ent = reze.entities.byId(ev.grenadeEnt);
      if (ent && ent.valid) {
        ent.setIntUser(4, 0);
      }
      ev.cancel();
    }
  });
}

/**
 * ReZE Native — Arena Boss Abilities Addon (`addons/boss_abilities.js`)
 *
 * Step 2 of the native bosses feature: CS:GO / CS2-style telegraphed boss
 * attacks, pure-JS homing plasma orbs, an enraged phase (<35% HP) and preset
 * ability kits. Pure JS on top of the Step 1 boss entity (`addons/bosses.js`):
 * no custom assets — only stock HL / CS 1.6 sprites & sounds.
 *
 * Abilities (all telegraphed with floor rings / lane rails + DHUD warnings):
 * - `slam`         — radial shockwave slam; jump over it (clears if z >= floorZ + 68).
 * - `laser_sweep`  — native swept boss beam (`reze.lasers.spawn`, tag
 *                    "boss_laser"); LOW beam => jump, HIGH double-rail => crouch.
 *                    Enraged bosses fire a second opposite-height beam 650ms later.
 * - `vortex`       — alternating gravity pull / shock push (gonarch starts push).
 * - `plasma_orbs`  — pure-JS homing orbs ticked at 10 Hz; sidestep them.
 * - `charge`       — telegraphed bull-rush dash along a lane; sidestep it.
 *
 * Damage from abilities is non-lethal in test mode (0 damage, knockback + FX
 * still applied) and respects `bosses.hit_zombies` + zone-editor sessions.
 * `reze.on("laser_hit")` routes native boss-laser hits through the same damage
 * helper via `bossLaserMeta`.
 */

import * as reze from "reze";
import * as cfg from "../core/config.js";
import * as core from "../core/engine.js";
import * as hud from "../modules/hud.js";
import * as zoneEditor from "../modules/zone_editor.js";
import { canHurtPlayer, markPlayerHurt, selectBestAbility } from "./boss_ai.js";
import { startSlam, tickSlam } from "./boss_abilities/slam.js";
import { startLaserSweep } from "./boss_abilities/laser_sweep.js";
import { startVortex, tickVortex } from "./boss_abilities/vortex.js";
import { ORB_TICK_DT, startPlasmaOrbs, tickOrbs } from "./boss_abilities/plasma_orbs.js";
import { startCharge, tickCharge } from "./boss_abilities/charge.js";

// ============================================================================
// Constants & Stock Assets (100% vanilla CS 1.6 / HL assets, zero downloads)
// ============================================================================

const SPR_SHOCKWAVE = "sprites/shockwave.spr";
const SPR_LASERBEAM = "sprites/laserbeam.spr";
const SPR_LGTNING = "sprites/lgtning.spr";
const SPR_GLOW = "sprites/glow01.spr";
const SND_FALLBACK = "buttons/blip1.wav";

const RING_SEGMENTS = 12;

export const ABILITY_KEYS = ["slam", "laser_sweep", "vortex", "plasma_orbs", "charge"];

export const PRESET_ABILITIES = {
  gargantua: ["slam", "laser_sweep", "charge"],
  controller: ["vortex", "plasma_orbs", "laser_sweep"],
  agrunt: ["charge", "plasma_orbs", "slam"],
  gonarch: ["slam", "vortex", "plasma_orbs"],
};

const customAbilities = new Map();

/** Return all built-in and custom registered ability keys. */
export function getAbilityKeys() {
  return [...ABILITY_KEYS, ...customAbilities.keys()];
}

/**
 * Register a custom boss ability (`{ start, tick?, cleanup?, score?, presets? }`).
 * Returns an idempotent `unregister()` callback.
 */
export function registerBossAbility(key, def) {
  const k = String(key || "").trim().toLowerCase();
  if (!k) throw new TypeError("registerBossAbility(key, def) requires a non-empty key");
  if (ABILITY_KEYS.includes(k)) {
    throw new Error(`Cannot overwrite built-in boss ability '${k}'`);
  }
  if (!def || typeof def.start !== "function") {
    throw new TypeError(`Boss ability '${k}' requires a start(boss, target, now, rt) function`);
  }

  const addedPresets = [];
  if (Array.isArray(def.presets)) {
    for (const pKey of def.presets) {
      const pk = String(pKey || "").trim().toLowerCase();
      if (pk && Array.isArray(PRESET_ABILITIES[pk]) && !PRESET_ABILITIES[pk].includes(k)) {
        PRESET_ABILITIES[pk].push(k);
        addedPresets.push(pk);
      }
    }
  }

  const entry = {
    key: k,
    start: def.start,
    tick: typeof def.tick === "function" ? def.tick : null,
    cleanup: typeof def.cleanup === "function" ? def.cleanup : null,
    score: typeof def.score === "function" ? def.score : null,
  };
  customAbilities.set(k, entry);

  return () => {
    if (customAbilities.get(k) === entry) {
      customAbilities.delete(k);
      for (const pk of addedPresets) {
        const kit = PRESET_ABILITIES[pk];
        if (Array.isArray(kit)) {
          const idx = kit.indexOf(k);
          if (idx >= 0) kit.splice(idx, 1);
        }
      }
    }
  };
}

// ============================================================================
// Module State
// ============================================================================

let initialized = false;
let sprShockwave = 0;
let sprLaserbeam = 0;
let sprLgtning = 0;
let sprGlow = 0;
const snd = {}; // resolved (fileExists-checked + precached) sound paths

const bossStates = new Map(); // bossEntId -> per-boss ability state
const bossLaserMeta = new Map(); // laserId -> { bossEntId, dmg, knockback, testMode, color }

const abilityRuntime = {
  SND_FALLBACK,
  SPR_GLOW,
  snd,
  bossLaserMeta,
  clamp,
  getOrCreateState,
  bossEntPos,
  setBossAnim,
  holdMotor,
  releaseMotor,
  isEligibleTarget,
  applyAbilityDamage,
  drawTelegraphRing,
  nearestEligible,
  computeLeadAim,
  broadcastAbilityDhud,
  get sprShockwave() {
    return sprShockwave;
  },
  get sprLaserbeam() {
    return sprLaserbeam;
  },
  get sprLgtning() {
    return sprLgtning;
  },
  get sprGlow() {
    return sprGlow;
  },
};

// ============================================================================
// Helpers
// ============================================================================

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function resolveSound(path) {
  const p = reze.server.fileExists(path) ? path : SND_FALLBACK;
  reze.server.precacheSound(p);
  return p;
}

/** Precaches all ability sprites unconditionally and sounds with fallback. */
export function precacheAbilityAssets() {
  sprShockwave = reze.server.precacheModel(SPR_SHOCKWAVE);
  sprLaserbeam = reze.server.precacheModel(SPR_LASERBEAM);
  sprLgtning = reze.server.precacheModel(SPR_LGTNING);
  sprGlow = reze.server.precacheModel(SPR_GLOW);
  snd.slam = resolveSound("weapons/explode3.wav");
  snd.impact = resolveSound("weapons/explode3.wav");
  snd.laser = resolveSound("ambience/zapmachine.wav");
  snd.zap = resolveSound("ambience/zapmachine.wav");
  snd.enrage = resolveSound("ambience/zapmachine.wav");
  snd.hit = resolveSound("weapons/xbow_hitbod1.wav");
  snd.orb = resolveSound("weapons/xbow_hitbod1.wav");
  snd.cast = resolveSound("weapons/xbow_hitbod1.wav");
  snd.fallback = resolveSound(SND_FALLBACK);
}

/** Filtered priority survival banner broadcast. */
function broadcastAbilityDhud(text, color, _y = 0.22, holdTime = 1.0) {
  hud.showBanner(0, text, {
    priority: hud.BannerPriority.SURVIVAL,
    r: color?.r ?? 255,
    g: color?.g ?? 255,
    b: color?.b ?? 255,
    holdTime,
    fadeIn: 0.05,
    fadeOut: 0.25,
  });
}

function bossEntPos(boss) {
  const ent = reze.entities.byId(boss.entId);
  return ent && ent.valid ? ent.origin : boss.origin;
}

function setBossAnim(boss, seq, framerate = 1.0) {
  const ent = reze.entities.byId(boss.entId);
  if (ent && ent.valid && typeof ent.setAnim === "function" && Number.isFinite(seq)) {
    ent.setAnim(seq, framerate, true);
  }
}

// ----------------------------------------------------------------------------
// Layer 1 motor commands (`reze.bossMotor`): ability casts lock the boss in
// place (mode "hold", optionally facing a point); releasing returns it to
// "idle" so the AI steering resumes. No-ops when the native motor is absent.
// ----------------------------------------------------------------------------

function holdMotor(boss, targetPos = null) {
  if (!reze.bossMotor || typeof reze.bossMotor.setCommand !== "function") return;
  reze.bossMotor.setCommand(boss.entId, {
    mode: "hold",
    facePos: targetPos || { x: 0, y: 0, z: 0 },
    hasFacePos: Boolean(targetPos),
    desiredSpeed: 0,
    leashCenter: boss.origin,
    leashRadius: boss.arenaRadius,
    animLocked: true,
  });
}

function releaseMotor(boss) {
  if (!reze.bossMotor || typeof reze.bossMotor.setCommand !== "function") return;
  reze.bossMotor.setCommand(boss.entId, {
    mode: "idle",
    animLocked: false,
    desiredSpeed: 0,
    leashCenter: boss.origin,
    leashRadius: boss.arenaRadius,
  });
}

/** Eligibility for ability damage/AoE: alive, human (unless hit_zombies), not editing. */
function isEligibleTarget(boss, p) {
  if (!p || !p.connected || !p.alive) return false;
  const hitZombies = Boolean(cfg.get("bosses.hit_zombies", false));
  if (!hitZombies && !core.isHuman(p.id)) return false;
  if (!boss.testMode && zoneEditor.isEditing(p.id)) return false;
  return true;
}

/**
 * Applies ability damage + knockback + screen FX to one eligible player.
 * In test mode the damage is 0 (non-lethal preview) but knockback/FX apply.
 */
function applyAbilityDamage(boss, targetPlayer, dmg, knockVec, flashColor) {
  if (!targetPlayer || !targetPlayer.connected || !targetPlayer.alive) return false;
  const now = reze.server.gameTime;
  const hitZombies = Boolean(cfg.get("bosses.hit_zombies", false));
  if (!hitZombies && !core.isHuman(targetPlayer.id)) return false;
  if (!boss.testMode && zoneEditor.isEditing(targetPlayer.id)) return false;

  if (!boss.testMode) {
    // Per-target hurt grace (Layer 2): one hit per grace window per player
    if (!canHurtPlayer(boss, targetPlayer.id, now)) return false;
    if (dmg > 0) {
      if (targetPlayer.health <= dmg) {
        targetPlayer.kill(false);
        reze.hud.deathMessage(boss.entId, targetPlayer.id, false, "boss");
      } else {
        targetPlayer.health = Math.max(1, targetPlayer.health - dmg);
      }
      markPlayerHurt(boss, targetPlayer.id, now);
    }
  }

  targetPlayer.applyKnockback(knockVec, boss.entId, 950, 520);

  if (!targetPlayer.bot && !targetPlayer.hltv) {
    const c = flashColor || { r: 255, g: 60, b: 40 };
    targetPlayer.screenFade({ duration: 0.25, hold: 0.05, flags: 0, r: c.r, g: c.g, b: c.b, alpha: 110 });
    targetPlayer.screenShake({ amplitude: 7, duration: 0.35, frequency: 45 });
  }
  return true;
}

/** 12-segment closed polygon floor ring (telegraph) via beamPoints. */
function drawTelegraphRing(center, z, radius, color) {
  if (!(sprLaserbeam > 0) || !(radius > 0)) return;
  for (let i = 0; i < RING_SEGMENTS; i++) {
    const a0 = (i / RING_SEGMENTS) * Math.PI * 2;
    const a1 = ((i + 1) / RING_SEGMENTS) * Math.PI * 2;
    const p1 = { x: center.x + Math.cos(a0) * radius, y: center.y + Math.sin(a0) * radius, z };
    const p2 = { x: center.x + Math.cos(a1) * radius, y: center.y + Math.sin(a1) * radius, z };
    reze.fx.beamPoints(p1, p2, sprLaserbeam, 4, 6, color, 240, 0, 0);
  }
}

function nearestEligible(boss, from, maxDist) {
  let best = null;
  let bestD = maxDist;
  for (const p of reze.players.alive()) {
    if (!isEligibleTarget(boss, p)) continue;
    const d = reze.vec.distance(from, p.origin);
    if (d <= bestD) {
      bestD = d;
      best = p;
    }
  }
  return best;
}

/**
 * Computes a horizontal lead-aim unit direction and aim point toward `target`
 * using clamped `target.velocity * leadSec`, falling back to `boss.yaw`.
 */
function computeLeadAim(pos, target, boss, leadSec = 0.35, maxLeadDist = 130) {
  if (target && target.connected && target.alive && target.origin) {
    const vel = target.velocity || { x: 0, y: 0 };
    let lx = (Number(vel.x) || 0) * leadSec;
    let ly = (Number(vel.y) || 0) * leadSec;
    const leadLen = Math.hypot(lx, ly);
    if (leadLen > maxLeadDist && leadLen > 1e-6) {
      const s = maxLeadDist / leadLen;
      lx *= s;
      ly *= s;
    }
    const aimX = target.origin.x + lx;
    const aimY = target.origin.y + ly;
    const dx = aimX - pos.x;
    const dy = aimY - pos.y;
    const len = Math.hypot(dx, dy);
    if (len > 1e-6) {
      return {
        dirX: dx / len,
        dirY: dy / len,
        aimPos: { x: aimX, y: aimY, z: target.origin.z },
      };
    }
    const rdx = target.origin.x - pos.x;
    const rdy = target.origin.y - pos.y;
    const rlen = Math.hypot(rdx, rdy);
    if (rlen > 1e-6) {
      return {
        dirX: rdx / rlen,
        dirY: rdy / rlen,
        aimPos: target.origin,
      };
    }
  }
  const yaw = ((Number(boss && boss.yaw) || 0) * Math.PI) / 180;
  const dirX = Math.cos(yaw);
  const dirY = Math.sin(yaw);
  return {
    dirX,
    dirY,
    aimPos: { x: pos.x + dirX * 120, y: pos.y + dirY * 120, z: pos.z },
  };
}

// ============================================================================
// Per-Boss Ability State
// ============================================================================

function getOrCreateState(boss) {
  let st = bossStates.get(boss.entId);
  if (!st) {
    st = {
      activeCast: null,
      orbs: [],
      lasers: new Set(),
      timers: new Set(),
      nextVortexMode: boss.presetKey === "gonarch" ? "push" : "pull",
      laserHighNext: false,
    };
    bossStates.set(boss.entId, st);
  }
  return st;
}

/** Read-only JSON-serializable snapshot accessor for tests / status logs. */
export function getBossAbilityState(bossEntId) {
  const st = bossStates.get(bossEntId);
  if (!st) return null;
  return {
    activeAbility: st.activeCast ? st.activeCast.key : null,
    phase: st.activeCast ? st.activeCast.phase : "idle",
    orbCount: st.orbs.length,
    laserCount: st.lasers.size,
    telegraphEnd: st.activeCast?.telegraphEnd ?? 0,
    radius: st.activeCast?.radius ?? 0,
    direction: st.activeCast ? { x: st.activeCast.dirX ?? 0, y: st.activeCast.dirY ?? 0, z: 0 } : null,
    laneLength: st.activeCast?.laneLen ?? 0,
  };
}

function baseAbilityCooldown() {
  return Number(cfg.get("bosses.ability_cooldown_sec", 5.0)) || 5.0;
}

function scheduleNextAbility(boss, now) {
  const baseCd = baseAbilityCooldown();
  if (boss.enraged) {
    boss.nextAbilityAt = now + Math.max(2.2, baseCd * 0.65);
  } else if (boss.maxHp > 0 && boss.curHp / boss.maxHp <= 0.60) {
    boss.nextAbilityAt = now + Math.max(2.8, baseCd * 0.85);
  } else {
    boss.nextAbilityAt = now + baseCd;
  }
}

// ============================================================================
// Active-Cast Dispatch & Laser Pruning
// ============================================================================

function tickActiveCast(boss, st, target, now, dt) {
  const cast = st.activeCast;
  if (!cast) return;
  if (cast.key === "slam") tickSlam(boss, st, cast, now, abilityRuntime);
  else if (cast.key === "vortex") tickVortex(boss, st, cast, now, abilityRuntime);
  else if (cast.key === "charge") tickCharge(boss, st, cast, now, dt, abilityRuntime);
  else if (cast.key === "laser_sweep" || cast.key === "plasma_orbs") {
    if (now >= (cast.poseEnd ?? now)) {
      boss.movementLocked = false;
      st.activeCast = null;
      releaseMotor(boss);
    }
  } else {
    const custom = customAbilities.get(cast.key);
    if (custom && custom.tick) {
      custom.tick(boss, st, cast, now, dt, abilityRuntime);
    } else if (now >= (cast.poseEnd ?? now)) {
      boss.movementLocked = false;
      st.activeCast = null;
      releaseMotor(boss);
    }
  }
}

function pruneExpiredLasers(st) {
  if (!st.lasers.size) return;
  if (!reze.lasers || typeof reze.lasers.list !== "function") return;
  const aliveIds = new Set(reze.lasers.list().map((l) => l.id));
  for (const lid of [...st.lasers]) {
    if (!aliveIds.has(lid)) {
      st.lasers.delete(lid);
      bossLaserMeta.delete(lid);
    }
  }
}

// ============================================================================
// laser_hit Event (native boss lasers -> shared damage helper)
// ============================================================================

function onBossLaserHit(ev) {
  if (!ev || ev.tag !== "boss_laser") return;
  const meta = bossLaserMeta.get(ev.laserId);
  if (!meta) return;
  const p = ev.player;
  if (!p || !p.connected || !p.alive) return;

  const pseudoBoss = { entId: meta.bossEntId, testMode: Boolean(meta.testMode) };

  let kb;
  const vel = ev.velocity;
  const vlen = vel ? reze.vec.length(vel) : 0;
  if (!vlen || !Number.isFinite(vlen) || vlen < 1e-6) {
    kb = { x: 0, y: 0, z: meta.knockback };
  } else {
    const n = reze.vec.normalize(vel);
    kb = { x: n.x * meta.knockback, y: n.y * meta.knockback, z: 160 };
  }
  applyAbilityDamage(pseudoBoss, p, meta.dmg, kb, meta.color);
}

// ============================================================================
// Public API: init / enrage / trigger / tick / cleanup
// ============================================================================

/** Idempotent init: precache assets, re-precache on map_start, hook laser_hit. */
export function initBossAbilities() {
  if (initialized) return;
  initialized = true;
  precacheAbilityAssets();
  reze.on("map_start", () => precacheAbilityAssets());
  reze.on("laser_hit", onBossLaserHit);
}

/**
 * Enrage check: flips the boss into its enraged phase once HP drops to <=35%.
 * Returns true when the enrage was applied.
 */
export function onBossEnrageCheck(boss) {
  if (!boss || boss.state !== "active" || boss.enraged || !(boss.maxHp > 0)) return false;
  if (boss.curHp / boss.maxHp > 0.35) return false;

  boss.enraged = true;
  boss.baseMoveSpeed = boss.baseMoveSpeed || boss.moveSpeed;
  boss.moveSpeed = Math.min(420, Math.round(boss.baseMoveSpeed * 1.25));

  const pos = bossEntPos(boss);
  const ent = reze.entities.byId(boss.entId);
  if (ent && ent.valid) {
    ent.setRendering(19, { r: 255, g: 55, b: 30 }, 0, 20);
    if (typeof ent.setAnim === "function") {
      ent.setAnim(boss.preset.seq.enrage ?? boss.preset.seq.attack, 1.4);
    }
  }
  if (sprShockwave > 0) {
    reze.fx.beamCylinder(pos, 160, sprShockwave, {
      lifeTenths: 14,
      width: 20,
      noise: 8,
      color: { r: 255, g: 55, b: 30 },
      brightness: 250,
      speed: 16,
    });
    reze.fx.beamCylinder(pos, 90, sprShockwave, {
      lifeTenths: 18,
      width: 12,
      noise: 0,
      color: { r: 255, g: 255, b: 255 },
      brightness: 250,
      speed: 10,
    });
  }
  reze.fx.dlight(pos, 44, { r: 255, g: 55, b: 30 }, 18, 26);
  reze.sound.emitAt(pos, snd.enrage || SND_FALLBACK, 1.0, 1.0, 0, 80);

  for (const p of reze.players.alive()) {
    if (!p.connected || !core.isHuman(p.id)) continue;
    if (reze.vec.distance(p.origin, pos) > 600) continue;
    if (!p.bot && !p.hltv && typeof p.screenShake === "function") {
      p.screenShake({ amplitude: 10, duration: 0.6, frequency: 40 });
    }
  }
  broadcastAbilityDhud("BOSS ENRAGED!", { r: 255, g: 55, b: 30 }, 0.18, 2.5);
  reze.hud.chat(0, "^4[ReZE]^1 ^3BOSS ENRAGED!^1 The boss is faster and hits harder!");
  reze.server.print(`[ReZE Bosses] ${boss.preset.name} (ent=${boss.entId}) ENRAGED at ${Math.round(boss.curHp)}/${boss.maxHp} HP`);

  boss.nextAbilityAt = Math.min(boss.nextAbilityAt ?? Infinity, reze.server.gameTime + 1.5);
  return true;
}

/**
 * Immediately starts one telegraphed ability on an active boss.
 * laser_sweep spawns its native laser and plasma_orbs spawns its orbs
 * synchronously; slam/vortex/charge enter their telegraph phase.
 */
export function triggerBossAbility(boss, abilityKey, target = null) {
  if (!boss || boss.state !== "active") return false;
  const isBuiltIn = ABILITY_KEYS.includes(abilityKey);
  const custom = isBuiltIn ? null : customAbilities.get(abilityKey);
  if (!isBuiltIn && !custom) return false;

  const st = getOrCreateState(boss);
  const now = reze.server.gameTime;

  // Safely replace any in-flight cast (release its movement lock first)
  if (st.activeCast) {
    boss.movementLocked = false;
    st.activeCast = null;
  }

  if (custom) {
    custom.start(boss, target, now, abilityRuntime);
    scheduleNextAbility(boss, now);
    return true;
  }

  switch (abilityKey) {
    case "slam":
      startSlam(boss, target, now, abilityRuntime);
      break;
    case "laser_sweep":
      startLaserSweep(boss, target, now, abilityRuntime);
      break;
    case "vortex":
      startVortex(boss, target, now, abilityRuntime);
      break;
    case "plasma_orbs":
      startPlasmaOrbs(boss, target, now, abilityRuntime);
      break;
    case "charge":
      startCharge(boss, target, now, abilityRuntime);
      break;
    default:
      return false;
  }

  scheduleNextAbility(boss, now);
  return true;
}

/**
 * 10 Hz tick: advances orbs + active cast, prunes expired lasers, and
 * auto-casts the boss's preset kit rotation when off cooldown and in range.
 * Returns { movementLocked } so the steering loop can freeze movement.
 */
export function tickBossAbilities(boss, target, now, opts = null) {
  if (!boss) return { movementLocked: false };
  const st = getOrCreateState(boss);
  const dt = ORB_TICK_DT;
  const allowNewCast = !opts || opts.allowNewCast !== false;

  pruneExpiredLasers(st);
  tickOrbs(boss, st, now, abilityRuntime);
  if (st.activeCast) tickActiveCast(boss, st, target, now, dt);

  if (
    allowNewCast &&
    !st.activeCast &&
    (!boss.testMode || boss._allowTestAbilities) &&
    target &&
    now >= (boss.nextAbilityAt ?? 0)
  ) {
    const pos = bossEntPos(boss);
    if (reze.vec.distance(pos, target.origin) <= Math.max(700, boss.arenaRadius * 2.1)) {
      const kit = PRESET_ABILITIES[boss.presetKey] || getAbilityKeys();
      const chosen = selectBestAbility(boss, pos, target, kit, now, customAbilities);
      if (chosen && triggerBossAbility(boss, chosen, target)) {
        scheduleNextAbility(boss, now);
      }
    }
  }

  return { movementLocked: Boolean(boss.movementLocked) };
}

/** Clears all ability state for one boss (timers, lasers, orbs, cast). */
export function cleanupBossAbilities(bossEntId) {
  const st = bossStates.get(bossEntId);
  if (st) {
    for (const custom of customAbilities.values()) {
      if (custom.cleanup) {
        try {
          custom.cleanup(bossEntId, st, abilityRuntime);
        } catch (err) {
          reze.server.error(`[ReZE Bosses] Custom ability '${custom.key}' cleanup error: ${err}`);
        }
      }
    }
    for (const tid of st.timers) reze.clearTimer(tid);
    st.timers.clear();
    for (const lid of st.lasers) {
      if (reze.lasers && typeof reze.lasers.remove === "function") reze.lasers.remove(lid);
      bossLaserMeta.delete(lid);
    }
    st.lasers.clear();
    st.orbs = [];
    st.activeCast = null;
    bossStates.delete(bossEntId);
  }
  for (const [lid, meta] of [...bossLaserMeta.entries()]) {
    if (meta.bossEntId === bossEntId) {
      if (reze.lasers && typeof reze.lasers.remove === "function") reze.lasers.remove(lid);
      bossLaserMeta.delete(lid);
    }
  }
}

/** Clears every boss ability state and removes any remaining boss lasers. */
export function cleanupAllBossAbilities() {
  for (const entId of [...bossStates.keys()]) cleanupBossAbilities(entId);
  for (const lid of [...bossLaserMeta.keys()]) {
    if (reze.lasers && typeof reze.lasers.remove === "function") reze.lasers.remove(lid);
    bossLaserMeta.delete(lid);
  }
}

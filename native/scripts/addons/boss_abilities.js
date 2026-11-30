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
import { canHurtPlayer, computeBossBodyRadius, extractArenaWalls, markPlayerHurt, raycastArenaWalls2D, selectBestAbility } from "./boss_ai.js";

// ============================================================================
// Constants & Stock Assets (100% vanilla CS 1.6 / HL assets, zero downloads)
// ============================================================================

const SPR_SHOCKWAVE = "sprites/shockwave.spr";
const SPR_LASERBEAM = "sprites/laserbeam.spr";
const SPR_LGTNING = "sprites/lgtning.spr";
const SPR_GLOW = "sprites/glow01.spr";
const SND_FALLBACK = "buttons/blip1.wav";

const RING_SEGMENTS = 12;
const ORB_TICK_DT = 0.1; // 10 Hz
const ORB_LIFETIME_SEC = 4.0;
const ORB_HIT_RADIUS = 44;
const ORB_HOMING_RANGE = 680;
const ORB_HOMING_TURN_DEG_S = 115;

export const ABILITY_KEYS = ["slam", "laser_sweep", "vortex", "plasma_orbs", "charge"];

export const PRESET_ABILITIES = {
  gargantua: ["slam", "laser_sweep", "charge"],
  controller: ["vortex", "plasma_orbs", "laser_sweep"],
  agrunt: ["charge", "plasma_orbs", "slam"],
  gonarch: ["slam", "vortex", "plasma_orbs"],
};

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

/** Filtered DHUD broadcast (skips disconnected/bot/HLTV and HUD-disabled). */
function broadcastAbilityDhud(text, color, y = 0.22, holdTime = 1.0) {
  for (const p of reze.players.all()) {
    if (!p.connected || p.bot || p.hltv) continue;
    if (!hud.isHudEnabled(p.id)) continue;
    p.dhud(
      { r: color.r, g: color.g, b: color.b, x: -1.0, y, holdTime, fadeIn: 0.05, fadeOut: 0.25 },
      text
    );
  }
}

function bossEntPos(boss) {
  const ent = reze.entities.byId(boss.entId);
  return ent && ent.valid ? ent.origin : boss.origin;
}

function setBossAnim(boss, seq, framerate = 1.0) {
  const ent = reze.entities.byId(boss.entId);
  if (ent && ent.valid && typeof ent.setAnim === "function" && Number.isFinite(seq)) {
    ent.setAnim(seq, framerate, true);
    boss.lastSeq = -1; // force the AI tick to re-pick walk/run/idle when the ability ends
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
// Ability: slam (radial shockwave — JUMP)
// ============================================================================

function startSlam(boss, target, now) {
  const st = getOrCreateState(boss);
  const pos = bossEntPos(boss);
  const radius = boss.enraged ? 370 : 310;
  boss.movementLocked = true;
  setBossAnim(boss, boss.preset.seq.stomp ?? boss.preset.seq.attack, 1.2);
  st.activeCast = {
    key: "slam",
    phase: "telegraph",
    startedAt: now,
    telegraphEnd: now + 0.70,
    radius,
  };
  reze.sound.emitAt(pos, snd.slam || SND_FALLBACK, 1.0, 1.0, 0, 90);
}

function tickSlam(boss, st, cast, now) {
  const pos = bossEntPos(boss);
  const z = boss.floorZ + 8;

  if (now < cast.telegraphEnd) {
    holdMotor(boss);
    const pulse = 0.75 + 0.25 * Math.sin(now * 20);
    drawTelegraphRing(pos, z, cast.radius * pulse, { r: 255, g: 90, b: 30 });
    reze.fx.dlight({ x: pos.x, y: pos.y, z: z + 8 }, 26, { r: 255, g: 80, b: 30 }, 3, 20);
    broadcastAbilityDhud("BOSS SLAM — JUMP!", { r: 255, g: 70, b: 40 }, 0.22, 0.15);
    return;
  }

  // Detonation
  boss.movementLocked = false;
  st.activeCast = null;
  releaseMotor(boss);

  if (sprShockwave > 0) {
    reze.fx.beamCylinder({ x: pos.x, y: pos.y, z }, cast.radius, sprShockwave, {
      lifeTenths: 12,
      width: 18,
      noise: 6,
      color: { r: 255, g: 90, b: 30 },
      brightness: 250,
      speed: 14,
    });
    reze.fx.beamCylinder({ x: pos.x, y: pos.y, z }, cast.radius * 0.55, sprShockwave, {
      lifeTenths: 16,
      width: 12,
      noise: 0,
      color: { r: 255, g: 255, b: 255 },
      brightness: 250,
      speed: 10,
    });
  }
  reze.fx.dlight({ x: pos.x, y: pos.y, z: z + 8 }, 40, { r: 255, g: 120, b: 40 }, 14, 24);
  reze.fx.sparks({ x: pos.x, y: pos.y, z: z + 12 });
  reze.sound.emitAt(pos, snd.slam || SND_FALLBACK, 1.0, 1.0, 0, 80);

  const dmg = boss.enraged ? 38 : 32;
  for (const p of reze.players.alive()) {
    if (!isEligibleTarget(boss, p)) continue;
    const dx = p.origin.x - pos.x;
    const dy = p.origin.y - pos.y;
    const d2d = Math.hypot(dx, dy);
    if (d2d > cast.radius) continue;
    if (p.origin.z - boss.floorZ >= 68) continue; // jumping cleanly clears the slam
    const len = d2d || 1;
    applyAbilityDamage(
      boss,
      p,
      dmg,
      { x: (dx / len) * 340, y: (dy / len) * 340, z: 320 },
      { r: 255, g: 90, b: 30 }
    );
  }
}

// ============================================================================
// Ability: laser_sweep (native swept beam — JUMP low / CROUCH high)
// ============================================================================

function spawnBossLaserWave(boss, target) {
  if (!reze.lasers || typeof reze.lasers.spawn !== "function") return 0;
  const st = getOrCreateState(boss);
  const pos = bossEntPos(boss);

  const aim = computeLeadAim(pos, target, boss, 0.45, 140);
  const dirX = aim.dirX;
  const dirY = aim.dirY;

  const isHigh = Boolean(st.laserHighNext);
  st.laserHighNext = !st.laserHighNext;
  const z = isHigh ? boss.floorZ + 52 : boss.floorZ + 20;
  const halfWidth = Math.min(340, Math.max(170, boss.arenaRadius * 0.65));
  const startA = { x: pos.x - dirY * halfWidth, y: pos.y + dirX * halfWidth, z };
  const startB = { x: pos.x + dirY * halfWidth, y: pos.y - dirX * halfWidth, z };
  const speed = boss.enraged ? 480 : 400;
  const durationSec = clamp((boss.arenaRadius * 2.1) / speed, 1.8, 3.0);
  const color = isHigh ? { r: 255, g: 130, b: 40 } : { r: 255, g: 45, b: 65 };

  const laserId = reze.lasers.spawn({
    startA,
    startB,
    velocity: { x: dirX * speed, y: dirY * speed, z: 0 },
    spriteIndex: sprLaserbeam,
    width: isHigh ? 24 : 26,
    noise: 2,
    color,
    brightness: 250,
    endcapModel: SPR_GLOW,
    endcapScale: boss.enraged ? 0.55 : 0.45,
    coreSpriteIndex: sprLaserbeam,
    coreWidth: isHigh ? 6 : 7,
    crackleSpriteIndex: sprLgtning,
    crackleWidth: 6,
    crackleNoise: 20,
    shockwaveSpriteIndex: sprShockwave,
    enableDlight: true,
    dlightRadius: 22,
    enableSparks: true,
    doubleRailOffsetZ: isHigh ? 18 : 0,
    durationSec,
    telegraphSec: 0.50,
    radius: 20,
    teamMask: Boolean(cfg.get("bosses.hit_zombies", false)) ? 3 : 1,
    hitCooldownSec: 0,
    tag: "boss_laser",
  });

  if (laserId > 0) {
    st.lasers.add(laserId);
    bossLaserMeta.set(laserId, {
      bossEntId: boss.entId,
      dmg: boss.enraged ? 42 : 34,
      knockback: 380,
      testMode: Boolean(boss.testMode),
      color,
    });
  }

  broadcastAbilityDhud(isHigh ? "BOSS LASER — CROUCH!" : "BOSS LASER — JUMP!", color, 0.22, 1.2);
  reze.sound.emitAt(pos, snd.laser || SND_FALLBACK, 0.9, 1.0, 0, 110);
  return laserId;
}

function startLaserSweep(boss, target, now) {
  const st = getOrCreateState(boss);
  // Fire the native swept laser synchronously on cast.
  spawnBossLaserWave(boss, target);
  boss.movementLocked = true;
  st.activeCast = { key: "laser_sweep", phase: "cast", startedAt: now, poseEnd: now + 0.45 };
  setBossAnim(boss, boss.preset.seq.attack ?? boss.preset.seq.idle, 1.0);
  holdMotor(boss, target?.origin);

  if (boss.enraged) {
    const targetId = target ? target.id : 0;
    const tid = reze.setTimeout(() => {
      st.timers.delete(tid);
      if (!boss || boss.state !== "active") return;
      const ent = reze.entities.byId(boss.entId);
      if (!ent || !ent.valid) return;
      let liveTgt = targetId > 0 ? reze.players.byId(targetId) : null;
      if (!isEligibleTarget(boss, liveTgt)) {
        liveTgt = nearestEligible(boss, ent.origin, Math.max(800, boss.arenaRadius * 2.2));
      }
      spawnBossLaserWave(boss, liveTgt); // toggles height => opposite rail
      broadcastAbilityDhud("ENRAGED LASER COMBO!", { r: 255, g: 60, b: 40 }, 0.22, 1.2);
      reze.sound.emitAt(bossEntPos(boss), snd.laser || SND_FALLBACK, 0.9, 1.0, 0, 120);
    }, 650);
    st.timers.add(tid);
  }
}

// ============================================================================
// Ability: vortex (gravity pull / shock push — counter-strafe)
// ============================================================================

function startVortex(boss, target, now) {
  const st = getOrCreateState(boss);
  const pos = bossEntPos(boss);
  const mode = st.nextVortexMode;
  st.nextVortexMode = mode === "pull" ? "push" : "pull";
  const radius = boss.enraged ? 460 : 400;
  const color = mode === "pull" ? { r: 175, g: 70, b: 255 } : { r: 60, g: 220, b: 255 };
  boss.movementLocked = true;
  setBossAnim(boss, boss.preset.seq.cast ?? boss.preset.seq.attack, 1.0);
  st.activeCast = {
    key: "vortex",
    mode,
    phase: "telegraph",
    startedAt: now,
    telegraphEnd: now + 0.65,
    activeEnd: now + 0.65 + 1.2,
    radius,
    color,
    pushFired: false,
  };
  broadcastAbilityDhud(
    mode === "pull" ? "GRAVITY PULL — HOLD BACK!" : "SHOCK PUSH — BRACE!",
    color,
    0.22,
    1.0
  );
  reze.sound.emitAt(pos, snd.cast || SND_FALLBACK, 1.0, 1.0, 0, 100);
}

function tickVortex(boss, st, cast, now) {
  const pos = bossEntPos(boss);
  const z = boss.floorZ + 8;

  if (now < cast.telegraphEnd) {
    holdMotor(boss);
    drawTelegraphRing(pos, z, cast.radius, cast.color);
    reze.fx.dlight({ x: pos.x, y: pos.y, z: z + 8 }, 28, cast.color, 3, 20);
    return;
  }

  if (now >= cast.activeEnd) {
    // Final completion tick
    if (cast.mode === "pull") {
      const dmg = boss.enraged ? 32 : 26;
      for (const p of reze.players.alive()) {
        if (!isEligibleTarget(boss, p)) continue;
        const dx = p.origin.x - pos.x;
        const dy = p.origin.y - pos.y;
        const d2d = Math.hypot(dx, dy);
        if (d2d > 155) continue;
        const len = d2d || 1;
        applyAbilityDamage(
          boss,
          p,
          dmg,
          { x: (dx / len) * 380, y: (dy / len) * 380, z: 240 },
          cast.color
        );
      }
      if (sprShockwave > 0) {
        reze.fx.beamCylinder({ x: pos.x, y: pos.y, z }, 155, sprShockwave, {
          lifeTenths: 10,
          width: 14,
          noise: 4,
          color: cast.color,
          brightness: 245,
          speed: 12,
        });
      }
      reze.fx.sparks({ x: pos.x, y: pos.y, z: z + 8 });
      reze.sound.emitAt(pos, snd.impact || SND_FALLBACK, 0.9, 1.0, 0, 90);
    }
    boss.movementLocked = false;
    st.activeCast = null;
    releaseMotor(boss);
    return;
  }

  // Active phase (1.2s)
  holdMotor(boss);
  const progress = (now - cast.telegraphEnd) / 1.2;
  if (cast.mode === "pull") {
    drawTelegraphRing(pos, z, cast.radius * (1 - clamp(progress, 0, 1) * 0.5), cast.color);
    const power = boss.enraged ? 280 : 230;
    for (const p of reze.players.alive()) {
      if (!isEligibleTarget(boss, p)) continue;
      const dx = pos.x - p.origin.x;
      const dy = pos.y - p.origin.y;
      const d2d = Math.hypot(dx, dy);
      // Never pull players already at the boss center (< 84u) — they stay put
      if (d2d < 84 || d2d > cast.radius) continue;
      const len = d2d || 1;
      p.applyKnockback({ x: (dx / len) * power, y: (dy / len) * power, z: 20 }, boss.entId, 600, 200);
    }
  } else if (!cast.pushFired) {
    cast.pushFired = true;
    if (sprShockwave > 0) {
      reze.fx.beamCylinder({ x: pos.x, y: pos.y, z }, cast.radius * 0.6, sprShockwave, {
        lifeTenths: 12,
        width: 16,
        noise: 6,
        color: cast.color,
        brightness: 250,
        speed: 14,
      });
    }
    reze.fx.dlight({ x: pos.x, y: pos.y, z: z + 8 }, 34, cast.color, 12, 22);
    reze.sound.emitAt(pos, snd.zap || SND_FALLBACK, 1.0, 1.0, 0, 95);
    const dmg = boss.enraged ? 20 : 16;
    const power = boss.enraged ? 500 : 420;
    for (const p of reze.players.alive()) {
      if (!isEligibleTarget(boss, p)) continue;
      const dx = p.origin.x - pos.x;
      const dy = p.origin.y - pos.y;
      const d2d = Math.hypot(dx, dy);
      if (d2d > cast.radius) continue;
      const len = d2d || 1;
      applyAbilityDamage(
        boss,
        p,
        dmg,
        { x: (dx / len) * power, y: (dy / len) * power, z: 240 },
        cast.color
      );
    }
  }
}

// ============================================================================
// Ability: plasma_orbs (pure-JS homing orbs — SIDESTEP)
// ============================================================================

function startPlasmaOrbs(boss, target, now) {
  const st = getOrCreateState(boss);
  const pos = bossEntPos(boss);
  const count = boss.enraged ? 4 : 3;
  const spread = count >= 4 ? [-27, -9, 9, 27] : [-20, 0, 20];

  const aim = computeLeadAim(pos, target, boss, 0.35, 120);
  const baseYawDeg = (Math.atan2(aim.dirY, aim.dirX) * 180) / Math.PI;

  const color = { r: 255, g: 150, b: 60 };
  for (let i = 0; i < count; i++) {
    const yaw = ((baseYawDeg + spread[i]) * Math.PI) / 180;
    const dirX = Math.cos(yaw);
    const dirY = Math.sin(yaw);
    st.orbs.push({
      pos: { x: pos.x + dirX * 40, y: pos.y + dirY * 40, z: pos.z + 24 },
      dirX,
      dirY,
      speed: boss.enraged ? 440 : 380,
      bornAt: now,
      expiresAt: now + ORB_LIFETIME_SEC,
      color,
    });
  }

  boss.movementLocked = true; // brief 0.3s spinup; orbs already spawned synchronously
  st.activeCast = { key: "plasma_orbs", phase: "spinup", startedAt: now, poseEnd: now + 0.3 };
  setBossAnim(boss, boss.preset.seq.cast ?? boss.preset.seq.attack, 1.2);
  holdMotor(boss, target?.origin);
  broadcastAbilityDhud("BOSS ORBS — SIDESTEP!", color, 0.22, 0.8);
  reze.sound.emitAt(pos, snd.cast || SND_FALLBACK, 1.0, 1.0, 0, 105);
}

function tickOrbs(boss, st, now) {
  if (!st.orbs.length) return;
  const dt = ORB_TICK_DT;
  const remaining = [];

  for (const orb of st.orbs) {
    if (now >= orb.expiresAt) {
      reze.fx.sparks(orb.pos);
      reze.fx.dlight(orb.pos, 14, orb.color, 3, 18);
      continue;
    }

    // Mild homing toward nearest eligible alive human within range
    const tgt = nearestEligible(boss, orb.pos, ORB_HOMING_RANGE);
    if (tgt) {
      const desired = Math.atan2(tgt.origin.y - orb.pos.y, tgt.origin.x - orb.pos.x);
      const cur = Math.atan2(orb.dirY, orb.dirX);
      const diffDeg = ((desired - cur) * 180) / Math.PI;
      const wrapped = ((diffDeg + 540) % 360) - 180;
      const maxTurn = ORB_HOMING_TURN_DEG_S * dt;
      const nextYaw = cur + (clamp(wrapped, -maxTurn, maxTurn) * Math.PI) / 180;
      orb.dirX = Math.cos(nextYaw);
      orb.dirY = Math.sin(nextYaw);
    }

    // Horizontal step + slight z-follow toward the target's chest (z + 24)
    const targetZ = tgt ? tgt.origin.z + 24 : orb.pos.z;
    const zStep = clamp(targetZ - orb.pos.z, -orb.speed * dt, orb.speed * dt);
    const nextPos = {
      x: orb.pos.x + orb.dirX * orb.speed * dt,
      y: orb.pos.y + orb.dirY * orb.speed * dt,
      z: orb.pos.z + zStep * 0.6,
    };

    // Wall check: explode on solid geometry
    const tr = reze.entities.traceLine(orb.pos, nextPos, boss.entId, true);
    if (tr && !tr.allSolid && tr.fraction < 1.0) {
      reze.fx.sparks(tr.endPos);
      reze.fx.dlight(tr.endPos, 16, orb.color, 4, 20);
      reze.sound.emitAt(tr.endPos, snd.orb || SND_FALLBACK, 0.7, 1.0, 0, 100);
      continue;
    }

    // Player hit check
    let hit = false;
    for (const p of reze.players.alive()) {
      if (!isEligibleTarget(boss, p)) continue;
      if (reze.vec.distance(orb.pos, p.origin) <= ORB_HIT_RADIUS || reze.vec.distance(nextPos, p.origin) <= ORB_HIT_RADIUS) {
        const dx = p.origin.x - orb.pos.x;
        const dy = p.origin.y - orb.pos.y;
        const len = Math.hypot(dx, dy) || 1;
        applyAbilityDamage(
          boss,
          p,
          boss.enraged ? 26 : 22,
          { x: (dx / len) * 300, y: (dy / len) * 300, z: 200 },
          orb.color
        );
        reze.fx.sparks(nextPos);
        reze.fx.dlight(nextPos, 18, orb.color, 5, 20);
        reze.sound.emitAt(nextPos, snd.hit || SND_FALLBACK, 0.8, 1.1, 0, 110);
        hit = true;
        break;
      }
    }
    if (hit) continue;

    // Trail render
    reze.fx.beamPoints(orb.pos, nextPos, sprLaserbeam, 2, 10, orb.color, 230, 4, 20);
    reze.fx.tempSprite(nextPos, sprGlow, 5, 235);
    reze.fx.dlight(nextPos, 18, orb.color, 3, 20);

    orb.pos = nextPos;
    remaining.push(orb);
  }

  st.orbs = remaining;
}

// ============================================================================
// Ability: charge (telegraphed bull-rush dash — SIDESTEP)
// ============================================================================

function computeChargeLane(boss, pos, dirX, dirY) {
  let laneLen = Math.min(boss.arenaRadius * 1.65, boss.enraged ? 580 : 480);
  const chest = { x: pos.x, y: pos.y, z: pos.z + 32 };
  const trLane = reze.entities.traceLine(
    chest,
    { x: chest.x + dirX * laneLen, y: chest.y + dirY * laneLen, z: chest.z },
    boss.entId,
    true
  );
  if (trLane && !trLane.allSolid && trLane.fraction < 1.0) {
    laneLen = Math.max(80, Math.floor(laneLen * trLane.fraction));
  }
  const bodyR = computeBossBodyRadius(boss);
  const arenaLaneDist = raycastArenaWalls2D(pos, dirX, dirY, laneLen, extractArenaWalls(boss), bodyR);
  if (arenaLaneDist < laneLen) {
    laneLen = Math.max(80, Math.floor(arenaLaneDist));
  }
  return laneLen;
}

function startCharge(boss, target, now) {
  const st = getOrCreateState(boss);
  const pos = bossEntPos(boss);

  const aim = computeLeadAim(pos, target, boss, 0.40, 130);
  const laneLen = computeChargeLane(boss, pos, aim.dirX, aim.dirY);
  const dashSpeed = boss.enraged ? Math.max(540, boss.moveSpeed * 2.9) : Math.max(460, boss.moveSpeed * 2.6);
  const dashDur = clamp(laneLen / dashSpeed + 0.15, 0.60, 1.15);
  const telegraphEnd = now + 0.65;

  boss.movementLocked = true;
  setBossAnim(boss, boss.preset.seq.attack ?? boss.preset.seq.run, 1.2);
  st.activeCast = {
    key: "charge",
    phase: "telegraph",
    startedAt: now,
    trackUntil: now + 0.30,
    telegraphEnd,
    dashEnd: telegraphEnd + dashDur,
    dirX: aim.dirX,
    dirY: aim.dirY,
    laneLen,
    dashSpeed,
    targetId: target ? target.id : 0,
    dashYaw: (Math.atan2(aim.dirY, aim.dirX) * 180) / Math.PI,
    trampledIds: new Set(),
  };
  broadcastAbilityDhud("BOSS CHARGE — SIDESTEP!", { r: 255, g: 40, b: 40 }, 0.22, 1.0);
  reze.sound.emitAt(pos, snd.cast || SND_FALLBACK, 1.0, 1.0, 0, 95);
}

function tickCharge(boss, st, cast, now, dt) {
  const z = boss.floorZ + 8;

  if (now < cast.telegraphEnd) {
    const pos = bossEntPos(boss);
    if (now < (cast.trackUntil ?? 0) && cast.targetId > 0) {
      const liveTgt = reze.players.byId(cast.targetId);
      if (isEligibleTarget(boss, liveTgt)) {
        const aim = computeLeadAim(pos, liveTgt, boss, 0.30, 110);
        cast.dirX = aim.dirX;
        cast.dirY = aim.dirY;
        cast.laneLen = computeChargeLane(boss, pos, aim.dirX, aim.dirY);
        cast.dashYaw = (Math.atan2(aim.dirY, aim.dirX) * 180) / Math.PI;
        cast.dashEnd = cast.telegraphEnd + clamp(cast.laneLen / cast.dashSpeed + 0.15, 0.60, 1.15);
      }
    }
    holdMotor(boss, { x: pos.x + cast.dirX * 100, y: pos.y + cast.dirY * 100, z: pos.z });
    const perpX = -cast.dirY;
    const perpY = cast.dirX;
    const railColor = { r: 255, g: 40, b: 40 };
    for (const side of [-44, 44]) {
      const a = { x: pos.x + perpX * side, y: pos.y + perpY * side, z };
      const b = {
        x: pos.x + cast.dirX * cast.laneLen + perpX * side,
        y: pos.y + cast.dirY * cast.laneLen + perpY * side,
        z,
      };
      reze.fx.beamPoints(a, b, sprLaserbeam, 4, 6, railColor, 240, 0, 0);
    }
    return;
  }

  if (now >= cast.dashEnd) {
    boss.movementLocked = false;
    st.activeCast = null;
    releaseMotor(boss);
    setBossAnim(boss, boss.preset.seq.idle, 1.0);
    return;
  }

  // Dash phase: movement is owned by the native boss motor (Layer 1) — never
  // mutate ent.origin directly here.
  const ent = reze.entities.byId(boss.entId);
  if (!ent || !ent.valid) {
    boss.movementLocked = false;
    st.activeCast = null;
    releaseMotor(boss);
    return;
  }

  reze.bossMotor?.setCommand(boss.entId, {
    mode: "dash",
    dashDir: { x: cast.dirX, y: cast.dirY, z: 0 },
    desiredSpeed: cast.dashSpeed,
    leashCenter: boss.origin,
    leashRadius: boss.arenaRadius,
    animLocked: true,
  });
  if (typeof ent.setAnim === "function") {
    ent.setAnim(boss.preset.seq.run, 2.0, false);
    boss.lastSeq = -1;
  }

  // Wall hit => abort the charge early into a flinch + impact FX
  const ms = reze.bossMotor?.getState(boss.entId);
  if (ms && ms.wallHit) {
    boss.movementLocked = false;
    st.activeCast = null;
    releaseMotor(boss);
    setBossAnim(boss, boss.preset.seq.flinch ?? boss.preset.seq.idle, 1.0);
    reze.fx.sparks(ent.origin);
    reze.fx.dlight(ent.origin, 30, { r: 255, g: 60, b: 40 }, 10, 24);
    reze.sound.emitAt(ent.origin, snd.impact || SND_FALLBACK, 1.0, 1.0, 0, 95);
    return;
  }

  reze.fx.dlight(ent.origin, 18, { r: 255, g: 60, b: 40 }, 3, 18);
  reze.fx.sparks({ x: ent.origin.x, y: ent.origin.y, z: z + 8 });

  // Trample: hit each eligible alive human within trampleRadius once per charge
  const dmg = boss.enraged ? 44 : 36;
  const trampleRadius = Math.max(76, computeBossBodyRadius(boss) + 38);
  const perpX = -cast.dirY;
  const perpY = cast.dirX;
  for (const p of reze.players.alive()) {
    if (!isEligibleTarget(boss, p)) continue;
    if (cast.trampledIds.has(p.id)) continue;
    const dx = p.origin.x - ent.origin.x;
    const dy = p.origin.y - ent.origin.y;
    if (Math.hypot(dx, dy) > trampleRadius) continue;
    if (Math.abs(p.origin.z - ent.origin.z) > 84) continue;
    cast.trampledIds.add(p.id);
    const side = dx * perpX + dy * perpY >= 0 ? 1 : -1;
    applyAbilityDamage(
      boss,
      p,
      dmg,
      { x: perpX * side * 460, y: perpY * side * 460, z: 280 },
      { r: 255, g: 40, b: 40 }
    );
  }
}

// ============================================================================
// Active-Cast Dispatch & Laser Pruning
// ============================================================================

function tickActiveCast(boss, st, target, now, dt) {
  const cast = st.activeCast;
  if (!cast) return;
  if (cast.key === "slam") tickSlam(boss, st, cast, now);
  else if (cast.key === "vortex") tickVortex(boss, st, cast, now);
  else if (cast.key === "charge") tickCharge(boss, st, cast, now, dt);
  else if (cast.key === "laser_sweep" || cast.key === "plasma_orbs") {
    if (now >= (cast.poseEnd ?? now)) {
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
      boss.lastSeq = -1;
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
  if (!ABILITY_KEYS.includes(abilityKey)) return false;

  const st = getOrCreateState(boss);
  const now = reze.server.gameTime;

  // Safely replace any in-flight cast (release its movement lock first)
  if (st.activeCast) {
    boss.movementLocked = false;
    st.activeCast = null;
  }

  switch (abilityKey) {
    case "slam":
      startSlam(boss, target, now);
      break;
    case "laser_sweep":
      startLaserSweep(boss, target, now);
      break;
    case "vortex":
      startVortex(boss, target, now);
      break;
    case "plasma_orbs":
      startPlasmaOrbs(boss, target, now);
      break;
    case "charge":
      startCharge(boss, target, now);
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
  tickOrbs(boss, st, now);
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
      const kit = PRESET_ABILITIES[boss.presetKey] || ABILITY_KEYS;
      const chosen = selectBestAbility(boss, pos, target, kit, now);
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

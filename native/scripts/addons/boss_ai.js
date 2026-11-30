/**
 * ReZE Native — Independent Game-Tier Boss AI Brain (Layer 2) (`addons/boss_ai.js`)
 *
 * Self-contained per-boss AI layer that owns targeting, phases, melee
 * windup/cleave/recovery, stagger, flank/orbit tactics and ability selection,
 * driving the native `reze.bossMotor` movement controller (guarded — every
 * call is a no-op when the motor API is absent). `bosses.js` keeps owning the
 * boss entity lifecycle (`state: "active" | "dying"`); this module never
 * mutates `boss.state`.
 *
 * - `initBossAiState(boss)`      — creates the per-boss AI state Map entry and
 *   registers the boss hull/anim/speed profile with `reze.bossMotor`, then
 *   `pushNearby` gently clears players away from the spawn point.
 * - `onBossDamagedAi(...)`       — threat table, phase-2 speed boost, rolling
 *   2.0s burst-damage stagger (flinch anim + motor hold).
 * - `onBossDyingAi(...)`         — DYING state, death anim, motor hold.
 * - `canHurtPlayer/markPlayerHurt` — per-player melee hurt grace window.
 * - `selectBestAbility(...)`     — scores a preset ability kit (slam/vortex/
 *   charge/laser_sweep/plasma_orbs) with LOS traces, recency penalty + jitter.
 * - `tickBossAi(boss, now, ctx)` — 10 Hz FSM (SPAWN_INTRO → ENGAGE/PATROL ↔
 *   MELEE_WINDUP → MELEE_RECOVERY, ABILITY_CAST, STAGGER, DYING) sending
 *   `reze.bossMotor.setCommand(...)` steering commands each tick.
 * - `getBossAiSnapshot(entId)`   — read-only state for tests / status logs.
 *
 * Import surface is deliberately frozen (zero circular imports): `reze`,
 * `core/config.js`, `core/engine.js`, `modules/zone_editor.js`,
 * `addons/boss_objectives.js`. Never imports `bosses.js` / `boss_abilities.js`;
 * the ability module is reached through the `ctx.abilities` handle passed to
 * `tickBossAi`.
 */

import * as reze from "reze";
import * as cfg from "../core/config.js";
import * as core from "../core/engine.js";
import * as zoneEditor from "../modules/zone_editor.js";
import * as objectives from "./boss_objectives.js";

// ============================================================================
// Frozen Contracts: FSM States & Archetype Tuning
// ============================================================================

export const AI_STATES = {
  SPAWN_INTRO: "spawn_intro",
  PATROL: "patrol",
  ENGAGE: "engage",
  MELEE_WINDUP: "melee_windup",
  MELEE_RECOVERY: "melee_recovery",
  ABILITY_CAST: "ability_cast",
  STAGGER: "stagger",
  DYING: "dying",
};

export const ARCHETYPES = {
  gargantua: {
    role: "bruiser",
    standoffDist: 68,
    meleeReach: 138,
    meleeConeHalfDeg: 78,
    meleeWindupSec: 0.25,
    meleeRecoverySec: 0.35,
    meleeCooldownSec: 1.25,
    meleeKnockback: 380,
    orbitDir: 0,
    preferredRange: 80,
    turnRateDeg: 300,
    staggerThresholdPct: 0.14,
  },
  controller: {
    role: "caster",
    standoffDist: 200,
    meleeReach: 118,
    meleeConeHalfDeg: 72,
    meleeWindupSec: 0.24,
    meleeRecoverySec: 0.35,
    meleeCooldownSec: 1.35,
    meleeKnockback: 360,
    orbitDir: 1,
    preferredRange: 220,
    backoffDist: 115,
    turnRateDeg: 360,
    staggerThresholdPct: 0.12,
  },
  agrunt: {
    role: "stalker",
    standoffDist: 62,
    meleeReach: 118,
    meleeConeHalfDeg: 78,
    meleeWindupSec: 0.20,
    meleeRecoverySec: 0.30,
    meleeCooldownSec: 1.10,
    meleeKnockback: 320,
    orbitDir: 1,
    flankAngleDeg: 24,
    preferredRange: 72,
    turnRateDeg: 360,
    staggerThresholdPct: 0.14,
  },
  gonarch: {
    role: "siege",
    standoffDist: 78,
    meleeReach: 148,
    meleeConeHalfDeg: 82,
    meleeWindupSec: 0.32,
    meleeRecoverySec: 0.45,
    meleeCooldownSec: 1.45,
    meleeKnockback: 440,
    orbitDir: 0,
    preferredRange: 90,
    turnRateDeg: 250,
    staggerThresholdPct: 0.18,
  },
};

// ============================================================================
// Module State
// ============================================================================

const aiStates = new Map(); // entId -> aiState
const aiBossRefs = new Map(); // entId -> boss (for read-only snapshots)

// ============================================================================
// Helpers
// ============================================================================

function dist2d(a, b) {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  return Math.hypot(dx, dy);
}

function angleDeltaDeg(a, b) {
  return ((a - b + 540) % 360) - 180;
}

function getArch(boss) {
  return (boss && ARCHETYPES[boss.presetKey]) || ARCHETYPES.gargantua;
}

/** Resolves a ctx-provided sound (flat map or per-presetKey map) with fallback. */
function ctxSound(ctx, boss, key) {
  const s = ctx && ctx.sounds;
  if (s) {
    if (typeof s[key] === "string" && s[key]) return s[key];
    const pk = boss && boss.presetKey;
    if (pk && s[pk] && typeof s[pk][key] === "string" && s[pk][key]) return s[pk][key];
  }
  return (ctx && ctx.fallbackSound) || "buttons/blip1.wav";
}

function numOr(v, fallback) {
  return Number.isFinite(v) ? v : fallback;
}

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

/**
 * Predicts a short-horizon horizontal intercept point ahead of a moving
 * target, clamped inside the arena leash and falling back to `target.origin`
 * if blocked by placed arena walls.
 */
function predictInterceptPos(origin, target, bossSpeed, boss, maxLeadSec = 0.55, maxLeadDist = 150) {
  const tOrig = target && target.origin ? target.origin : { x: 0, y: 0, z: 0 };
  const vel = target && target.velocity ? target.velocity : null;
  if (!vel) return tOrig;
  const vx = Number(vel.x) || 0;
  const vy = Number(vel.y) || 0;
  if (Math.hypot(vx, vy) <= 10) return tOrig;

  const dist = origin ? dist2d(origin, tOrig) : 0;
  const leadT = clamp((dist / Math.max(160, bossSpeed || 200)) * 0.65, 0, maxLeadSec);
  let lx = vx * leadT;
  let ly = vy * leadT;
  const leadLen = Math.hypot(lx, ly);
  if (leadLen <= 1e-3) return tOrig;
  if (leadLen > maxLeadDist) {
    const s = maxLeadDist / leadLen;
    lx *= s;
    ly *= s;
  }

  let px = tOrig.x + lx;
  let py = tOrig.y + ly;

  if (boss && boss.arenaRadius > 0 && boss.origin) {
    const maxR = boss.arenaRadius * 0.95;
    const dx = px - boss.origin.x;
    const dy = py - boss.origin.y;
    const d = Math.hypot(dx, dy);
    if (d > maxR && d > 1e-3) {
      px = boss.origin.x + (dx / d) * maxR;
      py = boss.origin.y + (dy / d) * maxR;
    }
  }

  if (boss) {
    const walls = extractArenaWalls(boss);
    if (walls.length > 0) {
      const segDx = px - tOrig.x;
      const segDy = py - tOrig.y;
      const segLen = Math.hypot(segDx, segDy);
      if (segLen > 1e-3) {
        const hitDist = raycastArenaWalls2D(tOrig, segDx, segDy, segLen, walls, computeBossBodyRadius(boss));
        if (hitDist < segLen * 0.9) return tOrig;
      }
    }
  }

  return { x: px, y: py, z: tOrig.z };
}

/**
 * Computes pursuit move speed, granting melee archetypes a catch-up surge
 * when closing distance or chasing sprinting players.
 */
function computePursuitSpeed(boss, ai, arch, dist2dTarget, targetSpeed) {
  const base = Number.isFinite(boss.moveSpeed) ? boss.moveSpeed : 200;
  if (arch.role !== "caster" && dist2dTarget > arch.meleeReach * 1.1 && (targetSpeed > 90 || dist2dTarget > 180)) {
    if (boss.enraged) {
      return Math.min(420, Math.max(base * 1.28, 275));
    }
    if (ai && ai.phase === 2) {
      return Math.min(420, Math.max(base * 1.25, 250));
    }
    return Math.min(420, Math.max(base * 1.22, arch.role === "siege" ? 215 : 235));
  }
  return base;
}

/**
 * Exact outer body half-width of the boss hull (no 0.9 shrink): the larger of
 * the preset AABB `mins.x` / `maxs.x` absolute half-extents, floored at 28u.
 * @param {object} boss
 * @returns {number}
 */
export function computeBossBodyRadius(boss) {
  const preset = (boss && boss.preset) || {};
  return Math.max(
    28,
    Math.ceil(Math.max(Math.abs(preset?.mins?.x || 32), Math.abs(preset?.maxs?.x || 32)))
  );
}

// ============================================================================
// Lifecycle: init / cleanup
// ============================================================================

/**
 * Pushes one wall descriptor with an effective AABB half-thickness matching
 * `boss_objectives.js:spawnBossStructures`: axis-aligned walls spawn a single
 * box expanded by `thickness/2` on every side (+4u safety); diagonal walls
 * spawn up to 10 overlapping segment boxes, whose overlap inflates the
 * effective half-thickness along the segment normal.
 */
function pushWallEntry(walls, ax, ay, bx, by, floorZ, height, thickness) {
  const len = Math.hypot(bx - ax, by - ay);
  const rawHalfT = Math.max(2, thickness * 0.5);
  let effHalfT = rawHalfT + 4;
  if (len > 1e-3 && Math.abs(bx - ax) > 24 && Math.abs(by - ay) > 24) {
    const segs = Math.max(2, Math.min(10, Math.ceil(len / 32)));
    const sx = Math.abs(bx - ax) / segs;
    const sy = Math.abs(by - ay) / segs;
    const nx = Math.abs(-(by - ay) / len);
    const ny = Math.abs((bx - ax) / len);
    effHalfT = (sx * 0.5 + rawHalfT) * nx + (sy * 0.5 + rawHalfT) * ny + 4;
  }
  walls.push({
    ax,
    ay,
    bx,
    by,
    minZ: floorZ,
    maxZ: floorZ + height,
    halfThickness: Math.round(effHalfT * 10) / 10,
  });
}

/**
 * Convert `boss.structures` wall entries plus the energy `boss.gate` into
 * native `BossArenaWall` descriptors.
 * @param {object} boss
 * @returns {Array<{ax:number, ay:number, bx:number, by:number, minZ:number, maxZ:number, halfThickness:number}>}
 */
export function extractArenaWalls(boss) {
  const structures = boss && Array.isArray(boss.structures) ? boss.structures : [];
  const walls = [];
  for (const s of structures) {
    if (!s || s.kind !== "wall" || !s.pointA || !s.pointB) continue;
    const floorZ = Number.isFinite(s.floorZ)
      ? s.floorZ
      : Number.isFinite(s.pointA.z)
        ? s.pointA.z
        : -8192;
    const height = Number.isFinite(s.height) && s.height > 0 ? s.height : 140;
    const thickness = Number.isFinite(s.thickness) && s.thickness > 0 ? s.thickness : 28;
    pushWallEntry(
      walls,
      Number(s.pointA.x) || 0,
      Number(s.pointA.y) || 0,
      Number(s.pointB.x) || 0,
      Number(s.pointB.y) || 0,
      floorZ,
      height,
      thickness
    );
  }
  const gate = boss && boss.gate;
  if (gate && gate.pointA && gate.pointB) {
    const floorZ = Number.isFinite(gate.floorZ)
      ? gate.floorZ
      : Math.min(Number(gate.pointA.z) || 0, Number(gate.pointB.z) || 0);
    const height = Number.isFinite(gate.height) && gate.height > 0 ? gate.height : 140;
    const thickness = Number.isFinite(gate.thickness) && gate.thickness > 0 ? gate.thickness : 28;
    pushWallEntry(
      walls,
      Number(gate.pointA.x) || 0,
      Number(gate.pointA.y) || 0,
      Number(gate.pointB.x) || 0,
      Number(gate.pointB.y) || 0,
      floorZ,
      height,
      thickness
    );
  }
  return walls;
}

function rayCircleHitDist2D(ox, oy, dx, dy, cx, cy, r, bestDist) {
  const fx = ox - cx;
  const fy = oy - cy;
  const b = 2 * (fx * dx + fy * dy);
  const c = fx * fx + fy * fy - r * r;
  if (c <= 0) return b < 0 ? 0 : bestDist;
  const disc = b * b - 4 * c; // dx^2 + dy^2 == 1
  if (disc < 0) return bestDist;
  const t = (-b - Math.sqrt(disc)) * 0.5;
  return t >= 0 && t < bestDist ? t : bestDist;
}

/**
 * Analytic 2D ray-vs-placed-arena-walls distance from `origin` along
 * `(dirX, dirY)`, inflated by `clearance` + wall half-thickness. Returns
 * `maxDist` when the lane is clear.
 */
export function raycastArenaWalls2D(origin, dirX, dirY, maxDist, walls, clearance = 0) {
  if (!origin || !Array.isArray(walls) || walls.length === 0 || maxDist <= 0) {
    return maxDist;
  }
  const len = Math.hypot(dirX, dirY);
  if (len <= 1e-6) return maxDist;
  const ux = dirX / len;
  const uy = dirY / len;
  const ox = Number(origin.x) || 0;
  const oy = Number(origin.y) || 0;
  const oz = Number(origin.z) || 0;
  let best = maxDist;

  for (const w of walls) {
    if (!w) continue;
    if (Number.isFinite(w.minZ) && Number.isFinite(w.maxZ)) {
      if (oz + 96 <= w.minZ + 2 || oz >= w.maxZ - 2) continue;
    }
    const r = Math.max(0, clearance) + (Number.isFinite(w.halfThickness) ? w.halfThickness : 14);
    const abx = w.bx - w.ax;
    const aby = w.by - w.ay;
    const segLen = Math.hypot(abx, aby);
    if (segLen <= 1e-3) {
      best = rayCircleHitDist2D(ox, oy, ux, uy, w.ax, w.ay, r, best);
      continue;
    }
    const sx = abx / segLen;
    const sy = aby / segLen;
    const nx = -sy;
    const ny = sx;

    const tSeg = Math.max(0, Math.min(1, ((ox - w.ax) * abx + (oy - w.ay) * aby) / (segLen * segLen)));
    const px = ox - (w.ax + abx * tSeg);
    const py = oy - (w.ay + aby * tSeg);
    const pLen = Math.hypot(px, py);
    if (pLen < r) {
      const pnx = pLen > 1e-4 ? px / pLen : nx;
      const pny = pLen > 1e-4 ? py / pLen : ny;
      if (ux * pnx + uy * pny < 0) return 0;
      continue;
    }

    const d0 = (ox - w.ax) * nx + (oy - w.ay) * ny;
    const dv = ux * nx + uy * ny;
    if (Math.abs(dv) > 1e-6) {
      const targetD = dv < 0 ? r : -r;
      const t = (targetD - d0) / dv;
      if (t >= 0 && t < best) {
        const s = (ox + ux * t - w.ax) * sx + (oy + uy * t - w.ay) * sy;
        if (s >= 0 && s <= segLen) best = t;
      }
    }
    best = rayCircleHitDist2D(ox, oy, ux, uy, w.ax, w.ay, r, best);
    best = rayCircleHitDist2D(ox, oy, ux, uy, w.bx, w.by, r, best);
  }
  return best;
}

/**
 * Creates the per-boss AI state and registers the boss with the native
 * `reze.bossMotor` movement controller (guarded: no-op when the motor API is
 * unavailable). Also pushes nearby players away from the spawn point.
 * Does NOT mutate `boss.state` — that stays owned by `bosses.js`.
 */
export function initBossAiState(boss, now = reze.server.gameTime, xenFx = null) {
  if (!boss || !Number.isFinite(boss.entId)) return null;
  const arch = getArch(boss);
  const preset = boss.preset || {};
  const moveSpeed = Number.isFinite(boss.moveSpeed) ? boss.moveSpeed : 200;

  const bodyRadius = computeBossBodyRadius(boss);

  const aiState = {
    state: AI_STATES.SPAWN_INTRO,
    phase: 1, // 1: >60% HP, 2: <=60% HP (+10% speed), 3: <=35% HP enraged
    introStartAt: now,
    introBurstDone: false,
    xenFx: xenFx || null,
    introEndAt: now + (boss.testMode ? 0.4 : Number(cfg.get("bosses.spawn_intro_sec", 2.2)) || 2.2),
    targetId: 0,
    targetLockedUntil: 0,
    threatByPlayer: new Map(), // playerId -> threat
    hurtGraceByPlayer: new Map(), // playerId -> lastHurtAt
    burstSamples: [], // { t, dmg } rolling 2.0s stagger window
    staggerUntil: 0,
    nextStaggerAt: 0,
    meleeState: null, // { startedAt, hitAt, endAt, aimYaw, targetId, hitDone }
    meleeReadyAt: now + 1.5,
    lastAbilityKey: null,
    lastAbilityAt: -999,
    flankSign: 1,
    nextFlankFlipAt: now + 4.0,
    lastTickAt: now,
  };
  aiStates.set(boss.entId, aiState);
  aiBossRefs.set(boss.entId, boss);

  if (reze.bossMotor && typeof reze.bossMotor.register === "function") {
    reze.bossMotor.register(boss.entId, {
      bodyRadius,
      minsZ: preset.mins.z,
      maxsZ: preset.maxs.z,
      hoverZ: preset.hoverZ,
      hoverBobAmp: preset.hoverZ > 0 ? 5.0 : 0.0,
      hoverBobFreq: 2.2,
      initialFloorZ: boss.floorZ,
      stepHeight: 26,
      maxSafeDrop: 96,
      accel: 760,
      decel: 960,
      turnRateDeg: arch.turnRateDeg,
      nominalWalkSpeed: Math.max(80, Math.round(moveSpeed * 0.72)),
      nominalRunSpeed: Math.max(120, Math.round(moveSpeed)),
      seqIdle: preset.seq.idle,
      seqWalk: preset.seq.walk,
      seqRun: preset.seq.run,
      separationEnabled: true,
      walls: extractArenaWalls(boss),
    });
    if (typeof reze.bossMotor.setCommand === "function") {
      // True arena leash from tick 0
      reze.bossMotor.setCommand(boss.entId, {
        mode: "hold",
        desiredSpeed: 0,
        leashCenter: boss.origin,
        leashRadius: boss.arenaRadius,
        animLocked: true,
      });
    }
    if (typeof reze.bossMotor.pushNearby === "function") {
      // Gently push anyone near the spawn point outward immediately
      reze.bossMotor.pushNearby(boss.entId, bodyRadius + 64, 260);
    }
  }

  if (!boss.testMode) {
    const ent = reze.entities.byId(boss.entId);
    if (ent && ent.valid && typeof ent.setRendering === "function") {
      // Emerald Xen hologram materialization (kRenderFxHologram + kRenderTransAdd)
      ent.setRendering(16, { r: 70, g: 255, b: 140 }, 5, 35);
    }
    if (ent && ent.valid && typeof ent.setAnim === "function") {
      ent.setAnim(preset.seq.enrage ?? preset.seq.idle, 0.75, true);
    }
    if (ent && ent.valid) {
      // Opening Xen rift sounds + shockwave
      if (xenFx?.sounds?.open) reze.sound.emitAt(ent.origin, xenFx.sounds.open, 1.0, 0.8, 0, 100);
      if (xenFx?.sounds?.charge) reze.sound.emitAt(ent.origin, xenFx.sounds.charge, 0.9, 0.85, 0, 100);
      if (xenFx?.sprShockwave > 0) {
        reze.fx.beamCylinder({ x: ent.origin.x, y: ent.origin.y, z: boss.floorZ + 8 }, 110, xenFx.sprShockwave, {
          lifeTenths: 14,
          width: 16,
          noise: 6,
          color: { r: 70, g: 255, b: 140 },
          brightness: 245,
          speed: 12,
        });
      }
      for (const p of reze.players.alive()) {
        if (!p || !p.connected || !p.alive || p.bot || p.hltv) continue;
        if (reze.vec.distance(ent.origin, p.origin) > 750) continue;
        p.screenFade({ duration: 0.35, hold: 0.05, flags: 0, r: 60, g: 255, b: 130, alpha: 50 });
        if (typeof p.screenShake === "function") {
          p.screenShake({ amplitude: 4, duration: 0.45, frequency: 35 });
        }
      }
    }
  }

  return aiState;
}

/** Deletes one boss's AI state and unregisters it from the motor. */
export function cleanupBossAiState(entId) {
  aiStates.delete(entId);
  aiBossRefs.delete(entId);
  reze.bossMotor?.unregister?.(entId);
}

/** Deletes every boss AI state and clears the motor. */
export function cleanupAllBossAiStates() {
  aiStates.clear();
  aiBossRefs.clear();
  reze.bossMotor?.clear?.();
}

// ============================================================================
// Damage / Death Hooks
// ============================================================================

/**
 * Feeds damage into the AI: threat for the attacker, phase-2 transition with
 * +10% speed (unless enraged -> phase 3), and a rolling 2.0s burst-damage
 * stagger check that flinches the boss and holds the motor.
 */
export function onBossDamagedAi(boss, attackerId, damage, now = reze.server.gameTime) {
  if (!boss) return;
  const ai = aiStates.get(boss.entId);
  if (!ai) return;

  const dmg = Number(damage) || 0;
  if (Number.isFinite(attackerId) && attackerId >= 1) {
    ai.threatByPlayer.set(attackerId, (ai.threatByPlayer.get(attackerId) || 0) + dmg);
  }

  const ratio = boss.maxHp > 0 ? boss.curHp / boss.maxHp : 1;
  if (boss.enraged) {
    ai.phase = 3;
  } else if (ratio <= 0.60 && ai.phase < 2) {
    ai.phase = 2;
    boss.moveSpeed = Math.min(420, Math.round((boss.baseMoveSpeed || boss.moveSpeed) * 1.10));
  }

  // Rolling 2.0s burst window -> stagger
  ai.burstSamples.push({ t: now, dmg });
  ai.burstSamples = ai.burstSamples.filter((s) => s.t >= now - 2.0);
  let burstSum = 0;
  for (const s of ai.burstSamples) burstSum += s.dmg;

  const arch = getArch(boss);
  if (
    burstSum >= boss.maxHp * arch.staggerThresholdPct &&
    now >= ai.nextStaggerAt &&
    ai.state !== AI_STATES.DYING &&
    ai.state !== AI_STATES.SPAWN_INTRO &&
    ai.state !== AI_STATES.ABILITY_CAST &&
    !boss.movementLocked
  ) {
    ai.state = AI_STATES.STAGGER;
    ai.staggerUntil = now + 0.38;
    ai.nextStaggerAt = now + 12.0;
    ai.burstSamples = [];

    const ent = reze.entities.byId(boss.entId);
    if (ent && ent.valid && typeof ent.setAnim === "function") {
      const seq = boss.preset.seq.flinch ?? boss.preset.seq.idle;
      ent.setAnim(seq, 1.2, true);
    }
    reze.bossMotor?.setCommand?.(boss.entId, {
      mode: "hold",
      animLocked: true,
      leashCenter: boss.origin,
      leashRadius: boss.arenaRadius,
    });
  }
}

/** Puts the AI into DYING: motor hold + death animation. */
export function onBossDyingAi(boss) {
  if (!boss) return;
  const ai = aiStates.get(boss.entId);
  if (ai) ai.state = AI_STATES.DYING;
  reze.bossMotor?.setCommand?.(boss.entId, {
    mode: "hold",
    animLocked: true,
    desiredSpeed: 0,
    leashCenter: boss.origin,
    leashRadius: boss.arenaRadius,
  });
  const ent = reze.entities.byId(boss.entId);
  if (ent && ent.valid && typeof ent.setAnim === "function") {
    ent.setAnim(boss.preset.seq.die, 1.0, true);
  }
}

// ============================================================================
// Per-Player Melee Hurt Grace
// ============================================================================

/** True when `playerId` may be hurt again by the boss's melee this tick. */
export function canHurtPlayer(boss, playerId, now = reze.server.gameTime) {
  const hurtGraceSec = Number(cfg.get("bosses.hurt_grace_sec", 0.65)) || 0.65;
  const ai = boss ? aiStates.get(boss.entId) : null;
  const lastHurt = ai ? ai.hurtGraceByPlayer.get(playerId) : undefined;
  if (!Number.isFinite(lastHurt)) return true;
  return now - lastHurt >= hurtGraceSec;
}

/** Records that `playerId` was hurt by the boss's melee at `now`. */
export function markPlayerHurt(boss, playerId, now = reze.server.gameTime) {
  const ai = boss ? aiStates.get(boss.entId) : null;
  if (ai) ai.hurtGraceByPlayer.set(playerId, now);
}

// ============================================================================
// Ability Selection
// ============================================================================

/**
 * Scores each key in `kit` against the current fight (eligible player counts,
 * target distance / movement, LOS traces) and returns the best ability key.
 * Applies a recency penalty for repeating `ai.lastAbilityKey` plus mild jitter;
 * returns `null` when every ability scores <= 0. Updates the AI's
 * lastAbility bookkeeping on selection.
 */
export function selectBestAbility(boss, entPos, target, kit, now = reze.server.gameTime) {
  if (!Array.isArray(kit) || kit.length === 0) return null;
  const ai = boss ? aiStates.get(boss.entId) : null;
  const arch = boss ? getArch(boss) : null;
  const origin = entPos || (boss && boss.origin) || { x: 0, y: 0, z: 0 };
  const dist = target && target.origin ? dist2d(origin, target.origin) : Infinity;
  const targetSpeed = target && target.velocity ? reze.vec.length(target.velocity) : 0;

  // Eligible players for AoE scoring (hit_zombies config + editor sessions)
  const hitZombies = Boolean(cfg.get("bosses.hit_zombies", false));
  const elig = [];
  let nearest = Infinity;
  for (const p of reze.players.alive()) {
    if (!p || !p.connected || !p.alive) continue;
    if (!hitZombies && !core.isHuman(p.id)) continue;
    if (boss && !boss.testMode && zoneEditor.isEditing(p.id)) continue;
    const d = reze.vec.distance(origin, p.origin);
    if (d < nearest) nearest = d;
    elig.push(d);
  }
  const countWithin = (r) => {
    let n = 0;
    for (const d of elig) if (d <= r) n++;
    return n;
  };

  // Clear line of sight boss chest -> target chest
  let losClear = false;
  if (target && target.origin) {
    const tr = reze.entities.traceLine(
      { x: origin.x, y: origin.y, z: origin.z + 36 },
      { x: target.origin.x, y: target.origin.y, z: target.origin.z + 36 },
      boss ? boss.entId : 0,
      true
    );
    losClear = Boolean(tr && tr.fraction >= 0.85);
  }

  const arenaR = Math.max(380, Number(boss && boss.arenaRadius) || 380);
  const slamMaxDist = boss && boss.enraged ? 350 : 290;
  const vortexMaxDist = boss && boss.enraged ? 450 : 410;

  let bestKey = null;
  let bestScore = 0;
  for (const key of kit) {
    let score = 0;
    switch (key) {
      case "slam": {
        // Only cast when at least 1 eligible player is inside shockwave range.
        const near = countWithin(slamMaxDist);
        if (near > 0) {
          score = 75 + 40 * near + (dist <= 170 ? 20 : 0);
        }
        break;
      }
      case "vortex": {
        // Best when multiple players are nearby, caster is threatened, or target is kiting.
        const within = countWithin(vortexMaxDist);
        const kiting = dist >= 130 && dist <= 440;
        if (within >= 2 || (arch && arch.role === "caster" && within >= 1) || kiting) {
          score = 75 + 15 * within + (kiting ? 25 : 0);
        }
        break;
      }
      case "charge": {
        // Gap closer along a clear lane — never charge straight through BSP or arena walls.
        if (dist >= 130 && dist <= Math.max(650, arenaR * 1.5) && target && target.origin) {
          const tr = reze.entities.traceLine(
            { x: origin.x, y: origin.y, z: origin.z + 36 },
            { x: target.origin.x, y: target.origin.y, z: target.origin.z + 36 },
            boss ? boss.entId : 0,
            true
          );
          const dx = target.origin.x - origin.x;
          const dy = target.origin.y - origin.y;
          const bodyR = computeBossBodyRadius(boss);
          const arenaDist = raycastArenaWalls2D(origin, dx, dy, dist, extractArenaWalls(boss), bodyR);
          const bspDist = tr ? tr.fraction * dist : dist;
          const minClear = Math.min(dist * 0.85, Math.max(120, dist - 72));
          if (arenaDist < 110 || bspDist < 110 || arenaDist < minClear || bspDist < minClear) score = 0;
          else score = 90 + (dist > 220 ? 15 : 0) + (targetSpeed > 120 ? 15 : 0);
        }
        break;
      }
      case "laser_sweep": {
        // Strong across mid-to-full-arena range with clear LOS.
        if (dist >= 110 && dist <= Math.max(760, arenaR * 1.85)) {
          score = (losClear ? 90 : 25) + (dist > 220 ? 15 : 0);
        }
        break;
      }
      case "plasma_orbs": {
        // Strong across mid-to-full-arena range, especially against moving targets.
        if (dist >= 110 && dist <= Math.max(820, arenaR * 1.95)) {
          score = 85 + (targetSpeed > 40 ? 20 : 0);
          if (!losClear) score *= 0.45;
        }
        break;
      }
      default:
        score = 0;
    }

    if (score <= 0) continue; // disqualified abilities never receive jitter

    if (ai && key === ai.lastAbilityKey) score *= 0.35; // recency penalty
    score += Math.random() * 0.15; // mild jitter so fights feel dynamic

    if (score > bestScore) {
      bestScore = score;
      bestKey = key;
    }
  }

  const chosen = bestScore > 0 ? bestKey : null;
  if (ai && chosen) {
    ai.lastAbilityKey = chosen;
    ai.lastAbilityAt = now;
  }
  return chosen;
}

// ============================================================================
// Melee Cleave (directional AoE swing executed at the windup hit point)
// ============================================================================

function executeMeleeCleave(boss, ent, arch, meleeState, now, ctx) {
  const preset = boss.preset;
  const hitZombies = Boolean(cfg.get("bosses.hit_zombies", false));

  // Swing FX + sound (once per swing)
  reze.sound.emitAt(ent.origin, ctxSound(ctx, boss, "attack"), 1.0, 1.0, 0, 100);
  if (ctx && ctx.sprShockwave > 0) {
    reze.fx.beamCylinder(ent.origin, Math.max(40, arch.meleeReach * 0.6), ctx.sprShockwave, {
      lifeTenths: 8,
      width: 12,
      noise: 0,
      color: preset.color,
      brightness: 240,
      speed: 14,
    });
  }
  reze.fx.dlight(ent.origin, 24, preset.color, 8, 20);

  for (const p of reze.players.alive()) {
    if (!p || !p.connected || !p.alive) continue;
    if (!hitZombies && !core.isHuman(p.id)) continue;
    if (!boss.testMode && zoneEditor.isEditing(p.id)) continue;

    const dx = p.origin.x - ent.origin.x;
    const dy = p.origin.y - ent.origin.y;
    const d2 = Math.hypot(dx, dy);
    if (d2 > arch.meleeReach) continue;
    if (Math.abs(p.origin.z - ent.origin.z) > 96) continue;
    if (d2 > 1e-6) {
      const ang = (Math.atan2(dy, dx) * 180) / Math.PI;
      if (Math.abs(angleDeltaDeg(ang, meleeState.aimYaw)) > arch.meleeConeHalfDeg) continue;
    }
    // LOS from boss chest to player chest
    const tr = reze.entities.traceLine(
      { x: ent.origin.x, y: ent.origin.y, z: ent.origin.z + 36 },
      { x: p.origin.x, y: p.origin.y, z: p.origin.z + 24 },
      boss.entId,
      true
    );
    if (!tr || tr.fraction < 0.85) continue;
    if (!canHurtPlayer(boss, p.id, now)) continue;

    if (!boss.testMode) {
      const dmg = preset.meleeDamage;
      if (p.health <= dmg) {
        p.kill(false);
        reze.hud.deathMessage(boss.entId, p.id, false, "boss");
      } else {
        p.health = Math.max(1, p.health - dmg);
      }
    }
    markPlayerHurt(boss, p.id, now);

    // Clean outward knockback
    const len = d2 || 1;
    p.applyKnockback(
      {
        x: (dx / len) * arch.meleeKnockback,
        y: (dy / len) * arch.meleeKnockback,
        z: arch.meleeKnockback * 0.6,
      },
      boss.entId,
      900,
      480
    );
    if (!p.bot && !p.hltv) {
      p.screenFade({
        duration: 0.25,
        hold: 0.05,
        flags: 0,
        r: preset.color.r,
        g: preset.color.g,
        b: preset.color.b,
        alpha: 110,
      });
      if (typeof p.screenShake === "function") {
        p.screenShake({ amplitude: 8, duration: 0.4, frequency: 45 });
      }
    }
  }
}

// ============================================================================
// 10 Hz AI Tick (FSM + motor steering commands)
// ============================================================================

/**
 * Advances one boss's AI by one tick. `ctx` = { abilities, sounds,
 * sprShockwave, fallbackSound } — `abilities.tickBossAbilities(boss, target,
 * now)` is consulted first so an in-flight telegraphed ability owns the boss
 * (`ABILITY_CAST`) and this layer does not fight it for the motor.
 */
export function tickBossAi(boss, now, ctx) {
  if (!boss) return;
  const ai = aiStates.get(boss.entId);
  if (!ai) return;

  const ent = reze.entities.byId(boss.entId);
  if (!ent || !ent.valid) {
    cleanupBossAiState(boss.entId);
    return;
  }

  const c = ctx || {};
  const arch = getArch(boss);
  const preset = boss.preset;

  // Live motor state (guarded — graceful when the motor API is absent)
  const motorState = reze.bossMotor?.getState?.(boss.entId) || null;
  if (motorState && motorState.active !== false) {
    if (Number.isFinite(motorState.floorZ)) boss.floorZ = motorState.floorZ;
    if (Number.isFinite(motorState.yaw)) boss.yaw = motorState.yaw;
  }

  let dt = now - ai.lastTickAt;
  if (!Number.isFinite(dt) || dt < 0) dt = 0;
  ai.lastTickAt = now;

  if (boss.state === "dying") ai.state = AI_STATES.DYING;

  // Phase from live HP / enrage flag
  const hpRatio = boss.maxHp > 0 ? boss.curHp / boss.maxHp : 1;
  ai.phase = boss.enraged ? 3 : hpRatio <= 0.6 ? 2 : 1;

  // Threat decay
  for (const [pid, th] of ai.threatByPlayer) {
    const decayed = th * Math.pow(0.92, dt);
    if (decayed < 0.01) ai.threatByPlayer.delete(pid);
    else ai.threatByPlayer.set(pid, decayed);
  }

  // ---- Target selection (threat + proximity + LOS + hysteresis) ----
  const isEligible = (p) =>
    Boolean(p && p.connected && p.alive && core.isHuman(p.id) && (boss.testMode || !zoneEditor.isEditing(p.id)));

  let target = null;
  let best = null;
  let bestScore = -Infinity;
  let curScore = -Infinity;
  const cur = ai.targetId > 0 ? reze.players.byId(ai.targetId) : null;
  const curValid = Boolean(cur && isEligible(cur));

  for (const p of reze.players.alive()) {
    if (!isEligible(p)) continue;
    const dist = reze.vec.distance(p.origin, ent.origin);
    let hasLOS = false;
    if (dist2d(p.origin, ent.origin) <= 1600) {
      const tr = reze.entities.traceLine(
        { x: ent.origin.x, y: ent.origin.y, z: ent.origin.z + 36 },
        { x: p.origin.x, y: p.origin.y, z: p.origin.z + 24 },
        boss.entId,
        true
      );
      hasLOS = Boolean(tr && tr.fraction >= 0.85);
    }
    const threat = ai.threatByPlayer.get(p.id) || 0;
    const score =
      (threat + (600 / (dist + 60)) * 220) * (hasLOS ? 1.5 : 0.7) * (p.id === ai.targetId ? 1.35 : 1.0);
    if (score > bestScore) {
      bestScore = score;
      best = p;
    }
    if (cur && p.id === cur.id) curScore = score;
  }

  if (curValid) {
    target = cur;
    if (best && best.id !== cur.id && (bestScore > curScore * 1.5 || now >= ai.targetLockedUntil)) {
      // New target dominates (>1.5x) or the lock expired — switch
      target = best;
      ai.targetId = best.id;
      ai.targetLockedUntil = now + 1.5;
    } else if (now >= ai.targetLockedUntil) {
      ai.targetLockedUntil = now + 1.5; // re-lock the current target
    }
  } else if (best) {
    target = best;
    ai.targetId = best.id;
    ai.targetLockedUntil = now + 1.5;
  } else {
    ai.targetId = 0;
  }

  const setCmd = (cmd) => {
    reze.bossMotor?.setCommand?.(boss.entId, cmd);
  };
  const leashOf = (nav) => ({
    leashCenter: {
      x: nav && Number.isFinite(nav.leashCenterX) ? nav.leashCenterX : boss.origin.x,
      y: nav && Number.isFinite(nav.leashCenterY) ? nav.leashCenterY : boss.origin.y,
      z: ent.origin.z,
    },
    leashRadius: nav && Number.isFinite(nav.leashRadius) ? nav.leashRadius : boss.arenaRadius,
  });
  const faceAlong = (yawDeg) => {
    const r = (yawDeg * Math.PI) / 180;
    return {
      x: ent.origin.x + Math.cos(r) * 120,
      y: ent.origin.y + Math.sin(r) * 120,
      z: ent.origin.z,
    };
  };

  // ---- FSM ----

  if (ai.state === AI_STATES.DYING) {
    setCmd({ mode: "hold", animLocked: true, desiredSpeed: 0, leashCenter: boss.origin, leashRadius: boss.arenaRadius });
    return;
  }

  if (ai.state === AI_STATES.SPAWN_INTRO) {
    // Xen World Portal emergence: hold in place while the emerald hologram
    // ramps up behind a portal beam + crackling tendrils, then burst into a
    // solid materialization at ~72% progress.
    const fx = c.xenFx || ai.xenFx || {};
    const introDur = Math.max(0.1, ai.introEndAt - ai.introStartAt);
    const progress = Math.max(0, Math.min(1, (now - ai.introStartAt) / introDur));
    if (now < ai.introEndAt) {
      setCmd({
        mode: "hold",
        facePos: target ? target.origin : undefined,
        hasFacePos: !!target,
        animLocked: true,
        desiredSpeed: 0,
        leashCenter: boss.origin,
        leashRadius: boss.arenaRadius,
      });
      if (!boss.testMode) {
        if (progress < 0.72) {
          // Ramp the hologram opacity up as the portal charges
          if (!boss.enraged && typeof ent.setRendering === "function") {
            ent.setRendering(16, { r: 70, g: 255, b: 140 }, 5, Math.min(235, Math.round(35 + progress * 270)));
          }
          const portalPos = { x: ent.origin.x, y: ent.origin.y, z: boss.floorZ + preset.hoverZ + 56 };
          if (fx.sprXenPortal > 0) {
            reze.fx.tempSprite(portalPos, fx.sprXenPortal, Math.round(8 + progress * 8), 235);
          }
          if (fx.sprXenBeam > 0) {
            reze.fx.beamPoints(
              { x: ent.origin.x, y: ent.origin.y, z: boss.floorZ + 280 },
              { x: ent.origin.x, y: ent.origin.y, z: boss.floorZ + 4 },
              fx.sprXenBeam,
              3,
              28,
              { r: 70, g: 255, b: 135 },
              245,
              24,
              20
            );
          }
          if (fx.sprLgtning > 0) {
            // 3 crackling tendrils from the portal to random ground points around the boss
            for (let i = 0; i < 3; i++) {
              const ang = Math.random() * Math.PI * 2;
              const rad = 75 + Math.random() * 60;
              reze.fx.beamPoints(
                portalPos,
                { x: ent.origin.x + Math.cos(ang) * rad, y: ent.origin.y + Math.sin(ang) * rad, z: boss.floorZ + 8 },
                fx.sprLgtning,
                3,
                7,
                { r: 100, g: 255, b: 170 },
                240,
                22,
                20
              );
            }
          }
          reze.fx.dlight(portalPos, Math.round(28 + progress * 24), { r: 60, g: 255, b: 135 }, 4, 24);
        } else if (!ai.introBurstDone) {
          // Arrival burst: materialize solid, roar, double shockwave, flare + sparks
          ai.introBurstDone = true;
          if (!boss.enraged && typeof ent.setRendering === "function") {
            ent.setRendering(0, { r: 255, g: 255, b: 255 }, 0, 255);
          }
          if (typeof ent.setAnim === "function") {
            ent.setAnim(preset.seq.enrage ?? preset.seq.stomp ?? preset.seq.attack, 1.15, true);
          }
          const shockSpr = fx.sprShockwave || c.sprShockwave;
          if (shockSpr > 0) {
            const burstPos = { x: ent.origin.x, y: ent.origin.y, z: boss.floorZ + 8 };
            reze.fx.beamCylinder(burstPos, 180, shockSpr, {
              lifeTenths: 14,
              width: 18,
              noise: 6,
              color: { r: 70, g: 255, b: 140 },
              brightness: 245,
              speed: 12,
            });
            reze.fx.beamCylinder(burstPos, 105, shockSpr, {
              lifeTenths: 12,
              width: 14,
              noise: 4,
              color: preset.color,
              brightness: 240,
              speed: 14,
            });
          }
          if (fx.sprXenFlare > 0) {
            reze.fx.tempSprite({ x: ent.origin.x, y: ent.origin.y, z: boss.floorZ + preset.hoverZ + 48 }, fx.sprXenFlare, 14, 250);
          }
          for (let i = 0; i < 6; i++) {
            const ang = Math.random() * Math.PI * 2;
            const rad = 16 + Math.random() * 48;
            reze.fx.sparks({
              x: ent.origin.x + Math.cos(ang) * rad,
              y: ent.origin.y + Math.sin(ang) * rad,
              z: boss.floorZ + 8 + Math.random() * 48,
            });
          }
          reze.fx.dlight(ent.origin, 52, { r: 80, g: 255, b: 150 }, 16, 26);
          if (fx.sounds?.arrive) reze.sound.emitAt(ent.origin, fx.sounds.arrive, 1.0, 0.85, 0, 100);
          reze.sound.emitAt(ent.origin, ctxSound(c, boss, "spawn"), 1.0, 1.1, 0, 100);
          for (const p of reze.players.alive()) {
            if (!p || !p.connected || !p.alive || p.bot || p.hltv) continue;
            if (!core.isHuman(p.id)) continue;
            if (reze.vec.distance(ent.origin, p.origin) > 750) continue;
            if (typeof p.screenShake === "function") {
              p.screenShake({ amplitude: 9, duration: 0.55, frequency: 45 });
            }
          }
          const bodyRadius = Math.max(24, Math.round(Math.max(Math.abs(preset.mins.x), Math.abs(preset.maxs.x)) * 0.9));
          reze.bossMotor?.pushNearby?.(boss.entId, bodyRadius + 72, 280);
        }
      }
      return;
    }
    // Intro finished — safety restore in case the burst never fired
    if (!boss.enraged && !ai.introBurstDone && typeof ent.setRendering === "function") {
      ent.setRendering(0, { r: 255, g: 255, b: 255 }, 0, 255);
      ai.introBurstDone = true;
    }
    ai.state = AI_STATES.ENGAGE;
  }

  if (ai.state === AI_STATES.STAGGER) {
    if (now < ai.staggerUntil) {
      setCmd({ mode: "hold", animLocked: true, desiredSpeed: 0, leashCenter: boss.origin, leashRadius: boss.arenaRadius });
      return;
    }
    setCmd({ mode: "hold", animLocked: false, desiredSpeed: 0, leashCenter: boss.origin, leashRadius: boss.arenaRadius }); // clear anim lock
    ai.state = AI_STATES.ENGAGE;
  }

  // Abilities own the boss while a telegraphed cast locks movement; do not
  // start a new cast mid-melee-windup so swings are never silently aborted.
  const ab =
    c.abilities && typeof c.abilities.tickBossAbilities === "function"
      ? c.abilities.tickBossAbilities(boss, target, now, { allowNewCast: ai.state !== AI_STATES.MELEE_WINDUP })
      : { movementLocked: false };
  if (ab && ab.movementLocked) {
    ai.state = AI_STATES.ABILITY_CAST;
    ai._wasAbilityLocked = true;
    return;
  }
  if (ai._wasAbilityLocked) {
    ai._wasAbilityLocked = false;
    // Prevent an instant melee + ability two-shot right after a cast
    ai.meleeReadyAt = Math.max(ai.meleeReadyAt, now + 0.85);
    ai.state = AI_STATES.ENGAGE;
  }

  const sendWindupMotorCmd = (liveTgt, aimYaw, leashNav) => {
    const lungeSpeed = Math.min(420, Math.max((boss.moveSpeed || 200) * 1.1, 235));
    if (liveTgt && dist2d(ent.origin, liveTgt.origin) > arch.standoffDist) {
      setCmd({
        mode: "move",
        goal: { x: liveTgt.origin.x, y: liveTgt.origin.y, z: ent.origin.z },
        facePos: liveTgt.origin,
        hasFacePos: true,
        animLocked: true,
        desiredSpeed: lungeSpeed,
        preferRun: true,
        ...leashOf(leashNav),
        maxTurnRateDeg: arch.turnRateDeg * 1.3,
      });
    } else {
      setCmd({
        mode: "hold",
        facePos: faceAlong(aimYaw),
        hasFacePos: true,
        animLocked: true,
        desiredSpeed: 0,
        ...leashOf(leashNav),
        maxTurnRateDeg: arch.turnRateDeg * 1.3,
      });
    }
  };

  if (ai.state === AI_STATES.MELEE_WINDUP && ai.meleeState) {
    const ms = ai.meleeState;
    const candTgt = (ms.targetId > 0 ? reze.players.byId(ms.targetId) : null) || target;
    const liveTgt = candTgt && isEligible(candTgt) ? candTgt : null;
    if (liveTgt && now < ms.hitAt - 0.08) {
      ms.aimYaw = (Math.atan2(liveTgt.origin.y - ent.origin.y, liveTgt.origin.x - ent.origin.x) * 180) / Math.PI;
    }
    sendWindupMotorCmd(liveTgt, ms.aimYaw, null);

    if (now >= ms.hitAt && !ms.hitDone) {
      ms.hitDone = true;
      executeMeleeCleave(boss, ent, arch, ms, now, c);
    }
    if (now >= ms.endAt) {
      ai.meleeState = null;
      ai.state = AI_STATES.MELEE_RECOVERY;
    }
    return;
  }

  if (ai.state === AI_STATES.MELEE_RECOVERY) {
    if (now < ai.recoveryUntil) {
      setCmd({
        mode: "hold",
        facePos: target ? target.origin : undefined,
        hasFacePos: Boolean(target),
        animLocked: false,
        desiredSpeed: 0,
        ...leashOf(null),
        maxTurnRateDeg: arch.turnRateDeg,
      });
      return;
    }
    ai.state = AI_STATES.ENGAGE;
  }

  // ---- ENGAGE / PATROL ----
  ai.state = target ? AI_STATES.ENGAGE : AI_STATES.PATROL;
  const nav = objectives.computePatrolSteering(boss, ent.origin, target, now);

  const dist2dTarget = target ? dist2d(ent.origin, target.origin) : Infinity;
  const zDiffTarget = target ? Math.abs(target.origin.z - ent.origin.z) : Infinity;

  // Melee trigger: close enough, aligned in z, off cooldown
  if (target && now >= ai.meleeReadyAt && dist2dTarget <= arch.meleeReach * 1.02 && zDiffTarget <= 96) {
    const aimYaw = (Math.atan2(target.origin.y - ent.origin.y, target.origin.x - ent.origin.x) * 180) / Math.PI;
    const hitAt = now + arch.meleeWindupSec;
    const endAt = hitAt + 0.1;
    ai.recoveryUntil = endAt + arch.meleeRecoverySec;
    ai.meleeReadyAt = now + arch.meleeCooldownSec;
    ai.meleeState = { startedAt: now, hitAt, endAt, aimYaw, targetId: target.id, hitDone: false };
    ai.state = AI_STATES.MELEE_WINDUP;
    if (typeof ent.setAnim === "function") ent.setAnim(preset.seq.attack, 1.2, true);
    reze.sound.emitAt(ent.origin, ctxSound(c, boss, "attack"), 0.7, 0.9, 0, 100);
    reze.fx.dlight(ent.origin, 18, preset.color, 6, 20);
    sendWindupMotorCmd(target, aimYaw, nav);
    return;
  }

  const cmd = {
    mode: "idle",
    desiredSpeed: 0,
    animLocked: false,
    ...leashOf(nav),
    maxTurnRateDeg: arch.turnRateDeg,
  };

  // Patrol modes (non-arena): march the waypoint path when the goal is not the target
  if (nav && nav.moving && boss.patrolMode !== "arena") {
    const goalIsTarget =
      !!target && Math.hypot(numOr(nav.goalX, 0) - target.origin.x, numOr(nav.goalY, 0) - target.origin.y) < 2;
    if (!goalIsTarget) {
      cmd.mode = "move";
      cmd.goal = { x: nav.goalX, y: nav.goalY, z: ent.origin.z };
      cmd.desiredSpeed = boss.moveSpeed * 0.78;
      cmd.preferRun = false;
      setCmd(cmd);
      return;
    }
  }

  if (target) {
    const targetSpeed = target.velocity ? reze.vec.length(target.velocity) : 0;
    const pursuitSpeed = computePursuitSpeed(boss, ai, arch, dist2dTarget, targetSpeed);

    if (arch.role === "caster") {
      if (dist2dTarget < arch.backoffDist) {
        // Too close — back away while facing the target
        const away = Math.atan2(ent.origin.y - target.origin.y, ent.origin.x - target.origin.x);
        cmd.mode = "move";
        cmd.goal = {
          x: ent.origin.x + Math.cos(away) * arch.backoffDist,
          y: ent.origin.y + Math.sin(away) * arch.backoffDist,
          z: ent.origin.z,
        };
        cmd.desiredSpeed = boss.moveSpeed * 0.8;
        cmd.preferRun = false;
        cmd.hasFacePos = true;
        cmd.facePos = target.origin;
      } else if (dist2dTarget > arch.preferredRange + 50) {
        // Too far — approach
        const pred = predictInterceptPos(ent.origin, target, pursuitSpeed, boss);
        cmd.mode = "move";
        cmd.goal = { x: pred.x, y: pred.y, z: ent.origin.z };
        cmd.desiredSpeed = pursuitSpeed;
        cmd.preferRun = true;
        cmd.hasFacePos = true;
        cmd.facePos = target.origin;
      } else {
        // In range — strafe/orbit perpendicular at preferred range, facing target
        const toT = Math.atan2(target.origin.y - ent.origin.y, target.origin.x - ent.origin.x);
        const perp = toT + (Math.PI / 2) * (arch.orbitDir >= 0 ? 1 : -1);
        cmd.mode = "move";
        cmd.goal = {
          x: ent.origin.x + Math.cos(perp) * arch.preferredRange * 0.5,
          y: ent.origin.y + Math.sin(perp) * arch.preferredRange * 0.5,
          z: ent.origin.z,
        };
        cmd.desiredSpeed = boss.moveSpeed * 0.7;
        cmd.preferRun = false;
        cmd.hasFacePos = true;
        cmd.facePos = target.origin;
      }
    } else if (arch.role === "stalker") {
      if (now >= ai.nextFlankFlipAt || (motorState && motorState.wallBlocked)) {
        ai.flankSign = ai.flankSign >= 0 ? -1 : 1;
        ai.nextFlankFlipAt = now + 4.0;
      }
      const pred = predictInterceptPos(ent.origin, target, pursuitSpeed, boss);
      let goalX = pred.x;
      let goalY = pred.y;
      if (dist2dTarget > 150) {
        // Aim at an offset point rotated by flankSign * flankAngleDeg around the predicted intercept
        const relX = ent.origin.x - pred.x;
        const relY = ent.origin.y - pred.y;
        const rot = ai.flankSign * ((arch.flankAngleDeg || 24) * Math.PI) / 180;
        const cosR = Math.cos(rot);
        const sinR = Math.sin(rot);
        goalX = pred.x + relX * cosR - relY * sinR;
        goalY = pred.y + relX * sinR + relY * cosR;
      }
      cmd.mode = "move";
      cmd.goal = { x: goalX, y: goalY, z: ent.origin.z };
      cmd.desiredSpeed = pursuitSpeed;
      cmd.preferRun = dist2dTarget > 140;
      cmd.hasFacePos = true;
      cmd.facePos = target.origin;
    } else {
      // bruiser / siege: stop cleanly at standoff distance instead of walking
      // on top of the player; otherwise chase predicted intercept
      if (dist2dTarget <= arch.standoffDist) {
        cmd.mode = "idle";
        cmd.desiredSpeed = 0;
        cmd.hasFacePos = true;
        cmd.facePos = target.origin;
      } else {
        const pred = predictInterceptPos(ent.origin, target, pursuitSpeed, boss);
        cmd.mode = "move";
        cmd.goal = { x: pred.x, y: pred.y, z: ent.origin.z };
        cmd.desiredSpeed = pursuitSpeed;
        cmd.preferRun = dist2dTarget > 150;
        cmd.hasFacePos = true;
        cmd.facePos = target.origin;
      }
    }
  } else {
    cmd.mode = "idle";
    cmd.desiredSpeed = 0;
  }

  setCmd(cmd);
}

// ============================================================================
// Read-Only Snapshot (tests / status logs)
// ============================================================================

/** Returns a JSON-friendly AI snapshot for `entId`, or null when unknown. */
export function getBossAiSnapshot(entId) {
  const ai = aiStates.get(entId);
  if (!ai) return null;
  const motorState = reze.bossMotor?.getState?.(entId) || null;
  const boss = aiBossRefs.get(entId);
  return {
    state: ai.state,
    phase: ai.phase,
    targetId: ai.targetId,
    targetThreat: ai.targetId > 0 ? ai.threatByPlayer.get(ai.targetId) || 0 : 0,
    motorSpeed: motorState ? numOr(motorState.speed2D ?? motorState.speed, 0) : 0,
    stuckTime: motorState ? numOr(motorState.stuckTime ?? motorState.stuckSec, 0) : 0,
    wallBlocked: Boolean(motorState && motorState.wallBlocked),
    lastAbility: ai.lastAbilityKey,
    enraged: boss ? Boolean(boss.enraged) : false,
  };
}

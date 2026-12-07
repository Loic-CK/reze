/** Per-boss AI state ownership and lifecycle hooks. */

import * as reze from "reze";
import * as cfg from "../../core/config.js";
import { AI_STATES, getArch } from "./contracts.js";
import { computeBossBodyRadius, extractArenaWalls, numOr } from "./geometry.js";

const aiStates = new Map(); // entId -> aiState
const aiBossRefs = new Map(); // entId -> boss (for read-only snapshots)

export function getInternalBossAiState(entId) {
  return aiStates.get(entId) || null;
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
    recentTargetUntil: new Map(), // playerId -> timestamp when recent-target cooldown ends
    targetSwitchPending: false,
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

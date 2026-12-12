/** Ten-hertz target, state, ability, melee, and steering tick decisions. */

import * as reze from "reze";
import * as core from "../../core/engine.js";
import * as zoneEditor from "../../modules/zone_editor.js";
import * as objectives from "../boss_objectives.js";
import { AI_STATES, getArch } from "./contracts.js";
import { computePursuitSpeed, ctxSound, dist2d, numOr, predictInterceptPos } from "./geometry.js";
import { cleanupBossAiState, getInternalBossAiState } from "./state.js";
import { executeMeleeCleave } from "./melee.js";

const TARGET_FOCUS_MIN_SEC = 3.5;
const TARGET_FOCUS_SPAN_SEC = 2.0;
const TARGET_RECENT_COOLDOWN_SEC = 10.0;
const TARGET_RECENT_WEIGHT = 0.35;
const TARGET_THREAT_CAP = 260;

/**
 * Advances one boss's AI by one tick. `ctx` = { abilities, sounds,
 * sprShockwave, fallbackSound } — `abilities.tickBossAbilities(boss, target,
 * now)` is consulted first so an in-flight telegraphed ability owns the boss
 * (`ABILITY_CAST`) and this layer does not fight it for the motor.
 */
export function tickBossAi(boss, now, ctx) {
  if (!boss) return;
  const ai = getInternalBossAiState(boss.entId);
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

  // ---- Target selection (humans + human bots, capped threat, weighted rolling) ----
  const isEligible = (p) =>
    Boolean(
      p &&
      p.connected &&
      p.alive &&
      !p.hltv &&
      core.isHuman(p.id) &&
      (boss.testMode || !zoneEditor.isEditing(p.id))
    );

  if (!ai.recentTargetUntil) ai.recentTargetUntil = new Map();
  for (const [pid, until] of ai.recentTargetUntil) {
    if (until <= now) ai.recentTargetUntil.delete(pid);
  }

  const arenaGateRadius = Math.max((Number(boss.arenaRadius) || 420) + 180, 600);
  const candidates = [];
  for (const p of reze.players.alive()) {
    if (!isEligible(p)) continue;
    const dist = reze.vec.distance(p.origin, ent.origin);
    const dist2 = dist2d(p.origin, ent.origin);
    let hasLOS = false;
    if (dist2 <= 1600) {
      const tr = reze.entities.traceLine(
        { x: ent.origin.x, y: ent.origin.y, z: ent.origin.z + 36 },
        { x: p.origin.x, y: p.origin.y, z: p.origin.z + 24 },
        boss.entId,
        true
      );
      hasLOS = Boolean(tr && tr.fraction >= 0.85);
    }
    const inArena = dist2 <= arenaGateRadius;
    const threat = ai.threatByPlayer.get(p.id) || 0;
    const threatWeight = Math.min(TARGET_THREAT_CAP, Math.sqrt(Math.max(0, threat)) * 9);
    const proxWeight = (600 / (dist + 60)) * 220;
    const baseScore =
      (threatWeight + proxWeight) * (hasLOS ? 1.45 : 0.65) * (inArena ? 1.25 : 0.5);
    candidates.push({ player: p, dist, hasLOS, inArena, baseScore });
  }

  const pickWeightedTarget = (pool, excludeId) => {
    const other = excludeId > 0 ? pool.filter((c) => c.player.id !== excludeId) : pool;
    const basePool = other.length > 0 ? other : pool;
    const activePool = basePool.filter((c) => c.inArena || c.hasLOS);
    const drawPool = activePool.length > 0 ? activePool : basePool;

    let totalWeight = 0;
    const weights = drawPool.map((c) => {
      const recentMult = (ai.recentTargetUntil.get(c.player.id) || 0) > now ? TARGET_RECENT_WEIGHT : 1.0;
      const w = Math.max(10, c.baseScore) * recentMult;
      totalWeight += w;
      return w;
    });

    let roll = Math.random() * totalWeight;
    for (let i = 0; i < drawPool.length; i++) {
      roll -= weights[i];
      if (roll <= 0) return drawPool[i];
    }
    return drawPool[drawPool.length - 1];
  };

  const commitTarget = (nextPlayer, prevId) => {
    if (prevId > 0 && prevId !== nextPlayer.id) {
      ai.recentTargetUntil.set(prevId, now + TARGET_RECENT_COOLDOWN_SEC);
    }
    ai.targetId = nextPlayer.id;
    ai.targetLockedUntil = now + TARGET_FOCUS_MIN_SEC + Math.random() * TARGET_FOCUS_SPAN_SEC;
    ai.targetSwitchPending = false;
  };

  let target = null;
  const cur = ai.targetId > 0 ? reze.players.byId(ai.targetId) : null;
  const curValid = Boolean(cur && isEligible(cur));

  if (candidates.length === 0) {
    ai.targetId = 0;
  } else if (!curValid) {
    const picked = pickWeightedTarget(candidates, ai.targetId);
    target = picked.player;
    commitTarget(target, ai.targetId);
  } else if (candidates.length === 1) {
    target = cur;
    if (now >= ai.targetLockedUntil) ai.targetLockedUntil = now + TARGET_FOCUS_MIN_SEC;
  } else {
    const canRoll = ai.state !== AI_STATES.MELEE_WINDUP && ai.state !== AI_STATES.ABILITY_CAST;
    if (canRoll && (now >= ai.targetLockedUntil || ai.targetSwitchPending)) {
      const picked = pickWeightedTarget(candidates, cur.id);
      target = picked.player;
      commitTarget(target, cur.id);
    } else {
      target = cur;
    }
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
    ai.targetSwitchPending = true;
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
      // Debounce wall-blocked flank flips (~0.8 s cooldown) so the sign
      // cannot jitter every tick while the boss is pressed against geometry.
      const wallBlocked = Boolean(motorState && motorState.wallBlocked);
      if (now >= ai.nextFlankFlipAt || (wallBlocked && now >= numOr(ai.nextWallFlipAt, 0))) {
        ai.flankSign = ai.flankSign >= 0 ? -1 : 1;
        ai.nextFlankFlipAt = now + 4.0;
        ai.nextWallFlipAt = now + 0.8;
      }
      const pred = predictInterceptPos(ent.origin, target, pursuitSpeed, boss);
      let goalX = pred.x;
      let goalY = pred.y;
      if (dist2dTarget > 150) {
        // Rotate the approach vector (pred - ent) by flankSign *
        // flankAngleDeg around the boss so the goal stays ahead on the path
        // to the intercept. Rotating (ent - pred) around pred instead keeps
        // the goal at full intercept distance off-axis and stalls the chase.
        const appX = pred.x - ent.origin.x;
        const appY = pred.y - ent.origin.y;
        const rot = ai.flankSign * ((arch.flankAngleDeg || 24) * Math.PI) / 180;
        const cosR = Math.cos(rot);
        const sinR = Math.sin(rot);
        goalX = ent.origin.x + appX * cosR - appY * sinR;
        goalY = ent.origin.y + appX * sinR + appY * cosR;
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

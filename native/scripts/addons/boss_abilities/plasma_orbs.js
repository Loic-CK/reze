import * as reze from "reze";

export const ORB_TICK_DT = 0.1;
const ORB_LIFETIME_SEC = 4.0;
const ORB_HIT_RADIUS = 44;
const ORB_HOMING_RANGE = 680;
const ORB_HOMING_TURN_DEG_S = 115;

export function startPlasmaOrbs(boss, target, now, rt) {
  const st = rt.getOrCreateState(boss);
  const pos = rt.bossEntPos(boss);
  const count = boss.enraged ? 4 : 3;
  const spread = count >= 4 ? [-27, -9, 9, 27] : [-20, 0, 20];

  const aim = rt.computeLeadAim(pos, target, boss, 0.35, 120);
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

  boss.movementLocked = true;
  st.activeCast = { key: "plasma_orbs", phase: "spinup", startedAt: now, poseEnd: now + 0.3 };
  rt.setBossAnim(boss, boss.preset.seq.cast ?? boss.preset.seq.attack, 1.2);
  rt.holdMotor(boss, target?.origin);
  rt.broadcastAbilityDhud("BOSS ORBS — SIDESTEP!", color, 0.22, 0.8);
  reze.sound.emitAt(pos, rt.snd.cast || rt.SND_FALLBACK, 1.0, 1.0, 0, 105);
}

export function tickOrbs(boss, st, now, rt) {
  if (!st.orbs.length) return;
  const dt = ORB_TICK_DT;
  const remaining = [];

  for (const orb of st.orbs) {
    if (now >= orb.expiresAt) {
      reze.fx.sparks(orb.pos);
      reze.fx.dlight(orb.pos, 14, orb.color, 3, 18);
      continue;
    }

    const tgt = rt.nearestEligible(boss, orb.pos, ORB_HOMING_RANGE);
    if (tgt) {
      const desired = Math.atan2(tgt.origin.y - orb.pos.y, tgt.origin.x - orb.pos.x);
      const cur = Math.atan2(orb.dirY, orb.dirX);
      const diffDeg = ((desired - cur) * 180) / Math.PI;
      const wrapped = ((diffDeg + 540) % 360) - 180;
      const maxTurn = ORB_HOMING_TURN_DEG_S * dt;
      const nextYaw = cur + (rt.clamp(wrapped, -maxTurn, maxTurn) * Math.PI) / 180;
      orb.dirX = Math.cos(nextYaw);
      orb.dirY = Math.sin(nextYaw);
    }

    const targetZ = tgt ? tgt.origin.z + 24 : orb.pos.z;
    const zStep = rt.clamp(targetZ - orb.pos.z, -orb.speed * dt, orb.speed * dt);
    const nextPos = {
      x: orb.pos.x + orb.dirX * orb.speed * dt,
      y: orb.pos.y + orb.dirY * orb.speed * dt,
      z: orb.pos.z + zStep * 0.6,
    };

    const tr = reze.entities.traceLine(orb.pos, nextPos, boss.entId, true);
    if (tr && !tr.allSolid && tr.fraction < 1.0) {
      reze.fx.sparks(tr.endPos);
      reze.fx.dlight(tr.endPos, 16, orb.color, 4, 20);
      reze.sound.emitAt(tr.endPos, rt.snd.orb || rt.SND_FALLBACK, 0.7, 1.0, 0, 100);
      continue;
    }

    let hit = false;
    for (const p of reze.players.alive()) {
      if (!rt.isEligibleTarget(boss, p)) continue;
      if (reze.vec.distance(orb.pos, p.origin) <= ORB_HIT_RADIUS || reze.vec.distance(nextPos, p.origin) <= ORB_HIT_RADIUS) {
        const dx = p.origin.x - orb.pos.x;
        const dy = p.origin.y - orb.pos.y;
        const len = Math.hypot(dx, dy) || 1;
        rt.applyAbilityDamage(
          boss,
          p,
          boss.enraged ? 26 : 22,
          { x: (dx / len) * 300, y: (dy / len) * 300, z: 200 },
          orb.color
        );
        reze.fx.sparks(nextPos);
        reze.fx.dlight(nextPos, 18, orb.color, 5, 20);
        reze.sound.emitAt(nextPos, rt.snd.hit || rt.SND_FALLBACK, 0.8, 1.1, 0, 110);
        hit = true;
        break;
      }
    }
    if (hit) continue;

    reze.fx.beamPoints(orb.pos, nextPos, rt.sprLaserbeam, 2, 10, orb.color, 230, 4, 20);
    reze.fx.tempSprite(nextPos, rt.sprGlow, 5, 235);
    reze.fx.dlight(nextPos, 18, orb.color, 3, 20);

    orb.pos = nextPos;
    remaining.push(orb);
  }

  st.orbs = remaining;
}

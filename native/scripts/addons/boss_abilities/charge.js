import * as reze from "reze";
import { computeBossBodyRadius, extractArenaWalls, raycastArenaWalls2D } from "../boss_ai.js";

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

export function startCharge(boss, target, now, rt) {
  const st = rt.getOrCreateState(boss);
  const pos = rt.bossEntPos(boss);

  const aim = rt.computeLeadAim(pos, target, boss, 0.40, 130);
  const laneLen = computeChargeLane(boss, pos, aim.dirX, aim.dirY);
  const dashSpeed = boss.enraged ? Math.max(540, boss.moveSpeed * 2.9) : Math.max(460, boss.moveSpeed * 2.6);
  const dashDur = rt.clamp(laneLen / dashSpeed + 0.15, 0.60, 1.15);
  const telegraphEnd = now + 0.65;

  boss.movementLocked = true;
  rt.setBossAnim(boss, boss.preset.seq.attack ?? boss.preset.seq.run, 1.2);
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
  rt.broadcastAbilityDhud("BOSS CHARGE — SIDESTEP!", { r: 255, g: 40, b: 40 }, 0.22, 1.0);
  reze.sound.emitAt(pos, rt.snd.cast || rt.SND_FALLBACK, 1.0, 1.0, 0, 95);
}

export function tickCharge(boss, st, cast, now, dt, rt) {
  const z = boss.floorZ + 8;

  if (now < cast.telegraphEnd) {
    const pos = rt.bossEntPos(boss);
    if (now < (cast.trackUntil ?? 0) && cast.targetId > 0) {
      const liveTgt = reze.players.byId(cast.targetId);
      if (rt.isEligibleTarget(boss, liveTgt)) {
        const aim = rt.computeLeadAim(pos, liveTgt, boss, 0.30, 110);
        cast.dirX = aim.dirX;
        cast.dirY = aim.dirY;
        cast.laneLen = computeChargeLane(boss, pos, aim.dirX, aim.dirY);
        cast.dashYaw = (Math.atan2(aim.dirY, aim.dirX) * 180) / Math.PI;
        cast.dashEnd = cast.telegraphEnd + rt.clamp(cast.laneLen / cast.dashSpeed + 0.15, 0.60, 1.15);
      }
    }
    rt.holdMotor(boss, { x: pos.x + cast.dirX * 100, y: pos.y + cast.dirY * 100, z: pos.z });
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
      reze.fx.beamPoints(a, b, rt.sprLaserbeam, 4, 6, railColor, 240, 0, 0);
    }
    return;
  }

  if (now >= cast.dashEnd) {
    boss.movementLocked = false;
    st.activeCast = null;
    rt.releaseMotor(boss);
    rt.setBossAnim(boss, boss.preset.seq.idle, 1.0);
    return;
  }

  const ent = reze.entities.byId(boss.entId);
  if (!ent || !ent.valid) {
    boss.movementLocked = false;
    st.activeCast = null;
    rt.releaseMotor(boss);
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

  const ms = reze.bossMotor?.getState(boss.entId);
  if (ms && ms.wallHit) {
    boss.movementLocked = false;
    st.activeCast = null;
    rt.releaseMotor(boss);
    rt.setBossAnim(boss, boss.preset.seq.flinch ?? boss.preset.seq.idle, 1.0);
    reze.fx.sparks(ent.origin);
    reze.fx.dlight(ent.origin, 30, { r: 255, g: 60, b: 40 }, 10, 24);
    reze.sound.emitAt(ent.origin, rt.snd.impact || rt.SND_FALLBACK, 1.0, 1.0, 0, 95);
    return;
  }

  reze.fx.dlight(ent.origin, 18, { r: 255, g: 60, b: 40 }, 3, 18);
  reze.fx.sparks({ x: ent.origin.x, y: ent.origin.y, z: z + 8 });

  const dmg = boss.enraged ? 44 : 36;
  const trampleRadius = Math.max(76, computeBossBodyRadius(boss) + 38);
  const perpX = -cast.dirY;
  const perpY = cast.dirX;
  for (const p of reze.players.alive()) {
    if (!rt.isEligibleTarget(boss, p)) continue;
    if (cast.trampledIds.has(p.id)) continue;
    const dx = p.origin.x - ent.origin.x;
    const dy = p.origin.y - ent.origin.y;
    if (Math.hypot(dx, dy) > trampleRadius) continue;
    if (Math.abs(p.origin.z - ent.origin.z) > 84) continue;
    cast.trampledIds.add(p.id);
    const side = dx * perpX + dy * perpY >= 0 ? 1 : -1;
    rt.applyAbilityDamage(
      boss,
      p,
      dmg,
      { x: perpX * side * 460, y: perpY * side * 460, z: 280 },
      { r: 255, g: 40, b: 40 }
    );
  }
}

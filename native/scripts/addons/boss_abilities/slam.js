import * as reze from "reze";

export function startSlam(boss, target, now, rt) {
  const st = rt.getOrCreateState(boss);
  const pos = rt.bossEntPos(boss);
  const radius = boss.enraged ? 370 : 310;
  boss.movementLocked = true;
  rt.setBossAnim(boss, boss.preset.seq.stomp ?? boss.preset.seq.attack, 1.2);
  st.activeCast = {
    key: "slam",
    phase: "telegraph",
    startedAt: now,
    telegraphEnd: now + 0.70,
    radius,
  };
  reze.sound.emitAt(pos, rt.snd.slam || rt.SND_FALLBACK, 1.0, 1.0, 0, 90);
}

export function tickSlam(boss, st, cast, now, rt) {
  const pos = rt.bossEntPos(boss);
  const z = boss.floorZ + 8;

  if (now < cast.telegraphEnd) {
    rt.holdMotor(boss);
    const pulse = 0.75 + 0.25 * Math.sin(now * 20);
    rt.drawTelegraphRing(pos, z, cast.radius * pulse, { r: 255, g: 90, b: 30 });
    reze.fx.dlight({ x: pos.x, y: pos.y, z: z + 8 }, 26, { r: 255, g: 80, b: 30 }, 3, 20);
    rt.broadcastAbilityDhud("BOSS SLAM — JUMP!", { r: 255, g: 70, b: 40 }, 0.22, 0.15);
    return;
  }

  boss.movementLocked = false;
  st.activeCast = null;
  rt.releaseMotor(boss);

  if (rt.sprShockwave > 0) {
    reze.fx.beamCylinder({ x: pos.x, y: pos.y, z }, cast.radius, rt.sprShockwave, {
      lifeTenths: 12,
      width: 18,
      noise: 6,
      color: { r: 255, g: 90, b: 30 },
      brightness: 250,
      speed: 14,
    });
    reze.fx.beamCylinder({ x: pos.x, y: pos.y, z }, cast.radius * 0.55, rt.sprShockwave, {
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
  reze.sound.emitAt(pos, rt.snd.slam || rt.SND_FALLBACK, 1.0, 1.0, 0, 80);

  const dmg = boss.enraged ? 38 : 32;
  for (const p of reze.players.alive()) {
    if (!rt.isEligibleTarget(boss, p)) continue;
    const dx = p.origin.x - pos.x;
    const dy = p.origin.y - pos.y;
    const d2d = Math.hypot(dx, dy);
    if (d2d > cast.radius) continue;
    if (p.origin.z - boss.floorZ >= 68) continue;
    const len = d2d || 1;
    rt.applyAbilityDamage(
      boss,
      p,
      dmg,
      { x: (dx / len) * 340, y: (dy / len) * 340, z: 320 },
      { r: 255, g: 90, b: 30 }
    );
  }
}

import * as reze from "reze";

export function startVortex(boss, target, now, rt) {
  const st = rt.getOrCreateState(boss);
  const pos = rt.bossEntPos(boss);
  const mode = st.nextVortexMode;
  st.nextVortexMode = mode === "pull" ? "push" : "pull";
  const radius = boss.enraged ? 460 : 400;
  const color = mode === "pull" ? { r: 175, g: 70, b: 255 } : { r: 60, g: 220, b: 255 };
  boss.movementLocked = true;
  rt.setBossAnim(boss, boss.preset.seq.cast ?? boss.preset.seq.attack, 1.0);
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
  rt.broadcastAbilityDhud(
    mode === "pull" ? "GRAVITY PULL — HOLD BACK!" : "SHOCK PUSH — BRACE!",
    color,
    0.22,
    1.0
  );
  reze.sound.emitAt(pos, rt.snd.cast || rt.SND_FALLBACK, 1.0, 1.0, 0, 100);
}

export function tickVortex(boss, st, cast, now, rt) {
  const pos = rt.bossEntPos(boss);
  const z = boss.floorZ + 8;

  if (now < cast.telegraphEnd) {
    rt.holdMotor(boss);
    rt.drawTelegraphRing(pos, z, cast.radius, cast.color);
    reze.fx.dlight({ x: pos.x, y: pos.y, z: z + 8 }, 28, cast.color, 3, 20);
    return;
  }

  if (now >= cast.activeEnd) {
    if (cast.mode === "pull") {
      const dmg = boss.enraged ? 32 : 26;
      for (const p of reze.players.alive()) {
        if (!rt.isEligibleTarget(boss, p)) continue;
        if (Math.abs(p.origin.z - pos.z) > 160) continue;
        const dx = p.origin.x - pos.x;
        const dy = p.origin.y - pos.y;
        const d2d = Math.hypot(dx, dy);
        if (d2d > 155) continue;
        const len = d2d || 1;
        rt.applyAbilityDamage(
          boss,
          p,
          dmg,
          { x: (dx / len) * 380, y: (dy / len) * 380, z: 240 },
          cast.color
        );
      }
      if (rt.sprShockwave > 0) {
        reze.fx.beamCylinder({ x: pos.x, y: pos.y, z }, 155, rt.sprShockwave, {
          lifeTenths: 10,
          width: 14,
          noise: 4,
          color: cast.color,
          brightness: 245,
          speed: 12,
        });
      }
      reze.fx.sparks({ x: pos.x, y: pos.y, z: z + 8 });
      reze.sound.emitAt(pos, rt.snd.impact || rt.SND_FALLBACK, 0.9, 1.0, 0, 90);
    }
    boss.movementLocked = false;
    st.activeCast = null;
    rt.releaseMotor(boss);
    return;
  }

  rt.holdMotor(boss);
  const progress = (now - cast.telegraphEnd) / 1.2;
  if (cast.mode === "pull") {
    rt.drawTelegraphRing(pos, z, cast.radius * (1 - rt.clamp(progress, 0, 1) * 0.5), cast.color);
    const power = boss.enraged ? 280 : 230;
    for (const p of reze.players.alive()) {
      if (!rt.isEligibleTarget(boss, p)) continue;
      if (Math.abs(p.origin.z - pos.z) > 160) continue;
      const dx = pos.x - p.origin.x;
      const dy = pos.y - p.origin.y;
      const d2d = Math.hypot(dx, dy);
      if (d2d < 84 || d2d > cast.radius) continue;
      const len = d2d || 1;
      p.applyKnockback({ x: (dx / len) * power, y: (dy / len) * power, z: 20 }, boss.entId, 600, 200);
    }
  } else if (!cast.pushFired) {
    cast.pushFired = true;
    if (rt.sprShockwave > 0) {
      reze.fx.beamCylinder({ x: pos.x, y: pos.y, z }, cast.radius * 0.6, rt.sprShockwave, {
        lifeTenths: 12,
        width: 16,
        noise: 6,
        color: cast.color,
        brightness: 250,
        speed: 14,
      });
    }
    reze.fx.dlight({ x: pos.x, y: pos.y, z: z + 8 }, 34, cast.color, 12, 22);
    reze.sound.emitAt(pos, rt.snd.zap || rt.SND_FALLBACK, 1.0, 1.0, 0, 95);
    const dmg = boss.enraged ? 20 : 16;
    const power = boss.enraged ? 500 : 420;
    for (const p of reze.players.alive()) {
      if (!rt.isEligibleTarget(boss, p)) continue;
      if (Math.abs(p.origin.z - pos.z) > 160) continue;
      const dx = p.origin.x - pos.x;
      const dy = p.origin.y - pos.y;
      const d2d = Math.hypot(dx, dy);
      if (d2d > cast.radius) continue;
      const len = d2d || 1;
      rt.applyAbilityDamage(
        boss,
        p,
        dmg,
        { x: (dx / len) * power, y: (dy / len) * power, z: 240 },
        cast.color
      );
    }
  }
}

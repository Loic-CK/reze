import * as reze from "reze";
import * as cfg from "../../core/config.js";

function spawnBossLaserWave(boss, target, rt) {
  if (!reze.lasers || typeof reze.lasers.spawn !== "function") return 0;
  const st = rt.getOrCreateState(boss);
  const pos = rt.bossEntPos(boss);

  const aim = rt.computeLeadAim(pos, target, boss, 0.45, 140);
  const dirX = aim.dirX;
  const dirY = aim.dirY;

  const isHigh = Boolean(st.laserHighNext);
  st.laserHighNext = !st.laserHighNext;
  const z = isHigh ? boss.floorZ + 52 : boss.floorZ + 20;
  const halfWidth = Math.min(340, Math.max(170, boss.arenaRadius * 0.65));
  const startA = { x: pos.x - dirY * halfWidth, y: pos.y + dirX * halfWidth, z };
  const startB = { x: pos.x + dirY * halfWidth, y: pos.y - dirX * halfWidth, z };
  const speed = boss.enraged ? 480 : 400;
  const durationSec = rt.clamp((boss.arenaRadius * 2.1) / speed, 1.8, 3.0);
  const color = isHigh ? { r: 255, g: 130, b: 40 } : { r: 255, g: 45, b: 65 };

  const laserId = reze.lasers.spawn({
    startA,
    startB,
    velocity: { x: dirX * speed, y: dirY * speed, z: 0 },
    spriteIndex: rt.sprLaserbeam,
    width: isHigh ? 24 : 26,
    noise: 2,
    color,
    brightness: 250,
    endcapModel: rt.SPR_GLOW,
    endcapScale: boss.enraged ? 0.55 : 0.45,
    coreSpriteIndex: rt.sprLaserbeam,
    coreWidth: isHigh ? 6 : 7,
    crackleSpriteIndex: rt.sprLgtning,
    crackleWidth: 6,
    crackleNoise: 20,
    shockwaveSpriteIndex: rt.sprShockwave,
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
    rt.bossLaserMeta.set(laserId, {
      bossEntId: boss.entId,
      dmg: boss.enraged ? 42 : 34,
      knockback: 380,
      testMode: Boolean(boss.testMode),
      color,
    });
  }

  rt.broadcastAbilityDhud(isHigh ? "BOSS LASER — CROUCH!" : "BOSS LASER — JUMP!", color, 0.22, 1.2);
  reze.sound.emitAt(pos, rt.snd.laser || rt.SND_FALLBACK, 0.9, 1.0, 0, 110);
  return laserId;
}

export function startLaserSweep(boss, target, now, rt) {
  const st = rt.getOrCreateState(boss);
  spawnBossLaserWave(boss, target, rt);
  boss.movementLocked = true;
  st.activeCast = { key: "laser_sweep", phase: "cast", startedAt: now, poseEnd: now + 0.45 };
  rt.setBossAnim(boss, boss.preset.seq.attack ?? boss.preset.seq.idle, 1.0);
  rt.holdMotor(boss, target?.origin);

  if (boss.enraged) {
    const targetId = target ? target.id : 0;
    const tid = reze.setTimeout(() => {
      st.timers.delete(tid);
      if (!boss || boss.state !== "active") return;
      const ent = reze.entities.byId(boss.entId);
      if (!ent || !ent.valid) return;
      let liveTgt = targetId > 0 ? reze.players.byId(targetId) : null;
      if (!rt.isEligibleTarget(boss, liveTgt)) {
        liveTgt = rt.nearestEligible(boss, ent.origin, Math.max(800, boss.arenaRadius * 2.2));
      }
      spawnBossLaserWave(boss, liveTgt, rt);
      rt.broadcastAbilityDhud("ENRAGED LASER COMBO!", { r: 255, g: 60, b: 40 }, 0.22, 1.2);
      reze.sound.emitAt(rt.bossEntPos(boss), rt.snd.laser || rt.SND_FALLBACK, 0.9, 1.0, 0, 120);
    }, 650);
    st.timers.add(tid);
  }
}

import { numOrUndef } from "./common.js";

export function createCollisionModule(ctx) {
  const { reze, cfg, core, state } = ctx;

  function onLaserHit(ev) {
    if (ev && typeof ev.tag === "string" && ev.tag.startsWith("boss_")) return;
    if (ev && ev.tag === "editor_preview") {
      const p = ev.player;
      const hitPos = ev.hitPos || (p ? p.origin : null) || { x: 0, y: 0, z: 0 };
      reze.fx.sparks(hitPos);
      reze.sound.emitAt(hitPos, state.sndSpark, 0.6, 0.8, 0, 90);
      if (p && p.connected && !p.bot && !p.hltv) {
        p.screenFade({ duration: 0.2, hold: 0.05, flags: 0, r: 255, g: 220, b: 40, alpha: 60 });
        p.chat(`^4[ReZE Editor]^1 Preview beam hit (${ev.ducking ? "crouching" : "standing"})!`);
      }
      return;
    }
    if (!state.gauntletActive || !ev) return;
    const p = ev.player;
    if (!p || !p.connected || !p.alive) return;

    const hitZombies = Boolean(cfg.get("lasers.hit_zombies", false));
    if (!hitZombies && !core.isHuman(p.id)) return;

    let st = state.playerStats.get(p.id);
    if (!st) {
      st = { dodged: 0, hits: 0 };
      state.playerStats.set(p.id, st);
    }
    st.hits++;
    const waveIdx = state.laserWave.has(ev.laserId)
      ? state.laserWave.get(ev.laserId)
      : state.lastWaveIdx;
    if (waveIdx >= 0) {
      if (!state.waveHitBy.has(waveIdx)) state.waveHitBy.set(waveIdx, new Set());
      state.waveHitBy.get(waveIdx).add(p.id);
    }

    const dmg =
      state.intensity === "cataclysm"
        ? numOrUndef(cfg.get("lasers.damage_cataclysm", 75), 75)
        : numOrUndef(cfg.get("lasers.damage_normal", 45), 45);

    if (p.health <= dmg) {
      p.kill(false);
      reze.hud.deathMessage(0, p.id, false, "laser");
    } else {
      p.health = Math.max(1, p.health - dmg);
    }

    let vel = ev.velocity;
    let vlen = vel ? reze.vec.length(vel) : 0;
    if (!vlen || !Number.isFinite(vlen) || vlen < 1e-6) {
      vel = { x: 0, y: 0, z: 1 };
    } else {
      vel = reze.vec.normalize(vel);
    }
    const kbPower = numOrUndef(cfg.get("lasers.knockback", 260), 260);
    p.applyKnockback({ x: vel.x * kbPower, y: vel.y * kbPower, z: 120 }, 0, 900, 420);

    if (!p.bot && !p.hltv) {
      p.screenFade({ duration: 0.25, hold: 0.05, flags: 0, r: 220, g: 20, b: 20, alpha: 110 });
    }
    if (typeof p.screenShake === "function") {
      p.screenShake({ amplitude: 6, duration: 0.35, frequency: 45 });
    }

    const hitPos = ev.hitPos || p.origin;
    reze.fx.sparks(hitPos);
    reze.sound.emitAt(hitPos, state.sndSpark, 0.8, 0.8, 0, 100);
  }

  return { onLaserHit };
}

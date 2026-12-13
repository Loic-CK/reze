import * as reze from "reze";
import * as core from "../../core/engine.js";
import * as classes from "../../modules/classes.js";
import * as grenades from "../grenades.js";
import {
  FIRE_BURN_PER_TICK,
  FIRE_BURST,
  FIRE_SLOW,
  FIRE_TICK_EVERY,
  FL_FROZEN,
  RENDER_FX_GLOWSHELL,
  RENDER_FX_NONE,
  RENDER_NORMAL,
  SND_BLIP,
  SND_FLAME,
} from "./definitions.js";
import { effectState } from "./state.js";
import { aliveZombies, applySafeDamage, cylinderFx, dlightFx, soundAt } from "./shared.js";

function freezeZombie(z, spec, duration, now, casterId) {
  z.flags = z.flags | FL_FROZEN;
  const velocity = z.velocity || { x: 0, y: 0, z: 0 };
  z.velocity = { x: velocity.x * 0.1, y: velocity.y * 0.1, z: velocity.z };
  classes.addModifier(z.id, classes.Stat.SPEED, "materia_frost", classes.ModOp.OVERRIDE, 1.0, duration, 100);
  try {
    z.setRendering(RENDER_FX_GLOWSHELL, spec.color, RENDER_NORMAL, 160);
  } catch (_err) {
    // rendering unsupported — flag + slow still apply
  }
  if (!z.bot && !z.hltv && typeof z.screenFade === "function") {
    z.screenFade({
      duration: 0.3,
      hold: Math.max(0.1, duration - 0.3),
      flags: 0,
      r: spec.color.r,
      g: spec.color.g,
      b: spec.color.b,
      alpha: 90,
    });
  }
  effectState.activeFreezes.set(z.id, { until: now + duration, casterId });
}

function unfreezeZombie(z) {
  if (z && z.connected) {
    const zid = Number(z.id) || 0;
    // Keep FL_FROZEN while the core first-zombie freeze or a grenade frost
    // still owns it; only strip the flag when no other freeze source is active.
    if (!core.isFirstZombieFrozen(zid) && !grenades.isFrozen(zid)) {
      z.flags = z.flags & ~FL_FROZEN;
    }
    try {
      z.setRendering(RENDER_FX_NONE, { r: 255, g: 255, b: 255 }, RENDER_NORMAL, 0);
    } catch (_err) {
      // ignore
    }
  }
  if (z) classes.clearModifiers(z.id, "materia_frost");
  effectState.activeFreezes.delete(z ? z.id : 0);
}

export function castFrost(casterId, spec, origin, radius, duration) {
  const now = reze.server.gameTime;
  let frozen = 0;
  for (const z of aliveZombies()) {
    if (reze.vec.distance(z.origin, origin) > radius) continue;
    freezeZombie(z, spec, duration, now, casterId);
    frozen++;
  }
  cylinderFx(origin, Math.min(radius, 220), spec.color, 8, 10);
  dlightFx(origin, 40, spec.color, 20);
  soundAt(origin, SND_BLIP, 70);
  return {
    ok: true,
    summary: `Frost nova froze ${frozen} zombie(s) for ${duration.toFixed(1)}s (speed locked, 0.1x velocity)`,
    affectedCount: frozen,
  };
}

export function castFire(casterId, spec, origin, radius, duration) {
  const now = reze.server.gameTime;
  let hit = 0;
  for (const z of aliveZombies()) {
    if (reze.vec.distance(z.origin, origin) > radius) continue;
    applySafeDamage(z, FIRE_BURST);
    if (z.alive) {
      classes.addModifier(z.id, classes.Stat.SPEED, "materia_fire", classes.ModOp.MUL, FIRE_SLOW, duration, 50);
      effectState.activeBurns.set(z.id, {
        until: now + duration,
        nextTick: now + FIRE_TICK_EVERY,
        attackerId: casterId,
      });
    }
    hit++;
  }
  cylinderFx(origin, Math.min(radius, 200), spec.color, 8, 12);
  dlightFx(origin, 42, spec.color, 24);
  soundAt(origin, SND_FLAME, 100);
  return {
    ok: true,
    summary: `Fire burst: ${FIRE_BURST} HP instant + ${FIRE_BURN_PER_TICK} HP/0.5s burn (${duration.toFixed(1)}s, ${Math.round(FIRE_SLOW * 100)}% speed) on ${hit} zombie(s)`,
    affectedCount: hit,
  };
}

export function tickBurns(now) {
  for (const [zid, burn] of effectState.activeBurns) {
    if (now >= burn.until) {
      const z = reze.players.byId(zid);
      if (z) classes.clearModifiers(zid, "materia_fire");
      effectState.activeBurns.delete(zid);
      continue;
    }
    if (now >= burn.nextTick) {
      burn.nextTick = now + FIRE_TICK_EVERY;
      const z = reze.players.byId(zid);
      if (!z || !z.connected || !z.alive) {
        effectState.activeBurns.delete(zid);
        continue;
      }
      applySafeDamage(z, FIRE_BURN_PER_TICK);
    }
  }
}

export function tickFreezes(now) {
  for (const [zid, freeze] of effectState.activeFreezes) {
    const z = reze.players.byId(zid);
    if (now >= freeze.until || !z || !z.connected || !z.alive) {
      if (z && z.connected) unfreezeZombie(z);
      else effectState.activeFreezes.delete(zid);
    }
  }
}

export function clearPlayerHazardState(playerId) {
  const id = Number(playerId);
  if (!(id >= 1)) return;
  const freeze = effectState.activeFreezes.get(id);
  if (freeze) {
    const z = reze.players.byId(id);
    if (z && z.connected) unfreezeZombie(z);
    else effectState.activeFreezes.delete(id);
  }
  if (effectState.activeBurns.has(id)) {
    effectState.activeBurns.delete(id);
    classes.clearModifiers(id, "materia_fire");
  }
  classes.clearModifiers(id, "materia_frost");
  classes.clearModifiers(id, "materia_heal");
  classes.clearModifiers(id, "materia_gravity");
}

export function clearAllBurns() {
  for (const zid of effectState.activeBurns.keys()) {
    classes.clearModifiers(zid, "materia_fire");
  }
  effectState.activeBurns.clear();
}

export function clearAllFreezes() {
  for (const zid of effectState.activeFreezes.keys()) {
    const z = reze.players.byId(zid);
    if (z && z.connected) unfreezeZombie(z);
  }
  effectState.activeFreezes.clear();
}

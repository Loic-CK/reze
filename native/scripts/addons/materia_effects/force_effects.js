import * as reze from "reze";
import * as classes from "../../modules/classes.js";
import * as combat from "../../modules/combat.js";
import {
  GRAVITY_AHEAD,
  GRAVITY_PULL,
  GRAVITY_SLOW,
  SND_BEAM,
  SND_BLIP,
  WIND_FORCE,
  WIND_Z,
} from "./definitions.js";
import { effectState } from "./state.js";
import { aimForward2D, aliveZombies, cylinderFx, dlightFx, eyePos, soundAt } from "./shared.js";

function pullVortex(vortex, now) {
  for (const z of aliveZombies()) {
    if (reze.vec.distance(z.origin, vortex.origin) > vortex.radius) continue;
    const dir = {
      x: vortex.origin.x - z.origin.x,
      y: vortex.origin.y - z.origin.y,
      z: (vortex.origin.z - z.origin.z) * 0.4 + 0.15,
    };
    combat.applyKnockback(z.id, vortex.casterId, GRAVITY_PULL, dir, 30);
    classes.addModifier(z.id, classes.Stat.SPEED, "materia_gravity", classes.ModOp.MUL, GRAVITY_SLOW, Math.max(0.1, vortex.until - now), 50);
    vortex.affectedIds.add(z.id);
  }
}

export function castWind(casterId, spec, origin, radius) {
  const p = casterId >= 1 ? reze.players.byId(casterId) : null;
  const fwd = aimForward2D(p);
  let pushed = 0;
  for (const z of aliveZombies()) {
    const d = reze.vec.distance(z.origin, origin);
    if (d > radius) continue;
    const dot = (z.origin.x - origin.x) * fwd.x + (z.origin.y - origin.y) * fwd.y;
    if (dot > -8 || d <= radius * 0.45) {
      combat.applyKnockback(z.id, casterId, WIND_FORCE, { x: fwd.x, y: fwd.y, z: 0.25 }, WIND_Z);
      if (d <= radius * 0.45) {
        const away = { x: z.origin.x - origin.x, y: z.origin.y - origin.y, z: 0.2 };
        z.applyKnockback({ x: away.x * 2, y: away.y * 2, z: WIND_Z * 0.5 }, casterId, 900, 420);
      }
      pushed++;
    }
  }
  const mid = {
    x: origin.x + fwd.x * radius * 0.5,
    y: origin.y + fwd.y * radius * 0.5,
    z: origin.z + 24,
  };
  cylinderFx(mid, radius * 0.55, spec.color, 6, 12);
  dlightFx(origin, 36, spec.color, 16);
  soundAt(origin, SND_BEAM, 95);
  return { ok: true, summary: `Wind blast pushed ${pushed} zombie(s) (${WIND_FORCE} vel + ${WIND_Z} Z)`, affectedCount: pushed };
}

export function castGravity(casterId, spec, origin, radius, duration) {
  const now = reze.server.gameTime;
  const p = casterId >= 1 ? reze.players.byId(casterId) : null;
  const eye = p ? eyePos(p) : origin;
  const fwd = aimForward2D(p);
  const target = { x: eye.x + fwd.x * GRAVITY_AHEAD, y: eye.y + fwd.y * GRAVITY_AHEAD, z: eye.z };
  const tr = reze.entities.traceLine(eye, target, casterId >= 1 ? casterId : 0, false);
  const hit = tr && tr.fraction < 1.0 ? tr.endPos : target;
  const vortex = { x: hit.x, y: hit.y, z: hit.z + 24 };
  const inRange = aliveZombies().filter((z) => reze.vec.distance(z.origin, vortex) <= radius).length;
  const activeVortex = {
    origin: vortex,
    radius,
    until: now + duration,
    casterId,
    nextPull: now,
    affectedIds: new Set(),
  };
  effectState.activeVortices.push(activeVortex);
  pullVortex(activeVortex, now);
  cylinderFx(vortex, 36, spec.color, 6, 8);
  dlightFx(vortex, 30, spec.color, 16);
  soundAt(vortex, SND_BLIP, 80);
  return {
    ok: true,
    summary: `Gravity vortex placed ${GRAVITY_AHEAD}u ahead, pulling for ${duration.toFixed(1)}s (${inRange} zombies in range)`,
    affectedCount: inRange,
  };
}

export function tickVortices(now) {
  for (let i = effectState.activeVortices.length - 1; i >= 0; i--) {
    const vortex = effectState.activeVortices[i];
    if (now >= vortex.until) {
      for (const id of vortex.affectedIds) {
        // Another still-active vortex may keep pulling this zombie — only clear
        // the gravity slow once no other vortex affects it anymore.
        let stillPulled = false;
        for (let j = 0; j < effectState.activeVortices.length; j++) {
          if (j === i) continue;
          if (effectState.activeVortices[j].affectedIds.has(id)) {
            stillPulled = true;
            break;
          }
        }
        if (!stillPulled) classes.clearModifiers(id, "materia_gravity");
      }
      effectState.activeVortices.splice(i, 1);
      continue;
    }
    pullVortex(vortex, now);
    if (effectState.tickCounter % 2 === 0) {
      cylinderFx(vortex.origin, 30, { r: 185, g: 80, b: 255 }, 2, 5);
    }
  }
}

export function clearAllVortices() {
  for (const vortex of effectState.activeVortices) {
    for (const id of vortex.affectedIds) {
      classes.clearModifiers(id, "materia_gravity");
    }
  }
  effectState.activeVortices.length = 0;
}

/**
 * ReZE Native — Materia Combat Effects Engine (`addons/materia_effects.js`)
 *
 * Facade for the Materia combat-effect modules. The public import path and
 * named exports intentionally remain stable for `addons/materia.js`.
 */

import * as reze from "reze";
import {
  MATERIA_PRESETS,
  MATERIA_TYPES,
  SND_BEAM,
  SND_BELL,
  SND_BLIP,
  SND_FLAME,
  SND_PICKUP,
  SPR_GLOW,
  SPR_LASERBEAM,
  SPR_SHOCKWAVE,
  getCustomMateriaHandler,
  getCustomMateriaHandlers,
  getMateriaPreset,
  getMateriaTypes,
  registerCustomMateria,
} from "./materia_effects/definitions.js";
import { castAmmo, castHeal, tickAuras } from "./materia_effects/human_effects.js";
import { castGravity, castWind, clearAllVortices, tickVortices } from "./materia_effects/force_effects.js";
import {
  castFire,
  castFrost,
  clearAllBurns,
  clearAllFreezes,
  clearPlayerHazardState,
  tickBurns,
  tickFreezes,
} from "./materia_effects/hazard_effects.js";
import { effectState } from "./materia_effects/state.js";
import { clamp, numOrUndef, toVec3 } from "./materia_effects/shared.js";
import { castWall, clearAllWalls, tickWalls } from "./materia_effects/walls.js";

export {
  MATERIA_TYPES,
  MATERIA_PRESETS,
  getMateriaTypes,
  getMateriaPreset,
  registerCustomMateria as registerMateriaType,
};

export function precacheEffectAssets() {
  effectState.spriteIds.laser = reze.server.precacheModel(SPR_LASERBEAM);
  effectState.spriteIds.shockwave = reze.server.precacheModel(SPR_SHOCKWAVE);
  effectState.spriteIds.glow = reze.server.precacheModel(SPR_GLOW);
  reze.server.precacheSound(SND_BELL);
  reze.server.precacheSound(SND_PICKUP);
  reze.server.precacheSound(SND_FLAME);
  reze.server.precacheSound(SND_BLIP);
  reze.server.precacheSound(SND_BEAM);
}

/**
 * Casts one materia effect. `itemSpec` carries at least the materia `type`
 * (or `materiaType`); `radius` / `duration` fall back to the preset values.
 * `originOverride` (when given) replaces the caster-centered origin.
 * Returns `{ ok, summary, affectedCount }`.
 */
export function castMateriaEffect(casterId, itemSpec, originOverride = null) {
  const rawType = String((itemSpec && (itemSpec.type || itemSpec.materiaType)) || "").toLowerCase();
  if (!MATERIA_TYPES.includes(rawType)) {
    return { ok: false, summary: `Unknown materia type '${rawType}'`, affectedCount: 0 };
  }
  const spec = MATERIA_PRESETS[rawType];
  const p = casterId >= 1 ? reze.players.byId(casterId) : null;
  const radius = clamp(numOrUndef(itemSpec && itemSpec.radius, spec.radius) ?? spec.radius, 32, 2048);
  const duration = Math.max(0, numOrUndef(itemSpec && itemSpec.duration, spec.duration) ?? spec.duration);
  const override = toVec3(originOverride);
  const origin = override || (p ? { x: p.origin.x, y: p.origin.y, z: p.origin.z + 32 } : { x: 0, y: 0, z: 0 });

  switch (rawType) {
    case "heal":
      return castHeal(casterId, spec, origin, radius, duration);
    case "wind":
      return castWind(casterId, spec, origin, radius);
    case "gravity":
      return castGravity(casterId, spec, origin, radius, duration);
    case "wall":
      return castWall(casterId, spec, origin, duration);
    case "frost":
      return castFrost(casterId, spec, origin, radius, duration);
    case "fire":
      return castFire(casterId, spec, origin, radius, duration);
    case "ammo":
      return castAmmo(casterId, spec, origin, radius, duration);
    default: {
      const custom = getCustomMateriaHandler(rawType);
      if (custom) {
        const res = custom.onCast({
          casterId,
          spec,
          itemSpec,
          origin,
          radius,
          duration,
          reze,
          effectState,
        });
        return res && typeof res === "object"
          ? res
          : { ok: true, summary: `${spec.name} cast`, affectedCount: 0 };
      }
      return { ok: false, summary: `Unhandled materia type '${rawType}'`, affectedCount: 0 };
    }
  }
}

export function tickMateriaEffects10Hz(now) {
  if (!Number.isFinite(now)) now = reze.server.gameTime;
  effectState.tickCounter++;

  tickWalls(now);
  tickAuras(now);
  tickVortices(now);
  tickBurns(now);
  tickFreezes(now);

  for (const custom of getCustomMateriaHandlers().values()) {
    if (!custom.onTick) continue;
    try {
      custom.onTick(now, { reze, effectState });
    } catch (err) {
      reze.server.error(`[ReZE Materia] Custom '${custom.key}' tick error: ${err}`);
    }
  }
}

/** Clears Frost / Fire / Heal state on one player (death, infect, disconnect). */
export function clearPlayerEffectState(playerId) {
  clearPlayerHazardState(playerId);
  for (const custom of getCustomMateriaHandlers().values()) {
    if (!custom.onClearPlayer) continue;
    try {
      custom.onClearPlayer(playerId, { reze, effectState });
    } catch (err) {
      reze.server.error(`[ReZE Materia] Custom '${custom.key}' clearPlayer error: ${err}`);
    }
  }
}

/** Removes every active effect: walls, vortices, auras, burns, freezes. */
export function clearAllMateriaEffects() {
  clearAllWalls();
  clearAllVortices();
  effectState.activeAuras.length = 0;
  clearAllBurns();
  clearAllFreezes();
  for (const custom of getCustomMateriaHandlers().values()) {
    if (!custom.onClearAll) continue;
    try {
      custom.onClearAll({ reze, effectState });
    } catch (err) {
      reze.server.error(`[ReZE Materia] Custom '${custom.key}' clearAll error: ${err}`);
    }
  }
}

export function getActiveWallCount() {
  return effectState.activeWalls.length;
}

export function getActiveEffectCounts() {
  return {
    walls: effectState.activeWalls.length,
    vortices: effectState.activeVortices.length,
    auras: effectState.activeAuras.length,
    burns: effectState.activeBurns.size,
    freezes: effectState.activeFreezes.size,
  };
}

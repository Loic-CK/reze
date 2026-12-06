/** Ability scoring and recency selection. */

import * as reze from "reze";
import * as cfg from "../../core/config.js";
import * as core from "../../core/engine.js";
import * as zoneEditor from "../../modules/zone_editor.js";
import { getArch } from "./contracts.js";
import { computeBossBodyRadius, dist2d, extractArenaWalls, raycastArenaWalls2D } from "./geometry.js";
import { getInternalBossAiState } from "./state.js";

/**
 * Scores each key in `kit` against the current fight (eligible player counts,
 * target distance / movement, LOS traces) and returns the best ability key.
 * Applies a recency penalty for repeating `ai.lastAbilityKey` plus mild jitter;
 * returns `null` when every ability scores <= 0. Updates the AI's
 * lastAbility bookkeeping on selection.
 */
export function selectBestAbility(boss, entPos, target, kit, now = reze.server.gameTime, customAbilities = null) {
  if (!Array.isArray(kit) || kit.length === 0) return null;
  const ai = boss ? getInternalBossAiState(boss.entId) : null;
  const arch = boss ? getArch(boss) : null;
  const origin = entPos || (boss && boss.origin) || { x: 0, y: 0, z: 0 };
  const dist = target && target.origin ? dist2d(origin, target.origin) : Infinity;
  const targetSpeed = target && target.velocity ? reze.vec.length(target.velocity) : 0;

  // Eligible players for AoE scoring (hit_zombies config + editor sessions)
  const hitZombies = Boolean(cfg.get("bosses.hit_zombies", false));
  const elig = [];
  let nearest = Infinity;
  for (const p of reze.players.alive()) {
    if (!p || !p.connected || !p.alive) continue;
    if (!hitZombies && !core.isHuman(p.id)) continue;
    if (boss && !boss.testMode && zoneEditor.isEditing(p.id)) continue;
    const d = reze.vec.distance(origin, p.origin);
    if (d < nearest) nearest = d;
    elig.push(d);
  }
  const countWithin = (r) => {
    let n = 0;
    for (const d of elig) if (d <= r) n++;
    return n;
  };

  // Clear line of sight boss chest -> target chest
  let losClear = false;
  if (target && target.origin) {
    const tr = reze.entities.traceLine(
      { x: origin.x, y: origin.y, z: origin.z + 36 },
      { x: target.origin.x, y: target.origin.y, z: target.origin.z + 36 },
      boss ? boss.entId : 0,
      true
    );
    losClear = Boolean(tr && tr.fraction >= 0.85);
  }

  const arenaR = Math.max(380, Number(boss && boss.arenaRadius) || 380);
  const slamMaxDist = boss && boss.enraged ? 350 : 290;
  const vortexMaxDist = boss && boss.enraged ? 450 : 410;

  let bestKey = null;
  let bestScore = 0;
  for (const key of kit) {
    let score = 0;
    switch (key) {
      case "slam": {
        // Only cast when at least 1 eligible player is inside shockwave range.
        const near = countWithin(slamMaxDist);
        if (near > 0) {
          score = 75 + 40 * near + (dist <= 170 ? 20 : 0);
        }
        break;
      }
      case "vortex": {
        // Best when multiple players are nearby, caster is threatened, or target is kiting.
        const within = countWithin(vortexMaxDist);
        const kiting = dist >= 130 && dist <= 440;
        if (within >= 2 || (arch && arch.role === "caster" && within >= 1) || kiting) {
          score = 75 + 15 * within + (kiting ? 25 : 0);
        }
        break;
      }
      case "charge": {
        // Gap closer along a clear lane — never charge straight through BSP or arena walls.
        if (dist >= 130 && dist <= Math.max(650, arenaR * 1.5) && target && target.origin) {
          const tr = reze.entities.traceLine(
            { x: origin.x, y: origin.y, z: origin.z + 36 },
            { x: target.origin.x, y: target.origin.y, z: target.origin.z + 36 },
            boss ? boss.entId : 0,
            true
          );
          const dx = target.origin.x - origin.x;
          const dy = target.origin.y - origin.y;
          const bodyR = computeBossBodyRadius(boss);
          const arenaDist = raycastArenaWalls2D(origin, dx, dy, dist, extractArenaWalls(boss), bodyR);
          const bspDist = tr ? tr.fraction * dist : dist;
          const minClear = Math.min(dist * 0.85, Math.max(120, dist - 72));
          if (arenaDist < 110 || bspDist < 110 || arenaDist < minClear || bspDist < minClear) score = 0;
          else score = 90 + (dist > 220 ? 15 : 0) + (targetSpeed > 120 ? 15 : 0);
        }
        break;
      }
      case "laser_sweep": {
        // Strong across mid-to-full-arena range with clear LOS.
        if (dist >= 110 && dist <= Math.max(760, arenaR * 1.85)) {
          score = (losClear ? 90 : 25) + (dist > 220 ? 15 : 0);
        }
        break;
      }
      case "plasma_orbs": {
        // Strong across mid-to-full-arena range, especially against moving targets.
        if (dist >= 110 && dist <= Math.max(820, arenaR * 1.95)) {
          score = 85 + (targetSpeed > 40 ? 20 : 0);
          if (!losClear) score *= 0.45;
        }
        break;
      }
      default: {
        const custom = customAbilities && typeof customAbilities.get === "function" ? customAbilities.get(key) : null;
        if (custom) {
          if (typeof custom.score === "function") {
            try {
              score = Number(custom.score({ boss, origin, target, dist, targetSpeed, losClear, elig, countWithin, arenaR })) || 0;
            } catch {
              score = 0;
            }
          } else {
            score = elig.length > 0 ? 70 : 0;
          }
        } else {
          score = 0;
        }
      }
    }

    if (score <= 0) continue; // disqualified abilities never receive jitter

    if (ai && key === ai.lastAbilityKey) score *= 0.35; // recency penalty
    score += Math.random() * 0.15; // mild jitter so fights feel dynamic

    if (score > bestScore) {
      bestScore = score;
      bestKey = key;
    }
  }

  const chosen = bestScore > 0 ? bestKey : null;
  if (ai && chosen) {
    ai.lastAbilityKey = chosen;
    ai.lastAbilityAt = now;
  }
  return chosen;
}

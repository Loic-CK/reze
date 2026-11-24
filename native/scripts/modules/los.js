/**
 * ReZE Native v2 — Software Line-of-Sight (`modules/los.js`)
 *
 * Pure-JS LOS over the world hull using `reze.entities.isHullVacant` sampling:
 * the segment between two points is sampled every `los.sample_step` units;
 * a sample is blocked when the hull at that point collides with the world
 * (`isHullVacant` returns false). By default the smaller ducked hull is tested
 * (`los.test_duck_hull`), optionally also the standing hull
 * (`los.test_stand_hull`). No VIS lump needed — works on any map.
 *
 * Semantics:
 *   - `hasLOS` returns true when the line is CLEAR (no blocked sample).
 *   - Segments longer than `los.max_dist` (or any segment while disabled via
 *     `los.enabled=false`) are treated as clear without sampling.
 *   - `losInfo` is the diagnostic variant: it reports the first blocked
 *     sample position and how many samples were actually tested.
 *
 * Config (`los.*` in core.json, defaults):
 *   enabled=true, sample_step=24.0, test_duck_hull=true, test_stand_hull=false,
 *   max_dist=4096.0
 *
 * PINNED EXPORT CONTRACT (other modules import these exact signatures):
 *   isEnabled(): boolean
 *   eyeOf(p): Vec3                                  // p.origin + p.viewOfs
 *   hasLOS(from: Vec3, to: Vec3, opts?: { step?: number, duck?: boolean, stand?: boolean, maxDist?: number }): boolean
 *   losInfo(from: Vec3, to: Vec3, opts?): { blocked: boolean, dist: number, samples: number, blockedAt: Vec3 | null }
 */
import * as reze from "reze";
import * as cfg from "../core/config.js";

/**
 * Whether the software LOS module is active.
 * @returns {boolean} cfg "los.enabled", default true.
 */
export function isEnabled() {
  return Boolean(cfg.get("los.enabled", true));
}

/**
 * Eye position of a player: origin + viewOfs.
 * @param {Player | number} p - Player object or playerId.
 * @returns {Vec3 | null} eye position, or null if a playerId cannot be resolved.
 */
export function eyeOf(p) {
  const pl = typeof p === "number" ? reze.players.byId(p) : p;
  if (!pl) return null;
  return {
    x: pl.origin.x + pl.viewOfs.x,
    y: pl.origin.y + pl.viewOfs.y,
    z: pl.origin.z + pl.viewOfs.z
  };
}

/**
 * Walk the segment from `from` to `to`, sampling the world hull.
 * @param {Vec3} from - segment start.
 * @param {Vec3} to - segment end.
 * @param {{ step?: number, duck?: boolean, stand?: boolean, maxDist?: number }} [opts] -
 *   per-call overrides for sample step, hull selection and max distance.
 * @returns {{ blocked: boolean, dist: number, samples: number, blockedAt: Vec3 | null }}
 *   blocked=true when a sample collides with the world; samples is the walk's
 *   sample count (interior points only, or 0 when the check short-circuits: disabled or
 *   dist > maxDist); blockedAt is the first blocked sample or null.
 */
function walk(from, to, opts) {
  const dist = reze.vec.distance(from, to);
  const maxDist = opts?.maxDist ?? cfg.get("los.max_dist", 4096.0);
  if (!isEnabled() || dist > maxDist) {
    return { blocked: false, dist, samples: 0, blockedAt: null };
  }
  const step = Math.max(4, opts?.step ?? cfg.get("los.sample_step", 24.0));
  const duck = opts?.duck ?? cfg.get("los.test_duck_hull", true);
  const stand = opts?.stand ?? cfg.get("los.test_stand_hull", false);
  const n = Math.max(1, Math.ceil(dist / step));
  // Sample interior points only: the endpoints sit inside the observer/target
  // bodies, so a hull test there always collides (zero-length segments are
  // therefore clear by definition). `samples` reports the planned interior
  // sample count whether or not the walk short-circuited on a block.
  const planned = n > 1 ? n - 1 : 0;
  for (let i = 1; i < n; i++) {
    const t = i / n;
    const s = {
      x: from.x + (to.x - from.x) * t,
      y: from.y + (to.y - from.y) * t,
      z: from.z + (to.z - from.z) * t
    };
    if (duck && !reze.entities.isHullVacant(s, true)) {
      return { blocked: true, dist, samples: planned, blockedAt: s };
    }
    if (stand && !reze.entities.isHullVacant(s, false)) {
      return { blocked: true, dist, samples: planned, blockedAt: s };
    }
  }
  return { blocked: false, dist, samples: planned, blockedAt: null };
}

/**
 * Sampled software LOS between two points.
 * @param {Vec3} from - segment start (typically an eye point, see eyeOf).
 * @param {Vec3} to - segment end.
 * @param {{ step?: number, duck?: boolean, stand?: boolean, maxDist?: number }} [opts] -
 *   per-call overrides; defaults come from `los.*` in core.json.
 * @returns {boolean} true = clear line of sight (also true when disabled or
 *   beyond max_dist).
 */
export function hasLOS(from, to, opts) {
  return !walk(from, to, opts).blocked;
}

/**
 * Diagnostic variant of hasLOS.
 * @param {Vec3} from - segment start.
 * @param {Vec3} to - segment end.
 * @param {{ step?: number, duck?: boolean, stand?: boolean, maxDist?: number }} [opts] -
 *   per-call overrides; defaults come from `los.*` in core.json.
 * @returns {{ blocked: boolean, dist: number, samples: number, blockedAt: Vec3 | null }}
 *   blocked = line is obstructed, dist = segment length, samples = points
 *   tested (n+1 on a full walk, 0 when short-circuited), blockedAt = first
 *   blocked sample or null.
 */
export function losInfo(from, to, opts) {
  return walk(from, to, opts);
}

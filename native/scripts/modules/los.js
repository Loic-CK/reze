/**
 * ReZE Native — Software Line-of-Sight (`modules/los.js`)
 *
 * Opt-in software LOS utility: no gameplay module imports this on its own —
 * it is currently exercised by `tests/standalone_selftest.js` (section 8c).
 *
 * Pure-JS LOS over the world hull using `reze.entities.isHullVacant` sampling:
 * the segment between two points is sampled every `los.sample_step` units;
 * a sample is blocked when the hull at that point collides with the world
 * (`isHullVacant` returns false). By default the smaller ducked hull is tested
 * (`los.test_duck_hull`), optionally also the standing hull
 * (`los.test_stand_hull`). No VIS lump needed — works on any map.
 *
 * Self-hull handling (close-range fix): a player hull is 16x16 (diag ~23u)
 * plus 18u/36u vertical clearance, and HLSDK `TraceHull` can ignore only ONE
 * entity (`ignoreEnt`), so interior samples within `selfClearance` of EITHER
 * endpoint (`from` = observer, `to` = target) would intersect the observer
 * or target player hull and falsely report `blocked`. Two safeguards:
 *   - `opts.ignoreEnt` (entity index, 0 = ignore nothing) is forwarded as the
 *     3rd arg of `reze.entities.isHullVacant(s, ducked, ignoreEnt)` and of the
 *     close-range `reze.entities.traceLine(from, to, ignoreEnt)`.
 *   - Interior samples closer than `opts.selfClearance` (default 36.0, clamped
 *     >= 0) to `from` or `to` are skipped entirely; segments with
 *     `dist <= selfClearance * 2` (where every interior sample would be
 *     skipped) use a single `traceLine` instead and report `samples: 1`.
 *
 * Semantics:
 *   - `hasLOS` returns true when the line is CLEAR (no blocked sample).
 *   - Segments longer than `los.max_dist`, any segment while disabled via
 *     `los.enabled=false`, and zero-length segments are treated as clear
 *     without sampling (`samples: 0`).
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
 *   hasLOS(from: Vec3, to: Vec3, opts?: { step?: number, duck?: boolean, stand?: boolean, maxDist?: number, ignoreEnt?: number, selfClearance?: number }): boolean
 *   losInfo(from: Vec3, to: Vec3, opts?): { blocked: boolean, dist: number, samples: number, blockedAt: Vec3 | null }
 */
import * as reze from "reze";
import { getEyePos } from "../core/utils.js";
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
  return getEyePos(pl);
}

/**
 * Walk the segment from `from` to `to`, sampling the world hull.
 * @param {Vec3} from - segment start (typically an eye point, see eyeOf).
 * @param {Vec3} to - segment end.
 * @param {{ step?: number, duck?: boolean, stand?: boolean, maxDist?: number,
 *           ignoreEnt?: number, selfClearance?: number }} [opts] - per-call
 *   overrides for sample step, hull selection, max distance, the entity to
 *   ignore in hull/trace tests (0 = none), and the endpoint clearance.
 * @returns {{ blocked: boolean, dist: number, samples: number, blockedAt: Vec3 | null }}
 *   blocked=true when a sample collides with the world; samples is the planned
 *   interior sample count (0 when the check short-circuits: dist <= 0,
 *   disabled or dist > maxDist; 1 for the close-range traceLine path);
 *   blockedAt is the first blocked sample or null.
 */
function walk(from, to, opts) {
  const dist = reze.vec.distance(from, to);
  const maxDist = opts?.maxDist ?? cfg.get("los.max_dist", 4096.0);
  const ignoreEnt = Number(opts?.ignoreEnt) || 0;
  // Sanitize non-finite overrides so NaN/Infinity cannot poison the loop.
  const selfClearanceOpt = Number(opts?.selfClearance);
  const selfClearance = Math.max(
    0,
    Number.isFinite(selfClearanceOpt) ? selfClearanceOpt : 36.0
  );
  if (dist <= 0 || !isEnabled() || dist > maxDist) {
    return { blocked: false, dist, samples: 0, blockedAt: null };
  }
  const stepOpt = Number(opts?.step);
  const cfgStep = Number(cfg.get("los.sample_step", 24.0));
  const step = Math.max(
    4,
    Number.isFinite(stepOpt) ? stepOpt : Number.isFinite(cfgStep) ? cfgStep : 24.0
  );
  const duck = opts?.duck ?? cfg.get("los.test_duck_hull", true);
  const stand = opts?.stand ?? cfg.get("los.test_stand_hull", false);
  // Close range (dist <= selfClearance * 2): every interior hull sample would
  // sit within selfClearance of `from` or `to` and collide with the
  // observer/target player hull (TraceHull ignores only ONE entity, so
  // isHullVacant cannot exclude both endpoints). Use a single traceLine with
  // ignoreEnt instead; a hit on the ignored entity is not a block, and a
  // start-inside-own-hull (startSolid, possible when ignoreEnt=0) is clear.
  if (dist <= selfClearance * 2 && typeof reze.entities.traceLine === "function") {
    // ignoreMonsters=true: monster hulls must not block player LOS here.
    const tr = reze.entities.traceLine(from, to, ignoreEnt, true);
    const hitIgnored = ignoreEnt > 0 && !!tr && tr.hitEnt === ignoreEnt;
    if (tr && tr.fraction < 1.0 && !tr.startSolid && !hitIgnored) {
      return { blocked: true, dist, samples: 1, blockedAt: tr.endPos };
    }
    return { blocked: false, dist, samples: 1, blockedAt: null };
  }
  const n = Math.max(1, Math.ceil(dist / step));
  const planned = n > 1 ? n - 1 : 0;
  // Sample interior points only, skipping any point within selfClearance of
  // either endpoint: the endpoints sit inside the observer/target bodies and
  // a hull test there always collides. `ignoreEnt` is forwarded so a single
  // endpoint entity can also be excluded by the engine.
  let tested = 0;
  for (let i = 1; i < n; i++) {
    const along = dist * (i / n);
    if (along < selfClearance || dist - along < selfClearance) continue;
    const t = i / n;
    const s = {
      x: from.x + (to.x - from.x) * t,
      y: from.y + (to.y - from.y) * t,
      z: from.z + (to.z - from.z) * t
    };
    tested++;
    if (duck && !reze.entities.isHullVacant(s, true, ignoreEnt)) {
      return { blocked: true, dist, samples: planned, blockedAt: s };
    }
    if (stand && !reze.entities.isHullVacant(s, false, ignoreEnt)) {
      return { blocked: true, dist, samples: planned, blockedAt: s };
    }
  }
  // Blocked traces report the PLANNED interior sample count (P2 #12): the
  // first tested sample may already be inside the blocking wall (e.g. a
  // downward trace through the floor), and `tested` would then read 1 even
  // though the sampler engaged. On clear traces, report the points actually
  // tested; if the clearance window swallowed them all (only possible when
  // traceLine is unavailable), fall back to the planned interior count.
  return { blocked: false, dist, samples: tested > 0 ? tested : planned, blockedAt: null };
}

/**
 * Sampled software LOS between two points.
 * @param {Vec3} from - segment start (typically an eye point, see eyeOf).
 * @param {Vec3} to - segment end.
 * @param {{ step?: number, duck?: boolean, stand?: boolean, maxDist?: number,
 *           ignoreEnt?: number, selfClearance?: number }} [opts] - per-call
 *   overrides; defaults come from `los.*` in core.json. `ignoreEnt` excludes
 *   one entity from the hull/trace tests (0 = none); `selfClearance`
 *   (default 36.0) skips interior samples that close to either endpoint so
 *   they never collide with the observer/target player hull.
 * @returns {boolean} true = clear line of sight (also true when disabled,
 *   beyond max_dist, or zero-length).
 */
export function hasLOS(from, to, opts) {
  return !walk(from, to, opts).blocked;
}

/**
 * Diagnostic variant of hasLOS.
 * @param {Vec3} from - segment start.
 * @param {Vec3} to - segment end.
 * @param {{ step?: number, duck?: boolean, stand?: boolean, maxDist?: number,
 *           ignoreEnt?: number, selfClearance?: number }} [opts] - per-call
 *   overrides; defaults come from `los.*` in core.json (see hasLOS for
 *   `ignoreEnt` / `selfClearance`).
 * @returns {{ blocked: boolean, dist: number, samples: number, blockedAt: Vec3 | null }}
 *   blocked = line is obstructed, dist = segment length, samples = planned
 *   interior sample count (1 on the close-range traceLine path, 0 when
 *   short-circuited: dist <= 0, disabled or dist > maxDist), blockedAt =
 *   first blocked sample or null.
 */
export function losInfo(from, to, opts) {
  return walk(from, to, opts);
}

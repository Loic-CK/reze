/**
 * ReZE Native v2 — Software Line-of-Sight (`modules/los.js`) — CONTRACT SCAFFOLD
 *
 * Pure-JS LOS over the world hull using `reze.entities.isHullVacant` sampling:
 * the segment between two eye points is sampled every `los.sample_step` units;
 * a sample is blocked when the (duck) hull at that point collides with the
 * world (`isHullVacant` returns false). No VIS lump needed — works on any map.
 *
 * Config (`los.*` in core.json, defaults):
 *   enabled=true, sample_step=24.0, test_duck_hull=true, test_stand_hull=false,
 *   max_dist=4096.0 (segments longer than this are treated as clear)
 *
 * PINNED EXPORT CONTRACT (other modules import these exact signatures):
 *   isEnabled(): boolean
 *   eyeOf(p): Vec3                                  // p.origin + p.viewOfs
 *   hasLOS(from: Vec3, to: Vec3, opts?: { step?: number, duck?: boolean, stand?: boolean, maxDist?: number }): boolean
 *   losInfo(from: Vec3, to: Vec3, opts?): { blocked: boolean, dist: number, samples: number, blockedAt: Vec3 | null }
 *
 * TODO(implementation): replace stub bodies below. Stubs are safe: hasLOS
 * returns true (assume clear) until the real sampler lands.
 */
import * as reze from "reze";
import * as cfg from "../core/config.js";

export function isEnabled() {
  return Boolean(cfg.get("los.enabled", true));
}

// TODO: implement — p.origin + p.viewOfs (accepts a Player or a playerId).
export function eyeOf(_p) {
  return { x: 0, y: 0, z: 0 };
}

// TODO: implement — sampled software LOS; true = clear line of sight.
export function hasLOS(_from, _to, _opts) {
  return true;
}

// TODO: implement — diagnostic variant of hasLOS.
export function losInfo(_from, _to, _opts) {
  return { blocked: false, dist: 0, samples: 0, blockedAt: null };
}

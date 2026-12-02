/** Pursuit, collision-radius, and placed-arena geometry helpers. */

import { clamp } from "../../core/utils.js";

export { clamp };

export function ctxSound(ctx, boss, key) {
  const s = ctx && ctx.sounds;
  if (s) {
    if (typeof s[key] === "string" && s[key]) return s[key];
    const pk = boss && boss.presetKey;
    if (pk && s[pk] && typeof s[pk][key] === "string" && s[pk][key]) return s[pk][key];
  }
  return (ctx && ctx.fallbackSound) || "buttons/blip1.wav";
}

export function dist2d(a, b) {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  return Math.hypot(dx, dy);
}

export function angleDeltaDeg(a, b) {
  return ((a - b + 540) % 360) - 180;
}

export function numOr(v, fallback) {
  return Number.isFinite(v) ? v : fallback;
}

/**
 * Predicts a short-horizon horizontal intercept point ahead of a moving
 * target, clamped inside the arena leash and falling back to `target.origin`
 * if blocked by placed arena walls.
 */
export function predictInterceptPos(origin, target, bossSpeed, boss, maxLeadSec = 0.55, maxLeadDist = 150) {
  const tOrig = target && target.origin ? target.origin : { x: 0, y: 0, z: 0 };
  const vel = target && target.velocity ? target.velocity : null;
  if (!vel) return tOrig;
  const vx = Number(vel.x) || 0;
  const vy = Number(vel.y) || 0;
  if (Math.hypot(vx, vy) <= 10) return tOrig;

  const dist = origin ? dist2d(origin, tOrig) : 0;
  const leadT = clamp((dist / Math.max(160, bossSpeed || 200)) * 0.65, 0, maxLeadSec);
  let lx = vx * leadT;
  let ly = vy * leadT;
  const leadLen = Math.hypot(lx, ly);
  if (leadLen <= 1e-3) return tOrig;
  if (leadLen > maxLeadDist) {
    const s = maxLeadDist / leadLen;
    lx *= s;
    ly *= s;
  }

  let px = tOrig.x + lx;
  let py = tOrig.y + ly;

  if (boss && boss.arenaRadius > 0 && boss.origin) {
    const maxR = boss.arenaRadius * 0.95;
    const dx = px - boss.origin.x;
    const dy = py - boss.origin.y;
    const d = Math.hypot(dx, dy);
    if (d > maxR && d > 1e-3) {
      px = boss.origin.x + (dx / d) * maxR;
      py = boss.origin.y + (dy / d) * maxR;
    }
  }

  if (boss) {
    const walls = extractArenaWalls(boss);
    if (walls.length > 0) {
      const segDx = px - tOrig.x;
      const segDy = py - tOrig.y;
      const segLen = Math.hypot(segDx, segDy);
      if (segLen > 1e-3) {
        const hitDist = raycastArenaWalls2D(tOrig, segDx, segDy, segLen, walls, computeBossBodyRadius(boss));
        if (hitDist < segLen * 0.9) return tOrig;
      }
    }
  }

  return { x: px, y: py, z: tOrig.z };
}

/**
 * Computes pursuit move speed, granting melee archetypes a catch-up surge
 * when closing distance or chasing sprinting players.
 */
export function computePursuitSpeed(boss, ai, arch, dist2dTarget, targetSpeed) {
  const base = Number.isFinite(boss.moveSpeed) ? boss.moveSpeed : 200;
  if (arch.role !== "caster" && dist2dTarget > arch.meleeReach * 1.1 && (targetSpeed > 90 || dist2dTarget > 180)) {
    if (boss.enraged) {
      return Math.min(420, Math.max(base * 1.28, 275));
    }
    if (ai && ai.phase === 2) {
      return Math.min(420, Math.max(base * 1.25, 250));
    }
    return Math.min(420, Math.max(base * 1.22, arch.role === "siege" ? 215 : 235));
  }
  return base;
}

/**
 * Exact outer body half-width of the boss hull (no 0.9 shrink): the larger of
 * the preset AABB `mins.x` / `maxs.x` absolute half-extents, floored at 28u.
 * @param {object} boss
 * @returns {number}
 */
export function computeBossBodyRadius(boss) {
  const preset = (boss && boss.preset) || {};
  return Math.max(
    28,
    Math.ceil(Math.max(Math.abs(preset?.mins?.x || 32), Math.abs(preset?.maxs?.x || 32)))
  );
}

// ============================================================================
// Lifecycle: init / cleanup
// ============================================================================

/**
 * Pushes one wall descriptor with an effective AABB half-thickness matching
 * `boss_objectives.js:spawnBossStructures`: axis-aligned walls spawn a single
 * box expanded by `thickness/2` on every side (+4u safety); diagonal walls
 * spawn up to 10 overlapping segment boxes, whose overlap inflates the
 * effective half-thickness along the segment normal.
 */
function pushWallEntry(walls, ax, ay, bx, by, floorZ, height, thickness) {
  const len = Math.hypot(bx - ax, by - ay);
  const rawHalfT = Math.max(2, thickness * 0.5);
  let effHalfT = rawHalfT + 4;
  if (len > 1e-3 && Math.abs(bx - ax) > 24 && Math.abs(by - ay) > 24) {
    const segs = Math.max(2, Math.min(10, Math.ceil(len / 32)));
    const sx = Math.abs(bx - ax) / segs;
    const sy = Math.abs(by - ay) / segs;
    const nx = Math.abs(-(by - ay) / len);
    const ny = Math.abs((bx - ax) / len);
    effHalfT = (sx * 0.5 + rawHalfT) * nx + (sy * 0.5 + rawHalfT) * ny + 4;
  }
  walls.push({
    ax,
    ay,
    bx,
    by,
    minZ: floorZ,
    maxZ: floorZ + height,
    halfThickness: Math.round(effHalfT * 10) / 10,
  });
}

/**
 * Convert `boss.structures` wall entries plus the energy `boss.gate` into
 * native `BossArenaWall` descriptors.
 * @param {object} boss
 * @returns {Array<{ax:number, ay:number, bx:number, by:number, minZ:number, maxZ:number, halfThickness:number}>}
 */
export function extractArenaWalls(boss) {
  const structures = boss && Array.isArray(boss.structures) ? boss.structures : [];
  const walls = [];
  for (const s of structures) {
    if (!s || s.kind !== "wall" || !s.pointA || !s.pointB) continue;
    const floorZ = Number.isFinite(s.floorZ)
      ? s.floorZ
      : Number.isFinite(s.pointA.z)
        ? s.pointA.z
        : -8192;
    const height = Number.isFinite(s.height) && s.height > 0 ? s.height : 140;
    const thickness = Number.isFinite(s.thickness) && s.thickness > 0 ? s.thickness : 28;
    pushWallEntry(
      walls,
      Number(s.pointA.x) || 0,
      Number(s.pointA.y) || 0,
      Number(s.pointB.x) || 0,
      Number(s.pointB.y) || 0,
      floorZ,
      height,
      thickness
    );
  }
  const gate = boss && boss.gate;
  if (gate && gate.pointA && gate.pointB) {
    const floorZ = Number.isFinite(gate.floorZ)
      ? gate.floorZ
      : Math.min(Number(gate.pointA.z) || 0, Number(gate.pointB.z) || 0);
    const height = Number.isFinite(gate.height) && gate.height > 0 ? gate.height : 140;
    const thickness = Number.isFinite(gate.thickness) && gate.thickness > 0 ? gate.thickness : 28;
    pushWallEntry(
      walls,
      Number(gate.pointA.x) || 0,
      Number(gate.pointA.y) || 0,
      Number(gate.pointB.x) || 0,
      Number(gate.pointB.y) || 0,
      floorZ,
      height,
      thickness
    );
  }
  return walls;
}

function rayCircleHitDist2D(ox, oy, dx, dy, cx, cy, r, bestDist) {
  const fx = ox - cx;
  const fy = oy - cy;
  const b = 2 * (fx * dx + fy * dy);
  const c = fx * fx + fy * fy - r * r;
  if (c <= 0) return b < 0 ? 0 : bestDist;
  const disc = b * b - 4 * c; // dx^2 + dy^2 == 1
  if (disc < 0) return bestDist;
  const t = (-b - Math.sqrt(disc)) * 0.5;
  return t >= 0 && t < bestDist ? t : bestDist;
}

/**
 * Analytic 2D ray-vs-placed-arena-walls distance from `origin` along
 * `(dirX, dirY)`, inflated by `clearance` + wall half-thickness. Returns
 * `maxDist` when the lane is clear.
 */
export function raycastArenaWalls2D(origin, dirX, dirY, maxDist, walls, clearance = 0) {
  if (!origin || !Array.isArray(walls) || walls.length === 0 || maxDist <= 0) {
    return maxDist;
  }
  const len = Math.hypot(dirX, dirY);
  if (len <= 1e-6) return maxDist;
  const ux = dirX / len;
  const uy = dirY / len;
  const ox = Number(origin.x) || 0;
  const oy = Number(origin.y) || 0;
  const oz = Number(origin.z) || 0;
  let best = maxDist;

  for (const w of walls) {
    if (!w) continue;
    if (Number.isFinite(w.minZ) && Number.isFinite(w.maxZ)) {
      if (oz + 96 <= w.minZ + 2 || oz >= w.maxZ - 2) continue;
    }
    const r = Math.max(0, clearance) + (Number.isFinite(w.halfThickness) ? w.halfThickness : 14);
    const abx = w.bx - w.ax;
    const aby = w.by - w.ay;
    const segLen = Math.hypot(abx, aby);
    if (segLen <= 1e-3) {
      best = rayCircleHitDist2D(ox, oy, ux, uy, w.ax, w.ay, r, best);
      continue;
    }
    const sx = abx / segLen;
    const sy = aby / segLen;
    const nx = -sy;
    const ny = sx;

    const tSeg = Math.max(0, Math.min(1, ((ox - w.ax) * abx + (oy - w.ay) * aby) / (segLen * segLen)));
    const px = ox - (w.ax + abx * tSeg);
    const py = oy - (w.ay + aby * tSeg);
    const pLen = Math.hypot(px, py);
    if (pLen < r) {
      const pnx = pLen > 1e-4 ? px / pLen : nx;
      const pny = pLen > 1e-4 ? py / pLen : ny;
      if (ux * pnx + uy * pny < 0) return 0;
      continue;
    }

    const d0 = (ox - w.ax) * nx + (oy - w.ay) * ny;
    const dv = ux * nx + uy * ny;
    if (Math.abs(dv) > 1e-6) {
      const targetD = dv < 0 ? r : -r;
      const t = (targetD - d0) / dv;
      if (t >= 0 && t < best) {
        const s = (ox + ux * t - w.ax) * sx + (oy + uy * t - w.ay) * sy;
        if (s >= 0 && s <= segLen) best = t;
      }
    }
    best = rayCircleHitDist2D(ox, oy, ux, uy, w.ax, w.ay, r, best);
    best = rayCircleHitDist2D(ox, oy, ux, uy, w.bx, w.by, r, best);
  }
  return best;
}

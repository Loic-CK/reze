import * as reze from "reze";
import { TRIGGER_BSP_CLASSES } from "./state.js";

// ============================================================================
// Universal BSP Source Helpers (named targetname OR @ent: encoded unnamed brush)
// ============================================================================

/**
 * World-space center of a LIVE entity from origin + mins/maxs. For BSP brush
 * entities origin is often (0,0,0) while mins/maxs already hold world coords,
 * so origin + (mins+maxs)/2 resolves the real brush center.
 */
function liveEntityCenter(ent) {
  const o = (ent && ent.origin) || { x: 0, y: 0, z: 0 };
  const mn = (ent && ent.mins) || { x: 0, y: 0, z: 0 };
  const mx = (ent && ent.maxs) || { x: 0, y: 0, z: 0 };
  return {
    x: (o.x || 0) + ((mn.x || 0) + (mx.x || 0)) * 0.5,
    y: (o.y || 0) + ((mn.y || 0) + (mx.y || 0)) * 0.5,
    z: (o.z || 0) + ((mn.z || 0) + (mx.z || 0)) * 0.5,
  };
}

/** Reference position of a BSP entity: brush centroid when bounds exist, else origin. */
export function bspEntityPos(e) {
  if (!e) return null;
  return e.hasBrushBounds && e.centroid ? e.centroid : e.origin;
}

/**
 * Encodes a BSP entity as a stable zone `bspTargetname` key. Named entities
 * keep their plain targetname (backwards compatible); unnamed brush entities
 * are encoded as `@ent:<classname>:<x,y,z>:<target|unnamed>` so they can be
 * re-resolved by position later.
 */
export function encodeBspSource(bspEnt) {
  if (!bspEnt || typeof bspEnt !== "object") return "";
  const cls = String(bspEnt.classname || "").toLowerCase();
  const tn = String(bspEnt.targetname || "").trim();
  if (tn) return tn;
  const tgt = String(bspEnt.target || "").trim();
  const pos = bspEntityPos(bspEnt) || { x: 0, y: 0, z: 0 };
  return `@ent:${cls}:${Math.round(pos.x)},${Math.round(pos.y)},${Math.round(pos.z)}:${tgt || "unnamed"}`;
}

/** Human-readable label for a `bspTargetname` key (quoted name or @ent summary). */
export function formatBspSource(bspKey) {
  const k = String(bspKey || "").trim();
  if (!k) return "(none)";
  if (!k.startsWith("@ent:")) return `"${k}"`;
  const parts = k.slice(5).split(":");
  const cls = parts[0] || "entity";
  const coords = parts[1] || "0,0,0";
  const label = parts.slice(2).join(":") || "unnamed";
  return label !== "unnamed" ? `${cls} -> "${label}" @(${coords})` : `${cls} @(${coords})`;
}

/**
 * Returns true when a live entity matches a stored BSP source key — either a
 * plain targetname, or an `@ent:` key by classname + center distance (<=96u),
 * with a looser target/targetname label match up to 192u.
 */
export function matchesBspSource(bspKey, liveEnt) {
  if (!bspKey || !liveEnt) return false;
  const k = String(bspKey).trim();
  if (k.startsWith("@ent:")) {
    const parts = k.slice(5).split(":");
    const cls = (parts[0] || "").toLowerCase();
    const xyz = (parts[1] || "").split(",").map(Number);
    const label = parts.slice(2).join(":");
    if (cls && String(liveEnt.classname || "").toLowerCase() !== cls) return false;
    if (xyz.length < 3 || !xyz.slice(0, 3).every((n) => Number.isFinite(n))) return false;
    const [px, py, pz] = xyz;
    const center = liveEntityCenter(liveEnt);
    const d = Math.hypot(center.x - px, center.y - py, center.z - pz);
    if (d <= 96) return true;
    if (label && label !== "unnamed" && d <= 192) {
      const want = label.toLowerCase();
      if (String(liveEnt.target || "").trim().toLowerCase() === want) return true;
      if (String(liveEnt.targetname || "").trim().toLowerCase() === want) return true;
    }
    return false;
  }
  return String(liveEnt.targetname || "").trim().toLowerCase() === k.toLowerCase();
}

/**
 * Resolves a stored `bspTargetname` key back to its BSP entity on the current
 * map. Returns `{ key, label, classname, position, origin, mins, maxs,
 * hasBrushBounds }` or null when no entity matches. `mins`/`maxs` are the raw
 * (origin-local) brush bounds; callers needing world space must add `origin`.
 */
export function resolveBspSourceInfo(bspKey) {
  const k = String(bspKey || "").trim();
  if (!k) return null;
  const ents = typeof reze.bsp.getEntities === "function" ? reze.bsp.getEntities() : [];
  let match = null;
  if (k.startsWith("@ent:")) {
    const parts = k.slice(5).split(":");
    const cls = (parts[0] || "").toLowerCase();
    const xyz = (parts[1] || "").split(",").map(Number);
    if (cls && xyz.length >= 3 && xyz.slice(0, 3).every((n) => Number.isFinite(n))) {
      const [px, py, pz] = xyz;
      let bestD = Infinity;
      for (const e of ents) {
        if (!e || String(e.classname || "").toLowerCase() !== cls) continue;
        const pos = bspEntityPos(e) || { x: 0, y: 0, z: 0 };
        const d = Math.hypot(pos.x - px, pos.y - py, pos.z - pz);
        if (d <= 96 && d < bestD) {
          match = e;
          bestD = d;
        }
      }
    }
  } else {
    const lk = k.toLowerCase();
    match = ents.find((e) => e && String(e.targetname || "").trim().toLowerCase() === lk) || null;
  }
  if (!match) return null;
  return {
    key: k,
    label: formatBspSource(k),
    classname: match.classname,
    position: bspEntityPos(match),
    origin: match.origin || { x: 0, y: 0, z: 0 },
    mins: match.mins,
    maxs: match.maxs,
    hasBrushBounds: Boolean(match.hasBrushBounds),
  };
}

// ============================================================================
// Fly-and-Aim Crosshair / Proximity BSP Object Finder & Binder
// ============================================================================

/**
 * Ray-vs-AABB slab test. Returns the hit distance t (0 <= t <= maxDist) or
 * null when the ray misses the box.
 */
function rayIntersectsBox(origin, dir, mins, maxs, maxDist = 448) {
  let tmin = 0;
  let tmax = maxDist;
  for (const a of ["x", "y", "z"]) {
    const o = origin[a];
    const d = dir[a];
    const lo = mins[a];
    const hi = maxs[a];
    if (Math.abs(d) < 1e-9) {
      if (o < lo || o > hi) return null;
    } else {
      let t1 = (lo - o) / d;
      let t2 = (hi - o) / d;
      if (t1 > t2) {
        const tmp = t1;
        t1 = t2;
        t2 = tmp;
      }
      if (t1 > tmin) tmin = t1;
      if (t2 < tmax) tmax = t2;
      if (tmin > tmax) return null;
    }
  }
  return tmin >= 0 && tmin <= maxDist ? tmin : null;
}

/** Euclidean distance from a point to an AABB (0 when inside the box). */
function pointToBoxDist(pt, mins, maxs) {
  let dx = 0;
  let dy = 0;
  let dz = 0;
  if (pt.x < mins.x) dx = mins.x - pt.x;
  else if (pt.x > maxs.x) dx = pt.x - maxs.x;
  if (pt.y < mins.y) dy = mins.y - pt.y;
  else if (pt.y > maxs.y) dy = pt.y - maxs.y;
  if (pt.z < mins.z) dz = mins.z - pt.z;
  else if (pt.z > maxs.z) dz = pt.z - maxs.z;
  return Math.hypot(dx, dy, dz);
}

/** Bounding box of a BSP candidate: real brush bounds, else a 24u cube at its position. */
function candBox(e) {
  if (e.hasBrushBounds && e.mins && e.maxs) {
    // Origin-brush BSP entities keep local mins/maxs; add the entity origin
    // so the bounds are world-space like the fallback cube below.
    const o = e.origin || { x: 0, y: 0, z: 0 };
    return {
      mins: { x: e.mins.x + o.x, y: e.mins.y + o.y, z: e.mins.z + o.z },
      maxs: { x: e.maxs.x + o.x, y: e.maxs.y + o.y, z: e.maxs.z + o.z },
    };
  }
  const p = bspEntityPos(e) || { x: 0, y: 0, z: 0 };
  return {
    mins: { x: p.x - 24, y: p.y - 24, z: p.z - 24 },
    maxs: { x: p.x + 24, y: p.y + 24, z: p.z + 24 },
  };
}

/**
 * Finds the button/breakable/trigger BSP object the player is looking at (or
 * flying near): priority 1 solid crosshair traceLine hit, priority 2 crosshair
 * ray vs brush AABB (hits invisible triggers), priority 3 proximity <=192u.
 * Returns a BspEntityInfo-like object or null.
 */
export function findAimedOrNearbyBspEntity(playerId) {
  const p = reze.players.byId(playerId);
  if (!p || !p.connected) return null;

  const va = p.viewAngles || { x: 0, y: 0, z: 0 };
  const pitch = ((va.x || 0) * Math.PI) / 180;
  const yaw = ((va.y || 0) * Math.PI) / 180;
  const cosP = Math.cos(pitch);
  const fwd = {
    x: Math.cos(yaw) * cosP,
    y: Math.sin(yaw) * cosP,
    z: -Math.sin(pitch),
  };
  const vo = p.viewOfs || { x: 0, y: 0, z: 0 };
  const eye = {
    x: p.origin.x + (vo.x || 0),
    y: p.origin.y + (vo.y || 0),
    z: p.origin.z + (vo.z || 0),
  };

  const bspCands = (
    typeof reze.bsp.getEntities === "function" ? reze.bsp.getEntities() : []
  ).filter((e) => e && TRIGGER_BSP_CLASSES.has(String(e.classname || "").toLowerCase()));

  // Priority 1: solid crosshair trace onto a live button/breakable/trigger
  const tr = reze.entities.traceLine(
    eye,
    { x: eye.x + fwd.x * 448, y: eye.y + fwd.y * 448, z: eye.z + fwd.z * 448 },
    playerId,
    false
  );
  if (tr && tr.hitEnt > reze.server.maxPlayers) {
    const ent = reze.entities.byId(tr.hitEnt);
    if (ent && ent.valid && TRIGGER_BSP_CLASSES.has(String(ent.classname || "").toLowerCase())) {
      const c = liveEntityCenter(ent);
      const cls = String(ent.classname || "").toLowerCase();
      let best = null;
      let bestD = Infinity;
      for (const m of bspCands) {
        if (String(m.classname || "").toLowerCase() !== cls) continue;
        const mp = bspEntityPos(m) || { x: 0, y: 0, z: 0 };
        const d = Math.hypot(mp.x - c.x, mp.y - c.y, mp.z - c.z);
        if (d < bestD) {
          best = m;
          bestD = d;
        }
      }
      if (best && bestD <= 96) return best;
      return {
        classname: ent.classname,
        targetname: ent.targetname || "",
        target: ent.target || "",
        origin: c,
        centroid: c,
        mins: ent.mins,
        maxs: ent.maxs,
        hasBrushBounds: true,
      };
    }
  }

  // Priority 2: crosshair ray vs brush AABB (catches invisible trigger volumes)
  let rayBest = null;
  let rayT = Infinity;
  for (const e of bspCands) {
    const box = candBox(e);
    const t = rayIntersectsBox(eye, fwd, box.mins, box.maxs, 448);
    if (t !== null && t < rayT) {
      rayT = t;
      rayBest = e;
    }
  }
  if (rayBest) return rayBest;

  // Priority 3: fly proximity within 192u of the player origin
  let proxBest = null;
  let proxD = Infinity;
  for (const e of bspCands) {
    const box = candBox(e);
    const d = pointToBoxDist(p.origin, box.mins, box.maxs);
    if (d <= 192 && d < proxD) {
      proxD = d;
      proxBest = e;
    }
  }
  return proxBest || null;
}

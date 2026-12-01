export const PATROL_MODES = ["arena", "patrol_loop", "patrol_pingpong", "push_corridor"];
export const MAX_WAYPOINTS = 12;
export const DEFAULT_GATE_HEIGHT = 144;

export const MAX_STRUCTURES = 16;
export const DEFAULT_WALL_HEIGHT = 144;
export const DEFAULT_WALL_THICKNESS = 28;
export const DEFAULT_FLOOR_THICKNESS = 20;

export const MIN_GATE_HEIGHT = 64;
export const MAX_GATE_HEIGHT = 384;
export const MIN_STRUCT_HEIGHT = 64;
export const MAX_STRUCT_HEIGHT = 384;
export const MIN_STRUCT_THICKNESS = 16;
export const MAX_STRUCT_THICKNESS = 64;
export const MIN_STRUCT_SPAN = 16;

export function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function num(v, dflt) {
  const n = Number(v);
  return Number.isFinite(n) ? n : dflt;
}

export function toVec3(v) {
  if (!v) return null;
  if (Array.isArray(v) && v.length >= 3) {
    const x = Number(v[0]);
    const y = Number(v[1]);
    const z = Number(v[2]);
    if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)) return { x, y, z };
    return null;
  }
  if (typeof v === "object") {
    const x = Number(v.x);
    const y = Number(v.y);
    const z = Number(v.z);
    if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)) return { x, y, z };
    return null;
  }
  return null;
}

export function dist2d(a, b) {
  if (!a || !b) return Infinity;
  return Math.hypot(a.x - b.x, a.y - b.y);
}

export function normalizePatrolMode(raw) {
  return PATROL_MODES.includes(raw) ? raw : "arena";
}

export function normalizeWaypoints(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const w of raw) {
    if (out.length >= MAX_WAYPOINTS) break;
    const v = toVec3(w);
    if (v) out.push({ x: v.x, y: v.y, z: v.z });
  }
  return out;
}

export function normalizeGate(raw) {
  const r = raw && typeof raw === "object" ? raw : {};
  const pointA = toVec3(r.pointA);
  const pointB = toVec3(r.pointB);
  if (!pointA || !pointB) return null;
  const segLen = Math.hypot(pointB.x - pointA.x, pointB.y - pointA.y);
  if (segLen < 16) return null;
  const floorZ = Number.isFinite(Number(r.floorZ)) ? Number(r.floorZ) : Math.min(pointA.z, pointB.z);
  const rawHeight = Number.isFinite(Number(r.height)) ? Number(r.height) : DEFAULT_GATE_HEIGHT;
  const height = clamp(rawHeight, MIN_GATE_HEIGHT, MAX_GATE_HEIGHT);
  return {
    pointA: { x: pointA.x, y: pointA.y, z: pointA.z },
    pointB: { x: pointB.x, y: pointB.y, z: pointB.z },
    floorZ,
    height,
  };
}

export function normalizeStructures(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const s of raw) {
    if (out.length >= MAX_STRUCTURES) break;
    if (!s || typeof s !== "object") continue;
    if (s.kind === "wall") {
      const pointA = toVec3(s.pointA);
      const pointB = toVec3(s.pointB);
      if (!pointA || !pointB) continue;
      const segLen = Math.hypot(pointB.x - pointA.x, pointB.y - pointA.y);
      if (segLen < MIN_STRUCT_SPAN) continue;
      const floorZ = Number.isFinite(Number(s.floorZ)) ? Number(s.floorZ) : Math.min(pointA.z, pointB.z);
      const height = clamp(num(s.height, DEFAULT_WALL_HEIGHT), MIN_STRUCT_HEIGHT, MAX_STRUCT_HEIGHT);
      const thickness = clamp(num(s.thickness, DEFAULT_WALL_THICKNESS), MIN_STRUCT_THICKNESS, MAX_STRUCT_THICKNESS);
      out.push({
        kind: "wall",
        pointA: { x: pointA.x, y: pointA.y, z: pointA.z },
        pointB: { x: pointB.x, y: pointB.y, z: pointB.z },
        floorZ,
        height,
        thickness,
      });
    } else if (s.kind === "floor") {
      const rawMins = toVec3(s.mins);
      const rawMaxs = toVec3(s.maxs);
      if (!rawMins || !rawMaxs) continue;
      const mins = {
        x: Math.min(rawMins.x, rawMaxs.x),
        y: Math.min(rawMins.y, rawMaxs.y),
        z: Math.min(rawMins.z, rawMaxs.z),
      };
      const maxs = {
        x: Math.max(rawMins.x, rawMaxs.x),
        y: Math.max(rawMins.y, rawMaxs.y),
        z: Math.max(rawMins.z, rawMaxs.z),
      };
      if (maxs.z - mins.z < 8) mins.z = maxs.z - DEFAULT_FLOOR_THICKNESS;
      if (maxs.x - mins.x < MIN_STRUCT_SPAN || maxs.y - mins.y < MIN_STRUCT_SPAN) continue;
      out.push({ kind: "floor", mins, maxs });
    }
  }
  return out;
}

export function normalizeTeleportPoint(raw) {
  const v = toVec3(raw);
  return v ? { x: v.x, y: v.y, z: v.z } : null;
}

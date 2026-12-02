import * as reze from "reze";
import { MAX_SLOTS } from "./constants.js";

/**
 * Clamp `v` into `[lo, hi]`.
 */
export function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

/**
 * Return the first finite numeric value from `vals`, or `undefined`.
 */
export function numOrUndef(...vals) {
  for (const v of vals) {
    if (typeof v === "number" && Number.isFinite(v)) return v;
    if (typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v))) return Number(v);
  }
  return undefined;
}

/**
 * Normalize `{x, y, z}` or `[x, y, z]` into a finite Vec3, or `null`.
 */
export function toVec3(v) {
  if (!v) return null;
  if (Array.isArray(v)) {
    if (v.length >= 3 && v.slice(0, 3).every((n) => typeof n === "number" && Number.isFinite(n))) {
      return { x: v[0], y: v[1], z: v[2] };
    }
    return null;
  }
  if (
    typeof v === "object" &&
    typeof v.x === "number" &&
    typeof v.y === "number" &&
    typeof v.z === "number" &&
    Number.isFinite(v.x) &&
    Number.isFinite(v.y) &&
    Number.isFinite(v.z)
  ) {
    return { x: v.x, y: v.y, z: v.z };
  }
  return null;
}

/**
 * Trim whitespace and matching outer double quotes from `s`.
 */
export function stripQuotes(s) {
  const t = String(s || "").trim();
  if (t.length >= 2 && t.startsWith('"') && t.endsWith('"')) {
    return t.slice(1, -1).trim();
  }
  return t;
}

/**
 * Split a command argument string into tokens, respecting double-quoted spans.
 */
export function tokenizeArgs(raw) {
  const s = String(raw || "");
  const out = [];
  let i = 0;
  while (i < s.length) {
    while (i < s.length && /\s/.test(s[i])) i++;
    if (i >= s.length) break;
    if (s[i] === '"') {
      i++;
      const start = i;
      while (i < s.length && s[i] !== '"') i++;
      out.push(s.slice(start, i));
      if (i < s.length && s[i] === '"') i++;
    } else {
      const start = i;
      while (i < s.length && !/\s/.test(s[i])) i++;
      out.push(s.slice(start, i));
    }
  }
  return out;
}

/**
 * Return true when `id` is an integer player slot in `[1, MAX_SLOTS - 1]`.
 */
export function isValidPlayerId(id) {
  return Number.isInteger(id) && id >= 1 && id < MAX_SLOTS;
}

/**
 * Return true when `authId` is a persistent Steam/Valve ID (excludes pending/LAN/BOT/HLTV).
 */
export function isValidAuthId(authId) {
  if (!authId) return false;
  const upper = String(authId).toUpperCase();
  return (
    upper !== "STEAM_ID_PENDING" &&
    upper !== "STEAM_ID_LAN" &&
    upper !== "VALVE_ID_PENDING" &&
    upper !== "VALVE_ID_LAN" &&
    upper !== "BOT" &&
    upper !== "HLTV"
  );
}

/**
 * Format an admin flags bitmask (`a`..`z`) into a sorted flag string.
 */
export function flagsBitsToString(bits) {
  const b = Number(bits) || 0;
  let out = "";
  for (let i = 0; i < 26; i++) {
    if (b & (1 << i)) out += String.fromCharCode(97 + i);
  }
  return out || "-";
}

/**
 * Build a cancellable event payload `{ ...extra, cancelled: false, cancel() }`.
 */
export function makeCancellable(extra = {}) {
  return {
    ...extra,
    cancelled: false,
    cancel() {
      this.cancelled = true;
    },
  };
}

/**
 * Compute the arithmetic centroid of an array of Vec3 points.
 */
export function centroidOf(points) {
  if (!Array.isArray(points) || points.length === 0) return null;
  let sx = 0;
  let sy = 0;
  let sz = 0;
  for (const p of points) {
    sx += p.x;
    sy += p.y;
    sz += p.z;
  }
  return { x: sx / points.length, y: sy / points.length, z: sz / points.length };
}

/**
 * Format a Vec3 as rounded `"x, y, z"`.
 */
export function fmtVec3(v) {
  if (!v) return "0, 0, 0";
  return `${Math.round(v.x)}, ${Math.round(v.y)}, ${Math.round(v.z)}`;
}

/**
 * Compute world-space eye position (`origin + viewOfs`) for a player.
 */
export function getEyePos(p) {
  const o = p.origin || { x: 0, y: 0, z: 0 };
  const vo = p.viewOfs || { x: 0, y: 0, z: 22 };
  return { x: o.x + vo.x, y: o.y + vo.y, z: o.z + vo.z };
}

/**
 * Trace along a player's crosshair up to `maxDist` units and return the hit position
 * (shifted by `zOffset`), or `null` if no trace hit.
 */
export function getAimPoint(p, maxDist = 8192, zOffset = 0) {
  if (!p || !p.connected || !p.alive) return null;
  const eye = getEyePos(p);
  const va = p.viewAngles || { x: 0, y: 0, z: 0 };
  const pitch = (va.x * Math.PI) / 180;
  const yaw = (va.y * Math.PI) / 180;
  const cp = Math.cos(pitch);
  const end = {
    x: eye.x + cp * Math.cos(yaw) * maxDist,
    y: eye.y + cp * Math.sin(yaw) * maxDist,
    z: eye.z - Math.sin(pitch) * maxDist,
  };
  const tr = reze.entities.traceLine(eye, end, p.id);
  if (!tr || !tr.endPos) return null;
  return zOffset ? { x: tr.endPos.x, y: tr.endPos.y, z: tr.endPos.z + zOffset } : tr.endPos;
}

/**
 * Probe downward from `origin` to find the floor Z coordinate.
 */
export function probeFloor(origin, ignoreEntId = 0, upOffset = 48, downDist = 512, fallbackOffset = 36) {
  const start = { x: origin.x, y: origin.y, z: origin.z + upOffset };
  const end = { x: origin.x, y: origin.y, z: origin.z - downDist };
  const tr = reze.entities.traceLine(start, end, ignoreEntId, true);
  if (tr && !tr.allSolid && tr.endPos && tr.fraction < 1.0) return tr.endPos.z;
  return origin.z - fallbackOffset;
}

/**
 * Print `line` to server console when `actorId <= 0`, or to player console otherwise.
 */
export function outPrint(actorId, line) {
  if (actorId <= 0) {
    reze.server.print(`${line}\n`);
    return;
  }
  const p = reze.players.byId(actorId);
  if (p && p.connected) p.consolePrint(`${line}\n`);
}

/**
 * Precache `path` if it exists on disk, otherwise precache `fallback` (if any).
 * Returns the chosen sound path.
 */
export function precacheSoundSafe(path, fallback = "") {
  const chosen = path && reze.server.fileExists(path) ? path : fallback;
  if (!chosen) return "";
  reze.server.precacheSound(chosen);
  return chosen;
}

/**
 * Broadcast a DHUD message to all connected non-bot, non-HLTV players matching `filterFn`.
 */
export function broadcastDhud(text, color, y = 0.22, holdTime = 1.15, filterFn = null, fadeIn = 0.05, fadeOut = 0.3) {
  const spec = {
    x: -1.0,
    y,
    r: color?.r ?? 255,
    g: color?.g ?? 255,
    b: color?.b ?? 255,
    holdTime,
    fadeIn,
    fadeOut,
  };
  for (const p of reze.players.all()) {
    if (!p.connected || p.bot || p.hltv) continue;
    if (filterFn && !filterFn(p)) continue;
    try {
      p.dhud(spec, text);
    } catch (_err) {
      // ignore transient disconnect
    }
  }
}

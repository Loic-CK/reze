import * as reze from "reze";
import { MAX_SLOTS } from "./constants.js";

/**
 * True when `v` is a non-null, non-array object (JSON-style plain value).
 */
export function isPlainObject(v) {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

/**
 * Object keys that must never be copied or merged from untrusted JSON
 * (prototype-pollution vectors).
 */
export const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);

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

function finiteCoord(v) {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "string" && v.trim() !== "") {
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

/**
 * Normalize `{x, y, z}` or `[x, y, z]` into a finite Vec3, or `null`.
 */
export function toVec3(v) {
  if (!v) return null;
  if (Array.isArray(v)) {
    if (v.length < 3) return null;
    const x = finiteCoord(v[0]);
    const y = finiteCoord(v[1]);
    const z = finiteCoord(v[2]);
    return x !== null && y !== null && z !== null ? { x, y, z } : null;
  }
  if (typeof v === "object") {
    const x = finiteCoord(v.x);
    const y = finiteCoord(v.y);
    const z = finiteCoord(v.z);
    return x !== null && y !== null && z !== null ? { x, y, z } : null;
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
 * Return true when `id` is an integer player slot in `[1, min(maxPlayers, MAX_SLOTS - 1)]`.
 */
export function isValidPlayerId(id) {
  const maxPlayers = reze.server?.maxPlayers;
  const upper =
    typeof maxPlayers === "number" && maxPlayers > 0
      ? Math.min(maxPlayers, MAX_SLOTS - 1)
      : MAX_SLOTS - 1;
  return Number.isInteger(id) && id >= 1 && id <= upper;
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
 * Normalize an admin flags specification to a bitmask. Accepts a numeric
 * bitmask or a flag string (e.g. `"t"`), mapping `a`..`z` to bits 0..25.
 * Non-finite numbers and non-string values yield 0.
 */
export function parseFlagsString(flags) {
  if (typeof flags === "number") return Number.isFinite(flags) ? flags >>> 0 : 0;
  if (typeof flags !== "string") return 0;
  let bits = 0;
  for (const ch of flags.toLowerCase()) {
    const c = ch.charCodeAt(0);
    if (c >= 97 && c <= 122) bits |= 1 << (c - 97);
  }
  return bits >>> 0;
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

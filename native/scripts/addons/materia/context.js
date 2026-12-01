import * as reze from "reze";
import { MATERIA_PRESETS } from "../materia_effects.js";

export const IN_USE = 32;
export const IN_ATTACK = 1;
export const IN_ATTACK2 = 2048;
export const MATERIA_WEAPON_CLASS = "weapon_p228";
export const MATERIA_WEAPON_ID = 1;
export const RADAR_SLOT_BASE = 15;
export const RADAR_SLOT_COUNT = 6;
export const DROPPER_GRACE_SEC = 2.0;
export const ZONE_MIN_RADIUS = 120;
export const ZONE_MAX_RADIUS = 420;
export const PICKUP_MIN_RADIUS = 24;
export const PICKUP_MAX_RADIUS = 128;
export const TEAMS = ["human", "zombie", "any"];

export const RENDER_FX_NONE = 0;
export const RENDER_FX_GLOWSHELL = 19;
export const RENDER_NORMAL = 0;

export const SND_PICKUP = "items/gunpickup2.wav";
export const SND_CAST = "buttons/bell1.wav";

export const materiaContext = {
  initialized: false,
  sprPickupBeam: 0,
  materiaSpawns: [],
  activeInstances: [],
  nextInstanceId: 1,
  playerMateria: new Map(),
  lastButtons: new Map(),
  prevAttackHeld: new Set(),
  grantingWeapon: new Set(),
  lastEntityUseAt: new Map(),
  entWatchPrefs: new Map(),
  boxEntToInstance: new Map(),
  hadRadarInstances: false,
};

export function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

export function stripQuotes(s) {
  const t = String(s || "").trim();
  if (t.length >= 2 && t.startsWith('"') && t.endsWith('"')) {
    return t.slice(1, -1).trim();
  }
  return t;
}

export function numOrUndef(...vals) {
  for (const v of vals) {
    if (typeof v === "number" && Number.isFinite(v)) return v;
    if (typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v))) return Number(v);
  }
  return undefined;
}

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
    typeof v.x === "number" && Number.isFinite(v.x) &&
    typeof v.y === "number" && Number.isFinite(v.y) &&
    typeof v.z === "number" && Number.isFinite(v.z)
  ) {
    return { x: v.x, y: v.y, z: v.z };
  }
  return null;
}

export function presetOf(type) {
  return MATERIA_PRESETS[String(type || "").toLowerCase()] || null;
}

export function outPrint(actorId, line) {
  if (actorId === 0) {
    reze.server.print(`${line}\n`);
  } else {
    const p = reze.players.byId(actorId);
    if (p && p.connected) p.consolePrint(`${line}\n`);
  }
}

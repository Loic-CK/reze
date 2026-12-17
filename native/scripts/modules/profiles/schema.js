import { isPlainObject, isValidAuthId, stripQuotes } from "../../core/utils.js";
import { applyExtensionDefaults } from "./extensions.js";
export { isPlainObject, isValidAuthId, stripQuotes };

export const PROFILE_ID_RE = /^[a-zA-Z0-9_-]{1,64}$/;
export const USERNAME_RE = /^[a-zA-Z0-9_.-]{3,24}$/;
export const MAX_TOKEN_HASHES = 5;

export function nowSec() {
  return Math.floor(Date.now() / 1000);
}

export function normName(name) {
  return String(name || "").trim().toLowerCase();
}

export function isSafeProfileId(id) {
  return typeof id === "string" && PROFILE_ID_RE.test(id);
}

export function sanitizeProfileId(raw) {
  const cleaned = String(raw || "").replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 64);
  return cleaned.length > 0 ? cleaned : null;
}

export function unionArrays(a, b) {
  const out = Array.isArray(a) ? a.slice() : [];
  for (const v of Array.isArray(b) ? b : []) {
    if (!out.includes(v)) out.push(v);
  }
  return out;
}

export function makeDefaultProfile(profileId, name = "", startingCredits = 20) {
  const now = nowSec();
  const rawCredits = Number(startingCredits);
  const credits = Number.isFinite(rawCredits) ? Math.max(0, Math.floor(rawCredits)) : 0;
  return {
    schemaVersion: 1,
    profileId,
    authIds: [],
    lastName: name || "Player",
    createdAt: now,
    lastSeenAt: now,
    playtimeSec: 0,
    lang: "",
    account: {
      username: "",
      salt: "",
      passHash: "",
      kdf: "",
      iterations: 0,
      tokenHashes: [],
    },
    economy: { credits, xp: 0, level: 1 },
    rpg: {
      humanAllocated: ["h_start"],
      zombieAllocated: ["z_start"],
      bonusHumanSp: 0,
      bonusZombieSp: 0,
    },
    career: {
      escapes: 0,
      mapEscapes: {},
      bossKills: 0,
      bossKillsByPreset: {},
      bossDamage: 0,
      infects: 0,
      bestRoundInfects: 0,
      kills: 0,
      headshots: 0,
      assists: 0,
      totalDamage: 0,
      materiaCasts: 0,
      laserSurvivals: 0,
    },
    featsUnlocked: [],
    extensions: {},
  };
}

// Keys that must never be copied from untrusted JSON into a merged object
// (prototype-pollution vectors via `out[k] = ...`)
const UNSAFE_MERGE_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function deepMerge(base, over) {
  if (Array.isArray(base) || Array.isArray(over)) {
    return Array.isArray(over) ? over.slice() : base;
  }
  if (isPlainObject(base) && isPlainObject(over)) {
    const out = {};
    for (const k of Object.keys(base)) {
      if (UNSAFE_MERGE_KEYS.has(k)) continue;
      out[k] = k in over ? deepMerge(base[k], over[k]) : base[k];
    }
    for (const k of Object.keys(over)) {
      if (UNSAFE_MERGE_KEYS.has(k)) continue;
      if (!(k in base)) out[k] = over[k];
    }
    return out;
  }
  return over === undefined ? base : over;
}

export function normalizeProfile(raw, profileId) {
  const base = makeDefaultProfile(
    profileId,
    typeof raw.lastName === "string" ? raw.lastName : ""
  );
  const out = deepMerge(base, raw);
  out.profileId = profileId;
  out.schemaVersion = 1;
  out.lang = typeof out.lang === "string" ? out.lang.trim().toLowerCase().slice(0, 16) : "";
  applyExtensionDefaults(out);
  return out;
}

export function mergeCareerInto(to, from) {
  for (const k of Object.keys(from || {})) {
    if (UNSAFE_MERGE_KEYS.has(k)) continue;
    if (k === "mapEscapes" || k === "bossKillsByPreset") {
      const tgt = isPlainObject(to[k]) ? to[k] : {};
      for (const [mk, mv] of Object.entries(from[k] || {})) {
        if (UNSAFE_MERGE_KEYS.has(mk)) continue;
        tgt[mk] = (Number(tgt[mk]) || 0) + (Number(mv) || 0);
      }
      to[k] = tgt;
    } else if (k === "bestRoundInfects") {
      to[k] = Math.max(Number(to[k]) || 0, Number(from[k]) || 0);
    } else if (typeof from[k] === "number") {
      to[k] = (Number(to[k]) || 0) + from[k];
    }
  }
}

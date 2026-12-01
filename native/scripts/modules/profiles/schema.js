export const PROFILE_ID_RE = /^[a-zA-Z0-9_-]{1,64}$/;
export const USERNAME_RE = /^[a-zA-Z0-9_.-]{3,24}$/;
export const MAX_TOKEN_HASHES = 5;

export function nowSec() {
  return Math.floor(Date.now() / 1000);
}

export function stripQuotes(s) {
  const t = (s || "").trim();
  if (t.length >= 2 && t.startsWith('"') && t.endsWith('"')) {
    return t.slice(1, -1).trim();
  }
  return t;
}

export function normName(name) {
  return String(name || "").trim().toLowerCase();
}

export function isPlainObject(v) {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

export function isSafeProfileId(id) {
  return typeof id === "string" && PROFILE_ID_RE.test(id);
}

export function sanitizeProfileId(raw) {
  const cleaned = String(raw || "").replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 64);
  return cleaned.length > 0 ? cleaned : null;
}

export function isValidAuthId(authId) {
  if (!authId) return false;
  const upper = String(authId).toUpperCase();
  if (
    upper === "STEAM_ID_PENDING" ||
    upper === "STEAM_ID_LAN" ||
    upper === "VALVE_ID_PENDING" ||
    upper === "VALVE_ID_LAN" ||
    upper === "BOT" ||
    upper === "HLTV"
  ) {
    return false;
  }
  return true;
}

export function unionArrays(a, b) {
  const out = Array.isArray(a) ? a.slice() : [];
  for (const v of Array.isArray(b) ? b : []) {
    if (!out.includes(v)) out.push(v);
  }
  return out;
}

export function makeDefaultProfile(profileId, name = "") {
  const now = nowSec();
  return {
    schemaVersion: 1,
    profileId,
    authIds: [],
    lastName: name || "Player",
    createdAt: now,
    lastSeenAt: now,
    playtimeSec: 0,
    account: { username: "", salt: "", passHash: "", tokenHashes: [] },
    economy: { credits: 20, xp: 0, level: 1 },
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
  };
}

function deepMerge(base, over) {
  if (Array.isArray(base) || Array.isArray(over)) {
    return Array.isArray(over) ? over.slice() : base;
  }
  if (isPlainObject(base) && isPlainObject(over)) {
    const out = {};
    for (const k of Object.keys(base)) {
      out[k] = k in over ? deepMerge(base[k], over[k]) : base[k];
    }
    for (const k of Object.keys(over)) {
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
  return out;
}

export function mergeCareerInto(to, from) {
  for (const k of Object.keys(from || {})) {
    if (k === "mapEscapes" || k === "bossKillsByPreset") {
      const tgt = isPlainObject(to[k]) ? to[k] : {};
      for (const [mk, mv] of Object.entries(from[k] || {})) {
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

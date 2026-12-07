/** ReZE admin authorization. This module has no admin facade or zone-editor dependency. */

import * as reze from "reze";
import * as cfg from "../../core/config.js";
import { tokenizeArgs } from "../../core/utils.js";

let adminSteamIds = new Set();
let usersIniBySteam = new Map(); // UPPER STEAMID -> array of entries { identity, flags, password, noPassCheck, caseSensitive }
let usersIniByIp = new Map();    // ip -> array of entries
let usersIniByName = new Map();  // lower name -> array of entries
let requiredAdminFlag = "e";
let requiredConfigFlag = "h";
let allowLocalHost = false;
let passwordField = "_pw";
let allowNameNoPassword = false; // admin.allow_name_no_password (cached in loadAdminConfig)

/**
 * Only non-privileged VIP/reservation flags may be supplied dynamically (e.g.
 * Free-VIP Happy Hour). Admin/RCON/ban/config flags (`a,c,d,e,f,g,h,i,j,k,l,m,n`)
 * are strictly excluded so a dynamic provider can never escalate to admin.
 */
export const SAFE_DYNAMIC_VIP_FLAGS = "bopqrst";
const SAFE_DYNAMIC_VIP_FLAG_SET = new Set(SAFE_DYNAMIC_VIP_FLAGS);
const dynamicFlagProviders = new Map();

export function filterSafeDynamicFlags(rawFlags) {
  const s = String(rawFlags || "").trim().toLowerCase();
  if (!s) return "";
  let out = "";
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (SAFE_DYNAMIC_VIP_FLAG_SET.has(ch) && !out.includes(ch)) {
      out += ch;
    }
  }
  return out;
}

/**
 * Register a dynamic VIP flag provider `fn(playerId, player) -> string`.
 * Returned flags are strictly filtered to `SAFE_DYNAMIC_VIP_FLAGS`.
 * Returns an idempotent `unregister()` callback.
 */
export function registerDynamicFlagProvider(key, fn) {
  const k = String(key || "").trim();
  if (!k) {
    throw new TypeError("registerDynamicFlagProvider(key, fn) requires a non-empty key");
  }
  if (typeof fn !== "function") {
    throw new TypeError(`registerDynamicFlagProvider('${k}', fn) requires a function`);
  }
  dynamicFlagProviders.set(k, fn);
  return () => {
    if (dynamicFlagProviders.get(k) === fn) {
      dynamicFlagProviders.delete(k);
    }
  };
}

/** Remove a previously registered dynamic VIP flag provider by key. */
export function unregisterDynamicFlagProvider(key) {
  const k = String(key || "").trim();
  return k ? dynamicFlagProviders.delete(k) : false;
}

// ============================================================================
// Admin Authorization & Output Helpers
// ============================================================================

function parseUsersIni(content) {
  if (!content) return;
  const lines = String(content).split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith(";") || line.startsWith("//") || line.startsWith("#")) {
      continue;
    }
    const fields = tokenizeArgs(line);
    if (fields.length < 3) continue;

    const identity = String(fields[0] || "").trim();
    const password = String(fields[1] || "");
    const accessFlags = String(fields[2] || "").trim().toLowerCase();
    const connFlags = String(fields[3] || "").trim().toLowerCase();
    if (!identity || !accessFlags || accessFlags === "z") continue;

    const entry = {
      identity,
      flags: accessFlags,
      password,
      noPassCheck: connFlags.includes("e"),
      caseSensitive: connFlags.includes("k"),
    };

    if (connFlags.includes("c") || /^STEAM_|^VALVE_|^BOT$/i.test(identity)) {
      const key = identity.toUpperCase();
      if (!usersIniBySteam.has(key)) usersIniBySteam.set(key, []);
      usersIniBySteam.get(key).push(entry);
    } else if (connFlags.includes("d") || /^\d{1,3}(?:\.\d{1,3}){3}$/.test(identity)) {
      const key = identity.toLowerCase();
      if (!usersIniByIp.has(key)) usersIniByIp.set(key, []);
      usersIniByIp.get(key).push(entry);
    } else {
      // Plain-name entry: a passwordless ("e" flag) name match is name-spoofable,
      // so it is only honored when explicitly enabled via admin.allow_name_no_password
      if (connFlags.includes("e") && !allowNameNoPassword) {
        reze.server.print(
          `[ReZE Admin] Ignoring passwordless users.ini name entry '${identity}' (set admin.allow_name_no_password=true or use SteamID/password)`
        );
        continue;
      }
      const key = identity.toLowerCase();
      if (!usersIniByName.has(key)) usersIniByName.set(key, []);
      usersIniByName.get(key).push(entry);
    }
  }
}

function loadAdminConfig() {
  const list = cfg.get("admin.steamids", cfg.get("admin.admins", []));
  adminSteamIds = new Set();
  if (Array.isArray(list)) {
    for (const entry of list) {
      const s = String(entry || "").trim().toUpperCase();
      if (s) adminSteamIds.add(s);
    }
  }

  // AMXX reze_shop.sma:216-219 / reze_admin.sma:88: fall back to admin.flag_general
  requiredAdminFlag = String(cfg.get("admin.flag", cfg.get("admin.flag_general", "e")) || "e").trim().toLowerCase();
  requiredConfigFlag = String(cfg.get("admin.config_flag", "h") || "h").trim().toLowerCase();
  // Secure default: loopback clients are NOT admins unless explicitly opted in
  allowLocalHost = cfg.get("admin.allow_local_host", false) === true;
  passwordField = String(cfg.get("admin.password_field", "_pw") || "_pw").trim() || "_pw";
  // Secure default: passwordless users.ini NAME entries are disabled unless opted in
  allowNameNoPassword = cfg.get("admin.allow_name_no_password", false) === true;

  // Parse AMXX-compatible users.ini so admins keep flags in 100% standalone mode.
  // NOTE: addons/reze/configs/users.ini is a SERVER-LOCAL file — it is protected from
  // `scripts/deploy.sh --clean` (rsync protect filter) and must never be committed.
  // Both paths are still read so AMXX-coexistence servers keep working.
  usersIniBySteam = new Map();
  usersIniByIp = new Map();
  usersIniByName = new Map();
  for (const relPath of [
    "addons/amxmodx/configs/users.ini",
    "addons/reze/configs/users.ini",
  ]) {
    if (reze.server.fileExists(relPath)) {
      parseUsersIni(reze.server.readFile(relPath));
    }
  }
}

function flagsMatch(userFlags, reqFlags) {
  if (!userFlags) return false;
  if (userFlags.includes("l")) return true; // RCON super-flag
  const needed = reqFlags || requiredAdminFlag || "e";
  for (let i = 0; i < needed.length; i++) {
    if (userFlags.includes(needed[i])) return true;
  }
  return false;
}

// AMXX users.ini entry vs. live player: identity match + password verification
// (unless the entry carries the "e" no-password flag).
function entryMatchesPlayer(p, entry, isNameEntry = false) {
  if (!entry || !entry.flags) return false;
  if (isNameEntry && entry.caseSensitive && String(p.name || "").trim() !== entry.identity) {
    return false;
  }
  // AMXX "e" flag: no password check — but never for plain-name entries unless
  // admin.allow_name_no_password is enabled (defense-in-depth vs name spoofing)
  if (entry.noPassCheck && !(isNameEntry && !allowNameNoPassword)) return true;
  return (
    entry.password.length > 0 &&
    typeof p.getInfoKey === "function" &&
    p.getInfoKey(passwordField) === entry.password
  );
}

function getUserFlagString(id) {
  const p = reze.players.byId(id);
  if (!p || !p.connected) return "";
  const auth = String(p.authId || "").trim().toUpperCase();
  if (auth && usersIniBySteam.has(auth)) {
    for (const entry of usersIniBySteam.get(auth)) {
      if (entryMatchesPlayer(p, entry)) return entry.flags;
    }
  }
  const ip = String(p.ip || "").split(":")[0].trim().toLowerCase();
  if (ip && usersIniByIp.has(ip)) {
    for (const entry of usersIniByIp.get(ip)) {
      if (entryMatchesPlayer(p, entry)) return entry.flags;
    }
  }
  const nameLower = String(p.name || "").trim().toLowerCase();
  if (nameLower && usersIniByName.has(nameLower)) {
    for (const entry of usersIniByName.get(nameLower)) {
      if (entryMatchesPlayer(p, entry, true)) return entry.flags;
    }
  }
  return "";
}

function getDynamicUserFlagString(id) {
  if (dynamicFlagProviders.size === 0) return "";
  const p = reze.players.byId(id);
  if (!p || !p.connected || p.bot || p.hltv) return "";
  let combined = "";
  for (const [key, provider] of dynamicFlagProviders.entries()) {
    try {
      const filtered = filterSafeDynamicFlags(provider(id, p));
      for (let i = 0; i < filtered.length; i++) {
        if (!combined.includes(filtered[i])) combined += filtered[i];
      }
    } catch (err) {
      reze.server?.error?.(`[ReZE Admin] Dynamic flag provider '${key}' error: ${err}`);
    }
  }
  return combined;
}

/**
 * Return the effective flag string for a connected non-bot, non-HLTV player by
 * combining static `users.ini` flags with allowlisted dynamic VIP flags
 * (`SAFE_DYNAMIC_VIP_FLAGS`). Returns `""` for bots, HLTV, or disconnected slots.
 */
export function getEffectiveUserFlags(id) {
  const p = reze.players.byId(id);
  if (!p || !p.connected || p.bot || p.hltv) return "";
  const base = getUserFlagString(id);
  const dynamic = getDynamicUserFlagString(id);
  if (!dynamic) return base;
  let merged = base;
  for (let i = 0; i < dynamic.length; i++) {
    if (!merged.includes(dynamic[i])) merged += dynamic[i];
  }
  return merged;
}

// AMXX semantics for restricted classes: (get_user_flags(id) & flags) == flags (ALL bits required)
export function hasAllFlags(id, reqFlags) {
  if (id === 0) return true; // Server / RCON console
  if (!reqFlags) return true;
  const p = reze.players.byId(id);
  if (!p || !p.connected || p.bot || p.hltv) return false;
  const auth = String(p.authId || "").trim().toUpperCase();
  if (auth && adminSteamIds.has(auth)) return true;

  const baseFlags = getUserFlagString(id);
  const userFlags = getEffectiveUserFlags(id);
  if (!baseFlags && allowLocalHost) {
    const ip = String(p.ip || "").split(":")[0].trim().toLowerCase();
    if (ip === "127.0.0.1" || ip === "loopback" || ip === "::1") return true;
  }
  if (!userFlags) return false;
  if (userFlags.includes("l")) return true; // RCON super-flag (never granted dynamically)
  const needed = String(reqFlags).toLowerCase();
  for (let i = 0; i < needed.length; i++) {
    if (!userFlags.includes(needed[i])) return false;
  }
  return true;
}

/**
 * Check whether a slot holds admin access.
 *
 * Security guarantee: dynamic VIP flag providers (`SAFE_DYNAMIC_VIP_FLAGS`) are
 * NEVER honored for general admin checks (`reqFlag` omitted/null) even if
 * `admin.flag` is misconfigured to a VIP flag such as `"t"`. Dynamic flags are
 * only evaluated when `reqFlag` is explicitly provided and only for flags inside
 * `SAFE_DYNAMIC_VIP_FLAGS`.
 */
export function isAdmin(id, reqFlag = null) {
  if (id === 0) return true; // Server / RCON console always has full access
  const p = reze.players.byId(id);
  if (!p || !p.connected || p.bot || p.hltv) return false;

  const auth = String(p.authId || "").trim().toUpperCase();
  if (auth && adminSteamIds.has(auth)) return true;

  const explicitFlag = typeof reqFlag === "string" ? reqFlag.trim().toLowerCase() : "";
  const needed = explicitFlag || requiredAdminFlag;
  const baseFlags = getUserFlagString(id);
  if (baseFlags && flagsMatch(baseFlags, needed)) return true;

  if (explicitFlag) {
    const safeReq = filterSafeDynamicFlags(explicitFlag);
    if (safeReq) {
      const dynamicFlags = getDynamicUserFlagString(id);
      if (dynamicFlags && flagsMatch(dynamicFlags, safeReq)) return true;
    }
  }

  if (allowLocalHost) {
    const ip = String(p.ip || "").split(":")[0].trim().toLowerCase();
    if (ip === "127.0.0.1" || ip === "loopback" || ip === "::1") {
      return true;
    }
  }

  return false;
}

let permissionsInitialized = false;

export function initAdminPermissions() {
  if (permissionsInitialized) return;
  permissionsInitialized = true;
  loadAdminConfig();
  cfg.onReload(() => {
    loadAdminConfig();
  });
}

export function getRequiredConfigFlag() {
  return requiredConfigFlag;
}

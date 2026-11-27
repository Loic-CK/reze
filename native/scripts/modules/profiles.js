/**
 * ReZE Native — Player Profiles, Hybrid Account Auth & Auto-Login (`modules/profiles.js`)
 *
 * Native implementation:
 *  - Crash-proof per-player profile store under `addons/reze/data/profiles/`
 *    (atomic writes via `reze.server.writeFileAtomic` with `.bak` rotation,
 *    corrupt-file quarantine + `.bak` recovery on read)
 *  - Unified Schema v1 profile: authIds, account (username/salt/passHash/tokenHashes),
 *    economy (credits/xp/level), rpg allocations, career stats, feats
 *  - Hybrid auto-login on join: `setinfo` token -> authId (Steam/VALVE) -> LAN name fallback
 *  - Legacy `reze.storage` economy migration on first bind of a new profile
 *  - Economy hook integration via `econ_load_pre` / `econ_save_pre`
 *    (registered from `initProfiles()`, which `initEconomy()` calls first)
 *  - Account APIs: register / login / reset password / merge profiles
 *  - Leaderboards, full-server backups, 1 Hz playtime tracking
 *  - Emits `profile_loaded`
 *  - Server commands: `reze_profile_backup`, `reze_profile_resetpass`,
 *    `reze_profile_merge`, `reze_profile_inspect`
 *  - Chat commands: `/register`, `/login`, `/profile [player]`, `/top [metric]`
 */
import * as reze from "reze";
import * as cfg from "../core/config.js";
import * as core from "../core/engine.js";
import * as econ from "./economy.js";

const PROFILES_DIR = "addons/reze/data/profiles";
const INDEX_FILE = "addons/reze/data/profiles/_index.json";
const BACKUPS_ROOT = "addons/reze/data/profiles_backups";
const PROFILE_ID_RE = /^[a-zA-Z0-9_-]{1,64}$/;
const USERNAME_RE = /^[a-zA-Z0-9_.-]{3,24}$/;
const MAX_TOKEN_HASHES = 5;

let initialized = false;

// profileId -> profile object (runtime cache)
const profiles = new Map();
// playerId -> profileId (live slot binding)
const slotToProfile = new Map();
// playerId -> profileId (hand-off to economy disconnect save)
const lastBoundProfile = new Map();
// persisted lookup index ({ byAuthId, byUsername, byTokenHash, byLanName })
let index = { byAuthId: {}, byUsername: {}, byTokenHash: {}, byLanName: {} };
let indexDirty = false;

// ============================================================================
// Small helpers
// ============================================================================

function nowSec() {
  return Math.floor(Date.now() / 1000);
}

function log(msg) {
  reze.server.print(`[ReZE Profiles] ${msg}`);
}

function stripQuotes(s) {
  const t = (s || "").trim();
  if (t.length >= 2 && t.startsWith('"') && t.endsWith('"')) {
    return t.slice(1, -1).trim();
  }
  return t;
}

function normName(name) {
  return String(name || "").trim().toLowerCase();
}

function isPlainObject(v) {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

function isSafeProfileId(id) {
  return typeof id === "string" && PROFILE_ID_RE.test(id);
}

function sanitizeProfileId(raw) {
  const cleaned = String(raw || "").replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 64);
  return cleaned.length > 0 ? cleaned : null;
}

function isValidAuthId(authId) {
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

function autoLoginKey() {
  return String(cfg.get("rpg.identity.auto_login_setinfo_key", "_reze_tok")) || "_reze_tok";
}

function allowLanNameFallback() {
  return Boolean(cfg.get("rpg.identity.allow_lan_name_fallback", true));
}

function minPasswordLen() {
  const v = Math.floor(Number(cfg.get("rpg.identity.min_password_len", 4)));
  return Number.isFinite(v) && v >= 1 ? v : 4;
}

function econVaultName() {
  return String(cfg.get("economy.vault_name", "reze_economy")) || "reze_economy";
}

function profilePath(profileId) {
  return `${PROFILES_DIR}/${profileId}.json`;
}

function unionArrays(a, b) {
  const out = Array.isArray(a) ? a.slice() : [];
  for (const v of Array.isArray(b) ? b : []) {
    if (!out.includes(v)) out.push(v);
  }
  return out;
}

// ============================================================================
// Schema v1
// ============================================================================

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

/** Fill any missing fields of a parsed profile file with Schema v1 defaults. */
function normalizeProfile(raw, profileId) {
  const base = makeDefaultProfile(
    profileId,
    typeof raw.lastName === "string" ? raw.lastName : ""
  );
  const out = deepMerge(base, raw);
  out.profileId = profileId;
  out.schemaVersion = 1;
  return out;
}

// ============================================================================
// Index (_index.json)
// ============================================================================

function loadIndex() {
  const raw = reze.server.readFile(INDEX_FILE);
  if (raw === null) return;
  try {
    const parsed = JSON.parse(raw);
    if (!isPlainObject(parsed)) return;
    index = {
      byAuthId: isPlainObject(parsed.byAuthId) ? parsed.byAuthId : {},
      byUsername: isPlainObject(parsed.byUsername) ? parsed.byUsername : {},
      byTokenHash: isPlainObject(parsed.byTokenHash) ? parsed.byTokenHash : {},
      byLanName: isPlainObject(parsed.byLanName) ? parsed.byLanName : {},
    };
  } catch (err) {
    reze.server.error(`[ReZE Profiles] Corrupt index file; rebuilding (${err})`);
  }
}

function saveIndex() {
  reze.server.writeFileAtomic(INDEX_FILE, JSON.stringify(index, null, 2), true);
  indexDirty = false;
}

function indexProfile(profile) {
  if (!profile || !isSafeProfileId(profile.profileId)) return false;
  const pid = profile.profileId;
  let changed = false;
  for (const a of profile.authIds || []) {
    if (isValidAuthId(a) && index.byAuthId[a] !== pid) {
      index.byAuthId[a] = pid;
      changed = true;
    }
  }
  const uname = normName(profile.account && profile.account.username);
  if (uname && index.byUsername[uname] !== pid) {
    index.byUsername[uname] = pid;
    changed = true;
  }
  for (const t of (profile.account && profile.account.tokenHashes) || []) {
    if (typeof t === "string" && t && index.byTokenHash[t] !== pid) {
      index.byTokenHash[t] = pid;
      changed = true;
    }
  }
  const lan = normName(profile.lanName || "");
  if (lan && index.byLanName[lan] !== pid) {
    index.byLanName[lan] = pid;
    changed = true;
  }
  if (changed) indexDirty = true;
  return changed;
}

/** Scan the profiles dir, rebuild all 4 lookup maps from disk, persist index. */
export function rebuildIndex() {
  index = { byAuthId: {}, byUsername: {}, byTokenHash: {}, byLanName: {} };
  let count = 0;
  const files = reze.server.listDir(PROFILES_DIR) || [];
  for (const f of files) {
    if (!f.endsWith(".json") || f === "_index.json") continue; // skips .bak/.tmp/.corrupt.*
    const pid = f.slice(0, -".json".length);
    if (!isSafeProfileId(pid)) continue;
    const profile = loadProfileFile(pid);
    if (!profile) continue;
    indexProfile(profile);
    count++;
  }
  saveIndex();
  return { count };
}

// ============================================================================
// Crash-proof read & atomic save
// ============================================================================

function loadFromBak(profileId, bakPath, mainPath) {
  const bakRaw = reze.server.readFile(bakPath);
  if (bakRaw === null) return null;
  try {
    const parsed = JSON.parse(bakRaw);
    if (!isPlainObject(parsed)) return null;
    const profile = normalizeProfile(parsed, profileId);
    profiles.set(profileId, profile);
    // restore the main file from the good backup
    reze.server.writeFileAtomic(mainPath, JSON.stringify(profile, null, 2), false);
    indexProfile(profile);
    saveIndex();
    return profile;
  } catch (err) {
    return null;
  }
}

/**
 * Load `${PROFILES_DIR}/${profileId}.json`, recovering from `.bak` when the main
 * file is missing or corrupt (the corrupt raw content is quarantined to
 * `<id>.corrupt.<unixTs>` before recovery is attempted).
 */
export function loadProfileFile(profileId) {
  if (!isSafeProfileId(profileId)) return null;

  const mainPath = profilePath(profileId);
  const bakPath = `${mainPath}.bak`;
  const raw = reze.server.readFile(mainPath);

  if (raw !== null) {
    try {
      const parsed = JSON.parse(raw);
      if (!isPlainObject(parsed)) throw new Error("profile is not a JSON object");
      const profile = normalizeProfile(parsed, profileId);
      profiles.set(profileId, profile);
      return profile;
    } catch (err) {
      reze.server.error(
        `[ReZE Profiles] Corrupt profile ${profileId}.json; attempting .bak recovery (${err})`
      );
      try {
        reze.server.writeFileAtomic(
          `${PROFILES_DIR}/${profileId}.corrupt.${Math.floor(Date.now() / 1000)}`,
          raw,
          false
        );
      } catch (e) {
        /* quarantine is best-effort */
      }
      return loadFromBak(profileId, bakPath, mainPath);
    }
  }

  // Main file missing — fall back to .bak
  return loadFromBak(profileId, bakPath, mainPath);
}

/** Atomic immediate save: updates lastSeenAt, writes profile + index. */
export function saveProfileNow(profile) {
  if (!profile || !isSafeProfileId(profile.profileId)) return false;
  profile.lastSeenAt = nowSec();
  const ok = reze.server.writeFileAtomic(
    profilePath(profile.profileId),
    JSON.stringify(profile, null, 2),
    true
  );
  if (ok) {
    profiles.set(profile.profileId, profile);
    indexProfile(profile);
    if (indexDirty) saveIndex();
  }
  return ok;
}

/** Load from cache/disk, or create + persist a fresh Schema v1 profile. */
export function createOrLoadProfileById(profileId, name = "") {
  if (!isSafeProfileId(profileId)) return null;
  const cached = profiles.get(profileId);
  if (cached) return cached;
  const loaded = loadProfileFile(profileId);
  if (loaded) return loaded;
  const profile = makeDefaultProfile(profileId, name);
  profiles.set(profileId, profile);
  saveProfileNow(profile);
  return profile;
}

/** Resolve a key that may be a profileId, a username, or an authId (no creation). */
function findProfileByKey(key) {
  const k = String(key || "").trim();
  if (!k) return null;
  if (isSafeProfileId(k)) {
    return profiles.get(k) || loadProfileFile(k);
  }
  const byU = index.byUsername[k.toLowerCase()];
  if (byU) return createOrLoadProfileById(byU);
  const byA = index.byAuthId[k];
  if (byA) return createOrLoadProfileById(byA);
  return null;
}

export function deleteProfileById(profileId) {
  if (!isSafeProfileId(profileId)) return false;
  reze.server.deleteFile(profilePath(profileId));
  reze.server.deleteFile(`${profilePath(profileId)}.bak`);
  profiles.delete(profileId);
  for (const id of [...slotToProfile.keys()]) {
    if (slotToProfile.get(id) === profileId) slotToProfile.delete(id);
  }
  for (const id of [...lastBoundProfile.keys()]) {
    if (lastBoundProfile.get(id) === profileId) lastBoundProfile.delete(id);
  }
  for (const map of [index.byAuthId, index.byUsername, index.byTokenHash, index.byLanName]) {
    for (const k of Object.keys(map)) {
      if (map[k] === profileId) delete map[k];
    }
  }
  saveIndex();
  return true;
}

export function flushAllProfiles() {
  let n = 0;
  for (const profile of profiles.values()) {
    if (saveProfileNow(profile)) n++;
  }
  return n;
}

// ============================================================================
// Hybrid auto-login resolution on player join
// ============================================================================

/**
 * Resolve (or create) the profile for a live player:
 *  1. `setinfo` auto-login token hash  2. authId  3. LAN-name fallback  4. new profile
 * Binds the slot, links the current authId, updates lastName, saves if changed,
 * and emits `profile_loaded`. Never persists bots or HLTV.
 */
export function resolvePlayerProfile(p) {
  if (!p || !p.connected || p.bot || p.hltv) return null;

  const boundPid = slotToProfile.get(p.id);
  if (boundPid) {
    const bound = profiles.get(boundPid);
    if (bound) return bound;
    slotToProfile.delete(p.id);
  }

  const autoKey = autoLoginKey();
  const rawTok =
    typeof p.getInfoKey === "function" ? String(p.getInfoKey(autoKey) || "").trim() : "";
  const authId = String(p.authId || "").trim();
  const lanNorm = normName(p.name);

  let profile = null;

  // 1. Auto-login token from setinfo
  if (rawTok) {
    const tokHash = reze.server.sha256(rawTok);
    const pid = index.byTokenHash[tokHash];
    if (pid) profile = createOrLoadProfileById(pid, p.name);
  }

  // 2. Steam/VALVE authId
  if (!profile && isValidAuthId(authId)) {
    const pid = index.byAuthId[authId];
    if (pid) profile = createOrLoadProfileById(pid, p.name);
  }

  // 3. LAN name fallback
  if (!profile && allowLanNameFallback() && lanNorm) {
    const pid = index.byLanName[lanNorm];
    if (pid) profile = createOrLoadProfileById(pid, p.name);
  }

  // 4. Brand-new profile: migrate any higher legacy economy values, bind authId/lanName
  if (!profile) {
    let profileId = null;
    if (isValidAuthId(authId)) {
      profileId = sanitizeProfileId(authId.toLowerCase());
    }
    if (!profileId) {
      profileId = `lan_${reze.server.sha256(`${lanNorm}:${p.ip || ""}:${Date.now()}`).slice(0, 24)}`;
    }
    if (profiles.has(profileId) || reze.server.fileExists(profilePath(profileId))) {
      let n = 2;
      while (profiles.has(`${profileId}_${n}`) || reze.server.fileExists(profilePath(`${profileId}_${n}`))) {
        n++;
      }
      profileId = `${profileId}_${n}`;
    }

    profile = makeDefaultProfile(profileId, p.name);

    if (isValidAuthId(authId)) {
      const saved = reze.storage.load(econVaultName(), authId);
      if (saved && typeof saved === "object") {
        if (typeof saved.credits === "number" && Number.isFinite(saved.credits)) {
          profile.economy.credits = Math.max(profile.economy.credits, Math.floor(saved.credits));
        }
        if (typeof saved.xp === "number" && Number.isFinite(saved.xp)) {
          profile.economy.xp = Math.max(profile.economy.xp, Math.floor(saved.xp));
        }
        if (typeof saved.level === "number" && Number.isFinite(saved.level)) {
          profile.economy.level = Math.max(profile.economy.level, Math.floor(saved.level));
        }
      }
      profile.authIds.push(authId);
    }
    if (allowLanNameFallback() && lanNorm) {
      profile.lanName = lanNorm;
    }
    profiles.set(profileId, profile);
    saveProfileNow(profile);
  }

  // Link the current identity onto the resolved profile (ReUnion ID updates stay linked)
  let changed = false;
  if (isValidAuthId(authId) && !profile.authIds.includes(authId)) {
    profile.authIds.push(authId);
    changed = true;
  }
  if (p.name && p.name !== profile.lastName) {
    profile.lastName = p.name;
    changed = true;
  }
  if (changed) saveProfileNow(profile);

  slotToProfile.set(p.id, profile.profileId);
  core.emit("profile_loaded", { playerId: p.id, profileId: profile.profileId });
  return profile;
}

/** Profile bound to a live player slot (resolving on demand), or null. */
export function getProfileForPlayerId(playerId) {
  const pid = slotToProfile.get(playerId);
  if (pid && profiles.get(pid)) return profiles.get(pid);
  const p = reze.players.byId(playerId);
  if (!p || !p.connected || p.bot || p.hltv) return null;
  return resolvePlayerProfile(p);
}

export { getProfileForPlayerId as getProfile };

/** Load a profile by id from cache/disk (no creation), or null. */
export function getProfileById(profileId) {
  return isSafeProfileId(profileId) ? profiles.get(profileId) || loadProfileFile(profileId) : null;
}

/**
 * Test helper: bind a profileId to a player slot (pass null/"" to unbind).
 * Returns the previously bound profileId (or null).
 */
export function bindProfileForTest(playerId, profileId) {
  const prev = slotToProfile.get(playerId) || null;
  if (profileId === null || profileId === undefined || profileId === "") {
    slotToProfile.delete(playerId);
  } else {
    slotToProfile.set(playerId, profileId);
  }
  return prev;
}

// ============================================================================
// Hybrid account auth APIs
// ============================================================================

/**
 * Core offline-capable account registration: validates username/password,
 * salts + hashes the password (2000 iterations), mints an auto-login token,
 * updates the index and saves the profile. Returns the raw token so a live
 * client can be sent `setinfo` by the caller. Works without a CS client.
 */
export function registerProfileAccount(profileId, username, password) {
  if (!isSafeProfileId(profileId)) return { ok: false, reason: "invalid profileId" };
  const profile = createOrLoadProfileById(profileId);
  if (!profile) return { ok: false, reason: "profile not found" };

  const uname = String(username || "").trim();
  if (!USERNAME_RE.test(uname)) {
    return { ok: false, reason: "username must be 3-24 chars of [a-zA-Z0-9_.-]" };
  }
  const lower = uname.toLowerCase();
  const claimedBy = index.byUsername[lower];
  if (claimedBy && claimedBy !== profile.profileId) {
    return { ok: false, reason: "username already taken" };
  }

  const pass = String(password || "");
  const minLen = minPasswordLen();
  if (pass.length < minLen) {
    return { ok: false, reason: `password too short (min ${minLen} chars)` };
  }

  const salt = reze.server.sha256(`${profile.profileId}:${Date.now()}:${Math.random()}`).slice(0, 16);
  const passHash = reze.server.hashPassword(pass, salt, 2000);
  const rawTok = reze.server.sha256(`${uname}:${Date.now()}:${Math.random()}`).slice(0, 24);
  const tokHash = reze.server.sha256(rawTok);

  // release the previous username binding if this profile renames its account
  const prevUname = normName(profile.account.username);
  if (prevUname && prevUname !== lower && index.byUsername[prevUname] === profile.profileId) {
    delete index.byUsername[prevUname];
    indexDirty = true;
  }

  profile.account.username = uname;
  profile.account.salt = salt;
  profile.account.passHash = passHash;
  profile.account.tokenHashes = [tokHash, ...(profile.account.tokenHashes || [])].slice(
    0,
    MAX_TOKEN_HASHES
  );

  index.byUsername[lower] = profile.profileId;
  index.byTokenHash[tokHash] = profile.profileId;
  indexDirty = true;
  saveProfileNow(profile);
  return { ok: true, reason: "registered", profile, rawTok };
}

/** Core offline-capable login verification: username lookup + salted hash check. */
export function verifyAccountLogin(username, password) {
  const uname = String(username || "").trim();
  const lower = uname.toLowerCase();
  if (!USERNAME_RE.test(uname)) return { ok: false, reason: "invalid username" };
  const pid = index.byUsername[lower];
  if (!pid) return { ok: false, reason: "account not found" };
  const profile = profiles.get(pid) || loadProfileFile(pid);
  if (!profile) return { ok: false, reason: "account not found" };
  if (!profile.account.username || !profile.account.salt || !profile.account.passHash) {
    return { ok: false, reason: "account has no password set" };
  }
  const check = reze.server.hashPassword(String(password || ""), profile.account.salt, 2000);
  if (check !== profile.account.passHash) return { ok: false, reason: "wrong password" };
  return { ok: true, reason: "verified", profile };
}

export function registerAccount(playerId, username, password) {
  const p = reze.players.byId(playerId);
  if (!p || !p.connected || p.bot || p.hltv) return { ok: false, reason: "no connected player" };
  const profile = resolvePlayerProfile(p);
  if (!profile) return { ok: false, reason: "no profile bound" };

  const r = registerProfileAccount(profile.profileId, username, password);
  if (!r.ok) return { ok: false, reason: r.reason };

  if (p.connected && !p.bot && typeof p.clientCommand === "function") {
    p.clientCommand(`setinfo "${autoLoginKey()}" "${r.rawTok}"`);
  }
  return { ok: true, reason: "registered" };
}

export function loginAccount(playerId, username, password) {
  const p = reze.players.byId(playerId);
  if (!p || !p.connected || p.bot || p.hltv) return { ok: false, reason: "no connected player" };

  const v = verifyAccountLogin(username, password);
  if (!v.ok) return { ok: false, reason: v.reason };
  const profile = v.profile;
  const lower = String(username || "").trim().toLowerCase();

  // bind this slot to the account's profile
  slotToProfile.set(playerId, profile.profileId);

  const authId = String(p.authId || "").trim();
  let changed = false;
  if (isValidAuthId(authId) && !profile.authIds.includes(authId)) {
    profile.authIds.push(authId);
    changed = true;
  }
  if (p.name && p.name !== profile.lastName) {
    profile.lastName = p.name;
    changed = true;
  }

  // mint a fresh auto-login token and send it to the client
  const rawTok = reze.server.sha256(`${lower}:${Date.now()}:${Math.random()}`).slice(0, 24);
  const tokHash = reze.server.sha256(rawTok);
  profile.account.tokenHashes = [tokHash, ...(profile.account.tokenHashes || [])].slice(
    0,
    MAX_TOKEN_HASHES
  );
  index.byTokenHash[tokHash] = profile.profileId;
  indexDirty = true;
  changed = true;

  if (changed) saveProfileNow(profile);
  if (typeof p.clientCommand === "function") {
    p.clientCommand(`setinfo "${autoLoginKey()}" "${rawTok}"`);
  }

  // economy immediately reloads credits/xp/level from the newly bound profile
  econ.reloadPlayerFromStorage(playerId);
  core.emit("profile_loaded", { playerId, profileId: profile.profileId });
  return { ok: true, reason: "logged in", profile };
}

export function resetPassword(username, newPassword) {
  const lower = String(username || "").trim().toLowerCase();
  if (!USERNAME_RE.test(lower)) return { ok: false, reason: "invalid username" };
  const pid = index.byUsername[lower];
  if (!pid) return { ok: false, reason: "account not found" };
  const profile = profiles.get(pid) || loadProfileFile(pid);
  if (!profile || !profile.account.username) return { ok: false, reason: "account not found" };

  const pass = String(newPassword || "");
  const minLen = minPasswordLen();
  if (pass.length < minLen) {
    return { ok: false, reason: `password too short (min ${minLen} chars)` };
  }

  const salt = reze.server.sha256(`${pid}:${Date.now()}:${Math.random()}`).slice(0, 16);
  profile.account.salt = salt;
  profile.account.passHash = reze.server.hashPassword(pass, salt, 2000);
  // invalidate all outstanding auto-login tokens
  for (const t of profile.account.tokenHashes || []) {
    if (index.byTokenHash[t] === pid) {
      delete index.byTokenHash[t];
      indexDirty = true;
    }
  }
  profile.account.tokenHashes = [];
  saveProfileNow(profile);
  return { ok: true, reason: "password reset" };
}

function mergeCareerInto(to, from) {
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

/** Merge `fromKey` (profileId | username | authId) into `toKey`, then delete the source. */
export function mergeProfiles(fromKey, toKey) {
  const from = findProfileByKey(fromKey);
  const to = findProfileByKey(toKey);
  if (!from) return { ok: false, reason: `source '${fromKey}' not found` };
  if (!to) return { ok: false, reason: `target '${toKey}' not found` };
  if (from.profileId === to.profileId) {
    return { ok: false, reason: "source and target are the same profile" };
  }

  to.economy.xp = Math.max(Number(to.economy.xp) || 0, Number(from.economy.xp) || 0);
  to.economy.level = Math.max(Number(to.economy.level) || 1, Number(from.economy.level) || 1);
  to.economy.credits = (Number(to.economy.credits) || 0) + (Number(from.economy.credits) || 0);

  to.rpg.humanAllocated = unionArrays(to.rpg.humanAllocated, from.rpg.humanAllocated);
  to.rpg.zombieAllocated = unionArrays(to.rpg.zombieAllocated, from.rpg.zombieAllocated);
  to.rpg.bonusHumanSp = Math.max(Number(to.rpg.bonusHumanSp) || 0, Number(from.rpg.bonusHumanSp) || 0);
  to.rpg.bonusZombieSp = Math.max(Number(to.rpg.bonusZombieSp) || 0, Number(from.rpg.bonusZombieSp) || 0);

  to.featsUnlocked = unionArrays(to.featsUnlocked, from.featsUnlocked);
  mergeCareerInto(to.career, from.career);

  for (const a of from.authIds || []) {
    if (!to.authIds.includes(a)) {
      to.authIds.push(a);
      if (isValidAuthId(a)) {
        index.byAuthId[a] = to.profileId;
        indexDirty = true;
      }
    }
  }

  // transfer the account only if the target has none
  if (!to.account.username && from.account.username) {
    to.account = {
      username: from.account.username,
      salt: from.account.salt,
      passHash: from.account.passHash,
      tokenHashes: (from.account.tokenHashes || []).slice(),
    };
    index.byUsername[normName(from.account.username)] = to.profileId;
    for (const t of from.account.tokenHashes || []) index.byTokenHash[t] = to.profileId;
    indexDirty = true;
  }

  if (!to.lanName && from.lanName) {
    to.lanName = from.lanName;
    index.byLanName[normName(from.lanName)] = to.profileId;
    indexDirty = true;
  }

  // Collect live slots bound to the source profile BEFORE deleting it so they
  // can be re-bound to the target (deleteProfileById unbinds them)
  const fromSlots = [];
  for (const [id, pid] of slotToProfile.entries()) {
    if (pid === from.profileId) fromSlots.push(id);
  }

  saveProfileNow(to);
  deleteProfileById(from.profileId);

  // Re-bind the merged slots to the target profile and reload their economy
  // records so credits/xp/level immediately reflect the target profile
  for (const id of fromSlots) {
    slotToProfile.set(id, to.profileId);
    econ.reloadPlayerFromStorage(id);
  }
  return { ok: true, reason: "merged", targetProfileId: to.profileId };
}

// ============================================================================
// Backups & leaderboards
// ============================================================================

/** Snapshot every profile file into `profiles_backups/<YYYYMMDD_HHMMSS>/`. */
export function backupAllProfiles() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
  const backupDir = `${BACKUPS_ROOT}/${stamp}`;
  const files = reze.server.listDir(PROFILES_DIR) || [];
  let count = 0;
  let failed = 0;
  for (const f of files) {
    if (!f.endsWith(".json") || f === "_index.json") continue;
    const raw = reze.server.readFile(`${PROFILES_DIR}/${f}`);
    if (raw === null) continue;
    if (reze.server.writeFileAtomic(`${backupDir}/${f}`, raw, false)) count++;
    else failed++;
  }
  return { ok: failed === 0, count, backupDir };
}

const LEADERBOARD_METRICS = {
  level: "level",
  xp: "xp",
  escapes: "escapes",
  infects: "infects",
  bosses: "bossKills",
  bossKills: "bossKills",
  damage: "totalDamage",
};

export function getLeaderboard(metric = "level", limit = 10) {
  const key = LEADERBOARD_METRICS[String(metric || "").toLowerCase()] || "level";
  if (profiles.size === 0) {
    const files = reze.server.listDir(PROFILES_DIR) || [];
    for (const f of files) {
      if (!f.endsWith(".json") || f === "_index.json") continue;
      const pid = f.slice(0, -".json".length);
      if (!isSafeProfileId(pid)) continue;
      loadProfileFile(pid);
    }
  }
  const entries = [];
  for (const profile of profiles.values()) {
    if (!profile) continue;
    entries.push({
      profileId: profile.profileId,
      name: profile.lastName || profile.profileId,
      level: Number(profile.economy && profile.economy.level) || 1,
      xp: Number(profile.economy && profile.economy.xp) || 0,
      escapes: Number(profile.career && profile.career.escapes) || 0,
      infects: Number(profile.career && profile.career.infects) || 0,
      bossKills: Number(profile.career && profile.career.bossKills) || 0,
      totalDamage: Number(profile.career && profile.career.totalDamage) || 0,
    });
  }
  entries.sort((a, b) => (b[key] || 0) - (a[key] || 0) || b.xp - a.xp || a.name.localeCompare(b.name));
  return entries.slice(0, Math.max(1, Math.floor(Number(limit) || 10)));
}

export function isProfileLocked(profile) {
  return Boolean(profile && profile.account && profile.account.username && profile.account.passHash);
}

// ============================================================================
// Chat / server command surface
// ============================================================================

function findPlayerByArg(arg) {
  const q = stripQuotes(String(arg || "")).trim().toLowerCase();
  if (!q) return null;
  const all = reze.players.all().filter((pl) => pl.connected && !pl.hltv);
  if (q.startsWith("#")) {
    const uid = Number(q.slice(1));
    return all.find((pl) => pl.userId === uid) || null;
  }
  if (/^\d+$/.test(q)) {
    const slot = Number(q);
    return all.find((pl) => pl.id === slot) || null;
  }
  return (
    all.find((pl) => String(pl.name || "").toLowerCase() === q) ||
    all.find((pl) => String(pl.name || "").toLowerCase().includes(q)) ||
    null
  );
}

function cmdChatRegister(p, args) {
  if (args.length < 2) {
    p.chat("^4[ReZE]^1 Usage: /register <user> <pass>");
    return;
  }
  const r = registerAccount(p.id, args[0], args.slice(1).join(" "));
  p.chat(
    r.ok
      ? `^4[ReZE]^1 Account ^3${args[0]}^1 registered. Auto-login token set.`
      : `^4[ReZE]^1 Register failed: ^3${r.reason}^1`
  );
}

function cmdChatLogin(p, args) {
  if (args.length < 2) {
    p.chat("^4[ReZE]^1 Usage: /login <user> <pass>");
    return;
  }
  const r = loginAccount(p.id, args[0], args.slice(1).join(" "));
  p.chat(
    r.ok
      ? `^4[ReZE]^1 Logged in as ^3${args[0]}^1 — profile loaded.`
      : `^4[ReZE]^1 Login failed: ^3${r.reason}^1`
  );
}

function printProfileSummary(p, target) {
  const profile = getProfileForPlayerId(target.id);
  if (!profile) {
    p.chat("^4[ReZE]^1 No profile bound for that player.");
    return;
  }
  const eco = profile.economy || {};
  const rpg = profile.rpg || {};
  const career = profile.career || {};
  const secs = Math.floor(Number(profile.playtimeSec) || 0);
  const playtime = `${Math.floor(secs / 3600)}h ${Math.floor((secs % 3600) / 60)}m ${secs % 60}s`;
  const locked = isProfileLocked(profile);
  const acc = locked ? `locked (${profile.account.username})` : "unlocked";
  p.chat(`^4[ReZE]^1 Profile ^3${profile.lastName}^1 [${profile.profileId}]`);
  p.chat(
    `^1 Level ^4${eco.level ?? 1}^1 | XP ^4${eco.xp ?? 0}^1 | AP ^4${eco.credits ?? 0}^1 | Playtime ^4${playtime}^1`
  );
  p.chat(
    `^1 Account: ^3${acc}^1 | SP human ^4${rpg.bonusHumanSp ?? 0}^1 (${(rpg.humanAllocated || []).length} nodes) | zombie ^4${rpg.bonusZombieSp ?? 0}^1 (${(rpg.zombieAllocated || []).length} nodes)`
  );
  p.chat(
    `^1 Career: escapes ^4${career.escapes ?? 0}^1 | kills ^4${career.kills ?? 0}^1 (HS ^4${career.headshots ?? 0}^1) | assists ^4${career.assists ?? 0}^1 | infects ^4${career.infects ?? 0}^1 (best ^4${career.bestRoundInfects ?? 0}^1) | bosses ^4${career.bossKills ?? 0}^1 | dmg ^4${career.totalDamage ?? 0}^1 | feats ^4${(profile.featsUnlocked || []).length}^1`
  );
}

function cmdChatTop(p, args) {
  const metric = (args[0] || "level").toLowerCase();
  const lb = getLeaderboard(metric, 5);
  if (lb.length === 0) {
    p.chat("^4[ReZE]^1 No profiles yet.");
    return;
  }
  p.chat(`^4[ReZE]^1 Top 5 by ^3${metric}^1:`);
  lb.forEach((e, i) => {
    const val =
      metric === "escapes"
        ? e.escapes
        : metric === "infects"
          ? e.infects
          : metric === "bosses"
            ? e.bossKills
            : metric === "damage"
              ? e.totalDamage
              : metric === "xp"
                ? e.xp
                : e.level;
    p.chat(`^3 ${i + 1}.^1 ${e.name} — ^4${val}^1 (Lv ${e.level}, ${e.xp} XP)`);
  });
}

// ============================================================================
// Init
// ============================================================================

export function initProfiles() {
  if (initialized) return;
  initialized = true;

  loadIndex();
  rebuildIndex();

  // --- Economy hook integration (registered before initEconomy's own listeners) ---
  core.on("econ_load_pre", (ev) => {
    const p = reze.players.byId(ev.playerId);
    if (!p || p.bot || p.hltv) return; // skip bots / HLTV
    const profile = resolvePlayerProfile(p);
    if (!profile) return;
    ev.credits = profile.economy.credits;
    ev.xp = profile.economy.xp;
    ev.cancel();
  });

  core.on("econ_save_pre", (ev) => {
    let profile = null;
    // 1) live slot binding
    const pid = slotToProfile.get(ev.playerId);
    if (pid) profile = profiles.get(pid) || null;
    // 2) hand-off from player_disconnect: the slot binding is already removed,
    //    but the last bound profile still receives this final save exactly once
    if (!profile) {
      const lastPid = lastBoundProfile.get(ev.playerId);
      if (lastPid) {
        profile = profiles.get(lastPid) || loadProfileFile(lastPid);
        lastBoundProfile.delete(ev.playerId);
      }
    }
    // 3) fall back to resolving a live player
    if (!profile) {
      const p = reze.players.byId(ev.playerId);
      if (!p || !p.connected || p.bot || p.hltv) return; // skip bots / HLTV
      profile = resolvePlayerProfile(p);
    }
    if (!profile) return;
    profile.economy = {
      credits: Math.floor(Number(ev.credits) || 0),
      xp: Math.floor(Number(ev.xp) || 0),
      level: Math.max(1, Math.floor(Number(ev.level) || 1)),
    };
    saveProfileNow(profile);
    ev.cancel();
  });

  // --- Join / leave lifecycle ---
  reze.on("player_putinserver", (p) => {
    lastBoundProfile.delete(p.id);
    resolvePlayerProfile(p);
  });

  reze.on("player_disconnect", (ev) => {
    const pid = slotToProfile.get(ev.playerId);
    if (!pid) return;
    const profile = profiles.get(pid);
    if (profile) saveProfileNow(profile);
    lastBoundProfile.set(ev.playerId, pid);
    slotToProfile.delete(ev.playerId);
  });

  reze.on("map_end", () => {
    flushAllProfiles();
  });

  reze.on("before_reload", () => {
    flushAllProfiles();
  });

  // 1 Hz playtime for active connected real players + periodic flush
  let tickCount = 0;
  core.on("tick_1hz", () => {
    tickCount++;
    for (const p of reze.players.all()) {
      if (!p || !p.connected || p.bot || p.hltv) continue;
      const pid = slotToProfile.get(p.id);
      const profile = pid ? profiles.get(pid) : null;
      if (profile) profile.playtimeSec = (profile.playtimeSec || 0) + 1;
    }
    if (tickCount % 60 === 0) flushAllProfiles();
  });

  // --- Server / RCON console commands ---
  reze.registerCommand("reze_profile_backup", () => {
    const r = backupAllProfiles();
    log(`backup ${r.ok ? "ok" : "empty/failed"}: ${r.count} profile(s) -> ${r.backupDir}`);
  });
  reze.registerCommand("reze_profile_resetpass", (args) => {
    const r = resetPassword(args[0] || "", args.slice(1).join(" "));
    log(`resetpass '${args[0] || ""}': ${r.ok ? "ok" : `failed (${r.reason})`}`);
  });
  reze.registerCommand("reze_profile_merge", (args) => {
    const r = mergeProfiles(args[0] || "", args[1] || "");
    log(
      `merge '${args[0] || ""}' -> '${args[1] || ""}': ${r.ok ? `ok (${r.targetProfileId})` : `failed (${r.reason})`}`
    );
  });
  reze.registerCommand("reze_profile_inspect", (args) => {
    const profile = findProfileByKey(args[0] || "");
    if (!profile) {
      log(`inspect '${args[0] || ""}': not found`);
      return;
    }
    reze.server.print(JSON.stringify(profile, null, 2));
  });

  // --- Chat commands ---
  reze.on("client_command", (ev) => {
    const p = ev.player;
    if (!p || !p.connected || p.bot || p.hltv) return;
    const cmd = (ev.command || "").toLowerCase();
    if (cmd !== "say" && cmd !== "say_team") return;
    const text = stripQuotes(String(ev.args || "")).trim();
    if (!text.startsWith("/") && !text.startsWith("!")) return;
    const parts = text.slice(1).split(/\s+/).filter(Boolean);
    const name = (parts[0] || "").toLowerCase();
    if (name !== "register" && name !== "login" && name !== "profile" && name !== "top") return;
    ev.cancel();
    const args = parts.slice(1);
    if (name === "register") {
      cmdChatRegister(p, args);
    } else if (name === "login") {
      cmdChatLogin(p, args);
    } else if (name === "profile") {
      const target = args.length > 0 ? findPlayerByArg(args[0]) : p;
      if (!target) {
        p.chat(`^4[ReZE]^1 Player '${args[0]}' not found.`);
        return;
      }
      printProfileSummary(p, target);
    } else if (name === "top") {
      cmdChatTop(p, args);
    }
  });
}

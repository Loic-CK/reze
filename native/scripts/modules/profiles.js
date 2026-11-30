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

// Dirty tracking: profileIds with unsaved in-memory mutations (H3)
const dirtyProfiles = new Set();
// In-memory leaderboard index (profileId -> stats entry), fed on load/save/rebuild (H4)
const leaderboardIndex = new Map();
// 15 s TTL cache for getLeaderboard results (invalidated on save/delete)
let leaderboardCache = null;
const LEADERBOARD_CACHE_TTL_MS = 15000;
// Cap for the offline profile LRU cache (`profiles` Map, insertion order = LRU order)
const MAX_CACHED_PROFILES = 128;
let evictingProfiles = false;
// Per-slot/per-IP login attempt rate limiting (M5): key -> { fails, lockedUntil }
const loginAttempts = new Map();
const LOGIN_MAX_FAILS = 5;
const LOGIN_LOCK_SEC = 30;
let randomHexCounter = 0;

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

/**
 * CSPRNG hex string: `bytes` random bytes -> `2 * bytes` hex chars (M2).
 * Uses the native `reze.server.randomHex` binding when the binary provides it;
 * falls back to sha256 over high-entropy input so older binaries and test
 * harnesses still mint unique tokens cleanly.
 */
function randomHex(bytes = 16) {
  const n = Math.max(1, Math.floor(Number(bytes) || 16));
  if (typeof reze.server.randomHex === "function") {
    return String(reze.server.randomHex(n)).slice(0, n * 2);
  }
  randomHexCounter++;
  return reze.server
    .sha256(`${Date.now()}:${randomHexCounter}:${Math.random()}:${Math.random()}:${n}`)
    .slice(0, n * 2);
}

// --- Per-slot/per-IP login rate limiting (M5: 5 fails -> 30 s cooldown) ---

function loginRateKey(playerId, ip) {
  return `${playerId}|${String(ip || "").split(":")[0]}`;
}

function loginLockRemaining(key) {
  const rec = loginAttempts.get(key);
  if (!rec) return 0;
  const left = rec.lockedUntil - nowSec();
  return left > 0 ? left : 0;
}

function recordLoginFailure(key) {
  const now = nowSec();
  let rec = loginAttempts.get(key);
  if (!rec || rec.lockedUntil <= now) rec = { fails: 0, lockedUntil: 0 };
  rec.fails += 1;
  if (rec.fails >= LOGIN_MAX_FAILS) {
    rec.lockedUntil = now + LOGIN_LOCK_SEC;
    rec.fails = 0;
  }
  loginAttempts.set(key, rec);
}

function autoLoginKey() {
  return String(cfg.get("rpg.identity.auto_login_setinfo_key", "_reze_tok")) || "_reze_tok";
}

function allowLanNameFallback() {
  return Boolean(cfg.get("rpg.identity.allow_lan_name_fallback", true));
}

function minPasswordLen() {
  // Hard floor of 6: even a misconfigured (or invalid/NaN) value can never
  // weaken password requirements below 6 characters.
  const v = Math.floor(Number(cfg.get("rpg.identity.min_password_len", 6)));
  return Number.isFinite(v) ? Math.max(6, v) : 6;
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
  leaderboardIndex.clear();
  let count = 0;
  const files = reze.server.listDir(PROFILES_DIR) || [];
  for (const f of files) {
    if (!f.endsWith(".json") || f === "_index.json") continue; // skips .bak/.tmp/.corrupt.*
    const pid = f.slice(0, -".json".length);
    if (!isSafeProfileId(pid)) continue;
    // Peek from disk WITHOUT pinning cold offline profiles in the `profiles` LRU cache
    const profile = loadProfileFile(pid, false);
    if (!profile) continue;
    indexProfile(profile);
    count++;
  }
  // keep already-cached (live) profiles in the leaderboard index as well
  for (const cached of profiles.values()) indexLeaderboardEntry(cached);
  saveIndex();
  leaderboardCache = null;
  return { count };
}

// ============================================================================
// Dirty tracking, leaderboard index & LRU cache management (H3/H4)
// ============================================================================

/** Mark a profile as having unsaved in-memory mutations (flushed by flushAllProfiles). */
export function markDirty(profileId) {
  if (isSafeProfileId(profileId)) dirtyProfiles.add(profileId);
}

/** Refresh the in-memory leaderboard entry for a profile. */
function indexLeaderboardEntry(profile) {
  if (!profile || !isSafeProfileId(profile.profileId)) return;
  leaderboardIndex.set(profile.profileId, {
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

/** Cache read with LRU touch (delete + re-insert => most-recently-used). */
function getCachedProfile(profileId) {
  const p = profiles.get(profileId);
  if (p) {
    profiles.delete(profileId);
    profiles.set(profileId, p);
  }
  return p;
}

/** Cache write (also an LRU touch) + enforce the offline-profile cap. */
function cacheProfile(profileId, profile) {
  if (profiles.has(profileId)) profiles.delete(profileId);
  profiles.set(profileId, profile);
  evictColdProfiles();
}

/**
 * Evict oldest cache entries once `profiles` exceeds MAX_CACHED_PROFILES.
 * Live slot bindings (slotToProfile / lastBoundProfile) are never evicted;
 * dirty evictees are persisted first via saveProfileNow.
 */
function evictColdProfiles() {
  if (evictingProfiles || profiles.size <= MAX_CACHED_PROFILES) return;
  evictingProfiles = true;
  try {
    const pinned = new Set([...slotToProfile.values(), ...lastBoundProfile.values()]);
    for (const [pid, prof] of profiles) {
      if (profiles.size <= MAX_CACHED_PROFILES) break;
      if (pinned.has(pid)) continue;
      if (dirtyProfiles.has(pid)) {
        saveProfileNow(prof); // persists + clears the dirty flag on success
        if (dirtyProfiles.has(pid)) continue; // save failed — keep it cached
      }
      profiles.delete(pid);
    }
  } finally {
    evictingProfiles = false;
  }
}

// ============================================================================
// Crash-proof read & atomic save
// ============================================================================

function loadFromBak(profileId, bakPath, mainPath, pinCache = true) {
  const bakRaw = reze.server.readFile(bakPath);
  if (bakRaw === null) return null;
  try {
    const parsed = JSON.parse(bakRaw);
    if (!isPlainObject(parsed)) return null;
    const profile = normalizeProfile(parsed, profileId);
    if (pinCache) cacheProfile(profileId, profile);
    // restore the main file from the good backup
    reze.server.writeFileAtomic(mainPath, JSON.stringify(profile, null, 2), false);
    indexProfile(profile);
    indexLeaderboardEntry(profile);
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
export function loadProfileFile(profileId, pinCache = true) {
  if (!isSafeProfileId(profileId)) return null;

  const mainPath = profilePath(profileId);
  const bakPath = `${mainPath}.bak`;
  const raw = reze.server.readFile(mainPath);

  if (raw !== null) {
    try {
      const parsed = JSON.parse(raw);
      if (!isPlainObject(parsed)) throw new Error("profile is not a JSON object");
      const profile = normalizeProfile(parsed, profileId);
      if (pinCache) cacheProfile(profileId, profile);
      indexLeaderboardEntry(profile);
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
      return loadFromBak(profileId, bakPath, mainPath, pinCache);
    }
  }

  // Main file missing — fall back to .bak
  return loadFromBak(profileId, bakPath, mainPath, pinCache);
}

/** Atomic immediate save: updates lastSeenAt, writes profile + index, clears dirty flag. */
export function saveProfileNow(profile) {
  if (!profile || !isSafeProfileId(profile.profileId)) return false;
  profile.lastSeenAt = nowSec();
  const ok = reze.server.writeFileAtomic(
    profilePath(profile.profileId),
    JSON.stringify(profile, null, 2),
    true
  );
  if (ok) {
    cacheProfile(profile.profileId, profile);
    indexProfile(profile);
    indexLeaderboardEntry(profile);
    dirtyProfiles.delete(profile.profileId);
    leaderboardCache = null;
    if (indexDirty) saveIndex();
  }
  return ok;
}

/** Load from cache/disk, or create + persist a fresh Schema v1 profile. */
export function createOrLoadProfileById(profileId, name = "") {
  if (!isSafeProfileId(profileId)) return null;
  const cached = getCachedProfile(profileId);
  if (cached) return cached;
  const loaded = loadProfileFile(profileId);
  if (loaded) return loaded;
  const profile = makeDefaultProfile(profileId, name);
  cacheProfile(profileId, profile);
  saveProfileNow(profile);
  return profile;
}

/** Resolve a key that may be a profileId, a username, or an authId (no creation). */
function findProfileByKey(key) {
  const k = String(key || "").trim();
  if (!k) return null;
  if (isSafeProfileId(k)) {
    return getCachedProfile(k) || loadProfileFile(k);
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
  dirtyProfiles.delete(profileId);
  leaderboardIndex.delete(profileId);
  leaderboardCache = null;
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

/**
 * Persist dirty profiles. `maxBatch > 0` bounds how many profiles this call
 * saves (used by the 1 Hz ticker); `maxBatch = 0` flushes everything dirty
 * (map_end / before_reload). Returns the number of profiles actually written.
 */
export function flushAllProfiles(maxBatch = 0) {
  let n = 0;
  const limit = Math.floor(Number(maxBatch) || 0);
  const dirty = [...dirtyProfiles];
  const batch = limit > 0 ? dirty.slice(0, limit) : dirty;
  for (const pid of batch) {
    const profile = getCachedProfile(pid);
    if (!profile) {
      dirtyProfiles.delete(pid);
      continue;
    }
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
    const bound = getCachedProfile(boundPid);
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

  // 3. LAN name fallback — ONLY for clients without a valid Steam/VALVE authId,
  //    so authenticated players never inherit or link onto another user's LAN profile
  if (!profile && !isValidAuthId(authId) && allowLanNameFallback() && lanNorm) {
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
      // deterministic LAN fallback id (no Date.now()): same name+ip => same profile
      profileId = `lan_${reze.server.sha256(`${lanNorm}:${p.ip || ""}`).slice(0, 12)}`;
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
    cacheProfile(profileId, profile);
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

/** Return an already-loaded profile for a slot without disk I/O or creation. */
export function getLoadedProfile(playerId) {
  const pid = slotToProfile.get(playerId);
  return pid ? getCachedProfile(pid) : null;
}

/** Profile bound to a live player slot (resolving on demand), or null. */
export function getProfileForPlayerId(playerId) {
  const pid = slotToProfile.get(playerId);
  if (pid) {
    const cached = getCachedProfile(pid);
    if (cached) return cached;
  }
  const p = reze.players.byId(playerId);
  if (!p || !p.connected || p.bot || p.hltv) return null;
  if (reze.bots && typeof reze.bots.isManaged === "function" && reze.bots.isManaged(playerId)) return null;
  return resolvePlayerProfile(p);
}

export { getProfileForPlayerId as getProfile };

/** Load a profile by id from cache/disk (no creation), or null. */
export function getProfileById(profileId) {
  return isSafeProfileId(profileId) ? getCachedProfile(profileId) || loadProfileFile(profileId) : null;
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

  const salt = randomHex(12); // 24 hex chars (CSPRNG when available)
  const passHash = reze.server.hashPassword(pass, salt, 2000);
  const rawTok = randomHex(16); // 32 hex chars auto-login token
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
  markDirty(profile.profileId);
  saveProfileNow(profile);
  return { ok: true, reason: "registered", profile, rawTok };
}

/**
 * Core offline-capable login verification: username lookup + salted hash check.
 * Failure reasons are uniform ("invalid username or password") for not-found /
 * no-password / wrong-password so the response cannot be used to enumerate accounts.
 */
export function verifyAccountLogin(username, password) {
  const uname = String(username || "").trim();
  const lower = uname.toLowerCase();
  if (!USERNAME_RE.test(uname)) return { ok: false, reason: "invalid username" };
  const pid = index.byUsername[lower];
  if (!pid) return { ok: false, reason: "invalid username or password" };
  const profile = getCachedProfile(pid) || loadProfileFile(pid);
  if (!profile) return { ok: false, reason: "invalid username or password" };
  if (!profile.account.username || !profile.account.salt || !profile.account.passHash) {
    return { ok: false, reason: "invalid username or password" };
  }
  const check = reze.server.hashPassword(String(password || ""), profile.account.salt, 2000);
  if (check !== profile.account.passHash) return { ok: false, reason: "invalid username or password" };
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

  // per-slot/per-IP rate limit: 5 failed attempts -> 30 s cooldown (M5)
  const rlKey = loginRateKey(playerId, p.ip);
  const waitSec = loginLockRemaining(rlKey);
  if (waitSec > 0) {
    return { ok: false, reason: `too many failed login attempts — try again in ${waitSec}s` };
  }

  const v = verifyAccountLogin(username, password);
  if (!v.ok) {
    recordLoginFailure(rlKey);
    return { ok: false, reason: v.reason };
  }
  loginAttempts.delete(rlKey);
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
  const rawTok = randomHex(16); // 32 hex chars (CSPRNG when available)
  const tokHash = reze.server.sha256(rawTok);
  profile.account.tokenHashes = [tokHash, ...(profile.account.tokenHashes || [])].slice(
    0,
    MAX_TOKEN_HASHES
  );
  index.byTokenHash[tokHash] = profile.profileId;
  indexDirty = true;
  changed = true;

  markDirty(profile.profileId);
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
  const profile = getCachedProfile(pid) || loadProfileFile(pid);
  if (!profile || !profile.account.username) return { ok: false, reason: "account not found" };

  const pass = String(newPassword || "");
  const minLen = minPasswordLen();
  if (pass.length < minLen) {
    return { ok: false, reason: `password too short (min ${minLen} chars)` };
  }

  const salt = randomHex(12); // 24 hex chars (CSPRNG when available)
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
  markDirty(pid);
  saveProfileNow(profile);
  return { ok: true, reason: "password reset" };
}

/** Push a fresh auto-login token to a live client via `setinfo`. */
function setClientAutoLogin(p, rawTok) {
  if (p && p.connected && !p.bot && typeof p.clientCommand === "function") {
    p.clientCommand(`setinfo "${autoLoginKey()}" "${rawTok}"`);
  }
}

/**
 * Self-service password change for a connected player with a locked account:
 * verifies the old password, rotates salt + passHash, mints a fresh
 * auto-login token and persists immediately. Works without a CS client as
 * long as a profile is bound to the slot.
 */
export function changePassword(playerId, oldPassword, newPassword) {
  const p = reze.players.byId(playerId);
  const profile = getProfileForPlayerId(playerId);
  if (!profile || !profile.account || !profile.account.username || !profile.account.salt || !profile.account.passHash) {
    return { ok: false, reason: "no_account" };
  }
  const check = reze.server.hashPassword(String(oldPassword || ""), profile.account.salt, 2000);
  if (check !== profile.account.passHash) {
    return { ok: false, reason: "invalid_password" };
  }
  const pass = String(newPassword || "");
  if (pass.length < minPasswordLen()) {
    return { ok: false, reason: `password_too_short_min_${minPasswordLen()}` };
  }

  const salt = randomHex(12); // 24 hex chars (CSPRNG when available)
  profile.account.salt = salt;
  profile.account.passHash = reze.server.hashPassword(pass, salt, 2000);
  const rawTok = randomHex(16); // 32 hex chars auto-login token
  const tokHash = reze.server.sha256(rawTok);
  profile.account.tokenHashes = [tokHash, ...(profile.account.tokenHashes || [])].slice(
    0,
    MAX_TOKEN_HASHES
  );
  index.byTokenHash[tokHash] = profile.profileId;
  indexDirty = true;
  markDirty(profile.profileId);
  saveProfileNow(profile);
  if (typeof setClientAutoLogin === "function") setClientAutoLogin(p, rawTok);
  return { ok: true, reason: "changed" };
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

  markDirty(to.profileId);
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

/**
 * In-memory TTL leaderboard (H4): sorts from `leaderboardIndex` (fed on
 * load/save/rebuild) so `/top` spam never triggers disk `listDir` scans.
 * Results are cached for 15 s and invalidated whenever saveProfileNow or
 * deleteProfileById runs. If the index is empty (cold start), one fallback
 * disk scan populates it WITHOUT retaining profiles in the `profiles` LRU map.
 */
export function getLeaderboard(metric = "level", limit = 10) {
  const key = LEADERBOARD_METRICS[String(metric || "").toLowerCase()] || "level";
  const lim = Math.max(1, Math.floor(Number(limit) || 10));
  const nowMs = Date.now();
  if (
    leaderboardCache &&
    leaderboardCache.key === key &&
    leaderboardCache.limit === lim &&
    nowMs - leaderboardCache.at < LEADERBOARD_CACHE_TTL_MS
  ) {
    return leaderboardCache.result;
  }
  if (leaderboardIndex.size === 0) {
    // one-time fallback scan: populate leaderboardIndex from disk, do NOT pin in `profiles`
    const files = reze.server.listDir(PROFILES_DIR) || [];
    for (const f of files) {
      if (!f.endsWith(".json") || f === "_index.json") continue;
      const pid = f.slice(0, -".json".length);
      if (!isSafeProfileId(pid) || leaderboardIndex.has(pid)) continue;
      loadProfileFile(pid, false);
    }
  }
  const entries = [];
  for (const e of leaderboardIndex.values()) {
    entries.push({ ...e });
  }
  entries.sort((a, b) => (b[key] || 0) - (a[key] || 0) || b.xp - a.xp || a.name.localeCompare(b.name));
  const result = entries.slice(0, lim);
  leaderboardCache = { at: nowMs, key, limit: lim, result };
  return result;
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
  // per-slot/per-IP rate limit (shared with loginAccount): 5 fails -> 30 s cooldown
  const waitSec = loginLockRemaining(loginRateKey(p.id, p.ip));
  if (waitSec > 0) {
    p.chat(`^4[ReZE]^1 Login blocked: too many failed attempts — try again in ^3${waitSec}s^1.`);
    return;
  }
  const r = loginAccount(p.id, args[0], args.slice(1).join(" "));
  p.chat(
    r.ok
      ? `^4[ReZE]^1 Logged in as ^3${args[0]}^1 — profile loaded.`
      : `^4[ReZE]^1 Login failed: ^3${r.reason}^1`
  );
}

function cmdChatChangePass(p, args) {
  if (args.length < 2) {
    p.chat("^4[ReZE]^1 Usage: /changepass <oldpass> <newpass>");
    return;
  }
  // NOTE: the `say` was already cancelled by the dispatcher, so passwords
  // are never echoed to public chat.
  const r = changePassword(p.id, args[0], args.slice(1).join(" "));
  p.chat(
    r.ok
      ? "^4[ReZE]^1 Password changed. A fresh auto-login token was set."
      : `^4[ReZE]^1 Change password failed: ^3${r.reason}^1`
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
    if (pid) profile = getCachedProfile(pid) || null;
    // 2) hand-off from player_disconnect: the slot binding is already removed,
    //    but the last bound profile still receives this final save exactly once
    if (!profile) {
      const lastPid = lastBoundProfile.get(ev.playerId);
      if (lastPid) {
        profile = getCachedProfile(lastPid) || loadProfileFile(lastPid);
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
    markDirty(profile.profileId);
    saveProfileNow(profile); // immediate save also clears the dirty flag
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
    const profile = getCachedProfile(pid);
    if (profile) saveProfileNow(profile);
    lastBoundProfile.set(ev.playerId, pid);
    slotToProfile.delete(ev.playerId);
  });

  reze.on("map_end", () => {
    flushAllProfiles(0);
  });

  reze.on("before_reload", () => {
    flushAllProfiles(0);
  });

  // 1 Hz playtime for active connected real players + periodic bounded flush
  let tickCount = 0;
  core.on("tick_1hz", () => {
    tickCount++;
    // Iterate bound slots directly (slotToProfile only holds active bindings)
    // instead of allocating reze.players.all() every second.
    for (const [slot, pid] of slotToProfile) {
      const p = reze.players.byId(slot);
      if (!p || !p.connected || p.bot || p.hltv) continue;
      const profile = getCachedProfile(pid);
      if (profile) {
        profile.playtimeSec = (profile.playtimeSec || 0) + 1;
        markDirty(pid);
      }
    }
    if (tickCount % 10 === 0) flushAllProfiles(6);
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

  // External UI hook (e.g. web panel): re-print the /top leaderboard in chat
  core.on("show_top_players", (ev) => {
    const p = ev && ev.playerId ? reze.players.byId(ev.playerId) : null;
    if (p && p.connected) cmdChatTop(p, []);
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
    if (
      name !== "register" &&
      name !== "login" &&
      name !== "changepass" &&
      name !== "profile" &&
      name !== "top"
    ) return;
    // Cancel BEFORE dispatching: /changepass args contain passwords and must
    // never be echoed to public chat.
    ev.cancel();
    const args = parts.slice(1);
    if (name === "register") {
      cmdChatRegister(p, args);
    } else if (name === "login") {
      cmdChatLogin(p, args);
    } else if (name === "changepass") {
      cmdChatChangePass(p, args);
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

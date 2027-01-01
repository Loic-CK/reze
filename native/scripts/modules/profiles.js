/**
 * ReZE Native — Player Profiles, Hybrid Account Auth & Auto-Login (`modules/profiles.js`)
 *
 * Native implementation:
 *  - Crash-proof per-player profile store under `addons/reze/data/profiles/`
 *    (atomic writes via `reze.server.writeFileAtomicAsync` / `writeFileAtomic` with `.bak` rotation,
 *    corrupt-file quarantine + `.bak` recovery on read)
 *  - Unified Schema v1 profile: authIds, account (username/salt/passHash/tokenHashes),
 *    economy (credits/xp/level), rpg allocations, career stats, feats
 *  - Hybrid auto-login on join: `setinfo` token -> authId (Steam/VALVE) -> LAN name fallback
 *  - Legacy `reze.storage` economy migration on first bind of a new profile
 *  - Economy hook integration via `econ_load_pre` / `econ_save_pre`;
 *    lifecycle ordering initializes profiles before economy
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
import { createProfileAccountApi } from "./profiles/auth.js";
import {
  getExtensionData,
  mergeProfileExtensions,
  registerExtension,
  setExtensionData,
  updateExtensionData,
} from "./profiles/extensions.js";
import { createLeaderboardStore } from "./profiles/leaderboard.js";
import { registerProfileRuntime } from "./profiles/runtime.js";
import {
  isPlainObject,
  isSafeProfileId,
  isValidAuthId,
  makeDefaultProfile,
  mergeCareerInto,
  normName,
  normalizeProfile,
  nowSec,
  sanitizeProfileId,
  unionArrays,
} from "./profiles/schema.js";

const PROFILES_DIR = "addons/reze/data/profiles";
const INDEX_FILE = "addons/reze/data/profiles/_index.json";
const BACKUPS_ROOT = "addons/reze/data/profiles_backups";
const RELOAD_BINDINGS_KEY = "profiles.reloadBindings";

let initialized = false;
let cleanupRuntime = null;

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
const leaderboardStore = createLeaderboardStore({
  ttlMs: 15000,
  listProfileIds: () => (reze.server.listDir(PROFILES_DIR) || [])
    .filter((file) => file.endsWith(".json") && file !== "_index.json")
    .map((file) => file.slice(0, -".json".length))
    .filter(isSafeProfileId),
  loadProfile: (profileId) => loadProfileFile(profileId, false),
});
// Cap for the offline profile LRU cache (`profiles` Map, insertion order = LRU order)
const MAX_CACHED_PROFILES = 128;
let evictingProfiles = false;

function autoLoginKey() {
  return String(cfg.get("rpg.identity.auto_login_setinfo_key", "_reze_tok")) || "_reze_tok";
}

function allowLanNameFallback() {
  return Boolean(cfg.get("rpg.identity.allow_lan_name_fallback", false));
}

function minPasswordLen() {
  // Hard floor of 6: even a misconfigured (or invalid/NaN) value can never
  // weaken password requirements below 6 characters.
  const v = Math.floor(Number(cfg.get("rpg.identity.min_password_len", 6)));
  return Number.isFinite(v) ? Math.max(6, v) : 6;
}

function lanIdentityKey(name, ip) {
  const normalizedName = normName(name);
  // Strip any ":port" suffix so LAN reconnects with ephemeral ports keep the
  // same identity (matches admin/permissions.js and profiles/auth.js).
  const normalizedIp = String(ip || "").split(":")[0].trim().toLowerCase();
  return normalizedName && normalizedIp
    ? reze.server.sha256(`${normalizedName}:${normalizedIp}`)
    : "";
}

function econVaultName() {
  return String(cfg.get("economy.vault_name", "reze_economy")) || "reze_economy";
}

function profileStartingCredits() {
  const v = Math.floor(Number(cfg.get("economy.starting_credits", 20)));
  return Number.isFinite(v) ? Math.max(0, v) : 20;
}

function profilePath(profileId) {
  return `${PROFILES_DIR}/${profileId}.json`;
}

export { makeDefaultProfile, registerExtension };

function resolveTargetProfile(playerIdOrProfile) {
  if (typeof playerIdOrProfile === "number") {
    return getProfileForPlayerId(playerIdOrProfile);
  }
  return isPlainObject(playerIdOrProfile) ? playerIdOrProfile : null;
}

/** Read (and initialize defaults for) a registered extension namespace on a player or profile. */
export function getExtension(playerIdOrProfile, namespace) {
  const profile = resolveTargetProfile(playerIdOrProfile);
  return profile ? getExtensionData(profile, namespace) : null;
}

/** Replace a profile extension namespace value and mark the profile dirty for persistence. */
export function setExtension(playerIdOrProfile, namespace, value) {
  const profile = resolveTargetProfile(playerIdOrProfile);
  return profile ? setExtensionData(profile, namespace, value, markDirty) : false;
}

/** Patch or transform a profile extension namespace and mark the profile dirty. */
export function updateExtension(playerIdOrProfile, namespace, updaterOrPatch) {
  const profile = resolveTargetProfile(playerIdOrProfile);
  return profile ? updateExtensionData(profile, namespace, updaterOrPatch, markDirty) : null;
}

// ============================================================================
// Index (_index.json)
// ============================================================================

function writeAtomicAsync(relPath, content, keepBackup = true) {
  if (typeof reze.server.writeFileAtomicAsync === "function") {
    return reze.server.writeFileAtomicAsync(relPath, content, keepBackup);
  }
  return reze.server.writeFileAtomic(relPath, content, keepBackup);
}

function flushPendingFileWrites() {
  if (typeof reze.server.flushFileWrites === "function") {
    reze.server.flushFileWrites();
  }
}

function saveIndex() {
  if (writeAtomicAsync(INDEX_FILE, JSON.stringify(index, null, 2), true)) {
    indexDirty = false;
  }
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
  leaderboardStore.clear();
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
  if (profile && isSafeProfileId(profile.profileId)) leaderboardStore.index(profile);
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
  const ok = writeAtomicAsync(
    profilePath(profile.profileId),
    JSON.stringify(profile, null, 2),
    true
  );
  if (ok) {
    cacheProfile(profile.profileId, profile);
    indexProfile(profile);
    indexLeaderboardEntry(profile);
    dirtyProfiles.delete(profile.profileId);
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
  const profile = makeDefaultProfile(profileId, name, profileStartingCredits());
  cacheProfile(profileId, profile);
  saveProfileNow(profile);
  return profile;
}

/** Resolve a key that may be a profileId, a username, or an authId (no creation). */
function findProfileByKey(key) {
  const k = String(key || "").trim();
  if (!k) return null;
  // Only return early on a direct hit: usernames/authIds can also match the
  // safe-profileId pattern, so a miss must fall through to the lookup indexes
  if (isSafeProfileId(k)) {
    const direct = getCachedProfile(k) || loadProfileFile(k);
    if (direct) return direct;
  }
  const byU = index.byUsername[k.toLowerCase()];
  if (byU) return createOrLoadProfileById(byU);
  const byA = index.byAuthId[k];
  if (byA) return createOrLoadProfileById(byA);
  return null;
}

/**
 * Delete a safe profile ID, including disk backups, cache, lookup entries, and
 * live-slot bindings. Returns `false` for an unsafe or malformed ID.
 */
export function deleteProfileById(profileId) {
  if (!isSafeProfileId(profileId)) return false;
  reze.server.deleteFile(profilePath(profileId));
  reze.server.deleteFile(`${profilePath(profileId)}.bak`);
  profiles.delete(profileId);
  dirtyProfiles.delete(profileId);
  leaderboardStore.remove(profileId);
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
  const lanKey = lanIdentityKey(p.name, p.ip);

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

  // 3. LAN compound identity. The current name+IP hash remains deterministic
  //    even when legacy nickname fallback is disabled. Locked profiles are
  //    never eligible for a LAN-only bind.
  if (!profile && !isValidAuthId(authId) && lanKey) {
    const compoundPid = `lan_${lanKey.slice(0, 12)}`;
    let candidate =
      getCachedProfile(compoundPid) ||
      (reze.server.fileExists(profilePath(compoundPid))
        ? loadProfileFile(compoundPid)
        : null);
    let pid = candidate
      ? compoundPid
      : allowLanNameFallback()
        ? index.byLanName[lanNorm] || index.byLanName[lanKey]
        : null;
    if (pid) {
      candidate = candidate || createOrLoadProfileById(pid, p.name);
      if (
        candidate &&
        !(candidate.account && candidate.account.username && candidate.account.passHash)
      ) {
        profile = candidate;
        if (candidate.lanName !== lanKey) {
          candidate.lanName = lanKey;
          saveProfileNow(candidate);
        }
      }
    }
  }

  // 4. Brand-new profile: migrate any higher legacy economy values, bind authId/lanName
  if (!profile) {
    let profileId = null;
    if (isValidAuthId(authId)) {
      profileId = sanitizeProfileId(authId.toLowerCase());
    }
    if (!profileId) {
      // deterministic LAN fallback id (no Date.now()): same name+ip (port
      // stripped) => same profile, so ephemeral-port reconnects are stable
      const lanFallbackKey = lanIdentityKey(p.name, p.ip) || reze.server.sha256(`${lanNorm}:`);
      profileId = `lan_${lanFallbackKey.slice(0, 12)}`;
    }
    if (profiles.has(profileId) || reze.server.fileExists(profilePath(profileId))) {
      let n = 2;
      while (profiles.has(`${profileId}_${n}`) || reze.server.fileExists(profilePath(`${profileId}_${n}`))) {
        n++;
      }
      profileId = `${profileId}_${n}`;
    }

    profile = makeDefaultProfile(profileId, p.name, profileStartingCredits());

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
      profile.lanName = lanKey;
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
  if (reze.bots && typeof reze.bots.isBot === "function" && reze.bots.isBot(playerId)) return null;
  return resolvePlayerProfile(p);
}

/** Backward-compatible alias for `getProfileForPlayerId`. */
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

const accountApi = createProfileAccountApi({
  reze,
  getIndex: () => index,
  markIndexDirty: () => {
    indexDirty = true;
  },
  nowSec,
  autoLoginKey,
  minPasswordLen,
  isSafeProfileId,
  createOrLoadProfileById,
  getCachedProfile,
  loadProfileFile,
  markDirty,
  saveProfileNow,
  resolvePlayerProfile,
  getProfileForPlayerId,
  bindSlot: (playerId, profileId) => slotToProfile.set(playerId, profileId),
  reloadPlayerEconomy: (playerId) => econ.reloadPlayerFromStorage(playerId),
  emitProfileLoaded: (playerId, profileId) =>
    core.emit("profile_loaded", { playerId, profileId }),
});

/**
 * Create or replace account credentials on a profile by ID. The success result
 * includes the profile and raw auto-login token; invalid input returns a reason.
 */
export function registerProfileAccount(profileId, username, password) {
  return accountApi.registerProfileAccount(profileId, username, password);
}

/**
 * Verify an account password without binding a player. Success includes the
 * resolved profile; failures deliberately use non-specific credential reasons.
 */
export function verifyAccountLogin(username, password) {
  return accountApi.verifyAccountLogin(username, password);
}

/**
 * Register credentials for the connected non-bot player's resolved profile and
 * install a fresh client auto-login token. Returns an `{ ok, reason }` result.
 */
export function registerAccount(playerId, username, password) {
  return accountApi.registerAccount(playerId, username, password);
}

/**
 * Authenticate and rebind a connected player, rotate the auto-login token,
 * reload economy state, and emit `profile_loaded`. Failed attempts are
 * rate-limited by slot and IP.
 */
export function loginAccount(playerId, username, password) {
  return accountApi.loginAccount(playerId, username, password);
}

/**
 * Replace an account password and revoke all existing auto-login tokens.
 * Returns an `{ ok, reason }` result.
 */
export function resetPassword(username, newPassword) {
  return accountApi.resetPassword(username, newPassword);
}

/**
 * Change the bound player's password after verification, rotate auto-login
 * credentials, and save the profile. Returns an `{ ok, reason }` result.
 */
export function changePassword(playerId, oldPassword, newPassword) {
  return accountApi.changePassword(playerId, oldPassword, newPassword);
}

/** Async non-blocking variant of `registerProfileAccount` backed by the native PBKDF2 worker. */
export function registerProfileAccountAsync(profileId, username, password) {
  return accountApi.registerProfileAccountAsync(profileId, username, password);
}

/** Async non-blocking variant of `verifyAccountLogin` backed by the native PBKDF2 worker. */
export function verifyAccountLoginAsync(username, password) {
  return accountApi.verifyAccountLoginAsync(username, password);
}

/** Async non-blocking variant of `registerAccount` backed by the native PBKDF2 worker. */
export function registerAccountAsync(playerId, username, password) {
  return accountApi.registerAccountAsync(playerId, username, password);
}

/** Async non-blocking variant of `loginAccount` backed by the native PBKDF2 worker. */
export function loginAccountAsync(playerId, username, password) {
  return accountApi.loginAccountAsync(playerId, username, password);
}

/** Async non-blocking variant of `resetPassword` backed by the native PBKDF2 worker. */
export function resetPasswordAsync(username, newPassword) {
  return accountApi.resetPasswordAsync(username, newPassword);
}

/** Async non-blocking variant of `changePassword` backed by the native PBKDF2 worker. */
export function changePasswordAsync(playerId, oldPassword, newPassword) {
  return accountApi.changePasswordAsync(playerId, oldPassword, newPassword);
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
  mergeProfileExtensions(to, from);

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
      kdf: from.account.kdf || "",
      iterations: Number(from.account.iterations) || 0,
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
  if (!to.lang && from.lang) {
    to.lang = from.lang;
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

/** Query the in-memory leaderboard index without pinning cold profiles in the LRU. */
export function getLeaderboard(metric = "level", limit = 10) {
  return leaderboardStore.query(metric, limit);
}

/**
 * Return whether a profile has both a username and password hash, meaning it
 * requires authenticated account access.
 */
export function isProfileLocked(profile) {
  return Boolean(profile && profile.account && profile.account.username && profile.account.passHash);
}

// ============================================================================
// Init
// ============================================================================

/**
 * Flush all dirty profiles, persist any pending index updates, and save live
 * slot bindings so connected players keep their bound profile across reload.
 */
export function snapshotProfiles() {
  for (const pid of slotToProfile.values()) {
    markDirty(pid);
  }
  let econSaved = 0;
  if (typeof econ.savePlayer === "function") {
    for (const slot of slotToProfile.keys()) {
      if (econ.savePlayer(slot)) econSaved++;
    }
  }
  const flushed = econSaved + flushAllProfiles(0);
  if (indexDirty) saveIndex();
  flushPendingFileWrites();
  reze.state?.set?.(RELOAD_BINDINGS_KEY, {
    slotToProfile: [...slotToProfile.entries()],
    lastBoundProfile: [...lastBoundProfile.entries()],
  });
  return flushed;
}

/**
 * Restore live slot bindings captured by `snapshotProfiles()` after reload for
 * players that are still connected and whose profile still exists on disk.
 */
export function restoreProfiles() {
  const saved = reze.state?.get?.(RELOAD_BINDINGS_KEY);
  if (typeof reze.state?.del === "function") reze.state.del(RELOAD_BINDINGS_KEY);
  if (!saved || typeof saved !== "object") return;

  if (Array.isArray(saved.slotToProfile)) {
    for (const entry of saved.slotToProfile) {
      if (!Array.isArray(entry) || entry.length !== 2) continue;
      const [slot, profileId] = entry;
      if (!Number.isInteger(slot) || slot < 1 || !isSafeProfileId(profileId)) continue;
      const p = reze.players.byId(slot);
      if (!p || !p.connected || p.bot || p.hltv) continue;
      const profile = getCachedProfile(profileId) || loadProfileFile(profileId);
      if (profile) slotToProfile.set(slot, profileId);
    }
  }
  if (Array.isArray(saved.lastBoundProfile)) {
    for (const entry of saved.lastBoundProfile) {
      if (!Array.isArray(entry) || entry.length !== 2) continue;
      const [slot, profileId] = entry;
      if (!Number.isInteger(slot) || slot < 1 || !isSafeProfileId(profileId)) continue;
      lastBoundProfile.set(slot, profileId);
    }
  }
}

/**
 * Unsubscribe profile runtime listeners and clear in-memory caches/bindings.
 */
export function cleanupProfiles() {
  if (typeof cleanupRuntime === "function") cleanupRuntime();
  cleanupRuntime = null;
  slotToProfile.clear();
  lastBoundProfile.clear();
  dirtyProfiles.clear();
  profiles.clear();
  leaderboardStore.clear();
  indexDirty = false;
  initialized = false;
}

/**
 * Rebuild indexes and register profile, persistence, account, command, and
 * economy-integration listeners. Repeated calls are no-ops.
 */
export function initProfiles() {
  if (initialized) return;
  initialized = true;

  rebuildIndex();
  cleanupRuntime = registerProfileRuntime({
    reze,
    core,
    slotToProfile,
    lastBoundProfile,
    resolvePlayerProfile,
    getCachedProfile,
    loadProfileFile,
    markDirty,
    saveProfileNow,
    savePlayerEconomy: (id) =>
      typeof econ.savePlayer === "function" ? econ.savePlayer(id) : false,
    flushAllProfiles,
    backupAllProfiles,
    resetPassword: resetPasswordAsync,
    mergeProfiles,
    findProfileByKey,
    registerAccount: registerAccountAsync,
    loginAccount: loginAccountAsync,
    changePassword: changePasswordAsync,
    getLoginLockRemaining: accountApi.getLoginLockRemaining,
    getProfileForPlayerId,
    getLeaderboard,
    isProfileLocked,
  });
}

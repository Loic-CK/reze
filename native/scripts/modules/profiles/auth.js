import { MAX_TOKEN_HASHES, USERNAME_RE, isValidAuthId, normName } from "./schema.js";

const LOGIN_MAX_FAILS = 5;
const LOGIN_LOCK_SEC = 30;
const PASSWORD_KDF = "pbkdf2-sha256";
const PASSWORD_ITERATIONS = 100000;

export function createProfileAccountApi({
  reze,
  getIndex,
  markIndexDirty,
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
  bindSlot,
  reloadPlayerEconomy,
  emitProfileLoaded,
}) {
  const loginAttempts = new Map();
  const pendingPlayerAuth = new Set();
  const pendingProfiles = new Set();
  const pendingUsernames = new Set();
  const pendingResets = new Set();

  function randomHex(bytes = 16) {
    const n = Math.max(1, Math.floor(Number(bytes) || 16));
    if (typeof reze.server.randomHex !== "function") {
      throw new Error("[ReZE Auth] CSPRNG unavailable: reze.server.randomHex is required.");
    }
    return String(reze.server.randomHex(n)).slice(0, n * 2);
  }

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
    if (!rec || (rec.lockedUntil > 0 && rec.lockedUntil <= now)) rec = { fails: 0, lockedUntil: 0 };
    rec.fails += 1;
    if (rec.fails >= LOGIN_MAX_FAILS) {
      rec.lockedUntil = now + LOGIN_LOCK_SEC;
      rec.fails = 0;
    }
    loginAttempts.set(key, rec);
  }

  function getSameConnectedPlayer(playerId, origUserId) {
    const cur = reze.players.byId(playerId);
    if (!cur || !cur.connected || cur.bot || cur.hltv) return null;
    if (origUserId !== undefined && cur.userId !== origUserId) return null;
    return cur;
  }

  // Replace account.tokenHashes, revoking any evicted hashes from the index so
  // they can no longer authenticate.
  function setTokenHashes(index, profile, nextTokens) {
    const kept = new Set(nextTokens);
    for (const t of profile.account.tokenHashes || []) {
      if (!kept.has(t) && index.byTokenHash[t] === profile.profileId) {
        delete index.byTokenHash[t];
      }
    }
    profile.account.tokenHashes = nextTokens;
  }

  function revokeAccountTokens(index, pid, profile) {
    for (const t of profile.account.tokenHashes || []) {
      if (index.byTokenHash[t] === pid) {
        delete index.byTokenHash[t];
        markIndexDirty();
      }
    }
    profile.account.tokenHashes = [];
  }

  function passwordHashesEqual(actual, expected) {
    const left = String(actual || "");
    const right = String(expected || "");
    let diff = left.length ^ right.length;
    const length = Math.max(left.length, right.length);
    for (let i = 0; i < length; i++) {
      diff |= (left.charCodeAt(i) || 0) ^ (right.charCodeAt(i) || 0);
    }
    return diff === 0;
  }

  function applyAccountPassword(account, salt, passHash) {
    account.salt = salt;
    account.passHash = passHash;
    account.kdf = PASSWORD_KDF;
    account.iterations = PASSWORD_ITERATIONS;
  }

  function setAccountPassword(account, password) {
    const salt = randomHex(16);
    const passHash = reze.server.hashPasswordPbkdf2(
      String(password || ""),
      salt,
      PASSWORD_ITERATIONS
    );
    applyAccountPassword(account, salt, passHash);
  }

  async function computeAccountPasswordAsync(password) {
    const salt = randomHex(16);
    const passHash = await reze.server.hashPasswordPbkdf2Async(
      String(password || ""),
      salt,
      PASSWORD_ITERATIONS
    );
    return { salt, passHash };
  }

  function verifyAccountPassword(account, password) {
    const pass = String(password || "");
    if (account.kdf === PASSWORD_KDF) {
      const iterations = Math.floor(Number(account.iterations) || PASSWORD_ITERATIONS);
      return passwordHashesEqual(
        reze.server.hashPasswordPbkdf2(pass, account.salt, iterations),
        account.passHash
      );
    }
    return passwordHashesEqual(
      reze.server.hashPassword(pass, account.salt, 2000),
      account.passHash
    );
  }

  async function verifyAccountPasswordAsync(accountSnapshot, password) {
    const pass = String(password || "");
    if (accountSnapshot.kdf === PASSWORD_KDF) {
      const iterations = Math.floor(Number(accountSnapshot.iterations) || PASSWORD_ITERATIONS);
      const computed = await reze.server.hashPasswordPbkdf2Async(
        pass,
        accountSnapshot.salt,
        iterations
      );
      return passwordHashesEqual(computed, accountSnapshot.passHash);
    }
    return passwordHashesEqual(
      reze.server.hashPassword(pass, accountSnapshot.salt, 2000),
      accountSnapshot.passHash
    );
  }

  function snapshotAccount(account) {
    return {
      kdf: account.kdf,
      salt: account.salt,
      passHash: account.passHash,
      iterations: account.iterations,
    };
  }

  function validateRegistration(profile, username, password) {
    if (!profile) return { ok: false, reason: "profile not found" };
    if (profile.account && profile.account.username && profile.account.passHash) {
      return { ok: false, reason: "account already registered" };
    }
    const uname = String(username || "").trim();
    if (!USERNAME_RE.test(uname)) {
      return { ok: false, reason: "username must be 3-24 chars of [a-zA-Z0-9_.-]" };
    }
    const lower = uname.toLowerCase();
    const claimedBy = getIndex().byUsername[lower];
    if (claimedBy && claimedBy !== profile.profileId) {
      return { ok: false, reason: "username already taken" };
    }
    const pass = String(password || "");
    const minLen = minPasswordLen();
    if (pass.length < minLen) {
      return { ok: false, reason: `password too short (min ${minLen} chars)` };
    }
    return { ok: true, uname, lower, pass };
  }

  function commitProfileRegistration(profile, uname, lower, creds) {
    applyAccountPassword(profile.account, creds.salt, creds.passHash);
    const rawTok = randomHex(16);
    const tokHash = reze.server.sha256(rawTok);
    const index = getIndex();

    const prevUname = normName(profile.account.username);
    if (prevUname && prevUname !== lower && index.byUsername[prevUname] === profile.profileId) {
      delete index.byUsername[prevUname];
      markIndexDirty();
    }

    profile.account.username = uname;
    setTokenHashes(
      index,
      profile,
      [tokHash, ...(profile.account.tokenHashes || [])].slice(0, MAX_TOKEN_HASHES)
    );
    index.byUsername[lower] = profile.profileId;
    index.byTokenHash[tokHash] = profile.profileId;
    markIndexDirty();
    markDirty(profile.profileId);
    saveProfileNow(profile);
    return { ok: true, reason: "registered", profile, rawTok };
  }

  function setClientAutoLogin(p, rawTok) {
    if (p && p.connected && !p.bot && typeof p.clientCommand === "function") {
      p.clientCommand(`setinfo "${autoLoginKey()}" "${rawTok}"`);
    }
  }

  function finalizeLogin(playerId, p, rlKey, profile) {
    loginAttempts.delete(rlKey);
    bindSlot(playerId, profile.profileId);

    const authId = String(p.authId || "").trim();
    if (isValidAuthId(authId) && !profile.authIds.includes(authId)) {
      profile.authIds.push(authId);
    }
    if (p.name && p.name !== profile.lastName) {
      profile.lastName = p.name;
    }

    const rawTok = randomHex(16);
    const tokHash = reze.server.sha256(rawTok);
    const index = getIndex();
    setTokenHashes(
      index,
      profile,
      [tokHash, ...(profile.account.tokenHashes || [])].slice(0, MAX_TOKEN_HASHES)
    );
    index.byTokenHash[tokHash] = profile.profileId;
    markIndexDirty();

    markDirty(profile.profileId);
    saveProfileNow(profile);
    setClientAutoLogin(p, rawTok);

    reloadPlayerEconomy(playerId);
    emitProfileLoaded(playerId, profile.profileId);
    return { ok: true, reason: "logged in", profile };
  }

  function commitPasswordReset(index, pid, profile, creds) {
    applyAccountPassword(profile.account, creds.salt, creds.passHash);
    revokeAccountTokens(index, pid, profile);
    markDirty(pid);
    saveProfileNow(profile);
    return { ok: true, reason: "password reset" };
  }

  function commitPasswordChange(p, profile, creds) {
    applyAccountPassword(profile.account, creds.salt, creds.passHash);
    // Revoke every prior token (like resetPassword) before issuing the new one.
    const index = getIndex();
    revokeAccountTokens(index, profile.profileId, profile);
    const rawTok = randomHex(16);
    const tokHash = reze.server.sha256(rawTok);
    profile.account.tokenHashes = [tokHash];
    index.byTokenHash[tokHash] = profile.profileId;
    markIndexDirty();
    markDirty(profile.profileId);
    saveProfileNow(profile);
    setClientAutoLogin(p, rawTok);
    return { ok: true, reason: "changed" };
  }

  // --- Synchronous APIs (kept intact for backward compatibility & sync selftests) ---

  function registerProfileAccount(profileId, username, password) {
    if (!isSafeProfileId(profileId)) return { ok: false, reason: "invalid profileId" };
    const profile = createOrLoadProfileById(profileId);
    const v = validateRegistration(profile, username, password);
    if (!v.ok) return { ok: false, reason: v.reason };
    const salt = randomHex(16);
    const passHash = reze.server.hashPasswordPbkdf2(v.pass, salt, PASSWORD_ITERATIONS);
    return commitProfileRegistration(profile, v.uname, v.lower, { salt, passHash });
  }

  function verifyAccountLogin(username, password) {
    const uname = String(username || "").trim();
    const lower = uname.toLowerCase();
    if (!USERNAME_RE.test(uname)) return { ok: false, reason: "invalid username" };
    const pid = getIndex().byUsername[lower];
    if (!pid) return { ok: false, reason: "invalid username or password" };
    const profile = getCachedProfile(pid) || loadProfileFile(pid);
    if (!profile) return { ok: false, reason: "invalid username or password" };
    if (!profile.account.username || !profile.account.salt || !profile.account.passHash) {
      return { ok: false, reason: "invalid username or password" };
    }
    if (!verifyAccountPassword(profile.account, password)) {
      return { ok: false, reason: "invalid username or password" };
    }
    if (profile.account.kdf !== PASSWORD_KDF) {
      setAccountPassword(profile.account, password);
      markDirty(profile.profileId);
      saveProfileNow(profile);
    }
    return { ok: true, reason: "verified", profile };
  }

  function registerAccount(playerId, username, password) {
    const p = reze.players.byId(playerId);
    if (!p || !p.connected || p.bot || p.hltv) return { ok: false, reason: "no connected player" };
    const profile = resolvePlayerProfile(p);
    if (!profile) return { ok: false, reason: "no profile bound" };

    const r = registerProfileAccount(profile.profileId, username, password);
    if (!r.ok) return { ok: false, reason: r.reason };
    setClientAutoLogin(p, r.rawTok);
    return { ok: true, reason: "registered" };
  }

  function loginAccount(playerId, username, password) {
    const p = reze.players.byId(playerId);
    if (!p || !p.connected || p.bot || p.hltv) return { ok: false, reason: "no connected player" };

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
    return finalizeLogin(playerId, p, rlKey, v.profile);
  }

  function resetPassword(username, newPassword) {
    const lower = String(username || "").trim().toLowerCase();
    if (!USERNAME_RE.test(lower)) return { ok: false, reason: "invalid username" };
    const index = getIndex();
    const pid = index.byUsername[lower];
    if (!pid) return { ok: false, reason: "account not found" };
    const profile = getCachedProfile(pid) || loadProfileFile(pid);
    if (!profile || !profile.account.username) return { ok: false, reason: "account not found" };

    const pass = String(newPassword || "");
    const minLen = minPasswordLen();
    if (pass.length < minLen) {
      return { ok: false, reason: `password too short (min ${minLen} chars)` };
    }

    const salt = randomHex(16);
    const passHash = reze.server.hashPasswordPbkdf2(pass, salt, PASSWORD_ITERATIONS);
    return commitPasswordReset(index, pid, profile, { salt, passHash });
  }

  function changePassword(playerId, oldPassword, newPassword) {
    const p = reze.players.byId(playerId);
    const profile = getProfileForPlayerId(playerId);
    if (
      !profile ||
      !profile.account ||
      !profile.account.username ||
      !profile.account.salt ||
      !profile.account.passHash
    ) {
      return { ok: false, reason: "no_account" };
    }
    if (!verifyAccountPassword(profile.account, oldPassword)) {
      return { ok: false, reason: "invalid_password" };
    }
    const pass = String(newPassword || "");
    if (pass.length < minPasswordLen()) {
      return { ok: false, reason: `password_too_short_min_${minPasswordLen()}` };
    }

    const salt = randomHex(16);
    const passHash = reze.server.hashPasswordPbkdf2(pass, salt, PASSWORD_ITERATIONS);
    return commitPasswordChange(p, profile, { salt, passHash });
  }

  // --- Async APIs (offload PBKDF2 to native worker thread) ---

  async function registerProfileAccountAsyncImpl(profileId, username, password, shouldCommit) {
    if (!isSafeProfileId(profileId)) return { ok: false, reason: "invalid profileId" };
    if (pendingProfiles.has(profileId)) {
      return { ok: false, reason: "registration already in progress" };
    }
    const profile = createOrLoadProfileById(profileId);
    const v = validateRegistration(profile, username, password);
    if (!v.ok) return { ok: false, reason: v.reason };
    if (pendingUsernames.has(v.lower)) {
      return { ok: false, reason: "username already taken" };
    }

    pendingProfiles.add(profileId);
    pendingUsernames.add(v.lower);
    try {
      const creds = await computeAccountPasswordAsync(v.pass);
      if (typeof shouldCommit === "function" && !shouldCommit()) {
        return { ok: false, reason: "player disconnected" };
      }
      const freshProfile = getCachedProfile(profileId) || loadProfileFile(profileId);
      const recheck = validateRegistration(freshProfile, v.uname, v.pass);
      if (!recheck.ok) return { ok: false, reason: recheck.reason };
      return commitProfileRegistration(freshProfile, recheck.uname, recheck.lower, creds);
    } finally {
      pendingProfiles.delete(profileId);
      pendingUsernames.delete(v.lower);
    }
  }

  function registerProfileAccountAsync(profileId, username, password) {
    return registerProfileAccountAsyncImpl(profileId, username, password, null);
  }

  async function verifyAccountLoginAsync(username, password) {
    const uname = String(username || "").trim();
    const lower = uname.toLowerCase();
    if (!USERNAME_RE.test(uname)) return { ok: false, reason: "invalid username" };
    const pid = getIndex().byUsername[lower];
    if (!pid) return { ok: false, reason: "invalid username or password" };
    const profile = getCachedProfile(pid) || loadProfileFile(pid);
    if (!profile) return { ok: false, reason: "invalid username or password" };
    if (!profile.account.username || !profile.account.salt || !profile.account.passHash) {
      return { ok: false, reason: "invalid username or password" };
    }

    const snap = snapshotAccount(profile.account);
    const ok = await verifyAccountPasswordAsync(snap, password);
    const freshProfile = getCachedProfile(pid) || loadProfileFile(pid);
    if (
      !freshProfile ||
      !freshProfile.account ||
      freshProfile.account.passHash !== snap.passHash ||
      freshProfile.account.salt !== snap.salt
    ) {
      return { ok: false, reason: "invalid username or password" };
    }
    if (!ok) {
      return { ok: false, reason: "invalid username or password" };
    }

    if (freshProfile.account.kdf !== PASSWORD_KDF) {
      const upgraded = await computeAccountPasswordAsync(password);
      const migratedProfile = getCachedProfile(pid) || loadProfileFile(pid);
      if (
        migratedProfile &&
        migratedProfile.account &&
        migratedProfile.account.passHash === snap.passHash &&
        migratedProfile.account.salt === snap.salt &&
        migratedProfile.account.kdf !== PASSWORD_KDF
      ) {
        applyAccountPassword(migratedProfile.account, upgraded.salt, upgraded.passHash);
        markDirty(migratedProfile.profileId);
        saveProfileNow(migratedProfile);
      }
      return { ok: true, reason: "verified", profile: migratedProfile || freshProfile };
    }
    return { ok: true, reason: "verified", profile: freshProfile };
  }

  async function registerAccountAsync(playerId, username, password) {
    if (pendingPlayerAuth.has(playerId)) {
      return { ok: false, reason: "auth already in progress" };
    }
    const p = reze.players.byId(playerId);
    if (!p || !p.connected || p.bot || p.hltv) return { ok: false, reason: "no connected player" };
    const origUserId = p.userId;
    const profile = resolvePlayerProfile(p);
    if (!profile) return { ok: false, reason: "no profile bound" };

    pendingPlayerAuth.add(playerId);
    try {
      const r = await registerProfileAccountAsyncImpl(
        profile.profileId,
        username,
        password,
        () => Boolean(getSameConnectedPlayer(playerId, origUserId))
      );
      if (!r.ok) return { ok: false, reason: r.reason };
      const cur = getSameConnectedPlayer(playerId, origUserId);
      setClientAutoLogin(cur, r.rawTok);
      return { ok: true, reason: "registered" };
    } finally {
      pendingPlayerAuth.delete(playerId);
    }
  }

  async function loginAccountAsync(playerId, username, password) {
    if (pendingPlayerAuth.has(playerId)) {
      return { ok: false, reason: "auth already in progress" };
    }
    const p = reze.players.byId(playerId);
    if (!p || !p.connected || p.bot || p.hltv) return { ok: false, reason: "no connected player" };
    const origUserId = p.userId;
    const rlKey = loginRateKey(playerId, p.ip);
    const waitSec = loginLockRemaining(rlKey);
    if (waitSec > 0) {
      return { ok: false, reason: `too many failed login attempts — try again in ${waitSec}s` };
    }

    pendingPlayerAuth.add(playerId);
    try {
      const v = await verifyAccountLoginAsync(username, password);
      const cur = getSameConnectedPlayer(playerId, origUserId);
      if (!cur) return { ok: false, reason: "player disconnected" };
      const postWaitSec = loginLockRemaining(rlKey);
      if (postWaitSec > 0) {
        return { ok: false, reason: `too many failed login attempts — try again in ${postWaitSec}s` };
      }
      if (!v.ok) {
        recordLoginFailure(rlKey);
        return { ok: false, reason: v.reason };
      }
      const freshProfile = getCachedProfile(v.profile.profileId) || loadProfileFile(v.profile.profileId);
      if (!freshProfile) return { ok: false, reason: "invalid username or password" };
      return finalizeLogin(playerId, cur, rlKey, freshProfile);
    } finally {
      pendingPlayerAuth.delete(playerId);
    }
  }

  async function resetPasswordAsync(username, newPassword) {
    const lower = String(username || "").trim().toLowerCase();
    if (!USERNAME_RE.test(lower)) return { ok: false, reason: "invalid username" };
    if (pendingResets.has(lower)) return { ok: false, reason: "password reset already in progress" };
    const index = getIndex();
    const pid = index.byUsername[lower];
    if (!pid) return { ok: false, reason: "account not found" };
    const profile = getCachedProfile(pid) || loadProfileFile(pid);
    if (!profile || !profile.account.username) return { ok: false, reason: "account not found" };

    const pass = String(newPassword || "");
    const minLen = minPasswordLen();
    if (pass.length < minLen) {
      return { ok: false, reason: `password too short (min ${minLen} chars)` };
    }

    pendingResets.add(lower);
    try {
      const creds = await computeAccountPasswordAsync(pass);
      const freshIndex = getIndex();
      const freshPid = freshIndex.byUsername[lower];
      if (!freshPid || freshPid !== pid) return { ok: false, reason: "account not found" };
      const freshProfile = getCachedProfile(freshPid) || loadProfileFile(freshPid);
      if (!freshProfile || !freshProfile.account.username) {
        return { ok: false, reason: "account not found" };
      }
      return commitPasswordReset(freshIndex, freshPid, freshProfile, creds);
    } finally {
      pendingResets.delete(lower);
    }
  }

  async function changePasswordAsync(playerId, oldPassword, newPassword) {
    if (pendingPlayerAuth.has(playerId)) {
      return { ok: false, reason: "auth_in_progress" };
    }
    const p = reze.players.byId(playerId);
    const wasConnected = Boolean(p && p.connected);
    const origUserId = p ? p.userId : undefined;
    const profile = getProfileForPlayerId(playerId);
    if (
      !profile ||
      !profile.account ||
      !profile.account.username ||
      !profile.account.salt ||
      !profile.account.passHash
    ) {
      return { ok: false, reason: "no_account" };
    }
    const profileId = profile.profileId;
    const snap = snapshotAccount(profile.account);

    pendingPlayerAuth.add(playerId);
    try {
      const valid = await verifyAccountPasswordAsync(snap, oldPassword);
      if (!valid) return { ok: false, reason: "invalid_password" };
      const pass = String(newPassword || "");
      if (pass.length < minPasswordLen()) {
        return { ok: false, reason: `password_too_short_min_${minPasswordLen()}` };
      }
      const creds = await computeAccountPasswordAsync(pass);
      const cur = getSameConnectedPlayer(playerId, origUserId);
      if (wasConnected && !cur) return { ok: false, reason: "player_disconnected" };
      const freshProfile = getCachedProfile(profileId) || loadProfileFile(profileId);
      if (
        !freshProfile ||
        !freshProfile.account ||
        freshProfile.account.passHash !== snap.passHash ||
        freshProfile.account.salt !== snap.salt
      ) {
        return { ok: false, reason: "password_changed_concurrently" };
      }
      return commitPasswordChange(cur, freshProfile, creds);
    } finally {
      pendingPlayerAuth.delete(playerId);
    }
  }

  return {
    registerProfileAccount,
    verifyAccountLogin,
    registerAccount,
    loginAccount,
    resetPassword,
    changePassword,
    registerProfileAccountAsync,
    verifyAccountLoginAsync,
    registerAccountAsync,
    loginAccountAsync,
    resetPasswordAsync,
    changePasswordAsync,
    getLoginLockRemaining(playerId, ip) {
      return loginLockRemaining(loginRateKey(playerId, ip));
    },
  };
}

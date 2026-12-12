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
  let randomHexCounter = 0;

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

  function setAccountPassword(account, password) {
    const salt = randomHex(16);
    account.salt = salt;
    account.passHash = reze.server.hashPasswordPbkdf2(
      String(password || ""),
      salt,
      PASSWORD_ITERATIONS
    );
    account.kdf = PASSWORD_KDF;
    account.iterations = PASSWORD_ITERATIONS;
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

  function registerProfileAccount(profileId, username, password) {
    if (!isSafeProfileId(profileId)) return { ok: false, reason: "invalid profileId" };
    const profile = createOrLoadProfileById(profileId);
    if (!profile) return { ok: false, reason: "profile not found" };
    if (profile.account && profile.account.username && profile.account.passHash) {
      return { ok: false, reason: "account already registered" };
    }

    const uname = String(username || "").trim();
    if (!USERNAME_RE.test(uname)) {
      return { ok: false, reason: "username must be 3-24 chars of [a-zA-Z0-9_.-]" };
    }
    const lower = uname.toLowerCase();
    const index = getIndex();
    const claimedBy = index.byUsername[lower];
    if (claimedBy && claimedBy !== profile.profileId) {
      return { ok: false, reason: "username already taken" };
    }

    const pass = String(password || "");
    const minLen = minPasswordLen();
    if (pass.length < minLen) {
      return { ok: false, reason: `password too short (min ${minLen} chars)` };
    }

    setAccountPassword(profile.account, pass);
    const rawTok = randomHex(16);
    const tokHash = reze.server.sha256(rawTok);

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

    if (p.connected && !p.bot && typeof p.clientCommand === "function") {
      p.clientCommand(`setinfo "${autoLoginKey()}" "${r.rawTok}"`);
    }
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
    loginAttempts.delete(rlKey);
    const profile = v.profile;

    bindSlot(playerId, profile.profileId);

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
    changed = true;

    markDirty(profile.profileId);
    if (changed) saveProfileNow(profile);
    if (typeof p.clientCommand === "function") {
      p.clientCommand(`setinfo "${autoLoginKey()}" "${rawTok}"`);
    }

    reloadPlayerEconomy(playerId);
    emitProfileLoaded(playerId, profile.profileId);
    return { ok: true, reason: "logged in", profile };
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

    setAccountPassword(profile.account, pass);
    for (const t of profile.account.tokenHashes || []) {
      if (index.byTokenHash[t] === pid) {
        delete index.byTokenHash[t];
        markIndexDirty();
      }
    }
    profile.account.tokenHashes = [];
    markDirty(pid);
    saveProfileNow(profile);
    return { ok: true, reason: "password reset" };
  }

  function setClientAutoLogin(p, rawTok) {
    if (p && p.connected && !p.bot && typeof p.clientCommand === "function") {
      p.clientCommand(`setinfo "${autoLoginKey()}" "${rawTok}"`);
    }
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

    setAccountPassword(profile.account, pass);
    // Revoke every prior token (like resetPassword) before issuing the new one.
    const index = getIndex();
    for (const t of profile.account.tokenHashes || []) {
      if (index.byTokenHash[t] === profile.profileId) {
        delete index.byTokenHash[t];
        markIndexDirty();
      }
    }
    profile.account.tokenHashes = [];
    const rawTok = randomHex(16);
    const tokHash = reze.server.sha256(rawTok);
    profile.account.tokenHashes = [tokHash];
    index.byTokenHash[tokHash] = profile.profileId;
    markIndexDirty();
    markDirty(profile.profileId);
    saveProfileNow(profile);
    if (typeof setClientAutoLogin === "function") setClientAutoLogin(p, rawTok);
    return { ok: true, reason: "changed" };
  }

  return {
    registerProfileAccount,
    verifyAccountLogin,
    registerAccount,
    loginAccount,
    resetPassword,
    changePassword,
    getLoginLockRemaining(playerId, ip) {
      return loginLockRemaining(loginRateKey(playerId, ip));
    },
  };
}

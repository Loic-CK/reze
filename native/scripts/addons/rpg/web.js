/**
 * RPG web bridge sessions, sanitized snapshots, MOTD handoff, and polling.
 */
import * as reze from "reze";
import * as cfg from "../../core/config.js";
import * as i18n from "../../core/i18n.js";
import * as economy from "../../modules/economy.js";
import * as profiles from "../../modules/profiles.js";
import {
  getFeatDefs,
  getRpgConfig,
  isRpgEnabled,
  num,
} from "./config.js";
import { openRpgMenu } from "./menu.js";
import {
  allocateNode,
  canRespecNow,
  ensureProfileShape,
  getFeatProgress,
  refundNode,
  respecApCost,
  respecTree,
  treeSnapshot,
} from "./progression.js";

const BRIDGE_DIR = "addons/reze/data/rpg_bridge";
const SESSIONS_DIR = "addons/reze/data/rpg_bridge/sessions";
const WEB_BASE_URL_FILE = `${BRIDGE_DIR}/web_base_url.txt`;
const SESSION_TTL_SEC = 1800;
const ACTIVE_BRIDGE_POLL_INTERVAL_MS = 250;
const IDLE_BRIDGE_POLL_INTERVAL_MS = 1000;

const webSessions = new Map(); // token -> { token, playerId, profileId, expiresAt }
const resSeenAt = new Map(); // res_<id>.json file name -> first-seen ms (M9)
const webUnsubs = [];
let lastSessionSweepMs = 0;
let lastBridgePollMs = 0;
let randomHexCounter = 0;

/**
 * CSPRNG hex string: `bytes` random bytes -> `2 * bytes` hex chars (M2).
 * Uses the native `reze.server.randomHex` binding when the binary provides it;
 * falls back to sha256 over high-entropy input so older binaries still work.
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

/** HTML-escape for MOTD embedding (&, ", <, >). */
function escapeHtml(s) {
  return String(s || "")
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function normalizeClientIp(rawIp) {
  let s = String(rawIp || "").trim().toLowerCase();
  if (!s) return "";
  if (s === "loopback" || s === "localhost") return "127.0.0.1";
  if (s.startsWith("[")) {
    const closeIdx = s.indexOf("]");
    if (closeIdx > 1) s = s.slice(1, closeIdx);
  } else {
    const firstColon = s.indexOf(":");
    if (firstColon > 0 && s.indexOf(":", firstColon + 1) < 0) {
      s = s.slice(0, firstColon);
    }
  }
  if (s.startsWith("::ffff:")) s = s.slice(7);
  return s;
}

function isLoopbackIp(rawIp) {
  const s = normalizeClientIp(rawIp);
  return s === "127.0.0.1" || s.startsWith("127.") || s === "::1";
}

function isPrivateHost(host) {
  const h = String(host || "").trim().toLowerCase().replace(/^\[|\]$/g, "");
  if (!h) return true;
  if (h === "localhost" || h === "::1" || h.startsWith("127.")) return true;
  if (h.startsWith("10.") || h.startsWith("192.168.")) return true;
  return /^172\.(1[6-9]|2\d|3[01])\./.test(h);
}

function extractOrigin(rawUrl) {
  const s = String(rawUrl || "").trim();
  const m = s.match(/^(https?:\/\/[^/?#]+)/i);
  return m ? m[1] : "";
}

function extractPort(origin) {
  const m = String(origin || "").match(/^https?:\/\/(?:\[[^\]]+\]|[^:/]+):(\d+)/i);
  return m ? m[1] : "";
}

function originHost(origin) {
  const m = String(origin || "").match(/^https?:\/\/(\[[^\]]+\]|[^:/]+)/i);
  return m ? m[1] : "";
}

function isAllowedWebOrigin(origin, player, allowHttpIp) {
  const value = String(origin || "").trim();
  if (/^https:\/\//i.test(value)) return true;
  if (!/^http:\/\//i.test(value)) return false;
  const host = originHost(value);
  const hostIsLoopback = host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "[::1]";
  if (player && isLoopbackIp(player.ip) && hostIsLoopback) return true;
  return Boolean(allowHttpIp && host && !hostIsLoopback);
}

function readLiveFastdlOrigin() {
  try {
    const raw = reze.server.readFile(WEB_BASE_URL_FILE);
    return extractOrigin(raw);
  } catch (_err) {
    return "";
  }
}

export function resolveWebBaseUrl(player = null) {
  const allowHttpIp = Boolean(cfg.get("rpg.web.allow_http_ip", false));
  const fromCfg = String(cfg.get("rpg.web.base_url", "") || "").trim().replace(/\/+$/, "");
  if (isAllowedWebOrigin(fromCfg, player, allowHttpIp)) return fromCfg;

  const liveOrigin = readLiveFastdlOrigin();
  const dlOrigin = extractOrigin(reze.server.getCvarString("sv_downloadurl"));

  // Local players on the same host always prefer direct loopback to the live FastDL port.
  if (player && isLoopbackIp(player.ip)) {
    if (isAllowedWebOrigin(liveOrigin, player, false)) return liveOrigin;
    const port = extractPort(liveOrigin) || extractPort(dlOrigin) || "8080";
    return `http://127.0.0.1:${port}`;
  }

  if (isAllowedWebOrigin(liveOrigin, player, allowHttpIp)) return liveOrigin;

  if (
    isAllowedWebOrigin(dlOrigin, player, allowHttpIp) &&
    (isPrivateHost(originHost(dlOrigin)) || (allowHttpIp && extractPort(dlOrigin) && extractPort(dlOrigin) === extractPort(liveOrigin)))
  ) {
    return dlOrigin;
  }
  return "";
}

// Sanitized snapshot handed to the web UI. NEVER includes account secrets
// (salt / passHash / tokenHashes) — only the public profile surface.
export function buildWebSnapshot(playerId) {
  const profile = profiles.getProfile(playerId);
  if (!profile) return null;
  ensureProfileShape(profile);
  const rs = canRespecNow(playerId);
  return {
    playerId,
    mapName: String(reze.server.mapName || ""),
    respec: {
      canRespecNow: rs.ok,
      reason: rs.reason,
      nodeCostAp: respecApCost(profile, "node"),
      fullCostAp: respecApCost(profile, "full"),
      freeUntilLevel: num(getRpgConfig().respec.free_until_level, 10),
    },
    profile: {
      profileId: profile.profileId,
      lastName: profile.lastName || "Player",
      playtimeSec: num(profile.playtimeSec, 0),
      accountLocked: profiles.isProfileLocked(profile),
      username: (profile.account && profile.account.username) || "",
      economy: {
        credits: num(profile.economy.credits, 0),
        xp: num(profile.economy.xp, 0),
        level: num(profile.economy.level, 1),
        nextLevelXp: typeof economy.getNextLevelXp === "function" ? economy.getNextLevelXp(playerId) : 100,
      },
      career: profile.career || {},
      featsUnlocked: (profile.featsUnlocked || []).slice(),
    },
    human: treeSnapshot(profile, "human"),
    zombie: treeSnapshot(profile, "zombie"),
    feats: getFeatDefs().map((f) => ({ ...f, progress: getFeatProgress(profile, f.id) })),
    leaderboard: {
      level: profiles.getLeaderboard("level", 10),
      escapes: profiles.getLeaderboard("escapes", 10),
      infects: profiles.getLeaderboard("infects", 10),
      bosses: profiles.getLeaderboard("bosses", 10),
      damage: profiles.getLeaderboard("damage", 10),
    },
  };
}

function writeSessionFile(sess, snapshot) {
  reze.server.writeFileAtomic(
    `${SESSIONS_DIR}/${sess.token}.json`,
    JSON.stringify({
      token: sess.token,
      playerId: sess.playerId,
      profileId: sess.profileId,
      clientIp: sess.clientIp || "",
      expiresAt: sess.expiresAt,
      snapshot,
    }),
    false
  );
}

export function createWebSession(playerId) {
  const profile = profiles.getProfile(playerId);
  if (!profile) return null;
  ensureProfileShape(profile);
  const nowSec = Math.floor(Date.now() / 1000);
  const p = reze.players.byId(playerId);
  const webPlayer = p && p.bot ? { ip: "127.0.0.1" } : p;
  const baseUrl = resolveWebBaseUrl(webPlayer);
  if (!baseUrl) return null;
  const clientIp = normalizeClientIp(webPlayer?.ip);

  // re-use a still-valid token for this (playerId, profileId) pair
  let token = null;
  for (const [t, s] of webSessions) {
    if (s.playerId === playerId && s.profileId === profile.profileId && s.expiresAt > nowSec) {
      token = t;
      break;
    }
  }
  if (!token) {
    token = randomHex(16); // 32 hex chars, CSPRNG when the binary provides it
  }
  const expiresAt = nowSec + SESSION_TTL_SEC;
  const sess = { token, playerId, profileId: profile.profileId, clientIp, expiresAt };
  webSessions.set(token, sess);

  const snapshot = buildWebSnapshot(playerId);
  writeSessionFile(sess, snapshot);
  return { token, expiresAt, url: `${baseUrl}/rpg#t=${token}`, snapshot };
}

function expireStaleWebSessions() {
  const nowMs = Date.now();
  const nowSec = Math.floor(nowMs / 1000);
  for (const [t, s] of webSessions) {
    if (s.expiresAt <= nowSec) {
      webSessions.delete(t);
      reze.server.deleteFile(`${SESSIONS_DIR}/${t}.json`);
    }
  }

  // Sweep SESSIONS_DIR on disk: delete session files whose expiresAt has passed
  // so orphaned post-crash session files (never registered in webSessions) are cleaned
  let sessionFiles = [];
  try {
    sessionFiles = reze.server.listDir(SESSIONS_DIR) || [];
  } catch (_err) {
    sessionFiles = [];
  }
  for (const f of sessionFiles) {
    if (!f.endsWith(".json")) continue;
    const token = f.slice(0, -".json".length);
    if (webSessions.has(token)) continue; // live session — handled above
    let expired = true;
    try {
      const raw = reze.server.readFile(`${SESSIONS_DIR}/${f}`);
      if (raw !== null) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed.expiresAt === "number" && parsed.expiresAt > nowSec) {
          expired = false;
        }
      }
    } catch (_err) {
      expired = true; // unreadable/corrupt orphan -> remove
    }
    if (expired) reze.server.deleteFile(`${SESSIONS_DIR}/${f}`);
  }

  // Sweep BRIDGE_DIR: delete res_*.json response files older than 30 s
  let bridgeFiles = [];
  try {
    bridgeFiles = reze.server.listDir(BRIDGE_DIR) || [];
  } catch (_err) {
    bridgeFiles = [];
  }
  const seenNow = new Set();
  for (const f of bridgeFiles) {
    if (!f.startsWith("res_") || !f.endsWith(".json")) continue;
    seenNow.add(f);
    const firstSeen = resSeenAt.get(f);
    if (firstSeen === undefined) {
      resSeenAt.set(f, nowMs);
    } else if (nowMs - firstSeen > 30000) {
      reze.server.deleteFile(`${BRIDGE_DIR}/${f}`);
      resSeenAt.delete(f);
    }
  }
  // clean resSeenAt entries when their files disappear
  for (const f of [...resSeenAt.keys()]) {
    if (!seenNow.has(f)) resSeenAt.delete(f);
  }
}

function cleanupWebSessionsForPlayer(playerId) {
  for (const [t, s] of webSessions) {
    if (s.playerId === playerId) {
      webSessions.delete(t);
      reze.server.deleteFile(`${SESSIONS_DIR}/${t}.json`);
    }
  }
}

/**
 * Rotate a live session to a fresh token (guest -> authenticated session
 * fixation guard): delete the old map entry + old session file, re-key the
 * session object under the new token, and return the new token. The caller
 * must write the new session file and hand `newToken` back to the client.
 */
function rotateWebSessionToken(sess) {
  const oldToken = sess.token;
  const newToken = randomHex(24);
  webSessions.delete(oldToken);
  try {
    reze.server.deleteFile(`${SESSIONS_DIR}/${oldToken}.json`);
  } catch (_err) {
    // best-effort cleanup; the stale-file sweep will also remove it
  }
  sess.token = newToken;
  webSessions.set(newToken, sess);
  return newToken;
}

function unsubscribeWebListeners() {
  while (webUnsubs.length > 0) {
    const fn = webUnsubs.pop();
    try {
      if (typeof fn === "function") fn();
    } catch (_err) {
      // best-effort teardown
    }
  }
}

export function cleanupRpgWebSessions() {
  unsubscribeWebListeners();
  for (const [t] of webSessions) {
    reze.server.deleteFile(`${SESSIONS_DIR}/${t}.json`);
  }
  webSessions.clear();
  resSeenAt.clear();
  lastSessionSweepMs = 0;
  lastBridgePollMs = 0;
}

// MOTD launcher: opens the web Skill Tree in the player's MOTD window and
// falls back to the in-game keyboard menu when the web bridge is disabled.
export function openRpgMotd(playerId) {
  const p = reze.players.byId(playerId);
  if (!p || !p.connected || p.bot) return false;
  if (!isRpgEnabled()) {
    p.chat(i18n.t(playerId, "rpg.disabled"));
    return false;
  }
  if (Boolean(cfg.get("rpg.web.enabled", true)) && typeof p.showMotd === "function") {
    const sess = createWebSession(playerId);
    if (sess) {
      const rawUrl = String(sess.url || "");
      const safeUrl = escapeHtml(rawUrl); // HTML-escape &, ", <, > for MOTD embedding
      const jsUrl = JSON.stringify(rawUrl).replace(/</g, "\\u003c"); // JS-string safe
      const html =
        `<!doctype html><html><head><meta http-equiv="refresh" content="0;url=${safeUrl}">` +
        `<title>ReZE RPG</title></head>` +
        `<body style="background:#090c12;color:#f0c050;font-family:sans-serif;text-align:center;padding-top:40px">` +
        `<h3>Opening ReZE RPG Skill Tree...</h3>` +
        `<p><a style="color:#6cf" href="${safeUrl}">Click here if not redirected</a></p>` +
        `<p style="color:#8fa3c8;font-size:12px">${safeUrl}</p>` +
        `<script>window.location.replace(${jsUrl});</script></body></html>`;
      p.showMotd("ReZE RPG Skill Tree", html);
      p.chat(i18n.t(playerId, "rpg.web_opened"));
      return true;
    }
  }
  return openRpgMenu(playerId, "root", 0);
}

// Polls the bridge directory for `req_<id>.json` files from the web UI,
// executes the action against the live session, and writes `res_<id>.json`.
export function pollWebBridge() {
  const tok = reze.perf.begin("rpg.pollWebBridge");
  try {
    const nowMs = Date.now();
    if (nowMs - lastSessionSweepMs > 5000) {
      lastSessionSweepMs = nowMs;
      expireStaleWebSessions();
    }

    let entries = [];
    try {
      entries = reze.server.listDir(BRIDGE_DIR) || [];
    } catch (_err) {
      entries = [];
    }

    const reqRe = /^req_([a-zA-Z0-9_-]{8,48})\.json$/;
    for (const entry of entries) {
      const m = reqRe.exec(entry);
      if (!m) continue;
      const reqId = m[1];
      const reqPath = `${BRIDGE_DIR}/${entry}`;
      let raw = null;
      try {
        raw = reze.server.readFile(reqPath);
      } catch (_err) {
        raw = null;
      }
      reze.server.deleteFile(reqPath); // consume the request immediately
      if (raw == null) continue;

      let req = null;
      try {
        req = JSON.parse(raw);
      } catch (_err) {
        req = null;
      }
      const resPath = `${BRIDGE_DIR}/res_${reqId}.json`;
      if (!req || typeof req !== "object") {
        reze.server.writeFileAtomic(resPath, JSON.stringify({ ok: false, reason: "bad_request", snapshot: null }), false);
        continue;
      }

      const nowSec = Math.floor(Date.now() / 1000);
      const sess = webSessions.get(String(req.token || ""));
      const slot = sess ? reze.players.byId(sess.playerId) : null;
      if (!sess || sess.expiresAt <= nowSec || !slot || !slot.connected) {
        reze.server.writeFileAtomic(
          resPath,
          JSON.stringify({ ok: false, reason: "invalid_or_expired_session", snapshot: null }),
          false
        );
        continue;
      }

      const writeBridgeResponse = (targetSess, targetResPath, res, tokenToEmit, tsSec) => {
        targetSess.expiresAt = tsSec + SESSION_TTL_SEC;
        const snap = buildWebSnapshot(targetSess.playerId);
        writeSessionFile(targetSess, snap);
        const payload = {
          ok: Boolean(res && res.ok),
          reason: (res && res.reason) || "",
          snapshot: snap,
        };
        if (tokenToEmit) payload.newToken = tokenToEmit;
        reze.server.writeFileAtomic(targetResPath, JSON.stringify(payload), false);
      };

      const action = String(req.action || "");
      const treeKey = String(req.treeKey || "human");
      const nodeId = String(req.nodeId || "");
      try {
        if (action === "register" || action === "login") {
          const origToken = sess.token;
          const origPlayerId = sess.playerId;
          const origUserId = slot.userId;
          const pl = reze.players.byId(origPlayerId);
          let pendingAuth = null;

          if (action === "register") {
            if (pl && pl.connected && !pl.bot && typeof profiles.registerAccountAsync === "function") {
              pendingAuth = profiles.registerAccountAsync(origPlayerId, req.username, req.password);
            } else if (sess.profileId && typeof profiles.registerProfileAccountAsync === "function") {
              // bot / synthetic test slot: register directly on the bound profile
              pendingAuth = profiles.registerProfileAccountAsync(sess.profileId, req.username, req.password);
            } else {
              pendingAuth = Promise.resolve({ ok: false, reason: "auth_unavailable" });
            }
          } else {
            if (pl && pl.connected && !pl.bot && typeof profiles.loginAccountAsync === "function") {
              pendingAuth = profiles.loginAccountAsync(origPlayerId, req.username, req.password);
            } else if (typeof profiles.verifyAccountLoginAsync === "function") {
              pendingAuth = profiles.verifyAccountLoginAsync(req.username, req.password).then((v) => (
                v && v.ok
                  ? { ok: true, reason: "logged in", profile: v.profile }
                  : { ok: false, reason: (v && v.reason) || "login_failed" }
              ));
            } else {
              pendingAuth = Promise.resolve({ ok: false, reason: "auth_unavailable" });
            }
          }

          pendingAuth
            .then((res) => {
              const curSlot = reze.players.byId(origPlayerId);
              if (webSessions.get(origToken) !== sess || !curSlot || !curSlot.connected || curSlot.userId !== origUserId) {
                reze.server.writeFileAtomic(
                  resPath,
                  JSON.stringify({ ok: false, reason: "invalid_or_expired_session", snapshot: null }),
                  false
                );
                return;
              }
              if (action === "login" && res && res.ok && res.profile && res.profile.profileId) {
                sess.profileId = res.profile.profileId;
              }
              // Successful auth rotates the session token (fixation guard).
              const rotatedToken = res && res.ok ? rotateWebSessionToken(sess) : "";
              writeBridgeResponse(sess, resPath, res, rotatedToken, Math.floor(Date.now() / 1000));
            })
            .catch((err) => {
              reze.server.error(`[ReZE RPG] web bridge error (${reqId}): ${err}`);
              reze.server.writeFileAtomic(
                resPath,
                JSON.stringify({ ok: false, reason: "internal_error", snapshot: null }),
                false
              );
            });
          continue;
        }

        let res = { ok: false, reason: "unknown_action" };
        switch (action) {
          case "allocate":
          case "refund":
          case "respec": {
            // account-swap guard: the session must still point at the profile bound
            // to this slot, otherwise a swapped account could write to the wrong profile
            const curProf = profiles.getProfile(sess.playerId);
            if (!curProf || (sess.profileId && curProf.profileId !== sess.profileId)) {
              res = { ok: false, reason: "profile_mismatch" };
              break;
            }
            if (action === "allocate") res = allocateNode(sess.playerId, treeKey, nodeId);
            else if (action === "refund") res = refundNode(sess.playerId, treeKey, nodeId);
            else res = respecTree(sess.playerId, treeKey);
            break;
          }
          case "refresh": {
            // Same account-swap guard as allocate/refund/respec.
            const curProf = profiles.getProfile(sess.playerId);
            if (!curProf || (sess.profileId && curProf.profileId !== sess.profileId)) {
              res = { ok: false, reason: "profile_mismatch" };
            } else {
              res = { ok: true, reason: "refreshed" };
            }
            break;
          }
          default:
            res = { ok: false, reason: "unknown_action" };
            break;
        }

        writeBridgeResponse(sess, resPath, res, "", nowSec);
      } catch (err) {
        reze.server.error(`[ReZE RPG] web bridge error (${reqId}): ${err}`);
        reze.server.writeFileAtomic(
          resPath,
          JSON.stringify({ ok: false, reason: "internal_error", snapshot: null }),
          false
        );
      }
    }
  } finally {
    reze.perf.end(tok);
  }
}

function pollWebBridgeOnTick() {
  // Directory scans are synchronous on the game frame. Keep direct callers
  // immediate while rate-limiting the recurring 10 Hz event listener.
  const nowMs = Date.now();
  const pollIntervalMs = webSessions.size > 0
    ? ACTIVE_BRIDGE_POLL_INTERVAL_MS
    : IDLE_BRIDGE_POLL_INTERVAL_MS;
  if (lastBridgePollMs > 0 && nowMs - lastBridgePollMs < pollIntervalMs) return;
  lastBridgePollMs = nowMs;
  pollWebBridge();
}

export function registerRpgWebListeners() {
  unsubscribeWebListeners();
  const track = (unsub) => {
    if (typeof unsub === "function") webUnsubs.push(unsub);
  };
  track(reze.on("tick_10hz", pollWebBridgeOnTick));
  track(reze.on("player_disconnect", (ev) => {
    if (ev && ev.playerId >= 1) cleanupWebSessionsForPlayer(ev.playerId);
  }));
}

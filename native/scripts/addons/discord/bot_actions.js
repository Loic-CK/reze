/**
 * ReZE Native — Discord Bot Inbox Action Handlers (`addons/discord/bot_actions.js`)
 *
 * Extended companion-bot actions dispatched via the atomic link inbox:
 * server status, profile stats, leaderboard, RPG info, and moderation
 * (kick, HWID ban/unban, map change, announce, lookup, role sync).
 * Never returns account secrets; sanitizes command/chat-bound strings and
 * routes map changes through `reze.server.changeMap` (HLDS rejects `changelevel`).
 */

import * as reze from "reze";
import * as cfg from "../../core/config.js";
import * as core from "../../core/engine.js";
import * as admin from "../../modules/admin.js";
import * as profiles from "../../modules/profiles.js";
import * as mapvote from "../mapvote.js";
import * as quests from "../retention/quests.js";
import { banHwid, getHwidBan, unbanHwid } from "../nextclient/hwid_bans.js";
import { createWebSession } from "../rpg/web.js";
import { isPlainObject, numOrUndef } from "../../core/utils.js";
import { buildServerStateSnapshot } from "./server_state.js";
import { getDiscordLinkByDiscordId, getDiscordLinkInfo } from "./link.js";

const DISCORD_SNOWFLAKE_RE = /^\d{17,22}$/;
const MAP_NAME_RE = /^[a-zA-Z0-9_-]{1,64}$/;
const LEADERBOARD_METRICS = ["level", "escapes", "damage", "bosses", "infects", "xp"];
const MAX_LOOKUP_MATCHES = 5;

/** Strip command/chat-breaking characters, collapse whitespace, clamp length. */
function sanitizeModerationText(raw, maxLen, fallback) {
  const cleaned = String(raw || "")
    .replace(/[\x00-\x1f\x7f"`;]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLen);
  return cleaned || fallback;
}

/** Strip control characters (incl. newlines) from an announcement body. */
function sanitizeAnnouncement(raw, maxLen) {
  return String(raw || "").replace(/[\x00-\x1f\x7f]/g, " ").replace(/\s+/g, " ").trim().slice(0, maxLen);
}

/** Resolve an online non-bot, non-HLTV player by `#slot`, `#userid`, slot, authId, or name. */
function findOnlineTarget(query) {
  const q = String(query || "").trim();
  if (!q) return null;
  const players = (reze.players?.all?.() || []).filter((p) => p && p.connected && !p.bot && !p.hltv);
  if (q.startsWith("#")) {
    const num = Number(q.slice(1));
    if (Number.isInteger(num) && num >= 1) {
      return players.find((p) => p.id === num) || players.find((p) => p.userId === num) || null;
    }
    return null;
  }
  if (/^\d{1,2}$/.test(q)) {
    const slot = Number(q);
    return players.find((p) => p.id === slot) || null;
  }

  const upper = q.toUpperCase();
  const byAuth = players.find((p) => String(p.authId || "").toUpperCase() === upper);
  if (byAuth) return byAuth;

  const lower = q.toLowerCase();
  const exact = players.find((p) => String(p.name || "").toLowerCase() === lower);
  if (exact) return exact;

  const partial = players.filter((p) => String(p.name || "").toLowerCase().includes(lower));
  return partial.length === 1 ? partial[0] : null;
}

/** Return the loaded profile bound to an online player slot, or null. */
function loadedProfileFor(p) {
  return (
    (typeof profiles.getLoadedProfile === "function" && profiles.getLoadedProfile(p.id)) ||
    (typeof profiles.getProfileForPlayerId === "function" && profiles.getProfileForPlayerId(p.id)) ||
    null
  );
}

/** Return the online non-bot player currently owning `profileId`, if any. */
function findOnlineOwner(profileId) {
  for (const p of reze.players?.all?.() || []) {
    if (!p || !p.connected || p.bot || p.hltv) continue;
    const prof = loadedProfileFor(p);
    if (prof && prof.profileId === profileId) return p;
  }
  return null;
}

function loadProfileById(profileId) {
  return (
    (typeof profiles.getProfileById === "function" && profiles.getProfileById(profileId)) ||
    (typeof profiles.loadProfileFile === "function" && profiles.loadProfileFile(profileId, false)) ||
    null
  );
}

function resolveProfileForStats(req) {
  if (req.discordId) {
    const link = getDiscordLinkByDiscordId(req.discordId);
    const profile = link && link.linked ? loadProfileById(link.profileId) : null;
    if (!profile) return { error: "not_linked" };
    return { profile };
  }
  const q = String(req.query || "").trim();
  if (!q) return { error: "profile_not_found" };
  const target = findOnlineTarget(q);
  if (target) {
    const profile = loadedProfileFor(target);
    if (profile) return { profile, onlinePlayer: target };
  }
  const profile = typeof profiles.getProfileById === "function" ? profiles.getProfileById(q) : null;
  if (!profile) return { error: "profile_not_found" };
  return { profile };
}

function buildQuestsSummary(profile, onlinePlayer) {
  try {
    if (onlinePlayer && typeof quests.getPlayerQuestProgress === "function") {
      const prog = quests.getPlayerQuestProgress(onlinePlayer.id);
      if (prog) {
        return {
          daily: Array.isArray(prog.daily) ? prog.daily : [],
          weekly: Array.isArray(prog.weekly) ? prog.weekly : [],
        };
      }
    }
    const active = typeof quests.getActiveQuests === "function" ? quests.getActiveQuests() : null;
    const ext = isPlainObject(profile?.extensions?.retention_quests) ? profile.extensions.retention_quests : null;
    const mapEntries = (list, periodMap) =>
      (Array.isArray(list) ? list : []).map((q) => {
        const rec = isPlainObject(periodMap?.[q.id]) ? periodMap[q.id] : null;
        const rawProgress = rec ? Math.max(0, Number(rec.progress) || 0) : 0;
        const completed = Boolean(rec && rec.completed);
        const target = Number(q.target) || 0;
        return { ...q, progress: completed ? target : Math.min(target, Math.floor(rawProgress)), completed };
      });
    return {
      daily: mapEntries(active?.daily, ext?.daily),
      weekly: mapEntries(active?.weekly, ext?.weekly),
    };
  } catch (_err) {
    return { daily: [], weekly: [] };
  }
}

function buildRanks(profileId) {
  const ranks = { level: null, escapes: null };
  for (const metric of ["level", "escapes"]) {
    try {
      const board = typeof profiles.getLeaderboard === "function" ? profiles.getLeaderboard(metric, 100) : [];
      if (!Array.isArray(board)) continue;
      const idx = board.findIndex((e) => e && e.profileId === profileId);
      ranks[metric] = idx >= 0 ? idx + 1 : null;
    } catch (_err) {}
  }
  return ranks;
}

function handleProfileStats(req) {
  const resolved = resolveProfileForStats(req);
  if (resolved.error) {
    return { ok: false, reason: req.discordId ? "not_linked" : "profile_not_found" };
  }
  const profile = resolved.profile;
  const onlinePlayer = resolved.onlinePlayer || findOnlineOwner(profile.profileId);
  const linkInfo = getDiscordLinkInfo(profile);
  return {
    ok: true,
    profile: {
      profileId: profile.profileId,
      lastName: String(profile.lastName || ""),
      online: Boolean(onlinePlayer),
      level: Number(profile.economy?.level) || 1,
      xp: Number(profile.economy?.xp) || 0,
      credits: Number(profile.economy?.credits) || 0,
      playtimeSec: Number(profile.playtimeSec) || 0,
      career: isPlainObject(profile.career) ? profile.career : {},
      featsCount: Array.isArray(profile.featsUnlocked) ? profile.featsUnlocked.length : 0,
      linkedDiscordId: linkInfo.discordId,
      freeVipFlags: linkInfo.freeVipFlags,
      roleFlags: linkInfo.roleFlags,
      quests: buildQuestsSummary(profile, onlinePlayer),
      ranks: buildRanks(profile.profileId),
    },
  };
}

function handleLeaderboard(req) {
  const requested = String(req.metric || "").toLowerCase();
  const metric = LEADERBOARD_METRICS.includes(requested) ? requested : "level";
  const rawLimit = numOrUndef(req.limit);
  const limit = rawLimit === undefined ? 10 : Math.max(1, Math.min(20, Math.trunc(rawLimit)));
  const board = typeof profiles.getLeaderboard === "function" ? profiles.getLeaderboard(metric, limit) : [];
  return { ok: true, metric, entries: Array.isArray(board) ? board : [] };
}

function handleRpgInfo(req) {
  const link = getDiscordLinkByDiscordId(req.discordId);
  if (!link || !link.linked) return { ok: false, reason: "not_linked" };
  const profile = loadProfileById(link.profileId);
  if (!profile) return { ok: false, reason: "not_linked" };

  const rpg = isPlainObject(profile.rpg) ? profile.rpg : {};
  const humanAllocated = Array.isArray(rpg.humanAllocated) ? rpg.humanAllocated : [];
  const zombieAllocated = Array.isArray(rpg.zombieAllocated) ? rpg.zombieAllocated : [];
  const onlinePlayer = findOnlineOwner(profile.profileId);

  let webUrl = "";
  let webExpiresAt = 0;
  if (onlinePlayer && cfg.get("rpg.web.enabled", true)) {
    try {
      const sess = typeof createWebSession === "function" ? createWebSession(onlinePlayer.id) : null;
      if (sess?.url) {
        webUrl = String(sess.url);
        webExpiresAt = Number(sess.expiresAt) || 0;
      }
    } catch (_err) {}
  }

  return {
    ok: true,
    profileId: profile.profileId,
    lastName: String(profile.lastName || "Player"),
    level: Number(profile.economy?.level) || 1,
    credits: Number(profile.economy?.credits) || 0,
    online: Boolean(onlinePlayer),
    humanAllocated,
    zombieAllocated,
    humanNodesCount: humanAllocated.length,
    zombieNodesCount: zombieAllocated.length,
    featsUnlockedCount: Array.isArray(profile.featsUnlocked) ? profile.featsUnlocked.length : 0,
    webUrl,
    webExpiresAt,
  };
}

function handleModKick(req) {
  const target = findOnlineTarget(req.target);
  if (!target) return { ok: false, reason: "target_not_found" };
  const reason = sanitizeModerationText(req.reason, 120, "Kicked via Discord");
  const actor = sanitizeModerationText(req.actor, 48, "discord");
  if (Number(target.userId) > 0) {
    reze.server?.command?.(`kick #${target.userId} "${reason}"`);
  }
  core.emit?.("admin_alert", {
    action: "kick",
    title: "Discord Moderation: Kick",
    adminName: `Discord:${actor}`,
    targetName: String(target.name || ""),
    reason,
  });
  return {
    ok: true,
    targetName: String(target.name || ""),
    targetId: target.id,
    authId: String(target.authId || ""),
    reason,
  };
}

function handleModBanHwid(req) {
  const reason = sanitizeModerationText(req.reason, 120, "Banned via Discord");
  const actor = sanitizeModerationText(req.actor, 48, "discord");
  const target = req.target ? findOnlineTarget(req.target) : null;
  const hwidRaw = String(req.hwid || "").trim() || String(target?.nextClient?.hwid || "").trim();
  const res = banHwid(hwidRaw, {
    reason,
    bannedBy: `Discord:${actor}`,
    targetName: target?.name || String(req.targetName || ""),
    targetAuthId: target?.authId || String(req.targetAuthId || ""),
  });
  if (!res || !res.ok) {
    return { ok: false, reason: "invalid_hwid", error: res?.error || "ban_failed" };
  }
  core.emit?.("admin_alert", {
    action: "ban_hwid",
    title: "Discord Moderation: HWID Ban",
    adminName: `Discord:${actor}`,
    targetName: target?.name || String(res.hwid || "").slice(0, 12),
    reason,
  });
  return {
    ok: true,
    hwid: res.hwid,
    targetName: target?.name || res.record?.targetName || "",
    kickedCount: res.kickedCount || 0,
    reason,
  };
}

function handleModUnbanHwid(req) {
  const actor = sanitizeModerationText(req.actor, 48, "discord");
  const res = unbanHwid(req.hwid);
  if (!res || !res.ok) {
    const err = String(res?.error || "");
    const notFound = err.includes("No matching") || err.toLowerCase().includes("not found");
    return { ok: false, reason: notFound ? "not_found" : "invalid_hwid", error: err };
  }
  core.emit?.("admin_alert", {
    action: "unban_hwid",
    title: "Discord Moderation: HWID Unban",
    adminName: `Discord:${actor}`,
    targetName: String(res.record?.hwid || req.hwid || "").slice(0, 12),
    reason: "HWID unbanned via Discord",
  });
  return { ok: true, hwid: res.record?.hwid || String(req.hwid || ""), removed: true };
}

function handleModMap(req) {
  const rawMap = String(req.mapName || req.map || "").trim();
  if (!MAP_NAME_RE.test(rawMap)) return { ok: false, reason: "invalid_map" };
  let available = [];
  try {
    available = typeof mapvote.getAvailableMaps === "function" ? mapvote.getAvailableMaps() : [];
  } catch (_err) {
    available = [];
  }
  const canonical = (Array.isArray(available) ? available : []).find(
    (m) => String(m).toLowerCase() === rawMap.toLowerCase()
  );
  if (!canonical) return { ok: false, reason: "map_not_available" };

  const actor = sanitizeModerationText(req.actor, 48, "discord");
  const previousMap = String(reze.server?.mapName || "");
  reze.hud?.chat?.(0, `^4[Discord]^1 Changing map to ^3${canonical}^1 (requested by ${actor})`);
  reze.setTimeout(() => {
    reze.server?.changeMap?.(canonical);
  }, 0);
  core.emit?.("admin_alert", {
    action: "change_map",
    title: "Discord Moderation: Map Change",
    adminName: `Discord:${actor}`,
    reason: `Changing map to ${canonical}`,
  });
  return { ok: true, mapName: canonical, previousMap };
}

function handleModAnnounce(req) {
  const message = sanitizeAnnouncement(req.message, 180);
  if (!message) return { ok: false, reason: "empty_message" };
  const actor = sanitizeModerationText(req.actor, 48, "discord");
  reze.hud?.chat?.(0, `^4[Discord]^1 ${actor}: ^3${message}`);
  return { ok: true, message };
}

function handleModLookup(req) {
  const query = String(req.query || "").trim();
  if (!query) return { ok: false, reason: "empty_query" };

  const matches = [];
  const seen = new Set();
  const pushMatch = (profile, player) => {
    if (!profile || !profile.profileId || seen.has(profile.profileId)) return;
    seen.add(profile.profileId);
    if (matches.length >= MAX_LOOKUP_MATCHES) return;
    const linkInfo = getDiscordLinkInfo(profile);
    const hwid = player ? String(player.nextClient?.hwid || "").trim() : "";
    const ban = hwid && typeof getHwidBan === "function" ? getHwidBan(hwid) : null;
    matches.push({
      profileId: profile.profileId,
      lastName: String(profile.lastName || ""),
      online: Boolean(player),
      slot: player ? Number(player.id) : null,
      authIds: Array.isArray(profile.authIds) ? profile.authIds.map((a) => String(a)) : [],
      linkedDiscordId: linkInfo.discordId,
      freeVipFlags: linkInfo.freeVipFlags,
      roleFlags: linkInfo.roleFlags,
      verified: Boolean(player?.nextClient?.verified),
      hwid,
      hwidBanned: Boolean(ban),
      hwidBanReason: ban ? String(ban.reason || "") : "",
      level: Number(profile.economy?.level) || 1,
      escapes: Number(profile.career?.escapes) || 0,
    });
  };

  const target = findOnlineTarget(query);
  if (target) {
    const prof = loadedProfileFor(target);
    if (prof) pushMatch(prof, target);
  }

  if (matches.length < MAX_LOOKUP_MATCHES && DISCORD_SNOWFLAKE_RE.test(query)) {
    const link = getDiscordLinkByDiscordId(query);
    if (link && link.linked) {
      const prof = loadProfileById(link.profileId);
      if (prof) pushMatch(prof, findOnlineOwner(prof.profileId));
    }
  }

  if (matches.length < MAX_LOOKUP_MATCHES) {
    const prof = loadProfileById(query);
    if (prof) pushMatch(prof, findOnlineOwner(prof.profileId));
  }

  if (matches.length < MAX_LOOKUP_MATCHES && !query.startsWith("#") && !/^\d+$/.test(query)) {
    const lower = query.toLowerCase();
    const players = (reze.players?.all?.() || []).filter((p) => p && p.connected && !p.bot && !p.hltv);
    for (const p of players) {
      if (matches.length >= MAX_LOOKUP_MATCHES) break;
      if (!String(p.name || "").toLowerCase().includes(lower)) continue;
      const prof = loadedProfileFor(p);
      if (prof) pushMatch(prof, p);
    }
  }

  return { ok: true, matches };
}

function handleRoleSync(req) {
  const discordId = String(req.discordId || "").trim();
  if (!DISCORD_SNOWFLAKE_RE.test(discordId)) return { ok: false, reason: "invalid_discord_id" };
  const link = getDiscordLinkByDiscordId(discordId);
  if (!link || !link.linked) return { ok: false, reason: "not_linked" };
  const profile = loadProfileById(link.profileId);
  if (!profile) return { ok: false, reason: "not_linked" };

  const safeFlags = admin.filterSafeDynamicFlags(String(req.flags || ""));
  if (typeof profiles.updateExtension === "function") {
    profiles.updateExtension(profile, "discord", { roleFlags: safeFlags });
  }
  if (findOnlineOwner(profile.profileId) && typeof profiles.saveProfileNow === "function") {
    profiles.saveProfileNow(profile);
  } else if (typeof profiles.markDirty === "function") {
    profiles.markDirty(profile.profileId);
  }
  return { ok: true, profileId: profile.profileId, roleFlags: safeFlags };
}

/**
 * Create the Discord bot action handler map. Each handler receives the raw
 * inbox request (`req`) and the current epoch seconds (`nowSec`).
 */
export function createBotActionHandlers() {
  return {
    server_status: () => ({ ok: true, state: buildServerStateSnapshot() }),
    profile_stats: handleProfileStats,
    leaderboard: handleLeaderboard,
    rpg_info: handleRpgInfo,
    mod_kick: handleModKick,
    mod_ban_hwid: handleModBanHwid,
    mod_unban_hwid: handleModUnbanHwid,
    mod_map: handleModMap,
    mod_announce: handleModAnnounce,
    mod_lookup: handleModLookup,
    role_sync: handleRoleSync,
  };
}

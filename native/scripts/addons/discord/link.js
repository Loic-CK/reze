/**
 * ReZE Native — `/linkdiscord` One-Time Code & Verified Free-VIP Loop (`addons/discord/link.js`)
 *
 * Issues cryptographic one-time verification codes persisted via `writeFileAtomic`,
 * binds confirmed Discord IDs into `profile.extensions.discord`, and grants
 * safe non-admin Free-VIP flags through `admin.registerDynamicFlagProvider`.
 */

import * as reze from "reze";
import * as cfg from "../../core/config.js";
import * as commands from "../../core/commands.js";
import * as i18n from "../../core/i18n.js";
import * as admin from "../../modules/admin.js";
import * as profiles from "../../modules/profiles.js";
import { FORBIDDEN_KEYS, isPlainObject, numOrUndef } from "../../core/utils.js";
import {
  cleanupDiscordLinkInbox,
  initDiscordLinkInbox,
  pollDiscordLinkInbox,
} from "./link_inbox.js";

export { pollDiscordLinkInbox };

export const PENDING_LINKS_PATH = "addons/reze/data/discord_links_pending.json";
export const DISCORD_LINKS_INDEX_PATH = "addons/reze/data/discord_links_index.json";
const DISCORD_EXT_NS = "discord";
const DISCORD_SNOWFLAKE_RE = /^\d{17,22}$/;
const LINK_CODE_RE = /^[A-Z0-9]{6,32}$/;

let initialized = false;
let unsubs = [];
let unregExt = null;
let unregVipProvider = null;
let pendingLoaded = false;
let indexLoaded = false;
const pendingByCode = new Map();
const indexByDiscordId = new Map();

/** Read and normalize `retention.discord.link` configuration. */
export function getDiscordLinkConfig() {
  const retention = cfg.getDomain("retention");
  const discord = isPlainObject(retention?.discord) ? retention.discord : {};
  const raw = isPlainObject(discord.link) ? discord.link : {};
  const ttl = numOrUndef(raw.code_ttl_seconds);
  const len = numOrUndef(raw.code_length);
  const rawFlags = typeof raw.free_vip_flags === "string" ? raw.free_vip_flags.trim() : "t";

  return {
    enabled: raw.enabled !== undefined ? Boolean(raw.enabled) : true,
    codeTtlSeconds: ttl !== undefined ? Math.max(30, Math.min(86400, Math.trunc(ttl))) : 600,
    codeLength: len !== undefined ? Math.max(6, Math.min(32, Math.trunc(len))) : 8,
    freeVipFlags: admin.filterSafeDynamicFlags(rawFlags),
  };
}

function nowEpochSec(override = null) {
  const n = numOrUndef(override);
  if (n !== undefined) return Math.trunc(n);
  return Math.floor(Date.now() / 1000);
}

function pruneExpiredPending(now) {
  let pruned = false;
  for (const [code, rec] of pendingByCode.entries()) {
    if (!rec || rec.expiresAt <= now) {
      pendingByCode.delete(code);
      pruned = true;
    }
  }
  return pruned;
}

function loadPendingLinks(force = false, now = nowEpochSec()) {
  if (pendingLoaded && !force) {
    if (pruneExpiredPending(now)) savePendingLinks();
    return pendingByCode;
  }
  pendingByCode.clear();
  pendingLoaded = true;

  if (typeof reze.server?.readFile !== "function") return pendingByCode;
  const raw = reze.server.readFile(PENDING_LINKS_PATH);
  if (!raw || !String(raw).trim()) return pendingByCode;

  try {
    const parsed = JSON.parse(String(raw));
    const entries = isPlainObject(parsed?.pending) ? Object.entries(parsed.pending) : [];
    for (const [key, val] of entries) {
      if (FORBIDDEN_KEYS.has(key) || !isPlainObject(val)) continue;
      const code = String(val.code || key).trim().toUpperCase();
      const profileId = String(val.profileId || "").trim();
      const expiresAt = Number(val.expiresAt) || 0;
      if (!LINK_CODE_RE.test(code) || !profileId || expiresAt <= now) continue;
      pendingByCode.set(code, {
        code,
        profileId,
        playerName: String(val.playerName || "").trim(),
        authId: String(val.authId || "").trim(),
        createdAt: Number(val.createdAt) || 0,
        expiresAt: Math.trunc(expiresAt),
      });
    }
  } catch (err) {
    reze.server?.error?.(`[ReZE Discord] Failed to parse ${PENDING_LINKS_PATH}: ${err}`);
  }
  return pendingByCode;
}

function savePendingLinks() {
  const writer =
    typeof reze.server?.writeFileAtomic === "function"
      ? (p, c) => reze.server.writeFileAtomic(p, c, true)
      : typeof reze.server?.writeFile === "function"
        ? (p, c) => reze.server.writeFile(p, c)
        : null;
  if (!writer) return false;

  const pendingObj = {};
  for (const code of [...pendingByCode.keys()].sort()) {
    pendingObj[code] = pendingByCode.get(code);
  }
  const payload = JSON.stringify({ version: 1, pending: pendingObj }, null, 2) + "\n";
  return Boolean(writer(PENDING_LINKS_PATH, payload));
}

function loadLinkIndex(force = false) {
  if (indexLoaded && !force) return indexByDiscordId;
  indexByDiscordId.clear();
  indexLoaded = true;

  if (typeof reze.server?.readFile !== "function") return indexByDiscordId;
  const raw = reze.server.readFile(DISCORD_LINKS_INDEX_PATH);
  if (!raw || !String(raw).trim()) return indexByDiscordId;

  try {
    const parsed = JSON.parse(String(raw));
    const entries = isPlainObject(parsed?.byDiscordId) ? Object.entries(parsed.byDiscordId) : [];
    for (const [rawId, rawProfId] of entries) {
      if (FORBIDDEN_KEYS.has(rawId)) continue;
      const discordId = String(rawId || "").trim();
      const profileId = String(rawProfId || "").trim();
      if (!DISCORD_SNOWFLAKE_RE.test(discordId) || !profileId) continue;
      indexByDiscordId.set(discordId, profileId);
    }
  } catch (err) {
    reze.server?.error?.(`[ReZE Discord] Failed to parse ${DISCORD_LINKS_INDEX_PATH}: ${err}`);
  }
  return indexByDiscordId;
}

function saveLinkIndex() {
  const writer =
    typeof reze.server?.writeFileAtomic === "function"
      ? (p, c) => reze.server.writeFileAtomic(p, c, true)
      : typeof reze.server?.writeFile === "function"
        ? (p, c) => reze.server.writeFile(p, c)
        : null;
  if (!writer) return false;

  const byDiscordId = {};
  for (const discordId of [...indexByDiscordId.keys()].sort()) {
    byDiscordId[discordId] = indexByDiscordId.get(discordId);
  }
  const payload = JSON.stringify({ version: 1, byDiscordId }, null, 2) + "\n";
  return Boolean(writer(DISCORD_LINKS_INDEX_PATH, payload));
}

function loadProfileByIdAny(profileId) {
  const onlineMatches = findOnlinePlayersByProfileId(profileId);
  if (onlineMatches[0]?.profile) return onlineMatches[0].profile;
  return profiles.getProfileById?.(profileId) || profiles.loadProfileFile?.(profileId, false) || null;
}

function readLinkExtension(profile) {
  if (!profile) return null;
  const ext = profiles.getExtension(profile, DISCORD_EXT_NS);
  const discordId = String(ext?.discordId || "").trim();
  const linkedAt = Number.isFinite(Number(ext?.linkedAt)) ? Math.trunc(Number(ext.linkedAt)) : 0;
  const roleFlags = admin.filterSafeDynamicFlags(String(ext?.roleFlags || ""));
  return { discordId, linkedAt, roleFlags };
}

/** Return Discord link metadata and active Free-VIP flags for a player or profile. */
export function getDiscordLinkInfo(playerIdOrProfile) {
  const lCfg = getDiscordLinkConfig();
  const ext = readLinkExtension(playerIdOrProfile);
  const valid = Boolean(ext && DISCORD_SNOWFLAKE_RE.test(ext.discordId));
  return {
    linked: valid,
    discordId: valid ? ext.discordId : "",
    linkedAt: valid ? ext.linkedAt : 0,
    freeVipFlags: lCfg.enabled && valid ? lCfg.freeVipFlags : "",
    roleFlags: valid ? ext.roleFlags : "",
  };
}

/** Generate and persist a one-time `/linkdiscord` verification code for `playerId`. */
export function createDiscordLinkCode(playerId, opts = {}) {
  const lCfg = getDiscordLinkConfig();
  if (!lCfg.enabled) {
    return { ok: false, reason: "link_disabled" };
  }

  const pid = Number(playerId);
  const profile = Number.isInteger(pid) && pid >= 1 ? profiles.getProfileForPlayerId(pid) : null;
  if (!profile || !profile.profileId) {
    return { ok: false, reason: "no_profile" };
  }

  const existing = readLinkExtension(profile);
  if (existing && DISCORD_SNOWFLAKE_RE.test(existing.discordId)) {
    return {
      ok: false,
      reason: "already_linked",
      discordId: existing.discordId,
      freeVipFlags: lCfg.freeVipFlags,
    };
  }

  if (typeof reze.server?.randomHex !== "function") {
    return { ok: false, reason: "random_unavailable" };
  }
  const hex = String(reze.server.randomHex(Math.ceil(lCfg.codeLength / 2)) || "").toUpperCase();
  const code = hex.slice(0, lCfg.codeLength);
  if (!LINK_CODE_RE.test(code)) {
    return { ok: false, reason: "random_unavailable" };
  }

  const now = nowEpochSec(opts.nowSec);
  loadPendingLinks(false, now);
  for (const [oldCode, rec] of pendingByCode.entries()) {
    if (rec.profileId === profile.profileId) {
      pendingByCode.delete(oldCode);
    }
  }

  const player = reze.players?.byId?.(pid);
  const expiresAt = now + lCfg.codeTtlSeconds;
  pendingByCode.set(code, {
    code,
    profileId: profile.profileId,
    playerName: String(player?.name || profile.lastName || "").trim(),
    authId: String(player?.authId || "").trim(),
    createdAt: now,
    expiresAt,
  });

  if (!savePendingLinks()) {
    pendingByCode.delete(code);
    return { ok: false, reason: "write_failed" };
  }

  return {
    ok: true,
    code,
    expiresAt,
    ttlSeconds: lCfg.codeTtlSeconds,
    profileId: profile.profileId,
  };
}

function findOnlinePlayersByProfileId(profileId) {
  const matches = [];
  for (const p of reze.players?.all?.() || []) {
    if (!p || !p.connected || p.bot || p.hltv) continue;
    const loaded = profiles.getLoadedProfile?.(p.id) || profiles.getProfileForPlayerId(p.id);
    if (loaded && loaded.profileId === profileId) {
      matches.push({ player: p, profile: loaded });
    }
  }
  return matches;
}

/**
 * Confirm a pending one-time `/linkdiscord` code and bind `discordId` to the profile.
 */
export function confirmDiscordLink(rawCode, rawDiscordId, opts = {}) {
  const lCfg = getDiscordLinkConfig();
  if (!lCfg.enabled) {
    return { ok: false, reason: "link_disabled" };
  }

  const code = String(rawCode || "").trim().toUpperCase();
  const discordId = String(rawDiscordId || "").trim();
  if (!LINK_CODE_RE.test(code)) {
    return { ok: false, reason: "invalid_code" };
  }
  if (!DISCORD_SNOWFLAKE_RE.test(discordId)) {
    return { ok: false, reason: "invalid_discord_id" };
  }

  const now = nowEpochSec(opts.nowSec);
  loadPendingLinks(false, now);
  const entry = pendingByCode.get(code);
  if (!entry || entry.expiresAt <= now) {
    if (entry) {
      pendingByCode.delete(code);
      savePendingLinks();
    }
    return { ok: false, reason: "invalid_or_expired_code" };
  }

  const onlineMatches = findOnlinePlayersByProfileId(entry.profileId);
  const profile =
    onlineMatches[0]?.profile ||
    profiles.getProfileById?.(entry.profileId) ||
    profiles.loadProfileFile?.(entry.profileId, false) ||
    null;
  if (!profile) {
    pendingByCode.delete(code);
    savePendingLinks();
    return { ok: false, reason: "profile_not_found" };
  }

  loadLinkIndex(false);
  let indexDirty = false;
  const existingProfileId = indexByDiscordId.get(discordId);
  if (existingProfileId && existingProfileId !== profile.profileId) {
    const existingProf = loadProfileByIdAny(existingProfileId);
    const existingExt = readLinkExtension(existingProf);
    if (existingExt && existingExt.discordId === discordId) {
      return {
        ok: false,
        reason: "discord_already_linked",
        profileId: existingProfileId,
      };
    }
    indexByDiscordId.delete(discordId);
    indexDirty = true;
  }

  const prevExt = readLinkExtension(profile);
  if (prevExt && DISCORD_SNOWFLAKE_RE.test(prevExt.discordId) && prevExt.discordId !== discordId) {
    if (indexByDiscordId.get(prevExt.discordId) === profile.profileId) {
      indexByDiscordId.delete(prevExt.discordId);
      indexDirty = true;
    }
  }

  profiles.setExtension(profile, DISCORD_EXT_NS, { discordId, linkedAt: now });
  profiles.saveProfileNow(profile);
  if (indexByDiscordId.get(discordId) !== profile.profileId) {
    indexByDiscordId.set(discordId, profile.profileId);
    indexDirty = true;
  }
  if (indexDirty) saveLinkIndex();
  pendingByCode.delete(code);
  savePendingLinks();

  for (const { player } of onlineMatches) {
    if (typeof player.chat === "function") {
      player.chat(
        i18n.t(player.id, "discord.link_confirmed", {
          discordId,
          flags: lCfg.freeVipFlags || "-",
        })
      );
    }
  }

  return {
    ok: true,
    profileId: profile.profileId,
    discordId,
    playerName: String(profile.lastName || entry.playerName || ""),
    freeVipFlags: lCfg.freeVipFlags,
  };
}

function resolveProfileForUnlink(query) {
  const q = String(query || "").trim();
  if (!q) return null;

  const players = (reze.players?.all?.() || []).filter((p) => p && p.connected && !p.bot && !p.hltv);
  let targetPlayer = null;
  if (q.startsWith("#")) {
    const num = Number(q.slice(1));
    targetPlayer = players.find((p) => p.id === num) || players.find((p) => p.userId === num) || null;
  } else if (/^\d{1,2}$/.test(q)) {
    const slot = Number(q);
    targetPlayer = players.find((p) => p.id === slot) || null;
  } else {
    const upper = q.toUpperCase();
    const lower = q.toLowerCase();
    targetPlayer =
      players.find((p) => String(p.authId || "").toUpperCase() === upper) ||
      players.find((p) => String(p.name || "").toLowerCase() === lower) ||
      null;
  }
  if (targetPlayer) {
    return profiles.getLoadedProfile?.(targetPlayer.id) || profiles.getProfileForPlayerId(targetPlayer.id);
  }

  if (DISCORD_SNOWFLAKE_RE.test(q)) {
    for (const p of players) {
      const prof = profiles.getLoadedProfile?.(p.id) || profiles.getProfileForPlayerId(p.id);
      const ext = readLinkExtension(prof);
      if (ext && ext.discordId === q) return prof;
    }
    loadLinkIndex(false);
    const mappedId = indexByDiscordId.get(q);
    if (mappedId) {
      const indexedProf = loadProfileByIdAny(mappedId);
      if (indexedProf) return indexedProf;
    }
  }

  return profiles.getProfileById?.(q) || profiles.findProfileByKey?.(q) || null;
}

/** Unlink a Discord account from an online player or stored profile ID. */
export function unlinkDiscordAccount(targetArg) {
  const profile = resolveProfileForUnlink(targetArg);
  if (!profile) {
    return { ok: false, reason: "profile_not_found" };
  }
  const prev = readLinkExtension(profile);
  if (!prev || !DISCORD_SNOWFLAKE_RE.test(prev.discordId)) {
    return { ok: false, reason: "not_linked", profileId: profile.profileId };
  }

  profiles.setExtension(profile, DISCORD_EXT_NS, { discordId: "", linkedAt: 0, roleFlags: "" });
  profiles.saveProfileNow(profile);
  loadLinkIndex(false);
  if (indexByDiscordId.delete(prev.discordId)) {
    saveLinkIndex();
  }
  return {
    ok: true,
    profileId: profile.profileId,
    previousDiscordId: prev.discordId,
  };
}

/** Look up a linked profile and Free-VIP status by Discord snowflake ID (online or offline). */
export function getDiscordLinkByDiscordId(rawDiscordId) {
  const discordId = String(rawDiscordId || "").trim();
  const empty = {
    linked: false,
    profileId: "",
    playerName: "",
    discordId: "",
    linkedAt: 0,
    freeVipFlags: "",
    roleFlags: "",
  };
  if (!DISCORD_SNOWFLAKE_RE.test(discordId)) return empty;

  const lCfg = getDiscordLinkConfig();
  for (const p of reze.players?.all?.() || []) {
    if (!p || !p.connected || p.bot || p.hltv) continue;
    const prof = profiles.getLoadedProfile?.(p.id) || profiles.getProfileForPlayerId(p.id);
    const ext = readLinkExtension(prof);
    if (ext && ext.discordId === discordId && prof?.profileId) {
      return {
        linked: true,
        profileId: prof.profileId,
        playerName: String(p.name || prof.lastName || ""),
        discordId,
        linkedAt: ext.linkedAt,
        freeVipFlags: lCfg.enabled ? lCfg.freeVipFlags : "",
        roleFlags: lCfg.enabled ? ext.roleFlags : "",
      };
    }
  }

  loadLinkIndex(false);
  const mappedId = indexByDiscordId.get(discordId);
  if (!mappedId) return empty;
  const prof = loadProfileByIdAny(mappedId);
  const ext = readLinkExtension(prof);
  if (!prof || !ext || ext.discordId !== discordId) {
    indexByDiscordId.delete(discordId);
    saveLinkIndex();
    return empty;
  }
  return {
    linked: true,
    profileId: prof.profileId,
    playerName: String(prof.lastName || ""),
    discordId,
    linkedAt: ext.linkedAt,
    freeVipFlags: lCfg.enabled ? lCfg.freeVipFlags : "",
    roleFlags: lCfg.enabled ? ext.roleFlags : "",
  };
}

/** Return true if at least one non-expired pending `/linkdiscord` code exists. */
export function hasPendingDiscordLinks(opts = {}) {
  const now = nowEpochSec(opts.nowSec);
  loadPendingLinks(false, now);
  return pendingByCode.size > 0;
}

/** Return active (non-expired) pending `/linkdiscord` codes. */
export function listPendingDiscordLinks(opts = {}) {
  const now = nowEpochSec(opts.nowSec);
  loadPendingLinks(false, now);
  return [...pendingByCode.values()].map((r) => ({ ...r }));
}

function handleLinkCommand({ player, playerId, reply }) {
  if (!player) {
    reply("[ReZE Discord] /linkdiscord must be run by an in-game player.");
    return;
  }
  const res = createDiscordLinkCode(playerId);
  if (res.ok) {
    const mins = Math.max(1, Math.round(res.ttlSeconds / 60));
    reply(i18n.t(playerId, "discord.link_code", { code: res.code, minutes: mins }));
    return;
  }
  if (res.reason === "link_disabled") {
    reply(i18n.t(playerId, "discord.link_disabled"));
  } else if (res.reason === "already_linked") {
    reply(
      i18n.t(playerId, "discord.link_already", {
        discordId: res.discordId,
        flags: res.freeVipFlags || "-",
      })
    );
  } else if (res.reason === "no_profile") {
    reply(i18n.t(playerId, "discord.link_no_profile"));
  } else {
    reply(i18n.t(playerId, "discord.link_failed", { reason: res.reason }));
  }
}

function handleConfirmLinkCommand({ args, reply }) {
  if (!args || args.length < 2) {
    reply("Usage: reze_discord_confirm_link <code> <discord_user_id>");
    return;
  }
  const res = confirmDiscordLink(args[0], args[1]);
  if (res.ok) {
    reply(
      `[ReZE Discord] Linked profile '${res.profileId}' (${res.playerName || "-"}) -> Discord ${res.discordId} (VIP="${res.freeVipFlags || "-"}").`
    );
  } else {
    reply(`[ReZE Discord] Link confirmation failed (${res.reason}).`);
  }
}

function handleUnlinkCommand({ args, reply }) {
  if (!args || args.length < 1) {
    reply("Usage: reze_discord_unlink <player|#slot|profileId|discordId>");
    return;
  }
  const res = unlinkDiscordAccount(args[0]);
  if (res.ok) {
    reply(`[ReZE Discord] Unlinked Discord ${res.previousDiscordId} from profile '${res.profileId}'.`);
  } else {
    reply(`[ReZE Discord] Unlink failed (${res.reason}).`);
  }
}

function handleLinkStatusCommand({ reply }) {
  const lCfg = getDiscordLinkConfig();
  const pending = listPendingDiscordLinks();
  const linkedOnline = [];
  for (const p of reze.players?.all?.() || []) {
    if (!p || !p.connected || p.bot || p.hltv) continue;
    const info = getDiscordLinkInfo(p.id);
    if (info.linked) {
      linkedOnline.push(`#${p.id} ${p.name} (discord=${info.discordId}, vip="${info.freeVipFlags || "-"}")`);
    }
  }
  reply(`=============== ReZE Discord Link Status ===============`);
  reply(`Enabled: ${lCfg.enabled ? "YES" : "NO"} | VIP Flags: "${lCfg.freeVipFlags || "-"}" | TTL: ${lCfg.codeTtlSeconds}s`);
  reply(`Pending Codes (${pending.length}): ${pending.map((e) => `${e.code}->${e.profileId}`).join(", ") || "(none)"}`);
  reply(`Linked Online (${linkedOnline.length}): ${linkedOnline.join("; ") || "(none)"}`);
  reply("========================================================");
}

/** Register profile extension, dynamic VIP provider, and `/linkdiscord` commands. */
export function initDiscordLink() {
  if (initialized) return;
  initialized = true;

  try {
    unregExt = profiles.registerExtension(
      DISCORD_EXT_NS,
      { discordId: "", linkedAt: 0, roleFlags: "" },
      {
        merge(targetVal, sourceVal) {
          const tId = String(targetVal?.discordId || "").trim();
          const sId = String(sourceVal?.discordId || "").trim();
          const tFlags = admin.filterSafeDynamicFlags(String(targetVal?.roleFlags || ""));
          const sFlags = admin.filterSafeDynamicFlags(String(sourceVal?.roleFlags || ""));
          if (DISCORD_SNOWFLAKE_RE.test(tId)) return { ...targetVal, roleFlags: tFlags };
          if (DISCORD_SNOWFLAKE_RE.test(sId)) return { ...sourceVal, roleFlags: sFlags };
          return { discordId: "", linkedAt: 0, roleFlags: admin.filterSafeDynamicFlags(tFlags + sFlags) };
        },
      }
    );

    unregVipProvider = admin.registerDynamicFlagProvider("discord_linked", (playerId) => {
      const lCfg = getDiscordLinkConfig();
      if (!lCfg.enabled) return "";
      const profile = profiles.getLoadedProfile?.(playerId) || profiles.getProfileForPlayerId(playerId);
      const ext = readLinkExtension(profile);
      if (!ext || !DISCORD_SNOWFLAKE_RE.test(ext.discordId)) return "";
      return admin.filterSafeDynamicFlags(lCfg.freeVipFlags + (ext.roleFlags || ""));
    });

    loadPendingLinks(true);
    loadLinkIndex(true);
    initDiscordLinkInbox({
      confirmDiscordLink,
      unlinkDiscordAccount,
      getDiscordLinkByDiscordId,
      hasPendingDiscordLinks,
    });

    unsubs = [
      commands.registerCommand({
        id: "discord.link",
        chat: ["linkdiscord"],
        console: ["reze_linkdiscord", "linkdiscord"],
        usage: "/linkdiscord",
        description: "Generate a one-time Discord verification code for Free-VIP",
        helpCategory: "rpg",
        handler: handleLinkCommand,
      }),
      commands.registerCommand({
        id: "discord.confirm_link",
        console: ["reze_discord_confirm_link"],
        server: ["reze_discord_confirm_link"],
        adminOnly: true,
        usage: "reze_discord_confirm_link <code> <discord_user_id>",
        description: "Confirm a pending /linkdiscord code and bind a Discord user ID",
        helpCategory: "custom",
        handler: handleConfirmLinkCommand,
      }),
      commands.registerCommand({
        id: "discord.unlink",
        console: ["reze_discord_unlink"],
        server: ["reze_discord_unlink"],
        adminOnly: true,
        usage: "reze_discord_unlink <player|#slot|profileId|discordId>",
        description: "Remove a Discord link and revoke linked Free-VIP",
        helpCategory: "custom",
        handler: handleUnlinkCommand,
      }),
      commands.registerCommand({
        id: "discord.link_status",
        console: ["reze_discord_link_status"],
        server: ["reze_discord_link_status"],
        adminOnly: true,
        usage: "reze_discord_link_status",
        description: "Show Discord link configuration, pending codes, and linked players",
        helpCategory: "custom",
        handler: handleLinkStatusCommand,
      }),
    ];
  } catch (err) {
    cleanupDiscordLink();
    throw err;
  }
}

/** Tear down Discord link listeners, providers, and pending cache. */
export function cleanupDiscordLink() {
  cleanupDiscordLinkInbox();
  while (unsubs.length > 0) {
    const fn = unsubs.pop();
    if (typeof fn === "function") fn();
  }
  if (typeof unregVipProvider === "function") {
    unregVipProvider();
    unregVipProvider = null;
  } else {
    admin.unregisterDynamicFlagProvider("discord_linked");
  }
  if (typeof unregExt === "function") {
    unregExt();
    unregExt = null;
  }
  pendingByCode.clear();
  pendingLoaded = false;
  indexByDiscordId.clear();
  indexLoaded = false;
  initialized = false;
}

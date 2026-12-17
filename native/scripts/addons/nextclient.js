/**
 * ReZE Native — Optional NextClient Progressive Enhancement Layer (`addons/nextclient.js`)
 *
 * Enhances verified/active NextClient players without ever altering vanilla client
 * behavior or gameplay parity:
 *  - Private asset registration (`reze.server.registerNextClientAsset`) on init & `map_start`
 *  - Cvar sandbox application (`player.setSandboxCvars`) & optional welcome notice on `nextclient_ready`
 *  - Screen-space Boss HP bar HUD sprite (`boss_hud_sprite`) with HP color gradient
 *  - Screen-space Materia carrier indicator HUD sprite (`materia_hud_sprite`)
 *  - Optional gameplay XP multiplier (`bonus_xp_mult > 1.0`) via `xp_change_pre`
 *  - Admin status command `reze_nextclient_status` & curated public/SDK API
 */

import * as reze from "reze";
import * as cfg from "../core/config.js";
import * as core from "../core/engine.js";
import * as commands from "../core/commands.js";
import * as i18n from "../core/i18n.js";
import * as admin from "../modules/admin.js";
import { clamp, isPlainObject, numOrUndef } from "../core/utils.js";
import {
  DEFAULT_MATERIA_COLOR,
  MATERIA_TYPE_COLORS,
  SKIP_MULT_REASONS,
  buildBossHudSpec,
  buildMateriaHudSpec,
  extractUserMsgIds,
  formatNextClientStatusLines,
  getNextClientConfig,
  normalizeColor,
  normalizeHudSpriteSpec,
  toStringRecord,
} from "./nextclient/helpers.js";
import {
  banHwid,
  enforceHwidBanForPlayer,
  handleBanHwidCommand,
  handleListHwidBansCommand,
  handleUnbanHwidCommand,
  isHwidBanned,
  listHwidBans,
  loadHwidBans,
  normalizeHwid,
  resetHwidBansCache,
  unbanHwid,
} from "./nextclient/hwid_bans.js";

export { banHwid, isHwidBanned, listHwidBans, unbanHwid };

let initialized = false;
let unsubs = [];
let unregVipProvider = null;
let registeredAssetsCount = 0;
let currentBossEntId = 0;

const sessions = new Map();
const bossesByEntId = new Map();
const bossHudShownFor = new Map();
const materiaCarriers = new Map();
const materiaHudShownFor = new Map();

function resolvePlayer(playerOrId) {
  if (isPlainObject(playerOrId) && typeof playerOrId.id === "number") {
    return playerOrId;
  }
  const pid = Number(playerOrId);
  if (!Number.isInteger(pid) || pid < 1) return null;
  return reze.players?.byId?.(pid) || null;
}

function isActiveNextClientPlayer(p) {
  return Boolean(
    p &&
      p.connected &&
      !p.bot &&
      !p.hltv &&
      p.nextClient &&
      p.nextClient.active === true
  );
}

function readNextClientMetadata(p, ev = null) {
  const nc = isPlainObject(p?.nextClient) ? p.nextClient : {};
  return {
    version: String(nc.version ?? ev?.version ?? "").trim(),
    verified: Boolean(nc.verified ?? ev?.verified),
    platform: String(nc.platform ?? ev?.platform ?? "").trim(),
    hwid: String(nc.hwid ?? ev?.hwid ?? "").trim().toLowerCase(),
  };
}

function registerConfiguredPrivateAssets(ncCfg = getNextClientConfig()) {
  if (!ncCfg.enabled) return 0;
  const regFn = reze.server?.registerNextClientAsset;
  if (typeof regFn !== "function") {
    registeredAssetsCount = 0;
    return 0;
  }
  let count = 0;
  for (const entry of ncCfg.privateAssets) {
    try {
      const res = regFn(entry.path, entry.ncl_path, entry.replace !== false);
      if (res !== false) count += 1;
    } catch (err) {
      reze.server?.error?.(`[ReZE NextClient] registerNextClientAsset('${entry.path}') failed: ${err}`);
    }
  }
  registeredAssetsCount = count;
  return count;
}

function getOrCreateSession(p) {
  const prev = sessions.get(p.id);
  const uid = p.userId ?? 0;
  if (prev && prev.playerRef === p && prev.userId === uid) {
    return prev;
  }
  const next = {
    playerRef: p,
    userId: uid,
    welcomed: false,
    sandboxApplied: false,
    connectedEmitted: false,
    appliedSandboxCvars: {},
  };
  sessions.set(p.id, next);
  return next;
}

function clearBossHudForAll() {
  for (const [pid, ch] of [...bossHudShownFor.entries()]) {
    clearHudSprite(pid, ch);
    bossHudShownFor.delete(pid);
  }
}

function syncBossHudForPlayer(p, ncCfg = getNextClientConfig()) {
  if (!isActiveNextClientPlayer(p)) return false;
  const boss = bossesByEntId.get(currentBossEntId);
  if (!ncCfg.enabled || !ncCfg.bossHudSprite.enabled || !ncCfg.bossHudSprite.sprite || !boss) {
    const shownCh = bossHudShownFor.get(p.id);
    if (shownCh !== undefined) {
      clearHudSprite(p.id, shownCh);
      bossHudShownFor.delete(p.id);
    }
    return false;
  }
  const spec = buildBossHudSpec(boss, ncCfg.bossHudSprite);
  const prevCh = bossHudShownFor.get(p.id);
  if (prevCh !== undefined && prevCh !== spec.channel) {
    clearHudSprite(p.id, prevCh);
  }
  const ok = sendHudSprite(p.id, spec);
  if (ok) bossHudShownFor.set(p.id, spec.channel);
  return ok;
}

function syncBossHudForAll() {
  const ncCfg = getNextClientConfig();
  const boss = bossesByEntId.get(currentBossEntId);
  if (!ncCfg.enabled || !ncCfg.bossHudSprite.enabled || !ncCfg.bossHudSprite.sprite || !boss) {
    clearBossHudForAll();
    return;
  }
  for (const p of reze.players?.all?.() || []) {
    if (!isActiveNextClientPlayer(p)) continue;
    syncBossHudForPlayer(p, ncCfg);
  }
}

function clearMateriaHudForPlayer(pid) {
  const shownCh = materiaHudShownFor.get(pid);
  if (shownCh !== undefined) {
    clearHudSprite(pid, shownCh);
    materiaHudShownFor.delete(pid);
  }
}

function clearMateriaHudForAll() {
  for (const [pid, ch] of [...materiaHudShownFor.entries()]) {
    clearHudSprite(pid, ch);
    materiaHudShownFor.delete(pid);
  }
}

function syncMateriaHudForPlayer(pid, ncCfg = getNextClientConfig()) {
  const carrier = materiaCarriers.get(pid);
  if (
    !carrier ||
    !ncCfg.enabled ||
    !ncCfg.materiaHudSprite.enabled ||
    !ncCfg.materiaHudSprite.sprite ||
    !isNextClient(pid)
  ) {
    clearMateriaHudForPlayer(pid);
    return false;
  }
  const spec = buildMateriaHudSpec(carrier, ncCfg.materiaHudSprite);
  const prevCh = materiaHudShownFor.get(pid);
  if (prevCh !== undefined && prevCh !== spec.channel) {
    clearHudSprite(pid, prevCh);
  }
  const ok = sendHudSprite(pid, spec);
  if (ok) materiaHudShownFor.set(pid, spec.channel);
  return ok;
}

function syncAllMateriaHuds() {
  const ncCfg = getNextClientConfig();
  if (!ncCfg.enabled || !ncCfg.materiaHudSprite.enabled || !ncCfg.materiaHudSprite.sprite) {
    clearMateriaHudForAll();
    return;
  }
  for (const pid of materiaCarriers.keys()) {
    syncMateriaHudForPlayer(pid, ncCfg);
  }
}

function resolveReadyPlayer(ev) {
  if (!ev) return null;
  if (typeof ev.id === "number" && ("connected" in ev || "nextClient" in ev)) {
    return ev;
  }
  if (isPlainObject(ev.player) && typeof ev.player.id === "number") {
    return ev.player;
  }
  const pid = Number(ev.playerId ?? ev.id) || 0;
  return pid >= 1 ? reze.players?.byId?.(pid) || null : null;
}

function handleClientReady(ev) {
  const p = resolveReadyPlayer(ev);
  if (!isActiveNextClientPlayer(p)) return;

  const meta = readNextClientMetadata(p, ev);
  if (enforceHwidBanForPlayer(p, meta.hwid)) return;

  const session = getOrCreateSession(p);
  const ncCfg = getNextClientConfig();

  if (ncCfg.enabled) {
    if (!session.sandboxApplied && Object.keys(ncCfg.cvarSandbox).length > 0) {
      if (setSandboxCvars(p.id, ncCfg.cvarSandbox)) {
        session.sandboxApplied = true;
      }
    }
    if (ncCfg.welcomeMessage && !session.welcomed && typeof p.chat === "function") {
      session.welcomed = true;
      const verTag = meta.version ? ` v${meta.version}` : "";
      const verifiedTag = meta.verified ? i18n.t(p.id, "radar.nc_verified") : "";
      const bonusPct = ncCfg.bonusXpMult > 1.0 ? Math.round((ncCfg.bonusXpMult - 1.0) * 100) : 0;
      const bonusTag = bonusPct > 0 ? i18n.t(p.id, "radar.nc_bonus_xp", { pct: bonusPct }) : "";
      const safeVip = meta.verified ? admin.filterSafeDynamicFlags(ncCfg.verifiedFreeVipFlags) : "";
      const vipTag = safeVip ? i18n.t(p.id, "radar.nc_free_vip", { flags: safeVip }) : "";
      p.chat(i18n.t(p.id, "radar.nc_welcome", { ver: verTag, verified: verifiedTag, bonus: bonusTag, vip: vipTag }));
    }
  }

  if (!session.connectedEmitted) {
    session.connectedEmitted = true;
    core.emit("nextclient_connected", {
      playerId: p.id,
      version: meta.version,
      verified: meta.verified,
      platform: meta.platform,
      hwid: meta.hwid,
    });
  }

  if (ncCfg.enabled) {
    if (bossesByEntId.size > 0 && ncCfg.bossHudSprite.enabled) {
      syncBossHudForPlayer(p, ncCfg);
    }
    if (materiaCarriers.has(p.id) && ncCfg.materiaHudSprite.enabled) {
      syncMateriaHudForPlayer(p.id, ncCfg);
    }
  }
}

function handleClientHwid(ev) {
  const p = resolveReadyPlayer(ev);
  if (!p || !p.connected || p.bot || p.hltv) return;
  const hwid = normalizeHwid(ev?.hwid || p.nextClient?.hwid);
  if (!hwid) return;
  if (enforceHwidBanForPlayer(p, hwid)) return;
  core.emit("nextclient_hwid", { playerId: p.id, hwid });
}

function handleMapStart() {
  bossesByEntId.clear();
  currentBossEntId = 0;
  clearBossHudForAll();

  materiaCarriers.clear();
  clearMateriaHudForAll();

  for (const session of sessions.values()) {
    session.welcomed = false;
    session.sandboxApplied = false;
    session.appliedSandboxCvars = {};
  }

  registeredAssetsCount = 0;
  const ncCfg = getNextClientConfig();
  if (ncCfg.enabled) {
    registerConfiguredPrivateAssets(ncCfg);
  }
}

function clearAllActiveHudsAndEntities() {
  bossesByEntId.clear();
  currentBossEntId = 0;
  clearBossHudForAll();

  materiaCarriers.clear();
  clearMateriaHudForAll();
}

function handlePlayerDisconnect(ev) {
  const pid = Number(ev?.playerId ?? ev?.id) || 0;
  if (pid < 1) return;

  const p = resolvePlayer(pid);
  const canClearDirect = Boolean(
    p && !p.bot && !p.hltv && p.nextClient?.active === true && typeof p.clearHudSprite === "function"
  );

  if (bossHudShownFor.has(pid)) {
    const ch = bossHudShownFor.get(pid);
    bossHudShownFor.delete(pid);
    if (canClearDirect) {
      try {
        p.clearHudSprite(ch);
      } catch (err) {
        reze.server?.error?.(`[ReZE NextClient] clearHudSprite on disconnect error: ${err}`);
      }
    }
  }

  if (materiaHudShownFor.has(pid)) {
    const ch = materiaHudShownFor.get(pid);
    materiaHudShownFor.delete(pid);
    if (canClearDirect) {
      try {
        p.clearHudSprite(ch);
      } catch (err) {
        reze.server?.error?.(`[ReZE NextClient] clearHudSprite on disconnect error: ${err}`);
      }
    }
  }

  materiaCarriers.delete(pid);
  sessions.delete(pid);
}

function handleBossSpawn(ev) {
  const entId = Number(ev?.entId ?? ev?.ent ?? 1) || 1;
  const maxHp = Math.max(1, Number(ev?.maxHp ?? ev?.hp ?? 1) || 1);
  const hp = clamp(Number(ev?.hp ?? ev?.curHp ?? maxHp), 0, maxHp);
  bossesByEntId.set(entId, { entId, hp, maxHp });
  currentBossEntId = entId;
  syncBossHudForAll();
}

function handleBossDamaged(ev) {
  const entId = Number(ev?.entId ?? ev?.ent ?? currentBossEntId ?? 1) || 1;
  let boss = bossesByEntId.get(entId);
  const explicitHp = numOrUndef(ev?.hp, ev?.curHp);

  if (explicitHp !== undefined) {
    const maxHp = Math.max(1, numOrUndef(ev?.maxHp, boss?.maxHp, explicitHp) ?? 1);
    boss = { entId, hp: clamp(explicitHp, 0, maxHp), maxHp };
    bossesByEntId.set(entId, boss);
    currentBossEntId = entId;
  } else if (boss) {
    const dmg = Math.max(0, Number(ev?.damage) || 0);
    boss.hp = Math.max(0, boss.hp - dmg);
    currentBossEntId = entId;
  } else {
    return;
  }

  syncBossHudForAll();
}

function handleBossDefeated(ev) {
  const entId = Number(ev?.entId ?? ev?.ent ?? currentBossEntId ?? 0);
  if (entId > 0) bossesByEntId.delete(entId);
  else bossesByEntId.clear();

  if (bossesByEntId.size === 0) {
    currentBossEntId = 0;
    clearBossHudForAll();
    return;
  }

  for (const remainingId of bossesByEntId.keys()) {
    currentBossEntId = remainingId;
  }
  syncBossHudForAll();
}

function handleMateriaPickup(ev) {
  const pid = Number(ev?.playerId ?? ev?.id ?? ev?.player?.id) || 0;
  if (pid < 1) return;
  const mType = String(ev?.materiaType ?? ev?.type ?? "").trim().toLowerCase();
  const fallbackColor = MATERIA_TYPE_COLORS[mType] || DEFAULT_MATERIA_COLOR;
  const color = normalizeColor(ev?.color, fallbackColor);
  materiaCarriers.set(pid, { color, materiaType: mType });
  syncMateriaHudForPlayer(pid);
}

function handleMateriaDropped(ev) {
  const pid = Number(ev?.playerId ?? ev?.victim ?? ev?.victimId ?? ev?.id ?? ev?.player?.id) || 0;
  if (pid < 1) return;
  materiaCarriers.delete(pid);
  clearMateriaHudForPlayer(pid);
}

function handleMateriaCleared(ev) {
  const pid = Number(ev?.playerId ?? ev?.id ?? 0);
  if (pid >= 1) {
    materiaCarriers.delete(pid);
    clearMateriaHudForPlayer(pid);
    return;
  }
  materiaCarriers.clear();
  clearMateriaHudForAll();
}

function handleXpChangePre(ev) {
  if (!ev || ev.cancelled) return;
  const ncCfg = getNextClientConfig();
  if (!ncCfg.enabled || !(ncCfg.bonusXpMult > 1.0)) return;
  const delta = Number(ev.delta) || 0;
  if (delta <= 0) return;
  if (SKIP_MULT_REASONS.has(String(ev.reason || ""))) return;
  const pid = Number(ev.playerId) || 0;
  if (!isNextClient(pid)) return;
  ev.delta = Math.round(delta * ncCfg.bonusXpMult);
}

function handleConfigReload() {
  syncBossHudForAll();
  syncAllMateriaHuds();
}

function handleNextClientStatusCommand({ reply }) {
  for (const line of formatNextClientStatusLines(getNextClientStats(), getNextClientConfig())) {
    reply(line);
  }
}

/**
 * Return whether `playerId` is a connected non-bot human with an active NextClient session.
 */
export function isNextClient(playerId) {
  return isActiveNextClientPlayer(resolvePlayer(playerId));
}

/**
 * Return NextClient metadata `{ playerId, name, active, version, verified, platform }`
 * for an active NextClient player, or `null` for vanilla/bot/disconnected slots.
 */
export function getClientInfo(playerId) {
  const p = resolvePlayer(playerId);
  if (!isActiveNextClientPlayer(p)) return null;
  const meta = readNextClientMetadata(p);
  return {
    playerId: p.id,
    name: String(p.name || ""),
    active: true,
    version: meta.version,
    verified: meta.verified,
    platform: meta.platform,
    hwid: meta.hwid,
  };
}

/**
 * Apply a non-empty string map of sandboxed client cvars to an active NextClient player.
 * Returns `false` for vanilla/disconnected clients, empty maps, or unavailable bindings.
 */
export function setSandboxCvars(playerId, map) {
  const p = resolvePlayer(playerId);
  if (!isActiveNextClientPlayer(p)) return false;
  if (typeof p.setSandboxCvars !== "function") return false;
  const clean = toStringRecord(map);
  if (Object.keys(clean).length === 0) return false;
  try {
    const res = p.setSandboxCvars(clean);
    if (res === false) return false;
    const session = getOrCreateSession(p);
    session.appliedSandboxCvars = { ...session.appliedSandboxCvars, ...clean };
    return true;
  } catch (err) {
    reze.server?.error?.(`[ReZE NextClient] setSandboxCvars(#${p.id}) failed: ${err}`);
    return false;
  }
}

/**
 * Send a screen-space HUD sprite exclusively to an active NextClient player.
 * Returns `false` for vanilla clients, invalid specs, or unavailable bindings.
 */
export function sendHudSprite(playerId, spec) {
  const p = resolvePlayer(playerId);
  if (!isActiveNextClientPlayer(p)) return false;
  if (typeof p.sendHudSprite !== "function") return false;
  const normalized = normalizeHudSpriteSpec(spec);
  if (!normalized) return false;
  try {
    const res = p.sendHudSprite(normalized);
    return res !== false;
  } catch (err) {
    reze.server?.error?.(`[ReZE NextClient] sendHudSprite(#${p.id}) failed: ${err}`);
    return false;
  }
}

/**
 * Clear a screen-space HUD sprite channel exclusively for an active NextClient player.
 * Returns `false` for vanilla clients or unavailable bindings.
 */
export function clearHudSprite(playerId, channel) {
  const p = resolvePlayer(playerId);
  if (!isActiveNextClientPlayer(p)) return false;
  if (typeof p.clearHudSprite !== "function") return false;
  const ch = Math.max(0, Math.trunc(numOrUndef(channel) ?? 0));
  try {
    const res = p.clearHudSprite(ch);
    return res !== false;
  } catch (err) {
    reze.server?.error?.(`[ReZE NextClient] clearHudSprite(#${p.id}) failed: ${err}`);
    return false;
  }
}

/**
 * Return active NextClient players, UserMsg IDs, private asset counts, and sandbox cvar state.
 */
export function getNextClientStats() {
  const ncCfg = getNextClientConfig();
  const activePlayers = [];
  for (const p of reze.players?.all?.() || []) {
    if (!isActiveNextClientPlayer(p)) continue;
    const meta = readNextClientMetadata(p);
    activePlayers.push({
      id: p.id,
      name: String(p.name || ""),
      version: meta.version,
      verified: meta.verified,
      platform: meta.platform,
      hwid: meta.hwid,
    });
  }

  let nativeStats = null;
  if (typeof reze.server?.nextClientStats === "function") {
    try {
      const raw = reze.server.nextClientStats();
      if (isPlainObject(raw)) nativeStats = raw;
    } catch (_err) {
      nativeStats = null;
    }
  }

  const nativeAssets = numOrUndef(
    nativeStats?.privateAssets,
    nativeStats?.privateAssetCount,
    nativeStats?.registeredAssets,
    nativeStats?.assetsCount
  );

  return {
    enabled: ncCfg.enabled,
    welcomeMessage: ncCfg.welcomeMessage,
    bonusXpMult: ncCfg.bonusXpMult,
    verifiedFreeVipFlags: admin.filterSafeDynamicFlags(ncCfg.verifiedFreeVipFlags),
    hwidBansEnabled: ncCfg.hwidBansEnabled,
    hwidBanCount: listHwidBans().length,
    activeCount: activePlayers.length,
    players: activePlayers,
    privateAssetsConfigured: ncCfg.privateAssets.length,
    privateAssetsRegistered: nativeAssets !== undefined ? nativeAssets : registeredAssetsCount,
    sandboxCvarCount: Object.keys(ncCfg.cvarSandbox).length,
    cvarSandbox: { ...ncCfg.cvarSandbox },
    userMsgIds: extractUserMsgIds(nativeStats),
    native: nativeStats,
  };
}

export function initNextClient() {
  if (initialized) return;
  initialized = true;

  try {
    loadHwidBans(true);
    unregVipProvider = admin.registerDynamicFlagProvider("nextclient_verified", (playerId, player) => {
      const ncCfg = getNextClientConfig();
      if (!ncCfg.enabled || !ncCfg.verifiedFreeVipFlags) return "";
      const p = player || resolvePlayer(playerId);
      if (!isActiveNextClientPlayer(p) || p.nextClient?.verified !== true) return "";
      return admin.filterSafeDynamicFlags(ncCfg.verifiedFreeVipFlags);
    });

    unsubs = [
      reze.on("map_start", handleMapStart),
      reze.on("map_end", clearAllActiveHudsAndEntities),
      reze.on("nextclient_ready", handleClientReady),
      reze.on("nextclient_hwid", handleClientHwid),
      reze.on("player_putinserver", handleClientReady),
      reze.on("player_disconnect", handlePlayerDisconnect),
      core.on("boss_spawned", handleBossSpawn),
      core.on("boss_spawn", handleBossSpawn),
      core.on("boss_damaged", handleBossDamaged),
      core.on("boss_damage_post", handleBossDamaged),
      core.on("boss_defeated", handleBossDefeated),
      core.on("boss_killed", handleBossDefeated),
      core.on("materia_pickup", handleMateriaPickup),
      core.on("materia_dropped", handleMateriaDropped),
      core.on("materia_cleared", handleMateriaCleared),
      core.on("player_killed_post", handleMateriaDropped),
      core.on("infect_post", handleMateriaDropped),
      core.on("round_end", clearAllActiveHudsAndEntities),
      core.on("xp_change_pre", handleXpChangePre),
      cfg.onReload(handleConfigReload),
      commands.registerCommand({
        id: "reze_nextclient_status",
        console: ["reze_nextclient_status"],
        server: ["reze_nextclient_status"],
        adminOnly: true,
        description: "Show active NextClient players, verified VIP flags, HWIDs, and UserMsg IDs",
        helpCategory: "custom",
        handler: handleNextClientStatusCommand,
      }),
      commands.registerCommand({
        id: "reze_ban_hwid",
        console: ["reze_ban_hwid"],
        server: ["reze_ban_hwid"],
        adminOnly: true,
        description: "Ban a NextClient hardware ID by player or 64-char hex HWID",
        helpCategory: "custom",
        handler: handleBanHwidCommand,
      }),
      commands.registerCommand({
        id: "reze_unban_hwid",
        console: ["reze_unban_hwid"],
        server: ["reze_unban_hwid"],
        adminOnly: true,
        description: "Remove a NextClient hardware ID ban",
        helpCategory: "custom",
        handler: handleUnbanHwidCommand,
      }),
      commands.registerCommand({
        id: "reze_list_hwid_bans",
        console: ["reze_list_hwid_bans"],
        server: ["reze_list_hwid_bans"],
        adminOnly: true,
        description: "List persistent NextClient hardware ID bans",
        helpCategory: "custom",
        handler: handleListHwidBansCommand,
      }),
    ];

    const ncCfg = getNextClientConfig();
    if (ncCfg.enabled && String(reze.server?.mapName || "").trim() !== "") {
      try {
        registerConfiguredPrivateAssets(ncCfg);
      } catch (err) {
        reze.server?.error?.(`[ReZE NextClient] registerNextClientAsset failed during init: ${err}`);
      }
    }
  } catch (err) {
    cleanupNextClient();
    throw err;
  }
}

export function cleanupNextClient() {
  clearAllActiveHudsAndEntities();
  if (typeof unregVipProvider === "function") {
    unregVipProvider();
    unregVipProvider = null;
  } else {
    admin.unregisterDynamicFlagProvider("nextclient_verified");
  }
  while (unsubs.length > 0) {
    const fn = unsubs.pop();
    if (typeof fn === "function") fn();
  }
  sessions.clear();
  resetHwidBansCache();
  registeredAssetsCount = 0;
  initialized = false;
}

/**
 * ReZE Native — Discord Webhook Outbox Bridge (`addons/discord_bridge.js`)
 *
 * Enqueues atomic JSON event files into `addons/reze/data/webhook_bridge/outbox/`
 * for asynchronous delivery by the Python FastDL sidecar (`WebhookBridgeWorker`).
 * Keeps all network I/O and webhook secrets out of the QuickJS game thread.
 */

import * as reze from "reze";
import * as cfg from "../core/config.js";
import * as core from "../core/engine.js";
import * as commands from "../core/commands.js";
import { isPlainObject, numOrUndef } from "../core/utils.js";
import {
  cleanupDiscordReport,
  getRecentGriefHistory,
  initDiscordReport,
  submitPlayerReport,
} from "./discord/report.js";
import {
  cleanupDiscordLink,
  confirmDiscordLink,
  createDiscordLinkCode,
  getDiscordLinkByDiscordId,
  getDiscordLinkInfo,
  hasPendingDiscordLinks,
  initDiscordLink,
  pollDiscordLinkInbox,
  unlinkDiscordAccount,
} from "./discord/link.js";
import {
  cleanupDiscordServerState,
  initDiscordServerState,
} from "./discord/server_state.js";
import {
  clearDiscordInboxActions,
  registerDiscordInboxActions,
} from "./discord/link_inbox.js";
import { createBotActionHandlers } from "./discord/bot_actions.js";

export {
  confirmDiscordLink,
  createDiscordLinkCode,
  getDiscordLinkByDiscordId,
  getDiscordLinkInfo,
  getRecentGriefHistory,
  hasPendingDiscordLinks,
  pollDiscordLinkInbox,
  submitPlayerReport,
  unlinkDiscordAccount,
};

const OUTBOX_DIR = "addons/reze/data/webhook_bridge/outbox";
const DEFAULT_SERVER_NAME = "ReZE Zombie Escape";
const DEFAULT_COOLDOWN_SECONDS = 15;
const DEFAULT_MAX_QUEUE_FILES = 100;
const RUNTIME_CHECK_INTERVAL_SEC = 10;
const RUNTIME_ALERT_COOLDOWN_SEC = 60;
const EXCEPTION_SPIKE_THRESHOLD = 5;

const DEFAULT_EVENTS = Object.freeze({
  map_start: true,
  escape_win: true,
  boss_kill: true,
  happy_hour: true,
  admin_alert: true,
  player_report: true,
});

const COLOR_MAP = 0x3498db;
const COLOR_ESCAPE = 0x2ecc71;
const COLOR_BOSS = 0xe67e22;
const COLOR_HAPPY_HOUR = 0xf1c40f;
const COLOR_ALERT = 0xe74c3c;
const COLOR_TEST = 0x9b59b6;

let initialized = false;
let unsubs = [];
let seq = 0;
let sentCount = 0;
let droppedCount = 0;
let lastHappyHourActive = false;
let lastHappyHourWindowKey = "";
const lastSentByType = new Map();
let prevVmStats = null;
let lastRuntimeCheckSec = -Infinity;
const lastRuntimeAlertAt = new Map();

function normalizeEventType(eventType) {
  const s = String(eventType || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "_");
  let start = 0;
  let end = s.length;
  while (start < end && s[start] === "_") start++;
  while (end > start && s[end - 1] === "_") end--;
  return s.slice(start, end);
}

// Discord Markdown metacharacters (\ [ ] ( ) * _ ` ~ |) that untrusted text
// must never be able to forge.
const MARKDOWN_META_RE = /([\\[\]()*_`~|])/g;

/**
 * Escape Discord Markdown metacharacters and neutralize @everyone/@here and
 * user/channel/role mentions (<@id>, <@!id>, <@&id>) in untrusted
 * player-controlled text (nicknames, killer names, alert actor/target/reason)
 * so crafted text cannot inject formatting, phishing links, or mass pings.
 */
function sanitizeUntrustedText(value) {
  return String(value ?? "")
    .replace(MARKDOWN_META_RE, "\\$1")
    .replace(/@(everyone|here)/gi, "@\u200b$1")
    .replace(/<@(!?&?\d+)>/g, "<@\u200b$1>");
}

function getDiscordConfig() {
  const retention = cfg.getDomain("retention");
  const raw = isPlainObject(retention?.discord) ? retention.discord : {};
  const rawEvents = isPlainObject(raw.events) ? raw.events : {};
  const events = {};

  for (const key of Object.keys(DEFAULT_EVENTS)) {
    events[key] = typeof rawEvents[key] === "boolean" ? rawEvents[key] : DEFAULT_EVENTS[key];
  }
  for (const [key, val] of Object.entries(rawEvents)) {
    if (typeof val === "boolean" && !Object.prototype.hasOwnProperty.call(events, key)) {
      events[key] = val;
    }
  }

  const serverName =
    typeof raw.server_name === "string" && raw.server_name.trim()
      ? raw.server_name.trim()
      : DEFAULT_SERVER_NAME;
  const cd = numOrUndef(raw.cooldown_seconds);
  const cooldownSeconds = cd !== undefined ? Math.max(0, cd) : DEFAULT_COOLDOWN_SECONDS;
  const cap = numOrUndef(raw.max_queue_files);
  const maxQueueFiles = cap !== undefined ? Math.max(0, Math.trunc(cap)) : DEFAULT_MAX_QUEUE_FILES;

  return {
    enabled: Boolean(raw.enabled),
    serverName,
    events,
    cooldownSeconds,
    maxQueueFiles,
  };
}

function listOutboxFiles() {
  if (typeof reze.server?.listDir !== "function") return [];
  const entries = reze.server.listDir(OUTBOX_DIR);
  if (!Array.isArray(entries)) return [];
  return entries.filter((name) => typeof name === "string" && name.endsWith(".json"));
}

function normalizeFields(fields) {
  if (!Array.isArray(fields)) return [];
  const out = [];
  for (const entry of fields) {
    if (!isPlainObject(entry)) continue;
    const name = String(entry.name ?? "").trim();
    const value = String(entry.value ?? "").trim();
    if (!name && !value) continue;
    out.push({
      name: (name || "-").slice(0, 256),
      value: (value || "-").slice(0, 1024),
      inline: Boolean(entry.inline),
    });
    if (out.length >= 25) break;
  }
  return out;
}

function resolveColor(rawColor, fallback) {
  return Number.isInteger(rawColor) && rawColor >= 0 && rawColor <= 0xffffff ? rawColor : fallback;
}

function currentPlayerCount() {
  if (typeof reze.players?.count === "function") {
    return Number(reze.players.count()) || 0;
  }
  if (typeof reze.players?.all === "function") {
    return reze.players.all().filter((p) => p && p.connected).length;
  }
  return 0;
}

function aliveHumanCount() {
  if (typeof core.getCounts === "function") {
    const counts = core.getCounts();
    if (counts && Number.isFinite(Number(counts.aliveHumans))) {
      return Number(counts.aliveHumans);
    }
  }
  if (typeof reze.players?.alive === "function") {
    return reze.players.alive().filter((p) => p && core.isHuman(p.id)).length;
  }
  return 0;
}

/**
 * Enqueue a Discord webhook event JSON file into the outbox directory, enforcing
 * `enabled`, per-event-type toggles, `cooldown_seconds`, and `max_queue_files`.
 */
export function sendDiscordEvent(eventType, payload = {}, options = {}) {
  const opts = isPlainObject(options) ? options : {};
  const safeType = normalizeEventType(eventType);
  if (!safeType) {
    return { ok: false, reason: "invalid_event_type" };
  }

  const dCfg = getDiscordConfig();
  if (!dCfg.enabled) {
    return { ok: false, reason: "disabled" };
  }

  if (
    !opts.bypassEventToggle &&
    Object.prototype.hasOwnProperty.call(dCfg.events, safeType) &&
    dCfg.events[safeType] === false
  ) {
    return { ok: false, reason: "event_disabled" };
  }

  const now = Number.isFinite(Number(opts.nowSec))
    ? Number(opts.nowSec)
    : Number(reze.server?.gameTime) || 0;

  if (!opts.bypassCooldown && dCfg.cooldownSeconds > 0) {
    const lastAt = lastSentByType.get(safeType);
    if (lastAt !== undefined && now >= lastAt && now - lastAt < dCfg.cooldownSeconds) {
      droppedCount += 1;
      return {
        ok: false,
        reason: "cooldown",
        retryAfter: dCfg.cooldownSeconds - (now - lastAt),
      };
    }
  }

  const queued = listOutboxFiles();
  if (queued.length >= dCfg.maxQueueFiles) {
    droppedCount += 1;
    return { ok: false, reason: "queue_full", queuedCount: queued.length };
  }

  if (typeof reze.server?.writeFileAtomic !== "function") {
    droppedCount += 1;
    return { ok: false, reason: "write_unavailable" };
  }

  seq += 1;
  const tsPart = String(Date.now()).padStart(13, "0");
  const seqPart = String(seq).padStart(4, "0");
  const filename = `${tsPart}_${seqPart}_${safeType}.json`;
  const relPath = `${OUTBOX_DIR}/${filename}`;

  const data = isPlainObject(payload) ? payload : { description: String(payload ?? "") };
  const mapName = String(reze.server?.mapName || "").trim();
  const outboxPayload = {
    eventType: safeType,
    serverName: dCfg.serverName,
    mapName,
    title: String(data.title ?? "").trim() || `ReZE: ${safeType}`,
    description: String(data.description ?? ""),
    fields: normalizeFields(data.fields),
    color: resolveColor(data.color, COLOR_MAP),
    footer:
      data.footer ??
      (mapName ? { text: `ReZE Native • ${mapName}` } : { text: "ReZE Native" }),
    timestamp:
      typeof data.timestamp === "string" && data.timestamp
        ? data.timestamp
        : new Date().toISOString(),
  };
  if (isPlainObject(data.reportMeta)) {
    outboxPayload.reportMeta = data.reportMeta;
  }

  const written = reze.server.writeFileAtomic(relPath, JSON.stringify(outboxPayload, null, 2), false);
  if (!written) {
    droppedCount += 1;
    return { ok: false, reason: "write_failed" };
  }

  lastSentByType.set(safeType, now);
  sentCount += 1;
  return {
    ok: true,
    eventType: safeType,
    file: filename,
    path: relPath,
    queuedCount: queued.length + 1,
  };
}

/**
 * Return current Discord bridge configuration, queue depth, and delivery counters.
 */
export function getDiscordBridgeStatus() {
  const dCfg = getDiscordConfig();
  return {
    enabled: dCfg.enabled,
    serverName: dCfg.serverName,
    events: { ...dCfg.events },
    cooldownSeconds: dCfg.cooldownSeconds,
    maxQueueFiles: dCfg.maxQueueFiles,
    queuedCount: listOutboxFiles().length,
    sentCount,
    droppedCount,
  };
}

function handleMapEnd() {
  // gameTime resets to 1.0 on the next map activation, so clear per-map
  // gameTime cooldown stamps before the new map starts.
  lastSentByType.clear();
}

function handleMapStart(mapName) {
  // gameTime resets on map change: drop cooldown stamps recorded at later
  // times on the previous map so they can never produce false cooldowns.
  // (Fresh stamps at or below the current time are kept, so back-to-back
  // map_start events remain throttled.)
  const now = Number(reze.server?.gameTime) || 0;
  for (const [type, lastAt] of lastSentByType.entries()) {
    if (lastAt > now) lastSentByType.delete(type);
  }
  const name = String(mapName || reze.server?.mapName || "unknown").trim() || "unknown";
  const maxPlayers = Number(reze.server?.maxPlayers) || 32;
  const players = currentPlayerCount();
  sendDiscordEvent("map_start", {
    title: "Map Changed",
    description: `Now playing **${name}**`,
    color: COLOR_MAP,
    fields: [
      { name: "Map", value: name, inline: true },
      { name: "Players", value: `${players}/${maxPlayers}`, inline: true },
    ],
  });
}

function handleRoundEnd(ev) {
  const reason = ev?.reason;
  const isEscaped =
    reason === core.WinReason.HUMANS_ESCAPED || reason === "humans_escaped";
  const isSurvived =
    reason === core.WinReason.HUMANS_SURVIVED || reason === "humans_survived";
  const isEliminated =
    reason === core.WinReason.HUMANS_ELIMINATED_ZM || reason === "humans_eliminated_zm";
  const winnerStr = String(ev?.winner || "").trim().toLowerCase();
  const isFallbackHumanWin =
    reason === undefined && (winnerStr === "humans" || winnerStr === "ct" || winnerStr === "escape");

  if (!isEscaped && !isSurvived && !isEliminated && !isFallbackHumanWin) {
    return;
  }

  const mapName = String(reze.server?.mapName || "unknown").trim() || "unknown";
  const roundNum = typeof core.getRoundNumber === "function" ? core.getRoundNumber() : 0;
  const survivors = aliveHumanCount();
  const outcome = isSurvived
    ? "Humans Survived"
    : isEliminated
      ? "All Zombies Eliminated"
      : "Humans Escaped";

  sendDiscordEvent("escape_win", {
    title: `${outcome}!`,
    description: `Human victory on **${mapName}**`,
    color: COLOR_ESCAPE,
    fields: [
      { name: "Map", value: mapName, inline: true },
      { name: "Survivors", value: String(survivors), inline: true },
      { name: "Round", value: String(roundNum || 1), inline: true },
    ],
  });
}

function handleBossDefeat(ev) {
  const mapName = String(reze.server?.mapName || "unknown").trim() || "unknown";
  const bossName = String(ev?.name || ev?.presetKey || "Boss").trim() || "Boss";
  const killerId = Number(ev?.killerId ?? ev?.killer ?? 0);
  const killer = killerId >= 1 ? reze.players?.byId?.(killerId) : null;
  const killerName =
    killer && killer.name
      ? sanitizeUntrustedText(killer.name)
      : ev?.killerName
        ? sanitizeUntrustedText(ev.killerName)
        : "Survivors";

  sendDiscordEvent("boss_kill", {
    title: "Boss Defeated!",
    description: `**${bossName}** was defeated on **${mapName}**`,
    color: COLOR_BOSS,
    fields: [
      { name: "Boss", value: bossName, inline: true },
      { name: "Slain By", value: killerName, inline: true },
      { name: "Map", value: mapName, inline: true },
    ],
  });
}

function handleHappyHourChanged(ev) {
  const active = Boolean(ev?.active);
  const winObj = isPlainObject(ev?.window) ? ev.window : null;
  const activeWindows = Array.isArray(ev?.activeWindows) ? ev.activeWindows : [];
  const windowIds = Array.isArray(ev?.windowIds)
    ? ev.windowIds.map((id) => String(id || "").trim()).filter(Boolean)
    : activeWindows.map((w) => String(w?.id || w?.name || "").trim()).filter(Boolean);
  const winKey =
    windowIds.length > 0
      ? windowIds.join(",")
      : String(
          ev?.windowKey ??
            ev?.windowId ??
            winObj?.id ??
            winObj?.key ??
            winObj?.name ??
            ev?.windowName ??
            ev?.name ??
            ev?.label ??
            winObj?.label ??
            ""
        ).trim();

  if (!active) {
    lastHappyHourActive = false;
    lastHappyHourWindowKey = "";
    return;
  }

  const switched =
    !lastHappyHourActive ||
    (winKey !== "" && winKey !== lastHappyHourWindowKey) ||
    Boolean(ev?.switched);

  lastHappyHourActive = true;
  if (winKey) lastHappyHourWindowKey = winKey;
  if (!switched) return;

  const xpMult = numOrUndef(ev?.xpMult, ev?.xp_mult, winObj?.xp_mult, winObj?.xpMult);
  const apMult = numOrUndef(ev?.apMult, ev?.ap_mult, winObj?.ap_mult, winObj?.apMult);
  const freeVipFlags = String(ev?.freeVipFlags ?? winObj?.free_vip_flags ?? "").trim();
  const windowNames =
    activeWindows.length > 0
      ? activeWindows.map((w) => String(w?.name || w?.id || "").trim()).filter(Boolean).join(" + ")
      : "";
  const label = windowNames || winKey || "Bonus Window";
  const fields = [{ name: "Window", value: label, inline: true }];
  if (xpMult !== undefined) fields.push({ name: "XP Multiplier", value: `${xpMult}x`, inline: true });
  if (apMult !== undefined) fields.push({ name: "AP Multiplier", value: `${apMult}x`, inline: true });
  if (freeVipFlags) fields.push({ name: "Free-VIP Flags", value: freeVipFlags, inline: true });

  sendDiscordEvent("happy_hour", {
    title: "Happy Hour Active!",
    description: `**${label}** is now live! Join the server for bonus rewards.`,
    color: COLOR_HAPPY_HOUR,
    fields,
  });
}

function handleAdminAlert(ev) {
  const isObj = isPlainObject(ev);
  const action = isObj && ev.action ? String(ev.action).trim() : "";
  const title =
    isObj && ev.title
      ? String(ev.title).trim()
      : action
        ? `Admin Alert: ${action}`
        : "Admin Alert";
  const description = sanitizeUntrustedText(
    isObj
      ? String(ev.description ?? ev.message ?? ev.reason ?? "Administrative event recorded.")
      : String(ev ?? "Administrative event recorded.")
  );

  const fields = isObj && Array.isArray(ev.fields) ? ev.fields.slice() : [];
  if (fields.length === 0 && isObj) {
    const actor = sanitizeUntrustedText(String(ev.adminName ?? ev.admin ?? ev.actorName ?? "").trim());
    const target = sanitizeUntrustedText(String(ev.targetName ?? ev.target ?? "").trim());
    const reason = sanitizeUntrustedText(String(ev.reason ?? "").trim());
    if (actor) fields.push({ name: "Admin", value: actor, inline: true });
    if (target) fields.push({ name: "Target", value: target, inline: true });
    if (action) fields.push({ name: "Action", value: action, inline: true });
    if (reason && reason !== description) fields.push({ name: "Reason", value: reason, inline: false });
  }

  sendDiscordEvent("admin_alert", {
    title,
    description,
    color: isObj ? resolveColor(ev.color, COLOR_ALERT) : COLOR_ALERT,
    fields,
  });
}

function runtimeNowSec(overrideNowSec) {
  if (overrideNowSec !== undefined && Number.isFinite(Number(overrideNowSec))) {
    return Number(overrideNowSec);
  }
  const realTime = Number(reze.server?.realTime);
  if (Number.isFinite(realTime) && realTime > 0) return realTime;
  return Date.now() / 1000;
}

function readVmStatsSafe() {
  if (typeof reze.server?.vmStats !== "function") return null;
  let raw;
  try {
    raw = reze.server.vmStats();
  } catch (_err) {
    return null;
  }
  if (!isPlainObject(raw)) return null;
  const watchdogTrips = numOrUndef(raw.watchdogTrips);
  const exceptionsCaught = numOrUndef(raw.exceptionsCaught);
  if (watchdogTrips === undefined && exceptionsCaught === undefined) return null;
  return {
    watchdogTrips: watchdogTrips !== undefined ? Math.max(0, Math.trunc(watchdogTrips)) : 0,
    exceptionsCaught: exceptionsCaught !== undefined ? Math.max(0, Math.trunc(exceptionsCaught)) : 0,
    lastError: typeof raw.lastError === "string" ? raw.lastError.trim().slice(0, 240) : "",
  };
}

function maybeEmitRuntimeAlert(kind, now, title, description, fields) {
  const lastAt = lastRuntimeAlertAt.get(kind);
  if (lastAt !== undefined && now >= lastAt && now - lastAt < RUNTIME_ALERT_COOLDOWN_SEC) return false;
  const res = sendDiscordEvent("admin_alert", { title, description, color: COLOR_ALERT, fields });
  if (res.ok) lastRuntimeAlertAt.set(kind, now);
  return res.ok;
}

/** Sample `reze.server.vmStats()` and emit throttled `admin_alert` events on anomalies. */
export function checkRuntimeAlerts(options = {}) {
  const opts = isPlainObject(options) ? options : {};
  const now = runtimeNowSec(opts.nowSec);
  if (now < lastRuntimeCheckSec) {
    lastRuntimeCheckSec = now;
    prevVmStats = readVmStatsSafe();
    return { checked: false, alerted: [] };
  }
  if (!opts.force && now - lastRuntimeCheckSec < RUNTIME_CHECK_INTERVAL_SEC) return { checked: false, alerted: [] };
  lastRuntimeCheckSec = now;
  const snap = readVmStatsSafe();
  if (!snap) return { checked: false, alerted: [] };
  if (prevVmStats === null) {
    prevVmStats = snap;
    return { checked: true, alerted: [] };
  }
  const watchdogDelta = snap.watchdogTrips >= prevVmStats.watchdogTrips ? snap.watchdogTrips - prevVmStats.watchdogTrips : 0;
  const exceptionDelta = snap.exceptionsCaught >= prevVmStats.exceptionsCaught ? snap.exceptionsCaught - prevVmStats.exceptionsCaught : 0;
  prevVmStats = snap;

  const alerted = [];
  const mapName = String(reze.server?.mapName || "unknown").trim() || "unknown";
  const errText = snap.lastError ? sanitizeUntrustedText(snap.lastError) : "";
  const buildFields = (delta, totalLabel, totalVal) => {
    const f = [
      { name: "Map", value: mapName, inline: true },
      { name: "Delta", value: `+${delta}`, inline: true },
      { name: totalLabel, value: String(totalVal), inline: true },
    ];
    if (errText) f.push({ name: "Last Error", value: errText, inline: false });
    return f;
  };
  if (
    watchdogDelta > 0 &&
    maybeEmitRuntimeAlert(
      "watchdog",
      now,
      "Runtime Alert: Watchdog Trip",
      `QuickJS watchdog tripped (+${watchdogDelta}, total ${snap.watchdogTrips}) on **${mapName}**.`,
      buildFields(watchdogDelta, "Total Trips", snap.watchdogTrips)
    )
  ) alerted.push("watchdog");
  if (
    exceptionDelta >= EXCEPTION_SPIKE_THRESHOLD &&
    maybeEmitRuntimeAlert(
      "exceptions",
      now,
      "Runtime Alert: Exception Spike",
      `QuickJS caught ${exceptionDelta} exceptions in the last interval (total ${snap.exceptionsCaught}) on **${mapName}**.`,
      buildFields(exceptionDelta, "Total Exceptions", snap.exceptionsCaught)
    )
  ) alerted.push("exceptions");
  return { checked: true, alerted };
}

function handleRuntimeTick() {
  checkRuntimeAlerts();
}

function handleDiscordTestCommand({ args, rawArgs, player, source, reply }) {
  const msg =
    rawArgs && rawArgs.trim()
      ? rawArgs.trim()
      : Array.isArray(args) && args.length > 0
        ? args.join(" ").trim()
        : "Manual webhook bridge test";
  const actor = source === "server" ? "Server Console" : sanitizeUntrustedText(player?.name || "Admin");
  const mapName = String(reze.server?.mapName || "unknown").trim() || "unknown";

  const result = sendDiscordEvent(
    "test",
    {
      title: "Discord Bridge Test",
      description: msg,
      color: COLOR_TEST,
      fields: [
        { name: "Triggered By", value: actor, inline: true },
        { name: "Map", value: mapName, inline: true },
      ],
    },
    { bypassCooldown: true }
  );

  if (result.ok) {
    reply(`[ReZE Discord] Queued test webhook event (${result.file}).`);
    return;
  }
  if (result.reason === "disabled") {
    reply("[ReZE Discord] Bridge is disabled (set retention.discord.enabled = true).");
    return;
  }
  reply(`[ReZE Discord] Failed to queue test event (${result.reason}).`);
}

/**
 * Subscribe to game/core lifecycle events and register `reze_discord_test`.
 * Repeated calls are safe no-ops.
 */
export function initDiscordBridge() {
  if (initialized) return;
  initialized = true;

  try {
    initDiscordReport({ sendDiscordEvent, sanitizeUntrustedText });
    initDiscordLink();
    initDiscordServerState();
    registerDiscordInboxActions(createBotActionHandlers());
    unsubs = [
      reze.on("map_start", handleMapStart),
      reze.on("map_end", handleMapEnd),
      core.on("round_end", handleRoundEnd),
      core.on("boss_defeated", handleBossDefeat),
      core.on("boss_killed", handleBossDefeat),
      core.on("happy_hour_changed", handleHappyHourChanged),
      core.on("admin_alert", handleAdminAlert),
      reze.on("tick_10hz", handleRuntimeTick),
      commands.registerCommand({
        id: "reze_discord_test",
        console: ["reze_discord_test"],
        server: ["reze_discord_test"],
        adminOnly: true,
        usage: "reze_discord_test [message]",
        description: "Enqueue a test Discord webhook event via the bridge outbox",
        helpCategory: "custom",
        handler: handleDiscordTestCommand,
      }),
    ];
  } catch (err) {
    cleanupDiscordBridge();
    throw err;
  }
}

/**
 * Unsubscribe listeners, unregister commands, and reset in-memory bridge state.
 */
export function cleanupDiscordBridge() {
  cleanupDiscordLink();
  cleanupDiscordReport();
  cleanupDiscordServerState();
  clearDiscordInboxActions();
  for (const unsub of unsubs) {
    if (typeof unsub === "function") unsub();
  }
  unsubs = [];
  lastSentByType.clear();
  lastHappyHourActive = false;
  lastHappyHourWindowKey = "";
  prevVmStats = null;
  lastRuntimeCheckSec = -Infinity;
  lastRuntimeAlertAt.clear();
  seq = 0;
  sentCount = 0;
  droppedCount = 0;
  initialized = false;
}

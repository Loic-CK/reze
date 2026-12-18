/**
 * ReZE Native — Anti-Grief Telemetry Ring Buffer & `/report` Handler (`addons/discord/report.js`)
 *
 * Captures per-slot `trigger_activated`, `entity_breakable_damage`, and
 * `entity_breakable_killed` events in a bounded ring buffer and forwards
 * sanitized player reports to Demo Reviewers via the Discord webhook outbox.
 */

import * as reze from "reze";
import * as cfg from "../../core/config.js";
import * as core from "../../core/engine.js";
import * as commands from "../../core/commands.js";
import * as i18n from "../../core/i18n.js";
import { isPlainObject, numOrUndef } from "../../core/utils.js";

const COLOR_REPORT = 0xe67e22;
const DAMAGE_COALESCE_WINDOW_SEC = 1.5;
const HARD_RING_BUFFER_CAP = 32;

const historyBySlot = new Map();
const lastReportBySlot = new Map();

let initialized = false;
let unsubs = [];
let sendEventFn = null;
let sanitizeFn = (v) => String(v ?? "");
let reportSeq = 0;

/** Read and normalize `retention.discord.report` configuration. */
export function getReportConfig() {
  const retention = cfg.getDomain("retention");
  const discord = isPlainObject(retention?.discord) ? retention.discord : {};
  const raw = isPlainObject(discord.report) ? discord.report : {};
  const cd = numOrUndef(raw.cooldown_seconds);
  const minLen = numOrUndef(raw.min_reason_len);
  const maxLen = numOrUndef(raw.max_reason_len);
  const winSec = numOrUndef(raw.history_window_sec);
  const maxEntries = numOrUndef(raw.max_history_entries);

  const resolvedMin = minLen !== undefined ? Math.max(1, Math.trunc(minLen)) : 4;
  const resolvedMax = maxLen !== undefined ? Math.max(8, Math.min(512, Math.trunc(maxLen))) : 160;
  return {
    enabled: raw.enabled !== undefined ? Boolean(raw.enabled) : true,
    cooldownSeconds: cd !== undefined ? Math.max(0, cd) : 60,
    minReasonLen: Math.min(resolvedMin, resolvedMax),
    maxReasonLen: resolvedMax,
    historyWindowSec: winSec !== undefined ? Math.max(0, winSec) : 120,
    maxHistoryEntries: maxEntries !== undefined ? Math.max(1, Math.min(50, Math.trunc(maxEntries))) : 12,
  };
}

function currentGameSec() {
  const gt = Number(reze.server?.gameTime);
  return Number.isFinite(gt) ? gt : 0;
}

function currentRound() {
  if (typeof core.getRoundNumber === "function") {
    const r = Number(core.getRoundNumber());
    if (Number.isFinite(r) && r > 0) return Math.trunc(r);
  }
  return 1;
}

function resolveEntityLabel(ev, fallback) {
  const msg = String(ev?.message || "").trim();
  if (msg) return msg.slice(0, 64);
  const tname = String(ev?.targetname || ev?.entity?.targetname || "").trim();
  if (tname) return tname.slice(0, 64);
  const cname = String(ev?.entity?.classname || "").trim();
  if (cname) return cname.slice(0, 48);
  return fallback;
}

function appendHistoryEntry(slotId, entry) {
  if (!Number.isInteger(slotId) || slotId < 1) return;
  const rCfg = getReportConfig();
  const cap = Math.max(rCfg.maxHistoryEntries, HARD_RING_BUFFER_CAP);
  let list = historyBySlot.get(slotId);
  if (!list) {
    list = [];
    historyBySlot.set(slotId, list);
  }

  if (entry.type === "breakable_damage" && entry.entityId > 0 && list.length > 0) {
    const prev = list[list.length - 1];
    if (
      prev.type === "breakable_damage" &&
      prev.entityId === entry.entityId &&
      entry.timeSec - prev.timeSec <= DAMAGE_COALESCE_WINDOW_SEC
    ) {
      prev.damage = (Number(prev.damage) || 0) + (Number(entry.damage) || 0);
      prev.timeSec = entry.timeSec;
      return;
    }
  }

  list.push(entry);
  if (list.length > cap) {
    list.splice(0, list.length - cap);
  }
}

/** Return recent trigger/breakable events for `playerId` within the configured window. */
export function getRecentGriefHistory(playerId, opts = {}) {
  const pid = Number(playerId);
  if (!Number.isInteger(pid) || pid < 1) return [];
  const rawList = historyBySlot.get(pid);
  if (!rawList || rawList.length === 0) return [];

  const rCfg = getReportConfig();
  const now = Number.isFinite(Number(opts.nowSec)) ? Number(opts.nowSec) : currentGameSec();
  const windowSec = Number.isFinite(Number(opts.windowSec))
    ? Math.max(0, Number(opts.windowSec))
    : rCfg.historyWindowSec;
  const maxEntries = Number.isFinite(Number(opts.maxEntries))
    ? Math.max(1, Math.trunc(Number(opts.maxEntries)))
    : rCfg.maxHistoryEntries;

  const filtered = rawList.filter((e) => windowSec <= 0 || now - e.timeSec <= windowSec);
  return filtered.slice(-maxEntries).map((e) => ({ ...e }));
}

function findReportTarget(query) {
  const q = String(query || "").trim();
  if (!q) return null;
  const players = (reze.players?.all?.() || []).filter((p) => p && p.connected);

  if (q.startsWith("#")) {
    const num = Number(q.slice(1));
    if (Number.isInteger(num) && num >= 1) {
      return players.find((p) => p.id === num) || players.find((p) => p.userId === num) || null;
    }
  } else if (/^\d+$/.test(q)) {
    const slot = Number(q);
    const bySlot = players.find((p) => p.id === slot);
    if (bySlot) return bySlot;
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

function formatHistoryTimeline(entries, sanitize, windowSec) {
  if (!entries || entries.length === 0) {
    return `None recorded in last ${Math.round(windowSec)}s`;
  }
  const lines = [];
  for (const e of entries) {
    const t = Number.isFinite(e.timeSec) ? e.timeSec.toFixed(1) : "0.0";
    const lbl = sanitize(e.label || "object");
    if (e.type === "trigger") {
      lines.push(`[${t}s R${e.round}] trigger: ${lbl}`);
    } else if (e.type === "breakable_killed") {
      lines.push(`[${t}s R${e.round}] broke #${e.entityId}: ${lbl}`);
    } else {
      lines.push(`[${t}s R${e.round}] dmg #${e.entityId} (${Math.round(e.damage || 0)}): ${lbl}`);
    }
  }
  let text = lines.join("\n");
  if (text.length > 1024) {
    text = text.slice(text.length - 1021);
    const nl = text.indexOf("\n");
    text = nl >= 0 ? `...\n${text.slice(nl + 1)}` : `...${text}`;
  }
  return text.slice(0, 1024);
}

/**
 * Validate and enqueue a `/report` telemetry bundle into the Discord outbox.
 */
export function submitPlayerReport(reporter, targetArg, rawReason, opts = {}) {
  const rCfg = getReportConfig();
  if (!rCfg.enabled) {
    return { ok: false, reason: "report_disabled" };
  }

  const target = findReportTarget(targetArg);
  if (!target) {
    return { ok: false, reason: "target_not_found" };
  }
  if (reporter && target.id === reporter.id) {
    return { ok: false, reason: "self_report" };
  }
  if (target.bot || target.hltv) {
    return { ok: false, reason: "target_bot" };
  }

  const cleanedReason = String(rawReason || "").replace(/\s+/g, " ").trim();
  if (cleanedReason.length < rCfg.minReasonLen) {
    return { ok: false, reason: "reason_too_short", minLen: rCfg.minReasonLen };
  }
  const reasonText = cleanedReason.slice(0, rCfg.maxReasonLen);

  const now = Number.isFinite(Number(opts.nowSec)) ? Number(opts.nowSec) : currentGameSec();
  if (reporter && rCfg.cooldownSeconds > 0) {
    const lastAt = lastReportBySlot.get(reporter.id);
    if (lastAt !== undefined && now >= lastAt && now - lastAt < rCfg.cooldownSeconds) {
      return {
        ok: false,
        reason: "cooldown",
        retryAfter: Math.ceil(rCfg.cooldownSeconds - (now - lastAt)),
      };
    }
  }

  const sanitize = typeof opts.sanitizeUntrustedText === "function" ? opts.sanitizeUntrustedText : sanitizeFn;
  const send = typeof opts.sendDiscordEvent === "function" ? opts.sendDiscordEvent : sendEventFn;
  if (typeof send !== "function") {
    return { ok: false, reason: "bridge_unavailable" };
  }

  const mapName = String(reze.server?.mapName || "unknown").trim() || "unknown";
  const roundNum = currentRound();
  const history = getRecentGriefHistory(target.id, {
    nowSec: now,
    windowSec: rCfg.historyWindowSec,
    maxEntries: rCfg.maxHistoryEntries,
  });

  const safeSuspect = sanitize(target.name || `#${target.id}`);
  const safeReporter = reporter ? sanitize(reporter.name || `#${reporter.id}`) : "Server Console";
  const safeReason = sanitize(reasonText);
  const suspectAuth = String(target.authId || "unknown").trim() || "unknown";
  const ncVerified = Boolean(target.nextClient?.verified);
  const ncHwid = String(target.nextClient?.hwid || "").trim();
  const stripCodeChars = (v) => String(v || "").replace(/[`\r\n]/g, "").trim();
  const safeAuthCode = stripCodeChars(suspectAuth) || "unknown";
  const safeHwidCode = stripCodeChars(ncHwid) || "(none)";
  const idSummary = `Auth: \`${safeAuthCode}\`\nNextClient: ${ncVerified ? "verified" : "unverified"}\nHWID: \`${safeHwidCode}\``;
  const timelineText = formatHistoryTimeline(history, sanitize, rCfg.historyWindowSec);
  const utcIso = new Date().toISOString();
  const hex = typeof reze.server?.randomHex === "function" ? String(reze.server.randomHex(6) || "").toLowerCase() : "";
  const reportId = hex || ("r" + Date.now().toString(36) + "_" + (++reportSeq));

  const res = send(
    "player_report",
    {
      title: "Anti-Grief Player Report",
      description: `**${safeSuspect}** reported by **${safeReporter}** on **${sanitize(mapName)}**`,
      color: COLOR_REPORT,
      timestamp: utcIso,
      fields: [
        { name: "Suspect", value: `${safeSuspect} (#${target.id})`, inline: true },
        { name: "Reporter", value: safeReporter, inline: true },
        { name: "Map / Round", value: `${sanitize(mapName)} • R${roundNum}`, inline: true },
        { name: "AuthID / HWID", value: idSummary.slice(0, 1024), inline: false },
        { name: "Reason", value: safeReason || "-", inline: false },
        { name: "Recent Triggers / Breakables", value: timelineText, inline: false },
      ],
      reportMeta: {
        reportId,
        suspectName: String(target.name || ""),
        suspectSlot: target.id,
        suspectAuthId: suspectAuth,
        suspectVerified: ncVerified,
        suspectHwid: ncHwid,
        reporterName: reporter ? String(reporter.name || "") : "console",
        reporterAuthId: reporter ? String(reporter.authId || "") : "",
        reason: reasonText,
        mapName,
        round: roundNum,
        reportedAtUtc: utcIso,
        history,
      },
    },
    { bypassCooldown: true, nowSec: now }
  );

  if (!res || !res.ok) {
    return { ok: false, reason: res?.reason || "queue_failed" };
  }

  if (reporter) {
    lastReportBySlot.set(reporter.id, now);
  }
  return {
    ok: true,
    reportId,
    file: res.file,
    path: res.path,
    suspectId: target.id,
    suspectName: String(target.name || `#${target.id}`),
    historyCount: history.length,
  };
}

function handleReportCommand({ player, playerId, args, reply }) {
  if (!args || args.length < 2) {
    reply(player ? i18n.t(playerId, "discord.report_usage") : "Usage: reze_report <player> <reason>");
    return;
  }
  const targetArg = args[0];
  const reason = args.slice(1).join(" ");
  const res = submitPlayerReport(player, targetArg, reason);

  if (res.ok) {
    reply(
      player
        ? i18n.t(playerId, "discord.report_sent", { target: res.suspectName })
        : `[ReZE Discord] Queued player report against '${res.suspectName}' (${res.file}).`
    );
    return;
  }

  if (!player) {
    reply(`[ReZE Discord] Report failed (${res.reason}).`);
    return;
  }

  const keyMap = {
    report_disabled: ["discord.report_disabled", {}],
    disabled: ["discord.report_bridge_off", {}],
    event_disabled: ["discord.report_disabled", {}],
    target_not_found: ["discord.report_not_found", { query: targetArg }],
    self_report: ["discord.report_self", {}],
    target_bot: ["discord.report_bot", {}],
    reason_too_short: ["discord.report_reason_short", { min: res.minLen ?? 4 }],
    cooldown: ["discord.report_cooldown", { seconds: res.retryAfter ?? 1 }],
  };
  const mapped = keyMap[res.reason];
  if (mapped) {
    reply(i18n.t(playerId, mapped[0], mapped[1]));
  } else {
    reply(i18n.t(playerId, "discord.report_failed", { reason: res.reason }));
  }
}

/** Subscribe to trigger/breakable events and register `/report` + `reze_report`. */
export function initDiscordReport({ sendDiscordEvent, sanitizeUntrustedText } = {}) {
  if (initialized) return;
  initialized = true;
  if (typeof sendDiscordEvent === "function") sendEventFn = sendDiscordEvent;
  if (typeof sanitizeUntrustedText === "function") sanitizeFn = sanitizeUntrustedText;

  try {
    unsubs = [
      core.on("trigger_activated", (ev) => {
        const pid = Number(ev?.activatorId || 0);
        if (pid < 1) return;
        const p = reze.players?.byId?.(pid);
        if (p && (p.bot || p.hltv)) return;
        appendHistoryEntry(pid, {
          type: "trigger",
          timeSec: currentGameSec(),
          round: currentRound(),
          entityId: Number(ev?.entityId || 0),
          label: resolveEntityLabel(ev, "trigger"),
        });
      }),
      reze.on("entity_breakable_damage", (ev) => {
        const attacker = ev?.attacker;
        if (!attacker || attacker.bot || attacker.hltv || attacker.id < 1) return;
        const dmg = Number(ev?.damage);
        appendHistoryEntry(attacker.id, {
          type: "breakable_damage",
          timeSec: currentGameSec(),
          round: currentRound(),
          entityId: Number(ev?.entity?.id || 0),
          label: resolveEntityLabel(ev, "func_breakable"),
          damage: Number.isFinite(dmg) ? Math.max(0, Math.round(dmg)) : 0,
        });
      }),
      reze.on("entity_breakable_killed", (ev) => {
        const attacker = ev?.attacker;
        if (!attacker || attacker.bot || attacker.hltv || attacker.id < 1) return;
        appendHistoryEntry(attacker.id, {
          type: "breakable_killed",
          timeSec: currentGameSec(),
          round: currentRound(),
          entityId: Number(ev?.entity?.id || 0),
          label: resolveEntityLabel(ev, "func_breakable"),
        });
      }),
      reze.on("player_disconnect", (ev) => {
        const pid = Number(ev?.playerId || 0);
        if (pid >= 1) {
          historyBySlot.delete(pid);
          lastReportBySlot.delete(pid);
        }
      }),
      reze.on("map_end", () => {
        historyBySlot.clear();
        lastReportBySlot.clear();
      }),
      commands.registerCommand({
        id: "discord.report",
        chat: ["report"],
        console: ["reze_report", "report"],
        server: ["reze_report"],
        hideChat: true,
        usage: "/report <player> <reason>",
        description: "Report a griefing player with recent trigger/breakable telemetry",
        helpCategory: "team",
        handler: handleReportCommand,
      }),
    ];
  } catch (err) {
    cleanupDiscordReport();
    throw err;
  }
}

/** Unsubscribe listeners, unregister commands, and clear ring buffers. */
export function cleanupDiscordReport() {
  while (unsubs.length > 0) {
    const fn = unsubs.pop();
    if (typeof fn === "function") fn();
  }
  historyBySlot.clear();
  lastReportBySlot.clear();
  sendEventFn = null;
  reportSeq = 0;
  initialized = false;
}

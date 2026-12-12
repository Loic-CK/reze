/**
 * ReZE Native — Scheduled Free-VIP & Happy-Hour Engine
 * (`addons/retention/happy_hour.js`)
 *
 * - Evaluates configured weekday/hour windows (normal, full-day, overnight wrap)
 * - Registers `"happy_hour"` safe dynamic VIP flag provider (`SAFE_DYNAMIC_VIP_FLAGS`)
 * - Scales positive AP/XP rewards on `credits_change_pre` & `xp_change_pre`
 * - Emits `happy_hour_changed` & broadcasts chat announcements on transitions
 * - Provides `/vipstatus` and `reze_happyhour_status`
 */

import * as reze from "reze";
import * as cfg from "../../core/config.js";
import * as commands from "../../core/commands.js";
import * as core from "../../core/engine.js";
import * as admin from "../../modules/admin.js";
import { nowEpochMs, readRetentionSection, setClockForTesting } from "./quests.js";

export { setClockForTesting };

const SKIP_MULT_REASONS = new Set([
  "purchase",
  "admin",
  "quest",
  "refund",
  "api",
  "rpg_respec",
  "selftest",
  "selftest_restore",
  "happy_hour",
]);

let initialized = false;
let unsubs = [];
let unregFlagProvider = null;
let lastWindowSignature = "";
let lastAnnouncedActive = false; // was Happy Hour ACTUALLY active at last transition
let latestState = null;
let happyHourConfigCache = null; // normalized config; invalidated only on cfg.onReload

function isPlainObject(v) {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

function normalizeWindow(raw, index = 0) {
  if (!isPlainObject(raw)) return null;
  const id = String(raw.id || `window_${index}`).trim();
  if (!id) return null;
  const name = String(raw.name || id).trim() || id;

  const days = new Set();
  if (Array.isArray(raw.days)) {
    for (const d of raw.days) {
      const n = Math.trunc(Number(d));
      if (Number.isInteger(n) && n >= 0 && n <= 6) days.add(n);
    }
  } else if (raw.days === undefined) {
    for (let d = 0; d <= 6; d++) days.add(d);
  }

  const startHour = Number(raw.start_hour ?? 0);
  const endHour = Number(raw.end_hour ?? 24);
  if (!Number.isFinite(startHour) || !Number.isFinite(endHour)) return null;

  const xpMult = Math.max(1.0, Number(raw.xp_mult ?? 1.0) || 1.0);
  const apMult = Math.max(1.0, Number(raw.ap_mult ?? 1.0) || 1.0);
  const freeVipFlags = admin.filterSafeDynamicFlags(raw.free_vip_flags || "");

  return {
    id,
    name,
    days,
    start_hour: startHour,
    end_hour: endHour,
    free_vip_flags: freeVipFlags,
    xp_mult: xpMult,
    ap_mult: apMult,
  };
}

function getHappyHourConfig() {
  // Cached normalized config: `tick_1hz`, reward hooks, and the dynamic VIP
  // provider evaluate this constantly and must never deep-clone cfg.get() or
  // re-read retention.json from disk. Invalidated on cfg.onReload (and lazily
  // computed on first read).
  if (happyHourConfigCache) return happyHourConfigCache;
  const raw = readRetentionSection("happy_hour");
  const enabled = raw.enabled !== undefined ? Boolean(raw.enabled) : true;
  const timezoneOffsetHours = Number.isFinite(Number(raw.timezone_offset_hours))
    ? Number(raw.timezone_offset_hours)
    : 0;
  const announce = raw.announce !== undefined ? Boolean(raw.announce) : true;
  const windows = Array.isArray(raw.windows)
    ? raw.windows.map(normalizeWindow).filter(Boolean)
    : [];
  happyHourConfigCache = { enabled, timezoneOffsetHours, announce, windows };
  return happyHourConfigCache;
}

function windowMatchesTime(win, day, prevDay, hour) {
  if (win.days.size === 0) return false;
  const start = win.start_hour;
  const end = win.end_hour;

  if (start === 0 && end === 24) {
    return win.days.has(day);
  }
  if (start < end) {
    return win.days.has(day) && hour >= start && hour < end;
  }
  if (start > end) {
    return (win.days.has(day) && hour >= start) || (win.days.has(prevDay) && hour < end);
  }
  return false;
}

function cloneHappyHourState(st) {
  return {
    ...st,
    activeWindows: st.activeWindows.map((w) => ({ ...w })),
    windowIds: st.windowIds.slice(),
  };
}

/**
 * Pure schedule evaluator for `retention.happy_hour` at `nowMs` (defaults to current clock).
 * Handles normal (`start < end`), full-day (`0..24`), and overnight wrap (`start > end`) windows.
 */
export function evaluateHappyHourAt(nowMs = nowEpochMs()) {
  const ms = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();
  const hhCfg = getHappyHourConfig();
  const shifted = new Date(ms + hhCfg.timezoneOffsetHours * 3600000);
  const shiftedIso = shifted.toISOString();

  if (!hhCfg.enabled) {
    return {
      enabled: false,
      active: false,
      activeWindows: [],
      windowIds: [],
      freeVipFlags: "",
      xpMult: 1.0,
      apMult: 1.0,
      timezoneOffsetHours: hhCfg.timezoneOffsetHours,
      evaluatedAtMs: ms,
      shiftedIso,
    };
  }

  const day = shifted.getUTCDay();
  const prevDay = (day + 6) % 7;
  const hour = shifted.getUTCHours() + shifted.getUTCMinutes() / 60;

  const activeWindows = [];
  let combinedRawFlags = "";
  let xpMult = 1.0;
  let apMult = 1.0;

  for (const win of hhCfg.windows) {
    if (!windowMatchesTime(win, day, prevDay, hour)) continue;
    activeWindows.push({
      id: win.id,
      name: win.name,
      free_vip_flags: win.free_vip_flags,
      xp_mult: win.xp_mult,
      ap_mult: win.ap_mult,
    });
    combinedRawFlags += win.free_vip_flags;
    xpMult = Math.max(xpMult, win.xp_mult);
    apMult = Math.max(apMult, win.ap_mult);
  }

  return {
    enabled: true,
    active: activeWindows.length > 0,
    activeWindows,
    windowIds: activeWindows.map((w) => w.id),
    freeVipFlags: admin.filterSafeDynamicFlags(combinedRawFlags),
    xpMult,
    apMult,
    timezoneOffsetHours: hhCfg.timezoneOffsetHours,
    evaluatedAtMs: ms,
    shiftedIso,
  };
}

/** Return the evaluated Happy Hour state (refreshed against current clock unless `nowMs` passed). */
export function getHappyHourState(nowMs = undefined) {
  const st = evaluateHappyHourAt(nowMs !== undefined ? nowMs : nowEpochMs());
  if (nowMs === undefined) {
    latestState = st;
  }
  return cloneHappyHourState(st);
}

function windowSignature(st) {
  return `${st.enabled ? 1 : 0}|${st.windowIds.join(",")}|${st.freeVipFlags}|${st.xpMult}|${st.apMult}`;
}

function broadcastHappyHourBanner(st) {
  let msg;
  if (st.active) {
    const names = st.activeWindows.map((w) => w.name).join(" + ");
    const perks = [];
    if (st.freeVipFlags) perks.push(`Free-VIP (${st.freeVipFlags})`);
    if (st.xpMult > 1) perks.push(`${st.xpMult}x XP`);
    if (st.apMult > 1) perks.push(`${st.apMult}x AP`);
    const perkText = perks.length > 0 ? ` (${perks.join(", ")})` : "";
    msg = `^4[ReZE Happy Hour]^1 ^3${names}^1 is now ACTIVE!${perkText}`;
  } else {
    msg = "^4[ReZE Happy Hour]^1 Happy Hour window has ended.";
  }

  if (typeof reze.hud?.chat === "function") {
    reze.hud.chat(0, msg);
  } else {
    reze.players?.chat?.(msg);
  }
}

function pollHappyHour(nowMs = nowEpochMs()) {
  const hhCfg = getHappyHourConfig();
  const next = evaluateHappyHourAt(nowMs);
  const sig = windowSignature(next);
  latestState = next;

  if (sig !== lastWindowSignature) {
    // Track whether Happy Hour was actually ACTIVE before this transition:
    // toggling `happy_hour.enabled` (or any non-window signature change) while
    // outside a window must not broadcast a spurious "window has ended".
    const wasActive = lastAnnouncedActive;
    lastWindowSignature = sig;
    lastAnnouncedActive = next.active;
    core.emit("happy_hour_changed", cloneHappyHourState(next));
    if (hhCfg.announce && (next.active || wasActive)) {
      broadcastHappyHourBanner(next);
    }
  }
  return next;
}

function scaleRewardPre(ev, multKey) {
  if (!ev || ev.cancelled) return;
  const delta = Number(ev.delta) || 0;
  if (delta <= 0) return;
  if (SKIP_MULT_REASONS.has(String(ev.reason || ""))) return;
  const st = evaluateHappyHourAt(nowEpochMs());
  latestState = st;
  if (!st.active) return;
  const mult = Number(st[multKey]) || 1.0;
  if (mult > 1.0) {
    ev.delta = Math.round(delta * mult);
  }
}

function handleVipStatus({ player, playerId, reply }) {
  if (!player) return false;
  const st = getHappyHourState();
  const effectiveFlags = admin.getEffectiveUserFlags(playerId) || "none";
  const hasVipT = admin.hasAllFlags(playerId, "t");
  if (st.active) {
    const names = st.activeWindows.map((w) => w.name).join(", ");
    reply(
      `^4[ReZE VIP]^1 Happy Hour ^3ACTIVE^1 (${names}) | ` +
        `XP: ^4${st.xpMult}x^1 | AP: ^4${st.apMult}x^1 | ` +
        `Free-VIP: ^3${st.freeVipFlags || "none"}^1 | Your flags: ^4${effectiveFlags}^1 (VIP=${hasVipT ? "YES" : "NO"})`
    );
  } else {
    reply(
      `^4[ReZE VIP]^1 Happy Hour: ^3INACTIVE^1 (1x XP, 1x AP) | ` +
        `Your flags: ^4${effectiveFlags}^1 (VIP=${hasVipT ? "YES" : "NO"})`
    );
  }
  return true;
}

function handleHappyHourStatus({ reply }) {
  const hhCfg = getHappyHourConfig();
  const st = getHappyHourState();
  const names = st.activeWindows.map((w) => `${w.id} (${w.name})`).join(", ") || "(none)";
  reply("=============== ReZE Happy Hour Status ===============");
  reply(`Enabled      : ${st.enabled ? "YES" : "NO"} | Active: ${st.active ? "YES" : "NO"}`);
  reply(`Shifted UTC  : ${st.shiftedIso} (offset=${st.timezoneOffsetHours}h)`);
  reply(`Windows      : ${names} (configured=${hhCfg.windows.length})`);
  reply(`Bonuses      : xp=${st.xpMult}x | ap=${st.apMult}x | free_vip_flags=${st.freeVipFlags || "-"}`);
  reply("======================================================");
  return true;
}

/** Initialize Happy Hour evaluation, dynamic VIP provider, economy scaling, and commands. */
export function initHappyHour() {
  if (initialized) return;
  initialized = true;

  try {
    latestState = evaluateHappyHourAt(nowEpochMs());
    lastWindowSignature = windowSignature(latestState);
    lastAnnouncedActive = latestState.active;

    unregFlagProvider = admin.registerDynamicFlagProvider("happy_hour", () => {
      const st = evaluateHappyHourAt(nowEpochMs());
      latestState = st;
      return st.active ? st.freeVipFlags : "";
    });

    unsubs = [
      core.on("credits_change_pre", (ev) => scaleRewardPre(ev, "apMult")),
      core.on("xp_change_pre", (ev) => scaleRewardPre(ev, "xpMult")),
      core.on("tick_1hz", () => pollHappyHour()),
      cfg.onReload(() => {
        happyHourConfigCache = null; // refresh normalized config before polling
        pollHappyHour();
      }),
      commands.registerCommand({
        id: "retention.vipstatus",
        chat: ["vipstatus"],
        console: ["reze_vipstatus", "vipstatus"],
        description: "Show your active VIP flags and Happy Hour multipliers",
        helpCategory: "rpg",
        handler: handleVipStatus,
      }),
      commands.registerCommand({
        id: "retention.happyhour_status",
        console: ["reze_happyhour_status"],
        server: ["reze_happyhour_status"],
        adminOnly: true,
        description: "Show Happy Hour schedule status, active windows, and multipliers",
        helpCategory: "custom",
        handler: handleHappyHourStatus,
      }),
    ];
  } catch (err) {
    cleanupHappyHour();
    throw err;
  }
}

/** Snapshot last announced window signature across `reze_js_reload`. */
export function snapshotHappyHour() {
  return {
    lastWindowSignature,
  };
}

/** Restore last announced window signature after `reze_js_reload`. */
export function restoreHappyHour(snap) {
  if (isPlainObject(snap) && typeof snap.lastWindowSignature === "string") {
    lastWindowSignature = snap.lastWindowSignature;
  }
}

/** Unregister Happy Hour dynamic VIP provider, hooks, and commands. */
export function cleanupHappyHour() {
  while (unsubs.length > 0) {
    const fn = unsubs.pop();
    if (typeof fn === "function") fn();
  }
  if (typeof unregFlagProvider === "function") {
    unregFlagProvider();
    unregFlagProvider = null;
  } else {
    admin.unregisterDynamicFlagProvider("happy_hour");
  }
  lastWindowSignature = "";
  lastAnnouncedActive = false;
  latestState = null;
  happyHourConfigCache = null;
  initialized = false;
}

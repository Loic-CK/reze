import { clamp } from "./format.js";
import { HudPreset } from "./preferences.js";

export const BannerPriority = Object.freeze({
  CALLOUT: 1,
  ROUND: 2,
  OBJECTIVE: 3,
  SURVIVAL: 4,
});

const STATUS_ICON_OFFSETS = ["dmg_bio", "dmg_heat", "dmg_cold", "rescue", "suit_full"];
const EVENT_LANE_Y = 0.16;
const SURVIVAL_LANE_Y = 0.30;

function resolveRecipients(reze, target, sim) {
  if (target > 0) {
    const p = reze.players.byId(target);
    if (!p || !p.connected || p.hltv || (p.bot && !sim)) return [];
    return [p];
  }
  const out = [];
  for (const p of reze.players.all()) {
    if (p && p.connected && !p.hltv && (!p.bot || sim)) {
      out.push(p);
    }
  }
  return out;
}

export function resetPlayerWidgets(runtime, id) {
  const { reze } = runtime;
  runtime.eventBannerLane[id] = { priority: 0, clearAt: 0 };
  runtime.survivalBannerLane[id] = { priority: 0, clearAt: 0 };
  if (runtime.toastTimers[id]) {
    reze.clearTimer(runtime.toastTimers[id]);
    runtime.toastTimers[id] = 0;
  }
  runtime.personalBarUntil[id] = 0;
  runtime.lastDefendBarSent[id] = false;
  runtime.lastMoneySent[id] = -1;
  runtime.sentStatusIcons[id].clear();
  runtime.hadTopObjective[id] = false;
  runtime.hadEntWatch[id] = false;
}

export function clearNativeWidgetsForPlayer(runtime, player) {
  if (!player || !player.connected || player.bot || player.hltv) return;
  const id = player.id;
  if (runtime.toastTimers[id]) {
    runtime.reze.clearTimer(runtime.toastTimers[id]);
    runtime.toastTimers[id] = 0;
  }
  player.statusText(0, "");
  if (runtime.lastDefendBarSent[id]) {
    player.barTime2(0, 0);
    runtime.lastDefendBarSent[id] = false;
  }
  clearPlayerStatusIcons(runtime, player);
}

export function clearPlayerStatusIcons(runtime, player) {
  if (!player || !player.connected || player.bot || player.hltv) return;
  const sent = runtime.sentStatusIcons[player.id];
  if (!sent || sent.size === 0) return;
  for (const sprite of sent.keys()) {
    player.statusIcon(0, sprite);
  }
  sent.clear();
}

export function syncPlayerStatusIcons(runtime, player, pref, effects) {
  if (!player || !player.connected || player.bot || player.hltv) return;
  if (!runtime.hudEnabled || !pref || pref.preset !== HudPreset.STANDARD) {
    clearPlayerStatusIcons(runtime, player);
    return;
  }

  const desired = new Map();
  const { core } = runtime;
  const id = player.id;

  if (core.isZombie(id)) {
    const isFirst = core.getRole(id) === core.Role.FIRST_ZOMBIE;
    desired.set("dmg_bio", { status: isFirst ? 2 : 1, r: 40, g: 225, b: 80 });
  }
  if (effects.burning) {
    desired.set("dmg_heat", { status: 2, r: 255, g: 110, b: 25 });
  }
  if (effects.frozen) {
    desired.set("dmg_cold", { status: 1, r: 70, g: 205, b: 255 });
  }
  if (effects.isLeader) {
    desired.set("rescue", { status: 1, r: 255, g: 210, b: 50 });
  }
  if (effects.materia) {
    const m = effects.materia;
    if (m.status === "ready") {
      desired.set("suit_full", { status: 1, r: 70, g: 225, b: 255 });
    } else if (m.status === "empty") {
      desired.set("suit_full", { status: 1, r: 190, g: 70, b: 70 });
    } else {
      desired.set("suit_full", { status: 1, r: 135, g: 145, b: 160 });
    }
  }

  const sent = runtime.sentStatusIcons[id];
  for (const sprite of STATUS_ICON_OFFSETS) {
    const next = desired.get(sprite) || null;
    const prev = sent.get(sprite) || null;
    if (!next && prev) {
      player.statusIcon(0, sprite);
      sent.delete(sprite);
    } else if (
      next &&
      (!prev ||
        prev.status !== next.status ||
        prev.r !== next.r ||
        prev.g !== next.g ||
        prev.b !== next.b)
    ) {
      player.statusIcon(next.status, sprite, next.r, next.g, next.b);
      sent.set(sprite, next);
    }
  }
}

export function syncPlayerMoney(runtime, player, credits, flash = false, force = false) {
  if (!player || !player.connected || player.bot || player.hltv) return;
  const val = clamp(Math.floor(Number(credits) || 0), 0, 999999);
  const id = player.id;
  if (!force && runtime.lastMoneySent[id] === val) return;
  runtime.lastMoneySent[id] = val;
  const clampedAccount = Math.min(val, 16000);
  if (player.account !== clampedAccount) {
    player.account = clampedAccount;
  }
  player.money(val, Boolean(flash));
}

export function showBanner(runtime, target, text, opts = {}) {
  if (!runtime.hudEnabled || !runtime.showDhud || !text) return 0;
  const isFormatter = typeof text === "function";
  const sim = runtime.reze.state.get("reze.stress.simulateHumanBots") === true;
  const priority = Number(opts.priority) || BannerPriority.ROUND;
  const r = clamp(Math.round(opts.r ?? 255), 0, 255);
  const g = clamp(Math.round(opts.g ?? 255), 0, 255);
  const b = clamp(Math.round(opts.b ?? 255), 0, 255);
  const holdTime = clamp(Number(opts.holdTime) || 2.5, 0.25, 10.0);
  const fadeIn = clamp(Number(opts.fadeIn ?? 0.08), 0, 2.0);
  const fadeOut = clamp(Number(opts.fadeOut ?? 0.35), 0, 2.0);
  const isSurvival = priority >= BannerPriority.SURVIVAL;
  const laneTable = isSurvival ? runtime.survivalBannerLane : runtime.eventBannerLane;
  const y = isSurvival ? SURVIVAL_LANE_Y : EVENT_LANE_Y;
  const totalLifetime = fadeIn + holdTime + fadeOut + 0.05;
  const now = runtime.reze.server.gameTime;

  let shown = 0;
  for (const p of resolveRecipients(runtime.reze, target, sim)) {
    const pref = runtime.slotPrefs[p.id];
    if (!pref || pref.preset === HudPreset.OFF) continue;
    if (pref.preset === HudPreset.MINIMAL && !isSurvival) continue;
    if (pref.preset === HudPreset.STANDARD && !pref.banners && !isSurvival) continue;

    const resolvedText = isFormatter ? String(text(p) || "") : String(text);
    if (!resolvedText) continue;

    const cur = laneTable[p.id];
    if (cur && now < cur.clearAt) {
      if (priority >= cur.priority && opts.toastFallback !== false) {
        const flat = resolvedText
          .split(/\r?\n/)
          .map((line) => line.trim())
          .filter(Boolean)
          .join(" — ");
        showToast(runtime, p.id, flat, Math.min(holdTime, 2.5));
      }
      continue;
    }

    laneTable[p.id] = { priority, clearAt: now + totalLifetime };
    p.dhud({ r, g, b, x: -1.0, y, holdTime, fadeIn, fadeOut }, resolvedText);
    shown++;
  }
  return shown;
}

export function clearAllBanners(runtime) {
  for (let i = 1; i <= runtime.maxSlots; i++) {
    runtime.eventBannerLane[i] = { priority: 0, clearAt: 0 };
    runtime.survivalBannerLane[i] = { priority: 0, clearAt: 0 };
  }
}

export function showToast(runtime, target, text, durationSec = 2.5) {
  if (!runtime.hudEnabled || !text) return 0;
  const isFormatter = typeof text === "function";
  const sim = runtime.reze.state.get("reze.stress.simulateHumanBots") === true;
  const ms = Math.round(clamp(Number(durationSec) || 2.5, 0.4, 8.0) * 1000);
  let sent = 0;

  for (const p of resolveRecipients(runtime.reze, target, sim)) {
    const pref = runtime.slotPrefs[p.id];
    if (!pref || pref.preset === HudPreset.OFF) continue;
    const resolvedText = isFormatter ? String(text(p) || "") : String(text);
    if (!resolvedText) continue;
    const pid = p.id;
    if (runtime.toastTimers[pid]) {
      runtime.reze.clearTimer(runtime.toastTimers[pid]);
      runtime.toastTimers[pid] = 0;
    }
    p.statusText(0, resolvedText);
    runtime.toastTimers[pid] = runtime.reze.setTimeout(() => {
      runtime.toastTimers[pid] = 0;
      const cur = runtime.reze.players.byId(pid);
      if (cur && cur.connected && !cur.hltv && !cur.bot) {
        cur.statusText(0, "");
      }
    }, ms);
    sent++;
  }
  return sent;
}

export function setPersonalBarTime(runtime, playerId, durationSec, startPercent = 100) {
  const p = runtime.reze.players.byId(playerId);
  if (!p || !p.connected || p.bot || p.hltv) return;
  const dur = Number(durationSec) || 0;
  if (dur <= 0) {
    clearPersonalBarTime(runtime, playerId);
    return;
  }
  runtime.personalBarUntil[playerId] = runtime.reze.server.gameTime + dur;
  runtime.lastDefendBarSent[playerId] = false;
  p.barTime2(Math.max(1, Math.ceil(dur)), clamp(Math.round(Number(startPercent) || 0), 0, 100));
}

export function clearPersonalBarTime(runtime, playerId) {
  const p = runtime.reze.players.byId(playerId);
  runtime.personalBarUntil[playerId] = 0;
  runtime.lastDefendBarSent[playerId] = false;
  if (!p || !p.connected || p.bot || p.hltv) return;

  const def = runtime.director.getDefendState();
  const pref = runtime.slotPrefs[playerId];
  if (
    runtime.hudEnabled &&
    runtime.showDefendBar &&
    pref &&
    pref.preset !== HudPreset.OFF &&
    def &&
    def.active &&
    def.remaining > 0
  ) {
    const total = Math.max(runtime.defendTotal, def.total || def.remaining, 1);
    const pct = clamp(Math.round((def.remaining / total) * 100), 1, 100);
    p.barTime2(Math.max(1, Math.ceil(def.remaining)), pct);
    runtime.lastDefendBarSent[playerId] = true;
    return;
  }
  p.barTime2(0, 0);
}

export function syncDefendBarTime(runtime, humans, active, remainingSec, totalSec, forceRestart = false) {
  const now = runtime.reze.server.gameTime;
  for (let i = 0; i < humans.length; i++) {
    const p = humans[i];
    if (!p || !p.connected || p.bot || p.hltv) continue;
    const id = p.id;
    const pref = runtime.slotPrefs[id];
    const allow = runtime.hudEnabled && runtime.showDefendBar && pref && pref.preset !== HudPreset.OFF;
    if (now < runtime.personalBarUntil[id]) continue;

    if (active && allow && remainingSec > 0) {
      if (forceRestart || !runtime.lastDefendBarSent[id]) {
        const pct = clamp(Math.round((remainingSec / Math.max(totalSec, remainingSec, 1)) * 100), 1, 100);
        p.barTime2(Math.max(1, Math.ceil(remainingSec)), pct);
        runtime.lastDefendBarSent[id] = true;
      }
    } else if (runtime.lastDefendBarSent[id]) {
      p.barTime2(0, 0);
      runtime.lastDefendBarSent[id] = false;
    }
  }
}

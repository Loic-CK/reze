/**
 * ReZE Native — Centralized Hybrid HUD, Priority Banners & Native Widgets (`modules/hud.js`)
 *
 * Strict 4-channel HUD ownership:
 *  - Ch. 1 (`x=0.02, y=0.86`): Compact Player Status strip (Role/Class, Zombie HP >255, Lv/XP%, H vs Z)
 *  - Ch. 2 (`x=-1.0, y=0.02`): Unified Top Objective Bar (Warmup / Infection Countdown / Stage + Escalation + Defend + Boss — instant channel overwrite, zero DHUD spam)
 *  - Ch. 3 (`x=0.015, y=0.28`): EntWatch Materia panel (yields cleanly to Zone Editor while editing)
 *  - Ch. 4 (`x=-1.0, y=0.78`): Opt-in 10 Hz Bhop Speedometer (OFF by default)
 *
 * Plus:
 *  - Strict 2-Lane DHUD Banners: Event Lane (`y=0.16`, `CALLOUT`/`ROUND`/`OBJECTIVE`) and Survival Lane (`y=0.30`, `SURVIVAL`), with non-overlapping `clearAt` locks
 *  - Native `Money` (Ammo Points synced to `$` + `player.account`), `StatusIcon` badges, `BarTime2` arbiter, `StatusText` toasts
 *  - 3 Presets (`standard`, `minimal`, `off`) & interactive `/hudmenu`
 */

import * as reze from "reze";
import * as cfg from "../core/config.js";
import * as core from "../core/engine.js";
import * as i18n from "../core/i18n.js";
import { MAX_SLOTS } from "../core/constants.js";
import * as classes from "./classes.js";
import * as director from "./director.js";
import * as econ from "./economy.js";
import * as shop from "./shop.js";
import { isAutoRebuyEnabled, toggleAutoRebuy } from "../addons/weapons.js";
import { clamp, parseRgb, stripQuotes } from "./hud/format.js";
import {
  HudPreset,
  createDefaultPrefs,
  createSlotPrefsTable,
  normalizePreset,
  recomputeSpeedCount,
  restorePreferencesFromState,
  savePreferencesToState,
  syncWorldUiForSlot,
} from "./hud/preferences.js";
import {
  BannerPriority,
  clearNativeWidgetsForPlayer,
  clearPersonalBarTime as clearPersonalBarTimeImpl,
  resetPlayerWidgets,
  setPersonalBarTime as setPersonalBarTimeImpl,
  showBanner as showBannerImpl,
  showToast as showToastImpl,
} from "./hud/banners.js";
import {
  clearChannelForPlayer,
  renderAllHuds,
  renderSpeedometers,
} from "./hud/renderers.js";
import { createHudEventHandlers } from "./hud/events.js";

export { BannerPriority, HudPreset };

const MAX_PLAYER_SLOTS = MAX_SLOTS - 1;
const HUD_THROTTLE_INFECT = 1.5;

const CH_STATUS = 1;
const CH_OBJECTIVE = 2;
const CH_ENTWATCH = 3;
const CH_SPEED = 4;

let initialized = false;

// Cached config
let hudEnabled = true;
let refreshHz = 2;
let showDhud = true;
let showDefendBar = true;
let showBossBar = true;
let freezeUntilSeconds = 10;
let colorHuman = [90, 200, 255];
let colorZombie = [255, 90, 70];
let currencyName = "Ammo Points";

const slotPrefs = createSlotPrefsTable(MAX_PLAYER_SLOTS);
let tick10HzCounter = 0;

let hudRecipients = [];
let hudRecipientsDirty = true;
let hudRecipientsSim = false;

const lastSpeedSent = new Int16Array(MAX_PLAYER_SLOTS + 1).fill(-1);
const speedFreshTicks = new Uint8Array(MAX_PLAYER_SLOTS + 1);
let speedometerEnabledCount = 0;

const hudRuntime = {
  reze,
  cfg,
  core,
  i18n,
  classes,
  director,
  econ,
  maxSlots: MAX_PLAYER_SLOTS,
  infectThrottle: HUD_THROTTLE_INFECT,
  statusChannel: CH_STATUS,
  objectiveChannel: CH_OBJECTIVE,
  entwatchChannel: CH_ENTWATCH,
  speedChannel: CH_SPEED,
  slotPrefs,
  lastSpeedSent,
  speedFreshTicks,
  eventBannerLane: Array.from({ length: MAX_PLAYER_SLOTS + 1 }, () => ({ priority: 0, clearAt: 0 })),
  survivalBannerLane: Array.from({ length: MAX_PLAYER_SLOTS + 1 }, () => ({ priority: 0, clearAt: 0 })),
  toastTimers: new Int32Array(MAX_PLAYER_SLOTS + 1),
  personalBarUntil: new Float64Array(MAX_PLAYER_SLOTS + 1),
  lastDefendBarSent: new Array(MAX_PLAYER_SLOTS + 1).fill(false),
  lastMoneySent: new Int32Array(MAX_PLAYER_SLOTS + 1).fill(-1),
  sentStatusIcons: Array.from({ length: MAX_PLAYER_SLOTS + 1 }, () => new Map()),
  hadTopObjective: new Array(MAX_PLAYER_SLOTS + 1).fill(false),
  hadEntWatch: new Array(MAX_PLAYER_SLOTS + 1).fill(false),
  firstJoinHintSent: new Set(),
  bossSummaryProviders: [],
  escalationSummaryProviders: [],
  statusEffectProviders: [],
  statusSegmentProviders: [],
  zoneEditorChecks: [],
  playerClassOverrides: new Array(MAX_PLAYER_SLOTS + 1).fill(null),
  countdownState: { active: false, secondsLeft: 0 },
  refreshNow: null,
  get speedometerEnabledCount() {
    return speedometerEnabledCount;
  },
  get refreshHz() {
    return refreshHz;
  },
  get showDhud() {
    return showDhud;
  },
  get showDefendBar() {
    return showDefendBar;
  },
  get showBossBar() {
    return showBossBar;
  },
  get freezeUntilSeconds() {
    return freezeUntilSeconds;
  },
  get hudEnabled() {
    return hudEnabled;
  },
  get colorHuman() {
    return colorHuman;
  },
  get colorZombie() {
    return colorZombie;
  },
  get currencyName() {
    return currencyName;
  },
  defendTotal: 0.0,
  lastInfectBanner: 0.0,
  shownWarmupRestarting: false,
  cachedHudCycle: null,
};

const simHumanBots = () => reze.state.get("reze.stress.simulateHumanBots") === true;

function getActiveHudRecipients() {
  const sim = simHumanBots();
  if (hudRecipientsDirty || sim !== hudRecipientsSim) {
    hudRecipients = reze.players.all().filter((p) => p.connected && !p.hltv && (!p.bot || sim));
    hudRecipientsDirty = false;
    hudRecipientsSim = sim;
  }
  return { humans: hudRecipients, sim };
}

function refreshHudNow() {
  hudRuntime.cachedHudCycle = null;
  if (!initialized || !hudEnabled) return;
  const { humans, sim } = getActiveHudRecipients();
  if (humans.length === 0) return;
  renderAllHuds(hudRuntime, humans, sim, 0, 1);
}

hudRuntime.refreshNow = refreshHudNow;

function loadHudConfig() {
  hudEnabled = Boolean(cfg.get("hud.enabled", true));
  refreshHz = clamp(Math.round(Number(cfg.get("hud.refresh_hz", 2)) || 2), 1, 2);
  showDhud = Boolean(cfg.get("hud.show_dhud", true));
  showDefendBar = Boolean(cfg.get("hud.show_defend_bar", true));
  showBossBar = Boolean(cfg.get("hud.show_boss_bar", true));
  const rawFreezeUntil = Number(cfg.get("round.freeze_until_seconds", 10));
  freezeUntilSeconds = Number.isFinite(rawFreezeUntil) ? Math.max(0, Math.round(rawFreezeUntil)) : 10;
  colorHuman = parseRgb(cfg.get("hud.color_human", null), [90, 200, 255]);
  colorZombie = parseRgb(cfg.get("hud.color_zombie", null), [255, 90, 70]);

  const cur = econ.getCurrencyName();
  currencyName = cur && String(cur).trim() ? String(cur) : "Ammo Points";
  hudRuntime.cachedHudCycle = null;
}

function savePrefsToState() {
  savePreferencesToState(reze, MAX_PLAYER_SLOTS, slotPrefs);
}

function restorePrefsFromState() {
  speedometerEnabledCount = restorePreferencesFromState(reze, MAX_PLAYER_SLOTS, slotPrefs);
}

function updateSpeedCountAndReset(id) {
  speedometerEnabledCount = recomputeSpeedCount(MAX_PLAYER_SLOTS, slotPrefs);
  lastSpeedSent[id] = -1;
  speedFreshTicks[id] = 0;
}

function isZoneEditorActiveFor(id) {
  for (const fn of hudRuntime.zoneEditorChecks) {
    try {
      if (fn(id)) return true;
    } catch (_err) {
      // ignore
    }
  }
  return false;
}

// ============================================================================
// Public Coordinator API (Used by modules & addons)
// ============================================================================

/**
 * Register a unique callback that contributes boss summary data to the objective HUD.
 * Invalid or duplicate providers are ignored.
 */
export function registerBossSummaryProvider(fn) {
  if (typeof fn === "function" && !hudRuntime.bossSummaryProviders.includes(fn)) {
    hudRuntime.bossSummaryProviders.push(fn);
  }
}

/**
 * Register a unique callback that contributes escalation state to the objective HUD.
 * Invalid or duplicate providers are ignored.
 */
export function registerEscalationSummaryProvider(fn) {
  if (typeof fn === "function" && !hudRuntime.escalationSummaryProviders.includes(fn)) {
    hudRuntime.escalationSummaryProviders.push(fn);
  }
}

/**
 * Register a unique callback returning per-player status effects for status icons.
 * Invalid or duplicate providers are ignored.
 */
export function registerStatusEffectProvider(fn) {
  if (typeof fn === "function" && !hudRuntime.statusEffectProviders.includes(fn)) {
    hudRuntime.statusEffectProviders.push(fn);
  }
}

/**
 * Register a unique callback used to suppress player HUD channels while that
 * player's zone editor owns the screen.
 */
export function registerZoneEditorCheck(fn) {
  if (typeof fn === "function" && !hudRuntime.zoneEditorChecks.includes(fn)) {
    hudRuntime.zoneEditorChecks.push(fn);
    return () => {
      const idx = hudRuntime.zoneEditorChecks.indexOf(fn);
      if (idx >= 0) hudRuntime.zoneEditorChecks.splice(idx, 1);
    };
  }
}

/**
 * Register a callback `(playerId) => string | null` appending short custom
 * status segments to CH 1 (player status strip). Returns `unregister()`.
 */
export function registerStatusSegmentProvider(fn) {
  if (typeof fn !== "function") return () => {};
  if (!hudRuntime.statusSegmentProviders.includes(fn)) {
    hudRuntime.statusSegmentProviders.push(fn);
  }
  return () => {
    const idx = hudRuntime.statusSegmentProviders.indexOf(fn);
    if (idx >= 0) hudRuntime.statusSegmentProviders.splice(idx, 1);
  };
}

/**
 * Show a priority DHUD banner for one player (`target > 0`) or all eligible
 * recipients (`target <= 0`). Returns the number of banners actually shown;
 * lower HUD presets and lane arbitration may suppress delivery.
 */
export function showBanner(target, text, opts = {}) {
  return showBannerImpl(hudRuntime, target, text, opts);
}

/**
 * Replace a player's (or all players') native status-text line for a bounded
 * duration. Returns the number of recipients updated.
 */
export function showToast(target, text, durationSec = 2.5) {
  return showToastImpl(hudRuntime, target, text, durationSec);
}

/**
 * Give a connected human a temporary native `BarTime2`, reserving that bar from
 * the normal defend display. A non-positive duration clears the reservation.
 */
export function setPersonalBarTime(playerId, durationSec, startPercent = 100) {
  setPersonalBarTimeImpl(hudRuntime, playerId, durationSec, startPercent);
}

/**
 * Release a personal bar reservation, restoring the active defend bar when
 * applicable or clearing the native bar otherwise.
 */
export function clearPersonalBarTime(playerId) {
  clearPersonalBarTimeImpl(hudRuntime, playerId);
}

/**
 * Render one EntWatch text frame for an eligible standard-HUD recipient.
 * Returns `false` and clears the channel when preferences or zone editing block it.
 */
export function renderEntWatch(playerId, text) {
  const p = reze.players.byId(playerId);
  if (!p || !p.connected || p.bot || p.hltv) return false;
  const pref = slotPrefs[playerId];
  const allow =
    hudEnabled &&
    pref &&
    pref.preset === HudPreset.STANDARD &&
    pref.entwatch &&
    !isZoneEditorActiveFor(playerId);
  if (!allow) {
    clearEntWatch(playerId);
    return false;
  }
  p.hud(
    {
      r: 165,
      g: 235,
      b: 255,
      x: 0.015,
      y: 0.28,
      holdTime: 1.15,
      fadeIn: 0,
      fadeOut: 0.05,
      channel: CH_ENTWATCH,
    },
    text
  );
  hudRuntime.hadEntWatch[playerId] = true;
  return true;
}

/**
 * Clear the remembered EntWatch channel for a slot, unless zone editing still
 * owns that player's display.
 */
export function clearEntWatch(playerId) {
  if (!hudRuntime.hadEntWatch[playerId]) return;
  hudRuntime.hadEntWatch[playerId] = false;
  const p = reze.players.byId(playerId);
  if (p && p.connected && !p.bot && !p.hltv && !isZoneEditorActiveFor(playerId)) {
    clearChannelForPlayer(p, CH_ENTWATCH);
  }
}

// ============================================================================
// Player Toggles, Presets & HUD Preferences Menu
// ============================================================================

/**
 * Return whether the global HUD and the slot's non-off preset are active.
 */
export function isHudEnabled(id) {
  return Boolean(hudEnabled && id >= 1 && id <= MAX_PLAYER_SLOTS && slotPrefs[id]?.preset !== HudPreset.OFF);
}

/**
 * Return a slot's normalized HUD preset; invalid slots default to `standard`.
 */
export function getHudPreset(id) {
  if (id < 1 || id > MAX_PLAYER_SLOTS) return HudPreset.STANDARD;
  return slotPrefs[id]?.preset || HudPreset.STANDARD;
}

/**
 * Return a copy of a slot's HUD preferences, or fresh defaults for an invalid slot.
 */
export function getPlayerHudPrefs(id) {
  if (id < 1 || id > MAX_PLAYER_SLOTS) return createDefaultPrefs();
  return { ...slotPrefs[id] };
}

/**
 * Normalize and persist a slot's HUD preset, clear widgets that are no longer
 * allowed, and optionally notify the player. Returns the applied preset.
 */
export function setHudPreset(id, preset, notify = false) {
  if (id < 1 || id > MAX_PLAYER_SLOTS) return HudPreset.STANDARD;
  const pref = slotPrefs[id];
  const next = normalizePreset(preset);
  if (next !== HudPreset.OFF) {
    pref.lastActivePreset = next;
  }
  pref.preset = next;
  updateSpeedCountAndReset(id);
  syncWorldUiForSlot(reze, id, pref);

  const p = reze.players.byId(id);
  if (p && p.connected) {
    if (next === HudPreset.OFF) {
      clearChannelForPlayer(p, CH_STATUS);
      clearChannelForPlayer(p, CH_OBJECTIVE);
      clearChannelForPlayer(p, CH_ENTWATCH);
      clearChannelForPlayer(p, CH_SPEED);
      clearNativeWidgetsForPlayer(hudRuntime, p);
    } else if (next === HudPreset.MINIMAL) {
      clearChannelForPlayer(p, CH_ENTWATCH);
      clearNativeWidgetsForPlayer(hudRuntime, p);
    }
    if (notify) {
      p.chat(i18n.t(id, "hud.preset_changed", { preset: next.toUpperCase() }));
    }
  }
  savePrefsToState();
  return next;
}

/**
 * Toggle a connected player's HUD between off and the last active preset.
 * Returns the resulting enabled state.
 */
export function toggleHud(id) {
  const p = reze.players.byId(id);
  if (!p || !p.connected || id < 1 || id > MAX_PLAYER_SLOTS) return false;
  const pref = slotPrefs[id];
  const target =
    pref.preset === HudPreset.OFF
      ? pref.lastActivePreset || HudPreset.STANDARD
      : HudPreset.OFF;
  setHudPreset(id, target, true);
  return target !== HudPreset.OFF;
}

/**
 * Toggle a connected player's preset between `minimal` and `standard`.
 * Returns `true` when minimal mode is now active.
 */
export function toggleHudMode(id) {
  const p = reze.players.byId(id);
  if (!p || !p.connected || id < 1 || id > MAX_PLAYER_SLOTS) return false;
  const pref = slotPrefs[id];
  const target = pref.preset === HudPreset.MINIMAL ? HudPreset.STANDARD : HudPreset.MINIMAL;
  setHudPreset(id, target, true);
  return target === HudPreset.MINIMAL;
}

/**
 * Toggle and persist a connected player's speedometer preference, notifying
 * them in chat. Returns the resulting enabled state.
 */
export function toggleSpeedometer(id) {
  const p = reze.players.byId(id);
  if (!p || !p.connected || id < 1 || id > MAX_PLAYER_SLOTS) return false;
  const pref = slotPrefs[id];
  pref.speed = !pref.speed;
  if (!pref.speed) {
    clearChannelForPlayer(p, CH_SPEED);
  }
  updateSpeedCountAndReset(id);
  savePrefsToState();
  p.chat(
    i18n.t(id, "hud.speed_toggled", {
      state: i18n.t(id, pref.speed ? "hud.state_on" : "hud.state_off"),
    })
  );
  return pref.speed;
}

/**
 * Return a slot's EntWatch preference; invalid slots default to enabled.
 */
export function isEntWatchEnabledFor(id) {
  if (id < 1 || id > MAX_PLAYER_SLOTS) return true;
  return Boolean(slotPrefs[id]?.entwatch);
}

/**
 * Set and persist a slot's EntWatch preference, clearing its channel when
 * disabled. Returns the resulting state, or `false` for an invalid slot.
 */
export function setEntWatchEnabledFor(id, enabled) {
  if (id < 1 || id > MAX_PLAYER_SLOTS) return false;
  slotPrefs[id].entwatch = Boolean(enabled);
  if (!slotPrefs[id].entwatch) clearEntWatch(id);
  savePrefsToState();
  return slotPrefs[id].entwatch;
}

/**
 * Toggle and persist a slot's event-banner preference.
 * Returns the resulting state, or `false` for an invalid slot.
 */
export function toggleBanners(id) {
  if (id < 1 || id > MAX_PLAYER_SLOTS) return false;
  slotPrefs[id].banners = !slotPrefs[id].banners;
  savePrefsToState();
  return slotPrefs[id].banners;
}

/**
 * Toggle and persist the slot's 3D boss UI preference, synchronizing native
 * world UI immediately. Returns the resulting state.
 */
export function toggleBoss3d(id) {
  if (id < 1 || id > MAX_PLAYER_SLOTS) return false;
  const pref = slotPrefs[id];
  pref.boss3d = !pref.boss3d;
  syncWorldUiForSlot(reze, id, pref);
  savePrefsToState();
  return pref.boss3d;
}

function hideModeLabel(id) {
  const hm = reze.hide.getMode(id);
  if (!hm || hm.mode === "off") return `\\r${i18n.t(id, "hud.state_off")}`;
  if (hm.mode === "teammates") return i18n.t(id, "hud.hide_all");
  return i18n.t(id, "hud.hide_nearby", { radius: Math.round(hm.radius || 0) });
}

function presetMenuLabel(id, preset) {
  if (preset === HudPreset.OFF) return i18n.t(id, "hud.preset_off");
  if (preset === HudPreset.MINIMAL) return i18n.t(id, "hud.preset_minimal");
  return i18n.t(id, "hud.preset_standard");
}

function cyclePreset(id) {
  const cur = getHudPreset(id);
  if (cur === HudPreset.STANDARD) return setHudPreset(id, HudPreset.MINIMAL, false);
  if (cur === HudPreset.MINIMAL) return setHudPreset(id, HudPreset.OFF, false);
  return setHudPreset(id, HudPreset.STANDARD, false);
}

// Unified Preferences & Visuals — 8 items, fits cleanly across 2 menu pages.
/**
 * Open the preferences-and-visuals menu for a connected non-bot player.
 * Returns whether the menu was shown.
 */
export function openHudMenu(id) {
  const p = reze.players.byId(id);
  if (!p || !p.connected || p.bot) return false;
  const pref = slotPrefs[id];

  const onLbl = i18n.t(id, "hud.state_enabled");
  const offLbl = i18n.t(id, "hud.state_disabled");
  const items = [
    { id: "preset", label: i18n.t(id, "hud.menu_preset", { value: presetMenuLabel(id, pref.preset) }), enabled: true },
    { id: "speed", label: i18n.t(id, "hud.menu_speed", { value: pref.speed ? onLbl : offLbl }), enabled: true },
    { id: "entwatch", label: i18n.t(id, "hud.menu_entwatch", { value: pref.entwatch ? onLbl : offLbl }), enabled: true },
    { id: "banners", label: i18n.t(id, "hud.menu_banners", { value: pref.banners ? onLbl : offLbl }), enabled: true },
    { id: "boss3d", label: i18n.t(id, "hud.menu_boss3d", { value: pref.boss3d ? onLbl : offLbl }), enabled: true },
    { id: "hide", label: i18n.t(id, "hud.menu_hide", { value: hideModeLabel(id) }), enabled: true },
    { id: "autorebuy", label: i18n.t(id, "hud.menu_autorebuy", { value: isAutoRebuyEnabled(id) ? onLbl : offLbl }), enabled: true },
    { id: "back", label: i18n.t(id, "hud.menu_back"), enabled: true },
  ];

  p.showMenu(
    { title: i18n.t(id, "hud.menu_title"), items, timeoutSec: 30, exitOption: true },
    (_idx, actionId) => {
      if (!actionId) return;
      if (actionId === "back") {
        core.emit("open_main_menu", { playerId: id });
        return;
      }
      if (actionId === "preset") cyclePreset(id);
      else if (actionId === "speed") toggleSpeedometer(id);
      else if (actionId === "entwatch") setEntWatchEnabledFor(id, !isEntWatchEnabledFor(id));
      else if (actionId === "banners") toggleBanners(id);
      else if (actionId === "boss3d") toggleBoss3d(id);
      else if (actionId === "hide") core.emit("toggle_hide_mode", { playerId: id });
      else if (actionId === "autorebuy") toggleAutoRebuy(id);
      openHudMenu(id);
    }
  );
  return true;
}

/**
 * Override the class label and optional RGB rendered for a slot. An empty name
 * clears the override. Returns `false` only for an invalid slot.
 */
export function setPlayerClassOverride(id, className, rgb = null) {
  if (id < 1 || id > MAX_PLAYER_SLOTS) return false;
  const name = String(className || "").trim();
  if (!name) {
    hudRuntime.playerClassOverrides[id] = null;
    return true;
  }
  const color = Array.isArray(rgb) && rgb.length === 3
    ? [clamp(Number(rgb[0]) || 0, 0, 255), clamp(Number(rgb[1]) || 0, 0, 255), clamp(Number(rgb[2]) || 0, 0, 255)]
    : null;
  hudRuntime.playerClassOverrides[id] = { name, rgb: color };
  return true;
}

/**
 * Clear a slot's class-display override. Invalid slots are ignored.
 */
export function clearPlayerClassOverride(id) {
  if (id < 1 || id > MAX_PLAYER_SLOTS) return;
  hudRuntime.playerClassOverrides[id] = null;
}

// ============================================================================
// Initialization & Hook Registration
// ============================================================================

/**
 * Load HUD configuration and preferences, then register menu, lifecycle, and
 * scheduled rendering handlers. Repeated calls are no-ops.
 */
export function initHud() {
  if (initialized) return;
  initialized = true;

  hudRecipients = [];
  hudRecipientsDirty = true;
  hudRecipientsSim = false;

  loadHudConfig();
  restorePrefsFromState();

  cfg.onReload(() => {
    loadHudConfig();
  });

  shop.registerMainMenuAction("hud", openHudMenu);
  core.on("open_hud_menu", (ev) => {
    if (ev && ev.playerId) openHudMenu(ev.playerId);
  });

  reze.on("player_putinserver", (p) => {
    slotPrefs[p.id] = createDefaultPrefs();
    hudRuntime.firstJoinHintSent.delete(p.id);
    resetPlayerWidgets(hudRuntime, p.id);
    updateSpeedCountAndReset(p.id);
    syncWorldUiForSlot(reze, p.id, slotPrefs[p.id]);
    hudRecipientsDirty = true;
  });

  reze.on("player_disconnect", (ev) => {
    const id = ev.playerId;
    if (id >= 1 && id <= MAX_PLAYER_SLOTS) {
      slotPrefs[id] = createDefaultPrefs();
      hudRuntime.playerClassOverrides[id] = null;
      hudRuntime.firstJoinHintSent.delete(id);
      resetPlayerWidgets(hudRuntime, id);
      updateSpeedCountAndReset(id);
    }
    hudRecipientsDirty = true;
  });

  reze.on("client_command", (ev) => {
    const p = ev.player;
    if (!p || !p.connected || p.bot) return;

    const cmd = (ev.command || "").toLowerCase();
    if (cmd === "reze_hud") { toggleHud(p.id); ev.cancel(); return; }
    if (cmd === "reze_hudmode") { toggleHudMode(p.id); ev.cancel(); return; }
    if (cmd === "reze_speed") { toggleSpeedometer(p.id); ev.cancel(); return; }
    if (cmd === "reze_hudmenu" || cmd === "reze_prefs") { openHudMenu(p.id); ev.cancel(); return; }

    if (cmd === "say" || cmd === "say_team") {
      const msg = stripQuotes(ev.args).toLowerCase();
      if (msg === "/hud" || msg === "!hud") {
        toggleHud(p.id); ev.cancel();
      } else if (msg === "/hudmode" || msg === "!hudmode") {
        toggleHudMode(p.id); ev.cancel();
      } else if (msg === "/speed" || msg === "!speed" || msg === "/speedometer" || msg === "!speedometer") {
        toggleSpeedometer(p.id); ev.cancel();
      } else if (msg === "/hudmenu" || msg === "!hudmenu" || msg === "/prefs" || msg === "!prefs") {
        openHudMenu(p.id); ev.cancel();
      }
    }
  });

  const eventHandlers = createHudEventHandlers(hudRuntime);
  core.on("econ_level_up", eventHandlers.onEconomyLevelUp);
  core.on("credits_changed", eventHandlers.onCreditsChanged);
  reze.on("player_spawn", eventHandlers.onPlayerSpawn);
  core.on("state_changed", eventHandlers.onStateChanged);

  reze.on("map_start", () => {
    hudRuntime.cachedHudCycle = null;
    hudRuntime.countdownState = { active: false, secondsLeft: 0 };
    hudRuntime.playerClassOverrides.fill(null);
  });

  reze.on("before_reload", () => {
    hudRuntime.cachedHudCycle = null;
    hudRuntime.countdownState = { active: false, secondsLeft: 0 };
    for (let i = 1; i <= MAX_PLAYER_SLOTS; i++) {
      if (hudRuntime.toastTimers[i]) {
        reze.clearTimer(hudRuntime.toastTimers[i]);
        hudRuntime.toastTimers[i] = 0;
      }
    }
  });

  core.on("round_start", eventHandlers.onRoundStart);
  core.on("countdown_tick", eventHandlers.onCountdownTick);
  core.on("mode_start", eventHandlers.onModeStart);
  core.on("infect_post", eventHandlers.onInfectPost);
  core.on("defend_start", eventHandlers.onDefendStart);
  core.on("defend_end", eventHandlers.onDefendEnd);
  core.on("boss_spawn", eventHandlers.onBossSpawn);
  core.on("boss_killed", eventHandlers.onBossKilled);
  core.on("escape_triggered", eventHandlers.onEscapeTriggered);
  core.on("round_end", eventHandlers.onRoundEnd);

  reze.on("tick_10hz", () => {
    const tok = reze.perf.begin("hud.tick_10hz");
    try {
      if (!hudEnabled) return;

      const { humans, sim } = getActiveHudRecipients();
      if (humans.length === 0) return;

      renderSpeedometers(hudRuntime, humans, sim);

      const stride = refreshHz >= 2 ? 5 : 10;
      const subTick = tick10HzCounter;
      tick10HzCounter = (tick10HzCounter + 1) % stride;

      renderAllHuds(hudRuntime, humans, sim, subTick, stride);
    } finally {
      reze.perf.end(tok);
    }
  });
}

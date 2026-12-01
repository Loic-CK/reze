/**
 * ReZE Native — HUD, DHUD Banners & 10Hz Bhop Speedometer (`modules/hud.js`)
 *
 * Native implementation:
 *  - Persistent Status HUD (Full / Compact / Free Spectator) on GoldSrc channel 1:
 *    Role badge & Class, HP/AP, Ammo Points, Level & XP progress bar, Humans vs Zombies,
 *    Round State / Warmup restart timer / Mode name, Stage, and Team Leader badge.
 *  - Defend Timer progress bar (channel 2) & Boss HP progress bar (channel 3).
 *  - Toggleable 10Hz Bhop Speedometer (channel 4) with 4 velocity color tiers
 *    (<260 white, 260-339 cyan, 340-419 bright green, >=420 gold) for alive & spectators.
 *  - Event-driven DHUD banners: Warmup countdown & completion, Countdown freeze hold
 *    ("GET READY — MOVE IN Xs" -> "GO! RUN!"), Mode start, First-Zombie & Infection,
 *    Defend start/end, Boss spawn/defeat, Escape, Round End, and gold Level Up.
 *  - Interactive HUD Preferences menu (`/hudmenu`, `reze_hudmenu`, and M Main Menu).
 */

import * as reze from "reze";
import * as cfg from "../core/config.js";
import * as core from "../core/engine.js";
import * as classes from "./classes.js";
import * as director from "./director.js";
import * as econ from "./economy.js";
import * as shop from "./shop.js";
import { isEntWatchEnabledFor, setEntWatchEnabledFor } from "../addons/materia.js";
import { isAutoRebuyEnabled, toggleAutoRebuy } from "../addons/weapons.js";
import { clamp, parseRgb, stripQuotes } from "./hud/format.js";
import {
  restorePreferencesFromState,
  savePreferencesToState,
  setSpeedometerPreference,
} from "./hud/preferences.js";
import { renderAllHuds, renderSpeedometers } from "./hud/renderers.js";
import { createHudEventHandlers } from "./hud/events.js";

const MAX_SLOTS = 32;
const HUD_BAR_SEGMENTS = 14;
const HUD_XP_BAR_SEGMENTS = 10;
const HUD_THROTTLE_INFECT = 1.5;

// Dedicated GoldSrc HUD channels (1..4) — zero channel collisions!
const CH_STATUS = 1;
const CH_DEFEND = 2;
const CH_BOSS = 3;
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

// Per-player preferences (1-based slots 1..32, preserved across hot-reload)
const playerHudOn = new Array(MAX_SLOTS + 1).fill(true);
const playerSpeedometer = new Array(MAX_SLOTS + 1).fill(true);
const playerHudCompact = new Array(MAX_SLOTS + 1).fill(false);

// Dynamic round state for smooth bars & throttled banners
let tick10HzCounter = 0;
let defendTotal = 0.0;
let lastInfectBanner = 0.0;
let lastWarmupDhudSec = -1;
let shownWarmupRestarting = false;

// Cached HUD recipient list — rebuilt only on connect/disconnect, init, or a
// sim-flag change, so the steady-state 10Hz tick avoids a players.all().filter()
// allocation every tick.
let hudRecipients = [];
let hudRecipientsDirty = true;
let hudRecipientsSim = false;

// Delta-throttled speedometer state: last speed sent per slot & how many
// consecutive ticks that speed has been re-skipped. speedometerEnabledCount
// tracks how many slots have the speedometer pref ON (upper bound incl. empty
// slots) so renderSpeedometers can early-out in O(1) when nobody wants it.
const lastSpeedSent = new Int16Array(MAX_SLOTS + 1).fill(-1);
const speedFreshTicks = new Uint8Array(MAX_SLOTS + 1);
let speedometerEnabledCount = MAX_SLOTS; // playerSpeedometer[] defaults to all-ON

// Shared per-cycle HUD snapshot: computed once per stride cycle in
// renderAllHuds (subTick 0) and reused for subTick 1..stride-1, so the
// round-wide getters run once per cycle instead of once per sub-tick.
// Invalidated by loadHudConfig() and the map/round/defend/boss/reload events.
let cachedHudCycle = null;

const hudRuntime = {
  reze,
  cfg,
  core,
  classes,
  director,
  econ,
  maxSlots: MAX_SLOTS,
  hudBarSegments: HUD_BAR_SEGMENTS,
  hudXpBarSegments: HUD_XP_BAR_SEGMENTS,
  infectThrottle: HUD_THROTTLE_INFECT,
  statusChannel: CH_STATUS,
  defendChannel: CH_DEFEND,
  bossChannel: CH_BOSS,
  speedChannel: CH_SPEED,
  playerHudOn,
  playerSpeedometer,
  playerHudCompact,
  lastSpeedSent,
  speedFreshTicks,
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
  get defendTotal() {
    return defendTotal;
  },
  set defendTotal(value) {
    defendTotal = value;
  },
  get lastInfectBanner() {
    return lastInfectBanner;
  },
  set lastInfectBanner(value) {
    lastInfectBanner = value;
  },
  get lastWarmupDhudSec() {
    return lastWarmupDhudSec;
  },
  set lastWarmupDhudSec(value) {
    lastWarmupDhudSec = value;
  },
  get shownWarmupRestarting() {
    return shownWarmupRestarting;
  },
  set shownWarmupRestarting(value) {
    shownWarmupRestarting = value;
  },
  get cachedHudCycle() {
    return cachedHudCycle;
  },
  set cachedHudCycle(value) {
    cachedHudCycle = value;
  },
};

// ============================================================================
// Helpers
// ============================================================================

// Stress-driver flag: when true, connected bots are treated as HUD recipients
// (default-ON) so the full HUD formatting path is exercised for them too.
const simHumanBots = () => reze.state.get("reze.stress.simulateHumanBots") === true;

function loadHudConfig() {
  hudEnabled = Boolean(cfg.get("hud.enabled", true));
  refreshHz = clamp(Math.round(Number(cfg.get("hud.refresh_hz", 2)) || 2), 1, 2);
  showDhud = Boolean(cfg.get("hud.show_dhud", true));
  showDefendBar = Boolean(cfg.get("hud.show_defend_bar", true));
  showBossBar = Boolean(cfg.get("hud.show_boss_bar", true));
  // Canonical key only: round.freeze_until_seconds (core.* shadow removed at the v1.0.0 freeze)
  const rawFreezeUntil = Number(cfg.get("round.freeze_until_seconds", 10));
  freezeUntilSeconds = Number.isFinite(rawFreezeUntil) ? Math.max(0, Math.round(rawFreezeUntil)) : 10;
  colorHuman = parseRgb(cfg.get("hud.color_human", null), [90, 200, 255]);
  colorZombie = parseRgb(cfg.get("hud.color_zombie", null), [255, 90, 70]);

  const cur = econ.getCurrencyName();
  currencyName = cur && String(cur).trim() ? String(cur) : "Ammo Points";

  // Config (incl. currency name / colors) changed — drop the stale snapshot.
  cachedHudCycle = null;
}

function savePrefsToState() {
  savePreferencesToState(reze, MAX_SLOTS, playerHudOn, playerSpeedometer, playerHudCompact);
}

function restorePrefsFromState() {
  speedometerEnabledCount = restorePreferencesFromState(
    reze,
    MAX_SLOTS,
    playerHudOn,
    playerSpeedometer,
    playerHudCompact
  );
}

// Sets the speedometer pref for a slot, keeping speedometerEnabledCount in sync
// and resetting the delta-throttle state so the new value is always sent fresh.
function setSpeedometerPref(id, on) {
  speedometerEnabledCount = setSpeedometerPreference(
    id,
    on,
    MAX_SLOTS,
    playerSpeedometer,
    speedometerEnabledCount,
    lastSpeedSent,
    speedFreshTicks
  );
}

function clearHudChannel(player, channel) {
  if (!player || !player.connected || player.bot || player.hltv) return;
  player.hud(
    { r: 0, g: 0, b: 0, x: 0, y: 0, holdTime: 0.01, fadeIn: 0, fadeOut: 0, channel },
    " "
  );
}

// Rendering is implemented in injected, cycle-free helpers in hud/renderers.js.

// ============================================================================
// Player Toggles & HUD Preferences Menu
// ============================================================================

// Per-player /hud gate shared with stagehud.js: global hud.enabled AND the
// player's own toggle for a valid slot.
export function isHudEnabled(id) {
  return Boolean(hudEnabled && id >= 1 && id <= MAX_SLOTS && playerHudOn[id]);
}

export function toggleHud(id) {
  const p = reze.players.byId(id);
  if (!p || !p.connected) return false;

  playerHudOn[id] = !playerHudOn[id];
  if (!playerHudOn[id]) {
    clearHudChannel(p, CH_STATUS);
    clearHudChannel(p, CH_DEFEND);
    clearHudChannel(p, CH_BOSS);
    clearHudChannel(p, CH_SPEED);
  }
  savePrefsToState();

  p.chat(
    `^4[ReZE]^1 HUD is now ^3${playerHudOn[id] ? "ON" : "OFF"}^1. Type ^4/hudmode^1 to switch Full/Compact.`
  );
  return playerHudOn[id];
}

export function toggleHudMode(id) {
  const p = reze.players.byId(id);
  if (!p || !p.connected) return false;

  playerHudCompact[id] = !playerHudCompact[id];
  if (!playerHudOn[id]) {
    playerHudOn[id] = true;
  }
  savePrefsToState();

  p.chat(`^4[ReZE]^1 HUD style set to ^3${playerHudCompact[id] ? "Compact" : "Full"}^1.`);
  return playerHudCompact[id];
}

export function toggleSpeedometer(id) {
  const p = reze.players.byId(id);
  if (!p || !p.connected) return false;

  setSpeedometerPref(id, !playerSpeedometer[id]);
  if (!playerSpeedometer[id]) {
    clearHudChannel(p, CH_SPEED);
  }
  savePrefsToState();

  p.chat(
    `^4[ReZE]^1 Bhop Speedometer is now ^3${playerSpeedometer[id] ? "ON" : "OFF"}^1.`
  );
  return playerSpeedometer[id];
}

function hideModeLabel(id) {
  const hm = reze.hide.getMode(id);
  if (!hm || hm.mode === "off") return "\\rOFF";
  if (hm.mode === "teammates") return "\\yAll";
  return `\\yNearby (${Math.round(hm.radius || 0)}u)`;
}

// Unified Preferences & Visuals — 7 items, always 1 single page.
export function openHudMenu(id) {
  const p = reze.players.byId(id);
  if (!p || !p.connected || p.bot) return false;

  const items = [
    {
      id: "toggle",
      label: `Status HUD: ${playerHudOn[id] ? "\\yEnabled" : "\\rDisabled"}`,
      enabled: true,
    },
    {
      id: "style",
      label: `Layout Mode: \\y${playerHudCompact[id] ? "Compact" : "Full"}`,
      enabled: true,
    },
    {
      id: "speed",
      label: `Bhop Speedometer: ${playerSpeedometer[id] ? "\\yEnabled" : "\\rDisabled"}`,
      enabled: true,
    },
    {
      id: "hide",
      label: `Hide Teammates: ${hideModeLabel(id)}`,
      enabled: true,
    },
    {
      id: "entwatch",
      label: `EntWatch HUD: ${isEntWatchEnabledFor(id) ? "\\yEnabled" : "\\rDisabled"}`,
      enabled: true,
    },
    {
      id: "autorebuy",
      label: `Weapon Auto-Rebuy: ${isAutoRebuyEnabled(id) ? "\\yEnabled" : "\\rDisabled"}`,
      enabled: true,
    },
    { id: "back", label: "\\w<- Back to Main Menu", enabled: true },
  ];

  p.showMenu(
    {
      title: "ReZE Preferences & Visuals",
      items,
      timeoutSec: 30,
      exitOption: true,
    },
    (_idx, actionId) => {
      if (!actionId) return;
      if (actionId === "back") {
        core.emit("open_main_menu", { playerId: id });
        return;
      }
      if (actionId === "toggle") toggleHud(id);
      else if (actionId === "style") toggleHudMode(id);
      else if (actionId === "speed") toggleSpeedometer(id);
      else if (actionId === "hide") core.emit("toggle_hide_mode", { playerId: id });
      else if (actionId === "entwatch") setEntWatchEnabledFor(id, !isEntWatchEnabledFor(id));
      else if (actionId === "autorebuy") toggleAutoRebuy(id);
      // Re-open so the refreshed state is visible immediately
      openHudMenu(id);
    }
  );
  return true;
}

// ============================================================================
// Initialization & Hook Registration
// ============================================================================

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

  // Wire into Unified M Main Menu (`modules/shop.js`)
  shop.registerMainMenuAction("hud", openHudMenu);
  core.on("open_hud_menu", (ev) => {
    if (ev && ev.playerId) openHudMenu(ev.playerId);
  });

  // Player lifecycle
  reze.on("player_putinserver", (p) => {
    playerHudOn[p.id] = true;
    setSpeedometerPref(p.id, true);
    playerHudCompact[p.id] = false;
    hudRecipientsDirty = true;
  });

  reze.on("player_disconnect", (ev) => {
    const id = ev.playerId;
    if (id >= 1 && id <= MAX_SLOTS) {
      playerHudOn[id] = false;
      setSpeedometerPref(id, false);
      playerHudCompact[id] = false;
    }
    hudRecipientsDirty = true;
  });

  // Chat & console client commands
  reze.on("client_command", (ev) => {
    const p = ev.player;
    if (!p || !p.connected || p.bot) return;

    const cmd = (ev.command || "").toLowerCase();
    if (cmd === "reze_hud") {
      toggleHud(p.id);
      ev.cancel();
      return;
    }
    if (cmd === "reze_hudmode") {
      toggleHudMode(p.id);
      ev.cancel();
      return;
    }
    if (cmd === "reze_speed") {
      toggleSpeedometer(p.id);
      ev.cancel();
      return;
    }
    if (cmd === "reze_hudmenu") {
      openHudMenu(p.id);
      ev.cancel();
      return;
    }

    if (cmd === "reze_prefs") {
      openHudMenu(p.id);
      ev.cancel();
      return;
    }

    if (cmd === "say" || cmd === "say_team") {
      const msg = stripQuotes(ev.args).toLowerCase();
      if (msg === "/hud" || msg === "!hud") {
        toggleHud(p.id);
        ev.cancel();
      } else if (msg === "/hudmode" || msg === "!hudmode") {
        toggleHudMode(p.id);
        ev.cancel();
      } else if (
        msg === "/speed" ||
        msg === "!speed" ||
        msg === "/speedometer" ||
        msg === "!speedometer"
      ) {
        toggleSpeedometer(p.id);
        ev.cancel();
      } else if (msg === "/hudmenu" || msg === "!hudmenu") {
        openHudMenu(p.id);
        ev.cancel();
      } else if (msg === "/prefs" || msg === "!prefs") {
        openHudMenu(p.id);
        ev.cancel();
      }
    }
  });

  // Event-driven DHUD banners
  const eventHandlers = createHudEventHandlers(hudRuntime);
  core.on("econ_level_up", eventHandlers.onEconomyLevelUp);
  core.on("state_changed", eventHandlers.onStateChanged);

  reze.on("map_start", () => {
    cachedHudCycle = null;
  });

  reze.on("before_reload", () => {
    cachedHudCycle = null;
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

  // Master 10Hz HUD tick (drives 10Hz speedometer + strided 2Hz/1Hz main HUD)
  reze.on("tick_10hz", () => {
    const tok = reze.perf.begin("hud.tick_10hz");
    try {
      if (!hudEnabled) return;

      const sim = simHumanBots();
      // Rebuild the cached recipient list only on connect/disconnect, init, or
      // a sim-flag change — steady-state ticks reuse the array as-is.
      if (hudRecipientsDirty || sim !== hudRecipientsSim) {
        hudRecipients = reze.players.all().filter((p) => p.connected && !p.hltv && (!p.bot || sim));
        hudRecipientsDirty = false;
        hudRecipientsSim = sim;
      }
      const humans = hudRecipients;
      if (humans.length === 0) return;

      renderSpeedometers(hudRuntime, humans, sim);

      // Stagger the main HUD render across 10Hz sub-ticks: advance the
      // sub-tick counter EVERY tick and let renderAllHuds pick its slice.
      const stride = refreshHz >= 2 ? 5 : 10;
      const subTick = tick10HzCounter;
      tick10HzCounter = (tick10HzCounter + 1) % stride;

      renderAllHuds(hudRuntime, humans, sim, subTick, stride);
    } finally {
      reze.perf.end(tok);
    }
  });
}

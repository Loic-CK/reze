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

// ============================================================================
// Helpers
// ============================================================================

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function parseRgb(arr, fallback) {
  if (Array.isArray(arr) && arr.length >= 3) {
    return [
      clamp(Math.round(Number(arr[0]) || 0), 0, 255),
      clamp(Math.round(Number(arr[1]) || 0), 0, 255),
      clamp(Math.round(Number(arr[2]) || 0), 0, 255),
    ];
  }
  return fallback;
}

function buildSegmentedBar(segments, ratio) {
  const filled = clamp(Math.round(clamp(ratio, 0, 1) * segments), 0, segments);
  return "#".repeat(filled) + "-".repeat(segments - filled);
}

function stripQuotes(s) {
  const t = String(s || "").trim();
  if (t.length >= 2 && t.startsWith('"') && t.endsWith('"')) {
    return t.slice(1, -1).trim();
  }
  return t;
}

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
  const prefs = {};
  for (let i = 1; i <= MAX_SLOTS; i++) {
    prefs[i] = {
      on: playerHudOn[i],
      spd: playerSpeedometer[i],
      cmp: playerHudCompact[i],
    };
  }
  reze.state.set("hud.prefs", prefs);
}

function restorePrefsFromState() {
  const saved = reze.state.get("hud.prefs");
  if (!saved || typeof saved !== "object") return;
  for (let i = 1; i <= MAX_SLOTS; i++) {
    const rec = saved[i];
    if (rec && typeof rec === "object") {
      if (typeof rec.on === "boolean") playerHudOn[i] = rec.on;
      if (typeof rec.spd === "boolean") playerSpeedometer[i] = rec.spd;
      if (typeof rec.cmp === "boolean") playerHudCompact[i] = rec.cmp;
    }
  }
  speedometerEnabledCount = 0;
  for (let i = 1; i <= MAX_SLOTS; i++) {
    if (playerSpeedometer[i]) speedometerEnabledCount++;
  }
}

// Sets the speedometer pref for a slot, keeping speedometerEnabledCount in sync
// and resetting the delta-throttle state so the new value is always sent fresh.
function setSpeedometerPref(id, on) {
  if (id < 1 || id > MAX_SLOTS) return;
  const was = Boolean(playerSpeedometer[id]);
  const val = Boolean(on);
  playerSpeedometer[id] = val;
  if (was !== val) {
    speedometerEnabledCount += val ? 1 : -1;
    if (speedometerEnabledCount < 0) speedometerEnabledCount = 0;
  }
  lastSpeedSent[id] = -1;
  speedFreshTicks[id] = 0;
}

function clearHudChannel(player, channel) {
  if (!player || !player.connected || player.bot || player.hltv) return;
  player.hud(
    { r: 0, g: 0, b: 0, x: 0, y: 0, holdTime: 0.01, fadeIn: 0, fadeOut: 0, channel },
    " "
  );
}

function getSpectatedTarget(player) {
  const ent = reze.entities.byId(player.id);
  if (!ent || !ent.valid) return null;
  const specId = ent.getIntUser(2); // pev->iuser2 = spectator target player slot
  if (specId >= 1 && specId <= MAX_SLOTS && specId !== player.id) {
    const target = reze.players.byId(specId);
    if (target && target.connected && target.alive) {
      return target;
    }
  }
  return null;
}

function resolveRoleBadge(id) {
  switch (core.getRole(id)) {
    case core.Role.BOSS:
      return "BOSS";
    case core.Role.FIRST_ZOMBIE:
      return "FIRST ZM";
    case core.Role.ZOMBIE:
      return "ZOMBIE";
    case core.Role.HERO:
      return "HERO";
    case core.Role.HUMAN:
      return "HUMAN";
    default:
      return core.isZombie(id) ? "ZOMBIE" : "HUMAN";
  }
}

function resolveClassName(id) {
  try {
    const cls = classes.getPlayerClass(id);
    if (cls) {
      if (typeof cls === "string" && cls.trim()) return cls;
      if (typeof cls === "object" && cls.name) return String(cls.name);
    }
  } catch (_err) {
    // Fallback to role label if classes module isn't populated yet
  }

  switch (core.getRole(id)) {
    case core.Role.BOSS:
      return "Boss Zombie";
    case core.Role.FIRST_ZOMBIE:
      return "First Zombie";
    case core.Role.ZOMBIE:
      return "Zombie";
    case core.Role.HERO:
      return "Hero";
    case core.Role.HUMAN:
      return "Human";
    default:
      return core.isZombie(id) ? "Zombie" : "Human";
  }
}

function getGameStateLabel(state) {
  switch (state) {
    case core.State.WAITING:
      return "Waiting for Players";
    case core.State.WARMUP:
      return "Warmup";
    case core.State.COUNTDOWN:
      return "Infection Countdown";
    case core.State.ACTIVE:
      return "Escape Active";
    case core.State.ROUND_END:
      return "Round End";
    default:
      return "ReZE";
  }
}

function getSafePlayerName(id) {
  const p = reze.players.byId(id);
  return p && p.connected && p.name ? p.name : `Player #${id}`;
}

// ============================================================================
// 10Hz Bhop Speedometer & Consolidated 2Hz/1Hz Status/Defend/Boss Renderer
// ============================================================================

function renderSpeedometers(humans, sim = false) {
  // O(1) early-out when no slot has the speedometer enabled. Simulated bots may
  // still render without ever toggling, so only skip when NOT simulating.
  if (!sim && speedometerEnabledCount <= 0) return;
  for (let i = 0; i < humans.length; i++) {
    const p = humans[i];
    // Simulated human bots default to HUD ON when the stress driver is active
    const hudOn = playerHudOn[p.id] || (sim && Boolean(p.bot));
    if (!hudOn || !playerSpeedometer[p.id]) continue;

    let target = p;
    if (!p.alive) {
      target = getSpectatedTarget(p);
      if (!target) continue;
    }

    const speed = Math.round(reze.vec.length2D(target.velocity));
    // Delta-throttle: re-send an unchanged speed at most every 5 ticks (0.5s).
    // holdTime 0.55 > 0.5s guarantees zero flicker while skipping ~80% of the
    // stationary p.hud calls.
    if (speed === lastSpeedSent[p.id] && speedFreshTicks[p.id] < 4) {
      speedFreshTicks[p.id]++;
      continue;
    }
    lastSpeedSent[p.id] = speed;
    speedFreshTicks[p.id] = 0;
    let r = 230;
    let g = 230;
    let b = 230;
    if (speed >= 420) {
      r = 255;
      g = 215;
      b = 50;
    } else if (speed >= 340) {
      r = 80;
      g = 255;
      b = 110;
    } else if (speed >= 260) {
      r = 80;
      g = 220;
      b = 255;
    }

    p.hud(
      {
        r,
        g,
        b,
        x: -1.0,
        y: 0.78,
        effects: 0,
        fxTime: 0.0,
        holdTime: 0.55,
        fadeIn: 0.0,
        fadeOut: 0.04,
        channel: CH_SPEED,
      },
      `${speed} u/s`
    );
  }
}

function renderAllHuds(humans, sim = false, subTick = 0, stride = 1) {
  const holdTime = refreshHz >= 2 ? 0.65 : 1.15;

  // Fetch round-wide data ONCE per stride cycle: on the first sub-tick
  // (or after an invalidation) compute and cache the shared snapshot, then
  // reuse it for subTick 1..stride-1 so the getters below run O(1/stride).
  if (subTick === 0 || !cachedHudCycle) {
    const state = core.getState();
    const counts = core.getCounts();
    const aliveHumans = counts.aliveHumans;
    const aliveZombies = counts.aliveZombies;
    const curMode = core.getCurrentMode();

    let modeName = "";
    if (state === core.State.WARMUP) {
      const warmupSec = Math.ceil(core.getStateTimeLeft());
      if (warmupSec > 0) {
        modeName = `Warmup (Restart in ${warmupSec}s)`;
        if (showDhud && warmupSec !== lastWarmupDhudSec) {
          lastWarmupDhudSec = warmupSec;
          const wr = warmupSec <= 3 ? 80 : 255;
          const wg = warmupSec <= 3 ? 255 : 200;
          const wb = warmupSec <= 3 ? 130 : 50;
          reze.hud.dhud(
            0,
            { r: wr, g: wg, b: wb, x: -1.0, y: 0.24, holdTime: 1.05, fadeIn: 0.05, fadeOut: 0.15 },
            `WARMUP — Game restarting in ${warmupSec} ${warmupSec === 1 ? "second" : "seconds"}...`
          );
        }
      } else {
        modeName = "Warmup (Restarting...)";
        if (showDhud && lastWarmupDhudSec > 0 && !shownWarmupRestarting) {
          shownWarmupRestarting = true;
          reze.hud.dhud(
            0,
            { r: 80, g: 255, b: 130, x: -1.0, y: 0.24, holdTime: 2.0, fadeIn: 0.05, fadeOut: 0.3 },
            "WARMUP COMPLETE\nRestarting round..."
          );
        }
      }
    } else if (curMode && curMode.name) {
      modeName = curMode.name;
    } else {
      modeName = getGameStateLabel(state);
    }

    // Director snapshot (once per cycle)
    const leaderId = director.getLeader();
    const leaderName = leaderId > 0 ? getSafePlayerName(leaderId) : "";
    const stage = director.getStage();
    const stageName = director.getStageName();
    const flow = director.getStageFlow();

    // When stagehud's defend bar is active it owns the defend countdown, so
    // hud.js must not stack a second bar on CH_DEFEND — render only one.
    const stageHudOwnsDefend =
      Boolean(cfg.get("stage_hud.enabled", true)) &&
      Boolean(cfg.get("stage_hud.show_defend_bar", true));

    let defending = false;
    let defendLeft = 0;
    let defendMsg = "";
    if (showDefendBar && !stageHudOwnsDefend) {
      const def = director.getDefendState();
      if (def && def.active && def.remaining > 0) {
        defending = true;
        defendLeft = def.remaining;
        const total = Math.max(defendTotal, def.total || def.remaining, 1);
        defendTotal = total;
        const label = def.label || "DEFEND";
        const bar = buildSegmentedBar(HUD_BAR_SEGMENTS, defendLeft / total);
        defendMsg = `[ ${label}: ${Math.ceil(defendLeft)}s ]\n[${bar}]`;
      }
    }

    let bossActive = false;
    let bossMsg = "";
    if (showBossBar) {
      const boss = director.getBossState();
      if (boss && boss.active && boss.hp > 0 && boss.maxHp > 0) {
        bossActive = true;
        const ratio = clamp(boss.hp / boss.maxHp, 0, 1);
        const bar = buildSegmentedBar(HUD_BAR_SEGMENTS, ratio);
        bossMsg = `[ BOSS: ${boss.name || "Boss"} | ${Math.round(boss.hp)} / ${Math.round(boss.maxHp)} (${Math.round(ratio * 100)}%) ]\n[${bar}]`;
      }
    }

    cachedHudCycle = {
      state,
      counts,
      aliveHumans,
      aliveZombies,
      modeName,
      leaderId,
      leaderName,
      stage,
      stageName,
      flow,
      stageHudOwnsDefend,
      defending,
      defendLeft,
      defendMsg,
      bossActive,
      bossMsg,
    };
  }

  // Reuse the cached per-cycle snapshot for every sub-tick of this stride.
  const snap = cachedHudCycle;
  const aliveHumans = snap.aliveHumans;
  const aliveZombies = snap.aliveZombies;
  const modeName = snap.modeName;
  const leaderId = snap.leaderId;
  const leaderName = snap.leaderName;
  const stage = snap.stage;
  const stageName = snap.stageName;
  const flow = snap.flow;
  const defending = snap.defending;
  const defendLeft = snap.defendLeft;
  const defendMsg = snap.defendMsg;
  const bossActive = snap.bossActive;
  const bossMsg = snap.bossMsg;

  // Render per connected human player, staggered across 10Hz sub-ticks:
  // each player still refreshes once every `stride` ticks (holdTime covers the
  // full stride window, so there is zero flicker) but only ~humans/stride
  // players are formatted per tick.
  for (let i = 0; i < humans.length; i++) {
    if (((i + subTick) % stride) !== 0) continue;
    const p = humans[i];
    const id = p.id;
    // Simulated human bots default to HUD ON when the stress driver is active
    const hudOn = playerHudOn[id] || (sim && Boolean(p.bot));
    if (!hudOn) continue;

    // Shared Defend Timer bar
    if (defending) {
      const dr = 255;
      const dg = defendLeft <= 5.0 ? 80 : 220;
      const db = defendLeft <= 5.0 ? 50 : 60;
      p.hud(
        { r: dr, g: dg, b: db, x: -1.0, y: 0.08, holdTime, fadeIn: 0, fadeOut: 0.05, channel: CH_DEFEND },
        defendMsg
      );
    }

    // Shared Boss HP bar
    if (bossActive) {
      p.hud(
        {
          r: 255,
          g: 60,
          b: 100,
          x: -1.0,
          y: defending ? 0.15 : 0.08,
          holdTime,
          fadeIn: 0,
          fadeOut: 0.05,
          channel: CH_BOSS,
        },
        bossMsg
      );
    }

    // Subject: self if alive, or spectated alive target
    let target = p;
    let spectating = false;
    if (!p.alive) {
      const spec = getSpectatedTarget(p);
      if (spec) {
        target = spec;
        spectating = true;
      } else {
        // Free spectator summary (shows viewer's own Level, XP & Ammo Points)
        const credits = econ.getCredits(id);
        const level = Math.max(1, econ.getLevel(id));
        const xp = econ.getXp(id);
        const nextXp = Math.max(1, econ.getNextLevelXp(id));
        const xpBar = buildSegmentedBar(HUD_XP_BAR_SEGMENTS, xp / nextXp);
        const leaderSuffix = leaderId > 0 ? `  |  Leader: ${leaderName}` : "";

        p.hud(
          { r: 190, g: 210, b: 230, x: 0.02, y: 0.80, holdTime, fadeIn: 0, fadeOut: 0.05, channel: CH_STATUS },
          `ReZE | ${modeName}\n${currencyName}: ${credits}  |  Level ${level}  |  XP: ${xp}/${nextXp} [${xpBar}]\nHumans: ${aliveHumans}  |  Zombies: ${aliveZombies}${leaderSuffix}`
        );
        continue;
      }
    }

    const tid = target.id;
    const roleTag = resolveRoleBadge(tid);
    const clsName = resolveClassName(tid);
    const hp = Math.max(0, Math.round(target.health));
    const armor = Math.max(0, Math.round(target.armor));
    const credits = econ.getCredits(tid);
    const level = Math.max(1, econ.getLevel(tid));
    const xp = econ.getXp(tid);
    const nextXp = Math.max(1, econ.getNextLevelXp(tid));
    const xpBar = buildSegmentedBar(HUD_XP_BAR_SEGMENTS, xp / nextXp);
    const isTargetLeader = leaderId > 0 && tid === leaderId;

    let [r, g, b] = colorHuman;
    if (core.isZombie(tid)) {
      [r, g, b] = colorZombie;
    } else if (isTargetLeader) {
      r = 255;
      g = 215;
      b = 60;
    }

    if (playerHudCompact[id]) {
      let line = "";
      if (spectating) {
        line = `[SPEC: ${target.name}${isTargetLeader ? " [LEADER]" : ""}] [${roleTag}] ${clsName} | HP:${hp} AP:${armor} | ${currencyName}:${credits} | Lv.${level} (${xp}/${nextXp}) | H:${aliveHumans} Z:${aliveZombies}`;
      } else {
        line = `${isTargetLeader ? "[LEADER] " : ""}[${roleTag}] ${clsName} | HP:${hp} AP:${armor} | ${currencyName}:${credits} | Lv.${level} (${xp}/${nextXp}) | H:${aliveHumans} Z:${aliveZombies} | ${modeName}`;
      }
      p.hud(
        { r, g, b, x: 0.02, y: 0.90, holdTime, fadeIn: 0, fadeOut: 0.05, channel: CH_STATUS },
        line
      );
    } else {
      let text = "";
      if (spectating) {
        text += `Spectating: ${target.name}${isTargetLeader ? " [LEADER]" : ""}\n`;
      } else if (isTargetLeader) {
        text += "[ TEAM LEADER ]\n";
      }

      text += `[${roleTag}] ${clsName}  |  HP: ${hp}  |  AP: ${armor}\n`;
      text += `${currencyName}: ${credits}  |  Level ${level}  |  XP: ${xp}/${nextXp} [${xpBar}]\n`;
      text += `Humans: ${aliveHumans} vs Zombies: ${aliveZombies}  |  ${modeName}`;

      // AMXX reze_hud.sma:777-783 — stage line only on maps with configured
      // stages (flow.total > 0); hide "Stage 1: Stage 1" on 0-stage maps.
      if (flow && flow.total > 0) {
        if (stageName) {
          text += `  |  Stage ${stage}: ${stageName}`;
        } else if (stage > 1) {
          text += `  |  Stage ${stage}`;
        }
      }

      if (leaderId > 0 && !isTargetLeader) {
        text += `\nLeader: ${leaderName}`;
      }

      p.hud(
        { r, g, b, x: 0.02, y: 0.78, holdTime, fadeIn: 0, fadeOut: 0.05, channel: CH_STATUS },
        text
      );
    }
  }
}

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
  core.on("econ_level_up", (ev) => {
    if (!hudEnabled || !showDhud || !ev) return;
    const id = ev.playerId;
    const p = reze.players.byId(id);
    if (!p || !p.connected || p.bot || p.hltv) return;
    p.dhud(
      { r: 255, g: 215, b: 40, x: -1.0, y: 0.28, holdTime: 3.2, fadeIn: 0.08, fadeOut: 0.4 },
      `LEVEL UP!\nYou reached Level ${ev.newLevel}!`
    );
  });

  core.on("state_changed", (ev) => {
    if (!ev) return;
    if (
      ev.oldState === core.State.WARMUP &&
      ev.newState !== core.State.WARMUP &&
      ev.newState !== core.State.WAITING && // warmup abort back to WAITING is not a completion
      !shownWarmupRestarting &&
      hudEnabled &&
      showDhud
    ) {
      shownWarmupRestarting = true;
      reze.hud.dhud(
        0,
        { r: 80, g: 255, b: 130, x: -1.0, y: 0.24, holdTime: 2.0, fadeIn: 0.05, fadeOut: 0.3 },
        "WARMUP COMPLETE\nRestarting round..."
      );
    }
    if (ev.newState === core.State.WARMUP) {
      lastWarmupDhudSec = -1;
      shownWarmupRestarting = false;
    }
  });

  reze.on("map_start", () => {
    cachedHudCycle = null;
  });

  reze.on("before_reload", () => {
    cachedHudCycle = null;
  });

  core.on("round_start", () => {
    defendTotal = 0.0;
    lastInfectBanner = 0.0;
    lastWarmupDhudSec = -1;
    shownWarmupRestarting = false;
    cachedHudCycle = null;
  });

  core.on("countdown_tick", (ev) => {
    if (!hudEnabled || !showDhud || !ev) return;
    const sec = Math.max(0, Math.round(Number(ev.secondsLeft) || 0));

    if (freezeUntilSeconds > 0 && sec > freezeUntilSeconds) {
      const moveIn = sec - freezeUntilSeconds;
      reze.hud.dhud(
        0,
        { r: 80, g: 210, b: 255, x: -1.0, y: 0.24, holdTime: 1.0, fadeIn: 0.05, fadeOut: 0.15 },
        `GET READY — MOVE IN ${moveIn}s\nINFECTION IN ${sec}s`
      );
      return;
    }

    if (freezeUntilSeconds > 0 && sec === freezeUntilSeconds) {
      reze.hud.dhud(
        0,
        { r: 80, g: 255, b: 120, x: -1.0, y: 0.24, holdTime: 1.05, fadeIn: 0.05, fadeOut: 0.15 },
        `GO! RUN!\nINFECTION IN ${sec}...`
      );
      return;
    }

    let r = 80;
    let g = 220;
    let b = 120;
    if (sec <= 3) {
      r = 255;
      g = 60;
      b = 60;
    } else if (sec <= 6) {
      r = 255;
      g = 200;
      b = 50;
    }

    reze.hud.dhud(
      0,
      { r, g, b, x: -1.0, y: 0.24, holdTime: 1.0, fadeIn: 0.05, fadeOut: 0.15 },
      `INFECTION IN ${sec}...`
    );
  });

  core.on("mode_start", (ev) => {
    if (!hudEnabled || !showDhud) return;
    const modeName = ev && ev.mode && ev.mode.name ? ev.mode.name : "Zombie Escape";
    reze.hud.dhud(
      0,
      { r: 255, g: 80, b: 40, x: -1.0, y: 0.22, holdTime: 3.5, fadeIn: 0.1, fadeOut: 0.5 },
      `[ ${modeName} ]\nZOMBIES HAVE BEEN RELEASED!`
    );
  });

  core.on("infect_post", (ev) => {
    if (!hudEnabled || !showDhud || !ev) return;
    const victimId = ev.victim;
    const attackerId = ev.attacker || 0;
    const victimName = getSafePlayerName(victimId);

    if (ev.reason === core.InfectReason.FIRST_ZOMBIE || ev.firstZm) {
      const now = reze.server.gameTime;
      if (now - lastInfectBanner >= HUD_THROTTLE_INFECT) {
        lastInfectBanner = now;
        reze.hud.dhud(
          0,
          { r: 220, g: 40, b: 40, x: -1.0, y: 0.30, holdTime: 2.5, fadeIn: 0.1, fadeOut: 0.4 },
          `${victimName} IS THE FIRST ZOMBIE!`
        );
      }
      return;
    }

    if (attackerId >= 1 && attackerId <= MAX_SLOTS && attackerId !== victimId) {
      const victim = reze.players.byId(victimId);
      const attacker = reze.players.byId(attackerId);
      if (attacker && attacker.connected) {
        if (victim && victim.connected && !victim.bot && !victim.hltv) {
          victim.dhud(
            { r: 230, g: 40, b: 40, x: -1.0, y: 0.32, holdTime: 2.0, fadeIn: 0.05, fadeOut: 0.3 },
            `INFECTED BY ${attacker.name}!`
          );
        }
        if (!attacker.bot && !attacker.hltv) {
          attacker.dhud(
            { r: 80, g: 255, b: 80, x: -1.0, y: 0.32, holdTime: 1.5, fadeIn: 0.05, fadeOut: 0.25 },
            `YOU INFECTED ${victimName}!`
          );
        }
      }
    }
  });

  core.on("defend_start", (ev) => {
    if (!ev) return;
    cachedHudCycle = null;
    const dur = Number(ev.duration) || 1;
    defendTotal = dur > 0 ? dur : 1.0;
    if (!hudEnabled || !showDhud) return;
    const label = ev.label || "DEFEND";
    reze.hud.dhud(
      0,
      { r: 255, g: 210, b: 40, x: -1.0, y: 0.16, holdTime: 2.5, fadeIn: 0.1, fadeOut: 0.4 },
      `>> ${label} (${Math.ceil(dur)}s) <<`
    );
  });

  core.on("defend_end", (ev) => {
    defendTotal = 0.0;
    cachedHudCycle = null;
    if (!hudEnabled || !showDhud) return;
    const label = ev && ev.label ? ev.label : "DEFEND";
    reze.hud.dhud(
      0,
      { r: 80, g: 255, b: 120, x: -1.0, y: 0.16, holdTime: 2.5, fadeIn: 0.1, fadeOut: 0.4 },
      `${label} COMPLETE — FALL BACK!`
    );
  });

  core.on("boss_spawn", (ev) => {
    cachedHudCycle = null;
    if (!hudEnabled || !showDhud || !ev) return;
    const name = ev.name || "Boss";
    const maxHp = Math.round(Number(ev.maxHp) || 0);
    reze.hud.dhud(
      0,
      { r: 255, g: 50, b: 90, x: -1.0, y: 0.20, holdTime: 3.5, fadeIn: 0.1, fadeOut: 0.5 },
      `BOSS APPEARED: ${name} (${maxHp} HP)`
    );
  });

  core.on("boss_killed", (ev) => {
    cachedHudCycle = null;
    if (!hudEnabled || !showDhud || !ev) return;
    const name = ev.name || "Boss";
    const killerId = ev.killerId || 0;
    const killer = killerId > 0 ? reze.players.byId(killerId) : null;
    const msg =
      killer && killer.connected
        ? `BOSS DEFEATED: ${name} (slain by ${killer.name})`
        : `BOSS DEFEATED: ${name}!`;
    reze.hud.dhud(
      0,
      { r: 90, g: 255, b: 130, x: -1.0, y: 0.20, holdTime: 3.5, fadeIn: 0.1, fadeOut: 0.5 },
      msg
    );
  });

  core.on("escape_triggered", (ev) => {
    if (!hudEnabled || !showDhud) return;
    const actId = ev ? ev.activatorId || 0 : 0;
    const act = actId > 0 ? reze.players.byId(actId) : null;
    const msg =
      act && act.connected ? `ESCAPE TRIGGERED BY ${act.name}!` : "HUMANS HAVE ESCAPED!";
    reze.hud.dhud(
      0,
      { r: 60, g: 200, b: 255, x: -1.0, y: 0.24, holdTime: 3.5, fadeIn: 0.1, fadeOut: 0.5 },
      msg
    );
  });

  core.on("round_end", (ev) => {
    defendTotal = 0.0;
    cachedHudCycle = null;
    if (!hudEnabled || !showDhud) return;

    const reason = ev ? ev.reason : core.WinReason.DRAW;
    switch (reason) {
      case core.WinReason.HUMANS_ESCAPED:
        reze.hud.dhud(
          0,
          { r: 60, g: 210, b: 255, x: -1.0, y: 0.26, holdTime: 4.5, fadeIn: 0.1, fadeOut: 0.6 },
          "HUMANS ESCAPED!"
        );
        break;
      case core.WinReason.HUMANS_SURVIVED:
        reze.hud.dhud(
          0,
          { r: 80, g: 230, b: 160, x: -1.0, y: 0.26, holdTime: 4.5, fadeIn: 0.1, fadeOut: 0.6 },
          "HUMANS SURVIVED THE HORDE!"
        );
        break;
      case core.WinReason.HUMANS_ELIMINATED_ZM:
        reze.hud.dhud(
          0,
          { r: 80, g: 220, b: 255, x: -1.0, y: 0.26, holdTime: 4.5, fadeIn: 0.1, fadeOut: 0.6 },
          "ALL ZOMBIES ELIMINATED!"
        );
        break;
      case core.WinReason.ZOMBIES_INFECTED_ALL:
        reze.hud.dhud(
          0,
          { r: 255, g: 50, b: 50, x: -1.0, y: 0.26, holdTime: 4.5, fadeIn: 0.1, fadeOut: 0.6 },
          "ZOMBIES TOOK OVER THE WORLD!"
        );
        break;
      default:
        reze.hud.dhud(
          0,
          { r: 200, g: 200, b: 200, x: -1.0, y: 0.26, holdTime: 3.5, fadeIn: 0.1, fadeOut: 0.5 },
          "ROUND DRAW"
        );
        break;
    }
  });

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

      renderSpeedometers(humans, sim);

      // Stagger the main HUD render across 10Hz sub-ticks: advance the
      // sub-tick counter EVERY tick and let renderAllHuds pick its slice.
      const stride = refreshHz >= 2 ? 5 : 10;
      const subTick = tick10HzCounter;
      tick10HzCounter = (tick10HzCounter + 1) % stride;

      renderAllHuds(humans, sim, subTick, stride);
    } finally {
      reze.perf.end(tok);
    }
  });
}

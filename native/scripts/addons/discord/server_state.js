/**
 * ReZE Native — Discord Bot Server State Snapshot (`addons/discord/server_state.js`)
 *
 * Periodically snapshots live server state (map, round, phase, players, happy
 * hour, available maps) into `addons/reze/data/discord_server_state.json` so
 * the external Discord companion bot can read it without game-thread access.
 */

import * as reze from "reze";
import * as cfg from "../../core/config.js";
import * as core from "../../core/engine.js";
import * as mapvote from "../mapvote.js";
import * as happyHour from "../retention/happy_hour.js";
import * as profiles from "../../modules/profiles.js";

export const SERVER_STATE_PATH = "addons/reze/data/discord_server_state.json";

const TICK_WRITE_INTERVAL_MS = 10000;
const DEBOUNCE_WRITE_MS = 2000;
const MAX_PLAYERS_IN_SNAPSHOT = 64;
const MAX_MAPS_IN_SNAPSHOT = 200;

const STATE_NAMES = ["WAITING", "WARMUP", "COUNTDOWN", "ACTIVE", "ROUND_END"];

let initialized = false;
let unsubs = [];
let lastWriteMs = 0;

function currentStateName() {
  try {
    if (typeof core.getState !== "function") return "UNKNOWN";
    const s = Number(core.getState());
    return STATE_NAMES[s] || "UNKNOWN";
  } catch (_err) {
    return "UNKNOWN";
  }
}

function currentHappyHour() {
  const inactive = { active: false, label: "", xpMult: 1, apMult: 1, freeVipFlags: "" };
  try {
    if (typeof happyHour.getHappyHourState !== "function") return inactive;
    const st = happyHour.getHappyHourState();
    if (!st || !st.active) return inactive;
    const windows = Array.isArray(st.activeWindows) ? st.activeWindows : [];
    const label =
      windows
        .map((w) => String(w?.name || w?.id || "").trim())
        .filter(Boolean)
        .join(" + ") || "Happy Hour";
    return {
      active: true,
      label,
      xpMult: Number(st.xpMult) || 1,
      apMult: Number(st.apMult) || 1,
      freeVipFlags: String(st.freeVipFlags || ""),
    };
  } catch (_err) {
    return inactive;
  }
}

function currentAvailableMaps() {
  try {
    if (typeof mapvote.getAvailableMaps !== "function") return [];
    const maps = mapvote.getAvailableMaps();
    if (!Array.isArray(maps)) return [];
    return maps.slice(0, MAX_MAPS_IN_SNAPSHOT).map((m) => String(m));
  } catch (_err) {
    return [];
  }
}

/** Build a sanitized snapshot of the live server state for the Discord bot. */
export function buildServerStateSnapshot() {
  const retention = cfg.getDomain("retention");
  const discord = retention && typeof retention === "object" && retention.discord ? retention.discord : {};
  const serverName =
    typeof discord.server_name === "string" && discord.server_name.trim()
      ? discord.server_name.trim()
      : "ReZE Zombie Escape";
  const mapName = String(reze.server?.mapName || "").trim();
  const nextMap =
    typeof mapvote.getNextMap === "function" ? String(mapvote.getNextMap() || "").trim() : "";
  const round =
    typeof core.getRoundNumber === "function" ? Number(core.getRoundNumber()) || 1 : 1;
  const maxPlayers = Number(reze.server?.maxPlayers) || 32;

  let humanCount = 0;
  let botCount = 0;
  const players = [];
  for (const p of reze.players?.all?.() || []) {
    if (!p || !p.connected || p.hltv) continue;
    const isBot = Boolean(p.bot);
    if (isBot) botCount += 1;
    else humanCount += 1;
    if (players.length >= MAX_PLAYERS_IN_SNAPSHOT) continue;
    const prof = typeof profiles.getLoadedProfile === "function" ? profiles.getLoadedProfile(p.id) : null;
    players.push({
      id: Number(p.id),
      userId: Number(p.userId) || 0,
      name: String(p.name || ""),
      authId: String(p.authId || ""),
      team: typeof core.isZombie === "function" && core.isZombie(p.id) ? "zombie" : "human",
      alive: Boolean(p.alive),
      bot: isBot,
      verified: Boolean(p.nextClient?.verified),
      level: Number(prof?.economy?.level) || 1,
    });
  }

  return {
    updatedAt: Math.floor(Date.now() / 1000),
    serverName,
    mapName,
    nextMap,
    round,
    state: currentStateName(),
    maxPlayers,
    humanCount,
    botCount,
    totalPlayers: humanCount + botCount,
    players,
    happyHour: currentHappyHour(),
    availableMaps: currentAvailableMaps(),
  };
}

/** Build and atomically persist the server state snapshot. */
export function writeServerStateSnapshot() {
  if (typeof reze.server?.writeFileAtomic !== "function") return false;
  const snap = buildServerStateSnapshot();
  lastWriteMs = Date.now();
  return Boolean(reze.server.writeFileAtomic(SERVER_STATE_PATH, JSON.stringify(snap), false));
}

function writeIfDue(minGapMs) {
  if (Date.now() - lastWriteMs >= minGapMs) return writeServerStateSnapshot();
  return false;
}

/**
 * Subscribe to lifecycle events and periodically refresh the snapshot file.
 * Repeated calls are safe no-ops.
 */
export function initDiscordServerState() {
  if (initialized) return;
  initialized = true;
  unsubs = [
    reze.on("tick_10hz", () => {
      writeIfDue(TICK_WRITE_INTERVAL_MS);
    }),
    reze.on("map_start", () => {
      writeServerStateSnapshot();
    }),
    core.on("round_end", () => {
      writeIfDue(DEBOUNCE_WRITE_MS);
    }),
    core.on("happy_hour_changed", () => {
      writeServerStateSnapshot();
    }),
    reze.on("player_connect", () => {
      writeIfDue(DEBOUNCE_WRITE_MS);
    }),
    reze.on("player_disconnect", () => {
      writeIfDue(DEBOUNCE_WRITE_MS);
    }),
  ];
  if (typeof reze.server?.writeFileAtomic === "function") {
    writeServerStateSnapshot();
  }
}

/** Unsubscribe all listeners and reset snapshot writer state. */
export function cleanupDiscordServerState() {
  while (unsubs.length > 0) {
    const fn = unsubs.pop();
    if (typeof fn === "function") fn();
  }
  lastWriteMs = 0;
  initialized = false;
}

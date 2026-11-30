/**
 * ReZE Native — Core Microkernel State Machine & Player Store (`core/engine.js`)
 *
 * Native implementation:
 * - State machine: WAITING -> WARMUP (live timer + 5..1s callouts) ->
 *   COUNTDOWN (15s, movement hold for the entire countdown, released at 0s) -> ACTIVE -> ROUND_END
 * - First-Zombie spawn modes: `teleport_spawn` (back to player's own round spawn)
 *   and `in_place_freeze` (FL_FROZEN lock blocking attacks/infection)
 * - Auto-join CT, M (`chooseteam`) opens Unified Main Menu cleanly, and full
 *   CS buyzone lockdown so humans/bots never auto-buy CS Kevlar
 * - Cancellable Pre/Post JS event bus + pluggable Round Mode registry
 */

import * as reze from "reze";
import * as cfg from "./config.js";

// ============================================================================
// Public Enums & Constants
// ============================================================================

export const State = Object.freeze({
  WAITING: 0,
  WARMUP: 1,
  COUNTDOWN: 2,
  ACTIVE: 3,
  ROUND_END: 4,
});

export const Team = Object.freeze({
  NONE: 0,
  HUMAN: 1,
  ZOMBIE: 2,
});

export const Role = Object.freeze({
  NONE: 0,
  HUMAN: 1,
  ZOMBIE: 2,
  FIRST_ZOMBIE: 3,
  BOSS: 4,
  HERO: 5,
});

export const InfectReason = Object.freeze({
  CLAW: 0,
  FIRST_ZOMBIE: 1,
  GRENADE: 2,
  LATE_JOIN: 3,
  AFK: 4,
  ADMIN: 5,
  API: 6,
});

export const HumanReason = Object.freeze({
  SPAWN: 0,
  ANTIDOTE: 1,
  ADMIN: 2,
  API: 3,
});

export const WinReason = Object.freeze({
  NONE: 0,
  HUMANS_ESCAPED: 1,
  HUMANS_SURVIVED: 2,
  HUMANS_ELIMINATED_ZM: 3,
  ZOMBIES_INFECTED_ALL: 4,
  DRAW: 5,
});

// Engine constants (GoldSrc const.h: FL_FROZEN = 1 << 12 = 4096, FL_DUCKING = 1 << 14 = 16384)
const FL_FROZEN = 1 << 12;
const FL_DUCKING = 1 << 14;
const ITEM_TYPE_BUYING = 0;
const MAX_MAP_SPAWNS = 64;
const MENU_CHOOSE_CT = 2; // ReGameDLL MenuChooseTeam: MenuChoose_T=1, MenuChoose_CT=2

// ReGameDLL VGUI menu IDs (`cdll_dll.h`)
const VGUI_MENU_TEAM = 2;
const VGUI_MENU_CLASS_T = 26;
const VGUI_MENU_CLASS_CT = 27;
const VGUI_MENU_BUY_MIN = 28;
const VGUI_MENU_BUY_MAX = 34;

// ReGameDLL ScenarioEventEndRound (`gamerules.h`)
const ROUND_CTS_WIN = 8;
const ROUND_TERRORISTS_WIN = 9;
const ROUND_END_DRAW = 10;
const ROUND_TARGET_SAVED = 12;
const ROUND_HOSTAGE_NOT_RESCUED = 13;
const ROUND_TERRORISTS_NOT_ESCAPED = 14;
const ROUND_VIP_NOT_ESCAPED = 15;
const ROUND_GAME_COMMENCE = 16;
const ROUND_GAME_RESTART = 17;

const CS_BUY_COMMANDS = new Set([
  "buy",
  "buyequip",
  "autobuy",
  "rebuy",
  "vest",
  "vesthelm",
  "cl_autobuy",
  "cl_rebuy",
]);

// ============================================================================
// Internal Event Bus
// ============================================================================

const busListeners = new Map();

export function on(event, fn) {
  if (typeof fn !== "function") return () => {};
  let list = busListeners.get(event);
  if (!list) {
    list = [];
    busListeners.set(event, list);
  }
  list.push(fn);
  return () => {
    const idx = list.indexOf(fn);
    if (idx !== -1) list.splice(idx, 1);
  };
}

export function emit(event, payload = {}) {
  const list = busListeners.get(event);
  if (!list || list.length === 0) return payload;

  const snapshot = list.slice();
  for (const fn of snapshot) {
    try {
      fn(payload);
    } catch (err) {
      reze.server.error(`[ReZE Core] Listener error on '${event}': ${err}`);
    }
  }
  return payload;
}

function makeCancellable(extra = {}) {
  const ev = {
    ...extra,
    cancelled: false,
    cancel() {
      this.cancelled = true;
    },
  };
  return ev;
}

// ============================================================================
// Engine State & Cached Config
// ============================================================================

let initialized = false;
let gameState = State.WAITING;
let roundNumber = 0;
let roundStartTime = 0;
let stateEndTime = 0;
let warmupDone = false;
let roundEnded = false;
let endingByCore = false;
let countdownHold = false;
let lastCountdownSec = -1;
let lastWarmupSec = -1;
let roundStartPreRan = false;

// Per-player store (1..32)
const playerTeam = new Int32Array(33);
const playerRole = new Int32Array(33);
const pendingRespawnTeam = new Int32Array(33);
const respawnAt = new Float64Array(33);
const infectTime = new Float64Array(33);
const lastFirstZmRound = new Int32Array(33);
const firstZmFreezeUntil = new Float64Array(33);
const frozenByCore = new Uint8Array(33);
const roundSpawnOrigin = new Array(33).fill(null);
const roundSpawnAngles = new Array(33).fill(null);
const pendingAutoJoin = new Uint8Array(33);

// O(1) pending-work counters, synced via the set* helpers below so the 10Hz
// tick can skip its full 32-slot sweep entirely when nothing is pending.
let pendingAutoJoinCount = 0;
let firstZmFreezeCount = 0;
let respawnCount = 0;

function setPendingAutoJoin(id, v) {
  if (id < 1 || id > 32) return;
  const on = Boolean(v);
  if (Boolean(pendingAutoJoin[id]) === on) return;
  pendingAutoJoin[id] = on ? 1 : 0;
  pendingAutoJoinCount += on ? 1 : -1;
  if (pendingAutoJoinCount < 0) pendingAutoJoinCount = 0;
}

function setFirstZmFreeze(id, t) {
  if (id < 1 || id > 32) return;
  const val = Number(t) > 0 ? Number(t) : 0;
  const was = firstZmFreezeUntil[id] > 0;
  firstZmFreezeUntil[id] = val;
  if (was !== (val > 0)) {
    firstZmFreezeCount += val > 0 ? 1 : -1;
    if (firstZmFreezeCount < 0) firstZmFreezeCount = 0;
  }
}

function setRespawnAt(id, t) {
  if (id < 1 || id > 32) return;
  const val = Number(t) > 0 ? Number(t) : 0;
  const was = respawnAt[id] > 0;
  respawnAt[id] = val;
  if (was !== (val > 0)) {
    respawnCount += val > 0 ? 1 : -1;
    if (respawnCount < 0) respawnCount = 0;
  }
}

function recomputePendingCounters() {
  pendingAutoJoinCount = 0;
  firstZmFreezeCount = 0;
  respawnCount = 0;
  for (let i = 1; i <= 32; i++) {
    if (pendingAutoJoin[i]) pendingAutoJoinCount++;
    if (firstZmFreezeUntil[i] > 0) firstZmFreezeCount++;
    if (respawnAt[i] > 0) respawnCount++;
  }
}

// Cached counts
let countsCache = {
  humans: 0,
  zombies: 0,
  aliveHumans: 0,
  aliveZombies: 0,
  active: 0,
  total: 0,
};

// Map spawn fallback points for teleport_spawn
let cachedMapSpawns = [];
let spawnCursor = 0;

// Round Modes Registry
const modes = [];
const modeByKey = new Map();
let currentModeId = -1;
let nextModeId = -1;

// Main Menu callback hook (set by shop.js)
let openMainMenuHandler = null;

// Cached config primitives
let settings = {
  minPlayers: 2,
  warmupSeconds: 10.0,
  countdownSeconds: 15.0,
  freezeUntilSeconds: 10,
  roundEndDelay: 5.0,
  firstZombieRatio: 0.2,
  firstZombieMin: 1,
  firstZombieMax: 5,
  defaultHumanHp: 100.0,
  defaultHumanArmor: 0,
  defaultZombieHp: 20000.0,
  defaultFirstZombieHp: 20000.0,
  countdownSounds: true,
  autoJoinTeam: true,
  blockTeamChange: true,
  disableCsBuyzone: true,
  zombieRespawnEnabled: true,
  zombieRespawnDelay: 3.0,
  infectDeadHumans: true,
  firstZombieSpawnMode: "teleport_spawn",
  firstZombieFreezeSeconds: 3.0,
  specialModesEnabled: false,
  soundInfect: "fvox/biohazard_detected.wav",
  soundHumanize: "items/kevlar.wav",
  soundCountdown: "buttons/blip1.wav",
  soundEscapeWin: "radio/ctwin.wav",
  soundZombieWin: "fvox/warning.wav",
};

function refreshCoreConfig() {
  settings.minPlayers = Math.max(1, Number(cfg.get("core.min_players", 2)));
  settings.warmupSeconds = Math.max(0, Number(cfg.get("core.warmup_seconds", 10.0)));
  // Canonical keys only: round.countdown_seconds / round.freeze_until_seconds
  // (the shadowed core.* copies were removed from core.json at the v1.0.0 schema freeze)
  settings.countdownSeconds = Math.max(1, Number(cfg.get("round.countdown_seconds", 15.0)));
  const rawFreezeUntil = Number(cfg.get("round.freeze_until_seconds", 10));
  settings.freezeUntilSeconds = Number.isFinite(rawFreezeUntil) ? Math.max(0, rawFreezeUntil) : 10;
  settings.roundEndDelay = Math.max(1, Number(cfg.get("core.round_end_delay", 5.0)));
  // Clamped exactly like AMXX LoadConfig (reze_core.sma:2190-2198); modes.classic.* keys
  // from the rounds addon act as an override layer (reze_addon_rounds.sma:98-100)
  settings.firstZombieRatio = Math.min(
    0.8,
    Math.max(0.05, Number(cfg.get("modes.classic.first_zombie_ratio", cfg.get("core.first_zombie_ratio", 0.2))))
  );
  settings.firstZombieMin = Math.max(1, Number(cfg.get("modes.classic.min_first", cfg.get("core.first_zombie_min", 1))));
  settings.firstZombieMax = Math.max(
    settings.firstZombieMin,
    Number(cfg.get("modes.classic.max_first", cfg.get("core.first_zombie_max", 5)))
  );
  settings.defaultHumanHp = Math.max(1.0, Number(cfg.get("core.default_human_hp", 100.0)));
  settings.defaultHumanArmor = Math.max(0, Number(cfg.get("core.default_human_armor", 0)));
  settings.defaultZombieHp = Math.max(100.0, Number(cfg.get("core.default_zombie_hp", 20000.0)));
  settings.defaultFirstZombieHp = Math.max(100.0, Number(cfg.get("core.default_first_zombie_hp", 20000.0)));
  settings.countdownSounds = Boolean(cfg.get("core.countdown_sounds", true));
  settings.autoJoinTeam = Boolean(cfg.get("core.auto_join_team", true));
  settings.blockTeamChange = Boolean(cfg.get("core.block_team_change", true));
  settings.disableCsBuyzone = Boolean(cfg.get("core.disable_cs_buyzone", true));
  settings.zombieRespawnEnabled = Boolean(cfg.get("core.zombie_respawn.enabled", true));
  settings.zombieRespawnDelay = Math.max(0.5, Number(cfg.get("core.zombie_respawn.delay", 3.0)));
  settings.infectDeadHumans = Boolean(cfg.get("core.zombie_respawn.infect_dead_humans", true));
  settings.firstZombieSpawnMode = String(cfg.get("infection.first_zombie_spawn_mode", "teleport_spawn")).toLowerCase();
  settings.firstZombieFreezeSeconds = Math.max(0, Number(cfg.get("infection.first_zombie_freeze_seconds", 3.0)));
  settings.specialModesEnabled = Boolean(cfg.get("modes.special_enabled", false));

  settings.soundInfect = String(cfg.get("core.sounds.infect", "fvox/biohazard_detected.wav"));
  settings.soundHumanize = String(cfg.get("core.sounds.humanize", "items/kevlar.wav"));
  settings.soundCountdown = String(cfg.get("core.sounds.countdown_blip", "buttons/blip1.wav"));
  settings.soundEscapeWin = String(cfg.get("core.sounds.escape_win", "radio/ctwin.wav"));
  settings.soundZombieWin = String(cfg.get("core.sounds.zombie_win", "fvox/warning.wav"));
}

function applyTeamPolicyCvars() {
  // Parity with AMXX ApplyTeamJoinCvars (reze_core.sma:2222-2245): the else-branch
  // restores vanilla auto-join behavior when core.auto_join_team is disabled.
  if (settings.autoJoinTeam) {
    reze.server.setCvarFloat("mp_auto_join_team", 1);
    reze.server.setCvarString("humans_join_team", "CT");
    reze.server.setCvarFloat("mp_limitteams", 0);
    reze.server.setCvarFloat("mp_autoteambalance", 0);
  } else {
    reze.server.setCvarFloat("mp_auto_join_team", 0);
    reze.server.setCvarString("humans_join_team", "any");
  }
  if (settings.disableCsBuyzone) {
    reze.server.setCvarFloat("mp_buytime", 0);
  }
}

function precacheCoreSounds() {
  const sounds = [
    settings.soundInfect,
    settings.soundHumanize,
    settings.soundCountdown,
    settings.soundEscapeWin,
    settings.soundZombieWin,
  ];
  for (const snd of sounds) {
    if (typeof snd === "string" && snd.trim().length > 0) {
      reze.server.precacheSound(snd.trim());
    }
  }
}

function parseAnglesProp(ent) {
  // BSP entity props hold the raw "angles"/"angle" key (e.g. "0 90 0"); AMXX reads real entity angles
  const raw = (ent.props && (ent.props.angles || ent.props.angle)) || "";
  const parts = String(raw).trim().split(/\s+/).map(Number);
  if (parts.length >= 3 && parts.every((n) => Number.isFinite(n))) {
    return { x: parts[0], y: parts[1], z: parts[2] };
  }
  const single = Number(raw);
  if (Number.isFinite(single) && String(raw).trim() !== "") {
    return { x: 0, y: single, z: 0 };
  }
  return { x: 0, y: 0, z: 0 };
}

function cacheMapSpawns() {
  cachedMapSpawns = [];
  spawnCursor = 0;

  // Prefer parsed BSP spawn points (instant, zero entity scan), fall back to live entities
  const bspData = reze.bsp.getMapData();
  if (bspData && bspData.valid && Array.isArray(bspData.entities)) {
    for (const ent of bspData.entities) {
      if (cachedMapSpawns.length >= MAX_MAP_SPAWNS) break; // AMXX MAX_MAP_SPAWNS = 64 cap
      if (ent.classname === "info_player_start" || ent.classname === "info_player_deathmatch") {
        cachedMapSpawns.push({ origin: { ...ent.origin }, angles: parseAnglesProp(ent) });
      }
    }
  }
  if (cachedMapSpawns.length === 0) {
    for (const cls of ["info_player_start", "info_player_deathmatch"]) {
      if (cachedMapSpawns.length >= MAX_MAP_SPAWNS) break;
      for (const ent of reze.entities.findByClass(cls)) {
        if (cachedMapSpawns.length >= MAX_MAP_SPAWNS) break;
        cachedMapSpawns.push({ origin: { ...ent.origin }, angles: { x: 0, y: 0, z: 0 } });
      }
    }
  }
}

// ============================================================================
// Live Snapshot Persistence (survives mid-round `reze_js_reload`)
// ============================================================================

// `reze.state` is the hot-reload-safe JSON store; the native binding exposes
// `del` (spec alias `delete` is used when present).
function deleteLiveSnapshotKey() {
  if (typeof reze.state.delete === "function") reze.state.delete("core.liveSnapshot");
  else reze.state.del("core.liveSnapshot");
}

function saveLiveSnapshot() {
  reze.state.set("core.liveSnapshot", {
    mapName: reze.server.mapName || "",
    gameState,
    roundNumber,
    roundStartTime,
    stateEndTime,
    warmupDone,
    roundEnded,
    countdownHold,
    currentModeId,
    nextModeId,
    playerTeam: Array.from(playerTeam),
    playerRole: Array.from(playerRole),
    pendingRespawnTeam: Array.from(pendingRespawnTeam),
    respawnAt: Array.from(respawnAt),
    infectTime: Array.from(infectTime),
    lastFirstZmRound: Array.from(lastFirstZmRound),
    firstZmFreezeUntil: Array.from(firstZmFreezeUntil),
    frozenByCore: Array.from(frozenByCore),
    roundSpawnOrigin: roundSpawnOrigin.map((v) => (v ? { ...v } : null)),
    roundSpawnAngles: roundSpawnAngles.map((v) => (v ? { ...v } : null)),
  });
}

function restoreLiveSnapshot() {
  const snap = reze.state.get("core.liveSnapshot");
  // One-shot: always consume the snapshot key, even if it is stale/mismatched
  deleteLiveSnapshotKey();

  if (!snap || typeof snap !== "object" || snap.mapName !== (reze.server.mapName || "")) {
    return;
  }

  if (Number.isInteger(snap.gameState)) gameState = snap.gameState;
  if (Number.isInteger(snap.roundNumber)) roundNumber = snap.roundNumber;
  if (Number.isFinite(snap.roundStartTime)) roundStartTime = snap.roundStartTime;
  if (Number.isFinite(snap.stateEndTime)) stateEndTime = snap.stateEndTime;
  if (typeof snap.warmupDone === "boolean") warmupDone = snap.warmupDone;
  if (typeof snap.roundEnded === "boolean") roundEnded = snap.roundEnded;
  if (typeof snap.countdownHold === "boolean") countdownHold = snap.countdownHold;
  if (Number.isInteger(snap.currentModeId)) currentModeId = snap.currentModeId;
  if (Number.isInteger(snap.nextModeId)) nextModeId = snap.nextModeId;

  const restoreArr = (src, dst) => {
    if (!Array.isArray(src)) return;
    for (let i = 0; i <= 32; i++) {
      const v = src[i];
      dst[i] = typeof v === "number" && Number.isFinite(v) ? v : 0;
    }
  };
  restoreArr(snap.playerTeam, playerTeam);
  restoreArr(snap.playerRole, playerRole);
  restoreArr(snap.pendingRespawnTeam, pendingRespawnTeam);
  restoreArr(snap.respawnAt, respawnAt);
  restoreArr(snap.infectTime, infectTime);
  restoreArr(snap.lastFirstZmRound, lastFirstZmRound);
  restoreArr(snap.firstZmFreezeUntil, firstZmFreezeUntil);
  restoreArr(snap.frozenByCore, frozenByCore);
  recomputePendingCounters();

  if (Array.isArray(snap.roundSpawnOrigin)) {
    for (let i = 0; i <= 32; i++) {
      const v = snap.roundSpawnOrigin[i];
      roundSpawnOrigin[i] = v && typeof v === "object" ? { ...v } : null;
    }
  }
  if (Array.isArray(snap.roundSpawnAngles)) {
    for (let i = 0; i <= 32; i++) {
      const v = snap.roundSpawnAngles[i];
      roundSpawnAngles[i] = v && typeof v === "object" ? { ...v } : null;
    }
  }

  recalcCounts();
}

function resetPlayerSlot(id) {
  playerTeam[id] = Team.NONE;
  playerRole[id] = Role.NONE;
  pendingRespawnTeam[id] = Team.NONE;
  setRespawnAt(id, 0);
  infectTime[id] = 0;
  lastFirstZmRound[id] = 0;
  setFirstZmFreeze(id, 0);
  frozenByCore[id] = 0;
  roundSpawnOrigin[id] = null;
  roundSpawnAngles[id] = null;
  setPendingAutoJoin(id, 0);
}

function setGameState(nextState) {
  if (gameState === nextState) return;
  const oldState = gameState;
  gameState = nextState;

  if (oldState === State.COUNTDOWN && countdownHold) {
    countdownHold = false;
    releaseCountdownHoldAll();
  }

  emit("state_changed", { oldState, newState: nextState });
}

function recalcCounts() {
  let humans = 0;
  let zombies = 0;
  let aliveHumans = 0;
  let aliveZombies = 0;
  let active = 0;
  let total = 0;

  for (const p of reze.players.all()) {
    if (p.hltv) continue;
    total += 1;
    const csTeam = p.team;
    if (csTeam === reze.CsTeam.CT || csTeam === reze.CsTeam.Terrorist) {
      active += 1;
    }
    const t = playerTeam[p.id];
    if (t === Team.HUMAN) {
      humans += 1;
      if (p.alive) aliveHumans += 1;
    } else if (t === Team.ZOMBIE) {
      zombies += 1;
      if (p.alive) aliveZombies += 1;
    }
  }

  countsCache = { humans, zombies, aliveHumans, aliveZombies, active, total };
  return countsCache;
}

function freezePlayer(p) {
  if (!p || !p.alive) return;
  p.flags = p.flags | FL_FROZEN;
  p.velocity = { x: 0, y: 0, z: 0 }; // AMXX FreezePlayer zeroes velocity (reze_core.sma:1583-1584)
  frozenByCore[p.id] = 1;
}

function unfreezePlayer(p) {
  if (!p) return;
  frozenByCore[p.id] = 0;
  if (p.connected && p.alive) {
    p.flags = p.flags & ~FL_FROZEN;
  }
}

function clearAllFirstZmFreezes() {
  for (let id = 1; id <= 32; id++) {
    if (firstZmFreezeUntil[id] > 0 || frozenByCore[id]) {
      setFirstZmFreeze(id, 0);
      const p = reze.players.byId(id);
      if (p) unfreezePlayer(p);
      frozenByCore[id] = 0;
    }
  }
}

function applyCountdownHoldPlayer(p, zeroHorizVel) {
  if (!p || !p.alive) return;
  p.maxSpeed = 1.0;
  p.nextAttack = 1.5; // AMXX attack lock (reze_core.sma:1551): set_member(id, m_flNextAttack, 1.5)
  if (zeroHorizVel) {
    const v = p.velocity;
    p.velocity = { x: 0, y: 0, z: v.z };
  }
}

function applyCountdownHoldAll() {
  for (const p of reze.players.alive()) {
    applyCountdownHoldPlayer(p, true);
  }
}

function releaseCountdownHoldAll() {
  for (const p of reze.players.alive()) {
    p.nextAttack = 0.0; // AMXX ReleaseCountdownHoldAll (reze_core.sma:1569-1570)
    p.resetMaxSpeed();
  }
}

function applyHumanDefaults(p) {
  p.maxHealth = settings.defaultHumanHp;
  p.health = settings.defaultHumanHp;
  if (settings.disableCsBuyzone) {
    p.account = 0;
  }
  const armorAmt = settings.defaultHumanArmor;
  p.setArmor(armorAmt, armorAmt > 0 ? reze.ArmorType.Kevlar : reze.ArmorType.None);
  p.setNightVision(false, false);
  // AMXX ApplyHumanDefaults re-gives the knife if missing (reze_core.sma:1360-1364)
  if (!p.hasItem("weapon_knife")) {
    p.giveItem("weapon_knife", reze.GiveType.Append);
  }
}

function applyZombieEquipment(p, isFirst) {
  const hp = isFirst ? settings.defaultFirstZombieHp : settings.defaultZombieHp;
  p.removeAllItems(false);
  p.giveItem("weapon_knife", reze.GiveType.Replace);
  p.maxHealth = hp;
  p.health = hp;
  p.setArmor(0, reze.ArmorType.None);
  p.setNightVision(true, true);
}

function applyFirstZombieSpawnMode(p, silent) {
  if (settings.firstZombieSpawnMode === "in_place_freeze" && settings.firstZombieFreezeSeconds > 0) {
    setFirstZmFreeze(p.id, reze.server.gameTime + settings.firstZombieFreezeSeconds);
    freezePlayer(p);
    if (!silent) {
      p.chat(`^4[ReZE]^1 You are a ^3First Zombie^1! Frozen in place for ^4${settings.firstZombieFreezeSeconds.toFixed(0)}s^1...`);
    }
    return;
  }

  // Default: teleport_spawn — return First Zombie back to THEIR OWN personal round spawn point
  let targetOrigin = roundSpawnOrigin[p.id];
  let targetAngles = roundSpawnAngles[p.id];

  if (!targetOrigin && cachedMapSpawns.length > 0) {
    const sp = cachedMapSpawns[spawnCursor % cachedMapSpawns.length];
    spawnCursor += 1;
    targetOrigin = sp.origin;
    targetAngles = sp.angles;
  }

  if (targetOrigin) {
    // AMXX teleport_spawn (reze_core.sma:1391-1430): clear ducking, fixangle, zero velocity, restore real angles
    p.flags = p.flags & ~FL_DUCKING;
    p.setFixangle(1);
    p.velocity = { x: 0, y: 0, z: 0 };
    p.origin = targetOrigin;
    if (targetAngles) {
      p.viewAngles = targetAngles;
    }
    if (!silent) {
      p.chat("^4[ReZE]^1 You are a ^3First Zombie^1 — teleported back to spawn!");
    }
  }
}

function isCurrentModeRespawnAllowed() {
  if (!settings.zombieRespawnEnabled) return false;
  if (currentModeId >= 0 && currentModeId < modes.length) {
    return modes[currentModeId].allowRespawn !== false;
  }
  return true;
}

function playWinAudio(reason) {
  if (reason === WinReason.HUMANS_ESCAPED || reason === WinReason.HUMANS_SURVIVED || reason === WinReason.HUMANS_ELIMINATED_ZM) {
    if (settings.soundEscapeWin) reze.sound.sendAudio(0, settings.soundEscapeWin, 100);
  } else if (reason === WinReason.ZOMBIES_INFECTED_ALL) {
    if (settings.soundZombieWin) reze.sound.sendAudio(0, settings.soundZombieWin, 100);
  }
}

function isRoundExpireEvent(ev) {
  return (
    ev === ROUND_TARGET_SAVED ||
    ev === ROUND_HOSTAGE_NOT_RESCUED ||
    ev === ROUND_TERRORISTS_NOT_ESCAPED ||
    ev === ROUND_VIP_NOT_ESCAPED
  );
}

function scheduleDeferredRoundStart() {
  endingByCore = true;
  setGameState(State.ROUND_END);
  reze.server.endRound(reze.WinStatus.Draw, ROUND_GAME_COMMENCE, 0.1, "", "");
  endingByCore = false;
}

function selectRoundMode() {
  if (modes.length === 0) return -1;

  // Forced next mode always wins (if not vetoed)
  if (nextModeId >= 0 && nextModeId < modes.length) {
    const forced = nextModeId;
    nextModeId = -1;
    const pre = emit("mode_select_pre", makeCancellable({ modeId: forced, mode: modes[forced] }));
    if (!pre.cancelled) return forced;
  }

  // If special modes are disabled, prefer "classic"
  if (!settings.specialModesEnabled && modeByKey.has("classic")) {
    const classicId = modeByKey.get("classic");
    const pre = emit("mode_select_pre", makeCancellable({ modeId: classicId, mode: modes[classicId] }));
    if (!pre.cancelled) return classicId;
  }

  const active = countsCache.active;
  const pool = [];
  let weightSum = 0;

  for (let i = 0; i < modes.length; i++) {
    const m = modes[i];
    if (m.weight <= 0) continue;
    if (active < m.minPlayers) continue;
    if (!settings.specialModesEnabled && m.key !== "classic") continue;
    pool.push({ id: i, weight: m.weight });
    weightSum += m.weight;
  }

  while (pool.length > 0 && weightSum > 0) {
    let roll = Math.random() * weightSum;
    let pickIdx = 0;
    for (let i = 0; i < pool.length; i++) {
      roll -= pool[i].weight;
      if (roll <= 0) {
        pickIdx = i;
        break;
      }
    }
    const chosen = pool[pickIdx].id;
    const pre = emit("mode_select_pre", makeCancellable({ modeId: chosen, mode: modes[chosen] }));
    if (!pre.cancelled) return chosen;

    weightSum -= pool[pickIdx].weight;
    pool.splice(pickIdx, 1);
  }

  return -1;
}

function selectClassicFirstZombies() {
  const fresh = [];
  const fallback = [];

  for (const p of reze.players.alive()) {
    if (playerTeam[p.id] !== Team.HUMAN) continue;
    if (lastFirstZmRound[p.id] > 0 && lastFirstZmRound[p.id] === roundNumber - 1) {
      fallback.push(p.id);
    } else {
      fresh.push(p.id);
    }
  }

  const totalAlive = fresh.length + fallback.length;
  if (totalAlive <= 1) return;

  let target = Math.round(totalAlive * settings.firstZombieRatio);
  target = Math.max(settings.firstZombieMin, Math.min(target, Math.min(settings.firstZombieMax, totalAlive - 1)));

  let infected = 0;
  const pickFrom = (arr) => {
    while (infected < target && arr.length > 0) {
      const idx = Math.floor(Math.random() * arr.length);
      const id = arr.splice(idx, 1)[0];
      if (infect(id, 0, InfectReason.FIRST_ZOMBIE, true, false)) {
        infected += 1;
      }
    }
  };

  pickFrom(fresh);
  pickFrom(fallback);
}

function beginActiveRound() {
  stateEndTime = 0;
  lastCountdownSec = 0;
  setGameState(State.ACTIVE);

  const chosen = selectRoundMode();
  currentModeId = chosen;

  if (chosen !== -1) {
    emit("mode_start", { modeId: chosen, mode: modes[chosen] });
  }

  recalcCounts();
  if (countsCache.aliveZombies === 0 && countsCache.aliveHumans >= settings.minPlayers && !roundEnded) {
    selectClassicFirstZombies();
  }
}

function updateStateMachine1Hz(now) {
  recalcCounts();

  switch (gameState) {
    case State.WAITING: {
      if (countsCache.active >= settings.minPlayers) {
        if (!warmupDone && settings.warmupSeconds > 0) {
          stateEndTime = now + settings.warmupSeconds;
          lastWarmupSec = -1;
          setGameState(State.WARMUP);
          reze.hud.chat(0, `^4[ReZE]^1 Warmup active — restarting round in ^3${Math.ceil(settings.warmupSeconds)}^1s.`);
        } else {
          warmupDone = true;
          scheduleDeferredRoundStart();
        }
      }
      break;
    }

    case State.WARMUP: {
      if (countsCache.active < settings.minPlayers) {
        stateEndTime = 0;
        setGameState(State.WAITING);
      } else if (now >= stateEndTime) {
        warmupDone = true;
        stateEndTime = 0;
        reze.hud.chat(0, "^4[ReZE]^1 Warmup complete — starting live Escape round!");
        scheduleDeferredRoundStart();
      } else {
        const left = Math.ceil(stateEndTime - now);
        if (left > 0 && left !== lastWarmupSec) {
          lastWarmupSec = left;
          if (left <= 5) {
            reze.hud.chat(0, `^4[ReZE]^1 Round starting in ^3${left}^1...`);
          }
        }
      }
      break;
    }

    case State.COUNTDOWN: {
      if (countsCache.active < settings.minPlayers) {
        stateEndTime = 0;
        setGameState(State.WAITING);
        return;
      }

      const secsLeft = Math.ceil(stateEndTime - now);
      if (countdownHold) {
        // freezeUntilSeconds defaults to 10: hold movement from 15s down to 10s,
        // and release (resetMaxSpeed) when secsLeft <= freezeUntilSeconds (10s left).
        if (secsLeft <= settings.freezeUntilSeconds) {
          countdownHold = false;
          releaseCountdownHoldAll();
          reze.hud.chat(0, `^4[ReZE]^1 ^4GO!^1 Run! Infection starts in ^3${Math.max(0, secsLeft)}^1s!`);
        } else {
          applyCountdownHoldAll();
        }
      }

      if (secsLeft > 0) {
        if (secsLeft !== lastCountdownSec) {
          lastCountdownSec = secsLeft;
          if (settings.countdownSounds && secsLeft <= 10 && settings.soundCountdown) {
            reze.sound.sendAudio(0, settings.soundCountdown, 100);
          }
          emit("countdown_tick", { secondsLeft: secsLeft });
        }
      } else {
        beginActiveRound();
      }
      break;
    }

    default:
      break;
  }
}

// ============================================================================
// Public Core API
// ============================================================================

export function getState() {
  return gameState;
}

export function getStateTimeLeft() {
  if (stateEndTime <= 0) return 0;
  return Math.max(0, stateEndTime - reze.server.gameTime);
}

export function getRoundNumber() {
  return roundNumber;
}

export function getRoundElapsed() {
  if (roundStartTime <= 0) return 0;
  return Math.max(0, reze.server.gameTime - roundStartTime);
}

export function getTeam(id) {
  if (id < 1 || id > 32) return Team.NONE;
  return playerTeam[id];
}

export function getRole(id) {
  if (id < 1 || id > 32) return Role.NONE;
  return playerRole[id];
}

export function setRole(id, role) {
  if (id < 1 || id > 32) return false;
  playerRole[id] = role;
  // AMXX Native_SetPlayerRole (reze_core.sma:1990-2022): sync logical team from role + recalc counts
  if (role === Role.HUMAN || role === Role.HERO) {
    playerTeam[id] = Team.HUMAN;
  } else if (role === Role.ZOMBIE || role === Role.FIRST_ZOMBIE || role === Role.BOSS) {
    playerTeam[id] = Team.ZOMBIE;
  }
  recalcCounts();
  return true;
}

export function isZombie(id) {
  return id >= 1 && id <= 32 && playerTeam[id] === Team.ZOMBIE;
}

export function isHuman(id) {
  return id >= 1 && id <= 32 && playerTeam[id] === Team.HUMAN;
}

export function isFirstZombie(id) {
  return id >= 1 && id <= 32 && playerRole[id] === Role.FIRST_ZOMBIE;
}

export function isBoss(id) {
  return id >= 1 && id <= 32 && playerRole[id] === Role.BOSS;
}

export function isHero(id) {
  return id >= 1 && id <= 32 && playerRole[id] === Role.HERO;
}

export function isCountdownHold() {
  return gameState === State.COUNTDOWN && countdownHold;
}

export function isFirstZombieFrozen(id) {
  return id >= 1 && id <= 32 && firstZmFreezeUntil[id] > reze.server.gameTime;
}

export function isPendingRespawn(id) {
  return id >= 1 && id <= 32 && respawnAt[id] > 0;
}

export function getCounts() {
  return { ...countsCache };
}

export function setOpenMainMenuHandler(fn) {
  openMainMenuHandler = typeof fn === "function" ? fn : null;
}

export function infect(id, attacker = 0, reason = InfectReason.API, firstZm = false, silent = false) {
  const p = reze.players.byId(id);
  if (!p || !p.alive) return false;
  if (playerTeam[id] === Team.ZOMBIE) return false;

  // Block infection from a First Zombie locked in in_place_freeze
  if (attacker >= 1 && attacker <= 32 && isFirstZombieFrozen(attacker)) {
    return false;
  }

  const effectiveReason = firstZm ? InfectReason.FIRST_ZOMBIE : reason;
  const pre = emit("infect_pre", makeCancellable({
    victim: id,
    attacker,
    reason: effectiveReason,
    firstZm: Boolean(firstZm || effectiveReason === InfectReason.FIRST_ZOMBIE),
    silent,
  }));
  if (pre.cancelled) return false;

  const isFirst = Boolean(firstZm || effectiveReason === InfectReason.FIRST_ZOMBIE);
  playerTeam[id] = Team.ZOMBIE;
  playerRole[id] = isFirst ? Role.FIRST_ZOMBIE : Role.ZOMBIE;
  infectTime[id] = reze.server.gameTime;

  if (isFirst) {
    lastFirstZmRound[id] = roundNumber;
  }

  if (p.team !== reze.CsTeam.Terrorist) {
    p.setTeam(reze.CsTeam.Terrorist, true, false);
  }

  applyZombieEquipment(p, isFirst);

  if (isFirst) {
    applyFirstZombieSpawnMode(p, silent);
  }

  if (attacker >= 1 && attacker <= 32 && attacker !== id) {
    const att = reze.players.byId(attacker);
    if (att && att.connected) {
      att.frags = att.frags + 1;
      if (!silent) {
        reze.hud.deathMessage(attacker, id, false, "infection");
      }
    }
  }

  if (!silent && settings.soundInfect) {
    reze.sound.emit(id, 0, 2, settings.soundInfect, 1.0, 0.8, 0, 100);
  }

  recalcCounts();
  emit("infect_post", { victim: id, attacker, reason: effectiveReason, firstZm: isFirst, silent });

  if (gameState === State.ACTIVE && !roundEnded && countsCache.aliveHumans === 0) {
    endRound(WinReason.ZOMBIES_INFECTED_ALL);
  }

  return true;
}

export function humanize(id, reason = HumanReason.API, silent = false) {
  const p = reze.players.byId(id);
  if (!p || !p.alive) return false;
  if (playerTeam[id] === Team.HUMAN) return false;

  const pre = emit("humanize_pre", makeCancellable({ id, reason, silent }));
  if (pre.cancelled) return false;

  if (firstZmFreezeUntil[id] > 0 || frozenByCore[id]) {
    setFirstZmFreeze(id, 0);
    unfreezePlayer(p);
  }

  playerTeam[id] = Team.HUMAN;
  playerRole[id] = Role.HUMAN;
  infectTime[id] = 0; // AMXX HumanizePlayerInternal (reze_core.sma:1204)

  if (p.team !== reze.CsTeam.CT) {
    p.setTeam(reze.CsTeam.CT, true, false);
  }

  applyHumanDefaults(p);

  if (!silent && settings.soundHumanize) {
    reze.sound.emit(id, 0, 2, settings.soundHumanize, 1.0, 0.8, 0, 100);
  }

  recalcCounts();
  emit("humanize_post", { id, reason, silent });

  // AMXX (reze_core.sma:1230-1234): all zombies eliminated with respawn disabled -> humans win
  if (gameState === State.ACTIVE && !roundEnded && countsCache.aliveZombies === 0 && !isCurrentModeRespawnAllowed()) {
    endRound(WinReason.HUMANS_ELIMINATED_ZM);
  }
  return true;
}

export function respawn(id, asZombie = true) {
  const p = reze.players.byId(id);
  if (!p || !p.connected) return false;
  const target = asZombie ? Team.ZOMBIE : Team.HUMAN;
  pendingRespawnTeam[id] = target;
  // AMXX RespawnPlayerInternal (reze_core.sma:1238-1268): set team+role immediately, before rg_round_respawn
  playerTeam[id] = target;
  if (target === Team.ZOMBIE) {
    if (playerRole[id] !== Role.FIRST_ZOMBIE && playerRole[id] !== Role.BOSS) {
      playerRole[id] = Role.ZOMBIE;
    }
  } else if (playerRole[id] !== Role.HERO) {
    playerRole[id] = Role.HUMAN;
  }
  recalcCounts();
  const targetCs = target === Team.ZOMBIE ? reze.CsTeam.Terrorist : reze.CsTeam.CT;
  if (p.team !== targetCs) {
    p.setTeam(targetCs, true, false);
  }
  return p.respawn();
}

export function setSpectator(id, silentKill = true) {
  if (id < 1 || id > 32) return false;
  const p = reze.players.byId(id);
  if (!p || !p.connected) return false;

  // Clear logical team/role & pending respawn BEFORE p.kill() so player_killed
  // does not queue a zombie respawn or treat this player as still active.
  playerTeam[id] = Team.NONE;
  playerRole[id] = Role.NONE;
  pendingRespawnTeam[id] = Team.NONE;
  setRespawnAt(id, 0);
  setFirstZmFreeze(id, 0);
  if (frozenByCore[id]) {
    unfreezePlayer(p);
  }

  if (p.alive) {
    p.kill(silentKill);
  }
  p.setTeam(reze.CsTeam.Spectator, true, false);
  recalcCounts();

  if (gameState === State.ACTIVE && !roundEnded) {
    if (countsCache.aliveHumans === 0 && countsCache.active > 0) {
      endRound(WinReason.ZOMBIES_INFECTED_ALL);
    } else if (
      countsCache.aliveZombies === 0 &&
      !isCurrentModeRespawnAllowed() &&
      countsCache.aliveHumans > 0
    ) {
      endRound(WinReason.HUMANS_ELIMINATED_ZM);
    }
  }
  return true;
}

export function registerMode(spec) {
  if (!spec || !spec.key) return -1;
  const key = String(spec.key).toLowerCase();
  const entry = {
    id: modeByKey.has(key) ? modeByKey.get(key) : modes.length,
    key,
    name: String(spec.name || key),
    minPlayers: Math.max(1, Number(spec.minPlayers ?? 2)),
    weight: Math.max(0, Number(spec.weight ?? 100)),
    allowRespawn: spec.allowRespawn !== false,
    allowShop: spec.allowShop !== false,
    onStart: typeof spec.onStart === "function" ? spec.onStart : null,
  };

  if (modeByKey.has(key)) {
    modes[entry.id] = entry;
  } else {
    modes.push(entry);
    modeByKey.set(key, entry.id);
  }
  return entry.id;
}

export function getModes() {
  return modes.slice();
}

// AMXX reze_core.inc mode query natives (reze_core.sma:1948-2110)
export function findMode(keyOrId) {
  if (typeof keyOrId === "number") {
    return keyOrId >= 0 && keyOrId < modes.length ? keyOrId : -1;
  }
  const key = String(keyOrId || "").toLowerCase();
  return modeByKey.has(key) ? modeByKey.get(key) : -1;
}

export function getModeCount() {
  return modes.length;
}

export function getModeKey(modeId) {
  return modeId >= 0 && modeId < modes.length ? modes[modeId].key : "";
}

export function getModeName(modeId) {
  return modeId >= 0 && modeId < modes.length ? modes[modeId].name : "";
}

export function isModeRespawnAllowed(modeId) {
  if (modeId < 0 || modeId >= modes.length) return isCurrentModeRespawnAllowed();
  return modes[modeId].allowRespawn !== false;
}

export function isModeShopAllowed(modeId) {
  if (modeId < 0 || modeId >= modes.length) return true;
  return modes[modeId].allowShop !== false;
}

export function getCurrentMode() {
  return currentModeId >= 0 && currentModeId < modes.length ? modes[currentModeId] : null;
}

export function getNextMode() {
  return nextModeId >= 0 && nextModeId < modes.length ? modes[nextModeId] : null;
}

export function setNextMode(idOrKey) {
  if (idOrKey === null || idOrKey === undefined || idOrKey === -1 || idOrKey === "") {
    nextModeId = -1;
    return true;
  }
  if (typeof idOrKey === "number") {
    if (idOrKey >= 0 && idOrKey < modes.length) {
      nextModeId = idOrKey;
      return true;
    }
    return false;
  }
  const key = String(idOrKey).toLowerCase();
  if (modeByKey.has(key)) {
    nextModeId = modeByKey.get(key);
    return true;
  }
  return false;
}

export function endRound(winnerOrReason, reasonOverride = null, delayOverride = null) {
  if (roundEnded) return false;

  let reason = WinReason.DRAW;
  if (typeof reasonOverride === "number") {
    reason = reasonOverride;
  } else if (typeof winnerOrReason === "number") {
    reason = winnerOrReason;
  } else if (typeof winnerOrReason === "string") {
    const w = winnerOrReason.toLowerCase();
    if (w === "humans" || w === "ct" || w === "escape") reason = WinReason.HUMANS_ESCAPED;
    else if (w === "survive") reason = WinReason.HUMANS_SURVIVED;
    else if (w === "zombies" || w === "t") reason = WinReason.ZOMBIES_INFECTED_ALL;
    else reason = WinReason.DRAW;
  }

  let winStatus = reze.WinStatus.Draw;
  let scenEv = ROUND_END_DRAW;
  if (reason === WinReason.HUMANS_ESCAPED) {
    winStatus = reze.WinStatus.CTs;
    scenEv = ROUND_CTS_WIN;
  } else if (reason === WinReason.HUMANS_SURVIVED) {
    winStatus = reze.WinStatus.CTs;
    scenEv = ROUND_CTS_WIN;
  } else if (reason === WinReason.HUMANS_ELIMINATED_ZM) {
    winStatus = reze.WinStatus.CTs;
    scenEv = ROUND_CTS_WIN;
  } else if (reason === WinReason.ZOMBIES_INFECTED_ALL) {
    winStatus = reze.WinStatus.Terrorists;
    scenEv = ROUND_TERRORISTS_WIN;
  }
  // Distinct banner text per reason (AMXX EndRoundInternal reze_core.sma:1281-1324)
  const bannerText =
    reason === WinReason.HUMANS_ESCAPED ? "Humans Escaped!" :
    reason === WinReason.HUMANS_SURVIVED ? "Humans Survived!" :
    reason === WinReason.HUMANS_ELIMINATED_ZM ? "All Zombies Eliminated!" :
    reason === WinReason.ZOMBIES_INFECTED_ALL ? "Zombies Infected All Humans!" :
    "Round Draw";

  const delay = delayOverride !== null ? Number(delayOverride) : settings.roundEndDelay;

  roundEnded = true;
  endingByCore = true;
  stateEndTime = 0; // AMXX EndRoundInternal (reze_core.sma:1277)
  clearAllFirstZmFreezes(); // AMXX (reze_core.sma:1278)
  setGameState(State.ROUND_END);
  playWinAudio(reason);

  // AMXX fires reze_fw_round_end BEFORE rg_round_end (reze_core.sma:1327-1331)
  emit("round_end", { reason, modeId: currentModeId, mode: getCurrentMode() });
  reze.server.endRound(winStatus, scenEv, delay, bannerText, "");
  endingByCore = false;
  return true;
}

// ============================================================================
// Initialization & Native Hook Wiring
// ============================================================================

export function initCore() {
  if (initialized) return;
  initialized = true;

  cfg.loadConfig();
  refreshCoreConfig();
  precacheCoreSounds();
  applyTeamPolicyCvars();
  cacheMapSpawns();
  restoreLiveSnapshot();

  // Persist live match/player state so a mid-round `reze_js_reload` can restore it
  reze.on("before_reload", () => {
    saveLiveSnapshot();
  });

  cfg.onReload(() => {
    refreshCoreConfig();
    applyTeamPolicyCvars();
  });

  reze.on("map_start", () => {
    // New map invalidates any persisted live snapshot
    deleteLiveSnapshotKey();
    cfg.reloadConfig();
    refreshCoreConfig();
    precacheCoreSounds();
    applyTeamPolicyCvars();
    cacheMapSpawns();
    warmupDone = false;
    roundNumber = 0;
    roundEnded = false;
    countdownHold = false;
    setGameState(State.WAITING);
  });

  reze.on("player_putinserver", (p) => {
    resetPlayerSlot(p.id);
    recalcCounts();
  });

  reze.on("player_disconnect", (ev) => {
    const id = ev.playerId;
    const wasHuman = playerTeam[id] === Team.HUMAN;
    const wasZombie = playerTeam[id] === Team.ZOMBIE;
    resetPlayerSlot(id);
    recalcCounts();

    if (gameState === State.ACTIVE && !roundEnded) {
      if (wasHuman && countsCache.aliveHumans === 0 && countsCache.active > 0) {
        endRound(WinReason.ZOMBIES_INFECTED_ALL);
      } else if (wasZombie && countsCache.aliveZombies === 0 && !isCurrentModeRespawnAllowed() && countsCache.aliveHumans > 0) {
        endRound(WinReason.HUMANS_ELIMINATED_ZM);
      }
    } else if (countsCache.active < settings.minPlayers && gameState !== State.WAITING) {
      stateEndTime = 0;
      setGameState(State.WAITING);
    }
  });

  // Runs on round_start_pre, i.e. BEFORE the engine's RestartRound callNext()
  // respawns players, so per-round tables are already clean when
  // player_spawn / player_spawn_post fire.
  function beginNewRoundPre(completeReset) {
    roundNumber = (completeReset || roundNumber <= 0) ? 1 : roundNumber + 1;
    roundEnded = false;
    endingByCore = false;
    countdownHold = false;
    spawnCursor = 0;
    clearAllFirstZmFreezes();
    releaseCountdownHoldAll();
    currentModeId = -1;
    lastCountdownSec = -1;
    lastWarmupSec = -1;
    roundStartTime = reze.server.gameTime;
    applyTeamPolicyCvars();
    // Non-ACTIVE state so player_spawn during callNext() never sees ACTIVE.
    setGameState(State.WAITING);

    for (let id = 1; id <= 32; id++) {
      setRespawnAt(id, 0);
      pendingRespawnTeam[id] = Team.NONE;
      infectTime[id] = 0;
      roundSpawnOrigin[id] = null;
      roundSpawnAngles[id] = null;
    }

    for (const p of reze.players.all()) {
      const t = p.team;
      if (t === reze.CsTeam.CT || t === reze.CsTeam.Terrorist) {
        playerTeam[p.id] = Team.HUMAN;
        playerRole[p.id] = Role.HUMAN;
        if (t !== reze.CsTeam.CT) {
          p.setTeam(reze.CsTeam.CT, true, false);
        }
      } else {
        playerTeam[p.id] = Team.NONE;
        playerRole[p.id] = Role.NONE;
      }
    }

    emit("round_start_pre", { roundNumber, completeReset });
  }

  reze.on("round_start_pre", (ev) => {
    roundStartPreRan = true;
    beginNewRoundPre(Boolean(ev && ev.completeReset));
  });

  reze.on("round_start", (ev) => {
    const completeReset = Boolean(ev && ev.completeReset);
    if (!roundStartPreRan) {
      // Native pre-event missed (e.g. hook bypassed); keep tables consistent.
      beginNewRoundPre(completeReset);
    }
    roundStartPreRan = false;

    // The engine may have moved players to CT/T during callNext() (between
    // round_start_pre and round_start); sync the team store with reality.
    // respawnAt/pendingRespawnTeam/infectTime/roundSpawn* were already reset
    // in beginNewRoundPre BEFORE those spawns fired — do not clear them here.
    for (const p of reze.players.all()) {
      const t = p.team;
      if (t === reze.CsTeam.CT || t === reze.CsTeam.Terrorist) {
        playerTeam[p.id] = Team.HUMAN;
        playerRole[p.id] = Role.HUMAN;
        if (t !== reze.CsTeam.CT) {
          p.setTeam(reze.CsTeam.CT, true, false);
        }
      } else {
        playerTeam[p.id] = Team.NONE;
        playerRole[p.id] = Role.NONE;
      }
    }

    recalcCounts();

    if (countsCache.active < settings.minPlayers) {
      stateEndTime = 0;
      setGameState(State.WAITING);
    } else if (!warmupDone && settings.warmupSeconds > 0) {
      stateEndTime = roundStartTime + settings.warmupSeconds;
      lastWarmupSec = -1;
      setGameState(State.WARMUP);
      reze.hud.chat(0, `^4[ReZE]^1 Warmup active — restarting round in ^3${Math.ceil(settings.warmupSeconds)}^1s.`);
    } else {
      warmupDone = true;
      stateEndTime = roundStartTime + settings.countdownSeconds;
      setGameState(State.COUNTDOWN);

      // Hold movement for the start of countdown until freeze_until_seconds remain
      // (default 10: hold 15s->10s, release at 10s; 0 = hold for full countdown).
      countdownHold = settings.freezeUntilSeconds < settings.countdownSeconds;
      if (countdownHold) {
        applyCountdownHoldAll();
      }
    }

    emit("round_start", { roundNumber, completeReset: ev.completeReset });
  });

  reze.on("check_win_conditions", (ev) => {
    if (endingByCore || !reze.server.gameStarted) {
      return;
    }
    ev.cancel();
  });

  reze.on("round_end", (ev) => {
    if (endingByCore) return;

    if (ev.scenarioEvent === ROUND_GAME_COMMENCE || ev.scenarioEvent === ROUND_GAME_RESTART) {
      if (ev.scenarioEvent === ROUND_GAME_RESTART) {
        warmupDone = false;
      }
      if (roundNumber > 0 && !roundEnded) {
        roundEnded = true;
        setGameState(State.ROUND_END);
        emit("round_end", { reason: WinReason.DRAW, modeId: currentModeId, mode: getCurrentMode() });
      }
      return;
    }

    if (isRoundExpireEvent(ev.scenarioEvent)) {
      if (gameState === State.ACTIVE && !roundEnded) {
        // AMXX RG_RoundEnd_Pre (reze_core.sma:525-535): engine-terminated round uses core.round_end_delay
        ev.delay = settings.roundEndDelay;
        const reason = countsCache.aliveHumans > 0 ? WinReason.HUMANS_SURVIVED : WinReason.ZOMBIES_INFECTED_ALL;
        roundEnded = true;
        setGameState(State.ROUND_END);
        playWinAudio(reason);
        emit("round_end", { reason, modeId: currentModeId, mode: getCurrentMode() });
        return;
      }
      if (gameState === State.WAITING || gameState === State.WARMUP || gameState === State.COUNTDOWN) {
        ev.cancel();
        return;
      }
    }

    if (!roundEnded && gameState === State.ACTIVE) {
      let reason = WinReason.DRAW;
      if (ev.status === reze.WinStatus.CTs) reason = WinReason.HUMANS_ESCAPED;
      else if (ev.status === reze.WinStatus.Terrorists) reason = WinReason.ZOMBIES_INFECTED_ALL;

      roundEnded = true;
      setGameState(State.ROUND_END);
      emit("round_end", { reason, modeId: currentModeId, mode: getCurrentMode() });
    }
  });

  reze.on("player_can_respawn", (ev) => {
    const id = ev.player.id;
    if (gameState === State.WAITING || gameState === State.WARMUP || gameState === State.COUNTDOWN) {
      ev.canRespawn = true;
      ev.cancel();
      return;
    }
    if (gameState === State.ACTIVE) {
      if (pendingRespawnTeam[id] !== Team.NONE || (playerTeam[id] === Team.ZOMBIE && isCurrentModeRespawnAllowed())) {
        ev.canRespawn = true;
        ev.cancel();
      }
    }
  });

  reze.on("player_spawn", (p) => {
    if (!p.alive) return;
    const csTeam = p.team;
    if (csTeam !== reze.CsTeam.CT && csTeam !== reze.CsTeam.Terrorist) {
      return; // Skip pre-team-select connect spawn (YaPB-safe)
    }

    const id = p.id;
    setRespawnAt(id, 0);

    let targetTeam = Team.HUMAN;
    if (pendingRespawnTeam[id] !== Team.NONE) {
      targetTeam = pendingRespawnTeam[id];
      pendingRespawnTeam[id] = Team.NONE;
    } else if (gameState === State.ACTIVE && playerTeam[id] === Team.ZOMBIE) {
      targetTeam = Team.ZOMBIE;
    }

    playerTeam[id] = targetTeam;
    if (targetTeam === Team.ZOMBIE) {
      if (playerRole[id] !== Role.FIRST_ZOMBIE && playerRole[id] !== Role.BOSS) {
        playerRole[id] = Role.ZOMBIE;
      }
      if (csTeam !== reze.CsTeam.Terrorist) {
        p.setTeam(reze.CsTeam.Terrorist, true, false);
      }
      applyZombieEquipment(p, playerRole[id] === Role.FIRST_ZOMBIE);
    } else {
      if (playerRole[id] !== Role.HERO) {
        playerRole[id] = Role.HUMAN;
      }
      if (csTeam !== reze.CsTeam.CT) {
        p.setTeam(reze.CsTeam.CT, true, false);
      }
      applyHumanDefaults(p);

      // Capture personal round spawn origin & angles for First-Zombie teleport_spawn
      if (!roundSpawnOrigin[id] || gameState !== State.ACTIVE) {
        roundSpawnOrigin[id] = { ...p.origin };
        roundSpawnAngles[id] = { ...p.viewAngles };
      }
    }

    if (frozenByCore[id]) {
      unfreezePlayer(p);
    }

    recalcCounts();
    emit("player_spawn_post", { id, player: p, team: playerTeam[id], role: playerRole[id] });

    if (isCountdownHold()) {
      applyCountdownHoldPlayer(p, true);
    }
  });

  reze.on("player_killed", (ev) => {
    const victim = ev.victim.id;
    if (firstZmFreezeUntil[victim] > 0) {
      setFirstZmFreeze(victim, 0);
      unfreezePlayer(ev.victim);
    }

    recalcCounts();
    emit("player_killed_post", {
      victim,
      attacker: ev.attacker ? ev.attacker.id : 0,
      inflictor: ev.inflictor,
      headshot: ev.headshot,
    });

    const now = reze.server.gameTime;
    if (gameState === State.WAITING || gameState === State.WARMUP) {
      pendingRespawnTeam[victim] = Team.HUMAN;
      setRespawnAt(victim, now + 2.0);
      return;
    }

    if (gameState === State.ACTIVE && !roundEnded) {
      if (playerTeam[victim] === Team.ZOMBIE) {
        if (isCurrentModeRespawnAllowed()) {
          pendingRespawnTeam[victim] = Team.ZOMBIE;
          setRespawnAt(victim, now + settings.zombieRespawnDelay);
        } else if (countsCache.aliveZombies === 0) {
          endRound(WinReason.HUMANS_ELIMINATED_ZM);
        }
      } else if (playerTeam[victim] === Team.HUMAN) {
        if (countsCache.aliveHumans === 0) {
          endRound(WinReason.ZOMBIES_INFECTED_ALL);
        } else if (settings.infectDeadHumans && isCurrentModeRespawnAllowed()) {
          playerTeam[victim] = Team.ZOMBIE;
          playerRole[victim] = Role.ZOMBIE;
          pendingRespawnTeam[victim] = Team.ZOMBIE;
          setRespawnAt(victim, now + settings.zombieRespawnDelay);
        }
      }
    }
  });

  // Countdown look/jump hold (maxSpeed = 1.0, allowing 360° look + jump in place, blocking walk & damage)
  reze.on("player_reset_maxspeed", (ev) => {
    if (isCountdownHold()) {
      ev.maxSpeed = 1.0;
      ev.cancel();
    }
  });

  reze.on("player_take_damage", (ev) => {
    if (isCountdownHold()) {
      ev.damage = 0;
      ev.cancel();
      return;
    }
    if (ev.attacker && isFirstZombieFrozen(ev.attacker.id)) {
      ev.damage = 0;
      ev.cancel();
    }
  });

  // Auto-join, team-switch lock, M Main Menu, and CS buyzone lockdown
  reze.on("show_vgui_menu", (ev) => {
    if (settings.disableCsBuyzone && ev.menuId >= VGUI_MENU_BUY_MIN && ev.menuId <= VGUI_MENU_BUY_MAX) {
      ev.cancel();
      return;
    }
    if (ev.player && ev.player.bot) return;
    const onTeam = ev.player.team === reze.CsTeam.CT || ev.player.team === reze.CsTeam.Terrorist;
    const isTeamOrClassMenu =
      ev.menuId === VGUI_MENU_TEAM || ev.menuId === VGUI_MENU_CLASS_T || ev.menuId === VGUI_MENU_CLASS_CT;
    // AMXX RG_ShowVGUIMenu_Pre (reze_core.sma:2260-2304): on-team blockTeamChange forces Menu_OFF
    if (onTeam && settings.blockTeamChange && isTeamOrClassMenu) {
      ev.menuId = 0; // Menu_OFF
      ev.cancel();
      return;
    }
    if (settings.autoJoinTeam && isTeamOrClassMenu) {
      ev.cancel();
      // AMXX sets g_bPendingAutoJoin (reze_core.sma:2295-2299); drained on next 10Hz tick
      if (!onTeam) setPendingAutoJoin(ev.player.id, 1);
    }
  });

  reze.on("choose_team", (ev) => {
    if (ev.player && ev.player.bot) return;
    const t = ev.player.team;
    const onTeam = t === reze.CsTeam.CT || t === reze.CsTeam.Terrorist;
    if (onTeam) {
      if (settings.blockTeamChange) ev.cancel();
      return;
    }
    // AMXX RG_HandleMenu_ChooseTeam_Pre (reze_core.sma:2325-2329): force CT slot when auto-joining
    if (settings.autoJoinTeam && ev.slot !== MENU_CHOOSE_CT) {
      ev.slot = MENU_CHOOSE_CT;
    }
    if (settings.autoJoinTeam) {
      setPendingAutoJoin(ev.player.id, 1);
    }
  });

  reze.on("has_restrict_item", (ev) => {
    if (settings.disableCsBuyzone && ev.restType === ITEM_TYPE_BUYING) {
      ev.restricted = true;
      ev.cancel();
    }
  });

  reze.on("client_command", (ev) => {
    const cmd = String(ev.command || "").toLowerCase();
    const p = ev.player;

    // Block CS buy commands for everyone (including bots so YaPB never buys Kevlar)
    if (settings.disableCsBuyzone && CS_BUY_COMMANDS.has(cmd)) {
      ev.cancel();
      return;
    }

    // Do not block bot joinclass/jointeam flow (YaPB uses joinclass after team select to spawn)
    if (p.bot) return;

    if (settings.blockTeamChange) {
      const onTeam = p.team === reze.CsTeam.CT || p.team === reze.CsTeam.Terrorist;
      if (cmd === "chooseteam" && onTeam) {
        ev.cancel();
        if (openMainMenuHandler) {
          openMainMenuHandler(p.id);
        } else {
          emit("open_main_menu", { id: p.id, player: p });
        }
        return;
      }
      if (cmd === "jointeam" && onTeam) {
        ev.cancel();
        return;
      }
      if (cmd === "joinclass" && onTeam && p.joined) {
        ev.cancel();
        return;
      }
    }

    // AMXX ClCmd_ChooseTeam (reze_core.sma:2343-2350): queue pending auto-join to CT
    if (settings.autoJoinTeam && cmd === "chooseteam" && p.team !== reze.CsTeam.CT && p.team !== reze.CsTeam.Terrorist) {
      setPendingAutoJoin(p.id, 1);
    }
  });

  // Consolidated 10Hz & 1Hz ticks
  reze.on("tick_10hz", (now) => {
    const perfTok = reze.perf.begin("core.tick_10hz");
    // O(1) guard: skip the full 32-slot sweep when no pending work exists.
    if (pendingAutoJoinCount > 0 || firstZmFreezeCount > 0 || respawnCount > 0) {
      for (let id = 1; id <= 32; id++) {
        // AMXX Task_CoreTick pending auto-join (reze_core.sma:769-783): force-join CT
        if (pendingAutoJoin[id]) {
          setPendingAutoJoin(id, 0);
          const pj = reze.players.byId(id);
          if (
            pj &&
            pj.connected &&
            (!pj.joined || (pj.team !== reze.CsTeam.CT && pj.team !== reze.CsTeam.Terrorist))
          ) {
            const canSpawnNow =
              gameState === State.WAITING ||
              gameState === State.WARMUP ||
              gameState === State.COUNTDOWN;
            pj.forceJoinTeam(reze.CsTeam.CT, canSpawnNow);
            recalcCounts();
          }
        }

        if (firstZmFreezeUntil[id] > 0 && now >= firstZmFreezeUntil[id]) {
          setFirstZmFreeze(id, 0);
          const p = reze.players.byId(id);
          if (p) {
            unfreezePlayer(p);
            if (p.alive) p.chat("^4[ReZE]^1 You are unfrozen — hunt the Humans!");
          }
        }

        if (respawnAt[id] > 0 && now >= respawnAt[id]) {
          setRespawnAt(id, 0);
          const p = reze.players.byId(id);
          if (p && p.connected && !p.alive) {
            const t = p.team;
            if (t === reze.CsTeam.CT || t === reze.CsTeam.Terrorist) {
              const target = pendingRespawnTeam[id] !== Team.NONE ? pendingRespawnTeam[id] : Team.ZOMBIE;
              respawn(id, target === Team.ZOMBIE);
            }
          }
        }
      }
    }

    emit("tick_10hz", { gameTime: now });

    if (isCountdownHold()) {
      // Slot-indexed loop instead of a players.alive() array allocation.
      for (let id = 1; id <= 32; id++) {
        const p = reze.players.byId(id);
        if (p && p.connected && p.alive) applyCountdownHoldPlayer(p, false);
      }
    }
    reze.perf.end(perfTok);
  });

  reze.on("tick_1hz", (now) => {
    const perfTok = reze.perf.begin("core.tick_1hz");
    updateStateMachine1Hz(now);
    emit("tick_1hz", { gameTime: now });
    reze.perf.end(perfTok);
  });

  // AMXX `reze_perf [reset]` console command (reze_core.sma:1755-1792, ADMIN_RCON)
  reze.registerCommand("reze_perf", (args) => {
    if (args && String(args[0] || "").trim().toLowerCase() === "reset") {
      if (typeof reze.perf.reset === "function") reze.perf.reset();
      reze.server.print("[ReZE Perf] Micro-profiler samples reset.");
      return;
    }
    const snap = reze.perf.snapshot();
    // Sort by total time descending; fall back to avgMs*calls when the native
    // build does not expose totalMs yet (backwards compatible).
    const keys = Object.keys(snap).sort(
      (a, b) =>
        (snap[b].totalMs ?? snap[b].avgMs * snap[b].calls) -
        (snap[a].totalMs ?? snap[a].avgMs * snap[a].calls)
    );
    reze.server.print("================ ReZE Core Micro-Profiler ================");
    if (keys.length === 0) {
      reze.server.print("  (no samples yet)");
    }
    for (const key of keys) {
      const m = snap[key] || {};
      const calls = Number(m.calls || 0);
      const totalMs = Number(m.totalMs ?? (Number(m.avgMs || 0) * calls));
      const avgMs = Number(m.avgMs ?? (calls > 0 ? totalMs / calls : 0));
      const p95Ms = Number(m.p95Ms || 0);
      const p99Ms = Number(m.p99Ms || 0);
      const maxMs = Number(m.maxMs || 0);
      reze.server.print(
        `  ${key.padEnd(28)} calls=${String(calls).padEnd(6)} totalMs=${totalMs.toFixed(2)} avgMs=${avgMs.toFixed(3)} p95Ms=${p95Ms.toFixed(3)} p99Ms=${p99Ms.toFixed(3)} maxMs=${maxMs.toFixed(3)}`
      );
    }
    reze.server.print("  (usage: reze_perf [reset] — labels sampled via reze.perf)");
    reze.server.print("==========================================================");
  });

  reze.server.log(`[ReZE Core] Native JS Core initialized (config rev ${cfg.getRevision()}).`);
}

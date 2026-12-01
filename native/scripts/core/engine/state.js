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
import * as cfg from "../config.js";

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
export const ITEM_TYPE_BUYING = 0;
const MAX_MAP_SPAWNS = 64;
export const MENU_CHOOSE_CT = 2; // ReGameDLL MenuChooseTeam: MenuChoose_T=1, MenuChoose_CT=2

// ReGameDLL VGUI menu IDs (`cdll_dll.h`)
export const VGUI_MENU_TEAM = 2;
export const VGUI_MENU_CLASS_T = 26;
export const VGUI_MENU_CLASS_CT = 27;
export const VGUI_MENU_BUY_MIN = 28;
export const VGUI_MENU_BUY_MAX = 34;

// ReGameDLL ScenarioEventEndRound (`gamerules.h`)
export const ROUND_CTS_WIN = 8;
export const ROUND_TERRORISTS_WIN = 9;
export const ROUND_END_DRAW = 10;
export const ROUND_TARGET_SAVED = 12;
export const ROUND_HOSTAGE_NOT_RESCUED = 13;
export const ROUND_TERRORISTS_NOT_ESCAPED = 14;
export const ROUND_VIP_NOT_ESCAPED = 15;
export const ROUND_GAME_COMMENCE = 16;
export const ROUND_GAME_RESTART = 17;

export const CS_BUY_COMMANDS = new Set([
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

export function makeCancellable(extra = {}) {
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

export const live = {
  initialized: false,
  gameState: State.WAITING,
  roundNumber: 0,
  roundStartTime: 0,
  stateEndTime: 0,
  warmupDone: false,
  roundEnded: false,
  endingByCore: false,
  countdownHold: false,
  lastCountdownSec: -1,
  lastWarmupSec: -1,
  roundStartPreRan: false,

  // Per-player store (1..32)
  playerTeam: new Int32Array(33),
  playerRole: new Int32Array(33),
  pendingRespawnTeam: new Int32Array(33),
  respawnAt: new Float64Array(33),
  infectTime: new Float64Array(33),
  lastFirstZmRound: new Int32Array(33),
  firstZmFreezeUntil: new Float64Array(33),
  frozenByCore: new Uint8Array(33),
  roundSpawnOrigin: new Array(33).fill(null),
  roundSpawnAngles: new Array(33).fill(null),
  pendingAutoJoin: new Uint8Array(33),

  // O(1) pending-work counters, maintained by the set* helpers below.
  pendingAutoJoinCount: 0,
  firstZmFreezeCount: 0,
  respawnCount: 0,

  countsCache: {
    humans: 0,
    zombies: 0,
    aliveHumans: 0,
    aliveZombies: 0,
    active: 0,
    total: 0,
  },

  cachedMapSpawns: [],
  spawnCursor: 0,

  modes: [],
  modeByKey: new Map(),
  currentModeId: -1,
  nextModeId: -1,

  openMainMenuHandler: null,

  settings: {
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
  },
};

export function setPendingAutoJoin(id, v) {
  if (id < 1 || id > 32) return;
  const on = Boolean(v);
  if (Boolean(live.pendingAutoJoin[id]) === on) return;
  live.pendingAutoJoin[id] = on ? 1 : 0;
  live.pendingAutoJoinCount += on ? 1 : -1;
  if (live.pendingAutoJoinCount < 0) live.pendingAutoJoinCount = 0;
}

export function setFirstZmFreeze(id, t) {
  if (id < 1 || id > 32) return;
  const val = Number(t) > 0 ? Number(t) : 0;
  const was = live.firstZmFreezeUntil[id] > 0;
  live.firstZmFreezeUntil[id] = val;
  if (was !== (val > 0)) {
    live.firstZmFreezeCount += val > 0 ? 1 : -1;
    if (live.firstZmFreezeCount < 0) live.firstZmFreezeCount = 0;
  }
}

export function setRespawnAt(id, t) {
  if (id < 1 || id > 32) return;
  const val = Number(t) > 0 ? Number(t) : 0;
  const was = live.respawnAt[id] > 0;
  live.respawnAt[id] = val;
  if (was !== (val > 0)) {
    live.respawnCount += val > 0 ? 1 : -1;
    if (live.respawnCount < 0) live.respawnCount = 0;
  }
}

export function recomputePendingCounters() {
  live.pendingAutoJoinCount = 0;
  live.firstZmFreezeCount = 0;
  live.respawnCount = 0;
  for (let i = 1; i <= 32; i++) {
    if (live.pendingAutoJoin[i]) live.pendingAutoJoinCount++;
    if (live.firstZmFreezeUntil[i] > 0) live.firstZmFreezeCount++;
    if (live.respawnAt[i] > 0) live.respawnCount++;
  }
}

export function refreshCoreConfig() {
  live.settings.minPlayers = Math.max(1, Number(cfg.get("core.min_players", 2)));
  live.settings.warmupSeconds = Math.max(0, Number(cfg.get("core.warmup_seconds", 10.0)));
  // Canonical keys only: round.countdown_seconds / round.freeze_until_seconds
  // (the shadowed core.* copies were removed from core.json at the v1.0.0 schema freeze)
  live.settings.countdownSeconds = Math.max(1, Number(cfg.get("round.countdown_seconds", 15.0)));
  const rawFreezeUntil = Number(cfg.get("round.freeze_until_seconds", 10));
  live.settings.freezeUntilSeconds = Number.isFinite(rawFreezeUntil) ? Math.max(0, rawFreezeUntil) : 10;
  live.settings.roundEndDelay = Math.max(1, Number(cfg.get("core.round_end_delay", 5.0)));
  // Clamped exactly like AMXX LoadConfig (reze_core.sma:2190-2198); live.modes.classic.* keys
  // from the rounds addon act as an override layer (reze_addon_rounds.sma:98-100)
  live.settings.firstZombieRatio = Math.min(
    0.8,
    Math.max(0.05, Number(cfg.get("modes.classic.first_zombie_ratio", cfg.get("core.first_zombie_ratio", 0.2))))
  );
  live.settings.firstZombieMin = Math.max(1, Number(cfg.get("modes.classic.min_first", cfg.get("core.first_zombie_min", 1))));
  live.settings.firstZombieMax = Math.max(
    live.settings.firstZombieMin,
    Number(cfg.get("modes.classic.max_first", cfg.get("core.first_zombie_max", 5)))
  );
  live.settings.defaultHumanHp = Math.max(1.0, Number(cfg.get("core.default_human_hp", 100.0)));
  live.settings.defaultHumanArmor = Math.max(0, Number(cfg.get("core.default_human_armor", 0)));
  live.settings.defaultZombieHp = Math.max(100.0, Number(cfg.get("core.default_zombie_hp", 20000.0)));
  live.settings.defaultFirstZombieHp = Math.max(100.0, Number(cfg.get("core.default_first_zombie_hp", 20000.0)));
  live.settings.countdownSounds = Boolean(cfg.get("core.countdown_sounds", true));
  live.settings.autoJoinTeam = Boolean(cfg.get("core.auto_join_team", true));
  live.settings.blockTeamChange = Boolean(cfg.get("core.block_team_change", true));
  live.settings.disableCsBuyzone = Boolean(cfg.get("core.disable_cs_buyzone", true));
  live.settings.zombieRespawnEnabled = Boolean(cfg.get("core.zombie_respawn.enabled", true));
  live.settings.zombieRespawnDelay = Math.max(0.5, Number(cfg.get("core.zombie_respawn.delay", 3.0)));
  live.settings.infectDeadHumans = Boolean(cfg.get("core.zombie_respawn.infect_dead_humans", true));
  live.settings.firstZombieSpawnMode = String(cfg.get("infection.first_zombie_spawn_mode", "teleport_spawn")).toLowerCase();
  live.settings.firstZombieFreezeSeconds = Math.max(0, Number(cfg.get("infection.first_zombie_freeze_seconds", 3.0)));
  live.settings.specialModesEnabled = Boolean(cfg.get("modes.special_enabled", false));

  live.settings.soundInfect = String(cfg.get("core.sounds.infect", "fvox/biohazard_detected.wav"));
  live.settings.soundHumanize = String(cfg.get("core.sounds.humanize", "items/kevlar.wav"));
  live.settings.soundCountdown = String(cfg.get("core.sounds.countdown_blip", "buttons/blip1.wav"));
  live.settings.soundEscapeWin = String(cfg.get("core.sounds.escape_win", "radio/ctwin.wav"));
  live.settings.soundZombieWin = String(cfg.get("core.sounds.zombie_win", "fvox/warning.wav"));
}

export function applyTeamPolicyCvars() {
  // Parity with AMXX ApplyTeamJoinCvars (reze_core.sma:2222-2245): the else-branch
  // restores vanilla auto-join behavior when core.auto_join_team is disabled.
  if (live.settings.autoJoinTeam) {
    reze.server.setCvarFloat("mp_auto_join_team", 1);
    reze.server.setCvarString("humans_join_team", "CT");
    reze.server.setCvarFloat("mp_limitteams", 0);
    reze.server.setCvarFloat("mp_autoteambalance", 0);
  } else {
    reze.server.setCvarFloat("mp_auto_join_team", 0);
    reze.server.setCvarString("humans_join_team", "any");
  }
  if (live.settings.disableCsBuyzone) {
    reze.server.setCvarFloat("mp_buytime", 0);
  }
}

export function precacheCoreSounds() {
  const sounds = [
    live.settings.soundInfect,
    live.settings.soundHumanize,
    live.settings.soundCountdown,
    live.settings.soundEscapeWin,
    live.settings.soundZombieWin,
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

export function cacheMapSpawns() {
  live.cachedMapSpawns = [];
  live.spawnCursor = 0;

  // Prefer parsed BSP spawn points (instant, zero entity scan), fall back to live entities
  const bspData = reze.bsp.getMapData();
  if (bspData && bspData.valid && Array.isArray(bspData.entities)) {
    for (const ent of bspData.entities) {
      if (live.cachedMapSpawns.length >= MAX_MAP_SPAWNS) break; // AMXX MAX_MAP_SPAWNS = 64 cap
      if (ent.classname === "info_player_start" || ent.classname === "info_player_deathmatch") {
        live.cachedMapSpawns.push({ origin: { ...ent.origin }, angles: parseAnglesProp(ent) });
      }
    }
  }
  if (live.cachedMapSpawns.length === 0) {
    for (const cls of ["info_player_start", "info_player_deathmatch"]) {
      if (live.cachedMapSpawns.length >= MAX_MAP_SPAWNS) break;
      for (const ent of reze.entities.findByClass(cls)) {
        if (live.cachedMapSpawns.length >= MAX_MAP_SPAWNS) break;
        live.cachedMapSpawns.push({ origin: { ...ent.origin }, angles: { x: 0, y: 0, z: 0 } });
      }
    }
  }
}

// ============================================================================
// Live Snapshot Persistence (survives mid-round `reze_js_reload`)
// ============================================================================

// `reze.state` is the hot-reload-safe JSON store; the native binding exposes
// `del` (spec alias `delete` is used when present).
export function deleteLiveSnapshotKey() {
  if (typeof reze.state.delete === "function") reze.state.delete("core.liveSnapshot");
  else reze.state.del("core.liveSnapshot");
}

export function saveLiveSnapshot() {
  reze.state.set("core.liveSnapshot", {
    mapName: reze.server.mapName || "",
    gameState: live.gameState,
    roundNumber: live.roundNumber,
    roundStartTime: live.roundStartTime,
    stateEndTime: live.stateEndTime,
    warmupDone: live.warmupDone,
    roundEnded: live.roundEnded,
    countdownHold: live.countdownHold,
    currentModeId: live.currentModeId,
    nextModeId: live.nextModeId,
    playerTeam: Array.from(live.playerTeam),
    playerRole: Array.from(live.playerRole),
    pendingRespawnTeam: Array.from(live.pendingRespawnTeam),
    respawnAt: Array.from(live.respawnAt),
    infectTime: Array.from(live.infectTime),
    lastFirstZmRound: Array.from(live.lastFirstZmRound),
    firstZmFreezeUntil: Array.from(live.firstZmFreezeUntil),
    frozenByCore: Array.from(live.frozenByCore),
    roundSpawnOrigin: live.roundSpawnOrigin.map((v) => (v ? { ...v } : null)),
    roundSpawnAngles: live.roundSpawnAngles.map((v) => (v ? { ...v } : null)),
  });
}

export function restoreLiveSnapshot() {
  const snap = reze.state.get("core.liveSnapshot");
  // One-shot: always consume the snapshot key, even if it is stale/mismatched
  deleteLiveSnapshotKey();

  if (!snap || typeof snap !== "object" || snap.mapName !== (reze.server.mapName || "")) {
    return;
  }

  if (Number.isInteger(snap.gameState)) live.gameState = snap.gameState;
  if (Number.isInteger(snap.roundNumber)) live.roundNumber = snap.roundNumber;
  if (Number.isFinite(snap.roundStartTime)) live.roundStartTime = snap.roundStartTime;
  if (Number.isFinite(snap.stateEndTime)) live.stateEndTime = snap.stateEndTime;
  if (typeof snap.warmupDone === "boolean") live.warmupDone = snap.warmupDone;
  if (typeof snap.roundEnded === "boolean") live.roundEnded = snap.roundEnded;
  if (typeof snap.countdownHold === "boolean") live.countdownHold = snap.countdownHold;
  if (Number.isInteger(snap.currentModeId)) live.currentModeId = snap.currentModeId;
  if (Number.isInteger(snap.nextModeId)) live.nextModeId = snap.nextModeId;

  const restoreArr = (src, dst) => {
    if (!Array.isArray(src)) return;
    for (let i = 0; i <= 32; i++) {
      const v = src[i];
      dst[i] = typeof v === "number" && Number.isFinite(v) ? v : 0;
    }
  };
  restoreArr(snap.playerTeam, live.playerTeam);
  restoreArr(snap.playerRole, live.playerRole);
  restoreArr(snap.pendingRespawnTeam, live.pendingRespawnTeam);
  restoreArr(snap.respawnAt, live.respawnAt);
  restoreArr(snap.infectTime, live.infectTime);
  restoreArr(snap.lastFirstZmRound, live.lastFirstZmRound);
  restoreArr(snap.firstZmFreezeUntil, live.firstZmFreezeUntil);
  restoreArr(snap.frozenByCore, live.frozenByCore);
  recomputePendingCounters();

  if (Array.isArray(snap.roundSpawnOrigin)) {
    for (let i = 0; i <= 32; i++) {
      const v = snap.roundSpawnOrigin[i];
      live.roundSpawnOrigin[i] = v && typeof v === "object" ? { ...v } : null;
    }
  }
  if (Array.isArray(snap.roundSpawnAngles)) {
    for (let i = 0; i <= 32; i++) {
      const v = snap.roundSpawnAngles[i];
      live.roundSpawnAngles[i] = v && typeof v === "object" ? { ...v } : null;
    }
  }

  recalcCounts();
}

export function resetPlayerSlot(id) {
  live.playerTeam[id] = Team.NONE;
  live.playerRole[id] = Role.NONE;
  live.pendingRespawnTeam[id] = Team.NONE;
  setRespawnAt(id, 0);
  live.infectTime[id] = 0;
  live.lastFirstZmRound[id] = 0;
  setFirstZmFreeze(id, 0);
  live.frozenByCore[id] = 0;
  live.roundSpawnOrigin[id] = null;
  live.roundSpawnAngles[id] = null;
  setPendingAutoJoin(id, 0);
}

export function setGameState(nextState) {
  if (live.gameState === nextState) return;
  const oldState = live.gameState;
  live.gameState = nextState;

  if (oldState === State.COUNTDOWN && live.countdownHold) {
    live.countdownHold = false;
    releaseCountdownHoldAll();
  }

  emit("state_changed", { oldState, newState: nextState });
}

export function recalcCounts() {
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
    const t = live.playerTeam[p.id];
    if (t === Team.HUMAN) {
      humans += 1;
      if (p.alive) aliveHumans += 1;
    } else if (t === Team.ZOMBIE) {
      zombies += 1;
      if (p.alive) aliveZombies += 1;
    }
  }

  live.countsCache = { humans, zombies, aliveHumans, aliveZombies, active, total };
  return live.countsCache;
}

export function freezePlayer(p) {
  if (!p || !p.alive) return;
  p.flags = p.flags | FL_FROZEN;
  p.velocity = { x: 0, y: 0, z: 0 }; // AMXX FreezePlayer zeroes velocity (reze_core.sma:1583-1584)
  live.frozenByCore[p.id] = 1;
}

export function unfreezePlayer(p) {
  if (!p) return;
  live.frozenByCore[p.id] = 0;
  if (p.connected && p.alive) {
    p.flags = p.flags & ~FL_FROZEN;
  }
}

export function clearAllFirstZmFreezes() {
  for (let id = 1; id <= 32; id++) {
    if (live.firstZmFreezeUntil[id] > 0 || live.frozenByCore[id]) {
      setFirstZmFreeze(id, 0);
      const p = reze.players.byId(id);
      if (p) unfreezePlayer(p);
      live.frozenByCore[id] = 0;
    }
  }
}

export function applyCountdownHoldPlayer(p, zeroHorizVel) {
  if (!p || !p.alive) return;
  p.maxSpeed = 1.0;
  p.nextAttack = 1.5; // AMXX attack lock (reze_core.sma:1551): set_member(id, m_flNextAttack, 1.5)
  if (zeroHorizVel) {
    const v = p.velocity;
    p.velocity = { x: 0, y: 0, z: v.z };
  }
}

export function applyCountdownHoldAll() {
  for (const p of reze.players.alive()) {
    applyCountdownHoldPlayer(p, true);
  }
}

export function releaseCountdownHoldAll() {
  for (const p of reze.players.alive()) {
    p.nextAttack = 0.0; // AMXX ReleaseCountdownHoldAll (reze_core.sma:1569-1570)
    p.resetMaxSpeed();
  }
}

export function applyHumanDefaults(p) {
  p.maxHealth = live.settings.defaultHumanHp;
  p.health = live.settings.defaultHumanHp;
  if (live.settings.disableCsBuyzone) {
    p.account = 0;
  }
  const armorAmt = live.settings.defaultHumanArmor;
  p.setArmor(armorAmt, armorAmt > 0 ? reze.ArmorType.Kevlar : reze.ArmorType.None);
  p.setNightVision(false, false);
  // AMXX ApplyHumanDefaults re-gives the knife if missing (reze_core.sma:1360-1364)
  if (!p.hasItem("weapon_knife")) {
    p.giveItem("weapon_knife", reze.GiveType.Append);
  }
}

export function applyZombieEquipment(p, isFirst) {
  const hp = isFirst ? live.settings.defaultFirstZombieHp : live.settings.defaultZombieHp;
  p.removeAllItems(false);
  p.giveItem("weapon_knife", reze.GiveType.Replace);
  p.maxHealth = hp;
  p.health = hp;
  p.setArmor(0, reze.ArmorType.None);
  p.setNightVision(true, true);
}

export function applyFirstZombieSpawnMode(p, silent) {
  if (live.settings.firstZombieSpawnMode === "in_place_freeze" && live.settings.firstZombieFreezeSeconds > 0) {
    setFirstZmFreeze(p.id, reze.server.gameTime + live.settings.firstZombieFreezeSeconds);
    freezePlayer(p);
    if (!silent) {
      p.chat(`^4[ReZE]^1 You are a ^3First Zombie^1! Frozen in place for ^4${live.settings.firstZombieFreezeSeconds.toFixed(0)}s^1...`);
    }
    return;
  }

  // Default: teleport_spawn — return First Zombie back to THEIR OWN personal round spawn point
  let targetOrigin = live.roundSpawnOrigin[p.id];
  let targetAngles = live.roundSpawnAngles[p.id];

  if (!targetOrigin && live.cachedMapSpawns.length > 0) {
    const sp = live.cachedMapSpawns[live.spawnCursor % live.cachedMapSpawns.length];
    live.spawnCursor += 1;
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

/**
 * ReZE Native v2 — Economy (Ammo Points) & Progressive XP/Leveling (`modules/economy.js`)
 *
 * 100% parity with `src/modules/reze_economy.sma`:
 *  - Unified Ammo Points currency with configurable automatic rewards
 *    (damage milestones, infect, kill, assist, escape, survive, trigger, boss kill)
 *  - Progressive monotonic XP & Level curve (Lv.1->2 = 100 XP, Lv.2->3 = 300 XP, ...)
 *  - Bot-safe in-memory balances; real players persisted via `reze.storage`
 *  - Emits `credits_change_pre`, `credits_changed`, and `econ_level_up`
 *  - Chat commands: `/credits`, `/ammo`, `/ap`, `/xp`, `/level`, `/lvl`, `/bal`, `reze_credits`
 */
import * as reze from "reze";
import * as cfg from "../core/config.js";
import * as core from "../core/engine.js";

const STORAGE_NS = "economy";

let initialized = false;

// Cached economy config
let currencyName = "Ammo Points";
let startingCredits = 20;
let maxCredits = 100000;
let saveEnabled = true;
let notifyRewards = true;

// Credit reward config
let damageThreshold = 500;
let rewardDamage = 2;
let rewardInfect = 4;
let rewardKill = 5;
let rewardAssist = 2;
let rewardEscape = 15;
let rewardSurvive = 10;
let rewardTrigger = 3;
let rewardBossKill = 25;

// XP & Level config
let xpDamageThreshold = 250;
let xpDamage = 5;
let xpInfect = 15;
let xpKill = 20;
let xpEscape = 30;
let xpSurvive = 15;
let xpTrigger = 10;
let xpBossKill = 40;
let baseLevelXp = 100;
let levelXpStep = 100;

// Per-player runtime records: playerId -> { credits, xp, level, loaded, dirty, isBot, authId, dmgPool, xpDmgPool, lastTriggerReward }
const records = new Map();

function stripQuotes(s) {
  const t = (s || "").trim();
  if (t.length >= 2 && t.startsWith('"') && t.endsWith('"')) {
    return t.slice(1, -1).trim();
  }
  return t;
}

function isValidPersistAuthId(authId) {
  if (!authId) return false;
  const upper = authId.toUpperCase();
  if (
    upper === "STEAM_ID_PENDING" ||
    upper === "STEAM_ID_LAN" ||
    upper === "VALVE_ID_PENDING" ||
    upper === "BOT" ||
    upper === "HLTV"
  ) {
    return false;
  }
  return true;
}

/**
 * Cumulative XP required to reach `targetLevel` (1-indexed).
 * Level 1 = 0, Level 2 = 100, Level 3 = 300, Level 4 = 600, ...
 */
function cumulativeXpForLevel(targetLevel) {
  if (targetLevel <= 1) return 0;
  let total = 0;
  for (let lvl = 1; lvl < targetLevel; lvl++) {
    total += baseLevelXp + (lvl - 1) * levelXpStep;
  }
  return total;
}

function calcLevelFromXp(xp) {
  const clampedXp = Math.max(0, Math.floor(xp));
  let level = 1;
  let needed = baseLevelXp;
  while (clampedXp >= needed && level < 1000) {
    level += 1;
    needed += baseLevelXp + (level - 1) * levelXpStep;
  }
  return level;
}

function loadEconomyConfig() {
  currencyName = String(cfg.get("economy.currency_name", "Ammo Points"));
  startingCredits = Math.max(0, Math.floor(Number(cfg.get("economy.starting_credits", 20))));
  maxCredits = Math.max(0, Math.floor(Number(cfg.get("economy.max_credits", 100000))));
  saveEnabled = Boolean(cfg.get("economy.save_enabled", true));
  notifyRewards = Boolean(cfg.get("economy.notify_rewards", true));

  damageThreshold = Math.max(
    0,
    Number(cfg.get("economy.rewards.damage_threshold", cfg.get("economy.damage_threshold", 500)))
  );
  rewardDamage = Math.max(
    0,
    Math.floor(Number(cfg.get("economy.rewards.damage_credits", cfg.get("economy.rewards.damage", 2))))
  );
  rewardInfect = Math.max(0, Math.floor(Number(cfg.get("economy.rewards.infect", 4))));
  rewardKill = Math.max(0, Math.floor(Number(cfg.get("economy.rewards.kill", 5))));
  rewardAssist = Math.max(0, Math.floor(Number(cfg.get("economy.rewards.assist", 2))));
  rewardEscape = Math.max(0, Math.floor(Number(cfg.get("economy.rewards.escape", 15))));
  rewardSurvive = Math.max(0, Math.floor(Number(cfg.get("economy.rewards.survive", 10))));
  rewardTrigger = Math.max(0, Math.floor(Number(cfg.get("economy.rewards.trigger", 3))));
  rewardBossKill = Math.max(0, Math.floor(Number(cfg.get("economy.rewards.boss_kill", 25))));

  xpDamageThreshold = Math.max(0, Number(cfg.get("economy.xp.damage_threshold", 250)));
  xpDamage = Math.max(0, Math.floor(Number(cfg.get("economy.xp.damage_xp", 5))));
  xpInfect = Math.max(0, Math.floor(Number(cfg.get("economy.xp.infect", 15))));
  xpKill = Math.max(0, Math.floor(Number(cfg.get("economy.xp.kill", 20))));
  xpEscape = Math.max(0, Math.floor(Number(cfg.get("economy.xp.escape", 30))));
  xpSurvive = Math.max(0, Math.floor(Number(cfg.get("economy.xp.survive", 15))));
  xpTrigger = Math.max(0, Math.floor(Number(cfg.get("economy.xp.trigger", 10))));
  xpBossKill = Math.max(0, Math.floor(Number(cfg.get("economy.xp.boss_kill", 40))));
  baseLevelXp = Math.max(10, Math.floor(Number(cfg.get("economy.xp.base_level_xp", 100))));
  levelXpStep = Math.max(0, Math.floor(Number(cfg.get("economy.xp.level_xp_step", 100))));

  for (const rec of records.values()) {
    rec.level = calcLevelFromXp(rec.xp);
  }
}

function ensureRecord(id) {
  let rec = records.get(id);
  if (rec) return rec;

  const p = reze.players.byId(id);
  const isBot = !p || p.bot || p.hltv;
  const authId = p && !isBot ? p.authId || "" : "";

  rec = {
    credits: startingCredits,
    xp: 0,
    level: 1,
    loaded: false,
    dirty: false,
    isBot,
    authId,
    dmgPool: 0,
    xpDmgPool: 0,
    lastTriggerReward: 0,
  };
  records.set(id, rec);

  if (!isBot && saveEnabled && isValidPersistAuthId(authId)) {
    const saved = reze.storage.load(STORAGE_NS, authId);
    if (saved && typeof saved === "object") {
      if (typeof saved.credits === "number" && Number.isFinite(saved.credits)) {
        rec.credits = Math.max(0, Math.min(maxCredits, Math.floor(saved.credits)));
      }
      if (typeof saved.xp === "number" && Number.isFinite(saved.xp)) {
        rec.xp = Math.max(0, Math.floor(saved.xp));
        rec.level = calcLevelFromXp(rec.xp);
      }
    }
  }
  rec.loaded = true;
  return rec;
}

function savePlayer(id) {
  const rec = records.get(id);
  if (!rec || rec.isBot || !rec.loaded || !rec.dirty || !saveEnabled) return false;
  if (!isValidPersistAuthId(rec.authId)) return false;

  const ok = reze.storage.save(STORAGE_NS, rec.authId, {
    credits: rec.credits,
    xp: rec.xp,
    level: rec.level,
  });
  if (ok) {
    rec.dirty = false;
  }
  return ok;
}

function saveAllPlayers() {
  for (const id of records.keys()) {
    savePlayer(id);
  }
}

// ============================================================================
// Public Exported API
// ============================================================================

export function getCurrencyName() {
  return currencyName;
}

export function getCredits(id) {
  if (id < 1 || id > reze.server.maxPlayers) return 0;
  return ensureRecord(id).credits;
}

export function canAfford(id, cost) {
  if (cost <= 0) return true;
  return getCredits(id) >= cost;
}

export function addCredits(id, amount, reason = "api", notify = false) {
  if (id < 1 || id > reze.server.maxPlayers) return 0;
  const rec = ensureRecord(id);
  const ev = {
    playerId: id,
    delta: Math.floor(Number(amount) || 0),
    reason,
    cancelled: false,
    cancel() {
      this.cancelled = true;
    },
  };
  core.emit("credits_change_pre", ev);
  if (ev.cancelled || ev.delta === 0) {
    return rec.credits;
  }

  const oldVal = rec.credits;
  const nextVal = Math.max(0, Math.min(maxCredits, oldVal + ev.delta));
  rec.credits = nextVal;
  if (nextVal !== oldVal) {
    rec.dirty = true;
    core.emit("credits_changed", {
      playerId: id,
      oldAmount: oldVal,
      newAmount: nextVal,
      delta: nextVal - oldVal,
      reason,
    });
  }

  if (notify && notifyRewards && ev.delta > 0) {
    const p = reze.players.byId(id);
    if (p && p.connected && !p.bot) {
      p.chat(`^4[ReZE]^1 +^3${ev.delta} ${currencyName}^1 (${reason}) — Total: ^4${nextVal}^1`);
    }
  }

  return rec.credits;
}

export function takeCredits(id, cost, reason = "purchase") {
  const amt = Math.floor(Number(cost) || 0);
  if (amt <= 0) return true;
  if (!canAfford(id, amt)) return false;

  const rec = ensureRecord(id);
  const oldVal = rec.credits;
  const after = addCredits(id, -amt, reason, false);
  return after === oldVal - amt;
}

export function getXp(id) {
  if (id < 1 || id > reze.server.maxPlayers) return 0;
  return ensureRecord(id).xp;
}

export function getLevel(id) {
  if (id < 1 || id > reze.server.maxPlayers) return 1;
  return ensureRecord(id).level;
}

export function getNextLevelXp(id) {
  const lvl = getLevel(id);
  return cumulativeXpForLevel(lvl + 1);
}

export function addXp(id, amount, reason = "") {
  if (id < 1 || id > reze.server.maxPlayers) return 0;
  const delta = Math.floor(Number(amount) || 0);
  const rec = ensureRecord(id);
  if (delta === 0) return rec.xp;

  const oldLevel = rec.level;
  rec.xp = Math.max(0, rec.xp + delta);
  rec.level = calcLevelFromXp(rec.xp);
  rec.dirty = true;

  if (rec.level > oldLevel) {
    const p = reze.players.byId(id);
    if (p && p.connected && !p.bot) {
      p.chat(
        `^4[ReZE]^1 ^3LEVEL UP!^1 You reached ^4Level ${rec.level}^1! (XP: ${rec.xp}/${getNextLevelXp(id)})`
      );
    }
    core.emit("econ_level_up", {
      playerId: id,
      newLevel: rec.level,
      oldLevel,
      xp: rec.xp,
      reason,
    });
  }

  return rec.xp;
}

function showBalanceChat(player) {
  if (!player || !player.connected) return;
  const cr = getCredits(player.id);
  const lvl = getLevel(player.id);
  const xp = getXp(player.id);
  const nextXp = getNextLevelXp(player.id);
  player.chat(
    `^4[ReZE]^1 ^3${currencyName}^1: ^4${cr}^1  |  ^3Level ${lvl}^1  |  XP: ^4${xp}/${nextXp}^1`
  );
}

export function initEconomy() {
  if (initialized) return;
  initialized = true;

  loadEconomyConfig();

  // Initialize any already-connected players (e.g. after hot-reload)
  for (const p of reze.players.all()) {
    ensureRecord(p.id);
  }

  cfg.onReload(() => {
    loadEconomyConfig();
  });

  reze.on("player_putinserver", (player) => {
    records.delete(player.id);
    ensureRecord(player.id);
  });

  reze.on("player_disconnect", (ev) => {
    savePlayer(ev.playerId);
    records.delete(ev.playerId);
  });

  reze.on("before_reload", () => {
    saveAllPlayers();
  });

  reze.on("map_end", () => {
    saveAllPlayers();
  });

  core.on("round_start", () => {
    for (const rec of records.values()) {
      rec.dmgPool = 0;
      rec.xpDmgPool = 0;
    }
  });

  // Damage milestone rewards (Credits + XP)
  core.on("damage_dealt", (ev) => {
    const attackerId = ev.attacker ?? ev.attackerId ?? 0;
    const damage = Number(ev.damage || 0);
    if (!attackerId || damage <= 0) return;
    const rec = ensureRecord(attackerId);

    if (damageThreshold > 0 && rewardDamage > 0) {
      rec.dmgPool += damage;
      const steps = Math.floor(rec.dmgPool / damageThreshold);
      if (steps > 0) {
        rec.dmgPool -= steps * damageThreshold;
        addCredits(attackerId, steps * rewardDamage, "damage", false);
      }
    }

    if (xpDamageThreshold > 0 && xpDamage > 0) {
      rec.xpDmgPool += damage;
      const xpSteps = Math.floor(rec.xpDmgPool / xpDamageThreshold);
      if (xpSteps > 0) {
        rec.xpDmgPool -= xpSteps * xpDamageThreshold;
        addXp(attackerId, xpSteps * xpDamage, "damage");
      }
    }
  });

  // Assist rewards
  core.on("assist", (ev) => {
    const assisterId = ev.assister ?? ev.assisterId ?? 0;
    if (!assisterId) return;
    if (rewardAssist > 0) addCredits(assisterId, rewardAssist, "assist", true);
    if (xpDamage > 0) addXp(assisterId, xpDamage, "assist");
  });

  // Infection rewards
  core.on("infect_post", (ev) => {
    const attackerId = ev.attacker ?? ev.attackerId ?? 0;
    const victimId = ev.victim ?? ev.victimId ?? 0;
    if (!attackerId || attackerId === victimId) return;
    if (rewardInfect > 0) addCredits(attackerId, rewardInfect, "infect", true);
    if (xpInfect > 0) addXp(attackerId, xpInfect, "infect");
  });

  // Kill rewards
  core.on("player_killed_post", (ev) => {
    const attackerId = ev.attacker ?? ev.attackerId ?? 0;
    const victimId = ev.victim ?? ev.victimId ?? 0;
    if (!attackerId || attackerId === victimId) return;
    if (rewardKill > 0) addCredits(attackerId, rewardKill, "kill", true);
    if (xpKill > 0) addXp(attackerId, xpKill, "kill");
  });

  // Trigger activation rewards (debounced per player)
  core.on("trigger_activated", (ev) => {
    const activatorId = ev.activatorId ?? ev.activator ?? 0;
    const reward = Number(ev.reward || 0);
    if (!activatorId) return;
    const rec = ensureRecord(activatorId);
    const now = reze.server.gameTime;
    if (now - rec.lastTriggerReward < 5.0) return;
    rec.lastTriggerReward = now;

    const cr = reward > 0 ? reward : rewardTrigger;
    if (cr > 0) addCredits(activatorId, cr, "trigger", true);
    if (xpTrigger > 0) addXp(activatorId, xpTrigger, "trigger");
  });

  // Boss kill rewards
  core.on("boss_killed", (ev) => {
    const killerId = ev.killerId ?? ev.killer ?? 0;
    if (killerId > 0) {
      if (rewardBossKill > 0) addCredits(killerId, rewardBossKill, "boss_kill", true);
      if (xpBossKill > 0) addXp(killerId, xpBossKill, "boss_kill");
    }
  });

  // Round end survival / escape rewards + save
  core.on("round_end", (ev) => {
    const reason = ev.reason;
    const isEscape = reason === core.WinReason.HUMANS_ESCAPED || reason === "humans_escaped";
    const isSurvive =
      reason === core.WinReason.HUMANS_SURVIVED ||
      reason === core.WinReason.HUMANS_ELIMINATED_ZM ||
      reason === "humans_survived" ||
      reason === "humans_eliminated_zm";

    if (isEscape || isSurvive) {
      for (const p of reze.players.alive()) {
        if (!core.isHuman(p.id)) continue;
        if (isEscape) {
          if (rewardEscape > 0) addCredits(p.id, rewardEscape, "escape", true);
          if (xpEscape > 0) addXp(p.id, xpEscape, "escape");
        } else {
          if (rewardSurvive > 0) addCredits(p.id, rewardSurvive, "survive", true);
          if (xpSurvive > 0) addXp(p.id, xpSurvive, "survive");
        }
      }
    }

    saveAllPlayers();
  });

  // Chat & console commands
  reze.on("client_command", (ev) => {
    const cmd = (ev.command || "").toLowerCase();
    if (cmd === "reze_credits") {
      showBalanceChat(ev.player);
      ev.cancel();
      return;
    }

    if (cmd === "say" || cmd === "say_team") {
      const text = stripQuotes(ev.args || "").toLowerCase();
      if (
        text === "/credits" ||
        text === "!credits" ||
        text === "/ammo" ||
        text === "!ammo" ||
        text === "/ap" ||
        text === "!ap" ||
        text === "/xp" ||
        text === "!xp" ||
        text === "/level" ||
        text === "!level" ||
        text === "/lvl" ||
        text === "!lvl" ||
        text === "/money" ||
        text === "/bal"
      ) {
        showBalanceChat(ev.player);
        ev.cancel();
      }
    }
  });
}

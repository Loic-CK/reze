/**
 * ReZE Native — Economy (Ammo Points) & Progressive XP/Leveling (`modules/economy.js`)
 *
 * Native implementation:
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
import * as profiles from "./profiles.js";

let storageNs = "reze_economy"; // economy.vault_name (AMXX reze_economy.sma:160)

let initialized = false;

// Cached economy config
let currencyName = "Ammo Points";
let startingCredits = 25; // AMXX default (reze_economy.sma:162)
let maxCredits = 100000;
let saveEnabled = true;
let notifyRewards = true;

// Credit reward config (AMXX defaults, reze_economy.sma:168-175)
let damageThreshold = 500;
let rewardDamage = 2;
let rewardInfect = 5;
let rewardKill = 8;
let rewardAssist = 3;
let rewardEscape = 15;
let rewardSurvive = 10;
let rewardTrigger = 5;
let rewardBossKill = 25;

// AMXX GetCreditReasonLabel mapping (reze_economy.sma:724-742)
const CREDIT_REASON_LABELS = {
  damage: "Damage",
  infect: "Infection",
  kill: "Kill",
  assist: "Assist",
  escape: "Escape",
  trigger: "Trigger",
  survive: "Survival",
  purchase: "Purchase",
  admin: "Admin",
  boss_kill: "Kill",
  api: "Bonus",
};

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
  storageNs = String(cfg.get("economy.vault_name", "reze_economy")) || "reze_economy";
  startingCredits = Math.max(0, Math.floor(Number(cfg.get("economy.starting_credits", 25))));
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
  rewardInfect = Math.max(0, Math.floor(Number(cfg.get("economy.rewards.infect", 5))));
  rewardKill = Math.max(0, Math.floor(Number(cfg.get("economy.rewards.kill", 8))));
  rewardAssist = Math.max(0, Math.floor(Number(cfg.get("economy.rewards.assist", 3))));
  rewardEscape = Math.max(0, Math.floor(Number(cfg.get("economy.rewards.escape", 15))));
  rewardSurvive = Math.max(0, Math.floor(Number(cfg.get("economy.rewards.survive", 10))));
  rewardTrigger = Math.max(0, Math.floor(Number(cfg.get("economy.rewards.trigger", 5))));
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

function isValidSlotId(id) {
  return Number.isInteger(id) && id >= 1 && id <= reze.server.maxPlayers;
}

function resolveSlotId(primary, fallback = 0) {
  const pick = (v) => {
    if (typeof v === "number") return Number.isInteger(v) ? v : 0;
    if (v && typeof v === "object" && typeof v.id === "number") {
      return Number.isInteger(v.id) ? v.id : 0;
    }
    return 0;
  };
  return pick(primary) || pick(fallback) || 0;
}

function ensureRecord(id) {
  if (!isValidSlotId(id)) return null;
  let rec = records.get(id);
  if (rec) return rec;

  const p = reze.players.byId(id);
  if (!p || !p.connected) return null;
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
    // Pluggable storage: AMXX reze_fw_econ_load_pre (reze_economy.sma:335) — cancel to override
    const loadEv = {
      playerId: id,
      authId,
      credits: null,
      xp: null,
      cancelled: false,
      cancel() {
        this.cancelled = true;
      },
    };
    core.emit("econ_load_pre", loadEv);
    if (loadEv.cancelled && typeof loadEv.credits === "number") {
      rec.credits = Math.max(0, Math.min(maxCredits, Math.floor(loadEv.credits)));
      if (typeof loadEv.xp === "number" && Number.isFinite(loadEv.xp)) {
        rec.xp = Math.max(0, Math.floor(loadEv.xp));
        rec.level = calcLevelFromXp(rec.xp);
      }
    } else if (!loadEv.cancelled) {
      const saved = reze.storage.load(storageNs, authId);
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
  }
  rec.loaded = true;
  return rec;
}

function savePlayer(id) {
  if (!isValidSlotId(id)) return false;
  const rec = records.get(id);
  if (!rec || rec.isBot || !rec.loaded || !rec.dirty || !saveEnabled) return false;
  if (!isValidPersistAuthId(rec.authId)) return false;

  // Pluggable storage: AMXX reze_fw_econ_save_pre (reze_economy.sma:372-375) — cancel to override
  const saveEv = {
    playerId: id,
    authId: rec.authId,
    credits: rec.credits,
    xp: rec.xp,
    level: rec.level,
    cancelled: false,
    cancel() {
      this.cancelled = true;
    },
  };
  core.emit("econ_save_pre", saveEv);

  let ok = true;
  if (saveEv.cancelled) {
    ok = true; // an external storage backend handled it
  } else {
    ok = reze.storage.save(storageNs, rec.authId, {
      credits: saveEv.credits,
      xp: saveEv.xp,
      level: saveEv.level,
    });
  }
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
  if (!isValidSlotId(id)) return 0;
  const rec = ensureRecord(id);
  if (!rec) return 0;
  return rec.credits;
}

export function canAfford(id, cost) {
  // AMXX CanAffordInternal (reze_economy.sma:788-797): cost < 0 -> false, cost == 0 -> true
  if (!isValidSlotId(id) || cost < 0) return false;
  if (cost === 0) return true;
  return getCredits(id) >= cost;
}

export function addCredits(id, amount, reason = "api", notify = false) {
  if (!isValidSlotId(id)) return 0;
  const rec = ensureRecord(id);
  if (!rec) return 0;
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
  const appliedDelta = nextVal - oldVal;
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

  // AMXX notifies BOTH signs with mapped reason labels (reze_economy.sma:670-687)
  if (notify && notifyRewards && appliedDelta !== 0) {
    const p = reze.players.byId(id);
    if (p && p.connected && !p.bot) {
      const label = CREDIT_REASON_LABELS[reason] || "Bonus";
      if (appliedDelta > 0) {
        p.chat(`^4[ReZE]^1 +^4${appliedDelta}^1 ${currencyName} (${label}) | Balance: ^4${nextVal}^1`);
      } else {
        p.chat(`^4[ReZE]^1 ^3${appliedDelta}^1 ${currencyName} (${label}) | Balance: ^4${nextVal}^1`);
      }
    }
  }

  return rec.credits;
}

export function takeCredits(id, cost, reason = "purchase") {
  const amt = Math.floor(Number(cost) || 0);
  if (amt < 0) return false; // AMXX TakeCreditsInternal (reze_economy.sma:690-693)
  if (amt === 0) return true;
  if (!canAfford(id, amt)) return false;

  const rec = ensureRecord(id);
  const oldVal = rec.credits;
  const after = addCredits(id, -amt, reason, false);
  return after === oldVal - amt;
}

// AMXX reze_econ_set_credits / reze_econ_is_loaded / reze_econ_save_player / reze_econ_save_all
export function setCredits(id, amount, reason = "admin") {
  if (!isValidSlotId(id)) return false;
  const rec = ensureRecord(id);
  if (!rec) return false;
  const nextVal = Math.max(0, Math.min(maxCredits, Math.floor(Number(amount) || 0)));
  const oldVal = rec.credits;
  if (nextVal === oldVal) return true;
  rec.credits = nextVal;
  rec.dirty = true;
  rec.loaded = true;
  core.emit("credits_changed", {
    playerId: id,
    oldAmount: oldVal,
    newAmount: nextVal,
    delta: nextVal - oldVal,
    reason,
  });
  return true;
}

export function isLoaded(id) {
  const rec = records.get(id);
  return Boolean(rec && rec.loaded);
}

export { savePlayer, saveAllPlayers };

/**
 * Drop the in-memory record and re-load it from the active storage backend
 * (used when `/login` re-binds a player slot to a different profile, so
 * credits/xp/level immediately reflect the newly bound profile).
 * Per-round pools (dmgPool/xpDmgPool/trigger throttle) are preserved.
 */
export function reloadPlayerFromStorage(id) {
  if (!isValidSlotId(id)) return false;
  const prev = records.get(id);
  const dmgPool = prev ? prev.dmgPool : 0;
  const xpDmgPool = prev ? prev.xpDmgPool : 0;
  const lastTriggerReward = prev ? prev.lastTriggerReward : 0;
  records.delete(id);
  const rec = ensureRecord(id);
  if (!rec) return false;
  rec.dmgPool = dmgPool;
  rec.xpDmgPool = xpDmgPool;
  rec.lastTriggerReward = lastTriggerReward;
  return true;
}

export function getXp(id) {
  if (!isValidSlotId(id)) return 0;
  const rec = ensureRecord(id);
  if (!rec) return 0;
  return rec.xp;
}

export function getLevel(id) {
  if (!isValidSlotId(id)) return 1;
  const rec = ensureRecord(id);
  if (!rec) return 1;
  return rec.level;
}

export function getNextLevelXp(id) {
  const lvl = getLevel(id);
  return cumulativeXpForLevel(lvl + 1);
}

export function addXp(id, amount, reason = "") {
  if (!isValidSlotId(id)) return 0;
  const delta = Math.floor(Number(amount) || 0);
  const rec = ensureRecord(id);
  if (!rec) return 0;

  // Pluggable XP hook: cancellable + modifiable delta (listeners may rewrite ev.delta)
  const xpEv = {
    playerId: id,
    delta,
    reason,
    cancelled: false,
    cancel() {
      this.cancelled = true;
    },
  };
  core.emit("xp_change_pre", xpEv);
  if (xpEv.cancelled) return rec.xp;
  const finalDelta = Math.floor(Number(xpEv.delta) || 0);
  if (finalDelta === 0) return rec.xp;

  const oldLevel = rec.level;
  rec.xp = Math.max(0, rec.xp + finalDelta);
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
    // Persist immediately so level-ups are never lost on crash
    savePlayer(id);
  }

  // Admin XP grants persist right away even when no level-up occurred
  if (reason === "admin") savePlayer(id);

  return rec.xp;
}

/**
 * Admin/backend helper: force a player's level (and matching XP) directly.
 * Emits `econ_level_up` on increase, persists immediately and notifies the
 * player in chat when connected.
 */
export function setLevel(id, targetLevel, reason = "admin") {
  if (!isValidSlotId(id)) return { ok: false, reason: "invalid_slot" };
  const rec = ensureRecord(id);
  if (!rec) return { ok: false, reason: "invalid_slot" };
  const lvl = Math.max(1, Math.min(1000, Math.floor(Number(targetLevel) || 1)));
  const oldLevel = rec.level;
  rec.xp = cumulativeXpForLevel(lvl);
  rec.level = lvl;
  rec.dirty = true;
  rec.loaded = true;
  if (rec.level > oldLevel) {
    core.emit("econ_level_up", {
      playerId: id,
      newLevel: rec.level,
      oldLevel,
      xp: rec.xp,
      reason,
    });
  }
  savePlayer(id);
  const p = reze.players.byId(id);
  if (p && p.connected && !p.bot) {
    p.chat(`^4[ReZE]^1 Level set to ^4${rec.level}^1 (XP: ${rec.xp}).`);
  }
  return { ok: true, level: rec.level, xp: rec.xp };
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

  // Profile storage hooks (econ_load_pre / econ_save_pre) must be registered
  // before any ensureRecord() call below so they win over reze.storage.
  profiles.initProfiles();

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
      rec.lastTriggerReward = 0; // AMXX resets trigger throttle per round (reze_economy.sma:413)
    }
  });

  // Damage milestone rewards (Credits + XP)
  core.on("damage_dealt", (ev) => {
    const attackerId = resolveSlotId(ev.attackerId, ev.attacker);
    const damage = Number(ev.damage || 0);
    if (!isValidSlotId(attackerId) || damage <= 0) return;
    const rec = ensureRecord(attackerId);
    if (!rec) return;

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

  // Assist rewards — AMXX grants CREDITS ONLY, no XP (reze_economy.sma:500-507)
  core.on("assist", (ev) => {
    const assisterId = resolveSlotId(ev.assisterId, ev.assister);
    if (!isValidSlotId(assisterId)) return;
    if (rewardAssist > 0) addCredits(assisterId, rewardAssist, "assist", true);
  });

  // Infection rewards — only CLAW & GRENADE infections pay (reze_economy.sma:459)
  core.on("infect_post", (ev) => {
    const reason = ev.reason ?? 0;
    if (reason !== core.InfectReason.CLAW && reason !== core.InfectReason.GRENADE) return;
    const attackerId = resolveSlotId(ev.attackerId, ev.attacker);
    const victimId = resolveSlotId(ev.victimId, ev.victim);
    if (!isValidSlotId(attackerId) || attackerId === victimId) return;
    if (rewardInfect > 0) addCredits(attackerId, rewardInfect, "infect", true);
    if (xpInfect > 0) addXp(attackerId, xpInfect, "infect");
  });

  // Kill rewards — AMXX requires ACTIVE state + different teams (reze_economy.sma:475-488)
  core.on("player_killed_post", (ev) => {
    if (core.getState() !== core.State.ACTIVE) return;
    const attackerId = resolveSlotId(ev.attackerId, ev.attacker);
    const victimId = resolveSlotId(ev.victimId, ev.victim);
    if (!isValidSlotId(attackerId) || attackerId === victimId) return;
    const attTeam = core.getTeam(attackerId);
    const vicTeam = core.getTeam(victimId);
    if (attTeam === core.Team.NONE || attTeam === vicTeam) return;
    if (rewardKill > 0) addCredits(attackerId, rewardKill, "kill", true);
    if (xpKill > 0) addXp(attackerId, xpKill, "kill");
  });

  // Trigger activation rewards — AMXX: ent > 0, activator alive, 2.0s throttle,
  // flat rewardTrigger STACKED with any rule reward (reze_economy.sma:510-533 + reze_director.sma:1002)
  core.on("trigger_activated", (ev) => {
    if (rewardTrigger <= 0 && xpTrigger <= 0) return;
    if (!(ev.entityId > 0)) return;
    const activatorId = resolveSlotId(ev.activatorId, ev.activator);
    if (!isValidSlotId(activatorId)) return;
    const ap = reze.players.byId(activatorId);
    if (!ap || !ap.connected || !ap.alive) return;
    const rec = ensureRecord(activatorId);
    if (!rec) return;
    const now = reze.server.gameTime;
    if (now - rec.lastTriggerReward < 2.0) return;
    rec.lastTriggerReward = now;

    const ruleReward = Number(ev.reward || 0);
    const cr = rewardTrigger + ruleReward;
    if (cr > 0) addCredits(activatorId, cr, "trigger", true);
    if (xpTrigger > 0) addXp(activatorId, xpTrigger, "trigger");
  });

  // Boss kill rewards
  core.on("boss_killed", (ev) => {
    const killerId = resolveSlotId(ev.killerId, ev.killer);
    if (isValidSlotId(killerId)) {
      if (rewardBossKill > 0) addCredits(killerId, rewardBossKill, "boss_kill", true);
      if (xpBossKill > 0) addXp(killerId, xpBossKill, "boss_kill");
    }
  });

  // Round end survival / escape rewards + save
  // AMXX: escape pays only on HUMANS_ESCAPED, survive only on HUMANS_SURVIVED (reze_economy.sma:553-568)
  core.on("round_end", (ev) => {
    const reason = ev.reason;
    const isEscape = reason === core.WinReason.HUMANS_ESCAPED || reason === "humans_escaped";
    const isSurvive = reason === core.WinReason.HUMANS_SURVIVED || reason === "humans_survived";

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
        text === "!money" ||
        text === "/bal" ||
        text === "!bal"
      ) {
        showBalanceChat(ev.player);
        ev.cancel();
      }
    }
  });
}

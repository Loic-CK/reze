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
import { createSubscriptions } from "../core/lifecycle.js";
import * as reze from "reze";
import * as cfg from "../core/config.js";
import * as core from "../core/engine.js";
import * as i18n from "../core/i18n.js";
import { registerEconomyListeners } from "./economy/listeners.js";
import {
  CREDIT_REASON_LABELS,
  calcLevelFromXp as calculateLevelFromXp,
  cumulativeXpForLevel as cumulativeXpForTarget,
  isValidPersistAuthId,
  resolveSlotId,
} from "./economy/model.js";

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

/**
 * Cumulative XP required to reach `targetLevel` (1-indexed).
 * Level 1 = 0, Level 2 = 100, Level 3 = 300, Level 4 = 600, ...
 */
function cumulativeXpForLevel(targetLevel) {
  return cumulativeXpForTarget(targetLevel, baseLevelXp, levelXpStep);
}

function calcLevelFromXp(xp) {
  return calculateLevelFromXp(xp, baseLevelXp, levelXpStep);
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

  if (!isBot && saveEnabled) {
    // Pluggable storage: AMXX reze_fw_econ_load_pre (reze_economy.sma:335) — cancel to override.
    // Emitted for every connected non-bot/non-HLTV player so profile-backed LAN
    // accounts (authId not persistable) still load their economy via the hook.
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
    } else if (!loadEv.cancelled && isValidPersistAuthId(authId)) {
      // Legacy reze.storage fallback: only for persistable Steam/VALVE identities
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

  // Pluggable storage: AMXX reze_fw_econ_save_pre (reze_economy.sma:372-375) — cancel to override.
  // Emitted for every loaded non-bot record so profile-backed LAN accounts
  // (authId not persistable) still persist their economy via the hook.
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
  } else if (isValidPersistAuthId(rec.authId)) {
    // Legacy reze.storage fallback: only for persistable Steam/VALVE identities
    ok = reze.storage.save(storageNs, rec.authId, {
      credits: saveEv.credits,
      xp: saveEv.xp,
      level: saveEv.level,
    });
  } else {
    ok = false; // no persistable identity and no backend claimed the save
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

/**
 * Return the configured display name for the currency.
 */
export function getCurrencyName() {
  return currencyName;
}

/**
 * Return the slot's current credit balance, loading persistent state on first
 * access. Invalid or disconnected slots return zero.
 */
export function getCredits(id) {
  if (!isValidSlotId(id)) return 0;
  const rec = ensureRecord(id);
  if (!rec) return 0;
  return rec.credits;
}

/**
 * Test whether a valid slot can pay `cost`. Negative costs are rejected, while
 * a zero cost succeeds even before a player record is loaded.
 */
export function canAfford(id, cost) {
  // AMXX CanAffordInternal (reze_economy.sma:788-797): cost < 0 -> false, cost == 0 -> true
  if (!isValidSlotId(id) || cost < 0) return false;
  if (cost === 0) return true;
  return getCredits(id) >= cost;
}

/**
 * Apply a signed integer credit delta through the cancellable
 * `credits_change_pre` hook, clamp it to configured bounds, and emit
 * `credits_changed`. Optionally notify a connected non-bot.
 * @returns The resulting balance, or zero for an invalid slot.
 */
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
  const finalDelta = Math.floor(Number(ev.delta) || 0);
  if (ev.cancelled || finalDelta === 0) {
    return rec.credits;
  }

  const oldVal = rec.credits;
  const nextVal = Math.max(0, Math.min(maxCredits, oldVal + finalDelta));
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
      const rKey = `economy.reason_${reason}`;
      const locReason = i18n.t(id, rKey);
      const label = locReason !== rKey ? locReason : CREDIT_REASON_LABELS[reason] || i18n.t(id, "economy.reason_bonus");
      if (appliedDelta > 0) {
        p.chat(
          i18n.t(id, "economy.credits_plus", {
            delta: appliedDelta,
            currency: currencyName,
            reason: label,
            balance: nextVal,
          })
        );
      } else {
        p.chat(
          i18n.t(id, "economy.credits_minus", {
            delta: appliedDelta,
            currency: currencyName,
            reason: label,
            balance: nextVal,
          })
        );
      }
    }
  }

  return rec.credits;
}

/**
 * Atomically spend a non-negative integer cost when affordable.
 * Returns `false` if validation, affordability, or the credit hook rejects it.
 */
export function takeCredits(id, cost, reason = "purchase") {
  const raw = Number(cost);
  if (!Number.isFinite(raw) || raw < 0) return false; // reject non-finite or negative costs
  const amt = Math.floor(raw);
  if (amt === 0) return true;
  if (!canAfford(id, amt)) return false;

  const rec = ensureRecord(id);
  const oldVal = rec.credits;
  const after = addCredits(id, -amt, reason, false);
  // `credits_change_pre` may cancel or discount/modify the delta. Any balance
  // decrease means the deduction actually applied (even when discounted), so
  // report success; only a cancelled/zeroed hook leaves credits untouched.
  return after < oldVal;
}

// AMXX reze_econ_set_credits / reze_econ_is_loaded / reze_econ_save_player / reze_econ_save_all
/**
 * Force a slot's balance to an integer within configured bounds and mark it
 * dirty. Emits `credits_changed` on actual changes and returns success.
 */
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

/**
 * Return whether a runtime economy record exists and has completed loading.
 */
export function isLoaded(id) {
  const rec = records.get(id);
  return Boolean(rec && rec.loaded);
}

/**
 * `savePlayer(id)` saves one dirty, persistable record and returns success;
 * `saveAllPlayers()` attempts each currently loaded dirty player record.
 */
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

/**
 * Return a slot's XP, loading persistent state on first access. Invalid slots
 * return zero.
 */
export function getXp(id) {
  if (!isValidSlotId(id)) return 0;
  const rec = ensureRecord(id);
  if (!rec) return 0;
  return rec.xp;
}

/**
 * Return a slot's derived level, loading persistent state on first access.
 * Invalid slots return level 1.
 */
export function getLevel(id) {
  if (!isValidSlotId(id)) return 1;
  const rec = ensureRecord(id);
  if (!rec) return 1;
  return rec.level;
}

/**
 * Return the cumulative XP threshold required for the slot's next level.
 */
export function getNextLevelXp(id) {
  const lvl = getLevel(id);
  return cumulativeXpForLevel(lvl + 1);
}

/**
 * Apply an integer signed XP delta through the cancellable, modifiable
 * `xp_change_pre` hook. Level-ups are emitted and persisted immediately.
 * Optionally notify a connected non-bot in chat.
 * @returns The resulting XP, or zero for an invalid slot.
 */
export function addXp(id, amount, reason = "api", notify = false) {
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

  const oldXp = rec.xp;
  const oldLevel = rec.level;
  rec.xp = Math.max(0, rec.xp + finalDelta);
  const appliedDelta = rec.xp - oldXp;
  rec.level = calcLevelFromXp(rec.xp);
  rec.dirty = true;

  if (notify && notifyRewards && appliedDelta !== 0) {
    const p = reze.players.byId(id);
    if (p && p.connected && !p.bot) {
      const rKey = `economy.reason_${reason}`;
      const locReason = i18n.t(id, rKey);
      const label = locReason !== rKey ? locReason : CREDIT_REASON_LABELS[reason] || i18n.t(id, "economy.reason_bonus");
      if (appliedDelta > 0) {
        p.chat(
          i18n.t(id, "economy.xp_plus", {
            delta: appliedDelta,
            reason: label,
            xp: rec.xp,
            nextXp: getNextLevelXp(id),
          })
        );
      } else {
        p.chat(
          i18n.t(id, "economy.xp_minus", {
            delta: appliedDelta,
            reason: label,
            xp: rec.xp,
            nextXp: getNextLevelXp(id),
          })
        );
      }
    }
  }

  if (rec.level > oldLevel) {
    const p = reze.players.byId(id);
    if (p && p.connected && !p.bot) {
      p.chat(
        i18n.t(id, "economy.level_up_chat", {
          level: rec.level,
          xp: rec.xp,
          nextXp: getNextLevelXp(id),
        })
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
 * Force non-negative XP, recompute the level, and persist immediately on a
 * level increase. Returns whether the player record was accepted.
 */
export function setXp(id, targetXp, reason = "api") {
  if (!isValidSlotId(id)) return false;
  const rec = ensureRecord(id);
  if (!rec) return false;
  const oldLevel = rec.level;
  rec.xp = Math.max(0, Math.floor(Number(targetXp) || 0));
  rec.level = calcLevelFromXp(rec.xp);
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
    savePlayer(id);
  }
  return true;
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
    p.chat(i18n.t(id, "economy.level_set", { level: rec.level, xp: rec.xp }));
  }
  return { ok: true, level: rec.level, xp: rec.xp };
}

const { track, drain } = createSubscriptions();

export function cleanupEconomy() {
  drain();
  initialized = false;
  saveAllPlayers();
  records.clear();
}

// Profile bindings are restored after init has already hydrated connected slots.
export function restoreEconomy() {
  if (!saveEnabled) return;
  for (const p of reze.players.all()) {
    if (p.connected && !p.bot && !p.hltv && !records.get(p.id)?.dirty) {
      reloadPlayerFromStorage(p.id);
    }
  }
}

/**
 * Load config, hydrate connected slots, and register all economy event and
 * command listeners. The lifecycle dependency on profiles is owned by main.
 * Repeated calls are no-ops.
 */
export function initEconomy() {
  if (initialized) return;
  drain();
  initialized = true;

  loadEconomyConfig();

  // Initialize any already-connected players (e.g. after hot-reload)
  for (const p of reze.players.all()) {
    ensureRecord(p.id);
  }

  registerEconomyListeners({
    track,
    reze,
    cfg,
    core,
    records,
    getConfig: () => ({
      currencyName,
      damageThreshold,
      rewardDamage,
      rewardInfect,
      rewardKill,
      rewardAssist,
      rewardEscape,
      rewardSurvive,
      rewardTrigger,
      rewardBossKill,
      xpDamageThreshold,
      xpDamage,
      xpInfect,
      xpKill,
      xpEscape,
      xpSurvive,
      xpTrigger,
      xpBossKill,
    }),
    loadEconomyConfig,
    ensureRecord,
    isValidSlotId,
    resolveSlotId,
    savePlayer,
    saveAllPlayers,
    addCredits,
    addXp,
    getCredits,
    getLevel,
    getXp,
    getNextLevelXp,
  });
}

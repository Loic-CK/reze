import * as reze from "reze";
import * as core from "../../core/engine.js";
import { state } from "./state.js";
import {
  CANONICAL_STATS,
  MAX_SLOTS,
  ModOp,
  clampStatValue,
  getClassBaseStat,
  getDefaultBaseStat,
  isValidPlayerId,
  normalizeOp,
  normalizeStat,
} from "./shared.js";

const MAX_MODIFIERS_PER_PLAYER = 32;
const STAT_EPSILON = 0.0001;

function pushStatToEngine(id, stat, val) {
  const p = reze.players.byId(id);
  if (!p || !p.alive) return;

  if (stat === "speed") {
    if (!core.isCountdownHold()) {
      p.resetMaxSpeed();
    }
  } else if (stat === "gravity") {
    p.gravity = val;
  } else if (stat === "max_health") {
    p.maxHealth = val;
  }
}

export function recomputeSingleStat(id, stat, notify = true) {
  const cls = state.playerClassId[id] >= 0 ? state.classList[state.playerClassId[id]] : null;
  const base = getClassBaseStat(cls, stat);
  const mods = state.playerModifiers[id];

  let eff = base;
  if (mods.length > 0) {
    let hasOverride = false;
    let bestPrio = -2147483648;
    let overrideVal = 0.0;
    let addSum = 0.0;
    let mulProd = 1.0;

    for (let i = 0; i < mods.length; i++) {
      const m = mods[i];
      if (m.stat !== stat) continue;
      if (m.op === ModOp.ADD) {
        addSum += m.value;
      } else if (m.op === ModOp.MUL) {
        mulProd *= m.value;
      } else if (m.op === ModOp.OVERRIDE) {
        if (!hasOverride || m.priority >= bestPrio) {
          hasOverride = true;
          bestPrio = m.priority;
          overrideVal = m.value;
        }
      }
    }

    eff = hasOverride ? overrideVal : (base + addSum) * mulProd;
  }

  eff = clampStatValue(stat, eff);
  const prev = state.effectiveStats[id][stat];
  state.effectiveStats[id][stat] = eff;

  pushStatToEngine(id, stat, eff);

  if (notify && Math.abs(eff - prev) > STAT_EPSILON) {
    core.emit("stat_changed", { id, stat, value: eff, previous: prev });
  }
}

export function recomputeStats(id, notify = true) {
  if (!isValidPlayerId(id)) return;
  for (const stat of CANONICAL_STATS) {
    recomputeSingleStat(id, stat, notify);
  }
}

export function addModifier(id, stat, sourceKey, op, value, duration = 0.0, priority = 0) {
  if (!isValidPlayerId(id)) return false;
  const normStat = normalizeStat(stat);
  const normOp = normalizeOp(op);
  const key = String(sourceKey || "").trim();
  const numVal = Number(value);
  const dur = Number(duration) || 0.0;
  const prio = Number(priority) || 0;

  if (!normStat || !normOp || !key || !Number.isFinite(numVal)) return false;

  const mods = state.playerModifiers[id];
  const expireTime = dur > 0.0 ? reze.server.gameTime + dur : 0.0;

  for (let i = 0; i < mods.length; i++) {
    if (mods[i].stat === normStat && mods[i].sourceKey === key) {
      mods[i].op = normOp;
      mods[i].value = numVal;
      mods[i].expireTime = expireTime;
      mods[i].priority = prio;
      recomputeSingleStat(id, normStat, true);
      return true;
    }
  }

  if (mods.length >= MAX_MODIFIERS_PER_PLAYER) {
    reze.server.log(
      `[ReZE Classes] WARNING: Modifier pool full (${MAX_MODIFIERS_PER_PLAYER}) on player ${id} for '${key}'.`
    );
    return false;
  }

  mods.push({
    stat: normStat,
    sourceKey: key,
    op: normOp,
    value: numVal,
    expireTime,
    priority: prio,
  });

  recomputeSingleStat(id, normStat, true);
  return true;
}

export function removeModifier(id, stat, sourceKey) {
  if (!isValidPlayerId(id)) return false;
  const normStat = normalizeStat(stat);
  const key = String(sourceKey || "").trim();
  if (!normStat || !key) return false;

  const mods = state.playerModifiers[id];
  for (let i = 0; i < mods.length; i++) {
    if (mods[i].stat === normStat && mods[i].sourceKey === key) {
      mods.splice(i, 1);
      recomputeSingleStat(id, normStat, true);
      return true;
    }
  }
  return false;
}

export function clearModifiers(id, sourceKey = null, notify = true) {
  if (!isValidPlayerId(id)) return 0;
  const mods = state.playerModifiers[id];
  if (mods.length === 0) {
    if (sourceKey === null || sourceKey === undefined || sourceKey === "") {
      recomputeStats(id, notify);
    }
    return 0;
  }

  if (sourceKey === null || sourceKey === undefined || sourceKey === "") {
    const count = mods.length;
    mods.length = 0;
    recomputeStats(id, notify);
    return count;
  }

  const key = String(sourceKey).trim();
  const dirty = new Set();
  let removed = 0;
  for (let i = mods.length - 1; i >= 0; i--) {
    if (mods[i].sourceKey === key) {
      dirty.add(mods[i].stat);
      mods.splice(i, 1);
      removed += 1;
    }
  }

  if (dirty.size > 0) {
    for (const st of dirty) {
      recomputeSingleStat(id, st, notify);
    }
  }
  return removed;
}

export function hasModifier(id, stat, sourceKey) {
  if (!isValidPlayerId(id)) return false;
  const normStat = normalizeStat(stat);
  const key = String(sourceKey || "").trim();
  if (!normStat || !key) return false;
  return state.playerModifiers[id].some((m) => m.stat === normStat && m.sourceKey === key);
}

export function getStat(id, stat) {
  const normStat = normalizeStat(stat);
  if (!normStat) return 0.0;
  if (!isValidPlayerId(id)) return getDefaultBaseStat(normStat);
  return state.effectiveStats[id][normStat];
}

export function expireTimedModifiers(gameTime) {
  const maxPlayers = Math.min(reze.server.maxPlayers, MAX_SLOTS - 1);
  for (let id = 1; id <= maxPlayers; id++) {
    const mods = state.playerModifiers[id];
    if (mods.length === 0) continue;

    const p = reze.players.byId(id);
    if (!p || !p.connected) {
      clearModifiers(id, null, false);
      continue;
    }

    const dirty = new Set();
    const expired = [];

    for (let i = mods.length - 1; i >= 0; i--) {
      const m = mods[i];
      if (m.expireTime > 0.0 && gameTime >= m.expireTime) {
        expired.push({ stat: m.stat, sourceKey: m.sourceKey });
        dirty.add(m.stat);
        mods.splice(i, 1);
      }
    }

    if (dirty.size > 0) {
      for (const st of dirty) {
        recomputeSingleStat(id, st, true);
      }
      for (const ex of expired) {
        core.emit("modifier_expired", { id, stat: ex.stat, sourceKey: ex.sourceKey });
      }
    }
  }
}

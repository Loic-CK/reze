import * as reze from "reze";
import * as core from "../../core/engine.js";

export const Stat = Object.freeze({
  SPEED: "speed",
  MAXSPEED: "speed",
  GRAVITY: "gravity",
  KNOCKBACK_TAKEN: "knockback_taken",
  KNOCKBACK_RESIST: "knockback_taken",
  KNOCKBACK_DEALT: "knockback_dealt",
  KNOCKBACK: "knockback_dealt",
  DAMAGE_DEALT: "damage_dealt",
  DAMAGE: "damage_dealt",
  DAMAGE_TAKEN: "damage_taken",
  MAX_HEALTH: "max_health",
});

export const ModOp = Object.freeze({
  ADD: "ADD",
  MUL: "MUL",
  OVERRIDE: "OVERRIDE",
});

export const MAX_SLOTS = 33;
export const WEAPON_KNIFE = 29;
export const ZOMBIE_ALLOWED_ITEMS = new Set([4, 9, 25, 29, 31]);
export const ZOMBIE_ALLOWED_WEAPONS = new Set([29, 4, 25, 9]);

export const CANONICAL_STATS = [
  "speed",
  "gravity",
  "knockback_taken",
  "knockback_dealt",
  "damage_dealt",
  "damage_taken",
  "max_health",
];

const STAT_ALIASES = {
  speed: "speed",
  maxspeed: "speed",
  max_speed: "speed",
  gravity: "gravity",
  grav: "gravity",
  knockback_taken: "knockback_taken",
  knockback_resist: "knockback_taken",
  knockback_res: "knockback_taken",
  kb_resist: "knockback_taken",
  kb_taken: "knockback_taken",
  knockback_dealt: "knockback_dealt",
  knockback: "knockback_dealt",
  knockback_mult: "knockback_dealt",
  kb_dealt: "knockback_dealt",
  damage_dealt: "damage_dealt",
  damage: "damage_dealt",
  damage_mult: "damage_dealt",
  damage_taken: "damage_taken",
  max_health: "max_health",
  max_hp: "max_health",
  health: "max_health",
  hp: "max_health",
};

export function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

export function isValidPlayerId(id) {
  return Number.isInteger(id) && id >= 1 && id <= reze.server.maxPlayers && id < MAX_SLOTS;
}

export function normalizeStat(stat) {
  if (typeof stat === "number") {
    return CANONICAL_STATS[stat] || null;
  }
  const key = String(stat || "").trim().toLowerCase();
  return STAT_ALIASES[key] || null;
}

export function normalizeOp(op) {
  if (typeof op === "number") {
    if (op === 0) return ModOp.ADD;
    if (op === 1) return ModOp.MUL;
    if (op === 2) return ModOp.OVERRIDE;
    return null;
  }
  const key = String(op || "").trim().toUpperCase();
  if (key === "ADD" || key === "MUL" || key === "OVERRIDE") return key;
  return null;
}

export function parseTeamValue(val, fallback = core.Team.NONE) {
  if (val === core.Team.HUMAN || val === core.Team.ZOMBIE) return val;
  if (typeof val === "string") {
    const s = val.trim().toLowerCase();
    if (s === "human" || s === "humans" || s === "ct") return core.Team.HUMAN;
    if (s === "zombie" || s === "zombies" || s === "zm" || s === "t") return core.Team.ZOMBIE;
  }
  return fallback;
}

export function parseRoleValue(val, fallback = core.Role.NONE, team = core.Team.NONE) {
  if (typeof val === "number" && val >= core.Role.HUMAN && val <= core.Role.HERO) return val;
  if (typeof val === "string") {
    const s = val.trim().toLowerCase();
    if (s === "human" || s === "survivor") return core.Role.HUMAN;
    if (s === "zombie" || s === "normal") return core.Role.ZOMBIE;
    if (s === "first_zombie" || s === "first" || s === "mother") return core.Role.FIRST_ZOMBIE;
    if (s === "boss" || s === "nemesis") return core.Role.BOSS;
    if (s === "hero") return core.Role.HERO;
  }
  if (fallback !== core.Role.NONE) return fallback;
  return team === core.Team.HUMAN ? core.Role.HUMAN : core.Role.ZOMBIE;
}

export function getDefaultBaseStat(stat) {
  switch (stat) {
    case "speed":
      return 260.0;
    case "gravity":
      return 1.0;
    case "max_health":
      return 100.0;
    default:
      return 1.0;
  }
}

export function makeDefaultEffectiveStats() {
  return {
    speed: 260.0,
    gravity: 1.0,
    knockback_taken: 1.0,
    knockback_dealt: 1.0,
    damage_dealt: 1.0,
    damage_taken: 1.0,
    max_health: 100.0,
  };
}

export function clampStatValue(stat, val) {
  switch (stat) {
    case "speed":
      return clamp(val, 0.0, 900.0);
    case "gravity":
      return clamp(val, 0.05, 4.0);
    case "max_health":
      return clamp(val, 1.0, 1000000.0);
    default:
      return clamp(val, 0.0, 10.0);
  }
}

export function getClassBaseStat(cls, stat) {
  if (!cls) return getDefaultBaseStat(stat);
  switch (stat) {
    case "speed":
      return cls.speed;
    case "gravity":
      return cls.gravity;
    case "knockback_taken":
      return cls.knockbackRes;
    case "knockback_dealt":
      return 1.0;
    case "damage_dealt":
      return cls.damageMult;
    case "damage_taken":
      return 1.0;
    case "max_health":
      return cls.health;
    default:
      return 1.0;
  }
}

export function stripQuotes(s) {
  const t = String(s || "").trim();
  if (t.length >= 2 && t.startsWith('"') && t.endsWith('"')) {
    return t.slice(1, -1).trim();
  }
  return t;
}

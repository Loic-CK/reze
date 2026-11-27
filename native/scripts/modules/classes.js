/**
 * ReZE Native — Classes, Composable Stat Modifiers & Movement Engine (`modules/classes.js`)
 *
 * Native implementation:
 * - Data-driven Human/Zombie/First-Zombie/Boss/Hero classes from `cfg.getDomain("classes")`
 *   with stock-safe fallback defaults and `fileExists` precache protection (incl. `*T.mdl`)
 * - Composable Stat Modifiers (`ADD` / `MUL` / `OVERRIDE`, `sourceKey`, priority, TTL expiry)
 * - Batched Model Switch Queue (`updateIndex = false` by default, zero SET_MODEL spikes)
 * - Instant Live Class Switching (once per round, proportional HP, preserves shop armor)
 * - Zombie Claw Arms viewmodel (`v_claw_*.mdl`) + firearm pickup/buy restrictions
 * - Manual Fast-Bhop & Human-Only Double Jump via native C++ `reze.physics` + movement cvars
 */

import * as reze from "reze";
import * as cfg from "../core/config.js";
import * as core from "../core/engine.js";

// ============================================================================
// Public Constants & Enums
// ============================================================================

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

const CANONICAL_STATS = [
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

const MAX_MODIFIERS_PER_PLAYER = 32;
const STAT_EPSILON = 0.0001;
const MAX_SLOTS = 33;

// CS 1.6 Weapon / Item IDs
const WEAPON_KNIFE = 29;
const ZOMBIE_ALLOWED_ITEMS = new Set([
  4,  // ITEM_HEGRENADE
  9,  // ITEM_SMOKEGRENADE
  25, // ITEM_FLASHBANG
  29, // ITEM_KNIFE
  31, // ITEM_NVG
]);
// AMXX IsZombieAllowedWeapon (reze_classes.sma:1772-1782): only knife + grenades may be picked up
const ZOMBIE_ALLOWED_WEAPONS = new Set([29, 4, 25, 9]); // WEAPON_KNIFE, HEGRENADE, FLASHBANG, SMOKEGRENADE

// Admin-flag gating for restricted classes (AMXX CanPlayerUseClass, reze_classes.sma:1283)
let classFlagChecker = null;
export function setClassFlagChecker(fn) {
  classFlagChecker = typeof fn === "function" ? fn : null;
}

// AMXX HC_CanHavePlayerItem_Pre (reze_classes.sma:421-441): zombies cannot pick up dropped firearms
// Exported for direct unit testing from the standalone self-test suite.
export function onCanHavePlayerItem(ev) {
  const p = ev.player;
  if (!p || !core.isZombie(p.id)) return;
  if (ZOMBIE_ALLOWED_WEAPONS.has(ev.itemId)) return;
  ev.canHave = false;
  ev.cancel();
}

function parseFlagsToBits(flags) {
  if (typeof flags === "number" && Number.isFinite(flags)) return flags >>> 0;
  let bits = 0;
  for (const ch of String(flags || "").toLowerCase()) {
    const c = ch.charCodeAt(0);
    if (c >= 97 && c <= 122) bits |= 1 << (c - 97); // AMXX read_flags(): 'a'..'z' -> bit 0..25
  }
  return bits >>> 0;
}

function flagsBitsToString(bits) {
  let s = "";
  for (let i = 0; i < 26; i++) {
    if (bits & (1 << i)) s += String.fromCharCode(97 + i);
  }
  return s;
}

export function canPlayerUseClass(id, cls) {
  if (!cls || !cls.flagsBits) return true;
  if (!classFlagChecker) return true;
  return classFlagChecker(id, flagsBitsToString(cls.flagsBits));
}

const STOCK_PLAYER_MODELS = new Set([
  "urban",
  "gsg9",
  "sas",
  "gign",
  "spetsnaz",
  "terror",
  "leet",
  "arctic",
  "guerilla",
  "militia",
  "vip",
]);

// ============================================================================
// Module State
// ============================================================================

let initialized = false;
let canPrecache = true;

/** @type {Array<object>} */
const classList = [];
/** @type {Map<string, number>} */
const classKeyToId = new Map();
/** @type {Set<string>} */
const precachedModels = new Set();

// Per-player class state
const playerClassId = new Int32Array(MAX_SLOTS).fill(-1);
const playerNextClass = Array.from({ length: MAX_SLOTS }, () => ({
  [core.Team.HUMAN]: -1,
  [core.Team.ZOMBIE]: -1,
}));
const switchedThisRound = new Uint8Array(MAX_SLOTS);

// Composable stat modifiers & O(1) effective stat cache
const playerModifiers = Array.from({ length: MAX_SLOTS }, () => []);
const effectiveStats = Array.from({ length: MAX_SLOTS }, () => makeDefaultEffectiveStats());

// Batched model switch queue
const modelQueue = Array.from({ length: MAX_SLOTS }, () => ({
  pending: false,
  reset: false,
  updateIndex: false,
  model: "",
}));
let modelQueueCursor = 1;
// O(1) count of queued model slots so drainModelQueue can exit immediately
// when the queue is empty instead of scanning all slots every 10Hz tick.
let pendingModelCount = 0;
// 10Hz sub-tick counter for the 1 Hz sv_maxspeed cvar enforcement check.
let cvarCheckTick = 0;

// Marks a model queue slot pending/cleared, keeping pendingModelCount in sync.
function setModelPending(id, on) {
  const slot = modelQueue[id];
  const val = Boolean(on);
  if (slot.pending === val) return;
  slot.pending = val;
  pendingModelCount += val ? 1 : -1;
  if (pendingModelCount < 0) pendingModelCount = 0;
}

// Last model string actually applied per player ("" = reset/none). Exported via
// getAppliedModel() as a test hook for verifying team/class model changes.
const appliedModel = Array.from({ length: MAX_SLOTS }, () => "");

// Cached config settings
let cfgModelBatchPerTick = 3;
let cfgAllowMenu = true;
let cfgDefaultHumanKey = "hm_runner";
let cfgDefaultZombieKey = "zm_classic";
let cfgDefaultFirstZmKey = "zm_mother";
let cfgDefaultBossKey = "zm_nemesis";

// Movement settings (Manual fast-bhop + Human-only double jump)
let cfgHumanDoubleJump = true;
let cfgDoubleJumpVel = 285.0;
let cfgDoubleJumpMaxAir = 1;
let cfgAirAccelerate = 100;
let cfgFastBhop = true;
let cfgNoJumpSlowdown = true;
let cfgBhopMaxSpeed = 450.0;

// ============================================================================
// Normalization & Clamp Helpers
// ============================================================================

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function isValidPlayerId(id) {
  return Number.isInteger(id) && id >= 1 && id <= reze.server.maxPlayers && id < MAX_SLOTS;
}

function normalizeStat(stat) {
  if (typeof stat === "number") {
    return CANONICAL_STATS[stat] || null;
  }
  const key = String(stat || "").trim().toLowerCase();
  return STAT_ALIASES[key] || null;
}

function normalizeOp(op) {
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

function parseTeamValue(val, fallback = core.Team.NONE) {
  if (val === core.Team.HUMAN || val === core.Team.ZOMBIE) return val;
  if (typeof val === "string") {
    const s = val.trim().toLowerCase();
    if (s === "human" || s === "humans" || s === "ct") return core.Team.HUMAN;
    if (s === "zombie" || s === "zombies" || s === "zm" || s === "t") return core.Team.ZOMBIE;
  }
  return fallback;
}

function parseRoleValue(val, fallback = core.Role.NONE, team = core.Team.NONE) {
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

function getDefaultBaseStat(stat) {
  switch (stat) {
    case "speed":
      return 250.0;
    case "gravity":
      return 1.0;
    case "max_health":
      return 100.0;
    default:
      return 1.0;
  }
}

function makeDefaultEffectiveStats() {
  return {
    speed: 250.0,
    gravity: 1.0,
    knockback_taken: 1.0,
    knockback_dealt: 1.0,
    damage_dealt: 1.0,
    damage_taken: 1.0,
    max_health: 100.0,
  };
}

function clampStatValue(stat, val) {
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

function getClassBaseStat(cls, stat) {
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

function stripQuotes(s) {
  const t = String(s || "").trim();
  if (t.length >= 2 && t.startsWith('"') && t.endsWith('"')) {
    return t.slice(1, -1).trim();
  }
  return t;
}

// ============================================================================
// Safe Precache Validation (Player Models + *T.mdl + Claw Viewmodels)
// ============================================================================

function validateAndPrecachePlayerModel(modelName) {
  const m = String(modelName || "").trim();
  if (!m) return "";
  if (STOCK_PLAYER_MODELS.has(m.toLowerCase())) return m;

  const relPath = `models/player/${m}/${m}.mdl`;
  if (precachedModels.has(relPath)) return m;

  if (!reze.server.fileExists(relPath)) {
    reze.server.log(`[ReZE Classes] WARNING: Player model '${relPath}' missing on disk; skipping.`);
    return "";
  }

  if (canPrecache) {
    reze.server.precacheModel(relPath);
    precachedModels.add(relPath);

    // Precache external texture model (<model>T.mdl / <model>t.mdl) if present
    const relPathTUpper = `models/player/${m}/${m}T.mdl`;
    const relPathTLower = `models/player/${m}/${m}t.mdl`;
    if (reze.server.fileExists(relPathTUpper) && !precachedModels.has(relPathTUpper)) {
      reze.server.precacheModel(relPathTUpper);
      precachedModels.add(relPathTUpper);
    } else if (reze.server.fileExists(relPathTLower) && !precachedModels.has(relPathTLower)) {
      reze.server.precacheModel(relPathTLower);
      precachedModels.add(relPathTLower);
    }
    return m;
  }

  reze.server.log(
    `[ReZE Classes] WARNING: Custom player model '${relPath}' cannot be precached after map start; skipping.`
  );
  return "";
}

function validateAndPrecacheWeaponModel(modelPath) {
  const p = String(modelPath || "").trim();
  if (!p) return "";

  const lower = p.toLowerCase();
  if (lower === "models/v_knife.mdl" || lower === "models/p_knife.mdl") return p;
  if (precachedModels.has(p)) return p;

  if (!reze.server.fileExists(p)) {
    reze.server.log(`[ReZE Classes] WARNING: Weapon model '${p}' missing on disk; skipping.`);
    return "";
  }

  if (canPrecache) {
    reze.server.precacheModel(p);
    precachedModels.add(p);
    return p;
  }

  reze.server.log(
    `[ReZE Classes] WARNING: Custom weapon model '${p}' cannot be precached after map start; skipping.`
  );
  return "";
}

// ============================================================================
// Class Registry & JSON Loader
// ============================================================================

export function registerClass(spec) {
  if (!spec || typeof spec !== "object") return -1;
  const key = String(spec.key || spec.id || "").trim();
  if (!key) return -1;

  let team = parseTeamValue(spec.team, core.Team.NONE);
  let role = parseRoleValue(spec.role, core.Role.NONE, team);
  if (team === core.Team.NONE) {
    team = role === core.Role.HUMAN || role === core.Role.HERO ? core.Team.HUMAN : core.Team.ZOMBIE;
  }
  if (role === core.Role.NONE) {
    role = team === core.Team.HUMAN ? core.Role.HUMAN : core.Role.ZOMBIE;
  }

  const defHp = team === core.Team.HUMAN ? 100.0 : 20000.0;
  const defGrav = team === core.Team.HUMAN ? 1.0 : 0.62;

  const rawHealth = spec.health ?? spec.hp ?? spec.max_health ?? defHp;
  const rawArmor = spec.armor ?? spec.kevlar ?? 0.0;
  const rawSpeed = spec.speed ?? spec.maxspeed ?? 250.0;
  const rawGrav = spec.gravity ?? spec.grav ?? defGrav;
  const rawKbRes = spec.knockbackRes ?? spec.knockback_res ?? spec.knockback_resist ?? spec.knockback ?? 1.0;
  const rawDmg = spec.damageMult ?? spec.damage_mult ?? spec.damage ?? spec.damage_dealt ?? 1.0;

  const rawModel = spec.model ?? spec.player_model ?? "";
  const rawVModel =
    spec.clawVModel ?? spec.claw_vmodel ?? spec.viewmodel ?? spec.v_model ?? spec.vmodel ?? spec.claw_model ?? "";
  const rawPModel =
    spec.clawPModel ?? spec.claw_pmodel ?? spec.weaponmodel ?? spec.p_model ?? spec.pmodel ?? "";

  let model = validateAndPrecachePlayerModel(rawModel);
  let clawVModel = validateAndPrecacheWeaponModel(rawVModel);
  let clawPModel = validateAndPrecacheWeaponModel(rawPModel);

  const existingId = classKeyToId.get(key);
  if (existingId !== undefined) {
    const prev = classList[existingId];
    if (!canPrecache) {
      if (!model && prev.model) model = prev.model;
      if (!clawVModel && prev.clawVModel) clawVModel = prev.clawVModel;
      if (!clawPModel && prev.clawPModel) clawPModel = prev.clawPModel;
    }
    classList[existingId] = {
      id: existingId,
      key,
      name: String(spec.name || spec.display_name || key),
      desc: String(spec.desc || spec.description || ""),
      team,
      role,
      health: Math.max(1.0, Number(rawHealth) || defHp),
      armor: Math.max(0.0, Number(rawArmor) || 0.0),
      speed: clamp(Number(rawSpeed) || 250.0, 1.0, 900.0),
      gravity: clamp(Number(rawGrav) || defGrav, 0.05, 4.0),
      knockbackRes: clamp(Number(rawKbRes) || 1.0, 0.0, 10.0),
      damageMult: clamp(Number(rawDmg) || 1.0, 0.0, 10.0),
      model,
      clawVModel,
      clawPModel,
      flags: String(spec.flags || ""),
      flagsBits: parseFlagsToBits(spec.flags ?? spec.admin_flags ?? 0),
    };
    return existingId;
  }

  const newId = classList.length;
  classList.push({
    id: newId,
    key,
    name: String(spec.name || spec.display_name || key),
    desc: String(spec.desc || spec.description || ""),
    team,
    role,
    health: Math.max(1.0, Number(rawHealth) || defHp),
    armor: Math.max(0.0, Number(rawArmor) || 0.0),
    speed: clamp(Number(rawSpeed) || 250.0, 1.0, 900.0),
    gravity: clamp(Number(rawGrav) || defGrav, 0.05, 4.0),
    knockbackRes: clamp(Number(rawKbRes) || 1.0, 0.0, 10.0),
    damageMult: clamp(Number(rawDmg) || 1.0, 0.0, 10.0),
    model,
    clawVModel,
    clawPModel,
    flags: String(spec.flags || ""),
    flagsBits: parseFlagsToBits(spec.flags ?? spec.admin_flags ?? 0),
  });
  classKeyToId.set(key, newId);
  return newId;
}

function loadClassesFromConfig() {
  const dom = cfg.getDomain("classes");
  if (!dom) return;

  const parseArray = (arr, defTeam, defRole) => {
    if (!Array.isArray(arr)) return;
    for (const item of arr) {
      if (!item || typeof item !== "object") continue;
      registerClass({
        ...item,
        team: item.team !== undefined ? item.team : defTeam,
        role: item.role !== undefined ? item.role : defRole,
      });
    }
  };

  if (Array.isArray(dom)) {
    parseArray(dom, core.Team.NONE, core.Role.NONE);
  } else if (typeof dom === "object") {
    parseArray(dom.classes, core.Team.NONE, core.Role.NONE);
    parseArray(dom.humans, core.Team.HUMAN, core.Role.HUMAN);
    parseArray(dom.heroes, core.Team.HUMAN, core.Role.HERO);
    parseArray(dom.zombies, core.Team.ZOMBIE, core.Role.ZOMBIE);
    parseArray(dom.first_zombies, core.Team.ZOMBIE, core.Role.FIRST_ZOMBIE);
    parseArray(dom.bosses, core.Team.ZOMBIE, core.Role.BOSS);
  }
}

function findFirstClassForRole(team, role) {
  for (const cls of classList) {
    if (cls.team === team && cls.role === role && !cls.flags) {
      return cls.id;
    }
  }
  for (const cls of classList) {
    if (cls.team === team && cls.role === role) {
      return cls.id;
    }
  }
  return -1;
}

function ensureFallbackClasses() {
  if (findFirstClassForRole(core.Team.HUMAN, core.Role.HUMAN) === -1) {
    registerClass({
      key: "hm_runner",
      name: "Runner",
      desc: "Agile escape specialist (+speed, balanced HP)",
      team: core.Team.HUMAN,
      role: core.Role.HUMAN,
      health: 100.0,
      armor: 0.0,
      speed: 260.0,
      gravity: 1.0,
      knockbackRes: 1.0,
      damageMult: 1.0,
      model: "gign",
    });
    registerClass({
      key: "hm_defender",
      name: "Defender",
      desc: "Heavy hold-line trooper (+HP, +damage)",
      team: core.Team.HUMAN,
      role: core.Role.HUMAN,
      health: 120.0,
      armor: 0.0,
      speed: 245.0,
      gravity: 1.0,
      knockbackRes: 0.9,
      damageMult: 1.12,
      model: "sas",
    });
    registerClass({
      key: "hm_scout",
      name: "Acrobat",
      desc: "Low-gravity parkour jumper (-gravity, +speed)",
      team: core.Team.HUMAN,
      role: core.Role.HUMAN,
      health: 95.0,
      armor: 0.0,
      speed: 265.0,
      gravity: 0.85,
      knockbackRes: 1.0,
      damageMult: 0.95,
      model: "gsg9",
    });
  }

  if (findFirstClassForRole(core.Team.ZOMBIE, core.Role.ZOMBIE) === -1) {
    registerClass({
      key: "zm_classic",
      name: "Classic Zombie",
      desc: "Balanced health, speed, high jump, and knockback",
      team: core.Team.ZOMBIE,
      role: core.Role.ZOMBIE,
      health: 20000.0,
      armor: 0.0,
      speed: 260.0,
      gravity: 0.62,
      knockbackRes: 1.0,
      damageMult: 1.0,
      model: "terror",
    });
    registerClass({
      key: "zm_fast",
      name: "Stalker Zombie",
      desc: "High mobility and super leap (+speed, ultra low gravity)",
      team: core.Team.ZOMBIE,
      role: core.Role.ZOMBIE,
      health: 20000.0,
      armor: 0.0,
      speed: 290.0,
      gravity: 0.58,
      knockbackRes: 1.15,
      damageMult: 1.0,
      model: "leet",
    });
    registerClass({
      key: "zm_heavy",
      name: "Tank Zombie",
      desc: "Heavy knockback resistance with high jump (-speed)",
      team: core.Team.ZOMBIE,
      role: core.Role.ZOMBIE,
      health: 20000.0,
      armor: 0.0,
      speed: 235.0,
      gravity: 0.68,
      knockbackRes: 0.65,
      damageMult: 1.15,
      model: "guerilla",
    });
  }

  if (findFirstClassForRole(core.Team.ZOMBIE, core.Role.FIRST_ZOMBIE) === -1) {
    registerClass({
      key: "zm_mother",
      name: "Mother Zombie",
      desc: "First-infected alpha zombie",
      team: core.Team.ZOMBIE,
      role: core.Role.FIRST_ZOMBIE,
      health: 20000.0,
      armor: 0.0,
      speed: 270.0,
      gravity: 0.6,
      knockbackRes: 0.8,
      damageMult: 1.1,
      model: "arctic",
    });
  }

  if (findFirstClassForRole(core.Team.ZOMBIE, core.Role.BOSS) === -1) {
    registerClass({
      key: "zm_nemesis",
      name: "Nemesis",
      desc: "Relentless boss zombie with heavy resistance",
      team: core.Team.ZOMBIE,
      role: core.Role.BOSS,
      health: 20000.0,
      armor: 0.0,
      speed: 285.0,
      gravity: 0.6,
      knockbackRes: 0.45,
      damageMult: 2.5,
      model: "urban",
    });
  }
}

export function findClass(keyOrId) {
  if (typeof keyOrId === "number") {
    return keyOrId >= 0 && keyOrId < classList.length ? classList[keyOrId] : null;
  }
  const id = classKeyToId.get(String(keyOrId || ""));
  return id !== undefined ? classList[id] : null;
}

export function getClasses(team = core.Team.NONE) {
  const parsedTeam = parseTeamValue(team, core.Team.NONE);
  if (parsedTeam === core.Team.NONE) {
    return classList.map((c) => ({ ...c }));
  }
  return classList.filter((c) => c.team === parsedTeam).map((c) => ({ ...c }));
}

export function getPlayerClass(id) {
  if (!isValidPlayerId(id)) return null;
  const cid = playerClassId[id];
  return cid >= 0 && cid < classList.length ? { ...classList[cid] } : null;
}

// ============================================================================
// Batched Model Switch Queue (SVC_BAD Prevention)
// ============================================================================

export function enqueueModelSet(id, model, updateIndex = false) {
  if (!isValidPlayerId(id)) return;
  const m = String(model || "").trim();
  if (!m) {
    enqueueModelReset(id, updateIndex);
    return;
  }
  const slot = modelQueue[id];
  setModelPending(id, true);
  slot.reset = false;
  slot.updateIndex = Boolean(updateIndex);
  slot.model = m;
}

export function enqueueModelReset(id, updateIndex = false) {
  if (!isValidPlayerId(id)) return;
  const slot = modelQueue[id];
  setModelPending(id, true);
  slot.reset = true;
  slot.updateIndex = Boolean(updateIndex);
  slot.model = "";
}

function drainModelQueue() {
  // O(1) exit when no model work is queued.
  if (pendingModelCount <= 0) return;
  const maxPlayers = Math.min(reze.server.maxPlayers, MAX_SLOTS - 1);
  if (maxPlayers <= 0) return;

  let processed = 0;
  let checked = 0;
  let id = modelQueueCursor;
  if (id < 1 || id > maxPlayers) id = 1;

  while (checked < maxPlayers && processed < cfgModelBatchPerTick) {
    const slot = modelQueue[id];
    if (slot.pending) {
      setModelPending(id, false);
      const p = reze.players.byId(id);
      if (p && p.connected) {
        if (slot.reset) {
          p.resetModel(slot.updateIndex);
          recordAppliedModel(id, "");
        } else if (slot.model) {
          p.setModel(slot.model, slot.updateIndex);
          recordAppliedModel(id, slot.model);
        }
        processed += 1;
      }
    }

    id += 1;
    if (id > maxPlayers) id = 1;
    checked += 1;
  }

  modelQueueCursor = id;
}

// ============================================================================
// Applied-Model Tracking & Synchronous Bot Model Application
// ============================================================================

function recordAppliedModel(id, model) {
  if (id < 1 || id >= MAX_SLOTS) return;
  appliedModel[id] = String(model || "");
}

/** Test hook: last model string applied to a player ("" = resetModel/none). */
export function getAppliedModel(id) {
  if (!isValidPlayerId(id)) return "";
  return appliedModel[id] || "";
}

function clearPendingModelQueueSlot(id) {
  const slot = modelQueue[id];
  setModelPending(id, false);
  slot.reset = false;
  slot.updateIndex = false;
  slot.model = "";
}

// Queued bot model reapply timers per slot, so rapid class switches,
// disconnects, and round transitions never stack overlapping timers.
const botModelTimers = Array.from({ length: MAX_SLOTS + 1 }, () => []);

function cancelBotModelTimers(id) {
  if (!isValidPlayerId(id)) return;
  for (const tid of botModelTimers[id]) {
    if (tid > 0) reze.clearTimer(tid);
  }
  botModelTimers[id].length = 0;
}

// Bots (YaPB) get their model reset by the engine on spawn and the batched
// queue can be dropped across round transitions, so bot model changes are
// applied synchronously. Humans keep the batched queue (SVC_BAD prevention).
function applyModelForPlayer(p, model, updateIndex = false) {
  if (!p || !p.connected) return;
  cancelBotModelTimers(p.id);
  const m = String(model || "").trim();
  if (!m) {
    resetModelForPlayer(p, updateIndex);
    return;
  }
  if (p.bot) {
    // Bots: updateIndex=false (AMXX/GoldSrc best practice) to avoid
    // pev_modelindex desync; recordAppliedModel still tracks what was applied.
    p.setModel(m, false);
    recordAppliedModel(p.id, m);
    clearPendingModelQueueSlot(p.id);
    scheduleBotModelReapply(p.id);
  } else {
    enqueueModelSet(p.id, m, updateIndex);
  }
}

function resetModelForPlayer(p, updateIndex = false) {
  if (!p || !p.connected) return;
  cancelBotModelTimers(p.id);
  if (p.bot) {
    p.resetModel(false);
    recordAppliedModel(p.id, "");
    clearPendingModelQueueSlot(p.id);
    scheduleBotModelReapply(p.id);
  } else {
    enqueueModelReset(p.id, updateIndex);
  }
}

// YaPB assigns the bot's own model AFTER our player_spawn_post / infect_post,
// overwriting the class model we just set. Re-apply the bot's current class
// model on short delays (bots only; humans are untouched).
const BOT_MODEL_REAPPLY_DELAYS_MS = [250, 1000];

function scheduleBotModelReapply(id) {
  if (!isValidPlayerId(id)) return;
  cancelBotModelTimers(id);
  for (const delay of BOT_MODEL_REAPPLY_DELAYS_MS) {
    const tid = reze.setTimeout(() => {
      const p = reze.players.byId(id);
      if (!p || !p.connected || !p.bot) return;
      const cid = playerClassId[id];
      const cls = cid >= 0 && cid < classList.length ? classList[cid] : null;
      if (cls && cls.model) {
        p.setModel(cls.model, false);
        recordAppliedModel(id, cls.model);
      } else {
        p.resetModel(false);
        recordAppliedModel(id, "");
      }
    }, delay);
    if (tid > 0) botModelTimers[id].push(tid);
  }
}

// Re-apply the player's current class model (or a reset) — used on round_start
// so a team change survives into the next round even for bots.
function refreshPlayerModel(id) {
  if (!isValidPlayerId(id)) return;
  const p = reze.players.byId(id);
  if (!p || !p.connected) return;
  const cid = playerClassId[id];
  const cls = cid >= 0 && cid < classList.length ? classList[cid] : null;
  if (cls && cls.model) {
    applyModelForPlayer(p, cls.model, false);
  } else {
    resetModelForPlayer(p, false);
  }
}

// ============================================================================
// Composable Stat Modifiers / Buffs Engine
// ============================================================================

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

function recomputeSingleStat(id, stat, notify = true) {
  const cls = playerClassId[id] >= 0 ? classList[playerClassId[id]] : null;
  const base = getClassBaseStat(cls, stat);
  const mods = playerModifiers[id];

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
  const prev = effectiveStats[id][stat];
  effectiveStats[id][stat] = eff;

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

  const mods = playerModifiers[id];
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

  const mods = playerModifiers[id];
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
  const mods = playerModifiers[id];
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
  return playerModifiers[id].some((m) => m.stat === normStat && m.sourceKey === key);
}

export function getStat(id, stat) {
  const normStat = normalizeStat(stat);
  if (!normStat) return 0.0;
  if (!isValidPlayerId(id)) return getDefaultBaseStat(normStat);
  return effectiveStats[id][normStat];
}

function expireTimedModifiers(gameTime) {
  const maxPlayers = Math.min(reze.server.maxPlayers, MAX_SLOTS - 1);
  for (let id = 1; id <= maxPlayers; id++) {
    const mods = playerModifiers[id];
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

// ============================================================================
// Class Assignment, Application & Zombie Claw Viewmodels
// ============================================================================

function resolveClassForPlayer(id, team, role) {
  if (role === core.Role.BOSS) {
    const cfgId = classKeyToId.get(cfgDefaultBossKey);
    if (cfgId !== undefined && classList[cfgId].team === team) return cfgId;
    const roleId = findFirstClassForRole(team, core.Role.BOSS);
    if (roleId !== -1) return roleId;
  } else if (role === core.Role.FIRST_ZOMBIE) {
    const cfgId = classKeyToId.get(cfgDefaultFirstZmKey);
    if (cfgId !== undefined && classList[cfgId].team === team) return cfgId;
    const roleId = findFirstClassForRole(team, core.Role.FIRST_ZOMBIE);
    if (roleId !== -1) return roleId;
  } else if (role === core.Role.HERO) {
    const roleId = findFirstClassForRole(team, core.Role.HERO);
    if (roleId !== -1) return roleId;
  }

  const prefId = playerNextClass[id][team];
  // AMXX ResolveClassForPlayer (reze_classes.sma:1255-1262): skip preference if flag-restricted
  if (prefId >= 0 && prefId < classList.length && classList[prefId].team === team && canPlayerUseClass(id, classList[prefId])) {
    return prefId;
  }

  const defaultKey = team === core.Team.HUMAN ? cfgDefaultHumanKey : cfgDefaultZombieKey;
  const defKeyId = classKeyToId.get(defaultKey);
  if (defKeyId !== undefined && classList[defKeyId].team === team) {
    return defKeyId;
  }

  const baseRole = team === core.Team.HUMAN ? core.Role.HUMAN : core.Role.ZOMBIE;
  const firstId = findFirstClassForRole(team, baseRole);
  if (firstId !== -1) return firstId;

  const anyCls = classList.find((c) => c.team === team);
  return anyCls ? anyCls.id : -1;
}

function applyZombieClawModels(id) {
  const p = reze.players.byId(id);
  if (!p || !p.alive) return;
  const cid = playerClassId[id];
  if (cid < 0 || cid >= classList.length) return;
  const cls = classList[cid];
  if (cls.clawVModel) {
    p.setViewModel(cls.clawVModel);
    p.setWeaponModel(cls.clawPModel || "");
  } else if (cls.clawPModel) {
    p.setWeaponModel(cls.clawPModel);
  }
}

function applyPlayerClassInternal(id, preserveHpRatio = false) {
  if (!isValidPlayerId(id)) return false;
  const p = reze.players.byId(id);
  if (!p || !p.connected) return false;

  const cid = playerClassId[id];
  if (cid < 0 || cid >= classList.length) {
    recomputeStats(id, true);
    return false;
  }

  let hpRatio = 1.0;
  if (preserveHpRatio && p.alive) {
    const curHp = p.health;
    let oldMax = p.maxHealth;
    if (oldMax <= 0.0) oldMax = effectiveStats[id].max_health;
    if (oldMax > 0.0) {
      hpRatio = clamp(curHp / oldMax, 0.01, 1.0);
    }
  }

  const cls = classList[cid];
  recomputeStats(id, true);

  if (p.alive) {
    const maxHp = effectiveStats[id].max_health;
    p.maxHealth = maxHp;
    if (preserveHpRatio) {
      const scaled = clamp(Math.round(hpRatio * maxHp), 1.0, maxHp);
      p.health = scaled;
    } else {
      p.health = maxHp;
    }

    const armorInt = Math.round(cls.armor);
    if (armorInt > 0) {
      p.setArmor(armorInt, 2); // ArmorType.VestHelm
    } else if (!preserveHpRatio || cls.team === core.Team.ZOMBIE) {
      p.setArmor(0, 0); // ArmorType.None
    }

    p.gravity = effectiveStats[id].gravity;
    if (!core.isCountdownHold()) {
      p.resetMaxSpeed();
    }

    if (cls.model) {
      applyModelForPlayer(p, cls.model, false);
    } else {
      resetModelForPlayer(p, false);
    }

    if (cls.team === core.Team.ZOMBIE && p.activeWeaponId === WEAPON_KNIFE) {
      applyZombieClawModels(id);
    }
  }

  core.emit("class_applied", { id, classId: cid, classDef: { ...cls } });
  return true;
}

function assignAndApplyClassForRole(id, team, role) {
  if (team !== core.Team.HUMAN && team !== core.Team.ZOMBIE) return;
  const cid = resolveClassForPlayer(id, team, role);
  if (cid === -1) {
    recomputeStats(id, true);
    return;
  }
  playerClassId[id] = cid;
  applyPlayerClassInternal(id, false);
}

export function setPlayerClass(id, keyOrId, instant = true) {
  if (!isValidPlayerId(id)) return false;
  const cls = findClass(keyOrId);
  if (!cls) return false;

  const pre = core.emit("class_select_pre", {
    id,
    classId: cls.id,
    classDef: { ...cls },
    cancelled: false,
    cancel() {
      this.cancelled = true;
    },
  });
  if (pre && pre.cancelled) return false;

  playerNextClass[id][cls.team] = cls.id;
  if (instant) {
    playerClassId[id] = cls.id;
    applyPlayerClassInternal(id, true);
  }
  return true;
}

// AMXX reze_class_get_next / reze_class_set_next / reze_class_apply (reze_classes.inc:81-110)
export function getNextClass(id, team = null) {
  if (!isValidPlayerId(id)) return -1;
  const t = team === null || team === undefined ? (core.isZombie(id) ? core.Team.ZOMBIE : core.Team.HUMAN) : team;
  return playerNextClass[id][t] ?? -1;
}

export function setNextClass(id, team, classId) {
  if (!isValidPlayerId(id)) return false;
  const cls = findClass(classId);
  if (!cls) return false;
  const t = team === null || team === undefined ? cls.team : team;
  const pre = core.emit("class_select_pre", {
    id,
    classId: cls.id,
    classDef: { ...cls },
    cancelled: false,
    cancel() {
      this.cancelled = true;
    },
  });
  if (pre && pre.cancelled) return false;
  playerNextClass[id][t] = cls.id;
  return true;
}

export function applyClass(id) {
  if (!isValidPlayerId(id)) return false;
  return applyPlayerClassInternal(id, true);
}

// ============================================================================
// Native C++ Physics Sync (Manual Fast-Bhop & Human-Only Double Jump)
// ============================================================================

function syncDoubleJumpMask() {
  const maxPlayers = Math.min(reze.server.maxPlayers, MAX_SLOTS - 1);
  let mask = 0;

  if (cfgHumanDoubleJump && cfgDoubleJumpMaxAir > 0) {
    for (let id = 1; id <= maxPlayers; id++) {
      const p = reze.players.byId(id);
      if (p && p.connected && p.alive && core.isHuman(id)) {
        mask = (mask | (1 << (id - 1))) >>> 0;
      }
    }
  }

  reze.physics.setDoubleJump(
    cfgHumanDoubleJump && cfgDoubleJumpMaxAir > 0,
    cfgDoubleJumpVel,
    mask >>> 0,
    cfgDoubleJumpMaxAir
  );
}

function applyMovementPolicy() {
  reze.physics.setFastBhop(cfgFastBhop, cfgBhopMaxSpeed > 0 ? cfgBhopMaxSpeed : 450.0);
  reze.physics.setNoJumpSlowdown(cfgNoJumpSlowdown);
  reze.server.setCvarFloat("sv_airaccelerate", cfgAirAccelerate);
  reze.server.setCvarFloat("sv_maxspeed", 900);
  // Strictly manual bhop: never enable sv_autobunnyhopping
  reze.server.setCvarFloat("sv_autobunnyhopping", 0);
  reze.server.setCvarFloat("sv_enablebunnyhopping", cfgFastBhop ? 1 : 0);
  syncDoubleJumpMask();
}

function refreshConfigSettings() {
  cfgModelBatchPerTick = clamp(Number(cfg.get("classes.model_batch_per_tick", 3)) || 3, 1, 8);
  cfgAllowMenu = Boolean(cfg.get("classes.allow_menu", true));
  cfgDefaultHumanKey = String(cfg.get("classes.default_human", "hm_runner") || "hm_runner");
  cfgDefaultZombieKey = String(cfg.get("classes.default_zombie", "zm_classic") || "zm_classic");
  cfgDefaultFirstZmKey = String(cfg.get("classes.default_first_zombie", "zm_mother") || "zm_mother");
  cfgDefaultBossKey = String(cfg.get("classes.default_boss", "zm_nemesis") || "zm_nemesis");

  cfgHumanDoubleJump = Boolean(cfg.get("movement.human_double_jump", true));
  cfgDoubleJumpVel = clamp(Number(cfg.get("movement.double_jump_velocity", 285.0)) || 285.0, 100.0, 800.0);
  cfgDoubleJumpMaxAir = clamp(Math.floor(Number(cfg.get("movement.double_jump_max_air", 1)) || 1), 0, 10);
  cfgAirAccelerate = clamp(Math.floor(Number(cfg.get("movement.air_accelerate", 100)) || 100), 10, 1000);
  cfgFastBhop = Boolean(cfg.get("movement.fast_bhop", true));
  cfgNoJumpSlowdown = Boolean(cfg.get("movement.no_jump_slowdown", true));
  cfgBhopMaxSpeed = Math.max(0.0, Number(cfg.get("movement.bhop_max_speed", 450.0)) || 0.0);

  applyMovementPolicy();
}

function resetPlayerState(id, resetPrefs = true) {
  if (id < 1 || id >= MAX_SLOTS) return;
  playerClassId[id] = -1;
  switchedThisRound[id] = 0;
  if (resetPrefs) {
    playerNextClass[id][core.Team.HUMAN] = -1;
    playerNextClass[id][core.Team.ZOMBIE] = -1;
  }
  setModelPending(id, false);
  modelQueue[id].reset = false;
  modelQueue[id].model = "";
  appliedModel[id] = "";
  playerModifiers[id].length = 0;
  effectiveStats[id] = makeDefaultEffectiveStats();
}

// ============================================================================
// Class Selection Menus (/class, /zclass, /hclass, reze_zclass, reze_hclass)
// ============================================================================

export function openClassMenu(id, team = null) {
  if (!isValidPlayerId(id)) return;
  const p = reze.players.byId(id);
  if (!p || !p.connected || p.bot) return;

  if (!cfgAllowMenu) {
    p.chat("^4[ReZE]^1 Class selection menu is currently disabled.");
    return;
  }

  let targetTeam = parseTeamValue(team, core.Team.NONE);
  if (targetTeam === core.Team.NONE) {
    targetTeam = core.isZombie(id) ? core.Team.ZOMBIE : core.Team.HUMAN;
  }

  const targetRole = targetTeam === core.Team.HUMAN ? core.Role.HUMAN : core.Role.ZOMBIE;
  const items = [];

  for (const cls of classList) {
    if (cls.team !== targetTeam || cls.role !== targetRole) continue;
    const isCurrent = playerClassId[id] === cls.id;
    const isNext = playerNextClass[id][targetTeam] === cls.id;
    const allowed = canPlayerUseClass(id, cls);

    let label;
    if (!allowed) {
      // AMXX Menu_ClassSelect_Callback (reze_classes.sma:1907): [Restricted] + ITEM_DISABLED
      label = `${cls.name} \\r[Restricted]\\w \\d(HP:${Math.round(cls.health)} SPD:${Math.round(cls.speed)})\\w`;
    } else if (isCurrent) {
      label = `${cls.name} \\y[Active]\\w \\d(HP:${Math.round(cls.health)} SPD:${Math.round(cls.speed)})\\w`;
    } else if (isNext) {
      label = `${cls.name} \\y[Next]\\w \\d(HP:${Math.round(cls.health)} SPD:${Math.round(cls.speed)})\\w`;
    } else {
      label = `${cls.name} \\d(HP:${Math.round(cls.health)} SPD:${Math.round(cls.speed)} KB:${cls.knockbackRes.toFixed(2)})\\w`;
    }

    items.push({ id: String(cls.id), label, enabled: allowed });
  }

  if (items.length === 0) {
    p.chat("^4[ReZE]^1 No selectable classes available for this team.");
    return;
  }

  const title = `[ReZE] ${targetTeam === core.Team.ZOMBIE ? "Zombie" : "Human"} Classes`;
  p.showMenu(
    { title, items, timeoutSec: 30, exitOption: true },
    (_itemIdx, itemId) => {
      handleClassSelection(id, Number(itemId));
    }
  );
}

function handleClassSelection(id, classId) {
  const p = reze.players.byId(id);
  if (!p || !p.connected) return;
  const cls = findClass(classId);
  if (!cls) return;

  // AMXX handler permission check (reze_classes.sma:1945)
  if (!canPlayerUseClass(id, cls)) {
    p.chat(`^4[ReZE]^1 You do not have permission to select ^3${cls.name}^1.`);
    return;
  }

  const pre = core.emit("class_select_pre", {
    id,
    classId: cls.id,
    classDef: { ...cls },
    cancelled: false,
    cancel() {
      this.cancelled = true;
    },
  });
  if (pre && pre.cancelled) return;

  const team = cls.team;
  playerNextClass[id][team] = cls.id;

  const sameTeam =
    (team === core.Team.ZOMBIE && core.isZombie(id)) ||
    (team === core.Team.HUMAN && core.isHuman(id));

  if (p.alive && sameTeam && core.getRole(id) !== core.Role.BOSS) {
    if (playerClassId[id] === cls.id) {
      p.chat(`^4[ReZE]^1 You are already playing as ^3${cls.name}^1.`);
    } else if (!switchedThisRound[id]) {
      switchedThisRound[id] = 1;
      playerClassId[id] = cls.id;
      applyPlayerClassInternal(id, true);
      p.chat(`^4[ReZE]^1 Switched to ^3${cls.name}^1 immediately! (Instant switch used for this round)`);
    } else {
      p.chat(
        `^4[ReZE]^1 Instant class switch already used this round — ^3${cls.name}^1 will apply next round.`
      );
    }
  } else {
    const teamLabel = team === core.Team.ZOMBIE ? "zombie" : "human";
    p.chat(`^4[ReZE]^1 Selected ^3${cls.name}^1. It will apply on your next ${teamLabel} spawn.`);
  }
}

// ============================================================================
// Module Initialization & Event Hooks
// ============================================================================

export function initClasses() {
  if (initialized) return;
  initialized = true;

  canPrecache = true;
  refreshConfigSettings();
  loadClassesFromConfig();
  ensureFallbackClasses();
  canPrecache = false;

  // Config hot-reload
  cfg.onReload(() => {
    refreshConfigSettings();
    loadClassesFromConfig();
    ensureFallbackClasses();
    const maxPlayers = Math.min(reze.server.maxPlayers, MAX_SLOTS - 1);
    for (let id = 1; id <= maxPlayers; id++) {
      const p = reze.players.byId(id);
      if (p && p.connected) {
        recomputeStats(id, true);
      }
    }
  });

  // Map start: allow precaching newly loaded assets & reapply movement cvars
  reze.on("map_start", () => {
    for (let id = 1; id < MAX_SLOTS; id++) {
      cancelBotModelTimers(id);
    }
    precachedModels.clear();
    canPrecache = true;
    refreshConfigSettings();
    loadClassesFromConfig();
    ensureFallbackClasses();
    canPrecache = false;
  });

  // Player connection lifecycle
  reze.on("player_putinserver", (p) => {
    if (!p) return;
    resetPlayerState(p.id, true);
    syncDoubleJumpMask();
  });

  reze.on("player_disconnect", (ev) => {
    cancelBotModelTimers(ev.playerId);
    resetPlayerState(ev.playerId, true);
    syncDoubleJumpMask();
  });

  // ReZE Core lifecycle hooks
  // Per-round tables reset on round_start_pre (before engine respawns during
  // RestartRound callNext), so player_spawn_post sees clean class state.
  core.on("round_start_pre", () => {
    const maxPlayers = Math.min(reze.server.maxPlayers, MAX_SLOTS - 1);
    for (let id = 1; id <= maxPlayers; id++) {
      cancelBotModelTimers(id);
      switchedThisRound[id] = 0;
      clearModifiers(id, null, false);
    }
  });

  core.on("round_start", () => {
    applyMovementPolicy();
    const maxPlayers = Math.min(reze.server.maxPlayers, MAX_SLOTS - 1);
    for (let id = 1; id <= maxPlayers; id++) {
      const p = reze.players.byId(id);
      if (p && p.connected && !modelQueue[id].pending && !appliedModel[id]) {
        refreshPlayerModel(id);
      }
    }
    syncDoubleJumpMask();
  });

  core.on("state_changed", () => {
    syncDoubleJumpMask();
  });

  core.on("countdown_tick", () => {
    syncDoubleJumpMask();
  });

  core.on("player_spawn_post", ({ id, team, role }) => {
    if (!isValidPlayerId(id)) return;
    assignAndApplyClassForRole(id, team, role ?? core.getRole(id));
    syncDoubleJumpMask();
  });

  core.on("infect_post", ({ victim }) => {
    if (!isValidPlayerId(victim)) return;
    clearModifiers(victim, null, false);
    assignAndApplyClassForRole(victim, core.Team.ZOMBIE, core.getRole(victim));
    syncDoubleJumpMask();
  });

  core.on("humanize_post", ({ id }) => {
    if (!isValidPlayerId(id)) return;
    clearModifiers(id, null, false);
    assignAndApplyClassForRole(id, core.Team.HUMAN, core.getRole(id));
    syncDoubleJumpMask();
  });

  core.on("player_killed_post", () => {
    syncDoubleJumpMask();
  });

  // Consolidated 10Hz tick: enforce sv_maxspeed 900 (checked at 1 Hz), drain model queue, expire timed modifiers
  core.on("tick_10hz", ({ gameTime }) => {
    cvarCheckTick = (cvarCheckTick + 1) % 10;
    if (cvarCheckTick === 0 && Math.round(reze.server.getCvarFloat("sv_maxspeed")) !== 900) {
      applyMovementPolicy();
    }
    drainModelQueue();
    expireTimedModifiers(gameTime);
  });

  // Native ReGameDLL hooks
  reze.on("player_reset_maxspeed", (ev) => {
    const p = ev.player;
    if (!p || !p.alive || reze.server.freezePeriod) return;
    if (core.isCountdownHold()) return;

    const effSpeed = effectiveStats[p.id].speed;
    // GoldSrc treats maxspeed <= 0 as unbounded; clamp to 1.0 to freeze movement cleanly
    ev.maxSpeed = effSpeed > 0.0 ? effSpeed : 1.0;
    p.gravity = effectiveStats[p.id].gravity;
  });

  reze.on("weapon_deploy", (ev) => {
    const p = ev.player;
    if (!p || !p.alive) return;

    // Re-enforce effective class/modifier gravity so weapon switches never revert to 1.0
    p.gravity = effectiveStats[p.id].gravity;

    if (ev.weaponId === WEAPON_KNIFE && core.isZombie(p.id)) {
      const cid = playerClassId[p.id];
      if (cid >= 0 && cid < classList.length) {
        const cls = classList[cid];
        if (cls.clawVModel) {
          ev.viewModel = cls.clawVModel;
          ev.weaponModel = cls.clawPModel || "";
        } else if (cls.clawPModel) {
          ev.weaponModel = cls.clawPModel;
        }
      }
    }
  });

  reze.on("has_restrict_item", (ev) => {
    const p = ev.player;
    if (!p || !core.isZombie(p.id)) return;
    if (ZOMBIE_ALLOWED_ITEMS.has(ev.itemId)) return;
    ev.restricted = true;
    ev.cancel();
  });

  // AMXX HC_CanHavePlayerItem_Pre (reze_classes.sma:421-441): zombies cannot pick up dropped firearms
  reze.on("can_have_player_item", onCanHavePlayerItem);

  // Softly enforce custom bhop_max_speed if configured != C++ default 450.0.
  // Hook_PM_Jump (reapi_bridge.cpp) reads ev.velocity back into pm->velocity
  // right before PM_Jump, so scaling it here actually takes effect; mutating
  // ev.player.velocity in player_jump_post was useless because PM_Move's
  // epilogue overwrites the velocity afterwards.
  reze.on("player_jump_pre", (ev) => {
    if (!cfgFastBhop || cfgBhopMaxSpeed <= 0.0 || !ev.player || !ev.player.alive) return;
    const vx = ev.velocity.x;
    const vy = ev.velocity.y;
    const cur2D = Math.hypot(vx, vy);
    const cap = Math.max(cfgBhopMaxSpeed, effectiveStats[ev.player.id].speed);
    if (cur2D > cap && cur2D > 0.001) {
      const scale = cap / cur2D;
      ev.velocity = { x: vx * scale, y: vy * scale, z: ev.velocity.z };
    }
  });

  // Client commands (/class, /zclass, /hclass, reze_class, reze_zclass, reze_hclass)
  reze.on("client_command", (ev) => {
    const p = ev.player;
    if (!p || !p.connected) return;
    const cmd = String(ev.command || "").toLowerCase();

    if (cmd === "reze_class") {
      openClassMenu(p.id);
      ev.cancel();
      return;
    }
    if (cmd === "reze_zclass") {
      openClassMenu(p.id, core.Team.ZOMBIE);
      ev.cancel();
      return;
    }
    if (cmd === "reze_hclass") {
      openClassMenu(p.id, core.Team.HUMAN);
      ev.cancel();
      return;
    }

    if (cmd === "say" || cmd === "say_team") {
      const text = stripQuotes(ev.args).toLowerCase();
      if (text === "/class" || text === "!class") {
        openClassMenu(p.id);
        ev.cancel();
      } else if (text === "/zclass" || text === "!zclass") {
        openClassMenu(p.id, core.Team.ZOMBIE);
        ev.cancel();
      } else if (text === "/hclass" || text === "!hclass") {
        openClassMenu(p.id, core.Team.HUMAN);
        ev.cancel();
      }
    }
  });
}

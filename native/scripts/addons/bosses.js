/**
 * ReZE Native — Arena Boss Addon (`addons/bosses.js`)
 *
 * Moving, animated, shootable arena bosses with a Zone Studio `"boss"` adapter:
 * - 4 stock Half-Life / CS 1.6 boss presets (`PRESETS`: gargantua, controller,
 *   agrunt, gonarch) with model, hull, hover height, animation sequences, HP
 *   scaling, move speed, melee stats and sounds. Models/sprites are precached
 *   unconditionally (stock GCF assets); sounds use `fileExists` with a
 *   `buttons/blip1.wav` fallback in `precacheAssets()` on init & `map_start`.
 * - Native `reze.entities.createBoss` / `destroyBoss` spawn scripted monster
 *   entities; `reze.on("boss_damage", ...)` feeds the shared `damageBoss()`
 *   helper (zombie-damage config guard, per-player damage tracking, hit
 *   sparks, kill at 0 HP). `killBoss()` plays the death sequence, explosion
 *   FX, pays `bosses.kill_reward_ap` / `bosses.kill_reward_xp` (+ top-damager
 *   bonus) to human contributors via `modules/economy.js`, broadcasts a
 *   victory banner and destroys the entity after 2.5s.
 * - `tick_10hz` steering: each active boss moves toward the nearest alive
 *   human (editors ignored unless test mode), stays inside its arena radius,
 *   smooths its yaw, hugs the floor (downward `traceLine` probe), switches
 *   walk/run/idle/attack via `ent.setAnim(...)` and lands melee strikes
 *   (shockwave + knockback + damage, 1.2s cooldown). Every 5th tick (~2 Hz)
 *   a filtered DHUD HP bar is broadcast at y=0.12.
 * - Zone Studio adapter (`storageNamespace: "boss_zones"`): two-point arena
 *   placement (spawn point + edge point -> arenaRadius), 12-segment ring +
 *   spawn pillar + selected bounding-box wireframes, fine-tune/settings menu
 *   items, live non-lethal test boss, per-map persistence + JSON export.
 *   Trigger modes: proximity_box (trigger box + entity_touch), bsp_trigger
 *   (entity_touch/entity_use on targetname), final_hold
 *   (`core.on("trigger_activated")`), manual (admin command).
 *
 * Commands: `reze_boss_start [zoneId|preset]`, `reze_boss_here [preset]`,
 * `reze_boss_stop`, `reze_boss_status` (server console + in-game admins) and
 * chat `/boss [start|here|stop|status|edit]`.
 */

import * as reze from "reze";
import * as cfg from "../core/config.js";
import * as core from "../core/engine.js";
import * as econ from "../modules/economy.js";
import * as hud from "../modules/hud.js";
import * as admin from "../modules/admin.js";
import * as zoneEditor from "../modules/zone_editor.js";
import * as director from "../modules/director.js";
import {
  centroidOf,
  clamp,
  makeCancellable,
  numOrUndef,
  outPrint,
  precacheSoundSafe as sharedPrecacheSoundSafe,
  stripQuotes,
  toVec3,
  tokenizeArgs,
} from "../core/utils.js";
import * as abilities from "./boss_abilities.js";
import * as bossAi from "./boss_ai.js";
import * as objectives from "./boss_objectives.js";
import { createBossState } from "./bosses/state.js";
import { createBossZoneModule } from "./bosses/zones.js";
import { createBossLifecycleModule } from "./bosses/lifecycle.js";
import { createBossRuntimeModule } from "./bosses/runtime.js";

const SPR_SHOCKWAVE = "sprites/shockwave.spr";
const SPR_LASERBEAM = "sprites/laserbeam.spr";
const SND_FALLBACK = "buttons/blip1.wav";

const SPR_XEN_PORTAL = "sprites/exit1.spr";
const SPR_XEN_FLARE = "sprites/b-tele1.spr";
const SPR_XEN_BEAM = "sprites/xenobeam.spr";
const SPR_LGTNING = "sprites/lgtning.spr";
const SND_XEN_OPEN = "ambience/port_suckin1.wav";
const SND_XEN_CHARGE = "debris/beamstart7.wav";
const SND_XEN_ARRIVE = "debris/beamstart15.wav";

export const PRESETS = {
  gargantua: {
    name: "Gargantua",
    model: "models/garg.mdl",
    mins: { x: -40, y: -40, z: 0 },
    maxs: { x: 40, y: 40, z: 128 },
    hoverZ: 0,
    seq: { idle: 2, walk: 4, run: 5, attack: 8, die: 14, stomp: 9, cast: 6, enrage: 7, flinch: 12 },
    baseHp: 6000,
    hpPerHuman: 700,
    moveSpeed: 225,
    meleeRange: 115,
    meleeDamage: 28,
    meleeKnockback: 420,
    color: { r: 255, g: 90, b: 30 },
    sounds: { spawn: "garg/gar_alert1.wav", attack: "garg/gar_attack1.wav", die: "garg/gar_die1.wav" },
  },
  controller: {
    name: "Xen Overlord",
    model: "models/controller.mdl",
    mins: { x: -28, y: -28, z: -32 },
    maxs: { x: 28, y: 28, z: 40 },
    hoverZ: 56,
    seq: { idle: 15, walk: 16, run: 17, attack: 0, die: 18, stomp: 1, cast: 5, enrage: 2, flinch: 6 },
    baseHp: 4500,
    hpPerHuman: 600,
    moveSpeed: 225,
    meleeRange: 105,
    meleeDamage: 22,
    meleeKnockback: 380,
    color: { r: 170, g: 70, b: 255 },
    sounds: { spawn: "controller/con_alert1.wav", attack: "controller/con_attack1.wav", die: "controller/con_die1.wav" },
  },
  agrunt: {
    name: "Alien Ravager",
    model: "models/agrunt.mdl",
    mins: { x: -28, y: -28, z: 0 },
    maxs: { x: 28, y: 28, z: 76 },
    hoverZ: 0,
    seq: { idle: 0, walk: 2, run: 3, attack: 8, die: 24, stomp: 1, cast: 19, enrage: 1, flinch: 6 },
    baseHp: 4000,
    hpPerHuman: 550,
    moveSpeed: 250,
    meleeRange: 95,
    meleeDamage: 20,
    meleeKnockback: 340,
    color: { r: 60, g: 240, b: 120 },
    sounds: { spawn: "agrunt/ag_alert1.wav", attack: "agrunt/ag_attack1.wav", die: "agrunt/ag_die1.wav" },
  },
  gonarch: {
    name: "Gonarch Matriarch",
    model: "models/big_mom.mdl",
    mins: { x: -48, y: -48, z: 0 },
    maxs: { x: 48, y: 48, z: 104 },
    hoverZ: 0,
    seq: { idle: 0, walk: 2, run: 3, attack: 5, die: 4, stomp: 13, cast: 9, enrage: 13, flinch: 10 },
    baseHp: 8000,
    hpPerHuman: 850,
    moveSpeed: 205,
    meleeRange: 125,
    meleeDamage: 30,
    meleeKnockback: 480,
    color: { r: 255, g: 180, b: 40 },
    sounds: { spawn: "garg/gar_alert2.wav", attack: "garg/gar_attack2.wav", die: "garg/gar_die2.wav" },
  },
};

export const PRESET_KEYS = Object.keys(PRESETS);

/**
 * Register a custom boss preset (adds to `PRESETS` and `PRESET_KEYS`, and
 * optionally binds an ability kit in `PRESET_ABILITIES`). Returns `unregister()`.
 */
export function registerBossPreset(key, presetDef) {
  const k = String(key || "").trim().toLowerCase();
  if (!k) throw new TypeError("registerBossPreset(key, presetDef) requires a non-empty key");
  if (!presetDef || typeof presetDef !== "object") {
    throw new TypeError(`Boss preset '${k}' requires a definition object`);
  }
  const model = String(presetDef.model || "").trim();
  const name = String(presetDef.name || k).trim() || k;
  if (!model) throw new TypeError(`Boss preset '${k}' requires a model path`);

  const normalized = {
    name,
    model,
    mins: presetDef.mins || { x: -36, y: -36, z: 0 },
    maxs: presetDef.maxs || { x: 36, y: 36, z: 96 },
    hoverZ: Number(presetDef.hoverZ) || 0,
    seq: {
      idle: 0,
      walk: 1,
      run: 2,
      attack: 3,
      die: 4,
      ...(presetDef.seq && typeof presetDef.seq === "object" ? presetDef.seq : {}),
    },
    baseHp: Math.max(100, Number(presetDef.baseHp) || 5000),
    hpPerHuman: Math.max(0, Number(presetDef.hpPerHuman) || 600),
    moveSpeed: Math.max(50, Number(presetDef.moveSpeed) || 220),
    meleeRange: Math.max(32, Number(presetDef.meleeRange) || 110),
    meleeDamage: Math.max(1, Number(presetDef.meleeDamage) || 25),
    meleeKnockback: Math.max(0, Number(presetDef.meleeKnockback) || 380),
    color: presetDef.color || { r: 255, g: 120, b: 60 },
    sounds: {
      spawn: presetDef.sounds?.spawn || SND_FALLBACK,
      attack: presetDef.sounds?.attack || SND_FALLBACK,
      die: presetDef.sounds?.die || SND_FALLBACK,
    },
  };

  PRESETS[k] = normalized;
  if (!PRESET_KEYS.includes(k)) PRESET_KEYS.push(k);
  if (Array.isArray(presetDef.abilities)) {
    abilities.PRESET_ABILITIES[k] = presetDef.abilities.map((a) => String(a || "").trim()).filter(Boolean);
  }

  return () => {
    if (PRESETS[k] === normalized) {
      delete PRESETS[k];
      const idx = PRESET_KEYS.indexOf(k);
      if (idx >= 0) PRESET_KEYS.splice(idx, 1);
      delete abilities.PRESET_ABILITIES[k];
    }
  };
}

const TRIGGER_MODES = ["proximity_box", "bsp_trigger", "final_hold", "manual"];
export { TRIGGER_MODES };
const ZONE_MIN_RADIUS = 160;
const ZONE_MAX_RADIUS = 1200;
const ZONE_MIN_BASE_HP = 500;
const ZONE_MAX_BASE_HP = 250000;
const ZONE_MAX_HP_PER_HUMAN = 25000;
const ZONE_MIN_SPEED = 60;
const ZONE_MAX_SPEED = 420;
const ZONE_MAX_TRIGGER_DELAY = 30;

const DEFAULT_ARENA_RADIUS = 380;
const SPAWN_AHEAD_DIST = 260;
const KILL_DESTROY_DELAY_MS = 2500;
const TEST_BOSS_TIMEOUT_MS = 12000;
const RING_SEGMENTS = 12;

const state = createBossState();

function fmtInt(n) {
  const s = String(Math.max(0, Math.round(Number(n) || 0)));
  let out = "";
  for (let i = 0; i < s.length; i++) {
    if (i > 0 && (s.length - i) % 3 === 0) out += ",";
    out += s[i];
  }
  return out;
}

function hasBossApi() {
  return Boolean(
    reze.entities &&
      typeof reze.entities.createBoss === "function" &&
      typeof reze.entities.destroyBoss === "function"
  );
}

function aliveHumanCount() {
  return reze.players.alive().filter((p) => core.isHuman(p.id)).length;
}

function isTriggerStateAllowed(player = null) {
  const st = core.getState();
  if (st === core.State.ACTIVE) return true;
  if (st === core.State.WAITING && player && !player.bot && !player.hltv) return true;
  return false;
}

function precacheSoundSafe(path) {
  return sharedPrecacheSoundSafe(path, SND_FALLBACK);
}

function broadcastDhud(text, color, holdTime = 2.5, priority = hud.BannerPriority.OBJECTIVE) {
  hud.showBanner(0, text, {
    priority,
    r: color?.r ?? 255,
    g: color?.g ?? 255,
    b: color?.b ?? 255,
    holdTime,
    fadeIn: 0.05,
    fadeOut: 0.3,
  });
}

function precacheAssets() {
  state.sprShockwave = reze.server.precacheModel(SPR_SHOCKWAVE);
  state.sprLaserbeam = reze.server.precacheModel(SPR_LASERBEAM);
  state.sprXenPortal = reze.server.precacheModel(SPR_XEN_PORTAL);
  state.sprXenFlare = reze.server.precacheModel(SPR_XEN_FLARE);
  state.sprXenBeam = reze.server.precacheModel(SPR_XEN_BEAM);
  state.sprLgtning = reze.server.precacheModel(SPR_LGTNING);
  if (reze.worldUi && typeof reze.worldUi.precache === "function") {
    reze.worldUi.precache();
  }
  reze.server.precacheSound(SND_XEN_OPEN);
  reze.server.precacheSound(SND_XEN_CHARGE);
  reze.server.precacheSound(SND_XEN_ARRIVE);
  for (const key of PRESET_KEYS) {
    const p = PRESETS[key];
    reze.server.precacheModel(p.model);
    state.presetSounds[key] = {
      spawn: precacheSoundSafe(p.sounds.spawn),
      attack: precacheSoundSafe(p.sounds.attack),
      die: precacheSoundSafe(p.sounds.die),
    };
  }
}

// Zones receive lifecycle callbacks before the lifecycle API exists, avoiding a
// creation cycle; every callback resolves this mutable reference at call time.
const BOSS_CONSTANTS = {
  TRIGGER_MODES,
  ZONE_MIN_RADIUS,
  ZONE_MAX_RADIUS,
  ZONE_MIN_BASE_HP,
  ZONE_MAX_BASE_HP,
  ZONE_MAX_HP_PER_HUMAN,
  ZONE_MIN_SPEED,
  ZONE_MAX_SPEED,
  ZONE_MAX_TRIGGER_DELAY,
  DEFAULT_ARENA_RADIUS,
  SPAWN_AHEAD_DIST,
  KILL_DESTROY_DELAY_MS,
  TEST_BOSS_TIMEOUT_MS,
  RING_SEGMENTS,
  SND_FALLBACK,
  SND_XEN_OPEN,
  SND_XEN_CHARGE,
  SND_XEN_ARRIVE,
};

let lifecycleApi = null;
const zonesApi = createBossZoneModule({
  deps: { reze, cfg, core, zoneEditor, director, objectives },
  helpers: { clamp, numOrUndef, toVec3, broadcastDhud, outPrint, isTriggerStateAllowed },
  constants: BOSS_CONSTANTS,
  state,
  presets: { PRESETS, PRESET_KEYS },
  callbacks: {
    isEnabled: () => lifecycleApi.isEnabled(),
    spawnBoss: (...args) => lifecycleApi.spawnBoss(...args),
    despawnBoss: (...args) => lifecycleApi.despawnBoss(...args),
  },
});

lifecycleApi = createBossLifecycleModule({
  deps: { reze, cfg, core, econ, abilities, bossAi, objectives },
  helpers: {
    clamp,
    numOrUndef,
    toVec3,
    fmtInt,
    makeCancellable,
    broadcastDhud,
    aliveHumanCount,
    getZoneById: zonesApi.getZoneById,
    checkProximityBoxTriggers: zonesApi.checkProximityBoxTriggers,
    hasBossApi,
  },
  constants: BOSS_CONSTANTS,
  state,
  presets: PRESETS,
});

const runtimeApi = createBossRuntimeModule({
  deps: { reze, cfg, core, hud, admin, zoneEditor, objectives, abilities },
  helpers: { numOrUndef, centroidOf, stripQuotes, tokenizeArgs, outPrint, hasBossApi, precacheAssets },
  constants: BOSS_CONSTANTS,
  state,
  presets: PRESETS,
  zones: zonesApi,
  lifecycle: lifecycleApi,
});

/**
 * Normalize a stored boss zone with bounded geometry, preset, trigger, and HP
 * defaults. Returns the normalized zone.
 */
export function normalizeBossZone(raw, idx = 0) {
  return zonesApi.normalizeBossZone(raw, idx);
}

/**
 * Build a boss arena from a spawn point and radius-edge point, deriving floor
 * height and applying optional preset/editor metadata.
 */
export function createBossZoneFromTwoPoints(spawnPos, edgePos, opts = {}) {
  return zonesApi.createBossZoneFromTwoPoints(spawnPos, edgePos, opts);
}

/** Return a shallow copy of the currently loaded boss-zone list. */
export function getBossZones() {
  return zonesApi.getBossZones();
}

/** Return the loaded boss zone with `zoneId`, or `null`. */
export function getZoneById(zoneId) {
  return zonesApi.getZoneById(zoneId);
}

/** Serialize loaded zones as the config-shaped `{ bosses: { zones } }` JSON. */
export function exportBossZonesJson() {
  return zonesApi.exportBossZonesJson();
}

/**
 * Reload and normalize boss zones from Zone Studio or config, then rebuild
 * proximity trigger entities. Returns the active zone list.
 */
export function reloadBossZones() {
  return zonesApi.reloadBossZones();
}

/**
 * Draw one boss arena's ring, spawn, and selection wireframe for Zone Studio,
 * using a custom line callback or the supplied beam sprite.
 */
export function renderBossZoneWireframe(playerId, zone, sprBeam, selected, drawLine) {
  return zonesApi.renderBossZoneWireframe(playerId, zone, sprBeam, selected, drawLine);
}

/**
 * Mutate one normalized zone through a supported editor field/delta operation.
 * Returns the zone, or `null` for invalid input.
 */
export function nudgeBossZone(zone, field, delta) {
  return zonesApi.nudgeBossZone(zone, field, delta);
}

/**
 * Return Zone Studio menu actions for preset, arena, floor, speed, HP, and
 * hover-height fine tuning.
 */
export function getFineTuneItems(zone, session) {
  return zonesApi.getFineTuneItems(zone, session);
}

/**
 * Return Zone Studio menu actions for trigger mode, BSP source, delays,
 * intensity, and boss presentation settings.
 */
export function getSettingsItems(zone, session) {
  return zonesApi.getSettingsItems(zone, session);
}

/**
 * Spawn a reduced non-lethal test boss for the zone and invoke `onDone` when the
 * test ends or cannot start.
 */
export function onTestZone(playerId, zone, onDone) {
  return zonesApi.onTestZone(playerId, zone, onDone);
}

/**
 * Poll armed proximity zones for eligible alive players and schedule matching
 * boss spawns. `opts.ignoreState` may bypass normal round-state checks.
 */
export function checkProximityBoxTriggers(opts = {}) {
  return zonesApi.checkProximityBoxTriggers(opts);
}

/** Return whether the arena boss addon is enabled by configuration. */
export function isEnabled() {
  return lifecycleApi.isEnabled();
}

/** Return the active boss record for an entity ID, or `null`. */
export function getBoss(entId) {
  return lifecycleApi.getBoss(entId);
}

/** Return a snapshot array of every tracked active or dying boss record. */
export function getActiveBosses() {
  return lifecycleApi.getActiveBosses();
}

/** Return whether at least one boss record is currently in its active state. */
export function isAnyBossActive() {
  return lifecycleApi.isAnyBossActive();
}

/**
 * Spawn and register a configured boss from options or a zone-like object.
 * Returns the boss record, or `null` when disabled, unsupported, or invalid.
 */
export function spawnBoss(optsOrZone) {
  return lifecycleApi.spawnBoss(optsOrZone);
}

/**
 * Spawn a boss ahead of a connected player's current aim using optional
 * overrides. Returns the boss record, or `null` on failure.
 */
export function spawnBossAtPlayer(playerId, opts = {}) {
  return lifecycleApi.spawnBossAtPlayer(playerId, opts);
}

/**
 * Apply guarded boss damage, track the attacker contribution, and trigger death
 * at zero HP. Returns the current remaining HP (or zero if not found).
 */
export function damageBoss(entId, attackerId, rawDamage) {
  return lifecycleApi.damageBoss(entId, attackerId, rawDamage);
}

/**
 * Begin a boss's death sequence, award participants, emit events, and schedule
 * entity cleanup. Repeated calls on a dying/invalid boss are no-ops.
 */
export function killBoss(boss, killerId) {
  return lifecycleApi.killBoss(boss, killerId);
}

/**
 * Immediately remove every tracked boss and clear associated AI, ability,
 * objective, and world-UI state.
 */
export function despawnAllBosses() {
  return lifecycleApi.despawnAllBosses();
}

/**
 * Trigger a named ability for a boss record or entity ID.
 * Returns the ability controller's acceptance result.
 */
export function triggerBossAbility(bossOrEntId, abilityKey, target = null) {
  return lifecycleApi.triggerBossAbility(bossOrEntId, abilityKey, target);
}

export { registerBossAbility, getAbilityKeys } from "./boss_abilities.js";

/** Return the boss ability controller snapshot for an entity ID. */
export function getBossAbilityState(entId) {
  return lifecycleApi.getBossAbilityState(entId);
}

/** Return a read-only AI state snapshot for an entity ID. */
export function getBossAiState(entId) {
  return lifecycleApi.getBossAiState(entId);
}

/** Return whether active boss objective locks currently prevent escape. */
export function isEscapeLockedByBoss() {
  return lifecycleApi.isEscapeLockedByBoss();
}

/** Return the number of active boss locks on escape objectives. */
export function getActiveBossLockCount() {
  return lifecycleApi.getActiveBossLockCount();
}

/** Return the number of active spawned boss objective structures. */
export function getActiveBossStructureCount() {
  return lifecycleApi.getActiveBossStructureCount();
}

/** Return the number of trigger sources currently held for boss objectives. */
export function getHeldTriggerCount() {
  return lifecycleApi.getHeldTriggerCount();
}

/**
 * Initialize assets, abilities, objectives, zones, runtime event handlers, and
 * commands. Repeated calls are handled as no-ops by the lifecycle state.
 */
export function initBosses() {
  return runtimeApi.initBosses();
}

/**
 * Unsubscribe boss runtime listeners, despawn active bosses, clear triggers and
 * fired-zone tracking, and reset initialization state for clean reload.
 */
export function cleanupBosses() {
  return runtimeApi.cleanupBosses();
}

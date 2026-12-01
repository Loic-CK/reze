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
const MELEE_COOLDOWN_SEC = 1.2;
const KILL_DESTROY_DELAY_MS = 2500;
const TEST_BOSS_TIMEOUT_MS = 12000;
const RING_SEGMENTS = 12;
const HP_BAR_WIDTH = 10;

const state = createBossState();

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function stripQuotes(s) {
  const t = String(s || "").trim();
  if (t.length >= 2 && t.startsWith('"') && t.endsWith('"')) {
    return t.slice(1, -1).trim();
  }
  return t;
}

function tokenizeArgs(raw) {
  const tokens = [];
  const s = String(raw || "");
  let i = 0;
  while (i < s.length) {
    while (i < s.length && /\s/.test(s[i])) i++;
    if (i >= s.length) break;
    if (s[i] === '"') {
      i++;
      const start = i;
      while (i < s.length && s[i] !== '"') i++;
      tokens.push(s.slice(start, i));
      if (i < s.length) i++;
    } else {
      const start = i;
      while (i < s.length && !/\s/.test(s[i])) i++;
      tokens.push(s.slice(start, i));
    }
  }
  return tokens;
}

function numOrUndef(...vals) {
  for (const v of vals) {
    if (typeof v === "number" && Number.isFinite(v)) return v;
    if (typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v))) return Number(v);
  }
  return undefined;
}

function toVec3(v) {
  if (!v) return null;
  if (Array.isArray(v)) {
    if (v.length >= 3 && v.slice(0, 3).every((n) => typeof n === "number" && Number.isFinite(n))) {
      return { x: v[0], y: v[1], z: v[2] };
    }
    return null;
  }
  if (
    typeof v === "object" &&
    typeof v.x === "number" && Number.isFinite(v.x) &&
    typeof v.y === "number" && Number.isFinite(v.y) &&
    typeof v.z === "number" && Number.isFinite(v.z)
  ) {
    return { x: v.x, y: v.y, z: v.z };
  }
  return null;
}

function centroidOf(points) {
  if (!points || points.length === 0) return null;
  let x = 0;
  let y = 0;
  let z = 0;
  for (const p of points) {
    x += p.x;
    y += p.y;
    z += p.z;
  }
  return { x: x / points.length, y: y / points.length, z: z / points.length };
}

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

function outPrint(actorId, line) {
  if (actorId === 0) {
    reze.server.print(`${line}\n`);
  } else {
    const p = reze.players.byId(actorId);
    if (p && p.connected) {
      p.consolePrint(`${line}\n`);
    }
  }
}

function precacheSoundSafe(path) {
  const chosen = reze.server.fileExists(path) ? path : SND_FALLBACK;
  reze.server.precacheSound(chosen);
  return chosen;
}

function precacheAssets() {
  state.sprShockwave = reze.server.precacheModel(SPR_SHOCKWAVE);
  state.sprLaserbeam = reze.server.precacheModel(SPR_LASERBEAM);
  state.sprXenPortal = reze.server.precacheModel(SPR_XEN_PORTAL);
  state.sprXenFlare = reze.server.precacheModel(SPR_XEN_FLARE);
  state.sprXenBeam = reze.server.precacheModel(SPR_XEN_BEAM);
  state.sprLgtning = reze.server.precacheModel(SPR_LGTNING);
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

function broadcastDhud(text, color, holdTime = 2.5, y = 0.25) {
  for (const p of reze.players.all()) {
    if (!p.connected || p.bot || p.hltv) continue;
    if (!hud.isHudEnabled(p.id)) continue;
    p.dhud(
      { r: color.r, g: color.g, b: color.b, x: -1.0, y, holdTime, fadeIn: 0.05, fadeOut: 0.3 },
      text
    );
  }
}

let lifecycleApi = null;
const zonesApi = createBossZoneModule({
  reze,
  cfg,
  core,
  zoneEditor,
  director,
  objectives,
  state,
  PRESETS,
  PRESET_KEYS,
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
  TEST_BOSS_TIMEOUT_MS,
  RING_SEGMENTS,
  clamp,
  numOrUndef,
  toVec3,
  broadcastDhud,
  outPrint,
  isEnabled: () => lifecycleApi.isEnabled(),
  isTriggerStateAllowed,
  spawnBoss: (...args) => lifecycleApi.spawnBoss(...args),
  despawnBoss: (...args) => lifecycleApi.despawnBoss(...args),
});

lifecycleApi = createBossLifecycleModule({
  reze,
  cfg,
  core,
  econ,
  abilities,
  bossAi,
  objectives,
  state,
  PRESETS,
  ZONE_MIN_RADIUS,
  ZONE_MAX_RADIUS,
  ZONE_MIN_BASE_HP,
  ZONE_MAX_BASE_HP,
  ZONE_MAX_HP_PER_HUMAN,
  ZONE_MIN_SPEED,
  ZONE_MAX_SPEED,
  DEFAULT_ARENA_RADIUS,
  SPAWN_AHEAD_DIST,
  MELEE_COOLDOWN_SEC,
  KILL_DESTROY_DELAY_MS,
  HP_BAR_WIDTH,
  SND_FALLBACK,
  SND_XEN_OPEN,
  SND_XEN_CHARGE,
  SND_XEN_ARRIVE,
  clamp,
  numOrUndef,
  toVec3,
  fmtInt,
  broadcastDhud,
  aliveHumanCount,
  getZoneById: zonesApi.getZoneById,
  checkProximityBoxTriggers: zonesApi.checkProximityBoxTriggers,
  hasBossApi,
});

const runtimeApi = createBossRuntimeModule({
  reze,
  cfg,
  core,
  admin,
  zoneEditor,
  objectives,
  abilities,
  state,
  PRESETS,
  TRIGGER_MODES,
  numOrUndef,
  centroidOf,
  stripQuotes,
  tokenizeArgs,
  outPrint,
  hasBossApi,
  precacheAssets,
  zones: zonesApi,
  lifecycle: lifecycleApi,
});

export function normalizeBossZone(raw, idx = 0) {
  return zonesApi.normalizeBossZone(raw, idx);
}

export function createBossZoneFromTwoPoints(spawnPos, edgePos, opts = {}) {
  return zonesApi.createBossZoneFromTwoPoints(spawnPos, edgePos, opts);
}

export function getBossZones() {
  return zonesApi.getBossZones();
}

export function getZoneById(zoneId) {
  return zonesApi.getZoneById(zoneId);
}

export function exportBossZonesJson() {
  return zonesApi.exportBossZonesJson();
}

export function reloadBossZones() {
  return zonesApi.reloadBossZones();
}

export function renderBossZoneWireframe(playerId, zone, sprBeam, selected, drawLine) {
  return zonesApi.renderBossZoneWireframe(playerId, zone, sprBeam, selected, drawLine);
}

export function nudgeBossZone(zone, field, delta) {
  return zonesApi.nudgeBossZone(zone, field, delta);
}

export function getFineTuneItems(zone, session) {
  return zonesApi.getFineTuneItems(zone, session);
}

export function getSettingsItems(zone, session) {
  return zonesApi.getSettingsItems(zone, session);
}

export function onTestZone(playerId, zone, onDone) {
  return zonesApi.onTestZone(playerId, zone, onDone);
}

export function checkProximityBoxTriggers(opts = {}) {
  return zonesApi.checkProximityBoxTriggers(opts);
}

export function isEnabled() {
  return lifecycleApi.isEnabled();
}

export function getBoss(entId) {
  return lifecycleApi.getBoss(entId);
}

export function getActiveBosses() {
  return lifecycleApi.getActiveBosses();
}

export function isAnyBossActive() {
  return lifecycleApi.isAnyBossActive();
}

export function spawnBoss(optsOrZone) {
  return lifecycleApi.spawnBoss(optsOrZone);
}

export function spawnBossAtPlayer(playerId, opts = {}) {
  return lifecycleApi.spawnBossAtPlayer(playerId, opts);
}

export function damageBoss(entId, attackerId, rawDamage) {
  return lifecycleApi.damageBoss(entId, attackerId, rawDamage);
}

export function killBoss(boss, killerId) {
  return lifecycleApi.killBoss(boss, killerId);
}

export function despawnAllBosses() {
  return lifecycleApi.despawnAllBosses();
}

export function triggerBossAbility(bossOrEntId, abilityKey, target = null) {
  return lifecycleApi.triggerBossAbility(bossOrEntId, abilityKey, target);
}

export function getBossAbilityState(entId) {
  return lifecycleApi.getBossAbilityState(entId);
}

export function getBossAiState(entId) {
  return lifecycleApi.getBossAiState(entId);
}

export function isEscapeLockedByBoss() {
  return lifecycleApi.isEscapeLockedByBoss();
}

export function getActiveBossLockCount() {
  return lifecycleApi.getActiveBossLockCount();
}

export function getActiveBossStructureCount() {
  return lifecycleApi.getActiveBossStructureCount();
}

export function getHeldTriggerCount() {
  return lifecycleApi.getHeldTriggerCount();
}

export function initBosses() {
  return runtimeApi.initBosses();
}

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
import * as objectives from "./boss_objectives.js";

// ============================================================================
// Constants & Boss Presets (stock HL/CS 1.6 models — no custom downloads)
// ============================================================================

const SPR_SHOCKWAVE = "sprites/shockwave.spr"; // stock CS 1.6 sprite (valve/cstrike GCF)
const SPR_LASERBEAM = "sprites/laserbeam.spr"; // stock CS 1.6 sprite (valve/cstrike GCF)
const SND_FALLBACK = "buttons/blip1.wav"; // stock fallback when a monster sound is absent

export const PRESETS = {
  gargantua: {
    name: "Gargantua",
    model: "models/garg.mdl",
    mins: { x: -40, y: -40, z: 0 },
    maxs: { x: 40, y: 40, z: 128 },
    hoverZ: 0,
    seq: { idle: 2, walk: 4, run: 5, attack: 8, die: 14, stomp: 9, cast: 6, enrage: 7 },
    baseHp: 6000,
    hpPerHuman: 700,
    moveSpeed: 175,
    meleeRange: 115,
    meleeDamage: 35,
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
    seq: { idle: 15, walk: 9, run: 17, attack: 0, die: 18, stomp: 1, cast: 5, enrage: 2 },
    baseHp: 4500,
    hpPerHuman: 600,
    moveSpeed: 210,
    meleeRange: 105,
    meleeDamage: 28,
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
    seq: { idle: 0, walk: 2, run: 3, attack: 8, die: 24, stomp: 1, cast: 19, enrage: 1 },
    baseHp: 4000,
    hpPerHuman: 550,
    moveSpeed: 225,
    meleeRange: 95,
    meleeDamage: 25,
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
    seq: { idle: 0, walk: 2, run: 3, attack: 5, die: 4, stomp: 13, cast: 9, enrage: 13 },
    baseHp: 8000,
    hpPerHuman: 850,
    moveSpeed: 150,
    meleeRange: 125,
    meleeDamage: 40,
    meleeKnockback: 480,
    color: { r: 255, g: 180, b: 40 },
    sounds: { spawn: "garg/gar_alert2.wav", attack: "garg/gar_attack2.wav", die: "garg/gar_die2.wav" },
  },
};

export const PRESET_KEYS = Object.keys(PRESETS);

// Zone Studio boss-arena schema clamps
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

// ============================================================================
// Module State
// ============================================================================

let initialized = false;
let sprShockwave = 0;
let sprLaserbeam = 0;
const presetSounds = {}; // presetKey -> { spawn, attack, die } (fileExists-resolved)

const activeBosses = new Map(); // entId -> boss state
let bossZones = []; // normalized boss zones for the current map
const firedZoneIds = new Set(); // zone ids already fired this round
const zoneTriggerBoxes = new Map(); // proximity trigger entity id -> zone id
const pendingTriggerTimers = new Set(); // reze.setTimeout IDs for delayed zone spawns
let tickCounter = 0;
let unfiredProxCount = 0; // unfired proximity_box zones this round (O(1) 10 Hz sweep gate)
let hasBspZones = false; // any unfired bsp_trigger zone (O(1) entity_touch gate)

// ============================================================================
// Helpers
// ============================================================================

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

// Accepts {x,y,z} or [x,y,z]; returns a fresh Vec3 or null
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

// 1,234,567 integer formatting for HUD strings (locale-independent)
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

// Trigger gate: zones only fire during ACTIVE, or in WAITING for a non-bot
// human (solo server owner testing alone). Bots/HLTV never trigger zones.
function isTriggerStateAllowed(player = null) {
  const st = core.getState();
  if (st === core.State.ACTIVE) return true;
  // Allow a non-bot human (solo server owner testing alone) to trigger zones in WAITING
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

// ============================================================================
// Precaching (stock GCF models/sprites unconditional; sounds via fileExists)
// ============================================================================

function precacheSoundSafe(path) {
  const chosen = reze.server.fileExists(path) ? path : SND_FALLBACK;
  reze.server.precacheSound(chosen);
  return chosen;
}

function precacheAssets() {
  // Stock sprites/models live in the GCFs, not on disk — precache unconditionally
  sprShockwave = reze.server.precacheModel(SPR_SHOCKWAVE);
  sprLaserbeam = reze.server.precacheModel(SPR_LASERBEAM);
  for (const key of PRESET_KEYS) {
    const p = PRESETS[key];
    reze.server.precacheModel(p.model);
    presetSounds[key] = {
      spawn: precacheSoundSafe(p.sounds.spawn),
      attack: precacheSoundSafe(p.sounds.attack),
      die: precacheSoundSafe(p.sounds.die),
    };
  }
}

// ============================================================================
// HUD Broadcasting (filtered: skip bots & HLTV, honor per-player HUD toggle)
// ============================================================================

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

// ============================================================================
// Saved Boss Zones (Zone Studio "boss" adapter schema + persistence)
// ============================================================================

/**
 * Normalizes a raw zone record into the frozen boss zone schema:
 * { id, label, preset, origin, floorZ, arenaRadius [160,1200],
 *   baseHp [500,250000], hpPerHuman [0,25000], moveSpeed [60,420],
 *   trigger, bspTargetname, triggerDelaySec [0,30],
 *   holdMapTrigger, structures[], humanTeleport, zombieTeleport }.
 * Missing HP/speed fields default to the preset's own values.
 */
export function normalizeBossZone(raw, idx = 0) {
  const r = raw && typeof raw === "object" ? raw : {};
  const i = Number.isFinite(Number(idx)) ? Math.max(0, Math.floor(Number(idx))) : 0;

  const presetKey =
    typeof r.preset === "string" && PRESETS[r.preset.toLowerCase()] ? r.preset.toLowerCase() : "gargantua";
  const preset = PRESETS[presetKey];
  const origin = toVec3(r.origin) || { x: 0, y: 0, z: 0 };
  const floorZ = numOrUndef(r.floorZ, r.floor_z, origin.z - 36) ?? origin.z - 36;

  return {
    id: typeof r.id === "string" && r.id ? r.id : "zone_" + (i + 1),
    label: typeof r.label === "string" && r.label ? r.label : i === 0 ? "Boss Arena" : "Boss Arena " + (i + 1),
    preset: presetKey,
    origin,
    floorZ,
    arenaRadius: clamp(numOrUndef(r.arenaRadius, r.arena_radius, DEFAULT_ARENA_RADIUS) ?? DEFAULT_ARENA_RADIUS, ZONE_MIN_RADIUS, ZONE_MAX_RADIUS),
    baseHp: clamp(numOrUndef(r.baseHp, r.base_hp, preset.baseHp) ?? preset.baseHp, ZONE_MIN_BASE_HP, ZONE_MAX_BASE_HP),
    hpPerHuman: clamp(numOrUndef(r.hpPerHuman, r.hp_per_human, preset.hpPerHuman) ?? preset.hpPerHuman, 0, ZONE_MAX_HP_PER_HUMAN),
    moveSpeed: clamp(numOrUndef(r.moveSpeed, r.move_speed, preset.moveSpeed) ?? preset.moveSpeed, ZONE_MIN_SPEED, ZONE_MAX_SPEED),
    trigger: TRIGGER_MODES.includes(r.trigger) ? r.trigger : "proximity_box",
    bspTargetname: String(r.bspTargetname ?? r.bsp_targetname ?? ""),
    triggerDelaySec: clamp(numOrUndef(r.triggerDelaySec, r.trigger_delay_sec, 0) ?? 0, 0, ZONE_MAX_TRIGGER_DELAY),
    patrolMode: objectives.normalizePatrolMode(r.patrolMode ?? r.patrol_mode),
    waypoints: objectives.normalizeWaypoints(r.waypoints),
    gate: objectives.normalizeGate(r.gate),
    lockEscape: r.lockEscape !== undefined ? Boolean(r.lockEscape) : r.lock_escape !== undefined ? Boolean(r.lock_escape) : true,
    autoWinOnKill: Boolean(r.autoWinOnKill ?? r.auto_win_on_kill ?? false),
    holdMapTrigger: Boolean(r.holdMapTrigger ?? r.hold_map_trigger ?? false),
    structures: typeof objectives.normalizeStructures === "function" ? objectives.normalizeStructures(r.structures) : [],
    humanTeleport: typeof objectives.normalizeTeleportPoint === "function" ? objectives.normalizeTeleportPoint(r.humanTeleport ?? r.human_teleport) : null,
    humanExitTeleport: objectives.normalizeTeleportPoint(raw?.humanExitTeleport ?? raw?.human_exit_teleport),
    zombieTeleport: typeof objectives.normalizeTeleportPoint === "function" ? objectives.normalizeTeleportPoint(r.zombieTeleport ?? r.zombie_teleport) : null,
  };
}

/**
 * Builds a boss arena zone from two editor points: `spawnPos` (Point A, the
 * boss spawn / arena center) and `edgePos` (Point B, the arena edge).
 * Probes the floor below the spawn point and derives the arena radius from
 * the horizontal A->B distance (min 160, max 1200; 380 when A==B).
 */
export function createBossZoneFromTwoPoints(spawnPos, edgePos, opts = {}) {
  const sp = toVec3(spawnPos) || { x: 0, y: 0, z: 0 };
  const ep = toVec3(edgePos) || sp;
  const o = opts && typeof opts === "object" ? opts : {};
  const existingCount = Number.isFinite(Number(o.existingCount))
    ? Math.max(0, Math.floor(Number(o.existingCount)))
    : bossZones.length;

  // Downward floor probe at the spawn point (+48 .. -512, fallback -36)
  const trFloor = reze.entities.traceLine(
    { x: sp.x, y: sp.y, z: sp.z + 48 },
    { x: sp.x, y: sp.y, z: sp.z - 512 },
    0,
    true
  );
  const floorZ = trFloor && !trFloor.allSolid && trFloor.fraction < 1.0 ? trFloor.endPos.z : sp.z - 36;

  const dist = Math.hypot(ep.x - sp.x, ep.y - sp.y);
  const arenaRadius = dist < 64 ? DEFAULT_ARENA_RADIUS : clamp(Math.round(dist), ZONE_MIN_RADIUS, ZONE_MAX_RADIUS);

  return normalizeBossZone(
    {
      id: "zone_" + (existingCount + 1),
      label: existingCount === 0 ? "Boss Arena" : "Boss Arena " + (existingCount + 1),
      preset: "gargantua",
      origin: { x: sp.x, y: sp.y, z: floorZ + 8 },
      floorZ,
      arenaRadius,
      trigger: "proximity_box",
      bspTargetname: "",
      triggerDelaySec: 0,
      patrolMode: "arena",
      waypoints: [],
      gate: null,
      lockEscape: true,
      autoWinOnKill: false,
      holdMapTrigger: false,
      structures: [],
      humanTeleport: null,
      humanExitTeleport: null,
      zombieTeleport: null,
    },
    existingCount
  );
}

export function getBossZones() {
  return bossZones.slice();
}

export function getZoneById(zoneId) {
  return bossZones.find((z) => z.id === zoneId) || null;
}

export function exportBossZonesJson() {
  return JSON.stringify({ bosses: { zones: bossZones } }, null, 2);
}

/**
 * Precedence chain: saved Zone Studio zones -> `bosses.zones` config array.
 * Rebuilds proximity trigger boxes.
 */
export function reloadBossZones() {
  let zones = [];
  try {
    const saved = zoneEditor.loadZones("boss");
    if (Array.isArray(saved) && saved.length > 0) {
      zones = saved.map((z, i) => normalizeBossZone(z, i));
    }
  } catch (err) {
    zones = [];
  }
  if (zones.length === 0) {
    const cfgZones = cfg.get("bosses.zones", null);
    if (Array.isArray(cfgZones) && cfgZones.length > 0) {
      zones = cfgZones.map((z, i) => normalizeBossZone(z, i));
    }
  }
  bossZones = zones;
  if (typeof objectives.syncHoldZones === "function") objectives.syncHoldZones(bossZones);
  // Clear stale fired markers (zones with no live boss) so editing/re-saving
  // zones in /bossedit lets you immediately test walking into them again.
  const liveZoneIds = new Set();
  for (const b of activeBosses.values()) {
    if (b.zoneId) liveZoneIds.add(b.zoneId);
  }
  for (const zid of [...firedZoneIds]) {
    if (!liveZoneIds.has(zid)) firedZoneIds.delete(zid);
  }
  rebuildZoneTriggers();
  recomputeZoneFlags();
  return bossZones;
}

// ============================================================================
// Zone Studio wireframe / menus / nudge / test
// ============================================================================

/**
 * Private per-player 3D wireframe of a boss arena: circular perimeter ring
 * at floorZ+6 (12 segments when selected, 8 otherwise; bright magenta when
 * selected, dim purple otherwise), a gold spawn pillar at the origin, and —
 * when selected — the preset bounding-box wireframe centered at
 * floorZ + preset.hoverZ in the preset's color. Every beam goes through
 * `beam`, which uses the optional `drawLine(a, b, color, width, brightness)`
 * callback when provided and otherwise falls back to
 * `reze.fx.beamPointsTo(playerId, ...)`.
 */
export function renderBossZoneWireframe(playerId, zone, sprBeam, selected, drawLine) {
  if (!zone || !reze.fx) return;
  const spr = sprBeam || sprLaserbeam;
  if (typeof drawLine !== "function" && (!(spr > 0) || typeof reze.fx.beamPointsTo !== "function")) return;

  const preset = PRESETS[zone.preset] || PRESETS.gargantua;
  const o = zone.origin || { x: 0, y: 0, z: 0 };
  const fz = typeof zone.floorZ === "number" ? zone.floorZ : o.z;
  const radius = clamp(zone.arenaRadius || DEFAULT_ARENA_RADIUS, ZONE_MIN_RADIUS, ZONE_MAX_RADIUS);
  const bright = selected ? 235 : 130;
  const ringColor = selected ? { r: 255, g: 60, b: 190 } : { r: 150, g: 50, b: 140 };

  const beam = (a, b, color, width) => {
    if (typeof drawLine === "function") drawLine(a, b, color, width, bright);
    else reze.fx.beamPointsTo?.(playerId, a, b, spr, 3, width, color, bright, 0, 0);
  };

  // Circular arena perimeter ring at floorZ + 6: 12 segments selected, 8 unselected
  const segs = selected ? RING_SEGMENTS : 8;
  let prev = null;
  for (let i = 0; i <= segs; i++) {
    const ang = (i % segs) * ((Math.PI * 2) / segs);
    const pt = { x: o.x + Math.cos(ang) * radius, y: o.y + Math.sin(ang) * radius, z: fz + 6 };
    if (prev) beam(prev, pt, ringColor, selected ? 4 : 3);
    prev = pt;
  }

  // Glowing spawn pillar at the origin (floorZ .. floorZ + 110), gold
  beam({ x: o.x, y: o.y, z: fz }, { x: o.x, y: o.y, z: fz + 110 }, { r: 255, g: 220, b: 40 }, 8);

  if (selected) {
    // Bounding box of preset.mins..preset.maxs centered at the spawn point
    const cx = o.x;
    const cy = o.y;
    const cz = fz + preset.hoverZ;
    const mn = preset.mins;
    const mx = preset.maxs;
    const c = preset.color;
    const bottom = [
      { x: cx + mn.x, y: cy + mn.y, z: cz + mn.z },
      { x: cx + mx.x, y: cy + mn.y, z: cz + mn.z },
      { x: cx + mx.x, y: cy + mx.y, z: cz + mn.z },
      { x: cx + mn.x, y: cy + mx.y, z: cz + mn.z },
    ];
    const top = bottom.map((p) => ({ x: p.x, y: p.y, z: cz + mx.z }));
    for (let i = 0; i < 4; i++) {
      beam(bottom[i], bottom[(i + 1) % 4], c, 3);
      beam(top[i], top[(i + 1) % 4], c, 3);
      beam(bottom[i], top[i], c, 3);
    }
  }

  // Patrol waypoints, corridor, barrier gate & escape-lock marker (selected only)
  objectives.renderObjectivesWireframe(playerId, zone, spr, selected, drawLine);
}

function getZoneSummaryLines(z) {
  if (!z) return [];
  const preset = PRESETS[z.preset] || PRESETS.gargantua;
  return [
    `${z.label} [${z.id}] preset=${z.preset} (${preset.name}) trigger=${z.trigger}` +
      (z.trigger === "bsp_trigger"
        ? ` target='${zoneEditor.formatBspSource ? zoneEditor.formatBspSource(z.bspTargetname) : z.bspTargetname}'`
        : "") +
      ` delay=${z.triggerDelaySec}s`,
    `arena: radius=${Math.round(z.arenaRadius)} floorZ=${Math.round(z.floorZ)} ` +
      `hp=${Math.round(z.baseHp)}+${Math.round(z.hpPerHuman)}/human speed=${Math.round(z.moveSpeed)}`,
    `path: ${z.patrolMode || "arena"} (${Array.isArray(z.waypoints) ? z.waypoints.length : 0} wps) | ` +
      `gate: ${z.gate ? "ON" : "off"} | lockEscape: ${z.lockEscape !== false ? "ON" : "off"}` +
      (z.autoWinOnKill ? " | autoWin: ON" : "") +
      (z.holdMapTrigger ? " | holdTimer: ON" : "") +
      (Array.isArray(z.structures) && z.structures.length > 0 ? ` | structs: ${z.structures.length}` : "") +
      (z.humanTeleport || z.zombieTeleport || z.humanExitTeleport ? ` | tp: ${z.humanTeleport ? "H" : ""}${z.zombieTeleport ? "Z" : ""}${z.humanExitTeleport ? "E" : ""}` : ""),
  ];
}

/**
 * Nudges one boss-zone field; returns the updated zone (or null for unknown
 * fields). Supported: preset (cycle or explicit key — also refreshes
 * baseHp/hpPerHuman/moveSpeed from the preset), arenaRadius, floorZ, baseHp,
 * hpPerHuman, moveSpeed, trigger (cycle or explicit string), bspTargetname,
 * triggerDelaySec.
 */
export function nudgeBossZone(zone, field, delta) {
  if (!zone) return null;
  const z = zone;
  const d = Number(delta);
  switch (String(field)) {
    case "preset": {
      if (typeof delta === "string" && PRESETS[delta.toLowerCase()]) {
        z.preset = delta.toLowerCase();
      } else {
        const cur = PRESET_KEYS.indexOf(z.preset);
        const step = Number.isFinite(d) ? Math.round(d) : 1;
        const ni = (((cur < 0 ? 0 : cur) + step) % PRESET_KEYS.length + PRESET_KEYS.length) % PRESET_KEYS.length;
        z.preset = PRESET_KEYS[ni];
      }
      // Switching/cycling the preset also adopts its HP & speed stats
      const p = PRESETS[z.preset];
      z.baseHp = p.baseHp;
      z.hpPerHuman = p.hpPerHuman;
      z.moveSpeed = p.moveSpeed;
      break;
    }
    case "arenaRadius":
      z.arenaRadius = clamp(
        (z.arenaRadius || DEFAULT_ARENA_RADIUS) + (Number.isFinite(d) ? d : 0),
        ZONE_MIN_RADIUS,
        ZONE_MAX_RADIUS
      );
      break;
    case "floorZ": {
      const dz = Number.isFinite(d) ? d : 0;
      z.floorZ = (z.floorZ || 0) + dz;
      if (z.origin) z.origin = { ...z.origin, z: z.floorZ + 8 };
      break;
    }
    case "baseHp":
      z.baseHp = clamp((z.baseHp || 6000) + (Number.isFinite(d) ? d : 0), ZONE_MIN_BASE_HP, ZONE_MAX_BASE_HP);
      break;
    case "hpPerHuman":
      z.hpPerHuman = clamp((z.hpPerHuman || 0) + (Number.isFinite(d) ? d : 0), 0, ZONE_MAX_HP_PER_HUMAN);
      break;
    case "moveSpeed":
      z.moveSpeed = clamp((z.moveSpeed || 175) + (Number.isFinite(d) ? d : 0), ZONE_MIN_SPEED, ZONE_MAX_SPEED);
      break;
    case "trigger": {
      if (typeof delta === "string" && TRIGGER_MODES.includes(delta)) {
        z.trigger = delta;
      } else {
        const cur = TRIGGER_MODES.indexOf(z.trigger);
        const step = Number.isFinite(d) ? Math.round(d) : 1;
        const ni = (((cur < 0 ? 0 : cur) + step) % TRIGGER_MODES.length + TRIGGER_MODES.length) % TRIGGER_MODES.length;
        z.trigger = TRIGGER_MODES[ni];
      }
      break;
    }
    case "bspTargetname":
      z.bspTargetname = String(delta ?? z.bspTargetname ?? "");
      break;
    case "triggerDelaySec":
      z.triggerDelaySec = clamp((z.triggerDelaySec || 0) + (Number.isFinite(d) ? d : 0), 0, ZONE_MAX_TRIGGER_DELAY);
      break;
    case "holdMapTrigger":
      z.holdMapTrigger = !z.holdMapTrigger;
      break;
    default:
      return null;
  }
  return z;
}

/** Fine-tune menu entries: { id, label, field, delta } consumed by the studio. */
export function getFineTuneItems(zone, session) {
  const z = zone || {};
  const preset = PRESETS[z.preset] || PRESETS.gargantua;
  return [
    { id: "preset+", label: `Cycle Preset (now: ${preset.name})`, field: "preset", delta: 1 },
    { id: "radius+", label: `Arena Radius +32 (now ${Math.round(z.arenaRadius || DEFAULT_ARENA_RADIUS)})`, field: "arenaRadius", delta: 32 },
    { id: "radius-", label: "Arena Radius -32", field: "arenaRadius", delta: -32 },
    { id: "floor+", label: "FloorZ +4", field: "floorZ", delta: 4 },
    { id: "floor-", label: "FloorZ -4", field: "floorZ", delta: -4 },
    { id: "hp+", label: `Base HP +2000 (now ${Math.round(z.baseHp ?? preset.baseHp)})`, field: "baseHp", delta: 2000 },
    { id: "hp-", label: "Base HP -2000", field: "baseHp", delta: -2000 },
    { id: "hph+", label: `HP/Human +250 (now ${Math.round(z.hpPerHuman ?? preset.hpPerHuman)})`, field: "hpPerHuman", delta: 250 },
    { id: "hph-", label: "HP/Human -250", field: "hpPerHuman", delta: -250 },
    { id: "speed+", label: `Move Speed +20 (now ${Math.round(z.moveSpeed ?? preset.moveSpeed)})`, field: "moveSpeed", delta: 20 },
    { id: "speed-", label: "Move Speed -20", field: "moveSpeed", delta: -20 },
  ];
}

/** Settings menu entries: trigger mode cycle, BSP aim-bind/picker, trigger delay. */
export function getSettingsItems(zone, session) {
  const z = zone || {};
  const bspNow = zoneEditor.formatBspSource ? zoneEditor.formatBspSource(z.bspTargetname) : z.bspTargetname || "(none)";
  return [
    { id: "mode", label: `Cycle Trigger Mode (now: ${z.trigger || "proximity_box"})`, field: "trigger", delta: 1 },
    { id: "bsp_aim", label: "Bind Aimed / Nearby Map Object (Crosshair)", field: "bspTargetname", delta: "" },
    { id: "bsp", label: `Pick Nearest BSP Trigger... (now: ${bspNow})`, field: "bspTargetname", delta: "" },
    { id: "delay+", label: `Trigger Delay +2s (now ${Math.round(z.triggerDelaySec || 0)}s)`, field: "triggerDelaySec", delta: 2 },
    { id: "delay-", label: "Trigger Delay -2s", field: "triggerDelaySec", delta: -2 },
    {
      id: "hold_trigger",
      label: `Hold Map Trigger Until Boss Dies (now ${z.holdMapTrigger ? "ON" : "OFF"})`,
      field: "holdMapTrigger",
      delta: 1,
    },
  ];
}

/**
 * Live test preview: spawns a real boss at the zone with testMode:true,
 * baseHp 1500, hpPerHuman 0. The test stops automatically on kill (via
 * `killBoss` -> `boss.onDone`) or after a 12s timeout; `onDone` is invoked
 * exactly once either way.
 */
export function onTestZone(playerId, zone, onDone) {
  const done = typeof onDone === "function" ? onDone : () => {};
  if (!zone) {
    done();
    return;
  }
  const boss = spawnBoss({ ...zone, testMode: true, baseHp: 1500, hpPerHuman: 0 });
  if (!boss) {
    done();
    return;
  }

  let finished = false;
  const finish = () => {
    if (finished) return;
    finished = true;
    if (boss.testTimerId) {
      reze.clearTimer(boss.testTimerId);
      boss.testTimerId = 0;
    }
    done();
  };
  boss.onDone = finish;

  boss.testTimerId = reze.setTimeout(() => {
    boss.testTimerId = 0;
    despawnBoss(boss);
    finish();
  }, TEST_BOSS_TIMEOUT_MS);

  if (playerId > 0) {
    outPrint(playerId, `[ReZE Bosses] Test boss '${boss.preset.name}' spawned at zone '${zone.label}' [${zone.id}] — kill it or wait 12s!`);
  }
}

// ============================================================================
// Multi-Zone Runtime Triggers
// ============================================================================

// All unfired bsp_trigger zones matching a live/touched BSP entity. Uses the
// zone editor's encoded source key (handles unnamed brush entities via
// classname+geometry) when available, with a plain lowercase targetname
// fallback.
function findMatchingBspZones(ent) {
  if (!ent) return [];
  const out = [];
  for (const z of bossZones) {
    if (z.trigger !== "bsp_trigger" || firedZoneIds.has(z.id)) continue;
    if (typeof zoneEditor.matchesBspSource === "function") {
      if (zoneEditor.matchesBspSource(z.bspTargetname, ent)) out.push(z);
    } else if (String(z.bspTargetname || "").toLowerCase() === String(ent.targetname || "").toLowerCase() && ent.targetname) {
      out.push(z);
    }
  }
  return out;
}

// O(1) zone flags derived from bossZones + firedZoneIds; maintained by
// recomputeZoneFlags() on zone reload, round reset and every zone fire.
function recomputeZoneFlags() {
  let prox = 0;
  let bsp = false;
  for (const z of bossZones) {
    if (firedZoneIds.has(z.id)) continue;
    if (z.trigger === "proximity_box") prox++;
    else if (z.trigger === "bsp_trigger") bsp = true;
  }
  unfiredProxCount = prox;
  hasBspZones = bsp;
}

/**
 * 10 Hz proximity_box trigger sweep: any alive human inside a zone's arena
 * cylinder (2D radius + Z band) fires the zone once per round. Editors in
 * noclip never trigger; state gate honors opts.ignoreState (selftest).
 */
export function checkProximityBoxTriggers(opts = {}) {
  if (!isEnabled() || unfiredProxCount === 0) return;
  const o = opts && typeof opts === "object" ? opts : {};
  const alive = reze.players.alive();
  if (alive.length === 0) return;
  for (const z of bossZones) {
    if (z.trigger !== "proximity_box" || firedZoneIds.has(z.id)) continue;
    const r = clamp(z.arenaRadius || DEFAULT_ARENA_RADIUS, ZONE_MIN_RADIUS, ZONE_MAX_RADIUS);
    for (const p of alive) {
      if (!p.connected || !core.isHuman(p.id)) continue;
      if (zoneEditor.isEditing(p.id)) continue; // admins flying in noclip must not trigger
      if (!o.ignoreState && !isTriggerStateAllowed(p)) continue;
      const dx = p.origin.x - z.origin.x;
      const dy = p.origin.y - z.origin.y;
      if (Math.hypot(dx, dy) > r) continue;
      if (p.origin.z < z.floorZ - 32 || p.origin.z > z.floorZ + 192) continue;
      scheduleZoneSpawn(z);
      break;
    }
  }
}

function clearZoneTriggers() {
  for (const tid of pendingTriggerTimers) {
    reze.clearTimer(tid);
  }
  pendingTriggerTimers.clear();
  for (const entId of zoneTriggerBoxes.keys()) {
    const ent = reze.entities.byId(entId);
    if (ent && ent.valid) ent.remove();
  }
  zoneTriggerBoxes.clear();
}

// One trigger box per proximity_box zone: the arena cylinder as a square box
// (origin ± arenaRadius, floorZ-8 .. floorZ+128).
function rebuildZoneTriggers() {
  clearZoneTriggers();
  for (const z of bossZones) {
    if (z.trigger !== "proximity_box") continue;
    const o = z.origin;
    const r = clamp(z.arenaRadius || DEFAULT_ARENA_RADIUS, ZONE_MIN_RADIUS, ZONE_MAX_RADIUS);
    const ent = reze.entities.createTriggerBox(
      { x: o.x - r, y: o.y - r, z: z.floorZ - 8 },
      { x: o.x + r, y: o.y + r, z: z.floorZ + 128 },
      "reze_boss_zone_" + z.id
    );
    if (ent && ent.id) {
      zoneTriggerBoxes.set(ent.id, z.id);
    }
  }
}

// Spawns a zone's boss once per round after its trigger delay. A zero delay
// spawns synchronously (no setTimeout(..., 0) hop) so triggers feel instant.
// A positive delay (e.g. a 20s pre-boss hold) shows a visible countdown
// banner (director defend HUD + DHUD + chat) before the boss spawns.
function scheduleZoneSpawn(z, activatorId = 0) {
  if (!z || firedZoneIds.has(z.id)) return;
  firedZoneIds.add(z.id);
  recomputeZoneFlags();
  const delayMs = Math.max(0, numOrUndef(z.triggerDelaySec, 0) || 0) * 1000;
  if (delayMs <= 0) {
    spawnBoss(z);
    return;
  }
  const secs = Math.round(delayMs / 1000);
  director.startDefend("BOSS INCOMING", secs, activatorId);
  broadcastDhud(`BOSS INCOMING IN ${secs}s!`, { r: 255, g: 185, b: 40 }, 3.0, 0.24);
  reze.hud.chat(0, `^4[ReZE]^1 Boss ^3${(PRESETS[z.preset] || PRESETS.gargantua).name}^1 arrives in ^3${secs}s^1!`);
  const tid = reze.setTimeout(() => {
    pendingTriggerTimers.delete(tid);
    spawnBoss(z);
  }, delayMs);
  pendingTriggerTimers.add(tid);
}

// ============================================================================
// Boss Spawning, Damage & Kill Rewards
// ============================================================================

export function isEnabled() {
  return Boolean(cfg.get("bosses.enabled", true));
}

export function getBoss(entId) {
  return activeBosses.get(entId) || null;
}

export function getActiveBosses() {
  return [...activeBosses.values()];
}

export function isAnyBossActive() {
  for (const b of activeBosses.values()) {
    if (b.state === "active") return true;
  }
  return false;
}

/**
 * Spawns a live boss from a zone record or an options object.
 * `optsOrZone` may be a normalized boss zone (uses its id/origin/floorZ/
 * arenaRadius/preset/baseHp/hpPerHuman/moveSpeed) or a plain options object
 * with any of { zoneId, preset, origin, floorZ, arenaRadius, baseHp,
 * hpPerHuman, moveSpeed, testMode, onDone }.
 * maxHp = max(500, round(baseHp + aliveHumans * hpPerHuman)).
 * Returns the boss state { entId, preset, maxHp, curHp, ... } or null.
 */
export function spawnBoss(optsOrZone) {
  if (!isEnabled()) return null;
  if (!hasBossApi()) return null;

  const o = optsOrZone && typeof optsOrZone === "object" ? optsOrZone : {};
  const zone = o.zoneId ? getZoneById(o.zoneId) : null;
  const presetKey =
    typeof o.preset === "string" && PRESETS[o.preset.toLowerCase()]
      ? o.preset.toLowerCase()
      : zone
        ? zone.preset
        : "gargantua";
  const preset = PRESETS[presetKey];

  const origin = toVec3(o.origin) || (zone ? toVec3(zone.origin) : null) || { x: 0, y: 0, z: 0 };
  const floorZ = numOrUndef(o.floorZ, zone ? zone.floorZ : undefined, origin.z - 36) ?? origin.z - 36;
  const baseHp = clamp(numOrUndef(o.baseHp, zone ? zone.baseHp : undefined, preset.baseHp) ?? preset.baseHp, ZONE_MIN_BASE_HP, ZONE_MAX_BASE_HP);
  const hpPerHuman = clamp(numOrUndef(o.hpPerHuman, zone ? zone.hpPerHuman : undefined, preset.hpPerHuman) ?? preset.hpPerHuman, 0, ZONE_MAX_HP_PER_HUMAN);
  const moveSpeed = clamp(numOrUndef(o.moveSpeed, zone ? zone.moveSpeed : undefined, preset.moveSpeed) ?? preset.moveSpeed, ZONE_MIN_SPEED, ZONE_MAX_SPEED);
  const arenaRadius = clamp(numOrUndef(o.arenaRadius, zone ? zone.arenaRadius : undefined, DEFAULT_ARENA_RADIUS) ?? DEFAULT_ARENA_RADIUS, ZONE_MIN_RADIUS, ZONE_MAX_RADIUS);
  const testMode = o.testMode === true;
  const patrolMode = objectives.normalizePatrolMode(o.patrolMode ?? o.patrol_mode ?? (zone ? zone.patrolMode : "arena"));
  const waypoints = objectives.normalizeWaypoints(o.waypoints ?? (zone ? zone.waypoints : []));
  const gate = objectives.normalizeGate(o.gate !== undefined ? o.gate : zone ? zone.gate : null);
  const lockEscape =
    o.lockEscape !== undefined ? Boolean(o.lockEscape) :
    zone && zone.lockEscape !== undefined ? Boolean(zone.lockEscape) : true;
  const autoWinOnKill = Boolean(o.autoWinOnKill ?? (zone ? zone.autoWinOnKill : false));
  const holdMapTrigger = Boolean(o.holdMapTrigger ?? o.hold_map_trigger ?? (zone ? zone.holdMapTrigger : false));
  const structures =
    typeof objectives.normalizeStructures === "function"
      ? objectives.normalizeStructures(o.structures ?? (zone ? zone.structures : []))
      : [];
  const humanTeleport =
    typeof objectives.normalizeTeleportPoint === "function"
      ? objectives.normalizeTeleportPoint(o.humanTeleport !== undefined ? o.humanTeleport : zone ? zone.humanTeleport : null)
      : null;
  const zombieTeleport =
    typeof objectives.normalizeTeleportPoint === "function"
      ? objectives.normalizeTeleportPoint(o.zombieTeleport !== undefined ? o.zombieTeleport : zone ? zone.zombieTeleport : null)
      : null;

  const maxHp = Math.max(ZONE_MIN_BASE_HP, Math.round(baseHp + aliveHumanCount() * hpPerHuman));

  const spawnPos = { x: origin.x, y: origin.y, z: floorZ + preset.hoverZ + 4 };

  const ent = reze.entities.createBoss({
    origin: spawnPos,
    model: preset.model,
    mins: preset.mins,
    maxs: preset.maxs,
    sequence: preset.seq.idle,
    framerate: 1.0,
    scale: 1.0,
    color: { r: 255, g: 255, b: 255 },
    renderFx: 0,
    renderAmt: 255,
  });
  if (!ent || !ent.id) return null;

  const boss = {
    entId: ent.id,
    presetKey,
    preset,
    zoneId: zone ? zone.id : o.zoneId || o.id || null,
    origin: { x: origin.x, y: origin.y, z: origin.z },
    floorZ,
    arenaRadius,
    baseHp,
    hpPerHuman,
    moveSpeed,
    baseMoveSpeed: moveSpeed,
    maxHp,
    curHp: maxHp,
    state: "active", // "active" | "dying"
    enraged: false,
    nextAbilityAt: reze.server.gameTime + 4.0,
    abilityIndex: 0,
    damageByPlayer: new Map(), // playerId -> damage dealt
    testMode,
    onDone: typeof o.onDone === "function" ? o.onDone : null,
    patrolMode,
    waypoints,
    gate,
    lockEscape,
    autoWinOnKill,
    holdMapTrigger,
    structures,
    humanTeleport,
    zombieTeleport,
    humanExitTeleport: objectives.normalizeTeleportPoint(o.humanExitTeleport ?? zone?.humanExitTeleport),
    wpIndex: 0,
    wpDir: 1,
    lastMeleeAt: -MELEE_COOLDOWN_SEC,
    lastSeq: -1,
    yaw: 0,
    spawnedAt: reze.server.gameTime,
    killTimerId: 0,
    testTimerId: 0,
    fxTimerId: 0,
  };
  activeBosses.set(ent.id, boss);
  objectives.activateBossObjectives(boss);

  // Spawn FX: shockwave cylinder + dlight + roar + DHUD announcement. Runs
  // deferred (setTimeout 0) so spawnBoss returns the live boss synchronously;
  // skipped if the boss is no longer active by the time the timer fires.
  boss.fxTimerId = reze.setTimeout(() => {
    boss.fxTimerId = 0;
    if (boss.state !== "active") return;
    if (sprShockwave > 0) {
      reze.fx.beamCylinder(spawnPos, Math.max(56, Math.min(arenaRadius * 0.3, 220)), sprShockwave, {
        lifeTenths: 12,
        width: 16,
        noise: 4,
        color: preset.color,
        brightness: 240,
        speed: 12,
      });
    }
    reze.fx.dlight(spawnPos, 36, preset.color, 16, 24);
    reze.sound.emitAt(spawnPos, (presetSounds[presetKey] || {}).spawn || SND_FALLBACK, 1.0, 1.2, 0, 100);
    broadcastDhud(`BOSS: ${preset.name} (${fmtInt(maxHp)} HP)!`, preset.color, 3.0);
    reze.hud.chat(0, `^4[ReZE]^1 ^3BOSS^1: ^4${preset.name}^1 has entered the arena (${fmtInt(maxHp)} HP)!`);
    reze.server.print(
      `[ReZE Bosses] Spawned ${preset.name} ent=${ent.id} hp=${maxHp} arena=${Math.round(arenaRadius)} ` +
        `@(${Math.round(spawnPos.x)}, ${Math.round(spawnPos.y)}, ${Math.round(spawnPos.z)})${testMode ? " [TEST]" : ""}`
    );
  }, 0);
  return boss;
}

/**
 * Spawns a boss SPAWN_AHEAD_DIST (260u, overridable) ahead of `playerId`.
 * The candidate point is clamped by a traceLine from the player's eye so the
 * boss never spawns inside a wall; the floor is probed below it. Defaults
 * arenaRadius to 420.
 */
export function spawnBossAtPlayer(playerId, opts = {}) {
  const p = reze.players.byId(playerId);
  if (!p || !p.connected) return null;

  const o = opts && typeof opts === "object" ? opts : {};
  const yaw = ((Number(p.viewAngles?.y) || 0) * Math.PI) / 180.0;
  const look = { x: Math.cos(yaw), y: Math.sin(yaw), z: 0 };
  const dist = numOrUndef(o.distance, SPAWN_AHEAD_DIST) ?? SPAWN_AHEAD_DIST;

  const vo = p.viewOfs || { x: 0, y: 0, z: 0 };
  const eye = { x: p.origin.x + vo.x, y: p.origin.y + vo.y, z: p.origin.z + vo.z };
  let spawnX = p.origin.x + look.x * dist;
  let spawnY = p.origin.y + look.y * dist;

  // Clamp the spawn point so it does not end up inside a wall
  const trWall = reze.entities.traceLine(eye, { x: spawnX, y: spawnY, z: p.origin.z }, playerId, true);
  if (trWall && !trWall.allSolid && trWall.fraction < 1.0 && trWall.fraction > 0.05) {
    spawnX = eye.x + (spawnX - eye.x) * trWall.fraction * 0.9;
    spawnY = eye.y + (spawnY - eye.y) * trWall.fraction * 0.9;
  }

  const trFloor = reze.entities.traceLine(
    { x: spawnX, y: spawnY, z: p.origin.z + 48 },
    { x: spawnX, y: spawnY, z: p.origin.z - 512 },
    0,
    true
  );
  const floorZ = trFloor && !trFloor.allSolid && trFloor.fraction < 1.0 ? trFloor.endPos.z : p.origin.z - 36;

  return spawnBoss({
    ...o,
    origin: { x: spawnX, y: spawnY, z: floorZ + 8 },
    floorZ,
    arenaRadius: numOrUndef(o.arenaRadius, 420) ?? 420,
  });
}

/**
 * Shared damage entry point — called by the `boss_damage` event handler AND
 * by direct test calls. Applies the zombie-damage config guard, deducts HP,
 * tracks per-player damage, emits hit sparks and triggers `killBoss` at
 * curHp <= 0. Returns the remaining curHp (0 once dead).
 */
export function damageBoss(entId, attackerId, rawDamage) {
  const boss = activeBosses.get(entId);
  if (!boss) return 0;
  if (boss.state !== "active") return boss.curHp;

  const dmg = Number(rawDamage);
  if (!Number.isFinite(dmg) || dmg <= 0) return boss.curHp;

  // Zombie-damage config guard: zombies cannot hurt the boss unless enabled
  if (attackerId >= 1 && core.isZombie(attackerId) && !Boolean(cfg.get("bosses.hit_zombies", false))) {
    return boss.curHp;
  }

  const bPre = core.emit("boss_damage_pre", {
    entId,
    presetKey: boss.presetKey,
    attackerId,
    damage: dmg,
    cancelled: false,
    cancel() {
      this.cancelled = true;
    },
  });
  if (bPre && bPre.cancelled) return boss.curHp;
  const finalDmg = Math.max(0, bPre ? Number(bPre.damage) : dmg);
  if (!(finalDmg > 0)) return boss.curHp;

  boss.curHp -= finalDmg;
  if (attackerId >= 1 && core.isHuman(attackerId)) {
    boss.damageByPlayer.set(attackerId, (boss.damageByPlayer.get(attackerId) || 0) + finalDmg);
  }
  core.emit("boss_damage_post", { entId, presetKey: boss.presetKey, attackerId, damage: finalDmg });

  const ent = reze.entities.byId(entId);
  const hitPos = ent && ent.valid ? ent.origin : boss.origin;
  reze.fx.sparks(hitPos);
  reze.fx.dlight(hitPos, 14, boss.preset.color, 4, 20);

  if (boss.curHp <= 0) {
    boss.curHp = 0;
    killBoss(boss, attackerId);
  } else {
    // Still alive: let the abilities module evaluate the enrage threshold
    abilities.onBossEnrageCheck(boss);
  }
  return boss.curHp;
}

/**
 * Kills a boss: dying state, zero velocity, death animation, explosion FX +
 * death roar, AP/XP rewards to damaging human contributors (+ top-damager
 * bonus), victory banner, test-mode `onDone` callback, and entity destruction
 * after 2.5s via `reze.entities.destroyBoss`.
 */
export function killBoss(boss, killerId) {
  if (!boss || boss.state === "dying") return;
  boss.state = "dying";
  core.emit("boss_defeated_participants", {
    entId: boss.entId,
    zoneId: boss.zoneId,
    presetKey: boss.presetKey,
    killerId: killerId || 0,
    participants: Array.from(boss.damageByPlayer.keys()),
  });
  abilities.cleanupBossAbilities(boss.entId);
  objectives.onBossDefeatedObjectives(boss, killerId);

  const ent = reze.entities.byId(boss.entId);
  if (ent && ent.valid) {
    ent.velocity = { x: 0, y: 0, z: 0 };
    if (typeof ent.setAnim === "function") {
      ent.setAnim(boss.preset.seq.die, 1.0);
    }
  }
  const pos = ent && ent.valid ? ent.origin : boss.origin;

  // Explosion: double shockwave cylinder + dlight + sparks + death roar
  if (sprShockwave > 0) {
    reze.fx.beamCylinder(pos, 96, sprShockwave, {
      lifeTenths: 14,
      width: 22,
      noise: 8,
      color: boss.preset.color,
      brightness: 250,
      speed: 16,
    });
    reze.fx.beamCylinder(pos, 48, sprShockwave, {
      lifeTenths: 20,
      width: 14,
      noise: 0,
      color: { r: 255, g: 255, b: 255 },
      brightness: 250,
      speed: 10,
    });
  }
  reze.fx.dlight(pos, 48, boss.preset.color, 24, 30);
  reze.fx.sparks(pos);
  reze.fx.sparks({ x: pos.x + 32, y: pos.y, z: pos.z + 24 });
  reze.fx.sparks({ x: pos.x - 32, y: pos.y, z: pos.z + 24 });
  reze.fx.sparks({ x: pos.x, y: pos.y + 32, z: pos.z + 24 });
  reze.sound.emitAt(pos, (presetSounds[boss.presetKey] || {}).die || SND_FALLBACK, 1.0, 1.2, 0, 100);

  // Kill rewards to every damaging human contributor + top-damager bonus
  const rewardAp = Math.max(0, Math.floor(numOrUndef(cfg.get("bosses.kill_reward_ap", 25), 25) ?? 25));
  const rewardXp = Math.max(0, Math.floor(numOrUndef(cfg.get("bosses.kill_reward_xp", 60), 60) ?? 60));
  const topBonusAp = Math.max(0, Math.floor(numOrUndef(cfg.get("bosses.top_damager_bonus_ap", 10), 10) ?? 10));
  const topBonusXp = Math.max(0, Math.floor(numOrUndef(cfg.get("bosses.top_damager_bonus_xp", 20), 20) ?? 20));

  let topId = 0;
  let topDmg = 0;
  for (const [pid, dmg] of boss.damageByPlayer.entries()) {
    if (dmg > topDmg) {
      topDmg = dmg;
      topId = pid;
    }
  }
  for (const [pid, dmg] of boss.damageByPlayer.entries()) {
    const p = reze.players.byId(pid);
    if (!p || !p.connected || !core.isHuman(pid)) continue;
    if (rewardAp > 0) econ.addCredits(pid, rewardAp, "boss_kill", true);
    if (rewardXp > 0) econ.addXp(pid, rewardXp, "boss_kill");
    if (pid === topId && topDmg > 0) {
      if (topBonusAp > 0) econ.addCredits(pid, topBonusAp, "boss_top_damager", true);
      if (topBonusXp > 0) econ.addXp(pid, topBonusXp, "boss_top_damager");
    }
  }

  // Victory banner
  const killer = killerId >= 1 ? reze.players.byId(killerId) : null;
  const killerName =
    killer && killer.connected && killer.name
      ? killer.name
      : topId >= 1 && reze.players.byId(topId)
        ? reze.players.byId(topId).name || `Player #${topId}`
        : "the survivors";
  broadcastDhud(`BOSS ${boss.preset.name.toUpperCase()} DEFEATED!`, { r: 255, g: 215, b: 40 }, 3.5);
  reze.hud.chat(
    0,
    `^4[ReZE]^1 ^3BOSS DOWN!^1 ${boss.preset.name} defeated by ^4${killerName}^1 — ` +
      `contributors earned ^4${rewardAp} AP^1 + ^4${rewardXp} XP^1!`
  );
  reze.server.print(`[ReZE Bosses] ${boss.preset.name} (ent=${boss.entId}) defeated by ${killerName} (id=${killerId})`);

  // Test-mode completion callback (zone editor preview)
  if (boss.testMode && typeof boss.onDone === "function") {
    const cb = boss.onDone;
    boss.onDone = null;
    try {
      cb();
    } catch (err) {
      reze.server.error(`[ReZE Bosses] boss.onDone error: ${err}`);
    }
  }

  // Destroy the entity after 2.5s (death animation plays meanwhile)
  boss.killTimerId = reze.setTimeout(() => {
    boss.killTimerId = 0;
    activeBosses.delete(boss.entId);
    destroyBossEntity(boss.entId);
  }, KILL_DESTROY_DELAY_MS);
}

function destroyBossEntity(entId) {
  if (reze.entities && typeof reze.entities.destroyBoss === "function") {
    reze.entities.destroyBoss(entId);
  } else {
    const ent = reze.entities.byId(entId);
    if (ent && ent.valid) ent.remove();
  }
}

function despawnBoss(boss) {
  if (!boss) return;
  abilities.cleanupBossAbilities(boss.entId);
  objectives.releaseBossObjectives(boss.entId);
  if (boss.killTimerId) {
    reze.clearTimer(boss.killTimerId);
    boss.killTimerId = 0;
  }
  if (boss.testTimerId) {
    reze.clearTimer(boss.testTimerId);
    boss.testTimerId = 0;
  }
  if (boss.fxTimerId) {
    reze.clearTimer(boss.fxTimerId);
    boss.fxTimerId = 0;
  }
  activeBosses.delete(boss.entId);
  destroyBossEntity(boss.entId);
}

/** Destroys every live boss immediately (admin stop / lifecycle cleanup). */
export function despawnAllBosses() {
  abilities.cleanupAllBossAbilities();
  objectives.releaseAllBossObjectives();
  for (const boss of [...activeBosses.values()]) {
    despawnBoss(boss);
  }
  activeBosses.clear();
}

// Ability wrappers so consumers (e.g. standalone_selftest.js) only need `bosses`
export function triggerBossAbility(bossOrEntId, abilityKey, target = null) {
  const boss = typeof bossOrEntId === "number" ? activeBosses.get(bossOrEntId) : bossOrEntId;
  return abilities.triggerBossAbility(boss, abilityKey, target);
}

export function getBossAbilityState(entId) {
  return abilities.getBossAbilityState(entId);
}

// Escape-lock wrappers so consumers (director, selftest) only need `bosses`
export function isEscapeLockedByBoss() {
  return objectives.isEscapeLockedByBoss();
}

export function getActiveBossLockCount() {
  return objectives.getActiveBossLockCount();
}

// Held-trigger / solid-structure wrappers so consumers only need `bosses`
export function getActiveBossStructureCount() {
  return typeof objectives.getActiveBossStructureCount === "function"
    ? objectives.getActiveBossStructureCount()
    : 0;
}

export function getHeldTriggerCount() {
  return typeof objectives.getHeldTriggerCount === "function" ? objectives.getHeldTriggerCount() : 0;
}

// ============================================================================
// 10 Hz Steering Loop (movement, animation, melee, HP bar HUD)
// ============================================================================

function meleeStrike(boss, target) {
  const preset = boss.preset;
  const ent = reze.entities.byId(boss.entId);
  const pos = ent && ent.valid ? ent.origin : boss.origin;

  reze.sound.emitAt(pos, (presetSounds[boss.presetKey] || {}).attack || SND_FALLBACK, 1.0, 1.0, 0, 100);
  if (sprShockwave > 0) {
    reze.fx.beamCylinder(pos, Math.max(40, preset.meleeRange * 0.6), sprShockwave, {
      lifeTenths: 8,
      width: 12,
      noise: 0,
      color: preset.color,
      brightness: 240,
      speed: 14,
    });
  }
  reze.fx.dlight(pos, 24, preset.color, 8, 20);

  const dmg = preset.meleeDamage;
  if (target.health <= dmg) {
    target.kill(false);
    reze.hud.deathMessage(boss.entId, target.id, false, "boss");
  } else {
    target.health = Math.max(1, target.health - dmg);
  }

  const dx = target.origin.x - pos.x;
  const dy = target.origin.y - pos.y;
  const len = Math.hypot(dx, dy) || 1;
  target.applyKnockback(
    { x: (dx / len) * preset.meleeKnockback, y: (dy / len) * preset.meleeKnockback, z: preset.meleeKnockback * 0.6 },
    boss.entId,
    900,
    480
  );
  if (!target.bot && !target.hltv) {
    target.screenFade({ duration: 0.25, hold: 0.05, flags: 0, r: preset.color.r, g: preset.color.g, b: preset.color.b, alpha: 110 });
    if (typeof target.screenShake === "function") {
      target.screenShake({ amplitude: 8, duration: 0.4, frequency: 45 });
    }
  }
}

function steerBoss(boss, now) {
  const ent = reze.entities.byId(boss.entId);
  if (!ent || !ent.valid) {
    abilities.cleanupBossAbilities(boss.entId);
    objectives.releaseBossObjectives(boss.entId);
    activeBosses.delete(boss.entId);
    return;
  }
  const preset = boss.preset;
  const dt = 0.1; // 10 Hz tick

  // Nearest alive human target (editors are ignored unless test mode)
  let target = null;
  let bestDist = Infinity;
  for (const p of reze.players.alive()) {
    if (!core.isHuman(p.id)) continue;
    if (!boss.testMode && zoneEditor.isEditing(p.id)) continue;
    const d = reze.vec.distance(p.origin, ent.origin);
    if (d < bestDist) {
      bestDist = d;
      target = p;
    }
  }

  // Telegraphed abilities (and bull-charge dashes) own movement & animation:
  // skip melee/walk/run/idle steering and setAnim while movementLocked.
  const ab = abilities.tickBossAbilities(boss, target, now);
  if (ab && ab.movementLocked) {
    return;
  }

  let dirX = 0;
  let dirY = 0;
  let moving = false;

  // Melee strike with cooldown (kept on the nearest target)
  if (target && bestDist <= preset.meleeRange && now - boss.lastMeleeAt >= MELEE_COOLDOWN_SEC) {
    boss.lastMeleeAt = now;
    meleeStrike(boss, target);
  }

  // Waypoint/corridor steering from the objectives module (arena mode steers
  // straight at the target; patrol/corridor modes follow the path instead)
  const nav = objectives.computePatrolSteering(boss, ent.origin, target, now);

  // Smooth yaw toward a facing direction (max ~240 deg/s)
  const smoothYaw = (desiredYaw) => {
    const curAngles = ent.angles || { x: 0, y: boss.yaw, z: 0 };
    let cur = Number(curAngles.y) || 0;
    const diff = ((desiredYaw - cur + 540) % 360) - 180;
    const maxTurn = 240 * dt;
    cur += clamp(diff, -maxTurn, maxTurn);
    boss.yaw = cur;
    ent.angles = { x: 0, y: cur, z: 0 };
  };

  if (nav && nav.moving) {
    const dx = nav.goalX - ent.origin.x;
    const dy = nav.goalY - ent.origin.y;
    const len = Math.hypot(dx, dy);
    if (len > 1e-6) {
      dirX = dx / len;
      dirY = dy / len;
      moving = true;
      smoothYaw((Math.atan2(dy, dx) * 180) / Math.PI);
    }
  } else if (target) {
    // Stationary near the target: face it
    const dx = target.origin.x - ent.origin.x;
    const dy = target.origin.y - ent.origin.y;
    if (Math.hypot(dx, dy) > 1e-6) {
      smoothYaw((Math.atan2(dy, dx) * 180) / Math.PI);
    }
  }

  // Next position, clamped inside the leash radius around the leash center
  let nx = ent.origin.x + dirX * boss.moveSpeed * dt;
  let ny = ent.origin.y + dirY * boss.moveSpeed * dt;
  const leashCenterX = nav && Number.isFinite(nav.leashCenterX) ? nav.leashCenterX : boss.origin.x;
  const leashCenterY = nav && Number.isFinite(nav.leashCenterY) ? nav.leashCenterY : boss.origin.y;
  const leashRadius = nav && Number.isFinite(nav.leashRadius) ? nav.leashRadius : boss.arenaRadius;
  if (moving) {
    const dLeash = Math.hypot(nx - leashCenterX, ny - leashCenterY);
    if (dLeash > leashRadius) {
      const scale = leashRadius / dLeash;
      nx = leashCenterX + (nx - leashCenterX) * scale;
      ny = leashCenterY + (ny - leashCenterY) * scale;
    }
  }

  // Floor probe: hug the ground below the boss. Throttled to every 3rd tick
  // per boss (plus an immediate re-probe when the boss drifted >12u from the
  // last hover height) to cut traceLine native calls by ~2/3 when steady.
  boss.floorProbeTick = (boss.floorProbeTick || 0) + 1;
  let floorZ = boss.floorZ;
  if (boss.floorProbeTick % 3 === 1 || Math.abs((boss.hoverFloorZ ?? floorZ + preset.hoverZ + 4) - ent.origin.z) > 12) {
    const trFloor = reze.entities.traceLine(
      { x: nx, y: ny, z: ent.origin.z + 48 },
      { x: nx, y: ny, z: ent.origin.z - 512 },
      0,
      true
    );
    floorZ = trFloor && !trFloor.allSolid && trFloor.fraction < 1.0 ? trFloor.endPos.z : boss.floorZ;
    boss.floorZ = floorZ;
  }
  const hoverZ = floorZ + preset.hoverZ + 4;
  boss.hoverFloorZ = hoverZ;
  const vz = clamp((hoverZ - ent.origin.z) * 10, -320, 320); // ground-hugging vertical velocity

  ent.origin = { x: nx, y: ny, z: hoverZ };
  ent.velocity = { x: dirX * boss.moveSpeed, y: dirY * boss.moveSpeed, z: moving ? vz : 0 };

  // Animation: attack in melee range, idle when stationary without target,
  // run when chasing far, walk otherwise (patrolling along waypoints = walk)
  let seq;
  if (target && bestDist <= preset.meleeRange) seq = preset.seq.attack;
  else if (!moving && !target) seq = preset.seq.idle;
  else if (target && bestDist > boss.arenaRadius * 0.5) seq = preset.seq.run;
  else seq = preset.seq.walk;
  if (seq !== boss.lastSeq) {
    if (typeof ent.setAnim === "function") {
      ent.setAnim(seq, seq === preset.seq.run ? 1.6 : 1.0);
    }
    boss.lastSeq = seq;
  }
}

function formatHpBar(cur, max, width = HP_BAR_WIDTH) {
  const w = clamp(Math.round(width), 4, 24);
  const ratio = max > 0 ? clamp(cur / max, 0, 1) : 0;
  const filled = Math.round(ratio * w);
  return "[" + "█".repeat(filled) + "░".repeat(w - filled) + "]";
}

// ~2 Hz filtered DHUD Boss HP bar at y=0.12
function broadcastBossHpBars() {
  if (activeBosses.size === 0) return;
  for (const boss of activeBosses.values()) {
    if (boss.state !== "active") continue;
    const enraged = boss.enraged === true;
    const color = enraged ? { r: 255, g: 55, b: 35 } : boss.preset.color;
    const pct = Math.round((boss.curHp / boss.maxHp) * 100);
    const line =
      `[ ${enraged ? "ENRAGED " : ""}BOSS: ${boss.preset.name} ] ${formatHpBar(boss.curHp, boss.maxHp)} ${pct}% ` +
      `(${fmtInt(boss.curHp)} / ${fmtInt(boss.maxHp)} HP)`;
    broadcastDhud(line, color, 0.55, 0.12);
  }
}

function onTick10Hz() {
  const tok = reze.perf.begin("bosses.tick_10hz");
  try {
    tickCounter++;
    checkProximityBoxTriggers();
    if (activeBosses.size > 0) {
      const now = reze.server.gameTime;
      for (const boss of [...activeBosses.values()]) {
        if (boss.state === "active") steerBoss(boss, now);
      }
    }
    if (tickCounter % 5 === 0) {
      broadcastBossHpBars();
    }
  } finally {
    reze.perf.end(tok);
  }
}

// ============================================================================
// Commands
// ============================================================================

function cmdStart(actorId, args) {
  if (actorId > 0 && !admin.isAdmin(actorId)) {
    outPrint(actorId, "[ReZE Bosses] You do not have access to this command.");
    return;
  }
  const a = String(args[0] || "").trim().toLowerCase();
  let boss = null;
  const zone = a ? getZoneById(a) : null;
  if (zone) {
    firedZoneIds.add(zone.id);
    boss = spawnBoss(zone);
  } else if (a && PRESETS[a]) {
    const humans = reze.players.alive().filter((p) => core.isHuman(p.id));
    const c = centroidOf(humans.map((p) => p.origin)) || { x: 0, y: 0, z: 0 };
    boss = spawnBoss({ preset: a, origin: c, floorZ: c.z - 36, arenaRadius: 420 });
  } else {
    const z = bossZones[0] || null;
    if (z) {
      firedZoneIds.add(z.id);
      boss = spawnBoss(z);
    } else {
      const humans = reze.players.alive().filter((p) => core.isHuman(p.id));
      const c = centroidOf(humans.map((p) => p.origin)) || { x: 0, y: 0, z: 0 };
      boss = spawnBoss({ preset: "gargantua", origin: c, floorZ: c.z - 36, arenaRadius: 420 });
    }
  }
  if (boss) {
    outPrint(actorId, `[ReZE Bosses] ${boss.preset.name} spawned (ent=${boss.entId}, ${boss.maxHp} HP).`);
    reze.hud.chat(0, `^4[ReZE]^1 Admin spawned boss ^3${boss.preset.name}^1!`);
  } else {
    outPrint(actorId, "[ReZE Bosses] Could not spawn a boss (disabled, native boss API missing, or unknown zone/preset).");
  }
}

function cmdStartHere(actorId, args) {
  if (actorId === 0) {
    outPrint(0, "[ReZE Bosses] reze_boss_here must be run by an in-game admin.");
    return;
  }
  if (!admin.isAdmin(actorId)) {
    outPrint(actorId, "[ReZE Bosses] You do not have access to this command.");
    return;
  }
  const presetArg = String(args[0] || "").trim().toLowerCase();
  const boss = spawnBossAtPlayer(actorId, presetArg && PRESETS[presetArg] ? { preset: presetArg } : {});
  if (boss) {
    outPrint(actorId, `[ReZE Bosses] ${boss.preset.name} spawned here (ent=${boss.entId}, ${boss.maxHp} HP).`);
    reze.hud.chat(0, `^4[ReZE]^1 Admin spawned boss ^3${boss.preset.name}^1 at their position!`);
  } else {
    outPrint(actorId, "[ReZE Bosses] Could not spawn here (disabled, native boss API missing, or you are not connected).");
  }
}

function cmdStop(actorId) {
  if (actorId > 0 && !admin.isAdmin(actorId)) {
    outPrint(actorId, "[ReZE Bosses] You do not have access to this command.");
    return;
  }
  const n = activeBosses.size;
  despawnAllBosses();
  outPrint(actorId, `[ReZE Bosses] ${n} boss(es) despawned.`);
  reze.hud.chat(0, `^4[ReZE]^1 All bosses were removed by an admin.`);
}

function cmdCast(actorId, args) {
  if (actorId > 0 && !admin.isAdmin(actorId)) {
    outPrint(actorId, "[ReZE Bosses] You do not have access to this command.");
    return;
  }
  const abilityKey = String(args[0] || "").trim().toLowerCase();

  // First active boss is the cast subject
  let targetBoss = null;
  for (const b of activeBosses.values()) {
    if (b.state === "active") {
      targetBoss = b;
      break;
    }
  }
  if (!targetBoss) {
    outPrint(actorId, "[ReZE Bosses] No active boss to cast on.");
    return;
  }

  // Optional explicit target player id (args[1]); otherwise nearest alive human
  let targetPlayer = null;
  const explicitId = Number(args[1]);
  if (Number.isFinite(explicitId) && explicitId >= 1) {
    const p = reze.players.byId(explicitId);
    if (p && p.connected && p.alive) targetPlayer = p;
  }
  if (!targetPlayer) {
    const ent = reze.entities.byId(targetBoss.entId);
    const pos = ent && ent.valid ? ent.origin : targetBoss.origin;
    let best = Infinity;
    for (const p of reze.players.alive()) {
      if (!core.isHuman(p.id)) continue;
      const d = reze.vec.distance(p.origin, pos);
      if (d < best) {
        best = d;
        targetPlayer = p;
      }
    }
  }

  if (!abilities.ABILITY_KEYS.includes(abilityKey)) {
    outPrint(
      actorId,
      `[ReZE Bosses] Unknown ability '${abilityKey || "(none)"}'. Available: ${abilities.ABILITY_KEYS.join(", ")}`
    );
    return;
  }
  const ok = abilities.triggerBossAbility(targetBoss, abilityKey, targetPlayer);
  if (ok) {
    outPrint(
      actorId,
      `[ReZE Bosses] ${targetBoss.preset.name} (ent=${targetBoss.entId}) cast '${abilityKey}'` +
        (targetPlayer ? ` at ${targetPlayer.name || "#" + targetPlayer.id}` : "") +
        "."
    );
    reze.hud.chat(0, `^4[ReZE]^1 Boss ^3${targetBoss.preset.name}^1 unleashes ^4${abilityKey}^1!`);
  } else {
    outPrint(actorId, `[ReZE Bosses] Could not cast '${abilityKey}' (boss busy or ability on cooldown).`);
  }
}

function printStatus(actorId) {
  const lines = [];
  lines.push("===== Boss Arena Status =====");
  lines.push(`Enabled: ${isEnabled()} | Native boss API: ${hasBossApi() ? "yes" : "no"}`);
  lines.push(`Zones: ${bossZones.length} | Registered zone types: ${zoneEditor.getRegisteredZoneTypes().join(", ")}`);
  lines.push(`Active bosses: ${activeBosses.size}`);
  for (const b of activeBosses.values()) {
    const abState = abilities.getBossAbilityState(b.entId);
    lines.push(
      `  ent=${b.entId} ${b.preset.name} [${b.state}]${b.enraged ? " ENRAGED" : ""} HP=${b.curHp}/${b.maxHp} arena=${Math.round(b.arenaRadius)} ` +
        `zone=${b.zoneId || "-"}${b.testMode ? " (test)" : ""}` +
        (abState ? ` ability=${JSON.stringify(abState)}` : "")
    );
  }
  lines.push("=============================");
  for (const line of lines) outPrint(actorId, line);

  if (actorId > 0) {
    const p = reze.players.byId(actorId);
    if (p && p.connected) {
      p.chat(
        activeBosses.size > 0
          ? `^4[ReZE]^1 Bosses active: ${activeBosses.size} (see console for details).`
          : `^4[ReZE]^1 No boss active. ${bossZones.length} boss zone(s) configured.`
      );
    }
  }
}

function handleChatBoss(id, args) {
  const sub = String(args[0] || "status").toLowerCase();
  if (admin.isAdmin(id)) {
    if (sub === "start") {
      cmdStart(id, args.slice(1));
    } else if (sub === "here") {
      cmdStartHere(id, args.slice(1));
    } else if (sub === "stop") {
      cmdStop(id);
    } else if (sub === "cast") {
      cmdCast(id, args.slice(1));
    } else if (sub === "edit") {
      const ok = zoneEditor.enterEditor(id, "boss");
      outPrint(
        id,
        ok
          ? "[ReZE Bosses] Zone editor opened — set Point A (spawn), then Point B (arena edge)."
          : "[ReZE Bosses] Could not enter the zone editor."
      );
    } else {
      printStatus(id);
    }
  } else {
    printStatus(id);
  }
}

// ============================================================================
// Initialization & Lifecycle
// ============================================================================

export function initBosses() {
  if (initialized) return;
  initialized = true;

  precacheAssets();
  abilities.initBossAbilities();
  objectives.initBossObjectives();

  // Zone Studio "boss" adapter: saved/triggered multi-zone boss arenas
  zoneEditor.registerZoneType("boss", {
    label: "Boss Arena",
    storageNamespace: "boss_zones",
    pointALabel: "Set Point A (Boss Spawn) at Crosshair",
    pointBLabel: "Set Point B (Arena Edge) & Build Zone",
    createFromTwoPoints: createBossZoneFromTwoPoints,
    normalize: normalizeBossZone,
    renderWireframe: renderBossZoneWireframe,
    getSummaryLines: getZoneSummaryLines,
    nudgeZone: nudgeBossZone,
    getTriggerModes: () => [...TRIGGER_MODES],
    getFineTuneItems: (zone, session) => getFineTuneItems(zone, session),
    getSettingsItems: (zone, session) => getSettingsItems(zone, session),
    onTestZone: onTestZone,
    onZonesChanged: () => reloadBossZones(),
    exportConfigObject: (zones) => ({ bosses: { zones } }),
    customMenuLabel: "Objectives, Gate & Patrol",
    getCustomMenuItems: (zone, session) => objectives.getBossObjectivesMenuItems(zone, session),
    onCustomMenuAction: (playerId, actionId, zone, session, aimPos) =>
      objectives.handleBossObjectivesMenuAction(playerId, actionId, zone, session, aimPos),
    renderDraftOverlay: (playerId, session, sprBeam, aimPos, drawLine) =>
      objectives.renderObjectivesDraftOverlay(playerId, session, sprBeam, aimPos, drawLine),
  });
  reloadBossZones();

  reze.on("map_start", () => {
    precacheAssets();
    reloadBossZones();
  });
  cfg.onReload(() => {
    reloadBossZones();
  });

  // Cleanup on round end / map change / hot-reload
  const cleanup = () => {
    despawnAllBosses();
    firedZoneIds.clear();
    clearZoneTriggers();
    recomputeZoneFlags();
  };
  core.on("round_end", cleanup);
  reze.on("map_end", cleanup);
  reze.on("before_reload", cleanup);
  core.on("round_start", () => {
    firedZoneIds.clear();
    rebuildZoneTriggers();
    recomputeZoneFlags();
  });

  // Multi-zone runtime triggers: proximity boxes (entity_touch + 10 Hz sweep)
  // and BSP trigger entities (entity_touch / entity_use / breakable kill)
  // spawn their zone's boss
  reze.on("entity_touch", (ev) => {
    // O(1) filters first — no native getters/player lookups on ordinary touches
    if (!isEnabled()) return;
    if (zoneTriggerBoxes.size === 0 && !hasBspZones) return;
    if (!ev || !ev.entity) return;
    const entId = ev.entity.id;
    const boxZoneId = zoneTriggerBoxes.get(entId);
    if (!boxZoneId && !hasBspZones) return;
    const toucherId = ev.other;
    const p = toucherId >= 1 && toucherId <= reze.server.maxPlayers ? reze.players.byId(toucherId) : null;
    if (!p || !p.connected || !p.alive || !core.isHuman(p.id)) return;
    if (zoneEditor.isEditing(p.id)) return;
    if (!isTriggerStateAllowed(p)) return;
    if (boxZoneId) {
      const z = getZoneById(boxZoneId);
      if (z) scheduleZoneSpawn(z, p.id);
      return;
    }
    const matches = findMatchingBspZones(ev.entity);
    for (const z of matches) {
      if (z.holdMapTrigger) {
        ev.cancel();
        if (typeof objectives.holdMapTriggerForZone === "function") {
          objectives.holdMapTriggerForZone(z, ev.entity, p.id);
        }
      }
      scheduleZoneSpawn(z, p.id);
    }
  });
  reze.on("entity_use", (ev) => {
    // O(1) filter first — matches entity_touch: disabled addon never spawns
    if (!isEnabled()) return;
    if (!ev || !ev.entity) return;
    const actId = ev.activator >= 1 && ev.activator <= reze.server.maxPlayers ? ev.activator : 0;
    const act = actId >= 1 ? reze.players.byId(actId) : null;
    if (act && zoneEditor.isEditing(act.id)) return;
    if (!isTriggerStateAllowed(act)) return;
    const matches = findMatchingBspZones(ev.entity);
    for (const z of matches) {
      if (z.holdMapTrigger) {
        ev.cancel();
        if (typeof objectives.holdMapTriggerForZone === "function") {
          objectives.holdMapTriggerForZone(z, ev.entity, actId);
        }
      }
      scheduleZoneSpawn(z, actId);
    }
  });
  reze.on("entity_breakable_killed", (ev) => {
    if (!ev || !ev.entity) return;
    const act = ev.attacker && ev.attacker.connected ? ev.attacker : null;
    if (act && zoneEditor.isEditing(act.id)) return;
    if (!isTriggerStateAllowed(act)) return;
    for (const z of findMatchingBspZones(ev.entity)) scheduleZoneSpawn(z);
  });

  // final_hold zones fire when a map objective trigger activates (director
  // emits trigger_activated); a non-empty bspTargetname must match it
  core.on("trigger_activated", (ev) => {
    if (!ev) return;
    if (core.getState() !== core.State.ACTIVE) return;
    const tn = String(ev.targetname || "").toLowerCase();
    for (const z of bossZones) {
      if (z.trigger !== "final_hold") continue;
      if (z.bspTargetname && String(z.bspTargetname).toLowerCase() !== tn) continue;
      scheduleZoneSpawn(z);
    }
  });

  // Native boss damage event -> shared damageBoss helper
  reze.on("boss_damage", (ev) => {
    if (!ev || ev.cancelled === true) return;
    const entId = typeof ev.entity === "number" ? ev.entity : ev.entity ? ev.entity.id : 0;
    const attackerId = typeof ev.attacker === "number" ? ev.attacker : ev.attacker ? ev.attacker.id : 0;
    const dmg = numOrUndef(ev.damage, 0) ?? 0;
    if (!(entId > 0) || dmg <= 0) return;
    damageBoss(entId, attackerId, dmg);
  });

  // 10 Hz steering + ~2 Hz HP bar
  reze.on("tick_10hz", onTick10Hz);

  // Server / RCON console commands
  reze.registerCommand("reze_boss_start", (args) => cmdStart(0, args));
  reze.registerCommand("reze_boss_here", () => cmdStartHere(0, []));
  reze.registerCommand("reze_boss_stop", () => cmdStop(0));
  reze.registerCommand("reze_boss_status", () => printStatus(0));
  reze.registerCommand("reze_boss_cast", (args) => cmdCast(0, args));

  // In-game client commands + /boss chat
  reze.on("client_command", (ev) => {
    const p = ev.player;
    if (!p || !p.connected || p.bot) return;

    const cmd = String(ev.command || "").toLowerCase();
    if (cmd === "reze_boss_start") {
      ev.cancel();
      cmdStart(p.id, tokenizeArgs(ev.args));
      return;
    }
    if (cmd === "reze_boss_here") {
      ev.cancel();
      cmdStartHere(p.id, tokenizeArgs(ev.args));
      return;
    }
    if (cmd === "reze_boss_stop") {
      ev.cancel();
      cmdStop(p.id);
      return;
    }
    if (cmd === "reze_boss_status") {
      ev.cancel();
      printStatus(p.id);
      return;
    }
    if (cmd === "reze_boss_cast") {
      ev.cancel();
      cmdCast(p.id, tokenizeArgs(ev.args));
      return;
    }

    if (cmd === "say" || cmd === "say_team") {
      const text = stripQuotes(ev.args || "").toLowerCase();
      if (text === "/boss" || text === "!boss") {
        ev.cancel();
        handleChatBoss(p.id, []);
      } else if (text.startsWith("/boss ") || text.startsWith("!boss ")) {
        ev.cancel();
        handleChatBoss(p.id, text.slice(6).trim().split(/\s+/));
      }
    }
  });
}

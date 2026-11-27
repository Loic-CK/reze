/**
 * ReZE Native — Materia Pickup Addon (`addons/materia.js`)
 *
 * FF7-style Materia crystals placed on the map as Zone Studio pickups
 * (adapter `"materia"`, storage namespace `materia_zones`). During ACTIVE
 * rounds, world crystals can be picked up by walking over them (or pressing
 * E) within `pickupRadius`; the carrier holds the Materia as a dedicated
 * second pistol (`weapon_p228`, Slot 2) alongside the chosen secondary,
 * casts the effect with Left-Click / Right-Click / E (`/use`, `reze_materia`)
 * and throws it forward with G (`drop`) as a glowing weaponbox, or drops it
 * with /dropmateria (or `reze_materia_drop`).
 *
 * - Zone schema: `{ id, label, materiaType, team, origin, pickupRadius,
 *   radius, cooldown, duration, maxUses, dropOnDeath, enabled }` — two-point
 *   placement: Point A = pedestal, Point B = effect radius edge.
 * - Live runtime: `activeInstances` (world + carried) synced with the saved
 *   zones; EntWatch DHUD (`formatEntWatchLines`) + CT hostage radar slots
 *   15..20 (slots 1..14 belong to radar_pings.js); per-player EntWatch toggle.
 * - All combat effects (heal / wind / gravity / wall / frost / fire / ammo)
 *   live in `./materia_effects.js` (`castMateriaEffect`, 10 Hz updater).
 *
 * Commands:
 *   chat:     /use !use /cast !cast | /dropmateria !dropmateria |
 *             /entwatch !entwatch /ew !ew | /materia [edit|status|give|spawn|clear]
 *   client:   reze_materia | reze_materia_drop | reze_entwatch |
 *             drop (G, while the Materia pistol is the active weapon)
 *   server:   reze_materia_give <player|#id> <type> | reze_materia_spawn <type> [x y z]
 *             | reze_materia_clear | reze_materia_status
 */

import * as reze from "reze";
import * as cfg from "../core/config.js";
import * as core from "../core/engine.js";
import * as admin from "../modules/admin.js";
import * as zoneEditor from "../modules/zone_editor.js";
import {
  MATERIA_TYPES,
  MATERIA_PRESETS,
  getActiveWallCount,
  getActiveEffectCounts,
  precacheEffectAssets,
  castMateriaEffect,
  tickMateriaEffects10Hz,
  clearPlayerEffectState,
  clearAllMateriaEffects,
} from "./materia_effects.js";

export { MATERIA_TYPES, MATERIA_PRESETS, getActiveWallCount, getActiveEffectCounts };

// ============================================================================
// Constants
// ============================================================================

const IN_USE = 32; // E key
const IN_ATTACK = 1; // Left-Click
const IN_ATTACK2 = 2048; // Right-Click
const MATERIA_WEAPON_CLASS = "weapon_p228"; // dedicated Slot 2 materia pistol
const MATERIA_WEAPON_ID = 1; // CSW_P228
const RADAR_SLOT_BASE = 15; // CT hostage slots 15..20 ONLY (1..14 = radar_pings.js)
const RADAR_SLOT_COUNT = 6; // -> slots 15..20
const DROPPER_GRACE_SEC = 2.0;
const ZONE_MIN_RADIUS = 120;
const ZONE_MAX_RADIUS = 420;
const PICKUP_MIN_RADIUS = 24;
const PICKUP_MAX_RADIUS = 128;
const TEAMS = ["human", "zombie", "any"];

const RENDER_FX_NONE = 0;
const RENDER_FX_GLOWSHELL = 19;
const RENDER_NORMAL = 0;

const SND_PICKUP = "items/gunpickup2.wav";
const SND_CAST = "buttons/bell1.wav";

// ============================================================================
// Module State
// ============================================================================

let initialized = false;
let sprPickupBeam = 0;
let materiaSpawns = []; // normalized materia zones for the current map
let activeInstances = []; // live materia instances (world + carried)
let nextInstanceId = 1;
const playerMateria = new Map(); // playerId -> instanceId
const lastButtons = new Map(); // playerId -> buttons bitmask (rising-edge E)
const prevAttackHeld = new Set(); // playerId currently holding IN_ATTACK|IN_ATTACK2 (rising-edge cast)
const grantingWeapon = new Set(); // playerId inside grantMateriaPistol (can_have_player_item bypass)
const lastEntityUseAt = new Map(); // playerId -> gameTime of last entity_use
const entWatchPrefs = new Map(); // playerId -> boolean (default true)
const boxEntToInstance = new Map(); // dropped/thrown weaponbox ent id -> world instance (O(1) entity_touch lookup)
let hadRadarInstances = false; // >0 -> 0 transition guard so CT hostage radar slots clear once

// ============================================================================
// Small Helpers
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

function presetOf(type) {
  return MATERIA_PRESETS[String(type || "").toLowerCase()] || null;
}

function outPrint(actorId, line) {
  if (actorId === 0) {
    reze.server.print(`${line}\n`);
  } else {
    const p = reze.players.byId(actorId);
    if (p && p.connected) p.consolePrint(`${line}\n`);
  }
}

function resolveTargetPlayer(actorId, arg) {
  const q = stripQuotes(arg);
  if (!q) return null;
  const all = reze.players.all().filter((p) => p.connected && !p.hltv);
  let match = null;
  if (q.startsWith("#")) {
    const uid = Number(q.slice(1));
    if (Number.isFinite(uid)) match = all.find((p) => p.userId === uid) || null;
  }
  if (!match && /^\d+$/.test(q)) {
    const slot = Number(q);
    match = all.find((p) => p.id === slot) || all.find((p) => p.userId === slot) || null;
  }
  if (!match) {
    const lower = q.toLowerCase();
    match = all.find((p) => p.name.toLowerCase() === lower) || null;
    if (!match) {
      const partial = all.filter((p) => p.name.toLowerCase().includes(lower));
      if (partial.length === 1) match = partial[0];
      else if (partial.length > 1) {
        outPrint(actorId, `[ReZE Materia] Multiple players match '${q}'. Be more specific or use #userid.`);
        return null;
      }
    }
  }
  if (!match) outPrint(actorId, `[ReZE Materia] No player matching '${q}' found.`);
  return match;
}

// ============================================================================
// Zone Schema & Zone Studio Adapter Helpers
// ============================================================================

/**
 * Normalizes a raw materia zone record into the frozen schema:
 * `{ id, label, materiaType, team, origin, pickupRadius [24..128],
 *    radius, cooldown, duration, maxUses, dropOnDeath, enabled }`.
 */
export function normalizeMateriaZone(raw, idx = 0) {
  const r = raw && typeof raw === "object" ? raw : {};
  const i = Number.isFinite(Number(idx)) ? Math.max(0, Math.floor(Number(idx))) : 0;

  const typeRaw = String(r.materiaType || r.type || "").toLowerCase();
  const materiaType = MATERIA_TYPES.includes(typeRaw) ? typeRaw : MATERIA_TYPES[i % MATERIA_TYPES.length];
  const preset = MATERIA_PRESETS[materiaType];

  const teamRaw = String(r.team || "").toLowerCase();
  const team = TEAMS.includes(teamRaw) ? teamRaw : preset.team;

  return {
    id: typeof r.id === "string" && r.id ? r.id : "materia_" + (i + 1),
    label: typeof r.label === "string" && r.label ? r.label : `${preset.name} Materia`,
    materiaType,
    team,
    origin: toVec3(r.origin) || { x: 0, y: 0, z: 0 },
    pickupRadius: clamp(numOrUndef(r.pickupRadius, 48) ?? 48, PICKUP_MIN_RADIUS, PICKUP_MAX_RADIUS),
    radius: clamp(numOrUndef(r.radius, preset.radius) ?? preset.radius, 32, 1024),
    cooldown: clamp(numOrUndef(r.cooldown, preset.cooldown) ?? preset.cooldown, 5, 300),
    duration: clamp(numOrUndef(r.duration, preset.duration) ?? preset.duration, 0, 120),
    maxUses: Math.max(0, Math.floor(numOrUndef(r.maxUses, preset.maxUses) ?? 0)),
    dropOnDeath: r.dropOnDeath !== false,
    enabled: r.enabled !== false,
  };
}

/**
 * Builds a materia zone from two editor points: posA = pedestal, posB = effect
 * radius edge. Radius is the A->B distance clamped to [120, 420] (falls back
 * to the preset radius when the points are closer than 64u).
 */
export function createMateriaZoneFromTwoPoints(posA, posB, opts = {}) {
  const a = toVec3(posA) || { x: 0, y: 0, z: 0 };
  const b = toVec3(posB) || a;
  const o = opts && typeof opts === "object" ? opts : {};
  const existingCount = Number.isFinite(Number(o.existingCount))
    ? Math.max(0, Math.floor(Number(o.existingCount)))
    : materiaSpawns.length;

  const materiaType = MATERIA_TYPES[existingCount % MATERIA_TYPES.length];
  const preset = MATERIA_PRESETS[materiaType];

  const dist = Math.hypot(b.x - a.x, b.y - a.y, (b.z - a.z) * 0.5);
  const radius = dist < 64 ? preset.radius : clamp(dist, ZONE_MIN_RADIUS, ZONE_MAX_RADIUS);

  return normalizeMateriaZone(
    {
      id: "materia_" + (existingCount + 1),
      materiaType,
      origin: { x: a.x, y: a.y, z: a.z },
      radius,
    },
    existingCount
  );
}

/**
 * Private per-player wireframe of a materia pickup. Every beam goes through
 * `beam`, which uses the optional `drawLine(a, b, color, width, brightness)`
 * callback when provided and otherwise falls back to
 * `reze.fx.beamPointsTo(playerId, ...)`.
 *
 * Unselected zones get a compact 5-beam marker: a floor diamond (±14u at
 * z + 4, 4 beams) plus one vertical center spire up to z + 64. The selected
 * zone draws the full 20-beam view: pedestal square (±12u at z + 4, 4),
 * pyramid spire from the 4 pedestal corners to the apex at z + 64 (4) and a
 * 12-segment outer effect-radius ring (12) — keeping GoldSrc's 128-beam
 * budget intact.
 */
export function renderMateriaZoneWireframe(playerId, zone, sprBeam, selected, drawLine) {
  if (!zone || !reze.fx) return;
  const spr = sprBeam || 0;
  if (typeof drawLine !== "function" && (!(spr > 0) || typeof reze.fx.beamPointsTo !== "function")) return;
  const preset = presetOf(zone.materiaType) || MATERIA_PRESETS.heal;
  const color = preset.color;
  const bright = selected ? 240 : 140;
  const o = zone.origin;
  const beam = (a, b, width) => {
    if (typeof drawLine === "function") drawLine(a, b, color, width, bright);
    else reze.fx.beamPointsTo(playerId, a, b, spr, 3, width, color, bright, 0, 0);
  };

  if (!selected) {
    // Compact marker: floor diamond (±14u at z + 4) + vertical center spire = 5 beams
    const d = [
      { x: o.x + 14, y: o.y, z: o.z + 4 },
      { x: o.x, y: o.y + 14, z: o.z + 4 },
      { x: o.x - 14, y: o.y, z: o.z + 4 },
      { x: o.x, y: o.y - 14, z: o.z + 4 },
    ];
    for (let i = 0; i < 4; i++) beam(d[i], d[(i + 1) % 4], 3);
    beam({ x: o.x, y: o.y, z: o.z }, { x: o.x, y: o.y, z: o.z + 64 }, 3);
    return;
  }

  // Selected: pedestal square (±12u at z + 4) = 4 beams
  const p = [
    { x: o.x - 12, y: o.y - 12, z: o.z + 4 },
    { x: o.x + 12, y: o.y - 12, z: o.z + 4 },
    { x: o.x + 12, y: o.y + 12, z: o.z + 4 },
    { x: o.x - 12, y: o.y + 12, z: o.z + 4 },
  ];
  for (let i = 0; i < 4; i++) beam(p[i], p[(i + 1) % 4], 3);

  // Pyramid spire: 4 pedestal corners -> apex at z + 64 = 4 beams
  const apex = { x: o.x, y: o.y, z: o.z + 64 };
  for (let i = 0; i < 4; i++) beam(p[i], apex, 3);

  // Outer effect-radius ring: 12 segments at z + 4 = 12 beams
  const r = zone.radius || preset.radius;
  const N = 12;
  let prev = null;
  for (let i = 0; i <= N; i++) {
    const ang = (i / N) * Math.PI * 2;
    const pt = { x: o.x + Math.cos(ang) * r, y: o.y + Math.sin(ang) * r, z: o.z + 4 };
    if (prev) beam(prev, pt, 2);
    prev = pt;
  }
}

export function getMateriaZoneSummaryLines(z) {
  if (!z) return [];
  const preset = presetOf(z.materiaType) || MATERIA_PRESETS.heal;
  return [
    `${z.label} [${z.id}] ${preset.name} [${preset.code}] team=${z.team} enabled=${z.enabled}`,
    `origin=(${Math.round(z.origin.x)}, ${Math.round(z.origin.y)}, ${Math.round(z.origin.z)}) radius=${Math.round(z.radius)} pickup=${Math.round(z.pickupRadius)}`,
    `cooldown=${z.cooldown}s duration=${z.duration}s maxUses=${z.maxUses === 0 ? "unlimited" : z.maxUses} dropOnDeath=${z.dropOnDeath}`,
  ];
}

/**
 * Nudges one materia zone field. Supported: materiaType (cycle 7), team,
 * radius (±16), cooldown (±5), duration (±1), pickupRadius (±8),
 * maxUses (±1, 0=unlimited), dropOnDeath, enabled, z (±4).
 */
export function nudgeMateriaZone(z, field, delta, aimPos = null) {
  if (!z) return null;
  const d = Number(delta);
  const step = Number.isFinite(d) ? d : 1;
  switch (String(field)) {
    case "materiaType": {
      const cur = MATERIA_TYPES.indexOf(z.materiaType);
      const ni = (((cur < 0 ? 0 : cur) + Math.round(step)) % MATERIA_TYPES.length + MATERIA_TYPES.length) % MATERIA_TYPES.length;
      z.materiaType = MATERIA_TYPES[ni];
      const preset = MATERIA_PRESETS[z.materiaType];
      z.label = `${preset.name} Materia`;
      break;
    }
    case "team": {
      const cur = TEAMS.indexOf(z.team);
      const ni = (((cur < 0 ? 0 : cur) + Math.round(step)) % TEAMS.length + TEAMS.length) % TEAMS.length;
      z.team = TEAMS[ni];
      break;
    }
    case "radius":
      z.radius = clamp((z.radius || 160) + step * (Math.abs(step) === 16 ? 1 : 1) * (Number.isFinite(d) ? d : 16), 32, 1024);
      break;
    case "cooldown":
      z.cooldown = clamp((z.cooldown || 30) + (Number.isFinite(d) ? d : 5), 5, 300);
      break;
    case "duration":
      z.duration = clamp((z.duration || 0) + (Number.isFinite(d) ? d : 1), 0, 120);
      break;
    case "pickupRadius":
      z.pickupRadius = clamp((z.pickupRadius || 48) + (Number.isFinite(d) ? d : 8), PICKUP_MIN_RADIUS, PICKUP_MAX_RADIUS);
      break;
    case "maxUses":
      z.maxUses = Math.max(0, Math.floor((z.maxUses || 0) + (Number.isFinite(d) ? d : 1)));
      break;
    case "dropOnDeath":
      z.dropOnDeath = z.dropOnDeath === false ? true : false;
      break;
    case "enabled":
      z.enabled = z.enabled === false ? true : false;
      break;
    case "z":
      z.origin = { ...z.origin, z: z.origin.z + (Number.isFinite(d) ? d : 4) };
      break;
    default:
      return null;
  }
  return z;
}

export function getMateriaFineTuneItems(zone, session) {
  const preset = presetOf(zone.materiaType) || MATERIA_PRESETS.heal;
  return [
    { id: "type", label: `Cycle Materia Type (now: ${preset.name})`, field: "materiaType", delta: 1 },
    { id: "team", label: `Cycle Team (now: ${zone.team})`, field: "team", delta: 1 },
    { id: "radius+", label: `Effect Radius +16 (now ${Math.round(zone.radius)})`, field: "radius", delta: 16 },
    { id: "radius-", label: "Effect Radius -16", field: "radius", delta: -16 },
    { id: "pickup+", label: `Pickup Radius +8 (now ${Math.round(zone.pickupRadius)})`, field: "pickupRadius", delta: 8 },
    { id: "pickup-", label: "Pickup Radius -8", field: "pickupRadius", delta: -8 },
    { id: "z+", label: "Origin Z +4", field: "z", delta: 4 },
    { id: "z-", label: "Origin Z -4", field: "z", delta: -4 },
  ];
}

export function getMateriaSettingsItems(zone, session) {
  return [
    { id: "cd+", label: `Cooldown +5s (now ${zone.cooldown}s)`, field: "cooldown", delta: 5 },
    { id: "cd-", label: "Cooldown -5s", field: "cooldown", delta: -5 },
    { id: "dur+", label: `Duration +1s (now ${zone.duration}s)`, field: "duration", delta: 1 },
    { id: "dur-", label: "Duration -1s", field: "duration", delta: -1 },
    { id: "uses+", label: `Max Uses +1 (now ${zone.maxUses === 0 ? "unlimited" : zone.maxUses})`, field: "maxUses", delta: 1 },
    { id: "uses-", label: "Max Uses -1 (0 = unlimited)", field: "maxUses", delta: -1 },
    { id: "drop", label: `Drop On Death (now: ${zone.dropOnDeath ? "ON" : "OFF"})`, field: "dropOnDeath", delta: 1 },
    { id: "enabled", label: `Enabled (now: ${zone.enabled === false ? "OFF" : "ON"})`, field: "enabled", delta: 1 },
  ];
}

export function getMateriaCustomMenuItems(zone, session) {
  const preset = presetOf(zone.materiaType) || MATERIA_PRESETS.heal;
  return [
    { id: "move_spawn_here", label: "Move Spawn Here (Crosshair)", enabled: true },
    { id: "test_cast_here", label: `Test-Cast ${preset.name} Here`, enabled: true },
    { id: "give_self", label: `Give ${preset.name} Materia To Yourself`, enabled: true },
  ];
}

export function onMateriaCustomMenuAction(playerId, actionId, zone, session, aimPos) {
  const preset = presetOf(zone.materiaType) || MATERIA_PRESETS.heal;
  switch (String(actionId)) {
    case "move_spawn_here": {
      const pos = toVec3(aimPos) || zone.origin;
      zone.origin = { x: pos.x, y: pos.y, z: pos.z };
      // keep any live world instance of this zone in sync
      const inst = activeInstances.find((i) => i.zoneId === zone.id && i.state === "world");
      if (inst) inst.origin = { x: pos.x, y: pos.y, z: pos.z };
      return { changed: true, message: `^4[ReZE]^1 Materia spawn #${zone.id} moved to crosshair (${Math.round(pos.x)}, ${Math.round(pos.y)}, ${Math.round(pos.z)}).` };
    }
    case "test_cast_here": {
      const pos = toVec3(aimPos) || zone.origin;
      const res = castMateriaEffect(playerId, zone, pos);
      return {
        changed: false,
        message: `^4[ReZE]^1 Test-cast ${preset.name} [${preset.code}]: ${res.summary} (affected: ${res.affectedCount}).`,
      };
    }
    case "give_self": {
      const inst = giveMateriaToPlayer(playerId, zone.materiaType, { force: true, fromZone: zone });
      return {
        changed: false,
        message: inst
          ? `^4[ReZE]^1 Given ^3${preset.name} Materia^1 [${preset.code}] to yourself.`
          : `^4[ReZE]^1 Could not give materia (invalid type or player).`,
      };
    }
    default:
      return { changed: false, message: `^4[ReZE]^1 Unknown materia action '${actionId}'.` };
  }
}

/** Editor test: cast the zone's materia once at its own origin (non-fatal). */
export function onMateriaTestZone(playerId, zone, onDone) {
  const p = reze.players.byId(playerId);
  const preset = presetOf(zone.materiaType) || MATERIA_PRESETS.heal;
  if (p && p.connected && !p.bot && !p.hltv) {
    p.chat(`^4[ReZE]^1 Test-casting ^3${preset.name} Materia^1 [${preset.code}] at zone #${zone.id}...`);
  }
  const res = castMateriaEffect(playerId, zone, zone.origin);
  if (p && p.connected && !p.bot && !p.hltv) {
    p.chat(`^4[ReZE]^1 Result: ${res.summary} (affected: ${res.affectedCount})`);
  }
  outPrint(playerId, `[ReZE Materia] Test cast zone #${zone.id} (${zone.materiaType}): ${res.summary} affected=${res.affectedCount}`);
  const tid = reze.setTimeout(() => {
    if (typeof onDone === "function") onDone();
  }, 2500);
  return tid;
}

// ============================================================================
// Live Round Runtime
// ============================================================================

function makeInstance(zone, overrides = {}) {
  const preset = presetOf(zone.materiaType) || MATERIA_PRESETS.heal;
  const now = reze.server.gameTime;
  return {
    id: nextInstanceId++,
    zoneId: zone.id || null,
    materiaType: zone.materiaType,
    team: zone.team || preset.team,
    label: preset.name,
    code: preset.code,
    color: preset.color,
    origin: { x: zone.origin.x, y: zone.origin.y, z: zone.origin.z },
    pickupRadius: zone.pickupRadius ?? 48,
    radius: zone.radius ?? preset.radius,
    cooldown: zone.cooldown ?? preset.cooldown,
    duration: zone.duration ?? preset.duration,
    maxUses: zone.maxUses ?? preset.maxUses,
    usesLeft: zone.maxUses ?? preset.maxUses,
    state: "world", // "world" | "player"
    ownerId: 0,
    boxEntId: 0, // weaponbox entity id while dropped/thrown in the world
    weaponEntId: 0, // inventory weapon entity id of the carrier's materia pistol
    dropperId: 0,
    droppedAt: 0,
    lastCastAt: -1000,
    createdAt: now,
    dropOnDeath: zone.dropOnDeath !== false,
    ...overrides,
  };
}

function removeInstance(inst) {
  if (inst) removeBoxEntity(inst);
  const idx = activeInstances.indexOf(inst);
  if (idx >= 0) activeInstances.splice(idx, 1);
  if (inst && inst.ownerId >= 1) {
    if (playerMateria.get(inst.ownerId) === inst.id) playerMateria.delete(inst.ownerId);
    prevAttackHeld.delete(inst.ownerId);
  }
}

/**
 * Reloads the materia spawn zones for the current map (Zone Studio storage
 * first, `materia.spawns` config fallback) and safely syncs live world
 * instances: fields refreshed, instances of deleted/disabled zones removed.
 */
export function reloadMateriaSpawns() {
  let zones = [];
  try {
    const saved = zoneEditor.loadZones("materia");
    if (Array.isArray(saved) && saved.length > 0) zones = saved;
  } catch (_err) {
    zones = [];
  }
  if (zones.length === 0) {
    const cfgZones = cfg.get("materia.spawns", null);
    if (Array.isArray(cfgZones) && cfgZones.length > 0) {
      zones = cfgZones.map((z, i) => normalizeMateriaZone(z, i));
    } else {
      zones = [];
    }
  }
  materiaSpawns = zones;

  // Sync live world instances with the (possibly edited) zones
  for (const inst of activeInstances.slice()) {
    if (inst.state !== "world") continue;
    const z = materiaSpawns.find((zz) => zz.id === inst.zoneId);
    if (!z || z.enabled === false) {
      removeInstance(inst);
      continue;
    }
    inst.origin = { x: z.origin.x, y: z.origin.y, z: z.origin.z };
    inst.materiaType = z.materiaType;
    inst.team = z.team;
    inst.pickupRadius = z.pickupRadius;
    inst.radius = z.radius;
    inst.cooldown = z.cooldown;
    inst.duration = z.duration;
    if (inst.maxUses > 0 && inst.usesLeft > inst.maxUses) inst.usesLeft = inst.maxUses;
    const preset = presetOf(z.materiaType);
    if (preset) {
      inst.label = preset.name;
      inst.code = preset.code;
      inst.color = preset.color;
    }
  }

  // During ACTIVE rounds, make sure every enabled zone has a world crystal
  if (core.getState() === core.State.ACTIVE) {
    for (const z of materiaSpawns) {
      if (z.enabled === false) continue;
      if (!activeInstances.some((i) => i.zoneId === z.id && i.state === "world")) {
        activeInstances.push(makeInstance(z));
      }
    }
  }
  return materiaSpawns.slice();
}

/** Spawns one world crystal per enabled zone at round start. */
export function spawnRoundMateria() {
  clearRoundMateria();
  let spawned = 0;
  for (const z of materiaSpawns) {
    if (z.enabled === false) continue;
    activeInstances.push(makeInstance(z));
    spawned++;
  }
  if (spawned > 0) {
    reze.server.print(`[ReZE Materia] Spawned ${spawned} materia crystal(s) for round on '${reze.server.mapName}'.`);
  }
  return spawned;
}

/**
 * Clears every live instance, all carrier states, the CT hostage radar slots
 * 15..20 and all lingering combat effects (walls, auras, vortices, burns,
 * freezes).
 */
export function clearRoundMateria() {
  for (const inst of activeInstances) removeBoxEntity(inst);
  activeInstances = [];
  boxEntToInstance.clear();
  playerMateria.clear();
  grantingWeapon.clear();
  prevAttackHeld.clear();
  lastButtons.clear();
  lastEntityUseAt.clear();
  for (const p of reze.players.all()) {
    if (!p.connected) continue;
    // no connected player keeps an empty weapon_p228 after a clear
    stripMateriaPistol(p);
    if (p.bot || p.hltv) continue;
    for (let idx = 0; idx < RADAR_SLOT_COUNT; idx++) {
      try {
        reze.radar.hostageKill(p.id, RADAR_SLOT_BASE + idx);
      } catch (_err) {
        // radar API unavailable — ignore
      }
    }
  }
  try {
    clearAllMateriaEffects();
  } catch (err) {
    reze.server.error(`[ReZE Materia] clearAllMateriaEffects error: ${err}`);
  }
}

export function getMateriaSpawns() {
  return materiaSpawns.slice();
}

export function getActiveMateriaInstances() {
  return activeInstances.slice();
}

/** Returns the materia instance currently carried by `playerId`, or null. */
export function getPlayerMateria(playerId) {
  const id = playerMateria.get(Number(playerId));
  if (id === undefined) return null;
  return activeInstances.find((i) => i.id === id) || null;
}

function canPickupTeam(playerId, inst) {
  if (!inst) return false;
  if (inst.team === "any") return true;
  if (inst.team === "human") return core.isHuman(playerId);
  if (inst.team === "zombie") return core.isZombie(playerId);
  return false;
}

/**
 * Removes the dropped/thrown weaponbox entity of a world instance (if any)
 * and clears `inst.boxEntId`.
 */
function removeBoxEntity(inst) {
  if (inst && inst.boxEntId > 0) {
    const boxEnt = reze.entities.byId(inst.boxEntId);
    if (boxEnt && boxEnt.valid) {
      try {
        boxEnt.remove();
      } catch (_err) {
        // ignore
      }
    }
    boxEntToInstance.delete(inst.boxEntId);
    inst.boxEntId = 0;
  }
}

/**
 * Grants the dedicated materia pistol (`weapon_p228`, Slot 2) with an empty
 * clip and 0 backpack ammo. `grantingWeapon` lets `can_have_player_item`
 * accept the engine-granted item. Returns the weapon entity id (> 0) or 0.
 */
function grantMateriaPistol(p) {
  if (!p || !p.alive || !core.isHuman(p.id)) return 0;
  if (p.hasItem(MATERIA_WEAPON_CLASS)) {
    p.setBpAmmo(MATERIA_WEAPON_ID, 0);
    return 0;
  }
  grantingWeapon.add(p.id);
  try {
    const wepEnt = p.giveItem(MATERIA_WEAPON_CLASS, reze.GiveType.Append);
    if (wepEnt > 0) reze.entities.setWeaponClip(wepEnt, 0);
    p.setBpAmmo(MATERIA_WEAPON_ID, 0);
    return wepEnt;
  } finally {
    grantingWeapon.delete(p.id);
  }
}

/** Removes the materia pistol from a player who should no longer hold it. */
function stripMateriaPistol(p) {
  if (p && p.hasItem && p.hasItem(MATERIA_WEAPON_CLASS)) {
    try {
      p.removeItem(MATERIA_WEAPON_CLASS);
    } catch (_err) {
      // ignore
    }
  }
}

function attachInstanceToPlayer(inst, p) {
  if (!inst || !p) return;
  removeBoxEntity(inst); // world weaponbox/orb is consumed once carried
  inst.state = "player";
  inst.ownerId = p.id;
  inst.dropperId = 0;
  inst.droppedAt = 0;
  inst.origin = { x: p.origin.x, y: p.origin.y, z: p.origin.z + 16 };
  playerMateria.set(p.id, inst.id);
  const wepEnt = grantMateriaPistol(p);
  inst.weaponEntId = wepEnt || 0;
  if (p.connected) {
    try {
      p.setRendering(RENDER_FX_GLOWSHELL, inst.color, RENDER_NORMAL, 24);
    } catch (_err) {
      // ignore
    }
    if (typeof reze.sound.emit === "function") {
      reze.sound.emit(p.id, 0, 3, SND_PICKUP, 1.0, 0.8, 0, 100);
    }
    if (!p.bot && !p.hltv) {
      p.chat(
        `^4[ReZE]^1 You picked up ^3${inst.label} Materia^1 [${inst.code}] — held in ^3Slot 2^1 (weapon_p228). ` +
          `^3Left-Click / E^1 to cast, ^3G^1 to throw.`
      );
    }
  }
}

/**
 * Gives a materia item to a player: creates (or attaches) an active carried
 * instance synced in `activeInstances` so it shows up in the EntWatch HUD and
 * can be cast/dropped immediately. Works in any game state (admins/tests).
 * `opts.force === true` replaces any currently held materia (drops it first).
 * `opts.fromZone` seeds the instance fields from a zone.
 */
export function giveMateriaToPlayer(playerId, materiaType, opts = {}) {
  const p = reze.players.byId(playerId);
  if (!p || !p.connected) return null;
  const type = String(materiaType || "").toLowerCase();
  const preset = presetOf(type);
  if (!preset) return null;

  const existing = getPlayerMateria(playerId);
  if (existing && !opts.force) return existing;
  if (existing) dropPlayerMateria(playerId, opts);

  const zone = opts.fromZone || materiaSpawns.find((z) => z.materiaType === type) || {
    id: null,
    materiaType: type,
    team: opts.team || preset.team,
    origin: p.origin,
    pickupRadius: 48,
    radius: preset.radius,
    cooldown: preset.cooldown,
    duration: preset.duration,
    maxUses: preset.maxUses,
    dropOnDeath: true,
  };

  const inst = makeInstance(zone, {
    team: opts.team || zone.team || preset.team,
    state: "player",
    ownerId: playerId,
  });
  activeInstances.push(inst);
  attachInstanceToPlayer(inst, p);
  // Keep the E-key rising edge clean right after receiving materia (the 10 Hz
  // loop may have been idle-returned while no instances existed)
  lastButtons.set(playerId, p.buttons || 0);
  return inst;
}

/**
 * Casts the player's held materia. Enforces alive, team (unless "any"),
 * cooldown and maxUses; updates `lastCastAt`, runs the effect, sets the
 * cooldown bar and announces the result in chat.
 * Returns `{ ok, reason?, summary?, affectedCount? }`.
 */
export function castPlayerMateria(playerId, originOverride = null) {
  const p = reze.players.byId(playerId);
  if (!p || !p.connected) return { ok: false, reason: "not_connected" };
  if (!p.alive) return { ok: false, reason: "not_alive" };
  const inst = getPlayerMateria(playerId);
  if (!inst) return { ok: false, reason: "no_materia" };

  if (inst.team !== "any") {
    if (inst.team === "human" && !core.isHuman(playerId)) return { ok: false, reason: "wrong_team" };
    if (inst.team === "zombie" && !core.isZombie(playerId)) return { ok: false, reason: "wrong_team" };
  }

  const now = reze.server.gameTime;
  if (inst.maxUses > 0 && inst.usesLeft <= 0) return { ok: false, reason: "depleted" };
  const cdEv = { playerId, materiaType: inst.materiaType, baseCooldown: inst.cooldown, effectiveCooldown: inst.cooldown };
  core.emit("materia_cd_calc", cdEv);
  const effectiveCd = Math.max(1, Number(cdEv.effectiveCooldown) || inst.cooldown);
  const cdLeft = effectiveCd - (now - inst.lastCastAt);
  if (cdLeft > 0) return { ok: false, reason: "cooldown", cooldownLeft: cdLeft };

  inst.lastCastAt = now;
  if (inst.maxUses > 0) inst.usesLeft--;

  const res = castMateriaEffect(playerId, inst, originOverride);
  try {
    p.barTime2(effectiveCd, 100);
  } catch (_err) {
    // barTime2 unsupported — ignore
  }
  if (res && res.ok !== false) {
    core.emit("materia_cast", { playerId, materiaType: inst.materiaType });
  }
  if (typeof reze.sound.emit === "function") {
    reze.sound.emit(playerId, 0, 3, SND_CAST, 0.9, 0.8, 0, 105);
  }
  if (!p.bot && !p.hltv) {
    p.chat(
      `^4[ReZE]^1 ^3${inst.label} Materia^1 [${inst.code}]: ${res.summary} (^4${res.affectedCount}^1 affected)` +
        (inst.maxUses > 0 ? ` — uses left: ^4${inst.usesLeft}^1` : "")
    );
  }
  return { ok: res.ok !== false, summary: res.summary, affectedCount: res.affectedCount };
}

/**
 * Drops the player's held materia back into the world with a +2s dropper
 * grace (the dropper cannot re-pick it instantly). An alive carrier holding
 * the materia pistol throws/drops it as a glowing `weaponbox` (weapon_p228);
 * otherwise (dead/infected/disconnected) any leftover pistol is stripped and
 * a plain world orb is left at the drop origin so the Materia stays
 * recoverable. `opts.thrown === true` marks a G-key throw in the broadcast.
 * Clears the carrier's cooldown bar and announces the drop.
 * Returns true on success.
 */
export function dropPlayerMateria(playerId, opts = {}) {
  const p = reze.players.byId(playerId);
  const inst = getPlayerMateria(playerId);
  if (!p || !inst) return false;
  const now = reze.server.gameTime;
  const thrown = opts.thrown === true;

  inst.state = "world";
  inst.ownerId = 0;
  inst.weaponEntId = 0;
  inst.dropperId = playerId;
  inst.droppedAt = now;
  playerMateria.delete(playerId);
  prevAttackHeld.delete(playerId);

  let boxId = 0;
  if (p.alive && p.hasItem(MATERIA_WEAPON_CLASS)) {
    try {
      boxId = p.dropItem(MATERIA_WEAPON_CLASS);
    } catch (_err) {
      boxId = 0;
    }
  }
  if (boxId > 0) {
    inst.boxEntId = boxId;
    boxEntToInstance.set(boxId, inst);
    const boxEnt = reze.entities.byId(boxId);
    if (boxEnt && boxEnt.valid) {
      try {
        boxEnt.setRendering(RENDER_FX_GLOWSHELL, inst.color, RENDER_NORMAL, 20);
      } catch (_err) {
        // ignore
      }
      inst.origin = { x: boxEnt.origin.x, y: boxEnt.origin.y, z: boxEnt.origin.z };
    } else {
      inst.origin = { x: p.origin.x, y: p.origin.y, z: p.origin.z + 8 };
    }
    if (sprPickupBeam > 0 && typeof reze.fx.beamFollow === "function") {
      try {
        reze.fx.beamFollow(boxId, sprPickupBeam, 8, 5, inst.color, 200);
      } catch (_err) {
        // ignore
      }
    }
  } else {
    stripMateriaPistol(p);
    const o = toVec3(opts.origin) || { x: p.origin.x, y: p.origin.y, z: p.origin.z + 8 };
    if (inst.boxEntId > 0) boxEntToInstance.delete(inst.boxEntId);
    inst.boxEntId = 0;
    inst.origin = { x: o.x, y: o.y, z: o.z };
  }

  try {
    p.barTime2(0);
  } catch (_err) {
    // ignore
  }
  try {
    p.setRendering(RENDER_FX_NONE, { r: 255, g: 255, b: 255 }, RENDER_NORMAL, 0);
  } catch (_err) {
    // ignore
  }
  reze.hud.chat(
    0,
    thrown
      ? `^4[ReZE]^1 ^3${p.name}^1 threw ^3${inst.label} Materia^1 [${inst.code}] — walk over it or press ^3E^1 to pick up.`
      : `^4[ReZE]^1 ^3${p.name}^1 dropped ^3${inst.label} Materia^1 [${inst.code}] — walk over it or press ^3E^1 to pick up.`
  );
  return true;
}

// ============================================================================
// EntWatch HUD
// ============================================================================

export function isEntWatchEnabledFor(playerId) {
  return entWatchPrefs.get(Number(playerId)) !== false;
}

export function setEntWatchEnabledFor(playerId, enabled) {
  entWatchPrefs.set(Number(playerId), Boolean(enabled));
  return isEntWatchEnabledFor(playerId);
}

/**
 * Readable EntWatch lines, e.g.:
 *   `[HEAL] PlayerName [READY]` / `[WALL] PlayerName [42s]` / `[FIRE] PlayerName [EMPTY]`
 *   `[HEAL] Unclaimed`
 * Used by the EntWatch DHUD and by automated tests.
 */
export function formatEntWatchLines(now = reze.server.gameTime) {
  const lines = [];
  for (const inst of activeInstances) {
    const code = inst.code || (presetOf(inst.materiaType) || { code: "???" }).code;
    if (inst.state === "player" && inst.ownerId >= 1) {
      const cp = reze.players.byId(inst.ownerId);
      const name = cp && cp.connected && cp.name ? cp.name : `Player #${inst.ownerId}`;
      let tag;
      if (inst.maxUses > 0 && inst.usesLeft <= 0) {
        tag = "[EMPTY]";
      } else {
        const cdLeft = inst.cooldown - (now - inst.lastCastAt);
        tag = cdLeft > 0 ? `[${Math.ceil(cdLeft)}s]` : "[READY]";
      }
      lines.push(`[${code}] ${name} ${tag}`);
    } else {
      lines.push(`[${code}] Unclaimed`);
    }
  }
  return lines;
}

// ============================================================================
// Pickup / Activation (tick_10hz + entity_use + entity_touch)
// ============================================================================

function canPlayerPickWorld(p) {
  if (!p || !p.connected || !p.alive) return false;
  const st = core.getState();
  if (st === core.State.ROUND_END) return false;
  if (st === core.State.ACTIVE) return true;
  // WAITING / WARMUP / COUNTDOWN: real players can pick up, cast and throw
  // Materia freely (including solo testing), while bots never snag pre-round.
  return !p.bot && !p.hltv;
}

function nearestWorldInstance(p) {
  let best = null;
  let bestD = Infinity;
  for (const inst of activeInstances) {
    if (inst.state !== "world") continue;
    const dx = p.origin.x - inst.origin.x;
    const dy = p.origin.y - inst.origin.y;
    const dz = p.origin.z - inst.origin.z;
    if (Math.abs(dz) > 64) continue;
    const d = Math.hypot(dx, dy);
    if (d <= inst.pickupRadius && d < bestD) {
      best = inst;
      bestD = d;
    }
  }
  return best;
}

function canPickup(playerId, inst, now) {
  if (!canPickupTeam(playerId, inst)) return false;
  // +2s dropper grace: the player who dropped it cannot instantly re-grab it
  if (inst.dropperId === playerId && now - inst.droppedAt < DROPPER_GRACE_SEC) return false;
  return true;
}

/** Small floating-crystal FX over each world instance (every 10 Hz tick). */
function drawPickupCrystals(now) {
  for (const inst of activeInstances) {
    if (inst.state !== "world") continue;
    const bob = Math.sin(now * 2 + inst.id) * 4;
    const top = { x: inst.origin.x, y: inst.origin.y, z: inst.origin.z + 28 + bob };
    const bottom = { x: inst.origin.x, y: inst.origin.y, z: inst.origin.z + 4 + bob };
    if (sprPickupBeam > 0 && typeof reze.fx.beamPoints === "function" && inst.color) {
      try {
        reze.fx.beamPoints(bottom, top, sprPickupBeam, 2, 5, inst.color, 220, 0, 1);
      } catch (_err) {
        // skip beam if unavailable; dlight still shows
      }
    }
    if (typeof reze.fx.dlight === "function") {
      reze.fx.dlight({ x: inst.origin.x, y: inst.origin.y, z: inst.origin.z + 20 }, 18, inst.color, 2, 20);
    }
  }
}

function onTick10Hz(now) {
  const tok = reze.perf.begin("materia.tick_10hz");
  try {
    try {
      tickMateriaEffects10Hz(now);
    } catch (err) {
      reze.server.error(`[ReZE Materia] tickMateriaEffects10Hz error: ${err}`);
    }

    // O(1) idle: with zero instances in the world or carried, only the combat
    // effects updater above keeps running — skip crystal draws, box syncs and
    // the players.alive() pickup/cast loop entirely.
    if (activeInstances.length === 0 && playerMateria.size === 0) return;

    drawPickupCrystals(now);

    // Sync dropped/thrown weaponboxes with their world instances; if a box
    // entity vanished unexpectedly, fall back to the drawn world orb at
    // inst.origin so the Materia never becomes invisible.
    for (const inst of activeInstances) {
      if (inst.state !== "world" || inst.boxEntId <= 0) continue;
      const boxEnt = reze.entities.byId(inst.boxEntId);
      if (boxEnt && boxEnt.valid) {
        inst.origin = { x: boxEnt.origin.x, y: boxEnt.origin.y, z: boxEnt.origin.z };
      } else {
        if (inst.boxEntId > 0) boxEntToInstance.delete(inst.boxEntId);
        inst.boxEntId = 0;
      }
    }

    const useKey = Boolean(cfg.get("materia.use_key_activate", true));

    for (const p of reze.players.alive()) {
      if (!p.connected) continue;
      const id = p.id;
      if (canPlayerPickWorld(p) && !zoneEditor.isEditing(id)) {
        // Walk-over pickup: real players any time outside ROUND_END, bots only ACTIVE
        if (!getPlayerMateria(id)) {
          const inst = nearestWorldInstance(p);
          if (inst && canPickup(id, inst, now)) {
            attachInstanceToPlayer(inst, p);
          }
        }
        // Rising-edge E key (IN_USE): manual pickup, gated by the entity_use
        // cooldown so map buttons don't double-fire the pickup
        if (useKey) {
          const pressed = (p.buttons & IN_USE) !== 0;
          const prev = (lastButtons.get(id) || 0) & IN_USE;
          const prevOld = (p.oldButtons & IN_USE) !== 0;
          const lastUse = lastEntityUseAt.get(id) || 0;
          if (pressed && !prev && !prevOld && now - lastUse >= 0.25) {
            if (getPlayerMateria(id)) {
              castPlayerMateria(id);
            } else {
              const inst = nearestWorldInstance(p);
              if (inst && canPickup(id, inst, now)) {
                attachInstanceToPlayer(inst, p);
              }
            }
          }
        }
      }
      // Materia pistol active: Left-Click / Right-Click cast on rising edge
      const heldInst = getPlayerMateria(id);
      if (heldInst && p.activeWeaponId === MATERIA_WEAPON_ID) {
        p.nextAttack = 0.5;
        const atk = (p.buttons & (IN_ATTACK | IN_ATTACK2)) !== 0;
        if (atk && !prevAttackHeld.has(id)) castPlayerMateria(id);
        if (atk) prevAttackHeld.add(id);
        else prevAttackHeld.delete(id);
      } else {
        prevAttackHeld.delete(id);
      }
      lastButtons.set(id, p.buttons);
    }
  } finally {
    reze.perf.end(tok);
  }
}

// ============================================================================
// Radar + EntWatch DHUD (tick_1hz)
// ============================================================================

function onTick1Hz(now) {
  if (activeInstances.length === 0) {
    // O(1) idle — but on the >0 -> 0 transition, clear the CT hostage radar
    // slots once so no stale icons linger (clearRoundMateria already does
    // this on full clears; this covers single-instance removals).
    if (hadRadarInstances) {
      hadRadarInstances = false;
      for (const p of reze.players.all()) {
        if (!p.connected || p.bot || p.hltv) continue;
        for (let idx = 0; idx < RADAR_SLOT_COUNT; idx++) {
          try {
            reze.radar.hostageKill(p.id, RADAR_SLOT_BASE + idx);
          } catch (_err) {
            // radar API unavailable — ignore
          }
        }
      }
    }
    return;
  }
  hadRadarInstances = true;

  // EntWatch DHUD — per-player, non-bots with EntWatch enabled; skipped when
  // no materia instances exist at all
  if (activeInstances.length > 0) {
    const lines = formatEntWatchLines(now);
    if (lines.length > 0) {
      const text = `Materia:\n${lines.join("\n")}`;
      for (const p of reze.players.all()) {
        if (!p.connected || p.bot || p.hltv) continue;
        if (!isEntWatchEnabledFor(p.id)) continue;
        try {
          reze.hud.dhud(
            p.id,
            { x: 0.015, y: 0.24, r: 165, g: 235, b: 255, holdTime: 1.15 },
            text
          );
        } catch (_err) {
          // dhud unsupported — ignore
        }
      }
    }
  }

  // Radar icons: up to 6 unclaimed human materia on CT hostage slots 15..20
  const unclaimed = activeInstances
    .filter((i) => i.state === "world" && (i.team === "human" || i.team === "any"))
    .slice(0, RADAR_SLOT_COUNT);
  for (const p of reze.players.all()) {
    if (!p.connected || p.bot || p.hltv) continue;
    for (let idx = 0; idx < RADAR_SLOT_COUNT; idx++) {
      const slot = RADAR_SLOT_BASE + idx; // 15..20
      try {
        if (idx < unclaimed.length) {
          reze.radar.hostagePos(p.id, slot, unclaimed[idx].origin, 1);
        } else {
          reze.radar.hostageKill(p.id, slot);
        }
      } catch (_err) {
        // radar API unavailable — ignore
      }
    }
  }

  // READY notification: whisper to carriers whose cooldown just elapsed
  for (const inst of activeInstances) {
    if (inst.state !== "player" || inst.ownerId < 1) continue;
    if (inst.maxUses > 0 && inst.usesLeft <= 0) continue;
    const cp = reze.players.byId(inst.ownerId);
    if (!cp || !cp.connected || !cp.alive || cp.bot || cp.hltv) continue;
    const cdLeft = inst.cooldown - (now - inst.lastCastAt);
    if (cdLeft <= 0 && now - inst.lastCastAt > 0 && now - inst.lastCastAt < 1.5) {
      cp.chat(`^4[ReZE]^1 Your ^3${inst.label} Materia^1 [${inst.code}] is ^3READY^1 — /use to cast!`);
    }
  }
}

// ============================================================================
// Event Handlers
// ============================================================================

function onEntityUse(ev) {
  if (!ev) return;
  const act = Number(ev.activator) || 0;
  if (act >= 1) lastEntityUseAt.set(act, reze.server.gameTime);
}

function onPlayerKilledPost(ev) {
  if (!ev) return;
  const victim = Number(ev.victim) || 0;
  if (victim >= 1) {
    const inst = getPlayerMateria(victim);
    if (inst) {
      if (inst.dropOnDeath) dropPlayerMateria(victim);
      else removeInstance(inst);
    }
    // a dead player never retains an empty weapon_p228
    const vp = reze.players.byId(victim);
    if (vp) stripMateriaPistol(vp);
    try {
      clearPlayerEffectState(victim);
    } catch (err) {
      reze.server.error(`[ReZE Materia] clearPlayerEffectState error: ${err}`);
    }
  }
}

function onInfectPost(ev) {
  if (!ev) return;
  const victim = Number(ev.victim ?? ev.id) || 0;
  if (victim < 1) return;
  const inst = getPlayerMateria(victim);
  if (inst) {
    // a human-team materia cannot stay on a freshly infected player
    if (inst.team === "human" || inst.team === "any") dropPlayerMateria(victim);
    else removeInstance(inst);
  }
  // a freshly infected player never retains an empty weapon_p228
  const vp = reze.players.byId(victim);
  if (vp) stripMateriaPistol(vp);
  try {
    clearPlayerEffectState(victim);
  } catch (err) {
    reze.server.error(`[ReZE Materia] clearPlayerEffectState error: ${err}`);
  }
}

function onPlayerDisconnect(ev) {
  if (!ev) return;
  const id = Number(ev.playerId) || 0;
  if (id < 1) return;
  const inst = getPlayerMateria(id);
  if (inst) removeInstance(inst);
  const p = reze.players.byId(id);
  if (p) stripMateriaPistol(p);
  try {
    clearPlayerEffectState(id);
  } catch (_err) {
    // ignore
  }
  lastButtons.delete(id);
  lastEntityUseAt.delete(id);
  prevAttackHeld.delete(id);
  grantingWeapon.delete(id);
}

// ============================================================================
// Commands
// ============================================================================

function printStatus(actorId) {
  const lines = [];
  lines.push("===== ReZE Materia Status =====");
  lines.push(`Map: ${reze.server.mapName || "?"} | State: ${core.getState()} | Zones: ${materiaSpawns.length}`);
  for (const z of materiaSpawns) {
    const preset = presetOf(z.materiaType) || { name: z.materiaType };
    lines.push(
      `  zone #${z.id} ${preset.name} [${preset.code}] team=${z.team} enabled=${z.enabled !== false} radius=${Math.round(z.radius)} cd=${z.cooldown}s dur=${z.duration}s uses=${z.maxUses === 0 ? "inf" : z.maxUses}`
    );
  }
  lines.push(`Active instances: ${activeInstances.length} (walls: ${getActiveWallCount()})`);
  for (const line of formatEntWatchLines()) lines.push(`  ${line}`);
  const counts = getActiveEffectCounts();
  lines.push(
    `Effects: walls=${counts.walls} vortices=${counts.vortices} auras=${counts.auras} burns=${counts.burns} freezes=${counts.freezes}`
  );
  lines.push("===============================");
  for (const line of lines) outPrint(actorId, line);
  const p = actorId > 0 ? reze.players.byId(actorId) : null;
  if (p && p.connected) {
    p.chat(`^4[ReZE]^1 Materia: ${activeInstances.length} active instance(s), ${materiaSpawns.length} zone(s) — see console.`);
  }
}

export function spawnMateriaAt(type, origin) {
  const preset = presetOf(type);
  if (!preset) return null;
  const zoneLike = {
    id: null,
    materiaType: preset.type,
    team: preset.team,
    origin: origin || { x: 0, y: 0, z: 64 },
    pickupRadius: 48,
    radius: preset.radius,
    cooldown: preset.cooldown,
    duration: preset.duration,
    maxUses: preset.maxUses,
    dropOnDeath: true,
  };
  const inst = makeInstance(zoneLike);
  activeInstances.push(inst);
  return inst;
}

function handleChatMateria(p, args) {
  const sub = String((args && args[0]) || "status").toLowerCase();
  if (sub === "status") {
    printStatus(p.id);
    return;
  }
  if (!admin.isAdmin(p.id)) {
    p.chat("^4[ReZE]^1 You do not have access to this command.");
    return;
  }
  switch (sub) {
    case "edit": {
      const ok = zoneEditor.enterEditor(p.id, "materia");
      p.chat(ok ? "^4[ReZE]^1 Materia zone editor opened." : "^4[ReZE]^1 Could not enter the zone editor.");
      return;
    }
    case "give": {
      const target = resolveTargetPlayer(p.id, args[1]);
      const type = String(args[2] || "").toLowerCase();
      if (!target || !presetOf(type)) {
        p.chat(`^4[ReZE]^1 Usage: /materia give <player|#id> <${MATERIA_TYPES.join("|")}>`);
        return;
      }
      const inst = giveMateriaToPlayer(target.id, type, { force: true });
      p.chat(inst ? `^4[ReZE]^1 Gave ${presetOf(type).name} materia to ^3${target.name}^1.` : "^4[ReZE]^1 Give failed.");
      return;
    }
    case "spawn": {
      const type = String(args[1] || "").toLowerCase();
      if (!presetOf(type)) {
        p.chat(`^4[ReZE]^1 Usage: /materia spawn <${MATERIA_TYPES.join("|")}>`);
        return;
      }
      // Spawn ~96u in front of the player along horizontal yaw, clamped
      // against walls, then snapped to the floor below the landing point.
      const yawRad = ((p.viewAngles ? p.viewAngles.y : 0) * Math.PI) / 180;
      const fwdX = Math.cos(yawRad);
      const fwdY = Math.sin(yawRad);
      const eyePos = {
        x: p.origin.x,
        y: p.origin.y,
        z: p.origin.z + (p.viewOfs && Number.isFinite(p.viewOfs.z) ? p.viewOfs.z : 18),
      };
      const targetPos = { x: eyePos.x + fwdX * 96, y: eyePos.y + fwdY * 96, z: eyePos.z };
      const tr = reze.entities.traceLine(eyePos, targetPos, p.id, true);
      let pos;
      if (tr && tr.fraction < 1.0) {
        pos = { x: tr.endPos.x - fwdX * 20, y: tr.endPos.y - fwdY * 20, z: tr.endPos.z };
      } else {
        pos = { x: targetPos.x, y: targetPos.y, z: targetPos.z };
      }
      let spawnZ = p.origin.z - 20;
      const floorTr = reze.entities.traceLine(
        { x: pos.x, y: pos.y, z: pos.z + 32 },
        { x: pos.x, y: pos.y, z: pos.z - 256 },
        p.id,
        true
      );
      if (floorTr && !floorTr.allSolid && floorTr.fraction < 1.0) {
        spawnZ = floorTr.endPos.z + 12;
      }
      const inst = spawnMateriaAt(type, { x: pos.x, y: pos.y, z: spawnZ });
      p.chat(inst ? `^4[ReZE]^1 Spawned ${presetOf(type).name} materia in front of you.` : "^4[ReZE]^1 Spawn failed.");
      return;
    }
    case "clear": {
      clearRoundMateria();
      reze.hud.chat(0, "^4[ReZE]^1 Admin cleared all Materia instances.");
      p.chat("^4[ReZE]^1 All materia instances cleared.");
      return;
    }
    default:
      printStatus(p.id);
  }
}

function onClientCommand(ev) {
  const p = ev.player;
  if (!p || !p.connected) return;
  const cmd = String(ev.command || "").toLowerCase();

  if (cmd === "say" || cmd === "say_team") {
    const text = stripQuotes(ev.args || "");
    const lower = text.toLowerCase();
    if (lower === "/use" || lower === "!use" || lower === "/cast" || lower === "!cast") {
      ev.cancel();
      if (!p.bot && !p.hltv) castPlayerMateria(p.id);
      return;
    }
    if (lower === "/dropmateria" || lower === "!dropmateria") {
      ev.cancel();
      if (!p.bot && !p.hltv) dropPlayerMateria(p.id);
      return;
    }
    if (lower === "/entwatch" || lower === "!entwatch" || lower === "/ew" || lower === "!ew") {
      ev.cancel();
      if (!p.bot && !p.hltv) {
        const nowOn = setEntWatchEnabledFor(p.id, !isEntWatchEnabledFor(p.id));
        p.chat(`^4[ReZE]^1 EntWatch HUD ${nowOn ? "^3ON" : "OFF"}^1.`);
      }
      return;
    }
    if (lower === "/materia" || lower === "!materia" || lower.startsWith("/materia ") || lower.startsWith("!materia ")) {
      ev.cancel();
      if (p.bot) return;
      const args = lower.includes(" ") ? text.slice(text.indexOf(" ") + 1).trim().split(/\s+/) : [];
      handleChatMateria(p, args);
      return;
    }
    return;
  }

  switch (cmd) {
    case "drop": {
      // G key while the materia pistol is the active weapon: throw it forward
      if (!p.alive || !core.isHuman(p.id)) return;
      if (p.activeWeaponId !== MATERIA_WEAPON_ID) return;
      if (getPlayerMateria(p.id) === null) return;
      ev.cancel();
      if (!p.bot && !p.hltv) dropPlayerMateria(p.id, { thrown: true });
      return;
    }
    case "reze_materia": {
      ev.cancel();
      if (!p.bot && !p.hltv) castPlayerMateria(p.id);
      return;
    }
    case "reze_materia_drop": {
      ev.cancel();
      if (!p.bot && !p.hltv) dropPlayerMateria(p.id);
      return;
    }
    case "reze_entwatch": {
      ev.cancel();
      if (!p.bot && !p.hltv) {
        const nowOn = setEntWatchEnabledFor(p.id, !isEntWatchEnabledFor(p.id));
        p.chat(`^4[ReZE]^1 EntWatch HUD ${nowOn ? "^3ON" : "OFF"}^1.`);
      }
      return;
    }
  }
}

// ============================================================================
// Server Console Commands
// ============================================================================

function cmdServerGive(args) {
  if (!args || args.length < 2) {
    reze.server.print(`[ReZE Materia] Usage: reze_materia_give <player|#id> <${MATERIA_TYPES.join("|")}>`);
    return;
  }
  const target = resolveTargetPlayer(0, args[0]);
  const type = String(args[1]).toLowerCase();
  if (!target) return;
  if (!presetOf(type)) {
    reze.server.print(`[ReZE Materia] Unknown materia type '${type}'. Types: ${MATERIA_TYPES.join(", ")}`);
    return;
  }
  const inst = giveMateriaToPlayer(target.id, type, { force: true });
  reze.server.print(inst ? `[ReZE Materia] Gave ${type} materia to ${target.name}.` : "[ReZE Materia] Give failed.");
}

function cmdServerSpawn(args) {
  const type = String((args && args[0]) || "").toLowerCase();
  if (!presetOf(type)) {
    reze.server.print(`[ReZE Materia] Usage: reze_materia_spawn <${MATERIA_TYPES.join("|")}> [x y z]`);
    return;
  }
  let origin = null;
  if (args && args.length >= 4) {
    const x = Number(args[1]);
    const y = Number(args[2]);
    const z = Number(args[3]);
    if ([x, y, z].every((n) => Number.isFinite(n))) origin = { x, y, z };
  }
  if (!origin) {
    const anyAlive = reze.players.alive()[0];
    origin = anyAlive ? { x: anyAlive.origin.x, y: anyAlive.origin.y, z: anyAlive.origin.z + 16 } : { x: 0, y: 0, z: 64 };
  }
  const inst = spawnMateriaAt(type, origin);
  reze.server.print(
    inst
      ? `[ReZE Materia] Spawned ${type} materia @ (${Math.round(origin.x)}, ${Math.round(origin.y)}, ${Math.round(origin.z)})`
      : "[ReZE Materia] Spawn failed."
  );
}

function cmdServerClear() {
  clearRoundMateria();
  reze.server.print("[ReZE Materia] All materia instances, radar slots and effects cleared.");
}

// ============================================================================
// Initialization
// ============================================================================

export function initMateria() {
  if (initialized) return;
  initialized = true;

  precacheEffectAssets();
  sprPickupBeam = reze.server.precacheModel("sprites/laserbeam.spr");

  // Zone Studio "materia" adapter
  zoneEditor.registerZoneType("materia", {
    label: "Materia Pickup",
    storageNamespace: "materia_zones",
    pointALabel: "Set Point A (Materia Pedestal) at Crosshair",
    pointBLabel: "Set Point B (Effect Radius Edge) & Build",
    createFromTwoPoints: createMateriaZoneFromTwoPoints,
    normalize: normalizeMateriaZone,
    renderWireframe: renderMateriaZoneWireframe,
    getSummaryLines: getMateriaZoneSummaryLines,
    nudgeZone: nudgeMateriaZone,
    getFineTuneItems: getMateriaFineTuneItems,
    getSettingsItems: getMateriaSettingsItems,
    customMenuLabel: "Materia Actions",
    getCustomMenuItems: getMateriaCustomMenuItems,
    onCustomMenuAction: onMateriaCustomMenuAction,
    onTestZone: onMateriaTestZone,
    onZonesChanged: () => reloadMateriaSpawns(),
    exportConfigObject: (zones) => ({ materia: { spawns: zones } }),
  });
  reloadMateriaSpawns();

  reze.on("map_start", () => {
    precacheEffectAssets();
    sprPickupBeam = reze.server.precacheModel("sprites/laserbeam.spr");
    reloadMateriaSpawns();
  });
  reze.on("map_end", () => {
    clearRoundMateria();
  });
  reze.on("before_reload", () => {
    clearRoundMateria();
  });
  cfg.onReload(() => {
    reloadMateriaSpawns();
  });

  core.on("round_start", () => {
    spawnRoundMateria();
  });
  core.on("round_end", () => {
    clearRoundMateria();
  });
  core.on("player_killed_post", onPlayerKilledPost);
  core.on("infect_post", onInfectPost);

  reze.on("player_disconnect", onPlayerDisconnect);
  reze.on("entity_use", onEntityUse);

  // The materia pistol is granted through can_have_player_item only while we
  // are giving it (grantingWeapon) or to a materia carrier missing it.
  reze.on("can_have_player_item", (ev) => {
    if (!ev || ev.itemId !== MATERIA_WEAPON_ID) return;
    ev.canHave = Boolean(
      ev.player &&
        core.isHuman(ev.player.id) &&
        (grantingWeapon.has(ev.player.id) ||
          (getPlayerMateria(ev.player.id) !== null && !ev.player.hasItem(MATERIA_WEAPON_CLASS)))
    );
    ev.cancel();
  });

  // Deploying the materia pistol: keep it unloaded and show cast controls.
  reze.on("weapon_deploy", (ev) => {
    if (!ev || ev.weaponId !== MATERIA_WEAPON_ID || !ev.player) return;
    const p = ev.player;
    if (ev.weaponEnt > 0) reze.entities.setWeaponClip(ev.weaponEnt, 0);
    else if (p.activeWeaponEnt > 0) reze.entities.setWeaponClip(p.activeWeaponEnt, 0);
    p.setBpAmmo(MATERIA_WEAPON_ID, 0);
    p.nextAttack = 0.6;
    const inst = getPlayerMateria(p.id);
    if (inst) {
      const cdLeft = inst.cooldown - (reze.server.gameTime - inst.lastCastAt);
      const status =
        inst.maxUses > 0 && inst.usesLeft <= 0 ? "EMPTY" : cdLeft > 0 ? `${Math.ceil(cdLeft)}s cooldown` : "READY";
      p.centerText(`^3${inst.label} Materia^1 [${inst.code}] — ${status}\nLeft-Click / E: Cast | G: Throw`);
    }
  });

  // Touching a dropped/thrown materia weaponbox picks it up.
  reze.on("entity_touch", (ev) => {
    // O(1) filter first — no linear scan, no native getters while no boxes exist
    if (boxEntToInstance.size === 0 || !ev) return;
    const entId = ev.entity ? ev.entity.id : Number(ev.entityId) || 0;
    if (entId <= 0) return;
    const inst = boxEntToInstance.get(entId);
    if (!inst || inst.state !== "world") return;
    const toucherId = Number(ev.other !== undefined ? ev.other : ev.otherId) || 0;
    if (toucherId < 1) return;
    const toucher = reze.players.byId(toucherId);
    if (!canPlayerPickWorld(toucher)) return;
    if (zoneEditor.isEditing(toucher.id)) return;
    if (getPlayerMateria(toucher.id) !== null) return;
    if (!canPickup(toucher.id, inst, reze.server.gameTime)) return;
    attachInstanceToPlayer(inst, toucher);
  });

  reze.on("tick_10hz", onTick10Hz);
  reze.on("tick_1hz", onTick1Hz);
  reze.on("client_command", onClientCommand);

  // Server / RCON console commands
  reze.registerCommand("reze_materia_give", (args) => cmdServerGive(args));
  reze.registerCommand("reze_materia_spawn", (args) => cmdServerSpawn(args));
  reze.registerCommand("reze_materia_clear", () => cmdServerClear());
  reze.registerCommand("reze_materia_status", () => printStatus(0));

  reze.server.log("[ReZE Materia] Addon initialized (7 materia types, zone adapter 'materia').");
}

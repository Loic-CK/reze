/**
 * ReZE Native — Boss Map-Objective Integration (`addons/boss_objectives.js`)
 *
 * Part 1 of Boss Step 3: ties boss arenas to map objectives with a super
 * simple server-owner UX:
 *
 *  - Energy barrier gate: a two-point wall (built in the Zone Studio "boss"
 *    editor via "Objectives & Path") that repels players with knockback +
 *    safe teleport-out (hull-vacancy checked) while the boss is alive.
 *  - Escape lock: `director.triggerEscapeWin()` emits `escape_pre`, which
 *    this module cancels while any live boss lock has `lockEscape` on; the
 *    escape unlocks automatically when the last locking boss is defeated.
 *  - Auto-win: optional `autoWinOnKill` triggers the escape 1.2s after the
 *    killing blow.
 *  - Waypoint patrol paths: `arena` / `patrol_loop` / `patrol_pingpong` /
 *    `push_corridor` steering, editable as cyan waypoints in the editor.
 *  - Held map triggers: boss zones with `holdMapTrigger` + `bsp_trigger`
 *    cancel director's `map_trigger_pre` while the boss lives; the trigger
 *    is replayed when the boss dies so the escape timer resumes.
 *  - Temporary solid walls/floors (`reze.entities.createSolidBox`) spawned
 *    at boss start and removed on defeat/release.
 *  - Human/zombie team teleports into the arena at boss start.
 *
 * ZERO CIRCULAR IMPORTS: imports only `reze`, `core/engine.js`,
 * `modules/hud.js`, `modules/director.js` and `modules/zone_editor.js`.
 * It NEVER imports `addons/bosses.js` — the dependency points the other way:
 * `bosses.js` calls `activateBossObjectives(boss)` on spawn and
 * `onBossDefeatedObjectives(boss, killerId)` on death, and spreads
 * `bossZoneAdapterHooks` into its "boss" zone adapter.
 *
 * Exported API:
 *   PATROL_MODES, MAX_WAYPOINTS, DEFAULT_GATE_HEIGHT
 *   MAX_STRUCTURES, DEFAULT_WALL_HEIGHT, DEFAULT_WALL_THICKNESS, DEFAULT_FLOOR_THICKNESS
 *   normalizePatrolMode(raw) / normalizeWaypoints(raw) / normalizeGate(raw)
 *   normalizeStructures(raw) / normalizeTeleportPoint(raw)
 *   initBossObjectives()
 *   isEscapeLockedByBoss() / getActiveBossLockCount() / getActiveBossStructureCount()
 *   syncHoldZones(zones) / holdMapTriggerForZone(zone, ent, activatorId)
 *   isHeldTriggerZone(zoneId) / getHeldTriggerCount()
 *   activateBossObjectives(boss) / onBossDefeatedObjectives(boss, killerId)
 *   releaseBossObjectives(bossEntId) / releaseAllBossObjectives()
 *   tickBossObjectives(now)
 *   computePatrolSteering(boss, entOrigin, target, now)
 *   renderObjectivesWireframe(playerId, zone, sprBeam, selected, drawLine)
 *   renderObjectivesDraftOverlay(playerId, session, sprBeam, aimPos, drawLine)
 *   getBossObjectivesMenuItems(zone, session)
 *   handleBossObjectivesMenuAction(playerId, actionId, zone, session, aimPos)
 *   bossZoneAdapterHooks  (spread into the "boss" zone adapter)
 */

import * as reze from "reze";
import * as core from "../core/engine.js";
import * as hud from "../modules/hud.js";
import * as director from "../modules/director.js";
import * as zoneEditor from "../modules/zone_editor.js";

// ============================================================================
// Constants & Stock Assets (100% vanilla HL / CS 1.6 assets, zero downloads)
// ============================================================================

export const PATROL_MODES = ["arena", "patrol_loop", "patrol_pingpong", "push_corridor"];
export const MAX_WAYPOINTS = 12;
export const DEFAULT_GATE_HEIGHT = 144;

// Temporary solid boss-fight structures (walls / floors via createSolidBox)
export const MAX_STRUCTURES = 16;
export const DEFAULT_WALL_HEIGHT = 144;
export const DEFAULT_WALL_THICKNESS = 28;
export const DEFAULT_FLOOR_THICKNESS = 20;

const MIN_GATE_HEIGHT = 64;
const MAX_GATE_HEIGHT = 384;

const MIN_STRUCT_HEIGHT = 64;
const MAX_STRUCT_HEIGHT = 384;
const MIN_STRUCT_THICKNESS = 16;
const MAX_STRUCT_THICKNESS = 64;
const MIN_STRUCT_SPAN = 16;

const SPR_LASERBEAM = "sprites/laserbeam.spr";
const SPR_LGTNING = "sprites/lgtning.spr";
const SPR_SHOCKWAVE = "sprites/shockwave.spr";
const SPR_GLOW = "sprites/glow01.spr";

const SND_ZAP = "ambience/zapmachine.wav";
const SND_UNLOCK = "buttons/bell1.wav";
const SND_FALLBACK = "buttons/blip1.wav";

// ============================================================================
// Module State
// ============================================================================

let initialized = false;

let sprLaserbeam = 0;
let sprLgtning = 0;
let sprShockwave = 0;
let sprGlow = 0;
let sndZap = SND_FALLBACK;
let sndUnlock = SND_FALLBACK;

// bossEntId -> { entId, boss, gate, structures, lockEscape, autoWinOnKill,
//                playerSide: Map<playerId, 1|-1>, lastWarnAt: Map<playerId, number> }
const activeLocks = new Map();
const pendingAutoWinTimers = new Set(); // reze.setTimeout IDs
let gateRenderCounter = 0; // ++ per tick; gate beams drawn every 3rd tick (~3.3 Hz)
let lastEscapeWarnAt = -999; // throttles the escape_pre warning to every 2.0s

// Held map triggers: while a boss fight holds a zone's BSP trigger, director
// cancels its `map_trigger_pre` so the escape/defend timer does not start
// prematurely; the trigger is replayed once the boss is defeated.
// zoneId -> { zoneId, entId, target, targetname, activatorId, heldAt }
const heldTriggers = new Map();
const heldEntityIds = new Set(); // entity ids currently held
const completedHoldZones = new Set(); // zoneIds whose held trigger already replayed this round
let holdZonesRegistry = []; // boss zones with holdMapTrigger + trigger "bsp_trigger"

// ============================================================================
// Small Helpers
// ============================================================================

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

/** Number(v) when finite, otherwise `dflt`. */
function num(v, dflt) {
  const n = Number(v);
  return Number.isFinite(n) ? n : dflt;
}

/** Accepts {x,y,z} or [x,y,z]; returns a fresh finite Vec3 or null. */
function toVec3(v) {
  if (!v) return null;
  if (Array.isArray(v) && v.length >= 3) {
    const x = Number(v[0]);
    const y = Number(v[1]);
    const z = Number(v[2]);
    if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)) return { x, y, z };
    return null;
  }
  if (typeof v === "object") {
    const x = Number(v.x);
    const y = Number(v.y);
    const z = Number(v.z);
    if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)) return { x, y, z };
    return null;
  }
  return null;
}

function dist2d(a, b) {
  if (!a || !b) return Infinity;
  return Math.hypot(a.x - b.x, a.y - b.y);
}

/** Filtered DHUD broadcast (skips disconnected/bot/HLTV and HUD-disabled). */
function broadcastDhud(text, color, y = 0.24, holdTime = 3.0) {
  for (const p of reze.players.all()) {
    if (!p.connected || p.bot || p.hltv) continue;
    if (!hud.isHudEnabled(p.id)) continue;
    p.dhud(
      { r: color.r, g: color.g, b: color.b, x: -1.0, y, holdTime, fadeIn: 0.1, fadeOut: 0.4 },
      text
    );
  }
}

/** Downward floor probe at `pos` (+48 .. -512); falls back to pos.z - 36. */
function probeFloor(pos) {
  const tr = reze.entities.traceLine(
    { x: pos.x, y: pos.y, z: pos.z + 48 },
    { x: pos.x, y: pos.y, z: pos.z - 512 },
    0,
    true
  );
  if (tr && !tr.allSolid && tr.fraction < 1.0) return tr.endPos.z;
  return pos.z - 36;
}

// ============================================================================
// Schema Normalization
// ============================================================================

/** Returns a valid patrol mode string, defaulting to "arena". */
export function normalizePatrolMode(raw) {
  return PATROL_MODES.includes(raw) ? raw : "arena";
}

/**
 * Sanitizes a raw waypoints array into fresh `{x,y,z}` objects (finite
 * numbers only), capped at MAX_WAYPOINTS.
 */
export function normalizeWaypoints(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const w of raw) {
    if (out.length >= MAX_WAYPOINTS) break;
    const v = toVec3(w);
    if (v) out.push({ x: v.x, y: v.y, z: v.z });
  }
  return out;
}

/**
 * Normalizes a raw energy-gate record. Accepts pointA/pointB as {x,y,z} or
 * [x,y,z]. Returns null when the 2D segment is shorter than 16u. `floorZ`
 * defaults to min(pointA.z, pointB.z); `height` is clamped to
 * [MIN_GATE_HEIGHT, MAX_GATE_HEIGHT] and defaults to DEFAULT_GATE_HEIGHT.
 */
export function normalizeGate(raw) {
  const r = raw && typeof raw === "object" ? raw : {};
  const pointA = toVec3(r.pointA);
  const pointB = toVec3(r.pointB);
  if (!pointA || !pointB) return null;
  const segLen = Math.hypot(pointB.x - pointA.x, pointB.y - pointA.y);
  if (segLen < 16) return null;
  const floorZ = Number.isFinite(Number(r.floorZ)) ? Number(r.floorZ) : Math.min(pointA.z, pointB.z);
  const rawHeight = Number.isFinite(Number(r.height)) ? Number(r.height) : DEFAULT_GATE_HEIGHT;
  const height = clamp(rawHeight, MIN_GATE_HEIGHT, MAX_GATE_HEIGHT);
  return {
    pointA: { x: pointA.x, y: pointA.y, z: pointA.z },
    pointB: { x: pointB.x, y: pointB.y, z: pointB.z },
    floorZ,
    height,
  };
}

/**
 * Normalizes a raw `structures` array into spawnable wall/floor records,
 * capped at MAX_STRUCTURES.
 *
 *  - wall:  requires valid pointA & pointB with 2D length >= 16u; `floorZ`
 *    defaults to min(pointA.z, pointB.z); `height` clamps to [64, 384]
 *    (default DEFAULT_WALL_HEIGHT); `thickness` clamps to [16, 64]
 *    (default DEFAULT_WALL_THICKNESS).
 *  - floor: requires valid mins & maxs, re-ordered so mins <= maxs on every
 *    axis; a Z thickness below 8u is expanded to DEFAULT_FLOOR_THICKNESS;
 *    rejected when the X or Y span is < 16u.
 */
export function normalizeStructures(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const s of raw) {
    if (out.length >= MAX_STRUCTURES) break;
    if (!s || typeof s !== "object") continue;
    if (s.kind === "wall") {
      const pointA = toVec3(s.pointA);
      const pointB = toVec3(s.pointB);
      if (!pointA || !pointB) continue;
      const segLen = Math.hypot(pointB.x - pointA.x, pointB.y - pointA.y);
      if (segLen < MIN_STRUCT_SPAN) continue;
      const floorZ = Number.isFinite(Number(s.floorZ)) ? Number(s.floorZ) : Math.min(pointA.z, pointB.z);
      const height = clamp(num(s.height, DEFAULT_WALL_HEIGHT), MIN_STRUCT_HEIGHT, MAX_STRUCT_HEIGHT);
      const thickness = clamp(num(s.thickness, DEFAULT_WALL_THICKNESS), MIN_STRUCT_THICKNESS, MAX_STRUCT_THICKNESS);
      out.push({
        kind: "wall",
        pointA: { x: pointA.x, y: pointA.y, z: pointA.z },
        pointB: { x: pointB.x, y: pointB.y, z: pointB.z },
        floorZ,
        height,
        thickness,
      });
    } else if (s.kind === "floor") {
      const rawMins = toVec3(s.mins);
      const rawMaxs = toVec3(s.maxs);
      if (!rawMins || !rawMaxs) continue;
      const mins = {
        x: Math.min(rawMins.x, rawMaxs.x),
        y: Math.min(rawMins.y, rawMaxs.y),
        z: Math.min(rawMins.z, rawMaxs.z),
      };
      const maxs = {
        x: Math.max(rawMins.x, rawMaxs.x),
        y: Math.max(rawMins.y, rawMaxs.y),
        z: Math.max(rawMins.z, rawMaxs.z),
      };
      if (maxs.z - mins.z < 8) mins.z = maxs.z - DEFAULT_FLOOR_THICKNESS;
      if (maxs.x - mins.x < MIN_STRUCT_SPAN || maxs.y - mins.y < MIN_STRUCT_SPAN) continue;
      out.push({ kind: "floor", mins, maxs });
    }
  }
  return out;
}

/** Normalizes a raw team-teleport point into a fresh `{x,y,z}` or null. */
export function normalizeTeleportPoint(raw) {
  const v = toVec3(raw);
  return v ? { x: v.x, y: v.y, z: v.z } : null;
}

// ============================================================================
// Asset Precache
// ============================================================================

/** Precaches stock sprites unconditionally; sounds via fileExists + fallback. */
function precacheObjectiveAssets() {
  sprLaserbeam = reze.server.precacheModel(SPR_LASERBEAM);
  sprLgtning = reze.server.precacheModel(SPR_LGTNING);
  sprShockwave = reze.server.precacheModel(SPR_SHOCKWAVE);
  sprGlow = reze.server.precacheModel(SPR_GLOW);

  sndZap = reze.server.fileExists(SND_ZAP) ? SND_ZAP : SND_FALLBACK;
  reze.server.precacheSound(sndZap);
  sndUnlock = reze.server.fileExists(SND_UNLOCK) ? SND_UNLOCK : SND_FALLBACK;
  reze.server.precacheSound(sndUnlock);
  reze.server.precacheSound(SND_FALLBACK);
}

// ============================================================================
// Escape Lock
// ============================================================================

/** True while any live boss lock with lockEscape (non-test) blocks escapes. */
export function isEscapeLockedByBoss() {
  for (const lock of activeLocks.values()) {
    if (lock.lockEscape && !lock.boss.testMode) return true;
  }
  return false;
}

export function getActiveBossLockCount() {
  return activeLocks.size;
}

// ============================================================================
// Held Map Triggers (boss fight holds a zone's BSP map timer trigger)
// ============================================================================

/**
 * Replaces the registry of boss zones whose map trigger must be HELD during
 * the boss fight. Only zones with `holdMapTrigger` and `trigger ===
 * "bsp_trigger"` participate.
 */
export function syncHoldZones(zones) {
  holdZonesRegistry = [...(zones || [])].filter((z) => z && z.holdMapTrigger && z.trigger === "bsp_trigger");
}

/**
 * Holds the map trigger entity `ent` for `zone`: while held, director's
 * `map_trigger_pre` hook cancels the trigger so the escape/defend timer does
 * not start until the boss is defeated (see onBossDefeatedObjectives).
 */
export function holdMapTriggerForZone(zone, ent, activatorId = 0) {
  if (!zone || !zone.id) return false;
  heldTriggers.set(zone.id, {
    zoneId: zone.id,
    entId: ent ? ent.id : 0,
    target: String((ent && ent.target) || ""),
    targetname: String((ent && ent.targetname) || ""),
    activatorId: activatorId || 0,
    heldAt: reze.server.gameTime,
  });
  if (ent && ent.id > 0) {
    heldEntityIds.add(ent.id);
  }
  reze.hud.chat(0, "^4[ReZE]^1 ^3MAP TIMER HELD!^1 Defeat the boss to resume the escape!");
  broadcastDhud("TIMER HELD — DEFEAT THE BOSS FIRST!", { r: 255, g: 180, b: 40 }, 0.28, 3.0);
  return true;
}

/** True while `zoneId`'s map trigger is currently held by a boss fight. */
export function isHeldTriggerZone(zoneId) {
  return heldTriggers.has(zoneId);
}

/** Number of map triggers currently held by boss fights. */
export function getHeldTriggerCount() {
  return heldTriggers.size;
}

/**
 * Picks a usable activator for replaying a held trigger: the original
 * activator when still connected, otherwise any alive human player, else 0
 * (world) so `useEntity`/`fireTargets` still dispatch cleanly.
 */
function resolveReplayActivator(held) {
  const actId = held && held.activatorId ? held.activatorId : 0;
  if (actId >= 1) {
    const p = reze.players.byId(actId);
    if (p && p.connected) return actId;
  }
  const alive = reze.players.alive();
  for (const p of alive) {
    if (p && p.connected && core.isHuman(p.id)) return p.id;
  }
  return 0;
}

/**
 * Replays a held map trigger exactly once: `useEntity` on the held entity,
 * falling back to `fireTargets` on its targetname/target. Used on boss
 * defeat and on mid-round despawn cleanup (releaseAllBossObjectives).
 */
function replayHeldTrigger(held) {
  if (!held) return;
  const actId = resolveReplayActivator(held);
  let replayed = false;
  if (held.entId > 0 && typeof reze.entities.useEntity === "function") {
    try {
      replayed = reze.entities.useEntity(held.entId, actId) !== false;
    } catch (err) {
      reze.server.error(`[ReZE BossObjectives] useEntity replay error: ${err}`);
    }
  }
  if (!replayed) {
    const fireName = held.targetname || held.target;
    if (fireName && typeof reze.entities.fireTargets === "function") {
      try {
        reze.entities.fireTargets(fireName, actId);
      } catch (err) {
        reze.server.error(`[ReZE BossObjectives] fireTargets replay error: ${err}`);
      }
    }
  }
}

// ============================================================================
// Objective Lifecycle
// ============================================================================

/**
 * Registers objective state for a freshly spawned boss: normalizes the
 * energy gate, emits `boss_spawned` and announces an active barrier.
 * Returns the lock record (or null for an invalid boss).
 */
export function activateBossObjectives(boss) {
  if (!boss || !(boss.entId > 0)) return null;

  const gate = normalizeGate(boss.gate);
  // Solid walls/floors spawn BEFORE teleporting so players land inside the arena
  const structures = spawnBossStructures(boss);
  const lock = {
    entId: boss.entId,
    boss,
    gate,
    structures,
    lockEscape: boss.lockEscape !== false,
    autoWinOnKill: boss.autoWinOnKill === true,
    playerSide: new Map(), // playerId -> 1 | -1 (safe side of the gate)
    lastWarnAt: new Map(), // playerId -> gameTime of last barrier DHUD
  };
  activeLocks.set(boss.entId, lock);

  core.emit("boss_spawned", {
    entId: boss.entId,
    zoneId: boss.zoneId,
    presetKey: boss.presetKey,
    name: boss.preset ? boss.preset.name : "",
    maxHp: boss.maxHp,
  });

  if (gate) {
    reze.hud.chat(
      0,
      "^4[ReZE]^1 ^3ENERGY BARRIER^1 active — the way out is sealed until the boss falls!"
    );
    broadcastDhud("ENERGY BARRIER ACTIVE — DEFEAT THE BOSS TO PASS!", { r: 255, g: 90, b: 40 }, 0.28, 3.0);
  }

  // Teleport both teams to their boss-arena points (skipped in test mode)
  if (!boss.testMode) {
    const humans = [];
    const zombies = [];
    for (const p of reze.players.alive()) {
      if (!p.connected) continue;
      if (core.isHuman(p.id)) humans.push(p);
      else if (core.getTeam(p.id) === core.Team.ZOMBIE) zombies.push(p);
    }
    const tpHuman = normalizeTeleportPoint(boss.humanTeleport);
    if (tpHuman) {
      teleportPlayersToPoint(humans, tpHuman, { r: 60, g: 140, b: 255, alpha: 130 });
    }
    const tpZombie = normalizeTeleportPoint(boss.zombieTeleport);
    if (tpZombie) {
      teleportPlayersToPoint(zombies, tpZombie, { r: 110, g: 255, b: 80, alpha: 130 });
    }
  }
  return lock;
}

/**
 * Teleports a list of players to `tpPoint` on a spiral of hull-vacant spots
 * (center, then rings of 6 @ r=48, 10 @ r=96, 12 @ r=144). Each player tries
 * offsets starting at `(idx % offsets.length)`; falls back to the exact
 * center. Players being zone-edited are skipped. Returns the teleport count.
 */
function teleportPlayersToPoint(players, tpPoint, fadeColor) {
  const tp = normalizeTeleportPoint(tpPoint);
  if (!tp || !Array.isArray(players) || players.length === 0) return 0;
  const fz = probeFloor(tp);
  const base = { x: tp.x, y: tp.y, z: fz + 40 };

  // Spiral offsets: [0,0], 6 points at r=48, 10 at r=96, 12 at r=144
  const offsets = [{ x: 0, y: 0 }];
  const rings = [
    [6, 48],
    [10, 96],
    [12, 144],
  ];
  for (const [count, r] of rings) {
    for (let i = 0; i < count; i++) {
      const ang = (i / count) * Math.PI * 2;
      offsets.push({ x: Math.cos(ang) * r, y: Math.sin(ang) * r });
    }
  }

  const fade = fadeColor || { r: 255, g: 255, b: 255, alpha: 110 };
  let teleported = 0;
  for (let idx = 0; idx < players.length; idx++) {
    const p = players[idx];
    if (!p || !p.connected || !p.alive) continue;
    if (typeof zoneEditor.isEditing === "function" && zoneEditor.isEditing(p.id)) continue;

    let chosen = null;
    const start = idx % offsets.length;
    for (let k = 0; k < offsets.length; k++) {
      const off = offsets[(start + k) % offsets.length];
      const cand = { x: base.x + off.x, y: base.y + off.y, z: base.z };
      if (reze.entities.isHullVacant(cand, false, p.id) === true) {
        chosen = cand;
        break;
      }
    }
    if (!chosen) chosen = base;

    p.origin = chosen;
    p.velocity = { x: 0, y: 0, z: 0 };
    if (!p.bot && !p.hltv) {
      p.screenFade({ duration: 0.25, hold: 0.1, flags: 0, r: fade.r, g: fade.g, b: fade.b, alpha: fade.alpha });
    }
    teleported++;
  }
  return teleported;
}

/**
 * Called when a boss dies: shatters its barrier, unlocks the escape (when no
 * other lock remains), emits `boss_defeated` and optionally schedules the
 * auto-win escape 1.2s later.
 */
export function onBossDefeatedObjectives(boss, killerId = 0) {
  if (!boss || !(boss.entId > 0)) return;
  const lock = activeLocks.get(boss.entId);
  activeLocks.delete(boss.entId);

  // Post-boss human exit teleport: move survivors to the exit point BEFORE
  // the temporary solid floors/walls are removed, so nobody standing on
  // them falls into water or pits when the structures vanish.
  if (!boss.testMode) {
    const tpExit = normalizeTeleportPoint(boss.humanExitTeleport);
    if (tpExit) {
      const humans = reze.players.alive().filter((p) => p && p.connected && core.isHuman(p.id));
      const moved = teleportPlayersToPoint(humans, tpExit, { r: 80, g: 255, b: 210, alpha: 120 });
      if (moved > 0) {
        reze.hud.chat(0, "^4[ReZE]^1 Survivors teleported to the ^3Boss Exit Point^1!");
      }
    }
  }

  if (lock) {
    destroyBossStructures(lock, true);
  }

  const gate = lock ? lock.gate : normalizeGate(boss.gate);
  if (gate) {
    const a = gate.pointA;
    const b = gate.pointB;
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    const mid = {
      x: (a.x + b.x) / 2,
      y: (a.y + b.y) / 2,
      z: gate.floorZ + gate.height / 2,
    };
    // Shatter shockwave cylinders at both pillars + midpoint
    if (sprShockwave > 0) {
      const opts = { lifeTenths: 14, width: 18, noise: 6, color: { r: 255, g: 120, b: 40 }, brightness: 250, speed: 10 };
      reze.fx.beamCylinder({ x: a.x, y: a.y, z: gate.floorZ + gate.height / 2 }, 72, sprShockwave, opts);
      reze.fx.beamCylinder({ x: b.x, y: b.y, z: gate.floorZ + gate.height / 2 }, 72, sprShockwave, opts);
      reze.fx.beamCylinder({ x: mid.x, y: mid.y, z: mid.z }, Math.max(96, len / 2), sprShockwave, opts);
    }
    // Sparks: short lightning cracks from the midpoint toward both pillars
    if (sprLgtning > 0) {
      const sparkColor = { r: 160, g: 220, b: 255 };
      reze.fx.beamPoints(mid, { x: a.x, y: a.y, z: gate.floorZ + 24 }, sprLgtning, 6, 6, sparkColor, 250, 16, 20);
      reze.fx.beamPoints(mid, { x: b.x, y: b.y, z: gate.floorZ + gate.height - 24 }, sprLgtning, 6, 6, sparkColor, 250, 16, 20);
      reze.fx.beamPoints(mid, { x: mid.x, y: mid.y, z: gate.floorZ + 8 }, sprLgtning, 6, 8, sparkColor, 250, 16, 20);
    }
    reze.fx.dlight(mid, 56, { r: 255, g: 140, b: 50 }, 24, 32);
    reze.sound.emitAt(mid, sndUnlock, 1.0, 1.0, 0, 120);
    broadcastDhud("BARRIER SHATTERED — PATH UNLOCKED!", { r: 90, g: 255, b: 130 }, 0.28, 3.0);
  }

  const lockEscape = lock ? lock.lockEscape : boss.lockEscape !== false;
  if (lockEscape && !isEscapeLockedByBoss()) {
    reze.hud.chat(0, "^4[ReZE]^1 ^3ESCAPE UNLOCKED!^1 The boss is defeated — reach the escape!");
  }

  // Resume a held map timer trigger for this boss zone (e.g. the escape timer)
  const held = boss.zoneId != null ? heldTriggers.get(boss.zoneId) : null;
  if (held) {
    heldTriggers.delete(held.zoneId);
    if (held.entId > 0) heldEntityIds.delete(held.entId);
    completedHoldZones.add(held.zoneId);
    replayHeldTrigger(held);
    reze.hud.chat(0, "^4[ReZE]^1 ^3BOSS DEFEATED — ESCAPE TIMER RESUMED!^1");
    broadcastDhud("BOSS DEFEATED — ESCAPE TIMER RESUMED!", { r: 90, g: 255, b: 130 }, 0.32, 3.0);
  }

  core.emit("boss_defeated", {
    entId: boss.entId,
    zoneId: boss.zoneId,
    presetKey: boss.presetKey,
    name: boss.preset ? boss.preset.name : "",
    killerId: killerId || 0,
  });

  if (boss.autoWinOnKill === true && !boss.testMode && core.getState() === core.State.ACTIVE) {
    const tid = reze.setTimeout(() => {
      pendingAutoWinTimers.delete(tid);
      director.triggerEscapeWin(killerId || 0);
    }, 1200);
    pendingAutoWinTimers.add(tid);
  }
}

/** Silently drops the objective lock for one boss entity. */
export function releaseBossObjectives(bossEntId) {
  const lock = activeLocks.get(bossEntId);
  if (lock) {
    destroyBossStructures(lock, false);
  }
  activeLocks.delete(bossEntId);
}

/** Silently drops all locks and cancels pending auto-win timers. */
export function releaseAllBossObjectives() {
  for (const lock of activeLocks.values()) {
    destroyBossStructures(lock, false);
  }
  activeLocks.clear();
  for (const tid of pendingAutoWinTimers) {
    reze.clearTimer(tid);
  }
  pendingAutoWinTimers.clear();
  // Mid-round despawn (round restart / hot-reload while ACTIVE): replay every
  // held map trigger AFTER clearing so entity_use cannot cancel the replay
  // while heldEntityIds still contains the held entity.
  const shouldReplay = core.getState() === core.State.ACTIVE;
  const toReplay = shouldReplay ? Array.from(heldTriggers.values()) : [];
  heldTriggers.clear();
  heldEntityIds.clear();
  completedHoldZones.clear();
  for (const held of toReplay) {
    replayHeldTrigger(held);
  }
}

// ============================================================================
// Temporary Solid Boss-Fight Walls & Floors (reze.entities.createSolidBox)
// ============================================================================

/**
 * Spawns the solid structure entities for a boss from
 * `normalizeStructures(boss.structures)`. Returns the lock record list:
 * `{ kind: "floor", entIds, box }` / `{ kind: "wall", entIds, wall }`.
 * Walls along an axis spawn a single box; diagonal walls spawn up to 10
 * overlapping segment boxes expanded by ±thickness/2.
 */
function spawnBossStructures(boss) {
  if (!reze.entities || typeof reze.entities.createSolidBox !== "function") return [];
  const structs = normalizeStructures(boss ? boss.structures : null);
  const spawned = [];
  for (const s of structs) {
    if (s.kind === "floor") {
      const ent = reze.entities.createSolidBox(s.mins, s.maxs, SPR_GLOW, "reze_boss_floor");
      const entIds = [];
      if (ent && ent.valid && ent.id > 0) entIds.push(ent.id);
      spawned.push({ kind: "floor", entIds, box: s });
    } else if (s.kind === "wall") {
      const a = s.pointA;
      const b = s.pointB;
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const len = Math.hypot(dx, dy);
      const halfT = s.thickness * 0.5;
      const entIds = [];
      const spawnSeg = (p0, p1) => {
        const ent = reze.entities.createSolidBox(
          { x: Math.min(p0.x, p1.x) - halfT, y: Math.min(p0.y, p1.y) - halfT, z: s.floorZ },
          { x: Math.max(p0.x, p1.x) + halfT, y: Math.max(p0.y, p1.y) + halfT, z: s.floorZ + s.height },
          SPR_GLOW,
          "reze_boss_wall"
        );
        if (ent && ent.valid && ent.id > 0) entIds.push(ent.id);
      };
      if (Math.abs(dx) <= 24 || Math.abs(dy) <= 24) {
        // Axis-aligned: one box spanning A..B expanded by half thickness
        spawnSeg(a, b);
      } else {
        // Diagonal: overlapping segment boxes along A->B
        const segs = clamp(Math.ceil(len / 32), 2, 10);
        for (let i = 0; i < segs; i++) {
          const t0 = i / segs;
          const t1 = (i + 1) / segs;
          spawnSeg({ x: a.x + dx * t0, y: a.y + dy * t0 }, { x: a.x + dx * t1, y: a.y + dy * t1 });
        }
      }
      spawned.push({ kind: "wall", entIds, wall: s });
    }
  }
  return spawned;
}

/**
 * Removes every still-valid structure entity of `lock` (optionally with a
 * shatter FX burst at each structure midpoint) and clears `lock.structures`.
 */
function destroyBossStructures(lock, withFx = false) {
  if (!lock || !Array.isArray(lock.structures)) return;
  for (const rec of lock.structures) {
    if (!rec || !Array.isArray(rec.entIds)) continue;
    if (withFx) {
      let mid = null;
      if (rec.kind === "floor" && rec.box) {
        const b = rec.box;
        mid = { x: (b.mins.x + b.maxs.x) / 2, y: (b.mins.y + b.maxs.y) / 2, z: b.maxs.z };
      } else if (rec.kind === "wall" && rec.wall) {
        const w = rec.wall;
        mid = {
          x: (w.pointA.x + w.pointB.x) / 2,
          y: (w.pointA.y + w.pointB.y) / 2,
          z: w.floorZ + w.height / 2,
        };
      }
      if (mid) {
        if (sprShockwave > 0) {
          reze.fx.beamCylinder(mid, 56, sprShockwave, {
            lifeTenths: 12,
            width: 14,
            noise: 6,
            color: { r: 255, g: 170, b: 60 },
            brightness: 240,
            speed: 10,
          });
        }
        emitSparks(mid);
      }
    }
    for (const eid of rec.entIds) {
      const ent = reze.entities.byId(eid);
      if (ent && ent.valid) {
        ent.remove();
      }
    }
  }
  lock.structures = [];
}

/** Counts all still-valid solid structure entity IDs across all active locks. */
export function getActiveBossStructureCount() {
  let count = 0;
  for (const lock of activeLocks.values()) {
    if (!Array.isArray(lock.structures)) continue;
    for (const rec of lock.structures) {
      if (!rec || !Array.isArray(rec.entIds)) continue;
      for (const eid of rec.entIds) {
        const ent = reze.entities.byId(eid);
        if (ent && ent.valid) count++;
      }
    }
  }
  return count;
}

/**
 * Broadcast beam outlines for live solid structures (called every 3rd tick):
 * floors get a cyan border + cross on maxs.z + 2, walls get amber-red
 * pillars + horizontal rails.
 */
function drawStructureVisuals(structures) {
  if (!Array.isArray(structures) || structures.length === 0 || !(sprLaserbeam > 0)) return;
  for (const rec of structures) {
    if (!rec) continue;
    if (rec.kind === "floor" && rec.box) {
      const b = rec.box;
      const z = b.maxs.z + 2;
      const cyan = { r: 90, g: 240, b: 255 };
      const corners = [
        { x: b.mins.x, y: b.mins.y, z },
        { x: b.maxs.x, y: b.mins.y, z },
        { x: b.maxs.x, y: b.maxs.y, z },
        { x: b.mins.x, y: b.maxs.y, z },
      ];
      for (let i = 0; i < 4; i++) {
        reze.fx.beamPoints(corners[i], corners[(i + 1) % 4], sprLaserbeam, 4, 8, cyan, 220, 0, 1);
      }
      // Cross on top
      reze.fx.beamPoints({ x: b.mins.x, y: b.mins.y, z }, { x: b.maxs.x, y: b.maxs.y, z }, sprLaserbeam, 4, 6, cyan, 200, 0, 1);
      reze.fx.beamPoints({ x: b.mins.x, y: b.maxs.y, z }, { x: b.maxs.x, y: b.mins.y, z }, sprLaserbeam, 4, 6, cyan, 200, 0, 1);
    } else if (rec.kind === "wall" && rec.wall) {
      const w = rec.wall;
      const a = w.pointA;
      const b = w.pointB;
      const amber = { r: 255, g: 110, b: 40 };
      const railColor = { r: 255, g: 55, b: 30 };
      reze.fx.beamPoints({ x: a.x, y: a.y, z: w.floorZ }, { x: a.x, y: a.y, z: w.floorZ + w.height }, sprLaserbeam, 4, 12, amber, 240, 0, 1);
      reze.fx.beamPoints({ x: b.x, y: b.y, z: w.floorZ }, { x: b.x, y: b.y, z: w.floorZ + w.height }, sprLaserbeam, 4, 12, amber, 240, 0, 1);
      for (let z = w.floorZ + 18; z <= w.floorZ + w.height - 8; z += 28) {
        reze.fx.beamPoints({ x: a.x, y: a.y, z }, { x: b.x, y: b.y, z }, sprLaserbeam, 4, 8, railColor, 250, 0, 1);
      }
    }
  }
}

// ============================================================================
// Barrier Gate: visuals + safe player repulsion (10 Hz tick)
// ============================================================================

/** Draws the gate once (called every 3rd tick): pillars, rails, crackle, dlight. */
function drawGateVisuals(gate) {
  const a = gate.pointA;
  const b = gate.pointB;
  const amber = { r: 255, g: 140, b: 30 };
  const railColor = { r: 255, g: 55, b: 30 };

  if (sprLaserbeam > 0) {
    // Pillars at pointA & pointB
    reze.fx.beamPoints({ x: a.x, y: a.y, z: gate.floorZ }, { x: a.x, y: a.y, z: gate.floorZ + gate.height }, sprLaserbeam, 4, 12, amber, 240, 0, 1);
    reze.fx.beamPoints({ x: b.x, y: b.y, z: gate.floorZ }, { x: b.x, y: b.y, z: gate.floorZ + gate.height }, sprLaserbeam, 4, 12, amber, 240, 0, 1);
    // Stacked horizontal laser rails every ~28u
    for (let z = gate.floorZ + 18; z <= gate.floorZ + gate.height - 8; z += 28) {
      reze.fx.beamPoints({ x: a.x, y: a.y, z }, { x: b.x, y: b.y, z }, sprLaserbeam, 4, 8, railColor, 250, 0, 1);
    }
  }
  // Diagonal electric crackle
  if (sprLgtning > 0) {
    reze.fx.beamPoints(
      { x: a.x, y: a.y, z: gate.floorZ + 16 },
      { x: b.x, y: b.y, z: gate.floorZ + gate.height - 16 },
      sprLgtning,
      4,
      6,
      { r: 160, g: 220, b: 255 },
      240,
      18,
      20
    );
  }
  // Midpoint dlight
  reze.fx.dlight(
    { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, z: gate.floorZ + gate.height / 2 },
    40,
    { r: 255, g: 90, b: 40 },
    8,
    16
  );
}

/** Small spark burst at a position (short lightning cracks, all directions). */
function emitSparks(pos) {
  if (!(sprLgtning > 0)) return;
  const c = { r: 150, g: 215, b: 255 };
  const r = 10 + Math.random() * 10;
  for (let i = 0; i < 4; i++) {
    const ang = (i / 4) * Math.PI * 2 + Math.random() * 0.6;
    reze.fx.beamPoints(
      pos,
      { x: pos.x + Math.cos(ang) * r, y: pos.y + Math.sin(ang) * r, z: pos.z + 6 + Math.random() * 10 },
      sprLgtning,
      2,
      5,
      c,
      250,
      10,
      20
    );
  }
}

/**
 * 10 Hz objective tick: renders gate visuals every 3rd tick (~3.3 Hz) and
 * repels every alive player touching the barrier every tick (10 Hz).
 */
export function tickBossObjectives(now = reze.server.gameTime) {
  gateRenderCounter++;
  if (activeLocks.size === 0) return;
  const renderGate = gateRenderCounter % 3 === 0;

  for (const lock of activeLocks.values()) {
    if (renderGate) {
      if (lock.gate) {
        try {
          drawGateVisuals(lock.gate);
        } catch (err) {
          reze.server.error(`[ReZE BossObjectives] drawGateVisuals error: ${err}`);
        }
      }
      try {
        drawStructureVisuals(lock.structures);
      } catch (err) {
        reze.server.error(`[ReZE BossObjectives] drawStructureVisuals error: ${err}`);
      }
    }

    const gate = lock.gate;
    if (!gate) continue;

    const a = gate.pointA;
    const b = gate.pointB;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.hypot(dx, dy);
    if (len < 1e-6) continue;
    const nx = -dy / len; // unit normal
    const ny = dx / len;
    const tx = dx / len; // unit tangent
    const ty = dy / len;

    for (const p of reze.players.alive()) {
      if (!p.connected) continue;
      if (zoneEditor.isEditing(p.id)) continue;

      // Z overlap: ignore players fully below/above the gate slab
      if (p.origin.z + 36 < gate.floorZ - 12 || p.origin.z - 36 > gate.floorZ + gate.height + 16) continue;

      const vx = p.origin.x - a.x;
      const vy = p.origin.y - a.y;
      const proj = vx * tx + vy * ty;
      if (proj < -20 || proj > len + 20) {
        lock.playerSide.delete(p.id);
        continue;
      }
      const sd = vx * nx + vy * ny; // signed distance to the gate line

      if (Math.abs(sd) >= 46) {
        // Safely on one side — remember it so repulsion pushes back, not through
        lock.playerSide.set(p.id, sd >= 0 ? 1 : -1);
        continue;
      }

      if (Math.abs(sd) < 44) {
        const pushSign = lock.playerSide.get(p.id) || (sd >= 0 ? 1 : -1);
        p.applyKnockback({ x: nx * pushSign * 380, y: ny * pushSign * 380, z: 90 }, lock.entId, 700, 260);

        if (Math.abs(sd) < 28) {
          // Hard repulsion: teleport out of the barrier only into a vacant hull
          const cand = {
            x: p.origin.x + nx * pushSign * (34 - Math.abs(sd)),
            y: p.origin.y + ny * pushSign * (34 - Math.abs(sd)),
            z: p.origin.z,
          };
          if (reze.entities.isHullVacant(cand, false, p.id) === true) {
            p.origin = cand;
          }
        }

        // Sparks at the clamped point on the gate line + zap + red fade + DHUD
        const clamped = clamp(proj, 0, len);
        const onGate = { x: a.x + tx * clamped, y: a.y + ty * clamped, z: gate.floorZ + 28 };
        emitSparks(onGate);
        reze.sound.emitAt(p.origin, sndZap, 0.7, 0.9, 0, 90);
        if (!p.bot && !p.hltv) {
          p.screenFade({ duration: 0.2, hold: 0.05, flags: 0, r: 255, g: 40, b: 30, alpha: 90 });
          const lastWarn = lock.lastWarnAt.get(p.id) || -999;
          if (now - lastWarn >= 1.2) {
            lock.lastWarnAt.set(p.id, now);
            if (hud.isHudEnabled(p.id)) {
              p.dhud(
                { r: 255, g: 70, b: 40, x: -1.0, y: 0.32, holdTime: 1.0, fadeIn: 0.05, fadeOut: 0.2 },
                "BARRIER LOCKED — DEFEAT THE BOSS TO PASS!"
              );
            }
          }
        }
      }
    }
  }
}

// ============================================================================
// Waypoint Patrol & Corridor Steering
// ============================================================================

/** Closest point on the waypoint polyline to `p` (single point when N == 1). */
function closestPointOnPolyline(wps, p) {
  if (wps.length === 1) return { x: wps[0].x, y: wps[0].y };
  let best = { x: wps[0].x, y: wps[0].y };
  let bestD = Infinity;
  for (let i = 0; i < wps.length - 1; i++) {
    const a = wps[i];
    const b = wps[i + 1];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const lenSq = dx * dx + dy * dy;
    let t = lenSq > 1e-9 ? ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq : 0;
    t = clamp(t, 0, 1);
    const cx = a.x + dx * t;
    const cy = a.y + dy * t;
    const d = (p.x - cx) * (p.x - cx) + (p.y - cy) * (p.y - cy);
    if (d < bestD) {
      bestD = d;
      best = { x: cx, y: cy };
    }
  }
  return best;
}

/**
 * Computes the boss steering goal for one tick.
 * Returns `{ goalX, goalY, leashCenterX, leashCenterY, leashRadius, moving }`.
 *
 * Modes:
 *  - arena:          chase the target, leashed to the arena center.
 *  - patrol_loop:    march the waypoint loop; chase when the target is near
 *                    both the boss and the current waypoint.
 *  - patrol_pingpong: march 0..N-1..0 bouncing at the ends; same chase rule.
 *  - push_corridor:  slide wpIndex toward the target's nearest waypoint and
 *                    chase directly when adjacent; leash on the polyline.
 */
export function computePatrolSteering(boss, entOrigin, target, now) {
  const wps = Array.isArray(boss.waypoints) ? boss.waypoints : [];
  const mode = PATROL_MODES.includes(boss.patrolMode) ? boss.patrolMode : "arena";
  const arenaRadius = Number.isFinite(Number(boss.arenaRadius)) ? Number(boss.arenaRadius) : 420;
  const origin = boss.origin || entOrigin || { x: 0, y: 0, z: 0 };
  const tgt = target && target.origin ? target.origin : null;

  const chase = (lx, ly) => ({
    goalX: tgt.x,
    goalY: tgt.y,
    leashCenterX: lx,
    leashCenterY: ly,
    leashRadius: arenaRadius,
    moving: true,
  });
  const march = (wp) => ({
    goalX: wp.x,
    goalY: wp.y,
    leashCenterX: wp.x,
    leashCenterY: wp.y,
    leashRadius: arenaRadius,
    moving: true,
  });
  const targetNearWp = (wp) => tgt && dist2d(entOrigin, tgt) <= arenaRadius && dist2d(wp, tgt) <= arenaRadius * 1.15;

  // Classic arena (or no waypoints configured)
  if (mode === "arena" || wps.length === 0) {
    if (tgt) return chase(origin.x, origin.y);
    return {
      goalX: origin.x,
      goalY: origin.y,
      leashCenterX: origin.x,
      leashCenterY: origin.y,
      leashRadius: arenaRadius,
      moving: false,
    };
  }

  if (mode === "patrol_loop") {
    boss.wpIndex = ((Math.trunc(Number(boss.wpIndex) || 0) % wps.length) + wps.length) % wps.length;
    if (dist2d(entOrigin, wps[boss.wpIndex]) <= 52) {
      boss.wpIndex = (boss.wpIndex + 1) % wps.length;
    }
    const wp = wps[boss.wpIndex];
    return targetNearWp(wp) ? chase(wp.x, wp.y) : march(wp);
  }

  if (mode === "patrol_pingpong") {
    if (wps.length === 1) {
      boss.wpIndex = 0;
      boss.wpDir = 1;
    } else {
      if (boss.wpDir !== 1 && boss.wpDir !== -1) boss.wpDir = 1;
      boss.wpIndex = clamp(Math.trunc(Number(boss.wpIndex) || 0), 0, wps.length - 1);
      if (dist2d(entOrigin, wps[boss.wpIndex]) <= 52) {
        if (boss.wpIndex === 0 && boss.wpDir === -1) boss.wpDir = 1;
        else if (boss.wpIndex === wps.length - 1 && boss.wpDir === 1) boss.wpDir = -1;
        boss.wpIndex = clamp(boss.wpIndex + boss.wpDir, 0, wps.length - 1);
      }
    }
    const wp = wps[boss.wpIndex];
    return targetNearWp(wp) ? chase(wp.x, wp.y) : march(wp);
  }

  // push_corridor
  let tIdx = clamp(Math.trunc(Number(boss.wpIndex) || 0), 0, wps.length - 1);
  if (tgt) {
    let bestD = Infinity;
    for (let i = 0; i < wps.length; i++) {
      const d = dist2d(wps[i], tgt);
      if (d < bestD) {
        bestD = d;
        tIdx = i;
      }
    }
  }
  boss.wpIndex = clamp(Math.trunc(Number(boss.wpIndex) || 0), 0, wps.length - 1);
  if (dist2d(entOrigin, wps[boss.wpIndex]) <= 56) {
    if (boss.wpIndex < tIdx) boss.wpIndex += 1;
    else if (boss.wpIndex > tIdx) boss.wpIndex -= 1;
  }
  const bIdx = boss.wpIndex;
  const nextIdx = tIdx === bIdx ? bIdx : clamp(bIdx + (tIdx > bIdx ? 1 : -1), 0, wps.length - 1);
  const leash = closestPointOnPolyline(wps, entOrigin || origin);

  if (tgt && dist2d(entOrigin, tgt) <= arenaRadius && Math.abs(tIdx - bIdx) <= 1) {
    // Corridor is aligned with the target — push straight at them
    return {
      goalX: tgt.x,
      goalY: tgt.y,
      leashCenterX: leash.x,
      leashCenterY: leash.y,
      leashRadius: arenaRadius,
      moving: true,
    };
  }
  const wp = wps[nextIdx];
  return {
    goalX: wp.x,
    goalY: wp.y,
    leashCenterX: leash.x,
    leashCenterY: leash.y,
    leashRadius: arenaRadius,
    moving: true,
  };
}

// ============================================================================
// Editor Overlay, Wireframes & Server-Owner Menu
// ============================================================================

/**
 * Private wireframe of a boss zone's objective data, drawn only for the
 * selected zone: cyan waypoint pillars + path (loop closed for patrol_loop),
 * an orange-red energy gate, slimmed structure frames and teleport beacons.
 * Called by the "boss" zone adapter's renderWireframe. Every beam goes
 * through `emit`, which uses the optional `drawLine(a, b, color, width,
 * brightness)` callback when provided and otherwise falls back to
 * `reze.fx.beamPointsTo(playerId, ...)`.
 */
export function renderObjectivesWireframe(playerId, zone, sprBeam, selected, drawLine) {
  if (!selected) return; // unselected boss arenas render no inner objectives
  if (!zone || (typeof drawLine !== "function" && (!(sprBeam > 0) || typeof reze.fx.beamPointsTo !== "function"))) return;

  const emit = (a, b, color, width, brightness) =>
    typeof drawLine === "function"
      ? drawLine(a, b, color, width, brightness)
      : reze.fx.beamPointsTo(playerId, a, b, sprBeam, 5, width, color, brightness, 0, 1);

  const cyan = selected ? { r: 130, g: 255, b: 255 } : { r: 90, g: 240, b: 255 };
  const wps = normalizeWaypoints(zone.waypoints);
  const mode = normalizePatrolMode(zone.patrolMode);
  const zoneFloor = Number.isFinite(Number(zone.floorZ)) ? Number(zone.floorZ) : 0;

  // Waypoint pillars (floorZ .. floorZ + 68) + connecting path beams at z + 24
  for (let i = 0; i < wps.length; i++) {
    const w = wps[i];
    const fz = Number.isFinite(w.z) ? w.z : zoneFloor;
    emit({ x: w.x, y: w.y, z: fz }, { x: w.x, y: w.y, z: fz + 68 }, cyan, 8, 220);
    let j = i + 1;
    if (j >= wps.length) {
      if (mode !== "patrol_loop") continue; // only patrol_loop closes the loop
      j = 0;
    }
    if (j === i) continue;
    const n = wps[j];
    const nz = Number.isFinite(n.z) ? n.z : zoneFloor;
    emit({ x: w.x, y: w.y, z: fz + 24 }, { x: n.x, y: n.y, z: nz + 24 }, cyan, 5, 200);
  }

  // Energy gate: 2 pillars + 2 horizontal rails + 1 diagonal (5 beams), orange-red
  const gate = normalizeGate(zone.gate);
  if (gate) {
    const gc = selected ? { r: 255, g: 130, b: 40 } : { r: 230, g: 70, b: 30 };
    const a = gate.pointA;
    const b = gate.pointB;
    emit({ x: a.x, y: a.y, z: gate.floorZ }, { x: a.x, y: a.y, z: gate.floorZ + gate.height }, gc, 10, 240);
    emit({ x: b.x, y: b.y, z: gate.floorZ }, { x: b.x, y: b.y, z: gate.floorZ + gate.height }, gc, 10, 240);
    const railZs = [gate.floorZ + 18, gate.floorZ + gate.height - 8];
    for (const z of railZs) {
      emit({ x: a.x, y: a.y, z }, { x: b.x, y: b.y, z }, gc, 6, 230);
    }
    emit(
      { x: a.x, y: a.y, z: gate.floorZ + 12 },
      { x: b.x, y: b.y, z: gate.floorZ + gate.height - 12 },
      { r: 255, g: 40, b: 20 },
      4,
      220
    );
  }

  // Temporary solid structures: floors as a cyan top perimeter + diagonal
  // (5 beams), walls as 2 posts + 2 rails (4 beams)
  const structs = normalizeStructures(zone.structures);
  for (const s of structs) {
    if (s.kind === "floor") {
      const fc = selected ? { r: 130, g: 255, b: 255 } : cyan;
      const corners = [
        { x: s.mins.x, y: s.mins.y, z: s.maxs.z },
        { x: s.maxs.x, y: s.mins.y, z: s.maxs.z },
        { x: s.maxs.x, y: s.maxs.y, z: s.maxs.z },
        { x: s.mins.x, y: s.maxs.y, z: s.maxs.z },
      ];
      for (let i = 0; i < 4; i++) {
        emit(corners[i], corners[(i + 1) % 4], fc, 8, 220);
      }
      emit(corners[0], corners[2], fc, 6, 200);
    } else if (s.kind === "wall") {
      const wc = selected ? { r: 255, g: 130, b: 40 } : { r: 230, g: 70, b: 30 };
      const a = s.pointA;
      const b = s.pointB;
      emit({ x: a.x, y: a.y, z: s.floorZ }, { x: a.x, y: a.y, z: s.floorZ + s.height }, wc, 10, 240);
      emit({ x: b.x, y: b.y, z: s.floorZ }, { x: b.x, y: b.y, z: s.floorZ + s.height }, wc, 10, 240);
      const railZs = [s.floorZ + 18, s.floorZ + s.height - 8];
      for (const z of railZs) {
        emit({ x: a.x, y: a.y, z }, { x: b.x, y: b.y, z }, wc, 6, 230);
      }
    }
  }

  // Teleport beacons: blue pillar + cross = human TP, green = zombie cage TP, mint = human exit TP
  const tpHuman = normalizeTeleportPoint(zone.humanTeleport);
  if (tpHuman) {
    const blue = { r: 80, g: 150, b: 255 };
    emit({ x: tpHuman.x, y: tpHuman.y, z: tpHuman.z }, { x: tpHuman.x, y: tpHuman.y, z: tpHuman.z + 96 }, blue, 10, 240);
    emit({ x: tpHuman.x - 24, y: tpHuman.y, z: tpHuman.z + 4 }, { x: tpHuman.x + 24, y: tpHuman.y, z: tpHuman.z + 4 }, blue, 6, 200);
    emit({ x: tpHuman.x, y: tpHuman.y - 24, z: tpHuman.z + 4 }, { x: tpHuman.x, y: tpHuman.y + 24, z: tpHuman.z + 4 }, blue, 6, 200);
  }
  const tpZombie = normalizeTeleportPoint(zone.zombieTeleport);
  if (tpZombie) {
    const green = { r: 90, g: 255, b: 120 };
    emit({ x: tpZombie.x, y: tpZombie.y, z: tpZombie.z }, { x: tpZombie.x, y: tpZombie.y, z: tpZombie.z + 96 }, green, 10, 240);
    emit({ x: tpZombie.x - 24, y: tpZombie.y, z: tpZombie.z + 4 }, { x: tpZombie.x + 24, y: tpZombie.y, z: tpZombie.z + 4 }, green, 6, 200);
    emit({ x: tpZombie.x, y: tpZombie.y - 24, z: tpZombie.z + 4 }, { x: tpZombie.x, y: tpZombie.y + 24, z: tpZombie.z + 4 }, green, 6, 200);
  }
  const tpExit = normalizeTeleportPoint(zone.humanExitTeleport);
  if (tpExit) {
    const mint = { r: 80, g: 255, b: 210 };
    emit({ x: tpExit.x, y: tpExit.y, z: tpExit.z }, { x: tpExit.x, y: tpExit.y, z: tpExit.z + 96 }, mint, 10, 240);
    emit({ x: tpExit.x - 24, y: tpExit.y, z: tpExit.z + 4 }, { x: tpExit.x + 24, y: tpExit.y, z: tpExit.z + 4 }, mint, 6, 200);
    emit({ x: tpExit.x, y: tpExit.y - 24, z: tpExit.z + 4 }, { x: tpExit.x, y: tpExit.y + 24, z: tpExit.z + 4 }, mint, 6, 200);
  }
}

/**
 * Live draft overlay while building a gate / floor / wall: a colored pillar
 * at the draft corner A plus an aiming line from it to the crosshair. Called
 * via the zone editor's `renderDraftOverlay` adapter hook. Every beam goes
 * through `emit`, which uses the optional `drawLine(a, b, color, width,
 * brightness)` callback when provided and otherwise falls back to
 * `reze.fx.beamPointsTo(playerId, ...)`.
 */
export function renderObjectivesDraftOverlay(playerId, session, sprBeam, aimPos, drawLine) {
  if (!session || !aimPos) return;
  if (typeof drawLine !== "function" && (!(sprBeam > 0) || typeof reze.fx.beamPointsTo !== "function")) return;

  const emit = (a, b, color, width, brightness) =>
    typeof drawLine === "function"
      ? drawLine(a, b, color, width, brightness)
      : reze.fx.beamPointsTo(playerId, a, b, sprBeam, 5, width, color, brightness, 0, 1);

  if (session.draftGateA) {
    const a = session.draftGateA;
    const orange = { r: 255, g: 150, b: 40 };
    emit({ x: a.x, y: a.y, z: a.z }, { x: a.x, y: a.y, z: a.z + 96 }, orange, 10, 240);
    emit({ x: a.x, y: a.y, z: a.z + 24 }, { x: aimPos.x, y: aimPos.y, z: aimPos.z }, orange, 6, 200);
  }

  if (session.draftFloorA) {
    const a = session.draftFloorA;
    const cyan = { r: 90, g: 240, b: 255 };
    emit({ x: a.x, y: a.y, z: a.z }, { x: a.x, y: a.y, z: a.z + 64 }, cyan, 10, 240);
    emit({ x: a.x, y: a.y, z: a.z + 8 }, { x: aimPos.x, y: aimPos.y, z: aimPos.z }, cyan, 6, 200);
  }

  if (session.draftWallA) {
    const a = session.draftWallA;
    const wallOrange = { r: 255, g: 110, b: 40 };
    emit({ x: a.x, y: a.y, z: a.z }, { x: a.x, y: a.y, z: a.z + DEFAULT_WALL_HEIGHT }, wallOrange, 10, 240);
    emit({ x: a.x, y: a.y, z: a.z + 24 }, { x: aimPos.x, y: aimPos.y, z: aimPos.z }, wallOrange, 6, 200);
  }
}

/** Server-owner "Objectives & Path" menu items for the selected boss zone. */
export function getBossObjectivesMenuItems(zone, session) {
  const wps = Array.isArray(zone.waypoints) ? zone.waypoints : [];
  const gate = normalizeGate(zone.gate);
  const hasDraftA = !!(session && session.draftGateA);
  const mode = normalizePatrolMode(zone.patrolMode);
  const structs = normalizeStructures(zone.structures);
  const hasDraftFloorA = !!(session && session.draftFloorA);
  const hasDraftWallA = !!(session && session.draftWallA);
  return [
    {
      id: "floor_a",
      label: `Add Boss Floor - Corner A${hasDraftFloorA ? " [SET]" : ""}`,
      enabled: structs.length < MAX_STRUCTURES,
    },
    { id: "floor_b", label: "Add Boss Floor - Corner B & Build", enabled: hasDraftFloorA },
    {
      id: "wall_a",
      label: `Add Boss Wall - Corner A${hasDraftWallA ? " [SET]" : ""}`,
      enabled: structs.length < MAX_STRUCTURES,
    },
    { id: "wall_b", label: "Add Boss Wall - Corner B & Build", enabled: hasDraftWallA },
    {
      id: "struct_pop",
      label: `Undo Last Wall/Floor (${structs.length}/${MAX_STRUCTURES})`,
      enabled: structs.length > 0,
    },
    { id: "struct_clear", label: "Clear All Walls/Floors", enabled: structs.length > 0 },
    {
      id: "tp_human",
      label: `Set Human Boss TP Here${zone.humanTeleport ? " [SET]" : ""}`,
      enabled: true,
    },
    {
      id: "tp_human_exit",
      label: `Set Human Exit TP (On Boss Death)${zone.humanExitTeleport ? " [SET]" : ""}`,
      enabled: true,
    },
    {
      id: "tp_zombie",
      label: `Set Zombie Cage TP Here${zone.zombieTeleport ? " [SET]" : ""}`,
      enabled: true,
    },
    {
      id: "tp_clear",
      label: "Clear Human & Zombie TPs",
      enabled: !!(zone.humanTeleport || zone.humanExitTeleport || zone.zombieTeleport),
    },
    {
      id: "wp_add",
      label: `Add Patrol Waypoint at Crosshair (${wps.length}/${MAX_WAYPOINTS})`,
      enabled: wps.length < MAX_WAYPOINTS,
    },
    { id: "wp_pop", label: "Remove Last Waypoint", enabled: wps.length > 0 },
    { id: "wp_clear", label: "Clear All Waypoints", enabled: wps.length > 0 },
    { id: "patrol_mode", label: `Cycle Path Mode (now: ${mode})`, enabled: true },
    { id: "gate_a", label: `Set Gate Point A at Crosshair${hasDraftA ? " [SET]" : ""}`, enabled: true },
    { id: "gate_b", label: "Set Gate Point B & Build Barrier", enabled: hasDraftA },
    {
      id: "gate_h+",
      label: `Gate Height +32 (now ${gate ? Math.round(gate.height) : DEFAULT_GATE_HEIGHT}u)`,
      enabled: !!gate,
    },
    { id: "gate_h-", label: "Gate Height -32", enabled: !!gate },
    { id: "gate_clear", label: "Clear Energy Gate", enabled: !!gate },
    {
      id: "lock_escape",
      label: `Toggle Lock Escape (now ${zone.lockEscape !== false ? "ON" : "OFF"})`,
      enabled: true,
    },
    {
      id: "auto_win",
      label: `Toggle Auto-Win on Kill (now ${zone.autoWinOnKill ? "ON" : "OFF"})`,
      enabled: true,
    },
  ];
}

/**
 * Handles one "Objectives & Path" menu action: mutates the zone (and the
 * session's draft Gate Point A) and returns `{ changed, message }`.
 */
export function handleBossObjectivesMenuAction(playerId, actionId, zone, session, aimPos) {
  if (!zone) return { changed: false, message: "^4[ReZE]^1 No boss zone selected." };
  const pos = aimPos || zoneEditor.getAimOrFeetPos(playerId);

  switch (actionId) {
    case "floor_a": {
      const fz = probeFloor(pos);
      if (session) session.draftFloorA = { x: Math.round(pos.x), y: Math.round(pos.y), z: Math.round(fz) };
      return {
        changed: false,
        message: `^4[ReZE]^1 Floor Corner A set at (${Math.round(pos.x)}, ${Math.round(pos.y)}, ${Math.round(fz)}) — aim at the opposite corner and pick ^3Add Boss Floor - Corner B & Build^1.`,
      };
    }
    case "floor_b": {
      if (!session || !session.draftFloorA) {
        return { changed: false, message: "^4[ReZE]^1 Set Floor Corner A first." };
      }
      if (!Array.isArray(zone.structures)) zone.structures = [];
      if (normalizeStructures(zone.structures).length >= MAX_STRUCTURES) {
        return { changed: false, message: `^4[ReZE]^1 Structure limit reached (${MAX_STRUCTURES}).` };
      }
      const a = session.draftFloorA;
      const b = { x: Math.round(pos.x), y: Math.round(pos.y), z: Math.round(probeFloor(pos)) };
      const built = normalizeStructures([{ kind: "floor", mins: a, maxs: b }])[0];
      if (!built) {
        return { changed: false, message: "^4[ReZE]^1 Floor too small — corners must span at least 16u on both X and Y." };
      }
      zone.structures.push(built);
      session.draftFloorA = null;
      return {
        changed: true,
        message: `^4[ReZE]^1 Boss floor built — ${Math.round(built.maxs.x - built.mins.x)} x ${Math.round(built.maxs.y - built.mins.y)}u (${zone.structures.length}/${MAX_STRUCTURES}).`,
      };
    }
    case "wall_a": {
      const fz = probeFloor(pos);
      if (session) session.draftWallA = { x: Math.round(pos.x), y: Math.round(pos.y), z: Math.round(fz) };
      return {
        changed: false,
        message: `^4[ReZE]^1 Wall Corner A set at (${Math.round(pos.x)}, ${Math.round(pos.y)}, ${Math.round(fz)}) — aim at the far end and pick ^3Add Boss Wall - Corner B & Build^1.`,
      };
    }
    case "wall_b": {
      if (!session || !session.draftWallA) {
        return { changed: false, message: "^4[ReZE]^1 Set Wall Corner A first." };
      }
      if (!Array.isArray(zone.structures)) zone.structures = [];
      if (normalizeStructures(zone.structures).length >= MAX_STRUCTURES) {
        return { changed: false, message: `^4[ReZE]^1 Structure limit reached (${MAX_STRUCTURES}).` };
      }
      const a = session.draftWallA;
      const b = { x: Math.round(pos.x), y: Math.round(pos.y), z: Math.round(probeFloor(pos)) };
      const built = normalizeStructures([{ kind: "wall", pointA: a, pointB: b }])[0];
      if (!built) {
        return { changed: false, message: "^4[ReZE]^1 Wall points too close (<16u) — aim further apart." };
      }
      zone.structures.push(built);
      session.draftWallA = null;
      return {
        changed: true,
        message: `^4[ReZE]^1 Boss wall built — ${Math.round(Math.hypot(b.x - a.x, b.y - a.y))}u long, ${built.height}u tall, ${built.thickness}u thick (${zone.structures.length}/${MAX_STRUCTURES}).`,
      };
    }
    case "struct_pop": {
      if (!Array.isArray(zone.structures) || zone.structures.length === 0) {
        return { changed: false, message: "^4[ReZE]^1 No walls/floors to remove." };
      }
      zone.structures.pop();
      return {
        changed: true,
        message: `^4[ReZE]^1 Removed last wall/floor — ${zone.structures.length}/${MAX_STRUCTURES} left.`,
      };
    }
    case "struct_clear": {
      if (normalizeStructures(zone.structures).length === 0) {
        return { changed: false, message: "^4[ReZE]^1 No walls/floors to clear." };
      }
      zone.structures = [];
      return { changed: true, message: "^4[ReZE]^1 All walls/floors cleared." };
    }
    case "tp_human": {
      zone.humanTeleport = { x: Math.round(pos.x), y: Math.round(pos.y), z: Math.round(pos.z) };
      return {
        changed: true,
        message: `^4[ReZE]^1 Human boss TP set at (${Math.round(pos.x)}, ${Math.round(pos.y)}, ${Math.round(pos.z)}).`,
      };
    }
    case "tp_human_exit": {
      zone.humanExitTeleport = { x: Math.round(pos.x), y: Math.round(pos.y), z: Math.round(pos.z) };
      return {
        changed: true,
        message: `^4[ReZE]^1 Human exit TP set at (${Math.round(pos.x)}, ${Math.round(pos.y)}, ${Math.round(pos.z)}).`,
      };
    }
    case "tp_zombie": {
      zone.zombieTeleport = { x: Math.round(pos.x), y: Math.round(pos.y), z: Math.round(pos.z) };
      return {
        changed: true,
        message: `^4[ReZE]^1 Zombie cage TP set at (${Math.round(pos.x)}, ${Math.round(pos.y)}, ${Math.round(pos.z)}).`,
      };
    }
    case "tp_clear": {
      if (!zone.humanTeleport && !zone.humanExitTeleport && !zone.zombieTeleport) {
        return { changed: false, message: "^4[ReZE]^1 No teleports set." };
      }
      zone.humanTeleport = null;
      zone.humanExitTeleport = null;
      zone.zombieTeleport = null;
      return { changed: true, message: "^4[ReZE]^1 Human & zombie TPs cleared." };
    }
    case "wp_add": {
      if (!Array.isArray(zone.waypoints)) zone.waypoints = [];
      if (zone.waypoints.length >= MAX_WAYPOINTS) {
        return { changed: false, message: `^4[ReZE]^1 Waypoint limit reached (${MAX_WAYPOINTS}).` };
      }
      const fz = probeFloor(pos);
      zone.waypoints.push({ x: Math.round(pos.x), y: Math.round(pos.y), z: Math.round(fz) });
      if (normalizePatrolMode(zone.patrolMode) === "arena") zone.patrolMode = "patrol_pingpong";
      return {
        changed: true,
        message: `^4[ReZE]^1 Waypoint ${zone.waypoints.length}/${MAX_WAYPOINTS} added at (${Math.round(pos.x)}, ${Math.round(pos.y)}, ${Math.round(fz)}). Path mode -> ^3${zone.patrolMode}^1.`,
      };
    }
    case "wp_pop": {
      const wps = Array.isArray(zone.waypoints) ? zone.waypoints : [];
      if (wps.length === 0) return { changed: false, message: "^4[ReZE]^1 No waypoints to remove." };
      const removed = wps.pop();
      if (wps.length === 0 && normalizePatrolMode(zone.patrolMode) !== "arena") zone.patrolMode = "arena";
      return {
        changed: true,
        message: `^4[ReZE]^1 Removed waypoint (${Math.round(removed.x)}, ${Math.round(removed.y)}, ${Math.round(removed.z)}) — ${wps.length} left.`,
      };
    }
    case "wp_clear": {
      const wps = Array.isArray(zone.waypoints) ? zone.waypoints : [];
      if (wps.length === 0) return { changed: false, message: "^4[ReZE]^1 No waypoints to clear." };
      zone.waypoints = [];
      zone.patrolMode = "arena";
      zone.wpIndex = 0;
      zone.wpDir = 1;
      return { changed: true, message: "^4[ReZE]^1 All waypoints cleared — path mode reset to ^3arena^1." };
    }
    case "patrol_mode": {
      const cur = normalizePatrolMode(zone.patrolMode);
      zone.patrolMode = PATROL_MODES[(PATROL_MODES.indexOf(cur) + 1) % PATROL_MODES.length];
      return { changed: true, message: `^4[ReZE]^1 Path mode -> ^3${zone.patrolMode}^1.` };
    }
    case "gate_a": {
      const fz = probeFloor(pos);
      if (session) session.draftGateA = { x: Math.round(pos.x), y: Math.round(pos.y), z: Math.round(fz) };
      return {
        changed: false,
        message: `^4[ReZE]^1 Gate Point A set at (${Math.round(pos.x)}, ${Math.round(pos.y)}, ${Math.round(fz)}) — now aim at the far side and pick ^3Set Gate Point B & Build Barrier^1.`,
      };
    }
    case "gate_b": {
      if (!session || !session.draftGateA) {
        return { changed: false, message: "^4[ReZE]^1 Set Gate Point A first." };
      }
      const a = session.draftGateA;
      const b = { x: Math.round(pos.x), y: Math.round(pos.y), z: Math.round(probeFloor(pos)) };
      const dist = Math.hypot(b.x - a.x, b.y - a.y);
      if (dist < 16) {
        return { changed: false, message: "^4[ReZE]^1 Gate points too close (<16u) — aim further apart." };
      }
      zone.gate = normalizeGate({
        pointA: a,
        pointB: b,
        floorZ: Math.min(a.z, b.z),
        height: DEFAULT_GATE_HEIGHT,
      });
      session.draftGateA = null;
      return {
        changed: true,
        message: `^4[ReZE]^1 Energy barrier built — ${Math.round(dist)}u wide, ${DEFAULT_GATE_HEIGHT}u tall.`,
      };
    }
    case "gate_h+":
    case "gate_h-": {
      const gate = normalizeGate(zone.gate);
      if (!gate) return { changed: false, message: "^4[ReZE]^1 No energy gate built yet." };
      gate.height = clamp(gate.height + (actionId === "gate_h+" ? 32 : -32), MIN_GATE_HEIGHT, MAX_GATE_HEIGHT);
      zone.gate = gate;
      return { changed: true, message: `^4[ReZE]^1 Gate height -> ^3${Math.round(gate.height)}u^1.` };
    }
    case "gate_clear": {
      if (!normalizeGate(zone.gate)) return { changed: false, message: "^4[ReZE]^1 No energy gate built yet." };
      zone.gate = null;
      if (session) session.draftGateA = null;
      return { changed: true, message: "^4[ReZE]^1 Energy gate cleared." };
    }
    case "lock_escape": {
      zone.lockEscape = zone.lockEscape === false ? true : false;
      return {
        changed: true,
        message: `^4[ReZE]^1 Lock escape on boss spawn: ${zone.lockEscape ? "^3ON" : "OFF"}^1 (default ON).`,
      };
    }
    case "auto_win": {
      zone.autoWinOnKill = !zone.autoWinOnKill;
      return {
        changed: true,
        message: `^4[ReZE]^1 Auto-win (escape) on boss kill: ${zone.autoWinOnKill ? "^3ON" : "OFF"}^1.`,
      };
    }
    default:
      return { changed: false, message: `^4[ReZE]^1 Unknown objective action '${actionId}'.` };
  }
}

/**
 * Spread into the "boss" zone adapter registered by `addons/bosses.js`:
 * enables the "Objectives & Path" submenu slot, the draft gate overlay and
 * the private objective wireframes in the Zone Studio.
 */
export const bossZoneAdapterHooks = {
  customMenuLabel: "Objectives & Path",
  getCustomMenuItems: getBossObjectivesMenuItems,
  onCustomMenuAction: handleBossObjectivesMenuAction,
  renderDraftOverlay: renderObjectivesDraftOverlay,
};

// ============================================================================
// Initialization
// ============================================================================

/**
 * Idempotent init: precaches assets (also on every map_start), cancels
 * escapes via `escape_pre` while a boss lock holds the gate, ticks the
 * barrier repulsion at 10 Hz and cleans up on round end / map end / reload.
 */
export function initBossObjectives() {
  if (initialized) return;
  initialized = true;

  precacheObjectiveAssets();
  reze.on("map_start", precacheObjectiveAssets);

  // Escape lock: cancel escape attempts while a live boss barrier holds
  core.on("escape_pre", (ev) => {
    if (!ev || ev.cancelled) return;
    if (!isEscapeLockedByBoss()) return;
    ev.cancel();
    const now = reze.server.gameTime;
    if (now - lastEscapeWarnAt < 2.0) return;
    lastEscapeWarnAt = now;
    reze.hud.chat(0, "^4[ReZE]^1 ^3ESCAPE LOCKED^1 — a boss energy barrier blocks the way. Defeat the boss!");
    broadcastDhud("ESCAPE LOCKED — DEFEAT THE BOSS TO PASS!", { r: 255, g: 70, b: 40 }, 0.30, 1.8);
  });

  // Held map triggers: cancel director's map_trigger_pre for entities that
  // belong to a held boss zone so the map timer does not start prematurely
  core.on("map_trigger_pre", (ev) => {
    if (!ev || ev.cancelled || !ev.entity) return;
    if (heldEntityIds.has(ev.entity.id)) {
      ev.cancel();
      return;
    }
    for (const z of holdZonesRegistry) {
      if (completedHoldZones.has(z.id)) continue; // already replayed this round — let it fire
      if (
        typeof zoneEditor.matchesBspSource === "function" &&
        zoneEditor.matchesBspSource(z.bspTargetname, ev.entity)
      ) {
        ev.cancel();
        return;
      }
    }
  });

  // While a boss fight holds a map trigger entity, any further +USE press or
  // touch on that entity is cancelled so the held target (e.g. the rescue
  // helicopter `rescate_jp` on ze_jurassicpark4) never starts early. This
  // covers BOTH dispatch paths: the CBaseEntity::Use vtable hook (player +USE
  // on a func_button, FireTargets, UseEntity) and DLL pfnUse.
  let lastHoldWarnAt = -999;
  const warnHeldActivator = (playerId) => {
    if (!(playerId >= 1)) return;
    const p = reze.players.byId(playerId);
    if (!p || !p.connected || !p.alive || p.bot || p.hltv) return;
    const now = reze.server.gameTime;
    if (now - lastHoldWarnAt < 2.0) return;
    lastHoldWarnAt = now;
    p.chat("^4[ReZE]^1 ^3TIMER HELD!^1 Defeat the boss before activating this again!");
  };
  reze.on("entity_use", (ev) => {
    if (!ev || !ev.entity || !heldEntityIds.has(ev.entity.id)) return;
    ev.cancel();
    warnHeldActivator(typeof ev.activator === "number" ? ev.activator : 0);
  });
  reze.on("entity_touch", (ev) => {
    if (!ev || !ev.entity || !heldEntityIds.has(ev.entity.id)) return;
    ev.cancel();
    warnHeldActivator(typeof ev.other === "number" ? ev.other : 0);
  });

  // New round: drop all held/completed trigger state
  core.on("round_start", () => {
    heldTriggers.clear();
    heldEntityIds.clear();
    completedHoldZones.clear();
  });

  // Barrier gate visuals + repulsion at 10 Hz
  reze.on("tick_10hz", () => tickBossObjectives(reze.server.gameTime));

  // Silent cleanup on round end / map end / hot-reload
  const cleanup = () => releaseAllBossObjectives();
  core.on("round_end", cleanup);
  reze.on("map_end", cleanup);
  reze.on("before_reload", cleanup);
}

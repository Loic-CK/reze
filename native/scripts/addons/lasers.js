/**
 * ReZE Native v2 — Final-Hold Laser Gauntlets Addon (`addons/lasers.js`)
 *
 * 15–25s arena gauntlet of sweeping laser beams fired during the final hold:
 * - `calibrateArena()` anchors the arena on the last escape / highest-order
 *   BSP objective (zero-config via `modules/mapprofile.js`), probes the floor
 *   and lateral walls with `reze.entities.traceLine`, and derives a sweep
 *   corridor (forward/right/halfWidth/sweepDistance/emitterOrigin).
 * - `startGauntlet()` broadcasts a filtered DHUD banner, then schedules waves
 *   with `reze.setTimeout` (every timer ID tracked in `activeTimers` so
 *   `stopGauntlet()` cancels everything immediately).
 * - Wave patterns: normal = LOW (jump) / HIGH (crouch) alternating with a
 *   DOUBLE_STAGGER every 3rd wave; cataclysm = LOW / HIGH / DIAGONAL /
 *   DOUBLE_STAGGER cycle, faster beams, more damage.
 * - `reze.on("laser_hit", ...)` applies damage, kill + death message, knockback,
 *   red screen fade, screen shake, sparks and a spark sound.
 * - Survivors with dodges are paid `lasers.dodge_reward_ap` / `dodge_reward_xp`
 *   via `modules/economy.js` when the gauntlet completes; Top Dodger broadcast.
 *
 * Native `reze.lasers` (spawn/remove/clear/count/list + "laser_hit" event) is
 * provided by the C++ engine; every call is guarded so this file parses and
 * runs cleanly before and after that API lands.
 *
 * Commands: `reze_laser_start [normal|cataclysm] [seconds]`, `reze_laser_stop`,
 * `reze_laser_status` (server console + in-game admins), `reze_laser_here
 * [normal|cataclysm] [seconds]` (in-game admins only; arena is placed 220u
 * ahead of the admin, beams sweep back toward them) and chat `/lasers`
 * (admins: start/here/stop/status; everyone else: status).
 */

import * as reze from "reze";
import * as cfg from "../core/config.js";
import * as core from "../core/engine.js";
import * as mapprofile from "../modules/mapprofile.js";
import * as director from "../modules/director.js";
import * as econ from "../modules/economy.js";
import * as hud from "../modules/hud.js";
import * as admin from "../modules/admin.js";

// ============================================================================
// Constants & Assets
// ============================================================================

const SPR_LASERBEAM = "sprites/laserbeam.spr"; // stock CS 1.6 sprite (valve/cstrike GCF)
const SPR_PLASMA_HALO = "sprites/zbeam4.spr"; // stock CS 1.6 sprite (valve/cstrike GCF)
const SPR_LIGHTNING = "sprites/lgtning.spr"; // stock CS 1.6 sprite (valve/cstrike GCF)
const SPR_ENDCAP_GLOW = "sprites/glow01.spr"; // stock CS 1.6 sprite (valve/cstrike GCF)
const SPR_SHOCKWAVE = "sprites/shockwave.spr"; // stock CS 1.6 sprite (valve/cstrike GCF)
const SND_TELEGRAPH = "weapons/c4_beep1.wav";
const SND_ALERT = "buttons/blip1.wav";
const SND_SPARK = "weapons/spark1.wav";

const BEAM_DEFS = {
  LOW: { color: { r: 0, g: 235, b: 255 }, prompt: "LASER: JUMP!" }, // cyan, floorZ+20
  HIGH: { color: { r: 255, g: 75, b: 25 }, prompt: "LASER: CROUCH!" }, // amber-red, floorZ+52
  DIAGONAL: { color: { r: 195, g: 55, b: 255 }, prompt: "LASER: WEAVE!" }, // violet, tilted
  DOUBLE_STAGGER: { color: { r: 255, g: 40, b: 220 }, prompt: "LASER: JUMP -> CROUCH!" }, // neon magenta
};

const CATACLYSM_CYCLE = ["LOW", "HIGH", "DIAGONAL", "DOUBLE_STAGGER"];

const MIN_HALF_WIDTH = 140;
const MAX_HALF_WIDTH = 480;
const PROBE_DISTANCE = 480;

let initialized = false;
let sprLaser = 0;
let sprPlasmaHalo = 0;
let sprLightning = 0;
let sprEndcapGlow = 0;
let sprShockwave = 0;
let sndTelegraph = SND_ALERT;
let sndAlert = SND_ALERT;
let sndSpark = SND_ALERT;

// ============================================================================
// Gauntlet State
// ============================================================================

let gauntletActive = false;
let intensity = "normal"; // "normal" | "cataclysm"
let gauntletLabel = "";
let startedAt = 0;
let endsAt = 0;
let durationSec = 0;
let telegraphSec = 0.75;
let wavesSpawned = 0;
let wavesCompleted = 0;
let waveCounter = 0;
let lastWaveIdx = -1;
let arena = null; // { origin, floorZ, forward, right, halfWidth, sweepDistance, emitterOrigin }

const playerStats = new Map(); // playerId -> { dodged, hits }
const waveHitBy = new Map(); // waveIdx -> Set(playerId) hit by this wave's lasers
const laserWave = new Map(); // laserId -> waveIdx
const activeTimers = new Set(); // reze.setTimeout IDs, all cancelled by stopGauntlet()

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

// Accepts {x,y[,z]} or [x,y[,z]]; returns a normalized horizontal Vec3 or null
function toForwardVec(v) {
  let x;
  let y;
  if (!v) return null;
  if (Array.isArray(v)) {
    if (v.length < 2) return null;
    x = Number(v[0]);
    y = Number(v[1]);
  } else if (typeof v === "object") {
    x = Number(v.x);
    y = Number(v.y);
  } else {
    return null;
  }
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  const len = Math.hypot(x, y);
  if (len < 1e-6) return null;
  return { x: x / len, y: y / len, z: 0 };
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

function hasLasersApi() {
  return Boolean(reze.lasers && typeof reze.lasers.spawn === "function");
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
// Precaching (stock CS 1.6 assets; safe across reloads & map changes)
// ============================================================================

// Optional sounds are precached only when present on disk in cstrikeDir
// (fileExists); otherwise fall back to a stock sound that always ships in
// the valve/cstrike GCFs — same pattern as addons/grenades.js.
function precacheSoundSafe(path, fallback) {
  const chosen = reze.server.fileExists(path) ? path : fallback;
  reze.server.precacheSound(chosen);
  return chosen;
}

function precacheAssets() {
  // Stock sprites live in the GCFs, not on disk — precache unconditionally
  sprLaser = reze.server.precacheModel(SPR_LASERBEAM);
  sprPlasmaHalo = reze.server.precacheModel(SPR_PLASMA_HALO);
  sprLightning = reze.server.precacheModel(SPR_LIGHTNING);
  sprEndcapGlow = reze.server.precacheModel(SPR_ENDCAP_GLOW);
  sprShockwave = reze.server.precacheModel(SPR_SHOCKWAVE);
  sndTelegraph = precacheSoundSafe(SND_TELEGRAPH, SND_ALERT);
  sndAlert = precacheSoundSafe(SND_ALERT, SND_TELEGRAPH);
  sndSpark = precacheSoundSafe(SND_SPARK, SND_ALERT);
}

// ============================================================================
// Arena Calibration
// ============================================================================

// Last escape zone / highest-order objective from the zero-config map profile
function anchorFromProfile(prof) {
  if (!prof) return null;
  const stages = Array.isArray(prof.stages) ? prof.stages : [];
  if (stages.length > 0) {
    const sorted = stages
      .slice()
      .sort((a, b) => (Number(a.order) || 0) - (Number(b.order) || 0));
    const escapes = sorted.filter((s) => s && s.isEscape);
    const pick = escapes.length > 0 ? escapes[escapes.length - 1] : sorted[sorted.length - 1];
    const p = pick ? toVec3(pick.position) : null;
    if (p) return p;
  }
  const zones = Array.isArray(prof.escapeZones) ? prof.escapeZones : [];
  if (zones.length > 0) {
    const z = zones[zones.length - 1];
    const mins = z ? toVec3(z.mins) : null;
    const maxs = z ? toVec3(z.maxs) : null;
    if (mins && maxs) {
      return { x: (mins.x + maxs.x) / 2, y: (mins.y + maxs.y) / 2, z: (mins.z + maxs.z) / 2 };
    }
  }
  return null;
}

/**
 * Calibrates the laser arena. Anchor fallback chain:
 *   overrides.origin / lasers.arena.origin -> hintOrigin -> last escape or
 *   highest-order profile objective (escapeZones center) -> alive-human
 *   centroid -> first human spawn -> {0,0,0}.
 * Returns { origin, floorZ, forward, right, halfWidth, sweepDistance, emitterOrigin }.
 */
export function calibrateArena(hintOrigin = null, overrides = null) {
  const arenaCfg =
    cfg.get("lasers.arena", null) && typeof cfg.get("lasers.arena", null) === "object"
      ? cfg.get("lasers.arena", {})
      : {};
  const ov = overrides && typeof overrides === "object" ? overrides : {};

  const aliveHumans = reze.players.alive().filter((p) => core.isHuman(p.id));
  const humanCentroid = centroidOf(aliveHumans.map((p) => p.origin));
  const prof = mapprofile.ensureProfile();

  let anchor =
    toVec3(ov.origin) ||
    toVec3(arenaCfg.origin) ||
    toVec3(hintOrigin) ||
    anchorFromProfile(prof) ||
    humanCentroid;
  if (!anchor) {
    const spawns = prof && prof.spawns && Array.isArray(prof.spawns.human) ? prof.spawns.human : [];
    anchor = toVec3(spawns[0]) || { x: 0, y: 0, z: 0 };
  }
  const ax = anchor.x;
  const ay = anchor.y;
  const az = anchor.z;

  // Floor probe: trace straight down from anchor + 48u
  const floorOverride = numOrUndef(ov.floorZ, ov.floor_z, arenaCfg.floorZ, arenaCfg.floor_z);
  let floorZ;
  if (floorOverride !== undefined) {
    floorZ = floorOverride;
  } else {
    const tr = reze.entities.traceLine(
      { x: ax, y: ay, z: az + 48 },
      { x: ax, y: ay, z: az - 512 },
      0,
      true
    );
    if (tr && !tr.allSolid && tr.fraction < 1.0) {
      floorZ = tr.endPos.z;
    } else {
      floorZ = az - 36;
    }
  }

  // Horizontal forward: override, else anchor -> alive-human centroid, else +X
  let forward = toForwardVec(ov.forward) || toForwardVec(arenaCfg.forward);
  if (!forward && humanCentroid) {
    const dx = humanCentroid.x - ax;
    const dy = humanCentroid.y - ay;
    if (Math.hypot(dx, dy) > 48) {
      forward = toForwardVec({ x: dx, y: dy });
    }
  }
  if (!forward) forward = { x: 1, y: 0, z: 0 };
  const right = { x: -forward.y, y: forward.x, z: 0 };

  // Lateral wall probing up to 480u at floorZ + 40
  const hwOverride = numOrUndef(ov.halfWidth, ov.half_width, arenaCfg.halfWidth, arenaCfg.half_width);
  let halfWidth;
  if (hwOverride !== undefined) {
    halfWidth = clamp(hwOverride, MIN_HALF_WIDTH, MAX_HALF_WIDTH);
  } else {
    const probeFrom = { x: ax, y: ay, z: floorZ + 40 };
    const trLeft = reze.entities.traceLine(
      probeFrom,
      { x: ax - right.x * PROBE_DISTANCE, y: ay - right.y * PROBE_DISTANCE, z: floorZ + 40 },
      0,
      true
    );
    const trRight = reze.entities.traceLine(
      probeFrom,
      { x: ax + right.x * PROBE_DISTANCE, y: ay + right.y * PROBE_DISTANCE, z: floorZ + 40 },
      0,
      true
    );
    const leftDist =
      trLeft && !trLeft.allSolid && trLeft.fraction < 1.0 ? trLeft.fraction * PROBE_DISTANCE : PROBE_DISTANCE;
    const rightDist =
      trRight && !trRight.allSolid && trRight.fraction < 1.0 ? trRight.fraction * PROBE_DISTANCE : PROBE_DISTANCE;
    halfWidth = Math.max(MIN_HALF_WIDTH, Math.min(MAX_HALF_WIDTH, Math.min(leftDist, rightDist) - 16));
  }

  const sdRaw = numOrUndef(ov.sweepDistance, ov.sweep_distance, arenaCfg.sweepDistance, arenaCfg.sweep_distance, 560);
  const sweepDistance = clamp(sdRaw === undefined ? 560 : sdRaw, 320, 960);

  const emitterOrigin = {
    x: ax - forward.x * (sweepDistance * 0.45),
    y: ay - forward.y * (sweepDistance * 0.45),
    z: floorZ + 40,
  };

  return {
    origin: { x: ax, y: ay, z: az },
    floorZ,
    forward,
    right,
    halfWidth,
    sweepDistance,
    emitterOrigin,
  };
}

// ============================================================================
// HUD / Chat Broadcasting (filtered: skip bots & HLTV, honor per-player HUD toggle)
// ============================================================================

function broadcastDhud(text, color, holdTime = 2.5) {
  for (const p of reze.players.all()) {
    if (!p.connected || p.bot || p.hltv) continue;
    if (!hud.isHudEnabled(p.id)) continue;
    p.dhud(
      { r: color.r, g: color.g, b: color.b, x: -1.0, y: 0.25, holdTime, fadeIn: 0.05, fadeOut: 0.3 },
      text
    );
  }
}

function announcePrompt(text, color) {
  broadcastDhud(text, color, 1.2);
}

// ============================================================================
// Wave Spawning
// ============================================================================

function waveKindFor(w) {
  if (intensity === "cataclysm") {
    return CATACLYSM_CYCLE[w % CATACLYSM_CYCLE.length];
  }
  if ((w + 1) % 3 === 0) return "DOUBLE_STAGGER";
  return w % 2 === 0 ? "LOW" : "HIGH";
}

function telegraphFx(color) {
  if (!arena) return;
  reze.fx.dlight(arena.emitterOrigin, 30, color, 10, 20);
  reze.sound.emitAt(arena.emitterOrigin, sndTelegraph, 0.9, 0.8, 0, 100);
  // Expanding charge-up ring at the emitter while the telegraph runs
  if (sprShockwave > 0) {
    reze.fx.beamCylinder(arena.emitterOrigin, 72, sprShockwave, {
      lifeTenths: 6,
      width: 14,
      noise: 0,
      color,
      brightness: 220,
      speed: 20,
    });
  }
}

// Spawns one beam for a wave and schedules its wave-completion timer.
// The beam is a wall spanning the corridor width (-right*halfWidth .. +right*halfWidth)
// anchored at the emitter, sweeping along forward with velocity = forward * speed.
function launchBeam(waveIdx, subKind, color, delayOffset) {
  if (!arena || !hasLasersApi()) return;
  const speed = intensity === "cataclysm" ? 410 : 340;
  const beamDuration = arena.sweepDistance / speed + 0.15;

  let startA;
  let startB;
  if (subKind === "DIAGONAL") {
    // Tilted across the corridor: floorZ+18 at the left edge -> floorZ+56 at the right edge
    startA = {
      x: arena.emitterOrigin.x - arena.right.x * arena.halfWidth,
      y: arena.emitterOrigin.y - arena.right.y * arena.halfWidth,
      z: arena.floorZ + 18,
    };
    startB = {
      x: arena.emitterOrigin.x + arena.right.x * arena.halfWidth,
      y: arena.emitterOrigin.y + arena.right.y * arena.halfWidth,
      z: arena.floorZ + 56,
    };
  } else {
    const height = subKind === "LOW" ? arena.floorZ + 20 : arena.floorZ + 52;
    startA = {
      x: arena.emitterOrigin.x - arena.right.x * arena.halfWidth,
      y: arena.emitterOrigin.y - arena.right.y * arena.halfWidth,
      z: height,
    };
    startB = {
      x: arena.emitterOrigin.x + arena.right.x * arena.halfWidth,
      y: arena.emitterOrigin.y + arena.right.y * arena.halfWidth,
      z: height,
    };
  }

  const hitZombies = Boolean(cfg.get("lasers.hit_zombies", false));
  // Multi-layer visual spec: outer plasma halo + inner core + optional
  // lightning crackle + endcap glow + shockwave ring + dlight + sparks.
  // Unknown to a pre-merge C++ engine the extra fields are ignored harmlessly.
  const laserId = reze.lasers.spawn({
    startA,
    startB,
    velocity: { x: arena.forward.x * speed, y: arena.forward.y * speed, z: 0 },
    durationSec: beamDuration,
    telegraphSec,
    radius: 6,
    spriteIndex: sprPlasmaHalo || sprLaser,
    width: subKind === "HIGH" ? 28 : subKind === "DIAGONAL" ? 32 : 30,
    noise: 0,
    color,
    brightness: 245,
    endcapModel: SPR_ENDCAP_GLOW,
    endcapScale: intensity === "cataclysm" ? 0.55 : 0.45,
    coreSpriteIndex: sprLaser,
    coreWidth: subKind === "HIGH" ? 6 : 7,
    crackleSpriteIndex: subKind === "DIAGONAL" || intensity === "cataclysm" ? sprLightning : 0,
    crackleWidth: subKind === "DIAGONAL" ? 11 : 9,
    crackleNoise: subKind === "DIAGONAL" ? 14 : 10,
    shockwaveSpriteIndex: sprShockwave,
    enableDlight: true,
    dlightRadius: subKind === "LOW" ? 20 : 22,
    enableSparks: true,
    doubleRailOffsetZ: subKind === "HIGH" ? 14 : 0,
    teamMask: hitZombies ? 3 : 1,
    hitCooldownSec: 0,
    tag: subKind.toLowerCase(),
  });

  if (!waveHitBy.has(waveIdx)) waveHitBy.set(waveIdx, new Set());
  if (laserId !== undefined && laserId !== null) {
    laserWave.set(laserId, waveIdx);
  }
  lastWaveIdx = waveIdx;

  // Ignition snap: pitch-140 alert cue exactly when the telegraph expires
  const snapId = reze.setTimeout(() => {
    activeTimers.delete(snapId);
    if (gauntletActive && arena) {
      reze.sound.emitAt(arena.emitterOrigin, sndAlert, 0.9, 0.8, 0, 140);
    }
  }, telegraphSec * 1000);
  activeTimers.add(snapId);

  // Wave completion: everyone alive, human, in range and NOT hit counts a dodge
  const id = reze.setTimeout(() => {
    activeTimers.delete(id);
    if (!gauntletActive) return;
    wavesCompleted++;
    completeWave(waveIdx);
  }, (telegraphSec + beamDuration) * 1000);
  activeTimers.add(id);
}

function completeWave(waveIdx) {
  if (!arena) return;
  const hitSet = waveHitBy.get(waveIdx);
  const range = arena.sweepDistance + 350;
  for (const p of reze.players.alive()) {
    if (!core.isHuman(p.id)) continue;
    let st = playerStats.get(p.id);
    if (!st) {
      st = { dodged: 0, hits: 0 };
      playerStats.set(p.id, st);
    }
    if (reze.vec.distance(p.origin, arena.origin) > range) continue;
    if (hitSet && hitSet.has(p.id)) continue;
    st.dodged++;
  }
}

function spawnWave(w) {
  const kind = waveKindFor(w);
  wavesSpawned++;
  const def = BEAM_DEFS[kind];
  telegraphFx(def.color);
  announcePrompt(def.prompt, def.color);

  if (kind === "DOUBLE_STAGGER") {
    launchBeam(w, "LOW", def.color, 0);
    const gap = intensity === "cataclysm" ? 0.9 : 1.05;
    // Staggered HIGH double-rail in magenta-red, distinct from the neon-magenta LOW rail
    const highColor = { r: 255, g: 30, b: 140 };
    const id = reze.setTimeout(() => {
      activeTimers.delete(id);
      if (gauntletActive) launchBeam(w, "HIGH", highColor, gap);
    }, gap * 1000);
    activeTimers.add(id);
  } else {
    launchBeam(w, kind, def.color, 0);
  }
}

function scheduleWaves() {
  const cadence = intensity === "cataclysm" ? 2.1 : 2.6;
  const spawnNext = (delayMs) => {
    const id = reze.setTimeout(() => {
      activeTimers.delete(id);
      if (!gauntletActive) return;
      spawnWave(waveCounter++);
      if (reze.server.gameTime + cadence < endsAt) {
        spawnNext(cadence * 1000);
      }
    }, delayMs);
    activeTimers.add(id);
  };
  spawnNext(telegraphSec * 1000);
}

// ============================================================================
// Public Exported API
// ============================================================================

export function isEnabled() {
  return Boolean(cfg.get("lasers.enabled", true));
}

export function isGauntletActive() {
  return gauntletActive;
}

export function getGauntletState() {
  const remaining = gauntletActive ? Math.max(0, endsAt - reze.server.gameTime) : 0;
  return {
    active: gauntletActive,
    intensity,
    label: gauntletActive ? gauntletLabel : "",
    startedAt,
    endsAt,
    remaining,
    wavesSpawned,
    wavesCompleted,
    arena,
    topDodgers: getTopDodgers(),
  };
}

export function getTopDodgers() {
  const out = [];
  for (const [id, st] of playerStats.entries()) {
    const p = reze.players.byId(id);
    out.push({
      id,
      name: p && p.connected && p.name ? p.name : `Player #${id}`,
      dodged: st.dodged,
      hits: st.hits,
    });
  }
  out.sort((a, b) => b.dodged - a.dodged || a.hits - b.hits);
  return out;
}

/**
 * Starts the final-hold gauntlet. Automatic (non-manual) durations are
 * clamped to the 15–25s final-hold window; `opts.manual === true` (admin
 * command) allows [3, 35]s. Returns false when disabled, when the native
 * `reze.lasers` API is missing, or when a gauntlet is already running.
 */
export function startGauntlet(opts = {}) {
  if (!isEnabled()) return false;
  if (!hasLasersApi()) return false;
  if (gauntletActive) return false;

  const o = opts && typeof opts === "object" ? opts : {};
  intensity = o.intensity === "cataclysm" ? "cataclysm" : "normal";

  const cfgKey = intensity === "cataclysm" ? "lasers.duration_cataclysm" : "lasers.duration_normal";
  const defDur = intensity === "cataclysm" ? 22.0 : 18.0;
  const rawDur = numOrUndef(o.durationSec, o.duration, cfg.get(cfgKey, defDur), defDur);
  durationSec = o.manual === true ? clamp(rawDur, 3, 35) : clamp(rawDur, 15, 25);

  const rawTele = numOrUndef(o.telegraphSec, cfg.get("lasers.telegraph_seconds", 0.75), 0.75);
  telegraphSec = Math.max(0.25, rawTele);

  arena = calibrateArena(o.origin ?? null, o.arena ?? null);

  gauntletActive = true;
  gauntletLabel = intensity === "cataclysm" ? "CATACLYSM GAUNTLET" : "FINAL-HOLD GAUNTLET";
  startedAt = reze.server.gameTime;
  endsAt = startedAt + durationSec;
  wavesSpawned = 0;
  wavesCompleted = 0;
  waveCounter = 0;
  lastWaveIdx = -1;
  playerStats.clear();
  waveHitBy.clear();
  laserWave.clear();
  for (const p of reze.players.alive()) {
    if (core.isHuman(p.id)) playerStats.set(p.id, { dodged: 0, hits: 0 });
  }

  const bannerColor = intensity === "cataclysm" ? { r: 255, g: 40, b: 220 } : { r: 255, g: 60, b: 60 };
  broadcastDhud("LASER GAUNTLET ACTIVE! DODGE TO SURVIVE!", bannerColor, 3.0);
  reze.hud.chat(
    0,
    `^4[ReZE]^1 ^3${gauntletLabel}^1 active for ^4${Math.round(durationSec)}s^1 — dodge the beams to survive!`
  );
  reze.sound.emitAt(arena.emitterOrigin, sndAlert, 0.9, 0.8, 0, 100);

  scheduleWaves();

  const endId = reze.setTimeout(() => {
    activeTimers.delete(endId);
    stopGauntlet(true);
  }, durationSec * 1000);
  activeTimers.add(endId);

  reze.server.print(
    `[ReZE Lasers] Gauntlet started: intensity=${intensity} duration=${durationSec.toFixed(1)}s ` +
      `telegraph=${telegraphSec.toFixed(2)}s arena@(${Math.round(arena.origin.x)}, ${Math.round(arena.origin.y)}, ${Math.round(arena.origin.z)}) ` +
      `floorZ=${Math.round(arena.floorZ)} halfWidth=${Math.round(arena.halfWidth)} sweep=${Math.round(arena.sweepDistance)}`
  );
  return true;
}

/**
 * Starts a manual gauntlet centered 220u ahead of the given player, with the
 * sweep corridor running back toward them (forward = -look) so beams arrive
 * immediately for jump/crouch dodge testing. Returns false when the player
 * is missing/disconnected or when startGauntlet refuses (disabled, missing
 * native lasers API, already active).
 */
export function startGauntletAtPlayer(playerId, opts = {}) {
  const p = reze.players.byId(playerId);
  if (!p || !p.connected) return false;

  const yaw = ((Number(p.viewAngles?.y) || 0) * Math.PI) / 180.0;
  const look = { x: Math.cos(yaw), y: Math.sin(yaw), z: 0 };
  const origin = { x: p.origin.x + look.x * 220, y: p.origin.y + look.y * 220, z: p.origin.z };
  const forward = { x: -look.x, y: -look.y, z: 0 };

  return startGauntlet({
    ...opts,
    manual: true,
    origin,
    arena: { ...(opts.arena || {}), origin, forward },
  });
}

/**
 * Stops the gauntlet: cancels every pending timer, clears all native lasers
 * and resets state. On natural completion (`completed = true`) surviving
 * humans with dodges are paid AP/XP and the Top Dodger is broadcast.
 */
export function stopGauntlet(completed = false) {
  for (const id of activeTimers) {
    reze.clearTimer(id);
  }
  activeTimers.clear();

  if (reze.lasers && typeof reze.lasers.clear === "function") {
    reze.lasers.clear();
  }

  const wasActive = gauntletActive;
  gauntletActive = false;
  waveHitBy.clear();
  laserWave.clear();

  if (completed && wasActive) {
    awardDodgers();
    reze.hud.chat(0, `^4[ReZE]^1 ^3${gauntletLabel || "LASER GAUNTLET"}^1 over — the arena is safe again!`);
  }
}

function awardDodgers() {
  const rewardAp = Math.max(0, Math.floor(numOrUndef(cfg.get("lasers.dodge_reward_ap", 10), 10)));
  const rewardXp = Math.max(0, Math.floor(numOrUndef(cfg.get("lasers.dodge_reward_xp", 25), 25)));

  for (const p of reze.players.alive()) {
    if (!core.isHuman(p.id)) continue;
    const st = playerStats.get(p.id);
    if (!st || st.dodged <= 0) continue;
    if (rewardAp > 0) econ.addCredits(p.id, rewardAp, "api", true);
    if (rewardXp > 0) econ.addXp(p.id, rewardXp, "laser_dodge");
  }

  const top = getTopDodgers().filter((t) => t.dodged > 0);
  if (top.length > 0) {
    const t = top[0];
    reze.hud.chat(
      0,
      `^4[ReZE]^1 Top Dodger: ^3${t.name}^1 — dodged ^4${t.dodged}^1 laser${t.dodged === 1 ? "" : "s"} (${t.hits} hit${t.hits === 1 ? "" : "s"})!`
    );
    broadcastDhud(`TOP DODGER: ${t.name} (${t.dodged} dodges)`, { r: 255, g: 215, b: 40 }, 3.0);
  }
}

// ============================================================================
// laser_hit Event Handler (native reze.lasers event, merged concurrently)
// ============================================================================

function onLaserHit(ev) {
  if (!gauntletActive || !ev) return;
  const p = ev.player;
  if (!p || !p.connected || !p.alive) return;

  const hitZombies = Boolean(cfg.get("lasers.hit_zombies", false));
  if (!hitZombies && !core.isHuman(p.id)) return;

  // Record the hit and tag the wave so wave-completion doesn't count a dodge
  let st = playerStats.get(p.id);
  if (!st) {
    st = { dodged: 0, hits: 0 };
    playerStats.set(p.id, st);
  }
  st.hits++;
  const waveIdx = laserWave.has(ev.laserId) ? laserWave.get(ev.laserId) : lastWaveIdx;
  if (waveIdx >= 0) {
    if (!waveHitBy.has(waveIdx)) waveHitBy.set(waveIdx, new Set());
    waveHitBy.get(waveIdx).add(p.id);
  }

  const dmg =
    intensity === "cataclysm"
      ? numOrUndef(cfg.get("lasers.damage_cataclysm", 75), 75)
      : numOrUndef(cfg.get("lasers.damage_normal", 45), 45);

  if (p.health <= dmg) {
    p.kill(false);
    reze.hud.deathMessage(0, p.id, false, "laser");
  } else {
    p.health = Math.max(1, p.health - dmg);
  }

  // Knockback along the beam's normalized velocity with a slight upward lift
  let vel = ev.velocity;
  let vlen = vel ? reze.vec.length(vel) : 0;
  if (!vlen || !Number.isFinite(vlen) || vlen < 1e-6) {
    vel = { x: 0, y: 0, z: 1 };
  } else {
    vel = reze.vec.normalize(vel);
  }
  const kbPower = numOrUndef(cfg.get("lasers.knockback", 260), 260);
  p.applyKnockback({ x: vel.x * kbPower, y: vel.y * kbPower, z: 120 }, 0, 900, 420);

  if (!p.bot && !p.hltv) {
    p.screenFade({ duration: 0.25, hold: 0.05, flags: 0, r: 220, g: 20, b: 20, alpha: 110 });
  }
  if (typeof p.screenShake === "function") {
    p.screenShake({ amplitude: 6, duration: 0.35, frequency: 45 });
  }

  const hitPos = ev.hitPos || p.origin;
  reze.fx.sparks(hitPos);
  reze.sound.emitAt(hitPos, sndSpark, 0.8, 0.8, 0, 100);
}

// ============================================================================
// Commands
// ============================================================================

function cmdStart(actorId, args) {
  if (actorId > 0 && !admin.isAdmin(actorId)) {
    outPrint(actorId, "[ReZE Lasers] You do not have access to this command.");
    return;
  }
  // Accept both argument orders: `reze_laser_start 18 cataclysm` and `reze_laser_start cataclysm 18`
  let intensityArg = "normal";
  let durArg = NaN;
  for (const raw of args) {
    const a = String(raw || "").toLowerCase();
    if (a === "cataclysm" || a === "normal") {
      intensityArg = a;
    } else if (a !== "" && Number.isFinite(Number(a))) {
      durArg = Number(a);
    }
  }
  const ok = startGauntlet({
    intensity: intensityArg === "cataclysm" ? "cataclysm" : "normal",
    manual: true,
    durationSec: Number.isFinite(durArg) ? durArg : undefined,
  });
  if (ok) {
    const msg = `[ReZE Lasers] Gauntlet started (${intensityArg === "cataclysm" ? "cataclysm" : "normal"}).`;
    outPrint(actorId, msg);
    reze.hud.chat(0, `^4[ReZE]^1 Admin started the ^3LASER GAUNTLET^1!`);
  } else {
    outPrint(
      actorId,
      "[ReZE Lasers] Could not start (disabled, native lasers API missing, or already active)."
    );
  }
}

function cmdStartHere(actorId, args) {
  if (actorId === 0) {
    outPrint(0, "[ReZE Lasers] reze_laser_here must be run by an in-game admin.");
    return;
  }
  if (!admin.isAdmin(actorId)) {
    outPrint(actorId, "[ReZE Lasers] You do not have access to this command.");
    return;
  }
  // Accept both argument orders: `reze_laser_here 18 cataclysm` and
  // `reze_laser_here cataclysm 18`; a literal "here" token is ignored.
  let intensityArg = "normal";
  let durArg = NaN;
  for (const raw of args) {
    const a = String(raw || "").toLowerCase();
    if (a === "here") continue;
    if (a === "cataclysm" || a === "normal") {
      intensityArg = a;
    } else if (a !== "" && Number.isFinite(Number(a))) {
      durArg = Number(a);
    }
  }
  const ok = startGauntletAtPlayer(actorId, {
    intensity: intensityArg === "cataclysm" ? "cataclysm" : "normal",
    durationSec: Number.isFinite(durArg) ? durArg : undefined,
  });
  if (ok) {
    const msg = `[ReZE Lasers] Gauntlet started here (${intensityArg === "cataclysm" ? "cataclysm" : "normal"}) at your position.`;
    outPrint(actorId, msg);
    reze.hud.chat(0, `^4[ReZE]^1 Admin started the ^3LASER GAUNTLET^1 at their position!`);
  } else {
    outPrint(
      actorId,
      "[ReZE Lasers] Could not start here (disabled, native lasers API missing, already active, or you are not connected)."
    );
  }
}

function cmdStop(actorId) {
  if (actorId > 0 && !admin.isAdmin(actorId)) {
    outPrint(actorId, "[ReZE Lasers] You do not have access to this command.");
    return;
  }
  if (!gauntletActive) {
    outPrint(actorId, "[ReZE Lasers] No gauntlet is currently active.");
    return;
  }
  stopGauntlet(false);
  outPrint(actorId, "[ReZE Lasers] Gauntlet stopped.");
  reze.hud.chat(0, `^4[ReZE]^1 The ^3LASER GAUNTLET^1 was stopped by an admin.`);
}

function printStatus(actorId) {
  const s = getGauntletState();
  const lines = [];
  lines.push("===== Laser Gauntlet Status =====");
  lines.push(`Enabled: ${isEnabled()} | Native lasers API: ${hasLasersApi() ? "yes" : "no"}`);
  lines.push(
    `Active: ${s.active} | Intensity: ${s.intensity || "-"} | Label: ${s.label || "-"}`
  );
  if (s.active) {
    lines.push(
      `Time: ${s.remaining.toFixed(1)}s remaining (started ${s.startedAt.toFixed(1)}, ends ${s.endsAt.toFixed(1)})`
    );
  }
  lines.push(`Waves: spawned=${s.wavesSpawned} completed=${s.wavesCompleted}`);
  if (s.arena) {
    lines.push(
      `Arena: origin=(${Math.round(s.arena.origin.x)}, ${Math.round(s.arena.origin.y)}, ${Math.round(s.arena.origin.z)}) ` +
        `floorZ=${Math.round(s.arena.floorZ)} halfWidth=${Math.round(s.arena.halfWidth)} sweep=${Math.round(s.arena.sweepDistance)}`
    );
  }
  lines.push(`Stage: ${director.getStage()} (${director.getStageName()})`);
  const top = s.topDodgers.slice(0, 5);
  if (top.length > 0) {
    lines.push("Top Dodgers:");
    for (const t of top) {
      lines.push(`  ${t.name}: dodged=${t.dodged} hits=${t.hits}`);
    }
  }
  lines.push("================================");
  for (const line of lines) outPrint(actorId, line);

  if (actorId > 0) {
    const p = reze.players.byId(actorId);
    if (p && p.connected) {
      p.chat(
        s.active
          ? `^4[ReZE]^1 Laser gauntlet: ^3ACTIVE^1 (${s.intensity}, ${s.remaining.toFixed(0)}s left, waves ${s.wavesCompleted}/${s.wavesSpawned}).`
          : `^4[ReZE]^1 Laser gauntlet: ^3inactive^1.`
      );
    }
  }
}

function handleChatLasers(id, args) {
  const sub = String(args[0] || "status").toLowerCase();
  if (admin.isAdmin(id)) {
    if (sub === "start" || sub === "cataclysm" || sub === "normal") {
      cmdStart(id, sub === "start" ? args.slice(1) : [sub, ...args.slice(1)]);
    } else if (sub === "here") {
      cmdStartHere(id, args.slice(1));
    } else if (sub === "stop") {
      cmdStop(id);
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

export function initLasers() {
  if (initialized) return;
  initialized = true;

  precacheAssets();

  reze.on("map_start", () => {
    precacheAssets();
  });

  // Clean stop on round end / map change / hot-reload (no rewards paid)
  core.on("round_end", () => {
    stopGauntlet(false);
  });
  reze.on("map_end", () => {
    stopGauntlet(false);
  });
  reze.on("before_reload", () => {
    stopGauntlet(false);
  });

  // Native laser hit event (guarded: only meaningful once reze.lasers lands)
  reze.on("laser_hit", (ev) => {
    onLaserHit(ev);
  });

  // Server / RCON console commands
  reze.registerCommand("reze_laser_start", (args) => cmdStart(0, args));
  reze.registerCommand("reze_laser_stop", () => cmdStop(0));
  reze.registerCommand("reze_laser_status", () => printStatus(0));
  reze.registerCommand("reze_laser_here", () => cmdStartHere(0, []));

  // In-game client commands + /lasers chat
  reze.on("client_command", (ev) => {
    const p = ev.player;
    if (!p || !p.connected || p.bot) return;

    const cmd = String(ev.command || "").toLowerCase();
    if (cmd === "reze_laser_start") {
      ev.cancel();
      cmdStart(p.id, tokenizeArgs(ev.args));
      return;
    }
    if (cmd === "reze_laser_stop") {
      ev.cancel();
      cmdStop(p.id);
      return;
    }
    if (cmd === "reze_laser_status") {
      ev.cancel();
      printStatus(p.id);
      return;
    }
    if (cmd === "reze_laser_here") {
      ev.cancel();
      cmdStartHere(p.id, tokenizeArgs(ev.args));
      return;
    }

    if (cmd === "say" || cmd === "say_team") {
      const text = stripQuotes(ev.args || "").toLowerCase();
      if (text === "/lasers" || text === "!lasers") {
        ev.cancel();
        handleChatLasers(p.id, []);
      } else if (text.startsWith("/lasers ") || text.startsWith("!lasers ")) {
        ev.cancel();
        handleChatLasers(p.id, text.slice(7).trim().split(/\s+/));
      }
    }
  });
}

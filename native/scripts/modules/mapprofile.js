/**
 * ReZE Native — Zero-Config Map Profiler (`modules/mapprofile.js`) — CONTRACT SCAFFOLD
 *
 * Analyzes the native C++ BSP v30 entity graph (`reze.bsp.getMapData()`) at map
 * start and produces a `MapProfile` so ANY ZE map
 * works with zero hand-written JSON: stages/defend timers/escape detection from
 * the objective graph, escape zones from brush bounds, boss candidates from
 * func_breakable health, spawn inventory, teleport pairs, and balance hints.
 *
 * Precedence: `configs/reze/maps/<map>.json` rules ALWAYS override profile-derived
 * rules; the profile is the zero-config fallback. Disable via core.json:
 * `"map_profiler": { "enabled": false }`.
 *
 * PINNED EXPORT CONTRACT (other modules import these exact signatures):
 *   buildProfile(mapName?)      -> MapProfile | null   (pure analysis, no caching)
 *   ensureProfile()             -> MapProfile | null   (cached or built on demand)
 *   profileCurrentMap(force?)   -> MapProfile | null   (build + cache in reze.state
 *                                                        + persist via reze.storage)
 *   getProfile()                -> MapProfile | null   (cached only, never builds)
 *   toTriggerRules(profile)     -> ProfileTriggerRule[]
 *   toBossRules(profile)        -> ProfileBossRule[]
 *   toEscapeZones(profile)      -> MapProfileEscapeZone[]
 *   getBalance(profile)         -> MapProfileBalance
 *   isEnabled()                 -> boolean             (cfg "map_profiler.enabled")
 *   initMapProfiler()           -> void                (registers map_start /
 *                                                        after_reload handlers)
 */
import { createSubscriptions } from "../core/lifecycle.js";
import * as reze from "reze";
import * as cfg from "../core/config.js";

const SCHEMA_VERSION = 1;
const STORAGE_NAMESPACE = "maps";

let cachedProfile = null;
let initialized = false;

const HUMAN_SPAWN_CLASSES = new Set([
  "info_player_start",
  "info_player_deathmatch",
  "info_player_counterterrorist",
  "info_player_terrorist",
]);

const ESCAPE_BRUSH_PAD = 16; // units added around escape-stage brush bounds
const ESCAPE_FALLBACK_RADIUS_XY = 128; // centroid box when the stage has no brush bounds
const ESCAPE_FALLBACK_RADIUS_Z = 64;
const BOSS_MIN_HEALTH = 3000; // func_breakable at/above this HP is a boss candidate
const BOSS_NAME_RE = /boss/i;

/** Return whether zero-config map profiling is enabled. */
export function isEnabled() {
  return Boolean(cfg.get("map_profiler.enabled", true));
}

function currentMapName() {
  return String(reze.server.mapName || "").toLowerCase();
}

function cloneVec(v) {
  return v ? { x: v.x, y: v.y, z: v.z } : { x: 0, y: 0, z: 0 };
}

function isProfileForMap(p, map) {
  return Boolean(
    p && typeof p === "object" && p.mapName === map && p.schemaVersion === SCHEMA_VERSION
  );
}

/**
 * Pure analysis of `reze.bsp.getMapData()` into a MapProfile. No caching, no I/O.
 * Returns null when the BSP data is missing or invalid.
 */
export function buildProfile(mapName) {
  const data = reze.bsp.getMapData();
  if (!data || !data.valid) return null;

  const map = String(mapName || reze.server.mapName || "").toLowerCase();
  const entities = Array.isArray(data.entities) ? data.entities : [];
  const objectives = Array.isArray(data.objectives) ? data.objectives : [];

  const entityByBspIndex = new Map();
  for (const ent of entities) {
    entityByBspIndex.set(ent.bspIndex, ent);
  }

  // Stages from the BSP objective graph, ordered; brush bounds looked up per bspIndex
  const stages = objectives
    .slice()
    .sort((a, b) => (Number(a.order) || 0) - (Number(b.order) || 0))
    .map((obj) => {
      const ent = entityByBspIndex.get(obj.bspIndex) || null;
      const hasBrushBounds = Boolean(ent && ent.hasBrushBounds);
      const ox = Number(ent?.origin?.x) || 0;
      const oy = Number(ent?.origin?.y) || 0;
      const oz = Number(ent?.origin?.z) || 0;
      return {
        order: Number(obj.order) || 0,
        targetname: String(obj.targetname || ""),
        classname: String(obj.classname || ""),
        label: String(obj.label || obj.targetname || ""),
        position: cloneVec(obj.position),
        defendSeconds: Number(obj.defendSeconds) || 0,
        isEscape: Boolean(obj.isEscape),
        hasBrushBounds,
        mins: hasBrushBounds ? { x: ent.mins.x + ox, y: ent.mins.y + oy, z: ent.mins.z + oz } : null,
        maxs: hasBrushBounds ? { x: ent.maxs.x + ox, y: ent.maxs.y + oy, z: ent.maxs.z + oz } : null,
      };
    });

  // Breakables with health; high-HP or boss-named ones become boss candidates
  const breakables = [];
  for (const ent of entities) {
    if (ent.classname !== "func_breakable") continue;
    const health = Number(ent.health) || 0;
    if (health <= 0) continue;
    const targetname = String(ent.targetname || "");
    const message = String(ent.message || "");
    breakables.push({
      bspIndex: ent.bspIndex,
      targetname,
      health,
      centroid: cloneVec(ent.centroid),
      isBossCandidate: (health >= BOSS_MIN_HEALTH && targetname.length > 0) || BOSS_NAME_RE.test(`${targetname} ${message}`),
    });
  }

  // Teleport pairs (trigger_teleport -> its target)
  const teleports = [];
  for (const ent of entities) {
    if (ent.classname !== "trigger_teleport") continue;
    const target = String(ent.target || "");
    teleports.push({
      targetname: String(ent.targetname || ""),
      target,
      destinationName: target || "",
    });
  }

  // Spawn inventory: human spawn points vs zombie spawn points
  const human = [];
  const zombie = [];
  for (const ent of entities) {
    const cls = String(ent.classname || "");
    if (HUMAN_SPAWN_CLASSES.has(cls)) {
      human.push(cloneVec(ent.origin));
    } else if (cls.includes("zombie") && cls.includes("spawn")) {
      zombie.push(cloneVec(ent.origin));
    }
  }
  const spawns = { human, zombie, count: human.length + zombie.length };

  // Escape zones: brush bounds padded, or a centroid box when bounds are missing
  const escapeZones = [];
  for (const stage of stages) {
    if (!stage.isEscape || stage.defendSeconds > 0) continue;
    let mins;
    let maxs;
    if (stage.hasBrushBounds && stage.mins && stage.maxs) {
      mins = {
        x: stage.mins.x - ESCAPE_BRUSH_PAD,
        y: stage.mins.y - ESCAPE_BRUSH_PAD,
        z: stage.mins.z - ESCAPE_BRUSH_PAD,
      };
      maxs = {
        x: stage.maxs.x + ESCAPE_BRUSH_PAD,
        y: stage.maxs.y + ESCAPE_BRUSH_PAD,
        z: stage.maxs.z + ESCAPE_BRUSH_PAD,
      };
    } else {
      const p = stage.position;
      mins = {
        x: p.x - ESCAPE_FALLBACK_RADIUS_XY,
        y: p.y - ESCAPE_FALLBACK_RADIUS_XY,
        z: p.z - ESCAPE_FALLBACK_RADIUS_Z,
      };
      maxs = {
        x: p.x + ESCAPE_FALLBACK_RADIUS_XY,
        y: p.y + ESCAPE_FALLBACK_RADIUS_XY,
        z: p.z + ESCAPE_FALLBACK_RADIUS_Z,
      };
    }
    escapeZones.push({ label: stage.label, mins, maxs });
  }

  // Balance hints
  const stageCount = stages.length;
  const escapeCount = stages.reduce((n, s) => n + (s.isEscape ? 1 : 0), 0);
  const totalDefendSeconds = stages.reduce((sum, s) => sum + (Number(s.defendSeconds) || 0), 0);
  const totalBreakableHp = breakables.reduce((sum, b) => sum + b.health, 0);
  const hasBossCandidate = breakables.some((b) => b.isBossCandidate);

  // Map diameter: max pairwise distance among stage positions + human-spawn centroid
  const points = stages.map((s) => s.position);
  if (human.length > 0) {
    points.push({
      x: human.reduce((sum, v) => sum + v.x, 0) / human.length,
      y: human.reduce((sum, v) => sum + v.y, 0) / human.length,
      z: human.reduce((sum, v) => sum + v.z, 0) / human.length,
    });
  }
  let mapDiameter = 0; // stays 0 with fewer than 2 points
  for (let i = 0; i < points.length; i++) {
    for (let j = i + 1; j < points.length; j++) {
      const d = reze.vec.distance(points[i], points[j]);
      if (d > mapDiameter) mapDiameter = d;
    }
  }

  let winCondition;
  if (escapeCount > 0 && hasBossCandidate) winCondition = "mixed";
  else if (escapeCount > 0) winCondition = "escape";
  else if (hasBossCandidate) winCondition = "boss";
  else if (totalDefendSeconds > 0) winCondition = "defend";
  else winCondition = "unknown";

  const difficultyScore = Math.round(
    stageCount * 10 +
      totalDefendSeconds / 6 +
      escapeCount * 15 +
      Math.min(50, totalBreakableHp / 1000) +
      Math.max(0, mapDiameter / 200)
  );

  const balance = {
    winCondition,
    totalDefendSeconds,
    stageCount,
    escapeCount,
    mapDiameter,
    spawnCount: spawns.count,
    totalBreakableHp,
    difficultyScore,
  };

  let worldspawn = {};
  for (const ent of entities) {
    if (ent.classname === "worldspawn") {
      worldspawn = { ...(ent.props || {}) };
      break;
    }
  }

  return {
    schemaVersion: SCHEMA_VERSION,
    mapName: map,
    valid: true,
    bspVersion: data.bspVersion,
    parseTimeMs: data.parseTimeMs,
    entityCount: entities.length,
    generatedAtMs: reze.perf.nowMs(),
    stages,
    breakables,
    teleports,
    spawns,
    escapeZones,
    balance,
    worldspawn,
  };
}

/**
 * Cached profile for the current map if present; otherwise reze.state
 * ("mapprofile"), then reze.storage ("maps"/<map>), then a fresh build.
 * Any hit is cached. Returns null when disabled or the BSP data is invalid.
 */
export function ensureProfile() {
  if (!isEnabled()) return null;
  const map = currentMapName();
  if (cachedProfile && cachedProfile.mapName === map) return cachedProfile;

  const fromState = reze.state.get("mapprofile");
  if (isProfileForMap(fromState, map)) {
    cachedProfile = fromState;
    return cachedProfile;
  }

  const fromStorage = reze.storage.load(STORAGE_NAMESPACE, map);
  if (isProfileForMap(fromStorage, map)) {
    cachedProfile = fromStorage;
    return cachedProfile;
  }

  const built = buildProfile(map);
  if (built) cachedProfile = built;
  return built;
}

/**
 * Build (or return cached) profile for the current map, persist it to
 * reze.state + reze.storage, and print a one-line summary. With force=true
 * the profile is rebuilt even if a cached one matches the current map.
 */
export function profileCurrentMap(force = false) {
  if (!isEnabled()) return null;
  const map = currentMapName();
  if (!force && cachedProfile && cachedProfile.mapName === map) {
    // ensureProfile() may have built + cached this profile during the boot
    // banner without persisting; save it once here (no second BSP rebuild).
    if (!isProfileForMap(reze.state.get("mapprofile"), map)) {
      reze.state.set("mapprofile", cachedProfile);
      reze.storage.save(STORAGE_NAMESPACE, cachedProfile.mapName, cachedProfile);
    }
    return cachedProfile;
  }

  const profile = buildProfile(map);
  if (!profile) return null;

  cachedProfile = profile;
  reze.state.set("mapprofile", profile);
  reze.storage.save(STORAGE_NAMESPACE, profile.mapName, profile);

  const b = profile.balance;
  const bossCount = profile.breakables.reduce((n, x) => n + (x.isBossCandidate ? 1 : 0), 0);
  reze.server.print(
    `[ReZE-JS] Map profile: ${profile.mapName} win=${b.winCondition} stages=${b.stageCount} ` +
      `escape=${b.escapeCount} defend=${Math.round(b.totalDefendSeconds)}s ` +
      `diameter=${Math.round(b.mapDiameter)}u spawns=${b.spawnCount} bosses=${bossCount} ` +
      `difficulty=${b.difficultyScore} (bsp parse ${profile.parseTimeMs.toFixed(2)}ms)`
  );
  return profile;
}

/** Cached profile only — never builds, never reads storage. */
export function getProfile() {
  return cachedProfile;
}

/**
 * One director-compatible trigger rule per objective targetname.
 * NOTE: `stage` is always 0 — stage flow is opt-in and owner-defined only
 * (map JSON `director.triggers.rules[].stage`); the profile never auto-numbers
 * stages, because BSP objective order is not a meaningful stage sequence.
 */
export function toTriggerRules(profile) {
  if (!profile || !Array.isArray(profile.stages)) return [];
  return profile.stages
    .map((s) => ({
      targetname: String(s.targetname || "").toLowerCase(),
      label: s.label || s.targetname || "OBJECTIVE",
      defendSeconds: s.defendSeconds || 0,
      stage: 0,
      stageName: "",
      isEscape: Boolean(s.isEscape && !(s.defendSeconds > 0)),
      oncePerRound: false,
      cooldown: 4.0,
      reward: 0,
      source: "bsp",
    }))
    .filter((r) => r.targetname);
}

/** Boss rules from breakables flagged as boss candidates. */
export function toBossRules(profile) {
  if (!profile || !Array.isArray(profile.breakables)) return [];
  return profile.breakables
    .filter((b) => b.isBossCandidate && b.targetname)
    .map((b) => ({
      targetname: String(b.targetname || "").toLowerCase(),
      name: b.targetname || "BOSS",
      baseHp: b.health,
      hpPerHuman: 500,
      source: "bsp",
    }));
}

/** Deep clone of the profile's escape zones. */
export function toEscapeZones(profile) {
  if (!profile || !Array.isArray(profile.escapeZones)) return [];
  return profile.escapeZones.map((z) => ({
    label: z.label,
    mins: cloneVec(z.mins),
    maxs: cloneVec(z.maxs),
  }));
}

/** Balance hints computed by buildProfile, or null. */
export function getBalance(profile) {
  return profile && profile.balance ? profile.balance : null;
}

const { track, drain } = createSubscriptions();

export function cleanupMapProfiler() {
  drain();
  initialized = false;
  cachedProfile = null;
}

/** Registers map_start / after_reload handlers that (re)profile the map. */
export function initMapProfiler() {
  if (initialized) return;
  drain();
  initialized = true;
  track(reze.on("map_start", () => {
    // force=true: rebuild from the live BSP graph instead of reusing a stale
    // cached reze.state/reze.storage profile (updated BSPs / Stripper patches).
    if (isEnabled()) profileCurrentMap(true);
  }));
  track(reze.on("after_reload", () => {
    if (isEnabled()) profileCurrentMap();
  }));
}

export { SCHEMA_VERSION, STORAGE_NAMESPACE };

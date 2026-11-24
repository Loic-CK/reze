/**
 * ReZE Native v2 — Zero-Config Map Profiler (`modules/mapprofile.js`) — CONTRACT SCAFFOLD
 *
 * Analyzes the native C++ BSP v30 entity graph (`reze.bsp.getMapData()`) at map
 * start and produces a `MapProfile` (see `types/mapprofile.d.ts`) so ANY ZE map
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
 *
 * TODO(implementation): replace stub bodies below. Stubs are safe: they return
 * empty-but-valid structures so the server boots even before implementation lands.
 */
import * as reze from "reze";
import * as cfg from "../core/config.js";

const SCHEMA_VERSION = 1;
const STORAGE_NAMESPACE = "maps";

let cachedProfile = null;
let initialized = false;

export function isEnabled() {
  return Boolean(cfg.get("map_profiler.enabled", true));
}

// TODO: implement — pure analysis of reze.bsp.getMapData() into a MapProfile.
export function buildProfile(_mapName) {
  return null;
}

// TODO: implement — return cached profile (reze.state "mapprofile" / storage), else build.
export function ensureProfile() {
  return cachedProfile;
}

// TODO: implement — build for reze.server.mapName, cache in reze.state, persist with
// reze.storage.save(STORAGE_NAMESPACE, mapName, profile), print one-line summary.
export function profileCurrentMap(_force = false) {
  return cachedProfile;
}

// TODO: implement — cached only.
export function getProfile() {
  return cachedProfile;
}

// TODO: implement — one ProfileTriggerRule per stage targetname.
export function toTriggerRules(_profile) {
  return [];
}

// TODO: implement — boss rules from breakables flagged isBossCandidate.
export function toBossRules(_profile) {
  return [];
}

// TODO: implement — escape zones from escape stages (brush bounds or centroid box).
export function toEscapeZones(_profile) {
  return [];
}

// TODO: implement — profile.balance (already computed by buildProfile).
export function getBalance(profile) {
  return profile && profile.balance ? profile.balance : null;
}

// TODO: implement — registers reze.on("map_start") -> profileCurrentMap() and
// reze.on("after_reload") -> re-profile if map changed; respects isEnabled().
export function initMapProfiler() {
  initialized = true;
}

export { SCHEMA_VERSION, STORAGE_NAMESPACE };

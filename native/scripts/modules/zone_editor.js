/**
 * ReZE Native — Reusable 3D Zone Studio Core (`modules/zone_editor.js`)
 *
 * Type-agnostic in-game zone editor: adapters (e.g. `addons/lasers.js`)
 * register themselves via `registerZoneType(typeKey, adapter)` and the studio
 * provides persistence, editor sessions (noclip + damage/infect protection),
 * two-point placement, fine-tuning, live 10 Hz private 3D wireframes + HUD,
 * paginated menus, test-fire preview and JSON export.
 *
 * ZERO CIRCULAR IMPORTS: this file imports ONLY `reze`, `../core/engine.js`
 * and `./admin.js` (for the admin gate). It NEVER imports `addons/lasers.js` —
 * the dependency points the other way: `addons/lasers.js` imports this module
 * and calls `registerZoneType("laser", adapter)` inside `initLasers()`.
 *
 * Exported API:
 *   registerZoneType(typeKey, adapter)
 *   getRegisteredZoneTypes()
 *   loadZones(typeKey, mapName) / saveZones(typeKey, zones, mapName) / clearZones(typeKey, mapName)
 *   isEditing(playerId) / getEditorSession(playerId)
 *   enterEditor(playerId, typeKey) / exitEditor(playerId)
 *   setDraftEmitter(playerId, pos) / setDraftEndAndBuild(playerId, pos)
 *   nudgeSelectedZone(playerId, field, delta) / selectZone(playerId, zoneId) / deleteZone(playerId, zoneId)
 *   getAimOrFeetPos(playerId) / runCustomAction(playerId, actionId, explicitPos)
 *   exportZonesJson(typeKey, mapName)
 *   encodeBspSource(bspEnt) / formatBspSource(bspKey) / matchesBspSource(bspKey, liveEnt)
 *   resolveBspSourceInfo(bspKey)
 *   findAimedOrNearbyBspEntity(playerId) / bindAimedBspSource(playerId, explicitBspEnt)
 *   initZoneEditor()
 */

import * as reze from "reze";
import * as core from "../core/engine.js";
import * as admin from "./admin.js";

// ============================================================================
// Constants & Module State
// ============================================================================

const MOVETYPE_WALK = 3;
const MOVETYPE_NOCLIP = 8;
const SPR_WIREFRAME = "sprites/laserbeam.spr";

const MENU_PAGE_SIZE = 7;
const YAW_SNAP_STEPS = [0, 45, 90];
const TRIGGER_BSP_CLASSES = new Set([
  "func_button",
  "func_rot_button",
  "momentary_rot_button",
  "func_breakable",
  "trigger_once",
  "trigger_multiple",
  "func_door",
  "func_door_rotating",
]);
const EXPORT_CHUNK_CHARS = 220;
const MAX_BEAMS_PER_TICK = 20; // max wireframe beams emitted per 10 Hz render tick
const MAX_LIVE_SEGMENTS = 80; // max wireframe segments kept alive across all time slices

let initialized = false;
let sprWireframe = 0;
const adapters = new Map(); // typeKey -> adapter
const sessions = new Map(); // playerId -> session
let tickCounter = 0;
const previewTimers = new Set(); // reze.setTimeout IDs for test previews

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

function fmtPos(v) {
  if (!v) return "(?, ?, ?)";
  return `(${Math.round(v.x)}, ${Math.round(v.y)}, ${Math.round(v.z)})`;
}

function sameZoneId(a, b) {
  return String(a) === String(b);
}

function getAdapter(typeKey) {
  return adapters.get(String(typeKey || "").trim().toLowerCase()) || null;
}

function resolveMap(mapName) {
  return String(mapName || reze.server.mapName || "").trim();
}

function selectedZoneOf(session) {
  if (!session) return null;
  return session.zones.find((z) => sameZoneId(z.id, session.selectedZoneId)) || null;
}

// ============================================================================
// Universal BSP Source Helpers (named targetname OR @ent: encoded unnamed brush)
// ============================================================================

/**
 * World-space center of a LIVE entity from origin + mins/maxs. For BSP brush
 * entities origin is often (0,0,0) while mins/maxs already hold world coords,
 * so origin + (mins+maxs)/2 resolves the real brush center.
 */
function liveEntityCenter(ent) {
  const o = (ent && ent.origin) || { x: 0, y: 0, z: 0 };
  const mn = (ent && ent.mins) || { x: 0, y: 0, z: 0 };
  const mx = (ent && ent.maxs) || { x: 0, y: 0, z: 0 };
  return {
    x: (o.x || 0) + ((mn.x || 0) + (mx.x || 0)) * 0.5,
    y: (o.y || 0) + ((mn.y || 0) + (mx.y || 0)) * 0.5,
    z: (o.z || 0) + ((mn.z || 0) + (mx.z || 0)) * 0.5,
  };
}

/** Reference position of a BSP entity: brush centroid when bounds exist, else origin. */
function bspEntityPos(e) {
  if (!e) return null;
  return e.hasBrushBounds && e.centroid ? e.centroid : e.origin;
}

/**
 * Encodes a BSP entity as a stable zone `bspTargetname` key. Named entities
 * keep their plain targetname (backwards compatible); unnamed brush entities
 * are encoded as `@ent:<classname>:<x,y,z>:<target|unnamed>` so they can be
 * re-resolved by position later.
 */
export function encodeBspSource(bspEnt) {
  if (!bspEnt || typeof bspEnt !== "object") return "";
  const cls = String(bspEnt.classname || "").toLowerCase();
  const tn = String(bspEnt.targetname || "").trim();
  if (tn) return tn;
  const tgt = String(bspEnt.target || "").trim();
  const pos = bspEntityPos(bspEnt) || { x: 0, y: 0, z: 0 };
  return `@ent:${cls}:${Math.round(pos.x)},${Math.round(pos.y)},${Math.round(pos.z)}:${tgt || "unnamed"}`;
}

/** Human-readable label for a `bspTargetname` key (quoted name or @ent summary). */
export function formatBspSource(bspKey) {
  const k = String(bspKey || "").trim();
  if (!k) return "(none)";
  if (!k.startsWith("@ent:")) return `"${k}"`;
  const parts = k.slice(5).split(":");
  const cls = parts[0] || "entity";
  const coords = parts[1] || "0,0,0";
  const label = parts.slice(2).join(":") || "unnamed";
  return label !== "unnamed" ? `${cls} -> "${label}" @(${coords})` : `${cls} @(${coords})`;
}

/**
 * Returns true when a live entity matches a stored BSP source key — either a
 * plain targetname, or an `@ent:` key by classname + center distance (<=96u),
 * with a looser target/targetname label match up to 192u.
 */
export function matchesBspSource(bspKey, liveEnt) {
  if (!bspKey || !liveEnt) return false;
  const k = String(bspKey).trim();
  if (k.startsWith("@ent:")) {
    const parts = k.slice(5).split(":");
    const cls = (parts[0] || "").toLowerCase();
    const xyz = (parts[1] || "").split(",").map(Number);
    const label = parts.slice(2).join(":");
    if (cls && String(liveEnt.classname || "").toLowerCase() !== cls) return false;
    if (xyz.length < 3 || !xyz.slice(0, 3).every((n) => Number.isFinite(n))) return false;
    const [px, py, pz] = xyz;
    const center = liveEntityCenter(liveEnt);
    const d = Math.hypot(center.x - px, center.y - py, center.z - pz);
    if (d <= 96) return true;
    if (label && label !== "unnamed" && d <= 192) {
      const want = label.toLowerCase();
      if (String(liveEnt.target || "").trim().toLowerCase() === want) return true;
      if (String(liveEnt.targetname || "").trim().toLowerCase() === want) return true;
    }
    return false;
  }
  return String(liveEnt.targetname || "").trim().toLowerCase() === k.toLowerCase();
}

/**
 * Resolves a stored `bspTargetname` key back to its BSP entity on the current
 * map. Returns `{ key, label, classname, position, mins, maxs, hasBrushBounds }`
 * or null when no entity matches.
 */
export function resolveBspSourceInfo(bspKey) {
  const k = String(bspKey || "").trim();
  if (!k) return null;
  const ents = typeof reze.bsp.getEntities === "function" ? reze.bsp.getEntities() : [];
  let match = null;
  if (k.startsWith("@ent:")) {
    const parts = k.slice(5).split(":");
    const cls = (parts[0] || "").toLowerCase();
    const xyz = (parts[1] || "").split(",").map(Number);
    if (cls && xyz.length >= 3 && xyz.slice(0, 3).every((n) => Number.isFinite(n))) {
      const [px, py, pz] = xyz;
      let bestD = Infinity;
      for (const e of ents) {
        if (!e || String(e.classname || "").toLowerCase() !== cls) continue;
        const pos = bspEntityPos(e) || { x: 0, y: 0, z: 0 };
        const d = Math.hypot(pos.x - px, pos.y - py, pos.z - pz);
        if (d <= 96 && d < bestD) {
          match = e;
          bestD = d;
        }
      }
    }
  } else {
    const lk = k.toLowerCase();
    match = ents.find((e) => e && String(e.targetname || "").trim().toLowerCase() === lk) || null;
  }
  if (!match) return null;
  return {
    key: k,
    label: formatBspSource(k),
    classname: match.classname,
    position: bspEntityPos(match),
    mins: match.mins,
    maxs: match.maxs,
    hasBrushBounds: Boolean(match.hasBrushBounds),
  };
}

// ============================================================================
// Fly-and-Aim Crosshair / Proximity BSP Object Finder & Binder
// ============================================================================

/**
 * Ray-vs-AABB slab test. Returns the hit distance t (0 <= t <= maxDist) or
 * null when the ray misses the box.
 */
function rayIntersectsBox(origin, dir, mins, maxs, maxDist = 448) {
  let tmin = 0;
  let tmax = maxDist;
  for (const a of ["x", "y", "z"]) {
    const o = origin[a];
    const d = dir[a];
    const lo = mins[a];
    const hi = maxs[a];
    if (Math.abs(d) < 1e-9) {
      if (o < lo || o > hi) return null;
    } else {
      let t1 = (lo - o) / d;
      let t2 = (hi - o) / d;
      if (t1 > t2) {
        const tmp = t1;
        t1 = t2;
        t2 = tmp;
      }
      if (t1 > tmin) tmin = t1;
      if (t2 < tmax) tmax = t2;
      if (tmin > tmax) return null;
    }
  }
  return tmin >= 0 && tmin <= maxDist ? tmin : null;
}

/** Euclidean distance from a point to an AABB (0 when inside the box). */
function pointToBoxDist(pt, mins, maxs) {
  let dx = 0;
  let dy = 0;
  let dz = 0;
  if (pt.x < mins.x) dx = mins.x - pt.x;
  else if (pt.x > maxs.x) dx = pt.x - maxs.x;
  if (pt.y < mins.y) dy = mins.y - pt.y;
  else if (pt.y > maxs.y) dy = pt.y - maxs.y;
  if (pt.z < mins.z) dz = mins.z - pt.z;
  else if (pt.z > maxs.z) dz = pt.z - maxs.z;
  return Math.hypot(dx, dy, dz);
}

/** Bounding box of a BSP candidate: real brush bounds, else a 24u cube at its position. */
function candBox(e) {
  if (e.hasBrushBounds && e.mins && e.maxs) return { mins: e.mins, maxs: e.maxs };
  const p = bspEntityPos(e) || { x: 0, y: 0, z: 0 };
  return {
    mins: { x: p.x - 24, y: p.y - 24, z: p.z - 24 },
    maxs: { x: p.x + 24, y: p.y + 24, z: p.z + 24 },
  };
}

/**
 * Finds the button/breakable/trigger BSP object the player is looking at (or
 * flying near): priority 1 solid crosshair traceLine hit, priority 2 crosshair
 * ray vs brush AABB (hits invisible triggers), priority 3 proximity <=192u.
 * Returns a BspEntityInfo-like object or null.
 */
export function findAimedOrNearbyBspEntity(playerId) {
  const p = reze.players.byId(playerId);
  if (!p || !p.connected) return null;

  const va = p.viewAngles || { x: 0, y: 0, z: 0 };
  const pitch = ((va.x || 0) * Math.PI) / 180;
  const yaw = ((va.y || 0) * Math.PI) / 180;
  const cosP = Math.cos(pitch);
  const fwd = {
    x: Math.cos(yaw) * cosP,
    y: Math.sin(yaw) * cosP,
    z: -Math.sin(pitch),
  };
  const vo = p.viewOfs || { x: 0, y: 0, z: 0 };
  const eye = {
    x: p.origin.x + (vo.x || 0),
    y: p.origin.y + (vo.y || 0),
    z: p.origin.z + (vo.z || 0),
  };

  const bspCands = (
    typeof reze.bsp.getEntities === "function" ? reze.bsp.getEntities() : []
  ).filter((e) => e && TRIGGER_BSP_CLASSES.has(String(e.classname || "").toLowerCase()));

  // Priority 1: solid crosshair trace onto a live button/breakable/trigger
  const tr = reze.entities.traceLine(
    eye,
    { x: eye.x + fwd.x * 448, y: eye.y + fwd.y * 448, z: eye.z + fwd.z * 448 },
    playerId,
    false
  );
  if (tr && tr.hitEnt > reze.server.maxPlayers) {
    const ent = reze.entities.byId(tr.hitEnt);
    if (ent && ent.valid && TRIGGER_BSP_CLASSES.has(String(ent.classname || "").toLowerCase())) {
      const c = liveEntityCenter(ent);
      const cls = String(ent.classname || "").toLowerCase();
      let best = null;
      let bestD = Infinity;
      for (const m of bspCands) {
        if (String(m.classname || "").toLowerCase() !== cls) continue;
        const mp = bspEntityPos(m) || { x: 0, y: 0, z: 0 };
        const d = Math.hypot(mp.x - c.x, mp.y - c.y, mp.z - c.z);
        if (d < bestD) {
          best = m;
          bestD = d;
        }
      }
      if (best && bestD <= 96) return best;
      return {
        classname: ent.classname,
        targetname: ent.targetname || "",
        target: ent.target || "",
        origin: c,
        centroid: c,
        mins: ent.mins,
        maxs: ent.maxs,
        hasBrushBounds: true,
      };
    }
  }

  // Priority 2: crosshair ray vs brush AABB (catches invisible trigger volumes)
  let rayBest = null;
  let rayT = Infinity;
  for (const e of bspCands) {
    const box = candBox(e);
    const t = rayIntersectsBox(eye, fwd, box.mins, box.maxs, 448);
    if (t !== null && t < rayT) {
      rayT = t;
      rayBest = e;
    }
  }
  if (rayBest) return rayBest;

  // Priority 3: fly proximity within 192u of the player origin
  let proxBest = null;
  let proxD = Infinity;
  for (const e of bspCands) {
    const box = candBox(e);
    const d = pointToBoxDist(p.origin, box.mins, box.maxs);
    if (d <= 192 && d < proxD) {
      proxD = d;
      proxBest = e;
    }
  }
  return proxBest || null;
}

/**
 * Binds the selected zone to the BSP object the player is aiming at (or
 * flying near), or to `explicitBspEnt` when given. Sets trigger=bsp_trigger
 * and stores the encoded key in bspTargetname. Returns
 * `{ ok, key?, label?, entity?, zone? }` or `{ ok:false, reason }`.
 */
export function bindAimedBspSource(playerId, explicitBspEnt = null) {
  const session = sessions.get(playerId);
  const zone = selectedZoneOf(session);
  if (!session || !zone) return { ok: false, reason: "no_zone" };
  const found = explicitBspEnt || findAimedOrNearbyBspEntity(playerId);
  if (!found) return { ok: false, reason: "none_found" };
  const key = encodeBspSource(found);
  nudgeSelectedZone(playerId, "trigger", "bsp_trigger");
  nudgeSelectedZone(playerId, "bspTargetname", key);
  return { ok: true, key, label: formatBspSource(key), entity: found, zone };
}

// ============================================================================
// Adapter Registry
// ============================================================================

/**
 * Registers a zone-type adapter. Adapter contract:
 *   { label, storageNamespace,
 *     createFromTwoPoints(emitterPos, endPos, { snapYawDeg, existingCount }),
 *     normalize(raw, idx),
 *     renderWireframe(playerId, zone, sprBeam, selected),
 *     getSummaryLines(zone),
 *     nudgeZone(zone, field, delta),
 *     getTriggerModes(),
 *     onTestZone(playerId, zone, onDone),
 *     onZonesChanged(mapName, zones),
 *     exportConfigObject(zones),
 *     // Optional menu extensions:
 *     pointALabel, pointBLabel,                  // main menu labels
 *     getFineTuneItems(zone, session) -> [{ id, label, field, delta }],
 *     getSettingsItems(zone, session)  -> [{ id, label, field, delta }],
 *     // Optional generic custom submenu + draft overlay (type-agnostic):
 *     customMenuLabel,                           // e.g. "Objectives & Path"
 *     getCustomMenuItems(zone, session) -> [{ id, label, enabled }],
 *     onCustomMenuAction(playerId, actionId, zone, session, aimPos)
 *       -> { changed?, message? } | string | falsy,
 *     renderDraftOverlay(playerId, session, sprWireframe, aimPos) }
 */
export function registerZoneType(typeKey, adapter) {
  const key = String(typeKey || "").trim().toLowerCase();
  if (!key || !adapter || typeof adapter !== "object") return false;
  adapters.set(key, adapter);
  return true;
}

export function getRegisteredZoneTypes() {
  return [...adapters.keys()];
}

// ============================================================================
// Persistence (per-map, disk-backed KV under the adapter's storage namespace)
// ============================================================================

/**
 * Loads zones for `typeKey` on `mapName` (defaults to the current map).
 * Accepts the payload `{ version, mapName, zones }` or a bare array; every
 * entry is run through `adapter.normalize(z, i)` and non-null results kept.
 */
export function loadZones(typeKey, mapName = null) {
  const adapter = getAdapter(typeKey);
  if (!adapter || !adapter.storageNamespace) return [];
  const map = resolveMap(mapName);
  if (!map) return [];

  let raw = null;
  try {
    raw = reze.storage.load(adapter.storageNamespace, map);
  } catch (_err) {
    raw = null;
  }

  let list = [];
  if (Array.isArray(raw)) {
    list = raw;
  } else if (raw && typeof raw === "object" && Array.isArray(raw.zones)) {
    list = raw.zones;
  }

  const out = [];
  for (let i = 0; i < list.length; i++) {
    try {
      const z = typeof adapter.normalize === "function" ? adapter.normalize(list[i], i) : list[i];
      if (z) out.push(z);
    } catch (_err) {
      // skip malformed entry
    }
  }
  return out;
}

/** Persists zones and notifies the adapter so runtime triggers refresh. */
export function saveZones(typeKey, zones, mapName = null) {
  const adapter = getAdapter(typeKey);
  if (!adapter || !adapter.storageNamespace) return false;
  const map = resolveMap(mapName);
  const savedList = Array.isArray(zones) ? zones : [];
  const ok =
    map.length > 0 &&
    reze.storage.save(adapter.storageNamespace, map, {
      version: 1,
      mapName: map,
      zones: savedList,
    }) === true;
  try {
    if (typeof adapter.onZonesChanged === "function") adapter.onZonesChanged(map, savedList);
  } catch (err) {
    reze.server.error(`[ReZE ZoneEditor] onZonesChanged('${typeKey}') error: ${err}`);
  }
  return ok;
}

/** Removes all stored zones for the map and notifies the adapter. */
export function clearZones(typeKey, mapName = null) {
  const adapter = getAdapter(typeKey);
  if (!adapter || !adapter.storageNamespace) return false;
  const map = resolveMap(mapName);
  const ok = map.length > 0 && reze.storage.remove(adapter.storageNamespace, map) === true;
  try {
    if (typeof adapter.onZonesChanged === "function") adapter.onZonesChanged(map, []);
  } catch (err) {
    reze.server.error(`[ReZE ZoneEditor] onZonesChanged('${typeKey}') error: ${err}`);
  }
  return ok;
}

// ============================================================================
// Editor Session State
// ============================================================================

export function isEditing(playerId) {
  return sessions.has(playerId);
}

export function getEditorSession(playerId) {
  return sessions.get(playerId) || null;
}

// ============================================================================
// Aim / Trace Helper
// ============================================================================

/**
 * Returns the crosshair trace hit position (up to 1024u from the eye), or the
 * player's feet origin when the trace starts/ends solid or hits nothing.
 * Exported so zone adapters (custom menus, draft overlays) can reuse it.
 */
export function getAimOrFeetPos(playerId) {
  const p = reze.players.byId(playerId);
  if (!p || !p.connected) return { x: 0, y: 0, z: 0 };

  const va = p.viewAngles || { x: 0, y: 0, z: 0 };
  const pitch = ((va.x || 0) * Math.PI) / 180;
  const yaw = ((va.y || 0) * Math.PI) / 180;
  const cosP = Math.cos(pitch);
  const fwd = {
    x: Math.cos(yaw) * cosP,
    y: Math.sin(yaw) * cosP,
    z: -Math.sin(pitch),
  };

  const vo = p.viewOfs || { x: 0, y: 0, z: 0 };
  const eye = {
    x: p.origin.x + (vo.x || 0),
    y: p.origin.y + (vo.y || 0),
    z: p.origin.z + (vo.z || 0),
  };

  const tr = reze.entities.traceLine(
    eye,
    { x: eye.x + fwd.x * 1024, y: eye.y + fwd.y * 1024, z: eye.z + fwd.z * 1024 },
    playerId,
    true
  );

  if (tr && !tr.allSolid && tr.fraction < 1.0 && tr.fraction > 0.02) {
    return { x: tr.endPos.x, y: tr.endPos.y, z: tr.endPos.z };
  }
  return { x: p.origin.x, y: p.origin.y, z: p.origin.z };
}

// ============================================================================
// Session Lifecycle
// ============================================================================

/**
 * Puts a player into the zone editor: loads the map's zones, enables noclip
 * (when alive) and — for real clients — opens the studio menu. Works for bots
 * too (headless tests drive the exported functions directly on a bot; bots
 * simply get no menu/chat UI).
 */
export function enterEditor(playerId, typeKey = "laser") {
  if (!(playerId >= 1)) return false;
  const p = reze.players.byId(playerId);
  if (!p || !p.connected) return false;
  const adapter = getAdapter(typeKey);
  if (!adapter) return false;

  const existing = sessions.get(playerId);
  if (existing && existing.typeKey === typeKey) {
    existing.zones = loadZones(typeKey);
    if (existing.zones.length > 0) existing.selectedZoneId = existing.zones[0].id;
    if (!p.bot && !p.hltv) {
      p.chat(
        `^4[ReZE]^1 Zone editor already open — ${existing.zones.length} zone(s) on '${reze.server.mapName}'.`
      );
      openEditorMenu(playerId);
    }
    return true;
  }
  if (existing) exitEditor(playerId);

  const zones = loadZones(typeKey);
  const ent = reze.entities.byId(playerId);
  if (p.alive && ent && ent.valid) {
    ent.moveType = MOVETYPE_NOCLIP;
  }

  const session = {
    playerId,
    typeKey,
    noclip: true,
    menuOpen: false,
    testing: false,
    snapYawDeg: 0,
    draftEmitter: null,
    selectedZoneId: zones.length > 0 ? zones[0].id : null,
    zones,
  };
  sessions.set(playerId, session);

  if (!p.bot && !p.hltv) {
    p.chat(
      `^4[ReZE]^1 ${(adapter.label || "Zone")} editor: ^3noclip ON^1, ` +
        `${zones.length} zone(s) on '${reze.server.mapName}'. ` +
        `Set Point A, then Point B to build. Press 0 or /${typeKey}edit to quit.`
    );
    openEditorMenu(playerId);
  }
  return true;
}

/** Leaves the editor: restores walk movetype, closes menus, drops the session. */
export function exitEditor(playerId) {
  const session = sessions.get(playerId);
  if (!session) return false;
  session.menuOpen = false;

  const p = reze.players.byId(playerId);
  const ent = p ? reze.entities.byId(playerId) : null;
  if (p && p.alive && ent && ent.valid) {
    ent.moveType = MOVETYPE_WALK;
  }
  if (p && !p.bot && !p.hltv) {
    try {
      p.closeMenu();
    } catch (_err) {
      // ignore
    }
    p.chat("^4[ReZE]^1 Zone editor closed. Zones are saved.");
  }
  sessions.delete(playerId);
  return true;
}

// ============================================================================
// Placement & Fine-Tuning
// ============================================================================

/** Sets the draft emitter (Point A) to `pos` or the crosshair/feet position. */
export function setDraftEmitter(playerId, pos = null) {
  const session = sessions.get(playerId);
  if (!session) return null;
  session.draftEmitter = pos ? { x: pos.x, y: pos.y, z: pos.z } : getAimOrFeetPos(playerId);
  return session.draftEmitter;
}

/**
 * Sets the draft end (Point B) to `pos` or the crosshair/feet position and
 * builds a zone from the two points via the adapter, saves it and selects it.
 */
export function setDraftEndAndBuild(playerId, pos = null) {
  const session = sessions.get(playerId);
  if (!session) return null;
  const adapter = getAdapter(session.typeKey);
  if (!adapter || typeof adapter.createFromTwoPoints !== "function") return null;

  const p = reze.players.byId(playerId);
  const emitter = session.draftEmitter || (p ? { x: p.origin.x, y: p.origin.y, z: p.origin.z } : null);
  if (!emitter) return null;
  const endPos = pos ? { x: pos.x, y: pos.y, z: pos.z } : getAimOrFeetPos(playerId);

  const zone = adapter.createFromTwoPoints(emitter, endPos, {
    snapYawDeg: session.snapYawDeg,
    existingCount: session.zones.length,
  });
  if (!zone) return null;

  session.zones.push(zone);
  session.selectedZoneId = zone.id;
  session.draftEmitter = null;
  saveZones(session.typeKey, session.zones);
  return zone;
}

/** Applies an adapter nudge to the selected zone and persists the result. */
export function nudgeSelectedZone(playerId, field, delta) {
  const session = sessions.get(playerId);
  if (!session) return null;
  const adapter = getAdapter(session.typeKey);
  const zone = selectedZoneOf(session);
  if (!zone || !adapter || typeof adapter.nudgeZone !== "function") return null;

  adapter.nudgeZone(zone, field, delta);
  saveZones(session.typeKey, session.zones);
  return zone;
}

/** Selects a zone by id inside the session; returns the zone or null. */
export function selectZone(playerId, zoneId) {
  const session = sessions.get(playerId);
  if (!session) return null;
  const zone = session.zones.find((z) => sameZoneId(z.id, zoneId));
  if (!zone) return null;
  session.selectedZoneId = zone.id;
  return zone;
}

/** Deletes a zone from the session, persists, and fixes up the selection. */
export function deleteZone(playerId, zoneId) {
  const session = sessions.get(playerId);
  if (!session) return false;
  const idx = session.zones.findIndex((z) => sameZoneId(z.id, zoneId));
  if (idx < 0) return false;

  session.zones.splice(idx, 1);
  if (sameZoneId(session.selectedZoneId, zoneId)) {
    session.selectedZoneId = session.zones.length > 0 ? session.zones[0].id : null;
  }
  saveZones(session.typeKey, session.zones);
  return true;
}

// ============================================================================
// Export
// ============================================================================

/** Returns the adapter's config object for the map's zones as pretty JSON. */
export function exportZonesJson(typeKey = "laser", mapName = null) {
  const adapter = getAdapter(typeKey);
  if (!adapter) {
    return JSON.stringify({ error: `unknown zone type '${typeKey}'` }, null, 2);
  }
  const map = resolveMap(mapName);
  let zones = loadZones(typeKey, mapName);
  if (zones.length === 0 && map) {
    // Fall back to the live session zones when they match the active map
    for (const session of sessions.values()) {
      if (session.typeKey === String(typeKey || "").trim().toLowerCase() && resolveMap(null) === map) {
        zones = session.zones;
        break;
      }
    }
  }
  const obj =
    typeof adapter.exportConfigObject === "function"
      ? adapter.exportConfigObject(zones)
      : { zones };
  return JSON.stringify(obj, null, 2);
}

// ============================================================================
// Live 10 Hz Private 3D Wireframe + HUD (prioritized time-sliced beam budget)
// ============================================================================

/**
 * Pure wireframe beam-budget scheduler. Copies `segments`, sorts them by
 * `(priority asc, distSq asc)`, caps the live set at `maxLive`, then slices it
 * into round-robin batches of at most `maxPerTick` beams for `slotIndex`.
 * Returns `{ batch, nextSlot, slotCount, lifeTenths, shown, total }` where
 * `lifeTenths` keeps each emitted beam alive long enough to cover a full slot
 * cycle (clamped to [3, 12] tenths of a second).
 */
export function scheduleWireframeSlice(
  segments,
  slotIndex = 0,
  maxLive = MAX_LIVE_SEGMENTS,
  maxPerTick = MAX_BEAMS_PER_TICK
) {
  const sorted = (Array.isArray(segments) ? segments.slice() : []).sort(
    (a, b) => a.priority - b.priority || a.distSq - b.distSq
  );
  const total = sorted.length;
  const active = total > maxLive ? sorted.slice(0, maxLive) : sorted;
  const shown = active.length;
  if (shown === 0) {
    return { batch: [], nextSlot: 0, slotCount: 1, lifeTenths: 3, shown: 0, total: 0 };
  }
  const slotCount = Math.max(2, Math.ceil(shown / maxPerTick));
  const slot = ((slotIndex % slotCount) + slotCount) % slotCount;
  const start = slot * maxPerTick;
  const batch = start < shown ? active.slice(start, Math.min(shown, start + maxPerTick)) : [];
  const lifeTenths = Math.min(12, Math.max(3, slotCount + 1));
  const nextSlot = (slot + 1) % slotCount;
  return { batch, nextSlot, slotCount, lifeTenths, shown, total };
}

function drawBeam(playerId, a, b, width, color, brightness, lifeTenths = 5) {
  if (typeof reze.fx.beamPointsTo === "function") {
    reze.fx.beamPointsTo(playerId, a, b, sprWireframe, lifeTenths, width, color, brightness, 0, 1);
  } else if (typeof reze.fx.beamPoints === "function") {
    reze.fx.beamPoints(a, b, sprWireframe, lifeTenths, width, color, brightness, 0, 1);
  }
}

/**
 * Draws all 12 edges of an AABB. When `drawFn` is a function, the edges are
 * routed through it (e.g. into the wireframe scheduler) instead of being
 * emitted directly as private beams to one player.
 */
function drawBoxWire(playerId, mn, mx, width, color, brightness, drawFn = null) {
  const c = [
    { x: mn.x, y: mn.y, z: mn.z },
    { x: mx.x, y: mn.y, z: mn.z },
    { x: mn.x, y: mx.y, z: mn.z },
    { x: mx.x, y: mx.y, z: mn.z },
    { x: mn.x, y: mn.y, z: mx.z },
    { x: mx.x, y: mn.y, z: mx.z },
    { x: mn.x, y: mx.y, z: mx.z },
    { x: mx.x, y: mx.y, z: mx.z },
  ];
  const edges = [
    [0, 1],
    [2, 3],
    [4, 5],
    [6, 7], // x-parallel
    [0, 2],
    [1, 3],
    [4, 6],
    [5, 7], // y-parallel
    [0, 4],
    [1, 5],
    [2, 6],
    [3, 7], // z-parallel
  ];
  for (const [a, b] of edges) {
    if (typeof drawFn === "function") {
      drawFn(c[a], c[b], color, width, brightness);
    } else {
      drawBeam(playerId, c[a], c[b], width, color, brightness);
    }
  }
}

function onRenderTick() {
  tickCounter++;
  if (sessions.size === 0) return;

  for (const [playerId, session] of sessions) {
    if (!session.menuOpen || session.testing) continue;
    const p = reze.players.byId(playerId);
    if (!p || !p.connected || p.bot || p.hltv) continue;
    const adapter = getAdapter(session.typeKey);
    if (!adapter) continue;

    // Collect this tick's wireframe segments into a prioritized, distance-
    // sorted queue, then emit only one budgeted time slice per 10 Hz tick so
    // dense zone setups cannot exceed the engine beam budget.
    session.wireSlot = session.wireSlot || 0;
    const segs = [];
    const pushSeg = (priority, a, b, color, width, brightness) => {
      if (!a || !b) return;
      const mx = (a.x + b.x) * 0.5;
      const my = (a.y + b.y) * 0.5;
      const mz = (a.z + b.z) * 0.5;
      const dx = mx - p.origin.x;
      const dy = my - p.origin.y;
      const dz = mz - p.origin.z;
      segs.push({ priority, distSq: dx * dx + dy * dy + dz * dz, a, b, color, width, brightness });
    };
    const makeDrawer = (prio) => (a, b, color, width = 3, brightness = 220) =>
      pushSeg(prio, a, b, color, width, brightness);
    const drawP0 = makeDrawer(0);
    const drawP1 = makeDrawer(1);
    const drawP2 = makeDrawer(2);
    const drawP3 = makeDrawer(3);

    // Priority 0: draft overlays (emitter pillar + aim line, adapter draft)
    if (session.draftEmitter) {
      const d = session.draftEmitter;
      const cyan = { r: 90, g: 240, b: 255 };
      drawP0({ x: d.x, y: d.y, z: d.z }, { x: d.x, y: d.y, z: d.z + 72 }, cyan, 10, 220);
      drawP0({ x: d.x, y: d.y, z: d.z + 36 }, getAimOrFeetPos(playerId), cyan, 6, 200);
    }
    if (typeof adapter.renderDraftOverlay === "function" && sprWireframe > 0) {
      try {
        adapter.renderDraftOverlay(playerId, session, sprWireframe, getAimOrFeetPos(playerId), drawP0);
      } catch (err) {
        reze.server.error(`[ReZE ZoneEditor] renderDraftOverlay error: ${err}`);
      }
    }

    // Priority 1: selected zone wireframe
    const sel = selectedZoneOf(session);
    if (sel && typeof adapter.renderWireframe === "function") {
      try {
        adapter.renderWireframe(playerId, sel, sprWireframe, true, drawP1);
      } catch (err) {
        reze.server.error(`[ReZE ZoneEditor] renderWireframe error: ${err}`);
      }
    }

    // Priority 2: gold wireframe highlight around the bound BSP source (named or @ent: encoded)
    if (sel && sel.trigger === "bsp_trigger" && sel.bspTargetname && sprWireframe > 0) {
      try {
        const info = resolveBspSourceInfo(sel.bspTargetname);
        if (info) {
          const pos = info.position || { x: 0, y: 0, z: 0 };
          const mn =
            info.hasBrushBounds && info.mins
              ? info.mins
              : { x: pos.x - 24, y: pos.y - 24, z: pos.z - 24 };
          const mx =
            info.hasBrushBounds && info.maxs
              ? info.maxs
              : { x: pos.x + 24, y: pos.y + 24, z: pos.z + 24 };
          const gold = { r: 255, g: 215, b: 40 };
          drawBoxWire(playerId, mn, mx, 4, gold, 240, drawP2);
          const anchor = sel.emitterOrigin || sel.origin;
          if (anchor) drawP2(pos, anchor, gold, 3, 200);
        }
      } catch (err) {
        reze.server.error(`[ReZE ZoneEditor] bspSource wireframe error: ${err}`);
      }
    }

    // Priority 3: unselected zone wireframes
    if (typeof adapter.renderWireframe === "function") {
      for (const z of session.zones) {
        if (sameZoneId(z.id, session.selectedZoneId)) continue;
        try {
          adapter.renderWireframe(playerId, z, sprWireframe, false, drawP3);
        } catch (err) {
          reze.server.error(`[ReZE ZoneEditor] renderWireframe error: ${err}`);
        }
      }
    }

    // Emit this tick's prioritized slice within the beam budget
    const plan = scheduleWireframeSlice(segs, session.wireSlot);
    session.wireSlot = plan.nextSlot;
    session.lastWireStats = { shown: plan.shown, total: plan.total };
    if (sprWireframe > 0) {
      for (const seg of plan.batch) {
        drawBeam(playerId, seg.a, seg.b, seg.width, seg.color, seg.brightness, plan.lifeTenths);
      }
    }

    // Compact HUD readout every ~0.4s (every 4th 10 Hz tick)
    if (tickCounter % 4 === 0) {
      const lines = [];
      lines.push(
        `[${adapter.label || session.typeKey} Editor] map=${reze.server.mapName || "?"} zones=${session.zones.length}`
      );
      if (sel && typeof adapter.getSummaryLines === "function") {
        const summary = adapter.getSummaryLines(sel);
        for (const line of Array.isArray(summary) ? summary : [String(summary)]) {
          lines.push(line);
        }
      } else {
        lines.push("No zone selected — Set Point A, then Point B to build.");
      }
      lines.push(
        `Point A: ${session.draftEmitter ? fmtPos(session.draftEmitter) : "(not set)"} | yaw snap ${session.snapYawDeg}°`
      );
      lines.push(`Menu: /${session.typeKey}edit (set points, fine-tune, trigger, test, export)`);
      if (session.lastWireStats && session.lastWireStats.total > session.lastWireStats.shown) {
        lines.push(
          `Wireframe: ${session.lastWireStats.shown}/${session.lastWireStats.total} segs (priority + nearest)`
        );
      }
      p.hud(
        { x: 0.02, y: 0.22, r: 120, g: 240, b: 255, holdTime: 0.6, fadeIn: 0, fadeOut: 0.1, channel: 3 },
        lines.join("\n")
      );
    }
  }
}

// ============================================================================
// Paginated Menu Helper
// ============================================================================

function openPagedMenu(playerId, title, entries, onPick, page = 0) {
  const p = reze.players.byId(playerId);
  if (!p || !p.connected || p.bot || p.hltv) return false;

  const totalPages = Math.max(1, Math.ceil(entries.length / MENU_PAGE_SIZE));
  let cur = Math.floor(Number(page) || 0);
  cur = clamp(cur, 0, totalPages - 1);

  const items = [];
  const slice = entries.slice(cur * MENU_PAGE_SIZE, (cur + 1) * MENU_PAGE_SIZE);
  for (const e of slice) {
    items.push({ id: e.id, label: e.label, enabled: e.enabled !== false });
  }
  if (totalPages > 1) {
    if (cur > 0) items.push({ id: "__prev", label: `\\y<< Prev (${cur}/${totalPages})`, enabled: true });
    if (cur < totalPages - 1) {
      items.push({ id: "__next", label: `\\yNext (${cur + 2}/${totalPages}) >>`, enabled: true });
    }
  }

  const session = sessions.get(playerId);
  if (session) session.menuOpen = true;

  return p.showMenu(
    {
      title: totalPages > 1 ? `${title} (${cur + 1}/${totalPages})` : title,
      items,
      timeoutSec: 0,
      exitOption: true,
    },
    (_idx, itemId) => {
      if (!itemId) {
        exitEditor(playerId);
        return;
      }
      if (itemId === "__prev") {
        openPagedMenu(playerId, title, entries, onPick, cur - 1);
        return;
      }
      if (itemId === "__next") {
        openPagedMenu(playerId, title, entries, onPick, cur + 1);
        return;
      }
      onPick(itemId, cur);
    }
  );
}

// ============================================================================
// Editor Menus
// ============================================================================

function menuGuard(playerId) {
  const p = reze.players.byId(playerId);
  const session = sessions.get(playerId);
  if (!p || !p.connected || p.bot || p.hltv || !session) return { p: null, session: null };
  return { p, session };
}

function teleportAboveZone(playerId, zone) {
  const p = reze.players.byId(playerId);
  const ent = p ? reze.entities.byId(playerId) : null;
  if (!p || !p.alive || !ent || !ent.valid || !zone || !zone.origin) return false;
  const floorZ = typeof zone.floorZ === "number" ? zone.floorZ : zone.origin.z;
  ent.origin = { x: zone.origin.x, y: zone.origin.y, z: floorZ + 40 };
  return true;
}

// --- Main studio menu -------------------------------------------------------

function openEditorMenu(playerId) {
  const { p, session } = menuGuard(playerId);
  if (!p || !session) return false;
  const adapter = getAdapter(session.typeKey);
  const sel = selectedZoneOf(session);
  session.menuOpen = true;

  const items = [
    { id: "set_a", label: (adapter && adapter.pointALabel) || "Set Point A (Emitter) at Crosshair", enabled: true },
    { id: "set_b", label: (adapter && adapter.pointBLabel) || "Set Point B & Build Zone", enabled: true },
    {
      id: "finetune",
      label: sel ? `Fine-Tune Zone #${sel.id}` : "Fine-Tune Zone (none selected)",
      enabled: !!sel,
    },
    {
      id: "trigger",
      label: sel ? "Trigger & Intensity" : "Trigger & Intensity (none selected)",
      enabled: !!sel,
    },
    ...(adapter && typeof adapter.getCustomMenuItems === "function"
      ? [
          {
            id: "custom",
            label: sel
              ? adapter.customMenuLabel || "Objectives & Path"
              : `${adapter.customMenuLabel || "Objectives & Path"} (none selected)`,
            enabled: !!sel,
          },
        ]
      : []),
    { id: "test", label: "Test Selected Zone", enabled: !!sel && !session.testing },
    { id: "list", label: `Zones List (${session.zones.length})`, enabled: true },
    { id: "noclip", label: `Toggle Noclip (now ${session.noclip ? "ON" : "OFF"})`, enabled: true },
    { id: "export", label: "Export JSON to Console", enabled: true },
  ];

  p.showMenu(
    { title: `${adapter && adapter.label ? adapter.label : "Zone"} Editor`, items, timeoutSec: 0, exitOption: true },
    (_idx, itemId) => {
      if (!itemId) {
        exitEditor(playerId);
        return;
      }
      switch (itemId) {
        case "set_a": {
          const pos = setDraftEmitter(playerId);
          p.chat(`^4[ReZE]^1 Point A set at ${fmtPos(pos)} — now Set Point B.`);
          openEditorMenu(playerId);
          break;
        }
        case "set_b": {
          const zone = setDraftEndAndBuild(playerId);
          if (zone) p.chat(`^4[ReZE]^1 Zone #${zone.id} built and saved.`);
          else p.chat("^4[ReZE]^1 Could not build a zone (no adapter or invalid points).");
          openEditorMenu(playerId);
          break;
        }
        case "finetune":
          openFineTuneMenu(playerId);
          break;
        case "trigger":
          openTriggerMenu(playerId);
          break;
        case "custom":
          openCustomMenu(playerId, 0);
          break;
        case "test":
          testSelectedZone(playerId);
          break;
        case "list":
          openZoneListMenu(playerId, 0);
          break;
        case "noclip": {
          session.noclip = !session.noclip;
          const ent = reze.entities.byId(playerId);
          if (p.alive && ent && ent.valid) {
            ent.moveType = session.noclip ? MOVETYPE_NOCLIP : MOVETYPE_WALK;
          }
          p.chat(`^4[ReZE]^1 Noclip ${session.noclip ? "^3ON" : "OFF"}^1.`);
          openEditorMenu(playerId);
          break;
        }
        case "export":
          printExportToPlayer(p, session.typeKey);
          openEditorMenu(playerId);
          break;
      }
    }
  );
  return true;
}

// --- Generic adapter custom submenu ------------------------------------------

/**
 * Runs an adapter-provided custom menu action on the session's selected zone.
 * `explicitPos` overrides the crosshair/feet aim position. The adapter returns
 * `{ changed?, message? }`, a plain string (=> changed: true) or falsy
 * (=> changed: false). Unless `changed === false`, the zones are persisted.
 * Returns `{ ok: true, zone, message }` or null when not actionable.
 */
export function runCustomAction(playerId, actionId, explicitPos = null) {
  const session = sessions.get(playerId);
  const adapter = session ? getAdapter(session.typeKey) : null;
  const zone = selectedZoneOf(session);
  if (!session || !adapter || !zone || typeof adapter.onCustomMenuAction !== "function") return null;

  const pos = explicitPos ? { x: explicitPos.x, y: explicitPos.y, z: explicitPos.z } : getAimOrFeetPos(playerId);

  let changed;
  let message = "";
  let res;
  try {
    res = adapter.onCustomMenuAction(playerId, actionId, zone, session, pos);
  } catch (err) {
    reze.server.error(`[ReZE ZoneEditor] onCustomMenuAction('${actionId}') error: ${err}`);
    return { ok: false, zone, message: `^4[ReZE]^1 Action '${actionId}' failed.` };
  }
  if (typeof res === "string") {
    changed = true;
    message = res;
  } else if (res && typeof res === "object") {
    changed = res.changed;
    if (typeof res.message === "string") message = res.message;
  } else {
    changed = false;
  }

  if (changed !== false) {
    saveZones(session.typeKey, session.zones);
  }
  return { ok: true, zone, message };
}

/** Paginated adapter custom submenu for the selected zone (Back -> main menu). */
function openCustomMenu(playerId, page = 0) {
  const { p, session } = menuGuard(playerId);
  if (!p || !session) return false;
  const sel = selectedZoneOf(session);
  const adapter = getAdapter(session.typeKey);
  if (!sel || !adapter || typeof adapter.getCustomMenuItems !== "function") {
    openEditorMenu(playerId);
    return false;
  }
  session.menuOpen = true;

  const customItems = adapter.getCustomMenuItems(sel, session) || [];
  const entries = [];
  for (const e of customItems) {
    entries.push({ id: e.id, label: e.label, enabled: e.enabled !== false });
  }
  entries.push({ id: "back", label: "\\wBack", enabled: true });

  return openPagedMenu(
    playerId,
    `${adapter.customMenuLabel || "Custom"} #${sel.id}`,
    entries,
    (itemId, curPage) => {
      if (itemId === "back") {
        openEditorMenu(playerId);
        return;
      }
      const out = runCustomAction(playerId, itemId);
      if (out && out.message) p.chat(out.message);
      openCustomMenu(playerId, curPage);
    },
    page
  );
}

// --- Fine-tune menu ---------------------------------------------------------

const FINETUNE_ACTIONS = {
  "width+": ["halfWidth", 16],
  "width-": ["halfWidth", -16],
  "sweep+": ["sweepDistance", 32],
  "sweep-": ["sweepDistance", -32],
  "floor+": ["floorZ", 4],
  "floor-": ["floorZ", -4],
  flip: ["flip", 1],
  reprobe: ["reprobe", 1],
};

function openFineTuneMenu(playerId) {
  const { p, session } = menuGuard(playerId);
  if (!p || !session) return false;
  const adapter = getAdapter(session.typeKey);
  const sel = selectedZoneOf(session);
  if (!sel) {
    p.chat("^4[ReZE]^1 No zone selected.");
    openEditorMenu(playerId);
    return false;
  }
  session.menuOpen = true;

  // Adapter-provided fine-tune items (e.g. boss zones); falls back to the
  // laser-specific FINETUNE_ACTIONS menu below when not provided.
  if (adapter && typeof adapter.getFineTuneItems === "function") {
    const customItems = adapter.getFineTuneItems(sel, session) || [];
    const entries = [];
    for (const e of customItems) {
      entries.push({ id: e.id, label: e.label, enabled: e.enabled !== false });
    }
    entries.push({ id: "back", label: "\\wBack", enabled: true });

    return openPagedMenu(playerId, `Fine-Tune Zone #${sel.id}`, entries, (itemId) => {
      if (itemId === "back") {
        openEditorMenu(playerId);
        return;
      }
      if (itemId === "yaw") {
        const i = YAW_SNAP_STEPS.indexOf(session.snapYawDeg);
        session.snapYawDeg = YAW_SNAP_STEPS[(i + 1) % YAW_SNAP_STEPS.length];
        nudgeSelectedZone(playerId, "snapYaw", session.snapYawDeg);
        p.chat(`^4[ReZE]^1 Yaw snap -> ${session.snapYawDeg}°.`);
        openFineTuneMenu(playerId);
        return;
      }
      const picked = customItems.find((e) => e.id === itemId);
      if (picked) {
        const z = nudgeSelectedZone(playerId, picked.field, picked.delta);
        if (z) {
          p.chat(
            `^4[ReZE]^1 ${picked.field} ${picked.delta >= 0 ? "+" : ""}${picked.delta} -> zone #${z.id} saved.`
          );
        }
        openFineTuneMenu(playerId);
      }
    });
  }

  const items = [
    { id: "width+", label: "Width +16", enabled: true },
    { id: "width-", label: "Width -16", enabled: true },
    { id: "sweep+", label: "Sweep +32", enabled: true },
    { id: "sweep-", label: "Sweep -32", enabled: true },
    { id: "floor+", label: "FloorZ +4", enabled: true },
    { id: "floor-", label: "FloorZ -4", enabled: true },
    { id: "flip", label: "Flip Direction 180°", enabled: true },
    { id: "yaw", label: `Cycle Yaw Snap (now ${session.snapYawDeg}°)`, enabled: true },
    { id: "reprobe", label: "Re-Probe Corridor Walls", enabled: true },
    { id: "back", label: "\\wBack", enabled: true },
  ];

  p.showMenu(
    { title: `Fine-Tune Zone #${sel.id}`, items, timeoutSec: 0, exitOption: true },
    (_idx, itemId) => {
      if (!itemId) {
        exitEditor(playerId);
        return;
      }
      if (itemId === "back") {
        openEditorMenu(playerId);
        return;
      }
      if (itemId === "yaw") {
        const i = YAW_SNAP_STEPS.indexOf(session.snapYawDeg);
        session.snapYawDeg = YAW_SNAP_STEPS[(i + 1) % YAW_SNAP_STEPS.length];
        nudgeSelectedZone(playerId, "snapYaw", session.snapYawDeg);
        p.chat(`^4[ReZE]^1 Yaw snap -> ${session.snapYawDeg}°.`);
        openFineTuneMenu(playerId);
        return;
      }
      const action = FINETUNE_ACTIONS[itemId];
      if (action) {
        const z = nudgeSelectedZone(playerId, action[0], action[1]);
        if (z) {
          p.chat(`^4[ReZE]^1 ${action[0]} ${action[1] >= 0 ? "+" : ""}${action[1]} -> zone #${z.id} saved.`);
        }
        openFineTuneMenu(playerId);
      }
    }
  );
  return true;
}

// --- Trigger & intensity menu ------------------------------------------------

function openTriggerMenu(playerId) {
  const { p, session } = menuGuard(playerId);
  if (!p || !session) return false;
  const adapter = getAdapter(session.typeKey);
  const sel = selectedZoneOf(session);
  if (!sel) {
    p.chat("^4[ReZE]^1 No zone selected.");
    openEditorMenu(playerId);
    return false;
  }
  session.menuOpen = true;

  // Adapter-provided settings items (e.g. boss zones); falls back to the
  // laser-specific trigger menu below when not provided.
  if (adapter && typeof adapter.getSettingsItems === "function") {
    const customItems = adapter.getSettingsItems(sel, session) || [];
    const entries = [];
    for (const e of customItems) {
      entries.push({ id: e.id, label: e.label, enabled: e.enabled !== false });
    }
    entries.push({ id: "back", label: "\\wBack", enabled: true });

    return openPagedMenu(playerId, `Trigger & Intensity #${sel.id}`, entries, (itemId) => {
      if (itemId === "back") {
        openEditorMenu(playerId);
        return;
      }
      if (itemId === "bsp_aim") {
        const res = bindAimedBspSource(playerId);
        if (res.ok) {
          p.chat(`^4[ReZE]^1 Bound zone #${res.zone.id} -> ^3${res.label}^1 (trigger=^3bsp_trigger^1)!`);
        } else {
          p.chat(
            "^4[ReZE]^1 No button/breakable/trigger aimed or within 192u — fly closer & aim at it, or use Pick Nearby BSP Object."
          );
        }
        openTriggerMenu(playerId);
        return;
      }
      if (itemId === "bsp") {
        openBspTriggerPicker(playerId, 0);
        return;
      }
      const picked = customItems.find((e) => e.id === itemId);
      if (picked) {
        nudgeSelectedZone(playerId, picked.field, picked.delta);
        openTriggerMenu(playerId);
      }
    });
  }

  const modes =
    adapter && typeof adapter.getTriggerModes === "function" ? adapter.getTriggerModes() : [];
  const curTrigger = sel.trigger || modes[0] || "final_hold";

  const items = [
    { id: "mode", label: `Cycle Trigger Mode (now: ${curTrigger})`, enabled: true },
    { id: "bsp_aim", label: "Bind Aimed / Nearby Map Object (Crosshair)", enabled: true },
    { id: "bsp", label: "Pick Nearby BSP Object...", enabled: true },
    { id: "delay+", label: "Trigger Delay +2s", enabled: true },
    { id: "delay-", label: "Trigger Delay -2s", enabled: true },
    { id: "intensity", label: `Toggle Intensity (now: ${sel.intensity || "normal"})`, enabled: true },
    { id: "dur+", label: "Duration +3s", enabled: true },
    { id: "dur-", label: "Duration -3s", enabled: true },
    { id: "back", label: "\\wBack", enabled: true },
  ];

  p.showMenu(
    { title: `Trigger & Intensity #${sel.id}`, items, timeoutSec: 0, exitOption: true },
    (_idx, itemId) => {
      if (!itemId) {
        exitEditor(playerId);
        return;
      }
      if (itemId === "back") {
        openEditorMenu(playerId);
        return;
      }
      if (itemId === "bsp_aim") {
        const res = bindAimedBspSource(playerId);
        if (res.ok) {
          p.chat(`^4[ReZE]^1 Bound zone #${res.zone.id} -> ^3${res.label}^1 (trigger=^3bsp_trigger^1)!`);
        } else {
          p.chat(
            "^4[ReZE]^1 No button/breakable/trigger aimed or within 192u — fly closer & aim at it, or use Pick Nearby BSP Object."
          );
        }
        openTriggerMenu(playerId);
        return;
      }
      if (itemId === "bsp") {
        openBspTriggerPicker(playerId, 0);
        return;
      }
      const actions = {
        mode: ["trigger", 1],
        "delay+": ["triggerDelaySec", 2],
        "delay-": ["triggerDelaySec", -2],
        intensity: ["intensity", 1],
        "dur+": ["durationSec", 3],
        "dur-": ["durationSec", -3],
      };
      const action = actions[itemId];
      if (action) {
        nudgeSelectedZone(playerId, action[0], action[1]);
        openTriggerMenu(playerId);
      }
    }
  );
  return true;
}

// --- BSP trigger picker ------------------------------------------------------

function openBspTriggerPicker(playerId, page = 0) {
  const { p, session } = menuGuard(playerId);
  if (!p || !session) return false;
  const sel = selectedZoneOf(session);
  if (!sel || !sel.origin) {
    p.chat("^4[ReZE]^1 No zone selected.");
    openTriggerMenu(playerId);
    return false;
  }

  let ents = [];
  try {
    ents = typeof reze.bsp.getEntities === "function" ? reze.bsp.getEntities() : [];
  } catch (_err) {
    ents = [];
  }

  // Sort by distance from where the flying player is right now (fallback: zone)
  const refPos = p && p.origin ? p.origin : sel.origin;

  const candidates = ents
    .filter((e) => e && TRIGGER_BSP_CLASSES.has(String(e.classname || "").toLowerCase()))
    .map((e) => {
      const pos = bspEntityPos(e) || { x: 0, y: 0, z: 0 };
      let d = 0;
      try {
        d = reze.vec.distance(refPos, pos);
      } catch (_err) {
        d = Number.MAX_SAFE_INTEGER;
      }
      return { e, d };
    })
    .sort((a, b) => a.d - b.d)
    .slice(0, 48);

  const entries = candidates.map((c) => {
    const key = encodeBspSource(c.e);
    return {
      id: `bsp:${key}`,
      label: `${formatBspSource(key)} ~${Math.round(c.d)}u`,
      enabled: true,
    };
  });
  entries.push({ id: "bsp_clear", label: "\\rClear BSP target (none)", enabled: true });
  entries.push({ id: "back", label: "\\wBack", enabled: true });

  if (entries.length <= 2) {
    p.chat("^4[ReZE]^1 No button/breakable/trigger BSP objects found on this map.");
  }

  return openPagedMenu(
    playerId,
    "Pick BSP Trigger",
    entries,
    (itemId) => {
      if (itemId === "back") {
        openTriggerMenu(playerId);
        return;
      }
      if (itemId === "bsp_clear") {
        nudgeSelectedZone(playerId, "bspTargetname", "");
        p.chat("^4[ReZE]^1 BSP trigger target cleared.");
        openTriggerMenu(playerId);
        return;
      }
      if (itemId.startsWith("bsp:")) {
        const tn = itemId.slice(4);
        nudgeSelectedZone(playerId, "trigger", "bsp_trigger");
        nudgeSelectedZone(playerId, "bspTargetname", tn);
        p.chat(`^4[ReZE]^1 Zone bound to ^3${formatBspSource(tn)}^1 (trigger=^3bsp_trigger^1).`);
        openTriggerMenu(playerId);
      }
    },
    page
  );
}

// --- Zone list menu -----------------------------------------------------------

function openZoneListMenu(playerId, page = 0) {
  const { p, session } = menuGuard(playerId);
  if (!p || !session) return false;
  session.menuOpen = true;

  const zones = session.zones;
  const totalPages = Math.max(1, Math.ceil(zones.length / MENU_PAGE_SIZE));
  let cur = clamp(Math.floor(Number(page) || 0), 0, totalPages - 1);

  const items = [];
  for (const z of zones.slice(cur * MENU_PAGE_SIZE, (cur + 1) * MENU_PAGE_SIZE)) {
    const mark = sameZoneId(z.id, session.selectedZoneId) ? "\\y* " : "";
    const o = z.origin || { x: 0, y: 0, z: 0 };
    items.push({
      id: `zone:${z.id}`,
      label: `${mark}#${z.id} (${Math.round(o.x)}, ${Math.round(o.y)}, ${Math.round(o.z)})`,
      enabled: true,
    });
  }
  if (totalPages > 1) {
    if (cur > 0) items.push({ id: "__prev", label: `\\y<< Prev (${cur}/${totalPages})`, enabled: true });
    if (cur < totalPages - 1) {
      items.push({ id: "__next", label: `\\yNext (${cur + 2}/${totalPages}) >>`, enabled: true });
    }
  }
  items.push({ id: "delete", label: "\\rDelete Selected Zone", enabled: session.selectedZoneId != null });
  items.push({ id: "back", label: "\\wBack", enabled: true });

  p.showMenu(
    {
      title: totalPages > 1 ? `Zones (${zones.length}) (${cur + 1}/${totalPages})` : `Zones (${zones.length})`,
      items,
      timeoutSec: 0,
      exitOption: true,
    },
    (_idx, itemId) => {
      if (!itemId) {
        exitEditor(playerId);
        return;
      }
      if (itemId === "back") {
        openEditorMenu(playerId);
        return;
      }
      if (itemId === "__prev") {
        openZoneListMenu(playerId, cur - 1);
        return;
      }
      if (itemId === "__next") {
        openZoneListMenu(playerId, cur + 1);
        return;
      }
      if (itemId === "delete") {
        if (session.selectedZoneId != null) {
          const id = session.selectedZoneId;
          deleteZone(playerId, id);
          p.chat(`^4[ReZE]^1 Zone #${id} deleted.`);
        }
        openZoneListMenu(playerId, 0);
        return;
      }
      if (itemId.startsWith("zone:")) {
        const zone = selectZone(playerId, itemId.slice(5));
        if (zone) {
          teleportAboveZone(playerId, zone);
          p.chat(`^4[ReZE]^1 Selected zone #${zone.id} and teleported above it.`);
        }
        openZoneListMenu(playerId, cur);
      }
    }
  );
  return true;
}

// ============================================================================
// Test Preview
// ============================================================================

function testSelectedZone(playerId) {
  const session = sessions.get(playerId);
  const p = reze.players.byId(playerId);
  if (!session || !p || !p.connected) return false;
  if (session.testing) {
    if (!p.bot && !p.hltv) p.chat("^4[ReZE]^1 Already testing a zone — wait for it to finish.");
    return false;
  }
  const adapter = getAdapter(session.typeKey);
  const zone = selectedZoneOf(session);
  if (!zone || !adapter || typeof adapter.onTestZone !== "function") {
    if (!p.bot && !p.hltv) p.chat("^4[ReZE]^1 No zone selected to test.");
    return false;
  }

  session.testing = true;
  session.menuOpen = false;
  if (!p.bot && !p.hltv) {
    try {
      p.closeMenu();
    } catch (_err) {
      // ignore
    }
  }

  // Drop noclip and teleport the admin above the zone floor to watch the wave
  const ent = reze.entities.byId(playerId);
  if (p.alive && ent && ent.valid) {
    ent.moveType = MOVETYPE_WALK;
    const floorZ = typeof zone.floorZ === "number" ? zone.floorZ : zone.origin.z;
    ent.origin = { x: zone.origin.x, y: zone.origin.y, z: floorZ + 40 };
  }

  let restored = false;
  let safetyId = 0;
  const restoreFn = () => {
    if (restored) return;
    restored = true;
    if (safetyId) {
      reze.clearTimer(safetyId);
      previewTimers.delete(safetyId);
    }
    if (!sessions.has(playerId)) return;
    session.testing = false;
    const p2 = reze.players.byId(playerId);
    const ent2 = p2 ? reze.entities.byId(playerId) : null;
    if (p2 && p2.alive && ent2 && ent2.valid && session.noclip) {
      ent2.moveType = MOVETYPE_NOCLIP;
    }
    if (p2 && !p2.bot && !p2.hltv) openEditorMenu(playerId);
  };

  // Safety net in case the adapter never calls onDone
  safetyId = reze.setTimeout(restoreFn, 45000);
  previewTimers.add(safetyId);

  try {
    adapter.onTestZone(playerId, zone, restoreFn);
  } catch (err) {
    reze.server.error(`[ReZE ZoneEditor] onTestZone error: ${err}`);
    restoreFn();
  }
  return true;
}

// ============================================================================
// Export-to-Console
// ============================================================================

function printExportToPlayer(p, typeKey = "laser") {
  const json = exportZonesJson(typeKey);
  p.consolePrint(`[ReZE ZoneEditor] ${typeKey} zone export (${json.length} chars):\n`);
  for (let i = 0; i < json.length; i += EXPORT_CHUNK_CHARS) {
    p.consolePrint(json.slice(i, i + EXPORT_CHUNK_CHARS) + "\n");
  }
  p.chat(`^4[ReZE]^1 Zone JSON (${json.length} chars) printed to your console.`);
}

// ============================================================================
// Commands
// ============================================================================

function handleEditCommand(id, arg, typeKey = "laser") {
  const a = String(arg || "").trim().toLowerCase();
  if (a === "off" || a === "exit" || a === "0" || a === "close") {
    if (isEditing(id)) exitEditor(id);
    return;
  }
  if (a === "menu") {
    const session = getEditorSession(id);
    if (session && session.typeKey === typeKey) openEditorMenu(id);
    else enterEditor(id, typeKey);
    return;
  }
  // Empty arg (or any other arg): toggle — same typeKey exits, different
  // typeKey switches the editor over to the requested zone type cleanly.
  const session = getEditorSession(id);
  if (session) {
    if (session.typeKey === typeKey) exitEditor(id);
    else enterEditor(id, typeKey);
    return;
  }
  enterEditor(id, typeKey);
}

function onClientCommand(ev) {
  const p = ev.player;
  if (!p || !p.connected) return;

  const cmd = String(ev.command || "").toLowerCase();

  if (cmd === "say" || cmd === "say_team") {
    const text = stripQuotes(ev.args || "");
    const lower = text.toLowerCase();
    const isEditChat =
      lower === "/laseredit" ||
      lower === "!laseredit" ||
      lower === "/zones" ||
      lower === "!zones" ||
      lower.startsWith("/laseredit ") ||
      lower.startsWith("!laseredit ") ||
      lower.startsWith("/zones ") ||
      lower.startsWith("!zones ");
    const isBossEditChat =
      lower === "/bossedit" ||
      lower === "!bossedit" ||
      lower.startsWith("/bossedit ") ||
      lower.startsWith("!bossedit ");
    const isMateriaEditChat =
      lower === "/materiaedit" ||
      lower === "!materiaedit" ||
      lower.startsWith("/materiaedit ") ||
      lower.startsWith("!materiaedit ");
    if (isEditChat || isBossEditChat || isMateriaEditChat) {
      ev.cancel();
      if (!admin.isAdmin(p.id)) {
        p.chat("^4[ReZE]^1 You do not have access to the zone editor.");
        return;
      }
      const arg = lower.includes(" ") ? text.slice(text.indexOf(" ") + 1).trim() : "";
      const typeKey = isBossEditChat ? "boss" : isMateriaEditChat ? "materia" : "laser";
      handleEditCommand(p.id, arg, typeKey);
      return;
    }
    return;
  }

  switch (cmd) {
    case "reze_laser_edit":
    case "reze_zone_editor": {
      ev.cancel();
      if (!admin.isAdmin(p.id)) {
        p.chat("^4[ReZE]^1 You do not have access to the zone editor.");
        return;
      }
      handleEditCommand(p.id, stripQuotes(ev.args || ""));
      return;
    }
    case "reze_laser_export":
    case "reze_zone_export": {
      ev.cancel();
      if (!admin.isAdmin(p.id)) {
        p.chat("^4[ReZE]^1 You do not have access to this command.");
        return;
      }
      printExportToPlayer(p, "laser");
      return;
    }
    case "reze_boss_edit": {
      ev.cancel();
      if (!admin.isAdmin(p.id)) {
        p.chat("^4[ReZE]^1 You do not have access to the zone editor.");
        return;
      }
      handleEditCommand(p.id, stripQuotes(ev.args || ""), "boss");
      return;
    }
    case "reze_boss_export": {
      ev.cancel();
      if (!admin.isAdmin(p.id)) {
        p.chat("^4[ReZE]^1 You do not have access to this command.");
        return;
      }
      printExportToPlayer(p, "boss");
      return;
    }
    case "reze_materia_edit": {
      ev.cancel();
      if (!admin.isAdmin(p.id)) {
        p.chat("^4[ReZE]^1 You do not have access to the zone editor.");
        return;
      }
      handleEditCommand(p.id, stripQuotes(ev.args || ""), "materia");
      return;
    }
    case "reze_materia_export": {
      ev.cancel();
      if (!admin.isAdmin(p.id)) {
        p.chat("^4[ReZE]^1 You do not have access to this command.");
        return;
      }
      printExportToPlayer(p, "materia");
      return;
    }
  }
}

// ============================================================================
// Lifecycle Hooks
// ============================================================================

function clearAllSessions() {
  for (const playerId of [...sessions.keys()]) {
    const p = reze.players.byId(playerId);
    const ent = p ? reze.entities.byId(playerId) : null;
    if (p && p.alive && ent && ent.valid) {
      ent.moveType = MOVETYPE_WALK;
    }
    if (p && !p.bot && !p.hltv) {
      try {
        p.closeMenu();
      } catch (_err) {
        // ignore
      }
    }
  }
  sessions.clear();
  for (const tid of previewTimers) {
    reze.clearTimer(tid);
  }
  previewTimers.clear();
}

// ============================================================================
// Initialization
// ============================================================================

export function initZoneEditor() {
  if (initialized) return;
  initialized = true;

  sprWireframe = reze.server.precacheModel(SPR_WIREFRAME);
  reze.on("map_start", () => {
    sprWireframe = reze.server.precacheModel(SPR_WIREFRAME);
  });

  // Editor protection: no damage, no infection, noclip survives respawns
  reze.on("player_take_damage", (ev) => {
    if (ev && ev.victim && isEditing(ev.victim.id)) {
      ev.cancel();
    }
  });
  core.on("infect_pre", (ev) => {
    if (!ev) return;
    const vid = ev.victim ?? ev.id ?? 0;
    if (vid && isEditing(vid)) {
      ev.cancel();
    }
  });
  reze.on("player_spawn", (p) => {
    if (!p || !isEditing(p.id)) return;
    const session = sessions.get(p.id);
    if (!session || !session.noclip) return;
    const ent = reze.entities.byId(p.id);
    if (ent && ent.valid) {
      ent.moveType = MOVETYPE_NOCLIP;
    }
  });
  reze.on("player_disconnect", (ev) => {
    if (ev && ev.playerId >= 1) exitEditor(ev.playerId);
  });
  reze.on("map_end", clearAllSessions);
  reze.on("before_reload", clearAllSessions);

  // Live 10 Hz private wireframe (time-sliced beam budget) + HUD
  reze.on("tick_10hz", onRenderTick);

  // Server console: print the zone exports
  reze.registerCommand("reze_laser_export", () => {
    reze.server.print(exportZonesJson("laser"));
  });
  reze.registerCommand("reze_zone_export", () => {
    reze.server.print(exportZonesJson("laser"));
  });
  reze.registerCommand("reze_boss_export", () => {
    reze.server.print(exportZonesJson("boss"));
  });
  reze.registerCommand("reze_materia_export", () => {
    reze.server.print(exportZonesJson("materia"));
  });

  // In-game client commands + chat (admin-gated)
  reze.on("client_command", onClientCommand);
}

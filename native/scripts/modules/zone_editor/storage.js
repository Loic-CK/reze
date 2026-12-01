import * as reze from "reze";
import { getAdapter } from "./registry.js";
import { zoneEditorState } from "./state.js";

export function resolveMap(mapName) {
  return String(mapName || reze.server.mapName || "").trim();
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
    for (const session of zoneEditorState.sessions.values()) {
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

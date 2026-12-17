import * as reze from "reze";
import * as i18n from "../../core/i18n.js";
import { encodeBspSource, findAimedOrNearbyBspEntity, formatBspSource } from "./bsp.js";
import { openEditorMenu } from "./menus.js";
import {
  MOVETYPE_NOCLIP,
  MOVETYPE_WALK,
  getAdapter,
  sameZoneId,
  selectedZoneOf,
  zoneEditorState,
} from "./state.js";
import { loadZones, saveZones } from "./storage.js";

// ============================================================================
// Editor Session State
// ============================================================================

export function isEditing(playerId) {
  return zoneEditorState.sessions.has(playerId);
}

export function getEditorSession(playerId) {
  return zoneEditorState.sessions.get(playerId) || null;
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

export function exitEditor(playerId) {
  const session = zoneEditorState.sessions.get(playerId);
  if (!session) return false;
  session.menuOpen = false;
  if (session.previewTimerId) {
    reze.clearTimer(session.previewTimerId);
    zoneEditorState.previewTimers.delete(session.previewTimerId);
    session.previewTimerId = 0;
  }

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
    p.chat(i18n.t(playerId, "editor.chat_closed"));
  }
  zoneEditorState.sessions.delete(playerId);
  return true;
}

// ============================================================================
// Placement & Fine-Tuning
// ============================================================================

/** Sets the draft emitter (Point A) to `pos` or the crosshair/feet position. */
export function setDraftEmitter(playerId, pos = null) {
  const session = zoneEditorState.sessions.get(playerId);
  if (!session) return null;
  session.draftEmitter = pos ? { x: pos.x, y: pos.y, z: pos.z } : getAimOrFeetPos(playerId);
  return session.draftEmitter;
}

/**
 * Sets the draft end (Point B) to `pos` or the crosshair/feet position and
 * builds a zone from the two points via the adapter, saves it and selects it.
 */
export function setDraftEndAndBuild(playerId, pos = null) {
  const session = zoneEditorState.sessions.get(playerId);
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
  const session = zoneEditorState.sessions.get(playerId);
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
  const session = zoneEditorState.sessions.get(playerId);
  if (!session) return null;
  const zone = session.zones.find((z) => sameZoneId(z.id, zoneId));
  if (!zone) return null;
  session.selectedZoneId = zone.id;
  return zone;
}

/** Deletes a zone from the session, persists, and fixes up the selection. */
export function deleteZone(playerId, zoneId) {
  const session = zoneEditorState.sessions.get(playerId);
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

/**
 * Binds the selected zone to the BSP object the player is aiming at (or
 * flying near), or to `explicitBspEnt` when given. Sets trigger=bsp_trigger
 * and stores the encoded key in bspTargetname. Returns
 * `{ ok, key?, label?, entity?, zone? }` or `{ ok:false, reason }`.
 */
export function bindAimedBspSource(playerId, explicitBspEnt = null) {
  const session = zoneEditorState.sessions.get(playerId);
  const zone = selectedZoneOf(session);
  if (!session || !zone) return { ok: false, reason: "no_zone" };
  const found = explicitBspEnt || findAimedOrNearbyBspEntity(playerId);
  if (!found) return { ok: false, reason: "none_found" };
  const key = encodeBspSource(found);
  nudgeSelectedZone(playerId, "trigger", "bsp_trigger");
  nudgeSelectedZone(playerId, "bspTargetname", key);
  return { ok: true, key, label: formatBspSource(key), entity: found, zone };
}

/**
 * Runs an adapter-provided custom menu action on the session's selected zone.
 * `explicitPos` overrides the crosshair/feet aim position. The adapter returns
 * `{ changed?, message? }`, a plain string (=> changed: true) or falsy
 * (=> changed: false). Unless `changed === false`, the zones are persisted.
 * Returns `{ ok: true, zone, message }` or null when not actionable.
 */
export function runCustomAction(playerId, actionId, explicitPos = null) {
  const session = zoneEditorState.sessions.get(playerId);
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

export function enterEditor(playerId, typeKey = "laser") {
  if (!(playerId >= 1)) return false;
  const p = reze.players.byId(playerId);
  if (!p || !p.connected) return false;
  const adapter = getAdapter(typeKey);
  if (!adapter) return false;

  const existing = zoneEditorState.sessions.get(playerId);
  if (existing && existing.typeKey === typeKey) {
    existing.zones = loadZones(typeKey);
    if (existing.zones.length > 0) existing.selectedZoneId = existing.zones[0].id;
    if (!p.bot && !p.hltv) {
      p.chat(
        i18n.t(playerId, "editor.chat_already_open", {
          count: existing.zones.length,
          map: reze.server.mapName,
        })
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
    previewTimerId: 0,
    snapYawDeg: 0,
    draftEmitter: null,
    selectedZoneId: zones.length > 0 ? zones[0].id : null,
    zones,
  };
  zoneEditorState.sessions.set(playerId, session);

  if (!p.bot && !p.hltv) {
    p.chat(
      i18n.t(playerId, "editor.chat_opened", {
        label: adapter.label || i18n.t(playerId, "editor.zone_word"),
        count: zones.length,
        map: reze.server.mapName,
        typeKey,
      })
    );
    openEditorMenu(playerId);
  }
  return true;
}

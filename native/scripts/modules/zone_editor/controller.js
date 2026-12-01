import * as reze from "reze";
import { openEditorMenu } from "./menus.js";
import { getAdapter } from "./registry.js";
import { exitEditor } from "./sessions.js";
import { MOVETYPE_NOCLIP, zoneEditorState } from "./state.js";
import { loadZones } from "./storage.js";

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
  zoneEditorState.sessions.set(playerId, session);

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

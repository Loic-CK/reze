import * as reze from "reze";
import * as core from "../../core/engine.js";
import * as hud from "../hud.js";
import { onClientCommand } from "./commands.js";
import { onRenderTick } from "./rendering.js";
import { exitEditor, isEditing } from "./sessions.js";
import { MOVETYPE_NOCLIP, MOVETYPE_WALK, SPR_WIREFRAME, zoneEditorState } from "./state.js";
import { exportZonesJson } from "./storage.js";

// ============================================================================
// Lifecycle Hooks
// ============================================================================

function clearAllSessions() {
  for (const playerId of [...zoneEditorState.sessions.keys()]) {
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
  zoneEditorState.sessions.clear();
  for (const tid of zoneEditorState.previewTimers) {
    reze.clearTimer(tid);
  }
  zoneEditorState.previewTimers.clear();
}

// ============================================================================
// Initialization
// ============================================================================

export function initZoneEditor() {
  if (zoneEditorState.initialized) return;
  zoneEditorState.initialized = true;

  hud.registerZoneEditorCheck(isEditing);

  zoneEditorState.sprWireframe = reze.server.precacheModel(SPR_WIREFRAME);
  reze.on("map_start", () => {
    zoneEditorState.sprWireframe = reze.server.precacheModel(SPR_WIREFRAME);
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
    const session = zoneEditorState.sessions.get(p.id);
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

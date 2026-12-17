import * as reze from "reze";
import * as cfg from "../../core/config.js";
import * as core from "../../core/engine.js";
import * as i18n from "../../core/i18n.js";
import { stripQuotes } from "../../core/utils.js";
import { clearPings, createPing, getActivePings, pruneExpiredPings, refreshPingFx } from "./pings.js";
import {
  clearBloodScentRadar,
  loadObjectives,
  precacheAssets,
  sendAlertRadar,
  sendBloodScentRadar,
  sendObjectiveRadar,
  tryAdvanceObjective,
} from "./radar.js";
import {
  PingKind,
  canBombDrop,
  canHostageAlert,
  canHostagePos,
  isEnabled,
  radarState,
  restoreRadarPrefs,
  togglePlayerRadar,
} from "./state.js";

export function getRadarState() {
  return {
    enabled: isEnabled(),
    objectiveIndex: radarState.objectiveIndex,
    objectiveCount: radarState.objectives.length,
    currentObjective:
      radarState.objectiveIndex < radarState.objectives.length
        ? radarState.objectives[radarState.objectiveIndex]
        : null,
    activePings: getActivePings(0),
    bloodScentTargetId: radarState.bloodScentTargetId,
    laserAlertActive: radarState.laserAlertActive,
  };
}

function printRadarStatus() {
  const s = getRadarState();
  const curLabel = s.currentObjective
    ? s.currentObjective.label || s.currentObjective.targetname || "?"
    : "-";
  reze.server.print("===== Radar & Tactical Pings Status =====");
  reze.server.print(
    `Enabled: ${s.enabled} | Objective: ${s.objectiveIndex}/${s.objectiveCount} (${curLabel}) | Native radar API: ${canHostagePos() || canHostageAlert() || canBombDrop() ? "yes" : "no"}`
  );
  reze.server.print(
    `Active pings: ${s.activePings.length} | BloodScent target: ${s.bloodScentTargetId} | LaserAlert: ${s.laserAlertActive}`
  );
  for (const pg of s.activePings) {
    reze.server.print(
      `  ping#${pg.id} ${pg.kind} "${pg.label}" team=${pg.team} owner=${pg.ownerName} slot=${pg.slotId} expiresIn=${Math.max(0, pg.expiresAt - reze.server.gameTime).toFixed(1)}s`
    );
  }
  reze.server.print("=========================================");
}

function handleRadarToggle(p) {
  const on = togglePlayerRadar(p.id);
  const state = i18n.t(p.id, on ? "hud.state_on" : "hud.state_off");
  p.chat(i18n.t(p.id, "radar.radar_toggled", { state }));
}

function handlePingCommand(p, argsRaw) {
  const tokens = String(argsRaw || "").trim().split(/\s+/).filter(Boolean);
  const kind = tokens.length > 0 ? tokens[0].toLowerCase() : PingKind.HOLD;
  createPing(p.id, kind);
}

export function initRadarPings() {
  if (radarState.initialized) return;
  radarState.initialized = true;

  precacheAssets();
  restoreRadarPrefs();
  loadObjectives();

  reze.on("map_start", () => {
    precacheAssets();
    loadObjectives();
  });

  core.on("trigger_activated", (ev) => {
    if (!ev) return;
    tryAdvanceObjective(ev.entityId || 0, ev.targetname || "");
  });
  reze.on("entity_use", (ev) => {
    if (!ev) return;
    tryAdvanceObjective(ev.entityId || (ev.entity && ev.entity.id) || 0, ev.entity ? ev.entity.targetname : "");
  });

  core.on("round_start", () => {
    loadObjectives();
    clearPings();
    clearBloodScentRadar();
  });
  core.on("round_end", () => {
    clearPings();
    clearBloodScentRadar();
  });
  reze.on("map_end", () => {
    clearPings();
    clearBloodScentRadar();
  });
  reze.on("before_reload", () => {
    clearPings();
  });

  reze.on("player_disconnect", (ev) => {
    radarState.nextPingAt.delete(ev.playerId);
    // Drop the slot's radar preference so a reused slot starts from the default
    radarState.radarPrefs[ev.playerId] = undefined;
  });

  core.on("tick_1hz", (ev) => {
    const tok = reze.perf.begin("radar.tick_1hz");
    try {
      const now = ev && Number.isFinite(ev.gameTime) ? ev.gameTime : reze.server.gameTime;
      radarState.tickParity += 1;

      pruneExpiredPings(now);
      for (const ping of radarState.activePings) {
        refreshPingFx(ping);
      }

      if (!isEnabled()) {
        radarState.laserAlertActive = false;
        return;
      }

      if (Boolean(cfg.get("radar_pings.objective_radar", true))) {
        sendObjectiveRadar();
      }

      if (radarState.tickParity % 2 === 0) {
        if (Boolean(cfg.get("radar_pings.alert_radar", true))) {
          sendAlertRadar();
        } else {
          radarState.laserAlertActive = false;
        }
        if (core.getState() === core.State.ACTIVE && Boolean(cfg.get("radar_pings.blood_scent", true))) {
          sendBloodScentRadar();
        }
      }
    } finally {
      reze.perf.end(tok);
    }
  });

  reze.registerCommand("reze_radar_status", () => {
    printRadarStatus();
  });

  reze.on("client_command", (ev) => {
    const p = ev.player;
    if (!p || !p.connected || p.bot) return;

    const cmd = String(ev.command || "").toLowerCase();
    if (cmd === "reze_ping") {
      ev.cancel();
      handlePingCommand(p, ev.args);
      return;
    }
    if (cmd === "reze_radar") {
      ev.cancel();
      handleRadarToggle(p);
      return;
    }

    if (cmd === "say" || cmd === "say_team") {
      const raw = stripQuotes(ev.args || "").trim();
      if (!raw.startsWith("/") && !raw.startsWith("!")) return;
      const parts = raw.slice(1).trim().split(/\s+/);
      const sub = (parts[0] || "").toLowerCase();
      if (sub === "ping") {
        ev.cancel();
        handlePingCommand(p, parts.slice(1).join(" "));
      } else if (sub === "radar") {
        ev.cancel();
        handleRadarToggle(p);
      }
    }
  });

  reze.server.log("[ReZE RadarPings] Minimap radar hijack & tactical pings initialized.");
}

import * as reze from "reze";
import * as cfg from "../../core/config.js";
import * as core from "../../core/engine.js";

export const SPR_SHOCKWAVE = "sprites/shockwave.spr";
export const SPR_GLOW = "sprites/glow01.spr";
export const SND_BLIP = "buttons/blip1.wav";
export const SND_BELL = "buttons/bell1.wav";

export const RADAR_SLOT_OBJECTIVE = 1;
export const RADAR_SLOT_ALERT = 10;
export const SLOT_FRIENDLY_BASE = 2;
export const SLOT_DANGER_BASE = 11;
export const MAX_PINGS_PER_TEAM = 4;
export const PING_TRACE_DIST = 2048;
export const OBJECTIVE_PROXIMITY = 140;

export const PingKind = Object.freeze({
  HOLD: "hold",
  BACK: "back",
  FLANK: "flank",
  BUTTON: "button",
  HEAL: "heal",
});

export const PING_STYLES = {
  [PingKind.HOLD]: { label: "HOLD HERE", color: { r: 60, g: 210, b: 255 }, danger: false },
  [PingKind.BACK]: { label: "FALL BACK!", color: { r: 255, g: 80, b: 50 }, danger: true },
  [PingKind.FLANK]: { label: "ZOMBIE FLANK!", color: { r: 255, g: 55, b: 55 }, danger: true },
  [PingKind.BUTTON]: { label: "PRESS BUTTON", color: { r: 255, g: 215, b: 40 }, danger: false },
  [PingKind.HEAL]: { label: "NEED HEAL / COVER", color: { r: 80, g: 255, b: 130 }, danger: false },
};

export const radarState = {
  initialized: false,
  sprShockwave: 0,
  sprGlow: 0,
  objectives: [],
  objectiveIndex: 0,
  tickParity: 0,
  laserAlertActive: false,
  bloodScentTargetId: 0,
  activePings: [],
  nextPingId: 1,
  nextPingAt: new Map(),
  radarPrefs: new Array(33).fill(undefined),
};

export function validOrigin(o) {
  return Boolean(o && Number.isFinite(o.x) && Number.isFinite(o.y) && Number.isFinite(o.z));
}

export function canHostagePos() {
  return Boolean(reze.radar && typeof reze.radar.hostagePos === "function");
}

export function canHostageAlert() {
  return Boolean(reze.radar && typeof reze.radar.hostageAlert === "function");
}

export function canBombDrop() {
  return Boolean(reze.radar && typeof reze.radar.bombDrop === "function");
}

export function canBombPickup() {
  return Boolean(reze.radar && typeof reze.radar.bombPickup === "function");
}

export function isEnabled() {
  return Boolean(cfg.get("radar_pings.enabled", true));
}

export function saveRadarPrefs() {
  const prefs = {};
  for (let i = 1; i <= 32; i++) {
    if (typeof radarState.radarPrefs[i] === "boolean") prefs[i] = radarState.radarPrefs[i];
  }
  reze.state.set("radar_pings.prefs", prefs);
}

export function restoreRadarPrefs() {
  const saved = reze.state.get("radar_pings.prefs");
  if (!saved || typeof saved !== "object") return;
  for (let i = 1; i <= 32; i++) {
    const v = saved[i];
    if (typeof v === "boolean") radarState.radarPrefs[i] = v;
  }
}

export function isPlayerRadarEnabled(playerId) {
  const id = Number(playerId) || 0;
  if (id < 1 || id > 32) return true;
  const v = radarState.radarPrefs[id];
  return typeof v === "boolean" ? v : true;
}

export function togglePlayerRadar(playerId) {
  const id = Number(playerId) || 0;
  if (id < 1 || id > 32) return false;
  const next = !isPlayerRadarEnabled(id);
  radarState.radarPrefs[id] = next;
  saveRadarPrefs();
  return next;
}

export function radarRecipients(teamFilter, includeBotsOverride = false) {
  const sim = includeBotsOverride || reze.state.get("reze.stress.simulateHumanBots") === true;
  const out = [];
  for (const p of reze.players.all()) {
    if (!p.connected || p.hltv) continue;
    if (!sim && p.bot) continue;
    if (teamFilter === core.Team.HUMAN && !core.isHuman(p.id)) continue;
    if (teamFilter === core.Team.ZOMBIE && !core.isZombie(p.id)) continue;
    if (!isPlayerRadarEnabled(p.id)) continue;
    out.push(p);
  }
  return out;
}

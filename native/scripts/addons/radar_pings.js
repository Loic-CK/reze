/**
 * ReZE Native — Minimap Radar Hijack & 1-Key 3D Tactical Pings (`addons/radar_pings.js`)
 *
 * - BSP Objective Radar (CT/Human radar slot 1): `reze.bsp.getObjectives()` sorted by
 *   `order` on map_start/round_start; `objectiveIndex` advances on `trigger_activated`
 *   / `entity_use` (targetname match, case-insensitive, or within 140u of the entity
 *   origin/centroid); current objective pinged every 1Hz via `reze.radar.hostagePos`.
 * - Laser Gauntlet / Boss Alert Blip (slot 10): every 2nd 1Hz tick, arena origin while
 *   `lasers.isGauntletActive()`, else the active boss entity/player origin, via
 *   `reze.radar.hostageAlert`.
 * - Zombie "Blood Scent" straggler radar: every 2nd 1Hz tick during ACTIVE, the alive
 *   human farthest from the group centroid is pinged to zombies via
 *   `reze.radar.bombDrop(z.id, origin, false)` (never planted); cleared with
 *   `reze.radar.bombPickup(0)` on round/map boundaries.
 * - 1-Key 3D Tactical Pings (`reze_ping`, `/ping [kind]`, `!ping [kind]`): crosshair
 *   `traceLine` raycast (2048u, +8z) or explicit position override; 5 ping styles with
 *   per-team slot routing (humans: hostagePos slots 2..5 / hostageAlert slots 11..14,
 *   zombies: bombDrop); beamCylinder + tempSprite + dlight FX refreshed on 1Hz, world
 *   sound on create, team chat + filtered DHUD notifications; max 4 pings/team with
 *   oldest evicted; per-player cooldown.
 * - Per-player radar toggle (`reze_radar`, `/radar`, `!radar`) persisted in
 *   `reze.state` under `radar_pings.prefs`; `reze_radar_status` server command.
 *
 * Native `reze.radar` (hostagePos/hostageKill/hostageAlert/bombDrop/bombPickup) is
 * merged concurrently by another worker; every call is guarded so this file parses
 * and runs cleanly before and after that API lands.
 */

import * as reze from "reze";
import * as cfg from "../core/config.js";
import * as core from "../core/engine.js";
import * as director from "../modules/director.js";
import * as hud from "../modules/hud.js";
import * as lasers from "./lasers.js";

// ============================================================================
// Constants & Assets (stock CS 1.6 GCF assets — safe to precache unconditionally)
// ============================================================================

const SPR_SHOCKWAVE = "sprites/shockwave.spr";
const SPR_GLOW = "sprites/glow01.spr";
const SND_BLIP = "buttons/blip1.wav";
const SND_BELL = "buttons/bell1.wav";

const RADAR_SLOT_OBJECTIVE = 1; // CT/Human objective blip
const RADAR_SLOT_ALERT = 10; // laser gauntlet / boss alert blip
const SLOT_FRIENDLY_BASE = 2; // hostagePos slots 2..5 (humans)
const SLOT_DANGER_BASE = 11; // hostageAlert slots 11..14 (humans)
const MAX_PINGS_PER_TEAM = 4;
const PING_TRACE_DIST = 2048;
const OBJECTIVE_PROXIMITY = 140;

export const PingKind = Object.freeze({
  HOLD: "hold",
  BACK: "back",
  FLANK: "flank",
  BUTTON: "button",
  HEAL: "heal",
});

const PING_STYLES = {
  [PingKind.HOLD]: { label: "HOLD HERE", color: { r: 60, g: 210, b: 255 }, danger: false },
  [PingKind.BACK]: { label: "FALL BACK!", color: { r: 255, g: 80, b: 50 }, danger: true },
  [PingKind.FLANK]: { label: "ZOMBIE FLANK!", color: { r: 255, g: 55, b: 55 }, danger: true },
  [PingKind.BUTTON]: { label: "PRESS BUTTON", color: { r: 255, g: 215, b: 40 }, danger: false },
  [PingKind.HEAL]: { label: "NEED HEAL / COVER", color: { r: 80, g: 255, b: 130 }, danger: false },
};

// ============================================================================
// State
// ============================================================================

let initialized = false;
let sprShockwave = 0;
let sprGlow = 0;

// BSP objective tracking
let objectives = []; // sorted by order ascending
let objectiveIndex = 0;

// Radar broadcast state
let tickParity = 0;
let laserAlertActive = false;
let bloodScentTargetId = 0;

// Tactical pings
let activePings = []; // { id, kind, label, color, team, ownerId, ownerName, pos, expiresAt, slotId }
let nextPingId = 1;
const nextPingAt = new Map(); // playerId -> gameTime

// Per-player radar toggle prefs (persisted via reze.state)
const radarPrefs = new Array(33).fill(undefined); // slot -> boolean | undefined (default true)

// ============================================================================
// Helpers
// ============================================================================

function stripQuotes(s) {
  const t = String(s || "").trim();
  if (t.length >= 2 && t.startsWith('"') && t.endsWith('"')) {
    return t.slice(1, -1).trim();
  }
  return t;
}

function validOrigin(o) {
  return Boolean(
    o &&
      Number.isFinite(o.x) &&
      Number.isFinite(o.y) &&
      Number.isFinite(o.z)
  );
}

// Accepts {x,y,z} or [x,y,z]; returns a fresh Vec3 or null
function toVec3(v) {
  if (!v) return null;
  if (Array.isArray(v)) {
    if (v.length >= 3 && v.slice(0, 3).every((n) => Number.isFinite(n))) {
      return { x: v[0], y: v[1], z: v[2] };
    }
    return null;
  }
  if (typeof v === "object" && validOrigin(v)) {
    return { x: v.x, y: v.y, z: v.z };
  }
  return null;
}

// Entity origin/centroid reference point for objective proximity matching
function entityRefPos(ent) {
  if (!ent || !validOrigin(ent.origin)) return null;
  const o = ent.origin;
  const mins = ent.mins;
  const maxs = ent.maxs;
  if (mins && maxs && validOrigin(mins) && validOrigin(maxs)) {
    return {
      x: o.x + (mins.x + maxs.x) / 2,
      y: o.y + (mins.y + maxs.y) / 2,
      z: o.z + (mins.z + maxs.z) / 2,
    };
  }
  return { x: o.x, y: o.y, z: o.z };
}

// reze.radar guards (native API lands concurrently — never assume it exists)
function canHostagePos() {
  return Boolean(reze.radar && typeof reze.radar.hostagePos === "function");
}

function canHostageAlert() {
  return Boolean(reze.radar && typeof reze.radar.hostageAlert === "function");
}

function canBombDrop() {
  return Boolean(reze.radar && typeof reze.radar.bombDrop === "function");
}

function canBombPickup() {
  return Boolean(reze.radar && typeof reze.radar.bombPickup === "function");
}

// Connected, non-HLTV players (optionally restricted to a logical team).
// Stress-driver flag: when `simulateHumanBots` is on, bots are included too.
function radarRecipients(teamFilter) {
  const sim = reze.state.get("reze.stress.simulateHumanBots") === true;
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

// ============================================================================
// Precaching
// ============================================================================

function precacheAssets() {
  // Stock sprites/sounds live in the valve/cstrike GCFs — precache unconditionally
  sprShockwave = reze.server.precacheModel(SPR_SHOCKWAVE);
  sprGlow = reze.server.precacheModel(SPR_GLOW);
  reze.server.precacheSound(SND_BLIP);
  reze.server.precacheSound(SND_BELL);
}

// ============================================================================
// BSP Objective Tracking
// ============================================================================

function loadObjectives() {
  objectives = [];
  objectiveIndex = 0;
  if (reze.bsp && typeof reze.bsp.getObjectives === "function") {
    const raw = reze.bsp.getObjectives();
    if (Array.isArray(raw)) {
      objectives = raw
        .filter((o) => o && typeof o === "object")
        .slice()
        .sort((a, b) => (Number(a.order) || 0) - (Number(b.order) || 0));
    }
  }
}

// Advance objectiveIndex past the first uncompleted objective (idx >= objectiveIndex)
// whose targetname matches case-insensitively OR whose position is within 140u of the
// entity's origin/centroid.
function tryAdvanceObjective(entityId, targetname) {
  if (objectiveIndex >= objectives.length) return;
  const ent = entityId > 0 ? reze.entities.byId(entityId) : null;
  const refPos = entityRefPos(ent);
  const tn = String(targetname || "").toLowerCase();

  for (let idx = objectiveIndex; idx < objectives.length; idx++) {
    const obj = objectives[idx];
    if (!obj) continue;
    let match = false;
    if (tn && obj.targetname && String(obj.targetname).toLowerCase() === tn) {
      match = true;
    } else if (refPos && validOrigin(obj.position) && reze.vec.distance(obj.position, refPos) <= OBJECTIVE_PROXIMITY) {
      match = true;
    }
    if (match) {
      objectiveIndex = Math.min(objectives.length, idx + 1);
      const label = obj.label || obj.targetname || `Objective ${idx + 1}`;
      reze.hud.chat(0, `^4[ReZE]^1 Radar objective ^3${objectiveIndex}/${objectives.length}^1: ^4${label}^1.`);
      break;
    }
  }
}

// CT/Human objective radar — current objective on hostage slot 1, every 1Hz tick
function sendObjectiveRadar() {
  if (objectiveIndex >= objectives.length) return;
  if (!canHostagePos()) return;
  const cur = objectives[objectiveIndex];
  if (!cur || !validOrigin(cur.position)) return;
  for (const p of radarRecipients(core.Team.HUMAN)) {
    reze.radar.hostagePos(p.id, RADAR_SLOT_OBJECTIVE, cur.position, 1);
  }
}

// ============================================================================
// Laser Gauntlet / Boss Alert Blip (slot 10)
// ============================================================================

function sendAlertRadar() {
  laserAlertActive = false;
  if (!canHostageAlert()) return;

  let origin = null;

  // Priority 1: active Laser Gauntlet arena
  if (lasers.isGauntletActive()) {
    const st = lasers.getGauntletState();
    if (st && st.arena && validOrigin(st.arena.origin)) {
      origin = st.arena.origin;
      laserAlertActive = true;
    }
  }

  // Priority 2: active boss entity / player boss
  if (!origin) {
    const boss = director.getBossState();
    if (boss && boss.active && boss.ent > 0) {
      const ent = reze.entities.byId(boss.ent);
      const pl = reze.players.byId(boss.ent);
      if (ent && ent.valid && validOrigin(ent.origin)) {
        origin = ent.origin;
      } else if (pl && pl.connected && validOrigin(pl.origin)) {
        origin = pl.origin;
      }
    }
  }

  if (!origin) return;
  for (const p of radarRecipients(core.Team.HUMAN)) {
    reze.radar.hostageAlert(p.id, RADAR_SLOT_ALERT, origin);
  }
}

// ============================================================================
// Zombie "Blood Scent" Straggler Radar
// ============================================================================

export function findBloodScentTarget() {
  const humans = reze.players.alive().filter((p) => core.isHuman(p.id));
  if (humans.length === 0) return null;

  if (humans.length === 1) {
    const h = humans[0];
    return { id: h.id, name: h.name, origin: { ...h.origin }, isolationDist: 0 };
  }

  // 2D/3D centroid of alive humans; pick the farthest (most isolated) human
  let cx = 0;
  let cy = 0;
  let cz = 0;
  for (const h of humans) {
    cx += h.origin.x;
    cy += h.origin.y;
    cz += h.origin.z;
  }
  const centroid = { x: cx / humans.length, y: cy / humans.length, z: cz / humans.length };

  let best = null;
  let bestDist = -1;
  for (const h of humans) {
    const d = reze.vec.distance(h.origin, centroid);
    if (d > bestDist) {
      bestDist = d;
      best = h;
    }
  }
  if (!best) return null;
  return { id: best.id, name: best.name, origin: { ...best.origin }, isolationDist: bestDist };
}

function sendBloodScentRadar() {
  const target = findBloodScentTarget();
  bloodScentTargetId = target ? target.id : 0;

  for (const z of radarRecipients(core.Team.ZOMBIE)) {
    if (target && canBombDrop()) {
      // NEVER planted=true — this is a straggler blip, not a bomb site
      reze.radar.bombDrop(z.id, target.origin, false);
    } else if (canBombPickup()) {
      reze.radar.bombPickup(z.id);
    }
  }
}

function clearBloodScentRadar() {
  bloodScentTargetId = 0;
  if (canBombPickup()) {
    reze.radar.bombPickup(0);
  }
}

// ============================================================================
// 1-Key 3D Tactical Pings
// ============================================================================

function pruneExpiredPings(now) {
  if (activePings.length === 0) return;
  activePings = activePings.filter((pg) => pg.expiresAt > now);
}

// Crosshair aim point: trace from eye along viewAngles up to 2048u, +8z on the hit
function getAimPingPos(p) {
  const eye = {
    x: p.origin.x + (p.viewOfs ? p.viewOfs.x : 0),
    y: p.origin.y + (p.viewOfs ? p.viewOfs.y : 0),
    z: p.origin.z + (p.viewOfs ? p.viewOfs.z : 0),
  };
  const pitch = (p.viewAngles.x * Math.PI) / 180.0;
  const yaw = (p.viewAngles.y * Math.PI) / 180.0;
  const cosP = Math.cos(pitch);
  const fwd = { x: Math.cos(yaw) * cosP, y: Math.sin(yaw) * cosP, z: -Math.sin(pitch) };
  const end = {
    x: eye.x + fwd.x * PING_TRACE_DIST,
    y: eye.y + fwd.y * PING_TRACE_DIST,
    z: eye.z + fwd.z * PING_TRACE_DIST,
  };
  const tr = reze.entities.traceLine(eye, end, p.id, false);
  const hit = tr && tr.endPos ? tr.endPos : end;
  return { x: hit.x, y: hit.y, z: hit.z + 8 };
}

function spawnPingFx(ping) {
  const c = ping.color;
  if (sprShockwave > 0) {
    reze.fx.beamCylinder(ping.pos, 90, sprShockwave, { lifeTenths: 12, width: 14, color: c, brightness: 240 });
  }
  if (sprGlow > 0) {
    reze.fx.tempSprite(ping.pos, sprGlow, 12, 230);
  }
  reze.fx.dlight(ping.pos, 26, c, 12, 20);
  const snd = PING_STYLES[ping.kind].danger ? SND_BELL : SND_BLIP;
  reze.sound.emitAt(ping.pos, snd, 0.85, 0.8, 0, 100);
}

// Re-render ping world FX while unexpired (called on every 1Hz tick)
function refreshPingFx(ping) {
  const c = ping.color;
  if (sprShockwave > 0) {
    reze.fx.beamCylinder(ping.pos, 90, sprShockwave, { lifeTenths: 12, width: 14, color: c, brightness: 240 });
  }
  if (sprGlow > 0) {
    reze.fx.tempSprite(ping.pos, sprGlow, 12, 230);
  }
  reze.fx.dlight(ping.pos, 26, c, 12, 20);
}

// Radar blip routing per team: humans -> hostagePos (friendly 2..5) / hostageAlert
// (danger 11..14); zombies -> bombDrop (never planted)
function emitPingRadar(ping) {
  const danger = PING_STYLES[ping.kind].danger;
  for (const m of reze.players.all()) {
    if (!m.connected || m.bot || m.hltv) continue;
    if (core.getTeam(m.id) !== ping.team) continue;
    if (!isPlayerRadarEnabled(m.id)) continue;

    if (ping.team === core.Team.ZOMBIE) {
      if (canBombDrop()) {
        reze.radar.bombDrop(m.id, ping.pos, false);
      }
    } else if (danger) {
      if (canHostageAlert()) {
        reze.radar.hostageAlert(m.id, ping.slotId, ping.pos);
      }
    } else if (canHostagePos()) {
      reze.radar.hostagePos(m.id, ping.slotId, ping.pos, 1);
    }
  }
}

// Team chat + filtered DHUD notification (skip bots/HLTV, honor per-player HUD toggle)
function notifyPing(p, ping) {
  const dist = Math.round(reze.vec.distance(p.origin, ping.pos));
  for (const m of reze.players.all()) {
    if (!m.connected || m.bot || m.hltv) continue;
    if (core.getTeam(m.id) !== ping.team) continue;
    reze.hud.chat(m.id, `^4[PING]^1 ^3${p.name}^1: ^4${ping.label}^1 (${dist}u)`);
    if (hud.isHudEnabled(m.id)) {
      reze.hud.dhud(
        m.id,
        { r: ping.color.r, g: ping.color.g, b: ping.color.b, x: -1.0, y: 0.34, holdTime: 2.5, fadeIn: 0.05, fadeOut: 0.3 },
        `[PING] ${ping.label}`
      );
    }
  }
}

/**
 * Creates a 3D tactical ping for `playerId`. `kind` must be one of `PingKind`
 * (unknown kinds fall back to "hold"). `posOverride` ({x,y,z} or [x,y,z]) skips
 * the aim raycast. Returns the ping record, or null when invalid/on cooldown.
 */
export function createPing(playerId, kind = "hold", posOverride = null) {
  const p = reze.players.byId(playerId);
  if (!p || !p.connected || !p.alive) return null;
  const team = core.getTeam(p.id);
  if (team !== core.Team.HUMAN && team !== core.Team.ZOMBIE) return null;

  const styleKey = Object.prototype.hasOwnProperty.call(PING_STYLES, kind) ? kind : PingKind.HOLD;
  const style = PING_STYLES[styleKey];

  // Per-player cooldown
  const now = reze.server.gameTime;
  const cooldown = Math.max(0, Number(cfg.get("radar_pings.ping_cooldown", 3.0)));
  const nextAt = nextPingAt.get(p.id) || 0;
  if (now < nextAt) {
    p.chat(`^4[ReZE]^1 Ping cooldown — wait ^3${Math.ceil(nextAt - now)}s^1.`);
    return null;
  }

  // Ping position: explicit override or crosshair traceLine (+8z)
  const ov = toVec3(posOverride);
  const pos = ov || getAimPingPos(p);

  // Max 4 active pings per team — evict the oldest
  const duration = Math.max(0.5, Number(cfg.get("radar_pings.ping_duration", 6.0)));
  pruneExpiredPings(now);
  const teamPings = activePings.filter((pg) => pg.team === team);
  if (teamPings.length >= MAX_PINGS_PER_TEAM) {
    teamPings.sort((a, b) => a.expiresAt - b.expiresAt || a.id - b.id);
    const oldest = teamPings[0];
    activePings.splice(activePings.indexOf(oldest), 1);
  }

  // Radar slot routing (humans only; zombies use bombDrop with slotId 0)
  let slotId = 0;
  if (team === core.Team.HUMAN) {
    const sameCategory = activePings.filter(
      (pg) => pg.team === team && PING_STYLES[pg.kind].danger === style.danger
    ).length;
    const base = style.danger ? SLOT_DANGER_BASE : SLOT_FRIENDLY_BASE;
    slotId = base + Math.min(MAX_PINGS_PER_TEAM - 1, sameCategory);
  }

  const ping = {
    id: nextPingId++,
    kind: styleKey,
    label: style.label,
    color: { ...style.color },
    team,
    ownerId: p.id,
    ownerName: p.name,
    pos,
    expiresAt: now + duration,
    slotId,
  };
  activePings.push(ping);
  nextPingAt.set(p.id, now + cooldown);

  emitPingRadar(ping);
  spawnPingFx(ping);
  notifyPing(p, ping);
  return ping;
}

export function getActivePings(team = 0) {
  pruneExpiredPings(reze.server.gameTime);
  const t = Number(team) || 0;
  if (t <= 0) return activePings.slice();
  return activePings.filter((pg) => pg.team === t);
}

export function clearPings() {
  activePings = [];
  nextPingAt.clear();
}

// ============================================================================
// Public State & Toggles
// ============================================================================

export function isEnabled() {
  return Boolean(cfg.get("radar_pings.enabled", true));
}

export function getRadarState() {
  return {
    enabled: isEnabled(),
    objectiveIndex,
    objectiveCount: objectives.length,
    currentObjective: objectiveIndex < objectives.length ? objectives[objectiveIndex] : null,
    activePings: getActivePings(0),
    bloodScentTargetId,
    laserAlertActive,
  };
}

function saveRadarPrefs() {
  const prefs = {};
  for (let i = 1; i <= 32; i++) {
    if (typeof radarPrefs[i] === "boolean") prefs[i] = radarPrefs[i];
  }
  reze.state.set("radar_pings.prefs", prefs);
}

function restoreRadarPrefs() {
  const saved = reze.state.get("radar_pings.prefs");
  if (!saved || typeof saved !== "object") return;
  for (let i = 1; i <= 32; i++) {
    const v = saved[i];
    if (typeof v === "boolean") radarPrefs[i] = v;
  }
}

export function isPlayerRadarEnabled(playerId) {
  const id = Number(playerId) || 0;
  if (id < 1 || id > 32) return true;
  const v = radarPrefs[id];
  return typeof v === "boolean" ? v : true;
}

export function togglePlayerRadar(playerId) {
  const id = Number(playerId) || 0;
  if (id < 1 || id > 32) return false;
  const next = !isPlayerRadarEnabled(id);
  radarPrefs[id] = next;
  saveRadarPrefs();
  return next;
}

// ============================================================================
// Commands
// ============================================================================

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
  p.chat(`^4[ReZE]^1 Radar blips are now ^3${on ? "ON" : "OFF"}^1 for you.`);
}

function handlePingCommand(p, argsRaw) {
  const tokens = String(argsRaw || "").trim().split(/\s+/).filter(Boolean);
  const kind = tokens.length > 0 ? tokens[0].toLowerCase() : PingKind.HOLD;
  createPing(p.id, kind);
}

// ============================================================================
// Initialization & Lifecycle
// ============================================================================

export function initRadarPings() {
  if (initialized) return;
  initialized = true;

  precacheAssets();
  restoreRadarPrefs();
  loadObjectives();

  reze.on("map_start", () => {
    precacheAssets();
    loadObjectives();
  });

  // Objective advancement on map triggers (director emits trigger_activated) and
  // direct entity_use hooks
  core.on("trigger_activated", (ev) => {
    if (!ev) return;
    tryAdvanceObjective(ev.entityId || 0, ev.targetname || "");
  });
  reze.on("entity_use", (ev) => {
    if (!ev) return;
    tryAdvanceObjective(ev.entityId || (ev.entity && ev.entity.id) || 0, ev.entity ? ev.entity.targetname : "");
  });

  // Round/map lifecycle cleanup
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
    nextPingAt.delete(ev.playerId);
  });

  // Consolidated 1Hz radar tick
  core.on("tick_1hz", (ev) => {
    const tok = reze.perf.begin("radar.tick_1hz");
    try {
      const now = ev && Number.isFinite(ev.gameTime) ? ev.gameTime : reze.server.gameTime;
      tickParity += 1;

      // Refresh / prune tactical ping visuals
      pruneExpiredPings(now);
      for (const ping of activePings) {
        refreshPingFx(ping);
      }

      if (!isEnabled()) {
        laserAlertActive = false;
        return;
      }

      // BSP objective radar (CT slot 1) — every 1Hz tick
      if (Boolean(cfg.get("radar_pings.objective_radar", true))) {
        sendObjectiveRadar();
      }

      // Every 2nd 1Hz tick: laser/boss alert (slot 10) + zombie blood-scent radar
      if (tickParity % 2 === 0) {
        if (Boolean(cfg.get("radar_pings.alert_radar", true))) {
          sendAlertRadar();
        } else {
          laserAlertActive = false;
        }
        if (core.getState() === core.State.ACTIVE && Boolean(cfg.get("radar_pings.blood_scent", true))) {
          sendBloodScentRadar();
        }
      }
    } finally {
      reze.perf.end(tok);
    }
  });

  // Server / RCON console command
  reze.registerCommand("reze_radar_status", () => {
    printRadarStatus();
  });

  // In-game client commands + chat aliases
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

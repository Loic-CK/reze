import * as reze from "reze";
import * as cfg from "../../core/config.js";
import * as core from "../../core/engine.js";
import * as i18n from "../../core/i18n.js";
import { getAimPoint, toVec3 } from "../../core/utils.js";
import * as hud from "../../modules/hud.js";
import {
  MAX_PINGS_PER_TEAM,
  PING_STYLES,
  PING_TRACE_DIST,
  PingKind,
  SLOT_DANGER_BASE,
  SLOT_FRIENDLY_BASE,
  SND_BELL,
  SND_BLIP,
  canBombDrop,
  canHostageAlert,
  canHostagePos,
  isPlayerRadarEnabled,
  radarState,
} from "./state.js";

export function pruneExpiredPings(now) {
  if (radarState.activePings.length === 0) return;
  const expired = radarState.activePings.filter((pg) => pg.expiresAt <= now);
  radarState.activePings = radarState.activePings.filter((pg) => pg.expiresAt > now);
  if (expired.length > 0) clearExpiredPingRadar(expired);
}

// Expired CT blips linger on client radars until their slot is killed, so
// clear the slot the moment a human-team ping expires.
function clearExpiredPingRadar(expired) {
  if (!canHostagePos() && !canHostageAlert()) return;
  for (const ping of expired) {
    if (ping.team !== core.Team.HUMAN || !ping.slotId) continue;
    for (const m of reze.players.all()) {
      if (!m.connected || m.bot || m.hltv) continue;
      if (core.getTeam(m.id) !== ping.team) continue;
      if (!isPlayerRadarEnabled(m.id)) continue;
      reze.radar.hostageKill(m.id, ping.slotId);
    }
  }
}

export function refreshPingFx(ping) {
  const c = ping.color;
  if (radarState.sprShockwave > 0) {
    reze.fx.beamCylinder(ping.pos, 90, radarState.sprShockwave, {
      lifeTenths: 12,
      width: 14,
      color: c,
      brightness: 240,
    });
  }
  if (radarState.sprGlow > 0) {
    reze.fx.tempSprite(ping.pos, radarState.sprGlow, 12, 230);
  }
  reze.fx.dlight(ping.pos, 26, c, 12, 20);
}

function spawnPingFx(ping) {
  refreshPingFx(ping);
  const snd = PING_STYLES[ping.kind].danger ? SND_BELL : SND_BLIP;
  reze.sound.emitAt(ping.pos, snd, 0.85, 0.8, 0, 100);
}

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

function notifyPing(p, ping) {
  const dist = Math.round(reze.vec.distance(p.origin, ping.pos));
  for (const m of reze.players.all()) {
    if (!m.connected || m.bot || m.hltv) continue;
    if (core.getTeam(m.id) !== ping.team) continue;
    reze.hud.chat(m.id, i18n.t(m.id, "radar.ping_chat", { name: p.name, label: ping.label, dist }));
    hud.showToast(m.id, i18n.t(m.id, "radar.ping_toast", { name: p.name, label: ping.label, dist }), 2.5);
  }
}

export function createPing(playerId, kind = "hold", posOverride = null) {
  const p = reze.players.byId(playerId);
  if (!p || !p.connected || !p.alive) return null;
  const team = core.getTeam(p.id);
  if (team !== core.Team.HUMAN && team !== core.Team.ZOMBIE) return null;

  const styleKey = Object.prototype.hasOwnProperty.call(PING_STYLES, kind) ? kind : PingKind.HOLD;
  const style = PING_STYLES[styleKey];

  const now = reze.server.gameTime;
  const cooldown = Math.max(0, Number(cfg.get("radar_pings.ping_cooldown", 3.0)));
  const nextAt = radarState.nextPingAt.get(p.id) || 0;
  if (now < nextAt) {
    p.chat(i18n.t(p.id, "radar.ping_cooldown", { seconds: Math.ceil(nextAt - now) }));
    return null;
  }

  const ov = toVec3(posOverride);
  const pos = ov || getAimPoint(p, PING_TRACE_DIST, 8) || { x: p.origin.x, y: p.origin.y, z: p.origin.z + 8 };

  const duration = Math.max(0.5, Number(cfg.get("radar_pings.ping_duration", 6.0)));
  pruneExpiredPings(now);
  const teamPings = radarState.activePings.filter((pg) => pg.team === team);
  if (teamPings.length >= MAX_PINGS_PER_TEAM) {
    teamPings.sort((a, b) => a.expiresAt - b.expiresAt || a.id - b.id);
    const oldest = teamPings[0];
    radarState.activePings.splice(radarState.activePings.indexOf(oldest), 1);
  }

  let slotId = 0;
  if (team === core.Team.HUMAN) {
    // Allocate the lowest unused slot in this category's range so concurrent
    // pings never share a radar slot (expired pings are already pruned).
    const base = style.danger ? SLOT_DANGER_BASE : SLOT_FRIENDLY_BASE;
    const usedSlots = new Set(
      radarState.activePings
        .filter(
          (pg) =>
            pg.team === team &&
            pg.slotId >= base &&
            pg.slotId < base + MAX_PINGS_PER_TEAM
        )
        .map((pg) => pg.slotId)
    );
    slotId = base;
    while (usedSlots.has(slotId)) slotId += 1;
  }

  const ping = {
    id: radarState.nextPingId++,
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
  radarState.activePings.push(ping);
  radarState.nextPingAt.set(p.id, now + cooldown);

  emitPingRadar(ping);
  spawnPingFx(ping);
  notifyPing(p, ping);
  return ping;
}

export function getActivePings(team = 0) {
  pruneExpiredPings(reze.server.gameTime);
  const t = Number(team) || 0;
  if (t <= 0) return radarState.activePings.slice();
  return radarState.activePings.filter((pg) => pg.team === t);
}

export function clearPings() {
  radarState.activePings = [];
  radarState.nextPingAt.clear();
}

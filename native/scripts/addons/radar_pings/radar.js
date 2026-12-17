import * as reze from "reze";
import * as core from "../../core/engine.js";
import * as i18n from "../../core/i18n.js";
import { centroidOf } from "../../core/utils.js";
import * as director from "../../modules/director.js";
import * as lasers from "../lasers.js";
import {
  OBJECTIVE_PROXIMITY,
  RADAR_SLOT_ALERT,
  RADAR_SLOT_OBJECTIVE,
  SND_BELL,
  SND_BLIP,
  SPR_GLOW,
  SPR_SHOCKWAVE,
  canBombDrop,
  canBombPickup,
  canHostageAlert,
  canHostagePos,
  radarRecipients,
  radarState,
  validOrigin,
} from "./state.js";

export function precacheAssets() {
  radarState.sprShockwave = reze.server.precacheModel(SPR_SHOCKWAVE);
  radarState.sprGlow = reze.server.precacheModel(SPR_GLOW);
  reze.server.precacheSound(SND_BLIP);
  reze.server.precacheSound(SND_BELL);
}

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

export function loadObjectives() {
  radarState.objectives = [];
  radarState.objectiveIndex = 0;
  if (reze.bsp && typeof reze.bsp.getObjectives === "function") {
    const raw = reze.bsp.getObjectives();
    if (Array.isArray(raw)) {
      radarState.objectives = raw
        .filter((o) => o && typeof o === "object")
        .slice()
        .sort((a, b) => (Number(a.order) || 0) - (Number(b.order) || 0));
    }
  }
}

export function tryAdvanceObjective(entityId, targetname) {
  if (radarState.objectiveIndex >= radarState.objectives.length) return;
  const ent = entityId > 0 ? reze.entities.byId(entityId) : null;
  const refPos = entityRefPos(ent);
  const tn = String(targetname || "").toLowerCase();

  for (let idx = radarState.objectiveIndex; idx < radarState.objectives.length; idx++) {
    const obj = radarState.objectives[idx];
    if (!obj) continue;
    let match = false;
    if (tn && obj.targetname && String(obj.targetname).toLowerCase() === tn) {
      match = true;
    } else if (
      refPos &&
      validOrigin(obj.position) &&
      reze.vec.distance(obj.position, refPos) <= OBJECTIVE_PROXIMITY
    ) {
      match = true;
    }
    if (match) {
      radarState.objectiveIndex = Math.min(radarState.objectives.length, idx + 1);
      const label = obj.label || obj.targetname || `Objective ${idx + 1}`;
      i18n.broadcastChat("radar.objective_advance", {
        index: radarState.objectiveIndex,
        total: radarState.objectives.length,
        label,
      });
      break;
    }
  }
}

export function sendObjectiveRadar() {
  if (radarState.objectiveIndex >= radarState.objectives.length) return;
  if (!canHostagePos()) return;
  const cur = radarState.objectives[radarState.objectiveIndex];
  if (!cur || !validOrigin(cur.position)) return;
  for (const p of radarRecipients(core.Team.HUMAN)) {
    reze.radar.hostagePos(p.id, RADAR_SLOT_OBJECTIVE, cur.position, 1);
  }
}

export function sendAlertRadar() {
  radarState.laserAlertActive = false;
  if (!canHostageAlert()) return;

  let origin = null;
  if (lasers.isGauntletActive()) {
    const st = lasers.getGauntletState();
    if (st && st.arena && validOrigin(st.arena.origin)) {
      origin = st.arena.origin;
      radarState.laserAlertActive = true;
    }
  }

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

export function findBloodScentTarget() {
  const humans = reze.players.alive().filter((p) => core.isHuman(p.id));
  if (humans.length === 0) return null;
  if (humans.length === 1) {
    const h = humans[0];
    return { id: h.id, name: h.name, origin: { ...h.origin }, isolationDist: 0 };
  }

  const centroid = centroidOf(humans.map((h) => h.origin));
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

export function sendBloodScentRadar() {
  const target = findBloodScentTarget();
  radarState.bloodScentTargetId = target ? target.id : 0;

  // An active zombie tactical ping already occupies the bombDrop channel;
  // skip the blood-scent bomb marker so the two never fight for it.
  const zombiePingActive = radarState.activePings.some((pg) => pg.team === core.Team.ZOMBIE);

  for (const z of radarRecipients(core.Team.ZOMBIE)) {
    if (target && canBombDrop()) {
      if (!zombiePingActive) {
        reze.radar.bombDrop(z.id, target.origin, false);
      }
    } else if (canBombPickup()) {
      reze.radar.bombPickup(z.id);
    }
  }
}

export function clearBloodScentRadar() {
  radarState.bloodScentTargetId = 0;
  if (canBombPickup()) {
    reze.radar.bombPickup(0);
  }
}

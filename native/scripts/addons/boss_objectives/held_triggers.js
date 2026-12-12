import * as reze from "reze";
import * as cfg from "../../core/config.js";
import * as core from "../../core/engine.js";
import * as zoneEditor from "../../modules/zone_editor.js";
import { objectiveState } from "./runtime_state.js";
import { broadcastDhud } from "./support.js";

// True while replayHeldTrigger runs: replay re-enters handleMapTriggerPre
// synchronously, and interception must stay off for the replayed triggers.
let replaySuppressing = false;

function isBossesEnabled() {
  return Boolean(cfg.get("bosses.enabled", true));
}

export function syncHoldZones(zones) {
  objectiveState.holdZonesRegistry = [...(zones || [])].filter(
    (z) => z && z.holdMapTrigger && z.trigger === "bsp_trigger"
  );
}

export function holdMapTriggerForZone(zone, ent, activatorId = 0) {
  if (!zone || !zone.id) return false;
  objectiveState.heldTriggers.set(zone.id, {
    zoneId: zone.id,
    entId: ent ? ent.id : 0,
    target: String((ent && ent.target) || ""),
    targetname: String((ent && ent.targetname) || ""),
    activatorId: activatorId || 0,
    heldAt: reze.server.gameTime,
  });
  if (ent && ent.id > 0) {
    objectiveState.heldEntityIds.add(ent.id);
  }
  reze.hud.chat(0, "^4[ReZE]^1 ^3MAP TIMER HELD!^1 Defeat the boss to resume the escape!");
  broadcastDhud("TIMER HELD — DEFEAT THE BOSS FIRST!", { r: 255, g: 180, b: 40 }, 3.0);
  return true;
}

export function isHeldTriggerZone(zoneId) {
  return objectiveState.heldTriggers.has(zoneId);
}

export function getHeldTriggerCount() {
  return objectiveState.heldTriggers.size;
}

function resolveReplayActivator(held) {
  const actId = held && held.activatorId ? held.activatorId : 0;
  if (actId >= 1) {
    const p = reze.players.byId(actId);
    if (p && p.connected) return actId;
  }
  const alive = reze.players.alive();
  for (const p of alive) {
    if (p && p.connected && core.isHuman(p.id)) return p.id;
  }
  return 0;
}

function replayHeldTrigger(held) {
  if (!held) return;
  const actId = resolveReplayActivator(held);
  let replayed = false;
  if (held.entId > 0 && typeof reze.entities.useEntity === "function") {
    try {
      replayed = reze.entities.useEntity(held.entId, actId) !== false;
    } catch (err) {
      reze.server.error(`[ReZE BossObjectives] useEntity replay error: ${err}`);
    }
  }
  if (!replayed) {
    const fireName = held.targetname || held.target;
    if (fireName && typeof reze.entities.fireTargets === "function") {
      try {
        reze.entities.fireTargets(fireName, actId);
      } catch (err) {
        reze.server.error(`[ReZE BossObjectives] fireTargets replay error: ${err}`);
      }
    }
  }
}

export function consumeAndReplayHeldTrigger(zoneId) {
  const held = zoneId != null ? objectiveState.heldTriggers.get(zoneId) : null;
  if (!held) return false;
  objectiveState.heldTriggers.delete(held.zoneId);
  if (held.entId > 0) objectiveState.heldEntityIds.delete(held.entId);
  objectiveState.completedHoldZones.add(held.zoneId);
  replayHeldTrigger(held);
  return true;
}

export function releaseAndReplayHeldTriggers(shouldReplay) {
  const toReplay = shouldReplay ? Array.from(objectiveState.heldTriggers.values()) : [];
  objectiveState.heldTriggers.clear();
  objectiveState.heldEntityIds.clear();
  objectiveState.completedHoldZones.clear();
  if (toReplay.length === 0) return;
  // Suppress interception during replay: replayHeldTrigger re-enters
  // handleMapTriggerPre synchronously, and with completedHoldZones just
  // cleared it would cancel the replayed triggers and soft-lock the map.
  replaySuppressing = true;
  try {
    for (const held of toReplay) {
      replayHeldTrigger(held);
    }
  } finally {
    replaySuppressing = false;
  }
}

export function resetHeldTriggers() {
  objectiveState.heldTriggers.clear();
  objectiveState.heldEntityIds.clear();
  objectiveState.completedHoldZones.clear();
}

export function handleMapTriggerPre(ev) {
  if (replaySuppressing) return;
  // With bosses disabled no boss can ever release the hold, so cancelling
  // triggers here would soft-lock the map forever.
  if (!isBossesEnabled()) return;
  if (!ev || ev.cancelled || !ev.entity) return;
  if (objectiveState.heldEntityIds.has(ev.entity.id)) {
    ev.cancel();
    return;
  }
  for (const z of objectiveState.holdZonesRegistry) {
    if (objectiveState.completedHoldZones.has(z.id)) continue;
    if (
      typeof zoneEditor.matchesBspSource === "function" &&
      zoneEditor.matchesBspSource(z.bspTargetname, ev.entity)
    ) {
      ev.cancel();
      return;
    }
  }
}

function warnHeldActivator(playerId) {
  if (!(playerId >= 1)) return;
  const p = reze.players.byId(playerId);
  if (!p || !p.connected || !p.alive || p.bot || p.hltv) return;
  const now = reze.server.gameTime;
  if (now - objectiveState.lastHoldWarnAt < 2.0) return;
  objectiveState.lastHoldWarnAt = now;
  p.chat("^4[ReZE]^1 ^3TIMER HELD!^1 Defeat the boss before activating this again!");
}

export function handleHeldEntityUse(ev) {
  if (!ev || !ev.entity || !objectiveState.heldEntityIds.has(ev.entity.id)) return;
  ev.cancel();
  warnHeldActivator(typeof ev.activator === "number" ? ev.activator : 0);
}

export function handleHeldEntityTouch(ev) {
  if (!ev || !ev.entity || !objectiveState.heldEntityIds.has(ev.entity.id)) return;
  ev.cancel();
  warnHeldActivator(typeof ev.other === "number" ? ev.other : 0);
}

import * as reze from "reze";
import * as cfg from "../../core/config.js";
import * as core from "../../core/engine.js";
import * as zoneEditor from "../../modules/zone_editor.js";
import { tickMateriaEffects10Hz } from "../materia_effects.js";
import {
  materiaContext,
  DROPPER_GRACE_SEC,
  IN_ATTACK,
  IN_ATTACK2,
  IN_USE,
  MATERIA_WEAPON_ID,
  RADAR_SLOT_BASE,
  RADAR_SLOT_COUNT,
  presetOf,
} from "./context.js";
import {
  attachInstanceToPlayer,
  canPickupTeam,
  castPlayerMateria,
  getPlayerMateria,
} from "./instance.js";

export function isEntWatchEnabledFor(playerId) {
  return materiaContext.entWatchPrefs.get(Number(playerId)) !== false;
}

export function setEntWatchEnabledFor(playerId, enabled) {
  materiaContext.entWatchPrefs.set(Number(playerId), Boolean(enabled));
  return isEntWatchEnabledFor(playerId);
}

export function formatEntWatchLines(now = reze.server.gameTime) {
  const lines = [];
  for (const inst of materiaContext.activeInstances) {
    const code = inst.code || (presetOf(inst.materiaType) || { code: "???" }).code;
    if (inst.state === "player" && inst.ownerId >= 1) {
      const cp = reze.players.byId(inst.ownerId);
      const name = cp && cp.connected && cp.name ? cp.name : `Player #${inst.ownerId}`;
      let tag;
      if (inst.maxUses > 0 && inst.usesLeft <= 0) {
        tag = "[EMPTY]";
      } else {
        const cdLeft = inst.cooldown - (now - inst.lastCastAt);
        tag = cdLeft > 0 ? `[${Math.ceil(cdLeft)}s]` : "[READY]";
      }
      lines.push(`[${code}] ${name} ${tag}`);
    } else {
      lines.push(`[${code}] Unclaimed`);
    }
  }
  return lines;
}

function canPlayerPickWorld(p) {
  if (!p || !p.connected || !p.alive) return false;
  const st = core.getState();
  if (st === core.State.ROUND_END) return false;
  if (st === core.State.ACTIVE) return true;
  return !p.bot && !p.hltv;
}

function nearestWorldInstance(p) {
  let best = null;
  let bestD = Infinity;
  for (const inst of materiaContext.activeInstances) {
    if (inst.state !== "world") continue;
    const dx = p.origin.x - inst.origin.x;
    const dy = p.origin.y - inst.origin.y;
    const dz = p.origin.z - inst.origin.z;
    if (Math.abs(dz) > 64) continue;
    const d = Math.hypot(dx, dy);
    if (d <= inst.pickupRadius && d < bestD) {
      best = inst;
      bestD = d;
    }
  }
  return best;
}

function canPickup(playerId, inst, now) {
  if (!canPickupTeam(playerId, inst)) return false;
  if (inst.dropperId === playerId && now - inst.droppedAt < DROPPER_GRACE_SEC) return false;
  return true;
}

function drawPickupCrystals(now) {
  for (const inst of materiaContext.activeInstances) {
    if (inst.state !== "world") continue;
    const bob = Math.sin(now * 2 + inst.id) * 4;
    const top = { x: inst.origin.x, y: inst.origin.y, z: inst.origin.z + 28 + bob };
    const bottom = { x: inst.origin.x, y: inst.origin.y, z: inst.origin.z + 4 + bob };
    if (
      materiaContext.sprPickupBeam > 0 &&
      typeof reze.fx.beamPoints === "function" &&
      inst.color
    ) {
      try {
        reze.fx.beamPoints(
          bottom,
          top,
          materiaContext.sprPickupBeam,
          2,
          5,
          inst.color,
          220,
          0,
          1
        );
      } catch (_err) {
        // ignore
      }
    }
    if (typeof reze.fx.dlight === "function") {
      reze.fx.dlight({ x: inst.origin.x, y: inst.origin.y, z: inst.origin.z + 20 }, 18, inst.color, 2, 20);
    }
  }
}

export function onTick10Hz(now) {
  const tok = reze.perf.begin("materia.tick_10hz");
  try {
    try {
      tickMateriaEffects10Hz(now);
    } catch (err) {
      reze.server.error(`[ReZE Materia] tickMateriaEffects10Hz error: ${err}`);
    }

    if (materiaContext.activeInstances.length === 0 && materiaContext.playerMateria.size === 0) return;

    drawPickupCrystals(now);

    for (const inst of materiaContext.activeInstances) {
      if (inst.state !== "world" || inst.boxEntId <= 0) continue;
      const boxEnt = reze.entities.byId(inst.boxEntId);
      if (boxEnt && boxEnt.valid) {
        inst.origin = { x: boxEnt.origin.x, y: boxEnt.origin.y, z: boxEnt.origin.z };
      } else {
        if (inst.boxEntId > 0) materiaContext.boxEntToInstance.delete(inst.boxEntId);
        inst.boxEntId = 0;
      }
    }

    const useKey = Boolean(cfg.get("materia.use_key_activate", true));

    for (const p of reze.players.alive()) {
      if (!p.connected) continue;
      const id = p.id;
      if (canPlayerPickWorld(p) && !zoneEditor.isEditing(id)) {
        if (!getPlayerMateria(id)) {
          const inst = nearestWorldInstance(p);
          if (inst && canPickup(id, inst, now)) {
            attachInstanceToPlayer(inst, p);
          }
        }
        if (useKey) {
          const pressed = (p.buttons & IN_USE) !== 0;
          const prev = (materiaContext.lastButtons.get(id) || 0) & IN_USE;
          const prevOld = (p.oldButtons & IN_USE) !== 0;
          const lastUse = materiaContext.lastEntityUseAt.get(id) || 0;
          if (pressed && !prev && !prevOld && now - lastUse >= 0.25) {
            if (getPlayerMateria(id)) {
              castPlayerMateria(id);
            } else {
              const inst = nearestWorldInstance(p);
              if (inst && canPickup(id, inst, now)) {
                attachInstanceToPlayer(inst, p);
              }
            }
          }
        }
      }
      const heldInst = getPlayerMateria(id);
      if (heldInst && p.activeWeaponId === MATERIA_WEAPON_ID) {
        p.nextAttack = 0.5;
        const atk = (p.buttons & (IN_ATTACK | IN_ATTACK2)) !== 0;
        if (atk && !materiaContext.prevAttackHeld.has(id)) castPlayerMateria(id);
        if (atk) materiaContext.prevAttackHeld.add(id);
        else materiaContext.prevAttackHeld.delete(id);
      } else {
        materiaContext.prevAttackHeld.delete(id);
      }
      materiaContext.lastButtons.set(id, p.buttons);
    }
  } finally {
    reze.perf.end(tok);
  }
}

export function onTick1Hz(now) {
  if (materiaContext.activeInstances.length === 0) {
    if (materiaContext.hadRadarInstances) {
      materiaContext.hadRadarInstances = false;
      for (const p of reze.players.all()) {
        if (!p.connected || p.bot || p.hltv) continue;
        for (let idx = 0; idx < RADAR_SLOT_COUNT; idx++) {
          try {
            reze.radar.hostageKill(p.id, RADAR_SLOT_BASE + idx);
          } catch (_err) {
            // ignore
          }
        }
      }
    }
    return;
  }
  materiaContext.hadRadarInstances = true;

  if (materiaContext.activeInstances.length > 0) {
    const lines = formatEntWatchLines(now);
    if (lines.length > 0) {
      const text = `Materia:\n${lines.join("\n")}`;
      for (const p of reze.players.all()) {
        if (!p.connected || p.bot || p.hltv) continue;
        if (!isEntWatchEnabledFor(p.id)) continue;
        try {
          reze.hud.dhud(
            p.id,
            { x: 0.015, y: 0.24, r: 165, g: 235, b: 255, holdTime: 1.15 },
            text
          );
        } catch (_err) {
          // ignore
        }
      }
    }
  }

  const unclaimed = materiaContext.activeInstances
    .filter((i) => i.state === "world" && (i.team === "human" || i.team === "any"))
    .slice(0, RADAR_SLOT_COUNT);
  for (const p of reze.players.all()) {
    if (!p.connected || p.bot || p.hltv) continue;
    for (let idx = 0; idx < RADAR_SLOT_COUNT; idx++) {
      const slot = RADAR_SLOT_BASE + idx;
      try {
        if (idx < unclaimed.length) {
          reze.radar.hostagePos(p.id, slot, unclaimed[idx].origin, 1);
        } else {
          reze.radar.hostageKill(p.id, slot);
        }
      } catch (_err) {
        // ignore
      }
    }
  }

  for (const inst of materiaContext.activeInstances) {
    if (inst.state !== "player" || inst.ownerId < 1) continue;
    if (inst.maxUses > 0 && inst.usesLeft <= 0) continue;
    const cp = reze.players.byId(inst.ownerId);
    if (!cp || !cp.connected || !cp.alive || cp.bot || cp.hltv) continue;
    const cdLeft = inst.cooldown - (now - inst.lastCastAt);
    if (cdLeft <= 0 && now - inst.lastCastAt > 0 && now - inst.lastCastAt < 1.5) {
      cp.chat(`^4[ReZE]^1 Your ^3${inst.label} Materia^1 [${inst.code}] is ^3READY^1 — /use to cast!`);
    }
  }
}

export function onEntityUse(ev) {
  if (!ev) return;
  const act = Number(ev.activator) || 0;
  if (act >= 1) materiaContext.lastEntityUseAt.set(act, reze.server.gameTime);
}

export function onEntityTouch(ev) {
  if (materiaContext.boxEntToInstance.size === 0 || !ev) return;
  const entId = ev.entity ? ev.entity.id : Number(ev.entityId) || 0;
  if (entId <= 0) return;
  const inst = materiaContext.boxEntToInstance.get(entId);
  if (!inst || inst.state !== "world") return;
  const toucherId = Number(ev.other !== undefined ? ev.other : ev.otherId) || 0;
  if (toucherId < 1) return;
  const toucher = reze.players.byId(toucherId);
  if (!canPlayerPickWorld(toucher)) return;
  if (zoneEditor.isEditing(toucher.id)) return;
  if (getPlayerMateria(toucher.id) !== null) return;
  if (!canPickup(toucher.id, inst, reze.server.gameTime)) return;
  attachInstanceToPlayer(inst, toucher);
}

import * as reze from "reze";
import * as cfg from "../../core/config.js";
import * as core from "../../core/engine.js";
import { clearEntWatch } from "../../modules/hud.js";
import * as zoneEditor from "../../modules/zone_editor.js";
import { clearAllMateriaEffects } from "../materia_effects.js";
import {
  materiaContext,
  RADAR_SLOT_BASE,
  RADAR_SLOT_COUNT,
  RENDER_FX_NONE,
  RENDER_NORMAL,
  presetOf,
} from "./context.js";
import {
  makeInstance,
  removeBoxEntity,
  removeInstance,
  stripMateriaPistol,
} from "./instance.js";
import { normalizeMateriaZone } from "./zone.js";

export function reloadMateriaSpawns() {
  let zones = [];
  try {
    const saved = zoneEditor.loadZones("materia");
    if (Array.isArray(saved) && saved.length > 0) zones = saved;
  } catch (_err) {
    zones = [];
  }
  if (zones.length === 0) {
    const cfgZones = cfg.get("materia.spawns", null);
    if (Array.isArray(cfgZones) && cfgZones.length > 0) {
      zones = cfgZones.map((z, i) => normalizeMateriaZone(z, i));
    } else {
      zones = [];
    }
  }
  materiaContext.materiaSpawns = zones;

  for (const inst of materiaContext.activeInstances.slice()) {
    if (inst.state !== "world") continue;
    const z = materiaContext.materiaSpawns.find((zz) => zz.id === inst.zoneId);
    if (!z || z.enabled === false) {
      removeInstance(inst);
      continue;
    }
    inst.origin = { x: z.origin.x, y: z.origin.y, z: z.origin.z };
    inst.materiaType = z.materiaType;
    inst.team = z.team;
    inst.pickupRadius = z.pickupRadius;
    inst.radius = z.radius;
    inst.cooldown = z.cooldown;
    inst.duration = z.duration;
    if (inst.maxUses > 0 && inst.usesLeft > inst.maxUses) inst.usesLeft = inst.maxUses;
    const preset = presetOf(z.materiaType);
    if (preset) {
      inst.label = preset.name;
      inst.code = preset.code;
      inst.color = preset.color;
    }
  }

  if (core.getState() === core.State.ACTIVE) {
    for (const z of materiaContext.materiaSpawns) {
      if (z.enabled === false) continue;
      if (!materiaContext.activeInstances.some((i) => i.zoneId === z.id && i.state === "world")) {
        materiaContext.activeInstances.push(makeInstance(z));
      }
    }
  }
  return materiaContext.materiaSpawns.slice();
}

export function spawnRoundMateria() {
  clearRoundMateria();
  let spawned = 0;
  for (const z of materiaContext.materiaSpawns) {
    if (z.enabled === false) continue;
    materiaContext.activeInstances.push(makeInstance(z));
    spawned++;
  }
  if (spawned > 0) {
    reze.server.print(`[ReZE Materia] Spawned ${spawned} materia crystal(s) for round on '${reze.server.mapName}'.`);
  }
  return spawned;
}

export function clearRoundMateria() {
  const carriers = [...materiaContext.playerMateria.keys()];
  for (const inst of materiaContext.activeInstances) removeBoxEntity(inst);
  materiaContext.activeInstances = [];
  materiaContext.boxEntToInstance.clear();
  materiaContext.playerMateria.clear();
  materiaContext.grantingWeapon.clear();
  materiaContext.prevAttackHeld.clear();
  materiaContext.lastButtons.clear();
  materiaContext.lastEntityUseAt.clear();
  for (const p of reze.players.all()) {
    if (!p.connected) continue;
    stripMateriaPistol(p);
    // Clear the carrier glowshell applied on pickup
    if (carriers.includes(p.id)) {
      try {
        p.setRendering(RENDER_FX_NONE, { r: 255, g: 255, b: 255 }, RENDER_NORMAL, 0);
      } catch (_err) {
        // ignore
      }
    }
    if (p.bot || p.hltv) continue;
    for (let idx = 0; idx < RADAR_SLOT_COUNT; idx++) {
      try {
        reze.radar.hostageKill(p.id, RADAR_SLOT_BASE + idx);
      } catch (_err) {
        // ignore
      }
    }
  }
  materiaContext.hadRadarInstances = false;
  for (const p of reze.players.all()) {
    if (!p.connected || p.bot || p.hltv) continue;
    try {
      clearEntWatch(p.id);
    } catch (_err) {
      // ignore
    }
  }
  core.emit("materia_cleared", {});
  try {
    clearAllMateriaEffects();
  } catch (err) {
    reze.server.error(`[ReZE Materia] clearAllMateriaEffects error: ${err}`);
  }
}

export function getMateriaSpawns() {
  return materiaContext.materiaSpawns.slice();
}

export function getActiveMateriaInstances() {
  return materiaContext.activeInstances.slice();
}

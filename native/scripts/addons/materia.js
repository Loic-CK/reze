/**
 * ReZE Native — Materia Pickup Addon (`addons/materia.js`)
 *
 * Public facade and initialization orchestrator for materia zone editing,
 * instance ownership/lifecycle, pickup and EntWatch processing, and command
 * and event integration. Runtime state is shared through materia/context.js;
 * callers retain this stable import path.
 */

import * as reze from "reze";
import * as cfg from "../core/config.js";
import * as core from "../core/engine.js";
import * as hud from "../modules/hud.js";
import * as zoneEditor from "../modules/zone_editor.js";
import { precacheEffectAssets } from "./materia_effects.js";
import { materiaContext } from "./materia/context.js";
import * as editor from "./materia/zone.js";
import * as lifecycle from "./materia/lifecycle.js";
import { getPlayerMateria } from "./materia/instance.js";
import { registerMateriaCommandsAndEvents } from "./materia/commands_events.js";

export {
  MATERIA_TYPES,
  MATERIA_PRESETS,
  getMateriaTypes,
  getMateriaPreset,
  registerMateriaType,
  getActiveWallCount,
  getActiveEffectCounts,
} from "./materia_effects.js";

export {
  normalizeMateriaZone,
  createMateriaZoneFromTwoPoints,
  renderMateriaZoneWireframe,
  getMateriaZoneSummaryLines,
  nudgeMateriaZone,
  getMateriaFineTuneItems,
  getMateriaSettingsItems,
  getMateriaCustomMenuItems,
  onMateriaCustomMenuAction,
  onMateriaTestZone,
} from "./materia/zone.js";

export {
  reloadMateriaSpawns,
  spawnRoundMateria,
  clearRoundMateria,
  getMateriaSpawns,
  getActiveMateriaInstances,
} from "./materia/lifecycle.js";

export {
  getPlayerMateria,
  giveMateriaToPlayer,
  castPlayerMateria,
  dropPlayerMateria,
  spawnMateriaAt,
} from "./materia/instance.js";

export {
  isEntWatchEnabledFor,
  setEntWatchEnabledFor,
  formatEntWatchLines,
} from "./materia/pickup.js";

/**
 * Initialize the materia zone adapter, shared lifecycle state, events, HUD
 * provider, and persistence hooks. Repeated calls are no-ops.
 */
export function initMateria() {
  if (materiaContext.initialized) return;
  materiaContext.initialized = true;

  precacheEffectAssets();
  materiaContext.sprPickupBeam = reze.server.precacheModel("sprites/laserbeam.spr");

  zoneEditor.registerZoneType("materia", {
    label: "Materia Pickup",
    storageNamespace: "materia_zones",
    pointALabel: "Set Point A (Materia Pedestal) at Crosshair",
    pointBLabel: "Set Point B (Effect Radius Edge) & Build",
    createFromTwoPoints: editor.createMateriaZoneFromTwoPoints,
    normalize: editor.normalizeMateriaZone,
    renderWireframe: editor.renderMateriaZoneWireframe,
    getSummaryLines: editor.getMateriaZoneSummaryLines,
    nudgeZone: editor.nudgeMateriaZone,
    getFineTuneItems: editor.getMateriaFineTuneItems,
    getSettingsItems: editor.getMateriaSettingsItems,
    customMenuLabel: "Materia Actions",
    getCustomMenuItems: editor.getMateriaCustomMenuItems,
    onCustomMenuAction: editor.onMateriaCustomMenuAction,
    onTestZone: editor.onMateriaTestZone,
    onZonesChanged: () => lifecycle.reloadMateriaSpawns(),
    exportConfigObject: (zones) => ({ materia: { spawns: zones } }),
  });
  lifecycle.reloadMateriaSpawns();

  reze.on("map_start", () => {
    precacheEffectAssets();
    materiaContext.sprPickupBeam = reze.server.precacheModel("sprites/laserbeam.spr");
    lifecycle.reloadMateriaSpawns();
  });
  reze.on("map_end", () => {
    lifecycle.clearRoundMateria();
  });
  reze.on("before_reload", () => {
    lifecycle.clearRoundMateria();
  });
  cfg.onReload(() => {
    lifecycle.reloadMateriaSpawns();
  });

  core.on("round_start", () => {
    lifecycle.spawnRoundMateria();
  });
  core.on("round_end", () => {
    lifecycle.clearRoundMateria();
  });

  registerMateriaCommandsAndEvents();

  hud.registerStatusEffectProvider((playerId) => {
    const inst = getPlayerMateria(playerId);
    if (!inst) return null;
    let status = "ready";
    if (inst.maxUses > 0 && inst.usesLeft <= 0) {
      status = "empty";
    } else if ((inst.lastEffectiveCooldown ?? inst.cooldown) - (reze.server.gameTime - inst.lastCastAt) > 0) {
      status = "cooldown";
    }
    return { materia: { status } };
  });

  reze.server.log("[ReZE Materia] Addon initialized (7 materia types, zone adapter 'materia').");
}

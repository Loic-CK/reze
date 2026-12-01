/**
 * ReZE Native final-hold laser gauntlets.
 *
 * This facade intentionally preserves the historical `addons/lasers.js`
 * import path and public exports. Implementation modules live in
 * `addons/lasers/` and share one context so hot reloads, timers, native laser
 * state, saved zones, and editor state retain their original lifetimes.
 */

import * as reze from "reze";
import * as cfg from "../core/config.js";
import * as core from "../core/engine.js";
import * as mapprofile from "../modules/mapprofile.js";
import * as director from "../modules/director.js";
import * as econ from "../modules/economy.js";
import * as hud from "../modules/hud.js";
import * as admin from "../modules/admin.js";
import * as zoneEditor from "../modules/zone_editor.js";
import { createLaserContext } from "./lasers/context.js";
import { createConfigurationModule } from "./lasers/configuration.js";
import { createStorageModule } from "./lasers/storage.js";
import { createRenderingModule } from "./lasers/rendering.js";
import { createCollisionModule } from "./lasers/collision.js";
import { createControlModule } from "./lasers/control.js";
import { createEditorModule } from "./lasers/editor.js";
import { createMenuModule } from "./lasers/menu.js";
import { createLifecycleModule } from "./lasers/lifecycle.js";

const ctx = createLaserContext({
  reze,
  cfg,
  core,
  mapprofile,
  director,
  econ,
  hud,
  admin,
  zoneEditor,
});

ctx.modules.configuration = createConfigurationModule(ctx);
ctx.modules.storage = createStorageModule(ctx);
ctx.modules.rendering = createRenderingModule(ctx);
ctx.modules.collision = createCollisionModule(ctx);
ctx.modules.control = createControlModule(ctx);
ctx.modules.editor = createEditorModule(ctx);
ctx.modules.menu = createMenuModule(ctx);
ctx.modules.lifecycle = createLifecycleModule(ctx);

export function calibrateArena(hintOrigin = null, overrides = null) {
  return ctx.modules.configuration.calibrateArena(hintOrigin, overrides);
}

export function normalizeLaserZone(raw, idx = 0) {
  return ctx.modules.configuration.normalizeLaserZone(raw, idx);
}

export function createLaserZoneFromTwoPoints(emitterPos, endPos, opts = {}) {
  return ctx.modules.configuration.createLaserZoneFromTwoPoints(emitterPos, endPos, opts);
}

export function getMapZones() {
  return ctx.modules.storage.getMapZones();
}

export function getZoneById(zoneId) {
  return ctx.modules.storage.getZoneById(zoneId);
}

export function exportMapZonesJson() {
  return ctx.modules.storage.exportMapZonesJson();
}

export function reloadMapZones() {
  return ctx.modules.storage.reloadMapZones();
}

export function checkProximityBoxTriggers(opts = {}) {
  return ctx.modules.storage.checkProximityBoxTriggers(opts);
}

export function isEnabled() {
  return ctx.modules.control.isEnabled();
}

export function isGauntletActive() {
  return ctx.modules.control.isGauntletActive();
}

export function getGauntletState() {
  return ctx.modules.control.getGauntletState();
}

export function getTopDodgers() {
  return ctx.modules.control.getTopDodgers();
}

export function startGauntlet(opts = {}) {
  return ctx.modules.control.startGauntlet(opts);
}

export function startGauntletAtPlayer(playerId, opts = {}) {
  return ctx.modules.control.startGauntletAtPlayer(playerId, opts);
}

export function stopGauntlet(completed = false) {
  return ctx.modules.control.stopGauntlet(completed);
}

export function renderLaserZoneWireframe(playerId, zone, sprBeam, selected, drawLine) {
  return ctx.modules.editor.renderLaserZoneWireframe(playerId, zone, sprBeam, selected, drawLine);
}

export function nudgeLaserZone(zone, field, delta) {
  return ctx.modules.editor.nudgeLaserZone(zone, field, delta);
}

export function testLaserZone(playerId, zone, onDone) {
  return ctx.modules.editor.testLaserZone(playerId, zone, onDone);
}

export function initLasers() {
  return ctx.modules.lifecycle.initLasers();
}

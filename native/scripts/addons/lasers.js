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
import * as commands from "../core/commands.js";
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
  commands,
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

/**
 * Derive laser-arena geometry from config, overrides, map profile, live humans,
 * and BSP probes. Returns a normalized arena object without starting a gauntlet.
 */
export function calibrateArena(hintOrigin = null, overrides = null) {
  return ctx.modules.configuration.calibrateArena(hintOrigin, overrides);
}

/**
 * Normalize a stored laser zone, supplying bounded defaults and a stable ID
 * derived from `idx` when absent. Returns the normalized zone.
 */
export function normalizeLaserZone(raw, idx = 0) {
  return ctx.modules.configuration.normalizeLaserZone(raw, idx);
}

/**
 * Build a zone whose emitter and corridor endpoints come from `emitterPos` and
 * `endPos`. `opts` may override editor metadata and geometry.
 */
export function createLaserZoneFromTwoPoints(emitterPos, endPos, opts = {}) {
  return ctx.modules.configuration.createLaserZoneFromTwoPoints(emitterPos, endPos, opts);
}

/** Return a shallow copy of the currently loaded map-zone list. */
export function getMapZones() {
  return ctx.modules.storage.getMapZones();
}

/** Return the loaded zone with `zoneId`, or `null`. */
export function getZoneById(zoneId) {
  return ctx.modules.storage.getZoneById(zoneId);
}

/** Serialize loaded zones as the config-shaped `{ lasers: { zones } }` JSON. */
export function exportMapZonesJson() {
  return ctx.modules.storage.exportMapZonesJson();
}

/**
 * Reload and normalize zones from Zone Studio or config, then rebuild proximity
 * trigger entities. Returns the active zone list.
 */
export function reloadMapZones() {
  return ctx.modules.storage.reloadMapZones();
}

/**
 * Poll armed proximity zones and schedule matching human entries. State checks
 * can be bypassed with `opts.ignoreState` for trusted runtime callers.
 */
export function checkProximityBoxTriggers(opts = {}) {
  return ctx.modules.storage.checkProximityBoxTriggers(opts);
}

/** Return whether laser gauntlets are enabled by configuration. */
export function isEnabled() {
  return ctx.modules.control.isEnabled();
}

/** Return whether a laser gauntlet is currently running. */
export function isGauntletActive() {
  return ctx.modules.control.isGauntletActive();
}

/**
 * Return a live gauntlet snapshot including remaining time, wave counters,
 * calibrated arena, and dodger standings.
 */
export function getGauntletState() {
  return ctx.modules.control.getGauntletState();
}

/** Return player dodge/hit standings sorted by dodges descending. */
export function getTopDodgers() {
  return ctx.modules.control.getTopDodgers();
}

/**
 * Start a normal or cataclysm gauntlet when enabled, available, and idle.
 * `opts` selects the zone/arena and timing overrides. Returns acceptance.
 */
export function startGauntlet(opts = {}) {
  return ctx.modules.control.startGauntlet(opts);
}

/**
 * Start a manual gauntlet arena in front of a connected player's aim.
 * Returns the underlying start result.
 */
export function startGauntletAtPlayer(playerId, opts = {}) {
  return ctx.modules.control.startGauntletAtPlayer(playerId, opts);
}

/**
 * Clear timers and native lasers. A `completed` stop of an active gauntlet also
 * awards dodgers and announces completion.
 */
export function stopGauntlet(completed = false) {
  return ctx.modules.control.stopGauntlet(completed);
}

/**
 * Draw a Zone Studio wireframe for one zone, using the provided line callback
 * or native beam sprite. Returns the editor renderer's result.
 */
export function renderLaserZoneWireframe(playerId, zone, sprBeam, selected, drawLine) {
  return ctx.modules.editor.renderLaserZoneWireframe(playerId, zone, sprBeam, selected, drawLine);
}

/**
 * Apply an editor delta to a supported zone field and return the updated zone.
 */
export function nudgeLaserZone(zone, field, delta) {
  return ctx.modules.editor.nudgeLaserZone(zone, field, delta);
}

/**
 * Run a short non-persistent test gauntlet for the zone and call `onDone`
 * after completion/cleanup. No stored zone is mutated.
 */
export function testLaserZone(playerId, zone, onDone) {
  return ctx.modules.editor.testLaserZone(playerId, zone, onDone);
}

/**
 * Initialize laser configuration, zone adapter, event integration, and native
 * lifecycle. Repeated initialization is handled by the underlying lifecycle.
 */
export function initLasers() {
  return ctx.modules.lifecycle.initLasers();
}

/**
 * Stop any active laser gauntlet, clear zone triggers, unsubscribe all
 * listeners/commands, and mark the module uninitialized.
 */
export function cleanupLasers() {
  return ctx.modules.lifecycle.cleanupLasers();
}

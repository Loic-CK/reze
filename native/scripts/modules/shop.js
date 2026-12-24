/**
 * ReZE Native — Extra Items Shop, Active Skills & Unified `M` Main Menu
 *
 * Public facade for the shop registry, purchase engine, menus, and runtime
 * listeners. All importers continue to consume this module.
 */
import { createSubscriptions } from "../core/lifecycle.js";
import * as reze from "reze";
import * as cfg from "../core/config.js";
import * as core from "../core/engine.js";
import * as i18n from "../core/i18n.js";
import * as classes from "./classes.js";
import * as director from "./director.js";
import * as econ from "./economy.js";
import * as profiles from "./profiles.js";
import { createShopMenus } from "./shop/menus.js";
import { createShopPlayerAccess } from "./shop/player.js";
import { createShopPurchase } from "./shop/purchase.js";
import { createShopRegistry } from "./shop/registry.js";
import { createShopRuntime } from "./shop/runtime.js";

const state = {
  initialized: false,
  shopEnabled: true,
  allowCountdown: true,
  allowActive: true,
  items: [],
  byKey: new Map(),
  byAlias: new Map(),
  overrides: {},
  nextUseTime: new Map(),
  playerRoundBuys: new Map(),
  playerMapBuys: new Map(),
  globalRoundBuys: new Map(),
  canChooseGunsProvider: null,
  adminCheckerProvider: null,
  adminFlagsCheckerProvider: null,
  rpgSpProvider: null,
  menuActionHandlers: new Map(),
  customMainMenuItems: [],
  customMoreMenuItems: [],
};

const context = { reze, cfg, core, i18n, classes, director, econ, profiles, state };
// Later factories close over methods installed by earlier factories; keep this
// registry -> access -> purchase -> menu order stable for the facade API.
Object.assign(context, createShopRegistry(context));
Object.assign(context, createShopPlayerAccess(context));
Object.assign(context, createShopPurchase(context));
Object.assign(context, createShopMenus(context));

const runtime = createShopRuntime(context);

export function snapshotShopLifecycle() {
  reze.state.set("shop.runtime", {
    nextUseTime: [...state.nextUseTime],
    playerRoundBuys: [...state.playerRoundBuys],
    playerMapBuys: [...state.playerMapBuys],
    globalRoundBuys: [...state.globalRoundBuys],
  });
}

export function restoreShopLifecycle() {
  const saved = reze.state.get("shop.runtime");
  if (typeof reze.state.del === "function") reze.state.del("shop.runtime");
  if (!saved || typeof saved !== "object") return;

  const restoreMap = (target, entries) => {
    if (!Array.isArray(entries)) return;
    for (const entry of entries) {
      if (!Array.isArray(entry) || entry.length !== 2 ||
          typeof entry[0] !== "string" || !Number.isFinite(entry[1])) continue;
      target.set(entry[0], entry[1]);
    }
  };
  restoreMap(state.nextUseTime, saved.nextUseTime);
  restoreMap(state.playerRoundBuys, saved.playerRoundBuys);
  restoreMap(state.playerMapBuys, saved.playerMapBuys);
  restoreMap(state.globalRoundBuys, saved.globalRoundBuys);
}

/**
 * Purchase a registered item by key or object for a connected player.
 * Enforces state, team, access, limits, cooldown, and affordability; `free`
 * bypasses state/mode and cost checks but still applies item-side constraints.
 * @returns `true` when purchase hooks and accounting complete.
 */
export function buyItem(playerId, keyOrItem, free = false) {
  return context.buyItem(playerId, keyOrItem, free);
}

/**
 * Register or replace an item keyed case-insensitively by `spec.key`.
 * Throws when the key is absent and returns the normalized registry entry.
 */
export function registerItem(spec) {
  return context.registerItem(spec);
}

/**
 * Register an item specification in the `skill` category.
 * Returns the normalized registry entry.
 */
export function registerSkill(spec) {
  return context.registerSkill(spec);
}

/** Return a new array containing all registered non-skill items. */
export function getItems() {
  return context.getItems();
}

/** Return a new array containing all registered skill items. */
export function getSkills() {
  return context.getSkills();
}

/**
 * Set the callback used by menus to decide whether a slot can choose guns.
 * Passing a non-function clears the provider.
 */
export function setCanChooseGunsProvider(fn) {
  return context.setCanChooseGunsProvider(fn);
}

/**
 * Set the callback used for broad admin-only shop access.
 * Passing a non-function restores the built-in Steam-ID fallback.
 */
export function setAdminChecker(fn) {
  return context.setAdminChecker(fn);
}

/**
 * Set the callback used for item-specific admin flag checks.
 * Passing a non-function clears flag-based custom validation.
 */
export function setAdminFlagsChecker(fn) {
  return context.setAdminFlagsChecker(fn);
}

/**
 * Set the callback used to display a player's available RPG skill points.
 * Passing a non-function clears the provider.
 */
export function setRpgSpProvider(fn) {
  return context.setRpgSpProvider(fn);
}

/**
 * Find an enabled or disabled registry entry by key or alias, ignoring case and
 * optional command prefixes. Returns `null` when no entry matches.
 */
export function findItem(query) {
  return context.findItem(query);
}

/** Return the total number of registered items and skills. */
export function getItemCount() {
  return context.getItemCount();
}

/** Return an item's registry key by zero-based index, or `""` when out of range. */
export function getItemKey(itemIndex) {
  return context.getItemKey(itemIndex);
}

/** Return an item's display name by zero-based index, or `""` when out of range. */
export function getItemName(itemIndex) {
  return context.getItemName(itemIndex);
}

/** Return an item's current cost by zero-based index, or `0` when out of range. */
export function getItemCost(itemIndex) {
  return context.getItemCost(itemIndex);
}

/**
 * Set a registry entry's runtime cost to a non-negative integer.
 * Returns whether the zero-based index existed.
 */
export function setItemCost(itemIndex, newCost) {
  return context.setItemCost(itemIndex, newCost);
}

/**
 * Enable or disable a registry entry by zero-based index.
 * Returns whether the index existed.
 */
export function setItemEnabled(itemIndex, enabled) {
  return context.setItemEnabled(itemIndex, enabled);
}

/** Return whether an indexed registry entry is enabled; invalid indexes are disabled. */
export function isItemEnabled(itemIndex) {
  return context.isItemEnabled(itemIndex);
}

/**
 * Apply supported default/runtime metadata updates by item key. Supported fields
 * are name, cost, round/global limits, minimum level, and admin flags.
 * @returns Whether the key and patch were valid.
 */
export function updateItemMeta(key, patch) {
  return context.updateItemMeta(key, patch);
}

/**
 * Return the remaining cooldown in seconds for a player's/profile's item key.
 */
export function getCooldownLeft(playerId, key) {
  return context.getCooldownLeft(playerId, key);
}

/**
 * Return a player's purchase count for the current round, or for the map when
 * `perMap` is true. Unknown items return zero.
 */
export function getPlayerPurchases(playerId, keyOrItem, perMap = false) {
  return context.getPlayerPurchases(playerId, keyOrItem, perMap);
}

/**
 * Open the skill catalog when `category` is `skill`/`skills`, otherwise the
 * normal shop. Returns whether a menu was shown.
 */
export function openMenu(id, category = "all") {
  return context.openMenu(id, category);
}

/**
 * Register a handler for an extension action in the unified main menu.
 * The key is coerced to a string; `handler` is invoked only on menu selection.
 */
export function registerMainMenuAction(actionKey, handler) {
  return context.registerMainMenuAction(actionKey, handler);
}

/**
 * Append a custom item to the unified `M` Main Menu.
 * Returns an idempotent `unregister()` callback.
 */
export function registerMainMenuItem(spec) {
  return context.registerMainMenuItem(spec);
}

/**
 * Append a custom item to the "Team, Prefs & More" submenu.
 * Returns an idempotent `unregister()` callback.
 */
export function registerMoreMenuItem(spec) {
  return context.registerMoreMenuItem(spec);
}

/** Open the unified main menu for a connected non-bot slot; returns success. */
export function openMainMenu(id) {
  return context.openMainMenu(id);
}

/**
 * Open the purchasable item catalog for an alive connected non-bot.
 * `page` is forwarded to the menu adapter. Returns whether a menu was shown.
 */
export function openShopMenu(id, page = 0) {
  return context.openShopMenu(id, page);
}

/**
 * Open the active-skill catalog for an alive connected non-bot.
 * `page` is forwarded to the menu adapter. Returns whether a menu was shown.
 */
export function openSkillsMenu(id, page = 0) {
  return context.openSkillsMenu(id, page);
}

const { track, drain } = createSubscriptions();

export function cleanupShop() {
  drain();
  state.initialized = false;
  core.setOpenMainMenuHandler?.(null);
  runtime.onMapStart();
  state.menuActionHandlers.clear();
}

/**
 * Load shop configuration and register config, menu, round, and command
 * listeners. Repeated calls are no-ops. Lifecycle state restoration is
 * coordinated separately by the top-level registry.
 */
export function initShop() {
  if (state.initialized) return;
  drain();
  state.initialized = true;

  context.loadShopConfigAndOverrides();

  track(cfg.onReload(() => {
    context.loadShopConfigAndOverrides();
  }));

  track(core.on("round_start", runtime.onRoundStart));

  track(reze.on("map_start", runtime.onMapStart));

  if (typeof core.setOpenMainMenuHandler === "function") {
    core.setOpenMainMenuHandler((id) => context.openMainMenu(id));
  }
  track(core.on("open_main_menu", runtime.onOpenMainMenu));

  track(reze.on("player_disconnect", runtime.onPlayerDisconnect));

  track(reze.on("client_command", runtime.onClientCommand));
}

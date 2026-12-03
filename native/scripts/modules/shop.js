/**
 * ReZE Native — Extra Items Shop, Active Skills & Unified `M` Main Menu
 *
 * Public facade for the shop registry, purchase engine, menus, and runtime
 * listeners. All importers continue to consume this module.
 */
import * as reze from "reze";
import * as cfg from "../core/config.js";
import * as core from "../core/engine.js";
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
};

const context = { reze, cfg, core, classes, director, econ, profiles, state };
Object.assign(context, createShopRegistry(context));
Object.assign(context, createShopPlayerAccess(context));
Object.assign(context, createShopPurchase(context));
Object.assign(context, createShopMenus(context));

const runtime = createShopRuntime(context);

function saveHotReloadState() {
  reze.state.set("shop.runtime", {
    nextUseTime: [...state.nextUseTime],
    playerRoundBuys: [...state.playerRoundBuys],
    playerMapBuys: [...state.playerMapBuys],
    globalRoundBuys: [...state.globalRoundBuys],
  });
}

function restoreHotReloadState() {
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

export function buyItem(playerId, keyOrItem, free = false) {
  return context.buyItem(playerId, keyOrItem, free);
}

export function registerItem(spec) {
  return context.registerItem(spec);
}

export function registerSkill(spec) {
  return context.registerSkill(spec);
}

export function getItems() {
  return context.getItems();
}

export function getSkills() {
  return context.getSkills();
}

export function setCanChooseGunsProvider(fn) {
  return context.setCanChooseGunsProvider(fn);
}

export function setAdminChecker(fn) {
  return context.setAdminChecker(fn);
}

export function setAdminFlagsChecker(fn) {
  return context.setAdminFlagsChecker(fn);
}

export function setRpgSpProvider(fn) {
  return context.setRpgSpProvider(fn);
}

export function findItem(query) {
  return context.findItem(query);
}

export function getItemCount() {
  return context.getItemCount();
}

export function getItemKey(itemIndex) {
  return context.getItemKey(itemIndex);
}

export function getItemName(itemIndex) {
  return context.getItemName(itemIndex);
}

export function getItemCost(itemIndex) {
  return context.getItemCost(itemIndex);
}

export function setItemCost(itemIndex, newCost) {
  return context.setItemCost(itemIndex, newCost);
}

export function setItemEnabled(itemIndex, enabled) {
  return context.setItemEnabled(itemIndex, enabled);
}

export function isItemEnabled(itemIndex) {
  return context.isItemEnabled(itemIndex);
}

export function updateItemMeta(key, patch) {
  return context.updateItemMeta(key, patch);
}

export function getCooldownLeft(playerId, key) {
  return context.getCooldownLeft(playerId, key);
}

export function getPlayerPurchases(playerId, keyOrItem, perMap = false) {
  return context.getPlayerPurchases(playerId, keyOrItem, perMap);
}

export function openMenu(id, category = "all") {
  return context.openMenu(id, category);
}

export function registerMainMenuAction(actionKey, handler) {
  return context.registerMainMenuAction(actionKey, handler);
}

export function openMainMenu(id) {
  return context.openMainMenu(id);
}

export function openShopMenu(id, page = 0) {
  return context.openShopMenu(id, page);
}

export function openSkillsMenu(id, page = 0) {
  return context.openSkillsMenu(id, page);
}

export function initShop() {
  if (state.initialized) return;
  state.initialized = true;

  context.loadShopConfigAndOverrides();
  restoreHotReloadState();

  cfg.onReload(() => {
    context.loadShopConfigAndOverrides();
  });

  core.on("round_start", runtime.onRoundStart);

  reze.on("map_start", runtime.onMapStart);

  if (typeof core.setOpenMainMenuHandler === "function") {
    core.setOpenMainMenuHandler((id) => context.openMainMenu(id));
  }
  core.on("open_main_menu", runtime.onOpenMainMenu);

  reze.on("player_disconnect", runtime.onPlayerDisconnect);

  reze.on("client_command", runtime.onClientCommand);
  reze.on("before_reload", saveHotReloadState);
}

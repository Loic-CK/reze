/**
 * ReZE Native — RPG public facade and lifecycle orchestrator.
 *
 * Importers continue to consume `addons/rpg.js`; implementation state and
 * behavior live in focused modules below this facade.
 */
import * as reze from "reze";
import * as cfg from "../core/config.js";
import * as core from "../core/engine.js";
import * as shop from "../modules/shop.js";
import { cleanupRpgGameplayListeners, registerRpgGameplayListeners } from "./rpg/lifecycle.js";
import { cleanupRpgMenuListeners, registerRpgMenuListeners } from "./rpg/menu.js";
import {
  getAvailableSp,
  getFeatProgress,
  getRpgSnapshot,
  getTotalAvailableSp,
  grantBonusSp,
  isFeatSatisfied,
  canAllocateNode,
  canRefundNode,
  canRespecNow,
  computeTreeBonuses,
  allocateNode,
  refundNode,
  respecTree,
  adminRespecPlayer,
  adminUnlockFeat,
  printPlayerBonusesChat,
  applyPlayerRpgStats,
  evaluateFeats,
} from "./rpg/progression.js";
import {
  getRpgConfig,
  isRpgEnabled,
  getTree,
  getFeatDefs,
  reloadRpgConfig,
} from "./rpg/config.js";
import { openRpgMenu } from "./rpg/menu.js";
import {
  buildWebSnapshot,
  createWebSession,
  openRpgMotd,
  pollWebBridge,
  registerRpgWebListeners,
  resolveWebBaseUrl,
  cleanupRpgWebSessions,
} from "./rpg/web.js";

export {
  getRpgConfig,
  isRpgEnabled,
  getTree,
  getFeatDefs,
  getAvailableSp,
  getFeatProgress,
  isFeatSatisfied,
  canAllocateNode,
  canRefundNode,
  canRespecNow,
  computeTreeBonuses,
  allocateNode,
  refundNode,
  respecTree,
  getTotalAvailableSp,
  grantBonusSp,
  adminRespecPlayer,
  adminUnlockFeat,
  printPlayerBonusesChat,
  applyPlayerRpgStats,
  evaluateFeats,
  getRpgSnapshot,
  openRpgMenu,
  resolveWebBaseUrl,
  buildWebSnapshot,
  createWebSession,
  openRpgMotd,
  pollWebBridge,
};

let initialized = false;
let commandsRegistered = false;
const unsubs = [];

export { cleanupRpgWebSessions };

/**
 * Tear down RPG config/gameplay/menu/web listeners, clear active web sessions
 * and transient caches, detach the shop SP provider, and reset init state.
 */
export function cleanupRpg() {
  while (unsubs.length > 0) {
    const fn = unsubs.pop();
    try {
      if (typeof fn === "function") fn();
    } catch (_err) {
      // best-effort teardown
    }
  }
  cleanupRpgWebSessions();
  cleanupRpgMenuListeners();
  cleanupRpgGameplayListeners();
  if (typeof shop.setRpgSpProvider === "function") {
    shop.setRpgSpProvider(null);
  }
  initialized = false;
}

/**
 * Load RPG configuration and register progression, menu, web bridge, command,
 * and shop-SP providers. Repeated calls are no-ops.
 */
export function initRpg() {
  if (initialized) return;
  initialized = true;

  reloadRpgConfig();
  const reloadUnsub = cfg.onReload(() => {
    reloadRpgConfig();
  });
  if (typeof reloadUnsub === "function") unsubs.push(reloadUnsub);

  if (typeof shop.setRpgSpProvider === "function") {
    shop.setRpgSpProvider(getTotalAvailableSp);
  }

  registerRpgGameplayListeners();
  registerRpgMenuListeners({ openRpgMotd });
  registerRpgWebListeners();

  function printSnapshotToConsole(args) {
    let pid = args && args.length > 0 ? parseInt(args[0], 10) : 0;
    if (!pid || !reze.players.byId(pid)) {
      const any = reze.players.all().find((p) => core.isHuman(p.id)) || reze.players.all()[0];
      pid = any ? any.id : 0;
    }
    if (!pid) {
      reze.server.print("[ReZE RPG] no players connected");
      return;
    }
    const snap = getRpgSnapshot(pid);
    if (!snap) {
      reze.server.print(`[ReZE RPG] no profile for player #${pid}`);
      return;
    }
    reze.server.print(
      `[ReZE RPG] snapshot player=#${pid} level=${snap.profile.economy.level} ` +
        `spH=${snap.human.sp} spZ=${snap.zombie.sp} allocH=${snap.human.allocated.length} allocZ=${snap.zombie.allocated.length} ` +
        `feats=${snap.profile.featsUnlocked.length}/${snap.feats.length}`
    );
    reze.server.print(JSON.stringify(snap));
  }

  if (!commandsRegistered) {
    commandsRegistered = true;
    reze.registerCommand("reze_rpg", (args) => printSnapshotToConsole(args));
    reze.registerCommand("reze_tree", (args) => printSnapshotToConsole(args));
  }
}

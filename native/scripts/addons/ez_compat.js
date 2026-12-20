/**
 * ReZE Native — Escapers-Zone Zombie Escape Compatibility Addon (`addons/ez_compat.js`)
 *
 * Bridges third-party Escapers-Zone Zombie Escape AMX Mod X plugins:
 *  - Extra Items (https://escapers-zone.net/viewforum.php?f=32)
 *  - Extra Gameplay (https://escapers-zone.net/viewforum.php?f=30)
 *
 * Zero overhead on standalone zero-AMXX servers: forward dispatch and XVar sync
 * short-circuit when `reze_ez_amxx_i386.so` is not attached.
 */
import * as reze from "reze";
import * as cfg from "../core/config.js";
import {
  EZ_COMPAT_STATE_KEY,
  ezState,
  loadEzCompatConfig,
  resetAllPlayerSlots,
  restorePlayerState,
  snapshotPlayerState,
} from "./ez_compat/state.js";
import { syncAllEzItems, syncEzItemToShop } from "./ez_compat/items.js";
import { syncAllEzClasses, syncEzHumanClass, syncEzZombieClass } from "./ez_compat/classes.js";
import { syncAllEzGamemodes } from "./ez_compat/gamemodes.js";
import { handleEzAction } from "./ez_compat/actions.js";
import { clearAmbienceTimer, registerEzEventForwarders } from "./ez_compat/events.js";

let unsubs = [];

function clearRegistryMaps() {
  ezState.itemKeyByEzId.clear();
  ezState.hclassKeyByEzId.clear();
  ezState.hclassEzIdByRezeId.clear();
  ezState.zclassKeyByEzId.clear();
  ezState.zclassEzIdByRezeId.clear();
  ezState.modeKeyByEzId.clear();
  ezState.ezModeIdByRezeKey.clear();
}

/**
 * Persist JS-side per-player Escapers-Zone state into `reze.state` ahead of
 * hot-reload.
 */
export function snapshotEzCompat() {
  const snap = snapshotPlayerState();
  if (Object.keys(snap.slots).length === 0) {
    reze.state?.del?.(EZ_COMPAT_STATE_KEY);
    return;
  }
  reze.state?.set?.(EZ_COMPAT_STATE_KEY, snap);
}

/**
 * Restore JS-side per-player Escapers-Zone state from `reze.state` after
 * hot-reload and consume the snapshot key.
 */
export function restoreEzCompat() {
  const saved = reze.state?.get?.(EZ_COMPAT_STATE_KEY);
  reze.state?.del?.(EZ_COMPAT_STATE_KEY);
  if (!saved) return false;
  return restorePlayerState(saved);
}

/**
 * Unsubscribe all listeners, stop ambience playback, detach native handlers,
 * and reset module lifecycle state.
 */
export function cleanupEzCompat() {
  for (const unsub of unsubs) {
    if (typeof unsub === "function") unsub();
  }
  unsubs = [];

  clearAmbienceTimer();

  if (reze.ezCompat) {
    if (typeof reze.ezCompat.setActionHandler === "function") {
      reze.ezCompat.setActionHandler(null);
    }
    if (typeof reze.ezCompat.setRegistryHandler === "function") {
      reze.ezCompat.setRegistryHandler(null);
    }
  }

  clearRegistryMaps();
  resetAllPlayerSlots();
  ezState.suppressInfectForward = false;
  ezState.suppressHumanizeForward = false;
  ezState.lastHumanAnnounced = 0;
  ezState.lastZombieAnnounced = 0;
  ezState.initialized = false;
}

/**
 * Return whether compat is enabled and the native Escapers-Zone bridge is
 * currently attached.
 */
export function isActive() {
  return Boolean(ezState.enabled && reze.ezCompat && reze.ezCompat.isAttached());
}

/**
 * Resynchronize item, class, and game-mode registries from the attached host.
 * Disabled configurations and missing native bridges are ignored.
 */
export function syncAllFromHost() {
  if (!ezState.enabled || !reze.ezCompat) return;
  syncAllEzItems();
  syncAllEzClasses();
  syncAllEzGamemodes();
}

function handleRegistryChange(kind, id) {
  if (!ezState.enabled) return;
  if (kind === "item_add" || kind === "item_update") {
    const items = reze.ezCompat.getItems();
    if (id >= 0 && id < items.length) syncEzItemToShop(items[id]);
  } else if (kind === "hclass_add" || kind === "hclass_update") {
    const list = reze.ezCompat.getHumanClasses();
    if (id >= 0 && id < list.length) syncEzHumanClass(list[id]);
  } else if (kind === "zclass_add" || kind === "zclass_update") {
    const list = reze.ezCompat.getZombieClasses();
    if (id >= 0 && id < list.length) syncEzZombieClass(list[id]);
  } else if (
    kind === "gamemode_add" ||
    kind === "gamemode_default" ||
    kind === "gamemode_next" ||
    kind === "plugins_loaded"
  ) {
    syncAllFromHost();
  }
}

/**
 * Load compatibility configuration and install native registry, action, and
 * event handlers when the bridge exists. Repeated calls are no-ops.
 */
export function initEzCompat() {
  if (ezState.initialized) return;
  ezState.initialized = true;

  loadEzCompatConfig();
  const track = (unsub) => {
    if (typeof unsub === "function") unsubs.push(unsub);
  };
  track(
    cfg.onReload(() => {
      loadEzCompatConfig();
      syncAllFromHost();
    })
  );

  if (!reze.ezCompat) return;

  reze.ezCompat.setActionHandler((kind, op, p1, p2, p3, f1, s1) => {
    if (!ezState.enabled) return kind === "string" ? "" : 0;
    return handleEzAction(kind, op, p1, p2, p3, f1, s1);
  });

  reze.ezCompat.setRegistryHandler(handleRegistryChange);

  track(registerEzEventForwarders());

  // Hydrate any registrations captured during plugin_precache or prior to reze_js_reload
  syncAllFromHost();

  track(
    reze.on("map_start", () => {
      clearRegistryMaps();
      syncAllFromHost();
    })
  );

  if (reze.ezCompat.isAttached()) {
    const itemCount = reze.ezCompat.getItems().length;
    const hcCount = reze.ezCompat.getHumanClasses().length;
    const zcCount = reze.ezCompat.getZombieClasses().length;
    reze.server.log(
      `[ReZE-EZ] Escapers-Zone compat active (items=${itemCount}, hclasses=${hcCount}, zclasses=${zcCount}).`
    );
  }
}

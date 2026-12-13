/**
 * ReZE Native — Custom Weapons Runtime Hooks, Shop Wiring & Lifecycle
 * (`addons/custom_weapons/runtime.js`)
 */

import * as reze from "reze";
import * as cfg from "../../core/config.js";
import * as core from "../../core/engine.js";
import { CSW_P228 } from "../../core/constants.js";
import * as shop from "../../modules/shop.js";
import * as materia from "../materia.js";
import {
  clearAllAltFireCooldowns,
  clearPlayerAltFireCooldowns,
  precacheAltFireAssets,
  registerBuiltInAltFires,
  resetAltFireState,
  restoreAltFireCooldowns,
  snapshotAltFireCooldowns,
  triggerAltFire,
} from "./altfire.js";
import {
  applyWeaponEntityBodySkin,
  clearAllPlayerWeapons,
  clearCustomWeaponSlot,
  clearPlayerWeapons,
  getCustomWeapons,
  getPlayerCustomWeapon,
  giveCustomWeapon,
  loadCustomWeaponsFromConfig,
  precacheAllCustomWeaponModels,
  resetRegistry,
  restorePlayerWeapons,
  snapshotPlayerWeapons,
} from "./registry.js";
import {
  cleanupSkins,
  clearSessionSkins,
  getEquippedSkin,
  initSkins,
  loadSkinsFromConfig,
  precacheAllSkinModels,
} from "./skins.js";

const SNAPSHOT_KEY = "customWeapons.runtime";

let initialized = false;
const unsubs = [];
const registeredShopKeys = new Set();

function formatShopDescription(spec) {
  const parts = [];
  if (spec.damageMult !== 1.0) {
    parts.push(`${Math.round(spec.damageMult * 100)}% DMG`);
  }
  if (spec.knockbackMult !== 1.0) {
    parts.push(`${Math.round(spec.knockbackMult * 100)}% KB`);
  }
  if (spec.altFire) {
    parts.push(`RMB: ${spec.altFire}`);
  }
  return parts.join(" | ") || spec.baseWeapon;
}

/** Sync enabled custom weapons (`cost > 0`) into `modules/shop.js`. */
export function syncCustomWeaponsShop() {
  const activeShopKeys = new Set();

  for (const spec of getCustomWeapons()) {
    const shopKey = `cw_${spec.key}`;
    const shouldExpose = spec.enabled && spec.cost > 0;
    if (!shouldExpose && !registeredShopKeys.has(shopKey)) continue;

    activeShopKeys.add(shopKey);
    registeredShopKeys.add(shopKey);
    shop.registerItem({
      key: shopKey,
      name: spec.name,
      desc: formatShopDescription(spec),
      cost: spec.cost,
      team: "human",
      category: "weapon",
      enabled: shouldExpose,
      aliases: [spec.key],
      canBuy: (playerId) => {
        const p = reze.players.byId(playerId);
        if (spec.baseWeaponId === CSW_P228 && materia.getPlayerMateria?.(playerId) !== null) {
          p?.chat?.("^4[ReZE]^1 Cannot equip this weapon while carrying a Materia.");
          return false;
        }
        const held = getPlayerCustomWeapon(playerId, spec.baseWeaponId);
        if (held && held.key === spec.key) {
          p?.chat?.(`^4[ReZE]^1 You already own ^3${spec.name}^1!`);
          return false;
        }
        return true;
      },
      onBuy: (playerId) => {
        if (!giveCustomWeapon(playerId, spec.key)) return;
        const p = reze.players.byId(playerId);
        if (p && !p.bot) {
          const altHint = spec.altFire
            ? ` Press ^3Right-Click^1 for ^3${spec.altFire}^1 (${spec.altCooldown}s CD).`
            : "";
          p.chat?.(`^4[ReZE]^1 Equipped ^3${spec.name}^1!${altHint}`);
        }
      },
    });
  }

  for (const oldKey of registeredShopKeys) {
    if (activeShopKeys.has(oldKey)) continue;
    const entry = shop.findItem(oldKey);
    if (entry) entry.enabled = false;
  }
}

function applyDeployVisuals(ev, spec) {
  if (!ev || !spec) return;
  if (spec.viewModel) ev.viewModel = spec.viewModel;
  if (spec.worldModel) ev.weaponModel = spec.worldModel;
  ev.viewBody = spec.viewBody;
  ev.skin = spec.skin;
  applyWeaponEntityBodySkin(Number(ev.weaponEnt) || 0, spec.viewBody, spec.skin);
}

function onWeaponDeploy(ev) {
  const p = ev?.player;
  if (!p || !p.connected || !p.alive || !core.isHuman(p.id)) return;
  if (ev.weaponId === CSW_P228 && materia.getPlayerMateria?.(p.id) !== null) return;

  const customSpec = getPlayerCustomWeapon(p.id, ev.weaponId);
  if (customSpec) {
    applyDeployVisuals(ev, customSpec);
    return;
  }

  const skinSpec = getEquippedSkin(p.id, ev.weaponId);
  if (skinSpec) {
    applyDeployVisuals(ev, skinSpec);
  }
}

function onWeaponAltFire(ev) {
  const p = ev?.player;
  if (!p || !p.connected || !p.alive || !core.isHuman(p.id)) return;
  if (ev.weaponId === CSW_P228 && materia.getPlayerMateria?.(p.id) !== null) return;

  const spec = getPlayerCustomWeapon(p.id, ev.weaponId);
  if (!spec || !spec.altFire) return;

  ev.cancel?.();
  triggerAltFire(p, spec, ev);
}

function onDamagePre(ev) {
  if (!ev || !(ev.attackerId > 0) || !(ev.weaponId > 0)) return;
  if (!core.isHuman(ev.attackerId) || !core.isZombie(ev.victimId)) return;

  const spec = getPlayerCustomWeapon(ev.attackerId, ev.weaponId);
  if (!spec) return;
  if (Number.isFinite(spec.damageMult) && spec.damageMult !== 1.0) {
    ev.damage = Math.max(0.0, Number(ev.damage) * spec.damageMult);
  }
}

function onKnockbackPre(ev) {
  if (!ev || !(ev.attackerId > 0) || !(ev.weaponId > 0)) return;
  if (!core.isHuman(ev.attackerId)) return;

  const spec = getPlayerCustomWeapon(ev.attackerId, ev.weaponId);
  if (!spec) return;
  if (Number.isFinite(spec.knockbackMult) && spec.knockbackMult !== 1.0) {
    ev.force = Math.max(0.0, Number(ev.force) * spec.knockbackMult);
  }
}

function clearSlotState(playerId) {
  if (!(playerId > 0)) return;
  clearPlayerWeapons(playerId);
  clearPlayerAltFireCooldowns(playerId);
}

function onPlayerDisconnect(ev) {
  const pid = Number(ev?.playerId) || 0;
  if (pid <= 0) return;
  clearSlotState(pid);
  clearSessionSkins(pid);
}

function onPlayerKilledPost(ev) {
  const vid = typeof ev?.victim === "number" ? ev.victim : Number(ev?.victim?.id) || 0;
  clearSlotState(vid);
}

function onInfectPost(ev) {
  const vid = Number(ev?.victim ?? ev?.id) || 0;
  clearSlotState(vid);
}

function onRoundReset() {
  clearAllPlayerWeapons();
  clearAllAltFireCooldowns();
}

// Dropping a custom weapon must clear its (playerId, baseWeaponId) ownership
// so its stats never leak back onto a vanilla gun of the same base weapon.
function onClientCommand(ev) {
  const cmd = String(ev?.command || "").toLowerCase();
  if (cmd !== "drop") return;
  const p = ev?.player;
  if (!p || !p.connected) return;
  const wid = Number(p.activeWeaponId) || 0;
  if (!(wid > 0)) return;
  if (getPlayerCustomWeapon(p.id, wid)) clearCustomWeaponSlot(p.id, wid);
}

/** Initialize custom weapons, skins, shop entries, and runtime event hooks. */
export function initCustomWeapons() {
  if (initialized) return;
  initialized = true;

  registerBuiltInAltFires();
  precacheAltFireAssets();
  loadCustomWeaponsFromConfig();
  initSkins();
  loadSkinsFromConfig();
  syncCustomWeaponsShop();

  unsubs.push(
    cfg.onReload(() => {
      loadCustomWeaponsFromConfig();
      loadSkinsFromConfig();
      syncCustomWeaponsShop();
    }),
    reze.on("map_start", () => {
      onRoundReset();
      precacheAltFireAssets();
      precacheAllCustomWeaponModels();
      precacheAllSkinModels();
    }),
    reze.on("weapon_deploy", onWeaponDeploy),
    reze.on("weapon_alt_fire", onWeaponAltFire),
    reze.on("client_command", onClientCommand),
    core.on("damage_pre", onDamagePre),
    core.on("knockback_pre", onKnockbackPre),
    reze.on("player_disconnect", onPlayerDisconnect),
    core.on("player_killed_post", onPlayerKilledPost),
    core.on("infect_post", onInfectPost),
    core.on("round_start_pre", onRoundReset),
    core.on("round_start", onRoundReset),
    core.on("round_end", onRoundReset),
    core.on("profile_loaded", (ev) => {
      if (ev?.playerId) clearSessionSkins(ev.playerId);
    })
  );
}

/** Snapshot custom weapon ownership and alt-fire cooldowns across `reze_js_reload`. */
export function snapshotCustomWeaponsLifecycle() {
  reze.state?.set?.(SNAPSHOT_KEY, {
    ownership: snapshotPlayerWeapons(),
    altFireCooldowns: snapshotAltFireCooldowns(),
  });
}

/** Restore custom weapon ownership and alt-fire cooldowns after `reze_js_reload`. */
export function restoreCustomWeaponsLifecycle() {
  const saved = reze.state?.get?.(SNAPSHOT_KEY);
  if (typeof reze.state?.del === "function") reze.state.del(SNAPSHOT_KEY);
  if (!saved || typeof saved !== "object") return;
  restorePlayerWeapons(saved.ownership);
  restoreAltFireCooldowns(saved.altFireCooldowns);
}

/** Tear down all custom weapon listeners, commands, shop state, and caches. */
export function cleanupCustomWeapons() {
  while (unsubs.length > 0) {
    const unsub = unsubs.pop();
    if (typeof unsub === "function") unsub();
  }
  for (const key of registeredShopKeys) {
    const item = shop.findItem(key);
    if (item) item.enabled = false;
  }
  registeredShopKeys.clear();
  cleanupSkins();
  resetAltFireState();
  resetRegistry();
  initialized = false;
}

/**
 * ReZE Native — Weapon Skins & Submodel Persistence
 * (`addons/custom_weapons/skins.js`)
 */

import * as reze from "reze";
import * as cfg from "../../core/config.js";
import * as commands from "../../core/commands.js";
import * as core from "../../core/engine.js";
import * as i18n from "../../core/i18n.js";
import { isValidPlayerId } from "../../core/utils.js";
import * as admin from "../../modules/admin.js";
import * as econ from "../../modules/economy.js";
import * as profiles from "../../modules/profiles.js";
import * as shop from "../../modules/shop.js";
import {
  applyWeaponEntityBodySkin,
  applyWeaponVisualsImmediate,
  getPlayerCustomWeapon,
  normalizeWeaponClass,
  precacheNonEmptyModels,
  resolveWeaponClassname,
  resolveWeaponId,
} from "./registry.js";

const SKIN_EXTENSION_NS = "weapon_skins";

const skinsByKey = new Map();
const jsSkinSpecs = new Map();
// Fallback in-memory equipped map when a slot has no bound disk profile yet
const sessionSkins = new Map();

let unregExtension = null;
let unregCommand = null;
let unregMoreMenu = null;

function toNonNegInt(val, fallback = 0) {
  const n = Number(val);
  return Number.isFinite(n) ? Math.max(0, Math.trunc(n)) : fallback;
}

function hasVipAccess(playerId) {
  if (admin.isAdmin(playerId)) return true;
  const p = reze.players.byId(playerId);
  if (!p || !p.connected || p.bot) return false;
  // users.ini VIP flags plus dynamic VIP providers (e.g. Happy Hour free-VIPs)
  if (admin.hasAllFlags(playerId, "t")) return true;
  // Host-exposed per-player admin flag string (bridge/test fallback)
  if (typeof p.getAdminFlags === "function" && String(p.getAdminFlags() || "").trim() !== "") {
    return true;
  }
  const auth = String(p.authId || "").trim().toUpperCase();
  if (auth) {
    const steamIds = cfg.get("admin.steamids", cfg.get("admin.admins", []));
    if (
      Array.isArray(steamIds) &&
      steamIds.some((s) => String(s || "").trim().toUpperCase() === auth)
    ) {
      return true;
    }
  }
  return false;
}

/** Normalize a weapon skin entry from `weapons.json` or `registerSkin()`. */
export function normalizeSkinSpec(raw) {
  if (!raw || typeof raw !== "object") {
    throw new TypeError("Weapon skin spec must be an object");
  }
  const key = String(raw.key || "").trim().toLowerCase();
  if (!key) {
    throw new TypeError("Weapon skin requires a non-empty key");
  }
  const weapon = normalizeWeaponClass(raw.weapon ?? raw.base_weapon ?? raw.baseWeapon ?? "");
  const weaponId = resolveWeaponId(weapon);
  if (!weapon || weaponId <= 0) {
    throw new TypeError(
      `Weapon skin '${key}' has invalid weapon '${raw.weapon ?? raw.base_weapon ?? ""}'`
    );
  }

  const viewModel = String(raw.view_model ?? raw.viewModel ?? "").trim();
  const worldModel = String(raw.world_model ?? raw.worldModel ?? raw.weaponModel ?? "").trim();
  const viewBody = toNonNegInt(raw.view_body ?? raw.viewBody, 0);
  const skin = toNonNegInt(raw.skin, 0);
  const vipOnly = Boolean(raw.vip_only ?? raw.vipOnly ?? false);
  const minLevel = toNonNegInt(raw.min_level ?? raw.minLevel, 0);
  const enabled = raw.enabled !== false;

  return {
    key,
    name: String(raw.name || key).trim() || key,
    weapon,
    weaponId,
    viewModel,
    view_model: viewModel,
    worldModel,
    world_model: worldModel,
    weaponModel: worldModel,
    viewBody,
    view_body: viewBody,
    skin,
    vipOnly,
    vip_only: vipOnly,
    minLevel,
    min_level: minLevel,
    enabled,
  };
}

/** Register or update a weapon skin programmatically from JS plugins. */
export function registerSkin(spec) {
  const normalized = normalizeSkinSpec(spec);
  jsSkinSpecs.set(normalized.key, normalized);
  skinsByKey.set(normalized.key, normalized);
  precacheNonEmptyModels(normalized.viewModel, normalized.worldModel);
  return { ...normalized };
}

/** Load skins from `weapons.skins` and re-overlay JS-registered entries. */
export function loadSkinsFromConfig() {
  const dom = cfg.getDomain("weapons") || {};
  const rawList = Array.isArray(dom.skins) ? dom.skins : [];
  skinsByKey.clear();

  for (const raw of rawList) {
    try {
      const normalized = normalizeSkinSpec(raw);
      skinsByKey.set(normalized.key, normalized);
      precacheNonEmptyModels(normalized.viewModel, normalized.worldModel);
    } catch (err) {
      reze.server?.error?.(`[ReZE CustomWeapons] Ignoring invalid skin entry: ${err}`);
    }
  }

  for (const [key, spec] of jsSkinSpecs.entries()) {
    skinsByKey.set(key, spec);
    precacheNonEmptyModels(spec.viewModel, spec.worldModel);
  }
}

/** Precache models for all registered skins (on map_start). */
export function precacheAllSkinModels() {
  for (const spec of skinsByKey.values()) {
    precacheNonEmptyModels(spec.viewModel, spec.worldModel);
  }
}

/** Return registered skins, optionally filtered by `weapon_*` name or CSW ID. */
export function getSkins(weaponOrId = undefined) {
  const filterCls =
    weaponOrId === undefined || weaponOrId === null || weaponOrId === ""
      ? ""
      : typeof weaponOrId === "number"
        ? resolveWeaponClassname(weaponOrId)
        : normalizeWeaponClass(weaponOrId);
  const out = [];
  for (const spec of skinsByKey.values()) {
    if (filterCls && spec.weapon !== filterCls) continue;
    out.push({ ...spec });
  }
  return out;
}

/** Find a weapon skin definition by key (case-insensitive). */
export function findSkin(key) {
  const k = String(key || "").trim().toLowerCase();
  const spec = k ? skinsByKey.get(k) : null;
  return spec ? { ...spec } : null;
}

/** Check whether `playerId` satisfies `enabled`, `vip_only`, and `min_level`. */
export function canUseSkin(playerId, skinOrKey) {
  const spec =
    typeof skinOrKey === "string"
      ? skinsByKey.get(skinOrKey.trim().toLowerCase())
      : skinOrKey;
  if (!spec || !spec.enabled) {
    return { ok: false, reason: "unavailable" };
  }
  if (spec.vipOnly && !hasVipAccess(playerId)) {
    return { ok: false, reason: "vip_only" };
  }
  const level = econ.getLevel(playerId);
  if (spec.minLevel > 0 && level < spec.minLevel) {
    return { ok: false, reason: "min_level", requiredLevel: spec.minLevel, level };
  }
  return { ok: true };
}

function readEquippedMap(playerId) {
  const profile = profiles.getProfileForPlayerId?.(playerId);
  if (profile) {
    const ext = profiles.getExtension(profile, SKIN_EXTENSION_NS);
    return ext && typeof ext.equipped === "object" && ext.equipped ? ext.equipped : {};
  }
  return sessionSkins.get(playerId) || {};
}

function writeEquippedMap(playerId, updater) {
  const profile = profiles.getProfileForPlayerId?.(playerId);
  if (profile) {
    const updated = profiles.updateExtension(profile, SKIN_EXTENSION_NS, (cur) => {
      const prev = cur && typeof cur.equipped === "object" && cur.equipped ? cur.equipped : {};
      return { equipped: updater({ ...prev }) };
    });
    if (profile.profileId) profiles.markDirty(profile.profileId);
    return updated?.equipped || {};
  }
  const prev = sessionSkins.get(playerId) || {};
  const next = updater({ ...prev });
  sessionSkins.set(playerId, next);
  return next;
}

/** Equip a skin for `playerId`, persist it to their profile, and update active view body. */
export function equipSkin(playerId, key) {
  const pid = Number(playerId);
  if (!isValidPlayerId(pid)) return { ok: false, reason: "invalid_player" };

  const p = reze.players.byId(pid);
  if (!p || !p.connected) return { ok: false, reason: "disconnected" };

  const spec = skinsByKey.get(String(key || "").trim().toLowerCase());
  if (!spec || !spec.enabled) {
    p.chat?.(i18n.t(pid, "skins.unavailable"));
    return { ok: false, reason: "unavailable" };
  }

  const access = canUseSkin(pid, spec);
  if (!access.ok) {
    if (access.reason === "vip_only") {
      p.chat?.(i18n.t(pid, "skins.requires_vip", { name: spec.name }));
    } else if (access.reason === "min_level") {
      p.chat?.(
        i18n.t(pid, "skins.requires_level", {
          name: spec.name,
          reqLevel: spec.minLevel,
          level: access.level,
        })
      );
    }
    return access;
  }

  writeEquippedMap(pid, (map) => {
    map[spec.weapon] = spec.key;
    return map;
  });

  if (
    p.alive &&
    core.isHuman(pid) &&
    Number(p.activeWeaponId) === spec.weaponId &&
    !getPlayerCustomWeapon(pid, spec.weaponId)
  ) {
    applyWeaponVisualsImmediate(p, spec);
  }

  if (!p.bot) {
    p.chat?.(i18n.t(pid, "skins.equipped", { name: spec.name, weapon: spec.weapon }));
  }
  return { ok: true, skin: { ...spec } };
}

/** Clear the equipped skin for `weaponOrId` on `playerId`. */
export function unequipSkin(playerId, weaponOrId) {
  const pid = Number(playerId);
  if (!isValidPlayerId(pid)) return false;

  const weaponClass =
    typeof weaponOrId === "number"
      ? resolveWeaponClassname(weaponOrId)
      : normalizeWeaponClass(weaponOrId);
  if (!weaponClass) return false;

  const prev = readEquippedMap(pid);
  if (!(weaponClass in prev)) return false;

  writeEquippedMap(pid, (map) => {
    delete map[weaponClass];
    return map;
  });

  const p = reze.players.byId(pid);
  const wid = resolveWeaponId(weaponClass);
  if (
    p &&
    p.connected &&
    p.alive &&
    core.isHuman(pid) &&
    Number(p.activeWeaponId) === wid &&
    !getPlayerCustomWeapon(pid, wid)
  ) {
    applyWeaponEntityBodySkin(Number(p.activeWeaponEnt) || 0, 0, 0);
    p.sendWeaponAnim?.(0, 0);
  }
  return true;
}

/** Return the active equipped skin spec for `(playerId, weaponOrId)`, or `null`. */
export function getEquippedSkin(playerId, weaponOrId) {
  const pid = Number(playerId);
  if (!isValidPlayerId(pid)) return null;

  const weaponClass =
    typeof weaponOrId === "number"
      ? resolveWeaponClassname(weaponOrId)
      : normalizeWeaponClass(weaponOrId);
  if (!weaponClass) return null;

  const equipped = readEquippedMap(pid);
  const skinKey = equipped?.[weaponClass];
  if (!skinKey) return null;

  const spec = skinsByKey.get(String(skinKey).trim().toLowerCase());
  if (!spec || !spec.enabled) return null;
  if (!canUseSkin(pid, spec).ok) return null;
  return { ...spec };
}

/** Open the interactive `/skins` selection menu for a connected non-bot player. */
export function openSkinsMenu(playerId) {
  const pid = Number(playerId);
  const p = reze.players.byId(pid);
  if (!p || !p.connected || p.bot) return false;

  const available = [...skinsByKey.values()].filter((s) => s.enabled);
  if (available.length === 0) {
    p.chat?.(i18n.t(pid, "skins.no_skins"));
    return false;
  }

  const equipped = readEquippedMap(pid);
  const items = [];
  for (const spec of available) {
    const isEquipped = equipped?.[spec.weapon] === spec.key;
    const access = canUseSkin(pid, spec);
    let badge = "";
    if (isEquipped) badge = ` ${i18n.t(pid, "skins.badge_active")}`;
    else if (!access.ok && access.reason === "vip_only") badge = ` ${i18n.t(pid, "skins.badge_vip")}`;
    else if (!access.ok && access.reason === "min_level") badge = ` ${i18n.t(pid, "skins.badge_level", { level: spec.minLevel })}`;

    items.push({
      id: `skin:${spec.key}`,
      label: `${access.ok ? "\\w" : "\\d"}${spec.name} \\d(${spec.weapon})${badge}`,
      enabled: access.ok,
    });
  }

  for (const weaponClass of Object.keys(equipped || {})) {
    if (!equipped[weaponClass]) continue;
    items.push({
      id: `reset:${weaponClass}`,
      label: i18n.t(pid, "skins.reset_label", { weapon: weaponClass }),
      enabled: true,
    });
  }

  p.showMenu(
    {
      title: i18n.t(pid, "skins.menu_title"),
      items,
      exitOption: true,
    },
    (_idx, itemId) => {
      if (!itemId) return;
      if (itemId.startsWith("skin:")) {
        equipSkin(pid, itemId.slice(5));
      } else if (itemId.startsWith("reset:")) {
        const cls = itemId.slice(6);
        if (unequipSkin(pid, cls)) {
          p.chat?.(i18n.t(pid, "skins.reset_one", { weapon: cls }));
        }
      }
    }
  );
  return true;
}

/** Clear ephemeral session skin fallback for `playerId`. */
export function clearSessionSkins(playerId) {
  sessionSkins.delete(Number(playerId));
}

/** Register the `weapon_skins` profile extension, `/skins` command, and menu item. */
export function initSkins() {
  if (!unregExtension) {
    unregExtension = profiles.registerExtension(
      SKIN_EXTENSION_NS,
      { equipped: {} },
      {
        merge(targetVal, sourceVal) {
          return {
            equipped: {
              ...(sourceVal && typeof sourceVal.equipped === "object" ? sourceVal.equipped : {}),
              ...(targetVal && typeof targetVal.equipped === "object" ? targetVal.equipped : {}),
            },
          };
        },
      }
    );
  }

  if (!unregCommand) {
    unregCommand = commands.registerCommand({
      id: "custom_weapons.skins",
      chat: ["skins", "skin"],
      console: ["reze_skins", "reze_skin"],
      description: "Open the weapon skins menu or equip a skin by key",
      usage: "/skins [skin_key|reset [weapon]]",
      helpCategory: "combat",
      handler({ player, playerId, args }) {
        if (!player) return false;
        const first = String(args?.[0] || "").trim().toLowerCase();
        if (!first) {
          openSkinsMenu(playerId);
          return true;
        }
        if (first === "reset" || first === "clear") {
          const targetWeapon = args?.[1] ? normalizeWeaponClass(args[1]) : "";
          if (targetWeapon) {
            const ok = unequipSkin(playerId, targetWeapon);
            player.chat?.(
              ok
                ? i18n.t(playerId, "skins.reset_one", { weapon: targetWeapon })
                : i18n.t(playerId, "skins.reset_none", { weapon: targetWeapon })
            );
            return ok;
          }
          const cur = readEquippedMap(playerId);
          for (const cls of Object.keys(cur)) unequipSkin(playerId, cls);
          player.chat?.(i18n.t(playerId, "skins.reset_all"));
          return true;
        }
        return equipSkin(playerId, first).ok;
      },
    });
  }

  if (!unregMoreMenu && typeof shop.registerMoreMenuItem === "function") {
    unregMoreMenu = shop.registerMoreMenuItem({
      id: "weapon_skins",
      label: (pid) => i18n.t(pid, "skins.more_menu_item"),
      order: 45,
      onSelect: (id) => openSkinsMenu(id),
    });
  }
}

/** Tear down skin registrations and session fallback state. */
export function cleanupSkins() {
  if (typeof unregCommand === "function") unregCommand();
  if (typeof unregMoreMenu === "function") unregMoreMenu();
  if (typeof unregExtension === "function") unregExtension();
  unregCommand = null;
  unregMoreMenu = null;
  unregExtension = null;
  skinsByKey.clear();
  jsSkinSpecs.clear();
  sessionSkins.clear();
}

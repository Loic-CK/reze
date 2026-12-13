/**
 * ReZE Native — Custom Weapons Registry & Per-Player Ownership
 * (`addons/custom_weapons/registry.js`)
 */

import * as reze from "reze";
import * as assets from "../../core/assets.js";
import * as cfg from "../../core/config.js";
import * as core from "../../core/engine.js";
import { CSW_P228, MAX_WEAPONS } from "../../core/constants.js";
import { isValidPlayerId } from "../../core/utils.js";
import * as materia from "../materia.js";

const FALLBACK_WEAPON_IDS = Object.freeze({
  weapon_p228: 1,
  weapon_scout: 3,
  weapon_hegrenade: 4,
  weapon_xm1014: 5,
  weapon_mac10: 7,
  weapon_aug: 8,
  weapon_smokegrenade: 9,
  weapon_elite: 10,
  weapon_fiveseven: 11,
  weapon_ump45: 12,
  weapon_sg550: 13,
  weapon_galil: 14,
  weapon_famas: 15,
  weapon_usp: 16,
  weapon_glock18: 17,
  weapon_awp: 18,
  weapon_mp5navy: 19,
  weapon_m249: 20,
  weapon_m3: 21,
  weapon_m4a1: 22,
  weapon_tmp: 23,
  weapon_g3sg1: 24,
  weapon_flashbang: 25,
  weapon_deagle: 26,
  weapon_sg552: 27,
  weapon_ak47: 28,
  weapon_knife: 29,
  weapon_p90: 30,
});

const WEAPON_NAME_BY_ID = Object.freeze(
  Object.fromEntries(Object.entries(FALLBACK_WEAPON_IDS).map(([name, id]) => [id, name]))
);

const WEAPON_SLOT_BY_NAME = Object.freeze({
  weapon_scout: 1,
  weapon_xm1014: 1,
  weapon_mac10: 1,
  weapon_aug: 1,
  weapon_ump45: 1,
  weapon_sg550: 1,
  weapon_galil: 1,
  weapon_famas: 1,
  weapon_awp: 1,
  weapon_mp5navy: 1,
  weapon_m249: 1,
  weapon_m3: 1,
  weapon_m4a1: 1,
  weapon_tmp: 1,
  weapon_g3sg1: 1,
  weapon_sg552: 1,
  weapon_ak47: 1,
  weapon_p90: 1,
  weapon_p228: 2,
  weapon_elite: 2,
  weapon_fiveseven: 2,
  weapon_usp: 2,
  weapon_glock18: 2,
  weapon_deagle: 2,
  weapon_knife: 3,
  weapon_hegrenade: 4,
  weapon_flashbang: 4,
  weapon_smokegrenade: 4,
});

const weaponsByKey = new Map();
const jsSpecs = new Map();
// Map<playerId, Map<weaponId, weaponKey>>
const playerWeapons = new Map();

/** Normalize a weapon classname to lowercase with `weapon_` prefix. */
export function normalizeWeaponClass(name) {
  const raw = String(name || "").trim().toLowerCase();
  if (!raw) return "";
  return raw.startsWith("weapon_") ? raw : `weapon_${raw}`;
}

/** Resolve a weapon classname or numeric CSW_* ID to a valid weapon ID. */
export function resolveWeaponId(nameOrId) {
  if (typeof nameOrId === "number" && Number.isInteger(nameOrId)) {
    return nameOrId > 0 && nameOrId < MAX_WEAPONS ? nameOrId : 0;
  }
  const cls = normalizeWeaponClass(nameOrId);
  if (!cls) return 0;
  const nativeId = Number(reze.entities?.getWeaponIdByName?.(cls)) || 0;
  if (nativeId > 0 && nativeId < MAX_WEAPONS) return nativeId;
  return FALLBACK_WEAPON_IDS[cls] || 0;
}

/** Resolve a numeric CSW_* weapon ID back to a `weapon_*` classname. */
export function resolveWeaponClassname(weaponId) {
  const id = Number(weaponId);
  return Number.isInteger(id) && id > 0 ? WEAPON_NAME_BY_ID[id] || "" : "";
}

/** Return the CS inventory slot (1..4) for a weapon classname, or `0`. */
export function getWeaponSlot(nameOrId) {
  const cls = typeof nameOrId === "number" ? resolveWeaponClassname(nameOrId) : normalizeWeaponClass(nameOrId);
  return WEAPON_SLOT_BY_NAME[cls] || 0;
}

/** Precache non-empty view/world models safely through `core/assets.js`. */
export function precacheNonEmptyModels(viewModel, worldModel) {
  if (viewModel) assets.precacheModel(viewModel);
  if (worldModel) assets.precacheModel(worldModel);
}

/**
 * Apply viewModel, worldModel, weapon entity submodel/skin, and immediate view
 * model body animation when a player is already holding the weapon.
 */
export function applyWeaponVisualsImmediate(player, spec) {
  if (!player || !spec) return;
  if (spec.viewModel) player.setViewModel?.(spec.viewModel);
  if (spec.worldModel) player.setWeaponModel?.(spec.worldModel);
  applyWeaponEntityBodySkin(Number(player.activeWeaponEnt) || 0, spec.viewBody, spec.skin);
  if (typeof player.sendWeaponAnim === "function") {
    player.sendWeaponAnim(0, spec.viewBody);
  }
}

/** Update `body` and `skin` properties on a weapon entity when supported. */
export function applyWeaponEntityBodySkin(weaponEntId, viewBody, skin) {
  if (!(weaponEntId > 0)) return;
  const ent = reze.entities?.byId?.(weaponEntId);
  if (!ent || !ent.valid) return;
  try {
    if ("body" in ent) ent.body = viewBody;
    if ("skin" in ent) ent.skin = skin;
  } catch (_err) {
    // ignore read-only entity mocks
  }
}

function toNonNegInt(val, fallback = 0) {
  const n = Number(val);
  return Number.isFinite(n) ? Math.max(0, Math.trunc(n)) : fallback;
}

function toNonNegFloat(val, fallback = 0) {
  const n = Number(val);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

/** Normalize a raw custom weapon definition from JSON config or JS plugins. */
export function normalizeCustomWeaponSpec(raw) {
  if (!raw || typeof raw !== "object") {
    throw new TypeError("Custom weapon spec must be an object");
  }
  const key = String(raw.key || "").trim().toLowerCase();
  if (!key) {
    throw new TypeError("Custom weapon requires a non-empty key");
  }
  const baseWeapon = normalizeWeaponClass(
    raw.base_weapon ?? raw.baseWeapon ?? raw.weapon ?? raw.classname ?? ""
  );
  const baseWeaponId = resolveWeaponId(baseWeapon);
  if (!baseWeapon || baseWeaponId <= 0) {
    throw new TypeError(
      `Custom weapon '${key}' has invalid base_weapon '${raw.base_weapon ?? raw.baseWeapon ?? ""}'`
    );
  }

  const dmgRaw = Number(raw.damage_mult ?? raw.damageMult ?? 1.0);
  const damageMult = Number.isFinite(dmgRaw) && dmgRaw > 0 ? dmgRaw : 1.0;
  const knockbackMult = toNonNegFloat(raw.knockback_mult ?? raw.knockbackMult, 1.0);
  const bpammo = toNonNegInt(raw.bpammo, 0);
  const cost = toNonNegInt(raw.cost, 0);
  const altFire = String(raw.alt_fire ?? raw.altFire ?? "").trim().toLowerCase();
  const altCooldown = toNonNegFloat(raw.alt_cooldown ?? raw.altCooldown, 0);
  const enabled = raw.enabled !== false;
  const viewModel = String(raw.view_model ?? raw.viewModel ?? "").trim();
  const worldModel = String(raw.world_model ?? raw.worldModel ?? raw.weaponModel ?? "").trim();
  const viewBody = toNonNegInt(raw.view_body ?? raw.viewBody, 0);
  const skin = toNonNegInt(raw.skin, 0);

  return {
    key,
    name: String(raw.name || key).trim() || key,
    baseWeapon,
    base_weapon: baseWeapon,
    baseWeaponId,
    damageMult,
    damage_mult: damageMult,
    knockbackMult,
    knockback_mult: knockbackMult,
    bpammo,
    cost,
    altFire,
    alt_fire: altFire,
    altCooldown,
    alt_cooldown: altCooldown,
    enabled,
    viewModel,
    view_model: viewModel,
    worldModel,
    world_model: worldModel,
    weaponModel: worldModel,
    viewBody,
    view_body: viewBody,
    skin,
  };
}

/** Register or update a custom weapon programmatically from JS plugins. */
export function registerWeapon(spec) {
  const normalized = normalizeCustomWeaponSpec(spec);
  jsSpecs.set(normalized.key, normalized);
  weaponsByKey.set(normalized.key, normalized);
  precacheNonEmptyModels(normalized.viewModel, normalized.worldModel);
  return { ...normalized };
}

/** Load custom weapons from `weapons.custom_weapons` and re-overlay JS entries. */
export function loadCustomWeaponsFromConfig() {
  const dom = cfg.getDomain("weapons") || {};
  const rawList = Array.isArray(dom.custom_weapons) ? dom.custom_weapons : [];
  weaponsByKey.clear();

  for (const raw of rawList) {
    try {
      const normalized = normalizeCustomWeaponSpec(raw);
      weaponsByKey.set(normalized.key, normalized);
      precacheNonEmptyModels(normalized.viewModel, normalized.worldModel);
    } catch (err) {
      reze.server?.error?.(`[ReZE CustomWeapons] Ignoring invalid custom weapon entry: ${err}`);
    }
  }

  for (const [key, spec] of jsSpecs.entries()) {
    weaponsByKey.set(key, spec);
    precacheNonEmptyModels(spec.viewModel, spec.worldModel);
  }
}

/** Precache models for all currently registered custom weapons (on map_start). */
export function precacheAllCustomWeaponModels() {
  for (const spec of weaponsByKey.values()) {
    precacheNonEmptyModels(spec.viewModel, spec.worldModel);
  }
}

/** Return shallow copies of all registered custom weapon specifications. */
export function getCustomWeapons() {
  return [...weaponsByKey.values()].map((spec) => ({ ...spec }));
}

/** Find a custom weapon definition by key (case-insensitive). */
export function findCustomWeapon(key) {
  const k = String(key || "").trim().toLowerCase();
  const spec = k ? weaponsByKey.get(k) : null;
  return spec ? { ...spec } : null;
}

/**
 * Give an alive human player a registered custom weapon, replacing any other
 * custom weapon in the same inventory slot while preserving carried Materia.
 */
export function giveCustomWeapon(playerId, key, opts = {}) {
  const pid = Number(playerId);
  if (!isValidPlayerId(pid)) return false;

  const p = reze.players.byId(pid);
  if (!p || !p.connected || !p.alive) return false;
  if (!opts.ignoreTeam && !core.isHuman(pid)) return false;

  const spec = weaponsByKey.get(String(key || "").trim().toLowerCase());
  if (!spec || (!spec.enabled && !opts.force)) return false;
  if (spec.baseWeaponId === CSW_P228 && materia.getPlayerMateria?.(pid) !== null) {
    return false;
  }

  const hadMateriaPistol =
    typeof p.hasItem === "function" &&
    p.hasItem("weapon_p228") &&
    materia.getPlayerMateria?.(pid) !== null;

  let slotMap = playerWeapons.get(pid);
  if (!slotMap) {
    slotMap = new Map();
    playerWeapons.set(pid, slotMap);
  }

  const targetSlot = getWeaponSlot(spec.baseWeapon);
  const previousSameSlot = [];
  if (targetSlot > 0) {
    for (const [existingWid, existingKey] of [...slotMap.entries()]) {
      if (getWeaponSlot(existingWid) === targetSlot) {
        previousSameSlot.push([existingWid, existingKey]);
        slotMap.delete(existingWid);
      }
    }
  }
  const previousSameWidKey = slotMap.get(spec.baseWeaponId) || null;
  slotMap.set(spec.baseWeaponId, spec.key);

  const giveType = reze.GiveType?.Replace ?? 1;
  const given = p.giveItem?.(spec.baseWeapon, giveType);
  if (given === false || (typeof given === "number" && given < 0)) {
    slotMap.delete(spec.baseWeaponId);
    if (previousSameWidKey) slotMap.set(spec.baseWeaponId, previousSameWidKey);
    for (const [wid, prevKey] of previousSameSlot) slotMap.set(wid, prevKey);
    if (slotMap.size === 0) playerWeapons.delete(pid);
    return false;
  }

  if (hadMateriaPistol && typeof p.hasItem === "function" && !p.hasItem("weapon_p228")) {
    const matEnt = p.giveItem("weapon_p228", reze.GiveType?.Append ?? 0);
    if (matEnt > 0) reze.entities?.setWeaponClip?.(matEnt, 0);
    p.setBpAmmo?.(CSW_P228, 0);
  }

  if (spec.bpammo > 0) {
    p.setBpAmmo?.(spec.baseWeaponId, spec.bpammo);
  }

  if (Number(p.activeWeaponId) === spec.baseWeaponId) {
    applyWeaponVisualsImmediate(p, spec);
  }

  return true;
}

/** Return the active custom weapon spec owned by `playerId` on `weaponId`. */
export function getPlayerCustomWeapon(playerId, weaponId = undefined) {
  const pid = Number(playerId);
  const slotMap = playerWeapons.get(pid);
  if (!slotMap) return null;

  const wid =
    weaponId === undefined
      ? Number(reze.players.byId(pid)?.activeWeaponId) || 0
      : Number(weaponId);
  if (!(wid > 0)) return null;

  const key = slotMap.get(wid);
  const spec = key ? weaponsByKey.get(key) : null;
  return spec ? { ...spec } : null;
}

/** Return all active `{ weaponId, weapon }` ownership entries for `playerId`. */
export function getPlayerCustomWeapons(playerId) {
  const slotMap = playerWeapons.get(Number(playerId));
  if (!slotMap) return [];
  const out = [];
  for (const [weaponId, key] of slotMap.entries()) {
    const spec = weaponsByKey.get(key);
    if (spec) out.push({ weaponId, weapon: { ...spec } });
  }
  return out;
}

/** Clear all active custom weapon ownership for a single player. */
export function clearPlayerWeapons(playerId) {
  playerWeapons.delete(Number(playerId));
}

/** Clear one `(playerId, weaponId)` custom weapon ownership entry. */
export function clearCustomWeaponSlot(playerId, weaponId) {
  const pid = Number(playerId);
  const wid = Number(weaponId);
  const slotMap = playerWeapons.get(pid);
  if (!slotMap || !(wid > 0)) return false;
  const had = slotMap.delete(wid);
  if (slotMap.size === 0) playerWeapons.delete(pid);
  return Boolean(had);
}

/** Clear all active custom weapon ownership across all players. */
export function clearAllPlayerWeapons() {
  playerWeapons.clear();
}

/** Snapshot active per-player ownership for `reze_js_reload`. */
export function snapshotPlayerWeapons() {
  return [...playerWeapons.entries()].map(([pid, map]) => [pid, [...map.entries()]]);
}

/** Restore active per-player ownership after `reze_js_reload`. */
export function restorePlayerWeapons(entries) {
  playerWeapons.clear();
  if (!Array.isArray(entries)) return;
  for (const item of entries) {
    if (!Array.isArray(item) || item.length !== 2) continue;
    const pid = Number(item[0]);
    const pairs = item[1];
    if (!isValidPlayerId(pid) || !Array.isArray(pairs)) continue;
    const slotMap = new Map();
    for (const pair of pairs) {
      if (!Array.isArray(pair) || pair.length !== 2) continue;
      const wid = Number(pair[0]);
      const key = String(pair[1] || "").trim().toLowerCase();
      if (Number.isInteger(wid) && wid > 0 && weaponsByKey.has(key)) {
        slotMap.set(wid, key);
      }
    }
    if (slotMap.size > 0) playerWeapons.set(pid, slotMap);
  }
}

/** Reset registry & ownership maps (used during lifecycle cleanup/tests). */
export function resetRegistry() {
  weaponsByKey.clear();
  jsSpecs.clear();
  playerWeapons.clear();
}

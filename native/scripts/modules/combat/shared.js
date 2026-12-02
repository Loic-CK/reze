import * as reze from "reze";
import * as core from "../../core/engine.js";
import {
  CSW_FLASHBANG as WEAPON_FLASHBANG,
  CSW_HEGRENADE as WEAPON_HEGRENADE,
  CSW_NONE as WEAPON_NONE,
  CSW_SMOKEGRENADE as WEAPON_SMOKEGRENADE,
  DMG_BLAST,
  DMG_GRENADE,
  FL_DUCKING,
  FL_FROZEN,
  FL_ONGROUND,
  MAX_SLOTS,
  MAX_WEAPONS,
} from "../../core/constants.js";
import { clamp } from "../../core/utils.js";

export {
  DMG_BLAST,
  DMG_GRENADE,
  FL_DUCKING,
  FL_FROZEN,
  FL_ONGROUND,
  MAX_SLOTS,
  MAX_WEAPONS,
  WEAPON_FLASHBANG,
  WEAPON_HEGRENADE,
  WEAPON_NONE,
  WEAPON_SMOKEGRENADE,
  clamp,
};
export const HITGROUP_GENERIC = 0;
export const HITGROUP_HEAD = 1;
export const HITGROUP_CHEST = 2;
export const HITGROUP_STOMACH = 3;
export const HITGROUP_LEFTARM = 4;
export const HITGROUP_RIGHTARM = 5;
export const HITGROUP_LEFTLEG = 6;
export const HITGROUP_RIGHTLEG = 7;
export const DEFAULT_TRAIL_SPRITE = "sprites/laserbeam.spr";
export const ARMOR_HIT_SOUND = "player/bhit_kevlar-1.wav";

export const SLOT_WEAPON_MAP = {
  [0]: { classname: "weapon_hegrenade", weaponId: WEAPON_HEGRENADE },
  [1]: { classname: "weapon_flashbang", weaponId: WEAPON_FLASHBANG },
  [2]: { classname: "weapon_smokegrenade", weaponId: WEAPON_SMOKEGRENADE },
};

export function isValidPlayerId(id) {
  return Number.isInteger(id) && id >= 1 && id <= reze.server.maxPlayers && id < MAX_SLOTS;
}

export function normalizeSlot(slot) {
  if (typeof slot === "number" && slot >= 0 && slot <= 2) return slot;
  const s = String(slot || "").trim().toLowerCase();
  if (s === "he" || s === "hegrenade" || s === "fire" || s === "napalm") return 0;
  if (s === "flash" || s === "flashbang" || s === "frost") return 1;
  if (s === "smoke" || s === "smokegrenade" || s === "flare" || s === "jumpbomb") return 2;
  return -1;
}

export function normalizeRgb(rgb, fallback = { r: 0, g: 0, b: 0 }) {
  if (!rgb) return fallback;
  if (Array.isArray(rgb) && rgb.length >= 3) {
    return {
      r: clamp(Math.round(Number(rgb[0]) || 0), 0, 255),
      g: clamp(Math.round(Number(rgb[1]) || 0), 0, 255),
      b: clamp(Math.round(Number(rgb[2]) || 0), 0, 255),
    };
  }
  if (typeof rgb === "object") {
    return {
      r: clamp(Math.round(Number(rgb.r) || 0), 0, 255),
      g: clamp(Math.round(Number(rgb.g) || 0), 0, 255),
      b: clamp(Math.round(Number(rgb.b) || 0), 0, 255),
    };
  }
  return fallback;
}

export function resolveWeaponIdByName(name) {
  let full = String(name || "").trim().toLowerCase();
  if (!full) return 0;
  if (!full.startsWith("weapon_")) full = `weapon_${full}`;
  const wid = reze.entities.getWeaponIdByName(full);
  return wid > 0 && wid < MAX_WEAPONS ? wid : 0;
}

export function resolveAttackWeapon(attacker, inflictor, damageBits) {
  if (attacker && inflictor === attacker.id) {
    return attacker.activeWeaponId || WEAPON_NONE;
  }
  if ((damageBits & (DMG_GRENADE | DMG_BLAST)) !== 0) {
    return WEAPON_HEGRENADE;
  }
  return WEAPON_NONE;
}

export function isFrozenAttacker(attacker) {
  if (!attacker) return false;
  if ((attacker.flags & FL_FROZEN) !== 0) return true;
  if (core.isFirstZombieFrozen(attacker.id)) return true;
  return false;
}

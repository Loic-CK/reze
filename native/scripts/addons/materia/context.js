import { RENDER_FX_GLOWSHELL, RENDER_FX_NONE, RENDER_NORMAL } from "../../core/constants.js";
import { clamp, numOrUndef, outPrint, stripQuotes, toVec3 } from "../../core/utils.js";
import { MATERIA_PRESETS } from "../materia_effects.js";

export {
  RENDER_FX_GLOWSHELL,
  RENDER_FX_NONE,
  RENDER_NORMAL,
  clamp,
  numOrUndef,
  outPrint,
  stripQuotes,
  toVec3,
};

export const IN_USE = 32;
export const IN_ATTACK = 1;
export const IN_ATTACK2 = 2048;
export const MATERIA_WEAPON_CLASS = "weapon_p228";
export const MATERIA_WEAPON_ID = 1;
export const RADAR_SLOT_BASE = 15;
export const RADAR_SLOT_COUNT = 6;
export const DROPPER_GRACE_SEC = 2.0;
export const ZONE_MIN_RADIUS = 120;
export const ZONE_MAX_RADIUS = 420;
export const PICKUP_MIN_RADIUS = 24;
export const PICKUP_MAX_RADIUS = 128;
export const TEAMS = ["human", "zombie", "any"];

export const SND_PICKUP = "items/gunpickup2.wav";
export const SND_CAST = "buttons/bell1.wav";

export const materiaContext = {
  initialized: false,
  sprPickupBeam: 0,
  materiaSpawns: [],
  activeInstances: [],
  nextInstanceId: 1,
  playerMateria: new Map(),
  lastButtons: new Map(),
  prevAttackHeld: new Set(),
  grantingWeapon: new Set(),
  lastEntityUseAt: new Map(),
  entWatchPrefs: new Map(),
  boxEntToInstance: new Map(),
  hadRadarInstances: false,
};

export function presetOf(type) {
  return MATERIA_PRESETS[String(type || "").toLowerCase()] || null;
}

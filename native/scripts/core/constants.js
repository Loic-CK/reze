/**
 * Shared GoldSrc / CS 1.6 engine constants used across ReZE core, modules, and addons.
 */

export const MAX_SLOTS = 33;
export const MAX_WEAPONS = 32;
export const INTERACTIVE_BUTTON_CLASSNAMES = Object.freeze([
  "func_button",
  "func_rot_button",
]);

// Entity flags (`edict->v.flags`)
export const FL_ONGROUND = 1 << 9;
export const FL_INWATER = 1 << 10;
export const FL_FROZEN = 1 << 12;
export const FL_DUCKING = 1 << 14;

// Entity movetypes (`edict->v.movetype`)
export const MOVETYPE_WALK = 3;
export const MOVETYPE_NOCLIP = 8;

// Entity rendering (`setRendering`)
export const RENDER_FX_NONE = 0;
export const RENDER_FX_GLOWSHELL = 19;
export const RENDER_NORMAL = 0;

// Damage flags
export const DMG_BLAST = 1 << 6;
export const DMG_GRENADE = 1 << 24;

// CSW weapon IDs
export const CSW_NONE = 0;
export const CSW_P228 = 1;
export const CSW_HEGRENADE = 4;
export const CSW_SMOKEGRENADE = 9;
export const CSW_FLASHBANG = 25;

export const MOVETYPE_WALK = 3;
export const MOVETYPE_NOCLIP = 8;
export const SPR_WIREFRAME = "sprites/laserbeam.spr";

export const MENU_PAGE_SIZE = 7;
export const YAW_SNAP_STEPS = [0, 45, 90];
export const TRIGGER_BSP_CLASSES = new Set([
  "func_button",
  "func_rot_button",
  "momentary_rot_button",
  "func_breakable",
  "trigger_once",
  "trigger_multiple",
  "func_door",
  "func_door_rotating",
]);
export const EXPORT_CHUNK_CHARS = 220;
export const MAX_BEAMS_PER_TICK = 20;
export const MAX_LIVE_SEGMENTS = 80;

export const zoneEditorState = {
  initialized: false,
  sprWireframe: 0,
  adapters: new Map(),
  sessions: new Map(),
  tickCounter: 0,
  previewTimers: new Set(),
};

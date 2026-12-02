import { MOVETYPE_NOCLIP, MOVETYPE_WALK } from "../../core/constants.js";
import { clamp, stripQuotes } from "../../core/utils.js";

export { MOVETYPE_NOCLIP, MOVETYPE_WALK, clamp, stripQuotes };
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

export function getAdapter(typeKey) {
  return zoneEditorState.adapters.get(String(typeKey || "").trim().toLowerCase()) || null;
}

export function registerZoneType(typeKey, adapter) {
  const key = String(typeKey || "").trim().toLowerCase();
  if (!key || !adapter || typeof adapter !== "object") return false;
  zoneEditorState.adapters.set(key, adapter);
  return true;
}

export function getRegisteredZoneTypes() {
  return [...zoneEditorState.adapters.keys()];
}

export function fmtPos(v) {
  if (!v) return "(?, ?, ?)";
  return `(${Math.round(v.x)}, ${Math.round(v.y)}, ${Math.round(v.z)})`;
}

export function sameZoneId(a, b) {
  return String(a) === String(b);
}

export function selectedZoneOf(session) {
  if (!session) return null;
  return session.zones.find((z) => sameZoneId(z.id, session.selectedZoneId)) || null;
}

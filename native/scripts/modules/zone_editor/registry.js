import { zoneEditorState } from "./state.js";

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

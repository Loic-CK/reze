import { zoneEditorState } from "./state.js";

export function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

export function stripQuotes(s) {
  const t = String(s || "").trim();
  if (t.length >= 2 && t.startsWith('"') && t.endsWith('"')) {
    return t.slice(1, -1).trim();
  }
  return t;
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

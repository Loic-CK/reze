import * as reze from "reze";
import * as hud from "../../modules/hud.js";

export function broadcastDhud(text, color, y = 0.24, holdTime = 3.0) {
  for (const p of reze.players.all()) {
    if (!p.connected || p.bot || p.hltv) continue;
    if (!hud.isHudEnabled(p.id)) continue;
    p.dhud(
      { r: color.r, g: color.g, b: color.b, x: -1.0, y, holdTime, fadeIn: 0.1, fadeOut: 0.4 },
      text
    );
  }
}

export function probeFloor(pos) {
  const tr = reze.entities.traceLine(
    { x: pos.x, y: pos.y, z: pos.z + 48 },
    { x: pos.x, y: pos.y, z: pos.z - 512 },
    0,
    true
  );
  if (tr && !tr.allSolid && tr.fraction < 1.0) return tr.endPos.z;
  return pos.z - 36;
}

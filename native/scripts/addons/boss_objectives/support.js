import * as hud from "../../modules/hud.js";
import { broadcastDhud as sharedBroadcastDhud, probeFloor as sharedProbeFloor } from "../../core/utils.js";

export function broadcastDhud(text, color, y = 0.24, holdTime = 3.0) {
  sharedBroadcastDhud(text, color, y, holdTime, (p) => hud.isHudEnabled(p.id), 0.1, 0.4);
}

export function probeFloor(pos) {
  return sharedProbeFloor(pos, 0, 48, 512, 36);
}

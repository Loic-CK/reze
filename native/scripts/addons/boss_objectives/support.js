import * as hud from "../../modules/hud.js";
import { probeFloor as sharedProbeFloor } from "../../core/utils.js";

export function broadcastDhud(text, color, holdTime = 3.0, priority = hud.BannerPriority.OBJECTIVE) {
  hud.showBanner(0, text, {
    priority,
    r: color?.r ?? 255,
    g: color?.g ?? 255,
    b: color?.b ?? 255,
    holdTime,
    fadeIn: 0.1,
    fadeOut: 0.4,
  });
}

export function probeFloor(pos) {
  return sharedProbeFloor(pos, 0, 48, 512, 36);
}

import {
  centroidOf,
  clamp,
  numOrUndef,
  outPrint as sharedOutPrint,
  stripQuotes,
  toVec3,
  tokenizeArgs,
} from "../../core/utils.js";

export { centroidOf, clamp, numOrUndef, stripQuotes, toVec3, tokenizeArgs };

export const SPR_LASERBEAM = "sprites/laserbeam.spr";
export const SPR_PLASMA_HALO = "sprites/zbeam4.spr";
export const SPR_LIGHTNING = "sprites/lgtning.spr";
export const SPR_ENDCAP_GLOW = "sprites/glow01.spr";
export const SPR_SHOCKWAVE = "sprites/shockwave.spr";
export const SND_TELEGRAPH = "weapons/c4_beep1.wav";
export const SND_ALERT = "buttons/blip1.wav";
export const SND_SPARK = "weapons/spark1.wav";

export const BEAM_DEFS = {
  LOW: { color: { r: 0, g: 235, b: 255 }, prompt: "LASER: JUMP!" },
  HIGH: { color: { r: 255, g: 75, b: 25 }, prompt: "LASER: CROUCH!" },
  DIAGONAL: { color: { r: 195, g: 55, b: 255 }, prompt: "LASER: WEAVE!" },
  DOUBLE_STAGGER: { color: { r: 255, g: 40, b: 220 }, prompt: "LASER: JUMP -> CROUCH!" },
};

export const CATACLYSM_CYCLE = ["LOW", "HIGH", "DIAGONAL", "DOUBLE_STAGGER"];

export const MIN_HALF_WIDTH = 140;
export const MAX_HALF_WIDTH = 480;
export const PROBE_DISTANCE = 480;

export const TRIGGER_MODES = ["final_hold", "bsp_trigger", "proximity_box", "manual"];
export const ZONE_MIN_HALF_WIDTH = 80;
export const ZONE_MAX_HALF_WIDTH = 640;
export const ZONE_MIN_SWEEP = 160;
export const ZONE_MAX_SWEEP = 1200;
export const ZONE_MIN_DURATION = 3;
export const ZONE_MAX_DURATION = 35;
export const ZONE_MAX_TRIGGER_DELAY = 30;

export function toForwardVec(v) {
  let x;
  let y;
  if (!v) return null;
  if (Array.isArray(v)) {
    if (v.length < 2) return null;
    x = Number(v[0]);
    y = Number(v[1]);
  } else if (typeof v === "object") {
    x = Number(v.x);
    y = Number(v.y);
  } else {
    return null;
  }
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  const len = Math.hypot(x, y);
  if (len < 1e-6) return null;
  return { x: x / len, y: y / len, z: 0 };
}

export function hasLasersApi(reze) {
  return Boolean(reze.lasers && typeof reze.lasers.spawn === "function");
}

export function isTriggerStateAllowed(core, player = null) {
  const st = core.getState();
  if (st === core.State.ACTIVE) return true;
  if (st === core.State.WAITING && player && !player.bot && !player.hltv) return true;
  return false;
}

export function outPrint(_reze, actorId, line) {
  sharedOutPrint(actorId, line);
}

export function probeCorridorHalfWidth(reze, origin, right, minHw, maxHw, probeDist = PROBE_DISTANCE) {
  const trLeft = reze.entities.traceLine(
    origin,
    { x: origin.x - right.x * probeDist, y: origin.y - right.y * probeDist, z: origin.z },
    0,
    true
  );
  const trRight = reze.entities.traceLine(
    origin,
    { x: origin.x + right.x * probeDist, y: origin.y + right.y * probeDist, z: origin.z },
    0,
    true
  );
  const leftDist =
    trLeft && !trLeft.allSolid && trLeft.fraction < 1.0 ? trLeft.fraction * probeDist : probeDist;
  const rightDist =
    trRight && !trRight.allSolid && trRight.fraction < 1.0 ? trRight.fraction * probeDist : probeDist;
  return clamp(Math.min(leftDist, rightDist) - 16, minHw, maxHw);
}

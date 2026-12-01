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

export function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

export function numOrUndef(...vals) {
  for (const v of vals) {
    if (typeof v === "number" && Number.isFinite(v)) return v;
    if (typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v))) return Number(v);
  }
  return undefined;
}

export function toVec3(v) {
  if (!v) return null;
  if (Array.isArray(v)) {
    if (v.length >= 3 && v.slice(0, 3).every((n) => typeof n === "number" && Number.isFinite(n))) {
      return { x: v[0], y: v[1], z: v[2] };
    }
    return null;
  }
  if (
    typeof v === "object" &&
    typeof v.x === "number" &&
    Number.isFinite(v.x) &&
    typeof v.y === "number" &&
    Number.isFinite(v.y) &&
    typeof v.z === "number" &&
    Number.isFinite(v.z)
  ) {
    return { x: v.x, y: v.y, z: v.z };
  }
  return null;
}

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

export function centroidOf(points) {
  if (!points || points.length === 0) return null;
  let x = 0;
  let y = 0;
  let z = 0;
  for (const p of points) {
    x += p.x;
    y += p.y;
    z += p.z;
  }
  return { x: x / points.length, y: y / points.length, z: z / points.length };
}

export function stripQuotes(s) {
  const t = String(s || "").trim();
  if (t.length >= 2 && t.startsWith('"') && t.endsWith('"')) {
    return t.slice(1, -1).trim();
  }
  return t;
}

export function tokenizeArgs(raw) {
  const tokens = [];
  const s = String(raw || "");
  let i = 0;
  while (i < s.length) {
    while (i < s.length && /\s/.test(s[i])) i++;
    if (i >= s.length) break;
    if (s[i] === '"') {
      i++;
      const start = i;
      while (i < s.length && s[i] !== '"') i++;
      tokens.push(s.slice(start, i));
      if (i < s.length) i++;
    } else {
      const start = i;
      while (i < s.length && !/\s/.test(s[i])) i++;
      tokens.push(s.slice(start, i));
    }
  }
  return tokens;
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

export function outPrint(reze, actorId, line) {
  if (actorId === 0) {
    reze.server.print(`${line}\n`);
  } else {
    const p = reze.players.byId(actorId);
    if (p && p.connected) {
      p.consolePrint(`${line}\n`);
    }
  }
}

import {
  MAX_HALF_WIDTH,
  MIN_HALF_WIDTH,
  PROBE_DISTANCE,
  TRIGGER_MODES,
  ZONE_MAX_DURATION,
  ZONE_MAX_HALF_WIDTH,
  ZONE_MAX_SWEEP,
  ZONE_MAX_TRIGGER_DELAY,
  ZONE_MIN_DURATION,
  ZONE_MIN_HALF_WIDTH,
  ZONE_MIN_SWEEP,
  clamp,
  centroidOf,
  numOrUndef,
  toForwardVec,
  toVec3,
} from "./common.js";

function anchorFromProfile(prof) {
  if (!prof) return null;
  const stages = Array.isArray(prof.stages) ? prof.stages : [];
  if (stages.length > 0) {
    const sorted = stages.slice().sort((a, b) => (Number(a.order) || 0) - (Number(b.order) || 0));
    const escapes = sorted.filter((s) => s && s.isEscape);
    const pick = escapes.length > 0 ? escapes[escapes.length - 1] : sorted[sorted.length - 1];
    const p = pick ? toVec3(pick.position) : null;
    if (p) return p;
  }
  const zones = Array.isArray(prof.escapeZones) ? prof.escapeZones : [];
  if (zones.length > 0) {
    const z = zones[zones.length - 1];
    const mins = z ? toVec3(z.mins) : null;
    const maxs = z ? toVec3(z.maxs) : null;
    if (mins && maxs) {
      return { x: (mins.x + maxs.x) / 2, y: (mins.y + maxs.y) / 2, z: (mins.z + maxs.z) / 2 };
    }
  }
  return null;
}

export function createConfigurationModule(ctx) {
  function calibrateArena(hintOrigin = null, overrides = null) {
    const arenaCfg =
      ctx.cfg.get("lasers.arena", null) && typeof ctx.cfg.get("lasers.arena", null) === "object"
        ? ctx.cfg.get("lasers.arena", {})
        : {};
    const ov = overrides && typeof overrides === "object" ? overrides : {};

    const aliveHumans = ctx.reze.players.alive().filter((p) => ctx.core.isHuman(p.id));
    const humanCentroid = centroidOf(aliveHumans.map((p) => p.origin));
    const prof = ctx.mapprofile.ensureProfile();

    let anchor =
      toVec3(ov.origin) ||
      toVec3(arenaCfg.origin) ||
      toVec3(hintOrigin) ||
      anchorFromProfile(prof) ||
      humanCentroid;
    if (!anchor) {
      const spawns = prof && prof.spawns && Array.isArray(prof.spawns.human) ? prof.spawns.human : [];
      anchor = toVec3(spawns[0]) || { x: 0, y: 0, z: 0 };
    }
    const ax = anchor.x;
    const ay = anchor.y;
    const az = anchor.z;

    const floorOverride = numOrUndef(ov.floorZ, ov.floor_z, arenaCfg.floorZ, arenaCfg.floor_z);
    let floorZ;
    if (floorOverride !== undefined) {
      floorZ = floorOverride;
    } else {
      const tr = ctx.reze.entities.traceLine(
        { x: ax, y: ay, z: az + 48 },
        { x: ax, y: ay, z: az - 512 },
        0,
        true
      );
      if (tr && !tr.allSolid && tr.fraction < 1.0) {
        floorZ = tr.endPos.z;
      } else {
        floorZ = az - 36;
      }
    }

    let forward = toForwardVec(ov.forward) || toForwardVec(arenaCfg.forward);
    if (!forward && humanCentroid) {
      const dx = humanCentroid.x - ax;
      const dy = humanCentroid.y - ay;
      if (Math.hypot(dx, dy) > 48) {
        forward = toForwardVec({ x: dx, y: dy });
      }
    }
    if (!forward) forward = { x: 1, y: 0, z: 0 };
    const right = { x: -forward.y, y: forward.x, z: 0 };

    const ovHasHalfWidth = ov.halfWidth !== undefined || ov.half_width !== undefined;
    const hwOverride = numOrUndef(ov.halfWidth, ov.half_width, arenaCfg.halfWidth, arenaCfg.half_width);
    let halfWidth;
    if (hwOverride !== undefined) {
      halfWidth = clamp(
        hwOverride,
        ovHasHalfWidth ? ZONE_MIN_HALF_WIDTH : MIN_HALF_WIDTH,
        ovHasHalfWidth ? ZONE_MAX_HALF_WIDTH : MAX_HALF_WIDTH
      );
    } else {
      const probeFrom = { x: ax, y: ay, z: floorZ + 40 };
      const trLeft = ctx.reze.entities.traceLine(
        probeFrom,
        { x: ax - right.x * PROBE_DISTANCE, y: ay - right.y * PROBE_DISTANCE, z: floorZ + 40 },
        0,
        true
      );
      const trRight = ctx.reze.entities.traceLine(
        probeFrom,
        { x: ax + right.x * PROBE_DISTANCE, y: ay + right.y * PROBE_DISTANCE, z: floorZ + 40 },
        0,
        true
      );
      const leftDist =
        trLeft && !trLeft.allSolid && trLeft.fraction < 1.0 ? trLeft.fraction * PROBE_DISTANCE : PROBE_DISTANCE;
      const rightDist =
        trRight && !trRight.allSolid && trRight.fraction < 1.0 ? trRight.fraction * PROBE_DISTANCE : PROBE_DISTANCE;
      halfWidth = Math.max(MIN_HALF_WIDTH, Math.min(MAX_HALF_WIDTH, Math.min(leftDist, rightDist) - 16));
    }

    const ovHasSweep = ov.sweepDistance !== undefined || ov.sweep_distance !== undefined;
    const sdRaw = numOrUndef(
      ov.sweepDistance,
      ov.sweep_distance,
      arenaCfg.sweepDistance,
      arenaCfg.sweep_distance,
      560
    );
    const sweepDistance = clamp(
      sdRaw === undefined ? 560 : sdRaw,
      ovHasSweep ? ZONE_MIN_SWEEP : 320,
      ovHasSweep ? ZONE_MAX_SWEEP : 960
    );

    const emitterOverride = toVec3(ov.emitterOrigin) || toVec3(ov.emitter_origin);
    const emitterOrigin = emitterOverride
      ? { x: emitterOverride.x, y: emitterOverride.y, z: emitterOverride.z }
      : {
          x: ax - forward.x * (sweepDistance * 0.45),
          y: ay - forward.y * (sweepDistance * 0.45),
          z: floorZ + 40,
        };

    return {
      origin: { x: ax, y: ay, z: az },
      floorZ,
      forward,
      right,
      halfWidth,
      sweepDistance,
      emitterOrigin,
    };
  }

  function normalizeLaserZone(raw, idx = 0) {
    const r = raw && typeof raw === "object" ? raw : {};
    const i = Number.isFinite(Number(idx)) ? Math.max(0, Math.floor(Number(idx))) : 0;

    const forward = toForwardVec(r.forward) || { x: 1, y: 0, z: 0 };
    const right = { x: -forward.y, y: forward.x, z: 0 };
    const halfWidth = clamp(
      numOrUndef(r.halfWidth, r.half_width, 240) ?? 240,
      ZONE_MIN_HALF_WIDTH,
      ZONE_MAX_HALF_WIDTH
    );
    const sweepDistance = clamp(
      numOrUndef(r.sweepDistance, r.sweep_distance, 420) ?? 420,
      ZONE_MIN_SWEEP,
      ZONE_MAX_SWEEP
    );

    const emitterRaw = toVec3(r.emitterOrigin) || toVec3(r.emitter_origin);
    let floorZ = numOrUndef(r.floorZ, r.floor_z);
    if (floorZ === undefined) {
      floorZ = emitterRaw ? emitterRaw.z - 40 : 0;
    }
    const emitterOrigin = {
      x: emitterRaw ? emitterRaw.x : 0,
      y: emitterRaw ? emitterRaw.y : 0,
      z: floorZ + 40,
    };

    let origin = toVec3(r.origin);
    if (!origin) {
      origin = {
        x: emitterOrigin.x + forward.x * (sweepDistance * 0.5),
        y: emitterOrigin.y + forward.y * (sweepDistance * 0.5),
        z: floorZ + 36,
      };
    }

    const trigger = TRIGGER_MODES.includes(r.trigger) ? r.trigger : i === 0 ? "final_hold" : "bsp_trigger";

    return {
      id: typeof r.id === "string" && r.id ? r.id : "zone_" + (i + 1),
      label: typeof r.label === "string" && r.label ? r.label : i === 0 ? "Final Hold" : "Zone " + (i + 1),
      origin,
      floorZ,
      forward,
      right,
      halfWidth,
      sweepDistance,
      emitterOrigin,
      trigger,
      bspTargetname: String(r.bspTargetname ?? r.bsp_targetname ?? ""),
      triggerDelaySec: clamp(numOrUndef(r.triggerDelaySec, r.trigger_delay_sec, 0) ?? 0, 0, ZONE_MAX_TRIGGER_DELAY),
      intensity: r.intensity === "cataclysm" ? "cataclysm" : "normal",
      durationSec: clamp(numOrUndef(r.durationSec, r.duration, 18) ?? 18, ZONE_MIN_DURATION, ZONE_MAX_DURATION),
    };
  }

  function createLaserZoneFromTwoPoints(emitterPos, endPos, opts = {}) {
    const ep = toVec3(emitterPos) || { x: 0, y: 0, z: 0 };
    const en = toVec3(endPos) || ep;
    const o = opts && typeof opts === "object" ? opts : {};
    const existingCount = Number.isFinite(Number(o.existingCount))
      ? Math.max(0, Math.floor(Number(o.existingCount)))
      : ctx.state.mapZones.length;

    const dx = en.x - ep.x;
    const dy = en.y - ep.y;
    const dist = Math.hypot(dx, dy);
    let forward;
    let sweepDistance;
    if (dist < 32) {
      forward = { x: 1, y: 0, z: 0 };
      sweepDistance = 420;
    } else {
      forward = { x: dx / dist, y: dy / dist, z: 0 };
      sweepDistance = clamp(dist, ZONE_MIN_SWEEP, ZONE_MAX_SWEEP);
    }
    if (o.snapYawDeg === 45 || o.snapYawDeg === 90) {
      const step = (o.snapYawDeg * Math.PI) / 180;
      const snapped = Math.round(Math.atan2(dy, dx) / step) * step;
      forward = { x: Math.cos(snapped), y: Math.sin(snapped), z: 0 };
    }
    const right = { x: -forward.y, y: forward.x, z: 0 };

    const trFloor = ctx.reze.entities.traceLine(
      { x: en.x, y: en.y, z: en.z + 48 },
      { x: en.x, y: en.y, z: en.z - 512 },
      0,
      true
    );
    const floorZ =
      trFloor && !trFloor.allSolid && trFloor.fraction < 1.0 ? trFloor.endPos.z : Math.min(ep.z, en.z) - 36;

    const mid = {
      x: ep.x + forward.x * (sweepDistance * 0.5),
      y: ep.y + forward.y * (sweepDistance * 0.5),
      z: floorZ + 40,
    };
    const trLeft = ctx.reze.entities.traceLine(
      mid,
      { x: mid.x - right.x * 480, y: mid.y - right.y * 480, z: floorZ + 40 },
      0,
      true
    );
    const trRight = ctx.reze.entities.traceLine(
      mid,
      { x: mid.x + right.x * 480, y: mid.y + right.y * 480, z: floorZ + 40 },
      0,
      true
    );
    const leftDist = trLeft && !trLeft.allSolid && trLeft.fraction < 1.0 ? trLeft.fraction * 480 : 480;
    const rightDist = trRight && !trRight.allSolid && trRight.fraction < 1.0 ? trRight.fraction * 480 : 480;
    const halfWidth = clamp(Math.min(leftDist, rightDist) - 16, 120, 480);

    return {
      id: "zone_" + (existingCount + 1),
      label: existingCount === 0 ? "Final Hold" : "Zone " + (existingCount + 1),
      origin: { x: mid.x, y: mid.y, z: floorZ + 36 },
      floorZ,
      forward,
      right,
      halfWidth,
      sweepDistance,
      emitterOrigin: { x: ep.x, y: ep.y, z: floorZ + 40 },
      trigger: existingCount === 0 ? "final_hold" : "bsp_trigger",
      bspTargetname: "",
      triggerDelaySec: 0,
      intensity: "normal",
      durationSec: 18,
    };
  }

  return {
    calibrateArena,
    normalizeLaserZone,
    createLaserZoneFromTwoPoints,
  };
}

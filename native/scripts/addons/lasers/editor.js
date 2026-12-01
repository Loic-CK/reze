import * as common from "./common.js";

export function createEditorModule(ctx) {
  const { reze, zoneEditor, state } = ctx;

  /**
   * Private per-player 3D wireframe of a laser corridor. Every beam goes
   * through `beam`, which uses the optional `drawLine(a, b, color, width,
   * brightness)` callback when provided and otherwise falls back to
   * `reze.fx.beamPointsTo(playerId, ...)` (TE_BEAM sent only to `playerId`).
   *
   * Unselected zones get a compact 6-beam view: green floor rectangle (4) +
   * bright yellow emitter bar (1) + white forward center line (1). The
   * selected zone additionally draws the arrow wings (2), the cyan LOW ghost
   * rail (4) and a single orange-red HIGH ghost rail at floorZ + 58 (4) —
   * 16 beams total, keeping GoldSrc's 128-beam budget intact.
   */
  function renderLaserZoneWireframe(playerId, zone, sprBeam, selected, drawLine) {
    if (!zone || !reze.fx) return;
    const spr = sprBeam || state.sprLaser;
    if (typeof drawLine !== "function" && (!(spr > 0) || typeof reze.fx.beamPointsTo !== "function")) return;

    const e = zone.emitterOrigin;
    const f = zone.forward;
    const r = zone.right;
    const hw = zone.halfWidth;
    const sd = zone.sweepDistance;
    const fz = zone.floorZ;
    const bright = selected ? 235 : 130;

    const beam = (a, b, color, width) => {
      if (typeof drawLine === "function") drawLine(a, b, color, width, bright);
      else reze.fx.beamPointsTo?.(playerId, a, b, spr, 3, width, color, bright, 0, 0);
    };

    // Floor corners at floorZ + 4
    const eL = { x: e.x - r.x * hw, y: e.y - r.y * hw, z: fz + 4 };
    const eR = { x: e.x + r.x * hw, y: e.y + r.y * hw, z: fz + 4 };
    const dL = { x: e.x + f.x * sd - r.x * hw, y: e.y + f.y * sd - r.y * hw, z: fz + 4 };
    const dR = { x: e.x + f.x * sd + r.x * hw, y: e.y + f.y * sd + r.y * hw, z: fz + 4 };
    const floorColor = selected ? { r: 40, g: 255, b: 90 } : { r: 40, g: 140, b: 70 };
    beam(eL, eR, floorColor, 3);
    beam(eR, dR, floorColor, 3);
    beam(dR, dL, floorColor, 3);
    beam(dL, eL, floorColor, 3);

    // Bright emitter bar at floorZ + 40
    const eBL = { x: eL.x, y: eL.y, z: fz + 40 };
    const eBR = { x: eR.x, y: eR.y, z: fz + 40 };
    beam(eBL, eBR, { r: 255, g: 220, b: 40 }, 6);

    // White forward center line from the emitter to the corridor end
    const midE = { x: (eBL.x + eBR.x) / 2, y: (eBL.y + eBR.y) / 2, z: fz + 40 };
    const midD = { x: e.x + f.x * sd, y: e.y + f.y * sd, z: fz + 40 };
    const white = { r: 255, g: 255, b: 255 };
    beam(midE, midD, white, 3);

    if (!selected) return; // 6 beams total for unselected zones — skip wings & ghost rails

    // White arrow wings at the corridor end
    const wingLen = Math.min(48, sd * 0.2);
    const wingL = {
      x: midD.x - f.x * wingLen - r.x * wingLen * 0.7,
      y: midD.y - f.y * wingLen - r.y * wingLen * 0.7,
      z: fz + 40,
    };
    const wingR = {
      x: midD.x - f.x * wingLen + r.x * wingLen * 0.7,
      y: midD.y - f.y * wingLen + r.y * wingLen * 0.7,
      z: fz + 40,
    };
    beam(midD, wingL, white, 3);
    beam(midD, wingR, white, 3);

    // Cyan LOW ghost rail at floorZ + 20
    const cyan = { r: 0, g: 235, b: 255 };
    const low = [eL, eR, dR, dL].map((c) => ({ x: c.x, y: c.y, z: fz + 20 }));
    for (let i = 0; i < 4; i++) beam(low[i], low[(i + 1) % 4], cyan, 2);

    // Single orange-red HIGH ghost rail at floorZ + 58 (was a double rail)
    const highColor = { r: 255, g: 75, b: 25 };
    const hi = [eL, eR, dR, dL].map((c) => ({ x: c.x, y: c.y, z: fz + 58 }));
    for (let i = 0; i < 4; i++) beam(hi[i], hi[(i + 1) % 4], highColor, 2);
  }

  function getZoneSummaryLines(z) {
    if (!z) return [];
    const lines = [
      `${z.label} [${z.id}] trigger=${z.trigger}` +
        (z.trigger === "bsp_trigger"
          ? ` target='${zoneEditor.formatBspSource ? zoneEditor.formatBspSource(z.bspTargetname) : z.bspTargetname}'`
          : "") +
        ` delay=${z.triggerDelaySec}s`,
      `corridor: halfWidth=${Math.round(z.halfWidth)} sweep=${Math.round(z.sweepDistance)} floorZ=${Math.round(z.floorZ)}`,
      `gauntlet: intensity=${z.intensity} duration=${z.durationSec}s`,
    ];
    return lines;
  }

  /**
   * Nudges one zone field; returns the updated zone (or null for unknown
   * fields). Supported: halfWidth, sweepDistance, floorZ, flip, snapYaw,
   * reprobe, durationSec, triggerDelaySec, intensity, trigger, bspTargetname.
   */
  function nudgeLaserZone(zone, field, delta) {
    if (!zone) return null;
    const z = zone;
    const d = Number(delta);
    let recomputeOrigin = false;
    switch (String(field)) {
      case "halfWidth":
        z.halfWidth = common.clamp(
          (z.halfWidth || 240) + (Number.isFinite(d) ? d : 0),
          common.ZONE_MIN_HALF_WIDTH,
          common.ZONE_MAX_HALF_WIDTH
        );
        break;
      case "sweepDistance":
        z.sweepDistance = common.clamp(
          (z.sweepDistance || 420) + (Number.isFinite(d) ? d : 0),
          common.ZONE_MIN_SWEEP,
          common.ZONE_MAX_SWEEP
        );
        recomputeOrigin = true;
        break;
      case "floorZ": {
        const dz = Number.isFinite(d) ? d : 0;
        z.floorZ = (z.floorZ || 0) + dz;
        if (z.origin) z.origin = { ...z.origin, z: z.floorZ + 36 };
        if (z.emitterOrigin) z.emitterOrigin = { ...z.emitterOrigin, z: z.floorZ + 40 };
        break;
      }
      case "flip": {
        // Reverse the sweep direction but keep the exact same corridor box:
        // move the emitter to the opposite end of the corridor.
        const oldFwd = z.forward || { x: 1, y: 0, z: 0 };
        z.forward = { x: -oldFwd.x, y: -oldFwd.y, z: 0 };
        if (z.emitterOrigin) {
          z.emitterOrigin = {
            x: z.emitterOrigin.x + oldFwd.x * (z.sweepDistance || 0),
            y: z.emitterOrigin.y + oldFwd.y * (z.sweepDistance || 0),
            z: z.emitterOrigin.z,
          };
        }
        recomputeOrigin = true;
        break;
      }
      case "snapYaw": {
        const deg = Number.isFinite(d) && d > 0 ? d : 45;
        const step = (deg * Math.PI) / 180;
        const snapped = Math.round(Math.atan2(z.forward.y, z.forward.x) / step) * step;
        z.forward = { x: Math.cos(snapped), y: Math.sin(snapped), z: 0 };
        recomputeOrigin = true;
        break;
      }
      case "reprobe": {
        const e = z.emitterOrigin || { x: z.origin.x, y: z.origin.y, z: (z.floorZ || 0) + 40 };
        const trFloor = reze.entities.traceLine(
          { x: e.x, y: e.y, z: e.z + 48 },
          { x: e.x, y: e.y, z: e.z - 512 },
          0,
          true
        );
        if (trFloor && !trFloor.allSolid && trFloor.fraction < 1.0) {
          z.floorZ = trFloor.endPos.z;
          if (z.origin) z.origin = { ...z.origin, z: z.floorZ + 36 };
          z.emitterOrigin = { x: e.x, y: e.y, z: z.floorZ + 40 };
          const mid = {
            x: e.x + z.forward.x * (z.sweepDistance * 0.5),
            y: e.y + z.forward.y * (z.sweepDistance * 0.5),
            z: z.floorZ + 40,
          };
          const r = { x: -z.forward.y, y: z.forward.x, z: 0 };
          const trL = reze.entities.traceLine(
            mid,
            { x: mid.x - r.x * 480, y: mid.y - r.y * 480, z: z.floorZ + 40 },
            0,
            true
          );
          const trR = reze.entities.traceLine(
            mid,
            { x: mid.x + r.x * 480, y: mid.y + r.y * 480, z: z.floorZ + 40 },
            0,
            true
          );
          const lDist = trL && !trL.allSolid && trL.fraction < 1.0 ? trL.fraction * 480 : 480;
          const rDist = trR && !trR.allSolid && trR.fraction < 1.0 ? trR.fraction * 480 : 480;
          z.halfWidth = common.clamp(
            Math.min(lDist, rDist) - 16,
            common.ZONE_MIN_HALF_WIDTH,
            common.ZONE_MAX_HALF_WIDTH
          );
        }
        break;
      }
      case "durationSec":
        z.durationSec = common.clamp(
          (z.durationSec || 18) + (Number.isFinite(d) ? d : 0),
          common.ZONE_MIN_DURATION,
          common.ZONE_MAX_DURATION
        );
        break;
      case "triggerDelaySec":
        z.triggerDelaySec = common.clamp(
          (z.triggerDelaySec || 0) + (Number.isFinite(d) ? d : 0),
          0,
          common.ZONE_MAX_TRIGGER_DELAY
        );
        break;
      case "intensity":
        z.intensity = z.intensity === "cataclysm" ? "normal" : "cataclysm";
        break;
      case "trigger": {
        if (typeof delta === "string" && common.TRIGGER_MODES.includes(delta)) {
          z.trigger = delta;
        } else {
          const cur = common.TRIGGER_MODES.indexOf(z.trigger);
          const step = Number.isFinite(d) ? Math.round(d) : 1;
          const ni =
            (((cur < 0 ? 0 : cur) + step) % common.TRIGGER_MODES.length +
              common.TRIGGER_MODES.length) %
            common.TRIGGER_MODES.length;
          z.trigger = common.TRIGGER_MODES[ni];
        }
        break;
      }
      case "bspTargetname":
        z.bspTargetname = String(delta ?? z.bspTargetname ?? "");
        break;
      default:
        return null;
    }
    // Keep the derived right vector consistent with forward
    if (z.forward) z.right = { x: -z.forward.y, y: z.forward.x, z: 0 };
    // Re-anchor the corridor mid-point when the sweep geometry changed
    if (recomputeOrigin && z.emitterOrigin && z.forward) {
      z.origin = {
        x: z.emitterOrigin.x + z.forward.x * (z.sweepDistance * 0.5),
        y: z.emitterOrigin.y + z.forward.y * (z.sweepDistance * 0.5),
        z: (z.floorZ || 0) + 36,
      };
    }
    return z;
  }

  /**
   * Non-lethal live test preview: fires one LOW beam immediately and one HIGH
   * double-rail beam 1.1s later across the zone, both tagged "editor_preview"
   * (handled without damage in onLaserHit). Calls onDone after ~2.4s.
   */
  function testLaserZone(playerId, zone, onDone) {
    if (!zone || !common.hasLasersApi(reze)) {
      if (typeof onDone === "function") onDone();
      return;
    }
    const z = zone;
    const e = z.emitterOrigin;
    const f = z.forward;
    const r = z.right;
    const hw = z.halfWidth;
    const sd = z.sweepDistance;
    const fz = z.floorZ;
    const timers = new Set();

    const spawnPreviewBeam = (height, color, width, coreW, doubleRail) => {
      const speed = 340;
      return reze.lasers.spawn({
        startA: { x: e.x - r.x * hw, y: e.y - r.y * hw, z: height },
        startB: { x: e.x + r.x * hw, y: e.y + r.y * hw, z: height },
        velocity: { x: f.x * speed, y: f.y * speed, z: 0 },
        durationSec: sd / speed + 0.15,
        telegraphSec: 0.1,
        radius: 6,
        spriteIndex: state.sprPlasmaHalo || state.sprLaser,
        width,
        noise: 0,
        color,
        brightness: 245,
        endcapModel: common.SPR_ENDCAP_GLOW,
        endcapScale: 0.45,
        coreSpriteIndex: state.sprLaser,
        coreWidth: coreW,
        crackleSpriteIndex: state.sprLightning,
        crackleWidth: 9,
        crackleNoise: 10,
        shockwaveSpriteIndex: state.sprShockwave,
        enableDlight: true,
        dlightRadius: 20,
        enableSparks: true,
        doubleRailOffsetZ: doubleRail ? 14 : 0,
        teamMask: 1,
        hitCooldownSec: 0,
        tag: "editor_preview",
      });
    };

    if (playerId > 0) {
      common.outPrint(
        reze,
        playerId,
        `[ReZE Lasers] Test preview of zone '${z.label}' [${z.id}] — non-lethal!`
      );
    }

    spawnPreviewBeam(fz + 20, common.BEAM_DEFS.LOW.color, 30, 7, false);
    const highId = reze.setTimeout(() => {
      timers.delete(highId);
      spawnPreviewBeam(fz + 52, common.BEAM_DEFS.HIGH.color, 28, 6, true);
    }, 1100);
    timers.add(highId);

    const doneId = reze.setTimeout(() => {
      timers.delete(doneId);
      for (const tid of timers) reze.clearTimer(tid);
      timers.clear();
      if (typeof onDone === "function") onDone();
    }, 2400);
    timers.add(doneId);
  }

  function createZoneAdapter() {
    return {
      label: "Laser Gauntlet",
      storageNamespace: "laser_zones",
      createFromTwoPoints: (...args) =>
        ctx.modules.configuration.createLaserZoneFromTwoPoints(...args),
      normalize: (...args) => ctx.modules.configuration.normalizeLaserZone(...args),
      renderWireframe: renderLaserZoneWireframe,
      getSummaryLines: getZoneSummaryLines,
      nudgeZone: nudgeLaserZone,
      getTriggerModes: () => [...common.TRIGGER_MODES],
      onTestZone: testLaserZone,
      onZonesChanged: () => ctx.modules.storage.reloadMapZones(),
      exportConfigObject: (zones) => ({ lasers: { zones } }),
    };
  }

  return {
    renderLaserZoneWireframe,
    nudgeLaserZone,
    testLaserZone,
    getZoneSummaryLines,
    createZoneAdapter,
  };
}

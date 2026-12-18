import { FL_DUCKING, FL_INWATER, FL_ONGROUND } from "../../core/constants.js";
import { clamp } from "../../core/utils.js";

const WALKABLE_NORMAL_Z = 0.72;
const DROP_HAZARD_Z = 48;
const STRIP_MIN_WIDTH = 16;
const STRIP_MAX_WIDTH = 80;
const SCAN_HALF_WIDTH = 104;
const SCAN_STEP = 8;
const ALIGN_LATERAL_TOL = 12;
const LEAD_DIST = 56;
const BEAM_LOOKAHEAD = 44;
const BEAM_FAR_CHECK = 48;
const PROBE_INTERVAL_SEC = 0.1;
const MAX_BEAM_SESSION_SEC = 18;
const LEDGE_BRAKE_SPEED = 150;
const LEDGE_DROP_Z = 112;

function distXY(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function unitVecXY(from, to) {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const len = Math.hypot(dx, dy);
  if (len <= 1e-3) return null;
  return { fx: dx / len, fy: dy / len, dist: len };
}

export function createNarrowBeam({
  reze,
  core,
  progression,
  tactics,
  applySteeringOverride,
}) {
  const beamSessions = new Map();
  const lastProbeAt = new Map();

  function clearBotBeam(id, releaseOverride = true) {
    if (!beamSessions.delete(id)) return;
    if (releaseOverride) applySteeringOverride(id, null);
    if (tactics.getBotDiagnostic?.(id)?.mode === "BEAM") {
      tactics.clearBotOverrideMode?.(id);
    }
  }

  function onRoundStartPre() {
    for (const id of [...beamSessions.keys()]) clearBotBeam(id);
    lastProbeAt.clear();
  }

  function onBotCleared(id) {
    clearBotBeam(id);
    lastProbeAt.delete(id);
  }

  function getFeetZ(player, origin) {
    const ducking = (Number(player?.flags || 0) & FL_DUCKING) !== 0;
    return origin.z - (ducking ? 18 : 36);
  }

  function probeSurface(originZ, feetZ, px, py, ignoreEnt) {
    if (typeof reze.entities?.traceLine !== "function") return { safe: true, hazard: false, z: feetZ };
    const start = { x: px, y: py, z: originZ + 16 };
    const end = { x: px, y: py, z: originZ - 112 };
    const tr = reze.entities.traceLine(start, end, ignoreEnt, true);
    if (!tr || tr.startSolid || tr.allSolid) {
      return { safe: false, hazard: false, z: feetZ };
    }
    const z = tr.endPos ? Number(tr.endPos.z) : feetZ;
    const isDrop = Number(tr.fraction) >= 0.98 || z < feetZ - DROP_HAZARD_Z;
    const isSurf = Number(tr.planeNormal?.z ?? 1) < WALKABLE_NORMAL_Z;
    const tooHigh = z > feetZ + 28;
    if (isDrop || isSurf) return { safe: false, hazard: true, z };
    if (tooHigh) return { safe: false, hazard: false, z };
    return { safe: true, hazard: false, z };
  }

  function findNarrowStrips(originZ, feetZ, probePos, rightVec, ignoreEnt, halfWidth = SCAN_HALF_WIDTH) {
    const samples = [];
    for (let d = -halfWidth; d <= halfWidth; d += SCAN_STEP) {
      const px = probePos.x + rightVec.x * d;
      const py = probePos.y + rightVec.y * d;
      samples.push({ d, ...probeSurface(originZ, feetZ, px, py, ignoreEnt) });
    }
    const strips = [];
    let i = 0;
    while (i < samples.length) {
      if (!samples[i].safe) {
        i += 1;
        continue;
      }
      const start = i;
      let sumZ = 0;
      while (i < samples.length && samples[i].safe) {
        sumZ += samples[i].z;
        i += 1;
      }
      const end = i - 1;
      const dStart = samples[start].d;
      const dEnd = samples[end].d;
      const width = dEnd - dStart;
      const leftHaz = start > 0 && samples[start - 1].hazard;
      const rightHaz = end + 1 < samples.length && samples[end + 1].hazard;
      if (leftHaz && rightHaz && width >= STRIP_MIN_WIDTH && width <= STRIP_MAX_WIDTH) {
        const centerD = (dStart + dEnd) * 0.5;
        const avgZ = sumZ / (end - start + 1);
        strips.push({
          dStart,
          dEnd,
          width,
          centerD,
          floorZ: avgZ,
          centerPt: {
            x: probePos.x + rightVec.x * centerD,
            y: probePos.y + rightVec.y * centerD,
            z: avgZ + 36,
          },
        });
      }
    }
    return strips;
  }

  function resolveHeading(id, origin, escapeOrigin) {
    const hasGraph = Boolean(
      reze.bots.hasGraph?.() &&
      typeof reze.bots.getPathNode === "function" &&
      typeof reze.bots.getNodeOrigin === "function"
    );
    let midPt = null;
    let farPt = null;
    if (hasGraph) {
      for (let off = 0; off < 4; off += 1) {
        const n = reze.bots.getPathNode(id, off);
        if (n < 0) break;
        const org = reze.bots.getNodeOrigin(n);
        if (!org) break;
        const d = distXY(origin, org);
        if (d >= 120) {
          const u = unitVecXY(origin, org);
          if (u) return { ...u, target: org };
        }
        if (d >= 48 && !midPt) midPt = org;
        if (d >= 12) farPt = org;
      }
    }
    const chosen = midPt || farPt || escapeOrigin || null;
    return chosen ? { ...(unitVecXY(origin, chosen) || { fx: 1, fy: 0 }), target: chosen } : null;
  }

  function isWideGround(originZ, feetZ, pt, rightVec, ignoreEnt) {
    const c = probeSurface(originZ, feetZ, pt.x, pt.y, ignoreEnt);
    const l = probeSurface(originZ, feetZ, pt.x - rightVec.x * 48, pt.y - rightVec.y * 48, ignoreEnt);
    const r = probeSurface(originZ, feetZ, pt.x + rightVec.x * 48, pt.y + rightVec.y * 48, ignoreEnt);
    return c.safe && l.safe && r.safe;
  }

  function isExposedTriplet(originZ, feetZ, pt, rightVec, ignoreEnt) {
    const c = probeSurface(originZ, feetZ, pt.x, pt.y, ignoreEnt);
    const l = probeSurface(originZ, feetZ, pt.x - rightVec.x * 32, pt.y - rightVec.y * 32, ignoreEnt);
    const r = probeSurface(originZ, feetZ, pt.x + rightVec.x * 32, pt.y + rightVec.y * 32, ignoreEnt);
    return c.hazard || l.hazard || r.hazard;
  }

  function stripContinuesForward(originZ, feetZ, strip, heading, ignoreEnt) {
    const farPt = {
      x: strip.centerPt.x + heading.fx * BEAM_FAR_CHECK,
      y: strip.centerPt.y + heading.fy * BEAM_FAR_CHECK,
    };
    const farRes = probeSurface(originZ, strip.floorZ, farPt.x, farPt.y, ignoreEnt);
    if (farRes.safe) return true;
    const rightVec = { x: heading.fy, y: -heading.fx };
    return isWideGround(originZ, strip.floorZ, farPt, rightVec, ignoreEnt);
  }

  function pickEntryStrip(id, originZ, feetZ, probePos, heading, ignoreEnt) {
    const rightVec = { x: heading.fy, y: -heading.fx };
    const candidates = findNarrowStrips(originZ, feetZ, probePos, rightVec, ignoreEnt)
      .filter((s) => stripContinuesForward(originZ, feetZ, s, heading, ignoreEnt));
    if (candidates.length === 0) return null;
    candidates.sort((a, b) => Math.abs(a.centerD) - Math.abs(b.centerD));
    if (candidates.length >= 2 && Math.abs(Math.abs(candidates[0].centerD) - Math.abs(candidates[1].centerD)) <= 20) {
      return candidates[id % 2];
    }
    return candidates[0];
  }

  function matchStripNear(originZ, feetZ, prevCenter, probePos, heading, ignoreEnt) {
    const rightVec = { x: heading.fy, y: -heading.fx };
    const baseD = (prevCenter.x - probePos.x) * rightVec.x + (prevCenter.y - probePos.y) * rightVec.y;
    const shiftedPos = {
      x: probePos.x + rightVec.x * baseD,
      y: probePos.y + rightVec.y * baseD,
    };
    const strips = findNarrowStrips(originZ, feetZ, shiftedPos, rightVec, ignoreEnt, 48);
    if (strips.length === 0) return null;
    strips.sort((a, b) => Math.abs(a.centerD) - Math.abs(b.centerD));
    return strips[0];
  }

  function driveSession(id, sess, player, origin, feetZ, rightVec, now) {
    const onBeamNow = matchStripNear(origin.z, feetZ, sess.trackPt, origin, sess.heading, id);
    const lookAnchor = onBeamNow ? onBeamNow.centerPt : sess.trackPt;
    const aheadOrigin = {
      x: lookAnchor.x + sess.heading.fx * LEAD_DIST,
      y: lookAnchor.y + sess.heading.fy * LEAD_DIST,
    };
    const aheadStrip = matchStripNear(
      origin.z,
      onBeamNow ? onBeamNow.floorZ : sess.floorZ,
      lookAnchor,
      aheadOrigin,
      sess.heading,
      id
    );

    const aheadWide = isWideGround(
      origin.z,
      onBeamNow ? onBeamNow.floorZ : sess.floorZ,
      { x: origin.x + sess.heading.fx * 32, y: origin.y + sess.heading.fy * 32 },
      rightVec,
      id
    );
    const hereWide = isWideGround(origin.z, feetZ, origin, rightVec, id);
    if (hereWide && aheadWide) {
      clearBotBeam(id);
      return;
    }

    if (onBeamNow) {
      sess.trackPt = { ...onBeamNow.centerPt };
      sess.floorZ = onBeamNow.floorZ;
      sess.airGraceUntil = 0;
    } else if (!aheadStrip && !hereWide && !aheadWide) {
      const airborne = (Number(player.flags || 0) & FL_ONGROUND) === 0;
      if (airborne) {
        if (!sess.airGraceUntil) sess.airGraceUntil = now + 0.45;
        if (now < sess.airGraceUntil) return;
      }
      clearBotBeam(id);
      return;
    }

    const centerNow = onBeamNow ? onBeamNow.centerPt : sess.trackPt;
    const centerAhead = aheadStrip
      ? aheadStrip.centerPt
      : {
          x: centerNow.x + sess.heading.fx * LEAD_DIST,
          y: centerNow.y + sess.heading.fy * LEAD_DIST,
          z: centerNow.z,
        };
    if (onBeamNow && aheadStrip) {
      const tangent = unitVecXY(centerNow, centerAhead);
      if (tangent && tangent.dist >= 24) sess.heading = { fx: tangent.fx, fy: tangent.fy };
    }

    const rx = sess.heading.fy;
    const ry = -sess.heading.fx;
    const latErr = (origin.x - centerNow.x) * rx + (origin.y - centerNow.y) * ry;
    const approachPt = { x: origin.x + sess.heading.fx * BEAM_LOOKAHEAD, y: origin.y + sess.heading.fy * BEAM_LOOKAHEAD };
    const stillOnLedge = hereWide && !isWideGround(origin.z, feetZ, approachPt, { x: rx, y: ry }, id);
    const onGround = (Number(player.flags || 0) & FL_ONGROUND) !== 0;
    const vel = player.velocity || { x: 0, y: 0, z: 0 };
    const vx = Number(vel.x) || 0;
    const vy = Number(vel.y) || 0;
    const vz = Number(vel.z) || 0;

    let moveGoal;
    if (stillOnLedge && Math.abs(latErr) > ALIGN_LATERAL_TOL) {
      if (onGround) {
        const fwdVel = vx * sess.heading.fx + vy * sess.heading.fy;
        if (fwdVel > 100) {
          const brake = fwdVel - 90;
          player.velocity = {
            x: vx - sess.heading.fx * brake,
            y: vy - sess.heading.fy * brake,
            z: vz,
          };
        }
      }
      moveGoal = {
        x: origin.x - rx * latErr,
        y: origin.y - ry * latErr,
        z: origin.z,
      };
    } else {
      const latVel = vx * rx + vy * ry;
      if (onGround && Math.abs(latErr) > 8 && latErr * latVel > 0) {
        const cut = latVel * 0.55;
        player.velocity = { x: vx - rx * cut, y: vy - ry * cut, z: vz };
      }
      const corr = clamp(-(latErr * 2.4 + latVel * 0.3), -30, 30);
      const leadScale = Math.abs(latErr) > 10 ? 0.65 : 1.0;
      const targetX = centerNow.x + (centerAhead.x - centerNow.x) * leadScale;
      const targetY = centerNow.y + (centerAhead.y - centerNow.y) * leadScale;
      moveGoal = {
        x: targetX + rx * corr,
        y: targetY + ry * corr,
        z: Math.min(centerAhead.z, origin.z + 8),
      };
    }

    const aimPos = {
      x: centerAhead.x + sess.heading.fx * 48,
      y: centerAhead.y + sess.heading.fy * 48,
      z: origin.z + 18,
    };
    if (now - sess.startedAt > MAX_BEAM_SESSION_SEC) {
      clearBotBeam(id);
      return;
    }
    tactics.setBotOverrideMode?.(id, "BEAM");
    applySteeringOverride(id, { aimPos, moveGoal, fire: false, ttlSec: 0.35 });
  }

  function guardLedgeOvershoot(id, player, origin) {
    if ((Number(player.flags || 0) & FL_ONGROUND) === 0 || !player.velocity) return;
    if (typeof reze.bots.getPathNode !== "function" || typeof reze.bots.getNodeOrigin !== "function") return;
    const vx = Number(player.velocity.x) || 0;
    const vy = Number(player.velocity.y) || 0;
    const hSpeed = Math.hypot(vx, vy);
    if (hSpeed < LEDGE_BRAKE_SPEED) return;

    const ux = vx / hSpeed;
    const uy = vy / hSpeed;
    const px = origin.x + ux * 36;
    const py = origin.y + uy * 36;
    const tr = reze.entities.traceLine(
      { x: px, y: py, z: origin.z + 16 },
      { x: px, y: py, z: origin.z - LEDGE_DROP_Z },
      id,
      true
    );
    if (tr && (tr.startSolid || tr.allSolid || Number(tr.fraction) < 0.98)) return;

    const nextNode = reze.bots.getPathNode(id, 0);
    if (nextNode < 0) return;
    const nextOrg = reze.bots.getNodeOrigin(nextNode);
    if (!nextOrg || nextOrg.z < origin.z - 56) return;
    const toNext = unitVecXY(origin, nextOrg);
    if (!toNext) return;
    const dot = ux * toNext.fx + uy * toNext.fy;
    if (dot >= 0.75) return;

    player.velocity = {
      x: vx * 0.45,
      y: vy * 0.45,
      z: Number(player.velocity.z) || 0,
    };
  }

  function tick10Hz(roundKey) {
    if (typeof reze.entities?.traceLine !== "function" || typeof reze.bots.setCombatOverride !== "function") {
      return;
    }
    const now = Number(reze.server?.gameTime) || 0;
    const escapeOrigin = progression.getActiveTarget?.(roundKey)?.origin || null;

    for (const id of reze.bots.list?.() || []) {
      const player = reze.players?.byId?.(id);
      const state = reze.bots.getState?.(id);
      if (!player?.connected || !player.alive || player.hltv || !state?.alive) {
        onBotCleared(id);
        continue;
      }
      if (typeof reze.bots.isBot === "function" && !reze.bots.isBot(id)) continue;
      const origin = player.origin || state.origin;
      if (!origin) continue;

      const curMode = tactics.getBotDiagnostic?.(id)?.mode;
      if (tactics.hasOverrideMode?.(id) && curMode !== "BEAM") {
        clearBotBeam(id, false);
        continue;
      }
      if ((Number(player.flags || 0) & FL_INWATER) !== 0) {
        clearBotBeam(id);
        continue;
      }

      const feetZ = getFeetZ(player, origin);
      const existing = beamSessions.get(id);
      if (existing) {
        if (origin.z < existing.floorZ - 64) {
          clearBotBeam(id);
          continue;
        }
        const rightVec = { x: existing.heading.fy, y: -existing.heading.fx };
        driveSession(id, existing, player, origin, feetZ, rightVec, now);
        continue;
      }

      if (now - (lastProbeAt.get(id) ?? -Infinity) < PROBE_INTERVAL_SEC) continue;
      lastProbeAt.set(id, now);

      const fallbackGoal = core.isZombie?.(id) && (Number(state.enemy) || 0) > 0
        ? reze.players?.byId?.(Number(state.enemy))?.origin || escapeOrigin
        : escapeOrigin;
      const heading = resolveHeading(id, origin, fallbackGoal);
      if (!heading) continue;

      const rightVec = { x: heading.fy, y: -heading.fx };
      const vel = player.velocity || { x: 0, y: 0, z: 0 };
      const hSpeed = Math.hypot(Number(vel.x) || 0, Number(vel.y) || 0);
      const lookDist = clamp(BEAM_LOOKAHEAD + hSpeed * 0.1, BEAM_LOOKAHEAD, 76);
      const aheadPt = { x: origin.x + heading.fx * BEAM_LOOKAHEAD, y: origin.y + heading.fy * BEAM_LOOKAHEAD };
      const farAheadPt = { x: origin.x + heading.fx * lookDist, y: origin.y + heading.fy * lookDist };
      const exposedHere = isExposedTriplet(origin.z, feetZ, origin, rightVec, id);
      const exposedAhead = isExposedTriplet(origin.z, feetZ, aheadPt, rightVec, id);
      const exposedFar = lookDist > BEAM_LOOKAHEAD + 4 && isExposedTriplet(origin.z, feetZ, farAheadPt, rightVec, id);
      if (!exposedHere && !exposedAhead && !exposedFar) {
        guardLedgeOvershoot(id, player, origin);
        continue;
      }

      const probeTarget = exposedAhead ? aheadPt : exposedFar ? farAheadPt : origin;
      let strip =
        pickEntryStrip(id, origin.z, feetZ, probeTarget, heading, id) ||
        pickEntryStrip(id, origin.z, feetZ, exposedAhead || exposedFar ? origin : aheadPt, heading, id);
      let activeHeading = heading;
      if (!strip && typeof reze.bots.getPathNode === "function" && typeof reze.bots.getNodeOrigin === "function") {
        const nearNode = reze.bots.getPathNode(id, 0);
        const nearOrg = nearNode >= 0 ? reze.bots.getNodeOrigin(nearNode) : null;
        const nearUnit = nearOrg ? unitVecXY(origin, nearOrg) : null;
        if (nearUnit && nearUnit.dist >= 36 && nearUnit.fx * heading.fx + nearUnit.fy * heading.fy < 0.6) {
          const nearPt = { x: origin.x + nearUnit.fx * BEAM_LOOKAHEAD, y: origin.y + nearUnit.fy * BEAM_LOOKAHEAD };
          strip = pickEntryStrip(id, origin.z, feetZ, nearPt, nearUnit, id);
          if (strip) activeHeading = nearUnit;
        }
      }
      if (!strip) {
        guardLedgeOvershoot(id, player, origin);
        continue;
      }

      const sess = {
        heading: { fx: activeHeading.fx, fy: activeHeading.fy },
        trackPt: { ...strip.centerPt },
        floorZ: strip.floorZ,
        startedAt: now,
        airGraceUntil: 0,
      };
      beamSessions.set(id, sess);
      const sessRight = { x: activeHeading.fy, y: -activeHeading.fx };
      driveSession(id, sess, player, origin, feetZ, sessRight, now);
    }
  }

  return {
    onRoundStartPre,
    onBotCleared,
    hasSession: (id) => beamSessions.has(id),
    tick10Hz,
  };
}

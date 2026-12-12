import { FL_DUCKING, FL_INWATER } from "../../core/constants.js";
import { clamp } from "../../core/utils.js";

const WALKABLE_NORMAL_Z = 0.72;
const DROP_HAZARD_Z = 48;
const STRIP_MIN_WIDTH = 16;
const STRIP_MAX_WIDTH = 64;
const SCAN_HALF_WIDTH = 104;
const SCAN_STEP = 8;
const ALIGN_LATERAL_TOL = 12;
const LEAD_DIST = 56;
const BEAM_LOOKAHEAD = 44;
const BEAM_FAR_CHECK = 48;
const PROBE_INTERVAL_SEC = 0.2;
const MAX_BEAM_SESSION_SEC = 18;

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
    const l = probeSurface(originZ, feetZ, pt.x - rightVec.x * 32, pt.y - rightVec.y * 32, ignoreEnt);
    const r = probeSurface(originZ, feetZ, pt.x + rightVec.x * 32, pt.y + rightVec.y * 32, ignoreEnt);
    return c.safe && l.safe && r.safe;
  }

  function isExposedTriplet(originZ, feetZ, pt, rightVec, ignoreEnt) {
    const c = probeSurface(originZ, feetZ, pt.x, pt.y, ignoreEnt);
    const l = probeSurface(originZ, feetZ, pt.x - rightVec.x * 32, pt.y - rightVec.y * 32, ignoreEnt);
    const r = probeSurface(originZ, feetZ, pt.x + rightVec.x * 32, pt.y + rightVec.y * 32, ignoreEnt);
    return c.hazard || (l.hazard && r.hazard);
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
    } else if (!aheadStrip && !hereWide && !aheadWide) {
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

    let moveGoal;
    if (stillOnLedge && Math.abs(latErr) > ALIGN_LATERAL_TOL) {
      moveGoal = {
        x: origin.x - rx * latErr,
        y: origin.y - ry * latErr,
        z: origin.z,
      };
    } else {
      const vel = player.velocity || { x: 0, y: 0, z: 0 };
      const latVel = (Number(vel.x) || 0) * rx + (Number(vel.y) || 0) * ry;
      const corr = clamp(-(latErr * 2.2 + latVel * 0.25), -24, 24);
      moveGoal = {
        x: centerAhead.x + rx * corr,
        y: centerAhead.y + ry * corr,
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
      const aheadPt = { x: origin.x + heading.fx * BEAM_LOOKAHEAD, y: origin.y + heading.fy * BEAM_LOOKAHEAD };
      const exposedHere = isExposedTriplet(origin.z, feetZ, origin, rightVec, id);
      const exposedAhead = isExposedTriplet(origin.z, feetZ, aheadPt, rightVec, id);
      if (!exposedHere && !exposedAhead) continue;

      const strip =
        pickEntryStrip(id, origin.z, feetZ, exposedAhead ? aheadPt : origin, heading, id) ||
        pickEntryStrip(id, origin.z, feetZ, exposedAhead ? origin : aheadPt, heading, id);
      if (!strip) continue;

      const sess = {
        heading: { fx: heading.fx, fy: heading.fy },
        trackPt: { ...strip.centerPt },
        floorZ: strip.floorZ,
        startedAt: now,
      };
      beamSessions.set(id, sess);
      driveSession(id, sess, player, origin, feetZ, rightVec, now);
    }
  }

  return {
    onRoundStartPre,
    onBotCleared,
    hasSession: (id) => beamSessions.has(id),
    tick10Hz,
  };
}

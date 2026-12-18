import { FL_ONGROUND } from "../../core/constants.js";
import { clamp } from "../../core/utils.js";
import { createBreakableBarrier, normalizeBreakableBox } from "./breakable_barrier.js";
import { createBridgeDetour } from "./bridge_detour.js";
import { createNarrowBeam } from "./narrow_beam.js";
import { createWaterRecovery } from "./water_recovery.js";

const LADDER_SEARCH_XY = 1650;
const PIT_NODE_LADDER_MAX_XY = 950;
const LADDER_MIN_CLIMB_Z = 160;
const LADDER_MAX_BASE_DELTA_Z = 140;
const ZOMBIE_PIT_MELEE_DIST = 200;
const CLIMB_SESSION_TIMEOUT_SEC = 24;
const CLIMB_STALL_TIMEOUT_SEC = 6;
const LADDER_COOLDOWN_SEC = 10;
const TRACE_PROBE_DIST = 220;
const PROBE_ANGLES_DEG = [45, -45, 75, -75, 105, -105, 135, -135];
const DEG2RAD = Math.PI / 180;

function distXY(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function dist3D(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

function getLivePlayers(reze) {
  const all = typeof reze.players?.all === "function" ? reze.players.all() : [];
  return all.filter((p) => p?.connected && p.alive && !p.hltv && p.origin);
}

export function createNavigation({
  reze,
  core,
  progression,
  tactics,
  isMovementHeld,
  getConfig = () => ({ behavior: { breakableHealthLimit: 500 } }),
  getActiveBossEnt = () => 0,
  getBreakableLimit = () => 500,
}) {
  const climbSessions = new Map();
  const ladderCooldowns = new Map();
  const activeSteeringOverrides = new Set();
  let cachedLadders = null;
  let recoveries = 0;

  function applySteeringOverride(id, spec) {
    if (spec) {
      activeSteeringOverrides.add(id);
      reze.bots.setCombatOverride?.(id, spec);
      return;
    }
    if (activeSteeringOverrides.has(id)) {
      activeSteeringOverrides.delete(id);
      reze.bots.setCombatOverride?.(id, null);
    }
  }

  const breakableBarrier = createBreakableBarrier({
    reze,
    core,
    progression,
    tactics,
    getConfig,
    applySteeringOverride,
    getActiveBossEnt,
    getBreakableLimit,
  });

  const bridgeDetour = createBridgeDetour({
    reze,
    progression,
    tactics,
    applySteeringOverride,
    hasSteeringOverride: (id) => activeSteeringOverrides.has(id),
    isBarrierTargeted: (ent) => breakableBarrier.isTargetedEntity(ent),
  });

  const waterRecovery = createWaterRecovery({
    reze,
    core,
    progression,
    tactics,
    applySteeringOverride,
    computeSteerWaypoint,
    onStart: (id) => {
      bridgeDetour.clearBotDetour(id);
      breakableBarrier.onBotCleared(id);
      narrowBeam.onBotCleared(id);
    },
  });

  const narrowBeam = createNarrowBeam({
    reze,
    core,
    progression,
    tactics,
    applySteeringOverride,
  });

  function clearBotClimb(id) {
    climbSessions.delete(id);
    applySteeringOverride(id, null);
    if (tactics.getBotDiagnostic?.(id)?.mode === "CLIMB") {
      tactics.clearBotOverrideMode?.(id);
    }
  }

  function onRoundStartPre() {
    for (const id of [...activeSteeringOverrides]) {
      applySteeringOverride(id, null);
    }
    climbSessions.clear();
    ladderCooldowns.clear();
    breakableBarrier.onRoundStartPre();
    narrowBeam.onRoundStartPre();
    bridgeDetour.onRoundStartPre();
    waterRecovery.onRoundStartPre();
    cachedLadders = null;
  }

  function onBotCleared(id) {
    clearBotClimb(id);
    breakableBarrier.onBotCleared(id);
    narrowBeam.onBotCleared(id);
    bridgeDetour.clearBotDetour(id);
    waterRecovery.onBotCleared(id);
    ladderCooldowns.delete(id);
  }

  function onBreakableKilled(ev) {
    bridgeDetour.onBreakableKilled(ev);
    breakableBarrier.onBreakableKilled(ev);
  }

  function buildLadderDescriptor(e) {
    const mins = e.mins;
    const maxs = e.maxs;
    const minZ = Number(mins.z);
    const maxZ = Number(maxs.z);
    if (!(maxZ - minZ >= 64)) return null;

    const dx = Number(maxs.x) - Number(mins.x);
    const dy = Number(maxs.y) - Number(mins.y);
    const cx = (Number(mins.x) + Number(maxs.x)) * 0.5;
    const cy = (Number(mins.y) + Number(maxs.y)) * 0.5;
    const midZ = (minZ + maxZ) * 0.5;

    let normals;
    if (dx <= dy * 0.6) normals = [[1, 0], [-1, 0]];
    else if (dy <= dx * 0.6) normals = [[0, 1], [0, -1]];
    else normals = [[1, 0], [-1, 0], [0, 1], [0, -1]];

    const canCheckHull = typeof reze.entities?.isHullVacant === "function";
    const canTrace = typeof reze.entities?.traceLine === "function";
    let bestNormal = normals[0];
    let bestScore = -Infinity;

    for (const [nx, ny] of normals) {
      let score = 0;
      const basePt = { x: cx + nx * 36, y: cy + ny * 36, z: minZ + 36 };
      const midPt = { x: cx + nx * 36, y: cy + ny * 36, z: midZ };
      if (canCheckHull) {
        if (reze.entities.isHullVacant(basePt, false, 0)) score += 2;
        if (reze.entities.isHullVacant(midPt, false, 0)) score += 2;
      }
      if (canTrace) {
        const tr = reze.entities.traceLine(
          { x: cx + nx * 8, y: cy + ny * 8, z: midZ },
          { x: cx + nx * 48, y: cy + ny * 48, z: midZ },
          0,
          true
        );
        if (!tr || (!tr.startSolid && Number(tr.fraction) >= 0.95)) score += 2;
      }
      if (score > bestScore) {
        bestScore = score;
        bestNormal = [nx, ny];
      }
    }

    const [nx, ny] = bestNormal;
    const candidates = [[-nx, -ny], [ny, -nx], [-ny, nx], [nx, ny]];
    let topExit = { x: cx - nx * 40, y: cy - ny * 40, z: maxZ + 36 };
    for (const [ex, ey] of candidates) {
      const pt = { x: cx + ex * 40, y: cy + ey * 40, z: maxZ + 36 };
      const vacant = !canCheckHull || reze.entities.isHullVacant(pt, false, 0);
      if (!vacant) continue;
      if (canTrace) {
        const down = reze.entities.traceLine(pt, { x: pt.x, y: pt.y, z: pt.z - 64 }, 0, true);
        if (down && !down.startSolid && Number(down.fraction) < 0.99) {
          topExit = pt;
          break;
        }
      } else {
        topExit = pt;
        break;
      }
    }

    const hasGraph = Boolean(reze.bots.hasGraph?.());
    const topNode = hasGraph ? (reze.bots.findNearestNode?.(topExit, 384) ?? -1) : -1;
    const topHasGraph = !hasGraph || topNode >= 0;

    return {
      bspIndex: Number(e.bspIndex) || 0,
      model: String(e.model || ""),
      cx,
      cy,
      minZ,
      maxZ,
      nx,
      ny,
      approach: { x: cx + nx * 36, y: cy + ny * 36, z: minZ + 20 },
      face: { x: cx + nx * 6, y: cy + ny * 6, z: minZ + 20 },
      topExit,
      topNode,
      topHasGraph,
    };
  }

  function getLadders() {
    if (cachedLadders) return cachedLadders;
    cachedLadders = [];
    for (const e of progression.getEntities?.() || []) {
      if (String(e?.classname || "").toLowerCase() !== "func_ladder") continue;
      if (e.hasBrushBounds === false || !e.mins || !e.maxs) continue;
      const desc = buildLadderDescriptor(e);
      if (desc) cachedLadders.push(desc);
    }
    return cachedLadders;
  }

  function isLadderBlockedByBreakable(ladder) {
    if (!ladder || typeof reze.entities?.findByClass !== "function") return false;
    for (const ent of reze.entities.findByClass("func_breakable") || []) {
      if (!ent?.valid || Number(ent.solid ?? 1) === 0 || !(Number(ent.health) > 0)) continue;
      const box = normalizeBreakableBox(ent);
      if (!box) continue;
      if (
        box.maxX >= ladder.cx - 24 &&
        box.minX <= ladder.cx + 24 &&
        box.maxY >= ladder.cy - 24 &&
        box.minY <= ladder.cy + 24 &&
        box.maxZ >= ladder.minZ + 16 &&
        box.minZ <= ladder.maxZ - 8
      ) {
        return true;
      }
    }
    return false;
  }

  function findBestPitLadder(origin, desiredTargetZ, now, id) {
    if (now < (ladderCooldowns.get(id) ?? -Infinity)) return null;
    let best = null;
    let bestDist = LADDER_SEARCH_XY;
    for (const ladder of getLadders()) {
      if (!ladder.topHasGraph) continue;
      if (!(ladder.minZ <= origin.z + 96 && ladder.maxZ >= origin.z + LADDER_MIN_CLIMB_Z)) continue;
      if (Math.abs(origin.z - (ladder.minZ + 16)) > LADDER_MAX_BASE_DELTA_Z) continue;
      const d = distXY(origin, ladder.approach);
      if (d < bestDist && ladder.maxZ >= Math.min(desiredTargetZ - 64, origin.z + LADDER_MIN_CLIMB_Z)) {
        bestDist = d;
        best = ladder;
      }
    }
    return best;
  }

  function hasHumanInPitRange(origin, humans) {
    return humans.some(
      (h) => distXY(origin, h.origin) <= ZOMBIE_PIT_MELEE_DIST && Math.abs(h.origin.z - origin.z) <= 100
    );
  }

  function computeSteerWaypoint(id, origin, goal, session, now) {
    if (typeof reze.entities?.traceLine !== "function") return goal;
    const eye = { x: origin.x, y: origin.y, z: origin.z + 18 };
    const dx = goal.x - origin.x;
    const dy = goal.y - origin.y;
    const directDist = Math.hypot(dx, dy);
    if (directDist <= 32) return goal;

    const baseAng = Math.atan2(dy, dx);
    const probeDist = Math.min(TRACE_PROBE_DIST, directDist);
    const directEnd = {
      x: origin.x + (dx / directDist) * probeDist,
      y: origin.y + (dy / directDist) * probeDist,
      z: eye.z,
    };
    const directTrace = reze.entities.traceLine(eye, directEnd, id, true);
    if (!directTrace || (!directTrace.startSolid && Number(directTrace.fraction) >= 0.95)) {
      session.steerSide = 0;
      return goal;
    }

    if (now - session.lastProgressAt > 0.8 && session.steerSide !== 0) {
      session.steerSide = -session.steerSide;
    }

    let bestPt = goal;
    let bestScore = -Infinity;
    let bestSide = 0;
    for (const offsetDeg of PROBE_ANGLES_DEG) {
      const ang = baseAng + offsetDeg * DEG2RAD;
      const end = {
        x: origin.x + Math.cos(ang) * TRACE_PROBE_DIST,
        y: origin.y + Math.sin(ang) * TRACE_PROBE_DIST,
        z: eye.z,
      };
      const tr = reze.entities.traceLine(eye, end, id, true);
      if (tr?.startSolid || tr?.allSolid) continue;
      const frac = tr ? clamp(Number(tr.fraction) || 0, 0, 1) : 1;
      if (frac < 0.35) continue;
      const hitPt = {
        x: origin.x + Math.cos(ang) * (TRACE_PROBE_DIST * frac * 0.9),
        y: origin.y + Math.sin(ang) * (TRACE_PROBE_DIST * frac * 0.9),
        z: origin.z,
      };
      const side = Math.sign(offsetDeg);
      const sideBonus = session.steerSide !== 0 && side === session.steerSide ? 120 : 0;
      const score = frac * 240 - distXY(hitPt, goal) * 0.65 + sideBonus;
      if (score > bestScore) {
        bestScore = score;
        bestPt = hitPt;
        bestSide = side;
      }
    }
    if (bestSide !== 0) session.steerSide = bestSide;
    return bestPt;
  }

  function resolveDesiredTargetZ(id, isZombie, escapeOrigin, humans) {
    if (!isZombie && escapeOrigin) return Number(escapeOrigin.z) || 0;
    if (isZombie && humans.length > 0) {
      const botOrg = reze.bots.getState?.(id)?.origin;
      let bestZ = Number(humans[0].origin.z) || 0;
      let bestD = Infinity;
      for (const h of humans) {
        const d = botOrg ? dist3D(botOrg, h.origin) : 0;
        if (d < bestD) {
          bestD = d;
          bestZ = Number(h.origin.z) || 0;
        }
      }
      return bestZ;
    }
    return escapeOrigin ? Number(escapeOrigin.z) || 0 : 0;
  }

  function driveClimbSession(id, session, player, state, roundKey, now) {
    const origin = player.origin || state?.origin;
    if (!origin) return;

    const ladder = session.ladder;
    if (session.phase === "approach") {
      const curApproachDist = distXY(origin, ladder.approach);
      if (session.bestApproachDist === undefined || curApproachDist <= session.bestApproachDist - 24) {
        session.bestApproachDist = curApproachDist;
        session.lastProgressOrigin = { ...origin };
        session.lastProgressAt = now;
      }
    } else if (dist3D(origin, session.lastProgressOrigin) >= 24) {
      session.lastProgressOrigin = { ...origin };
      session.lastProgressAt = now;
    }
    if (typeof reze.bots.setCombatOverride !== "function") {
      const toBot = distXY(origin, ladder.approach);
      if (session.phase === "approach" && (toBot <= 48 || distXY(origin, ladder.face) <= 40)) {
        session.phase = "climb";
        session.phaseAt = now;
      } else if (session.phase === "climb" && origin.z >= ladder.maxZ + 24) {
        session.phase = "exit";
        session.phaseAt = now;
      }
      reze.bots.setGoal?.(id, session.phase === "approach" ? ladder.approach : ladder.topExit);
      return;
    }

    if (session.phase === "approach") {
      if (distXY(origin, ladder.approach) <= 48 || distXY(origin, ladder.face) <= 40) {
        session.phase = "climb";
        session.phaseAt = now;
      } else {
        const wp = computeSteerWaypoint(id, origin, ladder.approach, session, now);
        applySteeringOverride(id, {
          aimPos: { x: wp.x, y: wp.y, z: origin.z + 20 },
          moveGoal: wp,
          fire: false,
          ttlSec: 0.45,
        });
        return;
      }
    }

    if (session.phase === "climb") {
      if (origin.z >= ladder.maxZ + 24) {
        session.phase = "exit";
        session.phaseAt = now;
      } else if (origin.z < ladder.minZ + 32 && distXY(origin, ladder.face) > 72 && now - session.phaseAt > 0.5) {
        session.phase = "approach";
        session.phaseAt = now;
        return;
      } else {
        applySteeringOverride(id, {
          aimPos: {
            x: ladder.cx - ladder.nx * 48,
            y: ladder.cy - ladder.ny * 48,
            z: Math.max(origin.z + 240, ladder.maxZ + 96),
          },
          moveGoal: {
            x: ladder.cx - ladder.nx * 36,
            y: ladder.cy - ladder.ny * 36,
            z: ladder.maxZ + 36,
          },
          fire: false,
          ttlSec: 0.45,
        });
        return;
      }
    }

    const landedOnTop =
      origin.z >= ladder.maxZ + 30 &&
      (distXY(origin, ladder.topExit) <= 36 ||
        (now - session.phaseAt >= 0.7 && (Number(player.flags || 0) & FL_ONGROUND) !== 0));
    if (landedOnTop) {
      clearBotClimb(id);
      if (core.isZombie?.(id)) {
        const topNode = reze.bots.findNearestNode?.(ladder.topExit, 256) ?? -1;
        if (topNode >= 0) reze.bots.setGoalNode?.(id, topNode);
      } else {
        tactics.forceReassignBot?.(id, roundKey);
      }
      return;
    }

    applySteeringOverride(id, {
      aimPos: ladder.topExit,
      moveGoal: ladder.topExit,
      fire: false,
      ttlSec: 0.45,
    });
  }

  function tick1Hz(roundKey) {
    if (isMovementHeld()) return;
    const obstacles = {
      bridges: bridgeDetour.reconcileBridges(),
      doors: bridgeDetour.reconcileDoors(),
    };

    const now = Number(reze.server?.gameTime) || 0;
    const humans = getLivePlayers(reze).filter((p) => !core.isZombie?.(p.id));
    const escapeOrigin = progression.getActiveTarget?.(roundKey)?.origin || null;
    const hasGraph = Boolean(reze.bots.hasGraph?.());
    const escapeNode =
      hasGraph && escapeOrigin && typeof reze.bots.findNearestNode === "function"
        ? reze.bots.findNearestNode(escapeOrigin, 256)
        : -1;

    for (const id of reze.bots.list?.() || []) {
      const player = reze.players?.byId?.(id);
      const state = reze.bots.getState?.(id);
      if (!player?.connected || !player.alive || player.hltv || !state?.alive || !state.origin) {
        onBotCleared(id);
        continue;
      }
      if (typeof reze.bots.isBot === "function" && !reze.bots.isBot(id)) continue;

      const isZombie = Boolean(core.isZombie?.(id));
      const existingClimb = climbSessions.get(id);
      const curMode = tactics.getBotDiagnostic?.(id)?.mode;
      if (
        tactics.hasOverrideMode?.(id) &&
        curMode !== "CLIMB" &&
        curMode !== "DETOUR" &&
        curMode !== "WATER" &&
        curMode !== "BREAK" &&
        curMode !== "BEAM"
      ) {
        continue;
      }

      if (isZombie && hasHumanInPitRange(state.origin, humans)) {
        if (existingClimb) clearBotClimb(id);
        continue;
      }

      if (existingClimb) {
        const elapsed = now - existingClimb.startedAt;
        const stalled =
          existingClimb.phase === "approach" && now - existingClimb.lastProgressAt > CLIMB_STALL_TIMEOUT_SEC;
        if (elapsed > CLIMB_SESSION_TIMEOUT_SEC || stalled) {
          clearBotClimb(id);
          ladderCooldowns.set(id, now + LADDER_COOLDOWN_SEC);
        } else {
          tactics.setBotOverrideMode?.(id, "CLIMB");
          driveClimbSession(id, existingClimb, player, state, roundKey, now);
          continue;
        }
      }

      const desiredZ = resolveDesiredTargetZ(id, isZombie, escapeOrigin, humans);
      const goalNode = isZombie && hasGraph && humans.length > 0
        ? (reze.bots.findNearestNode?.(
            humans.reduce((b, h) => (!b || dist3D(state.origin, h.origin) < dist3D(state.origin, b.origin) ? h : b), null)?.origin,
            256
          ) ?? escapeNode)
        : escapeNode;
      const hadWaterSession = waterRecovery.hasSession(id);
      if (waterRecovery.tickBot1Hz(id, player, state, desiredZ, goalNode, hasGraph, now, roundKey)) {
        if (!hadWaterSession) recoveries += 1;
        continue;
      }
      if (curMode === "BREAK") continue;

      const ladder = findBestPitLadder(state.origin, desiredZ, now, id);
      if (ladder) {
        const botNode =
          hasGraph && typeof reze.bots.findNearestNode === "function"
            ? reze.bots.findNearestNode(state.origin, 192)
            : -1;
        const noPitNode = hasGraph && botNode < 0;
        const nearLadder = distXY(state.origin, ladder.approach) <= PIT_NODE_LADDER_MAX_XY;
        const canCheckReach = hasGraph && typeof reze.bots.isNodeReachable === "function";
        const graphReachesLadderTop = Boolean(
          canCheckReach &&
            botNode >= 0 &&
            ladder.topNode >= 0 &&
            reze.bots.isNodeReachable(botNode, ladder.topNode)
        );
        const ladderFixesEscape = Boolean(
          !canCheckReach ||
            escapeNode < 0 ||
            ladder.topNode < 0 ||
            reze.bots.isNodeReachable(ladder.topNode, escapeNode)
        );
        const hasPathFailure =
          Number(state.stuckTime ?? 0) >= 2.0 ||
          (Number(state.pathLength ?? 0) === 0 && (Number(state.task ?? 0) !== 0 || Number(state.goal ?? -1) >= 0));
        const unreachableEscape = Boolean(
          canCheckReach &&
            botNode >= 0 &&
            escapeNode >= 0 &&
            nearLadder &&
            hasPathFailure &&
            !graphReachesLadderTop &&
            ladderFixesEscape &&
            !reze.bots.isNodeReachable(botNode, escapeNode)
        );
        const stalledBelow =
          hasPathFailure &&
          desiredZ >= state.origin.z + LADDER_MIN_CLIMB_Z &&
          ((!graphReachesLadderTop && nearLadder) || distXY(state.origin, ladder.approach) <= 220);

        if ((noPitNode || unreachableEscape || stalledBelow) && (noPitNode || !isLadderBlockedByBreakable(ladder))) {
          bridgeDetour.clearBotDetour(id);
          narrowBeam.onBotCleared(id);
          const session = {
            ladder,
            phase: "approach",
            startedAt: now,
            lastProgressAt: now,
            lastProgressOrigin: { ...state.origin },
            bestApproachDist: distXY(state.origin, ladder.approach),
            steerSide: 0,
            phaseAt: now,
          };
          climbSessions.set(id, session);
          recoveries += 1;
          tactics.setBotOverrideMode?.(id, "CLIMB");
          driveClimbSession(id, session, player, state, roundKey, now);
          continue;
        }
      }

      if (bridgeDetour.tickBot1Hz(id, state, escapeOrigin, hasGraph, obstacles, now, roundKey)) {
        narrowBeam.onBotCleared(id);
        recoveries += 1;
      }
    }
  }

  function tick10Hz(roundKey) {
    if (isMovementHeld()) {
      for (const id of [...activeSteeringOverrides]) applySteeringOverride(id, null);
      return;
    }
    const now = Number(reze.server?.gameTime) || 0;
    for (const [id, session] of [...climbSessions.entries()]) {
      const player = reze.players?.byId?.(id);
      const state = reze.bots.getState?.(id);
      if (!player?.connected || !player.alive || !state?.alive) {
        onBotCleared(id);
        continue;
      }
      driveClimbSession(id, session, player, state, roundKey, now);
    }
    waterRecovery.tick10Hz(roundKey);
    bridgeDetour.tick10Hz(climbSessions, roundKey);
    breakableBarrier.tick10Hz(roundKey);
    narrowBeam.tick10Hz(roundKey);
  }

  return {
    onRoundStartPre,
    onBotCleared,
    onBreakableKilled,
    isBarrierTargeted: (ent) => breakableBarrier.isTargetedEntity(ent),
    tick1Hz,
    tick10Hz,
    getRecoveryCount: () => recoveries,
    getLadders,
  };
}

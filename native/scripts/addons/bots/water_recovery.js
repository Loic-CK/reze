import { FL_INWATER, FL_ONGROUND } from "../../core/constants.js";
import { clamp } from "../../core/utils.js";

const WATER_EXIT_TIMEOUT_SEC = 28;
const WATER_STALL_TIMEOUT_SEC = 7;
const WATER_COOLDOWN_SEC = 8;
const MAX_STEP_RISE = 30;
const DIRS_8 = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
  [0.707, 0.707],
  [-0.707, 0.707],
  [0.707, -0.707],
  [-0.707, -0.707],
];
const APPROACH_DISTS = [96, 144, 192];

function distXY(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function dist3D(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

function distToBoxXY(pt, box) {
  const dx = pt.x < box.minX ? box.minX - pt.x : pt.x > box.maxX ? pt.x - box.maxX : 0;
  const dy = pt.y < box.minY ? box.minY - pt.y : pt.y > box.maxY ? pt.y - box.maxY : 0;
  return Math.hypot(dx, dy);
}

function normalizeBox(e) {
  const base = e.origin && (e.origin.x !== 0 || e.origin.y !== 0 || e.origin.z !== 0)
    ? e.origin
    : { x: 0, y: 0, z: 0 };
  const minX = Number(base.x) + Number(e.mins.x);
  const maxX = Number(base.x) + Number(e.maxs.x);
  const minY = Number(base.y) + Number(e.mins.y);
  const maxY = Number(base.y) + Number(e.maxs.y);
  const minZ = Number(base.z) + Number(e.mins.z);
  const maxZ = Number(base.z) + Number(e.maxs.z);
  return { bspIndex: Number(e.bspIndex) || 0, minX, maxX, minY, maxY, minZ, maxZ, surfaceZ: maxZ };
}

export function createWaterRecovery({
  reze,
  core,
  progression,
  tactics,
  applySteeringOverride,
  computeSteerWaypoint,
  onStart = () => {},
}) {
  const waterSessions = new Map();
  const waterCooldowns = new Map();
  const waterEnteredAt = new Map();
  let cachedWaters = null;
  const exitsByWater = new Map();

  function getWaterVolumes() {
    if (cachedWaters) return cachedWaters;
    cachedWaters = [];
    for (const e of progression.getEntities?.() || []) {
      if (String(e?.classname || "").toLowerCase() !== "func_water") continue;
      if (e.hasBrushBounds === false || !e.mins || !e.maxs) continue;
      cachedWaters.push(normalizeBox(e));
    }
    return cachedWaters;
  }

  function findWaterForBot(player, origin) {
    const waters = getWaterVolumes();
    if (waters.length === 0 || !origin) return null;
    for (const w of waters) {
      if (
        origin.x >= w.minX &&
        origin.x <= w.maxX &&
        origin.y >= w.minY &&
        origin.y <= w.maxY &&
        origin.z >= w.minZ - 16 &&
        origin.z <= w.surfaceZ + 16
      ) {
        return w;
      }
    }
    if ((Number(player?.flags || 0) & FL_INWATER) !== 0) {
      let best = null;
      let bestD = 160;
      for (const w of waters) {
        if (origin.z < w.minZ - 32 || origin.z > w.surfaceZ + 48) continue;
        const d = distToBoxXY(origin, w);
        if (d <= bestD) {
          bestD = d;
          best = w;
        }
      }
      return best;
    }
    return null;
  }

  function isRampClimbable(water, approachPt, exitPt) {
    const canTrace = typeof reze.entities?.traceLine === "function";
    if (!canTrace) return true;
    const clearZ = water.surfaceZ + 44;
    const horiz = reze.entities.traceLine(
      { x: approachPt.x, y: approachPt.y, z: clearZ },
      { x: exitPt.x, y: exitPt.y, z: clearZ },
      0,
      true
    );
    if (horiz && (horiz.startSolid || horiz.allSolid || Number(horiz.fraction) < 0.92)) {
      return false;
    }

    const topZ = Math.max(exitPt.z + 24, water.surfaceZ + 56);
    const botZ = water.minZ - 16;
    const span = topZ - botZ;
    const floors = [];
    for (let k = 0; k <= 4; k += 1) {
      const t = k / 4;
      const sx = approachPt.x + (exitPt.x - approachPt.x) * t;
      const sy = approachPt.y + (exitPt.y - approachPt.y) * t;
      const down = reze.entities.traceLine(
        { x: sx, y: sy, z: topZ },
        { x: sx, y: sy, z: botZ },
        0,
        true
      );
      if (down?.startSolid || down?.allSolid) return false;
      const hitZ = down && Number(down.fraction) < 0.99
        ? topZ - span * Number(down.fraction)
        : botZ;
      floors.push(Math.max(hitZ, water.surfaceZ - 24));
    }
    for (let k = 1; k < floors.length; k += 1) {
      if (floors[k] - floors[k - 1] > MAX_STEP_RISE) return false;
    }
    return floors[floors.length - 1] >= water.surfaceZ + 12;
  }

  function findPerimeterFallbackExits(water) {
    const exits = [];
    if (typeof reze.entities?.traceLine !== "function") return exits;
    const canHull = typeof reze.entities?.isHullVacant === "function";
    const edges = [
      { axis: "y", fixed: water.minY, outX: 0, outY: -1, min: water.minX + 64, max: water.maxX - 64 },
      { axis: "y", fixed: water.maxY, outX: 0, outY: 1, min: water.minX + 64, max: water.maxX - 64 },
      { axis: "x", fixed: water.minX, outX: -1, outY: 0, min: water.minY + 64, max: water.maxY - 64 },
      { axis: "x", fixed: water.maxX, outX: 1, outY: 0, min: water.minY + 64, max: water.maxY - 64 },
    ];
    for (const edge of edges) {
      for (let v = edge.min; v <= edge.max; v += 128) {
        const bx = edge.axis === "x" ? edge.fixed : v;
        const by = edge.axis === "y" ? edge.fixed : v;
        const exitX = bx + edge.outX * 64;
        const exitY = by + edge.outY * 64;
        const approachPt = { x: bx - edge.outX * 128, y: by - edge.outY * 128, z: water.surfaceZ + 8 };
        if (canHull && !reze.entities.isHullVacant(approachPt, false, 0)) continue;
        const topZ = water.surfaceZ + 140;
        const botZ = water.minZ - 16;
        const down = reze.entities.traceLine(
          { x: exitX, y: exitY, z: topZ },
          { x: exitX, y: exitY, z: botZ },
          0,
          true
        );
        if (!down || down.startSolid || Number(down.fraction) >= 0.99) continue;
        const hitZ = topZ - (topZ - botZ) * Number(down.fraction);
        if (hitZ < water.surfaceZ + 18 || hitZ > water.surfaceZ + 110) continue;
        const exitPt = { x: exitX, y: exitY, z: hitZ + 36 };
        if (canHull && !reze.entities.isHullVacant(exitPt, false, 0)) continue;
        if (isRampClimbable(water, approachPt, exitPt)) {
          exits.push({ node: -1, approachPt, exitPt });
        }
      }
    }
    return exits;
  }

  function getExitsForWater(water) {
    const key = water.bspIndex || `${water.minX}:${water.minY}`;
    if (exitsByWater.has(key)) return exitsByWater.get(key);
    const exits = [];
    const hasGraph =
      Boolean(reze.bots.hasGraph?.()) &&
      typeof reze.bots.nodeCount === "function" &&
      typeof reze.bots.getNodeOrigin === "function";
    const canHull = typeof reze.entities?.isHullVacant === "function";

    if (hasGraph) {
      const count = Number(reze.bots.nodeCount()) || 0;
      for (let i = 0; i < count; i += 1) {
        const org = reze.bots.getNodeOrigin(i);
        if (!org) continue;
        if (org.z < water.surfaceZ + 18 || org.z > water.surfaceZ + 110) continue;
        if (distToBoxXY(org, water) > 240) continue;

        let foundApproach = null;
        for (const dist of APPROACH_DISTS) {
          for (const [dx, dy] of DIRS_8) {
            const pt = { x: org.x + dx * dist, y: org.y + dy * dist, z: water.surfaceZ + 8 };
            if (
              pt.x < water.minX + 16 ||
              pt.x > water.maxX - 16 ||
              pt.y < water.minY + 16 ||
              pt.y > water.maxY - 16
            ) {
              continue;
            }
            if (canHull && !reze.entities.isHullVacant(pt, false, 0)) continue;
            if (isRampClimbable(water, pt, org)) {
              foundApproach = pt;
              break;
            }
          }
          if (foundApproach) break;
        }
        if (foundApproach) {
          exits.push({ node: i, approachPt: foundApproach, exitPt: { ...org } });
        }
      }
    }

    const finalExits = exits.length > 0 ? exits : findPerimeterFallbackExits(water);
    exitsByWater.set(key, finalExits);
    return finalExits;
  }

  function pickBestExit(origin, water, exits, goalNode, hasGraph, id) {
    if (!exits || exits.length === 0) return null;
    const canReach = hasGraph && goalNode >= 0 && typeof reze.bots.isNodeReachable === "function";
    const reachable = canReach ? exits.filter((e) => e.node < 0 || reze.bots.isNodeReachable(e.node, goalNode)) : exits;
    const pool = reachable.length > 0 ? reachable : exits;
    const canTrace = typeof reze.entities?.traceLine === "function";
    const clearZ = water.surfaceZ + 24;

    let best = null;
    let bestClear = false;
    let bestDist = Infinity;
    for (const ex of pool) {
      let clear = true;
      if (canTrace) {
        const tr = reze.entities.traceLine(
          { x: origin.x, y: origin.y, z: clearZ },
          { x: ex.approachPt.x, y: ex.approachPt.y, z: clearZ },
          id,
          true
        );
        clear = !tr || (!tr.startSolid && !tr.allSolid && Number(tr.fraction) >= 0.92);
      }
      const d = distXY(origin, ex.approachPt);
      if ((clear && !bestClear) || (clear === bestClear && d < bestDist)) {
        best = ex;
        bestClear = clear;
        bestDist = d;
      }
    }
    return best;
  }

  function clearBotWater(id) {
    waterSessions.delete(id);
    applySteeringOverride(id, null);
    if (tactics.getBotDiagnostic?.(id)?.mode === "WATER") {
      tactics.clearBotOverrideMode?.(id);
    }
  }

  function onRoundStartPre() {
    waterSessions.clear();
    waterCooldowns.clear();
    waterEnteredAt.clear();
    cachedWaters = null;
    exitsByWater.clear();
  }

  function onBotCleared(id) {
    clearBotWater(id);
    waterCooldowns.delete(id);
    waterEnteredAt.delete(id);
  }

  function driveWaterSession(id, session, player, state, roundKey, now) {
    const origin = player.origin || state?.origin;
    if (!origin) return;
    const water = session.water;
    const inWater = Boolean(findWaterForBot(player, origin));
    if (!inWater && origin.z >= water.surfaceZ + 40 && (Number(player.flags || 0) & FL_ONGROUND) !== 0) {
      const exitNode = session.exit.node;
      clearBotWater(id);
      if (core.isZombie?.(id)) {
        if (exitNode >= 0) reze.bots.setGoalNode?.(id, exitNode);
      } else {
        tactics.forceReassignBot?.(id, roundKey);
      }
      return;
    }

    if (dist3D(origin, session.lastProgressOrigin) >= 24) {
      session.lastProgressOrigin = { ...origin };
      session.lastProgressAt = now;
    }

    const { exit } = session;
    if (typeof reze.bots.setCombatOverride !== "function") {
      reze.bots.setGoal?.(id, session.phase === "swim" ? exit.approachPt : exit.exitPt);
      return;
    }

    if (session.phase === "swim") {
      if (distXY(origin, exit.approachPt) <= 96) {
        session.phase = "climb";
        session.phaseAt = now;
      } else {
        const probeOrg = { x: origin.x, y: origin.y, z: water.surfaceZ + 12 };
        const wp = computeSteerWaypoint(id, probeOrg, exit.approachPt, session, now);
        applySteeringOverride(id, {
          aimPos: { x: wp.x, y: wp.y, z: water.surfaceZ + 28 },
          moveGoal: { x: wp.x, y: wp.y, z: water.surfaceZ + 18 },
          fire: false,
          ttlSec: 0.45,
        });
        return;
      }
    }

    applySteeringOverride(id, {
      aimPos: { x: exit.exitPt.x, y: exit.exitPt.y, z: exit.exitPt.z + 24 },
      moveGoal: { x: exit.exitPt.x, y: exit.exitPt.y, z: exit.exitPt.z + 18 },
      fire: false,
      ttlSec: 0.45,
    });
  }

  function tickBot1Hz(id, player, state, desiredZ, goalNode, hasGraph, now, roundKey) {
    const water = findWaterForBot(player, state.origin);
    if (!water) {
      waterEnteredAt.delete(id);
    } else if (!waterEnteredAt.has(id)) {
      waterEnteredAt.set(id, now);
    }

    const existing = waterSessions.get(id);
    if (existing) {
      const elapsed = now - existing.startedAt;
      const stalled = now - existing.lastProgressAt > WATER_STALL_TIMEOUT_SEC;
      if (elapsed > WATER_EXIT_TIMEOUT_SEC || stalled) {
        clearBotWater(id);
        waterCooldowns.set(id, now + WATER_COOLDOWN_SEC);
        return false;
      }
      tactics.setBotOverrideMode?.(id, "WATER");
      driveWaterSession(id, existing, player, state, roundKey, now);
      return true;
    }

    if (!water || now < (waterCooldowns.get(id) ?? -Infinity)) return false;
    if (desiredZ < water.surfaceZ + 28) return false;

    const botNode =
      hasGraph && typeof reze.bots.findNearestNode === "function"
        ? reze.bots.findNearestNode(state.origin, 256)
        : -1;
    const botNodeOrg = botNode >= 0 ? reze.bots.getNodeOrigin?.(botNode) : null;
    const nodeAboveWater = Boolean(botNodeOrg && botNodeOrg.z >= water.surfaceZ + 42);
    const stuckInWater = Number(state.stuckTime || 0) >= 1.5;
    const lingeringInWater = now - (waterEnteredAt.get(id) ?? now) >= 2.0;
    if (!nodeAboveWater && !stuckInWater && !lingeringInWater) return false;

    const exits = getExitsForWater(water);
    const bestExit = pickBestExit(state.origin, water, exits, goalNode, hasGraph, id);
    if (!bestExit) return false;

    const session = {
      water,
      exit: bestExit,
      phase: distXY(state.origin, bestExit.approachPt) <= 96 ? "climb" : "swim",
      startedAt: now,
      lastProgressAt: now,
      lastProgressOrigin: { ...state.origin },
      steerSide: 0,
      phaseAt: now,
    };
    onStart(id);
    waterSessions.set(id, session);
    tactics.setBotOverrideMode?.(id, "WATER");
    driveWaterSession(id, session, player, state, roundKey, now);
    return true;
  }

  function tick10Hz(roundKey) {
    const now = Number(reze.server?.gameTime) || 0;
    for (const [id, session] of [...waterSessions.entries()]) {
      const player = reze.players?.byId?.(id);
      const state = reze.bots.getState?.(id);
      if (!player?.connected || !player.alive || !state?.alive) {
        onBotCleared(id);
        continue;
      }
      driveWaterSession(id, session, player, state, roundKey, now);
    }
  }

  return {
    onRoundStartPre,
    onBotCleared,
    clearBotWater,
    tickBot1Hz,
    tick10Hz,
    hasSession: (id) => waterSessions.has(id),
    getExitsForWater,
  };
}

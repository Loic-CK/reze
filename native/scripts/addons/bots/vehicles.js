import { INTERACTIVE_BUTTON_CLASSNAMES } from "../../core/constants.js";
import { clamp } from "../../core/utils.js";
import { createVehicleStaging, findClosestVisibleZombie } from "./vehicle_staging.js";

const VEHICLE_BOARD_RANGE_XY = 950;
const DIRECT_STEER_RANGE_XY = 640;
const DIRECT_STEER_MAX_Z_DIFF = 88;
const FAILED_PROBE_RETRY_SEC = 5.0;
const FAILED_PROBE_MOVE_DIST = 64;
const DEG2RAD = Math.PI / 180;

function distXY(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function dist3D(a, b) {
  if (!a || !b) return Infinity;
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

function isNonZeroVec(v) {
  return Boolean(v && (v.x !== 0 || v.y !== 0 || v.z !== 0));
}

function localToWorld(org, yawDeg, pt) {
  const rad = (Number(yawDeg) || 0) * DEG2RAD;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  return {
    x: org.x + pt.x * c - pt.y * s,
    y: org.y + pt.x * s + pt.y * c,
    z: org.z + pt.z,
  };
}

function worldToLocal(org, yawDeg, pt) {
  const rad = (Number(yawDeg) || 0) * DEG2RAD;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  const dx = pt.x - org.x;
  const dy = pt.y - org.y;
  return {
    x: dx * c + dy * s,
    y: -dx * s + dy * c,
    z: pt.z - org.z,
  };
}

function defaultVehicleGeometry(v) {
  let min = v.safeDeckMins;
  let max = v.safeDeckMaxs;
  const rawMin = v.mins;
  const rawMax = v.maxs;
  if (rawMin && rawMax && Number(min?.z) > Number(rawMax.z)) {
    min = {
      x: Number(rawMin.x) + 12,
      y: Number(rawMin.y) + 12,
      z: Number(rawMin.z) + 8,
    };
    max = {
      x: Number(rawMax.x) - 12,
      y: Number(rawMax.y) - 12,
      z: Number(rawMax.z) - 16,
    };
  }
  return {
    probed: false,
    cabinMin: { x: Number(min.x), y: Number(min.y), z: Number(min.z) },
    cabinMax: { x: Number(max.x), y: Number(max.y), z: Number(max.z) },
    floorZ: Number(min.z),
    cabinCenter: {
      x: (Number(min.x) + Number(max.x)) * 0.5,
      y: (Number(min.y) + Number(max.y)) * 0.5,
      z: Number(min.z) + 36,
    },
    entries: [],
  };
}

export function createVehicles({
  reze,
  core,
  progression,
  tactics,
  isMovementHeld,
  getConfig,
}) {
  const vehicleCache = new Map();
  const geometryCache = new Map();
  const failedProbes = new Map();
  const initialOrigins = new Map();
  const boardingBots = new Set();
  const botBoardState = new Map();
  const activeOverrides = new Set();

  function applyOverride(id, spec) {
    if (spec) {
      activeOverrides.add(id);
      reze.bots.setCombatOverride?.(id, spec);
      return;
    }
    if (activeOverrides.has(id)) {
      activeOverrides.delete(id);
      reze.bots.setCombatOverride?.(id, null);
    }
  }

  const staging = createVehicleStaging({ reze, core, tactics, applyOverride });

  function clearStaleOverrides() {
    for (const id of [...activeOverrides]) {
      if (!boardingBots.has(id) && !staging.isStaging(id)) applyOverride(id, null);
    }
  }

  function onRoundStartPre() {
    vehicleCache.clear();
    geometryCache.clear();
    failedProbes.clear();
    initialOrigins.clear();
    boardingBots.clear();
    botBoardState.clear();
    staging.onRoundStartPre();
    for (const id of [...activeOverrides]) applyOverride(id, null);
  }

  function onBotCleared(id) {
    boardingBots.delete(id);
    botBoardState.delete(id);
    staging.onBotCleared(id);
    applyOverride(id, null);
  }

  function resolveLiveVehicle(v) {
    const cached = vehicleCache.get(v.bspIndex);
    if (cached?.valid) return cached;
    if (typeof reze.entities?.findByClass !== "function" || !v.classname) return null;
    const list = reze.entities.findByClass(v.classname);
    const match =
      list.find(
        (ent) =>
          ent?.valid &&
          ((v.targetname &&
            String(ent.targetname || "").toLowerCase() === v.targetname.toLowerCase()) ||
            (v.model && ent.model === v.model))
      ) || null;
    if (match) vehicleCache.set(v.bspIndex, match);
    return match;
  }

  function probeVehicleGeometry(v, liveEnt, worldOrg, yaw) {
    const cached = geometryCache.get(v.bspIndex);
    if (cached?.probed) return cached;

    const now = Number(reze.server?.gameTime) || 0;
    const failed = failedProbes.get(v.bspIndex);
    if (
      failed &&
      dist3D(worldOrg, failed.origin) <= FAILED_PROBE_MOVE_DIST &&
      now - failed.at < FAILED_PROBE_RETRY_SEC
    ) {
      return defaultVehicleGeometry(v);
    }
    failedProbes.delete(v.bspIndex);

    const fallback = defaultVehicleGeometry(v);
    if (
      !liveEnt?.valid ||
      typeof reze.entities?.traceLine !== "function" ||
      typeof reze.entities?.isHullVacant !== "function"
    ) {
      return fallback;
    }

    const min = fallback.cabinMin;
    const max = fallback.cabinMax;
    const x0 = min.x + 24;
    const x1 = max.x - 24;
    const y0 = min.y + 16;
    const y1 = max.y - 16;
    const z0 = min.z + 40;
    const z1 = max.z - 16;

    const rawPts = [];
    for (let lx = x0; lx <= x1; lx += 24) {
      for (let ly = y0; ly <= y1; ly += 36) {
        for (let lz = z0; lz <= z1; lz += 16) {
          const wp = localToWorld(worldOrg, yaw, { x: lx, y: ly, z: lz });
          if (!reze.entities.isHullVacant(wp, false, 0)) continue;
          const down = reze.entities.traceLine(wp, { x: wp.x, y: wp.y, z: wp.z - 80 }, 0, true);
          if (!down || down.startSolid || Number(down.fraction) >= 0.99) continue;
          if (Number(down.hitEnt) !== Number(liveEnt.id)) continue;
          const hitFloorZ = lz - 80 * Number(down.fraction);
          const up = reze.entities.traceLine(wp, { x: wp.x, y: wp.y, z: wp.z + 72 }, 0, true);
          const roofed = Boolean(up && !up.startSolid && Number(up.hitEnt) === Number(liveEnt.id));
          rawPts.push({ lx, ly, floorZ: hitFloorZ, roofed });
          break;
        }
      }
    }

    if (rawPts.length === 0) {
      failedProbes.set(v.bspIndex, { at: now, origin: { ...worldOrg } });
      return fallback;
    }

    const roofPts = rawPts.filter((p) => p.roofed);
    const pool = roofPts.length > 0 ? roofPts : rawPts;
    const baseFloorZ = Math.min(...pool.map((p) => p.floorZ));
    const cabinPts = pool.filter((p) => Math.abs(p.floorZ - baseFloorZ) <= 20);
    const avgFloorZ =
      cabinPts.reduce((acc, p) => acc + p.floorZ, 0) / Math.max(1, cabinPts.length);

    const xs = cabinPts.map((p) => p.lx);
    const ys = cabinPts.map((p) => p.ly);
    const cabinMin = { x: Math.min(...xs) - 16, y: Math.min(...ys) - 16, z: avgFloorZ - 8 };
    const cabinMax = { x: Math.max(...xs) + 16, y: Math.max(...ys) + 16, z: max.z };
    const cabinCenter = {
      x: (cabinMin.x + cabinMax.x) * 0.5,
      y: (cabinMin.y + cabinMax.y) * 0.5,
      z: avgFloorZ + 36,
    };

    const probeDistX = Math.max(96, (Number(v.maxs?.x || max.x) - Number(v.mins?.x || min.x)) * 0.5 + 48);
    const probeDistY = Math.max(96, (Number(v.maxs?.y || max.y) - Number(v.mins?.y || min.y)) * 0.5 + 48);
    const dirs = [
      { key: "+y", dx: 0, dy: 1, dist: probeDistY },
      { key: "-y", dx: 0, dy: -1, dist: probeDistY },
      { key: "+x", dx: 1, dy: 0, dist: probeDistX },
      { key: "-x", dx: -1, dy: 0, dist: probeDistX },
    ];
    const openBySide = new Map();
    const probeZ = avgFloorZ + 36;

    for (const pt of cabinPts) {
      const originW = localToWorld(worldOrg, yaw, { x: pt.lx, y: pt.ly, z: probeZ });
      for (const d of dirs) {
        const outLocal = { x: pt.lx + d.dx * d.dist, y: pt.ly + d.dy * d.dist, z: probeZ };
        const outW = localToWorld(worldOrg, yaw, outLocal);
        const tr = reze.entities.traceLine(originW, outW, 0, true);
        if (!tr || (!tr.startSolid && Number(tr.fraction) >= 0.95)) {
          if (!openBySide.has(d.key)) openBySide.set(d.key, []);
          openBySide.get(d.key).push({ pt, outDist: d.dist, dir: d });
        }
      }
    }

    const entries = [];
    for (const hits of openBySide.values()) {
      const mid = hits[Math.floor(hits.length / 2)];
      const edgeOffset =
        mid.dir.dx !== 0
          ? (mid.dir.dx > 0 ? cabinMax.x : cabinMin.x)
          : (mid.dir.dy > 0 ? cabinMax.y : cabinMin.y);
      let outOffset = edgeOffset + (mid.dir.dx !== 0 ? mid.dir.dx : mid.dir.dy) * 108;
      if (mid.dir.dx !== 0 && v.mins && v.maxs) {
        const hullEdge = mid.dir.dx > 0 ? Number(v.maxs.x) : Number(v.mins.x);
        outOffset =
          mid.dir.dx > 0
            ? Math.max(edgeOffset + 120, hullEdge + 16)
            : Math.min(edgeOffset - 120, hullEdge - 16);
      } else if (mid.dir.dy !== 0 && v.mins && v.maxs) {
        const hullEdge = mid.dir.dy > 0 ? Number(v.maxs.y) : Number(v.mins.y);
        outOffset =
          mid.dir.dy > 0
            ? Math.max(edgeOffset + 120, hullEdge + 16)
            : Math.min(edgeOffset - 120, hullEdge - 16);
      }
      const outX = mid.dir.dx !== 0 ? outOffset : mid.pt.lx;
      const outY = mid.dir.dy !== 0 ? outOffset : mid.pt.ly;
      entries.push({
        outsidePt: { x: outX, y: outY, z: probeZ },
        entryPt: { x: mid.pt.lx, y: mid.pt.ly, z: probeZ },
        dir: { dx: mid.dir.dx, dy: mid.dir.dy },
      });
    }

    const result = {
      probed: true,
      cabinMin,
      cabinMax,
      floorZ: avgFloorZ,
      cabinCenter,
      entries,
    };
    geometryCache.set(v.bspIndex, result);
    return result;
  }

  function computeSeatLocal(id, geom) {
    const spanX = geom.cabinMax.x - geom.cabinMin.x;
    const spanY = geom.cabinMax.y - geom.cabinMin.y;
    const slotIdx = (id % 5) - 2;
    const altSide = id % 2 === 0 ? 16 : -16;
    if (spanX >= spanY) {
      const step = Math.max(40, Math.min(68, (spanX - 48) / 4));
      return {
        x: clamp(geom.cabinCenter.x + slotIdx * step, geom.cabinMin.x + 24, geom.cabinMax.x - 24),
        y: spanY >= 80 ? clamp(geom.cabinCenter.y + altSide, geom.cabinMin.y + 24, geom.cabinMax.y - 24) : geom.cabinCenter.y,
        z: geom.floorZ + 36,
      };
    }
    const step = Math.max(40, Math.min(68, (spanY - 48) / 4));
    return {
      x: spanX >= 80 ? clamp(geom.cabinCenter.x + altSide, geom.cabinMin.x + 24, geom.cabinMax.x - 24) : geom.cabinCenter.x,
      y: clamp(geom.cabinCenter.y + slotIdx * step, geom.cabinMin.y + 24, geom.cabinMax.y - 24),
      z: geom.floorZ + 36,
    };
  }

  function isSettledOnDeck(localBot, seatLocal, geom, wasSettled) {
    const spanX = geom.cabinMax.x - geom.cabinMin.x;
    const spanY = geom.cabinMax.y - geom.cabinMin.y;
    const marginX = Math.min(20, Math.max(0, spanX * 0.2));
    const marginY = Math.min(20, Math.max(0, spanY * 0.2));
    const inInterior =
      localBot.x >= geom.cabinMin.x + marginX &&
      localBot.x <= geom.cabinMax.x - marginX &&
      localBot.y >= geom.cabinMin.y + marginY &&
      localBot.y <= geom.cabinMax.y - marginY;
    const distToSeat = Math.hypot(localBot.x - seatLocal.x, localBot.y - seatLocal.y);
    if (wasSettled) return inInterior || distToSeat <= 48;
    return (inInterior && distToSeat <= 36) || distToSeat <= 24;
  }

  function resolveDeckWatchAim(player, worldOrg, yaw, geom, seatWorld) {
    const entries = Array.isArray(geom.entries) ? geom.entries : [];
    if (entries.length > 0) {
      let bestOutside = null;
      let bestD = Infinity;
      for (const entry of entries) {
        const ow = localToWorld(worldOrg, yaw, entry.outsidePt);
        const d = dist3D(player.origin, ow);
        if (d < bestD) {
          bestD = d;
          bestOutside = ow;
        }
      }
      if (bestOutside) {
        return { x: bestOutside.x, y: bestOutside.y, z: player.origin.z + 24 };
      }
    }
    return { x: seatWorld.x, y: seatWorld.y, z: seatWorld.z + 18 };
  }

  function steerBot(id, player, state, zombies = []) {
    const liveEnt = state.liveEnt;
    const v = state.vehicle;
    const liveValid = Boolean(liveEnt && liveEnt.valid);
    const worldOrg = liveValid && isNonZeroVec(liveEnt.origin) ? liveEnt.origin : v.boardingOrigin;
    if (!worldOrg) return;
    const yaw = liveValid ? Number(liveEnt.angles?.y) || 0 : 0;
    const geom = state.geom;

    const localBot = worldToLocal(worldOrg, yaw, player.origin);
    const onDeck =
      localBot.x >= geom.cabinMin.x - 16 &&
      localBot.x <= geom.cabinMax.x + 16 &&
      localBot.y >= geom.cabinMin.y - 16 &&
      localBot.y <= geom.cabinMax.y + 16 &&
      localBot.z >= geom.floorZ - 16 &&
      localBot.z <= geom.cabinMax.z + 24;
    state.onDeck = onDeck;

    const seatLocal = computeSeatLocal(id, geom);
    const seatWorld = localToWorld(worldOrg, yaw, seatLocal);
    const deckWorldCenter = localToWorld(worldOrg, yaw, geom.cabinCenter);

    if (typeof reze.bots.setCombatOverride !== "function") {
      if (!onDeck) {
        state.settled = false;
        reze.bots.setGoal?.(id, deckWorldCenter);
      }
      return;
    }

    if (onDeck) {
      state.settled = isSettledOnDeck(localBot, seatLocal, geom, Boolean(state.settled));
      const visibleZm = findClosestVisibleZombie(reze, id, player, zombies);
      const aimPos = visibleZm
        ? { x: visibleZm.origin.x, y: visibleZm.origin.y, z: visibleZm.origin.z + 18 }
        : resolveDeckWatchAim(player, worldOrg, yaw, geom, seatWorld);
      const spec = {
        aimPos,
        fire: Boolean(visibleZm),
        ttlSec: 0.45,
      };
      if (!state.settled) {
        spec.moveGoal = seatWorld;
      }
      applyOverride(id, spec);
      return;
    }
    state.settled = false;

    const dXY = distXY(player.origin, deckWorldCenter);
    const zDiff = Math.abs(worldOrg.z + geom.floorZ - player.origin.z);
    const lowerGround = worldOrg.z + geom.floorZ > player.origin.z + 72;
    if (dXY > DIRECT_STEER_RANGE_XY || lowerGround || zDiff > DIRECT_STEER_MAX_Z_DIFF) {
      applyOverride(id, null);
      reze.bots.setGoal?.(id, deckWorldCenter);
      return;
    }

    let targetWorld = seatWorld;
    const belowFloor = localBot.z < geom.floorZ - 18;
    const hullMinX = v.mins ? Number(v.mins.x) : geom.cabinMin.x - 32;
    const hullMaxX = v.maxs ? Number(v.maxs.x) : geom.cabinMax.x + 32;
    const hullMinY = v.mins ? Number(v.mins.y) : geom.cabinMin.y - 48;
    const hullMaxY = v.maxs ? Number(v.maxs.y) : geom.cabinMax.y + 48;
    const underHull =
      localBot.z < geom.floorZ - 28 &&
      localBot.x >= hullMinX &&
      localBot.x <= hullMaxX &&
      localBot.y >= hullMinY &&
      localBot.y <= hullMaxY;
    if (geom.entries.length > 0 && typeof reze.entities?.traceLine === "function" && liveEnt?.valid) {
      let bestEntry = geom.entries[0];
      let bestD = Infinity;
      for (const entry of geom.entries) {
        const ew = localToWorld(worldOrg, yaw, entry.outsidePt);
        const d = dist3D(player.origin, ew);
        if (d < bestD) {
          bestD = d;
          bestEntry = entry;
        }
      }
      const outsideW = localToWorld(worldOrg, yaw, bestEntry.outsidePt);
      const entryW = localToWorld(worldOrg, yaw, bestEntry.entryPt);
      if (underHull) {
        targetWorld = outsideW;
      } else {
        const traceZ = Math.max(player.origin.z + 18, entryW.z);
        const tr = reze.entities.traceLine(
          { x: player.origin.x, y: player.origin.y, z: traceZ },
          { x: entryW.x, y: entryW.y, z: traceZ },
          id,
          true
        );
        const blockedByHull = Boolean(tr && Number(tr.hitEnt) === Number(liveEnt.id) && Number(tr.fraction) < 0.85);
        const perpDist = Math.abs(
          (player.origin.x - outsideW.x) * (entryW.y - outsideW.y) -
            (player.origin.y - outsideW.y) * (entryW.x - outsideW.x)
        ) / Math.max(1, distXY(outsideW, entryW));
        const alignedOutside =
          (perpDist <= 28 && distXY(player.origin, outsideW) <= 56) ||
          (perpDist <= 28 && distXY(player.origin, entryW) <= distXY(outsideW, entryW) + 20);
        if (blockedByHull || (!alignedOutside && (belowFloor || perpDist > 48))) {
          targetWorld = outsideW;
        } else {
          targetWorld = entryW;
        }
      }
    }

    applyOverride(id, {
      aimPos: { x: targetWorld.x, y: targetWorld.y, z: targetWorld.z + 16 },
      moveGoal: targetWorld,
      fire: false,
      ttlSec: 0.45,
    });
  }

  function getLiveZombies() {
    const all = typeof reze.players?.all === "function" ? reze.players.all() : [];
    const zombies = [];
    for (const p of all) {
      if (p?.connected && p.alive && !p.hltv && p.origin && core.isZombie?.(p.id)) {
        zombies.push(p);
      }
    }
    return zombies;
  }

  function hasUnobstructedAccess(id, player, liveEnt, worldOrg, yaw, geom, deckWorldCenter) {
    if (typeof reze.entities?.traceLine !== "function" || !liveEnt?.valid) return true;
    const eye = {
      x: player.origin.x,
      y: player.origin.y,
      z: player.origin.z + (Number(player.viewOfs?.z) || 28),
    };
    const targets = [deckWorldCenter];
    for (const entry of geom.entries || []) {
      targets.push(localToWorld(worldOrg, yaw, entry.outsidePt));
      targets.push(localToWorld(worldOrg, yaw, entry.entryPt));
    }
    for (const pt of targets) {
      const tr = reze.entities.traceLine(eye, pt, id, true);
      if (!tr || (!tr.startSolid && !tr.allSolid && (Number(tr.hitEnt) === Number(liveEnt.id) || Number(tr.fraction) >= 0.9))) {
        return true;
      }
    }
    return false;
  }

  function tick1Hz(roundKey) {
    const prevBoardState = new Map(botBoardState);
    boardingBots.clear();
    botBoardState.clear();
    tactics.clearBotOverrideModes?.(["BOARD"]);
    if (!getConfig().hazards.vehicleBoarding || isMovementHeld()) {
      staging.onRoundStartPre();
      tactics.clearBotOverrideModes?.(["STAGE"]);
      clearStaleOverrides();
      return;
    }

    const graph =
      progression.getCausalGraph?.() ??
      (typeof reze.bsp?.getCausalGraph === "function" ? reze.bsp.getCausalGraph() : null);
    const vehicles = Array.isArray(graph?.vehicles)
      ? graph.vehicles.filter((v) => v?.isEscapeVehicle && v.safeDeckMins && v.safeDeckMaxs)
      : [];
    if (vehicles.length === 0) {
      staging.onRoundStartPre();
      tactics.clearBotOverrideModes?.(["STAGE"]);
      clearStaleOverrides();
      return;
    }

    const activeTarget = progression.getActiveTarget?.(roundKey) || null;
    const humanBots = [];
    const zombies = getLiveZombies();
    for (const id of reze.bots.list?.() || []) {
      const p = reze.players?.byId?.(id);
      if (!p?.connected || !p.alive || p.hltv || core.isZombie?.(id) || !p.origin) continue;
      if (typeof reze.bots.isBot === "function" && !reze.bots.isBot(id)) continue;
      humanBots.push({ id, player: p });
    }
    if (humanBots.length === 0) {
      staging.onRoundStartPre();
      tactics.clearBotOverrideModes?.(["STAGE"]);
      clearStaleOverrides();
      return;
    }

    let matchedStageVehicle = null;
    for (const v of vehicles) {
      const liveEnt = resolveLiveVehicle(v);
      if (isNonZeroVec(liveEnt?.origin) && !initialOrigins.has(v.bspIndex)) {
        initialOrigins.set(v.bspIndex, { ...liveEnt.origin });
      }
      const worldOrg = isNonZeroVec(liveEnt?.origin) ? liveEnt.origin : v.boardingOrigin;
      if (!worldOrg) continue;
      const yaw = Number(liveEnt?.angles?.y) || 0;

      const firstWpOrigin = Array.isArray(v.waypoints) && v.waypoints.length > 0 ? v.waypoints[0]?.origin : null;
      const initOrg = initialOrigins.get(v.bspIndex) || null;
      const vel = liveEnt?.velocity;
      const hasSpeed = Boolean(vel && Math.hypot(Number(vel.x) || 0, Number(vel.y) || 0, Number(vel.z) || 0) > 5);
      const atParkedSpot = Boolean(
        (v.boardingOrigin && dist3D(worldOrg, v.boardingOrigin) <= 24) ||
          (firstWpOrigin && dist3D(worldOrg, firstWpOrigin) <= 32) ||
          (initOrg && dist3D(worldOrg, initOrg) <= 24)
      );
      const movedFromPark = hasSpeed || (!atParkedSpot && dist3D(worldOrg, initOrg || firstWpOrigin || v.boardingOrigin) > 24);
      const activatorFired = Array.isArray(v.activators) && v.activators.some((act) => progression.isActivated?.(act));
      const targetCls = String(activeTarget?.classname || "").toLowerCase();
      const targetMatchesVehicle = Boolean(
        activeTarget &&
          !INTERACTIVE_BUTTON_CLASSNAMES.includes(targetCls) &&
          ((activeTarget.bspIndex > 0 && activeTarget.bspIndex === v.bspIndex) ||
            (v.targetname && activeTarget.targetname?.toLowerCase() === v.targetname.toLowerCase()))
      );
      if (targetMatchesVehicle) matchedStageVehicle = v;
      const isActive = activatorFired || movedFromPark || targetMatchesVehicle;
      const awayFromStagingPad = Boolean(
        activeTarget?.stagingWait &&
          activeTarget.origin &&
          targetMatchesVehicle &&
          distXY(worldOrg, activeTarget.origin) > 1200
      );

      const geom =
        !isActive || awayFromStagingPad
          ? geometryCache.get(v.bspIndex) || defaultVehicleGeometry(v)
          : probeVehicleGeometry(v, liveEnt, worldOrg, yaw);
      const deckWorldCenter = localToWorld(worldOrg, yaw, geom.cabinCenter);

      for (const { id, player } of humanBots) {
        const localBot = worldToLocal(worldOrg, yaw, player.origin);
        const onDeck =
          localBot.x >= geom.cabinMin.x - 16 &&
          localBot.x <= geom.cabinMax.x + 16 &&
          localBot.y >= geom.cabinMin.y - 16 &&
          localBot.y <= geom.cabinMax.y + 16 &&
          localBot.z >= geom.floorZ - 16 &&
          localBot.z <= geom.cabinMax.z + 24;
        const floorWorldZ = worldOrg.z + geom.floorZ;
        const canBoard =
          isActive &&
          !awayFromStagingPad &&
          distXY(player.origin, deckWorldCenter) <= VEHICLE_BOARD_RANGE_XY &&
          floorWorldZ <= player.origin.z + 88 &&
          floorWorldZ >= player.origin.z - 220 &&
          hasUnobstructedAccess(id, player, liveEnt, worldOrg, yaw, geom, deckWorldCenter);

        if (!onDeck && !canBoard) continue;
        boardingBots.add(id);
        tactics.setBotOverrideMode?.(id, "BOARD");
        const prev = prevBoardState.get(id);
        const state = {
          vehicle: v,
          liveEnt,
          geom,
          onDeck,
          settled: Boolean(onDeck && prev && prev.vehicle?.bspIndex === v.bspIndex && prev.settled),
        };
        botBoardState.set(id, state);
        steerBot(id, player, state, zombies);
      }
    }

    staging.tick1Hz(humanBots, boardingBots, activeTarget, vehicles, zombies, matchedStageVehicle);
    clearStaleOverrides();
  }

  function tick10Hz() {
    if (isMovementHeld()) {
      for (const id of [...activeOverrides]) applyOverride(id, null);
      return;
    }
    const zombies = getLiveZombies();
    for (const id of [...boardingBots]) {
      const player = reze.players?.byId?.(id);
      const state = botBoardState.get(id);
      if (!player?.connected || !player.alive || !player.origin || core.isZombie?.(id) || !state) {
        onBotCleared(id);
        continue;
      }
      steerBot(id, player, state, zombies);
    }
    staging.tick10Hz(boardingBots, zombies);
  }

  return {
    onRoundStartPre,
    onBotCleared,
    tick1Hz,
    tick10Hz,
    isBoarding: (id) => boardingBots.has(id),
    isStaging: (id) => staging.isStaging(id),
  };
}

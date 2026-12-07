import { clamp } from "../../core/utils.js";

const VEHICLE_BOARD_RANGE_XY = 950;
const DIRECT_STEER_RANGE_XY = 640;
const DIRECT_STEER_MAX_Z_DIFF = 88;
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
  const boardingBots = new Set();
  const stagingBots = new Set();
  const botBoardState = new Map();
  const botStageState = new Map();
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

  function clearStaleOverrides() {
    for (const id of [...activeOverrides]) {
      if (!boardingBots.has(id) && !stagingBots.has(id)) applyOverride(id, null);
    }
  }

  function onRoundStartPre() {
    vehicleCache.clear();
    geometryCache.clear();
    boardingBots.clear();
    stagingBots.clear();
    botBoardState.clear();
    botStageState.clear();
    for (const id of [...activeOverrides]) applyOverride(id, null);
  }

  function onBotCleared(id) {
    boardingBots.delete(id);
    stagingBots.delete(id);
    botBoardState.delete(id);
    botStageState.delete(id);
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

  function steerBot(id, player, state) {
    const liveEnt = state.liveEnt;
    const v = state.vehicle;
    const worldOrg = isNonZeroVec(liveEnt?.origin) ? liveEnt.origin : v.boardingOrigin;
    if (!worldOrg) return;
    const yaw = Number(liveEnt?.angles?.y) || 0;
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

    const seatWorld = localToWorld(worldOrg, yaw, computeSeatLocal(id, geom));
    const deckWorldCenter = localToWorld(worldOrg, yaw, geom.cabinCenter);

    if (typeof reze.bots.setCombatOverride !== "function") {
      if (!onDeck || Math.hypot(player.origin.x - deckWorldCenter.x, player.origin.y - deckWorldCenter.y) > 40) {
        reze.bots.setGoal?.(id, deckWorldCenter);
      }
      return;
    }

    if (onDeck) {
      applyOverride(id, {
        aimPos: { x: seatWorld.x, y: seatWorld.y, z: seatWorld.z + 18 },
        moveGoal: seatWorld,
        fire: false,
        ttlSec: 0.45,
      });
      return;
    }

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

  function hasCloseZombie(player, zombies, maxDist = 650) {
    const maxSq = maxDist * maxDist;
    for (const z of zombies) {
      const dx = z.origin.x - player.origin.x;
      const dy = z.origin.y - player.origin.y;
      const dz = z.origin.z - player.origin.z;
      if (dx * dx + dy * dy + dz * dz <= maxSq) return true;
    }
    return false;
  }

  function resolveIncomingDir(padOrigin, vehicles) {
    let bestPrev = null;
    let bestDistSq = Infinity;
    for (const v of vehicles) {
      const wps = Array.isArray(v?.waypoints) ? v.waypoints : [];
      for (let i = 1; i < wps.length; i++) {
        const wp = wps[i];
        const prev = wps[i - 1];
        if (!wp?.origin || !prev?.origin) continue;
        const dx = wp.origin.x - padOrigin.x;
        const dy = wp.origin.y - padOrigin.y;
        const dSq = dx * dx + dy * dy;
        if (dSq < bestDistSq) {
          bestDistSq = dSq;
          bestPrev = { wp: wp.origin, prev: prev.origin };
        }
      }
    }
    if (bestPrev && bestDistSq <= 64 * 64) {
      const vx = bestPrev.wp.x - bestPrev.prev.x;
      const vy = bestPrev.wp.y - bestPrev.prev.y;
      const len = Math.hypot(vx, vy);
      if (len > 1) return { x: vx / len, y: vy / len };
    }
    return { x: 0, y: 1 };
  }

  function resolveStagingSpot(id, padOrigin, vehicles) {
    const fwd = resolveIncomingDir(padOrigin, vehicles);
    const right = { x: fwd.y, y: -fwd.x };
    const slotOffset = ((id % 5) - 2) * 72;
    const dirs = [
      { ax: fwd.x * 360, ay: fwd.y * 360, px: right.x, py: right.y },
      { ax: right.x * 340, ay: right.y * 340, px: fwd.x, py: fwd.y },
      { ax: -right.x * 340, ay: -right.y * 340, px: fwd.x, py: fwd.y },
      { ax: 0, ay: -180, px: 1, py: 0 },
    ];
    for (const dir of dirs) {
      const cand = {
        x: padOrigin.x + dir.ax + dir.px * slotOffset,
        y: padOrigin.y + dir.ay + dir.py * slotOffset,
        z: padOrigin.z,
      };
      if (typeof reze.entities?.traceLine !== "function") return cand;
      const down = reze.entities.traceLine(
        { x: cand.x, y: cand.y, z: cand.z + 32 },
        { x: cand.x, y: cand.y, z: cand.z - 160 },
        id,
        true
      );
      if (!down || down.startSolid || Number(down.fraction) >= 0.99) continue;
      const landed = {
        x: cand.x,
        y: cand.y,
        z: cand.z + 32 - 192 * Number(down.fraction) + 36,
      };
      if (typeof reze.entities?.isHullVacant !== "function" || reze.entities.isHullVacant(landed, false, id)) {
        return landed;
      }
    }
    return null;
  }

  function steerStaging(id, player, state) {
    const spot = state.spot || player.origin;
    applyOverride(id, {
      aimPos: { x: state.lookTarget.x, y: state.lookTarget.y, z: player.origin.z + 16 },
      moveGoal: spot,
      fire: false,
      ttlSec: 0.45,
    });
  }

  function tick1Hz(roundKey) {
    boardingBots.clear();
    stagingBots.clear();
    botBoardState.clear();
    botStageState.clear();
    tactics.clearBotOverrideModes?.(["BOARD"]);
    if (!getConfig().hazards.vehicleBoarding || isMovementHeld()) {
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
      clearStaleOverrides();
      return;
    }

    for (const v of vehicles) {
      const liveEnt = resolveLiveVehicle(v);
      const worldOrg = isNonZeroVec(liveEnt?.origin) ? liveEnt.origin : v.boardingOrigin;
      if (!worldOrg) continue;
      const yaw = Number(liveEnt?.angles?.y) || 0;
      const geom = probeVehicleGeometry(v, liveEnt, worldOrg, yaw);
      const deckWorldCenter = localToWorld(worldOrg, yaw, geom.cabinCenter);

      const isActive =
        (Array.isArray(v.activators) && v.activators.some((act) => progression.isActivated?.(act))) ||
        dist3D(worldOrg, v.boardingOrigin) > 24 ||
        Boolean(
          activeTarget &&
            ((activeTarget.bspIndex > 0 && activeTarget.bspIndex === v.bspIndex) ||
              (v.targetname && activeTarget.targetname?.toLowerCase() === v.targetname.toLowerCase()))
        );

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
          distXY(player.origin, deckWorldCenter) <= VEHICLE_BOARD_RANGE_XY &&
          floorWorldZ <= player.origin.z + 88 &&
          floorWorldZ >= player.origin.z - 220;

        if (!onDeck && !canBoard) continue;
        boardingBots.add(id);
        tactics.setBotOverrideMode?.(id, "BOARD");
        const state = { vehicle: v, liveEnt, geom, onDeck };
        botBoardState.set(id, state);
        steerBot(id, player, state);
      }
    }

    if (activeTarget?.stagingWait && activeTarget.origin) {
      for (const { id, player } of humanBots) {
        if (boardingBots.has(id)) continue;
        const onStagingPad =
          distXY(player.origin, activeTarget.origin) <= 450 &&
          player.origin.z >= activeTarget.origin.z - 140;
        if (!onStagingPad) continue;
        const enemyId = Number(reze.bots.getState?.(id)?.enemy) || 0;
        if (enemyId > 0 || hasCloseZombie(player, zombies, 650)) continue;
        const spot = resolveStagingSpot(id, activeTarget.origin, vehicles) || { ...player.origin };
        stagingBots.add(id);
        const stageState = {
          spot,
          lookTarget: { ...activeTarget.origin },
          padOrigin: { ...activeTarget.origin },
        };
        botStageState.set(id, stageState);
        steerStaging(id, player, stageState);
      }
    }

    clearStaleOverrides();
  }

  function tick10Hz() {
    if (isMovementHeld()) {
      for (const id of [...activeOverrides]) applyOverride(id, null);
      return;
    }
    for (const id of [...boardingBots]) {
      const player = reze.players?.byId?.(id);
      const state = botBoardState.get(id);
      if (!player?.connected || !player.alive || !player.origin || core.isZombie?.(id) || !state) {
        onBotCleared(id);
        continue;
      }
      steerBot(id, player, state);
    }
    if (stagingBots.size > 0) {
      const zombies = getLiveZombies();
      for (const id of [...stagingBots]) {
        if (boardingBots.has(id)) {
          stagingBots.delete(id);
          botStageState.delete(id);
          continue;
        }
        const player = reze.players?.byId?.(id);
        const state = botStageState.get(id);
        const enemyId = Number(reze.bots.getState?.(id)?.enemy) || 0;
        if (
          !player?.connected ||
          !player.alive ||
          !player.origin ||
          core.isZombie?.(id) ||
          !state ||
          enemyId > 0 ||
          hasCloseZombie(player, zombies, 650)
        ) {
          stagingBots.delete(id);
          botStageState.delete(id);
          if (!boardingBots.has(id)) applyOverride(id, null);
          continue;
        }
        steerStaging(id, player, state);
      }
    }
  }

  return {
    onRoundStartPre,
    onBotCleared,
    tick1Hz,
    tick10Hz,
    isBoarding: (id) => boardingBots.has(id),
  };
}

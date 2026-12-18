function distXY(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function dist3D(a, b) {
  if (!a || !b) return Infinity;
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

export function findClosestVisibleZombie(reze, id, player, zombies, maxRange = 1500) {
  if (!Array.isArray(zombies) || zombies.length === 0) return null;
  const eye = {
    x: player.origin.x,
    y: player.origin.y,
    z: player.origin.z + (Number(player.viewOfs?.z) || 28),
  };
  const canTrace = typeof reze.entities?.traceLine === "function";
  let best = null;
  let bestD = maxRange;
  for (const z of zombies) {
    if (!z?.origin) continue;
    const d = dist3D(player.origin, z.origin);
    if (d > bestD) continue;
    if (canTrace) {
      const zTarget = { x: z.origin.x, y: z.origin.y, z: z.origin.z + 18 };
      const tr = reze.entities.traceLine(eye, zTarget, id, true);
      if (tr && (tr.startSolid || tr.allSolid || (Number(tr.hitEnt) !== Number(z.id) && Number(tr.fraction) < 0.92))) {
        continue;
      }
    }
    bestD = d;
    best = z;
  }
  return best;
}

export function createVehicleStaging({ reze, core, tactics, applyOverride }) {
  const stagingBots = new Set();
  const botStageState = new Map();

  function onRoundStartPre() {
    stagingBots.clear();
    botStageState.clear();
  }

  function onBotCleared(id) {
    stagingBots.delete(id);
    botStageState.delete(id);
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

  function resolveVehicleHalfExtents(vehicles, targetVehicle) {
    const v = targetVehicle || (Array.isArray(vehicles) ? vehicles[0] : null);
    const min = v?.mins;
    const max = v?.maxs;
    if (!min || !max) return { halfX: 220, halfY: 160 };
    return {
      halfX: Math.max(120, Math.abs(Number(min.x) || 0), Math.abs(Number(max.x) || 0)),
      halfY: Math.max(96, Math.abs(Number(min.y) || 0), Math.abs(Number(max.y) || 0)),
    };
  }

  function probePadFloorZ(padOrigin, id) {
    if (typeof reze.entities?.traceLine !== "function") return padOrigin.z - 84;
    const topZ = padOrigin.z + 32;
    const botZ = padOrigin.z - 220;
    const tr = reze.entities.traceLine(
      { x: padOrigin.x, y: padOrigin.y, z: topZ },
      { x: padOrigin.x, y: padOrigin.y, z: botZ },
      id,
      true
    );
    if (!tr || tr.startSolid || Number(tr.fraction) >= 0.99) return padOrigin.z - 84;
    return topZ - (topZ - botZ) * Number(tr.fraction);
  }

  function validatePadSpot(cand, padFloorZ, id) {
    if (typeof reze.entities?.traceLine !== "function") return cand;
    const topZ = Math.max(cand.z, padFloorZ) + 48;
    const botZ = padFloorZ - 140;
    const span = topZ - botZ;
    const down = reze.entities.traceLine(
      { x: cand.x, y: cand.y, z: topZ },
      { x: cand.x, y: cand.y, z: botZ },
      id,
      true
    );
    if (!down || down.startSolid || Number(down.fraction) >= 0.99) return null;
    const hitFloorZ = topZ - span * Number(down.fraction);
    if (Math.abs(hitFloorZ - padFloorZ) > 52) return null;
    const landed = { x: cand.x, y: cand.y, z: hitFloorZ + 36 };
    if (typeof reze.entities?.isHullVacant !== "function" || reze.entities.isHullVacant(landed, false, id)) {
      return landed;
    }
    return null;
  }

  function resolveStagingSpot(id, padOrigin, vehicles, targetVehicle) {
    const fwd = resolveIncomingDir(padOrigin, vehicles);
    const right = { x: fwd.y, y: -fwd.x };
    const { halfX, halfY } = resolveVehicleHalfExtents(vehicles, targetVehicle);
    const padFloorZ = probePadFloorZ(padOrigin, id);
    const slotOffset = ((id % 5) - 2) * 72;
    const sideOffset = ((id % 3) - 1) * 72;
    const dirs = [
      { ax: right.x * (halfY + 130), ay: right.y * (halfY + 130), px: fwd.x, py: fwd.y, off: slotOffset },
      { ax: -right.x * (halfY + 130), ay: -right.y * (halfY + 130), px: fwd.x, py: fwd.y, off: slotOffset },
      { ax: fwd.x * (halfX + 96), ay: fwd.y * (halfX + 96), px: right.x, py: right.y, off: slotOffset },
      { ax: -fwd.x * (halfX + 96), ay: -fwd.y * (halfX + 96), px: right.x, py: right.y, off: slotOffset },
      { ax: right.x * (halfY + 64), ay: right.y * (halfY + 64), px: fwd.x, py: fwd.y, off: sideOffset },
      { ax: -right.x * (halfY + 64), ay: -right.y * (halfY + 64), px: fwd.x, py: fwd.y, off: sideOffset },
    ];
    for (const dir of dirs) {
      const spot = validatePadSpot(
        {
          x: padOrigin.x + dir.ax + dir.px * dir.off,
          y: padOrigin.y + dir.ay + dir.py * dir.off,
          z: padOrigin.z,
        },
        padFloorZ,
        id
      );
      if (spot) return spot;
    }
    return null;
  }

  function resolveOnPadKiteSpot(id, player, state, nearZm) {
    if (!nearZm || Math.abs(nearZm.origin.z - player.origin.z) > 84 || distXY(player.origin, nearZm.origin) > 260) {
      return state.spot;
    }
    const dx = player.origin.x - nearZm.origin.x;
    const dy = player.origin.y - nearZm.origin.y;
    const len = Math.max(1, Math.hypot(dx, dy));
    const ux = dx / len;
    const uy = dy / len;
    const padFloorZ = probePadFloorZ(state.padOrigin, id);
    const away = {
      x: state.padOrigin.x + ux * 260,
      y: state.padOrigin.y + uy * 260,
      z: state.padOrigin.z,
    };
    return validatePadSpot(away, padFloorZ, id) || state.spot;
  }

  function steerStaging(id, player, state, zombies) {
    const visibleZm = findClosestVisibleZombie(reze, id, player, zombies);
    const moveGoal = resolveOnPadKiteSpot(id, player, state, visibleZm);
    if (visibleZm) {
      applyOverride(id, {
        aimPos: { x: visibleZm.origin.x, y: visibleZm.origin.y, z: visibleZm.origin.z + 18 },
        moveGoal,
        fire: true,
        ttlSec: 0.45,
      });
      return;
    }
    applyOverride(id, {
      aimPos: { x: state.lookTarget.x, y: state.lookTarget.y, z: player.origin.z + 16 },
      moveGoal,
      fire: false,
      ttlSec: 0.45,
    });
  }

  function tick1Hz(humanBots, boardingBots, activeTarget, vehicles, zombies, targetVehicle = null) {
    stagingBots.clear();
    tactics.clearBotOverrideModes?.(["STAGE"]);
    if (!activeTarget?.stagingWait || !activeTarget.origin) {
      botStageState.clear();
      return;
    }
    const validIds = new Set();
    for (const { id, player } of humanBots) {
      if (boardingBots.has(id)) {
        botStageState.delete(id);
        continue;
      }
      const onStagingPad =
        distXY(player.origin, activeTarget.origin) <= 560 &&
        player.origin.z >= activeTarget.origin.z - 140;
      if (!onStagingPad) {
        botStageState.delete(id);
        continue;
      }
      validIds.add(id);
      const prev = botStageState.get(id);
      const samePad =
        prev &&
        distXY(prev.padOrigin, activeTarget.origin) <= 32 &&
        (typeof reze.entities?.isHullVacant !== "function" || reze.entities.isHullVacant(prev.spot, false, id));
      const spot = samePad
        ? prev.spot
        : resolveStagingSpot(id, activeTarget.origin, vehicles, targetVehicle) || { ...player.origin };
      stagingBots.add(id);
      tactics.setBotOverrideMode?.(id, "STAGE");
      const stageState = {
        spot,
        lookTarget: { ...activeTarget.origin },
        padOrigin: { ...activeTarget.origin },
      };
      botStageState.set(id, stageState);
      steerStaging(id, player, stageState, zombies);
    }
    for (const id of [...botStageState.keys()]) {
      if (!validIds.has(id)) botStageState.delete(id);
    }
  }

  function tick10Hz(boardingBots, zombies) {
    for (const id of [...stagingBots]) {
      if (boardingBots.has(id)) {
        stagingBots.delete(id);
        botStageState.delete(id);
        continue;
      }
      const player = reze.players?.byId?.(id);
      const state = botStageState.get(id);
      if (!player?.connected || !player.alive || !player.origin || core.isZombie?.(id) || !state) {
        stagingBots.delete(id);
        botStageState.delete(id);
        if (!boardingBots.has(id)) applyOverride(id, null);
        continue;
      }
      steerStaging(id, player, state, zombies);
    }
  }

  return {
    onRoundStartPre,
    onBotCleared,
    tick1Hz,
    tick10Hz,
    isStaging: (id) => stagingBots.has(id),
  };
}

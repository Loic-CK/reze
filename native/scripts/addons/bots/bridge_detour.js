import { FL_DUCKING } from "../../core/constants.js";
import {
  distToBoxXY,
  hasVerticalPassageNodes,
  isOverheadBarrierForOrigin,
  isWalkableBridgeBounds,
  normalizeBreakableBox,
} from "./breakable_barrier.js";

export { isWalkableBridgeBounds };

const DETOUR_TIMEOUT_SEC = 12;
const BRIDGE_PROXIMITY_XY = 110;
const BRIDGE_EDGE_RELEASE_XY = 135;
const DOOR_PROXIMITY_XY = 130;
const DOOR_RELEASE_XY = 165;
const DEG2RAD = Math.PI / 180;
const LATERAL_PROBE_OFFSETS = [20, 44, 68, 96, 128];

function distXY(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function dist3D(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

function segmentIntersectsBoxXY(a, b, box, pad = 28) {
  const minX = box.minX - pad;
  const maxX = box.maxX + pad;
  const minY = box.minY - pad;
  const maxY = box.maxY + pad;
  let t0 = 0;
  let t1 = 1;
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const clip = (p, q) => {
    if (Math.abs(p) < 1e-6) return q >= 0;
    const r = q / p;
    if (p < 0) {
      if (r > t1) return false;
      if (r > t0) t0 = r;
    } else {
      if (r < t0) return false;
      if (r < t1) t1 = r;
    }
    return true;
  };
  return (
    clip(-dx, a.x - minX) &&
    clip(dx, maxX - a.x) &&
    clip(-dy, a.y - minY) &&
    clip(dy, maxY - a.y)
  );
}

function boxShifted(a, b) {
  if (!a || !b) return true;
  return ["minX", "maxX", "minY", "maxY", "minZ", "maxZ"].some((k) => Math.abs(a[k] - b[k]) > 8);
}

function boxCenter(b) {
  return { x: (b.minX + b.maxX) * 0.5, y: (b.minY + b.maxY) * 0.5, z: (b.minZ + b.maxZ) * 0.5 };
}

function aabbOverlaps(aMins, aMaxs, b) {
  if (!aMins || !aMaxs || !b) return false;
  return (
    Number(aMins.x) <= b.maxX + 8 &&
    Number(aMaxs.x) >= b.minX - 8 &&
    Number(aMins.y) <= b.maxY + 8 &&
    Number(aMaxs.y) >= b.minY - 8 &&
    Number(aMins.z) <= b.maxZ + 8 &&
    Number(aMaxs.z) >= b.minZ - 8
  );
}

export function createBridgeDetour({
  reze,
  progression,
  tactics,
  applySteeringOverride,
  hasSteeringOverride,
  isBarrierTargeted = () => false,
}) {
  const detourSessions = new Map();
  const duckedByDetour = new Set();
  let cachedBridges = null;
  let cachedDoors = null;
  let sawLiveBreakables = false;

  function setDuckState(id, shouldDuck) {
    const p = reze.players?.byId?.(id);
    if (!p?.connected || !p.alive || !p.origin) {
      duckedByDetour.delete(id);
      return;
    }
    const flags = Number(p.flags || 0);
    const isDucking = (flags & FL_DUCKING) !== 0;
    if (shouldDuck) {
      if (isDucking) return;
      const duckOrg = { x: p.origin.x, y: p.origin.y, z: p.origin.z - 18 };
      if (reze.entities?.isHullVacant?.(duckOrg, true, id) !== false) {
        p.flags = flags | FL_DUCKING;
        p.origin = duckOrg;
        duckedByDetour.add(id);
      }
      return;
    }
    if (!duckedByDetour.has(id)) return;
    const standOrg = { x: p.origin.x, y: p.origin.y, z: p.origin.z + 18 };
    if (reze.entities?.isHullVacant?.(standOrg, false, id) === false) return;
    duckedByDetour.delete(id);
    p.flags = flags & ~FL_DUCKING;
    p.origin = standOrg;
  }

  function restoreDuckedBot(id) {
    if (!duckedByDetour.has(id)) return;
    duckedByDetour.delete(id);
    const p = reze.players?.byId?.(id);
    if (!p?.connected || !p.alive) return;
    p.flags = Number(p.flags || 0) & ~FL_DUCKING;
    if (p.origin) {
      const standOrg = { x: p.origin.x, y: p.origin.y, z: p.origin.z + 18 };
      if (reze.entities?.isHullVacant?.(standOrg, false, id) !== false) {
        p.origin = standOrg;
      }
    }
  }

  function ensureBridges() {
    if (cachedBridges) return cachedBridges;
    cachedBridges = [];
    for (const e of progression.getEntities?.() || []) {
      if (String(e?.classname || "").toLowerCase() !== "func_breakable") continue;
      if (!(Number(e.health) > 0) || (Number(e.spawnflags) & 1) !== 0) continue;
      if (e.hasBrushBounds === false || !e.mins || !e.maxs) continue;
      if (!isWalkableBridgeBounds(e.mins, e.maxs)) continue;
      const box = normalizeBreakableBox(e);
      if (!box || hasVerticalPassageNodes(reze, box)) continue;
      cachedBridges.push({
        model: String(e.model || ""),
        bspIndex: Number(e.bspIndex) || 0,
        ...box,
        center: boxCenter(box),
        broken: false,
        ignored: false,
        seenLive: false,
        blockedNodes: new Set(),
      });
    }
    return cachedBridges;
  }

  function collectBlockedNodesForBox(box, zPadTop = 16) {
    const blocked = new Set();
    if (!reze.bots.hasGraph?.() || typeof reze.bots.nodeCount !== "function" || typeof reze.bots.getNodeOrigin !== "function") {
      return blocked;
    }
    const count = Number(reze.bots.nodeCount()) || 0;
    for (let i = 0; i < count; i += 1) {
      const org = reze.bots.getNodeOrigin(i);
      if (!org) continue;
      if (
        org.x >= box.minX - 24 &&
        org.x <= box.maxX + 24 &&
        org.y >= box.minY - 24 &&
        org.y <= box.maxY + 24 &&
        org.z >= box.minZ - 16 &&
        org.z <= box.maxZ + zPadTop
      ) {
        blocked.add(i);
      }
    }
    return blocked;
  }

  function markBridgeBroken(bridge) {
    if (!bridge || bridge.broken || bridge.ignored) return;
    bridge.broken = true;
    bridge.blockedNodes = collectBlockedNodesForBox(bridge, 96);
  }

  function ensureDoors() {
    if (cachedDoors) return cachedDoors;
    cachedDoors = [];
    const graphDoors = new Map();
    for (const d of progression.getCausalGraph?.()?.doors || []) {
      const mod = String(d?.model || "");
      if (mod) graphDoors.set(mod, d);
    }
    const breakableTargets = new Set();
    for (const e of progression.getEntities?.() || []) {
      if (String(e?.classname || "").toLowerCase() !== "func_breakable") continue;
      const t = String(e?.target || "").trim().toLowerCase();
      if (t) breakableTargets.add(t);
      for (const link of e?.outputs || []) {
        const lt = String(link?.target || "").trim().toLowerCase();
        if (lt) breakableTargets.add(lt);
      }
    }
    for (const e of progression.getEntities?.() || []) {
      const cls = String(e?.classname || "").toLowerCase();
      if (cls !== "func_door" && cls !== "func_door_rotating") continue;
      if ((Number(e.spawnflags) & 8) !== 0 || (Number(e.spawnflags) & (1 << 31)) !== 0) continue;
      if (e.hasBrushBounds === false || !e.mins || !e.maxs) continue;
      const restBox = normalizeBreakableBox(e);
      if (!restBox) continue;
      const model = String(e.model || "");
      const gd = model ? graphDoors.get(model) : null;
      const dmg = Number(e?.props?.dmg ?? e?.dmg ?? 0) || 0;
      const startOpen = Boolean(gd?.startOpen) || (Number(e.spawnflags) & 1) !== 0;
      const tn = String(e.targetname || "").trim().toLowerCase();
      const triggeredByBreakable = Boolean(
        (tn && breakableTargets.has(tn)) ||
        gd?.activators?.some((a) => String(a?.activatorClassname || "").toLowerCase() === "func_breakable")
      );
      cachedDoors.push({
        model, targetname: String(e.targetname || ""), restBox, dmg, startOpen,
        isTrapDoor: dmg > 0 || startOpen || triggeredByBreakable,
        entId: 0, box: null, center: null, hasMoved: false, blockedNodes: new Set(),
      });
    }
    return cachedDoors;
  }

  function reconcileDoors() {
    const doors = ensureDoors();
    if (typeof reze.entities?.findByClass !== "function") return [];
    const live = [
      ...(reze.entities.findByClass("func_door") || []),
      ...(reze.entities.findByClass("func_door_rotating") || []),
    ];
    const active = [];
    const seen = new Set();
    for (const ent of live) {
      if (!ent?.valid || Number(ent.solid ?? 1) === 0) continue;
      const box = normalizeBreakableBox(ent);
      if (!box || box.maxZ - box.minZ < 36) continue;
      const model = String(ent.model || "");
      const tn = String(ent.targetname || "").trim().toLowerCase();
      let desc =
        (model ? doors.find((d) => d.model === model) : null) ||
        (tn ? doors.find((d) => !seen.has(d) && d.targetname.toLowerCase() === tn && (!model || !d.model)) : null);
      if (!desc) {
        const dmg = Number(ent?.props?.dmg ?? ent?.dmg ?? 0) || 0;
        desc = {
          model, targetname: String(ent.targetname || ""), restBox: box, dmg,
          startOpen: false, isTrapDoor: dmg > 0, entId: 0, box: null, center: null,
          hasMoved: false, blockedNodes: new Set(),
        };
        doors.push(desc);
      }
      seen.add(desc);
      desc.entId = Number(ent.id) || 0;
      desc.hasMoved = boxShifted(box, desc.restBox);
      if (boxShifted(box, desc.box)) {
        desc.box = box;
        desc.center = boxCenter(box);
        desc.blockedNodes = collectBlockedNodesForBox(box, 16);
      }
      active.push(desc);
    }
    for (const d of doors) {
      if (seen.has(d)) continue;
      d.entId = 0; d.box = null; d.center = null; d.hasMoved = false; d.blockedNodes.clear();
    }
    return active;
  }

  function onBreakableKilled(ev) {
    const ent = ev?.entity;
    if (!ent) return;
    const model = String(ent.model || "");
    const targeted = Boolean(isBarrierTargeted(ent));
    const attackerId = Number(ev?.attacker?.id ?? 0);
    const attacker = attackerId > 0 ? reze.players?.byId?.(attackerId) : null;
    for (const b of ensureBridges()) {
      if ((model && b.model && b.model === model) || aabbOverlaps(ent.mins, ent.maxs, b)) {
        if (targeted || (attacker?.origin && isOverheadBarrierForOrigin(b, attacker.origin, []))) {
          b.ignored = true;
          continue;
        }
        markBridgeBroken(b);
      }
    }
  }

  function reconcileBridges() {
    const bridges = ensureBridges();
    if (bridges.length === 0 || typeof reze.entities?.findByClass !== "function") return [];
    const live = reze.entities.findByClass("func_breakable") || [];
    const aliveList = live.filter(
      (ent) => ent?.valid && Number(ent.health) > 0 && Number(ent.solid ?? 1) !== 0
    );
    if (aliveList.length > 0) sawLiveBreakables = true;
    if (sawLiveBreakables) {
      for (const b of bridges) {
        if (b.broken || b.ignored) continue;
        const foundAlive = aliveList.some(
          (ent) => (b.model && String(ent.model || "") === b.model) || aabbOverlaps(ent.mins, ent.maxs, b)
        );
        if (foundAlive) b.seenLive = true;
        else if (b.seenLive && !isBarrierTargeted({ model: b.model })) markBridgeBroken(b);
      }
    }
    return bridges.filter((b) => b.broken && !b.ignored);
  }

  function findSafeBypassNode(botOrigin, botNode, box, center, blockedNodes, objectiveOrigin, opts = {}) {
    if (
      !reze.bots.hasGraph?.() ||
      typeof reze.bots.nodeCount !== "function" ||
      typeof reze.bots.getNodeOrigin !== "function"
    ) {
      return null;
    }
    const {
      minDist = 220,
      maxZDelta = 140,
      pad = 28,
      minBoxDist = 0,
      checkCone = true,
      requireObjProgress = false,
    } = opts;
    const objNode =
      objectiveOrigin && typeof reze.bots.findNearestNode === "function"
        ? reze.bots.findNearestNode(objectiveOrigin, 256)
        : -1;
    const toObsX = center.x - botOrigin.x;
    const toObsY = center.y - botOrigin.y;
    const toObsLen = Math.hypot(toObsX, toObsY);
    const cosLimit = Math.cos(45 * DEG2RAD);
    const botObjDist = objectiveOrigin ? dist3D(botOrigin, objectiveOrigin) : Infinity;
    const count = Number(reze.bots.nodeCount()) || 0;

    let best = null;
    let bestScore = Infinity;
    for (let i = 0; i < count; i += 1) {
      if (blockedNodes.has(i)) continue;
      const org = reze.bots.getNodeOrigin(i);
      if (!org || Math.abs(org.z - botOrigin.z) > maxZDelta) continue;
      const dBot = distXY(botOrigin, org);
      if (dBot < minDist || dBot > 1200) continue;
      if (minBoxDist > 0 && distToBoxXY(org, box) < minBoxDist) continue;
      if (botNode >= 0 && typeof reze.bots.isNodeReachable === "function" && !reze.bots.isNodeReachable(botNode, i)) {
        continue;
      }
      if (segmentIntersectsBoxXY(botOrigin, org, box, pad)) continue;
      if (checkCone && toObsLen > 1e-3) {
        const dot = ((org.x - botOrigin.x) * toObsX + (org.y - botOrigin.y) * toObsY) / (dBot * toObsLen);
        if (dot > cosLimit) continue;
      }
      const reachesObj =
        objNode >= 0 && typeof reze.bots.isNodeReachable === "function" && reze.bots.isNodeReachable(i, objNode);
      const objDist = objectiveOrigin ? dist3D(org, objectiveOrigin) : dBot;
      if (requireObjProgress && objNode >= 0 && !reachesObj && objDist >= botObjDist) continue;
      const score = objDist + (reachesObj ? 0 : 500) - distXY(org, center) * 0.15;
      if (score < bestScore) {
        bestScore = score;
        best = { type: "graph", node: i, origin: { ...org } };
      }
    }
    return best;
  }

  function pathHitsBlockedBridge(id, state, bridge) {
    if (typeof reze.bots.getPathNode === "function" && bridge.blockedNodes.size > 0) {
      for (let off = 0; off < 9; off += 1) {
        const n = reze.bots.getPathNode(id, off);
        if (n < 0) break;
        if (bridge.blockedNodes.has(n)) return true;
      }
    }
    const o = state.origin;
    return (
      distToBoxXY(o, bridge) <= BRIDGE_PROXIMITY_XY &&
      o.z >= bridge.minZ - 24 &&
      o.z <= bridge.maxZ + 96
    );
  }

  function hasSolidFloor(pt, id) {
    if (typeof reze.entities?.traceLine !== "function") return true;
    const tr = reze.entities.traceLine(
      { x: pt.x, y: pt.y, z: pt.z + 8 },
      { x: pt.x, y: pt.y, z: pt.z - 96 },
      id,
      true
    );
    return !tr || (!tr.startSolid && !tr.allSolid && Number(tr.fraction) < 0.98);
  }

  function findProbeDoorBypass(id, botOrigin, door) {
    if (typeof reze.entities?.isHullVacant !== "function") return null;
    const dx = door.center.x - botOrigin.x;
    const dy = door.center.y - botOrigin.y;
    const axisX = Math.abs(dx) >= Math.abs(dy);
    const fx = axisX ? (dx >= 0 ? 1 : -1) : 0;
    const fy = axisX ? 0 : (dy >= 0 ? 1 : -1);
    const rx = fy;
    const ry = -fx;
    const halfX = (door.box.maxX - door.box.minX) * 0.5;
    const halfY = (door.box.maxY - door.box.minY) * 0.5;
    const projF = axisX ? halfX : halfY;
    const projR = axisX ? halfY : halfX;
    const entryT = -(projF + 44);
    const exitT = projF + 52;
    const traceLine = reze.entities?.traceLine;

    let crouchCand = null;
    for (const delta of LATERAL_PROBE_OFFSETS) {
      for (const side of [1, -1]) {
        const lat = side * (projR + delta);
        const mk = (t) => ({
          x: door.center.x + fx * t + rx * lat,
          y: door.center.y + fy * t + ry * lat,
          z: botOrigin.z,
        });
        const entryPt = mk(entryT);
        const midPt = mk(0);
        const exitPt = mk(exitT);
        if (traceLine) {
          const ap = traceLine(
            { x: botOrigin.x, y: botOrigin.y, z: botOrigin.z + 8 },
            { x: entryPt.x, y: entryPt.y, z: entryPt.z + 8 },
            id,
            true
          );
          if (ap && (ap.startSolid || ap.allSolid || Number(ap.fraction) < 0.92)) continue;
        }
        if (!hasSolidFloor(midPt, id) || !hasSolidFloor(exitPt, id)) continue;
        const spanPts = [entryPt, mk(entryT * 0.5), midPt, mk(exitT * 0.5), exitPt];
        if (spanPts.every((pt) => reze.entities.isHullVacant(pt, false, id))) {
          return { type: "probe", waypoints: [entryPt, midPt, exitPt], wpIndex: 0, needsDuck: false };
        }
        if (
          !crouchCand &&
          spanPts.every((pt) => reze.entities.isHullVacant({ x: pt.x, y: pt.y, z: pt.z - 18 }, true, id))
        ) {
          crouchCand = { type: "probe", waypoints: [entryPt, midPt, exitPt], wpIndex: 0, needsDuck: true };
        }
      }
    }
    return crouchCand;
  }

  function pathHitsBlockedDoor(id, state, door) {
    if (!door.isTrapDoor && !door.hasMoved && Number(state.stuckTime || 0) < 1.0) return false;
    const o = state.origin;
    if (o.z < door.box.minZ - 48 || o.z > door.box.maxZ + 48) return false;
    if (typeof reze.bots.getPathNode === "function") {
      let prev = o;
      for (let off = 0; off < 8; off += 1) {
        const n = reze.bots.getPathNode(id, off);
        if (n < 0) break;
        if (door.blockedNodes.has(n)) return true;
        const org = reze.bots.getNodeOrigin?.(n);
        if (org) {
          if (
            org.z >= door.box.minZ - 32 &&
            org.z <= door.box.maxZ + 32 &&
            segmentIntersectsBoxXY(prev, org, door.box, 16)
          ) {
            return true;
          }
          prev = org;
        }
      }
    }
    if (distToBoxXY(o, door.box) > DOOR_PROXIMITY_XY) return false;
    if (typeof reze.entities?.traceLine === "function") {
      const tr = reze.entities.traceLine(
        { x: o.x, y: o.y, z: o.z + 12 },
        { x: door.center.x, y: door.center.y, z: o.z + 12 },
        id,
        true
      );
      if (tr && !tr.startSolid && Number(tr.hitEnt) === door.entId) return true;
    }
    const p = reze.players?.byId?.(id);
    const v = p?.velocity;
    return Boolean(v && (v.x * (door.center.x - o.x) + v.y * (door.center.y - o.y)) > 0);
  }

  function clearBotDetour(id) {
    restoreDuckedBot(id);
    const hadDetour = detourSessions.delete(id);
    if (hadDetour) applySteeringOverride(id, null);
    if (tactics.getBotDiagnostic?.(id)?.mode === "DETOUR") {
      tactics.clearBotOverrideMode?.(id);
    }
  }

  function onRoundStartPre() {
    for (const id of [...duckedByDetour]) restoreDuckedBot(id);
    detourSessions.clear();
    cachedBridges = null;
    cachedDoors = null;
    sawLiveBreakables = false;
  }

  function finishDoorDetour(id, origin, hasGraph, roundKey) {
    clearBotDetour(id);
    if (hasGraph && typeof reze.bots.findNearestNode === "function") {
      const node = reze.bots.findNearestNode(origin, 256);
      if (node >= 0) reze.bots.setGoalNode?.(id, node);
    }
    if (roundKey) tactics.forceReassignBot?.(id, roundKey);
  }

  function isHeadingIntoObstacle(id, player, o, center, blockedNodes) {
    if (
      typeof reze.bots.getPathNode === "function" &&
      [0, 1, 2].some((off) => blockedNodes.has(reze.bots.getPathNode(id, off)))
    ) {
      return true;
    }
    const v = player.velocity;
    return Boolean(v && (v.x * (center.x - o.x) + v.y * (center.y - o.y)) > 0);
  }

  function tickBot1Hz(id, state, escapeOrigin, hasGraph, obstacles, now, roundKey = 0) {
    const brokenBridges = Array.isArray(obstacles) ? obstacles : (obstacles?.bridges || []);
    const blockedDoors = Array.isArray(obstacles) ? [] : (obstacles?.doors || []);
    if (brokenBridges.length === 0 && blockedDoors.length === 0) return false;

    const existing = detourSessions.get(id);
    if (existing) {
      const isDoor = existing.kind === "door";
      const doorAlive = !isDoor || blockedDoors.some((d) => d === existing.door && d.box);
      const targetPt =
        existing.bypass.type === "probe"
          ? existing.bypass.waypoints[existing.bypass.waypoints.length - 1]
          : existing.bypass.origin;
      const arrived = distXY(state.origin, targetPt) <= (isDoor ? 96 : 160);
      const far = distXY(state.origin, existing.center) > 900;
      if (!doorAlive || arrived || far || now - existing.startedAt > DETOUR_TIMEOUT_SEC) {
        if (isDoor) finishDoorDetour(id, state.origin, hasGraph, roundKey);
        else clearBotDetour(id);
      } else {
        tactics.setBotOverrideMode?.(id, "DETOUR");
        if (existing.bypass.type === "graph") reze.bots.setGoalNode?.(id, existing.bypass.node);
        return false;
      }
    }

    const botNode = hasGraph ? (reze.bots.findNearestNode?.(state.origin, 256) ?? -1) : -1;
    const door = blockedDoors.find((d) => pathHitsBlockedDoor(id, state, d));
    if (door) {
      const bypass =
        findSafeBypassNode(state.origin, botNode, door.box, door.center, door.blockedNodes, escapeOrigin, {
          minDist: 64,
          maxZDelta: 120,
          pad: 18,
          minBoxDist: 16,
          checkCone: false,
          requireObjProgress: true,
        }) || findProbeDoorBypass(id, state.origin, door);
      if (bypass) {
        detourSessions.set(id, { kind: "door", door, box: door.box, center: door.center, bypass, startedAt: now });
        tactics.setBotOverrideMode?.(id, "DETOUR");
        if (bypass.type === "graph") {
          if (typeof reze.bots.setGoalNode === "function") reze.bots.setGoalNode(id, bypass.node);
          else reze.bots.setGoal?.(id, bypass.origin);
        } else if (bypass.waypoints?.length > 0) {
          const wp = bypass.waypoints[0];
          applySteeringOverride(id, {
            aimPos: { x: wp.x, y: wp.y, z: state.origin.z + 12 },
            moveGoal: wp,
            fire: false,
            ttlSec: 0.4,
          });
        }
        return true;
      }
    }

    const bridge = brokenBridges.find((b) => pathHitsBlockedBridge(id, state, b));
    if (!bridge) return false;
    const bypass = findSafeBypassNode(
      state.origin,
      botNode,
      bridge,
      bridge.center,
      bridge.blockedNodes,
      escapeOrigin
    );
    if (!bypass) return false;
    detourSessions.set(id, { kind: "bridge", bridge, box: bridge, center: bridge.center, bypass, startedAt: now });
    tactics.setBotOverrideMode?.(id, "DETOUR");
    if (typeof reze.bots.setGoalNode === "function") reze.bots.setGoalNode(id, bypass.node);
    else reze.bots.setGoal?.(id, bypass.origin);
    return true;
  }

  function updateDetourDuck(id, player, targetPt, forceDuck) {
    if (typeof reze.entities?.isHullVacant !== "function" || !player.origin) return;
    const o = player.origin;
    const isDucking = (Number(player.flags || 0) & FL_DUCKING) !== 0;
    const standHere = { x: o.x, y: o.y, z: isDucking ? o.z + 18 : o.z };
    const standBlockedHere = !reze.entities.isHullVacant(standHere, false, id);
    let standBlockedAhead = false;
    if (targetPt) {
      const dx = targetPt.x - o.x;
      const dy = targetPt.y - o.y;
      const d = Math.hypot(dx, dy);
      if (d > 4) {
        const step = Math.min(28, d);
        const ahead = { x: standHere.x + (dx / d) * step, y: standHere.y + (dy / d) * step, z: standHere.z };
        standBlockedAhead = !reze.entities.isHullVacant(ahead, false, id);
      }
    }
    if (forceDuck || standBlockedHere || standBlockedAhead) setDuckState(id, true);
    else if (!standBlockedHere && !standBlockedAhead) setDuckState(id, false);
  }

  function tick10Hz(climbSessions, roundKey = 0) {
    const brokenBridges = ensureBridges().filter((b) => b.broken);
    const activeDoors = ensureDoors().filter((d) => d.box);
    if (brokenBridges.length === 0 && activeDoors.length === 0 && detourSessions.size === 0) return;

    for (const id of reze.bots.list?.() || []) {
      if (climbSessions.has(id)) continue;
      const curMode = tactics.getBotDiagnostic?.(id)?.mode;
      if (tactics.hasOverrideMode?.(id) && curMode !== "DETOUR") continue;
      const player = reze.players?.byId?.(id);
      const state = reze.bots.getState?.(id);
      if (!player?.connected || !player.alive || !state?.origin) continue;
      const o = state.origin;
      const detour = detourSessions.get(id);

      if (detour?.kind === "door" && detour.bypass.type === "probe") {
        const wps = detour.bypass.waypoints;
        for (let k = wps.length - 1; k >= detour.bypass.wpIndex; k -= 1) {
          if (distXY(o, wps[k]) <= 44) {
            detour.bypass.wpIndex = k + 1;
            break;
          }
        }
        if (detour.bypass.wpIndex >= wps.length) {
          finishDoorDetour(id, o, Boolean(reze.bots.hasGraph?.()), roundKey);
          continue;
        }
        const wp = wps[detour.bypass.wpIndex];
        const nearMid = detour.bypass.wpIndex === 1 || distXY(o, wps[1]) <= 96;
        updateDetourDuck(id, player, wp, detour.bypass.needsDuck && nearMid);
        applySteeringOverride(id, {
          aimPos: { x: wp.x, y: wp.y, z: o.z + 12 },
          moveGoal: wp,
          fire: false,
          ttlSec: 0.4,
        });
        continue;
      }

      if (detour?.kind === "door") updateDetourDuck(id, player, detour.bypass.origin, false);
      const nearObs =
        detour?.kind === "door"
          ? activeDoors.find(
              (d) => distToBoxXY(o, d.box) <= DOOR_PROXIMITY_XY && o.z >= d.box.minZ - 36 && o.z <= d.box.maxZ + 36
            )
          : brokenBridges.find(
              (b) => distToBoxXY(o, b) <= BRIDGE_PROXIMITY_XY && o.z >= b.minZ - 24 && o.z <= b.maxZ + 96
            );
      if (nearObs && detour && isHeadingIntoObstacle(id, player, o, nearObs.center, nearObs.blockedNodes)) {
        applySteeringOverride(id, {
          aimPos: detour.bypass.origin,
          moveGoal: detour.bypass.origin,
          fire: false,
          ttlSec: 0.4,
        });
        continue;
      }
      const releaseDist = detour?.kind === "door" ? DOOR_RELEASE_XY : BRIDGE_EDGE_RELEASE_XY;
      if (hasSteeringOverride(id) && (!detour || distToBoxXY(o, detour.box) > releaseDist)) {
        applySteeringOverride(id, null);
      }
    }
  }

  return {
    onRoundStartPre,
    clearBotDetour,
    onBreakableKilled,
    reconcileBridges,
    reconcileDoors,
    tickBot1Hz,
    tick10Hz,
  };
}

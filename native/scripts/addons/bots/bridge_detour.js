const DETOUR_TIMEOUT_SEC = 12;
const BRIDGE_PROXIMITY_XY = 110;
const BRIDGE_EDGE_RELEASE_XY = 135;
const DEG2RAD = Math.PI / 180;

export function isWalkableBridgeBounds(mins, maxs) {
  if (!mins || !maxs) return false;
  const dx = Number(maxs.x) - Number(mins.x);
  const dy = Number(maxs.y) - Number(mins.y);
  const dz = Number(maxs.z) - Number(mins.z);
  return dz > 0 && dz <= 32 && Math.max(dx, dy) >= 96 && Math.max(dx, dy) >= dz * 3;
}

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

function normalizeBox(e) {
  const mins = e.mins;
  const maxs = e.maxs;
  const base = e.origin && (e.origin.x !== 0 || e.origin.y !== 0 || e.origin.z !== 0)
    ? e.origin
    : { x: 0, y: 0, z: 0 };
  return {
    minX: Number(base.x) + Number(mins.x),
    maxX: Number(base.x) + Number(maxs.x),
    minY: Number(base.y) + Number(mins.y),
    maxY: Number(base.y) + Number(maxs.y),
    minZ: Number(base.z) + Number(mins.z),
    maxZ: Number(base.z) + Number(maxs.z),
  };
}

export function createBridgeDetour({
  reze,
  progression,
  tactics,
  applySteeringOverride,
  hasSteeringOverride,
}) {
  const detourSessions = new Map();
  let cachedBridges = null;
  let sawLiveBreakables = false;

  function ensureBridges() {
    if (cachedBridges) return cachedBridges;
    cachedBridges = [];
    for (const e of progression.getEntities?.() || []) {
      if (String(e?.classname || "").toLowerCase() !== "func_breakable") continue;
      if (!(Number(e.health) > 0) || (Number(e.spawnflags) & 1) !== 0) continue;
      if (e.hasBrushBounds === false || !e.mins || !e.maxs) continue;
      if (!isWalkableBridgeBounds(e.mins, e.maxs)) continue;
      const box = normalizeBox(e);
      cachedBridges.push({
        model: String(e.model || ""),
        bspIndex: Number(e.bspIndex) || 0,
        ...box,
        center: {
          x: (box.minX + box.maxX) * 0.5,
          y: (box.minY + box.maxY) * 0.5,
          z: (box.minZ + box.maxZ) * 0.5,
        },
        broken: false,
        seenLive: false,
        blockedNodes: new Set(),
      });
    }
    return cachedBridges;
  }

  function markBridgeBroken(bridge) {
    if (!bridge || bridge.broken) return;
    bridge.broken = true;
    bridge.blockedNodes.clear();
    if (!reze.bots.hasGraph?.() || typeof reze.bots.nodeCount !== "function" || typeof reze.bots.getNodeOrigin !== "function") {
      return;
    }
    const count = Number(reze.bots.nodeCount()) || 0;
    for (let i = 0; i < count; i += 1) {
      const org = reze.bots.getNodeOrigin(i);
      if (!org) continue;
      if (
        org.x >= bridge.minX - 24 &&
        org.x <= bridge.maxX + 24 &&
        org.y >= bridge.minY - 24 &&
        org.y <= bridge.maxY + 24 &&
        org.z >= bridge.minZ - 16 &&
        org.z <= bridge.maxZ + 96
      ) {
        bridge.blockedNodes.add(i);
      }
    }
  }

  function onBreakableKilled(ev) {
    const ent = ev?.entity;
    if (!ent) return;
    const model = String(ent.model || "");
    for (const b of ensureBridges()) {
      if ((model && b.model && b.model === model) || aabbOverlaps(ent.mins, ent.maxs, b)) {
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
        if (b.broken) continue;
        const foundAlive = aliveList.some(
          (ent) => (b.model && String(ent.model || "") === b.model) || aabbOverlaps(ent.mins, ent.maxs, b)
        );
        if (foundAlive) b.seenLive = true;
        else if (b.seenLive) markBridgeBroken(b);
      }
    }
    return bridges.filter((b) => b.broken);
  }

  function findSafeBypassNode(botOrigin, botNode, bridge, objectiveOrigin) {
    if (
      !reze.bots.hasGraph?.() ||
      typeof reze.bots.nodeCount !== "function" ||
      typeof reze.bots.getNodeOrigin !== "function"
    ) {
      return null;
    }
    const objNode =
      objectiveOrigin && typeof reze.bots.findNearestNode === "function"
        ? reze.bots.findNearestNode(objectiveOrigin, 256)
        : -1;
    const toBridgeX = bridge.center.x - botOrigin.x;
    const toBridgeY = bridge.center.y - botOrigin.y;
    const toBridgeLen = Math.hypot(toBridgeX, toBridgeY);
    const cosLimit = Math.cos(45 * DEG2RAD);
    const count = Number(reze.bots.nodeCount()) || 0;

    let best = null;
    let bestScore = Infinity;
    for (let i = 0; i < count; i += 1) {
      if (bridge.blockedNodes.has(i)) continue;
      const org = reze.bots.getNodeOrigin(i);
      if (!org || Math.abs(org.z - botOrigin.z) > 140) continue;
      const dBot = distXY(botOrigin, org);
      if (dBot < 220 || dBot > 1200) continue;
      if (botNode >= 0 && typeof reze.bots.isNodeReachable === "function" && !reze.bots.isNodeReachable(botNode, i)) {
        continue;
      }
      if (segmentIntersectsBoxXY(botOrigin, org, bridge, 28)) continue;
      if (toBridgeLen > 1e-3) {
        const dot = ((org.x - botOrigin.x) * toBridgeX + (org.y - botOrigin.y) * toBridgeY) / (dBot * toBridgeLen);
        if (dot > cosLimit) continue;
      }
      const objDist = objectiveOrigin ? dist3D(org, objectiveOrigin) : dBot;
      const reachesObj =
        objNode >= 0 && typeof reze.bots.isNodeReachable === "function" && reze.bots.isNodeReachable(i, objNode)
          ? 0
          : 500;
      const score = objDist + reachesObj - distXY(org, bridge.center) * 0.15;
      if (score < bestScore) {
        bestScore = score;
        best = { node: i, origin: { ...org } };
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

  function clearBotDetour(id) {
    detourSessions.delete(id);
    applySteeringOverride(id, null);
    if (tactics.getBotDiagnostic?.(id)?.mode === "DETOUR") {
      tactics.clearBotOverrideMode?.(id);
    }
  }

  function onRoundStartPre() {
    detourSessions.clear();
    cachedBridges = null;
    sawLiveBreakables = false;
  }

  function tickBot1Hz(id, state, escapeOrigin, hasGraph, brokenBridges, now) {
    if (brokenBridges.length === 0) return false;
    const existing = detourSessions.get(id);
    if (existing) {
      const arrived = distXY(state.origin, existing.bypass.origin) <= 160;
      const farFromBridge = distXY(state.origin, existing.bridge.center) > 900;
      if (arrived || farFromBridge || now - existing.startedAt > DETOUR_TIMEOUT_SEC) {
        clearBotDetour(id);
      } else {
        tactics.setBotOverrideMode?.(id, "DETOUR");
        reze.bots.setGoalNode?.(id, existing.bypass.node);
        return false;
      }
    }
    const bridge = brokenBridges.find((b) => pathHitsBlockedBridge(id, state, b));
    if (!bridge) return false;
    const botNode = hasGraph ? (reze.bots.findNearestNode?.(state.origin, 256) ?? -1) : -1;
    const bypass = findSafeBypassNode(state.origin, botNode, bridge, escapeOrigin);
    if (!bypass) return false;
    detourSessions.set(id, { bridge, bypass, startedAt: now });
    tactics.setBotOverrideMode?.(id, "DETOUR");
    if (typeof reze.bots.setGoalNode === "function") reze.bots.setGoalNode(id, bypass.node);
    else reze.bots.setGoal?.(id, bypass.origin);
    return true;
  }

  function tick10Hz(climbSessions) {
    const brokenBridges = ensureBridges().filter((b) => b.broken);
    if (brokenBridges.length === 0) return;
    for (const id of reze.bots.list?.() || []) {
      if (climbSessions.has(id)) continue;
      const curMode = tactics.getBotDiagnostic?.(id)?.mode;
      if (tactics.hasOverrideMode?.(id) && curMode !== "DETOUR") continue;
      const player = reze.players?.byId?.(id);
      const state = reze.bots.getState?.(id);
      if (!player?.connected || !player.alive || !state?.origin) continue;
      const o = state.origin;
      const detour = detourSessions.get(id);
      const nearBridge = brokenBridges.find(
        (b) => distToBoxXY(o, b) <= BRIDGE_PROXIMITY_XY && o.z >= b.minZ - 24 && o.z <= b.maxZ + 96
      );
      if (nearBridge && detour) {
        const headingGap =
          (typeof reze.bots.getPathNode === "function" &&
            [0, 1, 2].some((off) => nearBridge.blockedNodes.has(reze.bots.getPathNode(id, off)))) ||
          (() => {
            const v = player.velocity;
            const bdx = nearBridge.center.x - o.x;
            const bdy = nearBridge.center.y - o.y;
            return v && (v.x * bdx + v.y * bdy) > 0;
          })();
        if (headingGap) {
          applySteeringOverride(id, {
            aimPos: detour.bypass.origin,
            moveGoal: detour.bypass.origin,
            fire: false,
            ttlSec: 0.4,
          });
          continue;
        }
      }
      if (hasSteeringOverride(id) && (!detour || distToBoxXY(o, detour.bridge) > BRIDGE_EDGE_RELEASE_XY)) {
        applySteeringOverride(id, null);
      }
    }
  }

  return {
    onRoundStartPre,
    clearBotDetour,
    onBreakableKilled,
    reconcileBridges,
    tickBot1Hz,
    tick10Hz,
  };
}

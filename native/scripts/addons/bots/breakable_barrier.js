import { clamp } from "../../core/utils.js";

const SCAN_INTERVAL_SEC = 0.25;
const BREAK_STALL_TIMEOUT_SEC = 3.5;
const BREAK_MAX_DURATION_SEC = 8.0;
const BREAK_COOLDOWN_SEC = 5.0;
const CLOSE_ENEMY_YIELD_DIST = 240;
const PATH_PROBE_MAX_DIST = 280;
const FORWARD_PROBE_DIST = 160;
const WEAPON_KNIFE = 29;
const DEG2RAD = Math.PI / 180;
const PITCH_LIMIT_TAN = Math.tan(80 * DEG2RAD);
const UPWARD_OFFSETS = [
  [0, 0],
  [14, 14],
  [14, -14],
  [-14, 14],
  [-14, -14],
];

export function isWalkableBridgeBounds(mins, maxs) {
  if (!mins || !maxs) return false;
  const dx = Number(maxs.x) - Number(mins.x);
  const dy = Number(maxs.y) - Number(mins.y);
  const dz = Number(maxs.z) - Number(mins.z);
  return dz > 0 && dz <= 32 && Math.max(dx, dy) >= 96 && Math.max(dx, dy) >= dz * 3;
}

export function normalizeBreakableBox(ent) {
  if (!ent?.mins || !ent?.maxs) return null;
  const base = ent.origin && (ent.origin.x !== 0 || ent.origin.y !== 0 || ent.origin.z !== 0)
    ? ent.origin
    : { x: 0, y: 0, z: 0 };
  return {
    minX: Number(base.x) + Number(ent.mins.x),
    maxX: Number(base.x) + Number(ent.maxs.x),
    minY: Number(base.y) + Number(ent.mins.y),
    maxY: Number(base.y) + Number(ent.maxs.y),
    minZ: Number(base.z) + Number(ent.mins.z),
    maxZ: Number(base.z) + Number(ent.maxs.z),
  };
}

export function distToBoxXY(pt, box) {
  const dx = pt.x < box.minX ? box.minX - pt.x : pt.x > box.maxX ? pt.x - box.maxX : 0;
  const dy = pt.y < box.minY ? box.minY - pt.y : pt.y > box.maxY ? pt.y - box.maxY : 0;
  return Math.hypot(dx, dy);
}

export function hasVerticalPassageNodes(reze, box) {
  if (
    !box ||
    !reze?.bots?.hasGraph?.() ||
    typeof reze.bots.nodeCount !== "function" ||
    typeof reze.bots.getNodeOrigin !== "function"
  ) {
    return false;
  }
  const count = Number(reze.bots.nodeCount()) || 0;
  let hasBelow = false;
  let hasAbove = false;
  for (let i = 0; i < count; i += 1) {
    const org = reze.bots.getNodeOrigin(i);
    if (!org) continue;
    if (
      org.x < box.minX - 24 ||
      org.x > box.maxX + 24 ||
      org.y < box.minY - 24 ||
      org.y > box.maxY + 24
    ) {
      continue;
    }
    if (org.z >= box.minZ - 180 && org.z < box.minZ - 4) hasBelow = true;
    else if (org.z >= box.maxZ - 8 && org.z <= box.maxZ + 120) hasAbove = true;
    if (hasBelow && hasAbove) return true;
  }
  return false;
}

export function isOverheadBarrierForOrigin(box, origin, aliveHumans = []) {
  if (!box || !origin) return false;
  if (!(origin.z < box.minZ + 8)) return false;
  if (box.minZ - origin.z > 210) return false;
  if (distToBoxXY(origin, box) > 220) return false;
  for (const h of aliveHumans) {
    const o = h?.origin;
    if (!o) continue;
    if (o.z >= box.maxZ - 4 && o.z <= box.maxZ + 80 && distToBoxXY(o, box) <= 20) {
      return false;
    }
  }
  return true;
}

export function buildDefensiveTrapMap(entities) {
  const byModel = new Map();
  const byBsp = new Map();
  const byTargetname = new Map();
  const ents = Array.isArray(entities) ? entities : [];
  const nameIndex = new Map();
  for (const e of ents) {
    const tn = String(e?.targetname || "").trim().toLowerCase();
    if (!tn) continue;
    if (!nameIndex.has(tn)) nameIndex.set(tn, []);
    nameIndex.get(tn).push(e);
  }

  const collectTargets = (ent) => {
    const out = [];
    if (Array.isArray(ent?.outputs)) {
      for (const link of ent.outputs) {
        const t = String(link?.target || "").trim().toLowerCase();
        if (t) out.push(t);
      }
    }
    const direct = String(ent?.target || "").trim().toLowerCase();
    if (direct && !out.includes(direct)) out.push(direct);
    return out;
  };

  for (const e of ents) {
    if (String(e?.classname || "").toLowerCase() !== "func_breakable") continue;
    const seeds = collectTargets(e);
    if (seeds.length === 0) continue;

    const visited = new Set([e]);
    const queue = seeds.map((t) => ({ target: t, depth: 1 }));
    const doors = [];
    const seenDoor = new Set();

    while (queue.length > 0) {
      const { target, depth } = queue.shift();
      if (depth > 6) continue;
      for (const node of nameIndex.get(target) || []) {
        if (visited.has(node)) continue;
        visited.add(node);
        const cls = String(node?.classname || "").toLowerCase();
        if (cls === "func_door" || cls === "func_door_rotating" || cls === "func_wall_toggle") {
          const dmg = Number(node?.props?.dmg ?? node?.dmg ?? 0) || 0;
          const startOpen = (Number(node?.spawnflags) & 1) !== 0;
          if ((dmg > 0 || startOpen) && !seenDoor.has(node)) {
            seenDoor.add(node);
            const box = normalizeBreakableBox(node);
            doors.push({
              model: String(node?.model || ""),
              targetname: String(node?.targetname || ""),
              bspIndex: Number(node?.bspIndex) || 0,
              dmg,
              startOpen,
              box,
              center: box
                ? { x: (box.minX + box.maxX) * 0.5, y: (box.minY + box.maxY) * 0.5, z: (box.minZ + box.maxZ) * 0.5 }
                : node?.centroid || node?.origin || null,
            });
          }
        }
        if (depth < 6) {
          for (const nxt of collectTargets(node)) queue.push({ target: nxt, depth: depth + 1 });
        }
      }
    }

    if (doors.length === 0) continue;
    const mod = String(e?.model || "");
    if (mod) byModel.set(mod, doors);
    const bspIdx = Number(e?.bspIndex) || 0;
    if (bspIdx > 0) byBsp.set(bspIdx, doors);
    const tn = String(e?.targetname || "").trim().toLowerCase();
    if (tn) byTargetname.set(tn, doors);
  }

  return {
    getDoorsForEntity(ent) {
      if (!ent) return null;
      const mod = String(ent.model || "");
      if (mod && byModel.has(mod)) return byModel.get(mod);
      const bspIdx = Number(ent.bspIndex) || 0;
      if (bspIdx > 0 && byBsp.has(bspIdx)) return byBsp.get(bspIdx);
      const tn = String(ent.targetname || "").trim().toLowerCase();
      if (tn && byTargetname.has(tn)) return byTargetname.get(tn);
      return null;
    },
  };
}

function dist3D(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

function isShallowPitch(eye, pt) {
  const horiz = Math.hypot(pt.x - eye.x, pt.y - eye.y);
  const dz = Math.abs(pt.z - eye.z);
  return dz <= Math.max(1, horiz) * PITCH_LIMIT_TAN;
}

export function createBreakableBarrier({
  reze,
  core,
  progression,
  tactics,
  getConfig,
  applySteeringOverride,
  getActiveBossEnt = () => 0,
  getBreakableLimit = () => 500,
}) {
  const breakSessions = new Map();
  const cooldowns = new Map();
  let bspMetaByModel = null;
  let defensiveTrapLookup = null;
  let lastScanAt = -Infinity;
  let cachedEligible = [];

  function getTrapLookup() {
    if (!defensiveTrapLookup) {
      const entities =
        progression.getEntities?.() ??
        (typeof reze.bsp?.getEntities === "function" ? reze.bsp.getEntities() : []);
      defensiveTrapLookup = buildDefensiveTrapMap(entities);
    }
    return defensiveTrapLookup;
  }

  function ensureBspMeta() {
    if (bspMetaByModel) return bspMetaByModel;
    bspMetaByModel = new Map();
    const trapLookup = getTrapLookup();
    for (const e of progression.getEntities?.() || []) {
      if (String(e?.classname || "").toLowerCase() !== "func_breakable") continue;
      const model = String(e.model || "");
      const box = e.hasBrushBounds !== false ? normalizeBreakableBox(e) : null;
      const walkable = box ? isWalkableBridgeBounds(e.mins, e.maxs) : false;
      const info = {
        model,
        bspIndex: Number(e.bspIndex) || 0,
        triggerOnly: (Number(e.spawnflags) & 1) !== 0,
        isDefensiveTrap: Boolean(trapLookup.getDoorsForEntity(e)),
        health: Number(e.health) || 0,
        box,
        isWalkableBounds: walkable,
        isPassageHatch: Boolean(walkable && box && hasVerticalPassageNodes(reze, box)),
      };
      if (model) bspMetaByModel.set(model, info);
    }
    return bspMetaByModel;
  }

  function clearBotBreak(id) {
    if (!breakSessions.delete(id)) return;
    applySteeringOverride(id, null);
    if (tactics.getBotDiagnostic?.(id)?.mode === "BREAK") {
      tactics.clearBotOverrideMode?.(id);
    }
  }

  function onRoundStartPre() {
    for (const id of [...breakSessions.keys()]) clearBotBreak(id);
    cooldowns.clear();
    bspMetaByModel = null;
    defensiveTrapLookup = null;
    lastScanAt = -Infinity;
    cachedEligible = [];
  }

  function onBotCleared(id) {
    clearBotBreak(id);
    for (const key of cooldowns.keys()) {
      if (key.startsWith(`${id}:`)) cooldowns.delete(key);
    }
  }

  function onBreakableKilled(ev) {
    const entId = Number(ev?.entity?.id ?? 0);
    const model = String(ev?.entity?.model || "");
    for (const [id, sess] of [...breakSessions.entries()]) {
      if ((entId > 0 && sess.entId === entId) || (model && sess.model === model)) {
        clearBotBreak(id);
      }
    }
    lastScanAt = -Infinity;
  }

  function isTargetedEntity(ent) {
    if (!ent) return false;
    const entId = Number(ent.id ?? 0);
    const model = String(ent.model || "");
    for (const sess of breakSessions.values()) {
      if ((entId > 0 && sess.entId === entId) || (model && sess.model === model)) {
        return true;
      }
    }
    return false;
  }

  function hasCloseEnemy(origin, enemyId) {
    if (!(enemyId > 0)) return false;
    const ep = reze.players?.byId?.(enemyId);
    return Boolean(ep?.connected && ep.alive && ep.origin && dist3D(origin, ep.origin) <= CLOSE_ENEMY_YIELD_DIST);
  }

  function scanEligible(now, force = false) {
    if (!force && now - lastScanAt < SCAN_INTERVAL_SEC) return cachedEligible;
    lastScanAt = now;
    cachedEligible = [];
    if (typeof reze.entities?.findByClass !== "function") return cachedEligible;

    const metaMap = ensureBspMeta();
    if (metaMap.size === 0) return cachedEligible;
    const maxHp = Math.max(50, Number(getBreakableLimit()) || Number(getConfig?.().behavior?.breakableHealthLimit) || 500);
    const activeBossEnt = Number(getActiveBossEnt()) || 0;

    for (const ent of reze.entities.findByClass("func_breakable") || []) {
      const entId = Number(ent?.id ?? 0);
      if (!ent?.valid || entId <= 0 || entId === activeBossEnt) continue;
      if (Number(ent.solid ?? 1) === 0) continue;
      const hp = Number(ent.health) || 0;
      if (!(hp > 0) || hp > maxHp) continue;
      const model = String(ent.model || "");
      const meta = model ? metaMap.get(model) : null;
      if (meta?.triggerOnly || meta?.isDefensiveTrap || getTrapLookup().getDoorsForEntity(ent)) continue;
      const box = normalizeBreakableBox(ent) || meta?.box;
      if (!box) continue;
      const isWalkableBounds = meta
        ? meta.isWalkableBounds
        : isWalkableBridgeBounds(ent.mins, ent.maxs);
      cachedEligible.push({ ent, entId, model, box, meta, isWalkableBounds });
    }
    return cachedEligible;
  }

  function buildAimCandidates(eye, box, directHitPt) {
    const cx = (box.minX + box.maxX) * 0.5;
    const cy = (box.minY + box.maxY) * 0.5;
    const cz = (box.minZ + box.maxZ) * 0.5;
    const dx = box.maxX - box.minX;
    const dy = box.maxY - box.minY;
    const pts = [];
    if (directHitPt) pts.push({ x: directHitPt.x, y: directHitPt.y, z: directHitPt.z });
    pts.push(
      { x: cx, y: cy, z: cz },
      { x: clamp(eye.x, box.minX, box.maxX), y: clamp(eye.y, box.minY, box.maxY), z: clamp(eye.z, box.minZ, box.maxZ) },
      { x: box.minX + dx * 0.25, y: box.minY + dy * 0.25, z: cz },
      { x: box.minX + dx * 0.75, y: box.minY + dy * 0.75, z: cz },
      { x: box.minX + dx * 0.25, y: box.minY + dy * 0.75, z: cz },
      { x: box.minX + dx * 0.75, y: box.minY + dy * 0.25, z: cz },
      { x: box.minX + dx * 0.5, y: box.minY + dy * 0.25, z: cz },
      { x: box.minX + dx * 0.5, y: box.minY + dy * 0.75, z: cz },
      { x: box.minX + dx * 0.25, y: box.minY + dy * 0.5, z: cz },
      { x: box.minX + dx * 0.75, y: box.minY + dy * 0.5, z: cz }
    );
    return pts;
  }

  function findVerifiedAimPoint(id, eye, cand) {
    if (typeof reze.entities?.traceLine !== "function") return null;
    let fallbackPt = null;
    for (const pt of buildAimCandidates(eye, cand.item.box, cand.hitPt)) {
      const tr = reze.entities.traceLine(eye, pt, id, true);
      if (!tr || tr.startSolid || tr.allSolid) continue;
      if (Number(tr.hitEnt) !== cand.item.entId) continue;
      const hit = tr.endPos || pt;
      if (isShallowPitch(eye, hit)) return { x: hit.x, y: hit.y, z: hit.z };
      if (!fallbackPt) fallbackPt = { x: hit.x, y: hit.y, z: hit.z };
    }
    return fallbackPt;
  }

  function buildMoveGoal(isZombie, weaponId, origin, eye, aimPos, box) {
    if (isZombie || weaponId === WEAPON_KNIFE) {
      return dist3D(eye, aimPos) > 76 ? { x: aimPos.x, y: aimPos.y, z: origin.z } : null;
    }
    return distToBoxXY(origin, box) > 160 ? { x: aimPos.x, y: aimPos.y, z: origin.z } : null;
  }

  function collectPathPoints(id, origin, hasGraph) {
    const pts = [];
    if (!hasGraph || typeof reze.bots.getPathNode !== "function" || typeof reze.bots.getNodeOrigin !== "function") {
      return pts;
    }
    let accum = 0;
    let prev = origin;
    for (let off = 0; off < 4; off += 1) {
      const n = reze.bots.getPathNode(id, off);
      if (n < 0) break;
      const org = reze.bots.getNodeOrigin(n);
      if (!org) break;
      accum += dist3D(prev, org);
      pts.push(org);
      prev = org;
      if (accum >= PATH_PROBE_MAX_DIST) break;
    }
    return pts;
  }

  function findCandidateForBot(id, player, state, eligibleById, eligible, aliveHumans, escapeOrigin, hasGraph, now) {
    const origin = player.origin || state.origin;
    const eye = { x: origin.x, y: origin.y, z: origin.z + (Number(player.viewOfs?.z) || 18) };
    const candidates = new Map();
    const recordTrace = (tr) => {
      if (!tr || tr.startSolid || tr.allSolid) return;
      const hitId = Number(tr.hitEnt) || 0;
      const item = eligibleById.get(hitId);
      if (item && !candidates.has(hitId)) {
        candidates.set(hitId, { item, hitPt: tr.endPos || null });
      }
    };

    const traceLine = reze.entities?.traceLine;
    const traceHull = typeof reze.entities?.traceHull === "function" ? reze.entities.traceHull : null;
    const pathPts = collectPathPoints(id, origin, hasGraph);

    // 1. Path-segment probe along upcoming path nodes
    let prev = origin;
    for (const next of pathPts) {
      if (traceHull) recordTrace(traceHull(prev, next, 1, id, true));
      if (traceLine) {
        recordTrace(traceLine({ x: prev.x, y: prev.y, z: prev.z + 18 }, { x: next.x, y: next.y, z: next.z + 18 }, id, true));
        recordTrace(traceLine({ x: prev.x, y: prev.y, z: prev.z + 34 }, { x: next.x, y: next.y, z: next.z + 34 }, id, true));
      }
      prev = next;
    }

    // 2. Overhead stairwell probe
    const nextNodeZ = pathPts[0]?.z ?? -Infinity;
    const wantsClimbUp =
      nextNodeZ > origin.z + 12 ||
      Number(state.stuckTime || 0) >= 0.4 ||
      (pathPts.length === 0 && Boolean(escapeOrigin && escapeOrigin.z > origin.z + 36));
    if (wantsClimbUp) {
      if (traceLine) {
        for (const [ox, oy] of UPWARD_OFFSETS) {
          recordTrace(
            traceLine(
              { x: origin.x + ox, y: origin.y + oy, z: origin.z + 16 },
              { x: origin.x + ox, y: origin.y + oy, z: origin.z + 128 },
              id,
              true
            )
          );
        }
      }
      const fwdNode = pathPts[0] || null;
      const fwdDx = fwdNode ? fwdNode.x - origin.x : 0;
      const fwdDy = fwdNode ? fwdNode.y - origin.y : 0;
      const fwdLen = Math.hypot(fwdDx, fwdDy);
      for (const item of eligible) {
        if (candidates.has(item.entId) || !item.isWalkableBounds) continue;
        if (
          item.box.minZ >= origin.z - 4 &&
          item.box.minZ <= origin.z + 150 &&
          distToBoxXY(origin, item.box) <= 120
        ) {
          if (fwdLen > 8 && distToBoxXY(origin, item.box) > 24) {
            const cx = (item.box.minX + item.box.maxX) * 0.5;
            const cy = (item.box.minY + item.box.maxY) * 0.5;
            if ((cx - origin.x) * fwdDx + (cy - origin.y) * fwdDy < -16 * fwdLen) {
              continue;
            }
          }
          candidates.set(item.entId, { item, hitPt: null });
        }
      }
    }

    // 3. Stalled forward probe
    const dirTarget = pathPts[0] || escapeOrigin || null;
    if (Number(state.stuckTime || 0) >= 0.6) {
      let fx = 0;
      let fy = 0;
      if (dirTarget) {
        const dx = dirTarget.x - origin.x;
        const dy = dirTarget.y - origin.y;
        const d = Math.hypot(dx, dy);
        if (d > 8) {
          fx = dx / d;
          fy = dy / d;
        }
      } else if (player.velocity) {
        const v = Math.hypot(player.velocity.x || 0, player.velocity.y || 0);
        if (v > 10) {
          fx = (player.velocity.x || 0) / v;
          fy = (player.velocity.y || 0) / v;
        }
      }
      if ((fx !== 0 || fy !== 0) && traceLine) {
        const endEye = { x: eye.x + fx * FORWARD_PROBE_DIST, y: eye.y + fy * FORWARD_PROBE_DIST, z: eye.z };
        const endTorso = { x: origin.x + fx * FORWARD_PROBE_DIST, y: origin.y + fy * FORWARD_PROBE_DIST, z: origin.z };
        recordTrace(traceLine(eye, endEye, id, true));
        recordTrace(traceLine(origin, endTorso, id, true));
        if (traceHull) recordTrace(traceHull(origin, endTorso, 1, id, true));
      }
    }

    let best = null;
    let bestDist = Infinity;
    for (const cand of candidates.values()) {
      if ((cooldowns.get(`${id}:${cand.item.entId}`) ?? -Infinity) > now) continue;
      if (cand.item.isWalkableBounds) {
        const humanOnTop = aliveHumans.some(
          (h) =>
            h.origin &&
            h.origin.z >= cand.item.box.maxZ - 4 &&
            h.origin.z <= cand.item.box.maxZ + 80 &&
            distToBoxXY(h.origin, cand.item.box) <= 20
        );
        if (humanOnTop) continue;
        const allowed =
          Boolean(cand.item.meta?.isPassageHatch) ||
          isOverheadBarrierForOrigin(cand.item.box, origin, aliveHumans);
        if (!allowed) continue;
      }
      const aimPos = findVerifiedAimPoint(id, eye, cand);
      if (!aimPos) continue;
      const d = dist3D(eye, aimPos);
      if (d < bestDist) {
        bestDist = d;
        best = { item: cand.item, aimPos };
      }
    }
    return best;
  }

  function tick10Hz(roundKey) {
    const now = Number(reze.server?.gameTime) || 0;
    const allPlayers = typeof reze.players?.all === "function" ? reze.players.all() : [];
    const aliveHumans = allPlayers.filter(
      (p) => p?.connected && p.alive && !p.hltv && !core.isZombie?.(p.id) && p.origin
    );
    const activeBossEnt = Number(getActiveBossEnt()) || 0;

    // 1. Maintain or release active BREAK sessions
    for (const [id, sess] of [...breakSessions.entries()]) {
      const curMode = tactics.getBotDiagnostic?.(id)?.mode;
      const player = reze.players?.byId?.(id);
      const state = reze.bots.getState?.(id);
      const ent = reze.entities?.byId?.(sess.entId);
      const origin = player?.origin || state?.origin;

      if (
        curMode !== "BREAK" ||
        !player?.connected ||
        !player.alive ||
        !state?.alive ||
        !origin ||
        !ent?.valid ||
        Number(ent.id) === activeBossEnt ||
        Number(ent.solid ?? 1) === 0 ||
        !(Number(ent.health) > 0) ||
        hasCloseEnemy(origin, Number(state.enemy) || 0)
      ) {
        clearBotBreak(id);
        continue;
      }

      const hp = Number(ent.health) || 0;
      if (hp < sess.lastHp) {
        sess.lastHp = hp;
        sess.lastProgressAt = now;
      }
      if (now - sess.lastProgressAt >= BREAK_STALL_TIMEOUT_SEC || now - sess.startedAt >= BREAK_MAX_DURATION_SEC) {
        cooldowns.set(`${id}:${sess.entId}`, now + BREAK_COOLDOWN_SEC);
        clearBotBreak(id);
        continue;
      }

      const eye = { x: origin.x, y: origin.y, z: origin.z + (Number(player.viewOfs?.z) || 18) };
      const aimPos = findVerifiedAimPoint(id, eye, { item: sess.item, hitPt: sess.aimPos }) || sess.aimPos;
      sess.aimPos = aimPos;
      const weaponId = Number(player.activeWeaponId ?? state.weapon ?? 0);
      const moveGoal = buildMoveGoal(Boolean(core.isZombie?.(id)), weaponId, origin, eye, aimPos, sess.item.box);
      applySteeringOverride(id, {
        aimPos,
        ...(moveGoal ? { moveGoal } : {}),
        fire: true,
        ttlSec: 0.45,
      });
    }

    // 2. Periodically scan for new blocking barriers
    const eligible = scanEligible(now);
    if (eligible.length === 0) return;
    const eligibleById = new Map();
    for (const item of eligible) eligibleById.set(item.entId, item);

    const escapeOrigin = progression.getActiveTarget?.(roundKey)?.origin || null;
    const hasGraph = Boolean(reze.bots.hasGraph?.());

    for (const id of reze.bots.list?.() || []) {
      if (breakSessions.has(id) || tactics.hasOverrideMode?.(id)) continue;
      const player = reze.players?.byId?.(id);
      const state = reze.bots.getState?.(id);
      if (!player?.connected || !player.alive || player.hltv || !state?.alive) continue;
      if (typeof reze.bots.isBot === "function" && !reze.bots.isBot(id)) continue;
      const origin = player.origin || state.origin;
      if (!origin || hasCloseEnemy(origin, Number(state.enemy) || 0)) continue;

      const picked = findCandidateForBot(
        id,
        player,
        state,
        eligibleById,
        eligible,
        aliveHumans,
        escapeOrigin,
        hasGraph,
        now
      );
      if (!picked) continue;

      const eye = { x: origin.x, y: origin.y, z: origin.z + (Number(player.viewOfs?.z) || 18) };
      const weaponId = Number(player.activeWeaponId ?? state.weapon ?? 0);
      const moveGoal = buildMoveGoal(
        Boolean(core.isZombie?.(id)),
        weaponId,
        origin,
        eye,
        picked.aimPos,
        picked.item.box
      );
      breakSessions.set(id, {
        entId: picked.item.entId,
        model: picked.item.model,
        item: picked.item,
        aimPos: picked.aimPos,
        startedAt: now,
        lastProgressAt: now,
        lastHp: Number(picked.item.ent.health) || 0,
      });
      tactics.setBotOverrideMode?.(id, "BREAK");
      applySteeringOverride(id, {
        aimPos: picked.aimPos,
        ...(moveGoal ? { moveGoal } : {}),
        fire: true,
        ttlSec: 0.45,
      });
    }
  }

  return {
    onRoundStartPre,
    onBotCleared,
    onBreakableKilled,
    isTargetedEntity,
    hasSession: (id) => breakSessions.has(id),
    tick10Hz,
  };
}

import { PATROL_MODES, clamp, dist2d } from "./schema.js";

function closestPointOnPolyline(wps, p) {
  if (wps.length === 1) return { x: wps[0].x, y: wps[0].y };
  let best = { x: wps[0].x, y: wps[0].y };
  let bestD = Infinity;
  for (let i = 0; i < wps.length - 1; i++) {
    const a = wps[i];
    const b = wps[i + 1];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const lenSq = dx * dx + dy * dy;
    let t = lenSq > 1e-9 ? ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq : 0;
    t = clamp(t, 0, 1);
    const cx = a.x + dx * t;
    const cy = a.y + dy * t;
    const d = (p.x - cx) * (p.x - cx) + (p.y - cy) * (p.y - cy);
    if (d < bestD) {
      bestD = d;
      best = { x: cx, y: cy };
    }
  }
  return best;
}

export function computePatrolSteering(boss, entOrigin, target, now) {
  const wps = Array.isArray(boss.waypoints) ? boss.waypoints : [];
  const mode = PATROL_MODES.includes(boss.patrolMode) ? boss.patrolMode : "arena";
  const arenaRadius = Number.isFinite(Number(boss.arenaRadius)) ? Number(boss.arenaRadius) : 420;
  const origin = boss.origin || entOrigin || { x: 0, y: 0, z: 0 };
  const tgt = target && target.origin ? target.origin : null;

  const chase = (lx, ly) => ({
    goalX: tgt.x,
    goalY: tgt.y,
    leashCenterX: lx,
    leashCenterY: ly,
    leashRadius: arenaRadius,
    moving: true,
  });
  const march = (wp) => ({
    goalX: wp.x,
    goalY: wp.y,
    leashCenterX: wp.x,
    leashCenterY: wp.y,
    leashRadius: arenaRadius,
    moving: true,
  });
  const targetNearWp = (wp) => tgt && dist2d(entOrigin, tgt) <= arenaRadius && dist2d(wp, tgt) <= arenaRadius * 1.15;

  if (mode === "arena" || wps.length === 0) {
    if (tgt) return chase(origin.x, origin.y);
    return {
      goalX: origin.x,
      goalY: origin.y,
      leashCenterX: origin.x,
      leashCenterY: origin.y,
      leashRadius: arenaRadius,
      moving: false,
    };
  }

  if (mode === "patrol_loop") {
    boss.wpIndex = ((Math.trunc(Number(boss.wpIndex) || 0) % wps.length) + wps.length) % wps.length;
    if (dist2d(entOrigin, wps[boss.wpIndex]) <= 52) {
      boss.wpIndex = (boss.wpIndex + 1) % wps.length;
    }
    const wp = wps[boss.wpIndex];
    return targetNearWp(wp) ? chase(wp.x, wp.y) : march(wp);
  }

  if (mode === "patrol_pingpong") {
    if (wps.length === 1) {
      boss.wpIndex = 0;
      boss.wpDir = 1;
    } else {
      if (boss.wpDir !== 1 && boss.wpDir !== -1) boss.wpDir = 1;
      boss.wpIndex = clamp(Math.trunc(Number(boss.wpIndex) || 0), 0, wps.length - 1);
      if (dist2d(entOrigin, wps[boss.wpIndex]) <= 52) {
        if (boss.wpIndex === 0 && boss.wpDir === -1) boss.wpDir = 1;
        else if (boss.wpIndex === wps.length - 1 && boss.wpDir === 1) boss.wpDir = -1;
        boss.wpIndex = clamp(boss.wpIndex + boss.wpDir, 0, wps.length - 1);
      }
    }
    const wp = wps[boss.wpIndex];
    return targetNearWp(wp) ? chase(wp.x, wp.y) : march(wp);
  }

  let tIdx = clamp(Math.trunc(Number(boss.wpIndex) || 0), 0, wps.length - 1);
  if (tgt) {
    let bestD = Infinity;
    for (let i = 0; i < wps.length; i++) {
      const d = dist2d(wps[i], tgt);
      if (d < bestD) {
        bestD = d;
        tIdx = i;
      }
    }
  }
  boss.wpIndex = clamp(Math.trunc(Number(boss.wpIndex) || 0), 0, wps.length - 1);
  const bIdx0 = boss.wpIndex;
  const nextIdx = tIdx === bIdx0 ? bIdx0 : clamp(bIdx0 + (tIdx > bIdx0 ? 1 : -1), 0, wps.length - 1);
  // Arrival is tested against the waypoint we actually steer toward
  // (wps[nextIdx]) and advances the index on arrival; testing against
  // wps[boss.wpIndex] instead deadlocks push_corridor with the boss parked
  // at wps[nextIdx] while the index never advances.
  if (nextIdx !== bIdx0 && dist2d(entOrigin, wps[nextIdx]) <= 56) {
    boss.wpIndex = nextIdx;
  }
  const bIdx = boss.wpIndex;
  const leash = closestPointOnPolyline(wps, entOrigin || origin);

  if (tgt && dist2d(entOrigin, tgt) <= arenaRadius && Math.abs(tIdx - bIdx) <= 1) {
    return {
      goalX: tgt.x,
      goalY: tgt.y,
      leashCenterX: leash.x,
      leashCenterY: leash.y,
      leashRadius: arenaRadius,
      moving: true,
    };
  }
  const wp = wps[nextIdx];
  return {
    goalX: wp.x,
    goalY: wp.y,
    leashCenterX: leash.x,
    leashCenterY: leash.y,
    leashRadius: arenaRadius,
    moving: true,
  };
}

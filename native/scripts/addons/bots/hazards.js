import { FL_DUCKING, FL_ONGROUND } from "../../core/constants.js";
import { clamp } from "../../core/utils.js";
import {
  buildDefensiveTrapMap,
  distToBoxXY,
  hasVerticalPassageNodes,
  isOverheadBarrierForOrigin,
  isWalkableBridgeBounds,
  normalizeBreakableBox,
} from "./breakable_barrier.js";

const REROUTE_COOLDOWN_SEC = 3.0;
const UNSTUCK_COOLDOWN_SEC = 6.0;
const BOSS_FIRE_INTERVAL_SEC = 0.6;
const BOSS_ENGAGE_RANGE = 950;
const BOSS_MIN_DIST = 260;
const BOSS_MAX_DIST = 720;
const ZOMBIE_BOSS_THREAT_DIST = 550;
const LASER_DUCK_HOLD_SEC = 0.4;
const LEDGE_OFFSETS = [
  [36, 0],
  [-36, 0],
  [0, 36],
  [0, -36],
  [28, 28],
  [28, -28],
  [-28, 28],
  [-28, -28],
];

function isNearLedgeDrop(reze, player, id) {
  if (typeof reze.entities?.traceLine !== "function" || !player?.origin) return false;
  const o = player.origin;
  for (const [ox, oy] of LEDGE_OFFSETS) {
    const start = { x: o.x + ox, y: o.y + oy, z: o.z };
    const end = { x: o.x + ox, y: o.y + oy, z: o.z - 64 };
    const tr = reze.entities.traceLine(start, end, id, true);
    if (tr && !tr.startSolid && !tr.allSolid && Number(tr.fraction) >= 0.99) {
      return true;
    }
  }
  return false;
}

function dist3D(a, b) {
  if (!a || !b) return Infinity;
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

function isNonZeroVec(v) {
  return Boolean(v && (v.x !== 0 || v.y !== 0 || v.z !== 0));
}

function getLiveZombies(reze, core) {
  const all = typeof reze.players?.all === "function" ? reze.players.all() : [];
  return all.filter((p) => p?.connected && p.alive && !p.hltv && core.isZombie?.(p.id) && p.origin);
}

function nearestDist(origin, list) {
  let best = Infinity;
  for (const item of list) {
    const d = dist3D(origin, item.origin);
    if (d < best) best = d;
  }
  return best;
}

export function createHazards({
  reze,
  core,
  director,
  bosses,
  progression,
  tactics,
  isBoarding = () => false,
  isStaging = () => false,
  isBarrierTargeted = () => false,
  isMovementHeld,
  getConfig,
}) {
  const lastRerouteTime = new Map();
  const lastUnstuckTime = new Map();
  const lastBossFire = new Map();
  const duckedByHazards = new Map();
  const dodgedLasers = new Map();
  const bossMoveGoals = new Map();
  let bossEngaging = new Set();
  let activeBreakableBossLimit = 0;
  let activeScriptedBoss = null;
  let activeBossState = null;
  let ignoreEnemiesForBoss = false;
  let walkableBreakableBoxes = null;
  let defensiveTrapLookup = null;
  const nonWalkableBreakables = new Set();
  let recoveries = 0;

  function getTrapLookup() {
    if (!defensiveTrapLookup) {
      const entities =
        progression.getEntities?.() ??
        (typeof reze.bsp?.getEntities === "function" ? reze.bsp.getEntities() : []);
      defensiveTrapLookup = buildDefensiveTrapMap(entities);
    }
    return defensiveTrapLookup;
  }

  function isSafeDefensiveTrapTrigger(trapDoors, aliveHumans, zombies) {
    if (!Array.isArray(trapDoors) || trapDoors.length === 0 || zombies.length === 0) return false;
    for (const door of trapDoors) {
      const center = door?.center;
      if (!center) return false;
      for (const h of aliveHumans) {
        const nearDoor = door.box
          ? distToBoxXY(h.origin, door.box) <= 140 && h.origin.z <= door.box.maxZ + 80
          : dist3D(h.origin, center) <= 160;
        if (nearDoor) return false;
      }
      let nearZm = null;
      let nearZmDist = Infinity;
      for (const z of zombies) {
        const d = door.box ? distToBoxXY(z.origin, door.box) : dist3D(z.origin, center);
        if (d < nearZmDist) {
          nearZmDist = d;
          nearZm = z;
        }
      }
      if (!nearZm || nearZmDist > 700) return false;
      const dx = nearZm.origin.x - center.x;
      const dy = nearZm.origin.y - center.y;
      const len = Math.hypot(dx, dy);
      if (len <= 1) return false;
      const ux = dx / len;
      const uy = dy / len;
      for (const h of aliveHumans) {
        if ((h.origin.x - center.x) * ux + (h.origin.y - center.y) * uy >= -32) return false;
      }
    }
    return true;
  }

  function restoreDuckedBot(id) {
    if (!duckedByHazards.has(id)) return;
    duckedByHazards.delete(id);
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

  function clearBossLook(id) {
    if (!bossEngaging.has(id)) return;
    bossEngaging.delete(id);
    bossMoveGoals.delete(id);
    reze.bots.setCombatOverride?.(id, null);
    reze.bots.setLookAt?.(id, null);
  }

  function onRoundStartPre() {
    for (const id of [...duckedByHazards.keys()]) restoreDuckedBot(id);
    for (const id of [...bossEngaging]) clearBossLook(id);
    lastRerouteTime.clear();
    lastUnstuckTime.clear();
    lastBossFire.clear();
    dodgedLasers.clear();
    bossMoveGoals.clear();
    activeBreakableBossLimit = 0;
    activeScriptedBoss = null;
    activeBossState = null;
    ignoreEnemiesForBoss = false;
    walkableBreakableBoxes = null;
    defensiveTrapLookup = null;
    nonWalkableBreakables.clear();
  }

  function onBotCleared(id) {
    restoreDuckedBot(id);
    clearBossLook(id);
    lastRerouteTime.delete(id);
    lastUnstuckTime.delete(id);
    lastBossFire.delete(id);
    for (const key of [...dodgedLasers.keys()]) {
      if (key.startsWith(`${id}:`)) dodgedLasers.delete(key);
    }
  }

  function resolveActiveBoss(maxPlayers) {
    const activeList = typeof bosses?.getActiveBosses === "function" ? bosses.getActiveBosses() : [];
    const scripted = activeList.find(
      (b) => b && b.state === "active" && Number(b.entId) > maxPlayers && Number(b.curHp) > 0
    );
    if (scripted) {
      return {
        active: true,
        ent: Number(scripted.entId),
        name: String(scripted.preset?.name || scripted.presetKey || "Boss"),
        hp: Number(scripted.curHp),
        maxHp: Number(scripted.maxHp) || Number(scripted.curHp),
        scripted,
      };
    }
    const dirBoss = director.getBossState?.();
    if (dirBoss?.active && Number(dirBoss.ent) > maxPlayers) {
      return { ...dirBoss, scripted: bosses?.getBoss?.(dirBoss.ent) || null };
    }
    return null;
  }

  function resolveBossAimPos(boss, scripted = null) {
    const zOff = Math.max(36, Math.round((Number(scripted?.preset?.maxs?.z) || 72) * 0.5));
    const ent = reze.entities?.byId?.(boss.ent);
    if (ent?.valid && isNonZeroVec(ent.origin)) {
      return { x: ent.origin.x, y: ent.origin.y, z: ent.origin.z + zOff };
    }
    if (isNonZeroVec(scripted?.origin)) {
      return { x: scripted.origin.x, y: scripted.origin.y, z: scripted.origin.z + zOff };
    }
    const entities =
      progression.getEntities?.() ??
      (typeof reze.bsp?.getEntities === "function" ? reze.bsp.getEntities() : []);
    const tn = String(ent?.targetname || boss.name || "").trim().toLowerCase();
    const bspMatch = entities.find((e) => {
      const eTn = String(e?.targetname || "").trim().toLowerCase();
      return eTn.length > 0 && (eTn === tn || tn.includes(eTn));
    });
    const pos = bspMatch?.centroid || bspMatch?.origin;
    return pos ? { x: pos.x, y: pos.y, z: pos.z + 24 } : null;
  }

  function clampInsideArena(pt, arenaCenter, arenaRadius) {
    if (!(arenaRadius > 120) || !arenaCenter) return pt;
    const maxR = Math.max(64, arenaRadius - 80);
    const dx = pt.x - arenaCenter.x;
    const dy = pt.y - arenaCenter.y;
    const d = Math.hypot(dx, dy);
    if (d <= maxR || d <= 1e-3) return pt;
    const scale = maxR / d;
    return { x: arenaCenter.x + dx * scale, y: arenaCenter.y + dy * scale, z: pt.z };
  }

  function computeArenaKiteGoal(p, id, aimPos, arenaCenter, arenaRadius, now) {
    const orbitFlip = Math.floor(now / 6) % 2 === 0 ? 1 : -1;
    const dx = p.origin.x - aimPos.x;
    const dy = p.origin.y - aimPos.y;
    const len = Math.max(1, Math.hypot(dx, dy));
    const ux = dx / len;
    const uy = dy / len;
    const orbitSign = (id % 2 === 0 ? 1 : -1) * orbitFlip;
    const d = dist3D(p.origin, aimPos);
    let goal;
    if (d < BOSS_MIN_DIST) {
      goal = {
        x: aimPos.x + ux * 360 + -uy * orbitSign * 140,
        y: aimPos.y + uy * 360 + ux * orbitSign * 140,
        z: p.origin.z,
      };
    } else if (d > BOSS_MAX_DIST) {
      goal = { x: aimPos.x + ux * 420, y: aimPos.y + uy * 420, z: p.origin.z };
    } else {
      const orbitRadius = Math.min(440, arenaRadius > 140 ? arenaRadius - 96 : 440);
      goal = {
        x: aimPos.x + (ux * 0.7 + -uy * orbitSign * 0.7) * orbitRadius,
        y: aimPos.y + (uy * 0.7 + ux * orbitSign * 0.7) * orbitRadius,
        z: p.origin.z,
      };
    }
    return clampInsideArena(goal, arenaCenter, arenaRadius);
  }

  function tickBosses(zombies) {
    activeBreakableBossLimit = 0;
    activeScriptedBoss = null;
    activeBossState = null;
    ignoreEnemiesForBoss = false;
    const nextEngaging = new Set();
    const hasCombatOverride = typeof reze.bots.setCombatOverride === "function";

    const hazards = getConfig().hazards;
    const maxPlayers = Number(reze.server?.maxPlayers || 32);
    const boss = resolveActiveBoss(maxPlayers);

    if (hazards.bossCombat && !isMovementHeld() && boss) {
      const scripted = boss.scripted || null;
      const aimPos = resolveBossAimPos(boss, scripted);
      if (aimPos) {
        const arenaRadius = Number(scripted?.arenaRadius) || 0;
        const arenaCenter = isNonZeroVec(scripted?.origin) ? scripted.origin : aimPos;
        const engageRange = Math.max(BOSS_ENGAGE_RANGE, arenaRadius * 2.2 + 200);
        if (!scripted) {
          activeBreakableBossLimit = Math.max(2000, Math.round(Number(boss.maxHp || 0) + 1000));
        } else {
          activeScriptedBoss = { entId: boss.ent, aimPos, scripted };
        }
        activeBossState = { entId: boss.ent, name: boss.name, aimPos, scripted, arenaCenter, arenaRadius };

        const now = Number(reze.server?.gameTime) || 0;
        for (const id of reze.bots.list?.() || []) {
          if (isBoarding(id) || isStaging(id) || core.isZombie?.(id)) continue;
          const p = reze.players?.byId?.(id);
          if (!p?.connected || !p.alive || p.hltv || !p.origin) continue;
          if (typeof reze.bots.isBot === "function" && !reze.bots.isBot(id)) continue;

          const d = dist3D(p.origin, aimPos);
          if (d > engageRange || nearestDist(p.origin, zombies) <= BOSS_MIN_DIST) continue;

          const eye = {
            x: p.origin.x,
            y: p.origin.y,
            z: p.origin.z + (Number(p.viewOfs?.z) || 28),
          };
          const trace = reze.entities?.traceLine?.(eye, aimPos, id, true);
          if (
            trace &&
            (trace.startSolid ||
              trace.allSolid ||
              (trace.hitEnt !== boss.ent && Number(trace.fraction) < 0.85))
          ) {
            continue;
          }

          nextEngaging.add(id);
          tactics.setBotOverrideMode(id, "BOSS");
          const goal = computeArenaKiteGoal(p, id, aimPos, arenaCenter, arenaRadius, now);
          bossMoveGoals.set(id, goal);
          reze.bots.setLookAt?.(id, aimPos);
          if (hasCombatOverride) {
            reze.bots.setCombatOverride(id, { aimPos, moveGoal: goal, fire: true, ttlSec: 1.5 });
          } else {
            reze.bots.setGoal?.(id, goal);
          }
        }

        if (nextEngaging.size > 0) {
          const allPlayers = typeof reze.players?.all === "function" ? reze.players.all() : [];
          const aliveHumans = allPlayers.filter(
            (p) => p?.connected && p.alive && !p.hltv && !core.isZombie?.(p.id) && p.origin
          );
          const anyZombieThreat = zombies.some(
            (z) =>
              nearestDist(z.origin, aliveHumans) <= ZOMBIE_BOSS_THREAT_DIST ||
              (arenaRadius > 0 && Math.hypot(z.origin.x - arenaCenter.x, z.origin.y - arenaCenter.y) <= arenaRadius + 200)
          );
          ignoreEnemiesForBoss = !anyZombieThreat;
        }
      }
    }

    for (const id of bossEngaging) {
      if (!nextEngaging.has(id)) {
        bossMoveGoals.delete(id);
        reze.bots.setCombatOverride?.(id, null);
        reze.bots.setLookAt?.(id, null);
      }
    }
    bossEngaging = nextEngaging;
  }

  function tickBossFire() {
    const hazards = getConfig().hazards;
    if (!hazards.bossCombat || !activeBossState || isMovementHeld()) {
      return;
    }

    const now = Number(reze.server?.gameTime) || 0;
    const hasCombatOverride = typeof reze.bots.setCombatOverride === "function";
    if (hasCombatOverride) {
      let liveScripted = null;
      if (activeBossState.scripted) {
        liveScripted = bosses?.getBoss?.(activeBossState.entId) || null;
        if (!liveScripted || liveScripted.state === "dying") {
          activeBossState = null;
          activeScriptedBoss = null;
          return;
        }
      } else {
        const ent = reze.entities?.byId?.(activeBossState.entId);
        if (!ent?.valid || Number(ent.health) <= 0) {
          activeBossState = null;
          return;
        }
      }

      const liveAimPos =
        resolveBossAimPos(
          { ent: activeBossState.entId, name: liveScripted?.preset?.name || activeBossState.name || "" },
          liveScripted
        ) || activeBossState.aimPos;
      activeBossState.aimPos = liveAimPos;
      if (activeScriptedBoss) activeScriptedBoss.aimPos = liveAimPos;

      for (const id of bossEngaging) {
        const p = reze.players?.byId?.(id);
        if (!p?.connected || !p.alive || !p.origin) continue;
        const goal = computeArenaKiteGoal(
          p,
          id,
          liveAimPos,
          activeBossState.arenaCenter,
          activeBossState.arenaRadius,
          now
        );
        bossMoveGoals.set(id, goal);
        reze.bots.setLookAt?.(id, liveAimPos);
        reze.bots.setCombatOverride(id, { aimPos: liveAimPos, moveGoal: goal, fire: true, ttlSec: 1.5 });
      }
      return;
    }

    if (!activeScriptedBoss || !(hazards.bossBurstDamage > 0)) {
      return;
    }
    const liveScripted = bosses?.getBoss?.(activeScriptedBoss.entId);
    if (!liveScripted || liveScripted.state === "dying") {
      activeScriptedBoss = null;
      return;
    }
    const liveAimPos =
      resolveBossAimPos(
        { ent: activeScriptedBoss.entId, name: liveScripted.preset?.name || "" },
        liveScripted
      ) || activeScriptedBoss.aimPos;
    activeScriptedBoss.aimPos = liveAimPos;

    for (const id of bossEngaging) {
      reze.bots.setLookAt?.(id, liveAimPos);
      if (now - (lastBossFire.get(id) ?? -Infinity) < BOSS_FIRE_INTERVAL_SEC) continue;
      const state = reze.bots.getState?.(id);
      if (!state?.alive || state.weapon === 29 || state.clip === 0) continue;
      lastBossFire.set(id, now);
      bosses.damageBoss?.(activeScriptedBoss.entId, id, hazards.bossBurstDamage);
      reze.fx?.sparks?.(liveAimPos);
    }
  }

  function tickLasers() {
    const now = Number(reze.server?.gameTime) || 0;
    for (const [id, expire] of duckedByHazards.entries()) {
      if (now >= expire) restoreDuckedBot(id);
    }

    const hazards = getConfig().hazards;
    if (!hazards.laserDodge || isMovementHeld() || typeof reze.lasers?.list !== "function") return;

    const lasers = (reze.lasers.list() || []).filter((l) => l?.active && l.tag !== "editor_preview");
    const activeLaserIds = new Set(lasers.map((l) => Number(l.id) || 0));
    for (const key of [...dodgedLasers.keys()]) {
      if (!activeLaserIds.has(Number(key.slice(key.indexOf(":") + 1)) || 0)) dodgedLasers.delete(key);
    }
    if (lasers.length === 0) return;

    const bots = [];
    for (const id of reze.bots.list?.() || []) {
      if (isBoarding(id) || isStaging(id) || core.isZombie?.(id)) continue;
      const p = reze.players?.byId?.(id);
      if (!p?.connected || !p.alive || p.hltv || !p.origin) continue;
      if (typeof reze.bots.isBot === "function" && !reze.bots.isBot(id)) continue;
      bots.push({ id, player: p });
    }
    if (bots.length === 0) return;

    for (const l of lasers) {
      const vx = Number(l.velocity?.x) || 0;
      const vy = Number(l.velocity?.y) || 0;
      const speed = Math.hypot(vx, vy);
      if (speed < 10 || !l.curA || !l.curB) continue;
      const remTele = Math.max(0, (Number(l.telegraphSec) || 0) - (Number(l.elapsedSec) || 0));

      const dirX = vx / speed;
      const dirY = vy / speed;
      const abX = l.curB.x - l.curA.x;
      const abY = l.curB.y - l.curA.y;
      const abLenSq = abX * abX + abY * abY;
      if (abLenSq < 1) continue;

      for (const { id, player } of bots) {
        const o = player.origin;
        const t = clamp(((o.x - l.curA.x) * abX + (o.y - l.curA.y) * abY) / abLenSq, 0, 1);
        const cx = l.curA.x + abX * t;
        const cy = l.curA.y + abY * t;
        const beamZ = l.curA.z + (l.curB.z - l.curA.z) * t;
        const dx = o.x - cx;
        const dy = o.y - cy;
        const along = dx * dirX + dy * dirY;
        const totalDist = Math.hypot(dx, dy);
        if (along < -24 || along > speed * 0.45 || totalDist - Math.abs(along) > 48) continue;

        const tti = along / speed + remTele;
        if (tti < -0.05 || tti > 0.35) continue;

        const dodgeKey = `${id}:${l.id}`;
        let shouldDodge = dodgedLasers.get(dodgeKey);
        if (shouldDodge === undefined) {
          shouldDodge = Math.random() <= hazards.laserDodgeChance;
          dodgedLasers.set(dodgeKey, shouldDodge);
        }
        if (!shouldDodge) continue;

        const flags = Number(player.flags || 0);
        const isDucking = (flags & FL_DUCKING) !== 0;
        const floorZ = o.z - (isDucking ? 18 : 36);
        const relZ = beamZ - floorZ;

        if (relZ <= 34) {
          if ((flags & FL_ONGROUND) !== 0) {
            const vel = player.velocity || { x: 0, y: 0, z: 0 };
            player.velocity = { x: vel.x, y: vel.y, z: Math.max(Number(vel.z) || 0, 270) };
          }
        } else if (relZ >= 38 && !isDucking) {
          const duckOrg = { x: o.x, y: o.y, z: o.z - 18 };
          if (reze.entities?.isHullVacant?.(duckOrg, true, id) !== false) {
            player.flags = flags | FL_DUCKING;
            player.origin = duckOrg;
            duckedByHazards.set(id, now + LASER_DUCK_HOLD_SEC);
          }
        }
      }
    }
  }

  function getWalkableBreakableBoxes() {
    if (walkableBreakableBoxes) return walkableBreakableBoxes;
    walkableBreakableBoxes = new Map();
    const entities =
      progression.getEntities?.() ??
      (typeof reze.bsp?.getEntities === "function" ? reze.bsp.getEntities() : []);
    for (const e of entities) {
      if (String(e?.classname || "").toLowerCase() !== "func_breakable") continue;
      if (!(Number(e.health) > 0) || (Number(e.spawnflags) & 1) !== 0) continue;
      if (e.hasBrushBounds === false || !e.mins || !e.maxs) continue;
      if (!isWalkableBridgeBounds(e.mins, e.maxs)) continue;
      const box = normalizeBreakableBox(e);
      if (!box || hasVerticalPassageNodes(reze, box)) continue;
      const model = String(e.model || "");
      if (model) walkableBreakableBoxes.set(model, box);
    }
    return walkableBreakableBoxes;
  }

  function resolveBreakableBox(ent) {
    const model = String(ent?.model || "");
    const cached = model ? getWalkableBreakableBoxes().get(model) : null;
    return cached || normalizeBreakableBox(ent);
  }

  function isWalkableBreakableBridge(ent) {
    const model = String(ent?.model || "");
    if (model && getWalkableBreakableBoxes().has(model)) return true;
    const entId = Number(ent?.id) || 0;
    const cacheKey = entId > 0 ? `id:${entId}` : model ? `model:${model}` : "";
    if (cacheKey && nonWalkableBreakables.has(cacheKey)) return false;
    if (!isWalkableBridgeBounds(ent?.mins, ent?.maxs)) {
      if (cacheKey) nonWalkableBreakables.add(cacheKey);
      return false;
    }
    const box = normalizeBreakableBox(ent);
    if (box && hasVerticalPassageNodes(reze, box)) {
      if (cacheKey) nonWalkableBreakables.add(cacheKey);
      return false;
    }
    return true;
  }

  function onBreakableDamage(ev) {
    if (!ev || ev.cancelled || !ev.entity?.valid) return;
    const attackerId = Number(ev.attacker?.id ?? 0);
    if (
      attackerId <= 0 ||
      typeof reze.bots?.isBot !== "function" ||
      !reze.bots.isBot(attackerId) ||
      core.isZombie?.(attackerId)
    ) {
      return;
    }
    const maxPlayers = Number(reze.server?.maxPlayers || 32);
    const boss = resolveActiveBoss(maxPlayers);
    if (boss?.active && Number(boss.ent) === Number(ev.entity.id)) return;
    const trapDoors = getTrapLookup().getDoorsForEntity(ev.entity);
    if (trapDoors) {
      const allPlayers = typeof reze.players?.all === "function" ? reze.players.all() : [];
      const aliveHumans = allPlayers.filter(
        (p) => p?.connected && p.alive && !p.hltv && !core.isZombie?.(p.id) && p.origin
      );
      const zombies = allPlayers.filter(
        (p) => p?.connected && p.alive && !p.hltv && core.isZombie?.(p.id) && p.origin
      );
      if (!isSafeDefensiveTrapTrigger(trapDoors, aliveHumans, zombies)) {
        ev.cancel?.();
      }
      return;
    }
    if (isBarrierTargeted(ev.entity)) return;
    if (isWalkableBreakableBridge(ev.entity)) {
      const box = resolveBreakableBox(ev.entity);
      const attackerPlayer = reze.players?.byId?.(attackerId);
      if (box && attackerPlayer?.origin) {
        const allPlayers = typeof reze.players?.all === "function" ? reze.players.all() : [];
        const aliveHumans = allPlayers.filter(
          (p) => p?.connected && p.alive && !p.hltv && !core.isZombie?.(p.id) && p.origin
        );
        if (isOverheadBarrierForOrigin(box, attackerPlayer.origin, aliveHumans)) {
          return;
        }
      }
      ev.cancel?.();
    }
  }

  function tickStuckRecovery(roundKey) {
    const hazards = getConfig().hazards;
    if (!hazards.stuckRecovery || isMovementHeld()) return;

    const now = Number(reze.server?.gameTime) || 0;
    for (const id of reze.bots.list?.() || []) {
      const state = reze.bots.getState?.(id);
      if (!state?.alive || state.moving === false) continue;
      if ((Number(state.enemy) || 0) > 0) continue;

      const isZombie = Boolean(core.isZombie?.(id));
      const diag = tactics.getBotDiagnostic(id);
      if (
        diag.mode === "CLIMB" ||
        diag.mode === "BOSS" ||
        diag.mode === "WATER" ||
        diag.mode === "BYPASS" ||
        diag.mode === "BREAK" ||
        diag.mode === "BEAM" ||
        diag.mode === "DETOUR"
      ) {
        continue;
      }
      if (!isZombie && (diag.mode === "DEFEND" || diag.mode === "BOARD" || diag.mode === "STAGE")) continue;

      const stuckTime = Number(state.stuckTime) || 0;
      if (stuckTime >= hazards.stuckUnstuckSec) {
        if (now - (lastUnstuckTime.get(id) ?? -Infinity) < UNSTUCK_COOLDOWN_SEC) continue;
        lastUnstuckTime.set(id, now);
        const moved = Boolean(
          typeof director.unstuckPlayer === "function"
            ? director.unstuckPlayer(id)
            : reze.players?.byId?.(id)?.unstuck?.()
        );
        if (moved) recoveries += 1;
        if (!isZombie) tactics.forceReassignBot(id, roundKey);
        continue;
      }

      if (stuckTime >= hazards.stuckRerouteSec) {
        if (now - (lastRerouteTime.get(id) ?? -Infinity) < REROUTE_COOLDOWN_SEC) continue;
        lastRerouteTime.set(id, now);
        recoveries += 1;

        if (!isZombie) {
          tactics.forceReassignBot(id, roundKey);
        } else if (
          state.origin &&
          typeof reze.bots.hasGraph === "function" &&
          reze.bots.hasGraph()
        ) {
          const node = reze.bots.findNearestNode?.(state.origin, 256) ?? -1;
          if (node >= 0) reze.bots.setGoalNode?.(id, node);
        }

        const p = reze.players?.byId?.(id);
        if (p && (Number(p.flags || 0) & FL_ONGROUND) !== 0 && !isNearLedgeDrop(reze, p, id)) {
          const vel = p.velocity || { x: 0, y: 0, z: 0 };
          p.velocity = { x: vel.x, y: vel.y, z: Math.max(Number(vel.z) || 0, 220) };
        }
      }
    }
  }

  function tick1Hz(roundKey) {
    tactics.clearBotOverrideModes(["BOSS"]);
    const zombies = getLiveZombies(reze, core);
    tickBosses(zombies);
  }

  function tick10Hz() {
    tickLasers();
    tickBossFire();
  }

  return {
    onRoundStartPre,
    onBotCleared,
    onBreakableDamage,
    tick1Hz,
    tick10Hz,
    tickStuckRecovery,
    getBreakableBossLimit: () => activeBreakableBossLimit,
    getActiveBossEnt: () => activeBossState?.entId ?? 0,
    shouldIgnoreEnemies: () => ignoreEnemiesForBoss,
    getRecoveryCount: () => recoveries,
  };
}

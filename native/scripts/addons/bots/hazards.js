import { FL_DUCKING, FL_ONGROUND } from "../../core/constants.js";
import { clamp } from "../../core/utils.js";

const REROUTE_COOLDOWN_SEC = 3.0;
const UNSTUCK_COOLDOWN_SEC = 6.0;
const BOSS_FIRE_INTERVAL_SEC = 0.6;
const BOSS_ENGAGE_RANGE = 950;
const BOSS_MIN_DIST = 260;
const BOSS_MAX_DIST = 720;
const VEHICLE_BOARD_RANGE = 700;
const LASER_DUCK_HOLD_SEC = 0.4;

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
  isMovementHeld,
  getConfig,
}) {
  const lastRerouteTime = new Map();
  const lastUnstuckTime = new Map();
  const lastBossFire = new Map();
  const vehicleCache = new Map();
  const boardingBots = new Set();
  const duckedByHazards = new Map();
  const dodgedLasers = new Map();
  let bossEngaging = new Set();
  let activeBreakableBossLimit = 0;
  let activeScriptedBoss = null;
  let recoveries = 0;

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
    reze.bots.setLookAt?.(id, null);
  }

  function onRoundStartPre() {
    for (const id of [...duckedByHazards.keys()]) restoreDuckedBot(id);
    for (const id of [...bossEngaging]) clearBossLook(id);
    lastRerouteTime.clear();
    lastUnstuckTime.clear();
    lastBossFire.clear();
    vehicleCache.clear();
    boardingBots.clear();
    dodgedLasers.clear();
    activeBreakableBossLimit = 0;
    activeScriptedBoss = null;
  }

  function onBotCleared(id) {
    restoreDuckedBot(id);
    clearBossLook(id);
    lastRerouteTime.delete(id);
    lastUnstuckTime.delete(id);
    lastBossFire.delete(id);
    boardingBots.delete(id);
  }

  function resolveLiveVehicle(v) {
    const cached = vehicleCache.get(v.bspIndex);
    if (cached?.valid) return cached;
    if (typeof reze.entities?.findByClass !== "function" || !v.classname) return null;
    const list = reze.entities.findByClass(v.classname);
    const match = list.find((ent) =>
      ent?.valid &&
      ((v.targetname && String(ent.targetname || "").toLowerCase() === v.targetname.toLowerCase()) ||
        (v.model && ent.model === v.model))
    ) || null;
    if (match) vehicleCache.set(v.bspIndex, match);
    return match;
  }

  function tickVehicles(roundKey, zombies) {
    boardingBots.clear();
    if (!getConfig().hazards.vehicleBoarding || isMovementHeld()) return;

    const graph = typeof reze.bsp?.getCausalGraph === "function" ? reze.bsp.getCausalGraph() : null;
    const vehicles = Array.isArray(graph?.vehicles)
      ? graph.vehicles.filter((v) => v?.isEscapeVehicle && v.safeDeckMins && v.safeDeckMaxs)
      : [];
    if (vehicles.length === 0) return;

    const activeTarget = progression.getActiveTarget(roundKey);
    const humanBots = [];
    for (const id of reze.bots.list?.() || []) {
      const p = reze.players?.byId?.(id);
      if (!p?.connected || !p.alive || p.hltv || core.isZombie?.(id) || !p.origin) continue;
      if (typeof reze.bots.isBot === "function" && !reze.bots.isBot(id)) continue;
      humanBots.push({ id, player: p });
    }
    if (humanBots.length === 0) return;

    for (const v of vehicles) {
      const liveEnt = resolveLiveVehicle(v);
      const worldOrg = isNonZeroVec(liveEnt?.origin) ? liveEnt.origin : v.boardingOrigin;
      if (!worldOrg) continue;

      const deckMin = {
        x: worldOrg.x + Number(v.safeDeckMins.x),
        y: worldOrg.y + Number(v.safeDeckMins.y),
        z: worldOrg.z + Number(v.safeDeckMins.z),
      };
      const deckMax = {
        x: worldOrg.x + Number(v.safeDeckMaxs.x),
        y: worldOrg.y + Number(v.safeDeckMaxs.y),
        z: worldOrg.z + Number(v.safeDeckMaxs.z),
      };
      const deckCenter = {
        x: (deckMin.x + deckMax.x) * 0.5,
        y: (deckMin.y + deckMax.y) * 0.5,
        z: deckMin.z + 18,
      };

      const isActive =
        (Array.isArray(v.activators) && v.activators.some((act) => progression.isActivated(act))) ||
        dist3D(worldOrg, v.boardingOrigin) > 24 ||
        Boolean(
          activeTarget &&
          ((activeTarget.bspIndex > 0 && activeTarget.bspIndex === v.bspIndex) ||
            (v.targetname && activeTarget.targetname?.toLowerCase() === v.targetname.toLowerCase()))
        );

      for (const { id, player } of humanBots) {
        const o = player.origin;
        const onDeck =
          o.x >= deckMin.x && o.x <= deckMax.x &&
          o.y >= deckMin.y && o.y <= deckMax.y &&
          o.z >= deckMin.z - 12 && o.z <= deckMax.z + 12;

        if (onDeck) {
          boardingBots.add(id);
          tactics.setBotOverrideMode(id, "BOARD");
          if (Math.hypot(o.x - deckCenter.x, o.y - deckCenter.y) > 40) {
            reze.bots.setGoal?.(id, deckCenter);
          }
          continue;
        }

        if (isActive && dist3D(o, deckCenter) <= VEHICLE_BOARD_RANGE && nearestDist(o, zombies) > 180) {
          boardingBots.add(id);
          tactics.setBotOverrideMode(id, "BOARD");
          reze.bots.setGoal?.(id, deckCenter);
        }
      }
    }
  }

  function resolveBossAimPos(boss) {
    const ent = reze.entities?.byId?.(boss.ent);
    if (ent?.valid && isNonZeroVec(ent.origin)) {
      return { x: ent.origin.x, y: ent.origin.y, z: ent.origin.z + 36 };
    }
    const entities = typeof reze.bsp?.getEntities === "function" ? reze.bsp.getEntities() : [];
    const tn = String(ent?.targetname || boss.name || "").trim().toLowerCase();
    const bspMatch = entities.find((e) => {
      const eTn = String(e?.targetname || "").trim().toLowerCase();
      return eTn.length > 0 && (eTn === tn || tn.includes(eTn));
    });
    const pos = bspMatch?.centroid || bspMatch?.origin;
    return pos ? { x: pos.x, y: pos.y, z: pos.z + 24 } : null;
  }

  function tickBosses(zombies) {
    activeBreakableBossLimit = 0;
    activeScriptedBoss = null;
    const nextEngaging = new Set();

    const hazards = getConfig().hazards;
    const boss = director.getBossState?.();
    const maxPlayers = Number(reze.server?.maxPlayers || 32);

    if (hazards.bossCombat && !isMovementHeld() && boss?.active && boss.ent > maxPlayers) {
      const aimPos = resolveBossAimPos(boss);
      if (aimPos) {
        const scripted = bosses?.getBoss?.(boss.ent) || null;
        if (!scripted) {
          activeBreakableBossLimit = Math.max(2000, Math.round(Number(boss.maxHp || 0) + 1000));
        } else {
          activeScriptedBoss = { entId: boss.ent, aimPos };
        }

        for (const id of reze.bots.list?.() || []) {
          if (boardingBots.has(id) || core.isZombie?.(id)) continue;
          const p = reze.players?.byId?.(id);
          if (!p?.connected || !p.alive || p.hltv || !p.origin) continue;
          if (typeof reze.bots.isBot === "function" && !reze.bots.isBot(id)) continue;

          const d = dist3D(p.origin, aimPos);
          if (d > BOSS_ENGAGE_RANGE || nearestDist(p.origin, zombies) <= BOSS_MIN_DIST) continue;

          const eye = {
            x: p.origin.x,
            y: p.origin.y,
            z: p.origin.z + (Number(p.viewOfs?.z) || 28),
          };
          const trace = reze.entities?.traceLine?.(eye, aimPos, id, false);
          if (trace && (trace.startSolid || trace.allSolid ||
              (trace.hitEnt !== boss.ent && Number(trace.fraction) < 0.92))) {
            continue;
          }

          nextEngaging.add(id);
          tactics.setBotOverrideMode(id, "BOSS");
          reze.bots.setLookAt?.(id, aimPos);

          if (d < BOSS_MIN_DIST) {
            const dx = p.origin.x - aimPos.x;
            const dy = p.origin.y - aimPos.y;
            const len = Math.max(1, Math.hypot(dx, dy));
            reze.bots.setGoal?.(id, {
              x: aimPos.x + (dx / len) * 360,
              y: aimPos.y + (dy / len) * 360,
              z: p.origin.z,
            });
          } else if (d > BOSS_MAX_DIST) {
            reze.bots.setGoal?.(id, aimPos);
          }
        }
      }
    }

    for (const id of bossEngaging) {
      if (!nextEngaging.has(id)) reze.bots.setLookAt?.(id, null);
    }
    bossEngaging = nextEngaging;
  }

  function tickBossFire() {
    const hazards = getConfig().hazards;
    if (!hazards.bossCombat || !activeScriptedBoss || !(hazards.bossBurstDamage > 0) || isMovementHeld()) {
      return;
    }
    if (!bosses?.getBoss?.(activeScriptedBoss.entId)) {
      activeScriptedBoss = null;
      return;
    }
    const now = Number(reze.server?.gameTime) || 0;
    for (const id of bossEngaging) {
      if (now - (lastBossFire.get(id) ?? -Infinity) < BOSS_FIRE_INTERVAL_SEC) continue;
      const state = reze.bots.getState?.(id);
      if (!state?.alive || state.weapon === 29 || state.clip === 0) continue;
      lastBossFire.set(id, now);
      bosses.damageBoss?.(activeScriptedBoss.entId, id, hazards.bossBurstDamage);
      reze.fx?.sparks?.(activeScriptedBoss.aimPos);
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
    if (lasers.length === 0) return;

    const bots = [];
    for (const id of reze.bots.list?.() || []) {
      if (boardingBots.has(id) || core.isZombie?.(id)) continue;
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

        const tti = along / speed;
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

  function tickStuckRecovery(roundKey) {
    const hazards = getConfig().hazards;
    if (!hazards.stuckRecovery || isMovementHeld()) return;

    const now = Number(reze.server?.gameTime) || 0;
    for (const id of reze.bots.list?.() || []) {
      const state = reze.bots.getState?.(id);
      if (!state?.alive || state.moving === false) continue;

      const isZombie = Boolean(core.isZombie?.(id));
      const diag = tactics.getBotDiagnostic(id);
      if (!isZombie && (diag.mode === "DEFEND" || diag.mode === "BOARD")) continue;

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
        if (p && (Number(p.flags || 0) & FL_ONGROUND) !== 0) {
          const vel = p.velocity || { x: 0, y: 0, z: 0 };
          p.velocity = { x: vel.x, y: vel.y, z: Math.max(Number(vel.z) || 0, 220) };
        }
      }
    }
  }

  function tick1Hz(roundKey) {
    tactics.clearBotOverrideModes();
    const zombies = getLiveZombies(reze, core);
    tickVehicles(roundKey, zombies);
    tickBosses(zombies);
  }

  function tick10Hz() {
    tickLasers();
    tickBossFire();
  }

  return {
    onRoundStartPre,
    onBotCleared,
    tick1Hz,
    tick10Hz,
    tickStuckRecovery,
    getBreakableBossLimit: () => activeBreakableBossLimit,
    getRecoveryCount: () => recoveries,
  };
}

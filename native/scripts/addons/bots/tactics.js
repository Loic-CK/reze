import { PERSONALITY_CAREFUL, PERSONALITY_RUSHER } from "./config.js";

const DEFEND_ENGAGE_RANGE = 1100;
const DEFEND_BREACH_RANGE = 240;
const DEFEND_ANCHOR_ARRIVAL = 160;
const DEFEND_VANGUARD_JOIN_RANGE = 450;
const MARKER_FALLBACK_ARRIVAL = 180;
const TELEPORT_TRIGGER_MIN_HUMAN_DIST = 900;
const TELEPORT_MIN_GAIN = 350;
const ZOMBIE_PIT_DROP_Z = 200;
const ZOMBIE_PERCH_HEIGHT_Z = 68;

function computeMedianZ(players) {
  const zs = players.map((p) => Number(p.origin.z) || 0).sort((a, b) => a - b);
  return zs.length > 0 ? zs[Math.floor(zs.length / 2)] : 0;
}

function distance(a, b) {
  if (!a || !b) return Infinity;
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

function getLivePlayers(reze) {
  const all = typeof reze.players?.all === "function" ? reze.players.all() : [];
  return all.filter((p) => p?.connected && p.alive && !p.hltv);
}

export function createTactics({
  reze,
  core,
  director,
  weapons,
  progression,
  isMovementHeld,
  getConfig,
}) {
  const botRoles = new Map();
  const botModes = new Map();
  const overrideModes = new Map();
  const assignedTargets = new Map();
  const lookOverrides = new Set();
  const zombieBypass = new Map();
  let activeMarker = null;
  let squadPhase = "RUSH";
  let lastCalloutTime = -Infinity;
  let fallbackAnnouncedForDefend = false;

  function getRole(id) {
    if (botRoles.has(id)) return botRoles.get(id);
    const ratio = getConfig().tactics.defenderRatio;
    let total = 0;
    let defenders = 0;
    for (const [bid, role] of botRoles.entries()) {
      const p = reze.players?.byId?.(bid);
      if (!p?.connected || !p.alive || core.isZombie?.(bid)) continue;
      total += 1;
      if (role === "defender") defenders += 1;
    }
    const role = total >= 1 && (defenders + 0.5) / (total + 1) <= ratio ? "defender" : "vanguard";
    botRoles.set(id, role);
    return role;
  }

  function provideBotLoadout(id) {
    if (!getConfig().tactics.useRoleLoadouts) return null;
    if (getRole(id) === "defender") {
      return {
        primaryKeys: ["m249", "p90", "xm1014", "m3"],
        secondaryKeys: ["deagle", "elite"],
      };
    }
    return {
      primaryKeys: ["p90", "mp5", "m4a1", "ak47", "famas", "aug"],
      secondaryKeys: ["usp", "fiveseven", "deagle"],
    };
  }

  function clearLookOverride(id) {
    if (!lookOverrides.has(id)) return;
    lookOverrides.delete(id);
    reze.bots.setLookAt?.(id, null);
  }

  function clearBypass(id, releaseOverride = true) {
    if (!zombieBypass.has(id)) return;
    zombieBypass.delete(id);
    if (overrideModes.get(id) === "BYPASS") overrideModes.delete(id);
    if (releaseOverride) reze.bots.setCombatOverride?.(id, null);
  }

  function onRoundStartPre() {
    for (const id of [...lookOverrides]) clearLookOverride(id);
    for (const id of [...zombieBypass.keys()]) clearBypass(id);
    botRoles.clear();
    botModes.clear();
    overrideModes.clear();
    assignedTargets.clear();
    activeMarker = null;
    squadPhase = "RUSH";
    fallbackAnnouncedForDefend = false;
  }

  function onBotCleared(id) {
    botRoles.delete(id);
    botModes.delete(id);
    overrideModes.delete(id);
    assignedTargets.delete(id);
    clearBypass(id);
    clearLookOverride(id);
  }

  function sendTeamCallout(speakerId, message) {
    if (!speakerId || !message) return false;
    const cfgSnap = getConfig();
    if (cfgSnap.behavior.chatMode !== "manual" || typeof reze.bots.sendChat !== "function") {
      return false;
    }
    const now = Number(reze.server?.gameTime) || 0;
    if (now - lastCalloutTime < cfgSnap.tactics.calloutCooldownSec) return false;
    const sent = reze.bots.sendChat(speakerId, message, true, false);
    if (sent) lastCalloutTime = now;
    return sent;
  }

  function issueGoal(id, origin, key, now, force = false, urgentReassert = false) {
    if (!origin || typeof reze.bots.setGoal !== "function") return false;
    const tactics = getConfig().tactics;
    const prev = assignedTargets.get(id);
    if (!force && prev && prev.key === key) {
      if (!tactics.enabled) return false;
      const state = reze.bots.getState?.(id);
      const enemyId = Number(state?.enemy) || 0;
      const goalVal = Number(state?.goal ?? -1);
      const drifted = prev.lastGoalId >= 0 && goalVal !== prev.lastGoalId;
      const taskVal = Number(state?.task ?? -1);
      const dist = state?.origin ? distance(state.origin, origin) : 0;
      const urgentPadRush = urgentReassert && dist > 220;
      const urgent = urgentReassert && (drifted || taskVal === 0) && (enemyId <= 0 || urgentPadRush);
      if (!urgent && now - prev.time < tactics.goalReassertSec) return false;
      if (enemyId > 0 && !(urgentPadRush && now - prev.time >= tactics.goalReassertSec)) return false;
      const stalled = dist > 200 && (Number(state?.pathLength ?? -1) === 0 || taskVal === 0);
      if (!drifted && !stalled && !(urgentReassert && taskVal === 0) && !urgentPadRush) return false;
    }
    reze.bots.setGoal(id, origin);
    const afterGoal = Number(reze.bots.getState?.(id)?.goal ?? -1);
    assignedTargets.set(id, { key, origin: { ...origin }, time: now, lastGoalId: afterGoal });
    return true;
  }

  function nearestEntity(origin, entities) {
    let best = null;
    let bestDist = Infinity;
    for (const ent of entities) {
      const d = distance(origin, ent.origin);
      if (d < bestDist) {
        bestDist = d;
        best = ent;
      }
    }
    return { entity: best, dist: bestDist };
  }

  function resolveHumanSquadPlan(roundKey, now, target) {
    const tactics = getConfig().tactics;
    if (activeMarker && now >= activeMarker.expire) activeMarker = null;

    if (tactics.enabled && tactics.obeyLeaderMarkers && activeMarker) {
      if (activeMarker.type === "defend") {
        return { phase: "DEFEND", anchor: activeMarker.pos, goal: target?.origin || null, marker: activeMarker };
      }
      if (activeMarker.type === "fallback") {
        return { phase: "FALLBACK", anchor: null, goal: target?.origin || activeMarker.pos, marker: activeMarker };
      }
      if (activeMarker.type === "follow") {
        const leader = reze.players?.byId?.(activeMarker.leaderId);
        const followPos =
          leader?.connected && leader.alive && !core.isZombie?.(leader.id)
            ? leader.origin
            : activeMarker.pos;
        return { phase: "FOLLOW", anchor: null, goal: followPos, marker: activeMarker };
      }
    }

    const defend = director.getDefendState?.() || { active: false, remaining: 0 };
    if (tactics.enabled && defend.active) {
      const remaining = Number(defend.remaining) || 0;
      if (remaining > tactics.fallbackLeadSec) {
        return {
          phase: "DEFEND",
          anchor: progression.getDefendAnchor(roundKey),
          goal: target?.origin || null,
          marker: null,
        };
      }
      return { phase: "FALLBACK", anchor: null, goal: target?.origin || null, marker: null };
    }

    return { phase: "RUSH", anchor: null, goal: target?.origin || null, marker: null };
  }

  function tickHumans(roundKey, force = false) {
    if (isMovementHeld()) return;
    const cfgSnap = getConfig();
    const tactics = cfgSnap.tactics;
    const now = Number(reze.server?.gameTime) || 0;
    const target = progression.getActiveTarget(roundKey);
    const livePlayers = getLivePlayers(reze);
    const zombies = livePlayers.filter((p) => core.isZombie?.(p.id));
    const plan = resolveHumanSquadPlan(roundKey, now, target);
    squadPhase = tactics.enabled ? plan.phase : "RUSH";

    const humanBots = [];
    for (const id of reze.bots.list?.() || []) {
      const player = reze.players?.byId?.(id);
      if (!player?.connected || !player.alive || player.hltv || core.isZombie?.(id)) continue;
      if (typeof reze.bots.isBot === "function" && !reze.bots.isBot(id)) continue;
      humanBots.push({ id, player });
    }

    if (tactics.enabled && plan.phase === "FALLBACK" && !fallbackAnnouncedForDefend && director.getDefendState?.()?.active) {
      fallbackAnnouncedForDefend = true;
      if (humanBots.length > 0) sendTeamCallout(humanBots[0].id, "Fall back! Go go go!");
    }

    for (const { id, player } of humanBots) {
      if (overrideModes.has(id)) continue;
      if (!tactics.enabled) {
        clearLookOverride(id);
        botModes.set(id, "RUSH");
        if (target) issueGoal(id, target.origin, `${roundKey}:stage:${target.targetname}`, now, force);
        continue;
      }

      const role = getRole(id);
      const { entity: nearZm, dist: nearZmDist } = nearestEntity(player.origin, zombies);
      const markerDefend = plan.marker?.type === "defend";
      const nearAnchor = Boolean(plan.anchor && distance(player.origin, plan.anchor) <= DEFEND_VANGUARD_JOIN_RANGE);
      const wantsDefend =
        plan.phase === "DEFEND" &&
        (markerDefend || role === "defender" || nearAnchor) &&
        nearZmDist > DEFEND_BREACH_RANGE;

      if (wantsDefend) {
        botModes.set(id, "DEFEND");
        if (plan.anchor && distance(player.origin, plan.anchor) > DEFEND_ANCHOR_ARRIVAL) {
          const anchorKey = `${roundKey}:def:${Math.round(plan.anchor.x)}:${Math.round(plan.anchor.y)}`;
          issueGoal(id, plan.anchor, anchorKey, now, force);
        }
        const state = reze.bots.getState?.(id);
        if (nearZm && nearZmDist <= DEFEND_ENGAGE_RANGE && (Number(state?.enemy) || 0) <= 0) {
          reze.bots.setLookAt?.(id, nearZm.origin);
          lookOverrides.add(id);
        } else {
          clearLookOverride(id);
        }
        continue;
      }

      clearLookOverride(id);
      const mode = plan.phase === "DEFEND" ? "FALLBACK" : plan.phase;
      botModes.set(id, mode);

      let goalOrigin = plan.goal;
      let goalKey = `${roundKey}:${mode}:${target?.targetname || "none"}`;
      if (plan.marker?.type === "fallback") {
        const atMarker = distance(player.origin, plan.marker.pos) <= MARKER_FALLBACK_ARRIVAL;
        goalOrigin = !atMarker ? plan.marker.pos : (target?.origin || plan.marker.pos);
        goalKey = `${roundKey}:mfb:${atMarker ? target?.targetname || "end" : "mark"}`;
      } else if (plan.marker?.type === "follow") {
        goalKey = `${roundKey}:mfollow:${plan.marker.leaderId}`;
      }
      if (goalOrigin) issueGoal(id, goalOrigin, goalKey, now, force, Boolean(target?.stagingWait));
    }
  }

  function tickZombies(roundKey) {
    if (isMovementHeld()) return;
    const tactics = getConfig().tactics;
    if (!tactics.enabled || !tactics.zombieDirector) return;
    if (typeof core.getState === "function" && core.State?.ACTIVE !== undefined && core.getState() !== core.State.ACTIVE) {
      return;
    }

    const humans = getLivePlayers(reze).filter((p) => !core.isZombie?.(p.id) && p.origin);
    if (humans.length === 0) return;

    const medianZ = computeMedianZ(humans);
    const mainPackRaw = humans.filter((h) => h.origin.z >= medianZ - ZOMBIE_PIT_DROP_Z);
    const mainPackHumans = mainPackRaw.length > 0 ? mainPackRaw : humans;

    let hx = 0;
    let hy = 0;
    let hz = 0;
    for (const h of mainPackHumans) {
      hx += h.origin.x;
      hy += h.origin.y;
      hz += h.origin.z;
    }
    const packCentroid = {
      x: hx / mainPackHumans.length,
      y: hy / mainPackHumans.length,
      z: hz / mainPackHumans.length,
    };

    const escapeTarget = progression.getActiveTarget?.(roundKey) || null;
    const humanTrapSet = new Set();
    const perchedHumanSet = new Set();
    const humanNodeMap = new Map();
    const hasGraph = Boolean(
      typeof reze.bots.hasGraph === "function" &&
        reze.bots.hasGraph() &&
        typeof reze.bots.findNearestNode === "function" &&
        typeof reze.bots.isNodeReachable === "function"
    );
    if (hasGraph) {
      const escapeNode = escapeTarget?.origin ? reze.bots.findNearestNode(escapeTarget.origin, 256) : -1;
      for (const h of humans) {
        const hNode = reze.bots.findNearestNode(h.origin, 192);
        humanNodeMap.set(h.id, hNode);
        if (hNode < 0) {
          perchedHumanSet.add(h.id);
          continue;
        }
        const hNodeOrg = reze.bots.getNodeOrigin?.(hNode);
        if (hNodeOrg && h.origin.z - hNodeOrg.z > ZOMBIE_PERCH_HEIGHT_Z) {
          perchedHumanSet.add(h.id);
        }
        if (escapeNode >= 0 && !reze.bots.isNodeReachable(hNode, escapeNode)) {
          humanTrapSet.add(h.id);
        }
      }
    }

    let medianEscapeDist = Infinity;
    if (escapeTarget?.origin) {
      const escDists = mainPackHumans
        .map((h) => distance(h.origin, escapeTarget.origin))
        .sort((a, b) => a - b);
      if (escDists.length > 0) medianEscapeDist = escDists[Math.floor(escDists.length / 2)];
    }

    const assignedStragglers = new Map();
    const teleports = progression.getActiveCatchupTeleports();
    const now = Number(reze.server?.gameTime) || 0;

    for (const id of reze.bots.list?.() || []) {
      if (!core.isZombie?.(id)) continue;
      const state = reze.bots.getState?.(id);
      if (!state?.alive || !state.origin) continue;
      const curOverride = overrideModes.get(id);
      if (curOverride && curOverride !== "BYPASS") {
        clearBypass(id, false);
        continue;
      }
      clearLookOverride(id);

      const zNode = hasGraph ? reze.bots.findNearestNode(state.origin, 256) : -1;
      const enemyId = Number(state.enemy) || 0;
      const enemyPlayer = enemyId > 0 ? reze.players?.byId?.(enemyId) : null;

      const isHumanInaccessible = (h) => {
        if (!h?.origin) return true;
        if (h.origin.z < state.origin.z - ZOMBIE_PIT_DROP_Z) return true;
        if (humanTrapSet.has(h.id) || perchedHumanSet.has(h.id)) return true;
        const hNode = humanNodeMap.get(h.id) ?? -1;
        if (hasGraph && zNode >= 0 && hNode >= 0 && !reze.bots.isNodeReachable(zNode, hNode)) {
          return true;
        }
        const horiz = Math.hypot(h.origin.x - state.origin.x, h.origin.y - state.origin.y);
        if (
          h.origin.z > state.origin.z + ZOMBIE_PERCH_HEIGHT_Z &&
          horiz <= 320 &&
          (h.id === enemyId ? !state.enemyReachable : true)
        ) {
          return true;
        }
        return false;
      };

      const reachableHumans = humans.filter((h) => !isHumanInaccessible(h));
      const enemyIsInaccessible = Boolean(enemyPlayer?.origin && isHumanInaccessible(enemyPlayer));
      const enemyHeightOk = Boolean(
        enemyPlayer?.origin &&
          Math.abs(enemyPlayer.origin.z - state.origin.z) <= ZOMBIE_PERCH_HEIGHT_Z &&
          distance(state.origin, enemyPlayer.origin) <= 320
      );
      const reachableNear = reachableHumans.some(
        (h) => Math.abs(h.origin.z - state.origin.z) <= ZOMBIE_PERCH_HEIGHT_Z && distance(state.origin, h.origin) <= 320
      );
      const enemyNear = enemyHeightOk || reachableNear;
      if (enemyId > 0 && !enemyIsInaccessible && (state.enemyReachable || enemyNear)) {
        clearBypass(id);
        botModes.set(id, "HUNT");
        continue;
      }

      const pitFallbackPool = humans.filter(
        (h) => !perchedHumanSet.has(h.id) && h.origin.z <= state.origin.z + ZOMBIE_PERCH_HEIGHT_Z
      );
      const pool = reachableHumans.length > 0 ? reachableHumans : pitFallbackPool;
      let chooseFrom = pool;
      if (pool.length >= 2) {
        const preferred = pool.filter(
          (h) =>
            (assignedStragglers.get(h.id) || 0) === 0 ||
            (escapeTarget?.origin && distance(h.origin, escapeTarget.origin) <= medianEscapeDist)
        );
        if (preferred.length > 0) chooseFrom = preferred;
      }

      const { entity: nearHuman, dist: nearHumanDist } = nearestEntity(state.origin, chooseFrom);
      const fallbackHuman = !nearHuman && !escapeTarget?.origin ? nearestEntity(state.origin, humans).entity : null;
      const huntTargetOrigin = nearHuman?.origin || escapeTarget?.origin || fallbackHuman?.origin || null;
      if (!huntTargetOrigin) {
        clearBypass(id);
        continue;
      }
      if (nearHuman) {
        assignedStragglers.set(nearHuman.id, (assignedStragglers.get(nearHuman.id) || 0) + 1);
      }

      let chosenTeleport = null;
      const tpDist = nearHuman ? nearHumanDist : distance(state.origin, huntTargetOrigin);
      if (tpDist > TELEPORT_TRIGGER_MIN_HUMAN_DIST && teleports.length > 0) {
        let bestGain = TELEPORT_MIN_GAIN;
        for (const tp of teleports) {
          const toTrigger = distance(state.origin, tp.triggerOrigin);
          if (toTrigger >= tpDist) continue;
          const destToPack = distance(tp.destOrigin, packCentroid);
          const gain = tpDist - (toTrigger + destToPack);
          if (gain > bestGain) {
            bestGain = gain;
            chosenTeleport = tp;
          }
        }
      }

      const goalPos = chosenTeleport ? chosenTeleport.triggerOrigin : huntTargetOrigin;
      const goalKey = chosenTeleport
        ? `${roundKey}:zm:tp:${chosenTeleport.triggerBspIndex}`
        : nearHuman
          ? `${roundKey}:zm:hunt:${nearHuman.id}`
          : `${roundKey}:zm:route:${escapeTarget?.targetname || "esc"}`;
      botModes.set(id, chosenTeleport ? "TELEPORT" : "HUNT");
      issueGoal(id, goalPos, goalKey, now, enemyIsInaccessible);

      const enemyIsPitFallback = Boolean(
        reachableHumans.length === 0 && pitFallbackPool.some((h) => h.id === enemyId)
      );
      const avoidHoriz = enemyPlayer?.origin
        ? Math.hypot(enemyPlayer.origin.x - state.origin.x, enemyPlayer.origin.y - state.origin.y)
        : Infinity;
      if (
        !enemyIsPitFallback &&
        enemyIsInaccessible &&
        avoidHoriz <= 420 &&
        (reachableHumans.length > 0 || escapeTarget?.origin)
      ) {
        overrideModes.set(id, "BYPASS");
        zombieBypass.set(id, {
          avoidId: enemyId,
          avoidOrigin: { ...enemyPlayer.origin },
          targetOrigin: { ...goalPos },
          expiresAt: now + 4.0,
        });
      } else {
        clearBypass(id);
      }
    }
  }

  function tick10Hz() {
    if (zombieBypass.size === 0 || isMovementHeld()) return;
    const now = Number(reze.server?.gameTime) || 0;
    const humans = getLivePlayers(reze).filter((p) => !core.isZombie?.(p.id) && p.origin);
    for (const [id, sess] of [...zombieBypass.entries()]) {
      if (overrideModes.get(id) !== "BYPASS") {
        clearBypass(id, false);
        continue;
      }
      const p = reze.players?.byId?.(id);
      const state = reze.bots.getState?.(id);
      if (!p?.connected || !p.alive || !core.isZombie?.(id) || !state?.alive || !state.origin) {
        clearBypass(id);
        continue;
      }
      const origin = p.origin || state.origin;
      const clearedAvoid = Math.hypot(origin.x - sess.avoidOrigin.x, origin.y - sess.avoidOrigin.y) > 360;
      const nearReachable = humans.some(
        (h) =>
          h.id !== sess.avoidId &&
          Math.abs(h.origin.z - origin.z) <= ZOMBIE_PERCH_HEIGHT_Z &&
          distance(origin, h.origin) <= 240
      );
      if (now >= sess.expiresAt || clearedAvoid || nearReachable) {
        clearBypass(id);
        continue;
      }
      let wp = sess.targetOrigin;
      if (typeof reze.bots.getPathNode === "function" && typeof reze.bots.getNodeOrigin === "function") {
        for (let off = 1; off <= 3; off += 1) {
          const n = reze.bots.getPathNode(id, off);
          if (n < 0) break;
          const nOrg = reze.bots.getNodeOrigin(n);
          if (nOrg && Math.hypot(nOrg.x - origin.x, nOrg.y - origin.y) >= 40) {
            wp = nOrg;
            break;
          }
        }
      }
      reze.bots.setCombatOverride?.(id, {
        aimPos: { x: wp.x, y: wp.y, z: origin.z + 16 },
        moveGoal: wp,
        fire: false,
        ttlSec: 0.45,
      });
    }
  }

  function forceReassignBot(id, roundKey) {
    assignedTargets.delete(id);
    if (isMovementHeld()) return;
    const target = progression.getActiveTarget(roundKey);
    if (target) {
      issueGoal(
        id,
        target.origin,
        `${roundKey}:${squadPhase}:${target.targetname}`,
        Number(reze.server?.gameTime) || 0,
        true
      );
    }
  }

  function getDesiredPersonality(id, defaultPersonality) {
    if (core.isZombie?.(id)) return PERSONALITY_RUSHER;
    const mode = overrideModes.get(id) || botModes.get(id);
    if (getConfig().tactics.enabled && (mode === "DEFEND" || mode === "BOARD" || mode === "STAGE")) {
      return PERSONALITY_CAREFUL;
    }
    return defaultPersonality;
  }

  function onDefendStart(roundKey, chatOnly = false) {
    fallbackAnnouncedForDefend = false;
    if (!chatOnly) tickHumans(roundKey, true);
    for (const id of reze.bots.list?.() || []) {
      if (!core.isZombie?.(id) && (chatOnly || botModes.get(id) === "DEFEND")) {
        sendTeamCallout(id, "Hold here! Defending the choke!");
        break;
      }
    }
  }

  function onDefendEnd(roundKey, chatOnly = false) {
    fallbackAnnouncedForDefend = false;
    if (!chatOnly) tickHumans(roundKey, true);
    for (const id of reze.bots.list?.() || []) {
      if (!core.isZombie?.(id)) {
        sendTeamCallout(id, "Move! Fall back to the next point!");
        break;
      }
    }
  }

  function onLeaderMarker(ev, roundKey) {
    if (!ev || !ev.pos || !getConfig().tactics.obeyLeaderMarkers) return;
    activeMarker = {
      type: String(ev.type || "defend"),
      pos: { ...ev.pos },
      leaderId: Number(ev.leaderId) || 0,
      expire: Number(ev.expire) || (Number(reze.server?.gameTime) || 0) + 12.0,
    };
    tickHumans(roundKey, true);
  }

  function onLeaderMarkerCleared() {
    activeMarker = null;
  }

  weapons.setBotLoadoutProvider?.(provideBotLoadout);

  return {
    onRoundStartPre,
    onBotCleared,
    onDefendStart,
    onDefendEnd,
    onLeaderMarker,
    onLeaderMarkerCleared,
    tickHumans,
    tickZombies,
    tick10Hz,
    forceReassignBot,
    getDesiredPersonality,
    setBotOverrideMode: (id, mode) => { overrideModes.set(id, mode); },
    hasOverrideMode: (id) => overrideModes.has(id),
    clearBotOverrideMode: (id) => { overrideModes.delete(id); },
    clearBotOverrideModes: (modes = null) => {
      if (!Array.isArray(modes)) {
        overrideModes.clear();
        return;
      }
      for (const [id, m] of overrideModes.entries()) {
        if (modes.includes(m)) overrideModes.delete(id);
      }
    },
    getPhase: () => squadPhase,
    getBotDiagnostic: (id) => ({
      role: botRoles.get(id) || (core.isZombie?.(id) ? "zombie" : "vanguard"),
      mode: overrideModes.get(id) || botModes.get(id) || "RUSH",
    }),
  };
}

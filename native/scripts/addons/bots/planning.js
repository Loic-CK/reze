import * as reze from "reze";
import * as core from "../../core/engine.js";
import * as director from "../../modules/director.js";
import {
  CSW_FLASHBANG,
  CSW_HEGRENADE,
  state,
  targetKey,
} from "./runtime.js";
import {
  advanceAndPickWaypoint,
  applySubGoalToCommand,
  evaluateSafeTacticalDenial,
  findActiveEscapeVehicle,
  findNearestEntity,
  getCachedNavPlan,
  hasSight,
  pickRoamPoint,
  pointInsideBox,
} from "./objectives.js";
import {
  canFireAntiBoostCheck,
  evaluateSweptLaserAvoidance,
  requestGrenade,
} from "./combat.js";

function refreshStuckRoute(meta, bs, now) {
  if (!bs || bs.stuckTime < 2.0 || meta.narrowSegment || now < meta.stuckRecoveryAt) return;
  meta.navPlan = null;
  meta.navGoalKey = "";
  meta.navWpIdx = 0;
  meta.lastRouteReplanAt = now;
  meta.stuckRecoveryAt = now + 1.5;
  meta.activeSubGoal = "route_replan";
}

function progressRank(origin, target) {
  return Math.hypot(origin.x - target.x, origin.y - target.y) +
    Math.abs(origin.z - target.z) * 4;
}

function canContinueWaterRoute(meta, bs) {
  const kind = meta.navPlan?.waypointKinds?.[meta.navWpIdx || 0];
  return Boolean(bs?.inWater || bs?.activeMode === "swim" || (meta.waterRouteActive && kind === "swim"));
}

function dropsBelowRouteLevel(plan, target, tolerance = 192) {
  return Array.isArray(plan?.waypoints) &&
    plan.waypoints.some((waypoint) => waypoint.z < target.z - tolerance);
}

export function planHumanBot(id, p, meta, tier, now, snap, bs) {
  const cmd = {
    mode: "idle",
    hasMoveGoal: false,
    hasAimTarget: false,
    targetEnt: 0,
    rideEnt: 0,
    fire: false,
    altFire: false,
    crouch: false,
    jump: false,
    doubleJump: false,
    use: false,
    reload: false,
    sprintKnifeAllowed: true,
    crouchOnKnockback: false,
    weaponPref: "auto",
    grenadeClass: "",
  };

  const stage = director.getStage();
  const groundEnt = bs ? bs.groundEntity : 0;
  refreshStuckRoute(meta, bs, now);
  const currentTarget = snap.humanTargets?.find((target) => target.key === meta.activeTargetKey);
  if (currentTarget?.position && meta.activeTargetKey &&
      p.origin.z > -700 && Math.abs(p.origin.z - currentTarget.position.z) <= 192 &&
      !(bs?.inWater || bs?.activeMode === "swim")) {
    const previous = state.safeProgressAnchors.get(meta.activeTargetKey);
    if (!previous ||
        progressRank(p.origin, currentTarget.position) + 64 <
          progressRank(previous, currentTarget.position)) {
      state.safeProgressAnchors.set(meta.activeTargetKey, { ...p.origin });
      state.lastSafeProgressAnchor = { ...p.origin };
      state.lastSafeProgressTarget = meta.activeTargetKey;
    }
  }
  if (meta.lastSafeTargetKey && meta.lastSafeWaypoint &&
      meta.lastSafeCrossingTarget !== meta.lastSafeTargetKey &&
      p.origin.z > -700 &&
      (
        reze.vec.distance(p.origin, meta.lastSafeWaypoint) <= 128 ||
        (currentTarget?.position &&
          progressRank(p.origin, currentTarget.position) + 128 <
            progressRank(meta.lastSafeWaypoint, currentTarget.position))
      )) {
    meta.progressionInteractions += 1;
    meta.lastSafeCrossingTarget = meta.lastSafeTargetKey;
  }

  // 1. Immediate laser survival
  const laserAvoid = evaluateSweptLaserAvoidance(id, p, tier, snap.activeLasers);
  if (laserAvoid) {
    cmd.jump = laserAvoid.jump;
    cmd.crouch = laserAvoid.crouch;
    if (laserAvoid.jump && meta.tier === "veteran") {
      cmd.doubleJump = true;
    }
  }

  // 2. Active escape vehicle riding / boarding
  const escapeVeh = findActiveEscapeVehicle(p.origin, snap.botWorld);
  const { item: nearZm, dist: zmDist } = findNearestEntity(p.origin, snap.enemyZombies);
  if (escapeVeh) {
    const aboard =
      (groundEnt > 0 && groundEnt === escapeVeh.entId) ||
      pointInsideBox(p.origin, escapeVeh.safeDeckWorldMin, escapeVeh.safeDeckWorldMax, 20);
    if (aboard) {
      cmd.mode = "ride_entity";
      cmd.rideEnt = escapeVeh.entId;
      cmd.moveGoal = escapeVeh.boardPoint;
      cmd.hasMoveGoal = true;
      cmd.sprintKnifeAllowed = false;
      cmd.weaponPref = "primary";
      meta.activeSubGoal = `ride:${escapeVeh.targetname || "vehicle"}`;

      const aboardCrew = snap.aliveHumans.filter((h) =>
        pointInsideBox(h.origin, escapeVeh.safeDeckWorldMin, escapeVeh.safeDeckWorldMax, 20));
      const crewReady = aboardCrew.length >= Math.ceil(snap.aliveHumans.length * 0.8) &&
        snap.aliveHumans.every((h) => h.bot || aboardCrew.some((a) => a.id === h.id));
      if (!escapeVeh.hasDeparted && crewReady && Array.isArray(escapeVeh.activators)) {
        for (const act of escapeVeh.activators) {
          if (reze.vec.distance(p.origin, act.activatorPos) <= 74 && hasSight(p, act.activatorPos)) {
            cmd.hasAimTarget = true;
            cmd.aimTarget = act.activatorPos;
            cmd.use = Math.floor(now * 4) % 2 === 0;
            return cmd;
          }
        }
      }
      if (nearZm && zmDist <= 900) {
        cmd.targetEnt = nearZm.id;
        cmd.hasAimTarget = true;
        cmd.aimTarget = nearZm.origin;
        cmd.fire =
          canFireAntiBoostCheck(p.origin, nearZm, snap.aliveHumans);
      }
      return cmd;
    }

    const vehDist = reze.vec.distance(p.origin, escapeVeh.boardPoint);
    const atEscapeStage = !snap.obj || snap.obj.isEscape || vehDist <= 750;
    if (!escapeVeh.hasDeparted && atEscapeStage) {
      const vehPlan = getCachedNavPlan(
        meta,
        p.origin,
        escapeVeh.boardPoint,
        {
          stage,
          isZombie: false,
          allowVehicles: true,
          currentGroundEnt: groundEnt,
          targetKey: `vehicle:${escapeVeh.entId || 0}`,
        },
        now,
        bs
      );
      if (nearZm && zmDist <= 550) {
        const hasRoute = vehPlan?.valid && vehPlan.waypoints.length > 0;
        cmd.mode = hasRoute ? "backpedal_shoot" : "hold";
        if (hasRoute) cmd.moveGoal = advanceAndPickWaypoint(meta, p.origin, vehPlan.waypoints, p.origin);
        cmd.hasMoveGoal = Boolean(hasRoute);
        cmd.targetEnt = nearZm.id;
        cmd.hasAimTarget = true;
        cmd.aimTarget = nearZm.origin;
        cmd.weaponPref = "primary";
        cmd.sprintKnifeAllowed = false;
        cmd.fire = canFireAntiBoostCheck(p.origin, nearZm, snap.aliveHumans);
        meta.activeSubGoal = `board_combat:${escapeVeh.targetname || "vehicle"}`;
      } else {
        applySubGoalToCommand(cmd, p, meta, vehPlan, escapeVeh.boardPoint, false);
        if (vehPlan?.valid && vehPlan.waypoints.length <= 1 && vehDist < 80) {
          cmd.mode = "run_to";
          cmd.moveGoal = escapeVeh.boardPoint;
          cmd.hasMoveGoal = true;
        }
      }
      return cmd;
    }
  }

  // 3. Nearest zombie threat check
  const threatRange = meta.activeTargetKey
    ? (meta.humanArch === "defender" ? 220 : meta.humanArch === "flex" ? 180 : 140)
    : (meta.humanArch === "defender" ? 860 : meta.humanArch === "flex" ? 680 : 500);

  if (nearZm && zmDist <= threatRange) {
    cmd.targetEnt = nearZm.id;
    cmd.hasAimTarget = true;
    cmd.aimTarget = nearZm.origin;
    cmd.sprintKnifeAllowed = false;

    const allowFire = canFireAntiBoostCheck(p.origin, nearZm, snap.aliveHumans);

    // Occasional grenade throw into clustered/close zombies
    if (
      allowFire &&
      zmDist >= 180 &&
      zmDist <= 560 &&
      now - meta.lastNadeAt >= 10.0 &&
      meta.tier !== "casual"
    ) {
      const hasFlash = p.getBpAmmo(CSW_FLASHBANG) > 0 || p.hasItem("weapon_flashbang");
      const hasHe = p.getBpAmmo(CSW_HEGRENADE) > 0 || p.hasItem("weapon_hegrenade");
      if (hasFlash) {
        requestGrenade(p, meta, "weapon_flashbang", nearZm.origin, now);
      } else if (hasHe) {
        requestGrenade(p, meta, "weapon_hegrenade", nearZm.origin, now);
      }
    }

    if (cmd.weaponPref === "auto") {
      cmd.weaponPref = "primary";
      cmd.fire = allowFire;
    }

    // Backpedal along causal nav-graph toward objective or away from zombie
    if (snap.obj && reze.vec.distance(p.origin, snap.obj.position) > 96) {
      let retreatGoal = snap.obj.position;
      let retreatPlan = getCachedNavPlan(
        meta,
        p.origin,
        retreatGoal,
        {
          stage,
          isZombie: false,
          currentGroundEnt: groundEnt,
          targetKey: "retreat:objective",
        },
        now,
        bs
      );
      if (!meta.narrowSegment && retreatPlan && retreatPlan.partial && bs && bs.stuckTime >= 2.0) {
        meta.roamUntil = 0;
        retreatGoal = pickRoamPoint(p.origin, meta, now);
        retreatPlan = getCachedNavPlan(
          meta,
          p.origin,
          retreatGoal,
          {
            stage,
            isZombie: false,
            currentGroundEnt: groundEnt,
            targetKey: "retreat:roam",
          },
          now,
          bs
        );
      }
      const hasRoute = retreatPlan?.valid && retreatPlan.waypoints.length > 0;
      cmd.mode = hasRoute ? "backpedal_shoot" : "hold";
      if (hasRoute) cmd.moveGoal = advanceAndPickWaypoint(meta, p.origin, retreatPlan.waypoints, p.origin);
      cmd.hasMoveGoal = Boolean(hasRoute);
      meta.activeSubGoal = "backpedal_nav";
    } else if (zmDist < 360) {
      const away = reze.vec.normalize(reze.vec.sub(p.origin, nearZm.origin));
      cmd.mode = "backpedal_shoot";
      cmd.moveGoal = reze.vec.add(p.origin, reze.vec.scale(away, 260));
      cmd.hasMoveGoal = true;
      meta.activeSubGoal = "backpedal_away";
    } else {
      cmd.mode = "hold";
      meta.activeSubGoal = "hold_fire";
    }
    return cmd;
  }

  // 4. Active boss fight (kite & DPS)
  if (snap.activeBossList.length > 0) {
    const { item: boss, dist: bossDist } = findNearestEntity(p.origin, snap.activeBossList);
    if (boss && bossDist <= 1400 && hasSight(p, boss.origin, boss.entId)) {
      cmd.targetEnt = boss.entId;
      cmd.hasAimTarget = true;
      cmd.aimTarget = boss.origin;
      cmd.weaponPref = "primary";
      cmd.sprintKnifeAllowed = false;
      cmd.fire = true;
      meta.activeSubGoal = "boss_dps";

      if (bossDist < 340) {
        const away = reze.vec.normalize(reze.vec.sub(p.origin, boss.origin));
        cmd.mode = "backpedal_shoot";
        cmd.moveGoal = reze.vec.add(p.origin, reze.vec.scale(away, 260));
        cmd.hasMoveGoal = true;
      } else if (bossDist > 620) {
        cmd.mode = "run_to";
        cmd.moveGoal = boss.origin;
        cmd.hasMoveGoal = true;
      } else {
        cmd.mode = "hold";
      }
      return cmd;
    }
  }

  // 5. Safe tactical denial (break bridge once >=80% humans are safely past)
  const denial = evaluateSafeTacticalDenial(p, meta, snap);
  if (denial) {
    cmd.mode = "hold";
    cmd.hasAimTarget = true;
    cmd.aimTarget = denial.position;
    cmd.targetEnt = denial.entId || 0;
    cmd.weaponPref = "primary";
    cmd.sprintKnifeAllowed = false;
    cmd.fire = true;
    meta.activeSubGoal = `deny:${denial.label}`;
    return cmd;
  }

  // Learned holds are only used during a real map defend countdown.
  const hint = meta.tacticalHint;
  if (snap.defend?.active && meta.humanArch !== "runner" && hint?.defendWeight >= 2 &&
      reze.vec.distance(p.origin, hint.position) < 400) {
    const path = getCachedNavPlan(
      meta,
      p.origin,
      hint.position,
      { stage, isZombie: false, targetKey: "defend:learned" },
      now,
      bs
    );
    if (path?.valid && !path.partial) {
      applySubGoalToCommand(cmd, p, meta, path, hint.position, false);
      if (reze.vec.distance(p.origin, hint.position) < 64) { cmd.mode = "hold"; cmd.hasMoveGoal = false; }
      cmd.weaponPref = "primary";
      cmd.sprintKnifeAllowed = false;
      cmd.hasAimTarget = true;
      cmd.aimTarget = hint.aim;
      meta.activeSubGoal = "learned_defend";
      return cmd;
    }
  }

  // 6. Reachability-aware causal objective progression & stuck recovery
  if (!meta.blockedTargets || typeof meta.blockedTargets !== "object") {
    meta.blockedTargets = {};
  }
  for (const key of Object.keys(meta.blockedTargets)) {
    if ((meta.blockedTargets[key] || 0) <= now) delete meta.blockedTargets[key];
  }

  const candidateTargets =
    Array.isArray(snap.humanTargets) && snap.humanTargets.length > 0
      ? snap.humanTargets
      : snap.obj
        ? [{ key: targetKey({ kind: "objective", bspIndex: -1, position: snap.obj.position }), ...snap.obj }]
        : [];

  if (meta.activeTargetKey && candidateTargets.some((t) => t.key === meta.activeTargetKey)) {
    const ownTarget = candidateTargets.find((t) => t.key === meta.activeTargetKey);
    const ownProgressIndex = state.progressionTargets.findIndex(
      (candidate) => targetKey(candidate) === meta.activeTargetKey
    );
    const ownRank = ownTarget ? progressRank(p.origin, ownTarget.position) : Number.POSITIVE_INFINITY;
    const sharedAnchor = state.safeProgressAnchors.get(meta.activeTargetKey) ||
      (state.lastSafeProgressTarget === meta.activeTargetKey
        ? state.lastSafeProgressAnchor
        : null);
    if (ownTarget && sharedAnchor &&
        p.origin.z > -700 &&
        reze.vec.distance(p.origin, sharedAnchor) > 180 &&
        progressRank(sharedAnchor, ownTarget.position) + 256 < ownRank) {
      const anchorPlan = getCachedNavPlan(
        meta,
        p.origin,
        sharedAnchor,
        {
          stage,
          isZombie: false,
          currentGroundEnt: groundEnt,
          targetKey: `shared_safe_anchor:${meta.activeTargetKey}`,
          preferWaterEdges: true,
        },
        now,
        bs
      );
      if (anchorPlan?.valid && !dropsBelowRouteLevel(anchorPlan, sharedAnchor)) {
        applySubGoalToCommand(cmd, p, meta, anchorPlan, sharedAnchor, false);
        meta.activeSubGoal = "follow_safe_anchor";
        return cmd;
      }
    }
    const leaders = snap.aliveHumans
      .filter((ally) => {
        const allyMeta = state.botMeta[ally.id];
        if (!ally?.bot || ally.id === id || !allyMeta?.activeTargetKey) return false;
        const allyProgressIndex = state.progressionTargets.findIndex(
          (candidate) => targetKey(candidate) === allyMeta.activeTargetKey
        );
        if (allyMeta.activeTargetKey !== meta.activeTargetKey &&
            !(ownProgressIndex >= 0 && allyProgressIndex > ownProgressIndex)) return false;
        return reze.vec.distance(ally.origin, p.origin) > 256 &&
          progressRank(ally.origin, ownTarget.position) + 320 < ownRank;
      })
      .sort((a, b) =>
        progressRank(a.origin, ownTarget.position) -
        progressRank(b.origin, ownTarget.position));
    for (const leader of leaders.slice(0, 2)) {
      const leaderPlan = getCachedNavPlan(
        meta,
        p.origin,
        leader.origin,
        {
          stage,
          isZombie: false,
          currentGroundEnt: groundEnt,
          targetKey: `progress_leader:${leader.id}:${meta.activeTargetKey}`,
          preferWaterEdges: true,
        },
        now,
        bs
      );
      if (!leaderPlan?.valid || leaderPlan.waypoints.length === 0) continue;
      if (dropsBelowRouteLevel(leaderPlan, leader.origin)) continue;
      const leaderFrontier = leaderPlan.waypoints[leaderPlan.waypoints.length - 1];
      if (reze.vec.distance(leaderFrontier, p.origin) < 96) continue;
      applySubGoalToCommand(cmd, p, meta, leaderPlan, leader.origin, false);
      meta.activeSubGoal = `follow_progress:${leader.id}`;
      return cmd;
    }
  }

  let chosenTarget = null;
  let chosenPlan = null;
  let frontierTarget = null;
  let frontierPlan = null;
  let frontierDistance = Number.POSITIVE_INFINITY;
  const triedPartial = [];
  let attempts = 0;

  for (const cand of candidateTargets) {
    if (!cand || !cand.position) continue;
    const key = cand.key || "";
    const activeWaterExit = Boolean(
      (bs?.inWater || bs?.activeMode === "swim" || meta.waterRouteActive) &&
      meta.activeTargetKey === key &&
      cand.position.z > p.origin.z + 48
    );
    if (!activeWaterExit && key && (meta.blockedTargets[key] || 0) > now) continue;
    if (attempts >= 3) break;
    attempts += 1;

    if (key && meta.activeTargetKey === key &&
        meta.lastDryTargetKey === key && meta.lastDryWaypoint &&
        reze.vec.distance(p.origin, meta.lastDryWaypoint) > 128 &&
        Math.abs(cand.position.z - p.origin.z) > 192) {
      chosenTarget = cand;
      chosenPlan = {
        valid: true,
        partial: true,
        totalCost: reze.vec.distance(p.origin, meta.lastDryWaypoint),
        waypoints: [{ ...meta.lastDryWaypoint }],
        waypointKinds: [bs?.inWater || bs?.activeMode === "swim" ? "swim" : "walk"],
        waypointNarrow: [false],
        subGoals: [],
        dryRecovery: true,
      };
      meta.navPlan = chosenPlan;
      meta.navGoalKey = key;
      meta.navWpIdx = 0;
      break;
    }

    const d = reze.vec.distance(p.origin, cand.position);
    const visibleBreakable =
      cand.classname === "func_breakable" &&
      d <= 960 &&
      hasSight(p, cand.position, cand.entId || 0);
    const visibleShootButton =
      cand.classname === "func_button" &&
      cand.activationMethod === "shoot" &&
      d <= 450 &&
      hasSight(p, cand.position, cand.entId || 0);
    const nearbyBreakableWithoutSight =
      cand.classname === "func_breakable" &&
      d <= 85 &&
      !hasSight(p, cand.position, cand.entId || 0);
    if (visibleBreakable || visibleShootButton || (d <= 85 && !nearbyBreakableWithoutSight)) {
      chosenTarget = cand;
      break;
    }

    const candPlan = getCachedNavPlan(
      meta,
      p.origin,
      cand.position,
      {
        stage,
        isZombie: false,
        currentGroundEnt: groundEnt,
        targetKey: key,
        preferWaterEdges: true,
      },
      now,
      bs
    );
    if (dropsBelowRouteLevel(candPlan, cand.position)) {
      if (!meta.navQueryDeferred) triedPartial.push(cand);
      continue;
    }
    if (candPlan?.valid && !candPlan.partial) {
      chosenTarget = cand;
      chosenPlan = candPlan;
      break;
    }
    if (candPlan?.valid && candPlan.partial && Array.isArray(candPlan.waypoints) &&
        candPlan.waypoints.length > 0) {
      const frontier = candPlan.waypoints[candPlan.waypoints.length - 1];
      const remaining = reze.vec.distance(frontier, cand.position);
      const verticalGap = Math.abs(frontier.z - cand.position.z);
      if (verticalGap <= 192 && remaining + 64 < d && remaining < frontierDistance) {
        frontierTarget = cand;
        frontierPlan = candPlan;
        frontierDistance = remaining;
      }
    }
    if (!meta.navQueryDeferred) triedPartial.push(cand);
    else break;
  }
  if (!chosenTarget && frontierTarget && frontierPlan) {
    chosenTarget = frontierTarget;
    chosenPlan = frontierPlan;
  }

  if (chosenTarget) {
    meta.activeTargetKey = chosenTarget.key || "";
    meta.routeRetainUntil = 0;
    const progressingFrontier = Boolean(chosenPlan?.partial);
    const objDist = reze.vec.distance(p.origin, chosenTarget.position);
    if (chosenPlan?.dryRecovery) {
      applySubGoalToCommand(cmd, p, meta, chosenPlan, chosenTarget.position, false);
      meta.activeSubGoal = "recover_dry_route";
      meta.waterRouteActive = bs?.inWater || bs?.activeMode === "swim";
      return cmd;
    }
    if (chosenTarget.classname === "func_breakable") {
      if (objDist <= 960 && hasSight(p, chosenTarget.position, chosenTarget.entId || 0)) {
        cmd.mode = "hold";
        cmd.hasAimTarget = true;
        cmd.aimTarget = chosenTarget.position;
        cmd.targetEnt = chosenTarget.entId || 0;
        cmd.weaponPref = "primary";
        cmd.sprintKnifeAllowed = false;
        cmd.fire = true;
        if (p.origin.z > -700 && meta.lastInteractionTarget !== chosenTarget.key) {
          meta.progressionInteractions += 1;
          meta.lastInteractionTarget = chosenTarget.key;
        }
        meta.activeSubGoal = "break_progression";
        return cmd;
      }
      if (chosenPlan) {
        applySubGoalToCommand(cmd, p, meta, chosenPlan, chosenTarget.position, false);
        if (progressingFrontier &&
            canContinueWaterRoute(meta, bs) &&
            chosenTarget.position.z > p.origin.z + 48) {
          cmd.mode = "swim";
          cmd.moveGoal = chosenTarget.position;
          cmd.hasMoveGoal = true;
            meta.waterRouteActive = true;
          meta.activeSubGoal = "water_exit_frontier";
          return cmd;
        }
        if (progressingFrontier) meta.activeSubGoal = "progress_frontier";
        return cmd;
      }
    }
    if (chosenTarget.classname === "func_button" && chosenTarget.activationMethod === "shoot" &&
        objDist <= 450 && hasSight(p, chosenTarget.position, chosenTarget.entId)) {
      cmd.mode = "hold";
      cmd.hasAimTarget = true;
      cmd.aimTarget = chosenTarget.position;
      cmd.targetEnt = chosenTarget.entId || 0;
      cmd.weaponPref = "primary";
      cmd.sprintKnifeAllowed = false;
      cmd.fire = true;
      meta.activeSubGoal = "shoot_button";
      return cmd;
    }
    if (objDist > 85) {
      applySubGoalToCommand(cmd, p, meta, chosenPlan, chosenTarget.position, false);
      if (progressingFrontier &&
          canContinueWaterRoute(meta, bs) &&
          chosenTarget.position.z > p.origin.z + 48) {
        cmd.mode = "swim";
        cmd.moveGoal = chosenTarget.position;
        cmd.hasMoveGoal = true;
        meta.waterRouteActive = true;
        meta.activeSubGoal = "water_exit_frontier";
        return cmd;
      }
      if (progressingFrontier) meta.activeSubGoal = "progress_frontier";
      if (chosenTarget.classname === "func_button" && objDist < 120) {
        cmd.hasAimTarget = true;
        cmd.aimTarget = chosenTarget.position;
      }
      return cmd;
    }
    if (chosenTarget.classname === "func_button") {
      if (chosenTarget.activationMethod === "touch") {
        cmd.mode = "run_to";
        cmd.hasMoveGoal = true;
        cmd.moveGoal = chosenTarget.position;
        meta.activeSubGoal = "touch_trigger";
        return cmd;
      }
      cmd.mode = "hold";
      cmd.use = objDist <= 74 && hasSight(p, chosenTarget.position, chosenTarget.entId) &&
        Math.floor(now * 4) % 2 === 0;
      if (cmd.use) state.buttonPressedUntil.set(chosenTarget.key, now + 1.5);
      cmd.hasAimTarget = true;
      cmd.aimTarget = chosenTarget.position;
      meta.activeSubGoal = "press_obj";
      if (cmd.use && meta.lastInteractionTarget !== chosenTarget.key) {
        meta.progressionInteractions += 1;
        meta.lastInteractionTarget = chosenTarget.key;
      }
      return cmd;
    }
    meta.buttonUseStart = 0;
  } else {
    const retainedTarget = candidateTargets.find((candidate) =>
      candidate.key === meta.activeTargetKey
    );
    meta.buttonUseStart = 0;
    for (const pt of triedPartial) {
      if (pt === frontierTarget) continue;
      if (pt && pt.key && pt.key !== meta.activeTargetKey) {
        meta.blockedTargets[pt.key] = now + 8.0;
      }
    }

    const targetAnchor = state.safeProgressAnchors.get(meta.activeTargetKey);
    const safeAnchor = targetAnchor ||
      (state.lastSafeProgressAnchor && state.lastSafeProgressTarget
        ? state.lastSafeProgressAnchor
        : null);
    if (retainedTarget && safeAnchor &&
        (bs?.inWater || bs?.activeMode === "swim" || p.origin.z < -700) &&
        reze.vec.distance(p.origin, safeAnchor) > 128) {
      const anchorPlan = getCachedNavPlan(
        meta,
        p.origin,
        safeAnchor,
        {
          stage,
          isZombie: false,
          currentGroundEnt: groundEnt,
          targetKey: `safe_anchor:${retainedTarget.key}`,
          preferWaterEdges: true,
        },
        now,
        bs
      );
      if (anchorPlan?.valid && !dropsBelowRouteLevel(anchorPlan, safeAnchor, 192)) {
        applySubGoalToCommand(cmd, p, meta, anchorPlan, safeAnchor, false);
        meta.activeTargetKey = retainedTarget.key;
        meta.activeSubGoal = "recover_safe_anchor";
        meta.waterRouteActive = true;
        return cmd;
      }
      cmd.mode = "swim";
      cmd.moveGoal = { ...safeAnchor };
      cmd.hasMoveGoal = true;
      cmd.sprintKnifeAllowed = false;
      meta.activeTargetKey = retainedTarget.key;
      meta.activeSubGoal = "recover_safe_anchor";
      meta.waterRouteActive = true;
      return cmd;
    }

    if (retainedTarget && meta.lastDryTargetKey === retainedTarget.key &&
        meta.lastDryWaypoint && bs &&
        Math.abs(retainedTarget.position.z - p.origin.z) > 192 &&
        reze.vec.distance(p.origin, meta.lastDryWaypoint) > 128) {
      cmd.mode = bs.inWater || bs.activeMode === "swim" ? "swim" : "run_to";
      cmd.moveGoal = { ...meta.lastDryWaypoint };
      cmd.hasMoveGoal = true;
      cmd.sprintKnifeAllowed = false;
      meta.activeTargetKey = retainedTarget.key;
      meta.activeSubGoal = "recover_dry_route";
      meta.waterRouteActive = cmd.mode === "swim";
      return cmd;
    }

    if (retainedTarget &&
        Math.abs(retainedTarget.position.z - p.origin.z) <= 128 &&
        reze.vec.distance(retainedTarget.position, p.origin) > 85) {
      const toward = meta.lastRouteTargetKey === retainedTarget.key && meta.lastRouteDirection
        ? meta.lastRouteDirection
        : reze.vec.normalize(reze.vec.sub(retainedTarget.position, p.origin));
      cmd.mode = "run_to";
      cmd.moveGoal = reze.vec.add(p.origin, reze.vec.scale(toward, 256));
      cmd.hasMoveGoal = true;
      cmd.sprintKnifeAllowed = false;
      meta.activeTargetKey = retainedTarget.key;
      meta.activeSubGoal = "progress_gap";
      return cmd;
    }

    if (retainedTarget) {
      if (!meta.routeRetainUntil) meta.routeRetainUntil = now + 8;
      if (now >= meta.routeRetainUntil) {
        if (retainedTarget.key) meta.blockedTargets[retainedTarget.key] = now + 8;
        meta.activeTargetKey = "";
        meta.routeRetainUntil = 0;
      } else {
        meta.activeTargetKey = retainedTarget.key;
        meta.activeSubGoal = "await_progress_route";
        cmd.mode = "hold";
        cmd.hasMoveGoal = false;
        cmd.hasAimTarget = false;
        cmd.fire = false;
        return cmd;
      }
    }
    meta.activeTargetKey = "";

    // Try following a reachable bot teammate who is further along toward objective.
    // Human-controlled players must never become bot follow targets.
    const refPos = (snap.escapeObj && snap.escapeObj.position) || (snap.obj && snap.obj.position);
    const allies = [];
    for (const h of snap.aliveHumans) {
      if (!h || h.id === id) continue;
      if (!refPos || !h.bot) continue;
      if (reze.vec.distance(p.origin, h.origin) <= 140) continue;
      const rank = progressRank(h.origin, refPos);
      allies.push({ h, rank });
    }
    const ownRank = refPos ? progressRank(p.origin, refPos) : 0;
    allies.sort((a, b) => a.rank - b.rank);
    const maxAllies = Math.min(3, allies.length);
    for (let i = 0; i < maxAllies; i++) {
      const ally = allies[i].h;
      if (allies[i].rank > ownRank - 64) continue;
      const allyPlan = getCachedNavPlan(
        meta,
        p.origin,
        ally.origin,
        {
          stage,
          isZombie: false,
          currentGroundEnt: groundEnt,
          targetKey: `ally:${ally.id}`,
        },
        now,
        bs
      );
      if (allyPlan?.valid && !allyPlan.partial &&
          !dropsBelowRouteLevel(allyPlan, ally.origin)) {
        applySubGoalToCommand(cmd, p, meta, allyPlan, ally.origin, false);
        meta.activeSubGoal = "follow_ally";
        return cmd;
      }
    }
  }

  // Hold during defend countdown if no further objective
  if (snap.defend && snap.defend.active) {
    cmd.mode = "hold";
    cmd.weaponPref = "primary";
    cmd.sprintKnifeAllowed = false;
    meta.activeSubGoal = "defend_hold";
    return cmd;
  }

  // Roam fallback (e.g., de_dust2 or post-objective waiting) — navigate along nav-mesh
  const roamPt = pickRoamPoint(p.origin, meta, now);
  const roamPlan = getCachedNavPlan(
    meta,
    p.origin,
    roamPt,
    {
      stage,
      isZombie: false,
      currentGroundEnt: groundEnt,
      targetKey: "roam:human",
    },
    now,
    bs
  );
  applySubGoalToCommand(cmd, p, meta, roamPlan, roamPt, false);
  meta.activeSubGoal = "roam";
  return cmd;
}

export function planZombieBot(id, p, meta, tier, now, snap, bs) {
  const cmd = {
    mode: "idle",
    hasMoveGoal: false,
    hasAimTarget: false,
    targetEnt: 0,
    rideEnt: 0,
    fire: false,
    altFire: false,
    crouch: false,
    jump: false,
    doubleJump: false,
    use: false,
    reload: false,
    sprintKnifeAllowed: true,
    crouchOnKnockback: meta.tier !== "casual",
    weaponPref: "knife",
    grenadeClass: "",
  };
  refreshStuckRoute(meta, bs, now);

  if (core.isFirstZombieFrozen(id)) {
    cmd.mode = "hold";
    meta.activeSubGoal = "frozen";
    return cmd;
  }

  const laserAvoid = evaluateSweptLaserAvoidance(id, p, tier, snap.activeLasers);
  if (laserAvoid) {
    cmd.jump = laserAvoid.jump;
    cmd.crouch = laserAvoid.crouch;
  }

  const { item: nearHuman, dist: hDist } = findNearestEntity(p.origin, snap.enemyHumans);
  if (!nearHuman) {
    const goal = pickRoamPoint(p.origin, meta, now);
    const path = getCachedNavPlan(
      meta,
      p.origin,
      goal,
      { stage: director.getStage(), isZombie: true, targetKey: "roam:zombie" },
      now,
      bs
    );
    applySubGoalToCommand(cmd, p, meta, path, goal, true);
    meta.activeSubGoal = "roam";
    return cmd;
  }

  // 1. Infection melee within close range
  if (hDist <= 105 && !nearHuman.remembered) {
    cmd.mode = "run_to";
    cmd.moveGoal = nearHuman.origin;
    cmd.hasMoveGoal = true;
    cmd.targetEnt = nearHuman.id;
    cmd.hasAimTarget = true;
    cmd.aimTarget = nearHuman.origin;
    cmd.fire = true;
    if (hDist <= 74) {
      cmd.altFire = true;
    }
    if (nearHuman.origin.z - p.origin.z > 42) {
      cmd.jump = true;
    }
    meta.activeSubGoal = "melee";
    return cmd;
  }

  // 2. Causal nav-graph (forward teleport shortcuts, breakable vents, button bypasses)
  const stage = director.getStage();
  const groundEnt = bs ? bs.groundEntity : 0;
  const zmPlan = getCachedNavPlan(
    meta,
    p.origin,
    nearHuman.origin,
    {
      stage,
      isZombie: true,
      preferFlank: meta.zombieArch === "flanker",
      allowTeleports: true,
      preferWaterEdges: true,
      botDps: 110,
      currentGroundEnt: groundEnt,
      targetKey: `human:${nearHuman.id}`,
    },
    now,
    bs
  );

  // If primary target is unreachable across a cliff/pit and zombie is stuck, pick another reachable human or roam
  let pursuitTarget = nearHuman;
  let activeZmPlan = zmPlan;
  if (!meta.narrowSegment && zmPlan && zmPlan.partial && bs && bs.stuckTime >= 2.4) {
    const altHumans = [];
    for (const h of snap.enemyHumans) {
      if (!h || h.id === nearHuman.id) continue;
      altHumans.push({ h, dist: reze.vec.distance(p.origin, h.origin) });
    }
    altHumans.sort((a, b) => a.dist - b.dist);
    let foundReachable = false;
    const maxAlt = Math.min(3, altHumans.length);
    for (let i = 0; i < maxAlt; i++) {
      const alt = altHumans[i].h;
      const altPlan = getCachedNavPlan(
        meta,
        p.origin,
        alt.origin,
        {
          stage,
          isZombie: true,
          preferFlank: meta.zombieArch === "flanker",
          allowTeleports: true,
          botDps: 110,
          currentGroundEnt: groundEnt,
          targetKey: `human:${alt.id}`,
        },
        now,
        bs
      );
      if (altPlan?.valid && !altPlan.partial) {
        pursuitTarget = alt;
        activeZmPlan = altPlan;
        foundReachable = true;
        break;
      }
    }
    if (!foundReachable) {
      meta.roamUntil = 0;
      const roamPt = pickRoamPoint(p.origin, meta, now);
      const roamPlan = getCachedNavPlan(
        meta,
        p.origin,
        roamPt,
        {
          stage,
          isZombie: true,
          allowTeleports: true,
          botDps: 110,
          currentGroundEnt: groundEnt,
          targetKey: "roam:zombie",
        },
        now,
        bs
      );
      applySubGoalToCommand(cmd, p, meta, roamPlan, roamPt, true);
      meta.activeSubGoal = "roam_unstick";
      return cmd;
    }
  }

  const firstSg =
    activeZmPlan && Array.isArray(activeZmPlan.subGoals) && activeZmPlan.subGoals.length > 0
      ? activeZmPlan.subGoals[0]
      : null;

  if (!activeZmPlan?.valid || !activeZmPlan.waypoints?.length) {
    applySubGoalToCommand(cmd, p, meta, activeZmPlan, pursuitTarget.origin, true);
    return cmd;
  }
  if (firstSg && firstSg.action !== "move_to") {
    applySubGoalToCommand(cmd, p, meta, activeZmPlan, pursuitTarget.origin, true);
    return cmd;
  }

  // 3. Direct pursuit along nav waypoints
  const goal = advanceAndPickWaypoint(
    meta,
    p.origin,
    activeZmPlan ? activeZmPlan.waypoints : null,
    pursuitTarget.origin
  );

  cmd.mode = "run_to";
  cmd.moveGoal = goal;
  cmd.hasMoveGoal = true;
  cmd.targetEnt = pursuitTarget.id;
  cmd.hasAimTarget = true;
  cmd.aimTarget = pursuitTarget.origin;
  meta.activeSubGoal = "pursue";

  if (pursuitTarget.origin.z - p.origin.z > 42 && reze.vec.distance(p.origin, pursuitTarget.origin) < 220) {
    cmd.jump = true;
  }

  return cmd;
}

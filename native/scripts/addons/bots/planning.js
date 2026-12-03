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
  const threatRange =
    meta.humanArch === "defender" ? 860 : meta.humanArch === "flex" ? 680 : 500;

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
      if (retreatPlan && retreatPlan.partial && bs && bs.stuckTime >= 2.0) {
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
  if (bs && bs.stuckTime >= 2.6 && meta.activeTargetKey) {
    meta.blockedTargets[meta.activeTargetKey] = now + 10.0;
    meta.navPlan = null;
    meta.navGoalKey = "";
    meta.activeTargetKey = "";
  }

  const candidateTargets =
    Array.isArray(snap.humanTargets) && snap.humanTargets.length > 0
      ? snap.humanTargets
      : snap.obj
        ? [{ key: targetKey({ kind: "objective", bspIndex: -1, position: snap.obj.position }), ...snap.obj }]
        : [];

  let chosenTarget = null;
  let chosenPlan = null;
  const triedPartial = [];
  let attempts = 0;

  for (const cand of candidateTargets) {
    if (!cand || !cand.position) continue;
    const key = cand.key || "";
    if (key && (meta.blockedTargets[key] || 0) > now) continue;
    if (attempts >= 3) break;
    attempts += 1;

    const d = reze.vec.distance(p.origin, cand.position);
    const visibleBreakable =
      cand.classname === "func_breakable" &&
      d <= 420 &&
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
      { stage, isZombie: false, currentGroundEnt: groundEnt, targetKey: key },
      now,
      bs
    );
    if (candPlan?.valid && !candPlan.partial) {
      chosenTarget = cand;
      chosenPlan = candPlan;
      break;
    }
    if (!meta.navQueryDeferred) triedPartial.push(cand);
    else break;
  }

  if (chosenTarget) {
    meta.activeTargetKey = chosenTarget.key || "";
    const objDist = reze.vec.distance(p.origin, chosenTarget.position);
    if (chosenTarget.classname === "func_breakable") {
      if (objDist <= 420 && hasSight(p, chosenTarget.position, chosenTarget.entId || 0)) {
        cmd.mode = "hold";
        cmd.hasAimTarget = true;
        cmd.aimTarget = chosenTarget.position;
        cmd.targetEnt = chosenTarget.entId || 0;
        cmd.weaponPref = "primary";
        cmd.sprintKnifeAllowed = false;
        cmd.fire = true;
        meta.activeSubGoal = "break_progression";
        return cmd;
      }
      if (chosenPlan) {
        applySubGoalToCommand(cmd, p, meta, chosenPlan, chosenTarget.position, false);
        return cmd;
      }
    }
    if (chosenTarget.classname === "func_button" && chosenTarget.activationMethod === "shoot" &&
        objDist <= 450 && hasSight(p, chosenTarget.position, chosenTarget.entId)) {
      cmd.mode = "hold";
      cmd.hasAimTarget = true;
      cmd.aimTarget = chosenTarget.position;
      cmd.targetEnt = chosenTarget.entId;
      cmd.weaponPref = "primary";
      cmd.sprintKnifeAllowed = false;
      cmd.fire = true;
      meta.activeSubGoal = "shoot_button";
      return cmd;
    }
    if (objDist > 85) {
      applySubGoalToCommand(cmd, p, meta, chosenPlan, chosenTarget.position, false);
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
      return cmd;
    }
    meta.buttonUseStart = 0;
  } else {
    meta.buttonUseStart = 0;
    meta.activeTargetKey = "";
    for (const pt of triedPartial) {
      if (pt && pt.key) {
        meta.blockedTargets[pt.key] = now + 8.0;
      }
    }

    // Try following a reachable bot teammate who is further along toward objective.
    // Human-controlled players must never become bot follow targets.
    const refPos = (snap.escapeObj && snap.escapeObj.position) || (snap.obj && snap.obj.position);
    const allies = [];
    for (const h of snap.aliveHumans) {
      if (!h || h.id === id) continue;
      if (!refPos || !h.bot) continue;
      if (reze.vec.distance(p.origin, h.origin) <= 140) continue;
      const rank = reze.vec.distance(h.origin, refPos);
      allies.push({ h, rank });
    }
    const ownRank = refPos ? reze.vec.distance(p.origin, refPos) : 0;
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
      if (allyPlan?.valid && !allyPlan.partial) {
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
  if (zmPlan && zmPlan.partial && bs && bs.stuckTime >= 2.4) {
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

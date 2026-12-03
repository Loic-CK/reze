import * as reze from "reze";
import * as cfg from "../../core/config.js";
import * as core from "../../core/engine.js";
import * as director from "../../modules/director.js";
import * as mapprofile from "../../modules/mapprofile.js";
import * as bosses from "../bosses.js";
import { clamp, state, targetKey } from "./runtime.js";

const bridgeSafetyCache = new Map();
const kBridgeSafetyCacheTtl = 2.0;

export function clearBridgeSafetyCache() {
  bridgeSafetyCache.clear();
}

export function cacheMapNavigationHints() {
  clearBridgeSafetyCache();
  state.mapObjectives = [];
  state.mapSpawns = [];
  state.progressionTargets = [];
  state.completedTargets.clear();
  state.buttonPressedUntil.clear();
  const prof = mapprofile.ensureProfile();
  if (prof && Array.isArray(prof.stages)) {
    for (const st of prof.stages) {
      if (st && st.position) {
        state.mapObjectives.push({
          position: { ...st.position },
          targetname: st.targetname || "",
          classname: st.classname || "",
          isEscape: Boolean(st.isEscape),
          order: Number(st.order || 0),
        });
      }
    }
    state.mapObjectives.sort((a, b) => a.order - b.order);
  }
  const bspData = reze.bsp.getMapData();
  if (bspData && bspData.valid && Array.isArray(bspData.entities)) {
    for (const ent of bspData.entities) {
      if (ent.classname === "info_player_start" || ent.classname === "info_player_deathmatch") {
        state.mapSpawns.push({ ...ent.origin });
      }
    }
  }
  if (reze.bots && typeof reze.bots.getProgressionTargets === "function") {
    state.progressionTargets = reze.bots.getProgressionTargets() || [];
  }
}

export function getCurrentObjectivePoint() {
  if (state.mapObjectives.length === 0) return null;
  const stageIdx = Math.max(0, Math.min(state.mapObjectives.length - 1, director.getStage() - 1));
  return state.mapObjectives[stageIdx] || state.mapObjectives[state.mapObjectives.length - 1];
}

export function pickRoamPoint(botOrigin, meta, now) {
  if (meta.roamTarget && now < meta.roamUntil && reze.vec.distance(botOrigin, meta.roamTarget) > 72) {
    return meta.roamTarget;
  }
  if (reze.bots && typeof reze.bots.pickRoamTarget === "function") {
    const meshTarget = reze.bots.pickRoamTarget(botOrigin);
    if (meshTarget && reze.vec.distance(botOrigin, meshTarget) > 96) {
      meta.roamTarget = meshTarget;
      meta.roamUntil = now + 6.5;
      return meshTarget;
    }
  }
  if (state.mapSpawns.length > 1) {
    const sp = state.mapSpawns[Math.floor(Math.random() * state.mapSpawns.length)];
    if (reze.vec.distance(botOrigin, sp) > 96) {
      meta.roamTarget = sp;
      meta.roamUntil = now + 6.0;
      return sp;
    }
  }
  const ang = Math.random() * Math.PI * 2;
  const cand = {
    x: botOrigin.x + Math.cos(ang) * 320,
    y: botOrigin.y + Math.sin(ang) * 320,
    z: botOrigin.z,
  };
  meta.roamTarget = cand;
  meta.roamUntil = now + 3.5;
  return cand;
}

export function buildWorldSnapshot(now = reze.server.gameTime) {
  const aliveHumans = [];
  const aliveZombies = [];
  for (const p of reze.players.alive()) {
    if (core.isHuman(p.id)) aliveHumans.push(p);
    else if (core.isZombie(p.id)) aliveZombies.push(p);
  }

  const activeBossList = [];
  for (const b of bosses.getActiveBosses()) {
    if (b && b.state === "active" && b.entId > 0) {
      const e = reze.entities.byId(b.entId);
      if (e && e.valid) {
        activeBossList.push({ entId: b.entId, origin: e.origin, hp: b.curHp || e.health });
      }
    }
  }
  const dirBoss = director.getBossState();
  if (dirBoss && dirBoss.active && dirBoss.ent > 0) {
    const e = reze.entities.byId(dirBoss.ent);
    if (e && e.valid) {
      activeBossList.push({ entId: dirBoss.ent, origin: e.origin, hp: dirBoss.hp });
    }
  }

  const activeLasers =
    reze.lasers && typeof reze.lasers.list === "function" ? reze.lasers.list() : [];
  const botWorld =
    reze.bots && typeof reze.bots.getWorldSnapshot === "function"
      ? reze.bots.getWorldSnapshot()
      : null;
  const defend = director.getDefendState();
  if (
    state.progressionTargets.length === 0 &&
    reze.bots &&
    typeof reze.bots.getProgressionTargets === "function"
  ) {
    state.progressionTargets = reze.bots.getProgressionTargets() || [];
  }

  if (aliveHumans.length > 0 && Array.isArray(state.progressionTargets) && state.progressionTargets.length > 0) {
    for (const t of state.progressionTargets) {
      if (!t || t.isEscape || t.kind !== "objective" || !t.position) continue;
      const k = targetKey(t);
      if (state.completedTargets.has(k)) continue;
      for (const h of aliveHumans) {
        const dXY = Math.hypot(h.origin.x - t.position.x, h.origin.y - t.position.y);
        if (dXY <= 140 && Math.abs(h.origin.z - t.position.z) <= 96) {
          state.completedTargets.add(k);
          break;
        }
      }
    }
  }

  const humanTargets = getCandidateHumanTargets(botWorld, now);
  const obj = humanTargets[0] || getCurrentObjectivePoint();
  const escapeObj =
    state.mapObjectives.find((o) => o && o.isEscape) ||
    (state.mapObjectives.length > 0 ? state.mapObjectives[state.mapObjectives.length - 1] : null);

  return {
    aliveHumans,
    aliveZombies,
    activeBossList,
    activeLasers,
    botWorld,
    defend,
    obj,
    humanTargets,
    escapeObj,
  };
}

export function getCandidateHumanTargets(botWorld, now = reze.server.gameTime) {
  const candidates = [];
  if (Array.isArray(state.progressionTargets) && state.progressionTargets.length > 0) {
    const brkByBsp = new Map();
    const btnByBsp = new Map();
    const vehByBsp = new Map();
    if (botWorld && botWorld.valid) {
      for (const b of botWorld.breakables || []) brkByBsp.set(b.bspIndex, b);
      for (const btn of botWorld.buttons || []) btnByBsp.set(btn.bspIndex, btn);
      for (const v of botWorld.vehicles || []) vehByBsp.set(v.bspIndex, v);
    }

    for (const t of state.progressionTargets) {
      if (!t || !t.position) continue;
      const key = targetKey(t);
      if (t.kind === "breakable") {
        const wb = brkByBsp.get(t.bspIndex);
        if (wb && (wb.isBroken || wb.triggerOnly)) continue;
        candidates.push({
          key,
          position: t.position,
          classname: "func_breakable",
          entId: wb?.entId || t.entId || 0,
          targetname: t.label,
          isEscape: t.isEscape,
        });
        continue;
      }
      if (t.kind === "button") {
        const wbtn = btnByBsp.get(t.bspIndex);
        if (wbtn && (wbtn.onCooldown || !wbtn.isUsable)) continue;
        if (wbtn?.method === "trigger") continue;
        if ((state.buttonPressedUntil.get(key) || 0) > now) continue;
        candidates.push({
          key,
          position: t.position,
          classname: "func_button",
          activationMethod: wbtn?.method || "use",
          entId: wbtn?.entId || t.entId || 0,
          targetname: t.label,
          isEscape: t.isEscape,
        });
        continue;
      }
      if (t.kind === "vehicle") {
        const wv = vehByBsp.get(t.bspIndex);
        if (wv && wv.reachedDestination) continue;
        candidates.push({
          key,
          position: wv ? wv.boardPoint : t.position,
          classname: "func_tracktrain",
          targetname: t.label,
          isEscape: t.isEscape,
        });
        continue;
      }
      const matchingBreakable = brkByBsp.get(t.bspIndex);
      if (matchingBreakable &&
          !matchingBreakable.isBroken &&
          !matchingBreakable.triggerOnly) {
        candidates.push({
          key,
          position: t.position,
          classname: "func_breakable",
          entId: matchingBreakable.entId || t.entId || 0,
          targetname: t.label,
          isEscape: t.isEscape,
        });
        continue;
      }
      const matchingButton = btnByBsp.get(t.bspIndex);
      if (matchingButton &&
          !matchingButton.onCooldown &&
          matchingButton.isUsable &&
          matchingButton.method === "shoot") {
        candidates.push({
          key,
          position: t.position,
          classname: "func_button",
          activationMethod: "shoot",
          entId: matchingButton.entId || t.entId || 0,
          targetname: t.label,
          isEscape: t.isEscape,
        });
        continue;
      }
      if (!t.isEscape && state.completedTargets.has(key)) continue;
      candidates.push({
        key,
        position: t.position,
        classname: "objective",
        targetname: t.label,
        isEscape: t.isEscape,
      });
    }
  }

  if (candidates.length === 0) {
    const curObj = getCurrentObjectivePoint();
    if (curObj && curObj.position) {
      candidates.push({
        key: targetKey({ kind: "objective", bspIndex: -1, position: curObj.position }),
        ...curObj,
      });
    } else if (Array.isArray(state.progressionTargets) && state.progressionTargets.length > 0) {
      const last = state.progressionTargets[state.progressionTargets.length - 1];
      if (last && last.position) {
        candidates.push({
          key: targetKey(last),
          position: last.position,
          classname: "objective",
          targetname: last.label,
          isEscape: last.isEscape,
        });
      }
    }
  }
  return candidates;
}

export function selectHumanProgressionTarget(botWorld, now = reze.server.gameTime) {
  const candidates = getCandidateHumanTargets(botWorld, now);
  return candidates[0] || null;
}

export function pointInsideBox(p, bMin, bMax, margin = 20) {
  return (
    p.x >= bMin.x - margin &&
    p.x <= bMax.x + margin &&
    p.y >= bMin.y - margin &&
    p.y <= bMax.y + margin &&
    p.z >= bMin.z - margin &&
    p.z <= bMax.z + margin
  );
}

export function getCachedNavPlan(meta, from, to, opts, now, bs) {
  if (!reze.bots || typeof reze.bots.planPath !== "function") return null;
  opts = {
    ...opts,
    preferWaterEdges: opts.preferWaterEdges === true,
    allowDoubleJump: !opts.isZombie && Boolean(cfg.get("movement.human_double_jump", true)),
  };
  const gx = Math.round(to.x / 64);
  const gy = Math.round(to.y / 64);
  const gz = Math.round(to.z / 64);
  const target = String(opts.targetKey || "route");
  const goalKey = [
    opts.isZombie ? "Z" : "H",
    opts.stage || 0,
    gx, gy, gz,
    opts.preferFlank ? 1 : 0,
    opts.allowTeleports ? 1 : 0,
    opts.allowVehicles ? 1 : 0,
    opts.allowDoubleJump ? 1 : 0,
    opts.preferWaterEdges ? 1 : 0,
    Math.round(opts.botDps || 160),
    opts.maxSubGoalDepth ?? 3,
    opts.currentGroundEnt || 0,
    target,
  ].join(":");
  const stuck = bs && bs.stuckTime >= 1.2;
  const plannerNow = Number(reze.server.realTime);
  const deadlineReached =
    Number.isFinite(plannerNow) &&
    state.plannerDeadlineMs > 0 &&
    plannerNow * 1000 >= state.plannerDeadlineMs;

  const wps = meta.navPlan && Array.isArray(meta.navPlan.waypoints) ? meta.navPlan.waypoints : [];
  const nearEnd = wps.length > 0 && meta.navWpIdx >= wps.length - 1;
  if (
    !stuck &&
    !nearEnd &&
    meta.navPlan &&
    meta.navGoalKey === goalKey &&
    now - meta.navPlanAt < 1.0
  ) {
    meta.navQueryDeferred = false;
    return meta.navPlan;
  }

  if (state.navQueriesLeft <= 0 || deadlineReached) {
    meta.navQueryDeferred = true;
    return meta.navGoalKey === goalKey && now - meta.navPlanAt < 1.5 ? meta.navPlan : null;
  }
  state.navQueriesLeft -= 1;
  meta.navQueryDeferred = false;
  const plan = reze.bots.planPath(from, to, opts);
  if (plan?.valid && Array.isArray(plan.waypoints) && plan.waypoints.length > 0) {
    const last = plan.waypoints[plan.waypoints.length - 1];
    const before = plan.waypoints.length > 1
      ? plan.waypoints[plan.waypoints.length - 2]
      : from;
    const direction = reze.vec.normalize(reze.vec.sub(last, before));
    meta.lastRouteTargetKey = String(opts.targetKey || "");
    meta.lastRouteDirection = { ...direction };
    const kinds = Array.isArray(plan.waypointKinds) ? plan.waypointKinds : [];
    for (let i = plan.waypoints.length - 1; i >= 0; i--) {
      if (Math.abs(plan.waypoints[i].z - to.z) > 192) continue;
      if (meta.lastDryWaypoint &&
          meta.lastDryTargetKey === String(opts.targetKey || "") &&
          plan.waypoints[i].z < meta.lastDryWaypoint.z - 32) continue;
      meta.lastDryTargetKey = String(opts.targetKey || "");
      meta.lastDryWaypoint = { ...plan.waypoints[i] };
      break;
    }
    for (let i = plan.waypoints.length - 1; i >= 0; i--) {
      if (kinds[i] === "swim") continue;
      if (Math.abs(plan.waypoints[i].z - to.z) > 192) continue;
      meta.lastSafeTargetKey = String(opts.targetKey || "");
      meta.lastSafeWaypoint = { ...plan.waypoints[i] };
      break;
    }
  }
  meta.navPlan = plan;
  meta.navPlanAt = now;
  meta.navGoalKey = goalKey;
  meta.navWpIdx = 0;
  return plan;
}

function currentNarrowSegment(meta) {
  const plan = meta?.navPlan;
  const flags = plan?.waypointNarrow;
  const waypoints = plan?.waypoints;
  if (!Array.isArray(flags) || !Array.isArray(waypoints) || flags.length < waypoints.length) return null;
  const idx = clamp(meta.navWpIdx || 0, 0, waypoints.length - 1);
  if (!flags[idx]) return null;
  let first = idx;
  let last = idx;
  while (first > 0 && flags[first - 1]) first -= 1;
  while (last + 1 < waypoints.length && flags[last + 1]) last += 1;
  const a = waypoints[first];
  const b = waypoints[last];
  if (!a || !b) return null;
  return {
    key: [a, b].map((p) =>
      `${Math.round(p.x / 8)},${Math.round(p.y / 8)},${Math.round(p.z / 8)}`).join(">"),
    exitIndex: last,
  };
}

export function coordinateNarrowCrossings(managed, now) {
  for (const id of managed) {
    const meta = state.botMeta[id];
    const p = reze.players.byId(id);
    if (!meta || !p?.connected || !p.alive || meta.externalControl) continue;
    if (meta.lastCommand && meta.lastCommand.hasMoveGoal === false) {
      meta.narrowSegment = "";
      meta.narrowLeader = 0;
      meta.narrowExitIndex = -1;
      meta.narrowGoalKey = "";
      continue;
    }
    const segment = currentNarrowSegment(meta);
    if (!segment) {
      if (meta.narrowSegment &&
          meta.narrowGoalKey === meta.navGoalKey &&
          meta.navWpIdx > meta.narrowExitIndex) {
        meta.narrowSegmentsCrossed = (meta.narrowSegmentsCrossed || 0) + 1;
        if (meta.firstNarrowCrossedAt < 0) meta.firstNarrowCrossedAt = now;
      }
      meta.narrowSegment = "";
      meta.narrowLeader = 0;
      meta.narrowExitIndex = -1;
      meta.narrowGoalKey = "";
      continue;
    }
    meta.narrowSegment = segment.key;
    meta.narrowLeader = id;
    meta.narrowExitIndex = segment.exitIndex;
    meta.narrowGoalKey = meta.navGoalKey;
  }
}

export function advanceAndPickWaypoint(meta, origin, waypoints, fallbackPos) {
  if (!Array.isArray(waypoints) || waypoints.length === 0) {
    return fallbackPos;
  }
  let idx = clamp(meta.navWpIdx || 0, 0, waypoints.length - 1);
  while (idx < waypoints.length - 1) {
    const wp = waypoints[idx];
    const kind = meta.navPlan?.waypointKinds?.[idx] || "walk";
    const nextKind = meta.navPlan?.waypointKinds?.[idx + 1] || "walk";
    const transition = kind !== "walk" || nextKind !== "walk";
    const swimTransition = kind === "swim" || nextKind === "swim";
    const distXY = Math.hypot(wp.x - origin.x, wp.y - origin.y);
    const dz = Math.abs(wp.z - origin.z);
    if (distXY <= (transition ? 24 : 72) &&
        dz <= (swimTransition ? 56 : transition ? 24 : 96)) {
      idx += 1;
      continue;
    }
    const nextWp = waypoints[idx + 1];
    const dCur = reze.vec.distance(origin, wp);
    const dNext = reze.vec.distance(origin, nextWp);
    if (!transition && dNext + 32 < dCur && dCur < 180 && Math.abs(nextWp.z - origin.z) <= 72) {
      idx += 1;
      continue;
    }
    break;
  }
  meta.navWpIdx = idx;
  return waypoints[idx] || fallbackPos;
}

export function applySubGoalToCommand(cmd, p, meta, plan, fallbackGoal, isZombie) {
  if (!plan || !plan.valid || !Array.isArray(plan.waypoints) || plan.waypoints.length === 0) {
    cmd.mode = "hold";
    cmd.hasMoveGoal = false;
    cmd.weaponPref = isZombie ? "knife" : "primary";
    meta.activeSubGoal = "await_route";
    return;
  }
  const sg =
    plan && Array.isArray(plan.subGoals) && plan.subGoals.length > 0
      ? plan.subGoals[0]
      : null;
  meta.activeSubGoal = sg ? `${sg.action}:${sg.label || ""}` : "move_to";

  if (!sg || sg.action === "move_to") {
    cmd.mode = "run_to";
    cmd.moveGoal = advanceAndPickWaypoint(meta, p.origin, plan ? plan.waypoints : null, fallbackGoal);
    cmd.hasMoveGoal = true;
    cmd.sprintKnifeAllowed = true;
    return;
  }

  if (sg.action === "break") {
    const dist = reze.vec.distance(p.origin, sg.position);
    const range = isZombie ? 78 : 420;
    if (dist <= range && hasSight(p, sg.position, sg.entId || 0)) {
      cmd.mode = isZombie ? "run_to" : "hold";
      cmd.moveGoal = sg.position;
      cmd.hasMoveGoal = isZombie;
      cmd.hasAimTarget = true;
      cmd.aimTarget = sg.position;
      cmd.targetEnt = sg.entId || 0;
      cmd.fire = true;
      cmd.altFire = isZombie;
      cmd.weaponPref = isZombie ? "knife" : "primary";
      cmd.sprintKnifeAllowed = false;
    } else {
      cmd.mode = "run_to";
      cmd.moveGoal = advanceAndPickWaypoint(meta, p.origin, plan.waypoints, sg.position);
      cmd.hasMoveGoal = true;
      cmd.sprintKnifeAllowed = true;
    }
    return;
  }

  if (sg.action === "press") {
    const dist = reze.vec.distance(p.origin, sg.position);
    if (sg.activationMethod === "shoot") {
      if (dist <= (isZombie ? 74 : 450) && hasSight(p, sg.position, sg.entId || 0)) {
        cmd.mode = "hold";
        cmd.hasAimTarget = true;
        cmd.aimTarget = sg.position;
        cmd.targetEnt = sg.entId || 0;
        cmd.fire = true;
        cmd.weaponPref = isZombie ? "knife" : "primary";
        cmd.sprintKnifeAllowed = false;
      } else {
        cmd.mode = "run_to";
        cmd.moveGoal = advanceAndPickWaypoint(meta, p.origin, plan.waypoints, sg.position);
        cmd.hasMoveGoal = true;
        cmd.sprintKnifeAllowed = true;
      }
      return;
    }
    if (sg.activationMethod === "touch") {
      cmd.mode = "run_to";
      cmd.moveGoal = advanceAndPickWaypoint(meta, p.origin, plan.waypoints, sg.position);
      cmd.hasMoveGoal = true;
      cmd.sprintKnifeAllowed = true;
      return;
    }
    if (dist <= 74 && hasSight(p, sg.position, sg.entId || 0)) {
      cmd.mode = dist > 48 ? "run_to" : "hold";
      cmd.moveGoal = sg.position;
      cmd.hasMoveGoal = dist > 48;
      cmd.hasAimTarget = true;
      cmd.aimTarget = sg.position;
      cmd.use = Math.floor(reze.server.gameTime * 4) % 2 === 0;
      if (cmd.use) {
        state.buttonPressedUntil.set(
          targetKey({ kind: "button", bspIndex: sg.bspIndex, position: sg.position }),
          reze.server.gameTime + 1.5
        );
      }
    } else {
      cmd.mode = "run_to";
      cmd.moveGoal = advanceAndPickWaypoint(meta, p.origin, plan.waypoints, sg.position);
      cmd.hasMoveGoal = true;
      cmd.sprintKnifeAllowed = true;
    }
    return;
  }

  if (sg.action === "board" || sg.action === "teleport") {
    cmd.mode = "run_to";
    cmd.moveGoal = advanceAndPickWaypoint(meta, p.origin, plan.waypoints, sg.position);
    cmd.hasMoveGoal = true;
    cmd.sprintKnifeAllowed = true;
    return;
  }
  if (sg.action === "ride") {
    cmd.mode = "ride_entity";
    cmd.rideEnt = sg.entId || 0;
    cmd.moveGoal = sg.position;
    cmd.hasMoveGoal = true;
    cmd.sprintKnifeAllowed = false;
    return;
  }
  cmd.mode = "hold";
  cmd.weaponPref = isZombie ? "knife" : "primary";
  cmd.sprintKnifeAllowed = false;
}

export function hasSight(p, point, targetId = 0) {
  const eye = reze.vec.add(p.origin, p.viewOfs || { x: 0, y: 0, z: 17 });
  const tr = reze.entities.traceLine(eye, point, p.id, false);
  return Boolean(tr && !tr.startSolid && !tr.allSolid && (tr.fraction >= 0.98 || (targetId > 0 && tr.hitEnt === targetId)));
}

export function applyTraversal(cmd, meta, p) {
  if (!cmd.hasMoveGoal || !meta.navPlan?.waypointKinds) return;
  const wp = meta.navPlan.waypoints[meta.navWpIdx];
  if (!wp || reze.vec.distance(wp, cmd.moveGoal) > 1) return;
  const kind = meta.navPlan.waypointKinds[meta.navWpIdx];
  if (kind === "swim" ||
      meta.navPlan.waypointKinds.slice(meta.navWpIdx, meta.navWpIdx + 4).includes("swim")) {
    meta.waterRouteActive = true;
  }
  const narrow = meta.navPlan.waypointNarrow?.[meta.navWpIdx] === true;
  const nextNarrow = meta.navPlan.waypointNarrow?.[(meta.navWpIdx || 0) + 1] === true;
  cmd.narrowTraversal = narrow || nextNarrow;
  if (cmd.narrowTraversal) {
    cmd.sprintKnifeAllowed = false;
  }
  if (kind === "crouch") { cmd.crouch = true; cmd.mode = "crouch_vent"; }
  else if (kind === "ladder") cmd.mode = "climb_ladder";
  else if (kind === "swim") cmd.mode = "swim";
  else if ((kind === "jump" || kind === "double_jump") && reze.vec.distance(p.origin, wp) < 180) {
    cmd.jump = true;
    cmd.doubleJump = kind === "double_jump" && !core.isZombie(p.id) && Boolean(cfg.get("movement.human_double_jump", true));
  }
}

export function findActiveEscapeVehicle(pOrigin, botWorld) {
  if (!botWorld || !botWorld.valid || !Array.isArray(botWorld.vehicles)) return null;
  let best = null;
  let bestDist = 1e9;
  for (const v of botWorld.vehicles) {
    if (!v.valid || !v.isEscapeVehicle || v.reachedDestination) continue;
    const d = reze.vec.distance(pOrigin, v.boardPoint);
    if (d < bestDist) {
      bestDist = d;
      best = v;
    }
  }
  return best;
}

export function evaluateSafeTacticalDenial(p, meta, snap) {
  if (meta.humanArch === "runner" || !snap.botWorld || !snap.botWorld.valid) return null;
  if (snap.aliveHumans.length === 0 || snap.aliveZombies.length === 0) return null;

  const refObj = snap.escapeObj || snap.obj;
  if (!refObj) return null;

  for (const brk of snap.botWorld.breakables) {
    if (brk.isBroken || brk.triggerOnly || brk.kind !== "denial_bridge") continue;
    const botDist = reze.vec.distance(p.origin, brk.center);
    if (botDist > 520) continue;

    const { dist: zmDist } = findNearestEntity(brk.center, snap.enemyZombies);
    if (zmDist > 450) continue;
    if (!hasSight(p, brk.center, brk.entId)) continue;
    if (assessBridgeSafety(brk, snap, 0.8) === true) {
      return {
        kind: "bridge",
        entId: brk.entId,
        position: brk.center,
        label: brk.targetname || "denial_bridge",
      };
    }
  }
  return null;
}

export function assessBridgeSafety(bridge, snap, requiredRatio) {
  const goal = (snap.escapeObj || snap.obj)?.position;
  if (!goal || snap.aliveHumans.length === 0) return null;
  const opts = { stage: director.getStage(), isZombie: false };
  const stage = opts.stage;
  const key = [
    bridge.entId || bridge.bspIndex || 0,
    stage,
    Math.round(goal.x / 64),
    Math.round(goal.y / 64),
    Math.round(goal.z / 64),
  ].join(":");
  const now = reze.server.gameTime;

  for (const [cachedKey, cached] of bridgeSafetyCache) {
    if (now - cached.usedAt > 4) bridgeSafetyCache.delete(cachedKey);
  }
  let assessment = bridgeSafetyCache.get(key);
  if (!assessment) {
    assessment = {
      bridgeCost: null,
      bridgeKnown: false,
      bridgeCheckedAt: -1,
      generation: 0,
      players: new Map(),
      usedAt: now,
    };
    bridgeSafetyCache.set(key, assessment);
  }
  assessment.usedAt = now;
  if (now - assessment.bridgeCheckedAt > kBridgeSafetyCacheTtl) {
    assessment.bridgeCost = null;
  }

  if (state.navQueriesLeft <= 0 && assessment.bridgeCost === null) return null;
  if (assessment.bridgeCost === null) {
    state.navQueriesLeft -= 1;
    const bridgePlan = reze.bots.planPath(bridge.center, goal, opts);
    assessment.bridgeKnown = Boolean(bridgePlan.valid && !bridgePlan.partial);
    assessment.bridgeCost = assessment.bridgeKnown ? bridgePlan.totalCost : -1;
    assessment.bridgeCheckedAt = now;
    assessment.generation += 1;
    assessment.players.clear();
  }
  if (!assessment.bridgeKnown || !Number.isFinite(assessment.bridgeCost)) return null;

  let safe = 0;
  let complete = true;
  for (const h of snap.aliveHumans) {
    if (pointInsideBox(h.origin, bridge.absMin, bridge.absMax, 48)) return false;

    const positionKey = [
      Math.round(h.origin.x / 48),
      Math.round(h.origin.y / 48),
      Math.round(h.origin.z / 32),
    ].join(":");
    let playerRoute = assessment.players.get(h.id);
    if (!playerRoute || playerRoute.generation !== assessment.generation ||
        playerRoute.positionKey !== positionKey ||
        now - playerRoute.checkedAt > kBridgeSafetyCacheTtl) {
      if (state.navQueriesLeft <= 0) {
        complete = false;
        continue;
      }
      state.navQueriesLeft -= 1;
      const path = reze.bots.planPath(h.origin, goal, opts);
      playerRoute = {
        positionKey,
        generation: assessment.generation,
        checkedAt: now,
        known: Boolean(path.valid && !path.partial),
        ahead: Boolean(path.valid && !path.partial &&
          path.totalCost + 96 < assessment.bridgeCost),
      };
      assessment.players.set(h.id, playerRoute);
    }
    if (!playerRoute.known) return null;
    if (playerRoute.ahead) safe += 1;
    else if (!h.bot) return false;
  }
  if (!complete) return null;
  return safe / snap.aliveHumans.length >= requiredRatio;
}

export function findNearestEntity(origin, list) {
  let best = null;
  let bestDist = 1e9;
  for (const item of list) {
    const d = reze.vec.distance(origin, item.origin);
    if (d < bestDist) {
      bestDist = d;
      best = item;
    }
  }
  return { item: best, dist: bestDist };
}

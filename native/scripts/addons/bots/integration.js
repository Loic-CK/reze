import * as reze from "reze";
import * as cfg from "../../core/config.js";
import * as core from "../../core/engine.js";
import * as director from "../../modules/director.js";
import * as economy from "../../modules/economy.js";
import * as bosses from "../bosses.js";
import * as weapons from "../weapons.js";
import {
  BOSS_LOADOUT,
  HUMAN_LOADOUTS,
  MAX_SLOTS,
  PLANNER_BATCH_SIZE,
  SKILL_PROFILES,
  clamp,
  createDefaultMeta,
  hasBotsApi,
  numberSetting,
  state,
} from "./runtime.js";
import * as combat from "./combat.js";
import * as botEconomy from "./economy.js";
import * as lifecycle from "./lifecycle.js";
import * as objectives from "./objectives.js";
import * as planning from "./planning.js";

function hasActiveBossFight() {
  const active = bosses.getActiveBosses();
  if (Array.isArray(active) && active.some((boss) => boss?.state === "active" && boss.entId > 0)) {
    return true;
  }
  const bossState = director.getBossState();
  return Boolean(bossState?.active && bossState.ent > 0);
}

function preferredHumanLoadout(meta, bossActive = false) {
  const loadout = bossActive
    ? BOSS_LOADOUT
    : HUMAN_LOADOUTS[meta?.humanArch] || HUMAN_LOADOUTS.flex;
  return {
    kind: bossActive ? "boss" : meta?.humanArch || "flex",
    primaryKeys: loadout.primaryKeys,
    secondaryKeys: loadout.secondaryKeys,
  };
}

function syncAdaptiveLoadout(id, meta, bossActive) {
  if (bossActive || meta.loadoutKind === "boss") {
    const preferred = preferredHumanLoadout(meta, bossActive);
    if (meta.loadoutKind !== preferred.kind &&
        weapons.switchBotLoadout(id, preferred.primaryKeys, preferred.secondaryKeys)) {
      meta.loadoutKind = preferred.kind;
    }
  }
}

function plannerNowMs() {
  const realTime = Number(reze.server.realTime);
  return Number.isFinite(realTime) ? realTime * 1000 : Date.now();
}

function updatePlannerBackpressure(startedAt, maxBatch) {
  const elapsedMs = Math.max(0, plannerNowMs() - startedAt);
  state.plannerDurationEmaMs = state.plannerDurationEmaMs > 0
    ? state.plannerDurationEmaMs * 0.7 + elapsedMs * 0.3
    : elapsedMs;
  const emulated = state.watchdogScale > 1;
  const pressureMs = emulated ? 180 : 12;
  const recoveryMs = emulated ? 60 : 4;
  if (state.plannerDurationEmaMs > pressureMs) {
    state.plannerBatch = Math.max(1, state.plannerBatch - 1);
  } else if (state.plannerDurationEmaMs < recoveryMs) {
    state.plannerBatch = Math.min(maxBatch, state.plannerBatch + 1);
  }
}

function rememberCommand(id, meta, cmd, now) {
  meta.lastCommand = {
    ...cmd,
    moveGoal: cmd.moveGoal ? { ...cmd.moveGoal } : cmd.moveGoal,
    aimTarget: cmd.aimTarget ? { ...cmd.aimTarget } : cmd.aimTarget,
  };
  meta.lastCommandAt = now;
  reze.bots.setCommand(id, cmd);
}

function renewWaitingCommands(managed, planned, inHold, now) {
  for (const id of managed) {
    if (planned.has(id)) continue;
    const meta = state.botMeta[id];
    if (!meta || meta.externalControl || now - meta.lastCommandAt < 0.75) continue;
    const p = reze.players.byId(id);
    if (!p?.connected || !p.alive) continue;
    const cmd = inHold
      ? {
          mode: "hold",
          fire: false,
          altFire: false,
          use: false,
          hasMoveGoal: false,
          hasAimTarget: false,
          jump: false,
          doubleJump: false,
        }
      : meta.lastCommand;
    if (!cmd) continue;
    rememberCommand(id, meta, cmd, now);
  }
}

export function runStaggeredPlanner(now) {
  if (!hasBotsApi() || !state.botCfg.enabled) return;
  const st = core.getState();
  if (st === core.State.ROUND_END) {
    lifecycle.stopAllCommands();
    return;
  }

  const managed = reze.bots.list();
  if (managed.length === 0) return;

  const startedAt = plannerNowMs();
  const snap = objectives.buildWorldSnapshot(now);
  state.lastWorldSnapshot = snap;
  state.navQueriesLeft = 10;
  const inHold = core.isCountdownHold();
  const emulated = state.watchdogScale > 1;
  const maxBatch = emulated ? Math.min(3, PLANNER_BATCH_SIZE) : PLANNER_BATCH_SIZE;
  const batch = Math.min(clamp(state.plannerBatch, 1, maxBatch), managed.length);
  state.plannerDeadlineMs = startedAt + (emulated ? 250 : 12);
  let considered = 0;
  const planned = new Set();

  for (let i = 0; i < batch; i++) {
    considered += 1;
    const idx = (state.plannerCursor + i) % managed.length;
    const id = managed[idx];
    const p = reze.players.byId(id);
    if (!p || !p.connected || !p.alive) continue;

    let meta = state.botMeta[id];
    if (!meta) {
      meta = createDefaultMeta();
      state.botMeta[id] = meta;
    }
    if (meta.externalControl) {
      planned.add(id);
      continue;
    }
    planned.add(id);
    if (!meta.spawnOrigin) {
      meta.spawnOrigin = { ...p.origin };
    }
    const tier = SKILL_PROFILES[meta.tier] || SKILL_PROFILES.regular;
    const bs = reze.bots.getState(id);
    const nearbyKinds = meta.navPlan?.waypointKinds?.slice(
      meta.navWpIdx || 0, (meta.navWpIdx || 0) + 4
    ) || [];
    if (!bs?.inWater && bs?.activeMode !== "swim" && !nearbyKinds.includes("swim")) {
      meta.waterRouteActive = false;
    }
    if (core.isHuman(id)) syncAdaptiveLoadout(id, meta, snap.activeBossList.length > 0);
    if (now >= meta.nextHintAt) {
      meta.tacticalHint = reze.bots.getTacticalHint(p.origin, director.getStage(), core.isZombie(id));
      meta.nextHintAt = now + 2;
    }
    const perceived = combat.perceiveEnemies(p, meta, core.isZombie(id) ? snap.aliveHumans : snap.aliveZombies, now);
    const localSnap = { ...snap, enemyHumans: core.isZombie(id) ? perceived : [],
      enemyZombies: core.isZombie(id) ? [] : perceived };
    const cmd = core.isZombie(id)
      ? planning.planZombieBot(id, p, meta, tier, now, localSnap, bs)
      : planning.planHumanBot(id, p, meta, tier, now, localSnap, bs);
    if (!inHold) {
      objectives.applyTraversal(cmd, meta, p);
      botEconomy.planEquipment(p, meta, localSnap, now, cmd);
      combat.applyGrenadeCommand(cmd, p, meta, bs, now);
      combat.applyBossSurvival(cmd, p, meta, localSnap, now);
    }
    if (now < meta.blindUntil) {
      cmd.fire = cmd.altFire = false;
      cmd.targetEnt = 0;
      cmd.hasAimTarget = false;
    }
    if (inHold) {
      cmd.fire = false;
      cmd.altFire = false;
      cmd.mode = "hold";
      cmd.hasMoveGoal = false;
      cmd.use = false;
      cmd.jump = cmd.doubleJump = false;
      meta.grenade = null;
    }
    rememberCommand(id, meta, cmd, now);
    if (plannerNowMs() >= state.plannerDeadlineMs) break;
  }

  objectives.coordinateNarrowCrossings(managed, now);
  renewWaitingCommands(managed, planned, inHold, now);
  state.plannerCursor = (state.plannerCursor + considered) % managed.length;
  state.plannerDeadlineMs = 0;
  updatePlannerBackpressure(startedAt, maxBatch);
}

export function setAutomaticTrust(p) {
  if (!p || p.bot || p.hltv || !p.connected) return;
  const level = numberSetting("bots.learning.trusted_rpg_level", 15, 0, 100000);
  const trusted = numberSetting("bots.learning.trusted_weight", 2, 1, 2.5);
  const weight = state.trustOverrides.has(p.id) ? state.trustOverrides.get(p.id) : economy.getLevel(p.id) >= level ? trusted : 1;
  reze.bots.setPlayerTrust(p.id, weight);
}

export function queueOutcome(playerId, kind, position, aim, extra = {}) {
  const p = reze.players.byId(playerId);
  if (!p?.alive || p.bot || p.hltv || director.getAfkTime(playerId) > 6) return;
  const key = `${playerId}:${kind}`;
  if (state.pendingOutcomes.has(key)) return;
  state.pendingOutcomes.set(key, { playerId, kind, position: { ...position }, aim: { ...aim },
    stage: director.getStage(), team: core.getTeam(playerId), time: reze.server.gameTime, ...extra });
}

export function updateLearning(now) {
  reze.bots.setLearningContext(director.getStage(), state.botCfg.enabled && core.getState() === core.State.ACTIVE);
  for (const [ent, ev] of state.realThrows) if (now - ev.time > 10) state.realThrows.delete(ent);
  for (const [key, ev] of state.pendingOutcomes) {
    const p = reze.players.byId(ev.playerId);
    if (!p?.alive || p.bot || core.getTeam(p.id) !== ev.team || director.getStage() !== ev.stage) {
      state.pendingOutcomes.delete(key);
      continue;
    }
    if (now - ev.time < 6) continue;
    let success = true;
    if (ev.kind === "denial") {
      success = ev.humans.every((id) => {
        const h = reze.players.byId(id);
        return h?.alive && core.isHuman(id);
      }) && ev.zombies.some((before) => {
        const z = reze.players.byId(before.id);
        return z && (!z.alive || reze.vec.distance(z.origin, before.origin) < 128);
      });
    }
    if (success) reze.bots.recordOutcome(ev.playerId, ev.kind, ev.position, ev.aim, true);
    state.pendingOutcomes.delete(key);
  }
}

export function installLearningHooks() {
  reze.on("player_putinserver", setAutomaticTrust);
  core.on("econ_level_up", (ev) => setAutomaticTrust(reze.players.byId(ev.playerId ?? ev.id)));
  core.on("stage_changed", () => {
    objectives.clearBridgeSafetyCache();
    state.pendingOutcomes.clear();
    state.realThrows.clear();
    for (const meta of state.botMeta) if (meta) { meta.navPlan = null; meta.contacts = []; }
    updateLearning(reze.server.gameTime);
  });
  core.on("player_killed_post", (ev) => lifecycle.invalidateLearning(ev.victim));
  core.on("infect_post", (ev) => lifecycle.invalidateLearning(ev.victim));
  core.on("humanize_post", (ev) => lifecycle.invalidateLearning(ev.id));
  reze.on("player_blind", (ev) => {
    const meta = state.botMeta[ev.player?.id];
    if (meta && ev.alpha >= 180) meta.blindUntil = Math.max(meta.blindUntil, ev.untilTime);
  });
  reze.on("grenade_throw", (ev) => {
    if (ev.cancelled || !ev.player) return;
    const p = ev.player;
    if (state.botMeta[p.id]?.grenade) {
      state.botMeta[p.id].grenade = null;
      state.botMeta[p.id].lastNadeAt = reze.server.gameTime;
    }
    if (p.bot || p.hltv || !p.alive) return;
    const angles = p.viewAngles;
    const yaw = angles.y * Math.PI / 180, pitch = angles.x * Math.PI / 180;
    const aim = reze.vec.add(p.origin, { x: Math.cos(yaw) * Math.cos(pitch) * 512,
      y: Math.sin(yaw) * Math.cos(pitch) * 512, z: -Math.sin(pitch) * 512 });
    state.realThrows.set(ev.grenadeEnt, { playerId: p.id, position: { ...p.origin }, aim,
      time: reze.server.gameTime, team: core.getTeam(p.id) });
  });
  core.on("grenade_effect", (ev) => {
    const trace = state.realThrows.get(ev.grenadeEnt);
    if (trace && trace.playerId === ev.ownerId && ev.affectedCount > 0 && core.getTeam(trace.playerId) === trace.team) {
      queueOutcome(trace.playerId, "grenade", trace.position, trace.aim);
    }
    state.realThrows.delete(ev.grenadeEnt);
  });
  core.on("damage_dealt", (ev) => {
    const p = reze.players.byId(ev.attackerId);
    const target = reze.players.byId(ev.victimId);
    if (p?.alive && !p.bot && core.isHuman(p.id) && target && core.isZombie(target.id) &&
        reze.vec.length2D(p.velocity) < 160 && ev.damage > 0) {
      queueOutcome(p.id, "defend", p.origin, target.origin);
    }
  });
  reze.on("entity_breakable_killed", (ev) => {
    const p = ev.attacker;
    if (!p?.alive || p.bot || !state.lastWorldSnapshot || !core.isHuman(p.id)) return;
    const bridge = state.lastWorldSnapshot.botWorld?.breakables.find((b) => b.entId === ev.entity.id && b.kind === "denial_bridge");
    if (!bridge) return;
    const assessment = objectives.assessBridgeSafety(bridge, state.lastWorldSnapshot, 0.6);
    if (assessment === false) reze.bots.recordOutcome(p.id, "denial", p.origin, bridge.center, false);
    else if (assessment === true) queueOutcome(p.id, "denial", p.origin, bridge.center, {
      humans: state.lastWorldSnapshot.aliveHumans.map((h) => h.id),
      zombies: state.lastWorldSnapshot.aliveZombies.map((z) => ({ id: z.id, origin: { ...z.origin } })),
    });
  });
  reze.on("player_take_damage", (ev) => {
    const p = ev.victim;
    if (!p || p.bot || !(ev.damageBits & 33) || ev.damage <= 0) return;
    reze.bots.recordOutcome(p.id, "hazard", p.origin, p.origin, true);
    lifecycle.invalidateLearning(p.id);
  });
}

export function drawDebug() {
  if (!state.debugPlayer || !state.debugSprite) return;
  const viewer = reze.players.byId(state.debugPlayer);
  if (!viewer || viewer.bot || viewer.hltv || !viewer.connected) { state.debugPlayer = 0; return; }
  const nearest = reze.bots.list().map((id) => ({ id, p: reze.players.byId(id) }))
    .filter((x) => x.p?.alive).sort((a, b) =>
      reze.vec.distance(viewer.origin, a.p.origin) - reze.vec.distance(viewer.origin, b.p.origin)).slice(0, 3);
  for (const { id, p } of nearest) {
    const meta = state.botMeta[id];
    const path = meta?.navPlan?.waypoints || [];
    let last = p.origin;
    for (const point of path.slice(meta?.navWpIdx || 0, (meta?.navWpIdx || 0) + 12)) {
      reze.fx.beamPointsTo(state.debugPlayer, last, point, state.debugSprite, 12, 3, { r: 60, g: 210, b: 255 });
      last = point;
    }
    viewer.centerText(`Bot ${p.name}: ${meta?.activeSubGoal || "idle"}`);
  }
}

export function handleConsoleCommands() {
  reze.registerCommand("reze_bot_trust", (args) => {
    const id = Number(args?.[0]), weight = Number(args?.[1]);
    const p = reze.players.byId(id);
    if (!Number.isInteger(id) || !p?.connected || p.bot || p.hltv ||
        !Number.isFinite(weight) || weight < 0 || weight > 2.5) {
      reze.server.print("[ReZE Bots] Usage: reze_bot_trust <real-player-slot> <0..2.5>");
      return;
    }
    reze.bots.setPlayerTrust(id, weight, true);
    state.trustOverrides.set(id, weight);
    reze.server.print(`[ReZE Bots] Learning trust for slot ${id}: ${weight}`);
  });
  reze.registerCommand("reze_bot_graph_reset", () => {
    reze.bots.resetMapGraph();
    objectives.clearBridgeSafetyCache();
    state.pendingOutcomes.clear();
    state.realThrows.clear();
    reze.server.print("[ReZE Bots] Current map's learned graph reset; BSP navigation retained.");
  });
  reze.registerCommand("reze_bot_learning", () => {
    reze.server.print(`[ReZE Bots Learning] ${JSON.stringify(reze.bots.getLearningStats())}`);
  });
  reze.registerCommand("reze_bot_debug", (args) => {
    const id = Number(args?.[0]);
    const p = id > 0 ? reze.players.byId(id) : null;
    if (id !== 0 && (!Number.isInteger(id) || !p?.connected || p.bot || p.hltv)) {
      reze.server.print("[ReZE Bots] Usage: reze_bot_debug <real-player-slot|0>");
      return;
    }
    state.debugPlayer = id;
    reze.server.print(`[ReZE Bots] Private path overlay ${id ? `enabled for slot ${id}` : "disabled"}.`);
  });
  reze.registerCommand("reze_bot_target_total", (args) => {
    const val = Number(args && args[0]);
    if (!Number.isFinite(val)) {
      reze.server.print(`[ReZE Bots] target_total=${state.targetTotalOverride >= 0 ? state.targetTotalOverride : state.botCfg.targetTotal}`);
      return;
    }
    state.targetTotalOverride = clamp(Math.trunc(val), 0, 32);
    state.quotaOverride = -1;
    reze.server.print(`[ReZE Bots] target_total set to ${state.targetTotalOverride}.`);
  });

  reze.registerCommand("reze_bot_quota", (args) => {
    const val = Number(args && args[0]);
    if (!Number.isFinite(val)) {
      reze.server.print(`[ReZE Bots] quota=${state.quotaOverride} (-1 = auto target_total)`);
      return;
    }
    state.quotaOverride = val < 0 ? -1 : clamp(Math.trunc(val), 0, 32);
    reze.server.print(`[ReZE Bots] quota set to ${state.quotaOverride}.`);
  });

  reze.registerCommand("reze_bot_add", (args) => {
    const teamArg = String((args && args[0]) || "ct").trim().toLowerCase();
    const tierArg = String((args && args[1]) || "").trim().toLowerCase();
    const team =
      teamArg === "t" || teamArg === "zm" || teamArg === "zombie" || teamArg === "terrorist"
        ? reze.CsTeam.Terrorist
        : reze.CsTeam.CT;
    const id = lifecycle.addBot(team, tierArg);
    if (id > 0) {
      const m = state.botMeta[id];
      reze.server.print(`[ReZE Bots] Added bot #${id} (tier=${m.tier}, h=${m.humanArch}, z=${m.zombieArch}).`);
    } else {
      reze.server.print("[ReZE Bots] Failed to add bot (server full or API unavailable).");
    }
  });

  reze.registerCommand("reze_bot_kick", (args) => {
    const sel = String((args && args[0]) || "all").trim();
    const n = lifecycle.kickBots(sel, "Kicked by admin");
    reze.server.print(`[ReZE Bots] Kicked ${n} managed bot(s).`);
  });

  reze.registerCommand("reze_bot_status", () => {
    const st = lifecycle.getStatus();
    let travelSum = 0;
    let travelMax = 0;
    let travelCnt = 0;
    for (const id of st.managedIds) {
      const p = reze.players.byId(id);
      const m = state.botMeta[id];
      if (p && p.alive && m && m.spawnOrigin) {
        const d = reze.vec.distance(m.spawnOrigin, p.origin);
        travelSum += d;
        if (d > travelMax) travelMax = d;
        travelCnt += 1;
      }
    }
    const travelAvg = travelCnt > 0 ? Math.round(travelSum / travelCnt) : 0;
    const narrowCrossed = st.managedIds.filter(
      (id) => (state.botMeta[id]?.narrowSegmentsCrossed || 0) > 0
    ).length;
    const progressed = st.managedIds.filter(
      (id) => (state.botMeta[id]?.progressionInteractions || 0) > 0
    ).length;
    reze.server.print(
      `[ReZE Bots] enabled=${st.enabled} external=${st.externalBotPlugin} ` +
        `managed=${st.managedCount} target_total=${st.targetTotal} quota=${st.quotaOverride} ` +
        `round_skip=${st.roundSkipEnabled}(${st.roundSkipGraceSec}s) ` +
        `travel_avg=${travelAvg} travel_max=${Math.round(travelMax)} ` +
        `narrow_crossed=${narrowCrossed} progressed=${progressed}`
    );
    for (const id of st.managedIds) {
      const p = reze.players.byId(id);
      const m = state.botMeta[id] || {};
      const bs = reze.bots.getState(id);
      const trav = p && p.alive && m.spawnOrigin ? Math.round(reze.vec.distance(m.spawnOrigin, p.origin)) : 0;
      const wpIndex = Math.min(m.navWpIdx || 0, Math.max(0, (m.navPlan?.waypoints?.length || 1) - 1));
      const nextWp = m.navPlan?.waypoints?.[wpIndex];
      const nextKind = m.navPlan?.waypointKinds?.[wpIndex] || "-";
      reze.server.print(
        `  #${id} ${(p ? p.name : "?").padEnd(16)} team=${p ? p.team : 0} alive=${p && p.alive ? 1 : 0} ` +
          `tier=${m.tier || "?"} arch=${m.humanArch || "?"}/${m.zombieArch || "?"} ` +
          `mode=${bs ? bs.activeMode : "?"} spd=${bs ? Math.round(bs.speed2D) : 0} trav=${trav} ` +
          `pos=${p ? `${Math.round(p.origin.x)},${Math.round(p.origin.y)},${Math.round(p.origin.z)}` : "?"} ` +
          `target=${m.activeTargetKey || "-"} cross=${m.narrowSegmentsCrossed || 0} ` +
          `goal=${m.activeSubGoal || "-"} ` +
          `narrow=${m.narrowSegment ? `active#${m.narrowLeader}` : "-"} ` +
          `wp=${m.navWpIdx || 0}/${m.navPlan?.waypoints?.length || 0}:` +
          `${nextWp ? `${Math.round(nextWp.x)},${Math.round(nextWp.y)},${Math.round(nextWp.z)}` : "-"}` +
          `/${nextKind} stuck=${bs ? bs.stuckTime.toFixed(1) : "0.0"} ` +
          `cmd=${m.lastCommand
            ? `${m.lastCommand.targetEnt || 0}/${m.lastCommand.hasAimTarget ? 1 : 0}/${m.lastCommand.fire ? 1 : 0}/${m.lastCommand.weaponPref || "-"}`
            : "-"} ` +
          `fire=${bs?.firing ? 1 : 0} vis=${bs?.targetVisible ? 1 : 0} aim=${bs ? bs.aimErrorDeg.toFixed(1) : "-"} ` +
          `replan=${m.lastRouteReplanAt >= 0 ? m.lastRouteReplanAt.toFixed(1) : "-"}`
      );
    }
  });

  reze.registerCommand("reze_bot_world", () => {
    if (!hasBotsApi() || typeof reze.bots.getWorldSnapshot !== "function") {
      reze.server.print("[ReZE Bots World] API unavailable.");
      return;
    }
    const w = reze.bots.getWorldSnapshot();
    const g = typeof reze.bots.getGraphStats === "function" ? reze.bots.getGraphStats() : null;
    reze.server.print(
      `[ReZE Bots World] map=${w.mapName} valid=${w.valid} doors=${w.doors.length} ` +
        `breakables=${w.breakables.length} vehicles=${w.vehicles.length} ` +
        `teleports=${w.teleports.length} buttons=${w.buttons.length} ` +
        `nodes=${g ? g.nodeCount : 0} edges=${g ? g.edgeCount : 0} ` +
        `grid=${g ? g.gridNodes : 0} reachable=${g ? g.spawnReachableNodes : 0} prog=${state.progressionTargets.length}` +
        (g && g.reachMin && g.reachMax
          ? ` reachX=[${Math.round(g.reachMin.x)}..${Math.round(g.reachMax.x)}]` +
            ` reachY=[${Math.round(g.reachMin.y)}..${Math.round(g.reachMax.y)}]` +
            ` reachZ=[${Math.round(g.reachMin.z)}..${Math.round(g.reachMax.z)}]`
          : "")
    );
    for (const d of w.doors) {
      reze.server.print(
        `  door #${d.entId} name=${d.targetname || "-"} open=${d.isOpen} blocking=${d.isBlocking} acts=${d.activators.length}`
      );
    }
    for (const v of w.vehicles) {
      reze.server.print(
        `  vehicle #${v.entId} name=${v.targetname || "-"} escape=${v.isEscapeVehicle} ` +
          `departed=${v.hasDeparted} moving=${v.isMoving} dist=${Math.round(v.totalTravelDist)}`
      );
    }
    for (let i = 0; i < state.progressionTargets.length; i++) {
      const target = state.progressionTargets[i];
      if (!target?.position) continue;
      const p = target.position;
      reze.server.print(
        `  progression #${i + 1} kind=${target.kind} bsp=${target.bspIndex} ` +
          `pos=${Math.round(p.x)},${Math.round(p.y)},${Math.round(p.z)} ` +
          `spawn_dist=${Math.round(target.walkDistFromSpawn || 0)} escape=${target.isEscape ? 1 : 0} ` +
          `label=${target.label || "-"}`
      );
    }
  });
}

export function initBots() {
  if (state.initialized) return;
  state.initialized = true;

  lifecycle.loadBotsConfig();
  const vmStats = typeof reze.server.vmStats === "function"
    ? reze.server.vmStats()
    : null;
  state.watchdogScale = Number.isFinite(vmStats?.watchdogScale)
    ? clamp(Number(vmStats.watchdogScale), 1, 64)
    : 1;
  state.plannerBatch = state.watchdogScale > 1 ? 1 : PLANNER_BATCH_SIZE;
  state.plannerDurationEmaMs = 0;
  cfg.onReload(lifecycle.loadBotsConfig);
  objectives.cacheMapNavigationHints();
  lifecycle.restoreHotReloadState();

  weapons.setBotLoadoutProvider((id) => {
    const meta = state.botMeta[id];
    const selected = preferredHumanLoadout(meta, hasActiveBossFight());
    if (meta) meta.loadoutKind = selected.kind;
    return selected;
  });

  handleConsoleCommands();
  installLearningHooks();
  state.debugSprite = reze.server.precacheModel("sprites/laserbeam.spr");
  for (const p of reze.players.all()) setAutomaticTrust(p);
  updateLearning(reze.server.gameTime);

  reze.on("before_reload", () => {
    lifecycle.stopAllCommands();
    lifecycle.saveHotReloadState();
  });

  reze.on("map_start", () => {
    objectives.clearBridgeSafetyCache();
    state.botMeta.fill(null);
    state.laserDodgeDecisions.clear();
    state.completedTargets.clear();
    state.safeProgressAnchors.clear();
    state.lastSafeProgressAnchor = null;
    state.lastSafeProgressTarget = "";
    state.buttonPressedUntil.clear();
    state.roundSkipStartAt = 0;
    state.roundSkipFired = false;
    state.lastJoinTime = -10.0;
    state.realThrows.clear();
    state.pendingOutcomes.clear();
    state.trustOverrides.clear();
    state.lastWorldSnapshot = null;
    state.debugPlayer = 0;
    state.debugSprite = reze.server.precacheModel("sprites/laserbeam.spr");
    lifecycle.loadBotsConfig();
    objectives.cacheMapNavigationHints();
  });

  reze.on("player_disconnect", (ev) => {
    if (ev && ev.playerId >= 1 && ev.playerId <= MAX_SLOTS) {
      lifecycle.invalidateLearning(ev.playerId);
      state.trustOverrides.delete(ev.playerId);
      state.botMeta[ev.playerId] = null;
    }
  });

  reze.on("player_spawn", (ev) => {
    const id = ev?.id;
    if (!(id >= 1 && id <= MAX_SLOTS)) return;
    lifecycle.invalidateLearning(id);
    const m = state.botMeta[id];
    if (!m) return;
    const p = reze.players.byId(id);
    if (p?.alive) {
      m.spawnOrigin = { ...p.origin };
    }
  });

  core.on("round_start_pre", () => {
    objectives.clearBridgeSafetyCache();
    lifecycle.stopAllCommands();
    reze.bots.beginLearningRound();
    state.realThrows.clear();
    state.pendingOutcomes.clear();
    for (const p of reze.players.all()) setAutomaticTrust(p);
    state.roundSkipStartAt = 0;
    state.roundSkipFired = false;
    state.laserDodgeDecisions.clear();
    state.completedTargets.clear();
    state.safeProgressAnchors.clear();
    state.lastSafeProgressAnchor = null;
    state.lastSafeProgressTarget = "";
    state.buttonPressedUntil.clear();
    for (const id of hasBotsApi() ? reze.bots.list() : []) {
      if (state.botMeta[id]) {
        state.botMeta[id].spawnOrigin = null;
        state.botMeta[id].navPlan = null;
        state.botMeta[id].navWpIdx = 0;
        state.botMeta[id].blockedTargets = {};
        state.botMeta[id].activeTargetKey = "";
        state.botMeta[id].narrowSegment = "";
        state.botMeta[id].narrowLeader = 0;
        state.botMeta[id].narrowExitIndex = -1;
        state.botMeta[id].narrowGoalKey = "";
        state.botMeta[id].narrowSegmentsCrossed = 0;
        state.botMeta[id].firstNarrowCrossedAt = -1;
        state.botMeta[id].waterRouteActive = false;
        state.botMeta[id].routeRetainUntil = 0;
        state.botMeta[id].progressionInteractions = 0;
        state.botMeta[id].lastInteractionTarget = "";
        state.botMeta[id].lastSafeCrossingTarget = "";
        state.botMeta[id].buttonUseStart = 0;
        state.botMeta[id].lastCommand = null;
        state.botMeta[id].lastCommandAt = -10;
      }
      lifecycle.applyZombieClassForBot(id, state.botMeta[id]);
    }
  });

  core.on("tick_10hz", (ev) => {
    const now = ev && Number.isFinite(ev.gameTime) ? ev.gameTime : reze.server.gameTime;
    reze.bots.setLearningContext(director.getStage(), state.botCfg.enabled && core.getState() === core.State.ACTIVE);
    runStaggeredPlanner(now);
  });

  core.on("tick_1hz", (ev) => {
    const now = ev && Number.isFinite(ev.gameTime) ? ev.gameTime : reze.server.gameTime;
    lifecycle.reconcilePopulation(now);
    lifecycle.tickRoundSkipGuard(now);
    updateLearning(now);
    drawDebug();
  });
  core.on("round_end", () => {
    lifecycle.stopAllCommands();
    reze.bots.setLearningContext(director.getStage(), false);
    state.pendingOutcomes.clear();
    state.realThrows.clear();
  });

  const { realInGame, unmanagedBots } = lifecycle.getPopulationCounts();
  reze.server.log(
    `[ReZE Bots] Native bot planner initialized (target_total=${state.botCfg.targetTotal}, external=${lifecycle.shouldDeferToExternalBots(realInGame, unmanagedBots)}).`
  );
}

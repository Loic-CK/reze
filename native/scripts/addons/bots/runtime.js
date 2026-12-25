import * as reze from "reze";
import * as cfg from "../../core/config.js";
import { INTERACTIVE_BUTTON_CLASSNAMES } from "../../core/constants.js";
import * as core from "../../core/engine.js";
import { clamp } from "../../core/utils.js";
import * as director from "../../modules/director.js";
import * as bosses from "../bosses.js";
import * as weapons from "../weapons.js";
import {
  MAX_BOTS, TASK_FOLLOW_USER, TASK_NAMES, readConfig, resolveTransparentStatus,
  runProfileCommand, runRecordCommand, runTestModeCommand, runTraceCommand, syncBehavior,
} from "./config.js";
import { createHazards } from "./hazards.js";
import { createNavigation } from "./navigation.js";
import { createProgression } from "./progression.js";
import { createTactics } from "./tactics.js";
import { createVehicles } from "./vehicles.js";

const UNAVAILABLE_LOG_INTERVAL_SEC = 30;
const QUOTA_OVERRIDE_STATE = "bots.yapb.quota_override";

const BACKEND_OVERRIDE_STATE = "bots.backend_override";
let backendOverride = null;
let available = false;
let initialized = false;
let quotaOverride = null;
let roundKey = 0;
let lastUnavailableLog = -Infinity;
let baselineOrigins = new Map();
let retiringBots = new Set();
let followTicks = new Map();
let warnedMissingGraph = false;
let cachedConfig = null;
let cachedConfigRev = -1;
let progression = null;
let tactics = null;
let vehicles = null;
let navigation = null;
let hazards = null;
let unsubs = [];

function track(unsub) {
  if (typeof unsub === "function") unsubs.push(unsub);
}

function resetSubmodules() {
  hazards?.onRoundStartPre();
  vehicles?.onRoundStartPre();
  navigation?.onRoundStartPre();
  tactics?.onRoundStartPre();
}

function invalidateConfigCache() {
  cachedConfig = null;
  cachedConfigRev = -1;
}

function getCachedConfig() {
  const rev = typeof cfg.getRevision === "function" ? cfg.getRevision() : -1;
  if (cachedConfig && (rev === -1 || rev === cachedConfigRev)) {
    return cachedConfig;
  }
  cachedConfig = readConfig();
  cachedConfigRev = rev;
  return cachedConfig;
}

function isMovementHeld() {
  return Boolean(core.isCountdownHold?.());
}

function activeBackend() {
  return backendOverride ?? getCachedConfig().backend;
}

function syncBrain() {
  reze.bots?.setBackend?.(activeBackend());
  const wasActive = isNativeBrainActive();
  const config = getCachedConfig();
  reze.bots?.setBrainEnabled?.(config.brain.enabled);
  reze.bots?.setBrainHold?.(isMovementHeld());
  if (!wasActive && isNativeBrainActive()) resetSubmodules();
}

function isNativeBrainActive() {
  return Boolean(reze.bots?.brainStatus?.()?.active);
}

function isBotNativeControlled(id, status = reze.bots?.brainStatus?.()) {
  if (!status?.active) return false;
  if (typeof status.controlledMask !== "number") return true;
  return ((status.controlledMask >>> 0) & (1 << (id - 1))) !== 0;
}

function hazardBotIds() {
  const ids = reze.bots?.list?.() ?? [];
  const status = reze.bots?.brainStatus?.();
  if (!status?.active) return ids;
  return ids.filter(id => !isBotNativeControlled(id, status) &&
    (typeof reze.players?.byId !== "function" || reze.players.byId(id)?.alive));
}

function hasUncontrolledBots() {
  return hazardBotIds().length > 0;
}

function checkAvailable() {
  try {
    available = Boolean(
      (activeBackend() === "yapb" || activeBackend() === "native") &&
      reze.bots &&
      typeof reze.bots.available === "function" &&
      reze.bots.available()
    );
  } catch {
    available = false;
  }
  return available;
}

function realPlayers() {
  return reze.players.all().filter((player) =>
    player?.connected && !player.hltv && !player.bot && !reze.bots?.isBot?.(player.id)
  ).length;
}

function desiredQuota() {
  const config = getCachedConfig();
  const humans = realPlayers();
  const maximum = Math.max(
    0,
    Math.min(MAX_BOTS, Number(reze.server.maxPlayers || 32) - humans - 1)
  );
  if (quotaOverride !== null) {
    return Math.trunc(clamp(Number(quotaOverride) || 0, 0, maximum));
  }
  if (config.seeding.preset === "off") return 0;
  if (config.seeding.preset === "human_triggered" && humans === 0) return 0;
  const target = Math.max(0, config.targetTotal - humans);
  return Math.trunc(clamp(Number(target) || 0, 0, maximum));
}

function logUnavailable() {
  const now = Number(reze.server.realTime) || 0;
  if (now - lastUnavailableLog < UNAVAILABLE_LOG_INTERVAL_SEC) return;
  lastUnavailableLog = now;
  reze.server.error(activeBackend() === "native"
    ? "[ReZE Bots] Native backend unavailable."
    : "[ReZE YaPB] YaPB backend unavailable; bot quota/director control disabled.");
}

function clearBotState(id) {
  baselineOrigins.delete(id);
  followTicks.delete(id);
  retiringBots.delete(id);
  hazards?.onBotCleared(id);
  vehicles?.onBotCleared(id);
  navigation?.onBotCleared(id);
  tactics?.onBotCleared(id);
}

function reconcileQuota(isAvailable = checkAvailable()) {
  if (!isAvailable) {
    logUnavailable();
    return false;
  }
  const wanted = desiredQuota();
  let current = -1;
  try {
    current = Number(reze.bots.quota());
  } catch {
    logUnavailable();
    return false;
  }
  if (!Number.isFinite(current) || current !== wanted) reze.bots.setQuota(wanted);
  return true;
}

function runSyncBehavior({ checkGraph = true, isAvailable = checkAvailable() } = {}) {
  if (!isAvailable) return false;
  const shouldWarnGraph =
    checkGraph &&
    (Number(reze.bots.count?.() ?? 0) > 0 || Number(reze.server?.gameTime ?? 0) > 1);
  return syncBehavior({ ...getCachedConfig(), backend: activeBackend() }, {
    getDesiredPersonality: (id, def) => tactics?.getDesiredPersonality(id, def) ?? def,
    breakableHealthLimitOverride: hazards?.getBreakableBossLimit?.() ?? 0,
    ignoreEnemiesOverride: hazards?.shouldIgnoreEnemies?.() ?? false,
    onMissingGraph: shouldWarnGraph
      ? () => {
          if (warnedMissingGraph) return;
          warnedMissingGraph = true;
          reze.server.print?.(activeBackend() === "native"
            ? "[ReZE Bots] Warning: no navigation mesh loaded for this map."
            : "[ReZE YaPB] Warning: no navigation graph (.graph) loaded for this map.");
        }
      : undefined,
  });
}

function retireFollowingBots(isAvailable = checkAvailable()) {
  if (!isAvailable || typeof reze.bots.getState !== "function") return 0;
  const alive = new Set(reze.bots.list?.() || []);
  for (const id of retiringBots) {
    if (!alive.has(id)) retiringBots.delete(id);
  }
  for (const id of followTicks.keys()) {
    if (!alive.has(id)) followTicks.delete(id);
  }
  let retired = 0;
  for (const id of alive) {
    if (retiringBots.has(id) || core.isZombie?.(id)) {
      followTicks.delete(id);
      continue;
    }
    const state = reze.bots.getState(id);
    if (state?.task !== TASK_FOLLOW_USER) {
      followTicks.delete(id);
      continue;
    }
    const ticks = (followTicks.get(id) || 0) + 1;
    followTicks.set(id, ticks);
    if (ticks === 1) {
      tactics?.forceReassignBot(id, roundKey);
      continue;
    }
    if (reze.bots.kick?.(id, { silent: true, reduceQuota: false })) {
      retiringBots.add(id);
      retired += 1;
      followTicks.delete(id);
      tactics?.onBotCleared(id);
    }
  }
  return retired;
}

function updateMovementMetrics(isAvailable = checkAvailable()) {
  if (!isAvailable) return;
  for (const id of reze.bots.list?.() || []) {
    if (baselineOrigins.has(id)) continue;
    const state = reze.bots.getState?.(id);
    if (!state?.alive || !state.origin) continue;
    baselineOrigins.set(id, { ...state.origin });
  }
}

function movementMetrics() {
  let moved = 0;
  let maxTravel = 0;
  let stuck = 0;
  if (!available) return { moved, maxTravel, stuck };
  for (const id of reze.bots.list?.() || []) {
    const state = reze.bots.getState?.(id);
    const baseline = baselineOrigins.get(id);
    if (!state?.alive || !state.origin || !baseline) continue;
    const travel = Math.hypot(
      state.origin.x - baseline.x,
      state.origin.y - baseline.y,
      state.origin.z - baseline.z
    );
    if (travel >= 128) moved += 1;
    maxTravel = Math.max(maxTravel, travel);
    if ((state.stuckTime || 0) >= 5) stuck += 1;
  }
  return { moved, maxTravel, stuck };
}

function followingCount() {
  if (!available || typeof reze.bots.getState !== "function") return 0;
  let count = 0;
  for (const id of reze.bots.list?.() || []) {
    if (!core.isZombie?.(id) && reze.bots.getState(id)?.task === TASK_FOLLOW_USER) count += 1;
  }
  return count;
}

export function getStatus() {
  let version = "unavailable";
  if (checkAvailable()) {
    try {
      version = String(reze.bots.version?.() || "unknown");
    } catch {
      version = "unknown";
    }
  }
  const metrics = movementMetrics();
  const hasGraph = available && typeof reze.bots.hasGraph === "function"
    ? Boolean(reze.bots.hasGraph())
    : false;
  const nodeCount = available && typeof reze.bots.nodeCount === "function"
    ? Number(reze.bots.nodeCount() ?? 0)
    : 0;
  const config = getCachedConfig();
  const seeding = config.seeding;
  const readCvar = available && typeof reze.server.getCvarFloat === "function"
    ? (name, fallback) => {
        const value = Number(reze.server.getCvarFloat(name));
        return Number.isFinite(value) ? value : fallback;
      }
    : (_name, fallback) => fallback;
  return {
    available,
    backend: activeBackend(),
    brain: reze.bots?.brainStatus?.() ?? { enabled: false, active: false, navLoaded: false, controlledMask: 0 },
    version,
    quota: available ? Number(reze.bots.quota?.() ?? 0) : 0,
    bots: available ? Number(reze.bots.count?.() ?? reze.bots.list?.()?.length ?? 0) : 0,
    targetTotal: config.targetTotal,
    desiredQuota: desiredQuota(),
    seedingPreset: seeding.preset,
    ...resolveTransparentStatus(activeBackend(), seeding, readCvar),
    forbidFakePing: seeding.forbidFakePing,
    moved: metrics.moved,
    travelMax: Math.round(metrics.maxTravel),
    stuck: metrics.stuck,
    following: followingCount(),
    hasGraph,
    nodeCount,
    phase: tactics ? tactics.getPhase() : "RUSH",
    recoveries: (hazards ? hazards.getRecoveryCount() : 0) + (navigation ? navigation.getRecoveryCount() : 0),
  };
}

function commandStatus() {
  const status = getStatus();
  const target = progression?.getActiveTarget?.(roundKey);
  const brain = status.brain.active
    ? `native(polys=${status.brain.polyCount},objs=${status.brain.objectCount})`
    : status.backend === "native" ? "fallback" : "yapb";
  const ghost = status.brain.ghostLoaded
    ? ` ghost=1(nodes=${status.brain.ghostNodes},links=${status.brain.ghostLinks})`
    : "";
  const tgtLabel = target
    ? target.targetname || target.target || target.model || (target.bspIndex ? `#${target.bspIndex}` : "-")
    : "-";
  reze.server.print(
    `[ReZE ${status.backend === "native" ? "Bots" : "YaPB"}] backend=${status.backend} available=${status.available} version=${status.version} ` +
    `bots=${status.bots} quota=${status.quota}/${status.desiredQuota} ` +
    `target_total=${status.targetTotal} moved=${status.moved} ` +
    `travel_max=${status.travelMax} stuck=${status.stuck} following=${status.following} ` +
    `graph=${status.hasGraph ? 1 : 0}(${status.nodeCount}) phase=${status.phase} rec=${status.recoveries} ` +
    `tgt=${tgtLabel} seeding=${status.seedingPreset} transparent=${status.transparent ? 1 : 0} ` +
    `latency=${status.showLatency} join_after=${status.joinAfterPlayer ? 1 : 0} brain=${brain}${ghost}`
  );
}

function commandDiagnostic() {
  commandStatus();
  if (!checkAvailable()) return;
  for (const id of reze.bots.list?.() || []) {
    const player = reze.players.byId(id);
    const state = reze.bots.getState?.(id);
    if (!state) continue;
    const task = TASK_NAMES[state.task] || `Task${state.task}`;
    const chatMode = typeof reze.bots.getChatMode === "function" ? reze.bots.getChatMode(id) : "n/a";
    const diag = tactics ? tactics.getBotDiagnostic(id) : { role: "-", mode: "-" };
    reze.server.print(
      `  #${id} ${(player?.name || "?").padEnd(16)} ` +
      `team=${player?.team ?? "?"} alive=${state.alive ? 1 : 0} ` +
      `role=${diag.role} mode=${diag.mode} ` +
      `task=${task} goal=${state.goal} node=${state.node} ` +
      `difficulty=${state.difficulty} personality=${state.personality} ` +
      `enemy=${state.enemy} stuck=${Number(state.stuckTime || 0).toFixed(1)} ` +
      `moving=${state.moving !== false ? 1 : 0} pathLen=${Number(state.pathLength || 0)} chat=${chatMode}`
    );
  }
}

function commandBackend(args = []) {
  if (args.length) {
    const mode = args[0];
    if (args.length !== 1 || !["yapb", "native", "reset"].includes(mode)) {
      reze.server.print("[ReZE Bots] Usage: reze_bot_backend [yapb|native|reset]");
      return;
    }
    backendOverride = mode === "reset" ? null : mode;
    syncBrain();
    runSyncBehavior({ checkGraph: false });
    reconcileQuota();
  }
  reze.server.print(`[ReZE Bots] backend=${activeBackend()} available=${checkAvailable()}`);
}

function commandQuota(args = []) {
  if (args.length === 0) {
    reze.server.print(`[ReZE YaPB] quota=${getStatus().quota} desired=${getStatus().desiredQuota}`);
    return;
  }
  const value = Number(args[0]);
  if (!Number.isFinite(value) || value < -1) {
    reze.server.print("[ReZE YaPB] Usage: reze_bot_quota [-1|count]");
    return;
  }
  quotaOverride = value === -1 ? null : Math.trunc(value);
  reconcileQuota();
}

function runTacticalTicks(isAvailable = checkAvailable()) {
  if (!isAvailable) return;
  tactics.tickHumans(roundKey, false);
  tactics.tickZombies(roundKey);
}

function savedBackend() {
  const mode = reze.state?.get?.(BACKEND_OVERRIDE_STATE);
  return mode === "native" || mode === "yapb" ? mode : null;
}

export function snapshotBots() {
  if (backendOverride === null) reze.state?.del?.(BACKEND_OVERRIDE_STATE);
  else reze.state?.set?.(BACKEND_OVERRIDE_STATE, backendOverride);
  if (quotaOverride === null) {
    reze.state?.del?.(QUOTA_OVERRIDE_STATE);
    return;
  }
  reze.state?.set?.(QUOTA_OVERRIDE_STATE, quotaOverride);
}

export function restoreBots() {
  backendOverride = savedBackend();
  reze.state?.del?.(BACKEND_OVERRIDE_STATE);
  const savedOverride = reze.state?.get?.(QUOTA_OVERRIDE_STATE);
  reze.state?.del?.(QUOTA_OVERRIDE_STATE);
  if (Number.isInteger(savedOverride) && savedOverride >= 0) {
    quotaOverride = savedOverride;
  }
  if (initialized) {
    syncBrain();
    runSyncBehavior({ checkGraph: false });
    reconcileQuota();
  }
}

export function cleanupBots() {
  for (const unsub of unsubs) {
    if (typeof unsub === "function") unsub();
  }
  unsubs = [];
  resetSubmodules();
  progression = null;
  tactics = null;
  vehicles = null;
  navigation = null;
  hazards = null;
  available = false;
  backendOverride = null;
  quotaOverride = null;
  lastUnavailableLog = -Infinity;
  baselineOrigins.clear();
  retiringBots.clear();
  followTicks.clear();
  warnedMissingGraph = false;
  invalidateConfigCache();
  initialized = false;
}

export function initBots() {
  if (!initialized) backendOverride = savedBackend();
  const pendingOverride = reze.state?.get?.(QUOTA_OVERRIDE_STATE);
  quotaOverride = Number.isInteger(pendingOverride) && pendingOverride >= 0 ? pendingOverride : null;
  if (initialized) {
    reconcileQuota();
    return;
  }
  initialized = true;

  baselineOrigins = new Map();
  followTicks = new Map();
  retiringBots = new Set();
  warnedMissingGraph = false;
  invalidateConfigCache();
  roundKey += 1;

  progression = createProgression({ reze, cfg, core, director, isMovementHeld, getConfig: getCachedConfig });
  tactics = createTactics({ reze, core, director, weapons, progression, isMovementHeld, getConfig: getCachedConfig });
  vehicles = createVehicles({ reze, core, progression, tactics, isMovementHeld, getConfig: getCachedConfig });
  navigation = createNavigation({
    reze,
    core,
    progression,
    tactics,
    isMovementHeld,
    getConfig: getCachedConfig,
    getActiveBossEnt: () => hazards?.getActiveBossEnt?.() ?? 0,
    getBreakableLimit: () =>
      Math.max(getCachedConfig().behavior.breakableHealthLimit, hazards?.getBreakableBossLimit?.() ?? 0),
  });
  hazards = createHazards({
    // Recovery enumerates bots internally. Scope its list without changing the shared API.
    reze: { __proto__: reze, bots: { __proto__: reze.bots, list: hazardBotIds } },
    core,
    director,
    bosses,
    progression,
    tactics,
    isBoarding: (id) => vehicles.isBoarding(id),
    isStaging: (id) => typeof vehicles.isStaging === "function" && vehicles.isStaging(id),
    isBarrierTargeted: (ent) => navigation?.isBarrierTargeted?.(ent) ?? false,
    isMovementHeld,
    getConfig: getCachedConfig,
  });
  syncBrain();
  checkAvailable();

  if (reze.bots?.setBackend) reze.registerCommand("reze_bot_backend", commandBackend);
  reze.registerCommand("reze_bot_status", commandStatus);
  reze.registerCommand("reze_bot_diagnostic", commandDiagnostic);
  reze.registerCommand("reze_bot_quota", commandQuota);
  const printBrain = message => reze.server.print(`[ReZE Brain] ${message}`);
  if (reze.bots?.setBrainProfile)
    reze.registerCommand("reze_bot_profile", (args = []) => runProfileCommand(args, reze.bots, printBrain));
  if (reze.bots?.startRecording)
    reze.registerCommand("reze_bot_record", (args = []) => runRecordCommand(args, reze.bots, printBrain));
  if (reze.bots?.setTestOverrides)
    reze.registerCommand("reze_bot_testmode", (args = []) =>
      runTestModeCommand(args, reze.bots, reze.state, printBrain));
  if (reze.bots?.startTrace)
    reze.registerCommand("reze_bot_trace", (args = []) => runTraceCommand(args, reze.bots, printBrain));

  track(
    cfg.onReload?.(() => {
      invalidateConfigCache();
      syncBrain();
      progression.invalidateBspCache();
      runSyncBehavior({ checkGraph: false });
      reconcileQuota();
    })
  );
  track(
    reze.on?.("map_start", () => {
      reze.state?.del?.("bots.test_no_infect");
      invalidateConfigCache();
      syncBrain();
      warnedMissingGraph = false;
      progression.resetRound();
      resetSubmodules();
    })
  );
  track(
    reze.on?.("player_disconnect", (ev) => {
      const id = ev?.playerId ?? 0;
      if (id > 0) clearBotState(id);
    })
  );
  track(
    reze.on?.("entity_use", (ev) => {
      if (!ev || ev.cancelled || !ev.entity?.valid) return;
      const cls = String(ev.entity.classname || "").toLowerCase();
      if (!INTERACTIVE_BUTTON_CLASSNAMES.includes(cls)) return;
      progression.markActivated({
        targetname: ev.entity.targetname,
        target: ev.entity.target,
        model: ev.entity.model,
        entityId: ev.entity.id,
        origin: ev.entity.origin,
      });
    })
  );
  track(
    reze.on?.("entity_breakable_damage", (ev) => {
      if (checkAvailable()) hazards.onBreakableDamage(ev);
    })
  );
  track(
    reze.on?.("entity_breakable_killed", (ev) => {
      if (checkAvailable()) navigation.onBreakableKilled(ev);
    })
  );

  track(
    core.on("round_start_pre", () => {
      roundKey += 1;
      baselineOrigins.clear();
      followTicks.clear();
      progression.resetRound();
      resetSubmodules();
    })
  );
  track(
    core.on("round_start", () => {
      syncBrain();
      runSyncBehavior();
      const native = isNativeBrainActive();
      if (!native) retireFollowingBots();
      reconcileQuota();
      if (!native) runTacticalTicks();
      updateMovementMetrics();
    })
  );
  track(
    core.on("countdown_tick", () => {
      syncBrain();
      if (!isNativeBrainActive() && !isMovementHeld()) tactics.tickHumans(roundKey, false);
    })
  );
  track(
    core.on("stage_changed", () => {
      progression.invalidateTargetCache();
      if (checkAvailable() && !isNativeBrainActive()) tactics.tickHumans(roundKey, true);
    })
  );
  track(
    core.on("trigger_activated", (ev) => {
      progression.markActivated({
        targetname: ev?.targetname,
        entityId: ev?.entityId,
      });
      if (checkAvailable() && !isNativeBrainActive()) tactics.tickHumans(roundKey, true);
    })
  );
  track(
    core.on("defend_start", () => {
      if (checkAvailable()) tactics.onDefendStart(roundKey, isNativeBrainActive());
    })
  );
  track(
    core.on("defend_end", () => {
      if (checkAvailable()) tactics.onDefendEnd(roundKey, isNativeBrainActive());
    })
  );
  track(
    core.on("leader_marker", (ev) => {
      if (checkAvailable() && !isNativeBrainActive()) tactics.onLeaderMarker(ev, roundKey);
    })
  );
  track(
    core.on("leader_marker_cleared", () => {
      tactics.onLeaderMarkerCleared();
      if (checkAvailable() && !isNativeBrainActive()) tactics.tickHumans(roundKey, true);
    })
  );
  track(
    core.on("infect_post", (ev) => {
      const id = ev?.victim ?? ev?.victimId ?? 0;
      if (id > 0) clearBotState(id);
    })
  );
  track(
    core.on("humanize_post", (ev) => {
      const id = ev?.id ?? ev?.playerId ?? 0;
      if (id > 0) {
        clearBotState(id);
        if (checkAvailable() && !isNativeBrainActive()) tactics.tickHumans(roundKey, false);
      }
    })
  );
  track(
    core.on("player_killed_post", (ev) => {
      const id = ev?.victim ?? ev?.victimId ?? 0;
      if (id > 0) clearBotState(id);
    })
  );
  const onBossLifecycleChange = () => {
    if (!checkAvailable()) return;
    if (!isNativeBrainActive()) hazards.tick1Hz(roundKey);
    runSyncBehavior();
  };
  track(core.on("boss_spawned", onBossLifecycleChange));
  track(core.on("boss_defeated", onBossLifecycleChange));
  track(core.on("boss_spawn", onBossLifecycleChange));
  track(core.on("boss_killed", onBossLifecycleChange));
  track(
    core.on("tick_10hz", () => {
      syncBrain();
      if (!checkAvailable() || isNativeBrainActive()) return;
      hazards.tick10Hz();
      vehicles.tick10Hz();
      navigation.tick10Hz(roundKey);
      tactics.tick10Hz?.();
      progression.pressActiveButton(roundKey);
    })
  );
  track(
    core.on("tick_1hz", () => {
      const isAvail = checkAvailable();
      if (!isAvail) {
        reconcileQuota(false);
        return;
      }
      const native = isNativeBrainActive();
      if (!native) {
        vehicles.tick1Hz(roundKey);
        hazards.tick1Hz(roundKey);
        navigation.tick1Hz(roundKey);
        retireFollowingBots(true);
        runTacticalTicks(true);
      }
      runSyncBehavior({ isAvailable: true });
      reconcileQuota(true);
      if (!native || hasUncontrolledBots()) hazards.tickStuckRecovery(roundKey);
      updateMovementMetrics(true);
    })
  );

  runSyncBehavior({ checkGraph: false });
  reconcileQuota();
  updateMovementMetrics();
}

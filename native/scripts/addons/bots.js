import * as reze from "reze";
import * as cfg from "../core/config.js";
import * as core from "../core/engine.js";
import { INTERACTIVE_BUTTON_CLASSNAMES } from "../core/constants.js";
import * as director from "../modules/director.js";

const MAX_BOTS = 31;
const UNAVAILABLE_LOG_INTERVAL_SEC = 30;
const QUOTA_OVERRIDE_STATE = "bots.yapb.quota_override";
const TASK_FOLLOW_USER = 3;
const BUTTON_USE_COOLDOWN_SEC = 1.5;
const TASK_NAMES = Object.freeze([
  "Normal",
  "Pause",
  "MoveTo",
  "FollowUser",
  "PickupItem",
  "Camp",
  "PlantBomb",
  "DefuseBomb",
  "Attack",
  "Hunt",
  "SeekCover",
]);

let available = false;
let quotaOverride = null;
let roundKey = 0;
let assigned = new Set();
let lastUnavailableLog = -Infinity;
let baselineOrigins = new Map();
let retiringBots = new Set();
let lastButtonAttempts = new Map();

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function config() {
  const domain = cfg.getDomain?.("bots") || {};
  const target = Number(cfg.get("bots.target_total", domain.target_total ?? 15));
  const behavior = domain.behavior && typeof domain.behavior === "object"
    ? domain.behavior
    : {};
  return {
    backend: String(cfg.get("bots.backend", domain.backend ?? "yapb")).toLowerCase(),
    targetTotal: Number.isFinite(target) ? Math.trunc(clamp(target, 0, 32)) : 15,
    behavior: {
      followPercent: Math.trunc(clamp(
        Number(cfg.get("bots.behavior.follow_percent", behavior.follow_percent ?? 0)),
        0,
        100
      )),
      maxFollowers: Math.trunc(clamp(
        Number(cfg.get("bots.behavior.max_followers", behavior.max_followers ?? 0)),
        0,
        8
      )),
      personality: String(cfg.get(
        "bots.behavior.preferred_personality",
        behavior.preferred_personality ?? "rusher"
      )).toLowerCase(),
      difficulty: Math.trunc(clamp(
        Number(cfg.get("bots.behavior.difficulty", behavior.difficulty ?? 3)),
        0,
        4
      )),
      campingAllowed: Boolean(cfg.get(
        "bots.behavior.camping_allowed",
        behavior.camping_allowed ?? false
      )),
      walkingAllowed: Boolean(cfg.get(
        "bots.behavior.walking_allowed",
        behavior.walking_allowed ?? false
      )),
      teamSemiclip: Boolean(cfg.get(
        "bots.behavior.team_semiclip",
        behavior.team_semiclip ?? true
      )),
      thinkFps: Math.trunc(clamp(
        Number(cfg.get("bots.behavior.think_fps", behavior.think_fps ?? 60)),
        10,
        90
      )),
      pressEscapeButtons: Boolean(cfg.get(
        "bots.behavior.press_escape_buttons",
        behavior.press_escape_buttons ?? true
      )),
      buttonUseRadius: clamp(
        Number(cfg.get("bots.behavior.button_use_radius", behavior.button_use_radius ?? 96.0)),
        48.0,
        160.0
      ),
    },
  };
}

function personalityId(name) {
  switch (name) {
    case "normal":
      return 0;
    case "rusher":
      return 1;
    case "careful":
      return 2;
    default:
      return -1;
  }
}

function checkAvailable() {
  try {
    available = Boolean(
      config().backend === "yapb" &&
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
  const maximum = Math.max(
    0,
    Math.min(MAX_BOTS, Number(reze.server.maxPlayers || 32) - realPlayers() - 1)
  );
  const target = quotaOverride ?? Math.max(0, config().targetTotal - realPlayers());
  return Math.trunc(clamp(Number(target) || 0, 0, maximum));
}

function logUnavailable() {
  const now = Number(reze.server.realTime) || 0;
  if (now - lastUnavailableLog < UNAVAILABLE_LOG_INTERVAL_SEC) return;
  lastUnavailableLog = now;
  reze.server.error("[ReZE YaPB] YaPB backend unavailable; bot quota/director control disabled.");
}

function syncBehavior() {
  if (!checkAvailable()) return false;
  const behavior = config().behavior;
  const floatValue = reze.server.getCvarFloat?.bind(reze.server);
  const stringValue = reze.server.getCvarString?.bind(reze.server);
  const setFloat = reze.server.setCvarFloat?.bind(reze.server);
  const setString = reze.server.setCvarString?.bind(reze.server);
  if (!floatValue || !stringValue || !setFloat || !setString) return false;

  const floats = [
    ["yb_user_follow_percent", behavior.followPercent],
    ["yb_user_max_followers", behavior.maxFollowers],
    ["yb_difficulty", behavior.difficulty],
    ["yb_difficulty_auto", 0],
    ["yb_difficulty_lock", 0],
    ["yb_dont_shoot", 0],
    ["yb_ignore_enemies", 0],
    ["yb_ignore_enemies_after_spawn_time", 0],
    ["yb_stab_close_enemies", 1],
    ["yb_camping_allowed", behavior.campingAllowed ? 1 : 0],
    ["yb_walking_allowed", behavior.walkingAllowed ? 1 : 0],
    ["yb_has_team_semiclip", behavior.teamSemiclip ? 1 : 0],
    ["yb_think_fps", behavior.thinkFps],
  ];
  for (const [name, expected] of floats) {
    if (floatValue(name) !== expected) setFloat(name, expected);
  }
  if (stringValue("yb_preferred_personality") !== behavior.personality) {
    setString("yb_preferred_personality", behavior.personality);
  }
  const personality = personalityId(behavior.personality);
  for (const id of reze.bots.list?.() || []) {
    const state = reze.bots.getState?.(id);
    if (!state) continue;
    if (Number(state.difficulty) !== behavior.difficulty) {
      reze.bots.setDifficulty?.(id, behavior.difficulty);
    }
    if (personality >= 0 && Number(state.personality) !== personality) {
      reze.bots.setPersonality?.(id, personality);
    }
  }
  return true;
}

function retireFollowingBots() {
  if (!checkAvailable() || typeof reze.bots.getState !== "function") return 0;
  const alive = new Set(reze.bots.list?.() || []);
  for (const id of retiringBots) {
    if (!alive.has(id)) retiringBots.delete(id);
  }
  let retired = 0;
  for (const id of alive) {
    if (retiringBots.has(id) || core.isZombie?.(id)) continue;
    const state = reze.bots.getState(id);
    if (state?.task !== TASK_FOLLOW_USER) continue;
    if (reze.bots.kick?.(id, "Clearing persisted follow task")) {
      retiringBots.add(id);
      retired += 1;
      assigned.delete(`${roundKey}:*:${id}`);
    }
  }
  return retired;
}

function reconcileQuota() {
  if (!checkAvailable()) {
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

function targetForName(targetname) {
  const name = String(targetname || "").trim();
  if (!name) return null;
  const entities = typeof reze.bsp?.getEntities === "function" ? reze.bsp.getEntities() : [];
  const entity = entities.find((candidate) =>
    String(candidate?.targetname || "").trim().toLowerCase() === name.toLowerCase()
  );
  const position = entity?.centroid || entity?.origin;
  if (!position) return null;
  return {
    targetname: String(entity.targetname || name),
    classname: String(entity.classname || ""),
    bspIndex: Number(entity.bspIndex) || 0,
    origin: { ...position },
  };
}

function fallbackEscapeButtonTarget() {
  if (
    typeof reze.bsp?.getObjectives !== "function" ||
    typeof reze.bsp?.getCausalGraph !== "function"
  ) {
    return null;
  }
  const graph = reze.bsp.getCausalGraph();
  const buttons = Array.isArray(graph?.buttons) ? graph.buttons : [];
  const objectives = reze.bsp.getObjectives();
  const matches = [];
  for (const objective of Array.isArray(objectives) ? objectives : []) {
    if (!objective?.isEscape) continue;
    for (const button of buttons) {
      if (
        button?.method === "use" &&
        (
          (
            Array.isArray(button.targetBspIndices) &&
            button.targetBspIndices.some((index) => Number(index) === Number(objective.bspIndex))
          ) ||
          Number(button.bspIndex) === Number(objective.bspIndex) ||
          (
            String(button.targetname || "").toLowerCase() ===
            String(objective.targetname || "").toLowerCase() &&
            String(button.targetname || "").length > 0
          )
        )
      ) {
        matches.push({ objective, button });
      }
    }
  }
  if (matches.length !== 1) return null;
  const { objective, button } = matches[0];
  const position = button.position || objective.position;
  if (!position) return null;
  return {
    targetname: String(button.targetname || objective.targetname || ""),
    classname: String(button.classname || objective.classname || "func_button"),
    bspIndex: Number(button.bspIndex) || Number(objective.bspIndex) || 0,
    origin: { ...position },
  };
}

function stageTarget() {
  const flow = director.getStageFlow?.();
  if (flow && Array.isArray(flow.stages) && flow.stages.length > 0) {
    const stage = Number(director.getStage?.() ?? 1);
    const rule = flow.stages.find((entry) => Number(entry.order) === stage);
    return targetForName(rule?.targetname);
  }
  return fallbackEscapeButtonTarget();
}

function assignStageGoals() {
  if (!checkAvailable() || typeof reze.bots.setGoal !== "function") return;
  const target = stageTarget();
  if (!target) return;
  for (const id of reze.bots.list?.() || []) {
    const player = reze.players.byId(id);
    if (!player?.connected || !player.alive || player.hltv || core.isZombie?.(id)) continue;
    if (typeof reze.bots.isBot === "function" && !reze.bots.isBot(id)) continue;
    const key = `${roundKey}:${target.targetname}:${id}`;
    if (assigned.has(key)) continue;
    reze.bots.setGoal(id, target.origin);
    assigned.add(key);
  }
}

function updateMovementMetrics() {
  if (!checkAvailable()) return;
  for (const id of reze.bots.list?.() || []) {
    const state = reze.bots.getState?.(id);
    if (!state?.alive || !state.origin) continue;
    if (!baselineOrigins.has(id)) {
      baselineOrigins.set(id, { ...state.origin });
    }
  }
}

function findLiveButton(target) {
  const classname = String(target?.classname || "").toLowerCase();
  if (
    !target?.targetname ||
    !INTERACTIVE_BUTTON_CLASSNAMES.includes(classname) ||
    typeof reze.entities?.findByClass !== "function"
  ) {
    return null;
  }
  const live = reze.entities.findByClass(classname).filter((entity) =>
    String(entity?.targetname || "").toLowerCase() === target.targetname.toLowerCase()
  );
  return live.length === 1 ? live[0] : null;
}

function pressActiveEscapeButton() {
  if (!checkAvailable() || !config().behavior.pressEscapeButtons) return;
  const target = stageTarget();
  const button = findLiveButton(target);
  if (!target || !button?.valid) return;
  const now = Number(reze.server.gameTime) || 0;
  const radius = config().behavior.buttonUseRadius;
  const radiusSquared = radius * radius;

  for (const id of reze.bots.list?.() || []) {
    const player = reze.players.byId(id);
    if (
      !player?.connected ||
      !player.alive ||
      player.hltv ||
      core.isZombie?.(id) ||
      (typeof reze.bots.isBot === "function" && !reze.bots.isBot(id))
    ) {
      continue;
    }
    const dx = player.origin.x - target.origin.x;
    const dy = player.origin.y - target.origin.y;
    const dz = player.origin.z - target.origin.z;
    if (dx * dx + dy * dy + dz * dz > radiusSquared) continue;

    const eye = {
      x: player.origin.x,
      y: player.origin.y,
      z: player.origin.z + (Number(player.viewOfs?.z) || 28),
    };
    const trace = reze.entities.traceLine?.(eye, target.origin, id, false);
    if (!trace || trace.startSolid || trace.allSolid ||
        (trace.hitEnt !== button.id && Number(trace.fraction) < 0.99)) {
      continue;
    }
    const key = `${roundKey}:${director.getStage?.() ?? 0}:${button.id}:${id}`;
    if (now - (lastButtonAttempts.get(key) ?? -Infinity) < BUTTON_USE_COOLDOWN_SEC) continue;
    lastButtonAttempts.set(key, now);
    reze.entities.useEntity(button.id, id);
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

/**
 * Return a live snapshot of native bot backend availability, quota, goals, and
 * movement diagnostics. Availability is probed on each call when possible.
 */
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
  return {
    available,
    backend: config().backend,
    version,
    quota: available ? Number(reze.bots.quota?.() ?? 0) : 0,
    bots: available ? Number(reze.bots.count?.() ?? reze.bots.list?.()?.length ?? 0) : 0,
    targetTotal: config().targetTotal,
    desiredQuota: desiredQuota(),
    moved: metrics.moved,
    travelMax: Math.round(metrics.maxTravel),
    stuck: metrics.stuck,
    following: followingCount(),
  };
}

function commandStatus() {
  const status = getStatus();
  reze.server.print(
    `[ReZE YaPB] backend=${status.backend} available=${status.available} version=${status.version} ` +
    `bots=${status.bots} quota=${status.quota}/${status.desiredQuota} ` +
    `target_total=${status.targetTotal} moved=${status.moved} ` +
    `travel_max=${status.travelMax} stuck=${status.stuck} following=${status.following}`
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
    reze.server.print(
      `  #${id} ${(player?.name || "?").padEnd(16)} ` +
      `team=${player?.team ?? "?"} alive=${state.alive ? 1 : 0} ` +
      `task=${task} goal=${state.goal} node=${state.node} ` +
      `difficulty=${state.difficulty} personality=${state.personality} ` +
      `enemy=${state.enemy} stuck=${Number(state.stuckTime || 0).toFixed(1)}`
    );
  }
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

/**
 * Initialize bot quota/behavior state, restore a hot-reload quota override, and
 * register console plus round/tick lifecycle handlers before reconciling immediately.
 */
export function initBots() {
  assigned = new Set();
  baselineOrigins = new Map();
  lastButtonAttempts = new Map();
  roundKey += 1;
  const savedOverride = reze.state?.get?.(QUOTA_OVERRIDE_STATE);
  quotaOverride =
    Number.isInteger(savedOverride) && savedOverride >= 0
      ? savedOverride
      : null;
  reze.state?.del?.(QUOTA_OVERRIDE_STATE);
  checkAvailable();

  reze.registerCommand("reze_bot_status", commandStatus);
  reze.registerCommand("reze_bot_diagnostic", commandDiagnostic);
  reze.registerCommand("reze_bot_quota", commandQuota);

  core.on("round_start_pre", () => {
    roundKey += 1;
    assigned.clear();
    baselineOrigins.clear();
    lastButtonAttempts.clear();
  });
  core.on("round_start", () => {
    syncBehavior();
    retireFollowingBots();
    reconcileQuota();
    assignStageGoals();
    updateMovementMetrics();
  });
  core.on("stage_changed", () => assignStageGoals());
  core.on("tick_10hz", () => pressActiveEscapeButton());
  core.on("tick_1hz", () => {
    syncBehavior();
    retireFollowingBots();
    reconcileQuota();
    assignStageGoals();
    updateMovementMetrics();
  });
  reze.on?.("prepare_reload", () => {
    reze.state?.set?.(
      QUOTA_OVERRIDE_STATE,
      quotaOverride
    );
  });

  syncBehavior();
  reconcileQuota();
  updateMovementMetrics();
}

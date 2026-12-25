import * as reze from "reze";
import * as cfg from "../../core/config.js";
import { clamp } from "../../core/utils.js";

export const MAX_BOTS = 31;
export const TASK_FOLLOW_USER = 3;
export const PERSONALITY_NORMAL = 0;
export const PERSONALITY_RUSHER = 1;
export const PERSONALITY_CAREFUL = 2;
export const SEEDING_PRESETS = Object.freeze(["transparent_dead_hour", "human_triggered", "off"]);

export const TASK_NAMES = Object.freeze([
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

export function personalityId(name) {
  switch (name) {
    case "normal":
      return PERSONALITY_NORMAL;
    case "rusher":
      return PERSONALITY_RUSHER;
    case "careful":
      return PERSONALITY_CAREFUL;
    default:
      return -1;
  }
}

function normalizeBackend(raw) {
  return String(raw).toLowerCase() === "native" ? "native" : "yapb";
}

export function resolveTransparentStatus(backend, seeding, readCvar) {
  const join = seeding.preset === "human_triggered" || seeding.joinAfterPlayer;
  if (backend === "native") {
    return { transparent: true, showLatency: 1, showAvatars: 0, joinAfterPlayer: join };
  }
  const showLatency = Math.trunc(readCvar("yb_show_latency", seeding.transparentBotTag ? 1 : 0));
  const showAvatars = Math.trunc(readCvar("yb_show_avatars", 0));
  const joinAfterPlayer = Math.trunc(readCvar("yb_join_after_player", join ? 1 : 0)) === 1;
  return { transparent: showLatency === 1 && showAvatars === 0, showLatency, showAvatars, joinAfterPlayer };
}

function normalizeChatMode(raw) {
  const mode = String(raw || "manual").toLowerCase();
  return mode === "auto" || mode === "manual" || mode === "off" ? mode : "manual";
}

function normalizeSeedingPreset(raw) {
  const preset = String(raw ?? "transparent_dead_hour").trim().toLowerCase();
  return SEEDING_PRESETS.includes(preset) ? preset : "transparent_dead_hour";
}

export function resolveShowLatency(seeding, currentValue = 0) {
  const want = seeding?.transparentBotTag !== false ? 1 : 0;
  if (seeding?.forbidFakePing !== false) return want;
  return want === 0 && Number(currentValue) === 2 ? 2 : want;
}

export function readConfig() {
  const domain = cfg.getDomain?.("bots") || {};
  const target = Number(cfg.get("bots.target_total", domain.target_total ?? 15));
  const seeding = domain.seeding && typeof domain.seeding === "object" ? domain.seeding : {};
  const behavior = domain.behavior && typeof domain.behavior === "object" ? domain.behavior : {};
  const tactics = domain.tactics && typeof domain.tactics === "object" ? domain.tactics : {};
  const hazards = domain.hazards && typeof domain.hazards === "object" ? domain.hazards : {};

  const boolOpt = (section, key, obj, fallback) =>
    Boolean(cfg.get(`bots.${section}.${key}`, obj[key] ?? fallback));
  const intOpt = (section, key, obj, fallback, min, max) =>
    Math.trunc(clamp(Number(cfg.get(`bots.${section}.${key}`, obj[key] ?? fallback)), min, max));
  const numOpt = (section, key, obj, fallback, min, max) =>
    clamp(Number(cfg.get(`bots.${section}.${key}`, obj[key] ?? fallback)), min, max);
  const strOpt = (section, key, obj, fallback) =>
    String(cfg.get(`bots.${section}.${key}`, obj[key] ?? fallback));

  return {
    brain: { enabled: boolOpt("brain", "enabled", domain.brain ?? {}, true) },
    backend: normalizeBackend(cfg.get("bots.backend", domain.backend)),
    targetTotal: Number.isFinite(target) ? Math.trunc(clamp(target, 0, 32)) : 15,
    seeding: {
      preset: normalizeSeedingPreset(
        cfg.get("bots.seeding.preset", seeding.preset ?? "transparent_dead_hour")
      ),
      joinAfterPlayer: boolOpt("seeding", "join_after_player", seeding, false),
      transparentBotTag: boolOpt("seeding", "transparent_bot_tag", seeding, true),
      forbidFakePing: boolOpt("seeding", "forbid_fake_ping", seeding, true),
      namePrefix: (() => {
        const raw = cfg.get("bots.seeding.name_prefix", seeding.name_prefix ?? "");
        return raw == null ? "" : String(raw);
      })(),
    },
    behavior: {
      followPercent: intOpt("behavior", "follow_percent", behavior, 0, 0, 100),
      maxFollowers: intOpt("behavior", "max_followers", behavior, 0, 0, 8),
      personality: strOpt("behavior", "preferred_personality", behavior, "rusher").toLowerCase(),
      difficulty: intOpt("behavior", "difficulty", behavior, 3, 0, 4),
      campingAllowed: boolOpt("behavior", "camping_allowed", behavior, false),
      walkingAllowed: boolOpt("behavior", "walking_allowed", behavior, false),
      teamSemiclip: boolOpt("behavior", "team_semiclip", behavior, true),
      thinkFps: intOpt("behavior", "think_fps", behavior, 60, 10, 90),
      pressEscapeButtons: boolOpt("behavior", "press_escape_buttons", behavior, true),
      buttonUseRadius: numOpt("behavior", "button_use_radius", behavior, 128.0, 48.0, 160.0),
      chatMode: normalizeChatMode(strOpt("behavior", "chat_mode", behavior, "manual")),
      radioMode: intOpt("behavior", "radio_mode", behavior, 0, 0, 2),
      botBuy: boolOpt("behavior", "bot_buy", behavior, false),
      checkDarkness: boolOpt("behavior", "check_darkness", behavior, false),
      pathSmooth: boolOpt("behavior", "path_smooth", behavior, false),
      breakableHealthLimit: numOpt("behavior", "breakable_health_limit", behavior, 500.0, 0.0, 100000.0),
    },
    tactics: {
      enabled: boolOpt("tactics", "enabled", tactics, true),
      defenderRatio: numOpt("tactics", "defender_ratio", tactics, 0.4, 0.0, 1.0),
      fallbackLeadSec: numOpt("tactics", "fallback_lead_sec", tactics, 4.0, 0.0, 30.0),
      goalReassertSec: numOpt("tactics", "goal_reassert_sec", tactics, 2.0, 0.5, 30.0),
      zombieDirector: boolOpt("tactics", "zombie_director", tactics, true),
      obeyLeaderMarkers: boolOpt("tactics", "obey_leader_markers", tactics, true),
      calloutCooldownSec: numOpt("tactics", "callout_cooldown_sec", tactics, 12.0, 0.0, 120.0),
      useRoleLoadouts: boolOpt("tactics", "use_role_loadouts", tactics, true),
    },
    hazards: {
      stuckRecovery: boolOpt("hazards", "stuck_recovery", hazards, true),
      stuckRerouteSec: numOpt("hazards", "stuck_reroute_sec", hazards, 2.5, 0.5, 30.0),
      stuckUnstuckSec: numOpt("hazards", "stuck_unstuck_sec", hazards, 5.0, 1.0, 60.0),
      vehicleBoarding: boolOpt("hazards", "vehicle_boarding", hazards, true),
      bossCombat: boolOpt("hazards", "boss_combat", hazards, true),
      bossBurstDamage: numOpt("hazards", "boss_burst_damage", hazards, 22, 0, 500),
      laserDodge: boolOpt("hazards", "laser_dodge", hazards, true),
      laserDodgeChance: numOpt("hazards", "laser_dodge_chance", hazards, 0.85, 0.0, 1.0),
    },
  };
}

export function syncBehavior(
  cfgSnapshot,
  {
    getDesiredPersonality,
    onMissingGraph,
    breakableHealthLimitOverride = 0,
    ignoreEnemiesOverride = false,
  } = {}
) {
  const behavior = cfgSnapshot.behavior;
  const seeding = cfgSnapshot.seeding || {
    preset: "transparent_dead_hour",
    joinAfterPlayer: false,
    transparentBotTag: true,
    forbidFakePing: true,
    namePrefix: "",
  };
  const native = cfgSnapshot.backend === "native";
  if (!native && !syncYapbCvars(behavior, seeding, breakableHealthLimitOverride, ignoreEnemiesOverride)) return false;
  const defaultPersonality = personalityId(behavior.personality);
  if (native) {
    reze.bots.setNativeConfig?.(behavior.difficulty, defaultPersonality, behavior.thinkFps, seeding.namePrefix);
  }
  const hasChatApi =
    typeof reze.bots.getChatMode === "function" &&
    typeof reze.bots.setChatMode === "function";

  for (const id of reze.bots.list?.() || []) {
    const state = reze.bots.getState?.(id);
    if (!state) continue;
    if (Number(state.difficulty) !== behavior.difficulty) {
      reze.bots.setDifficulty?.(id, behavior.difficulty);
    }
    const desiredPersonality = getDesiredPersonality
      ? getDesiredPersonality(id, defaultPersonality)
      : defaultPersonality;
    if (desiredPersonality >= 0 && Number(state.personality) !== desiredPersonality) {
      reze.bots.setPersonality?.(id, desiredPersonality);
    }
    if (hasChatApi && reze.bots.getChatMode(id) !== behavior.chatMode) {
      reze.bots.setChatMode(id, behavior.chatMode);
    }
  }

  if (typeof reze.bots.hasGraph === "function" && !reze.bots.hasGraph() &&
      !(native && reze.bots.brainStatus?.()?.navLoaded)) {
    onMissingGraph?.();
  }
  return true;
}

function syncYapbCvars(behavior, seeding, breakableHealthLimitOverride, ignoreEnemiesOverride) {
  const effectiveBreakableLimit = Math.max(
    behavior.breakableHealthLimit,
    Number(breakableHealthLimitOverride) || 0
  );
  const floatValue = reze.server.getCvarFloat?.bind(reze.server);
  const stringValue = reze.server.getCvarString?.bind(reze.server);
  const setFloat = reze.server.setCvarFloat?.bind(reze.server);
  const setString = reze.server.setCvarString?.bind(reze.server);
  if (!floatValue || !stringValue || !setFloat || !setString) return false;

  const desiredShowLatency = resolveShowLatency(seeding, floatValue("yb_show_latency"));
  const desiredJoinAfterPlayer =
    seeding.preset === "human_triggered" || seeding.joinAfterPlayer === true ? 1 : 0;

  const floats = [
    ["yb_user_follow_percent", behavior.followPercent],
    ["yb_user_max_followers", behavior.maxFollowers],
    ["yb_difficulty", behavior.difficulty],
    ["yb_difficulty_auto", 0],
    ["yb_difficulty_lock", 0],
    ["yb_dont_shoot", 0],
    ["yb_ignore_enemies", ignoreEnemiesOverride ? 1 : 0],
    ["yb_ignore_enemies_after_spawn_time", 0],
    ["yb_stab_close_enemies", 1],
    ["yb_camping_allowed", behavior.campingAllowed ? 1 : 0],
    ["yb_walking_allowed", behavior.walkingAllowed ? 1 : 0],
    ["yb_has_team_semiclip", behavior.teamSemiclip ? 1 : 0],
    ["yb_think_fps", behavior.thinkFps],
    ["yb_botbuy", behavior.botBuy ? 1 : 0],
    ["yb_economics_rounds", behavior.botBuy ? 1 : 0],
    ["yb_radio_mode", behavior.radioMode],
    ["yb_check_darkness", behavior.checkDarkness ? 1 : 0],
    ["yb_path_astar_post_smooth", behavior.pathSmooth ? 1 : 0],
    ["yb_breakable_health_limit", effectiveBreakableLimit],
    ["yb_freeze_bots", 0],
    ["yb_show_latency", desiredShowLatency],
    ["yb_show_avatars", 0],
    ["yb_join_after_player", desiredJoinAfterPlayer],
  ];
  for (const [name, expected] of floats) {
    if (floatValue(name) !== expected) setFloat(name, expected);
  }
  if (stringValue("yb_preferred_personality") !== behavior.personality) {
    setString("yb_preferred_personality", behavior.personality);
  }
  if (stringValue("yb_name_prefix") !== seeding.namePrefix) {
    setString("yb_name_prefix", seeding.namePrefix);
  }
  return true;
}

const PROFILE_KEY_LIST = [
  "retreatBias", "defendBias", "triggerBias", "barrierBias", "vehicleBias", "commitBonus",
  "congestionWeight", "bailoutMarginSec", "cooldownExponent", "triggerRadius",
  "steerDangerHorizon", "laserHorizonSec", "stuckDecayPerSec", "combatSprintSuppress",
];
const PROFILE_KEYS = new Set(PROFILE_KEY_LIST);
const DECIMAL_RE = /^-?\d+(?:\.\d+)?$/;

export function runProfileCommand(args, bots, print) {
  if (!args.length) return print("Usage: reze_bot_profile reset | pack v1,...,v14 | key=value ...");
  const profile = {};
  if (args[0] === "pack") {
    if (args.length !== 2) return print("profile=invalid");
    const parts = args[1].split(",");
    if (parts.length !== PROFILE_KEY_LIST.length) return print("profile=invalid");
    for (let i = 0; i < parts.length; ++i) {
      if (!DECIMAL_RE.test(parts[i])) return print("profile=invalid");
      const value = Number(parts[i]);
      if (!Number.isFinite(value)) return print("profile=invalid");
      profile[PROFILE_KEY_LIST[i]] = value;
    }
  } else if (!(args.length === 1 && args[0] === "reset")) {
    for (const arg of args) {
      const match = /^([a-zA-Z][a-zA-Z0-9]*)=(-?\d+(?:\.\d+)?)$/.exec(arg);
      if (!match || !PROFILE_KEYS.has(match[1]) || match[1] in profile) return print("profile=invalid");
      const value = Number(match[2]);
      if (!Number.isFinite(value)) return print("profile=invalid");
      profile[match[1]] = value;
    }
  }
  print(bots.setBrainProfile(profile) ? "profile=ok" : "profile=invalid");
}

export function runRecordCommand(args, bots, print) {
  const [action, option] = args;
  if (action === "status" && args.length === 1) {
    const { recording, recordedSamples } = bots.brainStatus();
    print(`recording=${recording ? 1 : 0} samples=${recordedSamples}`);
  } else if (action === "start" && args.length <= 2 && /^\d+$/.test(option ?? "0")) {
    const started = bots.startRecording(Number(option ?? 0));
    print(started ? "Recording started" : "Recording start failed");
  } else if (action === "stop" && args.length <= 2 && (option === undefined || option === "nosave")) {
    const { stopped, saved, path, samples } = bots.stopRecording(option !== "nosave");
    print(`stopped=${Number(stopped)} saved=${Number(saved)} samples=${samples} path=${path}`);
  } else {
    print("Usage: reze_bot_record start [playerId] | stop [nosave] | status");
  }
}

export function runTestModeCommand(args, bots, state, print) {
  const [mode] = args;
  if (args.length !== 1 || !["stage0", "stage1", "reset"].includes(mode)) {
    print("Usage: reze_bot_testmode stage0|stage1|reset");
    return;
  }
  if (mode === "reset") {
    bots.setTestOverrides?.(null);
    state?.del?.("bots.test_no_infect");
  } else {
    bots.setTestOverrides?.({ disableCombat: true, bypassDoors: mode === "stage0" });
    state?.set?.("bots.test_no_infect", true);
  }
  print(`testmode=${mode}`);
}

export function runTraceCommand(args, bots, print) {
  const [action, seed = "0"] = args;
  if (action === "start" && args.length <= 2 && /^\d+$/.test(seed) && Number(seed) <= 0xffffffff) {
    print(bots.startTrace(Number(seed)) ? "Trace started" : "Trace start failed");
  } else if (args.length === 1 && (action === "status" || action === "stop")) {
    const status = action === "stop" ? bots.stopTrace() : bots.traceStatus();
    const key = action === "stop" ? "stopped" : "active";
    print(`${key}=${Number(status[key])} written=${status.written} dropped=${status.dropped} path=${status.path}`);
  } else {
    print("Usage: reze_bot_trace start [seed] | stop | status");
  }
}

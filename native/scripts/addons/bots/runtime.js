import * as reze from "reze";
import * as cfg from "../../core/config.js";

export const CSW_HEGRENADE = 4;
export const CSW_FLASHBANG = 25;
export const CSW_SMOKEGRENADE = 9;
export const FL_ONGROUND = 1 << 9;
export const MAX_SLOTS = 32;
export const PLANNER_BATCH_SIZE = 5;

export const SKILL_PROFILES = Object.freeze({
  casual: Object.freeze({
    reactionSec: 0.30,
    maxTurnRateDeg: 210,
    aimSmoothness: 8.5,
    aimNoiseDeg: 2.4,
    burstDurationSec: 0.45,
    burstPauseSec: 0.22,
    allowDoubleJump: true,
    allowCrouchOnKb: false,
    allowKnifeSprint: true,
    laserDodgeRate: 0.60,
  }),
  regular: Object.freeze({
    reactionSec: 0.20,
    maxTurnRateDeg: 320,
    aimSmoothness: 12.0,
    aimNoiseDeg: 1.3,
    burstDurationSec: 0.55,
    burstPauseSec: 0.14,
    allowDoubleJump: true,
    allowCrouchOnKb: true,
    allowKnifeSprint: true,
    laserDodgeRate: 0.80,
  }),
  veteran: Object.freeze({
    reactionSec: 0.13,
    maxTurnRateDeg: 440,
    aimSmoothness: 16.5,
    aimNoiseDeg: 0.6,
    burstDurationSec: 0.65,
    burstPauseSec: 0.10,
    allowDoubleJump: true,
    allowCrouchOnKb: true,
    allowKnifeSprint: true,
    laserDodgeRate: 0.92,
  }),
});

export const HUMAN_LOADOUTS = Object.freeze({
  runner: Object.freeze({
    primaryKeys: ["p90", "mp5", "m4a1", "famas"],
    secondaryKeys: ["deagle", "usp", "fiveseven"],
  }),
  defender: Object.freeze({
    primaryKeys: ["m249", "p90", "xm1014", "m3"],
    secondaryKeys: ["deagle", "elite"],
  }),
  flex: Object.freeze({
    primaryKeys: ["p90", "m4a1", "ak47", "aug"],
    secondaryKeys: ["deagle", "usp", "glock18"],
  }),
});

export const BOSS_LOADOUT = Object.freeze({
  primaryKeys: Object.freeze(["awp", "m249", "m4a1", "p90"]),
  secondaryKeys: Object.freeze(["deagle", "fiveseven"]),
});

export const DEFAULT_NAMES = [
  "Vanguard", "Cipher", "Kestrel", "Rook", "Specter", "Pulse",
  "Nova", "Beacon", "Warden", "Sable", "Drift", "Talon",
  "Orion", "Helix", "Jolt", "Flint", "Echo", "Aegis",
  "Strider", "Volt", "Brimstone", "Maverick", "Cobalt", "Vector",
];

export const state = {
  initialized: false,
  botCfg: {
    enabled: true,
    deferToExternalBots: true,
    targetTotal: 15,
    minBots: 0,
    maxBots: 24,
    joinDelaySec: 1.0,
    kickPreferDead: true,
    roundSkipEnabled: true,
    roundSkipGraceSec: 2.5,
    skills: { casual: 0.25, regular: 0.50, veteran: 0.25 },
    humanArchetypes: { runner: 0.35, defender: 0.45, flex: 0.20 },
    zombieArchetypes: { rusher: 0.45, flanker: 0.35, tank: 0.20 },
    names: DEFAULT_NAMES.slice(),
  },
  quotaOverride: -1,
  targetTotalOverride: -1,
  lastJoinTime: -10.0,
  plannerCursor: 1,
  roundSkipStartAt: 0,
  roundSkipFired: false,
  nameCursor: 0,
  mapObjectives: [],
  mapSpawns: [],
  progressionTargets: [],
  completedTargets: new Set(),
  safeProgressAnchors: new Map(),
  lastSafeProgressAnchor: null,
  lastSafeProgressTarget: "",
  buttonPressedUntil: new Map(),
  botMeta: Array.from({ length: MAX_SLOTS + 1 }, () => null),
  laserDodgeDecisions: new Map(),
  trustOverrides: new Map(),
  realThrows: new Map(),
  pendingOutcomes: new Map(),
  debugPlayer: 0,
  debugSprite: 0,
  lastWorldSnapshot: null,
  navQueriesLeft: 0,
  plannerBatch: PLANNER_BATCH_SIZE,
  plannerDurationEmaMs: 0,
  plannerDeadlineMs: 0,
  watchdogScale: 1,
};

export function targetKey(t) {
  if (!t || !t.position) return "";
  const rx = Math.round(t.position.x / 32);
  const ry = Math.round(t.position.y / 32);
  return `${t.kind || "objective"}:${Number.isInteger(t.bspIndex) ? t.bspIndex : -1}:${rx},${ry}`;
}

export function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

export function numberSetting(path, fallback, lo, hi) {
  const raw = cfg.get(path, fallback);
  if (typeof raw !== "number" || !Number.isFinite(raw)) {
    reze.server.error(`[ReZE Bots] Invalid ${path}; using ${fallback}.`);
    return fallback;
  }
  return clamp(raw, lo, hi);
}

export function hasBotsApi() {
  return Boolean(reze.bots && typeof reze.bots.create === "function");
}

export function isYapbLoaded() {
  const ybQuota = (reze.server.getCvarString("yb_quota") || "").trim();
  const ybVer = (reze.server.getCvarString("yapb_version") || "").trim();
  return ybQuota !== "" || ybVer !== "";
}

export function pickWeighted(weights, fallbackKey) {
  const entries = Object.entries(weights || {});
  let total = 0;
  for (const [, w] of entries) {
    if (Number.isFinite(w) && w > 0) total += w;
  }
  if (total <= 0) return fallbackKey;
  let r = Math.random() * total;
  for (const [k, w] of entries) {
    if (!Number.isFinite(w) || w <= 0) continue;
    r -= w;
    if (r <= 0) return k;
  }
  return fallbackKey;
}

export function createDefaultMeta(tierOverride = "") {
  const tier = tierOverride && SKILL_PROFILES[tierOverride]
    ? tierOverride
    : pickWeighted(state.botCfg.skills, "regular");
  const humanArch = pickWeighted(state.botCfg.humanArchetypes, "defender");
  const zombieArch = pickWeighted(state.botCfg.zombieArchetypes, "rusher");
  return {
    tier,
    humanArch,
    zombieArch,
    flankSign: Math.random() < 0.5 ? 1 : -1,
    roamTarget: null,
    roamUntil: 0,
    lastNadeAt: -10.0,
    nextCheckAt: 0,
    navPlan: null,
    navPlanAt: -10.0,
    navGoalKey: "",
    navWpIdx: 0,
    navQueryDeferred: false,
    lastCommand: null,
    lastCommandAt: -10,
    spawnOrigin: null,
    activeSubGoal: "",
    blockedTargets: {},
    activeTargetKey: "",
    narrowSegment: "",
    narrowLeader: 0,
    narrowExitIndex: -1,
    narrowGoalKey: "",
    narrowSegmentsCrossed: 0,
    firstNarrowCrossedAt: -1,
    waterRouteActive: false,
    stuckRecoveryAt: 0,
    lastRouteReplanAt: -10,
    lastRouteTargetKey: "",
    lastRouteDirection: null,
    lastDryTargetKey: "",
    lastDryWaypoint: null,
    lastSafeTargetKey: "",
    lastSafeWaypoint: null,
    routeRetainUntil: 0,
    progressionInteractions: 0,
    lastInteractionTarget: "",
    lastSafeCrossingTarget: "",
    buttonUseStart: 0,
    contacts: [],
    grenade: null,
    nextBuyAt: reze.server.gameTime + (state.botCfg.buyDelay ?? 4) + Math.random() * 8,
    blindUntil: 0,
    nextMateriaAt: 0,
    nextHintAt: 0,
    tacticalHint: null,
    loadoutKind: "",
  };
}

export function pickBotName() {
  const activeNames = new Set();
  for (const p of reze.players.all()) {
    activeNames.add(String(p.name || "").toLowerCase());
  }
  const pool = state.botCfg.names.length > 0 ? state.botCfg.names : DEFAULT_NAMES;
  for (let i = 0; i < pool.length; i++) {
    const idx = (state.nameCursor + i) % pool.length;
    const candidate = pool[idx];
    if (!activeNames.has(candidate.toLowerCase())) {
      state.nameCursor = (idx + 1) % pool.length;
      return candidate;
    }
  }
  state.nameCursor = (state.nameCursor + 1) % pool.length;
  const suffix = Math.floor(10 + Math.random() * 89);
  return `${pool[state.nameCursor].slice(0, 14)}_${suffix}`;
}

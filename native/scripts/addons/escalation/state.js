import * as reze from "reze";
import * as cfg from "../../core/config.js";
import { clamp } from "../../core/utils.js";

export const Stage = Object.freeze({
  STANDARD: 1,
  OUTBREAK: 2,
  BLACKOUT: 3,
  CATACLYSM: 4,
});

export const MAX_STAGE = 4;
export const MOD_SOURCE_KEY = "escalation_stage";
export const STATE_KEY = "escalation.state";
export const STORAGE_NS = "escalation";
export const THUNDER_SOUND = "ambience/thunder_clap.wav";
export const LIGHTNING_MIN_SEC = 16;
export const LIGHTNING_RAND_SEC = 6;
export const LIGHTNING_PULSE_MS = 120;
export const BLACKOUT_STEP_SEC = 20;
export const BLACKOUT_HUMAN_LIGHTS = ["k", "g", "d"];
export const FINAL_HOLD_RE = /heli|chopper|boat|escape|nuke|final|extract|last|depart|train|rescue/i;

export const STAGE_META = {
  1: {
    key: "standard",
    name: "STANDARD",
    humanLight: "m",
    zombieLight: "m",
    zombieSpeedMult: 1.0,
    zombieKbTakenMult: 1.0,
    laserIntensity: "",
    color: { r: 140, g: 220, b: 255 },
  },
  2: {
    key: "outbreak",
    name: "OUTBREAK",
    humanLight: "k",
    zombieLight: "m",
    zombieSpeedMult: 1.04,
    zombieKbTakenMult: 0.92,
    laserIntensity: "",
    color: { r: 255, g: 200, b: 60 },
  },
  3: {
    key: "blackout",
    name: "BLACKOUT",
    humanLight: BLACKOUT_HUMAN_LIGHTS,
    zombieLight: "j",
    zombieSpeedMult: 1.07,
    zombieKbTakenMult: 0.86,
    laserIntensity: "normal",
    color: { r: 255, g: 120, b: 40 },
  },
  4: {
    key: "cataclysm",
    name: "CATACLYSM",
    humanLight: "d",
    zombieLight: "j",
    zombieSpeedMult: 1.1,
    zombieKbTakenMult: 0.8,
    laserIntensity: "cataclysm",
    color: { r: 255, g: 55, b: 55 },
  },
};

export const escState = {
  initialized: false,
  mapName: "",
  currentStage: 1,
  consecutiveWipes: 0,
  clearsThisMap: 0,
  totalMapClears: 0,
  eclipseStep: 0,
  gauntletTriggeredThisRound: false,
  defendsThisRound: 0,
  nextLightningAt: 0,
  lightningRestoreTimer: 0,
  barricadeEnts: new Set(),
};

export function clampStage(stageNum) {
  return clamp(Math.round(Number(stageNum) || 1), 1, MAX_STAGE);
}

export function getFallbackWipes() {
  return Math.max(1, Math.floor(Number(cfg.get("escalation.fallback_wipes", 3))));
}

export function isEnabled() {
  return Boolean(cfg.get("escalation.enabled", true));
}

export function currentHumanLightForStage() {
  if (escState.currentStage === Stage.BLACKOUT) {
    return BLACKOUT_HUMAN_LIGHTS[clamp(escState.eclipseStep, 0, 2)];
  }
  return STAGE_META[escState.currentStage].humanLight;
}

export function getStageMeta(stageNum = escState.currentStage) {
  const s = clampStage(stageNum);
  const meta = STAGE_META[s];
  return {
    stage: s,
    key: meta.key,
    name: meta.name,
    humanLight: s === Stage.BLACKOUT ? BLACKOUT_HUMAN_LIGHTS[clamp(escState.eclipseStep, 0, 2)] : meta.humanLight,
    zombieLight: meta.zombieLight,
    zombieSpeedMult: meta.zombieSpeedMult,
    zombieKbTakenMult: meta.zombieKbTakenMult,
    laserIntensity: meta.laserIntensity,
    color: { r: meta.color.r, g: meta.color.g, b: meta.color.b },
  };
}

export function getEscalationState() {
  const meta = getStageMeta();
  return {
    enabled: isEnabled(),
    mapName: escState.mapName,
    stage: escState.currentStage,
    maxStage: MAX_STAGE,
    stageKey: meta.key,
    stageName: meta.name,
    consecutiveWipes: escState.consecutiveWipes,
    fallbackWipes: getFallbackWipes(),
    clearsThisMap: escState.clearsThisMap,
    totalMapClears: escState.totalMapClears,
    eclipseStep: escState.eclipseStep,
    gauntletTriggeredThisRound: escState.gauntletTriggeredThisRound,
    barricadeCount: escState.barricadeEnts.size,
  };
}

export function persistState() {
  reze.state.set(STATE_KEY, {
    mapName: escState.mapName,
    stage: escState.currentStage,
    consecutiveWipes: escState.consecutiveWipes,
    clearsThisMap: escState.clearsThisMap,
    eclipseStep: escState.eclipseStep,
    gauntletTriggeredThisRound: escState.gauntletTriggeredThisRound,
  });
}

export function restoreState() {
  const snap = reze.state.get(STATE_KEY);
  if (snap && typeof snap === "object" && String(snap.mapName || "") === escState.mapName) {
    escState.currentStage = clampStage(snap.stage);
    escState.consecutiveWipes = Math.max(0, Math.floor(Number(snap.consecutiveWipes) || 0));
    escState.clearsThisMap = Math.max(0, Math.floor(Number(snap.clearsThisMap) || 0));
    escState.eclipseStep = clamp(Math.floor(Number(snap.eclipseStep) || 0), 0, 2);
    escState.gauntletTriggeredThisRound = Boolean(snap.gauntletTriggeredThisRound);
  }
}

export function loadHallOfFame() {
  const saved = reze.storage.load(STORAGE_NS, escState.mapName);
  if (saved && typeof saved === "object") {
    escState.totalMapClears = Math.max(0, Math.floor(Number(saved.totalClears) || 0));
  } else {
    escState.totalMapClears = 0;
  }
}

export function saveHallOfFame(lastHeroNames) {
  const prev = reze.storage.load(STORAGE_NS, escState.mapName);
  const totalClears = Math.max(
    escState.totalMapClears,
    Math.floor(Number(prev && prev.totalClears) || 0) + 1
  );
  escState.totalMapClears = totalClears;
  reze.storage.save(STORAGE_NS, escState.mapName, {
    totalClears,
    lastClearedAt: reze.server.realTime,
    lastHeroNames,
  });
}

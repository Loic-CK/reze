/**
 * ReZE Native v2 — Multi-Stage "Escalation Campaign" Auto-Synthesizer (`addons/escalation.js`)
 *
 * A self-driving 4-stage difficulty campaign that runs cleanly ALONGSIDE the
 * opt-in manual map stages (`modules/stagehud.js` + `director.getStageFlow()`):
 * this addon never touches `director.setStage()` / `getStageFlow()` /
 * `mapprofile.toTriggerRules()` — it owns its own stage counter, modifiers,
 * per-client lighting, barricades, and Hall-of-Fame persistence.
 *
 * Stages (escalation.* config, all optional):
 *   1 STANDARD    — baseline (no modifiers, light "m"/"m")
 *   2 OUTBREAK    — zombies +4% speed, -8% knockback taken, humans dim to "k"
 *   3 BLACKOUT    — human light eclipses "k"->"g"->"d" at 0s/20s/40s of the
 *                   active round, zombies "j", laser gauntlet intensity "normal"
 *   4 CATACLYSM   — humans "d", zombies "j", +10% speed, -20% KB taken,
 *                   cataclysm laser gauntlet + ambient lightning pulses
 *
 * Progression: humans escaping/surviving advances the stage (win); wiping
 * (zombies infect all) counts consecutive wipes and drops one stage after
 * `escalation.fallback_wipes` (default 3). Clearing stage 4 = CAMPAIGN CLEARED:
 * AP/XP bonuses for alive humans, per-map Hall of Fame in `reze.storage`, and
 * (configurable) reset to stage 1.
 *
 * Final-hold defends (label regex or last profile defend stage) auto-trigger
 * the lasers addon gauntlet at stage >= 3 (`escalation.auto_lasers`).
 *
 * Runtime state is mirrored to `reze.state` ("escalation.state") so a mid-round
 * `reze_js_reload` preserves the campaign; per-map clears persist via
 * `reze.storage` ("escalation"/<mapName>).
 *
 * Commands: `reze_escalation [status|set <1-4>|advance|reset]` (console always;
 * in-game set/advance/reset gated by admin.isAdmin) and chat `/escalation`,
 * `/campaign` (status for everyone).
 *
 * PINNED EXPORT CONTRACT:
 *   Stage                                  frozen enum { STANDARD..CATACLYSM }
 *   initEscalation(): void
 *   isEnabled(): boolean                   (cfg "escalation.enabled", default true)
 *   getStageMeta(stageNum?): StageMeta
 *   getEscalationState(): object
 *   setEscalationStage(stageNum, reason?): boolean
 *   advanceStage(reason?): number
 *   recordRoundResult(winReason): { prevStage, newStage, clearedCampaign, droppedOnWipe }
 *   applyStageLighting(playerId?): void
 *   isFinalHoldDefend(defendEv): boolean
 */

import * as reze from "reze";
import * as cfg from "../core/config.js";
import * as core from "../core/engine.js";
import * as classes from "../modules/classes.js";
import * as director from "../modules/director.js";
import * as mapprofile from "../modules/mapprofile.js";
import * as econ from "../modules/economy.js";
import * as hud from "../modules/hud.js";
import * as admin from "../modules/admin.js";
import * as lasers from "./lasers.js";

// ============================================================================
// Public Constants
// ============================================================================

export const Stage = Object.freeze({
  STANDARD: 1,
  OUTBREAK: 2,
  BLACKOUT: 3,
  CATACLYSM: 4,
});

const MAX_STAGE = 4;
const MOD_SOURCE_KEY = "escalation_stage";
const STATE_KEY = "escalation.state";
const STORAGE_NS = "escalation";
const THUNDER_SOUND = "ambience/thunder_clap.wav";
const LIGHTNING_MIN_SEC = 16;
const LIGHTNING_RAND_SEC = 6; // pulses every ~16-22s
const LIGHTNING_PULSE_MS = 120;
const BLACKOUT_STEP_SEC = 20; // eclipse step at 0s/20s/40s of the active round

// Stage 3 human light eclipse sequence: "k" -> "g" -> "d"
const BLACKOUT_HUMAN_LIGHTS = ["k", "g", "d"];

// Final-hold label heuristic (heli/boat/nuke/final extract...)
const FINAL_HOLD_RE = /heli|chopper|boat|escape|nuke|final|extract|last|depart|train|rescue/i;

// ============================================================================
// Stage Definitions
// ============================================================================

const STAGE_META = {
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
    humanLight: BLACKOUT_HUMAN_LIGHTS, // eclipse sequence, resolved per eclipseStep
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

// ============================================================================
// Module State
// ============================================================================

let initialized = false;

let mapName = "";
let currentStage = 1;
let consecutiveWipes = 0;
let clearsThisMap = 0;
let totalMapClears = 0;
let eclipseStep = 0; // stage 3: 0..2, advances at 0s/20s/40s of the active round
let gauntletTriggeredThisRound = false;
let defendsThisRound = 0;

let nextLightningAt = 0; // gameTime of the next cataclysm pulse (0 = unscheduled)
let lightningRestoreTimer = 0; // pending reze.setTimeout restoring stage lighting

const barricadeEnts = new Set(); // entity ids of spawned shortcut barricades

// ============================================================================
// Helpers
// ============================================================================

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function clampStage(stageNum) {
  return clamp(Math.round(Number(stageNum) || 1), 1, MAX_STAGE);
}

function stripQuotes(s) {
  const t = String(s || "").trim();
  if (t.length >= 2 && t.startsWith('"') && t.endsWith('"')) {
    return t.slice(1, -1).trim();
  }
  return t;
}

function tokenize(raw) {
  return String(raw || "")
    .trim()
    .split(/\s+/)
    .filter((t) => t.length > 0);
}

function getFallbackWipes() {
  return Math.max(1, Math.floor(Number(cfg.get("escalation.fallback_wipes", 3))));
}

// ============================================================================
// Persistence (reze.state hot-reload snapshot + reze.storage Hall of Fame)
// ============================================================================

function persistState() {
  reze.state.set(STATE_KEY, {
    mapName,
    stage: currentStage,
    consecutiveWipes,
    clearsThisMap,
    eclipseStep,
    gauntletTriggeredThisRound,
  });
}

function restoreState() {
  const snap = reze.state.get(STATE_KEY);
  if (snap && typeof snap === "object" && String(snap.mapName || "") === mapName) {
    currentStage = clampStage(snap.stage);
    consecutiveWipes = Math.max(0, Math.floor(Number(snap.consecutiveWipes) || 0));
    clearsThisMap = Math.max(0, Math.floor(Number(snap.clearsThisMap) || 0));
    eclipseStep = clamp(Math.floor(Number(snap.eclipseStep) || 0), 0, 2);
    gauntletTriggeredThisRound = Boolean(snap.gauntletTriggeredThisRound);
  }
}

function loadHallOfFame() {
  const saved = reze.storage.load(STORAGE_NS, mapName);
  if (saved && typeof saved === "object") {
    totalMapClears = Math.max(0, Math.floor(Number(saved.totalClears) || 0));
  } else {
    totalMapClears = 0;
  }
}

function saveHallOfFame(lastHeroNames) {
  const prev = reze.storage.load(STORAGE_NS, mapName);
  const totalClears = Math.max(
    totalMapClears,
    Math.floor(Number(prev && prev.totalClears) || 0) + 1
  );
  totalMapClears = totalClears;
  reze.storage.save(STORAGE_NS, mapName, {
    totalClears,
    lastClearedAt: reze.server.realTime,
    lastHeroNames,
  });
}

// ============================================================================
// Public State Queries
// ============================================================================

export function isEnabled() {
  return Boolean(cfg.get("escalation.enabled", true));
}

function currentHumanLightForStage() {
  if (currentStage === Stage.BLACKOUT) {
    return BLACKOUT_HUMAN_LIGHTS[clamp(eclipseStep, 0, 2)];
  }
  return STAGE_META[currentStage].humanLight;
}

export function getStageMeta(stageNum = currentStage) {
  const s = clampStage(stageNum);
  const meta = STAGE_META[s];
  return {
    stage: s,
    key: meta.key,
    name: meta.name,
    humanLight: s === Stage.BLACKOUT ? BLACKOUT_HUMAN_LIGHTS[clamp(eclipseStep, 0, 2)] : meta.humanLight,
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
    mapName,
    stage: currentStage,
    maxStage: MAX_STAGE,
    stageKey: meta.key,
    stageName: meta.name,
    consecutiveWipes,
    fallbackWipes: getFallbackWipes(),
    clearsThisMap,
    totalMapClears,
    eclipseStep,
    gauntletTriggeredThisRound,
    barricadeCount: barricadeEnts.size,
  };
}

// ============================================================================
// Stage Mutations
// ============================================================================

// Filtered DHUD helper: skips bots/HLTV and honors each player's /hud toggle.
// Positioned at y 0.22 — distinct from stagehud (0.10/0.16/0.30) and hud (0.08/0.78).
function broadcastStageDhud(opts, text) {
  for (const p of reze.players.all()) {
    if (p && p.connected && !p.bot && !p.hltv && hud.isHudEnabled(p.id)) {
      p.dhud(opts, text);
    }
  }
}

function announceStageChange(prev, next, reason) {
  const meta = getStageMeta(next);
  const c = meta.color;
  broadcastStageDhud(
    { r: c.r, g: c.g, b: c.b, x: -1, y: 0.22, holdTime: 3.5, fadeIn: 0.1, fadeOut: 0.5 },
    `ESCALATION STAGE ${next}/${MAX_STAGE}\n${meta.name}${reason && reason !== "api" ? `  (${reason})` : ""}`
  );
  reze.hud.chat(
    0,
    `^4[ReZE Escalation]^1 Stage ^3${prev}^1 -> ^3${next}/${MAX_STAGE} — ${meta.name}^1! ` +
      `Zombies: speed x${meta.zombieSpeedMult.toFixed(2)}, knockback taken x${meta.zombieKbTakenMult.toFixed(2)}.`
  );
}

export function setEscalationStage(stageNum, reason = "api") {
  const next = Math.round(Number(stageNum));
  if (!Number.isInteger(next) || next < 1 || next > MAX_STAGE) return false;

  const prev = currentStage;
  currentStage = next;

  if (next === Stage.BLACKOUT) {
    eclipseStep = 0;
  }
  if (next === Stage.CATACLYSM && nextLightningAt <= 0) {
    nextLightningAt = reze.server.gameTime + LIGHTNING_MIN_SEC + Math.random() * LIGHTNING_RAND_SEC;
  }

  persistState();
  syncAllModifiers();
  applyStageLighting(0);
  syncBarricades();

  if (prev !== next) {
    announceStageChange(prev, next, reason);
  }
  return true;
}

export function advanceStage(reason = "api") {
  if (currentStage >= MAX_STAGE) return currentStage;
  setEscalationStage(currentStage + 1, reason);
  return currentStage;
}

// ============================================================================
// Zombie Stat Modifiers (sourceKey "escalation_stage")
// ============================================================================

function syncModifiersFor(pid) {
  if (!Number.isInteger(pid) || pid < 1 || pid > 32) return;
  if (isEnabled() && currentStage >= 2 && core.isZombie(pid)) {
    const meta = getStageMeta();
    classes.addModifier(pid, classes.Stat.SPEED, MOD_SOURCE_KEY, classes.ModOp.MUL, meta.zombieSpeedMult, 0, 5);
    classes.addModifier(pid, classes.Stat.KNOCKBACK_TAKEN, MOD_SOURCE_KEY, classes.ModOp.MUL, meta.zombieKbTakenMult, 0, 5);
  } else {
    classes.clearModifiers(pid, MOD_SOURCE_KEY, true);
  }
}

function syncAllModifiers() {
  for (const p of reze.players.all()) {
    if (p && p.connected) {
      syncModifiersFor(p.id);
    }
  }
}

// ============================================================================
// Per-Client Asymmetric Lighting & Cataclysm Lightning
// ============================================================================

export function applyStageLighting(playerId = 0) {
  if (!reze.lighting) return; // native lighting API not present -> no-op

  if (!isEnabled()) {
    reze.lighting.reset();
    return;
  }

  const meta = getStageMeta();
  const applyTo = (p) => {
    if (!p || !p.connected || p.bot || p.hltv) return;
    if (core.isZombie(p.id)) {
      reze.lighting.setPlayer(p.id, meta.zombieLight, 0);
    } else {
      reze.lighting.setPlayer(p.id, currentHumanLightForStage(), 0);
    }
  };

  if (playerId > 0) {
    applyTo(reze.players.byId(playerId));
  } else {
    for (const p of reze.players.all()) {
      applyTo(p);
    }
  }
}

function cancelLightningRestore() {
  if (lightningRestoreTimer > 0) {
    reze.clearTimer(lightningRestoreTimer);
    lightningRestoreTimer = 0;
  }
}

function pulseLightning(now) {
  if (!reze.lighting) return;
  nextLightningAt = now + LIGHTNING_MIN_SEC + Math.random() * LIGHTNING_RAND_SEC;

  // Pulse every human client to full-bright "p" for 120ms
  for (const p of reze.players.all()) {
    if (!p || !p.connected || p.bot || p.hltv) continue;
    if (!core.isHuman(p.id)) continue;
    reze.lighting.setPlayer(p.id, "p", 0);
  }

  if (reze.hud && typeof reze.hud.screenShake === "function") {
    reze.hud.screenShake(0, { amplitude: 2.5, duration: 0.6, frequency: 30 });
  }

  // Ambient thunder (silently skipped when the sample is missing on disk)
  if (reze.server.fileExists(THUNDER_SOUND)) {
    reze.sound.sendAudio(0, THUNDER_SOUND, 100);
  }

  cancelLightningRestore();
  lightningRestoreTimer = reze.setTimeout(() => {
    lightningRestoreTimer = 0;
    applyStageLighting(0); // restore Stage 4 lighting
  }, LIGHTNING_PULSE_MS);
}

// ============================================================================
// Optional Destructible Shortcut Barricades (config-driven only)
// ============================================================================

function toVec3(v, fallback) {
  if (Array.isArray(v) && v.length >= 3) {
    return { x: Number(v[0]) || 0, y: Number(v[1]) || 0, z: Number(v[2]) || 0 };
  }
  if (v && typeof v === "object") {
    return { x: Number(v.x) || 0, y: Number(v.y) || 0, z: Number(v.z) || 0 };
  }
  return { x: fallback.x, y: fallback.y, z: fallback.z };
}

function destroyBarricades() {
  for (const entId of barricadeEnts) {
    const ent = reze.entities.byId(entId);
    if (ent && ent.valid) {
      ent.remove();
    }
  }
  barricadeEnts.clear();
}

function syncBarricades() {
  destroyBarricades();
  if (!isEnabled() || currentStage < 2) return;

  const list = cfg.get("escalation.barricades", []);
  if (!Array.isArray(list) || list.length === 0) return;

  for (const b of list) {
    if (!b || typeof b !== "object" || !b.origin) continue;
    const ent = reze.entities.create("func_breakable");
    if (!ent || !ent.valid) continue;
    ent.origin = toVec3(b.origin, { x: 0, y: 0, z: 0 });
    ent.setBounds(
      toVec3(b.mins, { x: -32, y: -32, z: 0 }),
      toVec3(b.maxs, { x: 32, y: 32, z: 72 })
    );
    const hp = Math.max(1, Math.floor(Number(b.health) || 1000));
    ent.maxHealth = hp;
    ent.health = hp;
    ent.solid = 2; // SOLID_BBOX
    barricadeEnts.add(ent.id);
  }
}

// ============================================================================
// Final-Hold Detection & Laser Gauntlet
// ============================================================================

export function isFinalHoldDefend(defendEv) {
  if (!defendEv || Number(defendEv.duration) < 10) return false;
  if (FINAL_HOLD_RE.test(String(defendEv.label || ""))) return true;

  const prof = mapprofile.ensureProfile();
  if (prof && Array.isArray(prof.stages)) {
    const profileDefendStages = prof.stages.filter((s) => Number(s.defendSeconds) > 0);
    if (profileDefendStages.length > 0) {
      if (defendsThisRound >= profileDefendStages.length) return true;
      const label = String(defendEv.label || "").toLowerCase();
      const matchingEscape = profileDefendStages.some(
        (s) =>
          s.isEscape &&
          (label.includes(String(s.label || "").toLowerCase()) ||
            label.includes(String(s.targetname || "").toLowerCase()))
      );
      if (matchingEscape) return true;
    }
  }
  return false;
}

function handleDefendStart(ev) {
  defendsThisRound += 1;

  if (!isEnabled()) return;
  if (!Boolean(cfg.get("escalation.auto_lasers", true))) return;
  if (!lasers || typeof lasers.isEnabled !== "function" || !lasers.isEnabled()) return;
  if (currentStage < Stage.BLACKOUT || gauntletTriggeredThisRound) return;
  if (!isFinalHoldDefend(ev)) return;

  gauntletTriggeredThisRound = true;
  persistState();

  const meta = getStageMeta();
  const durationSec = Math.min(25, Math.max(15, Number(ev.duration) || 18));
  if (typeof lasers.startGauntlet === "function") {
    lasers.startGauntlet({
      intensity: meta.laserIntensity,
      durationSec,
      label: ev.label,
    });
  }
}

// ============================================================================
// Round Results, Wipe Protection & Campaign Clears
// ============================================================================

export function recordRoundResult(winReason) {
  const prevStage = currentStage;
  const reason = Number(winReason);

  if (reason === core.WinReason.HUMANS_ESCAPED || reason === core.WinReason.HUMANS_SURVIVED) {
    consecutiveWipes = 0;

    if (currentStage < MAX_STAGE) {
      advanceStage("win");
      persistState();
      return { prevStage, newStage: currentStage, clearedCampaign: false, droppedOnWipe: false };
    }

    // Stage 4 cleared -> CAMPAIGN CLEARED
    clearsThisMap += 1;
    totalMapClears += 1;

    const bonusAp = Math.max(0, Math.floor(Number(cfg.get("escalation.clear_bonus_ap", 50))));
    const bonusXp = Math.max(0, Math.floor(Number(cfg.get("escalation.clear_bonus_xp", 120))));
    const heroes = [];
    for (const p of reze.players.alive()) {
      if (p.bot || p.hltv || !core.isHuman(p.id)) continue;
      if (bonusAp > 0) econ.addCredits(p.id, bonusAp, "api", true);
      if (bonusXp > 0) econ.addXp(p.id, bonusXp, "campaign_clear");
      heroes.push(p.name);
    }

    saveHallOfFame(heroes);
    persistState();

    broadcastStageDhud(
      { r: 255, g: 215, b: 40, x: -1, y: 0.22, holdTime: 4.5, fadeIn: 0.1, fadeOut: 0.6 },
      `CAMPAIGN CLEARED!\nCATACLYSM survived — ${mapName} cleared x${clearsThisMap}!`
    );
    reze.hud.chat(
      0,
      `^4[ReZE Escalation]^1 ^3CAMPAIGN CLEARED!^1 The horde was beaten on ^4${mapName}^1! ` +
        `Heroes: ^3${heroes.length > 0 ? heroes.join(", ") : "none"}^1 ` +
        `(+${bonusAp} AP, +${bonusXp} XP each).`
    );

    const clearedCampaign = true;
    if (Boolean(cfg.get("escalation.reset_after_clear", true))) {
      setEscalationStage(1, "campaign_clear");
    }
    return { prevStage, newStage: currentStage, clearedCampaign, droppedOnWipe: false };
  }

  if (reason === core.WinReason.ZOMBIES_INFECTED_ALL) {
    consecutiveWipes += 1;
    const fb = getFallbackWipes();

    if (currentStage > 1 && consecutiveWipes >= fb) {
      const droppedTo = currentStage - 1;
      consecutiveWipes = 0;
      setEscalationStage(droppedTo, "wipe_protection");
      persistState();

      const meta = getStageMeta();
      broadcastStageDhud(
        { r: 255, g: 90, b: 60, x: -1, y: 0.22, holdTime: 3.5, fadeIn: 0.1, fadeOut: 0.5 },
        `WIPE PROTECTION\nStage ${prevStage} -> ${droppedTo} — ${meta.name}`
      );
      reze.hud.chat(
        0,
        `^4[ReZE Escalation]^1 Wipe protection kicked in: campaign stage dropped from ^3${prevStage}^1 to ^3${droppedTo}^1 (${meta.name}).`
      );
      return { prevStage, newStage: currentStage, clearedCampaign: false, droppedOnWipe: true };
    }

    persistState();
    return { prevStage, newStage: currentStage, clearedCampaign: false, droppedOnWipe: false };
  }

  return { prevStage, newStage: currentStage, clearedCampaign: false, droppedOnWipe: false };
}

// ============================================================================
// HUD (filtered DHUD stage line at y 0.22, 1 Hz)
// ============================================================================

function renderStageHud() {
  if (!isEnabled()) return;
  const meta = getStageMeta();
  const c = meta.color;
  let text = `ESCALATION ${currentStage}/${MAX_STAGE} — ${meta.name}`;
  if (currentStage === Stage.BLACKOUT) {
    text += `  [eclipse ${eclipseStep + 1}/3]`;
  }
  text += `\nWipes ${consecutiveWipes}/${getFallbackWipes()}  |  Map clears ${clearsThisMap} (total ${totalMapClears})`;
  broadcastStageDhud(
    { r: c.r, g: c.g, b: c.b, x: -1, y: 0.22, holdTime: 1.2, fadeIn: 0.05, fadeOut: 0.15 },
    text
  );
}

// ============================================================================
// Commands: reze_escalation + /escalation, /campaign
// ============================================================================

function printLine(actorId, line) {
  if (actorId === 0) {
    reze.server.print(line);
    return;
  }
  const p = reze.players.byId(actorId);
  if (p && p.connected) {
    p.consolePrint(line);
    p.chat(line);
  }
}

function statusLines() {
  const st = getEscalationState();
  const meta = getStageMeta();
  return [
    "=== Escalation Campaign ===",
    `Enabled: ${st.enabled} | Map: ${st.mapName}`,
    `Stage: ${st.stage}/${st.maxStage} (${st.stageKey} — ${st.stageName})`,
    `Zombie speed x${meta.zombieSpeedMult.toFixed(2)} | KB taken x${meta.zombieKbTakenMult.toFixed(2)} | laser '${meta.laserIntensity || "off"}'`,
    `Wipes: ${st.consecutiveWipes}/${st.fallbackWipes} | Clears this map: ${st.clearsThisMap} | Total clears: ${st.totalMapClears}`,
    `Eclipse step: ${st.eclipseStep} | Gauntlet this round: ${st.gauntletTriggeredThisRound} | Barricades: ${st.barricadeCount}`,
  ];
}

function cmdEscalation(actorId, args) {
  const list = Array.isArray(args) ? args : [];
  const sub = String(list[0] || "status").toLowerCase();

  if (sub === "status") {
    for (const line of statusLines()) {
      printLine(actorId, `[ReZE Escalation] ${line}`);
    }
    return;
  }

  // set / advance / reset are admin-only for in-game players (console = always)
  if (actorId !== 0 && !admin.isAdmin(actorId)) {
    printLine(actorId, "[ReZE Escalation] You do not have access to that command.");
    return;
  }

  const actorReason = actorId === 0 ? "console" : "admin";
  if (sub === "set") {
    if (setEscalationStage(Number(list[1]), actorReason)) {
      printLine(actorId, `[ReZE Escalation] Stage set to ${currentStage}/${MAX_STAGE} (${getStageMeta().name}).`);
    } else {
      printLine(actorId, "[ReZE Escalation] Usage: reze_escalation set <1-4>");
    }
  } else if (sub === "advance") {
    const n = advanceStage(actorReason);
    printLine(actorId, `[ReZE Escalation] Advanced to stage ${n}/${MAX_STAGE} (${getStageMeta().name}).`);
  } else if (sub === "reset") {
    consecutiveWipes = 0;
    setEscalationStage(1, "reset");
    persistState();
    printLine(actorId, "[ReZE Escalation] Campaign reset to stage 1 (STANDARD).");
  } else {
    printLine(actorId, "[ReZE Escalation] Usage: reze_escalation [status|set <1-4>|advance|reset]");
  }
}

// ============================================================================
// Initialization & Event Wiring
// ============================================================================

export function initEscalation() {
  if (initialized) return;
  initialized = true;

  mapName = String(reze.server.mapName || "");
  restoreState();
  loadHallOfFame();
  persistState();

  cfg.onReload(() => {
    syncAllModifiers();
    applyStageLighting(0);
    syncBarricades();
  });

  reze.on("map_start", (newMapName) => {
    const newMap = String(newMapName || reze.server.mapName || "");
    if (newMap !== mapName) {
      // New map: reset the campaign, persist, and reset lighting
      mapName = newMap;
      currentStage = 1;
      consecutiveWipes = 0;
      clearsThisMap = 0;
      eclipseStep = 0;
      gauntletTriggeredThisRound = false;
      defendsThisRound = 0;
      nextLightningAt = 0;
      persistState();
      loadHallOfFame();
      applyStageLighting(0);
    }
    destroyBarricades();
    syncBarricades();
  });

  reze.on("map_end", () => {
    cancelLightningRestore();
    nextLightningAt = 0;
    destroyBarricades();
  });

  reze.on("before_reload", () => {
    persistState();
    cancelLightningRestore();
    destroyBarricades();
  });

  reze.on("player_putinserver", (p) => {
    if (!p) return;
    syncModifiersFor(p.id);
    applyStageLighting(p.id);
  });

  core.on("round_start", () => {
    defendsThisRound = 0;
    gauntletTriggeredThisRound = false;
    eclipseStep = 0;
    nextLightningAt = 0;
    cancelLightningRestore();
    persistState();
    syncAllModifiers();
    applyStageLighting(0);
    destroyBarricades();
    syncBarricades();
  });

  core.on("round_end", (ev) => {
    cancelLightningRestore();
    nextLightningAt = 0;
    if (ev && Number.isInteger(ev.reason)) {
      recordRoundResult(ev.reason);
    }
  });

  core.on("defend_start", (ev) => {
    handleDefendStart(ev);
  });

  core.on("player_spawn_post", (ev) => {
    const pid = ev && (ev.id ?? ev.playerId);
    if (!Number.isInteger(pid)) return;
    syncModifiersFor(pid);
    applyStageLighting(pid);
  });

  core.on("infect_post", (ev) => {
    const pid = ev && (ev.victim ?? ev.victimId);
    if (!Number.isInteger(pid)) return;
    syncModifiersFor(pid);
    applyStageLighting(pid);
  });

  core.on("humanize_post", (ev) => {
    const pid = ev && (ev.id ?? ev.playerId);
    if (!Number.isInteger(pid)) return;
    classes.clearModifiers(pid, MOD_SOURCE_KEY, true);
    applyStageLighting(pid);
  });

  core.on("tick_1hz", (ev) => {
    const now = ev && Number.isFinite(ev.gameTime) ? ev.gameTime : reze.server.gameTime;
    if (!isEnabled()) return;

    // Stage 3 BLACKOUT: human light eclipse advances at 0s/20s/40s of the active round
    if (currentStage === Stage.BLACKOUT && core.getState() === core.State.ACTIVE) {
      const elapsed = core.getRoundElapsed();
      const step = elapsed >= BLACKOUT_STEP_SEC * 2 ? 2 : elapsed >= BLACKOUT_STEP_SEC ? 1 : 0;
      if (step !== eclipseStep) {
        eclipseStep = step;
        persistState();
        applyStageLighting(0);
      }
    }

    // Stage 4 CATACLYSM: ambient lightning pulses every ~16-22s during ACTIVE
    if (
      currentStage === Stage.CATACLYSM &&
      core.getState() === core.State.ACTIVE &&
      Boolean(cfg.get("escalation.lightning_enabled", true))
    ) {
      if (nextLightningAt <= 0) {
        nextLightningAt = now + LIGHTNING_MIN_SEC + Math.random() * LIGHTNING_RAND_SEC;
      } else if (now >= nextLightningAt) {
        pulseLightning(now);
      }
    }

    renderStageHud();
  });

  // Server console command + in-game client command + chat shortcuts
  reze.registerCommand("reze_escalation", (args) => cmdEscalation(0, args));

  reze.on("client_command", (ev) => {
    const p = ev.player;
    if (!p || !p.connected) return;
    const cmd = String(ev.command || "").toLowerCase();

    if (cmd === "reze_escalation") {
      ev.cancel();
      if (!p.bot) cmdEscalation(p.id, tokenize(ev.args));
      return;
    }

    if (cmd === "say" || cmd === "say_team") {
      const text = stripQuotes(ev.args).toLowerCase();
      if (text === "/escalation" || text === "!escalation" || text === "/campaign" || text === "!campaign") {
        ev.cancel();
        if (!p.bot) cmdEscalation(p.id, ["status"]);
      }
    }
  });

  // Apply current campaign state immediately (also covers post-hot-reload boots)
  syncAllModifiers();
  applyStageLighting(0);
  syncBarricades();

  reze.server.log(
    `[ReZE Escalation] Campaign auto-synthesizer initialized on '${mapName}' at stage ${currentStage}/${MAX_STAGE} (${getStageMeta().name}).`
  );
}

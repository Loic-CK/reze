import * as reze from "reze";
import * as cfg from "../../core/config.js";
import * as core from "../../core/engine.js";
import * as econ from "../../modules/economy.js";
import * as mapprofile from "../../modules/mapprofile.js";
import * as lasers from "../lasers.js";
import {
  applyStageLighting,
  broadcastStageDhud,
  syncAllModifiers,
  syncBarricades,
} from "./effects.js";
import {
  FINAL_HOLD_RE,
  LIGHTNING_MIN_SEC,
  LIGHTNING_RAND_SEC,
  MAX_STAGE,
  Stage,
  escState,
  getFallbackWipes,
  getStageMeta,
  isEnabled,
  persistState,
  saveHallOfFame,
} from "./state.js";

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

  const prev = escState.currentStage;
  escState.currentStage = next;

  if (next === Stage.BLACKOUT) {
    escState.eclipseStep = 0;
  }
  if (next === Stage.CATACLYSM && escState.nextLightningAt <= 0) {
    escState.nextLightningAt = reze.server.gameTime + LIGHTNING_MIN_SEC + Math.random() * LIGHTNING_RAND_SEC;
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
  if (escState.currentStage >= MAX_STAGE) return escState.currentStage;
  setEscalationStage(escState.currentStage + 1, reason);
  return escState.currentStage;
}

export function isFinalHoldDefend(defendEv) {
  if (!defendEv || Number(defendEv.duration) < 10) return false;
  if (FINAL_HOLD_RE.test(String(defendEv.label || ""))) return true;

  const prof = mapprofile.ensureProfile();
  if (prof && Array.isArray(prof.stages)) {
    const profileDefendStages = prof.stages.filter((s) => Number(s.defendSeconds) > 0);
    if (profileDefendStages.length > 0) {
      if (escState.defendsThisRound >= profileDefendStages.length) return true;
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

export function handleDefendStart(ev) {
  escState.defendsThisRound += 1;

  if (!isEnabled()) return;
  if (!Boolean(cfg.get("escalation.auto_lasers", true))) return;
  if (!lasers || typeof lasers.isEnabled !== "function" || !lasers.isEnabled()) return;
  if (escState.currentStage < Stage.BLACKOUT || escState.gauntletTriggeredThisRound) return;
  if (!isFinalHoldDefend(ev)) return;

  escState.gauntletTriggeredThisRound = true;
  persistState();

  const meta = getStageMeta();
  const durationSec = Math.min(25, Math.max(15, Number(ev.duration) || 18));
  if (typeof lasers.startGauntlet === "function") {
    lasers.startGauntlet({
      intensity: meta.laserIntensity,
      durationSec,
    });
  }
}

export function recordRoundResult(winReason) {
  const prevStage = escState.currentStage;
  const reason = Number(winReason);

  if (reason === core.WinReason.HUMANS_ESCAPED || reason === core.WinReason.HUMANS_SURVIVED) {
    escState.consecutiveWipes = 0;

    if (escState.currentStage < MAX_STAGE) {
      advanceStage("win");
      persistState();
      return { prevStage, newStage: escState.currentStage, clearedCampaign: false, droppedOnWipe: false };
    }

    escState.clearsThisMap += 1;
    escState.totalMapClears += 1;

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
      `CAMPAIGN CLEARED!\nCATACLYSM survived — ${escState.mapName} cleared x${escState.clearsThisMap}!`
    );
    reze.hud.chat(
      0,
      `^4[ReZE Escalation]^1 ^3CAMPAIGN CLEARED!^1 The horde was beaten on ^4${escState.mapName}^1! ` +
        `Heroes: ^3${heroes.length > 0 ? heroes.join(", ") : "none"}^1 ` +
        `(+${bonusAp} AP, +${bonusXp} XP each).`
    );

    if (Boolean(cfg.get("escalation.reset_after_clear", true))) {
      setEscalationStage(1, "campaign_clear");
    }
    return { prevStage, newStage: escState.currentStage, clearedCampaign: true, droppedOnWipe: false };
  }

  if (reason === core.WinReason.ZOMBIES_INFECTED_ALL) {
    escState.consecutiveWipes += 1;
    const fb = getFallbackWipes();

    if (escState.currentStage > 1 && escState.consecutiveWipes >= fb) {
      const droppedTo = escState.currentStage - 1;
      escState.consecutiveWipes = 0;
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
      return { prevStage, newStage: escState.currentStage, clearedCampaign: false, droppedOnWipe: true };
    }

    persistState();
    return { prevStage, newStage: escState.currentStage, clearedCampaign: false, droppedOnWipe: false };
  }

  return { prevStage, newStage: escState.currentStage, clearedCampaign: false, droppedOnWipe: false };
}

export function renderStageHud() {
  if (!isEnabled()) return;
  const meta = getStageMeta();
  const c = meta.color;
  let text = `ESCALATION ${escState.currentStage}/${MAX_STAGE} — ${meta.name}`;
  if (escState.currentStage === Stage.BLACKOUT) {
    text += `  [eclipse ${escState.eclipseStep + 1}/3]`;
  }
  text += `\nWipes ${escState.consecutiveWipes}/${getFallbackWipes()}  |  Map clears ${escState.clearsThisMap} (total ${escState.totalMapClears})`;
  broadcastStageDhud(
    { r: c.r, g: c.g, b: c.b, x: -1, y: 0.22, holdTime: 1.2, fadeIn: 0.05, fadeOut: 0.15 },
    text
  );
}

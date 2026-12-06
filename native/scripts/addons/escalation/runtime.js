import * as reze from "reze";
import * as cfg from "../../core/config.js";
import * as core from "../../core/engine.js";
import { stripQuotes } from "../../core/utils.js";
import * as admin from "../../modules/admin.js";
import * as classes from "../../modules/classes.js";
import * as hud from "../../modules/hud.js";
import {
  advanceStage,
  handleDefendStart,
  recordRoundResult,
  setEscalationStage,
} from "./campaign.js";
import {
  applyStageLighting,
  cancelLightningRestore,
  destroyBarricades,
  pulseLightning,
  syncAllModifiers,
  syncBarricades,
  syncModifiersFor,
} from "./effects.js";
import {
  BLACKOUT_STEP_SEC,
  LIGHTNING_MIN_SEC,
  LIGHTNING_RAND_SEC,
  MAX_STAGE,
  MOD_SOURCE_KEY,
  Stage,
  escState,
  getEscalationState,
  getStageMeta,
  isEnabled,
  loadHallOfFame,
  persistState,
  restoreState,
} from "./state.js";

function tokenize(raw) {
  return String(raw || "")
    .trim()
    .split(/\s+/)
    .filter((t) => t.length > 0);
}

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

  if (actorId !== 0 && !admin.isAdmin(actorId)) {
    printLine(actorId, "[ReZE Escalation] You do not have access to that command.");
    return;
  }

  const actorReason = actorId === 0 ? "console" : "admin";
  if (sub === "set") {
    if (setEscalationStage(Number(list[1]), actorReason)) {
      printLine(
        actorId,
        `[ReZE Escalation] Stage set to ${escState.currentStage}/${MAX_STAGE} (${getStageMeta().name}).`
      );
    } else {
      printLine(actorId, "[ReZE Escalation] Usage: reze_escalation set <1-4>");
    }
  } else if (sub === "advance") {
    const n = advanceStage(actorReason);
    printLine(actorId, `[ReZE Escalation] Advanced to stage ${n}/${MAX_STAGE} (${getStageMeta().name}).`);
  } else if (sub === "reset") {
    escState.consecutiveWipes = 0;
    setEscalationStage(1, "reset");
    persistState();
    printLine(actorId, "[ReZE Escalation] Campaign reset to stage 1 (STANDARD).");
  } else {
    printLine(actorId, "[ReZE Escalation] Usage: reze_escalation [status|set <1-4>|advance|reset]");
  }
}

export function initEscalation() {
  if (escState.initialized) return;
  escState.initialized = true;

  hud.registerEscalationSummaryProvider(() => {
    if (!isEnabled()) return null;
    const meta = getStageMeta();
    return {
      stage: escState.currentStage,
      maxStage: MAX_STAGE,
      name: meta.name,
      eclipseStep: escState.currentStage === Stage.BLACKOUT ? escState.eclipseStep : -1,
      color: meta.color,
    };
  });

  escState.mapName = String(reze.server.mapName || "");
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
    if (newMap !== escState.mapName) {
      escState.mapName = newMap;
      escState.currentStage = 1;
      escState.consecutiveWipes = 0;
      escState.clearsThisMap = 0;
      escState.eclipseStep = 0;
      escState.gauntletTriggeredThisRound = false;
      escState.defendsThisRound = 0;
      escState.nextLightningAt = 0;
      persistState();
      loadHallOfFame();
      applyStageLighting(0);
    }
    syncBarricades();
  });

  reze.on("map_end", () => {
    cancelLightningRestore();
    escState.nextLightningAt = 0;
    destroyBarricades();
  });

  reze.on("prepare_reload", () => {
    persistState();
  });

  reze.on("before_reload", () => {
    cancelLightningRestore();
    destroyBarricades();
  });

  reze.on("player_putinserver", (p) => {
    if (!p) return;
    syncModifiersFor(p.id);
    applyStageLighting(p.id);
  });

  core.on("round_start", () => {
    escState.defendsThisRound = 0;
    escState.gauntletTriggeredThisRound = false;
    escState.eclipseStep = 0;
    escState.nextLightningAt = 0;
    cancelLightningRestore();
    persistState();
    syncAllModifiers();
    applyStageLighting(0);
    syncBarricades();
  });

  core.on("round_end", (ev) => {
    cancelLightningRestore();
    escState.nextLightningAt = 0;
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

    if (escState.currentStage === Stage.BLACKOUT && core.getState() === core.State.ACTIVE) {
      const elapsed = core.getRoundElapsed();
      const step = elapsed >= BLACKOUT_STEP_SEC * 2 ? 2 : elapsed >= BLACKOUT_STEP_SEC ? 1 : 0;
      if (step !== escState.eclipseStep) {
        escState.eclipseStep = step;
        persistState();
        applyStageLighting(0);
      }
    }

    if (
      escState.currentStage === Stage.CATACLYSM &&
      core.getState() === core.State.ACTIVE &&
      Boolean(cfg.get("escalation.lightning_enabled", true))
    ) {
      if (escState.nextLightningAt <= 0) {
        escState.nextLightningAt = now + LIGHTNING_MIN_SEC + Math.random() * LIGHTNING_RAND_SEC;
      } else if (now >= escState.nextLightningAt) {
        pulseLightning(now);
      }
    }
  });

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

  syncAllModifiers();
  applyStageLighting(0);
  syncBarricades();

  reze.server.log(
    `[ReZE Escalation] Campaign auto-synthesizer initialized on '${escState.mapName}' at stage ${escState.currentStage}/${MAX_STAGE} (${getStageMeta().name}).`
  );
}

/**
 * ReZE Native — Boss Map-Objective Integration (`addons/boss_objectives.js`)
 *
 * Public facade for boss arena objectives. Cohesive behavior lives under
 * `addons/boss_objectives/`; this module owns lifecycle orchestration and keeps
 * the original import path and exported API stable.
 */

import * as reze from "reze";
import * as core from "../core/engine.js";
import * as director from "../modules/director.js";
import * as hud from "../modules/hud.js";
import { objectiveState } from "./boss_objectives/runtime_state.js";
import {
  DEFAULT_FLOOR_THICKNESS,
  DEFAULT_GATE_HEIGHT,
  DEFAULT_WALL_HEIGHT,
  DEFAULT_WALL_THICKNESS,
  MAX_STRUCTURES,
  MAX_WAYPOINTS,
  PATROL_MODES,
  normalizeGate,
  normalizePatrolMode,
  normalizeStructures,
  normalizeTeleportPoint,
  normalizeWaypoints,
} from "./boss_objectives/schema.js";
import {
  SPR_GLOW,
  destroyBossStructures,
  getActiveBossStructureCount,
  shatterBossGate,
  spawnBossStructures,
  teleportPlayersToPoint,
  tickBossObjectives,
} from "./boss_objectives/arena_runtime.js";
import {
  consumeAndReplayHeldTrigger,
  getHeldTriggerCount,
  handleHeldEntityTouch,
  handleHeldEntityUse,
  handleMapTriggerPre,
  holdMapTriggerForZone,
  isHeldTriggerZone,
  releaseAndReplayHeldTriggers,
  resetHeldTriggers,
  syncHoldZones,
} from "./boss_objectives/held_triggers.js";
import { computePatrolSteering } from "./boss_objectives/patrol.js";
import {
  bossZoneAdapterHooks,
  getBossObjectivesMenuItems,
  handleBossObjectivesMenuAction,
  renderObjectivesDraftOverlay,
  renderObjectivesWireframe,
} from "./boss_objectives/editor.js";
import { broadcastDhud } from "./boss_objectives/support.js";

export {
  PATROL_MODES,
  MAX_WAYPOINTS,
  DEFAULT_GATE_HEIGHT,
  MAX_STRUCTURES,
  DEFAULT_WALL_HEIGHT,
  DEFAULT_WALL_THICKNESS,
  DEFAULT_FLOOR_THICKNESS,
  normalizePatrolMode,
  normalizeWaypoints,
  normalizeGate,
  normalizeStructures,
  normalizeTeleportPoint,
  syncHoldZones,
  holdMapTriggerForZone,
  isHeldTriggerZone,
  getHeldTriggerCount,
  getActiveBossStructureCount,
  tickBossObjectives,
  computePatrolSteering,
  renderObjectivesWireframe,
  renderObjectivesDraftOverlay,
  getBossObjectivesMenuItems,
  handleBossObjectivesMenuAction,
  bossZoneAdapterHooks,
};

const SPR_LASERBEAM = "sprites/laserbeam.spr";
const SPR_LGTNING = "sprites/lgtning.spr";
const SPR_SHOCKWAVE = "sprites/shockwave.spr";
const SND_ZAP = "ambience/zapmachine.wav";
const SND_UNLOCK = "buttons/bell1.wav";
const SND_FALLBACK = "buttons/blip1.wav";

function precacheObjectiveAssets() {
  objectiveState.sprLaserbeam = reze.server.precacheModel(SPR_LASERBEAM);
  objectiveState.sprLgtning = reze.server.precacheModel(SPR_LGTNING);
  objectiveState.sprShockwave = reze.server.precacheModel(SPR_SHOCKWAVE);
  objectiveState.sprGlow = reze.server.precacheModel(SPR_GLOW);

  objectiveState.sndZap = reze.server.fileExists(SND_ZAP) ? SND_ZAP : SND_FALLBACK;
  reze.server.precacheSound(objectiveState.sndZap);
  objectiveState.sndUnlock = reze.server.fileExists(SND_UNLOCK) ? SND_UNLOCK : SND_FALLBACK;
  reze.server.precacheSound(objectiveState.sndUnlock);
  reze.server.precacheSound(SND_FALLBACK);
}

export function isEscapeLockedByBoss() {
  for (const lock of objectiveState.activeLocks.values()) {
    if (lock.lockEscape && !lock.boss.testMode) return true;
  }
  return false;
}

export function getActiveBossLockCount() {
  return objectiveState.activeLocks.size;
}

export function activateBossObjectives(boss) {
  if (!boss || !(boss.entId > 0)) return null;

  const gate = normalizeGate(boss.gate);
  const structures = spawnBossStructures(boss);
  const lock = {
    entId: boss.entId,
    boss,
    gate,
    structures,
    lockEscape: boss.lockEscape !== false,
    autoWinOnKill: boss.autoWinOnKill === true,
    playerSide: new Map(),
    lastWarnAt: new Map(),
  };
  objectiveState.activeLocks.set(boss.entId, lock);

  core.emit("boss_spawned", {
    entId: boss.entId,
    zoneId: boss.zoneId,
    presetKey: boss.presetKey,
    name: boss.preset ? boss.preset.name : "",
    maxHp: boss.maxHp,
  });

  if (gate) {
    reze.hud.chat(
      0,
      "^4[ReZE]^1 ^3ENERGY BARRIER^1 active — the way out is sealed until the boss falls!"
    );
    broadcastDhud("ENERGY BARRIER ACTIVE — DEFEAT THE BOSS TO PASS!", { r: 255, g: 90, b: 40 }, 3.0);
  }

  if (!boss.testMode) {
    const humans = [];
    const zombies = [];
    for (const p of reze.players.alive()) {
      if (!p.connected) continue;
      if (core.isHuman(p.id)) humans.push(p);
      else if (core.getTeam(p.id) === core.Team.ZOMBIE) zombies.push(p);
    }
    const tpHuman = normalizeTeleportPoint(boss.humanTeleport);
    if (tpHuman) {
      teleportPlayersToPoint(humans, tpHuman, { r: 60, g: 140, b: 255, alpha: 130 });
    }
    const tpZombie = normalizeTeleportPoint(boss.zombieTeleport);
    if (tpZombie) {
      teleportPlayersToPoint(zombies, tpZombie, { r: 110, g: 255, b: 80, alpha: 130 });
    }
  }
  return lock;
}

export function onBossDefeatedObjectives(boss, killerId = 0) {
  if (!boss || !(boss.entId > 0)) return;
  const lock = objectiveState.activeLocks.get(boss.entId);
  objectiveState.activeLocks.delete(boss.entId);

  if (!boss.testMode) {
    const tpExit = normalizeTeleportPoint(boss.humanExitTeleport);
    if (tpExit) {
      const humans = reze.players.alive().filter((p) => p && p.connected && core.isHuman(p.id));
      const moved = teleportPlayersToPoint(humans, tpExit, { r: 80, g: 255, b: 210, alpha: 120 });
      if (moved > 0) {
        reze.hud.chat(0, "^4[ReZE]^1 Survivors teleported to the ^3Boss Exit Point^1!");
      }
    }
  }

  if (lock) {
    destroyBossStructures(lock, true);
  }

  const gate = lock ? lock.gate : normalizeGate(boss.gate);
  if (gate) {
    shatterBossGate(gate);
  }

  const lockEscape = lock ? lock.lockEscape : boss.lockEscape !== false;
  if (lockEscape && !isEscapeLockedByBoss()) {
    reze.hud.chat(0, "^4[ReZE]^1 ^3ESCAPE UNLOCKED!^1 The boss is defeated — reach the escape!");
  }

  if (consumeAndReplayHeldTrigger(boss.zoneId)) {
    reze.hud.chat(0, "^4[ReZE]^1 ^3BOSS DEFEATED — ESCAPE TIMER RESUMED!^1");
    broadcastDhud("BOSS DEFEATED — ESCAPE TIMER RESUMED!", { r: 90, g: 255, b: 130 }, 3.0);
  }

  core.emit("boss_defeated", {
    entId: boss.entId,
    zoneId: boss.zoneId,
    presetKey: boss.presetKey,
    name: boss.preset ? boss.preset.name : "",
    killerId: killerId || 0,
  });

  if (boss.autoWinOnKill === true && !boss.testMode && core.getState() === core.State.ACTIVE) {
    const tid = reze.setTimeout(() => {
      objectiveState.pendingAutoWinTimers.delete(tid);
      director.triggerEscapeWin(killerId || 0);
    }, 1200);
    objectiveState.pendingAutoWinTimers.add(tid);
  }
}

export function releaseBossObjectives(bossEntId) {
  const lock = objectiveState.activeLocks.get(bossEntId);
  if (lock) {
    destroyBossStructures(lock, false);
  }
  objectiveState.activeLocks.delete(bossEntId);
  // Release any escape trigger held for this boss's zone so the map timer
  // resumes instead of staying held after the lock is gone.
  if (lock && lock.boss && lock.boss.zoneId != null) {
    consumeAndReplayHeldTrigger(lock.boss.zoneId);
  }
}

export function releaseAllBossObjectives() {
  for (const lock of objectiveState.activeLocks.values()) {
    destroyBossStructures(lock, false);
  }
  objectiveState.activeLocks.clear();
  for (const tid of objectiveState.pendingAutoWinTimers) {
    reze.clearTimer(tid);
  }
  objectiveState.pendingAutoWinTimers.clear();

  const shouldReplay = core.getState() === core.State.ACTIVE;
  releaseAndReplayHeldTriggers(shouldReplay);
}

export function initBossObjectives() {
  if (objectiveState.initialized) return;
  objectiveState.initialized = true;

  precacheObjectiveAssets();
  reze.on("map_start", precacheObjectiveAssets);

  core.on("escape_pre", (ev) => {
    if (!ev || ev.cancelled) return;
    if (!isEscapeLockedByBoss()) return;
    ev.cancel();
    const now = reze.server.gameTime;
    if (now - objectiveState.lastEscapeWarnAt < 2.0) return;
    objectiveState.lastEscapeWarnAt = now;
    reze.hud.chat(0, "^4[ReZE]^1 ^3ESCAPE LOCKED^1 — a boss energy barrier blocks the way. Defeat the boss!");
    broadcastDhud("ESCAPE LOCKED — DEFEAT THE BOSS TO PASS!", { r: 255, g: 70, b: 40 }, 1.8, hud.BannerPriority.SURVIVAL);
  });

  core.on("map_trigger_pre", handleMapTriggerPre);

  reze.on("entity_use", handleHeldEntityUse);
  reze.on("entity_touch", handleHeldEntityTouch);

  core.on("round_start", resetHeldTriggers);

  reze.on("tick_10hz", () => tickBossObjectives(reze.server.gameTime));

  const cleanup = () => releaseAllBossObjectives();
  core.on("round_end", cleanup);
  reze.on("map_end", cleanup);
  reze.on("before_reload", cleanup);
}

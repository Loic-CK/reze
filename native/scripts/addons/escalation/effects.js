import * as reze from "reze";
import * as cfg from "../../core/config.js";
import * as core from "../../core/engine.js";
import * as classes from "../../modules/classes.js";
import * as hud from "../../modules/hud.js";
import {
  LIGHTNING_MIN_SEC,
  LIGHTNING_PULSE_MS,
  LIGHTNING_RAND_SEC,
  MOD_SOURCE_KEY,
  THUNDER_SOUND,
  currentHumanLightForStage,
  escState,
  getStageMeta,
  isEnabled,
} from "./state.js";

export function broadcastStageDhud(opts, text) {
  hud.showBanner(0, text, {
    priority: hud.BannerPriority.ROUND,
    r: opts?.r ?? 255,
    g: opts?.g ?? 255,
    b: opts?.b ?? 255,
    holdTime: opts?.holdTime ?? 2.5,
    fadeIn: opts?.fadeIn ?? 0.08,
    fadeOut: opts?.fadeOut ?? 0.35,
  });
}

export function syncModifiersFor(pid) {
  if (!Number.isInteger(pid) || pid < 1 || pid > 32) return;
  if (isEnabled() && escState.currentStage >= 2 && core.isZombie(pid)) {
    const meta = getStageMeta();
    classes.addModifier(pid, classes.Stat.SPEED, MOD_SOURCE_KEY, classes.ModOp.MUL, meta.zombieSpeedMult, 0, 5);
    classes.addModifier(
      pid,
      classes.Stat.KNOCKBACK_TAKEN,
      MOD_SOURCE_KEY,
      classes.ModOp.MUL,
      meta.zombieKbTakenMult,
      0,
      5
    );
  } else {
    classes.clearModifiers(pid, MOD_SOURCE_KEY, true);
  }
}

export function syncAllModifiers() {
  for (const p of reze.players.all()) {
    if (p && p.connected) {
      syncModifiersFor(p.id);
    }
  }
}

export function applyStageLighting(playerId = 0) {
  if (!reze.lighting) return;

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

export function cancelLightningRestore() {
  if (escState.lightningRestoreTimer > 0) {
    reze.clearTimer(escState.lightningRestoreTimer);
    escState.lightningRestoreTimer = 0;
  }
}

export function pulseLightning(now) {
  if (!reze.lighting) return;
  escState.nextLightningAt = now + LIGHTNING_MIN_SEC + Math.random() * LIGHTNING_RAND_SEC;

  for (const p of reze.players.all()) {
    if (!p || !p.connected || p.bot || p.hltv) continue;
    if (!core.isHuman(p.id)) continue;
    reze.lighting.setPlayer(p.id, "p", 0);
  }

  if (reze.hud && typeof reze.hud.screenShake === "function") {
    reze.hud.screenShake(0, { amplitude: 2.5, duration: 0.6, frequency: 30 });
  }

  if (reze.server.fileExists(THUNDER_SOUND)) {
    reze.sound.sendAudio(0, THUNDER_SOUND, 100);
  }

  cancelLightningRestore();
  escState.lightningRestoreTimer = reze.setTimeout(() => {
    escState.lightningRestoreTimer = 0;
    applyStageLighting(0);
  }, LIGHTNING_PULSE_MS);
}

function toVec3Fallback(v, fallback) {
  if (Array.isArray(v) && v.length >= 3) {
    return { x: Number(v[0]) || 0, y: Number(v[1]) || 0, z: Number(v[2]) || 0 };
  }
  if (v && typeof v === "object") {
    return { x: Number(v.x) || 0, y: Number(v.y) || 0, z: Number(v.z) || 0 };
  }
  return { x: fallback.x, y: fallback.y, z: fallback.z };
}

let breakableCleanupHooked = false;

/**
 * Forget barricade IDs whose func_breakable has been destroyed, so a recycled
 * edict ID can never be removed later by destroyBarricades. Registered once;
 * syncBarricades runs on every init/map/round path.
 */
function hookBarricadeCleanup() {
  if (breakableCleanupHooked) return;
  breakableCleanupHooked = true;
  reze.on("entity_breakable_killed", (ev) => {
    const entId = ev && ev.entity ? ev.entity.id : 0;
    if (entId > 0) escState.barricadeEnts.delete(entId);
  });
}

export function destroyBarricades() {
  for (const entId of escState.barricadeEnts) {
    const ent = reze.entities.byId(entId);
    // Edict IDs can be recycled: only remove a live func_breakable, never an
    // unrelated entity that inherited the ID.
    if (ent && ent.valid && ent.classname === "func_breakable") {
      ent.remove();
    }
  }
  escState.barricadeEnts.clear();
}

export function syncBarricades() {
  hookBarricadeCleanup();
  destroyBarricades();
  if (!isEnabled() || escState.currentStage < 2) return;

  const list = cfg.get("escalation.barricades", []);
  if (!Array.isArray(list) || list.length === 0) return;

  for (const b of list) {
    if (!b || typeof b !== "object" || !b.origin) continue;
    const ent = reze.entities.create("func_breakable");
    if (!ent || !ent.valid) continue;
    ent.origin = toVec3Fallback(b.origin, { x: 0, y: 0, z: 0 });
    ent.setBounds(
      toVec3Fallback(b.mins, { x: -32, y: -32, z: 0 }),
      toVec3Fallback(b.maxs, { x: 32, y: 32, z: 72 })
    );
    const hp = Math.max(1, Math.floor(Number(b.health) || 1000));
    ent.maxHealth = hp;
    ent.health = hp;
    ent.solid = 2;
    escState.barricadeEnts.add(ent.id);
  }
}

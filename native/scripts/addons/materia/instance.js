import * as reze from "reze";
import * as core from "../../core/engine.js";
import * as i18n from "../../core/i18n.js";
import * as hud from "../../modules/hud.js";
import {
  MATERIA_PRESETS,
  castMateriaEffect,
} from "../materia_effects.js";
import {
  materiaContext,
  MATERIA_WEAPON_CLASS,
  MATERIA_WEAPON_ID,
  RENDER_FX_GLOWSHELL,
  RENDER_FX_NONE,
  RENDER_NORMAL,
  SND_CAST,
  SND_PICKUP,
  presetOf,
  toVec3,
} from "./context.js";

export function makeInstance(zone, overrides = {}) {
  const preset = presetOf(zone.materiaType) || MATERIA_PRESETS.heal;
  const now = reze.server.gameTime;
  return {
    id: materiaContext.nextInstanceId++,
    zoneId: zone.id || null,
    materiaType: zone.materiaType,
    team: zone.team || preset.team,
    label: preset.name,
    code: preset.code,
    color: preset.color,
    origin: { x: zone.origin.x, y: zone.origin.y, z: zone.origin.z },
    pickupRadius: zone.pickupRadius ?? 48,
    radius: zone.radius ?? preset.radius,
    cooldown: zone.cooldown ?? preset.cooldown,
    duration: zone.duration ?? preset.duration,
    maxUses: zone.maxUses ?? preset.maxUses,
    usesLeft: zone.maxUses ?? preset.maxUses,
    state: "world",
    ownerId: 0,
    boxEntId: 0,
    weaponEntId: 0,
    dropperId: 0,
    droppedAt: 0,
    lastCastAt: -1000,
    lastEffectiveCooldown: null,
    createdAt: now,
    dropOnDeath: zone.dropOnDeath !== false,
    ...overrides,
  };
}

export function removeBoxEntity(inst) {
  if (inst && inst.boxEntId > 0) {
    const boxEnt = reze.entities.byId(inst.boxEntId);
    if (boxEnt && boxEnt.valid) {
      try {
        boxEnt.remove();
      } catch (_err) {
        // ignore
      }
    }
    materiaContext.boxEntToInstance.delete(inst.boxEntId);
    inst.boxEntId = 0;
  }
}

export function grantMateriaPistol(p) {
  if (!p || !p.alive || !core.isHuman(p.id)) return 0;
  if (p.hasItem(MATERIA_WEAPON_CLASS)) {
    p.setBpAmmo(MATERIA_WEAPON_ID, 0);
    return 0;
  }
  materiaContext.grantingWeapon.add(p.id);
  try {
    const wepEnt = p.giveItem(MATERIA_WEAPON_CLASS, reze.GiveType.Append);
    if (wepEnt > 0) reze.entities.setWeaponClip(wepEnt, 0);
    p.setBpAmmo(MATERIA_WEAPON_ID, 0);
    return wepEnt;
  } finally {
    materiaContext.grantingWeapon.delete(p.id);
  }
}

export function stripMateriaPistol(p) {
  if (p && p.hasItem && p.hasItem(MATERIA_WEAPON_CLASS)) {
    try {
      p.removeItem(MATERIA_WEAPON_CLASS);
    } catch (_err) {
      // ignore
    }
  }
}

function setInstanceOwner(inst, p) {
  inst.state = "player";
  inst.ownerId = p.id;
  inst.dropperId = 0;
  inst.droppedAt = 0;
  inst.origin = { x: p.origin.x, y: p.origin.y, z: p.origin.z + 16 };
  materiaContext.playerMateria.set(p.id, inst.id);
}

export function attachInstanceToPlayer(inst, p) {
  if (!inst || !p) return;
  removeBoxEntity(inst);
  setInstanceOwner(inst, p);
  const wepEnt = grantMateriaPistol(p);
  inst.weaponEntId = wepEnt || 0;
  core.emit("materia_pickup", {
    playerId: p.id,
    materiaType: inst.materiaType,
    color: inst.color,
  });
  if (p.connected) {
    try {
      p.setRendering(RENDER_FX_GLOWSHELL, inst.color, RENDER_NORMAL, 24);
    } catch (_err) {
      // ignore
    }
    if (typeof reze.sound.emit === "function") {
      reze.sound.emit(p.id, 0, 3, SND_PICKUP, 1.0, 0.8, 0, 100);
    }
    if (!p.bot && !p.hltv) {
      p.chat(i18n.t(p.id, "events.materia_picked_up", { label: inst.label, code: inst.code }));
    }
  }
}

function releaseInstanceOwner(inst) {
  const ownerId = inst.ownerId;
  if (ownerId >= 1 && materiaContext.playerMateria.get(ownerId) === inst.id) {
    materiaContext.playerMateria.delete(ownerId);
  }
  if (ownerId >= 1) materiaContext.prevAttackHeld.delete(ownerId);
  inst.state = "world";
  inst.ownerId = 0;
  inst.weaponEntId = 0;
}

function dropInstanceToWorld(inst, playerId, now) {
  releaseInstanceOwner(inst);
  inst.dropperId = playerId;
  inst.droppedAt = now;
}

export function removeInstance(inst) {
  if (inst) removeBoxEntity(inst);
  const idx = materiaContext.activeInstances.indexOf(inst);
  if (idx >= 0) materiaContext.activeInstances.splice(idx, 1);
  if (inst && inst.ownerId >= 1) {
    if (materiaContext.playerMateria.get(inst.ownerId) === inst.id) {
      materiaContext.playerMateria.delete(inst.ownerId);
    }
    materiaContext.prevAttackHeld.delete(inst.ownerId);
  }
}

export function getPlayerMateria(playerId) {
  const id = materiaContext.playerMateria.get(Number(playerId));
  if (id === undefined) return null;
  return materiaContext.activeInstances.find((i) => i.id === id) || null;
}

export function giveMateriaToPlayer(playerId, materiaType, opts = {}) {
  const p = reze.players.byId(playerId);
  if (!p || !p.connected) return null;
  const type = String(materiaType || "").toLowerCase();
  const preset = presetOf(type);
  if (!preset) return null;

  const existing = getPlayerMateria(playerId);
  if (existing && !opts.force) return existing;
  if (existing) dropPlayerMateria(playerId, opts);

  const zone = opts.fromZone || materiaContext.materiaSpawns.find((z) => z.materiaType === type) || {
    id: null,
    materiaType: type,
    team: opts.team || preset.team,
    origin: p.origin,
    pickupRadius: 48,
    radius: preset.radius,
    cooldown: preset.cooldown,
    duration: preset.duration,
    maxUses: preset.maxUses,
    dropOnDeath: true,
  };

  const inst = makeInstance(zone, {
    team: opts.team || zone.team || preset.team,
    state: "player",
    ownerId: playerId,
  });
  materiaContext.activeInstances.push(inst);
  attachInstanceToPlayer(inst, p);
  materiaContext.lastButtons.set(playerId, p.buttons || 0);
  return inst;
}

export function castPlayerMateria(playerId, originOverride = null) {
  const p = reze.players.byId(playerId);
  if (!p || !p.connected) return { ok: false, reason: "not_connected" };
  if (!p.alive) return { ok: false, reason: "not_alive" };
  const inst = getPlayerMateria(playerId);
  if (!inst) return { ok: false, reason: "no_materia" };

  if (inst.team !== "any") {
    if (inst.team === "human" && !core.isHuman(playerId)) return { ok: false, reason: "wrong_team" };
    if (inst.team === "zombie" && !core.isZombie(playerId)) return { ok: false, reason: "wrong_team" };
  }

  const now = reze.server.gameTime;
  if (inst.maxUses > 0 && inst.usesLeft <= 0) return { ok: false, reason: "depleted" };
  const cdEv = { playerId, materiaType: inst.materiaType, baseCooldown: inst.cooldown, effectiveCooldown: inst.cooldown };
  core.emit("materia_cd_calc", cdEv);
  const effectiveCd = Math.max(1, Number(cdEv.effectiveCooldown) || inst.cooldown);
  const cdLeft = effectiveCd - (now - inst.lastCastAt);
  if (cdLeft > 0) return { ok: false, reason: "cooldown", cooldownLeft: cdLeft };

  // Cast first; cooldown, uses, bar timer, and cast sound are only committed
  // when the effect actually succeeded (res?.ok !== false).
  const res = castMateriaEffect(playerId, inst, originOverride);
  const succeeded = res?.ok !== false;
  if (succeeded) {
    inst.lastCastAt = now;
    inst.lastEffectiveCooldown = effectiveCd;
    if (inst.maxUses > 0) inst.usesLeft--;
    try {
      hud.setPersonalBarTime(playerId, effectiveCd, 100);
    } catch (_err) {
      // ignore
    }
    core.emit("materia_cast", { playerId, materiaType: inst.materiaType });
    if (typeof reze.sound.emit === "function") {
      reze.sound.emit(playerId, 0, 3, SND_CAST, 0.9, 0.8, 0, 105);
    }
  }
  if (!p.bot && !p.hltv) {
    p.chat(
      inst.maxUses > 0
        ? i18n.t(playerId, "events.materia_cast_uses", {
            label: inst.label,
            code: inst.code,
            summary: res.summary,
            count: res.affectedCount,
            uses: inst.usesLeft,
          })
        : i18n.t(playerId, "events.materia_cast", {
            label: inst.label,
            code: inst.code,
            summary: res.summary,
            count: res.affectedCount,
          })
    );
  }
  return { ok: succeeded, summary: res.summary, affectedCount: res.affectedCount };
}

export function dropPlayerMateria(playerId, opts = {}) {
  const p = reze.players.byId(playerId);
  const inst = getPlayerMateria(playerId);
  if (!p || !inst) return false;
  const now = reze.server.gameTime;
  const thrown = opts.thrown === true;

  dropInstanceToWorld(inst, playerId, now);
  core.emit("materia_dropped", { playerId, materiaType: inst.materiaType });

  let boxId = 0;
  if (p.alive && p.hasItem(MATERIA_WEAPON_CLASS)) {
    try {
      boxId = p.dropItem(MATERIA_WEAPON_CLASS);
    } catch (_err) {
      boxId = 0;
    }
  }
  if (boxId > 0) {
    inst.boxEntId = boxId;
    materiaContext.boxEntToInstance.set(boxId, inst);
    const boxEnt = reze.entities.byId(boxId);
    if (boxEnt && boxEnt.valid) {
      try {
        boxEnt.setRendering(RENDER_FX_GLOWSHELL, inst.color, RENDER_NORMAL, 20);
      } catch (_err) {
        // ignore
      }
      inst.origin = { x: boxEnt.origin.x, y: boxEnt.origin.y, z: boxEnt.origin.z };
    } else {
      inst.origin = { x: p.origin.x, y: p.origin.y, z: p.origin.z + 8 };
    }
    if (materiaContext.sprPickupBeam > 0 && typeof reze.fx.beamFollow === "function") {
      try {
        reze.fx.beamFollow(boxId, materiaContext.sprPickupBeam, 8, 5, inst.color, 200);
      } catch (_err) {
        // ignore
      }
    }
  } else {
    stripMateriaPistol(p);
    const o = toVec3(opts.origin) || { x: p.origin.x, y: p.origin.y, z: p.origin.z + 8 };
    if (inst.boxEntId > 0) materiaContext.boxEntToInstance.delete(inst.boxEntId);
    inst.boxEntId = 0;
    inst.origin = { x: o.x, y: o.y, z: o.z };
  }

  try {
    hud.clearPersonalBarTime(playerId);
  } catch (_err) {
    // ignore
  }
  try {
    p.setRendering(RENDER_FX_NONE, { r: 255, g: 255, b: 255 }, RENDER_NORMAL, 0);
  } catch (_err) {
    // ignore
  }
  i18n.broadcastChat(thrown ? "events.materia_threw" : "events.materia_dropped", {
    name: p.name,
    label: inst.label,
    code: inst.code,
  });
  return true;
}

export function spawnMateriaAt(type, origin) {
  const preset = presetOf(type);
  if (!preset) return null;
  const zoneLike = {
    id: null,
    materiaType: preset.type,
    team: preset.team,
    origin: origin || { x: 0, y: 0, z: 64 },
    pickupRadius: 48,
    radius: preset.radius,
    cooldown: preset.cooldown,
    duration: preset.duration,
    maxUses: preset.maxUses,
    dropOnDeath: true,
  };
  const inst = makeInstance(zoneLike);
  materiaContext.activeInstances.push(inst);
  return inst;
}

export function canPickupTeam(playerId, inst) {
  if (!inst) return false;
  if (inst.team === "any") return true;
  if (inst.team === "human") return core.isHuman(playerId);
  if (inst.team === "zombie") return core.isZombie(playerId);
  return false;
}

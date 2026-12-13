import * as reze from "reze";
import { CSW_P228 } from "../../core/constants.js";
import * as classes from "../../modules/classes.js";
import { getPlayerMateria } from "../materia/instance.js";
import {
  AMMO_TICK_EVERY,
  HEAL_ARMOR,
  HEAL_PULSE,
  HEAL_SPEED_DUR,
  HEAL_SPEED_MOD,
  HEAL_TICK,
  HEAL_TICK_EVERY,
  SND_BELL,
  SND_PICKUP,
} from "./definitions.js";
import { effectState } from "./state.js";
import { aliveHumans, cylinderFx, dlightFx, soundAt } from "./shared.js";

function healCapOf(p) {
  return Math.min(150, Math.max(p.maxHealth || 100, 100) + 25);
}

function healPulse(targets) {
  let healed = 0;
  for (const p of targets) {
    const cap = healCapOf(p);
    if (p.health < cap) {
      p.health = Math.min(cap, p.health + HEAL_PULSE);
      healed++;
    }
    p.setArmor(Math.max(p.armor, Math.min(100, p.armor + HEAL_ARMOR)), reze.ArmorType.VestHelm);
    classes.addModifier(p.id, classes.Stat.SPEED, "materia_heal", classes.ModOp.MUL, HEAL_SPEED_MOD, HEAL_SPEED_DUR, 10);
  }
  return healed;
}

function refillAmmo(targets) {
  let refilled = 0;
  for (const p of targets) {
    // Never refill a Materia carrier's 0-ammo cast pistol (carrier invariant)
    if (p.activeWeaponId === CSW_P228 && getPlayerMateria(p.id) !== null) continue;
    const wid = p.activeWeaponId;
    const we = p.activeWeaponEnt;
    if (we > 0 && wid > 0) {
      const maxClip = reze.entities.getWeaponMaxClip(wid);
      if (maxClip > 0) reze.entities.setWeaponClip(we, maxClip);
    }
    if (wid > 0) {
      const maxBp = reze.entities.getWeaponMaxBpAmmo(wid);
      if (maxBp > 0) p.setBpAmmo(wid, maxBp);
    }
    refilled++;
  }
  return refilled;
}

export function castHeal(casterId, spec, origin, radius, duration) {
  const now = reze.server.gameTime;
  const targets = aliveHumans().filter((p) => reze.vec.distance(p.origin, origin) <= radius);
  const healed = healPulse(targets);
  cylinderFx(origin, Math.min(radius, 200), spec.color, 8, 10);
  dlightFx(origin, 40, spec.color, 20);
  soundAt(origin, SND_BELL, 110);
  if (duration > 0) {
    effectState.activeAuras.push({
      kind: "heal",
      origin: { x: origin.x, y: origin.y, z: origin.z },
      radius,
      until: now + duration,
      nextTick: now + HEAL_TICK_EVERY,
      casterId,
      color: spec.color,
    });
  }
  return {
    ok: true,
    summary: `Heal pulse on ${targets.length} human(s) (+${HEAL_PULSE} HP, +${HEAL_ARMOR} AP, +15% speed ${HEAL_SPEED_DUR}s)` +
      (duration > 0 ? ` + aura ${duration.toFixed(1)}s` : ""),
    affectedCount: targets.length,
    healed,
  };
}

export function castAmmo(casterId, spec, origin, radius, duration) {
  const now = reze.server.gameTime;
  const targets = aliveHumans().filter((p) => reze.vec.distance(p.origin, origin) <= radius);
  const refilled = refillAmmo(targets);
  cylinderFx(origin, Math.min(radius, 190), spec.color, 8, 8);
  dlightFx(origin, 34, spec.color, 18);
  soundAt(origin, SND_PICKUP, 110);
  if (duration > 0) {
    effectState.activeAuras.push({
      kind: "ammo",
      origin: { x: origin.x, y: origin.y, z: origin.z },
      radius,
      until: now + duration,
      nextTick: now + AMMO_TICK_EVERY,
      casterId,
      color: spec.color,
    });
  }
  return {
    ok: true,
    summary: `Ammo refill on ${refilled} human(s) (full clip + full reserve)` +
      (duration > 0 ? ` + aura ${duration.toFixed(1)}s` : ""),
    affectedCount: refilled,
  };
}

export function tickAuras(now) {
  for (let i = effectState.activeAuras.length - 1; i >= 0; i--) {
    const aura = effectState.activeAuras[i];
    if (now >= aura.until) {
      effectState.activeAuras.splice(i, 1);
      continue;
    }
    if (effectState.tickCounter % 2 === 0) {
      cylinderFx(aura.origin, Math.min(aura.radius, 180), aura.color, 2, 4);
    }
    if (now >= aura.nextTick) {
      aura.nextTick = now + (aura.kind === "heal" ? HEAL_TICK_EVERY : AMMO_TICK_EVERY);
      const targets = aliveHumans().filter((p) => reze.vec.distance(p.origin, aura.origin) <= aura.radius);
      if (aura.kind === "heal") {
        for (const p of targets) {
          const cap = healCapOf(p);
          if (p.health < cap) p.health = Math.min(cap, p.health + HEAL_TICK);
          p.setArmor(Math.max(p.armor, Math.min(100, p.armor + HEAL_ARMOR)), reze.ArmorType.VestHelm);
          classes.addModifier(p.id, classes.Stat.SPEED, "materia_heal", classes.ModOp.MUL, HEAL_SPEED_MOD, HEAL_SPEED_DUR, 10);
        }
      } else {
        refillAmmo(targets);
      }
    }
  }
}

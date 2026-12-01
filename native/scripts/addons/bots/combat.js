import * as reze from "reze";
import * as core from "../../core/engine.js";
import * as bossAbilities from "../boss_abilities.js";
import {
  CSW_HEGRENADE,
  CSW_FLASHBANG,
  CSW_SMOKEGRENADE,
  FL_ONGROUND,
  clamp,
  state,
} from "./runtime.js";
import { hasSight } from "./objectives.js";

export function canFireAntiBoostCheck(botOrigin, zombiePlayer, aliveHumans) {
  const zVel = zombiePlayer.velocity;
  const airborne = (zombiePlayer.flags & FL_ONGROUND) === 0 && zVel.z > 20;
  if (!airborne) return true;

  const bulletDir = reze.vec.normalize(reze.vec.sub(zombiePlayer.origin, botOrigin));
  for (const h of aliveHumans) {
    if (h.id === zombiePlayer.id) continue;
    if (h.origin.z > zombiePlayer.origin.z + 36) {
      const toHuman = reze.vec.normalize(reze.vec.sub(h.origin, zombiePlayer.origin));
      if (reze.vec.dot(bulletDir, toHuman) > 0.65) {
        return false;
      }
    }
  }
  return true;
}

export function evaluateSweptLaserAvoidance(id, p, tier, activeLasers) {
  if (!activeLasers || activeLasers.length === 0) return null;
  const dodgeRate = tier.laserDodgeRate ?? 0.80;
  const pOrigin = p.origin;

  for (const l of activeLasers) {
    let relZ = null;
    const ab = reze.vec.sub(l.curB, l.curA);
    const lengthSq = ab.x * ab.x + ab.y * ab.y;
    for (const t of [0, 0.12, 0.24, 0.36, 0.5]) {
      if (!l.active && l.elapsedSec + t < l.telegraphSec) continue;
      const travel = l.active ? t : Math.max(0, l.elapsedSec + t - l.telegraphSec);
      const a = reze.vec.add(l.curA, reze.vec.scale(l.velocity, travel));
      const future = reze.vec.add(pOrigin, reze.vec.scale(p.velocity, t));
      const u = lengthSq > 0 ? clamp(((future.x - a.x) * ab.x + (future.y - a.y) * ab.y) / lengthSq, 0, 1) : 0;
      const near = reze.vec.add(a, reze.vec.scale(ab, u));
      if (Math.hypot(future.x - near.x, future.y - near.y) <= 38 && Math.abs(near.z - future.z) <= 42) {
        relZ = near.z - future.z;
        break;
      }
    }
    if (relZ === null) continue;

    const key = `${id}:${l.id}`;
    let decision = state.laserDodgeDecisions.get(key);
    if (!decision) {
      decision = Math.random() <= dodgeRate ? "dodge" : "miss";
      state.laserDodgeDecisions.set(key, decision);
      if (state.laserDodgeDecisions.size > 512) {
        state.laserDodgeDecisions.clear();
      }
    }
    if (decision !== "dodge") continue;

    if (relZ >= -42 && relZ <= 10) {
      return { jump: true, crouch: false };
    }
    if (relZ >= 18 && relZ <= 42) {
      return { jump: false, crouch: true };
    }
  }
  return null;
}

export function perceiveEnemies(p, meta, enemies, now) {
  if (now < meta.blindUntil) return [];
  const visible = [];
  const contacts = Array.isArray(meta.contacts) ? meta.contacts : [];
  const nearby = enemies.map((enemy) => ({ enemy, distance: reze.vec.distance(p.origin, enemy.origin) }));
  nearby.sort((a, b) => a.distance - b.distance);
  const yaw = (p.viewAngles.y * Math.PI) / 180;
  for (const { enemy, distance } of nearby.slice(0, 8)) {
    if (distance > 1800) continue;
    const delta = reze.vec.sub(enemy.origin, p.origin);
    if (distance > 240 && (delta.x * Math.cos(yaw) + delta.y * Math.sin(yaw)) < -0.2 * distance) continue;
    const aim = reze.vec.add(enemy.origin, { x: 0, y: 0, z: 16 });
    if (!hasSight(p, aim, enemy.id)) continue;
    visible.push(enemy);
    const prev = contacts.find((c) => c.playerId === enemy.id);
    const contact = { playerId: enemy.id, origin: { ...enemy.origin }, seenAt: now };
    if (prev) Object.assign(prev, contact);
    else contacts.push(contact);
  }
  meta.contacts = contacts.filter((c) => now - c.seenAt <= 2.5);
  if (core.isZombie(p.id)) {
    for (const c of meta.contacts) {
      if (!visible.some((e) => e.id === c.playerId)) {
        visible.push({ id: 0, origin: c.origin, remembered: true });
      }
    }
  }
  return visible;
}

export function requestGrenade(p, meta, grenadeClass, target, now) {
  if (meta.grenade || now - meta.lastNadeAt < 10) return;
  const weaponId = grenadeClass === "weapon_flashbang" ? CSW_FLASHBANG :
    grenadeClass === "weapon_smokegrenade" ? CSW_SMOKEGRENADE : CSW_HEGRENADE;
  if (!p.hasItem(grenadeClass) && p.getBpAmmo(weaponId) <= 0) return;
  const distance = reze.vec.distance(p.origin, target);
  let aim = reze.vec.add(target, { x: 0, y: 0, z: Math.min(140, distance * 0.18) });
  const hint = meta.tacticalHint;
  if (hint?.grenadeWeight >= 2 && reze.vec.distance(p.origin, hint.position) < 64 &&
      reze.vec.distance(target, hint.aim) < 280) aim = hint.aim;
  if (!hasSight(p, aim)) return;
  meta.grenade = { grenadeClass, weaponId, aim, startedAt: now, releaseAt: 0 };
}

export function applyGrenadeCommand(cmd, p, meta, bs, now) {
  const grenade = meta.grenade;
  if (!grenade) return;
  if (now - grenade.startedAt > 3 || !p.alive ||
      (!p.hasItem(grenade.grenadeClass) && p.getBpAmmo(grenade.weaponId) <= 0)) {
    meta.grenade = null;
    meta.lastNadeAt = now;
    return;
  }
  cmd.targetEnt = 0;
  cmd.hasAimTarget = true;
  cmd.aimTarget = grenade.aim;
  cmd.weaponPref = "grenade";
  cmd.grenadeClass = grenade.grenadeClass;
  cmd.sprintKnifeAllowed = false;
  cmd.altFire = false;
  cmd.reload = false;
  cmd.use = false;
  if (!grenade.releaseAt && bs?.activeWeaponId === grenade.weaponId && bs.firing) {
    grenade.releaseAt = now + 0.1;
  }
  cmd.fire = !grenade.releaseAt || now < grenade.releaseAt;
}

export function applyBossSurvival(cmd, p, meta, snap, now) {
  for (const boss of snap.activeBossList) {
    const ability = bossAbilities.getBossAbilityState(boss.entId);
    if (!ability || ability.phase !== "telegraph" || !hasSight(p, boss.origin, boss.entId)) continue;
    const distance = reze.vec.distance(p.origin, boss.origin);
    if (ability.activeAbility === "slam" && distance < ability.radius + 32 && ability.telegraphEnd - now < 0.45) {
      cmd.jump = true;
      cmd.crouch = false;
    } else if (ability.activeAbility === "charge") {
      const relative = reze.vec.sub(p.origin, boss.origin);
      const along = reze.vec.dot(relative, ability.direction);
      const sideways = relative.x * -ability.direction.y + relative.y * ability.direction.x;
      if (along >= -32 && along <= ability.laneLength + 64 && Math.abs(sideways) < 100) {
        const sign = sideways < 0 ? -1 : 1;
        cmd.mode = "run_to";
        cmd.hasMoveGoal = true;
        cmd.moveGoal = { x: p.origin.x - ability.direction.y * sign * 160,
          y: p.origin.y + ability.direction.x * sign * 160, z: p.origin.z };
        meta.activeSubGoal = "dodge_charge";
      }
    } else if (ability.activeAbility === "vortex" && distance < ability.radius) {
      cmd.mode = "run_to";
      cmd.hasMoveGoal = true;
      cmd.moveGoal = reze.vec.add(boss.origin, reze.vec.scale(reze.vec.normalize(reze.vec.sub(p.origin, boss.origin)), ability.radius + 80));
      meta.activeSubGoal = "evade_vortex";
    }
  }
}

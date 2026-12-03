import * as reze from "reze";
import * as core from "../../core/engine.js";
import * as classes from "../classes.js";
import { state } from "./state.js";
import { FL_DUCKING, FL_ONGROUND, MAX_WEAPONS, isValidPlayerId } from "./shared.js";

function computeDistanceFalloff(dist) {
  if (dist <= state.kbFalloffMin || state.kbFalloffMax <= state.kbFalloffMin) return 1.0;
  if (dist >= state.kbFalloffMax) return state.kbFalloffMinMul;
  const t = (dist - state.kbFalloffMin) / (state.kbFalloffMax - state.kbFalloffMin);
  return 1.0 + (state.kbFalloffMinMul - 1.0) * t;
}

export function getWeaponKb(weaponId) {
  const wid = Number(weaponId);
  return wid >= 0 && wid < MAX_WEAPONS ? state.weaponKb[wid] : 1.0;
}

export function setWeaponKb(weaponId, power) {
  const wid = Number(weaponId);
  const pwr = Number(power);
  if (wid < 0 || wid >= MAX_WEAPONS || !Number.isFinite(pwr) || pwr < 0) return false;
  state.weaponKb[wid] = pwr;
  return true;
}

export function applyKnockback(victimId, attackerId, force, dir, zBoost = 0.0) {
  if (!isValidPlayerId(victimId) || force <= 0.0 || !dir) return;
  const victim = reze.players.byId(victimId);
  if (!victim || !victim.alive) return;

  const norm = reze.vec.normalize(dir);
  if (reze.vec.length(norm) < 0.0001) return;

  const delta = {
    x: norm.x * force,
    y: norm.y * force,
    z: norm.z * force + zBoost,
  };
  victim.applyKnockback(delta, attackerId || 0, state.kbMaxVelocity, state.kbMaxZVel);
}

export function processKnockbackV2(victim, attacker, weaponId, damage, hitgroup) {
  const wpnKbVal =
    weaponId >= 0 && weaponId < MAX_WEAPONS ? state.weaponKb[weaponId] : 1.0;
  if (wpnKbVal <= 0.0) return;

  const hgMult =
    hitgroup >= 0 && hitgroup < state.hitgroupMult.length ? state.hitgroupMult[hitgroup] : 1.0;
  const flags = victim.flags;
  const stanceMult = (flags & FL_DUCKING) !== 0 ? state.kbDuckMult : 1.0;
  const airMult = (flags & FL_ONGROUND) === 0 ? state.kbAirMult : 1.0;

  const attOrigin = attacker.origin;
  const vicOrigin = victim.origin;
  const dist = reze.vec.distance(attOrigin, vicOrigin);
  const distMult = computeDistanceFalloff(dist);

  const kbDealt = classes.getStat(attacker.id, classes.Stat.KNOCKBACK_DEALT);
  const kbTaken = classes.getStat(victim.id, classes.Stat.KNOCKBACK_TAKEN);

  let force =
    state.kbBaseScale *
    wpnKbVal *
    (damage / state.kbRefDamage) *
    hgMult *
    stanceMult *
    airMult *
    distMult *
    kbDealt *
    kbTaken;

  const tr = state.lastTrace[victim.id];
  let dir;
  if (tr.attackerId === attacker.id && reze.server.gameTime - tr.time <= 0.05) {
    dir = tr.dir;
  } else {
    dir = reze.vec.sub(vicOrigin, attOrigin);
  }

  const normDir = reze.vec.normalize(dir);
  const zBoost = (flags & FL_ONGROUND) !== 0 ? state.kbZBoost : 0.0;
  const initialVel = {
    x: normDir.x * force,
    y: normDir.y * force,
    z: normDir.z * force + zBoost,
  };

  const preEv = core.emit("knockback_pre", {
    victimId: victim.id,
    attackerId: attacker.id,
    victim,
    attacker,
    weaponId,
    hitgroup,
    force,
    velocity: { ...initialVel },
    velocityOverridden: false,
    cancelled: false,
    cancel() {
      this.cancelled = true;
    },
  });

  if (!preEv || preEv.cancelled) return;
  if (preEv.velocityOverridden && preEv.velocity) {
    victim.applyKnockback(
      {
        x: Number(preEv.velocity.x) || 0,
        y: Number(preEv.velocity.y) || 0,
        z: Number(preEv.velocity.z) || 0,
      },
      attacker.id,
      state.kbMaxVelocity,
      state.kbMaxZVel
    );
    return;
  }

  force = Number(preEv.force);
  if (!Number.isFinite(force) || force <= 0.0) return;

  applyKnockback(victim.id, attacker.id, force, dir, zBoost);
}

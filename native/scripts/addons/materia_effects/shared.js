import * as reze from "reze";
import * as core from "../../core/engine.js";
import { clamp, numOrUndef, toVec3 } from "../../core/utils.js";
import { effectState } from "./state.js";

export { clamp, numOrUndef, toVec3 };

export function aliveHumans() {
  return reze.players.alive().filter((p) => p.connected && core.isHuman(p.id));
}

export function aliveZombies() {
  return reze.players.alive().filter((p) => p.connected && core.isZombie(p.id));
}

export function aimForward2D(p) {
  const yaw = ((p && p.viewAngles ? Number(p.viewAngles.y) || 0 : 0) * Math.PI) / 180;
  return { x: Math.cos(yaw), y: Math.sin(yaw), z: 0 };
}

export function eyePos(p) {
  if (!p) return { x: 0, y: 0, z: 0 };
  const vo = p.viewOfs || { x: 0, y: 0, z: 0 };
  return { x: p.origin.x + (vo.x || 0), y: p.origin.y + (vo.y || 0), z: p.origin.z + (vo.z || 0) };
}

export function applySafeDamage(z, dmg) {
  if (!z || !z.alive || !(dmg > 0)) return false;
  const nextHp = z.health - dmg;
  if (nextHp <= 0) {
    z.kill(false);
    return true;
  }
  z.health = nextHp;
  return false;
}

export function cylinderFx(origin, radius, color, lifeTenths = 5, width = 8) {
  const sprShockwave = effectState.spriteIds.shockwave;
  if (sprShockwave > 0 && typeof reze.fx.beamCylinder === "function") {
    reze.fx.beamCylinder(origin, radius, sprShockwave, {
      lifeTenths,
      width,
      noise: 0,
      color,
      brightness: 220,
      speed: 10,
    });
  }
}

export function dlightFx(origin, radius, color, lifeTenths = 20) {
  if (typeof reze.fx.dlight === "function") {
    reze.fx.dlight(origin, radius, color, lifeTenths, 20);
  }
}

export function soundAt(origin, sample, pitch = 100) {
  if (typeof reze.sound.emitAt === "function") {
    reze.sound.emitAt(origin, sample, 0.9, 0.8, 0, pitch);
  }
}

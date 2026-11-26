/**
 * ReZE Native — Materia Combat Effects Engine (`addons/materia_effects.js`)
 *
 * Pure effect layer for the Materia addon (`addons/materia.js`): the seven
 * FF7-style materia presets, `castMateriaEffect()` (heal / wind / gravity /
 * wall / frost / fire / ammo), the 10 Hz updater for all lingering effects
 * (solid walls, auras, gravity vortices, fire burns, frost freezes) and the
 * cleanup helpers used on death / disconnect / round end / reload.
 *
 * Exported API:
 *   MATERIA_TYPES, MATERIA_PRESETS
 *   precacheEffectAssets()
 *   castMateriaEffect(casterId, itemSpec, originOverride = null)
 *     -> { ok, summary, affectedCount }
 *   tickMateriaEffects10Hz(now)
 *   clearPlayerEffectState(playerId)
 *   clearAllMateriaEffects()
 *   getActiveWallCount()
 *   getActiveEffectCounts() -> { walls, vortices, auras, burns, freezes }
 */

import * as reze from "reze";
import * as core from "../core/engine.js";
import * as classes from "../modules/classes.js";
import * as combat from "../modules/combat.js";

// ============================================================================
// Constants & Assets
// ============================================================================

const SPR_LASERBEAM = "sprites/laserbeam.spr";
const SPR_SHOCKWAVE = "sprites/shockwave.spr";
const SPR_GLOW = "sprites/glow01.spr";

const SND_BELL = "buttons/bell1.wav";
const SND_PICKUP = "items/gunpickup2.wav";
const SND_FLAME = "ambience/flameburst1.wav";
const SND_BLIP = "buttons/blip1.wav";
const SND_BEAM = "debris/beamstart7.wav";

// Materia frost uses its own frozen flag bit (per addon spec: 1 << 6)
const FL_FROZEN = 1 << 6;
const RENDER_FX_NONE = 0;
const RENDER_FX_GLOWSHELL = 19;
const RENDER_NORMAL = 0;

const WALL_WIDTH = 160; // along the wall
const WALL_THICK = 28; // across the wall
const WALL_HEIGHT = 112;
const WALL_AHEAD = 96;

const HEAL_PULSE = 25;
const HEAL_TICK = 15;
const HEAL_TICK_EVERY = 0.5;
const HEAL_ARMOR = 25;
const HEAL_SPEED_MOD = 1.15;
const HEAL_SPEED_DUR = 3.0;

const WIND_FORCE = 750;
const WIND_Z = 180;

const GRAVITY_AHEAD = 180;
const GRAVITY_PULL = 240;
const GRAVITY_SLOW = 0.65;

const FIRE_BURST = 150;
const FIRE_BURN_PER_TICK = 60; // per 0.5s
const FIRE_TICK_EVERY = 0.5;
const FIRE_SLOW = 0.78;

const AMMO_TICK_EVERY = 0.5;

let sprLaser = 0;
let sprShockwave = 0;
let sprGlow = 0;

// ============================================================================
// Materia Presets
// ============================================================================

export const MATERIA_TYPES = ["heal", "wind", "gravity", "wall", "frost", "fire", "ammo"];

export const MATERIA_PRESETS = Object.freeze({
  heal: Object.freeze({ type: "heal", name: "Heal", code: "HEAL", color: Object.freeze({ r: 60, g: 255, b: 120 }), team: "human", cooldown: 55, radius: 260, duration: 5.0, maxUses: 0 }),
  wind: Object.freeze({ type: "wind", name: "Wind", code: "WIND", color: Object.freeze({ r: 120, g: 245, b: 255 }), team: "human", cooldown: 50, radius: 340, duration: 0, maxUses: 0 }),
  gravity: Object.freeze({ type: "gravity", name: "Gravity", code: "GRAV", color: Object.freeze({ r: 185, g: 80, b: 255 }), team: "human", cooldown: 60, radius: 260, duration: 5.0, maxUses: 0 }),
  wall: Object.freeze({ type: "wall", name: "Earth Wall", code: "WALL", color: Object.freeze({ r: 240, g: 185, b: 60 }), team: "human", cooldown: 65, radius: 160, duration: 7.0, maxUses: 0 }),
  frost: Object.freeze({ type: "frost", name: "Frost", code: "FROST", color: Object.freeze({ r: 70, g: 165, b: 255 }), team: "human", cooldown: 55, radius: 280, duration: 4.0, maxUses: 0 }),
  fire: Object.freeze({ type: "fire", name: "Fire", code: "FIRE", color: Object.freeze({ r: 255, g: 95, b: 30 }), team: "human", cooldown: 50, radius: 260, duration: 4.0, maxUses: 0 }),
  ammo: Object.freeze({ type: "ammo", name: "Ammo", code: "AMMO", color: Object.freeze({ r: 255, g: 240, b: 90 }), team: "human", cooldown: 55, radius: 240, duration: 7.0, maxUses: 0 }),
});

// ============================================================================
// Active Effect State
// ============================================================================

const activeWalls = []; // { ent, entId, mins, maxs, center, until, casterId, color }
const activeVortices = []; // { origin, radius, until, casterId, nextPull, affectedIds:Set }
const activeAuras = []; // { kind: "heal"|"ammo", origin, radius, until, nextTick, casterId, color }
const activeBurns = new Map(); // zombieId -> { until, nextTick, attackerId }
const activeFreezes = new Map(); // zombieId -> { until, casterId }

let tickCounter = 0;

// ============================================================================
// Small Helpers
// ============================================================================

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function numOrUndef(...vals) {
  for (const v of vals) {
    if (typeof v === "number" && Number.isFinite(v)) return v;
    if (typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v))) return Number(v);
  }
  return undefined;
}

function toVec3(v) {
  if (!v) return null;
  if (Array.isArray(v)) {
    if (v.length >= 3 && v.slice(0, 3).every((n) => typeof n === "number" && Number.isFinite(n))) {
      return { x: v[0], y: v[1], z: v[2] };
    }
    return null;
  }
  if (
    typeof v === "object" &&
    typeof v.x === "number" && Number.isFinite(v.x) &&
    typeof v.y === "number" && Number.isFinite(v.y) &&
    typeof v.z === "number" && Number.isFinite(v.z)
  ) {
    return { x: v.x, y: v.y, z: v.z };
  }
  return null;
}

function dist2D(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function aliveHumans() {
  return reze.players.alive().filter((p) => p.connected && core.isHuman(p.id));
}

function aliveZombies() {
  return reze.players.alive().filter((p) => p.connected && core.isZombie(p.id));
}

/** Horizontal forward vector from a player's viewAngles yaw. */
function aimForward2D(p) {
  const yaw = ((p && p.viewAngles ? Number(p.viewAngles.y) || 0 : 0) * Math.PI) / 180;
  return { x: Math.cos(yaw), y: Math.sin(yaw), z: 0 };
}

function eyePos(p) {
  if (!p) return { x: 0, y: 0, z: 0 };
  const vo = p.viewOfs || { x: 0, y: 0, z: 0 };
  return { x: p.origin.x + (vo.x || 0), y: p.origin.y + (vo.y || 0), z: p.origin.z + (vo.z || 0) };
}

/**
 * Safe HP reduction that never throws: kills via `z.kill(false)` when the
 * damage is lethal, otherwise subtracts directly.
 */
function applySafeDamage(z, dmg) {
  if (!z || !z.alive || !(dmg > 0)) return false;
  const nextHp = z.health - dmg;
  if (nextHp <= 0) {
    z.kill(false);
    return true;
  }
  z.health = nextHp;
  return false;
}

function cylinderFx(origin, radius, color, lifeTenths = 5, width = 8) {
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

function dlightFx(origin, radius, color, lifeTenths = 20) {
  if (typeof reze.fx.dlight === "function") {
    reze.fx.dlight(origin, radius, color, lifeTenths, 20);
  }
}

function soundAt(origin, sample, pitch = 100) {
  if (typeof reze.sound.emitAt === "function") {
    reze.sound.emitAt(origin, sample, 0.9, 0.8, 0, pitch);
  }
}

// ============================================================================
// Precaching
// ============================================================================

export function precacheEffectAssets() {
  sprLaser = reze.server.precacheModel(SPR_LASERBEAM);
  sprShockwave = reze.server.precacheModel(SPR_SHOCKWAVE);
  sprGlow = reze.server.precacheModel(SPR_GLOW);
  reze.server.precacheSound(SND_BELL);
  reze.server.precacheSound(SND_PICKUP);
  reze.server.precacheSound(SND_FLAME);
  reze.server.precacheSound(SND_BLIP);
  reze.server.precacheSound(SND_BEAM);
}

// ============================================================================
// Individual Effects
// ============================================================================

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
    p.setArmor(Math.min(100, p.armor + HEAL_ARMOR), reze.ArmorType.VestHelm);
    classes.addModifier(p.id, classes.Stat.SPEED, "materia_heal", classes.ModOp.MUL, HEAL_SPEED_MOD, HEAL_SPEED_DUR, 10);
  }
  return healed;
}

function castHeal(casterId, spec, origin, radius, duration) {
  const now = reze.server.gameTime;
  const targets = aliveHumans().filter((p) => reze.vec.distance(p.origin, origin) <= radius);
  const healed = healPulse(targets);
  cylinderFx(origin, Math.min(radius, 200), spec.color, 8, 10);
  dlightFx(origin, 40, spec.color, 20);
  soundAt(origin, SND_BELL, 110);
  if (duration > 0) {
    activeAuras.push({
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

function castWind(casterId, spec, origin, radius) {
  const p = casterId >= 1 ? reze.players.byId(casterId) : null;
  const fwd = aimForward2D(p);
  let pushed = 0;
  for (const z of aliveZombies()) {
    const d = reze.vec.distance(z.origin, origin);
    if (d > radius) continue;
    const dot = (z.origin.x - origin.x) * fwd.x + (z.origin.y - origin.y) * fwd.y;
    if (dot > -8 || d <= radius * 0.45) {
      // directional forward knockback + close radial impulse
      combat.applyKnockback(z.id, casterId, WIND_FORCE, { x: fwd.x, y: fwd.y, z: 0.25 }, WIND_Z);
      if (d <= radius * 0.45) {
        const away = { x: z.origin.x - origin.x, y: z.origin.y - origin.y, z: 0.2 };
        z.applyKnockback({ x: away.x * 2, y: away.y * 2, z: WIND_Z * 0.5 }, casterId, 900, 420);
      }
      pushed++;
    }
  }
  const mid = { x: origin.x + fwd.x * radius * 0.5, y: origin.y + fwd.y * radius * 0.5, z: origin.z + 24 };
  cylinderFx(mid, radius * 0.55, spec.color, 6, 12);
  dlightFx(origin, 36, spec.color, 16);
  soundAt(origin, SND_BEAM, 95);
  return { ok: true, summary: `Wind blast pushed ${pushed} zombie(s) (${WIND_FORCE} vel + ${WIND_Z} Z)`, affectedCount: pushed };
}

function pullVortex(v, now) {
  for (const z of aliveZombies()) {
    if (reze.vec.distance(z.origin, v.origin) > v.radius) continue;
    const dir = { x: v.origin.x - z.origin.x, y: v.origin.y - z.origin.y, z: (v.origin.z - z.origin.z) * 0.4 + 0.15 };
    combat.applyKnockback(z.id, v.casterId, GRAVITY_PULL, dir, 30);
    classes.addModifier(z.id, classes.Stat.SPEED, "materia_gravity", classes.ModOp.MUL, GRAVITY_SLOW, Math.max(0.1, v.until - now), 50);
    v.affectedIds.add(z.id);
  }
}

function castGravity(casterId, spec, origin, radius, duration) {
  const now = reze.server.gameTime;
  const p = casterId >= 1 ? reze.players.byId(casterId) : null;
  const eye = p ? eyePos(p) : origin;
  const fwd = aimForward2D(p);
  const target = { x: eye.x + fwd.x * GRAVITY_AHEAD, y: eye.y + fwd.y * GRAVITY_AHEAD, z: eye.z };
  const tr = reze.entities.traceLine(eye, target, casterId >= 1 ? casterId : 0, false);
  const hit = tr && tr.fraction < 1.0 ? tr.endPos : target;
  const vortex = { x: hit.x, y: hit.y, z: hit.z + 24 };
  const inRange = aliveZombies().filter((z) => reze.vec.distance(z.origin, vortex) <= radius).length;
  const v = {
    origin: vortex,
    radius,
    until: now + duration,
    casterId,
    nextPull: now,
    affectedIds: new Set(),
  };
  activeVortices.push(v);
  pullVortex(v, now);
  cylinderFx(vortex, 36, spec.color, 6, 8);
  dlightFx(vortex, 30, spec.color, 16);
  soundAt(vortex, SND_BLIP, 80);
  return {
    ok: true,
    summary: `Gravity vortex placed ${GRAVITY_AHEAD}u ahead, pulling for ${duration.toFixed(1)}s (${inRange} zombies in range)`,
    affectedCount: inRange,
  };
}

function drawWallWireframe(w) {
  if (!(sprLaser > 0) || typeof reze.fx.beamPoints !== "function") return;
  const mn = w.mins;
  const mx = w.maxs;
  const c = [
    { x: mn.x, y: mn.y, z: mn.z },
    { x: mx.x, y: mn.y, z: mn.z },
    { x: mn.x, y: mx.y, z: mn.z },
    { x: mx.x, y: mx.y, z: mn.z },
    { x: mn.x, y: mn.y, z: mx.z },
    { x: mx.x, y: mn.y, z: mx.z },
    { x: mn.x, y: mx.y, z: mx.z },
    { x: mx.x, y: mx.y, z: mx.z },
  ];
  const edges = [
    [0, 1], [2, 3], [4, 5], [6, 7],
    [0, 2], [1, 3], [4, 6], [5, 7],
    [0, 4], [1, 5], [2, 6], [3, 7],
  ];
  for (const [a, b] of edges) {
    reze.fx.beamPoints(c[a], c[b], sprLaser, 2, 3, w.color, 220, 0, 1);
  }
}

function shatterWall(w) {
  if (typeof reze.fx.sparks === "function") reze.fx.sparks(w.center);
  soundAt(w.center, SND_BEAM, 120);
  const ent = reze.entities.byId(w.entId);
  if (ent && ent.valid) ent.remove();
}

function castWall(casterId, spec, origin, duration) {
  const now = reze.server.gameTime;
  const p = casterId >= 1 ? reze.players.byId(casterId) : null;
  // Snap to the nearest cardinal yaw so the AABB matches the orientation exactly
  const yawDeg = p && p.viewAngles ? Number(p.viewAngles.y) || 0 : 0;
  const snappedDeg = Math.round(yawDeg / 90) * 90;
  const rad = (snappedDeg * Math.PI) / 180;
  const fwd = { x: Math.cos(rad), y: Math.sin(rad), z: 0 };
  const center = { x: origin.x + fwd.x * WALL_AHEAD, y: origin.y + fwd.y * WALL_AHEAD, z: origin.z };

  // Resolve the floor Z below the wall center
  const tr = reze.entities.traceLine(
    { x: center.x, y: center.y, z: center.z + 64 },
    { x: center.x, y: center.y, z: center.z - 512 },
    casterId >= 1 ? casterId : 0,
    true
  );
  const floorZ = tr && !tr.allSolid && tr.fraction < 1.0 ? tr.endPos.z : center.z - 36;

  const halfW = WALL_WIDTH / 2;
  const halfT = WALL_THICK / 2;
  let mins;
  let maxs;
  if (((snappedDeg % 180) + 180) % 180 === 0) {
    // facing +/-X: width along Y, thickness along X
    mins = { x: center.x - halfT, y: center.y - halfW, z: floorZ };
    maxs = { x: center.x + halfT, y: center.y + halfW, z: floorZ + WALL_HEIGHT };
  } else {
    // facing +/-Y: width along X, thickness along Y
    mins = { x: center.x - halfW, y: center.y - halfT, z: floorZ };
    maxs = { x: center.x + halfW, y: center.y + halfT, z: floorZ + WALL_HEIGHT };
  }

  const ent = reze.entities.createSolidBox(mins, maxs, "", "reze_materia_wall");
  if (!ent) {
    return { ok: false, summary: "Earth Wall spawn failed (no solid box)", affectedCount: 0 };
  }
  const wall = {
    ent,
    entId: ent.id,
    mins,
    maxs,
    center: { x: center.x, y: center.y, z: floorZ + WALL_HEIGHT / 2 },
    until: now + duration,
    casterId,
    color: spec.color,
  };
  activeWalls.push(wall);
  cylinderFx(wall.center, 60, spec.color, 8, 10);
  dlightFx(wall.center, 34, spec.color, 20);
  soundAt(wall.center, SND_BEAM, 100);
  return {
    ok: true,
    summary: `Earth Wall raised ${WALL_AHEAD}u ahead (${WALL_WIDTH}x${WALL_THICK}x${WALL_HEIGHT}) for ${duration.toFixed(1)}s`,
    affectedCount: 1,
  };
}

function freezeZombie(z, spec, duration, now, casterId) {
  z.flags = z.flags | FL_FROZEN;
  const v = z.velocity || { x: 0, y: 0, z: 0 };
  z.velocity = { x: v.x * 0.1, y: v.y * 0.1, z: v.z };
  classes.addModifier(z.id, classes.Stat.SPEED, "materia_frost", classes.ModOp.OVERRIDE, 1.0, duration, 100);
  try {
    z.setRendering(RENDER_FX_GLOWSHELL, spec.color, RENDER_NORMAL, 160);
  } catch (_err) {
    // rendering unsupported — flag + slow still apply
  }
  if (!z.bot && !z.hltv && typeof z.screenFade === "function") {
    z.screenFade({ duration: 0.3, hold: Math.max(0.1, duration - 0.3), flags: 0, r: spec.color.r, g: spec.color.g, b: spec.color.b, alpha: 90 });
  }
  activeFreezes.set(z.id, { until: now + duration, casterId });
}

function unfreezeZombie(z) {
  if (z && z.connected) {
    z.flags = z.flags & ~FL_FROZEN;
    try {
      z.setRendering(RENDER_FX_NONE, { r: 255, g: 255, b: 255 }, RENDER_NORMAL, 0);
    } catch (_err) {
      // ignore
    }
  }
  if (z) classes.clearModifiers(z.id, "materia_frost");
  activeFreezes.delete(z ? z.id : 0);
}

function castFrost(casterId, spec, origin, radius, duration) {
  const now = reze.server.gameTime;
  let frozen = 0;
  for (const z of aliveZombies()) {
    if (reze.vec.distance(z.origin, origin) > radius) continue;
    freezeZombie(z, spec, duration, now, casterId);
    frozen++;
  }
  cylinderFx(origin, Math.min(radius, 220), spec.color, 8, 10);
  dlightFx(origin, 40, spec.color, 20);
  soundAt(origin, SND_BLIP, 70);
  return {
    ok: true,
    summary: `Frost nova froze ${frozen} zombie(s) for ${duration.toFixed(1)}s (speed locked, 0.1x velocity)`,
    affectedCount: frozen,
  };
}

function castFire(casterId, spec, origin, radius, duration) {
  const now = reze.server.gameTime;
  let hit = 0;
  for (const z of aliveZombies()) {
    if (reze.vec.distance(z.origin, origin) > radius) continue;
    applySafeDamage(z, FIRE_BURST);
    if (z.alive) {
      classes.addModifier(z.id, classes.Stat.SPEED, "materia_fire", classes.ModOp.MUL, FIRE_SLOW, duration, 50);
      activeBurns.set(z.id, { until: now + duration, nextTick: now + FIRE_TICK_EVERY, attackerId: casterId });
    }
    hit++;
  }
  cylinderFx(origin, Math.min(radius, 200), spec.color, 8, 12);
  dlightFx(origin, 42, spec.color, 24);
  soundAt(origin, SND_FLAME, 100);
  return {
    ok: true,
    summary: `Fire burst: ${FIRE_BURST} HP instant + ${FIRE_BURN_PER_TICK} HP/0.5s burn (${duration.toFixed(1)}s, ${Math.round(FIRE_SLOW * 100)}% speed) on ${hit} zombie(s)`,
    affectedCount: hit,
  };
}

function refillAmmo(targets) {
  let refilled = 0;
  for (const p of targets) {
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

function castAmmo(casterId, spec, origin, radius, duration) {
  const now = reze.server.gameTime;
  const targets = aliveHumans().filter((p) => reze.vec.distance(p.origin, origin) <= radius);
  const refilled = refillAmmo(targets);
  cylinderFx(origin, Math.min(radius, 190), spec.color, 8, 8);
  dlightFx(origin, 34, spec.color, 18);
  soundAt(origin, SND_PICKUP, 110);
  if (duration > 0) {
    activeAuras.push({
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

// ============================================================================
// Cast Dispatcher
// ============================================================================

/**
 * Casts one materia effect. `itemSpec` carries at least the materia `type`
 * (or `materiaType`); `radius` / `duration` fall back to the preset values.
 * `originOverride` (when given) replaces the caster-centered origin.
 * Returns `{ ok, summary, affectedCount }`.
 */
export function castMateriaEffect(casterId, itemSpec, originOverride = null) {
  const rawType = String((itemSpec && (itemSpec.type || itemSpec.materiaType)) || "").toLowerCase();
  if (!MATERIA_TYPES.includes(rawType)) {
    return { ok: false, summary: `Unknown materia type '${rawType}'`, affectedCount: 0 };
  }
  const spec = MATERIA_PRESETS[rawType];
  const p = casterId >= 1 ? reze.players.byId(casterId) : null;
  const radius = clamp(numOrUndef(itemSpec && itemSpec.radius, spec.radius) ?? spec.radius, 32, 2048);
  const duration = Math.max(0, numOrUndef(itemSpec && itemSpec.duration, spec.duration) ?? spec.duration);
  const override = toVec3(originOverride);
  const origin = override || (p ? { x: p.origin.x, y: p.origin.y, z: p.origin.z + 32 } : { x: 0, y: 0, z: 0 });

  switch (rawType) {
    case "heal":
      return castHeal(casterId, spec, origin, radius, duration);
    case "wind":
      return castWind(casterId, spec, origin, radius);
    case "gravity":
      return castGravity(casterId, spec, origin, radius, duration);
    case "wall":
      return castWall(casterId, spec, origin, duration);
    case "frost":
      return castFrost(casterId, spec, origin, radius, duration);
    case "fire":
      return castFire(casterId, spec, origin, radius, duration);
    case "ammo":
      return castAmmo(casterId, spec, origin, radius, duration);
    default:
      return { ok: false, summary: `Unhandled materia type '${rawType}'`, affectedCount: 0 };
  }
}

// ============================================================================
// 10 Hz Updater
// ============================================================================

export function tickMateriaEffects10Hz(now) {
  if (!Number.isFinite(now)) now = reze.server.gameTime;
  tickCounter++;

  // --- Walls: wireframe refresh + expiry shatter ---
  for (let i = activeWalls.length - 1; i >= 0; i--) {
    const w = activeWalls[i];
    if (now >= w.until) {
      shatterWall(w);
      activeWalls.splice(i, 1);
      continue;
    }
    drawWallWireframe(w);
  }

  // --- Auras (heal / ammo): 0.5s pulses + ring FX ---
  for (let i = activeAuras.length - 1; i >= 0; i--) {
    const a = activeAuras[i];
    if (now >= a.until) {
      activeAuras.splice(i, 1);
      continue;
    }
    if (tickCounter % 2 === 0) {
      cylinderFx(a.origin, Math.min(a.radius, 180), a.color, 2, 4);
    }
    if (now >= a.nextTick) {
      a.nextTick = now + (a.kind === "heal" ? HEAL_TICK_EVERY : AMMO_TICK_EVERY);
      const targets = aliveHumans().filter((p) => reze.vec.distance(p.origin, a.origin) <= a.radius);
      if (a.kind === "heal") {
        for (const p of targets) {
          const cap = healCapOf(p);
          if (p.health < cap) p.health = Math.min(cap, p.health + HEAL_TICK);
          p.setArmor(Math.min(100, p.armor + HEAL_ARMOR), reze.ArmorType.VestHelm);
          classes.addModifier(p.id, classes.Stat.SPEED, "materia_heal", classes.ModOp.MUL, HEAL_SPEED_MOD, HEAL_SPEED_DUR, 10);
        }
      } else {
        refillAmmo(targets);
      }
    }
  }

  // --- Gravity vortices: 10 Hz pull + ring FX ---
  for (let i = activeVortices.length - 1; i >= 0; i--) {
    const v = activeVortices[i];
    if (now >= v.until) {
      for (const id of v.affectedIds) {
        classes.clearModifiers(id, "materia_gravity");
      }
      activeVortices.splice(i, 1);
      continue;
    }
    pullVortex(v, now);
    if (tickCounter % 2 === 0) {
      cylinderFx(v.origin, 30, { r: 185, g: 80, b: 255 }, 2, 5);
    }
  }

  // --- Fire burns: 0.5s damage ticks ---
  for (const [zid, b] of activeBurns) {
    if (now >= b.until) {
      const z = reze.players.byId(zid);
      if (z) classes.clearModifiers(zid, "materia_fire");
      activeBurns.delete(zid);
      continue;
    }
    if (now >= b.nextTick) {
      b.nextTick = now + FIRE_TICK_EVERY;
      const z = reze.players.byId(zid);
      if (!z || !z.connected || !z.alive) {
        activeBurns.delete(zid);
        continue;
      }
      applySafeDamage(z, FIRE_BURN_PER_TICK);
    }
  }

  // --- Frost freezes: expiry restore (also handles death/disconnect) ---
  for (const [zid, f] of activeFreezes) {
    const z = reze.players.byId(zid);
    if (now >= f.until || !z || !z.connected || !z.alive) {
      if (z && z.connected) unfreezeZombie(z);
      else activeFreezes.delete(zid);
    }
  }
}

// ============================================================================
// Cleanup
// ============================================================================

/** Clears Frost / Fire / Heal state on one player (death, infect, disconnect). */
export function clearPlayerEffectState(playerId) {
  const id = Number(playerId);
  if (!(id >= 1)) return;
  const f = activeFreezes.get(id);
  if (f) {
    const z = reze.players.byId(id);
    if (z && z.connected) unfreezeZombie(z);
    else activeFreezes.delete(id);
  }
  if (activeBurns.has(id)) {
    activeBurns.delete(id);
    classes.clearModifiers(id, "materia_fire");
  }
  classes.clearModifiers(id, "materia_frost");
  classes.clearModifiers(id, "materia_heal");
}

/** Removes every active effect: walls, vortices, auras, burns, freezes. */
export function clearAllMateriaEffects() {
  for (const w of activeWalls) {
    shatterWall(w);
  }
  activeWalls.length = 0;

  for (const v of activeVortices) {
    for (const id of v.affectedIds) {
      classes.clearModifiers(id, "materia_gravity");
    }
  }
  activeVortices.length = 0;

  activeAuras.length = 0;

  for (const zid of activeBurns.keys()) {
    classes.clearModifiers(zid, "materia_fire");
  }
  activeBurns.clear();

  for (const zid of activeFreezes.keys()) {
    const z = reze.players.byId(zid);
    if (z && z.connected) unfreezeZombie(z);
  }
  activeFreezes.clear();
}

// ============================================================================
// Counters
// ============================================================================

export function getActiveWallCount() {
  return activeWalls.length;
}

export function getActiveEffectCounts() {
  return {
    walls: activeWalls.length,
    vortices: activeVortices.length,
    auras: activeAuras.length,
    burns: activeBurns.size,
    freezes: activeFreezes.size,
  };
}

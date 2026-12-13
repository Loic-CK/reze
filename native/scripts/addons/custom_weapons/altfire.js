/**
 * ReZE Native — Custom Weapon Alt-Fire Registry, Cooldowns & Built-in Abilities
 * (`addons/custom_weapons/altfire.js`)
 */

import * as reze from "reze";
import * as assets from "../../core/assets.js";
import * as core from "../../core/engine.js";
import { getEyePos, toVec3 } from "../../core/utils.js";
import * as admin from "../../modules/admin.js";
import * as classes from "../../modules/classes.js";
import * as combat from "../../modules/combat.js";
import * as zoneEditor from "../../modules/zone_editor.js";
import { burnPlayer } from "../grenades.js";

const SPR_SHOCKWAVE = "sprites/shockwave.spr";
const SPR_LASERBEAM = "sprites/laserbeam.spr";
const SPR_FIRE = "sprites/xfireball3.spr";

const SND_FALLBACK = "buttons/blip1.wav";
const SND_FROST = "debris/bustglass1.wav";
const SND_INCENDIARY = "ambience/flameburst1.wav";
const SND_SHOCKWAVE = "debris/beamstart5.wav";

const MOD_FROST_BURST = "cw_frost_burst";

const FROST_RADIUS = 280;
const FROST_DURATION = 3.5;
const FROST_SLOW_MULT = 0.5;

const INCENDIARY_RADIUS = 260;
const INCENDIARY_DAMAGE = 75;
const INCENDIARY_BURN_SEC = 3.0;
const INCENDIARY_KB_FORCE = 260;

const SHOCKWAVE_RADIUS = 300;
const SHOCKWAVE_FORCE = 650;
const SHOCKWAVE_Z_BOOST = 180;

const altFireHandlers = new Map();
// Map<`${playerId}:${weaponKey}`, number>
const cooldowns = new Map();
// Throttle rapid RMB cooldown chat warnings per player:weaponKey
const lastCooldownNotice = new Map();

let sprShockwave = 0;
let sprLaser = 0;
let sprFire = 0;

/** Precache built-in alt-fire FX sprites and sounds via `core/assets.js`. */
export function precacheAltFireAssets() {
  sprShockwave = assets.precacheModel(SPR_SHOCKWAVE).index || 0;
  sprLaser = assets.precacheModel(SPR_LASERBEAM).index || 0;
  sprFire = assets.precacheModel(SPR_FIRE, SPR_SHOCKWAVE).index || 0;
  assets.precacheSound(SND_FROST, SND_FALLBACK);
  assets.precacheSound(SND_INCENDIARY, SND_FALLBACK);
  assets.precacheSound(SND_SHOCKWAVE, SND_FALLBACK);
}

function getNearbyAliveZombies(origin, radius) {
  const center = toVec3(origin);
  if (!center) return [];
  const hits = [];
  for (const p of reze.players.alive()) {
    if (!p || !p.connected || !p.alive || !core.isZombie(p.id)) continue;
    const pos = toVec3(p.origin);
    if (!pos) continue;
    const dist = Math.hypot(pos.x - center.x, pos.y - center.y, pos.z - center.z);
    if (dist <= radius) {
      hits.push({ player: p, pos, dist });
    }
  }
  return hits;
}

function applyRadialKnockback(victim, attacker, center, targetPos, force, zBoost, weaponId = 0) {
  let dx = targetPos.x - center.x;
  let dy = targetPos.y - center.y;
  let dz = (targetPos.z - center.z) * 0.25;
  if (Math.hypot(dx, dy) < 4) {
    const va = toVec3(attacker.viewAngles) || { x: 0, y: 0, z: 0 };
    const yaw = (va.y * Math.PI) / 180;
    dx = Math.cos(yaw);
    dy = Math.sin(yaw);
    dz = 0.2;
  }
  const dir = { x: dx, y: dy, z: dz };
  const len = Math.hypot(dir.x, dir.y, dir.z) || 1;
  const ndir = { x: dir.x / len, y: dir.y / len, z: dir.z / len };

  // Cancellable pre-hook: frost-frozen zombies (grenades.js) and EZ Compat
  // knockback forwarding can veto or rescale this impulse.
  const kbEv = core.emit("knockback_pre", {
    victimId: victim.id,
    attackerId: attacker.id,
    victim,
    attacker,
    weaponId,
    hitgroup: 0,
    force,
    velocity: { x: ndir.x * force, y: ndir.y * force, z: ndir.z * force + zBoost },
    velocityOverridden: false,
    cancelled: false,
    cancel() {
      this.cancelled = true;
    },
  });
  if (!kbEv || kbEv.cancelled) return;
  const finalForce = Number.isFinite(Number(kbEv.force)) ? Number(kbEv.force) : force;
  if (!(finalForce > 0)) return;

  if (typeof reze.vec?.normalize === "function") {
    combat.applyKnockback(victim.id, attacker.id, finalForce, ndir, zBoost);
    return;
  }
  const delta = {
    x: ndir.x * finalForce,
    y: ndir.y * finalForce,
    z: ndir.z * finalForce + zBoost,
  };
  victim.applyKnockback?.(delta, attacker.id, 900, 420);
}

function frostBurstAbility(ctx) {
  const { player, origin, weapon } = ctx;
  const center = toVec3(origin) || { x: 0, y: 0, z: 0 };
  const eye = getEyePos(player);
  const hits = getNearbyAliveZombies(center, FROST_RADIUS);

  if (sprShockwave > 0) {
    reze.fx?.beamCylinder?.(center, FROST_RADIUS, sprShockwave, {
      lifeTenths: 6,
      width: 22,
      color: { r: 70, g: 195, b: 255 },
      brightness: 230,
    });
  }
  reze.fx?.dlight?.(center, 32, { r: 70, g: 195, b: 255 }, 12, 20);
  reze.sound?.emitAt?.(center, SND_FROST, 0.9, 0.8, 0, 105);

  for (const { player: z, pos } of hits) {
    if (sprLaser > 0) {
      reze.fx?.beamPoints?.(
        eye,
        { x: pos.x, y: pos.y, z: pos.z + 24 },
        sprLaser,
        4,
        8,
        { r: 90, g: 210, b: 255 },
        220,
        4,
        10
      );
    }
    classes.addModifier(
      z.id,
      classes.Stat.SPEED,
      MOD_FROST_BURST,
      classes.ModOp.MUL,
      FROST_SLOW_MULT,
      FROST_DURATION,
      40
    );
    z.resetMaxSpeed?.();

    const vel = toVec3(z.velocity);
    if (vel) {
      if (Array.isArray(z.velocity)) {
        z.setVelocity?.([vel.x * 0.45, vel.y * 0.45, vel.z]);
      } else {
        z.velocity = { x: vel.x * 0.45, y: vel.y * 0.45, z: vel.z };
      }
    }
    if (!z.bot) {
      z.screenFade?.({
        duration: 0.4,
        hold: 1.5,
        flags: 0,
        r: 70,
        g: 195,
        b: 255,
        alpha: 90,
      });
    }
  }

  if (!player.bot) {
    player.chat?.(
      `^4[ReZE]^1 ^3${weapon.name}^1 Frost Burst chilled ^3${hits.length}^1 zombie(s)!`
    );
  }
  return { ok: true, affectedCount: hits.length };
}

function incendiaryBurstAbility(ctx) {
  const { player, origin, weapon } = ctx;
  const center = toVec3(origin) || { x: 0, y: 0, z: 0 };
  const hits = getNearbyAliveZombies(center, INCENDIARY_RADIUS);

  if (sprShockwave > 0) {
    reze.fx?.beamCylinder?.(center, INCENDIARY_RADIUS, sprShockwave, {
      lifeTenths: 5,
      width: 24,
      color: { r: 255, g: 105, b: 25 },
      brightness: 235,
    });
  }
  if (sprFire > 0) {
    reze.fx?.tempSprite?.({ x: center.x, y: center.y, z: center.z + 24 }, sprFire, 20, 210);
  }
  reze.fx?.dlight?.(center, 34, { r: 255, g: 100, b: 20 }, 12, 20);
  reze.sound?.emitAt?.(center, SND_INCENDIARY, 0.9, 0.8, 0, 100);

  for (const { player: z, pos } of hits) {
    // Protected victims (admin god mode / zone editor sessions) are skipped
    // entirely, mirroring the combat damage pipeline.
    if (admin.isGodMode(z.id) || zoneEditor.isEditing(z.id)) continue;

    const dmgEv = core.emit("damage_pre", {
      victimId: z.id,
      attackerId: player.id,
      victim: z,
      attacker: player,
      weaponId: weapon.baseWeaponId || 0,
      damage: INCENDIARY_DAMAGE,
      hitgroup: 0,
      damageBits: 0,
    });
    if (dmgEv && dmgEv.cancelled) continue;
    const damage =
      dmgEv && Number.isFinite(Number(dmgEv.damage))
        ? Math.max(0, Number(dmgEv.damage))
        : INCENDIARY_DAMAGE;

    const prevHp = Number(z.health) || 0;
    const nextHp = prevHp - damage;
    if (nextHp <= 0) {
      // Route the lethal hit through the native damage pipeline so the kill is
      // attributed to the attacker instead of a suicide `kill(false)`.
      if (typeof reze.server?.radiusDamage === "function") {
        reze.server.radiusDamage(z.origin, 0, player.id, damage + 10, 16, 0);
      } else if (typeof z.kill === "function") {
        z.kill(false);
      } else if (typeof z.slay === "function") {
        z.slay();
      } else {
        z.health = 0;
      }
    } else {
      z.health = nextHp;
      const dealt = Math.max(0, Math.min(prevHp, damage));
      if (dealt > 0) {
        core.emit("damage_dealt", {
          victimId: z.id,
          attackerId: player.id,
          victim: z,
          attacker: player,
          weaponId: weapon.baseWeaponId || 0,
          damage: dealt,
          hitgroup: 0,
          damageBits: 0,
        });
      }
    }

    if (z.alive) {
      try {
        burnPlayer(z.id, INCENDIARY_BURN_SEC, player.id);
      } catch (_err) {
        // ignore when grenades addon is absent in isolated unit tests
      }
      applyRadialKnockback(z, player, center, pos, INCENDIARY_KB_FORCE, 40, weapon.baseWeaponId || 0);
    }
    reze.fx?.sparks?.(pos);
  }

  if (!player.bot) {
    player.chat?.(
      `^4[ReZE]^1 ^3${weapon.name}^1 Incendiary Burst scorched ^3${hits.length}^1 zombie(s)!`
    );
  }
  return { ok: true, affectedCount: hits.length };
}

function shockwavePushAbility(ctx) {
  const { player, origin, weapon } = ctx;
  const center = toVec3(origin) || { x: 0, y: 0, z: 0 };
  const hits = getNearbyAliveZombies(center, SHOCKWAVE_RADIUS);

  if (sprShockwave > 0) {
    reze.fx?.beamCylinder?.(center, SHOCKWAVE_RADIUS, sprShockwave, {
      lifeTenths: 5,
      width: 28,
      color: { r: 120, g: 210, b: 255 },
      brightness: 245,
    });
  }
  reze.fx?.dlight?.(center, 34, { r: 120, g: 210, b: 255 }, 10, 20);
  reze.sound?.emitAt?.(center, SND_SHOCKWAVE, 0.9, 0.8, 0, 110);

  for (const { player: z, pos, dist } of hits) {
    const falloff = 1.0 - 0.35 * Math.min(1.0, Math.max(0.0, dist / SHOCKWAVE_RADIUS));
    applyRadialKnockback(z, player, center, pos, SHOCKWAVE_FORCE * falloff, SHOCKWAVE_Z_BOOST, weapon.baseWeaponId || 0);
    if (!z.bot) {
      z.screenShake?.({ amplitude: 6, duration: 0.4, frequency: 35 });
    }
  }

  if (!player.bot) {
    player.chat?.(
      `^4[ReZE]^1 ^3${weapon.name}^1 Shockwave pushed ^3${hits.length}^1 zombie(s)!`
    );
  }
  return { ok: true, affectedCount: hits.length };
}

/** Register a custom alt-fire ability handler; returns an unregister callback. */
export function registerAltFire(name, fn) {
  const key = String(name || "").trim().toLowerCase();
  if (!key) throw new TypeError("registerAltFire(name, fn) requires a non-empty name");
  if (typeof fn !== "function") {
    throw new TypeError(`registerAltFire('${key}', fn) requires a function`);
  }
  altFireHandlers.set(key, fn);
  return () => {
    if (altFireHandlers.get(key) === fn) {
      altFireHandlers.delete(key);
    }
  };
}

/** Register the three built-in alt-fire abilities if not already overridden. */
export function registerBuiltInAltFires() {
  if (!altFireHandlers.has("frost_burst")) {
    altFireHandlers.set("frost_burst", frostBurstAbility);
  }
  if (!altFireHandlers.has("incendiary_burst")) {
    altFireHandlers.set("incendiary_burst", incendiaryBurstAbility);
  }
  if (!altFireHandlers.has("shockwave_push")) {
    altFireHandlers.set("shockwave_push", shockwavePushAbility);
  }
}

/** Return sorted names of all registered alt-fire handlers. */
export function getAltFireKeys() {
  return [...altFireHandlers.keys()].sort();
}

/** Return remaining alt-fire cooldown in seconds for `(playerId, weaponKey)`. */
export function getAltFireCooldownLeft(playerId, weaponKey) {
  const key = `${Number(playerId)}:${String(weaponKey || "").trim().toLowerCase()}`;
  const until = cooldowns.get(key);
  const now = Number(reze.server?.gameTime) || 0;
  return until !== undefined && until > now ? until - now : 0;
}

/**
 * Trigger a custom weapon's registered alt-fire handler if off cooldown.
 * Returns `{ ok, reason?, cooldownLeft?, result? }`.
 */
export function triggerAltFire(player, weapon, ev = null) {
  if (!player || !weapon || !weapon.altFire) {
    return { ok: false, reason: "no_ability" };
  }
  const handler = altFireHandlers.get(weapon.altFire);
  if (typeof handler !== "function") {
    return { ok: false, reason: "unknown_ability" };
  }

  const cdKey = `${player.id}:${weapon.key}`;
  const now = Number(reze.server?.gameTime) || 0;
  const until = cooldowns.get(cdKey);
  if (until !== undefined && until > now) {
    const left = until - now;
    const lastNotice = lastCooldownNotice.get(cdKey);
    if (!player.bot && (lastNotice === undefined || now - lastNotice >= 1.0)) {
      lastCooldownNotice.set(cdKey, now);
      player.chat?.(
        `^4[ReZE]^1 ^3${weapon.name}^1 alt-fire on cooldown (^3${Math.ceil(left)}s^1 remaining).`
      );
    }
    return { ok: false, reason: "cooldown", cooldownLeft: left };
  }

  const origin = toVec3(player.origin) || { x: 0, y: 0, z: 0 };
  const result = handler({
    player,
    playerId: player.id,
    weapon,
    weaponKey: weapon.key,
    weaponId: ev?.weaponId ?? weapon.baseWeaponId,
    weaponEnt: ev?.weaponEnt ?? 0,
    origin,
    reze,
    core,
    classes,
    combat,
    event: ev,
  });

  if (result === false || (result && typeof result === "object" && result.ok === false)) {
    return { ok: false, reason: result?.reason || "aborted", result };
  }

  if (weapon.altCooldown > 0) {
    cooldowns.set(cdKey, now + weapon.altCooldown);
  }
  core.emit("custom_weapon_alt_fire", {
    playerId: player.id,
    weaponKey: weapon.key,
    altFire: weapon.altFire,
    result,
  });
  return { ok: true, result };
}

/** Clear all alt-fire cooldowns for `playerId`. */
export function clearPlayerAltFireCooldowns(playerId) {
  const prefix = `${Number(playerId)}:`;
  for (const key of [...cooldowns.keys()]) {
    if (key.startsWith(prefix)) cooldowns.delete(key);
  }
  for (const key of [...lastCooldownNotice.keys()]) {
    if (key.startsWith(prefix)) lastCooldownNotice.delete(key);
  }
}

/** Clear all alt-fire cooldowns across all players. */
export function clearAllAltFireCooldowns() {
  cooldowns.clear();
  lastCooldownNotice.clear();
}

/** Snapshot active alt-fire cooldowns for `reze_js_reload`. */
export function snapshotAltFireCooldowns() {
  return [...cooldowns.entries()];
}

/** Restore active alt-fire cooldowns after `reze_js_reload`. */
export function restoreAltFireCooldowns(entries) {
  cooldowns.clear();
  if (!Array.isArray(entries)) return;
  for (const entry of entries) {
    if (!Array.isArray(entry) || entry.length !== 2) continue;
    const key = String(entry[0] || "");
    const until = Number(entry[1]);
    if (key && Number.isFinite(until)) {
      cooldowns.set(key, until);
    }
  }
}

/** Reset alt-fire state (used during lifecycle cleanup/tests). */
export function resetAltFireState() {
  altFireHandlers.clear();
  cooldowns.clear();
  lastCooldownNotice.clear();
  sprShockwave = 0;
  sprLaser = 0;
  sprFire = 0;
}

registerBuiltInAltFires();

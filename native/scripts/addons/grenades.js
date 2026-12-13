/**
 * ReZE Native — Custom Grenades Addon (`addons/grenades.js`)
 *
 * Native implementation:
 * - Napalm (HE): AoE burn DoT (1Hz tick) + slow modifier + fire FX
 * - Frost (Flash): AoE freeze (`OVERRIDE` speed 0) + blue ScreenFade + shockwave ring
 * - Flare (Smoke): persistent dynamic light entity (`reze.fx.dlight`)
 * - Infection Bomb (HE, Zombie shop item): AoE infection blast
 * - Jump Bomb (Smoke, impact-detonate): launches nearby zombies upward & outward;
 *   granted free 1x on infection when `grenades.zombie_free_jumpbomb: true` + Zombie shop item `/jb`
 */

import * as reze from "reze";
import * as cfg from "../core/config.js";
import * as core from "../core/engine.js";
import {
  CSW_FLASHBANG,
  CSW_HEGRENADE,
  CSW_SMOKEGRENADE,
  FL_FROZEN,
  RENDER_FX_GLOWSHELL,
  RENDER_NORMAL,
} from "../core/constants.js";
import * as classes from "../modules/classes.js";
import * as combat from "../modules/combat.js";
import * as hud from "../modules/hud.js";
import * as shop from "../modules/shop.js";

const MOD_NAPALM = "napalm_burn";
const MOD_FROST = "frost_nade";
const DMG_BURN = 1 << 3;

let initialized = false;
let sprShockwave = 0;
let sprExplosion = 0;
let sprFire = 0;

const SND_NAPALM = "ambience/flameburst1.wav";
const SND_FROST = "debris/bustglass1.wav";
const SND_INFECT = "debris/beamstart5.wav";
const SND_FLARE = "buttons/blip1.wav";

let gcfg = {
  giveOnSpawn: false,
  zombieFreeJumpBomb: true,
  napalmRadius: 240.0,
  napalmDuration: 5.0,
  napalmDps: 20.0,
  napalmSlowMul: 0.8,
  frostRadius: 240.0,
  frostDuration: 3.0,
  frostSpeed: 0.0,
  flareDuration: 30.0,
  flareRadius: 42,
  infectRadius: 220.0,
  jumpBombRadius: 240.0,
  jumpBombUpVel: 410.0,
  jumpBombPushVel: 480.0,
  kbMaxVelocity: 900.0,
  kbMaxZVel: 420.0,
};

// Burn & Frost per-player status
const burnTicksLeft = new Int32Array(33);
const burnAttacker = new Int32Array(33);
const playerFrozen = new Uint8Array(33);
let frozenCount = 0; // currently frozen players (O(1) tick_10hz gate)

// Sets/clears the frozen flag while keeping frozenCount in sync — every
// playerFrozen write site goes through here.
function setFrozen(id, on) {
  if (id < 1 || id > 32) return;
  const was = playerFrozen[id] !== 0;
  const is = on !== 0;
  if (was === is) return;
  playerFrozen[id] = is ? 1 : 0;
  frozenCount += is ? 1 : -1;
}

// Active flares: { origin, expireAt }
const activeFlares = [];

function getStat(name) {
  const map = classes.Stat || {};
  return map[name.toUpperCase()] ?? name;
}

function getOp(name) {
  const map = classes.ModOp || {};
  return map[name.toUpperCase()] ?? name;
}

function loadGrenadeConfig() {
  gcfg.giveOnSpawn = Boolean(cfg.get("grenades.give_on_spawn", false));
  gcfg.zombieFreeJumpBomb = Boolean(
    cfg.get("grenades.zombie_free_jumpbomb", cfg.get("combat.grenades.zombie_free_jumpbomb", true))
  );
  gcfg.napalmRadius = Number(cfg.get("grenades.napalm.radius", 240.0));
  gcfg.napalmDuration = Number(cfg.get("grenades.napalm.duration", 5.0));
  gcfg.napalmDps = Number(cfg.get("grenades.napalm.dps", 20.0));
  gcfg.napalmSlowMul = Number(cfg.get("grenades.napalm.slow_mul", 0.8));
  gcfg.frostRadius = Number(cfg.get("grenades.frost.radius", 240.0));
  gcfg.frostDuration = Number(cfg.get("grenades.frost.duration", 3.0));
  gcfg.frostSpeed = Number(cfg.get("grenades.frost.speed", 0.0));
  gcfg.flareDuration = Number(cfg.get("grenades.flare.duration", 30.0));
  gcfg.flareRadius = Math.max(10, Math.min(80, Number(cfg.get("grenades.flare.radius", 42))));
  gcfg.infectRadius = Number(cfg.get("grenades.infect_bomb.radius", 220.0));
  gcfg.jumpBombRadius = Number(cfg.get("grenades.jumpbomb.radius", 240.0));
  gcfg.jumpBombUpVel = Number(cfg.get("grenades.jumpbomb.up_vel", 410.0));
  gcfg.jumpBombPushVel = Number(cfg.get("grenades.jumpbomb.push_vel", 480.0));
  // Same knockback caps as modules/combat.js (used when pushing via applyKnockback)
  gcfg.kbMaxVelocity = Math.max(100.0, Number(cfg.get("combat.knockback.max_velocity", 900.0)) || 900.0);
  gcfg.kbMaxZVel = Math.max(100.0, Number(cfg.get("combat.knockback.max_z_velocity", 420.0)) || 420.0);
}

function precacheAssets() {
  sprShockwave = reze.server.precacheModel("sprites/shockwave.spr");
  sprExplosion = reze.server.precacheModel("sprites/xfireball3.spr");
  sprFire = reze.server.precacheModel("sprites/fire.spr");

  reze.server.precacheSound(SND_NAPALM);
  reze.server.precacheSound(SND_FROST);
  reze.server.precacheSound(SND_INFECT);
  reze.server.precacheSound(SND_FLARE);
}

/** Return whether a valid slot is currently tracked as frost-frozen. */
export function isFrozen(id) {
  return Boolean(id >= 1 && id <= 32 && playerFrozen[id]);
}

/** Return whether a valid slot has remaining napalm burn ticks. */
export function isBurning(id) {
  return Boolean(id >= 1 && id <= 32 && burnTicksLeft[id] > 0);
}

/**
 * Freeze an alive player for an explicit duration or the configured frost
 * duration. The cancellable pre-hook may veto; applying twice is rejected.
 * @returns Whether movement, rendering, and freeze state were applied.
 */
export function freezePlayer(id, durationSec = 0) {
  if (id < 1 || id > 32) return false;
  const p = reze.players.byId(id);
  if (!p || !p.alive) return false;
  if (playerFrozen[id]) return false;

  const pre = core.emit("frost_freeze_pre", {
    id,
    cancelled: false,
    cancel() {
      this.cancelled = true;
    },
  });
  if (pre && pre.cancelled) return false;

  const dur = durationSec > 0 ? Math.max(0.1, Number(durationSec)) : gcfg.frostDuration;
  setFrozen(id, 1);
  p.flags = p.flags | FL_FROZEN;
  const speedOverride = gcfg.frostSpeed <= 1.0 ? 1.0 : gcfg.frostSpeed;
  classes.addModifier(id, getStat("speed"), MOD_FROST, getOp("override"), speedOverride, dur, 100);
  const vel = p.velocity;
  p.velocity = { x: vel.x * 0.1, y: vel.y * 0.1, z: vel.z };
  p.setRendering(RENDER_FX_GLOWSHELL, { r: 60, g: 190, b: 255 }, RENDER_NORMAL, 24);
  if (!p.bot) {
    p.screenFade({ duration: 0.5, hold: dur, flags: 0, r: 40, g: 160, b: 255, alpha: 110 });
  }
  return true;
}

/**
 * End an active frost freeze after the cancellable pre-hook. Optionally reset
 * rendering while preserving the first-zombie freeze flag owned by core.
 * @returns Whether the player was unfrozen.
 */
export function unfreezePlayer(id, resetVisual = true) {
  if (id < 1 || id > 32 || !playerFrozen[id]) return false;
  const pre = core.emit("frost_freeze_end_pre", {
    id,
    cancelled: false,
    cancel() {
      this.cancelled = true;
    },
  });
  if (pre && pre.cancelled) return false;
  setFrozen(id, 0);
  classes.removeModifier(id, getStat("speed"), MOD_FROST);
  const p = reze.players.byId(id);
  if (p && p.connected) {
    if (!core.isFirstZombieFrozen(id)) {
      p.flags = p.flags & ~FL_FROZEN;
    }
    p.resetMaxSpeed();
    if (resetVisual) {
      p.setRendering(0, { r: 255, g: 255, b: 255 }, RENDER_NORMAL, 255);
    }
  }
  return true;
}

/**
 * Start or refresh napalm burn damage and a speed modifier on an alive player.
 * The cancellable pre-hook may veto; `attackerId` receives damage attribution.
 * @returns Whether burning was applied.
 */
export function burnPlayer(id, durationSec = 0, attackerId = 0) {
  if (id < 1 || id > 32) return false;
  const p = reze.players.byId(id);
  if (!p || !p.alive) return false;

  const pre = core.emit("fire_burn_pre", {
    id,
    cancelled: false,
    cancel() {
      this.cancelled = true;
    },
  });
  if (pre && pre.cancelled) return false;

  const dur = durationSec > 0 ? Math.max(0.1, Number(durationSec)) : gcfg.napalmDuration;
  burnTicksLeft[id] = Math.max(1, Math.round(dur));
  burnAttacker[id] = attackerId || 0;
  classes.addModifier(id, getStat("speed"), MOD_NAPALM, getOp("mul"), gcfg.napalmSlowMul, dur, 5);
  if (!p.bot) {
    p.screenFade({ duration: 0.4, hold: 0.2, flags: 0, r: 255, g: 80, b: 10, alpha: 90 });
  }
  return true;
}

/**
 * End an active burn after its cancellable pre-hook and remove the slow modifier.
 * @returns Whether the player was burning and the action was accepted.
 */
export function extinguishPlayer(id) {
  if (id < 1 || id > 32 || burnTicksLeft[id] <= 0) return false;
  const pre = core.emit("fire_burn_end_pre", {
    id,
    cancelled: false,
    cancel() {
      this.cancelled = true;
    },
  });
  if (pre && pre.cancelled) return false;
  burnTicksLeft[id] = 0;
  burnAttacker[id] = 0;
  classes.removeModifier(id, getStat("speed"), MOD_NAPALM);
  return true;
}

function clearPlayerStatus(id, resetVisual) {
  burnTicksLeft[id] = 0;
  burnAttacker[id] = 0;

  if (playerFrozen[id]) {
    setFrozen(id, 0);
    classes.removeModifier(id, getStat("speed"), MOD_FROST);
    const p = reze.players.byId(id);
    if (p && p.connected) {
      if (!core.isFirstZombieFrozen(id)) {
        p.flags = p.flags & ~FL_FROZEN;
      }
      p.resetMaxSpeed();
      if (resetVisual) {
        p.setRendering(0, { r: 255, g: 255, b: 255 }, RENDER_NORMAL, 255);
      }
    }
  }
  classes.removeModifier(id, getStat("speed"), MOD_NAPALM);
}

function bindHumanSlots(id) {
  combat.setPlayerGrenade(id, reze.GrenadeSlot.HE, "napalm");
  combat.setPlayerGrenade(id, reze.GrenadeSlot.Flash, "frost");
  combat.setPlayerGrenade(id, reze.GrenadeSlot.Smoke, "flare");
}

function grantZombieJumpBomb(id, notify = true) {
  const p = reze.players.byId(id);
  if (!p || !p.alive || !core.isZombie(id)) return false;

  combat.setPlayerGrenade(id, reze.GrenadeSlot.Smoke, "jumpbomb");
  p.giveItem("weapon_smokegrenade", reze.GiveType.Append);
  const smokeId = reze.entities.getWeaponIdByName("weapon_smokegrenade") || CSW_SMOKEGRENADE;
  const cur = p.getBpAmmo(smokeId);
  p.setBpAmmo(smokeId, Math.max(1, cur));
  if (notify && !p.bot) {
    p.chat("^4[ReZE]^1 You received a ^3Jump Bomb^1 (Smoke slot) — throw at your feet to launch!");
  }
  return true;
}

function detonateNapalm(ownerId, origin) {
  let affected = 0;
  if (sprShockwave > 0) {
    reze.fx.beamCylinder(origin, gcfg.napalmRadius, sprShockwave, {
      lifeTenths: 5,
      width: 22,
      color: { r: 255, g: 95, b: 15 },
      brightness: 220,
    });
  }
  if (sprExplosion > 0) {
    reze.fx.tempSprite({ x: origin.x, y: origin.y, z: origin.z + 24 }, sprExplosion, 22, 210);
  }
  reze.fx.dlight(origin, 28, { r: 255, g: 100, b: 20 }, 12, 20);
  reze.sound.emitAt(origin, SND_NAPALM, 0.9, 0.8, 0, 100);

  for (const p of reze.players.alive()) {
    if (!core.isZombie(p.id)) continue;
    const dist = reze.vec.distance(origin, p.origin);
    if (dist > gcfg.napalmRadius) continue;

    if (burnPlayer(p.id, gcfg.napalmDuration, ownerId)) {
      affected += 1;
    }
  }
  return affected;
}

function detonateFrost(origin) {
  let affected = 0;
  if (sprShockwave > 0) {
    reze.fx.beamCylinder(origin, gcfg.frostRadius, sprShockwave, {
      lifeTenths: 5,
      width: 24,
      color: { r: 60, g: 185, b: 255 },
      brightness: 230,
    });
  }
  reze.fx.dlight(origin, 30, { r: 70, g: 190, b: 255 }, 12, 20);
  reze.sound.emitAt(origin, SND_FROST, 0.9, 0.8, 0, 100);

  for (const p of reze.players.alive()) {
    if (!core.isZombie(p.id)) continue;
    const dist = reze.vec.distance(origin, p.origin);
    if (dist > gcfg.frostRadius) continue;

    if (freezePlayer(p.id, gcfg.frostDuration)) {
      affected += 1;
    }
  }
  return affected;
}

function detonateFlare(origin) {
  reze.sound.emitAt(origin, SND_FLARE, 0.8, 0.8, 0, 110);
  reze.fx.dlight(origin, gcfg.flareRadius, { r: 210, g: 245, b: 255 }, 14, 5);
  activeFlares.push({
    origin: { x: origin.x, y: origin.y, z: origin.z + 12 },
    expireAt: reze.server.gameTime + gcfg.flareDuration,
  });
}

function detonateInfectBomb(ownerId, origin) {
  if (sprShockwave > 0) {
    reze.fx.beamCylinder(origin, gcfg.infectRadius, sprShockwave, {
      lifeTenths: 5,
      width: 24,
      color: { r: 45, g: 255, b: 45 },
      brightness: 230,
    });
  }
  reze.fx.dlight(origin, 28, { r: 40, g: 255, b: 40 }, 12, 20);
  reze.sound.emitAt(origin, SND_INFECT, 0.9, 0.8, 0, 100);

  let infected = 0;
  for (const p of reze.players.alive()) {
    if (!core.isHuman(p.id)) continue;
    // AMXX skips grace-protected humans (reze_addon_grenades.sma:700-703)
    if (combat.hasGrace(p.id)) continue;
    const dist = reze.vec.distance(origin, p.origin);
    if (dist > gcfg.infectRadius) continue;

    if (core.infect(p.id, ownerId, core.InfectReason.GRENADE, false, false)) {
      infected += 1;
    }
  }

  // AMXX attacker chat "infected N human(s)" (reze_addon_grenades.sma:713-716)
  if (infected > 0 && ownerId > 0) {
    const atk = reze.players.byId(ownerId);
    if (atk && atk.connected && !atk.bot) {
      atk.chat(`^4[ReZE]^1 Your Infection Bomb infected ^3${infected}^1 human(s)!`);
    }
  }
}

function detonateJumpBomb(ownerId, origin) {
  if (sprShockwave > 0) {
    reze.fx.beamCylinder(origin, gcfg.jumpBombRadius, sprShockwave, {
      lifeTenths: 4,
      width: 22,
      color: { r: 40, g: 255, b: 190 },
      brightness: 235,
    });
  }
  reze.fx.dlight(origin, 26, { r: 40, g: 255, b: 190 }, 10, 20);
  reze.sound.emitAt(origin, SND_INFECT, 0.9, 0.8, 0, 130);

  for (const p of reze.players.alive()) {
    if (!core.isZombie(p.id)) continue;
    // AMXX skips FL_FROZEN zombies (reze_addon_grenades.sma:740-743); the frost
    // freeze sets FL_FROZEN on Player.flags, and playerFrozen is checked too.
    if (playerFrozen[p.id] || (p.flags & FL_FROZEN) !== 0) continue;

    const pos = p.origin;
    const dist = reze.vec.distance(origin, pos);
    if (dist > gcfg.jumpBombRadius) continue;

    let dir = { x: pos.x - origin.x, y: pos.y - origin.y, z: 0 };
    const horizLen = reze.vec.length2D(dir);

    if (horizLen < 12.0) {
      // Thrown directly at feet: push along the player's horizontal look direction (AMXX :756-763)
      const yawRad = (p.viewAngles.y * Math.PI) / 180.0;
      dir = { x: Math.cos(yawRad), y: Math.sin(yawRad), z: 0 };
    } else {
      dir = { x: dir.x / horizLen, y: dir.y / horizLen, z: 0 };
    }

    // AMXX falloff: 1 - 0.30 * clamp(d/r, 0, 1)  => min 0.70 (reze_addon_grenades.sma:766-767)
    const falloff = 1.0 - 0.3 * Math.min(1.0, Math.max(0.0, dist / gcfg.jumpBombRadius));
    const boost = gcfg.jumpBombPushVel * falloff;

    const vel = p.velocity;
    let nx = vel.x + dir.x * boost;
    let ny = vel.y + dir.y * boost;
    // Clamp horizontal speed to 680 to prevent wall clipping (AMXX :769-775)
    const newHoriz = Math.hypot(nx, ny);
    if (newHoriz > 680.0) {
      nx = (nx / newHoriz) * 680.0;
      ny = (ny / newHoriz) * 680.0;
    }
    const targetZ = Math.max(vel.z, 0.0) + gcfg.jumpBombUpVel * falloff;

    // Push through the native knockback path (same call convention as
    // modules/combat.js applyKnockback): bot AI respects applyKnockback, while a
    // raw `p.velocity = ...` assignment is overwritten on the next bot frame.
    const delta = { x: nx - vel.x, y: ny - vel.y, z: targetZ - vel.z };
    p.applyKnockback(delta, ownerId || 0, gcfg.kbMaxVelocity, Math.max(gcfg.kbMaxZVel, gcfg.jumpBombUpVel));
  }
}

function registerGrenadesAndShop() {
  combat.registerGrenade({
    key: "napalm",
    name: "Napalm Grenade",
    slot: reze.GrenadeSlot.HE,
    trailRgb: { r: 255, g: 90, b: 0 },
    glowRgb: { r: 255, g: 80, b: 0 },
    fuseTime: -1,
    detonateOnImpact: false,
    onExplode: (ev) => {
      const ownerId = ev.owner ? ev.owner.id : 0;
      const affectedCount = detonateNapalm(ownerId, ev.origin);
      core.emit("grenade_effect", { ownerId, grenadeEnt: ev.entId, affectedCount });
      core.emit("grenade_exploded", { entId: ev.entId, nadeType: 1, origin: ev.origin });
      ev.cancel();
    },
  });

  combat.registerGrenade({
    key: "frost",
    name: "Frost Grenade",
    slot: reze.GrenadeSlot.Flash,
    trailRgb: { r: 60, g: 180, b: 255 },
    glowRgb: { r: 60, g: 180, b: 255 },
    fuseTime: -1,
    detonateOnImpact: false,
    onExplode: (ev) => {
      const affectedCount = detonateFrost(ev.origin);
      core.emit("grenade_effect", { ownerId: ev.owner ? ev.owner.id : 0, grenadeEnt: ev.entId, affectedCount });
      core.emit("grenade_exploded", { entId: ev.entId, nadeType: 0, origin: ev.origin });
      ev.cancel();
    },
  });

  combat.registerGrenade({
    key: "flare",
    name: "Flare Light",
    slot: reze.GrenadeSlot.Smoke,
    trailRgb: { r: 200, g: 255, b: 255 },
    glowRgb: { r: 200, g: 255, b: 255 },
    fuseTime: 1.5,
    detonateOnImpact: true,
    onExplode: (ev) => {
      detonateFlare(ev.origin);
      core.emit("grenade_exploded", { entId: ev.entId, nadeType: 2, origin: ev.origin });
      ev.cancel();
    },
  });

  combat.registerGrenade({
    key: "infect_bomb",
    name: "Infection Bomb",
    slot: reze.GrenadeSlot.HE,
    trailRgb: { r: 40, g: 255, b: 40 },
    glowRgb: { r: 40, g: 255, b: 40 },
    fuseTime: -1,
    detonateOnImpact: false,
    onExplode: (ev) => {
      detonateInfectBomb(ev.owner ? ev.owner.id : 0, ev.origin);
      ev.cancel();
    },
  });

  combat.registerGrenade({
    key: "jumpbomb",
    name: "Jump Bomb",
    slot: reze.GrenadeSlot.Smoke,
    trailRgb: { r: 40, g: 255, b: 190 },
    glowRgb: { r: 40, g: 255, b: 190 },
    fuseTime: 1.5,
    detonateOnImpact: true,
    onExplode: (ev) => {
      detonateJumpBomb(ev.owner ? ev.owner.id : 0, ev.origin);
      ev.cancel();
    },
  });

  // Shop items
  shop.registerItem({
    key: "jump_bomb",
    name: "Jump Bomb",
    desc: "Impact impulse grenade that launches zombies!",
    cost: 10,
    team: "zombie",
    category: "weapon",
    cooldown: 8.0,
    limitPerRound: 3,
    aliases: ["jb", "jumpbomb"],
    onBuy: (id) => {
      grantZombieJumpBomb(id, false);
      const p = reze.players.byId(id);
      if (p) p.chat("^4[ReZE]^1 Purchased ^3Jump Bomb^1 (Smoke slot)!");
    },
  });

  shop.registerItem({
    key: "infect_bomb",
    name: "Infection Bomb",
    desc: "Infects all humans in blast radius",
    cost: 30,
    team: "zombie",
    category: "weapon",
    cooldown: 25.0,
    limitPerRound: 1,
    limitGlobalRound: 3,
    onBuy: (id) => {
      const p = reze.players.byId(id);
      if (!p || !p.alive) return;
      combat.giveGrenade(id, "infect_bomb", 1);
      p.chat("^4[ReZE]^1 You received an ^3Infection Bomb^1! Throw it at humans.");
    },
  });

  // AMXX human shop grenades (reze_addon_grenades.sma:200-216, 360-372)
  shop.registerItem({
    key: "napalm_grenade",
    name: "Napalm Grenade",
    desc: "Ignites & slows zombies on detonation",
    cost: 10,
    team: "human",
    category: "weapon",
    cooldown: 10.0,
    limitPerRound: 3,
    aliases: ["napalm"],
    onBuy: (id) => {
      combat.giveGrenade(id, "napalm", 1);
      const p = reze.players.byId(id);
      if (p) p.chat("^4[ReZE]^1 You received a ^4Napalm Grenade^1!");
    },
  });

  shop.registerItem({
    key: "frost_grenade",
    name: "Frost Grenade",
    desc: "Freezes zombies in an icy blast",
    cost: 12,
    team: "human",
    category: "weapon",
    cooldown: 10.0,
    limitPerRound: 3,
    aliases: ["frost"],
    onBuy: (id) => {
      combat.giveGrenade(id, "frost", 1);
      const p = reze.players.byId(id);
      if (p) p.chat("^4[ReZE]^1 You received a ^3Frost Grenade^1!");
    },
  });
}

/**
 * Precache grenade assets, register grenade/shop bindings, and install status,
 * movement, lifecycle, and damage-tick handlers. Repeated calls are no-ops.
 */
export function initGrenades() {
  if (initialized) return;
  initialized = true;

  precacheAssets();
  loadGrenadeConfig();
  registerGrenadesAndShop();

  hud.registerStatusEffectProvider((id) => ({
    burning: isBurning(id),
    frozen: isFrozen(id),
  }));

  cfg.onReload(loadGrenadeConfig);
  reze.on("map_start", () => {
    precacheAssets();
    activeFlares.length = 0;
  });

  reze.on("player_disconnect", (ev) => {
    const id = Number(ev.playerId) || 0;
    clearPlayerStatus(id, false);
    // Clear burn-kill credit rows so a new player reusing this slot cannot
    // inherit attribution for burns the departed player applied.
    if (id >= 1 && id <= 32) {
      for (let i = 1; i <= 32; i++) {
        if (burnAttacker[i] === id) burnAttacker[i] = 0;
      }
    }
  });

  // Frozen zombies cannot jump and are held at maxSpeed 1 while the frost lasts
  // (legacy FL_FROZEN behavior; FL_FROZEN is set on Player.flags while frozen, and
  // the rest is enforced via the speed override modifier + these two hooks).
  reze.on("player_jump_pre", (ev) => {
    if (ev.player && playerFrozen[ev.player.id]) {
      ev.cancel();
    }
  });

  reze.on("player_reset_maxspeed", (ev) => {
    if (ev.player && playerFrozen[ev.player.id]) {
      ev.maxSpeed = 1.0;
    }
  });

  // Frozen zombies take no knockback: the maxSpeed=1 override cannot stop
  // velocity-based sliding, so cancel the damage impulse outright and scrub
  // the horizontal velocity it would have added. Unfrozen victims are untouched.
  reze.on("player_take_damage_impulse", (ev) => {
    if (!ev.victim || !playerFrozen[ev.victim.id]) return;
    ev.cancel();
    const vel = ev.victim.velocity;
    ev.victim.velocity = { x: 0, y: 0, z: vel.z };
  });

  // Knockback: cancel the impulse outright while frost-frozen
  core.on("knockback_pre", (ev) => {
    const vid = ev.victimId ?? (ev.victim ? ev.victim.id : 0);
    if (vid >= 1 && vid <= 32 && playerFrozen[vid]) {
      ev.cancel();
    }
  });

  // Belt-and-braces: keep zeroing horizontal velocity while frozen (10Hz)
  core.on("tick_10hz", () => {
    // O(1) idle: nothing frozen — skip the 32-slot scan (active flares are
    // refreshed in the 1Hz tick, not here)
    if (frozenCount <= 0) return;
    for (let id = 1; id <= 32; id++) {
      if (!playerFrozen[id]) continue;
      const p = reze.players.byId(id);
      if (!p || !p.alive) continue;
      const vel = p.velocity;
      if (vel.x !== 0 || vel.y !== 0) {
        p.velocity = { x: 0, y: 0, z: vel.z };
      }
    }
  });

  core.on("round_start", () => {
    for (let id = 1; id <= 32; id++) clearPlayerStatus(id, true);
    activeFlares.length = 0;
  });

  core.on("player_killed_post", (ev) => clearPlayerStatus(ev.victim, true));

  core.on("player_spawn_post", (ev) => {
    clearPlayerStatus(ev.id, true);
    if (ev.team === core.Team.HUMAN) {
      bindHumanSlots(ev.id);
      if (gcfg.giveOnSpawn) {
        const p = ev.player;
        const heId = reze.entities.getWeaponIdByName("weapon_hegrenade") || CSW_HEGRENADE;
        const flId = reze.entities.getWeaponIdByName("weapon_flashbang") || CSW_FLASHBANG;
        p.giveItem("weapon_hegrenade", reze.GiveType.Append);
        p.setBpAmmo(heId, 1);
        p.giveItem("weapon_flashbang", reze.GiveType.Append);
        p.setBpAmmo(flId, 1);
      }
    } else if (ev.team === core.Team.ZOMBIE && gcfg.zombieFreeJumpBomb) {
      grantZombieJumpBomb(ev.id, false);
    }
  });

  core.on("humanize_post", (ev) => {
    clearPlayerStatus(ev.id, true);
    bindHumanSlots(ev.id);
  });

  core.on("infect_post", (ev) => {
    clearPlayerStatus(ev.victim, true);
    if (gcfg.zombieFreeJumpBomb) {
      grantZombieJumpBomb(ev.victim, true);
    }
  });

  core.on("modifier_expired", (ev) => {
    if (ev.sourceKey === MOD_FROST && playerFrozen[ev.id]) {
      if (unfreezePlayer(ev.id, true)) {
        const p = reze.players.byId(ev.id);
        if (p && p.connected) {
          // AMXX plays the frost shatter sound on unfreeze (reze_addon_grenades.sma:345-360)
          reze.sound.emit(p.id, 0, 3, SND_FROST, 0.9, 0.8, 0, 100);
        }
      }
    }
  });

  // 1Hz Burn DoT + Flare illumination refresh
  core.on("tick_1hz", (ev) => {
    const now = ev.gameTime ?? reze.server.gameTime;

    for (let id = 1; id <= 32; id++) {
      if (burnTicksLeft[id] <= 0) continue;
      const p = reze.players.byId(id);
      if (!p || !p.alive || !core.isZombie(id)) {
        burnTicksLeft[id] = 0;
        continue;
      }

      burnTicksLeft[id] -= 1;
      if (burnTicksLeft[id] <= 0) {
        const endPre = core.emit("fire_burn_end_pre", {
          id,
          cancelled: false,
          cancel() {
            this.cancelled = true;
          },
        });
        if (endPre && endPre.cancelled) {
          burnTicksLeft[id] = 1;
        } else {
          classes.removeModifier(id, getStat("speed"), MOD_NAPALM);
        }
      }
      const newHp = p.health - gcfg.napalmDps;
      if (newHp > 1.0) {
        p.health = newHp;
      } else {
        reze.server.radiusDamage(p.origin, 0, burnAttacker[id], gcfg.napalmDps + 10, 16, DMG_BURN);
      }
      if (sprFire > 0) {
        const pos = p.origin;
        reze.fx.tempSprite({ x: pos.x, y: pos.y, z: pos.z + 18 }, sprFire, 8, 190);
      }
    }

    for (let i = activeFlares.length - 1; i >= 0; i--) {
      if (now >= activeFlares[i].expireAt) {
        activeFlares.splice(i, 1);
      } else {
        reze.fx.dlight(activeFlares[i].origin, gcfg.flareRadius, { r: 210, g: 245, b: 255 }, 14, 5);
      }
    }
  });
}

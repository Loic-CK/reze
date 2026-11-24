/**
 * ReZE Native v2 — Extra Items & Active Skills Addon (`addons/items.js`)
 *
 * 100% parity with `legacy/amxx/addons/reze_addon_items.sma`:
 * - 5 Human Extra Items: `anti_armor` (/armor), `adrenaline` (/adren), `nade_pack` (/nades),
 *   `kb_boost` (/power), `low_grav` (/grav)
 * - 2 Zombie Extra Items: `madness` (/madness, red glow auto-cleared on expire), `hp_surge` (/heal +4000 HP)
 * - 2 Zombie Active Skills: `zm_leap` (/leap, 0 AP, 12s CD, blocked while FL_FROZEN),
 *   `zm_esp` (/esp, Stalker-only ESP sense HUD radar, 0 AP, 20s CD).
 *   Both fire on the gun-drop key (G -> "drop" command) via pickDropSkill()
 *   (class skill first, then leap); zombies' knife drop is cancelled, humans unaffected.
 * - `ClearPlayerEffects` on round_start / spawn / infect / humanize / kill / disconnect
 */

import * as reze from "reze";
import * as core from "../core/engine.js";
import * as classes from "../modules/classes.js";
import * as combat from "../modules/combat.js";
import * as los from "../modules/los.js";
import * as shop from "../modules/shop.js";

const MOD_ADRENALINE = "item_adrenaline";
const MOD_KB_BOOST = "item_kb_boost";
const MOD_LOW_GRAV = "item_low_grav";
const MOD_MADNESS = "item_madness";

const SND_PICKUP = "items/gunpickup2.wav";
const SND_POWERUP = "buttons/bell1.wav";
const SND_MADNESS = "ambience/flameburst1.wav";
const SND_LEAP = "debris/beamstart5.wav";

const FL_FROZEN = 1 << 12; // 4096 (GoldSrc const.h)
const RENDER_FX_NONE = 0;
const RENDER_FX_GLOWSHELL = 19;
const RENDER_NORMAL = 0;
const CHAN_VOICE = 2;
const CHAN_ITEM = 3;
const CHAN_BODY = 4;
const CSW_HEGRENADE = 4;
const CSW_FLASHBANG = 25;
const VOL_NORM = 1.0;
const ATTN_NORM = 0.8;
const HP_SURGE_AMOUNT = 4000.0;
const HP_SURGE_MAX_FLOOR = 20000.0;
const ANTI_ARMOR_CAP = 100;

const ESP_DURATION = 6.0; // seconds the ESP sense stays active
const ESP_REFRESH_HZ = 5; // HUD radar refresh rate (tick_10hz strided)
const ESP_MAX_TARGETS = 8; // nearest humans shown per render
const ESP_RANGE = 4096.0; // targets farther than this are skipped
const ESP_TICK_STRIDE = 10 / ESP_REFRESH_HZ; // tick_10hz ticks between renders
const ESP_COMPASS = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];

// Active skills bound to the gun-drop key (G -> "drop" client command), in
// priority order: the class-specific skill first (zm_esp for Stalker), then
// the generic zombie leap. Zombies never actually drop their knife.
const DROP_SKILL_KEYS = ["zm_esp", "zm_leap"];

let initialized = false;
const madnessActive = new Uint8Array(33);
const espActive = new Map(); // playerId -> expiry gameTime
let espTickCount = 0;

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function getStat(name) {
  const map = classes.Stat || {};
  return map[name.toUpperCase()] ?? name;
}

function getOp(name) {
  const map = classes.ModOp || {};
  return map[name.toUpperCase()] ?? name;
}

function precacheSounds() {
  reze.server.precacheSound(SND_PICKUP);
  reze.server.precacheSound(SND_POWERUP);
  reze.server.precacheSound(SND_MADNESS);
  reze.server.precacheSound(SND_LEAP);
}

// AMXX ResetGlow (reze_addon_items.sma:453-457)
function resetGlow(id) {
  const p = reze.players.byId(id);
  if (p && p.connected) {
    p.setRendering(RENDER_FX_NONE, { r: 255, g: 255, b: 255 }, RENDER_NORMAL, 0);
  }
}

function clearMadness(id, resetGlowNow) {
  if (!madnessActive[id]) return;
  madnessActive[id] = 0;
  if (resetGlowNow) resetGlow(id);
}

function clearEspHud(id) {
  reze.hud.dhud(
    id,
    { r: 255, g: 80, b: 60, x: 0.02, y: 0.55, holdTime: 0.1, fadeIn: 0, fadeOut: 0.05, channel: 2 },
    ""
  );
}

// ESP Sense HUD radar: per active Stalker, list nearest alive humans with
// distance, 8-way compass arrow relative to view yaw, and LOS/WALL tag.
// Pruned every tick_10hz; the dhud itself is re-sent at ESP_REFRESH_HZ.
function renderEsp() {
  const now = reze.server.gameTime;
  espTickCount++;
  const renderNow = espTickCount % ESP_TICK_STRIDE === 0;
  for (const [id, expiry] of espActive) {
    if (now >= expiry) {
      espActive.delete(id);
      clearEspHud(id);
      continue;
    }
    if (!renderNow) continue;
    const p = reze.players.byId(id);
    if (!p || !p.connected || !p.alive) {
      espActive.delete(id);
      continue;
    }
    const eyeZ = los.eyeOf(p);
    const targets = reze.players.alive()
      .filter((h) => core.isHuman(h.id))
      .map((h) => {
        const eyeH = los.eyeOf(h);
        return { h, eyeH, d: reze.vec.distance(eyeZ, eyeH) };
      })
      .filter((t) => t.d <= ESP_RANGE)
      .sort((a, b) => a.d - b.d)
      .slice(0, ESP_MAX_TARGETS);
    const header = "ESP " + Math.ceil(expiry - now) + "s";
    if (targets.length === 0) {
      reze.hud.dhud(
        id,
        { r: 80, g: 80, b: 255, x: 0.02, y: 0.55, holdTime: 0.25, fadeIn: 0, fadeOut: 0.05, channel: 2 },
        header
      );
      continue;
    }
    const lines = [];
    let nearestTag = "WALL";
    for (const t of targets) {
      const angleDeg = (Math.atan2(t.eyeH.y - eyeZ.y, t.eyeH.x - eyeZ.x) * 180) / Math.PI;
      let rel = angleDeg - p.viewAngles.y;
      while (rel > 180) rel -= 360;
      while (rel < -180) rel += 360;
      const arrow = ESP_COMPASS[((Math.round(rel / 45) % 8) + 8) % 8];
      const wallTag = los.hasLOS(eyeZ, t.eyeH) ? "LOS" : "WALL";
      if (lines.length === 0) nearestTag = wallTag;
      lines.push(t.h.name.slice(0, 10) + " " + Math.round(t.d) + "m " + arrow + " [" + wallTag + "]");
    }
    const clear = nearestTag === "LOS";
    reze.hud.dhud(
      id,
      {
        r: clear ? 80 : 255,
        g: 80,
        b: clear ? 255 : 60,
        x: 0.02,
        y: 0.55,
        holdTime: 0.25,
        fadeIn: 0,
        fadeOut: 0.05,
        channel: 2, // keep clear of the default-channel stage HUD
      },
      header + "\n" + lines.join("\n")
    );
  }
}

// AMXX ClearPlayerEffects (reze_addon_items.sma:443-460)
function clearPlayerEffects(id, connected) {
  clearMadness(id, connected);
  espActive.delete(id);
  if (connected) {
    classes.clearModifiers(id, MOD_ADRENALINE);
    classes.clearModifiers(id, MOD_KB_BOOST);
    classes.clearModifiers(id, MOD_LOW_GRAV);
    classes.clearModifiers(id, MOD_MADNESS);
  }
}

function registerShopCatalog() {
  // 1. Human: Anti-Infection Armor (AMXX: one-shot set to exactly 100 AP)
  shop.registerItem({
    key: "anti_armor",
    name: "Anti-Infection Armor",
    desc: "+100 Kevlar shield against zombie claws",
    cost: 15,
    team: "human",
    category: "utility",
    cooldown: 0,
    limitPerRound: 2,
    alias: "armor",
    canBuy: (id) => {
      const p = reze.players.byId(id);
      if (!p) return false;
      if (p.armor >= ANTI_ARMOR_CAP) {
        p.chat("^4[ReZE]^1 You already have full Anti-Infection Armor (100 AP).");
        return false;
      }
      return true;
    },
    onBuy: (id) => {
      const p = reze.players.byId(id);
      if (!p || !p.alive) return;
      p.setArmor(ANTI_ARMOR_CAP, reze.ArmorType.VestHelm);
      reze.sound.emit(id, 0, CHAN_ITEM, SND_PICKUP, VOL_NORM, ATTN_NORM);
      p.chat("^4[ReZE]^1 Equipped ^3+100 Anti-Infection Armor^1!");
    },
  });

  // 2. Human: Adrenaline Shot (+25% speed, 0.80x gravity, 10s, priority 25)
  shop.registerItem({
    key: "adrenaline",
    name: "Adrenaline Shot",
    desc: "+25% speed & low gravity for 10s",
    cost: 18,
    team: "human",
    category: "item",
    cooldown: 20.0,
    limitPerRound: 2,
    alias: "adren",
    onBuy: (id) => {
      const p = reze.players.byId(id);
      if (!p || !p.alive) return;
      classes.addModifier(id, getStat("speed"), MOD_ADRENALINE, getOp("mul"), 1.25, 10.0, 25);
      classes.addModifier(id, getStat("gravity"), MOD_ADRENALINE, getOp("mul"), 0.8, 10.0, 25);
      reze.sound.emit(id, 0, CHAN_ITEM, SND_POWERUP, VOL_NORM, ATTN_NORM);
      if (!p.bot) {
        p.screenFade({ duration: 0.4, hold: 1.0, flags: 0, r: 60, g: 240, b: 110, alpha: 65 });
      }
      p.chat("^4[ReZE]^1 ^3Adrenaline Shot^1 active for ^410s^1 (+25% speed & low gravity)!");
    },
  });

  // 3. Human: Fire & Frost Nade Pack (bpammo set to EXACTLY 1 each)
  shop.registerItem({
    key: "nade_pack",
    name: "Fire & Frost Nade Pack",
    desc: "Refills 1 Fire Nade + 1 Frost Nade",
    cost: 12,
    team: "human",
    category: "weapon",
    cooldown: 15.0,
    limitPerRound: 2,
    alias: "nades",
    onBuy: (id) => {
      const p = reze.players.byId(id);
      if (!p || !p.alive) return;
      combat.setPlayerGrenade(id, reze.GrenadeSlot.HE, "napalm");
      combat.setPlayerGrenade(id, reze.GrenadeSlot.Flash, "frost");
      const heId = reze.entities.getWeaponIdByName("weapon_hegrenade") || CSW_HEGRENADE;
      const flId = reze.entities.getWeaponIdByName("weapon_flashbang") || CSW_FLASHBANG;
      p.giveItem("weapon_hegrenade", reze.GiveType.Append);
      p.setBpAmmo(heId, 1);
      p.giveItem("weapon_flashbang", reze.GiveType.Append);
      p.setBpAmmo(flId, 1);
      reze.sound.emit(id, 0, CHAN_ITEM, SND_PICKUP, VOL_NORM, ATTN_NORM);
      p.chat("^4[ReZE]^1 Refilled ^31 Fire Nade^1 + ^31 Frost Nade^1!");
    },
  });

  // 4. Human: High-Power Rounds (+50% KB, +35% damage, 15s, priority 25)
  shop.registerItem({
    key: "kb_boost",
    name: "High-Power Rounds",
    desc: "+50% knockback & +35% damage for 15s",
    cost: 25,
    team: "human",
    category: "weapon",
    cooldown: 25.0,
    limitPerRound: 1,
    alias: "power",
    onBuy: (id) => {
      const p = reze.players.byId(id);
      if (!p || !p.alive) return;
      classes.addModifier(id, getStat("knockback_dealt"), MOD_KB_BOOST, getOp("mul"), 1.5, 15.0, 25);
      classes.addModifier(id, getStat("damage_dealt"), MOD_KB_BOOST, getOp("mul"), 1.35, 15.0, 25);
      reze.sound.emit(id, 0, CHAN_ITEM, SND_POWERUP, VOL_NORM, ATTN_NORM);
      p.chat("^4[ReZE]^1 ^3High-Power Rounds^1 active for ^415s^1 (+50% knockback & +35% damage)!");
    },
  });

  // 5. Human: Low-Gravity Boots (55% gravity, 15s, priority 30)
  shop.registerItem({
    key: "low_grav",
    name: "Low-Gravity Boots",
    desc: "55% gravity for high jumps (15s)",
    cost: 15,
    team: "human",
    category: "utility",
    cooldown: 20.0,
    limitPerRound: 2,
    alias: "grav",
    onBuy: (id) => {
      const p = reze.players.byId(id);
      if (!p || !p.alive) return;
      classes.addModifier(id, getStat("gravity"), MOD_LOW_GRAV, getOp("mul"), 0.55, 15.0, 30);
      reze.sound.emit(id, 0, CHAN_ITEM, SND_POWERUP, VOL_NORM, ATTN_NORM);
      p.chat("^4[ReZE]^1 ^3Low-Gravity Boots^1 active for ^415s^1 (55% gravity)!");
    },
  });

  // 6. Zombie: Madness (85% KB resist, +20% speed, 6s, priority 60, red glow)
  shop.registerItem({
    key: "madness",
    name: "Zombie Madness",
    desc: "85% knockback resist & +20% speed for 6s",
    cost: 25,
    team: "zombie",
    category: "item",
    cooldown: 25.0,
    limitPerRound: 1,
    alias: "madness",
    onBuy: (id) => {
      const p = reze.players.byId(id);
      if (!p || !p.alive) return;
      classes.addModifier(id, getStat("knockback_taken"), MOD_MADNESS, getOp("mul"), 0.15, 6.0, 60);
      classes.addModifier(id, getStat("speed"), MOD_MADNESS, getOp("mul"), 1.2, 6.0, 60);
      madnessActive[id] = 1;
      p.setRendering(RENDER_FX_GLOWSHELL, { r: 255, g: 30, b: 30 }, RENDER_NORMAL, 28);
      reze.sound.emit(id, 0, CHAN_VOICE, SND_MADNESS, VOL_NORM, ATTN_NORM);
      if (!p.bot) {
        p.screenFade({ duration: 0.5, hold: 5.5, flags: 0, r: 255, g: 30, b: 30, alpha: 85 });
      }
      p.chat("^4[ReZE]^1 ^3ZOMBIE MADNESS^1 unleashed for ^46s^1 (85% knockback resist & +20% speed)!");
    },
  });

  // 7. Zombie: HP Surge (+4000 HP, capped at max(maxHealth, 20000))
  shop.registerItem({
    key: "hp_surge",
    name: "HP Surge (+4000 HP)",
    desc: "Restores +4000 Zombie HP up to max HP",
    cost: 15,
    team: "zombie",
    category: "utility",
    cooldown: 15.0,
    limitPerRound: 2,
    alias: "heal",
    canBuy: (id) => {
      const p = reze.players.byId(id);
      if (!p) return false;
      const maxHp = Math.max(p.maxHealth, HP_SURGE_MAX_FLOOR);
      if (p.health >= maxHp) {
        p.chat(`^4[ReZE]^1 You are already at full health (${Math.round(p.health)} HP)!`);
        return false;
      }
      return true;
    },
    onBuy: (id) => {
      const p = reze.players.byId(id);
      if (!p || !p.alive) return;
      const maxHp = Math.max(p.maxHealth, HP_SURGE_MAX_FLOOR);
      const newHp = Math.min(p.health + HP_SURGE_AMOUNT, maxHp);
      p.health = newHp;
      reze.sound.emit(id, 0, CHAN_ITEM, SND_POWERUP, VOL_NORM, ATTN_NORM);
      p.chat(`^4[ReZE]^1 ^3HP Surge^1 restored your health to ^4${Math.round(newHp)} HP^1!`);
    },
  });

  // 8. Zombie Active Skill: Zombie Leap (0 AP, 12s CD, blocked while frozen)
  shop.registerSkill({
    key: "zm_leap",
    name: "Zombie Leap",
    desc: "Active Skill: Propels you forward & upward",
    cost: 0,
    team: "zombie",
    cooldown: 12.0,
    limitPerRound: 0,
    alias: "leap",
    canBuy: (id) => {
      const p = reze.players.byId(id);
      if (!p) return false;
      if ((p.flags & FL_FROZEN) !== 0) {
        p.chat("^4[ReZE]^1 You cannot use Zombie Leap while frozen!");
        return false;
      }
      return true;
    },
    onBuy: (id) => {
      const p = reze.players.byId(id);
      if (!p || !p.alive) return;
      // AMXX reze_addon_items.sma:371-380: clamp pitch [-35,15], zero roll, ANGLEVECTOR_FORWARD * 540, z = max(z,0)+310
      const ang = p.viewAngles;
      const pitchRad = (clamp(ang.x, -35.0, 15.0) * Math.PI) / 180.0;
      const yawRad = (ang.y * Math.PI) / 180.0;
      const cosP = Math.cos(pitchRad);
      const fwd = {
        x: cosP * Math.cos(yawRad),
        y: cosP * Math.sin(yawRad),
        z: -Math.sin(pitchRad),
      };
      const vel = p.velocity;
      p.velocity = {
        x: fwd.x * 540.0,
        y: fwd.y * 540.0,
        z: Math.max(vel.z, 0.0) + 310.0,
      };
      reze.sound.emit(id, 0, CHAN_BODY, SND_LEAP, 0.85, ATTN_NORM);
      p.chat("^4[ReZE]^1 Activated ^3Zombie Leap^1!");
    },
  });

  // 9. Zombie Active Skill (Stalker Zombie only): ESP Sense (0 AP, 20s CD, 6s duration)
  shop.registerSkill({
    key: "zm_esp",
    name: "ESP Sense",
    desc: "Active Skill: for 6s, see every alive human as a HUD radar marker (distance + direction + LOS/wall tag)",
    cost: 0,
    team: "zombie",
    cooldown: 20.0,
    limitPerRound: 0,
    alias: "esp",
    canBuy: (id) => {
      // Silent on purpose: the drop-key path probes canBuy without spamming
      // chat; the /esp chat command prints the class-lock message itself.
      const p = reze.players.byId(id);
      if (!p || !p.alive) return false;
      const cls = classes.getPlayerClass(id);
      return !!cls && cls.key === "zm_stalker";
    },
    onBuy: (id) => {
      const p = reze.players.byId(id);
      if (!p || !p.alive) return;
      espActive.set(id, reze.server.gameTime + ESP_DURATION);
      reze.sound.emit(id, 0, CHAN_ITEM, SND_POWERUP, VOL_NORM, ATTN_NORM);
      p.chat("^4[ReZE]^1 ^3ESP Sense^1 active — you can see the humans for ^4" + ESP_DURATION + "s^1!");
    },
  });
}

/**
 * Pick the active skill a zombie should fire when pressing the drop key (G),
 * in DROP_SKILL_KEYS priority order. Returns the skill key, or null when
 * nothing is usable right now (dead, wrong team, class-locked, on cooldown).
 * Pure selection — no chat, no side effects — so it is unit-testable.
 */
export function pickDropSkill(pid) {
  const p = reze.players.byId(pid);
  if (!p || !p.connected || !p.alive || !core.isZombie(pid)) return null;
  for (const key of DROP_SKILL_KEYS) {
    const entry = shop.findItem(key);
    if (!entry || entry.category !== "skill" || !entry.enabled) continue;
    if (shop.getCooldownLeft(pid, key) > 0) continue;
    if (typeof entry.canBuy === "function" && entry.canBuy(pid) === false) continue;
    return key;
  }
  return null;
}

export function initItems() {
  if (initialized) return;
  initialized = true;

  precacheSounds();
  registerShopCatalog();

  reze.on("map_start", precacheSounds);
  reze.on("player_disconnect", (ev) => {
    // AMXX client_disconnected (reze_addon_items.sma:83-86)
    madnessActive[ev.playerId] = 0;
    espActive.delete(ev.playerId);
  });

  // AMXX ClearPlayerEffects hooks (reze_addon_items.sma:169-198, HC_PlayerKilled_Post)
  core.on("round_start", () => {
    espActive.clear();
    for (let id = 1; id <= 32; id++) {
      const p = reze.players.byId(id);
      clearPlayerEffects(id, !!(p && p.connected));
    }
  });
  core.on("player_spawn_post", (ev) => clearPlayerEffects(ev.id, true));
  core.on("infect_post", (ev) => clearPlayerEffects(ev.victim, true));
  core.on("humanize_post", (ev) => clearPlayerEffects(ev.id, true));
  core.on("player_killed_post", (ev) => clearPlayerEffects(ev.victim, true));

  // AMXX reze_fw_modifier_expired (reze_addon_items.sma:203-220): madness worn-off chat
  core.on("modifier_expired", (ev) => {
    if (ev.sourceKey !== MOD_MADNESS) return;
    if (!madnessActive[ev.id]) return;
    clearMadness(ev.id, true);
    const p = reze.players.byId(ev.id);
    if (p && p.alive && !p.bot) {
      p.chat("^4[ReZE]^1 Your ^3Zombie Madness^1 has worn off.");
    }
  });

  // ESP Sense HUD radar refresh (pruned every tick, rendered at ESP_REFRESH_HZ)
  reze.on("tick_10hz", () => {
    renderEsp();
  });

  reze.on("client_command", (ev) => {
    const cmd = String(ev.command || "").toLowerCase();
    if (cmd === "reze_leap") {
      ev.cancel();
      shop.buyItem(ev.player.id, "zm_leap", false);
    } else if (cmd === "reze_esp") {
      ev.cancel();
      const cls = classes.getPlayerClass(ev.player.id);
      if (!cls || cls.key !== "zm_stalker") {
        ev.player.chat("^4[ReZE]^1 ^3ESP Sense^1 is only available to the ^4Stalker Zombie^1 class!");
        return;
      }
      shop.buyItem(ev.player.id, "zm_esp", false);
    } else if (cmd === "drop") {
      // Gun-drop key (G): zombies fire their active skill instead of dropping
      // the knife (class skill first, then the generic leap). Humans keep the
      // normal weapon drop.
      const pid = ev.player.id;
      if (!core.isZombie(pid)) return;
      ev.cancel();
      const key = pickDropSkill(pid);
      if (key) shop.buyItem(pid, key, false);
    }
  });
}

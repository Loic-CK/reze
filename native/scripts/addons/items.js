/**
 * ReZE Native v2 — Extra Items & Active Skills Addon (`addons/items.js`)
 *
 * 100% parity with `src/addons/reze_addon_items.sma`:
 * - 5 Human Extra Items: `anti_armor` (/armor), `adrenaline` (/adren), `nade_pack` (/nades),
 *   `kb_boost` (/power), `low_grav` (/grav)
 * - 2 Zombie Extra Items: `madness` (/madness with auto-cleared red glow), `hp_surge` (/heal +4000 HP)
 * - 1 Zombie Active Skill: `zm_leap` (/leap, 0 AP, 12s CD)
 */

import * as reze from "reze";
import * as core from "../core/engine.js";
import * as classes from "../modules/classes.js";
import * as combat from "../modules/combat.js";
import * as shop from "../modules/shop.js";

const MOD_ADRENALINE = "item_adrenaline";
const MOD_KB_BOOST = "item_kb_boost";
const MOD_LOW_GRAV = "item_low_grav";
const MOD_MADNESS = "item_madness";

const SND_PICKUP = "items/gunpickup2.wav";
const SND_POWERUP = "buttons/bell1.wav";
const SND_MADNESS = "ambience/flameburst1.wav";
const SND_LEAP = "debris/beamstart5.wav";

const RENDER_FX_GLOWSHELL = 19;
const RENDER_NORMAL = 0;
const CSW_HEGRENADE = 4;
const CSW_FLASHBANG = 25;

let initialized = false;
const madnessActive = new Uint8Array(33);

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

function clearMadnessGlow(id) {
  if (!madnessActive[id]) return;
  madnessActive[id] = 0;
  const p = reze.players.byId(id);
  if (p && p.connected) {
    p.setRendering(0, { r: 255, g: 255, b: 255 }, RENDER_NORMAL, 255);
  }
}

function registerShopCatalog() {
  // 1. Human: Anti-Infection Armor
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
      if (!p || p.armor >= 200) {
        if (p) p.chat("^4[ReZE]^1 Your Anti-Infection Armor is already at max (200)!");
        return false;
      }
      return true;
    },
    onBuy: (id) => {
      const p = reze.players.byId(id);
      if (!p || !p.alive) return;
      const nextArmor = Math.min(200, p.armor + 100);
      p.setArmor(nextArmor, reze.ArmorType.Kevlar);
      reze.sound.emit(id, id, 0, SND_PICKUP, 0.8, 0.8, 0, 100);
      p.chat(`^4[ReZE]^1 Anti-Infection Armor equipped (^4${nextArmor} AP^1)!`);
    },
  });

  // 2. Human: Adrenaline Shot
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
      classes.addModifier(id, getStat("speed"), MOD_ADRENALINE, getOp("mul"), 1.25, 10.0, 10);
      classes.addModifier(id, getStat("gravity"), MOD_ADRENALINE, getOp("mul"), 0.78, 10.0, 10);
      reze.sound.emit(id, id, 0, SND_POWERUP, 0.8, 0.8, 0, 115);
      p.screenFade({ duration: 0.4, hold: 0.2, flags: 0, r: 0, g: 220, b: 255, alpha: 65 });
      p.chat("^4[ReZE]^1 ^4Adrenaline Shot^1 active (+25% speed & low gravity for 10s)!");
    },
  });

  // 3. Human: Fire & Frost Nade Pack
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
      p.setBpAmmo(heId, Math.max(1, p.getBpAmmo(heId)));
      p.giveItem("weapon_flashbang", reze.GiveType.Append);
      p.setBpAmmo(flId, Math.max(1, p.getBpAmmo(flId)));
      reze.sound.emit(id, id, 0, SND_PICKUP, 0.8, 0.8, 0, 100);
      p.chat("^4[ReZE]^1 Refilled ^41 Fire Nade^1 + ^41 Frost Nade^1!");
    },
  });

  // 4. Human: High-Power Rounds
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
      classes.addModifier(id, getStat("knockback_dealt"), MOD_KB_BOOST, getOp("mul"), 1.5, 15.0, 10);
      classes.addModifier(id, getStat("damage_dealt"), MOD_KB_BOOST, getOp("mul"), 1.35, 15.0, 10);
      reze.sound.emit(id, id, 0, SND_POWERUP, 0.9, 0.8, 0, 100);
      p.screenFade({ duration: 0.4, hold: 0.2, flags: 0, r: 255, g: 210, b: 40, alpha: 65 });
      p.chat("^4[ReZE]^1 ^3High-Power Rounds^1 active (+50% KB & +35% DMG for 15s)!");
    },
  });

  // 5. Human: Low-Gravity Boots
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
      classes.addModifier(id, getStat("gravity"), MOD_LOW_GRAV, getOp("mul"), 0.55, 15.0, 10);
      reze.sound.emit(id, id, 0, SND_POWERUP, 0.8, 0.8, 0, 125);
      p.chat("^4[ReZE]^1 ^4Low-Gravity Boots^1 active (15s)!");
    },
  });

  // 6. Zombie: Madness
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
      classes.addModifier(id, getStat("knockback_taken"), MOD_MADNESS, getOp("mul"), 0.15, 6.0, 20);
      classes.addModifier(id, getStat("speed"), MOD_MADNESS, getOp("mul"), 1.2, 6.0, 20);
      madnessActive[id] = 1;
      p.setRendering(RENDER_FX_GLOWSHELL, { r: 255, g: 30, b: 30 }, RENDER_NORMAL, 28);
      p.screenFade({ duration: 0.4, hold: 5.5, flags: 0, r: 255, g: 25, b: 25, alpha: 75 });
      reze.sound.emit(id, 0, 2, SND_MADNESS, 0.9, 0.8, 0, 95);
      p.chat("^4[ReZE]^1 ^3ZOMBIE MADNESS!^1 85% knockback resist & +20% speed for 6s!");
    },
  });

  // 7. Zombie: HP Surge (+4000 HP)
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
      if (!p || p.health >= p.maxHealth) {
        if (p) p.chat("^4[ReZE]^1 Your health is already full!");
        return false;
      }
      return true;
    },
    onBuy: (id) => {
      const p = reze.players.byId(id);
      if (!p || !p.alive) return;
      const healed = Math.min(p.maxHealth, p.health + 4000.0);
      p.health = healed;
      reze.sound.emit(id, id, 0, SND_POWERUP, 0.8, 0.8, 0, 100);
      p.screenFade({ duration: 0.4, hold: 0.2, flags: 0, r: 40, g: 255, b: 80, alpha: 60 });
      p.chat(`^4[ReZE]^1 ^4HP Surge!^1 Restored to ^4${Math.round(healed)} HP^1.`);
    },
  });

  // 8. Zombie Active Skill: Zombie Leap (0 AP, 12s CD)
  shop.registerSkill({
    key: "zm_leap",
    name: "Zombie Leap",
    desc: "Active Skill: lunge forward toward Humans (12s CD)",
    cost: 0,
    team: "zombie",
    cooldown: 12.0,
    limitPerRound: 0,
    alias: "leap",
    onBuy: (id) => {
      const p = reze.players.byId(id);
      if (!p || !p.alive) return;
      const ang = p.viewAngles;
      const yawRad = (ang.y * Math.PI) / 180.0;
      const pitchRad = (ang.x * Math.PI) / 180.0;
      const cosP = Math.cos(pitchRad);
      const fwdX = Math.cos(yawRad) * cosP;
      const fwdY = Math.sin(yawRad) * cosP;

      p.velocity = {
        x: fwdX * 560.0,
        y: fwdY * 560.0,
        z: 300.0,
      };
      reze.sound.emit(id, 0, 2, SND_LEAP, 0.85, 0.8, 0, 115);
      p.chat("^4[ReZE]^1 ^3Zombie Leap^1 activated!");
    },
  });
}

export function initItems() {
  if (initialized) return;
  initialized = true;

  precacheSounds();
  registerShopCatalog();

  reze.on("map_start", precacheSounds);
  reze.on("player_disconnect", (ev) => {
    madnessActive[ev.playerId] = 0;
  });

  core.on("round_start", () => {
    for (let id = 1; id <= 32; id++) clearMadnessGlow(id);
  });

  core.on("player_killed_post", (ev) => clearMadnessGlow(ev.victim));
  core.on("humanize_post", (ev) => clearMadnessGlow(ev.id));

  core.on("modifier_expired", (ev) => {
    if (ev.sourceKey === MOD_MADNESS) {
      clearMadnessGlow(ev.id);
    }
  });

  reze.on("client_command", (ev) => {
    const cmd = String(ev.command || "").toLowerCase();
    if (cmd === "reze_leap") {
      ev.cancel();
      shop.buyItem(ev.player.id, "zm_leap", false);
    }
  });
}

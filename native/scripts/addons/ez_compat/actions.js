import * as reze from "reze";
import * as core from "../../core/engine.js";
import * as admin from "../../modules/admin.js";
import * as classes from "../../modules/classes.js";
import * as director from "../../modules/director.js";
import * as econ from "../../modules/economy.js";
import * as hud from "../../modules/hud.js";
import * as grenades from "../grenades.js";
import * as weapons from "../weapons.js";
import { isMadnessActive } from "../items.js";
import {
  DEFAULT_EZ_GRAVITY,
  DEFAULT_EZ_KNOCKBACK,
  MENU_SOUND_DISPLAY,
  MENU_SOUND_SELECT,
  MOD_EZ_GRAVITY,
  MOD_EZ_KB,
  MOD_EZ_SPEED,
  VIP_A,
  VIP_B,
  VIP_C,
  VIP_D,
  VIP_Z,
  ZE_MENU_DISPLAY,
  ZE_TEAM_HUMAN,
  ZE_TEAM_ZOMBIE,
  ezState,
  resolveRankNameForLevel,
} from "./state.js";
import { forceBuyEzItem, openEzItemsMenu } from "./items.js";
import {
  isNemesis,
  isSurvivor,
  removeNemesis,
  removeSurvivor,
  resolveCurrentEzClass,
  setCurrentHumanClass,
  setCurrentZombieClass,
  setNemesis,
  setNextHumanClass,
  setNextZombieClass,
  setSurvivor,
  showEzClassMenu,
} from "./classes.js";
import { startEzGamemode } from "./gamemodes.js";

function findSoleAliveOnTeam(isZombie) {
  let found = 0;
  let count = 0;
  for (const p of reze.players.alive()) {
    const match = isZombie ? core.isZombie(p.id) : core.isHuman(p.id);
    if (match) {
      found = p.id;
      count += 1;
      if (count > 1) return 0;
    }
  }
  return count === 1 ? found : 0;
}

function playAmbienceSound(soundPath, loop, lengthSec) {
  if (ezState.ambienceTimerId) {
    reze.clearTimer(ezState.ambienceTimerId);
    ezState.ambienceTimerId = 0;
  }
  if (!soundPath) return 0;
  const path = String(soundPath);
  // Reject quotes/semicolons/newlines and path traversal so the value cannot
  // break out of (or redirect) the client command it gets embedded into.
  if (/(\.\.|[";\r\n])/.test(path)) return 0;
  const isMp3 = path.toLowerCase().endsWith(".mp3");
  const dispatch = () => {
    for (const p of reze.players.all()) {
      if (!p.connected || p.bot || p.hltv) continue;
      if (ezState.playerAmbianceSounds[p.id] === 0) continue;
      if (isMp3) {
        p.clientCommand(`mp3 play "sound/${path.replace(/^sound\//i, "")}"`);
      } else {
        p.clientCommand(`spk "${path}"`);
      }
    }
  };
  dispatch();
  if (loop && lengthSec > 0) {
    ezState.ambienceTimerId = reze.setInterval(dispatch, Math.max(1000, lengthSec * 1000));
  }
  return 1;
}

export function handleEzAction(kind, op, p1, p2, p3, f1, s1) {
  if (kind === "string") {
    if (op === "get_user_rank") {
      const lvl = ezState.syncLevelsToEconomy ? econ.getLevel(p1) : ezState.playerLevelLocal[p1] || 1;
      return resolveRankNameForLevel(lvl);
    }
    return "";
  }

  if (kind === "float") {
    if (op === "get_zombie_knockback") {
      if (p1 < 1 || p1 > 32) return -1.0;
      return ezState.playerKnockback[p1];
    }
    return 0.0;
  }

  // kind === "int"
  switch (op) {
    // --- Core ---
    case "is_user_zombie":
      return core.isZombie(p1) ? 1 : 0;

    case "set_user_human": {
      const force = Boolean(p2);
      if (force) ezState.suppressHumanizeForward = true;
      try {
        return core.humanize(p1, core.HumanReason.API, false) ? 1 : 0;
      } finally {
        ezState.suppressHumanizeForward = false;
      }
    }

    case "set_user_zombie": {
      const force = Boolean(p3);
      if (force) ezState.suppressInfectForward = true;
      try {
        return core.infect(p1, p2 || 0, core.InfectReason.API, false, false) ? 1 : 0;
      } finally {
        ezState.suppressInfectForward = false;
      }
    }

    case "is_last_human":
      return findSoleAliveOnTeam(false);

    case "is_last_zombie":
      return findSoleAliveOnTeam(true);

    case "set_user_speed": {
      const isFactor = Boolean(p2);
      const speed = Number(f1) || 0;
      if (p1 < 1 || p1 > 32) return 0;
      ezState.playerSpeedFactor[p1] = isFactor ? 1 : 0;
      ezState.playerSpeedBonus[p1] = speed;
      if (isFactor) {
        classes.addModifier(p1, classes.Stat.SPEED, MOD_EZ_SPEED, classes.ModOp.ADD, speed, 0, 60);
      } else {
        classes.addModifier(p1, classes.Stat.SPEED, MOD_EZ_SPEED, classes.ModOp.OVERRIDE, Math.max(1.0, speed), 0, 60);
      }
      return 1;
    }

    case "reset_user_speed": {
      if (p1 < 1 || p1 > 32) return 0;
      ezState.playerSpeedFactor[p1] = 0;
      ezState.playerSpeedBonus[p1] = 0;
      classes.removeModifier(p1, classes.Stat.SPEED, MOD_EZ_SPEED);
      const p = reze.players.byId(p1);
      if (p && p.alive) p.resetMaxSpeed();
      return 1;
    }

    case "round_end": {
      let reason = core.WinReason.DRAW;
      if (p1 === ZE_TEAM_HUMAN) reason = core.WinReason.HUMANS_ESCAPED;
      else if (p1 === ZE_TEAM_ZOMBIE) reason = core.WinReason.ZOMBIES_INFECTED_ALL;
      return core.endRound(reason) ? 1 : 0;
    }

    case "is_zombie_frozen": {
      for (const p of reze.players.alive()) {
        if (core.isFirstZombieFrozen(p.id)) return 1;
      }
      return 0;
    }

    case "is_zombie_frozen_player":
      if (!core.isZombie(p1)) return -1;
      return core.isFirstZombieFrozen(p1) ? 1 : 0;

    case "get_round_number": {
      const rnd = core.getRoundNumber();
      return rnd > 0 ? rnd : -1;
    }

    case "is_game_started":
      return core.getState() === core.State.ACTIVE ? 1 : 0;

    case "get_humans_number":
      return core.getCounts().aliveHumans;

    case "get_zombies_number":
      return core.getCounts().aliveZombies;

    // --- Knockback & Gravity ---
    case "set_zombie_knockback": {
      if (p1 < 1 || p1 > 32) return 0;
      const kb = Math.max(0.0, Number(f1) || 0.0);
      ezState.playerKnockback[p1] = kb;
      const mult = kb / DEFAULT_EZ_KNOCKBACK;
      classes.addModifier(p1, classes.Stat.KNOCKBACK_TAKEN, MOD_EZ_KB, classes.ModOp.OVERRIDE, mult, 0, 40);
      return 1;
    }

    case "reset_zombie_knockback": {
      if (p1 < 1 || p1 > 32) return 0;
      ezState.playerKnockback[p1] = DEFAULT_EZ_KNOCKBACK;
      classes.removeModifier(p1, classes.Stat.KNOCKBACK_TAKEN, MOD_EZ_KB);
      return 1;
    }

    case "set_user_gravity": {
      if (p1 < 1 || p1 > 32) return 0;
      const mult = p2 > 8 ? p2 / DEFAULT_EZ_GRAVITY : p2;
      classes.addModifier(
        p1,
        classes.Stat.GRAVITY,
        MOD_EZ_GRAVITY,
        classes.ModOp.OVERRIDE,
        Math.max(0.05, mult),
        0,
        60
      );
      return 1;
    }

    case "reset_user_gravity": {
      if (p1 < 1 || p1 > 32) return 0;
      classes.removeModifier(p1, classes.Stat.GRAVITY, MOD_EZ_GRAVITY);
      return 1;
    }

    case "get_escape_leader_id":
      return director.getLeader() || 0;

    case "stop_mod_rendering": {
      if (p1 < 1 || p1 > 32) return 0;
      ezState.playerStopModRendering[p1] = p2 ? 1 : 0;
      return 1;
    }

    // --- Frags & Deaths ---
    case "add_user_frags": {
      const p = reze.players.byId(p1);
      if (!p || !p.connected) return 0;
      p.frags = p3 ? p.frags + p2 : p2;
      return 1;
    }

    case "add_user_deaths": {
      const p = reze.players.byId(p1);
      if (!p || !p.connected) return 0;
      p.deaths = p3 ? p.deaths + p2 : p2;
      return 1;
    }

    // --- Coins (synced to ReZE Ammo Points) ---
    case "get_user_coins":
      return ezState.syncCoinsToCredits ? econ.getCredits(p1) : ezState.playerCoinsLocal[p1];

    case "set_user_coins": {
      if (ezState.syncCoinsToCredits) {
        if (p3) {
          econ.addCredits(p1, p2, "ez_compat", false);
          return 1;
        }
        return econ.setCredits(p1, Math.max(0, p2), "ez_compat") ? 1 : 0;
      }
      ezState.playerCoinsLocal[p1] = Math.max(0, p3 ? ezState.playerCoinsLocal[p1] + p2 : p2);
      return 1;
    }

    case "show_coins_message": {
      if (s1) {
        reze.hud.hud(
          p1,
          { r: 127, g: 220, b: 127, x: -1.0, y: 0.8, holdTime: 2.0, fadeIn: 0.1, fadeOut: 0.2, channel: -1 },
          s1
        );
      }
      return 1;
    }

    // --- Levels & XP (synced to ReZE Economy XP/Level) ---
    case "get_user_xp":
      return ezState.syncLevelsToEconomy ? econ.getXp(p1) : ezState.playerXpLocal[p1];

    case "set_user_xp": {
      if (ezState.syncLevelsToEconomy) {
        if (p3) {
          econ.addXp(p1, p2, "ez_compat");
          return 1;
        }
        return econ.setXp(p1, p2, "ez_compat") ? 1 : 0;
      }
      ezState.playerXpLocal[p1] = Math.max(0, p3 ? ezState.playerXpLocal[p1] + p2 : p2);
      return 1;
    }

    case "get_user_level":
      return ezState.syncLevelsToEconomy ? econ.getLevel(p1) : ezState.playerLevelLocal[p1];

    case "set_user_level": {
      if (ezState.syncLevelsToEconomy) {
        const nextLvl = p3 ? econ.getLevel(p1) + p2 : p2;
        return econ.setLevel(p1, Math.max(1, nextLvl), "ez_compat").ok ? 1 : 0;
      }
      ezState.playerLevelLocal[p1] = Math.max(1, p3 ? ezState.playerLevelLocal[p1] + p2 : p2);
      return 1;
    }

    case "get_user_maxxp": {
      if (ezState.playerMaxXpOverride[p1] > 0) return ezState.playerMaxXpOverride[p1];
      return econ.getNextLevelXp(p1);
    }

    case "set_user_maxxp": {
      const base = ezState.playerMaxXpOverride[p1] > 0 ? ezState.playerMaxXpOverride[p1] : econ.getNextLevelXp(p1);
      ezState.playerMaxXpOverride[p1] = Math.max(1, p3 ? base + p2 : p2);
      return 1;
    }

    // --- Frost & Fire ---
    case "user_in_frost":
      return grenades.isFrozen(p1) ? 1 : 0;

    case "set_user_frost":
      return p2 ? (grenades.freezePlayer(p1, 0) ? 1 : 0) : (grenades.unfreezePlayer(p1, true) ? 1 : 0);

    case "set_user_frost_ex":
      return grenades.freezePlayer(p1, Math.max(0.1, Number(f1) || 3.0)) ? 1 : 0;

    case "user_in_fire":
      return grenades.isBurning(p1) ? 1 : 0;

    case "set_user_fire":
      return p2 ? (grenades.burnPlayer(p1, 0, 0) ? 1 : 0) : (grenades.extinguishPlayer(p1) ? 1 : 0);

    case "set_user_fire_ex":
      return grenades.burnPlayer(p1, Math.max(0.1, Number(f1) || 3.0), 0) ? 1 : 0;

    case "legacy_set_fire_grenade": {
      const p = reze.players.byId(p1);
      if (!p || !p.alive) return -1;
      return p2 ? (grenades.burnPlayer(p1, 0, 0) ? 1 : 0) : (grenades.extinguishPlayer(p1) ? 1 : 0);
    }

    case "legacy_zombie_in_fire": {
      const p = reze.players.byId(p1);
      if (!p || !p.alive) return -1;
      return grenades.isBurning(p1) ? 1 : 0;
    }

    case "legacy_set_frost_grenade": {
      const p = reze.players.byId(p1);
      if (!p || !p.alive) return -1;
      return p2 ? (grenades.freezePlayer(p1, 0) ? 1 : 0) : (grenades.unfreezePlayer(p1, true) ? 1 : 0);
    }

    case "legacy_zombie_in_frost": {
      const p = reze.players.byId(p1);
      if (!p || !p.alive) return -1;
      return grenades.isFrozen(p1) ? 1 : 0;
    }

    case "zombie_in_madness":
      return core.isZombie(p1) ? (isMadnessActive(p1) ? 1 : 0) : -1;

    // --- Nemesis & Survivor ---
    case "is_user_nemesis":
      return isNemesis(p1) ? 1 : 0;
    case "set_user_nemesis":
      return setNemesis(p1);
    case "remove_user_nemesis":
      return removeNemesis(p1, Boolean(p2));
    case "is_user_survivor":
      return isSurvivor(p1) ? 1 : 0;
    case "set_user_survivor":
      return setSurvivor(p1);
    case "remove_user_survivor":
      return removeSurvivor(p1, Boolean(p2));

    // --- HUD Info ---
    case "hud_info_set": {
      const rgb = [(p2 >> 16) & 0xff, (p2 >> 8) & 0xff, p2 & 0xff];
      return hud.setPlayerClassOverride(p1, s1, rgb) ? 1 : 0;
    }

    // --- Resources & Sound ---
    case "res_menu_sound": {
      const p = reze.players.byId(p1);
      if (!p || !p.connected) return 0;
      if (!p.bot && !p.hltv) {
        const snd = p2 === ZE_MENU_DISPLAY ? MENU_SOUND_DISPLAY : MENU_SOUND_SELECT;
        p.clientCommand(`spk "${snd}"`);
      }
      return 1;
    }

    case "ambience_play":
      return playAmbienceSound(s1, Boolean(p2), p3);

    case "set_starting_sounds":
      if (p1 < 1 || p1 > 32) return 0;
      ezState.playerStartingSounds[p1] = p2 ? 1 : 0;
      return 1;

    case "is_starting_sounds_enabled":
      if (p1 < 1 || p1 > 32) return -1;
      return ezState.playerStartingSounds[p1] ? 1 : 0;

    case "set_ambiance_sounds":
      if (p1 < 1 || p1 > 32) return 0;
      ezState.playerAmbianceSounds[p1] = p2 ? 1 : 0;
      return 1;

    case "is_ambiance_sounds_enabled":
      if (p1 < 1 || p1 > 32) return -1;
      return ezState.playerAmbianceSounds[p1] ? 1 : 0;

    case "get_vip_flags": {
      if (p1 < 1 || p1 > 32) return VIP_Z;
      if (ezState.playerVipFlags[p1] >= 0) return ezState.playerVipFlags[p1];
      if (admin.hasAllFlags(p1, "t") || admin.isAdmin(p1)) {
        return VIP_A | VIP_B | VIP_C | VIP_D;
      }
      if (admin.hasAllFlags(p1, "b")) return VIP_A;
      return VIP_Z;
    }

    case "set_vip_flags":
      if (p1 < 1 || p1 > 32) return 0;
      ezState.playerVipFlags[p1] = p2;
      return 1;

    case "set_user_multijump":
      if (p1 < 1 || p1 > 32) return 0;
      ezState.playerMultijump[p1] = p2 ? 1 : 0;
      return 1;

    case "set_user_parachute":
      if (p1 < 1 || p1 > 32) return 0;
      ezState.playerParachute[p1] = p2 ? 1 : 0;
      return 1;

    // --- Weapons Menu ---
    case "auto_buy_enabled":
      return weapons.isAutoRebuyEnabled(p1) ? 1 : 0;
    case "set_auto_buy":
      return weapons.setAutoRebuyEnabled(p1, Boolean(p2)) ? 1 : 0;
    case "show_weapons_menu":
      return weapons.openGunsMenu(p1, Boolean(p2)) ? 1 : 0;

    // --- Items & Classes & Gamemodes ---
    case "item_force_buy":
      return forceBuyEzItem(p1, p2, Boolean(p3));
    case "item_show_menu":
      return openEzItemsMenu(p1);
    case "hclass_get_current":
      return resolveCurrentEzClass(p1, false);
    case "hclass_get_next":
      return ezState.playerHClassNext[p1];
    case "hclass_set_current":
      return setCurrentHumanClass(p1, p2, Boolean(p3));
    case "hclass_set_next":
      return setNextHumanClass(p1, p2);
    case "hclass_show_menu":
      return showEzClassMenu(p1, false);
    case "zclass_get_current":
      return resolveCurrentEzClass(p1, true);
    case "zclass_get_next":
      return ezState.playerZClassNext[p1];
    case "zclass_set_current":
      return setCurrentZombieClass(p1, p2, Boolean(p3));
    case "zclass_set_next":
      return setNextZombieClass(p1, p2);
    case "zclass_show_menu":
      return showEzClassMenu(p1, true);
    case "gamemode_start":
      return startEzGamemode(p1, p2);

    default:
      return 0;
  }
}

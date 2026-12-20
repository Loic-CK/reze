/**
 * RPG career state plus gameplay/stat/reward lifecycle listeners.
 */
import * as reze from "reze";
import * as core from "../../core/engine.js";
import * as i18n from "../../core/i18n.js";
import * as classes from "../../modules/classes.js";
import * as profiles from "../../modules/profiles.js";
import { getRpgConfig, num, resolveId } from "./config.js";
import {
  applyPlayerRpgStats,
  computeTreeBonuses,
  ensureProfileShape,
  evaluateFeats,
  getAvailableSp,
  grantSpawnArmor,
  printPlayerBonusesChat,
} from "./progression.js";

const roundInfects = new Map(); // playerId -> infects this round
const lastDamageTakenAt = new Map(); // playerId -> gameTime of last damage taken
const perkCooldowns = new Map(); // playerId -> { adrenalineReadyAt }
const gameplayUnsubs = [];

export function cleanupRpgGameplayListeners() {
  while (gameplayUnsubs.length > 0) {
    const fn = gameplayUnsubs.pop();
    try {
      if (typeof fn === "function") fn();
    } catch (_err) {
      // best-effort teardown
    }
  }
  roundInfects.clear();
  lastDamageTakenAt.clear();
  perkCooldowns.clear();
}

export function registerRpgGameplayListeners() {
  cleanupRpgGameplayListeners();
  const track = (unsub) => {
    if (typeof unsub === "function") gameplayUnsubs.push(unsub);
  };
    // External UI hook (e.g. web panel): print the player's bonuses in chat
    track(core.on("show_rpg_bonuses", (ev) => {
      if (ev && ev.playerId) printPlayerBonusesChat(ev.playerId);
    }));

    // ---- career tracking -----------------------------------------------------
    track(core.on("damage_dealt", (ev) => {
      const attackerId = resolveId(ev.attackerId, ev.attacker);
      const victimId = resolveId(ev.victimId, ev.victim);
      if (victimId >= 1) lastDamageTakenAt.set(victimId, reze.server.gameTime);
      const profile = profiles.getProfile(attackerId);
      if (!profile) return;
      ensureProfileShape(profile);
      profile.career.totalDamage = num(profile.career.totalDamage, 0) + Math.max(0, num(ev.damage, 0));
    }));

    track(core.on("player_killed_post", (ev) => {
      const attackerId = resolveId(ev.attackerId, ev.attacker);
      const profile = profiles.getProfile(attackerId);
      if (!profile) return;
      ensureProfileShape(profile);
      profile.career.kills = num(profile.career.kills, 0) + 1;
      if (ev.headshot) profile.career.headshots = num(profile.career.headshots, 0) + 1;
      evaluateFeats(attackerId);
    }));

    track(core.on("assist", (ev) => {
      const assisterId = resolveId(ev.assisterId, ev.assister);
      const profile = profiles.getProfile(assisterId);
      if (!profile) return;
      ensureProfileShape(profile);
      profile.career.assists = num(profile.career.assists, 0) + 1;
    }));

    track(core.on("infect_post", (ev) => {
      const attackerId = resolveId(ev.attackerId, ev.attacker);
      const victimId = resolveId(ev.victimId, ev.victim);
      if (victimId >= 1) applyPlayerRpgStats(victimId); // victim is now a zombie
      const profile = profiles.getProfile(attackerId);
      if (!profile) return;
      ensureProfileShape(profile);
      profile.career.infects = num(profile.career.infects, 0) + 1;
      const ri = (roundInfects.get(attackerId) || 0) + 1;
      roundInfects.set(attackerId, ri);
      if (ri > num(profile.career.bestRoundInfects, 0)) profile.career.bestRoundInfects = ri;
      evaluateFeats(attackerId);
    }));

    // Map changes reset gameTime; stale damage/cooldown timestamps from the
    // previous map would otherwise block zombie regen & adrenaline surge for
    // 10+ minutes. Clear them at map boundaries and on disconnect.
    track(reze.on("map_start", () => {
      lastDamageTakenAt.clear();
      perkCooldowns.clear();
    }));

    track(reze.on("player_disconnect", (ev) => {
      const id = ev && ev.playerId;
      if (id >= 1) {
        lastDamageTakenAt.delete(id);
        perkCooldowns.delete(id);
      }
    }));

    track(core.on("round_start", () => {
      roundInfects.clear();
      lastDamageTakenAt.clear();
      perkCooldowns.clear();
      for (const p of reze.players.all()) {
        if (p.connected) applyPlayerRpgStats(p.id);
      }
    }));

    track(core.on("round_end", (ev) => {
      const reason = ev.reason;
      if (reason === core.WinReason.HUMANS_ESCAPED || reason === "humans_escaped") {
        const mapName = String(reze.server.mapName || "");
        for (const p of reze.players.alive()) {
          if (!core.isHuman(p.id)) continue;
          const profile = profiles.getProfile(p.id);
          if (!profile) continue;
          ensureProfileShape(profile);
          profile.career.escapes = num(profile.career.escapes, 0) + 1;
          if (!profile.career.mapEscapes || typeof profile.career.mapEscapes !== "object") profile.career.mapEscapes = {};
          profile.career.mapEscapes[mapName] = num(profile.career.mapEscapes[mapName], 0) + 1;
          evaluateFeats(p.id);
          profiles.saveProfileNow(profile);
        }
      }
      for (const p of reze.players.all()) {
        if (!p.connected || p.bot || p.hltv) continue;
        const profile = profiles.getLoadedProfile(p.id);
        if (profile) profiles.saveProfileNow(profile);
      }
    }));

    track(core.on("boss_damage_post", (ev) => {
      const profile = profiles.getProfile(ev.attackerId);
      if (!profile) return;
      ensureProfileShape(profile);
      profile.career.bossDamage = num(profile.career.bossDamage, 0) + Math.max(0, num(ev.damage, 0));
    }));

    track(core.on("boss_defeated_participants", (ev) => {
      for (const pid of ev.participants || []) {
        const profile = profiles.getProfile(pid);
        if (!profile) continue;
        ensureProfileShape(profile);
        profile.career.bossKills = num(profile.career.bossKills, 0) + 1;
        if (!profile.career.bossKillsByPreset || typeof profile.career.bossKillsByPreset !== "object") {
          profile.career.bossKillsByPreset = {};
        }
        const pk = String(ev.presetKey || "unknown");
        profile.career.bossKillsByPreset[pk] = num(profile.career.bossKillsByPreset[pk], 0) + 1;
        evaluateFeats(pid);
        profiles.saveProfileNow(profile);
      }
    }));

    track(core.on("laser_survived", (ev) => {
      const profile = profiles.getProfile(ev.playerId);
      if (!profile) return;
      ensureProfileShape(profile);
      profile.career.laserSurvivals = num(profile.career.laserSurvivals, 0) + 1;
      evaluateFeats(ev.playerId);
    }));

    track(core.on("materia_cast", (ev) => {
      const profile = profiles.getProfile(ev.playerId);
      if (!profile) return;
      ensureProfileShape(profile);
      profile.career.materiaCasts = num(profile.career.materiaCasts, 0) + 1;
      evaluateFeats(ev.playerId);
    }));

    track(core.on("econ_level_up", (ev) => {
      const profile = profiles.getProfile(ev.playerId);
      if (!profile) return;
      ensureProfileShape(profile);
      const p = reze.players.byId(ev.playerId);
      if (p && p.connected && !p.bot) {
        p.chat(
          i18n.t(ev.playerId, "rpg.level_up_sp", {
            level: ev.newLevel,
            spH: getAvailableSp(profile, "human"),
            spZ: getAvailableSp(profile, "zombie"),
          })
        );
      }
      evaluateFeats(ev.playerId);
      profiles.saveProfileNow(profile);
    }));

    track(core.on("profile_loaded", (ev) => {
      if (ev && ev.playerId >= 1) {
        applyPlayerRpgStats(ev.playerId);
        evaluateFeats(ev.playerId);
      }
    }));

    track(core.on("player_spawn_post", (ev) => {
      const id = ev && ev.id ? ev.id : resolveId(ev && ev.playerId, ev && ev.player);
      if (id >= 1) {
        applyPlayerRpgStats(id);
        grantSpawnArmor(id);
      }
    }));

    track(core.on("humanize_post", (ev) => {
      if (ev && ev.id >= 1) {
        applyPlayerRpgStats(ev.id);
        if (ev.reason === core.HumanReason.SPAWN) grantSpawnArmor(ev.id);
      }
    }));

    // ---- unique keystone perks ------------------------------------------------
    track(core.on("armor_absorbed", (ev) => {
      const pid = resolveId(ev.victimId, ev.victim);
      if (pid < 1 || !core.isHuman(pid)) return;
      const profile = profiles.getProfile(pid);
      if (!profile) return;
      // adrenaline_surge is a human-tree keystone perk: never bleed zombie-tree
      // perks (or double-stack both trees) into human gameplay hooks.
      const { perks } = computeTreeBonuses(profile, "human");
      if (!perks.has("adrenaline_surge")) return;
      const now = reze.server.gameTime;
      let st = perkCooldowns.get(pid);
      if (!st) {
        st = { adrenalineReadyAt: 0 };
        perkCooldowns.set(pid, st);
      }
      if (now < st.adrenalineReadyAt) return;
      st.adrenalineReadyAt = now + 10.0;
      classes.addModifier(pid, classes.Stat.SPEED, "rpg_adrenaline", "ADD", 45, 2.5, 50);
    }));

    track(core.on("boss_damage_pre", (ev) => {
      const profile = profiles.getProfile(ev.attackerId);
      if (!profile) return;
      // Scope to the attacker's CURRENT team tree so perks cannot be stacked
      // across both trees.
      const { stats } = computeTreeBonuses(profile, core.isZombie(ev.attackerId) ? "zombie" : "human");
      const bossDmg = num(stats.boss_dmg, 0);
      if (bossDmg > 0) {
        ev.damage = num(ev.damage, 0) * (1 + bossDmg);
      }
    }));

    track(core.on("armor_drain_pre", (ev) => {
      const profile = profiles.getProfile(ev.attackerId);
      if (!profile) return;
      const { stats } = computeTreeBonuses(profile, core.isZombie(ev.attackerId) ? "zombie" : "human");
      const shred = num(stats.armor_shred, 0);
      if (shred > 0) {
        ev.drain = num(ev.drain, 0) * (1 + shred);
      }
    }));

    track(core.on("materia_cd_calc", (ev) => {
      const profile = profiles.getProfile(ev.playerId);
      if (!profile) return;
      const { stats } = computeTreeBonuses(profile, core.isZombie(ev.playerId) ? "zombie" : "human");
      const red = num(stats.materia_cd_red, 0);
      if (red > 0) {
        const cdCap = num(getRpgConfig().caps.materia_cd_red_max, 0.45);
        ev.effectiveCooldown = Math.max(2, num(ev.baseCooldown, 0) * (1 - Math.min(cdCap, red)));
      }
    }));

    const REWARD_EXCLUDED_REASONS = new Set([
      "purchase",
      "admin",
      "rpg_respec",
      "selftest",
      "quest",
      "refund",
      "api",
      "happy_hour",
      "selftest_restore",
    ]);
    track(core.on("credits_change_pre", (ev) => {
      if (!ev || !(num(ev.delta, 0) > 0)) return;
      if (REWARD_EXCLUDED_REASONS.has(ev.reason)) return;
      const profile = profiles.getProfile(ev.playerId);
      if (!profile) return;
      // Team-scoped: only the tree matching the player's CURRENT team applies,
      // so both trees can never stack to 2x the AP cap.
      const mult = num(
        computeTreeBonuses(profile, core.isZombie(ev.playerId) ? "zombie" : "human").stats.ap_mult,
        0
      );
      if (mult > 0) ev.delta = Math.floor(ev.delta * (1 + mult));
    }));

    track(core.on("xp_change_pre", (ev) => {
      if (!ev || !(num(ev.delta, 0) > 0)) return;
      if (REWARD_EXCLUDED_REASONS.has(ev.reason)) return;
      const profile = profiles.getProfile(ev.playerId);
      if (!profile) return;
      const mult = num(
        computeTreeBonuses(profile, core.isZombie(ev.playerId) ? "zombie" : "human").stats.xp_mult,
        0
      );
      if (mult > 0) ev.delta = Math.floor(ev.delta * (1 + mult));
    }));

    // regen_hps: 1 Hz heal for zombies out of combat for >= 4.0s
    track(core.on("tick_1hz", () => {
      const tok = reze.perf.begin("rpg.tick_1hz");
      try {
        const now = reze.server.gameTime;
        // Bail via O(1) JS team/combat/HP guards before crossing into C++
        // players.byId(), profiles.getProfile(), or computeTreeBonuses().
        const maxPlayers = Math.min(reze.server.maxPlayers, 32);
        for (let id = 1; id <= maxPlayers; id++) {
          if (!core.isZombie(id)) continue;
          if (now - num(lastDamageTakenAt.get(id), -1000) < 4.0) continue;
          const p = reze.players.byId(id);
          if (!p || !p.connected || !p.alive || p.bot || p.hltv) continue;
          if (p.health >= p.maxHealth) continue;
          const profile = profiles.getProfile(id);
          if (!profile) continue;
          // Zombie-only stat: regen_hps never bleeds in from the human tree.
          const { stats } = computeTreeBonuses(profile, "zombie");
          const regen = num(stats.regen_hps, 0);
          if (regen <= 0) continue;
          p.health = Math.min(p.maxHealth, p.health + regen);
        }
      } finally {
        reze.perf.end(tok);
      }
    }));

    // blood_rush + plague_lord on infection (attacker side)
    track(core.on("infect_post", (ev) => {
      const attackerId = resolveId(ev.attackerId, ev.attacker);
      if (attackerId < 1 || !core.isZombie(attackerId)) return;
      const profile = profiles.getProfile(attackerId);
      if (!profile) return;
      // blood_rush / plague_lord are zombie-tree keystone perks: scope to the
      // zombie tree so human-tree perks cannot leak across teams.
      const { perks } = computeTreeBonuses(profile, "zombie");
      if (perks.has("blood_rush")) {
        classes.addModifier(attackerId, classes.Stat.SPEED, "rpg_blood_rush", "ADD", 40, 3.5, 50);
        classes.addModifier(attackerId, classes.Stat.KNOCKBACK_TAKEN, "rpg_blood_rush", "MUL", 0.8, 3.5, 50);
      }
      if (perks.has("plague_lord")) {
        const ap = reze.players.byId(attackerId);
        if (!ap) return;
        for (const other of reze.players.alive()) {
          if (!core.isZombie(other.id) || other.id === attackerId) continue;
          const dx = other.origin.x - ap.origin.x;
          const dy = other.origin.y - ap.origin.y;
          const dz = other.origin.z - ap.origin.z;
          if (Math.sqrt(dx * dx + dy * dy + dz * dz) > 220) continue;
          const heal = Math.round(Math.max(150, other.maxHealth * 0.08));
          other.health = Math.min(other.maxHealth, other.health + heal);
        }
      }
    }));
}

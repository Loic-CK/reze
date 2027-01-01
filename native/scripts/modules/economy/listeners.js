import * as i18n from "../../core/i18n.js";
import { stripQuotes } from "./model.js";

export function registerEconomyListeners({
  track,
  reze,
  cfg,
  core,
  records,
  getConfig,
  loadEconomyConfig,
  ensureRecord,
  isValidSlotId,
  resolveSlotId,
  savePlayer,
  saveAllPlayers,
  addCredits,
  addXp,
  getCredits,
  getLevel,
  getXp,
  getNextLevelXp,
}) {
  function showBalanceChat(player) {
    if (!player || !player.connected) return;
    const cr = getCredits(player.id);
    const lvl = getLevel(player.id);
    const xp = getXp(player.id);
    const nextXp = getNextLevelXp(player.id);
    player.chat(
      i18n.t(player.id, "economy.balance_chat", {
        currency: getConfig().currencyName,
        credits: cr,
        level: lvl,
        xp,
        nextXp,
      })
    );
  }

  track(cfg.onReload(() => {
    loadEconomyConfig();
  }));

  track(reze.on("player_putinserver", (player) => {
    records.delete(player.id);
    ensureRecord(player.id);
  }));

  track(reze.on("player_disconnect", (ev) => {
    savePlayer(ev.playerId);
    records.delete(ev.playerId);
  }));

  track(reze.on("map_end", () => {
    saveAllPlayers();
    if (typeof reze.server?.flushFileWrites === "function") {
      reze.server.flushFileWrites();
    }
  }));

  track(core.on("round_start", () => {
    for (const rec of records.values()) {
      rec.dmgPool = 0;
      rec.xpDmgPool = 0;
      rec.lastTriggerReward = 0;
    }
  }));

  track(core.on("damage_dealt", (ev) => {
    const attackerId = resolveSlotId(ev.attackerId, ev.attacker);
    const damage = Number(ev.damage || 0);
    if (!isValidSlotId(attackerId) || damage <= 0) return;
    const rec = ensureRecord(attackerId);
    if (!rec) return;
    const config = getConfig();

    if (config.damageThreshold > 0 && config.rewardDamage > 0) {
      rec.dmgPool += damage;
      const steps = Math.floor(rec.dmgPool / config.damageThreshold);
      if (steps > 0) {
        rec.dmgPool -= steps * config.damageThreshold;
        addCredits(attackerId, steps * config.rewardDamage, "damage", false);
      }
    }

    if (config.xpDamageThreshold > 0 && config.xpDamage > 0) {
      rec.xpDmgPool += damage;
      const xpSteps = Math.floor(rec.xpDmgPool / config.xpDamageThreshold);
      if (xpSteps > 0) {
        rec.xpDmgPool -= xpSteps * config.xpDamageThreshold;
        addXp(attackerId, xpSteps * config.xpDamage, "damage");
      }
    }
  }));

  track(core.on("assist", (ev) => {
    const assisterId = resolveSlotId(ev.assisterId, ev.assister);
    if (!isValidSlotId(assisterId)) return;
    const { rewardAssist } = getConfig();
    if (rewardAssist > 0) addCredits(assisterId, rewardAssist, "assist", true);
  }));

  track(core.on("infect_post", (ev) => {
    const reason = ev.reason ?? 0;
    if (reason !== core.InfectReason.CLAW && reason !== core.InfectReason.GRENADE) return;
    const attackerId = resolveSlotId(ev.attackerId, ev.attacker);
    const victimId = resolveSlotId(ev.victimId, ev.victim);
    if (!isValidSlotId(attackerId) || attackerId === victimId) return;
    const { rewardInfect, xpInfect } = getConfig();
    if (rewardInfect > 0) addCredits(attackerId, rewardInfect, "infect", true);
    if (xpInfect > 0) addXp(attackerId, xpInfect, "infect");
  }));

  track(core.on("player_killed_post", (ev) => {
    if (core.getState() !== core.State.ACTIVE) return;
    const attackerId = resolveSlotId(ev.attackerId, ev.attacker);
    const victimId = resolveSlotId(ev.victimId, ev.victim);
    if (!isValidSlotId(attackerId) || attackerId === victimId) return;
    const attTeam = core.getTeam(attackerId);
    const vicTeam = core.getTeam(victimId);
    if (attTeam === core.Team.NONE || attTeam === vicTeam) return;
    const { rewardKill, xpKill } = getConfig();
    if (rewardKill > 0) addCredits(attackerId, rewardKill, "kill", true);
    if (xpKill > 0) addXp(attackerId, xpKill, "kill");
  }));

  track(core.on("trigger_activated", (ev) => {
    const { rewardTrigger, xpTrigger } = getConfig();
    if (rewardTrigger <= 0 && xpTrigger <= 0) return;
    if (!(ev.entityId > 0)) return;
    const activatorId = resolveSlotId(ev.activatorId, ev.activator);
    if (!isValidSlotId(activatorId)) return;
    if (!core.isHuman(activatorId)) return; // zombies/spectators cannot farm trigger rewards
    const ap = reze.players.byId(activatorId);
    if (!ap || !ap.connected || !ap.alive) return;
    const rec = ensureRecord(activatorId);
    if (!rec) return;
    const now = reze.server.gameTime;
    if (now - rec.lastTriggerReward < 2.0) return;
    rec.lastTriggerReward = now;

    const ruleReward = Number(ev.reward || 0);
    const cr = rewardTrigger + ruleReward;
    if (cr > 0) addCredits(activatorId, cr, "trigger", true);
    if (xpTrigger > 0) addXp(activatorId, xpTrigger, "trigger");
  }));

  track(core.on("boss_killed", (ev) => {
    const killerId = resolveSlotId(ev.killerId, ev.killer);
    if (isValidSlotId(killerId)) {
      const { rewardBossKill, xpBossKill } = getConfig();
      if (rewardBossKill > 0) addCredits(killerId, rewardBossKill, "boss_kill", true);
      if (xpBossKill > 0) addXp(killerId, xpBossKill, "boss_kill");
    }
  }));

  track(core.on("round_end", (ev) => {
    const reason = ev.reason;
    const isEscape = reason === core.WinReason.HUMANS_ESCAPED || reason === "humans_escaped";
    const isSurvive = reason === core.WinReason.HUMANS_SURVIVED || reason === "humans_survived";

    if (isEscape || isSurvive) {
      const { rewardEscape, xpEscape, rewardSurvive, xpSurvive } = getConfig();
      for (const p of reze.players.alive()) {
        if (!core.isHuman(p.id)) continue;
        if (isEscape) {
          if (rewardEscape > 0) addCredits(p.id, rewardEscape, "escape", true);
          if (xpEscape > 0) addXp(p.id, xpEscape, "escape");
        } else {
          if (rewardSurvive > 0) addCredits(p.id, rewardSurvive, "survive", true);
          if (xpSurvive > 0) addXp(p.id, xpSurvive, "survive");
        }
      }
    }

    saveAllPlayers();
  }));

  track(reze.on("client_command", (ev) => {
    const cmd = (ev.command || "").toLowerCase();
    if (cmd === "reze_credits") {
      showBalanceChat(ev.player);
      ev.cancel();
      return;
    }

    if (cmd === "say" || cmd === "say_team") {
      const text = stripQuotes(ev.args || "").toLowerCase();
      if (
        text === "/credits" ||
        text === "!credits" ||
        text === "/ammo" ||
        text === "!ammo" ||
        text === "/ap" ||
        text === "!ap" ||
        text === "/xp" ||
        text === "!xp" ||
        text === "/level" ||
        text === "!level" ||
        text === "/lvl" ||
        text === "!lvl" ||
        text === "/money" ||
        text === "!money" ||
        text === "/bal" ||
        text === "!bal"
      ) {
        showBalanceChat(ev.player);
        ev.cancel();
      }
    }
  }));
}

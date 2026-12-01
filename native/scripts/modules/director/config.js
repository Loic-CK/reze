export function readDirectorConfig({
  get,
  ensureProfile,
  toTriggerRules,
  toBossRules,
  applySemiclip,
}) {
  const enabled = Boolean(get("director.semiclip.enabled", true));
  const rawMode = String(get("director.semiclip.mode", "all")).toLowerCase();
  const humansOnly = Boolean(get("director.semiclip.humans_only", false));
  let semiclipEnabled = enabled;
  let semiclipMode;

  if (!semiclipEnabled || rawMode === "off" || rawMode === "none") {
    semiclipMode = "off";
    semiclipEnabled = false;
  } else if (rawMode === "humans" || humansOnly) {
    semiclipMode = "humans";
  } else {
    semiclipMode = "all";
  }
  applySemiclip(semiclipEnabled, semiclipMode);

  const announceButtons = Boolean(
    get("director.triggers.announce_buttons", get("director.announce_buttons", true))
  );
  const announceTriggers = Boolean(
    get("director.triggers.announce_triggers", get("director.announce_triggers", true))
  );
  const autoParseGameText = Boolean(
    get("director.triggers.auto_parse_game_text", get("director.auto_defend_extract", true))
  );
  const defaultTriggerCooldown = Number(
    get("director.triggers.button_cooldown", get("director.trigger_cooldown", 5.0))
  );
  const defendDefaultLabel = String(get("director.defend.default_label", "DEFEND"));

  const unstuckEnabled = Boolean(get("director.unstuck.enabled", true));
  const unstuckCooldown = Number(get("director.unstuck.cooldown", 5.0));

  const lateJoinEnabled = Boolean(get("director.late_join.enabled", true));
  const lateJoinGrace = Number(get("director.late_join.grace_seconds", 10.0));

  const afkEnabled = Boolean(get("director.afk.enabled", true));
  const afkIgnoreBots = Boolean(get("director.afk.ignore_bots", true));
  const afkSeconds = Number(
    get("director.afk.seconds", get("director.afk_seconds", 45.0))
  );
  const afkWarnSeconds = Number(get("director.afk.warn_seconds", 10.0));
  const afkAction = String(get("director.afk.action", "infect")).toLowerCase();

  let rawRules = get("director.triggers.rules", null);
  if (rawRules === null || rawRules === undefined) {
    const bare = get("director.triggers", null);
    if (Array.isArray(bare)) rawRules = bare;
  }
  const triggerRules = [];
  if (Array.isArray(rawRules)) {
    for (const r of rawRules) {
      if (!r || typeof r !== "object" || !r.targetname) continue;
      triggerRules.push({
        targetname: String(r.targetname).toLowerCase(),
        label: String(r.label ?? r.message ?? r.targetname),
        defendSeconds: Number(r.defend_seconds ?? r.defend ?? 0),
        stage: Number(r.stage ?? 0),
        stageName: String(r.stage_name || ""),
        isEscape: Boolean(r.is_escape ?? r.escape ?? false),
        oncePerRound: Boolean(r.once_per_round ?? false),
        cooldown: Number(r.cooldown ?? defaultTriggerCooldown),
        reward: Number(r.reward ?? 0),
      });
    }
  }

  const prof = ensureProfile();
  if (prof) {
    for (const pr of toTriggerRules(prof)) {
      if (!triggerRules.some((r) => r.targetname === pr.targetname)) triggerRules.push(pr);
    }
  }

  const rawBosses = get("director.bosses", []);
  const mapBossRules = [];
  if (Array.isArray(rawBosses)) {
    for (const b of rawBosses) {
      if (!b || typeof b !== "object" || !b.targetname) continue;
      mapBossRules.push({
        targetname: String(b.targetname).toLowerCase(),
        name: String(b.name || b.targetname),
        baseHp: Number(b.base_hp ?? 5000),
        hpPerHuman: Number(b.hp_per_human ?? 500),
      });
    }
  }

  if (prof) {
    for (const pb of toBossRules(prof)) {
      if (!mapBossRules.some((b) => b.targetname === pb.targetname)) mapBossRules.push(pb);
    }
  }

  return {
    announceButtons,
    announceTriggers,
    autoParseGameText,
    defaultTriggerCooldown,
    defendDefaultLabel,
    unstuckEnabled,
    unstuckCooldown,
    lateJoinEnabled,
    lateJoinGrace,
    afkEnabled,
    afkIgnoreBots,
    afkSeconds,
    afkWarnSeconds,
    afkAction,
    triggerRules,
    mapBossRules,
  };
}

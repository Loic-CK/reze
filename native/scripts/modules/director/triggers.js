export function createTriggerProcessor({
  reze,
  core,
  i18n = null,
  getRules,
  getBspObjective,
  isEscapeZone,
  getAnnounceButtons,
  getAnnounceTriggers,
  getDefaultCooldown,
  startDefend,
  setStage,
  triggerEscapeWin,
}) {
  const cooldowns = new Map();
  const firedThisRound = new Set();

  function findRule(targetname) {
    if (!targetname) return null;
    const lower = targetname.toLowerCase();
    return getRules().find((r) => r.targetname === lower) || null;
  }

  function handle(ent, activatorId, kind) {
    if (!ent || !ent.valid) return;

    const preEv = {
      entity: ent,
      activatorId,
      kind,
      cancelled: false,
      cancel() {
        this.cancelled = true;
      },
    };
    core.emit("map_trigger_pre", preEv);
    if (preEv.cancelled) return;

    const now = reze.server.gameTime;
    const tn = ent.targetname || "";
    const rule = findRule(tn);
    const bspObj = tn ? getBspObjective(tn.toLowerCase()) : null;

    const activator =
      activatorId >= 1 && activatorId <= reze.server.maxPlayers
        ? reze.players.byId(activatorId)
        : null;
    const activatorAlive = Boolean(activator && activator.connected && activator.alive);

    if (isEscapeZone(ent.id)) {
      if (activatorAlive && core.isHuman(activatorId)) {
        triggerEscapeWin(activatorId);
      }
      return;
    }

    const defendSecs =
      rule && rule.defendSeconds > 0
        ? rule.defendSeconds
        : bspObj && bspObj.defendSeconds > 0
          ? bspObj.defendSeconds
          : 0;

    const manualEscape = Boolean(rule && rule.source !== "bsp" && rule.isEscape);
    const autoEscape = Boolean(
      ((rule && rule.isEscape) || (bspObj && bspObj.isEscape)) && defendSecs <= 0
    );
    // Escape-only objectives are human-win triggers: a non-human activator
    // must be ignored BEFORE recording cooldowns/firedThisRound or emitting
    // trigger_activated, otherwise zombies could brick once_per_round escape
    // triggers for the rest of the round.
    if ((manualEscape || autoEscape) && !(activatorAlive && core.isHuman(activatorId))) {
      return;
    }

    const cdKey = `${kind}:${ent.id}`;
    if (rule && rule.oncePerRound && firedThisRound.has(cdKey)) {
      return;
    }
    const nextAllowed = cooldowns.get(cdKey) || 0;
    if (now < nextAllowed) {
      return;
    }

    const cooldown = rule ? rule.cooldown : getDefaultCooldown();
    cooldowns.set(cdKey, now + Math.max(0.5, cooldown));
    if (rule && rule.oncePerRound) {
      firedThisRound.add(cdKey);
    }

    const label = rule
      ? rule.label
      : bspObj && bspObj.label
        ? bspObj.label
        : tn || (kind === "button" ? "Button" : "Trigger");

    const shouldAnnounce =
      rule !== null ||
      (kind === "button" && getAnnounceButtons() && tn.length > 0) ||
      (kind === "trigger" && getAnnounceTriggers());

    if (shouldAnnounce) {
      if (i18n) {
        if (activatorAlive) {
          i18n.broadcastChat("director.button_by", { name: activator.name, label });
        } else {
          i18n.broadcastChat("director.button_anon", { label });
        }
      } else if (activatorAlive) {
        reze.hud.chat(0, `^4[ReZE]^1 ^3${activator.name}^1 activated ^4${label}^1!`);
      } else {
        reze.hud.chat(0, `^4[ReZE]^1 Trigger activated: ^4${label}^1!`);
      }
    }

    core.emit("trigger_activated", {
      entityId: ent.id,
      activatorId: activatorAlive ? activator.id : 0,
      targetname: tn,
      message: label,
      reward: rule ? rule.reward : 0,
    });

    if (defendSecs > 0) {
      startDefend(label, defendSecs, activatorAlive ? activator.id : 0);
    }

    if (rule && rule.stage > 0) {
      setStage(rule.stage, rule.stageName || `Stage ${rule.stage}`);
    }

    if (manualEscape || autoEscape) {
      if (activatorAlive && core.isHuman(activator.id)) {
        triggerEscapeWin(activator.id);
      }
    }
  }

  function resetRound() {
    cooldowns.clear();
    firedThisRound.clear();
  }

  return { handle, findRule, resetRound };
}

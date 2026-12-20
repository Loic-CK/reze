import * as i18n from "../../core/i18n.js";

export function createBossRuntimeModule({ deps, helpers, constants, state, presets, zones, lifecycle }) {
  const { reze, cfg, core, hud, admin, zoneEditor, objectives, abilities } = deps;
  const { numOrUndef, centroidOf, stripQuotes, tokenizeArgs, outPrint, hasBossApi, precacheAssets } = helpers;
  const { TRIGGER_MODES } = constants;
  const PRESETS = presets;

  const bossSummaryProvider = () => {
    for (const boss of state.activeBosses.values()) {
      if (boss.state === "active" && boss.curHp > 0 && boss.maxHp > 0) {
        return {
          active: true,
          name: boss.preset.name,
          hp: boss.curHp,
          maxHp: boss.maxHp,
          enraged: boss.enraged === true,
        };
      }
    }
    return null;
  };
  function cmdStart(actorId, args) {
    if (actorId > 0 && !admin.isAdmin(actorId)) {
      outPrint(actorId, "[ReZE Bosses] You do not have access to this command.");
      return;
    }
    const a = String(args[0] || "").trim().toLowerCase();
    let boss = null;
    const zone = a ? zones.getZoneById(a) : null;
    if (zone) {
      state.firedZoneIds.add(zone.id);
      boss = lifecycle.spawnBoss(zone);
    } else if (a && PRESETS[a]) {
      const humans = reze.players.alive().filter((p) => core.isHuman(p.id));
      const c = centroidOf(humans.map((p) => p.origin)) || { x: 0, y: 0, z: 0 };
      boss = lifecycle.spawnBoss({ preset: a, origin: c, floorZ: c.z - 36, arenaRadius: 420 });
    } else {
      const z = state.bossZones[0] || null;
      if (z) {
        state.firedZoneIds.add(z.id);
        boss = lifecycle.spawnBoss(z);
      } else {
        const humans = reze.players.alive().filter((p) => core.isHuman(p.id));
        const c = centroidOf(humans.map((p) => p.origin)) || { x: 0, y: 0, z: 0 };
        boss = lifecycle.spawnBoss({ preset: "gargantua", origin: c, floorZ: c.z - 36, arenaRadius: 420 });
      }
    }
    if (boss) {
      outPrint(actorId, `[ReZE Bosses] ${boss.preset.name} spawned (ent=${boss.entId}, ${boss.maxHp} HP).`);
      i18n.broadcastChat("events.boss_admin_spawned", { name: boss.preset.name });
    } else {
      outPrint(actorId, "[ReZE Bosses] Could not spawn a boss (disabled, native boss API missing, or unknown zone/preset).");
    }
  }

  function cmdStartHere(actorId, args) {
    if (actorId === 0) {
      outPrint(0, "[ReZE Bosses] reze_boss_here must be run by an in-game admin.");
      return;
    }
    if (!admin.isAdmin(actorId)) {
      outPrint(actorId, "[ReZE Bosses] You do not have access to this command.");
      return;
    }
    const presetArg = String(args[0] || "").trim().toLowerCase();
    const boss = lifecycle.spawnBossAtPlayer(actorId, presetArg && PRESETS[presetArg] ? { preset: presetArg } : {});
    if (boss) {
      outPrint(actorId, `[ReZE Bosses] ${boss.preset.name} spawned here (ent=${boss.entId}, ${boss.maxHp} HP).`);
      i18n.broadcastChat("events.boss_admin_spawned_pos", { name: boss.preset.name });
    } else {
      outPrint(actorId, "[ReZE Bosses] Could not spawn here (disabled, native boss API missing, or you are not connected).");
    }
  }

  function cmdStop(actorId) {
    if (actorId > 0 && !admin.isAdmin(actorId)) {
      outPrint(actorId, "[ReZE Bosses] You do not have access to this command.");
      return;
    }
    const n = state.activeBosses.size;
    lifecycle.despawnAllBosses();
    outPrint(actorId, `[ReZE Bosses] ${n} boss(es) despawned.`);
    i18n.broadcastChat("events.boss_admin_removed");
  }

  function cmdCast(actorId, args) {
    if (actorId > 0 && !admin.isAdmin(actorId)) {
      outPrint(actorId, "[ReZE Bosses] You do not have access to this command.");
      return;
    }
    const abilityKey = String(args[0] || "").trim().toLowerCase();

    let targetBoss = null;
    for (const b of state.activeBosses.values()) {
      if (b.state === "active") {
        targetBoss = b;
        break;
      }
    }
    if (!targetBoss) {
      outPrint(actorId, "[ReZE Bosses] No active boss to cast on.");
      return;
    }

    let targetPlayer = null;
    const explicitId = Number(args[1]);
    if (Number.isFinite(explicitId) && explicitId >= 1) {
      const p = reze.players.byId(explicitId);
      if (p && p.connected && p.alive) targetPlayer = p;
    }
    if (!targetPlayer) {
      const ent = reze.entities.byId(targetBoss.entId);
      const pos = ent && ent.valid ? ent.origin : targetBoss.origin;
      let best = Infinity;
      for (const p of reze.players.alive()) {
        if (!core.isHuman(p.id)) continue;
        const d = reze.vec.distance(p.origin, pos);
        if (d < best) {
          best = d;
          targetPlayer = p;
        }
      }
    }

    // Validate against the live ability registry (built-ins + custom
    // registered abilities), not the static built-in list.
    const abilityKeys =
      typeof abilities.getAbilityKeys === "function"
        ? abilities.getAbilityKeys()
        : abilities.ABILITY_KEYS;
    if (!abilityKeys.includes(abilityKey)) {
      outPrint(
        actorId,
        `[ReZE Bosses] Unknown ability '${abilityKey || "(none)"}'. Available: ${abilityKeys.join(", ")}`
      );
      return;
    }
    const ok = abilities.triggerBossAbility(targetBoss, abilityKey, targetPlayer);
    if (ok) {
      outPrint(
        actorId,
        `[ReZE Bosses] ${targetBoss.preset.name} (ent=${targetBoss.entId}) cast '${abilityKey}'` +
          (targetPlayer ? ` at ${targetPlayer.name || "#" + targetPlayer.id}` : "") +
          "."
      );
      i18n.broadcastChat("events.boss_unleashes", { name: targetBoss.preset.name, ability: abilityKey });
    } else {
      outPrint(actorId, `[ReZE Bosses] Could not cast '${abilityKey}' (boss busy or ability on cooldown).`);
    }
  }

  function printStatus(actorId) {
    const lines = [];
    lines.push("===== Boss Arena Status =====");
    lines.push(`Enabled: ${lifecycle.isEnabled()} | Native boss API: ${hasBossApi() ? "yes" : "no"}`);
    lines.push(`Zones: ${state.bossZones.length} | Registered zone types: ${zoneEditor.getRegisteredZoneTypes().join(", ")}`);
    lines.push(`Active bosses: ${state.activeBosses.size}`);
    for (const b of state.activeBosses.values()) {
      const abState = abilities.getBossAbilityState(b.entId);
      const aiState = lifecycle.getBossAiState(b.entId);
      lines.push(
        `  ent=${b.entId} ${b.preset.name} [${b.state}]${b.enraged ? " ENRAGED" : ""} HP=${b.curHp}/${b.maxHp} arena=${Math.round(b.arenaRadius)} ` +
          `zone=${b.zoneId || "-"}${b.testMode ? " (test)" : ""}` +
          (abState ? ` ability=${JSON.stringify(abState)}` : "") +
          (aiState ? ` ai=${aiState.state} p${aiState.phase} tgt=#${aiState.targetId}` : "")
      );
    }
    lines.push("=============================");
    for (const line of lines) outPrint(actorId, line);

    if (actorId > 0) {
      const p = reze.players.byId(actorId);
      if (p && p.connected) {
        p.chat(
          state.activeBosses.size > 0
            ? `^4[ReZE]^1 Bosses active: ${state.activeBosses.size} (see console for details).`
            : `^4[ReZE]^1 No boss active. ${state.bossZones.length} boss zone(s) configured.`
        );
      }
    }
  }

  function handleChatBoss(id, args) {
    const sub = String(args[0] || "status").toLowerCase();
    if (admin.isAdmin(id)) {
      if (sub === "start") {
        cmdStart(id, args.slice(1));
      } else if (sub === "here") {
        cmdStartHere(id, args.slice(1));
      } else if (sub === "stop") {
        cmdStop(id);
      } else if (sub === "cast") {
        cmdCast(id, args.slice(1));
      } else if (sub === "edit") {
        const ok = zoneEditor.enterEditor(id, "boss");
        outPrint(
          id,
          ok
            ? "[ReZE Bosses] Zone editor opened — set Point A (spawn), then Point B (arena edge)."
            : "[ReZE Bosses] Could not enter the zone editor."
        );
      } else {
        printStatus(id);
      }
    } else {
      printStatus(id);
    }
  }

  function cleanupBosses() {
    while (state.unsubs.length > 0) {
      const fn = state.unsubs.pop();
      try {
        if (typeof fn === "function") fn();
      } catch (_err) {
        // best-effort listener teardown
      }
    }
    lifecycle.despawnAllBosses();
    state.firedZoneIds.clear();
    zones.clearZoneTriggers();
    zones.recomputeZoneFlags();
    state.tickCounter = 0;
    state.initialized = false;
  }

  function initBosses() {
    if (state.initialized) return;
    state.initialized = true;

    const track = (unsub) => {
      if (typeof unsub === "function") state.unsubs.push(unsub);
    };

    precacheAssets();
    abilities.initBossAbilities();
    objectives.initBossObjectives();

    if (hud && typeof hud.registerBossSummaryProvider === "function") {
      hud.registerBossSummaryProvider(bossSummaryProvider);
    }

    zoneEditor.registerZoneType("boss", {
      label: "Boss Arena",
      storageNamespace: "boss_zones",
      pointALabel: "Set Point A (Boss Spawn) at Crosshair",
      pointBLabel: "Set Point B (Arena Edge) & Build Zone",
      createFromTwoPoints: zones.createBossZoneFromTwoPoints,
      normalize: zones.normalizeBossZone,
      renderWireframe: zones.renderBossZoneWireframe,
      getSummaryLines: zones.getZoneSummaryLines,
      nudgeZone: zones.nudgeBossZone,
      getTriggerModes: () => [...TRIGGER_MODES],
      getFineTuneItems: (zone, session) => zones.getFineTuneItems(zone, session),
      getSettingsItems: (zone, session) => zones.getSettingsItems(zone, session),
      onTestZone: zones.onTestZone,
      onZonesChanged: () => zones.reloadBossZones(),
      exportConfigObject: (zones) => ({ bosses: { zones } }),
      customMenuLabel: "Objectives, Gate & Patrol",
      getCustomMenuItems: (zone, session) => objectives.getBossObjectivesMenuItems(zone, session),
      onCustomMenuAction: (playerId, actionId, zone, session, aimPos) =>
        objectives.handleBossObjectivesMenuAction(playerId, actionId, zone, session, aimPos),
      renderDraftOverlay: (playerId, session, sprBeam, aimPos, drawLine) =>
        objectives.renderObjectivesDraftOverlay(playerId, session, sprBeam, aimPos, drawLine),
    });
    zones.reloadBossZones();

    track(reze.on("map_start", () => {
      lifecycle.despawnAllBosses();
      state.firedZoneIds.clear();
      zones.clearZoneTriggers();
      precacheAssets();
      zones.reloadBossZones();
    }));
    track(cfg.onReload(() => {
      zones.reloadBossZones();
    }));

    const resetRoundState = () => {
      lifecycle.despawnAllBosses();
      state.firedZoneIds.clear();
      zones.clearZoneTriggers();
      zones.recomputeZoneFlags();
    };
    track(core.on("round_end", resetRoundState));
    track(reze.on("map_end", resetRoundState));
    track(reze.on("before_reload", resetRoundState));
    track(core.on("round_start", () => {
      lifecycle.despawnAllBosses();
      state.firedZoneIds.clear();
      zones.rebuildZoneTriggers();
      zones.recomputeZoneFlags();
    }));

    track(reze.on("entity_touch", (ev) => {
      if (!lifecycle.isEnabled()) return;
      if (state.zoneTriggerBoxes.size === 0 && !state.hasBspZones) return;
      if (!ev || !ev.entity) return;
      const entId = ev.entity.id;
      const boxZoneId = state.zoneTriggerBoxes.get(entId);
      if (!boxZoneId && !state.hasBspZones) return;
      const toucherId = ev.other;
      const p = toucherId >= 1 && toucherId <= reze.server.maxPlayers ? reze.players.byId(toucherId) : null;
      if (!p || !p.connected || !p.alive || !core.isHuman(p.id)) return;
      if (zoneEditor.isEditing(p.id)) return;
      if (!zones.isTriggerStateAllowed(p)) return;
      if (boxZoneId) {
        const z = zones.getZoneById(boxZoneId);
        if (z) zones.scheduleZoneSpawn(z, p.id);
        return;
      }
      const matches = zones.findMatchingBspZones(ev.entity);
      for (const z of matches) {
        if (z.holdMapTrigger) {
          ev.cancel();
          if (typeof objectives.holdMapTriggerForZone === "function") {
            objectives.holdMapTriggerForZone(z, ev.entity, p.id);
          }
        }
        zones.scheduleZoneSpawn(z, p.id);
      }
    }));
    track(reze.on("entity_use", (ev) => {
      if (!lifecycle.isEnabled()) return;
      if (!ev || !ev.entity) return;
      const actId = ev.activator >= 1 && ev.activator <= reze.server.maxPlayers ? ev.activator : 0;
      const act = actId >= 1 ? reze.players.byId(actId) : null;
      if (act && zoneEditor.isEditing(act.id)) return;
      if (!zones.isTriggerStateAllowed(act)) return;
      const matches = zones.findMatchingBspZones(ev.entity);
      for (const z of matches) {
        if (z.holdMapTrigger) {
          ev.cancel();
          if (typeof objectives.holdMapTriggerForZone === "function") {
            objectives.holdMapTriggerForZone(z, ev.entity, actId);
          }
        }
        zones.scheduleZoneSpawn(z, actId);
      }
    }));
    track(reze.on("entity_breakable_killed", (ev) => {
      if (!lifecycle.isEnabled()) return;
      if (!ev || !ev.entity) return;
      const act = ev.attacker && ev.attacker.connected ? ev.attacker : null;
      if (act && zoneEditor.isEditing(act.id)) return;
      if (!zones.isTriggerStateAllowed(act)) return;
      for (const z of zones.findMatchingBspZones(ev.entity)) zones.scheduleZoneSpawn(z);
    }));

    track(core.on("trigger_activated", (ev) => {
      if (!lifecycle.isEnabled()) return;
      if (!ev) return;
      if (core.getState() !== core.State.ACTIVE) return;
      const tn = String(ev.targetname || "").toLowerCase();
      for (const z of state.bossZones) {
        if (z.trigger !== "final_hold") continue;
        if (z.bspTargetname && String(z.bspTargetname).toLowerCase() !== tn) continue;
        zones.scheduleZoneSpawn(z);
      }
    }));

    track(reze.on("boss_damage", (ev) => {
      if (!ev || ev.cancelled === true) return;
      const entId = typeof ev.entity === "number" ? ev.entity : ev.entity ? ev.entity.id : 0;
      const attackerId = typeof ev.attacker === "number" ? ev.attacker : ev.attacker ? ev.attacker.id : 0;
      const dmg = numOrUndef(ev.damage, 0) ?? 0;
      if (!(entId > 0) || dmg <= 0) return;
      lifecycle.damageBoss(entId, attackerId, dmg);
    }));

    track(reze.on("tick_10hz", lifecycle.onTick10Hz));

    if (!state.commandsRegistered) {
      state.commandsRegistered = true;
      reze.registerCommand("reze_boss_start", (args) => cmdStart(0, args));
      reze.registerCommand("reze_boss_here", () => cmdStartHere(0, []));
      reze.registerCommand("reze_boss_stop", () => cmdStop(0));
      reze.registerCommand("reze_boss_status", () => printStatus(0));
      reze.registerCommand("reze_boss_cast", (args) => cmdCast(0, args));
    }

    track(reze.on("client_command", (ev) => {
      const p = ev.player;
      if (!p || !p.connected || p.bot) return;

      const cmd = String(ev.command || "").toLowerCase();
      if (cmd === "reze_boss_start") {
        ev.cancel();
        cmdStart(p.id, tokenizeArgs(ev.args));
        return;
      }
      if (cmd === "reze_boss_here") {
        ev.cancel();
        cmdStartHere(p.id, tokenizeArgs(ev.args));
        return;
      }
      if (cmd === "reze_boss_stop") {
        ev.cancel();
        cmdStop(p.id);
        return;
      }
      if (cmd === "reze_boss_status") {
        ev.cancel();
        printStatus(p.id);
        return;
      }
      if (cmd === "reze_boss_cast") {
        ev.cancel();
        cmdCast(p.id, tokenizeArgs(ev.args));
        return;
      }

      if (cmd === "say" || cmd === "say_team") {
        const text = stripQuotes(ev.args || "").toLowerCase();
        if (text === "/boss" || text === "!boss") {
          ev.cancel();
          handleChatBoss(p.id, []);
        } else if (text.startsWith("/boss ") || text.startsWith("!boss ")) {
          ev.cancel();
          handleChatBoss(p.id, text.slice(6).trim().split(/\s+/));
        }
      }
    }));
  }

  return { initBosses, cleanupBosses };
}

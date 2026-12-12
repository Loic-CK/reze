import { isTriggerStateAllowed, stripQuotes, tokenizeArgs } from "./common.js";

export function createLifecycleModule(ctx) {
  const { reze, cfg, core, zoneEditor, state } = ctx;

  function initLasers() {
    if (state.initialized) return;
    state.initialized = true;

    ctx.modules.rendering.precacheAssets();

    // Zone Studio "laser" adapter: saved/triggered multi-zone corridors
    zoneEditor.registerZoneType("laser", ctx.modules.editor.createZoneAdapter());
    ctx.modules.storage.reloadMapZones();

    reze.on("map_start", () => {
      ctx.modules.rendering.precacheAssets();
      ctx.modules.storage.reloadMapZones();
    });
    cfg.onReload(() => {
      ctx.modules.storage.reloadMapZones();
    });

    // Clean stop on round end / map change / hot-reload (no rewards paid)
    core.on("round_end", () => {
      ctx.modules.control.stopGauntlet(false);
      state.firedZoneIds.clear();
      ctx.modules.storage.clearZoneTriggers();
      ctx.modules.storage.recomputeZoneFlags();
    });
    reze.on("map_end", () => {
      ctx.modules.control.stopGauntlet(false);
      state.firedZoneIds.clear();
      ctx.modules.storage.clearZoneTriggers();
      ctx.modules.storage.recomputeZoneFlags();
    });
    reze.on("before_reload", () => {
      ctx.modules.control.stopGauntlet(false);
      state.firedZoneIds.clear();
      ctx.modules.storage.clearZoneTriggers();
      ctx.modules.storage.recomputeZoneFlags();
    });
    core.on("round_start", () => {
      state.firedZoneIds.clear();
      ctx.modules.storage.rebuildZoneTriggers();
      ctx.modules.storage.recomputeZoneFlags();
    });

    // Multi-zone runtime triggers: proximity boxes (entity_touch + 10 Hz sweep)
    // and BSP trigger entities (entity_touch / entity_use / breakable kill)
    // fire their zone's gauntlet
    reze.on("entity_touch", (ev) => {
      // O(1) filters first — no native getters/player lookups on ordinary touches
      if (!ctx.modules.control.isEnabled()) return;
      if (state.zoneTriggerBoxes.size === 0 && !state.hasBspZones) return;
      if (!ev || !ev.entity) return;
      const entId = ev.entity.id;
      const boxZoneId = state.zoneTriggerBoxes.get(entId);
      if (!boxZoneId && !state.hasBspZones) return;
      const toucherId = ev.other;
      const p =
        toucherId >= 1 && toucherId <= reze.server.maxPlayers
          ? reze.players.byId(toucherId)
          : null;
      if (!p || !p.connected || !p.alive || !core.isHuman(p.id)) return;
      if (zoneEditor.isEditing(p.id)) return;
      if (!isTriggerStateAllowed(core, p)) return;
      if (boxZoneId) {
        const z = ctx.modules.storage.getZoneById(boxZoneId);
        if (z) ctx.modules.storage.scheduleZoneFire(z);
        return;
      }
      for (const z of ctx.modules.storage.findMatchingBspZones(ev.entity)) {
        ctx.modules.storage.scheduleZoneFire(z);
      }
    });
    reze.on("entity_use", (ev) => {
      if (!ctx.modules.control.isEnabled()) return;
      if (!ev || !ev.entity) return;
      const act =
        ev.activator >= 1 && ev.activator <= reze.server.maxPlayers
          ? reze.players.byId(ev.activator)
          : null;
      if (act && zoneEditor.isEditing(act.id)) return;
      if (!isTriggerStateAllowed(core, act)) return;
      for (const z of ctx.modules.storage.findMatchingBspZones(ev.entity)) {
        ctx.modules.storage.scheduleZoneFire(z);
      }
    });
    reze.on("entity_breakable_killed", (ev) => {
      if (!ctx.modules.control.isEnabled()) return;
      if (!ev || !ev.entity) return;
      const act = ev.attacker && ev.attacker.connected ? ev.attacker : null;
      if (act && zoneEditor.isEditing(act.id)) return;
      if (!isTriggerStateAllowed(core, act)) return;
      for (const z of ctx.modules.storage.findMatchingBspZones(ev.entity)) {
        ctx.modules.storage.scheduleZoneFire(z);
      }
    });

    // 10 Hz proximity_box trigger sweep (corridor walk-through detection)
    reze.on("tick_10hz", () => {
      const tok = reze.perf.begin("lasers.tick_10hz");
      try {
        ctx.modules.storage.checkProximityBoxTriggers();
      } finally {
        reze.perf.end(tok);
      }
    });

    // Native laser hit event (guarded: only meaningful once reze.lasers lands)
    reze.on("laser_hit", (ev) => {
      ctx.modules.collision.onLaserHit(ev);
    });

    // Server / RCON console commands
    reze.registerCommand("reze_laser_start", (args) => ctx.modules.menu.cmdStart(0, args));
    reze.registerCommand("reze_laser_stop", () => ctx.modules.menu.cmdStop(0));
    reze.registerCommand("reze_laser_status", () => ctx.modules.menu.printStatus(0));
    reze.registerCommand("reze_laser_here", () => ctx.modules.menu.cmdStartHere(0, []));

    // In-game client commands + /lasers chat
    reze.on("client_command", (ev) => {
      const p = ev.player;
      if (!p || !p.connected || p.bot) return;

      const cmd = String(ev.command || "").toLowerCase();
      if (cmd === "reze_laser_start") {
        ev.cancel();
        ctx.modules.menu.cmdStart(p.id, tokenizeArgs(ev.args));
        return;
      }
      if (cmd === "reze_laser_stop") {
        ev.cancel();
        ctx.modules.menu.cmdStop(p.id);
        return;
      }
      if (cmd === "reze_laser_status") {
        ev.cancel();
        ctx.modules.menu.printStatus(p.id);
        return;
      }
      if (cmd === "reze_laser_here") {
        ev.cancel();
        ctx.modules.menu.cmdStartHere(p.id, tokenizeArgs(ev.args));
        return;
      }

      if (cmd === "say" || cmd === "say_team") {
        const text = stripQuotes(ev.args || "").toLowerCase();
        if (text === "/lasers" || text === "!lasers") {
          ev.cancel();
          ctx.modules.menu.handleChatLasers(p.id, []);
        } else if (text.startsWith("/lasers ") || text.startsWith("!lasers ")) {
          ev.cancel();
          ctx.modules.menu.handleChatLasers(p.id, text.slice(7).trim().split(/\s+/));
        }
      }
    });
  }

  return { initLasers };
}

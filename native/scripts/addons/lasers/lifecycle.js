import { isTriggerStateAllowed } from "./common.js";

export function createLifecycleModule(ctx) {
  const { reze, cfg, commands, core, zoneEditor, state } = ctx;
  const unsubs = [];

  const track = (unsub) => {
    if (typeof unsub === "function") unsubs.push(unsub);
  };

  function resetActiveLasers() {
    ctx.modules.control.stopGauntlet(false);
    state.firedZoneIds.clear();
    ctx.modules.storage.clearZoneTriggers();
    ctx.modules.storage.recomputeZoneFlags();
  }

  function initLasers() {
    if (state.initialized) return;
    state.initialized = true;

    ctx.modules.rendering.precacheAssets();

    // Zone Studio "laser" adapter: saved/triggered multi-zone corridors
    zoneEditor.registerZoneType("laser", ctx.modules.editor.createZoneAdapter());
    ctx.modules.storage.reloadMapZones();

    track(
      reze.on("map_start", () => {
        ctx.modules.rendering.precacheAssets();
        ctx.modules.storage.reloadMapZones();
      })
    );
    track(
      cfg.onReload(() => {
        ctx.modules.storage.reloadMapZones();
      })
    );

    // Clean stop on round end / map change (no rewards paid)
    track(core.on("round_end", resetActiveLasers));
    track(reze.on("map_end", resetActiveLasers));
    track(
      core.on("round_start", () => {
        state.firedZoneIds.clear();
        ctx.modules.storage.rebuildZoneTriggers();
        ctx.modules.storage.recomputeZoneFlags();
      })
    );

    // Multi-zone runtime triggers: proximity boxes (entity_touch + 10 Hz sweep)
    // and BSP trigger entities (entity_touch / entity_use / breakable kill)
    // fire their zone's gauntlet
    track(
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
      })
    );
    track(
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
      })
    );
    track(
      reze.on("entity_breakable_killed", (ev) => {
        if (!ctx.modules.control.isEnabled()) return;
        if (!ev || !ev.entity) return;
        const act = ev.attacker && ev.attacker.connected ? ev.attacker : null;
        if (act && zoneEditor.isEditing(act.id)) return;
        if (!isTriggerStateAllowed(core, act)) return;
        for (const z of ctx.modules.storage.findMatchingBspZones(ev.entity)) {
          ctx.modules.storage.scheduleZoneFire(z);
        }
      })
    );

    // 10 Hz proximity_box trigger sweep (corridor walk-through detection)
    track(
      reze.on("tick_10hz", () => {
        const tok = reze.perf.begin("lasers.tick_10hz");
        try {
          ctx.modules.storage.checkProximityBoxTriggers();
        } finally {
          reze.perf.end(tok);
        }
      })
    );

    // Native laser hit event (guarded: only meaningful once reze.lasers lands)
    track(
      reze.on("laser_hit", (ev) => {
        ctx.modules.collision.onLaserHit(ev);
      })
    );

    // Unified server, client-console, and chat commands
    track(
      commands.registerCommand({
        id: "lasers.start",
        console: ["reze_laser_start"],
        server: ["reze_laser_start"],
        adminOnly: true,
        description: "Start a laser gauntlet",
        usage: "reze_laser_start [durationSec] [normal|cataclysm]",
        handler: ({ playerId, args }) => ctx.modules.menu.cmdStart(playerId, args),
      })
    );
    track(
      commands.registerCommand({
        id: "lasers.stop",
        console: ["reze_laser_stop"],
        server: ["reze_laser_stop"],
        adminOnly: true,
        description: "Stop the active laser gauntlet",
        handler: ({ playerId }) => ctx.modules.menu.cmdStop(playerId),
      })
    );
    track(
      commands.registerCommand({
        id: "lasers.status",
        console: ["reze_laser_status"],
        server: ["reze_laser_status"],
        description: "Show laser gauntlet status",
        handler: ({ playerId }) => ctx.modules.menu.printStatus(playerId),
      })
    );
    track(
      commands.registerCommand({
        id: "lasers.here",
        console: ["reze_laser_here"],
        server: ["reze_laser_here"],
        adminOnly: true,
        description: "Start a laser gauntlet at your position",
        usage: "reze_laser_here [durationSec] [normal|cataclysm]",
        handler: ({ playerId, args }) => ctx.modules.menu.cmdStartHere(playerId, args),
      })
    );
    track(
      commands.registerCommand({
        id: "lasers.chat",
        chat: ["lasers"],
        helpCategory: "custom",
        description: "Laser gauntlet status and admin controls",
        usage: "/lasers [status|start|here|stop|edit]",
        handler: ({ playerId, args }) => ctx.modules.menu.handleChatLasers(playerId, args),
      })
    );
  }

  function cleanupLasers() {
    for (const unsub of unsubs) {
      if (typeof unsub === "function") unsub();
    }
    unsubs.length = 0;
    resetActiveLasers();
    state.initialized = false;
  }

  return { initLasers, cleanupLasers };
}

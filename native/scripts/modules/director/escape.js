export function createEscapeController({ reze, core, i18n = null }) {
  const zoneIds = new Set();
  let triggeredThisRound = false;

  function restore(rawIds) {
    if (!Array.isArray(rawIds)) return;
    for (const rawId of rawIds) {
      const entId = Number(rawId) || 0;
      if (entId <= 0) continue;
      const ent = reze.entities.byId(entId);
      if (ent && ent.valid) zoneIds.add(entId);
    }
  }

  function clear() {
    for (const entId of zoneIds) {
      const ent = reze.entities.byId(entId);
      if (ent && ent.valid) {
        ent.remove();
      }
    }
    zoneIds.clear();
    reze.state.set("director.escapeZoneIds", [...zoneIds]);
  }

  function rebuild(zones, clearExisting = true) {
    if (clearExisting) clear();
    if (!Array.isArray(zones)) return;

    for (let i = 0; i < zones.length; i++) {
      const z = zones[i];
      if (!z || !z.mins || !z.maxs) continue;
      const mins = Array.isArray(z.mins)
        ? { x: Number(z.mins[0]), y: Number(z.mins[1]), z: Number(z.mins[2]) }
        : z.mins;
      const maxs = Array.isArray(z.maxs)
        ? { x: Number(z.maxs[0]), y: Number(z.maxs[1]), z: Number(z.maxs[2]) }
        : z.maxs;
      const label = String(z.label || `reze_escape_zone_${i}`);
      const ent = reze.entities.createTriggerBox(mins, maxs, label);
      if (ent && ent.valid) {
        zoneIds.add(ent.id);
      }
    }
    reze.state.set("director.escapeZoneIds", [...zoneIds]);
  }

  function create(mins, maxs, label = "ESCAPE") {
    const ent = reze.entities.createTriggerBox(mins, maxs, String(label || "ESCAPE"));
    if (ent && ent.valid) {
      zoneIds.add(ent.id);
      // Persist runtime escape zones so they survive hot-reloads.
      reze.state.set("director.escapeZoneIds", [...zoneIds]);
    }
    return ent && ent.valid ? ent.id : 0;
  }

  function triggerWin(activatorId = 0) {
    if (triggeredThisRound) return false;
    if (core.getState() !== core.State.ACTIVE) return false;

    const preEv = {
      activatorId,
      cancelled: false,
      cancel() {
        this.cancelled = true;
      },
    };
    core.emit("escape_pre", preEv);
    if (preEv.cancelled) {
      return false;
    }

    const ev = {
      activatorId,
      cancelled: false,
      cancel() {
        this.cancelled = true;
      },
    };
    core.emit("escape_triggered", ev);
    if (ev.cancelled) {
      return false;
    }
    triggeredThisRound = true;

    const p = activatorId >= 1 ? reze.players.byId(activatorId) : null;
    if (i18n) {
      if (p && p.connected) {
        i18n.broadcastChat("director.escape_by", { name: p.name });
      } else {
        i18n.broadcastChat("director.escape_anon");
      }
    } else if (p && p.connected) {
      reze.hud.chat(0, `^4[ReZE]^1 ^3${p.name}^1 triggered the escape! ^4Humans win!`);
    } else {
      reze.hud.chat(0, `^4[ReZE]^1 Escape triggered! ^4Humans win!`);
    }

    const ended = core.endRound(reze.WinStatus.CTs, core.WinReason.HUMANS_ESCAPED);
    if (ended) {
      for (const player of reze.players.alive()) {
        if (player && player.alive && player.connected && core.isZombie(player.id)) {
          player.kill(true);
        }
      }
    }
    return ended;
  }

  return {
    restore,
    clear,
    rebuild,
    create,
    contains: (entId) => zoneIds.has(entId),
    resetRound: () => {
      triggeredThisRound = false;
    },
    triggerWin,
  };
}

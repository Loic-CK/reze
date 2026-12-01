import { isTriggerStateAllowed, numOrUndef } from "./common.js";

export function createStorageModule(ctx) {
  function getMapZones() {
    return ctx.state.mapZones.slice();
  }

  function getZoneById(zoneId) {
    return ctx.state.mapZones.find((z) => z.id === zoneId) || null;
  }

  function exportMapZonesJson() {
    return JSON.stringify({ lasers: { zones: ctx.state.mapZones } }, null, 2);
  }

  function reloadMapZones() {
    let zones = [];
    try {
      const saved = ctx.zoneEditor.loadZones("laser");
      if (Array.isArray(saved) && saved.length > 0) {
        zones = saved.map((z, i) => ctx.modules.configuration.normalizeLaserZone(z, i));
      }
    } catch (err) {
      zones = [];
    }
    if (zones.length === 0) {
      const cfgZones = ctx.cfg.get("lasers.zones", null);
      if (Array.isArray(cfgZones) && cfgZones.length > 0) {
        zones = cfgZones.map((z, i) => ctx.modules.configuration.normalizeLaserZone(z, i));
      } else {
        const arenaCfg = ctx.cfg.get("lasers.arena", null);
        if (arenaCfg && typeof arenaCfg === "object") {
          zones = [
            ctx.modules.configuration.normalizeLaserZone(
              { ...arenaCfg, trigger: arenaCfg.trigger || "final_hold" },
              0
            ),
          ];
        }
      }
    }
    ctx.state.mapZones = zones;
    if (!ctx.state.gauntletActive) {
      ctx.state.firedZoneIds.clear();
    }
    rebuildZoneTriggers();
    recomputeZoneFlags();
    return ctx.state.mapZones;
  }

  function findMatchingBspZones(ent) {
    if (!ent) return [];
    const out = [];
    for (const z of ctx.state.mapZones) {
      if (z.trigger !== "bsp_trigger" || ctx.state.firedZoneIds.has(z.id)) continue;
      if (typeof ctx.zoneEditor.matchesBspSource === "function") {
        if (ctx.zoneEditor.matchesBspSource(z.bspTargetname, ent)) out.push(z);
      } else if (
        String(z.bspTargetname || "").toLowerCase() === String(ent.targetname || "").toLowerCase() &&
        ent.targetname
      ) {
        out.push(z);
      }
    }
    return out;
  }

  function recomputeZoneFlags() {
    let prox = 0;
    let bsp = false;
    for (const z of ctx.state.mapZones) {
      if (ctx.state.firedZoneIds.has(z.id)) continue;
      if (z.trigger === "proximity_box") prox++;
      else if (z.trigger === "bsp_trigger") bsp = true;
    }
    ctx.state.unfiredProxCount = prox;
    ctx.state.hasBspZones = bsp;
  }

  function checkProximityBoxTriggers(opts = {}) {
    if (!ctx.modules.control.isEnabled() || ctx.state.unfiredProxCount === 0) return;
    const o = opts && typeof opts === "object" ? opts : {};
    const alive = ctx.reze.players.alive();
    if (alive.length === 0) return;
    for (const z of ctx.state.mapZones) {
      if (z.trigger !== "proximity_box" || ctx.state.firedZoneIds.has(z.id)) continue;
      for (const p of alive) {
        if (!p.connected || !ctx.core.isHuman(p.id)) continue;
        if (ctx.zoneEditor.isEditing(p.id)) continue;
        if (!o.ignoreState && !isTriggerStateAllowed(ctx.core, p)) continue;
        const dx = p.origin.x - z.emitterOrigin.x;
        const dy = p.origin.y - z.emitterOrigin.y;
        const along = dx * z.forward.x + dy * z.forward.y;
        const across = dx * z.right.x + dy * z.right.y;
        if (along < -24 || along > z.sweepDistance + 24) continue;
        if (Math.abs(across) > z.halfWidth + 16) continue;
        if (p.origin.z < z.floorZ - 32 || p.origin.z > z.floorZ + 160) continue;
        scheduleZoneFire(z);
        break;
      }
    }
  }

  function clearZoneTriggers() {
    for (const tid of ctx.state.pendingTriggerTimers) {
      ctx.reze.clearTimer(tid);
    }
    ctx.state.pendingTriggerTimers.clear();
    for (const entId of ctx.state.zoneTriggerBoxes.keys()) {
      const ent = ctx.reze.entities.byId(entId);
      if (ent && ent.valid) ent.remove();
    }
    ctx.state.zoneTriggerBoxes.clear();
  }

  function rebuildZoneTriggers() {
    clearZoneTriggers();
    for (const z of ctx.state.mapZones) {
      if (z.trigger !== "proximity_box") continue;
      const e = z.emitterOrigin;
      const f = z.forward;
      const r = z.right;
      const hw = z.halfWidth;
      const sd = z.sweepDistance;
      const xs = [
        e.x - r.x * hw,
        e.x + r.x * hw,
        e.x + f.x * sd - r.x * hw,
        e.x + f.x * sd + r.x * hw,
      ];
      const ys = [
        e.y - r.y * hw,
        e.y + r.y * hw,
        e.y + f.y * sd - r.y * hw,
        e.y + f.y * sd + r.y * hw,
      ];
      const mins = { x: Math.min(...xs), y: Math.min(...ys), z: z.floorZ - 8 };
      const maxs = { x: Math.max(...xs), y: Math.max(...ys), z: z.floorZ + 96 };
      const ent = ctx.reze.entities.createTriggerBox(mins, maxs, "reze_laser_zone_" + z.id);
      if (ent && ent.id) {
        ctx.state.zoneTriggerBoxes.set(ent.id, z.id);
      }
    }
  }

  function scheduleZoneFire(z) {
    if (!z || ctx.state.firedZoneIds.has(z.id)) return;
    if (ctx.state.gauntletActive) return;
    ctx.state.firedZoneIds.add(z.id);
    recomputeZoneFlags();
    const delayMs = Math.max(0, numOrUndef(z.triggerDelaySec, 0) || 0) * 1000;
    if (delayMs <= 0) {
      ctx.modules.control.startGauntlet({ zoneId: z.id, intensity: z.intensity, durationSec: z.durationSec });
      return;
    }
    const tid = ctx.reze.setTimeout(() => {
      ctx.state.pendingTriggerTimers.delete(tid);
      ctx.modules.control.startGauntlet({ zoneId: z.id, intensity: z.intensity, durationSec: z.durationSec });
    }, delayMs);
    ctx.state.pendingTriggerTimers.add(tid);
  }

  return {
    getMapZones,
    getZoneById,
    exportMapZonesJson,
    reloadMapZones,
    findMatchingBspZones,
    recomputeZoneFlags,
    checkProximityBoxTriggers,
    clearZoneTriggers,
    rebuildZoneTriggers,
    scheduleZoneFire,
  };
}

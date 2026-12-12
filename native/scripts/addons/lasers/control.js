import { clamp, hasLasersApi, numOrUndef } from "./common.js";

export function createControlModule(ctx) {
  const { reze, cfg, core, econ, state } = ctx;

  function isEnabled() {
    return Boolean(cfg.get("lasers.enabled", true));
  }

  function isGauntletActive() {
    return state.gauntletActive;
  }

  function getGauntletState() {
    const remaining = state.gauntletActive
      ? Math.max(0, state.endsAt - reze.server.gameTime)
      : 0;
    return {
      active: state.gauntletActive,
      intensity: state.intensity,
      label: state.gauntletActive ? state.gauntletLabel : "",
      startedAt: state.startedAt,
      endsAt: state.endsAt,
      remaining,
      wavesSpawned: state.wavesSpawned,
      wavesCompleted: state.wavesCompleted,
      arena: state.arena,
      topDodgers: getTopDodgers(),
    };
  }

  function getTopDodgers() {
    const out = [];
    for (const [id, st] of state.playerStats.entries()) {
      const p = reze.players.byId(id);
      out.push({
        id,
        name: p && p.connected && p.name ? p.name : `Player #${id}`,
        dodged: st.dodged,
        hits: st.hits,
      });
    }
    out.sort((a, b) => b.dodged - a.dodged || a.hits - b.hits);
    return out;
  }

  function startGauntlet(opts = {}) {
    if (!isEnabled()) return false;
    if (!hasLasersApi(reze)) return false;
    if (state.gauntletActive) return false;

    const o = opts && typeof opts === "object" ? opts : {};

    let zone = null;
    if (!o.origin && !o.arena) {
      zone = o.zoneId
        ? ctx.modules.storage.getZoneById(o.zoneId)
        : state.mapZones.find((x) => x.trigger === "final_hold") || state.mapZones[0] || null;
    }
    const originArg = o.origin ?? (zone ? zone.origin : null);
    const arenaArg = o.arena ?? (zone ? zone : null);

    state.intensity =
      (o.intensity || (zone ? zone.intensity : "") || "normal") === "cataclysm"
        ? "cataclysm"
        : "normal";

    const cfgKey =
      state.intensity === "cataclysm" ? "lasers.duration_cataclysm" : "lasers.duration_normal";
    const defDur = state.intensity === "cataclysm" ? 22.0 : 18.0;
    const rawDur = numOrUndef(
      o.durationSec,
      o.duration,
      zone ? zone.durationSec : undefined,
      cfg.get(cfgKey, defDur),
      defDur
    );
    state.durationSec = o.manual === true ? clamp(rawDur, 3, 35) : clamp(rawDur, 15, 25);

    const rawTele = numOrUndef(
      o.telegraphSec,
      cfg.get("lasers.telegraph_seconds", 0.75),
      0.75
    );
    state.telegraphSec = Math.max(0.25, rawTele);

    state.arena = ctx.modules.configuration.calibrateArena(originArg, arenaArg);

    state.gauntletActive = true;
    state.gauntletLabel =
      state.intensity === "cataclysm" ? "CATACLYSM GAUNTLET" : "FINAL-HOLD GAUNTLET";
    state.startedAt = reze.server.gameTime;
    state.endsAt = state.startedAt + state.durationSec;
    state.wavesSpawned = 0;
    state.wavesCompleted = 0;
    state.waveCounter = 0;
    state.lastWaveIdx = -1;
    state.playerStats.clear();
    state.waveHitBy.clear();
    state.laserWave.clear();
    for (const p of reze.players.alive()) {
      if (core.isHuman(p.id)) state.playerStats.set(p.id, { dodged: 0, hits: 0 });
    }

    const bannerColor =
      state.intensity === "cataclysm"
        ? { r: 255, g: 40, b: 220 }
        : { r: 255, g: 60, b: 60 };
    ctx.modules.rendering.broadcastDhud(
      "LASER GAUNTLET ACTIVE! DODGE TO SURVIVE!",
      bannerColor,
      3.0
    );
    reze.hud.chat(
      0,
      `^4[ReZE]^1 ^3${state.gauntletLabel}^1 active for ^4${Math.round(state.durationSec)}s^1 — dodge the beams to survive!`
    );
    reze.sound.emitAt(state.arena.emitterOrigin, state.sndAlert, 0.9, 0.8, 0, 100);

    ctx.modules.rendering.scheduleWaves();

    const endId = reze.setTimeout(() => {
      state.activeTimers.delete(endId);
      stopGauntlet(true);
    }, state.durationSec * 1000);
    state.activeTimers.add(endId);

    reze.server.print(
      `[ReZE Lasers] Gauntlet started: intensity=${state.intensity} duration=${state.durationSec.toFixed(1)}s ` +
        `telegraph=${state.telegraphSec.toFixed(2)}s arena@(${Math.round(state.arena.origin.x)}, ${Math.round(state.arena.origin.y)}, ${Math.round(state.arena.origin.z)}) ` +
        `floorZ=${Math.round(state.arena.floorZ)} halfWidth=${Math.round(state.arena.halfWidth)} sweep=${Math.round(state.arena.sweepDistance)}`
    );
    return true;
  }

  function startGauntletAtPlayer(playerId, opts = {}) {
    const p = reze.players.byId(playerId);
    if (!p || !p.connected) return false;

    const yaw = ((Number(p.viewAngles?.y) || 0) * Math.PI) / 180.0;
    const look = { x: Math.cos(yaw), y: Math.sin(yaw), z: 0 };
    const origin = {
      x: p.origin.x + look.x * 220,
      y: p.origin.y + look.y * 220,
      z: p.origin.z,
    };
    const forward = { x: -look.x, y: -look.y, z: 0 };

    return startGauntlet({
      ...opts,
      manual: true,
      origin,
      arena: { ...(opts.arena || {}), origin, forward },
    });
  }

  function stopGauntlet(completed = false) {
    for (const id of state.activeTimers) {
      reze.clearTimer(id);
    }
    state.activeTimers.clear();

    // Remove only the gauntlet-owned beams tracked in laserWave; a global
    // reze.lasers.clear() would destroy unrelated lasers (e.g. active boss
    // sweeps tagged boss_laser).
    if (reze.lasers && typeof reze.lasers.remove === "function") {
      for (const lid of state.laserWave.keys()) {
        reze.lasers.remove(lid);
      }
    }

    const wasActive = state.gauntletActive;
    state.gauntletActive = false;
    state.waveHitBy.clear();
    state.laserWave.clear();

    if (completed && wasActive) {
      awardDodgers();
      reze.hud.chat(
        0,
        `^4[ReZE]^1 ^3${state.gauntletLabel || "LASER GAUNTLET"}^1 over — the arena is safe again!`
      );
    }
  }

  function awardDodgers() {
    const rewardAp = Math.max(
      0,
      Math.floor(numOrUndef(cfg.get("lasers.dodge_reward_ap", 10), 10))
    );
    const rewardXp = Math.max(
      0,
      Math.floor(numOrUndef(cfg.get("lasers.dodge_reward_xp", 25), 25))
    );

    for (const p of reze.players.alive()) {
      if (!core.isHuman(p.id)) continue;
      const st = state.playerStats.get(p.id);
      if (!st || st.dodged <= 0) continue;
      if (rewardAp > 0) econ.addCredits(p.id, rewardAp, "api", true);
      if (rewardXp > 0) econ.addXp(p.id, rewardXp, "laser_dodge");
      core.emit("laser_survived", { playerId: p.id, dodged: st.dodged });
    }

    const top = getTopDodgers().filter((t) => t.dodged > 0);
    if (top.length > 0) {
      const t = top[0];
      reze.hud.chat(
        0,
        `^4[ReZE]^1 Top Dodger: ^3${t.name}^1 — dodged ^4${t.dodged}^1 laser${t.dodged === 1 ? "" : "s"} (${t.hits} hit${t.hits === 1 ? "" : "s"})!`
      );
      ctx.modules.rendering.broadcastDhud(
        `TOP DODGER: ${t.name} (${t.dodged} dodges)`,
        { r: 255, g: 215, b: 40 },
        3.0,
        ctx.hud.BannerPriority.ROUND
      );
    }
  }

  return {
    isEnabled,
    isGauntletActive,
    getGauntletState,
    getTopDodgers,
    startGauntlet,
    startGauntletAtPlayer,
    stopGauntlet,
    awardDodgers,
  };
}

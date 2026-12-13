import { precacheSoundSafe } from "../../core/utils.js";
import {
  BEAM_DEFS,
  CATACLYSM_CYCLE,
  SND_ALERT,
  SND_SPARK,
  SND_TELEGRAPH,
  SPR_ENDCAP_GLOW,
  SPR_LASERBEAM,
  SPR_LIGHTNING,
  SPR_PLASMA_HALO,
  SPR_SHOCKWAVE,
  hasLasersApi,
} from "./common.js";

export function createRenderingModule(ctx) {
  const { reze, cfg, core, hud, state } = ctx;

  function precacheAssets() {
    state.sprLaser = reze.server.precacheModel(SPR_LASERBEAM);
    state.sprPlasmaHalo = reze.server.precacheModel(SPR_PLASMA_HALO);
    state.sprLightning = reze.server.precacheModel(SPR_LIGHTNING);
    state.sprEndcapGlow = reze.server.precacheModel(SPR_ENDCAP_GLOW);
    state.sprShockwave = reze.server.precacheModel(SPR_SHOCKWAVE);
    state.sndTelegraph = precacheSoundSafe(SND_TELEGRAPH, SND_ALERT);
    state.sndAlert = precacheSoundSafe(SND_ALERT, SND_TELEGRAPH);
    state.sndSpark = precacheSoundSafe(SND_SPARK, SND_ALERT);
  }

  function broadcastDhud(text, color, holdTime = 2.5, priority = hud.BannerPriority.SURVIVAL) {
    hud.showBanner(0, text, {
      priority,
      r: color?.r ?? 255,
      g: color?.g ?? 255,
      b: color?.b ?? 255,
      holdTime,
      fadeIn: 0.05,
      fadeOut: 0.3,
    });
  }

  function announcePrompt(text, color) {
    broadcastDhud(text, color, 1.2);
  }

  function waveKindFor(w) {
    if (state.intensity === "cataclysm") {
      return CATACLYSM_CYCLE[w % CATACLYSM_CYCLE.length];
    }
    if ((w + 1) % 3 === 0) return "DOUBLE_STAGGER";
    return w % 2 === 0 ? "LOW" : "HIGH";
  }

  function telegraphFx(color) {
    if (!state.arena) return;
    reze.fx.dlight(state.arena.emitterOrigin, 30, color, 10, 20);
    reze.sound.emitAt(state.arena.emitterOrigin, state.sndTelegraph, 0.9, 0.8, 0, 100);
    if (state.sprShockwave > 0) {
      reze.fx.beamCylinder(state.arena.emitterOrigin, 72, state.sprShockwave, {
        lifeTenths: 6,
        width: 14,
        noise: 0,
        color,
        brightness: 220,
        speed: 20,
      });
    }
  }

  function beamTiming() {
    const speed = state.intensity === "cataclysm" ? 410 : 340;
    return { speed, duration: state.arena ? state.arena.sweepDistance / speed + 0.15 : 0 };
  }

  function launchBeam(waveIdx, subKind, color, delayOffset, scheduleCompletion = true) {
    if (!state.arena || !hasLasersApi(reze)) return;
    const { speed, duration: beamDuration } = beamTiming();

    let startA;
    let startB;
    if (subKind === "DIAGONAL") {
      startA = {
        x: state.arena.emitterOrigin.x - state.arena.right.x * state.arena.halfWidth,
        y: state.arena.emitterOrigin.y - state.arena.right.y * state.arena.halfWidth,
        z: state.arena.floorZ + 18,
      };
      startB = {
        x: state.arena.emitterOrigin.x + state.arena.right.x * state.arena.halfWidth,
        y: state.arena.emitterOrigin.y + state.arena.right.y * state.arena.halfWidth,
        z: state.arena.floorZ + 56,
      };
    } else {
      const height = subKind === "LOW" ? state.arena.floorZ + 20 : state.arena.floorZ + 52;
      startA = {
        x: state.arena.emitterOrigin.x - state.arena.right.x * state.arena.halfWidth,
        y: state.arena.emitterOrigin.y - state.arena.right.y * state.arena.halfWidth,
        z: height,
      };
      startB = {
        x: state.arena.emitterOrigin.x + state.arena.right.x * state.arena.halfWidth,
        y: state.arena.emitterOrigin.y + state.arena.right.y * state.arena.halfWidth,
        z: height,
      };
    }

    const hitZombies = Boolean(cfg.get("lasers.hit_zombies", false));
    const laserId = reze.lasers.spawn({
      startA,
      startB,
      velocity: {
        x: state.arena.forward.x * speed,
        y: state.arena.forward.y * speed,
        z: 0,
      },
      durationSec: beamDuration,
      telegraphSec: state.telegraphSec,
      radius: 6,
      spriteIndex: state.sprPlasmaHalo || state.sprLaser,
      width: subKind === "HIGH" ? 28 : subKind === "DIAGONAL" ? 32 : 30,
      noise: 0,
      color,
      brightness: 245,
      endcapModel: SPR_ENDCAP_GLOW,
      endcapScale: state.intensity === "cataclysm" ? 0.55 : 0.45,
      coreSpriteIndex: state.sprLaser,
      coreWidth: subKind === "HIGH" ? 6 : 7,
      crackleSpriteIndex:
        subKind === "DIAGONAL" || state.intensity === "cataclysm" ? state.sprLightning : 0,
      crackleWidth: subKind === "DIAGONAL" ? 11 : 9,
      crackleNoise: subKind === "DIAGONAL" ? 14 : 10,
      shockwaveSpriteIndex: state.sprShockwave,
      enableDlight: true,
      dlightRadius: subKind === "LOW" ? 20 : 22,
      enableSparks: true,
      doubleRailOffsetZ: subKind === "HIGH" ? 14 : 0,
      teamMask: hitZombies ? 3 : 1,
      hitCooldownSec: 0,
      tag: subKind.toLowerCase(),
    });

    // Spawn failed — no beam exists, so do not track it or schedule a
    // completion for a wave that never fired.
    if (!(laserId > 0)) return;

    if (!state.waveHitBy.has(waveIdx)) state.waveHitBy.set(waveIdx, new Set());
    state.laserWave.set(laserId, waveIdx);
    state.lastWaveIdx = waveIdx;

    const snapId = reze.setTimeout(() => {
      state.activeTimers.delete(snapId);
      if (state.gauntletActive && state.arena) {
        reze.sound.emitAt(state.arena.emitterOrigin, state.sndAlert, 0.9, 0.8, 0, 140);
      }
    }, state.telegraphSec * 1000);
    state.activeTimers.add(snapId);

    if (scheduleCompletion) {
      const id = reze.setTimeout(() => {
        state.activeTimers.delete(id);
        if (!state.gauntletActive) return;
        state.wavesCompleted++;
        completeWave(waveIdx);
      }, (state.telegraphSec + beamDuration) * 1000);
      state.activeTimers.add(id);
    }
  }

  function completeWave(waveIdx) {
    if (!state.arena) return;
    const hitSet = state.waveHitBy.get(waveIdx);
    const range = state.arena.sweepDistance + 350;
    for (const p of reze.players.alive()) {
      if (!core.isHuman(p.id)) continue;
      let st = state.playerStats.get(p.id);
      if (!st) {
        st = { dodged: 0, hits: 0 };
        state.playerStats.set(p.id, st);
      }
      if (reze.vec.distance(p.origin, state.arena.origin) > range) continue;
      if (hitSet && hitSet.has(p.id)) continue;
      st.dodged++;
    }
  }

  function spawnWave(w) {
    const kind = waveKindFor(w);
    state.wavesSpawned++;
    const def = BEAM_DEFS[kind];
    telegraphFx(def.color);
    announcePrompt(def.prompt, def.color);

    if (kind === "DOUBLE_STAGGER") {
      launchBeam(w, "LOW", def.color, 0, false);
      const gap = state.intensity === "cataclysm" ? 0.9 : 1.05;
      const highColor = { r: 255, g: 30, b: 140 };
      const id = reze.setTimeout(() => {
        state.activeTimers.delete(id);
        if (state.gauntletActive) launchBeam(w, "HIGH", highColor, gap, false);
      }, gap * 1000);
      state.activeTimers.add(id);
      // ONE completion timer for the whole stagger pair (after the delayed
      // HIGH beam finishes). Scheduling completion inside both launchBeam
      // calls would double-increment wavesCompleted and double-credit dodges.
      const doneId = reze.setTimeout(() => {
        state.activeTimers.delete(doneId);
        if (!state.gauntletActive) return;
        state.wavesCompleted++;
        completeWave(w);
      }, (gap + state.telegraphSec + beamTiming().duration) * 1000);
      state.activeTimers.add(doneId);
    } else {
      launchBeam(w, kind, def.color, 0);
    }
  }

  function scheduleWaves() {
    const cadence = state.intensity === "cataclysm" ? 2.1 : 2.6;
    const spawnNext = (delayMs) => {
      const id = reze.setTimeout(() => {
        state.activeTimers.delete(id);
        if (!state.gauntletActive) return;
        spawnWave(state.waveCounter++);
        if (reze.server.gameTime + cadence < state.endsAt) {
          spawnNext(cadence * 1000);
        }
      }, delayMs);
      state.activeTimers.add(id);
    };
    spawnNext(state.telegraphSec * 1000);
  }

  return { precacheAssets, broadcastDhud, announcePrompt, scheduleWaves };
}

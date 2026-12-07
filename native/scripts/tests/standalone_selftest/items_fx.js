import * as reze from "reze";
import * as cfg from "../../core/config.js";
import * as core from "../../core/engine.js";
import * as classes from "../../modules/classes.js";
import * as combat from "../../modules/combat.js";
import * as shop from "../../modules/shop.js";
import * as lasers from "../../addons/lasers.js";
import * as escalation from "../../addons/escalation.js";
import * as radarPings from "../../addons/radar_pings.js";

export function runItemsFxTests(runner) {
  const {
    record,
    runSync,
    assert,
    findAliveHumanBot,
    withAliveZombieBot,
  } = runner;

  // ==========================================================================
  // 8c. Grenade regression tests (infection bomb + frost freeze)
  // ==========================================================================

  record(
    runSync("infect bomb end-to-end", () =>
      withAliveZombieBot((zb) => {
        const hb = findAliveHumanBot();
        assert(hb !== null, "no alive human bot");
        const ok = shop.buyItem(zb.id, "infect_bomb", true);
        assert(ok === true, "buyItem(infect_bomb, free) failed");
        assert(zb.hasItem("weapon_hegrenade"), "zombie did not receive weapon_hegrenade");
        assert(combat.getPlayerGrenade(zb.id, 0) === "infect_bomb", "HE slot not tagged infect_bomb");
        const def = combat.findGrenade("infect_bomb");
        assert(def && typeof def.onExplode === "function", "infect_bomb grenade def missing");
        combat.setGrace(hb.id, 0); // clear grace so infection is allowed (parity check)
        const payload = {
          owner: zb,
          ownerId: zb.id,
          entId: 0,
          grenadeId: def.id,
          grenadeKey: def.key,
          slot: 0,
          origin: { x: hb.origin.x, y: hb.origin.y, z: hb.origin.z },
          cancelled: false,
          cancel() { this.cancelled = true; },
        };
        def.onExplode(payload);
        assert(core.isZombie(hb.id), "human was NOT infected by infection bomb detonation");
        core.humanize(hb.id, 0, false); // restore for later cases
        assert(core.isHuman(hb.id), "humanize restore failed");
        return "buy+tag+detonate+infect ok";
      })
    )
  );

  record(
    runSync("jump bomb launches zombie bots via knockback", () =>
      withAliveZombieBot((zb) => {
        const def = combat.findGrenade("jumpbomb");
        assert(def && typeof def.onExplode === "function", "jumpbomb grenade def missing");
        const vzBefore = zb.velocity.z;
        const payload = {
          owner: zb,
          ownerId: zb.id,
          entId: 0,
          grenadeId: def.id,
          grenadeKey: def.key,
          slot: 2,
          origin: { x: zb.origin.x, y: zb.origin.y, z: zb.origin.z },
          cancelled: false,
          cancel() { this.cancelled = true; },
        };
        def.onExplode(payload);
        assert(payload.cancelled === true, "jumpbomb explosion was not superseded");
        assert(zb.velocity.z > vzBefore, `jumpbomb did not launch the bot (z ${vzBefore} -> ${zb.velocity.z})`);
        return `z ${vzBefore} -> ${zb.velocity.z}`;
      })
    )
  );

  record(
    runSync("frost freeze blocks movement", () =>
      withAliveZombieBot((zb) => {
        const def = combat.findGrenade("frost");
        assert(def && typeof def.onExplode === "function", "frost grenade def missing");
        const payload = {
          owner: null,
          ownerId: 0,
          entId: 0,
          grenadeId: def.id,
          grenadeKey: def.key,
          slot: 1,
          origin: { x: zb.origin.x, y: zb.origin.y, z: zb.origin.z },
          cancelled: false,
          cancel() { this.cancelled = true; },
        };
        def.onExplode(payload);
        zb.resetMaxSpeed();
        assert(zb.maxSpeed <= 1.0, `frozen zombie maxSpeed=${zb.maxSpeed}, expected <= 1`);
        return `maxSpeed=${zb.maxSpeed}`;
      })
    )
  );

  record(
    runSync("countdown hold releases at 10s", () => {
      const freezeUntil = cfg.get("round.freeze_until_seconds", cfg.get("core.freeze_until_seconds", 10));
      const countdown = cfg.get("round.countdown_seconds", cfg.get("core.countdown_seconds", 15.0));
      assert(freezeUntil === 10, `freeze_until_seconds=${freezeUntil}, expected 10 (unlock at 10s left)`);
      assert(countdown === 15.0, `countdown_seconds=${countdown}, expected 15`);
      assert(typeof core.isCountdownHold() === "boolean", "isCountdownHold did not return a boolean");
      if (core.getState() !== core.State.COUNTDOWN) {
        assert(core.isCountdownHold() === false, `isCountdownHold=true outside COUNTDOWN state=${core.getState()}`);
      } else {
        const expectedHold = Math.ceil(core.getStateTimeLeft()) > freezeUntil;
        assert(
          core.isCountdownHold() === expectedHold,
          `isCountdownHold=${core.isCountdownHold()} != expected=${expectedHold} (secsLeft=${Math.ceil(core.getStateTimeLeft())}, freezeUntil=${freezeUntil})`
        );
      }
      return `countdown=${countdown}s freeze_until=${freezeUntil}s hold=${core.isCountdownHold()}`;
    })
  );

  record(
    runSync("bot model applied on class change", () => {
      const b = findAliveHumanBot();
      assert(b !== null, "no alive human bot");
      const all = classes.getClasses();
      const humanWithModel = all.filter((c) => c.model && c.team === core.Team.HUMAN);
      const pool = humanWithModel.length > 0 ? humanWithModel : all.filter((c) => c.model);
      assert(pool.length >= 1, "no class with a model registered");
      const curMax = Math.round(b.maxHealth);
      const cls = pool.find((c) => Math.round(c.health) !== curMax) || pool[0];
      const prevCls = classes.getPlayerClass(b.id);
      classes.setPlayerClass(b.id, cls.key, true);
      const applied = classes.getAppliedModel(b.id);
      assert(applied === cls.model, `bot applied model '${applied}' != class model '${cls.model}'`);
      assert(
        b.model === cls.model,
        `engine player userinfo model '${b.model}' != class model '${cls.model}'`
      );
      const nowCls = classes.getPlayerClass(b.id);
      assert(nowCls && nowCls.key === cls.key, `player class key '${nowCls && nowCls.key}' != '${cls.key}'`);
      const newMax = Math.round(b.maxHealth);
      assert(
        newMax === Math.round(cls.health),
        `bot maxHealth ${newMax} != class health ${Math.round(cls.health)} (engine edict not mutated)`
      );
      if (prevCls && prevCls.key !== cls.key) {
        classes.setPlayerClass(b.id, prevCls.key, true);
        assert(b.model === prevCls.model, `restored model '${b.model}' != '${prevCls.model}'`);
      } else {
        b.resetModel(false);
        assert(
          ["urban", "gsg9", "gign", "sas"].includes(b.model),
          `reset CT bot model '${b.model}' not a valid varied CT skin`
        );
      }
      return `bot=${b.id} class=${cls.key} model=${applied} maxHealth=${newMax}`;
    })
  );

  // ==========================================================================
  // 8d. Native Lighting, ScreenShake, Laser Gauntlets & Escalation Campaign
  // ==========================================================================

  record(
    runSync("lighting_and_screenshake_api", () => {
      const hb = findAliveHumanBot();
      assert(hb !== null, "no alive human bot");
      assert(reze.lighting && typeof reze.lighting.setGlobal === "function", "reze.lighting missing");
      assert(reze.hud && typeof reze.hud.screenShake === "function", "reze.hud.screenShake missing");
      reze.lighting.setGlobal("j", 0);
      reze.lighting.setPlayer(hb.id, "d", 0);
      reze.lighting.reset();
      reze.hud.screenShake(0, { amplitude: 2, duration: 0.3, frequency: 25 });
      return `lighting+shake ok (bot=${hb.id})`;
    })
  );

  record(
    runSync("native_lasers_spawn_and_clear", () => {
      assert(reze.lasers && typeof reze.lasers.spawn === "function", "reze.lasers missing");
      reze.lasers.clear();
      assert(reze.lasers.count() === 0, "count not 0 after clear");
      const id = reze.lasers.spawn({
        startA: { x: 0, y: 0, z: 0 },
        startB: { x: 100, y: 0, z: 0 },
        velocity: { x: 0, y: 100, z: 0 },
        durationSec: 2.0,
        telegraphSec: 0.5,
        tag: "selftest_unit",
      });
      assert(id > 0, `spawn returned ${id}`);
      assert(reze.lasers.count() === 1, `count=${reze.lasers.count()} != 1`);
      const list = reze.lasers.list();
      assert(Array.isArray(list) && list.length === 1 && list[0].id === id, "list() mismatch");
      assert(reze.lasers.remove(id) === true, "remove(id) returned false");
      assert(reze.lasers.count() === 0, `count=${reze.lasers.count()} != 0 after remove`);
      return `id=${id} list+remove ok`;
    })
  );

  record(
    runSync("laser_gauntlet_arena_calibration", () => {
      const hb = findAliveHumanBot();
      assert(hb !== null, "no alive human bot");
      const ar = lasers.calibrateArena(hb.origin);
      assert(ar && Number.isFinite(ar.floorZ), "floorZ not finite");
      assert(ar.halfWidth >= 140 && ar.halfWidth <= 480, `halfWidth=${ar.halfWidth} out of [140,480]`);
      assert(ar.sweepDistance >= 320 && ar.sweepDistance <= 960, `sweepDistance=${ar.sweepDistance} out of [320,960]`);
      return `floorZ=${ar.floorZ.toFixed(1)} hw=${ar.halfWidth.toFixed(0)} sweep=${ar.sweepDistance.toFixed(0)}`;
    })
  );

  record(
    runSync("laser_gauntlet_start_and_stop", () => {
      const hb = findAliveHumanBot();
      assert(hb !== null, "no alive human bot");
      const ok = lasers.startGauntlet({
        durationSec: 6,
        intensity: "normal",
        manual: true,
        origin: hb.origin,
      });
      assert(ok === true, "startGauntlet returned false");
      assert(lasers.isGauntletActive() === true, "isGauntletActive() false after start");
      lasers.stopGauntlet(false);
      assert(lasers.isGauntletActive() === false, "isGauntletActive() still true after stop");
      assert(reze.lasers.count() === 0, `reze.lasers.count()=${reze.lasers.count()} after stop`);
      return "start+stop clean";
    })
  );

  record(
    runSync("escalation_stage_progression_and_persist", () => {
      escalation.setEscalationStage(1, "selftest_init");
      assert(escalation.getEscalationState().stage === 1, "failed to set stage 1");
      assert(escalation.advanceStage("selftest") === 2, "advance to 2 failed");
      assert(escalation.advanceStage("selftest") === 3, "advance to 3 failed");
      assert(escalation.advanceStage("selftest") === 4, "advance to 4 failed");
      const snap = reze.state.get("escalation.state");
      assert(snap && snap.stage === 4, `reze.state stage=${snap ? snap.stage : "null"} != 4`);
      const res = escalation.recordRoundResult(core.WinReason.HUMANS_ESCAPED);
      assert(res.clearedCampaign === true, "stage 4 win did not clear campaign");
      const hof = reze.storage.load("escalation", reze.server.mapName);
      assert(hof && hof.totalClears >= 1, `storage Hall of Fame totalClears invalid: ${JSON.stringify(hof)}`);
      escalation.setEscalationStage(1, "selftest_restore");
      reze.lighting.reset();
      return `clears=${hof.totalClears} state+storage ok`;
    })
  );

  record(
    runSync("escalation_wipe_fallback_and_modifiers", () => {
      escalation.setEscalationStage(3, "selftest");
      try {
        withAliveZombieBot((zb) => {
          assert(
            classes.hasModifier(zb.id, classes.Stat.SPEED, "escalation_stage"),
            "missing escalation_stage SPEED modifier on zombie at stage 3"
          );
          assert(
            classes.hasModifier(zb.id, classes.Stat.KNOCKBACK_TAKEN, "escalation_stage"),
            "missing escalation_stage KNOCKBACK_TAKEN modifier on zombie at stage 3"
          );
        });
        const fb = escalation.getEscalationState().fallbackWipes;
        let lastRes = null;
        for (let i = 0; i < fb; i++) {
          lastRes = escalation.recordRoundResult(core.WinReason.ZOMBIES_INFECTED_ALL);
        }
        assert(lastRes && lastRes.droppedOnWipe === true, "wipe protection did not trigger");
        assert(
          escalation.getEscalationState().stage === 2,
          `expected stage 2 after wipe drop, got ${escalation.getEscalationState().stage}`
        );
        return `modifiers ok, dropped 3->2 after ${fb} wipes`;
      } finally {
        escalation.setEscalationStage(1, "selftest_restore");
        reze.lighting.reset();
      }
    })
  );

  record(
    runSync("radar_protocol_api", () => {
      const hb = findAliveHumanBot();
      assert(hb !== null, "no alive human bot");
      assert(reze.radar && typeof reze.radar.hostagePos === "function", "reze.radar.hostagePos missing");
      assert(typeof reze.radar.hostageKill === "function", "reze.radar.hostageKill missing");
      assert(typeof reze.radar.hostageAlert === "function", "reze.radar.hostageAlert missing");
      assert(typeof reze.radar.bombDrop === "function", "reze.radar.bombDrop missing");
      assert(typeof reze.radar.bombPickup === "function", "reze.radar.bombPickup missing");
      reze.radar.hostagePos(hb.id, 1, hb.origin, 1);
      reze.radar.hostageKill(hb.id, 1);
      reze.radar.hostageAlert(hb.id, 10, hb.origin);
      reze.radar.bombDrop(hb.id, hb.origin, false);
      reze.radar.bombPickup(hb.id);
      return `radar protocol ok (bot=${hb.id})`;
    })
  );

  record(
    runSync("radar_pings_create_and_clear", () => {
      const hb = findAliveHumanBot();
      assert(hb !== null, "no alive human bot");
      radarPings.clearPings();
      const ping = radarPings.createPing(hb.id, "flank", hb.origin);
      assert(ping && ping.kind === "flank" && ping.ownerId === hb.id, "createPing returned invalid ping");
      assert(radarPings.getActivePings().length === 1, `activePings=${radarPings.getActivePings().length} != 1`);
      const wasOn = radarPings.isPlayerRadarEnabled(hb.id);
      assert(radarPings.togglePlayerRadar(hb.id) === !wasOn, "togglePlayerRadar did not flip");
      assert(radarPings.togglePlayerRadar(hb.id) === wasOn, "togglePlayerRadar did not restore");
      radarPings.clearPings();
      assert(radarPings.getActivePings().length === 0, "clearPings did not empty activePings");
      return `ping#${ping.id} slot=${ping.slotId} toggle ok`;
    })
  );

  record(
    runSync("radar_blood_scent_target", () => {
      const target = radarPings.findBloodScentTarget();
      assert(target && target.id >= 1 && target.origin, "findBloodScentTarget returned null/invalid");
      return `target=${target.name}(${target.id}) dist=${Math.round(target.isolationDist)}u`;
    })
  );

  record(
    runSync("laser_gauntlet_start_here_at_player", () => {
      const hb = findAliveHumanBot();
      assert(hb !== null, "no alive human bot");
      const ok = lasers.startGauntletAtPlayer(hb.id, { durationSec: 5, intensity: "normal" });
      assert(ok === true, "startGauntletAtPlayer returned false");
      assert(lasers.isGauntletActive() === true, "gauntlet not active after startGauntletAtPlayer");
      lasers.stopGauntlet(false);
      assert(lasers.isGauntletActive() === false, "gauntlet still active after stopGauntlet");
      assert(reze.lasers.count() === 0, `reze.lasers.count()=${reze.lasers.count()} != 0`);
      return `startGauntletAtPlayer(bot=${hb.id}) ok`;
    })
  );

  record(
    runSync("native_laser_visual_spec_and_cleanup", () => {
      assert(reze.fx && typeof reze.fx.beamEnts === "function", "reze.fx.beamEnts missing");
      assert(typeof reze.fx.killBeam === "function", "reze.fx.killBeam missing");

      // Stock CS 1.6 GCF sprites — zero custom downloads
      const sprLaserbeam = reze.server.precacheModel("sprites/laserbeam.spr");
      const sprZbeam4 = reze.server.precacheModel("sprites/zbeam4.spr");
      const sprLgtning = reze.server.precacheModel("sprites/lgtning.spr");
      const sprGlow01 = reze.server.precacheModel("sprites/glow01.spr");
      const sprShockwave = reze.server.precacheModel("sprites/shockwave.spr");
      assert(
        sprLaserbeam > 0 && sprZbeam4 > 0 && sprLgtning > 0 && sprGlow01 > 0 && sprShockwave > 0,
        "stock sprite precache returned 0"
      );

      const hb = findAliveHumanBot();
      assert(hb !== null, "no alive human bot");
      const o = hb.origin;

      reze.lasers.clear();
      assert(reze.lasers.count() === 0, "count not 0 after clear");

      // Full multi-layer visual HIGH double-rail laser spec
      const id = reze.lasers.spawn({
        startA: { x: o.x - 160, y: o.y, z: o.z },
        startB: { x: o.x + 160, y: o.y, z: o.z },
        velocity: { x: 0, y: 120, z: 0 },
        durationSec: 1.0,
        telegraphSec: 0.2,
        radius: 6,
        spriteIndex: sprZbeam4,
        width: 28,
        noise: 0,
        color: { r: 255, g: 75, b: 25 },
        brightness: 245,
        endcapModel: "sprites/glow01.spr",
        endcapScale: 0.45,
        coreSpriteIndex: sprLaserbeam,
        coreWidth: 6,
        crackleSpriteIndex: sprLgtning,
        crackleWidth: 9,
        crackleNoise: 12,
        shockwaveSpriteIndex: sprShockwave,
        enableDlight: true,
        dlightRadius: 22,
        enableSparks: true,
        doubleRailOffsetZ: 14,
        teamMask: 0x3,
        hitCooldownSec: 0,
        tag: "selftest_visual",
      });
      assert(id > 0, `visual laser spawn returned ${id}`);
      assert(reze.lasers.count() >= 1, `count=${reze.lasers.count()} < 1 after visual spawn`);
      assert(reze.lasers.remove(id) === true, "remove(visual id) returned false");
      assert(reze.lasers.count() === 0, `count=${reze.lasers.count()} != 0 after visual remove`);

      // Fallback path: an UNprecached endcapModel must not break spawn/remove
      const fallbackId = reze.lasers.spawn({
        startA: { x: o.x - 160, y: o.y, z: o.z },
        startB: { x: o.x + 160, y: o.y, z: o.z },
        velocity: { x: 0, y: 120, z: 0 },
        durationSec: 1.0,
        telegraphSec: 0.2,
        radius: 6,
        spriteIndex: sprLaserbeam,
        width: 18,
        noise: 0,
        color: { r: 0, g: 235, b: 255 },
        brightness: 240,
        endcapModel: "sprites/does_not_exist_reze.spr", // intentionally NOT precached
        teamMask: 0x3,
        hitCooldownSec: 0,
        tag: "selftest_visual_fallback",
      });
      assert(fallbackId > 0, `fallback laser spawn returned ${fallbackId}`);
      assert(reze.lasers.remove(fallbackId) === true, "remove(fallback id) returned false");
      assert(reze.lasers.count() === 0, `count=${reze.lasers.count()} != 0 after fallback remove`);
      return `visual id=${id} fallback id=${fallbackId} cleanup ok`;
    })
  );

}

import * as reze from "reze";
import * as cfg from "../../core/config.js";
import * as core from "../../core/engine.js";
import * as classes from "../../modules/classes.js";
import * as combat from "../../modules/combat.js";
import * as bosses from "../../addons/bosses.js";
import * as bots from "../../addons/bots.js";

export function runAsyncRuntimeTests(runner) {
  const { counts, record, runSync, pass, fail, assert, findAliveHumanBot } = runner;

  // ==========================================================================
  // 9. Async Timed Modifier Expiry (`modifier_expired`)
  // ==========================================================================

  const expTarget = findAliveHumanBot();
  if (!expTarget) {
    fail("standalone_classes_async_modifier_expiry", "no alive player for async modifier expiry test");
    counts.failed += 1;
    reze.server.print(`[REZE_NATIVE_TEST] STANDALONE SUMMARY: ${counts.passed} passed, ${counts.failed} failed`);
    return;
  }

  const expId = expTarget.id;
  const expBase = classes.getStat(expId, "speed");
  let expiredEventFired = false;
  const unsubExp = core.on("modifier_expired", (ev) => {
    const pid = ev.id ?? ev.playerId ?? 0;
    const src = ev.sourceKey ?? ev.source ?? "";
    if (pid === expId && src === "selftest_ttl") {
      expiredEventFired = true;
    }
  });

  classes.addModifier(expId, "speed", "selftest_ttl", "mul", 1.3, 0.35, 5);
  const boosted = classes.getStat(expId, "speed");
  const watchdogScale = Number(reze.server.vmStats().watchdogScale) || 1;
  const asyncResultWindowMs = watchdogScale > 1 ? 2500 : 700;

  // --- worldspawn grenade touch end-to-end (real HLDS physics path) ---
  // Spawn a real "grenade" above the human bot's feet; the floor (~36u below
  // origin.z) is hit in <0.1s at velocity.z=-800, so within the 700ms window
  // HLDS SV_Physics_Toss -> C++ MM_Touch(grenade, worldspawn) -> JS
  // entity_touch must clear impact tracking and shorten dmgtime.
  // owner=expTarget.id makes the touch handler ignore the bot himself, so
  // ONLY worldspawn (0) triggers the impact detonation path.
  let grenadeEnt = null;
  try {
    grenadeEnt = reze.entities.create("grenade");
  } catch (err) {
    grenadeEnt = null;
  }
  let grenadeFutureDmg = 0;
  if (grenadeEnt) {
    const startPos = { x: expTarget.origin.x, y: expTarget.origin.y, z: expTarget.origin.z + 24 };
    grenadeEnt.origin = startPos;
    grenadeEnt.solid = 2; // SOLID_BBOX
    grenadeEnt.moveType = 10; // MOVETYPE_BOUNCE
    grenadeEnt.setBounds({ x: -4, y: -4, z: -4 }, { x: 4, y: 4, z: 4 });
    grenadeEnt.owner = expTarget.id;
    grenadeEnt.velocity = { x: 0, y: 0, z: -800 };
    grenadeFutureDmg = reze.server.gameTime + 10.0;
    grenadeEnt.dmgtime = grenadeFutureDmg;
    grenadeEnt.setNextThink(grenadeFutureDmg);
    combat.trackImpactGrenade(grenadeEnt.id);
  }

  // --- native 60Hz swept laser collision end-to-end ---
  let sweepHitFired = false;
  let sweepLaserId = 0;
  const unsubSweep = reze.on("laser_hit", (ev) => {
    if (ev && ev.tag === "selftest_sweep" && ev.player && ev.player.id === expId) {
      sweepHitFired = true;
    }
  });
  {
    const o = expTarget.origin;
    sweepLaserId = reze.lasers.spawn({
      startA: { x: o.x - 160, y: o.y - 48, z: o.z },
      startB: { x: o.x + 160, y: o.y - 48, z: o.z },
      velocity: { x: 0, y: 260, z: 0 },
      durationSec: 0.6,
      telegraphSec: 0.0,
      radius: 24.0,
      width: 18,
      teamMask: 0x3,
      hitCooldownSec: 0.0,
      tag: "selftest_sweep",
    });
  }

  // --- native 60Hz Dash collision against placed BossArenaWall ---
  let dashMotorEnt = null;
  let dashOriginX = 0;
  const dashRing = 140;
  try {
    const o = expTarget.origin;
    const fz = o.z - 36;
    dashOriginX = o.x;
    dashMotorEnt = reze.entities.createBoss({
      origin: { x: o.x, y: o.y, z: fz + 2 },
      model: bosses.PRESETS.gargantua.model,
      mins: { x: -32, y: -32, z: 0 },
      maxs: { x: 32, y: 32, z: 96 },
    });
    if (dashMotorEnt) {
      reze.bossMotor.register(dashMotorEnt.id, {
        bodyRadius: 36,
        minsZ: 0,
        maxsZ: 96,
        hoverZ: 0,
        initialFloorZ: fz,
        turnRateDeg: 720,
        separationEnabled: false,
        walls: [
          {
            ax: o.x + dashRing,
            ay: o.y - dashRing,
            bx: o.x + dashRing,
            by: o.y + dashRing,
            minZ: fz - 16,
            maxZ: fz + 140,
            halfThickness: 14,
          },
        ],
      });
      reze.bossMotor.setCommand(dashMotorEnt.id, {
        mode: "dash",
        dashDir: { x: 1, y: 0, z: 0 },
        desiredSpeed: 900,
        maxTurnRateDeg: 720,
        leashCenter: { x: o.x, y: o.y, z: fz },
        leashRadius: 400,
        animLocked: true,
      });
    }
  } catch (err) {
    if (dashMotorEnt) {
      reze.bossMotor.unregister(dashMotorEnt.id);
      if (dashMotorEnt.valid) dashMotorEnt.remove();
      dashMotorEnt = null;
    }
  }

  // --- native 60Hz move vs obtuse (~135 deg) diagonal corner (ze_jurassicpark4
  // W11/W0-like, 6u protruding overlap): the boss must slide along the corner
  // joint without entering or crossing behind either diagonal wall ---
  let cornerBossEnt = null;
  let cornerOrigin = null;
  const cornerWalls = [];
  try {
    const o = expTarget.origin;
    cornerOrigin = { ...o };
    const fz = o.z - 36;
    // (o.x, o.y) sits cleanly on the inside of both walls: inward signed
    // distance ~104u (wall 1) and ~124u (wall 2), both > 60u.
    cornerWalls.push(
      {
        ax: o.x + 20,
        ay: o.y + 115,
        bx: o.x + 125,
        by: o.y + 35,
        minZ: fz - 16,
        maxZ: fz + 140,
        halfThickness: 25,
      },
      {
        ax: o.x + 120,
        ay: o.y + 42,
        bx: o.x + 135,
        by: o.y - 110,
        minZ: fz - 16,
        maxZ: fz + 140,
        halfThickness: 25,
      }
    );
    cornerBossEnt = reze.entities.createBoss({
      origin: { x: o.x, y: o.y, z: fz + 2 },
      model: bosses.PRESETS.gargantua.model,
      mins: { x: -32, y: -32, z: 0 },
      maxs: { x: 32, y: 32, z: 96 },
    });
    if (cornerBossEnt) {
      reze.bossMotor.register(cornerBossEnt.id, {
        bodyRadius: 32,
        minsZ: 0,
        maxsZ: 96,
        hoverZ: 0,
        initialFloorZ: fz,
        turnRateDeg: 540,
        separationEnabled: false,
        walls: cornerWalls,
      });
      reze.bossMotor.setCommand(cornerBossEnt.id, {
        mode: "move",
        goal: { x: o.x + 260, y: o.y + 160, z: fz },
        desiredSpeed: 240,
        maxTurnRateDeg: 540,
        leashCenter: { x: o.x, y: o.y, z: fz },
        leashRadius: 450,
      });
    }
  } catch (err) {
    if (cornerBossEnt) {
      reze.bossMotor.unregister(cornerBossEnt.id);
      if (cornerBossEnt.valid) cornerBossEnt.remove();
      cornerBossEnt = null;
    }
  }

  // ==========================================================================
  // 14. Autonomous Native Bots Config & Round-Skip Guard
  // ==========================================================================

  record(
    runSync("bots_config_and_round_skip_guard", () => {
      const dom = cfg.getDomain("bots");
      assert(dom && typeof dom === "object", "bots config domain missing");
      assert(dom.fill && dom.fill.target_total === 15, `unexpected target_total=${dom.fill && dom.fill.target_total}`);
      const st = bots.getStatus();
      assert(typeof st.enabled === "boolean" && st.roundSkipGraceSec >= 0.5, "invalid bots.getStatus()");

      // Fake-player unit test for real-player round-skip guard:
      // 1) Alive real zombie -> NEVER skip even after grace expires
      const aliveZmRes = bots.evaluateRoundSkip(100.0, [
        { id: 1, bot: false, hltv: false, team: reze.CsTeam.Terrorist, alive: true },
        { id: 2, bot: true, hltv: false, team: reze.CsTeam.CT, alive: true },
      ]);
      assert(aliveZmRes.shouldSkip === false, "must not skip while real zombie is alive");
      const aliveZmAfterGrace = bots.evaluateRoundSkip(110.0, [
        { id: 1, bot: false, hltv: false, team: reze.CsTeam.Terrorist, alive: true },
        { id: 2, bot: true, hltv: false, team: reze.CsTeam.CT, alive: true },
      ]);
      assert(aliveZmAfterGrace.shouldSkip === false, "must not skip after grace while real zombie is alive");

      // 2) All real players dead (and not pending respawn) -> skip only after grace_seconds
      const deadList = [
        { id: 1, bot: false, hltv: false, team: reze.CsTeam.CT, alive: false },
        { id: 2, bot: true, hltv: false, team: reze.CsTeam.CT, alive: true },
      ];
      const t0 = bots.evaluateRoundSkip(200.0, deadList);
      assert(t0.shouldSkip === false, "must not skip immediately at t0");
      const t1 = bots.evaluateRoundSkip(200.0 + st.roundSkipGraceSec + 0.1, deadList);
      assert(t1.shouldSkip === true, "must skip once grace_seconds elapsed with all real players dead");

      // Reset internal timer cleanly
      bots.evaluateRoundSkip(205.0, []);

      // External bot deferral guard (dormant YaPB yb_quota=0 must auto-fill when real player joins)
      assert(
        bots.shouldDeferToExternalBots(1, 0, true, 0) === false,
        "must not defer when real player joins and YaPB is dormant (yb_quota=0, 0 unmanaged bots)"
      );
      assert(
        bots.shouldDeferToExternalBots(0, 0, true, 0) === true,
        "must defer at 0 real players when YaPB is loaded"
      );
      assert(
        bots.shouldDeferToExternalBots(1, 0, true, 4) === true,
        "must defer when YaPB yb_quota > 0"
      );
      assert(
        bots.shouldDeferToExternalBots(1, 2, true, 0) === true,
        "must defer when unmanaged YaPB bots are connected"
      );
      assert(
        bots.shouldDeferToExternalBots(0, 0, false, 0) === false,
        "must never defer when YaPB is not loaded"
      );

      return `target=${dom.fill.target_total} grace=${st.roundSkipGraceSec}s`;
    })
  );

  // --- native 60Hz bots motor & fake-client lifecycle setup ---
  let nativeTestBotId = 0;
  let nativeTestBotStartOrigin = null;
  let nativeTestMotorTimer = 0;
  try {
    nativeTestBotId = reze.bots.create("RezeMotorTest", {
      team: reze.CsTeam.CT,
      respawn: true,
      profile: {
        maxTurnRateDeg: 420,
        aimSmoothness: 15,
        aimNoiseDeg: 0,
        reactionSec: 0.1,
        allowKnifeSprint: true,
      },
    });
    if (nativeTestBotId > 0) {
      bots.setExternalControl(nativeTestBotId, true);
      const bp = reze.players.byId(nativeTestBotId);
      if (bp && bp.alive) {
        nativeTestBotStartOrigin = { ...bp.origin };
        const command = {
          mode: "run_to",
          moveGoal: { x: bp.origin.x + 260, y: bp.origin.y, z: bp.origin.z },
          hasMoveGoal: true,
          aimTarget: { x: bp.origin.x + 260, y: bp.origin.y + 80, z: bp.origin.z + 16 },
          hasAimTarget: true,
          sprintKnifeAllowed: true,
        };
        reze.bots.setCommand(nativeTestBotId, command);
        nativeTestMotorTimer = reze.setInterval(() => {
          if (reze.players.byId(nativeTestBotId)?.alive) reze.bots.setCommand(nativeTestBotId, command);
        }, 250);
      }
    }
  } catch (err) {
    if (nativeTestBotId > 0) {
      reze.bots.kick(nativeTestBotId, "selftest_err");
      nativeTestBotId = 0;
    }
  }

  reze.setTimeout(() => {
    if (typeof unsubExp === "function") unsubExp();
    if (typeof unsubSweep === "function") unsubSweep();
    if (sweepLaserId > 0) reze.lasers.remove(sweepLaserId);
    const afterExp = classes.getStat(expId, "speed");
    if (boosted <= expBase + 10) {
      fail("standalone_classes_async_modifier_expiry", `modifier did not apply (${expBase} -> ${boosted})`);
      counts.failed += 1;
    } else if (!expiredEventFired) {
      fail(
        "standalone_classes_async_modifier_expiry",
        `modifier_expired event did not fire within ${asyncResultWindowMs}ms`
      );
      counts.failed += 1;
    } else if (Math.abs(afterExp - expBase) > 1.0) {
      fail("standalone_classes_async_modifier_expiry", `speed did not revert (${afterExp} != ${expBase})`);
      counts.failed += 1;
    } else {
      pass("standalone_classes_async_modifier_expiry", `boost=${boosted.toFixed(0)} reverted=${afterExp.toFixed(0)}`);
      counts.passed += 1;
    }

    // --- worldspawn touch must have cleared impact tracking + shortened dmgtime ---
    try {
      assert(grenadeEnt !== null, "reze.entities.create('grenade') returned null");
      assert(
        !combat.isImpactGrenadeTracked(grenadeEnt.id),
        `impact grenade ent ${grenadeEnt.id} still tracked after worldspawn touch`
      );
      assert(
        !grenadeEnt.valid || grenadeEnt.dmgtime < grenadeFutureDmg,
        `dmgtime was not shortened by worldspawn touch (dmgtime=${grenadeEnt.dmgtime}, future=${grenadeFutureDmg})`
      );
      pass("standalone_grenade_worldspawn_touch", `ent=${grenadeEnt.id} untracked dmgtime shortened`);
      counts.passed += 1;
    } catch (err) {
      fail("standalone_grenade_worldspawn_touch", err instanceof Error ? err.message : String(err));
      counts.failed += 1;
    } finally {
      if (grenadeEnt && grenadeEnt.valid) grenadeEnt.remove();
    }

    // --- native 60Hz swept laser collision result ---
    try {
      assert(sweepLaserId > 0, "reze.lasers.spawn returned 0 for selftest_sweep");
      assert(sweepHitFired === true, `laser_hit did not fire for bot=${expId}`);
      pass("native_laser_swept_collision_hit", `laser=${sweepLaserId} bot=${expId}`);
      counts.passed += 1;
    } catch (err) {
      fail("native_laser_swept_collision_hit", err instanceof Error ? err.message : String(err));
      counts.failed += 1;
    }

    // --- native 60Hz Dash vs placed BossArenaWall result ---
    try {
      assert(dashMotorEnt !== null && dashMotorEnt.valid, "dashMotorEnt missing");
      const dst = reze.bossMotor.getState(dashMotorEnt.id);
      assert(dst && dst.active === true, "dashMotor state inactive");
      assert(dst.wallHit === true, `dash wallHit=${dst.wallHit} != true (missed placed BossArenaWall)`);
      const maxAllowX = dashOriginX + dashRing - 14 - 36 + 3;
      assert(
        dst.origin.x <= maxAllowX,
        `dash penetrated placed arena wall (x=${Math.round(dst.origin.x)} > max=${Math.round(maxAllowX)})`
      );
      pass(
        "boss_motor_dash_arena_wall_stop",
        `dx=${Math.round(dst.origin.x - dashOriginX)}u wallHit=true`
      );
      counts.passed += 1;
    } catch (err) {
      fail("boss_motor_dash_arena_wall_stop", err instanceof Error ? err.message : String(err));
      counts.failed += 1;
    } finally {
      if (dashMotorEnt) {
        reze.bossMotor.unregister(dashMotorEnt.id);
        if (dashMotorEnt.valid) dashMotorEnt.remove();
      }
    }

    // --- native 60Hz move vs obtuse diagonal corner result ---
    try {
      assert(cornerBossEnt !== null && cornerBossEnt.valid, "cornerBossEnt missing");
      const st = reze.bossMotor.getState(cornerBossEnt.id);
      assert(st && st.active === true, "corner motor state inactive");
      assert(
        st.origin && Number.isFinite(st.origin.x) && Number.isFinite(st.origin.y),
        `corner motor origin not finite (x=${st.origin && st.origin.x}, y=${st.origin && st.origin.y})`
      );
      const o = cornerOrigin || expTarget.origin;
      for (const w of cornerWalls) {
        const abx = w.bx - w.ax;
        const aby = w.by - w.ay;
        const segLen = Math.hypot(abx, aby);
        // Inward normal: flip so it points toward the spawn (o.x, o.y).
        let nx = -aby / segLen;
        let ny = abx / segLen;
        if ((o.x - w.ax) * nx + (o.y - w.ay) * ny <= 0) {
          nx = -nx;
          ny = -ny;
        }
        const sd = (st.origin.x - w.ax) * nx + (st.origin.y - w.ay) * ny;
        const s = ((st.origin.x - w.ax) * abx + (st.origin.y - w.ay) * aby) / segLen;
        if (s >= -32 && s <= segLen + 32) {
          assert(
            sd >= 32 + 25 - 5,
            `boss entered/crossed behind diagonal wall (s=${s.toFixed(1)}u sd=${sd.toFixed(1)}u < ${32 + 25 - 5}u)`
          );
        }
      }
      pass(
        "boss_motor_diagonal_corner_slide",
        `origin=(${Math.round(st.origin.x - o.x)},${Math.round(st.origin.y - o.y)}) rel corner, sd>=52 both walls`
      );
      counts.passed += 1;
    } catch (err) {
      fail("boss_motor_diagonal_corner_slide", err instanceof Error ? err.message : String(err));
      counts.failed += 1;
    } finally {
      if (cornerBossEnt) {
        reze.bossMotor.unregister(cornerBossEnt.id);
        if (cornerBossEnt.valid) cornerBossEnt.remove();
      }
    }

    // --- native 60Hz bots motor & fake-client lifecycle result ---
    try {
      assert(nativeTestBotId > 0, "reze.bots.create returned 0");
      assert(reze.bots.isManaged(nativeTestBotId) === true, "nativeTestBotId not marked managed");
      const pBot = reze.players.byId(nativeTestBotId);
      assert(pBot && pBot.connected && pBot.bot === true, "nativeTestBotId missing or p.bot !== true");
      const bs = reze.bots.getState(nativeTestBotId);
      assert(bs && bs.managed === true, "reze.bots.getState returned inactive");
      if (nativeTestBotStartOrigin && pBot.alive) {
        const moved = reze.vec.distance(nativeTestBotStartOrigin, pBot.origin);
        assert(
          bs.activeMode === "run_to" || bs.speed2D > 1 || moved > 1 || core.isCountdownHold(),
          `native bot did not tick (mode=${bs.activeMode} spd=${bs.speed2D.toFixed(1)} moved=${moved.toFixed(1)})`
        );
      }
      pass(
        "bots_native_lifecycle_and_motor",
        `id=${nativeTestBotId} mode=${bs.activeMode} yaw=${Math.round(bs.viewAngles.y)}`
      );
      counts.passed += 1;
    } catch (err) {
      fail("bots_native_lifecycle_and_motor", err instanceof Error ? err.message : String(err));
      counts.failed += 1;
    } finally {
      if (nativeTestMotorTimer) reze.clearTimer(nativeTestMotorTimer);
      if (nativeTestBotId > 0) {
        reze.bots.kick(nativeTestBotId, "selftest_done");
        nativeTestBotId = 0;
      }
    }

    // --- Phase 2: Causal BSP DAG & Dynamic A* Precondition Solver ---
    try {
      assert(typeof reze.bsp.getCausalGraph === "function", "missing reze.bsp.getCausalGraph");
      assert(typeof reze.bsp.parseSynthetic === "function", "missing reze.bsp.parseSynthetic");
      assert(typeof reze.bots.getWorldSnapshot === "function", "missing reze.bots.getWorldSnapshot");
      assert(typeof reze.bots.planPath === "function", "missing reze.bots.planPath");
      assert(typeof reze.bots.getGraphStats === "function", "missing reze.bots.getGraphStats");
      assert(typeof reze.bots.planSyntheticPath === "function", "missing reze.bots.planSyntheticPath");

      // 1. Recursive causal chain: gate_zm blocked -> btn_zm_open behind intact vent_zm
      const synBounds1 = [
        { mins: { x: -4096, y: -4096, z: -512 }, maxs: { x: 4096, y: 4096, z: 512 } }, // *0 world
        { mins: { x: 280, y: -64, z: 0 }, maxs: { x: 320, y: 64, z: 128 } },           // *1 gate_zm
        { mins: { x: 80, y: 240, z: 0 }, maxs: { x: 160, y: 280, z: 96 } },            // *2 vent_zm (thin along Y)
        { mins: { x: 160, y: 420, z: 32 }, maxs: { x: 192, y: 452, z: 64 } },          // *3 btn_zm_open
        { mins: { x: 280, y: 64, z: 0 }, maxs: { x: 320, y: 600, z: 128 } },           // *4 dividing wall north
        { mins: { x: 280, y: -600, z: 0 }, maxs: { x: 320, y: -64, z: 128 } },         // *5 dividing wall south
        { mins: { x: -200, y: 240, z: 0 }, maxs: { x: 80, y: 280, z: 128 } },          // *6 vent wall west
        { mins: { x: 160, y: 240, z: 0 }, maxs: { x: 280, y: 280, z: 128 } },          // *7 vent wall east
      ];
      const synEnts1 = [
        `{"classname" "info_player_start" "origin" "64 0 32"}`,
        `{"classname" "info_target" "targetname" "goal_pt" "origin" "520 0 32"}`,
        `{"classname" "func_door" "targetname" "gate_zm" "model" "*1"}`,
        `{"classname" "func_breakable" "targetname" "vent_zm" "health" "100" "model" "*2"}`,
        `{"classname" "func_button" "targetname" "btn_zm_open" "target" "gate_zm" "model" "*3"}`,
        `{"classname" "func_wall" "model" "*4"}`,
        `{"classname" "func_wall" "model" "*5"}`,
        `{"classname" "func_wall" "model" "*6"}`,
        `{"classname" "func_wall" "model" "*7"}`,
      ].join("\n");

      const recPlan = reze.bots.planSyntheticPath(
        synEnts1,
        synBounds1,
        {},
        { x: 64, y: 0, z: 32 },
        { x: 520, y: 0, z: 32 },
        { isZombie: true }
      );
      assert(recPlan.valid && !recPlan.partial, "recursive chain plan failed");
      assert(recPlan.subGoals.length >= 2, `expected >= 2 subGoals, got ${recPlan.subGoals.length}`);
      assert(
        recPlan.subGoals[0].action === "break" && recPlan.subGoals[0].label === "vent_zm",
        `expected subGoal[0]=break:vent_zm, got ${recPlan.subGoals[0].action}:${recPlan.subGoals[0].label}`
      );
      assert(
        recPlan.subGoals[1].action === "press" && recPlan.subGoals[1].label === "btn_zm_open",
        `expected subGoal[1]=press:btn_zm_open, got ${recPlan.subGoals[1].action}:${recPlan.subGoals[1].label}`
      );

      // 2. Open detour vs closed gate cost comparison
      const synBounds2 = [
        { mins: { x: -4096, y: -4096, z: -512 }, maxs: { x: 4096, y: 4096, z: 512 } },
        { mins: { x: 280, y: -64, z: 0 }, maxs: { x: 320, y: 64, z: 128 } },     // *1 main_gate
        { mins: { x: -400, y: -400, z: 32 }, maxs: { x: -368, y: -368, z: 64 } }, // *2 far_btn
        { mins: { x: 280, y: 64, z: 0 }, maxs: { x: 320, y: 180, z: 128 } },      // *3 wall between gate & detour
        { mins: { x: 280, y: -400, z: 0 }, maxs: { x: 320, y: -64, z: 128 } },    // *4 south wall
      ];
      const synEnts2 = [
        `{"classname" "info_player_start" "origin" "64 0 32"}`,
        `{"classname" "info_target" "targetname" "detour_a" "origin" "140 240 32"}`,
        `{"classname" "info_target" "targetname" "detour_b" "origin" "420 240 32"}`,
        `{"classname" "info_target" "targetname" "goal_2" "origin" "520 0 32"}`,
        `{"classname" "func_door" "targetname" "main_gate" "model" "*1"}`,
        `{"classname" "func_button" "targetname" "far_btn" "target" "main_gate" "model" "*2"}`,
        `{"classname" "func_wall" "model" "*3"}`,
        `{"classname" "func_wall" "model" "*4"}`,
      ].join("\n");
      const detourPlan = reze.bots.planSyntheticPath(
        synEnts2,
        synBounds2,
        {},
        { x: 64, y: 0, z: 32 },
        { x: 520, y: 0, z: 32 },
        { isZombie: false }
      );
      assert(detourPlan.valid && !detourPlan.partial, "detour plan failed");
      assert(
        detourPlan.subGoals[0].action === "move_to",
        `expected open detour move_to, got ${detourPlan.subGoals[0].action}`
      );

      // 3. Trigger-only breakable (SF_BREAK_TRIGGER_ONLY=1) routes to activator button
      const synBounds3 = [
        { mins: { x: -4096, y: -4096, z: -512 }, maxs: { x: 4096, y: 4096, z: 512 } },
        { mins: { x: 280, y: -64, z: 0 }, maxs: { x: 320, y: 64, z: 128 } },   // *1 glass_wall
        { mins: { x: 100, y: 120, z: 32 }, maxs: { x: 132, y: 152, z: 64 } }, // *2 trig_btn
        { mins: { x: 280, y: 64, z: 0 }, maxs: { x: 320, y: 500, z: 128 } },   // *3 wall N
        { mins: { x: 280, y: -500, z: 0 }, maxs: { x: 320, y: -64, z: 128 } }, // *4 wall S
      ];
      const synEnts3 = [
        `{"classname" "info_player_start" "origin" "64 0 32"}`,
        `{"classname" "info_target" "targetname" "goal_3" "origin" "520 0 32"}`,
        `{"classname" "func_breakable" "targetname" "glass_wall" "health" "1" "spawnflags" "1" "model" "*1"}`,
        `{"classname" "func_button" "targetname" "trig_btn" "target" "glass_wall" "model" "*2"}`,
        `{"classname" "func_wall" "model" "*3"}`,
        `{"classname" "func_wall" "model" "*4"}`,
      ].join("\n");
      const trigBrkPlan = reze.bots.planSyntheticPath(
        synEnts3,
        synBounds3,
        {},
        { x: 64, y: 0, z: 32 },
        { x: 520, y: 0, z: 32 },
        { isZombie: false }
      );
      assert(trigBrkPlan.valid && !trigBrkPlan.partial, "trigger-only breakable plan failed");
      assert(
        trigBrkPlan.subGoals[0].action === "press" && trigBrkPlan.subGoals[0].label === "trig_btn",
        `expected press:trig_btn, got ${trigBrkPlan.subGoals[0].action}:${trigBrkPlan.subGoals[0].label}`
      );

      // 4. Denial bridge vs obstacle vs boss classification + 5. Escape vehicle + rotor hurt clipping
      const synBounds4 = [
        { mins: { x: -4096, y: -4096, z: -512 }, maxs: { x: 4096, y: 4096, z: 512 } },
        { mins: { x: 100, y: -60, z: 0 }, maxs: { x: 300, y: 60, z: 16 } },    // *1 bridge_a
        { mins: { x: 80, y: -80, z: -300 }, maxs: { x: 320, y: 80, z: -180 } }, // *2 hurt pit
        { mins: { x: -96, y: -96, z: -48 }, maxs: { x: 96, y: 96, z: 112 } },   // *3 heli_esc
        { mins: { x: 900, y: -120, z: 72 }, maxs: { x: 1100, y: 120, z: 120 } },// *4 rotor hurt at top
        { mins: { x: 400, y: -40, z: 0 }, maxs: { x: 440, y: 40, z: 96 } },     // *5 boss_brk
      ];
      const synEnts4 = [
        `{"classname" "func_breakable" "targetname" "bridge_a" "health" "150" "model" "*1"}`,
        `{"classname" "trigger_hurt" "dmg" "500" "model" "*2"}`,
        `{"classname" "func_tracktrain" "targetname" "heli_esc" "origin" "1000 0 0" "target" "hp1" "speed" "200" "model" "*3"}`,
        `{"classname" "trigger_hurt" "targetname" "heli_rotor" "dmg" "200" "model" "*4"}`,
        `{"classname" "path_track" "targetname" "hp1" "origin" "1000 0 0" "target" "hp2"}`,
        `{"classname" "path_track" "targetname" "hp2" "origin" "2400 0 200"}`,
        `{"classname" "func_breakable" "targetname" "boss_cube" "health" "5000" "model" "*5"}`,
      ].join("\n");
      const parsed4 = reze.bsp.parseSynthetic(synEnts4, synBounds4, "syn4");
      assert(parsed4.valid, "parseSynthetic failed");
      const brkMap = new Map(parsed4.causal.breakables.map((b) => [b.targetname, b]));
      assert(brkMap.get("bridge_a")?.kind === "denial_bridge", "bridge_a not classified as denial_bridge");
      assert(brkMap.get("boss_cube")?.kind === "boss", "boss_cube not classified as boss");
      assert(parsed4.causal.vehicles.length === 1, "expected 1 vehicle");
      const heli = parsed4.causal.vehicles[0];
      assert(heli.isEscapeVehicle === true, "heli_esc should be escape vehicle");
      assert(heli.safeDeckMaxs.z <= 64.1, `rotor hurt should clip safeDeckMaxs.z <= 64, got ${heli.safeDeckMaxs.z}`);

      const vehPlan = reze.bots.planSyntheticPath(
        synEnts4,
        synBounds4,
        {},
        { x: 860, y: 0, z: 32 },
        { x: 2400, y: 0, z: 224 },
        { isZombie: false, allowVehicles: true }
      );
      assert(vehPlan.valid && vehPlan.subGoals.length >= 1, "vehicle plan failed");
      assert(
        vehPlan.subGoals[0].action === "board",
        `expected board subGoal, got ${vehPlan.subGoals[0].action}`
      );

      // 6. Zombie forward teleport shortcut (>1200u) vs inactive teleport
      const synBounds5 = [
        { mins: { x: -4096, y: -4096, z: -512 }, maxs: { x: 4096, y: 4096, z: 512 } },
        { mins: { x: 120, y: -48, z: 0 }, maxs: { x: 180, y: 48, z: 96 } }, // *1 tp_trig
      ];
      const synEnts5 = [
        `{"classname" "info_player_deathmatch" "origin" "0 0 32"}`,
        `{"classname" "trigger_teleport" "targetname" "zm_tp" "target" "tp_dest" "model" "*1"}`,
        `{"classname" "info_teleport_destination" "targetname" "tp_dest" "origin" "1700 0 32"}`,
        `{"classname" "info_target" "targetname" "human_front" "origin" "1900 0 32"}`,
      ].join("\n");
      const tpActivePlan = reze.bots.planSyntheticPath(
        synEnts5,
        synBounds5,
        { teleports: { zm_tp: { isActive: true } } },
        { x: 0, y: 0, z: 32 },
        { x: 1900, y: 0, z: 32 },
        { isZombie: true, allowTeleports: true }
      );
      assert(
        tpActivePlan.valid && tpActivePlan.subGoals[0].action === "teleport",
        `expected teleport subGoal, got ${tpActivePlan.subGoals[0]?.action}`
      );
      const tpOffPlan = reze.bots.planSyntheticPath(
        synEnts5,
        synBounds5,
        { teleports: { zm_tp: { isActive: false } } },
        { x: 0, y: 0, z: 32 },
        { x: 1900, y: 0, z: 32 },
        { isZombie: true, allowTeleports: true }
      );
      assert(
        tpOffPlan.subGoals[0]?.action !== "teleport",
        "inactive teleport must not emit teleport subGoal"
      );

      pass(
        "bots_phase2_causal_and_nav",
        `recursive=2sg detour=ok trig=ok heli_z=${Math.round(heli.safeDeckMaxs.z)} tp=ok`
      );
      counts.passed += 1;
    } catch (err) {
      fail("bots_phase2_causal_and_nav", err instanceof Error ? err.message : String(err));
      counts.failed += 1;
    }

    reze.server.print(`[REZE_NATIVE_TEST] STANDALONE SUMMARY: ${counts.passed} passed, ${counts.failed} failed`);
  }, asyncResultWindowMs);
}

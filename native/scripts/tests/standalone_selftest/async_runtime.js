import * as reze from "reze";
import * as core from "../../core/engine.js";
import * as classes from "../../modules/classes.js";
import * as combat from "../../modules/combat.js";
import * as bosses from "../../addons/bosses.js";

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
  const originalExpFlags = expTarget.flags;
  const originalExpVelocity = { ...expTarget.velocity };
  expTarget.flags = originalExpFlags | (1 << 12);
  expTarget.velocity = { x: 0, y: 0, z: 0 };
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

  // Timer callbacks may cancel later work and append enough timers to force a
  // vector reallocation.
  const appendedTimerTotal = 64;
  let timerMutatorFired = false;
  let timerCancelledCallbackFired = false;
  let timerCallbackInSameFrame = false;
  let appendedTimersFired = 0;
  let timerToCancel = 0;
  let timerMutatorFrameTime = 0;
  reze.setTimeout(() => {
    timerMutatorFired = true;
    timerMutatorFrameTime = reze.server.gameTime;
    reze.clearTimer(timerToCancel);
    for (let i = 0; i < appendedTimerTotal; i++) {
      reze.setTimeout(() => {
        if (reze.server.gameTime === timerMutatorFrameTime) {
          timerCallbackInSameFrame = true;
        }
        appendedTimersFired += 1;
      }, 0);
    }
  }, 1);
  timerToCancel = reze.setTimeout(() => {
    timerCancelledCallbackFired = true;
  }, 1);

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
            // This regression checks 2D dash-vs-wall stopping. Keep the
            // virtual wall vertically invariant when the target bot is
            // jumping or bhopping so gravity cannot turn the test into a
            // false "pass under wall" failure.
            minZ: fz - 1024,
            maxZ: fz + 1024,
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

  // Keep the existing YaPB scenario name when that adapter is selected.
  if (reze.bots.available() === true) {
    const backend = reze.bots.backend();
    record(
      runSync(backend === "native" ? "bots_native_backend_contract" : "bots_yapb_backend_contract", () => {
        assert(backend === "native" || backend === "yapb", `unexpected backend=${backend}`);
        assert(typeof reze.bots.version() === "string", "version() must return a string");
        for (const name of [
          "setBackend", "setNativeConfig", "list", "count", "isBot", "add", "kick", "quota", "setQuota",
          "setGoal", "setGoalNode", "setMovement", "setLookAt", "getPathNode",
          "setDifficulty", "setPersonality", "getState", "hasGraph", "nodeCount",
          "findNearestNode", "getNodeOrigin", "getNodeFlags", "isNodeReachable",
          "getNodeDistance", "setChatMode", "getChatMode", "sendChat",
        ]) {
          assert(typeof reze.bots[name] === "function", `reze.bots.${name} missing`);
        }
        assert(typeof reze.bots.hasGraph() === "boolean", "hasGraph() must return a boolean");
        assert(typeof reze.bots.nodeCount() === "number", "nodeCount() must return a number");
        const ids = reze.bots.list();
        const count = reze.bots.count();
        assert(Array.isArray(ids), "list() must return an array");
        assert(count >= 0 && count <= ids.length, `count=${count} list.length=${ids.length}`);
        for (const id of ids) {
          assert(reze.bots.isBot(id) === true, `list() returned non-bot id=${id}`);
          const st = reze.bots.getState(id);
          assert(st !== null, `getState(${id}) returned null`);
          assert(typeof st.stuck === "boolean", `getState(${id}).stuck must be boolean`);
          assert(typeof st.moving === "boolean", `getState(${id}).moving must be boolean`);
          assert(typeof st.pathLength === "number", `getState(${id}).pathLength must be number`);
          assert(typeof st.clip === "number", `getState(${id}).clip must be number`);
          assert(typeof reze.bots.getChatMode(id) === "string", `getChatMode(${id}) must return string`);
        }
        return `backend=${backend} count=${count} quota=${reze.bots.quota()} graph=${reze.bots.hasGraph()}`;
      })
    );
  }

  reze.setTimeout(() => {
    const currentTarget = reze.players.byId(expId);
    if (currentTarget?.connected) {
      currentTarget.flags = originalExpFlags;
      currentTarget.velocity = originalExpVelocity;
    }
    if (typeof unsubExp === "function") unsubExp();
    if (typeof unsubSweep === "function") unsubSweep();
    if (sweepLaserId > 0) reze.lasers.remove(sweepLaserId);
    const afterExp = classes.getStat(expId, "speed");
    try {
      assert(timerMutatorFired, "timer mutator callback did not fire");
      assert(!timerCancelledCallbackFired, "cancelled timer callback fired");
      assert(!timerCallbackInSameFrame, "new timer fired during its originating game frame");
      assert(
        appendedTimersFired === appendedTimerTotal,
        `only ${appendedTimersFired}/${appendedTimerTotal} appended timers fired`
      );
      pass(
        "native_timer_mutation_contract",
        `cancelled=skipped appended=${appendedTimersFired}`
      );
      counts.passed += 1;
    } catch (err) {
      fail("native_timer_mutation_contract", err instanceof Error ? err.message : String(err));
      counts.failed += 1;
    }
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

    reze.server.print(`[REZE_NATIVE_TEST] STANDALONE SUMMARY: ${counts.passed} passed, ${counts.failed} failed`);
  }, asyncResultWindowMs);
}

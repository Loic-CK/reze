import * as reze from "reze";
import * as bossAi from "../../addons/boss_ai.js";
import * as bosses from "../../addons/bosses.js";

export function runBossAiTests(runner) {
  const {
    record,
    runSync,
    assert,
    findAliveHumanBot,
  } = runner;

  record(
    runSync("boss_ai_motor_and_anti_stuck", () => {
      const hb = findAliveHumanBot();
      assert(hb && hb.connected, "no alive human bot for boss motor/anti-stuck/AI test");

      // Native 60 Hz boss motor API surface must exist
      assert(reze.bossMotor && typeof reze.bossMotor === "object", "reze.bossMotor is missing");
      for (const fn of ["register", "unregister", "clear", "setCommand", "getState", "pushNearby"]) {
        assert(typeof reze.bossMotor[fn] === "function", `reze.bossMotor.${fn} is not a function`);
      }
      assert(typeof reze.entities.traceHull === "function", "reze.entities.traceHull is not a function");

      // Preset tuning used by the independent boss AI
      assert(
        bosses.PRESETS.controller.seq.walk === 16,
        `controller.seq.walk=${bosses.PRESETS.controller.seq.walk} != 16`
      );
      assert(
        bosses.PRESETS.gargantua.meleeDamage <= 30,
        `gargantua.meleeDamage=${bosses.PRESETS.gargantua.meleeDamage} > 30`
      );

      let boss = null;
      try {
        boss = bosses.spawnBossAtPlayer(hb.id, { preset: "gargantua", baseHp: 1000, hpPerHuman: 0 });
        assert(boss && boss.entId > 0, "spawnBossAtPlayer returned null/invalid boss");

        // MOVETYPE_NONE (0): the 60 Hz motor drives movement, no noclip double-integration
        const ent = reze.entities.byId(boss.entId);
        assert(
          ent && ent.valid && ent.moveType === 0,
          `boss entity not MOVETYPE_NONE (valid=${ent && ent.valid}, moveType=${ent && ent.moveType})`
        );

        const spawnOrigin = { x: ent.origin.x, y: ent.origin.y, z: ent.origin.z };
        const bossFloorZ = Number.isFinite(boss.floorZ) ? boss.floorZ : spawnOrigin.z - 4;

        // Regression (wall-spawn/leash-warp): a hold command that OMITS
        // leashCenter must NOT warp the boss toward {0,0,0}.
        reze.bossMotor.setCommand(boss.entId, { mode: "hold", animLocked: true });
        const leashDrift = Math.hypot(ent.origin.x - spawnOrigin.x, ent.origin.y - spawnOrigin.y);
        assert(
          leashDrift < 32,
          `omitting leashCenter warped boss ${Math.round(leashDrift)}u from spawn origin (leash default {0,0,0})`
        );

        // Independent boss AI starts in spawn_intro, phase 1
        const ai0 = bosses.getBossAiState(boss.entId);
        assert(
          ai0 && ai0.state === "spawn_intro" && ai0.phase === 1,
          `AI wrong at spawn (state=${ai0 && ai0.state}, phase=${ai0 && ai0.phase})`
        );

        // The motor owns the boss from spawn
        const m0 = reze.bossMotor.getState(boss.entId);
        assert(m0 && m0.active === true, `bossMotor inactive at spawn (active=${m0 && m0.active})`);

        // 3-arg setAnim (sequence, framerate, forceRestart) must not throw
        let animThrew = false;
        try {
          ent.setAnim(boss.preset.seq.attack, 1.0, true);
        } catch (err) {
          animThrew = true;
        }
        assert(!animThrew, "ent.setAnim(seq, 1.0, true) threw");

        // Anti-stuck push must execute cleanly
        let pushThrew = false;
        try {
          reze.bossMotor.pushNearby(boss.entId, 120, 260);
        } catch (err) {
          pushThrew = true;
        }
        assert(!pushThrew, "bossMotor.pushNearby(120, 260) threw");

        // traceHull must return an object with a finite fraction
        const th = reze.entities.traceHull(
          hb.origin,
          { x: hb.origin.x + 16, y: hb.origin.y, z: hb.origin.z },
          1,
          hb.id,
          true
        );
        assert(
          th && typeof th === "object" && Number.isFinite(th.fraction),
          `traceHull fraction not finite (fraction=${th && th.fraction})`
        );

        // 1000 -> 550 HP (55%): AI advances to phase 2
        const hp1 = bosses.damageBoss(boss.entId, hb.id, 450);
        assert(Math.round(hp1) === 550, `expected 550 HP after 450 dmg, got ${hp1}`);
        const ai1 = bosses.getBossAiState(boss.entId);
        assert(ai1 && ai1.phase === 2, `phase=${ai1 && ai1.phase} != 2 at 55% HP`);

        // 550 -> 300 HP (30%): enrage + phase 3
        const hp2 = bosses.damageBoss(boss.entId, hb.id, 250);
        assert(Math.round(hp2) === 300, `expected 300 HP after 250 dmg, got ${hp2}`);
        assert(boss.enraged === true, `enraged=${boss.enraged} != true at 30% HP`);
        const ai2 = bosses.getBossAiState(boss.entId);
        assert(ai2 && ai2.phase === 3, `phase=${ai2 && ai2.phase} != 3 at 30% HP`);

        // Despawn must tear down both the motor and the AI state
        bosses.despawnAllBosses();
        assert(reze.bossMotor.getState(boss.entId) === null, "bossMotor.getState not null after despawn");
        assert(bosses.getBossAiState(boss.entId) === null, "getBossAiState not null after despawn");

        // Regression (arena-center resolution): second spawn inside a 4-wall
        // box centered on the already-verified clear spawnOrigin (±160u ring) —
        // the boss must end up centered inside the arena wall ring, not stuck at
        // a wall edge nor warped toward {0,0,0}.
        const acx = spawnOrigin.x;
        const acy = spawnOrigin.y;
        const wallFloorZ = bossFloorZ;
        const ring = 160;
        const wallStructures = [
          { kind: "wall", pointA: { x: acx - ring, y: acy - ring, z: wallFloorZ }, pointB: { x: acx + ring, y: acy - ring, z: wallFloorZ }, floorZ: wallFloorZ },
          { kind: "wall", pointA: { x: acx + ring, y: acy - ring, z: wallFloorZ }, pointB: { x: acx + ring, y: acy + ring, z: wallFloorZ }, floorZ: wallFloorZ },
          { kind: "wall", pointA: { x: acx + ring, y: acy + ring, z: wallFloorZ }, pointB: { x: acx - ring, y: acy + ring, z: wallFloorZ }, floorZ: wallFloorZ },
          { kind: "wall", pointA: { x: acx - ring, y: acy + ring, z: wallFloorZ }, pointB: { x: acx - ring, y: acy - ring, z: wallFloorZ }, floorZ: wallFloorZ },
        ];
        const boss2 = bosses.spawnBoss({
          preset: "gargantua",
          baseHp: 1000,
          hpPerHuman: 0,
          origin: { x: acx + 24, y: acy + 12, z: wallFloorZ + 36 },
          floorZ: wallFloorZ,
          arenaRadius: 320,
          structures: wallStructures,
        });
        assert(boss2 && boss2.entId > 0, "wall-ring spawnBoss returned null/invalid boss");
        const centerDist = Math.hypot(boss2.origin.x - acx, boss2.origin.y - acy);
        assert(
          centerDist <= 48,
          `boss not centered inside arena wall ring (dist=${Math.round(centerDist)}u from spawnOrigin > 48u)`
        );

        // Regression (placed arena-wall awareness): extractArenaWalls + raycastArenaWalls2D
        // must detect placed wall segments and prevent charge selection straight through them.
        const extractedWalls = bossAi.extractArenaWalls(boss2);
        assert(extractedWalls.length === 4, `expected 4 extracted arena walls, got ${extractedWalls.length}`);
        const hitDist = bossAi.raycastArenaWalls2D(boss2.origin, 0, 1, 300, extractedWalls, 32);
        assert(
          hitDist < 160,
          `raycastArenaWalls2D missed placed north wall (hitDist=${hitDist.toFixed(1)} >= 160)`
        );
        const blockedCharge = bossAi.selectBestAbility(
          boss2,
          boss2.origin,
          {
            id: hb.id,
            origin: { x: boss2.origin.x, y: boss2.origin.y + 240, z: boss2.origin.z },
            velocity: { x: 0, y: 0, z: 0 },
          },
          ["charge"]
        );
        assert(
          blockedCharge === null,
          `charge selected straight through placed arena wall (got ${blockedCharge})`
        );

        // Regression (far-arena abilities + no empty-air slam):
        // 1) slam must NOT score > 0 when no eligible player is within slam range.
        const emptyAirOrigin = { x: hb.origin.x, y: hb.origin.y, z: hb.origin.z + 600 };
        const emptyAirBoss = {
          entId: boss2.entId,
          presetKey: "gargantua",
          preset: bosses.PRESETS.gargantua,
          origin: emptyAirOrigin,
          arenaRadius: 573,
          enraged: false,
          testMode: true,
          structures: [],
          gate: null,
        };
        const emptyAirSlam = bossAi.selectBestAbility(
          emptyAirBoss,
          emptyAirOrigin,
          { id: hb.id, origin: { x: emptyAirOrigin.x + 530, y: emptyAirOrigin.y, z: emptyAirOrigin.z }, velocity: { x: 0, y: 0, z: 0 } },
          ["slam"]
        );
        assert(emptyAirSlam === null, `slam selected on empty air at 530u (got ${emptyAirSlam})`);

        // 2) On a 573u-radius arena at 530u along a clear BSP sightline, gap-closer /
        // ranged abilities (charge / laser_sweep) must remain selectable, and charge
        // must still be allowed when the target stands ~35u in front of a back wall.
        let clearDir = null;
        for (let k = 0; k < 16; k++) {
          const ang = (k / 16) * Math.PI * 2;
          const ux = Math.cos(ang);
          const uy = Math.sin(ang);
          const trOpen = reze.entities.traceLine(
            { x: hb.origin.x, y: hb.origin.y, z: hb.origin.z + 36 },
            { x: hb.origin.x + ux * 540, y: hb.origin.y + uy * 540, z: hb.origin.z + 36 },
            boss2.entId,
            true
          );
          if (trOpen && !trOpen.allSolid && trOpen.fraction >= 0.99) {
            clearDir = { ux, uy };
            break;
          }
        }
        if (clearDir) {
          const farArenaBoss = {
            entId: boss2.entId,
            presetKey: "gargantua",
            preset: bosses.PRESETS.gargantua,
            origin: hb.origin,
            arenaRadius: 573,
            enraged: false,
            testMode: true,
            structures: [],
            gate: null,
          };
          const farTgt = {
            id: hb.id,
            origin: { x: hb.origin.x + clearDir.ux * 530, y: hb.origin.y + clearDir.uy * 530, z: hb.origin.z },
            velocity: { x: 240, y: 0, z: 0 },
          };
          const farChoice = bossAi.selectBestAbility(farArenaBoss, hb.origin, farTgt, ["charge", "laser_sweep"]);
          assert(
            farChoice === "charge" || farChoice === "laser_sweep",
            `expected charge/laser_sweep at 530u in 573u arena, got ${farChoice}`
          );

          const perpX = -clearDir.uy;
          const perpY = clearDir.ux;
          const wallCenterX = hb.origin.x + clearDir.ux * 300;
          const wallCenterY = hb.origin.y + clearDir.uy * 300;
          const backWallBoss = {
            ...farArenaBoss,
            structures: [
              {
                kind: "wall",
                pointA: { x: wallCenterX - perpX * 160, y: wallCenterY - perpY * 160, z: wallFloorZ },
                pointB: { x: wallCenterX + perpX * 160, y: wallCenterY + perpY * 160, z: wallFloorZ },
                floorZ: wallFloorZ,
                height: 140,
                thickness: 28,
              },
            ],
          };
          const inFrontOfWallTgt = {
            id: hb.id,
            origin: { x: hb.origin.x + clearDir.ux * 245, y: hb.origin.y + clearDir.uy * 245, z: hb.origin.z },
            velocity: { x: 0, y: 0, z: 0 },
          };
          const nearWallCharge = bossAi.selectBestAbility(backWallBoss, hb.origin, inFrontOfWallTgt, ["charge"]);
          assert(
            nearWallCharge === "charge",
            `charge wrongly blocked when target is in front of back wall (got ${nearWallCharge})`
          );
        }

        // Unit: extractArenaWalls must convert BOTH placed structure walls and
        // the boss energy gate into collision walls, and must inflate the half
        // thickness of a diagonal wall (stair-stepped AABB protrusion) instead
        // of the bare axis-aligned 14u. Synthetic 288u diagonal wall at 45 deg
        // with thickness 28 ((0,0)->(204,204)) plus a gate barrier.
        const syntheticBoss = {
          structures: [
            {
              kind: "wall",
              pointA: { x: 0, y: 0, z: 0 },
              pointB: { x: 204, y: 204, z: 0 },
              floorZ: 0,
              height: 140,
              thickness: 28,
            },
          ],
          gate: {
            pointA: { x: 320, y: 0, z: 0 },
            pointB: { x: 320, y: 128, z: 0 },
            floorZ: 0,
            height: 160,
          },
        };
        const syntheticWalls = bossAi.extractArenaWalls(syntheticBoss);
        assert(
          syntheticWalls.length === 2,
          `expected 2 extractArenaWalls walls (1 structure wall + 1 gate wall), got ${syntheticWalls.length}`
        );
        const diagWall = syntheticWalls.find((w) => Math.hypot(w.bx - w.ax, w.by - w.ay) >= 280);
        assert(diagWall !== undefined, "diagonal 288u wall missing from extractArenaWalls output");
        assert(
          diagWall.halfThickness >= 25,
          `diagonal wall halfThickness=${diagWall.halfThickness} < 25 (stair-stepped AABB protrusion not accounted for, bare 14)`
        );

        return `ent=${boss.entId} preset=gargantua hp=1000->550(p2)->300(p3,enraged) motor=active->null ai=spawn_intro/p1->null trace=ok leashNowarp=${Math.round(leashDrift)}u arenaCenterDist=${Math.round(centerDist)}u wallRay=${Math.round(hitDist)}u`;
      } finally {
        bosses.despawnAllBosses();
      }
    })
  );
}

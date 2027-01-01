# Changelog

All notable changes to ReZE are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html)
(stable version `X.Y.Z`, beta `X.Y.Z-beta.N`, or release candidate
`X.Y.Z-rc.N` in `VERSION`; release tags use the same value with a `v` prefix).

## [Unreleased]

### Added

- Implemented ReZE Native bot brain Phase 4 (per-bot JS/C++ authority,
  multi-point spatial slots, smart-object/IAUS fixes & outcome-aware ghost
  mining):
  - Added per-bot `controlledMask` across `BrainStatus` (`engine_api.h`,
    `brain_host.cpp`), `Bots_brainStatus` (`native/src/js_bindings/bots.cpp`),
    `BotBrainStatus` (`native/scripts/types/reze.d.ts`, regenerated
    `docs/REZE_API.md` & `docs/reze-api.json`), and
    `native/scripts/addons/bots/runtime.js` so JS stuck recovery only runs for
    uncontrolled bots without overriding C++-owned motors.
  - Added tall-door base-poly centroid fallback (`LocateBase`), vehicle
    `model="*N"` → `bspModelIndex` matching, and multi-point spatial slot
    allocation (`slotPos`/`slotPoly`) for `DefendChoke`, `ShootBarrier`, and
    `BoardVehicle` (`tactical_types.h`, `smart_objects.cpp`, `iaus.cpp`).
  - Rejected unbound BSP interactive smart objects while preserving ghost
    triggers, replaced constant `PressTrigger` secondary consideration with
    `LineProximity`, integrated live `healthFrac` and `nearestLaserThreat`
    IAUS inputs, decayed commitment bonuses cleanly to `1.0` with an `8s`
    `PressTrigger` timeout, fixed `RetreatFlow` respecting adjacent
    `d.goalPoly` detours, dispatched `RequiresTouch` (close approach only) /
    `RequiresShoot` / `RequiresUse`, and emitted `DoorUnblocked` causality
    events (`brain_host.cpp`).
  - Made ghost mining outcome-aware (`ghost_miner.cpp`: removed blind
    last-node `utility = 1.0`, capped partial progress at `0.35`, gated
    stationary-firing `holdAffinity` on `>= 64u` displacement) and protected
    unique bridge jumps when replacing redundant links at `kMaxOffMeshLinks`
    (`ghost_io.cpp`).

### Fixed

- Enforced GoldSrc vertical jump feasibility (`s.end.z - in.pos.z > 64.f` in
  `needTakeoffHeight`), extended `lowVentEntry` full-duck wait
  (`0.42s -> 0.55s`), closed `overUpwardLedge`'s `[0, 8]` forward-motion gap
  that fell through to runtime reverse braking, scaled descending
  `overUpwardLedge` air-braking for high-speed overshoots and far drift
  (`pastEnd > 16.f`), gated `lipSpeedReady`'s `0.12s` fallback against
  off-center crawls, allowed `1.25x` cross-velocity on converging past-lip
  upward launches, and lowered mid-air upward crouch-tuck from `+32u` to
  `> kStepHeight` in `traversal_fsm.h` with updated/added `constexpr`
  regression tests (`624`, `644`, `650`, `651`, `653`–`657`) in
  `traversal_fsm_extra_tests2.h` (`TOTAL lk: 8 -> 6` all-time low [-25%],
  `st: 407 -> 387`, `off_f: 70 -> 46` all-time low [-34%],
  `off_gnd: 40 -> 5` all-time low [-87.5%, 5/6 suites at 0], `dth=1`,
  `so_to=0`, `PK_45` `100.0/100.0%` / `lk=2` / `st=77`, `JP_S2` `lk=1` /
  `st=49`, `PC_20` `lk=0` / `st=56`, `PC_55` `lk=0`).
- Fixed ladder top completion-before-timeout (`ladderReachedTop`), rising
  upward airborne `BuildSpeed` shortcut, high-arc `+96u` upward `AirControl`
  air-strafe, `lowVentEntry` (`crouchEnd`) early-crouch full-duck wait with a
  `fwdVel >= 10.f` backward-launch guard, and descending crouch-tuck
  hysteresis (`+24u` when `vel.z <= 0`) in `traversal_fsm.h` with 6 paired
  `constexpr` regression tests (`647`–`652`) in `traversal_fsm_extra_tests2.h`
  (`JP_S1 PASS/CLEAN` [`tort=1.17`, `stall=0`, `lk=0`, `off_f=0`], `TOTAL`
  `off_f=70` all-time low, `off_gnd=40` [-32% vs R76, -46% vs R73], `lk=8`,
  `so_to=0`, `PC_20`/`PC_55` `lk=0`, `PK_20` `lk=1`, `lk#991`/`lk#811`/`lk#0`
  all `0`).
- Widened `lipFlat` diagonal-beam approach range (`24.f -> 32.f`) and tightened
  `badDiverge`'s narrow upward threshold when already off-center
  (`latOff > 10.f ? 35.f : 60.f`) in `traversal_fsm.h`, with paired
  `constexpr` regression tests (`645`–`646`) in `traversal_fsm_extra_tests2.h`
  (`TOTAL lk: 11 -> 8` tied all-time low [-27%], `off_f: 86 -> 75` all-time
  low, `PK_45 lk=1`, `JP_S1 lk=0`/`st=10`/`tort=4.5`, `PC_55 lk=0`,
  `lk#52`/`lk#831`/`lk#748`/`lk#735`/`lk#829 -> 0`).
- Hardened upward lip launch, long-jump crouch-tuck, and front-lip rebound in
  `traversal_fsm.h` (`highWideUp` on `span >= 60.f && upwardJump`,
  `highShortUp` gating the `0.12s` `lipSpeedReady` fallback and
  `minWaitSpeedOk`, tightened `wallBlockedUp`, `needTakeoffHeight` wait-timer
  reset bounded by `totalTimeSec < 1.2f`, `badDiverge` center-line carveout
  `latOff > 6.f`, `lipEdgeUrgent` `0.09f` lead / converging `20u` offset /
  `150u/s` upward cap, `overUpwardLedge` front-lip rebound push, and mid-air
  crouch-tuck on all `longJump`s) with 8 paired `constexpr` regression tests
  (`637`–`644`) in `traversal_fsm_extra_tests2.h` (`PK_20` flow
  `76.3% -> 85.6/84.4%` best ever, `PC_55` `st: 100 -> 70` best ever [-30%],
  `3/6` suites `off_f=0`/`off_gnd=0` [`JP_S1`, `PC_20`, `PC_55`],
  `lk#1012`/`lk#132`/`lk#982 -> 0`, `so_to=0`, `TOTAL lk=11`, `st=394`).
- Skipped `Align`'s `24u` rear run-up offset on short `< 44u` hops so bots do
  not back off narrow beams, and added a physical `badDiverge` guard
  (`latVel > 100.f` or `span < 44.f && dz >= 32.f && latVel > 60.f` while
  diverging) on upward `alignedTakeoff` and `lipEdgeUrgent` in
  `traversal_fsm.h` with 2 `constexpr` regression tests in
  `traversal_fsm_extra_tests2.h` (`st: 399 -> 335` all-time low [-16%],
  `off_gnd: 74 -> 56` all-time low [-24%], `off_f: 85 -> 76`, `JP_S2`
  `lk#449: 3 -> 0` / `st: 45 -> 21` / `tort: 17.6 -> 3.4`, `PK_45`
  `lk#255`/`lk#749`/`lk#110 -> 0`, `PC_20` `45.2% -> 77.5/76.6%` / `lk=0`,
  `PK_20` `70.8% -> 76.3/74.7%`, `PC_55` `100.0/99.6%` / `lk=0`, `so_to=0`).
- Added a per-bot `1.5s` failed-link cooldown (`IsLinkOnCooldown` in `nav_io.h`,
  wired into `MotorState` in `brain_host.cpp` with unit checks in
  `tests/bot_brain_extra_tests.h`) to break rapid closed-door jump loops, and
  introduced `wideFlatGap` (`effectiveSpan >= 168.f && end.z >= start.z - 16.f`)
  to require `0.62 * requiredSpeed` on wide-gap emergency launches in
  `traversal_fsm.h` with a `constexpr` test in `traversal_fsm_extra_tests2.h`
  (`TOTAL lk: 20 -> 8` all-time low [-60% vs R72, -20% vs R70]; `4/6` suites
  at `lk=0` [`JP_S1`, `PK_20` (`17 -> 0`), `PC_20`, `PC_55` (`2 -> 0`)],
  `PK_45` `st=79`/`tort=48.1`, `JP_S2` `tort=17.6`/`flow_disconnect=0`,
  `PC_55` `off_f=0`/`flow_disconnect=0`, `so_to=0`).
- Guarded `BuildSpeed`'s upward-jump falling shortcut with `along >= -16.f`
  for lower-ramp back-approaches, allowed non-`maxRangeJump` long jumps
  already past `start` (`along <= -2.f`) to launch at `0.30 * requiredSpeed`,
  and raised `overUpwardLedge` air-brake gain to `0.35f` while descending in
  `traversal_fsm.h` with 3 `constexpr` regression tests in
  `traversal_fsm_extra_tests2.h` (`JP_S1` `PASS/CLEAN` [`tort=1.05`, `lk=0`,
  `trg=2`], `JP_S2` `100.0/100.0%` / `lk=0` [`4 -> 0`], `PK_45` `100.0/100.0%`
  / `lk=1` [`6 -> 1`] / `trg=25` / `tort=70.7`, `lk#204`/`lk#1012`/`lk#131`
  all `0`, `so_to=0`).
- Changed `lipFlat` to a speed-proportional lead (`max(6.f, fwdVel * 0.08f)`),
  extended `AirControl` timeout up to `min(4.5f, 2x)` during active
  low-gravity free-fall (`pos.z > end.z + 16.f && vel.z <= -100.f`), and
  added `onDropTopLip` forward steering + ground-exit guard for downward drops
  in `traversal_fsm.h` with 3 `constexpr` regression tests in
  `traversal_fsm_extra_tests2.h` (`st: 425 -> 352` [-17%], `PK_20`
  `78.0/77.3% -> 81.1/78.6%` / `lk: 3 -> 1`, `PC_20` `70.3/69.8% -> 77.6/77.6%`
  / `st: 88 -> 46` / `off_f=0`, `JP_S2` `tort: 3245.2 -> 1.2`, `PC_55` `lk=0`,
  all 10 Round 70 failing links eliminated, `so_to=0`).
- Extended `lipUp` anticipation lead from `0.08f` to `0.11f` for aligned fast
  upward step approaches, added `lipFlat` (`along <= 6.f`, `range <= 24.f`,
  `fwdVel >= 80.f`, `!divergingLat`) so flat short-gap hops launch before
  walking off edges, and widened `ConfirmSupport` `climbedStartOverlap`
  lateral tolerance from `24.f` to `32.f` (one player hull width) in
  `traversal_fsm.h` with 3 `constexpr` regression tests in
  `traversal_fsm_extra_tests2.h` (`lk: 15 -> 10` all-time low [-33%],
  `off_f: 122 -> 69` [-43%], `off_gnd: 60 -> 59`, `st: 452 -> 425`,
  `JP_S1` `PASS/CLEAN` [`tort=1.1`, `st=14`, `stall=0`], `PK_45`
  `100.0/100.0%` / `lk=3` / `off_f=17` / `trg=24`, `PC_55` `lk=0` / `off_f=2`,
  `lk#27`, `lk#748`, `lk#309`, `lk#689`, `lk#132`, `lk#14`, `lk#16` all `0`,
  `so_to=0`).
- Applied GoldSrc orthogonal air-strafe in `AirControl` for upward jumps with
  real flight spans (`span >= 48u`, `len2D(toEnd) > 20u`), allowed
  `maxRangeJump` last-tick `edgeCross` launch at `along <= 6.f` and
  `fwdVel >= 0.62 * requiredSpeed` even when laterally diverging, and exempted
  beveled cliff lips inside `[-12.f, 4.f]` along-axis from
  `needTakeoffHeight` in `traversal_fsm.h` with `constexpr` regression tests in
  `traversal_fsm_extra_tests.h` and `traversal_fsm_extra_tests2.h`
  (`traversal_fsm.cpp` includes `traversal_fsm_extra_tests2.h` to stay under
  the 1,000-line ceiling; `lk: 17 -> 15` all-time low, `off_gnd: 63 -> 60`,
  `PK_20` `75.5/74.0% -> 82.1/81.6%` / `tort: 79.9 -> 25.8`, `PC_20`
  `72.6/71.3% -> 75.5/75.4%`, `PK_45` `100.0/100.0%` / `lk=7`, `lk#112`,
  `lk#58`, `lk#831`, `lk#1012`, `lk#982`, and `lk#108` all `0`, `so_to=0`).
- Gated the downward long-gap `0.10f` `edgeCross` lead (`dropLead`) on
  `fwdVel >= 0.85 * requiredSpeed` and widened `longJump` `ConfirmSupport`
  `acceptRadius` from `48.f` to `64.f` in `traversal_fsm.h` with 2 `constexpr`
  regression tests in `traversal_fsm_extra_tests.h` (`PK_45 lk#110: 4 -> 0`,
  `lk: 22 -> 17`, `st: 466 -> 388`, `off=4`, `JP_S2` `100.0/100.0%`/`st=24`,
  `PC_55` `st: 128 -> 80`/`tort: 11.3M -> 430`, `so_to=0`).
- Allowed `lipEdgeUrgent` (`fwdVel >= 75`, `stateTimeSec >= 0.08s`) to bypass
  `highWideUp`'s speed gate on the last ground tick of upward cliff edges, and
  widened `ConfirmSupport` `climbedStartOverlap` to accept upper-platform
  landings between `start` and `end` (`<= 80u` links, `landLatErr <= 24u`) in
  `traversal_fsm.h` with 2 `constexpr` regression tests in
  `traversal_fsm_extra_tests.h` (total `off: 34 -> 26 -> 4` [-88%], `PK_20`
  `lk: 6 -> 3`/`off: 17 -> 3`, `JP_S1`/`PC_20`/`PC_55` all `lk=0`, `PK_45`
  `100.0/100.0%`, `so_to=0`).
- Widened `needTakeoffHeight` from `8.f` to `12.f` for beveled cliff lips,
  gated the `0.35f` emergency `edgeCross` launch on `!maxRangeJump`, and raised
  `AirControl`'s upward-jump forward-push ceiling from `end.z + 8.f` to
  `end.z + 24.f` in `traversal_fsm.h` with 3 `constexpr` regression tests in
  `traversal_fsm_extra_tests.h` (`lk#982: 3->0`, `PK_45 lk#1012: 2->0`,
  `PC_55 lk#477/680: 2->0`, `PK_20` `86.7/75.7%`, `PK_45` `100.0/100.0%`,
  `PC_55` `trg=18`, `off: 34->26`, `so_to=0`).
- Added `RetreatFlow` flow-progress stagnation escalation (`bestFlow`/`flowTime`
  on `StuckAnchor`, escalating `stuckSec >= 4.f` after `12s` without `>= 64u`
  flow improvement) in `nav_io.h` and `brain_host.cpp` with regression tests in
  `tests/bot_brain_extra_tests.h` (`PK_45` `p=1222` `3,095 -> 20` frames,
  `med_flow` `84.5% -> 99.9%`, `tort` `17,472 -> 23.0`, `JP_S1`/`JP_S2`/`PC_20`
  all `lk=0`, totals `lk=8`, `st: 660 -> 364`, `so_to=0`).
- Extended `maxTotalTime` up to `2x` while actively climbing on a ladder
  (`|vel.z| >= 40` in climb direction), required `fwdVel >= 110` on high wide
  upward jumps (`span >= 60, dz >= 32`), and added an urgent cliff-lip upward
  jump fallback (`lipEdgeUrgent`, guarded on `stateTimeSec >= 0.08s`) in
  `traversal_fsm.h` with 3 `constexpr` regression tests in
  `traversal_fsm_extra_tests.h` (`JP_S1` `PASS/CLEAN` with `tort=1.1`,
  `PC_20` `lk=0`, `PC_55` `lk=0`, `PK_20` `78.0/76.5%`, total `lk=8`).
- Lowered `ShouldTryWarp` off-mesh air-trapped V-wedge threshold from `2.f` to
  `1.f` (`nav_io.h`), released `lowPassage` ground crouch during `> 32u`
  upward jumps via `ShouldReleaseCrouchForUpwardJump` (`brain_host.cpp`), and
  completed pre-air `BuildSpeed`/`ArmJump`/`ConfirmTakeoff` states once
  grounded past thin upward vent landing polys (`traversal_fsm.h`), with
  regression tests in `tests/bot_brain_extra_tests.h` and
  `traversal_fsm_extra_tests.h` (`PK_20` flow `55.7/53.8% -> 75.7/74.1%`,
  `PK_45` `lk=1`/`off=0`/`trg=25`, `JP_S1` `lk=0`, `PC_55` `lk=0`/`off=0`,
  totals `st: 338 -> 305`, `off: 52 -> 27`, `so_to: 0`).
- Raised `maxRangeJump` `edgeCross` lead time from `0.045f` to `0.075f` so
  bots jump before stepping off max-range chasm cliffs in one brain tick, and
  widened `ConfirmSupport` `zOk` symmetric tolerance to `32.f` strictly for
  `longJump` landings beside sloped ramps while keeping short upward jumps
  gated by `kStepHeight` (`traversal_fsm.h`, `traversal_fsm_extra_tests.h`).
- Scoped `wallBlockedUp` to adjacent walls (`span < 44.f`), guarded
  `tightReady`'s `stateTimeSec >= 0.25f` fallback on
  `fwdVel >= 0.f && latVel <= 60.f`, and gated `AirControl`'s upward-jump
  full-throttle push on `dot(xy(s.end - in.pos), dir) > 0.f`
  (`traversal_fsm.h`, `traversal_fsm_extra_tests.h`) so bots past an upward
  ledge fall through to PD air-braking instead of slingshotting across narrow
  landings.
- Added `needTakeoffHeight` in `BuildSpeed` so upward ramp jumps climb to
  `s.start.z` before launching, widened `edgeCross` lead time to `0.10f` for
  downward long gap jumps (`s.end.z < s.start.z - 16.f`), and clamped
  `RecoveryDirection` against nearby `kBorderDropoff` edges
  (`traversal_fsm.h`, `traversal_fsm_extra_tests.h`,
  `tests/bot_brain_extra_tests.h`).
- Completed `BuildSpeed` immediately when already landed on `s.endPoly` and
  gated `BuildSpeed` water-exit `out.jump` on
  `in.submerged || along <= 28.f || s.start.z > in.pos.z + 16.f`
  (`traversal_fsm.h`, `traversal_fsm_extra_tests.h`) to prevent premature
  water-surface hops and false water-exit failures; added
  `ShouldSuppressTraversalStuckRecovery` (`nav_io.h`, `brain_host.cpp`,
  `tests/bot_brain_extra_tests.h`) so carried-over `stuckSec` does not hijack
  fresh traversals (`totalTimeSec < 1.2f`) or mid-air phases
  (`AirControl`/`ConfirmTakeoff`), and suppressed stuck-recovery `IN_JUMP`
  while climbing ladders (`ladderActive`).
- Probed tall-door bases at `min(maxs.z, mins.z + kStandHeight)` in
  `LocateBase` and matched self-activated door edict IDs via `primary.bspIndex`
  in `OnTriggerActivated` (`smart_objects.cpp`, `tests/bot_tactics_extra_tests.h`)
  so vertical rotating drawbridges resolve onto elevated decks and clear
  immediately on touch; tightened `BuildSpeed` `waterExitReady` proximity
  (`traversal_fsm.h`, `traversal_fsm_extra_tests.h`); extended
  `HasDropoffBorder` to 1-hop neighbors within `40u` (`nav_io.h`,
  `tests/bot_brain_extra_tests.h`) and scaled context-steering cliff braking
  above `200 u/s` across forward-half-space neighbor lips (`steering.cpp`,
  `tests/bot_brain_steering_tests.h`).
- Synthesized self-`Touch` activator links for unnamed touch-open rotating
  drawbridges (`func_door_rotating` with `hasOpenSpan`) in `bsp_causal.cpp`,
  guarded `isTouchOpenDoor` with `!door.hasOpenSpan` and reassigned `doorPoly`
  into `InOpenSpan` when `p == source` (`smart_objects.cpp`) so un-deployed
  drawbridges stay marked `BlockedDoor | PendingBridge` without self-vetoing
  `PressTrigger` (`tests/bot_tactics_extra_tests.h`); gated stuck-recovery
  dropoff jump suppression on `!preserveHeading && HasDropoffBorder(...)`
  (`brain_host.cpp`, `tests/bot_brain_extra_tests.h`) so forward crouch-jumps
  over plank lips on `BeamEdge` bridges succeed while sideways/backward
  recovery jumps near dropoffs remain suppressed.
- Flagged un-deployed rotating drawbridge `doorPoly` entries with
  `BlockedDoor | PendingBridge`, snapped `trigger.linkedPoly` outside
  `openMins..openMaxs` (`InOpenSpan` in `smart_objects.cpp`,
  `tests/bot_tactics_extra_tests.h`), and cleared `PendingBridge` on
  `ReleaseZone`; blocked off-mesh jumps onto `PendingBridge` polys via
  `CanStartOffMeshLink` and suppressed stuck-recovery jumps along
  `kBorderDropoff` edges via `HasDropoffBorder` + `ApplyStuckJumpCrouch`
  (`nav_io.h`, `brain_host.cpp`, `tests/bot_brain_extra_tests.h`). Across
  `seed=42` `--fast-sim` runs, `ze_jurassicpark4` s1 hit `PASS/CLEAN`
  (`100.0/100.0%`, `lk=0`, `stuck=12`, `tort=1.08`, `dth=0`),
  `ze_jurassicpark4` s2 achieved its first `lk=0` (`100.0/99.7%`,
  `stuck 42->35`, `tort 29.9->24.0`), `ze_parkour_fabi` 45s cut `lk 32->13`
  (`lk#258/259` `23->3`, `off_st 113->8`, `so_to 1->0`, `100.0/99.9%`,
  `dth=0`), and `ze_potc_fabi` 55s recovered `61.1%->99.2%` median flow
  (`lk=0`, `div 1.62°`, `dth=0`).
- Released `IN_JUMP` in `LadderClimb` (`traversal_fsm.h`,
  `traversal_fsm_extra_tests.h`) when at the water surface (`!in.submerged`)
  within `28u` of a `func_ladder` whose base already overlaps standing hull
  height (`s.start.z <= in.pos.z + 64.f`), preventing GoldSrc `PM_LadderMove`
  from ejecting bots backward on contact, and moved `LadderClimb`
  vertical-speed reset from `resetAnchor` to `resetProgress` (`brain_host.cpp`)
  so `<64u` ladder-bob oscillations preserve `StuckAnchor`. Eliminated all
  `ze_potc_fabi` `lk#3` failures (`5->0` on 55s, `2->0` on 20s), dropped
  `p=276` stuck `369->0` (`stuck 233->70`, `tort 23,008->72.2`, `thr
  2.67->1.33`), and drove `ze_jurassicpark4` s1 to `PASS/CLEAN` (`lk 3->0`,
  `stuck 28->16`, `tort 79.7->1.08`).
- Tightened `BuildSpeed -> AirControl` upward-jump drop guard
  (`traversal_fsm.h`, `traversal_fsm_extra_tests.h`) to require
  `in.pos.z <= s.start.z - 2.f && in.vel.z < -20.f` so descending sloped banks
  above `s.start.z` do not abort prematurely (`ze_jurassicpark4` s2 cleared
  `lk#626/627/18` `4->0`); added `ShouldTryWarp` (`nav_io.h`,
  `tests/bot_brain_extra_tests.h`) to rescue off-mesh bots wedged in steep
  unwalkable air crevices after `2s` and added passable-neighbor fallback with
  per-candidate vacancy and human-LOS validation in `TryWarp`
  (`brain_host.cpp`), dropping `ze_parkour_fabi` 45s off-mesh stuck frames
  `242->15` (-94%) and tortuosity `94.4->45.8` (-51%).
- Parameterized `ComputeAirControlWishVelocity` on `airAccel` (`steering.h`,
  `steering.cpp`, `traversal_fsm.h`) with deadbeat damping inside `dist <= 8u`
  when `airAccel > 20` to prevent `sv_airaccelerate=100` limit-cycle
  oscillations without weakening approach steering; gated `BuildSpeed`
  `overshootingLat` on `in.onGround`; added `upLipAlong` 1-tick cliff lookahead
  for `span >= 44u` upward gap jumps and airborne past-lip transition to
  `AirControl` (`traversal_fsm.h`, `traversal_fsm_extra_tests.h`,
  `tests/bot_brain_steering_tests.h`). Across `seed=42` `--fast-sim` runs,
  deaths dropped `9->2` (-78%), `ze_parkour_fabi` 45s cleared `lk#58` `4->0`
  and `lk#258/259` `1/0->0/0` (`100.0/99.9%`, `div 1.80°`, `dth=0`),
  `ze_parkour_fabi` 20s cleared `lk#259` `3->0` (`lk 9->7`, `stuck 79->59`,
  `tort 168.9->51.8`), `ze_jurassicpark4` s1 hit `lk=0` (`stuck 16->10`,
  `tort 150.8->14.7`, `dth=0`), `ze_jurassicpark4` s2 cleared `lk#336` `2->0`
  (`stuck 47->34`, `div 2.41->1.77°`, `dth 7->1`), and `ze_potc_fabi` 55s
  reached `100.0/99.6%` (`lk=0`, `dth=0`, `so_to=0` on 6/6 runs).
- Gated `FindUpcomingJumpLink` and `FindUpcomingTraversalLink` `link(1)`
  lookahead on `std::abs(pos.z - next.start.z) <= kStepHeight` so bots do not
  arm upper-deck jump links across walls before climbing, and lowered the
  `overUpwardLedge` air-brake deadband from `40/35` to `20/15` while keeping the
  `30 u/s` wishspeed clamp to stop coasting overshoot onto narrow ledges
  (`traversal_fsm.h`, `traversal_fsm_extra_tests.h`). Across `seed=42`
  `--fast-sim` runs, total link failures dropped `38->20` (-47%):
  `ze_jurassicpark4` s1 hit `lk=0` (`stuck 26->16`, `C=8/8`, `dth=0`),
  `ze_jurassicpark4` s2 dropped `lk 3->2` (`100.0/100.0%`, `C=8/8`),
  `ze_parkour_fabi` 45s cut `lk 16->9` (`100.0/99.9%`, `tort 122.5->100.6`),
  `ze_parkour_fabi` 20s cut `lk 13->9` (`dth 1->0`), `ze_potc_fabi` 20s hit
  `lk=0` (`74.0/73.9%`), and `ze_potc_fabi` 55s hit `lk=0` (`100.0/99.2%`,
  `tort 224.5->30.7`, `stuck 110->82`, `div 1.53°`, `dth=0`).
- Enabled off-mesh `LocateNearestRecoverPoly` even when aiming/crouching
  (`ShootBarrier`) and preserved off-mesh recovery headings in
  `ShouldPreserveRecoveryHeading` (`nav_io.h`, `brain_host.cpp`) so bots no
  longer jump blindly off elevated bridges; widened `ConfirmSupport`
  water-splashdown acceptance from `48u` to `72u` and guarded the water-swim
  early return with `s.phase != ConfirmSupport` (`traversal_fsm.h`).
  `ze_parkour_fabi` 45s recovered `100.0/99.9%` (`div 1.74°`, zero bridge
  falls, `dth=0`), `ze_parkour_fabi` 20s hit `79.5/77.4%` (`stuck 85->51`,
  `tort 1,091.6->147.4`), `ze_potc_fabi` 55s reached `100.0/99.6%` (`lk 4->1`,
  `dth=0`), and `ze_jurassicpark4` s2 dropped `lk 10->3` (`lk=769` `3->0`,
  `lk=336` `4->2`, `C=8/8`, `so_to=0`).
- Split `resetProgress`/`resetAnchor` in `UpdateStuckProgress` (`nav_io.h`,
  `brain_host.cpp`) so airborne hops preserve `StuckAnchor` during yo-yo loops,
  and clamped `overUpwardLedge` air-braking `wishspeed` (`min(30, 0.12*(vAlong-35))`
  / `min(25, 0.12*(|vLat|-25))`, `traversal_fsm.h`) so `sv_airaccelerate=100`
  cannot reverse bots past `0` across an ~80ms brain-command hold.
  `ze_parkour_fabi` 45s dropped `p=541` stuck `757->28` (98.4% below R48's
  `1,775`), `stuck 149->77`, `tort 874.6->104.6`, `dth=0`; `ze_parkour_fabi` 20s
  dropped `lk=258` `6->0` (`lk 28->12`, `so_to=0`); `ze_potc_fabi` 20s reached
  `79.7/78.8%` (`tort 194.8->84.4`, `lk=0`, `dth=0`); `ze_potc_fabi` 55s cut
  `tort 549.7->203.3` (`100.0/99.2%`, `dth=0`); and `ze_jurassicpark4` s2
  reached `100.0/100.0%` (`lk=449` `2->0`, `C=8/8`).
- Added `StuckAnchor` / `UpdateStuckProgress` (`nav_io.h`, `brain_host.cpp`) to
  escalate yo-yo stuck-recovery livelocks inside a `96u` XY / `64u` Z
  neighborhood after `4.5s` (shrinking `brain_host.cpp` `995->986`), and
  widened `climbedStartOverlap` in `ConfirmSupport` (`traversal_fsm.h`) from
  `24u` to `32u` for overhanging upward ledges. `ze_parkour_fabi` 45s median
  flow jumped `85.9%->99.9%` (`stuck 271->149`, `p=541` `1,775->757`, `dth=0`),
  `ze_potc_fabi` 55s reached `100.0/99.2%` (`tort 3,019->549.7`, `p=999`
  `129->0`, `dth=0`), and `ze_jurassicpark4` s2 dropped `lk=18` `2->0` (`lk 7->4`,
  `C=8/8`).
- Gated stuck-recovery `cmd.jump` on `!inAir` (`ApplyStuckJumpCrouch` in
  `nav_io.h` / `brain_host.cpp`) so airborne bots no longer auto-trigger
  human double-jump rockets into walls/door frames (`ze_parkour_fabi`
  `p=540/541` max Z `264->131`, deaths `1->0`, `p=540` stuck `225–286->0`),
  added `±20u` pitched center rays to `ProbeForwardBlockingBreakable` for
  off-eye-level planks (`ze_potc_fabi` 55s `100.0/99.2%`, `lk=0`, `dth=0`),
  and added `wallBlockedUp` in `BuildSpeed` so bots pressed flat against a
  vertical step wall arm upward jumps at `0.25s` (`ze_jurassicpark4` s2
  `lk=30` `4->0`, `p=890` stuck `41->0`).
- Active swing-arc evacuation for rotating `RequiresUse` activators and earlier
  stuck back-out (`UseTriggerYieldWish`, `SelectHoldWish`, `sweepOrigin` /
  `sweepClearRadius`, 3-tier `RecoveryDirection`): propagated
  `func_door_rotating` hinge origin and swept clearance radius from
  `bsp_causal.cpp` into `SmartObject` so non-trigger bots step clear of the
  swept lever arc instead of braking motionless inside it (prioritizing trigger
  evacuation over pending-bridge braking), and added earlier diagonal/strong
  back-out tiers to `RecoveryDirection` to clear V-shaped double-door jams.
  Eliminates the `ze_potc_fabi` `wajcha` deadlock across 3/3 seeds
  (`100.0/99.2–99.6%`, `so_to=0`), clears the `ze_parkour_fabi` `p=556`
  double-door jam across 9/9 runs (`71.8–81.5%`, `stuck 235->61–96`), and
  brings `ze_jurassicpark4` stage 1 to `CLEAN` (`PASS`, `tort 1.1`, `lk=0`).
- Required positive upward velocity (`in.vel.z > 40.f`) for upward-jump
  takeoffs (`dz > kStepHeight`, non-water-exit) in `ArmJump`/`ConfirmTakeoff`
  so downward stair-lip drops do not falsely enter `AirControl`, and tuned
  `overUpwardLedge` air-braking to an `sv_airaccelerate = 100`-safe
  exponential damper (`0.5 * (vAlong - 35)` / `0.5 * (|vLat| - 25)`) with an
  `8u` entry-lip margin (`traversal_fsm.h`, `traversal_fsm_extra_tests.h`).
  Live `--fast-sim` (`seed=42`): eliminated `lk#258` (`6->0` across
  `PK_20`/`PK_45`) and `lk#810` (`3->0`), cut `PK_45` tortuosity
  `460.8->77.5` (`100%/99.9%`, `0` deaths, `0` `so_to`), `PC_20` `lk=0`
  `stuck 51->32`, `PC_55` `lk 1->0`, `JP_S1` `100%/100% lk=1`, `JP_S2`
  `C0..C7 100%` (8/8).
- Projected air-control velocity error perpendicular to current velocity when
  `dot(vel, vErr) >= 25 * |vErr|` so GoldSrc `PM_AirAccelerate` delivers
  full air-strafe authority (`steering.cpp`, `tests/bot_brain_steering_tests.h`),
  accepted climbed upward ledges in `ConfirmSupport` when `LocatePoly` snaps
  to overhanging `startPoly` (`pos.z >= end.z - 8`, `len2D <= 24u`;
  `traversal_fsm.h`, `traversal_fsm_extra_tests.h`), and extracted
  `ComputeLadderHatchYield` so overlapping teammates at a closed ladder
  hatch's bottom floor step away (`-ladderDir`) instead of deadlocking into
  the wall (`breakable_probe.h`, `brain_host.cpp`,
  `tests/bot_brain_extra_tests.h`, `tests/bot_brain_host_test.cpp`). Live
  `--fast-sim` (`seed=42`): `0` `so_to` across all 6/6 runs, `0` deaths on
  5/6 runs; `PC_55` `100%/99.2%` `lk 4->1` (`lk#2: 4->0`) `tort 837->162.6`
  `div 2.58°->1.71°`, `PK_45` `100%/99.9%` `lk 13->10` (`lk#48/#58: 3->0`)
  `stuck 87->73` `div 2.01°->1.53°`, `JP_S2` `lk 7->2` (`lk#336: 2->0`)
  `stuck 45->22` `C0..C7 100%` (8/8), `JP_S1` `lk 2->1` `stuck 32->22`,
  `PC_20` `lk=0`.
- Pulsed `ConfirmTakeoff` `IN_JUMP` release (`stateTimeSec < .11f`) so
  GoldSrc `PM_Jump` clears `oldbuttons & IN_JUMP` before retries, replaced
  bang-bang `overUpwardLedge` air-braking with proportional critical damping
  (`-min(maxSpeed, |v2|)` / `-min(maxSpeed, |vLat|)` with `35 u/s` lateral
  deadband), and included `dz == 32u` in upward mid-air crouch-tuck
  (`traversal_fsm.h`, `traversal_fsm_extra_tests.h`,
  `tests/bot_brain_steering_tests.h`). Also gated `0.4s..1.2s` stuck recovery
  on `velAlongWish < 80 u/s` (`ShouldApplyStuckRecovery`), switched
  `UseTriggerStandoffWish` to 2D XY `58u` clearance, suppressed stuck jumps
  while `holdingForUse`, and held post-press standoff via
  `ShouldHoldAfterUseTrigger` between `OnEntityUse` (`Completed`) and IAUS
  action switch (`nav_io.h`, `brain_host.cpp`, `tests/bot_brain_extra_tests.h`,
  `tests/bot_brain_host_test.cpp`, `tests/bot_tactics_extra_tests.h`). Live
  `--fast-sim` (`seed=42`): `PK_20` `lk 13->7`, `PC_20` `lk=0`
  `div 3.83°->2.91°` `thrash 0.67Hz`, `PC_55` `100%/99.2%`, `JP_S1`
  `100%/100% lk=2`, `JP_S2` `C0..C7 100%` (8/8).
- Guarded upward-ledge air overshoot (`overUpwardLedge` braking `vAlong > 40`
  and `|vLat| > 25` without reversing off the entry edge), held ladder climb
  edge-snap exit until `in.onGround` with a widened `14u` shaft lateral
  deadzone (`traversal_fsm.h`, `traversal_fsm_extra_tests.h`), and added
  `ShouldYieldForUseTrigger` to pause non-trigger bots heading into busy
  `RequiresUse` triggers without freezing retreating bots
  (`smart_objects.h`, `smart_objects.cpp`, `brain_host.cpp`,
  `tests/bot_tactics_extra_tests.h`). Live `--fast-sim` traces (`seed=42`):
  `0` `so_to` across all 6 runs, `0` deaths on 5/6 runs (`PK_45` `100%/100%`,
  `PC_55` `100%/99.2%` `stuck 109->88` `tort 1491.8->157.0`), `PC_20`
  `lk 2->0` `stuck 89->49`, `PK_20` `flow 73.2%->80.7%` `tort 21488->58.0`,
  `JP_S1` `lk 6->2`, `JP_S2` `med 99.7%->100%` `C0..C7 100%` (8/8).
- Rejected unclimbed upward-step and `startPoly` false successes in
  `ConfirmSupport` (`traversal_fsm.h`, `traversal_fsm_extra_tests.h`),
  suppressed reverse air-braking on fast-falling drop jumps without overshoot
  in `ComputeAirControlWishVelocity` (`steering.cpp`,
  `tests/bot_brain_steering_tests.h`), and extracted `CanStartOffMeshLink`
  with a direct unit test (`nav_io.h`, `brain_host.cpp`,
  `tests/bot_brain_extra_tests.h`, `tests/bot_brain_host_test.cpp`).
- Snapped negligible `UpdateCongestion` residuals to zero (`rho < 1e-3f`,
  `cost < 0.05f` in `nav_flow.cpp`) and raised the zombie flank jam floor in
  `Chase()` to `25.f` (`iaus.cpp`), eliminating ghost-congestion spawn loops
  (`tests/bot_brain_extra_tests.h`, `tests/bot_brain_host_test.cpp`,
  `tests/bot_tactics_extra_tests.h`); required grounded/water state before
  starting non-ladder off-mesh traversals (`brain_host.cpp`) and required
  `fwdVel >= 60.f` on `minWaitReady` for upward gaps with `span >= 44u`
  (`traversal_fsm.h`, `traversal_fsm_extra_tests.h`).
- Skipped unnamed touch-opening `func_door` / `func_door_rotating` entities
  with no activators (`smart_objects.cpp`, `tests/bot_tactics_extra_tests.h`),
  preventing permanent `BlockedDoor` marks on walk-through doors; hardened
  `UpdateCongestion` to ignore single-bot self-congestion, credit cornering
  speed, and cap cost at `kCongestionScale` (`nav_flow.cpp`,
  `tests/bot_brain_extra_tests.h`, `tests/bot_brain_host_test.cpp`); added
  `StopBrakeWish`, `StuckProgressThreshold`, `ShouldUseRetreatDetour`, and
  `IsFlowAdvancingToTarget` (`nav_io.h`, `brain_host.cpp`,
  `tests/bot_tactics_extra_tests.h`, `tests/bot_brain_extra_tests.h`) to
  eliminate stop-brake jitter, crouch-hop stuck resets, stale safe-flow
  detours, and long-range zombie chase A*/flow oscillation.
- Widened `ShouldHoldForUseTrigger` standoff to `66u` and added
  `UseTriggerStandoffWish` step-back inside `52u` (`nav_io.h`,
  `brain_host.cpp`, `tests/bot_tactics_extra_tests.h`) to prevent drifting onto
  rotating levers; held position while actively shooting a `ShootBarrier`
  (`holdingForShot` in `brain_host.cpp`) to eliminate `±200 u/s` slot-pacing
  oscillation; and required `fwdVel >= 60 u/s` before `lipUp` on `span >= 44u`
  upward gap jumps (`traversal_fsm.h`, `traversal_fsm_extra_tests.h`). Achieved
  zero deaths on 5/6 runs (`ze_jurassicpark4` S1 `CLEAN` / `lk=1` / `tort=0.0`
  / `div=1.56°`, `ze_parkour_fabi` 45s `med=99.9%` / `lk=14` record with
  `lk#34: 7 -> 0` and `lk#690: 6 -> 2` / `tort=537.7` / `div=2.08°`,
  `ze_parkour_fabi` 20s `lk=11` record, `ze_potc_fabi` 20s `lk=0` / `so_to=0`,
  and `ze_potc_fabi` 55s `flow=100.0%` / `med=99.2%` / `lk=1` / `deaths=0` /
  `div=1.77°` record).
- Pushed laterally-offset water-exit ledge climbs straight into the shoreline
  (`dir`) instead of sliding parallel along the wall (`traversal_fsm.h`,
  `traversal_fsm_extra_tests.h`), added predictive diagonal dropoff-edge
  crossing checks in `brakePoly` (`steering.cpp`,
  `tests/bot_brain_steering_tests.h`), and zeroed stale `lastSteerDivDeg` when
  holding on `reachedGoal` or `waitingForBridge` (`brain_host.cpp`).
  Achieved `ze_jurassicpark4` S1 `CLEAN` (`lk=1`, `lk#336: 2 -> 0`,
  `stuck=8` record, `tort=0.0`), `ze_jurassicpark4` S2 `lk=3` / `tort=27.0` /
  `div=1.95°` (records, `lk#336: 3 -> 0`), `ze_parkour_fabi` 45s `med=99.9%` /
  `deaths=0` / `stuck=99` / `div=2.17°` (`21.99° -> 2.17°`), `ze_potc_fabi`
  20s `lk=0` / `deaths=0` / `tort=87.8` (record), and eliminated the `p=396`
  `trigger_hurt` death on `ze_potc_fabi` 55s.
- Added `ShouldHoldForUseTrigger` standoff braking inside `56u` while
  `stuckSec < 0.8s` (`nav_io.h`, `brain_host.cpp`,
  `tests/bot_tactics_extra_tests.h`) so bots press `+use` triggers without
  stepping into and blocking rotating levers; fixed the 8x `doorWaitGraceSec`
  timer dilation in `TickSmartZones` and added bounded 2x primary `PressTrigger`
  re-arming before failsafe release (`tactical_types.h`, `smart_objects.cpp`,
  `tests/bot_tactics_extra_tests.h`, `tests/bot_tactics_host_test.cpp`); and
  added `overshootingLat` gating/counter-braking for perpendicular upward-jump
  approaches (`traversal_fsm.h`, `traversal_fsm_extra_tests.h`). Achieved
  `ze_potc_fabi` 55s `flow=100.0%` / `med=99.1%` / `lk=0` / `stuck=96` (record)
  / `deaths=1` (0 drawbridge deaths, first-try `wrota` open),
  `ze_parkour_fabi` 45s `med=99.8%` / `lk=20` (record: `lk#25: 5 -> 0`,
  `lk#690: 7 -> 4`, `lk#108: 1 -> 0`) / `stuck=130`, `ze_parkour_fabi` 20s
  `flow=86.4%` / `med=85.7%` / `lk=16` (records) / `deaths=0`, and
  `ze_jurassicpark4` S2 `lk=7` / `stuck=35` / `div=1.97°` (records).
- Widened the fast-fall landing coast guard in `ComputeAirControlWishVelocity`
  from `12u` to `20u` (`steering.cpp`, `tests/bot_brain_steering_tests.h`) to
  prevent reverse-braking ejection off wall-backed narrow ledges, and included
  uphill elevation gain (`effectiveSpan = span + 2 * max(0, end.z - start.z)`)
  in `maxRangeJump` lip timing (`traversal_fsm.h`,
  `traversal_fsm_extra_tests.h`). On `ze_parkour_fabi` 45s this lifted median
  progress `71.0% -> 99.9%`, cut link failures `58 -> 25` (`lk#25: 12 -> 5`,
  `lk#690: 12 -> 7`, `lk#108: 9 -> 1`, `lk#109: 4 -> 2`), deaths `3 -> 1`,
  tortuosity `1632.2x -> 81.8x`, and steer divergence `9.61° -> 4.25°`;
  `ze_parkour_fabi` 20s stuck dropped `120 -> 65` (`tort: 151.7x -> 70.6x`);
  `ze_jurassicpark4` S2 hit record `stuck=37` (`tort: 60.2x -> 31.0x`,
  `deaths: 2 -> 1`, `lk: 9 -> 8`); and `ze_potc_fabi` 20s reached `deaths=0`.
- Made `ApproachingPendingBridge` velocity-aware (corridor lookahead up to 5
  hops, `stopDist = 48 + min(40, speedToward * 0.18)`) with a tighter
  non-corridor direct-neighbor hold (`32 + min(24, speedToward * 0.15)`)
  (`nav_io.h`, `brain_host.cpp`, `tests/bot_tactics_extra_tests.h`). Eliminated
  `ze_potc_fabi` 55s drawbridge deaths (`3 -> 0`, `med: 56.6% -> 99.1%`,
  `lk_fail=1`), kept `ze_potc_fabi` 20s at `lk_fail=0` (`deaths: 3 -> 1`,
  `stuck=41`), kept `ze_jurassicpark4` S1 `CLEAN` (`tort=0.0`, `stuck=16`), hit
  record `stuck=40` on S2, and lifted `ze_parkour_fabi` 20s/45s medians
  (`36.9% -> 58.4%`, `42.6% -> 71.0%`) with `so_to=0` across all 6 runs.
- Added fast-fall landing coast guard (`dist <= 12u`, `vel.z < -250`) in
  `ComputeAirControlWishVelocity` (`steering.cpp`,
  `tests/bot_brain_steering_tests.h`), named `kDuckingFlag` cleanup
  (`breakable_probe.h`), and distance/direction-aware `BuildSpeed` timeout
  (`0.85s` when `range <= 20u && fwdVel >= 0`, `1.6s` hard failsafe) plus
  lateral-velocity-gated `minWaitReady` (`traversal_fsm.h`,
  `traversal_fsm_extra_tests.h`, `traversal_fsm.cpp`). Achieved first-ever `0`
  link failures on both `ze_potc_fabi` 20s and 55s, `CLEAN` on
  `ze_jurassicpark4` S1 (`div=1.40°`, `stuck=16`), record `stuck=48` on S2, and
  cut `ze_parkour_fabi` `lk#108` (`14 -> 5`, tortuosity `4,720× -> 309×`).
- Added lower-ID overlapping-teammate yield on ladder breakable hatches
  (`breakable_probe.h`, `brain_host.cpp`, `tests/bot_brain_extra_tests.h`,
  `tests/bot_brain_host_test.cpp`) with continuous descent while `vel.z < 20`,
  active horizontal counter-braking while holding for `PendingBridge`
  drawbridges, and upward-diverging / backward-`minWait` takeoff guards
  (`traversal_fsm.h`, `traversal_fsm.cpp`). Achieved first-ever `CLEAN` on
  `ze_jurassicpark4` S1 (`tort=1.03×`, `div=1.52°`, `deaths=0`), `100%` median
  and `C0..C7=1.0` for all 8 bots on S2, `0` link failures on `ze_potc_fabi`
  20s, and `0` deaths / `1` link failure / `99.1%` median / `stuck=100` on
  `ze_potc_fabi` 55s (`so_to=0` across all 6 runs).
- Added portal-aware tight-drift (`gap < 8u`, `outwardSpeed > 10`) and past-edge
  (`gap < 2u`) counter-braking on non-water `kBorderDropoff` edges (`steering.cpp`,
  `tests/bot_brain_steering_tests.h`), and tightened near-limit flat long-jump
  lip timing (`>= 185u`), lateral-offset upward-jump start steering, and
  `tightUpCrouch` `minWait` gating (`traversal_fsm.h`, `traversal_fsm.cpp`).
  Eliminated `ze_potc_fabi` `lk#419` (`4 -> 0`) and `ze_parkour_fabi`
  `lk#984`/`lk#109`/`lk#34` failures (`10/7/6 -> 0/0/0`), setting new records on
  `ze_jurassicpark4` S1 (`stuck: 32 -> 16`, `div: 1.6°`, `lk_fail: 1`), S2
  (`lk_fail: 8 -> 5`, `fd_ratio: 0.0`), and `ze_parkour_fabi` 45s (`med: 99.95%`,
  `stuck: 177 -> 102`, `tort: 503× -> 193×`).
- Extended `ApproachingPendingBridge` to scan up to 4 corridor hops ahead
  (`nav_io.h`, `tests/bot_tactics_extra_tests.h`), eliminating multi-hop narrow-pier
  drawbridge deaths on `ze_potc_fabi`; added `borderForcedReverse` dropoff-tangent
  fallback with segment-span clamping (`steering.cpp`,
  `tests/bot_brain_steering_tests.h`), slashing `ze_jurassicpark4` S1 tortuosity
  29× (`119× -> 4.1×`) and `ze_parkour_fabi` tortuosity 8.5×; and added a fast
  off-axis `Align` fallthrough guard plus mid-air crouch on `>= 160u` long jumps
  (`traversal_fsm.h`, `traversal_fsm.cpp`), halving `ze_potc_fabi` link failures
  (`11 -> 6`).
- Replaced ineffective straight-line high-drop air steering with real GoldSrc
  orthogonal `PM_AirAccelerate` air-strafing (`steering.cpp`,
  `tests/bot_brain_steering_tests.h`), held `BoardVehicle` bots stationary on
  `isGoal` polys (`brain_host.cpp`, `tests/bot_brain_host_test.cpp`), and
  gated `inWaterExit` jump-arming on approach alignment
  (`traversal_fsm.h`, `traversal_fsm.cpp`).
- Added `PendingBridge` drawbridge-hold tracking so bots wait cleanly on the
  solid pier until `func_door_rotating` drawbridge spans open (avoiding
  lethal pits underneath un-lowered bridges), and tightened `alignedTakeoff`
  on upward jumps (`along <= 1u`) plus crouch-tunnel `tightReady` alignment
  (`native/src/bots/brain/nav_types.h`, `smart_objects.cpp`, `nav_io.h`,
  `brain_host.cpp`, `traversal_fsm.h`, `traversal_fsm.cpp`,
  `tests/bot_tactics_extra_tests.h`).
- Improved bot breakable probing, `SoInteract` progress tracking, and
  `TraversalFsm` takeoff guards: added 2-pass teammate-clear
  (`ignoreMonsters = false` first, world-clear fallback) center/offset rays in
  `breakable_probe.h` (`tests/bot_brain_host_test.cpp`); added navmesh
  `CorridorPathDist` progress tracking in `TraceBatch::SoInteract` to eliminate
  U-turn false timeouts (`trace_capture.h`, `brain_host.cpp`,
  `tests/bot_tactics_extra_tests.h`); and added fallen-below-takeoff
  abort/landing checks, a `64u` `stepDrop` airborne range cap, a `0.9f`
  early-takeoff speed guard for long jumps, and a tighter `along <= 5u`
  `tightReady` margin (`native/src/bots/brain/traversal_fsm.h`,
  `native/src/bots/brain/traversal_fsm.cpp`).
- Guarded `TraversalFsm::BuildSpeed` against premature airborne shortcuts on
  upward jumps while falling, stepped dry short-horizontal deep drops off the
  lip instead of jumping upward (preserving water-landing dives via
  `UpcomingLink::waterLanding`), gated early long-jump `edgeCross` arming on
  non-diverging lateral velocity, and exited `AirControl` early when wedged on
  steep GoldSrc slopes (`native/src/bots/brain/traversal_fsm.h`,
  `native/src/bots/brain/traversal_fsm.cpp`).
- Made lethal `trigger_hurt` culling in `nav_baker.cpp` voxel-conservative
  over the full cell footprint plus GoldSrc hull radius (`hzPad =
  kPlayerRadius + g.size * 0.5f`) and standing/crouch height
  (`tests/nav_baker_extra_tests.h`), eliminated the 1-tick
  `Align -> BuildSpeed` delay with `[[fallthrough]]`, and gated `lipUp` and
  early high-speed jump triggers on `alignedTakeoff` (`along <= 6u || latVel
  <= 0.55 * fwdVel`, `traversal_fsm.h`, `traversal_fsm.cpp`).
- Eliminated the 1-tick jump-arming delay by emitting `jump`/`seq`/`crouch`
  on the same tick `BuildSpeed` enters `ArmJump` (preserving `inWaterExit`
  jump on `ArmJump -> AirControl`, `traversal_fsm.h`, `traversal_fsm.cpp`,
  `tests/bot_brain_steering_tests.h`), and preserved `m.stuckSec` during
  vertical bounces once already in unstuck recovery (`m.stuckSec < .4f` in
  `brain_host.cpp`, `tests/bot_brain_host_test.cpp`).
- Extracted `ComputeNavHash` from `brain_host.cpp` to `nav_io.h/.cpp`
  (dropping `brain_host.cpp` to 969 lines), added
  `LocateNearestRecoverPoly` so bots stranded near a passable polygon edge
  (e.g. steep non-walkable slopes) steer and crouch-jump back onto the mesh
  instead of yielding or freezing (`nav_io.h`, `nav_io.cpp`,
  `brain_host.cpp`, `tests/bot_brain_host_test.cpp`), widened long-jump
  `steerCut` to `24u` to align straight toward `s.end`, and relaxed the
  last-ditch lip jump threshold in `edgeCross` to `along <= 6u && fwdVel >=
  0.35 * requiredSpeed` (`traversal_fsm.h`, `traversal_fsm.cpp`).
- Added lateral `±12u` hull rays to `ProbeForwardBlockingBreakable` and
  composed `ProbeLadderBlockingBreakable` with diagonal bullet-LOS checks
  (`VerifyOffsetBreakableLos`) so occluded offset hits are skipped while
  clear overhead/forward breakables break cleanly on ladders
  (`breakable_probe.h`, `brain_host.cpp`), paused `m.stuckSec` while actively
  airborne (`inAir && |vel.z| >= 20`) to eliminate pogo-stick unstuck jumps
  (`brain_host.cpp`), and tightened ascending ladder `offTopOrClose` so
  offset ladders stay engaged until reaching `endPoly` or `<= 8u` from
  `end` (`traversal_fsm.h`, `traversal_fsm.cpp`,
  `tests/bot_brain_host_test.cpp`).
- Upgraded `ProbeOverheadLadderBreakable` to trace the full `±14u` `32×32`
  GoldSrc player hull footprint (center, 4 cardinals, 4 corners) so narrow
  plank seams and thin overhead bars no longer evade detection on ladders
  (`breakable_probe.h`), decelerated `traversal.totalTimeSec` (`-0.75 * dt`)
  while actively firing at live overhead breakables (`brain_host.cpp`), and
  widened short-runway upward jump `lipUp` `along` tolerance from `2u` to
  `max(10u, fwdVel * 0.08)` so `~72ms` ticks arm jumps before stepping off
  ledges (`traversal_fsm.h`, `traversal_fsm.cpp`, `tests/bot_brain_host_test.cpp`).
- Protected active `traversal` runups (`m.stuckSec < 1.2f`) from premature
  `0.4s` unstuck jumps (`brain_host.cpp`), tightened long-jump `edgeCross`
  speed gating to `0.62 * requiredSpeed` (or `along <= 4u`), and exempted
  water ladders from the tight `10u` dry-pillar `approachTol`
  (`traversal_fsm.h`): `ze_parkour_fabi` (45s) surged from `47.0%` to
  `86.8%` flow (`so_to=0`, `deaths=0`, `lk_fail=19`), and `ze_potc_fabi`
  cut `lk#3` fails from `8` to `0` (`72.5%` in 20s, `100.0%` in 55s).
- Skipped non-zone-key `ShootBarrier` targets that are upstream of the bot
  (`> bot.flowDist + 96u`) or on another floor (`|dZ| > 192u && dist > 300u`)
  in `iaus.cpp`, and added a `4u` lateral deadband to `LadderClimb`
  `shaftClimb` steering (`traversal_fsm.h`): `ze_potc_fabi` (55s) hit
  `100.0%` flow (`median 99.2%`, `deaths=0`, `so_to=3`) and
  `ze_parkour_fabi` (20s) hit `so_to=0` (`lk_fail 228 → 95`, `fd=0.02%`).
- Offset flush wall/pillar-mounted `func_ladder` link starts outward to the
  open front face via `FindLadderFrontNormal()` (`nav_baker_links.cpp`),
  widened `BuildSpeed` `edgeCross` lip margin to `max(14u, fwdVel * 0.08s)`,
  and tightened `LadderClimb` `approachTol` to `10u` for offset ladders
  (`traversal_fsm.h`): `ze_jurassicpark4` S1 returned `CLEAN` and S2 hit an
  all-time low `lk_fail=4` (`C0..C7=1.0`, `stall=0.0%`), `ze_potc_fabi` hit
  `100.0%` flow with `0` deaths across 55s, and `ze_parkour_fabi` climbed the
  `*20` pole ladder to `y=1758` (`47.0%` flow, `0` deaths).
- Kept `DefendChoke` anchors/slots and `PlanHolds` candidates at least `72u`
  away from `PressTrigger` levers (`smart_objects.cpp`, `iaus.cpp`) and added
  a bounded `10s` `doorWaitGraceSec` window until rotating drawbridge `Use`
  fires (`tactical_types.h`, `smart_objects.cpp`), reaching `100.0%` escape
  flow (`median 87.5%`, `0` drawbridge deaths) on `ze_potc_fabi` and `0`
  deaths on `ze_parkour_fabi`.
- Applied the GoldSrc `hull[1]` rotating-drawbridge foot sink (`20u` at `90°`)
  to baked drawbridge triangles and causal `openMins`/`openMaxs`, added the
  pusher settling margin (`* 1.15 + 0.5s`) for rotating drawbridges, and
  stabilized `LadderClimb` shaft steering to prevent lateral bang-bang flips:
  eliminated `ze_parkour_fabi` `lk#0` (`13 → 0`) and `lk#7` deaths (`2 → 0`),
  hit `C0..C7=1.0` across all 8 bots on `ze_jurassicpark4` S2 (`lk_fail 17 → 9`),
  and pushed `ze_potc_fabi` to `88.9%` flow (`35` triggers, breaking `ent=61`).
- Added `func_door_rotating` activator lever travel time (`|distance|/speed`)
  to `BspActivatorLink::totalDelaySec`, resynced active `SmartZone` hold
  timers to `openDurationSec` when the target door `Use` fires, switched
  `ComputeHoldDesirability` to live `flowDist[z.doorPoly]`, and guarded
  `RetreatFlow` from walking onto unreleased drawbridge span polygons via
  `IsLockedZoneSpan()`, cutting `ze_potc_fabi` deaths from `4–5` to `1` and
  pushing flow to `71.1%` (median `70.5%`, breaking `*52 pirate3`).
- Hooked `func_door` and `func_door_rotating` `CBaseEntity::Use` vtable
  entries in `InstallEntityUseHooks()` so `SF_DOOR_USE_ONLY` levers fire
  `bot_brain::OnEntityUse()` and JS `entity_use` events, and replaced stale
  `SmartZone::flowMin` comparisons with live `flow.flowDist[z.doorPoly]` in
  `iaus.cpp` (`PlanHolds` and `HumanBid`), unlocking `ze_potc_fabi` drawbridge
  progression from `52.0%` to `69.8%` flow with half the deaths.
- Honored rotating drawbridge travel times and open-span blocking, padded
  lethal hazard carving by full player radius, pulsed `IN_USE`, gated
  downstream barriers behind unreleased zones, extended water-exit air
  timeout, and armed short-runway lip upward jumps:
  - Added `openDurationSec`, `openMins`, `openMaxs`, and `hasOpenSpan` to
    `BspDoorInfo` (`native/src/engine_api.h`) and computed them from
    `func_door_rotating` `distance`/`speed` and rotated brush bounds in
    `native/src/world/bsp_causal.cpp`.
  - Extended `SmartZone` (`native/src/bots/brain/tactical_types.h`) and
    `smart_objects.cpp` to block all passable polygons on an unreleased
    drawbridge open span, keep `DefendChoke` off the span, hold the zone for
    `openDurationSec` after activation, and release every blocked polygon
    symmetrically in `ReleaseZone()`.
  - Skipped `ShootBarrier` and `PressTrigger` targets sitting on a
    `BlockedDoor` or downstream of an unreleased `SmartZone` in
    `native/src/bots/brain/iaus.cpp`, and pulsed `cmd.use` at `10 Hz` in
    `native/src/bots/brain/brain_host.cpp` to emit GoldSrc `FCAP_IMPULSE_USE`
    rising edges (eliminating `ze_potc_fabi_30s` `so#2` stall loops
    `13.48% → 0.10%`, cutting `ze_potc_fabi` `20s` `so_to` `8 → 4`,
    `tort` `738× → 51.2×`, and keeping `lk_fail=0`).
  - Padded `lethalHazards` carving in `native/src/bots/brain/nav_baker.cpp`
    by `kPlayerRadius` (`16u`), raised `inWaterExit` `AirControl` timeout
    floor to `1.8s`, and added `lipUp` short-runway upward-jump arming in
    `native/src/bots/brain/traversal_fsm.h` (driving `ze_jurassicpark4` S2
    link failures to a new low of **`6`** and S1 to **`4`** with `stall`
    `0.01–0.02%`, and slashing `ze_parkour_fabi` `lk#24`/`lk#112`/`lk#1006`
    from `43/32/25` down to **`2/2/0`** with `deaths=0`).
  - Added regression tests `TestDrawbridgeOpenDurationAndSpan`
    (`tests/native_world_host_test.cpp`), `DrawbridgeSpanBlocking` and
    `BarrierBehindLockedDoorIgnored` (`tests/bot_tactics_host_test.cpp`),
    `WaterExitAirControlAllowsExtraTime` and
    `ShortRunwayUpwardJumpArmsAtLip`
    (`native/src/bots/brain/traversal_fsm.cpp`), updated
    `AlwaysActiveLethalHurtCarvedOut` (`tests/nav_baker_extra_tests.h`),
    and verified both half-cycles of the `10 Hz` `IN_USE` pulse in
    `tests/bot_brain_host_test.cpp`.
- Added `SF_DOOR_USE_ONLY` lever activators, always-active lethal
  `trigger_hurt` nav carving, and `BuildSpeed` early-airborne protection:
  - Added `IsUseDoorLever()` in `native/src/world/bsp_causal.cpp` so
    `func_door`/`func_door_rotating` entities with `SF_DOOR_USE_ONLY` (`256`)
    and non-empty outputs classify as `BspActivationMethod::Use` activators
    rather than blocking obstacles on their own approach polygon (detecting
    and engaging `ze_potc_fabi` lever `*19` `wajcha` in live Stage 1 runs).
  - Parsed finite `"dmg"` in `native/src/bots/brain/bsp_geometry.cpp`,
    collected always-active lethal `trigger_hurt` volumes
    (`(spawnflags & 2) == 0 && dmg >= 100.f`) in `BspGeometry::lethalHazards`
    (`bsp_geometry.h`), and carved intersecting walkable spans inside
    `Connect()` (`native/src/bots/brain/nav_baker.cpp`), clearing both
    `ze_potc_fabi` fire hazards (`*46`, `*47`) with zero lost objectives
    (`22/24`, `pass=1`, `links_bad=0/1024`).
  - Guarded `BuildSpeed`'s `!in.onGround` transition to `AirControl` in
    `native/src/bots/brain/traversal_fsm.h` with `along <= 12.f && range <= 48.f`
    so bots dropping onto a takeoff polygon far before `s.start` finish
    approaching before taking off (cutting `ze_parkour_fabi` Stage 1 deaths
    `4 → 1` and `p86` link failures `12 → 4`, and dropping
    `ze_jurassicpark4` Stage 1 link failures to a new low of **`5`**).
  - Added regression tests `TestBspUseDoorLever`
    (`tests/native_world_host_test.cpp`), `AlwaysActiveLethalHurtCarvedOut`
    (`tests/nav_baker_extra_tests.h`), and
    `BuildSpeedAirborneFarBeforeStartStaysInBuildSpeed`
    (`native/src/bots/brain/traversal_fsm.cpp`).
- Fixed deep-pool water-base ladder attachment, water-exit jump speed/gap
  caps, vertical overhang upward-jump rejection, cliff-dive budget penalties,
  and `CrouchOnly` upward takeoff timing:
  - Added `NearestLadderBase()` in `native/src/bots/brain/nav_baker_links.cpp`
    so `func_ladder` entries standing above deep water pools snap to the
    water surface (`WaterTopOf`) instead of failing 3D distance against the
    pool floor (re-attaching `ze_potc_fabi` `func_ladder *34` and dropping
    `FlowDisconnect` events from `1,876` (`24.5%`) to **`0` (`0.0%`)** with
    `lk_fail=0` and `57.4%` flow / `49.7%` median flow).
  - Added `kWaterExitGap = 80u`, `kWaterExitSpeed = 160 u/s` caps for all
    `Water(from) -> !Water(to)` upward exits (preserving strict
    `nav_verify.cpp::SwimExitStart` agreement in `TryMakeBidirectional`),
    rejected zero-2D upward jumps (`d2 < 8u, rise > kStepHeight`) in
    `WithinJumpLimits()`, and penalized extreme plunges (`+0.25 * drop`) in
    `SampleEdge()` (cutting `ze_potc_fabi` lake-dive slots `757 → 355`,
    eliminating all `5` long bidirectional water links on `ze_jurassicpark4`,
    and cutting `ze_jurassicpark4` tortuosity `76.8× → 9.6×` S1 and
    `154.5× → 80.3×` S2 with `C0..C7=1.0` across all 4/4 and 8/8 bots).
  - Added `crouchStart` to `UpcomingLink` / `TraversalState` in
    `native/src/bots/brain/traversal_fsm.h` to scope tight upward crouch
    takeoffs (`trigger=12u`, `steerCut=4u`, crouch-walk speed guard)
    strictly to `CrouchOnly` takeoff polys, and surfaced to mount upward
    ladders from water (`in.inWater && !in.onLadder`).
  - Split new baker regression tests into `tests/nav_baker_extra_tests.h`
    (`WaterBaseLadderConnectsDeepPool`, `DeepWaterExitNotBidirectional`,
    `WorldspawnDeepWaterExitNotBidirectional`, `VerticalOverhangJumpRejected`,
    `CliffDiveDoesNotStarveHorizontalJump`) and added
    `UpwardCrouchJumpWaitsForClearTakeoff`,
    `OpenSkyUpwardCrouchJumpKeepsNormalTrigger`, and
    `WaterLadderApproachSurfacesToMount` in
    `native/src/bots/brain/traversal_fsm.cpp`.
- Fixed solid-ceiling water flooding, non-solid `func_conveyor` overlays,
  step-height clipnode sill recovery, sloped jump floor snapping, and early
  long-jump takeoff arming:
  - Guarded water flooding in `native/src/bots/brain/nav_baker.cpp` `Filter()`
    whenever a solid slab lies below the water top (`col[below].low < wMax`),
    and added a vertical crouch-hull `TraceHullSegment` clearance check for
    swim-up launches in `native/src/bots/brain/nav_baker_links.cpp`
    (`TryMakeBidirectional`, `SampleEdge`), eliminating all `35` fake
    bedrock-water shortcuts on `ze_potc_fabi` (`0` remaining).
  - Honored GoldSrc `SF_CONVEYOR_NOTSOLID` (`spawnflags & 2`) in
    `native/src/bots/brain/bsp_geometry.cpp` so non-solid waterfall scrolling
    overlays are no longer inserted into `collision.solidModels` or
    `worldTriangles`.
  - Extended `FitFeet()` in `nav_baker.cpp` with a `kStepHeight` (`18u`)
    recovery trace so expanded clipnode sills at crouch-tunnel entrances are
    preserved, added `SnapFloor()` in `nav_baker_links.cpp` to snap submerged
    jump endpoints on merged sloped polygons up to the true clipnode surface,
    and raised `BuildSpeed` long-jump trigger distance from `14u` to `30u` in
    `native/src/bots/brain/traversal_fsm.h` (restoring `--strict-verify`
    `pass=1`, `links_bad=0/1024` across all 3 maps, lifting `ze_potc_fabi`
    objectives `16/24 → 22/24`, and lifting `ze_parkour_fabi` Stage 1 flow
    to `71.8%` with `so_to=0` and `ze_jurassicpark4` Stage 2 to `C0..C7=1.0`
    across all 8 bots).
  - Added regression tests `ConveyorNotSolidFlag`
    (`tests/bsp_collision_host_test.cpp`), `SolidCeilingBlocksWaterAboveTunnel`,
    `StepHeightSillRecovery`, `SlopedCliffSnapFloor`
    (`tests/nav_baker_host_test.cpp`), and `LongJumpArmsBeforeLip`
    (`native/src/bots/brain/traversal_fsm.cpp`).
- Fixed stacked water-layer grouping, `BuildSpeed` lip overshoots, and
  head-submerged anti-drowning surfacing:
  - Broke consecutive water groups in `native/src/bots/brain/nav_baker.cpp`
    `Filter()` whenever an air gap exceeds `cfg.agentHeight`, eliminating the
    fake `1,800u` `ze_potc_fabi` deep-to-upper water shortcut (`p357 <-> p422`)
    and cutting `ze_potc_fabi` link failures to **`0`** (`deaths = 0`).
  - Wired `submerged = confirmed && ack.waterLevel >= 3` through
    `native/src/bots/brain/brain_host.cpp` and
    `native/src/bots/brain/traversal_fsm.h` so head-submerged swimmers hold
    `IN_JUMP` to surface safely without altering waist-deep swimming.
  - Updated `BuildSpeed` in `traversal_fsm.h` to enter `AirControl` when
    airborne, steer toward `s.end` once past the takeoff lip (`along <= 8u`),
    and trigger `edgeCross` jumps on long gaps (`len2D >= 112u`), achieving
    **`CLEAN` (`passed=True`, `100.0%` flow, `1.0×` tortuosity, `C0..C7=1.0`,
    `0` deaths)** on `ze_jurassicpark4` Stage 1 and dropping `ze_parkour_fabi`
    link failures from `68` to `21` (`p546` hub `17 → 0`, `stall = 0.09%`).
  - Added `StackedWaterLayersStaySeparate` (`tests/nav_baker_host_test.cpp`),
    `BuildSpeedJumpsAtEdgeCross`, `BuildSpeedPastLipSteersForward`, and
    `SubmergedWaterSwimSurfaces` (`traversal_fsm.cpp`), and `submerged`
    (`tests/bot_brain_host_test.cpp`).
- Fixed floor-level ladder mounting, high upward jump clearance, and deep
  cliff-dive air-control reverse braking:
  - Updated `LadderClimb` in `native/src/bots/brain/traversal_fsm.h` to aim at
    eye level (`+53u`) on far approach and pre-pitch upward (`+180u`) within
    `28u` of the ladder face so floor-level ladders lift off immediately on
    contact (dropping `ze_parkour_fabi` `lk#0`/`lk#2` failures from `9` to
    `0`, `stall` from `1.04%` to `0.08%`, `so_to` from `12` to `6`, and
    lifting `trig` from `5` to `13`).
  - Enabled in-air crouching for non-crouch high upward jumps
    (`end.z > start.z + 32u`) while below `end.z + 8u` in `traversal_fsm.h`
    (cutting `ze_parkour_fabi` `lk#30` failures from `9` to `4`).
  - Added a deep-drop coast guard in `native/src/bots/brain/steering.cpp`
    (`ComputeAirControlWishVelocity`) so bots high above a deep drop
    (`pos.z > landing.z + 128u`, `vel.z > -100`) coast past the lip instead
    of reverse-braking back onto the cliff (halving `ze_potc_fabi` tortuosity
    `636.8× → 340.9×` with `85.1%` median flow and `3` link failures).
  - Updated `LadderMountAimAndSpeed()`, added `HighUpwardJumpCrouchesInAir()`
    in `native/src/bots/brain/traversal_fsm.cpp`, and added the `diveWish`
    regression check in `tests/bot_brain_steering_tests.h`.
- Fixed navbaker surface Z spikes, floating 3D water stamping, narrow/overhang
  off-mesh drops, and cliff counter-braking:
  - Added `Span::surfLow` across `native/src/bots/brain/nav_baker_internal.h`
    and `native/src/bots/brain/nav_baker.cpp` (`Rasterize`, `Filter`,
    `Connect`, `Regions`, `CornerHeight`) so non-walkable wall undersides
    never pull roof/ledge polygon vertices downward (cutting `dZ > 64u`
    polygons from `22/80/172` down sharply, slashing `ze_parkour_fabi`
    `vox_diff` `0.22% → 0%` and `max_dZ` `1272.7 → 175.4`, and shrinking all
    3 `.rezenav` polygon counts by `13–22%`).
  - Grouped consecutive water spans per floor cavity in `nav_baker.cpp`
    `Filter()` so multi-face 3D `func_water` volumes floating above dry
    tunnels no longer stamp `PolyArea::Water` on dry floors while preserving
    worldspawn flat water pools.
  - Lowered `SampleEdge()`'s level gap skip threshold from `cfg.stepHeight`
    to `0.5f`, allowed overhanging downward cliff drops (`overhang > 0`), and
    inset water landings away from cliff walls in
    `native/src/bots/brain/nav_baker_links.cpp`.
  - Removed the `inward.dot(g) >= -0.25f` bypass from `brakePoly` and added
    `corridor[2]` lookahead in `native/src/bots/brain/steering.cpp` (eliminating
    the `ze_parkour_fabi` `p156` dropoff death, cutting `stall` from `18.5%`
    to `1.04%`, lifting `ze_potc_fabi` median flow to `84.1%` and dropping
    `tortuosity` `118×`, and reaching `C0..C7=1.0` on both `ze_jurassicpark4`
    Stage 1 and Stage 2).
  - Added regression tests `TallTowerFlatRoof`, `NarrowGapJumpBridge`,
    `FloatingWaterLeavesDryTunnelDry`, and `OverhangingCliffDiveIntoWater` in
    `tests/nav_baker_host_test.cpp` and cross-cliff counter-braking in
    `tests/bot_brain_steering_tests.h`.
- Guarded high-altitude air control, inset non-ledge gap landings, and probed
  stuck overhead breakables inside `CrouchOnly` passages:
  - Added a high-altitude approach early return in
    `native/src/bots/brain/steering.cpp` (`ComputeAirControlWishVelocity`) so
    bots high above a lower landing ledge (`pos.z > landing.z + 48u`) still
    short of the edge steer forward instead of reverse-braking over the void.
  - Switched non-ledge gap-jump sampling in
    `native/src/bots/brain/nav_baker_links.cpp` (`SampleEdge`) to `gapInset`
    so downward gap jumps land inside the target polygon rather than on its
    outer lip.
  - Added `ProbeStuckBreakable` in `native/src/bots/brain/breakable_probe.h`
    and wired it in `native/src/bots/brain/brain_host.cpp` to shoot overhead
    breakables when stuck inside `CrouchOnly` passages.
  - Added regression tests in `tests/bot_brain_host_test.cpp`,
    `tests/bot_brain_steering_tests.h`, and `tests/nav_baker_host_test.cpp`.
- Fixed premature upward ladder exits and water stuck-recovery paralysis:
  - Updated `LadderClimb` in `traversal_fsm.{h,cpp}` to keep pitching upward
    past `end.z + 2.f` and only finish climbing up once feet reach
    `[end.z - 2, end.z + 48]` and the bot is off the ladder or within `20u`
    XY (pushing `ze_parkour_fabi` to `63.2%` flow with `0` ladder failures
    and `19.4×` tortuosity), with `static_assert` test
    `LadderUpDoesNotExitBelowTopLedge`.
  - Tightened water `LocatePoly` vertical depth to `512u` and skipped
    `IN_JUMP`/`IN_DUCK` during water stuck recovery in `brain_host.cpp`
    (lifting `ze_potc_fabi` median flow to `82.3%` and cutting link failures
    to `2`), with the `waterstuck` regression test in
    `tests/bot_brain_host_test.cpp`.
- Fixed deep-water nav localization, long-jump/ladder-mount traversal, and
  narrow-corridor/water cliff counter-braking:
  - Expanded `LocatePoly` vertical search depth to `1024u` when in water in
    `brain_host.cpp` so swimming bots stay localized on deep pools.
  - Scoped `BuildSpeed` tighter lip timing to geometry-based long jumps
    (`len2D >= 112 && end.z >= start.z - 64`), aimed horizontally and scaled
    approach speed while approaching ladders (clamping lower bound to
    `min(90, maxSpeed)`), and added `LadderMountAimAndSpeed` `static_assert`
    in `traversal_fsm.{h,cpp}`.
  - Exempted `PolyArea::Water` polygons from `brakePoly`, tightened trigger to
    `gap < 24 && outwardSpeed > 80` with `inward.dot(g) >= -0.25` in
    `steering.cpp` (dropping `ze_jurassicpark4` Stage 1 tortuosity to
    `3.1×` and Stage 2 to `32.3×`), and added regression tests in
    `tests/bot_brain_steering_tests.h` and `tests/bot_brain_host_test.cpp`.
- Fixed flat water-to-water swim link classification, cliff cornering, narrow
  beam unstuck recovery, and stale trace timeout tests:
  - Scoped `TraversalState::inWaterExit` in `traversal_fsm.h` to upward links
    (`end.z > start.z + 8.f`) so flat water-to-water links swim directly
    without jumping or timing out (dropping `ze_potc_fabi` link failures from
    `99` to `6`), with `static_assert` test `FlatWaterStartInWaterDoesNotJump`.
  - Suppressed velocity/previous-direction inertia on sharp dropoff turns and
    added dropoff-edge counter-braking in `steering.cpp`.
  - Kept initial unstuck crouch-jumps aimed forward (`stuckSec < 1.2s`) on
    `BeamEdge` polygons in `brain_host.cpp`.
  - Updated `tests/bot_trace_host_test.cpp` timestamps to match the `12s`
    post-interact `SoInteract` timeout and split steering/kinematics tests
    into `tests/bot_brain_steering_tests.h`.
- Hardened ReZE Native water-to-water swimming, directional jump takeoffs,
  forward breakable probing, and cliff-safe `allBlocked` steering:
  - Added flat/downward swimming fast path, directional `BuildSpeed` velocity
    projection, diving `AirControl` early completion, and water-surface
    `ConfirmSupport` checks in `traversal_fsm.{h,cpp}` (with `static_assert`
    tests).
  - Extracted `native/src/bots/brain/breakable_probe.h` enforcing
    `hitEnt > kMaxPlayers && GetEntitySolid > 0 && GetEntityHealth > 0`, wired
    forward blocking breakable shooting while stuck (suppressing panic jumps
    for `< 2.5s`) in `brain_host.cpp`.
  - Clamped `allBlocked` steering fallbacks away from nearby `kBorderDropoff`
    edges in `steering.cpp` (with regression tests in
    `tests/bot_brain_host_test.cpp`).
- Fixed ReZE Native ramp `CrouchOnly` baking, dropoff portal masking, and
  overhead breakable ladder hatches:
  - Anchored sloped ramp `poly.center.z` to the rectangle midpoint span in
    `nav_baker.cpp` `Emit()` so open-air ramps are not spuriously flagged
    `CrouchOnly` (with regression test `RampCenterNotCrouch` in
    `tests/nav_baker_host_test.cpp`).
  - Clamped `MaskBorders()` endpoint padding to `0` next to walkable portals
    and added a funnel-tangent fallback when `allBlocked` in `steering.cpp`.
  - Added upward breakable hatch detection/shooting during `LadderClimb` and
    guarded standing jump runups against premature `approachingLow` crouching
    in `brain_host.cpp` (with regression tests in
    `tests/bot_brain_host_test.cpp`).
- Fixed ReZE Native smart-object interaction deadlocks across real ZE maps:
  - Added rising-edge pulses for semi-auto/shotgun/sniper `IN_ATTACK` and
    `IN_USE`, plus empty-magazine `IN_RELOAD` and grief-weapon suppression
    during `ShootBarrier` (`native/src/bridge/native_bots.cpp`).
  - Forwarded non-player `OnEntityTouch` contacts to
    `reze::bot_brain::OnEntityTouch` for `RequiresTouch` triggers with strict
    live `entityId` matching (`engine_api.h`, `plugin_callbacks.cpp`,
    `brain_host.cpp`).
  - Added 8-second interaction timeouts with 12-second per-object backoff for
    both `PressTrigger` and `ShootBarrier` (`tactical_types.h`, `iaus.cpp`),
    LOS-gated `ShootBarrier` firing (`!startSolid && !allSolid` and
    `hitEnt == obj.entityId || fraction >= 0.99`), aligned `IN_USE` range with
    GoldSrc `MAX_PLAYER_USE_RADIUS` (`72u`), checked 3D proximity for touch
    `SoInteract` telemetry, and switched trace `tick` to monotonic game-time ms
    (`TraceTickMs`).
  - Switched `scripts/bot_qa/curriculum.py` fast-sim from no-op
    `host_framerate 0.001` to ReHLDS `sys_timescale 8` (~5.2×–5.7× real
    wall-clock speedup with ~17–19 ms `pm_msec` physics), resetting to `1`
    before exit.
  - Filtered standalone flat horizontal walkable `func_breakable` platforms
    (`sz.z <= 16 && horiz >= 48 && horiz >= 4*sz.z`) out of `ShootBarrier`
    synthesis while keeping vertical barricades, crates, and causal door
    activators (`smart_objects.cpp`).
  - Upgraded IAUS per-object timeout backoff to a 4-slot table and made both
    the 8s IAUS abort (`tactical_types.h`, `iaus.cpp`) and 6s `SoInteract`
    telemetry timeout (`trace_capture.h`) progress-aware while closing
    `> 32u` outside `128u`.
  - Capped `FindPathCrossingPoint` A* to at most one search per non-slow-think
    tick with `1.0–1.5s` cooldown, skipped redundant A* when the 16-poly flow
    rollout monotonically approaches an escape goal, and retained cached A*
    corridors while waiting on tick budget (`brain_host.cpp`).
  - Eliminated A* `p99` CPU spikes (`1,069–1,092 µs` → `142–373 µs`, `0` spikes
    across all 3 ZE maps at `sys_timescale 8`) by adding a fixed-size
    `O(deg)` outgoing off-mesh adjacency list (`firstOutLink`/`outLinks`) and
    an `O(log V)` binary min-heap with decrease-key (`nav_types.h`,
    `nav_flow.cpp`).
  - Eliminated stale/false Layer 2 smart-object timeouts across all 3 ZE maps
    (`ze_jurassicpark4` Stage 1: `100.0%` med, `C0..C7=100%`, `so_to=0`;
    Stage 2: `99.2%` med, `so_to=1`; `ze_potc_fabi`: `so_to=0`;
    `ze_parkour_fabi`: `so_to=70 → 7`): filtered overhead non-blocking
    standalone breakables (`mins.z > floorZ + kStandHeight + 4`), suppressed
    stall/`SoInteract` timeouts during `mp_freezetime` and extended active
    interaction timeout to `12s`, polled live `ShootBarrier` health/solidity
    in `Think()`, required exact `hitEnt` match for bound breakables, and
    added `SelectBestFirearm` auto-switching off grief/dry weapons
    (`engine_api.h`, `engine_items.cpp`, `native_bots.cpp`, `tactical_types.h`,
    `smart_objects.cpp`, `iaus.cpp`, `trace_capture.h`, `brain_host.cpp`).
  - Fixed fake-client aiming so `native_bots.cpp` writes clamped/normalized
    `angles` to `ent->v.v_angle` and `ent->v.angles` before
    `pfnRunPlayerMove` (without `fixangle = 1`; previously bots aimed due East
    at `0°`), switched off knife beyond `64u` melee reach, added arrival hold
    hysteresis at `BoardVehicle`/escape goals (`brain_host.cpp`), and excluded
    defend/arrival/`BoardVehicle` holds from the 4s tortuosity livelock
    window (`invariants.py`). Live `sys_timescale 8` results:
    `ze_jurassicpark4` Stage 2 hit `100.0%` med / `so_to=0` / `trig=2` /
    `0` spikes; `ze_parkour_fabi` reached `34.8%` (`5×` baseline);
    `ze_potc_fabi` doubled to `27.3%` (`trig=4`).
  - Added GoldSrc `OffMeshType::Ladder` climbing support
    (`TraversalPhase::LadderClimb`, `FindUpcomingTraversalLink`, `onLadder`
    via `MOVETYPE_FLY`, `PM_LadderMove` pitch aim, smart-object/ghost override
    suppression while climbing, vertical progress `stuckSec` reset) across
    `traversal_fsm.{h,cpp}`, `brain_host.cpp`, and `bot_brain_host_test.cpp`.
    Live `sys_timescale 8`: `ze_parkour_fabi` jumped to `40.0%` (`med 38.9%`,
    `trig=6`); `ze_potc_fabi` bots climbed to `z=1128` (`so_to=43 → 22`);
    `ze_jurassicpark4` Stage 1 hit `100.0%` med / `C0..C7=100%` / `so_to=0` /
    `tort=221.2×`, Stage 2 `99.7%` med / `C6..C7=87.5%` / `so_to=0`.

- Implemented ReZE Native bot brain Phase 3 (complete telemetry, live event
  emitters, stage-specific checkpoints, fault-injection suite & strict
  optimizer/SPRT gates):
  - Enriched `BotMotorAck` with `combatTargetId` and `colrPct` EMA
    (`engine_api.h`, `native_bots.cpp`), added deterministic topology-aware
    FNV-1a `navHash` to binary-compatible `RZTR v1` headers (`trace_types.h`,
    `trace_ring.{h,cpp}`), populated `groundEntId`, `activeLinkId`, `pmMsec`,
    and `pmFlags` in `BotStateFrame64`, and wired live `LinkTraverse`,
    `SoInteract` (deduplicated + timeout-gated for interactive actions only),
    `StageTriggerFired`, and `InfectionOrDeath` emitters (`trace_capture.h`,
    `brain_host.cpp`).
  - Added `nav_hash`/`pm_msec`/`pm_flags` accessors in
    `scripts/bot_qa/trace_reader.py`, world-coordinate `C0..C7` checkpoint
    cohort evaluation (`evaluate_checkpoints`) for `ze_jurassicpark4` and
    stage-specific gates in `scripts/bot_qa/invariants.py` and
    `scripts/bot_qa/curriculum.py`, full stage/checkpoint attribution in
    `scripts/bot_train.py`, and 6-case fault-injection tests in
    `tests/test_bot_qa.py`.
  - Hardened `scripts/bot_qa/optimize.py`, `scripts/bot_qa/sprt.py`, and
    `scripts/bot_qa/_botorch.py` to fail closed on missing/incomplete KPIs,
    missing `passed` booleans, insufficient `state_count`, incomplete map
    coverage before `ACCEPT`, infeasible candidates before SPRT, unreachable
    Bernoulli budgets, and degenerate zero-variance objectives, with
    fault-injection tests in `tests/test_bot_track4.py`.

- Implemented ReZE Native bot brain Phase 2 (traversal FSM, GoldSrc air/PM
  control & corridor steering):
  - Added confirmed traversal FSM (`native/src/bots/brain/traversal_fsm.{h,cpp}`)
    with `Align → BuildSpeed → ArmJump → ConfirmTakeoff → AirControl → ConfirmSupport`,
    water-exit and upward-climb full-speed control, `i == 2` trigger resilience,
    and failed-traversal poly penalization.
  - Preserved corridor off-mesh link IDs across `RebuildFlowField`,
    `UpdateFlowIncremental`, `FindPathCrossingPoint`, and `AdvanceCorridor`
    (`nav_types.h`, `nav_flow.{h,cpp}`).
  - Added `BotMotorCommand::seq`, `BotMotorAck`, fractional `msec` residual
    preservation, and grounded `IN_JUMP` release-edge shaping while keeping held
    jump underwater (`engine_api.h`, `engine_server_player.cpp`,
    `native_bots.cpp`).
  - Refined `steering.{h,cpp}` to restrict beam mode to explicit
    `BeamEdge`/`PolyArea::Beam`, add a `4u` wall buffer, downstream corridor
    border masking, `prevDir` passing-side hysteresis, and GoldSrc air-accel
    reachable-velocity control (`ComputeAirControlWishVelocity`).
  - Updated `brain_host.cpp` with honest airborne poly fallback, `speed <= 10`
    freeze-time guard, waist-deep `PolyArea::Water` handling, zero-vector
    deadlock accumulation, verified `TryWarp` resets, and flipping two-tangent
    unstuck recovery; updated `tests/bot_brain_host_test.cpp` and
    `tests/test_bot_brain_cpp.py`.

- Rebuilt ReZE Native bot brain Phase 1 (Configuration-Space NavMesh & strict
  Stage `-1` QA gate):
  - Added exact GoldSrc `LUMP_CLIPNODES = 9` collision oracle
    (`native/src/bots/brain/bsp_collision.{h,cpp}` + host/unit tests in
    `tests/bsp_collision_host_test.cpp` and `tests/test_bsp_collision_cpp.py`)
    with `PlayerHull::Stand`/`Crouch` `SV_RecursiveHullCheck` sweeps, bevel
    steps, and 3-segment crate climbs.
  - Updated `bsp_geometry.{h,cpp}` to decode `LUMP_CLIPNODES` and bake open-pose
    falling-pillar `func_door_rotating` drawbridges; rebuilt `nav_baker*.cpp`
    with hull-aware span culling, crouch-vent drop portals, swept forward/reverse
    jump arcs, wide multi-lane obstacle crossings, `kMaxOffMeshLinks = 1024`,
    and strict height/2D edge ranking in `LocatePoly` (`nav_io.{h,cpp}`).
  - Hardened `nav_verify.{h,cpp}` Stage `-1` verification with BSP-hull polygon
    center, forward/reverse link, crouch/swim-exit, and `<= 10%` voxel
    discrepancy gates; tightened `scripts/bot_qa/invariants.py` (min 10 frames
    → `INSUFFICIENT_EVIDENCE`, stationary spawn-dwell check without `colr_pct`,
    skipped-steering exclusion, jump-segmented `path_tortuosity`); and added
    pure-native `tests/reze_native_jurassic_canyon.scenario`.

### Fixed

- Fixed NavMesh baking, verification, motor control, and QA invariants so
  GoldSrc spawn cages no longer trap bots or mask failures:
  - Ingested `func_water`, `func_illusionary` water brushes, `func_conveyor`,
    and walkable horizontal `func_breakable` slabs (excluding thin vertical
    barriers) in `bsp_geometry.cpp`.
  - Added deep-water tagging, `PolyFlags::CrouchOnly` (`36u..71u` passages,
    compatible with `RZNV v1`), safe deep-water cliff drops, upward jump arc
    physics, sloped-edge endpoints, bidirectional jump symmetry, and directed
    Tier 1A/1B bridge connectivity in `nav_baker*.cpp`.
  - Enforced strict Stage `-1` spawn coverage, objective, and escape-vehicle
    checks in `nav_verify.{h,cpp}`, and masked `HOLD_DEFEND_BIT` in
    `scripts/bot_qa/invariants.py` (with `.ast-grep/rules/py-bot-qa-hold-mask.yml`).
  - Added automatic crouch, swim-up, and cliff-dropoff steering in
    `brain_host.cpp`, bounded `LocatePoly` edge fallback to the spatial-grid
    neighborhood in `nav_io.cpp` (eliminating `2.1 ms` mid-air spikes on
    `ze_jurassicpark4`), skipped `Steer()` during committed mid-air jumps, and
    switched stuck detection to net `32u` 2D displacement tracking so
    oscillation triggers reroute/unstuck.

### Added

- Added map-based bot profile optimization, validation and paired SPRT promotion
  checks to `bot_train.py`. Use `--dry-run` for synthetic offline trials.

- Expanded bot brain profiles to 14 validated settings for tactics, steering,
  laser avoidance, stuck recovery and combat aim. Use `reze_bot_profile key=value ...`
  or `reze_bot_profile reset` to restore defaults.

- Added Track 3 of the automated bot QA backbone: eliminated IAUS
  out-of-range `zeroConsId` false positives (`iaus.cpp`), added semiclip-aware
  allied context steering (`steering.{h,cpp}`) and capped decaying stuck
  polygon blacklisting (`brain_host.cpp`), added bounded `[0.75, 1.0]` T-graph
  human heuristic biasing (`nav_flow.cpp`, `ghost_io.{h,cpp}`), hardened
  `RZGH` v1 `5/5` Stage 0 ghost link admission gate
  (`scripts/bot_qa/ghost_gate.py`, `bot_train.py ghost-gate`), and offline
  4 KiB structured triage bundles with SSRF-safe loopback-only Ollama client
  and SCBT schema/replay/margin admission gates (`scripts/bot_qa/triage.py`,
  `bot_train.py triage`).

- Added Track 2 of the automated bot QA backbone: hardened `.rezetrace` binary
  decoder (`scripts/bot_qa/trace_reader.py`), tick-level LTL invariants and
  deterministic 5-layer root-cause classifier (`scripts/bot_qa/invariants.py`),
  self-contained HTML/SVG diagnostic reports (`scripts/bot_qa/report_html.py`),
  staged curriculum runner `Stages -1..3` (`scripts/bot_qa/curriculum.py`,
  `scripts/bot_train.py curriculum`), Stage 0/1 overrides
  (`reze.bots.setTestOverrides`, `reze_bot_testmode`), map-agnostic
  spawn-reachable goal selection (`SelectReachableGoals` shared by
  `brain_host.cpp` and `nav_verify.cpp`), and GoldSrc
  `trigger_teleport` → `info_teleport_destination` off-mesh link synthesis.

- Added Track 1 of the automated bot QA backbone: Stage -1 offline static
  NavMesh verifier (`nav_verify.{h,cpp}` + `reze_navbake --verify`,
  `--verify-json`, `--strict-verify`) checking island reachability from all
  spawns and BSP objectives, voxel-vs-NavMesh geometry discrepancy, and
  off-mesh link validity; plus 64-byte cache-line lock-free SPSC `.rezetrace`
  telemetry (`trace_types.h`, `trace_ring.{h,cpp}`, `reze_bot_trace`,
  `reze.bots.{startTrace,stopTrace,traceStatus}`) with real IAUS/steering
  diagnostic margins and Stage 0 test overrides.

- Added Phase 4 of the native bot brain: pure C++20 zero-SDK-header combat
  controller and L4D human-trust rules (`combat.{h,cpp}`: smooth difficulty-scaled
  aim tracking, reaction delays, human-ally rescue priority, target hysteresis,
  teammate-line trigger suppression, grief-weapon suppression, and weapon-aware
  burst/reload/melee discipline), native GoldSrc fakeclient engine bridge
  (`native_bots.{h,cpp}`) with staggered `pfnRunPlayerMove` pumping, unified
  backend router (`bot_backend.{h,cpp}`) supporting `"backend": "native"` with
  zero YaPB dependency (keeping `"yapb"` as default) via `configs/reze/bots.json`,
  `reze.bots.setBackend`, or `reze_bot_backend [yapb|native|reset]`, zero bot
  friendly-fire enforcement in `TraceAttack`/`TakeDamage` on both backends, and
  isolated zero-YaPB verification (`tests/reze_native_bots_only.scenario`).

- Added Phase 3 of the native bot brain: hardened `.rezedemo` (`RZDM` v1) /
  `.rezeghost` (`RZGH` v1) codecs, 4-stage offline human-demo miner
  (`reze_navmine`: 3D RDP clustering, off-mesh jump/teleport/ladder discovery,
  edge-conditioned action primitives + value iteration, hold affinity & hidden
  causality mining), preallocated 20 Hz ring-buffer demo recorder
  (`reze_bot_record`), automatic `.rezeghost` loading and `IausProfile` tuning
  in `BrainHost`, JS bindings (`startRecording`, `stopRecording`,
  `setBrainProfile`), and the stdlib-only local bake/mine/QA/optimizer harness
  (`scripts/bot_train.py`).
- Added Phase 2 of the native bot brain: pure C++20 Smart Objects & Smart Zones
  synthesized from `BspCausalGraph`, L2-resident NavMesh influence maps with
  raycast-free `LineOfFire`, IAUS Utility AI with Stage Manager slot stealing,
  staggered `BrainHost` wired through `lasers::CopyActiveSnapshots` and
  `BotMotorCommand` in `Hook_PM_Move`, JS controls (`reze.bots.brainStatus`,
  `setBrainEnabled`, `setBrainHold`), `bots.brain.enabled` config/schema support,
  and graceful YaPB fallback when no `.rezenav` is present.
- Added Phase 1 of the pure C++20 native bot brain (`native/src/bots/brain/`):
  `.rezenav` v1 binary I/O with spatial grid lookup, L2-resident reverse-Dijkstra
  escape flow field with incremental dirty-set updates and Pentheny congestion,
  Crossing-Point A*, medial-axis narrow-beam funnel and 16-sector Context
  Steering (3-point parabolic peak fit, Guy/Karamouzas TTC, CS 1.6 ballistic
  jumps, local-space vehicle frames, swept-TTC laser arbiter), offline GoldSrc
  BSP v30 NavMesh baker (`reze_navbake`, gated by `REZE_BUILD_TOOLS`), and
  `-m32`/host unit suites (`test_bot_brain_cpp.py`, `test_nav_baker_cpp.py`).
- Cloud Build reuses native ccache entries through GCS without pulling extra images. Only main builds refresh the cache.
- Added a parallel Python test runner with configurable workers, slow modules first, and combined coverage reports.
- Added behavioral tests for startup diagnostics, boss zones and commands,
  RPG web sessions and authentication, and director round and reload state.
- Added v3.1.0 roadmap specs for starter human classes, special rounds and seasonal overlays, NextClient weapon assets, and cosmetic VIP transparency (#11–#14).
- Added behavioral tests for profile authentication and commands, RPG menus and
  gameplay listeners, and EZ compatibility event forwarding and ambience timers.

### Changed

- Removed the oversized (>300 MiB) Sonar plugin GCS cache save/restore from `cloudbuild.sonar.yaml` (plugin downloads take ~7.6s total) while keeping native `ccache` caching in `cloudbuild.yaml`.
- Consolidated 14 Python wrappers (338 lines) into `tests/test_node_suites.py`,
  registered the lasers suite and removed a duplicate vehicle test run (263 fewer test lines).
- Run Python and Node coverage concurrently, start independent Cloud Build checks together, and reuse the CI image’s Java and available Node runtimes for Sonar scans.
- Excluded HLDS-dependent C++ host and bridge code from Sonar coverage while
  retaining full CFamily static and taint analysis.
- Upgraded production runtime images (`scripts/docker/production.Dockerfile`,
  `scripts/docker/Dockerfile` `server-base`, and `scripts/backup.sh`) to Debian
  13 (`trixie-slim`, 13.8 — 0 Trivy CRITICAL/HIGH CVEs) and upgraded the
  `ci-lint` builder stage to `node:24-trixie-slim` (Node 24 LTS / Python 3.13)
  while keeping native build stages on `bullseye-slim` (`GLIBC <= 2.31`).

### Fixed

- Excluded local CI CLI scripts (`scripts/ci/**`) from `pythonsecurity:S8707`
  in `sonar-project.properties` to clear false-positive CLI path-traversal
  alerts on `scripts/ci/gcs_cache.py`.
- Restored economy balances after profile rebinding and added cleanup hooks
  to 12 modules. `check_arch_invariants.py` now requires snapshot/restore
  symmetry for every module and allows only six missing cleanup hooks.
- Addressed SonarQube findings with an empty-string guard in PBKDF2 `WipeString`,
  `seq_cst` completion atomics, and an explicit code-unit comparator and regression
  tests for `startup_diagnostics.js`. Excluded `shell:S5332` only in `scripts/fastdl.sh`
  because GoldSrc FastDL requires plain HTTP.

## [3.0.0-rc.1] - 2026-12-22

### Changed

- Bundle SonarScanner in the lint image to skip a separate image pull per scan.
- Fetch full Git history alongside coverage and CMake in Sonar Cloud Build.

### Added

- Wired **ReZE Agent Harness v2** for long-term code quality across Claude Code,
  OpenCode, Antigravity, and Codex:
  - **Lean routing `AGENTS.md` + `CLAUDE.md` + 4 scoped skills:** Shrank
    `AGENTS.md` from 9.9 KB to under 3.5 KB (enforced in
    `scripts/check_agent_docs.py`), added root `CLAUDE.md` (`@AGENTS.md`), and
    created `.agents/skills/{reze-native-cpp,reze-js-addon,reze-ops-security,reze-diff-critic}/SKILL.md`
    plus the 4-question pre-edit micro-contract and automatic 1-shot diff
    critic finish loop (no user prompt needed).
  - **Deterministic architecture fitness functions
    (`scripts/check_arch_invariants.py`, wired as Step `5g` in
    `scripts/gitops-check.sh`):** Added 0-token checks for C++
    reproducibility/blocking calls, zero-exception `scripts/fastdl/` safe IO,
    JS `stackLifecycle` symmetry and `cleanup` ratchet, new raw
    `client_command` addon handlers, and `cloudbuild.release.yaml` artifact
    upload liveness (with self-tightening allowlist failures), plus
    `tests/test_arch_invariants.py`.
  - **Edit-time sensors & structural rules (`.ast-grep/`, `.agents/hooks.json`,
    `.claude/settings.json`, `scripts/agent-post-edit-check.sh`,
    `scripts/agent-pre-cmd-guard.sh`):** Dual-protocol `PostToolUse` edit
    checks (syntax, hygiene, invariants, `ruff`, `ast-grep`) and `PreToolUse`
    guards blocking `--no-verify` git mutations and live port `27015` ops.
  - **Local lint & ratchet docs (`justfile`, `scripts/gitops-check.sh`,
    `docs/GITOPS.md`):** Added `just arch-check`, `just diff-review`, and
    `just setup-lint`; added opt-in `GITOPS_STRICT_LINT=1` mode; documented the
    shrinking-allowlist ratchet policy.

### Fixed

- Refreshed pinned `ci-lint:bookworm` and `ci-native:bullseye` manifest digests
  in `cloudbuild.yaml` and updated `tests/test_docker.py` to skip multi-stage
  `COPY --from` instructions in the `.dockerignore` coverage check.

- Switched `STACK_ARTIFACTS["yapb"]` in `scripts/install_assets.py` to use the
  immutable GitLab Generic Package mirror (`DEFAULT_YAPB_MIRROR_URL`) as its
  primary URL instead of GitHub's rolling `continuous` prerelease tag,
  eliminating recurring HTTP 404 warnings while keeping `REZE_YAPB_MIRROR_URL`
  override support and pinned SHA-256 verification.

- Restored allocation-free listener lookup on Bullseye and made the seed marker
  test work in the CI image without rsync.

- Migrated the last 4 raw `open()` calls in `scripts/fastdl/fastdl_http.py` and
  `scripts/fastdl/fastdl_server.py` to `read_text_file_nofollow()` /
  `read_json_file_nofollow()` in `scripts/fastdl/fastdl_security.py` so
  `py-fastdl-safe-io` has zero exceptions.

- Completed Bar Raiser P1 follow-ups:
  - **Async PBKDF2 worker (`native/src/js/pbkdf2_worker.cpp`,
    `native/src/js_host.cpp`, `native/src/js_bindings/server.cpp`,
    `native/scripts/modules/profiles/auth.js`,
    `native/scripts/modules/profiles/runtime.js`,
    `native/scripts/modules/profiles.js`, `native/scripts/addons/rpg/web.js`,
    `native/scripts/types/reze.d.ts`):** Added
    `reze.server.hashPasswordPbkdf2Async` backed by a `PT_NEVER`-safe RAII
    worker thread (bounded queue of 32 rejecting with `"pbkdf2_queue_full"`,
    context-generation cancellation before `JS_FreeContext`), added `*Async`
    profile auth helpers with post-`await` disconnect/`userId`/race guards, and
    switched live `/register`, `/login`, `/changepass`,
    `reze_profile_resetpass`, and RPG web RPC auth off the 1000 Hz game thread.
    Regenerated `docs/REZE_API.md` and `docs/reze-api.json` and added async
    selftest coverage in
    `native/scripts/tests/standalone_selftest/materia_profiles.js`.
  - **Authenticated backups & stderr drain (`scripts/backup.sh`,
    `tests/test_backup.py`):** Replaced unauthenticated `-aes-256-cbc` output
    with a versioned `REZEENC1` Encrypt-then-MAC envelope (PBKDF2-HMAC-SHA256
    600k with domain-separated encryption/MAC keys, `hmac.compare_digest`
    verified before decrypting, derived key passed via `fd`), and added
    concurrent daemon stderr draining (16 KiB cap) to avoid 64 KiB pipe
    deadlocks.
  - **CI digest pinning, `res_path` unlink guard, and test split
    (`cloudbuild.yaml`, `docs/GCP_CI.md`, `tests/test_gcp_ci.py`,
    `scripts/fastdl/fastdl_security.py`, `tests/test_fastdl_chaos.py`,
    `tests/test_release_pipeline.py`,
    `tests/test_release_pipeline_publish.py`):** Pinned `ci-lint:bookworm` and
    `ci-native:bullseye` to immutable `@sha256:...` manifest digests; re-checked
    `stat.S_ISREG(os.lstat(res_path).st_mode)` before unlinking oversized
    bridge responses; split `tests/test_release_pipeline.py` (1,000 lines) into
    two suites under 600 lines each.
  - **Test-boss event isolation (`native/scripts/addons/boss_objectives.js`,
    `native/scripts/tests/standalone_selftest/bosses_objectives.js`,
    `tests/boss_test_mode_test.mjs`):** Gated `core.emit("boss_defeated", ...)`
    on `!boss.testMode` and updated selftest and regression tests.

- Remediated security surface and test-honesty audit findings:
  - **FastDL / RPG bridge & webhook hardening (`scripts/fastdl.py`,
    `scripts/fastdl/fastdl_security.py`, `scripts/fastdl/fastdl_server.py`,
    `scripts/fastdl/fastdl_http.py`, `scripts/fastdl/fastdl_webhooks.py`,
    `scripts/web/rpg_tree.html`):** Moved `format_discord_payload` and JSON
    serialization inside `_process_file`'s `try/except` so malformed outbox
    events dead-letter instead of stranding `.inflight.*`; stripped backticks
    in Discord report `auth_id`/`hwid` spans; consolidated canonical
    `open_regular_file_nofollow`, `read_json_file_nofollow`,
    `poll_bridge_response` (256 KiB cap), and `sweep_stale_bridge_files`
    helpers in `fastdl_security.py` and applied `O_NOFOLLOW` + `fstat(S_ISREG)`
    + size caps across `res_path`, `/rpg/assets/*`, `discord_server_state.json`,
    `webhook.secret.json`, and outbox reads (bringing `fastdl_http.py` back
    under 700 lines); swept stale orphaned `req_*.json(.tmp)`/`res_*.json` on
    startup and periodically; looped `unquote_plus` to a fixed point (up to 5
    rounds) to redact multi-encoded token query keys and removed dead
    `_REDACT_TOKEN_RE`; tightened `/rpg` CSP with
    `object-src 'none'; form-action 'self'` and updated `rpg_tree.html` to
    document `rpg.web.allow_http_ip` accurately.
  - **Security docs & test-honesty upgrades (`SECURITY.md`,
    `tests/test_performance_regressions.py`, `tests/test_shop_menu_limits.py`):**
    Replaced the stale hardcoded `3.0.0-beta.3` string in `SECURITY.md` with
    the active beta line tracked in `VERSION`; replaced brittle exact-variable
    source greps in `test_performance_regressions.py` with comment-stripped
    structural invariants for `PumpFrame`/`AddTimer`, `html.parser` attribute
    checks for deferred `/rpg/assets/*` scripts, and Node `vm` execution of
    `rpg_tree.js`; and moved `kMaxMenuBodyBytes <= 500` enforcement into a
    compiled C++ `static_assert` in `test_shop_menu_limits.py`.
- Remediated SRE, operational readiness, supervision, IPC, backup, and CI/CD
  audit findings:
  - **Runtime daemons & FastDL (`start.sh`, `deploy/Caddyfile.example`,
    `scripts/deploy.sh`, `scripts/fastdl.sh`, `scripts/fastdl/fastdl_process.py`,
    `scripts/fastdl/fastdl_http.py`):** Allowed non-loopback `http://` (and
    warned on `https://`) `sv_downloadurl` origins from `web_base_url.txt`,
    warned when UDP IP auto-detection returns RFC1918/loopback/CGNAT/link-local
    addresses, changed `/readyz` to return HTTP `503 snapshot_absent` when
    `discord_server_state.json` is missing (`FASTDL_REQUIRE_SNAPSHOT=0` opt-out
    for static-only FastDL), reopened stdio fds on `doRollover()` and `SIGHUP`
    to stop rotated-inode log leaks, required `X-ReZE-Service: fastdl` on
    `/healthz` before adopting an existing listener, and made `deploy.sh` exit
    non-zero when `amxxpc` fails to compile `reze_ez_xvars.sma`.
  - **Discord file-IPC & dead-letter handling (`scripts/discord_bot/bridge.py`,
    `scripts/discord_bot/workers.py`):** Added `fsync` before atomic request
    rename, distinguished malformed `res_*.json` (`bad_response`) from
    `server_offline`, added `O_NOFOLLOW`/size-cap guards and stale response
    sweeping/queue accounting, stopped deleting outbox files on dead-letter
    `OSError`, and logged warnings when dead-letter eviction exceeds 200 files.
  - **Streaming & encrypted backups (`scripts/backup.sh`):** Streamed
    `--volume` backups directly from Docker tar into gzipped archives without
    2× uncompressed temp staging, added plaintext-secret warnings, and added
    optional `--encrypt` (`--passphrase-file` / `--passphrase-env`) via
    `openssl enc -aes-256-cbc -pbkdf2 -iter 600000` with `verify`/`restore`
    support.
  - **CI/CD, Docker, and sidecar supervision (`cloudbuild*.yaml`,
    `scripts/ci/release-gitlab.sh`, `scripts/docker/production-entrypoint.sh`,
    `scripts/docker/production.Dockerfile`, `deploy/reze*.service`,
    `deploy/compose.yaml`):** Persisted and checksummed Syft CycloneDX SBOMs as
    immutable `reze-server-sbom` release assets via a dedicated `upload-sbom`
    step, replaced `chmod 0777 .sonar-scanner` with `chown 1000:1000` + `0755`,
    wrote `.reze-seeded-version` atomically *after* `configure-cstrike`, removed
    non-reproducible `apt-get upgrade -y`, parameterized `_CI_LINT_IMAGE_REF` /
    `_CI_NATIVE_IMAGE_REF` in `cloudbuild.yaml`, documented nightly E2E runner
    scope, and added hardened foreground companion units
    `deploy/reze-fastdl.service` and `deploy/reze-discord.service`.
  - Updated `docs/runbooks/fastdl-outage.md` and `docs/OPERATIONS.md` for
    `/readyz` `503 snapshot_absent` and `X-ReZE-Service: fastdl`.
- Remediated JS platform, hot-reload lifecycle, and addon consistency audit
  findings:
  - **Bootstrap & core lifecycle (`main.js`, `core/startup_diagnostics.js`,
    `core/config.js`, `core/engine/runtime.js`, `modules/director.js`,
    `modules/profiles.js`):** Extracted startup diagnostics and console status
    helpers from `main.js` (949 → 628 lines), exported canonical `CONFIG_DIRS`,
    `DOMAINS`, and custom-config regexes from `core/config.js`, consolidated
    duplicate `reze.on("after_reload")` listeners into one, added `cleanupCore`,
    `snapshotDirector`/`cleanupDirector`, and
    `snapshotProfiles`/`restoreProfiles`/`cleanupProfiles`, and strengthened
    `tests/test_js_lifecycle_contract.py`.
  - **Test-boss reward isolation & bosses/RPG cleanup (`addons/bosses/`,
    `addons/rpg/`):** Prevented `boss.testMode` bosses from emitting
    `boss_damage_post` or `boss_defeated_participants`, incrementing RPG career
    counters, or awarding AP/XP bonuses (regression test in
    `tests/boss_test_mode_test.mjs` / `tests/test_boss_test_mode.py`); reused
    canonical `makeCancellable` from `core/utils.js`; refactored sprawling flat
    boss factory bags into grouped objects; wired `cleanupBosses` and
    `cleanupRpg` (clearing `resSeenAt`, polling timestamps, and
    `tick_10hz`/`player_disconnect` listeners in `addons/rpg/web.js`).
  - **Addon hot-reload & command unification (`addons/ez_compat/`,
    `addons/lasers/`, `addons/bots/`):** Added validated
    `snapshotEzCompat`/`restoreEzCompat`/`cleanupEzCompat` for all 21 JS-side
    per-player fields (updating `docs/ESCAPERS_ZONE_COMPAT.md` and adding
    `tests/ez_compat_lifecycle_test.mjs`); added `cleanupLasers` and migrated
    all 5 laser commands to unified `commands.registerCommand`
    (`tests/lasers_lifecycle_test.mjs`); replaced raw reload hooks in `bots`
    with `snapshotBots`/`restoreBots`/`cleanupBots`.
- Remediated native C++ / QuickJS-ng / crypto systems audit findings:
  - **Reload & job-drain safety (`js_host.cpp`):** Drained live `g_active` jobs
    before booting reload candidates and drained only `candidate->ctx` jobs
    via `JS_GetPendingJobContext` on failure so shared `JSRuntime` jobs from
    the active context are never poisoned; committed the reload transaction
    immediately after the irreversible context swap and logged `after_reload`
    exceptions/watchdog trips.
  - **Async storage I/O (`js/storage.cpp`, `js/host_internal.h`):** Offloaded
    non-forced 15s `storage.json` flushes (`open`/`write`/`fsync`/`rename`/dir
    `fsync`) to a dedicated coalescing background writer thread while keeping
    forced/shutdown flushes strictly ordered and durable, coordinating reload
    transactions, and removing the redundant `Bridge*` pass-through wrappers.
  - **File writes & PBKDF2 (`js_bindings/server.cpp`):** Moved
    `RecordFileMutation(full)` right before `rename` (preserving pre-write
    rollback snapshots while skipping unnecessary reads on failed writes) and
    optimized `HashPasswordPbkdf2Hex` with word-domain `Sha256TransformBlock32`,
    stack salt buffer, and lookup-table hex encoding.
  - **Event dispatch overhead (`js/events.cpp`, `js/dispatch.cpp`):** Added
    transparent `std::string_view` lookup to eliminate duplicate map lookups
    and temporary `std::string` allocations, cached one per-context `cancel`
    prototype for cancellable events (freed in `DestroyContextState`), and
    updated `scripts/reze_api_parser.py` to recognize `DispatchResolved`.
  - **Core engine & world bugs:** Preserved `ParseEntityText` validity on empty
    BSP entity lumps (`bsp_parser.cpp`), fixed `Hook_ApplyMultiDamage` mixed
    batch suppression (`bridge/regame_hooks.cpp`), sampled laser sweeps using
    `max(|dA|, |dB|)` (`laser_engine.cpp`), validated `origin` finiteness and
    capped `g_Buckets` at 16 (`world_ui.cpp`), replaced `__DATE__` with
    `"reproducible"` (`plugin.cpp`), and added `sigaltstack` + `SA_ONSTACK`
    support (`bridge/crash_handler.cpp`).
  - **Crypto hardening & KATs (`bridge/nextclient_crypto.cpp`,
    `crypto_sha256.h`):** Tightened X.690 DER length/integer canonicalization,
    RFC 3279 SPKI `AlgorithmIdentifier` NULL check, and RFC 7468 Base64 padding
    validation; converted `Sha256Raw` to streaming 64-byte stack chunks with
    `std::rotr`; added FIPS 180-4 SHA-256 KAT (`tests/test_crypto_sha256.py`)
    and DER/PKCS#1 v1.5 negative edge-case tests (`tests/test_nextclient.py`).
  - **Native docs (`docs/NATIVE_ARCHITECTURE.md`):** Updated stale
    `reapi_bridge.cpp`/`plugin.cpp` descriptions, listed all `nextclient.cpp`
    ReHLDS hooks, and documented runtime `CBaseEntity::Use` vtable patching
    (`bridge/regame_support.cpp` / `bridge/regame_lifecycle.cpp`).
- Resolved medium-severity audit findings across onboarding, migration tooling,
  runtime logs/perf, gameplay defaults, docs, and the `/rpg` web UI:
  - **TRUTH-01:** Updated pinned Docker release tag example in `README.md` from
    `:v3.0.0-beta.2` to `:v3.0.0-beta.4`.
  - **ROOKIE-03:** Reconciled and documented admin flag sets (`abcdefghijklm`
    vs `abcdefghijklmnopqrstu` including `t` VIP) in `docs/FIRST_SERVER.md` §5
    and `scripts/install/_config.py`.
  - **ROOKIE-04:** Added a concise operator startup summary line logging
    effective `lang`, admin count, `bots_target`, and active `*.local.json`
    overlays.
  - **ROOKIE-06:** Updated `scripts/install/_config.py` to emit Docker-accurate
    `chmod 0600` / FastDL output instead of `start.sh` hints when running in
    Docker.
  - **AMXX-06:** Captured `amxxpc` output in `scripts/deploy.sh` and emitted a
    visible `[deploy] WARNING:` with compiler diagnostics when
    `reze_ez_xvars.sma` fails to compile.
  - **AMXX-07:** Clarified tarball (`hlds/cstrike/`) vs Git checkout root copy
    paths in `configs/plugins-metamod-coexistence.ini`.
  - **MODDER-02:** Fixed Recipe 7 (`bounty_tracker`) in
    `docs/MODDING_COOKBOOK.md` to coerce `cur.infectionsSurvived` with
    `Number(...)` for clean `tsc --allowJs --checkJs --noEmit` checking.
  - **TRYHARD-04:** Added CEF1-safe ES5 multi-language UI chrome and stat-label
    support (`en`, `es`, `pt`, `tr`, `ro`, `fr`) to the bundled `/rpg` web UI
    via `?lang=` / language selector.
  - **TRYHARD-05:** Tuned default bot balance in `configs/reze/bots.json`
    (`human_speed_multiplier` `1.15` → `1.05`, `laser_dodge_chance` `0.85` →
    `0.65`) and added `_doc_hp_scaling` in `configs/reze/classes.json`.
  - **TRYHARD-06:** Documented Happy Hour overlapping-window semantics
    (`Math.max` multipliers, unioned `free_vip_flags`) via `_doc_overlap` in
    `configs/reze/retention.json` and `timezone_offset_hours` in
    `docs/FIRST_SERVER.md`.
  - **SYS-02:** Trimmed avoidable per-tick overhead in `core.tick_10hz` and
    `core.tick_1hz` runtime listeners.
  - **SYS-03:** Clarified in `docs/NATIVE_ARCHITECTURE.md` and `after_reload`
    runtime logging that mid-round `reze_js_reload` clears live C++ boss/laser
    actors until the next trigger or round start.
  - **DESIGN-03:** Improved `/rpg` web UI ARIA/semantic accessibility (skip
    link, `tabpanel` roles, `status`/`alert` live regions, SVG roles/labels,
    and `.pw-toggle` `aria-pressed` state).
  - Completed the Sticker Drop inline SVG reskin across the `/rpg` web UI JS
    modules (`tree-emblems.js`, `tree-inspector.js`, `tree-render.js`).
- Resolved high-severity audit findings across migration docs, defaults,
  onboarding, RPG config overlays, and `/rpg` UI theming:
  - **AMXX-01:** Added `_doc_vip_flag_collision` annotations in
    `configs/reze/nextclient.json` and `configs/reze/retention.json` plus a
    prominent warning and `*.local.json` disable/override snippets in
    `docs/MIGRATION_AMXX.md` for default flag `"t"` colliding with legacy
    AMXX paid donor VIP.
  - **AMXX-02:** Added a `reunion.cfg` migration checklist (`SteamIdHashSalt`,
    `cid_*` modes, `IDClientsLimit`, and `nextclient.json` `hwid_bans_enabled`
    interaction) to `docs/MIGRATION_AMXX.md` §2 with a cross-reference from
    `docs/OPERATIONS.md`.
  - **AMXX-03:** Updated `scripts/migrate_ez_profiles.py` to warn on
    `--vault-format auto` 2-field order guesses and large
    `reconcile_xp_level()` XP lifts, documented `--vault-format` (`xp_level`
    vs `level_xp`) in `docs/MIGRATION_AMXX.md` §7, and added unit tests in
    `tests/test_migrate_ez_profiles.py`.
  - **ROOKIE-01:** Updated `README.md` to configure bots via
    `addons/reze/configs/bots.local.json` (`target_total`) or RCON
    `reze_bot_quota` instead of setting `reze_bot_quota` in `server.cfg`.
  - **ROOKIE-02:** Updated `README.md` ES/PT/TR quick-start summaries to
    reference `--lang`, `-e REZE_LANG`, and upgrade-safe `core.local.json`,
    and updated `configs/users.ini.example` comments to point overrides to
    `core.local.json`.
  - **SYS-01:** Replaced `< 2 ms` JS hot-reload claims in `README.md`,
    `docs/NATIVE_ARCHITECTURE.md`, `docs/adr/0001-quickjs-ng-runtime.md`, and
    `docs/assets/banner.svg` with accurate fast-reload wording.
  - **TRYHARD-01:** Added non-destructive `node_overrides` and
    `feat_overrides` support for `rpg.local.json` (plus schema/docs/tests).
  - **DESIGN-02:** Completed the Sticker Drop reskin across the bundled `/rpg`
    web UI stylesheets while preserving CEF1-safe flat hex fallbacks.
- Resolved both SonarQube Cloud `docker:S5332` findings in
  `scripts/docker/Dockerfile` (`dev` and `cross` stages) by rewriting
  `deb.debian.org` and `security.debian.org` hostnames without literal
  `http://` scheme tokens, matching `ci-builder.Dockerfile`, and added a
  regression assertion in `tests/test_docker.py`.
- Eliminated the SonarQube shallow-clone SCM analysis warning by unshallowing
  Cloud Build clones in `cloudbuild.sonar.yaml` (`sonar-scan` step) before
  running `sonar-scanner`, with fallback to `_GIT_REPO_URL`, plus contract
  tests in `tests/test_sonarqube.py` and notes in `docs/SONARQUBE.md`.

## [3.0.0-beta.4] - 2026-12-19

### Fixed

- Fixed `docs/FIRST_SERVER.md` `bots.local.json` snippet to use top-level
  `{ "target_total": 15 }` (matching `configs/reze/bots.json`).
- Fixed `native/scripts/types/reze.d.ts` `TS1038` / `TS2403` errors by moving
  global `console` out of `declare module "reze"` into a compatible `interface
  Console` + `declare var console: Console;` declaration; added `"lib": ["ES2023"]`
  to `jsconfig.json`.
- Fixed Docker first-boot crash-loop on `server:beta` where
  `/opt/reze-seed/hlds/cstrike/addons/reze/configs/users.ini` was left
  `0600 root:root` after `configure-cstrike` ran in `production.Dockerfile`:
  added `chown -R reze:reze /opt/reze-seed` after `configure-cstrike`, added a
  UID-1000 readability assertion (`find /opt/reze-seed ! -readable`) to
  `cloudbuild.release.yaml`, and updated `production-entrypoint.sh` to replace
  Valve's stock `server.cfg` on fresh volumes (preserving any custom config
  mentioning `rcon_password` or `ReZE`) while printing how to inspect the
  generated `rcon_password` without logging its value.

### Changed

- Refreshed the `/rpg` skill-tree web UI with Sticker Drop navy/lime/cyan/pink
  header accents, inline SVG favicon (eliminating `/favicon.ico` 403s),
  expanded initial/reset SVG framing, WCAG AA muted text (`#a8987e`), keyboard
  `:focus` outlines, ARIA tab/button labels, `prefers-reduced-motion` support,
  and a non-overlapping mobile toolbar/legend reflow (all CEF1-safe and ES5).
- Differentiated starter zombie HP pools (`zm_fast` 14k, `zm_classic` 18k,
  `zm_heavy` 24k, `zm_mother` 26k, `zm_nemesis` 35k), scaled `Plague Lord`
  on-infect heal to `8%` max HP (min 150 HP), and boosted `Unholy Regen` to
  `+350 HP/s` (`caps.zombie_regen_max` raised to `500`).
- Added a localized first-human-spawn chat hint pointing players to `M` /
  `/ze`, `/rpg`, and `/help`.
- Routed remaining hardcoded English director and admin command broadcasts
  through `i18n.broadcastChat()` with pure 7-bit ASCII keys across all 6
  locales (`en`, `es`, `fr`, `pt`, `ro`, `tr`).
- Exported `BossInstance` and `MateriaCastContext` in
  `native/scripts/types/reze-sdk.d.ts` (wired into `BossAbilitySpec` and
  `MateriaTypeSpec`), updated `scripts/modder/testing.mjs` to prefer
  `module.registerHooks()` (avoiding Node 26 `DEP0205`), and recolored
  `README.md` badges to Sticker Drop (`#11152F`, `#C7FF38`, `#FF208B`,
  `#27CCE5`).
- Added `deploy/Caddyfile.example`, added `reze-healthcheck` to
  `deploy/compose.yaml`, documented `deploy/compose.yaml`, `deploy/reze.service`,
  and `deploy/Caddyfile.example` in `docs/OPERATIONS.md`, and set `WITH_YAPB=1`
  directly in `scripts/install.sh`.
- Improved onboarding, AMXX migration, and i18n polish:
  - `docs/FIRST_SERVER.md`: switched bot persistence to `bots.local.json`,
    ordered RCON setup before `reze_reload`, added multi-line `docker exec`
    commands, and documented `--lang` / `REZE_LANG` (`core.local.json`) plus
    `/lang`.
  - `configs/users.ini.example`: updated VIP example flag from `"e"` to
    `"t"`, clarified `cstrike/` vs repo-root `cp` paths, and documented
    AMXX-first precedence.
  - `configs/plugins-metamod-coexistence.ini`: added commented
    `reunion_mm_i386.so` / `revoice_mm_i386.so` load-order entries and
    clarified tarball guidance.
  - `docs/MIGRATION_AMXX.md` and `docs/ESCAPERS_ZONE_COMPAT.md`: added
    SFTP/tarball instructions (`migrate_ez_profiles.py` raw URL and `amxxpc`
    one-liner for `reze_ez_xvars.sma`), `reconcile_xp_level()` cumulative XP
    floor note, standardized `./scripts/fastdl.sh start`, and Pterodactyl
    single-port note.
  - `scripts/install.sh`, `scripts/install/cli.sh`,
    `scripts/install/config.sh`, `scripts/install/_config.py`,
    `scripts/install_assets.py`, and `scripts/docker/production-entrypoint.sh`:
    added `--lang <code>` / `REZE_LANG` (`en|es|pt|tr|ro|fr`) merging safely
    into `addons/reze/configs/core.local.json`, and expanded
    `print_summary()` with `connect`, `ufw`, `rcon_password` lookup, and
    `tmux`/`screen`/`systemd` hints.
  - `configs/reze/lang/*.json`: clarified `help_rpg_2` (SP for `/rpg` trees vs
    AP for `/shop`) across all 6 locales and replaced 60 `U+2014` em-dashes in
    `en.json` with ASCII `-` (enforced by `tests/test_i18n.py`).
- Updated `README.md` clone snippet to `--branch v3.0.0-beta.3` and aligned
  stale YaPB `4.8.1432` references in `README.md` and
  `docs/NATIVE_ARCHITECTURE.md` to `4.8.1439`.
- Bumped pinned YaPB from `4.8.1437` to `4.8.1439` (commit
  `405709f38268043955c8cba8e22348e10adb0274`, SHA-256
  `6d025bbeb5e714c17a92c8f8c4e088a8904da674a9e0a98acd82d977503f77ba`) after
  `4.8.1437` rotated off GitHub's mutable `continuous` tag, and seeded both the
  YaPB `4.8.1439` and AMX Mod X `1.10.0-git5488` GitLab Generic Package
  mirrors on project `89494150`.
- Migrated the canonical GitLab repository, container registry, and package
  references from `LoicCK/reze` to `reze-cs/reze` (preserving numeric GitLab
  project ID `89494150` and the read-only GitHub mirror `Loic-CK/reze`).

### Security

- Hardened day-2 operations and FastDL session loading:
  - `scripts/backup.sh`: excluded ephemeral runtime files
    (`addons/reze/data/fastdl/` and `addons/reze/data/discord_bot/{bot.pid,bot.sha256,bot.log*,heartbeat.json}`)
    while retaining `bot.secret.json`, and pinned `BACKUP_IMAGE` to the
    `debian:bookworm-slim@sha256:...` digest from `production.Dockerfile`.
  - `scripts/fastdl/fastdl_security.py` and `scripts/fastdl/fastdl_http.py`:
    moved `MAX_SESSION_FILE_BYTES` plus `islink` / `O_NOFOLLOW` enforcement
    into `_load_valid_session()` so both `/api/rpg/state` and `/api/rpg/action`
    reject symlinks and oversized session files.
  - `scripts/fastdl.sh`: deferred runtime dir/file creation into `cmd_start`
    and cleaned up orphaned daemons if `wait_healthy` fails.
- Hardened FastDL, Discord bot, installer, and reference Compose defaults:
  - `deploy/compose.yaml`: switched default image tag from `${REZE_TAG:-latest}`
    to `${REZE_TAG:-beta}` to match the active beta release channel.
  - `scripts/fastdl/fastdl_security.py` and `scripts/fastdl/fastdl_http.py`:
    replaced regex-only token redaction with `redact_request_line()` using
    `urllib.parse.urlsplit` + `parse_qsl(..., keep_blank_values=True)` so
    mixed-case, percent-encoded (`?%74=`, `?%74oken=`, `?T=`), double-encoded,
    and unparseable query strings never leak session tokens into access logs.
  - `scripts/discord_bot/commands.py`: made `/verify-panel` fail closed when
    `member.permissions` is missing or empty (`perms_val = int(perms_raw or 0)`).
  - `scripts/install/_assets.py`: rejected symlinks and disallowed extensions
    in `install_map_from_rar`, and failed closed when an explicit
    `REZE_ASSETS_SHA256` override mismatches instead of falling back to
    upstream mirrors.
  - `scripts/install/_ez_items.py`: rejected symlinks and disallowed file
    extensions in `_copy_asset_tree` and `install_ez_rebuild_headers`.
  - `scripts/install/_common.py`: enforced HTTPS on initial download URLs and
    redirects (rejecting scheme downgrades and non-HTTPS schemes via a custom
    `HTTPRedirectHandler`; loopback HTTP remains allowed only when the initial
    URL itself is loopback HTTP for local test fixtures).
  - `scripts/install/_provision.py`: validated `VERSION` against strict SemVer
    in `cmd_install_prebuilt_reze`.
- Hardened container build, dependency automation, installer mirror, and CI
  longevity:
  - Dockerfiles (`scripts/docker/Dockerfile`,
    `scripts/docker/ci-builder.Dockerfile`,
    `scripts/docker/production.Dockerfile`): removed mutable
    `curl.se/ca/cacert.pem` `ADD --checksum` pins (switching archived
    `bullseye-slim` APT rewrites to `http://archive.debian.org`), added
    `apt-get upgrade -y -qq --no-install-recommends` on `bookworm-slim` runtime
    stages, and moved `ARG REZE_TAG` / `org.opencontainers.image.version` into
    the volatile release layer of `production.Dockerfile` to restore BuildKit
    layer-cache reuse; updated `tests/test_docker.py`.
  - Renovate (`renovate.json`): added `ghcr.io/gitleaks/gitleaks` tracking,
    `bullseye-slim`/`bookworm-slim` distro pin guards, monthly schedule with PR
    caps (`prHourlyLimit: 1`, `prConcurrentLimit: 2`), grouped CI/container
    updates, and `dependencyDashboardApproval` for manual SDK/stack bumps;
    updated `tests/test_release_pipeline.py`.
  - Installer (`scripts/install_assets.py`, `scripts/install/_provision.py`,
    `scripts/install/_assets.py`, `scripts/install/_ez_items.py`,
    `scripts/install/cli.sh`): added fail-fast `download_file()` return-value
    checks with artifact/URL context, a 3-attempt SteamCMD manifest retry loop,
    AMX Mod X `1.10.0-git5488` GitLab Generic Package fallback mirrors with
    generalized `STACK_ARTIFACTS` fallback lookup, and mirror env var docs in
    `cli.sh --help`; added coverage in `tests/test_asset_mirror.py`.
  - Operations docs (`docs/GCP_CI.md`, `docs/RETENTION.md`,
    `docs/OPERATIONS.md`): added a 1-year `gitlab-ci-token` rotation runbook,
    Mend-hosted Renovate setup note, 60-day GitHub Actions cron pause note,
    quarterly GitLab Registry cleanup check, and YaPB/AMXX mirror verification
    and seeding snippets.
- Triaged the SonarQube baseline (`sonar-project.properties` multicriteria
  exclusions scoped to CLI/installer/docker modules — not `scripts/fastdl/**`
  or `scripts/discord_bot/**` handlers — and CEF1 CSS/JS fallbacks under
  `scripts/web/rpg*`) and resolved Phase 1 security/reliability findings:
  - `native/scripts/modules/profiles/auth.js`: removed the `Math.random()`
    fallback in `randomHex()` so CSPRNG failures fail closed.
  - `native/scripts/modules/admin/commands/core.js`: fixed the dead
    `reloadConfig()` error branch check and surfaced `cfg.getDiagnostics()`
    issues when present.
  - `native/scripts/addons/weapons.js`: removed unused extra argument in
    `openPrimaryMenu(id)` calls.
  - `scripts/discord_bot/ws_client.py`: pinned `ssl.TLSVersion.TLSv1_2` as the
    minimum TLS version for WSS connections.
  - `scripts/docker/production.Dockerfile`: kept immutable `/opt/reze` scripts,
    configs, entrypoint, and healthcheck owned by `root:root` rather than the
    runtime `reze` user.
  - `scripts/ci/package-smoke.sh`: replaced `test` conditionals with bash
    `[[ ... ]]` to match the rest of the script.
- Wired SonarQube Cloud coverage and Phase 2 hygiene fixes:
  - `scripts/docker/ci-builder.Dockerfile`: pre-baked `default-jre-headless` and
    `python3-coverage` into `ci-lint:bookworm`.
  - `scripts/run-coverage.sh`: upgraded Node coverage to LCOV
    (`build/coverage/lcov.info`) across `tests/*_test.mjs` using
    `--experimental-vm-modules` and added `--ci`/`--no-cpp`.
  - `cloudbuild.sonar.yaml` & `sonar-project.properties`: added parallel
    `run-coverage` step with fallback `apt-get` guards, wired
    `python-coverage.xml` and `lcov.info`, and excluded non-instrumented
    shell/Docker/CI paths from coverage metrics.
  - `docs/SONARQUBE.md`: documented coverage wiring, pre-baked CI dependencies,
    and `_SONAR_WAIT_GATE` transition criteria.
  - Python/JS/HTML P3 hygiene fixes (`check_agent_docs.py`,
    `check_js_modules.py`, `_dependencies.py`, `sync_roadmap_gitlab.py`,
    `_common.py` tightening extracted executable permissions to `0o755`,
    `rpg_tree.html`, `discord_bridge.js`, `banners.js`, `menu.js`).
- Resolved Phase 3 native C++20 SonarQube findings (restart `./start.sh` once
  to load the updated native plugin):
  - `native/src/bridge/nextclient.cpp`: sanitized logged `rawVersion` and
    `keyVersion` strings to prevent CR/LF/control-character log injection
    (`cppsecurity:S5145`).
  - `native/src/js_bindings/common.cpp`: replaced QuickJS `JSCFunctionType`
    union type-punning with a GCC 10-compatible `std::memcpy` helper
    (`cpp:S6232`).
  - `scripts/fastdl/fastdl_http.py`: removed RPG bridge `req_*.json` before
    sending HTTP `200`/`504` responses to eliminate the cleanup race under load.

### Added

- Added the pre-RC 32-slot multi-map stress soak scenario and baseline
  (`pre-rc-32slot-soak`):
  - Added `tests/reze_pre_rc_soak.scenario` exercising parallel
    `reze_mm_i386.so` + `amxmodx_mm_i386.so` (`reze_ez_amxx_i386.so` + bundled
    EZ extra items) + `yapb.so` up to 31 bots across `ze_jurassicpark4`,
    `ze_parkour_fabi`, and `ze_potc_fabi`, with combat/mayhem storms, live
    mid-round `reze_js_reload`, `reze_precache_status` 512-slot checks, and
    `tests/analyze_stress.py --fail-on-budget` profiling.
  - Updated `tests/run_server_test.sh` so `METAMOD_REPLACE` scenarios that
    explicitly load `amxmodx` still enforce `AMXX_ERROR_DELTA` and AMXX
    runtime error checks.
  - Documented the soak command and verified native `x86_64` telemetry and
    precache headroom baseline in `docs/OPERATIONS.md`.
- Expanded the zero-dependency Discord companion bot and HLDS bridge with live
  status, interactive report triage, opt-in notifications, profile/RPG lookups,
  scoped staff moderation, and `/setup` guild provisioning:
  - Added `native/scripts/addons/discord/server_state.js`
    (`addons/reze/data/discord_server_state.json` atomic live snapshot) and
    `native/scripts/addons/discord/bot_actions.js` (`server_status`,
    `profile_stats`, `leaderboard`, `rpg_info`, `mod_kick`, `mod_ban_hwid`,
    `mod_unban_hwid`, `mod_map`, `mod_announce`, `mod_lookup`, `role_sync`),
    wired via `native/scripts/addons/discord/link_inbox.js`,
    `native/scripts/addons/discord/link.js` (`roleFlags` dynamic VIP sync),
    `native/scripts/addons/discord/report.js` (`reportId`), and
    `native/scripts/addons/discord_bridge.js`.
  - Added `scripts/discord_bot/state.py`, `scripts/discord_bot/formatters.py`,
    `scripts/discord_bot/workers.py` (`StatusSyncWorker`, `OutboxWorker` with
    channel routing, repeat-offender tracking, population & subscriber pings),
    `scripts/discord_bot/setup_cmd.py` (Administrator-only `/setup auto`,
    `/setup channels`, `/setup status`, `/setup reset`),
    `scripts/discord_bot/handlers_community.py` (`/server`, `/status-panel`,
    `/notify`, `/stats`, `/leaderboard`, ephemeral `/rpg`, status panel buttons),
    and `scripts/discord_bot/handlers_staff.py` (`/mod` subcommands + report
    triage Claim/Kick/HWID-Ban/Dismiss buttons and modals), wired in
    `scripts/discord_bot/commands.py`, `scripts/discord_bot/bot.py`,
    `scripts/discord_bot/config.py`, `scripts/discord_bot/discord_api.py`, and
    `scripts/discord_bot/bridge.py`.
  - Added unit test suites `tests/discord_inbox_v2_test.mjs` and
    `tests/test_discord_bot_v2.py`, and updated `docs/OPERATIONS.md`.

- Added transparent YaPB seeding presets & bot-filtered server tracker parity
  (`transparent-bot-tracker-parity`):
  - Added `bots.seeding` (`preset`: `"transparent_dead_hour"` | `"human_triggered"`
    | `"off"`, `join_after_player`, `transparent_bot_tag`, `forbid_fake_ping`,
    `name_prefix`) to `configs/reze/bots.json`, `native/scripts/core/config_schemas.js`,
    and regenerated `configs/schemas/bots.schema.json`.
  - Updated `native/scripts/addons/bots/config.js` and
    `native/scripts/addons/bots/runtime.js` to enforce `yb_show_latency` (`1` by
    default, blocking `2` when `forbid_fake_ping` is `true`), `yb_show_avatars 0`,
    `yb_join_after_player`, and `yb_name_prefix`, honor seeding presets in
    `desiredQuota()`, and surface seeding/transparency fields in `reze_bot_status`.
  - Updated `scripts/install/_dependencies.py` (`patch_yapb_cfg`) to enforce
    `yb_show_latency "1"` and `yb_show_avatars "0"` in managed `yapb.cfg`.
  - Documented transparent YaPB seeding, `A2S_INFO` reporting, and `<=32`-slot
    monitor hygiene in `docs/OPERATIONS.md`, and added contract coverage in
    `tests/yapb_director_test.mjs`, `tests/test_yapb_director.py`, and
    `tests/test_installer.py`.
- Added the anti-grief `/report` telemetry bundle & `/linkdiscord` verified
  Free-VIP loop (`anti-grief-discord-loop`):
  - Added `retention.discord.events.player_report`, `retention.discord.report`,
    and `retention.discord.link` configuration + Draft-07 schema validation
    (`configs/reze/retention.json`, `native/scripts/core/config_schemas.js`,
    `configs/schemas/retention.schema.json`).
  - Implemented `native/scripts/addons/discord/report.js` with a bounded
    per-slot ring buffer of `trigger_activated`, `entity_breakable_damage`, and
    `entity_breakable_killed` events and `/report <player> <reason>` (plus
    `reze_report`), forwarding sanitized suspect `AuthID`, NextClient `hwid`,
    and timeline bundles to `scripts/fastdl/fastdl_webhooks.py`.
  - Implemented `native/scripts/addons/discord/link.js` and
    `native/scripts/addons/discord/link_inbox.js` with `/linkdiscord` one-time
    cryptographic codes (`addons/reze/data/discord_links_pending.json`), 1-to-1
    Discord ID reverse index (`addons/reze/data/discord_links_index.json`) with
    offline unlink/lookup support, atomic file-inbox RPC polling
    (`addons/reze/data/discord_links_inbox/`), `reze_discord_confirm_link`,
    `reze_discord_unlink`, `reze_discord_link_status`, persistent `discord`
    profile extension storage, and filtered `discord_linked` Free-VIP grants
    (`admin.filterSafeDynamicFlags`).
  - Added the zero-dependency Python 3 stdlib Discord companion bot
    (`scripts/discord_bot.py`, `scripts/discord_bot/`, `scripts/discord-bot.sh`,
    optional auto-start in `start.sh` and `scripts/docker/production.Dockerfile`)
    supporting `/link <code>`, `/unlink`, `/linkstatus`, `/verify-panel` button +
    modal flow, optional verified-role sync, and optional auto-unlink on guild
    leave without RCON or inbound ports.
  - Added 6-locale i18n keys under `discord.*` (`en`, `es`, `pt`, `tr`, `ro`,
    `fr`), exposed `sdk.discord` report/link helpers in `native/scripts/sdk/index.js`
    and `native/scripts/types/reze-sdk.d.ts`, documented the workflow in
    `docs/OPERATIONS.md`, and expanded `tests/discord_bridge_test.mjs`,
    `tests/discord_link_inbox_test.mjs`, `tests/test_discord_bridge.py`, and
    `tests/test_discord_bot.py`.

### Changed

- Hardened CI, release pipeline, Docker context, and installer parity:
  - Added a root `.dockerignore` excluding VCS, local runtime/SDK trees, build
    outputs (allowlisting `build/docker/reze-{native,assets}.tar.gz`), docs,
    tests, caches, and secret/local config files for repo-root image builds.
  - Added a Wave-1 `check-changelog` step and Wave-2 `native-abi-contract` gate
    (`REZE_REQUIRE_NATIVE_BINARIES=1 tests/test_ez_compat.py`) to
    `cloudbuild.release.yaml`, and gated `publish-server-image` on
    `upload-packages`, `native-abi-contract`, and `check-changelog`.
  - Updated `scripts/ci/release-gitlab.sh` with a shared `url_encode()` helper,
    the `check-changelog` subcommand, exact-package paginated Generic Package
    immutability checks, and updated usage/header comments.
  - Included `scripts/lib/paths.sh` in the `reze-ci-images` trigger
    (`scripts/gcp-ci-setup.sh`) and the SDK cache/stamp hash in both
    `scripts/ci/build-and-package.sh` and `scripts/docker/ci-builder.Dockerfile`,
    and added `scripts/discord_bot*` inputs to `NEEDS_NATIVE` in
    `scripts/ci/should-skip-branch-build.sh`.
  - Derived the installer User-Agent (`DEFAULT_USER_AGENT`) from root `VERSION`
    in `scripts/install/_common.py` and `scripts/install_assets.py`.
  - Enforced `0600` permissions on `users.ini` in `scripts/install/_config.py`
    and added `rsync -a --delete` with `scripts/deploy.sh` protect filters on
    `addons/reze/configs/` in `scripts/docker/production-entrypoint.sh`.
- Closed silent CI/test gaps, added MR Cloud Build trigger, and added repo
  governance and DX scaffolding:
  - Wired orphaned `tests/discord_link_inbox_test.mjs` and
    `tests/discord_inbox_v2_test.mjs` into `tests/test_discord_bridge.py` and
    `tests/test_discord_bot_v2.py`, added `REZE_REQUIRE_SDK_TESTS=1` gating in
    `tests/test_bot_vehicles.py`, added committed API-doc parity testing in
    `tests/test_generate_reze_api.py`, and expanded `CRASH_REGEX` in
    `tests/run_server_test.sh` with sanitizer patterns.
  - Extended `scripts/gitops-check.sh` with root `jsconfig.json`, YAML syntax
    validation (when PyYAML is installed), `generate_reze_api.py --check`,
    `generate_config_schemas.py --check`, and `scripts/check_agent_docs.py`
    (`AGENTS.md` / `.agents/skills/*/SKILL.md` links and frontmatter), and
    added `.githooks/commit-msg` enforcing Conventional Commits.
  - Added the 2nd-gen GitLab MR trigger `reze-ci-mr` in
    `scripts/gcp-ci-setup.sh`, added `_BASE_BRANCH` merge-base/compare
    docs-skip support in `scripts/ci/should-skip-branch-build.sh`, and added
    the `native-sdk-tests` step (`REZE_REQUIRE_SDK_TESTS=1`) to
    `cloudbuild.yaml`.
  - Added `SECURITY.md`, `CONTRIBUTING.md`, `SUPPORT.md`, `CODEOWNERS`,
    `.gitlab/merge_request_templates/default.md`, `.editorconfig`, and
    `justfile`.
- Added DataOps backup/restore, runtime observability, alerting, and runbooks:
  - Tracked live `edictCount` and `maxEdicts` in `native/src/bridge/`
    (`plugin_callbacks.cpp`, `plugin_host_state.cpp`, `plugin_internal.h`) and
    surfaced them in `reze_native_status`, `REZE_PERF_SUMMARY` (staying <=700 B
    via compact memory JSON), `reze.server.vmStats()`,
    `native/scripts/types/reze.d.ts`, `docs/reze-api.json`, and
    `docs/REZE_API.md`.
  - Added throttled `admin_alert` emission on `watchdogTrips` increments and
    `exceptionsCaught` bursts in `native/scripts/addons/discord_bridge.js`
    (covered in `tests/discord_bridge_test.mjs`).
  - Added atomic `0600` Discord bot heartbeat JSON and `dead_letter/`
    count/warnings in `scripts/discord_bot/{workers,bot}.py` and
    `scripts/discord-bot.sh status`, plus loopback-only Prometheus
    `GET /metrics`, snapshot-age-aware `GET /readyz`, and throttled
    `dead_letter/` warnings in `scripts/fastdl/{fastdl_http,fastdl_webhooks}.py`
    (covered in `tests/test_observability.py`).
  - Added stdlib A2S_INFO UDP + optional FastDL `/healthz` container probe
    (`scripts/docker/healthcheck.py`) wired into
    `scripts/docker/production.Dockerfile`, Docker health-status polling in
    `scripts/update-test-server.sh`, and atomic `scripts/backup.sh`
    (`backup`/`verify`/`restore`/`--keep`, covered in `tests/test_backup.py`).
  - Added operational runbooks under `docs/runbooks/` (`README.md`,
    `crash-loop.md`, `fastdl-outage.md`, `dead-letter-spike.md`,
    `logrotate-and-backup.md`), `docs/SCHEMA_MIGRATIONS.md`, and monitoring/SLO/
    backup/runbook links in `docs/OPERATIONS.md`.
- Added C++ sanitizer/CTest support, multi-language lint configs, perf
  baselines, FastDL chaos tests, and harness/watch-zone splits:
  - Added opt-in `REZE_SANITIZE`, `REZE_WERROR`, `REZE_EXTRA_WARNINGS`, and
    `REZE_BUILD_HOST_TESTS` (CTest) to `native/CMakeLists.txt`, replaced bare
    `assert()` with non-elidable `REZE_CHECK()` in
    `tests/ez_compat_host_test.cpp` and `tests/train_unblock_host_test.cpp`,
    and added `.clang-format` and `.clang-tidy`.
  - Added `pyproject.toml`, `.hadolint.yaml`, and `.yamllint.yml`, extended
    `scripts/check_js_modules.py --root` to cover `scripts/modder/` and
    `tests/**/*.mjs`, and wired advisory linter hooks plus `tests/lib/`
    coverage into `scripts/gitops-check.sh`.
  - Added shared `tests/lib/port_guard.sh`, incremental byte-offset
    `wait_for_pattern` and UBSan-scoped `CRASH_REGEX` in
    `tests/run_server_test.sh`, `--baseline` / `--write-baseline` /
    `--max-regression-pct` delta-regression support in `tests/analyze_stress/`,
    behavioral/scaling checks in `tests/test_performance_regressions.py`, and
    no-HLDS fault-injection tests in `tests/test_fastdl_chaos.py`.
  - Extracted shared `tests/_helpers.py` (`m32_supported`, `run_node_mjs`) and
    split `tests/test_installer.py` (994L), `tests/test_rpg_web_ui.py` (943L),
    and `native/scripts/tests/standalone_selftest/bosses.js` (869L) into
    cohesive modules under 415 lines each with exact test parity.
- Added supply-chain provenance, reproducible builds, structured logging, crash
  diagnostics, fuzzing harnesses, nightly E2E tooling, ADRs, and devcontainer:
  - Added `renovate.json`, digest-pinned Syft CycloneDX SBOM generation in
    `cloudbuild.release.yaml`, deterministic `SOURCE_DATE_EPOCH` `tar`/`gzip -n`
    packaging in `scripts/ci/build-and-package.sh`, opt-in `ccache` in
    `scripts/build-native.sh`, hardened `deploy/compose.yaml` and
    `deploy/reze.service`, and `docs/RETENTION.md`.
  - Added `-ffile-prefix-map` in `native/CMakeLists.txt` (stripping checkout
    paths from both `.so` binaries), opt-in `REZE_LOG_FORMAT=json` and
    `REZE_LOG_LEVEL` filtering in `native/src/js/state.cpp`, and an
    async-signal-safe crash-context dumper (`native/src/bridge/crash_handler.{h,cpp}`,
    opt-out via `REZE_CRASH_HANDLER=0`) wired into `Meta_Attach`/`Meta_Detach`.
  - Added dual-mode libFuzzer/standalone harnesses under `tests/fuzz/`
    (`mini_json`, `bsp_entity_parser`, `stripper`, `nextclient_crypto`),
    `scripts/run-nightly-e2e.sh` (all 10 scenarios, quarantine, JUnit XML on
    isolated port `27099`), `scripts/run-coverage.sh`,
    `.github/workflows/nightly-e2e.yml` (SHA-pinned actions),
    `tests/test_fuzz_and_nightly.py`, and `tests/fuzz/` syntax checking in
    `scripts/gitops-check.sh`.
  - Added `docs/adr/` (`README.md` and ADRs 0001–0004),
    `.devcontainer/devcontainer.json`, crash/logging symbolication steps in
    `docs/runbooks/crash-loop.md`, and cross-links in `docs/GITOPS.md`.
- Cleaned up deprecated tooling syntax and duplicated helpers across Ops
  scripts:
  - Updated `.gitleaks.toml` to `[[allowlists]]`, switched
    `.githooks/pre-commit` to prefer `gitleaks git --staged` (falling back to
    `protect --staged` on older v8.x), and dropped deprecated `"baseUrl": "."`
    with `./`-prefixed paths in `jsconfig.json` (`tsc --noEmit` exits 0).
  - Extracted shared `scripts/lib/ipc_stats.py` (`count_regular_files`,
    `count_dead_letter_files`) reused by `scripts/discord_bot/workers.py`,
    `scripts/fastdl/{fastdl_http,fastdl_webhooks}.py`, and
    `scripts/discord-bot.sh`; promoted `normalize_urls()` in
    `scripts/install/_common.py` for reuse by `scripts/install_assets.py`.
  - Added `extract-changelog` to `scripts/ci/release-gitlab.sh` and reused it
    in `.github/workflows/mirror-release.yml` (fixing empty `.sha256` sidecar
    error reporting), and added `--exclude="/custom/**"` alongside `protect` on
    `scripts/` in `scripts/docker/production-entrypoint.sh`.
- Added opt-in **SonarQube Cloud** scaffolding (keeping `cloudbuild.yaml`
  secretless for external MRs):
  - Added `sonar-project.properties`, secret-isolated `cloudbuild.sonar.yaml`
    (digest-pinned `sonarsource/sonar-scanner-cli:12.5.0.4351_8.5.0`),
    `-DCMAKE_EXPORT_COMPILE_COMMANDS=ON` in `scripts/build-native.sh`, optional
    `--enable-sonar` / `--sonar-org` / `--sonar-project-key` /
    `--sonar-token-file` flags in `scripts/gcp-ci-setup.sh`, Renovate tracking
    in `renovate.json`, `docs/SONARQUBE.md`, and `tests/test_sonarqube.py`.

### Security

- Upgraded container runtime images off EOL Debian 11 (`bullseye`) and
  hardened CI/release supply-chain checks:
  - Migrated `scripts/docker/production.Dockerfile` and
    `scripts/docker/Dockerfile` (`server-base` / `server-amd64`) to
    digest-pinned `debian:bookworm-slim` (removing `archive.debian.org` and
    `Acquire::Check-Valid-Until=false`), while keeping `node`/`dev`/`cross` and
    `ci-native` on `bullseye-slim` to preserve the `GLIBC <= 2.31` compile
    baseline.
  - Pinned `@sha256:` base digests and the `cacert.pem` checksum in
    `scripts/docker/ci-builder.Dockerfile`, and added `python3-yaml` to
    `ci-lint` so Cloud Build executes YAML validation.
  - Pinned `actions/checkout` by full commit SHA (`v4.4.0`), verified the
    `.tar.gz.sha256` sidecar against the tarball, and made missing/empty
    `CHANGELOG.md` sections fail closed in
    `.github/workflows/mirror-release.yml`.
  - Added digest-pinned pre-push container boot smoke testing and Trivy
    (`CRITICAL,HIGH`, fixable) scanning to `cloudbuild.release.yaml`, a
    secretless Wave-1 `gitleaks` step to `cloudbuild.yaml`, optional staged
    `gitleaks` scanning to `.githooks/pre-commit`, and a minimal
    `.gitleaks.toml`.
  - Added SHA-256-enforced multi-URL fallback download support in
    `scripts/install/_common.py` and YaPB GitLab Generic Packages mirror
    fallback (`REZE_YAPB_MIRROR_URL`) in `scripts/install_assets.py`
    (documented in `docs/OPERATIONS.md`), covered by
    `tests/test_asset_mirror.py`.

### Fixed

- Fixed GoldSrc `ShowMenu` client crashes caused by menus exceeding the
  512-byte client buffer:
  - Enforced a hard total-body byte cap under 512 bytes in `SendMenuPage`
    (`native/src/bridge/regame_support.cpp`, `regame_internal.h`,
    `regame_lifecycle.cpp`), dynamically shrinking page size or safely
    truncating UTF-8 lines while preserving pagination navigation and avoiding
    duplicate `\w` color prefixes.
  - Compacted Extra Items labels and removed redundant leading `\w` prefixes in
    `native/scripts/modules/shop/menus.js`, covered by
    `tests/test_shop_menu_limits.py`.
- Fixed escape-vehicle bot combat suppression and cabin blocking on moving
  `func_tracktrain` / `func_train` vehicles (such as `ze_jurassicpark4`):
  - Updated `native/scripts/addons/bots/vehicles.js` and
    `native/scripts/addons/bots/vehicle_staging.js` so `onDeck` bots target and
    fire at visible zombies without constantly jostling toward a fixed
    `seatWorld` goal once settled.
  - Updated `native/src/bridge/train_unblock.cpp` to nudge blocked `onTrain`
    players horizontally inward while preserving `FL_ONGROUND` / `groundentity`
    on the deck, covered by `tests/test_bot_vehicles.py`,
    `tests/train_unblock_host_test.cpp`, and
    `tests/yapb_vehicle_boarding_test.mjs`.
- Fixed bot navigation hazards on `ze_potc_fabi` and `ze_parkour_fabi`:
  - Added `buildDefensiveTrapMap()` in
    `native/scripts/addons/bots/breakable_barrier.js` and guarded
    `onBreakableDamage()` in `native/scripts/addons/bots/hazards.js` so human
    bots do not prematurely break defensive trap pillars linked to crushing or
    blocking doors.
  - Added dynamic closed `func_door` / `func_door_rotating` blockage
    reconciliation and `DETOUR` routing (with crouch-tunnel `FL_DUCKING`
    handling) in `native/scripts/addons/bots/bridge_detour.js` and
    `native/scripts/addons/bots/navigation.js`.
  - Tightened narrow-beam probing, braking, and ledge-overshoot damping in
    `native/scripts/addons/bots/narrow_beam.js`, added
    `configs/reze/maps/ze_parkour_fabi.json` (`human_speed_multiplier: 1.0`),
    and added tests in `tests/test_bot_map_hazards.py` and
    `tests/yapb_map_hazards_test.mjs`.
- Fixed FastDL default port `8080` startup collisions in `scripts/fastdl.sh` and
  `start.sh` by auto-falling back to a free port when the default port is
  occupied and propagating the selected FastDL URL, covered by
  `tests/test_fastdl_port_fallback.py`.
- Fixed live `reze_js_reload` aborting with
  `TypeError: entity removal is not permitted during reload preparation` on maps
  with dynamic escape zones (such as `ze_potc_fabi`) by skipping
  `rebuildEscapeZones()` inside `initDirector()` in
  `native/scripts/modules/director.js` while preserving rebuilds on
  `map_start` and `cfg.onReload()`, covered by
  `tests/test_js_lifecycle_contract.py`.
- Fixed a race condition in `tests/reze_native_multimap.scenario` and
  `tests/reze_native_hot_reload.scenario` by waiting for bots to enter the game
  before querying `reze_bot_status`.
- Fixed Discord bridge `map_start` events across map transitions and duplicate
  webhook deliveries:
  - Cleared `gameTime` cooldown stamps on `map_end` in
    `native/scripts/addons/discord_bridge.js` so subsequent map changes
    starting at `gameTime = 1.0` are never falsely throttled.
  - Added atomic `.inflight.*` outbox file claiming in
    `scripts/fastdl/fastdl_webhooks.py` and stopped any running stale PID on
    port changes in `scripts/fastdl.sh` so concurrent or restarted FastDL
    workers never post duplicate Discord embeds.

### Documentation

- Redesigned `docs/assets/banner.svg` to match the `reze-website` Neon Overdrive
  (Sticker Drop) visual identity with the diagonal Acid-Lime halftone slash,
  `REZE 1.6` hollow backdrop, Escaper mascot, and bottom feature ticker.
- Added a binary & release rollback runbook in `docs/OPERATIONS.md`,
  Apple Silicon & placeholder replacement tips in `docs/FIRST_SERVER.md`
  and `docs/GCP_CI.md`, and an in-game studio to per-map JSON workflow note
  in `docs/MODDING_GUIDE.md`.
- Aligned operational docs and script usage with current runtime behavior:
  updated YaPB version/checksum (`4.8.1437`) in `docs/OPERATIONS.md`, added
  container hardening flags to `docs/FIRST_SERVER.md`, updated `origin` URL and
  `native/ez_compat/**` pre-commit trigger notes in `docs/GITOPS.md`, and
  refreshed `scripts/gitops-check.sh` usage text (`roadmap/`).
- Documented `reze-ci-mr`, `BASE_BRANCH`/shallow-clone docs-skip behavior,
  rapid-push cancellation options, and Cloud Build / Cloudflare Workers FinOps
  quota monitoring in `docs/GCP_CI.md`.

## [3.0.0-beta.3] - 2026-12-17

### Added

- Added the zero-wipe Escapers-Zone & Rebuild 1.3 profile importer
  (`zero-wipe-ez-importer`):
  - Implemented `scripts/migrate_ez_profiles.py` using pure Python 3 stdlib
    to import AMXX nVault v2 (`.vault`), SQLite (`.db` / `.sqlite3`), MySQL
    dump (`.sql`), and CSV (`.csv`) player progression stores into Schema v1
    ReZE profiles and `_index.json` with SteamID/ReUnion normalization and
    XP/level consistency checks.
  - Added `--dry-run`, `--coins-scale`, `--core-config`, `--table` / `--col-*`
    overrides, `--strategy {skip,max,overwrite}`, `--json-report`, and
    automatic pre-write `profiles_backups/pre_migrate_*/` snapshots.
  - Documented zero-wipe nVault, SQLite, MySQL dump, and CSV migration workflows
    in `docs/MIGRATION_AMXX.md` and added fixture + Node.js ReZE profile-loader
    contract tests in `tests/test_migrate_ez_profiles.py`.
- Added the multi-language JSON i18n core, 6 locale catalogs (`en`, `es`, `pt`,
  `tr`, `ro`, `fr`), and the `/lang` selector (`i18n-core`):
  - Added `i18n` configuration (`default_lang`, `allow_player_override`,
    `enabled_langs`) to `configs/reze/core.json` and regenerated JSON schemas
    (`configs/schemas/core.schema.json`, `configs/schemas/map.schema.json`).
  - Implemented `native/scripts/core/i18n.js` with `t(playerOrLang, key, vars)`,
    `broadcastChat(key, vars)`, deterministic fallback
    (`player.lang` -> `core.i18n.default_lang` -> `"en"` -> `key`),
    `FORBIDDEN_KEYS` prototype-pollution guards, `reze_reload` hot-reload,
    profile persistence (`profile.lang`), and interactive `/lang [code]` menu.
  - Authored complete GoldSrc-safe locale dictionaries under
    `configs/reze/lang/{en,es,pt,tr,ro,fr}.json` (652 keys per language) and
    migrated player-facing, gameplay, admin, and 3D zone editor menus and
    messages across core countdowns, HUD, director, shop (including built-in
    item names/descriptions), classes, weapons, skins, leader, RPG, economy,
    profiles, items/grenades, rounds, radar/pings, NextClient, retention
    (quests, Happy Hour, `/vipstatus`), mapvote, bosses, lasers, materia,
    escalation, `/zeadmin`, and zone editor while preserving exact English
    output for `lang === "en"`.
  - Exposed `sdk.i18n` in `native/scripts/sdk/index.js` and
    `native/scripts/types/reze-sdk.d.ts`, added a concise ES/PT/TR Quick Start
    summary to `README.md`, and added locale parity + runtime tests
    (`tests/test_i18n.py`, `tests/i18n_test.mjs`).
- Added zero-domain IP-locked HTTP mode for the PoE RPG Skill Tree WebUI
  (`rpg.web.allow_http_ip`, enabled by default in `configs/reze/rpg.json`) so
  bare-IPv4 and LAN servers open `/rpg` in the MOTD out of the box without
  requiring a domain name or HTTPS reverse proxy:
  - `scripts/fastdl/fastdl_server.py` auto-publishes `http://<lan-ip>:<port>`
    when `allow_http_ip` is enabled and no HTTPS reverse proxy is configured.
  - `scripts/fastdl/fastdl_http.py` and `native/scripts/addons/rpg/web.js`
    bind every plain-HTTP RPG session token to the player's connected IP
    (`403 ip_mismatch` on mismatch) and continue blocking cleartext account
    `register`/`login` requests over non-loopback HTTP (`426`).
- Completed NextClient cryptographic RSA-2048 verification, HWID tracking,
  verified Free-VIP grants, and persistent HWID bans (`nextclient-rsa-hwid`):
  - Added pure C++20 RSA-2048 handshake challenge-response and RSASSA-PKCS1-v1_5
    HWID recovery (`native/src/bridge/nextclient_crypto.{h,cpp}`, shared
    `native/src/crypto_sha256.h`) with official `rsa-1`..`rsa-6` public keys
    embedded (plus optional `addons/reze/configs/nextclient_pkeys/` reload) and
    zero external crypto library dependencies.
  - Wired `c2s::kVerificationResponse` and `c2s::kHardwareId`, `SV_SendServerinfo`
    `SERVER_HELLO` + `VERIFICATION_PAYLOAD` delivery, `player.nextClient.hwid`,
    and the `nextclient_hwid` JS event while keeping userinfo `ncl_ver` fallback
    strictly `verified: false`.
  - Added `verified_free_vip_flags` (default `"t"`, filtered through
    `admin.filterSafeDynamicFlags`) and `hwid_bans_enabled` to
    `configs/reze/nextclient.json` and `configs/schemas/nextclient.schema.json`.
  - Added persistent HWID ban storage (`addons/reze/data/hwid_bans.json` via
    `writeFileAtomic`), automatic kick enforcement on connect/HWID receipt, and
    admin commands `reze_ban_hwid`, `reze_unban_hwid`, and `reze_list_hwid_bans`
    (`native/scripts/addons/nextclient/hwid_bans.js`).
- Hardened the baseline `server.cfg` template and installer generator
  (`configs/server.cfg.example`, `scripts/install/_config.py`) with
  `sv_filterban 1` and ReUnion/ReVoice Opus ↔ Speex voice transcoding guidance,
  enforced by `tests/test_server_cfg_parity.py`.
- Documented **Production Hardening (2026)** in `docs/OPERATIONS.md`
  (ReUnion + ReVoice bidirectional voice verification, always-on L3/L4/L7 A2S
  GoldSrc DDoS scrubbing, and static IPv4 stability) and positioned `README.md`
  and `docs/MIGRATION_AMXX.md` around MIT open-source succession for EOL Zombie
  Escape Rebuild v1.3 with built-in retention features (`ops-eol-positioning`).
- Added read-only GitHub mirror automation (`.github/workflows/mirror-release.yml`
  and `.github/PULL_REQUEST_TEMPLATE.md`) so `v*` tags push-mirrored from
  GitLab automatically verify `SHA256SUMS.txt` from GitLab Generic Packages and
  publish matching GitHub Releases with zero external secrets.
- Added the Git-tracked AI-native roadmap system: schema-validated
  `roadmap/roadmap.json` (`roadmap/roadmap.schema.json`), Just-in-Time AI
  execution specs under `roadmap/specs/` for `v3.0.0-beta.3`
  (`ops-eol-positioning`, `nextclient-rsa-hwid`, `i18n-core`,
  `zero-wipe-ez-importer`), deterministic `docs/ROADMAP.md` generation and
  `--next` item selector (`scripts/generate_roadmap.py`), the `reze-roadmap`
  agent skill (`.agents/skills/reze-roadmap/SKILL.md`), one-way idempotent
  GitLab Milestone/Label/Issue sync (`scripts/sync_roadmap_gitlab.py` via
  `glab`, scoped strictly to `managed::roadmap`), community
  `.gitlab/issue_templates/` (`bug_report`, `feature_request`,
  `migration_help`), pre-commit & `gitops-check.sh` parity gates, and unit
  tests (`tests/test_roadmap.py`).

### Changed

- Aligned the modder contract surface with the runtime: corrected the
  `docs/MODDING_COOKBOOK.md` recipes (string `team` values, real
  `precacheModel`/`beamPoints` signatures, writable `maxSpeed`/`gravity`
  player properties, the `infect_pre` `firstZm` payload, and object-form Vec3
  knockback), matched `native/scripts/types/reze-sdk.d.ts` signatures and event
  payloads to the runtime (`CoreEventMap`, `core`, `classes`, `combat`,
  `director`, `economy`, `hud`, `materia`, and shop `adminFlags`), and extended
  the offline modder harness (`scripts/modder/mock_reze.mjs`, `testing.mjs`,
  `loader.mjs`, `templates.py`) with the native `cvar` namespace, `storage`
  `get`/`set`/`del` aliases, `server.writeFileAtomic`/`deleteFile`/`sha256`/
  `randomHex`/`log`, object-based Vec3 values, native-ordered `hud`/`dhud`
  arguments, and a `js_host.cpp`-style `prepare_reload`/`before_reload`/
  `after_reload` lifecycle carrying the numeric reload count.
- Extended config schema generation to all nine domains
  (`scripts/generate_config_schemas.py` now also emits `precache`, `stripper`,
  `retention`, and `nextclient` schemas under `configs/schemas/`), added the
  matching `configs/reze/core.json` schema keys (`map_profiler.enabled`,
  `weapons.one_equip_per_round`, `director.afk.ignore_bots`/`warn_seconds`/
  `action` enum, `director.triggers.announce_triggers`, and the
  `infection.first_zombie_spawn_mode` enum), and hardened `scripts/reze_mod.py`
  (enforcing `pattern`/`exclusiveMinimum`/`minItems`/`maxItems` in schema
  validation, validating `configs/reze/maps/**` overlays against
  `map.schema.json`, closing syntax-check file descriptors, correcting the
  timer-cleanup hint, and clamping the watch interval).
- Surfaced native-vs-declaration member drift in the generated API reference
  (`scripts/reze_api_manifest.py` and `scripts/generate_reze_api.py` now report
  per-namespace and per-handle method/property drift and mutability drift in
  `sourceGaps` and `REZE_API.md`), and fixed the C++ binding-body slice offsets
  in `scripts/reze_api_parser.py`.

### Removed

- Removed automatic zombie respawn completely (`core.zombie_respawn` config
  section including `enabled`, `delay`, and `infect_dead_humans`, per-mode
  `allowRespawn`, and `core.isModeRespawnAllowed`). Dead zombies and humans
  no longer auto-respawn as zombies during active rounds, and eliminating,
  humanizing, spectating, or disconnecting the last alive zombie immediately
  ends the round with `WinReason.HUMANS_ELIMINATED_ZM` (preserving warmup human
  respawn, explicit `core.respawn()`, `director.late_join`, and the
  `x_bRespawnAsZombie` ABI field synced as `0`).

### Security

- Hardened the QuickJS scripting boundary: stricter validation of values
  crossing the JS↔C++ boundary, JS value refcount leak fixes on binding error
  paths, NUL-safe string handling, and symlink checks on file-access paths,
  closing script-driven memory-corruption and sandbox-escape vectors.
- Fixed bridge string use-after-free hazards, restored full RELRO on the
  native plugin, and added UserMsg registration checks plus correct player
  hide masks in network callbacks.
- Disabled the bundled default `users.ini` admin entries and hardened profile
  login and token issuance so stale default credentials cannot authenticate.
- Hardened the FastDL HTTP and webhook security layers: stricter
  X-Forwarded-For and scheme parsing, per-IP rate limits, webhook SSRF
  protection, and tighter reverse-proxy trust decisions.
- Rotated RPG web UI session tokens on regeneration so previously leaked
  tokens cannot be reused.
- Consolidated prototype-pollution defenses into a single `FORBIDDEN_KEYS`
  set in `native/scripts/core/utils.js` (config merge/validation, plugin
  contexts, Discord/NextClient/Stripper/Retention addons, and profile
  schema/extensions all import it now), and made the plugin-context
  `cloneSimple` skip `__proto__`/`constructor`/`prototype` keys.

### Fixed

- Fixed `reze::engine::ServerCommand` (`reze.server.command()`) in
  `native/src/bridge/engine_server_player.cpp` to ensure a trailing `\n` so
  GoldSrc/ReHLDS `ValidStuffText` accepts plugin-issued server commands such
  as `reze_ban_hwid` kicks and `sv_restartround` instead of rejecting them
  with `Error, bad server command`.
- Updated the installer’s pinned YaPB package to the currently published
  `4.8.1437` Linux archive and fail explicitly if the required release asset is
  unavailable instead of proceeding to extract a missing file.
- Fixed client `ShowMenu` keys staying latched after a menu closed, which
  swallowed slot keys 1-5 and blocked weapon switching (`lastinv` still
  worked): the bridge now sends a real client menu close (`ClosePlayerMenu`,
  plus `m_iMenu = Menu_OFF`) on menu timeout, after a menu choice with no
  replacement menu, on round restart, on player kill, and before MOTD, and
  `weapons.js` dismisses any open `/guns` menu and cancels pending spawn menu
  timers when a human is infected (`tests/test_menu_lifecycle.py`).
- Fixed four live-HLDS scenario regressions: restored the laser beam travel
  `speed` in `launchBeam` (lasers addon Batch-7 refactor dropped the binding,
  throwing `ReferenceError: speed is not defined` on every beam); stopped
  `round_start` from wiping custom grenade loadouts by clearing
  `playerGrenades` on `round_start_pre` instead (GoldSrc fires
  `player_spawn_post` before `round_start`, so addon napalm/frost binds were
  erased immediately after spawning); restored `losInfo`'s planned-sample
  reporting for blocked traces so early hull hits (e.g. downward floor
  traces) no longer report `samples=1`; and fixed `writeFileAtomic` always
  failing on first write — the hardened `.bak` symlink guard truth-tested the
  error code, which libstdc++ sets to ENOENT when the backup does not exist
  yet — and scoped the `ResolveSafeWritePath` symlink walk to components
  below `dataRoot` so deployment roots that are legitimately symlinked
  (externalised Docker state trees) are not rejected.
- Hardened the release pipeline, packaging, Docker upgrades, and ops tooling:
  the production image upgrade path now syncs tracked ReZE configs while
  protecting only user-local files (`users.ini`, `*.local.json`,
  `maps/*.local.json`, `custom/`) and reconciles `addons/reze/scripts/` with
  `rsync --delete` so stale JS modules cannot linger across upgrades;
  `scripts/ci/release-gitlab.sh` refuses to render release notes or upload
  Generic Packages without a non-empty CHANGELOG.md section for the tag or an
  existing `reze-native` package version, and verifies the assets bundle
  against the digest pinned in `scripts/install_assets.py` instead of a
  registry-fetched `.sha256`; `.githooks/pre-push` rejects deletion or
  replacement of published SemVer release tags; `scripts/ci/build-and-package.sh`
  and `scripts/ci/package-smoke.sh` now glibc-check and ship the
  `reze_ez_amxx_i386.so` AMXX compat module (plus `configs/amxx/reze_ez_xvars.sma`)
  in the release bundle, `scripts/install/_provision.py` stages it for prebuilt
  installs, `scripts/mac-dev.sh` imports it from cross-builds, and
  `.githooks/pre-commit` triggers the C++20 build check for `native/ez_compat/`
  too; `scripts/ci/should-skip-branch-build.sh` supports `PREV_SHA`/`BEFORE_SHA`
  base ranges and fails open on shallow clones whose single-commit diff cannot
  prove a single-commit push; `scripts/ci/trigger-website-sync.sh` passes the
  Cloudflare hook URL to curl via a stdin config (never argv);
  `scripts/update-test-server.sh` runs test containers with `--init`,
  `--cap-drop ALL`, and `no-new-privileges`, rejects option-like `--image`/`--tag`
  values and host-network replacement; `scripts/lib/paths.sh` treats an explicit
  `REZE_HLDS_ROOT`/`REZE_SDK_ROOT` as authoritative without checkout fallback;
  `scripts/install/_config.py` validates `--public-ip`/`--fastdl-port` and writes
  `sv_allowupload 0` (matching `configs/server.cfg.example`, now at parity);
  and `scripts/fastdl.sh` guards empty-array expansion for Bash < 4.4 and falls
  back to `ps` for the PID-recycling check when `/proc` is unreadable.
- Added map-agnostic narrow-beam and surf-pipe precision walking
  (`native/scripts/addons/bots/narrow_beam.js`, wired via
  `native/scripts/addons/bots/navigation.js` and `hazards.js`) so bots align
  on solid ledges before stepping onto narrow walkable crowns flanked by surf
  bevels (`planeNormal.z < 0.72`) or drops and PD-center down the beam, and
  eliminated start-area turnaround and boarded-ladder loops by restricting
  `botNode >= 0` ladder recovery to nearby (`<= 950u`), unblocked
  (`isLadderBlockedByBreakable`) ladders under real path failure, requiring
  approach-distance reduction to refresh `CLIMB` progress, suppressing backward
  overhead-plank snaps, and restricting overhead proximity sweeps to
  horizontal slabs in `native/scripts/addons/bots/breakable_barrier.js`.
- Added map-agnostic blocking-breakable barrier detection and destruction
  (`native/scripts/addons/bots/breakable_barrier.js`), distinguishing
  overhead/passage ceiling planks from walkable breakable bridges across
  `hazards.js` and `bridge_detour.js`, suppressing false-positive pit-ladder
  `CLIMB` hijacks onto already-reachable distant ladders in `navigation.js`,
  and allowing close-range (`<= 96u`) knife melee in `Hook_PM_Move`
  (`native/src/bridge/regame_hooks.cpp`) when bots break blocking barriers.
- Made the FastDL HTTP sidecar (`scripts/fastdl.sh`,
  `scripts/fastdl/fastdl_cli.py`, `scripts/fastdl/fastdl_server.py`,
  `scripts/fastdl/fastdl_http.py`, `scripts/fastdl/fastdl_security.py`)
  accessible from any computer by default (`FASTDL_BIND=0.0.0.0`) while keeping
  `/rpg` and `/api/rpg/*` restricted to loopback or a trusted HTTPS reverse
  proxy, normalizing IPv4-mapped IPv6 peers, bounding FastDL path length/depth,
  and enforcing a per-IP concurrent connection cap (`FASTDL_MAX_CONNECTIONS_PER_IP=8`);
  fixed `start.sh` `resolve_fastdl_url` (`FASTDL_PUBLIC_URL` double-slash and
  `web_base_url.txt` shadowing) and `server.cfg` override warnings, and stopped
  freezing a transient LAN IP in `scripts/install/_config.py` and
  `configs/server.cfg.example`.
- Updated `MM_AddToFullPack_Post` (`native/src/bridge/plugin_callbacks.cpp`) to
  network `SOLID_NOT` for semiclipped teammates via the shared
  `ShouldSemiclipPlayers` predicate (`native/src/bridge/plugin_host_state.cpp`)
  matching `Hook_SV_AllowPhysent`, eliminating client-side prediction slowdown
  and bump/knockback when walking through teammates.
- Hardened escape vehicles, water navigation, helipad defense, and zombie
  route pursuit across four bot/native behaviors:
  - Added `MM_Blocked` anti-block unblocking in
    `native/src/bridge/plugin_callbacks.cpp` for zero-damage
    `func_tracktrain`/`func_train` vehicles so colliding bots cannot stall
    `rescate_jp` or other escape vehicles in mid-air.
  - Added water-exit recovery (`native/scripts/addons/bots/water_recovery.js`,
    `FL_INWATER`, and surface swim boost in `Hook_PM_Move`) that rejects sheer
    walkway edges and routes bots in water back to climbable shore/crate
    ramps.
  - Extracted `native/scripts/addons/bots/vehicle_staging.js` with
    vehicle-footprint-clear lateral helipad staging spots (`STAGE` mode) so
    human bots hold the pad and shoot visible zombies instead of chasing into
    water or standing under landing hulls.
  - Added unreachable-perch filtering and anti-stare `BYPASS` steering in
    `native/scripts/addons/bots/tactics.js` so zombie bots continue along the
    map route toward reachable humans instead of stalling under inaccessible
    spots.
- Prevented YaPB human bots from entering `BOARD` mode for unactivated escape
  vehicles parked at their initial `path_track` (`waypoints[0]`), vehicles
  behind closed doors or solid walls (`traceLine` occlusion check), or
  in-transit vehicles still more than 1,200 units away from an active
  `stagingWait` landing pad (`native/scripts/addons/bots/vehicles.js`,
  `tests/yapb_vehicle_boarding_test.mjs`). Resolves bots stalling on the upper
  `puente_kk` balcony in front of closed `puerta_jp2` on `ze_jurassicpark4`
  instead of dropping down to the escape point.
- Prevented the `ACTIVE` game-state soft-lock, fixed map slot resets on level
  changes, and fixed cascading config/plugin loader bugs.
- Fixed LAN economy hooks, shop VIP gating, profile lookup, and admin menu
  guards; fixed class exit/assist/godmode/director bugs, and classes and
  semiclip state are now restored on plugin reload.
- Fixed boss-encounter issues: escape HUD crash, laser sweep crouch
  detection, corridor patrol routing, stalker FSM math, and gauntlet
  objective clearing.
- Hardened native subsystems (boss motor, laser engine, world UI, NextClient
  bridge, JS storage, and the BSP entity parser); the parser now folds
  `spawnflags` through 64-bit arithmetic so `SF_DOOR_ACTUALLY_WATER`
  (`1 << 31`) no longer saturates on 32-bit builds.
- Improved bot performance: removed per-hit navigation scans, cached vehicle
  probes, split the BSP cache, and cleaned up reload overrides.
- Wired NextClient materia events and fixed custom weapon/grenade/materia
  bugs; hardened Discord markdown rendering, mapvote timers and tie
  handling, escalation rounds, radar pings, and the Escapers-Zone compat
  bridge.
- Scoped RPG bonuses by team and fixed RPG/leaderboard/retention map reset
  and caching issues.
- Hardened the test/CI loop: stronger scenario runners, stress analysis that
  fails on empty logs, a fixed SDK `.d.ts` contract check, and CI gating of
  the native ABI unit tests.
- Closed remaining AGENTS.md §6 code-hygiene gaps (oversized modules split,
  duplicated helpers consolidated) and reconciled leftover documentation with
  the runtime.
- Added offline host unit tests for the SDK-free native world/parser modules
  (`tests/native_world_host_test.cpp` + `tests/test_native_world_cpp.py`,
  compiled with plain `g++ -std=c++20`, preferring `-m32`), covering
  `mini_json` parsing/depth limits, `SF_DOOR_ACTUALLY_WATER` spawnflags and
  strict brush-model resolution, causal graph edges, and the stripper and
  unprecacher rule engines; `scripts/gitops-check.sh` now also syntax-checks
  `scripts/web/**/*.mjs` in full-repo mode so it matches `--staged` mode.

### Added

- Optional NextClient Progressive Enhancement Layer
  (`native/src/bridge/nextclient.{h,cpp}`, `configs/reze/nextclient.json`,
  `native/scripts/addons/nextclient.js`,
  `native/scripts/addons/nextclient/helpers.js`):
  - Implements wire-compatible NextClient detection (`clc_ncl_message`, `nclm`
    and legacy `ncla` framing via `HandleNetCommand`, plus userinfo fallback)
    and emits `nextclient_ready` once detected and in-server, while keeping
    100% vanilla client parity.
  - Exposes `Player.nextClient`, `Player.setSandboxCvars(map)`,
    `Player.sendHudSprite(spec)`, `Player.clearHudSprite(channel)`,
    `reze.server.registerNextClientAsset(origPath, nclPath, replace)`,
    `reze.server.nextClientStats()`, and curated `sdk.nextclient` helpers.
  - Writes private precache manifest `gfx/reze_ncl_precache.txt` (`SVC_STUFFTEXT`
    notification for NextClient `>= 2.4.0`), applies sandboxed cvars, renders
    optional screen-space Boss HP bar & Materia HUD sprites, supports optional
    `bonus_xp_mult` via `xp_change_pre`, and adds admin command
    `reze_nextclient_status`.
- Retention & Community Loops (`configs/reze/retention.json`,
  `native/scripts/addons/retention.js`,
  `native/scripts/addons/retention/{quests,happy_hour}.js`,
  `native/scripts/addons/discord_bridge.js`, `scripts/fastdl/fastdl_webhooks.py`):
  - **Daily & Weekly Quests:** Deterministic UTC daily/ISO-weekly quest
    selection across `escapes`, `damage_dealt`, `infections`, `triggers`, and
    `boss_kills`, persistent `retention_quests` profile tracking, automatic AP/XP
    payouts (`quest_completed` event), and `/quests` (`/daily`, `/challenges`).
  - **Scheduled Free-VIP & Happy-Hour Engine:** Evaluates timezone-offset and
    overnight-wrapping schedules, scales XP/AP gains via `xp_change_pre` and
    `credits_change_pre`, grants allowlisted VIP flags (`bopqrst`) safely via
    `admin.registerDynamicFlagProvider` (never elevating admin/RCON flags), and
    exposes `/vipstatus` and `reze_happyhour_status`.
  - **Built-In Discord Webhook Bridge:** Queues `map_start`, `escape_win`,
    `boss_kill`, `happy_hour`, and `admin_alert` embeds atomically via FastDL's
    `WebhookBridgeWorker` daemon thread (reading webhook URLs strictly from
    `REZE_DISCORD_WEBHOOK_URL` or `webhook.secret.json`, with HTTPS/Discord host
    validation, token redaction in logs, HTTP 429 backoff, dead-letter queue,
    and `reze_discord_test`).
- Native "Stripper for GoldSrc" JSON Map Entity Patcher
  (`native/src/world/stripper.{h,cpp}`, `native/src/world/mini_json.{h,cpp}`,
  `configs/reze/stripper.json`, `native/scripts/addons/stripper.js`):
  - Hooks ReHLDS `Mod_LoadBrushModel` to patch BSP `LUMP_ENTITIES` at map load
    from cascading JSON layers (`stripper.json`, `maps/prefixes/*.json`,
    `maps/<map>.json`, `maps/<map>.local.json`) using `filter`, `modify`
    (`delete`/`replace`/`insert` preserving `multi_manager` duplicate keys),
    and `add` rules without recompiling `.bsp` files.
  - Feeds the patched entity lump into `bsp_parser.cpp` so `reze.bsp` and YaPB
    causal progression see patched triggers, and enforces safety guards for
    `worldspawn`, `player`, `classname`, and BSP lump sanitization.
  - Added `reze.server.stripperStats()`, `reze.server.reloadStripperRules()`,
    SDK `stripper` helpers, and admin/RCON commands `reze_stripper_status`,
    `reze_stripper_inspect`, and `reze_stripper_export`.
- Built-in C++20 Unprecacher (`native/src/world/unprecacher.{h,cpp}`,
  `configs/reze/precache.json`, Metamod `GetEngineFunctions` precache hooks):
  - Supports cascading `block_models`/`block_sounds`/`block_generic` and
    `replace_*` rules (including `*` globs, `sound/` prefix normalization, and
    per-map `"precache"` overlays) with safety guards for BSP inline `*<N>`
    models, map `.bsp`, and critical core assets.
  - Extended `reze.server.precacheStats()` and `reze_precache_status` with
    engine-wide `engineModels`/`engineSounds`/`engineGeneric` counts and
    unprecacher blocked/replaced metrics, plus `reze.server.reloadPrecacheRules()`.
- Data-driven Custom Weapons, Alt-Fire & Submodel Skin System
  (`configs/reze/weapons.json`, `native/scripts/addons/custom_weapons.js`,
  `native/scripts/addons/custom_weapons/{registry,altfire,skins,runtime}.js`,
  `native/scripts/sdk/index.js`):
  - Added native `Entity.body`/`Entity.skin` properties, `Player.sendWeaponAnim(anim, body)`
    (`SVC_WEAPONANIM`), `Hook_CBasePlayerWeapon_SendWeaponAnim` submodel sync,
    `viewBody`/`skin` overrides on `weapon_deploy`, and rising-edge `IN_ATTACK2`
    `weapon_alt_fire` event, plus `damage_pre` emission for Human -> Zombie hits.
  - Ships 3 starter custom weapons (`cryo_p90`, `vulcan_m249`, `thunder_deagle`)
    with built-in `frost_burst`, `incendiary_burst`, and `shockwave_push`
    alt-fire abilities, shop integration (`cw_<key>`), and `/skins` (`/skin`)
    persistent submodel/model cosmetics (`weapon_skins` profile extension).

### Changed

- Reframed ReZE positioning across `README.md`, `docs/assets/banner.svg`,
  `docs/MIGRATION_AMXX.md`, and `docs/ESCAPERS_ZONE_COMPAT.md` to lead as an
  independent C++20 + QuickJS-ng ES2023 Zombie Escape engine (`Not AMXX. Not
  an Escapers-Zone fork.`) while placing `reze_ez_amxx_i386.so` clearly as an
  optional legacy migration bridge.
- Implemented map-agnostic escape vehicle and helicopter boarding for YaPB bots
  (`native/src/world/bsp_causal.cpp`, `native/src/bridge/regame_hooks.cpp`,
  `native/scripts/addons/bots/{vehicles,progression,tactics,hazards,runtime}.js`):
  - Fixed `bsp_causal.cpp` vehicle safe-deck calculation to ignore map-wide nuke
    `trigger_hurt` volumes (`safeDeckMins`/`safeDeckMaxs`), and added defensive
    bounds fallback in `addons/bots/vehicles.js`.
  - Added `addons/bots/vehicles.js` to hold staging humans safely on the pad
    before vehicle arrival, probe hollow cabin interiors, floor heights, and
    open side doorways in vehicle-local yaw-rotated coordinates, route around
    solid fuselage walls and out from under overhangs, board using native
    `Hook_PM_Move` crouch-jump assist even when chased by zombies, and hold
    bots staggered inside moving cabins after takeoff.
  - Updated `addons/bots/progression.js` (`escapeFallbackTarget` &
    `pressActiveButton`) to advance escape targets from remote summon buttons to
    nearby vehicle boarding waypoints with single-use-per-tick protection, and
    updated `addons/bots/tactics.js` (`issueGoal`) for staging-wait goal
    retention.
- Fixed bot and zombie skins staying stuck on base CT `sas`/`urban` models
  (`native/src/bridge/{engine_items,engine_server_player,regame_internal}.*`,
  `native/scripts/modules/classes/selection.js`, `Player.model`):
  - Fixed `SetPlayerModel()` to call `CCSPlayer::SetPlayerModel(pl->m_bHasC4)`
    after `SetPlayerModelEx(modelName)` so `userinfo["model"]` updates and
    broadcasts immediately on mid-round infection or class switches.
  - Varied default human/T skins (`urban`, `gsg9`, `gign`, `sas` / `terror`,
    `leet`, `arctic`, `guerilla`) in `ResetPlayerModel()` and
    `ForceJoinPlayerTeam()`, varied regular bot zombie class assignment across
    all usable zombie classes (`zm_classic`, `zm_fast`, `zm_heavy`), and exposed
    read-only `Player.model`.
- Added unified pit-ladder climb-out and broken walkable bridge avoidance for
  YaPB bots (`native/src/bridge/{engine_server_player,regame_hooks}.cpp`,
  `addons/bots/{navigation,bridge_detour,hazards,tactics,runtime}.js`):
  - Extended `Hook_PM_Move` (`reze.bots.setCombatOverride`) to support
    non-firing (`fire: false`) `MOVETYPE_WALK` / `MOVETYPE_FLY` navigation and
    ladder climbing without forcing firearm swaps, reloads, or gunfire.
  - Added `addons/bots/navigation.js` and `addons/bots/bridge_detour.js` to
    auto-probe `func_ladder` open faces and top exits from BSP bounds, steer
    pit-trapped human and zombie bots around obstacles to pit ladders, climb
    past top ledges before releasing back to YaPB, and detour/edge-guard bots
    away from destroyed walkable `func_breakable` bridges.
- Fixed boss-arena focus and gunfire for human YaPB bots
  (`native/src/bridge/{engine_server_player,regame_hooks,regame_lifecycle}.cpp`,
  `native/src/js_bindings/bots.cpp`, `addons/bots/{config,hazards,runtime}.js`):
  - Added `reze.bots.setCombatOverride(playerId, spec | null)` enforced in
    `Hook_PM_Move` so bots engaged in a boss fight keep a firearm equipped,
    aim cleanly at the boss, reload on empty clip, fire real CS 1.6 weapon
    bursts/bullets, and kite inside the boss arena without YaPB routing them
    back to out-of-arena graph nodes.
  - Detect active scripted bosses directly via `bosses.getActiveBosses()` even
    when `director.getBossState()` is idle, subscribe immediately to boss spawn
    and defeat events, allow boss LOS traces hitting the boss entity's own
    bbox (`ignoreMonsters = true`), track boss chest origins at 10 Hz, and
    dynamically toggle `yb_ignore_enemies` while no zombies threaten humans
    or the arena.
- Fixed `check_win_conditions` in `core/engine/runtime.js` to block vanilla
  `CheckWinConditions()` / `Game_Commencing` resets once the state machine
  leaves `WAITING`, preventing abrupt round restarts on non-infection deaths.
- Updated Boss AI target selection (`addons/boss_ai/{state,fsm}.js`) so bosses
  target human bots alongside real human players with diminishing-returns
  threat weighting and roll across different targets when each focus window
  expires or after finishing an ability cast.
- Exposed read-only `Entity.model` in native QuickJS bindings (`entity.cpp` /
  `js_bindings.cpp` / `reze.d.ts` / `mock_reze.mjs`), raised default
  `bots.behavior.button_use_radius` to `128.0`, and hardened
  `addons/bots/progression.js` (`pressActiveButton` uses `ignoreMonsters = true`
  and button AABB surface distance, with `findLiveButton` falling back to
  `target` + centroid proximity) so bots reliably press unnamed brush escape
  buttons at the end of maps like `ze_jurassicpark4`.
- Upgraded Zombie Horde director in `addons/bots/tactics.js`: filtered out
  pit-fallen human stragglers (`> 200` units below or unreachable from escape)
  while upper-pack humans remain alive, prevented zombies from dogpiling a
  single lagging straggler, and routed pit-trapped zombies (`pathLength === 0` or
  `stuckTime >= 2.0`) to climb nearby `func_ladder` entities.
- Fixed bot escape progression with unnamed brush buttons, toggle doors, and
  multiple vehicles (`addons/bots/{progression,runtime}.js`): skipped
  `SF_DOOR_TOGGLE` (`spawnflags & 32`) defensive gates and optional side trams
  in `intermediateButtonTarget()`, prioritized escape-named vehicles (`rescate` /
  `escape` / `heli`) and routed to their summon button until nearby boarding
  range, matched/pressed unnamed buttons via BSP `model`, propagated activation
  across shared `targetBspIndices`, and surfaced active `tgt=` in
  `reze_bot_status`.
- Fixed bot plank traversal, breakable bridge sabotage, and team combat on YaPB
  servers: routed `SetPlayerTeam()` `TeamInfo` updates through ReGameDLL
  `CCSPlayer::TeamChangeUpdate()` so Metamod/YaPB observe CT/Terrorist team
  changes and engage enemies; reverted `yb_path_astar_post_smooth` to `0` and
  `yb_breakable_health_limit` to `500.0`; protected horizontal walkable
  `func_breakable` planks from human-bot gunfire; guarded `issueGoal()`,
  zombie combat, and stuck recovery against interrupting active fights or
  jumping near narrow ledge drop-offs.
- Fixed `"Bots do not move"` on local/deployed YaPB servers: enforced
  `yb_freeze_bots "0"` in `patch_yapb_cfg()` and `syncBehavior()`, upgraded
  outdated `custom.cfg` `@version` headers below `4.8` in
  `patch_yapb_custom_cfg()` so YaPB 4.8 loads `ZMDetectCvar` and
  `UnlockThinkFPS`, deferred the missing-graph warning past initial boot in
  `addons/bots/runtime.js`, and cached per-round BSP causal graph, entities,
  and objectives in `addons/bots/progression.js`.
- Expanded `reze.bots` native YaPB bindings with navigation graph inspection,
  node-goal/movement/look-at controls, extended `BotState` diagnostics, silent
  non-quota-reducing kick options, and `IBotChatAPI` (`setChatMode`,
  `getChatMode`, `sendChat`).
- Tuned YaPB Zombie Escape defaults (`yb_botbuy 0`, `yb_economics_rounds 0`,
  `yb_radio_mode 0`, `yb_check_darkness 0`, `yb_path_astar_post_smooth 1`,
  `yb_breakable_health_limit 2000.0`, and `"manual"` bot chat mode) across
  `configs/reze/bots.json`, `addons/bots.js`, and installer patching.
- Fixed `FollowUser` bot retirement (re-assigns goal once before silent-kicking
  without reducing quota and clears per-bot assignment state cleanly), fixed
  humanized bot weapon re-equip in `addons/weapons.js`, cached active stage/button
  lookups off the 10Hz tick, and withheld bot goals/button presses during
  countdown holds.
- Modularized `native/scripts/addons/bots.js` into `addons/bots/{config,progression,tactics,runtime}.js`
  and added Phase 2 Zombie Escape tactics (`bots.tactics` config/schema):
  zero-config causal progression (intermediate doors/defend buttons, escape
  triggers, and vehicles), Vanguard/Defender role loadouts and `DEFEND` ->
  `FALLBACK` state machine with `setLookAt` threat orientation and throttled
  manual team callouts, `addons/leader.js` marker obedience (`leader_marker` /
  `leader_marker_cleared`), periodic goal re-assertion, and a Zombie Horde
  director with catch-up teleport routing.
- Added Phase 3 bot hazards and combat support (`native/scripts/addons/bots/hazards.js`
  and `bots.hazards` config/schema): two-tier stuck recovery (reroute + jump
  nudge, then `unstuckPlayer`), escape-vehicle boarding and safe-deck staying,
  boss targeting/standoff/scripted burst contribution plus dynamic
  `yb_breakable_health_limit` elevation for map breakable bosses, and
  laser-gauntlet jump/duck dodging.

- Updated `.githooks/pre-commit` to automatically regenerate and stage
  `docs/reze-api.json` and `docs/REZE_API.md` via
  `scripts/generate_reze_api.py` whenever ReZE QuickJS API inputs are staged
  (blocking partial-staging mismatches).
- Simplified `scripts/generate_reze_api.py` Markdown output to omit empty
  `Description` columns and render facade exports compactly.
- Added `cloudbuild.website-sync.yaml`, `scripts/ci/trigger-website-sync.sh`,
  and `--website-hook-file` support in `scripts/gcp-ci-setup.sh` to rebuild
  `reze-website` via Cloudflare Workers Deploy Hooks when docs, RPG config, or
  SDK types change on `main`.
- Expanded `scripts/gitops-check.sh` to validate `scripts/lib/*.sh` and
  `tests/*.{js,mjs}`, added `._*` to `.gitignore`, and deduplicated shared
  JavaScript helpers and engine constants onto
  `native/scripts/core/{utils,constants}.js`.
- Added `scripts/check_repo_hygiene.py` and switched `scripts/gitops-check.sh`
  to recursive `.sh`/`.py`/`.mjs` discovery so `AGENTS.md` §6 rules (canonical
  JS helper/constant reuse and the 1,000-line ceiling / 700-line staged watch)
  are enforced automatically on every commit and CI run.

### Documentation

- Centralized `docs/FIRST_SERVER.md` and `docs/MIGRATION_AMXX.md` in `reze`
  (cross-referenced from `README.md`), and linked `docs/REZE_API.md` from
  `docs/MODDING_COOKBOOK.md`.
- Streamlined `README.md` and `docs/*.md` (`OPERATIONS.md`, `GITOPS.md`,
  `NATIVE_ARCHITECTURE.md`, `MODDING_GUIDE.md`, `APPLE_SILICON.md`,
  `GCP_CI.md`, `ESCAPERS_ZONE_COMPAT.md`, `REZE_API.md`) to remove cross-file
  duplication, fix drifted snippets/tags, and route readers to
  `reze.lolocloud.xyz`.
- Removed obsolete `docs/BOT_RESEARCH_2026.md` and unused `README.md`
  subsection SVG banners (`docs/assets/banner-*.svg`).

## [3.0.0-beta.2] - 2026-12-07

### Added

- Added an upgrade-safe custom plugin loader (`native/scripts/core/plugins.js`)
  with `definePlugin`, `addons/reze/scripts/custom/` auto-discovery and
  optional `plugins.json` manifests, topological dependency ordering, per-plugin
  fault isolation, scoped `ctx` lifecycle/storage/playerState helpers, and
  `reze_plugins` diagnostics.
- Added a unified command registry (`native/scripts/core/commands.js`) across
  chat (`/cmd`, `!cmd`), client console, and server/RCON triggers with
  permission, team, alive, and cooldown guards plus automatic `/help` discovery.
- Added global local config overlays (`core.local.json`, `<domain>.local.json`),
  custom plugin config loading (`configs/reze/custom/<name>.json` +
  `.local.json`), and runtime custom schema registration in
  `core/config_validation.js`.
- Opened modder extension seams across core modules and addons:
  `shop.registerMainMenuItem` / `shop.registerMoreMenuItem`,
  `admin.registerAdminMenuItem`, `profiles.registerExtension` / `getExtension` /
  `setExtension` / `updateExtension`, `bosses.registerBossPreset`,
  `boss_abilities.registerBossAbility`, `materia.registerMateriaType`, and
  `hud.registerStatusSegmentProvider`.
- Added GoldSrc-safe asset precaching (`reze.server.precacheGeneric`,
  `isPrecacheOpen`, `precacheStats`, late-precache guard, plus
  `native/scripts/core/assets.js` `declareAssets` and `reze_precache_status`).
- Added the curated, typed modder SDK barrel `"reze/sdk"`
  (`native/scripts/sdk/index.js`), TypeScript definitions
  (`native/scripts/types/reze-sdk.d.ts`), and root `jsconfig.json` editor
  configuration.
- Added Draft-07 JSON Schema generation for all configuration domains and plugin
  manifests (`scripts/generate_config_schemas.py` -> `configs/schemas/*.schema.json`).
- Added a zero-dependency Node.js offline test runtime (`scripts/modder/loader.mjs`,
  `mock_reze.mjs`, `register.mjs`, `testing.mjs`) for `<100ms` custom plugin
  testing and `hotReload()` simulation without HLDS.
- Added the `scripts/reze-mod.sh` (`scripts/reze_mod.py`) Modder CLI supporting
  `new`, `check` (syntax, QuickJS trap audit, ES module graph, Draft-07 config
  validation), `test`, `list`, and `watch`.

### Changed

- Widened `reze.server.listDir` read-only directory listing in the C++ VM host
  to `addons/reze/{data,scripts,configs}/` and `addons/amxmodx/configs/reze/`.
- Protected `custom/` directories and root `*.local.json` overlays in
  `scripts/deploy.sh --clean` and `scripts/docker/production-entrypoint.sh`.

### Documentation

- Added `docs/MODDING_COOKBOOK.md` and `native/scripts/custom/AGENTS.md`, and
  updated `docs/MODDING_GUIDE.md` for `custom/`, `"reze/sdk"`, `reze-mod.sh`,
  and offline plugin testing.
- Redesigned `README.md` and `docs/assets/banner.svg` with six compact
  subsection SVG banners (`docs/assets/banner-*.svg`) and a streamlined,
  table-light layout aligned with `reze.lolocloud.xyz` while preserving
  `sync-docs.mjs` compatibility.

### Fixed

- Removed duplicate prerelease-publishing steps (and the unescaped `$REF_NAME`
  Cloud Build substitution collision in `build-native`) from `cloudbuild.yaml`,
  restoring `reze-ci-main` as a secretless branch verification pipeline while
  leaving `reze-release-tag` (`cloudbuild.release.yaml`) as the sole release
  publisher for stable, `beta`, and `rc` tags.

## [3.0.0-beta.1] - 2026-12-06

### Added

- Added a generated, deterministic modder API manifest and Markdown reference:
  `docs/reze-api.json` and `docs/REZE_API.md`.
- Added `tests/run_fastdl_bridge_test.sh`, which exercises the live
  FastDL → QuickJS → RPG → HTTP bridge against an isolated HLDS runtime.

### Changed

- Added effective-configuration validation with source-file diagnostics and
  stronger C++/TypeScript binding contract checks while preserving extension
  keys and fallback behavior for invalid known settings.
- Centralized core JavaScript module ordering and reload state transitions in a
  lightweight lifecycle registry, including `reze_js_lifecycle` diagnostics.
- Updated `scripts/gcp-ci-setup.sh` so re-running setup reconciles existing
  2nd-gen GitLab Cloud Build triggers in place via `gcloud builds triggers import`
  instead of failing on duplicate creation.
- Moved active development to the SemVer prerelease line
  `3.0.0-beta.1`, with `:beta` as the moving test channel and `:latest`
  reserved for stable releases.
- Updated release and installer tooling to require exact checkout artifacts so
  a beta install cannot silently fall back to a different release.

### Fixed

- Prevented branch CI from silently skipping verification for tagged commits,
  made the main pipeline publish only an exact beta/RC tag on `HEAD`, added
  GitLab tag existence checks, and added a pre-push guard requiring annotated
  release tags to match the target commit's `VERSION`.
- Updated `scripts/ci/should-skip-branch-build.sh` to read GitLab API JSON
  responses from a temporary file instead of passing them via CLI arguments,
  preventing `Argument list too long` failures on large commits in shallow
  Cloud Build clones.
- Stabilized the native boss-dash arena-wall self-test by keeping its virtual
  wall vertically above and below moving test players, preventing false passes
  under the wall during jump or bhop movement.
- Prevented native x86_64 startup and opt-in selftest workloads from being
  incorrectly interrupted by gameplay callback/event watchdog budgets, while
  retaining the tighter limits for normal callbacks and events.
- Made QuickJS hot-reload transactional: candidate initialization now preserves
  the live context on failure and rolls back hot state, persistent storage and
  files, cvar mutations, candidate-owned entities, and buffered startup output.

## [2.0.11] - 2026-12-04

### Documentation

- Added JSDoc contracts for the public QuickJS module facades and docstrings for
  shipped Python tooling, including lifecycle and factory-ordering comments for
  non-obvious invariants.
- Updated the release-container examples to match the current `vX.Y.Z` registry
  tags and removed the unpublished `:edge` image reference.
- Documented the TLS reverse-proxy requirement for the RPG web UI and removed
  mutable `main`-branch installer execution.

### Security

- Disabled nickname-only profile fallback by default, bound opt-in LAN recovery
  to name+IP identities, and prevented re-registration from overwriting locked
  profile accounts.
- Migrated profile password storage to versioned PBKDF2-HMAC-SHA-256 with
  automatic rehashing of legacy hashes after a successful login.
- Kept the RPG API and credential UI loopback-only by default, requiring a
  configured HTTPS origin for public access and moving session bearer tokens out
  of query strings and into the URL fragment and authorization header.
- Pinned the published ReZE asset bundle SHA-256, rejected executable/config
  archive members, and replaced mutable SteamCMD/bootstrap downloads with the
  manifest-verified provisioning path.

### Fixed

- Fixed the GCP CI bootstrap dry-run on macOS shells so an empty optional
  service-account array no longer aborts trigger generation under `set -u`.

## [2.0.10] - 2026-12-04

### Performance

- Made QuickJS timer dispatch and cancelled-timer compaction linear in the
  timer count instead of repeatedly rescanning and shifting the timer vector.
- Reduced synchronous RPG bridge directory scans from 10 Hz to 4 Hz with live
  sessions, added bounded response-poll backoff, and skipped redundant same-tab
  rendering.
- Deferred ordered RPG web asset execution so browser parsing and script
  downloads no longer block each other during page startup.

## [2.0.9] - 2026-12-04

### Changed

- Migrated CI/CD execution from GitLab shared runners to Google Cloud Build
  (Always Free `e2-standard-2` pool) via `cloudbuild.yaml`,
  `cloudbuild.release.yaml`, `cloudbuild.ci-builder.yaml`, and modular helpers
  under `scripts/ci/`, while disabling GitLab shared-runner pipelines in
  `.gitlab-ci.yml` (`workflow: rules: - when: never`) so GitLab compute minutes
  are no longer consumed.
- Added pre-baked CI toolchain images (`scripts/docker/ci-builder.Dockerfile`:
  `ci-lint:bookworm` and glibc-2.31 `ci-native:bullseye` with pre-fetched
  `/opt/reze-sdk`) and a one-time GCP bootstrap script (`scripts/gcp-ci-setup.sh`,
  documented in `docs/GCP_CI.md`).

### Performance

- Reordered `scripts/docker/production.Dockerfile` layers so `install-stack`
  and `install-assets` precede `VERSION` and `reze-native.tar.gz`, enabling
  BuildKit inline registry layer caching (`--cache-from ...:latest`) across
  releases.
- Eliminated duplicate branch+tag builds on `git push origin main --follow-tags`,
  skipped native C++ builds on docs/CI-only branch commits, and parallelized
  hygiene, native build, and asset fetch steps in Cloud Build.

## [2.0.8] - 2026-12-04

### Fixed

- YaPB human bots now discover and activate rotating escape buttons
  (`func_rot_button`) as well as standard `func_button` entities, while the map
  director processes both button classes consistently.

## [2.0.7] - 2026-12-04

### Added

- Added `scripts/update-test-server.sh` to pull the newest release image,
  replace only a named test container, retain its `/data` volume, and refuse
  unsafe live port `27015` bindings.

## [2.0.6] - 2026-12-04

### Fixed

- Human YaPB bots now use the ReZE double jump after YaPB releases or omits the
  second jump-button edge, move 15% faster than the base human class speed, and
  retain their assigned Zombie Escape models after YaPB spawn processing.
- ReZE now enforces combat-capable YaPB settings on every live bot, including
  rusher personality, difficulty, enemy targeting, firing, and close knife
  attacks, so human bots shoot and zombie bots can infect.
- Human YaPB bots now route to owner-configured stage buttons and press a
  reachable, visible `func_button`; on maps without a configured stage, ReZE
  only assists when the BSP identifies one unambiguous use-activated escape
  button. YaPB runtime config is reconciled on deploy so zombie-mode detection
  also works for existing installations.

## [2.0.5] - 2026-12-04

### Fixed

- ReZE now retires active YaPB `FollowUser` tasks. Disabling follower CVARs
  prevents future tasks, but cannot cancel a task already held by YaPB; the
  affected bot is replaced and the population quota is restored immediately.
- `reze_bot_status` now reports the active follower count and
  `reze_bot_diagnostic` prints each bot's YaPB task, goal, and node.

## [2.0.4] - 2026-12-04

### Fixed

- YaPB behavior now enforces independent human escape play: no automatic human
  following, rusher personality, no camping or cautious walking, and 60 Hz bot
  thinking.

## [2.0.3] - 2026-12-04

### Fixed

- Production container upgrades now merge required Metamod plugin entries on
  every startup, so volumes created before YaPB ownership gain `yapb.so`
  without replacing owner-edited `plugins.ini`.

## [2.0.2] - 2026-12-04

### Fixed

- Fresh YaPB installs now start from a 15-player base quota; ReZE continuously
  adjusts the bot count so real players plus YaPB bots remain 15.

## [2.0.1] - 2026-12-04

### Fixed

- Docker images bootstrap a checksum-pinned CA bundle and fetch archived
  Bullseye and i386 packages over HTTPS so GitLab's `publish-server-image` job
  does not fail on the EOL archive mirror.
- AMXX-only Escapers-Zone compilation is skipped when the production
  zero-AMXX image has no `amxmodx_mm_i386.so` and `amxxpc`.

## [2.0.0] - 2026-12-04

### Changed

- Replaced the ReZE-owned fake-client motor and generic BSP planner with pinned
  YaPB 4.8.1432. Fresh installs now enable YaPB by default, while ReZE keeps a
  thin quota/status adapter and assigns owner-configured ZE stage goals.
- YaPB's zombie-mode detector now includes the ReZE native cvar, so its infected
  team behavior is enabled when ReZE runs.
- Added isolated YaPB ownership, no-YaPB fallback, and Zombie Escape movement
  scenarios; eight YaPB bots traversed `ze_jurassicpark4` with no stuck bot and
  a maximum displacement over 4,000 units.
- The `reze.bots` JavaScript contract is now intentionally limited to YaPB
  availability, population, quota, goal, and state operations; movement,
  navigation, telemetry learning, and tactical world snapshots were removed.

### Removed

- Removed the native bot motor, trace-derived navigation grid/planner, live bot
  world tracker, human-route learning graph, profile/archetype planner, and their
  legacy unit/scenario coverage.
- Replaced the old `bots.json` schema with the breaking
  `{ backend: "yapb", target_total }` contract.

### Documentation

- Added a 2026 bot architecture audit covering current implementation gaps, modern GoldSrc bot alternatives, and a measurement-first YaPB hybrid migration recommendation.
- Updated server setup, architecture, installer, graph attribution, and test
  documentation for the YaPB-owned bot stack.

### Fixed

- GitLab CI `gitops-hygiene` job now installs `g++-multilib` so the 32-bit `ez_compat` C++ ABI unit test compiles and runs on `node:22-bookworm-slim`, and `native/ez_compat/**/*` is included in production CI change triggers.
- The server test harness defaults `REZE_JS_WATCHDOG_SCALE` to production value
  `1`, allowing native Linux x86_64 Docker verification without the macOS wrapper.
- Async swept-laser self-tests temporarily freeze their selected YaPB bot, so
  the moving external bot cannot invalidate collision geometry.

## [1.9.1] - 2026-12-03

### Fixed

- Native bots now distinguish safe water from damaging liquid, discover bounded
  vertical water layers and narrow raised corridors, and route onto water exits
  without falling into deep-pool shortcuts.
- Bot progression now retains useful partial frontiers, shares verified safe
  anchors, rejects routes that dive below the progression level, and recovers
  from route gaps without abandoning the active objective.
- Breakables and shootable progression targets use direct point aim with the
  live entity for visibility, so bots continue to fire after reaching a safe
  plank or firing position instead of expiring on stale entity geometry.
- Added a focused `ze_jurassicpark4` traversal scenario that verifies 6–8 of
  8 isolated human bots reach a safe dry progression point in the 30-second
  active-round window, without relying on bot collisions or queue waits.
- Apple Silicon unit validation now defers the Linux AMXX ABI executable check
  to the native i386 cross-build path instead of attempting a host-architecture
  link.

## [1.9.0] - 2026-12-03

### Added

- **Escapers-Zone Zombie Escape Compatibility Bridge (ZE 1.x & Rebuild 1.x)**:
  - Added the C++20 AMX Mod X compatibility module (`reze_ez_amxx_i386.so`) and same-process C ABI host (`Reze_GetEzCompatHost` in `reze_mm_i386.so`) so third-party **Escapers-Zone Extra Items** and **Extra Gameplay** plugins from both **Classic ZE 1.x** (`zombie_escape.inc`, `cs_weap_models_api.inc`, `ze_vip.inc`) and **ZE Rebuild 1.x** (`z0h1r-LK/Zombie_Escape`) run simultaneously on ReZE with zero overhead when AMXX is not loaded.
  - Implemented 185+ Escapers-Zone natives, 36 forwards, 21 AMXX libraries, and the companion `configs/amxx/reze_ez_xvars.sma` plugin publishing all 14 `x_*` XVars.
  - Added `reze.ezCompat` QuickJS-ng bindings (`native/scripts/types/reze.d.ts`) and `native/scripts/addons/ez_compat.js` integrating EZ extra items directly into ReZE's `/shop` (including `ze_select_item_pre`, dynamic menu text, level/VIP flags, and per-round/global limits), syncing coins to ReZE Ammo Points, syncing XP/levels to ReZE Economy, supporting Human (`/hclass`) and Zombie (`/zclass`) classes, Nemesis/Survivor roles, custom gamemodes, ambience sounds, and native `DefaultDeploy` custom `v_*` / `p_*` weapon models.
  - Added the `ez_compat` configuration section in `configs/reze/core.json` (`enabled`, `sync_coins_to_credits`, `sync_levels_to_economy`, `expose_items_in_shop`, `ranks`).
  - Added `scripts/install/_ez_items.py` and `scripts/install_assets.py install-ez-items` integrating two reference Escapers-Zone extra items — **Laser Minigun** (Classic ZE 1.x) and **M4A1 Dark Knight** (Rebuild 1.x) — into the SHA-256-verified asset installer and `--pack-assets` bundle.
  - Added C++ ABI and Python unit test coverage in `tests/ez_compat_host_test.cpp`, `tests/test_ez_compat.py`, and `tests/test_installer.py`.

### Changed

- Updated `scripts/build-native.sh` and `scripts/deploy.sh` to build, deploy, and enable `reze_ez_amxx_i386.so`, compile `reze_ez_xvars.sma` via `amxxpc` (with `LD_LIBRARY_PATH` configured for `amxxpc32.so`), and protect `reze_ez_xvars.amxx` during `--clean`.

### Documentation

- Added [docs/ESCAPERS_ZONE_COMPAT.md](docs/ESCAPERS_ZONE_COMPAT.md) and highlighted Escapers-Zone ZE 1.x & Rebuild 1.x compatibility across `README.md`, `docs/MODDING_GUIDE.md`, and `docs/OPERATIONS.md`.

## [1.8.2] - 2026-12-03

### Fixed

- GitLab no longer runs native compilation, package smoke testing, or server image
  publication for docs-only and CI-only commits. The three production jobs now use
  one aligned trigger list, preventing both wasted main-branch builds and pipelines
  with missing artifact dependencies.

### Performance

- RPG snapshots now cache leaderboard results independently by metric and limit,
  avoiding five repeated full-index sorts each time a player refreshes or changes
  skill points.
- The web skill-tree keeps hidden Feats and Leaderboard panels dirty instead of
  rebuilding them on every state refresh, and FastDL revalidates unchanged RPG
  JavaScript/CSS assets with ETags so repeat page opens avoid the asset body.

## [1.8.1] - 2026-12-03

### Fixed

- Native bots no longer treat large non-water drops as verified walking
  routes: grid and semantic links reject unsafe descents, while the 60 Hz motor
  continues checking ledge safety even when the next route point is lower.
- Required breakables within line of sight are now attacked even when a full
  walk plan is temporarily unavailable, and adjacent buttons/breakables remain
  distinct progression targets instead of being collapsed into one action.
- Bot route caches now include objective identity and traversal options,
  preventing co-located interactions from reusing each other's plans. Planner
  query-budget exhaustion is no longer recorded as proof that an objective is
  unreachable.
- Bot planning now backpressures under slow runtimes, starting at one bot per
  callback in development-emulated VMs and reducing batch size on measured
  planner pressure. Cached commands are renewed before the native 1.5-second
  TTL so throttled replanning never stops a bot. Apple Silicon HLDS self-tests
  now separate functional correctness deadlines from native x86_64 performance
  certification, while long-running scenarios can opt into emulation-only
  time scaling.

## [1.8.0] - 2026-12-02

### Added

- Added `scripts/mac-dev.sh` for a complete Apple Silicon development loop using
  an isolated, accelerated x86_64 Lima VM and a separate ARM64 i386
  cross-compiler. The wrapper builds, fingerprints, transfers, deploys, tests,
  and runs ReZE without changing the user's active Docker context.
- Added Docker `cross-image`, `cross-build`, `deploy`, prebuilt-test, and
  no-prepare server paths for fast cross-machine artifact transfer.
- Updated the pre-commit hook to use the ARM64 i386 cross-build on macOS instead
  of attempting a host-native Linux C++ build.

### Changed

- Development containers now keep one `RelWithDebInfo` CMake configuration
  across provision, deploy, test, and server preparation so those actions no
  longer invalidate each other's object files.
- Added the explicit development-only `REZE_JS_WATCHDOG_SCALE` environment
  override, with strict 1..16 validation and production default `1`, for
  translated x86 runtimes.

### Performance

- A native ARM64 container can now cross-compile `reze_mm_i386.so` without
  Rosetta or executing i386 code; the verified full build took about 22 seconds
  and warm no-op builds took about 4 seconds.

### Documentation

- Documented the verified local Apple Silicon workflow, including Hybrid
  Hypervisor setup, persistent Docker volumes, cross-build fingerprinting, and
  the requirement to keep native x86_64 as the authoritative release gate.
- Updated `AGENTS.md` and GitOps policy to require `scripts/mac-dev.sh` for
  Apple Silicon functional development while preserving native x86_64 release
  certification.

## [1.7.3] - 2026-12-02

### Fixed

- Human bots no longer follow active human-controlled players when an objective
  route is temporarily unavailable; they return to independent roaming while
  retaining bot-to-bot regrouping and zombie pursuit behavior.

## [1.7.2] - 2026-12-02

### Fixed

- Require `unar` alongside the primary RAR extractor during installation, so
  archives using filters unsupported by legacy 7-Zip trigger dependency
  installation instead of failing later during map extraction.

## [1.7.1] - 2026-12-02

### Fixed

- Keep legacy `reze-assets` bundles usable when new ZE maps are added: local
  and packaged core assets are retained while missing map archives are fetched
  and validated separately, allowing the production Docker image job to build.

## [1.7.0] - 2026-12-02

### Added

- Added `ze_parkour_fabi` and `ze_potc_fabi` to the verified asset installer
  and automatically synchronize every installed `ze_*.bsp` map into the
  server mapcycle.

### Fixed

- Human bots now continue map progression while a real player is AFK, only
  follow allies that are meaningfully closer to the objective, and retain
  attack or approach routes for required breakable barriers.
- Added fine-angle narrow-bridge recentering to bot steering so thin routes
  are not rejected as open air by coarse floor probes.
- Destroyed breakables now invalidate the bot-world blocker immediately,
  allowing navigation through player-opened passages without waiting for the
  next world poll.
- Escape wins now kill every remaining zombie player, including managed bots,
  after round resolution so the final nuke leaves no zombie bots alive.

### Documentation

- Removed the standalone bot architecture and obsolete model-specific developer
  handoff documents, along with their documentation links.

## [1.6.0] - 2026-12-02

### Added

- Completed autonomous bot learning and tactical integration with bounded
  real-player telemetry publication, graph reset/debug administration, and
  conservative stage/team-specific tactical hints.
- Added boss-stage loadout adaptation and contextual shop/Materia utility for
  anti-armor, grenades, knockback, healing, ammo, wind, walls, frost, and fire.

### Changed

- Bridge-denial safety assessment now completes incrementally across planner
  ticks, preserving the ten-query navigation budget with large human crews.
- Boss loadout changes preserve grenade and Materia state instead of refreshing
  round-limited consumables.

### Fixed

- Applied anti-boost fire safety to every bot skill tier.
- Capped each learned-navigation publication at the documented 256 strongest
  route segments.
- Preserve shop cooldown and purchase ledgers across QuickJS hot reloads so
  legitimate bot purchases cannot be mistaken for untracked armor or repeat.
- Make the native build script compatible with macOS Bash 3.2 when Ninja is
  not installed.

## [1.5.1] - 2026-12-02

### Fixed

- **GitLab CI Native Bundle Packaging (`.gitlab-ci.yml`)**:
  - Installed missing `python3` in `build-native-i386` (`debian:bullseye-slim`) so `scripts/generate_hud_sprites.py` succeeds during CI staging.
  - Added `scripts/generate_hud_sprites.py` to `package-smoke` change rules and asserted presence of `sprites/reze_boss_hp.spr` and `sprites/reze_dmg_digits.spr` inside release tarballs.
- **Zero-Overlap HUD & DHUD Lane Arbitration (`addons/escalation/`, `modules/hud*.js`)**:
  - Removed Escalation's legacy 1 Hz `renderStageHud` DHUD loop and integrated compact Escalation stage status into the unified CH 2 top objective bar (`y=0.02`).
  - Moved Warmup and Infection Countdowns from per-second DHUDs into instant-overwrite CH 2 top bar (keeping only a 1-shot `GO! RUN!` release banner) and demoted the `FIRST_ZOMBIE` alert to a `StatusText` toast.
  - Replaced single-slot DHUD emission with strict 2-lane lifetime locking (Event lane `y=0.16`, Survival lane `y=0.30`, locked for full `fadeIn + holdTime + fadeOut`) with automatic `StatusText` fallback so two DHUD banners never overlap.
  - Synced `player.account` alongside `player.money()` so ReGameDLL spawn events no longer snap the native `$` counter back to `$800`.

## [1.5.0] - 2026-12-02

### Added

- **Hybrid HUD & Priority Banner Architecture (`modules/hud.js`, `modules/hud/banners.js`, `modules/hud/preferences.js`, `modules/hud/renderers.js`)**:
  - Strict zero-overlap 4-channel layout: compact bottom-left Player Status strip on Channel 1 (`y=0.86`, displaying real Zombie/high HP only when `>255`, level/XP%, and `H vs Z`), Unified Top Objective Bar on Channel 2 (`y=0.03`, combining Stage, Defend timer, and Boss summary), EntWatch Materia panel on Channel 3 (`y=0.28`, yielding to Zone Editor), and opt-in Bhop Speedometer on Channel 4 (`y=0.78`, OFF by default).
  - Single centralized Priority DHUD Banner slot (`y=0.20`) with preemption (`SURVIVAL` > `OBJECTIVE` > `ROUND` > `CALLOUT`), eliminating competing `hud()`/`dhud()` calls across `stagehud.js`, `bosses.js`, `boss_abilities.js`, `boss_objectives`, `lasers`, `leader.js`, `escalation`, and `radar_pings`.
  - Native CS 1.6 HUD bindings (`StatusIcon` and `Money` usermsgs) and JS coordinator features: Ammo Points synced to the native `$` counter, `StatusIcon` left-margin tactical badges (`dmg_bio`, `dmg_heat`, `dmg_cold`, `rescue`, `suit_full`), `BarTime2` defend/Materia cooldown arbiter, and auto-clearing `StatusText` personal toasts (Level Up, infections, radar pings, Materia deploy hints).
  - Three player HUD presets (`Standard`, `Minimal`, `Off`) and per-feature toggles (`Speedometer`, `EntWatch`, `Event Banners`, `3D Boss UI`, `Hide Teammates`, `Auto-Rebuy`) in `/hudmenu`.
- **Native 3D World-Space Boss UI (`native/src/world_ui.cpp`, `reze.worldUi`, `scripts/generate_hud_sprites.py`)**:
  - Procedural GoldSrc `IDSP` v2 sprite generator producing `sprites/reze_boss_hp.spr` (`64x16`, 21-frame framed Boss HP bar) and `sprites/reze_dmg_digits.spr` (`16x16`, 12-frame additive damage font) during deploy and CI packaging.
  - Pooled 3D floating Boss HP bar above active bosses and globally-aggregated `0.25s`-bucketed rising 3D damage popups with per-viewer camera-right billboarding (`MM_AddToFullPack_Post`) and O(1) per-player visibility toggling (`MM_AddToFullPack`).

### Changed

- Streamlined `modules/stagehud.js` into a stage-change banner publisher feeding the unified top objective bar while preserving its pinned public API exports.
- Removed obsolete `broadcastDhud` helper from `native/scripts/core/utils.js` and retired unused `stage_hud` coordinate keys (`y_stage_line`, `y_defend_bar`, `y_banner`, `bar_width`) from `configs/reze/core.json`.

### Documentation

- Redesigned `README.md` with a brand banner, scannable layout, Mermaid architecture diagram, and updated `docs/NATIVE_ARCHITECTURE.md` to document the centralized Hybrid HUD, `reze.worldUi`, and `StatusIcon`/`Money` native bindings.

## [1.4.8] - 2026-12-02

### Changed

- Extracted shared `resolve_hlds_root` and `resolve_sdk_root` bash helpers into `scripts/lib/paths.sh`, deduplicating path resolution across `start.sh`, `scripts/deploy.sh`, `scripts/install/provision.sh`, `scripts/build-native.sh`, `scripts/fetch-sdk.sh`, `scripts/gitops-check.sh`, `scripts/fastdl.sh`, and `tests/run_server_test.sh`.
- Unified production Docker `server.cfg` generation in `scripts/docker/production-entrypoint.sh` using `install_assets.py configure-cstrike` (matching `scripts/install/_config.py`) and included `scripts/lib/` in `scripts/docker/production.Dockerfile`.
- Migrated `tests/reze_native_hot_reload.scenario`, `tests/reze_native_multimap.scenario`, and `tests/reze_stress_32p.scenario` from YaPB to native `reze_bot_quota` bots, and removed retired AMXX test directives (`LOAD_PLUGIN`, `EXPECT_PASS`, `REQUIRE_PASS_COUNT`) from `tests/run_server_test.sh`.
- Removed redundant theme rules from `scripts/web/rpg_tree.css` already defined in `scripts/web/rpg/skill-tree.css` and `panels.css`.

### Documentation

- Removed obsolete `docs/V1_RELEASE_CHECKLIST.md` and `docs/ARCHITECTURE.md` redirect stub, and updated `docs/MISTRAL_HANDOFF.md`, `docs/NATIVE_ARCHITECTURE.md`, and `docs/OPERATIONS.md` to match the current native bot, C++, and JS module layout.

## [1.4.7] - 2026-12-02

### Changed

- Converted all 12 `native/src/bridge/*.hpp` textual `#include` fragments into standalone `.cpp` translation units in `native/CMakeLists.txt` backed by `bridge/plugin_internal.h` and `bridge/regame_internal.h` (`AGENTS.md` §3 compliance), and removed empty `bot_nav.cpp` from the CMake build.
- Deduplicated shared C++ helpers (`reze::util::ToLower`, `PlayerBit`, `SegmentIntersectsAabb` in `engine_api.h`, `EscapeJsonKey` and `ClearPendingException` in `js/host_internal.h`, `ParseVec3` and `LooksLikeEscapeKeyword` in `world/bsp_parser_internal.h`, `WriteFileImpl` in `js_bindings/server.cpp`, floor-probe helper in `boss_motor.cpp`, `ApplyGrenadeThrowHook` in `bridge/regame_hooks.cpp`, and `WriteBeamPointsMsg` in `bridge/engine_network.cpp`).

### Changed

- Extracted shared JS utilities (`native/scripts/core/utils.js`) and engine constants (`native/scripts/core/constants.js`) and replaced duplicated `clamp`, `stripQuotes`, `tokenizeArgs`, `numOrUndef`, `toVec3`, `centroidOf`, `outPrint`, `flagsBitsToString`, `isValidAuthId`, `probeFloor`, `getEyePos`, `getAimPoint`, `broadcastDhud`, `precacheSoundSafe`, and GoldSrc bitmask/weapon constants across core, modules, and addons.
- Deduplicated `clearPlayerGrenades` and identical kill branches in `modules/combat/damage.js`, `ctxSound` in `addons/boss_ai/`, laser corridor wall-probes in `addons/lasers/`, and replaced the `hudRuntime` getter/setter proxy in `modules/hud.js` with plain properties.
- Consolidated micro-files in `modules/stagehud/`, `modules/admin/`, and `modules/zone_editor/` without changing public exports.
- Split oversized `addons/escalation.js` (857 lines) and `addons/radar_pings.js` (734 lines) into focused submodules under `addons/escalation/` and `addons/radar_pings/` behind compatibility facades.

### Fixed

- Fixed a race condition in `tests/test_rpg_web_ui.py` `start_responder()` where a `req_*.json` file could be answered twice before `fastdl_http.py` unlinked it.

## [1.4.5] - 2026-12-02

### Fixed

- Fixed Frost Materia setting `FL_GODMODE` (`1 << 6`) instead of `FL_FROZEN` (`1 << 12`) in `materia_effects/definitions.js`.
- Fixed `detonateFrost` in `grenades.js` returning early inside the loop after freezing only the first zombie.
- Fixed Materia READY chat notification condition in `materia/pickup.js` and `nudgeMateriaZone` radius step calculation in `materia/zone.js`.
- Fixed `OnBossDamage` in `native/src/js/events.cpp` to validate player attacker bounds (`1..kMaxPlayers`) before wrapping as `Player`.
- Removed redundant double `ClearAll()`, `ResetLightStyle()`, and `RunIdleGC()` calls in `MM_ServerDeactivate`.
- Fixed `scripts/gitops-check.sh` to validate `.sh` and `.py` files in `scripts/install/`, `scripts/docker/`, `scripts/fastdl/`, and `tests/analyze_stress/`.

### Changed

- Removed dead/unreachable JS & C++ code, wasted `loadIndex()` boot read in `profiles.js`, legacy `shop.json` / `reze.state.delete` shims, unused `mapprofile.d.ts`, unused `emulator` Docker stage, unimplemented telemetry declarations in `engine_api.h`, unread `core.json` keys, and unused imports across JS and Python.
- Enforce AI-context file-size limits, complete changelog coverage, and native x86_64 SSH validation from Apple Silicon in `AGENTS.md`.

## [1.4.4] - 2026-12-01

### Changed

- Refactored the oversized native C++, JavaScript, web, installer, FastDL, and
  test entrypoints into focused modules while preserving public facades, exports,
  imports, command behavior, and runtime contracts.
- Split `standalone_selftest.js` and `analyze_stress.py`; modularized RPG web
  assets; updated package/image producers and test linkers for the new layout.
- Added Apple Silicon research and documented why authoritative ReHLDS runtime
  verification requires native x86_64 Linux.

### Fixed

- Preserved packaging completeness for extracted FastDL and installer helpers,
  including release bundles, Docker production images, and `/rpg/assets/*`.

## [1.3.0] - 2026-11-30

### Added

- `feat(scripts)`: add full-stack server and asset bootstrapper (`scripts/install.sh`
  and `scripts/install_assets.py`) supporting one-command setup on fresh Linux
  hosts (`apt`/`dnf`/`pacman` 32-bit deps, SteamCMD AppID `90` `steam_legacy`,
  SHA-256 verified ReHLDS + ReGameDLL_CS + Metamod-R + YaPB + optional AMXX/ReAPI,
  source or `--prebuilt` ReZE Native, custom zombie/claw models & `ze_jurassicpark4`,
  idempotent `server.cfg`/`users.ini`/`liblist.gam`/`plugins.ini` provisioning,
  `--pack-assets` / `--publish-assets` migration bundles, and isolated port-`27099`
  smoke verification).
- `feat(tests)`: add `REZE_HLDS_ROOT` isolation support to `tests/run_server_test.sh`
  and unit tests in `tests/test_installer.py`.

## [1.0.2] - 2026-11-30

First published `1.0.x` GitLab Release (supersedes `v1.0.0` and `v1.0.1`, whose
tag pipelines failed before reaching `release-gitlab`).

### Fixed

- `fix(ci)`: point Debian 11 (`bullseye-slim`) `build-native-i386` APT sources
  to `archive.debian.org` and run `package-smoke` on `debian:bookworm-slim` while
  keeping the `GLIBC <= 2.31` build baseline.
- `fix(ci,release)`: gate `release-gitlab` on `package-smoke` and switch back
  to GitLab's native `release:` keyword using file-backed `./release_description.md`
  so `CHANGELOG.md` notes and backtick-formatted Quick Install commands render
  cleanly.

### Included from 1.0.0 / 1.0.1

- **1.0.0 stability milestone**: freezes the `reze` JS SDK
  (`native/scripts/types/reze.d.ts`), JSON config schemas (`configs/reze/*.json`),
  and standalone release tarball layout (`LICENSE`, `CHANGELOG.md`,
  `configs/users.ini.example`, `configs/server.cfg.example`, `licenses/quickjs-ng-LICENSE`).
- **Hardened `GLIBC <= 2.31` native binary**: `-fstack-protector-strong`, full
  RELRO, `-z,noexecstack`, `_FORTIFY_SOURCE=2`, stripped `.so`, safe
  `vm::Reload()` cleanup, and `PROT_READ` restoration on ReGameDLL vtable slots.
- **Zero-AMXX admin & local overrides**: native `addons/reze/configs/users.ini`
  parsing, `maps/<map>.local.json` overrides, `reze_enable_selftests` gating,
  and FastDL tarball path/security hardening.
- **1.0.1 fixes**: shellcheck `SC2034` fixes in `scripts/fastdl.sh` and
  `tests/run_stress_test.sh`, plus `package-smoke` YAML quoting fixes.

## [1.0.1] - 2026-11-29

### Fixed

- `fix(scripts)`: resolve shellcheck `SC2034` warnings in `scripts/fastdl.sh`
  and `tests/run_stress_test.sh` (`05423a8`).
- `fix(ci)`: quote `package-smoke` script blocks to fix YAML parsing (`f2451bf`).

## [1.0.0] - 2026-11-29

Target: `1.0.0` — stability milestone. Freezes the `reze` JS SDK
(`native/scripts/types/reze.d.ts`), the JSON config schemas (`configs/reze/*.json`),
and the standalone release tarball layout. Zero new gameplay features; hardening
and packaging only (see `docs/V1_RELEASE_CHECKLIST.md`).

### Added

- Root `LICENSE` (MIT) with a third-party components note, `CHANGELOG.md`, and
  `configs/users.ini.example` / `configs/server.cfg.example` templates, all
  bundled in release tarballs.
- `configs/users.ini.example`: zero-AMXX admin setup — AMXX-compatible
  `users.ini` parsed natively from `addons/reze/configs/users.ini`.
- Server-local map overrides `configs/reze/maps/<map>.local.json` (loaded after
  `<map>.json`; local overrides win).
- Cvar `reze_enable_selftests` (default `"0"`): when `"1"`, `main.js` dynamically
  imports the native/standalone selftests and stress driver; production bundles
  exclude `native/scripts/tests/` and `native/scripts/types/` entirely.

### Changed

- CI builds `reze_mm_i386.so` on `debian:bullseye-slim` and asserts no
  `GLIBC_*` symbol version newer than `2.31`, so the plugin loads on
  Ubuntu 20.04/22.04, Debian 11, Rocky/AlmaLinux 8–9 and older HLDS images.
- Release binary hardening: `-fstack-protector-strong`, full RELRO
  (`-Wl,-z,relro,-z,now`), `-Wl,-z,noexecstack`, `-D_FORTIFY_SOURCE=2` on
  Release builds, and stripped release `.so`.
- Config schema consolidation: `round.countdown_seconds` /
  `round.freeze_until_seconds` are the single canonical keys (shadowed
  `core.*` copies removed); legacy AMXX keys are documented in a `_legacy`
  array; `scripts/deploy.sh --clean` now protects server-local `users.ini` and
  `maps/*.local.json` from deletion.
- `scripts/deploy.sh` usage documents the protected local files.

### Fixed

- `scripts/fastdl.py` / `scripts/fastdl.sh` path resolution inside extracted
  release tarballs (`hlds/cstrike/scripts/fastdl.py` now detects the tarball
  layout via `addons/reze`, honors `CSTRIKE_DIR`), plus per-instance runtime
  dir for pid/hash/log with `0700`/`0600` perms, `curl` presence check, and a
  `/healthz` retry loop on start.
- `vm::Reload()` hook ordering: `before_reload` now fires on the old context
  before the candidate is evaluated; process-global `boss_motor` /
  `laser_engine` actors are cleared on reload so stale C++ callbacks cannot
  fire into the fresh JS context.
- ReGameDLL vtable pages are restored to `PROT_READ` immediately after the
  `CBaseEntity::Use` slot is patched/unpatched (no permanently RW vtables).

### Security

- FastDL sidecar: bounded connection pool (503 when saturated), per-IP token
  bucket rate limiting on `POST /api/rpg/action` (429 `rate_limited`), security
  headers on every response (`Referrer-Policy: no-referrer`,
  `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, CSP on `/rpg`),
  mandatory `Content-Type: application/json` (415) and same-origin check (403)
  on the RPG action endpoint, and rotating log files (`0600`).
- `start.sh` / `update.sh` hardening for unattended production use.

### Removed

- Dead UDP telemetry ABI (`g_TelAddr`, `Telemetry_configure` / `Telemetry_emit`
  bindings and the `telemetry` namespace in `reze.d.ts`) pruned before the
  `reze.d.ts` freeze; export parity between `js_bindings.cpp` and `reze.d.ts`
  verified at 100%.

### Documentation

- Documentation scrub: AMXX-era guides rewritten or retired, README /
  OPERATIONS / NATIVE_ARCHITECTURE aligned with the native engine, leaked local
  paths removed.

## [0.10.3] - 2026-11-29

### Fixed

- fix(boss): prevent corner wall-clipping and diagonal arena wall stuck (`0e5be92`)

## [0.10.2] - 2026-11-29

### Fixed

- fix(boss): collide with placed arena walls and prevent charge wall-stuck (`0b5270c`)

## [0.10.1] - 2026-11-29

### Fixed

- fix(boss): spawn at arena center without leash warp and add Xen portal intro (`5521329`)

## [0.10.0] - 2026-11-29

### Added

- feat(boss): add native 60Hz boss motor and independent tactical AI (`4e12fd1`)

## [0.9.1] - 2026-11-29

### Fixed

- fix(rpg-ui): eliminate CEF1 rendering lag and restore zombie tree theme (`d8eab6a`)

## [0.9.0] - 2026-11-29

### Added

- feat(rpg-ui,bosses,native): overhaul RPG UI to dark stone & gold and fix UseEntity/boss hold triggers (`e288042`)

## [0.8.0] - 2026-11-27

### Added

- feat(menus,admin,mapvote): reorganize 1-page menus, add RTV/nominate, and expand admin/player commands (`a34c50c`)

## [0.7.4] - 2026-11-27

### Chores

- chore(release,tests): remove legacy AMXX scaffolding, bundle FastDL in releases, and add contract tests (`c113522`)

## [0.7.3] - 2026-11-27

### Fixed

- fix(core,native,ci): complete audit hardening, HUD stride caching, and regression tests (`1c0ba83`)

## [0.7.2] - 2026-11-27

### Fixed

- fix(rpg-ui): remove CEF1-crashing SVG filters and restore MOTD CSS compatibility (`99cffb5`)

## [0.7.1] - 2026-11-27

### Performance

- perf(reze): optimize tick_10hz HUD staggering, idle RPG bridge polling, and touch hot paths (`9ce0228`)

## [0.7.0] - 2026-11-27

### Added

- feat(perf): add native per-frame profiler and automated 30-bot HLDS stress test (`627f1c9`)

## [0.6.0] - 2026-11-27

### Added

- feat(security,perf): harden FastDL, RPG bridge, profiles persistence, and native CSPRNG (`755a6f9`)

### Fixed

- fix(core,rpg,bosses): fix refund AP burn, disconnect save ordering, double round_end, and config alignment (`724f889`)

## [0.5.1] - 2026-11-27

### Fixed

- fix(rpg,fastdl): auto-resolve live FastDL IP and localhost URL for /rpg MOTD (`e00b45c`)

## [0.5.0] - 2026-11-26

### Added

- feat(rpg-ui): overhaul skill tree UI/UX with modular styling and rich interactions (`d1de8a8`)

## [0.4.2] - 2026-11-26

### Fixed

- fix(rpg,profiles): prevent QuickJS watchdog timeout during web UI allocation (`0721134`)

## [0.4.1] - 2026-11-26

### Fixed

- fix(fastdl): auto-restart stale fastdl.py daemon when updated (`81853c6`)

## [0.4.0] - 2026-11-26

### Added

- feat(rpg,motd): add native showMotd and interactive PoE skill tree web UI (Milestone 2) (`47d7c43`)

## [0.3.0] - 2026-11-26

### Added

- feat(rpg,profiles): add crash-proof profiles, hybrid accounts, feats, and PoE skill trees (Milestone 1) (`5c52edd`)

## [0.2.2] - 2026-11-26

### Fixed

- fix(editor): budget and time-slice 3D wireframe beams to prevent GoldSrc beam overflow (`9262f1e`)

## [0.2.1] - 2026-11-26

### Fixed

- fix(materia): allow pre-round player pickups, spawn in front, widen vertical pickup (`eda9941`)

## [0.2.0] - 2026-11-26

### Added

- feat(materia): carry Materia as throwable second pistol (weapon_p228) (`01e769c`)

## [0.1.0] - 2026-11-26

### Added

- feat(materia): add live 3D Materia & EntWatch Studio (/materiaedit) (`23f89b2`)

### Documentation

- docs(readme,ci): simplify README for quick reading and skip CI builds on docs/CI changes (`8742d42`)

## [0.0.3] - 2026-11-26

### Documentation

- docs(readme): rewrite server-owner README with sourced comparison and move tech reference to docs/OPERATIONS.md (`109d660`)

## [0.0.2] - 2026-11-26

### Fixed

- fix(ci,build): resolve ReHLDS public header path and publish GitLab Releases (`fa13055`)

## [0.0.1] - 2026-11-26

### Chores

- chore(release): reset SemVer baseline to 0.0.1 and enforce autonomous version bumps (`0a728ad`)

  This release establishes the `X.Y.Z` SemVer baseline (root `VERSION`, `vX.Y.Z`
  tags) on top of the initial pre-baseline development history (140 commits:
  native C++20/QuickJS-ng engine, zones/lasers/bosses editors, RPG profiles and
  web UI, FastDL sidecar, GitOps workflow).

#pragma once

constexpr bool BuildSpeedTimeoutWaitsWhileFarOrMovingBack() {
    constexpr OffMeshLink jump{.start={927.f,393.f,-59.f}, .end={927.f,337.f,-59.f}, .startPoly=1, .endPoly=2,
                               .takeoffSpeed=250, .type=uint8_t(OffMeshType::Jump), .bidirectional=0};
    const auto link = OrientLink(jump, 55, 1, 2);
    TraversalState sWait, sHard;
    StartTraversal(sWait, link, false);
    sWait.phase = TraversalPhase::BuildSpeed;
    sWait.stateTimeSec = 0.9f;
    const auto waitOut = StepTraversalFsm(sWait, {.pos={908.f,379.f,-59.f}, .vel={41.f,31.f,0.f}, .curPoly=1,
                                                  .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=1});
    if (!waitOut.active || waitOut.jump || sWait.phase != TraversalPhase::BuildSpeed) return false;
    StartTraversal(sHard, link, false);
    sHard.phase = TraversalPhase::BuildSpeed;
    sHard.stateTimeSec = 1.65f;
    const auto hardOut = StepTraversalFsm(sHard, {.pos={908.f,379.f,-59.f}, .vel={41.f,31.f,0.f}, .curPoly=1,
                                                  .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=2});
    return hardOut.active && hardOut.jump && sHard.phase == TraversalPhase::ArmJump;
}
static_assert(BuildSpeedTimeoutWaitsWhileFarOrMovingBack());

constexpr bool MinWaitWaitsWhenFlyingSidewaysOffLedge() {
    constexpr OffMeshLink jump{.start={183.f,337.f,68.f}, .end={183.f,289.f,130.f}, .startPoly=1, .endPoly=2,
                               .takeoffSpeed=250, .type=uint8_t(OffMeshType::Jump), .bidirectional=0};
    const auto link = OrientLink(jump, 56, 1, 2);
    TraversalState sLat, sFwd;
    StartTraversal(sLat, link, false);
    sLat.phase = TraversalPhase::BuildSpeed;
    sLat.stateTimeSec = 0.45f;
    const auto latOut = StepTraversalFsm(sLat, {.pos={170.f,330.f,68.f}, .vel={-266.f,-30.f,0.f}, .curPoly=1,
                                                .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=1});
    if (!latOut.active || latOut.jump || sLat.phase != TraversalPhase::BuildSpeed) return false;
    StartTraversal(sFwd, link, false);
    sFwd.phase = TraversalPhase::BuildSpeed;
    sFwd.stateTimeSec = 0.45f;
    const auto fwdOut = StepTraversalFsm(sFwd, {.pos={170.f,330.f,68.f}, .vel={-20.f,-120.f,0.f}, .curPoly=1,
                                                .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=2});
    return fwdOut.active && fwdOut.jump && sFwd.phase == TraversalPhase::ArmJump;
}
static_assert(MinWaitWaitsWhenFlyingSidewaysOffLedge());

constexpr bool UphillLongJumpWaitsUntilNearLip() {
    constexpr Vec3 st{1039.f,241.f,-111.f}, en{991.f,385.f,-59.f};
    constexpr OffMeshLink jump{.start=st, .end=en, .startPoly=1, .endPoly=2,
                               .takeoffSpeed=250, .type=uint8_t(OffMeshType::Jump), .bidirectional=0};
    const auto link = OrientLink(jump, 57, 1, 2);
    constexpr Vec3 dir{-0.31622777f, 0.9486833f, 0.f};
    const Vec3 vel = dir * 250.f;
    TraversalState sFar, sNear;
    StartTraversal(sFar, link, false);
    sFar.phase = TraversalPhase::BuildSpeed;
    const auto farOut = StepTraversalFsm(sFar, {.pos=st - dir * 22.f, .vel=vel, .curPoly=1,
                                                .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=1});
    if (!farOut.active || farOut.jump || sFar.phase != TraversalPhase::BuildSpeed) return false;
    StartTraversal(sNear, link, false);
    sNear.phase = TraversalPhase::BuildSpeed;
    const auto nearOut = StepTraversalFsm(sNear, {.pos=st - dir * 10.f, .vel=vel, .curPoly=1,
                                                  .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=2});
    return nearOut.active && nearOut.jump && sNear.phase == TraversalPhase::ArmJump;
}
static_assert(UphillLongJumpWaitsUntilNearLip());

constexpr bool UpwardJumpBlocksHighLateralOvershootLaunch() {
    constexpr OffMeshLink jump{.start={183.f,337.f,68.f}, .end={183.f,289.f,130.f}, .startPoly=1, .endPoly=2,
                               .takeoffSpeed=250, .type=uint8_t(OffMeshType::CrouchJump), .bidirectional=0};
    const auto link = OrientLink(jump, 690, 1, 2);
    TraversalState sOver, sAligned;
    StartTraversal(sOver, link, false);
    sOver.phase = TraversalPhase::BuildSpeed;
    const auto overOut = StepTraversalFsm(sOver, {.pos={206.f,332.f,68.f}, .vel={-262.f,-27.f,0.f}, .curPoly=1,
                                                  .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=1});
    if (!overOut.active || overOut.jump || sOver.phase != TraversalPhase::BuildSpeed || !(overOut.wishVelocity.x > 0.f)) return false;
    StartTraversal(sAligned, link, false);
    sAligned.phase = TraversalPhase::BuildSpeed;
    const auto alignedOut = StepTraversalFsm(sAligned, {.pos={185.f,332.f,68.f}, .vel={-40.f,-180.f,0.f}, .curPoly=1,
                                                        .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=2});
    return alignedOut.active && alignedOut.jump && sAligned.phase == TraversalPhase::ArmJump;
}
static_assert(UpwardJumpBlocksHighLateralOvershootLaunch());

constexpr bool UpwardJumpAngledForwardSprintDoesNotBrake() {
    constexpr OffMeshLink jump{.start={927.f,393.f,-59.f}, .end={927.f,337.f,-16.f}, .startPoly=1, .endPoly=2,
                               .takeoffSpeed=250, .type=uint8_t(OffMeshType::Jump), .bidirectional=0};
    const auto link = OrientLink(jump, 25, 1, 2);
    TraversalState s;
    StartTraversal(s, link, false);
    s.phase = TraversalPhase::BuildSpeed;
    const auto out = StepTraversalFsm(s, {.pos={942.f,394.f,-59.f}, .vel={-180.f,-180.f,0.f}, .curPoly=1,
                                          .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=1});
    return out.active && out.wishVelocity.y < 0.f;
}
static_assert(UpwardJumpAngledForwardSprintDoesNotBrake());

constexpr bool WaterExitLaterallyOffsetPushesStraightIntoLedge() {
    constexpr OffMeshLink jump{.start={2840.f,-2376.f,-608.f}, .end={2840.f,-2304.f,-576.f}, .startPoly=1, .endPoly=2,
                               .takeoffSpeed=250, .type=uint8_t(OffMeshType::Jump), .bidirectional=0};
    const auto link = OrientLink(jump, 336, 1, 2);
    TraversalState sBuild, sAirOff, sAirAligned;
    StartTraversal(sBuild, link, true);
    sBuild.phase = TraversalPhase::BuildSpeed;
    const auto buildOut = StepTraversalFsm(sBuild, {.pos={2925.f,-2320.f,-549.f}, .vel={-30.f,0.f,0.f}, .curPoly=1,
                                                    .onGround=false, .inWater=true, .maxSpeed=250.f, .dt=.01f, .nextSeq=1});
    if (!buildOut.active || !(buildOut.wishVelocity.y > 0.99f * 250.f) ||
        !(buildOut.wishVelocity.x < 1.f && buildOut.wishVelocity.x > -1.f)) return false;
    StartTraversal(sAirOff, link, true);
    sAirOff.phase = TraversalPhase::AirControl;
    const auto airOffOut = StepTraversalFsm(sAirOff, {.pos={2925.f,-2320.f,-549.f}, .vel={-30.f,0.f,0.f}, .curPoly=1,
                                                      .onGround=false, .inWater=true, .maxSpeed=250.f, .dt=.01f, .nextSeq=2});
    if (!airOffOut.active || !(airOffOut.wishVelocity.y > 0.99f * 250.f) ||
        !(airOffOut.wishVelocity.x < 1.f && airOffOut.wishVelocity.x > -1.f)) return false;
    StartTraversal(sAirAligned, link, true);
    sAirAligned.phase = TraversalPhase::AirControl;
    const auto airAlignedOut = StepTraversalFsm(sAirAligned, {.pos={2845.f,-2340.f,-590.f}, .vel={0.f,100.f,0.f}, .curPoly=1,
                                                              .onGround=false, .inWater=true, .maxSpeed=250.f, .dt=.01f, .nextSeq=3});
    return airAlignedOut.active && airAlignedOut.wishVelocity.x < 0.f && airAlignedOut.wishVelocity.y > 0.f;
}
static_assert(WaterExitLaterallyOffsetPushesStraightIntoLedge());

constexpr bool UpwardGapJumpWaitsForForwardSpeedBeforeLipLaunch() {
    constexpr OffMeshLink jump{.start={-305.f,393.f,-59.f}, .end={-305.f,337.f,-16.f}, .startPoly=1, .endPoly=2,
                               .takeoffSpeed=250, .type=uint8_t(OffMeshType::Jump), .bidirectional=0};
    const auto link = OrientLink(jump, 34, 1, 2);
    TraversalState sSlow, sFast;
    StartTraversal(sSlow, link, false);
    sSlow.phase = TraversalPhase::BuildSpeed;
    sSlow.stateTimeSec = 0.20f;
    const auto slowOut = StepTraversalFsm(sSlow, {.pos={-305.f,392.f,-59.f}, .vel={45.f,-30.f,0.f}, .curPoly=1,
                                                  .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=1});
    if (!slowOut.active || slowOut.jump || sSlow.phase != TraversalPhase::BuildSpeed) return false;
    StartTraversal(sFast, link, false);
    sFast.phase = TraversalPhase::BuildSpeed;
    const auto fastOut = StepTraversalFsm(sFast, {.pos={-305.f,392.f,-59.f}, .vel={20.f,-90.f,0.f}, .curPoly=1,
                                                  .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=2});
    return fastOut.active && fastOut.jump && sFast.phase == TraversalPhase::ArmJump;
}
static_assert(UpwardGapJumpWaitsForForwardSpeedBeforeLipLaunch());

constexpr bool UpwardGapMinWaitRequiresForwardSpeed() {
    constexpr OffMeshLink jump{.start={927.f,393.f,-59.f}, .end={927.f,337.f,-16.f}, .startPoly=1, .endPoly=2,
                               .takeoffSpeed=250, .type=uint8_t(OffMeshType::Jump), .bidirectional=0};
    const auto link = OrientLink(jump, 35, 1, 2);
    TraversalState sSlow, sFast;
    StartTraversal(sSlow, link, false);
    sSlow.phase = TraversalPhase::BuildSpeed;
    sSlow.stateTimeSec = 0.40f;
    const auto slowOut = StepTraversalFsm(sSlow, {.pos={930.f,395.f,-59.f}, .vel={-54.f,-12.f,0.f}, .curPoly=1,
                                                  .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=1});
    if (!slowOut.active || slowOut.jump || sSlow.phase != TraversalPhase::BuildSpeed) return false;
    StartTraversal(sFast, link, false);
    sFast.phase = TraversalPhase::BuildSpeed;
    sFast.stateTimeSec = 0.40f;
    const auto fastOut = StepTraversalFsm(sFast, {.pos={930.f,395.f,-59.f}, .vel={-20.f,-90.f,0.f}, .curPoly=1,
                                                  .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=2});
    return fastOut.active && fastOut.jump && sFast.phase == TraversalPhase::ArmJump;
}
static_assert(UpwardGapMinWaitRequiresForwardSpeed());

constexpr bool ConfirmSupportRejectsStartPolyAndUnclimbedUpwardStep() {
    constexpr OffMeshLink jump{.start={-113.f,2273.f,1388.f}, .end={-81.f,2273.f,1412.f}, .startPoly=841, .endPoly=829,
                               .takeoffSpeed=250, .type=uint8_t(OffMeshType::Jump), .bidirectional=0};
    const auto link = OrientLink(jump, 42, 841, 829);
    TraversalState sStartPoly, sUnclimbed, sClimbed, sEndPoly;
    StartTraversal(sStartPoly, link, false);
    sStartPoly.phase = TraversalPhase::ConfirmSupport;
    const auto startPolyOut = StepTraversalFsm(sStartPoly, {.pos={-104.f,2273.f,1388.f}, .vel={0.f,0.f,0.f},
                                                            .curPoly=841, .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=1});
    if (!startPolyOut.failed || startPolyOut.succeeded) return false;
    StartTraversal(sUnclimbed, link, false);
    sUnclimbed.phase = TraversalPhase::ConfirmSupport;
    const auto unclimbedOut = StepTraversalFsm(sUnclimbed, {.pos={-104.f,2273.f,1388.f}, .vel={0.f,0.f,0.f},
                                                            .curPoly=kInvalidPoly, .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=2});
    if (!unclimbedOut.failed || unclimbedOut.succeeded) return false;
    StartTraversal(sClimbed, link, false);
    sClimbed.phase = TraversalPhase::ConfirmSupport;
    const auto climbedOut = StepTraversalFsm(sClimbed, {.pos={-90.f,2273.f,1412.f}, .vel={0.f,0.f,0.f},
                                                        .curPoly=kInvalidPoly, .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=3});
    if (!climbedOut.succeeded || climbedOut.failed) return false;
    StartTraversal(sEndPoly, link, false);
    sEndPoly.phase = TraversalPhase::ConfirmSupport;
    const auto endPolyOut = StepTraversalFsm(sEndPoly, {.pos={-81.f,2273.f,1412.f}, .vel={0.f,0.f,0.f},
                                                        .curPoly=829, .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=4});
    return endPolyOut.succeeded && !endPolyOut.failed;
}
static_assert(ConfirmSupportRejectsStartPolyAndUnclimbedUpwardStep());

constexpr bool UpwardJumpPastEndOverEndPolyDoesNotReverseOffLedge() {
    constexpr OffMeshLink jump{.start={655.f,2273.f,1388.f}, .end={687.f,2273.f,1411.f}, .startPoly=847, .endPoly=835,
                               .takeoffSpeed=250, .type=uint8_t(OffMeshType::Jump), .bidirectional=0};
    const auto link = OrientLink(jump, 43, 847, 835);
    TraversalState sCoast, sLatBrake, sBothBrake, sMedBrake, sLip;
    StartTraversal(sCoast, link, false);
    sCoast.phase = TraversalPhase::AirControl;
    const auto coastOut = StepTraversalFsm(sCoast, {.pos={714.f,2255.f,1428.f}, .vel={20.f,30.f,93.f},
                                                    .curPoly=835, .onGround=false, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=1});
    if (!(coastOut.wishVelocity.x == 0.f && coastOut.wishVelocity.y == 0.f)) return false;
    StartTraversal(sLatBrake, link, false);
    sLatBrake.phase = TraversalPhase::AirControl;
    const auto latOut = StepTraversalFsm(sLatBrake, {.pos={714.f,2255.f,1428.f}, .vel={20.f,109.f,93.f},
                                                     .curPoly=835, .onGround=false, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=2});
    if (!(latOut.wishVelocity.y < -8.f && latOut.wishVelocity.y > -12.f &&
          latOut.wishVelocity.x > -1e-3f && latOut.wishVelocity.x < 1e-3f)) return false;
    StartTraversal(sBothBrake, link, false);
    sBothBrake.phase = TraversalPhase::AirControl;
    const auto bothOut = StepTraversalFsm(sBothBrake, {.pos={714.f,2255.f,1428.f}, .vel={247.f,-94.f,152.f},
                                                       .curPoly=835, .onGround=false, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=3});
    if (!(bothOut.wishVelocity.x < 0.f && bothOut.wishVelocity.y > 0.f)) return false;
    StartTraversal(sMedBrake, link, false);
    sMedBrake.phase = TraversalPhase::AirControl;
    const auto medOut = StepTraversalFsm(sMedBrake, {.pos={714.f,2255.f,1428.f}, .vel={94.f,-45.f,208.f},
                                                     .curPoly=835, .onGround=false, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=4});
    if (!(medOut.wishVelocity.x < -8.f && medOut.wishVelocity.x > -10.f &&
          medOut.wishVelocity.y > 3.f && medOut.wishVelocity.y < 5.f)) return false;
    StartTraversal(sLip, link, false);
    sLip.phase = TraversalPhase::AirControl;
    const auto lipOut = StepTraversalFsm(sLip, {.pos={691.f,2273.f,1428.f}, .vel={240.f,0.f,100.f},
                                                .curPoly=835, .onGround=false, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=5});
    return lipOut.wishVelocity.x >= 0.f;
}
static_assert(UpwardJumpPastEndOverEndPolyDoesNotReverseOffLedge());

constexpr bool LadderClimbHoldsEdgeSnapExitAndSuppressesTenUnitDrift() {
    constexpr OffMeshLink ladder{.start={111.f,-447.5f,-480.f}, .end={129.f,-447.5f,-132.f}, .startPoly=397, .endPoly=409,
                                 .takeoffSpeed=200, .type=uint8_t(OffMeshType::Ladder), .bidirectional=1};
    const auto link = OrientLink(ladder, 44, 397, 409);
    TraversalState sMid, sTop, sGrounded;
    StartTraversal(sMid, link, false);
    sMid.phase = TraversalPhase::LadderClimb;
    const auto midOut = StepTraversalFsm(sMid, {.pos={112.3f,-441.3f,-213.5f}, .vel={0.f,0.f,0.f},
                                                .curPoly=397, .onGround=false, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=1, .onLadder=true});
    if (!(midOut.wishVelocity.y > -1e-3f && midOut.wishVelocity.y < 1e-3f && midOut.wishVelocity.x > 0.99f * 250.f)) return false;
    StartTraversal(sTop, link, false);
    sTop.phase = TraversalPhase::LadderClimb;
    const auto topOut = StepTraversalFsm(sTop, {.pos={112.3f,-441.3f,-133.5f}, .vel={0.f,0.f,0.f},
                                                .curPoly=409, .onGround=false, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=2, .onLadder=true});
    if (!(topOut.active && !topOut.succeeded)) return false;
    StartTraversal(sGrounded, link, false);
    sGrounded.phase = TraversalPhase::LadderClimb;
    const auto groundedOut = StepTraversalFsm(sGrounded, {.pos={128.f,-447.5f,-132.f}, .vel={0.f,0.f,0.f},
                                                          .curPoly=409, .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=3, .onLadder=false});
    return groundedOut.succeeded && !groundedOut.active;
}
static_assert(LadderClimbHoldsEdgeSnapExitAndSuppressesTenUnitDrift());

constexpr bool ConfirmTakeoffReleasesJumpBeforeRetry() {
    constexpr OffMeshLink jump{.start={0.f,0.f,0.f}, .end={64.f,0.f,32.f}, .startPoly=1, .endPoly=2,
                               .takeoffSpeed=250, .type=uint8_t(OffMeshType::Jump), .bidirectional=0};
    const auto link = OrientLink(jump, 45, 1, 2);
    TraversalState s;
    StartTraversal(s, link, false);
    s.phase = TraversalPhase::ConfirmTakeoff;
    const auto holdOut = StepTraversalFsm(s, {.pos={0.f,0.f,0.f}, .vel={0.f,0.f,0.f}, .curPoly=1,
                                              .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.05f, .nextSeq=1});
    if (!holdOut.active || !holdOut.jump || s.phase != TraversalPhase::ConfirmTakeoff) return false;
    const auto relOut = StepTraversalFsm(s, {.pos={0.f,0.f,0.f}, .vel={0.f,0.f,0.f}, .curPoly=1,
                                             .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.08f, .nextSeq=2});
    return relOut.active && !relOut.jump && s.phase == TraversalPhase::ConfirmTakeoff;
}
static_assert(ConfirmTakeoffReleasesJumpBeforeRetry());

constexpr bool AirControlCrouchTucksOnThirtyTwoUnitUpwardJump() {
    constexpr OffMeshLink jump{.start={0.f,0.f,-384.f}, .end={64.f,0.f,-352.f}, .startPoly=1, .endPoly=2,
                               .takeoffSpeed=250, .type=uint8_t(OffMeshType::Jump), .bidirectional=0};
    const auto link = OrientLink(jump, 46, 1, 2);
    TraversalState sLow, sHigh;
    StartTraversal(sLow, link, false);
    sLow.phase = TraversalPhase::AirControl;
    const auto lowOut = StepTraversalFsm(sLow, {.pos={32.f,0.f,-345.f}, .vel={100.f,0.f,100.f}, .curPoly=1,
                                                .onGround=false, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=1});
    if (!lowOut.active || !lowOut.crouch) return false;
    StartTraversal(sHigh, link, false);
    sHigh.phase = TraversalPhase::AirControl;
    const auto highOut = StepTraversalFsm(sHigh, {.pos={32.f,0.f,-340.f}, .vel={100.f,0.f,100.f}, .curPoly=1,
                                                  .onGround=false, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=2});
    return highOut.active && !highOut.crouch;
}
static_assert(AirControlCrouchTucksOnThirtyTwoUnitUpwardJump());

constexpr bool ConfirmSupportAcceptsClimbedStartPolyOverlap() {
    constexpr OffMeshLink jump{.start={311.f,1185.f,1388.f}, .end={311.f,1161.f,1418.f}, .startPoly=736, .endPoly=734,
                               .takeoffSpeed=250, .type=uint8_t(OffMeshType::Jump), .bidirectional=0};
    const auto link = OrientLink(jump, 47, 736, 734);
    TraversalState sClimbed, sLow, sFar;
    StartTraversal(sClimbed, link, false);
    sClimbed.phase = TraversalPhase::ConfirmSupport;
    const auto climbedOut = StepTraversalFsm(sClimbed, {.pos={310.4f,1172.1f,1418.0f}, .vel={0.f,0.f,0.f},
                                                        .curPoly=736, .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=1});
    if (!climbedOut.succeeded || climbedOut.failed) return false;
    StartTraversal(sLow, link, false);
    sLow.phase = TraversalPhase::ConfirmSupport;
    const auto lowOut = StepTraversalFsm(sLow, {.pos={310.4f,1172.1f,1388.0f}, .vel={0.f,0.f,0.f},
                                                .curPoly=736, .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=2});
    if (!lowOut.failed || lowOut.succeeded) return false;
    StartTraversal(sFar, link, false);
    sFar.phase = TraversalPhase::ConfirmSupport;
    const auto farOut = StepTraversalFsm(sFar, {.pos={310.4f,1201.0f,1418.0f}, .vel={0.f,0.f,0.f},
                                                .curPoly=736, .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=3});
    return farOut.failed && !farOut.succeeded;
}
static_assert(ConfirmSupportAcceptsClimbedStartPolyOverlap());

constexpr bool ConfirmSupportClimbedStartOverlapRadius32() {
    constexpr OffMeshLink jump{.start={311.f,1185.f,1388.f}, .end={311.f,1161.f,1418.f}, .startPoly=736, .endPoly=734,
                               .takeoffSpeed=250, .type=uint8_t(OffMeshType::Jump), .bidirectional=0};
    const auto link = OrientLink(jump, 50, 736, 734);
    TraversalState sOk, sFar, sLow;
    StartTraversal(sOk, link, false);
    sOk.phase = TraversalPhase::ConfirmSupport;
    const auto okOut = StepTraversalFsm(sOk, {.pos={311.f,1189.f,1414.f}, .vel={0.f,0.f,0.f},
                                              .curPoly=736, .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=1});
    if (!okOut.succeeded || okOut.failed) return false;
    StartTraversal(sFar, link, false);
    sFar.phase = TraversalPhase::ConfirmSupport;
    const auto farOut = StepTraversalFsm(sFar, {.pos={311.f,1201.f,1414.f}, .vel={0.f,0.f,0.f},
                                                .curPoly=736, .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=2});
    if (!farOut.failed || farOut.succeeded) return false;
    StartTraversal(sLow, link, false);
    sLow.phase = TraversalPhase::ConfirmSupport;
    const auto lowOut = StepTraversalFsm(sLow, {.pos={311.f,1189.f,1402.f}, .vel={0.f,0.f,0.f},
                                                .curPoly=736, .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=3});
    return lowOut.failed && !lowOut.succeeded;
}
static_assert(ConfirmSupportClimbedStartOverlapRadius32());

constexpr bool ConfirmTakeoffIgnoresDownwardStairDropOnUpwardJump() {
    constexpr OffMeshLink jump{.start={-17.f,-2479.f,-438.f}, .end={-17.f,-2543.f,-392.f}, .startPoly=86, .endPoly=58,
                               .takeoffSpeed=250, .type=uint8_t(OffMeshType::CrouchJump), .bidirectional=1};
    const auto link = OrientLink(jump, 48, 86, 58);
    TraversalState s;
    StartTraversal(s, link, false);
    s.phase = TraversalPhase::ConfirmTakeoff;
    StepTraversalFsm(s, {.pos={-17.f,-2479.f,-438.f}, .vel={-12.f,-87.f,-35.f}, .curPoly=86,
                         .onGround=false, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=1});
    if (s.phase != TraversalPhase::ConfirmTakeoff) return false;
    StepTraversalFsm(s, {.pos={-17.f,-2479.f,-438.f}, .vel={-12.f,-87.f,210.f}, .curPoly=86,
                         .onGround=false, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=2});
    return s.phase == TraversalPhase::AirControl;
}
static_assert(ConfirmTakeoffIgnoresDownwardStairDropOnUpwardJump());

constexpr bool WallBlockedUpwardJumpArmsPromptly() {
    constexpr OffMeshLink jump{.start={2880.f,2464.f,-384.f}, .end={2880.f,2500.f,-352.f}, .startPoly=1, .endPoly=2,
                               .takeoffSpeed=250, .type=uint8_t(OffMeshType::Jump), .bidirectional=0};
    const auto link = OrientLink(jump, 49, 1, 2);
    TraversalState sEarly, sBlocked, sLat;
    StartTraversal(sEarly, link, false);
    sEarly.phase = TraversalPhase::BuildSpeed;
    sEarly.stateTimeSec = 0.09f; // +0.01f dt in StepTraversalFsm => 0.10f
    const auto earlyOut = StepTraversalFsm(sEarly, {.pos={2880.f,2458.f,-384.f}, .vel={0.f,0.f,0.f}, .curPoly=1,
                                                    .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=1});
    if (!earlyOut.active || earlyOut.jump || sEarly.phase != TraversalPhase::BuildSpeed) return false;
    StartTraversal(sBlocked, link, false);
    sBlocked.phase = TraversalPhase::BuildSpeed;
    sBlocked.stateTimeSec = 0.25f; // +0.01f dt in StepTraversalFsm => 0.26f
    const auto blockedOut = StepTraversalFsm(sBlocked, {.pos={2880.f,2458.f,-384.f}, .vel={0.f,0.f,0.f}, .curPoly=1,
                                                        .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=2});
    if (!blockedOut.active || !blockedOut.jump || sBlocked.phase != TraversalPhase::ArmJump) return false;
    StartTraversal(sLat, link, false);
    sLat.phase = TraversalPhase::BuildSpeed;
    sLat.stateTimeSec = 0.25f; // +0.01f dt in StepTraversalFsm => 0.26f
    const auto latOut = StepTraversalFsm(sLat, {.pos={2880.f,2458.f,-384.f}, .vel={120.f,0.f,0.f}, .curPoly=1,
                                                .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=3});
    return latOut.active && !latOut.jump && sLat.phase == TraversalPhase::BuildSpeed;
}
static_assert(WallBlockedUpwardJumpArmsPromptly());

constexpr bool UpwardLedgeBrakeClampedAtHighSpeed() {
    constexpr OffMeshLink jump{.start={655.f,2273.f,1388.f}, .end={687.f,2273.f,1411.f}, .startPoly=847, .endPoly=835,
                               .takeoffSpeed=250, .type=uint8_t(OffMeshType::Jump), .bidirectional=0};
    const auto link = OrientLink(jump, 58, 847, 835);
    TraversalState s;
    StartTraversal(s, link, false);
    s.phase = TraversalPhase::AirControl;
    const auto out = StepTraversalFsm(s, {.pos={714.f,2273.f,1428.f}, .vel={254.f,0.f,90.f},
                                          .curPoly=835, .onGround=false, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=1});
    return out.active && out.wishVelocity.x < -20.f && out.wishVelocity.x >= -30.f && out.wishVelocity.y == 0.f;
}
static_assert(UpwardLedgeBrakeClampedAtHighSpeed());

constexpr bool ConfirmSupportAcceptsWaterSplashdownUpTo72() {
    constexpr OffMeshLink jump{.start={0.f,0.f,-542.f}, .end={0.f,80.f,-608.f}, .startPoly=1, .endPoly=2,
                               .takeoffSpeed=250, .type=uint8_t(OffMeshType::Jump), .bidirectional=0};
    const auto link = OrientLink(jump, 60, 1, 2);
    TraversalState sWaterOk, sWaterFar, sDry64;
    StartTraversal(sWaterOk, link, false);
    sWaterOk.phase = TraversalPhase::ConfirmSupport;
    const auto okOut = StepTraversalFsm(sWaterOk, {.pos={0.f,144.f,-608.f}, .vel={0.f,0.f,0.f},
                                                   .curPoly=3, .onGround=true, .inWater=true, .maxSpeed=250.f, .dt=.01f, .nextSeq=1});
    if (!okOut.succeeded || okOut.failed) return false;
    StartTraversal(sWaterFar, link, false);
    sWaterFar.phase = TraversalPhase::ConfirmSupport;
    const auto farOut = StepTraversalFsm(sWaterFar, {.pos={0.f,160.f,-608.f}, .vel={0.f,0.f,0.f},
                                                     .curPoly=3, .onGround=true, .inWater=true, .maxSpeed=250.f, .dt=.01f, .nextSeq=2});
    if (!farOut.failed || farOut.succeeded) return false;
    StartTraversal(sDry64, link, false);
    sDry64.phase = TraversalPhase::ConfirmSupport;
    const auto dryOut = StepTraversalFsm(sDry64, {.pos={0.f,144.f,-608.f}, .vel={0.f,0.f,0.f},
                                                  .curPoly=3, .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=3});
    return dryOut.failed && !dryOut.succeeded;
}
static_assert(ConfirmSupportAcceptsWaterSplashdownUpTo72());

constexpr bool UpwardLedgeBrakesCoastingAt38() {
    constexpr OffMeshLink jump{.start={655.f,2273.f,1388.f}, .end={687.f,2273.f,1411.f}, .startPoly=847, .endPoly=835,
                               .takeoffSpeed=250, .type=uint8_t(OffMeshType::Jump), .bidirectional=0};
    const auto link = OrientLink(jump, 61, 847, 835);
    TraversalState sCoast38, sCoast18;
    StartTraversal(sCoast38, link, false);
    sCoast38.phase = TraversalPhase::AirControl;
    const auto out38 = StepTraversalFsm(sCoast38, {.pos={714.f,2273.f,1428.f}, .vel={38.f,0.f,90.f},
                                                   .curPoly=835, .onGround=false, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=1});
    if (!(out38.active && out38.wishVelocity.x < -1.f && out38.wishVelocity.x > -5.f)) return false;
    StartTraversal(sCoast18, link, false);
    sCoast18.phase = TraversalPhase::AirControl;
    const auto out18 = StepTraversalFsm(sCoast18, {.pos={714.f,2273.f,1428.f}, .vel={18.f,0.f,90.f},
                                                   .curPoly=835, .onGround=false, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=2});
    return out18.active && out18.wishVelocity.x == 0.f && out18.wishVelocity.y == 0.f;
}
static_assert(UpwardLedgeBrakesCoastingAt38());

constexpr bool UpwardGapJumpLaunchesWithinOneTickOfLip() {
    constexpr OffMeshLink jump{.start={-217.f,641.f,1498.f}, .end={-217.f,561.f,1519.f}, .startPoly=1, .endPoly=2,
                               .takeoffSpeed=250, .type=uint8_t(OffMeshType::Jump), .bidirectional=0};
    const auto link = OrientLink(jump, 58, 1, 2);
    TraversalState s;
    StartTraversal(s, link, false);
    s.phase = TraversalPhase::BuildSpeed;
    const auto out = StepTraversalFsm(s, {.pos={-226.3f,644.2f,1498.f}, .vel={213.f,-151.f,0.f}, .curPoly=1,
                                          .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=1});
    return out.active && out.jump && s.phase == TraversalPhase::ArmJump;
}
static_assert(UpwardGapJumpLaunchesWithinOneTickOfLip());

constexpr bool BuildSpeedAirbornePastUpwardLipTransitionsToAirControl() {
    constexpr OffMeshLink jump{.start={927.f,393.f,-59.f}, .end={927.f,337.f,-16.f}, .startPoly=1, .endPoly=2,
                               .takeoffSpeed=250, .type=uint8_t(OffMeshType::Jump), .bidirectional=0};
    const auto link = OrientLink(jump, 63, 1, 2);
    TraversalState s;
    StartTraversal(s, link, false);
    s.phase = TraversalPhase::BuildSpeed;
    const auto out = StepTraversalFsm(s, {.pos={927.f,388.f,-61.f}, .vel={200.f,-150.f,-25.f}, .curPoly=1,
                                          .onGround=false, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=1});
    return out.active && !out.jump && s.phase == TraversalPhase::AirControl && out.wishVelocity.y < 0.f;
}
static_assert(BuildSpeedAirbornePastUpwardLipTransitionsToAirControl());

constexpr bool AirborneBuildSpeedSkipsOvershootingLatBrake() {
    constexpr OffMeshLink jump{.start={183.f,337.f,68.f}, .end={183.f,289.f,130.f}, .startPoly=1, .endPoly=2,
                               .takeoffSpeed=250, .type=uint8_t(OffMeshType::CrouchJump), .bidirectional=0};
    const auto link = OrientLink(jump, 690, 1, 2);
    TraversalState s;
    StartTraversal(s, link, false);
    s.phase = TraversalPhase::BuildSpeed;
    const auto out = StepTraversalFsm(s, {.pos={206.f,332.f,68.f}, .vel={-262.f,-27.f,-5.f}, .curPoly=1,
                                          .onGround=false, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=1});
    return out.active && s.phase == TraversalPhase::BuildSpeed && out.wishVelocity.x < 0.f;
}
static_assert(AirborneBuildSpeedSkipsOvershootingLatBrake());

constexpr bool BuildSpeedSlopeBumpAboveStartStaysInBuildSpeed() {
    constexpr OffMeshLink jump{.start={3248.f,-2064.f,-576.f}, .end={3248.f,-2024.f,-513.9f}, .startPoly=1, .endPoly=2,
                               .takeoffSpeed=250, .type=uint8_t(OffMeshType::CrouchJump), .bidirectional=1};
    const auto link = OrientLink(jump, 626, 1, 2);
    TraversalState s;
    StartTraversal(s, link, false);
    s.phase = TraversalPhase::BuildSpeed;
    const auto out = StepTraversalFsm(s, {.pos={3232.9f,-2051.8f,-543.5f}, .vel={147.f,-77.f,-36.f}, .curPoly=1,
                                          .onGround=false, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=1});
    return out.active && s.phase == TraversalPhase::BuildSpeed;
}
static_assert(BuildSpeedSlopeBumpAboveStartStaysInBuildSpeed());

constexpr bool WaterSurfaceAtLadderFaceDoesNotHoldJump() {
    constexpr OffMeshLink ladder{.start={-2891.5f,-2206.f,527.f}, .end={-2891.5f,-2224.f,1675.8f},
                                 .startPoly=1, .endPoly=2, .takeoffSpeed=200,
                                 .type=uint8_t(OffMeshType::Ladder), .bidirectional=1};
    const auto link = OrientLink(ladder, 3, 1, 2);
    TraversalState sFace, sSub, sFar, sHigh;
    StartTraversal(sFace, link, false);
    sFace.phase = TraversalPhase::LadderClimb;
    const auto faceOut = StepTraversalFsm(sFace, {.pos={-2891.5f,-2203.f,494.f}, .vel={0.f,0.f,0.f},
                                                  .curPoly=1, .onGround=false, .inWater=true,
                                                  .maxSpeed=250.f, .dt=.01f, .nextSeq=1, .onLadder=false, .submerged=false});
    if (!(faceOut.active && !faceOut.jump && faceOut.wishVelocity.y < 0.f && faceOut.aimPos.z > 600.f)) return false;
    StartTraversal(sSub, link, false);
    sSub.phase = TraversalPhase::LadderClimb;
    const auto subOut = StepTraversalFsm(sSub, {.pos={-2891.5f,-2203.f,494.f}, .vel={0.f,0.f,0.f},
                                                .curPoly=1, .onGround=false, .inWater=true,
                                                .maxSpeed=250.f, .dt=.01f, .nextSeq=2, .onLadder=false, .submerged=true});
    if (!subOut.jump) return false;
    StartTraversal(sFar, link, false);
    sFar.phase = TraversalPhase::LadderClimb;
    const auto farOut = StepTraversalFsm(sFar, {.pos={-2891.5f,-2180.f,494.f}, .vel={0.f,0.f,0.f},
                                                .curPoly=1, .onGround=false, .inWater=true,
                                                .maxSpeed=250.f, .dt=.01f, .nextSeq=3, .onLadder=false, .submerged=false});
    if (!farOut.jump) return false;
    StartTraversal(sHigh, link, false);
    sHigh.phase = TraversalPhase::LadderClimb;
    const auto highOut = StepTraversalFsm(sHigh, {.pos={-2891.5f,-2203.f,450.f}, .vel={0.f,0.f,0.f},
                                                  .curPoly=1, .onGround=false, .inWater=true,
                                                  .maxSpeed=250.f, .dt=.01f, .nextSeq=4, .onLadder=false, .submerged=false});
    return highOut.jump;
}
static_assert(WaterSurfaceAtLadderFaceDoesNotHoldJump());

constexpr bool WaterExitJumpWaitsUntilCloseToStart() {
    constexpr OffMeshLink jump{.start={2840.f,-2376.f,-608.f}, .end={2840.f,-2304.f,-576.f}, .startPoly=1, .endPoly=2,
                               .takeoffSpeed=250, .type=uint8_t(OffMeshType::Jump), .bidirectional=0};
    const auto link = OrientLink(jump, 337, 1, 2);
    TraversalState sFarSurf, sFarSub, sFarDeep, sNear;
    StartTraversal(sFarSurf, link, true);
    sFarSurf.phase = TraversalPhase::BuildSpeed;
    const auto farSurfOut = StepTraversalFsm(sFarSurf, {.pos={2840.f,-2420.f,-595.f}, .vel={0.f,120.f,0.f},
                                                        .curPoly=1, .onGround=false, .inWater=true, .maxSpeed=250.f,
                                                        .dt=.01f, .nextSeq=1, .submerged=false});
    if (!farSurfOut.active || farSurfOut.jump || sFarSurf.phase != TraversalPhase::BuildSpeed) return false;
    StartTraversal(sFarSub, link, true);
    sFarSub.phase = TraversalPhase::BuildSpeed;
    const auto farSubOut = StepTraversalFsm(sFarSub, {.pos={2840.f,-2420.f,-595.f}, .vel={0.f,120.f,0.f},
                                                      .curPoly=1, .onGround=false, .inWater=true, .maxSpeed=250.f,
                                                      .dt=.01f, .nextSeq=2, .submerged=true});
    if (!farSubOut.active || !farSubOut.jump || sFarSub.phase != TraversalPhase::BuildSpeed) return false;
    StartTraversal(sFarDeep, link, true);
    sFarDeep.phase = TraversalPhase::BuildSpeed;
    const auto farDeepOut = StepTraversalFsm(sFarDeep, {.pos={2840.f,-2420.f,-632.f}, .vel={0.f,120.f,0.f},
                                                        .curPoly=1, .onGround=false, .inWater=true, .maxSpeed=250.f,
                                                        .dt=.01f, .nextSeq=3, .submerged=false});
    if (!farDeepOut.active || !farDeepOut.jump || sFarDeep.phase != TraversalPhase::BuildSpeed) return false;
    StartTraversal(sNear, link, true);
    sNear.phase = TraversalPhase::BuildSpeed;
    const auto nearOut = StepTraversalFsm(sNear, {.pos={2840.f,-2396.f,-595.f}, .vel={0.f,120.f,0.f},
                                                  .curPoly=1, .onGround=false, .inWater=true, .maxSpeed=250.f,
                                                  .dt=.01f, .nextSeq=4, .submerged=false});
    return nearOut.active && nearOut.jump && sNear.phase == TraversalPhase::ArmJump;
}
static_assert(WaterExitJumpWaitsUntilCloseToStart());

constexpr bool BuildSpeedCompletesWhenAlreadyLandedOnEndPoly() {
    constexpr OffMeshLink jump{.start={2840.f,-2376.f,-608.f}, .end={2840.f,-2304.f,-576.f}, .startPoly=1, .endPoly=2,
                               .takeoffSpeed=250, .type=uint8_t(OffMeshType::Jump), .bidirectional=0};
    const auto link = OrientLink(jump, 338, 1, 2);
    TraversalState s;
    StartTraversal(s, link, false);
    s.phase = TraversalPhase::BuildSpeed;
    const auto out = StepTraversalFsm(s, {.pos={2840.f,-2304.f,-576.f}, .vel={0.f,0.f,0.f},
                                          .curPoly=2, .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=1});
    return out.succeeded && !out.active;
}
static_assert(BuildSpeedCompletesWhenAlreadyLandedOnEndPoly());

constexpr bool UpwardRampJumpClimbsToStartHeightBeforeJumping() {
    constexpr OffMeshLink jump{.start={-33.f,-2471.f,-438.f}, .end={-33.f,-2447.f,-392.f}, .startPoly=1, .endPoly=2,
                               .takeoffSpeed=250, .type=uint8_t(OffMeshType::CrouchJump), .bidirectional=0};
    const auto link = OrientLink(jump, 601, 1, 2);
    TraversalState sLow, sHigh;
    StartTraversal(sLow, link, false);
    sLow.phase = TraversalPhase::BuildSpeed;
    const auto lowOut = StepTraversalFsm(sLow, {.pos={-27.f,-2446.f,-454.f}, .vel={0.f,0.f,0.f}, .curPoly=1,
                                                .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=1});
    if (!lowOut.active || lowOut.jump || sLow.phase != TraversalPhase::BuildSpeed || !(lowOut.wishVelocity.y < 0.f)) return false;
    StartTraversal(sHigh, link, false);
    sHigh.phase = TraversalPhase::BuildSpeed;
    const auto highOut = StepTraversalFsm(sHigh, {.pos={-33.f,-2465.f,-440.f}, .vel={0.f,50.f,0.f}, .curPoly=1,
                                                  .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=2});
    return highOut.active && highOut.jump && sHigh.phase == TraversalPhase::ArmJump;
}
static_assert(UpwardRampJumpClimbsToStartHeightBeforeJumping());

constexpr bool LongGapEdgeCrossJumpsOnLastGroundTick() {
    constexpr OffMeshLink jump{.start={215.f,-175.f,-66.f}, .end={215.f,17.f,-111.f}, .startPoly=1, .endPoly=2,
                               .takeoffSpeed=250, .type=uint8_t(OffMeshType::Jump), .bidirectional=0};
    const auto link = OrientLink(jump, 602, 1, 2);
    TraversalState s;
    StartTraversal(s, link, false);
    s.phase = TraversalPhase::BuildSpeed;
    const auto out = StepTraversalFsm(s, {.pos={228.f,-195.f,-67.f}, .vel={-127.f,229.f,0.f}, .curPoly=1,
                                          .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=1});
    return out.active && out.jump && s.phase == TraversalPhase::ArmJump;
}
static_assert(LongGapEdgeCrossJumpsOnLastGroundTick());

constexpr bool UpwardGapJumpDoesNotFireWallBlockedUpAtZeroForwardSpeed() {
    constexpr OffMeshLink gapJump{.start={-305.f,393.f,-59.f}, .end={-305.f,337.f,-16.f}, .startPoly=1, .endPoly=2,
                                  .takeoffSpeed=250, .type=uint8_t(OffMeshType::Jump), .bidirectional=0};
    const auto gapLink = OrientLink(gapJump, 603, 1, 2);
    TraversalState sGap;
    StartTraversal(sGap, gapLink, false);
    sGap.phase = TraversalPhase::BuildSpeed;
    sGap.stateTimeSec = 0.30f;
    const auto gapOut = StepTraversalFsm(sGap, {.pos={-308.f,394.f,-59.f}, .vel={45.f,1.f,0.f}, .curPoly=1,
                                                .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=1});
    if (!gapOut.active || gapOut.jump || sGap.phase != TraversalPhase::BuildSpeed) return false;
    constexpr OffMeshLink wallJump{.start={-305.f,393.f,-59.f}, .end={-305.f,369.f,-16.f}, .startPoly=1, .endPoly=2,
                                   .takeoffSpeed=250, .type=uint8_t(OffMeshType::Jump), .bidirectional=0};
    const auto wallLink = OrientLink(wallJump, 604, 1, 2);
    TraversalState sWall;
    StartTraversal(sWall, wallLink, false);
    sWall.phase = TraversalPhase::BuildSpeed;
    sWall.stateTimeSec = 0.30f;
    const auto wallOut = StepTraversalFsm(sWall, {.pos={-308.f,394.f,-59.f}, .vel={45.f,1.f,0.f}, .curPoly=1,
                                                  .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=2});
    return wallOut.active && wallOut.jump && sWall.phase == TraversalPhase::ArmJump;
}
static_assert(UpwardGapJumpDoesNotFireWallBlockedUpAtZeroForwardSpeed());

constexpr bool TightUpCrouchDoesNotLaunchWhileMovingBackward() {
    constexpr OffMeshLink jump{.start={-33.f,-2471.f,-438.f}, .end={-33.f,-2447.f,-392.f}, .startPoly=1, .endPoly=2,
                               .takeoffSpeed=250, .type=uint8_t(OffMeshType::CrouchJump), .bidirectional=0};
    auto link = OrientLink(jump, 605, 1, 2);
    link.crouchStart = true;
    TraversalState sBack, sFwd;
    StartTraversal(sBack, link, false);
    sBack.phase = TraversalPhase::BuildSpeed;
    sBack.stateTimeSec = 0.50f;
    const auto backOut = StepTraversalFsm(sBack, {.pos={-31.f,-2468.f,-438.f}, .vel={-52.f,-36.f,0.f}, .curPoly=1,
                                                  .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=1});
    if (!backOut.active || backOut.jump || sBack.phase != TraversalPhase::BuildSpeed) return false;
    StartTraversal(sFwd, link, false);
    sFwd.phase = TraversalPhase::BuildSpeed;
    sFwd.stateTimeSec = 0.50f;
    const auto fwdOut = StepTraversalFsm(sFwd, {.pos={-31.f,-2468.f,-438.f}, .vel={10.f,10.f,0.f}, .curPoly=1,
                                                .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=2});
    return fwdOut.active && fwdOut.jump && sFwd.phase == TraversalPhase::ArmJump;
}
static_assert(TightUpCrouchDoesNotLaunchWhileMovingBackward());

constexpr bool UpwardJumpPastEndDoesNotFullThrottleSlingshot() {
    constexpr OffMeshLink jump{.start={1416.f,3072.f,-512.f}, .end={1416.f,3112.f,-450.f}, .startPoly=1, .endPoly=2,
                               .takeoffSpeed=250, .type=uint8_t(OffMeshType::Jump), .bidirectional=0};
    const auto link = OrientLink(jump, 606, 1, 2);
    TraversalState sPast, sShort;
    StartTraversal(sPast, link, false);
    sPast.phase = TraversalPhase::AirControl;
    const auto pastOut = StepTraversalFsm(sPast, {.pos={1437.f,3126.f,-455.f}, .vel={0.f,120.f,50.f}, .curPoly=99,
                                                  .onGround=false, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=1});
    if (!pastOut.active || pastOut.wishVelocity.x != 0.f || pastOut.wishVelocity.y != 0.f || pastOut.wishVelocity.z != 0.f)
        return false;
    StartTraversal(sShort, link, false);
    sShort.phase = TraversalPhase::AirControl;
    const auto shortOut = StepTraversalFsm(sShort, {.pos={1416.f,3090.f,-470.f}, .vel={0.f,120.f,50.f}, .curPoly=99,
                                                    .onGround=false, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=2});
    return shortOut.active && shortOut.wishVelocity.y > 240.f;
}
static_assert(UpwardJumpPastEndDoesNotFullThrottleSlingshot());

constexpr bool MaxRangeJumpEdgeCrossJumpsWithinOneBrainTick() {
    constexpr OffMeshLink jump{.start={2266.f,166.f,1898.f}, .end={2122.f,278.f,1902.f}, .startPoly=1, .endPoly=2,
                               .takeoffSpeed=250, .type=uint8_t(OffMeshType::Jump), .bidirectional=0};
    const auto link = OrientLink(jump, 607, 1, 2);
    TraversalState s;
    StartTraversal(s, link, false);
    s.phase = TraversalPhase::BuildSpeed;
    const auto out = StepTraversalFsm(s, {.pos={2281.f,168.f,1898.f}, .vel={-273.f,7.f,0.f}, .curPoly=1,
                                          .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=1});
    return out.active && out.jump && s.phase == TraversalPhase::ArmJump;
}
static_assert(MaxRangeJumpEdgeCrossJumpsWithinOneBrainTick());

constexpr bool LongJumpConfirmSupportAcceptsBaseOfSlopedLandingRamp() {
    constexpr OffMeshLink longLink{.start={2266.f,166.f,1898.f}, .end={2154.f,310.f,1922.9f}, .startPoly=1, .endPoly=2,
                                   .takeoffSpeed=250, .type=uint8_t(OffMeshType::CrouchJump), .bidirectional=0};
    const auto link = OrientLink(longLink, 608, 1, 2);
    TraversalState sLong;
    StartTraversal(sLong, link, false);
    sLong.phase = TraversalPhase::ConfirmSupport;
    const auto longOut = StepTraversalFsm(sLong, {.pos={2150.f,290.f,1898.f}, .vel={0.f,0.f,0.f}, .curPoly=887,
                                                  .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=1});
    if (!longOut.succeeded || longOut.failed) return false;

    constexpr OffMeshLink shortLink{.start={0.f,0.f,0.f}, .end={32.f,0.f,25.f}, .startPoly=1, .endPoly=2,
                                    .takeoffSpeed=250, .type=uint8_t(OffMeshType::Jump), .bidirectional=0};
    const auto sLink = OrientLink(shortLink, 609, 1, 2);
    TraversalState sShort;
    StartTraversal(sShort, sLink, false);
    sShort.phase = TraversalPhase::ConfirmSupport;
    const auto shortOut = StepTraversalFsm(sShort, {.pos={32.f,0.f,0.f}, .vel={0.f,0.f,0.f}, .curPoly=887,
                                                    .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=2});
    return shortOut.failed && !shortOut.succeeded;
}
static_assert(LongJumpConfirmSupportAcceptsBaseOfSlopedLandingRamp());

constexpr bool UpwardVentJumpCompletesWhenAlreadyPastThinEndPoly() {
    constexpr OffMeshLink jump{.start={311.f,1185.f,1388.f}, .end={311.f,1161.f,1418.f}, .startPoly=1, .endPoly=2,
                               .takeoffSpeed=250, .type=uint8_t(OffMeshType::CrouchJump), .bidirectional=0};
    const auto link = OrientLink(jump, 610, 1, 2);
    TraversalState sPast, sLow, sInvalid, sStart;
    StartTraversal(sPast, link, false);
    sPast.phase = TraversalPhase::ConfirmTakeoff;
    const auto pastOut = StepTraversalFsm(sPast, {.pos={310.f,1130.f,1418.f}, .vel={0.f,0.f,0.f}, .curPoly=3,
                                                  .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=1});
    if (!pastOut.succeeded || pastOut.active) return false;
    StartTraversal(sLow, link, false);
    sLow.phase = TraversalPhase::ConfirmTakeoff;
    const auto lowOut = StepTraversalFsm(sLow, {.pos={310.f,1130.f,1388.f}, .vel={0.f,0.f,0.f}, .curPoly=3,
                                                .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=2});
    if (!lowOut.active || lowOut.succeeded) return false;
    StartTraversal(sInvalid, link, false);
    sInvalid.phase = TraversalPhase::ConfirmTakeoff;
    const auto invalidOut = StepTraversalFsm(sInvalid, {.pos={310.f,1130.f,1418.f}, .vel={0.f,0.f,0.f}, .curPoly=kInvalidPoly,
                                                        .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=3});
    if (!invalidOut.active || invalidOut.succeeded) return false;
    StartTraversal(sStart, link, false);
    sStart.phase = TraversalPhase::ConfirmTakeoff;
    const auto startOut = StepTraversalFsm(sStart, {.pos={310.f,1130.f,1418.f}, .vel={0.f,0.f,0.f}, .curPoly=1,
                                                    .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=4});
    return startOut.active && !startOut.succeeded;
}
static_assert(UpwardVentJumpCompletesWhenAlreadyPastThinEndPoly());

constexpr bool ActiveLadderClimbExtendsTotalTimeout() {
    constexpr OffMeshLink ladder{.start={984.f,-3231.f,945.f}, .end={984.f,-3249.f,1263.5f}, .startPoly=1, .endPoly=2,
                                 .takeoffSpeed=200, .type=uint8_t(OffMeshType::Ladder), .bidirectional=0};
    const auto link = OrientLink(ladder, 611, 1, 2);
    auto run = [&](float totalTime, bool onLadder, Vec3 vel) {
        TraversalState s;
        StartTraversal(s, link, false);
        s.phase = TraversalPhase::LadderClimb;
        s.totalTimeSec = totalTime;
        return StepTraversalFsm(s, {.pos={984.f,-3249.f,1100.f}, .vel=vel, .curPoly=1,
                                    .onGround=false, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=1, .onLadder=onLadder});
    };
    const auto climbing = run(8.0f, true, {0.f,0.f,200.f});
    if (!climbing.active || climbing.failed) return false;
    const auto stalled = run(8.0f, true, {0.f,0.f,0.f});
    if (!stalled.failed) return false;
    const auto offLadder = run(8.0f, false, {0.f,0.f,200.f});
    if (!offLadder.failed) return false;
    const auto overCap = run(16.0f, true, {0.f,0.f,200.f});
    return overCap.failed;
}
static_assert(ActiveLadderClimbExtendsTotalTimeout());

constexpr bool UpwardLipEdgeUrgentJumpsBeforeWalkingOffCliff() {
    constexpr OffMeshLink jump{.start={47.f,361.f,33.f}, .end={127.f,361.f,54.f}, .startPoly=1, .endPoly=2,
                               .takeoffSpeed=250, .type=uint8_t(OffMeshType::Jump), .bidirectional=0};
    const auto link = OrientLink(jump, 612, 1, 2);
    TraversalState sUrgent, sSideways;
    StartTraversal(sUrgent, link, false);
    sUrgent.phase = TraversalPhase::BuildSpeed;
    sUrgent.stateTimeSec = 0.10f;
    const auto urgentOut = StepTraversalFsm(sUrgent, {.pos={39.f,368.f,26.f}, .vel={103.f,88.f,0.f}, .curPoly=1,
                                                      .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=1});
    if (!urgentOut.active || !urgentOut.jump || sUrgent.phase != TraversalPhase::ArmJump) return false;

    StartTraversal(sSideways, link, false);
    sSideways.phase = TraversalPhase::BuildSpeed;
    sSideways.stateTimeSec = 0.10f;
    const auto sideOut = StepTraversalFsm(sSideways, {.pos={39.f,368.f,26.f}, .vel={40.f,180.f,0.f}, .curPoly=1,
                                                      .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=2});
    return sideOut.active && !sideOut.jump && sSideways.phase == TraversalPhase::BuildSpeed;
}
static_assert(UpwardLipEdgeUrgentJumpsBeforeWalkingOffCliff());

constexpr bool HighWideUpwardJumpWaitsForBallisticSpeed() {
    constexpr OffMeshLink jump{.start={-1.f,281.f,36.9f}, .end={63.f,281.f,80.6f}, .startPoly=1, .endPoly=2,
                               .takeoffSpeed=250, .type=uint8_t(OffMeshType::Jump), .bidirectional=0};
    const auto link = OrientLink(jump, 613, 1, 2);
    TraversalState sSlow, sFast;
    StartTraversal(sSlow, link, false);
    sSlow.phase = TraversalPhase::BuildSpeed;
    sSlow.stateTimeSec = 0.10f;
    const auto slowOut = StepTraversalFsm(sSlow, {.pos={5.f,276.f,37.f}, .vel={72.f,20.f,0.f}, .curPoly=1,
                                                  .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=1});
    if (!slowOut.active || slowOut.jump || sSlow.phase != TraversalPhase::BuildSpeed) return false;

    StartTraversal(sFast, link, false);
    sFast.phase = TraversalPhase::BuildSpeed;
    sFast.stateTimeSec = 0.10f;
    const auto fastOut = StepTraversalFsm(sFast, {.pos={5.f,276.f,37.f}, .vel={130.f,20.f,0.f}, .curPoly=1,
                                                  .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=2});
    return fastOut.active && fastOut.jump && sFast.phase == TraversalPhase::ArmJump;
}
static_assert(HighWideUpwardJumpWaitsForBallisticSpeed());

constexpr bool BeveledCliffLipDoesNotTriggerNeedTakeoffHeight() {
    constexpr OffMeshLink jump{.start={591.f,361.f,34.6f}, .end={511.f,361.f,54.f}, .startPoly=1, .endPoly=2,
                               .takeoffSpeed=250, .type=uint8_t(OffMeshType::Jump), .bidirectional=0};
    const auto link = OrientLink(jump, 614, 1, 2);
    TraversalState sLip, sDeep;
    StartTraversal(sLip, link, false);
    sLip.phase = TraversalPhase::BuildSpeed;
    sLip.stateTimeSec = 0.10f;
    const auto lipOut = StepTraversalFsm(sLip, {.pos={596.f,376.f,25.f}, .vel={-112.f,-96.f,0.f}, .curPoly=1,
                                                .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=1});
    if (!lipOut.active || !lipOut.jump || sLip.phase != TraversalPhase::ArmJump) return false;

    StartTraversal(sDeep, link, false);
    sDeep.phase = TraversalPhase::BuildSpeed;
    sDeep.stateTimeSec = 0.10f;
    const auto deepOut = StepTraversalFsm(sDeep, {.pos={596.f,376.f,20.f}, .vel={-112.f,-96.f,0.f}, .curPoly=1,
                                                  .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=2});
    return !deepOut.jump && sDeep.phase == TraversalPhase::BuildSpeed;
}
static_assert(BeveledCliffLipDoesNotTriggerNeedTakeoffHeight());

constexpr bool MaxRangeJumpDoesNotFireSlowThirtyFivePercentEdgeCross() {
    constexpr OffMeshLink jump{.start={2154.f,278.f,1898.f}, .end={2330.f,206.f,1898.f}, .startPoly=1, .endPoly=2,
                               .takeoffSpeed=250, .type=uint8_t(OffMeshType::Jump), .bidirectional=0};
    const auto link = OrientLink(jump, 615, 1, 2);
    TraversalState sSlow, sFast;
    StartTraversal(sSlow, link, false);
    sSlow.phase = TraversalPhase::BuildSpeed;
    sSlow.stateTimeSec = 0.10f;
    const auto slowOut = StepTraversalFsm(sSlow, {.pos={2161.f,302.f,1898.f}, .vel={92.f,-54.f,0.f}, .curPoly=1,
                                                  .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=1});
    if (slowOut.jump || sSlow.phase != TraversalPhase::BuildSpeed) return false;

    StartTraversal(sFast, link, false);
    sFast.phase = TraversalPhase::BuildSpeed;
    sFast.stateTimeSec = 0.10f;
    const auto fastOut = StepTraversalFsm(sFast, {.pos={2161.f,302.f,1898.f}, .vel={180.f,-74.f,0.f}, .curPoly=1,
                                                  .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=2});
    return fastOut.active && fastOut.jump && sFast.phase == TraversalPhase::ArmJump;
}
static_assert(MaxRangeJumpDoesNotFireSlowThirtyFivePercentEdgeCross());

constexpr bool AirControlUpwardJumpKeepsPushingAboveLedgeUntilPastEnd() {
    constexpr OffMeshLink jump{.start={-33.f,-2471.f,-438.f}, .end={-33.f,-2447.f,-392.f}, .startPoly=1, .endPoly=2,
                               .takeoffSpeed=250, .type=uint8_t(OffMeshType::Jump), .bidirectional=0};
    const auto link = OrientLink(jump, 616, 1, 2);
    TraversalState sPush, sPast;
    StartTraversal(sPush, link, false);
    sPush.phase = TraversalPhase::AirControl;
    const auto pushOut = StepTraversalFsm(sPush, {.pos={-46.f,-2450.f,-376.f}, .vel={52.f,9.f,44.f}, .curPoly=1,
                                                  .onGround=false, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=1});
    if (!(pushOut.wishVelocity.y > 0.f)) return false;

    StartTraversal(sPast, link, false);
    sPast.phase = TraversalPhase::AirControl;
    const auto pastOut = StepTraversalFsm(sPast, {.pos={-33.f,-2445.f,-376.f}, .vel={52.f,9.f,44.f}, .curPoly=1,
                                                  .onGround=false, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=2});
    return pastOut.wishVelocity.y == 0.f;
}
static_assert(AirControlUpwardJumpKeepsPushingAboveLedgeUntilPastEnd());

constexpr bool HighWideCliffEdgeUrgentJumpsBeforeWalkingOff() {
    constexpr OffMeshLink jump{.start={607.f,281.f,37.5f}, .end={543.f,281.f,95.6f}, .startPoly=1, .endPoly=2,
                               .takeoffSpeed=250, .type=uint8_t(OffMeshType::Jump), .bidirectional=0};
    const auto link = OrientLink(jump, 617, 1, 2);
    TraversalState sEdge, sSlow;
    StartTraversal(sEdge, link, false);
    sEdge.phase = TraversalPhase::BuildSpeed;
    sEdge.stateTimeSec = 0.10f;
    const auto edgeOut = StepTraversalFsm(sEdge, {.pos={604.f,294.f,33.f}, .vel={-79.f,-57.f,0.f}, .curPoly=1,
                                                  .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=1});
    if (!edgeOut.active || !edgeOut.jump || sEdge.phase != TraversalPhase::ArmJump) return false;

    StartTraversal(sSlow, link, false);
    sSlow.phase = TraversalPhase::BuildSpeed;
    sSlow.stateTimeSec = 0.10f;
    const auto slowOut = StepTraversalFsm(sSlow, {.pos={604.f,294.f,33.f}, .vel={-50.f,-20.f,0.f}, .curPoly=1,
                                                  .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=2});
    return !slowOut.jump && sSlow.phase == TraversalPhase::BuildSpeed;
}
static_assert(HighWideCliffEdgeUrgentJumpsBeforeWalkingOff());

constexpr bool ConfirmSupportAcceptsUpperPlatformLandingBetweenStartAndEnd() {
    constexpr OffMeshLink jump{.start={335.f,2369.f,1388.f}, .end={335.f,2305.f,1411.f}, .startPoly=1, .endPoly=2,
                               .takeoffSpeed=250, .type=uint8_t(OffMeshType::Jump), .bidirectional=0};
    const auto link = OrientLink(jump, 618, 1, 2);
    TraversalState sOk, sBehind, sLow;
    StartTraversal(sOk, link, false);
    sOk.phase = TraversalPhase::ConfirmSupport;
    const auto okOut = StepTraversalFsm(sOk, {.pos={336.f,2362.f,1411.f}, .vel={0.f,0.f,0.f}, .curPoly=1,
                                              .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=1});
    if (!okOut.succeeded || okOut.failed) return false;

    StartTraversal(sBehind, link, false);
    sBehind.phase = TraversalPhase::ConfirmSupport;
    const auto behindOut = StepTraversalFsm(sBehind, {.pos={336.f,2375.f,1411.f}, .vel={0.f,0.f,0.f}, .curPoly=1,
                                                      .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=2});
    if (!behindOut.failed) return false;

    StartTraversal(sLow, link, false);
    sLow.phase = TraversalPhase::ConfirmSupport;
    const auto lowOut = StepTraversalFsm(sLow, {.pos={336.f,2362.f,1404.f}, .vel={0.f,0.f,0.f}, .curPoly=1,
                                                .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=3});
    return lowOut.failed;
}
static_assert(ConfirmSupportAcceptsUpperPlatformLandingBetweenStartAndEnd());

constexpr bool DownwardLongGapWaitsAtSixteenUnitsUntilNearSprintSpeed() {
    constexpr OffMeshLink jump{.start={-185.f,225.f,76.f}, .end={-17.f,225.f,34.9f}, .startPoly=1, .endPoly=2,
                               .takeoffSpeed=250, .type=uint8_t(OffMeshType::Jump), .bidirectional=0};
    const auto link = OrientLink(jump, 619, 1, 2);
    TraversalState sSlow, sFast;
    StartTraversal(sSlow, link, false);
    sSlow.phase = TraversalPhase::BuildSpeed;
    const auto slowOut = StepTraversalFsm(sSlow, {.pos={-201.f,196.f,76.f}, .vel={192.f,71.f,0.f}, .curPoly=1,
                                                  .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=1});
    if (slowOut.jump || sSlow.phase != TraversalPhase::BuildSpeed) return false;

    StartTraversal(sFast, link, false);
    sFast.phase = TraversalPhase::BuildSpeed;
    const auto fastOut = StepTraversalFsm(sFast, {.pos={-201.f,196.f,76.f}, .vel={230.f,40.f,0.f}, .curPoly=1,
                                                  .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=2});
    return fastOut.active && fastOut.jump && sFast.phase == TraversalPhase::ArmJump;
}
static_assert(DownwardLongGapWaitsAtSixteenUnitsUntilNearSprintSpeed());

constexpr bool LongJumpConfirmSupportAcceptsAdjacentUpperDeckWithinSixtyFourUnits() {
    constexpr OffMeshLink jump{.start={-145.f,577.f,1519.f}, .end={-33.f,689.f,1558.2f}, .startPoly=1, .endPoly=2,
                               .takeoffSpeed=250, .type=uint8_t(OffMeshType::Jump), .bidirectional=0};
    const auto link = OrientLink(jump, 620, 1, 2);
    TraversalState sOk, sFar;
    StartTraversal(sOk, link, false);
    sOk.phase = TraversalPhase::ConfirmSupport;
    const auto okOut = StepTraversalFsm(sOk, {.pos={-1.f,648.f,1554.f}, .vel={0.f,0.f,0.f}, .curPoly=3,
                                              .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=1});
    if (!okOut.succeeded || okOut.failed) return false;

    StartTraversal(sFar, link, false);
    sFar.phase = TraversalPhase::ConfirmSupport;
    const auto farOut = StepTraversalFsm(sFar, {.pos={20.f,640.f,1554.f}, .vel={0.f,0.f,0.f}, .curPoly=3,
                                                .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=2});
    return farOut.failed;
}
static_assert(LongJumpConfirmSupportAcceptsAdjacentUpperDeckWithinSixtyFourUnits());

constexpr bool AirControlUpwardJumpUsesOrthogonalAirStrafeWhenOffAxis() {
    constexpr OffMeshLink jump{.start={-145.f,577.f,1519.f}, .end={-33.f,689.f,1558.2f}, .startPoly=1, .endPoly=2,
                               .takeoffSpeed=250, .type=uint8_t(OffMeshType::Jump), .bidirectional=0};
    const auto link = OrientLink(jump, 621, 1, 2);
    TraversalState sOff, sAlign, sSlow;
    StartTraversal(sOff, link, false);
    sOff.phase = TraversalPhase::AirControl;
    const Vec3 vOff{115.f, 187.f, 208.f};
    const auto offOut = StepTraversalFsm(sOff, {.pos={-141.f,587.f,1555.f}, .vel=vOff, .curPoly=1,
                                                .onGround=false, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=1});
    const Vec3 wOff = offOut.wishVelocity;
    const float vwOff = vOff.x * wOff.x + vOff.y * wOff.y;
    if (vwOff <= -1.f || vwOff >= 1.f || !(wOff.x > 0.f && wOff.y < 0.f)) return false;

    StartTraversal(sAlign, link, false);
    sAlign.phase = TraversalPhase::AirControl;
    const auto alignOut = StepTraversalFsm(sAlign, {.pos={-141.f,581.f,1555.f}, .vel={160.f,160.f,208.f}, .curPoly=1,
                                                    .onGround=false, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=2});
    if (!(alignOut.wishVelocity.x > 0.f && alignOut.wishVelocity.y > 0.f)) return false;

    StartTraversal(sSlow, link, false);
    sSlow.phase = TraversalPhase::AirControl;
    const auto slowOut = StepTraversalFsm(sSlow, {.pos={-141.f,587.f,1555.f}, .vel={10.f,15.f,208.f}, .curPoly=1,
                                                  .onGround=false, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=3});
    return slowOut.wishVelocity.x > 0.f && slowOut.wishVelocity.y > 0.f;
}
static_assert(AirControlUpwardJumpUsesOrthogonalAirStrafeWhenOffAxis());

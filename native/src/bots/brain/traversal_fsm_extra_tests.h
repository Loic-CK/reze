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

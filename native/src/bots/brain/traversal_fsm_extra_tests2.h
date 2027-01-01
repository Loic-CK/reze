#pragma once

constexpr bool AirControlShortUpwardHopUsesDirectSteerNotOrthogonalStrafe() {
    constexpr OffMeshLink jump{.start={-33.f,-2471.f,-438.f}, .end={-33.f,-2447.f,-392.f}, .startPoly=1, .endPoly=2,
                               .takeoffSpeed=250, .type=uint8_t(OffMeshType::Jump), .bidirectional=0};
    const auto link = OrientLink(jump, 622, 1, 2);
    TraversalState s;
    StartTraversal(s, link, false);
    s.phase = TraversalPhase::AirControl;
    const Vec3 vel{-21.f, 84.f, 150.f};
    const auto out = StepTraversalFsm(s, {.pos={-42.f,-2455.f,-380.f}, .vel=vel, .curPoly=1,
                                          .onGround=false, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=1});
    const Vec3 w = out.wishVelocity;
    const float vw = vel.x * w.x + vel.y * w.y;
    const float absVw = vw < 0.f ? -vw : vw;
    return out.active && w.x > 0.f && w.y > 0.f && absVw > 1.f;
}
static_assert(AirControlShortUpwardHopUsesDirectSteerNotOrthogonalStrafe());

constexpr bool MaxRangeJumpDivergingAtSixUnitsJumpsWhenAtSixtyTwoPercentSpeed() {
    constexpr OffMeshLink jump{.start={-145.f,577.f,1519.f}, .end={-33.f,689.f,1558.2f}, .startPoly=1, .endPoly=2,
                               .takeoffSpeed=250, .type=uint8_t(OffMeshType::Jump), .bidirectional=0};
    const auto link = OrientLink(jump, 623, 1, 2);
    TraversalState sFast, sSlow;
    StartTraversal(sFast, link, false);
    sFast.phase = TraversalPhase::BuildSpeed;
    const auto fastOut = StepTraversalFsm(sFast, {.pos={-133.f,568.f,1519.f}, .vel={227.f,90.f,0.f}, .curPoly=1,
                                                  .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=1});
    if (!fastOut.active || !fastOut.jump || sFast.phase != TraversalPhase::ArmJump) return false;

    StartTraversal(sSlow, link, false);
    sSlow.phase = TraversalPhase::BuildSpeed;
    const auto slowOut = StepTraversalFsm(sSlow, {.pos={-133.f,568.f,1519.f}, .vel={100.f,30.f,0.f}, .curPoly=1,
                                                  .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=2});
    return slowOut.active && !slowOut.jump && sSlow.phase == TraversalPhase::BuildSpeed;
}
static_assert(MaxRangeJumpDivergingAtSixUnitsJumpsWhenAtSixtyTwoPercentSpeed());

constexpr bool BeveledCliffLipNearStartDoesNotBlockJumpForTakeoffHeight() {
    constexpr OffMeshLink jump{.start={591.f,333.f,34.6f}, .end={527.f,333.f,92.f}, .startPoly=1, .endPoly=2,
                               .takeoffSpeed=250, .type=uint8_t(OffMeshType::Jump), .bidirectional=0};
    const auto link = OrientLink(jump, 624, 1, 2);
    TraversalState sLip, sBehind;
    StartTraversal(sLip, link, false);
    sLip.phase = TraversalPhase::BuildSpeed;
    const auto lipOut = StepTraversalFsm(sLip, {.pos={590.f,347.f,20.f}, .vel={-120.f,0.f,0.f}, .curPoly=1,
                                                .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=1});
    if (!lipOut.active || !lipOut.jump || sLip.phase != TraversalPhase::ArmJump) return false;

    StartTraversal(sBehind, link, false);
    sBehind.phase = TraversalPhase::BuildSpeed;
    const auto behindOut = StepTraversalFsm(sBehind, {.pos={605.f,347.f,20.f}, .vel={-120.f,0.f,0.f}, .curPoly=1,
                                                      .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=2});
    return behindOut.active && !behindOut.jump && sBehind.phase == TraversalPhase::BuildSpeed &&
           behindOut.wishVelocity.x < 0.f && behindOut.wishVelocity.y < 0.f;
}
static_assert(BeveledCliffLipNearStartDoesNotBlockJumpForTakeoffHeight());

constexpr bool FlatShortGapJumpsAtLipWithModerateSpeedInsteadOfWalkingOff() {
    constexpr OffMeshLink jump{.start={-321.f,753.f,1464.f}, .end={-297.f,737.f,1464.f}, .startPoly=1, .endPoly=2,
                               .takeoffSpeed=250, .type=uint8_t(OffMeshType::Jump), .bidirectional=0};
    const auto link = OrientLink(jump, 625, 1, 2);
    TraversalState sMod, sSlow;
    StartTraversal(sMod, link, false);
    sMod.phase = TraversalPhase::BuildSpeed;
    const auto modOut = StepTraversalFsm(sMod, {.pos={-314.9f,772.9f,1464.f}, .vel={122.f,-115.f,0.f}, .curPoly=1,
                                                .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=1});
    if (!modOut.active || !modOut.jump || sMod.phase != TraversalPhase::ArmJump) return false;

    StartTraversal(sSlow, link, false);
    sSlow.phase = TraversalPhase::BuildSpeed;
    const auto slowOut = StepTraversalFsm(sSlow, {.pos={-314.9f,772.9f,1464.f}, .vel={30.f,-20.f,0.f}, .curPoly=1,
                                                  .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=2});
    return slowOut.active && !slowOut.jump && sSlow.phase == TraversalPhase::BuildSpeed;
}
static_assert(FlatShortGapJumpsAtLipWithModerateSpeedInsteadOfWalkingOff());

constexpr bool AlignedFastUpwardApproachJumpsBeforeStepWallAtFourteenUnits() {
    constexpr OffMeshLink jump{.start={303.f,2369.f,1388.f}, .end={303.f,2337.f,1411.f}, .startPoly=1, .endPoly=2,
                               .takeoffSpeed=250, .type=uint8_t(OffMeshType::Jump), .bidirectional=0};
    const auto link = OrientLink(jump, 626, 1, 2);
    TraversalState sFast, sSlow;
    StartTraversal(sFast, link, false);
    sFast.phase = TraversalPhase::BuildSpeed;
    const auto fastOut = StepTraversalFsm(sFast, {.pos={306.9f,2383.7f,1388.f}, .vel={41.f,-140.f,0.f}, .curPoly=1,
                                                  .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=1});
    if (!fastOut.active || !fastOut.jump || sFast.phase != TraversalPhase::ArmJump) return false;

    StartTraversal(sSlow, link, false);
    sSlow.phase = TraversalPhase::BuildSpeed;
    const auto slowOut = StepTraversalFsm(sSlow, {.pos={306.9f,2383.7f,1388.f}, .vel={0.f,-60.f,0.f}, .curPoly=1,
                                                  .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=2});
    return slowOut.active && !slowOut.jump && sSlow.phase == TraversalPhase::BuildSpeed;
}
static_assert(AlignedFastUpwardApproachJumpsBeforeStepWallAtFourteenUnits());

constexpr bool ConfirmSupportAcceptsExactHeightUpperDeckAtThirtyTwoUnitLateralOffset() {
    constexpr OffMeshLink jump{.start={887.f,257.f,32.f}, .end={887.f,209.f,76.f}, .startPoly=1, .endPoly=2,
                               .takeoffSpeed=250, .type=uint8_t(OffMeshType::Jump), .bidirectional=0};
    const auto link = OrientLink(jump, 627, 1, 2);
    TraversalState sOk, sFar;
    StartTraversal(sOk, link, false);
    sOk.phase = TraversalPhase::ConfirmSupport;
    const auto okOut = StepTraversalFsm(sOk, {.pos={862.f,233.f,76.f}, .vel={}, .curPoly=1,
                                              .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=1});
    if (!okOut.succeeded || okOut.failed) return false;

    StartTraversal(sFar, link, false);
    sFar.phase = TraversalPhase::ConfirmSupport;
    const auto farOut = StepTraversalFsm(sFar, {.pos={850.f,233.f,76.f}, .vel={}, .curPoly=1,
                                                .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=2});
    return farOut.failed;
}
static_assert(ConfirmSupportAcceptsExactHeightUpperDeckAtThirtyTwoUnitLateralOffset());

constexpr bool FlatShortGapSpeedLeadLaunchesAtEightUnitsBeforeWalkingOff() {
    constexpr OffMeshLink jump{.start={-321.f,753.f,1464.f}, .end={-289.f,729.f,1464.f}, .startPoly=1, .endPoly=2,
                               .takeoffSpeed=250, .type=uint8_t(OffMeshType::Jump), .bidirectional=0};
    const auto link = OrientLink(jump, 628, 1, 2);
    TraversalState sFast, sSlow;
    StartTraversal(sFast, link, false);
    sFast.phase = TraversalPhase::BuildSpeed;
    const auto fastOut = StepTraversalFsm(sFast, {.pos={-315.1f,774.7f,1464.f}, .vel={121.f,-113.f,0.f}, .curPoly=1,
                                                  .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=1});
    if (!fastOut.active || !fastOut.jump || sFast.phase != TraversalPhase::ArmJump) return false;

    StartTraversal(sSlow, link, false);
    sSlow.phase = TraversalPhase::BuildSpeed;
    const auto slowOut = StepTraversalFsm(sSlow, {.pos={-315.1f,774.7f,1464.f}, .vel={70.f,-52.f,0.f}, .curPoly=1,
                                                  .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=2});
    return slowOut.active && !slowOut.jump && sSlow.phase == TraversalPhase::BuildSpeed;
}
static_assert(FlatShortGapSpeedLeadLaunchesAtEightUnitsBeforeWalkingOff());

constexpr bool AirControlExtendsTimeoutDuringActiveFreeFallInLowGravity() {
    constexpr OffMeshLink jump{.start={2208.f,-2974.f,32.f}, .end={2416.f,-2974.f,-640.f}, .startPoly=1, .endPoly=2,
                               .takeoffSpeed=250, .type=uint8_t(OffMeshType::Jump), .bidirectional=0};
    const auto link = OrientLink(jump, 629, 1, 2);
    TraversalState sFall, sLow, sSlow;
    StartTraversal(sFall, link, false);
    sFall.phase = TraversalPhase::AirControl;
    sFall.stateTimeSec = 2.20f;
    const auto fallOut = StepTraversalFsm(sFall, {.pos={2432.f,-2967.f,-441.f}, .vel={-28.f,-11.f,-728.f}, .curPoly=1,
                                                  .onGround=false, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=1});
    if (!fallOut.active || sFall.phase != TraversalPhase::AirControl) return false;

    StartTraversal(sLow, link, false);
    sLow.phase = TraversalPhase::AirControl;
    sLow.stateTimeSec = 2.20f;
    const auto lowOut = StepTraversalFsm(sLow, {.pos={2432.f,-2967.f,-630.f}, .vel={-28.f,-11.f,-728.f}, .curPoly=1,
                                                .onGround=false, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=2});
    if (!lowOut.active || sLow.phase != TraversalPhase::ConfirmSupport) return false;

    StartTraversal(sSlow, link, false);
    sSlow.phase = TraversalPhase::AirControl;
    sSlow.stateTimeSec = 2.20f;
    const auto slowOut = StepTraversalFsm(sSlow, {.pos={2432.f,-2967.f,-441.f}, .vel={0.f,0.f,-20.f}, .curPoly=1,
                                                  .onGround=false, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=3});
    return slowOut.active && sSlow.phase == TraversalPhase::ConfirmSupport;
}
static_assert(AirControlExtendsTimeoutDuringActiveFreeFallInLowGravity());

constexpr bool AirControlDownwardDropTopLipGrazeStaysInAirControlWhileMovingForward() {
    constexpr OffMeshLink jump{.start={1328.f,3112.f,-384.f}, .end={1280.f,3136.f,-452.f}, .startPoly=1, .endPoly=2,
                               .takeoffSpeed=250, .type=uint8_t(OffMeshType::Jump), .bidirectional=0};
    const auto link = OrientLink(jump, 630, 1, 2);
    TraversalState sMove, sStop, sLand;
    StartTraversal(sMove, link, false);
    sMove.phase = TraversalPhase::AirControl;
    sMove.stateTimeSec = 0.45f;
    const auto moveOut = StepTraversalFsm(sMove, {.pos={1315.7f,3126.2f,-384.f}, .vel={-63.f,22.f,0.f}, .curPoly=1,
                                                  .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=1});
    if (!moveOut.active || sMove.phase != TraversalPhase::AirControl ||
        !(moveOut.wishVelocity.x < 0.f && moveOut.wishVelocity.y > 0.f)) return false;

    StartTraversal(sStop, link, false);
    sStop.phase = TraversalPhase::AirControl;
    sStop.stateTimeSec = 0.45f;
    const auto stopOut = StepTraversalFsm(sStop, {.pos={1315.7f,3126.2f,-384.f}, .vel={0.f,0.f,0.f}, .curPoly=1,
                                                  .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=2});
    if (!stopOut.active || sStop.phase != TraversalPhase::ConfirmSupport) return false;

    StartTraversal(sLand, link, false);
    sLand.phase = TraversalPhase::AirControl;
    sLand.stateTimeSec = 0.45f;
    const auto landOut = StepTraversalFsm(sLand, {.pos={1280.f,3136.f,-452.f}, .vel={-63.f,22.f,0.f}, .curPoly=1,
                                                  .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=3});
    return landOut.active && sLand.phase == TraversalPhase::ConfirmSupport;
}
static_assert(AirControlDownwardDropTopLipGrazeStaysInAirControlWhileMovingForward());

constexpr bool BuildSpeedUpwardJumpDoesNotShortcutToAirControlFarPastStartOnLowerRamp() {
    constexpr OffMeshLink jump{.start={-33.f,-2471.f,-438.f}, .end={-33.f,-2447.f,-392.f}, .startPoly=1, .endPoly=2,
                               .takeoffSpeed=250, .type=uint8_t(OffMeshType::Jump), .bidirectional=0};
    const auto link = OrientLink(jump, 631, 1, 2);
    TraversalState sFar, sNear;
    StartTraversal(sFar, link, false);
    sFar.phase = TraversalPhase::BuildSpeed;
    const auto farOut = StepTraversalFsm(sFar, {.pos={-37.f,-2435.f,-449.f}, .vel={0.f,-87.f,-168.f}, .curPoly=1,
                                                .onGround=false, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=1});
    if (!farOut.active || sFar.phase != TraversalPhase::BuildSpeed) return false;

    StartTraversal(sNear, link, false);
    sNear.phase = TraversalPhase::BuildSpeed;
    const auto nearOut = StepTraversalFsm(sNear, {.pos={-37.f,-2465.f,-442.f}, .vel={0.f,-87.f,-168.f}, .curPoly=1,
                                                  .onGround=false, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=2});
    return nearOut.active && sNear.phase == TraversalPhase::AirControl;
}
static_assert(BuildSpeedUpwardJumpDoesNotShortcutToAirControlFarPastStartOnLowerRamp());

constexpr bool LongJumpPastStartLaunchesAtThirtyPercentSpeedInsteadOfWalkingOff() {
    constexpr OffMeshLink jump{.start={159.f,-471.f,-101.f}, .end={159.f,-335.f,-105.f}, .startPoly=1, .endPoly=2,
                               .takeoffSpeed=250, .type=uint8_t(OffMeshType::Jump), .bidirectional=0};
    const auto link = OrientLink(jump, 632, 1, 2);
    TraversalState sPast, sBefore;
    StartTraversal(sPast, link, false);
    sPast.phase = TraversalPhase::BuildSpeed;
    const auto pastOut = StepTraversalFsm(sPast, {.pos={145.4f,-466.7f,-101.f}, .vel={19.f,84.f,0.f}, .curPoly=1,
                                                  .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=1});
    if (!pastOut.active || !pastOut.jump || sPast.phase != TraversalPhase::ArmJump) return false;

    StartTraversal(sBefore, link, false);
    sBefore.phase = TraversalPhase::BuildSpeed;
    const auto beforeOut = StepTraversalFsm(sBefore, {.pos={145.4f,-474.f,-101.f}, .vel={19.f,84.f,0.f}, .curPoly=1,
                                                      .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=2});
    return beforeOut.active && !beforeOut.jump && sBefore.phase == TraversalPhase::BuildSpeed;
}
static_assert(LongJumpPastStartLaunchesAtThirtyPercentSpeedInsteadOfWalkingOff());

constexpr bool AirControlDescendingOverUpwardLedgeAppliesFullAirBrake() {
    constexpr OffMeshLink jump{.start={2992.f,-1104.f,-576.f}, .end={2992.f,-1040.f,-528.f}, .startPoly=1, .endPoly=2,
                               .takeoffSpeed=250, .type=uint8_t(OffMeshType::Jump), .bidirectional=0};
    const auto link = OrientLink(jump, 633, 1, 2);
    TraversalState sDesc, sRise;
    StartTraversal(sDesc, link, false);
    sDesc.phase = TraversalPhase::AirControl;
    const auto descOut = StepTraversalFsm(sDesc, {.pos={2992.f,-1022.f,-499.f}, .vel={0.f,110.f,-21.f}, .curPoly=2,
                                                  .onGround=false, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=1});
    if (!descOut.active || !(descOut.wishVelocity.y <= -29.f && descOut.wishVelocity.y >= -30.5f)) return false;

    StartTraversal(sRise, link, false);
    sRise.phase = TraversalPhase::AirControl;
    const auto riseOut = StepTraversalFsm(sRise, {.pos={2992.f,-1022.f,-499.f}, .vel={0.f,110.f,80.f}, .curPoly=2,
                                                  .onGround=false, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=2});
    return riseOut.active && riseOut.wishVelocity.y < -10.f && riseOut.wishVelocity.y > -13.f;
}
static_assert(AirControlDescendingOverUpwardLedgeAppliesFullAirBrake());

constexpr bool FlatChasmAtOneSeventyThreeUnitsRejectsSlowEmergencyLaunch() {
    constexpr OffMeshLink jump{.start={2154.f,294.f,1898.f}, .end={2250.f,150.f,1898.f}, .startPoly=1, .endPoly=2,
                               .takeoffSpeed=250, .type=uint8_t(OffMeshType::Jump), .bidirectional=0};
    const auto link = OrientLink(jump, 634, 1, 2);
    TraversalState sSlow, sFast;
    StartTraversal(sSlow, link, false);
    sSlow.phase = TraversalPhase::BuildSpeed;
    const auto slowOut = StepTraversalFsm(sSlow, {.pos={2151.9f,297.2f,1898.f}, .vel={63.f,-118.f,0.f}, .curPoly=1,
                                                  .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=1});
    if (!slowOut.active || slowOut.jump || sSlow.phase != TraversalPhase::BuildSpeed) return false;

    StartTraversal(sFast, link, false);
    sFast.phase = TraversalPhase::BuildSpeed;
    const auto fastOut = StepTraversalFsm(sFast, {.pos={2151.9f,297.2f,1898.f}, .vel={95.f,-145.f,0.f}, .curPoly=1,
                                                  .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=2});
    return fastOut.active && fastOut.jump && sFast.phase == TraversalPhase::ArmJump;
}
static_assert(FlatChasmAtOneSeventyThreeUnitsRejectsSlowEmergencyLaunch());

constexpr bool ShortStepJumpSkipsRearAlignOffsetToAvoidNarrowBeamBackEdge() {
    constexpr OffMeshLink jump{.start={-249.f,729.f,1464.f}, .end={-249.f,705.f,1498.f}, .startPoly=1, .endPoly=2,
                               .takeoffSpeed=250, .type=uint8_t(OffMeshType::Jump), .bidirectional=0};
    const auto link = OrientLink(jump, 635, 1, 2);
    TraversalState s;
    StartTraversal(s, link, false);
    s.phase = TraversalPhase::Align;
    const auto out = StepTraversalFsm(s, {.pos={-286.4f,744.3f,1464.f}, .vel={116.f,27.f,0.f}, .curPoly=1,
                                          .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=1});
    return out.active && s.phase == TraversalPhase::BuildSpeed &&
           out.wishVelocity.x > 0.f && out.wishVelocity.y < 0.f;
}
static_assert(ShortStepJumpSkipsRearAlignOffsetToAvoidNarrowBeamBackEdge());

constexpr bool DivergingHighSpeedUpwardCrouchJumpWaitsToAlignBeforeLaunching() {
    constexpr OffMeshLink jump{.start={1440.f,3088.f,-512.f}, .end={1416.f,3104.f,-450.2f}, .startPoly=1, .endPoly=2,
                               .takeoffSpeed=250, .type=uint8_t(OffMeshType::CrouchJump), .bidirectional=0};
    const auto link = OrientLink(jump, 636, 1, 2);
    TraversalState sDiv, sConv;
    StartTraversal(sDiv, link, false);
    sDiv.phase = TraversalPhase::BuildSpeed;
    sDiv.stateTimeSec = 0.15f;
    const auto divOut = StepTraversalFsm(sDiv, {.pos={1435.5f,3082.3f,-512.f}, .vel={-283.f,34.f,0.f}, .curPoly=1,
                                                .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=1});
    if (!divOut.active || divOut.jump || sDiv.phase != TraversalPhase::BuildSpeed) return false;

    StartTraversal(sConv, link, false);
    sConv.phase = TraversalPhase::BuildSpeed;
    sConv.stateTimeSec = 0.15f;
    const auto convOut = StepTraversalFsm(sConv, {.pos={1435.5f,3082.3f,-512.f}, .vel={-180.f,160.f,0.f}, .curPoly=1,
                                                  .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=2});
    return convOut.active && convOut.jump && sConv.phase == TraversalPhase::ArmJump;
}
static_assert(DivergingHighSpeedUpwardCrouchJumpWaitsToAlignBeforeLaunching());

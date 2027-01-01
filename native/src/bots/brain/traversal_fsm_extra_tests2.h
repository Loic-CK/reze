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
    constexpr OffMeshLink jump{.start={591.f,333.f,34.6f}, .end={527.f,333.f,74.f}, .startPoly=1, .endPoly=2,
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

constexpr bool WallBlockedUpDoesNotMisfireMidTurnOnFortyUnitHighJump() {
    constexpr OffMeshLink jump{.start={2992.f,-2064.f,-576.f}, .end={2992.f,-2024.f,-513.9f}, .startPoly=1, .endPoly=2,
                               .takeoffSpeed=250, .type=uint8_t(OffMeshType::CrouchJump), .bidirectional=0};
    const auto link = OrientLink(jump, 637, 1, 2);
    TraversalState sTurn, sWall;
    StartTraversal(sTurn, link, false);
    sTurn.phase = TraversalPhase::BuildSpeed;
    sTurn.stateTimeSec = 0.30f;
    const auto turnOut = StepTraversalFsm(sTurn, {.pos={3002.8f,-2059.7f,-576.f}, .vel={-45.f,9.f,0.f}, .curPoly=1,
                                                  .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=1});
    if (!turnOut.active || turnOut.jump || sTurn.phase != TraversalPhase::BuildSpeed) return false;

    constexpr OffMeshLink wall{.start={0.f,0.f,0.f}, .end={0.f,32.f,40.f}, .startPoly=1, .endPoly=2,
                               .takeoffSpeed=250, .type=uint8_t(OffMeshType::CrouchJump), .bidirectional=0};
    const auto wallLink = OrientLink(wall, 637, 1, 2);
    StartTraversal(sWall, wallLink, false);
    sWall.phase = TraversalPhase::BuildSpeed;
    sWall.stateTimeSec = 0.30f;
    const auto wallOut = StepTraversalFsm(sWall, {.pos={0.f,-6.f,0.f}, .vel={10.f,5.f,0.f}, .curPoly=1,
                                                  .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=2});
    return wallOut.active && wallOut.jump && sWall.phase == TraversalPhase::ArmJump;
}
static_assert(WallBlockedUpDoesNotMisfireMidTurnOnFortyUnitHighJump());

constexpr bool WideUpwardGapWaitsForBallisticSpeedBeforeLip() {
    constexpr OffMeshLink jump{.start={-217.f,641.f,1498.f}, .end={-217.f,561.f,1519.f}, .startPoly=1, .endPoly=2,
                               .takeoffSpeed=250, .type=uint8_t(OffMeshType::Jump), .bidirectional=0};
    const auto link = OrientLink(jump, 638, 1, 2);
    TraversalState sSlow, sFast;
    StartTraversal(sSlow, link, false);
    sSlow.phase = TraversalPhase::BuildSpeed;
    sSlow.stateTimeSec = 0.05f;
    const auto slowOut = StepTraversalFsm(sSlow, {.pos={-206.4f,650.2f,1498.f}, .vel={-8.f,-90.f,0.f}, .curPoly=1,
                                                  .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=1});
    if (!slowOut.active || slowOut.jump || sSlow.phase != TraversalPhase::BuildSpeed) return false;

    StartTraversal(sFast, link, false);
    sFast.phase = TraversalPhase::BuildSpeed;
    sFast.stateTimeSec = 0.05f;
    const auto fastOut = StepTraversalFsm(sFast, {.pos={-206.4f,650.2f,1498.f}, .vel={-8.f,-130.f,0.f}, .curPoly=1,
                                                  .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=2});
    return fastOut.active && fastOut.jump && sFast.phase == TraversalPhase::ArmJump;
}
static_assert(WideUpwardGapWaitsForBallisticSpeedBeforeLip());

constexpr bool LongJumpAirControlCrouchTucksBelowOneSixtyUnits() {
    constexpr OffMeshLink jump{.start={31.f,209.f,36.f}, .end={63.f,321.f,26.f}, .startPoly=1, .endPoly=2,
                               .takeoffSpeed=250, .type=uint8_t(OffMeshType::Jump), .bidirectional=0};
    const auto link = OrientLink(jump, 639, 1, 2);
    TraversalState sFall, sRise;
    StartTraversal(sFall, link, false);
    sFall.phase = TraversalPhase::AirControl;
    const auto fallOut = StepTraversalFsm(sFall, {.pos={47.f,265.f,30.f}, .vel={60.f,200.f,-254.f}, .curPoly=1,
                                                  .onGround=false, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=1});
    if (!fallOut.active || !fallOut.crouch) return false;

    StartTraversal(sRise, link, false);
    sRise.phase = TraversalPhase::AirControl;
    const auto riseOut = StepTraversalFsm(sRise, {.pos={47.f,265.f,45.f}, .vel={60.f,200.f,210.f}, .curPoly=1,
                                                  .onGround=false, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=2});
    return riseOut.active && !riseOut.crouch;
}
static_assert(LongJumpAirControlCrouchTucksBelowOneSixtyUnits());

constexpr bool UpwardLipEdgeUrgentRejectsHighLateralSpeed() {
    constexpr OffMeshLink jump{.start={-65.f,2369.f,1388.f}, .end={-65.f,2305.f,1412.f}, .startPoly=1, .endPoly=2,
                               .takeoffSpeed=250, .type=uint8_t(OffMeshType::Jump), .bidirectional=0};
    const auto link = OrientLink(jump, 640, 1, 2);
    TraversalState sLat, sClean;
    StartTraversal(sLat, link, false);
    sLat.phase = TraversalPhase::BuildSpeed;
    sLat.stateTimeSec = 0.14f;
    const auto latOut = StepTraversalFsm(sLat, {.pos={-61.9f,2382.6f,1388.f}, .vel={-172.f,-201.f,0.f}, .curPoly=1,
                                                .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=1});
    if (!latOut.active || latOut.jump || sLat.phase != TraversalPhase::BuildSpeed) return false;

    StartTraversal(sClean, link, false);
    sClean.phase = TraversalPhase::BuildSpeed;
    sClean.stateTimeSec = 0.14f;
    const auto cleanOut = StepTraversalFsm(sClean, {.pos={-61.9f,2382.6f,1388.f}, .vel={-100.f,-201.f,0.f}, .curPoly=1,
                                                    .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=2});
    return cleanOut.active && cleanOut.jump && sClean.phase == TraversalPhase::ArmJump;
}
static_assert(UpwardLipEdgeUrgentRejectsHighLateralSpeed());

constexpr bool NeedTakeoffHeightResetsBuildSpeedWaitTimer() {
    constexpr OffMeshLink jump{.start={-33.f,-2471.f,-438.f}, .end={-33.f,-2447.f,-392.f}, .startPoly=1, .endPoly=2,
                               .takeoffSpeed=250, .type=uint8_t(OffMeshType::CrouchJump), .bidirectional=0};
    const auto link = OrientLink(jump, 641, 1, 2);
    TraversalState sReset, sExpired;
    StartTraversal(sReset, link, false);
    sReset.phase = TraversalPhase::BuildSpeed;
    sReset.stateTimeSec = 0.35f;
    sReset.totalTimeSec = 0.35f;
    const auto lowOut = StepTraversalFsm(sReset, {.pos={-18.3f,-2455.7f,-454.f}, .vel={0.f,0.f,0.f}, .curPoly=1,
                                                  .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=1});
    if (!lowOut.active || lowOut.jump || sReset.phase != TraversalPhase::BuildSpeed || sReset.stateTimeSec != 0.f) return false;

    const auto nextOut = StepTraversalFsm(sReset, {.pos={-32.8f,-2474.f,-438.f}, .vel={-27.f,27.f,0.f}, .curPoly=1,
                                                   .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=2});
    if (!nextOut.active || nextOut.jump || sReset.phase != TraversalPhase::BuildSpeed) return false;

    StartTraversal(sExpired, link, false);
    sExpired.phase = TraversalPhase::BuildSpeed;
    sExpired.stateTimeSec = 0.35f;
    sExpired.totalTimeSec = 1.25f;
    const auto expOut = StepTraversalFsm(sExpired, {.pos={-18.3f,-2455.7f,-454.f}, .vel={0.f,0.f,0.f}, .curPoly=1,
                                                    .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=3});
    return expOut.active && sExpired.stateTimeSec > 0.35f;
}
static_assert(NeedTakeoffHeightResetsBuildSpeedWaitTimer());

constexpr bool UpwardLipEdgeUrgentAllowsConvergingCliffApproachAndModerateLatVel() {
    constexpr OffMeshLink jump1{.start={47.f,361.f,33.f}, .end={127.f,361.f,54.f}, .startPoly=1, .endPoly=2,
                                .takeoffSpeed=250, .type=uint8_t(OffMeshType::Jump), .bidirectional=0};
    const auto link1 = OrientLink(jump1, 642, 1, 2);
    TraversalState s1;
    StartTraversal(s1, link1, false);
    s1.phase = TraversalPhase::BuildSpeed;
    s1.stateTimeSec = 0.10f;
    const auto out1 = StepTraversalFsm(s1, {.pos={32.3f,363.6f,32.5f}, .vel={180.f,136.f,0.f}, .curPoly=1,
                                            .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=1});
    if (!out1.active || !out1.jump || s1.phase != TraversalPhase::ArmJump) return false;

    constexpr OffMeshLink jump2{.start={591.f,361.f,34.6f}, .end={511.f,361.f,54.f}, .startPoly=1, .endPoly=2,
                                .takeoffSpeed=250, .type=uint8_t(OffMeshType::Jump), .bidirectional=0};
    const auto link2 = OrientLink(jump2, 642, 1, 2);
    TraversalState sConv, sDiv;
    StartTraversal(sConv, link2, false);
    sConv.phase = TraversalPhase::BuildSpeed;
    sConv.stateTimeSec = 0.10f;
    const auto convOut = StepTraversalFsm(sConv, {.pos={598.f,378.5f,28.6f}, .vel={-100.f,-35.f,0.f}, .curPoly=1,
                                                  .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=2});
    if (!convOut.active || !convOut.jump || sConv.phase != TraversalPhase::ArmJump) return false;

    StartTraversal(sDiv, link2, false);
    sDiv.phase = TraversalPhase::BuildSpeed;
    sDiv.stateTimeSec = 0.10f;
    const auto divOut = StepTraversalFsm(sDiv, {.pos={598.f,378.5f,28.6f}, .vel={-100.f,35.f,0.f}, .curPoly=1,
                                                .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=3});
    return divOut.active && !divOut.jump && sDiv.phase == TraversalPhase::BuildSpeed;
}
static_assert(UpwardLipEdgeUrgentAllowsConvergingCliffApproachAndModerateLatVel());

constexpr bool HighShortUpMinWaitRejectsSidewaysCreep() {
    constexpr OffMeshLink jump{.start={1416.f,3072.f,-512.f}, .end={1416.f,3112.f,-450.2f}, .startPoly=1, .endPoly=2,
                               .takeoffSpeed=250, .type=uint8_t(OffMeshType::CrouchJump), .bidirectional=0};
    const auto link = OrientLink(jump, 643, 1, 2);
    TraversalState sCreep, sFwd;
    StartTraversal(sCreep, link, false);
    sCreep.phase = TraversalPhase::BuildSpeed;
    sCreep.stateTimeSec = 0.52f;
    const auto creepOut = StepTraversalFsm(sCreep, {.pos={1412.5f,3079.f,-512.f}, .vel={72.f,22.f,0.f}, .curPoly=1,
                                                    .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=1});
    if (!creepOut.active || creepOut.jump || sCreep.phase != TraversalPhase::BuildSpeed) return false;

    StartTraversal(sFwd, link, false);
    sFwd.phase = TraversalPhase::BuildSpeed;
    sFwd.stateTimeSec = 0.52f;
    const auto fwdOut = StepTraversalFsm(sFwd, {.pos={1412.5f,3079.f,-512.f}, .vel={30.f,50.f,0.f}, .curPoly=1,
                                                .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=2});
    return fwdOut.active && fwdOut.jump && sFwd.phase == TraversalPhase::ArmJump;
}
static_assert(HighShortUpMinWaitRejectsSidewaysCreep());

constexpr bool AirControlFrontLipReboundOverUpwardLedgePushesForward() {
    constexpr OffMeshLink jump{.start={-33.f,-2471.f,-438.f}, .end={-33.f,-2447.f,-392.f}, .startPoly=1, .endPoly=2,
                               .takeoffSpeed=250, .type=uint8_t(OffMeshType::CrouchJump), .bidirectional=0};
    const auto link = OrientLink(jump, 644, 1, 2);
    TraversalState sRebound, sMid, sSettled;
    StartTraversal(sRebound, link, false);
    sRebound.phase = TraversalPhase::AirControl;
    const auto reboundOut = StepTraversalFsm(sRebound, {.pos={-40.5f,-2444.8f,-380.9f}, .vel={28.f,-23.f,97.f}, .curPoly=2,
                                                        .onGround=false, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=1});
    if (!reboundOut.active || !(reboundOut.wishVelocity.y > 200.f)) return false;

    StartTraversal(sMid, link, false);
    sMid.phase = TraversalPhase::AirControl;
    const auto midOut = StepTraversalFsm(sMid, {.pos={-43.9f,-2445.6f,-381.1f}, .vel={-23.f,98.f,99.f}, .curPoly=2,
                                                .onGround=false, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=2});
    if (!midOut.active || midOut.wishVelocity.x != 0.f || midOut.wishVelocity.y != 0.f) return false;

    StartTraversal(sSettled, link, false);
    sSettled.phase = TraversalPhase::AirControl;
    const auto settledOut = StepTraversalFsm(sSettled, {.pos={-33.f,-2435.f,-380.9f}, .vel={0.f,10.f,0.f}, .curPoly=2,
                                                        .onGround=false, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=3});
    return settledOut.active && settledOut.wishVelocity.y == 0.f;
}
static_assert(AirControlFrontLipReboundOverUpwardLedgePushesForward());

constexpr bool LipFlatLaunchesConvergingDiagonalBeamApproachBeyondTwentyFourUnits() {
    constexpr OffMeshLink jump{.start={-321.f,753.f,1464.f}, .end={-289.f,729.f,1464.f}, .startPoly=1, .endPoly=2,
                               .takeoffSpeed=250, .type=uint8_t(OffMeshType::Jump), .bidirectional=0};
    const auto link = OrientLink(jump, 645, 1, 2);
    TraversalState sConv, sDiv;
    StartTraversal(sConv, link, false);
    sConv.phase = TraversalPhase::BuildSpeed;
    const auto convOut = StepTraversalFsm(sConv, {.pos={-312.3f,775.5f,1464.f}, .vel={96.f,-123.f,0.f}, .curPoly=1,
                                                  .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=1});
    if (!convOut.active || !convOut.jump || sConv.phase != TraversalPhase::ArmJump) return false;

    StartTraversal(sDiv, link, false);
    sDiv.phase = TraversalPhase::BuildSpeed;
    const auto divOut = StepTraversalFsm(sDiv, {.pos={-312.3f,775.5f,1464.f}, .vel={150.f,20.f,0.f}, .curPoly=1,
                                                .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=2});
    return divOut.active && !divOut.jump && sDiv.phase == TraversalPhase::BuildSpeed;
}
static_assert(LipFlatLaunchesConvergingDiagonalBeamApproachBeyondTwentyFourUnits());

constexpr bool OffCenterDivergingHighShortJumpWaitsAboveThirtyFiveLatVel() {
    constexpr OffMeshLink jump{.start={-289.f,2577.f,1388.f}, .end={-273.f,2601.f,1450.f}, .startPoly=1, .endPoly=2,
                               .takeoffSpeed=250, .type=uint8_t(OffMeshType::CrouchJump), .bidirectional=0};
    const auto link = OrientLink(jump, 646, 1, 2);
    TraversalState sDiv, sConv;
    StartTraversal(sDiv, link, false);
    sDiv.phase = TraversalPhase::BuildSpeed;
    sDiv.stateTimeSec = 0.14f;
    const auto divOut = StepTraversalFsm(sDiv, {.pos={-304.6f,2576.5f,1388.f}, .vel={11.f,106.f,0.f}, .curPoly=1,
                                                .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=1});
    if (!divOut.active || divOut.jump || sDiv.phase != TraversalPhase::BuildSpeed) return false;

    StartTraversal(sConv, link, false);
    sConv.phase = TraversalPhase::BuildSpeed;
    sConv.stateTimeSec = 0.14f;
    const auto convOut = StepTraversalFsm(sConv, {.pos={-304.6f,2576.5f,1388.f}, .vel={90.f,70.f,0.f}, .curPoly=1,
                                                  .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=2});
    return convOut.active && convOut.jump && sConv.phase == TraversalPhase::ArmJump;
}
static_assert(OffCenterDivergingHighShortJumpWaitsAboveThirtyFiveLatVel());

constexpr bool LadderTopExitSucceedsEvenWhenTotalTimeExceededAfterHatchDelay() {
    constexpr OffMeshLink ladder{.start={984.f,-3232.5f,945.f}, .end={1002.f,-3232.5f,1263.5f}, .startPoly=1, .endPoly=2,
                                 .takeoffSpeed=200, .type=uint8_t(OffMeshType::Ladder), .bidirectional=1};
    const auto link = OrientLink(ladder, 647, 1, 2);
    TraversalState sTop, sMid;
    StartTraversal(sTop, link, false);
    sTop.phase = TraversalPhase::LadderClimb;
    sTop.totalTimeSec = 10.f;
    const auto topOut = StepTraversalFsm(sTop, {.pos={985.5f,-3233.f,1267.1f}, .vel={30.f,0.f,252.f}, .curPoly=200,
                                                .onGround=false, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=1, .onLadder=false});
    if (!topOut.succeeded || topOut.failed || topOut.active) return false;

    StartTraversal(sMid, link, false);
    sMid.phase = TraversalPhase::LadderClimb;
    sMid.totalTimeSec = 10.f;
    const auto midOut = StepTraversalFsm(sMid, {.pos={985.f,-3233.f,1190.f}, .vel={0.f,0.f,0.f}, .curPoly=200,
                                                .onGround=false, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=2, .onLadder=false});
    return midOut.failed && !midOut.succeeded;
}
static_assert(LadderTopExitSucceedsEvenWhenTotalTimeExceededAfterHatchDelay());

constexpr bool AirborneRisingUpwardApproachEntersAirControlBeforeTwelveUnits() {
    constexpr OffMeshLink jump{.start={2840.f,-2376.f,-608.f}, .end={2840.f,-2304.f,-576.f}, .startPoly=1, .endPoly=2,
                               .takeoffSpeed=250, .type=uint8_t(OffMeshType::Jump), .bidirectional=0};
    const auto link = OrientLink(jump, 648, 1, 2);
    TraversalState sRise, sFall;
    StartTraversal(sRise, link, false);
    sRise.phase = TraversalPhase::BuildSpeed;
    const auto riseOut = StepTraversalFsm(sRise, {.pos={2804.2f,-2409.5f,-598.9f}, .vel={128.f,58.f,223.f}, .curPoly=1,
                                                  .onGround=false, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=1});
    if (!riseOut.active || sRise.phase != TraversalPhase::AirControl) return false;

    StartTraversal(sFall, link, false);
    sFall.phase = TraversalPhase::BuildSpeed;
    const auto fallOut = StepTraversalFsm(sFall, {.pos={2804.2f,-2409.5f,-598.9f}, .vel={128.f,58.f,-20.f}, .curPoly=1,
                                                  .onGround=false, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=2});
    return fallOut.active && sFall.phase == TraversalPhase::BuildSpeed;
}
static_assert(AirborneRisingUpwardApproachEntersAirControlBeforeTwelveUnits());

constexpr bool HighArcUpwardAirControlKeepsOrthogonalAirStrafeAboveTwentyFourUnits() {
    constexpr OffMeshLink jump{.start={2840.f,-2376.f,-608.f}, .end={2840.f,-2304.f,-576.f}, .startPoly=1, .endPoly=2,
                               .takeoffSpeed=250, .type=uint8_t(OffMeshType::Jump), .bidirectional=0};
    const auto link = OrientLink(jump, 649, 1, 2);
    TraversalState sMid, sHigh;
    StartTraversal(sMid, link, false);
    sMid.phase = TraversalPhase::AirControl;
    const auto midOut = StepTraversalFsm(sMid, {.pos={2861.5f,-2383.6f,-547.3f}, .vel={128.f,58.f,8.f}, .curPoly=1,
                                                .onGround=false, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=1});
    if (!midOut.active || !(midOut.wishVelocity.x < -50.f && midOut.wishVelocity.y > 100.f)) return false;

    StartTraversal(sHigh, link, false);
    sHigh.phase = TraversalPhase::AirControl;
    const auto highOut = StepTraversalFsm(sHigh, {.pos={2840.f,-2340.f,-470.f}, .vel={128.f,58.f,8.f}, .curPoly=1,
                                                  .onGround=false, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=2});
    return highOut.active && highOut.wishVelocity.x == 0.f && highOut.wishVelocity.y == 0.f;
}
static_assert(HighArcUpwardAirControlKeepsOrthogonalAirStrafeAboveTwentyFourUnits());

constexpr bool LowVentCrouchOnlyEntryHoldsCrouchAndWaitsForFullDuckBeforeJumping() {
    constexpr OffMeshLink vent{.start={311.f,1185.f,1388.f}, .end={311.f,1161.f,1418.f}, .startPoly=1, .endPoly=2,
                               .takeoffSpeed=250, .type=uint8_t(OffMeshType::CrouchJump), .bidirectional=0};
    auto ventLink = OrientLink(vent, 650, 1, 2);
    ventLink.crouchEnd = true;

    TraversalState sWait, sWait45, sReady;
    StartTraversal(sWait, ventLink, false);
    sWait.phase = TraversalPhase::BuildSpeed;
    sWait.totalTimeSec = 0.28f;
    sWait.stateTimeSec = 0.28f;
    const auto waitOut = StepTraversalFsm(sWait, {.pos={310.4f,1194.8f,1388.f}, .vel={13.f,-93.f,0.f}, .curPoly=1,
                                                  .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=1});
    if (!waitOut.active || waitOut.jump || !waitOut.crouch || sWait.phase != TraversalPhase::BuildSpeed) return false;

    StartTraversal(sWait45, ventLink, false);
    sWait45.phase = TraversalPhase::BuildSpeed;
    sWait45.totalTimeSec = 0.45f;
    sWait45.stateTimeSec = 0.45f;
    const auto wait45Out = StepTraversalFsm(sWait45, {.pos={310.4f,1194.8f,1388.f}, .vel={13.f,-93.f,0.f}, .curPoly=1,
                                                      .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=2});
    if (!wait45Out.active || wait45Out.jump || !wait45Out.crouch || sWait45.phase != TraversalPhase::BuildSpeed) return false;

    StartTraversal(sReady, ventLink, false);
    sReady.phase = TraversalPhase::BuildSpeed;
    sReady.totalTimeSec = 0.58f;
    sReady.stateTimeSec = 0.58f;
    const auto readyOut = StepTraversalFsm(sReady, {.pos={310.4f,1194.8f,1388.f}, .vel={13.f,-93.f,0.f}, .curPoly=1,
                                                    .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=3});
    if (!readyOut.active || !readyOut.jump || !readyOut.crouch || sReady.phase != TraversalPhase::ArmJump) return false;

    constexpr OffMeshLink highStep{.start={311.f,1185.f,1388.f}, .end={311.f,1161.f,1436.f}, .startPoly=1, .endPoly=2,
                                   .takeoffSpeed=250, .type=uint8_t(OffMeshType::CrouchJump), .bidirectional=0};
    auto highLink = OrientLink(highStep, 650, 1, 2);
    highLink.crouchEnd = true;

    TraversalState sHigh;
    StartTraversal(sHigh, highLink, false);
    sHigh.phase = TraversalPhase::BuildSpeed;
    sHigh.totalTimeSec = 0.28f;
    sHigh.stateTimeSec = 0.28f;
    const auto highOut = StepTraversalFsm(sHigh, {.pos={310.4f,1194.8f,1388.f}, .vel={13.f,-93.f,0.f}, .curPoly=1,
                                                  .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=4});
    return highOut.active && highOut.jump && sHigh.phase == TraversalPhase::ArmJump;
}
static_assert(LowVentCrouchOnlyEntryHoldsCrouchAndWaitsForFullDuckBeforeJumping());

constexpr bool LipSpeedReadyDoesNotLaunchMovingBackwardOnShortUpwardVent() {
    constexpr OffMeshLink vent{.start={311.f,1185.f,1388.f}, .end={311.f,1161.f,1418.f}, .startPoly=1, .endPoly=2,
                               .takeoffSpeed=250, .type=uint8_t(OffMeshType::CrouchJump), .bidirectional=0};
    auto ventLink = OrientLink(vent, 651, 1, 2);
    ventLink.crouchEnd = true;

    TraversalState sBack, sFwd;
    StartTraversal(sBack, ventLink, false);
    sBack.phase = TraversalPhase::BuildSpeed;
    sBack.totalTimeSec = 0.58f;
    sBack.stateTimeSec = 0.58f;
    const auto backOut = StepTraversalFsm(sBack, {.pos={332.8f,1175.5f,1388.f}, .vel={-63.f,10.f,0.f}, .curPoly=1,
                                                  .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=1});
    if (!backOut.active || backOut.jump || sBack.phase != TraversalPhase::BuildSpeed) return false;

    StartTraversal(sFwd, ventLink, false);
    sFwd.phase = TraversalPhase::BuildSpeed;
    sFwd.totalTimeSec = 0.58f;
    sFwd.stateTimeSec = 0.58f;
    const auto fwdOut = StepTraversalFsm(sFwd, {.pos={332.8f,1175.5f,1388.f}, .vel={-20.f,-25.f,0.f}, .curPoly=1,
                                                .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=2});
    return fwdOut.active && fwdOut.jump && sFwd.phase == TraversalPhase::ArmJump;
}
static_assert(LipSpeedReadyDoesNotLaunchMovingBackwardOnShortUpwardVent());

constexpr bool DescendingHighUpwardJumpHoldsCrouchTuckWithoutEighteenUnitOscillation() {
    constexpr OffMeshLink jump{.start={-1.f,281.f,37.f}, .end={63.f,281.f,81.f}, .startPoly=1, .endPoly=2,
                               .takeoffSpeed=250, .type=uint8_t(OffMeshType::Jump), .bidirectional=0};
    const auto link = OrientLink(jump, 652, 1, 2);

    TraversalState sDesc, sRise, sHigh;
    StartTraversal(sDesc, link, false);
    sDesc.phase = TraversalPhase::AirControl;
    const auto descOut = StepTraversalFsm(sDesc, {.pos={32.6f,288.5f,98.f}, .vel={102.f,-33.f,-16.f}, .curPoly=1,
                                                  .onGround=false, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=1});
    if (!descOut.active || !descOut.crouch) return false;

    StartTraversal(sRise, link, false);
    sRise.phase = TraversalPhase::AirControl;
    const auto riseOut = StepTraversalFsm(sRise, {.pos={32.6f,288.5f,98.f}, .vel={102.f,-33.f,100.f}, .curPoly=1,
                                                  .onGround=false, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=2});
    if (!riseOut.active || riseOut.crouch) return false;

    StartTraversal(sHigh, link, false);
    sHigh.phase = TraversalPhase::AirControl;
    const auto highOut = StepTraversalFsm(sHigh, {.pos={32.6f,288.5f,108.f}, .vel={102.f,-33.f,-16.f}, .curPoly=1,
                                                  .onGround=false, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=3});
    return highOut.active && !highOut.crouch;
}
static_assert(DescendingHighUpwardJumpHoldsCrouchTuckWithoutEighteenUnitOscillation());

constexpr bool ImpossibleSixtyFourUnitHeightDeficitForcesNeedTakeoffHeightEvenCloseToStart() {
    constexpr OffMeshLink jump{.start={143.f,337.f,68.f}, .end={175.f,289.f,130.f}, .startPoly=1, .endPoly=2,
                               .takeoffSpeed=250, .type=uint8_t(OffMeshType::CrouchJump), .bidirectional=0};
    const auto link = OrientLink(jump, 653, 1, 2);

    TraversalState sLow, sHigh;
    StartTraversal(sLow, link, false);
    sLow.phase = TraversalPhase::BuildSpeed;
    const auto lowOut = StepTraversalFsm(sLow, {.pos={138.1f,331.9f,54.f}, .vel={142.f,-155.f,0.f}, .curPoly=1,
                                                .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=1});
    if (!lowOut.active || lowOut.jump || sLow.phase != TraversalPhase::BuildSpeed) return false;

    StartTraversal(sHigh, link, false);
    sHigh.phase = TraversalPhase::BuildSpeed;
    const auto highOut = StepTraversalFsm(sHigh, {.pos={138.1f,331.9f,68.f}, .vel={142.f,-155.f,0.f}, .curPoly=1,
                                                  .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=2});
    return highOut.active && highOut.jump && sHigh.phase == TraversalPhase::ArmJump;
}
static_assert(ImpossibleSixtyFourUnitHeightDeficitForcesNeedTakeoffHeightEvenCloseToStart());

constexpr bool MediumSpanOffCenterCrawlDoesNotFireLipSpeedReadyAtZeroForwardSpeed() {
    constexpr OffMeshLink jump{.start={3000.f,2448.f,-384.f}, .end={3000.f,2488.f,-352.f}, .startPoly=1, .endPoly=2,
                               .takeoffSpeed=250, .type=uint8_t(OffMeshType::Jump), .bidirectional=0};
    const auto link = OrientLink(jump, 654, 1, 2);
    TraversalState sCrawl, sAligned;
    StartTraversal(sCrawl, link, false);
    sCrawl.phase = TraversalPhase::BuildSpeed;
    sCrawl.stateTimeSec = 0.20f;
    const auto crawlOut = StepTraversalFsm(sCrawl, {.pos={2976.f,2447.3f,-384.f}, .vel={32.f,2.f,0.f}, .curPoly=1,
                                                    .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=1});
    if (!crawlOut.active || crawlOut.jump || sCrawl.phase != TraversalPhase::BuildSpeed) return false;

    StartTraversal(sAligned, link, false);
    sAligned.phase = TraversalPhase::BuildSpeed;
    sAligned.stateTimeSec = 0.20f;
    const auto alignedOut = StepTraversalFsm(sAligned, {.pos={2996.f,2447.3f,-384.f}, .vel={5.f,45.f,0.f}, .curPoly=1,
                                                        .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=2});
    return alignedOut.active && alignedOut.jump && sAligned.phase == TraversalPhase::ArmJump;
}
static_assert(MediumSpanOffCenterCrawlDoesNotFireLipSpeedReadyAtZeroForwardSpeed());

constexpr bool PastLipConvergingUpwardJumpAllowsModestCrossVelocity() {
    constexpr OffMeshLink jump{.start={591.f,361.f,34.6f}, .end={511.f,361.f,54.f}, .startPoly=1, .endPoly=2,
                               .takeoffSpeed=250, .type=uint8_t(OffMeshType::Jump), .bidirectional=0};
    const auto link = OrientLink(jump, 655, 1, 2);
    TraversalState sPast, sDiv;
    StartTraversal(sPast, link, false);
    sPast.phase = TraversalPhase::BuildSpeed;
    sPast.stateTimeSec = 0.12f;
    const auto pastOut = StepTraversalFsm(sPast, {.pos={589.3f,355.f,19.1f}, .vel={-91.f,105.f,0.f}, .curPoly=1,
                                                  .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=1});
    if (!pastOut.active || !pastOut.jump || sPast.phase != TraversalPhase::ArmJump) return false;

    StartTraversal(sDiv, link, false);
    sDiv.phase = TraversalPhase::BuildSpeed;
    sDiv.stateTimeSec = 0.12f;
    const auto divOut = StepTraversalFsm(sDiv, {.pos={589.3f,355.f,19.1f}, .vel={-91.f,-105.f,0.f}, .curPoly=1,
                                                .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=2});
    return divOut.active && !divOut.jump && sDiv.phase == TraversalPhase::BuildSpeed;
}
static_assert(PastLipConvergingUpwardJumpAllowsModestCrossVelocity());

constexpr bool DescendingOverUpwardLedgeScalesBrakeForHighSpeedAndFarDrift() {
    constexpr OffMeshLink jump{.start={2992.f,-1104.f,-576.f}, .end={2992.f,-1040.f,-528.f}, .startPoly=1, .endPoly=2,
                               .takeoffSpeed=250, .type=uint8_t(OffMeshType::CrouchJump), .bidirectional=0};
    const auto link = OrientLink(jump, 656, 1, 2);
    TraversalState sFast, sDrift, sNearSlow;
    StartTraversal(sFast, link, false);
    sFast.phase = TraversalPhase::AirControl;
    const auto fastOut = StepTraversalFsm(sFast, {.pos={2992.6f,-1021.3f,-513.3f}, .vel={2.f,273.f,-22.f}, .curPoly=2,
                                                  .onGround=false, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=1});
    if (!fastOut.active || !(fastOut.wishVelocity.y < -80.f)) return false;

    StartTraversal(sDrift, link, false);
    sDrift.phase = TraversalPhase::AirControl;
    const auto driftOut = StepTraversalFsm(sDrift, {.pos={2992.f,-1020.f,-513.f}, .vel={2.f,19.f,-128.f}, .curPoly=2,
                                                    .onGround=false, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=2});
    if (!driftOut.active || !(driftOut.wishVelocity.y < -5.f && driftOut.wishVelocity.y > -10.f)) return false;

    StartTraversal(sNearSlow, link, false);
    sNearSlow.phase = TraversalPhase::AirControl;
    const auto nearOut = StepTraversalFsm(sNearSlow, {.pos={2992.f,-1028.f,-513.f}, .vel={2.f,19.f,-128.f}, .curPoly=2,
                                                      .onGround=false, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=3});
    return nearOut.active && nearOut.wishVelocity.y == 0.f;
}
static_assert(DescendingOverUpwardLedgeScalesBrakeForHighSpeedAndFarDrift());

constexpr bool AirControlCrouchTucksOnTwentyThreeUnitUpwardJumpForHeaderClearance() {
    constexpr OffMeshLink jump{.start={287.f,2273.f,1388.f}, .end={319.f,2273.f,1411.f}, .startPoly=1, .endPoly=2,
                               .takeoffSpeed=250, .type=uint8_t(OffMeshType::Jump), .bidirectional=0};
    const auto link = OrientLink(jump, 657, 1, 2);
    TraversalState sLow, sHigh;
    StartTraversal(sLow, link, false);
    sLow.phase = TraversalPhase::AirControl;
    const auto lowOut = StepTraversalFsm(sLow, {.pos={300.f,2268.5f,1418.f}, .vel={150.f,0.f,150.f}, .curPoly=1,
                                                .onGround=false, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=1});
    if (!lowOut.active || !lowOut.crouch) return false;

    StartTraversal(sHigh, link, false);
    sHigh.phase = TraversalPhase::AirControl;
    const auto highOut = StepTraversalFsm(sHigh, {.pos={300.f,2268.5f,1425.f}, .vel={150.f,0.f,150.f}, .curPoly=1,
                                                  .onGround=false, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=2});
    return highOut.active && !highOut.crouch;
}
static_assert(AirControlCrouchTucksOnTwentyThreeUnitUpwardJumpForHeaderClearance());

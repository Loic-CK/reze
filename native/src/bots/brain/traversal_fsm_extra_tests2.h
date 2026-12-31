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

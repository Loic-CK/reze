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

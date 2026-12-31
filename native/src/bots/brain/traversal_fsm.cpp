#include "traversal_fsm.h"

#include <type_traits>

namespace reze::bot_brain {
namespace {
// Keep per-motor traversal self-contained, including across round resets.
static_assert(std::is_trivially_copyable_v<TraversalState>);
static_assert(TraversalState{}.linkId == kInvalidLink && !TraversalState{}.active);

constexpr bool ReverseWaterExit() {
    constexpr OffMeshLink dive{.start={0,0,64}, .end={}, .startPoly=1, .endPoly=2,
                              .takeoffSpeed=180, .type=uint8_t(OffMeshType::CrouchJump), .bidirectional=1};
    TraversalState s;
    StartTraversal(s, OrientLink(dive, 7, 2, 1), true);
    return s.active && s.phase == TraversalPhase::BuildSpeed && s.inWaterExit && s.needsCrouch &&
           s.startPoly == 2 && s.endPoly == 1 && s.start.z == 0 && s.end.z == 64 &&
           s.linkId == 7 && s.requiredSpeed == 180;
}
static_assert(ReverseWaterExit());

constexpr bool StartLadderTraversal() {
    constexpr OffMeshLink ladder{.start={0,0,0}, .end={0,0,192}, .startPoly=3, .endPoly=4,
                                 .takeoffSpeed=200, .type=uint8_t(OffMeshType::Ladder), .bidirectional=1};
    TraversalState s;
    StartTraversal(s, OrientLink(ladder, 9, 3, 4), false);
    return s.active && s.phase == TraversalPhase::LadderClimb && !s.needsCrouch &&
           s.type == OffMeshType::Ladder && s.startPoly == 3 && s.endPoly == 4 &&
           s.start.z == 0 && s.end.z == 192 && s.linkId == 9;
}
static_assert(StartLadderTraversal());

constexpr bool FlatWaterToWaterSwim() {
    constexpr OffMeshLink swim{.start={0,0,0}, .end={0,120,0}, .startPoly=1, .endPoly=2,
                              .takeoffSpeed=250, .type=uint8_t(OffMeshType::Jump), .bidirectional=0};
    TraversalState s;
    StartTraversal(s, OrientLink(swim, 5, 1, 2), false);
    const auto steer = StepTraversalFsm(s, {
        .pos={0,10,100}, .vel={}, .curPoly=1, .onGround=false, .inWater=true, .maxSpeed=250.f, .dt=.01f,
    });
    if (!steer.active || steer.jump || steer.wishVelocity.y <= 0.f || steer.succeeded || steer.failed) return false;
    TraversalState sPoly = s;
    const auto doneByPoly = StepTraversalFsm(sPoly, {
        .pos={0,50,100}, .vel={}, .curPoly=2, .onGround=false, .inWater=true, .maxSpeed=250.f, .dt=.01f,
    });
    if (!doneByPoly.succeeded || doneByPoly.failed || sPoly.active) return false;
    TraversalState sDist = s;
    const auto doneByDist = StepTraversalFsm(sDist, {
        .pos={0,90,100}, .vel={}, .curPoly=1, .onGround=false, .inWater=true, .maxSpeed=250.f, .dt=.01f,
    });
    return doneByDist.succeeded && !doneByDist.failed && !sDist.active;
}
static_assert(FlatWaterToWaterSwim());

constexpr bool FlatWaterStartInWaterDoesNotJump() {
    constexpr OffMeshLink swim{.start={0,0,382}, .end={0,120,382}, .startPoly=1, .endPoly=2,
                              .takeoffSpeed=250, .type=uint8_t(OffMeshType::Jump), .bidirectional=0};
    TraversalState s;
    StartTraversal(s, OrientLink(swim, 8, 1, 2), /*inWater=*/true);
    if (!s.active || s.inWaterExit || s.phase != TraversalPhase::Align) return false;
    const auto steer = StepTraversalFsm(s, {
        .pos={0,10,480}, .vel={}, .curPoly=1, .onGround=false, .inWater=true, .maxSpeed=250.f, .dt=.01f,
    });
    if (!steer.active || steer.jump || steer.wishVelocity.y <= 0.f || steer.succeeded || steer.failed) return false;
    TraversalState sPoly = s;
    const auto doneByPoly = StepTraversalFsm(sPoly, {
        .pos={0,50,480}, .vel={}, .curPoly=2, .onGround=false, .inWater=true, .maxSpeed=250.f, .dt=.01f,
    });
    if (!doneByPoly.succeeded || doneByPoly.failed || sPoly.active) return false;
    TraversalState sDist = s;
    const auto doneByDist = StepTraversalFsm(sDist, {
        .pos={0,90,480}, .vel={}, .curPoly=1, .onGround=false, .inWater=true, .maxSpeed=250.f, .dt=.01f,
    });
    return doneByDist.succeeded && !doneByDist.failed && !sDist.active;
}
static_assert(FlatWaterStartInWaterDoesNotJump());

constexpr bool SidewaysVelocityStaysInBuildSpeed() {
    constexpr OffMeshLink jump{.start={0,0,0}, .end={0,96,0}, .startPoly=1, .endPoly=2,
                              .takeoffSpeed=250, .type=uint8_t(OffMeshType::Jump), .bidirectional=0};
    TraversalState s;
    StartTraversal(s, OrientLink(jump, 6, 1, 2), false);
    s.phase = TraversalPhase::BuildSpeed;
    s.stateTimeSec = 0.05f;
    const auto out = StepTraversalFsm(s, {
        .pos={0,-10,0}, .vel={250,0,0}, .curPoly=1, .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f,
    });
    return out.active && !out.jump && s.phase == TraversalPhase::BuildSpeed;
}
static_assert(SidewaysVelocityStaysInBuildSpeed());

constexpr bool LadderMountAimAndSpeed() {
    constexpr OffMeshLink ladder{.start={0,0,0}, .end={0,0,192}, .startPoly=3, .endPoly=4,
                                 .takeoffSpeed=200, .type=uint8_t(OffMeshType::Ladder), .bidirectional=1};
    TraversalState sApproach;
    StartTraversal(sApproach, OrientLink(ladder, 10, 3, 4), false);
    const auto approach = StepTraversalFsm(sApproach, {
        .pos={0,-40,0}, .vel={}, .curPoly=3, .onGround=true, .inWater=false,
        .maxSpeed=250.f, .dt=.01f, .nextSeq=1, .onLadder=false,
    });
    if (!approach.active || !approach.hasAimPos || approach.aimPos.z != 53.f) return false;
    if (approach.wishVelocity.y <= 0.f || approach.wishVelocity.y >= 250.f) return false;
    TraversalState sClose;
    StartTraversal(sClose, OrientLink(ladder, 10, 3, 4), false);
    const auto close = StepTraversalFsm(sClose, {
        .pos={0,-20,0}, .vel={}, .curPoly=3, .onGround=true, .inWater=false,
        .maxSpeed=250.f, .dt=.01f, .nextSeq=2, .onLadder=false,
    });
    if (!close.active || !close.hasAimPos || close.aimPos.z != 180.f) return false;
    TraversalState sClimb;
    StartTraversal(sClimb, OrientLink(ladder, 10, 3, 4), false);
    const auto climb = StepTraversalFsm(sClimb, {
        .pos={0,0,10}, .vel={}, .curPoly=3, .onGround=false, .inWater=false,
        .maxSpeed=250.f, .dt=.01f, .nextSeq=3, .onLadder=true,
    });
    return climb.active && climb.hasAimPos && climb.aimPos.z == 190.f;
}
static_assert(LadderMountAimAndSpeed());

constexpr bool LadderUpDoesNotExitBelowTopLedge() {
    constexpr OffMeshLink ladder{.start={0,0,215}, .end={0,0,362}, .startPoly=3, .endPoly=4,
                                 .takeoffSpeed=200, .type=uint8_t(OffMeshType::Ladder), .bidirectional=1};
    TraversalState s;
    StartTraversal(s, OrientLink(ladder, 11, 3, 4), false);
    const auto below = StepTraversalFsm(s, {
        .pos={0,0,350}, .vel={}, .curPoly=4, .onGround=false, .inWater=false,
        .maxSpeed=250.f, .dt=.01f, .nextSeq=1, .onLadder=true,
    });
    if (!below.active || below.succeeded || below.failed || !s.active) return false;
    if (!below.hasAimPos || below.aimPos.z != 350.f + 180.f) return false;
    const auto top = StepTraversalFsm(s, {
        .pos={0,0,364}, .vel={}, .curPoly=4, .onGround=true, .inWater=false,
        .maxSpeed=250.f, .dt=.01f, .nextSeq=2, .onLadder=false,
    });
    return top.succeeded && !top.failed && !top.active && !s.active;
}
static_assert(LadderUpDoesNotExitBelowTopLedge());

constexpr bool HighUpwardJumpCrouchesInAir() {
    constexpr OffMeshLink jump{.start={0,0,-59}, .end={0,56,-16}, .startPoly=1, .endPoly=2,
                               .takeoffSpeed=250, .type=uint8_t(OffMeshType::Jump), .bidirectional=0};
    TraversalState s;
    StartTraversal(s, OrientLink(jump, 12, 1, 2), false);
    if (s.needsCrouch) return false;
    s.phase = TraversalPhase::AirControl;
    const auto rising = StepTraversalFsm(s, {
        .pos={0,20,-20}, .vel={0,200,120}, .curPoly=1, .onGround=false, .inWater=false,
        .maxSpeed=250.f, .dt=.01f,
    });
    if (!rising.active || !rising.crouch) return false;
    const auto above = StepTraversalFsm(s, {
        .pos={0,40,-5}, .vel={0,200,20}, .curPoly=1, .onGround=false, .inWater=false,
        .maxSpeed=250.f, .dt=.01f,
    });
    return above.active && !above.crouch;
}
static_assert(HighUpwardJumpCrouchesInAir());

constexpr bool BuildSpeedJumpsAtEdgeCross() {
    constexpr OffMeshLink jump{.start={415,1841,362}, .end={415,2049,167}, .startPoly=1, .endPoly=2,
                               .takeoffSpeed=250, .type=uint8_t(OffMeshType::Jump), .bidirectional=0};
    TraversalState sEdge;
    StartTraversal(sEdge, OrientLink(jump, 13, 1, 2), false);
    sEdge.phase = TraversalPhase::BuildSpeed;
    TraversalState sAir = sEdge;
    const auto edgeOut = StepTraversalFsm(sEdge, {
        .pos={408.5f,1842.f,362.f}, .vel={177.f,140.f,0.f}, .curPoly=1,
        .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f,
    });
    if (!edgeOut.active || sEdge.phase != TraversalPhase::ArmJump) return false;
    const auto airOut = StepTraversalFsm(sAir, {
        .pos={415.f,1852.f,361.f}, .vel={0.f,140.f,-20.f}, .curPoly=1,
        .onGround=false, .inWater=false, .maxSpeed=250.f, .dt=.01f,
    });
    return airOut.active && sAir.phase == TraversalPhase::AirControl;
}
static_assert(BuildSpeedJumpsAtEdgeCross());

constexpr bool BuildSpeedPastLipSteersForward() {
    constexpr OffMeshLink jump{.start={0,0,0}, .end={0,160,0}, .startPoly=1, .endPoly=2,
                               .takeoffSpeed=250, .type=uint8_t(OffMeshType::Jump), .bidirectional=0};
    TraversalState s;
    StartTraversal(s, OrientLink(jump, 14, 1, 2), false);
    s.phase = TraversalPhase::BuildSpeed;
    const auto out = StepTraversalFsm(s, {
        .pos={0,20,0}, .vel={0,50,0}, .curPoly=1,
        .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f,
    });
    return out.active && out.wishVelocity.y > 0.f;
}
static_assert(BuildSpeedPastLipSteersForward());

constexpr bool SubmergedWaterSwimSurfaces() {
    constexpr OffMeshLink swim{.start={0,0,382}, .end={0,120,382}, .startPoly=1, .endPoly=2,
                               .takeoffSpeed=250, .type=uint8_t(OffMeshType::Jump), .bidirectional=0};
    TraversalState s;
    StartTraversal(s, OrientLink(swim, 15, 1, 2), true);
    const auto out = StepTraversalFsm(s, {
        .pos={0,10,382}, .vel={}, .curPoly=1,
        .onGround=false, .inWater=true, .maxSpeed=250.f, .dt=.01f,
        .nextSeq=0, .onLadder=false, .submerged=true,
    });
    return out.active && out.jump && out.wishVelocity.y > 0.f;
}
static_assert(SubmergedWaterSwimSurfaces());

constexpr bool LongJumpArmsBeforeLip() {
    constexpr OffMeshLink jump{.start={215,-175,-66}, .end={215,17,-111}, .startPoly=1, .endPoly=2,
                               .takeoffSpeed=250, .type=uint8_t(OffMeshType::Jump), .bidirectional=0};
    TraversalState s;
    StartTraversal(s, OrientLink(jump, 16, 1, 2), false);
    s.phase = TraversalPhase::BuildSpeed;
    const auto out = StepTraversalFsm(s, {
        .pos={215.f,-200.f,-66.f}, .vel={0.f,234.f,0.f}, .curPoly=1,
        .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f,
    });
    return out.active && s.phase == TraversalPhase::ArmJump;
}
static_assert(LongJumpArmsBeforeLip());

constexpr bool UpwardCrouchJumpWaitsForClearTakeoff() {
    constexpr OffMeshLink jump{.start={0,0,0}, .end={0,-48,46}, .startPoly=1, .endPoly=2,
                               .takeoffSpeed=250, .type=uint8_t(OffMeshType::CrouchJump), .bidirectional=0};
    auto link = OrientLink(jump, 17, 1, 2);
    link.crouchStart = true;
    TraversalState s;
    StartTraversal(s, link, false);
    s.phase = TraversalPhase::BuildSpeed;
    const auto farOut = StepTraversalFsm(s, {
        .pos={0.f,10.f,0.f}, .vel={0.f,-80.f,0.f}, .curPoly=1,
        .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f,
    });
    if (!farOut.active || s.phase != TraversalPhase::BuildSpeed) return false;
    const auto nearOut = StepTraversalFsm(s, {
        .pos={0.f,4.f,0.f}, .vel={0.f,-80.f,0.f}, .curPoly=1,
        .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f,
    });
    return nearOut.active && s.phase == TraversalPhase::ArmJump;
}
static_assert(UpwardCrouchJumpWaitsForClearTakeoff());

constexpr bool OpenSkyUpwardCrouchJumpKeepsNormalTrigger() {
    constexpr OffMeshLink jump{.start={0,0,0}, .end={0,-48,46}, .startPoly=1, .endPoly=2,
                               .takeoffSpeed=250, .type=uint8_t(OffMeshType::CrouchJump), .bidirectional=0};
    auto link = OrientLink(jump, 19, 1, 2);
    link.crouchStart = false;
    TraversalState s;
    StartTraversal(s, link, false);
    s.phase = TraversalPhase::BuildSpeed;
    const auto out = StepTraversalFsm(s, {
        .pos={0.f,18.f,0.f}, .vel={0.f,-200.f,0.f}, .curPoly=1,
        .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f,
    });
    return out.active && s.phase == TraversalPhase::ArmJump;
}
static_assert(OpenSkyUpwardCrouchJumpKeepsNormalTrigger());

constexpr bool WaterLadderApproachSurfacesToMount() {
    constexpr OffMeshLink ladder{.start={0,0,527}, .end={0,0,1674}, .startPoly=3, .endPoly=4,
                                 .takeoffSpeed=200, .type=uint8_t(OffMeshType::Ladder), .bidirectional=0};
    TraversalState sWet;
    StartTraversal(sWet, OrientLink(ladder, 18, 3, 4), true);
    const auto wetOut = StepTraversalFsm(sWet, {
        .pos={0.f,-30.f,480.f}, .vel={}, .curPoly=3,
        .onGround=false, .inWater=true, .maxSpeed=250.f, .dt=.01f,
        .nextSeq=1, .onLadder=false, .submerged=false,
    });
    if (!wetOut.active || !wetOut.jump) return false;
    TraversalState sDry;
    StartTraversal(sDry, OrientLink(ladder, 18, 3, 4), false);
    const auto dryOut = StepTraversalFsm(sDry, {
        .pos={0.f,-30.f,480.f}, .vel={}, .curPoly=3,
        .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f,
        .nextSeq=1, .onLadder=false, .submerged=false,
    });
    return dryOut.active && !dryOut.jump;
}
static_assert(WaterLadderApproachSurfacesToMount());
constexpr bool BuildSpeedAirborneFarBeforeStartStaysInBuildSpeed() {
    constexpr OffMeshLink jump{.start={0,0,0}, .end={0,-48,46}, .startPoly=1, .endPoly=2,
                               .takeoffSpeed=250, .type=uint8_t(OffMeshType::CrouchJump), .bidirectional=0};
    TraversalState s;
    StartTraversal(s, OrientLink(jump, 20, 1, 2), false);
    s.phase = TraversalPhase::BuildSpeed;
    const auto farOut = StepTraversalFsm(s, {
        .pos={0.f,50.f,20.f}, .vel={0.f,-100.f,0.f}, .curPoly=1,
        .onGround=false, .inWater=false, .maxSpeed=250.f, .dt=.01f,
    });
    if (!farOut.active || s.phase != TraversalPhase::BuildSpeed) return false;
    const auto lipOut = StepTraversalFsm(s, {
        .pos={0.f,4.f,0.f}, .vel={0.f,-100.f,0.f}, .curPoly=1,
        .onGround=false, .inWater=false, .maxSpeed=250.f, .dt=.01f,
    });
    return lipOut.active && s.phase == TraversalPhase::AirControl;
}
static_assert(BuildSpeedAirborneFarBeforeStartStaysInBuildSpeed());

constexpr bool WaterExitAirControlAllowsExtraTime() {
    constexpr OffMeshLink exit{.start={0,0,0}, .end={0,64,48}, .startPoly=1, .endPoly=2,
                               .takeoffSpeed=250, .type=uint8_t(OffMeshType::Jump), .bidirectional=0};
    TraversalState sWet;
    StartTraversal(sWet, OrientLink(exit, 21, 1, 2), /*inWater=*/true);
    sWet.phase = TraversalPhase::AirControl;
    sWet.stateTimeSec = 1.4f;
    const auto wetOut = StepTraversalFsm(sWet, {
        .pos={0.f,20.f,32.f}, .vel={0.f,120.f,80.f}, .curPoly=1,
        .onGround=false, .inWater=true, .maxSpeed=250.f, .dt=.01f,
    });
    if (!wetOut.active || sWet.phase != TraversalPhase::AirControl) return false;
    TraversalState sDry;
    StartTraversal(sDry, OrientLink(exit, 21, 1, 2), /*inWater=*/false);
    sDry.phase = TraversalPhase::AirControl;
    sDry.stateTimeSec = 1.25f;
    const auto dryOut = StepTraversalFsm(sDry, {
        .pos={0.f,20.f,32.f}, .vel={0.f,120.f,80.f}, .curPoly=1,
        .onGround=false, .inWater=false, .maxSpeed=250.f, .dt=.01f,
    });
    return dryOut.active && sDry.phase == TraversalPhase::ConfirmSupport;
}
static_assert(WaterExitAirControlAllowsExtraTime());

constexpr bool ShortRunwayUpwardJumpArmsAtLip() {
    constexpr OffMeshLink jump{.start={1039,393,-111}, .end={991,393,-59}, .startPoly=1, .endPoly=2,
                               .takeoffSpeed=250, .type=uint8_t(OffMeshType::Jump), .bidirectional=0};
    auto link = OrientLink(jump, 22, 1, 2);
    link.crouchStart = false;
    TraversalState s;
    StartTraversal(s, link, false);
    s.phase = TraversalPhase::BuildSpeed;
    const auto out = StepTraversalFsm(s, {
        .pos={1033.f,385.f,-111.f}, .vel={-67.f,0.f,0.f}, .curPoly=1,
        .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f,
    });
    return out.active && s.phase == TraversalPhase::ArmJump;
}
static_assert(ShortRunwayUpwardJumpArmsAtLip());

constexpr bool LadderShaftClimbPreventsLateralFlip() {
    constexpr OffMeshLink ladder{.start={0,0,0}, .end={24,0,200}, .startPoly=3, .endPoly=4,
                                 .takeoffSpeed=200, .type=uint8_t(OffMeshType::Ladder), .bidirectional=1};
    constexpr float maxSpeed = 250.f;
    auto cabs = [](float v) { return v < 0.f ? -v : v; };
    TraversalState s;
    StartTraversal(s, OrientLink(ladder, 23, 3, 4), false);
    const auto out = StepTraversalFsm(s, {
        .pos={24.f,5.f,100.f}, .vel={}, .curPoly=3, .onGround=false, .inWater=false,
        .maxSpeed=maxSpeed, .dt=.01f, .nextSeq=1, .onLadder=true,
    });
    return out.active && out.wishVelocity.x > 0.8f * maxSpeed && cabs(out.wishVelocity.y) < 0.25f * maxSpeed;
}
static_assert(LadderShaftClimbPreventsLateralFlip());

constexpr bool LongJumpEdgeCrossArmsBeforeTickStepOff() {
    constexpr OffMeshLink jump{.start={215,-175,-66}, .end={215,17,-111}, .startPoly=1, .endPoly=2,
                               .takeoffSpeed=250, .type=uint8_t(OffMeshType::Jump), .bidirectional=0};
    TraversalState s;
    StartTraversal(s, OrientLink(jump, 24, 1, 2), false);
    s.phase = TraversalPhase::BuildSpeed;
    const auto out = StepTraversalFsm(s, {
        .pos={222.f,-183.f,-66.f}, .vel={-170.f,161.f,0.f}, .curPoly=1,
        .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f,
    });
    return out.active && s.phase == TraversalPhase::ArmJump;
}
static_assert(LongJumpEdgeCrossArmsBeforeTickStepOff());

constexpr bool OffsetLadderApproachesFrontMountWithinTenUnits() {
    constexpr OffMeshLink ladder{.start={195.5f,575.f,215.f}, .end={195.5f,592.5f,362.f}, .startPoly=3, .endPoly=4,
                                 .takeoffSpeed=200, .type=uint8_t(OffMeshType::Ladder), .bidirectional=1};
    TraversalState s;
    StartTraversal(s, OrientLink(ladder, 25, 3, 4), false);
    const auto out = StepTraversalFsm(s, {
        .pos={206.f,584.f,215.f}, .vel={}, .curPoly=3, .onGround=true, .inWater=false,
        .maxSpeed=250.f, .dt=.01f, .nextSeq=1, .onLadder=false,
    });
    return out.active && out.wishVelocity.y < 0.f;
}
static_assert(OffsetLadderApproachesFrontMountWithinTenUnits());

constexpr bool LadderShaftDeadbandSuppressesMicroLateralDrift() {
    constexpr OffMeshLink ladder{.start={0,0,0}, .end={24,0,200}, .startPoly=3, .endPoly=4,
                                 .takeoffSpeed=200, .type=uint8_t(OffMeshType::Ladder), .bidirectional=1};
    constexpr float maxSpeed = 250.f;
    auto cabs = [](float v) { return v < 0.f ? -v : v; };
    TraversalState s;
    StartTraversal(s, OrientLink(ladder, 26, 3, 4), false);
    const auto out = StepTraversalFsm(s, {
        .pos={20.f,3.f,100.f}, .vel={}, .curPoly=3, .onGround=false, .inWater=false,
        .maxSpeed=maxSpeed, .dt=.01f, .nextSeq=1, .onLadder=true,
    });
    return out.active && cabs(out.wishVelocity.y) < 1e-3f && out.wishVelocity.x > 0.99f * maxSpeed;
}
static_assert(LadderShaftDeadbandSuppressesMicroLateralDrift());

constexpr bool WaterOffsetLadderUsesWiderApproachTolerance() {
    constexpr OffMeshLink ladder{.start={-2892,-2206,527}, .end={-2892,-2224,1676}, .startPoly=3, .endPoly=4,
                                 .takeoffSpeed=200, .type=uint8_t(OffMeshType::Ladder), .bidirectional=1};
    constexpr float maxSpeed = 250.f;
    TraversalState s;
    StartTraversal(s, OrientLink(ladder, 27, 3, 4), true);
    const auto out = StepTraversalFsm(s, {
        .pos={-2887.f,-2195.f,498.f}, .vel={}, .curPoly=3, .onGround=false, .inWater=true,
        .maxSpeed=maxSpeed, .dt=.01f, .nextSeq=1, .onLadder=false,
    });
    const float speedSq = out.wishVelocity.x * out.wishVelocity.x + out.wishVelocity.y * out.wishVelocity.y;
    const float minSpeed = 0.95f * maxSpeed;
    return out.active && out.wishVelocity.y < 0.f && speedSq > minSpeed * minSpeed;
}
static_assert(WaterOffsetLadderUsesWiderApproachTolerance());

constexpr bool LongJumpSlowApproachWaitsPastFourteenUnits() {
    constexpr OffMeshLink jump{.start={215,-175,-66}, .end={215,17,-111}, .startPoly=1, .endPoly=2,
                               .takeoffSpeed=250, .type=uint8_t(OffMeshType::Jump), .bidirectional=0};
    TraversalState s;
    StartTraversal(s, OrientLink(jump, 28, 1, 2), false);
    s.phase = TraversalPhase::BuildSpeed;
    const auto out = StepTraversalFsm(s, {
        .pos={215.f,-185.f,-66.f}, .vel={0.f,130.f,0.f}, .curPoly=1,
        .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f,
    });
    return out.active && s.phase == TraversalPhase::BuildSpeed;
}
static_assert(LongJumpSlowApproachWaitsPastFourteenUnits());

constexpr bool ShortRunwayUpwardJumpArmsBeforeTickStepOff() {
    constexpr OffMeshLink jump{.start={-217.f,641.f,1498.f}, .end={-217.f,561.f,1519.f}, .startPoly=1, .endPoly=2,
                               .takeoffSpeed=250, .type=uint8_t(OffMeshType::Jump), .bidirectional=0};
    TraversalState s;
    StartTraversal(s, OrientLink(jump, 29, 1, 2), false);
    s.phase = TraversalPhase::BuildSpeed;
    const auto out = StepTraversalFsm(s, {
        .pos={-202.f,644.f,1498.f}, .vel={41.f,-129.f,0.f}, .curPoly=1,
        .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f,
    });
    return out.active && s.phase == TraversalPhase::ArmJump;
}
static_assert(ShortRunwayUpwardJumpArmsBeforeTickStepOff());

constexpr bool ShortRunwayUpwardJumpWaitsFarFromLip() {
    constexpr OffMeshLink jump{.start={-217.f,641.f,1498.f}, .end={-217.f,561.f,1519.f}, .startPoly=1, .endPoly=2,
                               .takeoffSpeed=250, .type=uint8_t(OffMeshType::Jump), .bidirectional=0};
    TraversalState s;
    StartTraversal(s, OrientLink(jump, 30, 1, 2), false);
    s.phase = TraversalPhase::BuildSpeed;
    s.stateTimeSec = 0.05f;
    const auto out = StepTraversalFsm(s, {
        .pos={-217.f,660.f,1498.f}, .vel={0.f,-129.f,0.f}, .curPoly=1,
        .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f,
    });
    return out.active && s.phase == TraversalPhase::BuildSpeed;
}
static_assert(ShortRunwayUpwardJumpWaitsFarFromLip());

constexpr bool LadderUpDoesNotExitAtStartOffsetBeforeReachingTopLedge() {
    constexpr OffMeshLink ladder{.start={236.f,948.f,1744.f}, .end={236.f,929.f,1931.f}, .startPoly=3, .endPoly=4,
                                 .takeoffSpeed=200, .type=uint8_t(OffMeshType::Ladder), .bidirectional=1};
    TraversalState s;
    StartTraversal(s, OrientLink(ladder, 31, 3, 4), false);
    const auto back = StepTraversalFsm(s, {
        .pos={234.f,947.f,1935.f}, .vel={}, .curPoly=3, .onGround=false, .inWater=false,
        .maxSpeed=250.f, .dt=.01f, .nextSeq=1, .onLadder=true,
    });
    if (!back.active || back.succeeded || back.wishVelocity.y >= 0.f) return false;
    const auto top = StepTraversalFsm(s, {
        .pos={236.f,929.f,1935.f}, .vel={}, .curPoly=4, .onGround=false, .inWater=false,
        .maxSpeed=250.f, .dt=.01f, .nextSeq=2, .onLadder=true,
    });
    return top.succeeded && !top.active;
}
static_assert(LadderUpDoesNotExitAtStartOffsetBeforeReachingTopLedge());

constexpr bool LongJumpAlignsTowardEndWithinTwentyFourUnits() {
    constexpr OffMeshLink jump{.start={215.f,-175.f,-66.f}, .end={215.f,17.f,-111.f}, .startPoly=1, .endPoly=2,
                               .takeoffSpeed=250, .type=uint8_t(OffMeshType::Jump), .bidirectional=0};
    TraversalState s;
    StartTraversal(s, OrientLink(jump, 32, 1, 2), false);
    s.phase = TraversalPhase::BuildSpeed;
    const auto out = StepTraversalFsm(s, {
        .pos={231.f,-191.f,-66.f}, .vel={-68.f,255.f,0.f}, .curPoly=1,
        .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f,
    });
    return out.active && out.wishVelocity.y > 0.95f * 250.f;
}
static_assert(LongJumpAlignsTowardEndWithinTwentyFourUnits());

constexpr bool LongJumpLastDitchLipArmsAtModerateForwardSpeed() {
    constexpr OffMeshLink jump{.start={215.f,-175.f,-66.f}, .end={215.f,17.f,-111.f}, .startPoly=1, .endPoly=2,
                               .takeoffSpeed=250, .type=uint8_t(OffMeshType::Jump), .bidirectional=0};
    TraversalState s;
    StartTraversal(s, OrientLink(jump, 33, 1, 2), false);
    s.phase = TraversalPhase::BuildSpeed;
    const auto out = StepTraversalFsm(s, {
        .pos={220.f,-180.f,-66.f}, .vel={-151.f,104.f,0.f}, .curPoly=1,
        .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f,
    });
    return out.active && s.phase == TraversalPhase::ArmJump;
}
static_assert(LongJumpLastDitchLipArmsAtModerateForwardSpeed());

constexpr bool BuildSpeedEmitsJumpOnSameTickAsArmJump() {
    constexpr OffMeshLink jump{.start={215.f,-175.f,-66.f}, .end={215.f,17.f,-111.f}, .startPoly=1, .endPoly=2,
                               .takeoffSpeed=250, .type=uint8_t(OffMeshType::Jump), .bidirectional=0};
    TraversalState s;
    StartTraversal(s, OrientLink(jump, 34, 1, 2), false);
    s.phase = TraversalPhase::BuildSpeed;
    const auto tick1 = StepTraversalFsm(s, {
        .pos={225.f,-190.f,-66.f}, .vel={-151.f,216.f,0.f}, .curPoly=1,
        .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=7,
    });
    if (!tick1.active || !tick1.jump || !tick1.hasSeq || tick1.seq != 7 || s.phase != TraversalPhase::ArmJump) {
        return false;
    }
    const auto tick2 = StepTraversalFsm(s, {
        .pos={218.f,-175.f,-50.f}, .vel={-151.f,216.f,210.f}, .curPoly=1,
        .onGround=false, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=8,
    });
    return tick2.active && !tick2.jump && s.phase == TraversalPhase::AirControl;
}
static_assert(BuildSpeedEmitsJumpOnSameTickAsArmJump());

constexpr bool AlignFallsThroughToBuildSpeedAndJumpsImmediately() {
    constexpr OffMeshLink jump{.start={215.f,-175.f,-66.f}, .end={215.f,17.f,-111.f}, .startPoly=1, .endPoly=2,
                               .takeoffSpeed=250, .type=uint8_t(OffMeshType::Jump), .bidirectional=0};
    TraversalState s;
    StartTraversal(s, OrientLink(jump, 35, 1, 2), false);
    if (s.phase != TraversalPhase::Align) return false;
    const auto out = StepTraversalFsm(s, {
        .pos={227.f,-190.f,-66.f}, .vel={-128.f,218.f,0.f}, .curPoly=1,
        .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=5,
    });
    return out.active && out.jump && out.hasSeq && out.seq == 5 && s.phase == TraversalPhase::ArmJump;
}
static_assert(AlignFallsThroughToBuildSpeedAndJumpsImmediately());

constexpr bool ObliqueHighSpeedApproachWaitsToAlignBeforeEarlyJump() {
    constexpr OffMeshLink jump{.start={2240.f,-3072.f,0.f}, .end={2208.f,-3024.f,32.f}, .startPoly=1, .endPoly=2,
                               .takeoffSpeed=250, .type=uint8_t(OffMeshType::Jump), .bidirectional=0};
    TraversalState s;
    StartTraversal(s, OrientLink(jump, 36, 1, 2), false);
    s.phase = TraversalPhase::BuildSpeed;
    const auto out = StepTraversalFsm(s, {
        .pos={2245.f,-3082.f,0.f}, .vel={-270.f,83.f,0.f}, .curPoly=1,
        .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f,
    });
    return out.active && !out.jump && s.phase == TraversalPhase::BuildSpeed;
}
static_assert(ObliqueHighSpeedApproachWaitsToAlignBeforeEarlyJump());

constexpr bool FallingOnUpwardJumpDoesNotShortcutToAirControl() {
    constexpr OffMeshLink jump{.start={0.f,0.f,0.f}, .end={0.f,48.f,32.f}, .startPoly=1, .endPoly=2,
                               .takeoffSpeed=250, .type=uint8_t(OffMeshType::Jump), .bidirectional=0};
    TraversalState sFall;
    StartTraversal(sFall, OrientLink(jump, 37, 1, 2), false);
    sFall.phase = TraversalPhase::BuildSpeed;
    const auto fallOut = StepTraversalFsm(sFall, {
        .pos={0.f,-10.f,0.f}, .vel={0.f,0.f,-10.f}, .curPoly=1,
        .onGround=false, .inWater=false, .maxSpeed=250.f, .dt=.01f,
    });
    if (!fallOut.active || fallOut.jump || sFall.phase != TraversalPhase::BuildSpeed) return false;
    TraversalState sFlat;
    StartTraversal(sFlat, OrientLink(jump, 37, 1, 2), false);
    sFlat.phase = TraversalPhase::BuildSpeed;
    const auto flatOut = StepTraversalFsm(sFlat, {
        .pos={0.f,-10.f,0.f}, .vel={0.f,0.f,0.f}, .curPoly=1,
        .onGround=false, .inWater=false, .maxSpeed=250.f, .dt=.01f,
    });
    return flatOut.active && sFlat.phase == TraversalPhase::AirControl;
}
static_assert(FallingOnUpwardJumpDoesNotShortcutToAirControl());

constexpr bool ShortDeepDropStepsOffWithoutJumping() {
    constexpr OffMeshLink drop{.start={0.f,0.f,0.f}, .end={0.f,48.f,-251.f}, .startPoly=1, .endPoly=2,
                               .takeoffSpeed=250, .type=uint8_t(OffMeshType::Jump), .bidirectional=0};
    TraversalState sGround;
    StartTraversal(sGround, OrientLink(drop, 38, 1, 2), false);
    sGround.phase = TraversalPhase::BuildSpeed;
    sGround.stateTimeSec = 0.10f;
    const auto groundOut = StepTraversalFsm(sGround, {
        .pos={0.f,-10.f,0.f}, .vel={0.f,250.f,0.f}, .curPoly=1,
        .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f,
    });
    if (!groundOut.active || groundOut.jump || sGround.phase != TraversalPhase::BuildSpeed) return false;

    TraversalState sAir;
    StartTraversal(sAir, OrientLink(drop, 38, 1, 2), false);
    sAir.phase = TraversalPhase::BuildSpeed;
    const auto airOut = StepTraversalFsm(sAir, {
        .pos={0.f,-14.f,0.f}, .vel={0.f,200.f,-20.f}, .curPoly=1,
        .onGround=false, .inWater=false, .maxSpeed=250.f, .dt=.01f,
    });
    if (!airOut.active || airOut.jump || sAir.phase != TraversalPhase::AirControl) return false;

    TraversalState sTimeout;
    StartTraversal(sTimeout, OrientLink(drop, 38, 1, 2), false);
    sTimeout.phase = TraversalPhase::BuildSpeed;
    sTimeout.stateTimeSec = 0.85f;
    const auto timeoutOut = StepTraversalFsm(sTimeout, {
        .pos={0.f,-10.f,0.f}, .vel={0.f,0.f,0.f}, .curPoly=1,
        .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=1,
    });
    if (!timeoutOut.active || !timeoutOut.jump || sTimeout.phase != TraversalPhase::ArmJump) return false;

    auto waterLink = OrientLink(drop, 38, 1, 2);
    waterLink.waterLanding = true;
    TraversalState sWater;
    StartTraversal(sWater, waterLink, false);
    sWater.phase = TraversalPhase::BuildSpeed;
    sWater.stateTimeSec = 0.10f;
    const auto waterOut = StepTraversalFsm(sWater, {
        .pos={0.f,-10.f,0.f}, .vel={0.f,250.f,0.f}, .curPoly=1,
        .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=2,
    });
    return waterOut.active && waterOut.jump && sWater.phase == TraversalPhase::ArmJump;
}
static_assert(ShortDeepDropStepsOffWithoutJumping());

constexpr bool LongJumpEdgeCrossWaitsWhenDivergingLaterally() {
    constexpr OffMeshLink jump{.start={0.f,0.f,0.f}, .end={0.f,160.f,0.f}, .startPoly=1, .endPoly=2,
                               .takeoffSpeed=250, .type=uint8_t(OffMeshType::Jump), .bidirectional=0};
    TraversalState sDiv;
    StartTraversal(sDiv, OrientLink(jump, 39, 1, 2), false);
    sDiv.phase = TraversalPhase::BuildSpeed;
    const auto divOut = StepTraversalFsm(sDiv, {
        .pos={10.f,-12.f,0.f}, .vel={120.f,200.f,0.f}, .curPoly=1,
        .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f,
    });
    if (!divOut.active || divOut.jump || sDiv.phase != TraversalPhase::BuildSpeed) return false;

    TraversalState sConv;
    StartTraversal(sConv, OrientLink(jump, 39, 1, 2), false);
    sConv.phase = TraversalPhase::BuildSpeed;
    const auto convOut = StepTraversalFsm(sConv, {
        .pos={10.f,-12.f,0.f}, .vel={-120.f,200.f,0.f}, .curPoly=1,
        .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=1,
    });
    return convOut.active && convOut.jump && sConv.phase == TraversalPhase::ArmJump;
}
static_assert(LongJumpEdgeCrossWaitsWhenDivergingLaterally());

constexpr bool AirControlExitsEarlyWhenWedgedOnSteepSlope() {
    constexpr OffMeshLink jump{.start={0.f,0.f,0.f}, .end={0.f,64.f,0.f}, .startPoly=1, .endPoly=2,
                               .takeoffSpeed=250, .type=uint8_t(OffMeshType::Jump), .bidirectional=0};
    TraversalState sWedged;
    StartTraversal(sWedged, OrientLink(jump, 40, 1, 2), false);
    sWedged.phase = TraversalPhase::AirControl;
    sWedged.stateTimeSec = 0.54f;
    const auto wedgedOut = StepTraversalFsm(sWedged, {
        .pos={0.f,20.f,0.f}, .vel={0.f,-1.f,-7.f}, .curPoly=1,
        .onGround=false, .inWater=false, .maxSpeed=250.f, .dt=.01f,
    });
    if (!wedgedOut.active || sWedged.phase != TraversalPhase::ConfirmSupport) return false;

    TraversalState sZero;
    StartTraversal(sZero, OrientLink(jump, 40, 1, 2), false);
    sZero.phase = TraversalPhase::AirControl;
    sZero.stateTimeSec = 0.54f;
    const auto zeroOut = StepTraversalFsm(sZero, {
        .pos={0.f,20.f,0.f}, .vel={0.f,0.f,0.f}, .curPoly=1,
        .onGround=false, .inWater=false, .maxSpeed=250.f, .dt=.01f,
    });
    return zeroOut.active && sZero.phase == TraversalPhase::AirControl;
}
static_assert(AirControlExitsEarlyWhenWedgedOnSteepSlope());

constexpr bool StepDropAirborneFarLaterallyStaysInBuildSpeed() {
    constexpr OffMeshLink drop{.start={0.f,0.f,0.f}, .end={0.f,48.f,-251.f}, .startPoly=1, .endPoly=2,
                               .takeoffSpeed=250, .type=uint8_t(OffMeshType::Jump), .bidirectional=0};
    TraversalState sFar;
    StartTraversal(sFar, OrientLink(drop, 41, 1, 2), false);
    sFar.phase = TraversalPhase::BuildSpeed;
    sFar.stateTimeSec = 0.05f;
    const auto farOut = StepTraversalFsm(sFar, {
        .pos={70.f,-10.f,0.f}, .vel={0.f,200.f,-20.f}, .curPoly=1,
        .onGround=false, .inWater=false, .maxSpeed=250.f, .dt=.01f,
    });
    if (!farOut.active || farOut.jump || sFar.phase != TraversalPhase::BuildSpeed) return false;

    TraversalState sNear;
    StartTraversal(sNear, OrientLink(drop, 41, 1, 2), false);
    sNear.phase = TraversalPhase::BuildSpeed;
    const auto nearOut = StepTraversalFsm(sNear, {
        .pos={40.f,30.f,0.f}, .vel={0.f,200.f,-20.f}, .curPoly=1,
        .onGround=false, .inWater=false, .maxSpeed=250.f, .dt=.01f,
    });
    return nearOut.active && !nearOut.jump && sNear.phase == TraversalPhase::AirControl;
}
static_assert(StepDropAirborneFarLaterallyStaysInBuildSpeed());

constexpr bool BuildSpeedSucceedsWhenDroppedOntoEndPoly() {
    constexpr OffMeshLink jump{.start={0.f,0.f,0.f}, .end={0.f,160.f,-80.f}, .startPoly=1, .endPoly=2,
                               .takeoffSpeed=250, .type=uint8_t(OffMeshType::Jump), .bidirectional=0};
    TraversalState sLanded;
    StartTraversal(sLanded, OrientLink(jump, 42, 1, 2), false);
    sLanded.phase = TraversalPhase::BuildSpeed;
    const auto landedOut = StepTraversalFsm(sLanded, {
        .pos={0.f,140.f,-80.f}, .vel={0.f,100.f,0.f}, .curPoly=2,
        .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f,
    });
    return landedOut.succeeded && !landedOut.failed && !landedOut.active && !sLanded.active;
}
static_assert(BuildSpeedSucceedsWhenDroppedOntoEndPoly());

constexpr bool BuildSpeedAbortsWhenFallenBelowTakeoffLedge() {
    constexpr OffMeshLink jump{.start={0.f,0.f,0.f}, .end={0.f,160.f,0.f}, .startPoly=1, .endPoly=2,
                               .takeoffSpeed=250, .type=uint8_t(OffMeshType::Jump), .bidirectional=0};
    TraversalState sFallen;
    StartTraversal(sFallen, OrientLink(jump, 43, 1, 2), false);
    sFallen.phase = TraversalPhase::BuildSpeed;
    const auto fallenOut = StepTraversalFsm(sFallen, {
        .pos={0.f,-20.f,-60.f}, .vel={0.f,100.f,0.f}, .curPoly=1,
        .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f,
    });
    if (!fallenOut.failed || fallenOut.active || sFallen.active) return false;

    TraversalState sNear;
    StartTraversal(sNear, OrientLink(jump, 43, 1, 2), false);
    sNear.phase = TraversalPhase::BuildSpeed;
    const auto nearOut = StepTraversalFsm(sNear, {
        .pos={0.f,-20.f,-20.f}, .vel={0.f,100.f,0.f}, .curPoly=1,
        .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f,
    });
    return nearOut.active && !nearOut.failed && sNear.active;
}
static_assert(BuildSpeedAbortsWhenFallenBelowTakeoffLedge());

constexpr bool LongJumpWaitsAtTwentyOneUnitsUntilNearFullSpeed() {
    constexpr OffMeshLink jump{.start={0.f,0.f,0.f}, .end={0.f,176.f,0.f}, .startPoly=1, .endPoly=2,
                               .takeoffSpeed=250, .type=uint8_t(OffMeshType::Jump), .bidirectional=0};
    TraversalState sSlow;
    StartTraversal(sSlow, OrientLink(jump, 44, 1, 2), false);
    sSlow.phase = TraversalPhase::BuildSpeed;
    const auto slowOut = StepTraversalFsm(sSlow, {
        .pos={0.f,-21.f,0.f}, .vel={0.f,215.f,0.f}, .curPoly=1,
        .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f,
    });
    if (!slowOut.active || slowOut.jump || sSlow.phase != TraversalPhase::BuildSpeed) return false;

    TraversalState sFast;
    StartTraversal(sFast, OrientLink(jump, 44, 1, 2), false);
    sFast.phase = TraversalPhase::BuildSpeed;
    const auto fastOut = StepTraversalFsm(sFast, {
        .pos={0.f,-21.f,0.f}, .vel={0.f,230.f,0.f}, .curPoly=1,
        .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=1,
    });
    return fastOut.active && fastOut.jump && sFast.phase == TraversalPhase::ArmJump;
}
static_assert(LongJumpWaitsAtTwentyOneUnitsUntilNearFullSpeed());

constexpr bool ObliqueUpwardJumpAtFiveUnitsWaitsToAlign() {
    constexpr OffMeshLink jump{.start={2240.f,-3072.f,0.f}, .end={2208.f,-3024.f,32.f}, .startPoly=1, .endPoly=2,
                               .takeoffSpeed=250, .type=uint8_t(OffMeshType::Jump), .bidirectional=0};
    TraversalState sOblique;
    StartTraversal(sOblique, OrientLink(jump, 45, 1, 2), false);
    sOblique.phase = TraversalPhase::BuildSpeed;
    const auto obliqueOut = StepTraversalFsm(sOblique, {
        .pos={2234.f,-3082.f,0.f}, .vel={-264.f,92.f,0.f}, .curPoly=1,
        .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f,
    });
    if (!obliqueOut.active || obliqueOut.jump || sOblique.phase != TraversalPhase::BuildSpeed) return false;

    TraversalState sAligned;
    StartTraversal(sAligned, OrientLink(jump, 45, 1, 2), false);
    sAligned.phase = TraversalPhase::BuildSpeed;
    const auto alignedOut = StepTraversalFsm(sAligned, {
        .pos={2234.f,-3082.f,0.f}, .vel={-111.f,166.f,0.f}, .curPoly=1,
        .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=1,
    });
    return alignedOut.active && alignedOut.jump && sAligned.phase == TraversalPhase::ArmJump;
}
static_assert(ObliqueUpwardJumpAtFiveUnitsWaitsToAlign());

constexpr bool CrouchTunnelUpwardJumpWaitsUntilAlignedForward() {
    constexpr OffMeshLink jump{.start={1007.f,385.f,-144.f}, .end={1039.f,385.f,-111.f}, .startPoly=1, .endPoly=2,
                               .takeoffSpeed=250, .type=uint8_t(OffMeshType::CrouchJump), .bidirectional=0};
    auto link = OrientLink(jump, 46, 1, 2);
    link.crouchStart = true;

    TraversalState sOblique;
    StartTraversal(sOblique, link, false);
    sOblique.phase = TraversalPhase::BuildSpeed;
    const auto obliqueOut = StepTraversalFsm(sOblique, {
        .pos={1003.f,380.f,-144.f}, .vel={54.f,51.f,0.f}, .curPoly=1,
        .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f,
    });
    if (!obliqueOut.active || obliqueOut.jump || sOblique.phase != TraversalPhase::BuildSpeed) return false;

    TraversalState sAligned;
    StartTraversal(sAligned, link, false);
    sAligned.phase = TraversalPhase::BuildSpeed;
    const auto alignedOut = StepTraversalFsm(sAligned, {
        .pos={1003.f,380.f,-144.f}, .vel={82.f,5.f,0.f}, .curPoly=1,
        .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=1,
    });
    return alignedOut.active && alignedOut.jump && sAligned.phase == TraversalPhase::ArmJump;
}
static_assert(CrouchTunnelUpwardJumpWaitsUntilAlignedForward());

constexpr bool WaterExitWaitsToAlignBeforeLeapingSideways() {
    constexpr OffMeshLink exit{.start={2840.f,-2376.f,-608.f}, .end={2840.f,-2304.f,-576.f}, .startPoly=1, .endPoly=2,
                               .takeoffSpeed=250, .type=uint8_t(OffMeshType::Jump), .bidirectional=0};
    TraversalState sOblique;
    StartTraversal(sOblique, OrientLink(exit, 47, 1, 2), /*inWater=*/true);
    const auto obliqueOut = StepTraversalFsm(sOblique, {
        .pos={2851.f,-2400.f,-590.f}, .vel={114.f,33.f,0.f}, .curPoly=1,
        .onGround=false, .inWater=true, .maxSpeed=250.f, .dt=.01f,
    });
    if (!obliqueOut.active || !obliqueOut.jump || sOblique.phase != TraversalPhase::BuildSpeed) return false;

    TraversalState sAligned;
    StartTraversal(sAligned, OrientLink(exit, 47, 1, 2), /*inWater=*/true);
    const auto alignedOut = StepTraversalFsm(sAligned, {
        .pos={2851.f,-2400.f,-590.f}, .vel={10.f,120.f,0.f}, .curPoly=1,
        .onGround=false, .inWater=true, .maxSpeed=250.f, .dt=.01f, .nextSeq=1,
    });
    return alignedOut.active && alignedOut.jump && sAligned.phase == TraversalPhase::ArmJump;
}
static_assert(WaterExitWaitsToAlignBeforeLeapingSideways());

constexpr bool DiagonalPlankAlignDoesNotTurnAwayFromJumpDir() {
    constexpr OffMeshLink jump{.start={2266.f,166.f,1898.f}, .end={2122.f,278.f,1902.f}, .startPoly=1, .endPoly=2,
                               .takeoffSpeed=250, .type=uint8_t(OffMeshType::Jump), .bidirectional=0};
    TraversalState s;
    StartTraversal(s, OrientLink(jump, 48, 1, 2), false);
    const auto out = StepTraversalFsm(s, {
        .pos={2304.f,164.f,1898.f}, .vel={-270.f,41.f,0.f}, .curPoly=1,
        .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f,
    });
    return out.active && s.phase == TraversalPhase::BuildSpeed && out.wishVelocity.y >= 0.f;
}
static_assert(DiagonalPlankAlignDoesNotTurnAwayFromJumpDir());

constexpr bool LongJumpMidAirCrouchesPastApex() {
    constexpr OffMeshLink jump{.start={0.f,0.f,0.f}, .end={190.f,0.f,4.f}, .startPoly=1, .endPoly=2,
                               .takeoffSpeed=250, .type=uint8_t(OffMeshType::Jump), .bidirectional=0};
    TraversalState sPastApex;
    StartTraversal(sPastApex, OrientLink(jump, 49, 1, 2), false);
    sPastApex.phase = TraversalPhase::AirControl;
    const auto pastApex = StepTraversalFsm(sPastApex, {
        .pos={90.f,0.f,20.f}, .vel={250.f,0.f,80.f}, .curPoly=1,
        .onGround=false, .inWater=false, .maxSpeed=250.f, .dt=.01f,
    });
    if (!pastApex.active || !pastApex.crouch) return false;

    TraversalState sRising;
    StartTraversal(sRising, OrientLink(jump, 49, 1, 2), false);
    sRising.phase = TraversalPhase::AirControl;
    const auto rising = StepTraversalFsm(sRising, {
        .pos={30.f,0.f,10.f}, .vel={250.f,0.f,200.f}, .curPoly=1,
        .onGround=false, .inWater=false, .maxSpeed=250.f, .dt=.01f,
    });
    if (!rising.active || rising.crouch) return false;

    TraversalState sGrounded;
    StartTraversal(sGrounded, OrientLink(jump, 49, 1, 2), false);
    sGrounded.phase = TraversalPhase::AirControl;
    const auto grounded = StepTraversalFsm(sGrounded, {
        .pos={90.f,0.f,0.f}, .vel={250.f,0.f,80.f}, .curPoly=1,
        .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f,
    });
    return grounded.active && !grounded.crouch;
}
static_assert(LongJumpMidAirCrouchesPastApex());

constexpr bool MaxRangeFlatLongJumpWaitsUntilNearLip() {
    constexpr OffMeshLink jump{.start={2298.f,182.f,1898.f}, .end={2122.f,278.f,1902.f}, .startPoly=1, .endPoly=2,
                               .takeoffSpeed=250, .type=uint8_t(OffMeshType::Jump), .bidirectional=0};
    auto csqrt = [](float x) {
        float g = x > 1.f ? x : 1.f;
        for (int i = 0; i < 16; ++i) g = 0.5f * (g + x / g);
        return g;
    };
    const float dx = jump.end.x - jump.start.x;
    const float dy = jump.end.y - jump.start.y;
    const float len = csqrt(dx * dx + dy * dy);
    const Vec3 dir{dx / len, dy / len, 0.f};
    const Vec3 vel = dir * 270.f;

    TraversalState sEarly;
    StartTraversal(sEarly, OrientLink(jump, 50, 1, 2), false);
    sEarly.phase = TraversalPhase::BuildSpeed;
    const auto early = StepTraversalFsm(sEarly, {
        .pos=jump.start - dir * 21.f, .vel=vel, .curPoly=1,
        .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=1,
    });
    if (!early.active || early.jump || sEarly.phase != TraversalPhase::BuildSpeed) return false;

    TraversalState sLip;
    StartTraversal(sLip, OrientLink(jump, 50, 1, 2), false);
    sLip.phase = TraversalPhase::BuildSpeed;
    const auto lip = StepTraversalFsm(sLip, {
        .pos=jump.start - dir * 10.f, .vel=vel, .curPoly=1,
        .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=2,
    });
    return lip.active && lip.jump && sLip.phase == TraversalPhase::ArmJump;
}
static_assert(MaxRangeFlatLongJumpWaitsUntilNearLip());

constexpr bool LaterallyOffsetUpwardJumpSteersToTakeoffStart() {
    constexpr OffMeshLink jump{.start={-305.f,393.f,-59.f}, .end={-305.f,337.f,-16.f}, .startPoly=1, .endPoly=2,
                               .takeoffSpeed=250, .type=uint8_t(OffMeshType::Jump), .bidirectional=0};
    TraversalState s;
    StartTraversal(s, OrientLink(jump, 51, 1, 2), false);
    s.phase = TraversalPhase::BuildSpeed;
    const auto out = StepTraversalFsm(s, {
        .pos={-361.f,391.f,-59.f}, .vel={0.f,0.f,0.f}, .curPoly=1,
        .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f,
    });
    return out.active && out.wishVelocity.x > 0.9f * 250.f;
}
static_assert(LaterallyOffsetUpwardJumpSteersToTakeoffStart());

constexpr bool CrouchTunnelDoesNotBypassTightReadyAfterMinWait() {
    constexpr OffMeshLink jump{.start={1007.f,385.f,-144.f}, .end={1039.f,385.f,-111.f}, .startPoly=1, .endPoly=2,
                               .takeoffSpeed=250, .type=uint8_t(OffMeshType::CrouchJump), .bidirectional=0};
    auto link = OrientLink(jump, 52, 1, 2);
    link.crouchStart = true;

    TraversalState sWait;
    StartTraversal(sWait, link, false);
    sWait.phase = TraversalPhase::BuildSpeed;
    sWait.stateTimeSec = 0.45f;
    const auto waitOut = StepTraversalFsm(sWait, {
        .pos={998.f,385.f,-144.f}, .vel={87.f,0.f,0.f}, .curPoly=1,
        .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=1,
    });
    if (!waitOut.active || waitOut.jump || sWait.phase != TraversalPhase::BuildSpeed) return false;

    TraversalState sReady;
    StartTraversal(sReady, link, false);
    sReady.phase = TraversalPhase::BuildSpeed;
    sReady.stateTimeSec = 0.45f;
    const auto readyOut = StepTraversalFsm(sReady, {
        .pos={1003.f,385.f,-144.f}, .vel={87.f,0.f,0.f}, .curPoly=1,
        .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=2,
    });
    return readyOut.active && readyOut.jump && sReady.phase == TraversalPhase::ArmJump;
}
static_assert(CrouchTunnelDoesNotBypassTightReadyAfterMinWait());

constexpr bool UpwardJumpDivergingAtLipWaitsToAlign() {
    constexpr OffMeshLink jump{.start={607.f,281.f,37.5f}, .end={543.f,281.f,95.6f}, .startPoly=1, .endPoly=2,
                               .takeoffSpeed=250, .type=uint8_t(OffMeshType::Jump), .bidirectional=0};
    const auto link = OrientLink(jump, 53, 1, 2);
    TraversalState sDiv, sConv;
    StartTraversal(sDiv, link, false);
    sDiv.phase = TraversalPhase::BuildSpeed;
    const auto divOut = StepTraversalFsm(sDiv, {.pos={608.f,298.f,37.5f}, .vel={-178.f,133.f,0.f}, .curPoly=1,
                                                  .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=1});
    if (!divOut.active || divOut.jump || sDiv.phase != TraversalPhase::BuildSpeed) return false;
    StartTraversal(sConv, link, false);
    sConv.phase = TraversalPhase::BuildSpeed;
    const auto convOut = StepTraversalFsm(sConv, {.pos={608.f,298.f,37.5f}, .vel={-200.f,-40.f,0.f}, .curPoly=1,
                                                    .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=2});
    return convOut.active && convOut.jump && sConv.phase == TraversalPhase::ArmJump;
}
static_assert(UpwardJumpDivergingAtLipWaitsToAlign());

constexpr bool MinWaitDoesNotJumpWhileMovingBackward() {
    constexpr OffMeshLink jump{.start={183.f,289.f,130.f}, .end={183.f,337.f,68.f}, .startPoly=1, .endPoly=2,
                               .takeoffSpeed=250, .type=uint8_t(OffMeshType::Jump), .bidirectional=0};
    const auto link = OrientLink(jump, 54, 1, 2);
    TraversalState sBack, sFwd;
    StartTraversal(sBack, link, false);
    sBack.phase = TraversalPhase::BuildSpeed;
    sBack.stateTimeSec = 0.4f;
    const auto backOut = StepTraversalFsm(sBack, {.pos={183.f,280.f,130.f}, .vel={0.f,-120.f,0.f}, .curPoly=1,
                                                    .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=1});
    if (!backOut.active || backOut.jump || sBack.phase != TraversalPhase::BuildSpeed) return false;
    StartTraversal(sFwd, link, false);
    sFwd.phase = TraversalPhase::BuildSpeed;
    sFwd.stateTimeSec = 0.4f;
    const auto fwdOut = StepTraversalFsm(sFwd, {.pos={183.f,280.f,130.f}, .vel={0.f,20.f,0.f}, .curPoly=1,
                                                  .onGround=true, .inWater=false, .maxSpeed=250.f, .dt=.01f, .nextSeq=2});
    return fwdOut.active && fwdOut.jump && sFwd.phase == TraversalPhase::ArmJump;
}
static_assert(MinWaitDoesNotJumpWhileMovingBackward());

#include "traversal_fsm_extra_tests.h"
#include "traversal_fsm_extra_tests2.h"

} // namespace
} // namespace reze::bot_brain

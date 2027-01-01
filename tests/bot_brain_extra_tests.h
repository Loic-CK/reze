#pragma once

void LadderHatchOverlappingTeammateYields() {
    const Vec3 savedOffset = botOffset;
    const bool savedCrouched = crouched;
    const bool savedZombieBehind = zombieBehind;

    botOffset = {};
    crouched = false;
    zombieBehind = false;

    const int ct = static_cast<int>(reze::CsTeam::CT);
    const int tr = static_cast<int>(reze::CsTeam::Terrorist);

    // Bot 2 overlapping alive same-team bot 1 (dist2D = 8u, dz = 0u) -> true.
    CHECK(HasLowerIdOverlappingTeammate(2, ct, {58.f, 50.f, 0.f}));
    // Bot 1 -> false (lowest ID shoots).
    CHECK(!HasLowerIdOverlappingTeammate(1, ct, {50.f, 50.f, 0.f}));
    // Other-team bot 1 -> false.
    CHECK(!HasLowerIdOverlappingTeammate(2, tr, {58.f, 50.f, 0.f}));
    // Alive same-team bot 1 40u away -> false.
    CHECK(!HasLowerIdOverlappingTeammate(2, ct, {90.f, 50.f, 0.f}));
    // Alive same-team bot 1 76u below/above -> false.
    CHECK(!HasLowerIdOverlappingTeammate(2, ct, {50.f, 50.f, 76.f}));
    // Crouched bot 1 has feet at z=0 (origin.z=18 - 18=0), still overlaps within 76u.
    crouched = true;
    CHECK(HasLowerIdOverlappingTeammate(2, ct, {58.f, 50.f, 0.f}));

    botOffset = savedOffset;
    crouched = savedCrouched;
    zombieBehind = savedZombieBehind;
}

void CongestionIgnoresSingleBotCapsAndCreditsCornerSpeed() {
    auto n = Grid(3,2);
    auto fState = std::make_unique<NavMeshFlowSoA>();
    auto& f = *fState;
    InitFlowState(n,f);
    uint16_t goal = 2;
    RebuildFlowField(n,f,&goal,1);
    CHECK(f.nextPoly[0] == 1 && f.nextPoly[1] == 2);

    // Single stationary bot on poly 1 does not accumulate congestion.
    BotAgentView single[1]{};
    single[0].polyRef = 1;
    UpdateCongestion(n,f,single,1,1.f);
    CHECK(Near(f.aggDensity[1],0.f) && Near(f.congestion[1],0.f));

    // 4 bots sprinting perpendicular (cornering) get lateral-speed credit.
    BotAgentView bots[8]{};
    for (int i = 0; i < 4; ++i) {
        bots[i].polyRef = 1;
        bots[i].vel = {0.f, 250.f, 0.f};
    }
    UpdateCongestion(n,f,bots,4,1.f);
    CHECK(f.congestion[1] <= 150.f + 0.001f);

    // 4 bots moving backwards have proj clamped and cost capped at 250.f.
    for (int i = 0; i < 4; ++i) bots[i].vel = {-250.f, 0.f, 0.f};
    UpdateCongestion(n,f,bots,4,1.f);
    CHECK(f.congestion[1] <= 250.f + 0.001f);

    // 8 stationary bots are capped at kCongestionScale (250.f).
    for (int i = 0; i < 8; ++i) {
        bots[i].polyRef = 1;
        bots[i].vel = {};
    }
    UpdateCongestion(n,f,bots,8,1.f);
    CHECK(f.congestion[1] <= 250.f + 0.001f);
}

void CongestionDecaysCleanlyToZero() {
    auto n = Grid(3,2);
    auto fState = std::make_unique<NavMeshFlowSoA>();
    auto& f = *fState;
    InitFlowState(n,f);
    uint16_t goal = 2;
    RebuildFlowField(n,f,&goal,1);

    BotAgentView bots[4]{};
    for (int i = 0; i < 4; ++i) bots[i].polyRef = 1;
    UpdateCongestion(n,f,bots,4);
    CHECK(f.aggDensity[1] > 0.f && f.congestion[1] > 0.f);

    for (int i = 0; i < 60; ++i) UpdateCongestion(n,f,nullptr,0);
    CHECK(f.aggDensity[1] == 0.f && f.congestion[1] == 0.f);
}

void FlowAdvancingCoversDownstreamChase() {
    CHECK(IsFlowAdvancingToTarget(17, true, false, 1000.f, 500.f, 0.f));
    CHECK(IsFlowAdvancingToTarget(17, false, true, 22000.f, 20000.f, 16000.f));
    CHECK(!IsFlowAdvancingToTarget(17, false, true, 22000.f, 20000.f, 19900.f));
    CHECK(!IsFlowAdvancingToTarget(17, false, true, 22000.f, 20000.f, 21000.f));
    CHECK(!IsFlowAdvancingToTarget(16, false, true, 22000.f, 20000.f, 16000.f));
    CHECK(!IsFlowAdvancingToTarget(17, false, false, 22000.f, 20000.f, 16000.f));
}

void CanStartOffMeshLinkGatesDryAirborneLinks() {
    CHECK(!CanStartOffMeshLink(OffMeshType::Jump, 1, false, true, false));
    CHECK(CanStartOffMeshLink(OffMeshType::Jump, 1, false, false, false));
    CHECK(CanStartOffMeshLink(OffMeshType::Jump, 1, false, true, true));
    CHECK(CanStartOffMeshLink(OffMeshType::Ladder, kInvalidPoly, true, true, false));
    CHECK(!CanStartOffMeshLink(OffMeshType::Jump, kInvalidPoly, false, false, false));
}

void TestShouldApplyStuckRecovery() {
    CHECK(!ShouldApplyStuckRecovery(0.3f, {0.f, 0.f, 0.f}, {250.f, 0.f, 0.f}));
    CHECK(!ShouldApplyStuckRecovery(0.5f, {165.f, 65.f, 0.f}, {230.f, 90.f, 0.f}));
    CHECK(ShouldApplyStuckRecovery(0.5f, {10.f, 0.f, 0.f}, {250.f, 0.f, 0.f}));
    CHECK(ShouldApplyStuckRecovery(0.5f, {0.f, 150.f, 0.f}, {250.f, 0.f, 0.f}));
    CHECK(ShouldApplyStuckRecovery(1.25f, {180.f, 0.f, 0.f}, {250.f, 0.f, 0.f}));
}

void TestComputeLadderHatchYield() {
    const Vec3 start{0.f, 0.f, 0.f};
    const Vec3 end{20.f, 0.f, 200.f};
    constexpr float speed = 250.f;
    Vec3 aim{}, wish{};

    // Mid-shaft on ladder: look down and step forward to descend.
    ComputeLadderHatchYield({0.f, 0.f, 40.f}, start, end, true, speed, aim, wish);
    CHECK(aim.z < 40.f - 100.f && wish.x > 200.f);

    // Bottom floor off ladder: step back away from the ladder shaft.
    ComputeLadderHatchYield({0.f, 0.f, 4.f}, start, end, false, speed, aim, wish);
    CHECK(wish.x < -200.f);

    // Bottom floor even while onLadder (pos.z <= start.z + 16.f): step back.
    ComputeLadderHatchYield({0.f, 0.f, 4.f}, start, end, true, speed, aim, wish);
    CHECK(wish.x < -200.f);
}

void TestRecoveryDirectionBacksOutWhenWedged() {
    const NavMeshData nav{};
    const BotAgentView bot{};
    const Vec3 dir{1.f, 0.f, 0.f};
    int8_t side = 1;
    double lastFlip = -1.0;

    const Vec3 r0 = RecoveryDirection(nav, bot, dir, 0.6f, 0.0, side, lastFlip);
    CHECK(std::abs(r0.dot(dir)) < 1e-4f);

    const Vec3 r1 = RecoveryDirection(nav, bot, dir, 1.2f, 0.1, side, lastFlip);
    const float d1 = r1.dot(dir);
    CHECK(d1 < -0.5f && d1 > -0.7f);

    const Vec3 r2 = RecoveryDirection(nav, bot, dir, 2.0f, 0.2, side, lastFlip);
    CHECK(r2.dot(dir) < -0.75f && std::abs(r2.length2D() - 1.f) < 1e-3f);

    // West kBorderDropoff edge within 20u: never push outward (out.x < -1e-4f).
    NavMeshData dnav;
    dnav.verts = {{0.f, 0.f, 0.f}, {100.f, 0.f, 0.f}, {100.f, 100.f, 0.f}, {0.f, 100.f, 0.f}};
    dnav.polyCount = 1;
    dnav.polys.resize(1);
    dnav.polys[0].vertCount = 4;
    dnav.polys[0].verts[0] = 0;
    dnav.polys[0].verts[1] = 1;
    dnav.polys[0].verts[2] = 2;
    dnav.polys[0].verts[3] = 3;
    dnav.polys[0].neighbors[0] = kBorderWall;
    dnav.polys[0].neighbors[1] = kBorderWall;
    dnav.polys[0].neighbors[2] = kBorderWall;
    dnav.polys[0].neighbors[3] = kBorderDropoff;
    dnav.polys[0].center = {50.f, 50.f, 0.f};

    BotAgentView dbot{};
    dbot.polyRef = 0;
    dbot.pos = {15.f, 50.f, 0.f};
    int8_t dside = 1;
    double dlastFlip = -1.0;

    CHECK(RecoveryDirection(dnav, dbot, dir, 0.6f, 0.0, dside, dlastFlip).x >= -1e-4f);
    CHECK(RecoveryDirection(dnav, dbot, dir, 1.2f, 0.1, dside, dlastFlip).x >= -1e-4f);
    CHECK(RecoveryDirection(dnav, dbot, dir, 2.0f, 0.2, dside, dlastFlip).x >= -1e-4f);
    const int8_t prevSide = dside;
    CHECK(RecoveryDirection(dnav, dbot, dir, 0.6f, 0.7, dside, dlastFlip).x >= -1e-4f);
    CHECK(dside == -prevSide);
    CHECK(RecoveryDirection(dnav, dbot, dir, 1.2f, 0.8, dside, dlastFlip).x >= -1e-4f);
    CHECK(RecoveryDirection(dnav, dbot, dir, 2.0f, 0.9, dside, dlastFlip).x >= -1e-4f);
}

void TestSelectHoldWishPrioritizesTriggerYieldOverBridgeStop() {
    const Vec3 wYield = SelectHoldWish(false, true, {-187.5f, 0.f, 0.f}, {0.f, 0.f, 0.f}, 250.f);
    CHECK(wYield.x == -187.5f && wYield.y == 0.f);

    const Vec3 wShot = SelectHoldWish(true, true, {-187.5f, 0.f, 0.f}, {0.f, 0.f, 0.f}, 250.f);
    CHECK(wShot.lengthSq() == 0.f);

    const Vec3 wBrake = SelectHoldWish(false, false, {-187.5f, 0.f, 0.f}, {120.f, 0.f, 0.f}, 250.f);
    CHECK(wBrake.x < -100.f);
}

void TestApplyStuckJumpCrouchGatesAirborneJump() {
    bool j = false, c = false;
    ApplyStuckJumpCrouch(false, false, j, c);
    CHECK(j && c);

    j = false; c = false;
    ApplyStuckJumpCrouch(false, true, j, c);
    CHECK(!j && c);

    j = false; c = false;
    ApplyStuckJumpCrouch(true, false, j, c);
    CHECK(!j && !c);
}

void TestUpdateStuckProgressEscalatesYoYoLivelock() {
    // 1. Yo-yo bouncing between {0,0,0} and {50,0,0} every 1.0s (progressThresh = 32.f) stays inside 96u anchor.
    Vec3 progressPos{}; double progressTime = -1.0; float stuckSec = 0.f; StuckAnchor anchor{};
    UpdateStuckProgress({50,0,0}, 0.0, 32.f, false, false, true, progressPos, progressTime, stuckSec, anchor);
    UpdateStuckProgress({0,0,0}, 1.0, 32.f, false, false, true, progressPos, progressTime, stuckSec, anchor);
    UpdateStuckProgress({50,0,0}, 2.0, 32.f, false, false, true, progressPos, progressTime, stuckSec, anchor);
    UpdateStuckProgress({0,0,0}, 3.0, 32.f, false, false, true, progressPos, progressTime, stuckSec, anchor);
    UpdateStuckProgress({50,0,0}, 4.0, 32.f, false, false, true, progressPos, progressTime, stuckSec, anchor);
    // Stall at {50,0,0} for 0.6s (t=4.6s): stuckSec >= 0.4f and anchor age >= 4.5s -> escalate to >= 4.f.
    UpdateStuckProgress({50,0,0}, 4.6, 32.f, false, false, true, progressPos, progressTime, stuckSec, anchor);
    CHECK(stuckSec >= 4.f);

    // 2. Moving >= 96u resets the anchor and does NOT escalate.
    progressPos = {}; progressTime = -1.0; stuckSec = 0.f; ResetStuckAnchor(anchor);
    UpdateStuckProgress({0,0,0}, 0.0, 32.f, false, false, true, progressPos, progressTime, stuckSec, anchor);
    UpdateStuckProgress({100,0,0}, 4.0, 32.f, false, false, true, progressPos, progressTime, stuckSec, anchor);
    CHECK(anchor.time == 4.0);
    UpdateStuckProgress({100,0,0}, 4.6, 32.f, false, false, true, progressPos, progressTime, stuckSec, anchor);
    CHECK(stuckSec < 4.f && Near(stuckSec, 0.6f));

    // 3. Moving >= 64u in Z resets the anchor and does NOT escalate (2D move < 96u isolates the Z trigger).
    progressPos = {}; progressTime = -1.0; stuckSec = 0.f; ResetStuckAnchor(anchor);
    UpdateStuckProgress({0,0,0}, 0.0, 32.f, false, false, true, progressPos, progressTime, stuckSec, anchor);
    UpdateStuckProgress({40,0,70}, 4.0, 32.f, false, false, true, progressPos, progressTime, stuckSec, anchor);
    CHECK(anchor.time == 4.0);
    UpdateStuckProgress({40,0,70}, 4.6, 32.f, false, false, true, progressPos, progressTime, stuckSec, anchor);
    CHECK(stuckSec < 4.f && Near(stuckSec, 0.6f));

    // 4. allowAnchorEscalate = false does NOT escalate (remains 0.6f, < 4.f).
    progressPos = {}; progressTime = -1.0; stuckSec = 0.f; ResetStuckAnchor(anchor);
    UpdateStuckProgress({0,0,0}, 0.0, 32.f, false, false, false, progressPos, progressTime, stuckSec, anchor);
    UpdateStuckProgress({50,0,0}, 4.0, 32.f, false, false, false, progressPos, progressTime, stuckSec, anchor);
    UpdateStuckProgress({50,0,0}, 4.6, 32.f, false, false, false, progressPos, progressTime, stuckSec, anchor);
    CHECK(stuckSec < 4.f && Near(stuckSec, 0.6f));

    // 5. resetProgress = true, resetAnchor = true clears stuckSec, progressTime, and anchor.time.
    UpdateStuckProgress({50,0,0}, 5.0, 32.f, true, true, true, progressPos, progressTime, stuckSec, anchor);
    CHECK(stuckSec == 0.f && progressTime == -1.0 && anchor.time == -1.0);

    // 6. Airborne hop tick (resetProgress = true, resetAnchor = false) clears progressTime/stuckSec but preserves anchor.time.
    progressPos = {}; progressTime = -1.0; stuckSec = 0.f; ResetStuckAnchor(anchor);
    UpdateStuckProgress({0,0,0}, 0.0, 32.f, false, false, true, progressPos, progressTime, stuckSec, anchor);
    UpdateStuckProgress({50,0,0}, 2.0, 32.f, true, false, true, progressPos, progressTime, stuckSec, anchor);
    CHECK(stuckSec == 0.f && progressTime == -1.0 && anchor.time == 0.0);
    UpdateStuckProgress({50,0,0}, 4.0, 32.f, false, false, true, progressPos, progressTime, stuckSec, anchor);
    UpdateStuckProgress({50,0,0}, 4.6, 32.f, false, false, true, progressPos, progressTime, stuckSec, anchor);
    CHECK(stuckSec >= 4.f);

    // 7. Large 180u ramp ping-pong with stagnant flowDist escalates after 12.0s when allowFlowEscalate = true.
    progressPos = {}; progressTime = -1.0; stuckSec = 0.f; ResetStuckAnchor(anchor);
    UpdateStuckProgress({-139,0,1273}, 0.0, 32.f, false, false, true, progressPos, progressTime, stuckSec, anchor, 11002.f, true);
    UpdateStuckProgress({43,0,1151}, 4.0, 32.f, false, false, true, progressPos, progressTime, stuckSec, anchor, 12280.f, true);
    UpdateStuckProgress({-139,0,1273}, 8.0, 32.f, false, false, true, progressPos, progressTime, stuckSec, anchor, 11002.f, true);
    UpdateStuckProgress({43,0,1151}, 11.6, 32.f, false, false, true, progressPos, progressTime, stuckSec, anchor, 12280.f, true);
    UpdateStuckProgress({43,0,1151}, 12.1, 32.f, false, false, true, progressPos, progressTime, stuckSec, anchor, 12280.f, true);
    CHECK(stuckSec >= 4.f);

    // 8. Same large ping-pong with allowFlowEscalate = false does NOT escalate.
    progressPos = {}; progressTime = -1.0; stuckSec = 0.f; ResetStuckAnchor(anchor);
    UpdateStuckProgress({-139,0,1273}, 0.0, 32.f, false, false, true, progressPos, progressTime, stuckSec, anchor, 11002.f, false);
    UpdateStuckProgress({43,0,1151}, 4.0, 32.f, false, false, true, progressPos, progressTime, stuckSec, anchor, 12280.f, false);
    UpdateStuckProgress({-139,0,1273}, 8.0, 32.f, false, false, true, progressPos, progressTime, stuckSec, anchor, 11002.f, false);
    UpdateStuckProgress({43,0,1151}, 11.6, 32.f, false, false, true, progressPos, progressTime, stuckSec, anchor, 12280.f, false);
    UpdateStuckProgress({43,0,1151}, 12.1, 32.f, false, false, true, progressPos, progressTime, stuckSec, anchor, 12280.f, false);
    CHECK(stuckSec < 4.f && Near(stuckSec, 0.5f));

    // 9. Improving flowDist (>= 64u every 4s) resets flowTime and does NOT escalate even after 16s.
    progressPos = {}; progressTime = -1.0; stuckSec = 0.f; ResetStuckAnchor(anchor);
    UpdateStuckProgress({-139,0,1273}, 0.0, 32.f, false, false, true, progressPos, progressTime, stuckSec, anchor, 12000.f, true);
    UpdateStuckProgress({43,0,1151}, 4.0, 32.f, false, false, true, progressPos, progressTime, stuckSec, anchor, 11900.f, true);
    UpdateStuckProgress({-139,0,1273}, 8.0, 32.f, false, false, true, progressPos, progressTime, stuckSec, anchor, 11800.f, true);
    UpdateStuckProgress({43,0,1151}, 12.0, 32.f, false, false, true, progressPos, progressTime, stuckSec, anchor, 11700.f, true);
    UpdateStuckProgress({-139,0,1273}, 15.5, 32.f, false, false, true, progressPos, progressTime, stuckSec, anchor, 11700.f, true);
    UpdateStuckProgress({-139,0,1273}, 16.0, 32.f, false, false, true, progressPos, progressTime, stuckSec, anchor, 11700.f, true);
    CHECK(stuckSec < 4.f && Near(stuckSec, 0.5f) && Near(anchor.flowTime, 12.0));

    // 10. resetProgress = true, resetAnchor = true clears bestFlow and flowTime.
    UpdateStuckProgress({43,0,1151}, 16.5, 32.f, true, true, true, progressPos, progressTime, stuckSec, anchor, 11700.f, true);
    CHECK(!std::isfinite(anchor.bestFlow) && anchor.flowTime == -1.0);
}

void TestShouldPreserveRecoveryHeading() {
    auto navPtr = std::make_unique<NavMeshData>();
    auto& nav = *navPtr;
    nav.polyCount = 3;
    nav.polys.resize(3);
    nav.polys[0].flags = BeamEdge;
    nav.polys[1].area = uint8_t(PolyArea::Beam);
    nav.polys[2].flags = 0;
    nav.polys[2].area = uint8_t(PolyArea::Walkable);

    // Off-mesh preserves heading while stuck < 1.2s and moving.
    CHECK(ShouldPreserveRecoveryHeading(nav, kInvalidPoly, 0.6f, 250.f));
    CHECK(!ShouldPreserveRecoveryHeading(nav, kInvalidPoly, 1.2f, 250.f));
    CHECK(!ShouldPreserveRecoveryHeading(nav, kInvalidPoly, 0.6f, 0.f));

    // Beam poly (BeamEdge flag or PolyArea::Beam area) preserves heading; normal poly does not.
    CHECK(ShouldPreserveRecoveryHeading(nav, 0, 0.6f, 250.f));
    CHECK(ShouldPreserveRecoveryHeading(nav, 1, 0.6f, 250.f));
    CHECK(!ShouldPreserveRecoveryHeading(nav, 2, 0.6f, 250.f));

    CHECK(ShouldTryWarp(4.f, false, false, false, {100,0,0}));
    CHECK(ShouldTryWarp(1.f, true, true, false, {0,2,-8}));
    CHECK(!ShouldTryWarp(0.9f, true, true, false, {0,2,-8}));
    CHECK(!ShouldTryWarp(1.5f, false, true, false, {0,2,-8}));
    CHECK(!ShouldTryWarp(1.5f, true, false, false, {0,2,0}));
    CHECK(!ShouldTryWarp(1.5f, true, true, true, {0,2,-8}));
    CHECK(!ShouldTryWarp(1.5f, true, true, false, {0,2,-100}));
    CHECK(!ShouldTryWarp(1.5f, true, true, false, {40,0,-8}));

    CHECK(!CanStartOffMeshLink(OffMeshType::Jump, 0, false, false, false, true));
    CHECK(CanStartOffMeshLink(OffMeshType::Jump, 0, false, false, false, false));
    CHECK(CanStartOffMeshLink(OffMeshType::Ladder, 0, false, false, false, true));

    nav.polys[2].vertCount = 1;
    nav.polys[2].neighbors[0] = kBorderWall;
    CHECK(!HasDropoffBorder(nav, 0));
    CHECK(!HasDropoffBorder(nav, 1));
    CHECK(!HasDropoffBorder(nav, 2));
    CHECK(!HasDropoffBorder(nav, kInvalidPoly));
    nav.polys[2].neighbors[0] = kBorderDropoff;
    CHECK(HasDropoffBorder(nav, 2));

    bool j = false, c = false;
    ApplyStuckJumpCrouch(false, false, j, c, true);
    CHECK(!j && c);
    j = false; c = false;
    ApplyStuckJumpCrouch(false, false, j, c, false);
    CHECK(j && c);

    // BeamEdge + kBorderDropoff: forward lip-hop (stuckSec < 1.2f) allows jump;
    // late recovery (stuckSec >= 1.2f) and non-beam dropoff suppress jump.
    nav.polys[0].vertCount = 1;
    nav.polys[0].neighbors[0] = kBorderDropoff;
    CHECK(HasDropoffBorder(nav, 0));
    const bool beamEarly = ShouldPreserveRecoveryHeading(nav, 0, 0.6f, 250.f);
    CHECK(beamEarly);
    j = false; c = false;
    ApplyStuckJumpCrouch(false, false, j, c, !beamEarly && HasDropoffBorder(nav, 0));
    CHECK(j && c);

    const bool beamLate = ShouldPreserveRecoveryHeading(nav, 0, 1.2f, 250.f);
    CHECK(!beamLate);
    j = false; c = false;
    ApplyStuckJumpCrouch(false, false, j, c, !beamLate && HasDropoffBorder(nav, 0));
    CHECK(!j && c);

    const bool nonBeamDropoff = ShouldPreserveRecoveryHeading(nav, 2, 0.6f, 250.f);
    CHECK(!nonBeamDropoff);
    j = false; c = false;
    ApplyStuckJumpCrouch(false, false, j, c, !nonBeamDropoff && HasDropoffBorder(nav, 2));
    CHECK(!j && c);

    // Adjacent dropoff border: 16u neighbor tile triggers true; 64u tile returns false.
    {
        NavMeshData adj;
        adj.polyCount = 3;
        adj.polys.resize(3);
        adj.polys[0].center = {8.f, 8.f, 0.f};
        adj.polys[0].vertCount = 1;
        adj.polys[0].neighbors[0] = 1;
        adj.polys[1].center = {24.f, 8.f, 0.f};
        adj.polys[1].vertCount = 1;
        adj.polys[1].neighbors[0] = kBorderDropoff;
        adj.polys[2].center = {-40.f, 8.f, 0.f};
        adj.polys[2].vertCount = 1;
        adj.polys[2].neighbors[0] = 1;
        CHECK(HasDropoffBorder(adj, 0));
        CHECK(!HasDropoffBorder(adj, 2));
    }

    CHECK(ShouldSuppressTraversalStuckRecovery(true, false, 0.07f));
    CHECK(ShouldSuppressTraversalStuckRecovery(true, true, 1.5f));
    CHECK(!ShouldSuppressTraversalStuckRecovery(true, false, 1.5f));
    CHECK(!ShouldSuppressTraversalStuckRecovery(false, false, 0.0f));

    CHECK(ShouldReleaseCrouchForUpwardJump(true, OffMeshType::CrouchJump, false, 0.f, 46.f));
    CHECK(ShouldReleaseCrouchForUpwardJump(true, OffMeshType::Jump, false, 10.f, 56.f));
    CHECK(!ShouldReleaseCrouchForUpwardJump(false, OffMeshType::CrouchJump, false, 0.f, 46.f));
    CHECK(!ShouldReleaseCrouchForUpwardJump(true, OffMeshType::Ladder, false, 0.f, 46.f));
    CHECK(!ShouldReleaseCrouchForUpwardJump(true, OffMeshType::CrouchJump, true, 0.f, 46.f));
    CHECK(!ShouldReleaseCrouchForUpwardJump(true, OffMeshType::CrouchJump, false, 0.f, 32.f));
    CHECK(!ShouldReleaseCrouchForUpwardJump(true, OffMeshType::Jump, false, 0.f, 20.f));

    CHECK(IsLinkOnCooldown(7, 7, 10.0, 11.5));
    CHECK(!IsLinkOnCooldown(8, 7, 10.0, 11.5));
    CHECK(!IsLinkOnCooldown(kInvalidLink, kInvalidLink, 10.0, 11.5));
    CHECK(!IsLinkOnCooldown(7, 7, 11.5, 11.5));
    CHECK(!IsLinkOnCooldown(7, 7, 12.0, 11.5));
}

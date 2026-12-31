#pragma once
// Included inside the anonymous namespace of tests/bot_brain_host_test.cpp.
void Peak() {
    constexpr float rad = std::numbers::pi_v<float>/180;
    float maxError = 0, discrete = 0;
    for (int deg = 0; deg < 360; ++deg) {
        float scores[kSteeringSectors], theta = float(deg)*rad;
        for (int i = 0; i < kSteeringSectors; ++i) scores[i] = std::cos(theta-float(i)*22.5f*rad);
        int best = int(std::max_element(scores,scores+kSteeringSectors)-scores);
        float angle;
        FitParabolicPeakAngle(scores,best,angle);
        maxError = std::max(maxError,std::abs(std::remainder(angle/rad-float(deg),360.f)));
        discrete = std::max(discrete,std::abs(std::remainder(float(best)*22.5f-float(deg),360.f)));
    }
    CHECK(maxError < 0.1f && discrete > 10);
}
void Context() {
    auto n = Grid(1,1,400,400);
    n.polys[0].neighbors[0] = kBorderDropoff;
    float interest[16], danger[16];
    SteeringOutput out;
    CHECK(EvaluateContextSteering(n,0,{200,45,0},{},{0,-1,0},false,nullptr,0,1,interest,danger,out,true));
    CHECK(danger[12] == 1 && interest[12] == 0 && danger[out.bestSector] == 0);
    CHECK(out.maxDanger == 1 && out.unmaskedSectors < 16 && out.steerDivDeg > 0);
    Vec3 pos{200,200,0}, vel{100,0,0};
    BotAgentView agents[]{{2,{300,200,0},{-100,0,0},0,2},{1,pos,vel,0,2}};
    auto& other = agents[0];
    auto steer = [&](bool beam, bool ignore = false, size_t count = 1) {
        CHECK(EvaluateContextSteering(n,0,pos,vel,vel,beam,agents,count,1,interest,danger,out,true,ignore));
    };
    steer(false); CHECK(Near(danger[0],1-0.34f/1.5f) && interest[0] == 0 && out.bestSector != 0);
    steer(true); CHECK(danger[0] == 0 && out.bestSector == 0);
    for (float side : {-1.f,1.f}) {
        CHECK(EvaluateContextSteering(n,0,pos,vel,vel,false,agents,1,1,interest,danger,out,true,false,1.5f,{0,side,0}));
        CHECK(out.direction.y*side > .9f);
    }
    other.pos = {300,100,0};
    other.vel = {0,100,0};
    steer(false); CHECK(danger[14] > 0.4f && danger[0] > 0 && danger[6] == 0);
    other.vel = {0,-100,0};
    steer(false); CHECK(danger[14] == 0);
    other.pos = {216,200,0};
    steer(false,false,2); CHECK(out.steerDivDeg > 15.f);
    steer(false,true,2); CHECK(out.steerDivDeg < 15.f);
    other.team = 1;
    steer(false,true,2); CHECK(out.steerDivDeg > 15.f);
    auto strip = Grid(2,1,32,100);
    uint16_t path[]{0,1};
    auto east = [&](float x, size_t len) {
        CHECK(EvaluateContextSteering(strip,0,{x,50,0},{},{1,0,0},false,nullptr,0,1,interest,danger,out,
                                      false,false,1.5f,{},path,len));
        return danger[0];
    };
    // East wall at x=64, lookahead 35. Only the downstream polygon owns that wall.
    CHECK(east(25,1) == 0 && east(24,2) == 0 && east(25,2) == 1);
    auto wk = Grid(2,1,100,40); wk.polys[0].neighbors[0] = wk.polys[0].neighbors[2] = kBorderDropoff;
    wk.polys[1].neighbors[0] = wk.polys[1].neighbors[2] = kBorderDropoff;
    CHECK(EvaluateContextSteering(wk,0,{80,20,0},{},{1,0,0},false,nullptr,0,1,interest,danger,out,false,false,1.5f,{},path,2));
    CHECK(danger[0] < 1.f && !out.allBlocked);
    auto wk2 = Grid(1,1,40,40);
    for (int e = 0; e < 4; ++e) wk2.polys[0].neighbors[e] = kBorderDropoff;
    CHECK(EvaluateContextSteering(wk2,0,{20,20,0},{},{3,4,0},false,nullptr,0,1,interest,danger,out,false,false,1.5f));
    CHECK(out.allBlocked && out.steerDivDeg == 0 && Near(out.direction.x,.6f) && Near(out.direction.y,.8f));
    CHECK(EvaluateContextSteering(wk2,0,{8,20,0},{},{-1,1,0},false,nullptr,0,1,interest,danger,out,false,false,1.5f));
    CHECK(out.allBlocked && out.direction.x >= -1e-4f && out.direction.y > 0.9f);
    // Sliding East toward an East cliff while turning North must actively counter-brake West.
    auto cliff = Grid(1,1,40,100);
    cliff.polys[0].neighbors[1] = kBorderDropoff;
    CHECK(EvaluateContextSteering(cliff,0,{30,50,0},{200,0,0},{0,1,0},false,nullptr,0,1,interest,danger,out,false,false,1.5f));
    CHECK(out.direction.x < -0.3f);
    // Moving toward East cliff while goal points across it must still counter-brake West.
    CHECK(EvaluateContextSteering(cliff,0,{30,50,0},{140,200,0},{1,0.5f,0},false,nullptr,0,1,interest,danger,out,false,false,1.5f));
    CHECK(out.direction.x < 0.f);
    // Water polys are exempt from cliff counter-braking.
    auto waterCliff = cliff;
    waterCliff.polys[0].area = uint8_t(PolyArea::Water);
    CHECK(EvaluateContextSteering(waterCliff,0,{30,50,0},{200,0,0},{0,1,0},false,nullptr,0,1,interest,danger,out,false,false,1.5f));
    CHECK(out.direction.x >= -0.05f);
    // Wide non-water corridor with gap >= 24 must not trigger cliff counter-braking.
    auto wideCliff = Grid(1,1,100,100);
    wideCliff.polys[0].neighbors[1] = kBorderDropoff;
    CHECK(EvaluateContextSteering(wideCliff,0,{68,50,0},{200,0,0},{0,1,0},false,nullptr,0,1,interest,danger,out,false,false,1.5f));
    CHECK(out.direction.x >= -0.05f);
    // Narrow stepped dropoff ridge: forward sectors masked by borders must fall back to
    // dropoff-tangent-clamped goal direction instead of executing a ~172 deg U-turn backward.
    NavMeshData ridge;
    ridge.worldMaxs = {48,48,0};
    ridge.verts = {{0,0,0},{48,0,0},{48,16,0},{16,16,0},{0,16,0},{48,48,0},{16,48,0}};
    ridge.vertCount = uint32_t(ridge.verts.size());
    NavPoly rp0, rp1;
    rp0.center = {24,8,0};
    rp0.vertCount = 5;
    rp0.flags = Passable;
    rp0.verts[0] = 0; rp0.verts[1] = 1; rp0.verts[2] = 2; rp0.verts[3] = 3; rp0.verts[4] = 4;
    rp0.neighbors[0] = kBorderWall;
    rp0.neighbors[1] = kBorderDropoff;
    rp0.neighbors[2] = 1;
    rp0.neighbors[3] = kBorderDropoff;
    rp0.neighbors[4] = kBorderDropoff;
    rp0.portalWidth[2] = 32;
    rp1.center = {32,32,0};
    rp1.vertCount = 4;
    rp1.flags = Passable;
    rp1.verts[0] = 3; rp1.verts[1] = 2; rp1.verts[2] = 5; rp1.verts[3] = 6;
    rp1.neighbors[0] = 0;
    rp1.neighbors[1] = kBorderDropoff;
    rp1.neighbors[2] = kBorderWall;
    rp1.neighbors[3] = kBorderDropoff;
    rp1.portalWidth[0] = 32;
    ridge.polys = {rp0, rp1};
    ridge.polyCount = 2;
    BuildSpatialGrid(ridge);
    uint16_t ridgePath[]{0,1};
    CHECK(EvaluateContextSteering(ridge,0,{29,7,0},{},{0.4f,0.9f,0.f},false,nullptr,0,1,interest,danger,out,
                                  true,false,1.5f,{},ridgePath,2));
    CHECK(out.direction.y > 0.5f && out.steerDivDeg < 60.f);
    // Tight-drift edge braking on North dropoff (neighbors[2] at y = 40):
    // gap = 3u with modest outward drift triggers counter-brake South; gap = 12u does not.
    auto northEdge = Grid(1,1,100,40);
    northEdge.polys[0].neighbors[2] = kBorderDropoff;
    CHECK(EvaluateContextSteering(northEdge,0,{50,37,0},{150,50,0},{1,0,0},false,nullptr,0,1,interest,danger,out,false,false,1.5f));
    CHECK(out.direction.y < -0.25f);
    CHECK(EvaluateContextSteering(northEdge,0,{50,28,0},{150,50,0},{1,0,0},false,nullptr,0,1,interest,danger,out,false,false,1.5f));
    CHECK(out.direction.y >= -0.05f);
    // p=396 regression: predictive diagonal edge-crossing brake on dropoff adjacent to open portal.
    NavMeshData p396;
    p396.worldMins = {-700,-1300,1600};
    p396.worldMaxs = {-560,-1090,1700};
    p396.verts = {{-694,-1290,1674},{-566,-1290,1674},{-566,-1226,1674},{-598,-1226,1674},
                  {-678,-1226,1674},{-694,-1226,1674},{-678,-1100,1674},{-694,-1100,1674}};
    p396.vertCount = uint32_t(p396.verts.size());
    NavPoly mp0, mp1;
    mp0.center = {-630,-1258,1674};
    mp0.vertCount = 6;
    mp0.flags = Passable;
    mp0.verts[0] = 0; mp0.verts[1] = 1; mp0.verts[2] = 2;
    mp0.verts[3] = 3; mp0.verts[4] = 4; mp0.verts[5] = 5;
    mp0.neighbors[0] = kBorderWall;
    mp0.neighbors[1] = kBorderWall;
    mp0.neighbors[2] = kBorderWall;
    mp0.neighbors[3] = kBorderDropoff;
    mp0.neighbors[4] = 1;
    mp0.neighbors[5] = kBorderWall;
    mp0.portalWidth[4] = 16;
    mp1.center = {-686,-1163,1674};
    mp1.vertCount = 4;
    mp1.flags = Passable;
    mp1.verts[0] = 5; mp1.verts[1] = 4; mp1.verts[2] = 6; mp1.verts[3] = 7;
    mp1.neighbors[0] = 0;
    mp1.neighbors[1] = kBorderWall;
    mp1.neighbors[2] = kBorderWall;
    mp1.neighbors[3] = kBorderWall;
    mp1.portalWidth[0] = 16;
    p396.polys = {mp0, mp1};
    p396.polyCount = 2;
    BuildSpatialGrid(p396);
    uint16_t p396Path[]{0,1};
    // Case A: diagonal NE toward dropoff -> must brake inward.
    CHECK(EvaluateContextSteering(p396,0,{-680.6f,-1235.2f,1674.f},{172.f,180.f,0.f},
                                  {0.70710678f,0.70710678f,0.f},false,nullptr,0,1,
                                  interest,danger,out,false,false,1.5f,{},p396Path,2));
    CHECK(out.direction.y < 0.65f);
    // Case B: straight North through open portal -> must not brake.
    CHECK(EvaluateContextSteering(p396,0,{-680.6f,-1235.2f,1674.f},{0.f,180.f,0.f},
                                  {0.f,1.f,0.f},false,nullptr,0,1,
                                  interest,danger,out,false,false,1.5f,{},p396Path,2));
    CHECK(out.direction.y > 0.95f);
    // 90-degree cliff corner: p=0 -> corner p=1 -> north p=2, dead-end east cliff lip p=3
    // neighbor of p=1 NOT on corridor={0,1,2}. Sprinting East at 270 u/s (gap=25u to p=3's
    // East kBorderDropoff) must actively counter-brake West.
    {
        NavMeshData corner;
        corner.worldMins = {0,0,0};
        corner.worldMaxs = {96,80,0};
        corner.verts = {{0,0,0},{40,0,0},{40,40,0},{0,40,0},
                        {80,0,0},{80,40,0},{80,80,0},{40,80,0},
                        {96,0,0},{96,40,0}};
        corner.vertCount = uint32_t(corner.verts.size());
        auto makeQuad = [](uint16_t v0, uint16_t v1, uint16_t v2, uint16_t v3, Vec3 c,
                           uint16_t n0, uint16_t n1, uint16_t n2, uint16_t n3) {
            NavPoly q;
            q.center = c;
            q.vertCount = 4;
            q.flags = Passable;
            q.verts[0] = v0; q.verts[1] = v1; q.verts[2] = v2; q.verts[3] = v3;
            q.neighbors[0] = n0; q.neighbors[1] = n1; q.neighbors[2] = n2; q.neighbors[3] = n3;
            return q;
        };
        corner.polys = {
            makeQuad(0,1,2,3,{20,20,0}, kBorderWall,1,kBorderWall,kBorderWall),
            makeQuad(1,4,5,2,{60,20,0}, kBorderWall,3,2,0),
            makeQuad(2,5,6,7,{60,60,0}, 1,kBorderWall,kBorderWall,kBorderWall),
            makeQuad(4,8,9,5,{88,20,0}, kBorderWall,kBorderDropoff,kBorderWall,1),
        };
        corner.polyCount = 4;
        BuildSpatialGrid(corner);
        uint16_t cornerPath[]{0,1,2};
        CHECK(EvaluateContextSteering(corner,1,{71.f,20.f,0.f},{270.f,0.f,0.f},
                                      {0.f,1.f,0.f},false,nullptr,0,1,
                                      interest,danger,out,false,false,1.5f,{},cornerPath,3));
        CHECK(out.direction.x < -0.2f);
    }
}
void Funnel() {
    auto n = Grid(3,1,100,30);
    uint16_t path[]{0,1,2};
    FunnelResult out;
    CHECK(ComputeFunnelTarget(n,path,3,{50,22,0},{250,22,0},16,out));
    CHECK(!out.inBeamMode && Near(out.minPortalWidth,30));
    n.polys[0].flags |= BeamEdge;
    CHECK(ComputeFunnelTarget(n,path,3,{50,22,0},{250,22,0},16,out));
    CHECK(out.inBeamMode && Near(out.minPortalWidth,30) && Near(out.crossTrackError,7));
    CHECK(Near(out.target.x,100) && Near(out.target.y,15) && out.tangent.y < -0.14f);
    n.polys[0].flags = Passable;
    n.polys[0].area = uint8_t(PolyArea::Beam);
    CHECK(ComputeFunnelTarget(n,path,3,{50,8,0},{250,8,0},16,out) && out.inBeamMode && out.tangent.y > 0);
    auto wide = Grid(2,1);
    wide.verts[2].y = 30;
    CHECK(ComputeFunnelTarget(wide,path,2,{50,50,0},{150,50,0},16,out) && !out.inBeamMode && out.minPortalWidth == 30);
    wide.verts[2].y = 100;
    wide.polys[0].neighbors[0] = kBorderDropoff;
    CHECK(ComputeFunnelTarget(wide,path,2,{50,2,0},{150,2,0},16,out));
    CHECK(Near(out.target.y,16) && !out.inBeamMode);
    CHECK(ComputeFunnelTarget(wide,path,1,{50,50,0},{51,50,0},16,out) && out.reachedGoal);
}
void Jump() {
    auto jump = [](float z, float boost = 0) {
        return EvaluateJumpKinematics({},{80,0,z},800,250,boost);
    };
    CHECK(jump(45).feasible && !jump(45).needsCrouch && Near(jump(45).airTimeSec,0.33541f));
    CHECK(jump(46).feasible && jump(46).needsCrouch);
    CHECK(jump(63).feasible && jump(63).needsCrouch);
    CHECK(!jump(70).feasible);
    CHECK(jump(70,268.328f).feasible && jump(70,268.328f).needsDoubleJump);
    CHECK(!EvaluateJumpKinematics({},{199,0,0}).needsCrouch);
    CHECK(EvaluateJumpKinematics({},{200,0,0}).needsCrouch);
    CHECK(!EvaluateJumpKinematics({},{230,0,0}).feasible);
}
void Landing() {
    Vec3 pos{}, vel{180,-30,268.33f}, bank{75,25,16};
    constexpr float dt = 1.f/60;
    for (int i = 0; i < 60; ++i) {
        const float range = (pos-bank).length2D();
        const auto wish = ComputeAirControlWishVelocity(pos,vel,bank,250);
        const auto dir = wish.normalized();
        const float w = wish.length(), add = std::min(w,30.f) - vel.dot(dir);
        if (add > 0) vel = vel + dir*std::min(add,10.f*w*dt);
        vel.z -= kDefaultGravity*dt/2;
        pos = pos + vel*dt;
        vel.z -= kDefaultGravity*dt/2;
        CHECK((pos-bank).length2D() < range);
        if (vel.z < 0 && pos.z <= bank.z) break;
    }
    CHECK(vel.z < 0 && pos.z <= bank.z && (pos-bank).length2D() < 10 && vel.length2D() < 30);
    const auto ledgeWish = ComputeAirControlWishVelocity({289,1854,392},{195,87,156},{311,1825,208},250);
    CHECK(ledgeWish.x >= -10.f);
    const auto diveWish = ComputeAirControlWishVelocity({-3126,-1167,1693},{-164,190,156},{-3126,-1194,382},250);
    CHECK(diveWish.lengthSq() == 0.f);
    // 60 Hz GoldSrc PM_AirAccelerate angled drop jump: orthogonal air-strafe curves onto landing.
    Vec3 dropPos{218,-174,-48}, dropVel{-127,219,208};
    const Vec3 dropLanding{215,17,-111};
    for (int i = 0; i < 60; ++i) {
        const auto wish = ComputeAirControlWishVelocity(dropPos,dropVel,dropLanding,250);
        const auto dir = wish.normalized();
        const float w = wish.length(), add = std::min(w,30.f) - dropVel.dot(dir);
        if (add > 0) dropVel = dropVel + dir*std::min(add,10.f*w*dt);
        dropVel.z -= kDefaultGravity*dt/2;
        dropPos = dropPos + dropVel*dt;
        dropVel.z -= kDefaultGravity*dt/2;
        if (dropVel.z < 0 && dropPos.z <= dropLanding.z) break;
    }
    CHECK(dropVel.z < 0 && dropPos.z <= dropLanding.z && (dropPos-dropLanding).length2D() <= 24.f);
    CHECK(ComputeAirControlWishVelocity({657,209,78},{-246,-3,-312},{655,209,44.9f},250).lengthSq() == 0.f);
    CHECK(ComputeAirControlWishVelocity({657,209,78},{-246,-3,-150},{655,209,44.9f},250).lengthSq() > 0.f);
    CHECK(ComputeAirControlWishVelocity({668,210,77},{-238,15,-315},{655,209,44.9f},250).lengthSq() == 0.f);
    CHECK(ComputeAirControlWishVelocity({680,210,77},{-238,15,-315},{655,209,44.9f},250).lengthSq() > 0.f);
    const auto w2 = ComputeAirControlWishVelocity({680.7f,207.4f,86.4f}, {-230.f,32.f,-290.f}, {655.f,209.f,44.9f}, 250.f);
    CHECK(w2.x <= 5.f);
    const auto w3 = ComputeAirControlWishVelocity({676.f,208.f,86.7f}, {-234.f,27.f,-289.f}, {655.f,209.f,44.9f}, 250.f);
    CHECK(w3.x <= 5.f);
    // Project out forward velocity when dot(vel, vErr) >= 25 * |vErr| so PM_AirAccelerate preserves authority.
    {
        Vec3 p{-215.9f, 628.6f, 1528.7f}, v{-50.f, -114.f, 152.f};
        const Vec3 landing{-217.f, 561.f, 1519.f};
        const auto wish = ComputeAirControlWishVelocity(p, v, landing, 250.f);
        CHECK(wish.lengthSq() > 0.f && wish.x > 50.f);
        CHECK((Vec3{v.x, v.y, 0.f}.dot(wish.normalized())) < 10.f);
        for (int i = 0; i < 35; ++i) {
            const auto sw = ComputeAirControlWishVelocity(p, v, landing, 250.f);
            if (sw.lengthSq() > 0.f) {
                const auto dir = sw.normalized();
                const float w = sw.length(), add = std::min(w, 30.f) - v.dot(dir);
                if (add > 0.f) v = v + dir * std::min(add, 10.f * w * dt);
            }
            v.z -= kDefaultGravity * dt / 2;
            p = p + v * dt;
            v.z -= kDefaultGravity * dt / 2;
            if (v.z < 0.f && p.z <= landing.z) break;
        }
        CHECK(v.z < 0.f && p.z <= landing.z && (p - landing).length2D() <= 16.f);
    }
    // Deadbeat damping at close range (PK_20 lk#259): avoid limit-cycle sign flip under sv_airaccelerate=100.
    {
        const Vec3 vel{29.f, 7.f, -77.f};
        const Vec3 velXY{vel.x, vel.y, 0.f};
        const float subDt = 0.01f, airAccel = 100.f;
        const auto wish = ComputeAirControlWishVelocity({6.f, 4.f, 18.f}, vel, {0.f, 0.f, 0.f}, 250.f, kDefaultGravity, airAccel);
        CHECK(wish.length() > 0.f && wish.length() < 5.f);
        CHECK(velXY.dot(wish) < 0.f);
        Vec3 v = vel;
        const auto dir = wish.normalized();
        const float w = wish.length();
        for (int i = 0; i < 8; ++i) {
            const float add = std::min(w, 30.f) - v.dot(dir);
            if (add > 0.f) v = v + dir * std::min(add, airAccel * w * subDt);
            CHECK(velXY.dot(Vec3{v.x, v.y, 0.f}) > 0.f);
        }
        CHECK((Vec3{v.x, v.y, 0.f}).length() < 5.f);
        const float nan = std::numeric_limits<float>::quiet_NaN();
        const float inf = std::numeric_limits<float>::infinity();
        CHECK(ComputeAirControlWishVelocity({6.f, 4.f, 18.f}, vel, {0.f, 0.f, 0.f}, 250.f, kDefaultGravity, 0.f).lengthSq() == 0.f);
        CHECK(ComputeAirControlWishVelocity({6.f, 4.f, 18.f}, vel, {0.f, 0.f, 0.f}, 250.f, kDefaultGravity, -10.f).lengthSq() == 0.f);
        CHECK(ComputeAirControlWishVelocity({6.f, 4.f, 18.f}, vel, {0.f, 0.f, 0.f}, 250.f, kDefaultGravity, nan).lengthSq() == 0.f);
        CHECK(ComputeAirControlWishVelocity({6.f, 4.f, 18.f}, vel, {0.f, 0.f, 0.f}, 250.f, kDefaultGravity, inf).lengthSq() == 0.f);
        // Outside dist <= 8.f (PK_45 lk#124), preserve full steering authority toward landing.
        const auto approachWish = ComputeAirControlWishVelocity({15.f, 0.f, 18.f}, {0.f, -40.f, -10.f}, {0.f, 0.f, 0.f}, 250.f, kDefaultGravity, airAccel);
        CHECK(approachWish.x < -100.f);
    }
}
void Traversal() {
    using enum TraversalPhase;
    auto n = Grid(3,1);
    n.offMeshLinks = {{{100,50,0},{250,50,0},1,2}, {{250,50,0},{110,50,0},2,1,16,200,0,
                       uint8_t(OffMeshType::CrouchJump),1}};
    n.offMeshCount = 2;
    uint16_t path[]{0,1,2}, ids[]{kInvalidLink,1,kInvalidLink};
    CHECK(!FindUpcomingJumpLink(n,path,ids,3,{50,50,0}).valid);
    auto up = FindUpcomingJumpLink(n,path,ids,3,{90,50,0});
    CHECK(up.valid && up.linkId == 1 && up.start.x == 110 && up.end.x == 250 && up.startPoly == 1);
    n.offMeshLinks[1].type = uint8_t(OffMeshType::Ladder);
    CHECK(!FindUpcomingJumpLink(n,path,ids,3,up.start).valid);
    ids[1] = 9;
    CHECK(!FindUpcomingJumpLink(n,path,ids,3,up.start).valid);
    ids[1] = kInvalidLink;
    CHECK(FindUpcomingJumpLink(n,path,ids,3,up.start).linkId == 0);
    {
        auto nz = Grid(3, 1);
        nz.offMeshLinks = {{{110, 50, 0}, {250, 50, 0}, 1, 2, 16, 200, 0, uint8_t(OffMeshType::Jump), 0}};
        nz.offMeshCount = 1;
        uint16_t zp[]{0, 1, 2}, zids[]{kInvalidLink, 0, kInvalidLink};
        CHECK(!FindUpcomingJumpLink(nz, zp, zids, 3, {110, 50, 32}).valid);
        CHECK(FindUpcomingJumpLink(nz, zp, zids, 3, {110, 50, 12}).linkId == 0);
        CHECK(!FindUpcomingTraversalLink(nz, zp, zids, 3, {110, 50, 32}).valid);
        CHECK(FindUpcomingTraversalLink(nz, zp, zids, 3, {110, 50, 12}).linkId == 0);
        nz.offMeshLinks[0].type = uint8_t(OffMeshType::Ladder);
        CHECK(!FindUpcomingTraversalLink(nz, zp, zids, 3, {110, 50, 32}).valid);
        CHECK(FindUpcomingTraversalLink(nz, zp, zids, 3, {110, 50, 12}).linkId == 0);
        uint16_t zp0[]{1, 2}, zids0[]{0};
        CHECK(FindUpcomingTraversalLink(nz, zp0, zids0, 2, {110, 50, 32}).linkId == 0);
    }
    TraversalState s;
    TraversalStepInput in{.pos={90,75,0}, .dt=.1f, .nextSeq=3};
    auto step = [&] { return StepTraversalFsm(s,in); };
    StartTraversal(s,up,false);
    CHECK(step().wishVelocity.y < 0 && s.phase == Align);
    in.pos = up.start;
    CHECK(step().wishVelocity.x == 250 && s.phase == BuildSpeed);
    in.vel.x = 150;
    auto arm0 = step();
    CHECK(arm0.jump && arm0.hasSeq && arm0.seq == 3 && arm0.crouch && s.armSeq == 3 && s.phase == ArmJump);
    auto arm = step();
    CHECK(arm.jump && !arm.hasSeq && arm.crouch && s.armSeq == 3 && s.phase == ConfirmTakeoff);
    in.onGround = false;
    CHECK(!step().jump && s.phase == AirControl);
    in.pos = up.end;
    in.onGround = true;
    CHECK(step().crouch && s.phase == ConfirmSupport);
    CHECK(step().succeeded && !s.active && s.phase == Idle);
    up.end.z = 16;
    StartTraversal(s,up,true);
    in.pos = up.start;
    CHECK(s.phase == BuildSpeed && step().jump && s.phase == ArmJump);
    for (int attempt = 0; attempt <= 3; ++attempt) {
        ++in.nextSeq;
        auto confirm = step();
        CHECK(confirm.jump && (attempt == 0 ? s.armSeq == 3 : confirm.seq == in.nextSeq) && s.phase == ConfirmTakeoff);
        CHECK(step().jump && !step().jump);
        auto result = step();
        if (attempt < 3) CHECK(s.phase == ArmJump && s.takeoffAttempts == attempt+1);
        else CHECK(result.failed && !s.active && s.phase == Idle);
    }
}
void Vehicle() {
    VehicleFrame frame{{10,20,30},{17,65,-32},{5,0,0},{0,0,2}};
    Vec3 local{5,17,-6};
    CHECK(WorldToVehicleLocal(VehicleLocalToWorld(local,frame),frame).distTo(local) < 0.001f);
    Vec3 deck = frame.origin+Vec3(10,0,0);
    CHECK(IsBoardingPortalOpen(frame.origin,deck,frame));
    CHECK(!IsBoardingPortalOpen(frame.origin,deck,frame,5));
    CHECK(!IsBoardingPortalOpen(frame.origin,deck,frame,48,20));
    frame.angles = {0,90,0};
    CHECK(ComputePlatformInheritedVelocity(deck,{1,0,0},frame).distTo({5,21,0}) < 0.001f);
}
void Lasers() {
    LaserObstacle l{{100,-60,24},{100,60,24},{-200,0,0}};
    auto decide = [&]() { return EvaluateLaserAvoidance({},{},&l,1); };
    auto d = decide();
    CHECK(d.action == LaserAction::CrouchJump && Near(d.tEnter,0.42f) && Near(d.tExit,0.58f));
    CHECK(d.tJumpMin >= 0 && d.tJumpMin < d.tJumpMax);
    float jump = (d.tJumpMin+d.tJumpMax)/2;
    for (float time : {d.tEnter-jump,d.tExit-jump})
        CHECK(kDuckLift + std::sqrt(72000.f)*time-400*time*time > 24);
    l.start.z = l.end.z = 52;
    CHECK(decide().action == LaserAction::CrouchSafe);
    l.start.z = l.end.z = 80;
    CHECK(decide().action == LaserAction::StandSafe);
    l.start.z = 0;
    CHECK(decide().action == LaserAction::EvadeLateral && Near(std::abs(decide().evadeDir.y),1));
    l.velocity.x = 200;
    CHECK(decide().action == LaserAction::None);
    l.velocity.x = -200;
    l.start.y = 20;
    CHECK(decide().action == LaserAction::None);
    l.start.y = 12;
    CHECK(decide().tEnter > 0.42f && decide().tEnter < 0.5f);
    const float nan = std::numeric_limits<float>::quiet_NaN();
    const float inf = std::numeric_limits<float>::infinity();
    CHECK(!EvaluateJumpKinematics({0,0,nan},{10,0,0}).feasible);
    CHECK(!EvaluateJumpKinematics({0,0,0},{10,0,0},inf).feasible);
    LaserObstacle badLaser = l;
    badLaser.velocity.x = nan;
    CHECK(EvaluateLaserAvoidance({0,0,0},{0,0,0},&badLaser,1).action == LaserAction::None);
    CHECK(EvaluateLaserAvoidance({0,0,0},{0,0,0},&l,1,kDefaultGravity,inf).action == LaserAction::None);
    auto n = Grid(1,1);
    float interest[kSteeringSectors]{}, danger[kSteeringSectors]{};
    SteeringOutput steerOut;
    CHECK(!EvaluateContextSteering(n,0,{0,0,0},{0,0,0},{inf,0,0},false,nullptr,0,0,interest,danger,steerOut));
}

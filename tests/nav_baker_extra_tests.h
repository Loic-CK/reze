#pragma once

inline void WaterBaseLadderConnectsDeepPool() {
    BspGeometry geom;
    auto& t = geom.worldTriangles;
    // Water pool floor at z=0 with water surface at z=160 (>128u above floor), dry top ledge at z=360.
    Floor(t, 0, 0, 128, 128, 0);
    Floor(t, 0, 0, 128, 128, 160, SurfaceKind::Water);
    Floor(t, 128, 0, 256, 128, 360);
    geom.ladders.push_back({"func_ladder", "", 1, {}, {112, 48, 160}, {128, 80, 360}});
    auto nav = Bake(geom);
    uint16_t water = LocatePoly(nav, {120, 64, 0});
    uint16_t top = LocatePoly(nav, {128, 64, 360});
    CHECK(water != kInvalidPoly && top != kInvalidPoly);
    CHECK(nav.polys[water].area == uint8_t(PolyArea::Water));
    bool found = false;
    for (const auto& l : nav.offMeshLinks) {
        if (l.type != uint8_t(OffMeshType::Ladder)) continue;
        if (l.startPoly == water && l.endPoly == top && l.start.z >= 155.f) {
            found = true;
            break;
        }
    }
    CHECK(found);
}

inline void DeepWaterExitNotBidirectional() {
    BspGeometry geom;
    auto& t = geom.worldTriangles;
    // High bank z=50 separated by 128u horizontally (> kWaterExitGap=80) from water pool floor z=0, surface z=20.
    Floor(t, 0, 0, 64, 64, 50);
    Floor(t, 192, 0, 320, 64, 0);
    Floor(t, 192, 0, 320, 64, 20, SurfaceKind::Water);
    auto nav = Bake(geom);
    uint16_t bank = LocatePoly(nav, {32, 32, 50});
    uint16_t pool = LocatePoly(nav, {256, 32, 0});
    CHECK(bank != kInvalidPoly && pool != kInvalidPoly);
    CHECK(nav.polys[pool].area == uint8_t(PolyArea::Water));
    bool sawDive = false;
    for (const auto& l : nav.offMeshLinks) {
        if (l.startPoly == bank && l.endPoly == pool) {
            sawDive = true;
            CHECK(l.bidirectional == 0);
        }
        if (l.startPoly == pool && l.endPoly == bank) {
            CHECK(false);
        }
    }
    CHECK(sawDive);
}

inline void WorldspawnDeepWaterExitNotBidirectional() {
    BspGeometry geom;
    geom.collision.hasClipnodes = true;
    auto& world = geom.collision.solidModels.emplace_back();
    for (auto& hn : world.headnode) hn = kContentsEmpty;
    auto& t = geom.worldTriangles;
    // Worldspawn water lives in visual headnode[0], not expanded clipnodes, so
    // PointContentsHull != kContentsWater. High bank z=50 separated by 128u
    // horizontally (> kWaterExitGap=80) from water pool floor z=0, surface z=20.
    Floor(t, 0, 0, 64, 64, 50);
    Floor(t, 192, 0, 320, 64, 0);
    Floor(t, 192, 0, 320, 64, 20, SurfaceKind::Water);
    auto nav = Bake(geom);
    uint16_t bank = LocatePoly(nav, {32, 32, 50});
    uint16_t pool = LocatePoly(nav, {256, 32, 0});
    CHECK(bank != kInvalidPoly && pool != kInvalidPoly);
    CHECK(nav.polys[pool].area == uint8_t(PolyArea::Water));
    bool sawDive = false;
    for (const auto& l : nav.offMeshLinks) {
        if (l.startPoly == bank && l.endPoly == pool) {
            sawDive = true;
            CHECK(l.bidirectional == 0);
        }
        if (l.startPoly == pool && l.endPoly == bank) {
            CHECK(false);
        }
    }
    CHECK(sawDive);
}

inline void VerticalOverhangJumpRejected() {
    BspGeometry geom;
    auto& t = geom.worldTriangles;
    // High ledge directly above a lower ledge (+62u rise, 0 horizontal separation).
    Floor(t, 0, 0, 128, 128, 0);
    Floor(t, 0, 0, 128, 128, 62);
    auto nav = Bake(geom);
    for (const auto& l : nav.offMeshLinks) {
        if (l.type != uint8_t(OffMeshType::Jump) && l.type != uint8_t(OffMeshType::CrouchJump))
            continue;
        if (l.end.z > l.start.z + kStepHeight)
            CHECK((l.end - l.start).length2D() >= 8.f);
        if (l.bidirectional && l.start.z > l.end.z + kStepHeight)
            CHECK((l.start - l.end).length2D() >= 8.f);
    }
}

inline void CliffDiveDoesNotStarveHorizontalJump() {
    BspGeometry geom;
    auto& t = geom.worldTriangles;
    // Spawn on central deck z=1200 with a short level jump to the east and a -1200u water plunge to the west.
    Floor(t, 0, 0, 128, 128, 1200);
    Floor(t, 160, 0, 288, 128, 1200);
    Floor(t, -160, 0, -32, 128, 0);
    Floor(t, -160, 0, -32, 128, 40, SurfaceKind::Water);
    geom.spawnPoints = {{64, 64, 1236}};
    auto nav = Bake(geom);
    uint16_t deck = LocatePoly(nav, {64, 64, 1200});
    uint16_t east = LocatePoly(nav, {224, 64, 1200});
    uint16_t westWater = LocatePoly(nav, {-96, 64, 0});
    CHECK(deck != kInvalidPoly && east != kInvalidPoly && westWater != kInvalidPoly);
    int levelJumpIdx = -1, diveIdx = -1;
    for (int i = 0; i < int(nav.offMeshLinks.size()); ++i) {
        const auto& l = nav.offMeshLinks[size_t(i)];
        if (l.type != uint8_t(OffMeshType::Jump) && l.type != uint8_t(OffMeshType::CrouchJump))
            continue;
        if (l.start.x >= 0.f && l.start.x <= 128.f && l.end.x >= 160.f && std::abs(l.end.z - 1200.f) < 1.f
            && levelJumpIdx < 0)
            levelJumpIdx = i;
        if (l.start.x >= 0.f && l.start.x <= 128.f && l.end.x <= -32.f && l.end.z < 10.f && diveIdx < 0)
            diveIdx = i;
    }
    CHECK(levelJumpIdx >= 0);
    if (diveIdx >= 0) CHECK(levelJumpIdx < diveIdx);
}

inline void AlwaysActiveLethalHurtCarvedOut() {
    BspGeometry geom;
    Floor(geom.worldTriangles, 0, 0, 256, 128, 0);
    geom.lethalHazards.push_back({"trigger_hurt", "", 1, {}, {112, 48, 0}, {144, 80, 64}});
    auto nav = Bake(geom);
    for (uint16_t i = 0; i < nav.polyCount; ++i) {
        CHECK(!IsPointInPoly2D(nav, i, 128.f, 64.f));
        CHECK(!IsPointInPoly2D(nav, i, 100.f, 64.f));
    }
    uint16_t west = LocatePoly(nav, {32, 64, 0});
    uint16_t east = LocatePoly(nav, {224, 64, 0});
    CHECK(west != kInvalidPoly && east != kInvalidPoly);
    std::vector<bool> seen(nav.polyCount, false);
    std::vector<uint16_t> q{west};
    seen[west] = true;
    for (size_t i = 0; i < q.size(); ++i) {
        const auto& p = nav.polys[q[i]];
        for (int e = 0; e < p.vertCount; ++e) {
            uint16_t n = p.neighbors[e];
            if (n < nav.polyCount && !seen[n]) {
                seen[n] = true;
                q.push_back(n);
            }
        }
    }
    CHECK(seen[east]);
}

inline void RotatingDrawbridgeHullSink() {
    Words file(31);
    file[0] = 30;
    auto lump = [&](int id, const Words& data) {
        file[size_t(1 + 2 * id)] = int32_t(file.size() * 4);
        file[size_t(2 + 2 * id)] = int32_t(data.size() * 4);
        file.insert(file.end(), data.begin(), data.end());
    };
    const char* entities = R"(
        { "classname" "func_door_rotating" "model" "*1" "origin" "0 0 1680" "spawnflags" "146" "distance" "90" }
    )";
    Words text((std::strlen(entities) + 4) / 4);
    std::memcpy(text.data(), entities, std::strlen(entities) + 1);
    lump(0, text);
    lump(1, {F(1), 0, 0, 0, 0});
    Words tex(12);
    tex[0] = 1;
    tex[1] = 8;
    lump(2, tex);
    lump(3, {F(10), F(-32), F(-6), F(10), F(32), F(-6),
             F(10), F(32), F(340), F(10), F(-32), F(340)});
    lump(6, Words(10));
    lump(7, {0, 0, 4, 0, -1});
    lump(12, {65536, 131073, 196610, 3});
    lump(13, {0, 1, 2, 3});
    Words models(32);
    for (size_t i : {size_t(0), size_t(16)}) {
        models[i + 0] = F(-10);
        models[i + 1] = F(-32);
        models[i + 2] = F(-6);
        models[i + 3] = F(10);
        models[i + 4] = F(32);
        models[i + 5] = F(340);
    }
    models[16 + 15] = 1;
    lump(14, models);

    BspGeometry geom;
    CHECK(LoadFixture(file, geom));
    CHECK(!geom.worldTriangles.empty());
    float maxZ = -std::numeric_limits<float>::infinity();
    for (const auto& tri : geom.worldTriangles) {
        maxZ = std::max({maxZ, tri.a.z, tri.b.z, tri.c.z});
    }
    CHECK(std::abs(maxZ - 1670.f) <= 0.5f);
}

inline void FlushWallLadderOffsetsStartToOpenFace() {
    BspGeometry geom;
    auto& t = geom.worldTriangles;
    // Lower floor slab at z=215, upper balcony at y in [597,733], z=362.
    Floor(t, 128, 460, 256, 594, 215);
    Floor(t, 128, 597, 256, 733, 362);
    // Flush wall/pillar-mounted func_ladder on the -Y face of a 3u-wide pillar.
    geom.ladders.push_back({"func_ladder", "", 1, {}, {194, 591, 215}, {197, 594, 362}});

    auto& col = geom.collision;
    col.hasClipnodes = true;
    auto addPlane = [&](Vec3 n, float d, int32_t type) -> int32_t {
        col.planes.push_back({n, d, type});
        return int32_t(col.planes.size() - 1);
    };
    auto addNode = [&](int32_t plane, int16_t front, int16_t back) -> int32_t {
        col.clipnodes.push_back({plane, {front, back}});
        return int32_t(col.clipnodes.size() - 1);
    };
    auto addBoxTree = [&](Vec3 lo, Vec3 hi) -> int32_t {
        const int32_t zHi = addNode(addPlane({0, 0, 1}, hi.z, 2), kContentsEmpty, kContentsSolid);
        const int32_t zLo = addNode(addPlane({0, 0, 1}, lo.z, 2), int16_t(zHi), kContentsEmpty);
        const int32_t yHi = addNode(addPlane({0, 1, 0}, hi.y, 1), kContentsEmpty, int16_t(zLo));
        const int32_t yLo = addNode(addPlane({0, 1, 0}, lo.y, 1), int16_t(yHi), kContentsEmpty);
        const int32_t xHi = addNode(addPlane({1, 0, 0}, hi.x, 0), kContentsEmpty, int16_t(yLo));
        return addNode(addPlane({1, 0, 0}, lo.x, 0), int16_t(xHi), kContentsEmpty);
    };

    auto& world = col.solidModels.emplace_back();
    world.headnode[size_t(PlayerHull::Stand)] = addNode(
        addPlane({0, 0, 1}, 215.f + kStandHeight * 0.5f, 2), kContentsEmpty, kContentsSolid);
    world.headnode[size_t(PlayerHull::Crouch)] = addNode(
        addPlane({0, 0, 1}, 215.f + kCrouchHeight * 0.5f, 2), kContentsEmpty, kContentsSolid);

    // Solid backing pillar at x in [194,197], y in [594,597], z in [215,362].
    auto& pillar = col.solidModels.emplace_back();
    pillar.modelIndex = 1;
    pillar.mins = {194.f, 594.f, 215.f};
    pillar.maxs = {197.f, 597.f, 362.f};
    pillar.solid = true;
    pillar.headnode[size_t(PlayerHull::Stand)] = addBoxTree(
        {194.f - kPlayerRadius, 594.f - kPlayerRadius, 215.f - kStandHeight * 0.5f},
        {197.f + kPlayerRadius, 597.f + kPlayerRadius, 362.f + kStandHeight * 0.5f});
    pillar.headnode[size_t(PlayerHull::Crouch)] = addBoxTree(
        {194.f - kPlayerRadius, 594.f - kPlayerRadius, 215.f - kCrouchHeight * 0.5f},
        {197.f + kPlayerRadius, 597.f + kPlayerRadius, 362.f + kCrouchHeight * 0.5f});

    auto nav = Bake(geom);
    bool found = false;
    for (const auto& l : nav.offMeshLinks) {
        if (l.type != uint8_t(OffMeshType::Ladder)) continue;
        if (l.start.y <= 576.f && std::abs(l.start.x - 195.5f) <= 1.f && l.end.z >= 360.f) {
            found = true;
            break;
        }
    }
    CHECK(found);
}

inline void LethalHazardExcludesAdjacentVoxelEdgeWithinPlayerHull() {
    BspGeometry geom;
    Floor(geom.worldTriangles, 0, 0, 256, 128, 0);
    // Hazard edge at x=140 falls inside voxel [112,128]x[64,80] (center 120,72)
    // padded by kPlayerRadius + cellSize*0.5 = 24u (120+24=144 >= 140), while NOT
    // overlapping center + kPlayerRadius alone (120+16=136 < 140).
    const Vec3 hzMins{140.f, 68.f, 0.f};
    const Vec3 hzMaxs{148.f, 76.f, 64.f};
    geom.lethalHazards.push_back({"trigger_hurt", "", 1, {}, hzMins, hzMaxs});
    BakeConfig cfg{};
    const float hzPad = kPlayerRadius + cfg.cellSize * 0.5f;
    auto nav = Bake(geom, nullptr, cfg);
    for (uint16_t i = 0; i < nav.polyCount; ++i) {
        CHECK(!IsPointInPoly2D(nav, i, 120.f, 72.f));
        const auto& c = nav.polys[i].center;
        const bool inPaddedHazard =
            c.x + hzPad >= hzMins.x && c.x - hzPad <= hzMaxs.x &&
            c.y + hzPad >= hzMins.y && c.y - hzPad <= hzMaxs.y;
        CHECK(!inPaddedHazard);
    }
    CHECK(LocatePoly(nav, {32.f, 64.f, 0.f}) != kInvalidPoly);
    CHECK(LocatePoly(nav, {224.f, 64.f, 0.f}) != kInvalidPoly);
}

inline void RunExtraNavBakerTests() {
    WaterBaseLadderConnectsDeepPool();
    DeepWaterExitNotBidirectional();
    WorldspawnDeepWaterExitNotBidirectional();
    VerticalOverhangJumpRejected();
    CliffDiveDoesNotStarveHorizontalJump();
    AlwaysActiveLethalHurtCarvedOut();
    LethalHazardExcludesAdjacentVoxelEdgeWithinPlayerHull();
    RotatingDrawbridgeHullSink();
    FlushWallLadderOffsetsStartToOpenFace();
}

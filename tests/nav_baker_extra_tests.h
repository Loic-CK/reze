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

inline void RunExtraNavBakerTests() {
    WaterBaseLadderConnectsDeepPool();
    DeepWaterExitNotBidirectional();
    WorldspawnDeepWaterExitNotBidirectional();
    VerticalOverhangJumpRejected();
    CliffDiveDoesNotStarveHorizontalJump();
    AlwaysActiveLethalHurtCarvedOut();
    RotatingDrawbridgeHullSink();
}

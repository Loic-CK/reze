#include "bots/brain/bsp_geometry.h"

#include <bit>
#include <cmath>
#include <cstdlib>
#include <filesystem>
#include <fstream>
#include <iomanip>
#include <iostream>
#include <limits>
#include <string_view>

using namespace reze;
using namespace reze::bot_brain;

namespace {

#define CHECK(condition) do { if (!(condition)) { \
    std::cerr << __FILE__ << ':' << __LINE__ << " failed: " #condition << '\n'; \
    std::exit(1); } } while (false)

constexpr auto stand = PlayerHull::Stand, crouch = PlayerHull::Crouch;
constexpr auto empty = kContentsEmpty, solid = kContentsSolid;

bool Near(float a, float b, float tolerance = 0.0001f) {
    return std::abs(a - b) <= tolerance;
}

BspCollisionData World(BspClipPlane plane, int16_t front = empty, int16_t back = solid) {
    BspCollisionData col;
    col.hasClipnodes = true;
    col.planes.push_back(plane);
    col.clipnodes.push_back({0, {front, back}});
    col.solidModels.emplace_back();
    return col;
}

void WallsAndFloors() {
    const Vec3 left{-10, 0, 0}, right{10, 0, 0};
    auto col = World({{1, 0, 0}, 0, 0});
    CHECK(!IsFeetVacant(col, left, stand));
    CHECK(IsFeetVacant(col, right, crouch));
    auto hit = TraceHullSegment(col, right, left, stand);
    CHECK(!hit.startSolid && !hit.allSolid && Near(hit.normal.x, 1));
    CHECK(Near(hit.endPos.x, 0.03125f) && Near(hit.fraction, 9.96875f / 20));
    CHECK(Near(hit.endPos.z, 0));
    hit = TraceHullSegment(col, right, {1, 20, -40}, stand);
    CHECK(hit.fraction == 1 && hit.endPos.z == -40 && !hit.startSolid);
    hit = TraceHullSegment(col, left, right, stand);
    CHECK(hit.startSolid && !hit.allSolid);
    hit = TraceHullSegment(col, left, left, stand);
    CHECK(hit.startSolid && hit.allSolid && hit.fraction == 0);

    // A very thin slab lies between arc samples. Both endpoints are free.
    col.clipnodes[0].children[1] = 1;
    col.planes.push_back({{1, 0, 0}, -0.05f, 0});
    col.clipnodes.push_back({1, {solid, empty}});
    CHECK(!CheckSweptJumpArc(col, {-11, 0, 0}, right, false, 0.5f));
    hit = TraceHullSegment(col, left, right, crouch);
    CHECK(Near(hit.normal.x, -1) && Near(hit.endPos.x, -0.08125f));

    col = World({{0, 0, 1}, 48, 2}, solid, empty);
    CHECK(IsFeetVacant(col, {0, 0, 12}, crouch));
    CHECK(!IsFeetVacant(col, {0, 0, 12}, stand));
    hit = TraceHullSegment(col, {}, {0, 0, 32}, stand, 0);
    CHECK(Near(hit.endPos.z, 11.96875f) && Near(hit.normal.z, -1));
    CHECK(!CheckSweptJumpArc(col, left, right, false, 0.5f));
    CHECK(CheckSweptJumpArc(col, left, right, true, 0.5f));

    col = World({{0, 0, 1}, 36, 2});
    col.planes.push_back({{0, 0, 1}, 18, 2});
    col.clipnodes.push_back({1, {empty, solid}});
    col.solidModels.front().headnode[3] = 1;
    for (auto hull : {stand, crouch}) {
        float floor = -1;
        Vec3 normal;
        CHECK(TraceWalkableSupport(col, {}, 64, -64, hull, floor, normal));
        CHECK(Near(floor, 0.03125f) && Near(normal.z, 1));
        CHECK(!TraceWalkableSupport(col, {}, -1, -64, hull, floor, normal));
        CHECK(!TraceWalkableSupport(col, {}, 64, 32, hull, floor, normal));
        CHECK(IsFeetVacant(col, {0, 0, -0.1f}, hull));
        CHECK(!IsFeetVacant(col, {0, 0, -0.1f}, hull, 0));
    }
}

void Brushes() {
    auto col = World({{1, 0, 0}, 0, 0}, solid, empty);
    col.solidModels.front().headnode[1] = empty;
    BspHullModel brush{1, {0, 0, 0}, {8, 64, 64}, {100, 50, 20}};
    brush.water = true;
    brush.solid = false;
    col.waterModels.push_back(brush);
    CHECK(PointContentsHull(col, {104, 60, 20}, stand) == kContentsWater);
    CHECK(PointContentsHull(col, {99, 60, 20}, stand) == empty);
    CHECK(PointContentsHull(col, {104, 0, 20}, stand) == empty);
    CHECK(TraceHullSegment(col, {80, 60, 20}, {120, 60, 20}, stand).fraction == 1);
    brush.water = false;
    brush.solid = true;
    col.solidModels.push_back(brush);
    brush.origin.x = 94;
    col.solidModels.push_back(brush);
    CHECK(PointContentsHull(col, {104, 60, 20}, stand) == solid);
    auto hit = TraceHullSegment(col, {80, 60, 20}, {120, 60, 20}, stand);
    CHECK(Near(hit.endPos.x, 93.96875f) && Near(hit.normal.x, -1));
    CHECK(!hit.startSolid && !hit.allSolid);
    CHECK(TraceHullSegment(col, {80, 0, 20}, {120, 0, 20}, stand).fraction == 1);
}

void Guards() {
    BspCollisionData col;
    CHECK(IsFeetVacant(col, {}, stand));
    CHECK(TraceHullSegment(col, {}, {1, 2, 3}, stand).endPos.z == 3);
    CHECK(CheckSweptJumpArc(col, {}, {}, false, 0));
    col = World({{1, 0, 0}, -1, 0}, 0, empty);
    CHECK(PointContentsHull(col, {}, stand) == solid);
    CHECK(TraceHullSegment(col, {}, {1, 0, 0}, stand).allSolid);
    for (int16_t i = 1; i <= 256; ++i) {
        col.clipnodes.back().children[0] = i;
        col.clipnodes.push_back({0, {empty, empty}});
    }
    CHECK(PointContentsHull(col, {}, stand) == solid);
    CHECK(TraceHullSegment(col, {}, {}, stand).allSolid);
    col.solidModels.front().headnode[1] = 1;
    CHECK(PointContentsHull(col, {}, stand) == empty);
    CHECK(PointContentsHull(col, {}, PlayerHull(255)) == solid);
    CHECK(TraceHullSegment(col, {}, {}, PlayerHull(255)).allSolid);
    const float nan = std::numeric_limits<float>::quiet_NaN();
    for (float bad : {0.f, -1.f, nan, std::numeric_limits<float>::infinity()}) {
        CHECK(!CheckSweptJumpArc(col, {}, {}, false, bad));
        CHECK(!CheckSweptJumpArc(col, {}, {}, false, 0.5f, bad));
    }
    CHECK(!CheckSweptJumpArc(col, {nan, 0, 0}, {}, false, 0.5f));
    CHECK(!CheckSweptJumpArc(col, {}, {0, nan, 0}, false, 0.5f));
    CHECK(!CheckSweptJumpArc(col, {}, {32, 0, 100}, false, 0.5f));
}

void Reader(const std::filesystem::path& path) {
    // Minimal BSP with no render faces. All entities reuse the same local hull.
    constexpr std::string_view entities = R"(
        { "classname" "func_wall" "model" "*1" "origin" "100 0 0" }
        { "classname" "func_conveyor" "model" "*1" "solid" "0" }
        { "classname" "func_breakable" "model" "*1" "origin" "200 0 0" }
        { "classname" "func_water" "model" "*1" "origin" "300 0 0" }
        { "classname" "func_illusionary" "skin" "-3" "model" "*1" "origin" "400 0 0" }
        { "classname" "func_illusionary" "model" "*1" }
    )";
    constexpr size_t plane = 31, node = plane + 5, models = node + 2, sub = models + 16;
    std::vector<int32_t> words(sub + 16);
    words[0] = 30;
    auto lump = [&](size_t id, size_t offset, size_t bytes) {
        words[1 + 2*id] = int32_t(offset * 4);
        words[2 + 2*id] = int32_t(bytes);
    };
    lump(0, words.size(), entities.size());
    lump(1, plane, 20);
    lump(9, node, 8);
    lump(14, models, 128);
    words[plane] = std::bit_cast<int32_t>(1.f);
    words[node+1] = std::bit_cast<int32_t>(0xfffffffeu); // front solid, back empty
    words[models+10] = words[models+12] = empty;
    words[sub+3] = words[sub+4] = std::bit_cast<int32_t>(64.f);
    words[sub+5] = std::bit_cast<int32_t>(16.f);
    BspGeometry g;
    auto load = [&] {
        std::ofstream out(path, std::ios::binary);
        out.write(reinterpret_cast<const char*>(words.data()), std::streamsize(words.size()*4));
        out << entities;
        out.close();
        CHECK(out.good());
        return LoadBspGeometry(path.string(), g);
    };
    CHECK(load());
    const auto& col = g.collision;
    CHECK(col.hasClipnodes && col.planes.size() == 1 && col.clipnodes.size() == 1);
    CHECK(col.solidModels.size() == 3 && col.waterModels.size() == 2);
    CHECK(col.solidModels[1].origin.x == 100 && col.solidModels[2].origin.x == 200);
    CHECK(!col.waterModels[0].solid && col.waterModels[1].water);
    CHECK(PointContentsHull(col, {90, 0, 0}, stand) == empty);
    CHECK(PointContentsHull(col, {110, 0, 0}, stand) == solid);
    CHECK(PointContentsHull(col, {310, 0, 0}, crouch) == kContentsWater);
    CHECK(PointContentsHull(col, {410, 0, 0}, stand) == kContentsWater);
    auto invalid = [&](size_t field, int32_t value) {
        const auto saved = words[field];
        words[field] = value;
        CHECK(!load());
        words[field] = saved;
    };
    invalid(20, 7); // truncated clipnode
    invalid(node, -1);
    invalid(node, 1);
    invalid(node+1, 1);
    invalid(node+1, 1 << 16);
    invalid(models+10, 1);
    invalid(sub+12, 1);
}

void ConveyorNotSolidFlag() {
    // Minimal synthetic BSP with one triangle on submodel *1.
    // SF_CONVEYOR_NOTSOLID (2) must exclude the entity from solidModels and worldTriangles.
    constexpr std::string_view entities = R"(
        { "classname" "func_conveyor" "model" "*1" "spawnflags" "2" "origin" "100 0 0" }
        { "classname" "func_conveyor" "model" "*1" "spawnflags" "0" "origin" "200 0 0" }
    )";
    constexpr size_t plane = 31, verts = plane + 5, texinfo = verts + 9, faces = texinfo + 10;
    constexpr size_t node = faces + 5, edges = node + 2, surfedges = edges + 3;
    constexpr size_t models = surfedges + 3, sub = models + 16;
    std::vector<int32_t> words(sub + 16);
    words[0] = 30;
    auto lump = [&](size_t id, size_t offset, size_t bytes) {
        words[1 + 2*id] = int32_t(offset * 4);
        words[2 + 2*id] = int32_t(bytes);
    };
    lump(0, words.size(), entities.size());
    lump(1, plane, 20);
    lump(3, verts, 36);
    lump(6, texinfo, 40);
    lump(7, faces, 20);
    lump(9, node, 8);
    lump(12, edges, 12);
    lump(13, surfedges, 12);
    lump(14, models, 128);
    words[plane + 2] = std::bit_cast<int32_t>(1.f); // normal {0, 0, 1}
    words[verts + 3] = std::bit_cast<int32_t>(32.f); // v1 = {32, 0, 0}
    words[verts + 7] = std::bit_cast<int32_t>(32.f); // v2 = {0, 32, 0}
    words[faces + 2] = 3; // count=3, texture=0
    words[node + 1] = std::bit_cast<int32_t>(0xfffffffeu); // front solid, back empty
    words[edges + 0] = 0 | (1 << 16);
    words[edges + 1] = 1 | (2 << 16);
    words[edges + 2] = 2 | (0 << 16);
    words[surfedges + 0] = 0;
    words[surfedges + 1] = 1;
    words[surfedges + 2] = 2;
    words[models + 10] = words[models + 12] = empty;
    words[sub + 3] = words[sub + 4] = std::bit_cast<int32_t>(32.f);
    words[sub + 15] = 1; // face count = 1

    const auto path = std::filesystem::temp_directory_path() / "reze_conveyor_notsolid_test.bsp";
    {
        std::ofstream out(path, std::ios::binary);
        out.write(reinterpret_cast<const char*>(words.data()), std::streamsize(words.size() * 4));
        out << entities;
        out.close();
        CHECK(out.good());
    }
    BspGeometry g;
    const bool loaded = LoadBspGeometry(path.string(), g);
    std::error_code ec;
    std::filesystem::remove(path, ec);
    CHECK(loaded);
    CHECK(g.collision.solidModels.size() == 2);
    CHECK(Near(g.collision.solidModels[1].origin.x, 200.f));
    CHECK(g.worldTriangles.size() == 1);
    CHECK(Near(g.worldTriangles[0].a.x, 200.f));
}

void Bevel() {
    // At x=16 the ramp starts 32 units above takeoff, rising to 64 at x=48.
    auto col = World({{1, 0, 0}, 16, 0}, 1, empty);
    const Vec3 slope = Vec3{-1, 0, 1}.normalized();
    col.planes.push_back({{0, 0, 1}, 82, 2});
    col.planes.push_back({slope, 34 * slope.z, 5});
    col.clipnodes.push_back({1, {empty, 2}});
    col.clipnodes.push_back({2, {empty, solid}});
    float floor = 0;
    Vec3 normal;
    CHECK(TraceWalkableSupport(col, {32, 0, 0}, 80, 0, crouch, floor, normal));
    CHECK(Near(floor, 48, 0.05f) && Near(normal.z, slope.z));
    CHECK(!TraceWalkableSupport(col, {32, 0, 0}, 80, 0, crouch, floor, normal, 0.71f));
    const Vec3 landing{48, 0, 64};
    CHECK(CheckSweptJumpArc(col, {}, landing, true, 0.55f));
    CHECK(!CheckSweptJumpArc(col, {}, landing, true, 0.1f));
    // A separate wall obstructs only the final step across the bevel.
    col.planes.push_back({{1, 0, 0}, 46, 0});
    col.planes.push_back({{1, 0, 0}, 47, 0});
    col.clipnodes.push_back({3, {4, empty}});
    col.clipnodes.push_back({4, {empty, solid}});
    col.solidModels.push_back({1, {46, -8, 0}, {47, 8, 128}, {}, {0, 3, 0, 3}});
    CHECK(!CheckSweptJumpArc(col, {}, landing, true, 0.55f));
    // Vertical crate climb: 62u up, 24u forward across a solid vertical face.
    auto crate = World({{1, 0, 0}, 16, 0}, 1, empty);
    crate.planes.push_back({{0, 0, 1}, 62 + kCrouchHeight * 0.5f, 2});
    crate.clipnodes.push_back({1, {empty, solid}});
    CHECK(CheckSweptJumpArc(crate, {}, {24, 0, 62}, true, 0.55f));
    // Standing hull (center.z = feet.z + 36) overlapping a brush's bottom 4u (mins.z - 34) must not be skipped.
    BspCollisionData ceilingBrush;
    ceilingBrush.hasClipnodes = true;
    ceilingBrush.planes = {{{0, 0, 1}, 34.f, 2}};
    ceilingBrush.clipnodes = {{0, {solid, empty}}};
    ceilingBrush.solidModels.push_back({0, {-100, -100, -100}, {100, 100, 100}, {}, {empty, empty, empty, empty}});
    ceilingBrush.solidModels.push_back({1, {-32, -32, 70}, {32, 32, 100}, {}, {0, 0, 0, 0}});
    CHECK(!IsFeetVacant(ceilingBrush, {0, 0, 0}, stand));
    CHECK(IsFeetVacant(ceilingBrush, {0, 0, 0}, crouch));

    // Overhang ceiling above takeoff (x < 16) blocks rising to 62u while start and end stay vacant.
    crate.planes.push_back({{0, 0, 1}, 50 + kCrouchHeight * 0.5f, 2});
    crate.clipnodes.push_back({2, {solid, empty}});
    crate.clipnodes[0] = {0, {1, 2}};
    CHECK(!CheckSweptJumpArc(crate, {}, {24, 0, 62}, true, 0.55f));
}

void JurassicPark(const std::filesystem::path& root) {
    const auto path = root / "hlds/cstrike/maps/ze_jurassicpark4.bsp";
    if (!std::filesystem::exists(path)) return;
    BspGeometry geometry;
    CHECK(LoadBspGeometry(path.string(), geometry));
    const auto& col = geometry.collision;
    CHECK(col.hasClipnodes);
    const Vec3 oldStart{2728, -2048, -576}, tangent{2736.03125f, -2048, -576};
    CHECK(!IsFeetVacant(col, oldStart, stand));
    CHECK(!IsFeetVacant(col, oldStart, crouch));
    CHECK(IsFeetVacant(col, tangent, stand));
    CHECK(!IsFeetVacant(col, tangent + Vec3{0, 0.03125f, 0}, stand));
    CHECK(!CheckSweptJumpArc(col, oldStart, {2728, -2032, -520}, true, 0.5f));
    const Vec3 log2{3008, -1056, -576};
    CHECK(!IsFeetVacant(col, log2, crouch));
    float floor;
    Vec3 normal;
    CHECK(TraceWalkableSupport(col, log2, -480, -576, crouch, floor, normal));
    CHECK(Near(floor, -527.96875f));
    std::cout << std::fixed << std::setprecision(6)
              << "Log 2 crouch contents " << PointContentsHull(col, log2, crouch)
              << " support " << floor << '\n';

    const Vec3 start{3008, -2064, -576}, end{3008, -2016, -512};
    CHECK(IsFeetVacant(col, start, stand));
    CHECK(TraceWalkableSupport(col, end, -480, -576, crouch, floor, normal));
    CHECK(Near(floor, -511.96875f));
    CHECK(CheckSweptJumpArc(col, start, end, true, 0.55f));
    CHECK(!CheckSweptJumpArc(col, start, end, false, 0.55f));

    // At 0.55 s neither capped launch reaches the 64-unit top in free flight.
    // The standing hull meets *16's 45-degree clip face more than 18 units
    // below it. The crouch hull makes contact within one step on the descent.
    auto contact = [&](PlayerHull hull, float apex, int segment) {
        auto sample = [&](int i) {
            const float t = float(i) / 12.f * 0.55f;
            const float z = -576.f + t * (std::sqrt(2.f * 800 * apex) - 400*t);
            return Vec3{3008, -2064.f + 4.f * float(i), z};
        };
        const auto hit = TraceHullSegment(col, sample(segment), sample(segment+1), hull);
        CHECK(!hit.startSolid && hit.fraction < 1.f && Near(hit.normal.z, std::sqrt(0.5f)));
        std::cout << "Log 1 hull " << int(hull) << " support " << floor << " hit y " << hit.endPos.y
                  << " z " << hit.endPos.z << " normal " << hit.normal.x << ' ' << hit.normal.y
                  << ' ' << hit.normal.z << " step " << end.z - hit.endPos.z << '\n';
        return hit.endPos;
    };
    CHECK(contact(stand, 45, 7).z + kStepHeight < end.z);
    const auto hit = contact(crouch, 63, 9);
    CHECK(Near(hit.y, -2024.349f, 0.002f) && Near(hit.z, -514.388f, 0.002f));
    CHECK(hit.z + kStepHeight >= end.z);

    // Drawbridge test: falling func_door_rotating pillars bridge the chasm in open pose
    // (lowered by the 20u GoldSrc hull[1] rotation sink: 1432 -> 1412).
    const auto parkourPath = root / "hlds/cstrike/maps/ze_parkour_fabi.bsp";
    if (std::filesystem::exists(parkourPath)) {
        BspGeometry pk;
        CHECK(LoadBspGeometry(parkourPath.string(), pk));
        int bridgeTris = 0;
        for (const auto& t : pk.worldTriangles) {
            if (t.kind != SurfaceKind::Solid || t.normal.z < 0.9f) continue;
            const float cy = (t.a.y + t.b.y + t.c.y) / 3.f;
            const float cz = (t.a.z + t.b.z + t.c.z) / 3.f;
            if (cy >= 1800.f && cy <= 2250.f && cz >= 1400.f && cz <= 1420.f) ++bridgeTris;
        }
        CHECK(bridgeTris > 0);
    }
}

} // namespace

int main(int argc, char** argv) {
    WallsAndFloors();
    Brushes();
    Guards();
    Bevel();
    ConveyorNotSolidFlag();
    if (argc > 2) Reader(argv[2]);
    JurassicPark(argc > 1 ? argv[1] : ".");
    std::cout << "ALL PASS\n";
}

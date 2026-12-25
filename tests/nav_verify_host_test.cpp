#include "bots/brain/nav_verify.h"
#include "bots/brain/nav_io.h"

#include <cstdlib>
#include <iostream>

using namespace reze;
using namespace reze::bot_brain;

namespace {
#define CHECK(expr) do { if (!(expr)) { std::cerr << __LINE__ << ": " #expr "\n"; std::exit(1); } } while (0)

void Plane(BspGeometry& geom, float x, float z = 0, float nz = 1) {
    Vec3 a{x,0,z}, b{x+192,0,z}, c{x+192,192,z}, d{x,192,z}, normal{0,0,nz};
    geom.worldTriangles.push_back({a,b,c,normal});
    geom.worldTriangles.push_back({a,c,d,normal});
}

NavMeshData Bake(const BspGeometry& geom) {
    NavMeshData nav;
    CHECK(BakeNavMesh(geom, {}, nav));
    return nav;
}

void Room() {
    BspGeometry geom;
    Plane(geom, 0);
    geom.spawnPoints.push_back({96,96,36});
    auto nav = Bake(geom);
    auto r = VerifyNavMesh(geom, nav);
    CHECK(r.passed && r.islandCount == 1 && r.mainGoalIsland == 0);
    CHECK(r.reachableSpawns == 1 && r.disconnectedSpawns == 0);
    CHECK(r.reachablePolys == nav.polyCount && r.spawnCoveragePct == 100 && r.preferredGoalReached);
    CHECK(r.voxelWalkableCells == 64 && r.voxelDiscrepancyPct < 10.f);
    std::cout << FormatVerifyJson("room", r) << '\n';

    BspEntityVolume button;
    button.classname = "func_button";
    button.mins = {80,80,0};
    button.maxs = {112,112,400};
    geom.objectives.push_back(button);
    BspEntityVolume point;
    point.origin = {96,96,20};
    geom.objectives.push_back(point);
    point.origin.x = 900;
    point.classname = "bad\"\\\n\t";
    geom.objectives.push_back(point);
    r = VerifyNavMesh(geom, nav);
    CHECK(r.passed && r.reachableObjectives == 2 && r.disconnectedObjectives == 1);
    CHECK(r.goalPoly == LocatePoly(nav, geom.objectives[1].origin));
    std::cout << FormatVerifyJson("map\"\\\n", r) << '\n';

    Plane(geom, 0, 48, -1);
    CHECK(VerifyNavMesh(geom, nav).voxelWalkableCells == 0);
    Plane(geom, 0, 160);
    r = VerifyNavMesh(geom, nav);
    CHECK(r.voxelWalkableCells == 64 && r.voxelDiscrepancyCells == 64);
    CHECK(r.voxelDiscrepancyPct == 100.f && !r.passed);
    CHECK(r.warnings.back() == "Voxel coverage discrepancy > 10%");

    OffMeshLink link;
    link.startPoly = 0;
    link.endPoly = kInvalidPoly;
    link.end = {12,0,0};
    nav.offMeshLinks.push_back(link);
    link.endPoly = 0;
    link.end.z = 500;
    link.type = uint8_t(OffMeshType::Jump);
    nav.offMeshLinks.push_back(link);
    nav.offMeshCount = 2;
    r = VerifyNavMesh(geom, nav);
    CHECK(!r.passed && r.offMeshTotal == 2 && r.offMeshInvalid == 2);
    CHECK(r.reachableSpawns == 1);
}

void HullCoverage() {
    BspGeometry geom;
    Plane(geom, 0);
    geom.spawnPoints = {{48,96,36}};
    auto nav = Bake(geom);
    auto& col = geom.collision;
    col.hasClipnodes = true;
    auto& world = col.solidModels.emplace_back();
    col.planes.push_back({{1,0,0}, 96, 0});
    col.clipnodes.push_back({0, {kContentsSolid, kContentsEmpty}});
    auto r = VerifyNavMesh(geom, nav);
    CHECK(!r.passed && r.solidPolyCenters > 0 && r.solidPolyCenters < nav.polyCount);
    CHECK(r.warnings.front().starts_with("Solid-interior polygon "));
    CHECK(r.voxelWalkableCells == 32 && r.voxelCoveredCells == 32);

    // Let crouching players through the obstruction, then test ramp interpolation.
    world.headnode[size_t(PlayerHull::Crouch)] = kContentsEmpty;
    for (auto& p : nav.polys) p.flags |= CrouchOnly;
    r = VerifyNavMesh(geom, nav);
    CHECK(r.passed && r.solidPolyCenters == 0 && r.voxelWalkableCells == 64);
    for (auto& p : nav.polys) p.flags = Passable;
    col.planes[0] = {{0,0,1}, kStandHeight * .5f + 8.f, 2};
    col.clipnodes[0] = {0, {kContentsEmpty, kContentsSolid}};
    CHECK(VerifyNavMesh(geom, nav).passed);
    col.planes[0].dist += 3.f;
    r = VerifyNavMesh(geom, nav);
    CHECK(!r.passed && r.solidPolyCenters == nav.polyCount);
}

void JumpArcs() {
    BspGeometry geom;
    Plane(geom, 0);
    Plane(geom, 256, 32);
    geom.spawnPoints = {{96,96,36}};
    auto nav = Bake(geom);
    nav.offMeshLinks.assign(1, {});
    nav.offMeshCount = 1;
    auto& link = nav.offMeshLinks.front();
    link.type = uint8_t(OffMeshType::Jump);
    link.start = {156,96,0};
    link.end = {292,96,32};
    link.startPoly = LocatePoly(nav, link.start);
    link.endPoly = LocatePoly(nav, link.end);
    CHECK(link.startPoly < nav.polyCount && link.endPoly < nav.polyCount);

    // The standing hull's feet may rise to 60. Forward peaks at 45, reverse at 77.
    auto& col = geom.collision;
    col.hasClipnodes = true;
    col.solidModels.emplace_back();
    col.planes.push_back({{0,0,1}, kStandHeight * .5f + 60.f, 2});
    col.clipnodes.push_back({0, {kContentsSolid, kContentsEmpty}});
    CHECK(VerifyNavMesh(geom, nav).passed);
    link.bidirectional = 1;
    auto r = VerifyNavMesh(geom, nav);
    CHECK(!r.passed && r.invalidReverseLinks == 1 && r.offMeshInvalid == 1);
    col.planes[0].dist -= 20.f;
    r = VerifyNavMesh(geom, nav);
    CHECK(!r.passed && r.invalidReverseLinks == 1 && r.offMeshInvalid == 1);
    link.bidirectional = 0;
    r = VerifyNavMesh(geom, nav);
    CHECK(!r.passed && r.invalidReverseLinks == 0 && r.offMeshInvalid == 1);
}

void CrouchVentDrop() {
    BspGeometry geom;
    Plane(geom, 0, 30);
    Plane(geom, 256, 0);
    geom.spawnPoints = {{96,96,66}};
    auto nav = Bake(geom);
    nav.offMeshLinks.assign(1, {});
    nav.offMeshCount = 1;
    auto& link = nav.offMeshLinks.front();
    link.type = uint8_t(OffMeshType::Jump);
    link.start = {156,96,30};
    link.end = {292,96,0};
    link.startPoly = LocatePoly(nav, link.start);
    link.endPoly = LocatePoly(nav, link.end);
    CHECK(link.startPoly < nav.polyCount && link.endPoly < nav.polyCount);
    for (auto& p : nav.polys)
        if (p.center.x < 164.f) p.flags |= CrouchOnly;
    auto& col = geom.collision;
    col.hasClipnodes = true;
    col.solidModels.emplace_back();
    col.planes.push_back({{1,0,0}, 164.f, 0});
    col.planes.push_back({{0,0,1}, 30 + kCrouchHeight, 2});
    col.clipnodes.push_back({0, {kContentsEmpty, 1}});
    col.clipnodes.push_back({1, {kContentsSolid, kContentsEmpty}});
    // Standing hull collides with the low vent ceiling; CrouchOnly forces the crouch hull.
    CHECK(VerifyNavMesh(geom, nav).passed);
}

void SwimExit() {
    BspGeometry geom;
    Plane(geom, 0, 96);
    Plane(geom, 256);
    geom.spawnPoints = {{96,96,132}};
    auto nav = Bake(geom);
    nav.offMeshLinks.assign(1, {});
    nav.offMeshCount = 1;
    auto& link = nav.offMeshLinks.front();
    link.type = uint8_t(OffMeshType::CrouchJump);
    link.bidirectional = 1;
    link.start = {156,96,96};
    link.end = {292,96,0};
    link.startPoly = LocatePoly(nav, link.start);
    link.endPoly = LocatePoly(nav, link.end);
    nav.polys.at(link.endPoly).area = uint8_t(PolyArea::Water);

    auto& col = geom.collision;
    col.hasClipnodes = true;
    col.solidModels.emplace_back();
    col.planes.push_back({{0,0,1}, -128, 2});
    col.clipnodes.push_back({0, {kContentsEmpty, kContentsSolid}});
    auto& pool = col.waterModels.emplace_back();
    pool.origin = {256,0,48};
    pool.mins = {0,0,-64};
    pool.maxs = {192,192,16};
    pool.water = true;
    pool.solid = false;
    // The area and bounds alone cannot turn the 96-unit climb into a valid jump.
    auto r = VerifyNavMesh(geom, nav);
    CHECK(!r.passed && r.invalidReverseLinks == 1);
    pool.headnode[size_t(PlayerHull::Stand)] = kContentsWater;
    r = VerifyNavMesh(geom, nav);
    CHECK(r.passed && r.invalidReverseLinks == 0 && r.offMeshInvalid == 0);
}

void LinkBudget() {
    BspGeometry geom;
    Plane(geom, 0);
    geom.spawnPoints = {{96,96,36}};
    auto nav = Bake(geom);
    OffMeshLink link;
    link.type = uint8_t(OffMeshType::Teleport);
    link.startPoly = 0;
    link.endPoly = 1;
    nav.offMeshLinks.assign(kMaxOffMeshLinks - 1, link);
    nav.offMeshCount = kMaxOffMeshLinks - 1;
    CHECK(!VerifyNavMesh(geom, nav).linkBudgetSaturated);
    nav.offMeshLinks.push_back(link);
    ++nav.offMeshCount;
    const auto r = VerifyNavMesh(geom, nav);
    CHECK(r.passed && r.linkBudgetSaturated && r.offMeshTotal == kMaxOffMeshLinks);
    CHECK(r.warnings.at(0) == "Off-mesh link budget saturated");
}

void SpawnRoom() {
    BspGeometry geom;
    Plane(geom, 0);
    Plane(geom, 1024);
    geom.spawnPoints = {{96,96,36}};
    auto nav = Bake(geom);
    auto r = VerifyNavMesh(geom, nav);
    CHECK(r.passed && r.islandCount == 2 && nav.polys.at(r.goalPoly).center.x < 192);
    CHECK(r.reachableSpawns == 1 && r.disconnectedSpawns == 0);

    auto& trigger = geom.teleports.emplace_back();
    trigger.classname = "trigger_teleport";
    trigger.target = "exit";
    trigger.mins = {64,64,0};
    trigger.maxs = {128,128,72};
    auto& dst = geom.teleportTargets.emplace_back();
    dst.classname = "info_teleport_destination";
    dst.targetname = "exit";
    dst.origin = {1120,96,36};
    geom.teleportTargets.push_back(dst);
    nav = Bake(geom);
    CHECK(nav.offMeshCount == 1);
    const auto& link = nav.offMeshLinks.at(0);
    CHECK(link.type == uint8_t(OffMeshType::Teleport) && !link.bidirectional);
    r = VerifyNavMesh(geom, nav);
    CHECK(r.passed && r.islandCount == 1 && nav.polys.at(r.goalPoly).center.x > 1024);
    CHECK(r.reachableSpawns == 1 && r.disconnectedSpawns == 0);
    auto& vehicle = nav.vehicles.emplace_back();
    vehicle.dockWorldPoly = link.endPoly;
    nav.vehicleCount = 1;
    geom.objectives.emplace_back().origin = geom.teleportTargets.front().origin;
    r = VerifyNavMesh(geom, nav);
    CHECK(r.passed && r.goalPoly == link.endPoly && r.reachableObjectives == 1 && r.preferredGoalReached);
    nav.polys[link.endPoly].flags |= LethalHazard;
    r = VerifyNavMesh(geom, nav);
    CHECK(!r.passed && !r.preferredGoalReached);
    nav.polys[link.endPoly].flags = Passable;
    geom.spawnPoints = {{1120,96,36}};
    r = VerifyNavMesh(geom, nav);
    CHECK(r.passed && nav.polys.at(r.goalPoly).center.x > 1024);
    vehicle.dockWorldPoly = link.startPoly;
    r = VerifyNavMesh(geom, nav);
    CHECK(!r.passed && !r.preferredGoalReached && r.islandCount == 1 && r.disconnectedSpawns == 0);
    CHECK(r.warnings.at(0) == "No vehicle dock reachable from spawns");
    nav.vehicles.clear();
    nav.vehicleCount = 0;
    geom.objectives.front().origin = {96,96,36};
    r = VerifyNavMesh(geom, nav);
    CHECK(!r.passed && r.preferredGoalReached && r.reachableObjectives == 0);
    CHECK(r.warnings.at(0) == "No objective reachable from spawns");
}

void SpawnCage() {
    BspGeometry geom;
    for (int i = 0; i < 16; ++i) Plane(geom, 512.f * float(i));
    geom.spawnPoints = {{96,96,36}};
    auto nav = Bake(geom);
    auto r = VerifyNavMesh(geom, nav);
    CHECK(nav.polyCount >= 64 && !r.passed && r.spawnCoveragePct < 25.f);
    CHECK(r.reachablePolys * 16 == nav.polyCount && r.disconnectedSpawns == 0);
    CHECK(r.warnings.at(0) == "Spawn island covers < 25% of navmesh");
    nav.offMeshLinks.resize(32);
    r = VerifyNavMesh(geom, nav);
    CHECK(r.warnings.size() == 32 && r.warnings.at(0) == "Spawn island covers < 25% of navmesh");
}

void Islands() {
    BspGeometry geom;
    Plane(geom, 0);
    Plane(geom, 768);
    geom.spawnPoints = {{96,96,36},{864,96,36}};
    auto nav = Bake(geom);
    auto r = VerifyNavMesh(geom, nav);
    CHECK(!r.passed && r.islandCount == 2 && r.disconnectedSpawns == 1);
    CHECK(r.polyIsland.at(r.goalPoly) == r.mainGoalIsland);

    OffMeshLink link;
    link.type = uint8_t(OffMeshType::Teleport);
    link.startPoly = r.goalPoly;
    link.endPoly = r.polyIsland[0] == r.mainGoalIsland ? uint16_t(nav.polyCount-1) : 0;
    link.start = nav.polys[link.startPoly].center;
    link.end = nav.polys[link.endPoly].center;
    nav.offMeshLinks.push_back(link);
    nav.offMeshCount = 1;
    CHECK(VerifyNavMesh(geom, nav).disconnectedSpawns == 1);
    nav.offMeshLinks.front().bidirectional = 1;
    r = VerifyNavMesh(geom, nav);
    CHECK(r.passed && r.islandCount == 1 && r.reachableSpawns == 2);

    geom.spawnPoints.resize(40);
    r = VerifyNavMesh(geom, {});
    CHECK(!r.passed && r.goalPoly == kInvalidPoly);
    CHECK(r.disconnectedSpawns == 40 && r.warnings.size() == 32);
}
} // namespace

int main() {
    Room();
    HullCoverage();
    JumpArcs();
    CrouchVentDrop();
    SwimExit();
    LinkBudget();
    SpawnRoom();
    SpawnCage();
    Islands();
}

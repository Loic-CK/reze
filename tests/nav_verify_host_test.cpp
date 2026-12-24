#include "bots/brain/nav_verify.h"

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
    std::cout << FormatVerifyJson("map\"\\\n", r) << '\n';

    Plane(geom, 0, 48, -1);
    CHECK(VerifyNavMesh(geom, nav).voxelWalkableCells == 0);
    Plane(geom, 0, 160);
    r = VerifyNavMesh(geom, nav);
    CHECK(r.voxelWalkableCells == 64 && r.voxelDiscrepancyCells == 64);
    CHECK(r.voxelDiscrepancyPct == 100.f);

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
    geom.spawnPoints = {{1120,96,36}};
    r = VerifyNavMesh(geom, nav);
    CHECK(r.passed && nav.polys.at(r.goalPoly).center.x > 1024);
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
    SpawnRoom();
    Islands();
}

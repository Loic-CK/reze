#include "bots/brain/nav_baker.h"
#include "bots/brain/nav_flow.h"
#include "bots/brain/nav_io.h"
#include "bots/brain/steering.h"

#include <algorithm>
#include <bit>
#include <cmath>
#include <cstdlib>
#include <cstring>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <limits>
#include <map>
#include <memory>
#include <set>
#include <vector>

using namespace reze;
using namespace reze::bot_brain;

namespace {

#define CHECK(expr) do { if (!(expr)) { std::cerr << __LINE__ << ": " #expr "\n"; std::exit(1); } } while (0)

using Words = std::vector<int32_t>;
int32_t F(float value) { return std::bit_cast<int32_t>(value); }

Words Binary(bool brushes = false, Vec3 slab = {}) {
    Words file(31);
    file[0] = 30;
    auto lump = [&](int id, const Words& data) {
        file[size_t(1+2*id)] = int32_t(file.size()*4);
        file[size_t(2+2*id)] = int32_t(data.size()*4);
        file.insert(file.end(),data.begin(),data.end());
    };
    const bool breakable = slab.x > 0;
    const char* entities = breakable ? R"(
        { "classname" "func_breakable" "model" "*1" "origin" "256 0 0" }
    )" : brushes ? R"(
        { "classname" "func_water" "model" "*1" "origin" "0 0 192" }
        { "classname" "func_conveyor" "model" "*1" "origin" "128 0 0" }
        { "classname" "func_breakable" "model" "*1" "origin" "256 0 0" }
        { "classname" "func_breakable" "model" "*2" "origin" "384 0 128" }
        { "classname" "func_illusionary" "skin" "-3" "model" "*1" "origin" "128 0 128" }
        { "classname" "func_illusionary" "model" "*1" "origin" "384 0 0" }
        { "classname" "func_conveyor" "model" "*1" "solid" "0" "origin" "384 0 0" }
    )" : R"(
        { "classname" "info_player_start" "origin" "16 16 36" }
        { "classname" "func_ladder" "model" "*1" "origin" "0 0 64" }
        { "classname" "func_tracktrain" "model" "*1" "origin" "128 0 0" "targetname" "boat" }
        { "classname" "func_door" "model" "*1" }
        { "classname" "func_wall" "model" "*1" "origin" "256 0 0" }
        { "classname" "func_wall" "model" "*1" "solid" "0" }
    )";
    Words text((std::strlen(entities)+4)/4);
    std::memcpy(text.data(),entities,std::strlen(entities)+1);
    lump(0,text);
    lump(1,{0,0,F(-1),0,2});
    Words tex(12);
    tex[0] = 1;
    tex[1] = 8;
    lump(2,tex);
    int width = F(breakable ? slab.x : (brushes ? 128.f : 64.f));
    int depth = F(breakable ? slab.y : 64.f);
    lump(3,{0,0,0, 0,depth,0, width,depth,0, width,0,0});
    lump(6,Words(10));
    lump(7,{65536,0,4,0,-1});
    lump(12,{65536,65538,196610,3});
    lump(13,{0,-1,2,3});
    Words models(32);
    for (size_t i : {0,16}) {
        models[i+3] = models[i+4] = F(64);
        models[i+15] = 1;
    }
    if (breakable) {
        models[3] = F(256+slab.x);
        models[4] = models[20] = depth;
        models[18] = F(-slab.z);
        models[19] = width;
    } else if (brushes) {
        models[3] = F(512);
        models[19] = width;
        models.resize(48);
        models[34] = F(-128);
        models[35] = width;
        models[36] = F(64);
        models[47] = 1;
    }
    lump(14,models);
    return file;
}

bool LoadFixture(const Words& data, BspGeometry& geom) {
    std::ofstream out("scene.bsp",std::ios::binary);
    CHECK(out.write(reinterpret_cast<const char*>(data.data()),std::streamsize(data.size()*4)));
    out.close();
    return LoadBspGeometry("scene.bsp",geom);
}

void Reader() {
    auto original = Binary();
    auto offset = [&](int id) { return size_t(original[size_t(1+2*id)]/4); };
    BspGeometry geom;
    auto load = [&](const Words& file) { return LoadFixture(file,geom); };
    CHECK(load(original));
    CHECK(geom.mapName == "scene" && geom.checksum);
    auto hash = geom.checksum;
    CHECK(geom.worldTriangles.size() == 4 && geom.subModels.size() == 1);
    CHECK(geom.worldTriangles[0].normal.z == 1 && geom.worldTriangles[0].b.y == 64);
    CHECK(geom.worldTriangles[2].a.x == 256 && geom.subModels[0].triangles[0].a.x == 0);
    CHECK(geom.spawnPoints.size() == 1 && geom.spawnPoints[0].z == 36);
    CHECK(geom.ladders.size() == 1 && geom.ladders[0].mins.z == 64);
    CHECK(geom.vehicles.size() == 1 && geom.vehicles[0].targetname == "boat");
    auto reject = [&](size_t i, int32_t value) {
        Words bad = original;
        bad[i] = value;
        CHECK(!load(bad));
    };
    for (auto [index,value] : std::initializer_list<std::pair<size_t,int32_t>>{
        {0,29},{3,INT32_MAX},{4,INT32_MAX},{3,-1},{4,19},{7,original[3]},
        {offset(7),1},{offset(7)+2,65540},{offset(7)+1,INT32_MAX},{offset(12),5},
        {offset(13),INT32_MIN},{offset(14)+14,INT32_MAX}}) reject(index,value);
    for (int id : {1,3,6,14}) reject(offset(id),F(std::numeric_limits<float>::quiet_NaN()));
    Words shortFile = original;
    shortFile.pop_back();
    CHECK(!load(shortFile));
    CHECK(!load(Words(30)));
    std::filesystem::resize_file("scene.bsp",128*1024*1024+1);
    CHECK(!LoadBspGeometry("scene.bsp",geom));
    Words invalidModel = original;
    auto* text = reinterpret_cast<char*>(&invalidModel[offset(0)]);
    auto* ref = std::strstr(text,"*1");
    CHECK(ref);
    ref[1] = '9';
    CHECK(!load(invalidModel));
    for (auto [name,kind] : {std::pair{"SKY",SurfaceKind::Sky},{"NULL",SurfaceKind::NonSolid},
                             {"PlayerClip",SurfaceKind::Clip},{"!pool",SurfaceKind::Water}}) {
        Words data = original;
        std::memcpy(&data[offset(2)+2],name,std::strlen(name));
        CHECK(load(data) && geom.checksum != hash);
        if (kind == SurfaceKind::Sky || kind == SurfaceKind::NonSolid) CHECK(geom.worldTriangles.empty());
        else CHECK(geom.worldTriangles.at(0).kind == kind);
    }
    for (auto i : {offset(2)+1,offset(6)+8}) {
        Words data = original;
        data[i] = INT32_MAX;
        CHECK(load(data) && geom.worldTriangles.at(0).kind == SurfaceKind::Solid);
    }
    CHECK(load(original) && geom.checksum == hash);
}

void Floor(std::vector<BspTriangle>& dst, float x, float y, float u, float v, float z,
           SurfaceKind kind = SurfaceKind::Solid) {
    Vec3 a{x,y,z}, b{u,y,z}, c{u,v,z}, d{x,v,z}, up{0,0,1};
    dst.push_back({a,b,c,up,kind});
    dst.push_back({a,c,d,up,kind});
}

NavMeshData Bake(const BspGeometry& geom, BakeStats* stats = nullptr, BakeConfig cfg = {}) {
    NavMeshData nav;
    std::string err;
    if (!BakeNavMesh(geom,cfg,nav,stats,&err)) std::cerr << err << '\n';
    CHECK(nav.polyCount && nav.polyCount <= kMaxPolys && nav.vertCount <= kMaxVerts);
    for (uint16_t i = 0; i < nav.polyCount; ++i) {
        const auto& p = nav.polys[i];
        CHECK(p.vertCount >= 4 && p.vertCount <= kMaxVertsPerPoly && (p.flags & Passable));
        for (int d = 0; d < p.vertCount; ++d) {
            uint16_t j = p.neighbors[d];
            if (j == kBorderWall || j == kBorderDropoff) continue;
            CHECK(j < nav.polyCount);
            Vec3 a,b,c,e;
            float w,h;
            CHECK(GetSharedPortal(nav,i,j,a,b,w) && GetSharedPortal(nav,j,i,c,e,h));
            CHECK((a-e).lengthSq() == 0 && (b-c).lengthSq() == 0);
            CHECK(std::abs(w-p.portalWidth[d]) < 0.001f && w == h);
            uint16_t route[]{i,j};
            FunnelResult result;
            CHECK(ComputeFunnelTarget(nav,route,2,p.center,nav.polys[j].center,kPlayerRadius,result));
        }
    }
    std::vector<uint8_t> bytes, again;
    CHECK(SerializeNavMesh(nav,bytes,&err));
    NavMeshData copy;
    CHECK(DeserializeNavMesh(bytes.data(),bytes.size(),copy,&err));
    CHECK(SerializeNavMesh(copy,again) && bytes == again && copy.bspChecksum == geom.checksum);
    return copy;
}

void Brushes() {
    BspGeometry geom;
    CHECK(LoadFixture(Binary(true),geom));
    CHECK(geom.worldTriangles.size() == 10 && geom.objectives.size() == 2);
    // A solid deck above the pool must stay dry.
    Floor(geom.worldTriangles,0,0,128,64,320);
    auto nav = Bake(geom);
    for (float x : {64.f,192.f})
        CHECK(nav.polys.at(LocatePoly(nav,{x,32,0})).area == uint8_t(PolyArea::Water));
    CHECK(nav.polys.at(LocatePoly(nav,{64,32,320})).area != uint8_t(PolyArea::Water));
    CHECK(LocatePoly(nav,{320,32,0}) < nav.polyCount);
    CHECK(LocatePoly(nav,{448,32,128}) == kInvalidPoly);
    CHECK(LocatePoly(nav,{448,32,0}) == kInvalidPoly);

    auto slabFloor = [&](Vec3 size, bool walkable) {
        CHECK(LoadFixture(Binary(false,size),geom) && geom.objectives.size() == 1);
        CHECK(geom.worldTriangles.size() == (walkable ? 4u : 2u));
        nav = Bake(geom);
        const auto poly = LocatePoly(nav,{256+size.x/2,size.y/2,0},1);
        CHECK((poly != kInvalidPoly) == walkable);
    };
    for (Vec3 size : {Vec3{2,108,62},Vec3{32,128,16},Vec3{48,128,48}}) slabFloor(size,false);
    for (Vec3 size : {Vec3{128,256,16},Vec3{256,1920,32}}) slabFloor(size,true);
}

void Bridge() {
    BspGeometry geom;
    geom.checksum = 987;
    auto& t = geom.worldTriangles;
    Floor(t,0,0,192,192,0);
    Floor(t,192,80,240,128,0);
    Floor(t,240,80,560,112,0);
    Floor(t,560,0,752,192,0);
    Floor(t,240,0,560,192,-512);
    BakeStats stats;
    auto nav = Bake(geom,&stats);
    CHECK(stats.beamPolyCount && stats.walkableSpans && stats.rawSpans);
    bool five = false, six = false;
    for (uint16_t i = 0; i < nav.polyCount; ++i) {
        const auto& p = nav.polys[i];
        CHECK(IsPointInPoly2D(nav,i,p.center.x,p.center.y));
        five |= p.vertCount == 5;
        six |= p.vertCount == 6;
    }
    CHECK(five && six);
    uint16_t bridge = LocatePoly(nav,{400,96,0});
    CHECK(bridge < nav.polyCount && nav.polys[bridge].area == uint8_t(PolyArea::Beam));
    CHECK(nav.polys[bridge].flags & BeamEdge);
    nav.offMeshLinks.clear();
    nav.offMeshCount = 0;
    auto start = LocatePoly(nav,{64,64,0}), goal = LocatePoly(nav,{640,64,0});
    CHECK(start < nav.polyCount && goal < nav.polyCount);
    auto flow = std::make_unique<NavMeshFlowSoA>();
    InitFlowState(nav,*flow);
    RebuildFlowField(nav,*flow,&goal,1);
    CHECK(std::isfinite(flow->flowDist[start]));
    bool crossed = false;
    for (int i = 0; i < nav.polyCount && start != goal; ++i) {
        crossed |= nav.polys[start].area == uint8_t(PolyArea::Beam)
                && IsPointInPoly2D(nav,start,400,nav.polys[start].center.y);
        start = flow->nextPoly[start];
        CHECK(start < nav.polyCount);
    }
    CHECK(crossed && start == goal);
}

void Jumps() {
    BspGeometry geom;
    auto& t = geom.worldTriangles;
    Floor(t,0,0,96,96,0);
    Floor(t,136,0,232,96,0);
    Floor(t,272,0,368,96,56);
    BakeConfig cfg{.cellSize = 8};
    BakeStats stats;
    auto nav = Bake(geom,&stats,cfg);
    CHECK(stats.jumpLinks && stats.crouchJumpLinks);
    bool jump = false, crouch = false;
    for (auto& l : nav.offMeshLinks) {
        if (l.start.x == 96 && l.end.x == 136 && l.type == uint8_t(OffMeshType::Jump)) jump = true;
        if (l.start.x == 232 && l.end.x == 272 && l.type == uint8_t(OffMeshType::CrouchJump))
            crouch = true;
    }
    CHECK(jump && crouch);
    Floor(t,104,0,128,96,64,SurfaceKind::Clip);
    nav = Bake(geom,nullptr,cfg);
    for (auto& l : nav.offMeshLinks) CHECK(l.start.x > 96 || l.end.x < 136);
}

void Ledges() {
    BspGeometry geom;
    auto& t = geom.worldTriangles;
    Floor(t,0,0,96,64,0);
    Floor(t,96,0,192,64,40);
    auto nav = Bake(geom);
    auto low = LocatePoly(nav,{48,32,0}), high = LocatePoly(nav,{144,32,40});
    CHECK(nav.polys.at(low).neighbors[1] == kBorderWall);
    auto linked = [&](uint16_t from, uint16_t to) {
        return std::any_of(nav.offMeshLinks.begin(),nav.offMeshLinks.end(),[&](const auto& link) {
            bool forward = link.startPoly == from && link.endPoly == to;
            bool reverse = link.bidirectional && link.endPoly == from && link.startPoly == to;
            return (forward || reverse) && link.type == uint8_t(OffMeshType::Jump)
                && EvaluateJumpKinematics(link.start,link.end).feasible;
        });
    };
    CHECK(linked(low,high));
    Floor(t,0,0,96,64,76,SurfaceKind::Clip);
    nav = Bake(geom);
    CHECK(!linked(low,high));

    t.clear();
    Floor(t,0,0,96,64,0);
    Floor(t,352,0,448,64,-512);
    nav = Bake(geom);
    CHECK(nav.offMeshLinks.empty());
    Floor(t,352,0,448,64,-352,SurfaceKind::Water);
    nav = Bake(geom);
    low = LocatePoly(nav,{400,32,-512});
    high = LocatePoly(nav,{48,32,0});
    CHECK(linked(high,low) && !linked(low,high));
    CHECK(nav.offMeshLinks.front().end.z-nav.offMeshLinks.front().start.z == -512);
    Floor(t,112,0,336,64,-160,SurfaceKind::Clip);
    nav = Bake(geom);
    CHECK(!linked(high,low));

    for (float rise : {0.f,16.f,40.f,56.f}) {
        t.clear();
        Floor(t,0,0,96,64,-256);
        Floor(t,0,0,96,64,0,SurfaceKind::Water);
        Floor(t,96,0,192,64,rise);
        geom.spawnPoints = {{48,32,-220}};
        nav = Bake(geom);
        auto pool = LocatePoly(nav,{48,32,-256});
        auto bank = LocatePoly(nav,{144,32,rise});
        CHECK(std::any_of(nav.offMeshLinks.begin(),nav.offMeshLinks.end(),[&](const auto& link) {
            return link.startPoly == pool && link.endPoly == bank && link.start.z == 0
                && link.end.z == rise && link.end.x > link.start.x
                && EvaluateJumpKinematics(link.start,link.end).feasible;
        }));
    }
    // The stored descent ends on the pool floor. Only the water surface permits the return.
    geom.spawnPoints = {{144,32,92}};
    nav = Bake(geom);
    CHECK(nav.offMeshCount == 1);
    const auto& dive = nav.offMeshLinks.front();
    CHECK(dive.start.z == 56 && dive.end.z == -256 && dive.bidirectional);
    CHECK(dive.type == uint8_t(OffMeshType::CrouchJump));
    CHECK(!EvaluateJumpKinematics(dive.end,dive.start).feasible);
}

void CrouchLedge() {
    BspGeometry geom;
    auto& t = geom.worldTriangles;
    geom.spawnPoints = {{48,16,36}};
    Floor(t,0,0,96,32,0);
    Floor(t,192,0,288,32,56);
    // The lip starts past the ascent, where the crouch arc clears it.
    Floor(t,160,0,192,32,56,SurfaceKind::Clip);
    auto nav = Bake(geom);
    CHECK(nav.offMeshCount == 1);
    const auto& up = nav.offMeshLinks.front();
    CHECK(up.start.z == 0 && up.end.z == 56 && up.bidirectional);
    CHECK(up.type == uint8_t(OffMeshType::CrouchJump));
    CHECK(EvaluateJumpKinematics(up.start,up.end).needsCrouch);

    // Low launch ceiling, tall lip, or a lip before the arc rises high enough.
    for (auto [x,z] : {std::pair{96.f,96.f},{160.f,64.f},{112.f,56.f}}) {
        Floor(t,x,0,x+16,32,z,SurfaceKind::Clip);
        nav = Bake(geom);
        for (const auto& l : nav.offMeshLinks) CHECK(l.start.z > l.end.z && !l.bidirectional);
        t.resize(t.size()-2);
    }
    geom.spawnPoints = {{240,16,92}};
    nav = Bake(geom);
    CHECK(nav.offMeshCount == 1);
    const auto& drop = nav.offMeshLinks.front();
    CHECK(drop.start.z == 56 && drop.end.z == 0 && drop.bidirectional);
    CHECK(drop.type == uint8_t(OffMeshType::CrouchJump));
    CHECK(!EvaluateJumpKinematics(drop.start,drop.end).needsCrouch);
}

void SpawnClimb() {
    BspGeometry geom;
    auto& t = geom.worldTriangles;
    geom.spawnPoints = {{48,16,196}};
    Floor(t,0,0,96,32,160);
    Floor(t,160,0,480,32,-256);
    Floor(t,160,0,480,32,0,SurfaceKind::Water);
    Floor(t,480,0,576,32,56);
    Floor(t,672,0,768,32,56);
    // A one-way return cannot carry the spawn to the goal.
    geom.teleports.push_back({"trigger_teleport","",1,{}, {688,0,56},{752,32,96},"back"});
    geom.teleportTargets.push_back({"info_teleport_destination","back",-1,{48,16,196}});
    // More cheap, disconnected bridges than the entire link budget.
    for (int i = 0; i < 33; ++i) for (int j = 0; j < 33; ++j) {
        float x = 1536+64*float(i), y = 64*float(j);
        Floor(t,x,y,x+32,y+32,0);
    }
    auto nav = Bake(geom);
    CHECK(nav.offMeshCount == kMaxOffMeshLinks);
    auto spawn = LocatePoly(nav,{48,16,160}), pool = LocatePoly(nav,{320,16,-256});
    auto ledge = LocatePoly(nav,{528,16,56}), goal = LocatePoly(nav,{720,16,56});
    CHECK(spawn < nav.polyCount && pool < nav.polyCount && ledge < nav.polyCount && goal < nav.polyCount);
    const auto& links = nav.offMeshLinks;
    CHECK(links[0].startPoly == goal && links[0].endPoly == spawn && !links[0].bidirectional);
    CHECK(links[1].startPoly == spawn && links[1].endPoly == pool && !links[1].bidirectional);
    CHECK(links[2].startPoly == pool && links[2].endPoly == ledge && links[2].bidirectional);
    CHECK(links[2].start.z == 0 && links[2].end.z == 56 && links[2].type == uint8_t(OffMeshType::CrouchJump));
    CHECK(links[3].startPoly == ledge && links[3].endPoly == goal);
    auto flow = std::make_unique<NavMeshFlowSoA>();
    InitFlowState(nav,*flow);
    RebuildFlowField(nav,*flow,&goal,1);
    CHECK(std::isfinite(flow->flowDist[spawn]) && flow->nextPoly[spawn] == pool);
    CHECK(flow->nextPoly[pool] == ledge && flow->nextPoly[ledge] == goal);

    // Seed above a ladder whose lower end teleports to the same route.
    Floor(t,0,768,96,800,480);
    Floor(t,0,768,96,800,800);
    geom.spawnPoints = {{48,784,836}};
    geom.ladders.push_back({"func_ladder","",2,{}, {32,768,480},{64,800,800}});
    geom.teleports.push_back({"trigger_teleport","",3,{}, {32,768,480},{64,800,520},"back"});
    nav = Bake(geom);
    goal = LocatePoly(nav,{720,16,56});
    spawn = LocatePoly(nav,{48,784,800});
    CHECK(goal < nav.polyCount && spawn < nav.polyCount);
    InitFlowState(nav,*flow);
    RebuildFlowField(nav,*flow,&goal,1);
    CHECK(std::isfinite(flow->flowDist[spawn]));
}

void LadderBoat() {
    BspGeometry geom;
    Floor(geom.worldTriangles,0,0,256,256,0);
    Floor(geom.worldTriangles,0,0,256,256,160);
    geom.ladders.push_back({"func_ladder","",2,{}, {32,32,0},{48,48,160}});
    geom.vehicles.push_back({"func_tracktrain","boat",1,{192,128,16}});
    BspSubModel boat{1,{-64,-32,-8},{64,32,0},{},{}};
    Floor(boat.triangles,-64,-32,64,32,0);
    geom.subModels.push_back(boat);
    BakeStats stats;
    auto nav = Bake(geom,&stats);
    CHECK(stats.ladderLinks == 1 && stats.vehicleCount == 1);
    auto& l = nav.offMeshLinks.at(0);
    CHECK(l.type == uint8_t(OffMeshType::Ladder) && l.bidirectional && l.startPoly != l.endPoly);
    CHECK(l.start.z == 0 && l.end.z == 160);
    auto& v = nav.vehicles.at(0);
    CHECK(v.dockWorldPoly < nav.polyCount && v.deckLocalPoly < v.polyCount && v.bspModelIndex == 1);
    CHECK(v.dockWorldPos.x == 192 && v.dockWorldPos.z == 0);
    CHECK(v.polys[v.deckLocalPoly].area == uint8_t(PolyArea::VehicleDeck));
    for (int i = 0; i < v.vertCount; ++i) CHECK(std::abs(v.verts[size_t(i)].x) <= 64);
}

void Ramp() {
    BspGeometry geom;
    Vec3 a{0,0,0}, b{256,0,192}, c{256,96,192}, d{0,96,0}, n{-0.6f,0,0.8f};
    geom.worldTriangles = {{a,b,c,n},{a,c,d,n}};
    auto nav = Bake(geom);
    auto start = LocatePoly(nav,{8,48,12},18), goal = LocatePoly(nav,{248,48,192},18);
    CHECK(start < nav.polyCount && goal < nav.polyCount);
    auto flow = std::make_unique<NavMeshFlowSoA>();
    InitFlowState(nav,*flow);
    RebuildFlowField(nav,*flow,&goal,1);
    CHECK(std::isfinite(flow->flowDist[start]));
}

void RampCenterNotCrouch() {
    // Convex arch ramp: rises 0->64 over [0,128] and descends 64->0 over [128,256].
    // All four corners sit at z=0, so the averaged center starts at z=0 while mid->z is ~64.
    // Underneath (stand center z < 92, i.e. feet z < 56), stand hull is solid and crouch hull
    // is empty, so an unguarded FitFeet(poly.center) would strand center.z under the arch
    // and falsely mark the standing ramp polygon CrouchOnly.
    BspGeometry geom;
    auto& t = geom.worldTriangles;
    const Vec3 nUp{-0.4472136f,0,0.8944272f};
    const Vec3 nDown{0.4472136f,0,0.8944272f};
    t.push_back({{0,0,0},{128,0,64},{128,64,64},nUp});
    t.push_back({{0,0,0},{128,64,64},{0,64,0},nUp});
    t.push_back({{128,0,64},{256,0,0},{256,64,0},nDown});
    t.push_back({{128,0,64},{256,64,0},{128,64,64},nDown});
    auto& col = geom.collision;
    col.hasClipnodes = true;
    constexpr auto air = kContentsEmpty, solid = kContentsSolid;
    // Stand hull: solid for x in [112,144] when stand center z < 92 (feet z < 56).
    col.planes = {{{1,0,0},112,0},{{1,0,0},144,0},{{0,0,1},92,2}};
    col.clipnodes = {{0,{1,air}},{1,{air,2}},{2,{air,solid}}};
    col.solidModels.emplace_back();
    col.solidModels[0].headnode[1] = 0;
    col.solidModels[0].headnode[3] = air;
    auto nav = Bake(geom);
    uint16_t ramp = LocatePoly(nav,{128,32,64},18);
    CHECK(ramp < nav.polyCount);
    for (uint16_t i = 0; i < nav.polyCount; ++i) {
        const auto& p = nav.polys[i];
        CHECK(!(p.flags & CrouchOnly));
        const float surfaceZ = 64.f - std::abs(p.center.x - 128.f) * 0.5f;
        CHECK(std::abs(p.center.z - surfaceZ) <= 16.f);
    }
}

void CoarseRamp() {
    BspGeometry geom;
    auto& t = geom.worldTriangles;
    float rise = 480.f/std::sqrt(3.f);
    Vec3 a{96,0,0}, b{576,0,rise}, c{576,192,rise}, d{96,192,0}, n{-0.5f,0,0.8660254f};
    t = {{a,b,c,n},{a,c,d,n}};
    Floor(t,0,0,96,192,0);
    Floor(t,576,0,672,192,rise);
    Floor(t,672,0,768,192,rise+48);
    BakeConfig cfg{.cellSize = 48};
    BakeStats stats;
    auto nav = Bake(geom,&stats,cfg);
    CHECK(stats.usedCellSize == 48);
    auto bottom = LocatePoly(nav,{24,72,0},18), top = LocatePoly(nav,{600,72,rise},18);
    auto cliff = LocatePoly(nav,{744,72,rise+48},18);
    CHECK(bottom < nav.polyCount && top < nav.polyCount && cliff < nav.polyCount && bottom != top);
    auto ramp = LocatePoly(nav,{216,72,rise*0.25f},18);
    CHECK(ramp < nav.polyCount && ramp == LocatePoly(nav,{504,72,rise*0.85f},18));
    nav.offMeshLinks.clear();
    nav.offMeshCount = 0;
    auto flow = std::make_unique<NavMeshFlowSoA>();
    InitFlowState(nav,*flow);
    RebuildFlowField(nav,*flow,&top,1);
    CHECK(std::isfinite(flow->flowDist[bottom]) && std::isinf(flow->flowDist[cliff]));
}

void Doorway() {
    BspGeometry geom;
    auto& t = geom.worldTriangles;
    Floor(t,0,0,192,64,0);
    for (float y : {0.f,64.f}) {
        Vec3 a{64,y,0}, b{128,y,0}, c{128,y,128}, d{64,y,128}, n{0,-1,0};
        t.push_back({a,b,c,n});
        t.push_back({a,c,d,n});
    }
    BakeStats stats;
    auto nav = Bake(geom,&stats);
    CHECK(stats.usedCellSize == 16 && stats.walkableSpans == 40);
    auto door = LocatePoly(nav,{88,32,0});
    CHECK(door < nav.polyCount && nav.polys[door].area == uint8_t(PolyArea::Walkable));
    for (uint16_t i = 0; i < nav.polyCount; ++i)
        for (float y : {8.f,56.f}) CHECK(!IsPointInPoly2D(nav,i,88,y));

    // A low lintel blocks just the middle of a shared step. The two
    // openings must have distinct polygon pairs for GetSharedPortal.
    t.clear();
    Floor(t,0,0,128,192,0);
    Floor(t,128,0,256,192,16);
    Floor(t,0,0,256,192,20,SurfaceKind::Water);
    Floor(t,112,80,128,112,80,SurfaceKind::Clip);
    nav = Bake(geom);
    CHECK(LocatePoly(nav,{120,96,0}) != kInvalidPoly);
}

void SpanningForest() {
    BspGeometry geom;
    // 29 gaps with up to 36 bidirectional lanes each can fill all slots before the last, wider gap.
    for (int i = 0; i < 30; ++i) {
        float x = float(i)*96;
        Floor(geom.worldTriangles,x,0,x+64,6144,0);
    }
    Floor(geom.worldTriangles,2992,0,3056,6144,0);
    auto nav = Bake(geom);
    CHECK(nav.offMeshCount == kMaxOffMeshLinks);
    std::map<std::pair<uint16_t,uint16_t>,std::vector<Vec3>> pairs;
    std::vector<std::vector<uint16_t>> edges(nav.polyCount);
    for (uint16_t i = 0; i < nav.polyCount; ++i) {
        const auto& p = nav.polys[i];
        for (int e = 0; e < p.vertCount; ++e)
            if (p.neighbors[e] < nav.polyCount) edges[i].push_back(p.neighbors[e]);
    }
    auto add = [&](uint16_t a, uint16_t b, Vec3 point) {
        auto& lanes = pairs[{a,b}];
        CHECK(lanes.size() < 3);
        for (auto other : lanes) CHECK((point-other).length2D() >= 128);
        lanes.push_back(point);
        edges[a].push_back(b);
    };
    for (const auto& l : nav.offMeshLinks) {
        add(l.startPoly,l.endPoly,l.start);
        if (l.bidirectional) add(l.endPoly,l.startPoly,l.end);
    }
    std::set<uint16_t> visited{0};
    std::vector<uint16_t> todo{0};
    for (size_t i = 0; i < todo.size(); ++i)
        for (auto v : edges[todo[i]]) if (visited.insert(v).second) todo.push_back(v);
    CHECK(visited.size() == nav.polyCount);
}

void LinkPriority() {
    BspGeometry geom;
    auto& t = geom.worldTriangles;
    // The U has a ground detour across its 32-unit gap. The raised island has none.
    Floor(t,0,0,96,256,0);
    Floor(t,96,0,128,64,0);
    Floor(t,128,0,224,256,0);
    Floor(t,288,128,384,256,56);
    auto nav = Bake(geom);
    bool crouch = false, shortcut = false;
    for (const auto& link : nav.offMeshLinks) {
        if (link.type == uint8_t(OffMeshType::CrouchJump) && link.end.x == 288) crouch = true;
        if (link.type == uint8_t(OffMeshType::Jump) && link.start.x == 96 && link.end.x == 128) {
            CHECK(crouch);
            shortcut = true;
        }
    }
    CHECK(shortcut);
}

BspGeometry IslandsGrid() {
    BspGeometry geom;
    for (int i = 0; i < 65; ++i) for (int j = 0; j < 65; ++j) {
        float x = float(i)*32, y = float(j)*32;
        Floor(geom.worldTriangles,x,y,x+16,y+16,0);
    }
    return geom;
}

void Density() {
    BakeStats stats;
    auto nav = Bake(IslandsGrid(),&stats);
    CHECK(std::abs(stats.usedCellSize - 16.f*1.3f) < 1e-4f && nav.polyCount <= kMaxPolys);
    CHECK(LocatePoly(nav,{8,8,0},1) < nav.polyCount);

    BspGeometry layers;
    for (float z : {0.f,128.f,256.f}) Floor(layers.worldTriangles,0,0,7680,7680,z);
    nav = Bake(layers,&stats);
    CHECK(stats.usedCellSize == 16);
    for (float z : {0.f,128.f,256.f}) CHECK(LocatePoly(nav,{3840,3840,z},1) < nav.polyCount);
}

void Islands() {
    auto geom = IslandsGrid();
    geom.spawnPoints.push_back({8,8,36});
    Floor(geom.worldTriangles,0,2112,4096,2128,0);
    BakeStats stats;
    auto nav = Bake(geom,&stats);
    CHECK(stats.usedCellSize == 16 && nav.polyCount == 9);
    CHECK(LocatePoly(nav,{8,8,0}) < nav.polyCount);
    CHECK(LocatePoly(nav,{1024,2120,0}) < nav.polyCount);
}

void CrouchPassage() {
    for (float height : {56.f,28.f}) {
        BspGeometry geom;
        Floor(geom.worldTriangles,0,0,384,160,0);
        Floor(geom.worldTriangles,128,0,256,160,height,SurfaceKind::Clip);
        auto nav = Bake(geom);
        auto left = LocatePoly(nav,{96,80,0}), right = LocatePoly(nav,{288,80,0});
        CHECK(!(nav.polys.at(left).flags & CrouchOnly) && !(nav.polys.at(right).flags & CrouchOnly));
        if (height < kCrouchHeight) {
            for (uint16_t i = 0; i < nav.polyCount; ++i) CHECK(!IsPointInPoly2D(nav,i,192,80));
            continue;
        }
        auto tunnel = LocatePoly(nav,{192,80,0});
        CHECK(nav.polys.at(tunnel).flags & PolyFlags::CrouchOnly);
        Vec3 a,b;
        float width;
        CHECK(GetSharedPortal(nav,left,tunnel,a,b,width));
        CHECK(GetSharedPortal(nav,tunnel,right,a,b,width));
    }
}

void Clearance() {
    BspGeometry geom;
    Floor(geom.worldTriangles,0,0,128,128,0);
    Floor(geom.worldTriangles,0,0,64,128,71,SurfaceKind::Clip);
    Floor(geom.worldTriangles,64,0,128,128,72,SurfaceKind::Clip);
    Floor(geom.worldTriangles,64,0,128,128,8,SurfaceKind::Water);
    auto nav = Bake(geom);
    CHECK(nav.polys.at(LocatePoly(nav,{32,64,0})).flags & CrouchOnly);
    CHECK(!(nav.polys.at(LocatePoly(nav,{96,64,0})).flags & CrouchOnly));
    CHECK(nav.polys.at(LocatePoly(nav,{96,64,0})).area == uint8_t(PolyArea::Water));
    CHECK(!BakeNavMesh(geom,{.cellSize = std::numeric_limits<float>::infinity()},nav));
}

void HullBake() {
    BspGeometry geom;
    Floor(geom.worldTriangles,0,0,384,192,0);
    Floor(geom.worldTriangles,160,0,256,192,48);
    auto& col = geom.collision;
    col.hasClipnodes = true;
    col.planes = {{{1,0,0},64,0},{{1,0,0},144,0},{{1,0,0},272,0},
                  {{0,0,1},84,2},{{0,0,1},66,2}};
    constexpr auto air = kContentsEmpty, solid = kContentsSolid;
    col.clipnodes = {{0,{air,solid}},{1,{2,air}},{2,{air,3}},{3,{air,solid}},
                     {1,{5,air}},{2,{air,6}},{4,{air,solid}}};
    col.solidModels.emplace_back();
    col.solidModels.push_back({1,{160,0,0},{256,192,48},{},{0,1,0,4}});
    auto nav = Bake(geom);
    CHECK(LocatePoly(nav,{32,96,0}) == kInvalidPoly);
    CHECK(LocatePoly(nav,{208,96,0}) == kInvalidPoly);
    CHECK(nav.polys.at(LocatePoly(nav,{208,96,48})).center.z == 48);
    auto& floor = nav.polys.at(LocatePoly(nav,{72,96,0}));
    CHECK(floor.neighbors[3] == kBorderWall && floor.area == uint8_t(PolyArea::Walkable));
    for (auto& p : nav.polys) CHECK(IsFeetVacant(col,p.center,PlayerHull::Stand));

    // A low exit with a supported lip permits a crouching drop and crouching return jump.
    geom.worldTriangles.clear();
    Floor(geom.worldTriangles,0,0,96,96,32);
    Floor(geom.worldTriangles,0,112,96,192,0);
    col.planes = {{{0,1,0},112,1},{{0,0,1},50,2},{{0,0,1},18,2}};
    col.clipnodes = {{0,{air,solid}},{0,{3,2}},{1,{air,solid}},{2,{air,solid}}};
    col.solidModels.resize(1);
    col.solidModels.front().headnode[3] = 1;
    CHECK(BakeNavMesh(geom,{},nav) && nav.polyCount == 2 && nav.offMeshCount == 1);
    CHECK(nav.offMeshLinks[0].type == uint8_t(OffMeshType::CrouchJump)
          && nav.offMeshLinks[0].startPoly == 1 && nav.offMeshLinks[0].endPoly == 0
          && nav.offMeshLinks[0].bidirectional);
    CHECK((nav.polys[0].flags & CrouchOnly) && nav.polys[0].neighbors[2] == 1);
    CHECK(nav.polys[1].neighbors[0] == kBorderWall);

    // A 16u-wide hull-eroded CrouchOnly vent with a 49u-tall ceiling (< 36+18)
    // must keep its drop-off open and emit a directed CrouchDrops portal.
    geom.worldTriangles.clear();
    Floor(geom.worldTriangles,0,0,16,96,30);
    Floor(geom.worldTriangles,0,112,96,192,0);
    col.planes = {{{0,1,0},112,1},{{0,0,1},43,2},{{0,0,1},61,2},{{0,0,1},48,2},{{0,0,1},18,2}};
    col.clipnodes = {
        {0,{4,1}}, // [0] stand: y<112 -> ceiling z=43; y>=112 -> open
        {1,{solid,3}}, // [1] stand vent: z>=43 solid, else floor z=48
        {0,{4,3}}, // [2] crouch: y<112 -> vent; y>=112 -> open
        {2,{solid,5}}, // [3] crouch vent: z>=61 solid (49u ceiling), else floor
        {4,{air,solid}}, // [4] open room floor z=0
        {3,{air,solid}}, // [5] vent floor z=30
    };
    col.solidModels.resize(1);
    col.solidModels.front().headnode[1] = 0;
    col.solidModels.front().headnode[3] = 2;
    CHECK(BakeNavMesh(geom,{},nav));
    uint16_t ventPoly = LocatePoly(nav,{8,48,30});
    uint16_t dropPoly = LocatePoly(nav,{48,152,0});
    CHECK(ventPoly != kInvalidPoly && dropPoly != kInvalidPoly && ventPoly != dropPoly);
    CHECK(nav.polys[ventPoly].flags & CrouchOnly);
    bool foundDrop = false;
    for (int e = 0; e < nav.polys[ventPoly].vertCount; ++e)
        if (nav.polys[ventPoly].neighbors[e] == dropPoly) foundDrop = true;
    CHECK(foundDrop);

    // (a) Thin clip-only wall at x=48 severs walk adjacency between cell centers 40 and 56.
    geom.worldTriangles.clear();
    Floor(geom.worldTriangles,0,0,96,96,0);
    col.planes = {{{1,0,0},46,0},{{1,0,0},50,0}};
    col.clipnodes = {{0,{1,air}},{1,{air,solid}}};
    col.solidModels.resize(1);
    col.solidModels[0].headnode[1] = col.solidModels[0].headnode[3] = air;
    col.solidModels.push_back({1,{46,0,-64},{50,96,128},{},{0,0,0,0}});
    CHECK(BakeNavMesh(geom,{},nav));
    uint16_t west = LocatePoly(nav,{32,48,0}), east = LocatePoly(nav,{64,48,0});
    CHECK(west != kInvalidPoly && east != kInvalidPoly && west != east);
    for (int e = 0; e < nav.polys[west].vertCount; ++e) CHECK(nav.polys[west].neighbors[e] != east);

    // (b) 80u standing doorway (lintel solid at feet+18) stays walk-connected at feet z=0.
    col.solidModels.resize(1);
    col.planes = {{{1,0,0},48,0},{{0,0,1},44,2}};
    col.clipnodes = {{0,{1,air}},{1,{solid,air}}};
    col.solidModels[0].headnode[1] = 0;
    col.solidModels[0].headnode[3] = air;
    CHECK(BakeNavMesh(geom,{},nav));
    west = LocatePoly(nav,{32,48,0});
    east = LocatePoly(nav,{64,48,0});
    CHECK(west != kInvalidPoly && east != kInvalidPoly);
    bool connected = west == east;
    for (int e = 0; e < nav.polys[west].vertCount && !connected; ++e)
        connected = nav.polys[west].neighbors[e] == east;
    CHECK(connected);
}

void WideLanes() {
    BspGeometry geom;
    Floor(geom.worldTriangles,0,0,544,96,0);
    Floor(geom.worldTriangles,0,160,544,256,32);
    geom.spawnPoints = {{256,48,36}};
    auto& col = geom.collision;
    col.hasClipnodes = true;
    col.planes = {{{0,0,1},96,2}};
    col.clipnodes = {{0,{kContentsSolid,kContentsEmpty}}};
    col.solidModels.emplace_back();
    auto nav = Bake(geom);
    // Forward peak 45 fits, reverse peak 77 hits the 60-unit ceiling.
    CHECK(nav.offMeshCount >= 3 && nav.offMeshLinks.front().start.x == 256);
    std::set<float> lanes;
    for (const auto& l : nav.offMeshLinks) {
        CHECK(!l.bidirectional && l.start.z == 0 && l.end.z == 32);
        if (l.startPoly == 0 && l.endPoly == nav.offMeshLinks.front().endPoly) lanes.insert(l.start.x);
    }
    CHECK(lanes == std::set<float>({128,256,384}));
    CHECK(LocatePoly(nav,{512,48,0}) == 0);
    Floor(geom.worldTriangles,560,0,576,96,0);
    nav = Bake(geom);
    CHECK(LocatePoly(nav,{549,48,0}) == LocatePoly(nav,{536,48,0}));
}

void GapJumpLandsInsideTarget() {
    // Two platforms separated by a 48u gap with clipnodes enabled:
    // upper launch [0,128]x[0,64] at z=128, lower landing [176,256]x[0,64] at z=0.
    // A downward gap jump (!ledge && !up) must land solidly inside the target platform.
    BspGeometry geom;
    auto& t = geom.worldTriangles;
    Floor(t,0,0,128,64,128);
    Floor(t,176,0,256,64,0);
    auto& col = geom.collision;
    col.hasClipnodes = true;
    col.solidModels.emplace_back();
    col.solidModels[0].headnode[1] = col.solidModels[0].headnode[3] = kContentsEmpty;
    auto nav = Bake(geom);
    bool landedInside = false;
    for (const auto& l : nav.offMeshLinks) {
        if (l.type != uint8_t(OffMeshType::Jump) && l.type != uint8_t(OffMeshType::CrouchJump))
            continue;
        if (l.start.x <= 128.f && l.end.x >= 176.f) {
            CHECK(l.end.x >= 184.f);
            landedInside = true;
        }
    }
    CHECK(landedInside);
}

void TallTowerFlatRoof() {
    BspGeometry geom;
    auto& t = geom.worldTriangles;
    Floor(t,0,0,128,64,1000);
    Floor(t,128,0,192,64,992);
    // Non-walkable tall side walls from z=-500..1000 merging along the roof edge.
    t.push_back({{0,0,-500},{0,64,-500},{0,64,1000},{-1,0,0}});
    t.push_back({{0,0,-500},{0,64,1000},{0,0,1000},{-1,0,0}});
    t.push_back({{0,0,-500},{128,0,-500},{128,0,1000},{0,-1,0}});
    t.push_back({{0,0,-500},{128,0,1000},{0,0,1000},{0,-1,0}});
    auto nav = Bake(geom);
    CHECK(LocatePoly(nav,{64,32,1000}) != kInvalidPoly);
    float minZ = std::numeric_limits<float>::infinity();
    float maxZ = -minZ;
    for (uint16_t i = 0; i < nav.polyCount; ++i) {
        const auto& p = nav.polys[i];
        for (int e = 0; e < p.vertCount; ++e) {
            float z = nav.verts[p.verts[e]].z;
            CHECK(z >= 980.f);
            minZ = std::min(minZ,z);
            maxZ = std::max(maxZ,z);
        }
    }
    CHECK(maxZ - minZ <= 32.f);
}

void NarrowGapJumpBridge() {
    BspGeometry geom;
    auto& t = geom.worldTriangles;
    Floor(t,0,0,128,64,0);
    Floor(t,144,0,256,64,15);
    auto& col = geom.collision;
    col.hasClipnodes = true;
    col.solidModels.emplace_back();
    col.solidModels[0].headnode[1] = col.solidModels[0].headnode[3] = kContentsEmpty;
    auto nav = Bake(geom);
    bool bridged = false;
    for (const auto& l : nav.offMeshLinks) {
        if (l.type != uint8_t(OffMeshType::Jump) && l.type != uint8_t(OffMeshType::CrouchJump))
            continue;
        if ((l.start.x <= 128.f && l.end.x >= 144.f) || (l.end.x <= 128.f && l.start.x >= 144.f))
            bridged = true;
    }
    CHECK(bridged);
}

void FloatingWaterLeavesDryTunnelDry() {
    BspGeometry geom;
    auto& t = geom.worldTriangles;
    Floor(t,0,0,128,64,0);
    // 3D water box floating 200u above the dry floor (low=200..z=264).
    Floor(t,0,0,128,64,264,SurfaceKind::Water);
    t.push_back({{0,0,200},{128,64,200},{128,0,200},{0,0,-1},SurfaceKind::Water});
    t.push_back({{0,0,200},{0,64,200},{128,64,200},{0,0,-1},SurfaceKind::Water});
    t.push_back({{0,0,200},{128,0,200},{128,0,264},{0,-1,0},SurfaceKind::Water});
    t.push_back({{0,0,200},{128,0,264},{0,0,264},{0,-1,0},SurfaceKind::Water});
    t.push_back({{0,64,200},{128,64,264},{128,64,200},{0,1,0},SurfaceKind::Water});
    t.push_back({{0,64,200},{0,64,264},{128,64,264},{0,1,0},SurfaceKind::Water});
    t.push_back({{0,0,200},{0,64,264},{0,64,200},{-1,0,0},SurfaceKind::Water});
    t.push_back({{0,0,200},{0,0,264},{0,64,264},{-1,0,0},SurfaceKind::Water});
    t.push_back({{128,0,200},{128,64,200},{128,64,264},{1,0,0},SurfaceKind::Water});
    t.push_back({{128,0,200},{128,64,264},{128,0,264},{1,0,0},SurfaceKind::Water});
    auto nav = Bake(geom);
    uint16_t dry = LocatePoly(nav,{64,32,0});
    CHECK(dry != kInvalidPoly);
    CHECK(nav.polys.at(dry).area != uint8_t(PolyArea::Water));
}

void OverhangingCliffDiveIntoWater() {
    BspGeometry geom;
    auto& t = geom.worldTriangles;
    Floor(t,192,0,256,96,500);
    Floor(t,128,0,224,96,0);
    Floor(t,128,0,224,96,64,SurfaceKind::Water);
    auto nav = Bake(geom);
    bool dived = false;
    for (const auto& l : nav.offMeshLinks) {
        if (l.type != uint8_t(OffMeshType::Jump) && l.type != uint8_t(OffMeshType::CrouchJump))
            continue;
        if (l.start.x >= 192.f && l.end.x < 192.f && std::abs(l.end.z) < 0.1f)
            dived = true;
    }
    CHECK(dived);
}

void StackedWaterLayersStaySeparate() {
    BspGeometry geom;
    auto& t = geom.worldTriangles;
    Floor(t,0,0,128,64,-1400);
    Floor(t,0,0,128,64,-1400,SurfaceKind::Water);
    Floor(t,0,0,128,64,-1350,SurfaceKind::Water);
    Floor(t,0,0,128,64,380,SurfaceKind::Water);
    Floor(t,0,0,128,64,520,SurfaceKind::Water);
    Floor(t,128,0,256,64,380);
    Floor(t,128,0,256,64,520,SurfaceKind::Water);
    auto nav = Bake(geom);
    uint16_t cave = LocatePoly(nav,{64,32,-1400});
    CHECK(cave != kInvalidPoly);
    CHECK(nav.polys.at(cave).area == uint8_t(PolyArea::Water));
    for (const auto& l : nav.offMeshLinks) {
        CHECK(!(l.start.z < -1000.f && l.end.z > 0.f) &&
              !(l.bidirectional && l.end.z < -1000.f && l.start.z > 0.f));
    }
}

void SolidCeilingBlocksWaterAboveTunnel() {
    BspGeometry geom;
    auto& t = geom.worldTriangles;
    Floor(t,0,0,128,64,-100);
    Floor(t,0,0,128,64,378);
    Floor(t,0,0,128,64,380);
    Floor(t,0,0,128,64,380,SurfaceKind::Water);
    auto nav = Bake(geom);
    uint16_t tunnel = LocatePoly(nav,{64,32,-100});
    CHECK(tunnel != kInvalidPoly);
    CHECK(nav.polys.at(tunnel).area != uint8_t(PolyArea::Water));
}
void StepHeightSillRecovery() {
    BspGeometry geom;
    Floor(geom.worldTriangles,0,0,128,64,0);
    auto& col = geom.collision;
    col.hasClipnodes = true;
    constexpr auto air = kContentsEmpty, solid = kContentsSolid;
    // Crouch center = feet + 18: floor at z=15 (center=33), ceiling at z=65 (center=47, 50u < 72u).
    col.planes = {{{0,0,1},33,2},{{0,0,1},47,2}};
    col.clipnodes = {{0,{1,solid}},{1,{solid,air}}};
    col.solidModels.emplace_back();
    col.solidModels[0].headnode[1] = solid;
    col.solidModels[0].headnode[3] = 0;
    auto nav = Bake(geom);
    uint16_t poly = LocatePoly(nav,{64,32,15},18);
    CHECK(poly != kInvalidPoly && (nav.polys[poly].flags & CrouchOnly));
    CHECK(std::abs(nav.polys[poly].center.z - 15.f) < 0.5f);
}

void SlopedCliffSnapFloor() {
    BspGeometry geom;
    Floor(geom.worldTriangles,0,0,128,64,200);
    Floor(geom.worldTriangles,128,0,256,64,0);
    auto& col = geom.collision;
    col.hasClipnodes = true;
    constexpr auto air = kContentsEmpty, solid = kContentsSolid;
    // High ledge z=200 (x<128), lower clipnode floor z=6 (x>=128) above raw raster z=0.
    col.planes = {{{1,0,0},128,0},{{0,0,1},236,2},{{0,0,1},42,2},{{0,0,1},218,2},{{0,0,1},24,2}};
    col.clipnodes = {{0,{2,1}},{1,{air,solid}},{2,{air,solid}},
                     {0,{5,4}},{3,{air,solid}},{4,{air,solid}}};
    col.solidModels.emplace_back();
    col.solidModels[0].headnode[1] = 0;
    col.solidModels[0].headnode[3] = 3;
    auto nav = Bake(geom);
    uint16_t high = LocatePoly(nav,{64,32,200},18);
    uint16_t low = LocatePoly(nav,{192,32,6},18);
    CHECK(high != kInvalidPoly && low != kInvalidPoly && high != low);
    bool linked = std::any_of(nav.offMeshLinks.begin(),nav.offMeshLinks.end(),[&](const auto& l) {
        return l.startPoly == high && l.endPoly == low
            && l.start.z >= 199.f && l.end.z >= 5.f && l.end.z <= 7.f;
    });
    CHECK(linked);
}
#include "nav_baker_extra_tests.h"
} // namespace

int main() {
    Reader(); Brushes(); HullBake(); WideLanes();
    Ledges(); CrouchLedge(); SpawnClimb(); SpanningForest(); LinkPriority();
    Bridge(); Jumps(); GapJumpLandsInsideTarget(); NarrowGapJumpBridge();
    TallTowerFlatRoof(); FloatingWaterLeavesDryTunnelDry();
    OverhangingCliffDiveIntoWater(); StackedWaterLayersStaySeparate();
    SolidCeilingBlocksWaterAboveTunnel();
    StepHeightSillRecovery(); SlopedCliffSnapFloor();
    LadderBoat(); Clearance(); CrouchPassage(); Doorway();
    Islands(); Ramp(); RampCenterNotCrouch(); CoarseRamp(); Density();
    RunExtraNavBakerTests();
    std::cout << "ALL PASS\n";
}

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
#include <memory>
#include <vector>

using namespace reze;
using namespace reze::bot_brain;

namespace {

#define CHECK(expr) do { if (!(expr)) { std::cerr << __LINE__ << ": " #expr "\n"; std::exit(1); } } while (0)

using Words = std::vector<int32_t>;
int32_t F(float value) { return std::bit_cast<int32_t>(value); }

Words Binary() {
    Words file(31);
    file[0] = 30;
    auto lump = [&](int id, const Words& data) {
        file[size_t(1+2*id)] = int32_t(file.size()*4);
        file[size_t(2+2*id)] = int32_t(data.size()*4);
        file.insert(file.end(),data.begin(),data.end());
    };
    const char entities[] = R"(
        { "classname" "info_player_start" "origin" "16 16 36" }
        { "classname" "func_ladder" "model" "*1" "origin" "0 0 64" }
        { "classname" "func_tracktrain" "model" "*1" "origin" "128 0 0" "targetname" "boat" }
        { "classname" "func_door" "model" "*1" }
        { "classname" "func_wall" "model" "*1" "origin" "256 0 0" }
        { "classname" "func_wall" "model" "*1" "solid" "0" }
    )";
    Words text((sizeof(entities)+3)/4);
    std::memcpy(text.data(),entities,sizeof(entities));
    lump(0,text);
    lump(1,{0,0,F(-1),0,2});
    Words tex(12);
    tex[0] = 1;
    tex[1] = 8;
    lump(2,tex);
    lump(3,{0,0,0, 0,F(64),0, F(64),F(64),0, F(64),0,0});
    lump(6,Words(10));
    lump(7,{65536,0,4,0,-1});
    lump(12,{65536,65538,196610,3});
    lump(13,{0,-1,2,3});
    Words models(32);
    for (size_t i : {0,16}) {
        models[i+3] = models[i+4] = F(64);
        models[i+15] = 1;
    }
    lump(14,models);
    return file;
}

void Reader() {
    auto original = Binary();
    auto offset = [&](int id) { return size_t(original[size_t(1+2*id)]/4); };
    BspGeometry geom;
    auto load = [&](const Words& file) {
        std::ofstream out("scene.bsp",std::ios::binary);
        CHECK(out.write(reinterpret_cast<const char*>(file.data()),std::streamsize(file.size()*4)));
        out.close();
        return LoadBspGeometry("scene.bsp",geom);
    };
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
    reject(0,29);
    reject(3,INT32_MAX);
    reject(4,INT32_MAX);
    reject(3,-1);
    reject(4,19);
    reject(7,original[3]);
    reject(offset(7),1);
    reject(offset(7)+2,65540);
    reject(offset(7)+1,INT32_MAX);
    reject(offset(12),5);
    reject(offset(13),INT32_MIN);
    reject(offset(14)+14,INT32_MAX);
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
    auto flowState = std::make_unique<NavMeshFlowSoA>();
    auto& flow = *flowState;
    InitFlowState(nav,flow);
    RebuildFlowField(nav,flow,&goal,1);
    CHECK(std::isfinite(flow.flowDist[start]));
    bool crossed = false;
    for (int i = 0; i < nav.polyCount && start != goal; ++i) {
        crossed |= nav.polys[start].area == uint8_t(PolyArea::Beam)
                && IsPointInPoly2D(nav,start,400,nav.polys[start].center.y);
        start = flow.nextPoly[start];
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
    BakeConfig cfg;
    cfg.cellSize = 8;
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
    auto flowState = std::make_unique<NavMeshFlowSoA>();
    auto& flow = *flowState;
    InitFlowState(nav,flow);
    RebuildFlowField(nav,flow,&goal,1);
    CHECK(std::isfinite(flow.flowDist[start]));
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
    BakeConfig cfg;
    cfg.cellSize = 48;
    BakeStats stats;
    auto nav = Bake(geom,&stats,cfg);
    CHECK(stats.usedCellSize == 48);
    auto bottom = LocatePoly(nav,{24,72,0},18), top = LocatePoly(nav,{648,72,rise},18);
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
    CHECK(stats.usedCellSize == 16 && stats.walkableSpans == 48);
    auto door = LocatePoly(nav,{88,8,0});
    CHECK(IsPointInPoly2D(nav,door,88,8));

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

void Clearance() {
    BspGeometry geom;
    Floor(geom.worldTriangles,0,0,128,128,0);
    Floor(geom.worldTriangles,0,0,64,128,71,SurfaceKind::Clip);
    Floor(geom.worldTriangles,64,0,128,128,72,SurfaceKind::Clip);
    Floor(geom.worldTriangles,64,0,128,128,8,SurfaceKind::Water);
    auto nav = Bake(geom);
    CHECK(!IsPointInPoly2D(nav,0,32,64));
    CHECK(nav.polys.at(LocatePoly(nav,{96,64,0})).area == uint8_t(PolyArea::Water));
    BakeConfig cfg;
    cfg.cellSize = std::numeric_limits<float>::infinity();
    CHECK(!BakeNavMesh(geom,cfg,nav));
}
} // namespace

int main() {
    Reader();
    Bridge();
    Jumps();
    LadderBoat();
    Clearance();
    Islands();
    Ramp();
    CoarseRamp();
    Doorway();
    LinkPriority();
    Density();
    std::cout << "ALL PASS\n";
}

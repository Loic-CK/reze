#include "bots/brain/demo_recorder.h"
#include "bots/brain/ghost_io.h"
#include "bots/brain/nav_flow.h"
#include "bots/brain/nav_io.h"
#include "bots/brain/trace_capture.h"
#include "bots/brain/traversal_fsm.h"
#include <algorithm>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <filesystem>
#include <fstream>
#include <limits>
#include <memory>
#include <numbers>
#include <random>
using namespace reze::bot_brain;
using reze::Vec3;
#define CHECK(expr) do { if (!(expr)) { \
    std::fprintf(stderr, "line %d failed: %s\n", __LINE__, #expr); std::exit(1); \
} } while (false)
namespace {
bool Near(float x, float y, float tol = 0.001f) { return std::abs(x-y) < tol; }
NavMeshData Grid(int cols, int rows, float w = 100, float h = 100) {
    NavMeshData n;
    n.worldMaxs = {float(cols)*w,float(rows)*h,0};
    for (int y = 0; y < rows; ++y) {
        for (int x = 0; x < cols; ++x) {
            NavPoly p;
            p.center = {(float(x)+0.5f)*w,(float(y)+0.5f)*h,0};
            p.vertCount = 4;
            p.flags = Passable;
            int i = n.polyCount++;
            p.neighbors[0] = y ? uint16_t(i-cols) : kBorderWall;
            p.neighbors[1] = x+1 < cols ? uint16_t(i+1) : kBorderWall;
            p.neighbors[2] = y+1 < rows ? uint16_t(i+cols) : kBorderWall;
            p.neighbors[3] = x ? uint16_t(i-1) : kBorderWall;
            for (int e = 0; e < 4; ++e) {
                p.verts[e] = n.vertCount++;
                p.portalWidth[e] = e%2 ? h : w;
                n.verts.emplace_back(float(x+(e==1 || e==2))*w,float(y+(e>=2))*h,0);
            }
            n.polys.push_back(p);
        }
    }
    BuildSpatialGrid(n);
    return n;
}
void ReachableGoals() {
    auto n = Grid(5,1);
    n.polys[3].flags |= LethalHazard;
    Vec3 spawn = n.polys[0].center;
    uint16_t preferred[]{4,3,1,1}, goals[2]{};
    CHECK(SelectReachableGoals(n,&spawn,1,preferred,4,goals,2) == 1 && goals[0] == 1);
    CHECK(SelectReachableGoals(n,&spawn,1,preferred,2,goals,2) == 1 && goals[0] == 2);
    CHECK(SelectReachableGoals(n,nullptr,0,preferred,4,goals,2) == 2 && goals[0] == 4 && goals[1] == 1);
}
void Codec() {
    auto n = Grid(2,1);
    n.bspChecksum = 0x12345678;
    n.offMeshCount = n.vehicleCount = 1;
    auto& link = n.offMeshLinks.emplace_back();
    link.startPoly = 0;
    link.endPoly = 1;
    link.vehicleIdx = 0;
    auto& v = n.vehicles.emplace_back();
    v.bspModelIndex = 5;
    v.polyCount = 1;
    v.vertCount = 4;
    v.dockWorldPoly = 1;
    v.deckLocalPoly = 0;
    v.polys[0] = n.polys[0];
    v.polys[0].neighbors[1] = kBorderDropoff;
    std::copy_n(n.verts.begin(),4,v.verts.begin());
    NavMeshData parsed;
    std::vector<uint8_t> bytes, again;
    std::string err;
    CHECK(SerializeNavMesh(n,bytes));
    CHECK(bytes[0]=='R' && bytes[3]=='V' && bytes[8]==0x78 && bytes[11]==0x12);
    CHECK(DeserializeNavMesh(bytes.data(),bytes.size(),parsed));
    CHECK(parsed.spatialGrid.entryCount && parsed.vehicles[0].bspModelIndex == 5);
    CHECK(LocatePoly(parsed,{150,50,0}) == 1);
    {
        NavMeshData span;
        span.worldMaxs = {2064,64,0};
        for (int idx = 0; idx < 2; ++idx) {
            const float x0 = idx ? 2000.f : 0.f;
            NavPoly p;
            p.center = {x0+32,32,0};
            p.vertCount = 4;
            p.flags = Passable;
            std::fill_n(p.neighbors,4,kBorderWall);
            for (int e = 0; e < 4; ++e) {
                p.verts[e] = span.vertCount++;
                span.verts.emplace_back(x0+(e==1 || e==2 ? 64.f : 0.f),e>=2 ? 64.f : 0.f,0);
            }
            span.polys.push_back(p);
            ++span.polyCount;
        }
        BuildSpatialGrid(span);
        CHECK(LocatePoly(span,{64+kPlayerRadius-2.f,32,0}) == 0);
        CHECK(LocatePoly(span,{64+kPlayerRadius+2.f,32,0}) == kInvalidPoly);
        CHECK(LocatePoly(span,{32,32,120},96.f) == kInvalidPoly);
    }
    CHECK(SerializeNavMesh(parsed,again) && again == bytes);
    CHECK(!DeserializeNavMesh(nullptr,0,parsed));
    CHECK(!DeserializeNavMesh(bytes.data(),16777217,parsed));
    for (size_t size = 0; size < bytes.size(); ++size)
        CHECK(!DeserializeNavMesh(bytes.data(),size,parsed));
    again.push_back(0);
    CHECK(!DeserializeNavMesh(again.data(),again.size(),parsed));
    auto corrupt = [&](size_t offset, uint8_t value) {
        auto bad = bytes;
        bad.at(offset) = value;
        CHECK(!DeserializeNavMesh(bad.data(),bad.size(),parsed,&err) && !err.empty());
        CHECK(parsed.bspChecksum == n.bspChecksum);
    };
    constexpr size_t poly = 43+8*12, off = poly+2*52, vehicle = off+42;
    for (int i : {13,15,17,18}) corrupt(i,255);
    again = bytes;
    again[45] = 0xc0;
    again[46] = 0x7f; // quiet NaN in vertex 0
    CHECK(!DeserializeNavMesh(again.data(),again.size(),parsed));
    for (auto [offset, value] : std::initializer_list<std::pair<size_t,uint8_t>>{
        {0,0}, {4,2}, {poly,2}, {poly,7}, {poly+20,8}, {poly+22,2}, {poly+27,0xc2}, {poly+7,0xbf},
        {off+24,2}, {off+26,2}, {off+40,1}, {vehicle+4,65}, {vehicle+7,2},
        {vehicle+44,2}, {vehicle+46,1}, {vehicle+48+48+20,4}, {vehicle+48+48+22,1}})
        corrupt(offset,value);
    link.vehicleIdx = -2;
    CHECK(!SerializeNavMesh(n,again));
    link.vehicleIdx = 0;
    namespace fs = std::filesystem;
    auto dir = fs::temp_directory_path()/("reze-brain-"+std::to_string(std::random_device{}()));
    CHECK(fs::create_directory(dir));
    auto file = dir/"test.rezenav";
    CHECK(SaveNavMeshFile(file.string(),n));
    CHECK(LoadNavMeshFile(file.string(),parsed));
    CHECK(SerializeNavMesh(parsed,again) && again == bytes);
    auto symlink = dir/"link.rezenav";
    fs::create_symlink(file,symlink);
    CHECK(!LoadNavMeshFile(symlink.string(),parsed));
    CHECK(!SaveNavMeshFile(symlink.string(),n));
    fs::remove(symlink);
    fs::create_symlink(file,file.string()+".tmp");
    CHECK(!SaveNavMeshFile(file.string(),n));
    fs::remove(file.string()+".tmp");
    CHECK(LoadNavMeshFile(file.string(),parsed));
    fs::resize_file(file,16777217);
    CHECK(!LoadNavMeshFile(file.string(),parsed));
    fs::remove(file);
    fs::remove(dir);
    std::reverse(n.polys[0].verts,n.polys[0].verts+4);
    CHECK(IsPointInPoly2D(n,0,50,50) && !IsPointInPoly2D(n,0,150,50));
    CHECK(LocatePoly(n,{-5,50,0}) == 0 && LocatePoly(n,{-50,50,0}) == kInvalidPoly);
    CHECK(LocatePoly(n,{50,50,100}) == kInvalidPoly);
    for (int i = 4; i < 8; ++i) n.verts[i] = n.verts[i-4]+Vec3(0,0,60);
    n.polys[1].center = {50,50,60};
    BuildSpatialGrid(n);
    CHECK(LocatePoly(n,{50,50,45}) == 1);
}
void Drain(const NavMeshData& n, NavMeshFlowSoA& f) {
    CHECK(UpdateFlowIncremental(n,f,0) == 0);
    int steps = 0;
    while (f.dirtyCount) {
        CHECK(UpdateFlowIncremental(n,f,1) == 1);
        CHECK(++steps < 1000);
    }
    CHECK(UpdateFlowIncremental(n,f) == 0);
}
void Capacity() {
    auto n = Grid(64,64);
    CHECK(n.polyCount == kMaxPolys && n.vertCount == kMaxVerts);
    CHECK(n.spatialGrid.entryCount > 8192 && n.spatialGrid.entryCount <= kSpatialGridMaxEntries);
    n.offMeshCount = kMaxOffMeshLinks;
    n.offMeshLinks.resize(n.offMeshCount);
    for (uint16_t i = 0; i < n.offMeshCount; ++i) {
        auto& link = n.offMeshLinks[i];
        link.startPoly = i;
        link.endPoly = uint16_t(n.polyCount-1-i);
        link.bidirectional = 1;
    }
    std::vector<uint8_t> bytes;
    CHECK(SerializeNavMesh(n,bytes));
    CHECK(DeserializeNavMesh(bytes.data(),bytes.size(),n));
    auto flow = std::make_unique<NavMeshFlowSoA>();
    InitFlowState(n,*flow);
    uint16_t goal = kMaxPolys-1;
    RebuildFlowField(n,*flow,&goal,1);
    CHECK(std::isfinite(flow->flowDist[0]) && flow->nextPoly[0] == goal);
}
void Doors() {
    auto n = Grid(5,1);
    auto fState = std::make_unique<NavMeshFlowSoA>();
    auto& f = *fState;
    n.polys[2].flags = BlockedDoor;
    InitFlowState(n,f);
    uint16_t goal = 4;
    RebuildFlowField(n,f,&goal,1);
    CHECK(Near(f.flowDist[0],1400));
    SetPolyDynamicCost(f,2,70);
    SetPolyDynamicCost(f,2,80);
    CHECK(f.dirtyCount == 1);
    Drain(n,f);
    CHECK(Near(f.flowDist[0],480));
    SetPolyFlags(f,2,Passable);
    SetPolyDynamicCost(f,2,NAN);
    CHECK(UpdateFlowIncremental(n,f,1) == 1 && f.dirtyCount);
    Drain(n,f);
    CHECK(Near(f.flowDist[0],400));
    for (float cost : {200.f, 160.f, 0.f}) {
        SetPolyDynamicCost(f,2,cost);
        Drain(n,f);
        CHECK(Near(f.flowDist[0],400+cost));
    }
    SetPolyFlags(f,2,BlockedDoor);
    Drain(n,f);
    CHECK(Near(f.flowDist[0],1400) && f.nextPoly[2] == 3);
    SetPolyFlags(f,2,Passable|LethalHazard);
    Drain(n,f);
    CHECK(std::isinf(f.flowDist[0]) && f.nextPoly[1] == kInvalidPoly);
    SetPolyFlags(f,2,Passable);
    Drain(n,f);
    CHECK(Near(f.flowDist[0],400));
    n.polys[2].flags = 0;
    n.offMeshCount = 1;
    auto& l = n.offMeshLinks.emplace_back(n.polys[1].center,n.polys[3].center,1,3);
    InitFlowState(n,f);
    RebuildFlowField(n,f,&goal,1);
    CHECK(f.nextPoly[1] == 3 && f.nextLink[1] == 0 && Near(f.flowDist[0],432));
    SetPolyDynamicCost(f,3,20);
    Drain(n,f);
    CHECK(Near(f.flowDist[0],452));
    uint16_t path[5], ids[5];
    CHECK(f.nextLink[0] == kInvalidLink && f.nextLink[1] == 0);
    CHECK(FindPathCrossingPoint(n,f,n.polys[0].center,l.end,Passable,path,5,1.05f,ids) == 3);
    CHECK(ids[0] == kInvalidLink && ids[1] == 0 && ids[2] == kInvalidLink);
    CHECK(AdvanceCorridor(n,path,3,l.start,ids) == 2 && path[0] == 1 && ids[0] == 0 && ids[1] == kInvalidLink);
    CHECK(FindPathCrossingPoint(n,f,l.start,l.end,Passable,path,5) == 2);
    CHECK(!FindPathCrossingPoint(n,f,l.end,l.start,Passable,path,5));
    goal = 0;
    RebuildFlowField(n,f,&goal,1);
    CHECK(std::isinf(f.flowDist[4]));
    l.bidirectional = 1;
    InitFlowState(n,f);
    RebuildFlowField(n,f,&goal,1);
    CHECK(f.nextPoly[3] == 1);
}
void CompareRepairs() {
    auto n = Grid(8,6);
    uint16_t goals[]{7,47,kInvalidPoly};
    auto fState = std::make_unique<NavMeshFlowSoA>();
    auto& f = *fState;
    auto referenceState = std::make_unique<NavMeshFlowSoA>();
    auto& reference = *referenceState;
    InitFlowState(n,f);
    InitFlowState(n,reference);
    RebuildFlowField(n,f,goals,3);
    std::mt19937 rng(37);
    constexpr uint16_t flags[]{Passable,BlockedDoor,0,BlockedBreakable,Passable|LethalHazard};
    for (int round = 0; round < 200; ++round) {
        for (int j = 0; j < 5; ++j) {
            uint16_t p = uint16_t(rng()%n.polyCount);
            SetPolyFlags(f,p,flags[rng()%5]);
            SetPolyDynamicCost(f,p,float(rng()%4)*60);
        }
        Drain(n,f);
        reference.polyFlags = f.polyFlags;
        reference.dynamicCost = f.dynamicCost;
        RebuildFlowField(n,reference,goals,3);
        for (int i = 0; i < n.polyCount; ++i) {
            CHECK(f.flowDist[i] == reference.flowDist[i]);
            if (f.nextPoly[i] != kInvalidPoly)
                CHECK(f.flowDist[f.nextPoly[i]] < f.flowDist[i]);
        }
    }
}
void Congestion() {
    auto n = Grid(3,2);
    auto fState = std::make_unique<NavMeshFlowSoA>();
    auto& f = *fState;
    InitFlowState(n,f);
    uint16_t goal = 2;
    RebuildFlowField(n,f,&goal,1);
    CHECK(f.nextPoly[0] == 1);
    BotAgentView bots[4]{};
    for (auto& bot : bots) bot.polyRef = 1;
    UpdateCongestion(n,f,bots,4);
    Drain(n,f);
    CHECK(Near(f.aggDensity[1],1) && Near(f.congestion[1],250));
    CHECK(f.nextPoly[0] == 3 && Near(f.flowDist[0],400));
    for (auto& bot : bots) bot.vel.x = 250;
    UpdateCongestion(n,f,bots,4,1);
    Drain(n,f);
    CHECK(f.nextPoly[0] == 1 && Near(f.congestion[1],0));
}
void CrossingPath() {
    constexpr int cols = 51;
    auto n = Grid(cols,3,20,40);
    for (int x = 20; x <= 30; ++x) n.polys[cols+x].flags = 0;
    auto fState = std::make_unique<NavMeshFlowSoA>();
    auto& f = *fState;
    InitFlowState(n,f);
    f.astar.generation = UINT32_MAX;
    f.astar.closedGen.fill(1);
    f.astar.openGen.fill(1);
    Vec3 a{10,65,0}, b{1010,65,0};
    uint16_t path[180];
    auto length = [&](Vec3 from, Vec3 to) {
        size_t len = FindPathCrossingPoint(n,f,from,to,Passable,path,180);
        CHECK(len >= cols+2 && path[0] == LocatePoly(n,from) && path[len-1] == LocatePoly(n,to));
        float distance = 0;
        for (size_t i = 1; i < len; ++i) {
            Vec3 l,r;
            float width;
            CHECK(GetSharedPortal(n,path[i-1],path[i],l,r,width));
            Vec3 p = f.astar.entryPoint[path[i]];
            CHECK(Near(l.distTo(p)+p.distTo(r),width));
            CHECK(n.polys[path[i]].flags & Passable);
            distance += from.distTo(p);
            from = p;
        }
        return distance + from.distTo(to);
    };
    float forward = length(a,b), back = length(b,a);
    float optimum = 220+2*std::hypot(390.f,15.f);
    CHECK(forward >= optimum-0.01f && forward < 1.01f*optimum && Near(forward,back,0.01f));
    CHECK(!FindPathCrossingPoint(n,f,a,b,Passable,path,3));
    uint16_t tail[4]{0,1,2};
    CHECK(AdvanceCorridor(n,tail,3,n.polys[1].center) == 2 && tail[0] == 1);
    CHECK(FuseCorridorTail(n,tail,2,4,3) == 3 && tail[2] == 3);
    CHECK(FuseCorridorTail(n,tail,3,4,1) == 1);
}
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
    TraversalState s;
    TraversalStepInput in{.pos={90,75,0}, .dt=.1f, .nextSeq=3};
    auto step = [&] { return StepTraversalFsm(s,in); };
    StartTraversal(s,up,false);
    CHECK(step().wishVelocity.y < 0 && s.phase == Align);
    in.pos = up.start;
    CHECK(step().wishVelocity.x == 250 && s.phase == BuildSpeed);
    in.vel.x = 150;
    CHECK(!step().jump && s.phase == ArmJump);
    auto arm = step();
    CHECK(arm.jump && arm.hasSeq && arm.seq == 3 && arm.crouch && s.armSeq == 3 && s.phase == ConfirmTakeoff);
    in.onGround = false;
    CHECK(!step().jump && s.phase == AirControl);
    in.pos = up.end;
    in.onGround = true;
    CHECK(step().crouch && s.phase == ConfirmSupport);
    CHECK(step().succeeded && !s.active && s.phase == Idle);
    StartTraversal(s,up,true);
    in.pos = up.start;
    CHECK(s.phase == BuildSpeed && step().active && s.phase == ArmJump);
    for (int attempt = 0; attempt <= 3; ++attempt) {
        ++in.nextSeq;
        CHECK(step().seq == in.nextSeq && s.phase == ConfirmTakeoff);
        CHECK(step().jump && step().jump);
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
} // namespace
namespace {
bool ticking = false, visible = true, crouched = false, airborne = false, zombieBehind = false;
float mockMaxSpeed = 250, mockHp = 100.f, beamHeight = 0, mockEntHp = 100.f;
int mockEntSolid = 4, mockMoveType = 3;
Vec3 botOffset{}, botVel{};
int humanUser = 42, warps = 0, logs = 0, traces = 0;
std::array<reze::engine::BotMotorCommand, reze::kMaxPlayers+1> commands;
std::array<reze::engine::BotMotorAck, reze::kMaxPlayers+1> acks;
reze::BspMapData mapData;
}
void* operator new(size_t size) {
    CHECK(!ticking);
    if (void* p = std::malloc(size ? size : 1)) return p;
    throw std::bad_alloc();
}
void* operator new[](size_t size) { return ::operator new(size); }
void operator delete(void* p) noexcept { std::free(p); }
void operator delete[](void* p) noexcept { std::free(p); }
void operator delete(void* p, size_t) noexcept { std::free(p); }
void operator delete[](void* p, size_t) noexcept { std::free(p); }
namespace reze::bsp {
const BspMapData& GetCurrent() { return mapData; }
}
namespace reze::lasers {
size_t CopyActiveSnapshots(ActiveLaserSnapshot* out, size_t capacity) {
    if (!beamHeight || !capacity) return 0;
    out[0] = {{100,0,beamHeight},{100,100,beamHeight},{-200,0,0}};
    return 1;
}
}
namespace reze::engine {
SemiclipMode GetSemiclipMode() { return SemiclipMode::Off; }
void LogInfo(const char*) { ++logs; }
bool IsPlayerConnected(int id) { return id == 1 || id == 2 || id == 32; }
bool IsPlayerAlive(int id) { return IsPlayerConnected(id); }
int GetPlayerUserId(int id) { return id == 2 ? humanUser : id; }
Vec3 GetPlayerViewAngles(int) { return {12,34,0}; }
int GetPlayerMoveType(int) { return 5; }
int GetPlayerButtons(int) { return (1<<1) | (1<<5) | (1<<10); }
Vec3 GetEntityAbsMin(int) { return {140,40,0}; }
Vec3 GetEntityAbsMax(int) { return {160,60,30}; }
double gameTime = 20.1;
double GetGameTime() { return gameTime; }
bool IsPlayerBot(int id) { return id != 2; }
CsTeam GetPlayerTeam(int id) { return zombieBehind && id == 2 ? CsTeam::Terrorist : CsTeam::CT; }
Vec3 GetPlayerOrigin(int id) {
    Vec3 pos{id == 1 || (id == 2 && zombieBehind) ? 50.f : 250.f, 50, crouched ? 18.f : 36.f};
    return id == 1 ? pos + botOffset : pos;
}
Vec3 GetPlayerViewOfs(int) { return {0,0,17}; }
Vec3 GetPlayerVelocity(int id) { return id == 1 ? botVel : Vec3{}; }
int GetPlayerFlags(int) { return (airborne ? 0 : 1 << 9) | (crouched ? 1 << 14 : 0); }
float GetPlayerHealth(int) { return mockHp; }
float GetPlayerMaxHealth(int) { return 100.f; }
float GetPlayerMaxSpeed(int) { return mockMaxSpeed; }
float GetEntityHealth(int) { return mockEntHp; }
int GetEntitySolid(int) { return mockEntSolid; }
int GetEntityMoveType(int) { return mockMoveType; }
std::vector<int> FindEntitiesByClass(const char*) { return {100}; }
std::string GetEntityModel(int) { return "*3"; }
bool SetBotMotorCommand(int id, const BotMotorCommand* cmd) {
    CHECK(!cmd || IsPlayerBot(id));
    if (!cmd) acks[id] = {};
    commands[id] = cmd ? *cmd : BotMotorCommand{};
    return true;
}
void RecordBotMotorAck(int id, const BotMotorAck& ack) { acks[id] = ack; }
bool GetBotMotorAck(int id, BotMotorAck& out) { out = acks[id]; return out.msec != 0; }
void ClearAllBotMotorCommands() { commands.fill({}); acks.fill({}); }
int barrierHit = -1;
TraceLineResult TraceLine(const Vec3& eye, const Vec3& end, int id, bool ignoreMonsters) {
    if (id == 1 || id == 32) {
        CHECK(ignoreMonsters && eye.z == 53);
        TraceLineResult tr;
        tr.hitEnt = barrierHit;
        tr.fraction = barrierHit < 0 ? 1.f : .25f;
        tr.endPos = eye + (end - eye) * tr.fraction;
        return tr;
    }
    CHECK(id == 2);
    ++traces;
    TraceLineResult tr;
    tr.fraction = visible ? 1 : .25f;
    return tr;
}
bool IsHullVacant(const Vec3&, bool, int) { return true; }
void SetPlayerOrigin(int id, const Vec3& pos) {
    CHECK(id == 1 && pos.x == 250 && pos.z == 36);
    ++warps;
}
}
namespace {
void Runtime() {
    namespace fs = std::filesystem;
    auto dir = fs::temp_directory_path()/("reze-host-"+std::to_string(std::random_device{}()));
    CHECK(fs::create_directory(dir));
    auto nav = dir/"addons/reze/nav";
    CHECK(fs::create_directories(nav));
    auto mesh = Grid(3,1);
    auto loadMesh = [&](const std::string& name) {
        CHECK(SaveNavMeshFile((nav/(name+".rezenav")).string(),mesh));
        OnMapStart(dir.string(),name);
    };
    for (const std::string name : {"a..b", "bad name", "bad\\name", ""}) {
        loadMesh(name);
        CHECK(!GetStatus().navLoaded);
    }
    OnMapStart(dir.string(),"missing");
    CHECK(!GetStatus().active && logs == 0);
    loadMesh("ze-1.X");
    CHECK(GetStatus().active && GetStatus().polyCount == 3 && logs == 1);
    auto tick = [](double t) { ticking = true; Tick(t); ticking = false; };
    auto tickAll = [&](double t) {
        for (int bucket = 0; bucket < 8; ++bucket) tick(t + bucket*.001);
    };
    zombieBehind = true;
    CHECK(SetProfile({.1f,4,2,3,1,1.15f,4,0,12,400,.4f,3.5f,5,1}));
    CHECK(!SetProfile({.bailoutMarginSec=-.1f}) && !SetProfile({.cooldownExponent=13}));
    CHECK(!SetProfile({.triggerRadius=399}) && !SetProfile({.steerDangerHorizon=.39f}));
    CHECK(!SetProfile({.laserHorizonSec=4}) && !SetProfile({.stuckDecayPerSec=201}));
    CHECK(!SetProfile({.combatSprintSuppress=-1}));
    tickAll(0);
    CHECK(commands[1].active && commands[1].allowCombatAim); // Same poly as zombie.
    CHECK(commands[32].active && !commands[32].allowCombatAim); // 200 units ahead, profile intact.
    auto aimAfterStall = [&](float decay) {
        OnRoundStart();
        CHECK(SetProfile({.stuckDecayPerSec=decay,.combatSprintSuppress=.2f}));
        // Bot 1 stalls on the zombie's route. Only slow decay keeps the gap above 848.
        for (int i = 0; i <= 20; ++i) tickAll(i*.125);
        CHECK(commands[32].active);
        return commands[32].allowCombatAim;
    };
    CHECK(!aimAfterStall(5) && aimAfterStall(200));
    zombieBehind = false;
    CHECK(SetProfile({}));
    OnRoundStart(); tick(10);
    CHECK(commands[1].active && commands[1].wishVelocity.x > 240 && commands[1].allowCombatAim);
    CHECK(std::abs(commands[1].expiresAt - 10.15) < .001 && !commands[32].active);
    for (int i = 1; i < 8; ++i) tick(10+i*.001);
    CHECK(commands[32].active && GetStatus().controlledBots == 2 && GetStatus().controlledMask == 0x80000001u);
    OnPlayerDisconnect(32);
    CHECK(!commands[32].active && GetStatus().controlledBots == 1 && GetStatus().controlledMask == 1);
    SetHold(true); tick(11);
    CHECK(!GetStatus().active && !commands[1].active && GetStatus().controlledBots == 0 && !GetStatus().controlledMask);
    SetHold(false); SetEnabled(false); tick(12);
    CHECK(!commands[1].active && !GetStatus().enabled && GetStatus().navLoaded);
    SetEnabled(true);
    CHECK(StartTrace(42) && GetTraceStatus().active);
    OnEntityUse(99, "open");
    reze::engine::gameTime += .05;
    OnEntityUse(98, "open");
    reze::engine::gameTime = 20.1;
    SetTestOverrides(true, true);
    beamHeight = 52; crouched = true;
    tick(13);
    CHECK(commands[1].crouch && !commands[1].allowCombatAim);
    SetTestOverrides(false, false);
    beamHeight = 0; crouched = false;
    tick(0);
    std::string tracePath;
    uint64_t written = 0; CHECK(StopTrace(&tracePath, &written) && written >= 4);
    std::ifstream trace(tracePath, std::ios::binary);
    BotTraceFileHeader header{};
    BotEventRecord64 trigger{};
    CHECK(trace.read(reinterpret_cast<char*>(&header), sizeof(header)) && header.navHash == 0x3d9856ddu && // Grid(3,1)
          trace.read(reinterpret_cast<char*>(&trigger), sizeof(trigger)) && trigger.entityOrLinkId == 99 &&
          trigger.eventType == static_cast<uint8_t>(TraceEventType::StageTriggerFired));
    CHECK(trigger.tick == 0 && trace.read(reinterpret_cast<char*>(&trigger), sizeof(trigger)) &&
          trigger.entityOrLinkId == 98 && trigger.tick == 50);
    CHECK(!commands[1].crouch && commands[1].expiresAt < .16);
    for (int i = 1; i <= 8400; ++i) {
        tick(i*.001);
        if (i == 500) CHECK(commands[1].jump && commands[1].crouch && commands[1].wishVelocity.y > 240);
        if (i == 1150) CHECK(commands[1].wishVelocity.y < -240);
        if (i == 4200) {
            CHECK(traces && !warps && commands[1].jump && commands[1].crouch);
            visible = false;
        }
    }
    CHECK(warps == 1);
    auto& entity = mapData.entities.emplace_back();
    entity.bspIndex = 5;
    entity.model = "*3";
    entity.classname = "func_breakable";
    auto& barrier = mapData.causal.breakables.emplace_back();
    barrier.bspIndex = 5;
    barrier.health = 100;
    barrier.centroid = {150,50,36};
    OnRoundStartPre();
    CHECK(!commands[1].active && GetStatus().objectCount == 1);
    tick(14);
    CHECK(!commands[1].fire && commands[1].hasAimPos && !commands[1].allowCombatAim); // empty air
    reze::engine::barrierHit = 0; tickAll(14.1);
    CHECK(!commands[1].fire && commands[1].hasAimPos && !commands[1].allowCombatAim); // wall
    reze::engine::barrierHit = 100; tickAll(14.2);
    CHECK(commands[1].fire);
    mockEntSolid = 0; tickAll(14.35);
    CHECK(!commands[1].fire); // live poll cleared non-solid breakable
    mockEntSolid = 4; mockEntHp = 0; OnRoundStart(); tickAll(14.5);
    CHECK(!commands[1].fire); // live poll cleared 0-hp breakable
    mockEntHp = 100; reze::engine::barrierHit = -1; OnRoundStart(); tick(15);
    CHECK(!commands[1].fire);
    reze::engine::barrierHit = 100; tickAll(15.05);
    CHECK(commands[1].fire);
    OnEntityBreakableDamage(100, 25); OnEntityBreakableKilled(100);
    for (int i = 1; i <= 8; ++i) tick(15.05+i*.001);
    CHECK(!commands[1].fire);
    reze::engine::barrierHit = -1;
    mapData.causal = {};
    entity.classname = "func_button";
    auto& door = mapData.causal.doors.emplace_back();
    door.centroid = {150,50,0};
    auto& button = door.activators.emplace_back();
    button.totalDelaySec = 2;
    button.activatorBspIndex = entity.bspIndex;
    button.activatorTargetname = "open";
    button.activatorPos = {50,75,36};
    button.method = reze::BspActivationMethod::Touch;
    OnRoundStart(); tick(15.5);
    CHECK(commands[1].wishVelocity.y > 240 && !commands[1].use && !commands[1].fire);
    OnEntityTouch(99, "OPEN"); tickAll(15.56);
    CHECK(commands[1].wishVelocity.y > 240);
    OnEntityTouch(100, "OPEN"); tickAll(15.62);
    CHECK(commands[1].wishVelocity.y < 240);
    button.method = reze::BspActivationMethod::Shoot; reze::engine::barrierHit = 100;
    OnRoundStart(); tick(15.75);
    CHECK(commands[1].hasAimPos && commands[1].fire);
    beamHeight = 24; tickAll(15.9);
    CHECK(!commands[1].fire && !commands[1].hasAimPos); // Imminent beam preempts shooting.
    reze::engine::barrierHit = -1; beamHeight = 0; button.method = reze::BspActivationMethod::Use;
    button.activatorPos = {150,50,36}; OnRoundStart(); tick(15.93);
    CHECK(commands[1].hasAimPos && !commands[1].use);
    button.activatorPos = {122,50,36}; OnRoundStart(); tick(15.96);
    CHECK(commands[1].use);
    button.activatorPos = {50,75,36};
    OnRoundStart(); CHECK(StartRecording()); tick(16);
    CHECK(GetStatus().zoneCount == 1 && commands[1].use && commands[1].hasAimPos);
    CHECK(SetProfile({.combatSprintSuppress=1}));
    OnEntityUse(99, "open");
    for (int i = 1; i <= 8; ++i) tick(16+i*.001);
    CHECK(!commands[1].use);
    tickAll(16.25);
    CHECK(commands[1].active && !commands[1].use && commands[1].allowCombatAim); // DefendChoke
    mockHp = 1; tickAll(16.5);
    CHECK(commands[1].active && !commands[1].allowCombatAim); // Low HP ends the hold early.
    mockHp = 100; tickAll(18.25);
    CHECK(commands[1].active && !commands[1].allowCombatAim); // RetreatFlow after release
    std::string path; DemoRecording demo;
    tickAll(18.5);
    CHECK(StopRecording(true,&path) && LoadDemoFile(path,demo) && demo.events.size() == 2);
    CHECK(demo.events[1].type == uint8_t(DemoEventType::DoorUnblocked) && demo.events[1].polyRef == 1);
    CHECK(SetProfile({}));
    mapData = {};
    GhostGraphData ghost; ghost.nodeCount = 2;
    ghost.nodes[0].polyRef = 0; ghost.nodes[1].polyRef = 1;
    ghost.nodes[0].edgeCount = 1; ghost.edgeCount = ghost.edges[0].toNode = 1;
    ghost.edges[0].actionProbQ8[uint8_t(ActionPrimitive::CrouchJump)] = 200;
    ghost.bspChecksum = 5;
    auto ghostPath = (nav/"ze-1.X.rezeghost").string();
    CHECK(SaveGhostFile(ghostPath,ghost)); OnMapStart(dir.string(),"ze-1.X");
    CHECK(!GetStatus().ghostLoaded);
    ghost.bspChecksum = 0;
    CHECK(SaveGhostFile(ghostPath,ghost)); OnMapStart(dir.string(),"ze-1.X");
    CHECK(GetStatus().ghostLoaded && GetStatus().ghostNodes == 2);
    OnRoundStart();
    CHECK(StartRecording() && !StartRecording());
    demo_recorder::RecordEvent(19.9,DemoEventType::EntityUse,1,0,{},"early");
    tick(20);
    CHECK(commands[1].jump && GetStatus().recording);
    airborne = true;
    for (int i = 1; i <= 8; ++i) tick(20+i*.001);
    CHECK(commands[1].crouch && !commands[1].jump);
    airborne = false;
    ++humanUser;
    tick(20.05);
    CHECK(GetStatus().recordedSamples == 1);
    --humanUser;
    tick(20.1);
    OnEntityUse(77,"open");
    OnEntityBreakableKilled(99);
    uint32_t count;
    CHECK(StopRecording(true,&path,&count) && count == 2);
    CHECK(LoadDemoFile(path,demo) && demo.samples.size() == 2 && demo.events.size() == 3);
    const auto& first = demo.samples.front();
    CHECK(first.polyRef == 2 && first.feetPos.z == 0 && first.yawDeg == 34 && first.pitchDeg == 12);
    CHECK(first.flags == (FlagOnGround|FlagOnLadder) && first.buttons == (BtnJump|BtnUse|BtnRight));
    CHECK(demo.events[1].polyRef == 1 && std::string(demo.events[1].targetname) == "open");
    CHECK(demo.events[2].entityId == 99 && demo.events[2].type == uint8_t(DemoEventType::BreakableKilled));
    CHECK(StartRecording(2));
    ticking = true;
    for (int i = 0; i <= kMaxDemoSamples; ++i) demo_recorder::Sample(i*.05,nullptr);
    for (int i = 0; i <= kMaxDemoEvents; ++i)
        demo_recorder::RecordEvent(1200,DemoEventType::EntityUse,i,0,{},"x");
    ticking = false;
    CHECK(StopRecording(true,&path,&count) && count == kMaxDemoSamples);
    CHECK(LoadDemoFile(path,demo) && Near(demo.samples.front().timeSec,.05f));
    CHECK(demo.events.size() == kMaxDemoEvents && demo.events.front().entityId == 1);
    fs::rename(dir/"addons/reze/demos",dir/"saved"); fs::create_directory_symlink(dir/"saved",dir/"addons/reze/demos");
    CHECK(StartRecording()); tick(21); CHECK(!StopRecording(true,&path) && path.empty() && !GetStatus().recording);
    CHECK(StartRecording() && StopRecording(false));
    CHECK(!SetProfile({.commitBonus=NAN}) && !SetProfile({.vehicleBias=4.1f}));
    CHECK(!SetProfile({.triggerBias=0}) && SetProfile({.defendBias=.1f,.congestionWeight=4}));
    CHECK(StartRecording()); CHECK(StartTrace(7) && GetTraceStatus().active);
    OnMapEnd(); CHECK(!GetStatus().recording && !StopRecording(false) && !GetTraceStatus().active);
    mesh.polys[0].neighbors[1] = mesh.polys[1].neighbors[3] = kBorderDropoff;
    mesh.offMeshCount = 1;
    auto& link = mesh.offMeshLinks.emplace_back(mesh.polys[0].center,mesh.polys[1].center,0,1);
    link.type = uint8_t(OffMeshType::CrouchJump);
    loadMesh("jump"); tickAll(17);
    CHECK(!commands[1].jump && commands[1].wishVelocity.x > 240);
    for (int i = 1; i <= 5; ++i) tickAll(17+i*.1);
    CHECK(commands[1].jump && commands[1].seq == 1 && commands[1].crouch);
    reze::engine::RecordBotMotorAck(1,{.lastSeq=1,.msec=8,.onGround=false,.timestamp=17.5});
    tickAll(17.51);
    CHECK(commands[1].crouch && !commands[1].jump);
    OnMapEnd();
    CHECK(!GetStatus().navLoaded && !commands[1].active && !GetStatus().controlledMask);
    auto setBankHeight = [&](float z) {
        mesh.worldMins.z = std::min(z,0.f);
        mesh.worldMaxs.z = std::max(z,0.f);
        for (int i : {1,2}) {
            mesh.polys[i].center.z = z;
            for (int e = 0; e < 4; ++e) mesh.verts[mesh.polys[i].verts[e]].z = z;
        }
    };
    airborne = false;
    link.start = {100,50,0};
    link.end.z = -512;
    link.type = uint8_t(OffMeshType::Jump);
    mesh.polys[1].area = uint8_t(PolyArea::Water);
    setBankHeight(-512); loadMesh("cliff"); tickAll(22);
    CHECK(!commands[1].jump && commands[1].wishVelocity.x > 240); // 50 units from the drop.
    botOffset.x = 28; botVel.x = 200; tickAll(22.1); tickAll(22.11); botVel = {};
    CHECK(commands[1].jump && commands[1].wishVelocity.x > 240);
    airborne = true; botOffset.z = -300;
    for (int i = 1; i <= 13; ++i) tickAll(22.11+i*.1);
    CHECK(commands[1].active && Near(commands[1].wishVelocity.x, ComputeAirControlWishVelocity({78,50,-300},{},link.end,250).x));
    for (int i = 14; i <= 24; ++i) tickAll(22.11+i*.1);
    CHECK(!commands[1].active); OnMapEnd();
    mesh = Grid(3,1); mesh.polys[0].area = uint8_t(PolyArea::Water);
    setBankHeight(16); botOffset = {}; loadMesh("swim"); tickAll(25);
    CHECK(commands[1].active && commands[1].jump); OnMapEnd();
    mesh.polys[0].neighbors[1] = mesh.polys[1].neighbors[3] = kBorderWall;
    setBankHeight(208); mesh.offMeshCount = 1; mesh.offMeshLinks.push_back({{84,50,192},{116,50,208},0,1});
    loadMesh("bank"); tickAll(26); CHECK(commands[1].jump && commands[1].wishVelocity.x > 240);
    botOffset.z = 120; tickAll(26.5); CHECK(commands[1].jump && commands[1].wishVelocity.x > 240); OnMapEnd();
    mesh = Grid(3,1); mesh.polys[1].flags |= CrouchOnly; loadMesh("vent");
    botOffset = {}; airborne = false; tickAll(27); CHECK(commands[1].active && commands[1].crouch);
    crouched = true; botOffset.x = 100; tickAll(27.1); CHECK(commands[1].active && commands[1].crouch);
    botOffset.x = 170; tickAll(27.2); CHECK(commands[1].active && !commands[1].crouch); OnMapEnd();
    mesh = Grid(3,1); loadMesh("osc"); botOffset = {}; botVel = {0,30,0}; airborne = crouched = visible = false;
    tickAll(28.0); CHECK(commands[1].active && !commands[1].jump && commands[1].wishVelocity.x > 240);
    for (int step = 1; step <= 10; ++step) {
        botOffset.x = (step % 2) ? 4.f : -4.f; botVel = {0,(step % 2) ? 30.f : -30.f,0}; tickAll(28.0 + step * .05);
    }
    CHECK(commands[1].active && commands[1].jump && commands[1].crouch && std::abs(commands[1].wishVelocity.y) > 240);
    botOffset = botVel = {}; OnMapEnd();
    // Reverse traversal of a bidirectional deep-water dive link to a low bank exits cleanly.
    mesh = Grid(3,1); mesh.polys[0].neighbors[1] = mesh.polys[1].neighbors[3] = kBorderDropoff;
    mesh.polys[0].area = uint8_t(PolyArea::Water); mesh.polys[0].center.z = -64;
    for (int e = 0; e < 4; ++e) mesh.verts[mesh.polys[0].verts[e]].z = -64;
    mesh.worldMins.z = -64; mesh.offMeshCount = 1;
    mesh.offMeshLinks.push_back({.start={116,50,0}, .end={84,50,-64}, .startPoly=1, .endPoly=0, .bidirectional=1});
    loadMesh("diverev"); botOffset = {20,0,-2}; airborne = true;
    reze::engine::RecordBotMotorAck(1,{.msec=8,.waterLevel=2,.timestamp=28.99});
    tickAll(29.0); tickAll(29.01); CHECK(commands[1].active && commands[1].jump && commands[1].wishVelocity.x > 240); OnMapEnd();
    // Steady crouched movement inside a CrouchOnly tunnel must not falsely trigger unstuck.
    mesh = Grid(3,1); mesh.polys[0].flags |= CrouchOnly;
    loadMesh("crouchmove");
    botOffset = {}; botVel = {70,0,0}; airborne = false; crouched = true;
    for (int step = 0; step <= 8; ++step) {
        botOffset.x = step * 4.2f; // 70 u/s * 0.06s = 4.2u/step (< 32u after 0.42s, > progressThresh).
        tickAll(30.0 + step * .06);
        CHECK(commands[1].active && commands[1].crouch && !commands[1].jump && commands[1].wishVelocity.x > 240);
    }
    botOffset = botVel = {}; crouched = false; OnMapEnd();
    // Bots on a large room polygon stay standing until close to a CrouchOnly portal.
    mesh = Grid(3,1,200,100); mesh.polys[1].flags |= CrouchOnly;
    loadMesh("farvent");
    botOffset = {}; airborne = crouched = false;
    tickAll(31.0); CHECK(commands[1].active && !commands[1].crouch); // 150u from portal at x=200.
    botOffset.x = 100; tickAll(31.1); CHECK(commands[1].active && commands[1].crouch); // 50u from portal.
    botOffset = {0,0,180}; botVel.z = -150; airborne = true;
    tickAll(31.2); CHECK(commands[1].active);
    airborne = false; tickAll(31.3); CHECK(!commands[1].active);
    botVel = {}; OnMapEnd();
    // Tiny, fully masked room. A teleport beyond the walls gives a non-holding goal.
    mesh = Grid(3,1,48,48);
    mesh.polys[0].neighbors[1] = kBorderWall;
    mesh.offMeshCount = 1;
    mesh.offMeshLinks.push_back({.start={24,24,0},.end={120,24,0},.startPoly=0,.endPoly=2,.type=uint8_t(OffMeshType::Teleport)});
    loadMesh("blocked");
    botOffset = {-26,-26,0};
    tickAll(32); CHECK(commands[1].active && commands[1].wishVelocity.lengthSq() > 0 && !commands[1].jump);
    tickAll(32.41); const Vec3 rec0 = commands[1].wishVelocity;
    CHECK(commands[1].jump && commands[1].crouch && rec0.length2D() > 240);
    tickAll(33.02); CHECK(commands[1].wishVelocity.dot(rec0) < 0);
    // Frozen bot (maxSpeed = 1) must not accumulate stuckSec or jump in place.
    botOffset = {}; mockMaxSpeed = 1;
    tickAll(34); tickAll(34.5); CHECK(!commands[1].jump && !commands[1].crouch);
    mockMaxSpeed = 250; OnMapEnd();
    // From poly 1 the flow goes east through a blocked door. IAUS chooses safe poly 0.
    mesh = Grid(4,1); mesh.polys[2].flags |= BlockedDoor;
    botOffset.x = 100; loadMesh("retreat"); tickAll(35);
    CHECK(commands[1].active && commands[1].wishVelocity.x < -240);
    botOffset = {}; OnMapEnd();
    mapData = {}; mapData.causal.vehicles.emplace_back().boardingOrigin = {70,50,0};
    mesh = Grid(3,1); loadMesh("board"); tickAll(36);
    CHECK(commands[1].active && commands[1].wishVelocity.lengthSq() == 0);
    mapData = {}; OnMapEnd();
    mesh = Grid(3,1);
    mesh.polys[0].neighbors[1] = mesh.polys[1].neighbors[3] = kBorderWall;
    mesh.polys[1].center.z = mesh.polys[2].center.z = 160;
    for (int i : {1,2}) for (int e = 0; e < 4; ++e) mesh.verts[mesh.polys[i].verts[e]].z = 160;
    mesh.worldMaxs.z = 160; mesh.offMeshCount = 1;
    mesh.offMeshLinks.push_back({.start={80,50,0},.end={120,50,160},.startPoly=0,.endPoly=2,.type=uint8_t(OffMeshType::Ladder)});
    loadMesh("ladder");
    botOffset = {20,0,0}; botVel = {0,0,120}; airborne = false; mockMoveType = 5;
    tickAll(37.0); tickAll(37.5);
    CHECK(commands[1].active && commands[1].hasAimPos && !commands[1].allowCombatAim &&
          commands[1].aimPos.z > 64.f && !commands[1].jump && !commands[1].crouch);
    botVel = {}; reze::engine::barrierHit = 2; mockEntHp = 60;
    tickAll(37.55); tickAll(37.85); CHECK(!commands[1].fire);
    reze::engine::barrierHit = 55; tickAll(38.1);
    CHECK(commands[1].fire && commands[1].hasAimPos && Near(commands[1].aimPos.z, 77.f) && !commands[1].jump);
    reze::engine::barrierHit = -1; mockEntHp = 100.f;
    botOffset = {70,0,160}; botVel = {}; mockMoveType = 3;
    tickAll(38.2); CHECK(commands[1].active && !commands[1].hasAimPos && !commands[1].jump && !commands[1].crouch);
    botOffset = {}; OnMapEnd();
    // Forward blocking breakable: stuck >= 0.45s fires at it and suppresses panic jump.
    mesh = Grid(3,1); loadMesh("fwdbreak");
    botOffset = {20,0,0}; botVel = {}; reze::engine::barrierHit = 60; mockEntHp = 30;
    tickAll(38.3); tickAll(38.8);
    CHECK(commands[1].fire && commands[1].hasAimPos && !commands[1].jump);
    reze::engine::barrierHit = -1; mockEntHp = 100.f; botOffset = {}; OnMapEnd();
    // Standing jump runup toward a CrouchOnly landing poly must not pre-crouch on the ground.
    mesh = Grid(3,1); mesh.polys[1].flags |= CrouchOnly;
    mesh.offMeshCount = 1;
    mesh.offMeshLinks.push_back({.start={95,50,0},.end={120,50,0},.startPoly=0,.endPoly=1,.type=uint8_t(OffMeshType::Jump)});
    loadMesh("standjump"); botOffset = {30,0,0}; botVel = {180,0,0}; airborne = crouched = false;
    tickAll(39.0); CHECK(commands[1].active && !commands[1].crouch);
    botOffset = botVel = {}; OnMapEnd();
    TraversalState ws{.phase=TraversalPhase::AirControl,.startPoly=0,.endPoly=1,.start={0,0,-20},.end={64,0,0},.active=true,.inWaterExit=true};
    auto wo = StepTraversalFsm(ws,{.pos={32,0,-10},.vel={200,0,0},.onGround=false,.inWater=true,.maxSpeed=250,.dt=.02f});
    CHECK(wo.active && Near(wo.wishVelocity.x,250,.1f) && wo.jump && wo.crouch);
    fs::remove_all(dir);
}
} // namespace
int main() {
    TraceBatch batch{}; TraceAssignment so; so.Assign(0,0);
    batch.SoInteract(10000,{},so,10,false,300.f,true); CHECK(!so.soEmittedTimeout && so.soAssignTime == 10);
    so.Assign(0,0); for (int t = 0; t <= 8; t += 4) { batch.SoInteract(t*1000,{},so,t,false,300.f-10.f*t); CHECK(!so.soEmittedTimeout); }
    batch.SoInteract(15000,{},so,15,false,220.f); CHECK(so.soEmittedTimeout);
    Traversal(); Landing(); Runtime(); ReachableGoals(); Codec(); Capacity();
    Doors(); CompareRepairs(); Congestion(); CrossingPath(); Peak(); Context(); Funnel(); Jump(); Vehicle(); Lasers();
    std::puts("ALL PASS");
}

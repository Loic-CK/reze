#include "bots/brain/steering.h"
#include "bots/brain/iaus.h"
#include "bots/brain/influence.h"
#include "bots/brain/smart_objects.h"
#include "bots/brain/nav_flow.h"
#include "bots/brain/nav_io.h"

#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <limits>

using namespace reze;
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

constexpr float nanValue = std::numeric_limits<float>::quiet_NaN();
constexpr float infinity = std::numeric_limits<float>::infinity();

void Curves() {
    CHECK(Near(EvaluateCurve({CurveType::Linear,2,1,.2f,.1f},.4f),.5f));
    CHECK(Near(EvaluateCurve({CurveType::Polynomial,-1,6,0,1},.5f),.984375f));
    CHECK(Near(EvaluateCurve({CurveType::Logistic,10,1,.3f},.3f),.5f));
    CHECK(Near(EvaluateCurve({CurveType::Logit,.5f,1},.25f),.5f*std::log(3.f)));
    CHECK(EvaluateCurve({CurveType::Logit,1,0},.2f) == 0);
    for (auto type : {CurveType::Linear,CurveType::Polynomial,CurveType::Logistic,CurveType::Logit}) {
        CHECK(EvaluateCurve({type},nanValue) == 0);
        CHECK(EvaluateCurve({type},infinity) == 0);
        CHECK(EvaluateCurve({type,infinity},.5f) == 0);
    }
    float good[]{.8f,.8f,.8f,.8f};
    float bad[]{.9f,.9f,.9f,.1f};
    CHECK(CombineConsiderations(nullptr,4) == 0 && CombineConsiderations(good,0) == 0);
    CHECK(CombineConsiderations(good,4) > .8f*.8f*.8f*.8f);
    CHECK(CombineConsiderations(bad,4) < .5f*std::pow(.0729f,.25f));
    for (float veto : {0.f,-1.f,infinity,nanValue}) {
        bad[2] = veto;
        CHECK(CombineConsiderations(bad,4) == 0);
    }
    CHECK(Near(ComputeRetreatMargin(5,1,500),2));
    CHECK(Near(ComputeRetreatMargin(2,3,500),-1));
    CHECK(ComputeRetreatMargin(3,1,nanValue) == 0);
}

BspCausalGraph Scene(const NavMeshData& n) {
    BspCausalGraph graph;
    auto& d = graph.doors.emplace_back();
    d.bspIndex = 42;
    d.centroid = n.polys[2].center;
    d.activators.emplace_back().method = BspActivationMethod::Trigger;
    auto& a = d.activators.emplace_back();
    a.activatorBspIndex = 10;
    a.activatorTargetname = "Switch";
    a.activatorPos = n.polys[1].center;
    a.totalDelaySec = 5;
    auto& b = graph.breakables.emplace_back();
    b.bspIndex = 11;
    b.centroid = n.polys[3].center;
    b.health = 500;
    b.targetname.assign(128,'b');
    auto& v = graph.vehicles.emplace_back();
    v.bspIndex = 12;
    v.boardingOrigin = n.polys[4].center;
    return graph;
}

void BreakableShapes() {
    auto n = Grid(6,1);
    NavMeshFlowSoA f;
    InitFlowState(n,f);
    SmartObjectRegistry r;
    BspCausalGraph graph;
    const Vec3 sizes[] = {{172,172,4}, {2,110,54}, {48,48,48}};
    for (int i = 0; i < 3; ++i) {
        auto& b = graph.breakables.emplace_back();
        b.bspIndex = 10 + i;
        b.health = 100;
        b.centroid = n.polys[i].center;
        b.mins = b.centroid - sizes[i] * .5f;
        b.maxs = b.mins + sizes[i];
    }
    // Overhead non-blocking breakable (mins.z = floorZ + 84, maxs.z = floorZ + 112).
    auto& overhead = graph.breakables.emplace_back();
    overhead.bspIndex = 13;
    overhead.health = 100;
    const float floorZ3 = n.polys[3].center.z;
    overhead.mins = {n.polys[3].center.x - 24.f, n.polys[3].center.y - 24.f, floorZ3 + 84.f};
    overhead.maxs = {n.polys[3].center.x + 24.f, n.polys[3].center.y + 24.f, floorZ3 + 112.f};
    overhead.centroid = (overhead.mins + overhead.maxs) * .5f;
    // Standing-height barricade (mins.z = floorZ + 20, maxs.z = floorZ + 74).
    auto& barricade = graph.breakables.emplace_back();
    barricade.bspIndex = 14;
    barricade.health = 100;
    const float floorZ4 = n.polys[4].center.z;
    barricade.mins = {n.polys[4].center.x - 24.f, n.polys[4].center.y - 24.f, floorZ4 + 20.f};
    barricade.maxs = {n.polys[4].center.x + 24.f, n.polys[4].center.y + 24.f, floorZ4 + 74.f};
    barricade.centroid = (barricade.mins + barricade.maxs) * .5f;
    SynthesizeSmartObjects(graph,n,f,r);
    CHECK(r.objectCount == 3 && !(f.polyFlags[0] & BlockedBreakable) && !(f.polyFlags[3] & BlockedBreakable));
    CHECK(r.objects[0].activityTag == ShootBarrier && r.objects[0].linkedPoly == 1);
    CHECK(r.objects[1].activityTag == ShootBarrier && r.objects[1].linkedPoly == 2);
    CHECK(r.objects[2].activityTag == ShootBarrier && r.objects[2].linkedPoly == 4);
    CHECK(f.polyFlags[4] & BlockedBreakable);
}

void Objects() {
    auto n = Grid(6,1);
    auto& dock = n.vehicles.emplace_back();
    dock.bspModelIndex = 12;
    dock.dockWorldPoly = 5;
    n.vehicleCount = 1;
    auto graph = Scene(n);
    NavMeshFlowSoA f;
    InitFlowState(n,f);
    uint16_t goal = 5;
    RebuildFlowField(n,f,&goal,1);
    SmartObjectRegistry r;
    SynthesizeSmartObjects(graph,n,f,r);
    auto& z = r.zones[0];
    CHECK(r.objectCount == 4 && r.zoneCount == 1 && !z.active && !z.released);
    CHECK(z.flowMin == f.flowDist[2] && z.flowMax == z.flowMin + 600);
    CHECK((f.polyFlags[2]&BlockedDoor) && Near(f.dynamicCost[2],1350));
    CHECK((f.polyFlags[3]&BlockedBreakable) && Near(f.dynamicCost[3],500));
    auto& a = r.objects[0];
    CHECK(a.activityTag == PressTrigger && (a.flags&RequiresUse) && a.slotOwner[0] == -1);
    CHECK(r.objects[1].activityTag == DefendChoke && r.objects[1].linkedPoly == 1);
    CHECK(r.objects[2].activityTag == ShootBarrier && std::strlen(r.objects[2].targetname) == 63);
    CHECK(r.objects[3].activityTag == BoardVehicle && (r.objects[3].flags&VehicleBoardingOpen));
    CHECK(r.objects[3].linkedPoly == 5 && r.objects[3].vehicleIdx == 0);
    CHECK(r.objects[2].slotPoly[0] == 3 && r.objects[2].slotPoly[1] == 4);
    CHECK(r.objects[3].slotPoly[0] == 5 && r.objects[3].slotPos[0].distTo(graph.vehicles[0].boardingOrigin) == 0);
    CHECK(r.objects[3].slotPos[1].distTo(r.objects[3].slotPos[0]) > 1);
    CHECK(ClaimSlot(r,-1,1,1) < 0 && ClaimSlot(r,0,-1,1) < 0 && ClaimSlot(r,0,1,nanValue) < 0);
    CHECK(ClaimSlot(r,0,1,.3f) == 0 && a.claimedMask == 1 && !a.occupiedMask);
    CHECK(ClaimSlot(r,0,1,.5f) == 0 && a.slotScore[0] == .5f);
    CHECK(ClaimSlot(r,0,2,.56f) < 0 && ClaimSlot(r,0,2,1,false) < 0);
    a.flags |= Locked;
    CHECK(ClaimSlot(r,0,2,1) < 0);
    a.flags ^= Locked;
    CHECK(ClaimSlot(r,0,2,.6f) == 0 && a.slotOwner[0] == 2);
    CHECK(!OccupySlot(r,0,1) && OccupySlot(r,0,2) && a.occupiedMask == 1);
    CHECK(ClaimSlot(r,0,3,1) < 0);
    CHECK(ClaimSlot(r,1,2,1) == 0 && a.slotOwner[0] == 2);
    ReleaseBotSlots(r,2);
    CHECK(!a.claimedMask && !a.occupiedMask && a.slotOwner[0] == -1 && !r.objects[1].claimedMask);
    OnTriggerActivated(r,f,-1,"");
    CHECK(!z.active);
    OnTriggerActivated(r,f,-1,"sWITCH");
    CHECK(z.active && (a.flags&Completed) && ClaimSlot(r,0,1,1) < 0);
    CHECK(ClaimSlot(r,1,4,1) == 0 && OccupySlot(r,1,4) && ClaimSlot(r,1,5,1) == 1);
    TickSmartZones(r,f,3);
    OnTriggerActivated(r,f,10,"");
    TickSmartZones(r,f,nanValue);
    CHECK(z.syncTimeRemainingSec == 2 && (f.polyFlags[2]&BlockedDoor));
    CHECK(r.objects[1].holdRemainingSec == 2 && r.objects[1].claimedMask == 3);
    TickSmartZones(r,f,2);
    CHECK(z.released && !z.active && !(f.polyFlags[2]&BlockedDoor) && !f.dynamicCost[2]);
    CHECK(!r.objects[1].claimedMask && !r.objects[1].occupiedMask && (r.objects[1].flags&Completed));
    OnBreakableDamaged(r,f,11,125);
    OnBreakableDamaged(r,f,11,infinity);
    CHECK(r.objects[2].health == 125 && Near(f.dynamicCost[3],125));
    OnBreakableKilled(r,f,11);
    CHECK(!(f.polyFlags[3]&BlockedBreakable) && !f.dynamicCost[3] && (r.objects[2].flags&Completed));
    graph.doors[0].activators[1].totalDelaySec = 0;
    SynthesizeSmartObjects(graph,n,f,r);
    OnTriggerActivated(r,f,10,"");
    CHECK(z.released && !(f.polyFlags[2]&BlockedDoor));
    auto& link = graph.doors[0].activators[1];
    link.totalDelaySec = 2;
    link.method = BspActivationMethod::Shoot;
    link.activatorBspIndex = 11;
    link.activatorPos = graph.breakables[0].centroid;
    graph.breakables[0].maxs = graph.breakables[0].mins + Vec3{172,172,4};
    SynthesizeSmartObjects(graph,n,f,r);
    CHECK(r.objectCount == 3 && a.activityTag == ShootBarrier && a.health == 500);
    OnBreakableDamaged(r,f,11,45);
    CHECK(Near(f.dynamicCost[3],45) && f.dynamicCost[2] > 45);
    OnBreakableKilled(r,f,11);
    CHECK(z.active && !(f.polyFlags[3]&BlockedBreakable) && (f.polyFlags[2]&BlockedDoor));
    TickSmartZones(r,f,2);
    CHECK(z.released && !(f.polyFlags[2]&BlockedDoor));
    graph.doors.resize(40,graph.doors[0]);
    graph.vehicles.resize(80,graph.vehicles[0]);
    SynthesizeSmartObjects(graph,n,f,r);
    CHECK(r.zoneCount == kMaxSmartZones && r.objectCount == kMaxSmartObjects);
}

void DoorBaseAndVehicleModel() {
    auto n = Grid(6,1);
    auto graph = Scene(n);
    graph.breakables.clear();
    auto& d = graph.doors[0];
    d.centroid.z = 400;
    d.mins = {210,10,0};
    d.maxs = {290,90,800};
    d.activators[1].activatorPos.z = 220;
    CHECK(LocatePoly(n,d.centroid,256) == kInvalidPoly);
    auto& v = graph.vehicles[0];
    v.bspIndex = 131;
    v.model = "*39";
    n.vehicleCount = 2;
    n.vehicles.resize(2);
    n.vehicles[0].bspModelIndex = 131;
    n.vehicles[0].dockWorldPoly = 3;
    n.vehicles[1].bspModelIndex = 39;
    n.vehicles[1].dockWorldPoly = 5;
    NavMeshFlowSoA f;
    SmartObjectRegistry r;
    auto synthesize = [&] {
        InitFlowState(n,f);
        SynthesizeSmartObjects(graph,n,f,r);
        CHECK(r.zoneCount == 1 && r.zones[0].doorPoly == 2 && (f.polyFlags[2]&BlockedDoor));
        CHECK(r.objects[0].activityTag == PressTrigger && r.objects[0].linkedPoly == 1);
        CHECK(r.objects[2].activityTag == BoardVehicle);
    };
    synthesize();
    CHECK(r.objects[2].vehicleIdx == 1 && r.objects[2].linkedPoly == 5);
    d.centroid.x = -100; // Only the center of the base bounds is on the mesh.
    for (const char* model : {"*39extra", "*99999999999999999999", "*"}) {
        v.model = model;
        synthesize();
        CHECK(r.objects[2].vehicleIdx == 0);
    }
    v.model = "*40";
    n.vehicles[1].dockWorldPos = v.boardingOrigin + Vec3{64,0,0};
    synthesize();
    CHECK(r.objects[2].vehicleIdx == 1);
    n.vehicles[1].dockWorldPos.x += 1;
    synthesize();
    CHECK(r.objects[2].vehicleIdx == -1 && r.objects[2].linkedPoly == 4);
}

void BarrierAndVehicleSlots() {
    auto n = Grid(6,1);
    auto graph = Scene(n);
    NavMeshFlowSoA f;
    InitFlowState(n,f);
    SmartObjectRegistry r;
    NavInfluenceSoA inf;
    SynthesizeSmartObjects(graph,n,f,r);
    r.objects[0].entityId = -1;
    BotTacticalContext bots[2]{};
    BotDecisionState states[2]{};
    for (int i = 0; i < 2; ++i) {
        bots[i].id = i;
        bots[i].polyRef = 3;
        bots[i].pos = n.polys[3].center;
    }
    auto checkSlots = [&](BotActionId action, int anchor) {
        RunSlotAuction(n,f,inf,r,bots,2,0,states);
        for (int i = 0; i < 2; ++i) {
            CHECK(states[i].activeAction == action && states[i].assignedSlot == i);
            CHECK(states[i].goalPoly == anchor + i);
            CHECK(states[i].goalPos.distTo(n.polys[anchor+i].center) == 0);
        }
    };
    checkSlots(BotActionId::ShootBarrier,3);
    OnBreakableKilled(r,f,11);
    checkSlots(BotActionId::BoardVehicle,4);
}

void Defenders() {
    using A = BotActionId;
    auto n = Grid(6,2);
    NavMeshFlowSoA f;
    InitFlowState(n,f);
    uint16_t goal = 5;
    RebuildFlowField(n,f,&goal,1);
    auto graph = Scene(n);
    graph.breakables.clear();
    graph.vehicles.clear();
    SmartObjectRegistry r;
    NavInfluenceSoA inf;
    // Keep the hold on the first row and test preference over earlier out-of-zone neighbors.
    f.flowDist[7] = f.flowDist[8] = f.flowDist[2] + 700;
    SynthesizeSmartObjects(graph,n,f,r);
    OnTriggerActivated(r,f,10,"");
    const auto& hold = r.objects[1];
    // Slot 0 avoids the PressTrigger lever at poly 1 (< 72u), picking safe neighbor 0, then 7, then radial slot on 0.
    CHECK(hold.slotPoly[0] == 0 && hold.slotPoly[1] == 7 && hold.slotPoly[2] == 0);
    BotTacticalContext bots[8]{};
    BotDecisionState states[8]{};
    for (int i = 0; i < 8; ++i) {
        bots[i].id = i;
        bots[i].polyRef = 0;
        bots[i].pos = n.polys[0].center;
        bots[i].flowDist = f.flowDist[0];
    }
    auto checkSpread = [&](bool relocated) {
        RunSlotAuction(n,f,inf,r,bots,8,0,states);
        CHECK(hold.claimedMask == 0xff);
        for (int i = 0; i < 8; ++i) {
            const auto& s = states[i];
            CHECK(s.activeAction == A::DefendChoke && s.assignedSlot == i);
            CHECK(s.goalPoly == (relocated ? 6 : hold.slotPoly[i]));
            if (!relocated) CHECK(s.goalPos.distTo(hold.slotPos[i]) == 0);
            CHECK(IsPointInPoly2D(n,s.goalPoly,s.goalPos.x,s.goalPos.y));
            for (int j = 0; j < i; ++j) CHECK(s.goalPos.distTo(states[j].goalPos) > 1);
        }
    };
    checkSpread(false);
    inf.holdDesirability[6] = 1;
    checkSpread(true);
    const float healthyDefend = states[0].actionScore;
    const float healthyRetreat = states[0].runnerUpScore;
    CHECK(states[0].runnerUpAction == A::RetreatFlow);
    bots[0].healthFrac = .175f;
    RunSlotAuction(n,f,inf,r,bots,1,2,states);
    CHECK(states[0].activeAction == A::RetreatFlow && states[0].actionScore > healthyRetreat);
    CHECK(states[0].runnerUpAction == A::DefendChoke && Near(states[0].runnerUpScore,.5f*healthyDefend));
}

float BackoffRemaining(const BotDecisionState& state, int idx) {
    for (int k = 0; k < BotDecisionState::kMaxIgnoredObjects; ++k)
        if (state.ignoredObjectIdx[k] == idx) return state.ignoredObjectTimerSec[k];
    return 0.f;
}

void TriggerCommitment() {
    using A = BotActionId;
    auto n = Grid(6,1);
    NavMeshFlowSoA f;
    InitFlowState(n,f);
    uint16_t goal = 5;
    RebuildFlowField(n,f,&goal,1);
    SmartObjectRegistry r;
    NavInfluenceSoA inf;
    auto graph = Scene(n);
    graph.vehicles.clear();
    SynthesizeSmartObjects(graph,n,f,r);
    auto& button = r.objects[0];
    auto& barrier = r.objects[2];
    barrier.linkedPoly = 1; // Keep barrier on the bot's side of the locked door at poly 2.
    BotTacticalContext bot{.id=1,.pos=n.polys[0].center,.polyRef=0,.flowDist=f.flowDist[0]};
    BotDecisionState state;
    auto run = [&](float dt) { RunSlotAuction(n,f,inf,r,&bot,1,dt,&state); };
    button.entityId = barrier.entityId = -1;
    run(0);
    CHECK(state.activeAction == A::RetreatFlow && !button.claimedMask && !barrier.claimedMask);
    button.entityId = 10;
    run(0);
    CHECK(state.activeAction == A::PressTrigger);
    const float inlineScore = state.actionScore;
    button.pos = bot.pos + Vec3{0,100,0};
    run(0);
    CHECK(state.activeAction == A::PressTrigger && state.actionScore < inlineScore);
    button.pos = n.polys[1].center;
    barrier.entityId = 11;
    barrier.pos = bot.pos; // Slightly better raw score than the committed trigger.
    run(1);
    CHECK(state.activeAction == A::PressTrigger && state.hysteresisActive);
    CHECK(state.runnerUpAction == A::ShootBarrier && state.runnerUpScore > state.actionScore);
    barrier.pos = button.pos; // At two seconds a tie still favors the current action.
    run(1);
    CHECK(state.activeAction == A::PressTrigger && !state.hysteresisActive);
    CHECK(Near(state.runnerUpScore,state.actionScore));
    barrier.pos = bot.pos;
    run(0);
    CHECK(state.activeAction == A::ShootBarrier && !state.hysteresisActive);
    CHECK(state.runnerUpAction == A::PressTrigger && Near(state.runnerUpScore,inlineScore));
    button.entityId = -1;
    run(7.75f);
    CHECK(state.activeAction == A::ShootBarrier && Near(state.commitTimerSec,7.75f));
    run(.25f);
    CHECK(state.activeAction == A::RetreatFlow && !barrier.claimedMask);
    CHECK(BackoffRemaining(state,2) == 12.f);
    CHECK(state.cooldown[static_cast<size_t>(A::ShootBarrier)] > 0);
    run(11.75f);
    CHECK(state.activeAction == A::RetreatFlow && Near(BackoffRemaining(state,2),.25f));
    run(.25f);
    CHECK(state.activeAction == A::ShootBarrier && BackoffRemaining(state,2) == 0.f);
    button.entityId = 10;
    barrier.entityId = -1;
    run(0);
    CHECK(state.activeAction == A::PressTrigger && state.commitTimerSec == 0);
    run(7.75f);
    CHECK(state.activeAction == A::PressTrigger && Near(state.commitTimerSec,7.75f));
    run(.25f);
    CHECK(state.activeAction == A::RetreatFlow && !button.claimedMask && !state.hysteresisActive);
    CHECK(state.cooldown[static_cast<size_t>(A::PressTrigger)] > 0 && state.commitTimerSec == 0);
    run(0);
    CHECK(state.activeAction == A::RetreatFlow);
    run(.5f);
    CHECK(state.activeAction == A::RetreatFlow && Near(BackoffRemaining(state,0),11.5f));
    bot.pos = button.pos - Vec3{1000,0,0};
    run(11.5f);
    CHECK(state.activeAction == A::PressTrigger && Near(state.objectBestDist,1000));
    for (int step = 0; step < 10; ++step) {
        bot.pos = bot.pos + Vec3{80,0,0};
        run(1);
        CHECK(state.activeAction == A::PressTrigger && state.objectStallSec == 0.f);
    }
    CHECK(Near(state.objectBestDist,200));
    run(7.75f);
    CHECK(state.activeAction == A::PressTrigger);
    barrier.entityId = 11;
    barrier.pos = bot.pos;
    run(.25f);
    CHECK(state.activeAction == A::ShootBarrier && BackoffRemaining(state,0) == 12.f);
    run(8);
    CHECK(state.activeAction == A::RetreatFlow && BackoffRemaining(state,2) == 12.f);
    CHECK(BackoffRemaining(state,0) == 4.f);
    run(3.75f);
    CHECK(state.activeAction == A::RetreatFlow && BackoffRemaining(state,0) == .25f);
    run(.25f);
    CHECK(state.activeAction == A::PressTrigger && BackoffRemaining(state,2) == 8.f);

    // Freeze-time stall suppression for PressTrigger and ShootBarrier.
    state = {};
    ReleaseBotSlots(r,1);
    bot.pos = n.polys[0].center;
    bot.isFrozen = true;
    barrier.entityId = -1;
    button.entityId = 10;
    run(0);
    CHECK(state.activeAction == A::PressTrigger);
    run(10);
    CHECK(state.activeAction == A::PressTrigger && state.objectStallSec == 0.f);
    bot.isFrozen = false;
    run(8);
    CHECK(state.activeAction == A::RetreatFlow && BackoffRemaining(state,0) == 12.f);

    state = {};
    ReleaseBotSlots(r,1);
    bot.isFrozen = true;
    button.entityId = -1;
    barrier.entityId = 11;
    run(0);
    CHECK(state.activeAction == A::ShootBarrier);
    run(10);
    CHECK(state.activeAction == A::ShootBarrier && state.objectStallSec == 0.f);
    bot.isFrozen = false;
    run(8);
    CHECK(state.activeAction == A::RetreatFlow && BackoffRemaining(state,2) == 12.f);
}

void Influence() {
    auto n = Grid(5,2);
    NavMeshFlowSoA f;
    InitFlowState(n,f);
    NavInfluenceSoA inf;
    n.polys[1].portalWidth[1] = 48;
    BuildStaticInfluence(n,inf);
    CHECK(Near(inf.chokeIndex[0],.64f) && Near(inf.chokeIndex[1],1));
    BotAgentView bots[]{{1,{}, {},0,2},{2,{}, {},4,1}};
    inf.gen = UINT32_MAX;
    UpdateInfluenceMaps(n,f,bots,2,2,inf);
    CHECK(inf.zombieThreat[0] == 1 && Near(inf.zombieThreat[2],1-4.f/81));
    CHECK(inf.allyDensity[4] == 1 && Near(inf.allyDensity[3],1-100.f/576));
    CHECK(inf.allyDensity[1] == 0 && inf.lineOfFire[4] > .6f);
    n.polys[1].neighbors[1] = n.polys[2].neighbors[3] = kBorderWall;
    UpdateInfluenceMaps(n,f,bots,2,2,inf);
    CHECK(inf.lineOfFire[4] == 0 && inf.lineOfFire[1] > .9f);
    CHECK(Near(inf.zombieThreat[2],1-16.f/81));
    f.flowDist[0] = 50;
    f.flowDist[1] = 150;
    inf.holdAffinity[1] = 1;
    ComputeHoldDesirability(n,f,100,150,inf);
    CHECK(inf.holdDesirability[0] == 0);
    CHECK(Near(inf.holdDesirability[1],.35f*inf.lineOfFire[1]+.5f-.35f*inf.zombieThreat[1]));
    ComputeHoldDesirability(n,f,nanValue,200,inf);
    CHECK(inf.holdDesirability[1] == 0);
}

void DangerHorizon() {
    auto n = Grid(1,1,600,600);
    BotAgentView other{2,{432,300,0},{},0,2}; // Contact in one second.
    float interest[kSteeringSectors], danger[kSteeringSectors];
    SteeringOutput out;
    auto ahead = [&](float horizon) {
        CHECK(EvaluateContextSteering(n,0,{300,300,0},{100,0,0},{1,0,0},false,&other,1,1,
                                      interest,danger,out,true,false,horizon));
        return danger[0];
    };
    CHECK(ahead(.5f) == 0 && Near(ahead(2),.5f));
    CHECK(Near(ahead(nanValue),1.f/3) && Near(ahead(0),1.f/3));
}

void Auction() {
    using A = BotActionId;
    auto n = Grid(6,2);
    NavMeshFlowSoA f;
    InitFlowState(n,f);
    uint16_t goal = 5;
    RebuildFlowField(n,f,&goal,1);
    SmartObjectRegistry r;
    NavInfluenceSoA inf;
    auto graph = Scene(n);
    graph.breakables.clear();
    graph.vehicles.clear();
    SynthesizeSmartObjects(graph,n,f,r);
    BotTacticalContext bots[3]{};
    BotDecisionState s[3]{};
    for (int i = 0; i < 3; ++i) {
        bots[i].id = i;
        bots[i].polyRef = 0;
        bots[i].pos = n.polys[0].center;
        bots[i].flowDist = f.flowDist[0];
    }
    auto run = [&](size_t count, float dt = .01f) { RunSlotAuction(n,f,inf,r,bots,count,dt,s); };
    auto tuned = [&](IausProfile profile) { RunSlotAuction(n,f,inf,r,bots,1,.01f,s,&profile); };
    const Vec3 triggerPos = r.objects[0].pos;
    r.objects[0].pos = bots[0].pos + Vec3{3500,0,0};
    run(1);
    CHECK(s[0].activeAction == A::RetreatFlow && s[0].zeroConsId == 0);
    tuned({.triggerBias=2});
    CHECK(s[0].activeAction == A::RetreatFlow);
    tuned({.triggerBias=2,.triggerRadius=4000});
    CHECK(s[0].activeAction == A::PressTrigger);
    ReleaseBotSlots(r,0);
    s[0] = {};
    r.objects[0].pos = triggerPos;
    s[0].cooldown[static_cast<size_t>(A::PressTrigger)] = .5f;
    run(1,0);
    CHECK(s[0].activeAction == A::RetreatFlow && s[0].zeroConsId == 3);
    run(1,.24f);
    CHECK(s[0].activeAction == A::RetreatFlow);
    tuned({.cooldownExponent=1});
    CHECK(s[0].activeAction == A::PressTrigger);
    ReleaseBotSlots(r,0);
    s[0] = {};
    tuned({});
    const float triggerScore = s[0].actionScore;
    tuned({.triggerBias=2});
    CHECK(Near(s[0].actionScore,2*triggerScore));
    tuned({.retreatBias=4,.triggerBias=.1f});
    CHECK(s[0].activeAction == A::RetreatFlow);
    s[0] = {};
    run(2);
    CHECK(s[0].activeAction == A::PressTrigger && s[1].activeAction == A::RetreatFlow);
    bots[0].pos.x = -700;
    run(2);
    CHECK(s[0].assignedSlot == -1 && s[1].assignedSlot == 0 && r.objects[0].slotOwner[0] == 1);
    bots[0].pos = n.polys[0].center;
    OnTriggerActivated(r,f,10,"");
    inf.holdDesirability[6] = .7f;
    run(2);
    for (int i = 0; i < 2; ++i)
        CHECK(s[i].activeAction == A::DefendChoke && s[i].goalPoly == 6);
    CHECK(r.objects[1].claimedMask == 3);
    const float defendScore = s[0].actionScore;
    tuned({.defendBias=2});
    CHECK(Near(s[0].actionScore,2*defendScore));
    bots[0].nearestZombieFlowDelta = kDefaultRunSpeed;
    tuned({});
    CHECK(s[0].activeAction == A::DefendChoke);
    tuned({.bailoutMarginSec=2});
    CHECK(s[0].activeAction == A::RetreatFlow);
    bots[0].nearestZombieFlowDelta = 5;
    run(2);
    CHECK(s[0].activeAction == A::RetreatFlow && s[1].activeAction == A::DefendChoke);
    bots[0].nearestZombieFlowDelta = -1;
    run(2);
    CHECK(s[0].zeroConsId == 1);
    bots[0].nearestZombieFlowDelta = 10000;
    run(2,.6f);
    CHECK(s[0].activeAction == A::DefendChoke);
    TickSmartZones(r,f,4.5f);
    run(2);
    CHECK(s[0].activeAction == A::RetreatFlow && s[1].activeAction == A::RetreatFlow);
    CHECK(!r.objects[1].claimedMask);

    graph = Scene(n);
    graph.breakables.clear();
    SynthesizeSmartObjects(graph,n,f,r);
    s[0] = {};
    auto& button = r.objects[0];
    auto& vehicle = r.objects[2];
    run(1);
    CHECK(s[0].activeAction == A::PressTrigger);
    vehicle.pos = bots[0].pos;
    s[0].cooldown[static_cast<size_t>(A::BoardVehicle)] = .5f;
    run(1,0);
    CHECK(s[0].activeAction == A::PressTrigger && s[0].zeroConsId == 0);
    run(1,.5f);
    CHECK(s[0].activeAction == A::PressTrigger);
    CHECK(s[0].hysteresisActive && s[0].runnerUpAction == A::BoardVehicle && Near(s[0].runnerUpScore,1));
    tuned({.commitBonus=.1f});
    CHECK(!s[0].hysteresisActive && s[0].runnerUpAction == A::PressTrigger);
    CHECK(s[0].activeAction == A::BoardVehicle);
    tuned({.vehicleBias=2});
    CHECK(Near(s[0].actionScore,2));
    s[0] = {};
    ReleaseBotSlots(r,0);
    button.pos.x += 650;
    run(1);
    CHECK(s[0].activeAction == A::BoardVehicle && !button.claimedMask && vehicle.claimedMask);
    bots[0].nearestLaserThreat = .81f;
    run(1);
    CHECK(s[0].activeAction == A::RetreatFlow && s[0].goalPoly == 1 && !vehicle.claimedMask);
    bots[0].nearestLaserThreat = 0;
    graph.doors.clear();
    graph.vehicles.clear();
    graph.breakables = Scene(n).breakables;
    SynthesizeSmartObjects(graph,n,f,r);
    run(1);
    CHECK(s[0].activeAction == A::ShootBarrier);
    const float barrierScore = s[0].actionScore;
    tuned({.barrierBias=2});
    CHECK(Near(s[0].actionScore,2*barrierScore));
    OnBreakableDamaged(r,f,11,0);
    CHECK(!r.objects[0].claimedMask && !f.dynamicCost[3]);

    bots[0].isZombie = true;
    bots[1].polyRef = 4;
    bots[1].flowDist = 300;
    bots[2].polyRef = 3;
    bots[2].flowDist = 100;
    bots[2].pos = n.polys[3].center;
    run(3);
    CHECK(s[0].activeAction == A::ChaseOrFlank && s[0].goalPoly == 3);
    f.congestion[1] = 500;
    run(3);
    CHECK(s[0].goalPoly == 6 && s[0].goalPos.y == n.polys[6].center.y);
    bots[0].polyRef = 1;
    f.congestion[2] = 500;
    f.congestion[7] = 50;
    run(3);
    CHECK(s[0].goalPoly == 7);
    IausProfile avoid{.congestionWeight=4};
    RunSlotAuction(n,f,inf,r,bots,3,.01f,s,&avoid);
    CHECK(s[0].goalPoly == 0);
    bots[0].pos.x = nanValue;
    run(3,infinity);
    CHECK(FinitePosition(s[0].goalPos) && std::isfinite(s[0].commitTimerSec));
}

void DrawbridgeSpanBlocking() {
    auto n = Grid(6, 1, 100.f, 100.f);
    NavMeshFlowSoA f;
    InitFlowState(n, f);
    uint16_t goal = 5;
    RebuildFlowField(n, f, &goal, 1);

    BspCausalGraph graph;
    auto& d = graph.doors.emplace_back();
    d.bspIndex = 77;
    d.targetname = "drawbridge";
    d.centroid = n.polys[1].center;
    d.mins = {100.f, 0.f, -6.f};
    d.maxs = {200.f, 100.f, 340.f};
    d.openDurationSec = 18.f;
    d.hasOpenSpan = true;
    d.openMins = {150.f, 0.f, -10.f};
    d.openMaxs = {490.f, 100.f, 10.f};
    auto& a = d.activators.emplace_back();
    a.activatorBspIndex = 78;
    a.activatorTargetname = "lever";
    a.activatorPos = n.polys[0].center;
    a.method = BspActivationMethod::Use;
    a.totalDelaySec = 0.f;

    SmartObjectRegistry r;
    SynthesizeSmartObjects(graph, n, f, r);
    CHECK(r.zoneCount == 1);
    const auto& z = r.zones[0];
    CHECK(z.doorPoly == 1);
    // Span covers polys 2, 3, 4 (centers at x=250, 350, 450); lever poly 0 is never blocked.
    CHECK(!(f.polyFlags[0] & BlockedDoor));
    CHECK(f.polyFlags[1] & BlockedDoor);
    CHECK(f.polyFlags[2] & BlockedDoor);
    CHECK(f.polyFlags[3] & BlockedDoor);
    CHECK(f.polyFlags[4] & BlockedDoor);
    CHECK(z.blockedPolyCount == 3);
    // DefendChoke must avoid open-air span neighbor 2 and fall back to solid lever poly 0.
    CHECK(r.objects[z.defendObjectIdx].linkedPoly == 0);

    // Activating the lever + firing the target door keeps the zone active for openDurationSec (18s).
    OnTriggerActivated(r, f, 78, "lever");
    OnTriggerActivated(r, f, -1, "drawbridge");
    CHECK(z.active && !z.released);
    CHECK(Near(z.syncTimeRemainingSec, 18.f));
    CHECK((f.polyFlags[1] & BlockedDoor) && (f.polyFlags[2] & BlockedDoor) &&
          (f.polyFlags[3] & BlockedDoor) && (f.polyFlags[4] & BlockedDoor));

    TickSmartZones(r, f, 10.f);
    CHECK(z.active && !z.released);
    CHECK((f.polyFlags[2] & BlockedDoor) && (f.polyFlags[3] & BlockedDoor) && (f.polyFlags[4] & BlockedDoor));

    TickSmartZones(r, f, 8.f);
    CHECK(z.released && !z.active);
    CHECK(!(f.polyFlags[1] & BlockedDoor) && !(f.polyFlags[2] & BlockedDoor) &&
          !(f.polyFlags[3] & BlockedDoor) && !(f.polyFlags[4] & BlockedDoor));
}

void BarrierBehindLockedDoorIgnored() {
    using A = BotActionId;
    auto n = Grid(6, 1, 100.f, 100.f);
    NavMeshFlowSoA f;
    InitFlowState(n, f);
    uint16_t goal = 5;
    RebuildFlowField(n, f, &goal, 1);

    BspCausalGraph graph;
    auto& d = graph.doors.emplace_back();
    d.bspIndex = 77;
    d.targetname = "drawbridge";
    d.centroid = n.polys[1].center;
    d.mins = {100.f, 0.f, -6.f};
    d.maxs = {200.f, 100.f, 340.f};
    d.openDurationSec = 10.f;
    d.hasOpenSpan = true;
    d.openMins = {150.f, 0.f, -10.f};
    d.openMaxs = {390.f, 100.f, 10.f};
    auto& a = d.activators.emplace_back();
    a.activatorBspIndex = 78;
    a.activatorTargetname = "lever";
    a.activatorPos = n.polys[0].center;
    a.method = BspActivationMethod::Use;
    a.totalDelaySec = 0.f;
    auto& b = graph.breakables.emplace_back();
    b.bspIndex = 79;
    b.health = 100.f;
    b.centroid = n.polys[4].center;
    b.mins = {426.f, 26.f, 0.f};
    b.maxs = {474.f, 74.f, 48.f};

    SmartObjectRegistry r;
    NavInfluenceSoA inf;
    SynthesizeSmartObjects(graph, n, f, r);
    CHECK(r.zoneCount == 1);
    int barrierIdx = -1;
    for (int i = 0; i < r.objectCount; ++i) {
        if (r.objects[i].activityTag == ShootBarrier) barrierIdx = i;
        else if (r.objects[i].activityTag == PressTrigger) r.objects[i].entityId = -1;
    }
    CHECK(barrierIdx >= 0);
    r.objects[barrierIdx].entityId = 79;

    BotTacticalContext bot{};
    bot.id = 1;
    bot.polyRef = 0;
    bot.pos = n.polys[0].center;
    bot.flowDist = f.flowDist[0];
    BotDecisionState state{};

    RunSlotAuction(n, f, inf, r, &bot, 1, 0.f, &state);
    CHECK(state.activeAction != A::ShootBarrier);
    CHECK(state.activeAction == A::RetreatFlow);

    OnTriggerActivated(r, f, 78, "lever");
    OnTriggerActivated(r, f, -1, "drawbridge");
    TickSmartZones(r, f, 10.f);
    CHECK(r.zones[0].released);

    RunSlotAuction(n, f, inf, r, &bot, 1, 0.f, &state);
    CHECK(state.activeAction == A::ShootBarrier);
}

void LiveDoorFlowGatesDownstreamBarrierAndAnchorsHold() {
    using A = BotActionId;
    auto n = Grid(6, 1, 100.f, 100.f);
    NavMeshFlowSoA f;
    InitFlowState(n, f);
    uint16_t goal = 5;
    RebuildFlowField(n, f, &goal, 1);

    BspCausalGraph graph;
    auto& d = graph.doors.emplace_back();
    d.bspIndex = 80;
    d.targetname = "gate";
    d.centroid = n.polys[2].center;
    d.mins = {200.f, 0.f, 0.f};
    d.maxs = {300.f, 100.f, 100.f};
    auto& a = d.activators.emplace_back();
    a.activatorBspIndex = 81;
    a.activatorTargetname = "switch";
    a.activatorPos = n.polys[1].center;
    a.method = BspActivationMethod::Use;
    a.totalDelaySec = 10.f;
    auto& b = graph.breakables.emplace_back();
    b.bspIndex = 82;
    b.health = 100.f;
    b.centroid = n.polys[4].center;
    b.mins = {426.f, 26.f, 0.f};
    b.maxs = {474.f, 74.f, 48.f};

    SmartObjectRegistry r;
    NavInfluenceSoA inf;
    SynthesizeSmartObjects(graph, n, f, r);
    CHECK(r.zoneCount == 1);
    auto& z = r.zones[0];
    CHECK(z.doorPoly == 2);

    int barrierIdx = -1;
    for (int i = 0; i < r.objectCount; ++i) {
        if (r.objects[i].activityTag == ShootBarrier) barrierIdx = i;
        else if (r.objects[i].activityTag == PressTrigger) r.objects[i].entityId = -1;
    }
    CHECK(barrierIdx >= 0);
    r.objects[barrierIdx].entityId = 82;
    CHECK(r.objects[barrierIdx].linkedPoly == 4);
    CHECK(!(f.polyFlags[4] & BlockedDoor));

    // Simulate stale z.flowMin/z.flowMax recorded before RebuildFlowField raised live doorPoly flow.
    z.flowMin = 15000.f;
    z.flowMax = 15600.f;
    f.flowDist[0] = 32000.f;
    f.flowDist[1] = 15300.f; // Inside stale [15000, 15600] band.
    f.flowDist[2] = 22000.f; // Live doorFlow.
    f.flowDist[3] = 22300.f; // Inside live [22000, 22600] band.
    f.flowDist[4] = 17000.f; // Downstream ShootBarrier between stale z.flowMin and live doorFlow.
    f.flowDist[5] = 0.f;
    inf.holdDesirability[1] = 0.99f;
    inf.holdDesirability[3] = 0.80f;

    BotTacticalContext bot{};
    bot.id = 1;
    bot.polyRef = 0;
    bot.pos = n.polys[0].center;
    bot.flowDist = 32000.f;
    bot.nearestZombieFlowDelta = 10000.f;
    BotDecisionState state{};

    // Unreleased zone gates downstream barrier using live doorFlow (22000), not stale z.flowMin (15000).
    RunSlotAuction(n, f, inf, r, &bot, 1, 0.f, &state);
    CHECK(state.activeAction != A::ShootBarrier);
    CHECK(state.activeAction == A::RetreatFlow);

    // Active unreleased zone anchors DefendChoke to live band [22000, 22600] (poly 3), not stale [15000, 15600] (poly 1).
    z.active = true;
    z.released = false;
    z.syncTimeRemainingSec = 10.f;
    r.objects[z.defendObjectIdx].holdRemainingSec = 10.f;
    RunSlotAuction(n, f, inf, r, &bot, 1, 0.f, &state);
    CHECK(state.activeAction == A::DefendChoke);
    CHECK(state.goalPoly == 3);

    // Once released, the downstream barrier is no longer gated.
    z.active = false;
    z.released = true;
    RunSlotAuction(n, f, inf, r, &bot, 1, 0.f, &state);
    CHECK(state.activeAction == A::ShootBarrier);
}

void DoorUseResyncsActiveZoneAndLockedSpanQuery() {
    auto n = Grid(6, 2, 100.f, 100.f);
    NavMeshFlowSoA f;
    InitFlowState(n, f);
    uint16_t goal = 5;
    RebuildFlowField(n, f, &goal, 1);

    BspCausalGraph graph;
    auto& d = graph.doors.emplace_back();
    d.bspIndex = 90;
    d.targetname = "wrota";
    d.centroid = n.polys[1].center;
    d.mins = {100.f, 0.f, -6.f};
    d.maxs = {200.f, 100.f, 340.f};
    d.openDurationSec = 18.f;
    d.hasOpenSpan = true;
    d.openMins = {150.f, 0.f, -10.f};
    d.openMaxs = {490.f, 100.f, 10.f};
    auto& a = d.activators.emplace_back();
    a.activatorBspIndex = 91;
    a.activatorTargetname = "lever";
    a.activatorPos = n.polys[0].center;
    a.method = BspActivationMethod::Use;
    a.totalDelaySec = 2.5f;

    SmartObjectRegistry r;
    SynthesizeSmartObjects(graph, n, f, r);
    CHECK(r.zoneCount == 1);
    auto& z = r.zones[0];
    CHECK(z.blockedPolyCount > 0);
    const uint16_t spanPoly = z.blockedPolys[0];
    CHECK(IsLockedZoneSpan(r, spanPoly));
    // DefendChoke slot 0 must avoid < 72u of the PressTrigger activator when a safe neighbor exists.
    CHECK(r.objects[z.defendObjectIdx].slotPos[0].distTo(a.activatorPos) >= 72.f);

    OnTriggerActivated(r, f, -1, "wrota");
    CHECK(!z.active);

    OnTriggerActivated(r, f, -1, "lever");
    CHECK(z.active && !z.doorTriggered && std::abs(z.syncTimeRemainingSec - 20.5f) < 0.01f);

    // PlanHolds (via RunSlotAuction) picks a lower-desirability poly >= 72u from the PressTrigger.
    NavInfluenceSoA inf;
    inf.holdDesirability[0] = 0.99f;
    inf.holdDesirability[6] = 0.50f;
    BotTacticalContext bot{};
    bot.id = 1;
    bot.polyRef = 6;
    bot.pos = n.polys[6].center;
    bot.flowDist = f.flowDist[6];
    BotDecisionState state{};
    RunSlotAuction(n, f, inf, r, &bot, 1, 0.f, &state);
    CHECK(state.activeAction == BotActionId::DefendChoke);
    CHECK(n.polys[state.goalPoly].center.distTo(a.activatorPos) >= 72.f);

    for (int i = 0; i < 20; ++i) TickSmartZones(r, f, 1.0f);
    TickSmartZones(r, f, 0.5f);
    CHECK(!z.released && z.doorWaitGraceSec > 0.f);

    OnTriggerActivated(r, f, -1, "wrota");
    CHECK(z.doorTriggered && std::abs(z.syncTimeRemainingSec - 18.0f) < 0.01f);
    CHECK(std::abs(r.objects[z.defendObjectIdx].holdRemainingSec - 18.0f) < 0.01f);

    TickSmartZones(r, f, 18.1f);
    CHECK(z.released && !IsLockedZoneSpan(r, spanPoly));

    // Fresh activation where "wrota" never fires: 6s grace + 2x re-arm, then 3rd releases.
    auto& trig = r.objects[z.primaryObjectIdx];
    trig.flags = static_cast<uint16_t>((trig.flags & ~Completed) | Active);
    r.objects[z.defendObjectIdx].flags = static_cast<uint16_t>((r.objects[z.defendObjectIdx].flags & ~Completed) | Active);
    z.released = false;
    for (int attempt = 0; attempt < 3; ++attempt) {
        OnTriggerActivated(r, f, -1, "lever");
        for (int i = 0; i < 20; ++i) TickSmartZones(r, f, 1.0f);
        TickSmartZones(r, f, 0.5f);
        CHECK(!z.released);
        for (int i = 0; i < 7; ++i) TickSmartZones(r, f, 1.0f);
        if (attempt < 2) {
            CHECK(!z.released && !z.active && z.rearmCount == attempt + 1 && (trig.flags & Active));
            CHECK(IsLockedZoneSpan(r, spanPoly));
        } else {
            CHECK(z.released && !IsLockedZoneSpan(r, spanPoly));
        }
    }
}
} // namespace
#include "bot_tactics_extra_tests.h"

int main() {
    Curves();
    BreakableShapes();
    Objects();
    DoorBaseAndVehicleModel();
    BarrierAndVehicleSlots();
    Defenders();
    TriggerCommitment();
    Influence();
    DangerHorizon();
    Auction();
    DrawbridgeSpanBlocking();
    BarrierBehindLockedDoorIgnored();
    LiveDoorFlowGatesDownstreamBarrierAndAnchorsHold();
    DoorUseResyncsActiveZoneAndLockedSpanQuery();
    RunExtraBotTacticsTests();
    std::puts("ALL PASS");
}

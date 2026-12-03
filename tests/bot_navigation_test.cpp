#include <cassert>
#include <functional>
#include <iostream>
#include <limits>
#include "../native/src/bot_nav.cpp"

using namespace reze;
using namespace reze::bot_nav;

namespace {
bot_world::WorldSnapshot world;
BspMapData bspData;
bool cliff = false;
bool wall = false;
bool vent = false;
bool narrowCliff = false;
int traceCount = 0;
float raisedFloor = 0;
std::function<bool(const Vec3&, const Vec3&)> blocked;
std::function<int(const Vec3&)> pointContents;
}

namespace reze::bsp {
const BspMapData& GetCurrent() { return bspData; }
}
namespace reze::bot_world {
const WorldSnapshot& GetSnapshot() { return world; }
}
namespace reze::engine {
float GetCvarFloat(const char*) { return 800; }
TraceLineResult TraceLine(const Vec3& a, const Vec3& b, int, bool) {
    TraceLineResult tr{};
    tr.fraction = 1;
    tr.endPos = b;
    if ((wall && a.x < 50 && b.x > 50) || (blocked && blocked(a, b))) tr.fraction = 0.3f;
    return tr;
}
TraceLineResult TraceHull(const Vec3& a, const Vec3& b, int hull, int, bool) {
    ++traceCount;
    TraceLineResult tr = TraceLine(a, b, 0, true);
    const float floor = (a.x >= 152 ? raisedFloor : 0) + (hull == 3 ? 18 : 36);
    if (!(cliff && a.x > 48 && a.x < 152) && a.z < floor - 0.01f) {
        tr.startSolid = true;
        tr.fraction = 0;
        return tr;
    }
    if (vent && hull == 1 && std::max(a.x, b.x) > 60 && std::min(a.x, b.x) < 140 &&
        std::min(a.z, b.z) >= 30) {
        tr.fraction = 0;
        tr.startSolid = true;
        return tr;
    }
    if (std::fabs(a.x - b.x) < 0.01f && std::fabs(a.y - b.y) < 0.01f && b.z < a.z) {
        if (narrowCliff && a.x > 112 && a.x < 144 && std::fabs(a.y) < 8) return tr;
        if (cliff && a.x > 48 && a.x < 152) return tr;
        if (a.z >= floor && b.z < floor) {
            tr.fraction = (a.z - floor) / (a.z - b.z);
            tr.endPos.z = floor;
            tr.planeNormal = {0, 0, 1};
        }
    }
    return tr;
}
int GetPointContents(const Vec3& point) {
    return pointContents ? pointContents(point) : 0;
}
}

namespace {
void reset(std::initializer_list<Vec3> points) {
    Clear();
    world = {};
    world.valid = true;
    bspData = {};
    bspData.valid = true;
    cliff = wall = vent = narrowCliff = false;
    blocked = {};
    pointContents = {};
    traceCount = 0;
    raisedFloor = 0;
    g_graph.built = true;
    for (const auto& p : points) AddNode(g_graph, p, 0, false, -1, 0);
    g_graph.baseNodes = g_graph.nodes.size();
}
void edge(int a, int b, NavEdgeKind kind = NavEdgeKind::Walk, float cost = -1, int bsp = -1) {
    AddEdge(g_graph, a, b, kind, cost < 0 ? g_graph.nodes[a].pos.distTo(g_graph.nodes[b].pos) : cost, bsp, 0);
    g_graph.baseEdges = g_graph.edges.size();
}
bool hasKind(const NavPlanResult& result, NavEdgeKind kind) {
    assert(result.waypoints.size() == result.waypointKinds.size());
    return std::find(result.waypointKinds.begin(), result.waypointKinds.end(), kind) != result.waypointKinds.end();
}
void invalidAndCliffs() {
    reset({{0, 0, 36}, {200, 0, 36}});
    edge(0, 1);
    assert(!PlanPath({std::numeric_limits<float>::quiet_NaN(), 0, 0}, {200, 0, 36}).valid);
    cliff = true;
    auto r = PlanPath({0, 0, 36}, {200, 0, 36});
    assert(!r.valid || r.partial);
    for (const auto& p : r.waypoints) assert(p.x < 152);
    reset({{0, 0, 36}, {64, 0, 36}});
    edge(0, 1);
    wall = true;
    r = PlanPath({0, 0, 36}, {64, 0, 36});
    assert(!r.valid || r.partial);
    reset({});
    cliff = true;
    assert(!PlanPath({32, 0, 36}, {64, 0, 36}).valid);
    reset({{0, 0, 36}, {200, 0, 36}});
    edge(0, 1);
    auto clear = PlanPath({0, 0, 36}, {200, 0, 36});
    assert(clear.valid && !clear.partial);
}
void movementKinds() {
    reset({{0, 0, 36}, {160, 0, 36}});
    edge(0, 1, NavEdgeKind::Jump);
    cliff = true;
    auto r = PlanPath({0, 0, 36}, {160, 0, 36});
    assert(r.valid && !r.partial && hasKind(r, NavEdgeKind::Jump));
    reset({{0, 0, 36}, {180, 0, 106}});
    edge(0, 1, NavEdgeKind::DoubleJump);
    cliff = true;
    raisedFloor = 70;
    r = PlanPath({0, 0, 36}, {180, 0, 106});
    assert(r.valid && !r.partial && hasKind(r, NavEdgeKind::DoubleJump));
    NavQueryOptions opts;
    opts.allowDoubleJump = false;
    r = PlanPath({0, 0, 36}, {180, 0, 106}, opts);
    assert(!r.valid || r.partial);
    reset({{0, 0, 36}, {200, 0, 36}});
    edge(0, 1, NavEdgeKind::Crouch);
    vent = true;
    r = PlanPath({0, 0, 36}, {200, 0, 36});
    assert(r.valid && !r.partial && hasKind(r, NavEdgeKind::Crouch));
    reset({{0, 0, 18}, {200, 0, 18}});
    edge(0, 1, NavEdgeKind::Crouch);
    vent = true;
    r = PlanPath({0, 0, 18}, {200, 0, 18});
    assert(r.valid && !r.partial && hasKind(r, NavEdgeKind::Crouch));
    reset({{0, 0, 36}, {0, 0, 300}});
    edge(0, 1, NavEdgeKind::Ladder);
    g_graph.ladders.push_back({{-16, -16, 0}, {16, 16, 320}});
    r = PlanPath({0, 0, 140}, {0, 0, 300});
    assert(r.valid && !r.partial && hasKind(r, NavEdgeKind::Ladder));

}
void unsafeGridDescents() {
    reset({});
    AddNode(g_graph, {0, 0, 36}, 0, false, -1, 0.0f, false, true);
    raisedFloor = -160.0f;
    FloodFillWalkableGrid(g_graph, world, 1);
    for (const auto& edge : g_graph.edges) {
        if (edge.kind != NavEdgeKind::Walk && edge.kind != NavEdgeKind::Crouch) continue;
        const float drop = g_graph.nodes[static_cast<size_t>(edge.to)].pos.z -
            g_graph.nodes[static_cast<size_t>(edge.from)].pos.z;
        const bool entersWater =
            InsideAnyAabb(g_graph.nodes[static_cast<size_t>(edge.to)].pos, g_graph.waterBoxes, 32.0f);
        assert(entersWater || drop >= -64.0f);
    }
}
void waterAndNarrowRoutes() {
        reset({{0, 0, 36}, {180, 0, 36}});
        pointContents = [](const Vec3& p) {
            return p.x >= 0 && p.x <= 180 ? -3 : 0;
        };
        edge(0, 1, NavEdgeKind::Swim);
        auto r = PlanPath({0, 0, 36}, {180, 0, 36});
        assert(r.valid && hasKind(r, NavEdgeKind::Swim));

        reset({{0, 0, 36}, {180, 0, 36}});
        g_graph.waterBoxes.push_back({{-24, -48, -32}, {204, 48, 80}});
        edge(0, 1, NavEdgeKind::Swim);
        r = PlanPath({0, 0, 36}, {180, 0, 36});
        assert(r.valid && hasKind(r, NavEdgeKind::Swim));

        reset({{0, 0, 36}, {180, 0, 36}});
        pointContents = [](const Vec3&) { return -4; };
        edge(0, 1, NavEdgeKind::Swim);
        r = PlanPath({0, 0, 36}, {180, 0, 36});
        assert(!hasKind(r, NavEdgeKind::Swim));
        QueryBudget lavaBudget;
        assert(!FeasibleMotion(g_graph, world, {0, 0, 36}, {180, 0, 36},
                               NavEdgeKind::Swim, true, lavaBudget));

        reset({{0, 0, 36}, {180, 0, 36}});
        pointContents = [](const Vec3& p) {
            return p.z < 0 ? -3 : 0;
        };
        edge(0, 1, NavEdgeKind::Walk);
        r = PlanPath({0, 0, 36}, {180, 0, 36});
        assert(r.valid && hasKind(r, NavEdgeKind::Walk));

        reset({});
        AddNode(g_graph, {0, 0, 36}, 0, false, -1, 0.0f, false, true);
        g_graph.baseNodes = 1;
        pointContents = [](const Vec3& p) {
            return std::fabs(p.x) <= 256 && std::fabs(p.y) <= 256 &&
                p.z >= 0 && p.z <= 292 ? -3 : 0;
        };
        FloodFillWalkableGrid(g_graph, world, 1);
        assert(std::any_of(g_graph.nodes.begin(), g_graph.nodes.end(),
                           [](const NavNode& n) { return n.isGrid && n.pos.z >= 64; }));
        assert(std::any_of(g_graph.edges.begin(), g_graph.edges.end(),
                           [](const NavEdge& e) { return e.kind == NavEdgeKind::Swim; }));

        reset({});
        AddNode(g_graph, {0, 0, 36}, 0, false, -1, 0.0f, false, true);
        g_graph.baseNodes = 1;
        narrowCliff = true;
        FloodFillWalkableGrid(g_graph, world, 1);
        const auto narrow = std::find_if(g_graph.nodes.begin(), g_graph.nodes.end(),
                                         [](const NavNode& n) {
            return n.isGrid && n.isNarrow && n.pos.x > 112 && n.pos.x < 144 &&
                   std::fabs(n.pos.y) >= 8;
        });
        assert(narrow != g_graph.nodes.end());
        r = PlanPath({0, 0, 36}, narrow->pos);
        assert(r.valid);
        assert(r.waypoints.size() == r.waypointKinds.size());
        assert(r.waypoints.size() == r.waypointNarrow.size());
        assert(std::any_of(r.waypointNarrow.begin(), r.waypointNarrow.end(),
                           [](bool value) { return value; }));

        reset({});
        std::vector<Vec3> points{{0, 0, 36}, {120, 0, 36}, {240, 0, 36}};
        std::vector<NavEdgeKind> kinds{NavEdgeKind::Walk, NavEdgeKind::Walk, NavEdgeKind::Walk};
        std::vector<bool> narrowFlags{false, true, false};
        QueryBudget budget;
        SmoothWalkWaypoints(g_graph, world, {-32, 0, 36}, points, kinds, narrowFlags, budget);
        assert(std::find_if(points.begin(), points.end(), [](const Vec3& p) {
            return std::fabs(p.x - 120.0f) < 0.1f;
        }) != points.end());
        assert(std::any_of(narrowFlags.begin(), narrowFlags.end(), [](bool value) { return value; }));
}
void preserveDistinctProgressionTargets() {
    reset({});
    AddNode(g_graph, {0, 0, 36}, 0, false, -1, 0.0f, false, true);
    g_graph.baseNodes = g_graph.nodes.size();
    bot_world::WorldButton button;
    button.bspIndex = 1;
    button.entId = 81;
    button.position = {48, 0, 36};
    button.targetname = "gate_button";
    bot_world::WorldBreakable breakable;
    breakable.bspIndex = 2;
    breakable.entId = 82;
    breakable.center = {72, 0, 36};
    breakable.targetname = "gate_wall";
    breakable.kind = BspBreakableKind::Obstacle;
    world.buttons.push_back(button);
    world.breakables.push_back(breakable);
    ComputeSpawnDistances(g_graph, bspData, world);
    assert(g_graph.progressionTargets.size() >= 2);
    assert(std::any_of(g_graph.progressionTargets.begin(), g_graph.progressionTargets.end(),
                       [](const NavProgressionTarget& t) { return t.kind == "button" && t.entId == 81; }));
    assert(std::any_of(g_graph.progressionTargets.begin(), g_graph.progressionTargets.end(),
                       [](const NavProgressionTarget& t) { return t.kind == "breakable" && t.entId == 82; }));
}
void dynamicGates() {
    reset({{0, 0, 36}, {200, 0, 36}});
    edge(0, 1);
    assert(PlanPath({0, 0, 36}, {200, 0, 36}).valid);
    bot_world::WorldDoor door;
    door.bspIndex = 5;
    door.absMin = {80, -200, 0};
    door.absMax = {120, 200, 100};
    door.center = {100, 0, 50};
    door.isBlocking = true;
    world.doors.push_back(door);
    g_graph.doorByBsp[5] = 0;
    auto r = PlanPath({0, 0, 36}, {200, 0, 36});
    assert(!r.valid || r.partial);
    world.doors[0].useOnly = true;
    r = PlanPath({0, 0, 36}, {200, 0, 36});
    assert(r.valid && r.subGoals.front().action == NavActionKind::Press);
    assert(r.waypoints.back().x < 80);
    world.doors[0].isBlocking = false;
    r = PlanPath({0, 0, 36}, {200, 0, 36});
    assert(r.valid && !r.partial && r.subGoals.front().action == NavActionKind::MoveTo);

    reset({{0, 0, 36}, {200, 0, 36}});
    bot_world::WorldBreakable barrier;
    barrier.bspIndex = 9;
    barrier.entId = 90;
    barrier.absMin = {80, -16, 0};
    barrier.absMax = {120, 16, 72};
    barrier.center = {100, 0, 36};
    barrier.health = 100;
    barrier.isBlocking = true;
    world.breakables.push_back(barrier);
    g_graph.breakableByBsp[9] = 0;
    edge(0, 1, NavEdgeKind::Breakable, -1, 9);
    r = PlanPath({0, 0, 36}, {200, 0, 36});
    assert(r.valid && r.subGoals.front().action == NavActionKind::Break);
    world.breakables[0].isBroken = true;
    world.breakables[0].isBlocking = false;
    r = PlanPath({0, 0, 36}, {200, 0, 36});
    assert(r.valid && !r.partial && r.subGoals.front().action == NavActionKind::MoveTo);
}
void teleportCosts() {
    reset({{0, 0, 36}, {0, 500, 36}, {1800, 0, 36}, {2000, 0, 36}, {1000, 0, 36}});
    edge(0, 4);
    edge(4, 3);
    edge(0, 1);
    edge(1, 2, NavEdgeKind::Teleport, 40, 3);
    edge(2, 3);
    bot_world::WorldTeleport tp;
    tp.triggerBspIndex = 3;
    tp.triggerOrigin = {0, 500, 36};
    tp.absMin = {-24, 476, 0};
    tp.absMax = {24, 524, 100};
    tp.destOrigin = {1800, 0, 36};
    tp.hasDestination = tp.isActive = true;
    world.teleports.push_back(tp);
    g_graph.teleportByBsp[3] = 0;
    auto r = PlanPath({0, 0, 36}, {2000, 0, 36});
    assert(r.valid && r.subGoals.front().action == NavActionKind::Teleport && r.totalCost < 1000);
    world.teleports[0].isActive = false;
    r = PlanPath({0, 0, 36}, {2000, 0, 36});
    assert(r.valid && r.subGoals.front().action == NavActionKind::MoveTo);
}
void learnedRoutes() {
    reset({{0, 0, 36}, {160, 0, 36}});
    cliff = true;
    LearnedRoute route{{0, 0, 36}, {160, 0, 36}, 2, false, NavEdgeKind::Jump, 12, 0, 1};
    SetLearnedRoutes({route});
    NavQueryOptions opts;
    opts.stage = 2;
    assert(!PlanPath(route.from, route.to, opts).valid);
    route.rounds = 2;
    SetLearnedRoutes({route});
    auto r = PlanPath(route.from, route.to, opts);
    assert(r.valid && !r.partial && hasKind(r, NavEdgeKind::Jump));
    opts.isZombie = true;
    assert(!PlanPath(route.from, route.to, opts).valid);
    opts.isZombie = false;
    opts.stage = 1;
    assert(!PlanPath(route.from, route.to, opts).valid);
    route.kind = NavEdgeKind::Walk;
    SetLearnedRoutes({route});
    opts.stage = 2;
    assert(!PlanPath(route.from, route.to, opts).valid);
    route.kind = NavEdgeKind::Teleport;
    SetLearnedRoutes({route});
    assert(!PlanPath(route.from, route.to, opts).valid);

    reset({{0, 0, 36}, {500, 0, 36}, {1000, 0, 36}, {500, 200, 36}});
    edge(0, 1);
    edge(1, 2);
    edge(0, 3);
    edge(3, 2);
    const auto baseline = PlanPath({0, 0, 36}, {1000, 0, 36});
    assert(baseline.valid);
    SetLearnedRoutes({{{0, 0, 36}, {500, 200, 36}, 0, false, NavEdgeKind::Walk, 12, 0, 1},
                      {{500, 200, 36}, {1000, 0, 36}, 0, false, NavEdgeKind::Walk, 12, 0, 1}});
    const auto learned = PlanPath({0, 0, 36}, {1000, 0, 36});
    assert(learned.valid && learned.totalCost < baseline.totalCost * 0.9f);
    assert(std::any_of(learned.waypoints.begin(), learned.waypoints.end(), [](Vec3 p) { return p.y == 200; }));
    assert(traceCount < 2000);

    reset({{0, 0, 36}, {160, 0, 36}});
    cliff = true;
    route = {{0, 0, 36}, {160, 0, 36}, 0, false, NavEdgeKind::Jump, 12, 0, 2};
    blocked = [](const Vec3& a, const Vec3& b) { return a.x <= 80 && b.x >= 80 && b.z > 50; };
    SetLearnedRoutes({route});
    assert(!PlanPath(route.from, route.to).valid); // An obstructed ballistic arc isn't learned.
    route.kind = NavEdgeKind::Ladder;
    SetLearnedRoutes({route});
    assert(!PlanPath(route.from, route.to).valid); // No ladder volume at an observed "ladder".
    std::vector<LearnedRoute> oversized(9000, route);
    SetLearnedRoutes(oversized);
    assert(g_learnedRoutes.size() == 8000 && g_graph.nodes.size() <= 3000 && g_graph.edges.size() <= 18000);
}

// Same recursive BREAK -> PRESS topology as the live JS regression, without parsing or SDK dependencies.
void causalSynthetic() {
    reset({});
    BspMapData data;
    data.valid = true;
    auto anchor = [&](Vec3 p) {
        BspEntityInfo entity;
        entity.classname = "info_target";
        entity.origin = p;
        data.entities.push_back(entity);
    };
    auto barrier = [&](Vec3 min, Vec3 max) {
        BspEntityInfo entity;
        entity.classname = "func_wall";
        entity.hasBrushBounds = true;
        entity.mins = min;
        entity.maxs = max;
        data.entities.push_back(entity);
    };
    anchor({64, 0, 32});
    anchor({520, 0, 32});
    barrier({280, 64, 0}, {320, 600, 128});
    barrier({280, -600, 0}, {320, -64, 128});
    barrier({-200, 240, 0}, {80, 280, 128});
    barrier({160, 240, 0}, {280, 280, 128});
    bot_world::WorldDoor door;
    door.bspIndex = 1;
    door.absMin = {280, -64, 0};
    door.absMax = {320, 64, 128};
    door.center = {300, 0, 64};
    door.isBlocking = true;
    BspActivatorLink act;
    act.activatorBspIndex = 3;
    act.activatorPos = {176, 436, 48};
    act.activatorTargetname = "button";
    door.activators.push_back(act);
    world.doors.push_back(door);
    bot_world::WorldButton button;
    button.bspIndex = 3;
    button.position = act.activatorPos;
    button.isUsable = true;
    world.buttons.push_back(button);
    bot_world::WorldBreakable ventBreakable;
    ventBreakable.bspIndex = 2;
    ventBreakable.absMin = {80, 240, 0};
    ventBreakable.absMax = {160, 280, 96};
    ventBreakable.center = {120, 260, 48};
    ventBreakable.isBlocking = true;
    ventBreakable.health = 100;
    ventBreakable.targetname = "vent";
    world.breakables.push_back(ventBreakable);
    const auto r = PlanSyntheticPath(data, world, {64, 0, 32}, {520, 0, 32});
    assert(r.valid && !r.partial && r.subGoals.size() >= 2);
    assert(r.subGoals[0].action == NavActionKind::Break);
    assert(r.subGoals[1].action == NavActionKind::Press);
    assert(r.waypoints.size() == r.waypointKinds.size());
    for (const auto& point : r.waypoints) assert(point.y < 240 && point.x < 280);

    // The cheaper open detour must win over the remote gate activator.
    reset({});
    data = {};
    data.valid = true;
    anchor({64, 0, 32});
    anchor({140, 240, 32});
    anchor({420, 240, 32});
    anchor({520, 0, 32});
    barrier({280, 64, 0}, {320, 180, 128});
    barrier({280, -400, 0}, {320, -64, 128});
    door.activators[0].activatorPos = {-384, -384, 48};
    button.position = door.activators[0].activatorPos;
    world.buttons.push_back(button);
    world.doors.push_back(door);
    const auto detour = PlanSyntheticPath(data, world, {64, 0, 32}, {520, 0, 32});
    assert(detour.valid && !detour.partial && detour.subGoals.front().action == NavActionKind::MoveTo);

    // Trigger-only breakables require PRESS, never shooting through a sealed wall.
    reset({});
    data = {};
    data.valid = true;
    anchor({64, 0, 32});
    anchor({520, 0, 32});
    barrier({280, 64, 0}, {320, 500, 128});
    barrier({280, -500, 0}, {320, -64, 128});
    ventBreakable.absMin = door.absMin;
    ventBreakable.absMax = door.absMax;
    ventBreakable.center = door.center;
    ventBreakable.triggerOnly = true;
    act.activatorPos = {116, 136, 48};
    ventBreakable.activators = {act};
    world.breakables.push_back(ventBreakable);
    button.position = act.activatorPos;
    world.buttons.push_back(button);
    const auto trigger = PlanSyntheticPath(data, world, {64, 0, 32}, {520, 0, 32});
    assert(trigger.valid && !trigger.partial && trigger.subGoals.front().action == NavActionKind::Press);
    for (const auto& point : trigger.waypoints) assert(point.x < 280);
    world.buttons[0].position = {520, 0, 32};
    world.breakables[0].activators[0].activatorPos = {520, 0, 32};
    const auto circular = PlanSyntheticPath(data, world, {64, 0, 32}, {520, 0, 32});
    assert(!circular.valid || circular.partial);

    reset({});
    data = {};
    data.valid = true;
    bot_world::WorldVehicle vehicle;
    vehicle.bspIndex = 8;
    vehicle.entId = 80;
    vehicle.valid = true;
    vehicle.boardPoint = {1000, 0, 36};
    vehicle.liveOrigin = {1000, 0, 0};
    vehicle.finalDestination = {2400, 0, 200};
    vehicle.safeDeckWorldMin = {950, -50, 0};
    vehicle.safeDeckWorldMax = {1050, 50, 64};
    vehicle.totalTravelDist = 1500;
    world.vehicles.push_back(vehicle);
    const auto boarding = PlanSyntheticPath(data, world, {860, 0, 36}, {2400, 0, 224});
    assert(boarding.valid && boarding.subGoals.front().action == NavActionKind::Board);
    // Vehicle boardPoint at z=-12 (dz=-44 from z=32) must succeed in synthetic walk mode,
    // while excessive drops (< -64u) are still rejected.
    world.vehicles[0].boardPoint = {1000, 0, -12};
    world.vehicles[0].safeDeckWorldMin = {950, -50, -48};
    world.vehicles[0].safeDeckWorldMax = {1050, 50, 16};
    const auto lowerBoard = PlanSyntheticPath(data, world, {860, 0, 32}, {2400, 0, 224});
    assert(lowerBoard.valid && lowerBoard.subGoals.front().action == NavActionKind::Board);
    world.vehicles[0].boardPoint = {1000, 0, -68};
    const auto tooLowBoard = PlanSyntheticPath(data, world, {860, 0, 32}, {2400, 0, 224});
    assert(!tooLowBoard.valid || tooLowBoard.subGoals.front().action != NavActionKind::Board);
    world.vehicles[0].boardPoint = {1000, 0, 36};
    world.vehicles[0].safeDeckWorldMin = {950, -50, 0};
    world.vehicles[0].safeDeckWorldMax = {1050, 50, 64};
    NavQueryOptions aboard;
    aboard.currentGroundEnt = 80;
    const auto riding = PlanSyntheticPath(data, world, {1000, 0, 36}, {2400, 0, 224}, aboard);
    assert(riding.valid && riding.subGoals.front().action == NavActionKind::Ride);
}
}
int main() {
    invalidAndCliffs();
    movementKinds();
    unsafeGridDescents();
    waterAndNarrowRoutes();
    preserveDistinctProgressionTargets();
    dynamicGates();
    teleportCosts();
    learnedRoutes();
    causalSynthetic();
    std::cout << "navigation: safety, metadata, gates, teleport cost, learning, causal chain passed\n";
}

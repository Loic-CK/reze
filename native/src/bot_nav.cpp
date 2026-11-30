// ReZE Native — Stage-Keyed Tactical Nav-Graph & GOAP-Lite Precondition Solver (pure C++20)
//
// Includes ONLY "engine_api.h" and C++20 stdlib headers. Builds a bounded
// tactical nav-graph from BSP entities + live world state, runs dynamic A*
// comparing open detours vs. causal activator chains, and emits recursive
// sub-goals (Break -> Press -> Board/Ride/Teleport -> MoveTo).

#include "engine_api.h"

#include <algorithm>
#include <cctype>
#include <cmath>
#include <limits>
#include <queue>
#include <string>
#include <unordered_map>
#include <unordered_set>
#include <utility>
#include <vector>

namespace reze::bot_nav {

namespace {

constexpr int kMaxNodes = 2500;
constexpr int kMaxEdges = 8000;
constexpr float kInfCost = 1e9f;

struct NavNode {
    int id = 0;
    int stage = 0;
    Vec3 pos{};
    bool isPortal = false;
    int linkedBspIndex = -1;
};

struct NavEdge {
    int from = -1;
    int to = -1;
    NavEdgeKind kind = NavEdgeKind::Walk;
    float baseCost = 0.0f;
    int linkedBspIndex = -1;
    int linkedEntId = 0;
};

struct WallAabb {
    Vec3 min{};
    Vec3 max{};
};

struct NavGraph {
    std::string mapName;
    bool built = false;
    std::vector<NavNode> nodes;
    std::vector<NavEdge> edges;
    std::vector<std::vector<int>> adj;
    std::vector<WallAabb> syntheticWalls;

    std::unordered_map<int, size_t> doorByBsp;
    std::unordered_map<int, size_t> breakableByBsp;
    std::unordered_map<int, size_t> vehicleByBsp;
    std::unordered_map<int, size_t> teleportByBsp;
    std::unordered_map<int, size_t> buttonByBsp;
};

NavGraph g_graph{};

std::string ToLower(const std::string& s) {
    std::string out;
    out.reserve(s.size());
    for (unsigned char c : s) {
        out.push_back(static_cast<char>(std::tolower(c)));
    }
    return out;
}

bool PointInsideAabb(const Vec3& p, const Vec3& bMin, const Vec3& bMax, float margin = 0.0f) {
    return p.x >= bMin.x - margin && p.x <= bMax.x + margin &&
           p.y >= bMin.y - margin && p.y <= bMax.y + margin &&
           p.z >= bMin.z - margin && p.z <= bMax.z + margin;
}

bool SegmentIntersectsAabb(const Vec3& a, const Vec3& b, const Vec3& bMin, const Vec3& bMax, float margin = 6.0f) {
    const Vec3 lo{bMin.x - margin, bMin.y - margin, bMin.z - margin};
    const Vec3 hi{bMax.x + margin, bMax.y + margin, bMax.z + margin};
    const Vec3 d = b - a;
    float tMin = 0.0f;
    float tMax = 1.0f;

    const float aArr[3] = {a.x, a.y, a.z};
    const float dArr[3] = {d.x, d.y, d.z};
    const float loArr[3] = {lo.x, lo.y, lo.z};
    const float hiArr[3] = {hi.x, hi.y, hi.z};

    for (int axis = 0; axis < 3; ++axis) {
        if (std::fabs(dArr[axis]) < 1e-6f) {
            if (aArr[axis] < loArr[axis] || aArr[axis] > hiArr[axis]) {
                return false;
            }
        } else {
            const float invD = 1.0f / dArr[axis];
            float t1 = (loArr[axis] - aArr[axis]) * invD;
            float t2 = (hiArr[axis] - aArr[axis]) * invD;
            if (t1 > t2) std::swap(t1, t2);
            tMin = std::max(tMin, t1);
            tMax = std::min(tMax, t2);
            if (tMin > tMax) {
                return false;
            }
        }
    }
    return true;
}

int AddNode(NavGraph& g, const Vec3& pos, int stage, bool isPortal, int linkedBspIndex, float dedupRadius) {
    if (!isPortal && dedupRadius > 0.0f) {
        const float rSq = dedupRadius * dedupRadius;
        for (const auto& n : g.nodes) {
            if (!n.isPortal && (n.pos - pos).lengthSq() <= rSq) {
                return n.id;
            }
        }
    }
    if (static_cast<int>(g.nodes.size()) >= kMaxNodes) {
        return -1;
    }
    const int id = static_cast<int>(g.nodes.size());
    NavNode node{};
    node.id = id;
    node.stage = stage;
    node.pos = pos;
    node.isPortal = isPortal;
    node.linkedBspIndex = linkedBspIndex;
    g.nodes.push_back(std::move(node));
    g.adj.emplace_back();
    return id;
}

void AddEdge(NavGraph& g, int from, int to, NavEdgeKind kind, float baseCost, int linkedBspIndex, int linkedEntId) {
    if (from < 0 || to < 0 || from == to) return;
    if (static_cast<int>(g.edges.size()) >= kMaxEdges) return;
    for (int edgeIdx : g.adj[static_cast<size_t>(from)]) {
        const NavEdge& existing = g.edges[static_cast<size_t>(edgeIdx)];
        if (existing.to == to && existing.kind == kind && existing.linkedBspIndex == linkedBspIndex) {
            return;
        }
    }
    const int edgeId = static_cast<int>(g.edges.size());
    g.edges.push_back(NavEdge{from, to, kind, std::max(1.0f, baseCost), linkedBspIndex, linkedEntId});
    g.adj[static_cast<size_t>(from)].push_back(edgeId);
}

bool HasPortalEdgeBetween(const NavGraph& g, int u, int v) {
    for (int eid : g.adj[static_cast<size_t>(u)]) {
        const NavEdge& e = g.edges[static_cast<size_t>(eid)];
        if (e.to == v && e.kind != NavEdgeKind::Walk) return true;
    }
    return false;
}

void ClassifySegment(const NavGraph& g,
                     const bot_world::WorldSnapshot& world,
                     const Vec3& a,
                     const Vec3& b,
                     bool useEngineTraces,
                     bool& outBlockedByWall,
                     NavEdgeKind& outKind,
                     int& outLinkedBsp,
                     int& outLinkedEnt) {
    outBlockedByWall = false;
    outKind = NavEdgeKind::Walk;
    outLinkedBsp = -1;
    outLinkedEnt = 0;

    if (!useEngineTraces) {
        for (const auto& w : g.syntheticWalls) {
            if (SegmentIntersectsAabb(a, b, w.min, w.max, 4.0f)) {
                outBlockedByWall = true;
                return;
            }
        }
    }

    for (const auto& d : world.doors) {
        if (SegmentIntersectsAabb(a, b, d.absMin, d.absMax, 8.0f)) {
            outKind = NavEdgeKind::Door;
            outLinkedBsp = d.bspIndex;
            outLinkedEnt = d.entId;
            return;
        }
    }

    for (const auto& brk : world.breakables) {
        if (brk.kind == BspBreakableKind::Boss) continue;
        if (SegmentIntersectsAabb(a, b, brk.absMin, brk.absMax, 8.0f)) {
            outKind = NavEdgeKind::Breakable;
            outLinkedBsp = brk.bspIndex;
            outLinkedEnt = brk.entId;
            return;
        }
    }

    if (useEngineTraces) {
        const auto tr = engine::TraceLine(a + Vec3{0.0f, 0.0f, 36.0f}, b + Vec3{0.0f, 0.0f, 36.0f}, 0, true);
        if (tr.fraction < 0.92f && tr.hitEnt == 0) {
            outBlockedByWall = true;
        }
    }
}

NavGraph BuildGraphInternal(const BspMapData& bspData,
                            const bot_world::WorldSnapshot& world,
                            bool useEngineTraces) {
    NavGraph g{};
    g.mapName = bspData.mapName;
    g.built = bspData.valid;
    if (!bspData.valid) return g;

    for (size_t i = 0; i < world.doors.size(); ++i) {
        g.doorByBsp[world.doors[i].bspIndex] = i;
    }
    for (size_t i = 0; i < world.breakables.size(); ++i) {
        g.breakableByBsp[world.breakables[i].bspIndex] = i;
    }
    for (size_t i = 0; i < world.vehicles.size(); ++i) {
        g.vehicleByBsp[world.vehicles[i].bspIndex] = i;
    }
    for (size_t i = 0; i < world.teleports.size(); ++i) {
        g.teleportByBsp[world.teleports[i].triggerBspIndex] = i;
    }
    for (size_t i = 0; i < world.buttons.size(); ++i) {
        g.buttonByBsp[world.buttons[i].bspIndex] = i;
    }

    if (!useEngineTraces) {
        for (const auto& ent : bspData.entities) {
            if (ToLower(ent.classname) == "func_wall" && ent.hasBrushBounds) {
                g.syntheticWalls.push_back(WallAabb{ent.origin + ent.mins, ent.origin + ent.maxs});
            }
        }
    }

    // 1. Spawn anchors
    for (const auto& ent : bspData.entities) {
        const std::string cls = ToLower(ent.classname);
        if (cls == "info_player_start" || cls == "info_player_deathmatch") {
            AddNode(g, ent.origin + Vec3{0.0f, 0.0f, 18.0f}, 0, false, -1, 96.0f);
        } else if (cls == "info_target" || cls == "info_node" || cls == "path_corner") {
            AddNode(g, ent.origin + Vec3{0.0f, 0.0f, 18.0f}, 0, false, -1, 48.0f);
        }
    }

    // 2. Objective anchors
    for (const auto& obj : bspData.objectives) {
        AddNode(g, obj.position + Vec3{0.0f, 0.0f, 18.0f}, obj.order, false, obj.bspIndex, 64.0f);
    }

    // 3. Button / trigger anchors
    for (const auto& btn : world.buttons) {
        AddNode(g, btn.position, 0, false, btn.bspIndex, 48.0f);
    }

    // 4. Door portals (two sides across thin axis)
    for (const auto& d : world.doors) {
        const Vec3 size = d.absMax - d.absMin;
        Vec3 normal{1.0f, 0.0f, 0.0f};
        float halfThin = std::max(8.0f, size.x * 0.5f);
        if (size.y < size.x) {
            normal = {0.0f, 1.0f, 0.0f};
            halfThin = std::max(8.0f, size.y * 0.5f);
        }
        const float offset = halfThin + 48.0f;
        const Vec3 sideA{d.center.x - normal.x * offset, d.center.y - normal.y * offset, d.absMin.z + 24.0f};
        const Vec3 sideB{d.center.x + normal.x * offset, d.center.y + normal.y * offset, d.absMin.z + 24.0f};
        const int nA = AddNode(g, sideA, 0, true, d.bspIndex, 0.0f);
        const int nB = AddNode(g, sideB, 0, true, d.bspIndex, 0.0f);
        const float cost = std::max(40.0f, sideA.distTo(sideB));
        AddEdge(g, nA, nB, NavEdgeKind::Door, cost, d.bspIndex, d.entId);
        AddEdge(g, nB, nA, NavEdgeKind::Door, cost, d.bspIndex, d.entId);
    }

    // 5. Breakable portals (Obstacle across thin axis; DenialBridge along long axis)
    for (const auto& b : world.breakables) {
        if (b.kind == BspBreakableKind::Boss) continue;
        const Vec3 size = b.absMax - b.absMin;
        Vec3 normal{1.0f, 0.0f, 0.0f};
        float halfSpan = 0.0f;
        float portalZ = b.absMin.z + 24.0f;

        if (b.kind == BspBreakableKind::DenialBridge) {
            if (size.x >= size.y) {
                normal = {1.0f, 0.0f, 0.0f};
                halfSpan = std::max(16.0f, size.x * 0.5f);
            } else {
                normal = {0.0f, 1.0f, 0.0f};
                halfSpan = std::max(16.0f, size.y * 0.5f);
            }
            portalZ = b.absMax.z + 24.0f;
        } else {
            if (size.x <= size.y) {
                normal = {1.0f, 0.0f, 0.0f};
                halfSpan = std::max(8.0f, size.x * 0.5f);
            } else {
                normal = {0.0f, 1.0f, 0.0f};
                halfSpan = std::max(8.0f, size.y * 0.5f);
            }
        }
        const float offset = halfSpan + 48.0f;
        const Vec3 sideA{b.center.x - normal.x * offset, b.center.y - normal.y * offset, portalZ};
        const Vec3 sideB{b.center.x + normal.x * offset, b.center.y + normal.y * offset, portalZ};
        const int nA = AddNode(g, sideA, 0, true, b.bspIndex, 0.0f);
        const int nB = AddNode(g, sideB, 0, true, b.bspIndex, 0.0f);
        const float cost = std::max(40.0f, sideA.distTo(sideB));
        AddEdge(g, nA, nB, NavEdgeKind::Breakable, cost, b.bspIndex, b.entId);
        AddEdge(g, nB, nA, NavEdgeKind::Breakable, cost, b.bspIndex, b.entId);
    }

    // 6. Vehicle boarding -> destination edges
    for (const auto& v : world.vehicles) {
        const int nBoard = AddNode(g, v.boardPoint, 0, true, v.bspIndex, 0.0f);
        const int nDest = AddNode(g, v.finalDestination + Vec3{0.0f, 0.0f, 24.0f}, 0, true, v.bspIndex, 0.0f);
        AddEdge(g, nBoard, nDest, NavEdgeKind::Vehicle, std::max(100.0f, v.totalTravelDist * 0.25f), v.bspIndex, v.entId);
    }

    // 7. Teleport shortcut portals
    for (const auto& tp : world.teleports) {
        if (!tp.hasDestination) continue;
        const int nTrig = AddNode(g, tp.triggerOrigin, 0, true, tp.triggerBspIndex, 0.0f);
        const int nDest = AddNode(g, tp.destOrigin + Vec3{0.0f, 0.0f, 18.0f}, 0, true, tp.triggerBspIndex, 0.0f);
        AddEdge(g, nTrig, nDest, NavEdgeKind::Teleport, 40.0f, tp.triggerBspIndex, tp.entId);
    }

    // 8. Ladder portals
    for (const auto& ent : bspData.entities) {
        if (ToLower(ent.classname) != "func_ladder" || !ent.hasBrushBounds) continue;
        const Vec3 wMin = ent.origin + ent.mins;
        const Vec3 wMax = ent.origin + ent.maxs;
        const Vec3 cx{(wMin.x + wMax.x) * 0.5f, (wMin.y + wMax.y) * 0.5f, 0.0f};
        const Vec3 bot{cx.x, cx.y, wMin.z + 24.0f};
        const Vec3 top{cx.x, cx.y, wMax.z + 24.0f};
        const int nBot = AddNode(g, bot, 0, true, ent.bspIndex, 0.0f);
        const int nTop = AddNode(g, top, 0, true, ent.bspIndex, 0.0f);
        const float cost = std::max(40.0f, bot.distTo(top));
        AddEdge(g, nBot, nTop, NavEdgeKind::Ladder, cost, ent.bspIndex, 0);
        AddEdge(g, nTop, nBot, NavEdgeKind::Ladder, cost, ent.bspIndex, 0);
    }

    // 9. Connect walkable anchors via k-nearest neighbors with dynamic brush tagging
    const int nNodes = static_cast<int>(g.nodes.size());
    constexpr int kMaxWalkNeighbors = 8;
    constexpr float kMaxConnectDist = 900.0f;

    for (int u = 0; u < nNodes; ++u) {
        struct Cand {
            int v;
            float dist;
        };
        std::vector<Cand> cands;
        cands.reserve(32);

        const Vec3& pU = g.nodes[static_cast<size_t>(u)].pos;
        for (int v = 0; v < nNodes; ++v) {
            if (u == v) continue;
            if (HasPortalEdgeBetween(g, u, v)) continue;

            const Vec3& pV = g.nodes[static_cast<size_t>(v)].pos;
            const float dz = pV.z - pU.z;
            if (dz > 160.0f) continue;

            const float dist = pU.distTo(pV);
            if (dist <= kMaxConnectDist) {
                cands.push_back(Cand{v, dist});
            }
        }
        std::sort(cands.begin(), cands.end(), [](const Cand& a, const Cand& b) {
            return a.dist < b.dist;
        });

        int added = 0;
        for (const auto& c : cands) {
            if (added >= kMaxWalkNeighbors && c.dist > 220.0f) break;
            bool blockedWall = false;
            NavEdgeKind edgeKind = NavEdgeKind::Walk;
            int linkedBsp = -1;
            int linkedEnt = 0;
            ClassifySegment(g, world, pU, g.nodes[static_cast<size_t>(c.v)].pos, useEngineTraces,
                            blockedWall, edgeKind, linkedBsp, linkedEnt);
            if (blockedWall) continue;

            AddEdge(g, u, c.v, edgeKind, c.dist, linkedBsp, linkedEnt);
            ++added;
            if (static_cast<int>(g.edges.size()) >= kMaxEdges) break;
        }
        if (static_cast<int>(g.edges.size()) >= kMaxEdges) break;
    }

    return g;
}

const bot_world::WorldButton* FindWorldButton(const NavGraph& g, const bot_world::WorldSnapshot& world, int bspIndex) {
    auto it = g.buttonByBsp.find(bspIndex);
    if (it == g.buttonByBsp.end() || it->second >= world.buttons.size()) return nullptr;
    return &world.buttons[it->second];
}

float EstimateActivatorCost(const Vec3& fromPos,
                            const Vec3& toPos,
                            const std::vector<BspActivatorLink>& activators) {
    float best = kInfCost;
    for (const auto& act : activators) {
        const float c = fromPos.distTo(act.activatorPos) +
                        act.activatorPos.distTo(toPos) +
                        act.totalDelaySec * 200.0f + 120.0f;
        if (c < best) best = c;
    }
    return best;
}

float EvaluateEdgeCost(const NavGraph& g,
                       const bot_world::WorldSnapshot& world,
                       const NavEdge& edge,
                       const Vec3& queryFrom,
                       const Vec3& queryTo,
                       const NavQueryOptions& opts) {
    const Vec3& pU = g.nodes[static_cast<size_t>(edge.from)].pos;
    const Vec3& pV = g.nodes[static_cast<size_t>(edge.to)].pos;

    switch (edge.kind) {
        case NavEdgeKind::Door: {
            auto it = g.doorByBsp.find(edge.linkedBspIndex);
            if (it == g.doorByBsp.end() || it->second >= world.doors.size()) return edge.baseCost;
            const auto& d = world.doors[it->second];
            if (!d.isBlocking) return edge.baseCost;
            if (d.isMoving) return edge.baseCost + 180.0f;
            if (d.useOnly) return edge.baseCost + 120.0f;
            if (!d.activators.empty()) {
                return edge.baseCost + EstimateActivatorCost(pU, pV, d.activators);
            }
            return kInfCost;
        }
        case NavEdgeKind::Breakable: {
            auto it = g.breakableByBsp.find(edge.linkedBspIndex);
            if (it == g.breakableByBsp.end() || it->second >= world.breakables.size()) return edge.baseCost;
            const auto& b = world.breakables[it->second];
            if (b.isBroken) return edge.baseCost;
            if (!b.triggerOnly) {
                const float dps = std::max(30.0f, opts.botDps);
                return edge.baseCost + (b.health / dps) * 250.0f + 60.0f;
            }
            if (!b.activators.empty()) {
                return edge.baseCost + EstimateActivatorCost(pU, pV, b.activators);
            }
            return kInfCost;
        }
        case NavEdgeKind::Vehicle: {
            if (!opts.allowVehicles) return kInfCost;
            auto it = g.vehicleByBsp.find(edge.linkedBspIndex);
            if (it == g.vehicleByBsp.end() || it->second >= world.vehicles.size()) return kInfCost;
            const auto& v = world.vehicles[it->second];
            if (!v.valid || v.reachedDestination) return kInfCost;
            const bool aboard =
                (opts.currentGroundEnt > 0 && opts.currentGroundEnt == v.entId) ||
                PointInsideAabb(queryFrom, v.safeDeckWorldMin, v.safeDeckWorldMax, 24.0f);
            if (v.hasDeparted && !aboard && queryFrom.distTo(v.liveOrigin) > 350.0f) {
                return kInfCost;
            }
            return 100.0f;
        }
        case NavEdgeKind::Teleport: {
            if (!opts.allowTeleports) return kInfCost;
            auto it = g.teleportByBsp.find(edge.linkedBspIndex);
            if (it == g.teleportByBsp.end() || it->second >= world.teleports.size()) return kInfCost;
            const auto& tp = world.teleports[it->second];
            if (!tp.isActive) return kInfCost;
            if (opts.isZombie && queryFrom.distTo(queryTo) > 1200.0f) {
                return 10.0f;
            }
            return 80.0f;
        }
        case NavEdgeKind::Walk:
            return opts.preferFlank ? (edge.baseCost * 1.15f) : edge.baseCost;
        case NavEdgeKind::Jump:
        case NavEdgeKind::DoubleJump:
        case NavEdgeKind::Crouch:
        case NavEdgeKind::Ladder:
        case NavEdgeKind::Swim:
        default:
            return edge.baseCost;
    }
}

const BspActivatorLink* PickBestActivator(const NavGraph& g,
                                          const bot_world::WorldSnapshot& world,
                                          const Vec3& from,
                                          const std::vector<BspActivatorLink>& activators,
                                          const std::unordered_set<int>& visitedBsp) {
    const BspActivatorLink* best = nullptr;
    float bestScore = kInfCost;
    for (const auto& act : activators) {
        if (visitedBsp.count(act.activatorBspIndex) > 0) continue;
        float score = from.distTo(act.activatorPos) + act.totalDelaySec * 150.0f;
        if (const auto* btn = FindWorldButton(g, world, act.activatorBspIndex)) {
            if (btn->onCooldown) score += 600.0f;
        }
        if (score < bestScore) {
            bestScore = score;
            best = &act;
        }
    }
    return best;
}

NavPlanResult PlanPathInternal(const NavGraph& g,
                               const bot_world::WorldSnapshot& world,
                               const Vec3& from,
                               const Vec3& to,
                               const NavQueryOptions& opts,
                               bool useEngineTraces,
                               int depth,
                               std::unordered_set<int>& visitedBsp) {
    NavPlanResult res{};
    if (!g.built || g.nodes.empty()) {
        res.valid = true;
        res.partial = true;
        res.totalCost = from.distTo(to);
        res.waypoints.push_back(to);
        res.subGoals.push_back(NavSubGoal{NavActionKind::MoveTo, 0, -1, to, BspActivationMethod::Use, res.totalCost, "direct"});
        return res;
    }

    // Fast path for short unobstructed lines when no teleport shortcut applies
    const float directDist = from.distTo(to);
    if (directDist <= 260.0f && !(opts.isZombie && directDist > 1200.0f)) {
        bool blockedWall = false;
        NavEdgeKind directKind = NavEdgeKind::Walk;
        int directBsp = -1;
        int directEnt = 0;
        ClassifySegment(g, world, from, to, useEngineTraces, blockedWall, directKind, directBsp, directEnt);
        if (!blockedWall && directKind == NavEdgeKind::Walk) {
            res.valid = true;
            res.partial = false;
            res.totalCost = directDist;
            res.waypoints.push_back(to);
            res.subGoals.push_back(NavSubGoal{NavActionKind::MoveTo, 0, -1, to, BspActivationMethod::Use, directDist, "direct"});
            return res;
        }
    }

    const int nNodes = static_cast<int>(g.nodes.size());

    // Gather up to 4 candidate start nodes and 4 candidate goal nodes
    struct EndpointCand {
        int nodeId;
        float dist;
        NavEdgeKind kind;
        int linkedBsp;
        int linkedEnt;
    };
    std::vector<EndpointCand> startCands;
    std::vector<EndpointCand> goalCands;
    for (int i = 0; i < nNodes; ++i) {
        const Vec3& np = g.nodes[static_cast<size_t>(i)].pos;
        const float dStart = from.distTo(np);
        if (dStart <= 700.0f) {
            bool wall = false;
            NavEdgeKind k = NavEdgeKind::Walk;
            int lb = -1;
            int le = 0;
            ClassifySegment(g, world, from, np, useEngineTraces, wall, k, lb, le);
            if (!wall && k == NavEdgeKind::Walk) {
                startCands.push_back({i, dStart, k, lb, le});
            }
        }
        const float dGoal = np.distTo(to);
        if (dGoal <= 700.0f) {
            bool wall = false;
            NavEdgeKind k = NavEdgeKind::Walk;
            int lb = -1;
            int le = 0;
            ClassifySegment(g, world, np, to, useEngineTraces, wall, k, lb, le);
            if (!wall && k == NavEdgeKind::Walk) {
                goalCands.push_back({i, dGoal, k, lb, le});
            }
        }
    }

    auto sortAndTrim = [&](std::vector<EndpointCand>& cands, const Vec3& ref) {
        if (cands.empty()) {
            int bestIdx = 0;
            float bestD = kInfCost;
            for (int i = 0; i < nNodes; ++i) {
                const float d = g.nodes[static_cast<size_t>(i)].pos.distTo(ref);
                if (d < bestD) {
                    bestD = d;
                    bestIdx = i;
                }
            }
            cands.push_back({bestIdx, bestD, NavEdgeKind::Walk, -1, 0});
            return;
        }
        std::sort(cands.begin(), cands.end(), [](const EndpointCand& a, const EndpointCand& b) {
            return a.dist < b.dist;
        });
        if (cands.size() > 4) cands.resize(4);
    };
    sortAndTrim(startCands, from);
    sortAndTrim(goalCands, to);

    std::unordered_map<int, EndpointCand> goalMap;
    for (const auto& gc : goalCands) {
        goalMap[gc.nodeId] = gc;
    }

    // Run A* across NavGraph nodes
    std::vector<float> gScore(static_cast<size_t>(nNodes), kInfCost);
    std::vector<int> parentNode(static_cast<size_t>(nNodes), -1);
    std::vector<int> parentEdge(static_cast<size_t>(nNodes), -1);
    std::vector<bool> closed(static_cast<size_t>(nNodes), false);

    struct OpenItem {
        float f;
        int node;
        bool operator>(const OpenItem& o) const { return f > o.f; }
    };
    std::priority_queue<OpenItem, std::vector<OpenItem>, std::greater<OpenItem>> open;

    for (const auto& sc : startCands) {
        NavEdge virt{sc.nodeId, sc.nodeId, sc.kind, sc.dist, sc.linkedBsp, sc.linkedEnt};
        float startCost = sc.dist;
        if (sc.kind != NavEdgeKind::Walk) {
            // Virtual edge cost check
            auto tmpEdge = virt;
            tmpEdge.from = sc.nodeId;
            tmpEdge.to = sc.nodeId;
            startCost = EvaluateEdgeCost(g, world, tmpEdge, from, to, opts);
        }
        if (startCost >= kInfCost * 0.5f) continue;
        if (startCost < gScore[static_cast<size_t>(sc.nodeId)]) {
            gScore[static_cast<size_t>(sc.nodeId)] = startCost;
            parentNode[static_cast<size_t>(sc.nodeId)] = -1;
            parentEdge[static_cast<size_t>(sc.nodeId)] = -1;
            const float h = g.nodes[static_cast<size_t>(sc.nodeId)].pos.distTo(to) * 0.5f;
            open.push({startCost + h, sc.nodeId});
        }
    }

    int bestGoalNode = -1;
    float bestGoalTotalCost = kInfCost;
    int frontierNode = startCands[0].nodeId;
    float frontierGoalDist = g.nodes[static_cast<size_t>(frontierNode)].pos.distTo(to);

    while (!open.empty()) {
        const OpenItem cur = open.top();
        open.pop();
        const int u = cur.node;
        if (closed[static_cast<size_t>(u)]) continue;
        closed[static_cast<size_t>(u)] = true;

        const float dToGoal = g.nodes[static_cast<size_t>(u)].pos.distTo(to);
        if (dToGoal < frontierGoalDist) {
            frontierGoalDist = dToGoal;
            frontierNode = u;
        }

        auto gIt = goalMap.find(u);
        if (gIt != goalMap.end()) {
            float endCost = gIt->second.dist;
            if (gIt->second.kind != NavEdgeKind::Walk) {
                NavEdge virt{u, u, gIt->second.kind, gIt->second.dist, gIt->second.linkedBsp, gIt->second.linkedEnt};
                endCost = EvaluateEdgeCost(g, world, virt, from, to, opts);
            }
            const float total = gScore[static_cast<size_t>(u)] + endCost;
            if (total < bestGoalTotalCost) {
                bestGoalTotalCost = total;
                bestGoalNode = u;
                break;
            }
        }

        for (int eid : g.adj[static_cast<size_t>(u)]) {
            const NavEdge& e = g.edges[static_cast<size_t>(eid)];
            if (closed[static_cast<size_t>(e.to)]) continue;
            const float ec = EvaluateEdgeCost(g, world, e, from, to, opts);
            if (ec >= kInfCost * 0.5f) continue;

            const float candG = gScore[static_cast<size_t>(u)] + ec;
            if (candG < gScore[static_cast<size_t>(e.to)]) {
                gScore[static_cast<size_t>(e.to)] = candG;
                parentNode[static_cast<size_t>(e.to)] = u;
                parentEdge[static_cast<size_t>(e.to)] = eid;
                const float h = g.nodes[static_cast<size_t>(e.to)].pos.distTo(to) * 0.5f;
                open.push({candG + h, e.to});
            }
        }
    }

    if (bestGoalNode < 0) {
        // Cold-start / disconnected frontier fallback
        res.valid = true;
        res.partial = true;
        const Vec3 target = (frontierNode >= 0 && frontierGoalDist < from.distTo(to))
                                ? g.nodes[static_cast<size_t>(frontierNode)].pos
                                : to;
        res.totalCost = from.distTo(target);
        res.waypoints.push_back(target);
        res.subGoals.push_back(NavSubGoal{NavActionKind::MoveTo, 0, -1, target, BspActivationMethod::Use, res.totalCost, "frontier"});
        return res;
    }

    // Reconstruct node & edge sequence
    std::vector<int> nodeSeq;
    std::vector<int> edgeSeq;
    for (int cur = bestGoalNode; cur >= 0; cur = parentNode[static_cast<size_t>(cur)]) {
        nodeSeq.push_back(cur);
        const int pe = parentEdge[static_cast<size_t>(cur)];
        if (pe >= 0) edgeSeq.push_back(pe);
    }
    std::reverse(nodeSeq.begin(), nodeSeq.end());
    std::reverse(edgeSeq.begin(), edgeSeq.end());

    res.valid = true;
    res.partial = false;
    res.totalCost = bestGoalTotalCost;

    // Precondition expansion along winning edge sequence
    if (!nodeSeq.empty()) {
        res.waypoints.push_back(g.nodes[static_cast<size_t>(nodeSeq[0])].pos);
    }

    for (size_t i = 0; i < edgeSeq.size(); ++i) {
        const NavEdge& e = g.edges[static_cast<size_t>(edgeSeq[i])];
        const Vec3& destNodePos = g.nodes[static_cast<size_t>(e.to)].pos;

        if (e.kind == NavEdgeKind::Door) {
            auto dIt = g.doorByBsp.find(e.linkedBspIndex);
            if (dIt != g.doorByBsp.end()) {
                const auto& d = world.doors[dIt->second];
                if (d.isBlocking) {
                    if (d.isMoving) {
                        res.subGoals.push_back(NavSubGoal{
                            NavActionKind::WaitOpen, d.entId, d.bspIndex, d.center,
                            BspActivationMethod::Use, 2.0f, d.targetname
                        });
                        res.subGoals.push_back(NavSubGoal{
                            NavActionKind::MoveTo, 0, -1, to, BspActivationMethod::Use, 0.0f, "goal"
                        });
                        return res;
                    }
                    if (d.useOnly) {
                        res.subGoals.push_back(NavSubGoal{
                            NavActionKind::Press, d.entId, d.bspIndex, d.center,
                            BspActivationMethod::Use, 1.0f, d.targetname
                        });
                        res.subGoals.push_back(NavSubGoal{
                            NavActionKind::MoveTo, 0, -1, to, BspActivationMethod::Use, 0.0f, "goal"
                        });
                        return res;
                    }
                    if (!d.activators.empty() && depth < opts.maxSubGoalDepth &&
                        visitedBsp.insert(d.bspIndex).second) {
                        if (const auto* act = PickBestActivator(g, world, from, d.activators, visitedBsp)) {
                            const auto* btn = FindWorldButton(g, world, act->activatorBspIndex);
                            const int btnEnt = btn ? btn->entId : 0;
                            NavPlanResult sub = PlanPathInternal(
                                g, world, from, act->activatorPos, opts, useEngineTraces, depth + 1, visitedBsp);
                            if (!sub.waypoints.empty()) {
                                res.waypoints = std::move(sub.waypoints);
                            } else {
                                res.waypoints = {act->activatorPos};
                            }
                            for (const auto& sg : sub.subGoals) {
                                if (sg.action != NavActionKind::MoveTo) {
                                    res.subGoals.push_back(sg);
                                }
                            }
                            res.subGoals.push_back(NavSubGoal{
                                NavActionKind::Press, btnEnt, act->activatorBspIndex, act->activatorPos,
                                act->method, act->totalDelaySec,
                                act->activatorTargetname.empty() ? act->activatorClassname : act->activatorTargetname
                            });
                            res.subGoals.push_back(NavSubGoal{
                                NavActionKind::MoveTo, 0, -1, to, BspActivationMethod::Use, 0.0f, "goal"
                            });
                            return res;
                        }
                    }
                }
            }
        } else if (e.kind == NavEdgeKind::Breakable) {
            auto bIt = g.breakableByBsp.find(e.linkedBspIndex);
            if (bIt != g.breakableByBsp.end()) {
                const auto& b = world.breakables[bIt->second];
                if (!b.isBroken) {
                    if (!b.triggerOnly) {
                        res.subGoals.push_back(NavSubGoal{
                            NavActionKind::Break, b.entId, b.bspIndex, b.center,
                            BspActivationMethod::Shoot, b.health / std::max(30.0f, opts.botDps),
                            b.targetname.empty() ? "breakable" : b.targetname
                        });
                        res.subGoals.push_back(NavSubGoal{
                            NavActionKind::MoveTo, 0, -1, to, BspActivationMethod::Use, 0.0f, "goal"
                        });
                        return res;
                    }
                    if (!b.activators.empty() && depth < opts.maxSubGoalDepth &&
                        visitedBsp.insert(b.bspIndex).second) {
                        if (const auto* act = PickBestActivator(g, world, from, b.activators, visitedBsp)) {
                            const auto* btn = FindWorldButton(g, world, act->activatorBspIndex);
                            const int btnEnt = btn ? btn->entId : 0;
                            NavPlanResult sub = PlanPathInternal(
                                g, world, from, act->activatorPos, opts, useEngineTraces, depth + 1, visitedBsp);
                            if (!sub.waypoints.empty()) {
                                res.waypoints = std::move(sub.waypoints);
                            } else {
                                res.waypoints = {act->activatorPos};
                            }
                            for (const auto& sg : sub.subGoals) {
                                if (sg.action != NavActionKind::MoveTo) {
                                    res.subGoals.push_back(sg);
                                }
                            }
                            res.subGoals.push_back(NavSubGoal{
                                NavActionKind::Press, btnEnt, act->activatorBspIndex, act->activatorPos,
                                act->method, act->totalDelaySec,
                                act->activatorTargetname.empty() ? act->activatorClassname : act->activatorTargetname
                            });
                            res.subGoals.push_back(NavSubGoal{
                                NavActionKind::WaitOpen, b.entId, b.bspIndex, b.center,
                                BspActivationMethod::Trigger, act->totalDelaySec, b.targetname
                            });
                            return res;
                        }
                    }
                }
            }
        } else if (e.kind == NavEdgeKind::Vehicle) {
            auto vIt = g.vehicleByBsp.find(e.linkedBspIndex);
            if (vIt != g.vehicleByBsp.end()) {
                const auto& v = world.vehicles[vIt->second];
                const bool aboard =
                    (opts.currentGroundEnt > 0 && opts.currentGroundEnt == v.entId) ||
                    PointInsideAabb(from, v.safeDeckWorldMin, v.safeDeckWorldMax, 24.0f);
                if (aboard) {
                    if (!v.hasDeparted && !v.activators.empty()) {
                        for (const auto& act : v.activators) {
                            if (act.activatorPos.distTo(v.liveOrigin) <= 220.0f) {
                                const auto* btn = FindWorldButton(g, world, act.activatorBspIndex);
                                if (!btn || btn->isUsable) {
                                    res.subGoals.push_back(NavSubGoal{
                                        NavActionKind::Press, btn ? btn->entId : 0, act.activatorBspIndex,
                                        act.activatorPos, act.method, act.totalDelaySec, act.activatorTargetname
                                    });
                                    break;
                                }
                            }
                        }
                    }
                    res.subGoals.push_back(NavSubGoal{
                        NavActionKind::Ride, v.entId, v.bspIndex, v.boardPoint,
                        BspActivationMethod::Use, 0.0f, v.targetname
                    });
                } else {
                    res.subGoals.push_back(NavSubGoal{
                        NavActionKind::Board, v.entId, v.bspIndex, v.boardPoint,
                        BspActivationMethod::Use, from.distTo(v.boardPoint), v.targetname
                    });
                    res.subGoals.push_back(NavSubGoal{
                        NavActionKind::Ride, v.entId, v.bspIndex, v.finalDestination,
                        BspActivationMethod::Use, 0.0f, v.targetname
                    });
                }
                return res;
            }
        } else if (e.kind == NavEdgeKind::Teleport) {
            auto tpIt = g.teleportByBsp.find(e.linkedBspIndex);
            if (tpIt != g.teleportByBsp.end()) {
                const auto& tp = world.teleports[tpIt->second];
                if (tp.isActive) {
                    res.subGoals.push_back(NavSubGoal{
                        NavActionKind::Teleport, tp.entId, tp.triggerBspIndex, tp.triggerOrigin,
                        BspActivationMethod::Touch, from.distTo(tp.triggerOrigin),
                        tp.destName.empty() ? tp.targetname : tp.destName
                    });
                    res.subGoals.push_back(NavSubGoal{
                        NavActionKind::MoveTo, 0, -1, to, BspActivationMethod::Use, 0.0f, "goal"
                    });
                    return res;
                }
            }
        }

        res.waypoints.push_back(destNodePos);
    }

    res.waypoints.push_back(to);
    res.subGoals.push_back(NavSubGoal{
        NavActionKind::MoveTo, 0, -1, to, BspActivationMethod::Use, bestGoalTotalCost, "goal"
    });
    return res;
}

NavGraphStats ComputeStats(const NavGraph& g) {
    NavGraphStats st{};
    st.mapName = g.mapName;
    st.nodeCount = static_cast<int>(g.nodes.size());
    st.edgeCount = static_cast<int>(g.edges.size());
    for (const auto& e : g.edges) {
        switch (e.kind) {
            case NavEdgeKind::Door: ++st.doorEdges; break;
            case NavEdgeKind::Breakable: ++st.breakableEdges; break;
            case NavEdgeKind::Vehicle: ++st.vehicleEdges; break;
            case NavEdgeKind::Teleport: ++st.teleportEdges; break;
            case NavEdgeKind::Ladder: ++st.ladderEdges; break;
            default: break;
        }
    }
    return st;
}

} // namespace

void BuildFromMap() {
    g_graph = BuildGraphInternal(bsp::GetCurrent(), bot_world::GetSnapshot(), true);
}

void Clear() {
    g_graph = NavGraph{};
}

NavPlanResult PlanPath(const Vec3& from, const Vec3& to, const NavQueryOptions& opts) {
    std::unordered_set<int> visitedBsp;
    return PlanPathInternal(g_graph, bot_world::GetSnapshot(), from, to, opts, true, 0, visitedBsp);
}

NavGraphStats GetStats() {
    return ComputeStats(g_graph);
}

NavPlanResult PlanSyntheticPath(const BspMapData& bspData,
                                const bot_world::WorldSnapshot& world,
                                const Vec3& from,
                                const Vec3& to,
                                const NavQueryOptions& opts) {
    const NavGraph synGraph = BuildGraphInternal(bspData, world, false);
    std::unordered_set<int> visitedBsp;
    return PlanPathInternal(synGraph, world, from, to, opts, false, 0, visitedBsp);
}

} // namespace reze::bot_nav

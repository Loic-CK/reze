#include "bot_nav_private.h"

namespace reze::bot_nav {

#ifdef REZE_BOT_SPLIT_BUILD
namespace bot_nav_private {
#else
namespace {
#endif

void ApplyLearnedRoutes(NavGraph& g, const bot_world::WorldSnapshot& world, bool live) {
    if (!g.built) return;
    g.nodes.resize(g.baseNodes);
    g.edges.resize(g.baseEdges);
    g.adj.assign(g.baseNodes, {});
    for (size_t i = 0; i < g.edges.size(); ++i) {
        g.edges[i].evidence.fill(-1);
        g.adj[g.edges[i].from].push_back(static_cast<int>(i));
    }
    QueryBudget budget;
    budget.traces = 8192;
    int promoted = 0;
    auto nearest = [&](const Vec3& p, float radius) {
        int best = -1;
        float bestDist = radius * radius;
        for (size_t i = 0; i < g.nodes.size(); ++i) {
            const float dist = (g.nodes[i].pos - p).lengthSq();
            if (dist < bestDist) { bestDist = dist; best = static_cast<int>(i); }
        }
        return best;
    };
    auto remember = [&](NavEdge& edge, int route) {
        for (int& slot : edge.evidence) {
            if (slot == route) return;
            if (slot < 0) { slot = route; return; }
        }
    };
    auto endpoint = [&](const Vec3& p, int route) {
        int n = nearest(p, 16);
        if (n >= 0) return n;
        const int neighbor = nearest(p, 160);
        n = AddNode(g, p, 0, false, -1, 0);
        if (n >= 0) g.nodes[n].learnedRoute = route;
        if (n >= 0 && neighbor >= 0 &&
            FeasibleMotion(g, world, p, g.nodes[neighbor].pos, NavEdgeKind::Walk, live, budget)) {
            const float dist = p.distTo(g.nodes[neighbor].pos);
            const size_t first = g.edges.size();
            AddEdge(g, n, neighbor, NavEdgeKind::Walk, dist, -1, 0);
            AddEdge(g, neighbor, n, NavEdgeKind::Walk, dist, -1, 0);
            for (size_t i = first; i < g.edges.size(); ++i) {
                g.edges[i].learned = true;
                remember(g.edges[i], route);
            }
        }
        return n;
    };
    for (size_t i = 0; i < g_learnedRoutes.size(); ++i) {
        const auto& route = g_learnedRoutes[i];
        const int nearFrom = nearest(route.from, 72);
        const int nearTo = nearest(route.to, 72);
        bool matched = false;
        if (nearFrom >= 0 && nearTo >= 0) {
            for (int eid : g.adj[nearFrom]) {
                NavEdge& edge = g.edges[eid];
                if (edge.to == nearTo && edge.kind == route.kind) {
                    remember(edge, static_cast<int>(i));
                    matched = true;
                }
            }
        }
        if (matched || route.rounds < 2 || route.weight <= 0 || route.hazard >= 5 ||
            promoted >= 256 || budget.traces < 128 ||
            g.nodes.size() + 2 > kMaxNodes || g.edges.size() + 5 > kMaxEdges) continue;
        // Special portals are never invented from samples. They can only bias a
        // matching parsed edge, whose live activation/destination is checked above.
        if (route.kind == NavEdgeKind::Teleport || route.kind == NavEdgeKind::Vehicle ||
            route.kind == NavEdgeKind::Door || route.kind == NavEdgeKind::Breakable) continue;
        if (!FeasibleMotion(g, world, route.from, route.to, route.kind, live, budget)) continue;
        const int from = endpoint(route.from, static_cast<int>(i));
        const int to = endpoint(route.to, static_cast<int>(i));
        if (from < 0 || to < 0 || from == to ||
            !FeasibleMotion(g, world, g.nodes[from].pos, g.nodes[to].pos, route.kind, live, budget)) continue;
        const size_t index = g.edges.size();
        AddEdge(g, from, to, route.kind, route.from.distTo(route.to), -1, 0);
        if (g.edges.size() > index) {
            g.edges[index].learned = true;
            remember(g.edges[index], static_cast<int>(i));
            ++promoted;
        }
    }
}
#ifdef REZE_BOT_SPLIT_BUILD
} // namespace bot_nav_private
#else
} // namespace
#endif

#ifdef REZE_BOT_SPLIT_BUILD
using namespace bot_nav_private;
#endif

void BuildFromMap() {
    g_graph = BuildGraphInternal(bsp::GetCurrent(), bot_world::GetSnapshot(), true);
    ApplyLearnedRoutes(g_graph, bot_world::GetSnapshot(), true);
}

void Clear() {
    g_graph = NavGraph{};
    g_learnedRoutes.clear();
}

void SetLearnedRoutes(const std::vector<LearnedRoute>& routes) {
    g_learnedRoutes.clear();
    g_learnedRoutes.reserve(std::min(routes.size(), kMaxLearnedRoutes));
    for (size_t i = 0; i < std::min(routes.size(), kMaxLearnedRoutes); ++i) {
        const auto& route = routes[i];
        if (!FinitePoint(route.from) || !FinitePoint(route.to) || route.stage < 0 ||
            route.rounds < 0 || !std::isfinite(route.weight) || !std::isfinite(route.hazard) ||
            static_cast<int>(route.kind) < 0 || static_cast<int>(route.kind) > 9) continue;
        LearnedRoute clean = route;
        clean.weight = std::clamp(clean.weight, 0.0f, 12.0f);
        clean.hazard = std::clamp(clean.hazard, 0.0f, 10.0f);
        g_learnedRoutes.push_back(clean);
    }
    ApplyLearnedRoutes(g_graph, bot_world::GetSnapshot(), true);
}

NavPlanResult PlanPath(const Vec3& from, const Vec3& to, const NavQueryOptions& opts) {
    std::unordered_set<int> visitedBsp;
    QueryBudget budget{512, 4000, 4, {}};
    return PlanPathInternal(g_graph, bot_world::GetSnapshot(), from, to, opts, true, 0, visitedBsp, budget);
}

NavGraphStats GetStats() {
    return ComputeStats(g_graph);
}

std::vector<NavProgressionTarget> GetProgressionTargets() {
    return g_graph.progressionTargets;
}

Vec3 PickRoamTarget(const Vec3& from) {
    if (g_graph.nodes.empty()) {
        return from;
    }

    int startId = -1;
    float bestMetric = kInfCost;
    for (size_t i = 0; i < g_graph.nodes.size(); ++i) {
        const auto& n = g_graph.nodes[i];
        if (!n.isGrid) continue;
        if (i < g_graph.spawnDist.size() && g_graph.spawnDist[i] >= kInfCost * 0.5f) continue;
        const float d2D = std::hypot(n.pos.x - from.x, n.pos.y - from.y);
        const float metric = d2D + std::fabs(n.pos.z - from.z) * 4.0f;
        if (metric < bestMetric) {
            bestMetric = metric;
            startId = static_cast<int>(i);
        }
    }

    std::vector<Vec3> candidates;
    std::vector<Vec3> fallback;
    if (startId >= 0) {
        std::queue<int> q;
        std::unordered_set<int> visited;
        q.push(startId);
        visited.insert(startId);

        while (!q.empty() && visited.size() < 64) {
            const int u = q.front();
            q.pop();
            const Vec3& pU = g_graph.nodes[static_cast<size_t>(u)].pos;
            for (int eid : g_graph.adj[static_cast<size_t>(u)]) {
                const NavEdge& e = g_graph.edges[static_cast<size_t>(eid)];
                if (visited.count(e.to) > 0) continue;
                if (e.kind != NavEdgeKind::Walk && e.kind != NavEdgeKind::Jump &&
                    e.kind != NavEdgeKind::Crouch && e.kind != NavEdgeKind::Swim &&
                    e.kind != NavEdgeKind::Ladder) {
                    continue;
                }
                const Vec3& pV = g_graph.nodes[static_cast<size_t>(e.to)].pos;
                const float dz = pV.z - pU.z;
                const bool vInWater = InsideAnyAabb(pV, g_graph.waterBoxes, 32.0f);
                if (dz < -96.0f && !vInWater) continue;

                visited.insert(e.to);
                q.push(e.to);
                const float d = from.distTo(pV);
                if (d >= 220.0f && d <= 1200.0f) {
                    candidates.push_back(pV);
                } else if (d >= 110.0f) {
                    fallback.push_back(pV);
                }
                if (visited.size() >= 64) break;
            }
        }
    }

    const auto& pool = !candidates.empty() ? candidates : fallback;
    if (!pool.empty()) {
        g_roamSeed = g_roamSeed * 1664525u + 1013904223u;
        return pool[g_roamSeed % pool.size()];
    }
    return from;
}

NavPlanResult PlanSyntheticPath(const BspMapData& bspData,
                                const bot_world::WorldSnapshot& world,
                                const Vec3& from,
                                const Vec3& to,
                                const NavQueryOptions& opts) {
    NavGraph synGraph = BuildGraphInternal(bspData, world, false);
    ApplyLearnedRoutes(synGraph, world, false);
    std::unordered_set<int> visitedBsp;
    QueryBudget budget;
    return PlanPathInternal(synGraph, world, from, to, opts, false, 0, visitedBsp, budget);
}

} // namespace reze::bot_nav

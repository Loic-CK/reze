#include "bot_nav_private.h"

namespace reze::bot_nav {

#ifdef REZE_BOT_SPLIT_BUILD
namespace bot_nav_private {
#else
namespace {
#endif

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
            if (it == g.doorByBsp.end() || it->second >= world.doors.size()) return kInfCost;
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
            if (it == g.breakableByBsp.end() || it->second >= world.breakables.size()) return kInfCost;
            const auto& b = world.breakables[it->second];
            if (b.kind == BspBreakableKind::DenialBridge) return b.isBroken ? kInfCost : edge.baseCost;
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
            if (!tp.isActive || !tp.hasDestination ||
                !PointInsideAabb(pU, tp.absMin, tp.absMax, 24) ||
                pV.distTo(tp.destOrigin) > 72) return kInfCost;
            if (opts.isZombie && queryFrom.distTo(queryTo) > 1200.0f) {
                return 10.0f;
            }
            return 80.0f;
        }
        case NavEdgeKind::Walk:
            return opts.preferFlank ? (edge.baseCost * 1.15f) : edge.baseCost;
        case NavEdgeKind::Swim:
            return opts.preferWaterEdges ? edge.baseCost * 0.72f : edge.baseCost;
        case NavEdgeKind::Jump:
        case NavEdgeKind::Crouch:
            return edge.baseCost + 18.0f;
        case NavEdgeKind::DoubleJump:
            return opts.allowDoubleJump ? edge.baseCost + 36.0f : kInfCost;
        case NavEdgeKind::Ladder:
        default:
            return edge.baseCost;
    }
}

float EvidenceCost(const NavEdge& edge, float cost, const NavQueryOptions& opts) {
    bool eligible = !edge.learned;
    float weight = 0, hazard = 0;
    for (int index : edge.evidence) {
        if (index < 0 || static_cast<size_t>(index) >= g_learnedRoutes.size()) continue;
        const auto& route = g_learnedRoutes[index];
        if (route.stage != opts.stage || route.isZombie != opts.isZombie) continue;
        if (edge.learned && route.rounds < 2) continue;
        eligible = true;
        weight = std::max(weight, route.weight);
        hazard = std::max(hazard, route.hazard);
    }
    if (!eligible || cost >= kInfCost * 0.5f) return kInfCost;
    return cost * std::clamp(1.0f - weight * 0.025f + hazard * 0.1f, 0.70f, 2.0f);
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

void SmoothWalkWaypoints(const NavGraph& g,
                         const bot_world::WorldSnapshot& world,
                         const Vec3& from,
                         std::vector<Vec3>& ioWaypoints,
                         std::vector<NavEdgeKind>& ioKinds,
                         std::vector<bool>& ioNarrow,
                         QueryBudget& budget) {
    if (ioWaypoints.size() < 3) return;
    std::vector<Vec3> smoothed;
    smoothed.reserve(ioWaypoints.size());
    std::vector<NavEdgeKind> kinds;
    std::vector<bool> narrow;

    Vec3 cur = from;
    size_t i = 0;
    while (i < ioWaypoints.size()) {
        size_t bestJ = i;
        size_t maxLookahead = i;
        while (maxLookahead + 1 < ioWaypoints.size() && maxLookahead < i + 4 &&
               !ioNarrow[maxLookahead] &&
               !ioNarrow[maxLookahead + 1] &&
               ioKinds[maxLookahead] == NavEdgeKind::Walk && ioKinds[maxLookahead + 1] == NavEdgeKind::Walk) {
            ++maxLookahead;
        }
        for (size_t j = maxLookahead; j > i; --j) {
            const Vec3& cand = ioWaypoints[j];
            if (std::fabs(cand.z - cur.z) > 24.0f) continue;
            if (cur.distTo(cand) > 512.0f) continue;

            if (budget.traces < 32) break;
            if (FeasibleMotion(g, world, cur, cand, NavEdgeKind::Walk, true, budget)) {
                bestJ = j;
                break;
            }
        }
        smoothed.push_back(ioWaypoints[bestJ]);
        kinds.push_back(ioKinds[bestJ]);
        narrow.push_back(ioNarrow[bestJ]);
        cur = ioWaypoints[bestJ];
        i = bestJ + 1;
    }
    ioWaypoints.swap(smoothed);
    ioKinds.swap(kinds);
    ioNarrow.swap(narrow);
}

ActiveBlockers BuildActiveBlockers(const NavGraph& g, const bot_world::WorldSnapshot& world, bool useEngineTraces) {
    ActiveBlockers ab;
    auto pushBox = [&](const Vec3& min, const Vec3& max, float margin, NavEdgeKind kind, int bsp, int ent, bool isWall) {
        const Vec3 lo{min.x - margin, min.y - margin, min.z - margin};
        const Vec3 hi{max.x + margin, max.y + margin, max.z + margin};
        if (!ab.hasAny) {
            ab.allMin = lo;
            ab.allMax = hi;
            ab.hasAny = true;
        } else {
            ab.allMin.x = std::min(ab.allMin.x, lo.x);
            ab.allMin.y = std::min(ab.allMin.y, lo.y);
            ab.allMin.z = std::min(ab.allMin.z, lo.z);
            ab.allMax.x = std::max(ab.allMax.x, hi.x);
            ab.allMax.y = std::max(ab.allMax.y, hi.y);
            ab.allMax.z = std::max(ab.allMax.z, hi.z);
        }
        ab.boxes.push_back(BlockerBox{min, max, lo, hi, margin, kind, bsp, ent, isWall});
    };

    if (!useEngineTraces) {
        for (const auto& w : g.syntheticWalls) {
            pushBox(w.min, w.max, 4.0f, NavEdgeKind::Walk, -1, 0, true);
        }
    }
    for (const auto& d : world.doors) {
        if (!d.isBlocking) continue;
        pushBox(d.absMin, d.absMax, 8.0f, NavEdgeKind::Door, d.bspIndex, d.entId, false);
    }
    for (const auto& brk : world.breakables) {
        if (brk.kind == BspBreakableKind::Boss) continue;
        if (brk.kind == BspBreakableKind::DenialBridge) {
            if (brk.isBroken) {
                pushBox(brk.absMin, brk.absMax, 40.0f, NavEdgeKind::Walk, -1, 0, true);
            }
            continue;
        }
        if (brk.isBroken || !brk.isBlocking) continue;
        pushBox(brk.absMin, brk.absMax, 8.0f, NavEdgeKind::Breakable, brk.bspIndex, brk.entId, false);
    }
    return ab;
}

NavEdge ResolveEdge(const ActiveBlockers& ab, const NavGraph& g, const NavEdge& edge) {
    NavEdge result = edge;
    if (!ab.hasAny || edge.kind == NavEdgeKind::Vehicle || edge.kind == NavEdgeKind::Teleport) {
        return result;
    }
    const Vec3& a = g.nodes[static_cast<size_t>(edge.from)].pos;
    const Vec3& b = g.nodes[static_cast<size_t>(edge.to)].pos;
    const float segMinX = std::min(a.x, b.x), segMaxX = std::max(a.x, b.x);
    const float segMinY = std::min(a.y, b.y), segMaxY = std::max(a.y, b.y);
    const float segMinZ = std::min(a.z, b.z), segMaxZ = std::max(a.z, b.z);
    if (segMaxX < ab.allMin.x || segMinX > ab.allMax.x ||
        segMaxY < ab.allMin.y || segMinY > ab.allMax.y ||
        segMaxZ < ab.allMin.z || segMinZ > ab.allMax.z) {
        return result;
    }
    for (const auto& box : ab.boxes) {
        if (segMaxX < box.lo.x || segMinX > box.hi.x ||
            segMaxY < box.lo.y || segMinY > box.hi.y ||
            segMaxZ < box.lo.z || segMinZ > box.hi.z) {
            continue;
        }
        if (SegmentIntersectsAabb(a, b, box.min, box.max, box.margin)) {
            if (box.isWall) {
                result.baseCost = kInfCost;
            } else {
                result.kind = box.kind;
                result.linkedBspIndex = box.bspIndex;
                result.linkedEntId = box.entId;
            }
            return result;
        }
    }
    return result;
}

NavPlanResult PlanPathInternal(const NavGraph& g,
                               const bot_world::WorldSnapshot& world,
                               const Vec3& from,
                               const Vec3& to,
                               const NavQueryOptions& opts,
                               bool useEngineTraces,
                               int depth,
                               std::unordered_set<int>& visitedBsp,
                               QueryBudget& budget) {
    NavPlanResult res{};
    if (!g.built || !FinitePoint(from) || !FinitePoint(to) || --budget.plans < 0 ||
        budget.traces < 0 || !std::isfinite(opts.botDps) || opts.botDps <= 0 ||
        opts.stage < 0) return res;

    const float directDist = from.distTo(to);
    // Longer shortcuts must compete with cheap portals and learned routes in Dijkstra.
    if (directDist <= 64.0f && FeasibleMotion(g, world, from, to, NavEdgeKind::Walk, useEngineTraces, budget)) {
        res.valid = true;
        res.totalCost = directDist;
        res.waypoints.push_back(to);
        res.waypointKinds.push_back(NavEdgeKind::Walk);
        res.waypointNarrow.push_back(false);
        res.subGoals.push_back({NavActionKind::MoveTo, 0, -1, to, BspActivationMethod::Use, directDist, "direct"});
        return res;
    }
    if (g.nodes.empty()) return res;

    const int nNodes = static_cast<int>(g.nodes.size());

    struct EndpointCand {
        int nodeId;
        float dist;
        NavEdgeKind kind;
    };
    auto gatherEndpointCands = [&](const Vec3& pt, bool isStart, float maxRad) {
        struct RawCand {
            int nodeId;
            float dist;
        };
        std::vector<RawCand> raw;
        raw.reserve(32);
        for (int i = 0; i < nNodes; ++i) {
            const int learned = g.nodes[i].learnedRoute;
            if (learned >= 0 && (g_learnedRoutes[learned].stage != opts.stage ||
                                g_learnedRoutes[learned].isZombie != opts.isZombie)) continue;
            const Vec3& np = g.nodes[static_cast<size_t>(i)].pos;
            const float d = isStart ? pt.distTo(np) : np.distTo(pt);
            if (d > maxRad) continue;
            if (useEngineTraces && !(InsideAnyAabb(pt, g.ladders, 48) && InsideAnyAabb(np, g.ladders, 48)) &&
                !(IsWaterPoint(g, pt) && IsWaterPoint(g, np))) {
                if (isStart) {
                    if (np.z - pt.z > 64.0f || pt.z - np.z > 112.0f) continue;
                } else {
                    if (pt.z - np.z > 72.0f || np.z - pt.z > 128.0f) continue;
                }
            }
            raw.push_back({i, d});
        }
        std::sort(raw.begin(), raw.end(), [](const RawCand& a, const RawCand& b) {
            return a.dist < b.dist;
        });

        std::vector<EndpointCand> cands;
        const size_t maxTest = std::min<size_t>(raw.size(), useEngineTraces ? 8 : 16);
        const size_t maxCands = useEngineTraces ? 2 : 4;
        for (size_t idx = 0; idx < maxTest && cands.size() < maxCands; ++idx) {
            const int i = raw[idx].nodeId;
            const float d = raw[idx].dist;
            const Vec3& np = g.nodes[static_cast<size_t>(i)].pos;
            const Vec3& segA = isStart ? pt : np;
            const Vec3& segB = isStart ? np : pt;
            const bool bothLadder = InsideAnyAabb(segA, g.ladders, 48.0f) && InsideAnyAabb(segB, g.ladders, 48.0f);
            const bool bothWater = IsWaterSegment(g, segA, segB);
            for (NavEdgeKind kind : {bothWater ? NavEdgeKind::Swim : NavEdgeKind::Walk,
                                     NavEdgeKind::Crouch, NavEdgeKind::Ladder,
                                     bothWater ? NavEdgeKind::Walk : NavEdgeKind::Swim}) {
                if (kind == NavEdgeKind::Ladder && !bothLadder) continue;
                if (kind == NavEdgeKind::Swim && !bothWater) continue;
                if (FeasibleMotion(g, world, segA, segB, kind, useEngineTraces, budget)) {
                    cands.push_back({i, d, kind});
                    break;
                }
            }
        }
        return cands;
    };

    const float initialRad = useEngineTraces ? 280.0f : 700.0f;
    const float fallbackRad = useEngineTraces ? 560.0f : 700.0f;
    std::vector<EndpointCand> startCands = gatherEndpointCands(from, true, initialRad);
    if (startCands.empty() && fallbackRad > initialRad) {
        startCands = gatherEndpointCands(from, true, fallbackRad);
    }
    std::vector<EndpointCand> goalCands = gatherEndpointCands(to, false, initialRad);
    if (goalCands.empty() && fallbackRad > initialRad) {
        goalCands = gatherEndpointCands(to, false, fallbackRad);
    }

    if (startCands.empty() || budget.traces < 0) return res;

    const ActiveBlockers activeBlockers = BuildActiveBlockers(g, world, useEngineTraces);
    const bool hasActiveTeleport = opts.allowTeleports &&
        std::any_of(world.teleports.begin(), world.teleports.end(), [](const auto& tp) {
            return tp.isActive && tp.hasDestination;
        });
    const bool hasActiveVehicle = opts.allowVehicles &&
        std::any_of(world.vehicles.begin(), world.vehicles.end(), [](const auto& v) {
            return v.valid && !v.reachedDestination;
        });
    const float hScale = (!hasActiveTeleport && !hasActiveVehicle && !goalCands.empty())
        ? (opts.preferWaterEdges ? 0.65f : (g_learnedRoutes.empty() ? 0.95f : 0.68f))
        : 0.0f;

    std::unordered_map<int, EndpointCand> goalMap;
    for (const auto& gc : goalCands) {
        goalMap[gc.nodeId] = gc;
    }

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
        if (sc.dist < gScore[static_cast<size_t>(sc.nodeId)]) {
            gScore[static_cast<size_t>(sc.nodeId)] = sc.dist;
            parentNode[static_cast<size_t>(sc.nodeId)] = -1;
            parentEdge[static_cast<size_t>(sc.nodeId)] = -1;
            const float h = hScale > 0.0f ? hScale * g.nodes[static_cast<size_t>(sc.nodeId)].pos.distTo(to) : 0.0f;
            open.push({sc.dist + h, sc.nodeId});
        }
    }

    int bestGoalNode = -1;
    float bestGoalTotalCost = kInfCost;
    int frontierNode = startCands[0].nodeId;
    float frontierGoalDist = g.nodes[static_cast<size_t>(frontierNode)].pos.distTo(to);

    while (!open.empty() && budget.expansions > 0) {
        const OpenItem cur = open.top();
        open.pop();
        const int u = cur.node;
        if (closed[static_cast<size_t>(u)]) continue;
        if (cur.f >= bestGoalTotalCost) break;
        --budget.expansions;
        closed[static_cast<size_t>(u)] = true;

        const float dToGoal = g.nodes[static_cast<size_t>(u)].pos.distTo(to);
        if (dToGoal < frontierGoalDist) {
            frontierGoalDist = dToGoal;
            frontierNode = u;
        }

        auto gIt = goalMap.find(u);
        if (gIt != goalMap.end()) {
            const float total = gScore[static_cast<size_t>(u)] + gIt->second.dist;
            if (total < bestGoalTotalCost) {
                bestGoalTotalCost = total;
                bestGoalNode = u;
            }
        }

        for (int eid : g.adj[static_cast<size_t>(u)]) {
            const NavEdge& raw = g.edges[static_cast<size_t>(eid)];
            if (closed[static_cast<size_t>(raw.to)]) continue;
            if (budget.invalidEdges.count(eid)) continue;
            const NavEdge e = ResolveEdge(activeBlockers, g, raw);
            if (visitedBsp.count(e.linkedBspIndex)) continue;
            const float ec = EvidenceCost(e, EvaluateEdgeCost(g, world, e, from, to, opts), opts);
            if (ec >= kInfCost * 0.5f) continue;

            const float candG = gScore[static_cast<size_t>(u)] + ec;
            if (candG < gScore[static_cast<size_t>(e.to)]) {
                gScore[static_cast<size_t>(e.to)] = candG;
                parentNode[static_cast<size_t>(e.to)] = u;
                parentEdge[static_cast<size_t>(e.to)] = eid;
                const float h = hScale > 0.0f ? hScale * g.nodes[static_cast<size_t>(e.to)].pos.distTo(to) : 0.0f;
                open.push({candG + h, e.to});
            }
        }
    }

    if (bestGoalNode < 0) {
        if (frontierNode < 0 || frontierGoalDist >= directDist - 24 ||
            g.nodes[frontierNode].pos.distTo(from) < 24) return res;
        bestGoalNode = frontierNode;
        bestGoalTotalCost = gScore[frontierNode];
        res.partial = true;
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

    // Validate only unverified/learned segments, not static flood-fill edges. Failed segments
    // are excluded from bounded replans, including all recursive causal queries.
    for (int eid : edgeSeq) {
        const NavEdge& orig = g.edges[static_cast<size_t>(eid)];
        const NavEdge e = ResolveEdge(activeBlockers, g, orig);
        if (e.kind == NavEdgeKind::Vehicle || e.kind == NavEdgeKind::Teleport) continue;
        if (orig.verifiedStatic && e.kind == orig.kind) continue;
        NavEdgeKind kind = e.kind;
        if (kind == NavEdgeKind::Door || kind == NavEdgeKind::Breakable) {
            bool wall;
            int bsp, ent;
            ClassifySegment(g, world, g.nodes[e.from].pos, g.nodes[e.to].pos, false, wall, kind, bsp, ent);
            if (kind == NavEdgeKind::Door || kind == NavEdgeKind::Breakable) continue;
        }
        if (!FeasibleMotion(g, world, g.nodes[e.from].pos, g.nodes[e.to].pos, kind, useEngineTraces, budget)) {
            budget.invalidEdges.insert(eid);
            return PlanPathInternal(g, world, from, to, opts, useEngineTraces, depth, visitedBsp, budget);
        }
    }

    res.valid = true;
    res.totalCost = bestGoalTotalCost;
    auto smooth = [&] {
        if (useEngineTraces) SmoothWalkWaypoints(g, world, from, res.waypoints, res.waypointKinds,
                                                 res.waypointNarrow, budget);
    };

    if (!nodeSeq.empty()) {
        res.waypoints.push_back(g.nodes[static_cast<size_t>(nodeSeq[0])].pos);
        auto start = std::find_if(startCands.begin(), startCands.end(),
                                 [&](const EndpointCand& candidate) { return candidate.nodeId == nodeSeq[0]; });
        res.waypointKinds.push_back(start != startCands.end() ? start->kind : NavEdgeKind::Walk);
        res.waypointNarrow.push_back(g.nodes[static_cast<size_t>(nodeSeq[0])].isNarrow);
    }

    for (size_t i = 0; i < edgeSeq.size(); ++i) {
        const NavEdge e = ResolveEdge(activeBlockers, g, g.edges[static_cast<size_t>(edgeSeq[i])]);
        const Vec3& destNodePos = g.nodes[static_cast<size_t>(e.to)].pos;

        if (e.kind == NavEdgeKind::Door) {
            auto dIt = g.doorByBsp.find(e.linkedBspIndex);
            if (dIt != g.doorByBsp.end()) {
                const auto& d = world.doors[dIt->second];
                if (d.isBlocking) {
                    if (d.isMoving) {
                        smooth();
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
                        smooth();
                        res.subGoals.push_back(NavSubGoal{
                            NavActionKind::Press, d.entId, d.bspIndex, d.center,
                            BspActivationMethod::Use, 1.0f, d.targetname
                        });
                        res.subGoals.push_back(NavSubGoal{
                            NavActionKind::MoveTo, 0, -1, to, BspActivationMethod::Use, 0.0f, "goal"
                        });
                        return res;
                    }
                    if (!d.activators.empty() && depth < std::clamp(opts.maxSubGoalDepth, 0, 6) &&
                        visitedBsp.insert(d.bspIndex).second) {
                        if (const auto* act = PickBestActivator(g, world, from, d.activators, visitedBsp)) {
                            const auto* btn = FindWorldButton(g, world, act->activatorBspIndex);
                            NavPlanResult sub = PlanPathInternal(
                                g, world, from, act->activatorPos, opts, useEngineTraces, depth + 1, visitedBsp, budget);
                            if (!sub.valid || sub.partial) return sub;
                            res.waypoints = std::move(sub.waypoints);
                            res.waypointKinds = std::move(sub.waypointKinds);
                            res.waypointNarrow = std::move(sub.waypointNarrow);
                            for (const auto& sg : sub.subGoals) {
                                if (sg.action != NavActionKind::MoveTo) res.subGoals.push_back(sg);
                            }
                            res.subGoals.push_back(NavSubGoal{
                                NavActionKind::Press, btn ? btn->entId : 0, act->activatorBspIndex, act->activatorPos,
                                act->method, act->totalDelaySec,
                                act->activatorTargetname.empty() ? act->activatorClassname : act->activatorTargetname
                            });
                            res.subGoals.push_back(NavSubGoal{
                                NavActionKind::MoveTo, 0, -1, to, BspActivationMethod::Use, 0.0f, "goal"
                            });
                            return res;
                        }
                    }
                    return NavPlanResult{};
                }
            }
        } else if (e.kind == NavEdgeKind::Breakable) {
            auto bIt = g.breakableByBsp.find(e.linkedBspIndex);
            if (bIt != g.breakableByBsp.end()) {
                const auto& b = world.breakables[bIt->second];
                if (!b.isBroken && b.kind != BspBreakableKind::DenialBridge) {
                    if (!b.triggerOnly) {
                        smooth();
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
                    if (!b.activators.empty() && depth < std::clamp(opts.maxSubGoalDepth, 0, 6) &&
                        visitedBsp.insert(b.bspIndex).second) {
                        if (const auto* act = PickBestActivator(g, world, from, b.activators, visitedBsp)) {
                            const auto* btn = FindWorldButton(g, world, act->activatorBspIndex);
                            const int btnEnt = btn ? btn->entId : 0;
                            NavPlanResult sub = PlanPathInternal(
                                g, world, from, act->activatorPos, opts, useEngineTraces, depth + 1, visitedBsp, budget);
                            if (!sub.valid || sub.partial) return sub;
                            res.waypoints = std::move(sub.waypoints);
                            res.waypointKinds = std::move(sub.waypointKinds);
                            res.waypointNarrow = std::move(sub.waypointNarrow);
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
                    return NavPlanResult{};
                }
            }
        } else if (e.kind == NavEdgeKind::Vehicle) {
            auto vIt = g.vehicleByBsp.find(e.linkedBspIndex);
            if (vIt != g.vehicleByBsp.end()) {
                const auto& v = world.vehicles[vIt->second];
                const bool aboard =
                    (opts.currentGroundEnt > 0 && opts.currentGroundEnt == v.entId) ||
                    PointInsideAabb(from, v.safeDeckWorldMin, v.safeDeckWorldMax, 24.0f);
                smooth();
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
                    smooth();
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
        res.waypointKinds.push_back(e.kind);
        res.waypointNarrow.push_back(g.nodes[static_cast<size_t>(e.to)].isNarrow);
    }

    if (!res.partial) {
        res.waypoints.push_back(to);
        res.waypointKinds.push_back(goalMap.at(bestGoalNode).kind);
        res.waypointNarrow.push_back(g.nodes[static_cast<size_t>(bestGoalNode)].isNarrow);
    }
    smooth();
    res.subGoals.push_back(NavSubGoal{
        NavActionKind::MoveTo, 0, -1, res.partial ? g.nodes[bestGoalNode].pos : to,
        BspActivationMethod::Use, bestGoalTotalCost, res.partial ? "frontier" : "goal"
    });
    return res;
}

NavGraphStats ComputeStats(const NavGraph& g) {
    NavGraphStats st{};
    st.mapName = g.mapName;
    st.nodeCount = static_cast<int>(g.nodes.size());
    st.edgeCount = static_cast<int>(g.edges.size());
    st.gridNodes = g.gridNodes;
    st.spawnReachableNodes = g.spawnReachableNodes;
    st.reachMin = g.reachMin;
    st.reachMax = g.reachMax;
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

#ifdef REZE_BOT_SPLIT_BUILD
} // namespace bot_nav_private
#else
} // namespace
#endif

} // namespace reze::bot_nav

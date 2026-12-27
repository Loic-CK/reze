#include "nav_flow.h"
#include "nav_io.h"

#include <algorithm>
#include <cmath>
#include <limits>

namespace reze::bot_brain {
namespace {
constexpr float kInf = std::numeric_limits<float>::infinity();
constexpr float kCongestionScale = 250;
constexpr float kLinkPenalty = 32;

float Penalty(const NavMeshFlowSoA& f, uint16_t u) {
    auto flags = f.polyFlags[u];
    bool barrier = flags & (BlockedDoor | BlockedBreakable);
    if ((flags & LethalHazard) || (!(flags & Passable) && !barrier)) return kInf;
    float cost = f.dynamicCost[u];
    if (!std::isfinite(cost) || cost < 0) return kInf;
    if (barrier && cost == 0) cost = 1000;
    return cost + f.congestion[u];
}

float Step(const NavMeshData& n, const NavMeshFlowSoA& f, uint16_t u, uint16_t v, uint16_t link) {
    float distance = n.polys[u].center.distTo(n.polys[v].center);
    const float bias = std::isfinite(f.ghostBias[u]) ? std::clamp(f.ghostBias[u], 0.75f, 1.0f) : 1.0f;
    return Penalty(f, u) + bias * (link == kInvalidLink
        ? distance * GetTerrainMultiplier(n.polys[u].area) : distance + kLinkPenalty);
}

void Begin(AStarScratch& s) {
    s.openCount = 0;
    if (++s.generation == 0) {
        s.openGen.fill(0);
        s.closedGen.fill(0);
        s.generation = 1;
    }
}

bool Earlier(const AStarScratch& s, uint16_t a, uint16_t b) {
    return s.fScore[a] < s.fScore[b] ||
        (s.fScore[a] == s.fScore[b] && s.tieSlot[a] < s.tieSlot[b]);
}

void Place(AStarScratch& s, uint16_t pos, uint16_t node) {
    s.openList[pos] = node;
    s.openPos[node] = pos;
}

void SiftUp(AStarScratch& s, uint16_t pos, uint16_t node) {
    while (pos) {
        uint16_t parent = static_cast<uint16_t>((pos - 1) / 2);
        if (!Earlier(s, node, s.openList[parent])) break;
        Place(s, pos, s.openList[parent]);
        pos = parent;
    }
    Place(s, pos, node);
}

void SiftDown(AStarScratch& s, uint16_t pos, uint16_t node) {
    while (2 * pos + 1 < s.openCount) {
        uint16_t child = static_cast<uint16_t>(2 * pos + 1);
        if (child + 1 < s.openCount && Earlier(s, s.openList[child+1], s.openList[child]))
            ++child;
        if (!Earlier(s, s.openList[child], node)) break;
        Place(s, pos, s.openList[child]);
        pos = child;
    }
    Place(s, pos, node);
}

void Push(AStarScratch& s, uint16_t i, float score) {
    if (s.openGen[i] != s.generation) {
        s.openGen[i] = s.generation;
        s.fScore[i] = score;
        s.tieSlot[i] = s.openCount;
        s.slotNode[s.openCount] = i;
        SiftUp(s, s.openCount++, i);
        return;
    }
    // A cheaper crossing can still increase the heuristic at the new entry point.
    float old = s.fScore[i];
    s.fScore[i] = score;
    if (score < old) SiftUp(s, s.openPos[i], i);
    else if (score > old) SiftDown(s, s.openPos[i], i);
}

uint16_t Pop(AStarScratch& s) {
    auto i = s.openList[0];
    s.closedGen[i] = s.generation;
    s.openGen[i] = 0;
    if (--s.openCount) {
        SiftDown(s, 0, s.openList[s.openCount]);
        // The last node in scan order inherits the vacant slot, improving its tie rank.
        auto last = s.slotNode[s.openCount];
        if (last != i) {
            s.slotNode[s.tieSlot[i]] = last;
            s.tieSlot[last] = s.tieSlot[i];
            SiftUp(s, s.openPos[last], last);
        }
    }
    return i;
}

void VisitNeighbors(const NavMeshData& n, uint16_t u, auto visit) {
    const auto& p = n.polys[u];
    for (int e = 0; e < p.vertCount; ++e)
        if (p.neighbors[e] < n.polyCount) visit(p.neighbors[e], kInvalidLink);
}

void OutgoingIndexed(const NavMeshData& n, const NavMeshFlowSoA& f, uint16_t u, auto visit) {
    VisitNeighbors(n, u, visit);
    for (auto j = f.firstOutLink[u]; j != kInvalidPoly; j = f.outLinks[j].next)
        visit(f.outLinks[j].to, f.outLinks[j].link);
}

void Outgoing(const NavMeshData& n, uint16_t u, auto visit) {
    VisitNeighbors(n, u, visit);
    for (uint16_t j = 0; j < n.offMeshCount; ++j) {
        const auto& l = n.offMeshLinks[j];
        if (l.startPoly == u) visit(l.endPoly, j);
        else if (l.bidirectional && l.endPoly == u) visit(l.startPoly, j);
    }
}

void MarkIncoming(NavMeshFlowSoA& f, uint16_t v) {
    for (auto j = f.firstIncoming[v]; j != kInvalidPoly; j = f.incoming[j].next)
        EnqueueDirtyPoly(f, f.incoming[j].from);
}

// A replacement route must reach a goal independently of the node being
// repaired. This also rejects stale branches cut off by an earlier invalidation.
bool Independent(const NavMeshFlowSoA& f, uint16_t u, uint16_t v) {
    for (int i = 0; i < f.polyCount && v < f.polyCount && v != u; ++i) {
        if (!std::isfinite(f.flowDist[v])) return false;
        if (f.isGoal[v]) return true;
        v = f.nextPoly[v];
    }
    return false;
}

float Cross(Vec3 a, Vec3 b) { return a.x*b.y - a.y*b.x; }

Vec3 Crossing(Vec3 from, Vec3 goal, Vec3 l, Vec3 r) {
    Vec3 d = goal-from, edge = r-l;
    float determinant = Cross(d, edge);
    float t = std::abs(determinant) > 1e-6f ? Cross(l-from,d)/determinant
        : ((goal-l).lengthSq() < (goal-r).lengthSq() ? 0.f : 1.f);
    return l + edge * std::clamp(t,0.f,1.f);
}
} // namespace

size_t SelectReachableGoals(const NavMeshData& nav, const Vec3* spawnPoints, size_t spawnCount,
                            const uint16_t* preferredGoals, size_t preferredCount,
                            uint16_t* outGoals, size_t maxGoals) {
    if (!nav.polyCount || nav.polyCount > kMaxPolys || !outGoals || !maxGoals) return 0;
    auto safe = [&](uint16_t p) {
        return p < nav.polyCount && (nav.polys[p].flags & Passable)
            && !(nav.polys[p].flags & LethalHazard);
    };

    // Multi-source Dijkstra using the same fixed-capacity frontier as the flow field.
    AStarScratch search;
    Begin(search);
    auto& dist = search.fScore;
    dist.fill(kInf);
    Vec3 avg{};
    for (size_t i = 0; spawnPoints && i < spawnCount; ++i) {
        avg = avg + spawnPoints[i];
        auto p = LocatePoly(nav, spawnPoints[i], 96.f);
        if (safe(p) && dist[p] != 0) Push(search, p, 0);
    }
    avg = spawnPoints && spawnCount ? avg * (1.f / float(spawnCount)) : nav.polys[0].center;
    const bool seeded = search.openCount != 0;
    while (search.openCount) {
        auto u = Pop(search);
        Outgoing(nav, u, [&](uint16_t v, uint16_t) {
            if (!safe(v)) return;
            float cost = dist[u] + nav.polys[u].center.distTo(nav.polys[v].center);
            if (cost < dist[v]) Push(search, v, cost);
        });
    }

    size_t count = 0;
    std::array<bool, kMaxPolys> selected{};
    for (size_t i = 0; preferredGoals && i < preferredCount && count < maxGoals; ++i) {
        auto p = preferredGoals[i];
        if (!safe(p) || (seeded && !std::isfinite(dist[p])) || selected[p]) continue;
        selected[p] = true;
        outGoals[count++] = p;
    }
    if (count) return count;

    float best = -1, bestRange = -1;
    uint16_t goal = kInvalidPoly;
    for (uint16_t i = 0; i < nav.polyCount; ++i) {
        if (!safe(i) || (seeded && !std::isfinite(dist[i]))) continue;
        float range = (nav.polys[i].center - avg).lengthSq();
        float score = seeded ? dist[i] : range;
        if (score > best || (score == best && range > bestRange)) {
            best = score;
            bestRange = range;
            goal = i;
        }
    }
    if (goal == kInvalidPoly) return 0;
    outGoals[0] = goal;
    return 1;
}

float GetTerrainMultiplier(uint8_t area) {
    switch (PolyArea(area)) {
        case PolyArea::Hazard: return 100;
        case PolyArea::Water: return 1.35f;
        case PolyArea::Beam: return 1.15f;
        default: return 1;
    }
}

void InitFlowState(const NavMeshData& n, NavMeshFlowSoA& f) {
    f.polyCount = n.polyCount;
    f.ghostBias.fill(1.0f);
    f.flowDist.fill(kInf);
    f.nextPoly.fill(kInvalidPoly);
    f.nextLink.fill(kInvalidLink);
    f.polyFlags.fill(0);
    f.dynamicCost.fill(0);
    f.congestion.fill(0);
    f.aggDensity.fill(0);
    f.aggVel.fill({});
    f.isGoal.fill(0);
    f.firstIncoming.fill(kInvalidPoly);
    f.dirtyHead = f.dirtyTail = f.dirtyCount = 0;
    f.dirtyGen = 1;
    f.queuedGen.fill(0);
    f.firstOutLink.fill(kInvalidPoly);
    f.outLinkCount = 0;
    auto addLink = [&](uint16_t from, uint16_t to, uint16_t link) {
        if (f.outLinkCount >= f.outLinks.size()) return;
        f.outLinks[f.outLinkCount] = {to, link, f.firstOutLink[from]};
        f.firstOutLink[from] = f.outLinkCount++;
    };
    // Prepend in reverse so equal-cost links still resolve in mesh order.
    size_t count = std::min<size_t>({n.offMeshCount, kMaxOffMeshLinks, n.offMeshLinks.size()});
    while (count) {
        uint16_t j = static_cast<uint16_t>(--count);
        const auto& l = n.offMeshLinks[j];
        if (l.startPoly >= n.polyCount || l.endPoly >= n.polyCount) continue;
        addLink(l.startPoly, l.endPoly, j);
        if (l.bidirectional && l.startPoly != l.endPoly) addLink(l.endPoly, l.startPoly, j);
    }
    uint16_t index = 0;
    for (uint16_t u = 0; u < n.polyCount; ++u) {
        f.polyFlags[u] = n.polys[u].flags;
        OutgoingIndexed(n,f,u,[&](uint16_t v, uint16_t link) {
            f.incoming[index] = {u,link,f.firstIncoming[v]};
            f.firstIncoming[v] = index++;
        });
    }
}

void RebuildFlowField(const NavMeshData& n, NavMeshFlowSoA& f, const uint16_t* goals, size_t count) {
    f.flowDist.fill(kInf);
    f.nextPoly.fill(kInvalidPoly);
    f.nextLink.fill(kInvalidLink);
    f.isGoal.fill(0);
    f.dirtyHead = f.dirtyTail = f.dirtyCount = 0;
    if (++f.dirtyGen == 0) {
        f.queuedGen.fill(0);
        f.dirtyGen = 1;
    }
    auto& s = f.astar;
    Begin(s);
    for (size_t i = 0; goals && i < count; ++i) {
        auto g = goals[i];
        if (g >= n.polyCount) continue;
        f.isGoal[g] = 1;
        if (!std::isfinite(Penalty(f,g))) continue;
        f.flowDist[g] = 0;
        Push(s,g,0);
    }
    while (s.openCount) {
        auto v = Pop(s);
        for (auto j = f.firstIncoming[v]; j != kInvalidPoly; j = f.incoming[j].next) {
            const auto& edge = f.incoming[j];
            auto u = edge.from;
            if (s.closedGen[u] == s.generation) continue;
            float cost = f.flowDist[v] + Step(n,f,u,v,edge.link);
            if (cost < f.flowDist[u]) {
                f.flowDist[u] = cost;
                f.nextPoly[u] = v;
                f.nextLink[u] = edge.link;
                Push(s,u,cost);
            }
        }
    }
}

void EnqueueDirtyPoly(NavMeshFlowSoA& f, uint16_t i) {
    if (i >= f.polyCount || f.queuedGen[i] == f.dirtyGen) return;
    f.queuedGen[i] = f.dirtyGen;
    f.dirtyQueue[f.dirtyTail] = i;
    f.dirtyTail = uint16_t((f.dirtyTail+1) % kMaxPolys);
    ++f.dirtyCount;
}

void SetPolyFlags(NavMeshFlowSoA& f, uint16_t i, uint16_t flags) {
    if (i >= f.polyCount || flags == f.polyFlags[i]) return;
    f.polyFlags[i] = flags;
    EnqueueDirtyPoly(f,i);
    MarkIncoming(f,i);
}

void SetPolyDynamicCost(NavMeshFlowSoA& f, uint16_t i, float cost) {
    if (std::isnan(cost) || cost < 0) cost = 0;
    if (i >= f.polyCount || cost == f.dynamicCost[i]) return;
    f.dynamicCost[i] = cost;
    EnqueueDirtyPoly(f,i);
}

size_t UpdateFlowIncremental(const NavMeshData& n, NavMeshFlowSoA& f, size_t budget) {
    size_t done = 0;
    while (done < budget && f.dirtyCount) {
        auto u = f.dirtyQueue[f.dirtyHead];
        f.dirtyHead = uint16_t((f.dirtyHead+1) % kMaxPolys);
        --f.dirtyCount;
        f.queuedGen[u] = 0;
        ++done;
        float best = kInf;
        uint16_t next = kInvalidPoly, nextLink = kInvalidLink;
        if (std::isfinite(Penalty(f,u))) {
            if (f.isGoal[u]) best = 0;
            else OutgoingIndexed(n,f,u,[&](uint16_t v, uint16_t link) {
                float cost = f.flowDist[v] + Step(n,f,u,v,link);
                if (cost < best && Independent(f,u,v)) {
                    next = v;
                    nextLink = link;
                    best = cost;
                }
            });
        }
        float old = f.flowDist[u];
        if (best == old && next == f.nextPoly[u] && nextLink == f.nextLink[u]) continue;
        f.flowDist[u] = best;
        f.nextPoly[u] = next;
        f.nextLink[u] = nextLink;
        MarkIncoming(f,u);
    }
    return done;
}

void UpdateCongestion(const NavMeshData& n, NavMeshFlowSoA& f,
                      const BotAgentView* bots, size_t count, float alpha) {
    alpha = std::clamp(alpha,0.f,1.f);
    auto& totals = f.astar.entryPoint;
    auto& density = f.astar.gScore;
    std::fill_n(totals.begin(),n.polyCount,Vec3{});
    std::fill_n(density.begin(),n.polyCount,0.f);
    for (size_t i = 0; bots && i < count; ++i) {
        auto p = bots[i].polyRef;
        if (p >= n.polyCount) continue;
        ++density[p];
        totals[p] = totals[p] + bots[i].vel;
    }
    for (uint16_t p = 0; p < n.polyCount; ++p) {
        const float crowd = density[p] > 1.f ? density[p] : 0.f;
        float old = f.aggDensity[p] * (1 - alpha);
        float rho = old + crowd * alpha;
        if (rho < 1e-3f) rho = 0.f;
        f.aggDensity[p] = rho;
        f.aggVel[p] = rho > 1e-6f ? (crowd > 0.f ? (f.aggVel[p] * old + totals[p] * alpha) * (1 / rho) : f.aggVel[p]) : Vec3{};
        auto v = f.nextPoly[p];
        float cost = 0;
        if (v < n.polyCount) {
            Vec3 ideal = (n.polys[v].center-n.polys[p].center).normalized()*kDefaultRunSpeed;
            float proj = ideal.dot(f.aggVel[p]) / std::max(ideal.lengthSq(),1e-6f);
            const float speedFrac = std::clamp(Vec3{f.aggVel[p].x, f.aggVel[p].y, 0.f}.length() / kDefaultRunSpeed, 0.f, 1.f);
            const float flowFrac = std::max(std::clamp(proj, 0.f, 1.f), speedFrac * 0.85f);
            cost = std::min(std::max(0.f, 1.f - flowFrac) * rho * kCongestionScale, kCongestionScale);
            if (cost < 0.05f) cost = 0.f;
        }
        if (std::abs(cost-f.congestion[p]) > 0.001f || (cost == 0 && f.congestion[p] != 0)) {
            f.congestion[p] = cost;
            EnqueueDirtyPoly(f,p);
        }
    }
}

size_t FindPathCrossingPoint(const NavMeshData& n, NavMeshFlowSoA& f, const Vec3& start,
                             const Vec3& end, uint16_t required, uint16_t* out,
                             size_t capacity, float weight, uint16_t* outLinks) {
    auto src = LocatePoly(n,start), dst = LocatePoly(n,end);
    auto allowed = [&](uint16_t u) {
        return u < n.polyCount && (f.polyFlags[u] & required) == required && std::isfinite(Penalty(f,u));
    };
    if (!out || !capacity || !allowed(src) || !allowed(dst)) return 0;
    std::array<uint16_t, kMaxPolys> parentLink;
    auto& s = f.astar;
    Begin(s);
    s.parent[src] = kInvalidPoly;
    s.entryPoint[src] = start;
    s.gScore[src] = 0;
    Push(s,src,0);
    while (s.openCount) {
        auto u = Pop(s);
        if (u == dst) {
            size_t len = 0;
            for (auto v = dst; v != kInvalidPoly; v = s.parent[v]) {
                if (len == capacity) return 0;
                out[len++] = v;
            }
            std::reverse(out,out+len);
            if (outLinks) {
                for (size_t i = 1; i < len; ++i) outLinks[i-1] = parentLink[out[i]];
                outLinks[len-1] = kInvalidLink;
            }
            return len;
        }
        OutgoingIndexed(n,f,u,[&](uint16_t v, uint16_t link) {
            if (v == s.parent[u] || s.closedGen[v] == s.generation || !allowed(v)) return;
            Vec3 from = s.entryPoint[u], point;
            float g = s.gScore[u] + Penalty(f,u);
            float terrain = GetTerrainMultiplier(n.polys[u].area);
            if (link == kInvalidLink) {
                Vec3 l,r;
                float width;
                if (!GetSharedPortal(n,u,v,l,r,width)) return;
                point = Crossing(from,end,l,r);
                g += terrain * from.distTo(point);
            } else {
                const auto& l = n.offMeshLinks[link];
                bool forward = l.startPoly == u;
                Vec3 takeoff = forward ? l.start : l.end;
                point = forward ? l.end : l.start;
                g += terrain * from.distTo(takeoff) + takeoff.distTo(point) + kLinkPenalty;
            }
            if (s.openGen[v] == s.generation && g >= s.gScore[v]) return;
            s.parent[v] = u;
            parentLink[v] = link;
            s.gScore[v] = g;
            s.entryPoint[v] = point;
            Push(s,v,g + weight*point.distTo(end));
        });
    }
    return 0;
}

size_t AdvanceCorridor(const NavMeshData& n, uint16_t* c, size_t len, const Vec3& pos, uint16_t* links) {
    if (!c || !len) return 0;
    auto p = LocatePoly(n,pos);
    for (size_t i = len; i > 0; --i) {
        if (c[i-1] != p || p == kInvalidPoly) continue;
        if (i > 1) {
            std::move(c+i-1,c+len,c);
            if (links) std::move(links+i-1,links+len,links);
        }
        return len-i+1;
    }
    return len;
}

size_t FuseCorridorTail(const NavMeshData& n, uint16_t* c, size_t len, size_t cap, uint16_t target) {
    if (!c || len > cap || target >= n.polyCount) return 0;
    for (size_t i = 0; i < len; ++i) {
        if (c[i] == target) return i+1;
        if (c[i] >= n.polyCount) return 0;
        bool adjacent = false;
        Outgoing(n,c[i],[&](uint16_t v, uint16_t) { adjacent |= v == target; });
        if (adjacent && i+1 < cap) {
            c[i+1] = target;
            return i+2;
        }
    }
    return 0;
}

} // namespace reze::bot_brain

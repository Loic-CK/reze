#include "nav_baker_internal.h"
#include "steering.h"
#include "nav_io.h"

#include <functional>
#include <numeric>
#include <queue>
#include <tuple>
#include <unordered_map>
#include <unordered_set>

namespace reze::bot_brain::baker {
namespace {

constexpr float kDryGap = 240.f, kWaterGap = 480.f;
constexpr float kDryDrop = 256.f, kWaterDrop = 2048.f;

struct Bounds { Vec3 lo, hi; };

Bounds Box(const NavMeshData& nav, const NavPoly& p) {
    Vec3 lo = nav.verts[p.verts[0]], hi = lo;
    for (int e = 1; e < p.vertCount; ++e) {
        auto v = nav.verts[p.verts[e]];
        lo.x = std::min(lo.x,v.x);
        lo.y = std::min(lo.y,v.y);
        hi.x = std::max(hi.x,v.x);
        hi.y = std::max(hi.y,v.y);
    }
    return {lo,hi};
}

Vec3 Closest(const NavMeshData& nav, const NavPoly& p, Vec3 point) {
    auto [lo,hi] = Box(nav,p);
    point.x = std::clamp(point.x,lo.x,hi.x);
    point.y = std::clamp(point.y,lo.y,hi.y);
    point.z = PolyHeightAt(nav,p,point);
    return point;
}

uint16_t Nearest(const NavMeshData& nav, Vec3& point, float limit) {
    uint16_t result = kInvalidPoly;
    Vec3 best = point;
    for (uint16_t i = 0; i < nav.polyCount; ++i) {
        auto q = Closest(nav,nav.polys[i],point);
        float dist = q.distTo(point);
        if (dist < limit) {
            limit = dist;
            result = i;
            best = q;
        }
    }
    point = best;
    return result;
}

bool Water(const NavPoly& p) { return p.area == uint8_t(PolyArea::Water); }

float WaterTopOf(const Grid& g, const NavMeshData& nav, const NavPoly& p, Vec3 sample) {
    if (!Water(p)) return sample.z;
    // Edge points can index the adjacent column. Sample just inside the source rectangle.
    const auto region = &p - nav.polys.data();
    for (Vec3 point : {sample + (p.center-sample)*.01f, p.center}) {
        int x = g.cell(point.x,g.origin.x,g.width), y = g.cell(point.y,g.origin.y,g.height);
        if (!g.inside(x,y)) continue;
        for (const auto& s : g.at(x,y))
            if (s.walk && s.region == region && s.waterTop > s.z) return s.waterTop;
    }
    return sample.z;
}

bool ClearArc(const Grid& g, Vec3 a, Vec3 b, const JumpPlan& plan, const BakeConfig& cfg, bool swimExit) {
    float rise = std::sqrt(2*kGoldSrcJumpApex/kDefaultGravity);
    float height = plan.needsCrouch ? kCrouchHeight : cfg.agentHeight;
    const float apex = a.z + kGoldSrcJumpApex + (plan.needsCrouch ? kDuckLift : 0.f);
    const bool upward = b.z > a.z + cfg.stepHeight;
    if (upward) {
        // Rise vertically at takeoff, but allow entering a CrouchOnly ledge at b.z + height.
        for (int end = 0; end < 2; ++end) {
            const Vec3 point = end ? b : a;
            const float top = end ? b.z + height : apex + height;
            int x = g.cell(point.x,g.origin.x,g.width), y = g.cell(point.y,g.origin.y,g.height);
            if (!g.inside(x,y) || Blocks(g.at(x,y),point.z+cfg.stepHeight,top)) return false;
        }
    }
    // Limit vertical as well as horizontal sample spacing on nearly vertical drops.
    float fallSpeed = kDefaultGravity*(plan.airTimeSec-rise);
    int samples = std::max({4, int(std::ceil(2*plan.horizontalDist/g.size)),
                            int(std::ceil(2*fallSpeed*plan.airTimeSec/std::max(1.f,height)))});
    const bool adjacent = plan.horizontalDist <= std::max(g.size,2*kPlayerRadius);
    bool crossedGap = swimExit || ((adjacent || plan.deltaZ < -kDryDrop) && std::abs(plan.deltaZ) > cfg.stepHeight);
    for (int i = 1; i < samples; ++i) {
        float f = float(i)/float(samples);
        Vec3 p = a+(b-a)*f;
        int x = g.cell(p.x,g.origin.x,g.width), y = g.cell(p.y,g.origin.y,g.height);
        if (!g.inside(x,y)) return false;
        float dt = f*plan.airTimeSec-rise;
        float feet = apex-0.5f*kDefaultGravity*dt*dt;
        if (upward) feet = std::max(feet,b.z);
        auto& col = g.at(x,y);
        bool support = false;
        for (const auto& s : col) {
            if (s.walk && std::abs(s.z-a.z) <= cfg.stepHeight) support = true;
            if (s.low >= feet+height || s.z <= feet) continue;
            if (upward || !s.walk || s.z > feet+cfg.stepHeight) return false;
        }
        crossedGap |= !support;
    }
    return crossedGap;
}

bool WithinJumpLimits(Vec3 a, Vec3 b, bool waterLanding) {
    const float drop = a.z-b.z;
    if (drop < -(kGoldSrcJumpApex+kDuckLift) || drop > (waterLanding ? kWaterDrop : kDryDrop)) return false;
    const float limit = waterLanding ? std::clamp(kDefaultRunSpeed *
        std::sqrt(2.f*std::max(0.f,drop)/kDefaultGravity),kDryGap,kWaterGap) : kDryGap;
    return (a-b).length2D() <= limit && (a-b).lengthSq() > 1.f;
}

bool ClearBank(const Grid& g, const BakeConfig& cfg, const NavPoly& from, const NavPoly& to, Vec3 a, Vec3 b) {
    // Water is not solid. Verify clearance above the launch and the receiving bank.
    float top = std::max(a.z,b.z);
    for (auto point : {a+(from.center-a)*.01f,b+(to.center-b)*.01f}) {
        int x = g.cell(point.x,g.origin.x,g.width), y = g.cell(point.y,g.origin.y,g.height);
        if (!g.inside(x,y) || Blocks(g.at(x,y),top+cfg.cellHeight,top+cfg.agentHeight)) return false;
    }
    return true;
}

void TryMakeBidirectional(const Grid& grid, const NavMeshData& nav, const BakeConfig& cfg, OffMeshLink& link) {
    const auto& from = nav.polys[link.endPoly];
    const auto& to = nav.polys[link.startPoly];
    Vec3 revA = link.end, revB = link.start;
    if (Water(from)) revA.z = std::max(revA.z,WaterTopOf(grid,nav,from,revA));
    const bool revSwimExit = revA.z > link.end.z && revB.z > link.end.z+cfg.stepHeight;
    if (!WithinJumpLimits(revA,revB,Water(to))) return;
    const auto revPlan = EvaluateJumpKinematics(revA,revB);
    if (!revPlan.feasible || (revSwimExit && !ClearBank(grid,cfg,from,to,revA,revB))
        || !ClearArc(grid,revA,revB,revPlan,cfg,revSwimExit)) return;
    link.bidirectional = 1;
    if (revPlan.needsCrouch) link.type = uint8_t(OffMeshType::CrouchJump);
}

// Project onto facing edges, centering the launch in their common interval.
bool Endpoints(const Grid& g, const NavMeshData& nav, const NavPoly& from, int edge, const NavPoly& to,
               Bounds target, const BakeConfig& cfg, Vec3& a, Vec3& b, bool& swimExit) {
    Vec3 first = nav.verts[from.verts[edge]], last = nav.verts[from.verts[(edge+1)%from.vertCount]];
    bool vertical = first.x == last.x;
    bool positive = vertical ? last.y > first.y : last.x < first.x;
    auto [left,right] = target;
    float Vec3::*axis = vertical ? &Vec3::x : &Vec3::y;
    float Vec3::*side = vertical ? &Vec3::y : &Vec3::x;
    a = first;
    b = positive ? left : right;
    float gap = (b.*axis-a.*axis)*(positive ? 1.f : -1.f);
    const float maxGap = Water(to) ? kWaterGap : kDryGap;
    if (gap < -.5f || gap > maxGap) return false;
    auto [lo,hi] = std::minmax(first.*side,last.*side);
    float mid = (std::max(lo,left.*side)+std::min(hi,right.*side))*0.5f;
    a.*side = std::clamp(mid,lo,hi);
    b.*side = std::clamp(mid,left.*side,right.*side);
    if (std::abs(a.*side-b.*side) > maxGap) return false;
    a.z = PolyHeightAt(nav,from,a);
    b.z = PolyHeightAt(nav,to,b);
    float floorZ = a.z;
    a.z = std::max(a.z,WaterTopOf(g,nav,from,a));
    swimExit = a.z > floorZ && b.z > floorZ+cfg.stepHeight;
    if (gap < cfg.stepHeight && !swimExit && std::abs(b.z-a.z) <= cfg.stepHeight
        && std::abs(to.center.z-from.center.z) <= cfg.stepHeight) return false;
    if (gap <= .5f) {
        // Give touching edges a real landing inside the bank, even for a level swim exit.
        const float sign = positive ? 1.f : -1.f;
        b.*axis += sign*std::min(kPlayerRadius,(right.*axis-left.*axis)*.5f);
        b.z = PolyHeightAt(nav,to,b);
        if (b.z > a.z) {
            a.*axis -= sign*std::min(kPlayerRadius,std::abs(from.center.*axis-a.*axis));
            a.z = std::max(PolyHeightAt(nav,from,a),WaterTopOf(g,nav,from,a));
        }
    }
    if (gap <= .5f && std::abs(b.z-a.z) <= cfg.stepHeight
        && std::abs(to.center.z-from.center.z) > cfg.stepHeight) {
        // Sloped ledges can meet below stepHeight on the edge while rejecting a walk portal.
        a.z = std::max(a.z, from.center.z);
        b.z = std::max(b.z, to.center.z);
    }
    return WithinJumpLimits(a,b,Water(to)) && (!swimExit || ClearBank(g,cfg,from,to,a,b));
}

struct Components {
    std::vector<uint16_t> parent, size;
    explicit Components(uint16_t count) : parent(count), size(count,1) {
        std::iota(parent.begin(),parent.end(),uint16_t(0));
    }
    uint16_t root(uint16_t i) {
        while (parent[i] != i) {
            parent[i] = parent[parent[i]];
            i = parent[i];
        }
        return i;
    }
    bool unite(uint16_t a, uint16_t b) {
        a = root(a);
        b = root(b);
        if (a == b) return false;
        if (size[a] < size[b]) std::swap(a,b);
        parent[b] = a;
        size[a] += size[b];
        return true;
    }
};

struct Candidate {
    OffMeshLink link;
    float distance;
    bool operator<(const Candidate& other) const {
        return std::tie(distance,link.startPoly,link.endPoly)
             < std::tie(other.distance,other.link.startPoly,other.link.endPoly);
    }
};

void KeepBest(std::vector<Candidate>& heap, Candidate c, size_t limit) {
    if (heap.size() == limit) {
        if (!(c < heap.front())) return;
        std::pop_heap(heap.begin(),heap.end());
        heap.pop_back();
    }
    heap.push_back(c);
    std::push_heap(heap.begin(),heap.end());
}

bool LaunchEdge(uint16_t neighbor) {
    return neighbor == kBorderWall || neighbor == kBorderDropoff;
}

uint64_t DirectedKey(uint16_t a, uint16_t b) {
    return (uint64_t(a) << 32) | b;
}

// Tier 1A. Bridge indices are ordered by distance, with polygon IDs breaking ties.
void SpawnBridges(const std::vector<Vec3>& spawns, const Grid& grid, const BakeConfig& cfg,
                  const NavMeshData& nav, const std::vector<uint16_t>& comp,
                  const std::vector<const Candidate*>& sorted, std::vector<bool>& reached, auto emit) {
    std::vector<uint16_t> pending;
    auto visit = [&](uint16_t c) {
        if (reached[c]) return;
        reached[c] = true;
        pending.push_back(c);
    };
    for (Vec3 point : spawns) {
        const auto poly = Nearest(nav,point,96.f);
        if (poly != kInvalidPoly) visit(comp[poly]);
    }
    if (pending.empty()) return;

    std::vector<std::vector<uint16_t>> existing(nav.polyCount);
    for (const auto& link : nav.offMeshLinks) {
        auto a = comp[link.startPoly], b = comp[link.endPoly];
        if (a == b) continue;
        existing[a].push_back(b);
        if (link.bidirectional) existing[b].push_back(a);
    }
    std::vector<std::vector<size_t>> outgoing(nav.polyCount), incoming(nav.polyCount);
    for (size_t i = 0; i < sorted.size(); ++i) {
        outgoing[comp[sorted[i]->link.startPoly]].push_back(i);
        incoming[comp[sorted[i]->link.endPoly]].push_back(i);
    }

    std::priority_queue<size_t,std::vector<size_t>,std::greater<>> frontier, revFrontier;
    while (nav.offMeshLinks.size() < kMaxOffMeshLinks) {
        // Exhaust free ladder and teleport paths before spending another slot.
        while (!pending.empty()) {
            auto c = pending.back();
            pending.pop_back();
            for (auto next : existing[c]) visit(next);
            for (auto i : outgoing[c])
                if (!reached[comp[sorted[i]->link.endPoly]]) frontier.push(i);
            for (auto i : incoming[c])
                if (!reached[comp[sorted[i]->link.startPoly]]) revFrontier.push(i);
        }
        bool advanced = false;
        while (!frontier.empty()) {
            const auto& link = sorted[frontier.top()]->link;
            frontier.pop();
            auto dest = comp[link.endPoly];
            if (reached[dest]) continue;
            emit(link);
            visit(dest);
            advanced = true;
            break;
        }
        if (advanced) continue;
        // A reverse candidate that is bidirectional opens a directed path outward from reached.
        while (!revFrontier.empty()) {
            auto link = sorted[revFrontier.top()]->link;
            revFrontier.pop();
            auto src = comp[link.startPoly];
            if (reached[src]) continue;
            TryMakeBidirectional(grid,nav,cfg,link);
            if (!link.bidirectional) continue;
            emit(link);
            visit(src);
            advanced = true;
            break;
        }
        if (!advanced) break;
    }
}

void JumpLinks(const std::vector<Vec3>& spawns, const Grid& grid, const BakeConfig& cfg,
               NavMeshData& nav, BakeStats& stats) {
    size_t slots = kMaxOffMeshLinks-nav.offMeshLinks.size();
    if (!slots) return;
    Components dsu(nav.polyCount);
    std::vector<Bounds> boxes;
    std::vector<uint16_t> byX;
    float maxWidth = 0;
    for (uint16_t i = 0; i < nav.polyCount; ++i) {
        auto& p = nav.polys[i];
        for (int e = 0; e < p.vertCount; ++e)
            if (p.neighbors[e] < nav.polyCount) dsu.unite(i,p.neighbors[e]);
        auto box = Box(nav,p);
        boxes.push_back(box);
        maxWidth = std::max(maxWidth,box.hi.x-box.lo.x);
        byX.push_back(i);
    }
    // Freeze walk-only roots before any undirected unions of off-mesh links.
    std::vector<uint16_t> comp(nav.polyCount);
    for (uint16_t i = 0; i < nav.polyCount; ++i) comp[i] = dsu.root(i);
    std::sort(byX.begin(),byX.end(),[&](auto a, auto b) { return boxes[a].lo.x < boxes[b].lo.x; });

    std::vector<uint16_t> skip(nav.polyCount,kInvalidPoly);
    std::unordered_map<uint64_t,Candidate> bridges;
    std::vector<Candidate> lanes, shortcuts;
    for (uint16_t i = 0; i < nav.polyCount; ++i) {
        const auto& p = nav.polys[i];
        if (std::none_of(p.neighbors,p.neighbors+p.vertCount,LaunchEdge)) continue;
        skip[i] = i;
        for (int e = 0; e < p.vertCount; ++e)
            if (p.neighbors[e] < nav.polyCount) skip[p.neighbors[e]] = i;
        for (const auto& l : nav.offMeshLinks) {
            if (l.startPoly == i) skip[l.endPoly] = i;
            if (l.bidirectional && l.endPoly == i) skip[l.startPoly] = i;
        }
        const auto [lo,hi] = boxes[i];
        auto first = std::lower_bound(byX.begin(),byX.end(),lo.x-kWaterGap-maxWidth,
            [&](uint16_t j, float x) { return boxes[j].lo.x < x; });
        for (auto it = first; it != byX.end(); ++it) {
            uint16_t j = *it;
            auto [left,right] = boxes[j];
            if (left.x > hi.x+kWaterGap) break;
            if (skip[j] == i) continue;
            const auto& to = nav.polys[j];
            float limit = Water(to) ? kWaterGap : kDryGap;
            if (left.x > hi.x+limit || right.x < lo.x-limit ||
                left.y > hi.y+limit || right.y < lo.y-limit) continue;
            Candidate best{};
            for (int e = 0; e < p.vertCount; ++e) {
                if (!LaunchEdge(p.neighbors[e])) continue;
                Vec3 a, b;
                bool swimExit;
                if (!Endpoints(grid,nav,p,e,to,boxes[j],cfg,a,b,swimExit)) continue;
                auto plan = EvaluateJumpKinematics(a,b);
                if (!plan.feasible || (best.link.startPoly != kInvalidPoly && plan.horizontalDist >= best.distance))
                    continue;
                if (!ClearArc(grid,a,b,plan,cfg,swimExit)) continue;
                best = {{a,b,i,j},plan.horizontalDist};
                best.link.type = uint8_t(plan.needsCrouch ? OffMeshType::CrouchJump : OffMeshType::Jump);
            }
            if (best.link.startPoly == kInvalidPoly) continue;
            auto a = comp[i], b = comp[j];
            if (a == b) {
                KeepBest(shortcuts,best,2*slots);
                continue;
            }
            auto [entry,added] = bridges.try_emplace(DirectedKey(a,b),best);
            if (!added && best < entry->second) entry->second = best;
            // A single bidirectional slot can consume two directed candidates.
            KeepBest(lanes,best,2*slots);
        }
    }

    std::vector<const Candidate*> sorted;
    sorted.reserve(bridges.size());
    for (const auto& entry : bridges) sorted.push_back(&entry.second);
    std::sort(sorted.begin(),sorted.end(),[](auto a, auto b) { return *a < *b; });

    std::unordered_set<uint64_t> emitted, connected;
    auto record = [&](uint16_t a, uint16_t b) {
        emitted.insert(DirectedKey(a,b));
        connected.insert(DirectedKey(comp[a],comp[b]));
    };
    auto track = [&](const OffMeshLink& link) {
        dsu.unite(link.startPoly,link.endPoly);
        record(link.startPoly,link.endPoly);
        if (link.bidirectional) record(link.endPoly,link.startPoly);
    };
    for (const auto& link : nav.offMeshLinks) track(link);
    auto emit = [&](OffMeshLink link) {
        if (emitted.contains(DirectedKey(link.startPoly,link.endPoly))) return;
        if (!emitted.contains(DirectedKey(link.endPoly,link.startPoly)))
            TryMakeBidirectional(grid,nav,cfg,link);
        track(link);
        nav.offMeshLinks.push_back(link);
        if (link.type == uint8_t(OffMeshType::Jump)) ++stats.jumpLinks;
        else ++stats.crouchJumpLinks;
        --slots;
    };
    std::vector<bool> reached(nav.polyCount);
    SpawnBridges(spawns,grid,cfg,nav,comp,sorted,reached,emit);

    // Tier 1B. Complete the weak spanning forest, then cover missing return paths.
    for (auto c : sorted) {
        if (!slots) return;
        const auto& l = c->link;
        if (dsu.root(l.startPoly) != dsu.root(l.endPoly)) emit(l);
    }
    for (auto c : sorted) {
        if (!slots) return;
        const auto& l = c->link;
        auto a = comp[l.startPoly], b = comp[l.endPoly];
        if (connected.contains(DirectedKey(b,a)) && !connected.contains(DirectedKey(a,b))) emit(l);
    }
    // Tier 2. Prefer parallel crossings to shortcuts within a walkable component.
    for (auto* heap : {&lanes,&shortcuts}) {
        std::sort_heap(heap->begin(),heap->end());
        for (const auto& c : *heap) {
            if (!slots) return;
            emit(c.link);
        }
    }
}

} // namespace

void Links(const BspGeometry& geom, Grid& grid, const BakeConfig& cfg, NavMeshData& nav, BakeStats& stats) {
    for (const auto& ladder : geom.ladders) {
        if (nav.offMeshLinks.size() == kMaxOffMeshLinks) break;
        OffMeshLink l;
        l.start = l.end = (ladder.mins+ladder.maxs)*0.5f;
        l.start.z = ladder.mins.z;
        l.end.z = ladder.maxs.z;
        l.startPoly = Nearest(nav,l.start,128.f);
        l.endPoly = Nearest(nav,l.end,128.f);
        if (l.startPoly == kInvalidPoly || l.endPoly == kInvalidPoly || l.startPoly == l.endPoly)
            continue;
        l.type = uint8_t(OffMeshType::Ladder);
        l.bidirectional = 1;
        nav.offMeshLinks.push_back(l);
        ++stats.ladderLinks;
    }
    for (const auto& tp : geom.teleports) {
        if (nav.offMeshLinks.size() == kMaxOffMeshLinks) break;
        if (tp.target.empty()) continue;
        OffMeshLink l;
        l.start = (tp.mins + tp.maxs) * 0.5f;
        l.startPoly = Nearest(nav, l.start, 128.f);
        if (l.startPoly == kInvalidPoly) continue;
        l.type = uint8_t(OffMeshType::Teleport);
        l.bidirectional = 0;
        for (const auto& dst : geom.teleportTargets) {
            if (nav.offMeshLinks.size() == kMaxOffMeshLinks) break;
            if (tp.target != dst.targetname) continue;
            l.end = dst.origin;
            l.endPoly = Nearest(nav, l.end, 128.f);
            if (l.endPoly == kInvalidPoly || l.startPoly == l.endPoly) continue;
            if (std::any_of(nav.offMeshLinks.begin(), nav.offMeshLinks.end(), [&](const auto& existing) {
                return existing.startPoly == l.startPoly && existing.endPoly == l.endPoly;
            })) continue;
            nav.offMeshLinks.push_back(l);
        }
    }
    JumpLinks(geom.spawnPoints,grid,cfg,nav,stats);
    nav.offMeshCount = uint16_t(nav.offMeshLinks.size());
}

void Vehicles(const BspGeometry& geom, const BakeConfig& cfg, NavMeshData& nav) {
    size_t attempts = 0;
    for (const auto& entity : geom.vehicles) {
        if (attempts++ == kMaxVehicles) break;
        if (entity.modelIndex < 1) continue;
        auto model = std::find_if(geom.subModels.begin(),geom.subModels.end(),
            [&](const BspSubModel& sub) { return sub.modelIndex == entity.modelIndex; });
        if (model == geom.subModels.end()) continue;
        BakeStats stats;
        NavMeshData local;
        if (!BakeSurface(model->triangles,model->mins,model->maxs,cfg,nullptr,local,stats)) continue;
        VehicleNavMesh v;
        v.bspModelIndex = entity.modelIndex;
        v.localMins = local.worldMins;
        v.localMaxs = local.worldMaxs;
        Vec3 deck = (v.localMins+v.localMaxs)*0.5f;
        deck.z = v.localMaxs.z;
        v.deckLocalPoly = Nearest(local,deck,1e8f);
        v.dockWorldPos = entity.origin+deck;
        v.dockWorldPoly = Nearest(nav,v.dockWorldPos,1e8f);
        if (v.dockWorldPoly == kInvalidPoly || v.deckLocalPoly == kInvalidPoly) continue;
        v.polyCount = local.polyCount;
        v.vertCount = local.vertCount;
        std::copy(local.polys.begin(),local.polys.end(),v.polys.begin());
        std::copy(local.verts.begin(),local.verts.end(),v.verts.begin());
        nav.vehicles.push_back(v);
        ++nav.vehicleCount;
    }
}

} // namespace reze::bot_brain::baker

#include "nav_baker_internal.h"
#include "steering.h"
#include "nav_io.h"

#include <functional>
#include <numeric>
#include <queue>
#include <tuple>
#include <unordered_map>

namespace reze::bot_brain::baker {
namespace {

constexpr float kDryGap = 240.f, kWaterGap = 480.f;
constexpr float kWaterExitGap = 80.f, kWaterExitSpeed = 160.f;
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

uint16_t NearestLadderBase(const Grid& g, const NavMeshData& nav, Vec3& point, float limit) {
    uint16_t result = kInvalidPoly;
    Vec3 best = point;
    for (uint16_t i = 0; i < nav.polyCount; ++i) {
        auto q = Closest(nav,nav.polys[i],point);
        if (Water(nav.polys[i])) q.z = std::max(q.z,WaterTopOf(g,nav,nav.polys[i],q));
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

Vec3 FindLadderFrontNormal(const BspCollisionData& col, const Grid& grid, const NavMeshData& nav,
                           const BspEntityVolume& ladder, float stepHeight, uint16_t endPoly) {
    if (!col.hasClipnodes) return {0.f, 0.f, 0.f};
    const Vec3 center = (ladder.mins + ladder.maxs) * 0.5f;
    const float halfX = 0.5f * (ladder.maxs.x - ladder.mins.x);
    const float halfY = 0.5f * (ladder.maxs.y - ladder.mins.y);
    const float midZ = center.z;
    const float lowZ = std::min(ladder.mins.z + stepHeight, midZ);
    constexpr Vec3 dirs[4] = {{1.f, 0.f, 0.f}, {-1.f, 0.f, 0.f}, {0.f, 1.f, 0.f}, {0.f, -1.f, 0.f}};
    Vec3 bestNormal{};
    float bestScore = -1e9f;
    bool found = false;
    for (const Vec3& n : dirs) {
        const float faceOff = (n.x != 0.f) ? halfX : halfY;
        const Vec3 touchProbe{center.x + n.x * (faceOff + kPlayerRadius - 0.5f),
                              center.y + n.y * (faceOff + kPlayerRadius - 0.5f), midZ};
        if (!IsFeetVacant(col, touchProbe, PlayerHull::Stand)) continue;
        const Vec3 approachProbe{center.x + n.x * (faceOff + kPlayerRadius + 4.f),
                                 center.y + n.y * (faceOff + kPlayerRadius + 4.f), midZ};
        if (!IsFeetVacant(col, approachProbe, PlayerHull::Stand)) continue;
        float score = 0.f;
        if (IsFeetVacant(col, {touchProbe.x, touchProbe.y, lowZ}, PlayerHull::Stand)) score += 1000.f;
        if ((n.x != 0.f && halfX < halfY - 1.f) || (n.y != 0.f && halfY < halfX - 1.f)) score += 100.f;
        const Vec3 origMount{center.x + n.x * (faceOff + kPlayerRadius),
                             center.y + n.y * (faceOff + kPlayerRadius), ladder.mins.z};
        Vec3 mountPos = origMount;
        const uint16_t basePoly = NearestLadderBase(grid, nav, mountPos, 128.f);
        if (basePoly < nav.polyCount)
            score += 50.f - std::min(50.f, (nav.polys[basePoly].center - origMount).length2D() * 0.25f);
        if (endPoly < nav.polyCount) {
            Vec3 toTop = nav.polys[endPoly].center - center;
            toTop.z = 0.f;
            if (toTop.lengthSq() > 1.f) score += 20.f * (n * -1.f).dot(toTop.normalized());
        }
        if (!found || score > bestScore) {
            found = true;
            bestScore = score;
            bestNormal = n;
        }
    }
    return bestNormal;
}

bool ClearArc(const BspCollisionData& collision, const Grid& g, Vec3 a, Vec3 b, const JumpPlan& plan,
              const BakeConfig& cfg, bool swimExit) {
    float rise = std::sqrt(2*kGoldSrcJumpApex/kDefaultGravity);
    float height = plan.needsCrouch ? kCrouchHeight : cfg.agentHeight;
    const float apex = a.z + kGoldSrcJumpApex + (plan.needsCrouch ? kDuckLift : 0.f);
    const bool upward = b.z > a.z + cfg.stepHeight;
    if (!collision.hasClipnodes && upward) {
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
    // Level shortcuts still need a gap. With clipnodes the raster is only
    // a support test, never a substitute for a full swept-hull check.
    bool crossedGap = swimExit || ((collision.hasClipnodes || adjacent || plan.deltaZ < -kDryDrop)
                                   && std::abs(plan.deltaZ) > cfg.stepHeight);
    for (int i = 1; i < samples; ++i) {
        if (collision.hasClipnodes && crossedGap) break;
        float f = float(i)/float(samples);
        Vec3 p = a+(b-a)*f;
        int x = g.cell(p.x,g.origin.x,g.width), y = g.cell(p.y,g.origin.y,g.height);
        if (!g.inside(x,y)) return false;
        float dt = f*plan.airTimeSec-rise;
        float feet = apex-0.5f*kDefaultGravity*dt*dt;
        auto& col = g.at(x,y);
        bool support = false;
        for (const auto& s : col) {
            if (s.walk && std::abs(s.z-a.z) <= cfg.stepHeight) support = true;
            if (collision.hasClipnodes || s.low >= feet+height || s.z <= feet) continue;
            if (upward || !s.walk || s.z > feet+cfg.stepHeight) return false;
        }
        crossedGap |= !support;
    }
    return crossedGap && CheckSweptJumpArc(collision,a,b,plan.needsCrouch,plan.airTimeSec,
                                            kDefaultGravity,swimExit);
}

bool WithinJumpLimits(Vec3 a, Vec3 b, bool waterLanding) {
    const float drop = a.z-b.z;
    if (drop < -(kGoldSrcJumpApex+kDuckLift) || drop > (waterLanding ? kWaterDrop : kDryDrop)) return false;
    if (drop < -kStepHeight && (a - b).length2D() < 8.f) return false;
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

void TryMakeBidirectional(const BspCollisionData& collision, const Grid& grid, const NavMeshData& nav,
                          const BakeConfig& cfg, OffMeshLink& link) {
    const auto& from = nav.polys[link.endPoly];
    const auto& to = nav.polys[link.startPoly];
    Vec3 revA = link.end, revB = link.start;
    if (Water(from)) {
        // Reconstruct the swim exit start strictly matching nav_verify.cpp::SwimExitStart.
        if (!collision.hasClipnodes) revA.z = WaterTopOf(grid, nav, from, revA);
        else if (PointContentsHull(collision, link.end, PlayerHull::Stand) == kContentsWater) {
            for (const auto& m : collision.waterModels) {
                Vec3 local = link.end - m.origin;
                if (local.x >= m.mins.x && local.x <= m.maxs.x && local.y >= m.mins.y
                    && local.y <= m.maxs.y && local.z + kStandHeight * .5f >= m.mins.z)
                    revA.z = std::max(revA.z, m.maxs.z + m.origin.z);
            }
        }
        if (revA.z > link.end.z + cfg.stepHeight && collision.hasClipnodes) {
            const auto rise = TraceHullSegment(collision, link.end, revA, PlayerHull::Crouch);
            if (rise.startSolid || rise.fraction < 1.f) revA.z = link.end.z;
        }
    }
    const bool revSwimExit = revA.z > link.end.z && revB.z > link.end.z+cfg.stepHeight;
    if (!WithinJumpLimits(revA,revB,Water(to))) return;
    auto revPlan = EvaluateJumpKinematics(revA,revB);
    const bool revWaterClimb = Water(from) && !Water(to) && revB.z > link.end.z + cfg.stepHeight;
    if (revWaterClimb && ((revA - revB).length2D() > kWaterExitGap || revPlan.requiredHorizSpeed > kWaterExitSpeed)) return;
    const bool crouch = revPlan.needsCrouch || (from.flags & CrouchOnly) || (to.flags & CrouchOnly);
    revPlan.needsCrouch = crouch;
    if (!revPlan.feasible || (revSwimExit && !ClearBank(grid,cfg,from,to,revA,revB))
        || !ClearArc(collision,grid,revA,revB,revPlan,cfg,revSwimExit)) return;
    link.bidirectional = 1;
    if (crouch) link.type = uint8_t(OffMeshType::CrouchJump);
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
    float cost = 0;
    bool operator<(const Candidate& other) const {
        return std::tie(cost,link.startPoly,link.endPoly,link.start.x,link.start.y)
             < std::tie(other.cost,other.link.startPoly,other.link.endPoly,other.link.start.x,other.link.start.y);
    }
};

// A bevel may provide a real foothold just below a top that exceeds the
// jump apex. Only use support reached by the hull, never clamp the flight.
void BevelFooting(const BspCollisionData& col, Vec3& high) {
    Vec3 normal;
    float z;
    if (TraceWalkableSupport(col,high,high.z+2,high.z-kStepHeight,PlayerHull::Crouch,z,normal)
        && z < high.z && normal.z < .999f) high.z = z;
}

void SnapFloor(const BspCollisionData& col, Vec3& pt, PlayerHull hull, float maxLift) {
    if (IsFeetVacant(col, pt, hull)) return;
    Vec3 normal;
    float z;
    if (TraceWalkableSupport(col, pt, pt.z + maxLift, pt.z - 2.f, hull, z, normal)
        && z >= pt.z && z <= pt.z + maxLift) pt.z = z;
}

float SideClearance(const BspCollisionData& col, Vec3 a, Vec3 b, float Vec3::*side, PlayerHull hull) {
    float clearance = 64.f;
    if (col.hasClipnodes) for (Vec3 point : {a,b}) for (float sign : {-1.f,1.f}) {
        Vec3 end = point;
        end.*side += sign*clearance;
        clearance *= TraceHullSegment(col,point,end,hull).fraction;
    }
    return clearance;
}

// Project a border onto the facing side of a target rectangle. Try the
// midpoint first, then sample the common interval on either side.
void SampleEdge(const BspCollisionData& col, const Grid& g, const NavMeshData& nav, const BakeConfig& cfg,
                uint16_t i, int edge, uint16_t j, Bounds target, auto accept) {
    const auto& from = nav.polys[i];
    const auto& to = nav.polys[j];
    Vec3 first = nav.verts[from.verts[edge]], last = nav.verts[from.verts[(edge+1)%from.vertCount]];
    bool vertical = first.x == last.x;
    bool positive = vertical ? last.y > first.y : last.x < first.x;
    float sign = positive ? 1.f : -1.f;
    auto [left,right] = target;
    float Vec3::*axis = vertical ? &Vec3::x : &Vec3::y;
    float Vec3::*side = vertical ? &Vec3::y : &Vec3::x;
    Vec3 dest = positive ? left : right;
    float gap = (dest.*axis-first.*axis)*sign;
    float into = std::min(kPlayerRadius,(right.*axis-left.*axis)*.5f);
    if (gap < -.5f && to.center.z < from.center.z - cfg.stepHeight) {
        Vec3 far = positive ? right : left;
        float overhang = (far.*axis-first.*axis)*sign;
        if (overhang > 0.f) {
            dest.*axis = first.*axis;
            gap = 0.f;
            into = std::min(kPlayerRadius, overhang*.5f);
        }
    }
    float limit = Water(to) ? kWaterGap : kDryGap;
    auto [lo,hi] = std::minmax(first.*side,last.*side);
    float begin = std::max(lo,left.*side), end = std::min(hi,right.*side);
    float width = end-begin, mid = (begin+end)*.5f;
    if (gap < -.5f || gap > limit || width < -limit) return;
    float back = std::min(kPlayerRadius,std::abs(from.center.*axis-first.*axis));
    bool found = false;
    const float outer = width >= 2*(128+kPlayerRadius) ? std::max(128.f,width*.375f) : width*.375f;
    for (float offset : {0.f,width*.25f,-width*.25f,outer,-outer}) {
        if (offset && (width <= 0 || (found && width < 128.f))) break;
        Vec3 start = first, finish = dest;
        start.*side = std::clamp(mid+offset,lo,hi);
        finish.*side = std::clamp(mid+offset,left.*side,right.*side);
        start.z = PolyHeightAt(nav,from,start);
        finish.z = PolyHeightAt(nav,to,finish);
        float floor = start.z;
        start.z = std::max(floor,WaterTopOf(g,nav,from,start));
        bool swim = start.z > floor && finish.z > floor+cfg.stepHeight;
        if (start.z > floor + cfg.stepHeight && col.hasClipnodes) {
            const auto rise = TraceHullSegment(col, {start.x, start.y, floor}, start, PlayerHull::Crouch);
            if (rise.startSolid || rise.fraction < 1.f) {
                start.z = floor;
                swim = false;
            }
        }
        if (gap <= 0.5f && !swim && std::abs(finish.z-start.z) <= cfg.stepHeight
            && std::abs(to.center.z-from.center.z) <= cfg.stepHeight) continue;
        if (finish.z-start.z > kGoldSrcJumpApex+kDuckLift+2*kStepHeight
            || start.z-finish.z > (Water(to) ? kWaterDrop : kDryDrop)+2*kStepHeight) continue;
        bool up = finish.z > start.z;
        // A short run-up away from the face gives the hull time to rise.
        const bool ledge = gap <= 2*kPlayerRadius && std::abs(finish.z-start.z) > cfg.stepHeight;
        for (int attempt = 0; attempt < (col.hasClipnodes ? 5 : 1); ++attempt) {
            Vec3 a = start, b = finish;
            if (col.hasClipnodes) {
                constexpr float ledgeInset[][2] = {{1,1},{1,.5f},{1,0},{0,1},{0,0}};
                constexpr float gapInset[][2] = {{0,1},{0,.5f},{0,0},{1,1},{1,0}};
                const float aInset = ledge ? ledgeInset[attempt][up ? 0 : 1] : gapInset[attempt][0];
                const float bInset = ledge ? ledgeInset[attempt][up ? 1 : 0] : gapInset[attempt][1];
                if (!Water(from)) a.*axis -= sign*back*aInset;
                b.*axis += sign*into*bInset;
            } else if (gap <= .5f) {
                b.*axis += sign*into;
                if (up) a.*axis -= sign*back;
            }
            if (a.*axis != start.*axis) a.z = Water(from) ? start.z : PolyHeightAt(nav,from,a);
            if (b.*axis != finish.*axis) b.z = PolyHeightAt(nav,to,b);
            if (col.hasClipnodes) {
                const auto snapHull = ((from.flags | to.flags) & CrouchOnly) ? PlayerHull::Crouch : PlayerHull::Stand;
                if (!Water(from)) SnapFloor(col, a, snapHull, cfg.stepHeight);
                if (!Water(to)) SnapFloor(col, b, snapHull, cfg.stepHeight);
            }
            if (col.hasClipnodes && std::abs(b.z-a.z) > kGoldSrcJumpApex+kDuckLift
                && std::abs(b.z-a.z) <= kGoldSrcJumpApex+kDuckLift+kStepHeight)
                BevelFooting(col,up ? b : a);
            if (!WithinJumpLimits(a,b,Water(to)) || (swim && !ClearBank(g,cfg,from,to,a,b))) continue;
            auto plan = EvaluateJumpKinematics(a,b);
            const bool waterClimb = Water(from) && !Water(to) && b.z > floor + cfg.stepHeight;
            if (waterClimb && ((a - b).length2D() > kWaterExitGap || plan.requiredHorizSpeed > kWaterExitSpeed)) continue;
            if ((from.flags & CrouchOnly) || (to.flags & CrouchOnly)) plan.needsCrouch = true;
            if (!plan.feasible || !ClearArc(col,g,a,b,plan,cfg,swim)) continue;
            auto hull = plan.needsCrouch ? PlayerHull::Crouch : PlayerHull::Stand;
            float clear = SideClearance(col,a,b,side,hull);
            float cost = plan.horizontalDist + std::max(0.f, a.z - b.z) * 0.25f + std::abs(offset) * .25f - std::max(0.f, width) * .5f - clear;
            Candidate candidate{{a,b,i,j},cost};
            candidate.link.type = uint8_t(plan.needsCrouch ? OffMeshType::CrouchJump : OffMeshType::Jump);
            accept(candidate,width);
            found = true;
            break;
        }
        if (width <= 0) break;
    }
}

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

// Tier 1A. Frontier indices follow the quality ranking of directed bridges.
void SpawnBridges(const BspGeometry& geom, const Grid& grid, const BakeConfig& cfg,
                  const NavMeshData& nav, const std::vector<uint16_t>& comp,
                  const std::vector<const Candidate*>& sorted, std::vector<bool>& reached, auto emit) {
    std::vector<uint16_t> pending;
    auto visit = [&](uint16_t c) {
        if (reached[c]) return;
        reached[c] = true;
        pending.push_back(c);
    };
    for (Vec3 point : geom.spawnPoints) {
        const auto poly = Nearest(nav,point,96.f);
        if (poly != kInvalidPoly) visit(comp[poly]);
    }
    if (pending.empty()) return;

    std::vector<std::vector<uint16_t>> existing(nav.polyCount);
    for (uint16_t i = 0; i < nav.polyCount; ++i) {
        const auto& p = nav.polys[i];
        for (int e = 0; e < p.vertCount; ++e) {
            auto j = p.neighbors[e];
            if (j < nav.polyCount && comp[i] != comp[j]) existing[comp[i]].push_back(comp[j]);
        }
    }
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
            TryMakeBidirectional(geom.collision,grid,nav,cfg,link);
            if (!link.bidirectional) continue;
            emit(link);
            visit(src);
            advanced = true;
            break;
        }
        if (!advanced) break;
    }
}

void JumpLinks(const BspGeometry& geom, const Grid& grid, const BakeConfig& cfg,
               NavMeshData& nav, BakeStats& stats) {
    size_t slots = kMaxOffMeshLinks-nav.offMeshLinks.size();
    if (!slots) return;
    Components dsu(nav.polyCount);
    std::vector<Bounds> boxes;
    std::vector<uint16_t> byX;
    float maxWidth = 0;
    for (uint16_t i = 0; i < nav.polyCount; ++i) {
        auto& p = nav.polys[i];
        for (int e = 0; e < p.vertCount; ++e) {
            auto j = p.neighbors[e];
            if (j >= nav.polyCount) continue;
            const auto& q = nav.polys[j];
            if (std::find(q.neighbors,q.neighbors+q.vertCount,i) != q.neighbors+q.vertCount) dsu.unite(i,j);
        }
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
            std::vector<Candidate> extras;
            for (int e = 0; e < p.vertCount; ++e) {
                if (!LaunchEdge(p.neighbors[e])) continue;
                SampleEdge(geom.collision,grid,nav,cfg,i,e,j,boxes[j],[&](Candidate c,float width) {
                    if (best.link.startPoly == kInvalidPoly || c < best) best = c;
                    if (width >= 192.f) extras.push_back(c);
                });
            }
            if (best.link.startPoly == kInvalidPoly) continue;
            auto a = comp[i], b = comp[j];
            if (a != b) {
                auto [entry,added] = bridges.try_emplace(DirectedKey(a,b),best);
                if (!added && best < entry->second) entry->second = best;
            }
            auto& heap = a == b ? shortcuts : lanes;
            KeepBest(heap,best,4*slots);
            std::sort(extras.begin(),extras.end());
            const Candidate* second = nullptr;
            for (const auto& c : extras) {
                if ((c.link.start-best.link.start).length2D() < 128
                    || (second && (c.link.start-second->link.start).length2D() < 128)) continue;
                KeepBest(heap,c,4*slots);
                if (second) break;
                second = &c;
            }
        }
    }

    std::vector<const Candidate*> sorted;
    sorted.reserve(bridges.size());
    for (const auto& entry : bridges) sorted.push_back(&entry.second);
    std::sort(sorted.begin(),sorted.end(),[](auto a, auto b) { return *a < *b; });

    std::unordered_map<uint64_t,std::vector<Vec3>> emitted, connected;
    auto record = [&](uint16_t a, uint16_t b, Vec3 start) {
        emitted[DirectedKey(a,b)].push_back(start);
        connected[DirectedKey(comp[a],comp[b])].push_back(start);
    };
    auto track = [&](const OffMeshLink& link) {
        dsu.unite(link.startPoly,link.endPoly);
        record(link.startPoly,link.endPoly,link.start);
        if (link.bidirectional) record(link.endPoly,link.startPoly,link.end);
    };
    for (const auto& link : nav.offMeshLinks) track(link);
    auto spaced = [](const std::vector<Vec3>& points, Vec3 p, float spacing) {
        return std::none_of(points.begin(),points.end(),[&](Vec3 q) { return (p-q).length2D() < spacing; });
    };
    auto available = [&](uint16_t a, uint16_t b, Vec3 start) {
        auto it = emitted.find(DirectedKey(a,b));
        return it == emitted.end() || (it->second.size() < 3 && spaced(it->second,start,128.f));
    };
    auto emit = [&](OffMeshLink link) {
        if (!available(link.startPoly,link.endPoly,link.start)) return;
        if (!link.bidirectional && available(link.endPoly,link.startPoly,link.end))
            TryMakeBidirectional(geom.collision,grid,nav,cfg,link);
        track(link);
        nav.offMeshLinks.push_back(link);
        if (link.type == uint8_t(OffMeshType::Jump)) ++stats.jumpLinks;
        else ++stats.crouchJumpLinks;
        --slots;
    };
    std::vector<bool> reached(nav.polyCount);
    SpawnBridges(geom,grid,cfg,nav,comp,sorted,reached,emit);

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
    // Give spawn-reachable single-lane crossings a second lane before
    // widening any of them to three. Count directions independently.
    std::sort_heap(lanes.begin(),lanes.end());
    std::sort_heap(shortcuts.begin(),shortcuts.end());
    for (size_t count : {1u,2u}) for (const auto& c : lanes) {
        if (!slots) return;
        const auto& l = c.link;
        auto a = comp[l.startPoly], b = comp[l.endPoly];
        if (!reached[a]) continue;
        auto it = connected.find(DirectedKey(a,b));
        if (it != connected.end() && it->second.size() == count && spaced(it->second,l.start,96.f))
            emit(l);
    }
    for (auto* heap : {&lanes,&shortcuts}) for (const auto& c : *heap) {
        if (!slots) return;
        emit(c.link);
    }
}

} // namespace

void Links(const BspGeometry& geom, Grid& grid, const BakeConfig& cfg, NavMeshData& nav, BakeStats& stats) {
    for (const auto& ladder : geom.ladders) {
        if (nav.offMeshLinks.size() == kMaxOffMeshLinks) break;
        OffMeshLink l;
        const Vec3 center = (ladder.mins + ladder.maxs) * 0.5f;
        l.end = {center.x, center.y, ladder.maxs.z};
        l.endPoly = Nearest(nav, l.end, 128.f);
        const Vec3 frontN = FindLadderFrontNormal(geom.collision, grid, nav, ladder, cfg.stepHeight, l.endPoly);
        if (frontN.lengthSq() > 0.5f) {
            const float faceOff = (frontN.x != 0.f)
                ? 0.5f * (ladder.maxs.x - ladder.mins.x)
                : 0.5f * (ladder.maxs.y - ladder.mins.y);
            Vec3 offsetStart{center.x + frontN.x * (faceOff + kPlayerRadius),
                             center.y + frontN.y * (faceOff + kPlayerRadius),
                             ladder.mins.z};
            const uint16_t offsetPoly = NearestLadderBase(grid, nav, offsetStart, 128.f);
            if (offsetPoly != kInvalidPoly) {
                l.start = offsetStart;
                l.startPoly = offsetPoly;
            } else {
                l.start = {center.x, center.y, ladder.mins.z};
                l.startPoly = NearestLadderBase(grid, nav, l.start, 128.f);
            }
        } else {
            l.start = {center.x, center.y, ladder.mins.z};
            l.startPoly = NearestLadderBase(grid, nav, l.start, 128.f);
        }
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
    JumpLinks(geom,grid,cfg,nav,stats);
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

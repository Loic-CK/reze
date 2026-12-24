#include "nav_baker_internal.h"
#include "steering.h"
#include "nav_io.h"

#include <tuple>

namespace reze::bot_brain::baker {
namespace {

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

bool ClearArc(Grid& g, Vec3 a, Vec3 b, const JumpPlan& plan, const BakeConfig& cfg) {
    float rise = std::sqrt(2*kGoldSrcJumpApex/kDefaultGravity);
    float height = plan.needsCrouch ? kCrouchHeight : cfg.agentHeight;
    int samples = std::max(2,int(std::ceil(2*plan.horizontalDist/g.size)));
    bool crossedGap = false;
    for (int i = 1; i < samples; ++i) {
        float f = float(i)/float(samples);
        Vec3 p = a+(b-a)*f;
        int x = g.cell(p.x,g.origin.x,g.width), y = g.cell(p.y,g.origin.y,g.height);
        if (!g.inside(x,y)) return false;
        float dt = f*plan.airTimeSec-rise;
        float feet = a.z+kGoldSrcJumpApex-0.5f*kDefaultGravity*dt*dt;
        if (plan.needsCrouch) feet += kDuckLift;
        auto& col = g.at(x,y);
        bool support = false;
        for (const auto& s : col) {
            if (s.walk && std::abs(s.z-a.z) <= cfg.stepHeight) support = true;
            if (s.low >= feet+height || s.z <= feet) continue;
            if (!s.walk || s.z > feet+cfg.stepHeight) return false;
        }
        crossedGap |= !support;
    }
    return crossedGap;
}

// Project onto facing edges, centering the launch in their common interval.
bool Endpoints(const NavMeshData& nav, const NavPoly& from, int edge, const NavPoly& to,
               Bounds target, float step, Vec3& a, Vec3& b) {
    // Only the dropoff segment of a subdivided side can be used for launch.
    Vec3 first = nav.verts[from.verts[edge]], last = nav.verts[from.verts[(edge+1)%from.vertCount]];
    bool vertical = first.x == last.x;
    bool positive = vertical ? last.y > first.y : last.x < first.x;
    auto [left,right] = target;
    float Vec3::*axis = vertical ? &Vec3::x : &Vec3::y;
    float Vec3::*side = vertical ? &Vec3::y : &Vec3::x;
    a = first;
    b = positive ? left : right;
    float gap = (b.*axis-a.*axis)*(positive ? 1.f : -1.f);
    if (gap <= 0 || gap < step || gap > 240) return false;
    auto [lo,hi] = std::minmax(first.*side,last.*side);
    float mid = (std::max(lo,left.*side)+std::min(hi,right.*side))*0.5f;
    a.*side = std::clamp(mid,lo,hi);
    b.*side = std::clamp(mid,left.*side,right.*side);
    if ((a-b).length2D() > 240) return false;
    a.z = PolyHeightAt(nav,from,a);
    b.z = PolyHeightAt(nav,to,b);
    return b.z-a.z >= -256 && b.z-a.z <= 63;
}

struct Candidate {
    OffMeshLink link;
    float distance;
    bool sameComponent;
    bool operator<(const Candidate& other) const {
        return std::tie(sameComponent,distance,link.startPoly,link.endPoly)
             < std::tie(other.sameComponent,other.distance,other.link.startPoly,other.link.endPoly);
    }
};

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
    std::vector<uint16_t> comp(nav.polyCount,kInvalidPoly), queue;
    std::vector<Bounds> boxes;
    for (uint16_t i = 0; i < nav.polyCount; ++i) {
        boxes.push_back(Box(nav,nav.polys[i]));
        if (comp[i] != kInvalidPoly) continue;
        comp[i] = i;
        queue.assign(1,i);
        for (size_t head = 0; head < queue.size(); ++head) {
            const auto& p = nav.polys[queue[head]];
            for (int e = 0; e < p.vertCount; ++e) {
                auto j = p.neighbors[e];
                if (j >= nav.polyCount || comp[j] != kInvalidPoly) continue;
                comp[j] = i;
                queue.push_back(j);
            }
        }
    }
    std::vector<uint16_t> skip(nav.polyCount,kInvalidPoly);
    std::vector<Candidate> jumps, crouches;
    size_t slots = kMaxOffMeshLinks-nav.offMeshLinks.size();
    for (uint16_t i = 0; i < nav.polyCount && slots; ++i) {
        const auto& p = nav.polys[i];
        if (std::find(p.neighbors,p.neighbors+p.vertCount,kBorderDropoff) == p.neighbors+p.vertCount)
            continue;
        skip[i] = i;
        for (int e = 0; e < p.vertCount; ++e)
            if (p.neighbors[e] < nav.polyCount) skip[p.neighbors[e]] = i;
        for (const auto& l : nav.offMeshLinks) {
            if (l.startPoly == i) skip[l.endPoly] = i;
            if (l.bidirectional && l.endPoly == i) skip[l.startPoly] = i;
        }
        for (uint16_t j = 0; j < nav.polyCount; ++j) {
            if (skip[j] == i) continue;
            Candidate best{{},0,false};
            best.link.type = 255;
            for (int e = 0; e < p.vertCount; ++e) {
                if (p.neighbors[e] != kBorderDropoff) continue;
                Vec3 a, b;
                if (!Endpoints(nav,p,e,nav.polys[j],boxes[j],cfg.stepHeight,a,b)) continue;
                auto plan = EvaluateJumpKinematics(a,b);
                if (!plan.feasible) continue;
                Candidate c{{a,b,i,j},plan.horizontalDist,comp[i] == comp[j]};
                c.link.type = uint8_t(plan.needsCrouch ? OffMeshType::CrouchJump : OffMeshType::Jump);
                if ((best.link.type == 255 || c < best) && ClearArc(grid,a,b,plan,cfg)) best = c;
            }
            if (best.link.type == 255) continue;
            auto& candidates = best.link.type == uint8_t(OffMeshType::Jump) ? jumps : crouches;
            candidates.push_back(best);
            std::push_heap(candidates.begin(),candidates.end());
            if (candidates.size() > slots) {
                std::pop_heap(candidates.begin(),candidates.end());
                candidates.pop_back();
            }
        }
    }
    // Alternate types within each priority tier, consuming spare slots from either.
    std::sort_heap(jumps.begin(),jumps.end());
    std::sort_heap(crouches.begin(),crouches.end());
    size_t j = 0, c = 0;
    for (bool same : {false,true}) {
        while (slots) {
            bool jump = j < jumps.size() && jumps[j].sameComponent == same;
            bool crouch = c < crouches.size() && crouches[c].sameComponent == same;
            if (!jump && !crouch) break;
            if (jump) {
                nav.offMeshLinks.push_back(jumps[j++].link);
                ++stats.jumpLinks;
                --slots;
            }
            if (slots && crouch) {
                nav.offMeshLinks.push_back(crouches[c++].link);
                ++stats.crouchJumpLinks;
                --slots;
            }
        }
    }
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

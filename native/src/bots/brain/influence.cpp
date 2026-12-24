#include "influence.h"
#include "nav_io.h"

#include <algorithm>
#include <numbers>

namespace reze::bot_brain {
namespace {

float Unit(float x) { return std::clamp(FiniteOrZero(x), 0.f, 1.f); }

void Flood(const NavMeshData& nav, uint16_t source, float range,
           std::array<float, kMaxPolys>& layer, NavInfluenceSoA& inf) {
    if (++inf.gen == 0) {
        inf.visitGen.fill(0);
        ++inf.gen;
    }
    inf.queue[0] = source;
    inf.dist[source] = 0;
    inf.visitGen[source] = inf.gen;
    size_t tail = 1;
    for (size_t head = 0; head < tail; ++head) {
        const auto p = inf.queue[head];
        const float ratio = inf.dist[p] / range;
        layer[p] = std::max(layer[p], 1.f - ratio * ratio);
        const auto& poly = nav.polys[p];
        for (int e = 0; e < poly.vertCount; ++e) {
            const auto q = poly.neighbors[e];
            if (q >= nav.polyCount || inf.visitGen[q] == inf.gen) continue;
            const float d = inf.dist[p] + poly.center.distTo(nav.polys[q].center);
            if (!(d < range)) continue;
            inf.visitGen[q] = inf.gen;
            inf.dist[q] = d;
            inf.queue[tail++] = q;
        }
    }
}

constexpr int kBins = 128;
constexpr float kSight = 1200;

int Bearing(Vec3 delta) {
    const float angle = std::atan2(delta.y, delta.x);
    return static_cast<int>((angle / std::numbers::pi_v<float> + 1.f) * (kBins / 2)) % kBins;
}

double Cross(Vec3 a, Vec3 b) {
    return double(a.x) * b.y - double(a.y) * b.x;
}

// All three points are relative to the threat. A target must lie between
// the two silhouette rays AND beyond the wall segment to be in shadow.
bool Shadowed(Vec3 a, Vec3 b, Vec3 target) {
    return Cross(a, target) >= 0 && Cross(target, b) >= 0 &&
           Cross(b-a, target-a) <= 0;
}

void Visibility(const NavMeshData& nav, uint16_t seed, NavInfluenceSoA& inf) {
    const auto origin = nav.polys[seed].center;
    std::array<uint16_t, kBins> heads;
    heads.fill(kInvalidPoly);
    // Flood scratch is idle. Use queue as a linked list per angular bin.
    for (uint16_t p = 0; p < nav.polyCount; ++p) {
        const Vec3 delta = nav.polys[p].center - origin;
        const float distance = delta.length();
        if (!(distance < kSight)) continue;
        auto& head = heads[Bearing(delta)];
        inf.queue[p] = head;
        head = p;
        inf.dist[p] = distance;
    }
    for (const auto& poly : nav.polys) {
        for (int e = 0; e < poly.vertCount; ++e) {
            if (poly.neighbors[e] != kBorderWall) continue;
            const auto i = poly.verts[e], j = poly.verts[(e+1) % poly.vertCount];
            if (i >= nav.verts.size() || j >= nav.verts.size()) continue;
            Vec3 a = nav.verts[i] - origin, b = nav.verts[j] - origin;
            if (!FinitePosition(a) || !FinitePosition(b)) continue;
            if (std::min(a.x,b.x) > kSight || std::max(a.x,b.x) < -kSight ||
                std::min(a.y,b.y) > kSight || std::max(a.y,b.y) < -kSight) continue;
            const double orient = Cross(a,b);
            if (orient == 0) continue;
            if (orient < 0) std::swap(a,b);
            const int last = Bearing(b);
            for (int bin = Bearing(a); ; bin = (bin+1) % kBins) {
                auto* link = &heads[bin];
                while (*link != kInvalidPoly) {
                    const auto p = *link;
                    if (Shadowed(a,b,nav.polys[p].center-origin)) *link = inf.queue[p];
                    else link = &inf.queue[p];
                }
                if (bin == last) break;
            }
        }
    }
    for (auto head : heads)
        for (auto p = head; p != kInvalidPoly; p = inf.queue[p])
            inf.lineOfFire[p] = std::max(inf.lineOfFire[p], 1.f - inf.dist[p] / kSight);
}

} // namespace

void BuildStaticInfluence(const NavMeshData& nav, NavInfluenceSoA& inf) {
    inf.zombieThreat.fill(0);
    inf.allyDensity.fill(0);
    inf.chokeIndex.fill(0);
    inf.lineOfFire.fill(0);
    inf.holdAffinity.fill(0);
    inf.holdDesirability.fill(0);
    inf.visitGen.fill(0);
    inf.gen = 0;
    for (uint16_t p = 0; p < nav.polyCount; ++p) {
        const auto& poly = nav.polys[p];
        float width = 0;
        bool shared = false;
        for (int e = 0; e < poly.vertCount; ++e) {
            if (poly.neighbors[e] >= nav.polyCount || !std::isfinite(poly.portalWidth[e])) continue;
            if (!shared || poly.portalWidth[e] < width) width = poly.portalWidth[e];
            shared = true;
        }
        if (!shared) width = FiniteOrZero(poly.minClearance);
        inf.chokeIndex[p] = Unit(64.f / std::max(width, 16.f));
    }
}

void UpdateInfluenceMaps(const NavMeshData& nav, const NavMeshFlowSoA& flow,
                         const BotAgentView* agents, size_t count, int zombieTeam, NavInfluenceSoA& inf) {
    inf.zombieThreat.fill(0);
    inf.allyDensity.fill(0);
    inf.lineOfFire.fill(0);
    if (!agents) return;
    std::array<uint16_t, 4> seeds;
    seeds.fill(kInvalidPoly);
    for (size_t i = 0; i < std::min<size_t>(count, kMaxBots); ++i) {
        const auto& agent = agents[i];
        auto p = agent.polyRef;
        if (p >= nav.polyCount) p = LocatePoly(nav, agent.pos);
        if (p >= nav.polyCount || !FinitePosition(nav.polys[p].center)) continue;
        if (agent.team != zombieTeam) {
            Flood(nav, p, 240, inf.allyDensity, inf);
            continue;
        }
        Flood(nav, p, 900, inf.zombieThreat, inf);
        // All zombie sources have unit strength. Prefer the leading distinct sources.
        for (auto& seed : seeds) {
            if (seed == p) break;
            if (seed == kInvalidPoly || (std::isfinite(flow.flowDist[p]) &&
                (!std::isfinite(flow.flowDist[seed]) || flow.flowDist[p] < flow.flowDist[seed])))
                std::swap(p, seed);
            if (p == kInvalidPoly) break;
        }
    }
    for (auto seed : seeds)
        if (seed != kInvalidPoly) Visibility(nav, seed, inf);
}

void ComputeHoldDesirability(const NavMeshData& nav, const NavMeshFlowSoA& flow,
                             float flowMin, float flowMax, NavInfluenceSoA& inf) {
    inf.holdDesirability.fill(0);
    if (!std::isfinite(flowMin) || !std::isfinite(flowMax)) return;
    for (uint16_t p = 0; p < nav.polyCount; ++p) {
        const float d = flow.flowDist[p];
        if (!(d >= flowMin && d <= flowMax)) continue;
        inf.holdDesirability[p] = Unit(.35f * inf.lineOfFire[p] + .30f * inf.chokeIndex[p] +
            .20f * inf.holdAffinity[p] - .35f * inf.zombieThreat[p] - .20f * inf.allyDensity[p]);
    }
}

} // namespace reze::bot_brain

#include "bot_nav_private.h"

namespace reze::bot_nav {

#ifdef REZE_BOT_SPLIT_BUILD
namespace bot_nav_private {
#else
namespace {
#endif

bool FinitePoint(const Vec3& p) {
    return std::isfinite(p.x) && std::isfinite(p.y) && std::isfinite(p.z) &&
           std::fabs(p.x) <= 65536.0f && std::fabs(p.y) <= 65536.0f && std::fabs(p.z) <= 65536.0f;
}

std::string ToLower(const std::string& s) {
    std::string out;
    out.reserve(s.size());
    for (unsigned char c : s) {
        out.push_back(static_cast<char>(std::tolower(c)));
    }
    return out;
}

int64_t MakeGridKey(int gx, int gy, int gz) {
    const uint64_t ux = static_cast<uint64_t>(gx + 1024) & 0xFFFFFu;
    const uint64_t uy = static_cast<uint64_t>(gy + 1024) & 0xFFFFFu;
    const uint64_t uz = static_cast<uint64_t>(gz + 512) & 0xFFFFFu;
    return static_cast<int64_t>((ux << 40) | (uy << 20) | uz);
}

int QuantizeCoord(float v, float step) {
    return static_cast<int>(std::llround(v / step));
}

bool PointInsideAabb(const Vec3& p, const Vec3& bMin, const Vec3& bMax, float margin) {
    return p.x >= bMin.x - margin && p.x <= bMax.x + margin &&
           p.y >= bMin.y - margin && p.y <= bMax.y + margin &&
           p.z >= bMin.z - margin && p.z <= bMax.z + margin;
}

bool InsideAnyAabb(const Vec3& p, const std::vector<WallAabb>& boxes, float margin) {
    for (const auto& b : boxes) {
        if (PointInsideAabb(p, b.min, b.max, margin)) return true;
    }
    return false;
}

bool SegmentIntersectsAabb(const Vec3& a, const Vec3& b, const Vec3& bMin, const Vec3& bMax, float margin) {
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

int AddNode(NavGraph& g,
            const Vec3& pos,
            int stage,
            bool isPortal,
            int linkedBspIndex,
            float dedupRadius,
            bool isGrid,
            bool isSpawn,
            int gx,
            int gy,
            int gz) {
    if (!isPortal && !isGrid && dedupRadius > 0.0f) {
        const float rSq = dedupRadius * dedupRadius;
        for (const auto& n : g.nodes) {
            if (!n.isPortal && !n.isGrid && (n.pos - pos).lengthSq() <= rSq) {
                if (isSpawn) {
                    const_cast<NavNode&>(n).isSpawn = true;
                }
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
    node.isGrid = isGrid;
    node.isSpawn = isSpawn;
    node.gx = gx;
    node.gy = gy;
    node.gz = gz;
    node.linkedBspIndex = linkedBspIndex;
    g.nodes.push_back(std::move(node));
    g.adj.emplace_back();
    if (isGrid) ++g.gridNodes;
    return id;
}

void AddEdge(NavGraph& g,
             int from,
             int to,
             NavEdgeKind kind,
             float baseCost,
             int linkedBspIndex,
             int linkedEntId,
             bool verifiedStatic) {
    if (from < 0 || to < 0 || from == to) return;
    if (static_cast<int>(g.edges.size()) >= kMaxEdges) return;
    for (int edgeIdx : g.adj[static_cast<size_t>(from)]) {
        NavEdge& existing = g.edges[static_cast<size_t>(edgeIdx)];
        if (existing.to == to && existing.kind == kind && existing.linkedBspIndex == linkedBspIndex) {
            if (verifiedStatic) existing.verifiedStatic = true;
            return;
        }
    }
    const int edgeId = static_cast<int>(g.edges.size());
    NavEdge edge{from, to, kind, std::max(1.0f, baseCost), linkedBspIndex, linkedEntId};
    edge.verifiedStatic = verifiedStatic;
    g.edges.push_back(edge);
    g.adj[static_cast<size_t>(from)].push_back(edgeId);
}

bool HasPortalEdgeBetween(const NavGraph& g, int u, int v) {
    for (int eid : g.adj[static_cast<size_t>(u)]) {
        const NavEdge& e = g.edges[static_cast<size_t>(eid)];
        if (e.to == v && e.kind != NavEdgeKind::Walk) return true;
    }
    return false;
}

bool HasEdgeKindTo(const NavGraph& g, int u, int v, NavEdgeKind kind) {
    for (int eid : g.adj[static_cast<size_t>(u)]) {
        const NavEdge& e = g.edges[static_cast<size_t>(eid)];
        if (e.to == v && e.kind == kind) return true;
    }
    return false;
}

void ClassifySegment(const NavGraph& g,
                     const bot_world::WorldSnapshot& world,
                     const Vec3& a,
                     const Vec3& b,
                     bool useWorldTraceLine,
                     bool& outBlockedByWall,
                     NavEdgeKind& outKind,
                     int& outLinkedBsp,
                     int& outLinkedEnt) {
    outBlockedByWall = false;
    outKind = NavEdgeKind::Walk;
    outLinkedBsp = -1;
    outLinkedEnt = 0;

    if (!useWorldTraceLine) {
        for (const auto& w : g.syntheticWalls) {
            if (SegmentIntersectsAabb(a, b, w.min, w.max, 4.0f)) {
                outBlockedByWall = true;
                return;
            }
        }
    }

    for (const auto& d : world.doors) {
        if (!d.isBlocking) continue;
        if (SegmentIntersectsAabb(a, b, d.absMin, d.absMax, 8.0f)) {
            outKind = NavEdgeKind::Door;
            outLinkedBsp = d.bspIndex;
            outLinkedEnt = d.entId;
            return;
        }
    }

    for (const auto& brk : world.breakables) {
        if (brk.kind == BspBreakableKind::Boss) continue;
        if (brk.kind == BspBreakableKind::DenialBridge) {
            if (brk.isBroken && SegmentIntersectsAabb(a, b, brk.absMin, brk.absMax, 40.0f)) {
                outBlockedByWall = true;
                return;
            }
            continue;
        }
        if (brk.isBroken || !brk.isBlocking) continue;
        if (SegmentIntersectsAabb(a, b, brk.absMin, brk.absMax, 8.0f)) {
            outKind = NavEdgeKind::Breakable;
            outLinkedBsp = brk.bspIndex;
            outLinkedEnt = brk.entId;
            return;
        }
    }

    if (useWorldTraceLine) {
        const auto tr = engine::TraceLine(a + Vec3{0.0f, 0.0f, 36.0f}, b + Vec3{0.0f, 0.0f, 36.0f}, 0, true);
        if (tr.startSolid || tr.allSolid || tr.fraction < 0.999f) {
            outBlockedByWall = true;
        }
    }
}

bool HasContinuousFloor(const NavGraph& g, const Vec3& a, const Vec3& b, QueryBudget* budget,
                        bool crouched, float crouchOffset) {
    const float dist = a.distTo(b);
    if (dist > 1024.0f) return false;
    const int steps = std::max(1, static_cast<int>(std::ceil(dist / 32.0f)));
    const float minEndZ = std::min(a.z, b.z);
    const float maxEndZ = std::max(a.z, b.z);
    float previousZ = a.z;
    for (int i = 0; i <= steps; ++i) {
        const float t = static_cast<float>(i) / static_cast<float>(steps);
        const Vec3 mid = a + (b - a) * t;
        if (InsideAnyAabb(mid, g.waterBoxes, 24.0f)) continue;
        if (budget && --budget->traces < 0) return false;
        const Vec3 offset = crouched ? Vec3{0, 0, crouchOffset} : Vec3{};
        const auto tr = engine::TraceHull(
            mid + offset + Vec3{0.0f, 0.0f, crouched ? 2.0f : 20.0f},
            mid + offset - Vec3{0.0f, 0.0f, 40.0f}, crouched ? 3 : 1, 0, true);
        if (tr.startSolid || tr.allSolid || tr.fraction >= 1.0f || tr.planeNormal.z < 0.65f) {
            return false;
        }
        const float floorZ = tr.endPos.z - offset.z;
        if (floorZ > maxEndZ + 28.0f ||
            floorZ < minEndZ - 48.0f ||
            (floorZ - previousZ) > 26.0f ||
            (previousZ - floorZ) > 64.0f ||
            InsideAnyAabb(tr.endPos - Vec3{0, 0, 32}, g.lethalHurts, 4.0f)) {
            return false;
        }
        previousZ = floorZ;
    }
    return true;
}

bool ClearHull(const Vec3& a, const Vec3& b, int hull, QueryBudget& budget) {
    if (--budget.traces < 0) return false;
    const auto tr = engine::TraceHull(a, b, hull, 0, true);
    return !tr.startSolid && !tr.allSolid && tr.fraction >= 0.999f;
}

bool FeasibleMotion(const NavGraph& g, const bot_world::WorldSnapshot& world,
                    const Vec3& a, const Vec3& b, NavEdgeKind kind, bool live, QueryBudget& budget) {
    if (!FinitePoint(a) || !FinitePoint(b)) return false;
    bool wall = false;
    NavEdgeKind obstruction;
    int bsp, ent;
    ClassifySegment(g, world, a, b, false, wall, obstruction, bsp, ent);
    if (wall || obstruction != NavEdgeKind::Walk) return false;
    for (const auto& hurt : g.lethalHurts) {
        if (SegmentIntersectsAabb(a, b, hurt.min, hurt.max, 0)) return false;
    }
    const float dz = b.z - a.z;
    const float d2 = (b - a).length2D();
    if (kind == NavEdgeKind::Walk || kind == NavEdgeKind::Crouch) {
        if (std::fabs(dz) > std::max(24.0f, d2 * 0.7f) || d2 > 1024.0f) return false;
        if (!live) return dz <= 24.0f && dz >= -64.0f; // No synthetic collision floors/ramp evidence.
        if (kind == NavEdgeKind::Crouch) {
            // BSP/grid points use standing centers; captured ducked player origins
            // are already 18 units lower. Accept either only after a hull/floor check.
            for (float offsetZ : {-18.0f, 0.0f}) {
                const Vec3 offset{0, 0, offsetZ + 2};
                if (ClearHull(a + offset, b + offset, 3, budget) &&
                    HasContinuousFloor(g, a, b, &budget, true, offsetZ)) return true;
            }
            return false;
        }
        if (!ClearHull(a + Vec3{0, 0, 2}, b + Vec3{0, 0, 2}, 1, budget)) {
            if (!ClearHull(a, a + Vec3{0, 0, 20}, 1, budget) ||
                !ClearHull(a + Vec3{0, 0, 20}, b + Vec3{0, 0, 20}, 1, budget)) return false;
        }
        return HasContinuousFloor(g, a, b, &budget);
    }
    if (kind == NavEdgeKind::Ladder) {
        bool inLadder = false;
        for (const auto& ladder : g.ladders) {
            if (PointInsideAabb(a, ladder.min, ladder.max, 48) &&
                PointInsideAabb(b, ladder.min, ladder.max, 48)) inLadder = true;
        }
        return inLadder && d2 <= 128.0f && (!live || ClearHull(a, b, 3, budget));
    }
    if (kind == NavEdgeKind::Swim) {
        const Vec3 mid = (a + b) * 0.5f;
        return d2 <= 512 && InsideAnyAabb(a, g.waterBoxes, 24) &&
               InsideAnyAabb(b, g.waterBoxes, 24) && InsideAnyAabb(mid, g.waterBoxes, 24) &&
               (!live || ClearHull(a, b, 3, budget));
    }
    if (kind != NavEdgeKind::Jump && kind != NavEdgeKind::DoubleJump) return false;
    const bool twice = kind == NavEdgeKind::DoubleJump;
    float gravity = live ? engine::GetCvarFloat("sv_gravity") : 800.0f;
    if (!std::isfinite(gravity) || gravity <= 0) gravity = 800.0f;
    gravity = std::clamp(gravity, 400.0f, 2000.0f);
    // The motor releases and reapplies jump once vertical speed falls to 85u/s.
    constexpr float impulse = 268.0f;
    const float apexHeight = impulse * impulse / (2.0f * gravity);
    const float boostTime = (impulse - 85.0f) / gravity;
    const float boostHeight = impulse * boostTime - gravity * boostTime * boostTime * 0.5f;
    const float maxHeight = apexHeight + (twice ? boostHeight : 0.0f);
    if (dz > maxHeight || dz < -64 || d2 > (twice ? 340.0f : 240.0f)) return false;
    const float flight = (twice ? boostTime : 0.0f) +
        (impulse + std::sqrt(std::max(0.0f, impulse * impulse - 2 * gravity * (dz - (twice ? boostHeight : 0))))) / gravity;
    if (flight <= 0 || d2 / flight > 260) return false;
    if (!live) return true;
    if (!HasContinuousFloor(g, a, a, &budget) || !HasContinuousFloor(g, b, b, &budget)) return false;
    Vec3 prev = a;
    const int samples = std::max(8, static_cast<int>(std::ceil(flight / 0.05f)));
    for (int i = 1; i <= samples; ++i) {
        const float t = flight * i / samples;
        const float local = twice && t > boostTime ? t - boostTime : t;
        const float height = (twice && t > boostTime ? boostHeight : 0.0f) + impulse * local - gravity * local * local * 0.5f;
        Vec3 point = a + (b - a) * (t / flight);
        point.z = a.z + height;
        if (!ClearHull(prev, point, 1, budget)) return false;
        prev = point;
    }
    return true;
}

bool SnapToWalkableFloor(const Vec3& rawPos, const std::vector<WallAabb>& lethalHurts, Vec3& outPos, int& traceOps) {
    auto tryDrop = [&](const Vec3& start, float depth) -> bool {
        if (traceOps >= kMaxTraceOps) return false;
        ++traceOps;
        const auto tr = engine::TraceHull(start, start - Vec3{0.0f, 0.0f, depth}, 1, 0, true);
        if (tr.startSolid || tr.allSolid || tr.fraction >= 1.0f) return false;
        if (tr.planeNormal.z < 0.65f) return false;
        if (InsideAnyAabb(tr.endPos, lethalHurts, 4.0f)) return false;
        outPos = tr.endPos;
        return true;
    };

    if (tryDrop(rawPos + Vec3{0.0f, 0.0f, 24.0f}, 220.0f)) return true;
    return tryDrop(rawPos + Vec3{0.0f, 0.0f, 56.0f}, 240.0f);
}

#ifdef REZE_BOT_SPLIT_BUILD
} // namespace bot_nav_private
#else
} // namespace
#endif

} // namespace reze::bot_nav

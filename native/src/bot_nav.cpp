// ReZE Native — Stage-Keyed Tactical Nav-Graph, 3D Walkable Flood-Fill & Precondition Solver (pure C++20)
//
// Includes ONLY "engine_api.h" and C++20 stdlib headers.
// Combines BSP causal anchors (doors, breakables, vehicles, teleports, ladders,
// buttons) with a 3D TraceHull walkable floor flood-fill mesh on live maps,
// spawn-distance Dijkstra progression ordering, path string-pulling, and
// recursive GOAP-lite precondition solving.

#include "engine_api.h"

#include <algorithm>
#include <array>
#include <cctype>
#include <cmath>
#include <cstdint>
#include <limits>
#include <queue>
#include <string>
#include <unordered_map>
#include <unordered_set>
#include <utility>
#include <vector>

namespace reze::bot_nav {

namespace {

constexpr int kMaxNodes = 3000;
constexpr int kMaxEdges = 18000;
constexpr int kMaxFloodNodes = 2600;
constexpr int kMaxTraceOps = 80000;
constexpr float kGridStep = 128.0f;
constexpr float kZBucket = 64.0f;
constexpr float kInfCost = 1e9f;
constexpr size_t kMaxLearnedRoutes = 8000;

struct NavNode {
    int id = 0;
    int stage = 0;
    Vec3 pos{};
    bool isPortal = false;
    bool isGrid = false;
    bool isSpawn = false;
    int gx = 0;
    int gy = 0;
    int gz = 0;
    int linkedBspIndex = -1;
    int learnedRoute = -1;
};

struct NavEdge {
    int from = -1;
    int to = -1;
    NavEdgeKind kind = NavEdgeKind::Walk;
    float baseCost = 0.0f;
    int linkedBspIndex = -1;
    int linkedEntId = 0;
    std::array<int, 4> evidence{-1, -1, -1, -1};
    bool learned = false;
    bool verifiedStatic = false;
};

struct WallAabb {
    Vec3 min{};
    Vec3 max{};
};

struct NavGraph {
    std::string mapName;
    bool built = false;
    int gridNodes = 0;
    int spawnReachableNodes = 0;
    Vec3 reachMin{};
    Vec3 reachMax{};
    std::vector<NavNode> nodes;
    std::vector<NavEdge> edges;
    std::vector<std::vector<int>> adj;
    std::vector<WallAabb> syntheticWalls;
    std::vector<WallAabb> lethalHurts;
    std::vector<WallAabb> waterBoxes;
    std::vector<WallAabb> ladders;
    size_t baseNodes = 0;
    size_t baseEdges = 0;
    std::vector<float> spawnDist;
    std::vector<NavProgressionTarget> progressionTargets;

    std::unordered_map<int, size_t> doorByBsp;
    std::unordered_map<int, size_t> breakableByBsp;
    std::unordered_map<int, size_t> vehicleByBsp;
    std::unordered_map<int, size_t> teleportByBsp;
    std::unordered_map<int, size_t> buttonByBsp;
};

NavGraph g_graph{};
std::vector<LearnedRoute> g_learnedRoutes;
uint32_t g_roamSeed = 0x9E3779B9u;

struct QueryBudget {
    int traces = 4096;
    int expansions = 12000;
    int plans = 12;
    std::unordered_set<int> invalidEdges;
};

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

bool PointInsideAabb(const Vec3& p, const Vec3& bMin, const Vec3& bMax, float margin = 0.0f) {
    return p.x >= bMin.x - margin && p.x <= bMax.x + margin &&
           p.y >= bMin.y - margin && p.y <= bMax.y + margin &&
           p.z >= bMin.z - margin && p.z <= bMax.z + margin;
}

bool InsideAnyAabb(const Vec3& p, const std::vector<WallAabb>& boxes, float margin = 8.0f) {
    for (const auto& b : boxes) {
        if (PointInsideAabb(p, b.min, b.max, margin)) return true;
    }
    return false;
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

int AddNode(NavGraph& g,
            const Vec3& pos,
            int stage,
            bool isPortal,
            int linkedBspIndex,
            float dedupRadius,
            bool isGrid = false,
            bool isSpawn = false,
            int gx = 0,
            int gy = 0,
            int gz = 0) {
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
             bool verifiedStatic = false) {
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

bool HasContinuousFloor(const NavGraph& g, const Vec3& a, const Vec3& b, QueryBudget* budget = nullptr,
                        bool crouched = false, float crouchOffset = -18.0f) {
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

void FloodFillWalkableGrid(NavGraph& g,
                           const bot_world::WorldSnapshot& world,
                           int anchorCount) {
    int traceOps = 0;
    std::unordered_map<int64_t, std::vector<int>> gridBuckets;
    std::queue<int> bfs;

    auto findNearbyGridNode = [&](int gx, int gy, float z) -> int {
        const int gz = QuantizeCoord(z, kZBucket);
        for (int dzb = -1; dzb <= 1; ++dzb) {
            auto it = gridBuckets.find(MakeGridKey(gx, gy, gz + dzb));
            if (it == gridBuckets.end()) continue;
            for (int nid : it->second) {
                if (std::fabs(g.nodes[static_cast<size_t>(nid)].pos.z - z) <= 44.0f) {
                    return nid;
                }
            }
        }
        return -1;
    };

    auto trySeedGridNode = [&](const Vec3& rawPos) -> int {
        if (g.gridNodes >= kMaxFloodNodes || static_cast<int>(g.nodes.size()) >= kMaxNodes) {
            return -1;
        }
        const int gx = QuantizeCoord(rawPos.x, kGridStep);
        const int gy = QuantizeCoord(rawPos.y, kGridStep);
        const Vec3 snappedXY{static_cast<float>(gx) * kGridStep, static_cast<float>(gy) * kGridStep, rawPos.z};
        Vec3 floorPos{};
        bool ok = SnapToWalkableFloor(snappedXY, g.lethalHurts, floorPos, traceOps) &&
                  (std::fabs(floorPos.z - rawPos.z) <= 64.0f);
        if (!ok) {
            ok = SnapToWalkableFloor(rawPos, g.lethalHurts, floorPos, traceOps);
        }
        if (!ok) {
            return -1;
        }
        const int existing = findNearbyGridNode(gx, gy, floorPos.z);
        if (existing >= 0) return existing;

        const int gz = QuantizeCoord(floorPos.z, kZBucket);
        const int nid = AddNode(g, floorPos, 0, false, -1, 0.0f, true, false, gx, gy, gz);
        if (nid >= 0) {
            gridBuckets[MakeGridKey(gx, gy, gz)].push_back(nid);
            bfs.push(nid);
        }
        return nid;
    };

    static constexpr int kDirs[4][2] = {{1, 0}, {-1, 0}, {0, 1}, {0, -1}};
    std::vector<int> gridNodeIds;
    gridNodeIds.reserve(kMaxFloodNodes);

    auto runBfs = [&](int nodeBudget, int traceBudget) {
        while (!bfs.empty() && g.gridNodes < nodeBudget && traceOps < traceBudget) {
            const int u = bfs.front();
            bfs.pop();
            gridNodeIds.push_back(u);

            const NavNode uNode = g.nodes[static_cast<size_t>(u)];
            bool uInWater = false;
            float uWaterMaxZ = uNode.pos.z;
            for (const auto& wb : g.waterBoxes) {
                if (PointInsideAabb(uNode.pos, wb.min, wb.max, 32.0f)) {
                    if (!uInWater || wb.max.z > uWaterMaxZ) {
                        uWaterMaxZ = wb.max.z;
                    }
                    uInWater = true;
                }
            }

            std::array<bool, 4> cardOk{false, false, false, false};
            for (int dIdx = 0; dIdx < 4; ++dIdx) {
                if (traceOps >= traceBudget || static_cast<int>(g.edges.size()) >= kMaxEdges) break;

                const auto& dir = kDirs[dIdx];
                const int ngx = uNode.gx + dir[0];
                const int ngy = uNode.gy + dir[1];
                const float nx = static_cast<float>(ngx) * kGridStep;
                const float ny = static_cast<float>(ngy) * kGridStep;

                int usedHull = 1;
                bool needJump = false;
                bool needCrouch = false;
                bool isRampClimb = false;
                Vec3 endTop{};
                bool cleared = false;

                // Probe 1a: flat walk (z + 6)
                ++traceOps;
                auto tr = engine::TraceHull(uNode.pos + Vec3{0.0f, 0.0f, 6.0f}, Vec3{nx, ny, uNode.pos.z + 6.0f}, 1, 0, true);
                if (!tr.startSolid && !tr.allSolid && tr.fraction >= 0.96f) {
                    endTop = tr.endPos;
                    cleared = true;
                }

                // Probe 1b: GoldSrc step-up (z + 20)
                if (!cleared && traceOps < traceBudget) {
                    ++traceOps;
                    tr = engine::TraceHull(uNode.pos + Vec3{0.0f, 0.0f, 20.0f}, Vec3{nx, ny, uNode.pos.z + 20.0f}, 1, 0, true);
                    if (!tr.startSolid && !tr.allSolid && tr.fraction >= 0.96f) {
                        endTop = tr.endPos;
                        cleared = true;
                    }
                }

                // Probe 1c: 2-substep walkable ramp / stepped-ledge / water-exit probe (64u + 64u)
                if (!cleared && traceOps + 4 <= traceBudget) {
                    const float startZ = uInWater ? std::max(uNode.pos.z, uWaterMaxZ) : uNode.pos.z;
                    const float midX = (uNode.pos.x + nx) * 0.5f;
                    const float midY = (uNode.pos.y + ny) * 0.5f;
                    ++traceOps;
                    const auto up1 = engine::TraceHull(
                        Vec3{uNode.pos.x, uNode.pos.y, startZ},
                        Vec3{uNode.pos.x, uNode.pos.y, startZ + 56.0f}, 1, 0, true);
                    if (!up1.startSolid && !up1.allSolid && up1.fraction >= 0.90f) {
                        ++traceOps;
                        const auto tr1 = engine::TraceHull(
                            Vec3{uNode.pos.x, uNode.pos.y, startZ + 56.0f},
                            Vec3{midX, midY, startZ + 56.0f}, 1, 0, true);
                        if (!tr1.startSolid && !tr1.allSolid && tr1.fraction >= 0.96f) {
                            ++traceOps;
                            const auto midDrop = engine::TraceHull(
                                tr1.endPos, Vec3{midX, midY, tr1.endPos.z - 120.0f}, 1, 0, true);
                            if (!midDrop.startSolid && !midDrop.allSolid && midDrop.fraction < 1.0f &&
                                midDrop.planeNormal.z >= 0.65f &&
                                (midDrop.endPos.z - startZ) <= 56.0f) {
                                ++traceOps;
                                const auto tr2 = engine::TraceHull(
                                    midDrop.endPos + Vec3{0.0f, 0.0f, 56.0f},
                                    Vec3{nx, ny, midDrop.endPos.z + 56.0f}, 1, 0, true);
                                if (!tr2.startSolid && !tr2.allSolid && tr2.fraction >= 0.96f) {
                                    endTop = tr2.endPos;
                                    isRampClimb = true;
                                    if ((midDrop.endPos.z - startZ) > 22.0f) {
                                        needJump = true;
                                    }
                                    cleared = true;
                                }
                            }
                        }
                    }
                }

                // Probe 2: unified CS 1.6 crouch-jump (head_hull = 3 at +52u above base)
                if (!cleared && traceOps + 2 <= traceBudget) {
                    const float jumpBaseZ = uInWater ? std::max(uNode.pos.z, uWaterMaxZ) : uNode.pos.z;
                    const Vec3 jumpStart{uNode.pos.x, uNode.pos.y, jumpBaseZ};
                    ++traceOps;
                    const auto headTr = engine::TraceHull(
                        jumpStart, Vec3{uNode.pos.x, uNode.pos.y, jumpBaseZ + 52.0f}, 3, 0, true);
                    if (!headTr.startSolid && !headTr.allSolid && headTr.fraction >= 0.95f) {
                        ++traceOps;
                        tr = engine::TraceHull(
                            Vec3{uNode.pos.x, uNode.pos.y, jumpBaseZ + 52.0f},
                            Vec3{nx, ny, jumpBaseZ + 52.0f}, 3, 0, true);
                        if (!tr.startSolid && !tr.allSolid && tr.fraction >= 0.96f) {
                            endTop = tr.endPos;
                            usedHull = 3;
                            needJump = true;
                            cleared = true;
                        }
                    }
                }

                // Probe 3: crouch vent (head_hull = 3)
                if (!cleared && traceOps < traceBudget) {
                    ++traceOps;
                    tr = engine::TraceHull(uNode.pos + Vec3{0.0f, 0.0f, -14.0f}, Vec3{nx, ny, uNode.pos.z - 14.0f}, 3, 0, true);
                    if (!tr.startSolid && !tr.allSolid && tr.fraction >= 0.96f) {
                        endTop = tr.endPos;
                        usedHull = 3;
                        needCrouch = true;
                        cleared = true;
                    }
                }

                if (!cleared || traceOps >= traceBudget) continue;

                // Drop down to floor (deep trace to catch cliff jumps into water pools)
                ++traceOps;
                const auto dropTr = engine::TraceHull(endTop, Vec3{endTop.x, endTop.y, endTop.z - 900.0f}, usedHull, 0, true);
                bool landValid = (!dropTr.startSolid && !dropTr.allSolid && dropTr.fraction < 1.0f &&
                                  dropTr.planeNormal.z >= 0.65f);
                Vec3 landPos = dropTr.endPos;
                if (usedHull == 3) {
                    landPos.z += 18.0f;
                }
                if (landValid && InsideAnyAabb(landPos, g.lethalHurts, 4.0f)) {
                    landValid = false;
                }
                float dz = landValid ? (landPos.z - uNode.pos.z) : -1000.0f;

                // Narrow-bridge lateral nudge: if aligned drop missed a narrow beam/catwalk into a pit,
                // test straight continuation (for already-nudged nodes) and +-48u perpendicular offsets.
                if ((!landValid || dz < -80.0f) && !isRampClimb && traceOps + 2 <= traceBudget) {
                    struct CandXY { float x; float y; };
                    std::array<CandXY, 3> cands{};
                    int nCands = 0;
                    const float gridBaseX = static_cast<float>(uNode.gx) * kGridStep;
                    const float gridBaseY = static_cast<float>(uNode.gy) * kGridStep;
                    if (std::fabs(uNode.pos.x - gridBaseX) > 8.0f || std::fabs(uNode.pos.y - gridBaseY) > 8.0f) {
                        cands[nCands++] = {
                            uNode.pos.x + static_cast<float>(dir[0]) * kGridStep,
                            uNode.pos.y + static_cast<float>(dir[1]) * kGridStep
                        };
                    }
                    cands[nCands++] = {nx - static_cast<float>(dir[1]) * 48.0f, ny + static_cast<float>(dir[0]) * 48.0f};
                    cands[nCands++] = {nx + static_cast<float>(dir[1]) * 48.0f, ny - static_cast<float>(dir[0]) * 48.0f};

                    for (int ci = 0; ci < nCands; ++ci) {
                        if (traceOps + 2 > traceBudget) break;
                        const float cx = cands[ci].x;
                        const float cy = cands[ci].y;
                        ++traceOps;
                        const auto candDrop = engine::TraceHull(
                            Vec3{cx, cy, uNode.pos.z + 32.0f},
                            Vec3{cx, cy, uNode.pos.z - 80.0f}, 3, 0, true);
                        if (candDrop.startSolid || candDrop.allSolid || candDrop.fraction >= 1.0f ||
                            candDrop.planeNormal.z < 0.65f) {
                            continue;
                        }
                        const Vec3 candPos = candDrop.endPos + Vec3{0.0f, 0.0f, 18.0f};
                        const float candDz = candPos.z - uNode.pos.z;
                        if (std::fabs(candDz) > 52.0f || InsideAnyAabb(candPos, g.lethalHurts, 4.0f)) {
                            continue;
                        }
                        ++traceOps;
                        const auto pathTr = engine::TraceHull(
                            uNode.pos + Vec3{0.0f, 0.0f, 12.0f},
                            candPos + Vec3{0.0f, 0.0f, 12.0f}, 1, 0, true);
                        if (!pathTr.startSolid && !pathTr.allSolid && pathTr.fraction >= 0.94f) {
                            landPos = candPos;
                            landValid = true;
                            dz = candDz;
                            needJump = (candDz > 22.0f);
                            needCrouch = false;
                            break;
                        }
                    }
                }

                // Probe 4: 2-cell Jump-Across-Gap when cell 1 falls into void/pit/hurt/steep face
                if ((!landValid || dz < -80.0f) && traceOps + 3 <= traceBudget) {
                    const int ngx2 = uNode.gx + dir[0] * 2;
                    const int ngy2 = uNode.gy + dir[1] * 2;
                    const float nx2 = static_cast<float>(ngx2) * kGridStep;
                    const float ny2 = static_cast<float>(ngy2) * kGridStep;
                    ++traceOps;
                    const auto gapHead = engine::TraceHull(
                        uNode.pos, uNode.pos + Vec3{0.0f, 0.0f, 48.0f}, 3, 0, true);
                    if (!gapHead.startSolid && !gapHead.allSolid && gapHead.fraction >= 0.95f) {
                        ++traceOps;
                        const auto gapTr = engine::TraceHull(
                            uNode.pos + Vec3{0.0f, 0.0f, 48.0f},
                            Vec3{nx2, ny2, uNode.pos.z + 48.0f}, 3, 0, true);
                        if (!gapTr.startSolid && !gapTr.allSolid && gapTr.fraction >= 0.96f) {
                            ++traceOps;
                            const auto farDrop = engine::TraceHull(
                                gapTr.endPos, Vec3{nx2, ny2, gapTr.endPos.z - 160.0f}, 3, 0, true);
                            if (!farDrop.startSolid && !farDrop.allSolid && farDrop.fraction < 1.0f &&
                                farDrop.planeNormal.z >= 0.65f) {
                                Vec3 farPos = farDrop.endPos + Vec3{0.0f, 0.0f, 18.0f};
                                const float farDz = farPos.z - uNode.pos.z;
                                if (!InsideAnyAabb(farPos, g.lethalHurts, 4.0f) &&
                                    farDz >= -64.0f && farDz <= 48.0f) {
                                    int v2 = findNearbyGridNode(ngx2, ngy2, farPos.z);
                                    if (v2 < 0 && g.gridNodes < nodeBudget &&
                                        static_cast<int>(g.nodes.size()) < kMaxNodes) {
                                        const int ngz2 = QuantizeCoord(farPos.z, kZBucket);
                                        v2 = AddNode(g, farPos, 0, false, -1, 0.0f, true, false, ngx2, ngy2, ngz2);
                                        if (v2 >= 0) {
                                            gridBuckets[MakeGridKey(ngx2, ngy2, ngz2)].push_back(v2);
                                            bfs.push(v2);
                                        }
                                    }
                                    if (v2 >= 0) {
                                        const float gapCost = uNode.pos.distTo(g.nodes[static_cast<size_t>(v2)].pos) + 80.0f;
                                        AddEdge(g, u, v2, NavEdgeKind::Jump, gapCost, -1, 0, true);
                                        if (-farDz <= 48.0f) {
                                            AddEdge(g, v2, u, NavEdgeKind::Jump, gapCost, -1, 0, true);
                                        }
                                    }
                                }
                            }
                        }
                    }
                }

                if (!landValid) continue;

                const bool vInWater = InsideAnyAabb(landPos, g.waterBoxes, 32.0f);
                const float maxClimb = isRampClimb ? 116.0f : (uInWater ? 180.0f : (needCrouch ? 24.0f : (needJump ? 68.0f : 42.0f)));
                const float minDrop = vInWater ? -850.0f : -320.0f;
                if (dz > maxClimb || dz < minDrop) continue;

                int v = findNearbyGridNode(ngx, ngy, landPos.z);
                if (v < 0) {
                    if (g.gridNodes >= nodeBudget || static_cast<int>(g.nodes.size()) >= kMaxNodes) {
                        continue;
                    }
                    const int ngz = QuantizeCoord(landPos.z, kZBucket);
                    v = AddNode(g, landPos, 0, false, -1, 0.0f, true, false, ngx, ngy, ngz);
                    if (v < 0) continue;
                    gridBuckets[MakeGridKey(ngx, ngy, ngz)].push_back(v);
                    bfs.push(v);
                }

                bool unusedWall = false;
                NavEdgeKind edgeKind = NavEdgeKind::Walk;
                int linkedBsp = -1;
                int linkedEnt = 0;
                ClassifySegment(g, world, uNode.pos, g.nodes[static_cast<size_t>(v)].pos, false,
                                unusedWall, edgeKind, linkedBsp, linkedEnt);
                if (edgeKind == NavEdgeKind::Walk) {
                    if (uInWater || vInWater) edgeKind = NavEdgeKind::Swim;
                    else if (needCrouch) edgeKind = NavEdgeKind::Crouch;
                    else if (needJump || (!isRampClimb && dz > 22.0f)) edgeKind = NavEdgeKind::Jump;
                }

                if (edgeKind == NavEdgeKind::Walk && !uInWater && !vInWater && !isRampClimb &&
                    dz >= -80.0f && traceOps < traceBudget) {
                    ++traceOps;
                    const Vec3 mid = (uNode.pos + g.nodes[static_cast<size_t>(v)].pos) * 0.5f;
                    const auto midDrop = engine::TraceHull(
                        mid + Vec3{0.0f, 0.0f, 20.0f}, mid - Vec3{0.0f, 0.0f, 80.0f}, 1, 0, true);
                    if (midDrop.startSolid || midDrop.allSolid || midDrop.fraction >= 1.0f ||
                        midDrop.planeNormal.z < 0.65f ||
                        InsideAnyAabb(midDrop.endPos - Vec3{0, 0, 32}, g.lethalHurts, 4.0f) ||
                        InsideAnyAabb(midDrop.endPos, g.lethalHurts, 4.0f)) {
                        continue;
                    }
                }

                float cost = uNode.pos.distTo(g.nodes[static_cast<size_t>(v)].pos);
                if (dz < -64.0f && !vInWater) {
                    cost += 350.0f;
                }
                AddEdge(g, u, v, edgeKind, cost, linkedBsp, linkedEnt, true);
                if (dz >= -80.0f) {
                    cardOk[dIdx] = true;
                }
                const float revMaxClimb = isRampClimb ? 116.0f : (vInWater ? 180.0f : (needCrouch ? 24.0f : 68.0f));
                if (-dz <= revMaxClimb) {
                    NavEdgeKind revKind = edgeKind;
                    if (edgeKind == NavEdgeKind::Jump && dz > 22.0f) {
                        revKind = NavEdgeKind::Walk;
                    } else if (!isRampClimb && edgeKind == NavEdgeKind::Walk && -dz > 22.0f) {
                        revKind = NavEdgeKind::Jump;
                    }
                    const float revCost = uNode.pos.distTo(g.nodes[static_cast<size_t>(v)].pos);
                    AddEdge(g, v, u, revKind, revCost, linkedBsp, linkedEnt, true);
                }
            }

            // Conditional diagonal BFS probes (skip open flat rooms where both cardinal neighbors succeeded)
            static constexpr int kDiagBfs[4][2] = {{1, 1}, {1, -1}, {-1, 1}, {-1, -1}};
            for (const auto& dg : kDiagBfs) {
                if (traceOps >= traceBudget || static_cast<int>(g.edges.size()) >= kMaxEdges) break;
                const int cX = (dg[0] > 0) ? 0 : 1;
                const int cY = (dg[1] > 0) ? 2 : 3;
                if (cardOk[cX] && cardOk[cY]) continue;

                const int ngx = uNode.gx + dg[0];
                const int ngy = uNode.gy + dg[1];
                const float nx = static_cast<float>(ngx) * kGridStep;
                const float ny = static_cast<float>(ngy) * kGridStep;
                int dHull = 1;
                bool dJump = false;
                Vec3 dTop{};
                bool dCleared = false;

                ++traceOps;
                auto dtr = engine::TraceHull(uNode.pos + Vec3{0.0f, 0.0f, 6.0f}, Vec3{nx, ny, uNode.pos.z + 6.0f}, 1, 0, true);
                if (!dtr.startSolid && !dtr.allSolid && dtr.fraction >= 0.96f) {
                    dTop = dtr.endPos;
                    dCleared = true;
                }
                if (!dCleared && traceOps < traceBudget) {
                    ++traceOps;
                    dtr = engine::TraceHull(uNode.pos + Vec3{0.0f, 0.0f, 20.0f}, Vec3{nx, ny, uNode.pos.z + 20.0f}, 1, 0, true);
                    if (!dtr.startSolid && !dtr.allSolid && dtr.fraction >= 0.96f) {
                        dTop = dtr.endPos;
                        dCleared = true;
                    }
                }
                if (!dCleared && traceOps + 2 <= traceBudget) {
                    const float jbZ = uInWater ? std::max(uNode.pos.z, uWaterMaxZ) : uNode.pos.z;
                    ++traceOps;
                    const auto htr = engine::TraceHull(
                        Vec3{uNode.pos.x, uNode.pos.y, jbZ},
                        Vec3{uNode.pos.x, uNode.pos.y, jbZ + 52.0f}, 3, 0, true);
                    if (!htr.startSolid && !htr.allSolid && htr.fraction >= 0.95f) {
                        ++traceOps;
                        dtr = engine::TraceHull(
                            Vec3{uNode.pos.x, uNode.pos.y, jbZ + 52.0f},
                            Vec3{nx, ny, jbZ + 52.0f}, 3, 0, true);
                        if (!dtr.startSolid && !dtr.allSolid && dtr.fraction >= 0.96f) {
                            dTop = dtr.endPos;
                            dHull = 3;
                            dJump = true;
                            dCleared = true;
                        }
                    }
                }
                if (!dCleared || traceOps >= traceBudget) continue;

                ++traceOps;
                const auto dDrop = engine::TraceHull(dTop, Vec3{dTop.x, dTop.y, dTop.z - 900.0f}, dHull, 0, true);
                if (dDrop.startSolid || dDrop.allSolid || dDrop.fraction >= 1.0f) continue;
                if (dDrop.planeNormal.z < 0.65f) continue;

                Vec3 dLand = dDrop.endPos;
                if (dHull == 3) dLand.z += 18.0f;
                if (InsideAnyAabb(dLand, g.lethalHurts, 4.0f)) continue;

                const bool vInWater = InsideAnyAabb(dLand, g.waterBoxes, 32.0f);
                const float dDz = dLand.z - uNode.pos.z;
                const float maxDClimb = dJump ? 68.0f : 42.0f;
                const float minDDrop = vInWater ? -850.0f : -160.0f;
                if (dDz > maxDClimb || dDz < minDDrop) continue;

                int dv = findNearbyGridNode(ngx, ngy, dLand.z);
                if (dv < 0) {
                    if (g.gridNodes >= nodeBudget || static_cast<int>(g.nodes.size()) >= kMaxNodes) continue;
                    const int ngz = QuantizeCoord(dLand.z, kZBucket);
                    dv = AddNode(g, dLand, 0, false, -1, 0.0f, true, false, ngx, ngy, ngz);
                    if (dv < 0) continue;
                    gridBuckets[MakeGridKey(ngx, ngy, ngz)].push_back(dv);
                    bfs.push(dv);
                }

                bool unusedWall = false;
                NavEdgeKind ek = NavEdgeKind::Walk;
                int lb = -1;
                int le = 0;
                ClassifySegment(g, world, uNode.pos, g.nodes[static_cast<size_t>(dv)].pos, false, unusedWall, ek, lb, le);
                if (ek == NavEdgeKind::Walk) {
                    if (uInWater || vInWater) ek = NavEdgeKind::Swim;
                    else if (dJump || dDz > 22.0f) ek = NavEdgeKind::Jump;
                }
                float dCost = uNode.pos.distTo(g.nodes[static_cast<size_t>(dv)].pos);
                if (dDz < -64.0f && !vInWater) dCost += 350.0f;
                AddEdge(g, u, dv, ek, dCost, lb, le, true);
                if (-dDz <= 68.0f) {
                    NavEdgeKind revEk = ek;
                    if (ek == NavEdgeKind::Jump && dDz > 22.0f) revEk = NavEdgeKind::Walk;
                    else if (ek == NavEdgeKind::Walk && -dDz > 22.0f) revEk = NavEdgeKind::Jump;
                    AddEdge(g, dv, u, revEk, uNode.pos.distTo(g.nodes[static_cast<size_t>(dv)].pos), lb, le, true);
                }
            }
        }
    };

    // Phase 1: expand spawn-connected corridors first
    for (int i = 0; i < anchorCount; ++i) {
        if (g.nodes[static_cast<size_t>(i)].isSpawn) {
            trySeedGridNode(g.nodes[static_cast<size_t>(i)].pos);
        }
    }
    runBfs(2000, 58000);

    // Phase 2: expand remaining semantic anchors (both sides of doors/breakables/vehicles/objectives)
    for (int i = 0; i < anchorCount; ++i) {
        if (!g.nodes[static_cast<size_t>(i)].isSpawn) {
            trySeedGridNode(g.nodes[static_cast<size_t>(i)].pos);
        }
    }
    runBfs(kMaxFloodNodes, kMaxTraceOps);

    // Drain remaining queued grid nodes into gridNodeIds for diagonal & anchor passes
    while (!bfs.empty()) {
        gridNodeIds.push_back(bfs.front());
        bfs.pop();
    }

    // Zero-trace diagonal Walk pass where both flanking cardinal Walk edges exist
    static constexpr int kDiags[4][2] = {{1, 1}, {1, -1}, {-1, 1}, {-1, -1}};
    for (int u : gridNodeIds) {
        if (static_cast<int>(g.edges.size()) >= kMaxEdges) break;
        const NavNode& uNode = g.nodes[static_cast<size_t>(u)];
        for (const auto& dg : kDiags) {
            const int n1 = findNearbyGridNode(uNode.gx + dg[0], uNode.gy, uNode.pos.z);
            const int n2 = findNearbyGridNode(uNode.gx, uNode.gy + dg[1], uNode.pos.z);
            if (n1 < 0 || n2 < 0) continue;
            if (!HasEdgeKindTo(g, u, n1, NavEdgeKind::Walk) ||
                !HasEdgeKindTo(g, u, n2, NavEdgeKind::Walk)) {
                continue;
            }
            const int dNode = findNearbyGridNode(uNode.gx + dg[0], uNode.gy + dg[1], uNode.pos.z);
            if (dNode < 0) continue;
            const Vec3& pD = g.nodes[static_cast<size_t>(dNode)].pos;
            if (std::fabs(pD.z - uNode.pos.z) > 36.0f) continue;

            bool unusedWall = false;
            NavEdgeKind ek = NavEdgeKind::Walk;
            int lb = -1;
            int le = 0;
            ClassifySegment(g, world, uNode.pos, pD, false, unusedWall, ek, lb, le);
            if (ek == NavEdgeKind::Walk) {
                AddEdge(g, u, dNode, NavEdgeKind::Walk, uNode.pos.distTo(pD), -1, 0, true);
            }
        }
    }

    // Link semantic anchors (spawns, portals, buttons, objectives) to nearest visible grid nodes
    for (int a = 0; a < anchorCount; ++a) {
        const Vec3 pA = g.nodes[static_cast<size_t>(a)].pos;
        const bool aInWater = InsideAnyAabb(pA, g.waterBoxes, 24.0f);
        struct GridCand {
            int nid;
            float dist;
        };
        std::vector<GridCand> cands;
        for (int gid : gridNodeIds) {
            const Vec3& pG = g.nodes[static_cast<size_t>(gid)].pos;
            const float dist2D = std::hypot(pG.x - pA.x, pG.y - pA.y);
            if (dist2D > 224.0f || std::fabs(pG.z - pA.z) > 76.0f) continue;
            cands.push_back({gid, pA.distTo(pG)});
        }
        std::sort(cands.begin(), cands.end(), [](const GridCand& x, const GridCand& y) {
            return x.dist < y.dist;
        });

        int linked = 0;
        for (const auto& c : cands) {
            if (linked >= 4) break;
            const Vec3& pG = g.nodes[static_cast<size_t>(c.nid)].pos;
            const float dist2D = std::hypot(pG.x - pA.x, pG.y - pA.y);
            auto tr = engine::TraceHull(pA + Vec3{0.0f, 0.0f, 6.0f}, pG + Vec3{0.0f, 0.0f, 6.0f}, 1, 0, true);
            bool clear = (!tr.startSolid && !tr.allSolid && tr.fraction >= 0.92f);
            if (!clear) {
                tr = engine::TraceHull(pA + Vec3{0.0f, 0.0f, 22.0f}, pG + Vec3{0.0f, 0.0f, 22.0f}, 1, 0, true);
                clear = (!tr.startSolid && !tr.allSolid && tr.fraction >= 0.92f);
            }
            if (!clear && linked == 0 && dist2D <= 112.0f && std::fabs(pG.z - pA.z) <= 64.0f) {
                const auto ltr = engine::TraceLine(pG + Vec3{0.0f, 0.0f, 18.0f}, pA + Vec3{0.0f, 0.0f, 12.0f}, 0, true);
                clear = (ltr.fraction >= 0.88f || ltr.hitEnt > 0);
            }
            if (!clear) continue;

            bool unusedWall = false;
            NavEdgeKind ek = NavEdgeKind::Walk;
            int lb = -1;
            int le = 0;
            ClassifySegment(g, world, pA, pG, false, unusedWall, ek, lb, le);
            const bool gInWater = InsideAnyAabb(pG, g.waterBoxes, 24.0f);
            if ((pG.z - pA.z) <= 68.0f || aInWater) {
                AddEdge(g, a, c.nid, ek, c.dist, lb, le, true);
            }
            if ((pA.z - pG.z) <= 68.0f || gInWater) {
                AddEdge(g, c.nid, a, ek, c.dist, lb, le, true);
            }
            ++linked;
        }
    }
}

void ComputeSpawnDistances(NavGraph& g, const BspMapData& bspData, const bot_world::WorldSnapshot& world) {
    const size_t nNodes = g.nodes.size();
    g.spawnDist.assign(nNodes, kInfCost);
    g.spawnReachableNodes = 0;
    g.progressionTargets.clear();
    if (nNodes == 0) return;

    struct DItem {
        float dist;
        int node;
        bool operator>(const DItem& o) const { return dist > o.dist; }
    };
    std::priority_queue<DItem, std::vector<DItem>, std::greater<DItem>> pq;

    for (size_t i = 0; i < nNodes; ++i) {
        if (g.nodes[i].isSpawn) {
            g.spawnDist[i] = 0.0f;
            pq.push({0.0f, static_cast<int>(i)});
        }
    }
    if (pq.empty()) {
        g.spawnDist[0] = 0.0f;
        pq.push({0.0f, 0});
    }

    while (!pq.empty()) {
        const auto cur = pq.top();
        pq.pop();
        if (cur.dist > g.spawnDist[static_cast<size_t>(cur.node)]) continue;

        for (int eid : g.adj[static_cast<size_t>(cur.node)]) {
            const NavEdge& e = g.edges[static_cast<size_t>(eid)];
            float w = e.baseCost;
            if (e.kind == NavEdgeKind::Door || e.kind == NavEdgeKind::Breakable) w += 180.0f;
            else if (e.kind == NavEdgeKind::Vehicle || e.kind == NavEdgeKind::Teleport) w += 300.0f;
            const float nd = cur.dist + w;
            if (nd < g.spawnDist[static_cast<size_t>(e.to)]) {
                g.spawnDist[static_cast<size_t>(e.to)] = nd;
                pq.push({nd, e.to});
            }
        }
    }

    g.reachMin = {};
    g.reachMax = {};
    bool hasReach = false;
    for (size_t i = 0; i < nNodes; ++i) {
        if (g.spawnDist[i] < kInfCost * 0.5f) {
            ++g.spawnReachableNodes;
            const Vec3& p = g.nodes[i].pos;
            if (!hasReach) {
                g.reachMin = p;
                g.reachMax = p;
                hasReach = true;
            } else {
                g.reachMin.x = std::min(g.reachMin.x, p.x);
                g.reachMin.y = std::min(g.reachMin.y, p.y);
                g.reachMin.z = std::min(g.reachMin.z, p.z);
                g.reachMax.x = std::max(g.reachMax.x, p.x);
                g.reachMax.y = std::max(g.reachMax.y, p.y);
                g.reachMax.z = std::max(g.reachMax.z, p.z);
            }
        }
    }

    const bool hasLiveGrid = !g.nodes.empty() && g.gridNodes > 0;
    auto nearestWalkDist = [&](const Vec3& pos) -> float {
        float best = kInfCost;
        for (size_t i = 0; i < nNodes; ++i) {
            if (g.spawnDist[i] >= kInfCost * 0.5f) continue;
            const Vec3& np = g.nodes[i].pos;
            const float d2D = std::hypot(pos.x - np.x, pos.y - np.y);
            if (d2D > 240.0f || std::fabs(pos.z - np.z) > 96.0f) continue;
            if (hasLiveGrid) {
                const auto tr = engine::TraceLine(np + Vec3{0.0f, 0.0f, 20.0f}, pos + Vec3{0.0f, 0.0f, 12.0f}, 0, true);
                if (tr.fraction < 0.85f && tr.hitEnt == 0) continue;
            }
            best = std::min(best, g.spawnDist[i] + pos.distTo(np));
        }
        if (best >= kInfCost * 0.5f) {
            for (size_t i = 0; i < nNodes; ++i) {
                if (g.spawnDist[i] >= kInfCost * 0.5f) continue;
                const Vec3& np = g.nodes[i].pos;
                const float d2D = std::hypot(pos.x - np.x, pos.y - np.y);
                if (d2D > 360.0f || std::fabs(pos.z - np.z) > 112.0f) continue;
                if (hasLiveGrid) {
                    const auto tr = engine::TraceLine(np + Vec3{0.0f, 0.0f, 20.0f}, pos + Vec3{0.0f, 0.0f, 12.0f}, 0, true);
                    if (tr.fraction < 0.85f && tr.hitEnt == 0) continue;
                }
                best = std::min(best, g.spawnDist[i] + pos.distTo(np));
            }
        }
        return best;
    };

    std::vector<NavProgressionTarget> raw;
    for (const auto& btn : world.buttons) {
        const float wd = nearestWalkDist(btn.position);
        if (wd >= kInfCost * 0.5f) continue;
        raw.push_back(NavProgressionTarget{
            "button", btn.bspIndex, btn.entId, btn.position, wd, false,
            btn.targetname.empty() ? btn.target : btn.targetname
        });
    }
    for (const auto& brk : world.breakables) {
        if (brk.kind != BspBreakableKind::Obstacle) continue;
        const float wd = nearestWalkDist(brk.center);
        if (wd >= kInfCost * 0.5f) continue;
        raw.push_back(NavProgressionTarget{
            "breakable", brk.bspIndex, brk.entId, brk.center, wd, false,
            brk.targetname.empty() ? "breakable" : brk.targetname
        });
    }
    for (const auto& veh : world.vehicles) {
        const float wd = nearestWalkDist(veh.boardPoint);
        if (wd >= kInfCost * 0.5f) continue;
        raw.push_back(NavProgressionTarget{
            "vehicle", veh.bspIndex, veh.entId, veh.boardPoint, wd, veh.isEscapeVehicle,
            veh.targetname.empty() ? veh.classname : veh.targetname
        });
    }
    for (const auto& obj : bspData.objectives) {
        const float wd = nearestWalkDist(obj.position);
        if (wd >= kInfCost * 0.5f) continue;
        raw.push_back(NavProgressionTarget{
            "objective", obj.bspIndex, 0, obj.position, wd, obj.isEscape, obj.label
        });
    }

    auto kindPriority = [](const std::string& k) -> int {
        if (k == "vehicle") return 3;
        if (k == "button") return 2;
        if (k == "breakable") return 1;
        return 0;
    };

    std::sort(raw.begin(), raw.end(), [&](const NavProgressionTarget& a, const NavProgressionTarget& b) {
        if (std::fabs(a.walkDistFromSpawn - b.walkDistFromSpawn) > 1.0f) {
            return a.walkDistFromSpawn < b.walkDistFromSpawn;
        }
        return kindPriority(a.kind) > kindPriority(b.kind);
    });

    for (const auto& t : raw) {
        bool duplicate = false;
        for (auto& existing : g.progressionTargets) {
            if (existing.position.distTo(t.position) <= 140.0f) {
                if (kindPriority(t.kind) > kindPriority(existing.kind)) {
                    existing = t;
                }
                duplicate = true;
                break;
            }
        }
        if (!duplicate) {
            g.progressionTargets.push_back(t);
        }
    }

    std::sort(g.progressionTargets.begin(), g.progressionTargets.end(),
              [](const NavProgressionTarget& a, const NavProgressionTarget& b) {
                  if (a.isEscape != b.isEscape) return !a.isEscape;
                  return a.walkDistFromSpawn < b.walkDistFromSpawn;
              });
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

    for (const auto& ent : bspData.entities) {
        const std::string cls = ToLower(ent.classname);
        if (cls == "trigger_hurt" && ent.hasBrushBounds && (ent.spawnflags & 2) == 0) {
            float dmg = 10.0f;
            auto it = ent.props.find("dmg");
            if (it != ent.props.end()) dmg = std::strtof(it->second.c_str(), nullptr);
            if (dmg >= 20.0f) {
                g.lethalHurts.push_back(WallAabb{ent.origin + ent.mins, ent.origin + ent.maxs});
            }
        } else if (cls == "func_ladder" && ent.hasBrushBounds) {
            g.ladders.push_back(WallAabb{ent.origin + ent.mins, ent.origin + ent.maxs});
        } else if ((cls == "func_water" ||
                    (cls == "func_door" && (static_cast<uint32_t>(ent.spawnflags) & (1u << 31)) != 0)) &&
                   ent.hasBrushBounds) {
            g.waterBoxes.push_back(WallAabb{ent.origin + ent.mins, ent.origin + ent.maxs});
        }
    }

    // 1. Spawn anchors
    for (const auto& ent : bspData.entities) {
        const std::string cls = ToLower(ent.classname);
        if (cls == "info_player_start" || cls == "info_player_deathmatch") {
            AddNode(g, ent.origin + Vec3{0.0f, 0.0f, 18.0f}, 0, false, -1, 96.0f, false, true);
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
    const float portalZOff = useEngineTraces ? 38.0f : 24.0f;
    for (const auto& d : world.doors) {
        const Vec3 size = d.absMax - d.absMin;
        Vec3 normal{1.0f, 0.0f, 0.0f};
        float halfThin = std::max(8.0f, size.x * 0.5f);
        if (size.y < size.x) {
            normal = {0.0f, 1.0f, 0.0f};
            halfThin = std::max(8.0f, size.y * 0.5f);
        }
        const float offset = halfThin + 48.0f;
        const Vec3 sideA{d.center.x - normal.x * offset, d.center.y - normal.y * offset, d.absMin.z + portalZOff};
        const Vec3 sideB{d.center.x + normal.x * offset, d.center.y + normal.y * offset, d.absMin.z + portalZOff};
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
        float portalZ = b.absMin.z + portalZOff;

        if (b.kind == BspBreakableKind::DenialBridge) {
            if (size.x >= size.y) {
                normal = {1.0f, 0.0f, 0.0f};
                halfSpan = std::max(16.0f, size.x * 0.5f);
            } else {
                normal = {0.0f, 1.0f, 0.0f};
                halfSpan = std::max(16.0f, size.y * 0.5f);
            }
            portalZ = b.absMax.z + portalZOff;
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
        const int nDest = AddNode(g, v.finalDestination + Vec3{0.0f, 0.0f, portalZOff}, 0, true, v.bspIndex, 0.0f);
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
        const Vec3 size = wMax - wMin;
        const float centerX = (wMin.x + wMax.x) * 0.5f;
        const float centerY = (wMin.y + wMax.y) * 0.5f;
        float faceX = centerX;
        float faceY = centerY;
        Vec3 bot{faceX, faceY, wMin.z + portalZOff};
        Vec3 top{faceX, faceY, wMax.z + (useEngineTraces ? 40.0f : 24.0f)};
        if (useEngineTraces) {
            Vec3 normal{1.0f, 0.0f, 0.0f};
            float halfThin = std::max(4.0f, size.x * 0.5f);
            if (size.y < size.x) {
                normal = {0.0f, 1.0f, 0.0f};
                halfThin = std::max(4.0f, size.y * 0.5f);
            }
            const float faceOff = halfThin + 20.0f;
            const float midZ = (wMin.z + wMax.z) * 0.5f;
            const Vec3 posA{centerX + normal.x * faceOff, centerY + normal.y * faceOff, midZ};
            const Vec3 posB{centerX - normal.x * faceOff, centerY - normal.y * faceOff, midZ};
            const auto trA = engine::TraceHull(posA, posA, 1, 0, true);
            const auto trB = engine::TraceHull(posB, posB, 1, 0, true);
            const bool okA = !trA.startSolid && !trA.allSolid;
            const bool okB = !trB.startSolid && !trB.allSolid;
            float chosenSign = 1.0f;
            if (okB && !okA) {
                faceX = posB.x;
                faceY = posB.y;
                chosenSign = -1.0f;
            } else if (okA) {
                faceX = posA.x;
                faceY = posA.y;
                chosenSign = 1.0f;
            }
            bot = {faceX, faceY, wMin.z + portalZOff};
            top = {faceX, faceY, wMax.z + 40.0f};

            const float ledgeOff = halfThin + 24.0f;
            const Vec3 otherSide{
                centerX - normal.x * chosenSign * ledgeOff,
                centerY - normal.y * chosenSign * ledgeOff,
                wMax.z + 44.0f
            };
            const auto ledgeDrop = engine::TraceHull(otherSide, otherSide - Vec3{0.0f, 0.0f, 64.0f}, 1, 0, true);
            if (!ledgeDrop.startSolid && !ledgeDrop.allSolid &&
                ledgeDrop.fraction < 1.0f && ledgeDrop.planeNormal.z >= 0.65f) {
                top = ledgeDrop.endPos;
            }
        }
        const int nBot = AddNode(g, bot, 0, true, ent.bspIndex, 0.0f);
        const int nTop = AddNode(g, top, 0, true, ent.bspIndex, 0.0f);
        const float cost = std::max(40.0f, bot.distTo(top));
        AddEdge(g, nBot, nTop, NavEdgeKind::Ladder, cost, ent.bspIndex, 0);
        AddEdge(g, nTop, nBot, NavEdgeKind::Ladder, cost, ent.bspIndex, 0);
    }

    // 9. Connect semantic anchors via k-nearest neighbors (synthetic / offline graphs only;
    // live maps connect strictly through FloodFillWalkableGrid + explicit BSP portals)
    const int anchorCount = static_cast<int>(g.nodes.size());
    if (!useEngineTraces) {
        constexpr int kMaxWalkNeighbors = 8;
        constexpr float maxConnectDist = 900.0f;

        for (int u = 0; u < anchorCount; ++u) {
            struct Cand {
                int v;
                float dist;
            };
            std::vector<Cand> cands;
            cands.reserve(32);

            const Vec3& pU = g.nodes[static_cast<size_t>(u)].pos;
            for (int v = 0; v < anchorCount; ++v) {
                if (u == v) continue;
                if (HasPortalEdgeBetween(g, u, v)) continue;

                const Vec3& pV = g.nodes[static_cast<size_t>(v)].pos;
                const float dz = pV.z - pU.z;
                if (dz > 160.0f) continue;

                const float dist = pU.distTo(pV);
                if (dist <= maxConnectDist) {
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
                ClassifySegment(g, world, pU, g.nodes[static_cast<size_t>(c.v)].pos, false,
                                blockedWall, edgeKind, linkedBsp, linkedEnt);
                if (blockedWall) continue;
                const float dz = g.nodes[static_cast<size_t>(c.v)].pos.z - pU.z;
                if (edgeKind == NavEdgeKind::Walk && dz > 24) {
                    edgeKind = dz > 44 ? NavEdgeKind::DoubleJump : NavEdgeKind::Jump;
                }

                AddEdge(g, u, c.v, edgeKind, c.dist, linkedBsp, linkedEnt);
                ++added;
                if (static_cast<int>(g.edges.size()) >= kMaxEdges) break;
            }
            if (static_cast<int>(g.edges.size()) >= kMaxEdges) break;
        }
    }

    // 10. Live 3D walkable flood-fill nav-mesh & spawn-distance progression ranking
    if (useEngineTraces) {
        FloodFillWalkableGrid(g, world, anchorCount);
        ComputeSpawnDistances(g, bspData, world);
    }

    g.baseNodes = g.nodes.size();
    g.baseEdges = g.edges.size();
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
        case NavEdgeKind::Jump:
        case NavEdgeKind::Crouch:
            return edge.baseCost + 18.0f;
        case NavEdgeKind::DoubleJump:
            return opts.allowDoubleJump ? edge.baseCost + 36.0f : kInfCost;
        case NavEdgeKind::Ladder:
        case NavEdgeKind::Swim:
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
                         QueryBudget& budget) {
    if (ioWaypoints.size() < 3) return;
    std::vector<Vec3> smoothed;
    smoothed.reserve(ioWaypoints.size());
    std::vector<NavEdgeKind> kinds;

    Vec3 cur = from;
    size_t i = 0;
    while (i < ioWaypoints.size()) {
        size_t bestJ = i;
        size_t maxLookahead = i;
        while (maxLookahead + 1 < ioWaypoints.size() && maxLookahead < i + 4 &&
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
        cur = ioWaypoints[bestJ];
        i = bestJ + 1;
    }
    ioWaypoints.swap(smoothed);
    ioKinds.swap(kinds);
}

struct BlockerBox {
    Vec3 min{};
    Vec3 max{};
    Vec3 lo{};
    Vec3 hi{};
    float margin = 0.0f;
    NavEdgeKind kind = NavEdgeKind::Walk;
    int bspIndex = -1;
    int entId = 0;
    bool isWall = false;
};

struct ActiveBlockers {
    std::vector<BlockerBox> boxes;
    Vec3 allMin{};
    Vec3 allMax{};
    bool hasAny = false;
};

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
        res.subGoals.push_back({NavActionKind::MoveTo, 0, -1, to, BspActivationMethod::Use, directDist, "direct"});
        return res;
    }
    if (g.nodes.empty()) return res;

    const int nNodes = static_cast<int>(g.nodes.size());

    struct EndpointCand {
        int nodeId;
        float dist;
        NavEdgeKind kind;
        int linkedBsp;
        int linkedEnt;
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
                !(InsideAnyAabb(pt, g.waterBoxes, 24) && InsideAnyAabb(np, g.waterBoxes, 24))) {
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
            const bool bothWater = InsideAnyAabb(segA, g.waterBoxes, 24.0f) && InsideAnyAabb(segB, g.waterBoxes, 24.0f);
            for (NavEdgeKind kind : {NavEdgeKind::Walk, NavEdgeKind::Crouch, NavEdgeKind::Ladder, NavEdgeKind::Swim}) {
                if (kind == NavEdgeKind::Ladder && !bothLadder) continue;
                if (kind == NavEdgeKind::Swim && !bothWater) continue;
                if (FeasibleMotion(g, world, segA, segB, kind, useEngineTraces, budget)) {
                    cands.push_back({i, d, kind, -1, 0});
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
        ? (g_learnedRoutes.empty() ? 0.95f : 0.68f)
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
        if (useEngineTraces) SmoothWalkWaypoints(g, world, from, res.waypoints, res.waypointKinds, budget);
    };

    if (!nodeSeq.empty()) {
        res.waypoints.push_back(g.nodes[static_cast<size_t>(nodeSeq[0])].pos);
        auto start = std::find_if(startCands.begin(), startCands.end(),
                                 [&](const EndpointCand& candidate) { return candidate.nodeId == nodeSeq[0]; });
        res.waypointKinds.push_back(start != startCands.end() ? start->kind : NavEdgeKind::Walk);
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
                            const int btnEnt = btn ? btn->entId : 0;
                            NavPlanResult sub = PlanPathInternal(
                                g, world, from, act->activatorPos, opts, useEngineTraces, depth + 1, visitedBsp, budget);
                            if (!sub.valid || sub.partial) return sub;
                            res.waypoints = std::move(sub.waypoints);
                            res.waypointKinds = std::move(sub.waypointKinds);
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
    }

    if (!res.partial) {
        res.waypoints.push_back(to);
        res.waypointKinds.push_back(goalMap.at(bestGoalNode).kind);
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

} // namespace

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

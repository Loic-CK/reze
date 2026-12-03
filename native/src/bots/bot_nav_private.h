#pragma once

#include "../engine_api.h"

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

#ifdef REZE_BOT_SPLIT_BUILD
namespace bot_nav_private {
#else
namespace {
#endif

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
    bool isNarrow = false;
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

struct QueryBudget {
    int traces = 4096;
    int expansions = 12000;
    int plans = 12;
    std::unordered_set<int> invalidEdges;
};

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

extern NavGraph g_graph;
extern std::vector<LearnedRoute> g_learnedRoutes;
extern uint32_t g_roamSeed;

bool FinitePoint(const Vec3& p);
using reze::util::ToLower;
int64_t MakeGridKey(int gx, int gy, int gz);
int QuantizeCoord(float v, float step);
bool PointInsideAabb(const Vec3& p, const Vec3& bMin, const Vec3& bMax, float margin = 0.0f);
bool InsideAnyAabb(const Vec3& p, const std::vector<WallAabb>& boxes, float margin = 8.0f);
bool IsWaterPoint(const NavGraph& g, const Vec3& p);
bool IsStrictWaterPoint(const NavGraph& g, const Vec3& p);
bool IsWaterSegment(const NavGraph& g, const Vec3& a, const Vec3& b);
bool SegmentIntersectsAabb(const Vec3& a, const Vec3& b, const Vec3& bMin, const Vec3& bMax, float margin = 6.0f);
int AddNode(NavGraph& g, const Vec3& pos, int stage, bool isPortal, int linkedBspIndex,
            float dedupRadius, bool isGrid = false, bool isSpawn = false,
            int gx = 0, int gy = 0, int gz = 0);
void AddEdge(NavGraph& g, int from, int to, NavEdgeKind kind, float baseCost,
             int linkedBspIndex, int linkedEntId, bool verifiedStatic = false);
bool HasPortalEdgeBetween(const NavGraph& g, int u, int v);
bool HasEdgeKindTo(const NavGraph& g, int u, int v, NavEdgeKind kind);
void ClassifySegment(const NavGraph& g, const bot_world::WorldSnapshot& world,
                     const Vec3& a, const Vec3& b, bool useWorldTraceLine,
                     bool& outBlockedByWall, NavEdgeKind& outKind,
                     int& outLinkedBsp, int& outLinkedEnt);
bool HasContinuousFloor(const NavGraph& g, const Vec3& a, const Vec3& b,
                        QueryBudget* budget = nullptr, bool crouched = false,
                        float crouchOffset = -18.0f);
bool ClearHull(const Vec3& a, const Vec3& b, int hull, QueryBudget& budget);
bool FeasibleMotion(const NavGraph& g, const bot_world::WorldSnapshot& world,
                    const Vec3& a, const Vec3& b, NavEdgeKind kind, bool live,
                    QueryBudget& budget);
bool SnapToWalkableFloor(const Vec3& rawPos, const std::vector<WallAabb>& lethalHurts,
                         Vec3& outPos, int& traceOps);
void FloodFillWalkableGrid(NavGraph& g, const bot_world::WorldSnapshot& world, int anchorCount);
void ComputeSpawnDistances(NavGraph& g, const BspMapData& bspData,
                           const bot_world::WorldSnapshot& world);
NavGraph BuildGraphInternal(const BspMapData& bspData,
                            const bot_world::WorldSnapshot& world,
                            bool useEngineTraces);
const bot_world::WorldButton* FindWorldButton(const NavGraph& g,
                                              const bot_world::WorldSnapshot& world,
                                              int bspIndex);
float EstimateActivatorCost(const Vec3& fromPos, const Vec3& toPos,
                            const std::vector<BspActivatorLink>& activators);
float EvaluateEdgeCost(const NavGraph& g, const bot_world::WorldSnapshot& world,
                       const NavEdge& edge, const Vec3& queryFrom, const Vec3& queryTo,
                       const NavQueryOptions& opts);
float EvidenceCost(const NavEdge& edge, float cost, const NavQueryOptions& opts);
const BspActivatorLink* PickBestActivator(const NavGraph& g,
                                          const bot_world::WorldSnapshot& world,
                                          const Vec3& from,
                                          const std::vector<BspActivatorLink>& activators,
                                          const std::unordered_set<int>& visitedBsp);
void SmoothWalkWaypoints(const NavGraph& g, const bot_world::WorldSnapshot& world,
                         const Vec3& from, std::vector<Vec3>& ioWaypoints,
                         std::vector<NavEdgeKind>& ioKinds, std::vector<bool>& ioNarrow,
                         QueryBudget& budget);
ActiveBlockers BuildActiveBlockers(const NavGraph& g,
                                   const bot_world::WorldSnapshot& world,
                                   bool useEngineTraces);
NavEdge ResolveEdge(const ActiveBlockers& ab, const NavGraph& g, const NavEdge& edge);
NavPlanResult PlanPathInternal(const NavGraph& g,
                               const bot_world::WorldSnapshot& world,
                               const Vec3& from, const Vec3& to,
                               const NavQueryOptions& opts, bool useEngineTraces,
                               int depth, std::unordered_set<int>& visitedBsp,
                               QueryBudget& budget);
NavGraphStats ComputeStats(const NavGraph& g);
void ApplyLearnedRoutes(NavGraph& g, const bot_world::WorldSnapshot& world, bool live);

#ifdef REZE_BOT_SPLIT_BUILD
} // namespace bot_nav_private
#else
} // namespace
#endif

} // namespace reze::bot_nav

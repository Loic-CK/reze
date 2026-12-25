#include "nav_verify.h"
#include "bsp_collision.h"
#include "nav_flow.h"
#include "nav_io.h"
#include "steering.h"

#include <algorithm>
#include <cmath>
#include <locale>
#include <sstream>
#include <utility>

namespace reze::bot_brain {
namespace {

constexpr size_t kMaxWarnings = 32;

void Warn(NavVerifyReport& r, std::string message) {
    if (r.warnings.size() < kMaxWarnings) r.warnings.push_back(std::move(message));
}

bool Finite(Vec3 v) {
    return std::isfinite(v.x) && std::isfinite(v.y) && std::isfinite(v.z);
}

bool PolyCenterVacant(const BspCollisionData& col, const NavPoly& p) {
    const auto hull = (p.flags & CrouchOnly) ? PlayerHull::Crouch : PlayerHull::Stand;
    if (IsFeetVacant(col, p.center, hull)) return true;
    // Interpolated ramp centers can lie just below the hull's support plane.
    float floorZ;
    Vec3 normal;
    return TraceWalkableSupport(col, p.center, p.center.z + 12.f, p.center.z - 12.f, hull, floorZ, normal)
        && std::abs(floorZ - p.center.z) <= 10.f
        && IsFeetVacant(col, {p.center.x, p.center.y, floorZ}, hull);
}

Vec3 SwimExitStart(const BspCollisionData& col, Vec3 feet) {
    if (PointContentsHull(col, feet, PlayerHull::Stand) != kContentsWater) return feet;
    Vec3 start = feet;
    for (const auto& model : col.waterModels) {
        const Vec3 local = feet - model.origin;
        // Ignore separate pools overhead, even when they share the same footprint.
        if (local.x < model.mins.x || local.x > model.maxs.x
            || local.y < model.mins.y || local.y > model.maxs.y
            || local.z + kStandHeight * .5f < model.mins.z) continue;
        start.z = std::max(start.z, model.origin.z + model.maxs.z);
    }
    return start;
}

bool ValidJump(const BspCollisionData& col, Vec3 start, Vec3 end, bool fromWater, bool forceCrouch) {
    const auto plan = EvaluateJumpKinematics(start, end);
    const bool crouch = plan.needsCrouch || forceCrouch;
    return plan.feasible && CheckSweptJumpArc(col, start, end, crouch,
                                              plan.airTimeSec, kDefaultGravity, fromWater);
}

bool ValidLink(const OffMeshLink& link, const NavMeshData& nav, const BspCollisionData& col,
               NavVerifyReport& r) {
    if (link.startPoly >= nav.polyCount || link.endPoly >= nav.polyCount || !Finite(link.start)
        || !Finite(link.end)) return false;
    auto type = OffMeshType(link.type);
    if (type == OffMeshType::Teleport) return link.startPoly != link.endPoly;
    if (link.start.distTo(link.end) <= 1.f) return false;
    if (type != OffMeshType::Jump && type != OffMeshType::CrouchJump) return true;
    if (!col.hasClipnodes) return EvaluateJumpKinematics(link.start, link.end).feasible;

    const bool forceCrouch = type == OffMeshType::CrouchJump
        || (nav.polys[link.startPoly].flags & CrouchOnly)
        || (nav.polys[link.endPoly].flags & CrouchOnly);
    const bool startWater = nav.polys[link.startPoly].area == uint8_t(PolyArea::Water);
    const bool forwardOk = ValidJump(col, link.start, link.end, startWater, forceCrouch);
    if (!link.bidirectional) return forwardOk;
    const bool endWater = nav.polys[link.endPoly].area == uint8_t(PolyArea::Water);
    const Vec3 revStart = endWater ? SwimExitStart(col, link.end) : link.end;
    const bool reverseOk = ValidJump(col, revStart, link.start, endWater, forceCrouch);
    if (!reverseOk) ++r.invalidReverseLinks;
    return forwardOk && reverseOk;
}

std::vector<bool> IndexReachability(const NavMeshData& nav, const BspGeometry& geom, NavVerifyReport& r) {
    std::vector<std::vector<uint16_t>> edges(nav.polyCount);
    for (uint16_t i = 0; i < nav.polyCount; ++i) {
        const auto& p = nav.polys[i];
        for (int j = 0; j < p.vertCount; ++j)
            if (p.neighbors[j] < nav.polyCount) edges[i].push_back(p.neighbors[j]);
    }
    for (const auto& link : nav.offMeshLinks) {
        edges[link.startPoly].push_back(link.endPoly);
        if (link.bidirectional) edges[link.endPoly].push_back(link.startPoly);
    }
    std::vector<bool> reached(nav.polyCount);
    std::vector<uint16_t> queue;
    auto visit = [&](uint16_t p) {
        if (p >= nav.polyCount || reached[p]) return;
        auto flags = nav.polys[p].flags;
        if (!(flags & Passable) || (flags & LethalHazard)) return;
        reached[p] = true;
        queue.push_back(p);
    };
    for (Vec3 spawn : geom.spawnPoints) visit(LocatePoly(nav,spawn,96.f));
    for (size_t head = 0; head < queue.size(); ++head)
        for (auto v : edges[queue[head]]) visit(v);
    r.reachablePolys = uint32_t(queue.size());
    r.spawnCoveragePct = nav.polyCount ? 100.f * float(r.reachablePolys) / float(nav.polyCount) : 0.f;

    // Only the diagnostic island labels ignore link direction.
    for (const auto& link : nav.offMeshLinks)
        if (!link.bidirectional) edges[link.endPoly].push_back(link.startPoly);
    r.polyIsland.assign(nav.polyCount, kInvalidPoly);
    for (uint16_t i = 0; i < nav.polyCount; ++i) {
        if (r.polyIsland[i] != kInvalidPoly) continue;
        r.polyIsland[i] = uint16_t(r.islandCount++);
        queue.assign(1, i);
        for (size_t j = 0; j < queue.size(); ++j) {
            for (auto v : edges[queue[j]]) {
                if (r.polyIsland[v] != kInvalidPoly) continue;
                r.polyIsland[v] = r.polyIsland[i];
                queue.push_back(v);
            }
        }
    }
    return reached;
}

void CheckCoverage(const BspGeometry& geom, const NavMeshData& nav, const BakeConfig& cfg, NavVerifyReport& r) {
    if (geom.worldTriangles.empty()) return;
    Vec3 lo = geom.worldTriangles.front().a, hi = lo;
    for (const auto& t : geom.worldTriangles) {
        for (auto p : {t.a, t.b, t.c}) {
            if (!Finite(p)) return;
            lo.x = std::min(lo.x, p.x);
            lo.y = std::min(lo.y, p.y);
            hi.x = std::max(hi.x, p.x);
            hi.y = std::max(hi.y, p.y);
        }
    }
    float cell = std::max(24.f, cfg.cellSize * 1.5f);
    auto dim = [&](float extent) { return std::max(1.f, std::ceil(extent / cell)); };
    if (!Finite(hi - lo)) return;
    while (dim(hi.x-lo.x) * dim(hi.y-lo.y) > 262144.f) cell *= 1.1f;
    const int width = int(dim(hi.x-lo.x)), height = int(dim(hi.y-lo.y));
    auto xAt = [&](int i) { return lo.x + (float(i) + .5f) * cell; };
    auto yAt = [&](int i) { return lo.y + (float(i) + .5f) * cell; };
    // Sorting by column then height keeps stacked floors and ceiling lookups sparse.
    using Hit = std::pair<int, float>;
    std::vector<Hit> floors, ceilings;
    for (const auto& t : geom.worldTriangles) {
        bool ceiling = t.normal.z < 0;
        if (t.kind != SurfaceKind::Solid || (!ceiling && t.normal.z < cfg.walkableSlopeCos)) continue;
        Vec3 u = t.b - t.a, v = t.c - t.a;
        float det = u.x*v.y - u.y*v.x;
        if (std::abs(det) < 1e-6f) continue;
        int x0 = int((std::min({t.a.x,t.b.x,t.c.x}) - lo.x) / cell);
        int y0 = int((std::min({t.a.y,t.b.y,t.c.y}) - lo.y) / cell);
        float xmax = std::max({t.a.x,t.b.x,t.c.x}), ymax = std::max({t.a.y,t.b.y,t.c.y});
        for (int y = y0; y < height && yAt(y) <= ymax; ++y) {
            for (int x = x0; x < width && xAt(x) <= xmax; ++x) {
                float dx = xAt(x)-t.a.x, dy = yAt(y)-t.a.y;
                float b = (dx*v.y - dy*v.x) / det, c = (dy*u.x - dx*u.y) / det;
                if (b < 0 || c < 0 || b+c > 1) continue;
                float z = t.a.z + b*u.z + c*v.z;
                if (std::isfinite(z)) (ceiling ? ceilings : floors).emplace_back(y*width+x, z);
            }
        }
    }
    std::sort(floors.begin(), floors.end());
    std::sort(ceilings.begin(), ceilings.end());
    Hit previous{-1, 0};
    for (auto [xy,z] : floors) {
        Hit key{xy, std::floor(z / 18.f)};
        if (key == previous) continue;
        auto it = std::upper_bound(ceilings.begin(), ceilings.end(), Hit{xy, z+18.f});
        if (it != ceilings.end() && it->first == xy && it->second < z+cfg.agentHeight) continue;
        Vec3 point{xAt(xy % width), yAt(xy / width), z};
        if (geom.collision.hasClipnodes && !IsFeetVacant(geom.collision, point, PlayerHull::Crouch)) continue;
        previous = key;
        ++r.voxelWalkableCells;
        if (LocatePoly(nav, point, std::max(40.f, cell * 1.75f)) != kInvalidPoly) ++r.voxelCoveredCells;
    }
    r.voxelDiscrepancyCells = r.voxelWalkableCells - r.voxelCoveredCells;
    r.voxelDiscrepancyPct = 100.f * float(r.voxelDiscrepancyCells) / float(std::max(1u, r.voxelWalkableCells));
}

std::string Quote(const std::string& value) {
    constexpr char hex[] = "0123456789abcdef";
    std::string out = "\"";
    for (char c : value) {
        auto byte = static_cast<unsigned char>(c);
        if (byte < 32) {
            out += "\\u00";
            out += hex[byte >> 4];
            out += hex[byte & 15];
        } else {
            if (c == '"' || c == '\\') out += '\\';
            out += c;
        }
    }
    return out + '"';
}

} // namespace

NavVerifyReport VerifyNavMesh(const BspGeometry& geom, const NavMeshData& input, const BakeConfig& cfg) {
    NavVerifyReport r;
    // InitFlowState indexes both endpoints directly. Never expose a malformed link to it.
    NavMeshData nav = input;
    nav.offMeshLinks.clear();
    std::vector<uint32_t> invalidLinks;
    for (const auto& link : input.offMeshLinks) {
        if (ValidLink(link, nav, geom.collision, r)) nav.offMeshLinks.push_back(link);
        else {
            ++r.offMeshInvalid;
            if (invalidLinks.size() < kMaxWarnings) invalidLinks.push_back(r.offMeshTotal);
        }
        ++r.offMeshTotal;
    }
    nav.offMeshCount = uint16_t(nav.offMeshLinks.size());
    r.linkBudgetSaturated = r.offMeshTotal >= uint32_t(kMaxOffMeshLinks);
    if (r.linkBudgetSaturated) Warn(r, "Off-mesh link budget saturated");
    const auto reached = IndexReachability(nav, geom, r);
    auto accessible = [&](uint16_t p) { return p < nav.polyCount && reached[p]; };
    std::vector<uint16_t> preferred;
    for (const auto& vehicle : nav.vehicles) preferred.push_back(vehicle.dockWorldPoly);
    r.preferredGoalReached = preferred.empty() || std::any_of(preferred.begin(),preferred.end(),accessible);
    if (!r.preferredGoalReached) Warn(r, "No vehicle dock reachable from spawns");
    const bool coverageOk = geom.spawnPoints.empty() || nav.polyCount < 64 || r.spawnCoveragePct >= 25.f;
    if (!coverageOk) Warn(r, "Spawn island covers < 25% of navmesh");

    Vec3 origin{};
    for (Vec3 spawn : geom.spawnPoints) origin = origin + spawn;
    if (!geom.spawnPoints.empty()) origin = origin * (1.f / float(geom.spawnPoints.size()));
    std::vector<uint32_t> disconnected;
    for (const auto& obj : geom.objectives) {
        bool box = obj.mins.lengthSq() > 0 || obj.maxs.lengthSq() > 0;
        Vec3 center = box ? (obj.mins + obj.maxs) * .5f : obj.origin;
        auto p = LocatePoly(nav, center, 128.f);
        if (box && !accessible(p)) {
            auto base = LocatePoly(nav, {center.x,center.y,obj.mins.z}, 128.f);
            if (accessible(base) || p == kInvalidPoly) p = base;
        }
        if (nav.vehicles.empty() && p < nav.polyCount) preferred.push_back(p);
        if (accessible(p)) ++r.reachableObjectives;
        else {
            ++r.disconnectedObjectives;
            if (disconnected.size() < kMaxWarnings) disconnected.push_back(r.totalObjectives);
        }
        ++r.totalObjectives;
    }
    const bool objectiveOk = !r.totalObjectives || r.reachableObjectives;
    if (!objectiveOk) Warn(r, "No objective reachable from spawns");
    if (geom.collision.hasClipnodes) {
        for (uint16_t i = 0; i < nav.polyCount; ++i) {
            const auto& p = nav.polys[i];
            if (!(p.flags & Passable) || PolyCenterVacant(geom.collision, p)) continue;
            ++r.solidPolyCenters;
            if (r.warnings.size() < kMaxWarnings) Warn(r, "Solid-interior polygon " + std::to_string(i));
        }
    }
    for (auto i : invalidLinks) Warn(r, "Invalid off-mesh link " + std::to_string(i));
    for (auto i : disconnected)
        Warn(r, "Disconnected objective " + std::to_string(i) + " " + geom.objectives[i].classname);
    if (nav.vehicles.empty()) {
        auto range = [&](uint16_t p) { return (nav.polys[p].center-origin).lengthSq(); };
        std::stable_sort(preferred.begin(), preferred.end(), [&](auto a, auto b) { return range(a) > range(b); });
    }
    SelectReachableGoals(nav, geom.spawnPoints.data(), geom.spawnPoints.size(),
                         preferred.data(), preferred.size(), &r.goalPoly, 1);
    if (r.goalPoly != kInvalidPoly) r.mainGoalIsland = r.polyIsland[r.goalPoly];
    else Warn(r, "No passable goal polygon");
    NavMeshFlowSoA flow;
    InitFlowState(nav, flow);
    RebuildFlowField(nav, flow, &r.goalPoly, 1);
    for (auto sp : geom.spawnPoints) {
        auto p = LocatePoly(nav, sp, 96.f);
        if (accessible(p) && std::isfinite(flow.flowDist[p])) ++r.reachableSpawns;
        else {
            ++r.disconnectedSpawns;
            Warn(r, "Disconnected spawn " + std::to_string(r.totalSpawns));
        }
        ++r.totalSpawns;
    }
    CheckCoverage(geom, nav, cfg, r);
    const bool voxelOk = geom.worldTriangles.empty() || r.voxelDiscrepancyPct <= 10.f;
    if (!voxelOk) Warn(r, "Voxel coverage discrepancy > 10%");
    else if (r.voxelDiscrepancyPct > 1.f) Warn(r, "Voxel coverage discrepancy > 1%");
    r.passed = nav.polyCount > 0 && r.goalPoly != kInvalidPoly
        && r.disconnectedSpawns == 0 && r.offMeshInvalid == 0
        && r.solidPolyCenters == 0 && r.preferredGoalReached
        && objectiveOk && coverageOk && voxelOk;
    return r;
}

std::string FormatVerifyJson(const std::string& mapName, const NavVerifyReport& r) {
    std::ostringstream out;
    out.imbue(std::locale::classic());
    out << "{\"mapName\":" << Quote(mapName)
        << ",\"passed\":" << std::boolalpha << r.passed
        << ",\"islandCount\":" << r.islandCount
        << ",\"mainGoalIsland\":" << r.mainGoalIsland
        << ",\"goalPoly\":" << r.goalPoly
        << ",\"totalSpawns\":" << r.totalSpawns
        << ",\"reachableSpawns\":" << r.reachableSpawns
        << ",\"disconnectedSpawns\":" << r.disconnectedSpawns
        << ",\"reachablePolys\":" << r.reachablePolys
        << ",\"spawnCoveragePct\":" << r.spawnCoveragePct
        << ",\"preferredGoalReached\":" << r.preferredGoalReached
        << ",\"totalObjectives\":" << r.totalObjectives
        << ",\"reachableObjectives\":" << r.reachableObjectives
        << ",\"disconnectedObjectives\":" << r.disconnectedObjectives
        << ",\"voxelWalkableCells\":" << r.voxelWalkableCells
        << ",\"voxelCoveredCells\":" << r.voxelCoveredCells
        << ",\"voxelDiscrepancyCells\":" << r.voxelDiscrepancyCells
        << ",\"voxelDiscrepancyPct\":" << r.voxelDiscrepancyPct
        << ",\"offMeshTotal\":" << r.offMeshTotal
        << ",\"offMeshInvalid\":" << r.offMeshInvalid
        << ",\"solidPolyCenters\":" << r.solidPolyCenters
        << ",\"invalidReverseLinks\":" << r.invalidReverseLinks
        << ",\"linkBudgetSaturated\":" << r.linkBudgetSaturated << ",\"warnings\":[";
    for (size_t i = 0; i < r.warnings.size(); ++i)
        out << (i ? "," : "") << Quote(r.warnings[i]);
    return out.str() + "]}";
}

} // namespace reze::bot_brain

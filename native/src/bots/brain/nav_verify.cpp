#include "nav_verify.h"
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

void Warn(NavVerifyReport& r, std::string message) {
    if (r.warnings.size() < 32) r.warnings.push_back(std::move(message));
}

bool Finite(Vec3 v) {
    return std::isfinite(v.x) && std::isfinite(v.y) && std::isfinite(v.z);
}

bool ValidLink(const OffMeshLink& link, uint16_t count) {
    if (link.startPoly >= count || link.endPoly >= count || !Finite(link.start)
        || !Finite(link.end) || link.start.distTo(link.end) <= 1.f) return false;
    auto type = OffMeshType(link.type);
    return (type != OffMeshType::Jump && type != OffMeshType::CrouchJump)
        || EvaluateJumpKinematics(link.start, link.end).feasible;
}

void IndexIslands(const NavMeshData& nav, NavVerifyReport& r) {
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
    r.polyIsland.assign(nav.polyCount, kInvalidPoly);
    std::vector<uint16_t> queue;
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
}

uint16_t SelectGoal(const BspGeometry& geom, const NavMeshData& nav) {
    if (!nav.polyCount) return kInvalidPoly;
    Vec3 origin{};
    for (auto sp : geom.spawnPoints) origin = origin + sp;
    origin = geom.spawnPoints.empty() ? nav.polys[0].center : origin * (1.f / float(geom.spawnPoints.size()));
    float best = -1;
    uint16_t goal = kInvalidPoly;
    for (uint16_t i = 0; i < nav.polyCount; ++i) {
        const auto& p = nav.polys[i];
        float d = (p.center - origin).lengthSq();
        if ((p.flags & Passable) && !(p.flags & LethalHazard) && d > best) {
            best = d;
            goal = i;
        }
    }
    return goal;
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
        previous = key;
        ++r.voxelWalkableCells;
        Vec3 point{xAt(xy % width), yAt(xy / width), z};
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
    for (const auto& link : input.offMeshLinks) {
        if (ValidLink(link, nav.polyCount)) nav.offMeshLinks.push_back(link);
        else {
            ++r.offMeshInvalid;
            Warn(r, "Invalid off-mesh link " + std::to_string(r.offMeshTotal));
        }
        ++r.offMeshTotal;
    }
    nav.offMeshCount = uint16_t(nav.offMeshLinks.size());
    IndexIslands(nav, r);
    r.goalPoly = SelectGoal(geom, nav);
    if (r.goalPoly != kInvalidPoly) r.mainGoalIsland = r.polyIsland[r.goalPoly];
    NavMeshFlowSoA flow;
    InitFlowState(nav, flow);
    RebuildFlowField(nav, flow, &r.goalPoly, 1);
    auto reachable = [&](Vec3 pos, float dz) {
        auto p = LocatePoly(nav, pos, dz);
        return p < nav.polyCount && std::isfinite(flow.flowDist[p]);
    };
    for (auto sp : geom.spawnPoints) {
        if (reachable(sp, 96.f)) ++r.reachableSpawns;
        else {
            ++r.disconnectedSpawns;
            Warn(r, "Disconnected spawn " + std::to_string(r.totalSpawns));
        }
        ++r.totalSpawns;
    }
    for (const auto& obj : geom.objectives) {
        bool hasBox = obj.mins.lengthSq() > 0 || obj.maxs.lengthSq() > 0;
        Vec3 center = hasBox ? (obj.mins + obj.maxs) * .5f : obj.origin;
        if (reachable(center, 128.f) || (hasBox && reachable({center.x,center.y,obj.mins.z}, 128.f)))
            ++r.reachableObjectives;
        else {
            ++r.disconnectedObjectives;
            Warn(r, "Disconnected objective " + std::to_string(r.totalObjectives) + " " + obj.classname);
        }
        ++r.totalObjectives;
    }
    CheckCoverage(geom, nav, cfg, r);
    r.passed = nav.polyCount > 0 && r.goalPoly != kInvalidPoly
        && r.disconnectedSpawns == 0 && r.offMeshInvalid == 0;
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
        << ",\"totalObjectives\":" << r.totalObjectives
        << ",\"reachableObjectives\":" << r.reachableObjectives
        << ",\"disconnectedObjectives\":" << r.disconnectedObjectives
        << ",\"voxelWalkableCells\":" << r.voxelWalkableCells
        << ",\"voxelCoveredCells\":" << r.voxelCoveredCells
        << ",\"voxelDiscrepancyCells\":" << r.voxelDiscrepancyCells
        << ",\"voxelDiscrepancyPct\":" << r.voxelDiscrepancyPct
        << ",\"offMeshTotal\":" << r.offMeshTotal
        << ",\"offMeshInvalid\":" << r.offMeshInvalid << ",\"warnings\":[";
    for (size_t i = 0; i < r.warnings.size(); ++i)
        out << (i ? "," : "") << Quote(r.warnings[i]);
    return out.str() + "]}";
}

} // namespace reze::bot_brain

#pragma once

#include "nav_types.h"
#include <algorithm>
#include <limits>
#include <string>

namespace reze::bot_brain {

// Shared cold-path I/O for navigation assets in trusted directories.
namespace nav_file {
bool Save(const std::string& path, const std::vector<uint8_t>& bytes, std::string* err);
bool Load(const std::string& path, size_t cap, std::vector<uint8_t>& bytes, std::string* err);
} // namespace nav_file

bool SerializeNavMesh(const NavMeshData& nav, std::vector<uint8_t>& out, std::string* err = nullptr);
bool DeserializeNavMesh(const uint8_t* data, size_t size, NavMeshData& out, std::string* err = nullptr);
// Blocking, cold-path operations. Paths must come from the trusted map loader.
bool SaveNavMeshFile(const std::string& path, const NavMeshData& nav, std::string* err = nullptr);
bool LoadNavMeshFile(const std::string& path, NavMeshData& out, std::string* err = nullptr);
void BuildSpatialGrid(NavMeshData& nav);
uint32_t ComputeNavHash(const NavMeshData& nav);
float PolyHeightAt(const NavMeshData& nav, const NavPoly& poly, Vec3 point);
// Accept floors up to one step above the query, or maxZDelta below it.
uint16_t LocatePoly(const NavMeshData& nav, const Vec3& pos, float maxZDelta = 96);
uint16_t LocateNearestRecoverPoly(const NavMeshData& nav, const uint16_t* polyFlags,
                                  const Vec3& pos, float maxHoriz = 128.f,
                                  float maxBelow = 96.f, float maxAbove = 64.f);
bool GetSharedPortal(const NavMeshData& nav, uint16_t polyA, uint16_t polyB,
                     Vec3& outLeft, Vec3& outRight, float& outWidth);
bool IsPointInPoly2D(const NavMeshData& nav, uint16_t polyIdx, float x, float y, float eps = 0.05f);

inline float CorridorPathDist(const NavMeshData& nav, const uint16_t* corridor, size_t len,
                              Vec3 pos, uint16_t goalPoly, Vec3 goalPos) {
    if (!len || goalPoly >= nav.polyCount || corridor[len - 1] != goalPoly)
        return std::numeric_limits<float>::infinity();
    float sum = 0.f;
    Vec3 cur = pos;
    for (size_t i = 1; i < len; ++i) {
        if (corridor[i] >= nav.polyCount) return std::numeric_limits<float>::infinity();
        const Vec3 next = nav.polys[corridor[i]].center;
        sum += (next - cur).length2D();
        cur = next;
    }
    return sum + (goalPos - cur).length2D();
}

inline bool ApproachingPendingBridge(const NavMeshData& nav, const uint16_t* polyFlags, uint16_t curPoly,
                                     const uint16_t* corridor, size_t len, Vec3 pos, Vec3 wishVel) {
    if (len < 2 || curPoly >= nav.polyCount || corridor[1] >= nav.polyCount) return false;
    if ((polyFlags[curPoly] & PendingBridge) != 0 || (polyFlags[corridor[1]] & PendingBridge) == 0) return false;
    Vec3 toNext = nav.polys[corridor[1]].center - pos;
    toNext.z = 0.f;
    if (wishVel.x * toNext.x + wishVel.y * toNext.y <= 0.f) return false;
    Vec3 left{}, right{}; float width = 0.f;
    float dist = 0.f;
    if (GetSharedPortal(nav, curPoly, corridor[1], left, right, width)) {
        Vec3 edge = right - left; edge.z = 0.f;
        const float t = std::clamp((pos - left).dot(edge) / std::max(edge.lengthSq(), 1e-8f), 0.f, 1.f);
        dist = (pos - left - edge * t).length2D();
    } else {
        dist = (pos - nav.polys[corridor[1]].center).length2D();
    }
    return dist <= kPlayerRadius * 2.5f;
}

} // namespace reze::bot_brain

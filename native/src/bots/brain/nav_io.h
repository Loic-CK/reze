#pragma once

#include "nav_types.h"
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

} // namespace reze::bot_brain

#pragma once

#include "nav_baker.h"

namespace reze::bot_brain {

struct NavVerifyReport {
    uint32_t islandCount = 0;
    uint16_t mainGoalIsland = 0xffff;
    uint16_t goalPoly = kInvalidPoly;
    uint32_t totalSpawns = 0, reachableSpawns = 0, disconnectedSpawns = 0;
    uint32_t reachablePolys = 0;
    float spawnCoveragePct = 0.0f;
    bool preferredGoalReached = true;
    uint32_t totalObjectives = 0, reachableObjectives = 0, disconnectedObjectives = 0;
    uint32_t voxelWalkableCells = 0, voxelCoveredCells = 0, voxelDiscrepancyCells = 0;
    float voxelDiscrepancyPct = 0.0f;
    uint32_t offMeshTotal = 0, offMeshInvalid = 0;
    uint32_t solidPolyCenters = 0;
    uint32_t invalidReverseLinks = 0;
    bool linkBudgetSaturated = false;
    std::vector<uint16_t> polyIsland;
    std::vector<std::string> warnings;
    bool passed = false;
};

NavVerifyReport VerifyNavMesh(const BspGeometry& geom, const NavMeshData& nav, const BakeConfig& cfg = {});
std::string FormatVerifyJson(const std::string& mapName, const NavVerifyReport& report);

} // namespace reze::bot_brain

#pragma once

#include "bsp_geometry.h"

namespace reze::bot_brain {

struct BakeConfig {
    float cellSize = 16, cellHeight = 4, walkableSlopeCos = 0.7f;
    float agentRadius = kPlayerRadius, agentHeight = kStandHeight, stepHeight = kStepHeight;
    float dropoffThreshold = 64, maxWorldExtent = 16384;
};

struct BakeStats {
    uint32_t polyCount = 0, vertCount = 0, offMeshCount = 0, beamPolyCount = 0, vehicleCount = 0;
    uint32_t jumpLinks = 0, crouchJumpLinks = 0, ladderLinks = 0;
    uint32_t rawSpans = 0, walkableSpans = 0;
    float usedCellSize = 0;
    double bakeMs = 0;
};

bool BakeNavMesh(const BspGeometry& geom, const BakeConfig& config, NavMeshData& out,
                 BakeStats* stats = nullptr, std::string* err = nullptr);

} // namespace reze::bot_brain

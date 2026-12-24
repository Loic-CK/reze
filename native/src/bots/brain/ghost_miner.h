#pragma once

#include "ghost_types.h"
#include <string>

namespace reze::bot_brain {

struct MineConfig {
    float rdpEpsilon = 24.0f, clusterRadius = 64.0f, clusterZ = 48.0f;
    float gamma = 0.95f, maxCausalWindowSec = 45.0f;
};

struct MineStats {
    uint32_t inputDemos = 0, inputSamples = 0, simplifiedPts = 0, nodes = 0, edges = 0;
    uint32_t discoveredLinks = 0, holdPolys = 0, causals = 0;
    double mineMs = 0;
};

bool MineGhostGraph(const NavMeshData& nav, const DemoRecording* demos, size_t demoCount,
                    const MineConfig& cfg, GhostGraphData& out, MineStats* stats = nullptr,
                    std::string* err = nullptr);

} // namespace reze::bot_brain

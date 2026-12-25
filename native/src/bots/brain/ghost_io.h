#pragma once

#include "ghost_types.h"
#include <string>

namespace reze::bot_brain {

// Blocking file operations for trusted directories, untrusted contents.
bool SerializeDemo(const DemoRecording& demo, std::vector<uint8_t>& out, std::string* err = nullptr);
bool DeserializeDemo(const uint8_t* data, size_t size, DemoRecording& out, std::string* err = nullptr);
bool SaveDemoFile(const std::string& path, const DemoRecording& demo, std::string* err = nullptr);
bool LoadDemoFile(const std::string& path, DemoRecording& out, std::string* err = nullptr);

bool SerializeGhost(const GhostGraphData& ghost, std::vector<uint8_t>& out, std::string* err = nullptr);
bool DeserializeGhost(const uint8_t* data, size_t size, GhostGraphData& out, std::string* err = nullptr);
bool SaveGhostFile(const std::string& path, const GhostGraphData& ghost, std::string* err = nullptr);
bool LoadGhostFile(const std::string& path, GhostGraphData& out, std::string* err = nullptr);
void RebuildGhostIndex(GhostGraphData& ghost);
void ApplyGhostToNavAndInfluence(const GhostGraphData& ghost, NavMeshData& nav,
                                 NavInfluenceSoA& inf, SmartObjectRegistry& reg,
                                 NavMeshFlowSoA* flow = nullptr);
ActionPrimitive QueryGhostEdgeAction(const GhostGraphData& ghost, uint16_t fromPoly, uint16_t toPoly,
                                     ActionPrimitive prevAction, float* outConfidence = nullptr);

} // namespace reze::bot_brain

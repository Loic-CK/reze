#pragma once

#include "nav_types.h"

namespace reze::bot_brain {

size_t SelectReachableGoals(const NavMeshData& nav, const Vec3* spawnPoints, size_t spawnCount,
                            const uint16_t* preferredGoals, size_t preferredCount,
                            uint16_t* outGoals, size_t maxGoals);
void InitFlowState(const NavMeshData& nav, NavMeshFlowSoA& flow);
float GetTerrainMultiplier(uint8_t area);
void RebuildFlowField(const NavMeshData& nav, NavMeshFlowSoA& flow,
                      const uint16_t* goalPolys, size_t goalCount);
void EnqueueDirtyPoly(NavMeshFlowSoA& flow, uint16_t polyIdx);
void SetPolyFlags(NavMeshFlowSoA& flow, uint16_t polyIdx, uint16_t newFlags);
void SetPolyDynamicCost(NavMeshFlowSoA& flow, uint16_t polyIdx, float cost);
size_t UpdateFlowIncremental(const NavMeshData& nav, NavMeshFlowSoA& flow,
                             size_t maxNodes = kDirtyBudgetPerTick);
void UpdateCongestion(const NavMeshData& nav, NavMeshFlowSoA& flow,
                      const BotAgentView* bots, size_t count, float alpha = 0.25f);
// outLinks[i] identifies the step from i to i+1. Walks and the last slot use kInvalidLink.
size_t FindPathCrossingPoint(const NavMeshData& nav, NavMeshFlowSoA& flow,
                             const Vec3& startPos, const Vec3& endPos, uint16_t requiredFlags,
                             uint16_t* outCorridor, size_t maxCorridor, float heuristicWeight = 1.05f,
                             uint16_t* outLinks = nullptr);
size_t AdvanceCorridor(const NavMeshData& nav, uint16_t* corridor, size_t len, const Vec3& pos,
                       uint16_t* links = nullptr);
size_t FuseCorridorTail(const NavMeshData& nav, uint16_t* corridor, size_t len,
                        size_t maxLen, uint16_t newTargetPoly);

} // namespace reze::bot_brain

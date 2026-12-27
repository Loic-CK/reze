#pragma once

#include "tactical_types.h"
#include <string_view>

namespace reze::bot_brain {

void ResetSmartObjects(SmartObjectRegistry& reg);
void SynthesizeSmartObjects(const BspCausalGraph& causal, const NavMeshData& nav,
                            NavMeshFlowSoA& flow, SmartObjectRegistry& reg);
int FindClaimableSlot(const SmartObject& obj, int8_t botId, float bidScore, bool allowSteal);
int ClaimSlot(SmartObjectRegistry& reg, int objIdx, int8_t botId, float bidScore, bool allowSteal = true);
bool OccupySlot(SmartObjectRegistry& reg, int objIdx, int8_t botId);
void ReleaseBotSlots(SmartObjectRegistry& reg, int8_t botId);
void InvalidateObject(SmartObjectRegistry& reg, int objIdx, NavMeshFlowSoA* flow = nullptr);
void OnTriggerActivated(SmartObjectRegistry& reg, NavMeshFlowSoA& flow,
                        int32_t entityId, std::string_view targetname);
void OnBreakableDamaged(SmartObjectRegistry& reg, NavMeshFlowSoA& flow, int32_t entityId, float remainingHp);
void OnBreakableKilled(SmartObjectRegistry& reg, NavMeshFlowSoA& flow, int32_t entityId);
void TickSmartZones(SmartObjectRegistry& reg, NavMeshFlowSoA& flow, float dtSec);
bool IsLockedZoneSpan(const SmartObjectRegistry& reg, uint16_t poly);
bool UseTriggerYieldWish(const SmartObjectRegistry& reg, BotActionId action,
                         Vec3 pos, Vec3 vel, Vec3 wishVel, float speed, Vec3& outWish);

} // namespace reze::bot_brain

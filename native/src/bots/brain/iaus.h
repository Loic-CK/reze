#pragma once

#include "tactical_types.h"

namespace reze::bot_brain {

float EvaluateCurve(const ResponseCurve& curve, float x);
float CombineConsiderations(const float* scores, size_t count);
float ComputeRetreatMargin(float holdRemainingSec, float travelToDoorSec, float zombieFlowBuffer,
                           float zombieSpeed = kDefaultRunSpeed);
void RunSlotAuction(const NavMeshData& nav, const NavMeshFlowSoA& flow, const NavInfluenceSoA& inf,
                    SmartObjectRegistry& reg, const BotTacticalContext* bots, size_t botCount,
                    float dtSec, BotDecisionState* states, const IausProfile* profile = nullptr);

} // namespace reze::bot_brain

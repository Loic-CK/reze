#pragma once

#include "tactical_types.h"

namespace reze::bot_brain {

void BuildStaticInfluence(const NavMeshData& nav, NavInfluenceSoA& inf);
void UpdateInfluenceMaps(const NavMeshData& nav, const NavMeshFlowSoA& flow,
                         const BotAgentView* agents, size_t count, int zombieTeam, NavInfluenceSoA& inf);
void ComputeHoldDesirability(const NavMeshData& nav, const NavMeshFlowSoA& flow,
                             float flowMin, float flowMax, NavInfluenceSoA& inf);

} // namespace reze::bot_brain

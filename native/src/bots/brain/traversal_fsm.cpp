#include "traversal_fsm.h"

#include <type_traits>

namespace reze::bot_brain {
namespace {
// Keep per-motor traversal self-contained, including across round resets.
static_assert(std::is_trivially_copyable_v<TraversalState>);
static_assert(TraversalState{}.linkId == kInvalidLink && !TraversalState{}.active);

constexpr bool ReverseWaterExit() {
    constexpr OffMeshLink dive{.start={0,0,64}, .end={}, .startPoly=1, .endPoly=2,
                              .takeoffSpeed=180, .type=uint8_t(OffMeshType::CrouchJump), .bidirectional=1};
    TraversalState s;
    StartTraversal(s, OrientLink(dive, 7, 2, 1), true);
    return s.active && s.phase == TraversalPhase::BuildSpeed && s.inWaterExit && s.needsCrouch &&
           s.startPoly == 2 && s.endPoly == 1 && s.start.z == 0 && s.end.z == 64 &&
           s.linkId == 7 && s.requiredSpeed == 180;
}
static_assert(ReverseWaterExit());
} // namespace
} // namespace reze::bot_brain

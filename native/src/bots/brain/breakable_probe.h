#pragma once

#include "engine_api.h"
#include "nav_types.h"

#include <cmath>

namespace reze::bot_brain {

inline bool IsBreakableHit(const engine::TraceLineResult& tr) {
    return !tr.startSolid && !tr.allSolid &&
           tr.hitEnt > kMaxPlayers &&
           engine::GetEntitySolid(tr.hitEnt) > 0 &&
           engine::GetEntityHealth(tr.hitEnt) > 0.f;
}

inline bool ProbeOverheadLadderBreakable(int id, Vec3& outAimPos) {
    const Vec3 eye = engine::GetPlayerOrigin(id) + engine::GetPlayerViewOfs(id);
    constexpr float offsets[][2] = {
        {0.f, 0.f},
        {14.f, 0.f}, {-14.f, 0.f}, {0.f, 14.f}, {0.f, -14.f},
        {14.f, 14.f}, {14.f, -14.f}, {-14.f, 14.f}, {-14.f, -14.f},
    };
    for (const auto& [ox, oy] : offsets) {
        const Vec3 start{eye.x + ox, eye.y + oy, eye.z};
        const Vec3 end{eye.x + ox, eye.y + oy, eye.z + 96.f};
        const auto tr = engine::TraceLine(start, end, id, true);
        if (IsBreakableHit(tr)) {
            outAimPos = tr.endPos;
            return true;
        }
    }
    return false;
}

inline bool ProbeForwardBlockingBreakable(int id, Vec3 wishDir, Vec3& outAimPos) {
    const float len2D = wishDir.length2D();
    if (len2D <= 1e-3f) return false;
    wishDir.x /= len2D;
    wishDir.y /= len2D;
    wishDir.z = 0.f;
    const Vec3 eye = engine::GetPlayerOrigin(id) + engine::GetPlayerViewOfs(id);
    const Vec3 end = eye + wishDir * 72.f;
    const auto tr = engine::TraceLine(eye, end, id, true);
    if (!IsBreakableHit(tr)) return false;
    outAimPos = tr.endPos;
    return true;
}

inline bool ProbeStuckBreakable(int id, Vec3 wishDir, bool checkOverhead, Vec3& outAimPos) {
    if (ProbeForwardBlockingBreakable(id, wishDir, outAimPos)) return true;
    if (!checkOverhead) return false;
    const Vec3 eye = engine::GetPlayerOrigin(id) + engine::GetPlayerViewOfs(id);
    const Vec3 end{eye.x, eye.y, eye.z + 72.f};
    const auto tr = engine::TraceLine(eye, end, id, true);
    if (!IsBreakableHit(tr)) return false;
    outAimPos = tr.endPos;
    return true;
}

} // namespace reze::bot_brain

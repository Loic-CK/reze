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

inline bool VerifyOffsetBreakableLos(int id, Vec3 eye, Vec3 hitPos, Vec3 rayDir, bool ignoreMonsters, Vec3& outAimPos) {
    const auto los = engine::TraceLine(eye, hitPos + rayDir * 2.f, id, ignoreMonsters);
    if (!IsBreakableHit(los)) return false;
    outAimPos = los.endPos;
    return true;
}

inline bool ProbeOverheadLadderBreakable(int id, Vec3& outAimPos) {
    const Vec3 eye = engine::GetPlayerOrigin(id) + engine::GetPlayerViewOfs(id);
    constexpr float offsets[][2] = {
        {0.f, 0.f},
        {14.f, 0.f}, {-14.f, 0.f}, {0.f, 14.f}, {0.f, -14.f},
        {14.f, 14.f}, {14.f, -14.f}, {-14.f, 14.f}, {-14.f, -14.f},
    };
    bool hasFallback = false;
    Vec3 fallbackAim{};
    for (const auto& [ox, oy] : offsets) {
        const Vec3 start{eye.x + ox, eye.y + oy, eye.z};
        const Vec3 end{eye.x + ox, eye.y + oy, eye.z + 96.f};
        if (ox == 0.f && oy == 0.f) {
            const auto tr = engine::TraceLine(start, end, id, false);
            if (IsBreakableHit(tr)) {
                outAimPos = tr.endPos;
                return true;
            }
            if (!hasFallback && tr.hitEnt >= 1 && tr.hitEnt <= kMaxPlayers) {
                const auto worldTr = engine::TraceLine(start, end, id, true);
                if (IsBreakableHit(worldTr)) {
                    fallbackAim = worldTr.endPos;
                    hasFallback = true;
                }
            }
            continue;
        }
        const auto tr = engine::TraceLine(start, end, id, true);
        if (IsBreakableHit(tr)) {
            if (VerifyOffsetBreakableLos(id, eye, tr.endPos, {0.f, 0.f, 1.f}, false, outAimPos)) return true;
            if (!hasFallback && VerifyOffsetBreakableLos(id, eye, tr.endPos, {0.f, 0.f, 1.f}, true, fallbackAim)) {
                hasFallback = true;
            }
        }
    }
    if (hasFallback) {
        outAimPos = fallbackAim;
        return true;
    }
    return false;
}

inline bool ProbeForwardBlockingBreakable(int id, Vec3 wishDir, Vec3& outAimPos) {
    const float len2D = wishDir.length2D();
    if (len2D <= 1e-3f) return false;
    wishDir.x /= len2D;
    wishDir.y /= len2D;
    wishDir.z = 0.f;
    const Vec3 perp{-wishDir.y, wishDir.x, 0.f};
    const Vec3 eye = engine::GetPlayerOrigin(id) + engine::GetPlayerViewOfs(id);
    constexpr float lateralOffsets[] = {0.f, 12.f, -12.f};
    bool hasFallback = false;
    Vec3 fallbackAim{};
    for (float lat : lateralOffsets) {
        const Vec3 start = eye + perp * lat;
        const Vec3 end = start + wishDir * 72.f;
        if (lat == 0.f) {
            const auto tr = engine::TraceLine(start, end, id, false);
            if (IsBreakableHit(tr)) {
                outAimPos = tr.endPos;
                return true;
            }
            if (!hasFallback && tr.hitEnt >= 1 && tr.hitEnt <= kMaxPlayers) {
                const auto worldTr = engine::TraceLine(start, end, id, true);
                if (IsBreakableHit(worldTr)) {
                    fallbackAim = worldTr.endPos;
                    hasFallback = true;
                }
            }
            continue;
        }
        const auto tr = engine::TraceLine(start, end, id, true);
        if (IsBreakableHit(tr)) {
            if (VerifyOffsetBreakableLos(id, eye, tr.endPos, wishDir, false, outAimPos)) return true;
            if (!hasFallback && VerifyOffsetBreakableLos(id, eye, tr.endPos, wishDir, true, fallbackAim)) {
                hasFallback = true;
            }
        }
    }
    if (!hasFallback) {
        constexpr float pitchOffsets[] = {-20.f, 20.f};
        for (float dz : pitchOffsets) {
            const Vec3 end = eye + wishDir * 72.f + Vec3{0.f, 0.f, dz};
            const auto tr = engine::TraceLine(eye, end, id, false);
            if (IsBreakableHit(tr)) {
                outAimPos = tr.endPos;
                return true;
            }
            if (!hasFallback && tr.hitEnt >= 1 && tr.hitEnt <= kMaxPlayers) {
                const auto worldTr = engine::TraceLine(eye, end, id, true);
                if (IsBreakableHit(worldTr)) {
                    fallbackAim = worldTr.endPos;
                    hasFallback = true;
                }
            }
        }
    }
    if (hasFallback) {
        outAimPos = fallbackAim;
        return true;
    }
    return false;
}

inline bool ProbeLadderBlockingBreakable(int id, Vec3 wishDir, Vec3& outAimPos) {
    return ProbeOverheadLadderBreakable(id, outAimPos) ||
           ProbeForwardBlockingBreakable(id, wishDir, outAimPos);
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

inline bool HasLowerIdOverlappingTeammate(int id, int team, Vec3 feetPos) {
    constexpr int kDuckingFlag = 1 << 14;
    for (int other = 1; other < id && other <= kMaxPlayers; ++other) {
        if (!engine::IsPlayerAlive(other)) continue;
        if (static_cast<int>(engine::GetPlayerTeam(other)) != team) continue;
        const Vec3 o = engine::GetPlayerOrigin(other);
        if (!std::isfinite(o.x) || !std::isfinite(o.y) || !std::isfinite(o.z)) continue;
        const float halfH = (engine::GetPlayerFlags(other) & kDuckingFlag) ? (kCrouchHeight * 0.5f) : (kStandHeight * 0.5f);
        const float oFeetZ = o.z - halfH;
        const float dx = o.x - feetPos.x, dy = o.y - feetPos.y;
        if (dx * dx + dy * dy < 34.f * 34.f && std::abs(oFeetZ - feetPos.z) < 76.f) return true;
    }
    return false;
}

inline void ComputeLadderHatchYield(Vec3 pos, Vec3 start, Vec3 end, bool onLadder, float speed,
                                    Vec3& outAimPos, Vec3& outWishVelocity) {
    Vec3 ladderDir = end - start;
    ladderDir.z = 0.f;
    ladderDir = ladderDir.lengthSq() > 1e-4f ? ladderDir.normalized() : Vec3{1.f, 0.f, 0.f};
    if (onLadder && pos.z > start.z + 16.f) {
        outAimPos = {pos.x + ladderDir.x * 64.f, pos.y + ladderDir.y * 64.f, pos.z - 180.f};
        outWishVelocity = ladderDir * speed;
    } else {
        outAimPos = {pos.x - ladderDir.x * 64.f, pos.y - ladderDir.y * 64.f, pos.z + 48.f};
        outWishVelocity = ladderDir * (-speed);
    }
}

} // namespace reze::bot_brain

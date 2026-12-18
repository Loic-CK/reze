#include "bridge/plugin_internal.h"

namespace reze::plugin_bridge {

namespace {

struct PendingTrainUnblock {
    bool active = false;
    bool applyOrigin = false;
    bool applyVelocity = false;
    bool clearGroundEntity = false;
    bool tryUnstuck = false;
    reze::Vec3 origin{};
    reze::Vec3 velocity{};
};

std::array<double, reze::kMaxPlayers + 1> g_TrainBlockStart{};
std::array<double, reze::kMaxPlayers + 1> g_TrainBlockLast{};
std::array<double, reze::kMaxPlayers + 1> g_TrainRelocateLast{};
std::array<PendingTrainUnblock, reze::kMaxPlayers + 1> g_PendingTrainUnblock{};
double g_LastDiagLogTime = 0.0;

void LogTrainBlockedDiag(edict_t* pentBlocked, edict_t* pentOther, int otherIdx, bool onTrain,
                         double now, bool reloc) {
    if (!g_engfuncs.pfnAlertMessage || (now - g_LastDiagLogTime < 1.0 && now >= g_LastDiagLogTime)) {
        return;
    }
    g_LastDiagLogTime = now;
    const int trainIdx = GetEdictIndexSafe(pentBlocked);
    g_engfuncs.pfnAlertMessage(
        at_aiconsole,
        "[ReZE TrainUnblock] train=%d other=%d onTrain=%d blockDt=%.2f reloc=%d "
        "bot=(%.1f,%.1f,%.1f) trainPos=(%.1f,%.1f,%.1f) vel=(%.1f,%.1f,%.1f) avel=(%.1f,%.1f,%.1f)\n",
        trainIdx,
        otherIdx,
        onTrain ? 1 : 0,
        now - g_TrainBlockStart[otherIdx],
        reloc ? 1 : 0,
        pentOther->v.origin.x,
        pentOther->v.origin.y,
        pentOther->v.origin.z,
        pentBlocked->v.origin.x,
        pentBlocked->v.origin.y,
        pentBlocked->v.origin.z,
        pentBlocked->v.velocity.x,
        pentBlocked->v.velocity.y,
        pentBlocked->v.velocity.z,
        pentBlocked->v.avelocity.x,
        pentBlocked->v.avelocity.y,
        pentBlocked->v.avelocity.z);
}

void ComputeInwardDir(const edict_t* pentBlocked, const edict_t* pentOther, float& outInX, float& outInY) {
    const float centerX = (pentBlocked->v.absmin.x + pentBlocked->v.absmax.x) * 0.5f;
    const float centerY = (pentBlocked->v.absmin.y + pentBlocked->v.absmax.y) * 0.5f;
    float dx = centerX - pentOther->v.origin.x;
    float dy = centerY - pentOther->v.origin.y;
    float horiz = std::hypot(dx, dy);
    if (horiz < 8.0f && (pentBlocked->v.origin.x != 0.0f || pentBlocked->v.origin.y != 0.0f)) {
        dx = pentBlocked->v.origin.x - pentOther->v.origin.x;
        dy = pentBlocked->v.origin.y - pentOther->v.origin.y;
        horiz = std::hypot(dx, dy);
    }
    if (horiz >= 8.0f) {
        outInX = dx / horiz;
        outInY = dy / horiz;
    } else {
        const int idx = GetEdictIndexSafe(pentOther);
        outInX = (idx & 1) ? 1.0f : -1.0f;
        outInY = 0.0f;
    }
}

bool IsTrainPlayerCollision(const edict_t* playerK, const edict_t* pentOther, const reze::Vec3& cand, bool ducked) {
    if (!playerK || playerK->free || playerK->v.deadflag != DEAD_NO || playerK->v.health <= 0.0f ||
        playerK->v.solid == SOLID_NOT) {
        return false;
    }
    if (ShouldSemiclipPlayers(playerK, pentOther)) {
        return false;
    }
    const float halfZ = ducked ? 18.0f : 36.0f;
    const bool kDucked = (playerK->v.flags & FL_DUCKING) != 0;
    const float kHalfZ = kDucked ? 18.0f : 36.0f;
    const bool hasAbsBox =
        (playerK->v.absmax.x > playerK->v.absmin.x) && (playerK->v.absmax.y > playerK->v.absmin.y);
    const float kMinX = hasAbsBox ? playerK->v.absmin.x : (playerK->v.origin.x - 16.0f);
    const float kMaxX = hasAbsBox ? playerK->v.absmax.x : (playerK->v.origin.x + 16.0f);
    const float kMinY = hasAbsBox ? playerK->v.absmin.y : (playerK->v.origin.y - 16.0f);
    const float kMaxY = hasAbsBox ? playerK->v.absmax.y : (playerK->v.origin.y + 16.0f);
    const float kMinZ = hasAbsBox ? playerK->v.absmin.z : (playerK->v.origin.z - kHalfZ);
    const float kMaxZ = hasAbsBox ? playerK->v.absmax.z : (playerK->v.origin.z + kHalfZ);

    return (cand.x + 16.0f > kMinX && cand.x - 16.0f < kMaxX &&
            cand.y + 16.0f > kMinY && cand.y - 16.0f < kMaxY &&
            cand.z + halfZ > kMinZ && cand.z - halfZ < kMaxZ);
}

bool IsTrainCabinSpotVacant(const edict_t* pentOther, int otherIdx, bool ducked, const reze::Vec3& cand) {
    if (!g_engfuncs.pfnTraceHull) {
        return false;
    }
    TraceResult tr{};
    float pos[3] = {cand.x, cand.y, cand.z};
    const int hull = ducked ? 3 /* head_hull */ : 1 /* human_hull */;
    g_engfuncs.pfnTraceHull(pos, pos, 1 /* ignore_monsters */, hull, const_cast<edict_t*>(pentOther), &tr);
    if (tr.fStartSolid || tr.fAllSolid || !tr.fInOpen) {
        return false;
    }
    if (!gpGlobals || !g_engfuncs.pfnPEntityOfEntIndex) {
        return true;
    }
    const int maxId = std::min(gpGlobals->maxClients, reze::kMaxPlayers);
    for (int k = 1; k <= maxId; ++k) {
        if (k == otherIdx) {
            continue;
        }
        const edict_t* playerK = g_engfuncs.pfnPEntityOfEntIndex(k);
        if (IsTrainPlayerCollision(playerK, pentOther, cand, ducked)) {
            return false;
        }
    }
    return true;
}

bool IsInsideTrainHorizBounds(const edict_t* pentBlocked, float x, float y) {
    const float spanX = pentBlocked->v.absmax.x - pentBlocked->v.absmin.x;
    const float spanY = pentBlocked->v.absmax.y - pentBlocked->v.absmin.y;
    const float marginX = (spanX > 32.0f) ? 12.0f : 0.0f;
    const float marginY = (spanY > 32.0f) ? 12.0f : 0.0f;
    return x >= pentBlocked->v.absmin.x + marginX && x <= pentBlocked->v.absmax.x - marginX &&
           y >= pentBlocked->v.absmin.y + marginY && y <= pentBlocked->v.absmax.y - marginY;
}

bool HasTrainDeckBelow(const edict_t* pentBlocked, const edict_t* pentOther, bool ducked,
                       const reze::Vec3& cand, float dropDist) {
    if (!IsInsideTrainHorizBounds(pentBlocked, cand.x, cand.y) || !g_engfuncs.pfnTraceHull) {
        return false;
    }
    TraceResult tr{};
    float start[3] = {cand.x, cand.y, cand.z};
    float end[3] = {cand.x, cand.y, cand.z - dropDist};
    const int hull = ducked ? 3 /* head_hull */ : 1 /* human_hull */;
    g_engfuncs.pfnTraceHull(start, end, 1 /* ignore_monsters */, hull, const_cast<edict_t*>(pentOther), &tr);
    return !tr.fAllSolid && tr.flFraction < 1.0f && tr.pHit == pentBlocked;
}

bool IsInsideTrainCabin(const edict_t* pentBlocked, const edict_t* pentOther) {
    if (pentOther->v.absmin.z <= pentBlocked->v.absmin.z + 8.0f ||
        pentOther->v.absmax.z > pentBlocked->v.absmax.z + 8.0f ||
        !IsInsideTrainHorizBounds(pentBlocked, pentOther->v.origin.x, pentOther->v.origin.y) ||
        !g_engfuncs.pfnTraceLine) {
        return false;
    }
    TraceResult tr{};
    float start[3] = {pentOther->v.origin.x, pentOther->v.origin.y, pentOther->v.origin.z + 12.0f};
    float end[3] = {pentOther->v.origin.x, pentOther->v.origin.y, pentOther->v.origin.z - 64.0f};
    g_engfuncs.pfnTraceLine(start, end, 1 /* ignore_monsters */, const_cast<edict_t*>(pentOther), &tr);
    return !tr.fAllSolid && tr.flFraction < 1.0f && tr.pHit == pentBlocked;
}

bool FindOnTrainInteriorSpot(const edict_t* pentBlocked, const edict_t* pentOther, int otherIdx, bool ducked,
                             float inX, float inY, reze::Vec3& outOrigin) {
    static constexpr float kDiag = 0.70710678f;
    const float perpX = -inY;
    const float perpY = inX;
    const float d1x = (inX - inY) * kDiag;
    const float d1y = (inX + inY) * kDiag;
    const float d2x = (inX + inY) * kDiag;
    const float d2y = (inY - inX) * kDiag;
    const float dirs[5][2] = {
        {inX, inY},
        {d1x, d1y},
        {d2x, d2y},
        {perpX, perpY},
        {-perpX, -perpY},
    };

    // Prefer pure horizontal inward nudges so FL_ONGROUND and deck contact stay intact.
    static constexpr float kHorizDists[] = {12.0f, 20.0f, 32.0f, 6.0f};
    for (float d : kHorizDists) {
        for (const auto& dir : dirs) {
            const reze::Vec3 cand{
                pentOther->v.origin.x + dir[0] * d,
                pentOther->v.origin.y + dir[1] * d,
                pentOther->v.origin.z,
            };
            if (IsTrainCabinSpotVacant(pentOther, otherIdx, ducked, cand) &&
                HasTrainDeckBelow(pentBlocked, pentOther, ducked, cand, 28.0f)) {
                outOrigin = cand;
                return true;
            }
        }
    }

    // Fallback: gentle step-up + inward nudge for sloped ramps/thresholds while staying on deck.
    static constexpr float kStepZ[] = {4.0f, 8.0f};
    static constexpr float kStepDists[] = {12.0f, 24.0f, 0.0f};
    for (float dz : kStepZ) {
        for (float d : kStepDists) {
            for (int i = 0; i < 3; ++i) {
                const reze::Vec3 cand{
                    pentOther->v.origin.x + dirs[i][0] * d,
                    pentOther->v.origin.y + dirs[i][1] * d,
                    pentOther->v.origin.z + dz,
                };
                if (IsTrainCabinSpotVacant(pentOther, otherIdx, ducked, cand) &&
                    HasTrainDeckBelow(pentBlocked, pentOther, ducked, cand, 28.0f + dz)) {
                    outOrigin = cand;
                    return true;
                }
            }
        }
    }
    return false;
}

bool FindExternalPushSpot(const edict_t* pentOther, int otherIdx, bool ducked, float pushX, float pushY,
                          float vx, float vy, float vLen, reze::Vec3& outOrigin) {
    const float sign = (otherIdx & 1) ? 1.0f : -1.0f;
    const float perpX = (vLen >= 1.0f) ? (-(vy / vLen) * sign) : (-pushY * sign);
    const float perpY = (vLen >= 1.0f) ? ((vx / vLen) * sign) : (pushX * sign);
    static constexpr float kDiag = 0.70710678f;
    const float d1x = (pushX - pushY) * kDiag;
    const float d1y = (pushX + pushY) * kDiag;
    const float d2x = (pushX + pushY) * kDiag;
    const float d2y = (pushY - pushX) * kDiag;
    const float dirs[8][2] = {
        {perpX, perpY}, {-perpX, -perpY}, {pushX, pushY}, {-pushX, -pushY},
        {d1x, d1y}, {d2x, d2y}, {-d1x, -d1y}, {-d2x, -d2y},
    };
    static constexpr float kDists[] = {24.0f, 48.0f, 80.0f, 128.0f, 192.0f, 256.0f};
    static constexpr float kZOffsets[] = {0.0f, 18.0f, 36.0f};
    for (float dz : kZOffsets) {
        for (float d : kDists) {
            for (const auto& dir : dirs) {
                const reze::Vec3 cand{
                    pentOther->v.origin.x + dir[0] * d,
                    pentOther->v.origin.y + dir[1] * d,
                    pentOther->v.origin.z + dz,
                };
                if (reze::engine::IsHullVacant(cand, ducked, otherIdx)) {
                    outOrigin = cand;
                    return true;
                }
            }
        }
    }
    return false;
}

} // namespace

void ResetTrainUnblockState() {
    g_TrainBlockStart.fill(0.0);
    g_TrainBlockLast.fill(0.0);
    g_TrainRelocateLast.fill(0.0);
    g_PendingTrainUnblock.fill({});
    g_LastDiagLogTime = 0.0;
}

void ClearTrainUnblockPlayer(int id) {
    if (id < 1 || id > reze::kMaxPlayers) {
        return;
    }
    g_TrainBlockStart[id] = 0.0;
    g_TrainBlockLast[id] = 0.0;
    g_TrainRelocateLast[id] = 0.0;
    g_PendingTrainUnblock[id] = {};
}

void FlushPendingTrainUnblocks() {
    if (!gpGlobals || !g_engfuncs.pfnPEntityOfEntIndex) {
        return;
    }
    const int maxId = std::min(gpGlobals->maxClients, reze::kMaxPlayers);
    for (int id = 1; id <= maxId; ++id) {
        const PendingTrainUnblock entry = g_PendingTrainUnblock[id];
        if (!entry.active) {
            continue;
        }
        g_PendingTrainUnblock[id] = {};

        edict_t* pent = g_engfuncs.pfnPEntityOfEntIndex(id);
        if (!pent || pent->free || pent->v.deadflag != DEAD_NO || pent->v.health <= 0.0f) {
            continue;
        }
        if (entry.clearGroundEntity) {
            pent->v.groundentity = nullptr;
            pent->v.flags &= ~FL_ONGROUND;
        }
        if (entry.applyOrigin && g_engfuncs.pfnSetOrigin) {
            g_engfuncs.pfnSetOrigin(pent, Vector(entry.origin.x, entry.origin.y, entry.origin.z));
        } else if (entry.tryUnstuck) {
            reze::engine::TryUnstuckPlayer(id);
        }
        if (entry.applyVelocity) {
            pent->v.velocity.x = entry.velocity.x;
            pent->v.velocity.y = entry.velocity.y;
        }
    }
}

bool HandleTrainBlocked(edict_t* pentBlocked, edict_t* pentOther) {
    if (!pentBlocked || !pentOther || pentBlocked->free || pentOther->free || !gpGlobals) {
        return false;
    }
    if (pentBlocked->v.classname == 0 || pentBlocked->v.dmg > 0.0f) {
        return false;
    }
    const char* cls = STRING(pentBlocked->v.classname);
    if (!cls || (std::strcmp(cls, "func_tracktrain") != 0 && std::strcmp(cls, "func_train") != 0)) {
        return false;
    }

    const int maxId = std::min(gpGlobals->maxClients, reze::kMaxPlayers);
    const int otherIdx = GetEdictIndexSafe(pentOther);
    if (otherIdx < 1 || otherIdx > maxId) {
        return false;
    }
    if (pentOther->v.deadflag != DEAD_NO || pentOther->v.health <= 0.0f) {
        return false;
    }

    if (g_PendingTrainUnblock[otherIdx].active && g_PendingTrainUnblock[otherIdx].applyOrigin) {
        return true;
    }

    const double now = static_cast<double>(gpGlobals->time);
    if (now - g_TrainBlockLast[otherIdx] > 0.35) {
        g_TrainBlockStart[otherIdx] = now;
    }
    g_TrainBlockLast[otherIdx] = now;

    const bool ducked = (pentOther->v.flags & FL_DUCKING) != 0;
    const bool onTrain = (pentOther->v.flags & FL_ONGROUND) != 0 && pentOther->v.groundentity == pentBlocked;
    const bool nearTrainBox =
        pentOther->v.absmax.x >= pentBlocked->v.absmin.x - 32.0f &&
        pentOther->v.absmin.x <= pentBlocked->v.absmax.x + 32.0f &&
        pentOther->v.absmax.y >= pentBlocked->v.absmin.y - 32.0f &&
        pentOther->v.absmin.y <= pentBlocked->v.absmax.y + 32.0f &&
        pentOther->v.absmax.z >= pentBlocked->v.absmin.z - 32.0f &&
        pentOther->v.absmin.z <= pentBlocked->v.absmax.z + 32.0f;

    if (onTrain && !nearTrainBox) {
        pentOther->v.groundentity = nullptr;
        pentOther->v.flags &= ~FL_ONGROUND;
        PendingTrainUnblock pending{};
        pending.active = true;
        pending.clearGroundEntity = true;
        pending.tryUnstuck = true;
        g_PendingTrainUnblock[otherIdx] = pending;
        LogTrainBlockedDiag(pentBlocked, pentOther, otherIdx, true, now, true);
        return true;
    }

    const bool inCabin = onTrain || IsInsideTrainCabin(pentBlocked, pentOther);
    if (inCabin) {
        float inX = 0.0f;
        float inY = 0.0f;
        ComputeInwardDir(pentBlocked, pentOther, inX, inY);

        PendingTrainUnblock pending{};
        const float vDot = pentOther->v.velocity.x * inX + pentOther->v.velocity.y * inY;
        if (vDot < 0.0f) {
            pentOther->v.velocity.x -= vDot * inX;
            pentOther->v.velocity.y -= vDot * inY;
            pending.active = true;
            pending.applyVelocity = true;
            pending.velocity.x = pentOther->v.velocity.x;
            pending.velocity.y = pentOther->v.velocity.y;
        }

        if (now - g_TrainBlockStart[otherIdx] < 0.04) {
            if (pending.active) {
                g_PendingTrainUnblock[otherIdx] = pending;
            }
            LogTrainBlockedDiag(pentBlocked, pentOther, otherIdx, onTrain, now, false);
            return true;
        }
        bool reloc = false;
        if (now - g_TrainRelocateLast[otherIdx] >= 0.10) {
            reze::Vec3 cand{};
            if (FindOnTrainInteriorSpot(pentBlocked, pentOther, otherIdx, ducked, inX, inY, cand)) {
                pending.active = true;
                pending.applyOrigin = true;
                pending.origin = cand;
                g_TrainRelocateLast[otherIdx] = now;
                reloc = true;
            } else if (now - g_TrainBlockStart[otherIdx] >= 0.35 && now - g_TrainRelocateLast[otherIdx] >= 0.25) {
                pending.active = true;
                pending.tryUnstuck = true;
                g_TrainRelocateLast[otherIdx] = now;
            }
        }
        if (pending.active) {
            g_PendingTrainUnblock[otherIdx] = pending;
        }
        LogTrainBlockedDiag(pentBlocked, pentOther, otherIdx, onTrain, now, reloc);
        return true;
    }

    if (now - g_TrainBlockStart[otherIdx] < 0.05) {
        LogTrainBlockedDiag(pentBlocked, pentOther, otherIdx, false, now, false);
        return false;
    }

    const float vx = pentBlocked->v.velocity.x;
    const float vy = pentBlocked->v.velocity.y;
    const float vLen = std::hypot(vx, vy);
    const float dx = pentOther->v.origin.x - pentBlocked->v.origin.x;
    const float dy = pentOther->v.origin.y - pentBlocked->v.origin.y;
    const float horiz = std::hypot(dx, dy);
    float pushX = 0.0f;
    float pushY = 0.0f;
    if (horiz >= 8.0f) {
        pushX = dx / horiz;
        pushY = dy / horiz;
    } else {
        const float sign = (otherIdx & 1) ? 1.0f : -1.0f;
        if (vLen >= 1.0f) {
            pushX = -(vy / vLen) * sign;
            pushY = (vx / vLen) * sign;
        } else {
            pushX = sign;
        }
    }

    PendingTrainUnblock pending{};
    pending.active = true;
    pending.applyVelocity = true;
    pending.velocity.x = pushX * 260.0f;
    pending.velocity.y = pushY * 260.0f;
    pentOther->v.velocity.x = pending.velocity.x;
    pentOther->v.velocity.y = pending.velocity.y;

    if (now - g_TrainBlockStart[otherIdx] >= 0.15 && now - g_TrainRelocateLast[otherIdx] >= 0.15) {
        reze::Vec3 cand{};
        if (FindExternalPushSpot(pentOther, otherIdx, ducked, pushX, pushY, vx, vy, vLen, cand)) {
            // Deferred to MM_StartFrame because SV_PushMove/SV_PushRotate
            // restores moved_from[i] origins immediately after pfnBlocked.
            pending.applyOrigin = true;
            pending.clearGroundEntity = true;
            pending.origin = cand;
            g_TrainRelocateLast[otherIdx] = now;
        } else if (now - g_TrainBlockStart[otherIdx] >= 0.25) {
            pending.tryUnstuck = true;
            g_TrainRelocateLast[otherIdx] = now;
        }
    }

    g_PendingTrainUnblock[otherIdx] = pending;
    LogTrainBlockedDiag(pentBlocked, pentOther, otherIdx, false, now, pending.applyOrigin);
    return true;
}

} // namespace reze::plugin_bridge

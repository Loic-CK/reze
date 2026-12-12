#include "bridge/plugin_internal.h"

namespace reze::plugin_bridge {

namespace {

struct PendingTrainUnblock {
    bool active = false;
    bool applyOrigin = false;
    bool applyVelocity = false;
    bool clearOnGround = false;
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

bool FindOnTrainLiftSpot(const edict_t* pentBlocked, const edict_t* pentOther, int otherIdx, bool ducked,
                         reze::Vec3& outOrigin) {
    const float dx = pentBlocked->v.origin.x - pentOther->v.origin.x;
    const float dy = pentBlocked->v.origin.y - pentOther->v.origin.y;
    const float horiz = std::hypot(dx, dy);
    const float inX = (horiz >= 8.0f) ? (dx / horiz) : 0.0f;
    const float inY = (horiz >= 8.0f) ? (dy / horiz) : 0.0f;

    const float offsets[6][3] = {
        {0.0f, 0.0f, 4.0f},
        {0.0f, 0.0f, 8.0f},
        {inX * 12.0f, inY * 12.0f, 4.0f},
        {inX * 24.0f, inY * 24.0f, 4.0f},
        {0.0f, 0.0f, -2.0f},
        {inX * 12.0f, inY * 12.0f, 0.0f},
    };
    for (const auto& off : offsets) {
        const reze::Vec3 cand{
            pentOther->v.origin.x + off[0],
            pentOther->v.origin.y + off[1],
            pentOther->v.origin.z + off[2],
        };
        if (reze::engine::IsHullVacant(cand, ducked, otherIdx)) {
            outOrigin = cand;
            return true;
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
            if (entry.clearOnGround) {
                pent->v.flags &= ~FL_ONGROUND;
            }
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

    if (onTrain) {
        if (now - g_TrainBlockStart[otherIdx] < 0.04) {
            LogTrainBlockedDiag(pentBlocked, pentOther, otherIdx, true, now, false);
            return true;
        }
        bool reloc = false;
        if (now - g_TrainRelocateLast[otherIdx] >= 0.12) {
            reze::Vec3 cand{};
            if (FindOnTrainLiftSpot(pentBlocked, pentOther, otherIdx, ducked, cand)) {
                PendingTrainUnblock pending{};
                pending.active = true;
                pending.applyOrigin = true;
                pending.applyVelocity = false;
                pending.clearOnGround = (cand.z > pentOther->v.origin.z + 1.0f);
                pending.origin = cand;
                g_PendingTrainUnblock[otherIdx] = pending;
                g_TrainRelocateLast[otherIdx] = now;
                reloc = true;
            } else if (now - g_TrainBlockStart[otherIdx] >= 0.25 && now - g_TrainRelocateLast[otherIdx] >= 0.20) {
                PendingTrainUnblock pending{};
                pending.active = true;
                pending.clearGroundEntity = true;
                pending.tryUnstuck = false;
                g_PendingTrainUnblock[otherIdx] = pending;
                g_TrainRelocateLast[otherIdx] = now;
            }
        }
        LogTrainBlockedDiag(pentBlocked, pentOther, otherIdx, true, now, reloc);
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

#pragma once

#include "nav_types.h"
#include <algorithm>
#include <cmath>
#include <limits>
#include <string>

namespace reze::bot_brain {

// Shared cold-path I/O for navigation assets in trusted directories.
namespace nav_file {
bool Save(const std::string& path, const std::vector<uint8_t>& bytes, std::string* err);
bool Load(const std::string& path, size_t cap, std::vector<uint8_t>& bytes, std::string* err);
} // namespace nav_file

bool SerializeNavMesh(const NavMeshData& nav, std::vector<uint8_t>& out, std::string* err = nullptr);
bool DeserializeNavMesh(const uint8_t* data, size_t size, NavMeshData& out, std::string* err = nullptr);
// Blocking, cold-path operations. Paths must come from the trusted map loader.
bool SaveNavMeshFile(const std::string& path, const NavMeshData& nav, std::string* err = nullptr);
bool LoadNavMeshFile(const std::string& path, NavMeshData& out, std::string* err = nullptr);
void BuildSpatialGrid(NavMeshData& nav);
uint32_t ComputeNavHash(const NavMeshData& nav);
float PolyHeightAt(const NavMeshData& nav, const NavPoly& poly, Vec3 point);
// Accept floors up to one step above the query, or maxZDelta below it.
uint16_t LocatePoly(const NavMeshData& nav, const Vec3& pos, float maxZDelta = 96);
uint16_t LocateNearestRecoverPoly(const NavMeshData& nav, const uint16_t* polyFlags,
                                  const Vec3& pos, float maxHoriz = 128.f,
                                  float maxBelow = 96.f, float maxAbove = 64.f);
bool GetSharedPortal(const NavMeshData& nav, uint16_t polyA, uint16_t polyB,
                     Vec3& outLeft, Vec3& outRight, float& outWidth);
bool IsPointInPoly2D(const NavMeshData& nav, uint16_t polyIdx, float x, float y, float eps = 0.05f);

inline float CorridorPathDist(const NavMeshData& nav, const uint16_t* corridor, size_t len,
                              Vec3 pos, uint16_t goalPoly, Vec3 goalPos) {
    if (!len || goalPoly >= nav.polyCount || corridor[len - 1] != goalPoly)
        return std::numeric_limits<float>::infinity();
    float sum = 0.f;
    Vec3 cur = pos;
    for (size_t i = 1; i < len; ++i) {
        if (corridor[i] >= nav.polyCount) return std::numeric_limits<float>::infinity();
        const Vec3 next = nav.polys[corridor[i]].center;
        sum += (next - cur).length2D();
        cur = next;
    }
    return sum + (goalPos - cur).length2D();
}

inline bool ApproachingPendingBridge(const NavMeshData& nav, const uint16_t* polyFlags, uint16_t curPoly,
                                     const uint16_t* corridor, size_t len, Vec3 pos, Vec3 wishVel,
                                     Vec3 vel = {}) {
    if (curPoly >= nav.polyCount || (polyFlags[curPoly] & PendingBridge) != 0) return false;
    auto checkPoly = [&](uint16_t prevPoly, uint16_t pb, bool onCorridor) -> bool {
        if (pb >= nav.polyCount || (polyFlags[pb] & PendingBridge) == 0) return false;
        Vec3 targetPoint = nav.polys[pb].center;
        float dist = (pos - targetPoint).length2D();
        if (prevPoly < nav.polyCount) {
            Vec3 left{}, right{}; float width = 0.f;
            if (GetSharedPortal(nav, prevPoly, pb, left, right, width)) {
                Vec3 edge = right - left; edge.z = 0.f;
                const float t = std::clamp((pos - left).dot(edge) / std::max(edge.lengthSq(), 1e-8f), 0.f, 1.f);
                targetPoint = left + edge * t;
                dist = (pos - targetPoint).length2D();
            }
        }
        Vec3 toPortal = targetPoint - pos; toPortal.z = 0.f;
        Vec3 toCenter = nav.polys[pb].center - pos; toCenter.z = 0.f;
        const Vec3 dirP = toPortal.lengthSq() > 1e-4f ? toPortal.normalized()
                        : (toCenter.lengthSq() > 1e-4f ? toCenter.normalized() : Vec3{});
        const float speedToward = std::max(0.f, vel.x * dirP.x + vel.y * dirP.y);
        const bool toward = (wishVel.x * toPortal.x + wishVel.y * toPortal.y > 0.f) ||
                            (wishVel.x * toCenter.x + wishVel.y * toCenter.y > 0.f) ||
                            speedToward > 20.f;
        const float stopDist = onCorridor
            ? (kPlayerRadius * 3.f + std::min(40.f, speedToward * 0.18f))
            : (kPlayerRadius * 2.f + std::min(24.f, speedToward * 0.15f));
        return toward && dist <= stopDist;
    };
    for (size_t i = 1; i < len && i <= 5; ++i) {
        const uint16_t pb = corridor[i];
        if (pb >= nav.polyCount) break;
        if ((polyFlags[pb] & PendingBridge) != 0) return checkPoly(corridor[i - 1], pb, true);
    }
    const auto& cur = nav.polys[curPoly];
    for (int e = 0; e < cur.vertCount; ++e) {
        if (checkPoly(curPoly, cur.neighbors[e], false)) return true;
    }
    return false;
}

inline Vec3 StopBrakeWish(Vec3 vel, float speed) {
    const Vec3 v2{vel.x, vel.y, 0.f};
    return v2.lengthSq() > 3600.f ? v2.normalized() * (-speed) : Vec3{};
}

inline Vec3 SelectHoldWish(bool holdingForShot, bool yieldingForTrigger,
                           Vec3 yieldWish, Vec3 vel, float speed) {
    return (!holdingForShot && yieldingForTrigger) ? yieldWish : StopBrakeWish(vel, speed);
}

inline float StuckProgressThreshold(float wishSpeed2D, bool crouching, float currentStuckSec, bool lowPassage) {
    const float moveScale = crouching ? 0.333f : 1.f;
    const float base = std::clamp(wishSpeed2D * moveScale * 0.2f, 12.f, 32.f);
    return currentStuckSec >= 0.4f ? std::max(base, lowPassage ? 32.f : 48.f) : base;
}

inline bool ShouldUseRetreatDetour(const NavMeshData& nav, const uint16_t* polyFlags,
                                   uint16_t curPoly, uint16_t flowNext, uint16_t goalPoly) {
    if (!polyFlags || curPoly >= nav.polyCount || goalPoly >= nav.polyCount ||
        goalPoly == curPoly || flowNext == goalPoly) {
        return false;
    }
    if (flowNext < nav.polyCount &&
        (polyFlags[flowNext] & (LethalHazard | BlockedDoor | BlockedBreakable)) == 0) {
        return false;
    }
    const auto& cur = nav.polys[curPoly];
    for (int e = 0; e < cur.vertCount; ++e) {
        if (cur.neighbors[e] == goalPoly) return true;
    }
    return false;
}

inline bool ShouldHoldForUseTrigger(bool use, float dist, float stuckSec) {
    return use && dist <= 66.f && stuckSec < 0.8f;
}

inline Vec3 UseTriggerStandoffWish(Vec3 pos, Vec3 objPos, Vec3 vel, float dist, float speed) {
    (void)dist;
    Vec3 away = pos - objPos;
    away.z = 0.f;
    const float d2 = away.lengthSq();
    if (d2 < 58.f * 58.f && d2 > 1e-4f) return away.normalized() * (speed * 0.6f);
    return StopBrakeWish(vel, speed);
}

inline bool ShouldHoldAfterUseTrigger(bool completedUse, bool validPos, bool traversalActive, bool laserNone) {
    return !traversalActive && laserNone && completedUse && validPos;
}

inline bool IsFlowAdvancingToTarget(size_t corridorLen, bool isMapGoal, bool isChase,
                                    float curFlow, float tailFlow, float goalFlow) {
    if (corridorLen <= 16 || !std::isfinite(curFlow) || !std::isfinite(tailFlow) || !std::isfinite(goalFlow))
        return false;
    if (!(tailFlow < curFlow) || !(goalFlow <= tailFlow)) return false;
    return isMapGoal || (isChase && goalFlow <= tailFlow - 256.f);
}

inline bool CanStartOffMeshLink(OffMeshType type, uint16_t supportPoly, bool onLadder, bool inAir,
                                bool inWater, bool endPendingBridge = false) {
    return type == OffMeshType::Ladder
        ? (supportPoly != kInvalidPoly || onLadder)
        : (supportPoly != kInvalidPoly && (!inAir || inWater) && !endPendingBridge);
}

inline bool ShouldApplyStuckRecovery(float stuckSec, Vec3 vel, Vec3 wishVel) {
    if (stuckSec < 0.4f) return false;
    if (stuckSec >= 1.2f) return true;
    const float wishLen = wishVel.length2D();
    if (wishLen <= 10.f) return true;
    return (vel.x * wishVel.x + vel.y * wishVel.y) / wishLen < 80.f;
}

inline bool HasDropoffBorder(const NavMeshData& nav, uint16_t polyRef) {
    if (polyRef >= nav.polyCount) return false;
    const auto& p = nav.polys[polyRef];
    auto hasDirect = [](const NavPoly& poly) {
        for (int e = 0; e < poly.vertCount; ++e)
            if (poly.neighbors[e] == kBorderDropoff) return true;
        return false;
    };
    if (hasDirect(p)) return true;
    for (int e = 0; e < p.vertCount; ++e) {
        const uint16_t nb = p.neighbors[e];
        if (nb < nav.polyCount && hasDirect(nav.polys[nb]) &&
            (nav.polys[nb].center - p.center).length2D() <= 40.f)
            return true;
    }
    return false;
}

inline void ApplyStuckJumpCrouch(bool inWater, bool inAir, bool& jump, bool& crouch, bool nearDropoff = false) {
    if (inWater) return;
    if (!inAir && !nearDropoff) jump = true;
    crouch = true;
}

struct StuckAnchor {
    Vec3 pos{};
    double time = -1.0;
    float bestFlow = std::numeric_limits<float>::infinity();
    double flowTime = -1.0;
};

inline void ResetStuckAnchor(StuckAnchor& a) {
    a.pos = {};
    a.time = -1.0;
    a.bestFlow = std::numeric_limits<float>::infinity();
    a.flowTime = -1.0;
}

inline void UpdateStuckProgress(Vec3 pos, double now, float progressThresh, bool resetProgress,
                                bool resetAnchor, bool allowAnchorEscalate, Vec3& progressPos,
                                double& progressTime, float& stuckSec, StuckAnchor& anchor,
                                float flowDist = std::numeric_limits<float>::infinity(),
                                bool allowFlowEscalate = false) {
    if (resetProgress) {
        progressTime = -1.0;
        stuckSec = 0.f;
        if (resetAnchor) ResetStuckAnchor(anchor);
        return;
    }
    if (progressTime < 0.0 || (pos - progressPos).length2D() >= progressThresh) {
        progressPos = pos;
        progressTime = now;
        stuckSec = 0.f;
    } else {
        stuckSec = static_cast<float>(now - progressTime);
    }
    if (anchor.time < 0.0 || (pos - anchor.pos).length2D() >= 96.f || std::abs(pos.z - anchor.pos.z) >= 64.f) {
        anchor.pos = pos;
        anchor.time = now;
    } else if (allowAnchorEscalate && stuckSec >= 0.4f && (now - anchor.time) >= 4.5) {
        stuckSec = std::max(stuckSec, 4.f);
    }
    if (!allowFlowEscalate || !std::isfinite(flowDist)) {
        anchor.bestFlow = std::numeric_limits<float>::infinity();
        anchor.flowTime = -1.0;
    } else if (!std::isfinite(anchor.bestFlow) || flowDist <= anchor.bestFlow - 64.f) {
        anchor.bestFlow = flowDist;
        anchor.flowTime = now;
    } else if (allowAnchorEscalate && stuckSec >= 0.4f && anchor.flowTime >= 0.0 && (now - anchor.flowTime) >= 12.0) {
        stuckSec = std::max(stuckSec, 4.f);
    }
}

inline bool ShouldPreserveRecoveryHeading(const NavMeshData& nav, uint16_t polyRef,
                                          float stuckSec, float wishSpeed2D) {
    if (stuckSec >= 1.2f || wishSpeed2D <= 10.f) return false;
    if (polyRef >= nav.polyCount) return true;
    return (nav.polys[polyRef].flags & BeamEdge) ||
           nav.polys[polyRef].area == uint8_t(PolyArea::Beam);
}

inline bool ShouldTryWarp(float stuckSec, bool offMesh, bool inAir, bool inWater, Vec3 vel) {
    if (stuckSec >= 4.f) return true;
    return stuckSec >= 1.f && offMesh && inAir && !inWater &&
           vel.length2D() < 10.f && std::abs(vel.z) < 20.f;
}

inline bool ShouldSuppressTraversalStuckRecovery(bool traversalActive, bool inFlight,
                                                 float traversalTotalTimeSec) {
    return traversalActive && (traversalTotalTimeSec < 1.2f || inFlight);
}

inline bool ShouldReleaseCrouchForUpwardJump(bool traversalActive, OffMeshType type,
                                             bool inAir, float startZ, float endZ) {
    return traversalActive && !inAir && type != OffMeshType::Ladder &&
           endZ > startZ + 32.f;
}

inline constexpr bool IsLinkOnCooldown(uint16_t linkId, uint16_t failedLinkId,
                                       double now, double failedUntil) {
    return linkId != kInvalidLink && linkId == failedLinkId && now < failedUntil;
}

} // namespace reze::bot_brain

#pragma once

#include "nav_types.h"

#include <cmath>
#include <limits>

namespace reze::bot_brain {

inline constexpr int kMaxSmartObjects = 64, kMaxSmartObjectSlots = 8, kMaxSmartZones = 16;
inline constexpr int kMaxActions = 6, kMaxConsiderations = 6;

enum ActivityTag : uint16_t {
    PressTrigger = 1u << 0, ShootBarrier = 1u << 1, DefendChoke = 1u << 2,
    BoardVehicle = 1u << 3, RetreatFlow = 1u << 4, ChaseOrFlank = 1u << 5
};
enum RoleMask : uint16_t {
    Human = 1u << 0, Zombie = 1u << 1, Vanguard = 1u << 2, Defender = 1u << 3
};
enum class SlotState : uint8_t { Free, Claimed, Occupied };
enum SmartObjectFlags : uint16_t {
    Active = 1u << 0, Locked = 1u << 1, Completed = 1u << 2, RequiresUse = 1u << 3,
    RequiresShoot = 1u << 4, RequiresTouch = 1u << 5, VehicleBoardingOpen = 1u << 6
};
enum class CurveType : uint8_t { Linear, Polynomial, Logistic, Logit };
enum class BotActionId : uint8_t {
    RetreatFlow, PressTrigger, ShootBarrier, DefendChoke, BoardVehicle, ChaseOrFlank
};

struct SmartObject {
    int32_t entityId = -1, bspIndex = -1;
    int16_t vehicleIdx = -1;
    Vec3 pos{}, boundsMin{}, boundsMax{};
    Vec3 sweepOrigin{};
    float sweepClearRadius = 0.f;
    float triggerDelaySec = 0, holdRemainingSec = 0, health = 0, maxHealth = 0;
    uint16_t linkedPoly = kInvalidPoly, causalTargetPoly = kInvalidPoly;
    uint16_t activityTag = 0, requiredRoleMask = 0, flags = 0;
    uint8_t maxSlots = 1, claimedMask = 0, occupiedMask = 0;
    int8_t slotOwner[kMaxSmartObjectSlots]{-1,-1,-1,-1,-1,-1,-1,-1};
    float slotScore[kMaxSmartObjectSlots]{};
    Vec3 slotPos[kMaxSmartObjectSlots]{};
    uint16_t slotPoly[kMaxSmartObjectSlots]{kInvalidPoly,kInvalidPoly,kInvalidPoly,kInvalidPoly,
                                            kInvalidPoly,kInvalidPoly,kInvalidPoly,kInvalidPoly};
    char targetname[64]{};
};

Vec3 RadialSlotPosition(const NavMeshData& nav, uint16_t anchor, int slot, int count);

struct SmartZone {
    int8_t primaryObjectIdx = -1, defendObjectIdx = -1;
    float syncTimeRemainingSec = 0, openDurationSec = 0, doorWaitGraceSec = 0, flowMin = 0, flowMax = 0;
    uint16_t doorPoly = kInvalidPoly;
    static constexpr int kMaxZonePolys = 16;
    uint16_t blockedPolys[kMaxZonePolys]{};
    uint8_t blockedPolyCount = 0;
    uint8_t rearmCount = 0;
    bool active = false, released = false, doorTriggered = false;
};

struct SmartObjectRegistry {
    std::array<SmartObject, kMaxSmartObjects> objects{};
    std::array<SmartZone, kMaxSmartZones> zones{};
    uint8_t objectCount = 0, zoneCount = 0;
};

struct NavInfluenceSoA {
    std::array<float, kMaxPolys> zombieThreat{}, allyDensity{}, chokeIndex{}, lineOfFire{};
    std::array<float, kMaxPolys> holdAffinity{}, holdDesirability{};
    std::array<uint16_t, kMaxPolys> queue{};
    std::array<float, kMaxPolys> dist{};
    std::array<uint32_t, kMaxPolys> visitGen{};
    uint32_t gen = 0;
};

struct IausProfile {
    float retreatBias = 1.f, defendBias = 1.f, triggerBias = 1.f, barrierBias = 1.f;
    float vehicleBias = 1.f, commitBonus = 1.15f, congestionWeight = 1.f;
    float bailoutMarginSec = .6f, cooldownExponent = 5.f, triggerRadius = 2000.f;
    float steerDangerHorizon = 1.5f, laserHorizonSec = 1.5f;
    float stuckDecayPerSec = 40.f, combatSprintSuppress = 0.f;
};

struct ResponseCurve {
    CurveType type = CurveType::Linear;
    float m = 1, k = 1, c = 0, b = 0;
};

struct BotDecisionState {
    BotActionId activeAction = BotActionId::RetreatFlow;
    int8_t assignedObjectIdx = -1, assignedSlot = -1;
    static constexpr int kMaxIgnoredObjects = 4;
    int8_t ignoredObjectIdx[kMaxIgnoredObjects]{-1, -1, -1, -1};
    float ignoredObjectTimerSec[kMaxIgnoredObjects]{};
    float objectBestDist = std::numeric_limits<float>::infinity();
    float objectStallSec = 0.f;
    float commitTimerSec = 0, actionScore = 0;
    float cooldown[kMaxActions]{};
    uint16_t goalPoly = kInvalidPoly;
    Vec3 goalPos{};
    BotActionId runnerUpAction = BotActionId::RetreatFlow;
    float runnerUpScore = 0;
    uint8_t zeroConsId = 0;
    bool hysteresisActive = false;
};

struct BotTacticalContext {
    int id = -1;
    bool isZombie = false;
    bool isFrozen = false;
    Vec3 pos{}, vel{};
    uint16_t polyRef = kInvalidPoly;
    float healthFrac = 1, flowDist = 0, nearestZombieFlowDelta = 10000, nearestLaserThreat = 0;
};

inline float FiniteOrZero(float x) { return std::isfinite(x) ? x : 0.f; }
inline bool FinitePosition(Vec3 p) {
    return std::isfinite(p.x) && std::isfinite(p.y) && std::isfinite(p.z);
}

} // namespace reze::bot_brain

#pragma once

#include "../engine_api.h"

#include <algorithm>
#include <array>
#include <cmath>
#include <cstdint>
#include <string>
#include <vector>

namespace reze::bots::bot_engine_internal {

constexpr float kPi = 3.14159265358979323846f;
constexpr float kDeg2Rad = kPi / 180.0f;
constexpr float kRad2Deg = 180.0f / kPi;

constexpr double kBotStepSec = 1.0 / 60.0;
constexpr double kSteerIntervalSec = 0.085;
constexpr double kBypassHoldSec = 0.60;
constexpr double kWeaponSwitchDebounceSec = 0.25;
constexpr double kCrouchKbHoldSec = 0.45;
constexpr double kStuckWindowSec = 1.20;
constexpr double kUnstuckCooldownSec = 2.50;
constexpr double kCommandTtlSec = 1.50;
constexpr double kLastVisibleTtlSec = 0.75;
constexpr double kJumpCooldownSec = 0.85;
constexpr float kMoveInputMag = 400.0f;

constexpr uint16_t kInAttack = 1u << 0;
constexpr uint16_t kInJump = 1u << 1;
constexpr uint16_t kInDuck = 1u << 2;
constexpr uint16_t kInForward = 1u << 3;
constexpr uint16_t kInBack = 1u << 4;
constexpr uint16_t kInUse = 1u << 5;
constexpr uint16_t kInMoveLeft = 1u << 9;
constexpr uint16_t kInMoveRight = 1u << 10;
constexpr uint16_t kInAttack2 = 1u << 11;
constexpr uint16_t kInReload = 1u << 13;

constexpr int kFlOnGround = 1 << 9;
constexpr int kFlFrozen = 1 << 12;
constexpr int kFlDucking = 1 << 14;
constexpr int kMoveTypeFly = 5;

constexpr int kCswP228 = 1;
constexpr int kCswHeGrenade = 4;
constexpr int kCswSmokeGrenade = 9;
constexpr int kCswFlashbang = 25;
constexpr int kCswKnife = 29;

struct BotSlot {
    bool managed = false;
    BotProfileConfig profile{};
    BotCommand cmd{};
    BotState state{};

    double accumSec = 0.0;
    double lastTickTime = 0.0;
    double commandAt = -10.0;
    Vec3 rideOffset{};
    bool hasRideOffset = false;

    Vec3 curAngles{};
    Vec3 angleVel{};
    Vec3 lastTargetDir{1.0f, 0.0f, 0.0f};
    int lastTargetEnt = 0;
    double targetAcquiredAt = 0.0;
    Vec3 lastVisiblePoint{};
    double lastVisibleAt = -10.0;
    bool targetVisible = false;
    float targetDistance = 0.0f;

    Vec3 steerDir{1.0f, 0.0f, 0.0f};
    double nextSteerTime = 0.0;
    int bypassSign = 1;
    double bypassUntil = 0.0;
    bool autoVentCrouch = false;
    bool stepJumpNeeded = false;
    bool vaultHighBarrier = false;
    bool vaultAirborne = false;
    double vaultUntil = 0.0;

    double lastWeaponSwitchTime = -10.0;
    double jumpPressUntil = 0.0;
    double nextJumpAt = 0.0;
    bool doubleJumpPending = false;
    bool doubleJumpReleasedInAir = false;
    double crouchKbUntil = 0.0;
    double burstCycleStart = 0.0;

    Vec3 stuckAnchor{};
    double stuckCheckStart = 0.0;
    double stuckDuration = 0.0;
    double lastUnstuckTime = -10.0;
    int stuckStrafeSign = 1;
    bool wasAlive = false;

    void resetRuntime(int slotId, double now) {
        state = BotState{};
        state.managed = managed;
        accumSec = static_cast<double>(slotId) * (kBotStepSec / 16.0);
        lastTickTime = now;
        commandAt = -10.0;
        cmd = BotCommand{};
        hasRideOffset = false;
        curAngles = {};
        angleVel = {};
        lastTargetDir = {1.0f, 0.0f, 0.0f};
        lastTargetEnt = 0;
        targetAcquiredAt = now;
        lastVisiblePoint = {};
        lastVisibleAt = -10.0;
        targetVisible = false;
        targetDistance = 0.0f;
        steerDir = {1.0f, 0.0f, 0.0f};
        nextSteerTime = 0.0;
        bypassSign = (slotId & 1) ? 1 : -1;
        bypassUntil = 0.0;
        autoVentCrouch = false;
        stepJumpNeeded = false;
        vaultHighBarrier = false;
        vaultAirborne = false;
        vaultUntil = 0.0;
        lastWeaponSwitchTime = -10.0;
        jumpPressUntil = 0.0;
        nextJumpAt = now;
        doubleJumpPending = false;
        doubleJumpReleasedInAir = false;
        crouchKbUntil = 0.0;
        burstCycleStart = now;
        stuckAnchor = {};
        stuckCheckStart = now;
        stuckDuration = 0.0;
        lastUnstuckTime = -10.0;
        stuckStrafeSign = (slotId & 1) ? 1 : -1;
        wasAlive = false;
    }
};

struct MovementContext {
    Vec3 origin{};
    Vec3 velocity{};
    Vec3 moveDir{};
    Vec3 effectiveGoal{};
    BotMoveMode activeMode = BotMoveMode::Idle;
    bool frozen = false;
    bool wantsMove = false;
    bool ridingVehicle = false;
    bool hasEffectiveGoal = false;
    bool onGround = false;
    bool onLadder = false;
    bool inWater = false;
    int waterLevel = 0;
};

struct MovementInput {
    float forwardMove = 0.0f;
    float sideMove = 0.0f;
    float upMove = 0.0f;
    uint16_t buttons = 0;
    bool crouching = false;
};

inline float WrapDeg(float deg) {
    return std::isfinite(deg) ? std::remainder(deg, 360.0f) : 0.0f;
}

inline bool FinitePosition(const Vec3& p) {
    return std::isfinite(p.x) && std::isfinite(p.y) && std::isfinite(p.z) &&
           std::fabs(p.x) <= 65536.0f && std::fabs(p.y) <= 65536.0f && std::fabs(p.z) <= 65536.0f;
}

inline bool ValidProfile(const BotProfileConfig& p) {
    return std::isfinite(p.maxTurnRateDeg) && std::isfinite(p.aimSmoothness) &&
           std::isfinite(p.aimNoiseDeg) && p.aimNoiseDeg >= 0.0f && p.aimNoiseDeg <= 45.0f &&
           std::isfinite(p.reactionSec) && p.reactionSec >= 0.0f && p.reactionSec <= 5.0f &&
           std::isfinite(p.burstDurationSec) && p.burstDurationSec >= 0.0f && p.burstDurationSec <= 10.0f &&
           std::isfinite(p.burstPauseSec) && p.burstPauseSec >= 0.0f && p.burstPauseSec <= 10.0f;
}

inline Vec3 Normalize2D(const Vec3& v) {
    const float len = std::sqrt(v.x * v.x + v.y * v.y);
    if (len <= 1e-5f) return {0.0f, 0.0f, 0.0f};
    return {v.x / len, v.y / len, 0.0f};
}

inline Vec3 Rotate2D(const Vec3& v, float deg) {
    const float r = deg * kDeg2Rad;
    const float c = std::cos(r);
    const float s = std::sin(r);
    return {v.x * c - v.y * s, v.x * s + v.y * c, 0.0f};
}

inline Vec3 DirToViewAngles(const Vec3& dir) {
    const float horiz = std::sqrt(dir.x * dir.x + dir.y * dir.y);
    if (horiz <= 1e-5f && std::fabs(dir.z) <= 1e-5f) {
        return {0.0f, 0.0f, 0.0f};
    }
    const float yaw = std::atan2(dir.y, dir.x) * kRad2Deg;
    const float pitch = std::clamp(-std::atan2(dir.z, std::max(1e-4f, horiz)) * kRad2Deg, -89.0f, 89.0f);
    return {pitch, WrapDeg(yaw), 0.0f};
}

bool IsSafeFloorAt(int id, const Vec3& origin, float floorZ, const Vec3& dir, float dist);
void StepAimSpring(BotSlot& bot, int id, double now, float dt, const Vec3& eyePos,
                   const Vec3& moveDir2D, bool onLadder, float& outAimErrorDeg);
void EvaluateWhiskerSteering(BotSlot& bot, int id, double now, const Vec3& origin,
                             const Vec3& goal, bool onGround, bool ducking,
                             bool inWater, bool onLadder);
bool ManageWeaponSelection(BotSlot& bot, int id, double now, int activeWeaponId);
uint16_t ApplyWeaponInput(BotSlot& bot, double now, bool frozen, bool selectedWeaponReady,
                          int activeWeaponId, int activeWeaponEnt, float aimErrorDeg,
                          uint16_t buttons);
MovementInput SynthesizeMovementInput(BotSlot& bot, double now, const MovementContext& context);

} // namespace reze::bots::bot_engine_internal

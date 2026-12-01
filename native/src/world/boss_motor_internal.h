#pragma once

#include "engine_api.h"

#include <vector>

#if defined(__GNUC__) || defined(__clang__)
#define REZE_BOSS_MOTOR_INTERNAL __attribute__((visibility("hidden")))
#else
#define REZE_BOSS_MOTOR_INTERNAL
#endif

namespace reze::boss_motor::detail {

inline constexpr float kPi = 3.14159265358979323846f;
inline constexpr float kDeg2Rad = kPi / 180.0f;
inline constexpr float kRad2Deg = 180.0f / kPi;
inline constexpr int kSteerRays = 12;
inline constexpr float kSteerIntervalSec = 0.08f;  // ~12 Hz context steering
inline constexpr float kBypassHoldSec = 0.75f;      // tangent bypass commit window

struct Boss {
    int entId = 0;
    BossMotorConfig cfg{};
    BossMotorCommand cmd{};
    BossMotorState state{};
    Vec3 spawnOrigin{};
    std::vector<float> wallInwardSign; // per-wall inward normal sign (+1/-1, 0 = unknown)
    Vec3 steerDir{1.0f, 0.0f, 0.0f};
    double lastSteerTime = -1.0;
    bool steerDue = true; // force immediate evaluation on first tick / command change
    int bypassSign = 0;
    double bypassUntil = 0.0;
    MoveMode prevMode = MoveMode::Idle;
};

REZE_BOSS_MOTOR_INTERNAL Vec3 Normalize2D(const Vec3& v);
REZE_BOSS_MOTOR_INTERNAL float HullBaseOffsetZ(const BossMotorConfig& cfg);
REZE_BOSS_MOTOR_INTERNAL bool UnstickBSPHull(int entId, const Vec3& start, Vec3& outStart);
REZE_BOSS_MOTOR_INTERNAL bool SweptCircleVsArenaWalls(
    const BossMotorConfig& cfg, float originZ, const Vec3& origin, const Vec3& delta, float radius,
    float& outFrac, Vec3& outNormal);
REZE_BOSS_MOTOR_INTERNAL void DepenetrateArenaWalls(
    Boss& b, Vec3& origin, Vec3& velXY, bool& hitWall, Vec3& hitNormal);
REZE_BOSS_MOTOR_INTERNAL void EvaluateSteering(Boss& b, double gameTime);
REZE_BOSS_MOTOR_INTERNAL Vec3 SweptHorizontalMove(Boss& b, const Vec3& velXY, float dt);

}  // namespace reze::boss_motor::detail

#undef REZE_BOSS_MOTOR_INTERNAL

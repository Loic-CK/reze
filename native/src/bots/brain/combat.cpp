#include "combat.h"

#include <algorithm>
#include <cmath>

namespace reze::bot_brain {
namespace {

constexpr double kRadToDeg = 57.29577951308232;

bool Finite(const Vec3& v) {
    return std::isfinite(v.x) && std::isfinite(v.y) && std::isfinite(v.z);
}

float Bearing(double y, double x) {
    return static_cast<float>(std::atan2(y, x) * kRadToDeg);
}

// Promote before subtraction so even extreme finite coordinates stay representable.
struct Offset {
    double x, y, z;

    Offset(const Vec3& from, const Vec3& to)
        : x(double(to.x) - from.x), y(double(to.y) - from.y), z(double(to.z) - from.z) {}

    double Dot(const Offset& other) const {
        return x * other.x + y * other.y + z * other.z;
    }
};

const CombatTarget* PickTarget(const Vec3& eye, float yaw, bool zombie,
                               const CombatTarget* enemies, size_t count, int previous) {
    if (!enemies || !Finite(eye)) return nullptr;
    yaw = NormalizeAngleDeg(yaw);
    const CombatTarget* best = nullptr;
    double bestScore = 0.0;
    for (size_t i = 0; i < count; ++i) {
        const auto& enemy = enemies[i];
        if (!enemy.visible || enemy.entityId <= 0 || !Finite(enemy.eyePos)) continue;
        const Offset delta(eye, enemy.eyePos);
        const double distance = std::sqrt(delta.Dot(delta));
        const float error = std::abs(NormalizeAngleDeg(Bearing(delta.y, delta.x) - yaw));
        // Halve proximity at 512 units. Alignment is worth at most a boss bonus.
        double score = 512.0 / (512.0 + distance) + 0.25 * (1.0 - error / 180.0);
        if (!zombie) {
            if (enemy.isBoss) score += 0.25;
            if (std::isfinite(enemy.threatToHuman))
                score += 0.40 * std::clamp(enemy.threatToHuman, 0.0f, 1.0f);
        }
        if (enemy.entityId == previous) score *= 1.2f;
        if (score > bestScore) {
            best = &enemy;
            bestScore = score;
        }
    }
    return best;
}

bool FireWindow(const CombatWeaponInfo& weapon, double now, double phase, float dt,
                CombatState& state) {
    if (weapon.isPistol || weapon.isShotgun || weapon.isSniper) {
        const double period = weapon.isPistol ? 0.24 : (weapon.isShotgun ? 0.55 : 0.85);
        const double duty = weapon.isPistol ? 0.12 : 0.15;
        return std::fmod(now + phase * period, period) < duty;
    }
    const bool fire = state.burstTimer < 0.60f;
    state.burstTimer += dt;
    if (state.burstTimer >= 0.78f) state.burstTimer -= 0.78f;
    return fire;
}

} // namespace

float NormalizeAngleDeg(float deg) {
    if (!std::isfinite(deg)) return 0.0f;
    deg = std::fmod(deg, 360.0f);
    if (deg > 180.0f) return deg - 360.0f;
    if (deg < -180.0f) return deg + 360.0f;
    return deg;
}

float ApproachAngleDeg(float current, float target, float maxStep) {
    current = NormalizeAngleDeg(current);
    if (!std::isfinite(target) || !std::isfinite(maxStep) || maxStep <= 0.0f) return current;
    const float delta = NormalizeAngleDeg(NormalizeAngleDeg(target) - current);
    return NormalizeAngleDeg(current + std::clamp(delta, -maxStep, maxStep));
}

bool IsLineBlockedByTeammate(const Vec3& eye, const Vec3& targetPos, const CombatAlly* allies,
                             size_t allyCount, float clearanceRadius) {
    if (!allies || !allyCount || !Finite(eye) || !Finite(targetPos) ||
        !std::isfinite(clearanceRadius) || clearanceRadius < 0.0f) return false;
    const Offset line(eye, targetPos);
    const double lengthSq = line.Dot(line);
    if (lengthSq == 0.0) return false;
    const double radiusSq = double(clearanceRadius) * clearanceRadius;
    for (size_t i = 0; i < allyCount; ++i) {
        if (!Finite(allies[i].origin)) continue;
        Offset delta(eye, allies[i].origin);
        const double projection = delta.Dot(line);
        if (projection < 0.0 || projection > lengthSq) continue;
        const double t = projection / lengthSq;
        delta.x -= t * line.x;
        delta.y -= t * line.y;
        delta.z -= t * line.z;
        if (delta.Dot(delta) <= radiusSq) return true;
    }
    return false;
}

int SelectCombatTarget(const Vec3& eye, float currentYaw, bool isZombie,
                       const CombatTarget* enemies, size_t enemyCount, int prevTargetId) {
    const auto* best = PickTarget(eye, currentYaw, isZombie, enemies, enemyCount, prevTargetId);
    return best ? best->entityId : 0;
}

CombatDecision EvaluateCombat(const Vec3& eye, const Vec3& wishVel, bool isZombie, int difficulty,
                              const CombatWeaponInfo& weapon, const CombatTarget* enemies,
                              size_t enemyCount, const CombatAlly* allies, size_t allyCount,
                              float dt, double now, uint32_t botSeed, CombatState& state) {
    CombatDecision out{};
    const float skill = static_cast<float>(std::clamp(difficulty, 0, 4));
    dt = std::isfinite(dt) ? std::clamp(dt, 0.0f, 0.25f) : 0.0f;
    state.currentYaw = NormalizeAngleDeg(state.currentYaw);
    state.currentPitch = std::clamp(NormalizeAngleDeg(state.currentPitch), -85.0f, 85.0f);
    const auto* target = std::isfinite(now)
        ? PickTarget(eye, state.currentYaw, isZombie, enemies, enemyCount, state.targetId)
        : nullptr;
    if (!target) {
        state.targetId = 0;
        state.acquiredAt = state.reactionReadyAt = -1.0;
        state.firing = false;
        state.burstTimer = 0.0f;
        if (Finite(wishVel) && std::hypot(wishVel.x, wishVel.y) > 10.0f)
            state.currentYaw = ApproachAngleDeg(state.currentYaw, Bearing(wishVel.y, wishVel.x),
                                                300.0f * dt);
        state.currentPitch = ApproachAngleDeg(state.currentPitch, 0.0f, 180.0f * dt);
        out.aimYaw = state.currentYaw;
        out.aimPitch = state.currentPitch;
        return out;
    }

    out.hasTarget = true;
    out.targetId = target->entityId;
    if (state.targetId != out.targetId || state.acquiredAt < 0.0 || now < state.acquiredAt) {
        state.targetId = out.targetId;
        state.acquiredAt = now;
        state.reactionReadyAt = now + (0.38 - 0.075 * skill);
        state.burstTimer = 0.0f;
        state.firing = false;
    }

    Offset aim(eye, target->eyePos);
    const double distance = std::sqrt(aim.Dot(aim));
    if (skill >= 3.0f && Finite(target->velocity)) {
        const double lead = std::min(distance / 6000.0, 0.12);
        aim.x += lead * target->velocity.x;
        aim.y += lead * target->velocity.y;
        aim.z += lead * target->velocity.z;
    }
    const double phase = (botSeed % 1024u) / 1024.0;
    const double time = std::fmod(now, 1024.0);
    const double offset = phase * 6.283185307179586;
    const float yaw = Bearing(aim.y, aim.x) +
        (4.0f - skill) * 1.1f * static_cast<float>(std::sin(time * 5.0 + offset));
    const float pitch = Bearing(-aim.z, std::hypot(aim.x, aim.y)) +
        (4.0f - skill) * 0.6f * static_cast<float>(std::sin(time * 3.0 + offset));
    const float step = (180.0f + 90.0f * skill) * dt;
    state.currentYaw = ApproachAngleDeg(state.currentYaw, yaw, step);
    state.currentPitch = std::clamp(ApproachAngleDeg(state.currentPitch, pitch, step), -85.f, 85.f);
    out.aimYaw = state.currentYaw;
    out.aimPitch = state.currentPitch;
    const float error = std::hypot(NormalizeAngleDeg(yaw - out.aimYaw), pitch - out.aimPitch);
    const bool ready = now >= state.reactionReadyAt;
    if (isZombie || weapon.isMelee) {
        out.wantMelee = true;
        if (ready && error <= 35.0f) {
            out.fire = distance <= 82.0;
            out.altFire = distance <= 58.0;
        }
    } else if (!weapon.isGriefWeapon) {
        if (weapon.clip <= 0) {
            out.reload = true;
        } else if (IsLineBlockedByTeammate(eye, target->eyePos, allies, allyCount)) {
            out.teammateBlocked = true;
        } else if (ready && error <= 10.0f + (4.0f - skill) * 3.0f) {
            out.fire = FireWindow(weapon, now, phase, dt, state);
        }
    }
    if (out.fire != state.firing) state.lastFireToggle = now;
    state.firing = out.fire;
    return out;
}

} // namespace reze::bot_brain

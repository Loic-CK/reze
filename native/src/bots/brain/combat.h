#pragma once

#include "engine_api.h"

#include <cstddef>
#include <cstdint>

namespace reze::bot_brain {

struct CombatWeaponInfo {
    int weaponId = 0;
    int clip = 0;
    bool isMelee = false;
    bool isPistol = false;
    bool isShotgun = false;
    bool isSniper = false;
    bool isGriefWeapon = false;
};

struct CombatTarget {
    int entityId = 0;
    Vec3 eyePos{};
    Vec3 velocity{};
    uint8_t team = 0;
    bool isHuman = false;
    bool isBoss = false;
    bool visible = false;
    float threatToHuman = 0.0f;
};

struct CombatAlly {
    int entityId = 0;
    Vec3 origin{};
    bool isHuman = false;
};

struct CombatState {
    float currentYaw = 0.0f;
    float currentPitch = 0.0f;
    int targetId = 0;
    double acquiredAt = -1.0;
    double reactionReadyAt = -1.0;
    double lastFireToggle = -1.0;
    float burstTimer = 0.0f;
    bool firing = false;
};

struct CombatDecision {
    bool hasTarget = false;
    int targetId = 0;
    float aimYaw = 0.0f;
    float aimPitch = 0.0f;
    bool fire = false;
    bool altFire = false;
    bool reload = false;
    bool wantMelee = false;
    bool teammateBlocked = false;
};

float NormalizeAngleDeg(float deg);
float ApproachAngleDeg(float current, float target, float maxStep);
bool IsLineBlockedByTeammate(const Vec3& eye, const Vec3& targetPos, const CombatAlly* allies,
                             size_t allyCount, float clearanceRadius = 26.0f);
int SelectCombatTarget(const Vec3& eye, float currentYaw, bool isZombie,
                       const CombatTarget* enemies, size_t enemyCount, int prevTargetId);
CombatDecision EvaluateCombat(const Vec3& eye, const Vec3& wishVel, bool isZombie, int difficulty,
                              const CombatWeaponInfo& weapon, const CombatTarget* enemies,
                              size_t enemyCount, const CombatAlly* allies, size_t allyCount,
                              float dt, double now, uint32_t botSeed, CombatState& state);

} // namespace reze::bot_brain

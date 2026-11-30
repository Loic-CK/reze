// ReZE Native — 60 Hz Native Bot Engine & Fake-Client Motor (pure C++20)
//
// This translation unit deliberately includes ONLY "engine_api.h" and standard
// C++20 headers: it never touches HLSDK / ReHLDS / ReGameDLL / Metamod /
// QuickJS, mirroring `boss_motor.cpp` and `laser_engine.cpp`. All engine
// interaction goes through the frozen `reze::engine` contract:
//   - Staggered 60 Hz `RunPlayerMove` input synthesis
//   - Critically damped aim spring with micro-noise & reaction delay
//   - 8-ray hull whisker steering (~12 Hz cached) + low-step/vent probes
//   - Knife-run sprinting, backpedal-shoot projection, ladders, swimming
//   - Selective double-jump, crouch-on-knockback, and progressive unstuck

#include "engine_api.h"

#include <algorithm>
#include <array>
#include <cmath>
#include <cstdint>
#include <string>
#include <vector>

namespace reze::bots {

namespace {

constexpr float kPi = 3.14159265358979323846f;
constexpr float kDeg2Rad = kPi / 180.0f;
constexpr float kRad2Deg = 180.0f / kPi;

constexpr double kBotStepSec = 1.0 / 60.0;
constexpr double kSteerIntervalSec = 0.085; // ~12 Hz hull whisker evaluation
constexpr double kBypassHoldSec = 0.60;
constexpr double kWeaponSwitchDebounceSec = 0.25;
constexpr double kCrouchKbHoldSec = 0.45;
constexpr double kStuckWindowSec = 1.20;
constexpr double kUnstuckCooldownSec = 2.50;
constexpr double kCommandTtlSec = 1.50;
constexpr double kLastVisibleTtlSec = 0.75;
constexpr double kJumpCooldownSec = 0.85;
constexpr float kMoveInputMag = 400.0f;

// GoldSrc constants (mirrored without HLSDK headers)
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

std::array<BotSlot, kMaxPlayers + 1> g_slots{};
double g_lastGlobalTick = 0.0;

float WrapDeg(float deg) {
    return std::isfinite(deg) ? std::remainder(deg, 360.0f) : 0.0f;
}

bool FinitePosition(const Vec3& p) {
    return std::isfinite(p.x) && std::isfinite(p.y) && std::isfinite(p.z) &&
           std::fabs(p.x) <= 65536.0f && std::fabs(p.y) <= 65536.0f && std::fabs(p.z) <= 65536.0f;
}

bool ValidProfile(const BotProfileConfig& p) {
    return std::isfinite(p.maxTurnRateDeg) && std::isfinite(p.aimSmoothness) &&
           std::isfinite(p.aimNoiseDeg) && p.aimNoiseDeg >= 0.0f && p.aimNoiseDeg <= 45.0f &&
           std::isfinite(p.reactionSec) && p.reactionSec >= 0.0f && p.reactionSec <= 5.0f &&
           std::isfinite(p.burstDurationSec) && p.burstDurationSec >= 0.0f && p.burstDurationSec <= 10.0f &&
           std::isfinite(p.burstPauseSec) && p.burstPauseSec >= 0.0f && p.burstPauseSec <= 10.0f;
}

Vec3 Normalize2D(const Vec3& v) {
    const float len = std::sqrt(v.x * v.x + v.y * v.y);
    if (len <= 1e-5f) return {0.0f, 0.0f, 0.0f};
    return {v.x / len, v.y / len, 0.0f};
}

Vec3 Rotate2D(const Vec3& v, float deg) {
    const float r = deg * kDeg2Rad;
    const float c = std::cos(r);
    const float s = std::sin(r);
    return {v.x * c - v.y * s, v.x * s + v.y * c, 0.0f};
}

Vec3 DirToViewAngles(const Vec3& dir) {
    const float horiz = std::sqrt(dir.x * dir.x + dir.y * dir.y);
    if (horiz <= 1e-5f && std::fabs(dir.z) <= 1e-5f) {
        return {0.0f, 0.0f, 0.0f};
    }
    const float yaw = std::atan2(dir.y, dir.x) * kRad2Deg;
    const float pitch = std::clamp(-std::atan2(dir.z, std::max(1e-4f, horiz)) * kRad2Deg, -89.0f, 89.0f);
    return {pitch, WrapDeg(yaw), 0.0f};
}

bool IsKnifeWeapon(int weaponId) {
    return weaponId == kCswKnife;
}

bool IsGrenadeWeapon(int weaponId) {
    return weaponId == kCswHeGrenade || weaponId == kCswFlashbang || weaponId == kCswSmokeGrenade;
}

bool IsFirearmWeapon(int weaponId) {
    return weaponId > 0 && !IsKnifeWeapon(weaponId) && !IsGrenadeWeapon(weaponId) && weaponId != kCswP228;
}

void StepAimSpring(BotSlot& bot, int id, double now, float dt, const Vec3& eyePos, const Vec3& moveDir2D,
                   bool onLadder, float& outAimErrorDeg) {
    Vec3 targetPoint{};
    bool hasAim = false;
    bool isCombatTarget = false;
    const bool previouslyVisible = bot.targetVisible;
    bot.targetVisible = false;
    bot.targetDistance = 0.0f;
    if (bot.lastTargetEnt != bot.cmd.targetEnt) {
        bot.lastTargetEnt = bot.cmd.targetEnt;
        bot.lastVisibleAt = -10.0;
        bot.lastVisiblePoint = {};
        bot.targetAcquiredAt = now;
    }

    if (bot.cmd.targetEnt > 0) {
        if (bot.cmd.targetEnt <= kMaxPlayers) {
            if (engine::IsPlayerConnected(bot.cmd.targetEnt) && engine::IsPlayerAlive(bot.cmd.targetEnt)) {
                const Vec3 tOrig = engine::GetPlayerOrigin(bot.cmd.targetEnt);
                const bool tDuck = (engine::GetPlayerFlags(bot.cmd.targetEnt) & kFlDucking) != 0;
                targetPoint = tOrig + Vec3{0.0f, 0.0f, tDuck ? 8.0f : 16.0f};
                hasAim = true;
                isCombatTarget = true;
            }
        } else if (engine::IsValidEntity(bot.cmd.targetEnt)) {
            const Vec3 mins = engine::GetEntityMins(bot.cmd.targetEnt);
            const Vec3 maxs = engine::GetEntityMaxs(bot.cmd.targetEnt);
            targetPoint = engine::GetEntityOrigin(bot.cmd.targetEnt) + Vec3{0.0f, 0.0f, (mins.z + maxs.z) * 0.5f};
            hasAim = true;
            isCombatTarget = true;
        }
    }

    if (!hasAim && bot.cmd.targetEnt <= 0 && bot.cmd.hasAimTarget) {
        targetPoint = bot.cmd.aimTarget;
        hasAim = true;
        isCombatTarget = bot.cmd.fire;
    }

    if (hasAim && FinitePosition(targetPoint)) {
        const auto tr = engine::TraceLine(eyePos, targetPoint, id, true);
        bot.targetVisible = !tr.startSolid && !tr.allSolid &&
            (tr.fraction >= 0.999f || (bot.cmd.targetEnt > 0 && tr.hitEnt == bot.cmd.targetEnt));
        if (bot.targetVisible) {
            if (!previouslyVisible) bot.targetAcquiredAt = now;
            bot.lastVisiblePoint = targetPoint;
            bot.lastVisibleAt = now;
        } else {
            hasAim = now - bot.lastVisibleAt <= kLastVisibleTtlSec;
            targetPoint = bot.lastVisiblePoint;
        }
    } else {
        hasAim = false;
        bot.lastVisibleAt = -10.0;
    }
    if (now - bot.lastVisibleAt > kLastVisibleTtlSec) {
        bot.lastVisiblePoint = {};
    }
    Vec3 trueAimAngles = bot.curAngles;
    if (hasAim) {
        bot.targetDistance = eyePos.distTo(targetPoint);
        trueAimAngles = DirToViewAngles(targetPoint - eyePos);
    }

    Vec3 desiredAngles = bot.curAngles;
    if (onLadder && bot.cmd.hasMoveGoal) {
        const Vec3 toGoal = bot.cmd.moveGoal - eyePos;
        const Vec3 ladderDir{moveDir2D.x, moveDir2D.y, std::clamp(toGoal.z * 0.02f, -0.75f, 0.75f)};
        desiredAngles = DirToViewAngles(ladderDir);
    } else if (hasAim) {
        Vec3 delta = targetPoint - eyePos;
        desiredAngles = DirToViewAngles(delta);
        const Vec3 dirNorm = delta.normalized();
        const float dirDot = bot.lastTargetDir.dot(dirNorm);
        if (dirDot < 0.90f) {
            bot.lastTargetDir = dirNorm;
            if (isCombatTarget) {
                bot.targetAcquiredAt = now;
            }
        }
        if (isCombatTarget && bot.profile.aimNoiseDeg > 0.05f) {
            const float phase = static_cast<float>(now * 3.1 + id * 1.37);
            desiredAngles.x = std::clamp(
                desiredAngles.x + std::sin(phase * 1.7f) * bot.profile.aimNoiseDeg * 0.55f, -89.0f, 89.0f);
            desiredAngles.y = WrapDeg(
                desiredAngles.y + std::cos(phase * 1.3f) * bot.profile.aimNoiseDeg);
        }
    } else if (moveDir2D.length2D() > 0.1f) {
        desiredAngles = DirToViewAngles(moveDir2D);
        desiredAngles.x = 0.0f;
    }

    // Critically damped spring per axis with angular velocity clamp
    const float omega = std::clamp(bot.profile.aimSmoothness, 4.0f, 30.0f);
    const float maxRate = std::clamp(bot.profile.maxTurnRateDeg, 60.0f, 900.0f);
    const float factor = std::exp(-omega * dt);

    const float errPitch = WrapDeg(desiredAngles.x - bot.curAngles.x);
    const float errYaw = WrapDeg(desiredAngles.y - bot.curAngles.y);

    const auto stepAxis = [&](float& angle, float& vel, float err, float minVal, float maxVal, bool wrap) {
        // Spring acceleration toward target angle (err = target - cur)
        const float accel = (omega * omega) * err - (2.0f * omega) * vel;
        vel = std::clamp(vel + accel * dt, -maxRate, maxRate);
        const float next = angle + vel * dt;
        // Blend softly with exponential decay for crisp short-range convergence
        const float expStep = err * (1.0f - factor);
        float delta = 0.5f * (next - angle) + 0.5f * expStep;
        const float maxStep = maxRate * dt;
        delta = std::clamp(delta, -maxStep, maxStep);
        angle = wrap ? WrapDeg(angle + delta) : std::clamp(angle + delta, minVal, maxVal);
    };

    stepAxis(bot.curAngles.x, bot.angleVel.x, errPitch, -89.0f, 89.0f, false);
    stepAxis(bot.curAngles.y, bot.angleVel.y, errYaw, -180.0f, 180.0f, true);
    bot.curAngles.z = 0.0f;

    const float remPitch = WrapDeg(trueAimAngles.x - bot.curAngles.x);
    const float remYaw = WrapDeg(trueAimAngles.y - bot.curAngles.y);
    outAimErrorDeg = hasAim ? std::hypot(remPitch, remYaw) : 180.0f;
}

bool IsSafeFloorAt(int id, const Vec3& origin, float floorZ, const Vec3& dir, float dist) {
    const Vec3 probeTop{origin.x + dir.x * dist, origin.y + dir.y * dist, floorZ + 22.0f};
    const auto tr = engine::TraceHull(probeTop, probeTop - Vec3{0.0f, 0.0f, 134.0f}, 3 /* head_hull */, id, true);
    if (tr.startSolid || tr.allSolid || tr.fraction >= 1.0f) {
        return false;
    }
    const float probeFloorZ = tr.endPos.z - 18.0f;
    return (floorZ - probeFloorZ) <= 96.0f;
}

void EvaluateWhiskerSteering(BotSlot& bot, int id, double now, const Vec3& origin, const Vec3& goal,
                             bool onGround, bool ducking, bool inWater, bool onLadder) {
    Vec3 raw = Normalize2D(goal - origin);
    if (raw.length2D() <= 1e-4f) {
        bot.steerDir = {0.0f, 0.0f, 0.0f};
        bot.autoVentCrouch = false;
        bot.stepJumpNeeded = false;
        bot.vaultHighBarrier = false;
        bot.vaultUntil = 0.0;
        bot.vaultAirborne = false;
        return;
    }

    // While airborne mid-vault, keep driving straight over the barrier lip without re-tracing.
    if (!onGround && now < bot.vaultUntil) {
        bot.steerDir = raw;
        return;
    }

    if (now < bot.nextSteerTime) {
        if (now < bot.vaultUntil) {
            bot.steerDir = raw;
        }
        return;
    }
    bot.nextSteerTime = now + kSteerIntervalSec;

    const float floorZ = origin.z - (ducking ? 18.0f : 36.0f);
    const Vec3 hullStart{origin.x, origin.y, floorZ + 38.0f};
    const Vec3 crouchStart{origin.x, origin.y, floorZ + 20.0f};
    const float probeDist = 84.0f;

    // 8-ray hull whisker candidates around desired direction
    static constexpr float kOffsetsDeg[8] = {0.0f, 28.0f, -28.0f, 58.0f, -58.0f, 92.0f, -92.0f, 145.0f};
    std::array<float, 8> fractions{};
    for (int i = 0; i < 8; ++i) {
        const Vec3 dir = Rotate2D(raw, kOffsetsDeg[i]);
        const auto tr = engine::TraceHull(hullStart, hullStart + dir * probeDist, 1, id, true);
        fractions[i] = (tr.startSolid || tr.allSolid) ? 0.0f : tr.fraction;
    }

    // Check low-ceiling crouch vent (real crouched hull open AND upper head hull blocked)
    bot.autoVentCrouch = false;
    if (fractions[0] < 0.75f) {
        const auto crouchTr = engine::TraceHull(crouchStart, crouchStart + raw * 64.0f, 3 /* head_hull */, id, true);
        const Vec3 headStart{origin.x, origin.y, floorZ + 56.0f};
        const auto headTr = engine::TraceHull(headStart, headStart + raw * 64.0f, 3 /* head_hull */, id, true);
        if (!crouchTr.startSolid && !crouchTr.allSolid && crouchTr.fraction > 0.80f &&
            (headTr.startSolid || headTr.allSolid || headTr.fraction < 0.80f)) {
            bot.autoVentCrouch = true;
        }
    }

    // Tiered barrier vault / step-jump clearance probe (overhead headroom + forward lip clearance)
    bot.stepJumpNeeded = false;
    bot.vaultHighBarrier = false;
    if (fractions[0] < 0.78f && !bot.autoVentCrouch) {
        struct VaultTier {
            float zOff;
            bool highBarrier;
            bool requiresDoubleJump;
        };
        static constexpr VaultTier kVaultTiers[4] = {
            {52.0f, false, false}, // low step/curb <= 34u (fits under 72u doorway)
            {64.0f, false, false}, // waist barrier 35-46u (single crouch-jump)
            {82.0f, true, false},  // chest barrier 47-64u (crouch-jump + double-jump if allowed)
            {96.0f, true, true},   // tall double-jump ledge 65-78u
        };
        for (const auto& tier : kVaultTiers) {
            if (tier.requiresDoubleJump && !(bot.profile.allowDoubleJump && bot.cmd.doubleJump)) continue;
            const Vec3 vaultStart{origin.x, origin.y, floorZ + tier.zOff};
            const auto upTr = engine::TraceHull(crouchStart, vaultStart, 3 /* head_hull */, id, true);
            if (upTr.startSolid || upTr.allSolid || upTr.fraction < 0.95f) {
                break; // overhead ceiling blocks this and higher tiers
            }
            const auto overTr = engine::TraceHull(vaultStart, vaultStart + raw * 72.0f, 3 /* head_hull */, id, true);
            if (!overTr.startSolid && !overTr.allSolid && overTr.fraction > 0.82f) {
                bot.stepJumpNeeded = true;
                bot.vaultHighBarrier = tier.highBarrier;
                break;
            }
        }
    }

    if (bot.autoVentCrouch || bot.stepJumpNeeded) {
        bot.steerDir = raw;
        return;
    }

    const bool checkDropOff = onGround && !inWater && !onLadder && (goal.z >= floorZ - 56.0f);
    const float dist2D = Vec3{goal.x - origin.x, goal.y - origin.y, 0.0f}.length2D();
    if (fractions[0] >= 0.85f) {
        if (!checkDropOff || dist2D <= 84.0f || IsSafeFloorAt(id, origin, floorZ, raw, 44.0f)) {
            bot.steerDir = raw;
            return;
        }
        // Straight ahead drops off a ledge: jump across if a landing exists across the gap.
        if (IsSafeFloorAt(id, origin, floorZ, raw, 140.0f) ||
            IsSafeFloorAt(id, origin, floorZ, raw, 210.0f)) {
            bot.stepJumpNeeded = true;
            bot.vaultHighBarrier = true;
            bot.steerDir = raw;
            return;
        }
    }

    std::array<bool, 8> safeFloor{};
    for (int i = 0; i < 8; ++i) {
        if (!checkDropOff || fractions[i] <= 0.25f) {
            safeFloor[i] = true;
        } else {
            const Vec3 dir = Rotate2D(raw, kOffsetsDeg[i]);
            safeFloor[i] = IsSafeFloorAt(id, origin, floorZ, dir, std::min(52.0f, probeDist * fractions[i] * 0.85f));
        }
    }

    if (now >= bot.bypassUntil) {
        auto eff = [&](int idx) -> float { return safeFloor[idx] ? fractions[idx] : fractions[idx] * 0.1f; };
        const float rightScore = eff(1) + eff(3) + eff(5);
        const float leftScore = eff(2) + eff(4) + eff(6);
        bot.bypassSign = (leftScore > rightScore) ? -1 : 1;
        bot.bypassUntil = now + kBypassHoldSec;
    }

    int bestIdx = 0;
    float bestScore = -1e9f;
    for (int i = 0; i < 8; ++i) {
        const Vec3 dir = Rotate2D(raw, kOffsetsDeg[i]);
        const float align = dir.x * raw.x + dir.y * raw.y;
        float sideBias = 0.0f;
        if (kOffsetsDeg[i] != 0.0f) {
            const int sign = (kOffsetsDeg[i] > 0.0f) ? 1 : -1;
            sideBias = (sign == bot.bypassSign) ? 0.22f : -0.10f;
        }
        const float dropPenalty = safeFloor[i] ? 0.0f : 2.2f;
        const float score = fractions[i] * 1.4f + align * 0.65f + sideBias - dropPenalty;
        if (score > bestScore) {
            bestScore = score;
            bestIdx = i;
        }
    }

    bot.steerDir = safeFloor[bestIdx] ? Rotate2D(raw, kOffsetsDeg[bestIdx]) : Vec3{};
}

bool ManageWeaponSelection(BotSlot& bot, int id, double now, int activeWeaponId) {
    std::string desiredClass;
    switch (bot.cmd.weaponPref) {
        case BotWeaponPref::Knife:
            desiredClass = "weapon_knife";
            break;
        case BotWeaponPref::Grenade:
            desiredClass = bot.cmd.grenadeClass;
            break;
        case BotWeaponPref::Primary:
            desiredClass = engine::GetPlayerSlotWeaponName(id, 1);
            if (desiredClass.empty()) desiredClass = engine::GetPlayerSlotWeaponName(id, 2);
            break;
        case BotWeaponPref::Secondary:
            desiredClass = engine::GetPlayerSlotWeaponName(id, 2);
            break;
        case BotWeaponPref::Auto:
        default: {
            const bool wantKnifeSprint =
                bot.cmd.mode == BotMoveMode::RunTo &&
                bot.cmd.sprintKnifeAllowed &&
                bot.profile.allowKnifeSprint &&
                !bot.cmd.fire &&
                !bot.cmd.altFire &&
                bot.cmd.targetEnt <= 0;
            if (wantKnifeSprint) {
                desiredClass = "weapon_knife";
            } else {
                desiredClass = engine::GetPlayerSlotWeaponName(id, 1);
                if (desiredClass.empty()) {
                    desiredClass = engine::GetPlayerSlotWeaponName(id, 2);
                }
            }
            break;
        }
    }

    if (desiredClass.empty()) {
        return false;
    }

    const int desiredId = engine::GetWeaponIdByName(desiredClass.c_str());
    if (desiredId > 0 && desiredId != activeWeaponId &&
        now - bot.lastWeaponSwitchTime >= kWeaponSwitchDebounceSec) {
        if (engine::SelectPlayerItem(id, desiredClass.c_str())) {
            bot.lastWeaponSwitchTime = now;
        }
    }
    return desiredId > 0 && desiredId == activeWeaponId;
}

void StepBot(BotSlot& bot, int id, double now, float dt) {
    const uint8_t msec = static_cast<uint8_t>(std::clamp<int>(static_cast<int>(std::lround(dt * 1000.0f)), 1, 100));

    if (!engine::IsPlayerConnected(id)) {
        bot = BotSlot{};
        return;
    }

    const bool alive = engine::IsPlayerAlive(id);
    if (!alive) {
        bot.resetRuntime(id, now);
        engine::RunPlayerMove(id, bot.curAngles, 0.0f, 0.0f, 0.0f, 0, 0, msec);
        return;
    }

    if (now < bot.commandAt || now - bot.commandAt > kCommandTtlSec) {
        bot.cmd = BotCommand{};
        bot.commandAt = -10.0;
        bot.jumpPressUntil = 0.0;
        bot.doubleJumpPending = false;
        bot.crouchKbUntil = 0.0;
        bot.lastVisibleAt = -10.0;
        bot.lastVisiblePoint = {};
        bot.targetVisible = false;
        bot.hasRideOffset = false;
    }

    const Vec3 origin = engine::GetPlayerOrigin(id);
    const Vec3 vel = engine::GetPlayerVelocity(id);
    const Vec3 viewOfs = engine::GetPlayerViewOfs(id);
    const int flags = engine::GetPlayerFlags(id);
    const int moveType = engine::GetPlayerMoveType(id);
    const int waterLevel = engine::GetPlayerWaterLevel(id);
    const int groundEnt = engine::GetPlayerGroundEntity(id);
    const int activeWeaponId = engine::GetPlayerActiveWeaponId(id);
    const int activeWeaponEnt = engine::GetPlayerActiveWeaponEnt(id);
    const float maxSpeed = engine::GetPlayerMaxSpeed(id);

    const bool onGround = (flags & kFlOnGround) != 0;
    const bool frozen = (flags & kFlFrozen) != 0;
    const bool ducking = (flags & kFlDucking) != 0;
    const bool onLadder = (moveType == kMoveTypeFly);
    const bool inWater = (waterLevel >= 2);

    if (!onGround && now < bot.vaultUntil) {
        bot.vaultAirborne = true;
    } else if ((onGround || onLadder || inWater) && bot.vaultAirborne) {
        bot.vaultAirborne = false;
        bot.vaultUntil = 0.0;
        bot.vaultHighBarrier = false;
        bot.nextSteerTime = 0.0;
    }

    if (!bot.wasAlive) {
        bot.wasAlive = true;
        bot.curAngles = engine::GetPlayerViewAngles(id);
        bot.angleVel = {};
        bot.stuckAnchor = origin;
        bot.stuckCheckStart = now;
        bot.stuckDuration = 0.0;
        bot.doubleJumpPending = false;
        bot.doubleJumpReleasedInAir = false;
        bot.vaultHighBarrier = false;
        bot.vaultAirborne = false;
        bot.vaultUntil = 0.0;
    }

    const bool selectedWeaponReady = ManageWeaponSelection(bot, id, now, activeWeaponId);

    // Determine effective locomotion mode
    BotMoveMode activeMode = bot.cmd.mode;
    if (onLadder) {
        activeMode = BotMoveMode::ClimbLadder;
    } else if (inWater) {
        activeMode = BotMoveMode::Swim;
    }

    const bool ridingVehicle = (activeMode == BotMoveMode::RideEntity);
    Vec3 effectiveGoal = bot.cmd.moveGoal;
    bool hasEffectiveGoal = bot.cmd.hasMoveGoal;
    if (ridingVehicle && bot.cmd.rideEnt > 0 && engine::IsValidEntity(bot.cmd.rideEnt)) {
        const Vec3 absMin = engine::GetEntityAbsMin(bot.cmd.rideEnt);
        const Vec3 absMax = engine::GetEntityAbsMax(bot.cmd.rideEnt);
        if (bot.hasRideOffset) {
            effectiveGoal = engine::GetEntityOrigin(bot.cmd.rideEnt) + bot.rideOffset;
            hasEffectiveGoal = true;
        } else if ((absMax - absMin).lengthSq() > 1.0f) {
            effectiveGoal = (absMin + absMax) * 0.5f;
            hasEffectiveGoal = true;
        }
    } else if (ridingVehicle) {
        hasEffectiveGoal = false;
    }

    bool wantsMove =
        !frozen &&
        hasEffectiveGoal &&
        (activeMode == BotMoveMode::RunTo ||
         activeMode == BotMoveMode::BackpedalShoot ||
         activeMode == BotMoveMode::ClimbLadder ||
         activeMode == BotMoveMode::Swim ||
         activeMode == BotMoveMode::CrouchVent);

    if (ridingVehicle && !frozen && hasEffectiveGoal) {
        const float rideDist2D = Vec3{effectiveGoal.x - origin.x, effectiveGoal.y - origin.y, 0.0f}.length2D();
        if (rideDist2D > 28.0f) {
            wantsMove = true;
            bot.steerDir = Normalize2D(effectiveGoal - origin);
        } else {
            wantsMove = false;
            bot.steerDir = {0.0f, 0.0f, 0.0f};
        }
        bot.autoVentCrouch = false;
        bot.stepJumpNeeded = false;
        bot.vaultHighBarrier = false;
        bot.vaultAirborne = false;
        bot.vaultUntil = 0.0;
    } else if (wantsMove) {
        EvaluateWhiskerSteering(bot, id, now, origin, effectiveGoal, onGround, ducking, inWater, onLadder);
        if (!onLadder && !inWater && onGround && !bot.autoVentCrouch && !bot.stepJumpNeeded) {
            const float dist2D = Vec3{effectiveGoal.x - origin.x, effectiveGoal.y - origin.y, 0.0f}.length2D();
            if (effectiveGoal.z - origin.z > 24.0f && dist2D < 120.0f) {
                bot.stepJumpNeeded = true;
            }
        }
    } else {
        bot.steerDir = {0.0f, 0.0f, 0.0f};
        bot.autoVentCrouch = false;
        bot.stepJumpNeeded = false;
        bot.vaultHighBarrier = false;
        bot.vaultAirborne = false;
        bot.vaultUntil = 0.0;
    }

    if (bot.autoVentCrouch && activeMode == BotMoveMode::RunTo) {
        activeMode = BotMoveMode::CrouchVent;
    }

    // Progressive stuck detection & recovery (suppressed while riding a vehicle)
    const float speed2D = vel.length2D();
    if (wantsMove && !ridingVehicle && maxSpeed > 10.0f && effectiveGoal.distTo(origin) > 48.0f) {
        if (now - bot.stuckCheckStart >= kStuckWindowSec) {
            const float moved2D = Vec3{origin.x - bot.stuckAnchor.x, origin.y - bot.stuckAnchor.y, 0.0f}.length2D();
            if (moved2D < 28.0f) {
                bot.stuckDuration += (now - bot.stuckCheckStart);
                if (bot.stuckDuration >= 3.5 && (now - bot.lastUnstuckTime) >= kUnstuckCooldownSec) {
                    (void)engine::TryUnstuckPlayer(id);
                    bot.lastUnstuckTime = now;
                    bot.stuckStrafeSign = -bot.stuckStrafeSign;
                    bot.bypassSign = -bot.bypassSign;
                } else if (bot.stuckDuration >= 2.2) {
                    bot.stuckStrafeSign = -bot.stuckStrafeSign;
                    bot.bypassSign = bot.stuckStrafeSign;
                    bot.bypassUntil = now + 0.8;
                }
            } else {
                bot.stuckDuration = 0.0;
            }
            bot.stuckAnchor = origin;
            bot.stuckCheckStart = now;
        }
    } else {
        bot.stuckAnchor = origin;
        bot.stuckCheckStart = now;
        bot.stuckDuration = 0.0;
    }

    Vec3 moveDir = bot.steerDir;
    if (!ridingVehicle && bot.stuckDuration >= 2.2 && moveDir.length2D() > 0.1f) {
        const float floorZ = origin.z - (ducking ? 18.0f : 36.0f);
        const Vec3 dirPos = Rotate2D(moveDir, 75.0f);
        const Vec3 dirNeg = Rotate2D(moveDir, -75.0f);
        const auto trPos = engine::TraceHull(origin, origin + dirPos * 52.0f, 1, id, true);
        const auto trNeg = engine::TraceHull(origin, origin + dirNeg * 52.0f, 1, id, true);
        float scorePos = (trPos.startSolid || trPos.allSolid) ? 0.0f : trPos.fraction;
        float scoreNeg = (trNeg.startSolid || trNeg.allSolid) ? 0.0f : trNeg.fraction;
        if (onGround && !inWater && !onLadder) {
            if (!IsSafeFloorAt(id, origin, floorZ, dirPos, 48.0f)) scorePos -= 1.5f;
            if (!IsSafeFloorAt(id, origin, floorZ, dirNeg, 48.0f)) scoreNeg -= 1.5f;
        }
        if (std::fabs(scorePos - scoreNeg) > 0.08f) {
            moveDir = (scorePos > scoreNeg) ? dirPos : dirNeg;
        } else {
            moveDir = Rotate2D(moveDir, 75.0f * static_cast<float>(bot.stuckStrafeSign));
        }
    }

    // Update smooth 60 Hz aim spring
    float aimErrorDeg = 180.0f;
    StepAimSpring(bot, id, now, dt, origin + viewOfs, moveDir, onLadder, aimErrorDeg);

    // Project desired world movement onto bot's current view yaw
    float forwardMove = 0.0f;
    float sideMove = 0.0f;
    float upMove = 0.0f;
    uint16_t buttons = 0;

    if (wantsMove && (moveDir.length2D() > 0.05f || onLadder || inWater)) {
        const float yawRad = bot.curAngles.y * kDeg2Rad;
        const float fx = std::cos(yawRad);
        const float fy = std::sin(yawRad);
        const float rx = std::sin(yawRad);
        const float ry = -std::cos(yawRad);

        if (onLadder) {
            forwardMove = kMoveInputMag;
            buttons |= kInForward;
        } else {
            const float fDot = moveDir.x * fx + moveDir.y * fy;
            const float rDot = moveDir.x * rx + moveDir.y * ry;
            forwardMove = fDot * kMoveInputMag;
            sideMove = rDot * kMoveInputMag;
            if (forwardMove > 40.0f) buttons |= kInForward;
            else if (forwardMove < -40.0f) buttons |= kInBack;
            if (sideMove > 40.0f) buttons |= kInMoveRight;
            else if (sideMove < -40.0f) buttons |= kInMoveLeft;
        }

        if (inWater) {
            const float dz = bot.cmd.moveGoal.z - origin.z;
            if (waterLevel >= 3 || dz > 16.0f) {
                upMove = 250.0f;
                buttons |= kInJump;
            }
        }
    }

    // Crouch rules: explicit command, vent crouch, stuck wiggle, mid-air duck-jump, or zombie knockback counterplay
    bool crouch = bot.cmd.crouch || bot.autoVentCrouch || activeMode == BotMoveMode::CrouchVent;
    if (wantsMove && !ridingVehicle && !onLadder && !inWater && !onGround && hasEffectiveGoal) {
        const float dist2D = Vec3{effectiveGoal.x - origin.x, effectiveGoal.y - origin.y, 0.0f}.length2D();
        if (now < bot.vaultUntil || (effectiveGoal.z - origin.z > 20.0f && dist2D < 140.0f)) {
            crouch = true;
        }
    }
    if (bot.cmd.crouchOnKnockback && bot.profile.allowCrouchOnKb && moveDir.length2D() > 0.1f) {
        const float pushDot = vel.x * moveDir.x + vel.y * moveDir.y;
        if (pushDot < -45.0f) {
            bot.crouchKbUntil = now + kCrouchKbHoldSec;
        }
    }
    if (now < bot.crouchKbUntil) {
        crouch = true;
    }
    if (bot.stuckDuration >= 1.2 && bot.stuckDuration < 2.2 && (!onGround || !bot.stepJumpNeeded)) {
        const double phase = std::fmod(now, 0.6);
        if (phase < 0.30) crouch = true;
    }
    if (crouch && !onLadder) {
        buttons |= kInDuck;
    }

    // Selective jump / step-jump / double-jump (no bhop, no accidental jump while riding)
    if (!frozen && !onLadder && !inWater && !ridingVehicle) {
        const bool wantTakeoffJump = bot.cmd.jump || bot.stepJumpNeeded ||
            (bot.stuckDuration >= 1.2 && bot.stuckDuration < 2.2 && std::fmod(now, 0.7) < 0.12);

        if (onGround) {
            bot.doubleJumpReleasedInAir = false;
            if (now >= bot.jumpPressUntil) bot.doubleJumpPending = false;
            if (wantTakeoffJump && now >= bot.nextJumpAt) {
                bot.nextJumpAt = now + kJumpCooldownSec;
                bot.jumpPressUntil = now + 0.10;
                const bool highLedge =
                    wantsMove && hasEffectiveGoal &&
                    (effectiveGoal.z - origin.z > 44.0f) &&
                    Vec3{effectiveGoal.x - origin.x, effectiveGoal.y - origin.y, 0.0f}.length2D() < 120.0f;
                if (bot.stepJumpNeeded || bot.vaultHighBarrier || highLedge) {
                    bot.vaultUntil = now + ((bot.vaultHighBarrier || highLedge) ? 0.85 : 0.65);
                    bot.vaultAirborne = false;
                }
                bot.doubleJumpPending =
                    (bot.cmd.doubleJump && bot.profile.allowDoubleJump);
            }
        } else if (bot.doubleJumpPending) {
            if (!bot.profile.allowDoubleJump || !bot.cmd.doubleJump) {
                bot.doubleJumpPending = false;
                bot.jumpPressUntil = 0.0;
            } else if (!bot.doubleJumpReleasedInAir) {
                // Must release IN_JUMP for at least one air frame so PM_Jump detects freshPress
                bot.jumpPressUntil = 0.0;
                bot.doubleJumpReleasedInAir = true;
            } else if (vel.z <= 85.0f) {
                bot.jumpPressUntil = now + 0.08;
                bot.doubleJumpPending = false;
            }
        }

        if (now < bot.jumpPressUntil) {
            buttons |= kInJump;
        }
    }

    if (bot.cmd.use) {
        buttons |= kInUse;
    }

    // Auto-reload empty firearm clip or explicit reload command
    bool wantsReload = bot.cmd.reload;
    if (!wantsReload && IsFirearmWeapon(activeWeaponId) && activeWeaponEnt > 0) {
        const int maxClip = engine::GetWeaponMaxClip(activeWeaponId);
        const int curClip = engine::GetWeaponClip(activeWeaponEnt);
        if (maxClip > 0 && curClip == 0) {
            wantsReload = true;
        }
    }
    if (wantsReload) {
        buttons |= kInReload;
    }

    // Firing & burst discipline (honors reaction delay & aim convergence)
    bool firingNow = false;
    if (!frozen && !wantsReload && (bot.cmd.fire || bot.cmd.altFire)) {
        const bool reactionReady = (now - bot.targetAcquiredAt) >= static_cast<double>(bot.profile.reactionSec);
        const bool isMeleeOrNade = IsKnifeWeapon(activeWeaponId) || IsGrenadeWeapon(activeWeaponId);
        const float maxFireErr = IsKnifeWeapon(activeWeaponId) ? 25.0f :
            (IsGrenadeWeapon(activeWeaponId) ? 8.0f :
             std::clamp(std::atan2(14.0f, std::max(1.0f, bot.targetDistance)) * kRad2Deg, 0.8f, 10.0f));
        const bool hasTarget = bot.cmd.hasAimTarget || bot.cmd.targetEnt > 0;
        const bool aimReady = hasTarget && bot.targetVisible && aimErrorDeg <= maxFireErr;
        const int requestedNade = bot.cmd.weaponPref == BotWeaponPref::Grenade
            ? engine::GetWeaponIdByName(bot.cmd.grenadeClass.c_str()) : 0;
        const bool weaponReady = bot.cmd.weaponPref != BotWeaponPref::Grenade ||
            (IsGrenadeWeapon(activeWeaponId) && activeWeaponId == requestedNade);
        const bool meleeInRange = !IsKnifeWeapon(activeWeaponId) || bot.targetDistance <= 85.0f;

        if (reactionReady && aimReady && weaponReady && selectedWeaponReady && meleeInRange) {
            bool burstOn = true;
            if (!isMeleeOrNade) {
                const float dist = bot.targetDistance;
                if (dist > 220.0f && bot.profile.burstPauseSec > 0.01f) {
                    const double period = std::max(0.15, static_cast<double>(bot.profile.burstDurationSec + bot.profile.burstPauseSec));
                    const double phase = std::fmod(std::max(0.0, now - bot.burstCycleStart), period);
                    burstOn = (phase <= static_cast<double>(bot.profile.burstDurationSec));
                }
            }
            if (burstOn) {
                if (IsKnifeWeapon(activeWeaponId) && bot.cmd.altFire) buttons |= kInAttack2;
                else {
                    if (bot.cmd.fire) buttons |= kInAttack;
                    if (bot.cmd.altFire) buttons |= kInAttack2;
                }
                firingNow = true;
            }
        }
    }

    engine::RunPlayerMove(id, bot.curAngles, forwardMove, sideMove, upMove, buttons, 0, msec);

    bot.state.managed = true;
    bot.state.alive = true;
    bot.state.activeMode = activeMode;
    bot.state.origin = origin;
    bot.state.velocity = vel;
    bot.state.viewAngles = bot.curAngles;
    bot.state.speed2D = speed2D;
    bot.state.stuckTime = static_cast<float>(bot.stuckDuration);
    bot.state.activeWeaponId = activeWeaponId;
    bot.state.groundEntity = groundEnt;
    bot.state.onGround = onGround;
    bot.state.onLadder = onLadder;
    bot.state.inWater = inWater;
    bot.state.crouching = crouch;
    bot.state.firing = firingNow;
    bot.state.commandExpired = bot.commandAt < 0.0;
    bot.state.targetVisible = bot.targetVisible;
    bot.state.aimingOnTarget = (aimErrorDeg <= 12.0f);
    bot.state.aimErrorDeg = aimErrorDeg;
}

} // namespace

int Create(const std::string& name, CsTeam team, const BotProfileConfig& profile, bool respawnIfAllowed) {
    if (name.empty() || !ValidProfile(profile)) return 0;
    const int id = engine::CreateFakeClient(name.c_str(), team, respawnIfAllowed);
    if (id < 1 || id > kMaxPlayers) {
        return 0;
    }
    BotSlot& slot = g_slots[id];
    slot.managed = true;
    slot.profile = profile;
    slot.cmd = BotCommand{};
    slot.resetRuntime(id, engine::GetGameTime());
    return id;
}

bool Kick(int playerId, const char* reason) {
    if (playerId < 1 || playerId > kMaxPlayers || !g_slots[playerId].managed) {
        return false;
    }
    const bool ok = engine::KickClient(playerId, reason ? reason : "Removed");
    g_slots[playerId].managed = false;
    g_slots[playerId].state = BotState{};
    return ok;
}

void KickAll(const char* reason) {
    for (int id = 1; id <= kMaxPlayers; ++id) {
        if (g_slots[id].managed) {
            (void)Kick(id, reason ? reason : "Cleanup");
        }
    }
}

bool IsManaged(int playerId) {
    return playerId >= 1 && playerId <= kMaxPlayers && g_slots[playerId].managed;
}

std::vector<int> ListManaged() {
    std::vector<int> out;
    out.reserve(kMaxPlayers);
    for (int id = 1; id <= kMaxPlayers; ++id) {
        if (g_slots[id].managed && engine::IsPlayerConnected(id)) {
            out.push_back(id);
        }
    }
    return out;
}

int CountManaged() {
    int n = 0;
    for (int id = 1; id <= kMaxPlayers; ++id) {
        if (g_slots[id].managed && engine::IsPlayerConnected(id)) {
            ++n;
        }
    }
    return n;
}

bool SetProfile(int playerId, const BotProfileConfig& profile) {
    if (!IsManaged(playerId) || !ValidProfile(profile)) return false;
    g_slots[playerId].profile = profile;
    return true;
}

bool SetCommand(int playerId, const BotCommand& cmd) {
    if (!IsManaged(playerId)) return false;
    BotSlot& bot = g_slots[playerId];
    const double now = engine::GetGameTime();
    const bool valid = std::isfinite(now) && FinitePosition(cmd.moveGoal) && FinitePosition(cmd.aimTarget) &&
        static_cast<int>(cmd.mode) >= 0 && static_cast<int>(cmd.mode) <= static_cast<int>(BotMoveMode::RideEntity) &&
        static_cast<int>(cmd.weaponPref) >= 0 && static_cast<int>(cmd.weaponPref) <= static_cast<int>(BotWeaponPref::Grenade) &&
        cmd.targetEnt >= 0 && cmd.targetEnt <= 8192 && cmd.rideEnt >= 0 && cmd.rideEnt <= 8192 &&
        cmd.grenadeClass.size() <= 32 &&
        (cmd.weaponPref != BotWeaponPref::Grenade ||
         cmd.grenadeClass == "weapon_hegrenade" || cmd.grenadeClass == "weapon_flashbang" ||
         cmd.grenadeClass == "weapon_smokegrenade");
    if (!valid || !engine::IsPlayerConnected(playerId) || !engine::IsPlayerAlive(playerId)) {
        bot.resetRuntime(playerId, std::isfinite(now) ? now : 0.0);
        return false;
    }
    if (!bot.wasAlive) {
        bot.resetRuntime(playerId, now);
        bot.curAngles = engine::GetPlayerViewAngles(playerId);
        bot.wasAlive = true;
        bot.stuckAnchor = engine::GetPlayerOrigin(playerId);
    }
    if (cmd.mode != bot.cmd.mode || cmd.moveGoal.distTo(bot.cmd.moveGoal) > 64.0f) {
        bot.nextSteerTime = 0.0;
    }
    if ((!bot.cmd.fire && !bot.cmd.altFire) && (cmd.fire || cmd.altFire)) bot.targetAcquiredAt = now;
    bot.cmd = cmd;
    bot.commandAt = now;
    bot.hasRideOffset = cmd.mode == BotMoveMode::RideEntity && cmd.hasMoveGoal &&
        cmd.rideEnt > 0 && engine::IsValidEntity(cmd.rideEnt);
    if (bot.hasRideOffset) bot.rideOffset = cmd.moveGoal - engine::GetEntityOrigin(cmd.rideEnt);
    return true;
}

bool GetState(int playerId, BotState& outState) {
    if (!IsManaged(playerId)) return false;
    outState = g_slots[playerId].state;
    outState.managed = true;
    return true;
}

void OnPlayerDisconnect(int playerId) {
    if (playerId >= 1 && playerId <= kMaxPlayers) {
        g_slots[playerId] = BotSlot{};
    }
}

void OnPlayerSpawn(int playerId) {
    if (IsManaged(playerId)) {
        g_slots[playerId].resetRuntime(playerId, engine::GetGameTime());
    }
}

void OnMapEnd() {
    for (int id = 1; id <= kMaxPlayers; ++id) {
        g_slots[id] = BotSlot{};
    }
    g_lastGlobalTick = 0.0;
}

void Tick(double gameTime) {
    if (!std::isfinite(gameTime)) return;
    if (g_lastGlobalTick <= 0.0 || gameTime < g_lastGlobalTick) {
        if (gameTime < g_lastGlobalTick) {
            for (int id = 1; id <= kMaxPlayers; ++id) {
                if (g_slots[id].managed) g_slots[id].resetRuntime(id, gameTime);
            }
        }
        g_lastGlobalTick = gameTime;
        return;
    }
    const double frameDt = std::min(0.10, gameTime - g_lastGlobalTick);
    g_lastGlobalTick = gameTime;
    if (frameDt <= 0.0) return;

    const int maxClients = std::min(engine::GetMaxPlayers(), kMaxPlayers);
    for (int id = 1; id <= maxClients; ++id) {
        BotSlot& slot = g_slots[id];
        if (!slot.managed) continue;

        slot.accumSec += frameDt;
        if (slot.accumSec < kBotStepSec) continue;

        const float stepDt = static_cast<float>(std::min(0.10, slot.accumSec));
        slot.accumSec = std::clamp(slot.accumSec - static_cast<double>(stepDt), 0.0, 0.05);
        StepBot(slot, id, gameTime, stepDt);
    }
}

} // namespace reze::bots

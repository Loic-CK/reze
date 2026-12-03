#include "bot_engine_internal.h"

namespace reze::bots::bot_engine_internal {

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
            if (bot.cmd.hasAimTarget && FinitePosition(bot.cmd.aimTarget)) {
                targetPoint = bot.cmd.aimTarget;
            } else {
                const Vec3 mins = engine::GetEntityMins(bot.cmd.targetEnt);
                const Vec3 maxs = engine::GetEntityMaxs(bot.cmd.targetEnt);
                targetPoint = engine::GetEntityOrigin(bot.cmd.targetEnt) +
                    Vec3{0.0f, 0.0f, (mins.z + maxs.z) * 0.5f};
            }
            hasAim = true;
            isCombatTarget = true;
        }
    }

    if (!hasAim && bot.cmd.hasAimTarget) {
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

    const float omega = std::clamp(bot.profile.aimSmoothness, 4.0f, 30.0f);
    const float maxRate = std::clamp(bot.profile.maxTurnRateDeg, 60.0f, 900.0f);
    const float factor = std::exp(-omega * dt);

    const float errPitch = WrapDeg(desiredAngles.x - bot.curAngles.x);
    const float errYaw = WrapDeg(desiredAngles.y - bot.curAngles.y);

    const auto stepAxis = [&](float& angle, float& vel, float err, float minVal, float maxVal, bool wrap) {
        const float accel = (omega * omega) * err - (2.0f * omega) * vel;
        vel = std::clamp(vel + accel * dt, -maxRate, maxRate);
        const float next = angle + vel * dt;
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
    const auto tr = engine::TraceHull(probeTop, probeTop - Vec3{0.0f, 0.0f, 134.0f}, 3, id, true);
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

    if (inWater && goal.z - origin.z > 48.0f && bot.stuckDuration >= 0.8f) {
        static constexpr float kWaterExitOffsets[8] = {
            0.0f, 28.0f, -28.0f, 58.0f, -58.0f, 92.0f, -92.0f, 145.0f
        };
        float bestScore = -1.0f;
        Vec3 bestDir{};
        for (const float offset : kWaterExitOffsets) {
            const Vec3 dir = Rotate2D(raw, offset);
            const Vec3 candidate = origin + dir * 96.0f;
            const auto lateral = engine::TraceHull(origin, candidate, 3, id, true);
            if (lateral.startSolid || lateral.allSolid || lateral.fraction < 0.80f) continue;
            const auto up = engine::TraceHull(candidate, candidate + Vec3{0.0f, 0.0f, 192.0f}, 3, id, true);
            if (up.startSolid || up.allSolid) continue;
            const float score = up.fraction * 2.0f + lateral.fraction;
            if (score > bestScore) {
                bestScore = score;
                bestDir = dir;
            }
        }
        if (bestScore > 0.0f) {
            bot.steerDir = bestDir;
            return;
        }
    }

    static constexpr float kOffsetsDeg[8] = {0.0f, 28.0f, -28.0f, 58.0f, -58.0f, 92.0f, -92.0f, 145.0f};
    std::array<float, 8> fractions{};
    for (int i = 0; i < 8; ++i) {
        const Vec3 dir = Rotate2D(raw, kOffsetsDeg[i]);
        const auto tr = engine::TraceHull(hullStart, hullStart + dir * probeDist, 1, id, true);
        fractions[i] = (tr.startSolid || tr.allSolid) ? 0.0f : tr.fraction;
    }

    bot.autoVentCrouch = false;
    if (fractions[0] < 0.75f) {
        const auto crouchTr = engine::TraceHull(crouchStart, crouchStart + raw * 64.0f, 3, id, true);
        const Vec3 headStart{origin.x, origin.y, floorZ + 56.0f};
        const auto headTr = engine::TraceHull(headStart, headStart + raw * 64.0f, 3, id, true);
        if (!crouchTr.startSolid && !crouchTr.allSolid && crouchTr.fraction > 0.80f &&
            (headTr.startSolid || headTr.allSolid || headTr.fraction < 0.80f)) {
            bot.autoVentCrouch = true;
        }
    }

    bot.stepJumpNeeded = false;
    bot.vaultHighBarrier = false;
    if (fractions[0] < 0.78f && !bot.autoVentCrouch) {
        struct VaultTier {
            float zOff;
            bool highBarrier;
            bool requiresDoubleJump;
        };
        static constexpr VaultTier kVaultTiers[4] = {
            {52.0f, false, false},
            {64.0f, false, false},
            {82.0f, true, false},
            {96.0f, true, true},
        };
        for (const auto& tier : kVaultTiers) {
            if (tier.requiresDoubleJump && !(bot.profile.allowDoubleJump && bot.cmd.doubleJump)) continue;
            const Vec3 vaultStart{origin.x, origin.y, floorZ + tier.zOff};
            const auto upTr = engine::TraceHull(crouchStart, vaultStart, 3, id, true);
            if (upTr.startSolid || upTr.allSolid || upTr.fraction < 0.95f) {
                break;
            }
            const auto overTr = engine::TraceHull(vaultStart, vaultStart + raw * 72.0f, 3, id, true);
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

    const bool checkDropOff = onGround && !inWater && !onLadder;
    const float dist2D = Vec3{goal.x - origin.x, goal.y - origin.y, 0.0f}.length2D();
    if (bot.cmd.narrowTraversal && checkDropOff) {
        const Vec3 left = Vec3{-raw.y, raw.x, 0.0f};
        const bool safeLeft = IsSafeFloorAt(id, origin, floorZ, left, 40.0f);
        const bool safeRight = IsSafeFloorAt(id, origin, floorZ, left * -1.0f, 40.0f);
        if (safeLeft != safeRight) {
            const float correction = safeLeft ? 24.0f : -24.0f;
            const Vec3 centered = Rotate2D(raw, correction);
            const auto corridor = engine::TraceHull(
                hullStart, hullStart + centered * probeDist, 3, id, true);
            if (!corridor.startSolid && !corridor.allSolid && corridor.fraction >= 0.85f) {
                bot.steerDir = centered;
                return;
            }
        }
    }
    if (fractions[0] >= 0.85f) {
        if (!checkDropOff || dist2D <= 16.0f || IsSafeFloorAt(id, origin, floorZ, raw, 44.0f)) {
            bot.steerDir = raw;
            return;
        }
        for (const float correction : {14.0f, -14.0f, 10.0f, -10.0f}) {
            const Vec3 dir = Rotate2D(raw, correction);
            const auto corridorTr = engine::TraceHull(
                hullStart, hullStart + dir * probeDist, 1, id, true);
            const bool corridorClear = !corridorTr.startSolid &&
                !corridorTr.allSolid && corridorTr.fraction >= 0.85f;
            if (corridorClear &&
                IsSafeFloorAt(id, origin, floorZ, dir, 28.0f) &&
                IsSafeFloorAt(id, origin, floorZ, dir, 52.0f)) {
                bot.steerDir = dir;
                return;
            }
        }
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

} // namespace reze::bots::bot_engine_internal

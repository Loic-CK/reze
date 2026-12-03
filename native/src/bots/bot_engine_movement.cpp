#include "bot_engine_internal.h"

namespace reze::bots::bot_engine_internal {

MovementInput SynthesizeMovementInput(BotSlot& bot, double now, const MovementContext& context) {
    MovementInput input;

    if (context.wantsMove && (context.moveDir.length2D() > 0.05f || context.onLadder || context.inWater)) {
        const float yawRad = bot.curAngles.y * kDeg2Rad;
        const float fx = std::cos(yawRad);
        const float fy = std::sin(yawRad);
        const float rx = std::sin(yawRad);
        const float ry = -std::cos(yawRad);

        if (context.onLadder) {
            input.forwardMove = kMoveInputMag;
            input.buttons |= kInForward;
        } else {
            const float moveScale = bot.cmd.narrowTraversal ? 0.85f : 1.0f;
            const float fDot = context.moveDir.x * fx + context.moveDir.y * fy;
            const float rDot = context.moveDir.x * rx + context.moveDir.y * ry;
            input.forwardMove = fDot * kMoveInputMag * moveScale;
            input.sideMove = rDot * kMoveInputMag * moveScale;
            if (input.forwardMove > 40.0f) input.buttons |= kInForward;
            else if (input.forwardMove < -40.0f) input.buttons |= kInBack;
            if (input.sideMove > 40.0f) input.buttons |= kInMoveRight;
            else if (input.sideMove < -40.0f) input.buttons |= kInMoveLeft;
        }

        if (context.inWater) {
            const float dz = bot.cmd.moveGoal.z - context.origin.z;
            if (context.waterLevel >= 3 || dz > 16.0f) {
                input.upMove = 250.0f;
                input.buttons |= kInJump;
            }
        }
    }

    bool crouch = bot.cmd.crouch || bot.autoVentCrouch ||
        context.activeMode == BotMoveMode::CrouchVent;
    if (context.wantsMove && !context.ridingVehicle && !context.onLadder && !context.inWater &&
        !context.onGround && context.hasEffectiveGoal) {
        const float dist2D = Vec3{
            context.effectiveGoal.x - context.origin.x,
            context.effectiveGoal.y - context.origin.y,
            0.0f}.length2D();
        if (now < bot.vaultUntil ||
            (context.effectiveGoal.z - context.origin.z > 20.0f && dist2D < 140.0f)) {
            crouch = true;
        }
    }
    if (bot.cmd.crouchOnKnockback && bot.profile.allowCrouchOnKb && context.moveDir.length2D() > 0.1f) {
        const float pushDot =
            context.velocity.x * context.moveDir.x + context.velocity.y * context.moveDir.y;
        if (pushDot < -45.0f) {
            bot.crouchKbUntil = now + kCrouchKbHoldSec;
        }
    }
    if (now < bot.crouchKbUntil) {
        crouch = true;
    }
    if (bot.stuckDuration >= 1.2 && bot.stuckDuration < 2.2 &&
        (!context.onGround || !bot.stepJumpNeeded)) {
        const double phase = std::fmod(now, 0.6);
        if (phase < 0.30) crouch = true;
    }
    if (crouch && !context.onLadder) {
        input.buttons |= kInDuck;
    }

    if (!context.frozen && !context.onLadder && !context.inWater && !context.ridingVehicle) {
        const bool wantTakeoffJump = bot.cmd.jump || bot.stepJumpNeeded ||
            (bot.stuckDuration >= 1.2 && bot.stuckDuration < 2.2 && std::fmod(now, 0.7) < 0.12);

        if (context.onGround) {
            bot.doubleJumpReleasedInAir = false;
            if (now >= bot.jumpPressUntil) bot.doubleJumpPending = false;
            if (wantTakeoffJump && now >= bot.nextJumpAt) {
                bot.nextJumpAt = now + kJumpCooldownSec;
                bot.jumpPressUntil = now + 0.10;
                const bool highLedge =
                    context.wantsMove && context.hasEffectiveGoal &&
                    (context.effectiveGoal.z - context.origin.z > 44.0f) &&
                    Vec3{
                        context.effectiveGoal.x - context.origin.x,
                        context.effectiveGoal.y - context.origin.y,
                        0.0f}.length2D() < 120.0f;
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
                bot.jumpPressUntil = 0.0;
                bot.doubleJumpReleasedInAir = true;
            } else if (context.velocity.z <= 85.0f) {
                bot.jumpPressUntil = now + 0.08;
                bot.doubleJumpPending = false;
            }
        }

        if (now < bot.jumpPressUntil) {
            input.buttons |= kInJump;
        }
    }

    input.crouching = crouch;
    return input;
}

} // namespace reze::bots::bot_engine_internal

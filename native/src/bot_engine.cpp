// ReZE Native — 60 Hz Native Bot Engine & Fake-Client Motor (pure C++20)
//
// The engine and its private modules depend only on "engine_api.h" and
// standard C++20 headers: they never touch HLSDK / ReHLDS / ReGameDLL /
// Metamod / QuickJS. All engine interaction goes through the frozen
// `reze::engine` contract:
//   - Staggered 60 Hz `RunPlayerMove` input synthesis
//   - Critically damped aim spring with micro-noise & reaction delay
//   - 8-ray hull whisker steering (~12 Hz cached) + low-step/vent probes
//   - Knife-run sprinting, backpedal-shoot projection, ladders, swimming
//   - Selective double-jump, crouch-on-knockback, and progressive unstuck

#include "bots/bot_engine_internal.h"

namespace reze::bots {

namespace {

using namespace bot_engine_internal;

struct BotEngineState {
    std::array<BotSlot, kMaxPlayers + 1> slots{};
    double lastGlobalTick = 0.0;
};

BotEngineState g_engineState{};
auto& g_slots = g_engineState.slots;
auto& g_lastGlobalTick = g_engineState.lastGlobalTick;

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

    MovementContext movementContext{
        origin,
        vel,
        moveDir,
        effectiveGoal,
        activeMode,
        frozen,
        wantsMove,
        ridingVehicle,
        hasEffectiveGoal,
        onGround,
        onLadder,
        inWater,
        waterLevel,
    };
    MovementInput input = SynthesizeMovementInput(bot, now, movementContext);

    if (bot.cmd.use) {
        input.buttons |= kInUse;
    }

    input.buttons = ApplyWeaponInput(
        bot, now, frozen, selectedWeaponReady, activeWeaponId, activeWeaponEnt,
        aimErrorDeg, input.buttons);
    const bool firingNow = (input.buttons & (kInAttack | kInAttack2)) != 0;

    engine::RunPlayerMove(id, bot.curAngles, input.forwardMove, input.sideMove, input.upMove, input.buttons, 0, msec);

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
    bot.state.crouching = input.crouching;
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

#ifndef REZE_BOT_SPLIT_BUILD
#include "bots/bot_engine_steering.cpp"
#include "bots/bot_engine_weapons.cpp"
#include "bots/bot_engine_movement.cpp"
#endif

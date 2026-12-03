#include "js_bindings/internal.h"

namespace reze::vm_internal {

bots::BotMoveMode ParseBotMoveMode(JSContext* ctx, JSValueConst val) {
    const std::string s = ToStdString(ctx, val, "idle");
    if (s == "run_to") return bots::BotMoveMode::RunTo;
    if (s == "backpedal_shoot") return bots::BotMoveMode::BackpedalShoot;
    if (s == "hold") return bots::BotMoveMode::Hold;
    if (s == "climb_ladder") return bots::BotMoveMode::ClimbLadder;
    if (s == "swim") return bots::BotMoveMode::Swim;
    if (s == "crouch_vent") return bots::BotMoveMode::CrouchVent;
    if (s == "ride_entity") return bots::BotMoveMode::RideEntity;
    return bots::BotMoveMode::Idle;
}

const char* BotMoveModeToString(bots::BotMoveMode m) {
    switch (m) {
        case bots::BotMoveMode::RunTo: return "run_to";
        case bots::BotMoveMode::BackpedalShoot: return "backpedal_shoot";
        case bots::BotMoveMode::Hold: return "hold";
        case bots::BotMoveMode::ClimbLadder: return "climb_ladder";
        case bots::BotMoveMode::Swim: return "swim";
        case bots::BotMoveMode::CrouchVent: return "crouch_vent";
        case bots::BotMoveMode::RideEntity: return "ride_entity";
        case bots::BotMoveMode::Idle:
        default: return "idle";
    }
}

bots::BotWeaponPref ParseBotWeaponPref(JSContext* ctx, JSValueConst val) {
    const std::string s = ToStdString(ctx, val, "auto");
    if (s == "primary") return bots::BotWeaponPref::Primary;
    if (s == "secondary") return bots::BotWeaponPref::Secondary;
    if (s == "knife") return bots::BotWeaponPref::Knife;
    if (s == "grenade") return bots::BotWeaponPref::Grenade;
    return bots::BotWeaponPref::Auto;
}

void ReadBotProfileConfig(JSContext* ctx, JSValueConst o, bots::BotProfileConfig& p) {
    if (!JS_IsObject(o)) return;
    p.maxTurnRateDeg = static_cast<float>(GetPropDouble(ctx, o, "maxTurnRateDeg", p.maxTurnRateDeg));
    p.aimSmoothness = static_cast<float>(GetPropDouble(ctx, o, "aimSmoothness", p.aimSmoothness));
    p.aimNoiseDeg = static_cast<float>(GetPropDouble(ctx, o, "aimNoiseDeg", p.aimNoiseDeg));
    p.reactionSec = static_cast<float>(GetPropDouble(ctx, o, "reactionSec", p.reactionSec));
    p.burstDurationSec = static_cast<float>(GetPropDouble(ctx, o, "burstDurationSec", p.burstDurationSec));
    p.burstPauseSec = static_cast<float>(GetPropDouble(ctx, o, "burstPauseSec", p.burstPauseSec));
    p.allowDoubleJump = GetPropBool(ctx, o, "allowDoubleJump", p.allowDoubleJump);
    p.allowCrouchOnKb = GetPropBool(ctx, o, "allowCrouchOnKb", p.allowCrouchOnKb);
    p.allowKnifeSprint = GetPropBool(ctx, o, "allowKnifeSprint", p.allowKnifeSprint);
}

JSValue Bots_create(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    if (argc < 1) return JS_NewInt32(ctx, 0);
    const std::string name = ToStdString(ctx, argv[0]);
    if (name.empty()) return JS_NewInt32(ctx, 0);

    CsTeam team = CsTeam::CT;
    bool respawn = false;
    bots::BotProfileConfig profile{};
    if (argc >= 2 && JS_IsObject(argv[1])) {
        JSValueConst o = argv[1];
        const int rawTeam = GetPropInt(ctx, o, "team", static_cast<int>(CsTeam::CT));
        if (rawTeam >= static_cast<int>(CsTeam::Unassigned) && rawTeam <= static_cast<int>(CsTeam::Spectator)) {
            team = static_cast<CsTeam>(rawTeam);
        }
        respawn = GetPropBool(ctx, o, "respawn", false);
        JSValue profVal = JS_GetPropertyStr(ctx, o, "profile");
        if (JS_IsObject(profVal)) {
            ReadBotProfileConfig(ctx, profVal, profile);
        }
        JS_FreeValue(ctx, profVal);
    }
    return JS_NewInt32(ctx, bots::Create(name, team, profile, respawn));
}

JSValue Bots_kick(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    const int id = argc >= 1 ? ToInt32(ctx, argv[0], 0) : 0;
    const std::string reason = argc >= 2 ? ToStdString(ctx, argv[1], "Removed") : "Removed";
    return JS_NewBool(ctx, bots::Kick(id, reason.c_str()));
}

JSValue Bots_kickAll(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    const std::string reason = argc >= 1 ? ToStdString(ctx, argv[0], "Cleanup") : "Cleanup";
    bots::KickAll(reason.c_str());
    return JS_UNDEFINED;
}

JSValue Bots_isManaged(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    const int id = argc >= 1 ? ToInt32(ctx, argv[0], 0) : 0;
    return JS_NewBool(ctx, bots::IsManaged(id));
}

JSValue Bots_list(JSContext* ctx, JSValueConst /*tv*/, int /*argc*/, JSValueConst* /*argv*/) {
    const auto ids = bots::ListManaged();
    JSValue arr = JS_NewArray(ctx);
    for (size_t i = 0; i < ids.size(); ++i) {
        JS_SetPropertyUint32(ctx, arr, static_cast<uint32_t>(i), JS_NewInt32(ctx, ids[i]));
    }
    return arr;
}

JSValue Bots_count(JSContext* ctx, JSValueConst /*tv*/, int /*argc*/, JSValueConst* /*argv*/) {
    return JS_NewInt32(ctx, bots::CountManaged());
}

JSValue Bots_setProfile(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    const int id = argc >= 1 ? ToInt32(ctx, argv[0], 0) : 0;
    bots::BotProfileConfig profile{};
    if (argc >= 2 && JS_IsObject(argv[1])) {
        ReadBotProfileConfig(ctx, argv[1], profile);
    }
    return JS_NewBool(ctx, bots::SetProfile(id, profile));
}

JSValue Bots_setCommand(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    const int id = argc >= 1 ? ToInt32(ctx, argv[0], 0) : 0;
    bots::BotCommand cmd{};
    if (argc >= 2 && JS_IsObject(argv[1])) {
        JSValueConst o = argv[1];
        JSValue v = JS_GetPropertyStr(ctx, o, "mode");
        cmd.mode = ParseBotMoveMode(ctx, v);
        JS_FreeValue(ctx, v);

        v = JS_GetPropertyStr(ctx, o, "moveGoal");
        const bool hasMoveGoalProp = JS_IsObject(v);
        if (hasMoveGoalProp) ReadVec3Object(ctx, v, cmd.moveGoal);
        JS_FreeValue(ctx, v);
        cmd.hasMoveGoal = GetPropBool(ctx, o, "hasMoveGoal", hasMoveGoalProp);

        v = JS_GetPropertyStr(ctx, o, "aimTarget");
        const bool hasAimTargetProp = JS_IsObject(v);
        if (hasAimTargetProp) ReadVec3Object(ctx, v, cmd.aimTarget);
        JS_FreeValue(ctx, v);
        cmd.hasAimTarget = GetPropBool(ctx, o, "hasAimTarget", hasAimTargetProp);

        cmd.targetEnt = GetPropInt(ctx, o, "targetEnt", 0);
        cmd.rideEnt = GetPropInt(ctx, o, "rideEnt", 0);
        cmd.fire = GetPropBool(ctx, o, "fire", false);
        cmd.altFire = GetPropBool(ctx, o, "altFire", false);
        cmd.crouch = GetPropBool(ctx, o, "crouch", false);
        cmd.jump = GetPropBool(ctx, o, "jump", false);
        cmd.doubleJump = GetPropBool(ctx, o, "doubleJump", false);
        cmd.use = GetPropBool(ctx, o, "use", false);
        cmd.reload = GetPropBool(ctx, o, "reload", false);
        cmd.narrowTraversal = GetPropBool(ctx, o, "narrowTraversal", false);
        cmd.sprintKnifeAllowed = GetPropBool(ctx, o, "sprintKnifeAllowed", true);
        cmd.crouchOnKnockback = GetPropBool(ctx, o, "crouchOnKnockback", false);

        v = JS_GetPropertyStr(ctx, o, "weaponPref");
        cmd.weaponPref = ParseBotWeaponPref(ctx, v);
        JS_FreeValue(ctx, v);

        v = JS_GetPropertyStr(ctx, o, "grenadeClass");
        if (!JS_IsUndefined(v) && !JS_IsNull(v)) {
            cmd.grenadeClass = ToStdString(ctx, v);
        }
        JS_FreeValue(ctx, v);
    }
    return JS_NewBool(ctx, bots::SetCommand(id, cmd));
}

JSValue Bots_getState(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    const int id = argc >= 1 ? ToInt32(ctx, argv[0], 0) : 0;
    bots::BotState st{};
    if (!bots::GetState(id, st)) return JS_NULL;
    JSValue obj = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, obj, "managed", JS_NewBool(ctx, st.managed));
    JS_SetPropertyStr(ctx, obj, "alive", JS_NewBool(ctx, st.alive));
    JS_SetPropertyStr(ctx, obj, "activeMode", JS_NewString(ctx, BotMoveModeToString(st.activeMode)));
    JS_SetPropertyStr(ctx, obj, "origin", MakeVec3Object(ctx, st.origin));
    JS_SetPropertyStr(ctx, obj, "velocity", MakeVec3Object(ctx, st.velocity));
    JS_SetPropertyStr(ctx, obj, "viewAngles", MakeVec3Object(ctx, st.viewAngles));
    JS_SetPropertyStr(ctx, obj, "speed2D", JS_NewFloat64(ctx, st.speed2D));
    JS_SetPropertyStr(ctx, obj, "stuckTime", JS_NewFloat64(ctx, st.stuckTime));
    JS_SetPropertyStr(ctx, obj, "activeWeaponId", JS_NewInt32(ctx, st.activeWeaponId));
    JS_SetPropertyStr(ctx, obj, "groundEntity", JS_NewInt32(ctx, st.groundEntity));
    JS_SetPropertyStr(ctx, obj, "onGround", JS_NewBool(ctx, st.onGround));
    JS_SetPropertyStr(ctx, obj, "onLadder", JS_NewBool(ctx, st.onLadder));
    JS_SetPropertyStr(ctx, obj, "inWater", JS_NewBool(ctx, st.inWater));
    JS_SetPropertyStr(ctx, obj, "crouching", JS_NewBool(ctx, st.crouching));
    JS_SetPropertyStr(ctx, obj, "firing", JS_NewBool(ctx, st.firing));
    JS_SetPropertyStr(ctx, obj, "commandExpired", JS_NewBool(ctx, st.commandExpired));
    JS_SetPropertyStr(ctx, obj, "targetVisible", JS_NewBool(ctx, st.targetVisible));
    JS_SetPropertyStr(ctx, obj, "aimingOnTarget", JS_NewBool(ctx, st.aimingOnTarget));
    JS_SetPropertyStr(ctx, obj, "aimErrorDeg", JS_NewFloat64(ctx, st.aimErrorDeg));
    return obj;
}

const char* NavActionKindToString(bot_nav::NavActionKind k) {
    switch (k) {
        case bot_nav::NavActionKind::Break: return "break";
        case bot_nav::NavActionKind::Press: return "press";
        case bot_nav::NavActionKind::Board: return "board";
        case bot_nav::NavActionKind::Ride: return "ride";
        case bot_nav::NavActionKind::Teleport: return "teleport";
        case bot_nav::NavActionKind::WaitOpen: return "wait_open";
        case bot_nav::NavActionKind::MoveTo:
        default: return "move_to";
    }
}

JSValue MakeWorldSnapshotObject(JSContext* ctx, const bot_world::WorldSnapshot& s) {
    JSValue root = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, root, "mapName", JS_NewString(ctx, s.mapName.c_str()));
    JS_SetPropertyStr(ctx, root, "pollTime", JS_NewFloat64(ctx, s.pollTime));
    JS_SetPropertyStr(ctx, root, "valid", JS_NewBool(ctx, s.valid));

    JSValue doors = JS_NewArray(ctx);
    for (size_t i = 0; i < s.doors.size(); ++i) {
        const auto& d = s.doors[i];
        JSValue o = JS_NewObject(ctx);
        JS_SetPropertyStr(ctx, o, "bspIndex", JS_NewInt32(ctx, d.bspIndex));
        JS_SetPropertyStr(ctx, o, "entId", JS_NewInt32(ctx, d.entId));
        JS_SetPropertyStr(ctx, o, "classname", JS_NewString(ctx, d.classname.c_str()));
        JS_SetPropertyStr(ctx, o, "targetname", JS_NewString(ctx, d.targetname.c_str()));
        JS_SetPropertyStr(ctx, o, "center", MakeVec3Object(ctx, d.center));
        JS_SetPropertyStr(ctx, o, "absMin", MakeVec3Object(ctx, d.absMin));
        JS_SetPropertyStr(ctx, o, "absMax", MakeVec3Object(ctx, d.absMax));
        JS_SetPropertyStr(ctx, o, "solid", JS_NewInt32(ctx, d.solid));
        JS_SetPropertyStr(ctx, o, "toggleState", JS_NewInt32(ctx, d.toggleState));
        JS_SetPropertyStr(ctx, o, "startOpen", JS_NewBool(ctx, d.startOpen));
        JS_SetPropertyStr(ctx, o, "toggleable", JS_NewBool(ctx, d.toggleable));
        JS_SetPropertyStr(ctx, o, "useOnly", JS_NewBool(ctx, d.useOnly));
        JS_SetPropertyStr(ctx, o, "passable", JS_NewBool(ctx, d.passable));
        JS_SetPropertyStr(ctx, o, "isOpen", JS_NewBool(ctx, d.isOpen));
        JS_SetPropertyStr(ctx, o, "isBlocking", JS_NewBool(ctx, d.isBlocking));
        JS_SetPropertyStr(ctx, o, "isMoving", JS_NewBool(ctx, d.isMoving));
        JS_SetPropertyStr(ctx, o, "activators", MakeBspActivatorArray(ctx, d.activators));
        JS_SetPropertyUint32(ctx, doors, static_cast<uint32_t>(i), o);
    }
    JS_SetPropertyStr(ctx, root, "doors", doors);

    JSValue breakables = JS_NewArray(ctx);
    for (size_t i = 0; i < s.breakables.size(); ++i) {
        const auto& b = s.breakables[i];
        JSValue o = JS_NewObject(ctx);
        JS_SetPropertyStr(ctx, o, "bspIndex", JS_NewInt32(ctx, b.bspIndex));
        JS_SetPropertyStr(ctx, o, "entId", JS_NewInt32(ctx, b.entId));
        JS_SetPropertyStr(ctx, o, "targetname", JS_NewString(ctx, b.targetname.c_str()));
        JS_SetPropertyStr(ctx, o, "center", MakeVec3Object(ctx, b.center));
        JS_SetPropertyStr(ctx, o, "absMin", MakeVec3Object(ctx, b.absMin));
        JS_SetPropertyStr(ctx, o, "absMax", MakeVec3Object(ctx, b.absMax));
        JS_SetPropertyStr(ctx, o, "health", JS_NewFloat64(ctx, b.health));
        JS_SetPropertyStr(ctx, o, "maxHealth", JS_NewFloat64(ctx, b.maxHealth));
        JS_SetPropertyStr(ctx, o, "solid", JS_NewInt32(ctx, b.solid));
        JS_SetPropertyStr(ctx, o, "triggerOnly", JS_NewBool(ctx, b.triggerOnly));
        JS_SetPropertyStr(ctx, o, "kind", JS_NewString(ctx, BspBreakableKindToString(b.kind)));
        JS_SetPropertyStr(ctx, o, "isBroken", JS_NewBool(ctx, b.isBroken));
        JS_SetPropertyStr(ctx, o, "isBlocking", JS_NewBool(ctx, b.isBlocking));
        JS_SetPropertyStr(ctx, o, "activators", MakeBspActivatorArray(ctx, b.activators));
        JS_SetPropertyUint32(ctx, breakables, static_cast<uint32_t>(i), o);
    }
    JS_SetPropertyStr(ctx, root, "breakables", breakables);

    JSValue vehicles = JS_NewArray(ctx);
    for (size_t i = 0; i < s.vehicles.size(); ++i) {
        const auto& v = s.vehicles[i];
        JSValue o = JS_NewObject(ctx);
        JS_SetPropertyStr(ctx, o, "bspIndex", JS_NewInt32(ctx, v.bspIndex));
        JS_SetPropertyStr(ctx, o, "entId", JS_NewInt32(ctx, v.entId));
        JS_SetPropertyStr(ctx, o, "classname", JS_NewString(ctx, v.classname.c_str()));
        JS_SetPropertyStr(ctx, o, "targetname", JS_NewString(ctx, v.targetname.c_str()));
        JS_SetPropertyStr(ctx, o, "boardingOrigin", MakeVec3Object(ctx, v.boardingOrigin));
        JS_SetPropertyStr(ctx, o, "finalDestination", MakeVec3Object(ctx, v.finalDestination));
        JS_SetPropertyStr(ctx, o, "liveOrigin", MakeVec3Object(ctx, v.liveOrigin));
        JS_SetPropertyStr(ctx, o, "velocity", MakeVec3Object(ctx, v.velocity));
        JS_SetPropertyStr(ctx, o, "safeDeckWorldMin", MakeVec3Object(ctx, v.safeDeckWorldMin));
        JS_SetPropertyStr(ctx, o, "safeDeckWorldMax", MakeVec3Object(ctx, v.safeDeckWorldMax));
        JS_SetPropertyStr(ctx, o, "boardPoint", MakeVec3Object(ctx, v.boardPoint));
        JS_SetPropertyStr(ctx, o, "speed", JS_NewFloat64(ctx, v.speed));
        JS_SetPropertyStr(ctx, o, "totalTravelDist", JS_NewFloat64(ctx, v.totalTravelDist));
        JS_SetPropertyStr(ctx, o, "isEscapeVehicle", JS_NewBool(ctx, v.isEscapeVehicle));
        JS_SetPropertyStr(ctx, o, "valid", JS_NewBool(ctx, v.valid));
        JS_SetPropertyStr(ctx, o, "isMoving", JS_NewBool(ctx, v.isMoving));
        JS_SetPropertyStr(ctx, o, "hasDeparted", JS_NewBool(ctx, v.hasDeparted));
        JS_SetPropertyStr(ctx, o, "atStop", JS_NewBool(ctx, v.atStop));
        JS_SetPropertyStr(ctx, o, "reachedDestination", JS_NewBool(ctx, v.reachedDestination));
        JS_SetPropertyStr(ctx, o, "nearestWaypointIdx", JS_NewInt32(ctx, v.nearestWaypointIdx));
        JS_SetPropertyStr(ctx, o, "activators", MakeBspActivatorArray(ctx, v.activators));
        JS_SetPropertyUint32(ctx, vehicles, static_cast<uint32_t>(i), o);
    }
    JS_SetPropertyStr(ctx, root, "vehicles", vehicles);

    JSValue teleports = JS_NewArray(ctx);
    for (size_t i = 0; i < s.teleports.size(); ++i) {
        const auto& t = s.teleports[i];
        JSValue o = JS_NewObject(ctx);
        JS_SetPropertyStr(ctx, o, "triggerBspIndex", JS_NewInt32(ctx, t.triggerBspIndex));
        JS_SetPropertyStr(ctx, o, "entId", JS_NewInt32(ctx, t.entId));
        JS_SetPropertyStr(ctx, o, "targetname", JS_NewString(ctx, t.targetname.c_str()));
        JS_SetPropertyStr(ctx, o, "destName", JS_NewString(ctx, t.destName.c_str()));
        JS_SetPropertyStr(ctx, o, "triggerOrigin", MakeVec3Object(ctx, t.triggerOrigin));
        JS_SetPropertyStr(ctx, o, "destOrigin", MakeVec3Object(ctx, t.destOrigin));
        JS_SetPropertyStr(ctx, o, "hasDestination", JS_NewBool(ctx, t.hasDestination));
        JS_SetPropertyStr(ctx, o, "isActive", JS_NewBool(ctx, t.isActive));
        JS_SetPropertyUint32(ctx, teleports, static_cast<uint32_t>(i), o);
    }
    JS_SetPropertyStr(ctx, root, "teleports", teleports);

    JSValue buttons = JS_NewArray(ctx);
    for (size_t i = 0; i < s.buttons.size(); ++i) {
        const auto& b = s.buttons[i];
        JSValue o = JS_NewObject(ctx);
        JS_SetPropertyStr(ctx, o, "bspIndex", JS_NewInt32(ctx, b.bspIndex));
        JS_SetPropertyStr(ctx, o, "entId", JS_NewInt32(ctx, b.entId));
        JS_SetPropertyStr(ctx, o, "classname", JS_NewString(ctx, b.classname.c_str()));
        JS_SetPropertyStr(ctx, o, "targetname", JS_NewString(ctx, b.targetname.c_str()));
        JS_SetPropertyStr(ctx, o, "target", JS_NewString(ctx, b.target.c_str()));
        JS_SetPropertyStr(ctx, o, "position", MakeVec3Object(ctx, b.position));
        JS_SetPropertyStr(ctx, o, "method", JS_NewString(ctx, BspActivationMethodToString(b.method)));
        JS_SetPropertyStr(ctx, o, "waitSec", JS_NewFloat64(ctx, b.waitSec));
        JS_SetPropertyStr(ctx, o, "delaySec", JS_NewFloat64(ctx, b.delaySec));
        JS_SetPropertyStr(ctx, o, "onCooldown", JS_NewBool(ctx, b.onCooldown));
        JS_SetPropertyStr(ctx, o, "isUsable", JS_NewBool(ctx, b.isUsable));
        JS_SetPropertyStr(ctx, o, "targetBspIndices", MakeIntArray(ctx, b.targetBspIndices));
        JS_SetPropertyUint32(ctx, buttons, static_cast<uint32_t>(i), o);
    }
    JS_SetPropertyStr(ctx, root, "buttons", buttons);
    return root;
}

JSValue MakeNavPlanObject(JSContext* ctx, const bot_nav::NavPlanResult& plan) {
    JSValue root = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, root, "valid", JS_NewBool(ctx, plan.valid));
    JS_SetPropertyStr(ctx, root, "partial", JS_NewBool(ctx, plan.partial));
    JS_SetPropertyStr(ctx, root, "totalCost", JS_NewFloat64(ctx, plan.totalCost));

    JSValue wps = JS_NewArray(ctx);
    for (size_t i = 0; i < plan.waypoints.size(); ++i) {
        JS_SetPropertyUint32(ctx, wps, static_cast<uint32_t>(i), MakeVec3Object(ctx, plan.waypoints[i]));
    }
    JS_SetPropertyStr(ctx, root, "waypoints", wps);
    static constexpr const char* kinds[] = {"walk", "jump", "double_jump", "crouch", "ladder", "swim",
                                            "door", "breakable", "vehicle", "teleport"};
    JSValue moves = JS_NewArray(ctx);
    for (size_t i = 0; i < plan.waypointKinds.size(); ++i) {
        const int kind = static_cast<int>(plan.waypointKinds[i]);
        JS_SetPropertyUint32(ctx, moves, static_cast<uint32_t>(i),
                            JS_NewString(ctx, kind >= 0 && kind < 10 ? kinds[kind] : "walk"));
    }
    JS_SetPropertyStr(ctx, root, "waypointKinds", moves);
    JSValue narrow = JS_NewArray(ctx);
    for (size_t i = 0; i < plan.waypointNarrow.size(); ++i) {
        JS_SetPropertyUint32(ctx, narrow, static_cast<uint32_t>(i),
                            JS_NewBool(ctx, plan.waypointNarrow[i]));
    }
    JS_SetPropertyStr(ctx, root, "waypointNarrow", narrow);

    JSValue sgs = JS_NewArray(ctx);
    for (size_t i = 0; i < plan.subGoals.size(); ++i) {
        const auto& sg = plan.subGoals[i];
        JSValue o = JS_NewObject(ctx);
        JS_SetPropertyStr(ctx, o, "action", JS_NewString(ctx, NavActionKindToString(sg.action)));
        JS_SetPropertyStr(ctx, o, "entId", JS_NewInt32(ctx, sg.entId));
        JS_SetPropertyStr(ctx, o, "bspIndex", JS_NewInt32(ctx, sg.bspIndex));
        JS_SetPropertyStr(ctx, o, "position", MakeVec3Object(ctx, sg.position));
        JS_SetPropertyStr(ctx, o, "activationMethod", JS_NewString(ctx, BspActivationMethodToString(sg.activationMethod)));
        JS_SetPropertyStr(ctx, o, "estimatedCost", JS_NewFloat64(ctx, sg.estimatedCost));
        JS_SetPropertyStr(ctx, o, "label", JS_NewString(ctx, sg.label.c_str()));
        JS_SetPropertyUint32(ctx, sgs, static_cast<uint32_t>(i), o);
    }
    JS_SetPropertyStr(ctx, root, "subGoals", sgs);
    return root;
}

void ReadNavQueryOptions(JSContext* ctx, JSValueConst o, bot_nav::NavQueryOptions& opts) {
    if (!JS_IsObject(o)) return;
    opts.stage = GetPropInt(ctx, o, "stage", opts.stage);
    opts.isZombie = GetPropBool(ctx, o, "isZombie", opts.isZombie);
    opts.preferFlank = GetPropBool(ctx, o, "preferFlank", opts.preferFlank);
    opts.preferWaterEdges = GetPropBool(ctx, o, "preferWaterEdges", opts.preferWaterEdges);
    opts.allowTeleports = GetPropBool(ctx, o, "allowTeleports", opts.allowTeleports);
    opts.allowVehicles = GetPropBool(ctx, o, "allowVehicles", opts.allowVehicles);
    opts.allowDoubleJump = GetPropBool(ctx, o, "allowDoubleJump", opts.allowDoubleJump);
    opts.botDps = static_cast<float>(GetPropDouble(ctx, o, "botDps", opts.botDps));
    opts.maxSubGoalDepth = GetPropInt(ctx, o, "maxSubGoalDepth", opts.maxSubGoalDepth);
    opts.currentGroundEnt = GetPropInt(ctx, o, "currentGroundEnt", opts.currentGroundEnt);
}

JSValue Bots_getWorldSnapshot(JSContext* ctx, JSValueConst /*tv*/, int /*argc*/, JSValueConst* /*argv*/) {
    return MakeWorldSnapshotObject(ctx, bot_world::GetSnapshot());
}

JSValue Bots_configureLearning(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    if (argc < 1 || !JS_IsObject(argv[0])) return JS_ThrowTypeError(ctx, "learning config object required");
    bot_telemetry::Config config;
    config.enabled = GetPropBool(ctx, argv[0], "enabled", true);
    config.influenceNav = GetPropBool(ctx, argv[0], "influenceNav", true);
    config.maxNodes = GetPropInt(ctx, argv[0], "maxNodes", 2500);
    config.maxEdges = GetPropInt(ctx, argv[0], "maxEdges", 8000);
    config.sessionDecay = static_cast<float>(GetPropDouble(ctx, argv[0], "sessionDecay", 0.985));
    if (!bot_telemetry::Configure(config)) return JS_ThrowRangeError(ctx, "invalid learning limits or decay");
    return JS_UNDEFINED;
}

JSValue Bots_setLearningContext(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    int stage = 0;
    if (argc < 2 || JS_ToInt32(ctx, &stage, argv[0]) < 0) return JS_ThrowTypeError(ctx, "stage and active required");
    if (stage < 0 || stage > 4096) return JS_ThrowRangeError(ctx, "stage must be in 0..4096");
    bot_telemetry::SetContext(stage, JS_ToBool(ctx, argv[1]) > 0);
    return JS_UNDEFINED;
}

JSValue Bots_beginLearningRound(JSContext*, JSValueConst, int, JSValueConst*) {
    bot_telemetry::BeginRound();
    return JS_UNDEFINED;
}

JSValue Bots_invalidatePlayerLearning(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    int id = 0;
    if (argc < 1 || JS_ToInt32(ctx, &id, argv[0]) < 0 || id < 1 || id > kMaxPlayers)
        return JS_ThrowRangeError(ctx, "player must be in 1..32");
    bot_telemetry::InvalidatePlayer(id);
    return JS_UNDEFINED;
}

JSValue Bots_setPlayerTrust(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    int id = 0;
    double weight = 0;
    if (argc < 2 || JS_ToInt32(ctx, &id, argv[0]) < 0 || JS_ToFloat64(ctx, &weight, argv[1]) < 0)
        return JS_ThrowTypeError(ctx, "player id and trust weight required");
    const bool rehabilitate = argc > 2 && JS_ToBool(ctx, argv[2]) > 0;
    if (!bot_telemetry::SetPlayerTrust(id, static_cast<float>(weight), rehabilitate))
        return JS_ThrowRangeError(ctx, "trust requires a real player and a finite weight in 0..2.5");
    return JS_UNDEFINED;
}

JSValue Bots_recordOutcome(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    int id = 0;
    Vec3 pos{}, aim{};
    if (argc < 5 || JS_ToInt32(ctx, &id, argv[0]) < 0 ||
        !ReadVec3Object(ctx, argv[2], pos) || !ReadVec3Object(ctx, argv[3], aim))
        return JS_ThrowTypeError(ctx, "recordOutcome requires player, kind, position, aim, success");
    const auto kind = ToStdString(ctx, argv[1]);
    bot_telemetry::Outcome outcome;
    if (kind == "defend") outcome = bot_telemetry::Outcome::Defend;
    else if (kind == "grenade") outcome = bot_telemetry::Outcome::Grenade;
    else if (kind == "denial") outcome = bot_telemetry::Outcome::Denial;
    else if (kind == "hazard") outcome = bot_telemetry::Outcome::Hazard;
    else return JS_ThrowRangeError(ctx, "unknown learning outcome");
    bot_telemetry::RecordOutcome(id, outcome, pos, aim, JS_ToBool(ctx, argv[4]) > 0);
    return JS_UNDEFINED;
}

JSValue Bots_getTacticalHint(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    Vec3 origin{};
    int stage = 0;
    if (argc < 3 || !ReadVec3Object(ctx, argv[0], origin) || JS_ToInt32(ctx, &stage, argv[1]) < 0)
        return JS_ThrowTypeError(ctx, "origin, stage and isZombie required");
    const auto h = bot_telemetry::GetTacticalHint(origin, stage, JS_ToBool(ctx, argv[2]) > 0);
    if (!h.valid) return JS_NULL;
    JSValue obj = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, obj, "position", MakeVec3Object(ctx, h.position));
    JS_SetPropertyStr(ctx, obj, "aim", MakeVec3Object(ctx, h.aim));
    JS_SetPropertyStr(ctx, obj, "defendWeight", JS_NewFloat64(ctx, h.defendWeight));
    JS_SetPropertyStr(ctx, obj, "grenadeWeight", JS_NewFloat64(ctx, h.grenadeWeight));
    JS_SetPropertyStr(ctx, obj, "denialWeight", JS_NewFloat64(ctx, h.denialWeight));
    JS_SetPropertyStr(ctx, obj, "griefPenalty", JS_NewFloat64(ctx, h.griefPenalty));
    return obj;
}

JSValue Bots_resetMapGraph(JSContext*, JSValueConst, int, JSValueConst*) {
    bot_telemetry::ResetMapGraph();
    return JS_UNDEFINED;
}

JSValue Bots_getLearningStats(JSContext* ctx, JSValueConst, int, JSValueConst*) {
    const auto s = bot_telemetry::GetStats();
    JSValue obj = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, obj, "enabled", JS_NewBool(ctx, s.enabled));
    JS_SetPropertyStr(ctx, obj, "loaded", JS_NewBool(ctx, s.loaded));
    JS_SetPropertyStr(ctx, obj, "nodes", JS_NewInt32(ctx, s.nodes));
    JS_SetPropertyStr(ctx, obj, "edges", JS_NewInt32(ctx, s.edges));
    JS_SetPropertyStr(ctx, obj, "pending", JS_NewInt32(ctx, s.pending));
    JS_SetPropertyStr(ctx, obj, "accepted", JS_NewFloat64(ctx, static_cast<double>(s.accepted)));
    JS_SetPropertyStr(ctx, obj, "rejected", JS_NewFloat64(ctx, static_cast<double>(s.rejected)));
    JS_SetPropertyStr(ctx, obj, "capacityDrops", JS_NewFloat64(ctx, static_cast<double>(s.capacityDrops)));
    JS_SetPropertyStr(ctx, obj, "saved", JS_NewFloat64(ctx, static_cast<double>(s.saved)));
    JS_SetPropertyStr(ctx, obj, "lastError", JS_NewString(ctx, s.lastError.c_str()));
    return obj;
}

JSValue Bots_planPath(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    Vec3 from{};
    Vec3 to{};
    if (argc < 2 || !ReadVec3Object(ctx, argv[0], from) || !ReadVec3Object(ctx, argv[1], to)) {
        return MakeNavPlanObject(ctx, bot_nav::NavPlanResult{});
    }
    bot_nav::NavQueryOptions opts{};
    if (argc >= 3) {
        ReadNavQueryOptions(ctx, argv[2], opts);
    }
    return MakeNavPlanObject(ctx, bot_nav::PlanPath(from, to, opts));
}

JSValue Bots_getGraphStats(JSContext* ctx, JSValueConst /*tv*/, int /*argc*/, JSValueConst* /*argv*/) {
    const auto st = bot_nav::GetStats();
    JSValue obj = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, obj, "mapName", JS_NewString(ctx, st.mapName.c_str()));
    JS_SetPropertyStr(ctx, obj, "nodeCount", JS_NewInt32(ctx, st.nodeCount));
    JS_SetPropertyStr(ctx, obj, "edgeCount", JS_NewInt32(ctx, st.edgeCount));
    JS_SetPropertyStr(ctx, obj, "gridNodes", JS_NewInt32(ctx, st.gridNodes));
    JS_SetPropertyStr(ctx, obj, "spawnReachableNodes", JS_NewInt32(ctx, st.spawnReachableNodes));
    JS_SetPropertyStr(ctx, obj, "reachMin", MakeVec3Object(ctx, st.reachMin));
    JS_SetPropertyStr(ctx, obj, "reachMax", MakeVec3Object(ctx, st.reachMax));
    JS_SetPropertyStr(ctx, obj, "doorEdges", JS_NewInt32(ctx, st.doorEdges));
    JS_SetPropertyStr(ctx, obj, "breakableEdges", JS_NewInt32(ctx, st.breakableEdges));
    JS_SetPropertyStr(ctx, obj, "vehicleEdges", JS_NewInt32(ctx, st.vehicleEdges));
    JS_SetPropertyStr(ctx, obj, "teleportEdges", JS_NewInt32(ctx, st.teleportEdges));
    JS_SetPropertyStr(ctx, obj, "ladderEdges", JS_NewInt32(ctx, st.ladderEdges));
    return obj;
}

JSValue Bots_getProgressionTargets(JSContext* ctx, JSValueConst /*tv*/, int /*argc*/, JSValueConst* /*argv*/) {
    const auto list = bot_nav::GetProgressionTargets();
    JSValue arr = JS_NewArray(ctx);
    for (size_t i = 0; i < list.size(); ++i) {
        const auto& t = list[i];
        JSValue o = JS_NewObject(ctx);
        JS_SetPropertyStr(ctx, o, "kind", JS_NewString(ctx, t.kind.c_str()));
        JS_SetPropertyStr(ctx, o, "bspIndex", JS_NewInt32(ctx, t.bspIndex));
        JS_SetPropertyStr(ctx, o, "entId", JS_NewInt32(ctx, t.entId));
        JS_SetPropertyStr(ctx, o, "position", MakeVec3Object(ctx, t.position));
        JS_SetPropertyStr(ctx, o, "walkDistFromSpawn", JS_NewFloat64(ctx, t.walkDistFromSpawn));
        JS_SetPropertyStr(ctx, o, "isEscape", JS_NewBool(ctx, t.isEscape));
        JS_SetPropertyStr(ctx, o, "label", JS_NewString(ctx, t.label.c_str()));
        JS_SetPropertyUint32(ctx, arr, static_cast<uint32_t>(i), o);
    }
    return arr;
}

JSValue Bots_pickRoamTarget(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    Vec3 from{};
    if (argc >= 1) {
        ReadVec3Object(ctx, argv[0], from);
    }
    return MakeVec3Object(ctx, bot_nav::PickRoamTarget(from));
}

JSValue Bots_planSyntheticPath(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    if (argc < 5) return MakeNavPlanObject(ctx, bot_nav::NavPlanResult{});
    const std::string entityText = ToStdString(ctx, argv[0]);
    std::vector<BspModelBounds> bounds;
    ReadModelBoundsArray(ctx, argv[1], bounds);

    const BspMapData bspData = bsp::ParseEntityText(entityText, bounds, "synthetic");
    bot_world::WorldSnapshot world = bot_world::BuildInitialFromBsp(bspData);

    // Apply optional live state overrides: { doors: {name: {isBlocking}}, breakables: {name: {isBroken}}, ... }
    if (JS_IsObject(argv[2])) {
        JSValueConst ov = argv[2];
        JSValue doorsOv = JS_GetPropertyStr(ctx, ov, "doors");
        if (JS_IsObject(doorsOv)) {
            for (auto& d : world.doors) {
                if (d.targetname.empty()) continue;
                JSValue dv = JS_GetPropertyStr(ctx, doorsOv, d.targetname.c_str());
                if (JS_IsObject(dv)) {
                    d.isBlocking = GetPropBool(ctx, dv, "isBlocking", d.isBlocking);
                    d.isOpen = GetPropBool(ctx, dv, "isOpen", !d.isBlocking);
                    d.isMoving = GetPropBool(ctx, dv, "isMoving", d.isMoving);
                }
                JS_FreeValue(ctx, dv);
            }
        }
        JS_FreeValue(ctx, doorsOv);

        JSValue brkOv = JS_GetPropertyStr(ctx, ov, "breakables");
        if (JS_IsObject(brkOv)) {
            for (auto& b : world.breakables) {
                if (b.targetname.empty()) continue;
                JSValue bv = JS_GetPropertyStr(ctx, brkOv, b.targetname.c_str());
                if (JS_IsObject(bv)) {
                    b.isBroken = GetPropBool(ctx, bv, "isBroken", b.isBroken);
                    b.isBlocking = !b.isBroken;
                }
                JS_FreeValue(ctx, bv);
            }
        }
        JS_FreeValue(ctx, brkOv);

        JSValue tpOv = JS_GetPropertyStr(ctx, ov, "teleports");
        if (JS_IsObject(tpOv)) {
            for (auto& t : world.teleports) {
                const std::string& key = !t.targetname.empty() ? t.targetname : t.destName;
                if (key.empty()) continue;
                JSValue tv = JS_GetPropertyStr(ctx, tpOv, key.c_str());
                if (JS_IsObject(tv)) {
                    t.isActive = GetPropBool(ctx, tv, "isActive", t.isActive);
                }
                JS_FreeValue(ctx, tv);
            }
        }
        JS_FreeValue(ctx, tpOv);

        JSValue vehOv = JS_GetPropertyStr(ctx, ov, "vehicles");
        if (JS_IsObject(vehOv)) {
            for (auto& v : world.vehicles) {
                if (v.targetname.empty()) continue;
                JSValue vv = JS_GetPropertyStr(ctx, vehOv, v.targetname.c_str());
                if (JS_IsObject(vv)) {
                    v.hasDeparted = GetPropBool(ctx, vv, "hasDeparted", v.hasDeparted);
                    v.reachedDestination = GetPropBool(ctx, vv, "reachedDestination", v.reachedDestination);
                }
                JS_FreeValue(ctx, vv);
            }
        }
        JS_FreeValue(ctx, vehOv);
    }

    Vec3 from{};
    Vec3 to{};
    if (!ReadVec3Object(ctx, argv[3], from) || !ReadVec3Object(ctx, argv[4], to)) {
        return MakeNavPlanObject(ctx, bot_nav::NavPlanResult{});
    }
    bot_nav::NavQueryOptions opts{};
    if (argc >= 6) {
        ReadNavQueryOptions(ctx, argv[5], opts);
    }
    return MakeNavPlanObject(ctx, bot_nav::PlanSyntheticPath(bspData, world, from, to, opts));
}


} // namespace reze::vm_internal

#include "js_bindings/internal.h"

namespace reze::vm_internal {

boss_motor::MoveMode ParseBossMoveMode(JSContext* ctx, JSValueConst val) {
    const std::string s = ToStdString(ctx, val, "idle");
    if (s == "move") return boss_motor::MoveMode::Move;
    if (s == "hold") return boss_motor::MoveMode::Hold;
    if (s == "dash") return boss_motor::MoveMode::Dash;
    return boss_motor::MoveMode::Idle;
}

JSValue BossMotor_register(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    const int entId = argc >= 1 ? ToInt32(ctx, argv[0], 0) : 0;
    boss_motor::BossMotorConfig cfg{};
    if (argc >= 2 && JS_IsObject(argv[1])) {
        JSValueConst o = argv[1];
        cfg.bodyRadius = static_cast<float>(GetPropDouble(ctx, o, "bodyRadius", cfg.bodyRadius));
        cfg.minsZ = static_cast<float>(GetPropDouble(ctx, o, "minsZ", cfg.minsZ));
        cfg.maxsZ = static_cast<float>(GetPropDouble(ctx, o, "maxsZ", cfg.maxsZ));
        cfg.hoverZ = static_cast<float>(GetPropDouble(ctx, o, "hoverZ", cfg.hoverZ));
        cfg.hoverBobAmp = static_cast<float>(GetPropDouble(ctx, o, "hoverBobAmp", cfg.hoverBobAmp));
        cfg.hoverBobFreq = static_cast<float>(GetPropDouble(ctx, o, "hoverBobFreq", cfg.hoverBobFreq));
        cfg.initialFloorZ = static_cast<float>(GetPropDouble(ctx, o, "initialFloorZ", cfg.initialFloorZ));
        cfg.stepHeight = static_cast<float>(GetPropDouble(ctx, o, "stepHeight", cfg.stepHeight));
        cfg.maxSafeDrop = static_cast<float>(GetPropDouble(ctx, o, "maxSafeDrop", cfg.maxSafeDrop));
        cfg.accel = static_cast<float>(GetPropDouble(ctx, o, "accel", cfg.accel));
        cfg.decel = static_cast<float>(GetPropDouble(ctx, o, "decel", cfg.decel));
        cfg.turnRateDeg = static_cast<float>(GetPropDouble(ctx, o, "turnRateDeg", cfg.turnRateDeg));
        cfg.nominalWalkSpeed = static_cast<float>(GetPropDouble(ctx, o, "nominalWalkSpeed", cfg.nominalWalkSpeed));
        cfg.nominalRunSpeed = static_cast<float>(GetPropDouble(ctx, o, "nominalRunSpeed", cfg.nominalRunSpeed));
        cfg.seqIdle = GetPropInt(ctx, o, "seqIdle", cfg.seqIdle);
        cfg.seqWalk = GetPropInt(ctx, o, "seqWalk", cfg.seqWalk);
        cfg.seqRun = GetPropInt(ctx, o, "seqRun", cfg.seqRun);
        cfg.separationEnabled = GetPropBool(ctx, o, "separationEnabled", cfg.separationEnabled);
        JSValue wallsArr = JS_GetPropertyStr(ctx, o, "walls");
        if (JS_IsArray(wallsArr)) {
            int64_t len = 0;
            JSValue lenVal = JS_GetPropertyStr(ctx, wallsArr, "length");
            JS_ToInt64(ctx, &len, lenVal);
            JS_FreeValue(ctx, lenVal);
            const int64_t clamped = std::min<int64_t>(len, 256);
            cfg.walls.reserve(static_cast<size_t>(std::max<int64_t>(0, clamped)));
            for (int64_t i = 0; i < clamped; ++i) {
                JSValue item = JS_GetPropertyUint32(ctx, wallsArr, static_cast<uint32_t>(i));
                if (JS_IsObject(item)) {
                    boss_motor::BossArenaWall w{};
                    w.ax = static_cast<float>(GetPropDouble(ctx, item, "ax", 0.0));
                    w.ay = static_cast<float>(GetPropDouble(ctx, item, "ay", 0.0));
                    w.bx = static_cast<float>(GetPropDouble(ctx, item, "bx", 0.0));
                    w.by = static_cast<float>(GetPropDouble(ctx, item, "by", 0.0));
                    w.minZ = static_cast<float>(GetPropDouble(ctx, item, "minZ", w.minZ));
                    w.maxZ = static_cast<float>(GetPropDouble(ctx, item, "maxZ", w.maxZ));
                    w.halfThickness = std::max(
                        2.0f, static_cast<float>(GetPropDouble(ctx, item, "halfThickness", w.halfThickness)));
                    cfg.walls.push_back(w);
                }
                JS_FreeValue(ctx, item);
            }
        }
        JS_FreeValue(ctx, wallsArr);
    }
    return JS_NewBool(ctx, boss_motor::Register(entId, cfg));
}

JSValue BossMotor_unregister(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    boss_motor::Unregister(argc >= 1 ? ToInt32(ctx, argv[0], 0) : 0);
    return JS_UNDEFINED;
}

JSValue BossMotor_clear(JSContext* /*ctx*/, JSValueConst /*tv*/, int /*argc*/, JSValueConst* /*argv*/) {
    boss_motor::ClearAll();
    return JS_UNDEFINED;
}

JSValue BossMotor_setCommand(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    const int entId = argc >= 1 ? ToInt32(ctx, argv[0], 0) : 0;
    boss_motor::BossMotorCommand cmd{};
    if (argc >= 2 && JS_IsObject(argv[1])) {
        JSValueConst o = argv[1];
        JSValue v = JS_GetPropertyStr(ctx, o, "mode");
        cmd.mode = ParseBossMoveMode(ctx, v);
        JS_FreeValue(ctx, v);
        v = JS_GetPropertyStr(ctx, o, "goal");
        ReadVec3Object(ctx, v, cmd.goal);
        JS_FreeValue(ctx, v);
        v = JS_GetPropertyStr(ctx, o, "facePos");
        const bool hasFacePosProp = JS_IsObject(v);
        ReadVec3Object(ctx, v, cmd.facePos);
        JS_FreeValue(ctx, v);
        cmd.hasFacePos = GetPropBool(ctx, o, "hasFacePos", hasFacePosProp);
        v = JS_GetPropertyStr(ctx, o, "dashDir");
        ReadVec3Object(ctx, v, cmd.dashDir);
        JS_FreeValue(ctx, v);
        cmd.desiredSpeed = static_cast<float>(GetPropDouble(ctx, o, "desiredSpeed", cmd.desiredSpeed));
        cmd.maxTurnRateDeg = static_cast<float>(GetPropDouble(ctx, o, "maxTurnRateDeg", cmd.maxTurnRateDeg));
        v = JS_GetPropertyStr(ctx, o, "leashCenter");
        const bool hasLeashCenter = JS_IsObject(v);
        if (hasLeashCenter) {
            ReadVec3Object(ctx, v, cmd.leashCenter);
        }
        JS_FreeValue(ctx, v);
        cmd.leashRadius = hasLeashCenter
            ? static_cast<float>(GetPropDouble(ctx, o, "leashRadius", cmd.leashRadius))
            : 0.0f;
        cmd.animLocked = GetPropBool(ctx, o, "animLocked", cmd.animLocked);
        cmd.allowDrop = GetPropBool(ctx, o, "allowDrop", cmd.allowDrop);
        cmd.preferRun = GetPropBool(ctx, o, "preferRun", cmd.preferRun);
    }
    return JS_NewBool(ctx, boss_motor::SetCommand(entId, cmd));
}

JSValue BossMotor_getState(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    const int entId = argc >= 1 ? ToInt32(ctx, argv[0], 0) : 0;
    boss_motor::BossMotorState st{};
    if (!boss_motor::GetState(entId, st)) return JS_NULL;
    JSValue obj = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, obj, "active", JS_NewBool(ctx, st.active));
    JS_SetPropertyStr(ctx, obj, "origin", MakeVec3Object(ctx, st.origin));
    JS_SetPropertyStr(ctx, obj, "velocity", MakeVec3Object(ctx, st.velocity));
    JS_SetPropertyStr(ctx, obj, "speed2D", JS_NewFloat64(ctx, st.speed2D));
    JS_SetPropertyStr(ctx, obj, "yaw", JS_NewFloat64(ctx, st.yaw));
    JS_SetPropertyStr(ctx, obj, "floorZ", JS_NewFloat64(ctx, st.floorZ));
    JS_SetPropertyStr(ctx, obj, "onGround", JS_NewBool(ctx, st.onGround));
    JS_SetPropertyStr(ctx, obj, "wallBlocked", JS_NewBool(ctx, st.wallBlocked));
    JS_SetPropertyStr(ctx, obj, "wallHit", JS_NewBool(ctx, st.wallHit));
    JS_SetPropertyStr(ctx, obj, "wallNormal", MakeVec3Object(ctx, st.wallNormal));
    JS_SetPropertyStr(ctx, obj, "stuckTime", JS_NewFloat64(ctx, st.stuckTime));
    return obj;
}

JSValue BossMotor_pushNearby(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    const int entId = argc >= 1 ? ToInt32(ctx, argv[0], 0) : 0;
    const float radius = static_cast<float>(argc >= 2 ? ToDouble(ctx, argv[1], 220.0) : 220.0);
    const float speed = static_cast<float>(argc >= 3 ? ToDouble(ctx, argv[2], 320.0) : 320.0);
    boss_motor::ApplySpawnSeparation(entId, radius, speed);
    return JS_UNDEFINED;
}


} // namespace reze::vm_internal

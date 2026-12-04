#include "js_bindings/internal.h"

#include "bots/yapb_backend.h"

namespace reze::vm_internal {
namespace {

bool RequireEntity(JSContext* ctx, int argc, JSValueConst* argv, int& entity) {
    double numeric = 0.0;
    if (argc < 1 || !JS_IsNumber(argv[0]) || JS_ToFloat64(ctx, &numeric, argv[0]) < 0 ||
        !std::isfinite(numeric) || std::trunc(numeric) != numeric ||
        numeric < 1.0 || numeric > static_cast<double>(kMaxPlayers)) {
        JS_ThrowTypeError(ctx, "bot entity must be an integer player id");
        return false;
    }
    entity = static_cast<int>(numeric);
    return true;
}

JSValue GetBackend(JSContext* ctx) {
    return JS_NewString(ctx, yapb::Available() ? "yapb" : "unavailable");
}

JSValue GetAvailable(JSContext* ctx) {
    return JS_NewBool(ctx, yapb::Available());
}

JSValue GetVersion(JSContext* ctx) {
    const std::string version = yapb::Version();
    return JS_NewString(ctx, version.c_str());
}

JSValue GetList(JSContext* ctx) {
    const auto bots = yapb::List();
    JSValue result = JS_NewArray(ctx);
    for (size_t i = 0; i < bots.size(); ++i) {
        JS_SetPropertyUint32(ctx, result, static_cast<uint32_t>(i), JS_NewInt32(ctx, bots[i]));
    }
    return result;
}

JSValue GetCount(JSContext* ctx) {
    return JS_NewInt32(ctx, static_cast<int>(yapb::List().size()));
}

JSValue IsBot(JSContext* ctx, int argc, JSValueConst* argv) {
    int entity = 0;
    if (!RequireEntity(ctx, argc, argv, entity)) return JS_EXCEPTION;
    return JS_NewBool(ctx, yapb::IsBot(entity));
}

JSValue Add(JSContext* ctx, int argc, JSValueConst* argv) {
    bool queue = true;
    if (argc > 0) {
        if (!JS_IsBool(argv[0])) return JS_ThrowTypeError(ctx, "queue must be a boolean");
        queue = JS_ToBool(ctx, argv[0]) > 0;
    }
    return JS_NewBool(ctx, yapb::AddBot(queue));
}

JSValue Kick(JSContext* ctx, int argc, JSValueConst* argv) {
    int entity = 0;
    if (!RequireEntity(ctx, argc, argv, entity)) return JS_EXCEPTION;
    return JS_NewBool(ctx, yapb::Kick(entity));
}

JSValue GetQuota(JSContext* ctx) {
    return JS_NewInt32(ctx, yapb::GetQuota());
}

JSValue SetQuota(JSContext* ctx, int argc, JSValueConst* argv) {
    double numeric = 0.0;
    if (argc < 1 || !JS_IsNumber(argv[0]) || JS_ToFloat64(ctx, &numeric, argv[0]) < 0 ||
        !std::isfinite(numeric) || std::trunc(numeric) != numeric ||
        numeric < 0.0 || numeric > static_cast<double>(kMaxPlayers)) {
        return JS_ThrowRangeError(ctx, "quota must be an integer from 0 to 32");
    }
    const int quota = static_cast<int>(numeric);
    return JS_NewBool(ctx, yapb::SetQuota(quota));
}

JSValue SetGoal(JSContext* ctx, int argc, JSValueConst* argv) {
    int entity = 0;
    if (!RequireEntity(ctx, argc, argv, entity)) return JS_EXCEPTION;
    if (argc < 2 || !JS_IsObject(argv[1])) {
        return JS_ThrowTypeError(ctx, "goal must be a vector object");
    }
    Vec3 goal{};
    if (!ReadVec3Object(ctx, argv[1], goal)) {
        return JS_ThrowTypeError(ctx, "goal must contain numeric x, y, and z");
    }
    return JS_NewBool(ctx, yapb::SetGoal(entity, goal));
}

JSValue GetState(JSContext* ctx, int argc, JSValueConst* argv) {
    int entity = 0;
    if (!RequireEntity(ctx, argc, argv, entity)) return JS_EXCEPTION;
    yapb::BotState state{};
    if (!yapb::GetState(entity, state)) return JS_NULL;

    JSValue result = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, result, "available", JS_NewBool(ctx, state.available));
    JS_SetPropertyStr(ctx, result, "alive", JS_NewBool(ctx, state.alive));
    JS_SetPropertyStr(ctx, result, "origin", MakeVec3Object(ctx, state.origin));
    JS_SetPropertyStr(ctx, result, "node", JS_NewInt32(ctx, state.node));
    JS_SetPropertyStr(ctx, result, "goal", JS_NewInt32(ctx, state.goal));
    JS_SetPropertyStr(ctx, result, "task", JS_NewInt32(ctx, state.task));
    JS_SetPropertyStr(ctx, result, "taskData", JS_NewInt32(ctx, state.taskData));
    JS_SetPropertyStr(ctx, result, "difficulty", JS_NewInt32(ctx, state.difficulty));
    JS_SetPropertyStr(ctx, result, "personality", JS_NewInt32(ctx, state.personality));
    JS_SetPropertyStr(ctx, result, "enemy", JS_NewInt32(ctx, state.enemy));
    JS_SetPropertyStr(ctx, result, "weapon", JS_NewInt32(ctx, state.weapon));
    JS_SetPropertyStr(ctx, result, "stuckTime", JS_NewFloat64(ctx, state.stuckTime));
    return result;
}

JSValue SetDifficulty(JSContext* ctx, int argc, JSValueConst* argv) {
    int entity = 0;
    if (!RequireEntity(ctx, argc, argv, entity)) return JS_EXCEPTION;
    const int difficulty = argc >= 2 ? ToInt32(ctx, argv[1], -1) : -1;
    return JS_NewBool(ctx, yapb::SetDifficulty(entity, difficulty));
}

JSValue SetPersonality(JSContext* ctx, int argc, JSValueConst* argv) {
    int entity = 0;
    if (!RequireEntity(ctx, argc, argv, entity)) return JS_EXCEPTION;
    const int personality = argc >= 2 ? ToInt32(ctx, argv[1], -1) : -1;
    return JS_NewBool(ctx, yapb::SetPersonality(entity, personality));
}

} // namespace

JSValue Bots_getBackend(JSContext* ctx, JSValueConst, int, JSValueConst*) {
    return GetBackend(ctx);
}

JSValue Bots_getAvailable(JSContext* ctx, JSValueConst, int, JSValueConst*) {
    return GetAvailable(ctx);
}

JSValue Bots_getVersion(JSContext* ctx, JSValueConst, int, JSValueConst*) {
    return GetVersion(ctx);
}

JSValue Bots_list(JSContext* ctx, JSValueConst, int, JSValueConst*) {
    return GetList(ctx);
}

JSValue Bots_count(JSContext* ctx, JSValueConst, int, JSValueConst*) {
    return GetCount(ctx);
}

JSValue Bots_isBot(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    return IsBot(ctx, argc, argv);
}

JSValue Bots_add(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    return Add(ctx, argc, argv);
}

JSValue Bots_kick(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    return Kick(ctx, argc, argv);
}

JSValue Bots_quota(JSContext* ctx, JSValueConst, int, JSValueConst*) {
    return GetQuota(ctx);
}

JSValue Bots_setQuota(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    return SetQuota(ctx, argc, argv);
}

JSValue Bots_setGoal(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    return SetGoal(ctx, argc, argv);
}

JSValue Bots_setDifficulty(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    return SetDifficulty(ctx, argc, argv);
}

JSValue Bots_setPersonality(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    return SetPersonality(ctx, argc, argv);
}

JSValue Bots_getState(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    return GetState(ctx, argc, argv);
}

} // namespace reze::vm_internal

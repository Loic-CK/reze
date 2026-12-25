#include "js_bindings/internal.h"

#include "bots/bot_backend.h"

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

bool RequireInteger(JSContext* ctx, JSValueConst val, const char* errMsg, int& out) {
    double numeric = 0.0;
    if (!JS_IsNumber(val) || JS_ToFloat64(ctx, &numeric, val) < 0 ||
        !std::isfinite(numeric) || std::trunc(numeric) != numeric ||
        numeric < static_cast<double>(INT32_MIN) || numeric > static_cast<double>(INT32_MAX)) {
        JS_ThrowTypeError(ctx, "%s", errMsg);
        return false;
    }
    out = static_cast<int>(numeric);
    return true;
}

JSValue GetBackend(JSContext* ctx) {
    return JS_NewString(ctx, bots_backend::Available() ? bots_backend::BackendName().c_str() : "unavailable");
}

JSValue GetAvailable(JSContext* ctx) {
    return JS_NewBool(ctx, bots_backend::Available());
}

JSValue GetVersion(JSContext* ctx) {
    const std::string version = bots_backend::Version();
    return JS_NewString(ctx, version.c_str());
}

JSValue GetList(JSContext* ctx) {
    const auto bots = bots_backend::List();
    JSValue result = JS_NewArray(ctx);
    for (size_t i = 0; i < bots.size(); ++i) {
        JS_SetPropertyUint32(ctx, result, static_cast<uint32_t>(i), JS_NewInt32(ctx, bots[i]));
    }
    return result;
}

JSValue GetCount(JSContext* ctx) {
    return JS_NewInt32(ctx, static_cast<int>(bots_backend::List().size()));
}

JSValue IsBot(JSContext* ctx, int argc, JSValueConst* argv) {
    int entity = 0;
    if (!RequireEntity(ctx, argc, argv, entity)) return JS_EXCEPTION;
    return JS_NewBool(ctx, bots_backend::IsBot(entity));
}

JSValue Add(JSContext* ctx, int argc, JSValueConst* argv) {
    bool queue = true;
    if (argc > 0) {
        if (!JS_IsBool(argv[0])) return JS_ThrowTypeError(ctx, "queue must be a boolean");
        queue = JS_ToBool(ctx, argv[0]) > 0;
    }
    return JS_NewBool(ctx, bots_backend::AddBot(queue));
}

JSValue Kick(JSContext* ctx, int argc, JSValueConst* argv) {
    int entity = 0;
    if (!RequireEntity(ctx, argc, argv, entity)) return JS_EXCEPTION;
    bool silent = false;
    bool reduceQuota = true;
    if (argc >= 2 && JS_IsObject(argv[1])) {
        silent = GetPropBool(ctx, argv[1], "silent", false);
        reduceQuota = GetPropBool(ctx, argv[1], "reduceQuota", true);
    }
    return JS_NewBool(ctx, bots_backend::Kick(entity, silent, reduceQuota));
}

JSValue GetQuota(JSContext* ctx) {
    return JS_NewInt32(ctx, bots_backend::GetQuota());
}

JSValue SetQuota(JSContext* ctx, int argc, JSValueConst* argv) {
    double numeric = 0.0;
    if (argc < 1 || !JS_IsNumber(argv[0]) || JS_ToFloat64(ctx, &numeric, argv[0]) < 0 ||
        !std::isfinite(numeric) || std::trunc(numeric) != numeric ||
        numeric < 0.0 || numeric > static_cast<double>(kMaxPlayers)) {
        return JS_ThrowRangeError(ctx, "quota must be an integer from 0 to 32");
    }
    const int quota = static_cast<int>(numeric);
    return JS_NewBool(ctx, bots_backend::SetQuota(quota));
}

JSValue SetGoal(JSContext* ctx, int argc, JSValueConst* argv) {
    int entity = 0;
    if (!RequireEntity(ctx, argc, argv, entity)) return JS_EXCEPTION;
    if (argc < 2 || !JS_IsObject(argv[1])) {
        return JS_ThrowTypeError(ctx, "goal must be a vector object");
    }
    Vec3 goal{};
    if (!ReadStrictVec3Object(ctx, argv[1], goal)) {
        return JS_ThrowTypeError(ctx, "goal must contain numeric x, y, and z");
    }
    return JS_NewBool(ctx, bots_backend::SetGoal(entity, goal));
}

JSValue GetState(JSContext* ctx, int argc, JSValueConst* argv) {
    int entity = 0;
    if (!RequireEntity(ctx, argc, argv, entity)) return JS_EXCEPTION;
    yapb::BotState state{};
    if (!bots_backend::GetState(entity, state)) return JS_NULL;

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
    JS_SetPropertyStr(ctx, result, "clip", JS_NewInt32(ctx, state.clip));
    JS_SetPropertyStr(ctx, result, "pathLength", JS_NewInt32(ctx, state.pathLength));
    JS_SetPropertyStr(ctx, result, "stuck", JS_NewBool(ctx, state.stuck));
    JS_SetPropertyStr(ctx, result, "camping", JS_NewBool(ctx, state.camping));
    JS_SetPropertyStr(ctx, result, "moving", JS_NewBool(ctx, state.moving));
    JS_SetPropertyStr(ctx, result, "enemyReachable", JS_NewBool(ctx, state.enemyReachable));
    JS_SetPropertyStr(ctx, result, "stuckTime", JS_NewFloat64(ctx, state.stuckTime));
    return result;
}

JSValue SetDifficulty(JSContext* ctx, int argc, JSValueConst* argv) {
    int entity = 0;
    if (!RequireEntity(ctx, argc, argv, entity)) return JS_EXCEPTION;
    const int difficulty = argc >= 2 ? ToInt32(ctx, argv[1], -1) : -1;
    return JS_NewBool(ctx, bots_backend::SetDifficulty(entity, difficulty));
}

JSValue SetPersonality(JSContext* ctx, int argc, JSValueConst* argv) {
    int entity = 0;
    if (!RequireEntity(ctx, argc, argv, entity)) return JS_EXCEPTION;
    const int personality = argc >= 2 ? ToInt32(ctx, argv[1], -1) : -1;
    return JS_NewBool(ctx, bots_backend::SetPersonality(entity, personality));
}

JSValue HasGraph(JSContext* ctx) {
    return JS_NewBool(ctx, bots_backend::HasGraph());
}

JSValue NodeCount(JSContext* ctx) {
    return JS_NewInt32(ctx, bots_backend::GetNodeCount());
}

JSValue FindNearestNode(JSContext* ctx, int argc, JSValueConst* argv) {
    if (argc < 1 || !JS_IsObject(argv[0])) {
        return JS_ThrowTypeError(ctx, "origin must be a vector object");
    }
    Vec3 origin{};
    if (!ReadStrictVec3Object(ctx, argv[0], origin)) {
        return JS_ThrowTypeError(ctx, "origin must contain numeric x, y, and z");
    }
    float maxDistance = 0.0f;
    if (argc >= 2 && !JS_IsUndefined(argv[1]) && !JS_IsNull(argv[1])) {
        const double d = ToDouble(ctx, argv[1], -1.0);
        if (!std::isfinite(d) || d < 0.0) {
            return JS_ThrowRangeError(ctx, "maxDistance must be a non-negative number");
        }
        maxDistance = static_cast<float>(d);
    }
    return JS_NewInt32(ctx, bots_backend::FindNearestNode(origin, maxDistance));
}

JSValue GetNodeOrigin(JSContext* ctx, int argc, JSValueConst* argv) {
    int node = -1;
    if (argc < 1) return JS_ThrowTypeError(ctx, "node must be an integer");
    if (!RequireInteger(ctx, argv[0], "node must be an integer", node)) {
        return JS_EXCEPTION;
    }
    Vec3 origin{};
    if (!bots_backend::GetNodeOrigin(node, origin)) return JS_NULL;
    return MakeVec3Object(ctx, origin);
}

JSValue GetNodeFlags(JSContext* ctx, int argc, JSValueConst* argv) {
    int node = -1;
    if (argc < 1) return JS_ThrowTypeError(ctx, "node must be an integer");
    if (!RequireInteger(ctx, argv[0], "node must be an integer", node)) {
        return JS_EXCEPTION;
    }
    return JS_NewInt32(ctx, bots_backend::GetNodeFlags(node));
}

JSValue IsNodeReachable(JSContext* ctx, int argc, JSValueConst* argv) {
    int src = -1;
    int dest = -1;
    if (argc < 2) return JS_ThrowTypeError(ctx, "srcNode and destNode must be integers");
    if (!RequireInteger(ctx, argv[0], "srcNode must be an integer", src) ||
        !RequireInteger(ctx, argv[1], "destNode must be an integer", dest)) {
        return JS_EXCEPTION;
    }
    return JS_NewBool(ctx, bots_backend::IsNodeReachable(src, dest));
}

JSValue GetNodeDistance(JSContext* ctx, int argc, JSValueConst* argv) {
    int src = -1;
    int dest = -1;
    if (argc < 2) return JS_ThrowTypeError(ctx, "srcNode and destNode must be integers");
    if (!RequireInteger(ctx, argv[0], "srcNode must be an integer", src) ||
        !RequireInteger(ctx, argv[1], "destNode must be an integer", dest)) {
        return JS_EXCEPTION;
    }
    return JS_NewFloat64(ctx, bots_backend::GetNodeDistance(src, dest));
}

JSValue SetGoalNode(JSContext* ctx, int argc, JSValueConst* argv) {
    int entity = 0;
    if (!RequireEntity(ctx, argc, argv, entity)) return JS_EXCEPTION;
    int node = -1;
    if (argc < 2) return JS_ThrowTypeError(ctx, "node must be an integer");
    if (!RequireInteger(ctx, argv[1], "node must be an integer", node)) {
        return JS_EXCEPTION;
    }
    return JS_NewBool(ctx, bots_backend::SetGoalNode(entity, node));
}

JSValue SetMovement(JSContext* ctx, int argc, JSValueConst* argv) {
    int entity = 0;
    if (!RequireEntity(ctx, argc, argv, entity)) return JS_EXCEPTION;
    if (argc < 2 || !JS_IsBool(argv[1])) {
        return JS_ThrowTypeError(ctx, "enabled must be a boolean");
    }
    return JS_NewBool(ctx, bots_backend::SetMovement(entity, JS_ToBool(ctx, argv[1]) > 0));
}

JSValue SetLookAt(JSContext* ctx, int argc, JSValueConst* argv) {
    int entity = 0;
    if (!RequireEntity(ctx, argc, argv, entity)) return JS_EXCEPTION;
    if (argc < 2 || JS_IsNull(argv[1]) || JS_IsUndefined(argv[1])) {
        return JS_NewBool(ctx, bots_backend::SetLookAt(entity, nullptr));
    }
    if (!JS_IsObject(argv[1])) {
        return JS_ThrowTypeError(ctx, "origin must be a vector object or null");
    }
    Vec3 origin{};
    if (!ReadStrictVec3Object(ctx, argv[1], origin)) {
        return JS_ThrowTypeError(ctx, "origin must contain numeric x, y, and z");
    }
    return JS_NewBool(ctx, bots_backend::SetLookAt(entity, &origin));
}

JSValue GetPathNode(JSContext* ctx, int argc, JSValueConst* argv) {
    int entity = 0;
    if (!RequireEntity(ctx, argc, argv, entity)) return JS_EXCEPTION;
    int offset = 0;
    if (argc < 2) return JS_ThrowTypeError(ctx, "offset must be an integer");
    if (!RequireInteger(ctx, argv[1], "offset must be an integer", offset)) {
        return JS_EXCEPTION;
    }
    return JS_NewInt32(ctx, bots_backend::GetPathNode(entity, offset));
}

JSValue SetChatMode(JSContext* ctx, int argc, JSValueConst* argv) {
    int entity = 0;
    if (!RequireEntity(ctx, argc, argv, entity)) return JS_EXCEPTION;
    if (argc < 2 || !JS_IsString(argv[1])) {
        return JS_ThrowTypeError(ctx, "mode must be a string ('auto', 'manual', or 'off')");
    }
    const std::string mode = ToStdString(ctx, argv[1]);
    return JS_NewBool(ctx, bots_backend::SetChatMode(entity, mode));
}

JSValue GetChatMode(JSContext* ctx, int argc, JSValueConst* argv) {
    int entity = 0;
    if (!RequireEntity(ctx, argc, argv, entity)) return JS_EXCEPTION;
    const std::string mode = bots_backend::GetChatMode(entity);
    return JS_NewString(ctx, mode.c_str());
}

JSValue SendChat(JSContext* ctx, int argc, JSValueConst* argv) {
    int entity = 0;
    if (!RequireEntity(ctx, argc, argv, entity)) return JS_EXCEPTION;
    if (argc < 2 || !JS_IsString(argv[1])) {
        return JS_ThrowTypeError(ctx, "message must be a string");
    }
    const std::string message = ToStdString(ctx, argv[1]);
    const bool teamOnly = argc >= 3 ? ToBool(ctx, argv[2], false) : false;
    const bool force = argc >= 4 ? ToBool(ctx, argv[3], false) : false;
    return JS_NewBool(ctx, bots_backend::SendChat(entity, message, teamOnly, force));
}

} // namespace

JSValue Bots_getBackend(JSContext* ctx, JSValueConst, int, JSValueConst*) {
    return GetBackend(ctx);
}

JSValue Bots_setBackend(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    if (argc < 1 || !JS_IsString(argv[0])) return JS_ThrowTypeError(ctx, "backend must be a string");
    return JS_NewBool(ctx, bots_backend::SetBackend(ToStdString(ctx, argv[0])));
}

JSValue Bots_setNativeConfig(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    if (argc < 4 || !JS_IsString(argv[3])) return JS_ThrowTypeError(ctx, "expected difficulty, personality, fps, prefix");
    int difficulty, personality, fps;
    if (!RequireInteger(ctx, argv[0], "invalid difficulty", difficulty) ||
        !RequireInteger(ctx, argv[1], "invalid personality", personality) ||
        !RequireInteger(ctx, argv[2], "invalid fps", fps)) return JS_EXCEPTION;
    bots_backend::SetNativeConfig(difficulty, personality, fps, ToStdString(ctx, argv[3]));
    return JS_UNDEFINED;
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

JSValue Bots_setGoalNode(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    return SetGoalNode(ctx, argc, argv);
}

JSValue Bots_setMovement(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    return SetMovement(ctx, argc, argv);
}

JSValue Bots_setLookAt(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    return SetLookAt(ctx, argc, argv);
}

JSValue Bots_brainStatus(JSContext* ctx, JSValueConst, int, JSValueConst*) {
    const auto status = bot_brain::GetStatus();
    JSValue result = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, result, "enabled", JS_NewBool(ctx, status.enabled));
    JS_SetPropertyStr(ctx, result, "active", JS_NewBool(ctx, status.active));
    JS_SetPropertyStr(ctx, result, "navLoaded", JS_NewBool(ctx, status.navLoaded));
    JS_SetPropertyStr(ctx, result, "polyCount", JS_NewInt32(ctx, status.polyCount));
    JS_SetPropertyStr(ctx, result, "offMeshCount", JS_NewInt32(ctx, status.offMeshCount));
    JS_SetPropertyStr(ctx, result, "objectCount", JS_NewInt32(ctx, status.objectCount));
    JS_SetPropertyStr(ctx, result, "zoneCount", JS_NewInt32(ctx, status.zoneCount));
    JS_SetPropertyStr(ctx, result, "vehicleCount", JS_NewInt32(ctx, status.vehicleCount));
    JS_SetPropertyStr(ctx, result, "controlledBots", JS_NewInt32(ctx, status.controlledBots));
    JS_SetPropertyStr(ctx, result, "controlledMask", JS_NewUint32(ctx, status.controlledMask));
    JS_SetPropertyStr(ctx, result, "lastTickUs", JS_NewFloat64(ctx, status.lastTickUs));
    JS_SetPropertyStr(ctx, result, "ghostLoaded", JS_NewBool(ctx, status.ghostLoaded));
    JS_SetPropertyStr(ctx, result, "ghostNodes", JS_NewInt32(ctx, status.ghostNodes));
    JS_SetPropertyStr(ctx, result, "ghostLinks", JS_NewInt32(ctx, status.ghostLinks));
    JS_SetPropertyStr(ctx, result, "recording", JS_NewBool(ctx, status.recording));
    JS_SetPropertyStr(ctx, result, "recordedSamples", JS_NewUint32(ctx, status.recordedSamples));
    return result;
}

JSValue Bots_setTestOverrides(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    if (argc < 1 || JS_IsNull(argv[0]) || JS_IsUndefined(argv[0])) {
        bot_brain::SetTestOverrides(false, false);
        return JS_TRUE;
    }
    if (!JS_IsObject(argv[0])) return JS_ThrowTypeError(ctx, "expected a bot test overrides object");
    const bool disableCombat = GetPropBool(ctx, argv[0], "disableCombat", false);
    const bool bypassDoors = GetPropBool(ctx, argv[0], "bypassDoors", false);
    bot_brain::SetTestOverrides(disableCombat, bypassDoors);
    return JS_TRUE;
}

JSValue Bots_startTrace(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    double seed = 0;
    if (argc && !JS_IsUndefined(argv[0]) &&
        (!JS_IsNumber(argv[0]) || JS_ToFloat64(ctx, &seed, argv[0]) < 0 ||
         !(seed >= 0 && seed <= UINT32_MAX) || seed != std::trunc(seed)))
        return JS_NewBool(ctx, false);
    return JS_NewBool(ctx, bot_brain::StartTrace(static_cast<uint32_t>(seed)));
}

static JSValue TraceResult(JSContext* ctx, const bot_brain::TraceStatus& status, const char* key, bool value) {
    JSValue result = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, result, key, JS_NewBool(ctx, value));
    JS_SetPropertyStr(ctx, result, "path", JS_NewString(ctx, status.path.c_str()));
    JS_SetPropertyStr(ctx, result, "written", JS_NewFloat64(ctx, static_cast<double>(status.written)));
    JS_SetPropertyStr(ctx, result, "dropped", JS_NewFloat64(ctx, static_cast<double>(status.dropped)));
    return result;
}

JSValue Bots_stopTrace(JSContext* ctx, JSValueConst, int, JSValueConst*) {
    bot_brain::TraceStatus status;
    const bool stopped = bot_brain::StopTrace(&status.path, &status.written, &status.dropped);
    return TraceResult(ctx, status, "stopped", stopped);
}

JSValue Bots_traceStatus(JSContext* ctx, JSValueConst, int, JSValueConst*) {
    const auto status = bot_brain::GetTraceStatus();
    return TraceResult(ctx, status, "active", status.active);
}

JSValue Bots_startRecording(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    double id = 0;
    if (argc && !JS_IsUndefined(argv[0]) &&
        (!JS_IsNumber(argv[0]) || JS_ToFloat64(ctx, &id, argv[0]) < 0 ||
         !(id >= 0 && id <= kMaxPlayers) || id != std::trunc(id))) return JS_NewBool(ctx, false);
    return JS_NewBool(ctx, bot_brain::StartRecording(static_cast<int>(id)));
}

JSValue Bots_stopRecording(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    if (argc && !JS_IsUndefined(argv[0]) && !JS_IsBool(argv[0]))
        return JS_ThrowTypeError(ctx, "expected a boolean");
    const bool save = !argc || JS_IsUndefined(argv[0]) || JS_ToBool(ctx, argv[0]);
    std::string path;
    uint32_t samples = 0;
    const bool recording = bot_brain::GetStatus().recording;
    const bool ok = bot_brain::StopRecording(save, &path, &samples);
    JSValue result = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, result, "stopped", JS_NewBool(ctx, recording));
    JS_SetPropertyStr(ctx, result, "saved", JS_NewBool(ctx, ok && !path.empty()));
    JS_SetPropertyStr(ctx, result, "path", JS_NewString(ctx, path.c_str()));
    JS_SetPropertyStr(ctx, result, "samples", JS_NewUint32(ctx, samples));
    return result;
}

JSValue Bots_setBrainProfile(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    if (!argc || !JS_IsObject(argv[0])) return JS_NewBool(ctx, false);
    bot_brain::BrainProfile p;
    struct Field { const char* name; float& value; double min, max; };
    const Field fields[] = {
        {"retreatBias", p.retreatBias, 0.1, 4},
        {"defendBias", p.defendBias, 0.1, 4},
        {"triggerBias", p.triggerBias, 0.1, 4},
        {"barrierBias", p.barrierBias, 0.1, 4},
        {"vehicleBias", p.vehicleBias, 0.1, 4},
        {"commitBonus", p.commitBonus, 0.1, 4},
        {"congestionWeight", p.congestionWeight, 0.1, 4},
        {"bailoutMarginSec", p.bailoutMarginSec, 0, 4},
        {"cooldownExponent", p.cooldownExponent, 1, 12},
        {"triggerRadius", p.triggerRadius, 400, 4000},
        {"steerDangerHorizon", p.steerDangerHorizon, 0.4, 3.5},
        {"laserHorizonSec", p.laserHorizonSec, 0.5, 3.5},
        {"stuckDecayPerSec", p.stuckDecayPerSec, 5, 200},
        {"combatSprintSuppress", p.combatSprintSuppress, 0, 1},
    };
    for (const auto& field : fields) {
        JSAtom key = JS_NewAtom(ctx, field.name);
        if (key == JS_ATOM_NULL) return JS_EXCEPTION;
        const int present = JS_HasProperty(ctx, argv[0], key);
        JSValue v = present > 0 ? JS_GetProperty(ctx, argv[0], key) : JS_UNDEFINED;
        JS_FreeAtom(ctx, key);
        if (present < 0 || JS_IsException(v)) return JS_EXCEPTION;
        if (!present) continue;
        double number = 0;
        const bool valid = JS_IsNumber(v) && JS_ToFloat64(ctx, &number, v) == 0 &&
                           std::isfinite(number) && number >= field.min && number <= field.max;
        JS_FreeValue(ctx, v);
        if (!valid) return JS_NewBool(ctx, false);
        field.value = static_cast<float>(number);
    }
    return JS_NewBool(ctx, bot_brain::SetProfile(p));
}

JSValue Bots_setBrainEnabled(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    if (argc < 1 || !JS_IsBool(argv[0])) return JS_ThrowTypeError(ctx, "expected a boolean");
    const bool value = JS_ToBool(ctx, argv[0]) != 0;
    bot_brain::SetEnabled(value);
    return JS_NewBool(ctx, value);
}

JSValue Bots_setBrainHold(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    if (argc < 1 || !JS_IsBool(argv[0])) return JS_ThrowTypeError(ctx, "expected a boolean");
    const bool value = JS_ToBool(ctx, argv[0]) != 0;
    bot_brain::SetHold(value);
    return JS_NewBool(ctx, value);
}

JSValue Bots_setCombatOverride(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    int entity = 0;
    if (!RequireEntity(ctx, argc, argv, entity)) return JS_EXCEPTION;
    if (argc < 2 || JS_IsNull(argv[1]) || JS_IsUndefined(argv[1])) {
        return JS_NewBool(ctx, engine::SetBotCombatOverride(entity, nullptr));
    }
    if (!JS_IsObject(argv[1])) {
        return JS_ThrowTypeError(ctx, "combat override spec must be an object or null");
    }
    JSValueConst spec = argv[1];
    engine::BotCombatOverride ov{};
    ov.active = true;
    JSValue aimVal = JS_GetPropertyStr(ctx, spec, "aimPos");
    const bool okAim = JS_IsObject(aimVal) && ReadStrictVec3Object(ctx, aimVal, ov.aimPos);
    JS_FreeValue(ctx, aimVal);
    if (!okAim) {
        return JS_ThrowTypeError(ctx, "spec.aimPos must contain numeric x, y, and z");
    }
    JSValue goalVal = JS_GetPropertyStr(ctx, spec, "moveGoal");
    if (JS_IsObject(goalVal)) {
        if (!ReadStrictVec3Object(ctx, goalVal, ov.moveGoal)) {
            JS_FreeValue(ctx, goalVal);
            return JS_ThrowTypeError(ctx, "spec.moveGoal must contain numeric x, y, and z");
        }
        ov.hasMoveGoal = true;
    }
    JS_FreeValue(ctx, goalVal);
    ov.fire = GetPropBool(ctx, spec, "fire", true);
    const double rawTtl = GetPropDouble(ctx, spec, "ttlSec", 1.5);
    const double ttlSec = std::clamp(std::isfinite(rawTtl) ? rawTtl : 1.5, 0.2, 5.0);
    ov.expiresAt = engine::GetGameTime() + ttlSec;
    return JS_NewBool(ctx, engine::SetBotCombatOverride(entity, &ov));
}

JSValue Bots_getPathNode(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    return GetPathNode(ctx, argc, argv);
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

JSValue Bots_hasGraph(JSContext* ctx, JSValueConst, int, JSValueConst*) {
    return HasGraph(ctx);
}

JSValue Bots_nodeCount(JSContext* ctx, JSValueConst, int, JSValueConst*) {
    return NodeCount(ctx);
}

JSValue Bots_findNearestNode(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    return FindNearestNode(ctx, argc, argv);
}

JSValue Bots_getNodeOrigin(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    return GetNodeOrigin(ctx, argc, argv);
}

JSValue Bots_getNodeFlags(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    return GetNodeFlags(ctx, argc, argv);
}

JSValue Bots_isNodeReachable(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    return IsNodeReachable(ctx, argc, argv);
}

JSValue Bots_getNodeDistance(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    return GetNodeDistance(ctx, argc, argv);
}

JSValue Bots_setChatMode(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    return SetChatMode(ctx, argc, argv);
}

JSValue Bots_getChatMode(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    return GetChatMode(ctx, argc, argv);
}

JSValue Bots_sendChat(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    return SendChat(ctx, argc, argv);
}

} // namespace reze::vm_internal

#include "js_bindings/internal.h"

namespace reze::vm_internal {

JSValue JsUnsubscribe(JSContext* ctx, JSValueConst /*thisVal*/, int /*argc*/, JSValueConst* /*argv*/,
                      int /*magic*/, JSValue* funcData) {
    const std::string evName = ToStdString(ctx, funcData[0]);
    int64_t id = 0;
    JS_ToInt64(ctx, &id, funcData[1]);
    RemoveEventListenerById(ctx, evName, static_cast<uint64_t>(id));
    return JS_UNDEFINED;
}

JSValue JsOn(JSContext* ctx, JSValueConst /*thisVal*/, int argc, JSValueConst* argv) {
    if (argc < 2 || !JS_IsFunction(ctx, argv[1])) {
        return JS_ThrowTypeError(ctx, "reze.on(event, handler) requires a string and a function");
    }
    const std::string evName = ToStdString(ctx, argv[0]);
    const uint64_t id = AddEventListener(ctx, evName, argv[1]);

    JSValue data[2] = {
        JS_NewString(ctx, evName.c_str()),
        JS_NewInt64(ctx, static_cast<int64_t>(id))
    };
    JSValue unsub = JS_NewCFunctionData(ctx, JsUnsubscribe, 0, 0, 2, data);
    JS_FreeValue(ctx, data[0]);
    JS_FreeValue(ctx, data[1]);
    return unsub;
}

JSValue JsOff(JSContext* ctx, JSValueConst /*thisVal*/, int argc, JSValueConst* argv) {
    if (argc < 2) return JS_FALSE;
    const std::string evName = ToStdString(ctx, argv[0]);
    return JS_NewBool(ctx, RemoveEventListenerByFn(ctx, evName, argv[1]));
}

JSValue JsRegisterCommand(JSContext* ctx, JSValueConst /*thisVal*/, int argc, JSValueConst* argv) {
    if (argc < 2 || !JS_IsFunction(ctx, argv[1])) {
        return JS_ThrowTypeError(ctx, "reze.registerCommand(name, handler) requires a name and a function");
    }
    const std::string cmd = ToStdString(ctx, argv[0]);
    RegisterJsCommand(ctx, cmd, argv[1]);
    return JS_UNDEFINED;
}

JSValue JsSetTimeout(JSContext* ctx, JSValueConst /*thisVal*/, int argc, JSValueConst* argv) {
    if (argc < 1 || !JS_IsFunction(ctx, argv[0])) {
        return JS_ThrowTypeError(ctx, "reze.setTimeout(fn, delayMs) requires a function");
    }
    const double delayMs = argc >= 2 ? ToDouble(ctx, argv[1], 0.0) : 0.0;
    return JS_NewUint32(ctx, AddTimer(ctx, argv[0], delayMs, false));
}

JSValue JsSetInterval(JSContext* ctx, JSValueConst /*thisVal*/, int argc, JSValueConst* argv) {
    if (argc < 1 || !JS_IsFunction(ctx, argv[0])) {
        return JS_ThrowTypeError(ctx, "reze.setInterval(fn, intervalMs) requires a function");
    }
    const double intervalMs = argc >= 2 ? ToDouble(ctx, argv[1], 100.0) : 100.0;
    return JS_NewUint32(ctx, AddTimer(ctx, argv[0], intervalMs, true));
}

JSValue JsClearTimer(JSContext* ctx, JSValueConst /*thisVal*/, int argc, JSValueConst* argv) {
    if (argc >= 1) {
        CancelTimer(ctx, ToUint32(ctx, argv[0], 0));
    }
    return JS_UNDEFINED;
}

// ============================================================================
// `reze.players`
// ============================================================================

JSValue Players_all(JSContext* ctx, JSValueConst /*tv*/, int /*argc*/, JSValueConst* /*argv*/) {
    JSValue arr = JS_NewArray(ctx);
    const int maxP = engine::GetMaxPlayers();
    uint32_t idx = 0;
    for (int id = 1; id <= maxP; ++id) {
        if (engine::IsPlayerConnected(id)) {
            JS_SetPropertyUint32(ctx, arr, idx++, WrapPlayer(ctx, id));
        }
    }
    return arr;
}

JSValue Players_alive(JSContext* ctx, JSValueConst /*tv*/, int /*argc*/, JSValueConst* /*argv*/) {
    JSValue arr = JS_NewArray(ctx);
    const int maxP = engine::GetMaxPlayers();
    uint32_t idx = 0;
    for (int id = 1; id <= maxP; ++id) {
        if (engine::IsPlayerConnected(id) && engine::IsPlayerAlive(id)) {
            JS_SetPropertyUint32(ctx, arr, idx++, WrapPlayer(ctx, id));
        }
    }
    return arr;
}

JSValue Players_byId(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    const int id = argc >= 1 ? ToInt32(ctx, argv[0], 0) : 0;
    if (!engine::IsPlayerValid(id) || !engine::IsPlayerConnected(id)) {
        return JS_NULL;
    }
    return WrapPlayer(ctx, id);
}

JSValue Players_count(JSContext* ctx, JSValueConst /*tv*/, int /*argc*/, JSValueConst* /*argv*/) {
    const int maxP = engine::GetMaxPlayers();
    int n = 0;
    for (int id = 1; id <= maxP; ++id) {
        if (engine::IsPlayerConnected(id)) ++n;
    }
    return JS_NewInt32(ctx, n);
}

// ============================================================================
// `reze.entities`
// ============================================================================

JSValue Entities_byId(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    const int ent = argc >= 1 ? ToInt32(ctx, argv[0], -1) : -1;
    if (!engine::IsValidEntity(ent)) return JS_NULL;
    return WrapEntity(ctx, ent);
}

JSValue Entities_create(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    const std::string cls = argc >= 1 ? ToStdString(ctx, argv[0]) : "";
    const int ent = engine::CreateEntity(cls.c_str());
    if (ent <= 0) return JS_NULL;
    OwnEntity(ctx, ent);
    return WrapEntity(ctx, ent);
}

JSValue Entities_createTriggerBox(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    Vec3 mins{}, maxs{};
    if (argc < 2 || !ReadVec3Object(ctx, argv[0], mins) || !ReadVec3Object(ctx, argv[1], maxs)) {
        return JS_NULL;
    }
    const std::string tname = argc >= 3 ? ToStdString(ctx, argv[2], "reze_trigger") : "reze_trigger";
    const int ent = engine::CreateTriggerBox(mins, maxs, tname.c_str());
    if (ent <= 0) return JS_NULL;
    OwnEntity(ctx, ent);
    return WrapEntity(ctx, ent);
}

JSValue Entities_createSolidBox(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    Vec3 mins{}, maxs{};
    if (argc < 2 || !ReadVec3Object(ctx, argv[0], mins) || !ReadVec3Object(ctx, argv[1], maxs)) {
        return JS_NULL;
    }
    const std::string model = argc >= 3 ? ToStdString(ctx, argv[2], "sprites/glow01.spr") : "sprites/glow01.spr";
    const std::string tname = argc >= 4 ? ToStdString(ctx, argv[3], "reze_solid_box") : "reze_solid_box";
    const int ent = engine::CreateSolidBox(mins, maxs, model.c_str(), tname.c_str());
    if (ent <= 0) return JS_NULL;
    OwnEntity(ctx, ent);
    return WrapEntity(ctx, ent);
}

JSValue Entities_useEntity(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    if (IsReloadCandidate(ctx)) return RejectReloadCandidateMutation(ctx, "entity use");
    const int ent = argc >= 1 ? ToInt32(ctx, argv[0], -1) : -1;
    const int activator = argc >= 2 ? ToInt32(ctx, argv[1], 0) : 0;
    return JS_NewBool(ctx, engine::UseEntity(ent, activator));
}

JSValue Entities_fireTargets(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    if (IsReloadCandidate(ctx)) return RejectReloadCandidateMutation(ctx, "entity target firing");
    const std::string tname = argc >= 1 ? ToStdString(ctx, argv[0]) : "";
    const int activator = argc >= 2 ? ToInt32(ctx, argv[1], 0) : 0;
    return JS_NewInt32(ctx, engine::FireTargets(tname.c_str(), activator));
}

JSValue Entities_createBoss(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    if (argc < 1 || !JS_IsObject(argv[0])) return JS_NULL;
    JSValueConst opts = argv[0];

    Vec3 origin{};
    {
        JSValue v = JS_GetPropertyStr(ctx, opts, "origin");
        const bool ok = ReadVec3Object(ctx, v, origin);
        JS_FreeValue(ctx, v);
        if (!ok) return JS_NULL;
    }

    std::string model;
    {
        JSValue v = JS_GetPropertyStr(ctx, opts, "model");
        model = ToStdString(ctx, v);
        JS_FreeValue(ctx, v);
    }
    if (model.empty()) return JS_NULL;

    Vec3 mins{-32.0f, -32.0f, 0.0f};
    {
        JSValue v = JS_GetPropertyStr(ctx, opts, "mins");
        if (JS_IsObject(v)) ReadVec3Object(ctx, v, mins);
        JS_FreeValue(ctx, v);
    }
    Vec3 maxs{32.0f, 32.0f, 96.0f};
    {
        JSValue v = JS_GetPropertyStr(ctx, opts, "maxs");
        if (JS_IsObject(v)) ReadVec3Object(ctx, v, maxs);
        JS_FreeValue(ctx, v);
    }

    const int sequence = GetPropInt(ctx, opts, "sequence", 0);
    const float framerate = static_cast<float>(GetPropDouble(ctx, opts, "framerate", 1.0));
    const float scale = static_cast<float>(GetPropDouble(ctx, opts, "scale", 1.0));

    ColorRgb color{255, 255, 255};
    {
        JSValue v = JS_GetPropertyStr(ctx, opts, "color");
        if (JS_IsObject(v)) color = ReadColorRgb(ctx, v, color);
        JS_FreeValue(ctx, v);
    }

    const int renderFx = GetPropInt(ctx, opts, "renderFx", 0);
    const int renderAmt = GetPropInt(ctx, opts, "renderAmt", 255);

    const int ent = engine::CreateBossEntity(origin, model.c_str(), mins, maxs,
                                             sequence, framerate, scale, color, renderFx, renderAmt);
    if (ent <= 0) return JS_NULL;
    OwnEntity(ctx, ent);
    return WrapEntity(ctx, ent);
}

JSValue Entities_destroyBoss(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    const int entityId = argc >= 1 ? ToInt32(ctx, argv[0], 0) : 0;
    if (IsReloadCandidateForeignEntity(ctx, entityId)) {
        return RejectReloadCandidateMutation(ctx, "boss destruction");
    }
    engine::DestroyBossEntity(entityId);
    ReleaseOwnedEntity(ctx, entityId);
    return JS_UNDEFINED;
}

JSValue Entities_findByClass(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    JSValue arr = JS_NewArray(ctx);
    const std::string cls = argc >= 1 ? ToStdString(ctx, argv[0]) : "";
    const auto ents = engine::FindEntitiesByClass(cls.c_str());
    for (size_t i = 0; i < ents.size(); ++i) {
        JS_SetPropertyUint32(ctx, arr, static_cast<uint32_t>(i), WrapEntity(ctx, ents[i]));
    }
    return arr;
}

JSValue Entities_findInSphere(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    JSValue arr = JS_NewArray(ctx);
    Vec3 origin{};
    if (argc < 2 || !ReadVec3Object(ctx, argv[0], origin)) return arr;
    const float radius = static_cast<float>(ToDouble(ctx, argv[1], 0.0));
    const auto ents = engine::FindEntitiesInSphere(origin, radius);
    for (size_t i = 0; i < ents.size(); ++i) {
        JS_SetPropertyUint32(ctx, arr, static_cast<uint32_t>(i), WrapEntity(ctx, ents[i]));
    }
    return arr;
}

JSValue Entities_isHullVacant(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    Vec3 origin{};
    if (argc < 1 || !ReadVec3Object(ctx, argv[0], origin)) return JS_FALSE;
    const bool ducked = argc >= 2 ? ToBool(ctx, argv[1], false) : false;
    const int ignoreEnt = argc >= 3 ? ToInt32(ctx, argv[2], 0) : 0;
    return JS_NewBool(ctx, engine::IsHullVacant(origin, ducked, ignoreEnt));
}

JSValue Entities_traceLine(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    Vec3 start{};
    Vec3 end{};
    if (argc < 2 || !ReadVec3Object(ctx, argv[0], start) || !ReadVec3Object(ctx, argv[1], end)) {
        return JS_NULL;
    }
    const int ignoreEnt = argc >= 3 ? ToInt32(ctx, argv[2], 0) : 0;
    const bool ignoreMonsters = argc >= 4 ? ToBool(ctx, argv[3], false) : false;
    const engine::TraceLineResult tr = engine::TraceLine(start, end, ignoreEnt, ignoreMonsters);
    JSValue obj = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, obj, "endPos", MakeVec3Object(ctx, tr.endPos));
    JS_SetPropertyStr(ctx, obj, "planeNormal", MakeVec3Object(ctx, tr.planeNormal));
    JS_SetPropertyStr(ctx, obj, "fraction", JS_NewFloat64(ctx, tr.fraction));
    JS_SetPropertyStr(ctx, obj, "hitEnt", JS_NewInt32(ctx, tr.hitEnt));
    JS_SetPropertyStr(ctx, obj, "allSolid", JS_NewBool(ctx, tr.allSolid));
    JS_SetPropertyStr(ctx, obj, "startSolid", JS_NewBool(ctx, tr.startSolid));
    return obj;
}

JSValue Entities_traceHull(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    Vec3 start{};
    Vec3 end{};
    if (argc < 2 || !ReadVec3Object(ctx, argv[0], start) || !ReadVec3Object(ctx, argv[1], end)) {
        return JS_NULL;
    }
    const int hullType = argc >= 3 ? ToInt32(ctx, argv[2], 1) : 1;
    const int ignoreEnt = argc >= 4 ? ToInt32(ctx, argv[3], 0) : 0;
    const bool ignoreMonsters = argc >= 5 ? ToBool(ctx, argv[4], false) : false;
    const engine::TraceLineResult tr = engine::TraceHull(start, end, hullType, ignoreEnt, ignoreMonsters);
    JSValue obj = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, obj, "endPos", MakeVec3Object(ctx, tr.endPos));
    JS_SetPropertyStr(ctx, obj, "planeNormal", MakeVec3Object(ctx, tr.planeNormal));
    JS_SetPropertyStr(ctx, obj, "fraction", JS_NewFloat64(ctx, tr.fraction));
    JS_SetPropertyStr(ctx, obj, "hitEnt", JS_NewInt32(ctx, tr.hitEnt));
    JS_SetPropertyStr(ctx, obj, "allSolid", JS_NewBool(ctx, tr.allSolid));
    JS_SetPropertyStr(ctx, obj, "startSolid", JS_NewBool(ctx, tr.startSolid));
    return obj;
}

JSValue Entities_getWeaponClip(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    return JS_NewInt32(ctx, engine::GetWeaponClip(argc >= 1 ? ToInt32(ctx, argv[0], -1) : -1));
}

JSValue Entities_setWeaponClip(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    if (argc >= 2) engine::SetWeaponClip(ToInt32(ctx, argv[0], -1), ToInt32(ctx, argv[1], 0));
    return JS_UNDEFINED;
}

JSValue Entities_getWeaponMaxBpAmmo(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    return JS_NewInt32(ctx, engine::GetWeaponMaxBpAmmo(argc >= 1 ? ToInt32(ctx, argv[0], 0) : 0));
}

JSValue Entities_getWeaponMaxClip(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    return JS_NewInt32(ctx, engine::GetWeaponMaxClip(argc >= 1 ? ToInt32(ctx, argv[0], 0) : 0));
}

JSValue Entities_getWeaponIdByName(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    const std::string cls = argc >= 1 ? ToStdString(ctx, argv[0]) : "";
    return JS_NewInt32(ctx, engine::GetWeaponIdByName(cls.c_str()));
}


} // namespace reze::vm_internal

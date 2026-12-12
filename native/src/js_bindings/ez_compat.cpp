#include "js_bindings/internal.h"
#include "bridge/ez_compat_host.h"

#include <cstring>

namespace reze::vm_internal {

namespace {

void EnsureDispatcherInstalled() {
    // Reinstall unconditionally: ez_compat::Shutdown()/ClearActionDispatcher()
    // reset the host-side dispatcher, so a sticky "installed" flag would leave
    // it empty after a shutdown/reload cycle. SetActionDispatcher is idempotent.
    // Exception: never replace the dispatcher while a JS dispatch is already in
    // flight -- a re-entrant setActionHandler from inside a handler must not
    // destroy the std::function that is currently executing. The already
    // installed lambdas read st->ezActionHandler dynamically, so skipping the
    // reinstall here loses nothing.
    if (reze::js_host::JsDispatchDepth() > 0) return;
    reze::ez_compat::ActionDispatcher disp{};
    disp.callInt = [](const char* op, int p1, int p2, int p3, float f1, const char* s1) -> int {
        auto* st = reze::js_host::ActiveContextState();
        if (!st || !st->ctx || JS_IsUndefined(st->ezActionHandler)) return 0;
        JSContext* ctx = st->ctx;
        // WatchdogGuard already applies the watchdog scale internally.
        reze::js_host::WatchdogGuard wd(reze::js_host::kCallbackWatchdogSec);
        reze::js_host::JsDispatchGuard dg;
        JSValue argv[7] = {
            JS_NewString(ctx, "int"),
            JS_NewString(ctx, op ? op : ""),
            JS_NewInt32(ctx, p1),
            JS_NewInt32(ctx, p2),
            JS_NewInt32(ctx, p3),
            JS_NewFloat64(ctx, static_cast<double>(f1)),
            JS_NewString(ctx, s1 ? s1 : ""),
        };
        // Dup the handler so a re-entrant setActionHandler(null) cannot free
        // it underneath this call.
        JSValue handler = JS_DupValue(ctx, st->ezActionHandler);
        JSValue ret = JS_Call(ctx, handler, JS_UNDEFINED, 7, argv);
        JS_FreeValue(ctx, handler);
        for (auto& a : argv) JS_FreeValue(ctx, a);
        int out = 0;
        if (JS_IsException(ret)) {
            reze::js_host::ReportException(ctx, "ez_compat.callInt");
        } else {
            out = ToInt32(ctx, ret, 0);
        }
        JS_FreeValue(ctx, ret);
        if (!wd.Tripped()) reze::js_host::DrainPendingJobs(ctx);
        return out;
    };

    disp.callFloat = [](const char* op, int p1, int p2, float f1, const char* s1) -> float {
        auto* st = reze::js_host::ActiveContextState();
        if (!st || !st->ctx || JS_IsUndefined(st->ezActionHandler)) return 0.0f;
        JSContext* ctx = st->ctx;
        reze::js_host::WatchdogGuard wd(reze::js_host::kCallbackWatchdogSec);
        reze::js_host::JsDispatchGuard dg;
        JSValue argv[7] = {
            JS_NewString(ctx, "float"),
            JS_NewString(ctx, op ? op : ""),
            JS_NewInt32(ctx, p1),
            JS_NewInt32(ctx, p2),
            JS_NewInt32(ctx, 0),
            JS_NewFloat64(ctx, static_cast<double>(f1)),
            JS_NewString(ctx, s1 ? s1 : ""),
        };
        JSValue handler = JS_DupValue(ctx, st->ezActionHandler);
        JSValue ret = JS_Call(ctx, handler, JS_UNDEFINED, 7, argv);
        JS_FreeValue(ctx, handler);
        for (auto& a : argv) JS_FreeValue(ctx, a);
        float out = 0.0f;
        if (JS_IsException(ret)) {
            reze::js_host::ReportException(ctx, "ez_compat.callFloat");
        } else {
            out = static_cast<float>(ToDouble(ctx, ret, 0.0));
        }
        JS_FreeValue(ctx, ret);
        if (!wd.Tripped()) reze::js_host::DrainPendingJobs(ctx);
        return out;
    };

    disp.callString = [](const char* op, int p1, int p2, const char* s1, char* outBuf, int outLen) -> int {
        if (!outBuf || outLen <= 0) return 0;
        outBuf[0] = '\0';
        auto* st = reze::js_host::ActiveContextState();
        if (!st || !st->ctx || JS_IsUndefined(st->ezActionHandler)) return 0;
        JSContext* ctx = st->ctx;
        reze::js_host::WatchdogGuard wd(reze::js_host::kCallbackWatchdogSec);
        reze::js_host::JsDispatchGuard dg;
        JSValue argv[7] = {
            JS_NewString(ctx, "string"),
            JS_NewString(ctx, op ? op : ""),
            JS_NewInt32(ctx, p1),
            JS_NewInt32(ctx, p2),
            JS_NewInt32(ctx, 0),
            JS_NewFloat64(ctx, 0.0),
            JS_NewString(ctx, s1 ? s1 : ""),
        };
        JSValue handler = JS_DupValue(ctx, st->ezActionHandler);
        JSValue ret = JS_Call(ctx, handler, JS_UNDEFINED, 7, argv);
        JS_FreeValue(ctx, handler);
        for (auto& a : argv) JS_FreeValue(ctx, a);
        int written = 0;
        if (JS_IsException(ret)) {
            reze::js_host::ReportException(ctx, "ez_compat.callString");
        } else if (!JS_IsUndefined(ret) && !JS_IsNull(ret)) {
            std::string str = ToStdString(ctx, ret, "");
            const size_t copyLen = std::min(str.size(), static_cast<size_t>(outLen - 1));
            if (copyLen > 0) std::memcpy(outBuf, str.data(), copyLen);
            outBuf[copyLen] = '\0';
            written = static_cast<int>(copyLen);
        }
        JS_FreeValue(ctx, ret);
        if (!wd.Tripped()) reze::js_host::DrainPendingJobs(ctx);
        return written;
    };

    disp.onRegistryChanged = [](const char* kind, int id) {
        auto* st = reze::js_host::ActiveContextState();
        if (!st || !st->ctx || JS_IsUndefined(st->ezRegistryHandler)) return;
        JSContext* ctx = st->ctx;
        reze::js_host::WatchdogGuard wd(reze::js_host::kCallbackWatchdogSec);
        reze::js_host::JsDispatchGuard dg;
        JSValue argv[2] = {
            JS_NewString(ctx, kind ? kind : ""),
            JS_NewInt32(ctx, id),
        };
        JSValue handler = JS_DupValue(ctx, st->ezRegistryHandler);
        JSValue ret = JS_Call(ctx, handler, JS_UNDEFINED, 2, argv);
        JS_FreeValue(ctx, handler);
        JS_FreeValue(ctx, argv[0]);
        JS_FreeValue(ctx, argv[1]);
        if (JS_IsException(ret)) {
            reze::js_host::ReportException(ctx, "ez_compat.onRegistryChanged");
        }
        JS_FreeValue(ctx, ret);
        if (!wd.Tripped()) reze::js_host::DrainPendingJobs(ctx);
    };

    reze::ez_compat::SetActionDispatcher(std::move(disp));
}

void CopyToFixed(char* dst, int cap, const std::string& src) {
    if (!dst || cap <= 0) return;
    const size_t n = std::min(src.size(), static_cast<size_t>(cap - 1));
    if (n > 0) std::memcpy(dst, src.data(), n);
    dst[n] = '\0';
}

RezeEzHumanClassRecord ReadHumanClassObj(JSContext* ctx, JSValueConst obj) {
    RezeEzHumanClassRecord r{};
    if (JS_IsObject(obj)) {
        JSValue vName = JS_GetPropertyStr(ctx, obj, "name");
        JSValue vDesc = JS_GetPropertyStr(ctx, obj, "desc");
        JSValue vModel = JS_GetPropertyStr(ctx, obj, "model");
        CopyToFixed(r.name, kRezeEzMaxNameLen, ToStdString(ctx, vName, ""));
        CopyToFixed(r.desc, kRezeEzMaxDescLen, ToStdString(ctx, vDesc, ""));
        CopyToFixed(r.model, kRezeEzMaxNameLen, ToStdString(ctx, vModel, ""));
        JS_FreeValue(ctx, vName);
        JS_FreeValue(ctx, vDesc);
        JS_FreeValue(ctx, vModel);
        r.health = static_cast<float>(GetPropDouble(ctx, obj, "health", 100.0));
        r.armor = static_cast<float>(GetPropDouble(ctx, obj, "armor", 0.0));
        r.speedFactor = GetPropBool(ctx, obj, "speedFactor", false) ? 1 : 0;
        r.speed = static_cast<float>(GetPropDouble(ctx, obj, "speed", 0.0));
        r.gravity = static_cast<float>(GetPropDouble(ctx, obj, "gravity", 800.0));
        r.level = GetPropInt(ctx, obj, "level", 0);
    }
    return r;
}

RezeEzZombieClassRecord ReadZombieClassObj(JSContext* ctx, JSValueConst obj) {
    RezeEzZombieClassRecord r{};
    if (JS_IsObject(obj)) {
        JSValue vName = JS_GetPropertyStr(ctx, obj, "name");
        JSValue vDesc = JS_GetPropertyStr(ctx, obj, "desc");
        JSValue vModel = JS_GetPropertyStr(ctx, obj, "model");
        JSValue vMelee = JS_GetPropertyStr(ctx, obj, "melee");
        CopyToFixed(r.name, kRezeEzMaxNameLen, ToStdString(ctx, vName, ""));
        CopyToFixed(r.desc, kRezeEzMaxDescLen, ToStdString(ctx, vDesc, ""));
        CopyToFixed(r.model, kRezeEzMaxNameLen, ToStdString(ctx, vModel, ""));
        CopyToFixed(r.melee, kRezeEzMaxPathLen, ToStdString(ctx, vMelee, ""));
        JS_FreeValue(ctx, vName);
        JS_FreeValue(ctx, vDesc);
        JS_FreeValue(ctx, vModel);
        JS_FreeValue(ctx, vMelee);
        r.health = static_cast<float>(GetPropDouble(ctx, obj, "health", 10000.0));
        r.speed = static_cast<float>(GetPropDouble(ctx, obj, "speed", 300.0));
        r.gravity = static_cast<float>(GetPropDouble(ctx, obj, "gravity", 640.0));
        r.knockback = static_cast<float>(GetPropDouble(ctx, obj, "knockback", 200.0));
        r.level = GetPropInt(ctx, obj, "level", 0);
    }
    return r;
}

} // namespace

JSValue EzCompat_isAttached(JSContext* ctx, JSValueConst /*tv*/, int /*argc*/, JSValueConst* /*argv*/) {
    return JS_NewBool(ctx, reze::ez_compat::IsBridgeAttached() ? 1 : 0);
}

JSValue EzCompat_setActionHandler(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    auto* st = reze::js_host::GetCtxState(ctx);
    if (!st) return JS_UNDEFINED;
    if (!JS_IsUndefined(st->ezActionHandler)) {
        JS_FreeValue(ctx, st->ezActionHandler);
        st->ezActionHandler = JS_UNDEFINED;
    }
    if (argc >= 1 && JS_IsFunction(ctx, argv[0])) {
        st->ezActionHandler = JS_DupValue(ctx, argv[0]);
        EnsureDispatcherInstalled();
    }
    return JS_UNDEFINED;
}

JSValue EzCompat_setRegistryHandler(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    auto* st = reze::js_host::GetCtxState(ctx);
    if (!st) return JS_UNDEFINED;
    if (!JS_IsUndefined(st->ezRegistryHandler)) {
        JS_FreeValue(ctx, st->ezRegistryHandler);
        st->ezRegistryHandler = JS_UNDEFINED;
    }
    if (argc >= 1 && JS_IsFunction(ctx, argv[0])) {
        st->ezRegistryHandler = JS_DupValue(ctx, argv[0]);
        EnsureDispatcherInstalled();
    }
    return JS_UNDEFINED;
}

JSValue EzCompat_getItems(JSContext* ctx, JSValueConst /*tv*/, int /*argc*/, JSValueConst* /*argv*/) {
    const auto list = reze::ez_compat::GetItemsSnapshot();
    JSValue arr = JS_NewArray(ctx);
    for (size_t i = 0; i < list.size(); ++i) {
        JSValue obj = JS_NewObject(ctx);
        JS_SetPropertyStr(ctx, obj, "id", JS_NewInt32(ctx, static_cast<int>(i)));
        JS_SetPropertyStr(ctx, obj, "name", JS_NewString(ctx, list[i].name));
        JS_SetPropertyStr(ctx, obj, "cost", JS_NewInt32(ctx, list[i].cost));
        JS_SetPropertyStr(ctx, obj, "limit", JS_NewInt32(ctx, list[i].limit));
        JS_SetPropertyStr(ctx, obj, "level", JS_NewInt32(ctx, list[i].level));
        JS_SetPropertyStr(ctx, obj, "globalLimit", JS_NewInt32(ctx, list[i].globalLimit));
        JS_SetPropertyStr(ctx, obj, "vipFlags", JS_NewInt32(ctx, list[i].vipFlags));
        JS_SetPropertyUint32(ctx, arr, static_cast<uint32_t>(i), obj);
    }
    return arr;
}

JSValue EzCompat_getHumanClasses(JSContext* ctx, JSValueConst /*tv*/, int /*argc*/, JSValueConst* /*argv*/) {
    const auto list = reze::ez_compat::GetHumanClassesSnapshot();
    JSValue arr = JS_NewArray(ctx);
    for (size_t i = 0; i < list.size(); ++i) {
        JSValue obj = JS_NewObject(ctx);
        JS_SetPropertyStr(ctx, obj, "id", JS_NewInt32(ctx, static_cast<int>(i)));
        JS_SetPropertyStr(ctx, obj, "name", JS_NewString(ctx, list[i].name));
        JS_SetPropertyStr(ctx, obj, "desc", JS_NewString(ctx, list[i].desc));
        JS_SetPropertyStr(ctx, obj, "model", JS_NewString(ctx, list[i].model));
        JS_SetPropertyStr(ctx, obj, "health", JS_NewFloat64(ctx, list[i].health));
        JS_SetPropertyStr(ctx, obj, "armor", JS_NewFloat64(ctx, list[i].armor));
        JS_SetPropertyStr(ctx, obj, "speedFactor", JS_NewBool(ctx, list[i].speedFactor ? 1 : 0));
        JS_SetPropertyStr(ctx, obj, "speed", JS_NewFloat64(ctx, list[i].speed));
        JS_SetPropertyStr(ctx, obj, "gravity", JS_NewFloat64(ctx, list[i].gravity));
        JS_SetPropertyStr(ctx, obj, "level", JS_NewInt32(ctx, list[i].level));
        JS_SetPropertyUint32(ctx, arr, static_cast<uint32_t>(i), obj);
    }
    return arr;
}

JSValue EzCompat_getZombieClasses(JSContext* ctx, JSValueConst /*tv*/, int /*argc*/, JSValueConst* /*argv*/) {
    const auto list = reze::ez_compat::GetZombieClassesSnapshot();
    JSValue arr = JS_NewArray(ctx);
    for (size_t i = 0; i < list.size(); ++i) {
        JSValue obj = JS_NewObject(ctx);
        JS_SetPropertyStr(ctx, obj, "id", JS_NewInt32(ctx, static_cast<int>(i)));
        JS_SetPropertyStr(ctx, obj, "name", JS_NewString(ctx, list[i].name));
        JS_SetPropertyStr(ctx, obj, "desc", JS_NewString(ctx, list[i].desc));
        JS_SetPropertyStr(ctx, obj, "model", JS_NewString(ctx, list[i].model));
        JS_SetPropertyStr(ctx, obj, "melee", JS_NewString(ctx, list[i].melee));
        JS_SetPropertyStr(ctx, obj, "health", JS_NewFloat64(ctx, list[i].health));
        JS_SetPropertyStr(ctx, obj, "speed", JS_NewFloat64(ctx, list[i].speed));
        JS_SetPropertyStr(ctx, obj, "gravity", JS_NewFloat64(ctx, list[i].gravity));
        JS_SetPropertyStr(ctx, obj, "knockback", JS_NewFloat64(ctx, list[i].knockback));
        JS_SetPropertyStr(ctx, obj, "level", JS_NewInt32(ctx, list[i].level));
        JS_SetPropertyUint32(ctx, arr, static_cast<uint32_t>(i), obj);
    }
    return arr;
}

JSValue EzCompat_getGamemodes(JSContext* ctx, JSValueConst /*tv*/, int /*argc*/, JSValueConst* /*argv*/) {
    const auto list = reze::ez_compat::GetGamemodesSnapshot();
    JSValue obj = JS_NewObject(ctx);
    JSValue arr = JS_NewArray(ctx);
    for (size_t i = 0; i < list.size(); ++i) {
        JS_SetPropertyUint32(ctx, arr, static_cast<uint32_t>(i), JS_NewString(ctx, list[i].c_str()));
    }
    JS_SetPropertyStr(ctx, obj, "list", arr);
    JS_SetPropertyStr(ctx, obj, "defaultId", JS_NewInt32(ctx, reze::ez_compat::GetDefaultGamemodeId()));
    JS_SetPropertyStr(ctx, obj, "currentId", JS_NewInt32(ctx, reze::ez_compat::GetCurrentGamemodeId()));
    JS_SetPropertyStr(ctx, obj, "nextId", JS_NewInt32(ctx, reze::ez_compat::GetNextGamemodeId()));
    return obj;
}

JSValue EzCompat_setGamemodeState(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    if (argc >= 1) reze::ez_compat::SetCurrentGamemodeId(ToInt32(ctx, argv[0], kZeGameInvalid));
    if (argc >= 2) reze::ez_compat::SetNextGamemodeId(ToInt32(ctx, argv[1], kZeGameInvalid));
    return JS_UNDEFINED;
}

JSValue EzCompat_getAmbience(JSContext* ctx, JSValueConst /*tv*/, int /*argc*/, JSValueConst* /*argv*/) {
    const auto list = reze::ez_compat::GetAmbienceSnapshot();
    JSValue arr = JS_NewArray(ctx);
    for (size_t i = 0; i < list.size(); ++i) {
        JSValue obj = JS_NewObject(ctx);
        JS_SetPropertyStr(ctx, obj, "id", JS_NewInt32(ctx, static_cast<int>(i)));
        JS_SetPropertyStr(ctx, obj, "modeName", JS_NewString(ctx, list[i].modeName.c_str()));
        JS_SetPropertyStr(ctx, obj, "soundPath", JS_NewString(ctx, list[i].soundPath.c_str()));
        JS_SetPropertyStr(ctx, obj, "lengthSec", JS_NewInt32(ctx, list[i].lengthSec));
        JS_SetPropertyUint32(ctx, arr, static_cast<uint32_t>(i), obj);
    }
    return arr;
}

JSValue EzCompat_syncXVars(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    if (argc < 1 || !JS_IsObject(argv[0])) return JS_UNDEFINED;
    RezeEzXVars xv = reze::ez_compat::GetXVarsSnapshot();
    JSValueConst o = argv[0];
    xv.roundNum = GetPropInt(ctx, o, "roundNum", xv.roundNum);
    xv.roundTime = GetPropInt(ctx, o, "roundTime", xv.roundTime);
    xv.fixSpawn = GetPropInt(ctx, o, "fixSpawn", xv.fixSpawn);
    xv.gameStarted = GetPropInt(ctx, o, "gameStarted", xv.gameStarted);
    xv.gameChosen = GetPropInt(ctx, o, "gameChosen", xv.gameChosen);
    xv.respawnAsZombie = GetPropInt(ctx, o, "respawnAsZombie", xv.respawnAsZombie);
    xv.updateAvailable = GetPropInt(ctx, o, "updateAvailable", xv.updateAvailable);
    xv.blockInfectEff = GetPropInt(ctx, o, "blockInfectEff", xv.blockInfectEff);
    xv.sky3dEnt = GetPropInt(ctx, o, "sky3dEnt", xv.sky3dEnt);
    xv.freezeZombie = GetPropInt(ctx, o, "freezeZombie", xv.freezeZombie);
    xv.weaponsDisabled = GetPropInt(ctx, o, "weaponsDisabled", xv.weaponsDisabled);
    xv.itemsDisabled = GetPropInt(ctx, o, "itemsDisabled", xv.itemsDisabled);
    reze::ez_compat::SyncXVars(xv);
    return JS_UNDEFINED;
}

JSValue EzCompat_setWeaponModel(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    if (argc < 4) return JS_FALSE;
    const int pid = ToInt32(ctx, argv[0], 0);
    const int wid = ToInt32(ctx, argv[1], 0);
    const bool isWorld = ToBool(ctx, argv[2], false);
    const std::string model = ToStdString(ctx, argv[3], "");
    return JS_NewBool(ctx, reze::ez_compat::SetWeaponModelOverride(pid, wid, isWorld, model.c_str()) ? 1 : 0);
}

JSValue EzCompat_removeWeaponModel(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    if (argc < 3) return JS_FALSE;
    const int pid = ToInt32(ctx, argv[0], 0);
    const int wid = ToInt32(ctx, argv[1], 0);
    const bool isWorld = ToBool(ctx, argv[2], false);
    return JS_NewBool(ctx, reze::ez_compat::RemoveWeaponModelOverride(pid, wid, isWorld) ? 1 : 0);
}

JSValue EzCompat_consumeMenuText(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    const int kind = argc >= 1 ? ToInt32(ctx, argv[0], kZeMenuTextItem) : kZeMenuTextItem;
    const std::string s = reze::ez_compat::ConsumeMenuText(kind);
    return JS_NewString(ctx, s.c_str());
}

JSValue EzCompat_fireForward(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    const auto* cb = reze::ez_compat::GetBridgeCallbacks();
    if (!cb || argc < 1) return JS_NewInt32(ctx, 0);
    const std::string name = ToStdString(ctx, argv[0], "");

    auto argInt = [&](int idx, int def = 0) { return idx < argc ? ToInt32(ctx, argv[idx], def) : def; };
    auto argFloat = [&](int idx, float def = 0.0f) { return idx < argc ? static_cast<float>(ToDouble(ctx, argv[idx], def)) : def; };
    auto argStr = [&](int idx) { return idx < argc ? ToStdString(ctx, argv[idx], "") : std::string(); };

    if (name == "ze_game_started_pre" && cb->fwd_game_started_pre) {
        return JS_NewInt32(ctx, cb->fwd_game_started_pre());
    }
    if (name == "ze_game_started" && cb->fwd_game_started) {
        cb->fwd_game_started();
        return JS_NewInt32(ctx, 0);
    }
    if (name == "ze_user_humanized_pre" && cb->fwd_user_humanized_pre) {
        return JS_NewInt32(ctx, cb->fwd_user_humanized_pre(argInt(1)));
    }
    if (name == "ze_user_humanized" && cb->fwd_user_humanized) {
        cb->fwd_user_humanized(argInt(1));
        return JS_NewInt32(ctx, 0);
    }
    if (name == "ze_user_infected_pre" && cb->fwd_user_infected_pre) {
        return JS_NewInt32(ctx, cb->fwd_user_infected_pre(argInt(1), argInt(2), argFloat(3)));
    }
    if (name == "ze_user_infected" && cb->fwd_user_infected) {
        cb->fwd_user_infected(argInt(1), argInt(2));
        return JS_NewInt32(ctx, 0);
    }
    if (name == "ze_user_infected_ex" && cb->fwd_user_infected_ex) {
        cb->fwd_user_infected_ex(argInt(1), argInt(2), argInt(3));
        return JS_NewInt32(ctx, 0);
    }
    if (name == "ze_user_spawn_post" && cb->fwd_user_spawn_post) {
        cb->fwd_user_spawn_post(argInt(1));
        return JS_NewInt32(ctx, 0);
    }
    if (name == "ze_user_killed_post" && cb->fwd_user_killed_post) {
        cb->fwd_user_killed_post(argInt(1), argInt(2), argInt(3));
        return JS_NewInt32(ctx, 0);
    }
    if (name == "ze_user_last_human" && cb->fwd_user_last_human) {
        cb->fwd_user_last_human(argInt(1));
        return JS_NewInt32(ctx, 0);
    }
    if (name == "ze_user_last_zombie" && cb->fwd_user_last_zombie) {
        cb->fwd_user_last_zombie(argInt(1));
        return JS_NewInt32(ctx, 0);
    }
    if (name == "ze_user_authorized" && cb->fwd_user_authorized) {
        const std::string auth = argStr(2);
        cb->fwd_user_authorized(argInt(1), auth.c_str(), argInt(3), argInt(4), argFloat(5));
        return JS_NewInt32(ctx, 0);
    }
    if (name == "ze_user_namechanged" && cb->fwd_user_namechanged) {
        const std::string nw = argStr(2);
        const std::string ol = argStr(3);
        cb->fwd_user_namechanged(argInt(1), nw.c_str(), ol.c_str());
        return JS_NewInt32(ctx, 0);
    }
    if (name == "ze_user_disconnected" && cb->fwd_user_disconnected) {
        return JS_NewInt32(ctx, cb->fwd_user_disconnected(argInt(1)));
    }
    if (name == "ze_roundend" && cb->fwd_roundend) {
        cb->fwd_roundend(argInt(1));
        return JS_NewInt32(ctx, 0);
    }
    if (name == "ze_frost_freeze_start" && cb->fwd_frost_freeze_start) {
        return JS_NewInt32(ctx, cb->fwd_frost_freeze_start(argInt(1)));
    }
    if (name == "ze_frost_freeze_end" && cb->fwd_frost_freeze_end) {
        return JS_NewInt32(ctx, cb->fwd_frost_freeze_end(argInt(1)));
    }
    if (name == "ze_fire_burn_start" && cb->fwd_fire_burn_start) {
        return JS_NewInt32(ctx, cb->fwd_fire_burn_start(argInt(1)));
    }
    if (name == "ze_fire_burn_end" && cb->fwd_fire_burn_end) {
        return JS_NewInt32(ctx, cb->fwd_fire_burn_end(argInt(1)));
    }
    if (name == "ze_res_fw_zombie_sound" && cb->fwd_res_zombie_sound) {
        char buf[kRezeEzMaxPathLen]{};
        CopyToFixed(buf, kRezeEzMaxPathLen, argStr(3));
        const int res = cb->fwd_res_zombie_sound(argInt(1), argInt(2), buf, kRezeEzMaxPathLen);
        JSValue out = JS_NewObject(ctx);
        JS_SetPropertyStr(ctx, out, "result", JS_NewInt32(ctx, res));
        JS_SetPropertyStr(ctx, out, "sound", JS_NewString(ctx, buf));
        return out;
    }
    if (name == "ze_zombie_appear" && cb->fwd_zombie_appear) {
        std::vector<int> ids;
        if (argc >= 2 && JS_IsArray(argv[1])) {
            JSValue lenVal = JS_GetPropertyStr(ctx, argv[1], "length");
            const uint32_t len = ToUint32(ctx, lenVal, 0);
            JS_FreeValue(ctx, lenVal);
            ids.reserve(std::min<uint32_t>(len, kRezeEzMaxPlayers));
            for (uint32_t i = 0; i < len && ids.size() < kRezeEzMaxPlayers; ++i) {
                JSValue elem = JS_GetPropertyUint32(ctx, argv[1], i);
                ids.push_back(ToInt32(ctx, elem, 0));
                JS_FreeValue(ctx, elem);
            }
        }
        cb->fwd_zombie_appear(ids.empty() ? nullptr : ids.data(), static_cast<int>(ids.size()));
        return JS_NewInt32(ctx, 0);
    }
    if (name == "ze_zombie_release" && cb->fwd_zombie_release) {
        cb->fwd_zombie_release();
        return JS_NewInt32(ctx, 0);
    }
    if (name == "ze_grenade_exploded" && cb->fwd_grenade_exploded) {
        Vec3 v{};
        if (argc >= 4) ReadVec3Object(ctx, argv[3], v);
        const float orig[3] = {v.x, v.y, v.z};
        cb->fwd_grenade_exploded(argInt(1), argInt(2), orig);
        return JS_NewInt32(ctx, 0);
    }
    if (name == "ze_take_knockback" && cb->fwd_take_knockback) {
        Vec3 v{};
        if (argc >= 4) ReadVec3Object(ctx, argv[3], v);
        float vel[3] = {v.x, v.y, v.z};
        const int res = cb->fwd_take_knockback(argInt(1), argInt(2), vel);
        JSValue out = JS_NewObject(ctx);
        JS_SetPropertyStr(ctx, out, "result", JS_NewInt32(ctx, res));
        JS_SetPropertyStr(ctx, out, "velocity", MakeVec3Object(ctx, Vec3{vel[0], vel[1], vel[2]}));
        return out;
    }
    if (name == "ze_select_item_pre" && cb->fwd_select_item_pre) {
        reze::ez_compat::ClearMenuText(kZeMenuTextItem);
        const int res = cb->fwd_select_item_pre(argInt(1), argInt(2), argInt(3), argInt(4));
        const std::string txt = reze::ez_compat::ConsumeMenuText(kZeMenuTextItem);
        JSValue out = JS_NewObject(ctx);
        JS_SetPropertyStr(ctx, out, "result", JS_NewInt32(ctx, res));
        JS_SetPropertyStr(ctx, out, "menuText", JS_NewString(ctx, txt.c_str()));
        return out;
    }
    if (name == "ze_select_item_post" && cb->fwd_select_item_post) {
        cb->fwd_select_item_post(argInt(1), argInt(2), argInt(3));
        return JS_NewInt32(ctx, 0);
    }
    if (name == "ze_select_hclass_pre" && cb->fwd_select_hclass_pre) {
        reze::ez_compat::ClearMenuText(kZeMenuTextHClass);
        const RezeEzHumanClassRecord rec = argc >= 6 ? ReadHumanClassObj(ctx, argv[5]) : RezeEzHumanClassRecord{};
        const int res = cb->fwd_select_hclass_pre(argInt(1), argInt(2), argInt(3), argInt(4), &rec);
        const std::string txt = reze::ez_compat::ConsumeMenuText(kZeMenuTextHClass);
        JSValue out = JS_NewObject(ctx);
        JS_SetPropertyStr(ctx, out, "result", JS_NewInt32(ctx, res));
        JS_SetPropertyStr(ctx, out, "menuText", JS_NewString(ctx, txt.c_str()));
        return out;
    }
    if (name == "ze_select_hclass_post" && cb->fwd_select_hclass_post) {
        const RezeEzHumanClassRecord rec = argc >= 5 ? ReadHumanClassObj(ctx, argv[4]) : RezeEzHumanClassRecord{};
        cb->fwd_select_hclass_post(argInt(1), argInt(2), argInt(3), &rec);
        return JS_NewInt32(ctx, 0);
    }
    if (name == "ze_select_zclass_pre" && cb->fwd_select_zclass_pre) {
        reze::ez_compat::ClearMenuText(kZeMenuTextZClass);
        const RezeEzZombieClassRecord rec = argc >= 6 ? ReadZombieClassObj(ctx, argv[5]) : RezeEzZombieClassRecord{};
        const int res = cb->fwd_select_zclass_pre(argInt(1), argInt(2), argInt(3), argInt(4), &rec);
        const std::string txt = reze::ez_compat::ConsumeMenuText(kZeMenuTextZClass);
        JSValue out = JS_NewObject(ctx);
        JS_SetPropertyStr(ctx, out, "result", JS_NewInt32(ctx, res));
        JS_SetPropertyStr(ctx, out, "menuText", JS_NewString(ctx, txt.c_str()));
        return out;
    }
    if (name == "ze_select_zclass_post" && cb->fwd_select_zclass_post) {
        const RezeEzZombieClassRecord rec = argc >= 5 ? ReadZombieClassObj(ctx, argv[4]) : RezeEzZombieClassRecord{};
        cb->fwd_select_zclass_post(argInt(1), argInt(2), argInt(3), &rec);
        return JS_NewInt32(ctx, 0);
    }
    if (name == "ze_gamemode_chosen_pre" && cb->fwd_gamemode_chosen_pre) {
        return JS_NewInt32(ctx, cb->fwd_gamemode_chosen_pre(argInt(1), argInt(2), argInt(3)));
    }
    if (name == "ze_gamemode_chosen" && cb->fwd_gamemode_chosen) {
        cb->fwd_gamemode_chosen(argInt(1), argInt(2));
        return JS_NewInt32(ctx, 0);
    }

    return JS_NewInt32(ctx, 0);
}

} // namespace reze::vm_internal

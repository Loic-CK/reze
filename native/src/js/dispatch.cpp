#include "js/host_internal.h"

#include <algorithm>
#include <cmath>
#include <cstring>
#include <string>
#include <string_view>
#include <vector>

namespace reze::js_host::dispatch {

JSValue JsCancelEvent(JSContext* ctx, JSValueConst thisVal, int /*argc*/, JSValueConst* /*argv*/) {
    JS_SetPropertyStr(ctx, thisVal, "cancelled", JS_TRUE);
    return JS_UNDEFINED;
}

namespace {

JSValue GetCancelPrototype(JSContext* ctx) {
    VmContextState* state = GetCtxState(ctx);
    if (!state) return JS_UNDEFINED;
    if (JS_IsUndefined(state->cancelProto)) {
        JSValue proto = JS_NewObject(ctx);
        JS_SetPropertyStr(ctx, proto, "cancel",
                          JS_NewCFunction(ctx, JsCancelEvent, "cancel", 0));
        state->cancelProto = proto;
    }
    return state->cancelProto;
}

} // namespace

JSValue MakeCancellableObject(JSContext* ctx) {
    // Share a single per-context prototype carrying `cancel()` instead of
    // allocating a fresh JS CFunction closure on every hook event.
    JSValue proto = GetCancelPrototype(ctx);
    JSValue obj = JS_IsUndefined(proto) ? JS_NewObject(ctx) : JS_NewObjectProto(ctx, proto);
    if (JS_IsUndefined(proto)) {
        JS_SetPropertyStr(ctx, obj, "cancel",
                          JS_NewCFunction(ctx, JsCancelEvent, "cancel", 0));
    }
    JS_SetPropertyStr(ctx, obj, "cancelled", JS_FALSE);
    return obj;
}

void FreeCancelPrototype(VmContextState* state) {
    if (!state || !state->ctx) return;
    if (!JS_IsUndefined(state->cancelProto)) {
        JS_FreeValue(state->ctx, state->cancelProto);
        state->cancelProto = JS_UNDEFINED;
    }
}

const std::vector<EventListener>* FindListeners(const VmContextState* state,
                                                std::string_view eventName) {
    if (!state) return nullptr;
    auto it = state->listeners.find(eventName);
    if (it == state->listeners.end() || it->second.empty()) return nullptr;
    return &it->second;
}

bool HasListeners(const VmContextState* state, const char* eventName) {
    return eventName && FindListeners(state, eventName) != nullptr;
}

void DispatchResolved(VmContextState* state, const char* eventName,
                      const std::vector<EventListener>& listeners,
                      int argc, JSValueConst* argv) {
    if (!state || !state->ctx || listeners.empty()) return;

    JSContext* ctx = state->ctx;
    // Duplicate listener list so listeners may safely unsubscribe during
    // dispatch. The common case (<= 8 listeners) rides a zero-allocation
    // stack buffer; only a larger fan-out pays for the heap vector. Every
    // dup below is matched by exactly one free in the cleanup loop, so the
    // Dup/Free balance holds even when the dispatch loop breaks early.
    JSValue fnsSmall[8];
    std::vector<JSValue> fnsBig;
    const size_t listenerCount = listeners.size();
    JSValue* fns = nullptr;
    if (listenerCount <= 8) {
        fns = fnsSmall;
    } else {
        fnsBig.resize(listenerCount);
        fns = fnsBig.data();
    }
    for (size_t i = 0; i < listenerCount; ++i) {
        fns[i] = JS_DupValue(ctx, listeners[i].fn);
    }

    JsDispatchGuard dispatchGuard;
    // Nested `reze` events emitted inside JS are already covered by the
    // outermost dispatch's wall time, so only the outermost dispatch adds to
    // the current frame's JS accumulator (anti-double-counting).
    const bool isOutermost = (JsDispatchDepth() == 1);
    const double t0 = NowMonotonicSec();
    const bool isMapStart = eventName && std::strcmp(eventName, "map_start") == 0;
    const double eventWatchdogSec =
        isMapStart ? kReloadWatchdogSec : kEventDispatchWatchdogSec;
    WatchdogGuard eventWd(eventWatchdogSec);
    for (size_t i = 0; i < listenerCount; ++i) {
        JSValue fn = fns[i];
        if (!ActiveContextState() || ActiveContextState()->ctx != ctx) break;
        if (eventWd.Tripped()) break; // aggregate per-event budget exhausted
        const double callbackWatchdogSec =
            isMapStart ? kReloadWatchdogSec : kCallbackWatchdogSec;
        WatchdogGuard wd(callbackWatchdogSec);
        if (wd.Tripped() || eventWd.Tripped()) break; // outer watchdog already tripped
        JSValue ret = JS_Call(ctx, fn, JS_UNDEFINED, argc, argv);
        if (JS_IsException(ret)) {
            ReportException(ctx, eventName);
        }
        JS_FreeValue(ctx, ret);
        if (!wd.Tripped() && !eventWd.Tripped()) {
            DrainPendingJobs(ctx);
        }
        if (eventWd.Tripped()) break;
    }

    for (size_t i = 0; i < listenerCount; ++i) {
        JS_FreeValue(ctx, fns[i]);
    }

    const double elapsedMs = (NowMonotonicSec() - t0) * 1000.0;
    RecordEventDispatch(elapsedMs);
    // Only the outermost dispatch adds to the current frame's JS accumulator;
    // nested events are already covered by the outer wall time (anti-double-counting).
    profiler::RecordEvent(eventName, elapsedMs, listenerCount, isOutermost);
}

void DispatchRaw(VmContextState* state, const char* eventName, int argc, JSValueConst* argv) {
    if (!state || !state->ctx || !eventName) return;
    const auto* listeners = FindListeners(state, eventName);
    if (!listeners) return;
    DispatchResolved(state, eventName, *listeners, argc, argv);
}

HookResult ReadCancelledResult(JSContext* ctx, JSValueConst evObj) {
    JSValue cancelled = JS_GetPropertyStr(ctx, evObj, "cancelled");
    if (JS_IsException(cancelled)) {
        ClearPendingException(ctx);
        JS_FreeValue(ctx, cancelled);
        return HookResult::Continue;
    }
    const int b = JS_ToBool(ctx, cancelled);
    if (b < 0) ClearPendingException(ctx);
    JS_FreeValue(ctx, cancelled);
    return b > 0 ? HookResult::Supercede : HookResult::Continue;
}

void ReadFloatProp(JSContext* ctx, JSValueConst obj, const char* key, float& ioVal) {
    JSValue v = JS_GetPropertyStr(ctx, obj, key);
    if (JS_IsException(v)) {
        ClearPendingException(ctx);
        JS_FreeValue(ctx, v);
        return;
    }
    double d = 0.0;
    if (JS_ToFloat64(ctx, &d, v) == 0) {
        // Reject NaN/inf (including float overflow) rather than storing it.
        const float f = static_cast<float>(d);
        if (std::isfinite(f)) ioVal = f;
    } else {
        ClearPendingException(ctx);
    }
    JS_FreeValue(ctx, v);
}

void ReadBoolProp(JSContext* ctx, JSValueConst obj, const char* key, bool& ioVal) {
    JSValue v = JS_GetPropertyStr(ctx, obj, key);
    if (JS_IsException(v)) {
        ClearPendingException(ctx);
        JS_FreeValue(ctx, v);
        return;
    }
    if (!JS_IsUndefined(v)) {
        const int b = JS_ToBool(ctx, v);
        if (b < 0) {
            ClearPendingException(ctx);
        } else {
            ioVal = b != 0;
        }
    }
    JS_FreeValue(ctx, v);
}

void ReadIntProp(JSContext* ctx, JSValueConst obj, const char* key, int& ioVal) {
    JSValue v = JS_GetPropertyStr(ctx, obj, key);
    if (JS_IsException(v)) {
        ClearPendingException(ctx);
        JS_FreeValue(ctx, v);
        return;
    }
    int32_t i = 0;
    if (JS_ToInt32(ctx, &i, v) == 0) {
        ioVal = i;
    } else {
        ClearPendingException(ctx);
    }
    JS_FreeValue(ctx, v);
}

void ReadStringProp(JSContext* ctx, JSValueConst obj, const char* key, std::string& ioVal) {
    JSValue v = JS_GetPropertyStr(ctx, obj, key);
    if (JS_IsException(v)) {
        ClearPendingException(ctx);
        JS_FreeValue(ctx, v);
        return;
    }
    if (JS_IsString(v)) {
        const char* s = JS_ToCString(ctx, v);
        if (s) {
            ioVal = s;
            JS_FreeCString(ctx, s);
        } else {
            ClearPendingException(ctx);
        }
    }
    JS_FreeValue(ctx, v);
}

} // namespace reze::js_host::dispatch

namespace reze::vm_internal {

uint64_t AddEventListener(JSContext* ctx, const std::string& eventName, JSValue fn) {
    js_host::VmContextState* state = js_host::GetCtxState(ctx);
    if (!state) return 0;
    const uint64_t id = state->nextListenerId++;
    state->listeners[eventName].push_back(js_host::EventListener{id, JS_DupValue(ctx, fn)});
    return id;
}

bool RemoveEventListenerById(JSContext* ctx, const std::string& eventName, uint64_t listenerId) {
    js_host::VmContextState* state = js_host::GetCtxState(ctx);
    if (!state) return false;
    auto it = state->listeners.find(eventName);
    if (it == state->listeners.end()) return false;
    auto& vec = it->second;
    for (auto vit = vec.begin(); vit != vec.end(); ++vit) {
        if (vit->id == listenerId) {
            JS_FreeValue(ctx, vit->fn);
            vec.erase(vit);
            return true;
        }
    }
    return false;
}

bool RemoveEventListenerByFn(JSContext* ctx, const std::string& eventName, JSValueConst fn) {
    js_host::VmContextState* state = js_host::GetCtxState(ctx);
    if (!state) return false;
    auto it = state->listeners.find(eventName);
    if (it == state->listeners.end()) return false;
    auto& vec = it->second;
    bool removed = false;
    for (auto vit = vec.begin(); vit != vec.end();) {
        if (JS_IsStrictEqual(ctx, vit->fn, fn)) {
            JS_FreeValue(ctx, vit->fn);
            vit = vec.erase(vit);
            removed = true;
        } else {
            ++vit;
        }
    }
    return removed;
}

void RegisterJsCommand(JSContext* ctx, const std::string& cmdName, JSValue fn) {
    js_host::VmContextState* state = js_host::GetCtxState(ctx);
    if (!state || cmdName.empty()) return;

    const std::string lower = js_host::ToLowerStr(cmdName);
    auto it = state->serverCommands.find(lower);
    if (it != state->serverCommands.end()) {
        JS_FreeValue(ctx, it->second);
        it->second = JS_DupValue(ctx, fn);
    } else {
        state->serverCommands.emplace(lower, JS_DupValue(ctx, fn));
    }
    engine::RegisterServerCommand(cmdName.c_str());
}

uint32_t AddTimer(JSContext* ctx, JSValue fn, double delayMs, bool repeat) {
    js_host::VmContextState* state = js_host::GetCtxState(ctx);
    if (!state) return 0;

    const double delaySec = std::max(0.0, delayMs / 1000.0);
    const double nowSec = js_host::NowMonotonicSec();

    js_host::TimerEntry t{};
    t.id = state->nextTimerId++;
    t.intervalSec = std::max(0.001, delaySec);
    t.nextFireSec = nowSec + delaySec;
    t.repeat = repeat;
    t.cancelled = false;
    t.fn = JS_DupValue(ctx, fn);
    state->timers.push_back(t);
    return t.id;
}

void CancelTimer(JSContext* ctx, uint32_t timerId) {
    js_host::VmContextState* state = js_host::GetCtxState(ctx);
    if (!state) return;
    for (auto& t : state->timers) {
        if (t.id == timerId) {
            t.cancelled = true;
            break;
        }
    }
}

void RegisterMenuCallback(JSContext* ctx, int menuId, JSValue fn) {
    js_host::VmContextState* state = js_host::GetCtxState(ctx);
    if (!state || menuId <= 0) return;
    auto it = state->menuCallbacks.find(menuId);
    if (it != state->menuCallbacks.end()) {
        JS_FreeValue(ctx, it->second);
        it->second = JS_DupValue(ctx, fn);
    } else {
        state->menuCallbacks.emplace(menuId, JS_DupValue(ctx, fn));
    }
}


} // namespace reze::vm_internal

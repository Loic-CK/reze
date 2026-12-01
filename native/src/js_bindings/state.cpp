#include "js_bindings/internal.h"

namespace reze::vm_internal {

JSValue State_get(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    if (argc < 1) return JS_UNDEFINED;
    bool found = false;
    const std::string raw = StateGetJson(ToStdString(ctx, argv[0]), found);
    if (!found) return JS_UNDEFINED;
    JSValue parsed = JS_ParseJSON(ctx, raw.c_str(), raw.size(), "reze.state");
    if (JS_IsException(parsed)) {
        ClearPendingException(ctx);
        return JS_UNDEFINED;
    }
    return parsed;
}

JSValue State_set(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    if (argc < 2) return JS_UNDEFINED;
    const std::string key = ToStdString(ctx, argv[0]);
    if (JS_IsUndefined(argv[1])) {
        StateDelete(key);
        return JS_UNDEFINED;
    }
    JSValue jsonVal = JS_JSONStringify(ctx, argv[1], JS_UNDEFINED, JS_UNDEFINED);
    if (JS_IsException(jsonVal)) {
        ClearPendingException(ctx);
    } else if (JS_IsString(jsonVal)) {
        const char* raw = JS_ToCString(ctx, jsonVal);
        if (raw) {
            StateSetJson(key, raw);
            JS_FreeCString(ctx, raw);
        } else {
            ClearPendingException(ctx);
        }
    }
    JS_FreeValue(ctx, jsonVal);
    return JS_UNDEFINED;
}

JSValue State_del(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    return JS_NewBool(ctx, argc >= 1 && StateDelete(ToStdString(ctx, argv[0])));
}

JSValue State_has(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    return JS_NewBool(ctx, argc >= 1 && StateHas(ToStdString(ctx, argv[0])));
}

JSValue State_clear(JSContext* /*ctx*/, JSValueConst /*tv*/, int /*argc*/, JSValueConst* /*argv*/) {
    StateClear();
    return JS_UNDEFINED;
}

JSValue Storage_load(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    if (argc < 2) return JS_NULL;
    bool found = false;
    const std::string raw = StorageLoadJson(ToStdString(ctx, argv[0]), ToStdString(ctx, argv[1]), found);
    if (!found) return JS_NULL;
    JSValue parsed = JS_ParseJSON(ctx, raw.c_str(), raw.size(), "reze.storage");
    if (JS_IsException(parsed)) {
        ClearPendingException(ctx);
        return JS_NULL;
    }
    return parsed;
}

JSValue Storage_save(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    if (argc < 3) return JS_FALSE;
    const std::string ns = ToStdString(ctx, argv[0]);
    const std::string key = ToStdString(ctx, argv[1]);
    JSValue jsonVal = JS_JSONStringify(ctx, argv[2], JS_UNDEFINED, JS_UNDEFINED);
    bool ok = false;
    if (JS_IsException(jsonVal)) {
        ClearPendingException(ctx);
    } else if (JS_IsString(jsonVal)) {
        const char* raw = JS_ToCString(ctx, jsonVal);
        if (raw) {
            ok = StorageSaveJson(ns, key, raw);
            JS_FreeCString(ctx, raw);
        } else {
            ClearPendingException(ctx);
        }
    }
    JS_FreeValue(ctx, jsonVal);
    return JS_NewBool(ctx, ok);
}

JSValue Storage_remove(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    if (argc < 2) return JS_FALSE;
    return JS_NewBool(ctx, StorageRemove(ToStdString(ctx, argv[0]), ToStdString(ctx, argv[1])));
}

JSValue Perf_nowMs(JSContext* ctx, JSValueConst /*tv*/, int /*argc*/, JSValueConst* /*argv*/) {
    return JS_NewFloat64(ctx, PerfNowMs());
}

JSValue Perf_begin(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    return JS_NewInt32(ctx, PerfBegin(argc >= 1 ? ToStdString(ctx, argv[0], "sample") : "sample"));
}

JSValue Perf_end(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    return JS_NewFloat64(ctx, PerfEnd(argc >= 1 ? ToInt32(ctx, argv[0], 0) : 0));
}

JSValue Perf_snapshot(JSContext* ctx, JSValueConst /*tv*/, int /*argc*/, JSValueConst* /*argv*/) {
    const auto snap = PerfSnapshot();
    JSValue obj = JS_NewObject(ctx);
    for (const auto& [label, e] : snap) {
        JSValue item = JS_NewObject(ctx);
        JS_SetPropertyStr(ctx, item, "calls", JS_NewFloat64(ctx, static_cast<double>(e.calls)));
        JS_SetPropertyStr(ctx, item, "avgMs", JS_NewFloat64(ctx, e.calls > 0 ? (e.totalMs / static_cast<double>(e.calls)) : 0.0));
        JS_SetPropertyStr(ctx, item, "totalMs", JS_NewFloat64(ctx, e.totalMs));
        JS_SetPropertyStr(ctx, item, "p95Ms", JS_NewFloat64(ctx, e.p95Ms));
        JS_SetPropertyStr(ctx, item, "p99Ms", JS_NewFloat64(ctx, e.p99Ms));
        JS_SetPropertyStr(ctx, item, "maxMs", JS_NewFloat64(ctx, e.maxMs));
        JS_SetPropertyStr(ctx, obj, label.c_str(), item);
    }
    return obj;
}

JSValue Perf_reset(JSContext* ctx, JSValueConst /*tv*/, int /*argc*/, JSValueConst* /*argv*/) {
    (void)ctx;
    PerfReset();
    return JS_UNDEFINED;
}

JSValue Perf_report(JSContext* ctx, JSValueConst /*tv*/, int /*argc*/, JSValueConst* /*argv*/) {
    const std::string json = PerfReportJson();
    JSValue val = JS_ParseJSON(ctx, json.c_str(), json.size(), "<reze.perf.report>");
    if (JS_IsException(val)) {
        ClearPendingException(ctx);
        return JS_NULL;
    }
    return val;
}

JSValue Vec_add(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    Vec3 a{}, b{};
    if (argc >= 2) { ReadVec3Object(ctx, argv[0], a); ReadVec3Object(ctx, argv[1], b); }
    return MakeVec3Object(ctx, a + b);
}

JSValue Vec_sub(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    Vec3 a{}, b{};
    if (argc >= 2) { ReadVec3Object(ctx, argv[0], a); ReadVec3Object(ctx, argv[1], b); }
    return MakeVec3Object(ctx, a - b);
}

JSValue Vec_scale(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    Vec3 a{};
    if (argc >= 1) ReadVec3Object(ctx, argv[0], a);
    const float s = static_cast<float>(argc >= 2 ? ToDouble(ctx, argv[1], 1.0) : 1.0);
    return MakeVec3Object(ctx, a * s);
}

JSValue Vec_dot(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    Vec3 a{}, b{};
    if (argc >= 2) { ReadVec3Object(ctx, argv[0], a); ReadVec3Object(ctx, argv[1], b); }
    return JS_NewFloat64(ctx, a.dot(b));
}

JSValue Vec_length(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    Vec3 a{};
    if (argc >= 1) ReadVec3Object(ctx, argv[0], a);
    return JS_NewFloat64(ctx, a.length());
}

JSValue Vec_length2D(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    Vec3 a{};
    if (argc >= 1) ReadVec3Object(ctx, argv[0], a);
    return JS_NewFloat64(ctx, a.length2D());
}

JSValue Vec_distance(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    Vec3 a{}, b{};
    if (argc >= 2) { ReadVec3Object(ctx, argv[0], a); ReadVec3Object(ctx, argv[1], b); }
    return JS_NewFloat64(ctx, a.distTo(b));
}

JSValue Vec_normalize(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    Vec3 a{};
    if (argc >= 1) ReadVec3Object(ctx, argv[0], a);
    return MakeVec3Object(ctx, a.normalized());
}


} // namespace reze::vm_internal

#include "js_bindings/internal.h"

#include <cstring>

namespace reze::vm_internal {

namespace {
template <typename Fn>
JSCFunction* ToJSCFunction(Fn fn) {
    static_assert(sizeof(fn) == sizeof(JSCFunction*), "incompatible function pointer size");
    JSCFunction* out = nullptr;
    std::memcpy(&out, &fn, sizeof(out));
    return out;
}
}  // namespace

static JSClassID g_playerClassId = 0;
static JSClassID g_entityClassId = 0;

void SetMethod(JSContext* ctx, JSValueConst obj, const char* name, JSCFunction* fn, int argc) {
    JS_SetPropertyStr(ctx, obj, name, JS_NewCFunction(ctx, fn, name, argc));
}

void SetGetterSetter(JSContext* ctx, JSValueConst obj, const char* name,
                     JSValue (*getter)(JSContext*, JSValueConst),
                     JSValue (*setter)(JSContext*, JSValueConst, JSValueConst)) {
    JSAtom atom = JS_NewAtom(ctx, name);
    JSValue g = JS_UNDEFINED;
    if (getter) {
        g = JS_NewCFunction2(ctx, ToJSCFunction(getter), name, 0, JS_CFUNC_getter, 0);
    }
    JSValue s = JS_UNDEFINED;
    if (setter) {
        s = JS_NewCFunction2(ctx, ToJSCFunction(setter), name, 1, JS_CFUNC_setter, 0);
    }
    JS_DefinePropertyGetSet(ctx, obj, atom, g, s, JS_PROP_CONFIGURABLE | JS_PROP_ENUMERABLE);
    JS_FreeAtom(ctx, atom);
}

void ClearPendingException(JSContext* ctx) {
    JSValue exc = JS_GetException(ctx);
    JS_FreeValue(ctx, exc);
}

std::string ToStdString(JSContext* ctx, JSValueConst val, const char* fallback) {
    if (JS_IsUndefined(val) || JS_IsNull(val)) return fallback;
    // JS_ToCStringLen preserves embedded NUL bytes, unlike JS_ToCString +
    // std::string(const char*) which truncates at the first NUL.
    size_t len = 0;
    const char* s = JS_ToCStringLen(ctx, &len, val);
    if (!s) {
        ClearPendingException(ctx);
        return fallback;
    }
    std::string out(s, len);
    JS_FreeCString(ctx, s);
    return out;
}

int32_t ToInt32(JSContext* ctx, JSValueConst val, int32_t fallback) {
    if (JS_IsUndefined(val) || JS_IsNull(val)) return fallback;
    int32_t out = fallback;
    if (JS_ToInt32(ctx, &out, val) != 0) {
        ClearPendingException(ctx);
        return fallback;
    }
    return out;
}

uint32_t ToUint32(JSContext* ctx, JSValueConst val, uint32_t fallback) {
    if (JS_IsUndefined(val) || JS_IsNull(val)) return fallback;
    uint32_t out = fallback;
    if (JS_ToUint32(ctx, &out, val) != 0) {
        ClearPendingException(ctx);
        return fallback;
    }
    return out;
}

double ToDouble(JSContext* ctx, JSValueConst val, double fallback) {
    if (JS_IsUndefined(val) || JS_IsNull(val)) return fallback;
    double out = fallback;
    if (JS_ToFloat64(ctx, &out, val) != 0) {
        ClearPendingException(ctx);
        return fallback;
    }
    // NaN/inf must never leak into engine math; fall back instead.
    if (!std::isfinite(out)) return fallback;
    return out;
}

bool ToBool(JSContext* ctx, JSValueConst val, bool fallback) {
    if (JS_IsUndefined(val) || JS_IsNull(val)) return fallback;
    const int b = JS_ToBool(ctx, val);
    if (b < 0) {
        ClearPendingException(ctx);
        return fallback;
    }
    return b != 0;
}

double GetPropDouble(JSContext* ctx, JSValueConst obj, const char* key, double fallback) {
    if (!JS_IsObject(obj)) return fallback;
    JSValue v = JS_GetPropertyStr(ctx, obj, key);
    if (JS_IsException(v)) {
        ClearPendingException(ctx);
        JS_FreeValue(ctx, v);
        return fallback;
    }
    const double out = ToDouble(ctx, v, fallback);
    JS_FreeValue(ctx, v);
    return out;
}

int32_t GetPropInt(JSContext* ctx, JSValueConst obj, const char* key, int32_t fallback) {
    if (!JS_IsObject(obj)) return fallback;
    JSValue v = JS_GetPropertyStr(ctx, obj, key);
    if (JS_IsException(v)) {
        ClearPendingException(ctx);
        JS_FreeValue(ctx, v);
        return fallback;
    }
    const int32_t out = ToInt32(ctx, v, fallback);
    JS_FreeValue(ctx, v);
    return out;
}

bool GetPropBool(JSContext* ctx, JSValueConst obj, const char* key, bool fallback) {
    if (!JS_IsObject(obj)) return fallback;
    JSValue v = JS_GetPropertyStr(ctx, obj, key);
    if (JS_IsException(v)) {
        ClearPendingException(ctx);
        JS_FreeValue(ctx, v);
        return fallback;
    }
    const bool out = ToBool(ctx, v, fallback);
    JS_FreeValue(ctx, v);
    return out;
}

uint8_t ClampByte(int32_t v) {
    if (v < 0) return 0;
    if (v > 255) return 255;
    return static_cast<uint8_t>(v);
}

ColorRgb ReadColorRgb(JSContext* ctx, JSValueConst obj, ColorRgb fallback) {
    if (!JS_IsObject(obj)) return fallback;
    ColorRgb c = fallback;
    c.r = ClampByte(GetPropInt(ctx, obj, "r", fallback.r));
    c.g = ClampByte(GetPropInt(ctx, obj, "g", fallback.g));
    c.b = ClampByte(GetPropInt(ctx, obj, "b", fallback.b));
    return c;
}

HudParams ReadHudParams(JSContext* ctx, JSValueConst obj) {
    HudParams p{};
    if (!JS_IsObject(obj)) return p;
    p.r = ClampByte(GetPropInt(ctx, obj, "r", p.r));
    p.g = ClampByte(GetPropInt(ctx, obj, "g", p.g));
    p.b = ClampByte(GetPropInt(ctx, obj, "b", p.b));
    p.x = static_cast<float>(GetPropDouble(ctx, obj, "x", p.x));
    p.y = static_cast<float>(GetPropDouble(ctx, obj, "y", p.y));
    p.effects = GetPropInt(ctx, obj, "effects", p.effects);
    p.fxTime = static_cast<float>(GetPropDouble(ctx, obj, "fxTime", p.fxTime));
    p.holdTime = static_cast<float>(GetPropDouble(ctx, obj, "holdTime", p.holdTime));
    p.fadeIn = static_cast<float>(GetPropDouble(ctx, obj, "fadeIn", p.fadeIn));
    p.fadeOut = static_cast<float>(GetPropDouble(ctx, obj, "fadeOut", p.fadeOut));
    p.channel = GetPropInt(ctx, obj, "channel", p.channel);
    return p;
}

DhudParams ReadDhudParams(JSContext* ctx, JSValueConst obj) {
    DhudParams p{};
    if (!JS_IsObject(obj)) return p;
    p.r = ClampByte(GetPropInt(ctx, obj, "r", p.r));
    p.g = ClampByte(GetPropInt(ctx, obj, "g", p.g));
    p.b = ClampByte(GetPropInt(ctx, obj, "b", p.b));
    p.x = static_cast<float>(GetPropDouble(ctx, obj, "x", p.x));
    p.y = static_cast<float>(GetPropDouble(ctx, obj, "y", p.y));
    p.effects = GetPropInt(ctx, obj, "effects", p.effects);
    p.fxTime = static_cast<float>(GetPropDouble(ctx, obj, "fxTime", p.fxTime));
    p.holdTime = static_cast<float>(GetPropDouble(ctx, obj, "holdTime", p.holdTime));
    p.fadeIn = static_cast<float>(GetPropDouble(ctx, obj, "fadeIn", p.fadeIn));
    p.fadeOut = static_cast<float>(GetPropDouble(ctx, obj, "fadeOut", p.fadeOut));
    return p;
}

ScreenFadeParams ReadScreenFadeParams(JSContext* ctx, JSValueConst obj) {
    ScreenFadeParams p{};
    if (!JS_IsObject(obj)) return p;
    p.durationSec = static_cast<float>(GetPropDouble(ctx, obj, "duration", p.durationSec));
    p.holdSec = static_cast<float>(GetPropDouble(ctx, obj, "hold", p.holdSec));
    p.flags = GetPropInt(ctx, obj, "flags", p.flags);
    p.r = ClampByte(GetPropInt(ctx, obj, "r", p.r));
    p.g = ClampByte(GetPropInt(ctx, obj, "g", p.g));
    p.b = ClampByte(GetPropInt(ctx, obj, "b", p.b));
    p.alpha = ClampByte(GetPropInt(ctx, obj, "alpha", p.alpha));
    return p;
}

ScreenShakeParams ReadScreenShakeParams(JSContext* ctx, JSValueConst obj) {
    ScreenShakeParams p{};
    if (!JS_IsObject(obj)) return p;
    p.amplitude = static_cast<float>(GetPropDouble(ctx, obj, "amplitude", p.amplitude));
    p.durationSec = static_cast<float>(GetPropDouble(ctx, obj, "duration", p.durationSec));
    p.frequency = static_cast<float>(GetPropDouble(ctx, obj, "frequency", p.frequency));
    return p;
}

std::string LowerStr(const std::string& s) {
    return reze::util::ToLower(s);
}

int GetPlayerId(JSValueConst thisVal) {
    return static_cast<int>(reinterpret_cast<intptr_t>(JS_GetOpaque(thisVal, g_playerClassId)));
}

int GetEntityId(JSValueConst thisVal) {
    // Entity ids are stored biased by +1 so that a non-Entity `this`
    // (opaque == nullptr) decodes to -1 instead of conflating with
    // worldspawn (entity 0).
    void* opaque = JS_GetOpaque(thisVal, g_entityClassId);
    if (!opaque) return -1;
    return static_cast<int>(reinterpret_cast<intptr_t>(opaque)) - 1;
}


JSClassID PlayerClassId() { return g_playerClassId; }
JSClassID EntityClassId() { return g_entityClassId; }

void RegisterPlayerAndEntityClasses(JSRuntime* rt) {
    if (g_playerClassId == 0) {
        JS_NewClassID(rt, &g_playerClassId);
    }
    if (g_entityClassId == 0) {
        JS_NewClassID(rt, &g_entityClassId);
    }

    JSClassDef playerDef{};
    playerDef.class_name = "Player";
    JS_NewClass(rt, g_playerClassId, &playerDef);

    JSClassDef entityDef{};
    entityDef.class_name = "Entity";
    JS_NewClass(rt, g_entityClassId, &entityDef);
}

JSValue WrapPlayer(JSContext* ctx, int playerId) {
    JSValue obj = JS_NewObjectClass(ctx, g_playerClassId);
    if (!JS_IsException(obj)) {
        JS_SetOpaque(obj, reinterpret_cast<void*>(static_cast<intptr_t>(playerId)));
    }
    return obj;
}

JSValue WrapEntity(JSContext* ctx, int entId) {
    JSValue obj = JS_NewObjectClass(ctx, g_entityClassId);
    if (!JS_IsException(obj)) {
        // Bias by +1 (see GetEntityId) so nullptr opaque means "not an Entity".
        JS_SetOpaque(obj, reinterpret_cast<void*>(static_cast<intptr_t>(entId + 1)));
    }
    return obj;
}

JSValue MakeVec3Object(JSContext* ctx, const Vec3& v) {
    JSValue obj = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, obj, "x", JS_NewFloat64(ctx, v.x));
    JS_SetPropertyStr(ctx, obj, "y", JS_NewFloat64(ctx, v.y));
    JS_SetPropertyStr(ctx, obj, "z", JS_NewFloat64(ctx, v.z));
    return obj;
}

bool ReadVec3Object(JSContext* ctx, JSValueConst val, Vec3& out) {
    if (!JS_IsObject(val)) return false;
    const double x = GetPropDouble(ctx, val, "x", 0.0);
    const double y = GetPropDouble(ctx, val, "y", 0.0);
    const double z = GetPropDouble(ctx, val, "z", 0.0);
    const float fx = static_cast<float>(x);
    const float fy = static_cast<float>(y);
    const float fz = static_cast<float>(z);
    // Reject NaN/inf (including float overflow) instead of leaking them into
    // engine math; leave `out` untouched so callers keep their defaults.
    if (!std::isfinite(fx) || !std::isfinite(fy) || !std::isfinite(fz)) return false;
    out.x = fx;
    out.y = fy;
    out.z = fz;
    return true;
}

bool ReadStrictVec3Object(JSContext* ctx, JSValueConst val, Vec3& out) {
    if (!JS_IsObject(val)) return false;
    JSValue vx = JS_GetPropertyStr(ctx, val, "x");
    JSValue vy = JS_GetPropertyStr(ctx, val, "y");
    JSValue vz = JS_GetPropertyStr(ctx, val, "z");
    bool ok = !JS_IsException(vx) && !JS_IsException(vy) && !JS_IsException(vz) &&
              JS_IsNumber(vx) && JS_IsNumber(vy) && JS_IsNumber(vz);
    double x = 0.0;
    double y = 0.0;
    double z = 0.0;
    if (ok) {
        ok = JS_ToFloat64(ctx, &x, vx) == 0 &&
             JS_ToFloat64(ctx, &y, vy) == 0 &&
             JS_ToFloat64(ctx, &z, vz) == 0;
    }
    const float fx = static_cast<float>(x);
    const float fy = static_cast<float>(y);
    const float fz = static_cast<float>(z);
    if (ok && (!std::isfinite(fx) || !std::isfinite(fy) || !std::isfinite(fz))) ok = false;
    JS_FreeValue(ctx, vx);
    JS_FreeValue(ctx, vy);
    JS_FreeValue(ctx, vz);
    if (!ok) {
        ClearPendingException(ctx);
        return false;
    }
    out.x = fx;
    out.y = fy;
    out.z = fz;
    return true;
}


} // namespace reze::vm_internal

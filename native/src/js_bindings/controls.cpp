#include "js_bindings/internal.h"

namespace reze::vm_internal {

HideMode ParseHideMode(JSContext* ctx, JSValueConst val) {
    if (JS_IsNumber(val)) {
        const int n = ToInt32(ctx, val, 0);
        if (n == 1) return HideMode::Teammates;
        if (n == 2) return HideMode::Distance;
        return HideMode::Off;
    }
    const std::string s = LowerStr(ToStdString(ctx, val, "off"));
    if (s == "teammates" || s == "all") return HideMode::Teammates;
    if (s == "distance" || s == "nearby") return HideMode::Distance;
    return HideMode::Off;
}

const char* HideModeToStr(HideMode m) {
    switch (m) {
        case HideMode::Teammates: return "teammates";
        case HideMode::Distance: return "distance";
        default: return "off";
    }
}

SemiclipMode ParseSemiclipMode(JSContext* ctx, JSValueConst val) {
    if (JS_IsNumber(val)) {
        const int n = ToInt32(ctx, val, 0);
        if (n == 1) return SemiclipMode::HumansOnly;
        if (n == 2) return SemiclipMode::AllTeammates;
        return SemiclipMode::Off;
    }
    const std::string s = LowerStr(ToStdString(ctx, val, "off"));
    if (s == "humans" || s == "humans_only") return SemiclipMode::HumansOnly;
    if (s == "all" || s == "all_teammates") return SemiclipMode::AllTeammates;
    return SemiclipMode::Off;
}

const char* SemiclipModeToStr(SemiclipMode m) {
    switch (m) {
        case SemiclipMode::HumansOnly: return "humans";
        case SemiclipMode::AllTeammates: return "all";
        default: return "off";
    }
}

JSValue Hide_setMode(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    if (argc >= 2) {
        const int id = ToInt32(ctx, argv[0], 0);
        const HideMode mode = ParseHideMode(ctx, argv[1]);
        const float radius = static_cast<float>(argc >= 3 ? ToDouble(ctx, argv[2], 0.0) : 0.0);
        engine::SetPlayerHideMode(id, mode, radius);
    }
    return JS_UNDEFINED;
}

JSValue Hide_getMode(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    const int id = argc >= 1 ? ToInt32(ctx, argv[0], 0) : 0;
    float radius = 0.0f;
    const HideMode mode = engine::GetPlayerHideMode(id, &radius);
    JSValue obj = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, obj, "mode", JS_NewString(ctx, HideModeToStr(mode)));
    JS_SetPropertyStr(ctx, obj, "radius", JS_NewFloat64(ctx, radius));
    return obj;
}

JSValue Hide_setMask(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    if (argc >= 2) engine::SetPlayerHideMask(ToInt32(ctx, argv[0], 0), ToUint32(ctx, argv[1], 0));
    return JS_UNDEFINED;
}

JSValue Hide_getMask(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    return JS_NewUint32(ctx, engine::GetPlayerHideMask(argc >= 1 ? ToInt32(ctx, argv[0], 0) : 0));
}

JSValue Hide_refresh(JSContext* /*ctx*/, JSValueConst /*tv*/, int /*argc*/, JSValueConst* /*argv*/) {
    engine::RefreshHideMasks();
    return JS_UNDEFINED;
}

JSValue Semiclip_setMode(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    if (argc >= 1) engine::SetSemiclipMode(ParseSemiclipMode(ctx, argv[0]));
    return JS_UNDEFINED;
}

JSValue Semiclip_getMode(JSContext* ctx, JSValueConst /*tv*/, int /*argc*/, JSValueConst* /*argv*/) {
    return JS_NewString(ctx, SemiclipModeToStr(engine::GetSemiclipMode()));
}

JSValue Semiclip_setPlayerTeam(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    if (argc >= 2) engine::SetSemiclipTeam(ToInt32(ctx, argv[0], 0), ToInt32(ctx, argv[1], 0));
    return JS_UNDEFINED;
}

JSValue Physics_setFastBhop(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    if (argc >= 1) engine::SetFastBhopEnabled(ToBool(ctx, argv[0], false), static_cast<float>(argc >= 2 ? ToDouble(ctx, argv[1], 450.0) : 450.0));
    return JS_UNDEFINED;
}

JSValue Physics_isFastBhop(JSContext* ctx, JSValueConst /*tv*/, int /*argc*/, JSValueConst* /*argv*/) {
    return JS_NewBool(ctx, engine::IsFastBhopEnabled());
}

JSValue Physics_getBhopMaxSpeed(JSContext* ctx, JSValueConst /*tv*/, int /*argc*/, JSValueConst* /*argv*/) {
    return JS_NewFloat64(ctx, engine::GetBhopMaxSpeed());
}

JSValue Physics_setNoJumpSlowdown(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    if (argc >= 1) engine::SetNoJumpSlowdown(ToBool(ctx, argv[0], false));
    return JS_UNDEFINED;
}

JSValue Physics_isNoJumpSlowdown(JSContext* ctx, JSValueConst /*tv*/, int /*argc*/, JSValueConst* /*argv*/) {
    return JS_NewBool(ctx, engine::IsNoJumpSlowdown());
}

JSValue Physics_setDoubleJump(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    const bool enabled = argc >= 1 ? ToBool(ctx, argv[0], false) : false;
    const float boostZ = static_cast<float>(argc >= 2 ? ToDouble(ctx, argv[1], 275.0) : 275.0);
    const uint32_t mask = argc >= 3 ? ToUint32(ctx, argv[2], 0xFFFFFFFFu) : 0xFFFFFFFFu;
    const int maxAir = argc >= 4 ? ToInt32(ctx, argv[3], 1) : 1;
    engine::SetDoubleJumpPolicy(enabled, boostZ, mask, maxAir);
    return JS_UNDEFINED;
}

// ============================================================================
// `reze.lighting` & `reze.lasers`
// ============================================================================

JSValue Lighting_setGlobal(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    if (argc >= 1) {
        const std::string pattern = ToStdString(ctx, argv[0], "m");
        const int style = argc >= 2 ? ToInt32(ctx, argv[1], 0) : 0;
        engine::SetLightStyle(style, pattern.c_str());
    }
    return JS_UNDEFINED;
}

JSValue Lighting_setPlayer(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    if (argc >= 2) {
        const int playerId = ToInt32(ctx, argv[0], 0);
        const std::string pattern = ToStdString(ctx, argv[1], "m");
        const int style = argc >= 3 ? ToInt32(ctx, argv[2], 0) : 0;
        engine::SetPlayerLightStyle(playerId, style, pattern.c_str());
    }
    return JS_UNDEFINED;
}

JSValue Lighting_reset(JSContext* /*ctx*/, JSValueConst /*tv*/, int /*argc*/, JSValueConst* /*argv*/) {
    engine::ResetLightStyle();
    return JS_UNDEFINED;
}

JSValue Lasers_spawn(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    LaserBeamSpec spec{};
    if (argc >= 1 && JS_IsObject(argv[0])) {
        JSValueConst o = argv[0];
        JSValue v = JS_GetPropertyStr(ctx, o, "startA");
        ReadVec3Object(ctx, v, spec.startA);
        JS_FreeValue(ctx, v);
        v = JS_GetPropertyStr(ctx, o, "startB");
        ReadVec3Object(ctx, v, spec.startB);
        JS_FreeValue(ctx, v);
        v = JS_GetPropertyStr(ctx, o, "velocity");
        ReadVec3Object(ctx, v, spec.velocity);
        JS_FreeValue(ctx, v);
        v = JS_GetPropertyStr(ctx, o, "color");
        spec.color = ReadColorRgb(ctx, v, spec.color);
        JS_FreeValue(ctx, v);
        v = JS_GetPropertyStr(ctx, o, "tag");
        spec.tag = ToStdString(ctx, v, "");
        JS_FreeValue(ctx, v);
        spec.durationSec = static_cast<float>(GetPropDouble(ctx, o, "durationSec", spec.durationSec));
        spec.telegraphSec = static_cast<float>(GetPropDouble(ctx, o, "telegraphSec", spec.telegraphSec));
        spec.radius = static_cast<float>(GetPropDouble(ctx, o, "radius", spec.radius));
        spec.spriteIndex = GetPropInt(ctx, o, "spriteIndex", spec.spriteIndex);
        spec.width = GetPropInt(ctx, o, "width", spec.width);
        spec.noise = GetPropInt(ctx, o, "noise", spec.noise);
        spec.brightness = GetPropInt(ctx, o, "brightness", spec.brightness);
        spec.teamMask = static_cast<uint32_t>(GetPropInt(ctx, o, "teamMask", static_cast<int32_t>(spec.teamMask)));
        spec.hitCooldownSec = static_cast<float>(GetPropDouble(ctx, o, "hitCooldownSec", spec.hitCooldownSec));
        v = JS_GetPropertyStr(ctx, o, "endcapModel");
        spec.endcapModel = ToStdString(ctx, v, "");
        JS_FreeValue(ctx, v);
        spec.endcapScale = static_cast<float>(GetPropDouble(ctx, o, "endcapScale", spec.endcapScale));
        spec.coreSpriteIndex = GetPropInt(ctx, o, "coreSpriteIndex", spec.coreSpriteIndex);
        spec.coreWidth = GetPropInt(ctx, o, "coreWidth", spec.coreWidth);
        spec.crackleSpriteIndex = GetPropInt(ctx, o, "crackleSpriteIndex", spec.crackleSpriteIndex);
        spec.crackleWidth = GetPropInt(ctx, o, "crackleWidth", spec.crackleWidth);
        spec.crackleNoise = GetPropInt(ctx, o, "crackleNoise", spec.crackleNoise);
        spec.shockwaveSpriteIndex = GetPropInt(ctx, o, "shockwaveSpriteIndex", spec.shockwaveSpriteIndex);
        spec.enableDlight = GetPropBool(ctx, o, "enableDlight", spec.enableDlight);
        spec.dlightRadius = GetPropInt(ctx, o, "dlightRadius", spec.dlightRadius);
        spec.enableSparks = GetPropBool(ctx, o, "enableSparks", spec.enableSparks);
        spec.doubleRailOffsetZ = static_cast<float>(GetPropDouble(ctx, o, "doubleRailOffsetZ", spec.doubleRailOffsetZ));
    }
    return JS_NewInt32(ctx, lasers::Spawn(spec));
}

JSValue Lasers_remove(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    return JS_NewBool(ctx, lasers::Remove(argc >= 1 ? ToInt32(ctx, argv[0], 0) : 0));
}

JSValue Lasers_clear(JSContext* /*ctx*/, JSValueConst /*tv*/, int /*argc*/, JSValueConst* /*argv*/) {
    lasers::ClearAll();
    return JS_UNDEFINED;
}

JSValue Lasers_count(JSContext* ctx, JSValueConst /*tv*/, int /*argc*/, JSValueConst* /*argv*/) {
    return JS_NewInt32(ctx, lasers::Count());
}

JSValue MakeLaserBeamInfoObject(JSContext* ctx, const LaserBeamInfo& l) {
    JSValue obj = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, obj, "id", JS_NewInt32(ctx, l.id));
    JS_SetPropertyStr(ctx, obj, "tag", JS_NewString(ctx, l.tag.c_str()));
    JS_SetPropertyStr(ctx, obj, "startA", MakeVec3Object(ctx, l.startA));
    JS_SetPropertyStr(ctx, obj, "startB", MakeVec3Object(ctx, l.startB));
    JS_SetPropertyStr(ctx, obj, "curA", MakeVec3Object(ctx, l.curA));
    JS_SetPropertyStr(ctx, obj, "curB", MakeVec3Object(ctx, l.curB));
    JS_SetPropertyStr(ctx, obj, "velocity", MakeVec3Object(ctx, l.velocity));
    JS_SetPropertyStr(ctx, obj, "elapsedSec", JS_NewFloat64(ctx, l.elapsedSec));
    JS_SetPropertyStr(ctx, obj, "telegraphSec", JS_NewFloat64(ctx, l.telegraphSec));
    JS_SetPropertyStr(ctx, obj, "durationSec", JS_NewFloat64(ctx, l.durationSec));
    JS_SetPropertyStr(ctx, obj, "active", JS_NewBool(ctx, l.active));
    JSValue color = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, color, "r", JS_NewInt32(ctx, l.color.r));
    JS_SetPropertyStr(ctx, color, "g", JS_NewInt32(ctx, l.color.g));
    JS_SetPropertyStr(ctx, color, "b", JS_NewInt32(ctx, l.color.b));
    JS_SetPropertyStr(ctx, obj, "color", color);
    return obj;
}

JSValue Lasers_list(JSContext* ctx, JSValueConst /*tv*/, int /*argc*/, JSValueConst* /*argv*/) {
    const auto infos = lasers::List();
    JSValue arr = JS_NewArray(ctx);
    for (size_t i = 0; i < infos.size(); ++i) {
        JS_SetPropertyUint32(ctx, arr, static_cast<uint32_t>(i), MakeLaserBeamInfoObject(ctx, infos[i]));
    }
    return arr;
}


} // namespace reze::vm_internal

#include "js_bindings/internal.h"

namespace reze::vm_internal {

JSValue Hud_chat(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    if (argc >= 2) engine::SendChat(ToInt32(ctx, argv[0], 0), ToStdString(ctx, argv[1]).c_str());
    return JS_UNDEFINED;
}

JSValue Hud_centerText(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    if (argc >= 2) engine::SendCenterText(ToInt32(ctx, argv[0], 0), ToStdString(ctx, argv[1]).c_str());
    return JS_UNDEFINED;
}

JSValue Hud_hud(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    if (argc >= 3) {
        engine::SendHudMessage(ToInt32(ctx, argv[0], 0), ReadHudParams(ctx, argv[1]), ToStdString(ctx, argv[2]).c_str());
    }
    return JS_UNDEFINED;
}

JSValue Hud_dhud(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    if (argc >= 3) {
        engine::SendDhudMessage(ToInt32(ctx, argv[0], 0), ReadDhudParams(ctx, argv[1]), ToStdString(ctx, argv[2]).c_str());
    }
    return JS_UNDEFINED;
}

JSValue Hud_barTime2(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    if (argc >= 2) {
        const float pct = static_cast<float>(argc >= 3 ? ToDouble(ctx, argv[2], 0.0) : 0.0);
        engine::SendBarTime2(ToInt32(ctx, argv[0], 0), ToInt32(ctx, argv[1], 0), pct);
    }
    return JS_UNDEFINED;
}

JSValue Hud_scenarioIcon(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    if (argc >= 3) {
        engine::SendScenarioIcon(ToInt32(ctx, argv[0], 0),
                                 ToBool(ctx, argv[1], false),
                                 ToStdString(ctx, argv[2]).c_str(),
                                 argc >= 4 ? ToInt32(ctx, argv[3], 255) : 255,
                                 argc >= 5 ? ToInt32(ctx, argv[4], 0) : 0,
                                 argc >= 6 ? ToInt32(ctx, argv[5], 0) : 0);
    }
    return JS_UNDEFINED;
}

JSValue Hud_statusIcon(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    if (argc >= 3) {
        engine::SendStatusIcon(ToInt32(ctx, argv[0], 0),
                               ToInt32(ctx, argv[1], 0),
                               ToStdString(ctx, argv[2]).c_str(),
                               argc >= 4 ? ToInt32(ctx, argv[3], 255) : 255,
                               argc >= 5 ? ToInt32(ctx, argv[4], 255) : 255,
                               argc >= 6 ? ToInt32(ctx, argv[5], 255) : 255);
    }
    return JS_UNDEFINED;
}

JSValue Hud_money(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    if (argc >= 2) {
        engine::SendMoney(ToInt32(ctx, argv[0], 0),
                          ToInt32(ctx, argv[1], 0),
                          argc >= 3 ? ToBool(ctx, argv[2], false) : false);
    }
    return JS_UNDEFINED;
}

JSValue Hud_screenFade(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    if (argc >= 2) engine::SendScreenFade(ToInt32(ctx, argv[0], 0), ReadScreenFadeParams(ctx, argv[1]));
    return JS_UNDEFINED;
}

JSValue Hud_screenShake(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    if (argc >= 2) engine::SendScreenShake(ToInt32(ctx, argv[0], 0), ReadScreenShakeParams(ctx, argv[1]));
    return JS_UNDEFINED;
}

JSValue Hud_statusText(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    if (argc >= 3) engine::SendStatusText(ToInt32(ctx, argv[0], 0), ToInt32(ctx, argv[1], 0), ToStdString(ctx, argv[2]).c_str());
    return JS_UNDEFINED;
}

JSValue Hud_deathMessage(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    if (argc >= 4) {
        engine::SendDeathMessage(ToInt32(ctx, argv[0], 0), ToInt32(ctx, argv[1], 0),
                                 ToBool(ctx, argv[2], false), ToStdString(ctx, argv[3]).c_str());
    }
    return JS_UNDEFINED;
}

// ============================================================================
// `reze.radar` — CS 1.6 Radar Protocol (CT: HostagePos/HostageK, T: BombDrop/BombPickup)
// ============================================================================

JSValue Radar_hostagePos(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    Vec3 origin{};
    if (argc < 3 || !ReadVec3Object(ctx, argv[2], origin)) return JS_FALSE;
    engine::SendRadarHostagePos(ToInt32(ctx, argv[0], 0),
                                argc >= 4 ? ToInt32(ctx, argv[3], 1) : 1,
                                ToInt32(ctx, argv[1], 0),
                                origin);
    return JS_UNDEFINED;
}

JSValue Radar_hostageKill(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    if (argc >= 2) engine::SendRadarHostageKill(ToInt32(ctx, argv[0], 0), ToInt32(ctx, argv[1], 0));
    return JS_UNDEFINED;
}

JSValue Radar_hostageAlert(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    Vec3 origin{};
    if (argc < 3 || !ReadVec3Object(ctx, argv[2], origin)) return JS_FALSE;
    const int target = ToInt32(ctx, argv[0], 0);
    const int slotId = ToInt32(ctx, argv[1], 0);
    engine::SendRadarHostagePos(target, 1, slotId, origin);
    engine::SendRadarHostageKill(target, slotId);
    return JS_UNDEFINED;
}

JSValue Radar_bombDrop(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    Vec3 origin{};
    if (argc < 2 || !ReadVec3Object(ctx, argv[1], origin)) return JS_FALSE;
    engine::SendRadarBombDrop(ToInt32(ctx, argv[0], 0), origin,
                              argc >= 3 ? ToBool(ctx, argv[2], false) : false);
    return JS_UNDEFINED;
}

JSValue Radar_bombPickup(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    if (argc >= 1) engine::SendRadarBombPickup(ToInt32(ctx, argv[0], 0));
    return JS_UNDEFINED;
}

JSValue Sound_emit(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    if (argc < 4) return JS_FALSE;
    const bool ok = engine::EmitSound(ToInt32(ctx, argv[0], 0),
                                      ToInt32(ctx, argv[1], 0),
                                      ToInt32(ctx, argv[2], 0),
                                      ToStdString(ctx, argv[3]).c_str(),
                                      static_cast<float>(argc >= 5 ? ToDouble(ctx, argv[4], 1.0) : 1.0),
                                      static_cast<float>(argc >= 6 ? ToDouble(ctx, argv[5], 0.8) : 0.8),
                                      argc >= 7 ? ToInt32(ctx, argv[6], 0) : 0,
                                      argc >= 8 ? ToInt32(ctx, argv[7], 100) : 100);
    return JS_NewBool(ctx, ok);
}

JSValue Sound_emitAt(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    Vec3 origin{};
    if (argc < 2 || !ReadVec3Object(ctx, argv[0], origin)) return JS_FALSE;
    const std::string sample = ToStdString(ctx, argv[1]);
    const float vol = static_cast<float>(argc >= 3 ? ToDouble(ctx, argv[2], 1.0) : 1.0);
    const float attn = static_cast<float>(argc >= 4 ? ToDouble(ctx, argv[3], 0.8) : 0.8);
    const int flags = argc >= 5 ? ToInt32(ctx, argv[4], 0) : 0;
    const int pitch = argc >= 6 ? ToInt32(ctx, argv[5], 100) : 100;
    return JS_NewBool(ctx, engine::EmitSoundAt(origin, sample.c_str(), vol, attn, flags, pitch));
}

JSValue Sound_sendAudio(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    if (argc >= 2) {
        engine::SendAudio(ToInt32(ctx, argv[0], 0), ToStdString(ctx, argv[1]).c_str(),
                          argc >= 3 ? ToInt32(ctx, argv[2], 100) : 100);
    }
    return JS_UNDEFINED;
}

JSValue Fx_beamCylinder(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    Vec3 origin{};
    if (argc < 3 || !ReadVec3Object(ctx, argv[0], origin)) return JS_UNDEFINED;
    const float radius = static_cast<float>(ToDouble(ctx, argv[1], 100.0));
    const int sprite = ToInt32(ctx, argv[2], 0);
    JSValueConst opts = argc >= 4 ? argv[3] : JS_UNDEFINED;

    ColorRgb color{255, 255, 255};
    if (JS_IsObject(opts)) {
        JSValue cVal = JS_GetPropertyStr(ctx, opts, "color");
        color = ReadColorRgb(ctx, cVal, color);
        JS_FreeValue(ctx, cVal);
    }

    engine::SendBeamCylinder(origin, radius, sprite,
                             GetPropInt(ctx, opts, "startFrame", 0),
                             GetPropInt(ctx, opts, "frameRate", 10),
                             GetPropInt(ctx, opts, "lifeTenths", 5),
                             GetPropInt(ctx, opts, "width", 16),
                             GetPropInt(ctx, opts, "noise", 0),
                             color,
                             GetPropInt(ctx, opts, "brightness", 200),
                             GetPropInt(ctx, opts, "speed", 0));
    return JS_UNDEFINED;
}

JSValue Fx_beamFollow(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    if (argc < 5) return JS_UNDEFINED;
    engine::SendBeamFollow(ToInt32(ctx, argv[0], 0),
                           ToInt32(ctx, argv[1], 0),
                           ToInt32(ctx, argv[2], 10),
                           ToInt32(ctx, argv[3], 8),
                           ReadColorRgb(ctx, argv[4]),
                           argc >= 6 ? ToInt32(ctx, argv[5], 200) : 200);
    return JS_UNDEFINED;
}

JSValue Fx_beamPoints(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    Vec3 start{}, end{};
    if (argc < 6 || !ReadVec3Object(ctx, argv[0], start) || !ReadVec3Object(ctx, argv[1], end)) {
        return JS_UNDEFINED;
    }
    engine::SendBeamPoints(start, end,
                           ToInt32(ctx, argv[2], 0),
                           ToInt32(ctx, argv[3], 10),
                           ToInt32(ctx, argv[4], 8),
                           argc >= 8 ? ToInt32(ctx, argv[7], 0) : 0,
                           ReadColorRgb(ctx, argv[5]),
                           argc >= 7 ? ToInt32(ctx, argv[6], 200) : 200,
                           argc >= 9 ? ToInt32(ctx, argv[8], 0) : 0);
    return JS_UNDEFINED;
}

JSValue Fx_beamPointsTo(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    Vec3 start{}, end{};
    if (argc < 7 || !ReadVec3Object(ctx, argv[1], start) || !ReadVec3Object(ctx, argv[2], end)) {
        return JS_UNDEFINED;
    }
    engine::SendBeamPointsTo(ToInt32(ctx, argv[0], 0),
                             start, end,
                             ToInt32(ctx, argv[3], 0),
                             ToInt32(ctx, argv[4], 10),
                             ToInt32(ctx, argv[5], 8),
                             argc >= 9 ? ToInt32(ctx, argv[8], 0) : 0,
                             ReadColorRgb(ctx, argv[6]),
                             argc >= 8 ? ToInt32(ctx, argv[7], 200) : 200,
                             argc >= 10 ? ToInt32(ctx, argv[9], 0) : 0);
    return JS_UNDEFINED;
}

JSValue Fx_beamEnts(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    if (argc < 6) return JS_UNDEFINED;
    engine::SendBeamEnts(ToInt32(ctx, argv[0], 0),
                         ToInt32(ctx, argv[1], 0),
                         ToInt32(ctx, argv[2], 0),
                         ToInt32(ctx, argv[3], 10),
                         ToInt32(ctx, argv[4], 8),
                         argc >= 8 ? ToInt32(ctx, argv[7], 0) : 0,
                         ReadColorRgb(ctx, argv[5]),
                         argc >= 7 ? ToInt32(ctx, argv[6], 200) : 200,
                         argc >= 9 ? ToInt32(ctx, argv[8], 0) : 0);
    return JS_UNDEFINED;
}

JSValue Fx_killBeam(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    if (argc >= 1) engine::SendKillBeam(ToInt32(ctx, argv[0], 0));
    return JS_UNDEFINED;
}

JSValue Fx_dlight(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    Vec3 origin{};
    if (argc < 4 || !ReadVec3Object(ctx, argv[0], origin)) return JS_UNDEFINED;
    engine::SendDLight(origin,
                       ClampByte(ToInt32(ctx, argv[1], 24)),
                       ReadColorRgb(ctx, argv[2]),
                       ClampByte(ToInt32(ctx, argv[3], 10)),
                       ClampByte(argc >= 5 ? ToInt32(ctx, argv[4], 10) : 10));
    return JS_UNDEFINED;
}

JSValue Fx_tempSprite(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    Vec3 origin{};
    if (argc < 2 || !ReadVec3Object(ctx, argv[0], origin)) return JS_UNDEFINED;
    engine::SendTempSprite(origin,
                           ToInt32(ctx, argv[1], 0),
                           ClampByte(argc >= 3 ? ToInt32(ctx, argv[2], 10) : 10),
                           ClampByte(argc >= 4 ? ToInt32(ctx, argv[3], 200) : 200));
    return JS_UNDEFINED;
}

JSValue Fx_sparks(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    Vec3 origin{};
    if (argc < 1 || !ReadVec3Object(ctx, argv[0], origin)) return JS_UNDEFINED;
    engine::SendSparks(origin);
    return JS_UNDEFINED;
}

JSValue WorldUi_precache(JSContext* ctx, JSValueConst /*tv*/, int /*argc*/, JSValueConst* /*argv*/) {
    return JS_NewBool(ctx, world_ui::Precache());
}

JSValue WorldUi_setBossBar(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    Vec3 origin{};
    if (argc < 3 || !ReadVec3Object(ctx, argv[1], origin)) return JS_FALSE;
    const int bossEntId = ToInt32(ctx, argv[0], 0);
    const float ratio = static_cast<float>(ToDouble(ctx, argv[2], 1.0));
    const float zOffset = static_cast<float>(argc >= 4 ? ToDouble(ctx, argv[3], 110.0) : 110.0);
    const float scale = static_cast<float>(argc >= 5 ? ToDouble(ctx, argv[4], 0.45) : 0.45);
    return JS_NewBool(ctx, world_ui::SetBossBar(bossEntId, origin, ratio, zOffset, scale));
}

JSValue WorldUi_removeBossBar(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    if (argc >= 1) world_ui::RemoveBossBar(ToInt32(ctx, argv[0], 0));
    return JS_UNDEFINED;
}

JSValue WorldUi_recordBossDamage(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    Vec3 origin{};
    if (argc >= 3 && ReadVec3Object(ctx, argv[1], origin)) {
        const int bossEntId = ToInt32(ctx, argv[0], 0);
        const float dmg = static_cast<float>(ToDouble(ctx, argv[2], 0.0));
        const bool crit = argc >= 4 ? ToBool(ctx, argv[3], false) : false;
        world_ui::RecordBossDamage(bossEntId, origin, dmg, crit);
    }
    return JS_UNDEFINED;
}

JSValue WorldUi_setPlayerEnabled(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    if (argc >= 2) {
        world_ui::SetPlayerEnabled(ToInt32(ctx, argv[0], 0), ToBool(ctx, argv[1], true));
    }
    return JS_UNDEFINED;
}

JSValue WorldUi_isPlayerEnabled(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    const int id = argc >= 1 ? ToInt32(ctx, argv[0], 0) : 0;
    return JS_NewBool(ctx, world_ui::IsPlayerEnabled(id));
}

JSValue WorldUi_clear(JSContext* /*ctx*/, JSValueConst /*tv*/, int /*argc*/, JSValueConst* /*argv*/) {
    // ClearActive keeps the sprite-ready flags: reze.worldUi.clear() resets
    // live UI state without forcing a re-precache on the next damage event.
    world_ui::ClearActive();
    return JS_UNDEFINED;
}

JSValue WorldUi_stats(JSContext* ctx, JSValueConst /*tv*/, int /*argc*/, JSValueConst* /*argv*/) {
    const auto st = world_ui::GetStats();
    JSValue obj = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, obj, "activeBars", JS_NewInt32(ctx, st.activeBars));
    JS_SetPropertyStr(ctx, obj, "activePopups", JS_NewInt32(ctx, st.activePopups));
    JS_SetPropertyStr(ctx, obj, "hpSpriteReady", JS_NewBool(ctx, st.hpSpriteReady));
    JS_SetPropertyStr(ctx, obj, "dmgSpriteReady", JS_NewBool(ctx, st.dmgSpriteReady));
    JS_SetPropertyStr(ctx, obj, "spritesReady", JS_NewBool(ctx, st.hpSpriteReady && st.dmgSpriteReady));
    return obj;
}

} // namespace reze::vm_internal

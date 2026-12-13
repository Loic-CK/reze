#include "js_bindings/internal.h"

namespace reze::vm_internal {

JSValue Player_getId(JSContext* ctx, JSValueConst tv) { return JS_NewInt32(ctx, GetPlayerId(tv)); }
JSValue Player_getConnected(JSContext* ctx, JSValueConst tv) { return JS_NewBool(ctx, engine::IsPlayerConnected(GetPlayerId(tv))); }
JSValue Player_getAlive(JSContext* ctx, JSValueConst tv) { return JS_NewBool(ctx, engine::IsPlayerAlive(GetPlayerId(tv))); }
JSValue Player_getBot(JSContext* ctx, JSValueConst tv) { return JS_NewBool(ctx, engine::IsPlayerBot(GetPlayerId(tv))); }
JSValue Player_getHltv(JSContext* ctx, JSValueConst tv) { return JS_NewBool(ctx, engine::IsPlayerHltv(GetPlayerId(tv))); }
JSValue Player_getName(JSContext* ctx, JSValueConst tv) { return JS_NewString(ctx, engine::GetPlayerName(GetPlayerId(tv)).c_str()); }
JSValue Player_getAuthId(JSContext* ctx, JSValueConst tv) { return JS_NewString(ctx, engine::GetPlayerAuthId(GetPlayerId(tv)).c_str()); }
JSValue Player_getIp(JSContext* ctx, JSValueConst tv) { return JS_NewString(ctx, engine::GetPlayerIp(GetPlayerId(tv)).c_str()); }
JSValue Player_getUserId(JSContext* ctx, JSValueConst tv) { return JS_NewInt32(ctx, engine::GetPlayerUserId(GetPlayerId(tv))); }

JSValue Player_getInfoKey(JSContext* ctx, JSValueConst tv, int argc, JSValueConst* argv) {
    const std::string key = argc >= 1 ? ToStdString(ctx, argv[0]) : "";
    return JS_NewString(ctx, engine::GetPlayerInfoKey(GetPlayerId(tv), key.c_str()).c_str());
}

JSValue Player_getTeam(JSContext* ctx, JSValueConst tv) { return JS_NewInt32(ctx, static_cast<int>(engine::GetPlayerTeam(GetPlayerId(tv)))); }
JSValue Player_setTeamProp(JSContext* ctx, JSValueConst tv, JSValueConst val) {
    if (IsReloadCandidate(ctx)) return RejectReloadCandidateMutation(ctx, "player mutation");
    const int raw = ToInt32(ctx, val, -1);
    // CsTeam valid range: Unassigned=0 .. Spectator=3
    if (raw >= 0 && raw <= 3) {
        engine::SetPlayerTeam(GetPlayerId(tv), static_cast<CsTeam>(raw));
    }
    return JS_UNDEFINED;
}
JSValue Player_getJoined(JSContext* ctx, JSValueConst tv) { return JS_NewBool(ctx, engine::IsPlayerJoined(GetPlayerId(tv))); }

JSValue Player_getHealth(JSContext* ctx, JSValueConst tv) { return JS_NewFloat64(ctx, engine::GetPlayerHealth(GetPlayerId(tv))); }
JSValue Player_setHealth(JSContext* ctx, JSValueConst tv, JSValueConst val) {
    if (IsReloadCandidate(ctx)) return RejectReloadCandidateMutation(ctx, "player mutation");
    engine::SetPlayerHealth(GetPlayerId(tv), static_cast<float>(ToDouble(ctx, val, 100.0)));
    return JS_UNDEFINED;
}

JSValue Player_getMaxHealth(JSContext* ctx, JSValueConst tv) { return JS_NewFloat64(ctx, engine::GetPlayerMaxHealth(GetPlayerId(tv))); }
JSValue Player_setMaxHealth(JSContext* ctx, JSValueConst tv, JSValueConst val) {
    if (IsReloadCandidate(ctx)) return RejectReloadCandidateMutation(ctx, "player mutation");
    engine::SetPlayerMaxHealth(GetPlayerId(tv), static_cast<float>(ToDouble(ctx, val, 100.0)));
    return JS_UNDEFINED;
}

JSValue Player_getArmor(JSContext* ctx, JSValueConst tv) { return JS_NewInt32(ctx, engine::GetPlayerArmor(GetPlayerId(tv))); }
JSValue Player_setArmorProp(JSContext* ctx, JSValueConst tv, JSValueConst val) {
    if (IsReloadCandidate(ctx)) return RejectReloadCandidateMutation(ctx, "player mutation");
    const int amt = ToInt32(ctx, val, 0);
    engine::SetPlayerArmor(GetPlayerId(tv), amt, amt > 0 ? ArmorType::Kevlar : ArmorType::None);
    return JS_UNDEFINED;
}
JSValue Player_getArmorType(JSContext* ctx, JSValueConst tv) {
    ArmorType t = ArmorType::None;
    engine::GetPlayerArmor(GetPlayerId(tv), &t);
    return JS_NewInt32(ctx, static_cast<int>(t));
}

JSValue Player_getFrags(JSContext* ctx, JSValueConst tv) { return JS_NewFloat64(ctx, engine::GetPlayerFrags(GetPlayerId(tv))); }
JSValue Player_setFrags(JSContext* ctx, JSValueConst tv, JSValueConst val) {
    if (IsReloadCandidate(ctx)) return RejectReloadCandidateMutation(ctx, "player mutation");
    engine::SetPlayerFrags(GetPlayerId(tv), static_cast<float>(ToDouble(ctx, val, 0.0)));
    return JS_UNDEFINED;
}

JSValue Player_getDeaths(JSContext* ctx, JSValueConst tv) { return JS_NewInt32(ctx, engine::GetPlayerDeaths(GetPlayerId(tv))); }
JSValue Player_setDeaths(JSContext* ctx, JSValueConst tv, JSValueConst val) {
    if (IsReloadCandidate(ctx)) return RejectReloadCandidateMutation(ctx, "player mutation");
    engine::SetPlayerDeaths(GetPlayerId(tv), ToInt32(ctx, val, 0));
    return JS_UNDEFINED;
}

JSValue Player_getAccount(JSContext* ctx, JSValueConst tv) { return JS_NewInt32(ctx, engine::GetPlayerAccount(GetPlayerId(tv))); }
JSValue Player_setAccount(JSContext* ctx, JSValueConst tv, JSValueConst val) {
    if (IsReloadCandidate(ctx)) return RejectReloadCandidateMutation(ctx, "player mutation");
    engine::SetPlayerAccount(GetPlayerId(tv), ToInt32(ctx, val, 0));
    return JS_UNDEFINED;
}

JSValue Player_getOrigin(JSContext* ctx, JSValueConst tv) { return MakeVec3Object(ctx, engine::GetPlayerOrigin(GetPlayerId(tv))); }
JSValue Player_setOrigin(JSContext* ctx, JSValueConst tv, JSValueConst val) {
    if (IsReloadCandidate(ctx)) return RejectReloadCandidateMutation(ctx, "player mutation");
    Vec3 v{};
    if (ReadVec3Object(ctx, val, v)) engine::SetPlayerOrigin(GetPlayerId(tv), v);
    return JS_UNDEFINED;
}

JSValue Player_getVelocity(JSContext* ctx, JSValueConst tv) { return MakeVec3Object(ctx, engine::GetPlayerVelocity(GetPlayerId(tv))); }
JSValue Player_setVelocity(JSContext* ctx, JSValueConst tv, JSValueConst val) {
    if (IsReloadCandidate(ctx)) return RejectReloadCandidateMutation(ctx, "player mutation");
    Vec3 v{};
    if (ReadVec3Object(ctx, val, v)) engine::SetPlayerVelocity(GetPlayerId(tv), v);
    return JS_UNDEFINED;
}

JSValue Player_getViewAngles(JSContext* ctx, JSValueConst tv) { return MakeVec3Object(ctx, engine::GetPlayerViewAngles(GetPlayerId(tv))); }
JSValue Player_setViewAngles(JSContext* ctx, JSValueConst tv, JSValueConst val) {
    if (IsReloadCandidate(ctx)) return RejectReloadCandidateMutation(ctx, "player mutation");
    Vec3 v{};
    if (ReadVec3Object(ctx, val, v)) engine::SetPlayerViewAngles(GetPlayerId(tv), v);
    return JS_UNDEFINED;
}

JSValue Player_getViewOfs(JSContext* ctx, JSValueConst tv) { return MakeVec3Object(ctx, engine::GetPlayerViewOfs(GetPlayerId(tv))); }

JSValue Player_getFlags(JSContext* ctx, JSValueConst tv) { return JS_NewInt32(ctx, engine::GetPlayerFlags(GetPlayerId(tv))); }
JSValue Player_setFlags(JSContext* ctx, JSValueConst tv, JSValueConst val) {
    if (IsReloadCandidate(ctx)) return RejectReloadCandidateMutation(ctx, "player mutation");
    engine::SetPlayerFlags(GetPlayerId(tv), ToInt32(ctx, val, 0));
    return JS_UNDEFINED;
}

JSValue Player_getButtons(JSContext* ctx, JSValueConst tv) { return JS_NewInt32(ctx, engine::GetPlayerButtons(GetPlayerId(tv))); }
JSValue Player_getOldButtons(JSContext* ctx, JSValueConst tv) { return JS_NewInt32(ctx, engine::GetPlayerOldButtons(GetPlayerId(tv))); }

JSValue Player_getMaxSpeed(JSContext* ctx, JSValueConst tv) { return JS_NewFloat64(ctx, engine::GetPlayerMaxSpeed(GetPlayerId(tv))); }
JSValue Player_setMaxSpeed(JSContext* ctx, JSValueConst tv, JSValueConst val) {
    if (IsReloadCandidate(ctx)) return RejectReloadCandidateMutation(ctx, "player mutation");
    engine::SetPlayerMaxSpeed(GetPlayerId(tv), static_cast<float>(ToDouble(ctx, val, 250.0)));
    return JS_UNDEFINED;
}

JSValue Player_getGravity(JSContext* ctx, JSValueConst tv) { return JS_NewFloat64(ctx, engine::GetPlayerGravity(GetPlayerId(tv))); }
JSValue Player_setGravity(JSContext* ctx, JSValueConst tv, JSValueConst val) {
    if (IsReloadCandidate(ctx)) return RejectReloadCandidateMutation(ctx, "player mutation");
    engine::SetPlayerGravity(GetPlayerId(tv), static_cast<float>(ToDouble(ctx, val, 1.0)));
    return JS_UNDEFINED;
}
JSValue Player_getNextAttack(JSContext* ctx, JSValueConst tv) { return JS_NewFloat64(ctx, engine::GetPlayerNextAttack(GetPlayerId(tv))); }
JSValue Player_setNextAttack(JSContext* ctx, JSValueConst tv, JSValueConst val) {
    if (IsReloadCandidate(ctx)) return RejectReloadCandidateMutation(ctx, "player mutation");
    engine::SetPlayerNextAttack(GetPlayerId(tv), static_cast<float>(ToDouble(ctx, val, 0.0)));
    return JS_UNDEFINED;
}
JSValue Player_setFixangle(JSContext* ctx, JSValueConst tv, int argc, JSValueConst* argv) {
    if (IsReloadCandidate(ctx)) return RejectReloadCandidateMutation(ctx, "player mutation");
    engine::SetPlayerFixangle(GetPlayerId(tv), argc >= 1 ? ToInt32(ctx, argv[0], 0) : 0);
    return JS_UNDEFINED;
}

JSValue Player_getFov(JSContext* ctx, JSValueConst tv) { return JS_NewInt32(ctx, engine::GetPlayerFov(GetPlayerId(tv))); }
JSValue Player_setFov(JSContext* ctx, JSValueConst tv, JSValueConst val) {
    if (IsReloadCandidate(ctx)) return RejectReloadCandidateMutation(ctx, "player mutation");
    engine::SetPlayerFov(GetPlayerId(tv), ToInt32(ctx, val, 90));
    return JS_UNDEFINED;
}

JSValue Player_getActiveWeaponId(JSContext* ctx, JSValueConst tv) { return JS_NewInt32(ctx, engine::GetPlayerActiveWeaponId(GetPlayerId(tv))); }
JSValue Player_getActiveWeaponEnt(JSContext* ctx, JSValueConst tv) { return JS_NewInt32(ctx, engine::GetPlayerActiveWeaponEnt(GetPlayerId(tv))); }

JSValue Player_setTeam(JSContext* ctx, JSValueConst tv, int argc, JSValueConst* argv) {
    if (IsReloadCandidate(ctx)) return RejectReloadCandidateMutation(ctx, "player mutation");
    const int rawTeam = argc >= 1 ? ToInt32(ctx, argv[0], 0) : 0;
    // CsTeam valid range: Unassigned=0 .. Spectator=3
    if (rawTeam < 0 || rawTeam > 3) return JS_FALSE;
    const auto team = static_cast<CsTeam>(rawTeam);
    const bool sendInfo = argc >= 2 ? ToBool(ctx, argv[1], true) : true;
    const bool checkWin = argc >= 3 ? ToBool(ctx, argv[2], false) : false;
    return JS_NewBool(ctx, engine::SetPlayerTeam(GetPlayerId(tv), team, sendInfo, checkWin));
}

JSValue Player_setArmor(JSContext* ctx, JSValueConst tv, int argc, JSValueConst* argv) {
    if (IsReloadCandidate(ctx)) return RejectReloadCandidateMutation(ctx, "player mutation");
    const int armor = argc >= 1 ? ToInt32(ctx, argv[0], 0) : 0;
    int rawType = argc >= 2 ? ToInt32(ctx, argv[1], 0) : 0;
    // ArmorType valid range: None=0 .. VestHelm=2
    if (rawType < 0) rawType = 0;
    if (rawType > 2) rawType = 2;
    engine::SetPlayerArmor(GetPlayerId(tv), armor, static_cast<ArmorType>(rawType));
    return JS_UNDEFINED;
}

JSValue Player_respawn(JSContext* ctx, JSValueConst tv, int /*argc*/, JSValueConst* /*argv*/) {
    if (IsReloadCandidate(ctx)) return RejectReloadCandidateMutation(ctx, "player mutation");
    return JS_NewBool(ctx, engine::RespawnPlayer(GetPlayerId(tv)));
}

JSValue Player_forceJoinTeam(JSContext* ctx, JSValueConst tv, int argc, JSValueConst* argv) {
    if (IsReloadCandidate(ctx)) return RejectReloadCandidateMutation(ctx, "player mutation");
    const int rawTeam = argc >= 1 ? ToInt32(ctx, argv[0], 0) : 0;
    // CsTeam valid range: Unassigned=0 .. Spectator=3
    if (rawTeam < 0 || rawTeam > 3) return JS_FALSE;
    const auto team = static_cast<CsTeam>(rawTeam);
    const bool respawnIfAllowed = argc >= 2 ? ToBool(ctx, argv[1], false) : false;
    return JS_NewBool(ctx, engine::ForceJoinPlayerTeam(GetPlayerId(tv), team, respawnIfAllowed));
}

JSValue Player_kill(JSContext* ctx, JSValueConst tv, int argc, JSValueConst* argv) {
    if (IsReloadCandidate(ctx)) return RejectReloadCandidateMutation(ctx, "player mutation");
    const bool silent = argc >= 1 ? ToBool(ctx, argv[0], true) : true;
    return JS_NewBool(ctx, engine::KillPlayer(GetPlayerId(tv), silent));
}

JSValue Player_resetMaxSpeed(JSContext* ctx, JSValueConst tv, int /*argc*/, JSValueConst* /*argv*/) {
    if (IsReloadCandidate(ctx)) return RejectReloadCandidateMutation(ctx, "player mutation");
    engine::ResetPlayerMaxSpeed(GetPlayerId(tv));
    return JS_UNDEFINED;
}

JSValue Player_getModel(JSContext* ctx, JSValueConst tv) {
    return JS_NewString(ctx, engine::GetPlayerModel(GetPlayerId(tv)).c_str());
}

JSValue Player_setModel(JSContext* ctx, JSValueConst tv, int argc, JSValueConst* argv) {
    if (IsReloadCandidate(ctx)) return RejectReloadCandidateMutation(ctx, "player mutation");
    const std::string model = argc >= 1 ? ToStdString(ctx, argv[0]) : "";
    const bool upd = argc >= 2 ? ToBool(ctx, argv[1], false) : false;
    return JS_NewBool(ctx, engine::SetPlayerModel(GetPlayerId(tv), model.c_str(), upd));
}

JSValue Player_resetModel(JSContext* ctx, JSValueConst tv, int argc, JSValueConst* argv) {
    if (IsReloadCandidate(ctx)) return RejectReloadCandidateMutation(ctx, "player mutation");
    const bool upd = argc >= 1 ? ToBool(ctx, argv[0], false) : false;
    return JS_NewBool(ctx, engine::ResetPlayerModel(GetPlayerId(tv), upd));
}

JSValue Player_setViewModel(JSContext* ctx, JSValueConst tv, int argc, JSValueConst* argv) {
    if (IsReloadCandidate(ctx)) return RejectReloadCandidateMutation(ctx, "player mutation");
    const std::string vm = argc >= 1 ? ToStdString(ctx, argv[0]) : "";
    engine::SetPlayerViewModel(GetPlayerId(tv), vm.c_str());
    return JS_UNDEFINED;
}

JSValue Player_setWeaponModel(JSContext* ctx, JSValueConst tv, int argc, JSValueConst* argv) {
    if (IsReloadCandidate(ctx)) return RejectReloadCandidateMutation(ctx, "player mutation");
    const std::string pm = argc >= 1 ? ToStdString(ctx, argv[0]) : "";
    engine::SetPlayerWeaponModel(GetPlayerId(tv), pm.c_str());
    return JS_UNDEFINED;
}

JSValue Player_sendWeaponAnim(JSContext* ctx, JSValueConst tv, int argc, JSValueConst* argv) {
    if (IsReloadCandidate(ctx)) return RejectReloadCandidateMutation(ctx, "player mutation");
    const int anim = argc >= 1 ? ToInt32(ctx, argv[0], 0) : 0;
    const int body = argc >= 2 ? ToInt32(ctx, argv[1], 0) : 0;
    engine::SendWeaponAnim(GetPlayerId(tv), anim, body);
    return JS_UNDEFINED;
}

JSValue Player_setRendering(JSContext* ctx, JSValueConst tv, int argc, JSValueConst* argv) {
    if (IsReloadCandidate(ctx)) return RejectReloadCandidateMutation(ctx, "player mutation");
    const int fx = argc >= 1 ? ToInt32(ctx, argv[0], 0) : 0;
    const ColorRgb c = argc >= 2 ? ReadColorRgb(ctx, argv[1]) : ColorRgb{};
    const int mode = argc >= 3 ? ToInt32(ctx, argv[2], 0) : 0;
    const int amt = argc >= 4 ? ToInt32(ctx, argv[3], 255) : 255;
    engine::SetPlayerRendering(GetPlayerId(tv), fx, c, mode, amt);
    return JS_UNDEFINED;
}

JSValue Player_setNightVision(JSContext* ctx, JSValueConst tv, int argc, JSValueConst* argv) {
    if (IsReloadCandidate(ctx)) return RejectReloadCandidateMutation(ctx, "player mutation");
    const bool hasNvg = argc >= 1 ? ToBool(ctx, argv[0], false) : false;
    const bool enabled = argc >= 2 ? ToBool(ctx, argv[1], false) : false;
    engine::SetPlayerNightVision(GetPlayerId(tv), hasNvg, enabled);
    return JS_UNDEFINED;
}

JSValue Player_giveItem(JSContext* ctx, JSValueConst tv, int argc, JSValueConst* argv) {
    if (IsReloadCandidate(ctx)) return RejectReloadCandidateMutation(ctx, "player mutation");
    const std::string cls = argc >= 1 ? ToStdString(ctx, argv[0]) : "";
    const auto gt = static_cast<GiveType>(argc >= 2 ? ToInt32(ctx, argv[1], 0) : 0);
    return JS_NewInt32(ctx, engine::GiveItem(GetPlayerId(tv), cls.c_str(), gt));
}

JSValue Player_removeAllItems(JSContext* ctx, JSValueConst tv, int argc, JSValueConst* argv) {
    if (IsReloadCandidate(ctx)) return RejectReloadCandidateMutation(ctx, "player mutation");
    const bool removeSuit = argc >= 1 ? ToBool(ctx, argv[0], false) : false;
    return JS_NewBool(ctx, engine::RemoveAllItems(GetPlayerId(tv), removeSuit));
}

JSValue Player_removeItem(JSContext* ctx, JSValueConst tv, int argc, JSValueConst* argv) {
    if (IsReloadCandidate(ctx)) return RejectReloadCandidateMutation(ctx, "player mutation");
    const std::string cls = argc >= 1 ? ToStdString(ctx, argv[0]) : "";
    return JS_NewBool(ctx, engine::RemoveItemByName(GetPlayerId(tv), cls.c_str()));
}

JSValue Player_removeSlot(JSContext* ctx, JSValueConst tv, int argc, JSValueConst* argv) {
    if (IsReloadCandidate(ctx)) return RejectReloadCandidateMutation(ctx, "player mutation");
    const int slot = argc >= 1 ? ToInt32(ctx, argv[0], 0) : 0;
    const bool removeAmmo = argc >= 2 ? ToBool(ctx, argv[1], true) : true;
    return JS_NewBool(ctx, engine::RemoveItemsBySlot(GetPlayerId(tv), slot, removeAmmo));
}

JSValue Player_dropItem(JSContext* ctx, JSValueConst tv, int argc, JSValueConst* argv) {
    if (IsReloadCandidate(ctx)) return RejectReloadCandidateMutation(ctx, "player mutation");
    const std::string cls = argc >= 1 ? ToStdString(ctx, argv[0]) : "";
    return JS_NewInt32(ctx, engine::DropItem(GetPlayerId(tv), cls.c_str()));
}

JSValue Player_hasItem(JSContext* ctx, JSValueConst tv, int argc, JSValueConst* argv) {
    const std::string cls = argc >= 1 ? ToStdString(ctx, argv[0]) : "";
    return JS_NewBool(ctx, engine::HasItemByName(GetPlayerId(tv), cls.c_str()));
}

JSValue Player_getBpAmmo(JSContext* ctx, JSValueConst tv, int argc, JSValueConst* argv) {
    const int wid = argc >= 1 ? ToInt32(ctx, argv[0], 0) : 0;
    return JS_NewInt32(ctx, engine::GetWeaponBpAmmo(GetPlayerId(tv), wid));
}

JSValue Player_setBpAmmo(JSContext* ctx, JSValueConst tv, int argc, JSValueConst* argv) {
    if (IsReloadCandidate(ctx)) return RejectReloadCandidateMutation(ctx, "player mutation");
    const int wid = argc >= 1 ? ToInt32(ctx, argv[0], 0) : 0;
    const int amt = argc >= 2 ? ToInt32(ctx, argv[1], 0) : 0;
    engine::SetWeaponBpAmmo(GetPlayerId(tv), wid, amt);
    return JS_UNDEFINED;
}

JSValue Player_applyKnockback(JSContext* ctx, JSValueConst tv, int argc, JSValueConst* argv) {
    if (IsReloadCandidate(ctx)) return RejectReloadCandidateMutation(ctx, "player mutation");
    Vec3 vel{};
    if (argc >= 1) ReadVec3Object(ctx, argv[0], vel);
    const int att = argc >= 2 ? ToInt32(ctx, argv[1], 0) : 0;
    const float maxSpd = static_cast<float>(argc >= 3 ? ToDouble(ctx, argv[2], 900.0) : 900.0);
    const float maxZ = static_cast<float>(argc >= 4 ? ToDouble(ctx, argv[3], 450.0) : 450.0);
    engine::ApplyPlayerKnockback(GetPlayerId(tv), att, vel, maxSpd, maxZ);
    return JS_UNDEFINED;
}

JSValue Player_unstuck(JSContext* ctx, JSValueConst tv, int /*argc*/, JSValueConst* /*argv*/) {
    if (IsReloadCandidate(ctx)) return RejectReloadCandidateMutation(ctx, "player mutation");
    return JS_NewBool(ctx, engine::TryUnstuckPlayer(GetPlayerId(tv)));
}

JSValue Player_clientCommand(JSContext* ctx, JSValueConst tv, int argc, JSValueConst* argv) {
    if (IsReloadCandidate(ctx)) return RejectReloadCandidateMutation(ctx, "player command");
    const std::string cmd = argc >= 1 ? ToStdString(ctx, argv[0]) : "";
    engine::ClientCommand(GetPlayerId(tv), cmd.c_str());
    return JS_UNDEFINED;
}

JSValue Player_chat(JSContext* ctx, JSValueConst tv, int argc, JSValueConst* argv) {
    if (IsReloadCandidate(ctx)) return RejectReloadCandidateMutation(ctx, "player chat");
    const std::string msg = argc >= 1 ? ToStdString(ctx, argv[0]) : "";
    engine::SendChat(GetPlayerId(tv), msg.c_str());
    return JS_UNDEFINED;
}

JSValue Player_centerText(JSContext* ctx, JSValueConst tv, int argc, JSValueConst* argv) {
    if (IsReloadCandidate(ctx)) return RejectReloadCandidateMutation(ctx, "player UI");
    const std::string msg = argc >= 1 ? ToStdString(ctx, argv[0]) : "";
    engine::SendCenterText(GetPlayerId(tv), msg.c_str());
    return JS_UNDEFINED;
}

JSValue Player_consolePrint(JSContext* ctx, JSValueConst tv, int argc, JSValueConst* argv) {
    if (IsReloadCandidate(ctx)) return RejectReloadCandidateMutation(ctx, "player UI");
    const std::string msg = argc >= 1 ? ToStdString(ctx, argv[0]) : "";
    engine::SendConsolePrint(GetPlayerId(tv), msg.c_str());
    return JS_UNDEFINED;
}

JSValue Player_hud(JSContext* ctx, JSValueConst tv, int argc, JSValueConst* argv) {
    if (IsReloadCandidate(ctx)) return RejectReloadCandidateMutation(ctx, "player UI");
    const HudParams p = argc >= 1 ? ReadHudParams(ctx, argv[0]) : HudParams{};
    const std::string text = argc >= 2 ? ToStdString(ctx, argv[1]) : "";
    engine::SendHudMessage(GetPlayerId(tv), p, text.c_str());
    return JS_UNDEFINED;
}

JSValue Player_dhud(JSContext* ctx, JSValueConst tv, int argc, JSValueConst* argv) {
    if (IsReloadCandidate(ctx)) return RejectReloadCandidateMutation(ctx, "player UI");
    const DhudParams p = argc >= 1 ? ReadDhudParams(ctx, argv[0]) : DhudParams{};
    const std::string text = argc >= 2 ? ToStdString(ctx, argv[1]) : "";
    engine::SendDhudMessage(GetPlayerId(tv), p, text.c_str());
    return JS_UNDEFINED;
}

JSValue Player_barTime2(JSContext* ctx, JSValueConst tv, int argc, JSValueConst* argv) {
    if (IsReloadCandidate(ctx)) return RejectReloadCandidateMutation(ctx, "player UI");
    const int dur = argc >= 1 ? ToInt32(ctx, argv[0], 0) : 0;
    const float pct = static_cast<float>(argc >= 2 ? ToDouble(ctx, argv[1], 0.0) : 0.0);
    engine::SendBarTime2(GetPlayerId(tv), dur, pct);
    return JS_UNDEFINED;
}

JSValue Player_scenarioIcon(JSContext* ctx, JSValueConst tv, int argc, JSValueConst* argv) {
    if (IsReloadCandidate(ctx)) return RejectReloadCandidateMutation(ctx, "player UI");
    const bool active = argc >= 1 ? ToBool(ctx, argv[0], false) : false;
    const std::string spr = argc >= 2 ? ToStdString(ctx, argv[1]) : "";
    const int alpha = argc >= 3 ? ToInt32(ctx, argv[2], 255) : 255;
    const int rate = argc >= 4 ? ToInt32(ctx, argv[3], 0) : 0;
    const int delay = argc >= 5 ? ToInt32(ctx, argv[4], 0) : 0;
    engine::SendScenarioIcon(GetPlayerId(tv), active, spr.c_str(), alpha, rate, delay);
    return JS_UNDEFINED;
}

JSValue Player_statusIcon(JSContext* ctx, JSValueConst tv, int argc, JSValueConst* argv) {
    if (IsReloadCandidate(ctx)) return RejectReloadCandidateMutation(ctx, "player UI");
    const int status = argc >= 1 ? ToInt32(ctx, argv[0], 0) : 0;
    const std::string spr = argc >= 2 ? ToStdString(ctx, argv[1]) : "";
    const int r = argc >= 3 ? ToInt32(ctx, argv[2], 255) : 255;
    const int g = argc >= 4 ? ToInt32(ctx, argv[3], 255) : 255;
    const int b = argc >= 5 ? ToInt32(ctx, argv[4], 255) : 255;
    engine::SendStatusIcon(GetPlayerId(tv), status, spr.c_str(), r, g, b);
    return JS_UNDEFINED;
}

JSValue Player_money(JSContext* ctx, JSValueConst tv, int argc, JSValueConst* argv) {
    if (IsReloadCandidate(ctx)) return RejectReloadCandidateMutation(ctx, "player UI");
    const int amount = argc >= 1 ? ToInt32(ctx, argv[0], 0) : 0;
    const bool flash = argc >= 2 ? ToBool(ctx, argv[1], false) : false;
    engine::SendMoney(GetPlayerId(tv), amount, flash);
    return JS_UNDEFINED;
}

JSValue Player_screenFade(JSContext* ctx, JSValueConst tv, int argc, JSValueConst* argv) {
    if (IsReloadCandidate(ctx)) return RejectReloadCandidateMutation(ctx, "player UI");
    const ScreenFadeParams p = argc >= 1 ? ReadScreenFadeParams(ctx, argv[0]) : ScreenFadeParams{};
    engine::SendScreenFade(GetPlayerId(tv), p);
    return JS_UNDEFINED;
}

JSValue Player_screenShake(JSContext* ctx, JSValueConst tv, int argc, JSValueConst* argv) {
    if (IsReloadCandidate(ctx)) return RejectReloadCandidateMutation(ctx, "player UI");
    const ScreenShakeParams p = argc >= 1 ? ReadScreenShakeParams(ctx, argv[0]) : ScreenShakeParams{};
    engine::SendScreenShake(GetPlayerId(tv), p);
    return JS_UNDEFINED;
}

JSValue Player_statusText(JSContext* ctx, JSValueConst tv, int argc, JSValueConst* argv) {
    if (IsReloadCandidate(ctx)) return RejectReloadCandidateMutation(ctx, "player UI");
    const int line = argc >= 1 ? ToInt32(ctx, argv[0], 0) : 0;
    const std::string text = argc >= 2 ? ToStdString(ctx, argv[1]) : "";
    engine::SendStatusText(GetPlayerId(tv), line, text.c_str());
    return JS_UNDEFINED;
}

JSValue Player_showMenu(JSContext* ctx, JSValueConst tv, int argc, JSValueConst* argv) {
    if (IsReloadCandidate(ctx)) return RejectReloadCandidateMutation(ctx, "player UI");
    if (argc < 1 || !JS_IsObject(argv[0])) return JS_NewInt32(ctx, 0);

    MenuSpec spec{};
    JSValue titleVal = JS_GetPropertyStr(ctx, argv[0], "title");
    spec.title = ToStdString(ctx, titleVal);
    JS_FreeValue(ctx, titleVal);

    spec.timeoutSec = GetPropInt(ctx, argv[0], "timeoutSec", 30);
    spec.exitOption = GetPropBool(ctx, argv[0], "exitOption", true);

    JSValue itemsVal = JS_GetPropertyStr(ctx, argv[0], "items");
    if (JS_IsArray(itemsVal)) {
        JSValue lenVal = JS_GetPropertyStr(ctx, itemsVal, "length");
        // Cap the item count so a hostile/huge `length` cannot drive a long
        // iteration or oversized menu spec. 256 items is far beyond real menus.
        constexpr uint32_t kMaxMenuItems = 256;
        const uint32_t count = std::min(ToUint32(ctx, lenVal, 0), kMaxMenuItems);
        JS_FreeValue(ctx, lenVal);

        for (uint32_t i = 0; i < count; ++i) {
            JSValue itemObj = JS_GetPropertyUint32(ctx, itemsVal, i);
            if (JS_IsObject(itemObj)) {
                MenuItemSpec mi{};
                JSValue idV = JS_GetPropertyStr(ctx, itemObj, "id");
                JSValue lblV = JS_GetPropertyStr(ctx, itemObj, "label");
                mi.id = ToStdString(ctx, idV);
                mi.label = ToStdString(ctx, lblV);
                mi.enabled = GetPropBool(ctx, itemObj, "enabled", true);
                JS_FreeValue(ctx, idV);
                JS_FreeValue(ctx, lblV);
                spec.items.push_back(std::move(mi));
            }
            JS_FreeValue(ctx, itemObj);
        }
    }
    JS_FreeValue(ctx, itemsVal);

    const int menuId = engine::ShowPlayerMenu(GetPlayerId(tv), spec);
    if (menuId > 0 && argc >= 2 && JS_IsFunction(ctx, argv[1])) {
        RegisterMenuCallback(ctx, menuId, argv[1]);
    }
    return JS_NewInt32(ctx, menuId);
}

JSValue Player_closeMenu(JSContext* /*ctx*/, JSValueConst tv, int /*argc*/, JSValueConst* /*argv*/) {
    engine::ClosePlayerMenu(GetPlayerId(tv));
    return JS_UNDEFINED;
}

JSValue Player_showMotd(JSContext* ctx, JSValueConst tv, int argc, JSValueConst* argv) {
    if (IsReloadCandidate(ctx)) return RejectReloadCandidateMutation(ctx, "player UI");
    const std::string title = argc >= 1 ? ToStdString(ctx, argv[0]) : "";
    const std::string content = argc >= 2 ? ToStdString(ctx, argv[1]) : "";
    const bool ok = engine::ShowPlayerMotd(GetPlayerId(tv), title.c_str(), content.c_str());
    return JS_NewBool(ctx, ok);
}

JSValue Player_getNextClient(JSContext* ctx, JSValueConst tv) {
    const engine::NextClientInfo info = engine::GetNextClientInfo(GetPlayerId(tv));
    JSValue obj = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, obj, "active", JS_NewBool(ctx, info.active));
    JS_SetPropertyStr(ctx, obj, "verified", JS_NewBool(ctx, info.verified));
    JS_SetPropertyStr(ctx, obj, "version", JS_NewString(ctx, info.version.c_str()));
    JS_SetPropertyStr(ctx, obj, "major", JS_NewInt32(ctx, info.major));
    JS_SetPropertyStr(ctx, obj, "minor", JS_NewInt32(ctx, info.minor));
    JS_SetPropertyStr(ctx, obj, "patch", JS_NewInt32(ctx, info.patch));
    JS_SetPropertyStr(ctx, obj, "platform", JS_NewString(ctx, info.platform.c_str()));
    JS_SetPropertyStr(ctx, obj, "hwid", JS_NewString(ctx, info.hwid.c_str()));
    return obj;
}

JSValue Player_setSandboxCvars(JSContext* ctx, JSValueConst tv, int argc, JSValueConst* argv) {
    if (IsReloadCandidate(ctx)) return RejectReloadCandidateMutation(ctx, "player UI");
    if (argc < 1 || !JS_IsObject(argv[0]) || JS_IsArray(argv[0])) return JS_FALSE;

    JSPropertyEnum* props = nullptr;
    uint32_t propCount = 0;
    if (JS_GetOwnPropertyNames(ctx, &props, &propCount, argv[0],
                               JS_GPN_STRING_MASK | JS_GPN_ENUM_ONLY) != 0) {
        ClearPendingException(ctx);
        return JS_FALSE;
    }

    std::vector<std::pair<std::string, std::string>> cvars;
    cvars.reserve(propCount);
    for (uint32_t i = 0; i < propCount; ++i) {
        const char* key = JS_AtomToCString(ctx, props[i].atom);
        JSValue val = JS_GetProperty(ctx, argv[0], props[i].atom);
        if (key && !JS_IsException(val)) {
            cvars.emplace_back(key, ToStdString(ctx, val));
        } else {
            ClearPendingException(ctx);
        }
        if (key) JS_FreeCString(ctx, key);
        JS_FreeValue(ctx, val);
    }
    JS_FreePropertyEnum(ctx, props, propCount);
    return JS_NewBool(ctx, engine::SendSandboxCvars(GetPlayerId(tv), cvars));
}

JSValue Player_sendHudSprite(JSContext* ctx, JSValueConst tv, int argc, JSValueConst* argv) {
    if (IsReloadCandidate(ctx)) return RejectReloadCandidateMutation(ctx, "player UI");
    if (argc < 1 || !JS_IsObject(argv[0])) return JS_FALSE;

    engine::NextClientHudSprite spec{};
    spec.channel = GetPropInt(ctx, argv[0], "channel", spec.channel);
    JSValue sprVal = JS_GetPropertyStr(ctx, argv[0], "sprite");
    spec.sprite = ToStdString(ctx, sprVal);
    JS_FreeValue(ctx, sprVal);
    spec.r = ClampByte(GetPropInt(ctx, argv[0], "r", spec.r));
    spec.g = ClampByte(GetPropInt(ctx, argv[0], "g", spec.g));
    spec.b = ClampByte(GetPropInt(ctx, argv[0], "b", spec.b));
    spec.alpha = ClampByte(GetPropInt(ctx, argv[0], "alpha", spec.alpha));
    spec.frame = GetPropInt(ctx, argv[0], "frame", spec.frame);
    spec.frameRate = static_cast<float>(GetPropDouble(ctx, argv[0], "frameRate", spec.frameRate));
    spec.inTime = static_cast<float>(GetPropDouble(ctx, argv[0], "inTime", spec.inTime));
    spec.holdTime = static_cast<float>(GetPropDouble(ctx, argv[0], "holdTime", spec.holdTime));
    spec.outTime = static_cast<float>(GetPropDouble(ctx, argv[0], "outTime", spec.outTime));
    spec.x = static_cast<float>(GetPropDouble(ctx, argv[0], "x", spec.x));
    spec.y = static_cast<float>(GetPropDouble(ctx, argv[0], "y", spec.y));
    spec.rectLeft = GetPropInt(ctx, argv[0], "rectLeft", spec.rectLeft);
    spec.rectTop = GetPropInt(ctx, argv[0], "rectTop", spec.rectTop);
    spec.rectRight = GetPropInt(ctx, argv[0], "rectRight", spec.rectRight);
    spec.rectBottom = GetPropInt(ctx, argv[0], "rectBottom", spec.rectBottom);
    spec.scaleX = static_cast<float>(GetPropDouble(ctx, argv[0], "scaleX", spec.scaleX));
    spec.scaleY = static_cast<float>(GetPropDouble(ctx, argv[0], "scaleY", spec.scaleY));
    spec.renderMode = ClampByte(GetPropInt(ctx, argv[0], "renderMode", spec.renderMode));
    return JS_NewBool(ctx, engine::SendHudSprite(GetPlayerId(tv), spec));
}

JSValue Player_clearHudSprite(JSContext* ctx, JSValueConst tv, int argc, JSValueConst* argv) {
    if (IsReloadCandidate(ctx)) return RejectReloadCandidateMutation(ctx, "player UI");
    const int channel = argc >= 1 ? ToInt32(ctx, argv[0], -1) : -1;
    return JS_NewBool(ctx, engine::ClearHudSprite(GetPlayerId(tv), channel));
}

} // namespace reze::vm_internal

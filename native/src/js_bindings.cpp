#include "engine_api.h"
#include "quickjs.h"

#include <fcntl.h>
#include <sys/random.h>
#include <sys/stat.h>
#include <unistd.h>

#include <algorithm>
#include <array>
#include <cerrno>
#include <cctype>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <filesystem>
#include <fstream>
#include <iomanip>
#include <random>
#include <sstream>
#include <string>
#include <unordered_map>
#include <vector>

namespace reze::vm_internal {

struct PerfEntry {
    uint64_t calls = 0;
    double totalMs = 0.0;
    double maxMs = 0.0;
    double p95Ms = 0.0;
    double p99Ms = 0.0;
};

// Provided by js_host.cpp
uint64_t AddEventListener(JSContext* ctx, const std::string& eventName, JSValue fn);
bool RemoveEventListenerById(JSContext* ctx, const std::string& eventName, uint64_t listenerId);
bool RemoveEventListenerByFn(JSContext* ctx, const std::string& eventName, JSValueConst fn);
void RegisterJsCommand(JSContext* ctx, const std::string& cmdName, JSValue fn);
uint32_t AddTimer(JSContext* ctx, JSValue fn, double delayMs, bool repeat);
void CancelTimer(JSContext* ctx, uint32_t timerId);
void RegisterMenuCallback(JSContext* ctx, int menuId, JSValue fn);

std::string StateGetJson(const std::string& key, bool& outFound);
void StateSetJson(const std::string& key, const std::string& jsonStr);
bool StateDelete(const std::string& key);
bool StateHas(const std::string& key);
void StateClear();

std::string StorageLoadJson(const std::string& ns, const std::string& key, bool& outFound);
bool StorageSaveJson(const std::string& ns, const std::string& key, const std::string& jsonStr);
bool StorageRemove(const std::string& ns, const std::string& key);

double PerfNowMs();
int PerfBegin(const std::string& label);
double PerfEnd(int token);
std::unordered_map<std::string, PerfEntry> PerfSnapshot();
void PerfReset();
std::string PerfReportJson();

bool ResolveSafeRelativePath(const std::string& relPath, std::filesystem::path& outFull);
bool ResolveSafeWritePath(const std::string& relPath, std::filesystem::path& outFull);

// Forward declarations defined at the bottom of this file
JSValue WrapPlayer(JSContext* ctx, int playerId);
JSValue WrapEntity(JSContext* ctx, int entId);
JSValue MakeVec3Object(JSContext* ctx, const Vec3& v);
bool ReadVec3Object(JSContext* ctx, JSValueConst val, Vec3& out);

namespace {

JSClassID g_playerClassId = 0;
JSClassID g_entityClassId = 0;

void SetMethod(JSContext* ctx, JSValueConst obj, const char* name, JSCFunction* fn, int argc) {
    JS_SetPropertyStr(ctx, obj, name, JS_NewCFunction(ctx, fn, name, argc));
}

void SetGetterSetter(JSContext* ctx, JSValueConst obj, const char* name,
                     JSValue (*getter)(JSContext*, JSValueConst),
                     JSValue (*setter)(JSContext*, JSValueConst, JSValueConst)) {
    JSAtom atom = JS_NewAtom(ctx, name);
    JSValue g = JS_UNDEFINED;
    if (getter) {
        JSCFunctionType ft{};
        ft.getter = getter;
        g = JS_NewCFunction2(ctx, ft.generic, name, 0, JS_CFUNC_getter, 0);
    }
    JSValue s = JS_UNDEFINED;
    if (setter) {
        JSCFunctionType ft{};
        ft.setter = setter;
        s = JS_NewCFunction2(ctx, ft.generic, name, 1, JS_CFUNC_setter, 0);
    }
    JS_DefinePropertyGetSet(ctx, obj, atom, g, s, JS_PROP_CONFIGURABLE | JS_PROP_ENUMERABLE);
    JS_FreeAtom(ctx, atom);
}

inline void ClearPendingException(JSContext* ctx) {
    JSValue exc = JS_GetException(ctx);
    JS_FreeValue(ctx, exc);
}

std::string ToStdString(JSContext* ctx, JSValueConst val, const char* fallback = "") {
    if (JS_IsUndefined(val) || JS_IsNull(val)) return fallback;
    const char* s = JS_ToCString(ctx, val);
    if (!s) {
        ClearPendingException(ctx);
        return fallback;
    }
    std::string out(s);
    JS_FreeCString(ctx, s);
    return out;
}

int32_t ToInt32(JSContext* ctx, JSValueConst val, int32_t fallback = 0) {
    if (JS_IsUndefined(val) || JS_IsNull(val)) return fallback;
    int32_t out = fallback;
    if (JS_ToInt32(ctx, &out, val) != 0) {
        ClearPendingException(ctx);
        return fallback;
    }
    return out;
}

uint32_t ToUint32(JSContext* ctx, JSValueConst val, uint32_t fallback = 0) {
    if (JS_IsUndefined(val) || JS_IsNull(val)) return fallback;
    uint32_t out = fallback;
    if (JS_ToUint32(ctx, &out, val) != 0) {
        ClearPendingException(ctx);
        return fallback;
    }
    return out;
}

double ToDouble(JSContext* ctx, JSValueConst val, double fallback = 0.0) {
    if (JS_IsUndefined(val) || JS_IsNull(val)) return fallback;
    double out = fallback;
    if (JS_ToFloat64(ctx, &out, val) != 0) {
        ClearPendingException(ctx);
        return fallback;
    }
    return out;
}

bool ToBool(JSContext* ctx, JSValueConst val, bool fallback = false) {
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
    const double out = ToDouble(ctx, v, fallback);
    JS_FreeValue(ctx, v);
    return out;
}

int32_t GetPropInt(JSContext* ctx, JSValueConst obj, const char* key, int32_t fallback) {
    if (!JS_IsObject(obj)) return fallback;
    JSValue v = JS_GetPropertyStr(ctx, obj, key);
    const int32_t out = ToInt32(ctx, v, fallback);
    JS_FreeValue(ctx, v);
    return out;
}

bool GetPropBool(JSContext* ctx, JSValueConst obj, const char* key, bool fallback) {
    if (!JS_IsObject(obj)) return fallback;
    JSValue v = JS_GetPropertyStr(ctx, obj, key);
    const bool out = ToBool(ctx, v, fallback);
    JS_FreeValue(ctx, v);
    return out;
}

uint8_t ClampByte(int32_t v) {
    if (v < 0) return 0;
    if (v > 255) return 255;
    return static_cast<uint8_t>(v);
}

ColorRgb ReadColorRgb(JSContext* ctx, JSValueConst obj, ColorRgb fallback = {255, 255, 255}) {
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
    std::string out;
    out.reserve(s.size());
    for (unsigned char c : s) out.push_back(static_cast<char>(std::tolower(c)));
    return out;
}

int GetPlayerId(JSValueConst thisVal) {
    return static_cast<int>(reinterpret_cast<intptr_t>(JS_GetOpaque(thisVal, g_playerClassId)));
}

int GetEntityId(JSValueConst thisVal) {
    return static_cast<int>(reinterpret_cast<intptr_t>(JS_GetOpaque(thisVal, g_entityClassId)));
}

// ============================================================================
// Player Prototype Bindings
// ============================================================================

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
    engine::SetPlayerHealth(GetPlayerId(tv), static_cast<float>(ToDouble(ctx, val, 100.0)));
    return JS_UNDEFINED;
}

JSValue Player_getMaxHealth(JSContext* ctx, JSValueConst tv) { return JS_NewFloat64(ctx, engine::GetPlayerMaxHealth(GetPlayerId(tv))); }
JSValue Player_setMaxHealth(JSContext* ctx, JSValueConst tv, JSValueConst val) {
    engine::SetPlayerMaxHealth(GetPlayerId(tv), static_cast<float>(ToDouble(ctx, val, 100.0)));
    return JS_UNDEFINED;
}

JSValue Player_getArmor(JSContext* ctx, JSValueConst tv) { return JS_NewInt32(ctx, engine::GetPlayerArmor(GetPlayerId(tv))); }
JSValue Player_setArmorProp(JSContext* ctx, JSValueConst tv, JSValueConst val) {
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
    engine::SetPlayerFrags(GetPlayerId(tv), static_cast<float>(ToDouble(ctx, val, 0.0)));
    return JS_UNDEFINED;
}

JSValue Player_getDeaths(JSContext* ctx, JSValueConst tv) { return JS_NewInt32(ctx, engine::GetPlayerDeaths(GetPlayerId(tv))); }
JSValue Player_setDeaths(JSContext* ctx, JSValueConst tv, JSValueConst val) {
    engine::SetPlayerDeaths(GetPlayerId(tv), ToInt32(ctx, val, 0));
    return JS_UNDEFINED;
}

JSValue Player_getAccount(JSContext* ctx, JSValueConst tv) { return JS_NewInt32(ctx, engine::GetPlayerAccount(GetPlayerId(tv))); }
JSValue Player_setAccount(JSContext* ctx, JSValueConst tv, JSValueConst val) {
    engine::SetPlayerAccount(GetPlayerId(tv), ToInt32(ctx, val, 0));
    return JS_UNDEFINED;
}

JSValue Player_getOrigin(JSContext* ctx, JSValueConst tv) { return MakeVec3Object(ctx, engine::GetPlayerOrigin(GetPlayerId(tv))); }
JSValue Player_setOrigin(JSContext* ctx, JSValueConst tv, JSValueConst val) {
    Vec3 v{};
    if (ReadVec3Object(ctx, val, v)) engine::SetPlayerOrigin(GetPlayerId(tv), v);
    return JS_UNDEFINED;
}

JSValue Player_getVelocity(JSContext* ctx, JSValueConst tv) { return MakeVec3Object(ctx, engine::GetPlayerVelocity(GetPlayerId(tv))); }
JSValue Player_setVelocity(JSContext* ctx, JSValueConst tv, JSValueConst val) {
    Vec3 v{};
    if (ReadVec3Object(ctx, val, v)) engine::SetPlayerVelocity(GetPlayerId(tv), v);
    return JS_UNDEFINED;
}

JSValue Player_getViewAngles(JSContext* ctx, JSValueConst tv) { return MakeVec3Object(ctx, engine::GetPlayerViewAngles(GetPlayerId(tv))); }
JSValue Player_setViewAngles(JSContext* ctx, JSValueConst tv, JSValueConst val) {
    Vec3 v{};
    if (ReadVec3Object(ctx, val, v)) engine::SetPlayerViewAngles(GetPlayerId(tv), v);
    return JS_UNDEFINED;
}

JSValue Player_getViewOfs(JSContext* ctx, JSValueConst tv) { return MakeVec3Object(ctx, engine::GetPlayerViewOfs(GetPlayerId(tv))); }

JSValue Player_getFlags(JSContext* ctx, JSValueConst tv) { return JS_NewInt32(ctx, engine::GetPlayerFlags(GetPlayerId(tv))); }
JSValue Player_setFlags(JSContext* ctx, JSValueConst tv, JSValueConst val) {
    engine::SetPlayerFlags(GetPlayerId(tv), ToInt32(ctx, val, 0));
    return JS_UNDEFINED;
}

JSValue Player_getButtons(JSContext* ctx, JSValueConst tv) { return JS_NewInt32(ctx, engine::GetPlayerButtons(GetPlayerId(tv))); }
JSValue Player_getOldButtons(JSContext* ctx, JSValueConst tv) { return JS_NewInt32(ctx, engine::GetPlayerOldButtons(GetPlayerId(tv))); }

JSValue Player_getMaxSpeed(JSContext* ctx, JSValueConst tv) { return JS_NewFloat64(ctx, engine::GetPlayerMaxSpeed(GetPlayerId(tv))); }
JSValue Player_setMaxSpeed(JSContext* ctx, JSValueConst tv, JSValueConst val) {
    engine::SetPlayerMaxSpeed(GetPlayerId(tv), static_cast<float>(ToDouble(ctx, val, 250.0)));
    return JS_UNDEFINED;
}

JSValue Player_getGravity(JSContext* ctx, JSValueConst tv) { return JS_NewFloat64(ctx, engine::GetPlayerGravity(GetPlayerId(tv))); }
JSValue Player_setGravity(JSContext* ctx, JSValueConst tv, JSValueConst val) {
    engine::SetPlayerGravity(GetPlayerId(tv), static_cast<float>(ToDouble(ctx, val, 1.0)));
    return JS_UNDEFINED;
}
JSValue Player_getNextAttack(JSContext* ctx, JSValueConst tv) { return JS_NewFloat64(ctx, engine::GetPlayerNextAttack(GetPlayerId(tv))); }
JSValue Player_setNextAttack(JSContext* ctx, JSValueConst tv, JSValueConst val) {
    engine::SetPlayerNextAttack(GetPlayerId(tv), static_cast<float>(ToDouble(ctx, val, 0.0)));
    return JS_UNDEFINED;
}
JSValue Player_setFixangle(JSContext* ctx, JSValueConst tv, int argc, JSValueConst* argv) {
    engine::SetPlayerFixangle(GetPlayerId(tv), argc >= 1 ? ToInt32(ctx, argv[0], 0) : 0);
    return JS_UNDEFINED;
}

JSValue Player_getFov(JSContext* ctx, JSValueConst tv) { return JS_NewInt32(ctx, engine::GetPlayerFov(GetPlayerId(tv))); }
JSValue Player_setFov(JSContext* ctx, JSValueConst tv, JSValueConst val) {
    engine::SetPlayerFov(GetPlayerId(tv), ToInt32(ctx, val, 90));
    return JS_UNDEFINED;
}

JSValue Player_getActiveWeaponId(JSContext* ctx, JSValueConst tv) { return JS_NewInt32(ctx, engine::GetPlayerActiveWeaponId(GetPlayerId(tv))); }
JSValue Player_getActiveWeaponEnt(JSContext* ctx, JSValueConst tv) { return JS_NewInt32(ctx, engine::GetPlayerActiveWeaponEnt(GetPlayerId(tv))); }

JSValue Player_setTeam(JSContext* ctx, JSValueConst tv, int argc, JSValueConst* argv) {
    const int rawTeam = argc >= 1 ? ToInt32(ctx, argv[0], 0) : 0;
    // CsTeam valid range: Unassigned=0 .. Spectator=3
    if (rawTeam < 0 || rawTeam > 3) return JS_FALSE;
    const auto team = static_cast<CsTeam>(rawTeam);
    const bool sendInfo = argc >= 2 ? ToBool(ctx, argv[1], true) : true;
    const bool checkWin = argc >= 3 ? ToBool(ctx, argv[2], false) : false;
    return JS_NewBool(ctx, engine::SetPlayerTeam(GetPlayerId(tv), team, sendInfo, checkWin));
}

JSValue Player_setArmor(JSContext* ctx, JSValueConst tv, int argc, JSValueConst* argv) {
    const int armor = argc >= 1 ? ToInt32(ctx, argv[0], 0) : 0;
    int rawType = argc >= 2 ? ToInt32(ctx, argv[1], 0) : 0;
    // ArmorType valid range: None=0 .. VestHelm=2
    if (rawType < 0) rawType = 0;
    if (rawType > 2) rawType = 2;
    engine::SetPlayerArmor(GetPlayerId(tv), armor, static_cast<ArmorType>(rawType));
    return JS_UNDEFINED;
}

JSValue Player_respawn(JSContext* ctx, JSValueConst tv, int /*argc*/, JSValueConst* /*argv*/) {
    return JS_NewBool(ctx, engine::RespawnPlayer(GetPlayerId(tv)));
}

JSValue Player_forceJoinTeam(JSContext* ctx, JSValueConst tv, int argc, JSValueConst* argv) {
    const int rawTeam = argc >= 1 ? ToInt32(ctx, argv[0], 0) : 0;
    // CsTeam valid range: Unassigned=0 .. Spectator=3
    if (rawTeam < 0 || rawTeam > 3) return JS_FALSE;
    const auto team = static_cast<CsTeam>(rawTeam);
    const bool respawnIfAllowed = argc >= 2 ? ToBool(ctx, argv[1], false) : false;
    return JS_NewBool(ctx, engine::ForceJoinPlayerTeam(GetPlayerId(tv), team, respawnIfAllowed));
}

JSValue Player_kill(JSContext* ctx, JSValueConst tv, int argc, JSValueConst* argv) {
    const bool silent = argc >= 1 ? ToBool(ctx, argv[0], true) : true;
    return JS_NewBool(ctx, engine::KillPlayer(GetPlayerId(tv), silent));
}

JSValue Player_resetMaxSpeed(JSContext* /*ctx*/, JSValueConst tv, int /*argc*/, JSValueConst* /*argv*/) {
    engine::ResetPlayerMaxSpeed(GetPlayerId(tv));
    return JS_UNDEFINED;
}

JSValue Player_setModel(JSContext* ctx, JSValueConst tv, int argc, JSValueConst* argv) {
    const std::string model = argc >= 1 ? ToStdString(ctx, argv[0]) : "";
    const bool upd = argc >= 2 ? ToBool(ctx, argv[1], false) : false;
    return JS_NewBool(ctx, engine::SetPlayerModel(GetPlayerId(tv), model.c_str(), upd));
}

JSValue Player_resetModel(JSContext* ctx, JSValueConst tv, int argc, JSValueConst* argv) {
    const bool upd = argc >= 1 ? ToBool(ctx, argv[0], false) : false;
    return JS_NewBool(ctx, engine::ResetPlayerModel(GetPlayerId(tv), upd));
}

JSValue Player_setViewModel(JSContext* ctx, JSValueConst tv, int argc, JSValueConst* argv) {
    const std::string vm = argc >= 1 ? ToStdString(ctx, argv[0]) : "";
    engine::SetPlayerViewModel(GetPlayerId(tv), vm.c_str());
    return JS_UNDEFINED;
}

JSValue Player_setWeaponModel(JSContext* ctx, JSValueConst tv, int argc, JSValueConst* argv) {
    const std::string pm = argc >= 1 ? ToStdString(ctx, argv[0]) : "";
    engine::SetPlayerWeaponModel(GetPlayerId(tv), pm.c_str());
    return JS_UNDEFINED;
}

JSValue Player_setRendering(JSContext* ctx, JSValueConst tv, int argc, JSValueConst* argv) {
    const int fx = argc >= 1 ? ToInt32(ctx, argv[0], 0) : 0;
    const ColorRgb c = argc >= 2 ? ReadColorRgb(ctx, argv[1]) : ColorRgb{};
    const int mode = argc >= 3 ? ToInt32(ctx, argv[2], 0) : 0;
    const int amt = argc >= 4 ? ToInt32(ctx, argv[3], 255) : 255;
    engine::SetPlayerRendering(GetPlayerId(tv), fx, c, mode, amt);
    return JS_UNDEFINED;
}

JSValue Player_setNightVision(JSContext* ctx, JSValueConst tv, int argc, JSValueConst* argv) {
    const bool hasNvg = argc >= 1 ? ToBool(ctx, argv[0], false) : false;
    const bool enabled = argc >= 2 ? ToBool(ctx, argv[1], false) : false;
    engine::SetPlayerNightVision(GetPlayerId(tv), hasNvg, enabled);
    return JS_UNDEFINED;
}

JSValue Player_giveItem(JSContext* ctx, JSValueConst tv, int argc, JSValueConst* argv) {
    const std::string cls = argc >= 1 ? ToStdString(ctx, argv[0]) : "";
    const auto gt = static_cast<GiveType>(argc >= 2 ? ToInt32(ctx, argv[1], 0) : 0);
    return JS_NewInt32(ctx, engine::GiveItem(GetPlayerId(tv), cls.c_str(), gt));
}

JSValue Player_removeAllItems(JSContext* ctx, JSValueConst tv, int argc, JSValueConst* argv) {
    const bool removeSuit = argc >= 1 ? ToBool(ctx, argv[0], false) : false;
    return JS_NewBool(ctx, engine::RemoveAllItems(GetPlayerId(tv), removeSuit));
}

JSValue Player_removeItem(JSContext* ctx, JSValueConst tv, int argc, JSValueConst* argv) {
    const std::string cls = argc >= 1 ? ToStdString(ctx, argv[0]) : "";
    return JS_NewBool(ctx, engine::RemoveItemByName(GetPlayerId(tv), cls.c_str()));
}

JSValue Player_removeSlot(JSContext* ctx, JSValueConst tv, int argc, JSValueConst* argv) {
    const int slot = argc >= 1 ? ToInt32(ctx, argv[0], 0) : 0;
    const bool removeAmmo = argc >= 2 ? ToBool(ctx, argv[1], true) : true;
    return JS_NewBool(ctx, engine::RemoveItemsBySlot(GetPlayerId(tv), slot, removeAmmo));
}

JSValue Player_dropItem(JSContext* ctx, JSValueConst tv, int argc, JSValueConst* argv) {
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
    const int wid = argc >= 1 ? ToInt32(ctx, argv[0], 0) : 0;
    const int amt = argc >= 2 ? ToInt32(ctx, argv[1], 0) : 0;
    engine::SetWeaponBpAmmo(GetPlayerId(tv), wid, amt);
    return JS_UNDEFINED;
}

JSValue Player_applyKnockback(JSContext* ctx, JSValueConst tv, int argc, JSValueConst* argv) {
    Vec3 vel{};
    if (argc >= 1) ReadVec3Object(ctx, argv[0], vel);
    const int att = argc >= 2 ? ToInt32(ctx, argv[1], 0) : 0;
    const float maxSpd = static_cast<float>(argc >= 3 ? ToDouble(ctx, argv[2], 900.0) : 900.0);
    const float maxZ = static_cast<float>(argc >= 4 ? ToDouble(ctx, argv[3], 450.0) : 450.0);
    engine::ApplyPlayerKnockback(GetPlayerId(tv), att, vel, maxSpd, maxZ);
    return JS_UNDEFINED;
}

JSValue Player_unstuck(JSContext* ctx, JSValueConst tv, int /*argc*/, JSValueConst* /*argv*/) {
    return JS_NewBool(ctx, engine::TryUnstuckPlayer(GetPlayerId(tv)));
}

JSValue Player_clientCommand(JSContext* ctx, JSValueConst tv, int argc, JSValueConst* argv) {
    const std::string cmd = argc >= 1 ? ToStdString(ctx, argv[0]) : "";
    engine::ClientCommand(GetPlayerId(tv), cmd.c_str());
    return JS_UNDEFINED;
}

JSValue Player_chat(JSContext* ctx, JSValueConst tv, int argc, JSValueConst* argv) {
    const std::string msg = argc >= 1 ? ToStdString(ctx, argv[0]) : "";
    engine::SendChat(GetPlayerId(tv), msg.c_str());
    return JS_UNDEFINED;
}

JSValue Player_centerText(JSContext* ctx, JSValueConst tv, int argc, JSValueConst* argv) {
    const std::string msg = argc >= 1 ? ToStdString(ctx, argv[0]) : "";
    engine::SendCenterText(GetPlayerId(tv), msg.c_str());
    return JS_UNDEFINED;
}

JSValue Player_consolePrint(JSContext* ctx, JSValueConst tv, int argc, JSValueConst* argv) {
    const std::string msg = argc >= 1 ? ToStdString(ctx, argv[0]) : "";
    engine::SendConsolePrint(GetPlayerId(tv), msg.c_str());
    return JS_UNDEFINED;
}

JSValue Player_hud(JSContext* ctx, JSValueConst tv, int argc, JSValueConst* argv) {
    const HudParams p = argc >= 1 ? ReadHudParams(ctx, argv[0]) : HudParams{};
    const std::string text = argc >= 2 ? ToStdString(ctx, argv[1]) : "";
    engine::SendHudMessage(GetPlayerId(tv), p, text.c_str());
    return JS_UNDEFINED;
}

JSValue Player_dhud(JSContext* ctx, JSValueConst tv, int argc, JSValueConst* argv) {
    const DhudParams p = argc >= 1 ? ReadDhudParams(ctx, argv[0]) : DhudParams{};
    const std::string text = argc >= 2 ? ToStdString(ctx, argv[1]) : "";
    engine::SendDhudMessage(GetPlayerId(tv), p, text.c_str());
    return JS_UNDEFINED;
}

JSValue Player_barTime2(JSContext* ctx, JSValueConst tv, int argc, JSValueConst* argv) {
    const int dur = argc >= 1 ? ToInt32(ctx, argv[0], 0) : 0;
    const float pct = static_cast<float>(argc >= 2 ? ToDouble(ctx, argv[1], 0.0) : 0.0);
    engine::SendBarTime2(GetPlayerId(tv), dur, pct);
    return JS_UNDEFINED;
}

JSValue Player_scenarioIcon(JSContext* ctx, JSValueConst tv, int argc, JSValueConst* argv) {
    const bool active = argc >= 1 ? ToBool(ctx, argv[0], false) : false;
    const std::string spr = argc >= 2 ? ToStdString(ctx, argv[1]) : "";
    const int alpha = argc >= 3 ? ToInt32(ctx, argv[2], 255) : 255;
    const int rate = argc >= 4 ? ToInt32(ctx, argv[3], 0) : 0;
    const int delay = argc >= 5 ? ToInt32(ctx, argv[4], 0) : 0;
    engine::SendScenarioIcon(GetPlayerId(tv), active, spr.c_str(), alpha, rate, delay);
    return JS_UNDEFINED;
}

JSValue Player_screenFade(JSContext* ctx, JSValueConst tv, int argc, JSValueConst* argv) {
    const ScreenFadeParams p = argc >= 1 ? ReadScreenFadeParams(ctx, argv[0]) : ScreenFadeParams{};
    engine::SendScreenFade(GetPlayerId(tv), p);
    return JS_UNDEFINED;
}

JSValue Player_screenShake(JSContext* ctx, JSValueConst tv, int argc, JSValueConst* argv) {
    const ScreenShakeParams p = argc >= 1 ? ReadScreenShakeParams(ctx, argv[0]) : ScreenShakeParams{};
    engine::SendScreenShake(GetPlayerId(tv), p);
    return JS_UNDEFINED;
}

JSValue Player_statusText(JSContext* ctx, JSValueConst tv, int argc, JSValueConst* argv) {
    const int line = argc >= 1 ? ToInt32(ctx, argv[0], 0) : 0;
    const std::string text = argc >= 2 ? ToStdString(ctx, argv[1]) : "";
    engine::SendStatusText(GetPlayerId(tv), line, text.c_str());
    return JS_UNDEFINED;
}

JSValue Player_showMenu(JSContext* ctx, JSValueConst tv, int argc, JSValueConst* argv) {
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
        const uint32_t count = ToUint32(ctx, lenVal, 0);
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
    const std::string title = argc >= 1 ? ToStdString(ctx, argv[0]) : "";
    const std::string content = argc >= 2 ? ToStdString(ctx, argv[1]) : "";
    const bool ok = engine::ShowPlayerMotd(GetPlayerId(tv), title.c_str(), content.c_str());
    return JS_NewBool(ctx, ok);
}

void InstallPlayerPrototype(JSContext* ctx) {
    JSValue proto = JS_NewObject(ctx);

    SetGetterSetter(ctx, proto, "id", Player_getId, nullptr);
    SetGetterSetter(ctx, proto, "connected", Player_getConnected, nullptr);
    SetGetterSetter(ctx, proto, "alive", Player_getAlive, nullptr);
    SetGetterSetter(ctx, proto, "bot", Player_getBot, nullptr);
    SetGetterSetter(ctx, proto, "isBot", Player_getBot, nullptr);
    SetGetterSetter(ctx, proto, "hltv", Player_getHltv, nullptr);
    SetGetterSetter(ctx, proto, "name", Player_getName, nullptr);
    SetGetterSetter(ctx, proto, "authId", Player_getAuthId, nullptr);
    SetGetterSetter(ctx, proto, "ip", Player_getIp, nullptr);
    SetGetterSetter(ctx, proto, "userId", Player_getUserId, nullptr);

    SetGetterSetter(ctx, proto, "team", Player_getTeam, Player_setTeamProp);
    SetGetterSetter(ctx, proto, "joined", Player_getJoined, nullptr);
    SetGetterSetter(ctx, proto, "health", Player_getHealth, Player_setHealth);
    SetGetterSetter(ctx, proto, "maxHealth", Player_getMaxHealth, Player_setMaxHealth);
    SetGetterSetter(ctx, proto, "armor", Player_getArmor, Player_setArmorProp);
    SetGetterSetter(ctx, proto, "armorType", Player_getArmorType, nullptr);
    SetGetterSetter(ctx, proto, "frags", Player_getFrags, Player_setFrags);
    SetGetterSetter(ctx, proto, "deaths", Player_getDeaths, Player_setDeaths);
    SetGetterSetter(ctx, proto, "account", Player_getAccount, Player_setAccount);
    SetGetterSetter(ctx, proto, "origin", Player_getOrigin, Player_setOrigin);
    SetGetterSetter(ctx, proto, "velocity", Player_getVelocity, Player_setVelocity);
    SetGetterSetter(ctx, proto, "viewAngles", Player_getViewAngles, Player_setViewAngles);
    SetGetterSetter(ctx, proto, "viewOfs", Player_getViewOfs, nullptr);
    SetGetterSetter(ctx, proto, "flags", Player_getFlags, Player_setFlags);
    SetGetterSetter(ctx, proto, "buttons", Player_getButtons, nullptr);
    SetGetterSetter(ctx, proto, "oldButtons", Player_getOldButtons, nullptr);
    SetGetterSetter(ctx, proto, "maxSpeed", Player_getMaxSpeed, Player_setMaxSpeed);
    SetGetterSetter(ctx, proto, "gravity", Player_getGravity, Player_setGravity);
    SetGetterSetter(ctx, proto, "nextAttack", Player_getNextAttack, Player_setNextAttack);
    SetMethod(ctx, proto, "setFixangle", Player_setFixangle, 1);
    SetGetterSetter(ctx, proto, "fov", Player_getFov, Player_setFov);
    SetGetterSetter(ctx, proto, "activeWeaponId", Player_getActiveWeaponId, nullptr);
    SetGetterSetter(ctx, proto, "activeWeaponEnt", Player_getActiveWeaponEnt, nullptr);

    SetMethod(ctx, proto, "setTeam", Player_setTeam, 3);
    SetMethod(ctx, proto, "setArmor", Player_setArmor, 2);
    SetMethod(ctx, proto, "respawn", Player_respawn, 0);
    SetMethod(ctx, proto, "forceJoinTeam", Player_forceJoinTeam, 2);
    SetMethod(ctx, proto, "kill", Player_kill, 1);
    SetMethod(ctx, proto, "resetMaxSpeed", Player_resetMaxSpeed, 0);
    SetMethod(ctx, proto, "setModel", Player_setModel, 2);
    SetMethod(ctx, proto, "resetModel", Player_resetModel, 1);
    SetMethod(ctx, proto, "setViewModel", Player_setViewModel, 1);
    SetMethod(ctx, proto, "setWeaponModel", Player_setWeaponModel, 1);
    SetMethod(ctx, proto, "setRendering", Player_setRendering, 4);
    SetMethod(ctx, proto, "setNightVision", Player_setNightVision, 2);
    SetMethod(ctx, proto, "giveItem", Player_giveItem, 2);
    SetMethod(ctx, proto, "removeAllItems", Player_removeAllItems, 1);
    SetMethod(ctx, proto, "removeItem", Player_removeItem, 1);
    SetMethod(ctx, proto, "removeSlot", Player_removeSlot, 2);
    SetMethod(ctx, proto, "dropItem", Player_dropItem, 1);
    SetMethod(ctx, proto, "hasItem", Player_hasItem, 1);
    SetMethod(ctx, proto, "getBpAmmo", Player_getBpAmmo, 1);
    SetMethod(ctx, proto, "setBpAmmo", Player_setBpAmmo, 2);
    SetMethod(ctx, proto, "applyKnockback", Player_applyKnockback, 4);
    SetMethod(ctx, proto, "unstuck", Player_unstuck, 0);
    SetMethod(ctx, proto, "getInfoKey", Player_getInfoKey, 1);
    SetMethod(ctx, proto, "clientCommand", Player_clientCommand, 1);
    SetMethod(ctx, proto, "chat", Player_chat, 1);
    SetMethod(ctx, proto, "centerText", Player_centerText, 1);
    SetMethod(ctx, proto, "consolePrint", Player_consolePrint, 1);
    SetMethod(ctx, proto, "hud", Player_hud, 2);
    SetMethod(ctx, proto, "dhud", Player_dhud, 2);
    SetMethod(ctx, proto, "barTime2", Player_barTime2, 2);
    SetMethod(ctx, proto, "scenarioIcon", Player_scenarioIcon, 5);
    SetMethod(ctx, proto, "screenFade", Player_screenFade, 1);
    SetMethod(ctx, proto, "screenShake", Player_screenShake, 1);
    SetMethod(ctx, proto, "statusText", Player_statusText, 2);
    SetMethod(ctx, proto, "showMenu", Player_showMenu, 2);
    SetMethod(ctx, proto, "showMotd", Player_showMotd, 2);
    SetMethod(ctx, proto, "closeMenu", Player_closeMenu, 0);

    JS_SetClassProto(ctx, g_playerClassId, proto);
}

// ============================================================================
// Entity Prototype Bindings
// ============================================================================

JSValue Entity_getId(JSContext* ctx, JSValueConst tv) { return JS_NewInt32(ctx, GetEntityId(tv)); }
JSValue Entity_getValid(JSContext* ctx, JSValueConst tv) { return JS_NewBool(ctx, engine::IsValidEntity(GetEntityId(tv))); }
JSValue Entity_getClassname(JSContext* ctx, JSValueConst tv) { return JS_NewString(ctx, engine::GetEntityClassname(GetEntityId(tv)).c_str()); }
JSValue Entity_getTargetname(JSContext* ctx, JSValueConst tv) { return JS_NewString(ctx, engine::GetEntityTargetname(GetEntityId(tv)).c_str()); }
JSValue Entity_getTarget(JSContext* ctx, JSValueConst tv) { return JS_NewString(ctx, engine::GetEntityTarget(GetEntityId(tv)).c_str()); }
JSValue Entity_getMessage(JSContext* ctx, JSValueConst tv) { return JS_NewString(ctx, engine::GetEntityMessage(GetEntityId(tv)).c_str()); }

JSValue Entity_getOrigin(JSContext* ctx, JSValueConst tv) { return MakeVec3Object(ctx, engine::GetEntityOrigin(GetEntityId(tv))); }
JSValue Entity_setOrigin(JSContext* ctx, JSValueConst tv, JSValueConst val) {
    Vec3 v{};
    if (ReadVec3Object(ctx, val, v)) engine::SetEntityOrigin(GetEntityId(tv), v);
    return JS_UNDEFINED;
}

JSValue Entity_getVelocity(JSContext* ctx, JSValueConst tv) { return MakeVec3Object(ctx, engine::GetEntityVelocity(GetEntityId(tv))); }
JSValue Entity_setVelocity(JSContext* ctx, JSValueConst tv, JSValueConst val) {
    Vec3 v{};
    if (ReadVec3Object(ctx, val, v)) engine::SetEntityVelocity(GetEntityId(tv), v);
    return JS_UNDEFINED;
}

JSValue Entity_getAngles(JSContext* ctx, JSValueConst tv) { return MakeVec3Object(ctx, engine::GetEntityAngles(GetEntityId(tv))); }
JSValue Entity_setAngles(JSContext* ctx, JSValueConst tv, JSValueConst val) {
    Vec3 v{};
    if (ReadVec3Object(ctx, val, v)) engine::SetEntityAngles(GetEntityId(tv), v);
    return JS_UNDEFINED;
}

JSValue Entity_getMins(JSContext* ctx, JSValueConst tv) { return MakeVec3Object(ctx, engine::GetEntityMins(GetEntityId(tv))); }
JSValue Entity_getMaxs(JSContext* ctx, JSValueConst tv) { return MakeVec3Object(ctx, engine::GetEntityMaxs(GetEntityId(tv))); }

JSValue Entity_getHealth(JSContext* ctx, JSValueConst tv) { return JS_NewFloat64(ctx, engine::GetEntityHealth(GetEntityId(tv))); }
JSValue Entity_setHealth(JSContext* ctx, JSValueConst tv, JSValueConst val) {
    engine::SetEntityHealth(GetEntityId(tv), static_cast<float>(ToDouble(ctx, val, 0.0)));
    return JS_UNDEFINED;
}

JSValue Entity_getMaxHealth(JSContext* ctx, JSValueConst tv) { return JS_NewFloat64(ctx, engine::GetEntityMaxHealth(GetEntityId(tv))); }
JSValue Entity_setMaxHealth(JSContext* ctx, JSValueConst tv, JSValueConst val) {
    engine::SetEntityMaxHealth(GetEntityId(tv), static_cast<float>(ToDouble(ctx, val, 0.0)));
    return JS_UNDEFINED;
}

JSValue Entity_getOwner(JSContext* ctx, JSValueConst tv) { return JS_NewInt32(ctx, engine::GetEntityOwner(GetEntityId(tv))); }
JSValue Entity_setOwner(JSContext* ctx, JSValueConst tv, JSValueConst val) {
    engine::SetEntityOwner(GetEntityId(tv), ToInt32(ctx, val, 0));
    return JS_UNDEFINED;
}

JSValue Entity_getSolid(JSContext* ctx, JSValueConst tv) { return JS_NewInt32(ctx, engine::GetEntitySolid(GetEntityId(tv))); }
JSValue Entity_setSolid(JSContext* ctx, JSValueConst tv, JSValueConst val) {
    engine::SetEntitySolid(GetEntityId(tv), ToInt32(ctx, val, 0));
    return JS_UNDEFINED;
}

JSValue Entity_getMoveType(JSContext* ctx, JSValueConst tv) { return JS_NewInt32(ctx, engine::GetEntityMoveType(GetEntityId(tv))); }
JSValue Entity_setMoveType(JSContext* ctx, JSValueConst tv, JSValueConst val) {
    engine::SetEntityMoveType(GetEntityId(tv), ToInt32(ctx, val, 0));
    return JS_UNDEFINED;
}

JSValue Entity_setBounds(JSContext* ctx, JSValueConst tv, int argc, JSValueConst* argv) {
    Vec3 mins{}, maxs{};
    if (argc >= 2 && ReadVec3Object(ctx, argv[0], mins) && ReadVec3Object(ctx, argv[1], maxs)) {
        engine::SetEntityBounds(GetEntityId(tv), mins, maxs);
    }
    return JS_UNDEFINED;
}

JSValue Entity_getIntUser(JSContext* ctx, JSValueConst tv, int argc, JSValueConst* argv) {
    const int slot = argc >= 1 ? ToInt32(ctx, argv[0], 1) : 1;
    return JS_NewInt32(ctx, engine::GetEntityIntUser(GetEntityId(tv), slot));
}

JSValue Entity_setIntUser(JSContext* ctx, JSValueConst tv, int argc, JSValueConst* argv) {
    const int slot = argc >= 1 ? ToInt32(ctx, argv[0], 1) : 1;
    const int val = argc >= 2 ? ToInt32(ctx, argv[1], 0) : 0;
    engine::SetEntityIntUser(GetEntityId(tv), slot, val);
    return JS_UNDEFINED;
}

JSValue Entity_setNextThink(JSContext* ctx, JSValueConst tv, int argc, JSValueConst* argv) {
    const float t = static_cast<float>(argc >= 1 ? ToDouble(ctx, argv[0], 0.0) : 0.0);
    engine::SetEntityNextThink(GetEntityId(tv), t);
    return JS_UNDEFINED;
}

JSValue Entity_remove(JSContext* /*ctx*/, JSValueConst tv, int /*argc*/, JSValueConst* /*argv*/) {
    engine::RemoveEntity(GetEntityId(tv));
    return JS_UNDEFINED;
}

JSValue Entity_setRendering(JSContext* ctx, JSValueConst tv, int argc, JSValueConst* argv) {
    const int fx = argc >= 1 ? ToInt32(ctx, argv[0], 0) : 0;
    const ColorRgb c = argc >= 2 ? ReadColorRgb(ctx, argv[1]) : ColorRgb{};
    const int mode = argc >= 3 ? ToInt32(ctx, argv[2], 0) : 0;
    const int amt = argc >= 4 ? ToInt32(ctx, argv[3], 255) : 255;
    engine::SetEntityRendering(GetEntityId(tv), fx, c, mode, amt);
    return JS_UNDEFINED;
}

JSValue Entity_setAnim(JSContext* ctx, JSValueConst tv, int argc, JSValueConst* argv) {
    const int sequence = argc >= 1 ? ToInt32(ctx, argv[0], 0) : 0;
    const float framerate = static_cast<float>(argc >= 2 ? ToDouble(ctx, argv[1], 1.0) : 1.0);
    const bool forceRestart = argc >= 3 ? ToBool(ctx, argv[2], false) : false;
    engine::SetEntityAnim(GetEntityId(tv), sequence, framerate, forceRestart);
    return JS_UNDEFINED;
}

JSValue Entity_getDmgtime(JSContext* ctx, JSValueConst tv) { return JS_NewFloat64(ctx, engine::GetEntityDmgtime(GetEntityId(tv))); }
JSValue Entity_setDmgtime(JSContext* ctx, JSValueConst tv, JSValueConst val) {
    engine::SetEntityDmgtime(GetEntityId(tv), static_cast<float>(ToDouble(ctx, val, 0.0)));
    return JS_UNDEFINED;
}

void InstallEntityPrototype(JSContext* ctx) {
    JSValue proto = JS_NewObject(ctx);

    SetGetterSetter(ctx, proto, "id", Entity_getId, nullptr);
    SetGetterSetter(ctx, proto, "valid", Entity_getValid, nullptr);
    SetGetterSetter(ctx, proto, "classname", Entity_getClassname, nullptr);
    SetGetterSetter(ctx, proto, "targetname", Entity_getTargetname, nullptr);
    SetGetterSetter(ctx, proto, "target", Entity_getTarget, nullptr);
    SetGetterSetter(ctx, proto, "message", Entity_getMessage, nullptr);
    SetGetterSetter(ctx, proto, "origin", Entity_getOrigin, Entity_setOrigin);
    SetGetterSetter(ctx, proto, "velocity", Entity_getVelocity, Entity_setVelocity);
    SetGetterSetter(ctx, proto, "angles", Entity_getAngles, Entity_setAngles);
    SetGetterSetter(ctx, proto, "mins", Entity_getMins, nullptr);
    SetGetterSetter(ctx, proto, "maxs", Entity_getMaxs, nullptr);
    SetGetterSetter(ctx, proto, "health", Entity_getHealth, Entity_setHealth);
    SetGetterSetter(ctx, proto, "maxHealth", Entity_getMaxHealth, Entity_setMaxHealth);
    SetGetterSetter(ctx, proto, "owner", Entity_getOwner, Entity_setOwner);
    SetGetterSetter(ctx, proto, "solid", Entity_getSolid, Entity_setSolid);
    SetGetterSetter(ctx, proto, "moveType", Entity_getMoveType, Entity_setMoveType);

    SetMethod(ctx, proto, "setBounds", Entity_setBounds, 2);
    SetMethod(ctx, proto, "getIntUser", Entity_getIntUser, 1);
    SetMethod(ctx, proto, "setIntUser", Entity_setIntUser, 2);
    SetMethod(ctx, proto, "setNextThink", Entity_setNextThink, 1);
    SetMethod(ctx, proto, "setRendering", Entity_setRendering, 4);
    SetMethod(ctx, proto, "setAnim", Entity_setAnim, 3);
    SetGetterSetter(ctx, proto, "dmgtime", Entity_getDmgtime, Entity_setDmgtime);
    SetMethod(ctx, proto, "remove", Entity_remove, 0);

    JS_SetClassProto(ctx, g_entityClassId, proto);
}

// ============================================================================
// Top-level `on`, `off`, `registerCommand`, Timers
// ============================================================================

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
    return WrapEntity(ctx, ent);
}

JSValue Entities_useEntity(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    const int ent = argc >= 1 ? ToInt32(ctx, argv[0], -1) : -1;
    const int activator = argc >= 2 ? ToInt32(ctx, argv[1], 0) : 0;
    return JS_NewBool(ctx, engine::UseEntity(ent, activator));
}

JSValue Entities_fireTargets(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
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
    return WrapEntity(ctx, ent);
}

JSValue Entities_destroyBoss(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    engine::DestroyBossEntity(argc >= 1 ? ToInt32(ctx, argv[0], 0) : 0);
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

// ============================================================================
// `reze.server` & `reze.cvar`
// ============================================================================

JSValue Server_getVersion(JSContext* ctx, JSValueConst /*tv*/) { return JS_NewString(ctx, kNativeVersion); }
JSValue Server_getMapName(JSContext* ctx, JSValueConst /*tv*/) { return JS_NewString(ctx, engine::GetMapName().c_str()); }
JSValue Server_getCstrikeDir(JSContext* ctx, JSValueConst /*tv*/) { return JS_NewString(ctx, engine::GetCstrikeDir().c_str()); }
JSValue Server_getScriptsDir(JSContext* ctx, JSValueConst /*tv*/) { return JS_NewString(ctx, engine::GetNativeScriptsDir().c_str()); }
JSValue Server_getGameTime(JSContext* ctx, JSValueConst /*tv*/) { return JS_NewFloat64(ctx, engine::GetGameTime()); }
JSValue Server_getRealTime(JSContext* ctx, JSValueConst /*tv*/) { return JS_NewFloat64(ctx, engine::GetRealTime()); }
JSValue Server_getMaxPlayers(JSContext* ctx, JSValueConst /*tv*/) { return JS_NewInt32(ctx, engine::GetMaxPlayers()); }
JSValue Server_getGameStarted(JSContext* ctx, JSValueConst /*tv*/) { return JS_NewBool(ctx, engine::IsGameStarted()); }
JSValue Server_getFreezePeriod(JSContext* ctx, JSValueConst /*tv*/) { return JS_NewBool(ctx, engine::IsFreezePeriod()); }
JSValue Server_getRoundElapsed(JSContext* ctx, JSValueConst /*tv*/) { return JS_NewFloat64(ctx, engine::GetRoundElapsed()); }

JSValue Server_getApiVersions(JSContext* ctx, JSValueConst /*tv*/) {
    int rMaj = 0, rMin = 0, gMaj = 0, gMin = 0;
    engine::GetApiVersions(rMaj, rMin, gMaj, gMin);
    JSValue obj = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, obj, "rehldsMajor", JS_NewInt32(ctx, rMaj));
    JS_SetPropertyStr(ctx, obj, "rehldsMinor", JS_NewInt32(ctx, rMin));
    JS_SetPropertyStr(ctx, obj, "regameMajor", JS_NewInt32(ctx, gMaj));
    JS_SetPropertyStr(ctx, obj, "regameMinor", JS_NewInt32(ctx, gMin));
    return obj;
}

JSValue MakeVmStatsObject(JSContext* ctx) {
    const vm::VmStats st = vm::GetStats();
    JSMemoryUsage mem{};
    JS_ComputeMemoryUsage(JS_GetRuntime(ctx), &mem);

    JSValue obj = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, obj, "initialized", JS_NewBool(ctx, st.initialized));
    JS_SetPropertyStr(ctx, obj, "reloadCount", JS_NewUint32(ctx, st.reloadCount));
    JS_SetPropertyStr(ctx, obj, "eventsDispatched", JS_NewFloat64(ctx, static_cast<double>(st.eventsDispatched)));
    JS_SetPropertyStr(ctx, obj, "exceptionsCaught", JS_NewFloat64(ctx, static_cast<double>(st.exceptionsCaught)));
    JS_SetPropertyStr(ctx, obj, "watchdogTrips", JS_NewFloat64(ctx, static_cast<double>(st.watchdogTrips)));
    JS_SetPropertyStr(ctx, obj, "lastReloadMs", JS_NewFloat64(ctx, st.lastReloadMs));
    JS_SetPropertyStr(ctx, obj, "peakEventMs", JS_NewFloat64(ctx, st.peakEventMs));
    JS_SetPropertyStr(ctx, obj, "activeTimers", JS_NewUint32(ctx, static_cast<uint32_t>(st.activeTimers)));
    JS_SetPropertyStr(ctx, obj, "scriptsDir", JS_NewString(ctx, st.scriptsDir.c_str()));
    JS_SetPropertyStr(ctx, obj, "lastError", JS_NewString(ctx, st.lastError.c_str()));
    JS_SetPropertyStr(ctx, obj, "memoryUsedBytes", JS_NewFloat64(ctx, static_cast<double>(mem.memory_used_size)));
    JS_SetPropertyStr(ctx, obj, "mallocSize", JS_NewFloat64(ctx, static_cast<double>(mem.malloc_size)));
    JS_SetPropertyStr(ctx, obj, "qjsVersion", JS_NewString(ctx, JS_GetVersion()));
    return obj;
}

JSValue Server_vmStats(JSContext* ctx, JSValueConst /*tv*/, int /*argc*/, JSValueConst* /*argv*/) {
    return MakeVmStatsObject(ctx);
}

JSValue Server_print(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    std::string msg = argc >= 1 ? ToStdString(ctx, argv[0]) : "";
    if (msg.empty() || msg.back() != '\n') msg.push_back('\n');
    engine::ServerPrint(msg.c_str());
    return JS_UNDEFINED;
}

JSValue Server_command(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    const std::string cmd = argc >= 1 ? ToStdString(ctx, argv[0]) : "";
    engine::ServerCommand(cmd.c_str());
    return JS_UNDEFINED;
}

JSValue Server_changeMap(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    if (argc >= 1) {
        const std::string map = ToStdString(ctx, argv[0]);
        std::string landmark;
        const char* lm = nullptr;
        if (argc >= 2) {
            landmark = ToStdString(ctx, argv[1]);
            lm = landmark.c_str();
        }
        engine::ChangeLevel(map.c_str(), lm);
    }
    return JS_UNDEFINED;
}

JSValue Server_log(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    std::string msg = argc >= 1 ? ToStdString(ctx, argv[0]) : "";
    if (msg.empty() || msg.back() != '\n') msg.push_back('\n');
    engine::LogInfo(msg.c_str());
    return JS_UNDEFINED;
}

JSValue Server_error(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    std::string msg = argc >= 1 ? ToStdString(ctx, argv[0]) : "";
    if (msg.empty() || msg.back() != '\n') msg.push_back('\n');
    engine::LogError(msg.c_str());
    return JS_UNDEFINED;
}

JSValue Server_getCvarFloat(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    const std::string name = argc >= 1 ? ToStdString(ctx, argv[0]) : "";
    return JS_NewFloat64(ctx, engine::GetCvarFloat(name.c_str()));
}

JSValue Server_getCvarString(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    const std::string name = argc >= 1 ? ToStdString(ctx, argv[0]) : "";
    return JS_NewString(ctx, engine::GetCvarString(name.c_str()).c_str());
}

JSValue Server_setCvarFloat(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    if (argc >= 2) {
        const std::string name = ToStdString(ctx, argv[0]);
        engine::SetCvarFloat(name.c_str(), static_cast<float>(ToDouble(ctx, argv[1], 0.0)));
    }
    return JS_UNDEFINED;
}

JSValue Server_setCvarString(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    if (argc >= 2) {
        const std::string name = ToStdString(ctx, argv[0]);
        const std::string val = ToStdString(ctx, argv[1]);
        engine::SetCvarString(name.c_str(), val.c_str());
    }
    return JS_UNDEFINED;
}

JSValue Server_endRound(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    const int rawStatus = argc >= 1 ? ToInt32(ctx, argv[0], 0) : 0;
    // WinStatus valid range: None=0 .. Draw=3
    if (rawStatus < 0 || rawStatus > 3) return JS_FALSE;
    const auto status = static_cast<WinStatus>(rawStatus);
    const int scen = argc >= 2 ? ToInt32(ctx, argv[1], 0) : 0;
    const float delay = static_cast<float>(argc >= 3 ? ToDouble(ctx, argv[2], 5.0) : 5.0);
    const std::string msg = argc >= 4 ? ToStdString(ctx, argv[3]) : "";
    const std::string snd = argc >= 5 ? ToStdString(ctx, argv[4]) : "";
    return JS_NewBool(ctx, engine::EndRound(status, scen, delay, msg.c_str(), snd.c_str()));
}

JSValue Server_precacheModel(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    const std::string path = argc >= 1 ? ToStdString(ctx, argv[0]) : "";
    return JS_NewInt32(ctx, engine::PrecacheModel(path.c_str()));
}

JSValue Server_precacheSound(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    const std::string path = argc >= 1 ? ToStdString(ctx, argv[0]) : "";
    return JS_NewInt32(ctx, engine::PrecacheSound(path.c_str()));
}

JSValue Server_radiusDamage(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    Vec3 origin{};
    if (argc < 6 || !ReadVec3Object(ctx, argv[0], origin)) return JS_UNDEFINED;
    engine::ExecuteRadiusDamage(origin,
                                ToInt32(ctx, argv[1], 0),
                                ToInt32(ctx, argv[2], 0),
                                static_cast<float>(ToDouble(ctx, argv[3], 0.0)),
                                static_cast<float>(ToDouble(ctx, argv[4], 0.0)),
                                ToInt32(ctx, argv[5], 0));
    return JS_UNDEFINED;
}

JSValue Server_readFile(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    if (argc < 1) return JS_NULL;
    std::filesystem::path full;
    if (!ResolveSafeRelativePath(ToStdString(ctx, argv[0]), full)) return JS_NULL;
    std::ifstream f(full, std::ios::binary);
    if (!f.is_open()) return JS_NULL;
    std::ostringstream ss;
    ss << f.rdbuf();
    const std::string content = ss.str();
    return JS_NewStringLen(ctx, content.c_str(), content.size());
}

JSValue Server_writeFile(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    if (argc < 2) return JS_FALSE;
    std::filesystem::path full;
    if (!ResolveSafeWritePath(ToStdString(ctx, argv[0]), full)) return JS_FALSE;
    std::error_code ec;
    if (std::filesystem::is_symlink(full, ec)) return JS_FALSE;
    if (std::filesystem::is_directory(full, ec)) return JS_FALSE;
    std::filesystem::create_directories(full.parent_path(), ec);

    // Write to a .tmp sibling (0600, O_NOFOLLOW) and rename over the target so
    // readers never observe a partially written file. Fast path: no fsync.
    const std::string content = ToStdString(ctx, argv[1]);
    const std::string tmpPath = full.string() + ".tmp";

    const int fd = ::open(tmpPath.c_str(), O_WRONLY | O_CREAT | O_TRUNC | O_NOFOLLOW, 0600);
    if (fd < 0) return JS_FALSE;
    // In case the .tmp already existed from a prior crash under another mode.
    ::chmod(tmpPath.c_str(), 0600);

    const char* data = content.data();
    size_t remaining = content.size();
    bool writeOk = true;
    while (remaining > 0) {
        const ssize_t n = ::write(fd, data, remaining);
        if (n < 0) {
            if (errno == EINTR) continue;
            writeOk = false;
            break;
        }
        if (n == 0) {
            writeOk = false;
            break;
        }
        data += n;
        remaining -= static_cast<size_t>(n);
    }
    ::close(fd);
    if (!writeOk) {
        std::error_code uec;
        std::filesystem::remove(tmpPath, uec);
        return JS_FALSE;
    }

    std::error_code rec;
    std::filesystem::rename(tmpPath, full, rec);
    if (rec) {
        std::error_code uec;
        std::filesystem::remove(tmpPath, uec);
        return JS_FALSE;
    }
    return JS_TRUE;
}

JSValue Server_fileExists(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    if (argc < 1) return JS_FALSE;
    std::filesystem::path full;
    if (!ResolveSafeRelativePath(ToStdString(ctx, argv[0]), full)) return JS_FALSE;
    std::error_code ec;
    return JS_NewBool(ctx, std::filesystem::exists(full, ec));
}

// ============================================================================
// Pure C++20 SHA-256 + salted iterated password hashing (no external crypto)
// ============================================================================

uint32_t Sha256Rotr(uint32_t x, uint32_t n) {
    return (x >> n) | (x << (32 - n));
}

std::array<uint8_t, 32> Sha256Raw(const std::string& input) {
    static const uint32_t k[64] = {
        0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
        0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
        0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
        0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
        0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
        0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
        0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
        0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
    };
    uint32_t h[8] = {0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
                     0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19};

    std::vector<uint8_t> msg(input.begin(), input.end());
    const uint64_t bitLen = static_cast<uint64_t>(input.size()) * 8ULL;
    msg.push_back(0x80);
    while (msg.size() % 64 != 56) msg.push_back(0x00);
    for (int i = 7; i >= 0; --i) {
        msg.push_back(static_cast<uint8_t>((bitLen >> (i * 8)) & 0xFFULL));
    }

    for (size_t off = 0; off < msg.size(); off += 64) {
        uint32_t w[64];
        for (int i = 0; i < 16; ++i) {
            const size_t base = off + static_cast<size_t>(i) * 4;
            w[i] = (static_cast<uint32_t>(msg[base + 0]) << 24) |
                   (static_cast<uint32_t>(msg[base + 1]) << 16) |
                   (static_cast<uint32_t>(msg[base + 2]) << 8) |
                   (static_cast<uint32_t>(msg[base + 3]));
        }
        for (int i = 16; i < 64; ++i) {
            const uint32_t s0 = Sha256Rotr(w[i - 15], 7) ^ Sha256Rotr(w[i - 15], 18) ^ (w[i - 15] >> 3);
            const uint32_t s1 = Sha256Rotr(w[i - 2], 17) ^ Sha256Rotr(w[i - 2], 19) ^ (w[i - 2] >> 10);
            w[i] = w[i - 16] + s0 + w[i - 7] + s1;
        }
        uint32_t a = h[0], b = h[1], c = h[2], d = h[3];
        uint32_t e = h[4], f = h[5], g = h[6], hh = h[7];
        for (int i = 0; i < 64; ++i) {
            const uint32_t s1 = Sha256Rotr(e, 6) ^ Sha256Rotr(e, 11) ^ Sha256Rotr(e, 25);
            const uint32_t ch = (e & f) ^ (~e & g);
            const uint32_t t1 = hh + s1 + ch + k[i] + w[i];
            const uint32_t s0 = Sha256Rotr(a, 2) ^ Sha256Rotr(a, 13) ^ Sha256Rotr(a, 22);
            const uint32_t maj = (a & b) ^ (a & c) ^ (b & c);
            const uint32_t t2 = s0 + maj;
            hh = g; g = f; f = e; e = d + t1;
            d = c; c = b; b = a; a = t1 + t2;
        }
        h[0] += a; h[1] += b; h[2] += c; h[3] += d;
        h[4] += e; h[5] += f; h[6] += g; h[7] += hh;
    }

    std::array<uint8_t, 32> out{};
    for (int i = 0; i < 8; ++i) {
        const size_t base = static_cast<size_t>(i) * 4;
        out[base + 0] = static_cast<uint8_t>(h[i] >> 24);
        out[base + 1] = static_cast<uint8_t>(h[i] >> 16);
        out[base + 2] = static_cast<uint8_t>(h[i] >> 8);
        out[base + 3] = static_cast<uint8_t>(h[i]);
    }
    return out;
}

std::string ToLowerHex(const uint8_t* data, size_t len) {
    std::ostringstream ss;
    ss << std::hex << std::setfill('0');
    for (size_t i = 0; i < len; ++i) {
        ss << std::setw(2) << static_cast<unsigned int>(data[i]);
    }
    return ss.str();
}

std::string Sha256Hex(const std::string& input) {
    const std::array<uint8_t, 32> digest = Sha256Raw(input);
    return ToLowerHex(digest.data(), digest.size());
}

std::string HashPasswordHex(const std::string& password, const std::string& salt, int iterations) {
    if (iterations < 1) iterations = 1;
    if (iterations > 20000) iterations = 20000;
    std::array<uint8_t, 32> digest = Sha256Raw(salt + ":" + password);
    for (int i = 1; i < iterations; ++i) {
        std::string round;
        round.reserve(digest.size() + salt.size() + password.size());
        round.append(reinterpret_cast<const char*>(digest.data()), digest.size());
        round.append(salt);
        round.append(password);
        digest = Sha256Raw(round);
    }
    return ToLowerHex(digest.data(), digest.size());
}

// ============================================================================
// Atomic data-file writes, directory listing, deletion, hashing
// ============================================================================

JSValue Server_writeFileAtomic(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    if (argc < 2) return JS_FALSE;
    std::filesystem::path full;
    if (!ResolveSafeWritePath(ToStdString(ctx, argv[0]), full)) return JS_FALSE;
    std::error_code ec;
    if (std::filesystem::is_symlink(full, ec)) return JS_FALSE;
    if (std::filesystem::is_directory(full, ec)) return JS_FALSE;
    std::filesystem::create_directories(full.parent_path(), ec);

    const std::string content = ToStdString(ctx, argv[1]);
    const bool keepBackup = argc < 3 ? true : (JS_ToBool(ctx, argv[2]) != 0);
    const std::string tmpPath = full.string() + ".tmp";

    const int fd = ::open(tmpPath.c_str(), O_WRONLY | O_CREAT | O_TRUNC | O_NOFOLLOW, 0600);
    if (fd < 0) return JS_FALSE;
    // In case the .tmp already existed from a prior crash under another mode.
    ::chmod(tmpPath.c_str(), 0600);

    const char* data = content.data();
    size_t remaining = content.size();
    bool writeOk = true;
    while (remaining > 0) {
        const ssize_t n = ::write(fd, data, remaining);
        if (n < 0) {
            if (errno == EINTR) continue;
            writeOk = false;
            break;
        }
        if (n == 0) {
            writeOk = false;
            break;
        }
        data += n;
        remaining -= static_cast<size_t>(n);
    }
    if (keepBackup) ::fsync(fd);
    ::close(fd);
    if (!writeOk) {
        std::error_code uec;
        std::filesystem::remove(tmpPath, uec);
        return JS_FALSE;
    }

    if (keepBackup) {
        std::error_code bec;
        if (std::filesystem::is_regular_file(full, bec) &&
            std::filesystem::file_size(full, bec) > 0) {
            std::filesystem::copy_file(full, full.string() + ".bak",
                                       std::filesystem::copy_options::overwrite_existing, bec);
            ::chmod((full.string() + ".bak").c_str(), 0600);
        }
    }

    std::error_code rec;
    std::filesystem::rename(tmpPath, full, rec);
    if (rec) {
        std::error_code uec;
        std::filesystem::remove(tmpPath, uec);
        return JS_FALSE;
    }

    if (keepBackup) {
#ifdef O_DIRECTORY
        const int dfd = ::open(full.parent_path().c_str(), O_RDONLY | O_DIRECTORY);
#else
        const int dfd = ::open(full.parent_path().c_str(), O_RDONLY);
#endif
        if (dfd >= 0) {
            ::fsync(dfd);
            ::close(dfd);
        }
    }
    return JS_TRUE;
}

JSValue Server_listDir(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    JSValue arr = JS_NewArray(ctx);
    if (argc < 1) return arr;
    const std::string rel = ToStdString(ctx, argv[0]);
    std::filesystem::path full;
    if (!ResolveSafeWritePath(rel, full)) {
        if (rel == "addons/reze/data" || rel == "addons/reze/data/") {
            if (!ResolveSafeRelativePath(rel, full)) return arr;
        } else {
            return arr;
        }
    }
    std::error_code ec;
    if (!std::filesystem::is_directory(full, ec)) return arr;
    std::vector<std::string> names;
    std::filesystem::directory_iterator it(full, ec);
    const std::filesystem::directory_iterator endIt;
    while (!ec && it != endIt) {
        names.push_back(it->path().filename().string());
        it.increment(ec);
    }
    std::sort(names.begin(), names.end());
    for (size_t i = 0; i < names.size(); ++i) {
        JS_SetPropertyUint32(ctx, arr, static_cast<uint32_t>(i), JS_NewString(ctx, names[i].c_str()));
    }
    return arr;
}

JSValue Server_deleteFile(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    if (argc < 1) return JS_FALSE;
    std::filesystem::path full;
    if (!ResolveSafeWritePath(ToStdString(ctx, argv[0]), full)) return JS_FALSE;
    std::error_code ec;
    if (!std::filesystem::exists(full, ec) || std::filesystem::is_directory(full, ec)) return JS_FALSE;
    const bool removed = std::filesystem::remove(full, ec);
    return JS_NewBool(ctx, removed);
}

JSValue Server_sha256(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    const std::string text = argc >= 1 ? ToStdString(ctx, argv[0]) : "";
    return JS_NewString(ctx, Sha256Hex(text).c_str());
}

JSValue Server_hashPassword(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    const std::string password = argc >= 1 ? ToStdString(ctx, argv[0]) : "";
    const std::string salt = argc >= 2 ? ToStdString(ctx, argv[1]) : "";
    const int iterations = argc >= 3 ? ToInt32(ctx, argv[2], 2000) : 2000;
    return JS_NewString(ctx, HashPasswordHex(password, salt, iterations).c_str());
}

JSValue Server_randomHex(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    int bytes = argc >= 1 ? ToInt32(ctx, argv[0], 16) : 16;
    if (bytes < 1) bytes = 1;
    if (bytes > 64) bytes = 64;
    std::array<uint8_t, 64> buf{};

    // 1) getrandom(2): kernel CSPRNG.
    int filled = 0;
    while (filled < bytes) {
        const ssize_t n = ::getrandom(buf.data() + filled, static_cast<size_t>(bytes - filled), 0);
        if (n < 0) {
            if (errno == EINTR) continue;
            break;  // ENOSYS (old kernel) or other error -> /dev/urandom fallback
        }
        if (n == 0) break;
        filled += static_cast<int>(n);
    }

    // 2) /dev/urandom fallback (e.g. getrandom ENOSYS).
    if (filled < bytes) {
        const int fd = ::open("/dev/urandom", O_RDONLY);
        if (fd >= 0) {
            filled = 0;
            while (filled < bytes) {
                const ssize_t n = ::read(fd, buf.data() + filled, static_cast<size_t>(bytes - filled));
                if (n < 0) {
                    if (errno == EINTR) continue;
                    break;
                }
                if (n == 0) break;
                filled += static_cast<int>(n);
            }
            ::close(fd);
        }
    }

    // 3) Last resort: std::random_device mix so we never return empty/zeroed bytes.
    if (filled < bytes) {
        std::random_device rd;
        filled = 0;
        while (filled < bytes) {
            const unsigned int word = rd();
            const size_t chunk = std::min(sizeof(word), static_cast<size_t>(bytes - filled));
            std::memcpy(buf.data() + filled, &word, chunk);
            filled += static_cast<int>(chunk);
        }
    }

    return JS_NewString(ctx, ToLowerHex(buf.data(), static_cast<size_t>(bytes)).c_str());
}

// ============================================================================
// `reze.hud`, `reze.sound`, `reze.fx`
// ============================================================================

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

// ============================================================================
// `reze.bsp`
// ============================================================================

JSValue MakeBspEntityObject(JSContext* ctx, const BspEntityInfo& e) {
    JSValue obj = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, obj, "bspIndex", JS_NewInt32(ctx, e.bspIndex));
    JS_SetPropertyStr(ctx, obj, "classname", JS_NewString(ctx, e.classname.c_str()));
    JS_SetPropertyStr(ctx, obj, "targetname", JS_NewString(ctx, e.targetname.c_str()));
    JS_SetPropertyStr(ctx, obj, "target", JS_NewString(ctx, e.target.c_str()));
    JS_SetPropertyStr(ctx, obj, "message", JS_NewString(ctx, e.message.c_str()));
    JS_SetPropertyStr(ctx, obj, "model", JS_NewString(ctx, e.model.c_str()));
    JS_SetPropertyStr(ctx, obj, "spawnflags", JS_NewInt32(ctx, e.spawnflags));
    JS_SetPropertyStr(ctx, obj, "wait", JS_NewFloat64(ctx, e.wait));
    JS_SetPropertyStr(ctx, obj, "delay", JS_NewFloat64(ctx, e.delay));
    JS_SetPropertyStr(ctx, obj, "health", JS_NewFloat64(ctx, e.health));
    JS_SetPropertyStr(ctx, obj, "origin", MakeVec3Object(ctx, e.origin));
    JS_SetPropertyStr(ctx, obj, "mins", MakeVec3Object(ctx, e.mins));
    JS_SetPropertyStr(ctx, obj, "maxs", MakeVec3Object(ctx, e.maxs));
    JS_SetPropertyStr(ctx, obj, "centroid", MakeVec3Object(ctx, e.centroid));
    JS_SetPropertyStr(ctx, obj, "hasBrushBounds", JS_NewBool(ctx, e.hasBrushBounds));

    JSValue outputs = JS_NewArray(ctx);
    for (size_t i = 0; i < e.outputs.size(); ++i) {
        JSValue link = JS_NewObject(ctx);
        JS_SetPropertyStr(ctx, link, "target", JS_NewString(ctx, e.outputs[i].target.c_str()));
        JS_SetPropertyStr(ctx, link, "delaySec", JS_NewFloat64(ctx, e.outputs[i].delaySec));
        JS_SetPropertyUint32(ctx, outputs, static_cast<uint32_t>(i), link);
    }
    JS_SetPropertyStr(ctx, obj, "outputs", outputs);

    JSValue revActs = JS_NewArray(ctx);
    for (size_t i = 0; i < e.reverseActivators.size(); ++i) {
        JS_SetPropertyUint32(ctx, revActs, static_cast<uint32_t>(i), JS_NewInt32(ctx, e.reverseActivators[i]));
    }
    JS_SetPropertyStr(ctx, obj, "reverseActivators", revActs);

    JSValue props = JS_NewObject(ctx);
    for (const auto& [k, v] : e.props) {
        JS_SetPropertyStr(ctx, props, k.c_str(), JS_NewString(ctx, v.c_str()));
    }
    JS_SetPropertyStr(ctx, obj, "props", props);
    return obj;
}

const char* BspActivationMethodToString(BspActivationMethod m) {
    switch (m) {
        case BspActivationMethod::Shoot: return "shoot";
        case BspActivationMethod::Touch: return "touch";
        case BspActivationMethod::Trigger: return "trigger";
        case BspActivationMethod::Use:
        default: return "use";
    }
}

const char* BspBreakableKindToString(BspBreakableKind k) {
    switch (k) {
        case BspBreakableKind::DenialBridge: return "denial_bridge";
        case BspBreakableKind::Boss: return "boss";
        case BspBreakableKind::Obstacle:
        default: return "obstacle";
    }
}

JSValue MakeBspActivatorArray(JSContext* ctx, const std::vector<BspActivatorLink>& list) {
    JSValue arr = JS_NewArray(ctx);
    for (size_t i = 0; i < list.size(); ++i) {
        const auto& a = list[i];
        JSValue o = JS_NewObject(ctx);
        JS_SetPropertyStr(ctx, o, "activatorBspIndex", JS_NewInt32(ctx, a.activatorBspIndex));
        JS_SetPropertyStr(ctx, o, "activatorClassname", JS_NewString(ctx, a.activatorClassname.c_str()));
        JS_SetPropertyStr(ctx, o, "activatorTargetname", JS_NewString(ctx, a.activatorTargetname.c_str()));
        JS_SetPropertyStr(ctx, o, "activatorPos", MakeVec3Object(ctx, a.activatorPos));
        JS_SetPropertyStr(ctx, o, "method", JS_NewString(ctx, BspActivationMethodToString(a.method)));
        JS_SetPropertyStr(ctx, o, "totalDelaySec", JS_NewFloat64(ctx, a.totalDelaySec));
        JS_SetPropertyStr(ctx, o, "waitSec", JS_NewFloat64(ctx, a.waitSec));
        JS_SetPropertyStr(ctx, o, "depth", JS_NewInt32(ctx, a.depth));
        JS_SetPropertyUint32(ctx, arr, static_cast<uint32_t>(i), o);
    }
    return arr;
}

JSValue MakeIntArray(JSContext* ctx, const std::vector<int>& vals) {
    JSValue arr = JS_NewArray(ctx);
    for (size_t i = 0; i < vals.size(); ++i) {
        JS_SetPropertyUint32(ctx, arr, static_cast<uint32_t>(i), JS_NewInt32(ctx, vals[i]));
    }
    return arr;
}

JSValue MakeBspCausalObject(JSContext* ctx, const BspCausalGraph& c) {
    JSValue root = JS_NewObject(ctx);

    JSValue doors = JS_NewArray(ctx);
    for (size_t i = 0; i < c.doors.size(); ++i) {
        const auto& d = c.doors[i];
        JSValue o = JS_NewObject(ctx);
        JS_SetPropertyStr(ctx, o, "bspIndex", JS_NewInt32(ctx, d.bspIndex));
        JS_SetPropertyStr(ctx, o, "classname", JS_NewString(ctx, d.classname.c_str()));
        JS_SetPropertyStr(ctx, o, "targetname", JS_NewString(ctx, d.targetname.c_str()));
        JS_SetPropertyStr(ctx, o, "model", JS_NewString(ctx, d.model.c_str()));
        JS_SetPropertyStr(ctx, o, "centroid", MakeVec3Object(ctx, d.centroid));
        JS_SetPropertyStr(ctx, o, "mins", MakeVec3Object(ctx, d.mins));
        JS_SetPropertyStr(ctx, o, "maxs", MakeVec3Object(ctx, d.maxs));
        JS_SetPropertyStr(ctx, o, "startOpen", JS_NewBool(ctx, d.startOpen));
        JS_SetPropertyStr(ctx, o, "toggleable", JS_NewBool(ctx, d.toggleable));
        JS_SetPropertyStr(ctx, o, "useOnly", JS_NewBool(ctx, d.useOnly));
        JS_SetPropertyStr(ctx, o, "passable", JS_NewBool(ctx, d.passable));
        JS_SetPropertyStr(ctx, o, "waitSec", JS_NewFloat64(ctx, d.waitSec));
        JS_SetPropertyStr(ctx, o, "activators", MakeBspActivatorArray(ctx, d.activators));
        JS_SetPropertyUint32(ctx, doors, static_cast<uint32_t>(i), o);
    }
    JS_SetPropertyStr(ctx, root, "doors", doors);

    JSValue breakables = JS_NewArray(ctx);
    for (size_t i = 0; i < c.breakables.size(); ++i) {
        const auto& b = c.breakables[i];
        JSValue o = JS_NewObject(ctx);
        JS_SetPropertyStr(ctx, o, "bspIndex", JS_NewInt32(ctx, b.bspIndex));
        JS_SetPropertyStr(ctx, o, "targetname", JS_NewString(ctx, b.targetname.c_str()));
        JS_SetPropertyStr(ctx, o, "model", JS_NewString(ctx, b.model.c_str()));
        JS_SetPropertyStr(ctx, o, "centroid", MakeVec3Object(ctx, b.centroid));
        JS_SetPropertyStr(ctx, o, "mins", MakeVec3Object(ctx, b.mins));
        JS_SetPropertyStr(ctx, o, "maxs", MakeVec3Object(ctx, b.maxs));
        JS_SetPropertyStr(ctx, o, "health", JS_NewFloat64(ctx, b.health));
        JS_SetPropertyStr(ctx, o, "triggerOnly", JS_NewBool(ctx, b.triggerOnly));
        JS_SetPropertyStr(ctx, o, "kind", JS_NewString(ctx, BspBreakableKindToString(b.kind)));
        JS_SetPropertyStr(ctx, o, "activators", MakeBspActivatorArray(ctx, b.activators));
        JS_SetPropertyUint32(ctx, breakables, static_cast<uint32_t>(i), o);
    }
    JS_SetPropertyStr(ctx, root, "breakables", breakables);

    JSValue vehicles = JS_NewArray(ctx);
    for (size_t i = 0; i < c.vehicles.size(); ++i) {
        const auto& v = c.vehicles[i];
        JSValue o = JS_NewObject(ctx);
        JS_SetPropertyStr(ctx, o, "bspIndex", JS_NewInt32(ctx, v.bspIndex));
        JS_SetPropertyStr(ctx, o, "classname", JS_NewString(ctx, v.classname.c_str()));
        JS_SetPropertyStr(ctx, o, "targetname", JS_NewString(ctx, v.targetname.c_str()));
        JS_SetPropertyStr(ctx, o, "model", JS_NewString(ctx, v.model.c_str()));
        JS_SetPropertyStr(ctx, o, "boardingOrigin", MakeVec3Object(ctx, v.boardingOrigin));
        JS_SetPropertyStr(ctx, o, "finalDestination", MakeVec3Object(ctx, v.finalDestination));
        JS_SetPropertyStr(ctx, o, "mins", MakeVec3Object(ctx, v.mins));
        JS_SetPropertyStr(ctx, o, "maxs", MakeVec3Object(ctx, v.maxs));
        JS_SetPropertyStr(ctx, o, "safeDeckMins", MakeVec3Object(ctx, v.safeDeckMins));
        JS_SetPropertyStr(ctx, o, "safeDeckMaxs", MakeVec3Object(ctx, v.safeDeckMaxs));
        JS_SetPropertyStr(ctx, o, "speed", JS_NewFloat64(ctx, v.speed));
        JS_SetPropertyStr(ctx, o, "totalTravelDist", JS_NewFloat64(ctx, v.totalTravelDist));
        JS_SetPropertyStr(ctx, o, "isEscapeVehicle", JS_NewBool(ctx, v.isEscapeVehicle));

        JSValue wps = JS_NewArray(ctx);
        for (size_t j = 0; j < v.waypoints.size(); ++j) {
            const auto& wp = v.waypoints[j];
            JSValue wo = JS_NewObject(ctx);
            JS_SetPropertyStr(ctx, wo, "bspIndex", JS_NewInt32(ctx, wp.bspIndex));
            JS_SetPropertyStr(ctx, wo, "targetname", JS_NewString(ctx, wp.targetname.c_str()));
            JS_SetPropertyStr(ctx, wo, "origin", MakeVec3Object(ctx, wp.origin));
            JS_SetPropertyStr(ctx, wo, "speed", JS_NewFloat64(ctx, wp.speed));
            JS_SetPropertyStr(ctx, wo, "fireTarget", JS_NewString(ctx, wp.fireTarget.c_str()));
            JS_SetPropertyStr(ctx, wo, "isStop", JS_NewBool(ctx, wp.isStop));
            JS_SetPropertyUint32(ctx, wps, static_cast<uint32_t>(j), wo);
        }
        JS_SetPropertyStr(ctx, o, "waypoints", wps);
        JS_SetPropertyStr(ctx, o, "activators", MakeBspActivatorArray(ctx, v.activators));
        JS_SetPropertyUint32(ctx, vehicles, static_cast<uint32_t>(i), o);
    }
    JS_SetPropertyStr(ctx, root, "vehicles", vehicles);

    JSValue teleports = JS_NewArray(ctx);
    for (size_t i = 0; i < c.teleports.size(); ++i) {
        const auto& t = c.teleports[i];
        JSValue o = JS_NewObject(ctx);
        JS_SetPropertyStr(ctx, o, "triggerBspIndex", JS_NewInt32(ctx, t.triggerBspIndex));
        JS_SetPropertyStr(ctx, o, "targetname", JS_NewString(ctx, t.targetname.c_str()));
        JS_SetPropertyStr(ctx, o, "destName", JS_NewString(ctx, t.destName.c_str()));
        JS_SetPropertyStr(ctx, o, "model", JS_NewString(ctx, t.model.c_str()));
        JS_SetPropertyStr(ctx, o, "triggerOrigin", MakeVec3Object(ctx, t.triggerOrigin));
        JS_SetPropertyStr(ctx, o, "triggerMins", MakeVec3Object(ctx, t.triggerMins));
        JS_SetPropertyStr(ctx, o, "triggerMaxs", MakeVec3Object(ctx, t.triggerMaxs));
        JS_SetPropertyStr(ctx, o, "destOrigin", MakeVec3Object(ctx, t.destOrigin));
        JS_SetPropertyStr(ctx, o, "destAngles", MakeVec3Object(ctx, t.destAngles));
        JS_SetPropertyStr(ctx, o, "hasDestination", JS_NewBool(ctx, t.hasDestination));
        JS_SetPropertyStr(ctx, o, "startsDisabled", JS_NewBool(ctx, t.startsDisabled));
        JS_SetPropertyStr(ctx, o, "activators", MakeBspActivatorArray(ctx, t.activators));
        JS_SetPropertyUint32(ctx, teleports, static_cast<uint32_t>(i), o);
    }
    JS_SetPropertyStr(ctx, root, "teleports", teleports);

    JSValue buttons = JS_NewArray(ctx);
    for (size_t i = 0; i < c.buttons.size(); ++i) {
        const auto& b = c.buttons[i];
        JSValue o = JS_NewObject(ctx);
        JS_SetPropertyStr(ctx, o, "bspIndex", JS_NewInt32(ctx, b.bspIndex));
        JS_SetPropertyStr(ctx, o, "classname", JS_NewString(ctx, b.classname.c_str()));
        JS_SetPropertyStr(ctx, o, "targetname", JS_NewString(ctx, b.targetname.c_str()));
        JS_SetPropertyStr(ctx, o, "target", JS_NewString(ctx, b.target.c_str()));
        JS_SetPropertyStr(ctx, o, "model", JS_NewString(ctx, b.model.c_str()));
        JS_SetPropertyStr(ctx, o, "position", MakeVec3Object(ctx, b.position));
        JS_SetPropertyStr(ctx, o, "mins", MakeVec3Object(ctx, b.mins));
        JS_SetPropertyStr(ctx, o, "maxs", MakeVec3Object(ctx, b.maxs));
        JS_SetPropertyStr(ctx, o, "method", JS_NewString(ctx, BspActivationMethodToString(b.method)));
        JS_SetPropertyStr(ctx, o, "waitSec", JS_NewFloat64(ctx, b.waitSec));
        JS_SetPropertyStr(ctx, o, "delaySec", JS_NewFloat64(ctx, b.delaySec));
        JS_SetPropertyStr(ctx, o, "targetBspIndices", MakeIntArray(ctx, b.targetBspIndices));
        JS_SetPropertyUint32(ctx, buttons, static_cast<uint32_t>(i), o);
    }
    JS_SetPropertyStr(ctx, root, "buttons", buttons);
    return root;
}

JSValue MakeBspObjectiveObject(JSContext* ctx, const BspObjectiveInfo& o) {
    JSValue obj = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, obj, "bspIndex", JS_NewInt32(ctx, o.bspIndex));
    JS_SetPropertyStr(ctx, obj, "classname", JS_NewString(ctx, o.classname.c_str()));
    JS_SetPropertyStr(ctx, obj, "targetname", JS_NewString(ctx, o.targetname.c_str()));
    JS_SetPropertyStr(ctx, obj, "label", JS_NewString(ctx, o.label.c_str()));
    JS_SetPropertyStr(ctx, obj, "position", MakeVec3Object(ctx, o.position));
    JS_SetPropertyStr(ctx, obj, "defendSeconds", JS_NewFloat64(ctx, o.defendSeconds));
    JS_SetPropertyStr(ctx, obj, "isEscape", JS_NewBool(ctx, o.isEscape));
    JS_SetPropertyStr(ctx, obj, "order", JS_NewInt32(ctx, o.order));
    return obj;
}

JSValue MakeBspMapDataObject(JSContext* ctx, const BspMapData& data) {
    JSValue obj = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, obj, "mapName", JS_NewString(ctx, data.mapName.c_str()));
    JS_SetPropertyStr(ctx, obj, "bspPath", JS_NewString(ctx, data.bspPath.c_str()));
    JS_SetPropertyStr(ctx, obj, "valid", JS_NewBool(ctx, data.valid));
    JS_SetPropertyStr(ctx, obj, "bspVersion", JS_NewInt32(ctx, data.bspVersion));
    JS_SetPropertyStr(ctx, obj, "parseTimeMs", JS_NewFloat64(ctx, data.parseTimeMs));

    JSValue ents = JS_NewArray(ctx);
    for (size_t i = 0; i < data.entities.size(); ++i) {
        JS_SetPropertyUint32(ctx, ents, static_cast<uint32_t>(i), MakeBspEntityObject(ctx, data.entities[i]));
    }
    JS_SetPropertyStr(ctx, obj, "entities", ents);

    JSValue objs = JS_NewArray(ctx);
    for (size_t i = 0; i < data.objectives.size(); ++i) {
        JS_SetPropertyUint32(ctx, objs, static_cast<uint32_t>(i), MakeBspObjectiveObject(ctx, data.objectives[i]));
    }
    JS_SetPropertyStr(ctx, obj, "objectives", objs);
    JS_SetPropertyStr(ctx, obj, "causal", MakeBspCausalObject(ctx, data.causal));
    return obj;
}

void ReadModelBoundsArray(JSContext* ctx, JSValueConst arrVal, std::vector<BspModelBounds>& outBounds) {
    outBounds.clear();
    if (!JS_IsArray(arrVal)) return;
    JSValue lenVal = JS_GetPropertyStr(ctx, arrVal, "length");
    const uint32_t len = static_cast<uint32_t>(std::max(0, ToInt32(ctx, lenVal, 0)));
    JS_FreeValue(ctx, lenVal);
    outBounds.reserve(len);
    for (uint32_t i = 0; i < len; ++i) {
        JSValue item = JS_GetPropertyUint32(ctx, arrVal, i);
        BspModelBounds mb{};
        if (JS_IsObject(item)) {
            JSValue vMin = JS_GetPropertyStr(ctx, item, "mins");
            ReadVec3Object(ctx, vMin, mb.mins);
            JS_FreeValue(ctx, vMin);

            JSValue vMax = JS_GetPropertyStr(ctx, item, "maxs");
            ReadVec3Object(ctx, vMax, mb.maxs);
            JS_FreeValue(ctx, vMax);

            JSValue vOrig = JS_GetPropertyStr(ctx, item, "origin");
            ReadVec3Object(ctx, vOrig, mb.origin);
            JS_FreeValue(ctx, vOrig);
        }
        JS_FreeValue(ctx, item);
        outBounds.push_back(mb);
    }
}

JSValue Bsp_getMapData(JSContext* ctx, JSValueConst /*tv*/, int /*argc*/, JSValueConst* /*argv*/) {
    return MakeBspMapDataObject(ctx, bsp::GetCurrent());
}

JSValue Bsp_getCausalGraph(JSContext* ctx, JSValueConst /*tv*/, int /*argc*/, JSValueConst* /*argv*/) {
    return MakeBspCausalObject(ctx, bsp::GetCurrent().causal);
}

JSValue Bsp_parseSynthetic(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    if (argc < 1) return JS_NULL;
    const std::string entityText = ToStdString(ctx, argv[0]);
    std::vector<BspModelBounds> bounds;
    if (argc >= 2) {
        ReadModelBoundsArray(ctx, argv[1], bounds);
    }
    const std::string mapName = argc >= 3 ? ToStdString(ctx, argv[2], "synthetic") : "synthetic";
    const BspMapData data = bsp::ParseEntityText(entityText, bounds, mapName);
    return MakeBspMapDataObject(ctx, data);
}

JSValue Bsp_getEntities(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    const BspMapData& data = bsp::GetCurrent();
    const std::string filter = (argc >= 1 && !JS_IsUndefined(argv[0]) && !JS_IsNull(argv[0]))
                                   ? LowerStr(ToStdString(ctx, argv[0]))
                                   : "";
    JSValue arr = JS_NewArray(ctx);
    uint32_t idx = 0;
    for (const auto& e : data.entities) {
        if (!filter.empty() && LowerStr(e.classname) != filter) continue;
        JS_SetPropertyUint32(ctx, arr, idx++, MakeBspEntityObject(ctx, e));
    }
    return arr;
}

JSValue Bsp_getObjectives(JSContext* ctx, JSValueConst /*tv*/, int /*argc*/, JSValueConst* /*argv*/) {
    const BspMapData& data = bsp::GetCurrent();
    JSValue arr = JS_NewArray(ctx);
    for (size_t i = 0; i < data.objectives.size(); ++i) {
        JS_SetPropertyUint32(ctx, arr, static_cast<uint32_t>(i), MakeBspObjectiveObject(ctx, data.objectives[i]));
    }
    return arr;
}

// ============================================================================
// `reze.hide`, `reze.semiclip`, `reze.physics`
// ============================================================================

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

// ============================================================================
// `reze.bossMotor` — 60 Hz native boss movement motor
// ============================================================================

boss_motor::MoveMode ParseBossMoveMode(JSContext* ctx, JSValueConst val) {
    const std::string s = ToStdString(ctx, val, "idle");
    if (s == "move") return boss_motor::MoveMode::Move;
    if (s == "hold") return boss_motor::MoveMode::Hold;
    if (s == "dash") return boss_motor::MoveMode::Dash;
    return boss_motor::MoveMode::Idle;
}

JSValue BossMotor_register(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    const int entId = argc >= 1 ? ToInt32(ctx, argv[0], 0) : 0;
    boss_motor::BossMotorConfig cfg{};
    if (argc >= 2 && JS_IsObject(argv[1])) {
        JSValueConst o = argv[1];
        cfg.bodyRadius = static_cast<float>(GetPropDouble(ctx, o, "bodyRadius", cfg.bodyRadius));
        cfg.minsZ = static_cast<float>(GetPropDouble(ctx, o, "minsZ", cfg.minsZ));
        cfg.maxsZ = static_cast<float>(GetPropDouble(ctx, o, "maxsZ", cfg.maxsZ));
        cfg.hoverZ = static_cast<float>(GetPropDouble(ctx, o, "hoverZ", cfg.hoverZ));
        cfg.hoverBobAmp = static_cast<float>(GetPropDouble(ctx, o, "hoverBobAmp", cfg.hoverBobAmp));
        cfg.hoverBobFreq = static_cast<float>(GetPropDouble(ctx, o, "hoverBobFreq", cfg.hoverBobFreq));
        cfg.initialFloorZ = static_cast<float>(GetPropDouble(ctx, o, "initialFloorZ", cfg.initialFloorZ));
        cfg.stepHeight = static_cast<float>(GetPropDouble(ctx, o, "stepHeight", cfg.stepHeight));
        cfg.maxSafeDrop = static_cast<float>(GetPropDouble(ctx, o, "maxSafeDrop", cfg.maxSafeDrop));
        cfg.accel = static_cast<float>(GetPropDouble(ctx, o, "accel", cfg.accel));
        cfg.decel = static_cast<float>(GetPropDouble(ctx, o, "decel", cfg.decel));
        cfg.turnRateDeg = static_cast<float>(GetPropDouble(ctx, o, "turnRateDeg", cfg.turnRateDeg));
        cfg.nominalWalkSpeed = static_cast<float>(GetPropDouble(ctx, o, "nominalWalkSpeed", cfg.nominalWalkSpeed));
        cfg.nominalRunSpeed = static_cast<float>(GetPropDouble(ctx, o, "nominalRunSpeed", cfg.nominalRunSpeed));
        cfg.seqIdle = GetPropInt(ctx, o, "seqIdle", cfg.seqIdle);
        cfg.seqWalk = GetPropInt(ctx, o, "seqWalk", cfg.seqWalk);
        cfg.seqRun = GetPropInt(ctx, o, "seqRun", cfg.seqRun);
        cfg.separationEnabled = GetPropBool(ctx, o, "separationEnabled", cfg.separationEnabled);
        JSValue wallsArr = JS_GetPropertyStr(ctx, o, "walls");
        if (JS_IsArray(wallsArr)) {
            int64_t len = 0;
            JSValue lenVal = JS_GetPropertyStr(ctx, wallsArr, "length");
            JS_ToInt64(ctx, &len, lenVal);
            JS_FreeValue(ctx, lenVal);
            const int64_t clamped = std::min<int64_t>(len, 256);
            cfg.walls.reserve(static_cast<size_t>(std::max<int64_t>(0, clamped)));
            for (int64_t i = 0; i < clamped; ++i) {
                JSValue item = JS_GetPropertyUint32(ctx, wallsArr, static_cast<uint32_t>(i));
                if (JS_IsObject(item)) {
                    boss_motor::BossArenaWall w{};
                    w.ax = static_cast<float>(GetPropDouble(ctx, item, "ax", 0.0));
                    w.ay = static_cast<float>(GetPropDouble(ctx, item, "ay", 0.0));
                    w.bx = static_cast<float>(GetPropDouble(ctx, item, "bx", 0.0));
                    w.by = static_cast<float>(GetPropDouble(ctx, item, "by", 0.0));
                    w.minZ = static_cast<float>(GetPropDouble(ctx, item, "minZ", w.minZ));
                    w.maxZ = static_cast<float>(GetPropDouble(ctx, item, "maxZ", w.maxZ));
                    w.halfThickness = std::max(
                        2.0f, static_cast<float>(GetPropDouble(ctx, item, "halfThickness", w.halfThickness)));
                    cfg.walls.push_back(w);
                }
                JS_FreeValue(ctx, item);
            }
        }
        JS_FreeValue(ctx, wallsArr);
    }
    return JS_NewBool(ctx, boss_motor::Register(entId, cfg));
}

JSValue BossMotor_unregister(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    boss_motor::Unregister(argc >= 1 ? ToInt32(ctx, argv[0], 0) : 0);
    return JS_UNDEFINED;
}

JSValue BossMotor_clear(JSContext* /*ctx*/, JSValueConst /*tv*/, int /*argc*/, JSValueConst* /*argv*/) {
    boss_motor::ClearAll();
    return JS_UNDEFINED;
}

JSValue BossMotor_setCommand(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    const int entId = argc >= 1 ? ToInt32(ctx, argv[0], 0) : 0;
    boss_motor::BossMotorCommand cmd{};
    if (argc >= 2 && JS_IsObject(argv[1])) {
        JSValueConst o = argv[1];
        JSValue v = JS_GetPropertyStr(ctx, o, "mode");
        cmd.mode = ParseBossMoveMode(ctx, v);
        JS_FreeValue(ctx, v);
        v = JS_GetPropertyStr(ctx, o, "goal");
        ReadVec3Object(ctx, v, cmd.goal);
        JS_FreeValue(ctx, v);
        v = JS_GetPropertyStr(ctx, o, "facePos");
        const bool hasFacePosProp = JS_IsObject(v);
        ReadVec3Object(ctx, v, cmd.facePos);
        JS_FreeValue(ctx, v);
        cmd.hasFacePos = GetPropBool(ctx, o, "hasFacePos", hasFacePosProp);
        v = JS_GetPropertyStr(ctx, o, "dashDir");
        ReadVec3Object(ctx, v, cmd.dashDir);
        JS_FreeValue(ctx, v);
        cmd.desiredSpeed = static_cast<float>(GetPropDouble(ctx, o, "desiredSpeed", cmd.desiredSpeed));
        cmd.maxTurnRateDeg = static_cast<float>(GetPropDouble(ctx, o, "maxTurnRateDeg", cmd.maxTurnRateDeg));
        v = JS_GetPropertyStr(ctx, o, "leashCenter");
        const bool hasLeashCenter = JS_IsObject(v);
        if (hasLeashCenter) {
            ReadVec3Object(ctx, v, cmd.leashCenter);
        }
        JS_FreeValue(ctx, v);
        cmd.leashRadius = hasLeashCenter
            ? static_cast<float>(GetPropDouble(ctx, o, "leashRadius", cmd.leashRadius))
            : 0.0f;
        cmd.animLocked = GetPropBool(ctx, o, "animLocked", cmd.animLocked);
        cmd.allowDrop = GetPropBool(ctx, o, "allowDrop", cmd.allowDrop);
        cmd.preferRun = GetPropBool(ctx, o, "preferRun", cmd.preferRun);
    }
    return JS_NewBool(ctx, boss_motor::SetCommand(entId, cmd));
}

JSValue BossMotor_getState(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    const int entId = argc >= 1 ? ToInt32(ctx, argv[0], 0) : 0;
    boss_motor::BossMotorState st{};
    if (!boss_motor::GetState(entId, st)) return JS_NULL;
    JSValue obj = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, obj, "active", JS_NewBool(ctx, st.active));
    JS_SetPropertyStr(ctx, obj, "origin", MakeVec3Object(ctx, st.origin));
    JS_SetPropertyStr(ctx, obj, "velocity", MakeVec3Object(ctx, st.velocity));
    JS_SetPropertyStr(ctx, obj, "speed2D", JS_NewFloat64(ctx, st.speed2D));
    JS_SetPropertyStr(ctx, obj, "yaw", JS_NewFloat64(ctx, st.yaw));
    JS_SetPropertyStr(ctx, obj, "floorZ", JS_NewFloat64(ctx, st.floorZ));
    JS_SetPropertyStr(ctx, obj, "onGround", JS_NewBool(ctx, st.onGround));
    JS_SetPropertyStr(ctx, obj, "wallBlocked", JS_NewBool(ctx, st.wallBlocked));
    JS_SetPropertyStr(ctx, obj, "wallHit", JS_NewBool(ctx, st.wallHit));
    JS_SetPropertyStr(ctx, obj, "wallNormal", MakeVec3Object(ctx, st.wallNormal));
    JS_SetPropertyStr(ctx, obj, "stuckTime", JS_NewFloat64(ctx, st.stuckTime));
    return obj;
}

JSValue BossMotor_pushNearby(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    const int entId = argc >= 1 ? ToInt32(ctx, argv[0], 0) : 0;
    const float radius = static_cast<float>(argc >= 2 ? ToDouble(ctx, argv[1], 220.0) : 220.0);
    const float speed = static_cast<float>(argc >= 3 ? ToDouble(ctx, argv[2], 320.0) : 320.0);
    boss_motor::ApplySpawnSeparation(entId, radius, speed);
    return JS_UNDEFINED;
}

// ============================================================================
// `reze.bots` — 60 Hz native fake-client lifecycle & bot motor
// ============================================================================

bots::BotMoveMode ParseBotMoveMode(JSContext* ctx, JSValueConst val) {
    const std::string s = ToStdString(ctx, val, "idle");
    if (s == "run_to") return bots::BotMoveMode::RunTo;
    if (s == "backpedal_shoot") return bots::BotMoveMode::BackpedalShoot;
    if (s == "hold") return bots::BotMoveMode::Hold;
    if (s == "climb_ladder") return bots::BotMoveMode::ClimbLadder;
    if (s == "swim") return bots::BotMoveMode::Swim;
    if (s == "crouch_vent") return bots::BotMoveMode::CrouchVent;
    if (s == "ride_entity") return bots::BotMoveMode::RideEntity;
    return bots::BotMoveMode::Idle;
}

const char* BotMoveModeToString(bots::BotMoveMode m) {
    switch (m) {
        case bots::BotMoveMode::RunTo: return "run_to";
        case bots::BotMoveMode::BackpedalShoot: return "backpedal_shoot";
        case bots::BotMoveMode::Hold: return "hold";
        case bots::BotMoveMode::ClimbLadder: return "climb_ladder";
        case bots::BotMoveMode::Swim: return "swim";
        case bots::BotMoveMode::CrouchVent: return "crouch_vent";
        case bots::BotMoveMode::RideEntity: return "ride_entity";
        case bots::BotMoveMode::Idle:
        default: return "idle";
    }
}

bots::BotWeaponPref ParseBotWeaponPref(JSContext* ctx, JSValueConst val) {
    const std::string s = ToStdString(ctx, val, "auto");
    if (s == "primary") return bots::BotWeaponPref::Primary;
    if (s == "secondary") return bots::BotWeaponPref::Secondary;
    if (s == "knife") return bots::BotWeaponPref::Knife;
    if (s == "grenade") return bots::BotWeaponPref::Grenade;
    return bots::BotWeaponPref::Auto;
}

void ReadBotProfileConfig(JSContext* ctx, JSValueConst o, bots::BotProfileConfig& p) {
    if (!JS_IsObject(o)) return;
    p.maxTurnRateDeg = static_cast<float>(GetPropDouble(ctx, o, "maxTurnRateDeg", p.maxTurnRateDeg));
    p.aimSmoothness = static_cast<float>(GetPropDouble(ctx, o, "aimSmoothness", p.aimSmoothness));
    p.aimNoiseDeg = static_cast<float>(GetPropDouble(ctx, o, "aimNoiseDeg", p.aimNoiseDeg));
    p.reactionSec = static_cast<float>(GetPropDouble(ctx, o, "reactionSec", p.reactionSec));
    p.burstDurationSec = static_cast<float>(GetPropDouble(ctx, o, "burstDurationSec", p.burstDurationSec));
    p.burstPauseSec = static_cast<float>(GetPropDouble(ctx, o, "burstPauseSec", p.burstPauseSec));
    p.allowDoubleJump = GetPropBool(ctx, o, "allowDoubleJump", p.allowDoubleJump);
    p.allowCrouchOnKb = GetPropBool(ctx, o, "allowCrouchOnKb", p.allowCrouchOnKb);
    p.allowKnifeSprint = GetPropBool(ctx, o, "allowKnifeSprint", p.allowKnifeSprint);
}

JSValue Bots_create(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    if (argc < 1) return JS_NewInt32(ctx, 0);
    const std::string name = ToStdString(ctx, argv[0]);
    if (name.empty()) return JS_NewInt32(ctx, 0);

    CsTeam team = CsTeam::CT;
    bool respawn = false;
    bots::BotProfileConfig profile{};
    if (argc >= 2 && JS_IsObject(argv[1])) {
        JSValueConst o = argv[1];
        const int rawTeam = GetPropInt(ctx, o, "team", static_cast<int>(CsTeam::CT));
        if (rawTeam >= static_cast<int>(CsTeam::Unassigned) && rawTeam <= static_cast<int>(CsTeam::Spectator)) {
            team = static_cast<CsTeam>(rawTeam);
        }
        respawn = GetPropBool(ctx, o, "respawn", false);
        JSValue profVal = JS_GetPropertyStr(ctx, o, "profile");
        if (JS_IsObject(profVal)) {
            ReadBotProfileConfig(ctx, profVal, profile);
        }
        JS_FreeValue(ctx, profVal);
    }
    return JS_NewInt32(ctx, bots::Create(name, team, profile, respawn));
}

JSValue Bots_kick(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    const int id = argc >= 1 ? ToInt32(ctx, argv[0], 0) : 0;
    const std::string reason = argc >= 2 ? ToStdString(ctx, argv[1], "Removed") : "Removed";
    return JS_NewBool(ctx, bots::Kick(id, reason.c_str()));
}

JSValue Bots_kickAll(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    const std::string reason = argc >= 1 ? ToStdString(ctx, argv[0], "Cleanup") : "Cleanup";
    bots::KickAll(reason.c_str());
    return JS_UNDEFINED;
}

JSValue Bots_isManaged(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    const int id = argc >= 1 ? ToInt32(ctx, argv[0], 0) : 0;
    return JS_NewBool(ctx, bots::IsManaged(id));
}

JSValue Bots_list(JSContext* ctx, JSValueConst /*tv*/, int /*argc*/, JSValueConst* /*argv*/) {
    const auto ids = bots::ListManaged();
    JSValue arr = JS_NewArray(ctx);
    for (size_t i = 0; i < ids.size(); ++i) {
        JS_SetPropertyUint32(ctx, arr, static_cast<uint32_t>(i), JS_NewInt32(ctx, ids[i]));
    }
    return arr;
}

JSValue Bots_count(JSContext* ctx, JSValueConst /*tv*/, int /*argc*/, JSValueConst* /*argv*/) {
    return JS_NewInt32(ctx, bots::CountManaged());
}

JSValue Bots_setProfile(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    const int id = argc >= 1 ? ToInt32(ctx, argv[0], 0) : 0;
    bots::BotProfileConfig profile{};
    if (argc >= 2 && JS_IsObject(argv[1])) {
        ReadBotProfileConfig(ctx, argv[1], profile);
    }
    return JS_NewBool(ctx, bots::SetProfile(id, profile));
}

JSValue Bots_setCommand(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    const int id = argc >= 1 ? ToInt32(ctx, argv[0], 0) : 0;
    bots::BotCommand cmd{};
    if (argc >= 2 && JS_IsObject(argv[1])) {
        JSValueConst o = argv[1];
        JSValue v = JS_GetPropertyStr(ctx, o, "mode");
        cmd.mode = ParseBotMoveMode(ctx, v);
        JS_FreeValue(ctx, v);

        v = JS_GetPropertyStr(ctx, o, "moveGoal");
        const bool hasMoveGoalProp = JS_IsObject(v);
        if (hasMoveGoalProp) ReadVec3Object(ctx, v, cmd.moveGoal);
        JS_FreeValue(ctx, v);
        cmd.hasMoveGoal = GetPropBool(ctx, o, "hasMoveGoal", hasMoveGoalProp);

        v = JS_GetPropertyStr(ctx, o, "aimTarget");
        const bool hasAimTargetProp = JS_IsObject(v);
        if (hasAimTargetProp) ReadVec3Object(ctx, v, cmd.aimTarget);
        JS_FreeValue(ctx, v);
        cmd.hasAimTarget = GetPropBool(ctx, o, "hasAimTarget", hasAimTargetProp);

        cmd.targetEnt = GetPropInt(ctx, o, "targetEnt", 0);
        cmd.rideEnt = GetPropInt(ctx, o, "rideEnt", 0);
        cmd.fire = GetPropBool(ctx, o, "fire", false);
        cmd.altFire = GetPropBool(ctx, o, "altFire", false);
        cmd.crouch = GetPropBool(ctx, o, "crouch", false);
        cmd.jump = GetPropBool(ctx, o, "jump", false);
        cmd.doubleJump = GetPropBool(ctx, o, "doubleJump", false);
        cmd.use = GetPropBool(ctx, o, "use", false);
        cmd.reload = GetPropBool(ctx, o, "reload", false);
        cmd.sprintKnifeAllowed = GetPropBool(ctx, o, "sprintKnifeAllowed", true);
        cmd.crouchOnKnockback = GetPropBool(ctx, o, "crouchOnKnockback", false);

        v = JS_GetPropertyStr(ctx, o, "weaponPref");
        cmd.weaponPref = ParseBotWeaponPref(ctx, v);
        JS_FreeValue(ctx, v);

        v = JS_GetPropertyStr(ctx, o, "grenadeClass");
        if (!JS_IsUndefined(v) && !JS_IsNull(v)) {
            cmd.grenadeClass = ToStdString(ctx, v);
        }
        JS_FreeValue(ctx, v);
    }
    return JS_NewBool(ctx, bots::SetCommand(id, cmd));
}

JSValue Bots_getState(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    const int id = argc >= 1 ? ToInt32(ctx, argv[0], 0) : 0;
    bots::BotState st{};
    if (!bots::GetState(id, st)) return JS_NULL;
    JSValue obj = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, obj, "managed", JS_NewBool(ctx, st.managed));
    JS_SetPropertyStr(ctx, obj, "alive", JS_NewBool(ctx, st.alive));
    JS_SetPropertyStr(ctx, obj, "activeMode", JS_NewString(ctx, BotMoveModeToString(st.activeMode)));
    JS_SetPropertyStr(ctx, obj, "origin", MakeVec3Object(ctx, st.origin));
    JS_SetPropertyStr(ctx, obj, "velocity", MakeVec3Object(ctx, st.velocity));
    JS_SetPropertyStr(ctx, obj, "viewAngles", MakeVec3Object(ctx, st.viewAngles));
    JS_SetPropertyStr(ctx, obj, "speed2D", JS_NewFloat64(ctx, st.speed2D));
    JS_SetPropertyStr(ctx, obj, "stuckTime", JS_NewFloat64(ctx, st.stuckTime));
    JS_SetPropertyStr(ctx, obj, "activeWeaponId", JS_NewInt32(ctx, st.activeWeaponId));
    JS_SetPropertyStr(ctx, obj, "groundEntity", JS_NewInt32(ctx, st.groundEntity));
    JS_SetPropertyStr(ctx, obj, "onGround", JS_NewBool(ctx, st.onGround));
    JS_SetPropertyStr(ctx, obj, "onLadder", JS_NewBool(ctx, st.onLadder));
    JS_SetPropertyStr(ctx, obj, "inWater", JS_NewBool(ctx, st.inWater));
    JS_SetPropertyStr(ctx, obj, "crouching", JS_NewBool(ctx, st.crouching));
    JS_SetPropertyStr(ctx, obj, "firing", JS_NewBool(ctx, st.firing));
    JS_SetPropertyStr(ctx, obj, "commandExpired", JS_NewBool(ctx, st.commandExpired));
    JS_SetPropertyStr(ctx, obj, "targetVisible", JS_NewBool(ctx, st.targetVisible));
    JS_SetPropertyStr(ctx, obj, "aimingOnTarget", JS_NewBool(ctx, st.aimingOnTarget));
    JS_SetPropertyStr(ctx, obj, "aimErrorDeg", JS_NewFloat64(ctx, st.aimErrorDeg));
    return obj;
}

const char* NavActionKindToString(bot_nav::NavActionKind k) {
    switch (k) {
        case bot_nav::NavActionKind::Break: return "break";
        case bot_nav::NavActionKind::Press: return "press";
        case bot_nav::NavActionKind::Board: return "board";
        case bot_nav::NavActionKind::Ride: return "ride";
        case bot_nav::NavActionKind::Teleport: return "teleport";
        case bot_nav::NavActionKind::WaitOpen: return "wait_open";
        case bot_nav::NavActionKind::MoveTo:
        default: return "move_to";
    }
}

JSValue MakeWorldSnapshotObject(JSContext* ctx, const bot_world::WorldSnapshot& s) {
    JSValue root = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, root, "mapName", JS_NewString(ctx, s.mapName.c_str()));
    JS_SetPropertyStr(ctx, root, "pollTime", JS_NewFloat64(ctx, s.pollTime));
    JS_SetPropertyStr(ctx, root, "valid", JS_NewBool(ctx, s.valid));

    JSValue doors = JS_NewArray(ctx);
    for (size_t i = 0; i < s.doors.size(); ++i) {
        const auto& d = s.doors[i];
        JSValue o = JS_NewObject(ctx);
        JS_SetPropertyStr(ctx, o, "bspIndex", JS_NewInt32(ctx, d.bspIndex));
        JS_SetPropertyStr(ctx, o, "entId", JS_NewInt32(ctx, d.entId));
        JS_SetPropertyStr(ctx, o, "classname", JS_NewString(ctx, d.classname.c_str()));
        JS_SetPropertyStr(ctx, o, "targetname", JS_NewString(ctx, d.targetname.c_str()));
        JS_SetPropertyStr(ctx, o, "center", MakeVec3Object(ctx, d.center));
        JS_SetPropertyStr(ctx, o, "absMin", MakeVec3Object(ctx, d.absMin));
        JS_SetPropertyStr(ctx, o, "absMax", MakeVec3Object(ctx, d.absMax));
        JS_SetPropertyStr(ctx, o, "solid", JS_NewInt32(ctx, d.solid));
        JS_SetPropertyStr(ctx, o, "toggleState", JS_NewInt32(ctx, d.toggleState));
        JS_SetPropertyStr(ctx, o, "startOpen", JS_NewBool(ctx, d.startOpen));
        JS_SetPropertyStr(ctx, o, "toggleable", JS_NewBool(ctx, d.toggleable));
        JS_SetPropertyStr(ctx, o, "useOnly", JS_NewBool(ctx, d.useOnly));
        JS_SetPropertyStr(ctx, o, "passable", JS_NewBool(ctx, d.passable));
        JS_SetPropertyStr(ctx, o, "isOpen", JS_NewBool(ctx, d.isOpen));
        JS_SetPropertyStr(ctx, o, "isBlocking", JS_NewBool(ctx, d.isBlocking));
        JS_SetPropertyStr(ctx, o, "isMoving", JS_NewBool(ctx, d.isMoving));
        JS_SetPropertyStr(ctx, o, "activators", MakeBspActivatorArray(ctx, d.activators));
        JS_SetPropertyUint32(ctx, doors, static_cast<uint32_t>(i), o);
    }
    JS_SetPropertyStr(ctx, root, "doors", doors);

    JSValue breakables = JS_NewArray(ctx);
    for (size_t i = 0; i < s.breakables.size(); ++i) {
        const auto& b = s.breakables[i];
        JSValue o = JS_NewObject(ctx);
        JS_SetPropertyStr(ctx, o, "bspIndex", JS_NewInt32(ctx, b.bspIndex));
        JS_SetPropertyStr(ctx, o, "entId", JS_NewInt32(ctx, b.entId));
        JS_SetPropertyStr(ctx, o, "targetname", JS_NewString(ctx, b.targetname.c_str()));
        JS_SetPropertyStr(ctx, o, "center", MakeVec3Object(ctx, b.center));
        JS_SetPropertyStr(ctx, o, "absMin", MakeVec3Object(ctx, b.absMin));
        JS_SetPropertyStr(ctx, o, "absMax", MakeVec3Object(ctx, b.absMax));
        JS_SetPropertyStr(ctx, o, "health", JS_NewFloat64(ctx, b.health));
        JS_SetPropertyStr(ctx, o, "maxHealth", JS_NewFloat64(ctx, b.maxHealth));
        JS_SetPropertyStr(ctx, o, "solid", JS_NewInt32(ctx, b.solid));
        JS_SetPropertyStr(ctx, o, "triggerOnly", JS_NewBool(ctx, b.triggerOnly));
        JS_SetPropertyStr(ctx, o, "kind", JS_NewString(ctx, BspBreakableKindToString(b.kind)));
        JS_SetPropertyStr(ctx, o, "isBroken", JS_NewBool(ctx, b.isBroken));
        JS_SetPropertyStr(ctx, o, "isBlocking", JS_NewBool(ctx, b.isBlocking));
        JS_SetPropertyStr(ctx, o, "activators", MakeBspActivatorArray(ctx, b.activators));
        JS_SetPropertyUint32(ctx, breakables, static_cast<uint32_t>(i), o);
    }
    JS_SetPropertyStr(ctx, root, "breakables", breakables);

    JSValue vehicles = JS_NewArray(ctx);
    for (size_t i = 0; i < s.vehicles.size(); ++i) {
        const auto& v = s.vehicles[i];
        JSValue o = JS_NewObject(ctx);
        JS_SetPropertyStr(ctx, o, "bspIndex", JS_NewInt32(ctx, v.bspIndex));
        JS_SetPropertyStr(ctx, o, "entId", JS_NewInt32(ctx, v.entId));
        JS_SetPropertyStr(ctx, o, "classname", JS_NewString(ctx, v.classname.c_str()));
        JS_SetPropertyStr(ctx, o, "targetname", JS_NewString(ctx, v.targetname.c_str()));
        JS_SetPropertyStr(ctx, o, "boardingOrigin", MakeVec3Object(ctx, v.boardingOrigin));
        JS_SetPropertyStr(ctx, o, "finalDestination", MakeVec3Object(ctx, v.finalDestination));
        JS_SetPropertyStr(ctx, o, "liveOrigin", MakeVec3Object(ctx, v.liveOrigin));
        JS_SetPropertyStr(ctx, o, "velocity", MakeVec3Object(ctx, v.velocity));
        JS_SetPropertyStr(ctx, o, "safeDeckWorldMin", MakeVec3Object(ctx, v.safeDeckWorldMin));
        JS_SetPropertyStr(ctx, o, "safeDeckWorldMax", MakeVec3Object(ctx, v.safeDeckWorldMax));
        JS_SetPropertyStr(ctx, o, "boardPoint", MakeVec3Object(ctx, v.boardPoint));
        JS_SetPropertyStr(ctx, o, "speed", JS_NewFloat64(ctx, v.speed));
        JS_SetPropertyStr(ctx, o, "totalTravelDist", JS_NewFloat64(ctx, v.totalTravelDist));
        JS_SetPropertyStr(ctx, o, "isEscapeVehicle", JS_NewBool(ctx, v.isEscapeVehicle));
        JS_SetPropertyStr(ctx, o, "valid", JS_NewBool(ctx, v.valid));
        JS_SetPropertyStr(ctx, o, "isMoving", JS_NewBool(ctx, v.isMoving));
        JS_SetPropertyStr(ctx, o, "hasDeparted", JS_NewBool(ctx, v.hasDeparted));
        JS_SetPropertyStr(ctx, o, "atStop", JS_NewBool(ctx, v.atStop));
        JS_SetPropertyStr(ctx, o, "reachedDestination", JS_NewBool(ctx, v.reachedDestination));
        JS_SetPropertyStr(ctx, o, "nearestWaypointIdx", JS_NewInt32(ctx, v.nearestWaypointIdx));
        JS_SetPropertyStr(ctx, o, "activators", MakeBspActivatorArray(ctx, v.activators));
        JS_SetPropertyUint32(ctx, vehicles, static_cast<uint32_t>(i), o);
    }
    JS_SetPropertyStr(ctx, root, "vehicles", vehicles);

    JSValue teleports = JS_NewArray(ctx);
    for (size_t i = 0; i < s.teleports.size(); ++i) {
        const auto& t = s.teleports[i];
        JSValue o = JS_NewObject(ctx);
        JS_SetPropertyStr(ctx, o, "triggerBspIndex", JS_NewInt32(ctx, t.triggerBspIndex));
        JS_SetPropertyStr(ctx, o, "entId", JS_NewInt32(ctx, t.entId));
        JS_SetPropertyStr(ctx, o, "targetname", JS_NewString(ctx, t.targetname.c_str()));
        JS_SetPropertyStr(ctx, o, "destName", JS_NewString(ctx, t.destName.c_str()));
        JS_SetPropertyStr(ctx, o, "triggerOrigin", MakeVec3Object(ctx, t.triggerOrigin));
        JS_SetPropertyStr(ctx, o, "destOrigin", MakeVec3Object(ctx, t.destOrigin));
        JS_SetPropertyStr(ctx, o, "hasDestination", JS_NewBool(ctx, t.hasDestination));
        JS_SetPropertyStr(ctx, o, "isActive", JS_NewBool(ctx, t.isActive));
        JS_SetPropertyUint32(ctx, teleports, static_cast<uint32_t>(i), o);
    }
    JS_SetPropertyStr(ctx, root, "teleports", teleports);

    JSValue buttons = JS_NewArray(ctx);
    for (size_t i = 0; i < s.buttons.size(); ++i) {
        const auto& b = s.buttons[i];
        JSValue o = JS_NewObject(ctx);
        JS_SetPropertyStr(ctx, o, "bspIndex", JS_NewInt32(ctx, b.bspIndex));
        JS_SetPropertyStr(ctx, o, "entId", JS_NewInt32(ctx, b.entId));
        JS_SetPropertyStr(ctx, o, "classname", JS_NewString(ctx, b.classname.c_str()));
        JS_SetPropertyStr(ctx, o, "targetname", JS_NewString(ctx, b.targetname.c_str()));
        JS_SetPropertyStr(ctx, o, "target", JS_NewString(ctx, b.target.c_str()));
        JS_SetPropertyStr(ctx, o, "position", MakeVec3Object(ctx, b.position));
        JS_SetPropertyStr(ctx, o, "method", JS_NewString(ctx, BspActivationMethodToString(b.method)));
        JS_SetPropertyStr(ctx, o, "waitSec", JS_NewFloat64(ctx, b.waitSec));
        JS_SetPropertyStr(ctx, o, "delaySec", JS_NewFloat64(ctx, b.delaySec));
        JS_SetPropertyStr(ctx, o, "onCooldown", JS_NewBool(ctx, b.onCooldown));
        JS_SetPropertyStr(ctx, o, "isUsable", JS_NewBool(ctx, b.isUsable));
        JS_SetPropertyStr(ctx, o, "targetBspIndices", MakeIntArray(ctx, b.targetBspIndices));
        JS_SetPropertyUint32(ctx, buttons, static_cast<uint32_t>(i), o);
    }
    JS_SetPropertyStr(ctx, root, "buttons", buttons);
    return root;
}

JSValue MakeNavPlanObject(JSContext* ctx, const bot_nav::NavPlanResult& plan) {
    JSValue root = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, root, "valid", JS_NewBool(ctx, plan.valid));
    JS_SetPropertyStr(ctx, root, "partial", JS_NewBool(ctx, plan.partial));
    JS_SetPropertyStr(ctx, root, "totalCost", JS_NewFloat64(ctx, plan.totalCost));

    JSValue wps = JS_NewArray(ctx);
    for (size_t i = 0; i < plan.waypoints.size(); ++i) {
        JS_SetPropertyUint32(ctx, wps, static_cast<uint32_t>(i), MakeVec3Object(ctx, plan.waypoints[i]));
    }
    JS_SetPropertyStr(ctx, root, "waypoints", wps);
    static constexpr const char* kinds[] = {"walk", "jump", "double_jump", "crouch", "ladder", "swim",
                                            "door", "breakable", "vehicle", "teleport"};
    JSValue moves = JS_NewArray(ctx);
    for (size_t i = 0; i < plan.waypointKinds.size(); ++i) {
        const int kind = static_cast<int>(plan.waypointKinds[i]);
        JS_SetPropertyUint32(ctx, moves, static_cast<uint32_t>(i),
                            JS_NewString(ctx, kind >= 0 && kind < 10 ? kinds[kind] : "walk"));
    }
    JS_SetPropertyStr(ctx, root, "waypointKinds", moves);

    JSValue sgs = JS_NewArray(ctx);
    for (size_t i = 0; i < plan.subGoals.size(); ++i) {
        const auto& sg = plan.subGoals[i];
        JSValue o = JS_NewObject(ctx);
        JS_SetPropertyStr(ctx, o, "action", JS_NewString(ctx, NavActionKindToString(sg.action)));
        JS_SetPropertyStr(ctx, o, "entId", JS_NewInt32(ctx, sg.entId));
        JS_SetPropertyStr(ctx, o, "bspIndex", JS_NewInt32(ctx, sg.bspIndex));
        JS_SetPropertyStr(ctx, o, "position", MakeVec3Object(ctx, sg.position));
        JS_SetPropertyStr(ctx, o, "activationMethod", JS_NewString(ctx, BspActivationMethodToString(sg.activationMethod)));
        JS_SetPropertyStr(ctx, o, "estimatedCost", JS_NewFloat64(ctx, sg.estimatedCost));
        JS_SetPropertyStr(ctx, o, "label", JS_NewString(ctx, sg.label.c_str()));
        JS_SetPropertyUint32(ctx, sgs, static_cast<uint32_t>(i), o);
    }
    JS_SetPropertyStr(ctx, root, "subGoals", sgs);
    return root;
}

void ReadNavQueryOptions(JSContext* ctx, JSValueConst o, bot_nav::NavQueryOptions& opts) {
    if (!JS_IsObject(o)) return;
    opts.stage = GetPropInt(ctx, o, "stage", opts.stage);
    opts.isZombie = GetPropBool(ctx, o, "isZombie", opts.isZombie);
    opts.preferFlank = GetPropBool(ctx, o, "preferFlank", opts.preferFlank);
    opts.allowTeleports = GetPropBool(ctx, o, "allowTeleports", opts.allowTeleports);
    opts.allowVehicles = GetPropBool(ctx, o, "allowVehicles", opts.allowVehicles);
    opts.allowDoubleJump = GetPropBool(ctx, o, "allowDoubleJump", opts.allowDoubleJump);
    opts.botDps = static_cast<float>(GetPropDouble(ctx, o, "botDps", opts.botDps));
    opts.maxSubGoalDepth = GetPropInt(ctx, o, "maxSubGoalDepth", opts.maxSubGoalDepth);
    opts.currentGroundEnt = GetPropInt(ctx, o, "currentGroundEnt", opts.currentGroundEnt);
}

JSValue Bots_getWorldSnapshot(JSContext* ctx, JSValueConst /*tv*/, int /*argc*/, JSValueConst* /*argv*/) {
    return MakeWorldSnapshotObject(ctx, bot_world::GetSnapshot());
}

JSValue Bots_configureLearning(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    if (argc < 1 || !JS_IsObject(argv[0])) return JS_ThrowTypeError(ctx, "learning config object required");
    bot_telemetry::Config config;
    config.enabled = GetPropBool(ctx, argv[0], "enabled", true);
    config.influenceNav = GetPropBool(ctx, argv[0], "influenceNav", true);
    config.maxNodes = GetPropInt(ctx, argv[0], "maxNodes", 2500);
    config.maxEdges = GetPropInt(ctx, argv[0], "maxEdges", 8000);
    config.sessionDecay = static_cast<float>(GetPropDouble(ctx, argv[0], "sessionDecay", 0.985));
    if (!bot_telemetry::Configure(config)) return JS_ThrowRangeError(ctx, "invalid learning limits or decay");
    return JS_UNDEFINED;
}

JSValue Bots_setLearningContext(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    int stage = 0;
    if (argc < 2 || JS_ToInt32(ctx, &stage, argv[0]) < 0) return JS_ThrowTypeError(ctx, "stage and active required");
    if (stage < 0 || stage > 4096) return JS_ThrowRangeError(ctx, "stage must be in 0..4096");
    bot_telemetry::SetContext(stage, JS_ToBool(ctx, argv[1]) > 0);
    return JS_UNDEFINED;
}

JSValue Bots_beginLearningRound(JSContext*, JSValueConst, int, JSValueConst*) {
    bot_telemetry::BeginRound();
    return JS_UNDEFINED;
}

JSValue Bots_invalidatePlayerLearning(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    int id = 0;
    if (argc < 1 || JS_ToInt32(ctx, &id, argv[0]) < 0 || id < 1 || id > kMaxPlayers)
        return JS_ThrowRangeError(ctx, "player must be in 1..32");
    bot_telemetry::InvalidatePlayer(id);
    return JS_UNDEFINED;
}

JSValue Bots_setPlayerTrust(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    int id = 0;
    double weight = 0;
    if (argc < 2 || JS_ToInt32(ctx, &id, argv[0]) < 0 || JS_ToFloat64(ctx, &weight, argv[1]) < 0)
        return JS_ThrowTypeError(ctx, "player id and trust weight required");
    const bool rehabilitate = argc > 2 && JS_ToBool(ctx, argv[2]) > 0;
    if (!bot_telemetry::SetPlayerTrust(id, static_cast<float>(weight), rehabilitate))
        return JS_ThrowRangeError(ctx, "trust requires a real player and a finite weight in 0..2.5");
    return JS_UNDEFINED;
}

JSValue Bots_recordOutcome(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    int id = 0;
    Vec3 pos{}, aim{};
    if (argc < 5 || JS_ToInt32(ctx, &id, argv[0]) < 0 ||
        !ReadVec3Object(ctx, argv[2], pos) || !ReadVec3Object(ctx, argv[3], aim))
        return JS_ThrowTypeError(ctx, "recordOutcome requires player, kind, position, aim, success");
    const auto kind = ToStdString(ctx, argv[1]);
    bot_telemetry::Outcome outcome;
    if (kind == "defend") outcome = bot_telemetry::Outcome::Defend;
    else if (kind == "grenade") outcome = bot_telemetry::Outcome::Grenade;
    else if (kind == "denial") outcome = bot_telemetry::Outcome::Denial;
    else if (kind == "hazard") outcome = bot_telemetry::Outcome::Hazard;
    else return JS_ThrowRangeError(ctx, "unknown learning outcome");
    bot_telemetry::RecordOutcome(id, outcome, pos, aim, JS_ToBool(ctx, argv[4]) > 0);
    return JS_UNDEFINED;
}

JSValue Bots_getTacticalHint(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    Vec3 origin{};
    int stage = 0;
    if (argc < 3 || !ReadVec3Object(ctx, argv[0], origin) || JS_ToInt32(ctx, &stage, argv[1]) < 0)
        return JS_ThrowTypeError(ctx, "origin, stage and isZombie required");
    const auto h = bot_telemetry::GetTacticalHint(origin, stage, JS_ToBool(ctx, argv[2]) > 0);
    if (!h.valid) return JS_NULL;
    JSValue obj = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, obj, "position", MakeVec3Object(ctx, h.position));
    JS_SetPropertyStr(ctx, obj, "aim", MakeVec3Object(ctx, h.aim));
    JS_SetPropertyStr(ctx, obj, "defendWeight", JS_NewFloat64(ctx, h.defendWeight));
    JS_SetPropertyStr(ctx, obj, "grenadeWeight", JS_NewFloat64(ctx, h.grenadeWeight));
    JS_SetPropertyStr(ctx, obj, "denialWeight", JS_NewFloat64(ctx, h.denialWeight));
    JS_SetPropertyStr(ctx, obj, "griefPenalty", JS_NewFloat64(ctx, h.griefPenalty));
    return obj;
}

JSValue Bots_resetMapGraph(JSContext*, JSValueConst, int, JSValueConst*) {
    bot_telemetry::ResetMapGraph();
    return JS_UNDEFINED;
}

JSValue Bots_getLearningStats(JSContext* ctx, JSValueConst, int, JSValueConst*) {
    const auto s = bot_telemetry::GetStats();
    JSValue obj = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, obj, "enabled", JS_NewBool(ctx, s.enabled));
    JS_SetPropertyStr(ctx, obj, "loaded", JS_NewBool(ctx, s.loaded));
    JS_SetPropertyStr(ctx, obj, "nodes", JS_NewInt32(ctx, s.nodes));
    JS_SetPropertyStr(ctx, obj, "edges", JS_NewInt32(ctx, s.edges));
    JS_SetPropertyStr(ctx, obj, "pending", JS_NewInt32(ctx, s.pending));
    JS_SetPropertyStr(ctx, obj, "accepted", JS_NewFloat64(ctx, static_cast<double>(s.accepted)));
    JS_SetPropertyStr(ctx, obj, "rejected", JS_NewFloat64(ctx, static_cast<double>(s.rejected)));
    JS_SetPropertyStr(ctx, obj, "capacityDrops", JS_NewFloat64(ctx, static_cast<double>(s.capacityDrops)));
    JS_SetPropertyStr(ctx, obj, "saved", JS_NewFloat64(ctx, static_cast<double>(s.saved)));
    JS_SetPropertyStr(ctx, obj, "lastError", JS_NewString(ctx, s.lastError.c_str()));
    return obj;
}

JSValue Bots_planPath(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    Vec3 from{};
    Vec3 to{};
    if (argc < 2 || !ReadVec3Object(ctx, argv[0], from) || !ReadVec3Object(ctx, argv[1], to)) {
        return MakeNavPlanObject(ctx, bot_nav::NavPlanResult{});
    }
    bot_nav::NavQueryOptions opts{};
    if (argc >= 3) {
        ReadNavQueryOptions(ctx, argv[2], opts);
    }
    return MakeNavPlanObject(ctx, bot_nav::PlanPath(from, to, opts));
}

JSValue Bots_getGraphStats(JSContext* ctx, JSValueConst /*tv*/, int /*argc*/, JSValueConst* /*argv*/) {
    const auto st = bot_nav::GetStats();
    JSValue obj = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, obj, "mapName", JS_NewString(ctx, st.mapName.c_str()));
    JS_SetPropertyStr(ctx, obj, "nodeCount", JS_NewInt32(ctx, st.nodeCount));
    JS_SetPropertyStr(ctx, obj, "edgeCount", JS_NewInt32(ctx, st.edgeCount));
    JS_SetPropertyStr(ctx, obj, "gridNodes", JS_NewInt32(ctx, st.gridNodes));
    JS_SetPropertyStr(ctx, obj, "spawnReachableNodes", JS_NewInt32(ctx, st.spawnReachableNodes));
    JS_SetPropertyStr(ctx, obj, "reachMin", MakeVec3Object(ctx, st.reachMin));
    JS_SetPropertyStr(ctx, obj, "reachMax", MakeVec3Object(ctx, st.reachMax));
    JS_SetPropertyStr(ctx, obj, "doorEdges", JS_NewInt32(ctx, st.doorEdges));
    JS_SetPropertyStr(ctx, obj, "breakableEdges", JS_NewInt32(ctx, st.breakableEdges));
    JS_SetPropertyStr(ctx, obj, "vehicleEdges", JS_NewInt32(ctx, st.vehicleEdges));
    JS_SetPropertyStr(ctx, obj, "teleportEdges", JS_NewInt32(ctx, st.teleportEdges));
    JS_SetPropertyStr(ctx, obj, "ladderEdges", JS_NewInt32(ctx, st.ladderEdges));
    return obj;
}

JSValue Bots_getProgressionTargets(JSContext* ctx, JSValueConst /*tv*/, int /*argc*/, JSValueConst* /*argv*/) {
    const auto list = bot_nav::GetProgressionTargets();
    JSValue arr = JS_NewArray(ctx);
    for (size_t i = 0; i < list.size(); ++i) {
        const auto& t = list[i];
        JSValue o = JS_NewObject(ctx);
        JS_SetPropertyStr(ctx, o, "kind", JS_NewString(ctx, t.kind.c_str()));
        JS_SetPropertyStr(ctx, o, "bspIndex", JS_NewInt32(ctx, t.bspIndex));
        JS_SetPropertyStr(ctx, o, "entId", JS_NewInt32(ctx, t.entId));
        JS_SetPropertyStr(ctx, o, "position", MakeVec3Object(ctx, t.position));
        JS_SetPropertyStr(ctx, o, "walkDistFromSpawn", JS_NewFloat64(ctx, t.walkDistFromSpawn));
        JS_SetPropertyStr(ctx, o, "isEscape", JS_NewBool(ctx, t.isEscape));
        JS_SetPropertyStr(ctx, o, "label", JS_NewString(ctx, t.label.c_str()));
        JS_SetPropertyUint32(ctx, arr, static_cast<uint32_t>(i), o);
    }
    return arr;
}

JSValue Bots_pickRoamTarget(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    Vec3 from{};
    if (argc >= 1) {
        ReadVec3Object(ctx, argv[0], from);
    }
    return MakeVec3Object(ctx, bot_nav::PickRoamTarget(from));
}

JSValue Bots_planSyntheticPath(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    if (argc < 5) return MakeNavPlanObject(ctx, bot_nav::NavPlanResult{});
    const std::string entityText = ToStdString(ctx, argv[0]);
    std::vector<BspModelBounds> bounds;
    ReadModelBoundsArray(ctx, argv[1], bounds);

    const BspMapData bspData = bsp::ParseEntityText(entityText, bounds, "synthetic");
    bot_world::WorldSnapshot world = bot_world::BuildInitialFromBsp(bspData);

    // Apply optional live state overrides: { doors: {name: {isBlocking}}, breakables: {name: {isBroken}}, ... }
    if (JS_IsObject(argv[2])) {
        JSValueConst ov = argv[2];
        JSValue doorsOv = JS_GetPropertyStr(ctx, ov, "doors");
        if (JS_IsObject(doorsOv)) {
            for (auto& d : world.doors) {
                if (d.targetname.empty()) continue;
                JSValue dv = JS_GetPropertyStr(ctx, doorsOv, d.targetname.c_str());
                if (JS_IsObject(dv)) {
                    d.isBlocking = GetPropBool(ctx, dv, "isBlocking", d.isBlocking);
                    d.isOpen = GetPropBool(ctx, dv, "isOpen", !d.isBlocking);
                    d.isMoving = GetPropBool(ctx, dv, "isMoving", d.isMoving);
                }
                JS_FreeValue(ctx, dv);
            }
        }
        JS_FreeValue(ctx, doorsOv);

        JSValue brkOv = JS_GetPropertyStr(ctx, ov, "breakables");
        if (JS_IsObject(brkOv)) {
            for (auto& b : world.breakables) {
                if (b.targetname.empty()) continue;
                JSValue bv = JS_GetPropertyStr(ctx, brkOv, b.targetname.c_str());
                if (JS_IsObject(bv)) {
                    b.isBroken = GetPropBool(ctx, bv, "isBroken", b.isBroken);
                    b.isBlocking = !b.isBroken;
                }
                JS_FreeValue(ctx, bv);
            }
        }
        JS_FreeValue(ctx, brkOv);

        JSValue tpOv = JS_GetPropertyStr(ctx, ov, "teleports");
        if (JS_IsObject(tpOv)) {
            for (auto& t : world.teleports) {
                const std::string& key = !t.targetname.empty() ? t.targetname : t.destName;
                if (key.empty()) continue;
                JSValue tv = JS_GetPropertyStr(ctx, tpOv, key.c_str());
                if (JS_IsObject(tv)) {
                    t.isActive = GetPropBool(ctx, tv, "isActive", t.isActive);
                }
                JS_FreeValue(ctx, tv);
            }
        }
        JS_FreeValue(ctx, tpOv);

        JSValue vehOv = JS_GetPropertyStr(ctx, ov, "vehicles");
        if (JS_IsObject(vehOv)) {
            for (auto& v : world.vehicles) {
                if (v.targetname.empty()) continue;
                JSValue vv = JS_GetPropertyStr(ctx, vehOv, v.targetname.c_str());
                if (JS_IsObject(vv)) {
                    v.hasDeparted = GetPropBool(ctx, vv, "hasDeparted", v.hasDeparted);
                    v.reachedDestination = GetPropBool(ctx, vv, "reachedDestination", v.reachedDestination);
                }
                JS_FreeValue(ctx, vv);
            }
        }
        JS_FreeValue(ctx, vehOv);
    }

    Vec3 from{};
    Vec3 to{};
    if (!ReadVec3Object(ctx, argv[3], from) || !ReadVec3Object(ctx, argv[4], to)) {
        return MakeNavPlanObject(ctx, bot_nav::NavPlanResult{});
    }
    bot_nav::NavQueryOptions opts{};
    if (argc >= 6) {
        ReadNavQueryOptions(ctx, argv[5], opts);
    }
    return MakeNavPlanObject(ctx, bot_nav::PlanSyntheticPath(bspData, world, from, to, opts));
}

// ============================================================================
// `reze.state`, `reze.storage`, `reze.perf`, `reze.vec`
// ============================================================================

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

// ============================================================================
// Built-in "reze" ES Module Initialization
// ============================================================================

constexpr const char* kRezeExports[] = {
    "on", "off", "registerCommand", "registerServerCommand",
    "setTimeout", "setInterval", "clearTimer",
    "CsTeam", "ArmorType", "GiveType", "WinStatus", "GrenadeSlot",
    "players", "entities", "server", "cvar", "hud", "radar", "sound", "fx",
    "bsp", "hide", "semiclip", "physics",
    "lighting", "lasers", "bossMotor", "bots",
    "state", "storage", "perf", "vec"
};

int InitRezeModule(JSContext* ctx, JSModuleDef* m) {
    InstallPlayerPrototype(ctx);
    InstallEntityPrototype(ctx);

    JS_SetModuleExport(ctx, m, "on", JS_NewCFunction(ctx, JsOn, "on", 2));
    JS_SetModuleExport(ctx, m, "off", JS_NewCFunction(ctx, JsOff, "off", 2));
    JS_SetModuleExport(ctx, m, "registerCommand", JS_NewCFunction(ctx, JsRegisterCommand, "registerCommand", 2));
    JS_SetModuleExport(ctx, m, "registerServerCommand", JS_NewCFunction(ctx, JsRegisterCommand, "registerServerCommand", 2));
    JS_SetModuleExport(ctx, m, "setTimeout", JS_NewCFunction(ctx, JsSetTimeout, "setTimeout", 2));
    JS_SetModuleExport(ctx, m, "setInterval", JS_NewCFunction(ctx, JsSetInterval, "setInterval", 2));
    JS_SetModuleExport(ctx, m, "clearTimer", JS_NewCFunction(ctx, JsClearTimer, "clearTimer", 1));

    // Enum objects
    JSValue csTeam = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, csTeam, "Unassigned", JS_NewInt32(ctx, 0));
    JS_SetPropertyStr(ctx, csTeam, "Terrorist", JS_NewInt32(ctx, 1));
    JS_SetPropertyStr(ctx, csTeam, "CT", JS_NewInt32(ctx, 2));
    JS_SetPropertyStr(ctx, csTeam, "Spectator", JS_NewInt32(ctx, 3));
    JS_SetModuleExport(ctx, m, "CsTeam", csTeam);

    JSValue armorType = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, armorType, "None", JS_NewInt32(ctx, 0));
    JS_SetPropertyStr(ctx, armorType, "Kevlar", JS_NewInt32(ctx, 1));
    JS_SetPropertyStr(ctx, armorType, "VestHelm", JS_NewInt32(ctx, 2));
    JS_SetModuleExport(ctx, m, "ArmorType", armorType);

    JSValue giveType = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, giveType, "Append", JS_NewInt32(ctx, 0));
    JS_SetPropertyStr(ctx, giveType, "Replace", JS_NewInt32(ctx, 1));
    JS_SetPropertyStr(ctx, giveType, "DropAndReplace", JS_NewInt32(ctx, 2));
    JS_SetModuleExport(ctx, m, "GiveType", giveType);

    JSValue winStatus = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, winStatus, "None", JS_NewInt32(ctx, 0));
    JS_SetPropertyStr(ctx, winStatus, "CTs", JS_NewInt32(ctx, 1));
    JS_SetPropertyStr(ctx, winStatus, "Terrorists", JS_NewInt32(ctx, 2));
    JS_SetPropertyStr(ctx, winStatus, "Draw", JS_NewInt32(ctx, 3));
    JS_SetModuleExport(ctx, m, "WinStatus", winStatus);

    JSValue grenadeSlot = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, grenadeSlot, "HE", JS_NewInt32(ctx, 0));
    JS_SetPropertyStr(ctx, grenadeSlot, "Flash", JS_NewInt32(ctx, 1));
    JS_SetPropertyStr(ctx, grenadeSlot, "Smoke", JS_NewInt32(ctx, 2));
    JS_SetModuleExport(ctx, m, "GrenadeSlot", grenadeSlot);

    // players
    JSValue players = JS_NewObject(ctx);
    SetMethod(ctx, players, "all", Players_all, 0);
    SetMethod(ctx, players, "alive", Players_alive, 0);
    SetMethod(ctx, players, "byId", Players_byId, 1);
    SetMethod(ctx, players, "count", Players_count, 0);
    JS_SetModuleExport(ctx, m, "players", players);

    // entities
    JSValue entities = JS_NewObject(ctx);
    SetMethod(ctx, entities, "byId", Entities_byId, 1);
    SetMethod(ctx, entities, "create", Entities_create, 1);
    SetMethod(ctx, entities, "createTriggerBox", Entities_createTriggerBox, 3);
    SetMethod(ctx, entities, "createSolidBox", Entities_createSolidBox, 4);
    SetMethod(ctx, entities, "useEntity", Entities_useEntity, 2);
    SetMethod(ctx, entities, "fireTargets", Entities_fireTargets, 2);
    SetMethod(ctx, entities, "createBoss", Entities_createBoss, 1);
    SetMethod(ctx, entities, "destroyBoss", Entities_destroyBoss, 1);
    SetMethod(ctx, entities, "findByClass", Entities_findByClass, 1);
    SetMethod(ctx, entities, "findInSphere", Entities_findInSphere, 2);
    SetMethod(ctx, entities, "isHullVacant", Entities_isHullVacant, 3);
    SetMethod(ctx, entities, "traceLine", Entities_traceLine, 4);
    SetMethod(ctx, entities, "traceHull", Entities_traceHull, 5);
    SetMethod(ctx, entities, "getWeaponClip", Entities_getWeaponClip, 1);
    SetMethod(ctx, entities, "setWeaponClip", Entities_setWeaponClip, 2);
    SetMethod(ctx, entities, "getWeaponMaxBpAmmo", Entities_getWeaponMaxBpAmmo, 1);
    SetMethod(ctx, entities, "getWeaponMaxClip", Entities_getWeaponMaxClip, 1);
    SetMethod(ctx, entities, "getWeaponIdByName", Entities_getWeaponIdByName, 1);
    JS_SetModuleExport(ctx, m, "entities", entities);

    // server
    JSValue server = JS_NewObject(ctx);
    SetGetterSetter(ctx, server, "version", Server_getVersion, nullptr);
    SetGetterSetter(ctx, server, "mapName", Server_getMapName, nullptr);
    SetGetterSetter(ctx, server, "cstrikeDir", Server_getCstrikeDir, nullptr);
    SetGetterSetter(ctx, server, "scriptsDir", Server_getScriptsDir, nullptr);
    SetGetterSetter(ctx, server, "gameTime", Server_getGameTime, nullptr);
    SetGetterSetter(ctx, server, "realTime", Server_getRealTime, nullptr);
    SetGetterSetter(ctx, server, "maxPlayers", Server_getMaxPlayers, nullptr);
    SetGetterSetter(ctx, server, "gameStarted", Server_getGameStarted, nullptr);
    SetGetterSetter(ctx, server, "freezePeriod", Server_getFreezePeriod, nullptr);
    SetGetterSetter(ctx, server, "roundElapsed", Server_getRoundElapsed, nullptr);
    SetGetterSetter(ctx, server, "apiVersions", Server_getApiVersions, nullptr);
    SetMethod(ctx, server, "print", Server_print, 1);
    SetMethod(ctx, server, "command", Server_command, 1);
    SetMethod(ctx, server, "changeMap", Server_changeMap, 2);
    SetMethod(ctx, server, "log", Server_log, 1);
    SetMethod(ctx, server, "error", Server_error, 1);
    SetMethod(ctx, server, "getCvarFloat", Server_getCvarFloat, 1);
    SetMethod(ctx, server, "getCvarString", Server_getCvarString, 1);
    SetMethod(ctx, server, "setCvarFloat", Server_setCvarFloat, 2);
    SetMethod(ctx, server, "setCvarString", Server_setCvarString, 2);
    SetMethod(ctx, server, "endRound", Server_endRound, 5);
    SetMethod(ctx, server, "precacheModel", Server_precacheModel, 1);
    SetMethod(ctx, server, "precacheSound", Server_precacheSound, 1);
    SetMethod(ctx, server, "radiusDamage", Server_radiusDamage, 6);
    SetMethod(ctx, server, "readFile", Server_readFile, 1);
    SetMethod(ctx, server, "writeFile", Server_writeFile, 2);
    SetMethod(ctx, server, "fileExists", Server_fileExists, 1);
    SetMethod(ctx, server, "writeFileAtomic", Server_writeFileAtomic, 3);
    SetMethod(ctx, server, "listDir", Server_listDir, 1);
    SetMethod(ctx, server, "deleteFile", Server_deleteFile, 1);
    SetMethod(ctx, server, "sha256", Server_sha256, 1);
    SetMethod(ctx, server, "hashPassword", Server_hashPassword, 3);
    SetMethod(ctx, server, "randomHex", Server_randomHex, 1);
    SetMethod(ctx, server, "vmStats", Server_vmStats, 0);
    JS_SetModuleExport(ctx, m, "server", server);

    // cvar convenience alias
    JSValue cvar = JS_NewObject(ctx);
    SetMethod(ctx, cvar, "getFloat", Server_getCvarFloat, 1);
    SetMethod(ctx, cvar, "getString", Server_getCvarString, 1);
    SetMethod(ctx, cvar, "setFloat", Server_setCvarFloat, 2);
    SetMethod(ctx, cvar, "setString", Server_setCvarString, 2);
    JS_SetModuleExport(ctx, m, "cvar", cvar);

    // hud
    JSValue hud = JS_NewObject(ctx);
    SetMethod(ctx, hud, "chat", Hud_chat, 2);
    SetMethod(ctx, hud, "centerText", Hud_centerText, 2);
    SetMethod(ctx, hud, "hud", Hud_hud, 3);
    SetMethod(ctx, hud, "dhud", Hud_dhud, 3);
    SetMethod(ctx, hud, "barTime2", Hud_barTime2, 3);
    SetMethod(ctx, hud, "scenarioIcon", Hud_scenarioIcon, 6);
    SetMethod(ctx, hud, "screenFade", Hud_screenFade, 2);
    SetMethod(ctx, hud, "screenShake", Hud_screenShake, 2);
    SetMethod(ctx, hud, "statusText", Hud_statusText, 3);
    SetMethod(ctx, hud, "deathMessage", Hud_deathMessage, 4);
    JS_SetModuleExport(ctx, m, "hud", hud);

    // radar
    JSValue radarObj = JS_NewObject(ctx);
    SetMethod(ctx, radarObj, "hostagePos", Radar_hostagePos, 4);
    SetMethod(ctx, radarObj, "hostageKill", Radar_hostageKill, 2);
    SetMethod(ctx, radarObj, "hostageAlert", Radar_hostageAlert, 3);
    SetMethod(ctx, radarObj, "bombDrop", Radar_bombDrop, 3);
    SetMethod(ctx, radarObj, "bombPickup", Radar_bombPickup, 1);
    JS_SetModuleExport(ctx, m, "radar", radarObj);

    // sound
    JSValue sound = JS_NewObject(ctx);
    SetMethod(ctx, sound, "emit", Sound_emit, 8);
    SetMethod(ctx, sound, "emitAt", Sound_emitAt, 6);
    SetMethod(ctx, sound, "sendAudio", Sound_sendAudio, 3);
    JS_SetModuleExport(ctx, m, "sound", sound);

    // fx
    JSValue fx = JS_NewObject(ctx);
    SetMethod(ctx, fx, "beamCylinder", Fx_beamCylinder, 4);
    SetMethod(ctx, fx, "beamEnts", Fx_beamEnts, 9);
    SetMethod(ctx, fx, "beamFollow", Fx_beamFollow, 6);
    SetMethod(ctx, fx, "beamPoints", Fx_beamPoints, 9);
    SetMethod(ctx, fx, "beamPointsTo", Fx_beamPointsTo, 10);
    SetMethod(ctx, fx, "killBeam", Fx_killBeam, 1);
    SetMethod(ctx, fx, "dlight", Fx_dlight, 5);
    SetMethod(ctx, fx, "tempSprite", Fx_tempSprite, 4);
    SetMethod(ctx, fx, "sparks", Fx_sparks, 1);
    JS_SetModuleExport(ctx, m, "fx", fx);

    // bsp
    JSValue bspObj = JS_NewObject(ctx);
    SetMethod(ctx, bspObj, "getMapData", Bsp_getMapData, 0);
    SetMethod(ctx, bspObj, "getEntities", Bsp_getEntities, 1);
    SetMethod(ctx, bspObj, "getObjectives", Bsp_getObjectives, 0);
    SetMethod(ctx, bspObj, "getCausalGraph", Bsp_getCausalGraph, 0);
    SetMethod(ctx, bspObj, "parseSynthetic", Bsp_parseSynthetic, 3);
    JS_SetModuleExport(ctx, m, "bsp", bspObj);

    // hide
    JSValue hideObj = JS_NewObject(ctx);
    SetMethod(ctx, hideObj, "setMode", Hide_setMode, 3);
    SetMethod(ctx, hideObj, "getMode", Hide_getMode, 1);
    SetMethod(ctx, hideObj, "setPlayerMode", Hide_setMode, 3);
    SetMethod(ctx, hideObj, "getPlayerMode", Hide_getMode, 1);
    SetMethod(ctx, hideObj, "setMask", Hide_setMask, 2);
    SetMethod(ctx, hideObj, "getMask", Hide_getMask, 1);
    SetMethod(ctx, hideObj, "refresh", Hide_refresh, 0);
    JS_SetModuleExport(ctx, m, "hide", hideObj);

    // semiclip
    JSValue semiclipObj = JS_NewObject(ctx);
    SetMethod(ctx, semiclipObj, "setMode", Semiclip_setMode, 1);
    SetMethod(ctx, semiclipObj, "getMode", Semiclip_getMode, 0);
    SetMethod(ctx, semiclipObj, "setPlayerTeam", Semiclip_setPlayerTeam, 2);
    JS_SetModuleExport(ctx, m, "semiclip", semiclipObj);

    // physics
    JSValue physicsObj = JS_NewObject(ctx);
    SetMethod(ctx, physicsObj, "setFastBhop", Physics_setFastBhop, 2);
    SetMethod(ctx, physicsObj, "isFastBhop", Physics_isFastBhop, 0);
    SetMethod(ctx, physicsObj, "getBhopMaxSpeed", Physics_getBhopMaxSpeed, 0);
    SetMethod(ctx, physicsObj, "setNoJumpSlowdown", Physics_setNoJumpSlowdown, 1);
    SetMethod(ctx, physicsObj, "isNoJumpSlowdown", Physics_isNoJumpSlowdown, 0);
    SetMethod(ctx, physicsObj, "setDoubleJump", Physics_setDoubleJump, 4);
    JS_SetModuleExport(ctx, m, "physics", physicsObj);

    // lighting
    JSValue lightingObj = JS_NewObject(ctx);
    SetMethod(ctx, lightingObj, "setGlobal", Lighting_setGlobal, 2);
    SetMethod(ctx, lightingObj, "setPlayer", Lighting_setPlayer, 3);
    SetMethod(ctx, lightingObj, "reset", Lighting_reset, 0);
    JS_SetModuleExport(ctx, m, "lighting", lightingObj);

    // lasers
    JSValue lasersObj = JS_NewObject(ctx);
    SetMethod(ctx, lasersObj, "spawn", Lasers_spawn, 1);
    SetMethod(ctx, lasersObj, "remove", Lasers_remove, 1);
    SetMethod(ctx, lasersObj, "clear", Lasers_clear, 0);
    SetMethod(ctx, lasersObj, "count", Lasers_count, 0);
    SetMethod(ctx, lasersObj, "list", Lasers_list, 0);
    JS_SetModuleExport(ctx, m, "lasers", lasersObj);

    // bossMotor
    JSValue bossMotorObj = JS_NewObject(ctx);
    SetMethod(ctx, bossMotorObj, "register", BossMotor_register, 2);
    SetMethod(ctx, bossMotorObj, "unregister", BossMotor_unregister, 1);
    SetMethod(ctx, bossMotorObj, "clear", BossMotor_clear, 0);
    SetMethod(ctx, bossMotorObj, "setCommand", BossMotor_setCommand, 2);
    SetMethod(ctx, bossMotorObj, "getState", BossMotor_getState, 1);
    SetMethod(ctx, bossMotorObj, "pushNearby", BossMotor_pushNearby, 3);
    JS_SetModuleExport(ctx, m, "bossMotor", bossMotorObj);

    // bots
    JSValue botsObj = JS_NewObject(ctx);
    SetMethod(ctx, botsObj, "create", Bots_create, 2);
    SetMethod(ctx, botsObj, "kick", Bots_kick, 2);
    SetMethod(ctx, botsObj, "kickAll", Bots_kickAll, 1);
    SetMethod(ctx, botsObj, "isManaged", Bots_isManaged, 1);
    SetMethod(ctx, botsObj, "list", Bots_list, 0);
    SetMethod(ctx, botsObj, "count", Bots_count, 0);
    SetMethod(ctx, botsObj, "setProfile", Bots_setProfile, 2);
    SetMethod(ctx, botsObj, "setCommand", Bots_setCommand, 2);
    SetMethod(ctx, botsObj, "getState", Bots_getState, 1);
    SetMethod(ctx, botsObj, "getWorldSnapshot", Bots_getWorldSnapshot, 0);
    SetMethod(ctx, botsObj, "planPath", Bots_planPath, 3);
    SetMethod(ctx, botsObj, "getGraphStats", Bots_getGraphStats, 0);
    SetMethod(ctx, botsObj, "getProgressionTargets", Bots_getProgressionTargets, 0);
    SetMethod(ctx, botsObj, "pickRoamTarget", Bots_pickRoamTarget, 1);
    SetMethod(ctx, botsObj, "planSyntheticPath", Bots_planSyntheticPath, 6);
    SetMethod(ctx, botsObj, "configureLearning", Bots_configureLearning, 1);
    SetMethod(ctx, botsObj, "setLearningContext", Bots_setLearningContext, 2);
    SetMethod(ctx, botsObj, "beginLearningRound", Bots_beginLearningRound, 0);
    SetMethod(ctx, botsObj, "invalidatePlayerLearning", Bots_invalidatePlayerLearning, 1);
    SetMethod(ctx, botsObj, "setPlayerTrust", Bots_setPlayerTrust, 2);
    SetMethod(ctx, botsObj, "recordOutcome", Bots_recordOutcome, 5);
    SetMethod(ctx, botsObj, "getTacticalHint", Bots_getTacticalHint, 3);
    SetMethod(ctx, botsObj, "resetMapGraph", Bots_resetMapGraph, 0);
    SetMethod(ctx, botsObj, "getLearningStats", Bots_getLearningStats, 0);
    JS_SetModuleExport(ctx, m, "bots", botsObj);

    // state
    JSValue stateObj = JS_NewObject(ctx);
    SetMethod(ctx, stateObj, "get", State_get, 1);
    SetMethod(ctx, stateObj, "set", State_set, 2);
    SetMethod(ctx, stateObj, "del", State_del, 1);
    SetMethod(ctx, stateObj, "has", State_has, 1);
    SetMethod(ctx, stateObj, "clear", State_clear, 0);
    JS_SetModuleExport(ctx, m, "state", stateObj);

    // storage
    JSValue storageObj = JS_NewObject(ctx);
    SetMethod(ctx, storageObj, "load", Storage_load, 2);
    SetMethod(ctx, storageObj, "save", Storage_save, 3);
    SetMethod(ctx, storageObj, "remove", Storage_remove, 2);
    SetMethod(ctx, storageObj, "get", Storage_load, 2);
    SetMethod(ctx, storageObj, "set", Storage_save, 3);
    SetMethod(ctx, storageObj, "del", Storage_remove, 2);
    JS_SetModuleExport(ctx, m, "storage", storageObj);

    // perf
    JSValue perfObj = JS_NewObject(ctx);
    SetMethod(ctx, perfObj, "nowMs", Perf_nowMs, 0);
    SetMethod(ctx, perfObj, "begin", Perf_begin, 1);
    SetMethod(ctx, perfObj, "end", Perf_end, 1);
    SetMethod(ctx, perfObj, "snapshot", Perf_snapshot, 0);
    SetMethod(ctx, perfObj, "reset", Perf_reset, 0);
    SetMethod(ctx, perfObj, "report", Perf_report, 0);
    SetMethod(ctx, perfObj, "vmStats", Server_vmStats, 0);
    JS_SetModuleExport(ctx, m, "perf", perfObj);

    // vec
    JSValue vecObj = JS_NewObject(ctx);
    SetMethod(ctx, vecObj, "add", Vec_add, 2);
    SetMethod(ctx, vecObj, "sub", Vec_sub, 2);
    SetMethod(ctx, vecObj, "scale", Vec_scale, 2);
    SetMethod(ctx, vecObj, "dot", Vec_dot, 2);
    SetMethod(ctx, vecObj, "length", Vec_length, 1);
    SetMethod(ctx, vecObj, "length2D", Vec_length2D, 1);
    SetMethod(ctx, vecObj, "distance", Vec_distance, 2);
    SetMethod(ctx, vecObj, "normalize", Vec_normalize, 1);
    JS_SetModuleExport(ctx, m, "vec", vecObj);

    return 0;
}

} // namespace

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

JSModuleDef* RegisterRezeModule(JSContext* ctx, const char* moduleName) {
    JSModuleDef* m = JS_NewCModule(ctx, moduleName, InitRezeModule);
    if (!m) return nullptr;
    for (const char* name : kRezeExports) {
        if (JS_AddModuleExport(ctx, m, name) < 0) {
            return nullptr;
        }
    }
    return m;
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
        JS_SetOpaque(obj, reinterpret_cast<void*>(static_cast<intptr_t>(entId)));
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
    out.x = static_cast<float>(GetPropDouble(ctx, val, "x", 0.0));
    out.y = static_cast<float>(GetPropDouble(ctx, val, "y", 0.0));
    out.z = static_cast<float>(GetPropDouble(ctx, val, "z", 0.0));
    return true;
}

} // namespace reze::vm_internal

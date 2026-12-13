#include "js/host_internal.h"

namespace reze::events {

using namespace js_host;
using namespace js_host::dispatch;

void OnMapStart(const char* mapName) {
    if (!HasListeners(ActiveContextState(), "map_start")) return;
    JSValue arg = JS_NewString(ActiveContextState()->ctx, mapName ? mapName : "");
    DispatchRaw(ActiveContextState(), "map_start", 1, &arg);
    JS_FreeValue(ActiveContextState()->ctx, arg);
}

void OnMapEnd() {
    storage::Flush(true);
    if (HasListeners(ActiveContextState(), "map_end")) {
        DispatchRaw(ActiveContextState(), "map_end", 0, nullptr);
    }
    vm::RunIdleGC();
}

void OnFrameTick10Hz(double gameTime) {
    if (!HasListeners(ActiveContextState(), "tick_10hz")) return;
    JSValue arg = JS_NewFloat64(ActiveContextState()->ctx, gameTime);
    DispatchRaw(ActiveContextState(), "tick_10hz", 1, &arg);
    JS_FreeValue(ActiveContextState()->ctx, arg);
}

void OnFrameTick1Hz(double gameTime) {
    storage::Flush(false);
    if (!HasListeners(ActiveContextState(), "tick_1hz")) return;
    JSValue arg = JS_NewFloat64(ActiveContextState()->ctx, gameTime);
    DispatchRaw(ActiveContextState(), "tick_1hz", 1, &arg);
    JS_FreeValue(ActiveContextState()->ctx, arg);
}

void OnRoundStartPre(bool completeReset) {
    if (!HasListeners(ActiveContextState(), "round_start_pre")) return;
    JSContext* ctx = ActiveContextState()->ctx;
    JSValue ev = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, ev, "completeReset", JS_NewBool(ctx, completeReset));
    DispatchRaw(ActiveContextState(), "round_start_pre", 1, &ev);
    JS_FreeValue(ctx, ev);
}

void OnRoundStart(bool completeReset) {
    if (!HasListeners(ActiveContextState(), "round_start")) return;
    JSContext* ctx = ActiveContextState()->ctx;
    JSValue ev = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, ev, "completeReset", JS_NewBool(ctx, completeReset));
    DispatchRaw(ActiveContextState(), "round_start", 1, &ev);
    JS_FreeValue(ctx, ev);
}

HookResult OnRoundEnd(WinStatus status, int scenarioEvent, float& ioDelay) {
    storage::Flush(true);
    if (!HasListeners(ActiveContextState(), "round_end")) return HookResult::Continue;
    JSContext* ctx = ActiveContextState()->ctx;
    JSValue ev = MakeCancellableObject(ctx);
    JS_SetPropertyStr(ctx, ev, "status", JS_NewInt32(ctx, static_cast<int>(status)));
    JS_SetPropertyStr(ctx, ev, "scenarioEvent", JS_NewInt32(ctx, scenarioEvent));
    JS_SetPropertyStr(ctx, ev, "delay", JS_NewFloat64(ctx, ioDelay));
    DispatchRaw(ActiveContextState(), "round_end", 1, &ev);
    ReadFloatProp(ctx, ev, "delay", ioDelay);
    const HookResult res = ReadCancelledResult(ctx, ev);
    JS_FreeValue(ctx, ev);
    return res;
}

HookResult OnCheckWinConditions() {
    if (!HasListeners(ActiveContextState(), "check_win_conditions")) return HookResult::Continue;
    JSContext* ctx = ActiveContextState()->ctx;
    JSValue ev = MakeCancellableObject(ctx);
    DispatchRaw(ActiveContextState(), "check_win_conditions", 1, &ev);
    const HookResult res = ReadCancelledResult(ctx, ev);
    JS_FreeValue(ctx, ev);
    return res;
}

HookResult OnPlayerConnect(int playerId, const char* name, const char* ip) {
    if (!HasListeners(ActiveContextState(), "player_connect")) return HookResult::Continue;
    JSContext* ctx = ActiveContextState()->ctx;
    JSValue ev = MakeCancellableObject(ctx);
    JS_SetPropertyStr(ctx, ev, "playerId", JS_NewInt32(ctx, playerId));
    JS_SetPropertyStr(ctx, ev, "name", JS_NewString(ctx, name ? name : ""));
    JS_SetPropertyStr(ctx, ev, "ip", JS_NewString(ctx, ip ? ip : ""));
    DispatchRaw(ActiveContextState(), "player_connect", 1, &ev);
    const HookResult res = ReadCancelledResult(ctx, ev);
    JS_FreeValue(ctx, ev);
    return res;
}

void OnPlayerPutInServer(int playerId) {
    if (!HasListeners(ActiveContextState(), "player_putinserver")) return;
    JSContext* ctx = ActiveContextState()->ctx;
    JSValue p = vm_internal::WrapPlayer(ctx, playerId);
    DispatchRaw(ActiveContextState(), "player_putinserver", 1, &p);
    JS_FreeValue(ctx, p);
}

void OnPlayerDisconnect(int playerId, const char* reason) {
    if (!HasListeners(ActiveContextState(), "player_disconnect")) return;
    JSContext* ctx = ActiveContextState()->ctx;
    JSValue ev = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, ev, "playerId", JS_NewInt32(ctx, playerId));
    JS_SetPropertyStr(ctx, ev, "reason", JS_NewString(ctx, reason ? reason : ""));
    DispatchRaw(ActiveContextState(), "player_disconnect", 1, &ev);
    JS_FreeValue(ctx, ev);
}

void OnPlayerSpawn(int playerId) {
    if (!HasListeners(ActiveContextState(), "player_spawn")) return;
    JSContext* ctx = ActiveContextState()->ctx;
    JSValue p = vm_internal::WrapPlayer(ctx, playerId);
    DispatchRaw(ActiveContextState(), "player_spawn", 1, &p);
    JS_FreeValue(ctx, p);
}

void OnPlayerKilled(int victim, int attacker, int inflictor, int gibMode, bool headshot) {
    if (!HasListeners(ActiveContextState(), "player_killed")) return;
    JSContext* ctx = ActiveContextState()->ctx;
    JSValue ev = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, ev, "victim", vm_internal::WrapPlayer(ctx, victim));
    JS_SetPropertyStr(ctx, ev, "attacker",
                      (attacker >= 1 && attacker <= kMaxPlayers) ? vm_internal::WrapPlayer(ctx, attacker) : JS_NULL);
    JS_SetPropertyStr(ctx, ev, "inflictor", JS_NewInt32(ctx, inflictor));
    JS_SetPropertyStr(ctx, ev, "gibMode", JS_NewInt32(ctx, gibMode));
    JS_SetPropertyStr(ctx, ev, "headshot", JS_NewBool(ctx, headshot));
    DispatchRaw(ActiveContextState(), "player_killed", 1, &ev);
    JS_FreeValue(ctx, ev);
}

HookResult OnPlayerCanRespawn(int playerId, bool& outCanRespawn) {
    if (!HasListeners(ActiveContextState(), "player_can_respawn")) return HookResult::Continue;
    JSContext* ctx = ActiveContextState()->ctx;
    JSValue ev = MakeCancellableObject(ctx);
    JS_SetPropertyStr(ctx, ev, "player", vm_internal::WrapPlayer(ctx, playerId));
    JS_SetPropertyStr(ctx, ev, "canRespawn", JS_NewBool(ctx, outCanRespawn));
    DispatchRaw(ActiveContextState(), "player_can_respawn", 1, &ev);
    ReadBoolProp(ctx, ev, "canRespawn", outCanRespawn);
    const HookResult res = ReadCancelledResult(ctx, ev);
    JS_FreeValue(ctx, ev);
    return res;
}

HookResult OnPlayerResetMaxSpeed(int playerId, float& ioMaxSpeed) {
    if (!HasListeners(ActiveContextState(), "player_reset_maxspeed")) return HookResult::Continue;
    JSContext* ctx = ActiveContextState()->ctx;
    JSValue ev = MakeCancellableObject(ctx);
    JS_SetPropertyStr(ctx, ev, "player", vm_internal::WrapPlayer(ctx, playerId));
    JS_SetPropertyStr(ctx, ev, "maxSpeed", JS_NewFloat64(ctx, ioMaxSpeed));
    DispatchRaw(ActiveContextState(), "player_reset_maxspeed", 1, &ev);
    ReadFloatProp(ctx, ev, "maxSpeed", ioMaxSpeed);
    const HookResult res = ReadCancelledResult(ctx, ev);
    JS_FreeValue(ctx, ev);
    return res;
}

HookResult OnPlayerTraceAttack(int victim, int attacker, float& ioDamage, Vec3& ioDir, int hitgroup, int damageBits) {
    if (!HasListeners(ActiveContextState(), "player_trace_attack")) return HookResult::Continue;
    JSContext* ctx = ActiveContextState()->ctx;
    JSValue ev = MakeCancellableObject(ctx);
    JS_SetPropertyStr(ctx, ev, "victim", vm_internal::WrapPlayer(ctx, victim));
    JS_SetPropertyStr(ctx, ev, "attacker",
                      (attacker >= 1 && attacker <= kMaxPlayers) ? vm_internal::WrapPlayer(ctx, attacker) : JS_NULL);
    JS_SetPropertyStr(ctx, ev, "damage", JS_NewFloat64(ctx, ioDamage));
    JS_SetPropertyStr(ctx, ev, "dir", vm_internal::MakeVec3Object(ctx, ioDir));
    JS_SetPropertyStr(ctx, ev, "hitgroup", JS_NewInt32(ctx, hitgroup));
    JS_SetPropertyStr(ctx, ev, "damageBits", JS_NewInt32(ctx, damageBits));
    DispatchRaw(ActiveContextState(), "player_trace_attack", 1, &ev);
    ReadFloatProp(ctx, ev, "damage", ioDamage);
    JSValue dirVal = JS_GetPropertyStr(ctx, ev, "dir");
    vm_internal::ReadVec3Object(ctx, dirVal, ioDir);
    JS_FreeValue(ctx, dirVal);
    const HookResult res = ReadCancelledResult(ctx, ev);
    JS_FreeValue(ctx, ev);
    return res;
}

HookResult OnPlayerTakeDamage(int victim, int inflictor, int attacker, float& ioDamage, int damageBits, int hitgroup) {
    if (!HasListeners(ActiveContextState(), "player_take_damage")) return HookResult::Continue;
    JSContext* ctx = ActiveContextState()->ctx;
    JSValue ev = MakeCancellableObject(ctx);
    JS_SetPropertyStr(ctx, ev, "victim", vm_internal::WrapPlayer(ctx, victim));
    JS_SetPropertyStr(ctx, ev, "inflictor", JS_NewInt32(ctx, inflictor));
    JS_SetPropertyStr(ctx, ev, "attacker",
                      (attacker >= 1 && attacker <= kMaxPlayers) ? vm_internal::WrapPlayer(ctx, attacker) : JS_NULL);
    JS_SetPropertyStr(ctx, ev, "damage", JS_NewFloat64(ctx, ioDamage));
    JS_SetPropertyStr(ctx, ev, "damageBits", JS_NewInt32(ctx, damageBits));
    JS_SetPropertyStr(ctx, ev, "hitgroup", JS_NewInt32(ctx, hitgroup));
    DispatchRaw(ActiveContextState(), "player_take_damage", 1, &ev);
    ReadFloatProp(ctx, ev, "damage", ioDamage);
    const HookResult res = ReadCancelledResult(ctx, ev);
    JS_FreeValue(ctx, ev);
    return res;
}

HookResult OnPlayerTakeDamageImpulse(int victim, int attacker, float& ioKnockbackForce, float& ioVelModifier) {
    if (!HasListeners(ActiveContextState(), "player_take_damage_impulse")) return HookResult::Continue;
    JSContext* ctx = ActiveContextState()->ctx;
    JSValue ev = MakeCancellableObject(ctx);
    JS_SetPropertyStr(ctx, ev, "victim", vm_internal::WrapPlayer(ctx, victim));
    JS_SetPropertyStr(ctx, ev, "attacker",
                      (attacker >= 1 && attacker <= kMaxPlayers) ? vm_internal::WrapPlayer(ctx, attacker) : JS_NULL);
    JS_SetPropertyStr(ctx, ev, "knockbackForce", JS_NewFloat64(ctx, ioKnockbackForce));
    JS_SetPropertyStr(ctx, ev, "velModifier", JS_NewFloat64(ctx, ioVelModifier));
    DispatchRaw(ActiveContextState(), "player_take_damage_impulse", 1, &ev);
    ReadFloatProp(ctx, ev, "knockbackForce", ioKnockbackForce);
    ReadFloatProp(ctx, ev, "velModifier", ioVelModifier);
    const HookResult res = ReadCancelledResult(ctx, ev);
    JS_FreeValue(ctx, ev);
    return res;
}

HookResult OnPlayerJumpPre(int playerId, Vec3& ioVelocity, int flags, int oldButtons) {
    if (!HasListeners(ActiveContextState(), "player_jump_pre")) return HookResult::Continue;
    JSContext* ctx = ActiveContextState()->ctx;
    JSValue ev = MakeCancellableObject(ctx);
    JS_SetPropertyStr(ctx, ev, "player", vm_internal::WrapPlayer(ctx, playerId));
    JS_SetPropertyStr(ctx, ev, "velocity", vm_internal::MakeVec3Object(ctx, ioVelocity));
    JS_SetPropertyStr(ctx, ev, "flags", JS_NewInt32(ctx, flags));
    JS_SetPropertyStr(ctx, ev, "oldButtons", JS_NewInt32(ctx, oldButtons));
    DispatchRaw(ActiveContextState(), "player_jump_pre", 1, &ev);
    JSValue velVal = JS_GetPropertyStr(ctx, ev, "velocity");
    vm_internal::ReadVec3Object(ctx, velVal, ioVelocity);
    JS_FreeValue(ctx, velVal);
    const HookResult res = ReadCancelledResult(ctx, ev);
    JS_FreeValue(ctx, ev);
    return res;
}

void OnPlayerJumpPost(int playerId, const Vec3& velocity, int flags) {
    if (!HasListeners(ActiveContextState(), "player_jump_post")) return;
    JSContext* ctx = ActiveContextState()->ctx;
    JSValue ev = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, ev, "player", vm_internal::WrapPlayer(ctx, playerId));
    JS_SetPropertyStr(ctx, ev, "velocity", vm_internal::MakeVec3Object(ctx, velocity));
    JS_SetPropertyStr(ctx, ev, "flags", JS_NewInt32(ctx, flags));
    DispatchRaw(ActiveContextState(), "player_jump_post", 1, &ev);
    JS_FreeValue(ctx, ev);
}

HookResult OnWeaponDeploy(int playerId, int weaponEnt, int weaponId,
                          std::string& ioViewModel, std::string& ioWeaponModel,
                          int& ioViewBody, int& ioSkin) {
    if (!HasListeners(ActiveContextState(), "weapon_deploy")) return HookResult::Continue;
    JSContext* ctx = ActiveContextState()->ctx;
    JSValue ev = MakeCancellableObject(ctx);
    JS_SetPropertyStr(ctx, ev, "player", vm_internal::WrapPlayer(ctx, playerId));
    JS_SetPropertyStr(ctx, ev, "weaponEnt", JS_NewInt32(ctx, weaponEnt));
    JS_SetPropertyStr(ctx, ev, "weaponId", JS_NewInt32(ctx, weaponId));
    JS_SetPropertyStr(ctx, ev, "viewModel", JS_NewString(ctx, ioViewModel.c_str()));
    JS_SetPropertyStr(ctx, ev, "weaponModel", JS_NewString(ctx, ioWeaponModel.c_str()));
    JS_SetPropertyStr(ctx, ev, "viewBody", JS_NewInt32(ctx, ioViewBody));
    JS_SetPropertyStr(ctx, ev, "skin", JS_NewInt32(ctx, ioSkin));
    DispatchRaw(ActiveContextState(), "weapon_deploy", 1, &ev);
    ReadStringProp(ctx, ev, "viewModel", ioViewModel);
    ReadStringProp(ctx, ev, "weaponModel", ioWeaponModel);
    ReadIntProp(ctx, ev, "viewBody", ioViewBody);
    ReadIntProp(ctx, ev, "skin", ioSkin);
    const HookResult res = ReadCancelledResult(ctx, ev);
    JS_FreeValue(ctx, ev);
    return res;
}

void OnWeaponReload(int playerId, int weaponEnt, int weaponId) {
    if (!HasListeners(ActiveContextState(), "weapon_reload")) return;
    JSContext* ctx = ActiveContextState()->ctx;
    JSValue ev = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, ev, "player", vm_internal::WrapPlayer(ctx, playerId));
    JS_SetPropertyStr(ctx, ev, "weaponEnt", JS_NewInt32(ctx, weaponEnt));
    JS_SetPropertyStr(ctx, ev, "weaponId", JS_NewInt32(ctx, weaponId));
    DispatchRaw(ActiveContextState(), "weapon_reload", 1, &ev);
    JS_FreeValue(ctx, ev);
}

bool HasWeaponAltFireListeners() {
    return HasListeners(ActiveContextState(), "weapon_alt_fire");
}

HookResult OnWeaponAltFire(int playerId, int weaponEnt, int weaponId) {
    if (!HasListeners(ActiveContextState(), "weapon_alt_fire")) return HookResult::Continue;
    JSContext* ctx = ActiveContextState()->ctx;
    JSValue ev = MakeCancellableObject(ctx);
    JS_SetPropertyStr(ctx, ev, "player", vm_internal::WrapPlayer(ctx, playerId));
    JS_SetPropertyStr(ctx, ev, "weaponEnt", JS_NewInt32(ctx, weaponEnt));
    JS_SetPropertyStr(ctx, ev, "weaponId", JS_NewInt32(ctx, weaponId));
    DispatchRaw(ActiveContextState(), "weapon_alt_fire", 1, &ev);
    const HookResult res = ReadCancelledResult(ctx, ev);
    JS_FreeValue(ctx, ev);
    return res;
}

HookResult OnGrenadeThrow(int playerId, int grenadeEnt, GrenadeSlot slot, float& ioFuseTime) {
    if (!HasListeners(ActiveContextState(), "grenade_throw")) return HookResult::Continue;
    JSContext* ctx = ActiveContextState()->ctx;
    JSValue ev = MakeCancellableObject(ctx);
    JS_SetPropertyStr(ctx, ev, "player", vm_internal::WrapPlayer(ctx, playerId));
    JS_SetPropertyStr(ctx, ev, "grenadeEnt", JS_NewInt32(ctx, grenadeEnt));
    JS_SetPropertyStr(ctx, ev, "slot", JS_NewInt32(ctx, static_cast<int>(slot)));
    JS_SetPropertyStr(ctx, ev, "fuseTime", JS_NewFloat64(ctx, ioFuseTime));
    DispatchRaw(ActiveContextState(), "grenade_throw", 1, &ev);
    ReadFloatProp(ctx, ev, "fuseTime", ioFuseTime);
    const HookResult res = ReadCancelledResult(ctx, ev);
    JS_FreeValue(ctx, ev);
    return res;
}

HookResult OnGrenadeExplode(int ownerId, int grenadeEnt, GrenadeSlot slot, const Vec3& origin) {
    if (!HasListeners(ActiveContextState(), "grenade_explode")) return HookResult::Continue;
    JSContext* ctx = ActiveContextState()->ctx;
    JSValue ev = MakeCancellableObject(ctx);
    JS_SetPropertyStr(ctx, ev, "owner",
                      (ownerId >= 1 && ownerId <= kMaxPlayers) ? vm_internal::WrapPlayer(ctx, ownerId) : JS_NULL);
    JS_SetPropertyStr(ctx, ev, "grenadeEnt", JS_NewInt32(ctx, grenadeEnt));
    JS_SetPropertyStr(ctx, ev, "slot", JS_NewInt32(ctx, static_cast<int>(slot)));
    JS_SetPropertyStr(ctx, ev, "origin", vm_internal::MakeVec3Object(ctx, origin));
    DispatchRaw(ActiveContextState(), "grenade_explode", 1, &ev);
    const HookResult res = ReadCancelledResult(ctx, ev);
    JS_FreeValue(ctx, ev);
    return res;
}

HookResult OnClientCommand(int playerId, const char* cmd, const char* args) {
    if (!HasListeners(ActiveContextState(), "client_command")) return HookResult::Continue;
    JSContext* ctx = ActiveContextState()->ctx;
    JSValue ev = MakeCancellableObject(ctx);
    JS_SetPropertyStr(ctx, ev, "player", vm_internal::WrapPlayer(ctx, playerId));
    JS_SetPropertyStr(ctx, ev, "command", JS_NewString(ctx, cmd ? cmd : ""));
    JS_SetPropertyStr(ctx, ev, "args", JS_NewString(ctx, args ? args : ""));
    DispatchRaw(ActiveContextState(), "client_command", 1, &ev);
    const HookResult res = ReadCancelledResult(ctx, ev);
    JS_FreeValue(ctx, ev);
    return res;
}

HookResult OnShowVguiMenu(int playerId, int menuId) {
    if (!HasListeners(ActiveContextState(), "show_vgui_menu")) return HookResult::Continue;
    JSContext* ctx = ActiveContextState()->ctx;
    JSValue ev = MakeCancellableObject(ctx);
    JS_SetPropertyStr(ctx, ev, "player", vm_internal::WrapPlayer(ctx, playerId));
    JS_SetPropertyStr(ctx, ev, "menuId", JS_NewInt32(ctx, menuId));
    DispatchRaw(ActiveContextState(), "show_vgui_menu", 1, &ev);
    const HookResult res = ReadCancelledResult(ctx, ev);
    JS_FreeValue(ctx, ev);
    return res;
}

HookResult OnChooseTeam(int playerId, int& ioSlot) {
    if (!HasListeners(ActiveContextState(), "choose_team")) return HookResult::Continue;
    JSContext* ctx = ActiveContextState()->ctx;
    JSValue ev = MakeCancellableObject(ctx);
    JS_SetPropertyStr(ctx, ev, "player", vm_internal::WrapPlayer(ctx, playerId));
    JS_SetPropertyStr(ctx, ev, "slot", JS_NewInt32(ctx, ioSlot));
    DispatchRaw(ActiveContextState(), "choose_team", 1, &ev);
    ReadIntProp(ctx, ev, "slot", ioSlot);
    const HookResult res = ReadCancelledResult(ctx, ev);
    JS_FreeValue(ctx, ev);
    return res;
}

HookResult OnHasRestrictItem(int playerId, int itemId, int restType, bool& outRestricted) {
    if (!HasListeners(ActiveContextState(), "has_restrict_item")) return HookResult::Continue;
    JSContext* ctx = ActiveContextState()->ctx;
    JSValue ev = MakeCancellableObject(ctx);
    JS_SetPropertyStr(ctx, ev, "player", vm_internal::WrapPlayer(ctx, playerId));
    JS_SetPropertyStr(ctx, ev, "itemId", JS_NewInt32(ctx, itemId));
    JS_SetPropertyStr(ctx, ev, "restType", JS_NewInt32(ctx, restType));
    JS_SetPropertyStr(ctx, ev, "restricted", JS_NewBool(ctx, outRestricted));
    DispatchRaw(ActiveContextState(), "has_restrict_item", 1, &ev);
    ReadBoolProp(ctx, ev, "restricted", outRestricted);
    const HookResult res = ReadCancelledResult(ctx, ev);
    JS_FreeValue(ctx, ev);
    return res;
}

HookResult OnCanHavePlayerItem(int playerId, int itemId, bool& outCanHave) {
    if (!HasListeners(ActiveContextState(), "can_have_player_item")) return HookResult::Continue;
    JSContext* ctx = ActiveContextState()->ctx;
    JSValue ev = MakeCancellableObject(ctx);
    JS_SetPropertyStr(ctx, ev, "player", vm_internal::WrapPlayer(ctx, playerId));
    JS_SetPropertyStr(ctx, ev, "itemId", JS_NewInt32(ctx, itemId));
    JS_SetPropertyStr(ctx, ev, "canHave", JS_NewBool(ctx, outCanHave));
    DispatchRaw(ActiveContextState(), "can_have_player_item", 1, &ev);
    ReadBoolProp(ctx, ev, "canHave", outCanHave);
    const HookResult res = ReadCancelledResult(ctx, ev);
    JS_FreeValue(ctx, ev);
    return res;
}

HookResult OnPlayerBlind(int playerId, float untilTime, float holdTime, float fadeTime, int alpha) {
    if (!HasListeners(ActiveContextState(), "player_blind")) return HookResult::Continue;
    JSContext* ctx = ActiveContextState()->ctx;
    JSValue ev = MakeCancellableObject(ctx);
    JS_SetPropertyStr(ctx, ev, "player", vm_internal::WrapPlayer(ctx, playerId));
    JS_SetPropertyStr(ctx, ev, "untilTime", JS_NewFloat64(ctx, untilTime));
    JS_SetPropertyStr(ctx, ev, "holdTime", JS_NewFloat64(ctx, holdTime));
    JS_SetPropertyStr(ctx, ev, "fadeTime", JS_NewFloat64(ctx, fadeTime));
    JS_SetPropertyStr(ctx, ev, "alpha", JS_NewInt32(ctx, alpha));
    DispatchRaw(ActiveContextState(), "player_blind", 1, &ev);
    const HookResult res = ReadCancelledResult(ctx, ev);
    JS_FreeValue(ctx, ev);
    return res;
}

void OnMenuResponse(int playerId, int menuId, int itemIndex, const char* itemId) {
    if (!ActiveContextState() || !ActiveContextState()->ctx) return;
    JSContext* ctx = ActiveContextState()->ctx;

    // 1. Fire per-menu onSelect callback if registered
    auto cbIt = ActiveContextState()->menuCallbacks.find(menuId);
    if (cbIt != ActiveContextState()->menuCallbacks.end()) {
        JSValue fn = cbIt->second;
        ActiveContextState()->menuCallbacks.erase(cbIt);

        JSValue args[2] = {
            JS_NewInt32(ctx, itemIndex),
            JS_NewString(ctx, itemId ? itemId : "")
        };
        {
            JsDispatchGuard dispatchGuard;
            WatchdogGuard wd(kCallbackWatchdogSec);
            JSValue ret = JS_Call(ctx, fn, JS_UNDEFINED, 2, args);
            if (JS_IsException(ret)) {
                ReportException(ctx, "menu_onSelect");
            }
            JS_FreeValue(ctx, ret);
            if (!wd.Tripped()) {
                DrainPendingJobs(ctx);
            }
        }
        JS_FreeValue(ctx, args[0]);
        JS_FreeValue(ctx, args[1]);
        JS_FreeValue(ctx, fn);
    }

    // 2. Fire global menu_response listeners
    if (HasListeners(ActiveContextState(), "menu_response")) {
        JSValue ev = JS_NewObject(ctx);
        JS_SetPropertyStr(ctx, ev, "player", vm_internal::WrapPlayer(ctx, playerId));
        JS_SetPropertyStr(ctx, ev, "menuId", JS_NewInt32(ctx, menuId));
        JS_SetPropertyStr(ctx, ev, "itemIndex", JS_NewInt32(ctx, itemIndex));
        JS_SetPropertyStr(ctx, ev, "itemId", JS_NewString(ctx, itemId ? itemId : ""));
        DispatchRaw(ActiveContextState(), "menu_response", 1, &ev);
        JS_FreeValue(ctx, ev);
    }
}

void OnMenuClosed(int playerId, int menuId) {
    (void)playerId;
    if (!ActiveContextState() || !ActiveContextState()->ctx || menuId <= 0) return;
    auto cbIt = ActiveContextState()->menuCallbacks.find(menuId);
    if (cbIt != ActiveContextState()->menuCallbacks.end()) {
        JS_FreeValue(ActiveContextState()->ctx, cbIt->second);
        ActiveContextState()->menuCallbacks.erase(cbIt);
    }
}

bool OnServerCommand(const char* cmd, const std::vector<std::string>& args) {
    if (!cmd || !ActiveContextState() || !ActiveContextState()->ctx) return false;
    const std::string lower = ToLowerStr(cmd);

    auto it = ActiveContextState()->serverCommands.find(lower);
    if (it == ActiveContextState()->serverCommands.end()) {
        return false;
    }

    JSContext* ctx = ActiveContextState()->ctx;
    JSValue fn = JS_DupValue(ctx, it->second);
    JSValue jsArgs = JS_NewArray(ctx);
    for (size_t i = 0; i < args.size(); ++i) {
        JS_SetPropertyUint32(ctx, jsArgs, static_cast<uint32_t>(i), JS_NewString(ctx, args[i].c_str()));
    }

    {
        JsDispatchGuard dispatchGuard;
        const bool isSelftestCmd = (lower == "reze_standalone_selftest" || lower == "reze_native_selftest");
        const double cmdWatchdogSec =
            isSelftestCmd ? kSelftestWatchdogSec : (kCallbackWatchdogSec * 4.0);
        WatchdogGuard wd(cmdWatchdogSec);
        JSValue ret = JS_Call(ctx, fn, JS_UNDEFINED, 1, &jsArgs);
        if (JS_IsException(ret)) {
            ReportException(ctx, cmd);
        }
        JS_FreeValue(ctx, ret);
        if (!wd.Tripped()) {
            DrainPendingJobs(ctx);
        }
    }

    JS_FreeValue(ctx, jsArgs);
    JS_FreeValue(ctx, fn);
    return true;
}

HookResult OnEntityUse(int ent, int caller, int activator, int useType, float value) {
    if (!HasListeners(ActiveContextState(), "entity_use")) return HookResult::Continue;
    JSContext* ctx = ActiveContextState()->ctx;
    JSValue ev = MakeCancellableObject(ctx);
    JS_SetPropertyStr(ctx, ev, "entity", vm_internal::WrapEntity(ctx, ent));
    JS_SetPropertyStr(ctx, ev, "caller", JS_NewInt32(ctx, caller));
    JS_SetPropertyStr(ctx, ev, "activator", JS_NewInt32(ctx, activator));
    JS_SetPropertyStr(ctx, ev, "useType", JS_NewInt32(ctx, useType));
    JS_SetPropertyStr(ctx, ev, "value", JS_NewFloat64(ctx, value));
    DispatchRaw(ActiveContextState(), "entity_use", 1, &ev);
    const HookResult res = ReadCancelledResult(ctx, ev);
    JS_FreeValue(ctx, ev);
    return res;
}

HookResult OnEntityTouch(int ent, int other) {
    if (!HasListeners(ActiveContextState(), "entity_touch")) return HookResult::Continue;
    JSContext* ctx = ActiveContextState()->ctx;
    JSValue ev = MakeCancellableObject(ctx);
    JS_SetPropertyStr(ctx, ev, "entity", vm_internal::WrapEntity(ctx, ent));
    JS_SetPropertyStr(ctx, ev, "other", JS_NewInt32(ctx, other));
    DispatchRaw(ActiveContextState(), "entity_touch", 1, &ev);
    const HookResult res = ReadCancelledResult(ctx, ev);
    JS_FreeValue(ctx, ev);
    return res;
}

HookResult OnEntityBreakableDamage(int ent, int inflictor, int attacker, float& ioDamage, int damageBits) {
    if (!HasListeners(ActiveContextState(), "entity_breakable_damage")) return HookResult::Continue;
    JSContext* ctx = ActiveContextState()->ctx;
    JSValue ev = MakeCancellableObject(ctx);
    JS_SetPropertyStr(ctx, ev, "entity", vm_internal::WrapEntity(ctx, ent));
    JS_SetPropertyStr(ctx, ev, "inflictor", JS_NewInt32(ctx, inflictor));
    JS_SetPropertyStr(ctx, ev, "attacker",
                      (attacker >= 1 && attacker <= kMaxPlayers) ? vm_internal::WrapPlayer(ctx, attacker) : JS_NULL);
    JS_SetPropertyStr(ctx, ev, "damage", JS_NewFloat64(ctx, ioDamage));
    JS_SetPropertyStr(ctx, ev, "damageBits", JS_NewInt32(ctx, damageBits));
    DispatchRaw(ActiveContextState(), "entity_breakable_damage", 1, &ev);
    ReadFloatProp(ctx, ev, "damage", ioDamage);
    const HookResult res = ReadCancelledResult(ctx, ev);
    JS_FreeValue(ctx, ev);
    return res;
}

HookResult OnBossDamage(int ent, int inflictor, int attacker, float& ioDamage, int damageBits) {
    if (!HasListeners(ActiveContextState(), "boss_damage")) return HookResult::Continue;
    JSContext* ctx = ActiveContextState()->ctx;
    JSValue ev = MakeCancellableObject(ctx);
    JS_SetPropertyStr(ctx, ev, "entity", vm_internal::WrapEntity(ctx, ent));
    JS_SetPropertyStr(ctx, ev, "inflictor", JS_NewInt32(ctx, inflictor));
    JS_SetPropertyStr(ctx, ev, "attacker",
                      (attacker >= 1 && attacker <= kMaxPlayers) ? vm_internal::WrapPlayer(ctx, attacker) : JS_NULL);
    JS_SetPropertyStr(ctx, ev, "damage", JS_NewFloat64(ctx, ioDamage));
    JS_SetPropertyStr(ctx, ev, "damageBits", JS_NewInt32(ctx, damageBits));
    DispatchRaw(ActiveContextState(), "boss_damage", 1, &ev);
    ReadFloatProp(ctx, ev, "damage", ioDamage);
    const HookResult res = ReadCancelledResult(ctx, ev);
    JS_FreeValue(ctx, ev);
    return res;
}

void OnEntityBreakableKilled(int ent, int attacker) {
    if (!HasListeners(ActiveContextState(), "entity_breakable_killed")) return;
    JSContext* ctx = ActiveContextState()->ctx;
    JSValue ev = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, ev, "entity", vm_internal::WrapEntity(ctx, ent));
    JS_SetPropertyStr(ctx, ev, "attacker",
                      (attacker >= 1 && attacker <= kMaxPlayers) ? vm_internal::WrapPlayer(ctx, attacker) : JS_NULL);
    DispatchRaw(ActiveContextState(), "entity_breakable_killed", 1, &ev);
    JS_FreeValue(ctx, ev);
}

void OnGameText(int ent, int activator, const char* targetname, const char* message, float holdTime) {
    if (!HasListeners(ActiveContextState(), "game_text")) return;
    JSContext* ctx = ActiveContextState()->ctx;
    JSValue ev = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, ev, "entity", vm_internal::WrapEntity(ctx, ent));
    JS_SetPropertyStr(ctx, ev, "activator", JS_NewInt32(ctx, activator));
    JS_SetPropertyStr(ctx, ev, "targetname", JS_NewString(ctx, targetname ? targetname : ""));
    JS_SetPropertyStr(ctx, ev, "message", JS_NewString(ctx, message ? message : ""));
    JS_SetPropertyStr(ctx, ev, "holdTime", JS_NewFloat64(ctx, holdTime));
    DispatchRaw(ActiveContextState(), "game_text", 1, &ev);
    JS_FreeValue(ctx, ev);
}

void OnLaserHit(int laserId, const char* tag, int playerId, const Vec3& hitPos, const Vec3& velocity, bool ducking) {
    if (!HasListeners(ActiveContextState(), "laser_hit")) return;
    JSContext* ctx = ActiveContextState()->ctx;
    JSValue ev = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, ev, "laserId", JS_NewInt32(ctx, laserId));
    JS_SetPropertyStr(ctx, ev, "tag", JS_NewString(ctx, tag ? tag : ""));
    JS_SetPropertyStr(ctx, ev, "player", vm_internal::WrapPlayer(ctx, playerId));
    JS_SetPropertyStr(ctx, ev, "hitPos", vm_internal::MakeVec3Object(ctx, hitPos));
    JS_SetPropertyStr(ctx, ev, "velocity", vm_internal::MakeVec3Object(ctx, velocity));
    JS_SetPropertyStr(ctx, ev, "ducking", JS_NewBool(ctx, ducking));
    DispatchRaw(ActiveContextState(), "laser_hit", 1, &ev);
    JS_FreeValue(ctx, ev);
}

void OnNextClientReady(int playerId, const char* version, bool verified, const char* platform, const char* hwid) {
    if (!HasListeners(ActiveContextState(), "nextclient_ready")) return;
    JSContext* ctx = ActiveContextState()->ctx;
    JSValue ev = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, ev, "player", vm_internal::WrapPlayer(ctx, playerId));
    JS_SetPropertyStr(ctx, ev, "version", JS_NewString(ctx, version ? version : ""));
    JS_SetPropertyStr(ctx, ev, "verified", JS_NewBool(ctx, verified));
    JS_SetPropertyStr(ctx, ev, "platform", JS_NewString(ctx, platform ? platform : ""));
    JS_SetPropertyStr(ctx, ev, "hwid", JS_NewString(ctx, hwid ? hwid : ""));
    DispatchRaw(ActiveContextState(), "nextclient_ready", 1, &ev);
    JS_FreeValue(ctx, ev);
}

void OnNextClientHwid(int playerId, const char* hwid) {
    if (!HasListeners(ActiveContextState(), "nextclient_hwid")) return;
    JSContext* ctx = ActiveContextState()->ctx;
    JSValue ev = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, ev, "player", vm_internal::WrapPlayer(ctx, playerId));
    JS_SetPropertyStr(ctx, ev, "hwid", JS_NewString(ctx, hwid ? hwid : ""));
    DispatchRaw(ActiveContextState(), "nextclient_hwid", 1, &ev);
    JS_FreeValue(ctx, ev);
}

} // namespace reze::events

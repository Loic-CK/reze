#include "js/host_internal.h"

namespace reze::events {

using namespace js_host;
using namespace js_host::dispatch;

namespace {
struct ActiveListeners {
    VmContextState* state = nullptr;
    const std::vector<EventListener>* listeners = nullptr;
};
inline ActiveListeners LookupActive(const char* eventName) {
    VmContextState* state = ActiveContextState();
    return {state, FindListeners(state, eventName)};
}
} // namespace

void OnMapStart(const char* mapName) {
    const auto [state, listeners] = LookupActive("map_start");
    if (!listeners) return;
    JSValue arg = JS_NewString(state->ctx, mapName ? mapName : "");
    DispatchResolved(state, "map_start", *listeners, 1, &arg);
    JS_FreeValue(state->ctx, arg);
}

void OnMapEnd() {
    storage::Flush(true);
    if (const auto [state, listeners] = LookupActive("map_end"); listeners) {
        DispatchResolved(state, "map_end", *listeners, 0, nullptr);
    }
    vm_internal::DrainFileWriter();
    vm::RunIdleGC();
}

void OnFrameTick10Hz(double gameTime) {
    const auto [state, listeners] = LookupActive("tick_10hz");
    if (!listeners) return;
    JSValue arg = JS_NewFloat64(state->ctx, gameTime);
    DispatchResolved(state, "tick_10hz", *listeners, 1, &arg);
    JS_FreeValue(state->ctx, arg);
}

void OnFrameTick1Hz(double gameTime) {
    storage::Flush(false);
    vm_internal::ReapFileWriterStatus();
    const auto [state, listeners] = LookupActive("tick_1hz");
    if (!listeners) return;
    JSValue arg = JS_NewFloat64(state->ctx, gameTime);
    DispatchResolved(state, "tick_1hz", *listeners, 1, &arg);
    JS_FreeValue(state->ctx, arg);
}

void OnRoundStartPre(bool completeReset) {
    const auto [state, listeners] = LookupActive("round_start_pre");
    if (!listeners) return;
    JSContext* ctx = state->ctx;
    JSValue ev = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, ev, "completeReset", JS_NewBool(ctx, completeReset));
    DispatchResolved(state, "round_start_pre", *listeners, 1, &ev);
    JS_FreeValue(ctx, ev);
}

void OnRoundStart(bool completeReset) {
    const auto [state, listeners] = LookupActive("round_start");
    if (!listeners) return;
    JSContext* ctx = state->ctx;
    JSValue ev = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, ev, "completeReset", JS_NewBool(ctx, completeReset));
    DispatchResolved(state, "round_start", *listeners, 1, &ev);
    JS_FreeValue(ctx, ev);
}

HookResult OnRoundEnd(WinStatus status, int scenarioEvent, float& ioDelay) {
    storage::Flush(true);
    const auto [state, listeners] = LookupActive("round_end");
    if (!listeners) return HookResult::Continue;
    JSContext* ctx = state->ctx;
    JSValue ev = MakeCancellableObject(ctx);
    JS_SetPropertyStr(ctx, ev, "status", JS_NewInt32(ctx, static_cast<int>(status)));
    JS_SetPropertyStr(ctx, ev, "scenarioEvent", JS_NewInt32(ctx, scenarioEvent));
    JS_SetPropertyStr(ctx, ev, "delay", JS_NewFloat64(ctx, ioDelay));
    DispatchResolved(state, "round_end", *listeners, 1, &ev);
    ReadFloatProp(ctx, ev, "delay", ioDelay);
    const HookResult res = ReadCancelledResult(ctx, ev);
    JS_FreeValue(ctx, ev);
    return res;
}

HookResult OnCheckWinConditions() {
    const auto [state, listeners] = LookupActive("check_win_conditions");
    if (!listeners) return HookResult::Continue;
    JSContext* ctx = state->ctx;
    JSValue ev = MakeCancellableObject(ctx);
    DispatchResolved(state, "check_win_conditions", *listeners, 1, &ev);
    const HookResult res = ReadCancelledResult(ctx, ev);
    JS_FreeValue(ctx, ev);
    return res;
}

HookResult OnPlayerConnect(int playerId, const char* name, const char* ip) {
    const auto [state, listeners] = LookupActive("player_connect");
    if (!listeners) return HookResult::Continue;
    JSContext* ctx = state->ctx;
    JSValue ev = MakeCancellableObject(ctx);
    JS_SetPropertyStr(ctx, ev, "playerId", JS_NewInt32(ctx, playerId));
    JS_SetPropertyStr(ctx, ev, "name", JS_NewString(ctx, name ? name : ""));
    JS_SetPropertyStr(ctx, ev, "ip", JS_NewString(ctx, ip ? ip : ""));
    DispatchResolved(state, "player_connect", *listeners, 1, &ev);
    const HookResult res = ReadCancelledResult(ctx, ev);
    JS_FreeValue(ctx, ev);
    return res;
}

void OnPlayerPutInServer(int playerId) {
    const auto [state, listeners] = LookupActive("player_putinserver");
    if (!listeners) return;
    JSContext* ctx = state->ctx;
    JSValue p = vm_internal::WrapPlayer(ctx, playerId);
    DispatchResolved(state, "player_putinserver", *listeners, 1, &p);
    JS_FreeValue(ctx, p);
}

void OnPlayerDisconnect(int playerId, const char* reason) {
    const auto [state, listeners] = LookupActive("player_disconnect");
    if (!listeners) return;
    JSContext* ctx = state->ctx;
    JSValue ev = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, ev, "playerId", JS_NewInt32(ctx, playerId));
    JS_SetPropertyStr(ctx, ev, "reason", JS_NewString(ctx, reason ? reason : ""));
    DispatchResolved(state, "player_disconnect", *listeners, 1, &ev);
    JS_FreeValue(ctx, ev);
}

void OnPlayerSpawn(int playerId) {
    const auto [state, listeners] = LookupActive("player_spawn");
    if (!listeners) return;
    JSContext* ctx = state->ctx;
    JSValue p = vm_internal::WrapPlayer(ctx, playerId);
    DispatchResolved(state, "player_spawn", *listeners, 1, &p);
    JS_FreeValue(ctx, p);
}

void OnPlayerKilled(int victim, int attacker, int inflictor, int gibMode, bool headshot) {
    const auto [state, listeners] = LookupActive("player_killed");
    if (!listeners) return;
    JSContext* ctx = state->ctx;
    JSValue ev = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, ev, "victim", vm_internal::WrapPlayer(ctx, victim));
    JS_SetPropertyStr(ctx, ev, "attacker",
                      (attacker >= 1 && attacker <= kMaxPlayers) ? vm_internal::WrapPlayer(ctx, attacker) : JS_NULL);
    JS_SetPropertyStr(ctx, ev, "inflictor", JS_NewInt32(ctx, inflictor));
    JS_SetPropertyStr(ctx, ev, "gibMode", JS_NewInt32(ctx, gibMode));
    JS_SetPropertyStr(ctx, ev, "headshot", JS_NewBool(ctx, headshot));
    DispatchResolved(state, "player_killed", *listeners, 1, &ev);
    JS_FreeValue(ctx, ev);
}

HookResult OnPlayerCanRespawn(int playerId, bool& outCanRespawn) {
    const auto [state, listeners] = LookupActive("player_can_respawn");
    if (!listeners) return HookResult::Continue;
    JSContext* ctx = state->ctx;
    JSValue ev = MakeCancellableObject(ctx);
    JS_SetPropertyStr(ctx, ev, "player", vm_internal::WrapPlayer(ctx, playerId));
    JS_SetPropertyStr(ctx, ev, "canRespawn", JS_NewBool(ctx, outCanRespawn));
    DispatchResolved(state, "player_can_respawn", *listeners, 1, &ev);
    ReadBoolProp(ctx, ev, "canRespawn", outCanRespawn);
    const HookResult res = ReadCancelledResult(ctx, ev);
    JS_FreeValue(ctx, ev);
    return res;
}

HookResult OnPlayerResetMaxSpeed(int playerId, float& ioMaxSpeed) {
    const auto [state, listeners] = LookupActive("player_reset_maxspeed");
    if (!listeners) return HookResult::Continue;
    JSContext* ctx = state->ctx;
    JSValue ev = MakeCancellableObject(ctx);
    JS_SetPropertyStr(ctx, ev, "player", vm_internal::WrapPlayer(ctx, playerId));
    JS_SetPropertyStr(ctx, ev, "maxSpeed", JS_NewFloat64(ctx, ioMaxSpeed));
    DispatchResolved(state, "player_reset_maxspeed", *listeners, 1, &ev);
    ReadFloatProp(ctx, ev, "maxSpeed", ioMaxSpeed);
    const HookResult res = ReadCancelledResult(ctx, ev);
    JS_FreeValue(ctx, ev);
    return res;
}

HookResult OnPlayerTraceAttack(int victim, int attacker, float& ioDamage, Vec3& ioDir, int hitgroup, int damageBits) {
    const auto [state, listeners] = LookupActive("player_trace_attack");
    if (!listeners) return HookResult::Continue;
    JSContext* ctx = state->ctx;
    JSValue ev = MakeCancellableObject(ctx);
    JS_SetPropertyStr(ctx, ev, "victim", vm_internal::WrapPlayer(ctx, victim));
    JS_SetPropertyStr(ctx, ev, "attacker",
                      (attacker >= 1 && attacker <= kMaxPlayers) ? vm_internal::WrapPlayer(ctx, attacker) : JS_NULL);
    JS_SetPropertyStr(ctx, ev, "damage", JS_NewFloat64(ctx, ioDamage));
    JS_SetPropertyStr(ctx, ev, "dir", vm_internal::MakeVec3Object(ctx, ioDir));
    JS_SetPropertyStr(ctx, ev, "hitgroup", JS_NewInt32(ctx, hitgroup));
    JS_SetPropertyStr(ctx, ev, "damageBits", JS_NewInt32(ctx, damageBits));
    DispatchResolved(state, "player_trace_attack", *listeners, 1, &ev);
    ReadFloatProp(ctx, ev, "damage", ioDamage);
    JSValue dirVal = JS_GetPropertyStr(ctx, ev, "dir");
    vm_internal::ReadVec3Object(ctx, dirVal, ioDir);
    JS_FreeValue(ctx, dirVal);
    const HookResult res = ReadCancelledResult(ctx, ev);
    JS_FreeValue(ctx, ev);
    return res;
}

HookResult OnPlayerTakeDamage(int victim, int inflictor, int attacker, float& ioDamage, int damageBits, int hitgroup) {
    const auto [state, listeners] = LookupActive("player_take_damage");
    if (!listeners) return HookResult::Continue;
    JSContext* ctx = state->ctx;
    JSValue ev = MakeCancellableObject(ctx);
    JS_SetPropertyStr(ctx, ev, "victim", vm_internal::WrapPlayer(ctx, victim));
    JS_SetPropertyStr(ctx, ev, "inflictor", JS_NewInt32(ctx, inflictor));
    JS_SetPropertyStr(ctx, ev, "attacker",
                      (attacker >= 1 && attacker <= kMaxPlayers) ? vm_internal::WrapPlayer(ctx, attacker) : JS_NULL);
    JS_SetPropertyStr(ctx, ev, "damage", JS_NewFloat64(ctx, ioDamage));
    JS_SetPropertyStr(ctx, ev, "damageBits", JS_NewInt32(ctx, damageBits));
    JS_SetPropertyStr(ctx, ev, "hitgroup", JS_NewInt32(ctx, hitgroup));
    DispatchResolved(state, "player_take_damage", *listeners, 1, &ev);
    ReadFloatProp(ctx, ev, "damage", ioDamage);
    const HookResult res = ReadCancelledResult(ctx, ev);
    JS_FreeValue(ctx, ev);
    return res;
}

HookResult OnPlayerTakeDamageImpulse(int victim, int attacker, float& ioKnockbackForce, float& ioVelModifier) {
    const auto [state, listeners] = LookupActive("player_take_damage_impulse");
    if (!listeners) return HookResult::Continue;
    JSContext* ctx = state->ctx;
    JSValue ev = MakeCancellableObject(ctx);
    JS_SetPropertyStr(ctx, ev, "victim", vm_internal::WrapPlayer(ctx, victim));
    JS_SetPropertyStr(ctx, ev, "attacker",
                      (attacker >= 1 && attacker <= kMaxPlayers) ? vm_internal::WrapPlayer(ctx, attacker) : JS_NULL);
    JS_SetPropertyStr(ctx, ev, "knockbackForce", JS_NewFloat64(ctx, ioKnockbackForce));
    JS_SetPropertyStr(ctx, ev, "velModifier", JS_NewFloat64(ctx, ioVelModifier));
    DispatchResolved(state, "player_take_damage_impulse", *listeners, 1, &ev);
    ReadFloatProp(ctx, ev, "knockbackForce", ioKnockbackForce);
    ReadFloatProp(ctx, ev, "velModifier", ioVelModifier);
    const HookResult res = ReadCancelledResult(ctx, ev);
    JS_FreeValue(ctx, ev);
    return res;
}

HookResult OnPlayerJumpPre(int playerId, Vec3& ioVelocity, int flags, int oldButtons) {
    const auto [state, listeners] = LookupActive("player_jump_pre");
    if (!listeners) return HookResult::Continue;
    JSContext* ctx = state->ctx;
    JSValue ev = MakeCancellableObject(ctx);
    JS_SetPropertyStr(ctx, ev, "player", vm_internal::WrapPlayer(ctx, playerId));
    JS_SetPropertyStr(ctx, ev, "velocity", vm_internal::MakeVec3Object(ctx, ioVelocity));
    JS_SetPropertyStr(ctx, ev, "flags", JS_NewInt32(ctx, flags));
    JS_SetPropertyStr(ctx, ev, "oldButtons", JS_NewInt32(ctx, oldButtons));
    DispatchResolved(state, "player_jump_pre", *listeners, 1, &ev);
    JSValue velVal = JS_GetPropertyStr(ctx, ev, "velocity");
    vm_internal::ReadVec3Object(ctx, velVal, ioVelocity);
    JS_FreeValue(ctx, velVal);
    const HookResult res = ReadCancelledResult(ctx, ev);
    JS_FreeValue(ctx, ev);
    return res;
}

void OnPlayerJumpPost(int playerId, const Vec3& velocity, int flags) {
    const auto [state, listeners] = LookupActive("player_jump_post");
    if (!listeners) return;
    JSContext* ctx = state->ctx;
    JSValue ev = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, ev, "player", vm_internal::WrapPlayer(ctx, playerId));
    JS_SetPropertyStr(ctx, ev, "velocity", vm_internal::MakeVec3Object(ctx, velocity));
    JS_SetPropertyStr(ctx, ev, "flags", JS_NewInt32(ctx, flags));
    DispatchResolved(state, "player_jump_post", *listeners, 1, &ev);
    JS_FreeValue(ctx, ev);
}

HookResult OnWeaponDeploy(int playerId, int weaponEnt, int weaponId,
                          std::string& ioViewModel, std::string& ioWeaponModel,
                          int& ioViewBody, int& ioSkin) {
    const auto [state, listeners] = LookupActive("weapon_deploy");
    if (!listeners) return HookResult::Continue;
    JSContext* ctx = state->ctx;
    JSValue ev = MakeCancellableObject(ctx);
    JS_SetPropertyStr(ctx, ev, "player", vm_internal::WrapPlayer(ctx, playerId));
    JS_SetPropertyStr(ctx, ev, "weaponEnt", JS_NewInt32(ctx, weaponEnt));
    JS_SetPropertyStr(ctx, ev, "weaponId", JS_NewInt32(ctx, weaponId));
    JS_SetPropertyStr(ctx, ev, "viewModel", JS_NewString(ctx, ioViewModel.c_str()));
    JS_SetPropertyStr(ctx, ev, "weaponModel", JS_NewString(ctx, ioWeaponModel.c_str()));
    JS_SetPropertyStr(ctx, ev, "viewBody", JS_NewInt32(ctx, ioViewBody));
    JS_SetPropertyStr(ctx, ev, "skin", JS_NewInt32(ctx, ioSkin));
    DispatchResolved(state, "weapon_deploy", *listeners, 1, &ev);
    ReadStringProp(ctx, ev, "viewModel", ioViewModel);
    ReadStringProp(ctx, ev, "weaponModel", ioWeaponModel);
    ReadIntProp(ctx, ev, "viewBody", ioViewBody);
    ReadIntProp(ctx, ev, "skin", ioSkin);
    const HookResult res = ReadCancelledResult(ctx, ev);
    JS_FreeValue(ctx, ev);
    return res;
}

void OnWeaponReload(int playerId, int weaponEnt, int weaponId) {
    const auto [state, listeners] = LookupActive("weapon_reload");
    if (!listeners) return;
    JSContext* ctx = state->ctx;
    JSValue ev = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, ev, "player", vm_internal::WrapPlayer(ctx, playerId));
    JS_SetPropertyStr(ctx, ev, "weaponEnt", JS_NewInt32(ctx, weaponEnt));
    JS_SetPropertyStr(ctx, ev, "weaponId", JS_NewInt32(ctx, weaponId));
    DispatchResolved(state, "weapon_reload", *listeners, 1, &ev);
    JS_FreeValue(ctx, ev);
}

bool HasWeaponAltFireListeners() {
    return HasListeners(ActiveContextState(), "weapon_alt_fire");
}

HookResult OnWeaponAltFire(int playerId, int weaponEnt, int weaponId) {
    const auto [state, listeners] = LookupActive("weapon_alt_fire");
    if (!listeners) return HookResult::Continue;
    JSContext* ctx = state->ctx;
    JSValue ev = MakeCancellableObject(ctx);
    JS_SetPropertyStr(ctx, ev, "player", vm_internal::WrapPlayer(ctx, playerId));
    JS_SetPropertyStr(ctx, ev, "weaponEnt", JS_NewInt32(ctx, weaponEnt));
    JS_SetPropertyStr(ctx, ev, "weaponId", JS_NewInt32(ctx, weaponId));
    DispatchResolved(state, "weapon_alt_fire", *listeners, 1, &ev);
    const HookResult res = ReadCancelledResult(ctx, ev);
    JS_FreeValue(ctx, ev);
    return res;
}

HookResult OnGrenadeThrow(int playerId, int grenadeEnt, GrenadeSlot slot, float& ioFuseTime) {
    const auto [state, listeners] = LookupActive("grenade_throw");
    if (!listeners) return HookResult::Continue;
    JSContext* ctx = state->ctx;
    JSValue ev = MakeCancellableObject(ctx);
    JS_SetPropertyStr(ctx, ev, "player", vm_internal::WrapPlayer(ctx, playerId));
    JS_SetPropertyStr(ctx, ev, "grenadeEnt", JS_NewInt32(ctx, grenadeEnt));
    JS_SetPropertyStr(ctx, ev, "slot", JS_NewInt32(ctx, static_cast<int>(slot)));
    JS_SetPropertyStr(ctx, ev, "fuseTime", JS_NewFloat64(ctx, ioFuseTime));
    DispatchResolved(state, "grenade_throw", *listeners, 1, &ev);
    ReadFloatProp(ctx, ev, "fuseTime", ioFuseTime);
    const HookResult res = ReadCancelledResult(ctx, ev);
    JS_FreeValue(ctx, ev);
    return res;
}

HookResult OnGrenadeExplode(int ownerId, int grenadeEnt, GrenadeSlot slot, const Vec3& origin) {
    const auto [state, listeners] = LookupActive("grenade_explode");
    if (!listeners) return HookResult::Continue;
    JSContext* ctx = state->ctx;
    JSValue ev = MakeCancellableObject(ctx);
    JS_SetPropertyStr(ctx, ev, "owner",
                      (ownerId >= 1 && ownerId <= kMaxPlayers) ? vm_internal::WrapPlayer(ctx, ownerId) : JS_NULL);
    JS_SetPropertyStr(ctx, ev, "grenadeEnt", JS_NewInt32(ctx, grenadeEnt));
    JS_SetPropertyStr(ctx, ev, "slot", JS_NewInt32(ctx, static_cast<int>(slot)));
    JS_SetPropertyStr(ctx, ev, "origin", vm_internal::MakeVec3Object(ctx, origin));
    DispatchResolved(state, "grenade_explode", *listeners, 1, &ev);
    const HookResult res = ReadCancelledResult(ctx, ev);
    JS_FreeValue(ctx, ev);
    return res;
}

HookResult OnClientCommand(int playerId, const char* cmd, const char* args) {
    const auto [state, listeners] = LookupActive("client_command");
    if (!listeners) return HookResult::Continue;
    JSContext* ctx = state->ctx;
    JSValue ev = MakeCancellableObject(ctx);
    JS_SetPropertyStr(ctx, ev, "player", vm_internal::WrapPlayer(ctx, playerId));
    JS_SetPropertyStr(ctx, ev, "command", JS_NewString(ctx, cmd ? cmd : ""));
    JS_SetPropertyStr(ctx, ev, "args", JS_NewString(ctx, args ? args : ""));
    DispatchResolved(state, "client_command", *listeners, 1, &ev);
    const HookResult res = ReadCancelledResult(ctx, ev);
    JS_FreeValue(ctx, ev);
    return res;
}

HookResult OnShowVguiMenu(int playerId, int menuId) {
    const auto [state, listeners] = LookupActive("show_vgui_menu");
    if (!listeners) return HookResult::Continue;
    JSContext* ctx = state->ctx;
    JSValue ev = MakeCancellableObject(ctx);
    JS_SetPropertyStr(ctx, ev, "player", vm_internal::WrapPlayer(ctx, playerId));
    JS_SetPropertyStr(ctx, ev, "menuId", JS_NewInt32(ctx, menuId));
    DispatchResolved(state, "show_vgui_menu", *listeners, 1, &ev);
    const HookResult res = ReadCancelledResult(ctx, ev);
    JS_FreeValue(ctx, ev);
    return res;
}

HookResult OnChooseTeam(int playerId, int& ioSlot) {
    const auto [state, listeners] = LookupActive("choose_team");
    if (!listeners) return HookResult::Continue;
    JSContext* ctx = state->ctx;
    JSValue ev = MakeCancellableObject(ctx);
    JS_SetPropertyStr(ctx, ev, "player", vm_internal::WrapPlayer(ctx, playerId));
    JS_SetPropertyStr(ctx, ev, "slot", JS_NewInt32(ctx, ioSlot));
    DispatchResolved(state, "choose_team", *listeners, 1, &ev);
    ReadIntProp(ctx, ev, "slot", ioSlot);
    const HookResult res = ReadCancelledResult(ctx, ev);
    JS_FreeValue(ctx, ev);
    return res;
}

HookResult OnHasRestrictItem(int playerId, int itemId, int restType, bool& outRestricted) {
    const auto [state, listeners] = LookupActive("has_restrict_item");
    if (!listeners) return HookResult::Continue;
    JSContext* ctx = state->ctx;
    JSValue ev = MakeCancellableObject(ctx);
    JS_SetPropertyStr(ctx, ev, "player", vm_internal::WrapPlayer(ctx, playerId));
    JS_SetPropertyStr(ctx, ev, "itemId", JS_NewInt32(ctx, itemId));
    JS_SetPropertyStr(ctx, ev, "restType", JS_NewInt32(ctx, restType));
    JS_SetPropertyStr(ctx, ev, "restricted", JS_NewBool(ctx, outRestricted));
    DispatchResolved(state, "has_restrict_item", *listeners, 1, &ev);
    ReadBoolProp(ctx, ev, "restricted", outRestricted);
    const HookResult res = ReadCancelledResult(ctx, ev);
    JS_FreeValue(ctx, ev);
    return res;
}

HookResult OnCanHavePlayerItem(int playerId, int itemId, bool& outCanHave) {
    const auto [state, listeners] = LookupActive("can_have_player_item");
    if (!listeners) return HookResult::Continue;
    JSContext* ctx = state->ctx;
    JSValue ev = MakeCancellableObject(ctx);
    JS_SetPropertyStr(ctx, ev, "player", vm_internal::WrapPlayer(ctx, playerId));
    JS_SetPropertyStr(ctx, ev, "itemId", JS_NewInt32(ctx, itemId));
    JS_SetPropertyStr(ctx, ev, "canHave", JS_NewBool(ctx, outCanHave));
    DispatchResolved(state, "can_have_player_item", *listeners, 1, &ev);
    ReadBoolProp(ctx, ev, "canHave", outCanHave);
    const HookResult res = ReadCancelledResult(ctx, ev);
    JS_FreeValue(ctx, ev);
    return res;
}

HookResult OnPlayerBlind(int playerId, float untilTime, float holdTime, float fadeTime, int alpha) {
    const auto [state, listeners] = LookupActive("player_blind");
    if (!listeners) return HookResult::Continue;
    JSContext* ctx = state->ctx;
    JSValue ev = MakeCancellableObject(ctx);
    JS_SetPropertyStr(ctx, ev, "player", vm_internal::WrapPlayer(ctx, playerId));
    JS_SetPropertyStr(ctx, ev, "untilTime", JS_NewFloat64(ctx, untilTime));
    JS_SetPropertyStr(ctx, ev, "holdTime", JS_NewFloat64(ctx, holdTime));
    JS_SetPropertyStr(ctx, ev, "fadeTime", JS_NewFloat64(ctx, fadeTime));
    JS_SetPropertyStr(ctx, ev, "alpha", JS_NewInt32(ctx, alpha));
    DispatchResolved(state, "player_blind", *listeners, 1, &ev);
    const HookResult res = ReadCancelledResult(ctx, ev);
    JS_FreeValue(ctx, ev);
    return res;
}

void OnMenuResponse(int playerId, int menuId, int itemIndex, const char* itemId) {
    VmContextState* state = ActiveContextState();
    if (!state || !state->ctx) return;
    JSContext* ctx = state->ctx;

    // 1. Fire per-menu onSelect callback if registered
    auto cbIt = state->menuCallbacks.find(menuId);
    if (cbIt != state->menuCallbacks.end()) {
        JSValue fn = cbIt->second;
        state->menuCallbacks.erase(cbIt);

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

    // 2. Fire global menu_response listeners (re-read state in case onSelect reloaded)
    VmContextState* postState = ActiveContextState();
    const auto* listeners = FindListeners(postState, "menu_response");
    if (listeners) {
        JSContext* postCtx = postState->ctx;
        JSValue ev = JS_NewObject(postCtx);
        JS_SetPropertyStr(postCtx, ev, "player", vm_internal::WrapPlayer(postCtx, playerId));
        JS_SetPropertyStr(postCtx, ev, "menuId", JS_NewInt32(postCtx, menuId));
        JS_SetPropertyStr(postCtx, ev, "itemIndex", JS_NewInt32(postCtx, itemIndex));
        JS_SetPropertyStr(postCtx, ev, "itemId", JS_NewString(postCtx, itemId ? itemId : ""));
        DispatchResolved(postState, "menu_response", *listeners, 1, &ev);
        JS_FreeValue(postCtx, ev);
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
    const auto [state, listeners] = LookupActive("entity_use");
    if (!listeners) return HookResult::Continue;
    JSContext* ctx = state->ctx;
    JSValue ev = MakeCancellableObject(ctx);
    JS_SetPropertyStr(ctx, ev, "entity", vm_internal::WrapEntity(ctx, ent));
    JS_SetPropertyStr(ctx, ev, "caller", JS_NewInt32(ctx, caller));
    JS_SetPropertyStr(ctx, ev, "activator", JS_NewInt32(ctx, activator));
    JS_SetPropertyStr(ctx, ev, "useType", JS_NewInt32(ctx, useType));
    JS_SetPropertyStr(ctx, ev, "value", JS_NewFloat64(ctx, value));
    DispatchResolved(state, "entity_use", *listeners, 1, &ev);
    const HookResult res = ReadCancelledResult(ctx, ev);
    JS_FreeValue(ctx, ev);
    return res;
}

HookResult OnEntityTouch(int ent, int other) {
    const auto [state, listeners] = LookupActive("entity_touch");
    if (!listeners) return HookResult::Continue;
    JSContext* ctx = state->ctx;
    JSValue ev = MakeCancellableObject(ctx);
    JS_SetPropertyStr(ctx, ev, "entity", vm_internal::WrapEntity(ctx, ent));
    JS_SetPropertyStr(ctx, ev, "other", JS_NewInt32(ctx, other));
    DispatchResolved(state, "entity_touch", *listeners, 1, &ev);
    const HookResult res = ReadCancelledResult(ctx, ev);
    JS_FreeValue(ctx, ev);
    return res;
}

HookResult OnEntityBreakableDamage(int ent, int inflictor, int attacker, float& ioDamage, int damageBits) {
    const auto [state, listeners] = LookupActive("entity_breakable_damage");
    if (!listeners) return HookResult::Continue;
    JSContext* ctx = state->ctx;
    JSValue ev = MakeCancellableObject(ctx);
    JS_SetPropertyStr(ctx, ev, "entity", vm_internal::WrapEntity(ctx, ent));
    JS_SetPropertyStr(ctx, ev, "inflictor", JS_NewInt32(ctx, inflictor));
    JS_SetPropertyStr(ctx, ev, "attacker",
                      (attacker >= 1 && attacker <= kMaxPlayers) ? vm_internal::WrapPlayer(ctx, attacker) : JS_NULL);
    JS_SetPropertyStr(ctx, ev, "damage", JS_NewFloat64(ctx, ioDamage));
    JS_SetPropertyStr(ctx, ev, "damageBits", JS_NewInt32(ctx, damageBits));
    DispatchResolved(state, "entity_breakable_damage", *listeners, 1, &ev);
    ReadFloatProp(ctx, ev, "damage", ioDamage);
    const HookResult res = ReadCancelledResult(ctx, ev);
    JS_FreeValue(ctx, ev);
    return res;
}

HookResult OnBossDamage(int ent, int inflictor, int attacker, float& ioDamage, int damageBits) {
    const auto [state, listeners] = LookupActive("boss_damage");
    if (!listeners) return HookResult::Continue;
    JSContext* ctx = state->ctx;
    JSValue ev = MakeCancellableObject(ctx);
    JS_SetPropertyStr(ctx, ev, "entity", vm_internal::WrapEntity(ctx, ent));
    JS_SetPropertyStr(ctx, ev, "inflictor", JS_NewInt32(ctx, inflictor));
    JS_SetPropertyStr(ctx, ev, "attacker",
                      (attacker >= 1 && attacker <= kMaxPlayers) ? vm_internal::WrapPlayer(ctx, attacker) : JS_NULL);
    JS_SetPropertyStr(ctx, ev, "damage", JS_NewFloat64(ctx, ioDamage));
    JS_SetPropertyStr(ctx, ev, "damageBits", JS_NewInt32(ctx, damageBits));
    DispatchResolved(state, "boss_damage", *listeners, 1, &ev);
    ReadFloatProp(ctx, ev, "damage", ioDamage);
    const HookResult res = ReadCancelledResult(ctx, ev);
    JS_FreeValue(ctx, ev);
    return res;
}

void OnEntityBreakableKilled(int ent, int attacker) {
    const auto [state, listeners] = LookupActive("entity_breakable_killed");
    if (!listeners) return;
    JSContext* ctx = state->ctx;
    JSValue ev = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, ev, "entity", vm_internal::WrapEntity(ctx, ent));
    JS_SetPropertyStr(ctx, ev, "attacker",
                      (attacker >= 1 && attacker <= kMaxPlayers) ? vm_internal::WrapPlayer(ctx, attacker) : JS_NULL);
    DispatchResolved(state, "entity_breakable_killed", *listeners, 1, &ev);
    JS_FreeValue(ctx, ev);
}

void OnGameText(int ent, int activator, const char* targetname, const char* message, float holdTime) {
    const auto [state, listeners] = LookupActive("game_text");
    if (!listeners) return;
    JSContext* ctx = state->ctx;
    JSValue ev = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, ev, "entity", vm_internal::WrapEntity(ctx, ent));
    JS_SetPropertyStr(ctx, ev, "activator", JS_NewInt32(ctx, activator));
    JS_SetPropertyStr(ctx, ev, "targetname", JS_NewString(ctx, targetname ? targetname : ""));
    JS_SetPropertyStr(ctx, ev, "message", JS_NewString(ctx, message ? message : ""));
    JS_SetPropertyStr(ctx, ev, "holdTime", JS_NewFloat64(ctx, holdTime));
    DispatchResolved(state, "game_text", *listeners, 1, &ev);
    JS_FreeValue(ctx, ev);
}

void OnLaserHit(int laserId, const char* tag, int playerId, const Vec3& hitPos, const Vec3& velocity, bool ducking) {
    const auto [state, listeners] = LookupActive("laser_hit");
    if (!listeners) return;
    JSContext* ctx = state->ctx;
    JSValue ev = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, ev, "laserId", JS_NewInt32(ctx, laserId));
    JS_SetPropertyStr(ctx, ev, "tag", JS_NewString(ctx, tag ? tag : ""));
    JS_SetPropertyStr(ctx, ev, "player", vm_internal::WrapPlayer(ctx, playerId));
    JS_SetPropertyStr(ctx, ev, "hitPos", vm_internal::MakeVec3Object(ctx, hitPos));
    JS_SetPropertyStr(ctx, ev, "velocity", vm_internal::MakeVec3Object(ctx, velocity));
    JS_SetPropertyStr(ctx, ev, "ducking", JS_NewBool(ctx, ducking));
    DispatchResolved(state, "laser_hit", *listeners, 1, &ev);
    JS_FreeValue(ctx, ev);
}

void OnNextClientReady(int playerId, const char* version, bool verified, const char* platform, const char* hwid) {
    const auto [state, listeners] = LookupActive("nextclient_ready");
    if (!listeners) return;
    JSContext* ctx = state->ctx;
    JSValue ev = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, ev, "player", vm_internal::WrapPlayer(ctx, playerId));
    JS_SetPropertyStr(ctx, ev, "version", JS_NewString(ctx, version ? version : ""));
    JS_SetPropertyStr(ctx, ev, "verified", JS_NewBool(ctx, verified));
    JS_SetPropertyStr(ctx, ev, "platform", JS_NewString(ctx, platform ? platform : ""));
    JS_SetPropertyStr(ctx, ev, "hwid", JS_NewString(ctx, hwid ? hwid : ""));
    DispatchResolved(state, "nextclient_ready", *listeners, 1, &ev);
    JS_FreeValue(ctx, ev);
}

void OnNextClientHwid(int playerId, const char* hwid) {
    const auto [state, listeners] = LookupActive("nextclient_hwid");
    if (!listeners) return;
    JSContext* ctx = state->ctx;
    JSValue ev = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, ev, "player", vm_internal::WrapPlayer(ctx, playerId));
    JS_SetPropertyStr(ctx, ev, "hwid", JS_NewString(ctx, hwid ? hwid : ""));
    DispatchResolved(state, "nextclient_hwid", *listeners, 1, &ev);
    JS_FreeValue(ctx, ev);
}

} // namespace reze::events

#include "bridge_internal.h"

#include <cstdio>
#include <cstring>

namespace reze::ez_amxx {

namespace {

cell CallHostInt(const char* op, int p1 = 0, int p2 = 0, int p3 = 0, float f1 = 0.0f, const char* s1 = "") {
    if (!EnsureHostBound() || !g_host) return 0;
    return static_cast<cell>(g_host->call_int(op, p1, p2, p3, f1, s1 ? s1 : ""));
}

cell CallHostFloat(const char* op, int p1 = 0, int p2 = 0, float f1 = 0.0f, const char* s1 = "") {
    if (!EnsureHostBound() || !g_host) return FloatToCell(0.0f);
    return FloatToCell(g_host->call_float(op, p1, p2, f1, s1 ? s1 : ""));
}

bool RequireConnected(AMX* amx, int id) {
    if (!IsPlayerConnected(id)) {
        LogNativeError(amx, "[ZE] Player not on game (%d)", id);
        return false;
    }
    return true;
}

// ============================================================================
// Core (ze_core.inc)
// ============================================================================

cell Nat_IsUserZombie(AMX* /*amx*/, cell* params) {
    const int id = static_cast<int>(params[1]);
    if (!IsPlayerConnected(id)) return 0;
    return CallHostInt("is_user_zombie", id);
}

cell Nat_SetUserHuman(AMX* amx, cell* params) {
    const int id = static_cast<int>(params[1]);
    if (!RequireConnected(amx, id)) return 0;
    return CallHostInt("set_user_human", id, 0);
}

cell Nat_ForceSetUserHuman(AMX* amx, cell* params) {
    const int id = static_cast<int>(params[1]);
    if (!RequireConnected(amx, id)) return 0;
    return CallHostInt("set_user_human", id, 1);
}

cell Nat_SetUserZombie(AMX* amx, cell* params) {
    const int victim = static_cast<int>(params[1]);
    const int infector = ParamCount(params) >= 2 ? static_cast<int>(params[2]) : 0;
    if (!RequireConnected(amx, victim)) return 0;
    if (infector > 0 && !RequireConnected(amx, infector)) return 0;
    return CallHostInt("set_user_zombie", victim, infector, 0);
}

cell Nat_ForceSetUserZombie(AMX* amx, cell* params) {
    const int victim = static_cast<int>(params[1]);
    const int attacker = ParamCount(params) >= 2 ? static_cast<int>(params[2]) : 0;
    if (!RequireConnected(amx, victim)) return 0;
    if (attacker > 0 && !RequireConnected(amx, attacker)) return 0;
    return CallHostInt("set_user_zombie", victim, attacker, 1);
}

cell Nat_IsLastHuman(AMX* /*amx*/, cell* /*params*/) {
    return CallHostInt("is_last_human");
}

cell Nat_IsLastZombie(AMX* /*amx*/, cell* /*params*/) {
    return CallHostInt("is_last_zombie");
}

cell Nat_SetUserSpeed(AMX* amx, cell* params) {
    const int id = static_cast<int>(params[1]);
    if (!RequireConnected(amx, id)) return 0;
    const float speed = CellToFloat(params[2]);
    const int factor = ParamCount(params) >= 3 ? (params[3] ? 1 : 0) : 0;
    return CallHostInt("set_user_speed", id, factor, 0, speed);
}

cell Nat_ResetUserSpeed(AMX* amx, cell* params) {
    const int id = static_cast<int>(params[1]);
    if (!RequireConnected(amx, id)) return 0;
    return CallHostInt("reset_user_speed", id);
}

cell Nat_RoundEnd(AMX* amx, cell* params) {
    const int team = static_cast<int>(params[1]);
    if (team < kZeTeamUna || team > kZeTeamSpectator) {
        LogNativeError(amx, "[ZE] Invalid team ID (%d)", team);
        return -1;
    }
    return CallHostInt("round_end", team);
}

cell Nat_IsZombieFrozen(AMX* /*amx*/, cell* params) {
    if (ParamCount(params) >= 1) {
        const int id = static_cast<int>(params[1]);
        if (!IsPlayerConnected(id)) return -1;
        return CallHostInt("is_zombie_frozen_player", id);
    }
    return CallHostInt("is_zombie_frozen");
}

// Legacy Escapers-Zone convenience helpers used by older forum plugins
cell Nat_IsGameStarted(AMX* /*amx*/, cell* /*params*/) {
    return CallHostInt("is_game_started");
}

cell Nat_GetHumansNumber(AMX* /*amx*/, cell* /*params*/) {
    return CallHostInt("get_humans_number");
}

cell Nat_GetZombiesNumber(AMX* /*amx*/, cell* /*params*/) {
    return CallHostInt("get_zombies_number");
}

// ============================================================================
// Knockback (ze_knockback_system)
// ============================================================================

cell Nat_SetZombieKnockback(AMX* amx, cell* params) {
    const int id = static_cast<int>(params[1]);
    if (!RequireConnected(amx, id)) return 0;
    return CallHostInt("set_zombie_knockback", id, 0, 0, CellToFloat(params[2]));
}

cell Nat_GetZombieKnockback(AMX* amx, cell* params) {
    const int id = static_cast<int>(params[1]);
    if (!RequireConnected(amx, id)) return FloatToCell(-1.0f);
    return CallHostFloat("get_zombie_knockback", id);
}

// ============================================================================
// Frags & Deaths (ze_effects_frags)
// ============================================================================

cell Nat_AddUserFrags(AMX* amx, cell* params) {
    const int id = static_cast<int>(params[1]);
    if (!RequireConnected(amx, id)) return 0;
    const int frags = static_cast<int>(params[2]);
    const int add = ParamCount(params) >= 3 ? (params[3] ? 1 : 0) : 1;
    return CallHostInt("add_user_frags", id, frags, add);
}

cell Nat_AddUserDeaths(AMX* amx, cell* params) {
    const int id = static_cast<int>(params[1]);
    if (!RequireConnected(amx, id)) return 0;
    const int deaths = static_cast<int>(params[2]);
    const int add = ParamCount(params) >= 3 ? (params[3] ? 1 : 0) : 1;
    return CallHostInt("add_user_deaths", id, deaths, add);
}

// ============================================================================
// Coins (ze_coins_system)
// ============================================================================

cell Nat_GetUserCoins(AMX* amx, cell* params) {
    const int id = static_cast<int>(params[1]);
    if (!RequireConnected(amx, id)) return -1;
    return CallHostInt("get_user_coins", id);
}

cell Nat_SetUserCoins(AMX* amx, cell* params) {
    const int id = static_cast<int>(params[1]);
    if (!RequireConnected(amx, id)) return 0;
    const int coins = static_cast<int>(params[2]);
    const int add = ParamCount(params) >= 3 ? (params[3] ? 1 : 0) : 0;
    return CallHostInt("set_user_coins", id, coins, add);
}

cell Nat_ShowCoinsMessage(AMX* amx, cell* params) {
    const int id = static_cast<int>(params[1]);
    if (id != 0 && !RequireConnected(amx, id)) return 0;
    int len = 0;
    const char* msg = g_amxx.formatAmxString ? g_amxx.formatAmxString(amx, params, 2, &len) : ReadAmxStr(amx, params[2], 0);
    CallHostInt("show_coins_message", id, 0, 0, 0.0f, msg ? msg : "");
    return static_cast<cell>(msg ? std::strlen(msg) : 0);
}

// ============================================================================
// Levels & XP (ze_levels.inc)
// ============================================================================

cell Nat_GetUserXp(AMX* amx, cell* params) {
    const int id = static_cast<int>(params[1]);
    if (!RequireConnected(amx, id)) return -1;
    return CallHostInt("get_user_xp", id);
}

cell Nat_SetUserXp(AMX* amx, cell* params) {
    const int id = static_cast<int>(params[1]);
    if (!RequireConnected(amx, id)) return 0;
    const int xp = static_cast<int>(params[2]);
    const int add = ParamCount(params) >= 3 ? (params[3] ? 1 : 0) : 0;
    return CallHostInt("set_user_xp", id, xp, add);
}

cell Nat_GetUserLevel(AMX* amx, cell* params) {
    const int id = static_cast<int>(params[1]);
    if (!RequireConnected(amx, id)) return -1;
    return CallHostInt("get_user_level", id);
}

cell Nat_SetUserLevel(AMX* amx, cell* params) {
    const int id = static_cast<int>(params[1]);
    if (!RequireConnected(amx, id)) return 0;
    const int lvl = static_cast<int>(params[2]);
    const int add = ParamCount(params) >= 3 ? (params[3] ? 1 : 0) : 0;
    return CallHostInt("set_user_level", id, lvl, add);
}

cell Nat_GetUserMaxXp(AMX* amx, cell* params) {
    const int id = static_cast<int>(params[1]);
    if (!RequireConnected(amx, id)) return -1;
    return CallHostInt("get_user_maxxp", id);
}

cell Nat_SetUserMaxXp(AMX* amx, cell* params) {
    const int id = static_cast<int>(params[1]);
    if (!RequireConnected(amx, id)) return 0;
    const int maxxp = static_cast<int>(params[2]);
    const int add = ParamCount(params) >= 3 ? (params[3] ? 1 : 0) : 0;
    return CallHostInt("set_user_maxxp", id, maxxp, add);
}

cell Nat_GetUserRank(AMX* amx, cell* params) {
    const int id = static_cast<int>(params[1]);
    if (!RequireConnected(amx, id)) return 0;
    if (!EnsureHostBound() || !g_host) return 0;
    char buf[64]{};
    g_host->call_string("get_user_rank", id, 0, "", buf, sizeof(buf));
    return static_cast<cell>(WriteAmxStr(amx, params[2], buf, static_cast<int>(params[3])));
}

// ============================================================================
// Frost & Fire (ze_frost / ze_fire)
// ============================================================================

cell Nat_UserInFrost(AMX* amx, cell* params) {
    const int id = static_cast<int>(params[1]);
    if (!RequireConnected(amx, id)) return 0;
    return CallHostInt("user_in_frost", id);
}

cell Nat_SetUserFrost(AMX* amx, cell* params) {
    const int id = static_cast<int>(params[1]);
    if (!RequireConnected(amx, id)) return 0;
    const int set = ParamCount(params) >= 2 ? (params[2] ? 1 : 0) : 0;
    return CallHostInt("set_user_frost", id, set, 0, 0.0f);
}

cell Nat_SetUserFrostEx(AMX* amx, cell* params) {
    const int id = static_cast<int>(params[1]);
    if (!RequireConnected(amx, id)) return 0;
    return CallHostInt("set_user_frost_ex", id, 1, 0, CellToFloat(params[2]));
}

cell Nat_UserInFire(AMX* amx, cell* params) {
    const int id = static_cast<int>(params[1]);
    if (!RequireConnected(amx, id)) return 0;
    return CallHostInt("user_in_fire", id);
}

cell Nat_SetUserFire(AMX* amx, cell* params) {
    const int id = static_cast<int>(params[1]);
    if (!RequireConnected(amx, id)) return 0;
    const int set = ParamCount(params) >= 2 ? (params[2] ? 1 : 0) : 0;
    return CallHostInt("set_user_fire", id, set, 0, 0.0f);
}

cell Nat_SetUserFireEx(AMX* amx, cell* params) {
    const int id = static_cast<int>(params[1]);
    if (!RequireConnected(amx, id)) return 0;
    return CallHostInt("set_user_fire_ex", id, 1, 0, CellToFloat(params[2]));
}

// ============================================================================
// Nemesis & Survivor (ze_class_nemesis.inc / ze_class_survivor.inc)
// ============================================================================

cell Nat_IsUserNemesis(AMX* /*amx*/, cell* params) {
    const int id = static_cast<int>(params[1]);
    if (!IsPlayerConnected(id)) return 0;
    return CallHostInt("is_user_nemesis", id);
}

cell Nat_SetUserNemesis(AMX* amx, cell* params) {
    const int id = static_cast<int>(params[1]);
    if (!RequireConnected(amx, id)) return 0;
    return CallHostInt("set_user_nemesis", id);
}

cell Nat_RemoveUserNemesis(AMX* amx, cell* params) {
    const int id = static_cast<int>(params[1]);
    if (!RequireConnected(amx, id)) return 0;
    const int toHuman = ParamCount(params) >= 2 ? (params[2] ? 1 : 0) : 0;
    return CallHostInt("remove_user_nemesis", id, toHuman);
}

cell Nat_IsUserSurvivor(AMX* /*amx*/, cell* params) {
    const int id = static_cast<int>(params[1]);
    if (!IsPlayerConnected(id)) return 0;
    return CallHostInt("is_user_survivor", id);
}

cell Nat_SetUserSurvivor(AMX* amx, cell* params) {
    const int id = static_cast<int>(params[1]);
    if (!RequireConnected(amx, id)) return 0;
    return CallHostInt("set_user_survivor", id);
}

cell Nat_RemoveUserSurvivor(AMX* amx, cell* params) {
    const int id = static_cast<int>(params[1]);
    if (!RequireConnected(amx, id)) return 0;
    const int infect = ParamCount(params) >= 2 ? (params[2] ? 1 : 0) : 0;
    return CallHostInt("remove_user_survivor", id, infect);
}

// ============================================================================
// HUD Info (ze_hud_info)
// ============================================================================

cell Nat_HudInfoSet(AMX* amx, cell* params) {
    const int id = static_cast<int>(params[1]);
    if (!RequireConnected(amx, id)) return 0;
    const char* clsName = ReadAmxStr(amx, params[2], 0);
    int r = 255, g = 255, b = 255;
    if (g_amxx.getAmxAddr) {
        if (cell* color = g_amxx.getAmxAddr(amx, params[3])) {
            r = static_cast<int>(color[0]);
            g = static_cast<int>(color[1]);
            b = static_cast<int>(color[2]);
        }
    }
    const int packedRgb = ((r & 0xFF) << 16) | ((g & 0xFF) << 8) | (b & 0xFF);
    return CallHostInt("hud_info_set", id, packedRgb, 0, 0.0f, clsName);
}

// ============================================================================
// Resources & Ambience (ze_resources)
// ============================================================================

cell Nat_ResAmbienceRegister(AMX* amx, cell* params) {
    if (!EnsureHostBound() || !g_host) return -1;
    const char* name = ReadAmxStr(amx, params[1], 0);
    const char* sound = ReadAmxStr(amx, params[2], 1);
    const int length = static_cast<int>(params[3]);
    return static_cast<cell>(g_host->ambience_register(name, sound, length));
}

cell Nat_ResAmbiencePlay(AMX* /*amx*/, cell* params) {
    if (!EnsureHostBound() || !g_host) return 0;
    const int handle = static_cast<int>(params[1]);
    const int loop = ParamCount(params) >= 2 ? (params[2] ? 1 : 0) : 1;
    return static_cast<cell>(g_host->ambience_play_by_handle(handle, loop));
}

cell Nat_ResAmbxRegister(AMX* amx, cell* params) {
    if (!EnsureHostBound() || !g_host) return 0;
    const int n = ParamCount(params);
    if (n < 3) return 0;
    const char* name = ReadAmxStr(amx, params[1], 0);
    if (!name || !name[0]) return 0;
    int registered = 0;
    for (int i = 2; i + 1 <= n; i += 2) {
        const char* snd = ReadAmxStr(amx, params[i], 1);
        int lenSec = 0;
        if (g_amxx.getAmxAddr) {
            if (cell* ptr = g_amxx.getAmxAddr(amx, params[i + 1])) {
                lenSec = static_cast<int>(*ptr);
            }
        }
        if (g_host->ambience_register(name, snd, lenSec) >= 0) {
            ++registered;
        }
    }
    return registered > 0 ? 1 : 0;
}

cell Nat_ResAmbxPlay(AMX* amx, cell* params) {
    if (!EnsureHostBound() || !g_host) return 0;
    const char* name = ReadAmxStr(amx, params[1], 0);
    const int loop = ParamCount(params) >= 2 ? (params[2] ? 1 : 0) : 1;
    return static_cast<cell>(g_host->ambience_play_by_name(name, loop));
}

cell Nat_ResMenuSound(AMX* amx, cell* params) {
    const int id = static_cast<int>(params[1]);
    if (!RequireConnected(amx, id)) return 0;
    const int pos = static_cast<int>(params[2]);
    return CallHostInt("res_menu_sound", id, pos);
}

// ============================================================================
// Weapon Models API (ze_weap_models_api.inc)
// ============================================================================

cell Nat_SetUserViewModel(AMX* amx, cell* params) {
    const int id = static_cast<int>(params[1]);
    if (!RequireConnected(amx, id)) return 0;
    const int wid = static_cast<int>(params[2]);
    if (wid < 1 || wid > kRezeEzMaxWeapons) {
        LogNativeError(amx, "[ZE] Invalid Weapon ID (%d)", wid);
        return 0;
    }
    if (!EnsureHostBound() || !g_host) return 0;
    const char* model = ParamCount(params) >= 3 ? ReadAmxStr(amx, params[3], 0) : "";
    return static_cast<cell>(g_host->weapon_model_set(id, wid, 0, model));
}

cell Nat_SetUserWeapModel(AMX* amx, cell* params) {
    const int id = static_cast<int>(params[1]);
    if (!RequireConnected(amx, id)) return 0;
    const int wid = static_cast<int>(params[2]);
    if (wid < 1 || wid > kRezeEzMaxWeapons) {
        LogNativeError(amx, "[ZE] Invalid Weapon ID (%d)", wid);
        return 0;
    }
    if (!EnsureHostBound() || !g_host) return 0;
    const char* model = ParamCount(params) >= 3 ? ReadAmxStr(amx, params[3], 0) : "";
    return static_cast<cell>(g_host->weapon_model_set(id, wid, 1, model));
}

cell Nat_RemoveUserViewModel(AMX* amx, cell* params) {
    const int id = static_cast<int>(params[1]);
    if (!RequireConnected(amx, id)) return 0;
    const int wid = static_cast<int>(params[2]);
    if (wid < 1 || wid > kRezeEzMaxWeapons) {
        LogNativeError(amx, "[ZE] Invalid Weapon ID (%d)", wid);
        return 0;
    }
    if (!EnsureHostBound() || !g_host) return 0;
    return static_cast<cell>(g_host->weapon_model_remove(id, wid, 0));
}

cell Nat_RemoveUserWeapModel(AMX* amx, cell* params) {
    const int id = static_cast<int>(params[1]);
    if (!RequireConnected(amx, id)) return 0;
    const int wid = static_cast<int>(params[2]);
    if (wid < 1 || wid > kRezeEzMaxWeapons) {
        LogNativeError(amx, "[ZE] Invalid Weapon ID (%d)", wid);
        return 0;
    }
    if (!EnsureHostBound() || !g_host) return 0;
    return static_cast<cell>(g_host->weapon_model_remove(id, wid, 1));
}

// ============================================================================
// Weapons Menu (ze_weapons_menu.inc)
// ============================================================================

cell Nat_AutoBuyEnabled(AMX* amx, cell* params) {
    const int id = static_cast<int>(params[1]);
    if (!RequireConnected(amx, id)) return 0;
    return CallHostInt("auto_buy_enabled", id);
}

cell Nat_SetAutoBuy(AMX* amx, cell* params) {
    const int id = static_cast<int>(params[1]);
    if (!RequireConnected(amx, id)) return 0;
    const int set = ParamCount(params) >= 2 ? (params[2] ? 1 : 0) : 0;
    return CallHostInt("set_auto_buy", id, set);
}

cell Nat_ShowWeaponsMenu(AMX* amx, cell* params) {
    const int id = static_cast<int>(params[1]);
    if (!RequireConnected(amx, id)) return 0;
    const int skipCheck = ParamCount(params) >= 2 ? (params[2] ? 1 : 0) : 0;
    return CallHostInt("show_weapons_menu", id, skipCheck);
}

const AMX_NATIVE_INFO kCoreNatives[] = {
    // Core
    {"ze_is_user_zombie", &Nat_IsUserZombie},
    {"ze_is_user_zombie_ex", &Nat_IsUserZombie},
    {"ze_set_user_human", &Nat_SetUserHuman},
    {"ze_set_user_zombie", &Nat_SetUserZombie},
    {"ze_is_last_human", &Nat_IsLastHuman},
    {"ze_is_last_zombie", &Nat_IsLastZombie},
    {"ze_force_set_user_human", &Nat_ForceSetUserHuman},
    {"ze_force_set_user_zombie", &Nat_ForceSetUserZombie},
    {"ze_set_user_speed", &Nat_SetUserSpeed},
    {"ze_reset_user_speed", &Nat_ResetUserSpeed},
    {"ze_round_end", &Nat_RoundEnd},
    {"ze_is_zombie_frozen", &Nat_IsZombieFrozen},
    {"ze_is_game_started", &Nat_IsGameStarted},
    {"ze_get_humans_number", &Nat_GetHumansNumber},
    {"ze_get_zombies_number", &Nat_GetZombiesNumber},
    // Knockback
    {"ze_set_zombie_knockback", &Nat_SetZombieKnockback},
    {"ze_get_zombie_knockback", &Nat_GetZombieKnockback},
    // Frags / Deaths
    {"ze_add_user_frags", &Nat_AddUserFrags},
    {"ze_add_user_deaths", &Nat_AddUserDeaths},
    // Coins
    {"ze_get_user_coins", &Nat_GetUserCoins},
    {"ze_set_user_coins", &Nat_SetUserCoins},
    {"ze_show_coins_message", &Nat_ShowCoinsMessage},
    // Levels
    {"ze_get_user_xp", &Nat_GetUserXp},
    {"ze_set_user_xp", &Nat_SetUserXp},
    {"ze_get_user_level", &Nat_GetUserLevel},
    {"ze_set_user_level", &Nat_SetUserLevel},
    {"ze_get_user_maxxp", &Nat_GetUserMaxXp},
    {"ze_set_user_maxxp", &Nat_SetUserMaxXp},
    {"ze_get_user_rank", &Nat_GetUserRank},
    // Frost / Fire
    {"ze_user_in_frost", &Nat_UserInFrost},
    {"ze_set_user_frost", &Nat_SetUserFrost},
    {"ze_set_user_frost_ex", &Nat_SetUserFrostEx},
    {"ze_user_in_fire", &Nat_UserInFire},
    {"ze_set_user_fire", &Nat_SetUserFire},
    {"ze_set_user_fire_ex", &Nat_SetUserFireEx},
    // Nemesis / Survivor
    {"ze_is_user_nemesis", &Nat_IsUserNemesis},
    {"ze_set_user_nemesis", &Nat_SetUserNemesis},
    {"ze_remove_user_nemesis", &Nat_RemoveUserNemesis},
    {"ze_is_user_survivor", &Nat_IsUserSurvivor},
    {"ze_set_user_survivor", &Nat_SetUserSurvivor},
    {"ze_remove_user_survivor", &Nat_RemoveUserSurvivor},
    // HUD
    {"ze_hud_info_set", &Nat_HudInfoSet},
    // Resources
    {"ze_res_ambience_register", &Nat_ResAmbienceRegister},
    {"ze_res_ambience_play", &Nat_ResAmbiencePlay},
    {"ze_res_ambx_register", &Nat_ResAmbxRegister},
    {"ze_res_ambx_play", &Nat_ResAmbxPlay},
    {"ze_res_menu_sound", &Nat_ResMenuSound},
    // Weapon Models API
    {"ze_set_user_view_model", &Nat_SetUserViewModel},
    {"ze_set_user_weap_model", &Nat_SetUserWeapModel},
    {"ze_remove_user_view_model", &Nat_RemoveUserViewModel},
    {"ze_remove_user_weap_model", &Nat_RemoveUserWeapModel},
    // Weapons Menu
    {"ze_auto_buy_enabled", &Nat_AutoBuyEnabled},
    {"ze_set_auto_buy", &Nat_SetAutoBuy},
    {"ze_show_weapons_menu", &Nat_ShowWeaponsMenu},
    {nullptr, nullptr},
};

} // namespace

const AMX_NATIVE_INFO* GetCoreNatives() {
    return kCoreNatives;
}

} // namespace reze::ez_amxx

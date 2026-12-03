#include "bridge_internal.h"

#include <cctype>
#include <cstring>

namespace reze::ez_amxx {

namespace {

cell CallHostInt(const char* op, int p1 = 0, int p2 = 0, int p3 = 0, float f1 = 0.0f, const char* s1 = "") {
    if (!EnsureHostBound() || !g_host) return 0;
    return static_cast<cell>(g_host->call_int(op, p1, p2, p3, f1, s1 ? s1 : ""));
}

bool RequireConnected(AMX* amx, int id) {
    if (!IsPlayerConnected(id)) {
        LogNativeError(amx, "[ZE] Player not on game (%d)", id);
        return false;
    }
    return true;
}

int ParseAmxxFlags(const char* flags) {
    if (!flags) return 0;
    int bits = 0;
    for (const unsigned char* p = reinterpret_cast<const unsigned char*>(flags); *p; ++p) {
        const int c = std::tolower(*p);
        if (c >= 'a' && c <= 'z') {
            bits |= (1 << (c - 'a'));
        }
    }
    return bits;
}

// ============================================================================
// Classic Zombie Escape 1.x Core, Movement, Combat & Audio (zombie_escape.inc)
// ============================================================================

cell Nat_GetRoundNumber(AMX* /*amx*/, cell* /*params*/) {
    return CallHostInt("get_round_number");
}

cell Nat_SetHumanSpeedFactor(AMX* amx, cell* params) {
    const int id = static_cast<int>(params[1]);
    if (!RequireConnected(amx, id)) return 0;
    return CallHostInt("set_user_speed", id, 1, 0, static_cast<float>(params[2]));
}

cell Nat_ResetHumanSpeed(AMX* amx, cell* params) {
    const int id = static_cast<int>(params[1]);
    if (!RequireConnected(amx, id)) return 0;
    return CallHostInt("reset_user_speed", id);
}

cell Nat_SetZombieSpeed(AMX* amx, cell* params) {
    const int id = static_cast<int>(params[1]);
    if (!RequireConnected(amx, id)) return 0;
    return CallHostInt("set_user_speed", id, 0, 0, static_cast<float>(params[2]));
}

cell Nat_ResetZombieSpeed(AMX* amx, cell* params) {
    const int id = static_cast<int>(params[1]);
    if (!RequireConnected(amx, id)) return 0;
    return CallHostInt("reset_user_speed", id);
}

cell Nat_GetUserKnockback(AMX* amx, cell* params) {
    const int id = static_cast<int>(params[1]);
    if (!RequireConnected(amx, id)) return -1;
    if (!EnsureHostBound() || !g_host) return -1;
    return static_cast<cell>(g_host->call_float("get_zombie_knockback", id, 0, 0.0f, ""));
}

cell Nat_SetUserKnockback(AMX* amx, cell* params) {
    const int id = static_cast<int>(params[1]);
    if (!RequireConnected(amx, id)) return 0;
    return CallHostInt("set_zombie_knockback", id, 0, 0, CellToFloat(params[2]));
}

cell Nat_ResetUserKnockback(AMX* amx, cell* params) {
    const int id = static_cast<int>(params[1]);
    if (!RequireConnected(amx, id)) return 0;
    return CallHostInt("reset_zombie_knockback", id);
}

cell Nat_SetUserGravity(AMX* amx, cell* params) {
    const int id = static_cast<int>(params[1]);
    if (!RequireConnected(amx, id)) return 0;
    return CallHostInt("set_user_gravity", id, static_cast<int>(params[2]));
}

cell Nat_ResetUserGravity(AMX* amx, cell* params) {
    const int id = static_cast<int>(params[1]);
    if (!RequireConnected(amx, id)) return 0;
    return CallHostInt("reset_user_gravity", id);
}

cell Nat_RemoveZombieFreezeMsg(AMX* /*amx*/, cell* /*params*/) {
    return 1;
}

cell Nat_GetEscapeCoins(AMX* amx, cell* params) {
    const int id = static_cast<int>(params[1]);
    if (!RequireConnected(amx, id)) return 0;
    return CallHostInt("get_user_coins", id);
}

cell Nat_SetEscapeCoins(AMX* amx, cell* params) {
    const int id = static_cast<int>(params[1]);
    if (!RequireConnected(amx, id)) return 0;
    return CallHostInt("set_user_coins", id, static_cast<int>(params[2]), 0);
}

cell Nat_GetEscapeLeaderId(AMX* /*amx*/, cell* /*params*/) {
    return CallHostInt("get_escape_leader_id");
}

cell Nat_StopModRendering(AMX* /*amx*/, cell* params) {
    const int id = static_cast<int>(params[1]);
    if (!IsPlayerConnected(id)) return 0;
    return CallHostInt("stop_mod_rendering", id, params[2] ? 1 : 0);
}

cell Nat_SetFireGrenade(AMX* amx, cell* params) {
    const int id = static_cast<int>(params[1]);
    if (!RequireConnected(amx, id)) return -1;
    return CallHostInt("legacy_set_fire_grenade", id, params[2] ? 1 : 0);
}

cell Nat_ZombieInFire(AMX* /*amx*/, cell* params) {
    const int id = static_cast<int>(params[1]);
    if (!IsPlayerConnected(id)) return -1;
    return CallHostInt("legacy_zombie_in_fire", id);
}

cell Nat_SetFrostGrenade(AMX* amx, cell* params) {
    const int id = static_cast<int>(params[1]);
    if (!RequireConnected(amx, id)) return -1;
    return CallHostInt("legacy_set_frost_grenade", id, params[2] ? 1 : 0);
}

cell Nat_ZombieInFrost(AMX* /*amx*/, cell* params) {
    const int id = static_cast<int>(params[1]);
    if (!IsPlayerConnected(id)) return -1;
    return CallHostInt("legacy_zombie_in_frost", id);
}

cell Nat_ZombieInMadness(AMX* /*amx*/, cell* params) {
    const int id = static_cast<int>(params[1]);
    if (!IsPlayerConnected(id)) return -1;
    return CallHostInt("zombie_in_madness", id);
}

// ============================================================================
// Classic ZE 1.x Extra Items Natives (zombie_escape.inc)
// ============================================================================

cell Nat_ShowItemsMenu(AMX* amx, cell* params) {
    const int id = static_cast<int>(params[1]);
    if (!IsPlayerConnected(id)) return 0;
    return CallHostInt("item_show_menu", id);
}

cell Nat_ForceBuyItem(AMX* amx, cell* params) {
    const int id = static_cast<int>(params[1]);
    if (!RequireConnected(amx, id) || !EnsureHostBound() || !g_host) return 0;
    const int itemId = static_cast<int>(params[2]);
    if (!g_host->item_is_valid(itemId)) return kZeItemWrong;
    const int ignoreCost = ParamCount(params) >= 3 ? (params[3] ? 1 : 0) : 0;
    return CallHostInt("item_force_buy", id, itemId, ignoreCost);
}

cell Nat_GetItemId(AMX* amx, cell* params) {
    if (!EnsureHostBound() || !g_host) return kZeItemWrong;
    return static_cast<cell>(g_host->item_get_index(ReadAmxStr(amx, params[1], 0)));
}

cell Nat_GetItemCost(AMX* /*amx*/, cell* params) {
    if (!EnsureHostBound() || !g_host) return kZeItemWrong;
    RezeEzItemRecord rec{};
    if (!g_host->item_get_info(static_cast<int>(params[1]), &rec)) return kZeItemWrong;
    return static_cast<cell>(rec.cost);
}

cell Nat_AddTextToItem(AMX* amx, cell* params) {
    if (!EnsureHostBound() || !g_host) return 0;
    const char* txt = ReadAmxStr(amx, params[1], 0);
    return static_cast<cell>(g_host->menu_add_text(kZeMenuTextItem, txt ? txt : ""));
}

cell Nat_GetItemLimit(AMX* /*amx*/, cell* params) {
    if (!EnsureHostBound() || !g_host) return kZeItemWrong;
    RezeEzItemRecord rec{};
    if (!g_host->item_get_info(static_cast<int>(params[1]), &rec)) return kZeItemWrong;
    return static_cast<cell>(rec.limit);
}

cell Nat_GetItemGlobalLimit(AMX* /*amx*/, cell* params) {
    if (!EnsureHostBound() || !g_host) return kZeItemWrong;
    RezeEzItemRecord rec{};
    if (!g_host->item_get_info(static_cast<int>(params[1]), &rec)) return kZeItemWrong;
    return static_cast<cell>(rec.globalLimit);
}

cell Nat_IsValidItemId(AMX* /*amx*/, cell* params) {
    if (!EnsureHostBound() || !g_host) return 0;
    return static_cast<cell>(g_host->item_is_valid(static_cast<int>(params[1])));
}

cell Nat_GetItemName(AMX* amx, cell* params) {
    if (!EnsureHostBound() || !g_host) return kZeItemWrong;
    RezeEzItemRecord rec{};
    if (!g_host->item_get_info(static_cast<int>(params[1]), &rec)) return kZeItemWrong;
    WriteAmxStr(amx, params[2], rec.name, static_cast<int>(params[3]));
    return 1;
}

cell Nat_SetItemLevel(AMX* /*amx*/, cell* params) {
    if (!EnsureHostBound() || !g_host) return kZeItemWrong;
    const int itemId = static_cast<int>(params[1]);
    if (!g_host->item_is_valid(itemId)) return kZeItemWrong;
    const int lvl = static_cast<int>(params[2]);
    if (lvl < 0) return 0;
    return static_cast<cell>(g_host->item_set_field(itemId, 2, lvl));
}

cell Nat_GetItemLevel(AMX* /*amx*/, cell* params) {
    if (!EnsureHostBound() || !g_host) return kZeItemWrong;
    RezeEzItemRecord rec{};
    if (!g_host->item_get_info(static_cast<int>(params[1]), &rec)) return kZeItemWrong;
    return static_cast<cell>(rec.level);
}

cell Nat_SetItemVip(AMX* amx, cell* params) {
    if (!EnsureHostBound() || !g_host) return kZeItemWrong;
    const int itemId = static_cast<int>(params[1]);
    if (!g_host->item_is_valid(itemId)) return kZeItemWrong;
    const int bits = ParseAmxxFlags(ReadAmxStr(amx, params[2], 0));
    return static_cast<cell>(g_host->item_set_field(itemId, 4, bits));
}

cell Nat_GetItemVip(AMX* /*amx*/, cell* params) {
    if (!EnsureHostBound() || !g_host) return kZeItemWrong;
    RezeEzItemRecord rec{};
    if (!g_host->item_get_info(static_cast<int>(params[1]), &rec)) return kZeItemWrong;
    return static_cast<cell>(rec.vipFlags);
}

// ============================================================================
// Classic ZE 1.x Weapons Menu & Sound Toggles (zombie_escape.inc)
// ============================================================================

cell Nat_ShowWeaponMenu(AMX* /*amx*/, cell* params) {
    const int id = static_cast<int>(params[1]);
    if (!IsPlayerConnected(id)) return 0;
    return CallHostInt("show_weapons_menu", id, 0);
}

cell Nat_IsAutoBuyEnabled(AMX* /*amx*/, cell* params) {
    const int id = static_cast<int>(params[1]);
    if (!IsPlayerConnected(id)) return -1;
    return CallHostInt("auto_buy_enabled", id);
}

cell Nat_DisableAutoBuy(AMX* /*amx*/, cell* params) {
    const int id = static_cast<int>(params[1]);
    if (!IsPlayerConnected(id)) return 0;
    return CallHostInt("set_auto_buy", id, 0);
}

cell Nat_SetStartingSounds(AMX* /*amx*/, cell* params) {
    const int id = static_cast<int>(params[1]);
    if (!IsPlayerConnected(id)) return 0;
    return CallHostInt("set_starting_sounds", id, params[2] ? 1 : 0);
}

cell Nat_IsStartingSoundsEnabled(AMX* /*amx*/, cell* params) {
    const int id = static_cast<int>(params[1]);
    if (!IsPlayerConnected(id)) return -1;
    return CallHostInt("is_starting_sounds_enabled", id);
}

cell Nat_SetAmbianceSounds(AMX* /*amx*/, cell* params) {
    const int id = static_cast<int>(params[1]);
    if (!IsPlayerConnected(id)) return 0;
    return CallHostInt("set_ambiance_sounds", id, params[2] ? 1 : 0);
}

cell Nat_IsAmbianceSoundsEnabled(AMX* /*amx*/, cell* params) {
    const int id = static_cast<int>(params[1]);
    if (!IsPlayerConnected(id)) return -1;
    return CallHostInt("is_ambiance_sounds_enabled", id);
}

// ============================================================================
// Classic ZE 1.x Weapon Models API (cs_weap_models_api.inc)
// ============================================================================

cell Nat_CsSetPlayerViewModel(AMX* amx, cell* params) {
    const int id = static_cast<int>(params[1]);
    if (!RequireConnected(amx, id) || !EnsureHostBound() || !g_host) return 0;
    const int wid = static_cast<int>(params[2]);
    if (wid < 1 || wid > kRezeEzMaxWeapons) return 0;
    return static_cast<cell>(g_host->weapon_model_set(id, wid, 0, ReadAmxStr(amx, params[3], 0)));
}

cell Nat_CsSetPlayerWeapModel(AMX* amx, cell* params) {
    const int id = static_cast<int>(params[1]);
    if (!RequireConnected(amx, id) || !EnsureHostBound() || !g_host) return 0;
    const int wid = static_cast<int>(params[2]);
    if (wid < 1 || wid > kRezeEzMaxWeapons) return 0;
    return static_cast<cell>(g_host->weapon_model_set(id, wid, 1, ReadAmxStr(amx, params[3], 0)));
}

cell Nat_CsResetPlayerViewModel(AMX* amx, cell* params) {
    const int id = static_cast<int>(params[1]);
    if (!RequireConnected(amx, id) || !EnsureHostBound() || !g_host) return 0;
    const int wid = static_cast<int>(params[2]);
    if (wid < 1 || wid > kRezeEzMaxWeapons) return 0;
    return static_cast<cell>(g_host->weapon_model_remove(id, wid, 0));
}

cell Nat_CsResetPlayerWeapModel(AMX* amx, cell* params) {
    const int id = static_cast<int>(params[1]);
    if (!RequireConnected(amx, id) || !EnsureHostBound() || !g_host) return 0;
    const int wid = static_cast<int>(params[2]);
    if (wid < 1 || wid > kRezeEzMaxWeapons) return 0;
    return static_cast<cell>(g_host->weapon_model_remove(id, wid, 1));
}

// ============================================================================
// Classic ZE 1.x VIP & Helper Addons (ze_vip.inc, ze_multijump.inc, ze_parachute.inc)
// ============================================================================

cell Nat_GetVipFlags(AMX* /*amx*/, cell* params) {
    const int id = static_cast<int>(params[1]);
    if (!IsPlayerConnected(id)) return (1 << 4); // VIP_Z
    return CallHostInt("get_vip_flags", id);
}

cell Nat_SetVipFlags(AMX* amx, cell* params) {
    const int id = static_cast<int>(params[1]);
    if (!RequireConnected(amx, id)) return 0;
    return CallHostInt("set_vip_flags", id, static_cast<int>(params[2]));
}

cell Nat_GiveUserMultijump(AMX* /*amx*/, cell* params) {
    const int id = static_cast<int>(params[1]);
    if (!IsPlayerConnected(id)) return 0;
    return CallHostInt("set_user_multijump", id, 1);
}

cell Nat_RemoveUserMultijump(AMX* /*amx*/, cell* params) {
    const int id = static_cast<int>(params[1]);
    if (!IsPlayerConnected(id)) return 0;
    return CallHostInt("set_user_multijump", id, 0);
}

cell Nat_GiveUserParachute(AMX* /*amx*/, cell* params) {
    const int id = static_cast<int>(params[1]);
    if (!IsPlayerConnected(id)) return 0;
    return CallHostInt("set_user_parachute", id, 1);
}

cell Nat_RemoveUserParachute(AMX* /*amx*/, cell* params) {
    const int id = static_cast<int>(params[1]);
    if (!IsPlayerConnected(id)) return 0;
    return CallHostInt("set_user_parachute", id, 0);
}

const AMX_NATIVE_INFO kLegacyNatives[] = {
    // Classic ZE 1.x Core / Movement / Combat
    {"ze_get_round_number", &Nat_GetRoundNumber},
    {"ze_set_human_speed_factor", &Nat_SetHumanSpeedFactor},
    {"ze_reset_human_speed", &Nat_ResetHumanSpeed},
    {"ze_set_zombie_speed", &Nat_SetZombieSpeed},
    {"ze_reset_zombie_speed", &Nat_ResetZombieSpeed},
    {"ze_get_user_knockback", &Nat_GetUserKnockback},
    {"ze_set_user_knockback", &Nat_SetUserKnockback},
    {"ze_reset_user_knockback", &Nat_ResetUserKnockback},
    {"ze_set_user_gravity", &Nat_SetUserGravity},
    {"ze_reset_user_gravity", &Nat_ResetUserGravity},
    {"ze_remove_zombie_freeze_msg", &Nat_RemoveZombieFreezeMsg},
    {"ze_get_escape_coins", &Nat_GetEscapeCoins},
    {"ze_set_escape_coins", &Nat_SetEscapeCoins},
    {"ze_get_escape_leader_id", &Nat_GetEscapeLeaderId},
    {"ze_stop_mod_rendering", &Nat_StopModRendering},
    {"ze_set_fire_grenade", &Nat_SetFireGrenade},
    {"ze_zombie_in_fire", &Nat_ZombieInFire},
    {"ze_set_frost_grenade", &Nat_SetFrostGrenade},
    {"ze_zombie_in_forst", &Nat_ZombieInFrost},
    {"ze_zombie_in_frost", &Nat_ZombieInFrost},
    {"ze_zombie_in_madness", &Nat_ZombieInMadness},
    // Classic ZE 1.x Extra Items
    {"ze_show_items_menu", &Nat_ShowItemsMenu},
    {"ze_force_buy_item", &Nat_ForceBuyItem},
    {"ze_get_item_id", &Nat_GetItemId},
    {"ze_get_item_cost", &Nat_GetItemCost},
    {"ze_add_text_to_item", &Nat_AddTextToItem},
    {"ze_get_item_limit", &Nat_GetItemLimit},
    {"ze_get_item_global_limit", &Nat_GetItemGlobalLimit},
    {"ze_is_valid_itemid", &Nat_IsValidItemId},
    {"ze_get_item_name", &Nat_GetItemName},
    {"ze_set_item_level", &Nat_SetItemLevel},
    {"ze_get_item_level", &Nat_GetItemLevel},
    {"ze_set_item_vip", &Nat_SetItemVip},
    {"ze_get_item_vip", &Nat_GetItemVip},
    // Classic ZE 1.x Weapons Menu & Sounds
    {"ze_show_weapon_menu", &Nat_ShowWeaponMenu},
    {"ze_is_auto_buy_enabled", &Nat_IsAutoBuyEnabled},
    {"ze_disable_auto_buy", &Nat_DisableAutoBuy},
    {"ze_set_starting_sounds", &Nat_SetStartingSounds},
    {"ze_is_starting_sounds_enabled", &Nat_IsStartingSoundsEnabled},
    {"ze_set_ambiance_sounds", &Nat_SetAmbianceSounds},
    {"ze_is_ambiance_sounds_enabled", &Nat_IsAmbianceSoundsEnabled},
    // Classic cs_weap_models_api.inc
    {"cs_set_player_view_model", &Nat_CsSetPlayerViewModel},
    {"cs_set_player_weap_model", &Nat_CsSetPlayerWeapModel},
    {"cs_reset_player_view_model", &Nat_CsResetPlayerViewModel},
    {"cs_reset_player_weap_model", &Nat_CsResetPlayerWeapModel},
    // Classic ze_vip.inc / ze_multijump.inc / ze_parachute.inc
    {"ze_get_vip_flags", &Nat_GetVipFlags},
    {"ze_set_vip_flags", &Nat_SetVipFlags},
    {"ze_give_user_multijump", &Nat_GiveUserMultijump},
    {"ze_remove_user_multijump", &Nat_RemoveUserMultijump},
    {"ze_give_user_parachute", &Nat_GiveUserParachute},
    {"ze_remove_user_parachute", &Nat_RemoveUserParachute},
    {nullptr, nullptr},
};

} // namespace

const AMX_NATIVE_INFO* GetLegacyNatives() {
    return kLegacyNatives;
}

} // namespace reze::ez_amxx

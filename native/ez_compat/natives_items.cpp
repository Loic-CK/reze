#include "bridge_internal.h"

namespace reze::ez_amxx {

namespace {

cell Nat_ItemRegister(AMX* amx, cell* params) {
    if (!EnsureHostBound() || !g_host) return kZeItemWrong;
    const char* name = ReadAmxStr(amx, params[1], 0);
    const int cost = static_cast<int>(params[2]);
    const int limit = ParamCount(params) >= 3 ? static_cast<int>(params[3]) : 0;
    const int id = g_host->item_register(name, cost, limit, 0, 0);
    if (id == kZeItemWrong) {
        LogNativeError(amx, "[ZE] Failed to register extra item", 0);
    }
    return static_cast<cell>(id);
}

cell Nat_ItemRegisterEx(AMX* amx, cell* params) {
    if (!EnsureHostBound() || !g_host) return kZeItemWrong;
    const int n = ParamCount(params);
    const char* name = ReadAmxStr(amx, params[1], 0);
    const int cost = n >= 2 ? static_cast<int>(params[2]) : 0;
    const int limit = n >= 3 ? static_cast<int>(params[3]) : 0;
    const int level = n >= 4 ? static_cast<int>(params[4]) : 0;
    const int glimit = n >= 5 ? static_cast<int>(params[5]) : 0;
    const int id = g_host->item_register(name, cost, limit, level, glimit);
    if (id == kZeItemWrong) {
        LogNativeError(amx, "[ZE] Failed to register extra item (ex)", 0);
    }
    return static_cast<cell>(id);
}

cell Nat_ItemIsValid(AMX* /*amx*/, cell* params) {
    if (!EnsureHostBound() || !g_host) return 0;
    return static_cast<cell>(g_host->item_is_valid(static_cast<int>(params[1])));
}

cell Nat_ItemGetName(AMX* amx, cell* params) {
    if (!EnsureHostBound() || !g_host) return 0;
    const int itemId = static_cast<int>(params[1]);
    RezeEzItemRecord rec{};
    if (!g_host->item_get_info(itemId, &rec)) {
        LogNativeError(amx, "[ZE] Invalid Item id (%d)", itemId);
        return 0;
    }
    return static_cast<cell>(WriteAmxStr(amx, params[2], rec.name, static_cast<int>(params[3])));
}

cell Nat_ItemGetCost(AMX* amx, cell* params) {
    if (!EnsureHostBound() || !g_host) return kZeItemWrong;
    const int itemId = static_cast<int>(params[1]);
    RezeEzItemRecord rec{};
    if (!g_host->item_get_info(itemId, &rec)) {
        LogNativeError(amx, "[ZE] Invalid Item id (%d)", itemId);
        return kZeItemWrong;
    }
    return static_cast<cell>(rec.cost);
}

cell Nat_ItemGetLimit(AMX* amx, cell* params) {
    if (!EnsureHostBound() || !g_host) return kZeItemWrong;
    const int itemId = static_cast<int>(params[1]);
    RezeEzItemRecord rec{};
    if (!g_host->item_get_info(itemId, &rec)) {
        LogNativeError(amx, "[ZE] Invalid Item id (%d)", itemId);
        return kZeItemWrong;
    }
    return static_cast<cell>(rec.limit);
}

cell Nat_ItemGetLevel(AMX* amx, cell* params) {
    if (!EnsureHostBound() || !g_host) return kZeItemWrong;
    const int itemId = static_cast<int>(params[1]);
    RezeEzItemRecord rec{};
    if (!g_host->item_get_info(itemId, &rec)) {
        LogNativeError(amx, "[ZE] Invalid Item id (%d)", itemId);
        return kZeItemWrong;
    }
    return static_cast<cell>(rec.level);
}

cell Nat_ItemGetGLimit(AMX* amx, cell* params) {
    if (!EnsureHostBound() || !g_host) return kZeItemWrong;
    const int itemId = static_cast<int>(params[1]);
    RezeEzItemRecord rec{};
    if (!g_host->item_get_info(itemId, &rec)) {
        LogNativeError(amx, "[ZE] Invalid Item id (%d)", itemId);
        return kZeItemWrong;
    }
    return static_cast<cell>(rec.globalLimit);
}

cell Nat_ItemGetNumPur(AMX* amx, cell* params) {
    const int id = static_cast<int>(params[1]);
    if (!IsPlayerConnected(id)) {
        LogNativeError(amx, "[ZE] Player not on game (%d)", id);
        return -1;
    }
    if (!EnsureHostBound() || !g_host) return 0;
    return static_cast<cell>(g_host->item_get_purchases(id));
}

cell Nat_ItemGetIndex(AMX* amx, cell* params) {
    if (!EnsureHostBound() || !g_host) return kZeItemWrong;
    const char* name = ReadAmxStr(amx, params[1], 0);
    if (!name || !name[0]) {
        LogNativeError(amx, "[ZE] Can't search item index without name!", 0);
        return kZeItemWrong;
    }
    return static_cast<cell>(g_host->item_get_index(name));
}

cell Nat_ItemAddText(AMX* amx, cell* params) {
    if (!EnsureHostBound() || !g_host) return 0;
    int len = 0;
    const char* text = g_amxx.formatAmxString ? g_amxx.formatAmxString(amx, params, 1, &len) : ReadAmxStr(amx, params[1], 0);
    return static_cast<cell>(g_host->menu_add_text(kZeMenuTextItem, text ? text : ""));
}

cell Nat_ItemForceBuy(AMX* amx, cell* params) {
    const int id = static_cast<int>(params[1]);
    if (!IsPlayerConnected(id)) {
        LogNativeError(amx, "[ZE] Player not on game (%d)", id);
        return 0;
    }
    if (!EnsureHostBound() || !g_host) return 0;
    const int itemId = static_cast<int>(params[2]);
    if (!g_host->item_is_valid(itemId)) {
        LogNativeError(amx, "[ZE] Invalid Item id (%d)", itemId);
        return 0;
    }
    const int ignoreCost = ParamCount(params) >= 3 ? (params[3] ? 1 : 0) : 0;
    return static_cast<cell>(g_host->call_int("item_force_buy", id, itemId, ignoreCost, 0.0f, ""));
}

cell Nat_ItemSetName(AMX* amx, cell* params) {
    if (!EnsureHostBound() || !g_host) return 0;
    const int itemId = static_cast<int>(params[1]);
    const char* name = ReadAmxStr(amx, params[2], 0);
    const int written = g_host->item_set_name(itemId, name);
    if (written == 0) {
        LogNativeError(amx, "[ZE] Failed to set item name (%d)", itemId);
    }
    return static_cast<cell>(written);
}

cell Nat_ItemSetCost(AMX* amx, cell* params) {
    if (!EnsureHostBound() || !g_host) return 0;
    const int itemId = static_cast<int>(params[1]);
    if (!g_host->item_set_field(itemId, 0, static_cast<int>(params[2]))) {
        LogNativeError(amx, "[ZE] Invalid Item id (%d)", itemId);
        return 0;
    }
    return 1;
}

cell Nat_ItemSetLimit(AMX* amx, cell* params) {
    if (!EnsureHostBound() || !g_host) return 0;
    const int itemId = static_cast<int>(params[1]);
    if (!g_host->item_set_field(itemId, 1, static_cast<int>(params[2]))) {
        LogNativeError(amx, "[ZE] Invalid Item id (%d)", itemId);
        return 0;
    }
    return 1;
}

cell Nat_ItemSetLevel(AMX* amx, cell* params) {
    if (!EnsureHostBound() || !g_host) return 0;
    const int itemId = static_cast<int>(params[1]);
    if (!g_host->item_set_field(itemId, 2, static_cast<int>(params[2]))) {
        LogNativeError(amx, "[ZE] Invalid Item id (%d)", itemId);
        return 0;
    }
    return 1;
}

cell Nat_ItemSetGLimit(AMX* amx, cell* params) {
    if (!EnsureHostBound() || !g_host) return 0;
    const int itemId = static_cast<int>(params[1]);
    if (!g_host->item_set_field(itemId, 3, static_cast<int>(params[2]))) {
        LogNativeError(amx, "[ZE] Invalid Item id (%d)", itemId);
        return 0;
    }
    return 1;
}

cell Nat_ItemSetNumPur(AMX* amx, cell* params) {
    const int id = static_cast<int>(params[1]);
    if (!IsPlayerConnected(id)) {
        LogNativeError(amx, "[ZE] Player not on game (%d)", id);
        return 0;
    }
    if (!EnsureHostBound() || !g_host) return 0;
    const int val = static_cast<int>(params[2]);
    const int add = ParamCount(params) >= 3 ? (params[3] ? 1 : 0) : 0;
    return static_cast<cell>(g_host->item_set_purchases(id, val, add));
}

cell Nat_ItemShowMenu(AMX* amx, cell* params) {
    const int id = static_cast<int>(params[1]);
    if (!IsPlayerConnected(id)) {
        LogNativeError(amx, "[ZE] Player not on game (%d)", id);
        return 0;
    }
    if (!EnsureHostBound() || !g_host) return 0;
    return static_cast<cell>(g_host->call_int("item_show_menu", id, 0, 0, 0.0f, ""));
}

const AMX_NATIVE_INFO kItemNatives[] = {
    {"ze_item_register", &Nat_ItemRegister},
    {"ze_register_item", &Nat_ItemRegister},
    {"ze_item_register_ex", &Nat_ItemRegisterEx},
    {"ze_item_get_name", &Nat_ItemGetName},
    {"ze_item_get_cost", &Nat_ItemGetCost},
    {"ze_item_get_limit", &Nat_ItemGetLimit},
    {"ze_item_get_level", &Nat_ItemGetLevel},
    {"ze_item_get_glimit", &Nat_ItemGetGLimit},
    {"ze_item_get_num_pur", &Nat_ItemGetNumPur},
    {"ze_item_get_index", &Nat_ItemGetIndex},
    {"ze_item_add_text", &Nat_ItemAddText},
    {"ze_item_force_buy", &Nat_ItemForceBuy},
    {"ze_item_is_valid", &Nat_ItemIsValid},
    {"ze_item_set_name", &Nat_ItemSetName},
    {"ze_item_set_cost", &Nat_ItemSetCost},
    {"ze_item_set_limit", &Nat_ItemSetLimit},
    {"ze_item_set_level", &Nat_ItemSetLevel},
    {"ze_item_set_glimit", &Nat_ItemSetGLimit},
    {"ze_item_set_num_pur", &Nat_ItemSetNumPur},
    {"ze_item_show_menu", &Nat_ItemShowMenu},
    {nullptr, nullptr},
};

} // namespace

const AMX_NATIVE_INFO* GetItemNatives() {
    return kItemNatives;
}

} // namespace reze::ez_amxx

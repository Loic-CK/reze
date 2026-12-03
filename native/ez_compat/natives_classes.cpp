#include "bridge_internal.h"

#include <algorithm>
#include <cstring>

namespace reze::ez_amxx {

namespace {

void CopyField(char* dst, size_t cap, const char* src) {
    if (!dst || cap == 0) return;
    if (!src) {
        dst[0] = '\0';
        return;
    }
    const size_t n = std::min(std::strlen(src), cap - 1);
    if (n > 0) std::memcpy(dst, src, n);
    dst[n] = '\0';
}

bool RequireConnected(AMX* amx, int id) {
    if (!IsPlayerConnected(id)) {
        LogNativeError(amx, "[ZE] Player not on game (%d)", id);
        return false;
    }
    return true;
}

// ============================================================================
// Human Classes (ze_class_human.inc)
// ============================================================================

cell Nat_HClassRegister(AMX* amx, cell* params) {
    if (!EnsureHostBound() || !g_host) return kZeClassInvalid;
    const int n = ParamCount(params);
    RezeEzHumanClassRecord rec{};
    CopyField(rec.name, sizeof(rec.name), ReadAmxStr(amx, params[1], 0));
    CopyField(rec.desc, sizeof(rec.desc), n >= 2 ? ReadAmxStr(amx, params[2], 1) : "");
    CopyField(rec.model, sizeof(rec.model), n >= 3 ? ReadAmxStr(amx, params[3], 2) : "");
    rec.health = n >= 4 ? CellToFloat(params[4]) : 100.0f;
    rec.armor = n >= 5 ? CellToFloat(params[5]) : 0.0f;
    rec.speedFactor = (n >= 6 && params[6]) ? 1 : 0;
    rec.speed = n >= 7 ? CellToFloat(params[7]) : 0.0f;
    rec.gravity = n >= 8 ? CellToFloat(params[8]) : 800.0f;
    rec.level = n >= 9 ? static_cast<int>(params[9]) : 0;
    const int id = g_host->hclass_register(&rec);
    if (id == kZeClassInvalid) LogNativeError(amx, "[ZE] Failed to register human class", 0);
    return static_cast<cell>(id);
}

cell Nat_HClassGetCurrent(AMX* amx, cell* params) {
    const int id = static_cast<int>(params[1]);
    if (!RequireConnected(amx, id) || !EnsureHostBound() || !g_host) return kZeClassInvalid;
    return static_cast<cell>(g_host->call_int("hclass_get_current", id, 0, 0, 0.0f, ""));
}

cell Nat_HClassGetNext(AMX* amx, cell* params) {
    const int id = static_cast<int>(params[1]);
    if (!RequireConnected(amx, id) || !EnsureHostBound() || !g_host) return kZeClassInvalid;
    return static_cast<cell>(g_host->call_int("hclass_get_next", id, 0, 0, 0.0f, ""));
}

cell Nat_HClassIsValid(AMX* /*amx*/, cell* params) {
    if (!EnsureHostBound() || !g_host) return 0;
    return static_cast<cell>(g_host->hclass_is_valid(static_cast<int>(params[1])));
}

cell Nat_HClassGetStr(AMX* amx, cell* params, int which) {
    if (!EnsureHostBound() || !g_host) return 0;
    const int cid = static_cast<int>(params[1]);
    RezeEzHumanClassRecord rec{};
    if (!g_host->hclass_get_info(cid, &rec)) {
        LogNativeError(amx, "[ZE] Invalid Human Class ID (%d)", cid);
        return 0;
    }
    const char* src = (which == 0) ? rec.name : (which == 1 ? rec.desc : rec.model);
    return static_cast<cell>(WriteAmxStr(amx, params[2], src, static_cast<int>(params[3])));
}

cell Nat_HClassGetName(AMX* amx, cell* p) { return Nat_HClassGetStr(amx, p, 0); }
cell Nat_HClassGetDesc(AMX* amx, cell* p) { return Nat_HClassGetStr(amx, p, 1); }
cell Nat_HClassGetModel(AMX* amx, cell* p) { return Nat_HClassGetStr(amx, p, 2); }

cell Nat_HClassGetHealth(AMX* amx, cell* params) {
    if (!EnsureHostBound() || !g_host) return FloatToCell(-1.0f);
    RezeEzHumanClassRecord rec{};
    if (!g_host->hclass_get_info(static_cast<int>(params[1]), &rec)) {
        LogNativeError(amx, "[ZE] Invalid Human Class ID (%d)", static_cast<int>(params[1]));
        return FloatToCell(-1.0f);
    }
    return FloatToCell(rec.health);
}

cell Nat_HClassGetArmor(AMX* amx, cell* params) {
    if (!EnsureHostBound() || !g_host) return FloatToCell(-1.0f);
    RezeEzHumanClassRecord rec{};
    if (!g_host->hclass_get_info(static_cast<int>(params[1]), &rec)) {
        LogNativeError(amx, "[ZE] Invalid Human Class ID (%d)", static_cast<int>(params[1]));
        return FloatToCell(-1.0f);
    }
    return FloatToCell(rec.armor);
}

cell Nat_HClassIsSpeedFactor(AMX* amx, cell* params) {
    if (!EnsureHostBound() || !g_host) return kZeClassInvalid;
    RezeEzHumanClassRecord rec{};
    if (!g_host->hclass_get_info(static_cast<int>(params[1]), &rec)) {
        LogNativeError(amx, "[ZE] Invalid Human Class ID (%d)", static_cast<int>(params[1]));
        return kZeClassInvalid;
    }
    return static_cast<cell>(rec.speedFactor ? 1 : 0);
}

cell Nat_HClassGetSpeed(AMX* amx, cell* params) {
    if (!EnsureHostBound() || !g_host) return FloatToCell(-1.0f);
    RezeEzHumanClassRecord rec{};
    if (!g_host->hclass_get_info(static_cast<int>(params[1]), &rec)) {
        LogNativeError(amx, "[ZE] Invalid Human Class ID (%d)", static_cast<int>(params[1]));
        return FloatToCell(-1.0f);
    }
    return FloatToCell(rec.speed);
}

cell Nat_HClassGetGravity(AMX* amx, cell* params) {
    if (!EnsureHostBound() || !g_host) return FloatToCell(-1.0f);
    RezeEzHumanClassRecord rec{};
    if (!g_host->hclass_get_info(static_cast<int>(params[1]), &rec)) {
        LogNativeError(amx, "[ZE] Invalid Human Class ID (%d)", static_cast<int>(params[1]));
        return FloatToCell(-1.0f);
    }
    return FloatToCell(rec.gravity);
}

cell Nat_HClassGetLevel(AMX* amx, cell* params) {
    if (!EnsureHostBound() || !g_host) return kZeClassInvalid;
    RezeEzHumanClassRecord rec{};
    if (!g_host->hclass_get_info(static_cast<int>(params[1]), &rec)) {
        LogNativeError(amx, "[ZE] Invalid Human Class ID (%d)", static_cast<int>(params[1]));
        return kZeClassInvalid;
    }
    return static_cast<cell>(rec.level);
}

cell Nat_HClassGetIndex(AMX* amx, cell* params) {
    if (!EnsureHostBound() || !g_host) return kZeClassInvalid;
    return static_cast<cell>(g_host->hclass_get_index(ReadAmxStr(amx, params[1], 0)));
}

cell Nat_HClassSetCurrent(AMX* amx, cell* params) {
    const int id = static_cast<int>(params[1]);
    if (!RequireConnected(amx, id) || !EnsureHostBound() || !g_host) return 0;
    const int cid = static_cast<int>(params[2]);
    if (!g_host->hclass_is_valid(cid)) {
        LogNativeError(amx, "[ZE] Invalid Human Class ID (%d)", cid);
        return 0;
    }
    const int cure = ParamCount(params) >= 3 ? (params[3] ? 1 : 0) : 0;
    return static_cast<cell>(g_host->call_int("hclass_set_current", id, cid, cure, 0.0f, ""));
}

cell Nat_HClassSetNext(AMX* amx, cell* params) {
    const int id = static_cast<int>(params[1]);
    if (!RequireConnected(amx, id) || !EnsureHostBound() || !g_host) return 0;
    const int cid = static_cast<int>(params[2]);
    if (!g_host->hclass_is_valid(cid)) {
        LogNativeError(amx, "[ZE] Invalid Human Class ID (%d)", cid);
        return 0;
    }
    return static_cast<cell>(g_host->call_int("hclass_set_next", id, cid, 0, 0.0f, ""));
}

cell Nat_HClassSetName(AMX* amx, cell* p) {
    return (EnsureHostBound() && g_host) ? g_host->hclass_set_str(static_cast<int>(p[1]), 0, ReadAmxStr(amx, p[2], 0)) : 0;
}
cell Nat_HClassSetDesc(AMX* amx, cell* p) {
    return (EnsureHostBound() && g_host) ? g_host->hclass_set_str(static_cast<int>(p[1]), 1, ReadAmxStr(amx, p[2], 0)) : 0;
}
cell Nat_HClassSetHealth(AMX* /*amx*/, cell* p) {
    return (EnsureHostBound() && g_host) ? g_host->hclass_set_num(static_cast<int>(p[1]), 0, CellToFloat(p[2])) : 0;
}
cell Nat_HClassSetArmor(AMX* /*amx*/, cell* p) {
    return (EnsureHostBound() && g_host) ? g_host->hclass_set_num(static_cast<int>(p[1]), 1, CellToFloat(p[2])) : 0;
}
cell Nat_HClassSetSpeedFactor(AMX* /*amx*/, cell* p) {
    const float sf = (ParamCount(p) >= 2 ? p[2] : 1) ? 1.0f : 0.0f;
    return (EnsureHostBound() && g_host) ? g_host->hclass_set_num(static_cast<int>(p[1]), 2, sf) : 0;
}
cell Nat_HClassSetSpeed(AMX* /*amx*/, cell* p) {
    return (EnsureHostBound() && g_host) ? g_host->hclass_set_num(static_cast<int>(p[1]), 3, CellToFloat(p[2])) : 0;
}
cell Nat_HClassSetGravity(AMX* /*amx*/, cell* p) {
    return (EnsureHostBound() && g_host) ? g_host->hclass_set_num(static_cast<int>(p[1]), 4, CellToFloat(p[2])) : 0;
}
cell Nat_HClassSetLevel(AMX* /*amx*/, cell* p) {
    return (EnsureHostBound() && g_host) ? g_host->hclass_set_num(static_cast<int>(p[1]), 5, static_cast<float>(p[2])) : 0;
}

cell Nat_HClassAddText(AMX* amx, cell* params) {
    if (!EnsureHostBound() || !g_host) return 0;
    int len = 0;
    const char* txt = g_amxx.formatAmxString ? g_amxx.formatAmxString(amx, params, 1, &len) : ReadAmxStr(amx, params[1], 0);
    return static_cast<cell>(g_host->menu_add_text(kZeMenuTextHClass, txt ? txt : ""));
}

cell Nat_HClassShowMenu(AMX* amx, cell* params) {
    const int id = static_cast<int>(params[1]);
    if (!RequireConnected(amx, id) || !EnsureHostBound() || !g_host) return 0;
    return static_cast<cell>(g_host->call_int("hclass_show_menu", id, 0, 0, 0.0f, ""));
}

// ============================================================================
// Zombie Classes (ze_class_zombie.inc)
// ============================================================================

cell Nat_ZClassRegister(AMX* amx, cell* params) {
    if (!EnsureHostBound() || !g_host) return kZeClassInvalid;
    const int n = ParamCount(params);
    RezeEzZombieClassRecord rec{};
    CopyField(rec.name, sizeof(rec.name), ReadAmxStr(amx, params[1], 0));
    CopyField(rec.desc, sizeof(rec.desc), n >= 2 ? ReadAmxStr(amx, params[2], 1) : "");
    CopyField(rec.model, sizeof(rec.model), n >= 3 ? ReadAmxStr(amx, params[3], 2) : "");
    CopyField(rec.melee, sizeof(rec.melee), n >= 4 ? ReadAmxStr(amx, params[4], 3) : "");
    rec.health = n >= 5 ? CellToFloat(params[5]) : 10000.0f;
    rec.speed = n >= 6 ? CellToFloat(params[6]) : 300.0f;
    rec.gravity = n >= 7 ? CellToFloat(params[7]) : 640.0f;
    rec.knockback = n >= 8 ? CellToFloat(params[8]) : 200.0f;
    rec.level = n >= 9 ? static_cast<int>(params[9]) : 0;
    const int id = g_host->zclass_register(&rec);
    if (id == kZeClassInvalid) LogNativeError(amx, "[ZE] Failed to register zombie class", 0);
    return static_cast<cell>(id);
}

cell Nat_ZClassGetCurrent(AMX* amx, cell* params) {
    const int id = static_cast<int>(params[1]);
    if (!RequireConnected(amx, id) || !EnsureHostBound() || !g_host) return kZeClassInvalid;
    return static_cast<cell>(g_host->call_int("zclass_get_current", id, 0, 0, 0.0f, ""));
}

cell Nat_ZClassGetNext(AMX* amx, cell* params) {
    const int id = static_cast<int>(params[1]);
    if (!RequireConnected(amx, id) || !EnsureHostBound() || !g_host) return kZeClassInvalid;
    return static_cast<cell>(g_host->call_int("zclass_get_next", id, 0, 0, 0.0f, ""));
}

cell Nat_ZClassIsValid(AMX* /*amx*/, cell* params) {
    if (!EnsureHostBound() || !g_host) return 0;
    return static_cast<cell>(g_host->zclass_is_valid(static_cast<int>(params[1])));
}

cell Nat_ZClassGetStr(AMX* amx, cell* params, int which) {
    if (!EnsureHostBound() || !g_host) return 0;
    const int cid = static_cast<int>(params[1]);
    RezeEzZombieClassRecord rec{};
    if (!g_host->zclass_get_info(cid, &rec)) {
        LogNativeError(amx, "[ZE] Invalid Zombie Class ID (%d)", cid);
        return 0;
    }
    const char* src = (which == 0) ? rec.name : (which == 1 ? rec.desc : (which == 2 ? rec.model : rec.melee));
    return static_cast<cell>(WriteAmxStr(amx, params[2], src, static_cast<int>(params[3])));
}

cell Nat_ZClassGetName(AMX* amx, cell* p) { return Nat_ZClassGetStr(amx, p, 0); }
cell Nat_ZClassGetDesc(AMX* amx, cell* p) { return Nat_ZClassGetStr(amx, p, 1); }
cell Nat_ZClassGetModel(AMX* amx, cell* p) { return Nat_ZClassGetStr(amx, p, 2); }
cell Nat_ZClassGetMelee(AMX* amx, cell* p) { return Nat_ZClassGetStr(amx, p, 3); }

cell Nat_ZClassGetHealth(AMX* amx, cell* params) {
    if (!EnsureHostBound() || !g_host) return FloatToCell(-1.0f);
    RezeEzZombieClassRecord rec{};
    if (!g_host->zclass_get_info(static_cast<int>(params[1]), &rec)) {
        LogNativeError(amx, "[ZE] Invalid Zombie Class ID (%d)", static_cast<int>(params[1]));
        return FloatToCell(-1.0f);
    }
    return FloatToCell(rec.health);
}

cell Nat_ZClassGetSpeed(AMX* amx, cell* params) {
    if (!EnsureHostBound() || !g_host) return FloatToCell(-1.0f);
    RezeEzZombieClassRecord rec{};
    if (!g_host->zclass_get_info(static_cast<int>(params[1]), &rec)) {
        LogNativeError(amx, "[ZE] Invalid Zombie Class ID (%d)", static_cast<int>(params[1]));
        return FloatToCell(-1.0f);
    }
    return FloatToCell(rec.speed);
}

cell Nat_ZClassGetGravity(AMX* amx, cell* params) {
    if (!EnsureHostBound() || !g_host) return FloatToCell(-1.0f);
    RezeEzZombieClassRecord rec{};
    if (!g_host->zclass_get_info(static_cast<int>(params[1]), &rec)) {
        LogNativeError(amx, "[ZE] Invalid Zombie Class ID (%d)", static_cast<int>(params[1]));
        return FloatToCell(-1.0f);
    }
    return FloatToCell(rec.gravity);
}

cell Nat_ZClassGetKnockback(AMX* amx, cell* params) {
    if (!EnsureHostBound() || !g_host) return FloatToCell(-1.0f);
    RezeEzZombieClassRecord rec{};
    if (!g_host->zclass_get_info(static_cast<int>(params[1]), &rec)) {
        LogNativeError(amx, "[ZE] Invalid Zombie Class ID (%d)", static_cast<int>(params[1]));
        return FloatToCell(-1.0f);
    }
    return FloatToCell(rec.knockback);
}

cell Nat_ZClassGetLevel(AMX* amx, cell* params) {
    if (!EnsureHostBound() || !g_host) return kZeClassInvalid;
    RezeEzZombieClassRecord rec{};
    if (!g_host->zclass_get_info(static_cast<int>(params[1]), &rec)) {
        LogNativeError(amx, "[ZE] Invalid Zombie Class ID (%d)", static_cast<int>(params[1]));
        return kZeClassInvalid;
    }
    return static_cast<cell>(rec.level);
}

cell Nat_ZClassGetIndex(AMX* amx, cell* params) {
    if (!EnsureHostBound() || !g_host) return kZeClassInvalid;
    return static_cast<cell>(g_host->zclass_get_index(ReadAmxStr(amx, params[1], 0)));
}

cell Nat_ZClassSetCurrent(AMX* amx, cell* params) {
    const int id = static_cast<int>(params[1]);
    if (!RequireConnected(amx, id) || !EnsureHostBound() || !g_host) return 0;
    const int cid = static_cast<int>(params[2]);
    if (!g_host->zclass_is_valid(cid)) {
        LogNativeError(amx, "[ZE] Invalid Zombie Class ID (%d)", cid);
        return 0;
    }
    const int infect = ParamCount(params) >= 3 ? (params[3] ? 1 : 0) : 0;
    return static_cast<cell>(g_host->call_int("zclass_set_current", id, cid, infect, 0.0f, ""));
}

cell Nat_ZClassSetNext(AMX* amx, cell* params) {
    const int id = static_cast<int>(params[1]);
    if (!RequireConnected(amx, id) || !EnsureHostBound() || !g_host) return 0;
    const int cid = static_cast<int>(params[2]);
    if (!g_host->zclass_is_valid(cid)) {
        LogNativeError(amx, "[ZE] Invalid Zombie Class ID (%d)", cid);
        return 0;
    }
    return static_cast<cell>(g_host->call_int("zclass_set_next", id, cid, 0, 0.0f, ""));
}

cell Nat_ZClassSetName(AMX* amx, cell* p) {
    return (EnsureHostBound() && g_host) ? g_host->zclass_set_str(static_cast<int>(p[1]), 0, ReadAmxStr(amx, p[2], 0)) : 0;
}
cell Nat_ZClassSetDesc(AMX* amx, cell* p) {
    return (EnsureHostBound() && g_host) ? g_host->zclass_set_str(static_cast<int>(p[1]), 1, ReadAmxStr(amx, p[2], 0)) : 0;
}
cell Nat_ZClassSetHealth(AMX* /*amx*/, cell* p) {
    return (EnsureHostBound() && g_host) ? g_host->zclass_set_num(static_cast<int>(p[1]), 0, CellToFloat(p[2])) : 0;
}
cell Nat_ZClassSetSpeed(AMX* /*amx*/, cell* p) {
    return (EnsureHostBound() && g_host) ? g_host->zclass_set_num(static_cast<int>(p[1]), 1, CellToFloat(p[2])) : 0;
}
cell Nat_ZClassSetGravity(AMX* /*amx*/, cell* p) {
    return (EnsureHostBound() && g_host) ? g_host->zclass_set_num(static_cast<int>(p[1]), 2, CellToFloat(p[2])) : 0;
}
cell Nat_ZClassSetKnockback(AMX* /*amx*/, cell* p) {
    return (EnsureHostBound() && g_host) ? g_host->zclass_set_num(static_cast<int>(p[1]), 3, CellToFloat(p[2])) : 0;
}
cell Nat_ZClassSetLevel(AMX* /*amx*/, cell* p) {
    return (EnsureHostBound() && g_host) ? g_host->zclass_set_num(static_cast<int>(p[1]), 4, static_cast<float>(p[2])) : 0;
}

cell Nat_ZClassAddText(AMX* amx, cell* params) {
    if (!EnsureHostBound() || !g_host) return 0;
    int len = 0;
    const char* txt = g_amxx.formatAmxString ? g_amxx.formatAmxString(amx, params, 1, &len) : ReadAmxStr(amx, params[1], 0);
    return static_cast<cell>(g_host->menu_add_text(kZeMenuTextZClass, txt ? txt : ""));
}

cell Nat_ZClassShowMenu(AMX* amx, cell* params) {
    const int id = static_cast<int>(params[1]);
    if (!RequireConnected(amx, id) || !EnsureHostBound() || !g_host) return 0;
    return static_cast<cell>(g_host->call_int("zclass_show_menu", id, 0, 0, 0.0f, ""));
}

// ============================================================================
// Gamemodes (ze_gamemodes.inc)
// ============================================================================

cell Nat_GamemodeRegister(AMX* amx, cell* params) {
    if (!EnsureHostBound() || !g_host) return kZeGameInvalid;
    const int id = g_host->gamemode_register(ReadAmxStr(amx, params[1], 0));
    if (id == kZeGameInvalid) LogNativeError(amx, "[ZE] Failed to register gamemode", 0);
    return static_cast<cell>(id);
}

cell Nat_GamemodeSetDefault(AMX* amx, cell* params) {
    if (!EnsureHostBound() || !g_host) return 0;
    const int gid = static_cast<int>(params[1]);
    if (!g_host->gamemode_set_default(gid)) {
        LogNativeError(amx, "[ZE] Invalid Gamemode ID (%d)", gid);
        return 0;
    }
    return 1;
}

cell Nat_GamemodeGetCurrent(AMX* /*amx*/, cell* /*params*/) {
    if (!EnsureHostBound() || !g_host) return kZeGameInvalid;
    return static_cast<cell>(g_host->gamemode_get_current());
}

cell Nat_GamemodeGetNext(AMX* /*amx*/, cell* /*params*/) {
    if (!EnsureHostBound() || !g_host) return kZeGameInvalid;
    return static_cast<cell>(g_host->gamemode_get_next());
}

cell Nat_GamemodeSetNext(AMX* amx, cell* params) {
    if (!EnsureHostBound() || !g_host) return 0;
    const int gid = static_cast<int>(params[1]);
    if (!g_host->gamemode_set_next(gid)) {
        LogNativeError(amx, "[ZE] Invalid Gamemode ID (%d)", gid);
        return 0;
    }
    return 1;
}

cell Nat_GamemodeGetName(AMX* amx, cell* params) {
    if (!EnsureHostBound() || !g_host) return 0;
    const int gid = static_cast<int>(params[1]);
    char buf[kRezeEzMaxNameLen]{};
    if (!g_host->gamemode_get_name(gid, buf, sizeof(buf))) {
        LogNativeError(amx, "[ZE] Invalid Gamemode ID (%d)", gid);
        return 0;
    }
    return static_cast<cell>(WriteAmxStr(amx, params[2], buf, static_cast<int>(params[3])));
}

cell Nat_GamemodeGetId(AMX* amx, cell* params) {
    if (!EnsureHostBound() || !g_host) return kZeGameInvalid;
    const char* name = ReadAmxStr(amx, params[1], 0);
    if (!name || !name[0]) {
        LogNativeError(amx, "[ZE] No gamemode name entered", 0);
        return kZeGameInvalid;
    }
    return static_cast<cell>(g_host->gamemode_get_index(name));
}

cell Nat_GamemodeStart(AMX* amx, cell* params) {
    if (!EnsureHostBound() || !g_host) return 0;
    const int gid = static_cast<int>(params[1]);
    if (!g_host->gamemode_is_valid(gid)) {
        LogNativeError(amx, "[ZE] Invalid Gamemode ID (%d)", gid);
        return 0;
    }
    const int target = ParamCount(params) >= 2 ? static_cast<int>(params[2]) : 0;
    if (target > 0 && !RequireConnected(amx, target)) return 0;
    return static_cast<cell>(g_host->call_int("gamemode_start", gid, target, 0, 0.0f, ""));
}

cell Nat_GamemodeGetCount(AMX* /*amx*/, cell* /*params*/) {
    if (!EnsureHostBound() || !g_host) return 0;
    return static_cast<cell>(g_host->gamemode_get_count());
}

cell Nat_GamemodeIsValid(AMX* /*amx*/, cell* params) {
    if (!EnsureHostBound() || !g_host) return 0;
    return static_cast<cell>(g_host->gamemode_is_valid(static_cast<int>(params[1])));
}

const AMX_NATIVE_INFO kClassAndModeNatives[] = {
    // Human Classes (26)
    {"ze_hclass_register", &Nat_HClassRegister},
    {"ze_hclass_get_current", &Nat_HClassGetCurrent},
    {"ze_hclass_get_next", &Nat_HClassGetNext},
    {"ze_hclass_is_valid", &Nat_HClassIsValid},
    {"ze_hclass_get_name", &Nat_HClassGetName},
    {"ze_hclass_get_desc", &Nat_HClassGetDesc},
    {"ze_hclass_get_model", &Nat_HClassGetModel},
    {"ze_hclass_get_health", &Nat_HClassGetHealth},
    {"ze_hclass_get_armor", &Nat_HClassGetArmor},
    {"ze_hclass_is_speed_factor", &Nat_HClassIsSpeedFactor},
    {"ze_hclass_get_speed", &Nat_HClassGetSpeed},
    {"ze_hclass_get_gravity", &Nat_HClassGetGravity},
    {"ze_hclass_get_level", &Nat_HClassGetLevel},
    {"ze_hclass_get_index", &Nat_HClassGetIndex},
    {"ze_hclass_set_current", &Nat_HClassSetCurrent},
    {"ze_hclass_set_next", &Nat_HClassSetNext},
    {"ze_hclass_set_name", &Nat_HClassSetName},
    {"ze_hclass_set_desc", &Nat_HClassSetDesc},
    {"ze_hclass_set_health", &Nat_HClassSetHealth},
    {"ze_hclass_set_armor", &Nat_HClassSetArmor},
    {"ze_hclass_set_speed_factor", &Nat_HClassSetSpeedFactor},
    {"ze_hclass_set_speed", &Nat_HClassSetSpeed},
    {"ze_hclass_set_gravity", &Nat_HClassSetGravity},
    {"ze_hclass_set_level", &Nat_HClassSetLevel},
    {"ze_hclass_add_text", &Nat_HClassAddText},
    {"ze_hclass_show_menu", &Nat_HClassShowMenu},
    // Zombie Classes (25)
    {"ze_zclass_register", &Nat_ZClassRegister},
    {"ze_zclass_get_current", &Nat_ZClassGetCurrent},
    {"ze_zclass_get_next", &Nat_ZClassGetNext},
    {"ze_zclass_is_valid", &Nat_ZClassIsValid},
    {"ze_zclass_get_name", &Nat_ZClassGetName},
    {"ze_zclass_get_desc", &Nat_ZClassGetDesc},
    {"ze_zclass_get_model", &Nat_ZClassGetModel},
    {"ze_zclass_get_melee", &Nat_ZClassGetMelee},
    {"ze_zclass_get_health", &Nat_ZClassGetHealth},
    {"ze_zclass_get_speed", &Nat_ZClassGetSpeed},
    {"ze_zclass_get_gravity", &Nat_ZClassGetGravity},
    {"ze_zclass_get_knockback", &Nat_ZClassGetKnockback},
    {"ze_zclass_get_level", &Nat_ZClassGetLevel},
    {"ze_zclass_get_index", &Nat_ZClassGetIndex},
    {"ze_zclass_set_current", &Nat_ZClassSetCurrent},
    {"ze_zclass_set_next", &Nat_ZClassSetNext},
    {"ze_zclass_set_name", &Nat_ZClassSetName},
    {"ze_zclass_set_desc", &Nat_ZClassSetDesc},
    {"ze_zclass_set_health", &Nat_ZClassSetHealth},
    {"ze_zclass_set_speed", &Nat_ZClassSetSpeed},
    {"ze_zclass_set_gravity", &Nat_ZClassSetGravity},
    {"ze_zclass_set_knockback", &Nat_ZClassSetKnockback},
    {"ze_zclass_set_level", &Nat_ZClassSetLevel},
    {"ze_zclass_add_text", &Nat_ZClassAddText},
    {"ze_zclass_show_menu", &Nat_ZClassShowMenu},
    // Gamemodes (10)
    {"ze_gamemode_register", &Nat_GamemodeRegister},
    {"ze_gamemode_set_default", &Nat_GamemodeSetDefault},
    {"ze_gamemode_get_current", &Nat_GamemodeGetCurrent},
    {"ze_gamemode_get_next", &Nat_GamemodeGetNext},
    {"ze_gamemode_set_next", &Nat_GamemodeSetNext},
    {"ze_gamemode_get_name", &Nat_GamemodeGetName},
    {"ze_gamemode_get_id", &Nat_GamemodeGetId},
    {"ze_gamemode_start", &Nat_GamemodeStart},
    {"ze_gamemode_get_count", &Nat_GamemodeGetCount},
    {"ze_gamemode_is_valid", &Nat_GamemodeIsValid},
    {nullptr, nullptr},
};

} // namespace

const AMX_NATIVE_INFO* GetClassAndModeNatives() {
    return kClassAndModeNatives;
}

} // namespace reze::ez_amxx

#include "bridge/ez_compat_host.h"
#include "ez_compat/amxx_abi.h"

extern "C" const RezeEzCompatHostApi* Reze_GetEzCompatHost(int abiVersion);

#include <cstdlib>
#include <cmath>
#include <cstdio>
#include <cstring>
#include <dlfcn.h>
#include <string>
#include <unordered_map>
#include <vector>

namespace {

#define REZE_CHECK(expr)                                                     \
    do {                                                                     \
        if (!(expr)) {                                                       \
            std::fprintf(stderr, "REZE_CHECK failed: %s (%s:%d)\n",          \
                         #expr, __FILE__, __LINE__);                         \
            std::abort();                                                    \
        }                                                                    \
    } while (0)

int g_xvarSyncCalls = 0;
RezeEzXVars g_lastSyncedXVars{};

void MockSyncXVars(const RezeEzXVars* xv) {
    if (!xv) return;
    ++g_xvarSyncCalls;
    g_lastSyncedXVars = *xv;
}

void TestHostRegistryAndLifecycle() {
    const RezeEzCompatHostApi* host = Reze_GetEzCompatHost(kRezeEzCompatAbiVersion);
    REZE_CHECK(host != nullptr);
    REZE_CHECK(Reze_GetEzCompatHost(kRezeEzCompatAbiVersion + 99) == nullptr);

    // Attach mock bridge
    RezeEzBridgeCallbacks cbs{};
    cbs.abiVersion = kRezeEzCompatAbiVersion;
    cbs.sync_xvars = &MockSyncXVars;
    REZE_CHECK(host->attach_bridge(&cbs) == 1);
    REZE_CHECK(reze::ez_compat::IsBridgeAttached());

    // Extra items registration, duplicate rejection, lookup, mutation
    const int item0 = host->item_register("AK-47 Paladin", 35, 2, 5, 6);
    REZE_CHECK(item0 == 0);
    REZE_CHECK(host->item_register("AK-47 Paladin", 10, 0, 0, 0) == kZeItemWrong);
    REZE_CHECK(host->item_register("", 10, 0, 0, 0) == kZeItemWrong);
    const int item1 = host->item_register("Laser Sentry", 50, 1, 0, 3);
    REZE_CHECK(item1 == 1);
    REZE_CHECK(host->item_is_valid(0) == 1);
    REZE_CHECK(host->item_is_valid(2) == 0);
    REZE_CHECK(host->item_get_index("Laser Sentry") == 1);
    REZE_CHECK(host->item_get_index("Nonexistent") == kZeItemWrong);

    RezeEzItemRecord irec{};
    REZE_CHECK(host->item_get_info(0, &irec) == 1);
    REZE_CHECK(std::strcmp(irec.name, "AK-47 Paladin") == 0);
    REZE_CHECK(irec.cost == 35 && irec.limit == 2 && irec.level == 5 && irec.globalLimit == 6);

    REZE_CHECK(host->item_set_field(0, 0, 42) == 1);
    REZE_CHECK(host->item_set_field(0, 1, 3) == 1);
    REZE_CHECK(host->item_set_field(0, 2, 7) == 1);
    REZE_CHECK(host->item_set_field(0, 3, 8) == 1);
    REZE_CHECK(host->item_set_name(0, "AK-47 Paladin EX") > 0);
    REZE_CHECK(host->item_get_info(0, &irec) == 1);
    REZE_CHECK(std::strcmp(irec.name, "AK-47 Paladin EX") == 0);
    REZE_CHECK(irec.cost == 42 && irec.limit == 3 && irec.level == 7 && irec.globalLimit == 8);

    // Purchases counter
    REZE_CHECK(host->item_get_purchases(3) == 0);
    REZE_CHECK(host->item_set_purchases(3, 2, 0) == 1);
    REZE_CHECK(host->item_set_purchases(3, 1, 1) == 1);
    REZE_CHECK(host->item_get_purchases(3) == 3);

    // Human & Zombie classes
    RezeEzHumanClassRecord hc{};
    std::strcpy(hc.name, "Flash Reflex");
    std::strcpy(hc.desc, "Fast human");
    std::strcpy(hc.model, "sas");
    hc.health = 250.0f;
    hc.armor = 50.0f;
    hc.speedFactor = 1;
    hc.speed = 30.0f;
    hc.gravity = 760.0f;
    hc.level = 3;
    const int hcId = host->hclass_register(&hc);
    REZE_CHECK(hcId == 0);
    REZE_CHECK(host->hclass_register(&hc) == kZeClassInvalid);
    REZE_CHECK(host->hclass_get_index("Flash Reflex") == 0);
    REZE_CHECK(host->hclass_set_num(0, 0, 300.0f) == 1);
    REZE_CHECK(host->hclass_set_num(0, 1, 75.0f) == 1);
    RezeEzHumanClassRecord hcOut{};
    REZE_CHECK(host->hclass_get_info(0, &hcOut) == 1);
    REZE_CHECK(std::fabs(hcOut.health - 300.0f) < 1e-3f);
    REZE_CHECK(std::fabs(hcOut.armor - 75.0f) < 1e-3f);

    RezeEzZombieClassRecord zc{};
    std::strcpy(zc.name, "Frozen Zombie");
    std::strcpy(zc.desc, "Ice resist");
    std::strcpy(zc.model, "ze_regular_zombi");
    std::strcpy(zc.melee, "models/v_knife.mdl");
    zc.health = 12000.0f;
    zc.speed = 310.0f;
    zc.gravity = 640.0f;
    zc.knockback = 180.0f;
    zc.level = 2;
    const int zcId = host->zclass_register(&zc);
    REZE_CHECK(zcId == 0);
    REZE_CHECK(host->zclass_get_index("Frozen Zombie") == 0);
    REZE_CHECK(host->zclass_set_num(0, 3, 150.0f) == 1);
    RezeEzZombieClassRecord zcOut{};
    REZE_CHECK(host->zclass_get_info(0, &zcOut) == 1);
    REZE_CHECK(std::fabs(zcOut.knockback - 150.0f) < 1e-3f);

    // Gamemodes
    const int gm0 = host->gamemode_register("Escape");
    const int gm1 = host->gamemode_register("Swarm");
    REZE_CHECK(gm0 == 0 && gm1 == 1);
    REZE_CHECK(host->gamemode_get_count() == 2);
    REZE_CHECK(host->gamemode_set_default(0) == 1);
    REZE_CHECK(host->gamemode_set_next(1) == 1);
    REZE_CHECK(host->gamemode_get_next() == 1);
    char gmBuf[64]{};
    REZE_CHECK(host->gamemode_get_name(1, gmBuf, sizeof(gmBuf)) == 5);
    REZE_CHECK(std::strcmp(gmBuf, "Swarm") == 0);

    // Menu text accumulator
    reze::ez_compat::ClearMenuText(kZeMenuTextItem);
    host->menu_add_text(kZeMenuTextItem, "[VIP]");
    host->menu_add_text(kZeMenuTextItem, " [1/2]");
    REZE_CHECK(reze::ez_compat::ConsumeMenuText(kZeMenuTextItem) == "[VIP] [1/2]");
    REZE_CHECK(reze::ez_compat::ConsumeMenuText(kZeMenuTextItem).empty());

    // Weapon models override table
    REZE_CHECK(host->weapon_model_set(4, 28, 0, "models/v_paladin.mdl") == 1);
    REZE_CHECK(host->weapon_model_set(4, 28, 1, "models/p_paladin.mdl") == 1);
    std::string vm = "models/v_ak47.mdl";
    std::string wm = "models/p_ak47.mdl";
    REZE_CHECK(reze::ez_compat::ApplyWeaponModelOverrides(4, 28, vm, wm));
    REZE_CHECK(vm == "models/v_paladin.mdl");
    REZE_CHECK(wm == "models/p_paladin.mdl");
    REZE_CHECK(host->weapon_model_remove(4, 28, 0) == 1);
    vm = "models/v_ak47.mdl";
    wm = "models/p_ak47.mdl";
    REZE_CHECK(reze::ez_compat::ApplyWeaponModelOverrides(4, 28, vm, wm));
    REZE_CHECK(vm == "models/v_ak47.mdl");
    REZE_CHECK(wm == "models/p_paladin.mdl");
    reze::ez_compat::OnPlayerDisconnect(4);
    vm = "models/v_ak47.mdl";
    wm = "models/p_ak47.mdl";
    REZE_CHECK(!reze::ez_compat::ApplyWeaponModelOverrides(4, 28, vm, wm));

    // XVar mirroring check
    REZE_CHECK(g_xvarSyncCalls > 0);
    REZE_CHECK(g_lastSyncedXVars.maxItems == 2);
    REZE_CHECK(g_lastSyncedXVars.numGames == 2);

    // Map end reset
    reze::ez_compat::OnMapEnd();
    REZE_CHECK(host->gamemode_get_count() == 0);
    REZE_CHECK(host->item_is_valid(0) == 0);
    host->detach_bridge();
    REZE_CHECK(!reze::ez_compat::IsBridgeAttached());
}

// ============================================================================
// Live 32-bit dlopen test of build/native/reze_ez_amxx_i386.so
// ============================================================================

std::unordered_map<std::string, AMX_NATIVE> g_registeredNatives;
std::vector<std::string> g_registeredLibs;
std::vector<std::string> g_registeredForwards;

int MockAddNatives(const AMX_NATIVE_INFO* list) {
    if (!list) return 0;
    for (int i = 0; list[i].name != nullptr; ++i) {
        g_registeredNatives[list[i].name] = list[i].func;
    }
    return 1;
}

size_t MockAddLibraries(const char* name, LibType /*type*/, void* /*parent*/) {
    if (name) g_registeredLibs.emplace_back(name);
    return g_registeredLibs.size();
}

size_t MockRemoveLibraries(void* /*parent*/) {
    const size_t n = g_registeredLibs.size();
    g_registeredLibs.clear();
    return n;
}

void MockPrintSrvConsole(const char* /*fmt*/, ...) {}
void MockLog(const char* /*fmt*/, ...) {}
void MockLogError(AMX* /*amx*/, int /*err*/, const char* /*fmt*/, ...) {}
cell* MockGetAmxAddr(AMX* /*amx*/, cell offset) { return reinterpret_cast<cell*>(static_cast<uintptr_t>(offset)); }
char* MockGetAmxString(AMX* /*amx*/, cell addr, int /*bufId*/, int* pLen) {
    char* s = reinterpret_cast<char*>(static_cast<uintptr_t>(addr));
    if (pLen) *pLen = s ? static_cast<int>(std::strlen(s)) : 0;
    return s;
}
int MockSetAmxString(AMX* /*amx*/, cell addr, const char* src, int maxLen) {
    char* dst = reinterpret_cast<char*>(static_cast<uintptr_t>(addr));
    if (!dst || maxLen <= 0) return 0;
    const size_t n = std::min<size_t>(std::strlen(src ? src : ""), static_cast<size_t>(maxLen));
    if (n > 0) std::memcpy(dst, src, n);
    dst[n] = '\0';
    return static_cast<int>(n);
}
char* MockFormatAmxString(AMX* /*amx*/, cell* params, int startParam, int* pLen) {
    char* s = reinterpret_cast<char*>(static_cast<uintptr_t>(params[startParam]));
    if (pLen) *pLen = s ? static_cast<int>(std::strlen(s)) : 0;
    return s;
}
int MockRegisterForward(const char* name, ForwardExecType /*et*/, ...) {
    const int id = static_cast<int>(g_registeredForwards.size());
    g_registeredForwards.emplace_back(name ? name : "");
    return id;
}
int MockExecuteForward(int /*id*/, ...) { return kZeContinue; }
cell MockPrepareCellArray(cell* /*ptr*/, unsigned int /*size*/) { return 0; }
cell MockPrepareCharArray(char* /*ptr*/, unsigned int /*size*/) { return 0; }
cell MockPrepareCellArrayA(cell* /*ptr*/, unsigned int /*size*/, bool /*copyBack*/) { return 0; }
cell MockPrepareCharArrayA(char* /*ptr*/, unsigned int /*size*/, bool /*copyBack*/) { return 0; }
int MockIsPlayerInGame(int id) { return (id >= 1 && id <= 32) ? 1 : 0; }

void* MockReqFnptr(const char* name) {
    if (!name) return nullptr;
    if (std::strcmp(name, "AddNatives") == 0) return reinterpret_cast<void*>(&MockAddNatives);
    if (std::strcmp(name, "AddLibraries") == 0) return reinterpret_cast<void*>(&MockAddLibraries);
    if (std::strcmp(name, "RemoveLibraries") == 0) return reinterpret_cast<void*>(&MockRemoveLibraries);
    if (std::strcmp(name, "PrintSrvConsole") == 0) return reinterpret_cast<void*>(&MockPrintSrvConsole);
    if (std::strcmp(name, "Log") == 0) return reinterpret_cast<void*>(&MockLog);
    if (std::strcmp(name, "LogError") == 0) return reinterpret_cast<void*>(&MockLogError);
    if (std::strcmp(name, "GetAmxAddr") == 0) return reinterpret_cast<void*>(&MockGetAmxAddr);
    if (std::strcmp(name, "GetAmxString") == 0) return reinterpret_cast<void*>(&MockGetAmxString);
    if (std::strcmp(name, "SetAmxString") == 0) return reinterpret_cast<void*>(&MockSetAmxString);
    if (std::strcmp(name, "FormatAmxString") == 0) return reinterpret_cast<void*>(&MockFormatAmxString);
    if (std::strcmp(name, "RegisterForward") == 0) return reinterpret_cast<void*>(&MockRegisterForward);
    if (std::strcmp(name, "ExecuteForward") == 0) return reinterpret_cast<void*>(&MockExecuteForward);
    if (std::strcmp(name, "PrepareCellArray") == 0) return reinterpret_cast<void*>(&MockPrepareCellArray);
    if (std::strcmp(name, "PrepareCharArray") == 0) return reinterpret_cast<void*>(&MockPrepareCharArray);
    if (std::strcmp(name, "PrepareCellArrayA") == 0) return reinterpret_cast<void*>(&MockPrepareCellArrayA);
    if (std::strcmp(name, "PrepareCharArrayA") == 0) return reinterpret_cast<void*>(&MockPrepareCharArrayA);
    if (std::strcmp(name, "IsPlayerInGame") == 0) return reinterpret_cast<void*>(&MockIsPlayerInGame);
    return nullptr;
}

void TestAmxxModuleBinary(const char* modulePath) {
    void* handle = dlopen(modulePath, RTLD_NOW);
    REZE_CHECK(handle != nullptr);

    using QueryFn = int (*)(int*, amxx_module_info_s*);
    using AttachFn = int (*)(PFN_REQ_FNPTR);
    using LoadedFn = int (*)();
    using UnloadedFn = void (*)();
    using DetachFn = int (*)();

    auto fnQuery = reinterpret_cast<QueryFn>(dlsym(handle, "AMXX_Query"));
    auto fnAttach = reinterpret_cast<AttachFn>(dlsym(handle, "AMXX_Attach"));
    auto fnLoaded = reinterpret_cast<LoadedFn>(dlsym(handle, "AMXX_PluginsLoaded"));
    auto fnUnloaded = reinterpret_cast<UnloadedFn>(dlsym(handle, "AMXX_PluginsUnloaded"));
    auto fnDetach = reinterpret_cast<DetachFn>(dlsym(handle, "AMXX_Detach"));
    REZE_CHECK(fnQuery && fnAttach && fnLoaded && fnUnloaded && fnDetach);

    int iface = kAmxxInterfaceVersion;
    amxx_module_info_s info{};
    REZE_CHECK(fnQuery(&iface, &info) == kAmxxOk);
    REZE_CHECK(info.name && std::strstr(info.name, "Escapers-Zone") != nullptr);

    REZE_CHECK(fnAttach(&MockReqFnptr) == kAmxxOk);
    REZE_CHECK(g_registeredLibs.size() == 21);
    REZE_CHECK(g_registeredNatives.size() >= 185);
    REZE_CHECK(g_registeredNatives.count("ze_get_vip_flags") == 1);
    REZE_CHECK(g_registeredNatives.count("ze_set_vip_flags") == 1);
    REZE_CHECK(g_registeredNatives.count("ze_item_register") == 1);
    REZE_CHECK(g_registeredNatives.count("ze_item_register_ex") == 1);
    REZE_CHECK(g_registeredNatives.count("ze_is_user_zombie") == 1);
    REZE_CHECK(g_registeredNatives.count("ze_get_user_coins") == 1);
    REZE_CHECK(g_registeredNatives.count("ze_get_escape_coins") == 1);
    REZE_CHECK(g_registeredNatives.count("ze_get_user_xp") == 1);
    REZE_CHECK(g_registeredNatives.count("ze_hclass_register") == 1);
    REZE_CHECK(g_registeredNatives.count("ze_zclass_register") == 1);
    REZE_CHECK(g_registeredNatives.count("ze_gamemode_register") == 1);
    REZE_CHECK(g_registeredNatives.count("ze_set_user_view_model") == 1);
    REZE_CHECK(g_registeredNatives.count("cs_set_player_view_model") == 1);
    REZE_CHECK(g_registeredNatives.count("ze_set_item_vip") == 1);

    // Because this test binary links ez_compat_host.cpp with -rdynamic,
    // AMXX_PluginsLoaded attaches directly to our in-process host!
    REZE_CHECK(fnLoaded() == kAmxxOk);
    REZE_CHECK(g_registeredForwards.size() == 36);
    REZE_CHECK(reze::ez_compat::IsBridgeAttached());

    // Invoke Rebuild 1.x + Classic ZE 1.x natives through the real AMXX native ABI
    char itemName[] = "Balrog-XI";
    cell regParams[4] = {
        3 * static_cast<cell>(sizeof(cell)),
        static_cast<cell>(reinterpret_cast<uintptr_t>(itemName)),
        45,
        2,
    };
    const cell itemId = g_registeredNatives["ze_item_register"](reinterpret_cast<AMX*>(1), regParams);
    REZE_CHECK(itemId == 0);

    cell costParams[2] = {1 * static_cast<cell>(sizeof(cell)), itemId};
    REZE_CHECK(g_registeredNatives["ze_item_get_cost"](reinterpret_cast<AMX*>(1), costParams) == 45);
    REZE_CHECK(g_registeredNatives["ze_get_item_cost"](reinterpret_cast<AMX*>(1), costParams) == 45);

    // Classic ZE 1.x VIP flags (e.g. "bt" -> bits 1 and 19)
    char vipStr[] = "bt";
    cell vipSetParams[3] = {
        2 * static_cast<cell>(sizeof(cell)),
        itemId,
        static_cast<cell>(reinterpret_cast<uintptr_t>(vipStr)),
    };
    REZE_CHECK(g_registeredNatives["ze_set_item_vip"](reinterpret_cast<AMX*>(1), vipSetParams) == 1);
    REZE_CHECK(g_registeredNatives["ze_get_item_vip"](reinterpret_cast<AMX*>(1), costParams) == ((1 << ('b' - 'a')) | (1 << ('t' - 'a'))));

    // Classic cs_weap_models_api.inc view model override + reset
    char customVmdl[] = "models/v_balrog11.mdl";
    cell csVmSetParams[4] = {
        3 * static_cast<cell>(sizeof(cell)),
        5,
        28,
        static_cast<cell>(reinterpret_cast<uintptr_t>(customVmdl)),
    };
    REZE_CHECK(g_registeredNatives["cs_set_player_view_model"](reinterpret_cast<AMX*>(1), csVmSetParams) == 1);
    std::string testVm = "models/v_ak47.mdl";
    std::string testWm = "models/p_ak47.mdl";
    REZE_CHECK(reze::ez_compat::ApplyWeaponModelOverrides(5, 28, testVm, testWm));
    REZE_CHECK(testVm == "models/v_balrog11.mdl");

    cell csVmResetParams[3] = {2 * static_cast<cell>(sizeof(cell)), 5, 28};
    REZE_CHECK(g_registeredNatives["cs_reset_player_view_model"](reinterpret_cast<AMX*>(1), csVmResetParams) == 1);
    testVm = "models/v_ak47.mdl";
    REZE_CHECK(!reze::ez_compat::ApplyWeaponModelOverrides(5, 28, testVm, testWm));

    fnUnloaded();
    REZE_CHECK(!reze::ez_compat::IsBridgeAttached());
    REZE_CHECK(fnDetach() == kAmxxOk);
    dlclose(handle);
}

} // namespace

int main(int argc, char** argv) {
    TestHostRegistryAndLifecycle();
    if (argc >= 2) {
        TestAmxxModuleBinary(argv[1]);
    }
    std::printf("ez_compat_host_test: ALL PASS\n");
    return 0;
}

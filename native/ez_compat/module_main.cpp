#include "bridge_internal.h"

#include <cstdio>
#include <cstring>
#include <dlfcn.h>
#include <link.h>

namespace reze::ez_amxx {

AmxxFuncs g_amxx{};
const RezeEzCompatHostApi* g_host = nullptr;

namespace {

int g_libOwnerTag = 0;

struct FindHostCtx {
    RezeGetEzCompatHostFn fn = nullptr;
};

int FindRezeHostPhdrCb(struct dl_phdr_info* info, size_t /*size*/, void* data) {
    if (!info || !info->dlpi_name || !info->dlpi_name[0] || !data) return 0;
    auto* ctx = static_cast<FindHostCtx*>(data);
    if (ctx->fn) return 1;
    if (std::strstr(info->dlpi_name, "reze_mm_i386.so") == nullptr) return 0;

    void* handle = dlopen(info->dlpi_name, RTLD_NOW | RTLD_NOLOAD);
    if (!handle) return 0;
    void* sym = dlsym(handle, "Reze_GetEzCompatHost");
    if (sym) {
        ctx->fn = reinterpret_cast<RezeGetEzCompatHostFn>(sym);
        return 1;
    }
    return 0;
}

RezeGetEzCompatHostFn ResolveHostFactory() {
    if (void* sym = dlsym(RTLD_DEFAULT, "Reze_GetEzCompatHost")) {
        return reinterpret_cast<RezeGetEzCompatHostFn>(sym);
    }
    FindHostCtx ctx{};
    dl_iterate_phdr(&FindRezeHostPhdrCb, &ctx);
    return ctx.fn;
}

const char* const kEzLibraries[] = {
    "ze_core",
    "ze_items_manager",
    "ze_coins_system",
    "ze_levels",
    "ze_class_human",
    "ze_class_zombie",
    "ze_class_nemesis",
    "ze_class_survivor",
    "ze_gamemodes",
    "ze_weap_models_api",
    "ze_weapons_menu",
    "ze_resources",
    "ze_kb_system",
    "ze_hud_info",
    "ze_frost",
    "ze_fire",
    "zombie_escape",
    "cs_weap_models_api",
    "ze_vip",
    "ze_multijump",
    "ze_parachute",
};

amxx_module_info_s g_moduleInfo = {
    "ReZE Escapers-Zone Compat",
    "ReZE Dev",
#ifdef REZE_VERSION
    REZE_VERSION,
#else
    "1.0.0",
#endif
    0,          // reload: keep loaded across map changes
    "REZE_EZ",
    "reze_ez",
    "reze_ez",
};

} // namespace

bool EnsureHostBound() {
    if (g_host) return true;
    auto factory = ResolveHostFactory();
    if (!factory) return false;
    g_host = factory(kRezeEzCompatAbiVersion);
    return g_host != nullptr;
}

bool IsPlayerConnected(int id) {
    if (id < 1 || id > kRezeEzMaxPlayers) return false;
    if (g_amxx.isPlayerInGame && g_amxx.isPlayerInGame(id)) return true;
    if (g_amxx.isPlayerConnecting && g_amxx.isPlayerConnecting(id)) return true;
    return false;
}

const char* ReadAmxStr(AMX* amx, cell addr, int bufId) {
    if (!amx || !g_amxx.getAmxString) return "";
    int len = 0;
    const char* s = g_amxx.getAmxString(amx, addr, bufId, &len);
    return s ? s : "";
}

int WriteAmxStr(AMX* amx, cell addr, const char* src, int maxLen) {
    if (!amx || !g_amxx.setAmxString || maxLen < 0) return 0;
    return g_amxx.setAmxString(amx, addr, src ? src : "", maxLen);
}

void LogNativeError(AMX* amx, const char* msg, int arg) {
    if (g_amxx.logError) {
        g_amxx.logError(amx, kAmxErrNative, msg, arg);
    }
}

} // namespace reze::ez_amxx

using namespace reze::ez_amxx;

extern "C" {

__attribute__((visibility("default")))
int AMXX_Query(int* interfaceVersion, amxx_module_info_s* moduleInfo) {
    if (!interfaceVersion || !moduleInfo) return kAmxxParam;
    if (*interfaceVersion != kAmxxInterfaceVersion) {
        *interfaceVersion = kAmxxInterfaceVersion;
        return kAmxxIfvers;
    }
    std::memcpy(moduleInfo, &g_moduleInfo, sizeof(amxx_module_info_s));
    return kAmxxOk;
}

__attribute__((visibility("default")))
int AMXX_CheckGame(const char* /*game*/) {
    return kAmxxGameOk;
}

__attribute__((visibility("default")))
int AMXX_Attach(PFN_REQ_FNPTR reqFnptrFunc) {
    if (!reqFnptrFunc) return kAmxxParam;

#define REZE_REQ(name, field, type)                                      \
    do {                                                                 \
        g_amxx.field = reinterpret_cast<type>(reqFnptrFunc(name));       \
        if (!g_amxx.field) return kAmxxFuncNotPresent;                   \
    } while (0)

#define REZE_OPT(name, field, type)                                      \
    do {                                                                 \
        g_amxx.field = reinterpret_cast<type>(reqFnptrFunc(name));       \
    } while (0)

    REZE_REQ("AddNatives", addNatives, PFN_ADD_NATIVES);
    REZE_OPT("AddLibraries", addLibraries, PFN_ADD_LIBRARIES);
    REZE_OPT("RemoveLibraries", removeLibraries, PFN_REMOVE_LIBRARIES);
    REZE_OPT("PrintSrvConsole", printSrvConsole, PFN_PRINT_SRVCONSOLE);
    REZE_OPT("Log", log, PFN_LOG);
    REZE_OPT("LogError", logError, PFN_LOG_ERROR);
    REZE_REQ("GetAmxAddr", getAmxAddr, PFN_GET_AMXADDR);
    REZE_REQ("GetAmxString", getAmxString, PFN_GET_AMXSTRING);
    REZE_REQ("SetAmxString", setAmxString, PFN_SET_AMXSTRING);
    REZE_REQ("FormatAmxString", formatAmxString, PFN_FORMAT_AMXSTRING);
    REZE_REQ("RegisterForward", registerForward, PFN_REGISTER_FORWARD);
    REZE_OPT("RegisterSPForwardByName", registerSpForwardByName, PFN_REGISTER_SPFORWARD_BYNAME);
    REZE_OPT("UnregisterSPForward", unregisterSpForward, PFN_UNREGISTER_SPFORWARD);
    REZE_REQ("ExecuteForward", executeForward, PFN_EXECUTE_FORWARD);
    REZE_REQ("PrepareCellArray", prepareCellArray, PFN_PREPARE_CELLARRAY);
    REZE_REQ("PrepareCharArray", prepareCharArray, PFN_PREPARE_CHARARRAY);
    REZE_REQ("PrepareCellArrayA", prepareCellArrayA, PFN_PREPARE_CELLARRAY_A);
    REZE_REQ("PrepareCharArrayA", prepareCharArrayA, PFN_PREPARE_CHARARRAY_A);
    REZE_OPT("FindAmxScriptByName", findAmxScriptByName, PFN_FIND_AMXSCRIPT_BYNAME);
    REZE_OPT("GetAmxScript", getAmxScript, PFN_GET_AMXSCRIPT);
    REZE_OPT("IsPlayerValid", isPlayerValid, PFN_IS_PLAYER_VALID);
    REZE_OPT("IsPlayerInGame", isPlayerInGame, PFN_IS_PLAYER_INGAME);
    REZE_OPT("IsPlayerConnecting", isPlayerConnecting, PFN_IS_PLAYER_CONNECTING);

#undef REZE_REQ
#undef REZE_OPT

    g_amxx.addNatives(GetCoreNatives());
    g_amxx.addNatives(GetItemNatives());
    g_amxx.addNatives(GetClassAndModeNatives());
    g_amxx.addNatives(GetLegacyNatives());

    if (g_amxx.addLibraries) {
        for (const char* lib : kEzLibraries) {
            g_amxx.addLibraries(lib, LibType_Library, &g_libOwnerTag);
        }
    }

    if (EnsureHostBound()) {
        if (g_amxx.printSrvConsole) {
            g_amxx.printSrvConsole("[ReZE-EZ] Attached Escapers-Zone AMXX compatibility bridge to ReZE Native.\n");
        }
    } else if (g_amxx.printSrvConsole) {
        g_amxx.printSrvConsole("[ReZE-EZ] WARNING: ReZE Native host (reze_mm_i386.so) not found yet; will retry on PluginsLoaded.\n");
    }

    return kAmxxOk;
}

__attribute__((visibility("default")))
int AMXX_PluginsLoaded() {
    RegisterAllForwards();
    BindXVarSyncForward();

    if (EnsureHostBound() && g_host) {
        RezeEzBridgeCallbacks cbs{};
        FillBridgeCallbacks(cbs);
        g_host->attach_bridge(&cbs);
        g_host->on_amxx_plugins_loaded();
    }
    return kAmxxOk;
}

__attribute__((visibility("default")))
void AMXX_PluginsUnloading() {
    UnbindXVarSyncForward();
}

__attribute__((visibility("default")))
void AMXX_PluginsUnloaded() {
    ClearAllForwards();
    if (g_host) {
        g_host->detach_bridge();
        g_host->on_amxx_plugins_unloaded();
    }
}

__attribute__((visibility("default")))
int AMXX_Detach() {
    UnbindXVarSyncForward();
    ClearAllForwards();
    if (g_host) {
        g_host->detach_bridge();
        g_host = nullptr;
    }
    if (g_amxx.removeLibraries) {
        g_amxx.removeLibraries(&g_libOwnerTag);
    }
    return kAmxxOk;
}

} // extern "C"

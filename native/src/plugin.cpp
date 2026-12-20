// ReZE Native — Metamod-R Host & Required Engine Globals

#include "bridge/plugin_internal.h"

enginefuncs_t g_engfuncs;
globalvars_t* gpGlobals = nullptr;
meta_globals_t* gpMetaGlobals = nullptr;
gamedll_funcs_t* gpGamedllFuncs = nullptr;
mutil_funcs_t* gpMetaUtilFuncs = nullptr;

plugin_info_t Plugin_info = {
    META_INTERFACE_VERSION,
    "ReZE Native",
    reze::kNativeVersion,
    "reproducible", // Deterministic string instead of __DATE__ for reproducible builds.
    "ReZE",
    "https://gitlab.com/reze-cs/reze",
    "REZE",
    PT_STARTUP,
    // HLDS pfnAddServerCommand has no unregister: command callbacks would dangle
    // after this .so is unloaded, so the plugin must never be unloaded.
    PT_NEVER
};

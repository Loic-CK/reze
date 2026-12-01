// ReZE Native — Metamod-R Host, ReHLDS Bridge, O(1) Semiclip & Network /hide

#include <algorithm>
#include <array>
#include <chrono>
#include <cmath>
#include <cstdarg>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <dlfcn.h>
#include <memory>
#include <string>
#include <unordered_set>
#include <vector>

// Pure C++20 contract first (zero macro pollution)
#include "engine_api.h"

// ReHLDS + HLSDK + Metamod-R headers (strictly isolated from ReGameDLL headers)
#include <archtypes.h>
#include <osconfig.h>
#include <maintypes.h>
#undef MAX_PATH
#include <extdll.h>
#undef min
#undef max
#include <entity_state.h> // full entity_state_s (render fields) for AddToFullPack overrides
#include <meta_api.h>
#include <rehlds_api.h>

// ============================================================================
// Metamod-R Required Globals
// ============================================================================

enginefuncs_t g_engfuncs;
globalvars_t* gpGlobals = nullptr;
meta_globals_t* gpMetaGlobals = nullptr;
gamedll_funcs_t* gpGamedllFuncs = nullptr;
mutil_funcs_t* gpMetaUtilFuncs = nullptr;

plugin_info_t Plugin_info = {
    META_INTERFACE_VERSION,
    "ReZE Native",
    reze::kNativeVersion,
    __DATE__,
    "ReZE",
    "https://gitlab.com/LoicCK/reze",
    "REZE",
    PT_STARTUP,
    // HLDS pfnAddServerCommand has no unregister: command callbacks would dangle
    // after this .so is unloaded, so the plugin must never be unloaded.
    PT_NEVER
};

// ============================================================================
// Internal Bridge Prototypes (implemented in reapi_bridge.cpp)
// ============================================================================

namespace reze::internal {
bool InitReGameHooks(void* gameDllSymbol);
void ShutdownReGameHooks();
void GetReGameApiVersion(int& major, int& minor);
void OnBridgeMapStart();
void OnBridgeMapEnd();
void OnBridgePlayerPutInServer(int id);
void OnBridgePlayerDisconnect(int id);
void OnBridgeTick10Hz(double gameTime);
bool HandlePlayerMenuChoice(int id, int slot);
bool IsUseVtableHooked(edict_t* ent);
} // namespace reze::internal

// ============================================================================
// Internal State (ReHLDS API, Semiclip, Network /hide, Scheduler, Commands)
// ============================================================================

#include "bridge/plugin_host_state.hpp"
#include "bridge/plugin_callbacks.hpp"
#include "bridge/plugin_rehlds_bridge.hpp"
#include "bridge/plugin_exports.hpp"

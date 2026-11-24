// ReZE Native v2 — Metamod-R Host, ReHLDS Bridge, O(1) Semiclip & Network /hide

#include <algorithm>
#include <array>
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
    "https://github.com/reze-engine",
    "REZE",
    PT_STARTUP,
    PT_ANYTIME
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
} // namespace reze::internal

// ============================================================================
// Internal State (ReHLDS API, Semiclip, Network /hide, Scheduler, Commands)
// ============================================================================

namespace {

IRehldsApi* g_RehldsApi = nullptr;
const RehldsFuncs_t* g_RehldsFuncs = nullptr;
IRehldsHookchains* g_RehldsHookchains = nullptr;
IRehldsServerStatic* g_RehldsSvs = nullptr;
bool g_RehldsHooked = false;

bool g_VmBooted = false;
std::string g_CstrikeDir;
std::string g_ScriptsDir;

// reze_native_standalone: defaults to "1" — the full ReZE Native v2 stack always
// boots, even when AMX Mod X is loaded in parallel for third-party .amxx plugins
// (the legacy ReZE .amxx manifest stays retired, so the old engine never
// double-runs). Set to "0" to opt back into legacy Phase A coexistence mode.
// Registered at attach; note server.cfg/command line execute after the VM boots,
// so the registered default is what counts at boot.
static cvar_t g_CvarNativeStandalone = {
    "reze_native_standalone", const_cast<char*>("1"), 1, 0.0f, nullptr,
};

// Scheduler state (10Hz / 1Hz)
double g_LastTick10Hz = 0.0;
int g_Tick10HzCounter = 0;

// O(1) Semiclip state
reze::SemiclipMode g_SemiclipMode = reze::SemiclipMode::Off;
std::array<int, reze::kMaxPlayers + 1> g_SemiclipTeam{}; // 0=none, 1=human, 2=zombie

// O(1) Network /hide state (pfnAddToFullPack PRE)
std::array<reze::HideMode, reze::kMaxPlayers + 1> g_HideMode{};
std::array<float, reze::kMaxPlayers + 1> g_HideRadius{};
std::array<float, reze::kMaxPlayers + 1> g_HideRadiusSq{};
std::array<uint32_t, reze::kMaxPlayers + 1> g_HideMask{};

// O(1) Per-viewer through-wall ESP glow (pfnAddToFullPack packed-state override).
// ESP glow state. The glow is applied on the live target player edicts each frame
// (ApplyEspEdictGlow) because ReHLDS 3.15 never calls the pfnAddToFullPack override.
uint32_t g_EspViewerMask = 0u; // bit i = host player i sees the glow
uint32_t g_EspTargetMask = 0u; // bit i = player entity i glows
uint32_t g_EspAppliedMask = 0u; // bits currently glowing on live edicts (for restore)
int g_EspR = 255;
int g_EspG = 40;
int g_EspB = 40;
int g_EspAmt = 170;
int g_EspRenderMode = 3; // kRenderGlow — no Z-buffer checks, visible through walls

// Dynamic server commands registered by JS
std::unordered_set<std::string> g_RegisteredSrvCmds;
std::vector<std::unique_ptr<std::string>> g_SrvCmdStorage;

int GetEdictIndexSafe(const edict_t* ent) {
    if (!ent || !g_engfuncs.pfnIndexOfEdict) return -1;
    return g_engfuncs.pfnIndexOfEdict(ent);
}

// Canonical 32-slot player bitmask: slot id (1..32) maps to bit (id - 1),
// so slot 32 is bit 31 — never 1u << 32 (UB) and never skipped.
inline uint32_t PlayerBit(int id) {
    return (id >= 1 && id <= reze::kMaxPlayers)
               ? (1u << static_cast<uint32_t>(id - 1))
               : 0u;
}

// Canonical semiclip team: 0 = none/spectator, 1 = human, 2 = zombie.
// Normalizes g_SemiclipTeam (already 1=human, 2=zombie) and the ReGameDLL
// CsTeam fallback (1=Terrorist/zombie, 2=CT/human) into one enum.
inline int NormalizeSemiclipTeam(int idx) {
    const int logical = g_SemiclipTeam[idx];
    if (logical == 1 || logical == 2) {
        return logical;
    }
    const reze::CsTeam csTeam = reze::engine::GetPlayerTeam(idx);
    if (csTeam == reze::CsTeam::CT) return 1;
    if (csTeam == reze::CsTeam::Terrorist) return 2;
    return 0;
}

// ReHLDS SV_AllowPhysent O(1) Semiclip hook
bool Hook_SV_AllowPhysent(IRehldsHook_SV_AllowPhysent* chain, edict_t* check, edict_t* sv_player) {
    if (g_SemiclipMode != reze::SemiclipMode::Off && check && sv_player && check != sv_player) {
        const int maxClients = gpGlobals ? gpGlobals->maxClients : reze::kMaxPlayers;
        const int entIdx = GetEdictIndexSafe(check);
        const int cliIdx = GetEdictIndexSafe(sv_player);

        if (entIdx >= 1 && entIdx <= maxClients && cliIdx >= 1 && cliIdx <= maxClients) {
            // AMXX parity: semiclip only between ALIVE teammates (is_user_alive checks)
            if (check->v.deadflag != DEAD_NO || sv_player->v.deadflag != DEAD_NO) {
                return chain->callNext(check, sv_player);
            }
            const int tEnt = NormalizeSemiclipTeam(entIdx);
            const int tCli = NormalizeSemiclipTeam(cliIdx);

            if (tEnt != 0 && tEnt == tCli) {
                if (g_SemiclipMode == reze::SemiclipMode::AllTeammates ||
                    (g_SemiclipMode == reze::SemiclipMode::HumansOnly && tCli == 1)) {
                    return false;
                }
            }
        }
    }

    return chain->callNext(check, sv_player);
}

bool InitRehldsApi() {
    void* hEngine = dlopen("engine_i486.so", RTLD_NOW | RTLD_NOLOAD);
    if (!hEngine) {
        hEngine = dlopen(nullptr, RTLD_NOW);
    }
    if (!hEngine) {
        reze::engine::LogError("[ReZE Native] Failed to dlopen engine_i486.so for ReHLDS API.");
        return false;
    }

    auto factory = reinterpret_cast<CreateInterfaceFn>(dlsym(hEngine, CREATEINTERFACE_PROCNAME));
    if (!factory) {
        reze::engine::LogError("[ReZE Native] CreateInterface symbol not found in engine_i486.so.");
        return false;
    }

    int returnCode = 0;
    g_RehldsApi = reinterpret_cast<IRehldsApi*>(factory(VREHLDS_HLDS_API_VERSION, &returnCode));
    if (!g_RehldsApi) {
        reze::engine::LogError("[ReZE Native] ReHLDS API interface not available.");
        return false;
    }

    const int major = g_RehldsApi->GetMajorVersion();
    const int minor = g_RehldsApi->GetMinorVersion();
    if (major != REHLDS_API_VERSION_MAJOR) {
        char buf[192];
        std::snprintf(buf, sizeof(buf), "[ReZE Native] ReHLDS API major mismatch: expected %d, got %d.%d.",
                      REHLDS_API_VERSION_MAJOR, major, minor);
        reze::engine::LogError(buf);
        g_RehldsApi = nullptr;
        return false;
    }

    g_RehldsFuncs = g_RehldsApi->GetFuncs();
    g_RehldsHookchains = g_RehldsApi->GetHookchains();
    g_RehldsSvs = g_RehldsApi->GetServerStatic();

    if (g_RehldsHookchains) {
        g_RehldsHookchains->SV_AllowPhysent()->registerHook(&Hook_SV_AllowPhysent);
        g_RehldsHooked = true;
    }

    char buf[160];
    std::snprintf(buf, sizeof(buf), "[ReZE Native] Acquired ReHLDS API v%d.%d.", major, minor);
    reze::engine::LogInfo(buf);
    return true;
}

void ShutdownRehldsApi() {
    if (g_RehldsHooked && g_RehldsHookchains) {
        g_RehldsHookchains->SV_AllowPhysent()->unregisterHook(&Hook_SV_AllowPhysent);
        g_RehldsHooked = false;
    }
    g_RehldsApi = nullptr;
    g_RehldsFuncs = nullptr;
    g_RehldsHookchains = nullptr;
    g_RehldsSvs = nullptr;
}

void ResolveDirectories() {
    if (gpMetaUtilFuncs && gpMetaUtilFuncs->pfnGetGameInfo) {
        const char* gameDir = GET_GAME_INFO(PLID, GINFO_GAMEDIR);
        if (gameDir && gameDir[0]) {
            g_CstrikeDir = gameDir;
        }
    }
    if (g_CstrikeDir.empty()) {
        g_CstrikeDir = "cstrike";
    }
    g_ScriptsDir = g_CstrikeDir + "/addons/reze/scripts";
}

// Dynamic server command trampoline
void SrvCmd_DynamicDispatch() {
    const int argc = g_engfuncs.pfnCmd_Argc ? g_engfuncs.pfnCmd_Argc() : 0;
    if (argc <= 0) return;

    const char* cmd = g_engfuncs.pfnCmd_Argv(0);
    std::vector<std::string> args;
    for (int i = 1; i < argc; ++i) {
        const char* a = g_engfuncs.pfnCmd_Argv(i);
        args.emplace_back(a ? a : "");
    }
    reze::events::OnServerCommand(cmd ? cmd : "", args);
}

void SrvCmd_Reload() {
    std::string err;
    if (reze::vm::Reload(&err)) {
        const auto stats = reze::vm::GetStats();
        char buf[256];
        std::snprintf(buf, sizeof(buf),
                      "[ReZE Native] QuickJS-ng reloaded cleanly (reload #%u in %.2f ms, timers=%zu).\n",
                      stats.reloadCount, stats.lastReloadMs, stats.activeTimers);
        reze::engine::ServerPrint(buf);
    } else {
        char buf[512];
        std::snprintf(buf, sizeof(buf),
                      "[ReZE Native] QuickJS-ng reload FAILED (rolled back safely): %s\n",
                      err.c_str());
        reze::engine::ServerPrint(buf);
    }
}

void SrvCmd_NativeStatus() {
    const int argc = g_engfuncs.pfnCmd_Argc ? g_engfuncs.pfnCmd_Argc() : 0;
    std::vector<std::string> args;
    for (int i = 1; i < argc; ++i) {
        const char* a = g_engfuncs.pfnCmd_Argv(i);
        args.emplace_back(a ? a : "");
    }

    // Give JS handler first opportunity to print rich status
    if (reze::events::OnServerCommand("reze_native_status", args)) {
        return;
    }

    // Fallback native diagnostics if JS hasn't registered a custom handler
    int rhMaj = 0, rhMin = 0, rgMaj = 0, rgMin = 0;
    reze::engine::GetApiVersions(rhMaj, rhMin, rgMaj, rgMin);
    const auto vmStats = reze::vm::GetStats();
    const auto& bsp = reze::bsp::GetCurrent();

    char buf[512];
    std::snprintf(buf, sizeof(buf),
                  "[ReZE Native v%s] ReHLDS=%d.%d ReGameDLL=%d.%d | VM=%s reloads=%u events=%llu errors=%llu peak=%.3fms timers=%zu | BSP=%s (%s, ents=%zu, objs=%zu)\n",
                  reze::kNativeVersion,
                  rhMaj, rhMin, rgMaj, rgMin,
                  vmStats.initialized ? "READY" : "OFF",
                  vmStats.reloadCount,
                  static_cast<unsigned long long>(vmStats.eventsDispatched),
                  static_cast<unsigned long long>(vmStats.exceptionsCaught),
                  vmStats.peakEventMs,
                  vmStats.activeTimers,
                  bsp.mapName.c_str(),
                  bsp.valid ? "valid" : "unloaded",
                  bsp.entities.size(),
                  bsp.objectives.size());
    reze::engine::ServerPrint(buf);
}

// ============================================================================
// Metamod-R DLL Callbacks
// ============================================================================

void MM_ServerActivate_Post(edict_t* pEdictList, int edictCount, int clientMax) {
    (void)pEdictList;
    (void)edictCount;
    (void)clientMax;

    ResolveDirectories();

    const std::string mapName = reze::engine::GetMapName();
    reze::bsp::LoadForCurrentMap(g_CstrikeDir, mapName);
    reze::internal::OnBridgeMapStart();

    g_LastTick10Hz = gpGlobals ? static_cast<double>(gpGlobals->time) : 0.0;
    g_Tick10HzCounter = 0;

    if (!g_VmBooted) {
        g_VmBooted = reze::vm::Init(g_ScriptsDir);
    }

    reze::events::OnMapStart(mapName.c_str());
    RETURN_META(MRES_IGNORED);
}

void MM_ServerDeactivate() {
    reze::events::OnMapEnd();
    reze::internal::OnBridgeMapEnd();
    reze::bsp::Clear();

    g_SemiclipTeam.fill(0);
    g_HideMode.fill(reze::HideMode::Off);
    g_HideRadius.fill(0.0f);
    g_HideRadiusSq.fill(0.0f);
    g_HideMask.fill(0u);
    g_EspViewerMask = 0u;
    g_EspTargetMask = 0u;
    g_EspAppliedMask = 0u;
    g_EspR = 255;
    g_EspG = 40;
    g_EspB = 40;
    g_EspAmt = 170;
    g_EspRenderMode = 3;

    reze::vm::RunIdleGC();
    RETURN_META(MRES_IGNORED);
}

// ESP through-wall glow, applied on the live player edicts each frame. NOTE: the
// per-viewer packet hooks (pfnAddToFullPack override, SV_CreatePacketEntities hookchain)
// are NOT invoked by ReHLDS 3.15's hot packet path (verified empirically), so the glow
// is set on edict->v render fields instead: kRenderGlow has no depth test => through walls.
void ApplyEspEdictGlow() {
    const uint32_t want = g_EspTargetMask;
    const uint32_t toApply = want & ~g_EspAppliedMask;
    const uint32_t toRestore = g_EspAppliedMask & ~want;
    if (!toApply && !toRestore) return;
    for (int i = 1; i <= reze::kMaxPlayers; ++i) {
        const uint32_t bit = PlayerBit(i);
        if (!(toApply & bit) && !(toRestore & bit)) continue;
        edict_t* ent = g_engfuncs.pfnPEntityOfEntIndex ? g_engfuncs.pfnPEntityOfEntIndex(i) : nullptr;
        if (!ent) continue;
        if (toApply & bit) {
            ent->v.rendermode = g_EspRenderMode;
            ent->v.renderfx = 0;
            ent->v.renderamt = static_cast<float>(g_EspAmt);
            ent->v.rendercolor.x = static_cast<float>(g_EspR);
            ent->v.rendercolor.y = static_cast<float>(g_EspG);
            ent->v.rendercolor.z = static_cast<float>(g_EspB);
        } else {
            ent->v.rendermode = 0; // kRenderNormal
            ent->v.renderfx = 0;
            ent->v.renderamt = 255.0f;
            ent->v.rendercolor.x = 255.0f;
            ent->v.rendercolor.y = 255.0f;
            ent->v.rendercolor.z = 255.0f;
        }
    }
    g_EspAppliedMask = want;
}

void MM_StartFrame() {
    if (!gpGlobals) {
        RETURN_META(MRES_IGNORED);
    }

    const double now = static_cast<double>(gpGlobals->time);
    reze::vm::PumpFrame(now);
    ApplyEspEdictGlow();

    if (now < g_LastTick10Hz) {
        g_LastTick10Hz = now;
    }

    if (now - g_LastTick10Hz >= 0.1) {
        g_LastTick10Hz = now;
        reze::internal::OnBridgeTick10Hz(now);
        reze::events::OnFrameTick10Hz(now);

        ++g_Tick10HzCounter;
        if (g_Tick10HzCounter >= 10) {
            g_Tick10HzCounter = 0;
            reze::events::OnFrameTick1Hz(now);
        }
    }

    RETURN_META(MRES_IGNORED);
}

BOOL MM_ClientConnect(edict_t* pEntity, const char* pszName, const char* pszAddress, char szRejectReason[128]) {
    (void)szRejectReason;
    const int id = GetEdictIndexSafe(pEntity);
    if (id >= 1 && id <= reze::kMaxPlayers) {
        const auto res = reze::events::OnPlayerConnect(id, pszName ? pszName : "", pszAddress ? pszAddress : "");
        if (res == reze::HookResult::Supercede) {
            RETURN_META_VALUE(MRES_SUPERCEDE, FALSE);
        }
    }
    RETURN_META_VALUE(MRES_IGNORED, TRUE);
}

void MM_ClientPutInServer(edict_t* pEntity) {
    const int id = GetEdictIndexSafe(pEntity);
    if (id >= 1 && id <= reze::kMaxPlayers) {
        g_SemiclipTeam[id] = 0;
        g_HideMode[id] = reze::HideMode::Off;
        g_HideRadius[id] = 0.0f;
        g_HideRadiusSq[id] = 0.0f;
        g_HideMask[id] = 0u;
        const uint32_t bit = PlayerBit(id);
        g_EspViewerMask &= ~bit;
        g_EspTargetMask &= ~bit;
        reze::internal::OnBridgePlayerPutInServer(id);
        reze::events::OnPlayerPutInServer(id);
    }
    RETURN_META(MRES_IGNORED);
}

void MM_ClientDisconnect(edict_t* pEntity) {
    const int id = GetEdictIndexSafe(pEntity);
    if (id >= 1 && id <= reze::kMaxPlayers) {
        g_SemiclipTeam[id] = 0;
        g_HideMode[id] = reze::HideMode::Off;
        g_HideRadius[id] = 0.0f;
        g_HideRadiusSq[id] = 0.0f;
        g_HideMask[id] = 0u;
        const uint32_t bit = PlayerBit(id);
        g_EspViewerMask &= ~bit;
        g_EspTargetMask &= ~bit;
        reze::internal::OnBridgePlayerDisconnect(id);
        reze::events::OnPlayerDisconnect(id, "");
    }
    RETURN_META(MRES_IGNORED);
}

void MM_ClientCommand(edict_t* pEntity) {
    const int id = GetEdictIndexSafe(pEntity);
    if (id < 1 || id > reze::kMaxPlayers) {
        RETURN_META(MRES_IGNORED);
    }

    const char* cmd = g_engfuncs.pfnCmd_Argv ? g_engfuncs.pfnCmd_Argv(0) : "";
    const char* args = g_engfuncs.pfnCmd_Args ? g_engfuncs.pfnCmd_Args() : "";
    if (!cmd) cmd = "";
    if (!args) args = "";

    // Intercept GoldSrc menuselect for native menus
    if (std::strcmp(cmd, "menuselect") == 0 && g_engfuncs.pfnCmd_Argc && g_engfuncs.pfnCmd_Argc() >= 2) {
        const int slot = std::atoi(g_engfuncs.pfnCmd_Argv(1));
        if (reze::internal::HandlePlayerMenuChoice(id, slot)) {
            RETURN_META(MRES_SUPERCEDE);
        }
    }

    const auto res = reze::events::OnClientCommand(id, cmd, args);
    if (res == reze::HookResult::Supercede || res == reze::HookResult::Handled) {
        RETURN_META(MRES_SUPERCEDE);
    }
    RETURN_META(MRES_IGNORED);
}

// O(1) Network-Level `/hide`: skips entity_state_s packing before network write!
int MM_AddToFullPack(struct entity_state_s* state, int e, edict_t* ent, edict_t* host,
                     int hostflags, int player, unsigned char* pSet) {
    (void)e;
    (void)hostflags;
    (void)pSet;

    if (player && host && ent && host != ent) {
        const int maxClients = gpGlobals ? gpGlobals->maxClients : reze::kMaxPlayers;
        const int hostId = GetEdictIndexSafe(host);
        const int entId = GetEdictIndexSafe(ent);

        if (hostId >= 1 && hostId <= maxClients && entId >= 1 && entId <= maxClients) {
            const uint32_t hostBit = PlayerBit(hostId);
            const uint32_t entBit = PlayerBit(entId);
            // Per-viewer through-wall glow: rewrite only the packed state copy, so the
            // live entity and all other viewers are unaffected. Independent of /hide.
            if ((g_EspViewerMask & hostBit) != 0u && (g_EspTargetMask & entBit) != 0u) {
                state->rendermode = g_EspRenderMode;
                state->renderfx = 0;
                state->renderamt = g_EspAmt;
                state->rendercolor.r = static_cast<byte>(g_EspR);
                state->rendercolor.g = static_cast<byte>(g_EspG);
                state->rendercolor.b = static_cast<byte>(g_EspB);
            }

            const reze::HideMode mode = g_HideMode[hostId];
            if (mode != reze::HideMode::Off && (g_HideMask[hostId] & entBit) != 0u) {
                if (mode == reze::HideMode::Teammates) {
                    RETURN_META_VALUE(MRES_SUPERCEDE, 0);
                }
                if (mode == reze::HideMode::Distance) {
                    const float dx = host->v.origin.x - ent->v.origin.x;
                    const float dy = host->v.origin.y - ent->v.origin.y;
                    const float dz = host->v.origin.z - ent->v.origin.z;
                    if ((dx * dx + dy * dy + dz * dz) <= g_HideRadiusSq[hostId]) {
                        RETURN_META_VALUE(MRES_SUPERCEDE, 0);
                    }
                }
            }
        }
    }

    RETURN_META_VALUE(MRES_IGNORED, 1);
}

void MM_Use(edict_t* pentUsed, edict_t* pentOther) {
    if (!pentUsed) {
        RETURN_META(MRES_IGNORED);
    }

    const int entIdx = GetEdictIndexSafe(pentUsed);
    const int otherIdx = pentOther ? GetEdictIndexSafe(pentOther) : 0;
    const char* cls = (pentUsed->v.classname != 0) ? STRING(pentUsed->v.classname) : "";

    if (std::strcmp(cls, "game_text") == 0) {
        const char* tname = (pentUsed->v.targetname != 0) ? STRING(pentUsed->v.targetname) : "";
        const char* msg = (pentUsed->v.message != 0) ? STRING(pentUsed->v.message) : "";
        reze::events::OnGameText(entIdx, otherIdx, tname, msg, 4.0f);
    }

    const auto res = reze::events::OnEntityUse(entIdx, otherIdx, otherIdx, 2 /* USE_TOGGLE */, 0.0f);
    if (res == reze::HookResult::Supercede) {
        RETURN_META(MRES_SUPERCEDE);
    }
    RETURN_META(MRES_IGNORED);
}

void MM_Touch(edict_t* pentTouched, edict_t* pentOther) {
    if (!pentTouched || !pentOther) {
        RETURN_META(MRES_IGNORED);
    }

    const int maxClients = gpGlobals ? gpGlobals->maxClients : reze::kMaxPlayers;
    const int entIdx = GetEdictIndexSafe(pentTouched);
    const int otherIdx = GetEdictIndexSafe(pentOther);

    // Filter out worldspawn (0) and player-player floor spam; forward non-player trigger touches
    if (entIdx > maxClients && otherIdx >= 1 && otherIdx <= maxClients) {
        const auto res = reze::events::OnEntityTouch(entIdx, otherIdx);
        if (res == reze::HookResult::Supercede) {
            RETURN_META(MRES_SUPERCEDE);
        }
    }

    RETURN_META(MRES_IGNORED);
}

DLL_FUNCTIONS g_DllFuncTable = {
    nullptr,              // pfnGameInit
    nullptr,              // pfnSpawn
    nullptr,              // pfnThink
    MM_Use,               // pfnUse
    MM_Touch,             // pfnTouch
    nullptr,              // pfnBlocked
    nullptr,              // pfnKeyValue
    nullptr,              // pfnSave
    nullptr,              // pfnRestore
    nullptr,              // pfnSetAbsBox
    nullptr,              // pfnSaveWriteFields
    nullptr,              // pfnSaveReadFields
    nullptr,              // pfnSaveGlobalState
    nullptr,              // pfnRestoreGlobalState
    nullptr,              // pfnResetGlobalState
    MM_ClientConnect,     // pfnClientConnect
    MM_ClientDisconnect,  // pfnClientDisconnect
    nullptr,              // pfnClientKill
    MM_ClientPutInServer, // pfnClientPutInServer
    MM_ClientCommand,     // pfnClientCommand
    nullptr,              // pfnClientUserInfoChanged
    nullptr,              // pfnServerActivate (PRE unused; we use POST)
    MM_ServerDeactivate,  // pfnServerDeactivate
    nullptr,              // pfnPlayerPreThink
    nullptr,              // pfnPlayerPostThink
    MM_StartFrame,        // pfnStartFrame
    nullptr,              // pfnParmsNewLevel
    nullptr,              // pfnParmsChangeLevel
    nullptr,              // pfnGetGameDescription
    nullptr,              // pfnPlayerCustomization
    nullptr,              // pfnSpectatorConnect
    nullptr,              // pfnSpectatorDisconnect
    nullptr,              // pfnSpectatorThink
    nullptr,              // pfnSys_Error
    nullptr,              // pfnPM_Move
    nullptr,              // pfnPM_Init
    nullptr,              // pfnPM_FindTextureType
    nullptr,              // pfnSetupVisibility
    nullptr,              // pfnUpdateClientData
    MM_AddToFullPack,     // pfnAddToFullPack
    nullptr,              // pfnCreateBaseline
    nullptr,              // pfnRegisterEncoders
    nullptr,              // pfnGetWeaponData
    nullptr,              // pfnCmdStart
    nullptr,              // pfnCmdEnd
    nullptr,              // pfnConnectionlessPacket
    nullptr,              // pfnGetHullBounds
    nullptr,              // pfnCreateInstancedBaselines
    nullptr,              // pfnInconsistentFile
    nullptr               // pfnAllowLagCompensation
};

DLL_FUNCTIONS g_DllFuncTablePost = {
    nullptr,                // pfnGameInit
    nullptr,                // pfnSpawn
    nullptr,                // pfnThink
    nullptr,                // pfnUse
    nullptr,                // pfnTouch
    nullptr,                // pfnBlocked
    nullptr,                // pfnKeyValue
    nullptr,                // pfnSave
    nullptr,                // pfnRestore
    nullptr,                // pfnSetAbsBox
    nullptr,                // pfnSaveWriteFields
    nullptr,                // pfnSaveReadFields
    nullptr,                // pfnSaveGlobalState
    nullptr,                // pfnRestoreGlobalState
    nullptr,                // pfnResetGlobalState
    nullptr,                // pfnClientConnect
    nullptr,                // pfnClientDisconnect
    nullptr,                // pfnClientKill
    nullptr,                // pfnClientPutInServer
    nullptr,                // pfnClientCommand
    nullptr,                // pfnClientUserInfoChanged
    MM_ServerActivate_Post, // pfnServerActivate (POST)
    nullptr,                // pfnServerDeactivate
    nullptr,                // pfnPlayerPreThink
    nullptr,                // pfnPlayerPostThink
    nullptr,                // pfnStartFrame
    nullptr,                // pfnParmsNewLevel
    nullptr,                // pfnParmsChangeLevel
    nullptr,                // pfnGetGameDescription
    nullptr,                // pfnPlayerCustomization
    nullptr,                // pfnSpectatorConnect
    nullptr,                // pfnSpectatorDisconnect
    nullptr,                // pfnSpectatorThink
    nullptr,                // pfnSys_Error
    nullptr,                // pfnPM_Move
    nullptr,                // pfnPM_Init
    nullptr,                // pfnPM_FindTextureType
    nullptr,                // pfnSetupVisibility
    nullptr,                // pfnUpdateClientData
    nullptr,                // pfnAddToFullPack
    nullptr,                // pfnCreateBaseline
    nullptr,                // pfnRegisterEncoders
    nullptr,                // pfnGetWeaponData
    nullptr,                // pfnCmdStart
    nullptr,                // pfnCmdEnd
    nullptr,                // pfnConnectionlessPacket
    nullptr,                // pfnGetHullBounds
    nullptr,                // pfnCreateInstancedBaselines
    nullptr,                // pfnInconsistentFile
    nullptr                 // pfnAllowLagCompensation
};

META_FUNCTIONS g_MetaFunctionTable = {
    nullptr,                 // pfnGetEntityAPI
    nullptr,                 // pfnGetEntityAPI_Post
    GetEntityAPI2,           // pfnGetEntityAPI2
    GetEntityAPI2_Post,      // pfnGetEntityAPI2_Post
    GetNewDLLFunctions,      // pfnGetNewDLLFunctions
    nullptr,                 // pfnGetNewDLLFunctions_Post
    GetEngineFunctions,      // pfnGetEngineFunctions
    GetEngineFunctions_Post  // pfnGetEngineFunctions_Post
};

} // namespace

// ============================================================================
// ReHLDS Helpers & O(1) Semiclip / Network /hide Implementations
// ============================================================================

namespace reze::internal {

void GetRehldsApiVersion(int& major, int& minor) {
    if (g_RehldsApi) {
        major = g_RehldsApi->GetMajorVersion();
        minor = g_RehldsApi->GetMinorVersion();
    } else {
        major = 0;
        minor = 0;
    }
}

double RehldsGetRealTime() {
    if (g_RehldsFuncs && g_RehldsFuncs->GetRealTime) {
        return g_RehldsFuncs->GetRealTime();
    }
    return gpGlobals ? static_cast<double>(gpGlobals->time) : 0.0;
}

bool RehldsEmitSound(int ent, int recipient, int channel, const char* sample,
                     float vol, float attn, int flags, int pitch) {
    if (!sample || !sample[0]) return false;

    edict_t* pEnt = g_engfuncs.pfnPEntityOfEntIndex ? g_engfuncs.pfnPEntityOfEntIndex(ent) : nullptr;
    if (!pEnt) return false;

    if (g_RehldsFuncs && g_RehldsFuncs->SV_EmitSound2) {
        IGameClient* cl = nullptr;
        if (recipient > 0 && g_RehldsSvs && recipient <= g_RehldsSvs->GetMaxClients()) {
            cl = g_RehldsSvs->GetClient(recipient - 1);
        }
        return g_RehldsFuncs->SV_EmitSound2(pEnt, cl, channel, sample, vol, attn, flags, pitch, 0, nullptr);
    }

    if (g_engfuncs.pfnEmitSound) {
        g_engfuncs.pfnEmitSound(pEnt, channel, sample, vol, attn, flags, pitch);
        return true;
    }
    return false;
}

std::string RehldsGetPlayerIp(int id) {
    if (!g_RehldsSvs || id < 1 || id > g_RehldsSvs->GetMaxClients()) {
        return "";
    }
    IGameClient* cl = g_RehldsSvs->GetClient(id - 1);
    if (!cl || cl->IsFakeClient()) {
        return "";
    }
    INetChan* chan = cl->GetNetChan();
    if (!chan) {
        return "";
    }
    const netadr_t* adr = chan->GetRemoteAdr();
    if (!adr) {
        return "";
    }
    if (adr->type == NA_LOOPBACK) {
        return "loopback";
    }
    if (adr->type == NA_IP) {
        char buf[32];
        std::snprintf(buf, sizeof(buf), "%u.%u.%u.%u",
                      static_cast<unsigned>(adr->ip[0]),
                      static_cast<unsigned>(adr->ip[1]),
                      static_cast<unsigned>(adr->ip[2]),
                      static_cast<unsigned>(adr->ip[3]));
        return std::string(buf);
    }
    return "";
}

} // namespace reze::internal

namespace reze::engine {

std::string GetCstrikeDir() {
    if (g_CstrikeDir.empty()) ResolveDirectories();
    return g_CstrikeDir;
}

std::string GetNativeScriptsDir() {
    if (g_ScriptsDir.empty()) ResolveDirectories();
    return g_ScriptsDir;
}

void RegisterServerCommand(const char* cmdName) {
    if (!cmdName || !cmdName[0] || !g_engfuncs.pfnAddServerCommand) return;

    std::string key(cmdName);
    if (key == "reze_js_reload" || key == "reze_scripts_reload" || key == "reze_native_status") {
        // Already bound directly to native trampolines that delegate to JS
        return;
    }

    if (g_RegisteredSrvCmds.insert(key).second) {
        auto stored = std::make_unique<std::string>(key);
        const char* rawName = stored->c_str();
        g_SrvCmdStorage.push_back(std::move(stored));
        g_engfuncs.pfnAddServerCommand(const_cast<char*>(rawName), &SrvCmd_DynamicDispatch);
    }
}

void SetSemiclipMode(SemiclipMode mode) {
    g_SemiclipMode = mode;
}

SemiclipMode GetSemiclipMode() {
    return g_SemiclipMode;
}

void SetSemiclipTeam(int playerId, int logicalTeam) {
    if (playerId >= 1 && playerId <= kMaxPlayers) {
        g_SemiclipTeam[playerId] = logicalTeam;
    }
}

void SetPlayerHideMode(int playerId, HideMode mode, float radius) {
    if (playerId < 1 || playerId > kMaxPlayers) return;
    g_HideMode[playerId] = mode;
    g_HideRadius[playerId] = (radius > 0.0f) ? radius : 0.0f;
    g_HideRadiusSq[playerId] = g_HideRadius[playerId] * g_HideRadius[playerId];
    RefreshHideMasks();
}

HideMode GetPlayerHideMode(int playerId, float* outRadius) {
    if (playerId < 1 || playerId > kMaxPlayers) {
        if (outRadius) *outRadius = 0.0f;
        return HideMode::Off;
    }
    if (outRadius) *outRadius = g_HideRadius[playerId];
    return g_HideMode[playerId];
}

void SetPlayerHideMask(int hostId, uint32_t mask) {
    if (hostId >= 1 && hostId <= kMaxPlayers) {
        g_HideMask[hostId] = mask;
    }
}

void SetEsp(uint32_t viewers, uint32_t targets, int r, int g, int b, int amt, int rendermode) {
    g_EspViewerMask = viewers;
    g_EspTargetMask = targets;
    g_EspR = r;
    g_EspG = g;
    g_EspB = b;
    g_EspAmt = amt;
    g_EspRenderMode = rendermode;
}

void GetEsp(uint32_t* viewers, uint32_t* targets, int* r, int* g, int* b, int* amt, int* rendermode) {
    if (viewers) *viewers = g_EspViewerMask;
    if (targets) *targets = g_EspTargetMask;
    if (r) *r = g_EspR;
    if (g) *g = g_EspG;
    if (b) *b = g_EspB;
    if (amt) *amt = g_EspAmt;
    if (rendermode) *rendermode = g_EspRenderMode;
}

uint32_t GetPlayerHideMask(int hostId) {
    if (hostId < 1 || hostId > kMaxPlayers) return 0u;
    return g_HideMask[hostId];
}

void RefreshHideMasks() {
    const int maxClients = gpGlobals ? std::min(gpGlobals->maxClients, kMaxPlayers) : kMaxPlayers;
    for (int host = 1; host <= maxClients; ++host) {
        if (g_HideMode[host] == HideMode::Off) {
            g_HideMask[host] = 0u;
            continue;
        }
        const CsTeam hostTeam = GetPlayerTeam(host);
        if (hostTeam != CsTeam::CT && hostTeam != CsTeam::Terrorist) {
            g_HideMask[host] = 0u;
            continue;
        }
        uint32_t mask = 0u;
        for (int other = 1; other <= maxClients; ++other) {
            if (other == host) continue;
            if (!IsPlayerConnected(other)) continue;
            if (GetPlayerTeam(other) == hostTeam) {
                mask |= PlayerBit(other);
            }
        }
        g_HideMask[host] = mask;
    }
}

} // namespace reze::engine

// ============================================================================
// Metamod-R C Exports
// ============================================================================

extern "C" {

__attribute__((visibility("default")))
void WINAPI GiveFnptrsToDll(enginefuncs_t* pengfuncsFromEngine, globalvars_t* pGlobals) {
    std::memcpy(&g_engfuncs, pengfuncsFromEngine, sizeof(enginefuncs_t));
    gpGlobals = pGlobals;
}

__attribute__((visibility("default")))
int Meta_Query(char* interfaceVersion, plugin_info_t** pPlugInfo, mutil_funcs_t* pMetaUtilFuncs) {
    (void)interfaceVersion;
    *pPlugInfo = &Plugin_info;
    gpMetaUtilFuncs = pMetaUtilFuncs;
    return TRUE;
}

__attribute__((visibility("default")))
int Meta_Attach(PLUG_LOADTIME now, META_FUNCTIONS* pFunctionTable,
                meta_globals_t* pMGlobals, gamedll_funcs_t* pGamedllFuncs) {
    (void)now;
    if (!pMGlobals || !pFunctionTable) {
        return FALSE;
    }

    gpMetaGlobals = pMGlobals;
    gpGamedllFuncs = pGamedllFuncs;
    std::memcpy(pFunctionTable, &g_MetaFunctionTable, sizeof(META_FUNCTIONS));

    ResolveDirectories();
    InitRehldsApi();

    void* gameDllSym = (pGamedllFuncs && pGamedllFuncs->dllapi_table)
                           ? reinterpret_cast<void*>(pGamedllFuncs->dllapi_table->pfnGameInit)
                           : nullptr;
    reze::internal::InitReGameHooks(gameDllSym);

    if (g_engfuncs.pfnCVarRegister) {
        g_engfuncs.pfnCVarRegister(&g_CvarNativeStandalone);
    }

    if (g_engfuncs.pfnAddServerCommand) {
        g_engfuncs.pfnAddServerCommand(const_cast<char*>("reze_js_reload"), &SrvCmd_Reload);
        g_engfuncs.pfnAddServerCommand(const_cast<char*>("reze_scripts_reload"), &SrvCmd_Reload);
        g_engfuncs.pfnAddServerCommand(const_cast<char*>("reze_native_status"), &SrvCmd_NativeStatus);
    }

    char buf[192];
    std::snprintf(buf, sizeof(buf), "[ReZE Native] Attached ReZE Native v%s (scripts: %s).",
                  reze::kNativeVersion, g_ScriptsDir.c_str());
    reze::engine::LogInfo(buf);
    return TRUE;
}

__attribute__((visibility("default")))
int Meta_Detach(PLUG_LOADTIME now, PL_UNLOAD_REASON reason) {
    (void)now;
    (void)reason;

    reze::vm::Shutdown();
    g_VmBooted = false;
    reze::bsp::Clear();
    reze::internal::ShutdownReGameHooks();
    ShutdownRehldsApi();

    reze::engine::LogInfo("[ReZE Native] Detached cleanly.");
    return TRUE;
}

__attribute__((visibility("default")))
int GetEntityAPI2(DLL_FUNCTIONS* pFunctionTable, int* interfaceVersion) {
    if (!pFunctionTable || !interfaceVersion) return FALSE;
    if (*interfaceVersion != INTERFACE_VERSION) {
        *interfaceVersion = INTERFACE_VERSION;
        return FALSE;
    }
    std::memcpy(pFunctionTable, &g_DllFuncTable, sizeof(DLL_FUNCTIONS));
    return TRUE;
}

__attribute__((visibility("default")))
int GetEntityAPI2_Post(DLL_FUNCTIONS* pFunctionTable, int* interfaceVersion) {
    if (!pFunctionTable || !interfaceVersion) return FALSE;
    if (*interfaceVersion != INTERFACE_VERSION) {
        *interfaceVersion = INTERFACE_VERSION;
        return FALSE;
    }
    std::memcpy(pFunctionTable, &g_DllFuncTablePost, sizeof(DLL_FUNCTIONS));
    return TRUE;
}

__attribute__((visibility("default")))
int GetNewDLLFunctions(NEW_DLL_FUNCTIONS* pNewFunctionTable, int* interfaceVersion) {
    if (!pNewFunctionTable || !interfaceVersion) return FALSE;
    if (*interfaceVersion != NEW_DLL_FUNCTIONS_VERSION) {
        *interfaceVersion = NEW_DLL_FUNCTIONS_VERSION;
        return FALSE;
    }
    std::memset(pNewFunctionTable, 0, sizeof(NEW_DLL_FUNCTIONS));
    return TRUE;
}

__attribute__((visibility("default")))
int GetEngineFunctions(enginefuncs_t* pengfuncsFromEngine, int* interfaceVersion) {
    if (!pengfuncsFromEngine || !interfaceVersion) return FALSE;
    if (*interfaceVersion != ENGINE_INTERFACE_VERSION) {
        *interfaceVersion = ENGINE_INTERFACE_VERSION;
        return FALSE;
    }
    std::memset(pengfuncsFromEngine, 0, sizeof(enginefuncs_t));
    return TRUE;
}

__attribute__((visibility("default")))
int GetEngineFunctions_Post(enginefuncs_t* pengfuncsFromEngine, int* interfaceVersion) {
    if (!pengfuncsFromEngine || !interfaceVersion) return FALSE;
    if (*interfaceVersion != ENGINE_INTERFACE_VERSION) {
        *interfaceVersion = ENGINE_INTERFACE_VERSION;
        return FALSE;
    }
    std::memset(pengfuncsFromEngine, 0, sizeof(enginefuncs_t));
    return TRUE;
}

} // extern "C"

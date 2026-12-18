#include "bridge/plugin_internal.h"
#include "bridge/nextclient.h"
#include "world/mini_json.h"
#include "world/stripper.h"

#include <string_view>

namespace reze::plugin_bridge {

IRehldsApi* g_RehldsApi = nullptr;
const RehldsFuncs_t* g_RehldsFuncs = nullptr;
IRehldsHookchains* g_RehldsHookchains = nullptr;
IRehldsServerStatic* g_RehldsSvs = nullptr;
bool g_RehldsHooked = false;

bool g_VmBooted = false;
std::string g_CstrikeDir;
std::string g_ScriptsDir;

// reze_native_standalone: defaults to "1" — the full ReZE Native stack always
// boots, even when AMX Mod X is loaded in parallel for third-party .amxx plugins.
// Set to "0" to opt back into Phase A coexistence mode.
// Registered at attach; note server.cfg/command line execute after the VM boots,
// so the registered default is what counts at boot.
cvar_t g_CvarNativeStandalone = {
    "reze_native_standalone", const_cast<char*>("1"), 1, 0.0f, nullptr,
};

// reze_enable_selftests: defaults to "0" — the test/stress harnesses under
// native/scripts/tests/ are excluded from production release tarballs and are
// only dynamically imported by main.js when this cvar is "1" (debug/QA runs).
cvar_t g_CvarEnableSelftests = {
    "reze_enable_selftests", const_cast<char*>("0"), 0, 0.0f, nullptr,
};

// Edict occupancy state (seeded at ServerActivate, queried live when active)
bool g_ServerActive = false;
int g_InitialEdictCount = 0;
int g_MaxEdicts = 0;

void GetEdictStats(int& outActive, int& outMax) {
    if (!g_ServerActive) {
        outActive = 0;
        outMax = 0;
        return;
    }
    int active = g_InitialEdictCount;
    if (g_engfuncs.pfnNumberOfEntities) {
        const int live = g_engfuncs.pfnNumberOfEntities();
        if (live > 0) {
            active = live;
        }
    }
    int maxEdicts = g_MaxEdicts;
    if (gpGlobals && gpGlobals->maxEntities > 0) {
        maxEdicts = gpGlobals->maxEntities;
    }
    outActive = active;
    outMax = maxEdicts;
}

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

// Dynamic server commands registered by JS
std::unordered_set<std::string> g_RegisteredSrvCmds;
std::vector<std::unique_ptr<std::string>> g_SrvCmdStorage;

// Tracks whether Metamod's MM_ClientPutInServer fired during native fake-client creation
std::array<bool, reze::kMaxPlayers + 1> g_SawPutInServer{};

int GetEdictIndexSafe(const edict_t* ent) {
    if (!ent || !g_engfuncs.pfnIndexOfEdict) return -1;
    return g_engfuncs.pfnIndexOfEdict(ent);
}

// Canonical 32-slot player bitmask: slot id (1..32) maps to bit (id - 1),
// so slot 32 is bit 31 — never 1u << 32 (UB) and never skipped.
using reze::util::PlayerBit;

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

bool ShouldSemiclipPlayers(const edict_t* ent, const edict_t* viewer) {
    if (g_SemiclipMode == reze::SemiclipMode::Off || !ent || !viewer || ent == viewer ||
        ent->free || viewer->free) {
        return false;
    }
    if (ent->v.deadflag != DEAD_NO || viewer->v.deadflag != DEAD_NO) {
        return false;
    }
    const int maxClients = gpGlobals ? gpGlobals->maxClients : reze::kMaxPlayers;
    const int entIdx = GetEdictIndexSafe(ent);
    const int viewerIdx = GetEdictIndexSafe(viewer);
    if (entIdx < 1 || entIdx > maxClients || viewerIdx < 1 || viewerIdx > maxClients) {
        return false;
    }
    const int tEnt = NormalizeSemiclipTeam(entIdx);
    const int tViewer = NormalizeSemiclipTeam(viewerIdx);
    if (tEnt == 0 || tEnt != tViewer) {
        return false;
    }
    return g_SemiclipMode == reze::SemiclipMode::AllTeammates ||
           (g_SemiclipMode == reze::SemiclipMode::HumansOnly && tViewer == 1);
}

// ReHLDS SV_AllowPhysent O(1) Semiclip hook
bool Hook_SV_AllowPhysent(IRehldsHook_SV_AllowPhysent* chain, edict_t* check, edict_t* sv_player) {
    // Native boss entities are PASS-THROUGH (anti-stuck) to players: keeping
    // them out of the player physent list stops players from getting stuck
    // inside the motor-driven boss hull (MOVETYPE_NONE + SetEntityOrigin never
    // pushes overlapping entities out of a solid). boss_motor's
    // ApplySpawnSeparation / 60 Hz separation supplies the pushback instead,
    // and MM_AddToFullPack_Post mirrors SOLID_NOT in the PDU so client
    // prediction matches the server.
    if (check && sv_player && check != sv_player) {
        const int checkIdx = GetEdictIndexSafe(check);
        if (checkIdx > 0 && reze::engine::IsBossEntity(checkIdx)) {
            return false;
        }
    }
    if (ShouldSemiclipPlayers(check, sv_player)) {
        return false;
    }

    return chain->callNext(check, sv_player);
}

// ReHLDS Mod_LoadBrushModel BSP LUMP_ENTITIES Stripper hook
void Hook_Mod_LoadBrushModel(IRehldsHook_Mod_LoadBrushModel* chain, model_t* mod, void* buffer) {
    chain->callNext(mod, buffer);

    if (!mod || !mod->entities || !mod->name[0]) {
        return;
    }

    const std::string normName = reze::json::NormalizeSlashes(mod->name, false);
    const std::string_view svName(normName);
    if (svName.size() <= 9 ||
        !reze::json::EqualsIgnoreCaseAscii(svName.substr(0, 5), "maps/") ||
        !reze::json::EqualsIgnoreCaseAscii(svName.substr(svName.size() - 4), ".bsp")) {
        return;
    }

    const std::string mapName(svName.substr(5, svName.size() - 9));
    if (mapName.empty() ||
        mapName.find('/') != std::string::npos ||
        mapName.find("..") != std::string::npos) {
        return;
    }

    if (g_CstrikeDir.empty()) {
        ResolveDirectories();
    }

    if (char* patched = reze::stripper::ApplyToEntityLump(g_CstrikeDir, mapName, mod->entities)) {
        mod->entities = patched;
        const auto st = reze::stripper::GetStats();
        char buf[256];
        std::snprintf(buf, sizeof(buf),
                      "[ReZE Stripper] Patched %s (filtered=%u, modified=%u, added=%u).",
                      mapName.c_str(), st.filteredCount, st.modifiedCount, st.addedCount);
        reze::engine::LogInfo(buf);
    }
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
        if (auto* brushReg = g_RehldsHookchains->Mod_LoadBrushModel()) {
            brushReg->registerHook(&Hook_Mod_LoadBrushModel);
        }
        reze::nextclient::Init(g_RehldsHookchains, g_RehldsFuncs);
        g_RehldsHooked = true;
    }

    char buf[160];
    std::snprintf(buf, sizeof(buf), "[ReZE Native] Acquired ReHLDS API v%d.%d.", major, minor);
    reze::engine::LogInfo(buf);
    return true;
}

void ShutdownRehldsApi() {
    if (g_RehldsHooked && g_RehldsHookchains) {
        reze::nextclient::Shutdown(g_RehldsHookchains);
        if (auto* brushReg = g_RehldsHookchains->Mod_LoadBrushModel()) {
            brushReg->unregisterHook(&Hook_Mod_LoadBrushModel);
        }
        g_RehldsHookchains->SV_AllowPhysent()->unregisterHook(&Hook_SV_AllowPhysent);
        g_RehldsHooked = false;
    }
    reze::stripper::ResetMapState();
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
    int edictCount = 0;
    int maxEdicts = 0;
    GetEdictStats(edictCount, maxEdicts);

    char buf[512];
    std::snprintf(buf, sizeof(buf),
                  "[ReZE Native v%s] ReHLDS=%d.%d ReGameDLL=%d.%d | VM=%s reloads=%u events=%llu errors=%llu peak=%.3fms timers=%zu | edicts=%d/%d | BSP=%s (%s, ents=%zu, objs=%zu)\n",
                  reze::kNativeVersion,
                  rhMaj, rhMin, rgMaj, rgMin,
                  vmStats.initialized ? "READY" : "OFF",
                  vmStats.reloadCount,
                  static_cast<unsigned long long>(vmStats.eventsDispatched),
                  static_cast<unsigned long long>(vmStats.exceptionsCaught),
                  vmStats.peakEventMs,
                  vmStats.activeTimers,
                  edictCount,
                  maxEdicts,
                  bsp.mapName.c_str(),
                  bsp.valid ? "valid" : "unloaded",
                  bsp.entities.size(),
                  bsp.objectives.size());
    reze::engine::ServerPrint(buf);
}

void SrvCmd_PerfDump() {
    const int argc = g_engfuncs.pfnCmd_Argc ? g_engfuncs.pfnCmd_Argc() : 0;
    std::string tag;
    if (argc >= 2) {
        const char* a = g_engfuncs.pfnCmd_Argv(1);
        if (a && a[0]) tag = a;
    }
    reze::vm::DumpPerfReport(tag.empty() ? nullptr : tag.c_str());
}

void SrvCmd_PerfReset() {
    reze::vm::ResetPerf();
    reze::engine::ServerPrint("[ReZE Native] Perf profiler state reset.\n");
}


} // namespace reze::plugin_bridge

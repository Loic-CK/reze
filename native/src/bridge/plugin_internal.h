#pragma once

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

#include "../engine_api.h"

#include <archtypes.h>
#include <osconfig.h>
#include <maintypes.h>
#undef MAX_PATH
#include <extdll.h>
#undef min
#undef max
#include <entity_state.h>
#include <meta_api.h>
#include <rehlds_api.h>

extern enginefuncs_t g_engfuncs;
extern globalvars_t* gpGlobals;
extern meta_globals_t* gpMetaGlobals;
extern gamedll_funcs_t* gpGamedllFuncs;
extern mutil_funcs_t* gpMetaUtilFuncs;
extern plugin_info_t Plugin_info;

extern "C" {
int GetEntityAPI2(DLL_FUNCTIONS* pFunctionTable, int* interfaceVersion);
int GetEntityAPI2_Post(DLL_FUNCTIONS* pFunctionTable, int* interfaceVersion);
int GetEngineFunctions(enginefuncs_t* pengfuncsFromEngine, int* interfaceVersion);
}

namespace reze::internal {
bool InitReGameHooks(void* gameDllSymbol);
void ShutdownReGameHooks();
void GetReGameApiVersion(int& major, int& minor);
void OnBridgeMapStart();
void CloseBridgePrecacheWindow();
void OnBridgeMapEnd();
void OnBridgePlayerPutInServer(int id);
void OnBridgePlayerDisconnect(int id);
void OnBridgeTick10Hz(double gameTime);
bool HandlePlayerMenuChoice(int id, int slot);
} // namespace reze::internal

namespace reze::plugin_bridge {

extern IRehldsApi* g_RehldsApi;
extern const RehldsFuncs_t* g_RehldsFuncs;
extern IRehldsHookchains* g_RehldsHookchains;
extern IRehldsServerStatic* g_RehldsSvs;
extern bool g_RehldsHooked;

extern bool g_VmBooted;
extern std::string g_CstrikeDir;
extern std::string g_ScriptsDir;

extern cvar_t g_CvarNativeStandalone;
extern cvar_t g_CvarEnableSelftests;

extern bool g_ServerActive;
extern int g_InitialEdictCount;
extern int g_MaxEdicts;

extern double g_LastTick10Hz;
extern int g_Tick10HzCounter;

extern reze::SemiclipMode g_SemiclipMode;
extern std::array<int, reze::kMaxPlayers + 1> g_SemiclipTeam;

extern std::array<reze::HideMode, reze::kMaxPlayers + 1> g_HideMode;
extern std::array<float, reze::kMaxPlayers + 1> g_HideRadius;
extern std::array<float, reze::kMaxPlayers + 1> g_HideRadiusSq;
extern std::array<uint32_t, reze::kMaxPlayers + 1> g_HideMask;

extern std::unordered_set<std::string> g_RegisteredSrvCmds;
extern std::vector<std::unique_ptr<std::string>> g_SrvCmdStorage;

extern std::array<bool, reze::kMaxPlayers + 1> g_SawPutInServer;

extern DLL_FUNCTIONS g_DllFuncTable;
extern DLL_FUNCTIONS g_DllFuncTablePost;
extern enginefuncs_t g_EngFuncTable;
extern META_FUNCTIONS g_MetaFunctionTable;

int GetEdictIndexSafe(const edict_t* ent);
void GetEdictStats(int& outActive, int& outMax);
bool ShouldSemiclipPlayers(const edict_t* ent, const edict_t* viewer);
bool InitRehldsApi();
void ShutdownRehldsApi();
void ResolveDirectories();
void SrvCmd_DynamicDispatch();
void SrvCmd_Reload();
void SrvCmd_NativeStatus();
void SrvCmd_PerfDump();
void SrvCmd_PerfReset();

void ResetTrainUnblockState();
void ClearTrainUnblockPlayer(int id);
void FlushPendingTrainUnblocks();
bool HandleTrainBlocked(edict_t* pentBlocked, edict_t* pentOther);

void CrashHandlerInstall(const char* logDir = nullptr);
void CrashHandlerUninstall();
void CrashHandlerSetContext(const char* mapName, const char* lastEvent);

} // namespace reze::plugin_bridge

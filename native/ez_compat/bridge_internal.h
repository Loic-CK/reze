#pragma once

#include "amxx_abi.h"
#include "../src/ez_compat_abi.h"

namespace reze::ez_amxx {

struct AmxxFuncs {
    PFN_ADD_NATIVES addNatives = nullptr;
    PFN_ADD_LIBRARIES addLibraries = nullptr;
    PFN_REMOVE_LIBRARIES removeLibraries = nullptr;
    PFN_PRINT_SRVCONSOLE printSrvConsole = nullptr;
    PFN_LOG log = nullptr;
    PFN_LOG_ERROR logError = nullptr;
    PFN_GET_AMXADDR getAmxAddr = nullptr;
    PFN_GET_AMXSTRING getAmxString = nullptr;
    PFN_SET_AMXSTRING setAmxString = nullptr;
    PFN_FORMAT_AMXSTRING formatAmxString = nullptr;
    PFN_REGISTER_FORWARD registerForward = nullptr;
    PFN_REGISTER_SPFORWARD_BYNAME registerSpForwardByName = nullptr;
    PFN_UNREGISTER_SPFORWARD unregisterSpForward = nullptr;
    PFN_EXECUTE_FORWARD executeForward = nullptr;
    PFN_PREPARE_CELLARRAY prepareCellArray = nullptr;
    PFN_PREPARE_CHARARRAY prepareCharArray = nullptr;
    PFN_PREPARE_CELLARRAY_A prepareCellArrayA = nullptr;
    PFN_PREPARE_CHARARRAY_A prepareCharArrayA = nullptr;
    PFN_FIND_AMXSCRIPT_BYNAME findAmxScriptByName = nullptr;
    PFN_GET_AMXSCRIPT getAmxScript = nullptr;
    PFN_IS_PLAYER_VALID isPlayerValid = nullptr;
    PFN_IS_PLAYER_INGAME isPlayerInGame = nullptr;
    PFN_IS_PLAYER_CONNECTING isPlayerConnecting = nullptr;
};

extern AmxxFuncs g_amxx;
extern const RezeEzCompatHostApi* g_host;

bool EnsureHostBound();
bool IsPlayerConnected(int id);
const char* ReadAmxStr(AMX* amx, cell addr, int bufId = 0);
int WriteAmxStr(AMX* amx, cell addr, const char* src, int maxLen);
void LogNativeError(AMX* amx, const char* msg, int arg = 0);

// Forwards lifecycle (forwards.cpp)
void RegisterAllForwards();
void ClearAllForwards();
void BindXVarSyncForward();
void UnbindXVarSyncForward();
void FillBridgeCallbacks(RezeEzBridgeCallbacks& out);

// Native tables (natives_*.cpp)
const AMX_NATIVE_INFO* GetCoreNatives();
const AMX_NATIVE_INFO* GetItemNatives();
const AMX_NATIVE_INFO* GetClassAndModeNatives();
const AMX_NATIVE_INFO* GetLegacyNatives();

} // namespace reze::ez_amxx

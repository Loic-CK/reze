#pragma once

#include "ez_compat_abi.h"

#include <functional>
#include <string>
#include <vector>

namespace reze::ez_compat {

struct AmbienceTrack {
    std::string modeName;
    std::string soundPath;
    int lengthSec = 0;
};

struct ActionDispatcher {
    std::function<int(const char* op, int p1, int p2, int p3, float f1, const char* s1)> callInt;
    std::function<float(const char* op, int p1, int p2, float f1, const char* s1)> callFloat;
    std::function<int(const char* op, int p1, int p2, const char* s1, char* outBuf, int outLen)> callString;
    std::function<void(const char* kind, int id)> onRegistryChanged;
};

// Lifecycle hooks called by plugin / regame bridge
void OnMapEnd();
void OnPlayerDisconnect(int playerId);
void OnPlayerPutInServer(int playerId);
void Shutdown();

// Weapon model override hook called from Hook_CBasePlayerWeapon_DefaultDeploy
// Returns true if either viewModel or weaponModel was overridden.
bool ApplyWeaponModelOverrides(int playerId, int weaponId, std::string& viewModel, std::string& weaponModel);

// Internal helper implemented in regame bridge to immediately apply/redeploy weapon models
void ApplyImmediateWeaponModel(int playerId, int weaponId, bool isWorldModel, const char* model, bool remove);

// JS VM integration (called from js_bindings/ez_compat.cpp)
bool IsBridgeAttached();
void SetActionDispatcher(ActionDispatcher dispatcher);
void ClearActionDispatcher();
const RezeEzBridgeCallbacks* GetBridgeCallbacks();

// Read-only snapshots for JS re-hydration on boot / hot-reload
std::vector<RezeEzItemRecord> GetItemsSnapshot();
std::vector<RezeEzHumanClassRecord> GetHumanClassesSnapshot();
std::vector<RezeEzZombieClassRecord> GetZombieClassesSnapshot();
std::vector<std::string> GetGamemodesSnapshot();
int GetDefaultGamemodeId();
int GetCurrentGamemodeId();
int GetNextGamemodeId();
void SetCurrentGamemodeId(int gameId);
void SetNextGamemodeId(int gameId);
std::vector<AmbienceTrack> GetAmbienceSnapshot();

// Menu additional text scratchpad (item / hclass / zclass)
void ClearMenuText(int kind);
std::string ConsumeMenuText(int kind);

// Sync XVars cache and push to AMXX bridge if attached
void SyncXVars(const RezeEzXVars& xvars);
RezeEzXVars GetXVarsSnapshot();

// Weapon model control callable from JS as well
bool SetWeaponModelOverride(int playerId, int weaponId, bool isWorldModel, const char* model);
bool RemoveWeaponModelOverride(int playerId, int weaponId, bool isWorldModel);

// Registry helpers exposed for unit testing and JS direct access
const RezeEzCompatHostApi* GetHostApi();

} // namespace reze::ez_compat

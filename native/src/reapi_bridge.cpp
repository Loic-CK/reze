// ReZE Native — ReGameDLL 5.30 Hook Hub, Engine Primitives & Physics

#include <algorithm>
#include <array>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <dlfcn.h>
#include <fstream>
#include <string>
#include <sys/mman.h>
#include <unistd.h>
#include <unordered_map>
#include <unordered_set>
#include <vector>

// Pure C++20 contract first
#include "engine_api.h"

// ReGameDLL 5.30 + CSSDK + Metamod-R headers (isolated from ReHLDS headers)
#ifndef REGAMEDLL_API
#define REGAMEDLL_API
#endif
#ifndef USE_QSTRING
#define USE_QSTRING
#endif
#ifndef _snprintf
#define _snprintf snprintf
#endif
#ifndef _vsnprintf
#define _vsnprintf vsnprintf
#endif
#ifndef VFUNC
#define VFUNC
#endif
#include <extdll.h>
#undef min
#undef max
using VectorRef = Vector&;
using FloatRef = float&;
class CBaseEntity;
class CBasePlayerAmmo;
#include <globals.h>
#include <hltv.h>
#include <usercmd.h>
#include <pm_defs.h>
#include <game_shared/GameEvent.h>
#include <meta_api.h>
#include <monsters.h>
#include <regamedll_api.h>

// Provide g_vecZero definition for inline helpers in ReGameDLL headers
const Vector g_vecZero = Vector(0, 0, 0);

// ============================================================================
// Internal Bridge Prototypes (implemented in plugin.cpp)
// ============================================================================

namespace reze::internal {
void GetRehldsApiVersion(int& major, int& minor);
double RehldsGetRealTime();
bool RehldsEmitSound(int ent, int recipient, int channel, const char* sample,
                     float vol, float attn, int flags, int pitch);
std::string RehldsGetPlayerIp(int id);
bool RehldsDropClient(int id, const char* reason);
void BeginFakeClientCreate(int id);
void OnFakeClientPutInServer(int id, const char* name);
} // namespace reze::internal

// Defined at global scope in plugin.cpp; used by UseEntity/FireTargets below.
extern gamedll_funcs_t* gpGamedllFuncs;


#include "bridge/regame_support.hpp"
#include "bridge/regame_hooks.hpp"
#include "bridge/regame_lifecycle.hpp"
#include "bridge/engine_server_player.hpp"
#include "bridge/engine_items.hpp"
#include "bridge/engine_network.hpp"
#include "bridge/engine_entities.hpp"
#include "bridge/engine_movement.hpp"

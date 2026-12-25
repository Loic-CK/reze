#include "bridge/plugin_internal.h"
#include "bridge/ez_compat_host.h"
#include "bridge/nextclient.h"
#include "bots/yapb_backend.h"
#include "bridge/native_bots.h"
#include "world/stripper.h"
#include "world/unprecacher.h"

#include <utility>

using reze::util::PlayerBit;

namespace reze::plugin_bridge {

// ============================================================================
// Metamod-R DLL Callbacks
// ============================================================================

void MM_ServerActivate_Post(edict_t* pEdictList, int edictCount, int clientMax) {
    (void)pEdictList;
    (void)clientMax;

    g_ServerActive = true;
    g_InitialEdictCount = (edictCount > 0) ? edictCount : 0;
    g_MaxEdicts = (gpGlobals && gpGlobals->maxEntities > 0) ? gpGlobals->maxEntities : 0;

    ResolveDirectories();

    const std::string mapName = reze::engine::GetMapName();
    CrashHandlerSetContext(mapName.c_str(), "server_activate");
    reze::unprecacher::EnsureLoaded(g_CstrikeDir, mapName);
    reze::stripper::EnsureLoaded(g_CstrikeDir, mapName);
    reze::bsp::LoadForCurrentMap(g_CstrikeDir, mapName);
    reze::bot_brain::OnMapStart(g_CstrikeDir, mapName);
    reze::internal::OnBridgeMapStart();
    reze::nextclient::OnServerActivate();
    reze::yapb::Load(g_CstrikeDir);
    reze::native_bots::OnMapStart();

    g_LastTick10Hz = gpGlobals ? static_cast<double>(gpGlobals->time) : 0.0;
    g_Tick10HzCounter = 0;

    if (!g_VmBooted) {
        g_VmBooted = reze::vm::Init(g_ScriptsDir);
    }

    reze::events::OnMapStart(mapName.c_str());
    reze::internal::CloseBridgePrecacheWindow();
    RETURN_META(MRES_IGNORED);
}

void MM_ServerDeactivate() {
    CrashHandlerSetContext("unknown", "server_deactivate");
    reze::events::OnMapEnd();
    reze::bot_brain::OnMapEnd();
    reze::nextclient::OnServerDeactivate();
    reze::ez_compat::OnMapEnd();
    reze::native_bots::OnMapEnd();
    reze::yapb::Shutdown();
    reze::internal::OnBridgeMapEnd();
    reze::lasers::ClearAll();
    reze::world_ui::ClearAll();
    reze::boss_motor::ClearAll();
    reze::bsp::Clear();
    reze::unprecacher::ResetMapTracking();
    reze::stripper::ResetMapState();

    g_ServerActive = false;
    g_InitialEdictCount = 0;
    g_MaxEdicts = 0;

    g_SemiclipTeam.fill(0);
    g_HideMode.fill(reze::HideMode::Off);
    g_HideRadius.fill(0.0f);
    g_HideRadiusSq.fill(0.0f);
    g_HideMask.fill(0u);
    g_SawPutInServer.fill(false);
    ResetTrainUnblockState();

    RETURN_META(MRES_IGNORED);
}

void MM_StartFrame() {
    if (!gpGlobals) {
        RETURN_META(MRES_IGNORED);
    }

    FlushPendingTrainUnblocks();

    reze::vm::BeginFrame();
    const auto tStart = std::chrono::steady_clock::now();

    const double now = static_cast<double>(gpGlobals->time);
    reze::vm::PumpFrame(now);

    const auto lasersT0 = std::chrono::steady_clock::now();
    reze::lasers::Tick(now);
    reze::bot_brain::Tick(now);
    reze::native_bots::Tick(now);
    reze::world_ui::Tick(now);
    reze::boss_motor::Tick(now);
    const double lasersMs = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - lasersT0).count();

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

    const double startFrameMs = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - tStart).count();
    reze::vm::EndStartFrame(startFrameMs, lasersMs);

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
        g_SawPutInServer[id] = true;
        ClearTrainUnblockPlayer(id);
        g_SemiclipTeam[id] = 0;
        g_HideMode[id] = reze::HideMode::Off;
        g_HideRadius[id] = 0.0f;
        g_HideRadiusSq[id] = 0.0f;
        g_HideMask[id] = 0u;
        // Clear the slot's bit from EVERY host's hide mask: the slot may be
        // reused, and a stale bit would hide an incoming player.
        for (int h = 1; h <= reze::kMaxPlayers; ++h) {
            g_HideMask[h] &= ~PlayerBit(id);
        }
        reze::internal::OnBridgePlayerPutInServer(id);
        reze::ez_compat::OnPlayerPutInServer(id);
        reze::events::OnPlayerPutInServer(id);
    }
    RETURN_META(MRES_IGNORED);
}

void MM_ClientDisconnect(edict_t* pEntity) {
    const int id = GetEdictIndexSafe(pEntity);
    if (id >= 1 && id <= reze::kMaxPlayers) {
        g_SawPutInServer[id] = false;
        g_SemiclipTeam[id] = 0;
        g_HideMode[id] = reze::HideMode::Off;
        g_HideRadius[id] = 0.0f;
        g_HideRadiusSq[id] = 0.0f;
        g_HideMask[id] = 0u;
        // Clear the vacated slot's bit from EVERY host's hide mask so the
        // slot cannot keep hiding a future player who inherits it.
        for (int h = 1; h <= reze::kMaxPlayers; ++h) {
            g_HideMask[h] &= ~PlayerBit(id);
        }
        reze::lasers::OnPlayerDisconnect(id);
        reze::native_bots::OnClientDisconnect(id);
        reze::bot_brain::OnPlayerDisconnect(id);
        reze::world_ui::OnPlayerDisconnect(id);
        reze::engine::SetBotCombatOverride(id, nullptr);
        reze::ez_compat::OnPlayerDisconnect(id);
        reze::events::OnPlayerDisconnect(id, "");
    }
    RETURN_META(MRES_IGNORED);
}

void MM_ClientPutInServer_Post(edict_t* pEntity) {
    const int id = GetEdictIndexSafe(pEntity);
    if (id >= 1 && id <= reze::kMaxPlayers) {
        reze::nextclient::OnClientPutInServer(id);
    }
    RETURN_META(MRES_IGNORED);
}

void MM_ClientDisconnect_Post(edict_t* pEntity) {
    const int id = GetEdictIndexSafe(pEntity);
    if (id >= 1 && id <= reze::kMaxPlayers) {
        ClearTrainUnblockPlayer(id);
        reze::nextclient::OnClientDisconnect(id);
        reze::internal::OnBridgePlayerDisconnect(id);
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

// O(1) Network-Level `/hide` + 3D World UI visibility filtering
int MM_AddToFullPack(struct entity_state_s* state, int e, edict_t* ent, edict_t* host,
                     int hostflags, int player, unsigned char* pSet) {
    (void)e;
    (void)hostflags;
    (void)pSet;

    if (!player && host && ent) {
        const int maxClients = gpGlobals ? gpGlobals->maxClients : reze::kMaxPlayers;
        const int hostId = GetEdictIndexSafe(host);
        const int entId = GetEdictIndexSafe(ent);
        if (entId > maxClients && hostId >= 1 && hostId <= maxClients &&
            reze::world_ui::ShouldHideForHost(entId, hostId)) {
            RETURN_META_VALUE(MRES_SUPERCEDE, 0);
        }
    }

    if (player && host && ent && host != ent) {
        const int maxClients = gpGlobals ? gpGlobals->maxClients : reze::kMaxPlayers;
        const int hostId = GetEdictIndexSafe(host);
        const int entId = GetEdictIndexSafe(ent);

        if (hostId >= 1 && hostId <= maxClients && entId >= 1 && entId <= maxClients) {
            const uint32_t entBit = PlayerBit(entId);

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

// Client-prediction semiclip (SOLID_NOT) and per-viewer camera-right horizontal
// billboarding for multi-digit 3D damage popups
int MM_AddToFullPack_Post(struct entity_state_s* state, int e, edict_t* ent, edict_t* host,
                          int hostflags, int player, unsigned char* pSet) {
    (void)e;
    (void)hostflags;
    (void)pSet;

    if (host && ent && state && gpMetaGlobals) {
        const int origRet = (META_RESULT_STATUS == MRES_SUPERCEDE && gpMetaGlobals->override_ret)
            ? META_RESULT_OVERRIDE_RET(int)
            : (gpMetaGlobals->orig_ret ? META_RESULT_ORIG_RET(int) : 0);
        if (origRet != 0) {
            if (player != 0) {
                if (ShouldSemiclipPlayers(ent, host)) {
                    state->solid = SOLID_NOT;
                }
            } else {
                const int entIdx = GetEdictIndexSafe(ent);
                // Bosses are pass-through on the server (Hook_SV_AllowPhysent
                // keeps them out of player physents; the boss motor pushes
                // players away instead). Mirror SOLID_NOT in the PDU so client
                // prediction does not collide with the boss and rubber-band.
                if (entIdx > 0 && reze::engine::IsBossEntity(entIdx)) {
                    state->solid = SOLID_NOT;
                }
                float rightOffset = 0.0f;
                if (entIdx > 0 && reze::world_ui::GetDigitBillboardOffset(entIdx, rightOffset) && rightOffset != 0.0f) {
                    const float dx = state->origin[0] - host->v.origin.x;
                    const float dy = state->origin[1] - host->v.origin.y;
                    const float len = std::hypot(dx, dy);
                    if (len > 1.0f) {
                        const float rx = dy / len;
                        const float ry = -dx / len;
                        state->origin[0] += rx * rightOffset;
                        state->origin[1] += ry * rightOffset;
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

    // When the CBaseEntity::Use vtable hook is installed, the gamedll's
    // DispatchUse (this pfnUse's target) calls Hook_CBaseEntity_Use through
    // the vtable, which already fires OnGameText/OnEntityUse exactly once.
    // Returning MRES_IGNORED here lets DispatchUse run (so the button still
    // physically presses) without double-firing the JS `entity_use` event.
    if (reze::internal::IsUseVtableHooked(pentUsed)) {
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

    const bool isPlayerTouch = (entIdx > maxClients && otherIdx >= 1 && otherIdx <= maxClients);
    const bool isGrenadeTouch =
        (entIdx > maxClients && otherIdx >= 0 &&
         pentTouched->v.classname != 0 &&
         std::strcmp(STRING(pentTouched->v.classname), "grenade") == 0);

    // Forward non-player trigger touches (player->entity) and all grenade touches
    // (including worldspawn 0 and brush entities for impact detonation).
    if (isPlayerTouch || isGrenadeTouch) {
        const auto res = reze::events::OnEntityTouch(entIdx, otherIdx);
        if (res == reze::HookResult::Supercede) {
            RETURN_META(MRES_SUPERCEDE);
        }
        if (isPlayerTouch && pentTouched && !pentTouched->free) {
            reze::bot_brain::OnEntityTouch(entIdx, pentTouched->v.targetname == 0 ? "" :
                                                   STRING(pentTouched->v.targetname));
        }
    }

    RETURN_META(MRES_IGNORED);
}

void MM_Blocked(edict_t* pentBlocked, edict_t* pentOther) {
    RETURN_META(HandleTrainBlocked(pentBlocked, pentOther) ? MRES_SUPERCEDE : MRES_IGNORED);
}

DLL_FUNCTIONS g_DllFuncTable = {
    nullptr,              // pfnGameInit
    nullptr,              // pfnSpawn
    nullptr,              // pfnThink
    MM_Use,               // pfnUse
    MM_Touch,             // pfnTouch
    MM_Blocked,           // pfnBlocked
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
    MM_ClientDisconnect_Post, // pfnClientDisconnect (POST)
    nullptr,                // pfnClientKill
    MM_ClientPutInServer_Post, // pfnClientPutInServer (POST)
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
    MM_AddToFullPack_Post,  // pfnAddToFullPack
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

static std::pair<META_RES, int> HandlePrecacheHook(
    reze::unprecacher::AssetKind kind,
    const char* s,
    int (*engineFn)(const char*)) {
    if (!s || !s[0]) {
        return {MRES_IGNORED, 0};
    }
    if (g_CstrikeDir.empty()) {
        ResolveDirectories();
    }
    const char* mapName = (gpGlobals && gpGlobals->mapname != 0 && gpGlobals->pStringBase)
        ? STRING(gpGlobals->mapname)
        : "";
    const char* replacement = nullptr;
    const auto action = reze::unprecacher::Evaluate(kind, g_CstrikeDir, mapName, s, replacement);
    if (action == reze::unprecacher::Action::Block) {
        return {MRES_SUPERCEDE, 0};
    }
    if (action == reze::unprecacher::Action::Replace && replacement && replacement[0]) {
        const char* engineStr = replacement;
        if (gpGlobals && gpGlobals->pStringBase && g_engfuncs.pfnAllocString && g_engfuncs.pfnSzFromIndex) {
            const int strIdx = g_engfuncs.pfnAllocString(replacement);
            if (strIdx != 0) {
                const char* pooled = g_engfuncs.pfnSzFromIndex(strIdx);
                if (pooled && pooled[0]) engineStr = pooled;
            }
        }
        const int idx = engineFn ? engineFn(engineStr) : 0;
        return {MRES_SUPERCEDE, idx};
    }
    return {MRES_IGNORED, 0};
}

int MM_PrecacheModel(const char* s) {
    const auto [mres, ret] = HandlePrecacheHook(reze::unprecacher::AssetKind::Model, s, g_engfuncs.pfnPrecacheModel);
    RETURN_META_VALUE(mres, ret);
}

int MM_PrecacheSound(const char* s) {
    const auto [mres, ret] = HandlePrecacheHook(reze::unprecacher::AssetKind::Sound, s, g_engfuncs.pfnPrecacheSound);
    RETURN_META_VALUE(mres, ret);
}

int MM_PrecacheGeneric(const char* s) {
    const auto [mres, ret] = HandlePrecacheHook(reze::unprecacher::AssetKind::Generic, s, g_engfuncs.pfnPrecacheGeneric);
    RETURN_META_VALUE(mres, ret);
}

static enginefuncs_t MakeEngFuncTable() {
    enginefuncs_t t{};
    t.pfnPrecacheModel = MM_PrecacheModel;
    t.pfnPrecacheSound = MM_PrecacheSound;
    t.pfnPrecacheGeneric = MM_PrecacheGeneric;
    return t;
}

enginefuncs_t g_EngFuncTable = MakeEngFuncTable();

META_FUNCTIONS g_MetaFunctionTable = {
    nullptr,                 // pfnGetEntityAPI
    nullptr,                 // pfnGetEntityAPI_Post
    GetEntityAPI2,           // pfnGetEntityAPI2
    GetEntityAPI2_Post,      // pfnGetEntityAPI2_Post
    nullptr,                 // pfnGetNewDLLFunctions
    nullptr,                 // pfnGetNewDLLFunctions_Post
    GetEngineFunctions,      // pfnGetEngineFunctions
    nullptr                  // pfnGetEngineFunctions_Post
};


} // namespace reze::plugin_bridge

namespace reze::engine {

StripperStats GetStripperStats() {
    const std::string cstrikeDir = GetCstrikeDir();
    const std::string mapName = GetMapName();
    reze::stripper::EnsureLoaded(cstrikeDir, mapName);
    StripperStats st = reze::stripper::GetStats();
    if (st.mapName.empty()) {
        st.mapName = mapName;
    }
    return st;
}

bool ReloadStripperRules() {
    return reze::stripper::ReloadRules(GetCstrikeDir(), GetMapName());
}

} // namespace reze::engine

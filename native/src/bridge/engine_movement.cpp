#include "bridge/regame_internal.h"

using namespace reze::regame_bridge;

namespace reze::engine {

// --- Native C++ Movement / Physics Policies ---

void SetFastBhopEnabled(bool enabled, float maxSpeed) {
    g_FastBhopEnabled = enabled;
    if (maxSpeed > 0.0f) g_BhopMaxSpeed = maxSpeed;
}

bool IsFastBhopEnabled() {
    return g_FastBhopEnabled;
}

float GetBhopMaxSpeed() {
    return g_BhopMaxSpeed;
}

void SetNoJumpSlowdown(bool enabled) {
    g_NoJumpSlowdown = enabled;
}

bool IsNoJumpSlowdown() {
    return g_NoJumpSlowdown;
}

int GetPlayerAirJumpsUsed(int id) {
    return id >= 1 && id <= MaxClientsSafe() ? g_AirJumpsUsed[id] : 0;
}

void SetDoubleJumpPolicy(bool enabled, float boostZ, uint32_t allowedPlayerMask, int maxAirJumps) {
    g_DoubleJumpEnabled = enabled;
    g_DoubleJumpBoostZ = boostZ;
    g_DoubleJumpAllowedMask = allowedPlayerMask;
    g_DoubleJumpMaxAir = maxAirJumps >= 0 ? maxAirJumps : 1;
}

// --- Fake Clients & Native Bot Engine Primitives ---

int CreateFakeClient(const char* name, CsTeam team, bool respawnIfAllowed) {
    if (!g_BridgeServerActive || !name || !name[0] || !g_engfuncs.pfnCreateFakeClient) {
        return 0;
    }
    edict_t* ent = g_engfuncs.pfnCreateFakeClient(name);
    if (!ent) {
        return 0;
    }
    const int id = IndexOf(ent);
    if (id < 1 || id > MaxClientsSafe()) {
        return 0;
    }

    reze::internal::BeginFakeClientCreate(id);

    if (ent->pvPrivateData && g_engfuncs.pfnFreeEntPrivateData) {
        g_engfuncs.pfnFreeEntPrivateData(ent);
    }
    ent->v.frags = 0.0f;
    ent->v.flags |= FL_FAKECLIENT;
    ent->v.pContainingEntity = ent;

    if (gpMetaUtilFuncs && gpMetaUtilFuncs->pfnCallGameEntity) {
        CALL_GAME_ENTITY(PLID, "player", &ent->v);
    }

    if (g_engfuncs.pfnGetInfoKeyBuffer && g_engfuncs.pfnSetClientKeyValue) {
        char* info = g_engfuncs.pfnGetInfoKeyBuffer(ent);
        if (info) {
            g_engfuncs.pfnSetClientKeyValue(id, info, "model", "urban");
            g_engfuncs.pfnSetClientKeyValue(id, info, "rate", "25000");
            g_engfuncs.pfnSetClientKeyValue(id, info, "cl_updaterate", "60");
            g_engfuncs.pfnSetClientKeyValue(id, info, "cl_lw", "1");
            g_engfuncs.pfnSetClientKeyValue(id, info, "cl_lc", "1");
            g_engfuncs.pfnSetClientKeyValue(id, info, "cl_dlmax", "128");
            g_engfuncs.pfnSetClientKeyValue(id, info, "_vgui_menus", "0");
            g_engfuncs.pfnSetClientKeyValue(id, info, "_ah", "0");
            g_engfuncs.pfnSetClientKeyValue(id, info, "*bot", "1");
        }
    }

    g_PlayerIsBot[id] = true;

    if (!gpGamedllFuncs || !gpGamedllFuncs->dllapi_table ||
        !gpGamedllFuncs->dllapi_table->pfnClientConnect ||
        !gpGamedllFuncs->dllapi_table->pfnClientPutInServer) {
        KickClient(id, "gamedll missing");
        return 0;
    }

    char rejectReason[128] = {0};
    if (!MDLL_ClientConnect(ent, name, "127.0.0.1", rejectReason)) {
        KickClient(id, rejectReason[0] ? rejectReason : "rejected");
        return 0;
    }

    MDLL_ClientPutInServer(ent);
    ent->v.flags |= FL_FAKECLIENT;
    g_PlayerIsBot[id] = true;

    reze::internal::OnFakeClientPutInServer(id, name);

    if (team == CsTeam::CT || team == CsTeam::Terrorist) {
        ForceJoinPlayerTeam(id, team, respawnIfAllowed);
    }

    ent->v.flags |= FL_FAKECLIENT;
    g_PlayerIsBot[id] = true;
    return id;
}

bool KickClient(int id, const char* reason) {
    if (!IsPlayerValid(id)) return false;
    edict_t* e = EdictOf(id);
    if (!e) return false;
    if (reze::internal::RehldsDropClient(id, reason)) {
        return true;
    }
    const int uid = GetPlayerUserId(id);
    if (uid > 0) {
        char cmd[96];
        std::snprintf(cmd, sizeof(cmd), "kick #%d\n", uid);
        ServerCommand(cmd);
        return true;
    }
    return false;
}

void RunPlayerMove(int id, const Vec3& viewAngles, float forwardMove, float sideMove, float upMove,
                   uint16_t buttons, uint8_t impulse, uint8_t msec) {
    if (!g_engfuncs.pfnRunPlayerMove || !IsPlayerConnected(id)) return;
    edict_t* e = EdictOf(id);
    if (!e) return;
    e->v.v_angle = FromVec3(viewAngles);
    e->v.angles = Vector(-viewAngles.x / 3.0f, viewAngles.y, 0.0f);
    float va[3] = {viewAngles.x, viewAngles.y, viewAngles.z};
    g_engfuncs.pfnRunPlayerMove(e, va, forwardMove, sideMove, upMove, buttons, impulse, msec);
}

bool SelectPlayerItem(int id, const char* classname) {
    if (!classname || !classname[0]) return false;
    CBasePlayer* pl = GetBasePlayerSafe(id);
    if (!pl || !pl->CSPlayer()) return false;
    for (int slot = 0; slot < MAX_ITEM_TYPES; ++slot) {
        CBasePlayerItem* cur = pl->m_rgpPlayerItems[slot];
        while (cur) {
            if (cur->pev && !cur->pev->classname.IsNull()) {
                const char* cls = STRING(cur->pev->classname);
                if (cls && std::strcmp(cls, classname) == 0) {
                    return pl->CSPlayer()->SwitchWeapon(cur);
                }
            }
            cur = cur->m_pNext;
        }
    }
    return false;
}

std::string GetPlayerSlotWeaponName(int id, int slot) {
    CBasePlayer* pl = GetBasePlayerSafe(id);
    if (!pl || slot < 0 || slot >= MAX_ITEM_TYPES) return "";
    CBasePlayerItem* cur = pl->m_rgpPlayerItems[slot];
    while (cur) {
        if (cur->pev && !cur->pev->classname.IsNull()) {
            const char* cls = STRING(cur->pev->classname);
            if (cls && cls[0]) return std::string(cls);
        }
        cur = cur->m_pNext;
    }
    return "";
}

int GetPlayerWaterLevel(int id) {
    edict_t* e = IsPlayerValid(id) ? EdictOf(id) : nullptr;
    return e ? e->v.waterlevel : 0;
}

int GetPlayerGroundEntity(int id) {
    edict_t* e = IsPlayerValid(id) ? EdictOf(id) : nullptr;
    if (!e || !e->v.groundentity) return -1;
    return IndexOf(e->v.groundentity);
}

} // namespace reze::engine

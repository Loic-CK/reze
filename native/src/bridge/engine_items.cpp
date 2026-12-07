#include "bridge/regame_internal.h"
#include "bridge/ez_compat_host.h"

using namespace reze::regame_bridge;

namespace reze::engine {

// --- Weapons, Grenades & Ammo ---

int GiveItem(int id, const char* classname, GiveType type) {
    if (!classname || !classname[0]) return kInvalidEntity;
    CBasePlayer* pl = GetBasePlayerSafe(id);
    if (!pl || !pl->CSPlayer()) return kInvalidEntity;

    if (type == GiveType::Replace || type == GiveType::DropAndReplace) {
        if (g_ReGameApi) {
            if (auto* slot = g_ReGameApi->GetWeaponSlot(classname)) {
                if (type == GiveType::DropAndReplace && slot->slot == PRIMARY_WEAPON_SLOT) {
                    pl->CSPlayer()->DropPrimary();
                } else if (type == GiveType::DropAndReplace && slot->slot == PISTOL_SLOT) {
                    pl->CSPlayer()->DropSecondary();
                } else {
                    RemoveItemsBySlot(id, static_cast<int>(slot->slot), false);
                }
            }
        }
    }

    CBaseEntity* ent = pl->CSPlayer()->GiveNamedItemEx(classname);
    return ent ? IndexOfEnt(ent) : kInvalidEntity;
}

bool RemoveAllItems(int id, bool removeSuit) {
    CBasePlayer* pl = GetBasePlayerSafe(id);
    if (!pl || !pl->CSPlayer()) return false;
    pl->CSPlayer()->RemoveAllItems(removeSuit);
    return true;
}

bool RemoveItemByName(int id, const char* classname) {
    if (!classname || !classname[0]) return false;
    CBasePlayer* pl = GetBasePlayerSafe(id);
    if (!pl || !pl->CSPlayer()) return false;
    return pl->CSPlayer()->RemovePlayerItemEx(classname, true);
}

bool RemoveItemsBySlot(int id, int slot, bool removeAmmo) {
    CBasePlayer* pl = GetBasePlayerSafe(id);
    if (!pl || !pl->CSPlayer() || slot < 0 || slot >= MAX_ITEM_TYPES) return false;
    CBasePlayerItem* cur = pl->m_rgpPlayerItems[slot];
    while (cur) {
        CBasePlayerItem* next = cur->m_pNext;
        const char* cls = (cur->pev && !cur->pev->classname.IsNull()) ? STRING(cur->pev->classname) : nullptr;
        if (cls && cls[0]) {
            pl->CSPlayer()->RemovePlayerItemEx(cls, removeAmmo);
        }
        cur = next;
    }
    return true;
}

int DropItem(int id, const char* classname) {
    if (!classname || !classname[0]) return kInvalidEntity;
    CBasePlayer* pl = GetBasePlayerSafe(id);
    if (!pl || !pl->CSPlayer()) return kInvalidEntity;
    CBaseEntity* box = pl->CSPlayer()->DropPlayerItem(classname);
    return box ? IndexOfEnt(box) : kInvalidEntity;
}

bool HasItemByName(int id, const char* classname) {
    if (!classname || !classname[0]) return false;
    CBasePlayer* pl = GetBasePlayerSafe(id);
    if (!pl || !pl->CSPlayer()) return false;
    return pl->CSPlayer()->HasNamedPlayerItem(classname);
}

int GetWeaponBpAmmo(int id, int weaponId) {
    CBasePlayer* pl = GetBasePlayerSafe(id);
    if (!pl || !g_ReGameApi) return 0;
    const auto* info = g_ReGameApi->GetWeaponInfo(weaponId);
    if (!info || info->ammoType < 0 || info->ammoType >= MAX_AMMO_SLOTS) return 0;
    return pl->m_rgAmmo[info->ammoType];
}

void SetWeaponBpAmmo(int id, int weaponId, int amount) {
    CBasePlayer* pl = GetBasePlayerSafe(id);
    if (!pl || !g_ReGameApi) return;
    const auto* info = g_ReGameApi->GetWeaponInfo(weaponId);
    if (!info || info->ammoType < 0 || info->ammoType >= MAX_AMMO_SLOTS) return;
    pl->m_rgAmmo[info->ammoType] = std::max(0, amount);
}

int GetWeaponClip(int weaponEnt) {
    CBasePlayerWeapon* wpn = WeaponOf(weaponEnt);
    if (!wpn) return -1;
    return wpn->m_iClip;
}

void SetWeaponClip(int weaponEnt, int clip) {
    CBasePlayerWeapon* wpn = WeaponOf(weaponEnt);
    if (!wpn) return;
    wpn->m_iClip = std::max(0, clip);
}

int GetWeaponMaxBpAmmo(int weaponId) {
    if (!g_ReGameApi) return 0;
    const auto* info = g_ReGameApi->GetWeaponInfo(weaponId);
    return info ? info->maxRounds : 0;
}

int GetWeaponMaxClip(int weaponId) {
    if (!g_ReGameApi) return 0;
    const auto* info = g_ReGameApi->GetWeaponInfo(weaponId);
    return info ? info->gunClipSize : 0;
}

int GetWeaponIdByName(const char* classname) {
    if (!classname || !g_ReGameApi) return 0;
    const auto* info = g_ReGameApi->GetWeaponInfo(classname);
    return info ? info->id : 0;
}

void SetPlayerViewModel(int id, const char* vmodel) {
    if (edict_t* e = IsPlayerValid(id) ? EdictOf(id) : nullptr) {
        e->v.viewmodel = (vmodel && vmodel[0] && g_engfuncs.pfnAllocString)
            ? static_cast<QString::qstring_t>(g_engfuncs.pfnAllocString(vmodel))
            : iStringNull;
    }
}

void SetPlayerWeaponModel(int id, const char* pmodel) {
    if (edict_t* e = IsPlayerValid(id) ? EdictOf(id) : nullptr) {
        e->v.weaponmodel = (pmodel && pmodel[0] && g_engfuncs.pfnAllocString)
            ? static_cast<QString::qstring_t>(g_engfuncs.pfnAllocString(pmodel))
            : iStringNull;
    }
}

// --- Models, Sounds & Precaching ---

int PrecacheModel(const char* path) {
    if (!path || !path[0] || !g_engfuncs.pfnPrecacheModel) return 0;
    const auto it = g_PrecachedModelIndices.find(path);
    if (it != g_PrecachedModelIndices.end()) return it->second;
    if (!g_PrecacheOpen) {
        ++g_LatePrecacheBlocked;
        char msg[320];
        std::snprintf(msg, sizeof(msg),
                      "[ReZE Precache] Late precacheModel('%s') skipped (map already active; change map to precache new assets).",
                      path);
        LogInfo(msg);
        return 0;
    }
    const int idx = g_engfuncs.pfnPrecacheModel(const_cast<char*>(path));
    if (idx > 0) {
        g_PrecachedModels.insert(path);
        g_PrecachedModelIndices.emplace(path, idx);
    }
    return idx;
}

int PrecacheSound(const char* path) {
    if (!path || !path[0] || !g_engfuncs.pfnPrecacheSound) return 0;
    const auto it = g_PrecachedSoundIndices.find(path);
    if (it != g_PrecachedSoundIndices.end()) return it->second;
    if (!g_PrecacheOpen) {
        ++g_LatePrecacheBlocked;
        char msg[320];
        std::snprintf(msg, sizeof(msg),
                      "[ReZE Precache] Late precacheSound('%s') skipped (map already active; change map to precache new assets).",
                      path);
        LogInfo(msg);
        return 0;
    }
    const int idx = g_engfuncs.pfnPrecacheSound(const_cast<char*>(path));
    if (idx > 0) {
        g_PrecachedSoundIndices.emplace(path, idx);
    }
    return idx;
}

int PrecacheGeneric(const char* path) {
    if (!path || !path[0] || !g_engfuncs.pfnPrecacheGeneric) return 0;
    const auto it = g_PrecachedGenericIndices.find(path);
    if (it != g_PrecachedGenericIndices.end()) return it->second;
    if (!g_PrecacheOpen) {
        ++g_LatePrecacheBlocked;
        char msg[320];
        std::snprintf(msg, sizeof(msg),
                      "[ReZE Precache] Late precacheGeneric('%s') skipped (map already active; change map to precache new assets).",
                      path);
        LogInfo(msg);
        return 0;
    }
    const int idx = g_engfuncs.pfnPrecacheGeneric(const_cast<char*>(path));
    if (idx > 0) {
        g_PrecachedGenericIndices.emplace(path, idx);
    }
    return idx;
}

bool IsPrecacheOpen() {
    return g_PrecacheOpen;
}

PrecacheStats GetPrecacheStats() {
    PrecacheStats st;
    st.open = g_PrecacheOpen;
    st.models = static_cast<int>(g_PrecachedModelIndices.size());
    st.sounds = static_cast<int>(g_PrecachedSoundIndices.size());
    st.generic = static_cast<int>(g_PrecachedGenericIndices.size());
    st.lateBlocked = g_LatePrecacheBlocked;
    return st;
}

bool SetPlayerModel(int id, const char* modelName, bool updateIndex) {
    if (!modelName || !modelName[0]) return false;
    CBasePlayer* pl = GetBasePlayerSafe(id);
    if (!pl || !pl->CSPlayer()) return false;
    pl->CSPlayer()->SetPlayerModelEx(modelName);
    pl->CSPlayer()->SetPlayerModel(pl->m_bHasC4);
    if (updateIndex) {
        char path[128];
        std::snprintf(path, sizeof(path), "models/player/%s/%s.mdl", modelName, modelName);
        pl->CSPlayer()->SetNewPlayerModel(path);
    }
    return true;
}

bool ResetPlayerModel(int id, bool updateIndex) {
    CBasePlayer* pl = GetBasePlayerSafe(id);
    if (!pl || !pl->CSPlayer()) return false;
    AssignVariedDefaultModel(pl, id);
    pl->CSPlayer()->m_szModel[0] = '\0';
    pl->CSPlayer()->SetPlayerModel(pl->m_bHasC4);
    if (updateIndex) {
        pl->CSPlayer()->SetNewPlayerModel("models/player.mdl");
    }
    return true;
}

std::string GetPlayerModel(int id) {
    edict_t* e = IsPlayerValid(id) ? EdictOf(id) : nullptr;
    if (!e || !g_engfuncs.pfnGetInfoKeyBuffer || !g_engfuncs.pfnInfoKeyValue) return {};
    char* buf = g_engfuncs.pfnGetInfoKeyBuffer(e);
    const char* val = buf ? g_engfuncs.pfnInfoKeyValue(buf, "model") : nullptr;
    return val ? std::string(val) : std::string();
}

bool EmitSound(int ent, int recipient, int channel, const char* sample, float vol, float attn, int flags, int pitch) {
    return reze::internal::RehldsEmitSound(ent, recipient, channel, sample, vol, attn, flags, pitch);
}

bool EmitSoundAt(const Vec3& origin, const char* sample, float vol, float attn, int flags, int pitch) {
    if (!sample || !sample[0] || !g_engfuncs.pfnEmitAmbientSound) return false;
    edict_t* world = EdictOf(0);
    if (!world) return false;
    float pos[3] = {origin.x, origin.y, origin.z};
    g_engfuncs.pfnEmitAmbientSound(world, pos, sample, vol, attn, flags, pitch);
    return true;
}

void SendAudio(int recipient, const char* sample, int pitch) {
    if (!sample || !sample[0]) return;
    if (!g_MsgIds.sendAudio) g_MsgIds.sendAudio = ResolveUserMsg("SendAudio");
    if (!BeginMsgToTarget(recipient, g_MsgIds.sendAudio, false)) return;
    g_engfuncs.pfnWriteByte(0);
    g_engfuncs.pfnWriteString(sample);
    g_engfuncs.pfnWriteShort(pitch);
    g_engfuncs.pfnMessageEnd();
}

} // namespace reze::engine

namespace reze::ez_compat {

void ApplyImmediateWeaponModel(int playerId, int weaponId, bool isWorldModel, const char* model, bool remove) {
    CBasePlayer* pl = GetBasePlayerSafe(playerId);
    if (!pl || !pl->pev || pl->pev->deadflag != DEAD_NO || pl->pev->health <= 0.0f) return;
    CBasePlayerItem* active = pl->m_pActiveItem;
    if (!active || active->m_iId != weaponId) return;

    if (remove) {
        active->Deploy();
        return;
    }

    if (isWorldModel) {
        reze::engine::SetPlayerWeaponModel(playerId, model ? model : "");
    } else {
        reze::engine::SetPlayerViewModel(playerId, model ? model : "");
    }
}

} // namespace reze::ez_compat

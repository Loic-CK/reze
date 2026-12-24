#pragma once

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

#include "../engine_api.h"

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

extern const Vector g_vecZero;
extern gamedll_funcs_t* gpGamedllFuncs;

namespace reze::internal {
void GetRehldsApiVersion(int& major, int& minor);
double RehldsGetRealTime();
bool RehldsEmitSound(int ent, int recipient, int channel, const char* sample,
                     float vol, float attn, int flags, int pitch);
std::string RehldsGetPlayerIp(int id);
void GetReGameApiVersion(int& major, int& minor);
} // namespace reze::internal

namespace reze::regame_bridge {

extern IReGameApi* g_ReGameApi;
extern const ReGameFuncs_t* g_ReGameFuncs;
extern IReGameHookchains* g_ReGameHookchains;
extern bool g_ReGameHooksRegistered;

extern bool g_FastBhopEnabled;
extern float g_BhopMaxSpeed;
extern bool g_NoJumpSlowdown;
extern bool g_DoubleJumpEnabled;
extern float g_DoubleJumpBoostZ;
extern uint32_t g_DoubleJumpAllowedMask;
extern int g_DoubleJumpMaxAir;
extern std::array<int, reze::kMaxPlayers + 1> g_AirJumpsUsed;
extern std::array<bool, reze::kMaxPlayers + 1> g_PrevAttack2Pressed;
extern std::array<bool, reze::kMaxPlayers + 1> g_PlayerIsBot;
extern std::array<reze::engine::BotCombatOverride, reze::kMaxPlayers + 1> g_BotCombatOverrides;
float AimBotAt(playermove_t* pm, edict_t* e, const reze::Vec3& target);
void ApplyBotMotorCommand(int id, playermove_t* pm);
extern std::array<reze::engine::BotMotorCommand, reze::kMaxPlayers + 1> g_BotMotorCommands;

struct ActivePlayerMenu {
    bool active = false;
    int menuId = 0;
    reze::MenuSpec spec;
    int page = 0;
    double expireTime = 0.0;
};
extern std::array<ActivePlayerMenu, reze::kMaxPlayers + 1> g_PlayerMenus;
extern int g_NextMenuId;

struct UserMsgIds {
    int sayText = 0;
    int textMsg = 0;
    int showMenu = 0;
    int barTime2 = 0;
    int scenario = 0;
    int statusIcon = 0;
    int money = 0;
    int screenFade = 0;
    int statusText = 0;
    int deathMsg = 0;
    int sendAudio = 0;
    int teamInfo = 0;
    int armorType = 0;
    int screenShake = 0;
    int hostagePos = 0;
    int hostageK = 0;
    int bombDrop = 0;
    int bombPickup = 0;
    int motd = 0;
    int serverName = 0;
};
extern UserMsgIds g_MsgIds;

using OrigUseFn = void (*)(CBaseEntity* self, CBaseEntity* pActivator, CBaseEntity* pCaller, USE_TYPE useType, float value);
extern std::unordered_map<void**, void*> g_HookedUseVtables;
extern size_t g_UseVtableSlot;

struct PendingBreakableDamage {
    int entIdx = 0;
    float preHp = 0.0f;
    float totalDamage = 0.0f;
    int inflictor = 0;
    int bitsDamageType = 0;
    bool isBoss = false;
};
extern std::vector<PendingBreakableDamage> g_PendingBreakables;

extern std::unordered_map<std::string, QString::qstring_t> g_InternedModelStrings;
extern bool g_BridgeServerActive;
extern bool g_PrecacheOpen;
extern std::unordered_set<std::string> g_PrecachedModels;
extern std::unordered_map<std::string, int> g_PrecachedModelIndices;
extern std::unordered_map<std::string, int> g_PrecachedSoundIndices;
extern std::unordered_map<std::string, int> g_PrecachedGenericIndices;
extern uint32_t g_LatePrecacheBlocked;
constexpr float kNativeBossHealthBuffer = 1000000.0f;
extern std::unordered_set<int> g_NativeBossEnts;
extern bool g_inScriptEndRound;

struct ScopedFlag {
    bool& flag;
    explicit ScopedFlag(bool& f) : flag(f) { flag = true; }
    ~ScopedFlag() { flag = false; }
};

inline int MaxClientsSafe() {
    return gpGlobals ? std::min(gpGlobals->maxClients, reze::kMaxPlayers) : reze::kMaxPlayers;
}

inline edict_t* EdictOf(int idx) {
    if (!g_engfuncs.pfnPEntityOfEntIndex || idx < 0) return nullptr;
    edict_t* e = g_engfuncs.pfnPEntityOfEntIndex(idx);
    if (!e || e->free) return nullptr;
    return e;
}

inline int IndexOf(const edict_t* e) {
    if (!e || !g_engfuncs.pfnIndexOfEdict) return -1;
    return g_engfuncs.pfnIndexOfEdict(e);
}

inline int IndexOfEnt(CBaseEntity* pEnt) {
    if (!pEnt || !pEnt->pev) return -1;
    return IndexOf(pEnt->pev->pContainingEntity);
}

inline CBasePlayer* GetBasePlayerSafe(int id) {
    if (id < 1 || id > MaxClientsSafe()) return nullptr;
    edict_t* e = EdictOf(id);
    if (!e || !e->pvPrivateData) return nullptr;
    return reinterpret_cast<CBasePlayer*>(e->pvPrivateData);
}

inline CBaseEntity* GetBaseEntitySafe(int ent) {
    edict_t* e = EdictOf(ent);
    if (!e || !e->pvPrivateData) return nullptr;
    return reinterpret_cast<CBaseEntity*>(e->pvPrivateData);
}

inline CBasePlayerWeapon* WeaponOf(int weaponEnt) {
    edict_t* e = EdictOf(weaponEnt);
    if (!e || !e->pvPrivateData || e->v.classname.IsNull()) return nullptr;
    const char* cls = STRING(e->v.classname);
    if (!cls || std::strncmp(cls, "weapon_", 7) != 0) return nullptr;
    CBaseEntity* ent = GetBaseEntitySafe(weaponEnt);
    if (!ent) return nullptr;
    return static_cast<CBasePlayerWeapon*>(ent);
}

inline bool IsFuncBreakable(edict_t* e) {
    if (!e || e->free || e->v.classname.IsNull()) return false;
    const char* cls = STRING(e->v.classname);
    return cls && std::strcmp(cls, "func_breakable") == 0;
}

inline bool IsNativeBossEnt(edict_t* e) {
    if (!e || e->free) return false;
    const int idx = IndexOf(e);
    return idx > 0 && g_NativeBossEnts.find(idx) != g_NativeBossEnts.end();
}

template <typename F>
inline void* FnToVoid(F f) {
    void* p = nullptr;
    static_assert(sizeof(p) == sizeof(f), "function pointer size mismatch");
    std::memcpy(&p, &f, sizeof(p));
    return p;
}

template <typename F>
inline F VoidToFn(void* p) {
    F f = nullptr;
    static_assert(sizeof(p) == sizeof(f), "function pointer size mismatch");
    std::memcpy(&f, &p, sizeof(f));
    return f;
}

inline CHalfLifeMultiplay* GetGameRulesSafe() {
    if (!g_ReGameApi) return nullptr;
    return reinterpret_cast<CHalfLifeMultiplay*>(g_ReGameApi->GetGameRules());
}

inline reze::Vec3 ToVec3(const Vector& v) {
    return {v.x, v.y, v.z};
}

inline reze::Vec3 ToVec3(const float v[3]) {
    return {v[0], v[1], v[2]};
}

inline Vector FromVec3(const reze::Vec3& v) {
    return Vector(v.x, v.y, v.z);
}

inline uint16_t PackU16(float value, float scale) {
    const double scaled = std::round(static_cast<double>(value) * static_cast<double>(scale));
    if (scaled <= 0.0) return 0;
    if (scaled >= 65535.0) return 65535;
    return static_cast<uint16_t>(scaled);
}

inline int16_t PackS16(float value, float scale) {
    const double scaled = std::round(static_cast<double>(value) * static_cast<double>(scale));
    if (scaled <= -32768.0) return -32768;
    if (scaled >= 32767.0) return 32767;
    return static_cast<int16_t>(scaled);
}

inline void SanitizeLightStyle(const char* pattern, char out[64]) {
    size_t o = 0;
    if (pattern) {
        for (size_t i = 0; pattern[i] != '\0' && o + 1 < 64; ++i) {
            char c = pattern[i];
            if (c >= 'A' && c <= 'Z') c = static_cast<char>(c - 'A' + 'a');
            if (c >= 'a' && c <= 'z') out[o++] = c;
        }
    }
    if (o == 0) out[o++] = 'm';
    out[o] = '\0';
}

inline size_t Utf8ChunkLen(const std::string& s, size_t offset, size_t maxBytes) {
    const size_t avail = s.size() - offset;
    if (avail <= maxBytes) return avail;
    size_t len = maxBytes;
    while (len > 0 && (static_cast<unsigned char>(s[offset + len]) & 0xC0u) == 0x80u) {
        --len;
    }
    return len > 0 ? len : maxBytes;
}

// GoldSrc wire strings are length-prefixed with a single byte, so oversized
// payloads corrupt the message (or get dropped by the engine). Cap any text
// destined for pfnWriteString at maxBytes to stay safely under the limit.
inline std::string TruncateWireText(const char* text, size_t maxBytes) {
    if (!text) return "";
    if (std::strlen(text) <= maxBytes) return std::string(text);
    return std::string(text, maxBytes);
}

struct MenuPageLayout {
    size_t startIdx = 0;
    size_t count = 0;
    size_t totalPages = 1;
    int page = 0;
    bool hasBack = false;
    bool hasNext = false;
    std::string body;
    int keys = 0;
};

size_t ResolveUseVtableSlot();
int PageProtectionOf(const void* addr);
// Captures each page's ORIGINAL protection into savedProts (one entry per
// page; callers span at most 2 pages). Must run BEFORE mprotect enables
// writes: once a page is RW, PageProtectionOf can no longer recover r-x.
void SavePageProtections(uintptr_t pageStart, size_t len, int* savedProts);
// Restores the protections captured by SavePageProtections after a vtable write.
void RestorePageProtections(uintptr_t pageStart, size_t len, const int* savedProts);
void Hook_CBaseEntity_Use(CBaseEntity* self, CBaseEntity* pActivator, CBaseEntity* pCaller, USE_TYPE useType, float value);
int ResolveUserMsg(const char* name);
void RefreshUserMsgIds();
bool BeginMsgToTarget(int target, int msgId, bool reliable = true);
MenuPageLayout BuildMenuPage(const reze::MenuSpec& spec, int requestedPage);
void SendMenuPage(int target, ActivePlayerMenu& m);
void CloseMenuSlotSilent(int id);
// Resets the ReGameDLL menu latch (pl->m_iMenu = Menu_OFF) and sends an empty
// ShowMenu (keys=0) so the GoldSrc/NextClient client clears m_fMenuDisplayed
// and releases keys 1-0 back to weapon slots.
void SendCloseMenuToClient(int target);
char* InternEngineString(const std::string& s);
inline void AssignVariedDefaultModel(CBasePlayer* pl, int id) {
    if (!pl || id < 1) return;
    static constexpr ModelName kCtModels[] = {MODEL_URBAN, MODEL_GSG9, MODEL_GIGN, MODEL_SAS};
    static constexpr ModelName kTModels[] = {MODEL_TERROR, MODEL_LEET, MODEL_ARCTIC, MODEL_GUERILLA};
    const int idx = (id - 1) % 4;
    const bool isBot = reze::engine::IsPlayerBot(id);
    if (pl->m_iTeam == CT) {
        const bool validCt = std::find(std::begin(kCtModels), std::end(kCtModels), pl->m_iModelName) != std::end(kCtModels);
        if (isBot || !validCt) pl->m_iModelName = kCtModels[idx];
    } else if (pl->m_iTeam == TERRORIST) {
        const bool validT = std::find(std::begin(kTModels), std::end(kTModels), pl->m_iModelName) != std::end(kTModels);
        if (isBot || !validT) pl->m_iModelName = kTModels[idx];
    }
}

// ReGameDLL hookchain handlers (defined in regame_hooks.cpp, registered in regame_lifecycle.cpp)
void Hook_CSGameRules_RestartRound(IReGameHook_CSGameRules_RestartRound* chain);
void Hook_CSGameRules_CheckWinConditions(IReGameHook_CSGameRules_CheckWinConditions* chain);
BOOL Hook_CSGameRules_FPlayerCanRespawn(IReGameHook_CSGameRules_FPlayerCanRespawn* chain, CBasePlayer* pPlayer);
bool Hook_RoundEnd(IReGameHook_RoundEnd* chain, int status, ScenarioEventEndRound event, float tmDelay);
void Hook_CBasePlayer_Spawn(IReGameHook_CBasePlayer_Spawn* chain, CBasePlayer* pPlayer);
void Hook_CBasePlayer_Killed(IReGameHook_CBasePlayer_Killed* chain, CBasePlayer* pPlayer, entvars_t* pevAttacker, int iGib);
void Hook_CBasePlayer_TraceAttack(IReGameHook_CBasePlayer_TraceAttack* chain, CBasePlayer* pPlayer,
                                  entvars_t* pevAttacker, float flDamage, Vector& vecDir, TraceResult* ptr, int bitsDamageType);
BOOL Hook_CBasePlayer_TakeDamage(IReGameHook_CBasePlayer_TakeDamage* chain, CBasePlayer* pPlayer,
                                 entvars_t* pevInflictor, entvars_t* pevAttacker, float& flDamage, int bitsDamageType);
void Hook_CBasePlayer_TakeDamageImpulse(IReGameHook_CBasePlayer_TakeDamageImpulse* chain,
                                        CBasePlayer* pPlayer, CBasePlayer* pAttacker, float flKnockback, float flVelModifier);
void Hook_CBasePlayer_ResetMaxSpeed(IReGameHook_CBasePlayer_ResetMaxSpeed* chain, CBasePlayer* pPlayer);
void Hook_ShowVGUIMenu(IReGameHook_ShowVGUIMenu* chain, CBasePlayer* pPlayer, int MenuType, int BitMask, char* szOldMenu);
BOOL Hook_HandleMenu_ChooseTeam(IReGameHook_HandleMenu_ChooseTeam* chain, CBasePlayer* pPlayer, int slot);
bool Hook_CBasePlayer_HasRestrictItem(IReGameHook_CBasePlayer_HasRestrictItem* chain, CBasePlayer* pPlayer,
                                      ItemID item, ItemRestType type);
BOOL Hook_CSGameRules_CanHavePlayerItem(IReGameHook_CSGameRules_CanHavePlayerItem* chain,
                                        CBasePlayer* pPlayer, CBasePlayerItem* pItem);
void Hook_CBasePlayer_Blind(IReGameHook_CBasePlayer_Blind* chain, CBasePlayer* pPlayer,
                            float holdTime, float fadeTime, float fadeAlpha, int color);
void Hook_PM_Jump(IReGameHook_PM_Jump* chain);
void Hook_PM_Move(IReGameHook_PM_Move* chain, playermove_t* ppmove, int server);
BOOL Hook_CBasePlayerWeapon_DefaultDeploy(IReGameHook_CBasePlayerWeapon_DefaultDeploy* chain,
                                          CBasePlayerWeapon* pWeapon, char* szViewModel, char* szWeaponModel,
                                          int iAnim, char* szAnimExt, int skiplocal);
int Hook_CBasePlayerWeapon_DefaultReload(IReGameHook_CBasePlayerWeapon_DefaultReload* chain,
                                         CBasePlayerWeapon* pWeapon, int iClipSize, int iAnim, float fDelay);
bool Hook_CBasePlayerWeapon_DefaultShotgunReload(IReGameHook_CBasePlayerWeapon_DefaultShotgunReload* chain,
                                                 CBasePlayerWeapon* pWeapon, int iAnim, int iStartAnim,
                                                 float fDelay, float fStartDelay, const char* pszReloadSound1, const char* pszReloadSound2);
void Hook_CBasePlayerWeapon_SendWeaponAnim(IReGameHook_CBasePlayerWeapon_SendWeaponAnim* chain,
                                           CBasePlayerWeapon* pWeapon, int iAnim, int skiplocal);
void Hook_ClearMultiDamage(IReGameHook_ClearMultiDamage* chain);
void Hook_AddMultiDamage(IReGameHook_AddMultiDamage* chain, entvars_t* pevInflictor, CBaseEntity* pEntity, float flDamage, int bitsDamageType);
void Hook_ApplyMultiDamage(IReGameHook_ApplyMultiDamage* chain, entvars_t* pevInflictor, entvars_t* pevAttacker);
CGrenade* Hook_ThrowHeGrenade(IReGameHook_ThrowHeGrenade* chain, entvars_t* pevOwner, Vector& vecStart,
                              Vector& vecVelocity, float time, int iTeam, unsigned short usEvent);
CGrenade* Hook_ThrowFlashbang(IReGameHook_ThrowFlashbang* chain, entvars_t* pevOwner, Vector& vecStart,
                              Vector& vecVelocity, float time);
CGrenade* Hook_ThrowSmokeGrenade(IReGameHook_ThrowSmokeGrenade* chain, entvars_t* pevOwner, Vector& vecStart,
                                 Vector& vecVelocity, float time, unsigned short usEvent);
void Hook_CGrenade_ExplodeHeGrenade(IReGameHook_CGrenade_ExplodeHeGrenade* chain, CGrenade* pGrenade,
                                    TraceResult* pTrace, int bitsDamageType);
void Hook_CGrenade_ExplodeFlashbang(IReGameHook_CGrenade_ExplodeFlashbang* chain, CGrenade* pGrenade,
                                    TraceResult* pTrace, int bitsDamageType);
std::vector<PendingBreakableDamage> SnapshotBreakablesNear(const reze::Vec3& origin, float radius);
void EmitExplosionBreakableEvents(const std::vector<PendingBreakableDamage>& snap, int inflictor, int attacker, int damageBits);

void Hook_CGrenade_ExplodeSmokeGrenade(IReGameHook_CGrenade_ExplodeSmokeGrenade* chain, CGrenade* pGrenade);

} // namespace reze::regame_bridge

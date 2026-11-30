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

namespace {

// ============================================================================
// ReGameDLL API Handles & State
// ============================================================================

IReGameApi* g_ReGameApi = nullptr;
const ReGameFuncs_t* g_ReGameFuncs = nullptr;
IReGameHookchains* g_ReGameHookchains = nullptr;
bool g_ReGameHooksRegistered = false;

// Native C++ movement / physics policy state
bool g_FastBhopEnabled = false;
float g_BhopMaxSpeed = 450.0f;
bool g_NoJumpSlowdown = false;
bool g_DoubleJumpEnabled = false;
float g_DoubleJumpBoostZ = 275.0f;
uint32_t g_DoubleJumpAllowedMask = 0xFFFFFFFFu;
int g_DoubleJumpMaxAir = 1;
std::array<int, reze::kMaxPlayers + 1> g_AirJumpsUsed{};
std::array<bool, reze::kMaxPlayers + 1> g_PlayerIsBot{};

// Native GoldSrc menu state per player
struct ActivePlayerMenu {
    bool active = false;
    int menuId = 0;
    reze::MenuSpec spec;
    int page = 0;
    double expireTime = 0.0;
};
std::array<ActivePlayerMenu, reze::kMaxPlayers + 1> g_PlayerMenus{};
int g_NextMenuId = 1;

// Cached UserMessage IDs (refreshed on map start)
struct UserMsgIds {
    int sayText = 0;
    int textMsg = 0;
    int showMenu = 0;
    int barTime2 = 0;
    int scenario = 0;
    int screenFade = 0;
    int statusText = 0;
    int deathMsg = 0;
    int sendAudio = 0;
    int teamInfo = 0;
    int scoreInfo = 0;
    int armorType = 0;
    int screenShake = 0;
    int hostagePos = 0;
    int hostageK = 0;
    int bombDrop = 0;
    int bombPickup = 0;
    int motd = 0;
    int serverName = 0;
};
UserMsgIds g_MsgIds{};

// Cached global light-style patterns (index 0 defaults to "m" = normal lighting)
std::array<std::string, 64> g_LightStyles = [] {
    std::array<std::string, 64> styles{};
    styles[0] = "m";
    return styles;
}();

// ============================================================================
// Safe Entity / Player Access Helpers (YaPB pre-init safe!)
// ============================================================================

inline int MaxClientsSafe() {
    return gpGlobals ? std::min(gpGlobals->maxClients, reze::kMaxPlayers) : reze::kMaxPlayers;
}

inline edict_t* EdictOf(int idx) {
    if (idx < 0 || !g_engfuncs.pfnPEntityOfEntIndex) return nullptr;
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
    edict_t* e = pEnt->pev->pContainingEntity;
    return IndexOf(e);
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

// Validates that an entity index really is a CBasePlayerWeapon before casting.
// CBaseEntity has no IsWeapon() in the ReGameDLL SDK (only CBasePlayerItem does),
// so the "weapon_" classname prefix is the safe discriminator: every player weapon
// uses a weapon_* classname, while weaponbox/shield do not ("weaponbox"[6] == 'x').
inline CBasePlayerWeapon* WeaponOf(int weaponEnt) {
    edict_t* e = EdictOf(weaponEnt);
    if (!e || !e->pvPrivateData || e->v.classname.IsNull()) return nullptr;
    const char* cls = STRING(e->v.classname);
    if (!cls || std::strncmp(cls, "weapon_", 7) != 0) return nullptr;
    CBaseEntity* ent = GetBaseEntitySafe(weaponEnt);
    if (!ent) return nullptr;
    return static_cast<CBasePlayerWeapon*>(ent);
}

// ReGameDLL has no CBreakable::TakeDamage hookchain, so multi-damage weapons
// (rifles, pistols, multi-pellet shotguns, knife) reach func_breakable through
// ClearMultiDamage -> AddMultiDamage* -> ApplyMultiDamage instead.
inline bool IsFuncBreakable(edict_t* e) {
    return e && !e->free && !e->v.classname.IsNull() &&
           std::strcmp(STRING(e->v.classname), "func_breakable") == 0;
}

// Defined with the other bridge state next to g_PrecachedModels below.
extern std::unordered_set<int> g_NativeBossEnts;

// Native boss entities (engine::CreateBossEntity) are shootable info_target
// edicts whose index is registered in g_NativeBossEnts.
inline bool IsNativeBossEnt(edict_t* e) {
    return e && !e->free && g_NativeBossEnts.find(IndexOf(e)) != g_NativeBossEnts.end();
}

// ============================================================================
// CBaseEntity::Use Vtable Hook
// ============================================================================
// ReGameDLL's DispatchUse / CBasePlayer::PlayerUse / FireTargets invoke
// CBaseEntity::Use(...) through the entity's C++ vtable, which bypasses
// DLL_FUNCTIONS::pfnUse (MM_Use) entirely — so a +USE press on a func_button
// never fired the JS `entity_use` event. Patching the vtable slot makes the
// event fire on every use path exactly once (MM_Use returns MRES_IGNORED for
// hooked entities so DispatchUse -> Hook_CBaseEntity_Use is the single path).

using OrigUseFn = void (*)(CBaseEntity* self, CBaseEntity* pActivator, CBaseEntity* pCaller, USE_TYPE useType, float value);

std::unordered_map<void**, void*> g_HookedUseVtables; // vtable -> original Use fn
size_t g_UseVtableSlot = 0;

// memcpy-based fn<->void* conversion: avoids conditionally-supported
// function-pointer/object-pointer casts (clean under -Wall -Wextra -pedantic).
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

// Itanium C++ ABI: a pointer-to-virtual-member is { ptr, adj } where
// ptr = vtable_byte_offset + 1 (low bit set) => slot = (ptr - 1) / sizeof(void*).
// Verified against i386 cs.so: CBaseEntity::Use is slot 46 (0xb8 / 4).
size_t ResolveUseVtableSlot() {
    struct Pmf {
        uintptr_t ptr;
        ptrdiff_t adj;
    };
    void (CBaseEntity::*pmf)(CBaseEntity*, CBaseEntity*, USE_TYPE, float) = &CBaseEntity::Use;
    Pmf raw{};
    static_assert(sizeof(raw) == sizeof(pmf), "unexpected pointer-to-member size");
    std::memcpy(&raw, &pmf, sizeof(raw));
    if ((raw.ptr & 1u) != 0u) {
        return static_cast<size_t>((raw.ptr - 1) / sizeof(void*));
    }
    return 46; // fallback (i386 cs.so verified slot)
}

// Reads the current protection of the mapping containing `addr` from
// /proc/self/maps. Returns mprotect(2) prot flags. Fallback for unmapped /
// unreadable cases: PROT_READ | PROT_EXEC (the typical r-x vtable page).
int PageProtectionOf(const void* addr) {
    const uintptr_t target = reinterpret_cast<uintptr_t>(addr);
    std::ifstream maps("/proc/self/maps");
    std::string line;
    while (std::getline(maps, line)) {
        unsigned long long start = 0, end = 0;
        char perms[5] = {0};
        if (std::sscanf(line.c_str(), "%llx-%llx %4s", &start, &end, perms) != 3) continue;
        if (target >= start && target < end) {
            int prot = 0;
            if (perms[0] == 'r') prot |= PROT_READ;
            if (perms[1] == 'w') prot |= PROT_WRITE;
            if (perms[2] == 'x') prot |= PROT_EXEC;
            return prot != 0 ? prot : (PROT_READ | PROT_EXEC);
        }
    }
    return PROT_READ | PROT_EXEC;
}

// Restores the original (pre-patch) protection of every page in
// [pageStart, pageStart + len) after a vtable write, so ReGameDLL vtable
// pages are never left permanently PROT_READ | PROT_WRITE.
void RestorePageProtections(uintptr_t pageStart, size_t len) {
    const long pageSize = sysconf(_SC_PAGESIZE);
    if (pageSize <= 0) return;
    for (uintptr_t p = pageStart; p < pageStart + len; p += static_cast<uintptr_t>(pageSize)) {
        const int prot = PageProtectionOf(reinterpret_cast<void*>(p));
        (void)mprotect(reinterpret_cast<void*>(p), static_cast<size_t>(pageSize), prot);
    }
}

void Hook_CBaseEntity_Use(CBaseEntity* self, CBaseEntity* pActivator, CBaseEntity* pCaller, USE_TYPE useType, float value) {
    void** vt = self ? *reinterpret_cast<void***>(self) : nullptr;
    void* orig = nullptr;
    if (vt) {
        const auto it = g_HookedUseVtables.find(vt);
        if (it != g_HookedUseVtables.end()) {
            orig = it->second;
        }
    }

    const int entIdx = IndexOfEnt(self);
    const int actIdx = IndexOfEnt(pActivator);
    const int callerIdx = IndexOfEnt(pCaller);

    edict_t* e = (self && self->pev) ? self->edict() : nullptr;
    if (e && !e->free && !e->v.classname.IsNull()) {
        const char* cls = STRING(e->v.classname);
        if (cls && std::strcmp(cls, "game_text") == 0) {
            const char* tname = (!e->v.targetname.IsNull()) ? STRING(e->v.targetname) : "";
            const char* msg = (!e->v.message.IsNull()) ? STRING(e->v.message) : "";
            reze::events::OnGameText(entIdx, actIdx, tname, msg, 4.0f);
        }
    }

    const auto res = reze::events::OnEntityUse(entIdx, callerIdx, actIdx, static_cast<int>(useType), value);
    if (res == reze::HookResult::Supercede) {
        return; // JS cancelled the use — never call the original function
    }
    if (orig) {
        VoidToFn<OrigUseFn>(orig)(self, pActivator, pCaller, useType, value);
    }
}

// Pending func_breakable multi-damage accumulated between ClearMultiDamage and
// ApplyMultiDamage (one entry per hit breakable; shotgun pellets and knife
// swipes land here several times before the batch is applied).
struct PendingBreakableDamage {
    int entIdx = 0;
    float preHp = 0.0f;
    float totalDamage = 0.0f;
    int inflictor = 0;
    int bitsDamageType = 0;
    bool isBoss = false;
};
std::vector<PendingBreakableDamage> g_PendingBreakables;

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
    int out = static_cast<int>(value * scale);
    if (out < 0) out = 0;
    if (out > 0xFFFF) out = 0xFFFF;
    return static_cast<uint16_t>(out);
}

inline int16_t PackS16(float value, float scale) {
    int out = static_cast<int>(value * scale);
    if (out < -32768) out = -32768;
    if (out > 32767) out = 32767;
    return static_cast<int16_t>(out);
}

// Light-style patterns are single lowercase a..z strings on the wire; anything
// else is dropped, uppercase is folded, and an empty result falls back to "m".
static void SanitizeLightStyle(const char* pattern, char out[64]) {
    size_t o = 0;
    if (pattern) {
        for (size_t i = 0; pattern[i] != '\0' && o + 1 < 64; ++i) {
            char c = pattern[i];
            if (c >= 'A' && c <= 'Z') c = static_cast<char>(c - 'A' + 'a');
            if (c >= 'a' && c <= 'z') out[o++] = c;
        }
    }
    if (o == 0) {
        out[o++] = 'm';
    }
    out[o] = '\0';
}

// Length of the next wire-safe chunk of `s` starting at `offset`, capped at
// `maxBytes`. If the cap would land inside a multi-byte UTF-8 sequence (the
// byte at the cut point is a continuation byte, 0x80-0xBF), back off up to 3
// bytes so a character is never split across two chunks; malformed input that
// would back off to zero falls back to the raw byte cap.
static size_t Utf8ChunkLen(const std::string& s, size_t offset, size_t maxBytes) {
    size_t len = std::min(maxBytes, s.size() - offset);
    if (offset + len < s.size()) {
        size_t backoff = 0;
        while (len > 0 && backoff < 3 &&
               (static_cast<unsigned char>(s[offset + len]) & 0xC0) == 0x80) {
            --len;
            ++backoff;
        }
        if (len == 0) len = std::min(maxBytes, s.size() - offset);
    }
    return len;
}

int ResolveUserMsg(const char* name) {
    if (!gpMetaUtilFuncs || !gpMetaUtilFuncs->pfnGetUserMsgID) return 0;
    int sz = 0;
    return GET_USER_MSG_ID(PLID, name, &sz);
}

void RefreshUserMsgIds() {
    g_MsgIds.sayText    = ResolveUserMsg("SayText");
    g_MsgIds.textMsg    = ResolveUserMsg("TextMsg");
    g_MsgIds.showMenu   = ResolveUserMsg("ShowMenu");
    g_MsgIds.barTime2   = ResolveUserMsg("BarTime2");
    g_MsgIds.scenario   = ResolveUserMsg("Scenario");
    g_MsgIds.screenFade = ResolveUserMsg("ScreenFade");
    g_MsgIds.statusText = ResolveUserMsg("StatusText");
    g_MsgIds.deathMsg   = ResolveUserMsg("DeathMsg");
    g_MsgIds.sendAudio  = ResolveUserMsg("SendAudio");
    g_MsgIds.teamInfo   = ResolveUserMsg("TeamInfo");
    g_MsgIds.scoreInfo  = ResolveUserMsg("ScoreInfo");
    g_MsgIds.armorType  = ResolveUserMsg("ArmorType");
    g_MsgIds.screenShake = ResolveUserMsg("ScreenShake");
    g_MsgIds.hostagePos = ResolveUserMsg("HostagePos");
    g_MsgIds.hostageK   = ResolveUserMsg("HostageK");
    g_MsgIds.bombDrop   = ResolveUserMsg("BombDrop");
    g_MsgIds.bombPickup = ResolveUserMsg("BombPickup");
    g_MsgIds.motd       = ResolveUserMsg("MOTD");
    g_MsgIds.serverName = ResolveUserMsg("ServerName");
}

bool BeginMsgToTarget(int target, int msgId, bool reliable = true) {
    if (msgId <= 0 || !g_engfuncs.pfnMessageBegin) return false;
    if (target == 0) {
        g_engfuncs.pfnMessageBegin(reliable ? MSG_ALL : MSG_BROADCAST, msgId, nullptr, nullptr);
        return true;
    }
    edict_t* e = EdictOf(target);
    if (!e || !e->pvPrivateData || reze::engine::IsPlayerBot(target)) return false;
    g_engfuncs.pfnMessageBegin(reliable ? MSG_ONE : MSG_ONE_UNRELIABLE, msgId, nullptr, e);
    return true;
}

void SendMenuPage(int target, ActivePlayerMenu& m) {
    if (!g_MsgIds.showMenu) g_MsgIds.showMenu = ResolveUserMsg("ShowMenu");
    if (!g_MsgIds.showMenu) return;

    const size_t total = m.spec.items.size();
    const size_t perPage = 7;
    const size_t totalPages = (total == 0) ? 1 : ((total + perPage - 1) / perPage);
    if (m.page < 0) m.page = 0;
    if (static_cast<size_t>(m.page) >= totalPages) m.page = static_cast<int>(totalPages - 1);

    const size_t startIdx = static_cast<size_t>(m.page) * perPage;
    const size_t endIdx = std::min(startIdx + perPage, total);

    std::string body = "\\y" + m.spec.title;
    if (totalPages > 1) {
        body += " (" + std::to_string(m.page + 1) + "/" + std::to_string(totalPages) + ")";
    }
    body += "\\w\n\n";

    int keys = 0;
    for (size_t i = startIdx; i < endIdx; ++i) {
        const int slotNum = static_cast<int>(i - startIdx) + 1;
        const auto& item = m.spec.items[i];
        if (item.enabled) {
            body += "\\r" + std::to_string(slotNum) + ". \\w" + item.label + "\n";
            keys |= (1 << (slotNum - 1));
        } else {
            body += "\\d" + std::to_string(slotNum) + ". " + item.label + "\\w\n";
        }
    }

    body += "\n";
    if (m.page > 0) {
        body += "\\r8. \\wBack\n";
        keys |= (1 << 7);
    }
    if (static_cast<size_t>(m.page + 1) < totalPages) {
        body += "\\r9. \\wNext\n";
        keys |= (1 << 8);
    }
    if (m.spec.exitOption) {
        body += "\\r0. \\wExit\n";
        keys |= (1 << 9);
    }

    // GoldSrc ShowMenu chunks at ~175 bytes max per packet
    constexpr size_t kChunk = 170;
    size_t pos = 0;
    while (pos < body.size()) {
        const size_t len = Utf8ChunkLen(body, pos, kChunk);
        const bool more = (pos + len < body.size());
        std::string chunk = body.substr(pos, len);

        if (!BeginMsgToTarget(target, g_MsgIds.showMenu, true)) break;
        g_engfuncs.pfnWriteShort(keys);
        g_engfuncs.pfnWriteChar(static_cast<int8_t>(m.spec.timeoutSec > 0 ? std::min(m.spec.timeoutSec, 127) : -1));
        g_engfuncs.pfnWriteByte(more ? 1 : 0);
        g_engfuncs.pfnWriteString(chunk.c_str());
        g_engfuncs.pfnMessageEnd();
        pos += len;
    }
}

void CloseMenuSlotSilent(int id) {
    if (id < 1 || id > reze::kMaxPlayers) return;
    auto& m = g_PlayerMenus[id];
    if (!m.active) return;
    const int oldMenuId = m.menuId;
    m.active = false;
    m.menuId = 0;
    m.spec.items.clear();
    reze::events::OnMenuClosed(id, oldMenuId);
}

// ============================================================================
// Interned Engine Strings (overridden weapon view/weapon models)
// ============================================================================
// pfnAllocString hands out engine string-pool pointers that outlive the call,
// so overridden model strings forwarded to DefaultDeploy must be interned
// rather than pointing at stack-local std::string buffers. GoldSrc resets the
// string pool on map transitions, hence the clear in OnBridgeMapStart/End.
std::unordered_map<std::string, QString::qstring_t> g_InternedModelStrings;

// Server-active gate + precache registry for beam endcap anchors: pfnSetModel
// must never be called with a model that was not precached on the current map,
// so CreateBeamAnchor refuses any model missing from this set.
bool g_BridgeServerActive = false;
std::unordered_set<std::string> g_PrecachedModels;

// Shootable native boss entities (info_target with a huge HP buffer) are tracked
// by edict index so damage hooks route them to OnBossDamage instead of the
// func_breakable events and never let the engine deduct/remove them.
constexpr float kNativeBossHealthBuffer = 1000000.0f;
std::unordered_set<int> g_NativeBossEnts;

char* InternEngineString(const std::string& s) {
    if (s.empty()) {
        return const_cast<char*>(""); // static storage duration
    }
    const auto it = g_InternedModelStrings.find(s);
    if (it != g_InternedModelStrings.end()) {
        return const_cast<char*>(STRING(it->second));
    }
    if (!g_engfuncs.pfnAllocString) {
        return const_cast<char*>("");
    }
    const QString::qstring_t idx = static_cast<QString::qstring_t>(g_engfuncs.pfnAllocString(s.c_str()));
    if (idx == iStringNull) {
        return const_cast<char*>("");
    }
    g_InternedModelStrings.emplace(s, idx);
    return const_cast<char*>(STRING(idx));
}

// ============================================================================
// ReGameDLL 5.30 Hookchain Handlers
// ============================================================================

void Hook_CSGameRules_RestartRound(IReGameHook_CSGameRules_RestartRound* chain) {
    bool completeReset = false;
    if (auto* gr = GetGameRulesSafe()) {
        completeReset = gr->m_bCompleteReset;
    }
    g_AirJumpsUsed.fill(0);
    reze::events::OnRoundStartPre(completeReset);
    chain->callNext();
    reze::bot_world::OnRoundStart();
    reze::events::OnRoundStart(completeReset);
}

void Hook_CSGameRules_CheckWinConditions(IReGameHook_CSGameRules_CheckWinConditions* chain) {
    if (reze::events::OnCheckWinConditions() == reze::HookResult::Supercede) {
        return;
    }
    chain->callNext();
}

BOOL Hook_CSGameRules_FPlayerCanRespawn(IReGameHook_CSGameRules_FPlayerCanRespawn* chain, CBasePlayer* pPlayer) {
    const int id = IndexOfEnt(pPlayer);
    if (id >= 1 && id <= MaxClientsSafe()) {
        bool canRespawn = false;
        const auto res = reze::events::OnPlayerCanRespawn(id, canRespawn);
        if (res == reze::HookResult::Supercede) {
            return canRespawn ? TRUE : FALSE;
        }
        if (canRespawn) {
            return TRUE;
        }
    }
    return chain->callNext(pPlayer);
}

// Set while a script-initiated reze::engine::EndRound is inside
// TerminateRound, so Hook_RoundEnd does not fire OnRoundEnd a second time.
static bool g_inScriptEndRound = false;
struct ScopedFlag {
    bool& flag;
    explicit ScopedFlag(bool& f) : flag(f) { flag = true; }
    ~ScopedFlag() { flag = false; }
};

bool Hook_RoundEnd(IReGameHook_RoundEnd* chain, int status, ScenarioEventEndRound event, float tmDelay) {
    const auto winStatus = static_cast<reze::WinStatus>(status);
    float delay = tmDelay;
    if (!g_inScriptEndRound &&
        reze::events::OnRoundEnd(winStatus, static_cast<int>(event), delay) == reze::HookResult::Supercede) {
        return false;
    }
    const bool ret = chain->callNext(status, event, delay);
    reze::vm::RunIdleGC();
    return ret;
}

void Hook_CBasePlayer_Spawn(IReGameHook_CBasePlayer_Spawn* chain, CBasePlayer* pPlayer) {
    // Latch bot status BEFORE Spawn_OrigFunc() wipes FL_FAKECLIENT via
    // `pev->flags = (pev->flags & FL_PROXY) | FL_CLIENT;`
    const int preId = IndexOfEnt(pPlayer);
    if (preId >= 1 && preId <= MaxClientsSafe()) {
        (void)reze::engine::IsPlayerBot(preId);
    }
    chain->callNext(pPlayer);
    if (!pPlayer || !pPlayer->pev) return;
    const int id = IndexOfEnt(pPlayer);
    if (id >= 1 && id <= MaxClientsSafe() && pPlayer->pev->deadflag == DEAD_NO && pPlayer->pev->health > 0.0f) {
        if (pPlayer->m_iTeam == CT || pPlayer->m_iTeam == TERRORIST) {
            g_AirJumpsUsed[id] = 0;
            reze::bots::OnPlayerSpawn(id);
            reze::bot_telemetry::InvalidatePlayer(id);
            reze::events::OnPlayerSpawn(id);
        }
    }
}

void Hook_CBasePlayer_Killed(IReGameHook_CBasePlayer_Killed* chain, CBasePlayer* pPlayer, entvars_t* pevAttacker, int iGib) {
    chain->callNext(pPlayer, pevAttacker, iGib);
    if (!pPlayer || !pPlayer->pev) return;
    const int victim = IndexOfEnt(pPlayer);
    const int attacker = (pevAttacker && pevAttacker->pContainingEntity) ? IndexOf(pevAttacker->pContainingEntity) : 0;
    const bool headshot = (pPlayer->m_LastHitGroup == HITGROUP_HEAD);
    if (victim >= 1 && victim <= MaxClientsSafe()) {
        g_AirJumpsUsed[victim] = 0;
        reze::events::OnPlayerKilled(victim, attacker, attacker, iGib, headshot);
    }
}

void Hook_CBasePlayer_TraceAttack(IReGameHook_CBasePlayer_TraceAttack* chain, CBasePlayer* pPlayer,
                                  entvars_t* pevAttacker, float flDamage, Vector& vecDir,
                                  TraceResult* ptr, int bitsDamageType) {
    const int victim = IndexOfEnt(pPlayer);
    const int attacker = (pevAttacker && pevAttacker->pContainingEntity) ? IndexOf(pevAttacker->pContainingEntity) : 0;
    const int hitgroup = ptr ? ptr->iHitgroup : 0;
    if (victim >= 1 && victim <= MaxClientsSafe()) {
        reze::Vec3 dir = ToVec3(vecDir);
        const auto res = reze::events::OnPlayerTraceAttack(victim, attacker, flDamage, dir, hitgroup, bitsDamageType);
        vecDir = FromVec3(dir);
        if (res == reze::HookResult::Supercede) {
            return;
        }
    }
    chain->callNext(pPlayer, pevAttacker, flDamage, vecDir, ptr, bitsDamageType);
}

BOOL Hook_CBasePlayer_TakeDamage(IReGameHook_CBasePlayer_TakeDamage* chain, CBasePlayer* pPlayer,
                                 entvars_t* pevInflictor, entvars_t* pevAttacker,
                                 float& flDamage, int bitsDamageType) {
    const int victim = IndexOfEnt(pPlayer);
    const int inflictor = (pevInflictor && pevInflictor->pContainingEntity) ? IndexOf(pevInflictor->pContainingEntity) : 0;
    const int attacker = (pevAttacker && pevAttacker->pContainingEntity) ? IndexOf(pevAttacker->pContainingEntity) : 0;
    const int hitgroup = pPlayer ? pPlayer->m_LastHitGroup : 0;
    if (victim >= 1 && victim <= MaxClientsSafe()) {
        const auto res = reze::events::OnPlayerTakeDamage(victim, inflictor, attacker, flDamage, bitsDamageType, hitgroup);
        if (res == reze::HookResult::Supercede) {
            return FALSE;
        }
    }
    return chain->callNext(pPlayer, pevInflictor, pevAttacker, flDamage, bitsDamageType);
}

void Hook_CBasePlayer_TakeDamageImpulse(IReGameHook_CBasePlayer_TakeDamageImpulse* chain,
                                        CBasePlayer* pPlayer, CBasePlayer* pAttacker,
                                        float flKnockbackForce, float flVelModifier) {
    const int victim = IndexOfEnt(pPlayer);
    const int attacker = IndexOfEnt(pAttacker);
    if (victim >= 1 && victim <= MaxClientsSafe()) {
        const auto res = reze::events::OnPlayerTakeDamageImpulse(victim, attacker, flKnockbackForce, flVelModifier);
        if (res == reze::HookResult::Supercede) {
            return;
        }
    }
    chain->callNext(pPlayer, pAttacker, flKnockbackForce, flVelModifier);
}

void Hook_CBasePlayer_ResetMaxSpeed(IReGameHook_CBasePlayer_ResetMaxSpeed* chain, CBasePlayer* pPlayer) {
    chain->callNext(pPlayer);
    if (!pPlayer || !pPlayer->pev) return;
    const int id = IndexOfEnt(pPlayer);
    if (id >= 1 && id <= MaxClientsSafe()) {
        const float origSpeed = pPlayer->pev->maxspeed;
        float speed = origSpeed;
        const auto res = reze::events::OnPlayerResetMaxSpeed(id, speed);
        if (res != reze::HookResult::Continue || std::fabs(speed - origSpeed) > 1e-3f) {
            pPlayer->pev->maxspeed = speed;
        }
    }
}

void Hook_ShowVGUIMenu(IReGameHook_ShowVGUIMenu* chain, CBasePlayer* pPlayer, int MenuType, int BitMask, char* szOldMenu) {
    const int id = IndexOfEnt(pPlayer);
    if (id >= 1 && id <= MaxClientsSafe()) {
        if (reze::events::OnShowVguiMenu(id, MenuType) == reze::HookResult::Supercede) {
            return;
        }
    }
    chain->callNext(pPlayer, MenuType, BitMask, szOldMenu);
}

BOOL Hook_HandleMenu_ChooseTeam(IReGameHook_HandleMenu_ChooseTeam* chain, CBasePlayer* pPlayer, int slot) {
    const int id = IndexOfEnt(pPlayer);
    if (id >= 1 && id <= MaxClientsSafe()) {
        if (reze::events::OnChooseTeam(id, slot) == reze::HookResult::Supercede) {
            return FALSE;
        }
    }
    return chain->callNext(pPlayer, slot);
}

bool Hook_CBasePlayer_HasRestrictItem(IReGameHook_CBasePlayer_HasRestrictItem* chain, CBasePlayer* pPlayer,
                                      ItemID item, ItemRestType type) {
    const int id = IndexOfEnt(pPlayer);
    if (id >= 1 && id <= MaxClientsSafe()) {
        bool restricted = false;
        const auto res = reze::events::OnHasRestrictItem(id, static_cast<int>(item), static_cast<int>(type), restricted);
        if (res == reze::HookResult::Supercede) {
            return restricted;
        }
        if (restricted) {
            return true;
        }
    }
    return chain->callNext(pPlayer, item, type);
}

BOOL Hook_CSGameRules_CanHavePlayerItem(IReGameHook_CSGameRules_CanHavePlayerItem* chain,
                                        CBasePlayer* pPlayer, CBasePlayerItem* pItem) {
    const int id = IndexOfEnt(pPlayer);
    if (id >= 1 && id <= MaxClientsSafe() && pItem) {
        bool canHave = true;
        const auto res = reze::events::OnCanHavePlayerItem(id, static_cast<int>(pItem->m_iId), canHave);
        if (res == reze::HookResult::Supercede) {
            return canHave ? TRUE : FALSE;
        }
    }
    return chain->callNext(pPlayer, pItem);
}

void Hook_CBasePlayer_Blind(IReGameHook_CBasePlayer_Blind* chain, CBasePlayer* pPlayer,
                            float flUntilTime, float flHoldTime, float flFadeTime, int iAlpha) {
    const int id = IndexOfEnt(pPlayer);
    if (id >= 1 && id <= MaxClientsSafe()) {
        if (reze::events::OnPlayerBlind(id, flUntilTime, flHoldTime, flFadeTime, iAlpha) == reze::HookResult::Supercede) {
            return;
        }
    }
    chain->callNext(pPlayer, flUntilTime, flHoldTime, flFadeTime, iAlpha);
}

void Hook_PM_Jump(IReGameHook_PM_Jump* chain) {
    playermove_t* pm = g_ReGameApi ? g_ReGameApi->GetPlayerMove() : nullptr;
    if (!pm) {
        chain->callNext();
        return;
    }

    const int id = pm->player_index + 1;
    const bool validPlayer = (id >= 1 && id <= MaxClientsSafe());

    // Native C++ fast-bhop & double-jump physics (zero JS overhead on hot path!)
    const bool hardFrozen = (pm->flags & FL_FROZEN) != 0;
    const bool speedLocked = pm->maxspeed <= 2.0f;
    const bool bhopBlocked = hardFrozen || speedLocked;
    const bool freshPress = (pm->oldbuttons & IN_JUMP) == 0;
    const bool onGround = (pm->onground != -1);

    float preSpeedXY = 0.0f;
    if (validPlayer && !hardFrozen && !pm->dead && pm->movetype == MOVETYPE_WALK) {
        if (onGround) {
            g_AirJumpsUsed[id] = 0;
            if (!bhopBlocked) {
                if ((g_FastBhopEnabled || g_NoJumpSlowdown) && freshPress) {
                    pm->fuser2 = 0.0f;
                }
                if (g_FastBhopEnabled && freshPress) {
                    preSpeedXY = std::sqrt(pm->velocity[0] * pm->velocity[0] + pm->velocity[1] * pm->velocity[1]);
                }
            }
        } else if (g_DoubleJumpEnabled && freshPress && pm->waterlevel < 2 &&
                   ((g_DoubleJumpAllowedMask & (1u << static_cast<uint32_t>(id - 1))) != 0u) && g_AirJumpsUsed[id] < g_DoubleJumpMaxAir) {
            pm->velocity[2] = g_DoubleJumpBoostZ;
            pm->flFallVelocity = 0.0f;
            pm->oldbuttons |= IN_JUMP;
            ++g_AirJumpsUsed[id];
        }
    }

    if (validPlayer) {
        reze::Vec3 vel = ToVec3(pm->velocity);
        const auto res = reze::events::OnPlayerJumpPre(id, vel, pm->flags, pm->oldbuttons);
        pm->velocity[0] = vel.x;
        pm->velocity[1] = vel.y;
        pm->velocity[2] = vel.z;
        if (res == reze::HookResult::Supercede) {
            return;
        }
    }

    chain->callNext();

    if (validPlayer && g_FastBhopEnabled && onGround && pm->onground == -1 && !bhopBlocked) {
        pm->fuser2 = 0.0f;
        const float postXY = std::sqrt(pm->velocity[0] * pm->velocity[0] + pm->velocity[1] * pm->velocity[1]);
        if (preSpeedXY > postXY && postXY > 1e-3f) {
            const float target = std::min(preSpeedXY, g_BhopMaxSpeed);
            const float scale = target / postXY;
            pm->velocity[0] *= scale;
            pm->velocity[1] *= scale;
        }
    }

    if (validPlayer) {
        reze::events::OnPlayerJumpPost(id, ToVec3(pm->velocity), pm->flags);
    }
}

BOOL Hook_CBasePlayerWeapon_DefaultDeploy(IReGameHook_CBasePlayerWeapon_DefaultDeploy* chain,
                                          CBasePlayerWeapon* pWeapon, char* szViewModel,
                                          char* szWeaponModel, int iAnim, char* szAnimExt, int skiplocal) {
    if (pWeapon && pWeapon->m_pPlayer) {
        const int id = IndexOfEnt(pWeapon->m_pPlayer);
        const int weapEnt = IndexOfEnt(pWeapon);
        const std::string origVm = szViewModel ? szViewModel : "";
        const std::string origWm = szWeaponModel ? szWeaponModel : "";
        std::string vm = origVm;
        std::string wm = origWm;
        const auto res = reze::events::OnWeaponDeploy(id, weapEnt, pWeapon->m_iId, vm, wm);
        if (res == reze::HookResult::Supercede) {
            return FALSE;
        }
        if (res == reze::HookResult::Handled || vm != origVm || wm != origWm) {
            // vm/wm are stack-local std::string buffers; intern overrides via
            // pfnAllocString so callNext receives engine-pool pointers.
            char* nextVm = (vm != origVm) ? InternEngineString(vm) : szViewModel;
            char* nextWm = (wm != origWm) ? InternEngineString(wm) : szWeaponModel;
            return chain->callNext(pWeapon, nextVm, nextWm, iAnim, szAnimExt, skiplocal);
        }
    }
    return chain->callNext(pWeapon, szViewModel, szWeaponModel, iAnim, szAnimExt, skiplocal);
}

int Hook_CBasePlayerWeapon_DefaultReload(IReGameHook_CBasePlayerWeapon_DefaultReload* chain,
                                         CBasePlayerWeapon* pWeapon, int iClipSize, int iAnim, float fDelay) {
    const int ret = chain->callNext(pWeapon, iClipSize, iAnim, fDelay);
    if (ret && pWeapon && pWeapon->m_pPlayer) {
        reze::events::OnWeaponReload(IndexOfEnt(pWeapon->m_pPlayer), IndexOfEnt(pWeapon), pWeapon->m_iId);
    }
    return ret;
}

bool Hook_CBasePlayerWeapon_DefaultShotgunReload(IReGameHook_CBasePlayerWeapon_DefaultShotgunReload* chain,
                                                 CBasePlayerWeapon* pWeapon, int iShellId, int iMaxClip,
                                                 float fDelay, float fDelay2,
                                                 const char* pszReloadSound1, const char* pszReloadSound2) {
    const bool ret = chain->callNext(pWeapon, iShellId, iMaxClip, fDelay, fDelay2, pszReloadSound1, pszReloadSound2);
    if (ret && pWeapon && pWeapon->m_pPlayer) {
        reze::events::OnWeaponReload(IndexOfEnt(pWeapon->m_pPlayer), IndexOfEnt(pWeapon), pWeapon->m_iId);
    }
    return ret;
}

// Snapshot every live func_breakable whose bbox center is within radius + 512
// of the explosion origin. Scanning centers (instead of exact bbox distance)
// is cheap (< a few hundred edicts per map) and catches huge breakable walls
// whose center sits far outside the blast radius.
std::vector<PendingBreakableDamage> SnapshotBreakablesNear(const reze::Vec3& origin, float radius) {
    std::vector<PendingBreakableDamage> snap;
    if (!gpGlobals) return snap;
    const float scanRadius = radius + 512.0f;
    const float scanRadiusSq = scanRadius * scanRadius;
    const int last = gpGlobals->maxEntities;
    for (int i = MaxClientsSafe() + 1; i < last; ++i) {
        edict_t* e = EdictOf(i);
        if (!e || (!IsFuncBreakable(e) && !IsNativeBossEnt(e))) continue;
        if (e->v.takedamage == DAMAGE_NO || e->v.health <= 0.0f) continue;
        const Vector center = (e->v.absmin + e->v.absmax) * 0.5f;
        const Vector delta = center - FromVec3(origin);
        if (delta.LengthSquared() > scanRadiusSq) continue;
        PendingBreakableDamage item;
        item.entIdx = i;
        item.preHp = e->v.health;
        item.isBoss = IsNativeBossEnt(e);
        snap.push_back(item);
    }
    return snap;
}

// After an explosion, diff each snapshotted breakable's health and emit the
// damage/killed events with the real dealt damage and the grenade owner as
// kill credit. Missing/freed/KILLME/dead entities count as postHp = 0.
void EmitExplosionBreakableEvents(const std::vector<PendingBreakableDamage>& snap, int inflictor, int attacker, int damageBits) {
    for (const auto& item : snap) {
        edict_t* e = EdictOf(item.entIdx);
        const float postHp = (e && e->v.deadflag == DEAD_NO && (e->v.flags & FL_KILLME) == 0)
                                 ? e->v.health
                                 : 0.0f;
        if (item.isBoss) {
            // Boss entities are never destroyed: restore the HP buffer immediately
            // and route the hit to the boss_damage event only.
            float damage = item.preHp - postHp;
            if (damage <= 0.0f) continue;
            if (e && !e->free) {
                e->v.health = kNativeBossHealthBuffer;
                e->v.deadflag = DEAD_NO;
                e->v.flags &= ~FL_KILLME;
            }
            reze::events::OnBossDamage(item.entIdx, inflictor, attacker, damage, damageBits);
            continue;
        }
        if (postHp >= item.preHp) continue;
        float damage = item.preHp - postHp;
        reze::events::OnEntityBreakableDamage(item.entIdx, inflictor, attacker, damage, damageBits);
        if (postHp <= 0.0f) {
            reze::events::OnEntityBreakableKilled(item.entIdx, attacker);
        }
    }
}

void Hook_ClearMultiDamage(IReGameHook_ClearMultiDamage* chain) {
    g_PendingBreakables.clear();
    chain->callNext();
}

void Hook_AddMultiDamage(IReGameHook_AddMultiDamage* chain, entvars_t* pevInflictor,
                         CBaseEntity* pEntity, float flDamage, int bitsDamageType) {
    // Do NOT fire JS events per pellet here: accumulate func_breakable hits so
    // Hook_ApplyMultiDamage can report the true total damage and kill credit
    // once per batch.
    if (pEntity && pEntity->pev && (IsFuncBreakable(pEntity->edict()) || IsNativeBossEnt(pEntity->edict()))) {
        const int entIdx = IndexOfEnt(pEntity);
        const int inflictor = (pevInflictor && pevInflictor->pContainingEntity)
                                  ? IndexOf(pevInflictor->pContainingEntity)
                                  : 0;
        PendingBreakableDamage* entry = nullptr;
        for (auto& pending : g_PendingBreakables) {
            if (pending.entIdx == entIdx) {
                entry = &pending;
                break;
            }
        }
        if (!entry) {
            entry = &g_PendingBreakables.emplace_back();
            entry->entIdx = entIdx;
            entry->preHp = pEntity->pev->health;
            entry->inflictor = inflictor;
            entry->isBoss = IsNativeBossEnt(pEntity->edict());
        }
        if (inflictor) {
            entry->inflictor = inflictor;
        }
        entry->totalDamage += flDamage;
        entry->bitsDamageType |= bitsDamageType;
    }
    chain->callNext(pevInflictor, pEntity, flDamage, bitsDamageType);
}

void Hook_ApplyMultiDamage(IReGameHook_ApplyMultiDamage* chain, entvars_t* pevInflictor, entvars_t* pevAttacker) {
    // Swap the pending batch out BEFORE any JS callback or callNext so nested
    // damage (a breakable exploding into another breakable) cannot corrupt it.
    std::vector<PendingBreakableDamage> batch;
    batch.swap(g_PendingBreakables);

    edict_t* eAtk = (pevAttacker && pevAttacker->pContainingEntity) ? pevAttacker->pContainingEntity : nullptr;
    const int attacker = eAtk ? IndexOf(eAtk) : 0;
    const int inflictor = (pevInflictor && pevInflictor->pContainingEntity)
                              ? IndexOf(pevInflictor->pContainingEntity)
                              : attacker;

    if (batch.empty()) {
        chain->callNext(pevInflictor, pevAttacker);
        return;
    }

    // Fire the damage events BEFORE callNext: director.js scales boss HP on
    // the first hit by writing ev.entity.health, and that must land before
    // the engine deducts the accumulated damage.
    bool anyCancelled = false;
    bool allBoss = true;
    std::vector<float> preHpAfterScale(batch.size(), 0.0f);
    for (size_t i = 0; i < batch.size(); ++i) {
        PendingBreakableDamage& item = batch[i];
        if (!item.isBoss) allBoss = false;
        edict_t* e = EdictOf(item.entIdx);
        if (!e || e->v.health <= 0.0f) {
            continue;
        }
        float damage = item.totalDamage;
        const auto res = item.isBoss
            ? reze::events::OnBossDamage(
                  item.entIdx, item.inflictor ? item.inflictor : inflictor, attacker, damage, item.bitsDamageType)
            : reze::events::OnEntityBreakableDamage(
                  item.entIdx, item.inflictor ? item.inflictor : inflictor, attacker, damage, item.bitsDamageType);
        if (res == reze::HookResult::Supercede) {
            anyCancelled = true;
        }
        // Re-capture AFTER the event in case JS rescaled the breakable's HP.
        preHpAfterScale[i] = !e->free ? e->v.health : item.preHp;
    }

    if (anyCancelled || allBoss) {
        // Cancel the pending multi-damage application cleanly (gMultiDamage
        // holds a single entity, so this exactly prevents the breakable hit).
        // For all-boss batches this also keeps CBaseEntity::TakeDamage from ever
        // deducting/removing our shootable boss entity: the HP buffer is managed
        // exclusively through OnBossDamage.
        if (g_ReGameFuncs && g_ReGameFuncs->ClearMultiDamage) {
            g_ReGameFuncs->ClearMultiDamage();
        }
        return;
    }

    chain->callNext(pevInflictor, pevAttacker);

    for (size_t i = 0; i < batch.size(); ++i) {
        if (batch[i].isBoss) {
            // callNext may still have deducted damage from a boss entity in a
            // mixed batch: restore the HP buffer and never report a kill.
            if (edict_t* postE = EdictOf(batch[i].entIdx)) {
                if (!postE->free) {
                    postE->v.health = kNativeBossHealthBuffer;
                    postE->v.deadflag = DEAD_NO;
                    postE->v.flags &= ~FL_KILLME;
                }
            }
            continue;
        }
        if (preHpAfterScale[i] <= 0.0f) {
            continue;
        }
        edict_t* postE = EdictOf(batch[i].entIdx);
        if (!postE || postE->v.health <= 0.0f || postE->v.deadflag != DEAD_NO || (postE->v.flags & FL_KILLME) != 0) {
            reze::events::OnEntityBreakableKilled(batch[i].entIdx, attacker);
        }
    }
}

CGrenade* Hook_ThrowHeGrenade(IReGameHook_ThrowHeGrenade* chain, entvars_t* pevOwner, Vector& vecStart,
                              Vector& vecVelocity, float time, int iTeam, unsigned short usEvent) {
    CGrenade* gren = chain->callNext(pevOwner, vecStart, vecVelocity, time, iTeam, usEvent);
    if (gren && gren->pev) {
        const int owner = (pevOwner && pevOwner->pContainingEntity) ? IndexOf(pevOwner->pContainingEntity) : 0;
        float fuse = time;
        const auto res = reze::events::OnGrenadeThrow(owner, IndexOfEnt(gren), reze::GrenadeSlot::HE, fuse);
        if (gpGlobals && fuse >= 0.0f && (res == reze::HookResult::Handled || std::fabs(fuse - time) > 1e-4f)) {
            gren->pev->dmgtime = gpGlobals->time + fuse;
        }
    }
    return gren;
}

CGrenade* Hook_ThrowFlashbang(IReGameHook_ThrowFlashbang* chain, entvars_t* pevOwner, Vector& vecStart,
                              Vector& vecVelocity, float time) {
    CGrenade* gren = chain->callNext(pevOwner, vecStart, vecVelocity, time);
    if (gren && gren->pev) {
        const int owner = (pevOwner && pevOwner->pContainingEntity) ? IndexOf(pevOwner->pContainingEntity) : 0;
        float fuse = time;
        const auto res = reze::events::OnGrenadeThrow(owner, IndexOfEnt(gren), reze::GrenadeSlot::Flash, fuse);
        if (gpGlobals && fuse >= 0.0f && (res == reze::HookResult::Handled || std::fabs(fuse - time) > 1e-4f)) {
            gren->pev->dmgtime = gpGlobals->time + fuse;
        }
    }
    return gren;
}

CGrenade* Hook_ThrowSmokeGrenade(IReGameHook_ThrowSmokeGrenade* chain, entvars_t* pevOwner, Vector& vecStart,
                                 Vector& vecVelocity, float time, unsigned short usEvent) {
    CGrenade* gren = chain->callNext(pevOwner, vecStart, vecVelocity, time, usEvent);
    if (gren && gren->pev) {
        const int owner = (pevOwner && pevOwner->pContainingEntity) ? IndexOf(pevOwner->pContainingEntity) : 0;
        float fuse = time;
        const auto res = reze::events::OnGrenadeThrow(owner, IndexOfEnt(gren), reze::GrenadeSlot::Smoke, fuse);
        if (gpGlobals && fuse >= 0.0f && (res == reze::HookResult::Handled || std::fabs(fuse - time) > 1e-4f)) {
            gren->pev->dmgtime = gpGlobals->time + fuse;
        }
    }
    return gren;
}

void Hook_CGrenade_ExplodeHeGrenade(IReGameHook_CGrenade_ExplodeHeGrenade* chain, CGrenade* pGrenade,
                                    TraceResult* pTrace, int bitsDamageType) {
    if (pGrenade && pGrenade->pev) {
        const int owner = pGrenade->pev->owner ? IndexOf(pGrenade->pev->owner) : 0;
        if (reze::events::OnGrenadeExplode(owner, IndexOfEnt(pGrenade), reze::GrenadeSlot::HE,
                                           ToVec3(pGrenade->pev->origin)) == reze::HookResult::Supercede) {
            if (g_ReGameFuncs && g_ReGameFuncs->UTIL_Remove) g_ReGameFuncs->UTIL_Remove(pGrenade);
            return;
        }
        // ReGameDLL's HE explosion applies RadiusDamage(origin, pev, owner,
        // pev->dmg, 350, CLASS_NONE, DMG_BLAST): snapshot nearby breakables so
        // the explosion reports accurate damage and kill credit.
        const int grenIdx = IndexOfEnt(pGrenade);
        const auto snap = SnapshotBreakablesNear(ToVec3(pGrenade->pev->origin), 350.0f);
        chain->callNext(pGrenade, pTrace, bitsDamageType);
        EmitExplosionBreakableEvents(snap, grenIdx, owner, DMG_BLAST | bitsDamageType);
        return;
    }
    chain->callNext(pGrenade, pTrace, bitsDamageType);
}

void Hook_CGrenade_ExplodeFlashbang(IReGameHook_CGrenade_ExplodeFlashbang* chain, CGrenade* pGrenade,
                                    TraceResult* pTrace, int bitsDamageType) {
    if (pGrenade && pGrenade->pev) {
        const int owner = pGrenade->pev->owner ? IndexOf(pGrenade->pev->owner) : 0;
        if (reze::events::OnGrenadeExplode(owner, IndexOfEnt(pGrenade), reze::GrenadeSlot::Flash,
                                           ToVec3(pGrenade->pev->origin)) == reze::HookResult::Supercede) {
            if (g_ReGameFuncs && g_ReGameFuncs->UTIL_Remove) g_ReGameFuncs->UTIL_Remove(pGrenade);
            return;
        }
    }
    chain->callNext(pGrenade, pTrace, bitsDamageType);
}

void Hook_CGrenade_ExplodeSmokeGrenade(IReGameHook_CGrenade_ExplodeSmokeGrenade* chain, CGrenade* pGrenade) {
    if (pGrenade && pGrenade->pev) {
        const int owner = pGrenade->pev->owner ? IndexOf(pGrenade->pev->owner) : 0;
        if (reze::events::OnGrenadeExplode(owner, IndexOfEnt(pGrenade), reze::GrenadeSlot::Smoke,
                                           ToVec3(pGrenade->pev->origin)) == reze::HookResult::Supercede) {
            if (g_ReGameFuncs && g_ReGameFuncs->UTIL_Remove) g_ReGameFuncs->UTIL_Remove(pGrenade);
            return;
        }
    }
    chain->callNext(pGrenade);
}

} // namespace

// ============================================================================
// Internal Lifecycle Bridge (called by plugin.cpp)
// ============================================================================

namespace reze::internal {

bool InitReGameHooks(void* gameDllSymbol) {
    void* hGameDll = nullptr;
    Dl_info dlInfo{};
    if (gameDllSymbol && dladdr(gameDllSymbol, &dlInfo) != 0 && dlInfo.dli_fname) {
        hGameDll = dlopen(dlInfo.dli_fname, RTLD_NOW | RTLD_NOLOAD);
    }
    if (!hGameDll && gpMetaUtilFuncs && gpMetaUtilFuncs->pfnGetGameInfo) {
        const char* dllPath = GET_GAME_INFO(PLID, GINFO_REALDLL_FULLPATH);
        if (dllPath && dllPath[0]) {
            hGameDll = dlopen(dllPath, RTLD_NOW | RTLD_NOLOAD);
        }
    }
    if (!hGameDll) {
        reze::engine::LogError("[ReZE Native] Failed to locate cs.so handle for ReGameDLL API.");
        return false;
    }

    auto factory = reinterpret_cast<CreateInterfaceFn>(dlsym(hGameDll, CREATEINTERFACE_PROCNAME));
    if (!factory) {
        reze::engine::LogError("[ReZE Native] CreateInterface symbol not found in cs.so.");
        return false;
    }

    int retCode = 0;
    g_ReGameApi = reinterpret_cast<IReGameApi*>(factory(VRE_GAMEDLL_API_VERSION, &retCode));
    if (!g_ReGameApi) {
        reze::engine::LogError("[ReZE Native] ReGameDLL API interface not available.");
        return false;
    }

    const int major = g_ReGameApi->GetMajorVersion();
    const int minor = g_ReGameApi->GetMinorVersion();
    if (major != REGAMEDLL_API_VERSION_MAJOR || minor < REGAMEDLL_API_VERSION_MINOR) {
        char buf[192];
        std::snprintf(buf, sizeof(buf),
                      "[ReZE Native] ReGameDLL API mismatch: need %d.%d+, got %d.%d.",
                      REGAMEDLL_API_VERSION_MAJOR, REGAMEDLL_API_VERSION_MINOR, major, minor);
        reze::engine::LogError(buf);
        g_ReGameApi = nullptr;
        return false;
    }

    g_ReGameFuncs = g_ReGameApi->GetFuncs();
    g_ReGameHookchains = g_ReGameApi->GetHookchains();

    if (g_ReGameHookchains) {
        g_ReGameHookchains->CSGameRules_RestartRound()->registerHook(&Hook_CSGameRules_RestartRound);
        g_ReGameHookchains->CSGameRules_CheckWinConditions()->registerHook(&Hook_CSGameRules_CheckWinConditions);
        g_ReGameHookchains->CSGameRules_FPlayerCanRespawn()->registerHook(&Hook_CSGameRules_FPlayerCanRespawn);
        g_ReGameHookchains->RoundEnd()->registerHook(&Hook_RoundEnd);
        g_ReGameHookchains->CBasePlayer_Spawn()->registerHook(&Hook_CBasePlayer_Spawn);
        g_ReGameHookchains->CBasePlayer_Killed()->registerHook(&Hook_CBasePlayer_Killed);
        g_ReGameHookchains->CBasePlayer_TraceAttack()->registerHook(&Hook_CBasePlayer_TraceAttack);
        g_ReGameHookchains->CBasePlayer_TakeDamage()->registerHook(&Hook_CBasePlayer_TakeDamage);
        g_ReGameHookchains->CBasePlayer_TakeDamageImpulse()->registerHook(&Hook_CBasePlayer_TakeDamageImpulse);
        g_ReGameHookchains->CBasePlayer_ResetMaxSpeed()->registerHook(&Hook_CBasePlayer_ResetMaxSpeed);
        g_ReGameHookchains->ShowVGUIMenu()->registerHook(&Hook_ShowVGUIMenu);
        g_ReGameHookchains->HandleMenu_ChooseTeam()->registerHook(&Hook_HandleMenu_ChooseTeam);
        g_ReGameHookchains->CBasePlayer_HasRestrictItem()->registerHook(&Hook_CBasePlayer_HasRestrictItem);
        g_ReGameHookchains->CSGameRules_CanHavePlayerItem()->registerHook(&Hook_CSGameRules_CanHavePlayerItem);
        g_ReGameHookchains->CBasePlayer_Blind()->registerHook(&Hook_CBasePlayer_Blind);
        g_ReGameHookchains->PM_Jump()->registerHook(&Hook_PM_Jump);
        g_ReGameHookchains->CBasePlayerWeapon_DefaultDeploy()->registerHook(&Hook_CBasePlayerWeapon_DefaultDeploy);
        g_ReGameHookchains->CBasePlayerWeapon_DefaultReload()->registerHook(&Hook_CBasePlayerWeapon_DefaultReload);
        g_ReGameHookchains->CBasePlayerWeapon_DefaultShotgunReload()->registerHook(&Hook_CBasePlayerWeapon_DefaultShotgunReload);
        g_ReGameHookchains->ClearMultiDamage()->registerHook(&Hook_ClearMultiDamage);
        g_ReGameHookchains->AddMultiDamage()->registerHook(&Hook_AddMultiDamage);
        g_ReGameHookchains->ApplyMultiDamage()->registerHook(&Hook_ApplyMultiDamage);
        g_ReGameHookchains->ThrowHeGrenade()->registerHook(&Hook_ThrowHeGrenade);
        g_ReGameHookchains->ThrowFlashbang()->registerHook(&Hook_ThrowFlashbang);
        g_ReGameHookchains->ThrowSmokeGrenade()->registerHook(&Hook_ThrowSmokeGrenade);
        g_ReGameHookchains->CGrenade_ExplodeHeGrenade()->registerHook(&Hook_CGrenade_ExplodeHeGrenade);
        g_ReGameHookchains->CGrenade_ExplodeFlashbang()->registerHook(&Hook_CGrenade_ExplodeFlashbang);
        g_ReGameHookchains->CGrenade_ExplodeSmokeGrenade()->registerHook(&Hook_CGrenade_ExplodeSmokeGrenade);
        g_ReGameHooksRegistered = true;
    }

    char buf[160];
    std::snprintf(buf, sizeof(buf), "[ReZE Native] Acquired ReGameDLL API v%d.%d (28 hookchains active).", major, minor);
    reze::engine::LogInfo(buf);
    return true;
}

void UninstallEntityUseHooks() {
    for (auto& kv : g_HookedUseVtables) {
        void** vt = kv.first;
        void* orig = kv.second;
        if (vt && orig && g_UseVtableSlot > 0) {
            const long pageSize = sysconf(_SC_PAGESIZE);
            if (pageSize > 0) {
                const uintptr_t pageMask = ~static_cast<uintptr_t>(pageSize - 1);
                void** slotAddr = &vt[g_UseVtableSlot];
                const uintptr_t addr = reinterpret_cast<uintptr_t>(slotAddr);
                const uintptr_t pageStart = addr & pageMask;
                size_t len = static_cast<size_t>(pageSize);
                if ((addr + sizeof(void*)) > (pageStart + static_cast<uintptr_t>(pageSize))) {
                    len = static_cast<size_t>(pageSize) * 2; // slot straddles a page boundary
                }
                (void)mprotect(reinterpret_cast<void*>(pageStart), len, PROT_READ | PROT_WRITE);
                vt[g_UseVtableSlot] = orig;
                // Restore the page's original protection immediately — never leave
                // the ReGameDLL vtable page writable.
                RestorePageProtections(pageStart, len);
            } else {
                vt[g_UseVtableSlot] = orig;
            }
        }
    }
    g_HookedUseVtables.clear();
}

bool IsUseVtableHooked(edict_t* ent) {
    if (!ent || ent->free || !ent->pvPrivateData) return false;
    void** vt = *reinterpret_cast<void***>(ent->pvPrivateData);
    return vt && g_HookedUseVtables.find(vt) != g_HookedUseVtables.end();
}

void InstallEntityUseHooks() {
    if (!gpGlobals) return;
    if (g_UseVtableSlot == 0) {
        g_UseVtableSlot = ResolveUseVtableSlot();
    }
    const size_t slot = g_UseVtableSlot;

    // Interactive / map-trigger classes whose Use must reach JS `entity_use`.
    static const char* kUseClasses[] = {
        "func_button", "func_rot_button", "momentary_rot_button", "button_target",
        "game_text", "multi_manager", "trigger_relay", "trigger_once",
        "trigger_multiple", "trigger_changetarget",
    };

    const long pageSize = sysconf(_SC_PAGESIZE);
    if (pageSize <= 0) return;
    const uintptr_t pageMask = ~static_cast<uintptr_t>(pageSize - 1);
    void* hookPtr = FnToVoid(&Hook_CBaseEntity_Use);

    int hooked = 0;
    const int last = gpGlobals->maxEntities;
    for (int i = 1; i < last; ++i) {
        edict_t* e = g_engfuncs.pfnPEntityOfEntIndex ? g_engfuncs.pfnPEntityOfEntIndex(i) : nullptr;
        if (!e || e->free || !e->pvPrivateData || e->v.classname.IsNull()) continue;
        const char* cls = STRING(e->v.classname);
        if (!cls) continue;
        bool match = false;
        for (const char* k : kUseClasses) {
            if (std::strcmp(cls, k) == 0) {
                match = true;
                break;
            }
        }
        if (!match) continue;

        void** vt = *reinterpret_cast<void***>(e->pvPrivateData);
        if (!vt) continue;
        if (g_HookedUseVtables.find(vt) != g_HookedUseVtables.end()) continue; // already patched

        void* orig = vt[slot];
        if (orig == hookPtr) continue; // safety: never store the hook as "original"

        // Page-align &vt[slot] and make the vtable page writable (covers a
        // slot straddling a page boundary by spanning two pages).
        void** slotAddr = &vt[slot];
        const uintptr_t addr = reinterpret_cast<uintptr_t>(slotAddr);
        const uintptr_t pageStart = addr & pageMask;
        size_t len = static_cast<size_t>(pageSize);
        if ((addr + sizeof(void*)) > (pageStart + static_cast<uintptr_t>(pageSize))) {
            len = static_cast<size_t>(pageSize) * 2;
        }
        if (mprotect(reinterpret_cast<void*>(pageStart), len, PROT_READ | PROT_WRITE) != 0) {
            continue;
        }
        g_HookedUseVtables[vt] = orig;
        vt[slot] = hookPtr;
        // Restore the page's original protection immediately after the write.
        RestorePageProtections(pageStart, len);
        ++hooked;
    }

    if (hooked > 0) {
        char buf[192];
        std::snprintf(buf, sizeof(buf),
                      "[ReZE Native] Hooked CBaseEntity::Use vtable slot %zu on %d new vtable(s) (%zu total).",
                      slot, hooked, g_HookedUseVtables.size());
        reze::engine::LogInfo(buf);
    }
}

void ShutdownReGameHooks() {
    UninstallEntityUseHooks();

    if (g_ReGameHooksRegistered && g_ReGameHookchains) {
        g_ReGameHookchains->CSGameRules_RestartRound()->unregisterHook(&Hook_CSGameRules_RestartRound);
        g_ReGameHookchains->CSGameRules_CheckWinConditions()->unregisterHook(&Hook_CSGameRules_CheckWinConditions);
        g_ReGameHookchains->CSGameRules_FPlayerCanRespawn()->unregisterHook(&Hook_CSGameRules_FPlayerCanRespawn);
        g_ReGameHookchains->RoundEnd()->unregisterHook(&Hook_RoundEnd);
        g_ReGameHookchains->CBasePlayer_Spawn()->unregisterHook(&Hook_CBasePlayer_Spawn);
        g_ReGameHookchains->CBasePlayer_Killed()->unregisterHook(&Hook_CBasePlayer_Killed);
        g_ReGameHookchains->CBasePlayer_TraceAttack()->unregisterHook(&Hook_CBasePlayer_TraceAttack);
        g_ReGameHookchains->CBasePlayer_TakeDamage()->unregisterHook(&Hook_CBasePlayer_TakeDamage);
        g_ReGameHookchains->CBasePlayer_TakeDamageImpulse()->unregisterHook(&Hook_CBasePlayer_TakeDamageImpulse);
        g_ReGameHookchains->CBasePlayer_ResetMaxSpeed()->unregisterHook(&Hook_CBasePlayer_ResetMaxSpeed);
        g_ReGameHookchains->ShowVGUIMenu()->unregisterHook(&Hook_ShowVGUIMenu);
        g_ReGameHookchains->HandleMenu_ChooseTeam()->unregisterHook(&Hook_HandleMenu_ChooseTeam);
        g_ReGameHookchains->CBasePlayer_HasRestrictItem()->unregisterHook(&Hook_CBasePlayer_HasRestrictItem);
        g_ReGameHookchains->CSGameRules_CanHavePlayerItem()->unregisterHook(&Hook_CSGameRules_CanHavePlayerItem);
        g_ReGameHookchains->CBasePlayer_Blind()->unregisterHook(&Hook_CBasePlayer_Blind);
        g_ReGameHookchains->PM_Jump()->unregisterHook(&Hook_PM_Jump);
        g_ReGameHookchains->CBasePlayerWeapon_DefaultDeploy()->unregisterHook(&Hook_CBasePlayerWeapon_DefaultDeploy);
        g_ReGameHookchains->CBasePlayerWeapon_DefaultReload()->unregisterHook(&Hook_CBasePlayerWeapon_DefaultReload);
        g_ReGameHookchains->CBasePlayerWeapon_DefaultShotgunReload()->unregisterHook(&Hook_CBasePlayerWeapon_DefaultShotgunReload);
        g_ReGameHookchains->ClearMultiDamage()->unregisterHook(&Hook_ClearMultiDamage);
        g_ReGameHookchains->AddMultiDamage()->unregisterHook(&Hook_AddMultiDamage);
        g_ReGameHookchains->ApplyMultiDamage()->unregisterHook(&Hook_ApplyMultiDamage);
        g_ReGameHookchains->ThrowHeGrenade()->unregisterHook(&Hook_ThrowHeGrenade);
        g_ReGameHookchains->ThrowFlashbang()->unregisterHook(&Hook_ThrowFlashbang);
        g_ReGameHookchains->ThrowSmokeGrenade()->unregisterHook(&Hook_ThrowSmokeGrenade);
        g_ReGameHookchains->CGrenade_ExplodeHeGrenade()->unregisterHook(&Hook_CGrenade_ExplodeHeGrenade);
        g_ReGameHookchains->CGrenade_ExplodeFlashbang()->unregisterHook(&Hook_CGrenade_ExplodeFlashbang);
        g_ReGameHookchains->CGrenade_ExplodeSmokeGrenade()->unregisterHook(&Hook_CGrenade_ExplodeSmokeGrenade);
        g_ReGameHooksRegistered = false;
    }

    g_ReGameApi = nullptr;
    g_ReGameFuncs = nullptr;
    g_ReGameHookchains = nullptr;
}

void GetReGameApiVersion(int& major, int& minor) {
    if (g_ReGameApi) {
        major = g_ReGameApi->GetMajorVersion();
        minor = g_ReGameApi->GetMinorVersion();
    } else {
        major = 0;
        minor = 0;
    }
}

void OnBridgeMapStart() {
    RefreshUserMsgIds();
    reze::boss_motor::ClearAll();
    g_InternedModelStrings.clear(); // GoldSrc resets the engine string pool on map change
    g_PendingBreakables.clear();
    g_NativeBossEnts.clear();
    g_AirJumpsUsed.fill(0);
    g_PlayerIsBot.fill(false);
    g_BridgeServerActive = true;
    g_PrecachedModels.clear();
    for (int id = 1; id <= reze::kMaxPlayers; ++id) {
        CloseMenuSlotSilent(id);
    }
    // All map entities exist now: patch the CBaseEntity::Use vtable slots of
    // interactive/map-trigger classes so +USE / FireTargets reach JS.
    InstallEntityUseHooks();
}

void OnBridgeMapEnd() {
    reze::boss_motor::ClearAll();
    g_InternedModelStrings.clear(); // engine string pool is invalid past this point
    g_PendingBreakables.clear();
    g_NativeBossEnts.clear();
    g_AirJumpsUsed.fill(0);
    g_PlayerIsBot.fill(false);
    g_BridgeServerActive = false;
    g_PrecachedModels.clear();
    for (int id = 1; id <= reze::kMaxPlayers; ++id) {
        CloseMenuSlotSilent(id);
    }
    reze::engine::ResetLightStyle();
}

void OnBridgePlayerPutInServer(int id) {
    if (id >= 1 && id <= reze::kMaxPlayers) {
        g_AirJumpsUsed[id] = 0;
        g_PlayerIsBot[id] = false;
        (void)reze::engine::IsPlayerBot(id);
    }
}

void OnBridgePlayerDisconnect(int id) {
    if (id >= 1 && id <= reze::kMaxPlayers) {
        g_AirJumpsUsed[id] = 0;
        g_PlayerIsBot[id] = false;
        CloseMenuSlotSilent(id);
    }
}

void OnBridgeTick10Hz(double gameTime) {
    const int maxClients = MaxClientsSafe();
    for (int id = 1; id <= maxClients; ++id) {
        if (g_PlayerMenus[id].active && g_PlayerMenus[id].expireTime > 0.0 && gameTime >= g_PlayerMenus[id].expireTime) {
            CloseMenuSlotSilent(id);
        }
        if (g_AirJumpsUsed[id] > 0) {
            edict_t* e = EdictOf(id);
            if (e && (e->v.flags & FL_ONGROUND)) {
                g_AirJumpsUsed[id] = 0;
            }
        }
    }
}

bool HandlePlayerMenuChoice(int id, int slot) {
    if (id < 1 || id > reze::kMaxPlayers) return false;
    auto& m = g_PlayerMenus[id];
    if (!m.active) return false;

    const size_t total = m.spec.items.size();
    const size_t perPage = 7;
    const size_t totalPages = (total == 0) ? 1 : ((total + perPage - 1) / perPage);

    if (slot == 10 || slot == 0) {
        const int menuId = m.menuId;
        m.active = false;
        m.menuId = 0;
        m.spec.items.clear();
        reze::events::OnMenuResponse(id, menuId, -1, "");
        return true;
    }
    if (slot == 8 && m.page > 0) {
        --m.page;
        SendMenuPage(id, m);
        return true;
    }
    if (slot == 9 && static_cast<size_t>(m.page + 1) < totalPages) {
        ++m.page;
        SendMenuPage(id, m);
        return true;
    }
    if (slot >= 1 && slot <= 7) {
        const size_t idx = static_cast<size_t>(m.page) * perPage + static_cast<size_t>(slot - 1);
        if (idx < total && m.spec.items[idx].enabled) {
            const int menuId = m.menuId;
            const std::string itemId = m.spec.items[idx].id;
            m.active = false;
            m.menuId = 0;
            m.spec.items.clear();
            reze::events::OnMenuResponse(id, menuId, static_cast<int>(idx), itemId.c_str());
            return true;
        }
    }
    return false;
}

} // namespace reze::internal

// ============================================================================
// Script -> Engine Primitives (`reze::engine::*`)
// ============================================================================

namespace reze::engine {

// --- Server, Time, Cvars & Diagnostics ---

std::string GetMapName() {
    if (!gpGlobals || gpGlobals->mapname.IsNull()) return "";
    const char* s = STRING(gpGlobals->mapname);
    return s ? std::string(s) : std::string();
}

double GetGameTime() {
    return gpGlobals ? static_cast<double>(gpGlobals->time) : 0.0;
}

double GetRealTime() {
    return reze::internal::RehldsGetRealTime();
}

int GetMaxPlayers() {
    return MaxClientsSafe();
}

bool IsGameStarted() {
    auto* gr = GetGameRulesSafe();
    return gr ? gr->IsGameStarted() : false;
}

bool IsFreezePeriod() {
    auto* gr = GetGameRulesSafe();
    return gr ? (gr->m_bFreezePeriod != FALSE) : false;
}

float GetRoundElapsed() {
    auto* gr = GetGameRulesSafe();
    if (!gr || !gpGlobals) return 0.0f;
    const float elapsed = gpGlobals->time - gr->m_fRoundStartTime;
    return (elapsed > 0.0f) ? elapsed : 0.0f;
}

void GetApiVersions(int& rehldsMajor, int& rehldsMinor, int& regameMajor, int& regameMinor) {
    reze::internal::GetRehldsApiVersion(rehldsMajor, rehldsMinor);
    reze::internal::GetReGameApiVersion(regameMajor, regameMinor);
}

void ServerPrint(const char* msg) {
    if (msg && g_engfuncs.pfnServerPrint) {
        g_engfuncs.pfnServerPrint(msg);
    }
}

void ServerCommand(const char* cmd) {
    if (cmd && g_engfuncs.pfnServerCommand) {
        g_engfuncs.pfnServerCommand(cmd);
    }
}

void ChangeLevel(const char* map, const char* landmark) {
    if (!map || !map[0] || !g_engfuncs.pfnChangeLevel) return;
    g_engfuncs.pfnChangeLevel(map, (landmark && landmark[0]) ? landmark : nullptr);
}

void LogInfo(const char* msg) {
    if (!msg) return;
    if (gpMetaUtilFuncs && gpMetaUtilFuncs->pfnLogMessage) {
        LOG_MESSAGE(PLID, "%s", msg);
    } else if (g_engfuncs.pfnServerPrint) {
        g_engfuncs.pfnServerPrint(msg);
        g_engfuncs.pfnServerPrint("\n");
    }
}

void LogError(const char* msg) {
    if (!msg) return;
    if (gpMetaUtilFuncs && gpMetaUtilFuncs->pfnLogError) {
        LOG_ERROR(PLID, "%s", msg);
    } else if (g_engfuncs.pfnServerPrint) {
        g_engfuncs.pfnServerPrint(msg);
        g_engfuncs.pfnServerPrint("\n");
    }
}

float GetCvarFloat(const char* name) {
    if (!name || !g_engfuncs.pfnCVarGetFloat) return 0.0f;
    return g_engfuncs.pfnCVarGetFloat(name);
}

std::string GetCvarString(const char* name) {
    if (!name || !g_engfuncs.pfnCVarGetString) return "";
    const char* s = g_engfuncs.pfnCVarGetString(name);
    return s ? std::string(s) : std::string();
}

void SetCvarFloat(const char* name, float value) {
    if (name && g_engfuncs.pfnCVarSetFloat) {
        g_engfuncs.pfnCVarSetFloat(name, value);
    }
}

void SetCvarString(const char* name, const char* value) {
    if (name && value && g_engfuncs.pfnCVarSetString) {
        g_engfuncs.pfnCVarSetString(name, value);
    }
}

bool EndRound(WinStatus status, int scenarioEvent, float delay, const char* message, const char* sound) {
    auto* gr = GetGameRulesSafe();
    if (!gr) return false;

    float effectiveDelay = delay;
    if (reze::events::OnRoundEnd(status, scenarioEvent, effectiveDelay) == reze::HookResult::Supercede) {
        return false;
    }
    if (message && message[0]) {
        SendCenterText(0, message);
    }
    if (sound && sound[0]) {
        SendAudio(0, sound, 100);
    }
    {
        ScopedFlag guard(g_inScriptEndRound);
        gr->TerminateRound(effectiveDelay, static_cast<int>(status));
    }
    reze::vm::RunIdleGC();
    return true;
}

// --- Player Queries & Mutators ---

bool IsPlayerValid(int id) {
    return id >= 1 && id <= MaxClientsSafe();
}

bool IsPlayerConnected(int id) {
    if (!IsPlayerValid(id)) return false;
    edict_t* e = EdictOf(id);
    if (!e || !e->pvPrivateData) return false;
    if (e->v.netname.IsNull()) return false;
    const char* name = STRING(e->v.netname);
    return name && name[0] != '\0';
}

bool IsPlayerAlive(int id) {
    if (!IsPlayerConnected(id)) return false;
    edict_t* e = EdictOf(id);
    return e && e->v.deadflag == DEAD_NO && e->v.health > 0.0f;
}

bool IsPlayerBot(int id) {
    if (!IsPlayerValid(id)) return false;
    edict_t* e = EdictOf(id);
    if (!e) return false;
    if ((e->v.flags & FL_FAKECLIENT) != 0) {
        g_PlayerIsBot[id] = true;
        return true;
    }
    if (g_PlayerIsBot[id] || reze::bots::IsManaged(id)) {
        g_PlayerIsBot[id] = true;
        return true;
    }
    if (g_engfuncs.pfnGetPlayerAuthId) {
        const char* auth = g_engfuncs.pfnGetPlayerAuthId(e);
        if (auth && std::strcmp(auth, "BOT") == 0) {
            g_PlayerIsBot[id] = true;
            return true;
        }
    }
    return false;
}

bool IsPlayerHltv(int id) {
    edict_t* e = IsPlayerValid(id) ? EdictOf(id) : nullptr;
    return e && ((e->v.flags & FL_PROXY) != 0);
}

std::string GetPlayerName(int id) {
    edict_t* e = IsPlayerValid(id) ? EdictOf(id) : nullptr;
    if (!e || e->v.netname.IsNull()) return "";
    const char* s = STRING(e->v.netname);
    return s ? std::string(s) : std::string();
}

std::string GetPlayerAuthId(int id) {
    edict_t* e = IsPlayerValid(id) ? EdictOf(id) : nullptr;
    if (!e || !g_engfuncs.pfnGetPlayerAuthId) return "";
    const char* s = g_engfuncs.pfnGetPlayerAuthId(e);
    return s ? std::string(s) : std::string();
}

std::string GetPlayerIp(int id) {
    if (!IsPlayerValid(id)) return "";
    return reze::internal::RehldsGetPlayerIp(id);
}

int GetPlayerUserId(int id) {
    edict_t* e = IsPlayerValid(id) ? EdictOf(id) : nullptr;
    if (!e || !g_engfuncs.pfnGetPlayerUserId) return 0;
    return g_engfuncs.pfnGetPlayerUserId(e);
}

std::string GetPlayerInfoKey(int id, const char* key) {
    if (!key || !key[0] || !IsPlayerValid(id)) return "";
    edict_t* e = EdictOf(id);
    if (!e || !g_engfuncs.pfnGetInfoKeyBuffer || !g_engfuncs.pfnInfoKeyValue) return "";
    char* info = g_engfuncs.pfnGetInfoKeyBuffer(e);
    if (!info) return "";
    const char* val = g_engfuncs.pfnInfoKeyValue(info, const_cast<char*>(key));
    return val ? std::string(val) : std::string();
}

CsTeam GetPlayerTeam(int id) {
    CBasePlayer* pl = GetBasePlayerSafe(id);
    if (!pl) return CsTeam::Unassigned;
    return static_cast<CsTeam>(pl->m_iTeam);
}

bool SetPlayerTeam(int id, CsTeam team, bool sendTeamInfo, bool checkWinConditions) {
    CBasePlayer* pl = GetBasePlayerSafe(id);
    if (!pl) return false;
    pl->m_iTeam = static_cast<TeamName>(team);
    if (sendTeamInfo) {
        if (!g_MsgIds.teamInfo) g_MsgIds.teamInfo = ResolveUserMsg("TeamInfo");
        if (g_MsgIds.teamInfo) {
            const char* teamStr = "UNASSIGNED";
            switch (team) {
                case CsTeam::Terrorist: teamStr = "TERRORIST"; break;
                case CsTeam::CT:        teamStr = "CT"; break;
                case CsTeam::Spectator: teamStr = "SPECTATOR"; break;
                default:                teamStr = "UNASSIGNED"; break;
            }
            if (BeginMsgToTarget(0, g_MsgIds.teamInfo, true)) {
                g_engfuncs.pfnWriteByte(id);
                g_engfuncs.pfnWriteString(teamStr);
                g_engfuncs.pfnMessageEnd();
            }
        }
    }
    if (checkWinConditions) {
        if (auto* gr = GetGameRulesSafe()) {
            gr->CheckWinConditions();
        }
    }
    return true;
}

bool RespawnPlayer(int id) {
    CBasePlayer* pl = GetBasePlayerSafe(id);
    if (!pl) return false;
    pl->RoundRespawn();
    return true;
}

bool IsPlayerJoined(int id) {
    CBasePlayer* pl = GetBasePlayerSafe(id);
    return pl && pl->m_iJoiningState == JOINED;
}

bool ForceJoinPlayerTeam(int id, CsTeam team, bool respawnIfAllowed) {
    CBasePlayer* pl = GetBasePlayerSafe(id);
    if (!pl) return false;
    pl->m_iJoiningState = JOINED;
    pl->m_iMenu = Menu_OFF;
    pl->m_bTeamChanged = false;
    if (team == CsTeam::CT && pl->m_iModelName == MODEL_UNASSIGNED) {
        pl->m_iModelName = MODEL_URBAN;
    } else if (team == CsTeam::Terrorist && pl->m_iModelName == MODEL_UNASSIGNED) {
        pl->m_iModelName = MODEL_TERROR;
    }
    SetPlayerTeam(id, team, true, false);
    if (respawnIfAllowed && (team == CsTeam::CT || team == CsTeam::Terrorist) &&
        !IsPlayerAlive(id)) {
        pl->RoundRespawn();
    }
    return true;
}

bool KillPlayer(int id, bool silent) {
    CBasePlayer* pl = GetBasePlayerSafe(id);
    if (!pl || !pl->pev || !IsPlayerAlive(id)) return false;
    const float prevFrags = pl->pev->frags;
    const int prevDeaths = pl->m_iDeaths;
    pl->Killed(pl->pev, GIB_NEVER);
    if (silent) {
        pl->pev->frags = prevFrags;
        pl->m_iDeaths = prevDeaths;
    }
    return true;
}

float GetPlayerHealth(int id) {
    edict_t* e = IsPlayerValid(id) ? EdictOf(id) : nullptr;
    return e ? e->v.health : 0.0f;
}

void SetPlayerHealth(int id, float hp) {
    if (edict_t* e = IsPlayerValid(id) ? EdictOf(id) : nullptr) {
        e->v.health = hp;
    }
}

float GetPlayerMaxHealth(int id) {
    edict_t* e = IsPlayerValid(id) ? EdictOf(id) : nullptr;
    return e ? e->v.max_health : 0.0f;
}

void SetPlayerMaxHealth(int id, float maxHp) {
    if (edict_t* e = IsPlayerValid(id) ? EdictOf(id) : nullptr) {
        e->v.max_health = maxHp;
    }
}

int GetPlayerArmor(int id, ArmorType* outType) {
    CBasePlayer* pl = GetBasePlayerSafe(id);
    if (!pl || !pl->pev) {
        if (outType) *outType = ArmorType::None;
        return 0;
    }
    if (outType) *outType = static_cast<ArmorType>(pl->m_iKevlar);
    return static_cast<int>(pl->pev->armorvalue);
}

void SetPlayerArmor(int id, int armor, ArmorType type) {
    CBasePlayer* pl = GetBasePlayerSafe(id);
    if (!pl || !pl->pev) return;
    pl->pev->armorvalue = static_cast<float>(std::max(0, armor));
    pl->m_iKevlar = static_cast<::ArmorType>(type);
    if (!g_MsgIds.armorType) g_MsgIds.armorType = ResolveUserMsg("ArmorType");
    if (BeginMsgToTarget(id, g_MsgIds.armorType, true)) {
        g_engfuncs.pfnWriteByte(type == ArmorType::VestHelm ? 1 : 0);
        g_engfuncs.pfnMessageEnd();
    }
}

float GetPlayerFrags(int id) {
    edict_t* e = IsPlayerValid(id) ? EdictOf(id) : nullptr;
    return e ? e->v.frags : 0.0f;
}

void SetPlayerFrags(int id, float frags) {
    if (edict_t* e = IsPlayerValid(id) ? EdictOf(id) : nullptr) {
        e->v.frags = frags;
    }
}

int GetPlayerDeaths(int id) {
    CBasePlayer* pl = GetBasePlayerSafe(id);
    return pl ? pl->m_iDeaths : 0;
}

void SetPlayerDeaths(int id, int deaths) {
    if (CBasePlayer* pl = GetBasePlayerSafe(id)) {
        pl->m_iDeaths = deaths;
    }
}

int GetPlayerAccount(int id) {
    CBasePlayer* pl = GetBasePlayerSafe(id);
    return pl ? pl->m_iAccount : 0;
}

void SetPlayerAccount(int id, int amount, bool trackChange) {
    CBasePlayer* pl = GetBasePlayerSafe(id);
    if (!pl) return;
    if (auto* cs = pl->CSPlayer()) {
        cs->AddAccount(amount - pl->m_iAccount, RT_NONE, trackChange);
    } else {
        pl->m_iAccount = amount;
    }
}

Vec3 GetPlayerOrigin(int id) {
    edict_t* e = IsPlayerValid(id) ? EdictOf(id) : nullptr;
    return e ? ToVec3(e->v.origin) : Vec3{};
}

void SetPlayerOrigin(int id, const Vec3& origin) {
    if (edict_t* e = IsPlayerValid(id) ? EdictOf(id) : nullptr) {
        e->v.origin = FromVec3(origin);
        if (g_engfuncs.pfnSetOrigin) {
            float pos[3] = {origin.x, origin.y, origin.z};
            g_engfuncs.pfnSetOrigin(e, pos);
        }
    }
}

Vec3 GetPlayerVelocity(int id) {
    edict_t* e = IsPlayerValid(id) ? EdictOf(id) : nullptr;
    return e ? ToVec3(e->v.velocity) : Vec3{};
}

void SetPlayerVelocity(int id, const Vec3& velocity) {
    if (edict_t* e = IsPlayerValid(id) ? EdictOf(id) : nullptr) {
        e->v.velocity = FromVec3(velocity);
    }
}

Vec3 GetPlayerViewAngles(int id) {
    edict_t* e = IsPlayerValid(id) ? EdictOf(id) : nullptr;
    return e ? ToVec3(e->v.v_angle) : Vec3{};
}

void SetPlayerViewAngles(int id, const Vec3& angles) {
    if (edict_t* e = IsPlayerValid(id) ? EdictOf(id) : nullptr) {
        e->v.angles = FromVec3(angles);
        e->v.v_angle = FromVec3(angles);
        e->v.fixangle = 1;
    }
}

Vec3 GetPlayerViewOfs(int id) {
    edict_t* e = IsPlayerValid(id) ? EdictOf(id) : nullptr;
    return e ? ToVec3(e->v.view_ofs) : Vec3{};
}

int GetPlayerFlags(int id) {
    edict_t* e = IsPlayerValid(id) ? EdictOf(id) : nullptr;
    return e ? e->v.flags : 0;
}

int GetPlayerMoveType(int id) {
    edict_t* e = IsPlayerValid(id) ? EdictOf(id) : nullptr;
    return e ? e->v.movetype : 0;
}

void SetPlayerFlags(int id, int flags) {
    if (edict_t* e = IsPlayerValid(id) ? EdictOf(id) : nullptr) {
        e->v.flags = flags;
    }
}

int GetPlayerButtons(int id) {
    edict_t* e = IsPlayerValid(id) ? EdictOf(id) : nullptr;
    return e ? e->v.button : 0;
}

int GetPlayerOldButtons(int id) {
    edict_t* e = IsPlayerValid(id) ? EdictOf(id) : nullptr;
    return e ? e->v.oldbuttons : 0;
}

float GetPlayerMaxSpeed(int id) {
    edict_t* e = IsPlayerValid(id) ? EdictOf(id) : nullptr;
    return e ? e->v.maxspeed : 0.0f;
}

void SetPlayerMaxSpeed(int id, float maxSpeed) {
    if (edict_t* e = IsPlayerValid(id) ? EdictOf(id) : nullptr) {
        e->v.maxspeed = maxSpeed;
    }
}

void ResetPlayerMaxSpeed(int id) {
    if (CBasePlayer* pl = GetBasePlayerSafe(id)) {
        pl->ResetMaxSpeed();
    }
}

float GetPlayerGravity(int id) {
    edict_t* e = IsPlayerValid(id) ? EdictOf(id) : nullptr;
    return e ? e->v.gravity : 1.0f;
}

void SetPlayerGravity(int id, float gravity) {
    if (edict_t* e = IsPlayerValid(id) ? EdictOf(id) : nullptr) {
        e->v.gravity = gravity;
    }
}

float GetPlayerNextAttack(int id) {
    CBasePlayer* pl = GetBasePlayerSafe(id);
    return pl ? pl->m_flNextAttack : 0.0f;
}

void SetPlayerNextAttack(int id, float time) {
    if (CBasePlayer* pl = GetBasePlayerSafe(id)) {
        pl->m_flNextAttack = time;
    }
}

void SetPlayerFixangle(int id, int fixangle) {
    if (edict_t* e = IsPlayerValid(id) ? EdictOf(id) : nullptr) {
        e->v.fixangle = static_cast<float>(fixangle);
    }
}

int GetPlayerFov(int id) {
    CBasePlayer* pl = GetBasePlayerSafe(id);
    return pl ? pl->m_iFOV : 90;
}

void SetPlayerFov(int id, int fov) {
    if (CBasePlayer* pl = GetBasePlayerSafe(id)) {
        pl->m_iFOV = fov;
        if (pl->pev) pl->pev->fov = static_cast<float>(fov);
    }
}

void SetPlayerRendering(int id, int renderFx, ColorRgb color, int renderMode, int renderAmt) {
    if (edict_t* e = IsPlayerValid(id) ? EdictOf(id) : nullptr) {
        e->v.renderfx = renderFx;
        e->v.rendercolor = Vector(color.r, color.g, color.b);
        e->v.rendermode = renderMode;
        e->v.renderamt = static_cast<float>(renderAmt);
    }
}

void SetPlayerNightVision(int id, bool hasNvg, bool enabled) {
    if (CBasePlayer* pl = GetBasePlayerSafe(id)) {
        pl->m_bHasNightVision = hasNvg;
        pl->m_bNightVisionOn = enabled;
    }
}

int GetPlayerActiveWeaponId(int id) {
    CBasePlayer* pl = GetBasePlayerSafe(id);
    if (!pl || !pl->m_pActiveItem) return 0;
    return pl->m_pActiveItem->m_iId;
}

int GetPlayerActiveWeaponEnt(int id) {
    CBasePlayer* pl = GetBasePlayerSafe(id);
    if (!pl || !pl->m_pActiveItem) return kInvalidEntity;
    return IndexOfEnt(pl->m_pActiveItem);
}

void ClientCommand(int id, const char* cmd) {
    if (!cmd || !g_engfuncs.pfnClientCommand) return;
    edict_t* e = IsPlayerValid(id) ? EdictOf(id) : nullptr;
    if (e) {
        g_engfuncs.pfnClientCommand(e, "%s\n", cmd);
    }
}

void ExecuteRadiusDamage(const Vec3& origin, int inflictor, int attacker, float damage, float radius, int damageBits) {
    if (!g_ReGameFuncs || !g_ReGameFuncs->RadiusDamage) return;
    edict_t* eInf = (inflictor > 0) ? EdictOf(inflictor) : EdictOf(0);
    edict_t* eAtk = (attacker > 0) ? EdictOf(attacker) : eInf;
    if (!eInf || !eAtk) return;
    const auto snap = SnapshotBreakablesNear(origin, radius);
    g_ReGameFuncs->RadiusDamage(FromVec3(origin), &eInf->v, &eAtk->v, damage, radius, 0, damageBits);
    EmitExplosionBreakableEvents(snap, inflictor, attacker, damageBits);
}

void ApplyPlayerKnockback(int victim, int attacker, const Vec3& deltaVel, float maxSpeed, float maxZ) {
    (void)attacker;
    edict_t* e = IsPlayerValid(victim) ? EdictOf(victim) : nullptr;
    if (!e) return;
    Vec3 vel = ToVec3(e->v.velocity) + deltaVel;
    if (maxZ > 0.0f) {
        if (vel.z > maxZ) vel.z = maxZ;
        if (vel.z < -maxZ) vel.z = -maxZ;
    }
    const float len = vel.length();
    if (maxSpeed > 0.0f && len > maxSpeed) {
        vel = vel * (maxSpeed / len);
    }
    e->v.velocity = FromVec3(vel);
}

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
    const int idx = g_engfuncs.pfnPrecacheModel(const_cast<char*>(path));
    if (idx > 0) g_PrecachedModels.insert(path);
    return idx;
}

int PrecacheSound(const char* path) {
    if (!path || !path[0] || !g_engfuncs.pfnPrecacheSound) return 0;
    return g_engfuncs.pfnPrecacheSound(const_cast<char*>(path));
}

bool SetPlayerModel(int id, const char* modelName, bool updateIndex) {
    if (!modelName || !modelName[0]) return false;
    CBasePlayer* pl = GetBasePlayerSafe(id);
    if (!pl || !pl->CSPlayer()) return false;
    pl->CSPlayer()->SetPlayerModelEx(modelName);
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
    pl->CSPlayer()->m_szModel[0] = '\0';
    pl->CSPlayer()->SetPlayerModel(pl->m_bHasC4);
    if (updateIndex) {
        pl->CSPlayer()->SetNewPlayerModel("models/player.mdl");
    }
    return true;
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

// --- HUD, DHUD, Chat, Menus, BarTime2, Scenario, ScreenFade & TempEntities ---

// AMXX client_print_color parity: GoldSrc SayText colors are control bytes
// (\x01 default, \x02, \x03 team, \x04 green) — translate ^1..^4 caret codes,
// otherwise clients render the literal "^4" text. Translation only shrinks
// the string (2 chars -> 1 byte), so the SayText size cap is preserved.
static size_t TranslateChatColorCodes(const char* in, char* out, size_t outSize) {
    size_t o = 0;
    for (size_t i = 0; in[i] != '\0' && o + 1 < outSize;) {
        if (in[i] == '^' && in[i + 1] >= '1' && in[i + 1] <= '4') {
            out[o++] = static_cast<char>(in[i + 1] - '0');
            i += 2;
        } else {
            out[o++] = in[i++];
        }
    }
    out[o] = '\0';
    return o;
}

// GoldSrc wire strings are length-prefixed with a single byte, so oversized
// payloads corrupt the message (or get dropped by the engine). Cap any text
// destined for pfnWriteString at maxBytes to stay safely under the limit.
static std::string TruncateWireText(const char* text, size_t maxBytes) {
    if (!text) return "";
    if (std::strlen(text) <= maxBytes) return std::string(text);
    return std::string(text, maxBytes);
}

void SendChat(int target, const char* text) {
    if (!text) return;
    if (!g_MsgIds.sayText) g_MsgIds.sayText = ResolveUserMsg("SayText");
    if (!g_MsgIds.sayText) return;

    // GoldSrc SayText caps payload around 190 bytes
    char buf[191];
    TranslateChatColorCodes(text, buf, sizeof(buf));

    const int sender = (target > 0) ? target : 1;
    if (!BeginMsgToTarget(target, g_MsgIds.sayText, true)) return;
    g_engfuncs.pfnWriteByte(sender);
    g_engfuncs.pfnWriteString(buf);
    g_engfuncs.pfnMessageEnd();
}

void SendCenterText(int target, const char* text) {
    if (!text) return;
    if (!g_MsgIds.textMsg) g_MsgIds.textMsg = ResolveUserMsg("TextMsg");
    if (!BeginMsgToTarget(target, g_MsgIds.textMsg, true)) return;
    g_engfuncs.pfnWriteByte(4 /* HUD_PRINTCENTER */);
    g_engfuncs.pfnWriteString(TruncateWireText(text, 190).c_str());
    g_engfuncs.pfnMessageEnd();
}

void SendConsolePrint(int target, const char* text) {
    if (!text) return;
    if (target == 0) {
        // Server console is not a wire message: keep it unlimited.
        ServerPrint(text);
        return;
    }
    if (!g_MsgIds.textMsg) g_MsgIds.textMsg = ResolveUserMsg("TextMsg");
    if (!BeginMsgToTarget(target, g_MsgIds.textMsg, true)) return;
    g_engfuncs.pfnWriteByte(2 /* HUD_PRINTCONSOLE */);
    g_engfuncs.pfnWriteString(TruncateWireText(text, 190).c_str());
    g_engfuncs.pfnMessageEnd();
}

void SendHudMessage(int target, const HudParams& p, const char* text) {
    if (!text || !g_engfuncs.pfnMessageBegin) return;
    if (target == 0) {
        g_engfuncs.pfnMessageBegin(MSG_BROADCAST, SVC_TEMPENTITY, nullptr, nullptr);
    } else {
        edict_t* e = EdictOf(target);
        if (!e || !e->pvPrivateData || IsPlayerBot(target)) return;
        g_engfuncs.pfnMessageBegin(MSG_ONE_UNRELIABLE, SVC_TEMPENTITY, nullptr, e);
    }

    g_engfuncs.pfnWriteByte(TE_TEXTMESSAGE);
    // Channel 0 is reserved by the engine (it collides with the default
    // channel and overwrites other HUD text), so only honour explicit
    // channels 1-4 and cycle through 1-4 for anything else.
    static int s_NextHudChannel = 1;
    int channel;
    if (p.channel >= 1 && p.channel <= 4) {
        channel = p.channel;
    } else {
        channel = s_NextHudChannel;
        s_NextHudChannel = (s_NextHudChannel % 4) + 1;
    }
    g_engfuncs.pfnWriteByte(channel);
    g_engfuncs.pfnWriteShort(PackS16(p.x, static_cast<float>(1 << 13)));
    g_engfuncs.pfnWriteShort(PackS16(p.y, static_cast<float>(1 << 13)));
    g_engfuncs.pfnWriteByte(p.effects);
    g_engfuncs.pfnWriteByte(p.r);
    g_engfuncs.pfnWriteByte(p.g);
    g_engfuncs.pfnWriteByte(p.b);
    g_engfuncs.pfnWriteByte(0);
    g_engfuncs.pfnWriteByte(255);
    g_engfuncs.pfnWriteByte(255);
    g_engfuncs.pfnWriteByte(250);
    g_engfuncs.pfnWriteByte(0);
    g_engfuncs.pfnWriteShort(PackU16(p.fadeIn, 256.0f));
    g_engfuncs.pfnWriteShort(PackU16(p.fadeOut, 256.0f));
    g_engfuncs.pfnWriteShort(PackU16(p.holdTime, 256.0f));
    if (p.effects == 2) {
        g_engfuncs.pfnWriteShort(PackU16(p.fxTime, 256.0f));
    }
    g_engfuncs.pfnWriteString(TruncateWireText(text, 479).c_str());
    g_engfuncs.pfnMessageEnd();
}

void SendDhudMessage(int target, const DhudParams& p, const char* text) {
    if (!text || !g_engfuncs.pfnMessageBegin) return;

    // msg[128] caps the DRC_CMD_MESSAGE text at 127 bytes; the SVC_DIRECTOR
    // length byte is len + 31 <= 158 < 255, so the payload length byte is safe.
    char msg[128];
    std::snprintf(msg, sizeof(msg), "%s", text);
    const int len = static_cast<int>(std::strlen(msg));

    if (target == 0) {
        g_engfuncs.pfnMessageBegin(MSG_BROADCAST, SVC_DIRECTOR, nullptr, nullptr);
    } else {
        edict_t* e = EdictOf(target);
        if (!e || !e->pvPrivateData || IsPlayerBot(target)) return;
        g_engfuncs.pfnMessageBegin(MSG_ONE_UNRELIABLE, SVC_DIRECTOR, nullptr, e);
    }

    auto floatBits = [](float f) -> int32_t {
        int32_t out = 0;
        std::memcpy(&out, &f, sizeof(out));
        return out;
    };

    const int32_t colorLong = (static_cast<int32_t>(p.r) << 16) |
                              (static_cast<int32_t>(p.g) << 8) |
                              static_cast<int32_t>(p.b);

    g_engfuncs.pfnWriteByte(len + 31);
    g_engfuncs.pfnWriteByte(DRC_CMD_MESSAGE);
    g_engfuncs.pfnWriteByte(p.effects);
    g_engfuncs.pfnWriteLong(colorLong);
    g_engfuncs.pfnWriteLong(floatBits(p.x));
    g_engfuncs.pfnWriteLong(floatBits(p.y));
    g_engfuncs.pfnWriteLong(floatBits(p.fadeIn));
    g_engfuncs.pfnWriteLong(floatBits(p.fadeOut));
    g_engfuncs.pfnWriteLong(floatBits(p.holdTime));
    g_engfuncs.pfnWriteLong(floatBits(p.fxTime));
    g_engfuncs.pfnWriteString(msg);
    g_engfuncs.pfnMessageEnd();
}

void SendBarTime2(int target, int durationSec, float startPercent) {
    if (!g_MsgIds.barTime2) g_MsgIds.barTime2 = ResolveUserMsg("BarTime2");
    if (!BeginMsgToTarget(target, g_MsgIds.barTime2, true)) return;
    g_engfuncs.pfnWriteShort(std::max(0, durationSec));
    g_engfuncs.pfnWriteShort(static_cast<int>(std::clamp(startPercent, 0.0f, 100.0f)));
    g_engfuncs.pfnMessageEnd();
}

void SendScenarioIcon(int target, bool active, const char* sprite, int alpha, int flashRate, int flashDelay) {
    if (!g_MsgIds.scenario) g_MsgIds.scenario = ResolveUserMsg("Scenario");
    if (!BeginMsgToTarget(target, g_MsgIds.scenario, true)) return;
    g_engfuncs.pfnWriteByte(active ? 1 : 0);
    if (active) {
        g_engfuncs.pfnWriteString(sprite ? sprite : "");
        g_engfuncs.pfnWriteByte(std::clamp(alpha, 0, 255));
        if (flashRate > 0) {
            g_engfuncs.pfnWriteShort(flashRate);
            g_engfuncs.pfnWriteShort(flashDelay);
        }
    }
    g_engfuncs.pfnMessageEnd();
}

void SendScreenFade(int target, const ScreenFadeParams& p) {
    if (!g_MsgIds.screenFade) g_MsgIds.screenFade = ResolveUserMsg("ScreenFade");
    if (!BeginMsgToTarget(target, g_MsgIds.screenFade, false)) return;
    g_engfuncs.pfnWriteShort(PackU16(p.durationSec, static_cast<float>(1 << 12)));
    g_engfuncs.pfnWriteShort(PackU16(p.holdSec, static_cast<float>(1 << 12)));
    g_engfuncs.pfnWriteShort(p.flags);
    g_engfuncs.pfnWriteByte(p.r);
    g_engfuncs.pfnWriteByte(p.g);
    g_engfuncs.pfnWriteByte(p.b);
    g_engfuncs.pfnWriteByte(p.alpha);
    g_engfuncs.pfnMessageEnd();
}

void SendScreenShake(int target, const ScreenShakeParams& p) {
    if (!g_MsgIds.screenShake) g_MsgIds.screenShake = ResolveUserMsg("ScreenShake");
    if (!BeginMsgToTarget(target, g_MsgIds.screenShake, false)) return;
    g_engfuncs.pfnWriteShort(PackU16(std::clamp(p.amplitude, 0.0f, 15.9f), 4096.0f));
    g_engfuncs.pfnWriteShort(PackU16(std::clamp(p.durationSec, 0.0f, 15.9f), 4096.0f));
    g_engfuncs.pfnWriteShort(PackU16(std::clamp(p.frequency, 0.0f, 255.9f), 256.0f));
    g_engfuncs.pfnMessageEnd();
}

void SendStatusText(int target, int line, const char* text) {
    if (!text) return;
    if (!g_MsgIds.statusText) g_MsgIds.statusText = ResolveUserMsg("StatusText");
    if (!BeginMsgToTarget(target, g_MsgIds.statusText, false)) return;
    g_engfuncs.pfnWriteByte(line);
    g_engfuncs.pfnWriteString(TruncateWireText(text, 190).c_str());
    g_engfuncs.pfnMessageEnd();
}

void SendDeathMessage(int killer, int victim, bool headshot, const char* weaponName) {
    if (!g_MsgIds.deathMsg) g_MsgIds.deathMsg = ResolveUserMsg("DeathMsg");
    if (!BeginMsgToTarget(0, g_MsgIds.deathMsg, false)) return;
    g_engfuncs.pfnWriteByte(std::clamp(killer, 0, reze::kMaxPlayers));
    g_engfuncs.pfnWriteByte(std::clamp(victim, 0, reze::kMaxPlayers));
    g_engfuncs.pfnWriteByte(headshot ? 1 : 0);
    g_engfuncs.pfnWriteString(TruncateWireText(weaponName ? weaponName : "world", 64).c_str());
    g_engfuncs.pfnMessageEnd();
}

// --- CS 1.6 Radar Protocol ---
// Unreliable user messages (MSG_BROADCAST / MSG_ONE_UNRELIABLE via
// BeginMsgToTarget(..., false)); bots and HLTV are skipped automatically.

void SendRadarHostagePos(int target, int flag, int slotId, const Vec3& origin) {
    if (!g_MsgIds.hostagePos) g_MsgIds.hostagePos = ResolveUserMsg("HostagePos");
    if (!BeginMsgToTarget(target, g_MsgIds.hostagePos, false)) return;
    g_engfuncs.pfnWriteByte(flag ? 1 : 0);
    g_engfuncs.pfnWriteByte(std::clamp(slotId, 1, 20));
    g_engfuncs.pfnWriteCoord(origin.x);
    g_engfuncs.pfnWriteCoord(origin.y);
    g_engfuncs.pfnWriteCoord(origin.z);
    g_engfuncs.pfnMessageEnd();
}

void SendRadarHostageKill(int target, int slotId) {
    if (!g_MsgIds.hostageK) g_MsgIds.hostageK = ResolveUserMsg("HostageK");
    if (!BeginMsgToTarget(target, g_MsgIds.hostageK, false)) return;
    g_engfuncs.pfnWriteByte(std::clamp(slotId, 1, 20));
    g_engfuncs.pfnMessageEnd();
}

void SendRadarBombDrop(int target, const Vec3& origin, bool planted) {
    if (!g_MsgIds.bombDrop) g_MsgIds.bombDrop = ResolveUserMsg("BombDrop");
    if (!BeginMsgToTarget(target, g_MsgIds.bombDrop, false)) return;
    g_engfuncs.pfnWriteCoord(origin.x);
    g_engfuncs.pfnWriteCoord(origin.y);
    g_engfuncs.pfnWriteCoord(origin.z);
    g_engfuncs.pfnWriteByte(planted ? 1 : 0);
    g_engfuncs.pfnMessageEnd();
}

void SendRadarBombPickup(int target) {
    if (!g_MsgIds.bombPickup) g_MsgIds.bombPickup = ResolveUserMsg("BombPickup");
    if (!BeginMsgToTarget(target, g_MsgIds.bombPickup, false)) return;
    g_engfuncs.pfnMessageEnd();
}

// --- Lighting Styles ---

void SetLightStyle(int style, const char* pattern) {
    const int s = std::clamp(style, 0, 63);
    char sanitized[64];
    SanitizeLightStyle(pattern, sanitized);
    g_LightStyles[s] = sanitized;
    if (g_engfuncs.pfnLightStyle) {
        g_engfuncs.pfnLightStyle(s, sanitized);
    }
}

void SetPlayerLightStyle(int playerId, int style, const char* pattern) {
    if (playerId == 0) {
        SetLightStyle(style, pattern);
        return;
    }
    if (!IsPlayerConnected(playerId) || IsPlayerBot(playerId) || IsPlayerHltv(playerId)) return;
    edict_t* e = EdictOf(playerId);
    if (!e || !e->pvPrivateData || !g_engfuncs.pfnMessageBegin) return;

    char sanitized[64];
    SanitizeLightStyle(pattern, sanitized);

    // SVC_LIGHTSTYLE (12): per-player light style, byte style + string pattern
    g_engfuncs.pfnMessageBegin(MSG_ONE, 12, nullptr, e);
    g_engfuncs.pfnWriteByte(std::clamp(style, 0, 63));
    g_engfuncs.pfnWriteString(sanitized);
    g_engfuncs.pfnMessageEnd();
}

void ResetLightStyle() {
    SetLightStyle(0, "m");
}

int ShowPlayerMenu(int target, const MenuSpec& spec) {
    if (!IsPlayerConnected(target) || IsPlayerBot(target) || IsPlayerHltv(target)) return 0;
    CloseMenuSlotSilent(target);
    auto& m = g_PlayerMenus[target];
    m.active = true;
    m.menuId = g_NextMenuId++;
    m.spec = spec;
    m.page = 0;
    m.expireTime = (spec.timeoutSec > 0 && gpGlobals) ? (static_cast<double>(gpGlobals->time) + spec.timeoutSec) : 0.0;
    SendMenuPage(target, m);
    return m.menuId;
}

void ClosePlayerMenu(int target) {
    if (!IsPlayerValid(target)) return;
    CloseMenuSlotSilent(target);
    if (!g_MsgIds.showMenu) g_MsgIds.showMenu = ResolveUserMsg("ShowMenu");
    if (BeginMsgToTarget(target, g_MsgIds.showMenu, true)) {
        g_engfuncs.pfnWriteShort(0);
        g_engfuncs.pfnWriteChar(0);
        g_engfuncs.pfnWriteByte(0);
        g_engfuncs.pfnWriteString("");
        g_engfuncs.pfnMessageEnd();
    }
}

// CS 1.6 MOTD window: optional ServerName title, then the MOTD body sent in
// <= 175-byte chunks (last chunk flagged with WriteByte(1)). Body is capped at
// MAX_MOTD_LENGTH bytes; after a custom title the ServerName is restored to the
// current "hostname" cvar so the scoreboard title stays intact.
bool ShowPlayerMotd(int target, const char* title, const char* content) {
    constexpr size_t MAX_MOTD_LENGTH = 1536;
    constexpr size_t MOTD_CHUNK_SIZE = 175;
    constexpr size_t MOTD_TITLE_MAX = 32;

    if (!IsPlayerConnected(target) || IsPlayerBot(target) || IsPlayerHltv(target)) return false;
    if (!g_MsgIds.motd) g_MsgIds.motd = ResolveUserMsg("MOTD");
    if (!g_MsgIds.serverName) g_MsgIds.serverName = ResolveUserMsg("ServerName");
    if (g_MsgIds.motd <= 0) return false;

    std::string text = content ? content : "";
    text.resize(Utf8ChunkLen(text, 0, MAX_MOTD_LENGTH));

    const bool hasTitle = (title && title[0] && g_MsgIds.serverName > 0);
    if (hasTitle) {
        std::string t = title;
        t.resize(Utf8ChunkLen(t, 0, MOTD_TITLE_MAX));
        if (BeginMsgToTarget(target, g_MsgIds.serverName, true)) {
            g_engfuncs.pfnWriteString(t.c_str());
            g_engfuncs.pfnMessageEnd();
        }
    }

    if (text.empty()) {
        if (BeginMsgToTarget(target, g_MsgIds.motd, true)) {
            g_engfuncs.pfnWriteByte(1);
            g_engfuncs.pfnWriteString("");
            g_engfuncs.pfnMessageEnd();
        }
    } else {
        size_t offset = 0;
        while (offset < text.size()) {
            const size_t chunkLen = Utf8ChunkLen(text, offset, MOTD_CHUNK_SIZE);
            const bool isLast = (offset + chunkLen >= text.size());
            const std::string chunk = text.substr(offset, chunkLen);
            if (BeginMsgToTarget(target, g_MsgIds.motd, true)) {
                g_engfuncs.pfnWriteByte(isLast ? 1 : 0);
                g_engfuncs.pfnWriteString(chunk.c_str());
                g_engfuncs.pfnMessageEnd();
            }
            offset += chunkLen;
        }
    }

    if (hasTitle && g_engfuncs.pfnCVarGetString) {
        const char* host = g_engfuncs.pfnCVarGetString("hostname");
        if (BeginMsgToTarget(target, g_MsgIds.serverName, true)) {
            g_engfuncs.pfnWriteString((host && host[0]) ? host : "Counter-Strike");
            g_engfuncs.pfnMessageEnd();
        }
    }
    return true;
}

void SendBeamCylinder(const Vec3& origin, float radius, int spriteIndex, int startFrame, int frameRate,
                      int lifeTenths, int width, int noise, ColorRgb color, int brightness, int speed) {
    if (!g_engfuncs.pfnMessageBegin) return;
    float pos[3] = {origin.x, origin.y, origin.z};
    g_engfuncs.pfnMessageBegin(MSG_PVS, SVC_TEMPENTITY, pos, nullptr);
    g_engfuncs.pfnWriteByte(TE_BEAMCYLINDER);
    g_engfuncs.pfnWriteCoord(origin.x);
    g_engfuncs.pfnWriteCoord(origin.y);
    g_engfuncs.pfnWriteCoord(origin.z);
    g_engfuncs.pfnWriteCoord(origin.x);
    g_engfuncs.pfnWriteCoord(origin.y);
    g_engfuncs.pfnWriteCoord(origin.z + radius);
    g_engfuncs.pfnWriteShort(spriteIndex);
    g_engfuncs.pfnWriteByte(startFrame);
    g_engfuncs.pfnWriteByte(frameRate);
    g_engfuncs.pfnWriteByte(lifeTenths);
    g_engfuncs.pfnWriteByte(width);
    g_engfuncs.pfnWriteByte(noise);
    g_engfuncs.pfnWriteByte(color.r);
    g_engfuncs.pfnWriteByte(color.g);
    g_engfuncs.pfnWriteByte(color.b);
    g_engfuncs.pfnWriteByte(brightness);
    g_engfuncs.pfnWriteByte(speed);
    g_engfuncs.pfnMessageEnd();
}

void SendBeamFollow(int ent, int spriteIndex, int lifeTenths, int width, ColorRgb color, int brightness) {
    if (!g_engfuncs.pfnMessageBegin) return;
    g_engfuncs.pfnMessageBegin(MSG_BROADCAST, SVC_TEMPENTITY, nullptr, nullptr);
    g_engfuncs.pfnWriteByte(TE_BEAMFOLLOW);
    g_engfuncs.pfnWriteShort(ent);
    g_engfuncs.pfnWriteShort(spriteIndex);
    g_engfuncs.pfnWriteByte(lifeTenths);
    g_engfuncs.pfnWriteByte(width);
    g_engfuncs.pfnWriteByte(color.r);
    g_engfuncs.pfnWriteByte(color.g);
    g_engfuncs.pfnWriteByte(color.b);
    g_engfuncs.pfnWriteByte(brightness);
    g_engfuncs.pfnMessageEnd();
}

void SendBeamPoints(const Vec3& start, const Vec3& end, int spriteIndex, int lifeTenths, int width,
                    int noise, ColorRgb color, int brightness, int speed) {
    if (!g_engfuncs.pfnMessageBegin) return;
    float pos[3] = {start.x, start.y, start.z};
    g_engfuncs.pfnMessageBegin(MSG_PVS, SVC_TEMPENTITY, pos, nullptr);
    g_engfuncs.pfnWriteByte(TE_BEAMPOINTS);
    g_engfuncs.pfnWriteCoord(start.x);
    g_engfuncs.pfnWriteCoord(start.y);
    g_engfuncs.pfnWriteCoord(start.z);
    g_engfuncs.pfnWriteCoord(end.x);
    g_engfuncs.pfnWriteCoord(end.y);
    g_engfuncs.pfnWriteCoord(end.z);
    g_engfuncs.pfnWriteShort(spriteIndex);
    g_engfuncs.pfnWriteByte(0);
    g_engfuncs.pfnWriteByte(10);
    g_engfuncs.pfnWriteByte(lifeTenths);
    g_engfuncs.pfnWriteByte(width);
    g_engfuncs.pfnWriteByte(noise);
    g_engfuncs.pfnWriteByte(color.r);
    g_engfuncs.pfnWriteByte(color.g);
    g_engfuncs.pfnWriteByte(color.b);
    g_engfuncs.pfnWriteByte(brightness);
    g_engfuncs.pfnWriteByte(speed);
    g_engfuncs.pfnMessageEnd();
}

void SendBeamPointsTo(int target, const Vec3& start, const Vec3& end, int spriteIndex, int lifeTenths,
                      int width, int noise, ColorRgb color, int brightness, int speed) {
    if (!g_BridgeServerActive || !g_engfuncs.pfnMessageBegin || spriteIndex <= 0) return;
    if (target == 0) {
        SendBeamPoints(start, end, spriteIndex, lifeTenths, width, noise, color, brightness, speed);
        return;
    }
    if (!IsPlayerConnected(target) || IsPlayerBot(target) || IsPlayerHltv(target)) return;
    edict_t* e = EdictOf(target);
    if (!e || !e->pvPrivateData) return;
    g_engfuncs.pfnMessageBegin(MSG_ONE_UNRELIABLE, SVC_TEMPENTITY, nullptr, e);
    g_engfuncs.pfnWriteByte(TE_BEAMPOINTS);
    g_engfuncs.pfnWriteCoord(start.x);
    g_engfuncs.pfnWriteCoord(start.y);
    g_engfuncs.pfnWriteCoord(start.z);
    g_engfuncs.pfnWriteCoord(end.x);
    g_engfuncs.pfnWriteCoord(end.y);
    g_engfuncs.pfnWriteCoord(end.z);
    g_engfuncs.pfnWriteShort(spriteIndex);
    g_engfuncs.pfnWriteByte(0); // startFrame
    g_engfuncs.pfnWriteByte(10); // frameRate
    g_engfuncs.pfnWriteByte(std::clamp(lifeTenths, 1, 255));
    g_engfuncs.pfnWriteByte(std::clamp(width, 1, 255));
    g_engfuncs.pfnWriteByte(std::clamp(noise, 0, 255));
    g_engfuncs.pfnWriteByte(color.r);
    g_engfuncs.pfnWriteByte(color.g);
    g_engfuncs.pfnWriteByte(color.b);
    g_engfuncs.pfnWriteByte(std::clamp(brightness, 0, 255));
    g_engfuncs.pfnWriteByte(std::clamp(speed, 0, 255));
    g_engfuncs.pfnMessageEnd();
}

void SendBeamEnts(int startEnt, int endEnt, int spriteIndex, int lifeTenths, int width,
                  int noise, ColorRgb color, int brightness, int speed) {
    if (!g_BridgeServerActive || !g_engfuncs.pfnMessageBegin) return;
    if (startEnt <= 0 || endEnt <= 0 || spriteIndex <= 0) return;
    g_engfuncs.pfnMessageBegin(MSG_BROADCAST, SVC_TEMPENTITY, nullptr, nullptr);
    g_engfuncs.pfnWriteByte(TE_BEAMENTS);
    g_engfuncs.pfnWriteShort(startEnt);
    g_engfuncs.pfnWriteShort(endEnt);
    g_engfuncs.pfnWriteShort(spriteIndex);
    g_engfuncs.pfnWriteByte(0); // startFrame
    g_engfuncs.pfnWriteByte(10); // frameRate
    g_engfuncs.pfnWriteByte(std::clamp(lifeTenths, 1, 255));
    g_engfuncs.pfnWriteByte(std::clamp(width, 1, 255));
    g_engfuncs.pfnWriteByte(std::clamp(noise, 0, 255));
    g_engfuncs.pfnWriteByte(color.r);
    g_engfuncs.pfnWriteByte(color.g);
    g_engfuncs.pfnWriteByte(color.b);
    g_engfuncs.pfnWriteByte(std::clamp(brightness, 0, 255));
    g_engfuncs.pfnWriteByte(std::clamp(speed, 0, 255));
    g_engfuncs.pfnMessageEnd();
}

void SendKillBeam(int ent) {
    if (!g_BridgeServerActive || !g_engfuncs.pfnMessageBegin || ent <= 0) return;
    g_engfuncs.pfnMessageBegin(MSG_BROADCAST, SVC_TEMPENTITY, nullptr, nullptr);
    g_engfuncs.pfnWriteByte(TE_KILLBEAM);
    g_engfuncs.pfnWriteShort(ent);
    g_engfuncs.pfnMessageEnd();
}

void SendDLight(const Vec3& origin, uint8_t radius, ColorRgb color, uint8_t lifeTenths, uint8_t decayRate) {
    if (!g_engfuncs.pfnMessageBegin) return;
    float pos[3] = {origin.x, origin.y, origin.z};
    g_engfuncs.pfnMessageBegin(MSG_PVS, SVC_TEMPENTITY, pos, nullptr);
    g_engfuncs.pfnWriteByte(TE_DLIGHT);
    g_engfuncs.pfnWriteCoord(origin.x);
    g_engfuncs.pfnWriteCoord(origin.y);
    g_engfuncs.pfnWriteCoord(origin.z);
    g_engfuncs.pfnWriteByte(radius);
    g_engfuncs.pfnWriteByte(color.r);
    g_engfuncs.pfnWriteByte(color.g);
    g_engfuncs.pfnWriteByte(color.b);
    g_engfuncs.pfnWriteByte(lifeTenths);
    g_engfuncs.pfnWriteByte(decayRate);
    g_engfuncs.pfnMessageEnd();
}

void SendTempSprite(const Vec3& origin, int spriteIndex, uint8_t scaleTenths, uint8_t brightness) {
    if (!g_engfuncs.pfnMessageBegin) return;
    float pos[3] = {origin.x, origin.y, origin.z};
    g_engfuncs.pfnMessageBegin(MSG_PVS, SVC_TEMPENTITY, pos, nullptr);
    g_engfuncs.pfnWriteByte(TE_SPRITE);
    g_engfuncs.pfnWriteCoord(origin.x);
    g_engfuncs.pfnWriteCoord(origin.y);
    g_engfuncs.pfnWriteCoord(origin.z);
    g_engfuncs.pfnWriteShort(spriteIndex);
    g_engfuncs.pfnWriteByte(scaleTenths);
    g_engfuncs.pfnWriteByte(brightness);
    g_engfuncs.pfnMessageEnd();
}

void SendSparks(const Vec3& origin) {
    if (!g_engfuncs.pfnMessageBegin) return;
    float pos[3] = {origin.x, origin.y, origin.z};
    g_engfuncs.pfnMessageBegin(MSG_PVS, SVC_TEMPENTITY, pos, nullptr);
    g_engfuncs.pfnWriteByte(TE_SPARKS);
    g_engfuncs.pfnWriteCoord(origin.x);
    g_engfuncs.pfnWriteCoord(origin.y);
    g_engfuncs.pfnWriteCoord(origin.z);
    g_engfuncs.pfnMessageEnd();
}

// --- Entities & Spatial / Unstuck ---

bool IsValidEntity(int ent) {
    return EdictOf(ent) != nullptr;
}

std::string GetEntityClassname(int ent) {
    edict_t* e = EdictOf(ent);
    if (!e || e->v.classname.IsNull()) return "";
    const char* s = STRING(e->v.classname);
    return s ? std::string(s) : std::string();
}

std::string GetEntityTargetname(int ent) {
    edict_t* e = EdictOf(ent);
    if (!e || e->v.targetname.IsNull()) return "";
    const char* s = STRING(e->v.targetname);
    return s ? std::string(s) : std::string();
}

std::string GetEntityTarget(int ent) {
    edict_t* e = EdictOf(ent);
    if (!e || e->v.target.IsNull()) return "";
    const char* s = STRING(e->v.target);
    return s ? std::string(s) : std::string();
}

std::string GetEntityMessage(int ent) {
    edict_t* e = EdictOf(ent);
    if (!e || e->v.message.IsNull()) return "";
    const char* s = STRING(e->v.message);
    return s ? std::string(s) : std::string();
}

Vec3 GetEntityOrigin(int ent) {
    edict_t* e = EdictOf(ent);
    return e ? ToVec3(e->v.origin) : Vec3{};
}

void SetEntityOrigin(int ent, const Vec3& origin) {
    if (edict_t* e = EdictOf(ent)) {
        e->v.origin = FromVec3(origin);
        if (g_engfuncs.pfnSetOrigin) {
            float pos[3] = {origin.x, origin.y, origin.z};
            g_engfuncs.pfnSetOrigin(e, pos);
        }
    }
}

Vec3 GetEntityVelocity(int ent) {
    edict_t* e = EdictOf(ent);
    return e ? ToVec3(e->v.velocity) : Vec3{};
}

void SetEntityVelocity(int ent, const Vec3& velocity) {
    if (edict_t* e = EdictOf(ent)) {
        e->v.velocity = FromVec3(velocity);
    }
}

Vec3 GetEntityMins(int ent) {
    edict_t* e = EdictOf(ent);
    return e ? ToVec3(e->v.mins) : Vec3{};
}

Vec3 GetEntityMaxs(int ent) {
    edict_t* e = EdictOf(ent);
    return e ? ToVec3(e->v.maxs) : Vec3{};
}

void SetEntityBounds(int ent, const Vec3& mins, const Vec3& maxs) {
    if (edict_t* e = EdictOf(ent)) {
        if (g_engfuncs.pfnSetSize) {
            float lo[3] = {mins.x, mins.y, mins.z};
            float hi[3] = {maxs.x, maxs.y, maxs.z};
            g_engfuncs.pfnSetSize(e, lo, hi);
        } else {
            e->v.mins = FromVec3(mins);
            e->v.maxs = FromVec3(maxs);
        }
    }
}

float GetEntityHealth(int ent) {
    edict_t* e = EdictOf(ent);
    return e ? e->v.health : 0.0f;
}

void SetEntityHealth(int ent, float hp) {
    if (edict_t* e = EdictOf(ent)) e->v.health = hp;
}

float GetEntityMaxHealth(int ent) {
    edict_t* e = EdictOf(ent);
    return e ? e->v.max_health : 0.0f;
}

void SetEntityMaxHealth(int ent, float maxHp) {
    if (edict_t* e = EdictOf(ent)) e->v.max_health = maxHp;
}

int GetEntityOwner(int ent) {
    edict_t* e = EdictOf(ent);
    return (e && e->v.owner) ? IndexOf(e->v.owner) : 0;
}

void SetEntityOwner(int ent, int owner) {
    if (edict_t* e = EdictOf(ent)) {
        e->v.owner = (owner > 0) ? EdictOf(owner) : nullptr;
    }
}

int GetEntitySolid(int ent) {
    edict_t* e = EdictOf(ent);
    return e ? e->v.solid : 0;
}

void SetEntitySolid(int ent, int solid) {
    if (edict_t* e = EdictOf(ent)) e->v.solid = solid;
}

int GetEntityMoveType(int ent) {
    edict_t* e = EdictOf(ent);
    return e ? e->v.movetype : 0;
}

void SetEntityMoveType(int ent, int movetype) {
    if (edict_t* e = EdictOf(ent)) e->v.movetype = movetype;
}

int GetEntityIntUser(int ent, int slot) {
    edict_t* e = EdictOf(ent);
    if (!e) return 0;
    switch (slot) {
        case 1: return e->v.iuser1;
        case 2: return e->v.iuser2;
        case 3: return e->v.iuser3;
        case 4: return e->v.iuser4;
        default: return 0;
    }
}

void SetEntityIntUser(int ent, int slot, int value) {
    edict_t* e = EdictOf(ent);
    if (!e) return;
    switch (slot) {
        case 1: e->v.iuser1 = value; break;
        case 2: e->v.iuser2 = value; break;
        case 3: e->v.iuser3 = value; break;
        case 4: e->v.iuser4 = value; break;
        default: break;
    }
}

void SetEntityNextThink(int ent, float gameTime) {
    if (edict_t* e = EdictOf(ent)) e->v.nextthink = gameTime;
}

void SetEntityRendering(int ent, int renderFx, ColorRgb color, int renderMode, int renderAmt) {
    if (edict_t* e = EdictOf(ent)) {
        e->v.renderfx = renderFx;
        e->v.rendermode = renderMode;
        e->v.renderamt = static_cast<float>(renderAmt);
        e->v.rendercolor = Vector(static_cast<float>(color.r), static_cast<float>(color.g), static_cast<float>(color.b));
    }
}

float GetEntityDmgtime(int ent) {
    edict_t* e = EdictOf(ent);
    return e ? e->v.dmgtime : 0.0f;
}

void SetEntityDmgtime(int ent, float time) {
    if (edict_t* e = EdictOf(ent)) e->v.dmgtime = time;
}

std::string GetEntityModel(int ent) {
    edict_t* e = EdictOf(ent);
    if (!e || e->v.model.IsNull()) return "";
    const char* s = STRING(e->v.model);
    return s ? std::string(s) : std::string();
}

Vec3 GetEntityAbsMin(int ent) {
    edict_t* e = EdictOf(ent);
    return e ? ToVec3(e->v.absmin) : Vec3{};
}

Vec3 GetEntityAbsMax(int ent) {
    edict_t* e = EdictOf(ent);
    return e ? ToVec3(e->v.absmax) : Vec3{};
}

int GetEntitySpawnFlags(int ent) {
    edict_t* e = EdictOf(ent);
    return e ? e->v.spawnflags : 0;
}

int GetEntityEffects(int ent) {
    edict_t* e = EdictOf(ent);
    return e ? e->v.effects : 0;
}

int GetEntityToggleState(int ent) {
    CBaseEntity* pEnt = GetBaseEntitySafe(ent);
    return pEnt ? pEnt->GetToggleState() : -1;
}

float GetEntityNextThink(int ent) {
    edict_t* e = EdictOf(ent);
    return e ? e->v.nextthink : 0.0f;
}

float GetEntityLTime(int ent) {
    edict_t* e = EdictOf(ent);
    return e ? e->v.ltime : 0.0f;
}

int GetEntityTakeDamage(int ent) {
    edict_t* e = EdictOf(ent);
    return e ? static_cast<int>(e->v.takedamage) : 0;
}

int CreateEntity(const char* classname) {
    if (!classname || !classname[0] || !g_engfuncs.pfnAllocString) return kInvalidEntity;
    const string_t cls = g_engfuncs.pfnAllocString(classname);
    edict_t* e = nullptr;
    if (g_ReGameFuncs && g_ReGameFuncs->CREATE_NAMED_ENTITY2) {
        e = g_ReGameFuncs->CREATE_NAMED_ENTITY2(cls);
    } else if (g_engfuncs.pfnCreateNamedEntity) {
        e = g_engfuncs.pfnCreateNamedEntity(cls);
    }
    return e ? IndexOf(e) : kInvalidEntity;
}

int CreateTriggerBox(const Vec3& mins, const Vec3& maxs, const char* targetname) {
    const int ent = CreateEntity("info_target");
    if (ent <= 0) return kInvalidEntity;
    edict_t* e = EdictOf(ent);
    if (!e) return kInvalidEntity;

    if (targetname && targetname[0] && g_engfuncs.pfnAllocString) {
        e->v.targetname = g_engfuncs.pfnAllocString(targetname);
    }
    const Vec3 center = (mins + maxs) * 0.5f;
    const Vec3 half = (maxs - mins) * 0.5f;
    const Vec3 relMin{-std::fabs(half.x), -std::fabs(half.y), -std::fabs(half.z)};
    const Vec3 relMax{std::fabs(half.x), std::fabs(half.y), std::fabs(half.z)};

    e->v.solid = SOLID_TRIGGER;
    e->v.movetype = MOVETYPE_NONE;
    // Bounds first: pfnSetOrigin -> SV_LinkEdict must see real mins/maxs,
    // otherwise the trigger links with 0x0x0 world bounds.
    SetEntityBounds(ent, relMin, relMax);
    SetEntityOrigin(ent, center);
    return ent;
}

void RemoveEntity(int ent) {
    if (CBaseEntity* pEnt = GetBaseEntitySafe(ent)) {
        if (g_ReGameFuncs && g_ReGameFuncs->UTIL_Remove) {
            g_ReGameFuncs->UTIL_Remove(pEnt);
            return;
        }
    }
    if (edict_t* e = EdictOf(ent)) {
        if (g_engfuncs.pfnRemoveEntity) {
            g_engfuncs.pfnRemoveEntity(e);
        }
    }
}

int CreateSolidBox(const Vec3& mins, const Vec3& maxs, const char* modelPath, const char* targetname) {
    if (!g_BridgeServerActive) return kInvalidEntity;
    const int ent = CreateEntity("info_target");
    if (ent <= 0) return kInvalidEntity;
    edict_t* e = EdictOf(ent);
    if (!e) return kInvalidEntity;

    if (targetname && targetname[0] && g_engfuncs.pfnAllocString) {
        e->v.targetname = g_engfuncs.pfnAllocString(targetname);
    }
    // Never pfnSetModel on a model that was not precached on this map.
    if (modelPath && modelPath[0] && g_PrecachedModels.find(modelPath) != g_PrecachedModels.end() &&
        g_engfuncs.pfnSetModel) {
        g_engfuncs.pfnSetModel(e, modelPath);
        // Invisible to stock clients: they still get SOLID_BBOX + mins/maxs
        // prediction, without an ugly cube sprite covering the wall/floor.
        e->v.rendermode = kRenderTransAlpha;
        e->v.renderfx = kRenderFxNone;
        e->v.renderamt = 0.0f;
    }
    const Vec3 center = (mins + maxs) * 0.5f;
    const Vec3 half = (maxs - mins) * 0.5f;
    const Vec3 relMin{-std::fabs(half.x), -std::fabs(half.y), -std::fabs(half.z)};
    const Vec3 relMax{std::fabs(half.x), std::fabs(half.y), std::fabs(half.z)};
    e->v.solid = SOLID_BBOX;
    e->v.movetype = MOVETYPE_NONE;
    e->v.takedamage = DAMAGE_NO;
    // Bounds first so pfnSetOrigin -> SV_LinkEdict links real world bounds.
    SetEntityBounds(ent, relMin, relMax);
    SetEntityOrigin(ent, center);
    return ent;
}

// Entities whose Use vtable is NOT hooked (e.g. info_target spawned by
// createTriggerBox) never reach Hook_CBaseEntity_Use, so UseEntity/FireTargets
// fire the JS events directly here before delegating to pfnUse. Hooked
// vtables already go through DispatchUse -> Hook_CBaseEntity_Use, which fires
// OnEntityUse exactly once and honors Supercede — firing again here would
// double-fire the event.
static void DispatchUseWithJsHook(edict_t* eUsed, edict_t* eAct) {
    if (!eUsed || eUsed->free) return;
    if (!reze::internal::IsUseVtableHooked(eUsed)) {
        const int entIdx = IndexOf(eUsed);
        const int actIdx = eAct ? IndexOf(eAct) : 0;
        if (!eUsed->v.classname.IsNull() && std::strcmp(STRING(eUsed->v.classname), "game_text") == 0) {
            const char* tname = (!eUsed->v.targetname.IsNull()) ? STRING(eUsed->v.targetname) : "";
            const char* msg = (!eUsed->v.message.IsNull()) ? STRING(eUsed->v.message) : "";
            reze::events::OnGameText(entIdx, actIdx, tname, msg, 4.0f);
        }
        const auto res = reze::events::OnEntityUse(entIdx, actIdx, actIdx, 2 /* USE_TOGGLE */, 0.0f);
        if (res == reze::HookResult::Supercede) {
            return; // JS cancelled the use — do NOT call pfnUse
        }
    }
    gpGamedllFuncs->dllapi_table->pfnUse(eUsed, eAct);
}

bool UseEntity(int ent, int activator) {
    if (!g_BridgeServerActive || !gpGamedllFuncs || !gpGamedllFuncs->dllapi_table ||
        !gpGamedllFuncs->dllapi_table->pfnUse) {
        return false;
    }
    edict_t* eUsed = EdictOf(ent);
    if (!eUsed) return false;
    edict_t* eAct = (activator > 0) ? EdictOf(activator) : EdictOf(0);
    if (!eAct) eAct = eUsed;
    DispatchUseWithJsHook(eUsed, eAct);
    return true;
}

int FireTargets(const char* targetname, int activator) {
    if (!g_BridgeServerActive || !targetname || !targetname[0] || !g_engfuncs.pfnFindEntityByString ||
        !gpGamedllFuncs || !gpGamedllFuncs->dllapi_table || !gpGamedllFuncs->dllapi_table->pfnUse) {
        return 0;
    }
    edict_t* eAct = (activator > 0) ? EdictOf(activator) : EdictOf(0);
    edict_t* cur = nullptr;
    int fired = 0;
    while (fired < 64) {
        cur = g_engfuncs.pfnFindEntityByString(cur, "targetname", targetname);
        if (!cur || cur->free || IndexOf(cur) <= 0) break;
        DispatchUseWithJsHook(cur, eAct ? eAct : cur);
        ++fired;
    }
    return fired;
}

// --- Entity Angles / Animation & Shootable Boss Entities ---

Vec3 GetEntityAngles(int ent) {
    edict_t* e = EdictOf(ent);
    return e ? ToVec3(e->v.angles) : Vec3{};
}

void SetEntityAngles(int ent, const Vec3& angles) {
    if (edict_t* e = EdictOf(ent)) e->v.angles = FromVec3(angles);
}

void SetEntityAnim(int ent, int sequence, float framerate, bool forceRestart) {
    edict_t* e = EdictOf(ent);
    if (!e || e->free) return;
    const int seq = std::max(0, sequence);
    if (forceRestart || e->v.sequence != seq) {
        e->v.sequence = seq;
        e->v.frame = 0.0f;
        e->v.animtime = gpGlobals ? gpGlobals->time : 0.0f;
    }
    e->v.framerate = framerate;
}

int CreateBossEntity(const Vec3& origin, const char* modelPath, const Vec3& mins, const Vec3& maxs,
                     int sequence, float framerate, float scale, ColorRgb color, int renderFx, int renderAmt) {
    if (!g_BridgeServerActive || !modelPath || !modelPath[0]) return kInvalidEntity;
    // Never pfnSetModel on a model that was not precached on this map.
    if (g_PrecachedModels.find(modelPath) == g_PrecachedModels.end()) return kInvalidEntity;
    const int ent = CreateEntity("info_target");
    if (ent <= 0) return kInvalidEntity;
    edict_t* e = EdictOf(ent);
    if (!e) return kInvalidEntity;
    e->v.solid = SOLID_BBOX;
    // MOVETYPE_NONE: GoldSrc SV_Physics must never double-integrate velocity;
    // the 60 Hz boss motor drives motion via SetEntityOrigin + e->v.velocity.
    e->v.movetype = MOVETYPE_NONE;
    e->v.takedamage = DAMAGE_YES;
    e->v.health = kNativeBossHealthBuffer;
    e->v.max_health = kNativeBossHealthBuffer;
    e->v.deadflag = DEAD_NO;
    if (g_engfuncs.pfnSetModel) g_engfuncs.pfnSetModel(e, modelPath);
    e->v.scale = std::clamp(scale, 0.1f, 8.0f);
    e->v.rendermode = kRenderNormal;
    e->v.renderfx = renderFx;
    e->v.renderamt = static_cast<float>(std::clamp(renderAmt, 0, 255));
    e->v.rendercolor = Vector(static_cast<float>(color.r), static_cast<float>(color.g), static_cast<float>(color.b));
    e->v.sequence = std::max(0, sequence);
    e->v.frame = 0.0f;
    e->v.framerate = framerate;
    e->v.animtime = gpGlobals ? gpGlobals->time : 0.0f;
    SetEntityOrigin(ent, origin);
    SetEntityBounds(ent, mins, maxs);
    g_NativeBossEnts.insert(ent);
    return ent;
}

void DestroyBossEntity(int ent) {
    reze::boss_motor::Unregister(ent);
    g_NativeBossEnts.erase(ent);
    RemoveEntity(ent);
}

bool IsBossEntity(int ent) {
    return g_NativeBossEnts.find(ent) != g_NativeBossEnts.end();
}

int CreateBeamAnchor(const Vec3& origin, const char* spriteModel, ColorRgb color, float scale, int renderAmt) {
    if (!g_BridgeServerActive) return kInvalidEntity;
    if (!spriteModel || !spriteModel[0]) return kInvalidEntity;
    // Never pfnSetModel on a model that was not precached on this map.
    if (g_PrecachedModels.find(spriteModel) == g_PrecachedModels.end()) return kInvalidEntity;
    const int ent = CreateEntity("info_target");
    if (ent <= 0) return kInvalidEntity;
    edict_t* e = EdictOf(ent);
    if (!e) return kInvalidEntity;
    e->v.solid = SOLID_NOT;
    e->v.movetype = MOVETYPE_NOCLIP;
    e->v.takedamage = DAMAGE_NO;
    if (g_engfuncs.pfnSetModel) g_engfuncs.pfnSetModel(e, spriteModel);
    e->v.scale = std::clamp(scale, 0.05f, 4.0f);
    e->v.rendermode = kRenderTransAdd;
    e->v.renderfx = kRenderFxNone;
    e->v.renderamt = static_cast<float>(std::clamp(renderAmt, 0, 255));
    e->v.rendercolor = Vector(static_cast<float>(color.r), static_cast<float>(color.g), static_cast<float>(color.b));
    e->v.velocity = Vector(0.0f, 0.0f, 0.0f);
    SetEntityOrigin(ent, origin);
    SetEntityBounds(ent, Vec3{-2.0f, -2.0f, -2.0f}, Vec3{2.0f, 2.0f, 2.0f});
    return ent;
}

void UpdateBeamAnchor(int ent, const Vec3& origin, const Vec3& velocity, float scale, int renderAmt, ColorRgb color) {
    if (!g_BridgeServerActive) return;
    edict_t* e = EdictOf(ent);
    if (!e) return;
    SetEntityOrigin(ent, origin);
    e->v.velocity = FromVec3(velocity);
    e->v.scale = std::clamp(scale, 0.05f, 4.0f);
    e->v.renderamt = static_cast<float>(std::clamp(renderAmt, 0, 255));
    e->v.rendercolor = Vector(static_cast<float>(color.r), static_cast<float>(color.g), static_cast<float>(color.b));
}

std::vector<int> FindEntitiesByClass(const char* classname) {
    std::vector<int> result;
    if (!classname || !classname[0] || !g_engfuncs.pfnFindEntityByString) return result;
    edict_t* cur = nullptr;
    while (true) {
        cur = g_engfuncs.pfnFindEntityByString(cur, "classname", classname);
        if (!cur || cur->free) break;
        const int idx = IndexOf(cur);
        if (idx <= 0) break;
        result.push_back(idx);
    }
    return result;
}

std::vector<int> FindEntitiesInSphere(const Vec3& origin, float radius) {
    std::vector<int> result;
    if (!g_engfuncs.pfnFindEntityInSphere) return result;
    float pos[3] = {origin.x, origin.y, origin.z};
    edict_t* cur = nullptr;
    while (true) {
        cur = g_engfuncs.pfnFindEntityInSphere(cur, pos, radius);
        if (!cur || cur->free) break;
        const int idx = IndexOf(cur);
        if (idx <= 0) break;
        result.push_back(idx);
    }
    return result;
}

bool IsHullVacant(const Vec3& origin, bool ducked, int ignoreEnt) {
    if (!g_engfuncs.pfnTraceHull) return false;
    TraceResult tr{};
    float pos[3] = {origin.x, origin.y, origin.z};
    edict_t* pIgnore = (ignoreEnt > 0) ? EdictOf(ignoreEnt) : nullptr;
    g_engfuncs.pfnTraceHull(pos, pos, 0, ducked ? head_hull : human_hull, pIgnore, &tr);
    return (!tr.fStartSolid && !tr.fAllSolid && tr.fInOpen);
}

TraceLineResult TraceLine(const Vec3& start, const Vec3& end, int ignoreEnt, bool ignoreMonsters) {
    TraceLineResult out{};
    out.endPos = end;
    if (!g_engfuncs.pfnTraceLine) return out;
    edict_t* pIgnore = (ignoreEnt > 0) ? EdictOf(ignoreEnt) : nullptr;
    TraceResult tr{};
    float v1[3] = {start.x, start.y, start.z};
    float v2[3] = {end.x, end.y, end.z};
    g_engfuncs.pfnTraceLine(v1, v2, ignoreMonsters ? 1 : 0, pIgnore, &tr);
    out.endPos = ToVec3(tr.vecEndPos);
    out.planeNormal = ToVec3(tr.vecPlaneNormal);
    out.fraction = tr.flFraction;
    out.hitEnt = tr.pHit ? IndexOf(tr.pHit) : -1;
    out.allSolid = tr.fAllSolid != 0;
    out.startSolid = tr.fStartSolid != 0;
    return out;
}

TraceLineResult TraceHull(const Vec3& start, const Vec3& end, int hullType, int ignoreEnt, bool ignoreMonsters) {
    TraceLineResult out{};
    out.endPos = end;
    if (!g_engfuncs.pfnTraceHull) return out;
    edict_t* pIgnore = (ignoreEnt > 0) ? EdictOf(ignoreEnt) : nullptr;
    int hull = human_hull; // 1 = human hull (default)
    switch (hullType) {
        case 0: hull = point_hull; break;
        case 2: hull = large_hull; break;
        case 3: hull = head_hull; break;
        case 1:
        default: hull = human_hull; break;
    }
    TraceResult tr{};
    float v1[3] = {start.x, start.y, start.z};
    float v2[3] = {end.x, end.y, end.z};
    g_engfuncs.pfnTraceHull(v1, v2, ignoreMonsters ? 1 : 0, hull, pIgnore, &tr);
    out.endPos = ToVec3(tr.vecEndPos);
    out.planeNormal = ToVec3(tr.vecPlaneNormal);
    out.fraction = tr.flFraction;
    out.hitEnt = tr.pHit ? IndexOf(tr.pHit) : -1;
    out.allSolid = tr.fAllSolid != 0;
    out.startSolid = tr.fStartSolid != 0;
    return out;
}

bool TryUnstuckPlayer(int playerId) {
    if (!IsPlayerAlive(playerId)) return false;
    edict_t* e = EdictOf(playerId);
    if (!e) return false;

    const Vec3 base = ToVec3(e->v.origin);
    const bool ducked = (e->v.flags & FL_DUCKING) != 0;
    if (IsHullVacant(base, ducked, playerId)) {
        return true;
    }

    static constexpr float kRadii[] = {32.0f, 64.0f, 96.0f};
    static constexpr float kZOffsets[] = {0.0f, 36.0f, -36.0f, 72.0f};
    for (float dz : kZOffsets) {
        for (float r : kRadii) {
            for (int deg = 0; deg < 360; deg += 45) {
                const float rad = static_cast<float>(deg) * (3.14159265f / 180.0f);
                const Vec3 cand{base.x + std::cos(rad) * r, base.y + std::sin(rad) * r, base.z + dz};
                if (IsHullVacant(cand, ducked, playerId)) {
                    SetPlayerOrigin(playerId, cand);
                    SetPlayerVelocity(playerId, {});
                    return true;
                }
            }
        }
    }
    return false;
}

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

#include "bridge/regame_internal.h"

namespace reze::regame_bridge {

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
std::array<reze::engine::BotCombatOverride, reze::kMaxPlayers + 1> g_BotCombatOverrides{};

// Native GoldSrc menu state per player
std::array<ActivePlayerMenu, reze::kMaxPlayers + 1> g_PlayerMenus{};
int g_NextMenuId = 1;

// Cached UserMessage IDs (refreshed on map start)
UserMsgIds g_MsgIds{};

// ============================================================================
// Safe Entity / Player Access Helpers (YaPB pre-init safe!)
// ============================================================================

using OrigUseFn = void (*)(CBaseEntity* self, CBaseEntity* pActivator, CBaseEntity* pCaller, USE_TYPE useType, float value);

std::unordered_map<void**, void*> g_HookedUseVtables; // vtable -> original Use fn
size_t g_UseVtableSlot = 0;

// memcpy-based fn<->void* conversion: avoids conditionally-supported
// function-pointer/object-pointer casts (clean under -Wall -Wextra -pedantic).
// Vtable slot & page protection helpers follow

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

// Captures the ORIGINAL protection of every page in [pageStart, pageStart +
// len) into savedProts (caller provides one entry per page; spans are at most
// two pages). Must be called BEFORE mprotect(..., PROT_READ | PROT_WRITE):
// reading protection back after the write-enable would just return RW and
// leave the page permanently writable.
void SavePageProtections(uintptr_t pageStart, size_t len, int* savedProts) {
    const long pageSize = sysconf(_SC_PAGESIZE);
    if (pageSize <= 0) return;
    size_t i = 0;
    for (uintptr_t p = pageStart; p < pageStart + len; p += static_cast<uintptr_t>(pageSize)) {
        savedProts[i++] = PageProtectionOf(reinterpret_cast<void*>(p));
    }
}

// Restores the original (pre-patch) protections saved by SavePageProtections
// after a vtable write, so ReGameDLL vtable pages are never left permanently
// PROT_READ | PROT_WRITE.
void RestorePageProtections(uintptr_t pageStart, size_t len, const int* savedProts) {
    const long pageSize = sysconf(_SC_PAGESIZE);
    if (pageSize <= 0) return;
    size_t i = 0;
    for (uintptr_t p = pageStart; p < pageStart + len; p += static_cast<uintptr_t>(pageSize)) {
        const int prot = savedProts[i] ? savedProts[i] : (PROT_READ | PROT_EXEC);
        (void)mprotect(reinterpret_cast<void*>(p), static_cast<size_t>(pageSize), prot);
        ++i;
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
std::vector<PendingBreakableDamage> g_PendingBreakables;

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
    g_MsgIds.statusIcon = ResolveUserMsg("StatusIcon");
    g_MsgIds.money      = ResolveUserMsg("Money");
    g_MsgIds.screenFade = ResolveUserMsg("ScreenFade");
    g_MsgIds.statusText = ResolveUserMsg("StatusText");
    g_MsgIds.deathMsg   = ResolveUserMsg("DeathMsg");
    g_MsgIds.sendAudio  = ResolveUserMsg("SendAudio");
    g_MsgIds.teamInfo   = ResolveUserMsg("TeamInfo");
    g_MsgIds.armorType  = ResolveUserMsg("ArmorType");
    g_MsgIds.screenShake = ResolveUserMsg("ScreenShake");
    g_MsgIds.hostagePos = ResolveUserMsg("HostagePos");
    g_MsgIds.hostageK   = ResolveUserMsg("HostageK");
    g_MsgIds.bombDrop   = ResolveUserMsg("BombDrop");
    g_MsgIds.bombPickup = ResolveUserMsg("BombPickup");
    g_MsgIds.motd       = ResolveUserMsg("MOTD");
    g_MsgIds.serverName = ResolveUserMsg("ServerName");
}

bool BeginMsgToTarget(int target, int msgId, bool reliable) {
    if (msgId <= 0 || !g_engfuncs.pfnMessageBegin) return false;
    if (target == 0) {
        g_engfuncs.pfnMessageBegin(reliable ? MSG_ALL : MSG_BROADCAST, msgId, nullptr, nullptr);
        return true;
    }
    // Validate the slot BEFORE touching its edict: disconnected slots, bots
    // and HLTV proxies must never receive targeted user messages.
    if (!reze::engine::IsPlayerConnected(target) || reze::engine::IsPlayerBot(target) ||
        reze::engine::IsPlayerHltv(target)) {
        return false;
    }
    edict_t* e = EdictOf(target);
    if (!e || !e->pvPrivateData) return false;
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

void SendCloseMenuToClient(int target) {
    if (target < 1 || target > reze::kMaxPlayers) return;
    CBasePlayer* pl = GetBasePlayerSafe(target);
    if (pl) {
        pl->m_iMenu = Menu_OFF;
    }
    if (!g_MsgIds.showMenu) g_MsgIds.showMenu = ResolveUserMsg("ShowMenu");
    // BeginMsgToTarget skips disconnected, bot and HLTV slots.
    if (!BeginMsgToTarget(target, g_MsgIds.showMenu, true)) return;
    g_engfuncs.pfnWriteShort(0);
    g_engfuncs.pfnWriteChar(0);
    g_engfuncs.pfnWriteByte(0);
    g_engfuncs.pfnWriteString("");
    g_engfuncs.pfnMessageEnd();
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
bool g_PrecacheOpen = false;
std::unordered_set<std::string> g_PrecachedModels;
std::unordered_map<std::string, int> g_PrecachedModelIndices;
std::unordered_map<std::string, int> g_PrecachedSoundIndices;
std::unordered_map<std::string, int> g_PrecachedGenericIndices;
uint32_t g_LatePrecacheBlocked = 0;

// Shootable native boss entities (info_target with a huge HP buffer) are tracked
// by edict index so damage hooks route them to OnBossDamage instead of the
// func_breakable events and never let the engine deduct/remove them.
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


} // namespace reze::regame_bridge

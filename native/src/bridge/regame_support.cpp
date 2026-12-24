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
std::array<reze::engine::BotMotorCommand, reze::kMaxPlayers + 1> g_BotMotorCommands{};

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

float AimBotAt(playermove_t* pm, edict_t* e, const reze::Vec3& target) {
    if (!std::isfinite(target.x) || !std::isfinite(target.y) || !std::isfinite(target.z)) {
        return 0.0f;
    }
    const float dx = target.x - (pm->origin[0] + pm->view_ofs[0]);
    const float dy = target.y - (pm->origin[1] + pm->view_ofs[1]);
    const float dz = target.z - (pm->origin[2] + pm->view_ofs[2]);
    const float horiz = std::hypot(dx, dy);
    constexpr float kRad2Deg = 57.2957795f;
    const float yaw = std::atan2(dy, dx) * kRad2Deg;
    const float pitch = std::clamp(-std::atan2(dz, std::max(1.0f, horiz)) * kRad2Deg, -85.0f, 85.0f);
    pm->angles[0] = pm->cmd.viewangles[0] = pitch;
    pm->angles[1] = pm->cmd.viewangles[1] = yaw;
    pm->angles[2] = pm->cmd.viewangles[2] = 0.0f;
    if (e) {
        e->v.v_angle = Vector(pitch, yaw, 0.0f);
        e->v.angles = Vector(-pitch / 3.0f, yaw, 0.0f);
    }
    return std::hypot(horiz, dz);
}

void ApplyBotMotorCommand(int id, playermove_t* pm) {
    auto& mc = g_BotMotorCommands[id];
    if (mc.active && gpGlobals && gpGlobals->time > mc.expiresAt) mc = {};
    if (!mc.active || pm->dead || (pm->movetype != MOVETYPE_WALK && pm->movetype != MOVETYPE_FLY) ||
        !reze::engine::IsPlayerBot(id)) return;
    if (!std::isfinite(mc.wishVelocity.x) || !std::isfinite(mc.wishVelocity.y) ||
        !std::isfinite(mc.wishVelocity.z)) return;
    auto* e = EdictOf(id);
    if (mc.hasAimPos) {
        if (!std::isfinite(mc.aimPos.x) || !std::isfinite(mc.aimPos.y) || !std::isfinite(mc.aimPos.z)) return;
        AimBotAt(pm, e, mc.aimPos);
    }
    auto& cmd = pm->cmd;
    const float yaw = cmd.viewangles[1] * 0.0174532925f;
    const float c = std::cos(yaw), s = std::sin(yaw);
    cmd.forwardmove = mc.wishVelocity.x * c + mc.wishVelocity.y * s;
    cmd.sidemove = mc.wishVelocity.x * s - mc.wishVelocity.y * c;
    cmd.upmove = mc.wishVelocity.z;
    cmd.buttons &= ~(IN_FORWARD | IN_BACK | IN_MOVELEFT | IN_MOVERIGHT | IN_JUMP | IN_DUCK | IN_USE);
    if (cmd.forwardmove > 0.01f) cmd.buttons |= IN_FORWARD;
    if (cmd.forwardmove < -0.01f) cmd.buttons |= IN_BACK;
    if (cmd.sidemove > 0.01f) cmd.buttons |= IN_MOVERIGHT;
    if (cmd.sidemove < -0.01f) cmd.buttons |= IN_MOVELEFT;
    if (mc.jump) cmd.buttons |= IN_JUMP;
    if (mc.crouch) cmd.buttons |= IN_DUCK;
    if (mc.use) cmd.buttons |= IN_USE;
    if (!mc.allowCombatAim || mc.hasAimPos) cmd.buttons &= ~(IN_ATTACK | IN_ATTACK2);
    if (mc.fire) cmd.buttons |= IN_ATTACK;
    if (e) e->v.button = cmd.buttons;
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
        if (e && !e->free) {
            reze::bot_brain::OnEntityUse(entIdx, e->v.targetname.IsNull() ? "" : STRING(e->v.targetname));
        }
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

// GoldSrc clients concatenate incoming ShowMenu chunks into g_szMenuString[512]
// (511 usable bytes + NUL). Keep every rendered page strictly below that limit.
constexpr size_t kMenuMaxItemsPerPage = 7;
constexpr size_t kMaxMenuBodyBytes = 496;
constexpr size_t kMaxMenuTitleBytes = 256;
constexpr size_t kMenuChunkBytes = 170;
constexpr size_t kMenuNavBackBytes = 13; // "\\r8. \\wBack\n"
constexpr size_t kMenuNavNextBytes = 13; // "\\r9. \\wNext\n"
constexpr size_t kMenuNavExitBytes = 13; // "\\r0. \\wExit\n"
constexpr size_t kMenuPageTagReserve = 10; // up to " (999/999)"

bool StartsWithGoldSrcColor(const std::string& s) {
    return s.size() >= 2 && s[0] == '\\' &&
           (s[1] == 'w' || s[1] == 'y' || s[1] == 'r' || s[1] == 'd');
}

// Truncates s to at most maxBytes without splitting a UTF-8 code point or a
// trailing GoldSrc color escape (\w, \y, \r, \d).
std::string TruncateMenuLine(const std::string& s, size_t maxBytes) {
    if (maxBytes == 0 || s.empty()) return "";
    if (s.size() <= maxBytes) return s;

    size_t len = Utf8ChunkLen(s, 0, maxBytes);
    // If the very first character is a multi-byte UTF-8 sequence wider than
    // maxBytes, Utf8ChunkLen falls back to maxBytes; return empty instead.
    if (len == maxBytes && (static_cast<unsigned char>(s[0]) & 0xC0u) == 0xC0u) {
        size_t seqLen = 1;
        while (seqLen < s.size() && (static_cast<unsigned char>(s[seqLen]) & 0xC0u) == 0x80u) {
            ++seqLen;
        }
        if (seqLen > maxBytes) return "";
    }
    if (len > 0 && len < s.size()) {
        size_t backslashes = 0;
        for (size_t i = len; i > 0 && s[i - 1] == '\\'; --i) {
            ++backslashes;
        }
        if ((backslashes & 1u) != 0u) {
            --len;
        }
    }
    return s.substr(0, len);
}

std::string FormatMenuHeader(const std::string& safeTitle, int page, size_t totalPages) {
    std::string header;
    if (!StartsWithGoldSrcColor(safeTitle)) {
        header += "\\y";
    }
    header += safeTitle;
    if (totalPages > 1) {
        header += " (" + std::to_string(page + 1) + "/" + std::to_string(totalPages) + ")";
    }
    header += "\\w\n\n";
    return header;
}

std::string FormatMenuFooter(bool hasBack, bool hasNext, bool exitOption) {
    std::string footer = "\n";
    if (hasBack) footer += "\\r8. \\wBack\n";
    if (hasNext) footer += "\\r9. \\wNext\n";
    if (exitOption) footer += "\\r0. \\wExit\n";
    return footer;
}

std::string FormatMenuItemLine(int slotNum, const reze::MenuItemSpec& item, size_t maxBytes, bool enforceCap) {
    std::string prefix;
    std::string labelBody;
    std::string suffix;

    if (item.enabled) {
        prefix = "\\r" + std::to_string(slotNum) + ". ";
        if (!StartsWithGoldSrcColor(item.label)) {
            prefix += "\\w";
        }
        labelBody = item.label;
        suffix = "\n";
    } else {
        prefix = "\\d" + std::to_string(slotNum) + ". ";
        const bool hasLeadingDim =
            (item.label.size() >= 2 && item.label[0] == '\\' && item.label[1] == 'd');
        labelBody = hasLeadingDim ? item.label.substr(2) : item.label;
        suffix = "\\w\n";
    }

    if (enforceCap) {
        const size_t overhead = prefix.size() + suffix.size();
        const size_t labelBudget = (maxBytes > overhead) ? (maxBytes - overhead) : 0;
        labelBody = TruncateMenuLine(labelBody, labelBudget);
    }
    return prefix + labelBody + suffix;
}

std::vector<size_t> BuildMenuPageStarts(const reze::MenuSpec& spec, const std::string& safeTitle) {
    const size_t total = spec.items.size();
    if (total == 0) return {0};

    // Fast path: if all items fit on a single page (no Back/Next/page tag), keep
    // them together without reserving navigation space that will not be emitted.
    if (total <= kMenuMaxItemsPerPage) {
        std::string single = FormatMenuHeader(safeTitle, 0, 1);
        for (size_t i = 0; i < total; ++i) {
            single += FormatMenuItemLine(static_cast<int>(i + 1), spec.items[i], 0, false);
        }
        single += FormatMenuFooter(false, false, spec.exitOption);
        if (single.size() <= kMaxMenuBodyBytes) {
            return {0};
        }
    }

    const size_t baseHeaderLen =
        (StartsWithGoldSrcColor(safeTitle) ? 0 : 2) + safeTitle.size() + kMenuPageTagReserve + 4;
    const size_t exitBytes = spec.exitOption ? kMenuNavExitBytes : 0;

    std::vector<size_t> starts;
    size_t idx = 0;
    while (idx < total) {
        starts.push_back(idx);
        const size_t footerReserve =
            1 + (idx > 0 ? kMenuNavBackBytes : 0) + kMenuNavNextBytes + exitBytes;
        const size_t budget = (kMaxMenuBodyBytes > baseHeaderLen + footerReserve)
                                  ? (kMaxMenuBodyBytes - baseHeaderLen - footerReserve)
                                  : 0;

        size_t count = 0;
        size_t used = 0;
        while (idx + count < total && count < kMenuMaxItemsPerPage) {
            const std::string line =
                FormatMenuItemLine(static_cast<int>(count + 1), spec.items[idx + count], 0, false);
            if (count > 0 && used + line.size() > budget) {
                break;
            }
            used += line.size();
            ++count;
        }
        if (count == 0) count = 1;
        idx += count;
    }
    return starts;
}

MenuPageLayout BuildMenuPage(const reze::MenuSpec& spec, int requestedPage) {
    MenuPageLayout out;
    const std::string safeTitle = TruncateMenuLine(spec.title, kMaxMenuTitleBytes);
    const std::vector<size_t> starts = BuildMenuPageStarts(spec, safeTitle);
    const size_t total = spec.items.size();

    out.totalPages = starts.size();
    int page = requestedPage;
    if (page < 0) page = 0;
    if (static_cast<size_t>(page) >= out.totalPages) page = static_cast<int>(out.totalPages - 1);
    out.page = page;

    out.startIdx = starts[static_cast<size_t>(page)];
    const size_t endIdx = (static_cast<size_t>(page + 1) < out.totalPages)
                              ? starts[static_cast<size_t>(page + 1)]
                              : total;
    out.count = endIdx - out.startIdx;
    out.hasBack = (page > 0);
    out.hasNext = (static_cast<size_t>(page + 1) < out.totalPages);

    const std::string header = FormatMenuHeader(safeTitle, page, out.totalPages);
    const std::string footer = FormatMenuFooter(out.hasBack, out.hasNext, spec.exitOption);

    std::string itemsBody;
    for (size_t i = out.startIdx; i < endIdx; ++i) {
        const int slotNum = static_cast<int>(i - out.startIdx) + 1;
        itemsBody += FormatMenuItemLine(slotNum, spec.items[i], 0, false);
        if (spec.items[i].enabled) {
            out.keys |= (1 << (slotNum - 1));
        }
    }

    // Final safety guarantee: never exceed kMaxMenuBodyBytes even if a single
    // item label is huge or a menu spans >999 pages.
    if (header.size() + itemsBody.size() + footer.size() > kMaxMenuBodyBytes) {
        const size_t fixed = header.size() + footer.size();
        const size_t avail = (kMaxMenuBodyBytes > fixed) ? (kMaxMenuBodyBytes - fixed) : 0;
        itemsBody.clear();
        if (out.count > 0) {
            const size_t perItemBudget = avail / out.count;
            for (size_t i = out.startIdx; i < endIdx; ++i) {
                const int slotNum = static_cast<int>(i - out.startIdx) + 1;
                const size_t remaining = (avail > itemsBody.size()) ? (avail - itemsBody.size()) : 0;
                const size_t itemCap = std::min(perItemBudget, remaining);
                itemsBody += FormatMenuItemLine(slotNum, spec.items[i], itemCap, true);
            }
        }
    }

    if (out.hasBack) out.keys |= (1 << 7);
    if (out.hasNext) out.keys |= (1 << 8);
    if (spec.exitOption) out.keys |= (1 << 9);

    out.body = header + itemsBody + footer;
    if (out.body.size() > kMaxMenuBodyBytes) {
        out.body = TruncateMenuLine(out.body, kMaxMenuBodyBytes);
    }
    return out;
}

void SendMenuPage(int target, ActivePlayerMenu& m) {
    if (!g_MsgIds.showMenu) g_MsgIds.showMenu = ResolveUserMsg("ShowMenu");
    if (!g_MsgIds.showMenu) return;

    const MenuPageLayout layout = BuildMenuPage(m.spec, m.page);
    m.page = layout.page;

    // GoldSrc ShowMenu chunks at ~175 bytes max per packet; total body is
    // strictly capped below g_szMenuString[512] by BuildMenuPage.
    size_t pos = 0;
    while (pos < layout.body.size()) {
        const size_t len = Utf8ChunkLen(layout.body, pos, kMenuChunkBytes);
        const bool more = (pos + len < layout.body.size());
        std::string chunk = layout.body.substr(pos, len);

        if (!BeginMsgToTarget(target, g_MsgIds.showMenu, true)) break;
        g_engfuncs.pfnWriteShort(layout.keys);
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

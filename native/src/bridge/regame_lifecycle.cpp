#include "bridge/regame_internal.h"

using namespace reze::regame_bridge;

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
        g_ReGameHookchains->PM_Move()->registerHook(&Hook_PM_Move);
        g_ReGameHookchains->PM_Jump()->registerHook(&Hook_PM_Jump);
        g_ReGameHookchains->CBasePlayerWeapon_DefaultDeploy()->registerHook(&Hook_CBasePlayerWeapon_DefaultDeploy);
        g_ReGameHookchains->CBasePlayerWeapon_DefaultReload()->registerHook(&Hook_CBasePlayerWeapon_DefaultReload);
        g_ReGameHookchains->CBasePlayerWeapon_DefaultShotgunReload()->registerHook(&Hook_CBasePlayerWeapon_DefaultShotgunReload);
        g_ReGameHookchains->CBasePlayerWeapon_SendWeaponAnim()->registerHook(&Hook_CBasePlayerWeapon_SendWeaponAnim);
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
    std::snprintf(buf, sizeof(buf), "[ReZE Native] Acquired ReGameDLL API v%d.%d (30 hookchains active).", major, minor);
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
                // Save the pages' original protections BEFORE enabling writes,
                // and only touch the vtable slot if mprotect succeeds.
                int savedProts[2] = {0, 0};
                SavePageProtections(pageStart, len, savedProts);
                if (mprotect(reinterpret_cast<void*>(pageStart), len, PROT_READ | PROT_WRITE) == 0) {
                    vt[g_UseVtableSlot] = orig;
                    // Restore the pages' original protections immediately — never
                    // leave the ReGameDLL vtable page writable.
                    RestorePageProtections(pageStart, len, savedProts);
                }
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
        "func_door", "func_door_rotating",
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
        // Save the pages' original protections BEFORE enabling writes: once a
        // page is RW, PageProtectionOf can no longer recover the original r-x.
        int savedProts[2] = {0, 0};
        SavePageProtections(pageStart, len, savedProts);
        if (mprotect(reinterpret_cast<void*>(pageStart), len, PROT_READ | PROT_WRITE) != 0) {
            continue;
        }
        g_HookedUseVtables[vt] = orig;
        vt[slot] = hookPtr;
        // Restore the pages' original protections immediately after the write.
        RestorePageProtections(pageStart, len, savedProts);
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
        g_ReGameHookchains->PM_Move()->unregisterHook(&Hook_PM_Move);
        g_ReGameHookchains->PM_Jump()->unregisterHook(&Hook_PM_Jump);
        g_ReGameHookchains->CBasePlayerWeapon_DefaultDeploy()->unregisterHook(&Hook_CBasePlayerWeapon_DefaultDeploy);
        g_ReGameHookchains->CBasePlayerWeapon_DefaultReload()->unregisterHook(&Hook_CBasePlayerWeapon_DefaultReload);
        g_ReGameHookchains->CBasePlayerWeapon_DefaultShotgunReload()->unregisterHook(&Hook_CBasePlayerWeapon_DefaultShotgunReload);
        g_ReGameHookchains->CBasePlayerWeapon_SendWeaponAnim()->unregisterHook(&Hook_CBasePlayerWeapon_SendWeaponAnim);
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
    g_PrevAttack2Pressed.fill(false);
    g_PlayerIsBot.fill(false);
    reze::engine::ClearAllBotCombatOverrides();
    reze::engine::ClearAllBotMotorCommands();
    g_BridgeServerActive = true;
    g_PrecacheOpen = true;
    g_PrecachedModels.clear();
    g_PrecachedModelIndices.clear();
    g_PrecachedSoundIndices.clear();
    g_PrecachedGenericIndices.clear();
    g_LatePrecacheBlocked = 0;
    for (int id = 1; id <= reze::kMaxPlayers; ++id) {
        CloseMenuSlotSilent(id);
    }
    // All map entities exist now: patch the CBaseEntity::Use vtable slots of
    // interactive/map-trigger classes so +USE / FireTargets reach JS.
    InstallEntityUseHooks();
}

void CloseBridgePrecacheWindow() {
    g_PrecacheOpen = false;
}

void OnBridgeMapEnd() {
    reze::boss_motor::ClearAll();
    g_InternedModelStrings.clear(); // engine string pool is invalid past this point
    g_PendingBreakables.clear();
    g_NativeBossEnts.clear();
    g_AirJumpsUsed.fill(0);
    g_PrevAttack2Pressed.fill(false);
    g_PlayerIsBot.fill(false);
    reze::engine::ClearAllBotCombatOverrides();
    reze::engine::ClearAllBotMotorCommands();
    g_BridgeServerActive = false;
    g_PrecacheOpen = false;
    g_PrecachedModels.clear();
    g_PrecachedModelIndices.clear();
    g_PrecachedSoundIndices.clear();
    g_PrecachedGenericIndices.clear();
    g_LatePrecacheBlocked = 0;
    for (int id = 1; id <= reze::kMaxPlayers; ++id) {
        CloseMenuSlotSilent(id);
    }
    reze::engine::ResetLightStyle();
}

void OnBridgePlayerPutInServer(int id) {
    if (id >= 1 && id <= reze::kMaxPlayers) {
        g_AirJumpsUsed[id] = 0;
        g_PrevAttack2Pressed[id] = false;
        g_PlayerIsBot[id] = false;
        g_BotCombatOverrides[id] = {};
        g_BotMotorCommands[id] = {};
        (void)reze::engine::IsPlayerBot(id);
    }
}

void OnBridgePlayerDisconnect(int id) {
    if (id >= 1 && id <= reze::kMaxPlayers) {
        g_AirJumpsUsed[id] = 0;
        g_PrevAttack2Pressed[id] = false;
        g_PlayerIsBot[id] = false;
        g_BotCombatOverrides[id] = {};
        g_BotMotorCommands[id] = {};
        CloseMenuSlotSilent(id);
    }
}

void OnBridgeTick10Hz(double gameTime) {
    const int maxClients = MaxClientsSafe();
    for (int id = 1; id <= maxClients; ++id) {
        if (g_PlayerMenus[id].active && g_PlayerMenus[id].expireTime > 0.0 && gameTime >= g_PlayerMenus[id].expireTime) {
            // Timed-out menus must also release the client-side key latch.
            reze::engine::ClosePlayerMenu(id);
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

    const MenuPageLayout layout = BuildMenuPage(m.spec, m.page);
    m.page = layout.page;

    if (slot == 10 || slot == 0) {
        const int menuId = m.menuId;
        m.active = false;
        m.menuId = 0;
        m.spec.items.clear();
        reze::events::OnMenuResponse(id, menuId, -1, "");
        // If the JS callback did not open a replacement menu, guarantee the
        // client clears m_fMenuDisplayed and releases keys 1-0.
        if (!g_PlayerMenus[id].active) {
            SendCloseMenuToClient(id);
        }
        return true;
    }
    if (slot == 8 && layout.hasBack) {
        --m.page;
        SendMenuPage(id, m);
        return true;
    }
    if (slot == 9 && layout.hasNext) {
        ++m.page;
        SendMenuPage(id, m);
        return true;
    }
    if (slot >= 1 && slot <= 7) {
        const size_t offset = static_cast<size_t>(slot - 1);
        const size_t idx = layout.startIdx + offset;
        if (offset < layout.count && idx < m.spec.items.size() && m.spec.items[idx].enabled) {
            const int menuId = m.menuId;
            const std::string itemId = m.spec.items[idx].id;
            m.active = false;
            m.menuId = 0;
            m.spec.items.clear();
            reze::events::OnMenuResponse(id, menuId, static_cast<int>(idx), itemId.c_str());
            // If the JS callback did not open a replacement menu, guarantee the
            // client clears m_fMenuDisplayed and releases keys 1-0.
            if (!g_PlayerMenus[id].active) {
                SendCloseMenuToClient(id);
            }
            return true;
        }
    }
    return false;
}

} // namespace reze::internal

// Private textual fragment included once by ../plugin.cpp.

// ============================================================================
// Metamod-R C Exports
// ============================================================================

extern "C" {

__attribute__((visibility("default")))
void WINAPI GiveFnptrsToDll(enginefuncs_t* pengfuncsFromEngine, globalvars_t* pGlobals) {
    std::memcpy(&g_engfuncs, pengfuncsFromEngine, sizeof(enginefuncs_t));
    gpGlobals = pGlobals;
}

__attribute__((visibility("default")))
int Meta_Query(char* interfaceVersion, plugin_info_t** pPlugInfo, mutil_funcs_t* pMetaUtilFuncs) {
    (void)interfaceVersion;
    *pPlugInfo = &Plugin_info;
    gpMetaUtilFuncs = pMetaUtilFuncs;
    return TRUE;
}

__attribute__((visibility("default")))
int Meta_Attach(PLUG_LOADTIME now, META_FUNCTIONS* pFunctionTable,
                meta_globals_t* pMGlobals, gamedll_funcs_t* pGamedllFuncs) {
    (void)now;
    if (!pMGlobals || !pFunctionTable) {
        return FALSE;
    }

    gpMetaGlobals = pMGlobals;
    gpGamedllFuncs = pGamedllFuncs;
    std::memcpy(pFunctionTable, &g_MetaFunctionTable, sizeof(META_FUNCTIONS));

    ResolveDirectories();
    InitRehldsApi();

    void* gameDllSym = (pGamedllFuncs && pGamedllFuncs->dllapi_table)
                           ? reinterpret_cast<void*>(pGamedllFuncs->dllapi_table->pfnGameInit)
                           : nullptr;
    reze::internal::InitReGameHooks(gameDllSym);

    if (g_engfuncs.pfnCVarRegister) {
        g_engfuncs.pfnCVarRegister(&g_CvarNativeStandalone);
        g_engfuncs.pfnCVarRegister(&g_CvarEnableSelftests);
    }

    if (g_engfuncs.pfnAddServerCommand) {
        g_engfuncs.pfnAddServerCommand(const_cast<char*>("reze_js_reload"), &SrvCmd_Reload);
        g_engfuncs.pfnAddServerCommand(const_cast<char*>("reze_scripts_reload"), &SrvCmd_Reload);
        g_engfuncs.pfnAddServerCommand(const_cast<char*>("reze_native_status"), &SrvCmd_NativeStatus);
        g_engfuncs.pfnAddServerCommand(const_cast<char*>("reze_js_perf_dump"), &SrvCmd_PerfDump);
        g_engfuncs.pfnAddServerCommand(const_cast<char*>("reze_js_perf_reset"), &SrvCmd_PerfReset);
    }

    char buf[192];
    std::snprintf(buf, sizeof(buf), "[ReZE Native] Attached ReZE Native v%s (scripts: %s).",
                  reze::kNativeVersion, g_ScriptsDir.c_str());
    reze::engine::LogInfo(buf);
    return TRUE;
}

__attribute__((visibility("default")))
int Meta_Detach(PLUG_LOADTIME now, PL_UNLOAD_REASON reason) {
    (void)now;
    (void)reason;

    reze::vm::Shutdown();
    g_VmBooted = false;
    reze::bot_telemetry::Shutdown();
    reze::bots::OnMapEnd();
    reze::bot_nav::Clear();
    reze::bot_world::OnMapEnd();
    reze::bsp::Clear();
    reze::internal::ShutdownReGameHooks();
    ShutdownRehldsApi();
    g_RegisteredSrvCmds.clear();
    g_SrvCmdStorage.clear();

    reze::engine::LogInfo("[ReZE Native] Detached cleanly.");
    return TRUE;
}

__attribute__((visibility("default")))
int GetEntityAPI2(DLL_FUNCTIONS* pFunctionTable, int* interfaceVersion) {
    if (!pFunctionTable || !interfaceVersion) return FALSE;
    if (*interfaceVersion != INTERFACE_VERSION) {
        *interfaceVersion = INTERFACE_VERSION;
        return FALSE;
    }
    std::memcpy(pFunctionTable, &g_DllFuncTable, sizeof(DLL_FUNCTIONS));
    return TRUE;
}

__attribute__((visibility("default")))
int GetEntityAPI2_Post(DLL_FUNCTIONS* pFunctionTable, int* interfaceVersion) {
    if (!pFunctionTable || !interfaceVersion) return FALSE;
    if (*interfaceVersion != INTERFACE_VERSION) {
        *interfaceVersion = INTERFACE_VERSION;
        return FALSE;
    }
    std::memcpy(pFunctionTable, &g_DllFuncTablePost, sizeof(DLL_FUNCTIONS));
    return TRUE;
}

__attribute__((visibility("default")))
int GetNewDLLFunctions(NEW_DLL_FUNCTIONS* pNewFunctionTable, int* interfaceVersion) {
    if (!pNewFunctionTable || !interfaceVersion) return FALSE;
    if (*interfaceVersion != NEW_DLL_FUNCTIONS_VERSION) {
        *interfaceVersion = NEW_DLL_FUNCTIONS_VERSION;
        return FALSE;
    }
    std::memset(pNewFunctionTable, 0, sizeof(NEW_DLL_FUNCTIONS));
    return TRUE;
}

__attribute__((visibility("default")))
int GetEngineFunctions(enginefuncs_t* pengfuncsFromEngine, int* interfaceVersion) {
    if (!pengfuncsFromEngine || !interfaceVersion) return FALSE;
    if (*interfaceVersion != ENGINE_INTERFACE_VERSION) {
        *interfaceVersion = ENGINE_INTERFACE_VERSION;
        return FALSE;
    }
    std::memset(pengfuncsFromEngine, 0, sizeof(enginefuncs_t));
    return TRUE;
}

__attribute__((visibility("default")))
int GetEngineFunctions_Post(enginefuncs_t* pengfuncsFromEngine, int* interfaceVersion) {
    if (!pengfuncsFromEngine || !interfaceVersion) return FALSE;
    if (*interfaceVersion != ENGINE_INTERFACE_VERSION) {
        *interfaceVersion = ENGINE_INTERFACE_VERSION;
        return FALSE;
    }
    std::memset(pengfuncsFromEngine, 0, sizeof(enginefuncs_t));
    return TRUE;
}

} // extern "C"

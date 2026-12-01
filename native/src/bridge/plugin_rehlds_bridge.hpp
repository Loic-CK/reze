// Private textual fragment included once by ../plugin.cpp.

// ============================================================================
// ReHLDS Helpers & O(1) Semiclip / Network /hide Implementations
// ============================================================================

namespace reze::internal {

void GetRehldsApiVersion(int& major, int& minor) {
    if (g_RehldsApi) {
        major = g_RehldsApi->GetMajorVersion();
        minor = g_RehldsApi->GetMinorVersion();
    } else {
        major = 0;
        minor = 0;
    }
}

double RehldsGetRealTime() {
    if (g_RehldsFuncs && g_RehldsFuncs->GetRealTime) {
        return g_RehldsFuncs->GetRealTime();
    }
    return gpGlobals ? static_cast<double>(gpGlobals->time) : 0.0;
}

bool RehldsEmitSound(int ent, int recipient, int channel, const char* sample,
                     float vol, float attn, int flags, int pitch) {
    if (!sample || !sample[0]) return false;

    edict_t* pEnt = g_engfuncs.pfnPEntityOfEntIndex ? g_engfuncs.pfnPEntityOfEntIndex(ent) : nullptr;
    if (!pEnt) return false;

    if (g_RehldsFuncs && g_RehldsFuncs->SV_EmitSound2) {
        IGameClient* cl = nullptr;
        if (recipient > 0 && g_RehldsSvs && recipient <= g_RehldsSvs->GetMaxClients()) {
            cl = g_RehldsSvs->GetClient(recipient - 1);
        }
        return g_RehldsFuncs->SV_EmitSound2(pEnt, cl, channel, sample, vol, attn, flags, pitch, 0, nullptr);
    }

    if (g_engfuncs.pfnEmitSound) {
        g_engfuncs.pfnEmitSound(pEnt, channel, sample, vol, attn, flags, pitch);
        return true;
    }
    return false;
}

std::string RehldsGetPlayerIp(int id) {
    if (!g_RehldsSvs || id < 1 || id > g_RehldsSvs->GetMaxClients()) {
        return "";
    }
    IGameClient* cl = g_RehldsSvs->GetClient(id - 1);
    if (!cl || cl->IsFakeClient()) {
        return "";
    }
    INetChan* chan = cl->GetNetChan();
    if (!chan) {
        return "";
    }
    const netadr_t* adr = chan->GetRemoteAdr();
    if (!adr) {
        return "";
    }
    if (adr->type == NA_LOOPBACK) {
        return "loopback";
    }
    if (adr->type == NA_IP) {
        char buf[32];
        std::snprintf(buf, sizeof(buf), "%u.%u.%u.%u",
                      static_cast<unsigned>(adr->ip[0]),
                      static_cast<unsigned>(adr->ip[1]),
                      static_cast<unsigned>(adr->ip[2]),
                      static_cast<unsigned>(adr->ip[3]));
        return std::string(buf);
    }
    return "";
}

bool RehldsDropClient(int id, const char* reason) {
    if (!g_RehldsSvs || !g_RehldsFuncs || !g_RehldsFuncs->DropClient ||
        id < 1 || id > g_RehldsSvs->GetMaxClients()) {
        return false;
    }
    IGameClient* cl = g_RehldsSvs->GetClient(id - 1);
    if (!cl || (!cl->IsConnected() && !cl->IsActive() && !cl->IsFakeClient())) {
        return false;
    }
    g_RehldsFuncs->DropClient(cl, false, "%s", (reason && reason[0]) ? reason : "Removed");
    return true;
}

void BeginFakeClientCreate(int id) {
    if (id >= 1 && id <= reze::kMaxPlayers) {
        g_SawPutInServer[id] = false;
    }
}

void OnFakeClientPutInServer(int id, const char* name) {
    if (id < 1 || id > reze::kMaxPlayers) return;
    if (!g_SawPutInServer[id]) {
        g_SemiclipTeam[id] = 0;
        g_HideMode[id] = reze::HideMode::Off;
        g_HideRadius[id] = 0.0f;
        g_HideRadiusSq[id] = 0.0f;
        g_HideMask[id] = 0u;
        reze::internal::OnBridgePlayerPutInServer(id);
        (void)reze::events::OnPlayerConnect(id, name ? name : "", "127.0.0.1");
        reze::events::OnPlayerPutInServer(id);
    }
    g_SawPutInServer[id] = false;
}

} // namespace reze::internal

namespace reze::engine {

std::string GetCstrikeDir() {
    if (g_CstrikeDir.empty()) ResolveDirectories();
    return g_CstrikeDir;
}

std::string GetNativeScriptsDir() {
    if (g_ScriptsDir.empty()) ResolveDirectories();
    return g_ScriptsDir;
}

void RegisterServerCommand(const char* cmdName) {
    if (!cmdName || !cmdName[0] || !g_engfuncs.pfnAddServerCommand) return;

    std::string key(cmdName);
    if (key == "reze_js_reload" || key == "reze_scripts_reload" || key == "reze_native_status" ||
        key == "reze_js_perf_dump" || key == "reze_js_perf_reset") {
        // Already bound directly to native trampolines that delegate to JS
        return;
    }

    if (g_RegisteredSrvCmds.insert(key).second) {
        auto stored = std::make_unique<std::string>(key);
        const char* rawName = stored->c_str();
        g_SrvCmdStorage.push_back(std::move(stored));
        g_engfuncs.pfnAddServerCommand(const_cast<char*>(rawName), &SrvCmd_DynamicDispatch);
    }
}

void SetSemiclipMode(SemiclipMode mode) {
    g_SemiclipMode = mode;
}

SemiclipMode GetSemiclipMode() {
    return g_SemiclipMode;
}

void SetSemiclipTeam(int playerId, int logicalTeam) {
    if (playerId >= 1 && playerId <= kMaxPlayers) {
        g_SemiclipTeam[playerId] = logicalTeam;
    }
}

void SetPlayerHideMode(int playerId, HideMode mode, float radius) {
    if (playerId < 1 || playerId > kMaxPlayers) return;
    g_HideMode[playerId] = mode;
    g_HideRadius[playerId] = (radius > 0.0f) ? radius : 0.0f;
    g_HideRadiusSq[playerId] = g_HideRadius[playerId] * g_HideRadius[playerId];
    RefreshHideMasks();
}

HideMode GetPlayerHideMode(int playerId, float* outRadius) {
    if (playerId < 1 || playerId > kMaxPlayers) {
        if (outRadius) *outRadius = 0.0f;
        return HideMode::Off;
    }
    if (outRadius) *outRadius = g_HideRadius[playerId];
    return g_HideMode[playerId];
}

void SetPlayerHideMask(int hostId, uint32_t mask) {
    if (hostId >= 1 && hostId <= kMaxPlayers) {
        g_HideMask[hostId] = mask;
    }
}

uint32_t GetPlayerHideMask(int hostId) {
    if (hostId < 1 || hostId > kMaxPlayers) return 0u;
    return g_HideMask[hostId];
}

void RefreshHideMasks() {
    const int maxClients = gpGlobals ? std::min(gpGlobals->maxClients, kMaxPlayers) : kMaxPlayers;
    for (int host = 1; host <= maxClients; ++host) {
        if (g_HideMode[host] == HideMode::Off) {
            g_HideMask[host] = 0u;
            continue;
        }
        const CsTeam hostTeam = GetPlayerTeam(host);
        if (hostTeam != CsTeam::CT && hostTeam != CsTeam::Terrorist) {
            g_HideMask[host] = 0u;
            continue;
        }
        uint32_t mask = 0u;
        for (int other = 1; other <= maxClients; ++other) {
            if (other == host) continue;
            if (!IsPlayerConnected(other)) continue;
            if (GetPlayerTeam(other) == hostTeam) {
                mask |= PlayerBit(other);
            }
        }
        g_HideMask[host] = mask;
    }
}

} // namespace reze::engine

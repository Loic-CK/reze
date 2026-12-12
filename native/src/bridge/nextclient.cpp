#include "bridge/nextclient.h"
#include "bridge/plugin_internal.h"

#include <algorithm>
#include <array>
#include <cstring>
#include <filesystem>
#include <fstream>
#include <string>
#include <system_error>
#include <utility>
#include <vector>

namespace reze::nextclient {
namespace {

struct PlayerSlotState {
    reze::engine::NextClientInfo info{};
    bool inServer = false;
    bool pendingReady = false;
    bool readyEmitted = false;
    uint64_t sentManifestGen = 0;
};

struct PrivateAssetEntry {
    bool replace = false;
    std::string origPath;
    std::string nclPath;
    uint32_t crc32 = 0;
    uint64_t fileSize = 0;
};

IRehldsHookchains* g_Hookchains = nullptr;
const RehldsFuncs_t* g_Funcs = nullptr;
bool g_HookRegistered = false;

int g_SandboxCvarMsgId = 0;
int g_HudSpriteMsgId = 0;

std::array<PlayerSlotState, reze::kMaxPlayers + 1> g_Slots{};
std::vector<PrivateAssetEntry> g_PrivateAssets;
uint64_t g_ManifestGen = 0;
std::string g_ManifestCstrikeDir;

int ResolvePlayerId(IGameClient* client) {
    if (!client) return -1;
    const int id = client->GetId() + 1;
    if (id >= 1 && id <= reze::kMaxPlayers) return id;
    return reze::plugin_bridge::GetEdictIndexSafe(client->GetEdict());
}

edict_t* ResolveHumanEdictForMsg(int playerId) {
    if (!reze::engine::IsPlayerConnected(playerId) ||
        reze::engine::IsPlayerBot(playerId) ||
        reze::engine::IsPlayerHltv(playerId)) {
        return nullptr;
    }
    if (!g_engfuncs.pfnPEntityOfEntIndex || !g_engfuncs.pfnMessageBegin ||
        !g_engfuncs.pfnWriteByte || !g_engfuncs.pfnWriteString || !g_engfuncs.pfnMessageEnd) {
        return nullptr;
    }
    edict_t* e = g_engfuncs.pfnPEntityOfEntIndex(playerId);
    if (!e || e->free || !e->pvPrivateData) return nullptr;
    return e;
}

int RegisterOrLookupUserMsg(const char* name) {
    int id = 0;
    if (gpMetaUtilFuncs && gpMetaUtilFuncs->pfnGetUserMsgID) {
        id = GET_USER_MSG_ID(PLID, name, nullptr);
    }
    if (id <= 0 && g_engfuncs.pfnRegUserMsg) {
        id = g_engfuncs.pfnRegUserMsg(name, -1);
    }
    return (id > 0) ? id : 0;
}

void MaybeSendPrivatePrecache(int playerId) {
    if (playerId < 1 || playerId > reze::kMaxPlayers) return;
    if (g_PrivateAssets.empty() || g_ManifestGen == 0) return;

    auto& slot = g_Slots[playerId];
    if (!slot.info.active || !slot.inServer) return;
    if (!IsVersionAtLeast(slot.info, 2, 4, 0)) return;
    if (slot.sentManifestGen == g_ManifestGen) return;

    edict_t* e = ResolveHumanEdictForMsg(playerId);
    if (!e) return;

    g_engfuncs.pfnMessageBegin(MSG_ONE, kSvcStuffText, nullptr, e);
    g_engfuncs.pfnWriteString(kPrivateStuffTextCmd);
    g_engfuncs.pfnMessageEnd();
    slot.sentManifestGen = g_ManifestGen;
}

void EmitReadyIfInServer(int playerId) {
    if (playerId < 1 || playerId > reze::kMaxPlayers) return;
    auto& slot = g_Slots[playerId];
    if (!slot.info.active) return;
    if (!slot.inServer) {
        slot.pendingReady = true;
        return;
    }

    MaybeSendPrivatePrecache(playerId);
    slot.pendingReady = false;
    if (!slot.readyEmitted) {
        slot.readyEmitted = true;
        reze::events::OnNextClientReady(
            playerId,
            slot.info.version.c_str(),
            slot.info.verified,
            slot.info.platform.c_str());
    }
}

void ApplyDeclaredVersion(int playerId, std::string_view rawVersion) {
    if (playerId < 1 || playerId > reze::kMaxPlayers) return;
    auto& slot = g_Slots[playerId];
    slot.info.active = true;

    int maj = 0, min = 0, pat = 0;
    if (ParseSemVer(rawVersion, maj, min, pat)) {
        slot.info.version.assign(rawVersion.data(), rawVersion.size());
        slot.info.major = maj;
        slot.info.minor = min;
        slot.info.patch = pat;
    } else if (!rawVersion.empty()) {
        slot.info.version.assign(rawVersion.data(), rawVersion.size());
    } else if (slot.info.version.empty()) {
        slot.info.version = "2.4.0";
        slot.info.major = 2;
        slot.info.minor = 4;
        slot.info.patch = 0;
    }
    EmitReadyIfInServer(playerId);
}

void ApplyVerificationRequest(int playerId, std::string_view keyVersion) {
    if (playerId < 1 || playerId > reze::kMaxPlayers) return;
    auto& slot = g_Slots[playerId];
    slot.info.active = true;

    if (slot.info.version.empty()) {
        if (keyVersion.empty()) {
            slot.info.version = "2.3.0";
            slot.info.major = 2;
            slot.info.minor = 3;
            slot.info.patch = 0;
        } else {
            slot.info.version.assign(keyVersion.data(), keyVersion.size());
            int maj = 0, min = 0, pat = 0;
            if (ParseSemVer(keyVersion, maj, min, pat)) {
                slot.info.major = maj;
                slot.info.minor = min;
                slot.info.patch = pat;
            }
        }
    }
    EmitReadyIfInServer(playerId);
}

void ApplyClientPlatform(int playerId, int platByte) {
    if (playerId < 1 || playerId > reze::kMaxPlayers) return;
    auto& slot = g_Slots[playerId];
    if (platByte == 0) {
        slot.info.platform = "windows";
    } else if (platByte == 1) {
        slot.info.platform = "linux";
    }
}

void HandleNclmOpcode(int playerId, uint8_t nclmOp, int* pBadRead, int remainingBytes) {
    if (!g_Funcs || !pBadRead) return;
    switch (nclmOp) {
        case c2s::kDeclareVersionRequest: {
            std::string verStr;
            if (remainingBytes != 0) {
                const char* raw = g_Funcs->MSG_ReadString();
                if (*pBadRead != 0) return;
                if (raw) verStr = raw;
            }
            if (playerId >= 1) ApplyDeclaredVersion(playerId, verStr);
            break;
        }
        case c2s::kVerificationRequest: {
            std::string keyVer;
            if (remainingBytes != 0) {
                const char* raw = g_Funcs->MSG_ReadString();
                if (*pBadRead != 0) return;
                if (raw) keyVer = raw;
            }
            if (playerId >= 1) ApplyVerificationRequest(playerId, keyVer);
            break;
        }
        case c2s::kClientPlatform: {
            if (remainingBytes == 0) break;
            const int platByte = g_Funcs->MSG_ReadByte();
            if (*pBadRead != 0) return;
            if (playerId >= 1) ApplyClientPlatform(playerId, platByte);
            break;
        }
        case c2s::kVerificationResponse:
        case c2s::kHardwareId:
        default:
            break;
    }
}

void Hook_HandleNetCommand(IRehldsHook_HandleNetCommand* chain, IGameClient* client, uint8 opcode) {
    if (opcode != kClcNclMessage || !g_Funcs ||
        !g_Funcs->GetMsgReadCount || !g_Funcs->GetMsgBadRead ||
        !g_Funcs->MSG_ReadLong || !g_Funcs->MSG_ReadByte || !g_Funcs->MSG_ReadString) {
        chain->callNext(client, opcode);
        return;
    }

    int* pReadCount = g_Funcs->GetMsgReadCount();
    int* pBadRead = g_Funcs->GetMsgBadRead();
    if (!pReadCount || !pBadRead) {
        chain->callNext(client, opcode);
        return;
    }

    const int savedReadCount = *pReadCount;
    const uint32_t header = static_cast<uint32_t>(g_Funcs->MSG_ReadLong());
    if (*pBadRead != 0 || (header != kNclmHeader && header != kNclmHeaderOld)) {
        *pBadRead = FALSE;
        *pReadCount = savedReadCount;
        chain->callNext(client, opcode);
        return;
    }

    const int playerId = ResolvePlayerId(client);
    const bool validHuman =
        (client != nullptr) && !client->IsFakeClient() && !client->IsProxy() &&
        playerId >= 1 && playerId <= reze::kMaxPlayers;
    const int targetId = validHuman ? playerId : -1;

    if (header == kNclmHeader) {
        const int32_t msgSize = static_cast<int32_t>(g_Funcs->MSG_ReadLong());
        const uint8_t nclmOp = static_cast<uint8_t>(g_Funcs->MSG_ReadByte());
        if (*pBadRead != 0) return;

        int payloadSize = (msgSize > 5) ? (msgSize - 5) : 0;
        // Clamp to the bytes actually buffered BEFORE any arithmetic: msgSize
        // is untrusted remote data, and *pReadCount + payloadSize would
        // overflow signed 32-bit ints for large msgSize values.
        if (g_Funcs->GetNetMessage) {
            if (sizebuf_t* netMsg = g_Funcs->GetNetMessage()) {
                const int avail = std::max(0, netMsg->cursize - *pReadCount);
                payloadSize = std::min(payloadSize, avail);
            }
        }
        const int fullEnd = *pReadCount + payloadSize;

        HandleNclmOpcode(targetId, nclmOp, pBadRead, payloadSize);

        if (*pReadCount < fullEnd) {
            *pReadCount = fullEnd;
        }
        return;
    }

    // Legacy NCLM_HEADER_OLD ('ncla') framing without msgSize prefix.
    const uint8_t nclmOp = static_cast<uint8_t>(g_Funcs->MSG_ReadByte());
    if (*pBadRead != 0) return;

    HandleNclmOpcode(targetId, nclmOp, pBadRead, -1);
    if (nclmOp != c2s::kVerificationRequest &&
        nclmOp != c2s::kDeclareVersionRequest &&
        nclmOp != c2s::kClientPlatform &&
        g_Funcs->GetNetMessage) {
        if (sizebuf_t* netMsg = g_Funcs->GetNetMessage()) {
            if (*pReadCount < netMsg->cursize) {
                *pReadCount = netMsg->cursize;
            }
        }
    }
}

void TryUserInfoFallback(int playerId, PlayerSlotState& slot) {
    if (slot.info.active) return;
    if (!g_engfuncs.pfnPEntityOfEntIndex || !g_engfuncs.pfnGetInfoKeyBuffer ||
        !g_engfuncs.pfnInfoKeyValue) {
        return;
    }
    edict_t* e = g_engfuncs.pfnPEntityOfEntIndex(playerId);
    if (!e || e->free) return;
    char* infoBuf = g_engfuncs.pfnGetInfoKeyBuffer(e);
    if (!infoBuf) return;

    auto readKey = [&](const char* key) -> std::string {
        const char* raw = g_engfuncs.pfnInfoKeyValue(infoBuf, const_cast<char*>(key));
        return (raw && raw[0]) ? std::string(raw) : std::string();
    };
    auto isFalsy = [](std::string_view v) {
        return v.empty() || v == "0" || v == "false" || v == "FALSE";
    };

    std::string val = readKey("ncl_ver");
    if (isFalsy(val)) {
        val = readKey("_ncl");
    }
    if (isFalsy(val)) return;

    slot.info.active = true;
    slot.info.verified = false;
    int maj = 0, min = 0, pat = 0;
    if (ParseSemVer(val, maj, min, pat)) {
        slot.info.version = val;
        slot.info.major = maj;
        slot.info.minor = min;
        slot.info.patch = pat;
    } else {
        slot.info.version = "2.3.0";
        slot.info.major = 2;
        slot.info.minor = 3;
        slot.info.patch = 0;
    }
    slot.pendingReady = true;
}

bool WriteManifestAtomically(const std::filesystem::path& manifestPath, const std::string& content) {
    std::error_code ec;
    if (std::filesystem::is_symlink(manifestPath, ec)) return false;
    if (std::filesystem::is_directory(manifestPath, ec)) return false;
    std::filesystem::create_directories(manifestPath.parent_path(), ec);

    std::filesystem::path tmpPath = manifestPath;
    tmpPath += ".tmp";
    if (std::filesystem::is_symlink(tmpPath, ec)) return false;

    {
        std::ofstream out(tmpPath, std::ios::binary | std::ios::trunc);
        if (!out.is_open()) return false;
        out.write(content.data(), static_cast<std::streamsize>(content.size()));
        out.flush();
        if (!out.good()) {
            out.close();
            std::filesystem::remove(tmpPath, ec);
            return false;
        }
    }

    std::filesystem::rename(tmpPath, manifestPath, ec);
    if (ec) {
        std::filesystem::remove(tmpPath, ec);
        return false;
    }
    return true;
}

bool IsPlayerNextClient(int id) {
    if (id < 1 || id > reze::kMaxPlayers) return false;
    return g_Slots[id].info.active;
}

} // namespace

void Init(IRehldsHookchains* hookchains, const RehldsFuncs_t* funcs) {
    g_Hookchains = hookchains;
    g_Funcs = funcs;
    if (g_Hookchains && !g_HookRegistered) {
        if (auto* reg = g_Hookchains->HandleNetCommand()) {
            reg->registerHook(&Hook_HandleNetCommand);
            g_HookRegistered = true;
        }
    }
}

void Shutdown(IRehldsHookchains* hookchains) {
    if (g_HookRegistered && hookchains) {
        if (auto* reg = hookchains->HandleNetCommand()) {
            reg->unregisterHook(&Hook_HandleNetCommand);
        }
    }
    g_HookRegistered = false;
    g_Hookchains = nullptr;
    g_Funcs = nullptr;
    OnServerDeactivate();
    g_SandboxCvarMsgId = 0;
    g_HudSpriteMsgId = 0;
}

void OnServerActivate() {
    g_SandboxCvarMsgId = RegisterOrLookupUserMsg("SandboxCvar");
    g_HudSpriteMsgId = RegisterOrLookupUserMsg("HudSprite");
}

void OnServerDeactivate() {
    for (auto& slot : g_Slots) {
        slot = {};
    }
    g_PrivateAssets.clear();
    g_ManifestGen = 0;
    if (!g_ManifestCstrikeDir.empty()) {
        std::error_code ec;
        const std::filesystem::path manifestPath =
            std::filesystem::path(g_ManifestCstrikeDir) / kPrivateManifestRelPath;
        if (!std::filesystem::is_symlink(manifestPath, ec) &&
            std::filesystem::is_regular_file(manifestPath, ec)) {
            std::filesystem::remove(manifestPath, ec);
        }
        g_ManifestCstrikeDir.clear();
    }
}

void OnClientPutInServer(int playerId) {
    if (playerId < 1 || playerId > reze::kMaxPlayers) return;
    if (reze::engine::IsPlayerBot(playerId) || reze::engine::IsPlayerHltv(playerId)) return;

    auto& slot = g_Slots[playerId];
    slot.inServer = true;
    TryUserInfoFallback(playerId, slot);
    if (slot.info.active && slot.pendingReady) {
        EmitReadyIfInServer(playerId);
    } else if (slot.info.active) {
        MaybeSendPrivatePrecache(playerId);
    }
}

void OnClientDisconnect(int playerId) {
    if (playerId < 1 || playerId > reze::kMaxPlayers) return;
    g_Slots[playerId] = {};
}

bool RegisterPrivateAsset(
    const std::string& cstrikeDir,
    const std::string& origPath,
    const std::string& nclPath,
    bool replace) {
    if (cstrikeDir.empty()) return false;
    if (!IsValidRelativeAssetPath(origPath) || !IsValidRelativeAssetPath(nclPath)) {
        return false;
    }

    const std::filesystem::path baseDir(cstrikeDir);
    const std::filesystem::path assetPath = baseDir / nclPath;
    std::error_code ec;
    if (!std::filesystem::is_regular_file(assetPath, ec)) return false;

    std::ifstream in(assetPath, std::ios::binary | std::ios::ate);
    if (!in.is_open()) return false;
    const std::streamsize rawSize = in.tellg();
    if (rawSize <= 0) return false;
    in.seekg(0, std::ios::beg);

    std::vector<uint8_t> bytes(static_cast<size_t>(rawSize));
    if (!in.read(reinterpret_cast<char*>(bytes.data()), rawSize)) return false;

    const uint32_t crc32 = ComputeCrc32(bytes.data(), bytes.size());
    const uint64_t fileSize = static_cast<uint64_t>(bytes.size());

    auto prevAssets = g_PrivateAssets;
    bool updated = false;
    for (auto& entry : g_PrivateAssets) {
        if (entry.origPath == origPath && entry.nclPath == nclPath) {
            entry.replace = replace;
            entry.crc32 = crc32;
            entry.fileSize = fileSize;
            updated = true;
            break;
        }
    }
    if (!updated) {
        g_PrivateAssets.push_back(PrivateAssetEntry{replace, origPath, nclPath, crc32, fileSize});
    }

    std::string manifestText;
    for (const auto& entry : g_PrivateAssets) {
        manifestText.append(FormatPrivatePrecacheLine(
            entry.replace, entry.origPath, entry.nclPath, entry.crc32, entry.fileSize));
        manifestText.push_back('\n');
    }

    const std::filesystem::path manifestPath = baseDir / kPrivateManifestRelPath;
    if (!WriteManifestAtomically(manifestPath, manifestText)) {
        g_PrivateAssets = std::move(prevAssets);
        return false;
    }

    g_ManifestCstrikeDir = cstrikeDir;
    ++g_ManifestGen;
    const int maxClients = gpGlobals ? std::min(gpGlobals->maxClients, reze::kMaxPlayers) : reze::kMaxPlayers;
    for (int id = 1; id <= maxClients; ++id) {
        MaybeSendPrivatePrecache(id);
    }
    return true;
}

} // namespace reze::nextclient

namespace reze::engine {

bool IsNextClient(int id) {
    return reze::nextclient::IsPlayerNextClient(id);
}

NextClientInfo GetNextClientInfo(int id) {
    if (id < 1 || id > kMaxPlayers) return {};
    return reze::nextclient::g_Slots[id].info;
}

bool SendSandboxCvars(int playerId, const std::vector<std::pair<std::string, std::string>>& cvars) {
    if (!reze::nextclient::IsPlayerNextClient(playerId) || reze::nextclient::g_SandboxCvarMsgId <= 0) {
        return false;
    }
    edict_t* e = reze::nextclient::ResolveHumanEdictForMsg(playerId);
    if (!e) return false;

    // Chunk the (cvarId, value) list into self-contained UserMsg packets of at
    // most kMaxPacketBytes: an oversized message can make PF_MessageEnd_I
    // Sys_Error. Each packet repeats the leading 255 sentinel so every chunk
    // parses exactly like the legacy single packet. An entry whose id byte +
    // string + NUL would exceed kMaxEntryBytes is skipped rather than split.
    constexpr int kMaxPacketBytes = 192;
    constexpr int kMaxEntryBytes = 189;

    bool sentAny = false;
    bool packetOpen = false;
    int packetBytes = 0;

    auto beginPacket = [&]() {
        g_engfuncs.pfnMessageBegin(MSG_ONE, reze::nextclient::g_SandboxCvarMsgId, nullptr, e);
        g_engfuncs.pfnWriteByte(255);
        packetBytes = 1;
        packetOpen = true;
    };
    auto endPacket = [&]() {
        if (packetOpen) {
            g_engfuncs.pfnMessageEnd();
            packetOpen = false;
        }
    };

    for (const auto& [name, value] : cvars) {
        const int cvarId = reze::nextclient::LookupSandboxCvarId(name);
        if (cvarId < 0) continue;
        // Wire cost: 1 id byte + string bytes + NUL terminator.
        const int entryBytes = 2 + static_cast<int>(value.size());
        if (entryBytes > kMaxEntryBytes) continue;
        if (!packetOpen || packetBytes + entryBytes > kMaxPacketBytes) {
            endPacket();
            beginPacket();
        }
        g_engfuncs.pfnWriteByte(static_cast<uint8_t>(cvarId));
        g_engfuncs.pfnWriteString(value.c_str());
        packetBytes += entryBytes;
        sentAny = true;
    }
    endPacket();
    return sentAny;
}

bool SendHudSprite(int playerId, const NextClientHudSprite& spec) {
    if (!reze::nextclient::IsPlayerNextClient(playerId) || reze::nextclient::g_HudSpriteMsgId <= 0) {
        return false;
    }
    if (spec.sprite.empty() || spec.channel < 0 || spec.channel > 255) {
        return false;
    }
    edict_t* e = reze::nextclient::ResolveHumanEdictForMsg(playerId);
    if (!e || !g_engfuncs.pfnWriteShort || !g_engfuncs.pfnWriteLong) {
        return false;
    }

    auto floatBits = [](float f) -> int32_t {
        int32_t out = 0;
        std::memcpy(&out, &f, sizeof(out));
        return out;
    };

    // Cap the sprite path so the fixed-field payload plus string stays inside
    // the GoldSrc UserMsg budget and PF_MessageEnd_I cannot Sys_Error.
    std::string sprite = spec.sprite;
    if (sprite.size() > 140) sprite.resize(140);

    g_engfuncs.pfnMessageBegin(MSG_ONE, reze::nextclient::g_HudSpriteMsgId, nullptr, e);
    g_engfuncs.pfnWriteByte(spec.channel);
    g_engfuncs.pfnWriteString(sprite.c_str());
    g_engfuncs.pfnWriteByte(0);
    g_engfuncs.pfnWriteByte(spec.r);
    g_engfuncs.pfnWriteByte(spec.g);
    g_engfuncs.pfnWriteByte(spec.b);
    g_engfuncs.pfnWriteByte(spec.alpha);
    g_engfuncs.pfnWriteShort(std::clamp(spec.frame, -32768, 32767));
    g_engfuncs.pfnWriteLong(floatBits(spec.frameRate));
    g_engfuncs.pfnWriteLong(floatBits(spec.inTime));
    g_engfuncs.pfnWriteLong(floatBits(spec.holdTime));
    g_engfuncs.pfnWriteLong(floatBits(spec.outTime));
    g_engfuncs.pfnWriteLong(floatBits(spec.x));
    g_engfuncs.pfnWriteLong(floatBits(spec.y));
    g_engfuncs.pfnWriteShort(std::clamp(spec.rectLeft, -32768, 32767));
    g_engfuncs.pfnWriteShort(std::clamp(spec.rectTop, -32768, 32767));
    g_engfuncs.pfnWriteShort(std::clamp(spec.rectRight, -32768, 32767));
    g_engfuncs.pfnWriteShort(std::clamp(spec.rectBottom, -32768, 32767));
    g_engfuncs.pfnWriteLong(floatBits(spec.scaleX));
    g_engfuncs.pfnWriteLong(floatBits(spec.scaleY));
    g_engfuncs.pfnWriteByte(std::clamp(spec.renderMode, 0, 255));
    g_engfuncs.pfnMessageEnd();
    return true;
}

bool ClearHudSprite(int playerId, int channel) {
    if (!reze::nextclient::IsPlayerNextClient(playerId) || reze::nextclient::g_HudSpriteMsgId <= 0) {
        return false;
    }
    if (channel < 0 || channel > 255) {
        return false;
    }
    edict_t* e = reze::nextclient::ResolveHumanEdictForMsg(playerId);
    if (!e) return false;

    g_engfuncs.pfnMessageBegin(MSG_ONE, reze::nextclient::g_HudSpriteMsgId, nullptr, e);
    g_engfuncs.pfnWriteByte(channel);
    g_engfuncs.pfnWriteString("");
    g_engfuncs.pfnMessageEnd();
    return true;
}

bool RegisterNextClientAsset(const char* origPath, const char* nclPath, bool replace) {
    if (!origPath || !nclPath) return false;
    return reze::nextclient::RegisterPrivateAsset(GetCstrikeDir(), origPath, nclPath, replace);
}

NextClientStats GetNextClientStats() {
    NextClientStats st{};
    const int maxClients = gpGlobals ? std::min(gpGlobals->maxClients, kMaxPlayers) : kMaxPlayers;
    for (int id = 1; id <= maxClients; ++id) {
        if (reze::nextclient::g_Slots[id].info.active && IsPlayerConnected(id)) {
            ++st.activeClients;
        }
    }
    st.sandboxCvarMsgId = reze::nextclient::g_SandboxCvarMsgId;
    st.hudSpriteMsgId = reze::nextclient::g_HudSpriteMsgId;
    st.privateAssets = static_cast<int>(reze::nextclient::g_PrivateAssets.size());
    return st;
}

} // namespace reze::engine

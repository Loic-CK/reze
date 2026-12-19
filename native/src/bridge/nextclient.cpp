#include "bridge/nextclient_internal.h"

#include <algorithm>
#include <string>
#include <utility>
#include <vector>

namespace reze::nextclient {

namespace detail {
std::array<PlayerSlotState, reze::kMaxPlayers + 1> g_Slots{};
int g_SandboxCvarMsgId = 0;
int g_HudSpriteMsgId = 0;
} // namespace detail

namespace {

using detail::g_HudSpriteMsgId;
using detail::g_SandboxCvarMsgId;
using detail::g_Slots;
using detail::PlayerSlotState;

IRehldsHookchains* g_Hookchains = nullptr;
const RehldsFuncs_t* g_Funcs = nullptr;
bool g_HookRegistered = false;
bool g_SendServerinfoHooked = false;
bool g_ClientConnectedHooked = false;
bool g_DropClientHooked = false;

PublicKeyStore g_KeyStore{};

int ResolvePlayerId(IGameClient* client) {
    if (!client) return -1;
    const int id = client->GetId() + 1;
    if (id >= 1 && id <= reze::kMaxPlayers) return id;
    return reze::plugin_bridge::GetEdictIndexSafe(client->GetEdict());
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

void EmitReadyIfInServer(int playerId) {
    if (playerId < 1 || playerId > reze::kMaxPlayers) return;
    auto& slot = g_Slots[playerId];
    if (!slot.info.active) return;
    if (!slot.inServer) {
        slot.pendingReady = true;
        return;
    }

    detail::MaybeSendPrivatePrecache(playerId);
    slot.pendingReady = false;
    const bool upgradedToVerified = slot.info.verified && !slot.readyEmittedVerified;
    if (!slot.readyEmitted || upgradedToVerified) {
        slot.readyEmitted = true;
        slot.readyEmittedVerified = slot.info.verified;
        reze::events::OnNextClientReady(
            playerId,
            slot.info.version.c_str(),
            slot.info.verified,
            slot.info.platform.c_str(),
            slot.info.hwid.c_str());
    }
}

void EmitHwidIfInServer(int playerId) {
    if (playerId < 1 || playerId > reze::kMaxPlayers) return;
    auto& slot = g_Slots[playerId];
    if (slot.info.hwid.empty()) return;
    if (!slot.inServer) {
        slot.pendingHwid = true;
        return;
    }
    slot.pendingHwid = false;
    if (!slot.hwidEmitted) {
        slot.hwidEmitted = true;
        reze::events::OnNextClientHwid(playerId, slot.info.hwid.c_str());
    }
}

std::string SanitizeLogToken(std::string_view raw, size_t maxLen = 48u) {
    std::string out;
    out.reserve(std::min(raw.size(), maxLen));
    for (char ch : raw) {
        if (out.size() >= maxLen) break;
        const unsigned char c = static_cast<unsigned char>(ch);
        if ((c >= 'A' && c <= 'Z') ||
            (c >= 'a' && c <= 'z') ||
            (c >= '0' && c <= '9') ||
            c == '.' || c == '_' || c == '+' || c == '-') {
            out.push_back(static_cast<char>(c));
        }
    }
    return out;
}

void SetParsedVersion(
    reze::engine::NextClientInfo& info,
    std::string_view rawVersion,
    const char* fallbackVer,
    int fbMaj,
    int fbMin,
    int fbPat) {
    int maj = 0, min = 0, pat = 0;
    const std::string safeVersion = SanitizeLogToken(rawVersion);
    if (ParseSemVer(rawVersion, maj, min, pat)) {
        info.version = safeVersion.empty() ? std::string(fallbackVer) : safeVersion;
        info.major = maj;
        info.minor = min;
        info.patch = pat;
    } else if (!safeVersion.empty()) {
        info.version = safeVersion;
    } else if (info.version.empty()) {
        info.version = fallbackVer;
        info.major = fbMaj;
        info.minor = fbMin;
        info.patch = fbPat;
    }
}

void SendPendingServerPackets(IGameClient* client, PlayerSlotState& slot) {
    if (!client || !g_Funcs || !g_Funcs->MSG_WriteBuf) return;
    const bool sendHello = slot.pendingServerHello && !slot.serverHelloSent;
    const bool sendChallenge = slot.verification.hasEncrypted;
    if (!sendHello && !sendChallenge) return;

    INetChan* chan = client->GetNetChan();
    sizebuf_t* msgBuf = chan ? chan->GetMessageBuf() : nullptr;
    if (!msgBuf) return;

    std::vector<uint8_t> hello;
    std::vector<uint8_t> challenge;
    if (sendHello) {
        hello = EncodeNclmServerHello(kServerHelloVersion);
    }
    if (sendChallenge) {
        challenge = EncodeNclmServerPacket(
            s2c::kVerificationPayload,
            slot.verification.encrypted.data(),
            slot.verification.encrypted.size());
    }

    const int needed = static_cast<int>(hello.size() + challenge.size());
    const int avail = msgBuf->maxsize - msgBuf->cursize;
    if (needed <= avail) {
        if (!hello.empty()) {
            g_Funcs->MSG_WriteBuf(msgBuf, static_cast<int>(hello.size()), const_cast<uint8_t*>(hello.data()));
            slot.serverHelloSent = true;
            slot.pendingServerHello = false;
        }
        if (!challenge.empty()) {
            g_Funcs->MSG_WriteBuf(msgBuf, static_cast<int>(challenge.size()), const_cast<uint8_t*>(challenge.data()));
        }
    }
    if (sendChallenge) {
        slot.verification.encrypted.fill(0u);
        slot.verification.hasEncrypted = false;
    }
}

void ApplyDeclaredVersion(IGameClient* client, int playerId, std::string_view rawVersion) {
    if (playerId < 1 || playerId > reze::kMaxPlayers) return;
    auto& slot = g_Slots[playerId];
    slot.info.active = true;
    SetParsedVersion(slot.info, rawVersion, "2.4.0", 2, 4, 0);
    // Still advertise SERVER_HELLO so unsigned/preview NextClient builds report CLIENT_PLATFORM.
    slot.pendingServerHello = true;
    if (slot.serverInfoSent) {
        SendPendingServerPackets(client, slot);
    }
    char buf[160];
    std::snprintf(
        buf, sizeof(buf),
        "[ReZE NextClient] #%d declared v%s without RSA verificator (verified=no).",
        playerId, slot.info.version.c_str());
    reze::engine::LogInfo(buf);
    EmitReadyIfInServer(playerId);
}

void ApplyVerificationRequest(IGameClient* client, int playerId, std::string_view keyVersion) {
    if (playerId < 1 || playerId > reze::kMaxPlayers) return;
    auto& slot = g_Slots[playerId];
    if (slot.verification.hasNonce) return;

    VerificationChallenge ch{};
    if (!g_KeyStore.CreateChallenge(keyVersion, ch)) {
        const std::string safeKey = SanitizeLogToken(keyVersion, 48u);
        char buf[160];
        std::snprintf(
            buf, sizeof(buf),
            "[ReZE NextClient] #%d requested unknown/invalid RSA key '%s' (verified=no).",
            playerId, safeKey.c_str());
        reze::engine::LogInfo(buf);
        return;
    }
    slot.verification = std::move(ch);
    slot.pendingServerHello = true;
    if (slot.serverInfoSent) {
        SendPendingServerPackets(client, slot);
    }
}

void ApplyVerificationResponse(
    int playerId,
    std::string_view clientVersion,
    const uint8_t* received,
    size_t receivedLen) {
    if (playerId < 1 || playerId > reze::kMaxPlayers) return;
    auto& slot = g_Slots[playerId];
    if (!slot.verification.hasNonce || slot.verification.verified) return;
    if (!g_KeyStore.ValidateChallengeResponse(slot.verification, received, receivedLen)) {
        char buf[160];
        std::snprintf(
            buf, sizeof(buf),
            "[ReZE NextClient] #%d RSA challenge mismatch for key '%s' (verified=no).",
            playerId, slot.verification.keyVersion.c_str());
        reze::engine::LogInfo(buf);
        return;
    }

    slot.verification.verified = true;
    slot.info.active = true;
    slot.info.verified = true;
    SetParsedVersion(slot.info, clientVersion, "2.3.0", 2, 3, 0);
    char buf[160];
    std::snprintf(
        buf, sizeof(buf),
        "[ReZE NextClient] #%d verified v%s via %s.",
        playerId, slot.info.version.c_str(), slot.verification.keyVersion.c_str());
    reze::engine::LogInfo(buf);
    EmitReadyIfInServer(playerId);
}

void ApplyHardwareId(int playerId, const uint8_t* signature, size_t signatureLen) {
    if (playerId < 1 || playerId > reze::kMaxPlayers) return;
    auto& slot = g_Slots[playerId];
    if (!slot.verification.verified || !slot.info.hwid.empty()) return;

    std::string hwid;
    if (!g_KeyStore.RecoverHwid(slot.verification, signature, signatureLen, hwid)) {
        return;
    }
    slot.info.hwid = std::move(hwid);
    EmitHwidIfInServer(playerId);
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

bool HasUnreadBytes(const int* pReadCount, int fullEnd, size_t needed) {
    if (!pReadCount) return false;
    if (fullEnd >= 0) {
        if (*pReadCount > fullEnd) return false;
        if (static_cast<size_t>(fullEnd - *pReadCount) < needed) return false;
    }
    if (g_Funcs && g_Funcs->GetNetMessage) {
        if (sizebuf_t* netMsg = g_Funcs->GetNetMessage()) {
            if (*pReadCount > netMsg->cursize) return false;
            if (static_cast<size_t>(netMsg->cursize - *pReadCount) < needed) return false;
        }
    }
    return true;
}

void HandleNclmOpcode(
    IGameClient* client,
    int playerId,
    uint8_t nclmOp,
    int* pReadCount,
    int* pBadRead,
    int remainingBytes,
    int fullEnd) {
    if (!g_Funcs || !pBadRead) return;
    switch (nclmOp) {
        case c2s::kDeclareVersionRequest: {
            std::string verStr;
            if (remainingBytes != 0) {
                const char* raw = g_Funcs->MSG_ReadString();
                if (*pBadRead != 0) return;
                if (raw) verStr = raw;
            }
            if (playerId >= 1) ApplyDeclaredVersion(client, playerId, verStr);
            break;
        }
        case c2s::kVerificationRequest: {
            std::string keyVer;
            if (remainingBytes != 0) {
                const char* raw = g_Funcs->MSG_ReadString();
                if (*pBadRead != 0) return;
                if (raw) keyVer = raw;
            }
            if (playerId >= 1) ApplyVerificationRequest(client, playerId, keyVer);
            break;
        }
        case c2s::kVerificationResponse: {
            if (!g_Funcs->MSG_ReadBuf || remainingBytes == 0) break;
            const char* rawVer = g_Funcs->MSG_ReadString();
            if (*pBadRead != 0) return;
            const std::string clientVer = rawVer ? std::string(rawVer) : std::string();
            if (!HasUnreadBytes(pReadCount, fullEnd, kVerifPayloadBytes)) return;
            uint8_t received[kVerifPayloadBytes]{};
            g_Funcs->MSG_ReadBuf(static_cast<int>(kVerifPayloadBytes), received);
            if (*pBadRead != 0) return;
            // NextClient pads legacy 'ncla' VERIFICATION_RESPONSE to 256 bytes (196 nonce + 60 zero bytes)
            // right before HARDWARE_ID in the same netchan message; consume those 60 zero bytes cleanly.
            constexpr size_t kTrailPad = kVerifPayloadPaddedBytes - kVerifPayloadBytes;
            if (fullEnd < 0 && g_Funcs->GetNetMessage && HasUnreadBytes(pReadCount, fullEnd, kTrailPad)) {
                if (sizebuf_t* netMsg = g_Funcs->GetNetMessage(); netMsg && netMsg->data) {
                    const uint8_t* ptr = netMsg->data + *pReadCount;
                    bool allZero = true;
                    for (size_t i = 0; i < kTrailPad; ++i) {
                        if (ptr[i] != 0x00u) {
                            allZero = false;
                            break;
                        }
                    }
                    if (allZero) {
                        *pReadCount += static_cast<int>(kTrailPad);
                    }
                }
            }
            if (playerId >= 1) ApplyVerificationResponse(playerId, clientVer, received, sizeof(received));
            break;
        }
        case c2s::kHardwareId: {
            if (!g_Funcs->MSG_ReadBuf) break;
            if (remainingBytes != static_cast<int>(kHwidSignatureBytes)) break;
            if (!HasUnreadBytes(pReadCount, fullEnd, kHwidSignatureBytes)) return;
            uint8_t signature[kHwidSignatureBytes]{};
            g_Funcs->MSG_ReadBuf(static_cast<int>(kHwidSignatureBytes), signature);
            if (*pBadRead != 0) return;
            if (playerId >= 1) ApplyHardwareId(playerId, signature, sizeof(signature));
            break;
        }
        case c2s::kClientPlatform: {
            if (remainingBytes == 0) break;
            const int platByte = g_Funcs->MSG_ReadByte();
            if (*pBadRead != 0) return;
            if (playerId >= 1) ApplyClientPlatform(playerId, platByte);
            break;
        }
        default:
            break;
    }
}

void Hook_ClientConnected(IRehldsHook_ClientConnected* chain, IGameClient* client) {
    const int playerId = ResolvePlayerId(client);
    if (playerId >= 1 && playerId <= reze::kMaxPlayers) {
        g_Slots[playerId] = {};
    }
    chain->callNext(client);
}

void Hook_SV_SendServerinfo(IRehldsHook_SV_SendServerinfo* chain, sizebuf_t* msg, IGameClient* client) {
    const int playerId = ResolvePlayerId(client);
    if (client && !client->IsFakeClient() && !client->IsProxy() &&
        playerId >= 1 && playerId <= reze::kMaxPlayers) {
        auto& slot = g_Slots[playerId];
        SendPendingServerPackets(client, slot);
        slot.serverInfoSent = true;
    }
    chain->callNext(msg, client);
}

void Hook_SV_DropClient(IRehldsHook_SV_DropClient* chain, IGameClient* client, bool crash, const char* msg) {
    const int playerId = ResolvePlayerId(client);
    chain->callNext(client, crash, msg);
    if (playerId >= 1 && playerId <= reze::kMaxPlayers) {
        g_Slots[playerId] = {};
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
        if (g_Funcs->GetNetMessage) {
            if (sizebuf_t* netMsg = g_Funcs->GetNetMessage()) {
                const int avail = std::max(0, netMsg->cursize - *pReadCount);
                payloadSize = std::min(payloadSize, avail);
            }
        }
        const int fullEnd = *pReadCount + payloadSize;

        HandleNclmOpcode(client, targetId, nclmOp, pReadCount, pBadRead, payloadSize, fullEnd);

        if (*pReadCount < fullEnd) {
            *pReadCount = fullEnd;
        }
        return;
    }

    // Legacy NCLM_HEADER_OLD ('ncla') framing without msgSize prefix.
    const uint8_t nclmOp = static_cast<uint8_t>(g_Funcs->MSG_ReadByte());
    if (*pBadRead != 0) return;

    HandleNclmOpcode(client, targetId, nclmOp, pReadCount, pBadRead, -1, -1);
    if (nclmOp != c2s::kVerificationRequest &&
        nclmOp != c2s::kVerificationResponse &&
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
    slot.info.hwid.clear();
    SetParsedVersion(slot.info, val, "2.3.0", 2, 3, 0);
    slot.pendingReady = true;
}

} // namespace

void Init(IRehldsHookchains* hookchains, const RehldsFuncs_t* funcs) {
    g_Hookchains = hookchains;
    g_Funcs = funcs;
    if (!g_Hookchains) return;
    if (!g_HookRegistered) {
        if (auto* reg = g_Hookchains->HandleNetCommand()) {
            reg->registerHook(&Hook_HandleNetCommand);
            g_HookRegistered = true;
        }
    }
    if (!g_SendServerinfoHooked) {
        if (auto* reg = g_Hookchains->SV_SendServerinfo()) {
            reg->registerHook(&Hook_SV_SendServerinfo);
            g_SendServerinfoHooked = true;
        }
    }
    if (!g_ClientConnectedHooked) {
        if (auto* reg = g_Hookchains->ClientConnected()) {
            reg->registerHook(&Hook_ClientConnected);
            g_ClientConnectedHooked = true;
        }
    }
    if (!g_DropClientHooked) {
        if (auto* reg = g_Hookchains->SV_DropClient()) {
            reg->registerHook(&Hook_SV_DropClient);
            g_DropClientHooked = true;
        }
    }
}

void Shutdown(IRehldsHookchains* hookchains) {
    if (hookchains) {
        if (g_DropClientHooked) {
            if (auto* reg = hookchains->SV_DropClient()) reg->unregisterHook(&Hook_SV_DropClient);
        }
        if (g_ClientConnectedHooked) {
            if (auto* reg = hookchains->ClientConnected()) reg->unregisterHook(&Hook_ClientConnected);
        }
        if (g_SendServerinfoHooked) {
            if (auto* reg = hookchains->SV_SendServerinfo()) reg->unregisterHook(&Hook_SV_SendServerinfo);
        }
        if (g_HookRegistered) {
            if (auto* reg = hookchains->HandleNetCommand()) reg->unregisterHook(&Hook_HandleNetCommand);
        }
    }
    g_DropClientHooked = false;
    g_ClientConnectedHooked = false;
    g_SendServerinfoHooked = false;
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
    const std::string cstrikeDir = reze::engine::GetCstrikeDir();
    if (!cstrikeDir.empty()) {
        g_KeyStore.ReloadFromDirectory(cstrikeDir + "/addons/reze/configs/nextclient_pkeys");
    } else {
        g_KeyStore.LoadBuiltinKeys();
    }
}

void OnServerDeactivate() {
    for (auto& slot : g_Slots) {
        slot = {};
    }
    detail::ResetPrivatePrecacheState();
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
        detail::MaybeSendPrivatePrecache(playerId);
    }
    if (!slot.info.hwid.empty() && slot.pendingHwid) {
        EmitHwidIfInServer(playerId);
    }
}

void OnClientDisconnect(int playerId) {
    if (playerId < 1 || playerId > reze::kMaxPlayers) return;
    g_Slots[playerId] = {};
}

} // namespace reze::nextclient

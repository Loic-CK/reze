#pragma once

/**
 * Shared internal state between nextclient.cpp (ReHLDS protocol/handshake)
 * and nextclient_ui.cpp (private precache + UserMsg UI senders).
 */

#include "bridge/nextclient.h"
#include "bridge/nextclient_crypto.h"
#include "bridge/plugin_internal.h"

#include <array>
#include <cstdint>

namespace reze::nextclient::detail {

struct PlayerSlotState {
    reze::engine::NextClientInfo info{};
    VerificationChallenge verification{};
    bool inServer = false;
    bool serverInfoSent = false;
    bool pendingServerHello = false;
    bool serverHelloSent = false;
    bool pendingReady = false;
    bool readyEmitted = false;
    bool readyEmittedVerified = false;
    bool pendingHwid = false;
    bool hwidEmitted = false;
    uint64_t sentManifestGen = 0;
};

extern std::array<PlayerSlotState, reze::kMaxPlayers + 1> g_Slots;
extern int g_SandboxCvarMsgId;
extern int g_HudSpriteMsgId;

edict_t* ResolveHumanEdictForMsg(int playerId);
bool IsPlayerNextClient(int id);
void MaybeSendPrivatePrecache(int playerId);
void ResetPrivatePrecacheState();

} // namespace reze::nextclient::detail

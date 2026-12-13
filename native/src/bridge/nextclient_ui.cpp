#include "bridge/nextclient_internal.h"

#include <algorithm>
#include <cstring>
#include <filesystem>
#include <fstream>
#include <string>
#include <system_error>
#include <utility>
#include <vector>

namespace reze::nextclient {
namespace {

struct PrivateAssetEntry {
    bool replace = false;
    std::string origPath;
    std::string nclPath;
    uint32_t crc32 = 0;
    uint64_t fileSize = 0;
};

std::vector<PrivateAssetEntry> g_PrivateAssets;
uint64_t g_ManifestGen = 0;
std::string g_ManifestCstrikeDir;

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

} // namespace

namespace detail {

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

bool IsPlayerNextClient(int id) {
    if (id < 1 || id > reze::kMaxPlayers) return false;
    return g_Slots[id].info.active;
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

void ResetPrivatePrecacheState() {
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

} // namespace detail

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
        detail::MaybeSendPrivatePrecache(id);
    }
    return true;
}

} // namespace reze::nextclient

namespace reze::engine {

bool IsNextClient(int id) {
    return reze::nextclient::detail::IsPlayerNextClient(id);
}

NextClientInfo GetNextClientInfo(int id) {
    if (id < 1 || id > kMaxPlayers) return {};
    return reze::nextclient::detail::g_Slots[id].info;
}

bool SendSandboxCvars(int playerId, const std::vector<std::pair<std::string, std::string>>& cvars) {
    if (!reze::nextclient::detail::IsPlayerNextClient(playerId) ||
        reze::nextclient::detail::g_SandboxCvarMsgId <= 0) {
        return false;
    }
    edict_t* e = reze::nextclient::detail::ResolveHumanEdictForMsg(playerId);
    if (!e) return false;

    constexpr int kMaxPacketBytes = 192;
    constexpr int kMaxEntryBytes = 189;

    bool sentAny = false;
    bool packetOpen = false;
    int packetBytes = 0;

    auto beginPacket = [&]() {
        g_engfuncs.pfnMessageBegin(MSG_ONE, reze::nextclient::detail::g_SandboxCvarMsgId, nullptr, e);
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
    if (!reze::nextclient::detail::IsPlayerNextClient(playerId) ||
        reze::nextclient::detail::g_HudSpriteMsgId <= 0) {
        return false;
    }
    if (spec.sprite.empty() || spec.channel < 0 || spec.channel > 255) {
        return false;
    }
    edict_t* e = reze::nextclient::detail::ResolveHumanEdictForMsg(playerId);
    if (!e || !g_engfuncs.pfnWriteShort || !g_engfuncs.pfnWriteLong) {
        return false;
    }

    auto floatBits = [](float f) -> int32_t {
        int32_t out = 0;
        std::memcpy(&out, &f, sizeof(out));
        return out;
    };

    std::string sprite = spec.sprite;
    if (sprite.size() > 140) sprite.resize(140);

    g_engfuncs.pfnMessageBegin(MSG_ONE, reze::nextclient::detail::g_HudSpriteMsgId, nullptr, e);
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
    if (!reze::nextclient::detail::IsPlayerNextClient(playerId) ||
        reze::nextclient::detail::g_HudSpriteMsgId <= 0) {
        return false;
    }
    if (channel < 0 || channel > 255) {
        return false;
    }
    edict_t* e = reze::nextclient::detail::ResolveHumanEdictForMsg(playerId);
    if (!e) return false;

    g_engfuncs.pfnMessageBegin(MSG_ONE, reze::nextclient::detail::g_HudSpriteMsgId, nullptr, e);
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
        if (reze::nextclient::detail::g_Slots[id].info.active && IsPlayerConnected(id)) {
            ++st.activeClients;
        }
    }
    st.sandboxCvarMsgId = reze::nextclient::detail::g_SandboxCvarMsgId;
    st.hudSpriteMsgId = reze::nextclient::detail::g_HudSpriteMsgId;
    st.privateAssets = static_cast<int>(reze::nextclient::g_PrivateAssets.size());
    return st;
}

} // namespace reze::engine

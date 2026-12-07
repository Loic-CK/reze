#pragma once

/**
 * NextClient Progressive Enhancement Protocol & Private Precache Layer
 *
 * Implements wire-compatible NextClient detection (`clc_ncl_message`, `nclm`
 * and legacy `ncla` framing, plus userinfo fallback), `SandboxCvar` and
 * `HudSprite` UserMessages, and private precache manifest generation
 * (`gfx/reze_ncl_precache.txt` + `SVC_STUFFTEXT` notification).
 */

#include "../engine_api.h"

#include <array>
#include <cctype>
#include <cstddef>
#include <cstdint>
#include <cstdio>
#include <limits>
#include <string>
#include <string_view>

class IRehldsHookchains;
struct RehldsFuncs_t;

namespace reze::nextclient {

// ============================================================================
// Wire Protocol Constants (CS-NextClient/NextClientServerApi)
// ============================================================================

inline constexpr uint8_t kClcNclMessage = 3; // clc_stringcmd
inline constexpr uint32_t kNclmHeader = 0x6D6C636Eu;    // 'n','c','l','m' little-endian
inline constexpr uint32_t kNclmHeaderOld = 0x616C636Eu; // 'n','c','l','a' little-endian
inline constexpr int kSvcStuffText = 9;
inline constexpr const char* kPrivateManifestRelPath = "gfx/reze_ncl_precache.txt";
inline constexpr const char* kPrivateStuffTextCmd = "\x02ncl\x07gfx/reze_ncl_precache.txt";

namespace c2s {
inline constexpr uint8_t kVerificationRequest = 1;
inline constexpr uint8_t kVerificationResponse = 2;
inline constexpr uint8_t kDeclareVersionRequest = 3;
inline constexpr uint8_t kHardwareId = 4;
inline constexpr uint8_t kClientPlatform = 5;
} // namespace c2s

// Exact 0..41 ordering from CS-NextClient/NextClientServerApi SandboxCvar.h
inline constexpr std::array<std::string_view, 42> kSandboxCvarNames = {
    "cl_forwardspeed",          // 0
    "cl_backspeed",             // 1
    "cl_sidespeed",             // 2
    "sensitivity",              // 3
    "gl_fog",                   // 4
    "cl_minmodels",             // 5
    "viewmodel_disable_shift",  // 6
    "viewmodel_offset_x",       // 7
    "viewmodel_offset_y",       // 8
    "viewmodel_offset_z",       // 9
    "cl_bobstyle",              // 10
    "cl_bobcycle",              // 11
    "cl_bobup",                 // 12
    "cl_bob",                   // 13
    "cl_bobamt_vert",           // 14
    "cl_bobamt_lat",            // 15
    "cl_bob_lower_amt",         // 16
    "cl_rollangle",             // 17
    "cl_rollspeed",             // 18
    "viewmodel_lag_scale",      // 19
    "viewmodel_lag_speed",      // 20
    "cl_crosshair_type",        // 21
    "cl_crosshair_size",        // 22
    "cl_crosshair_color",       // 23
    "cl_crosshair_translucent", // 24
    "cl_weather",               // 25
    "cl_min_t",                 // 26
    "cl_min_ct",                // 27
    "cl_corpsestay",            // 28
    "r_decals",                 // 29
    "cl_yawspeed",              // 30
    "cl_pitchspeed",            // 31
    "cl_fog_density",           // 32
    "cl_fog_r",                 // 33
    "cl_fog_g",                 // 34
    "cl_fog_b",                 // 35
    "viewmodel_fov",            // 36
    "camera_movement_scale",    // 37
    "camera_movement_interp",   // 38
    "cl_bob_camera",            // 39
    "viewmodel_lag_style",      // 40
    "hud_deathnotice_max",      // 41
};

// ============================================================================
// Pure Protocol, SemVer, CRC32 & Manifest Helpers
// ============================================================================

/// Parses a `major.minor.patch` SemVer string (with optional `-pre`/`+build`).
inline bool ParseSemVer(std::string_view text, int& outMajor, int& outMinor, int& outPatch) {
    outMajor = 0;
    outMinor = 0;
    outPatch = 0;
    if (text.empty()) return false;

    size_t pos = 0;
    auto parseComponent = [&](int& outVal) -> bool {
        if (pos >= text.size() || !std::isdigit(static_cast<unsigned char>(text[pos]))) {
            return false;
        }
        if (text[pos] == '0' && pos + 1 < text.size() &&
            std::isdigit(static_cast<unsigned char>(text[pos + 1]))) {
            return false;
        }
        uint64_t val = 0;
        while (pos < text.size() && std::isdigit(static_cast<unsigned char>(text[pos]))) {
            val = val * 10u + static_cast<uint64_t>(text[pos] - '0');
            if (val > static_cast<uint64_t>(std::numeric_limits<int>::max())) {
                return false;
            }
            ++pos;
        }
        outVal = static_cast<int>(val);
        return true;
    };

    int maj = 0, min = 0, pat = 0;
    if (!parseComponent(maj)) return false;
    if (pos >= text.size() || text[pos] != '.') return false;
    ++pos;
    if (!parseComponent(min)) return false;
    if (pos >= text.size() || text[pos] != '.') return false;
    ++pos;
    if (!parseComponent(pat)) return false;

    if (pos < text.size()) {
        if (text[pos] != '-' && text[pos] != '+') return false;
        if (pos + 1 >= text.size()) return false;
    }

    outMajor = maj;
    outMinor = min;
    outPatch = pat;
    return true;
}

/// Returns true when `(info.major, info.minor, info.patch) >= (reqMajor, reqMinor, reqPatch)`.
inline bool IsVersionAtLeast(const reze::engine::NextClientInfo& info, int reqMajor, int reqMinor, int reqPatch) {
    if (info.major != reqMajor) return info.major > reqMajor;
    if (info.minor != reqMinor) return info.minor > reqMinor;
    return info.patch >= reqPatch;
}

/// Maps a SandboxCvar name to its wire ID (`0..41`), or `-1` if unknown.
inline int LookupSandboxCvarId(std::string_view name) {
    for (size_t i = 0; i < kSandboxCvarNames.size(); ++i) {
        const std::string_view cand = kSandboxCvarNames[i];
        if (cand.size() != name.size()) continue;
        bool eq = true;
        for (size_t j = 0; j < cand.size(); ++j) {
            if (static_cast<char>(std::tolower(static_cast<unsigned char>(name[j]))) != cand[j]) {
                eq = false;
                break;
            }
        }
        if (eq) return static_cast<int>(i);
    }
    return -1;
}

/// Computes standard IEEE 802.3 CRC32 (reflected polynomial `0xEDB88320`).
inline uint32_t ComputeCrc32(const uint8_t* data, size_t size) {
    if (!data || size == 0) return 0u;
    uint32_t crc = 0xFFFFFFFFu;
    for (size_t i = 0; i < size; ++i) {
        crc ^= static_cast<uint32_t>(data[i]);
        for (int bit = 0; bit < 8; ++bit) {
            const uint32_t mask = static_cast<uint32_t>(-static_cast<int32_t>(crc & 1u));
            crc = (crc >> 1) ^ (0xEDB88320u & mask);
        }
    }
    return crc ^ 0xFFFFFFFFu;
}

/// Formats a 32-bit CRC as an 8-character lowercase hex string.
inline std::string FormatCrc32Hex(uint32_t crc) {
    char buf[16];
    std::snprintf(buf, sizeof(buf), "%08x", crc);
    return std::string(buf);
}

/// Validates a relative asset path for private precaching (rejects empty, `/`, `..`, `\`, `:`).
inline bool IsValidRelativeAssetPath(std::string_view path) {
    if (path.empty()) return false;
    if (path.front() == '/' || path.back() == '/') return false;
    if (path.find('\\') != std::string_view::npos) return false;
    if (path.find("..") != std::string_view::npos) return false;
    if (path.find(':') != std::string_view::npos) return false;
    if (path.find('\0') != std::string_view::npos) return false;
    if (path.find('\r') != std::string_view::npos) return false;
    if (path.find('\n') != std::string_view::npos) return false;
    if (path == "." || path.rfind("./", 0) == 0 || path.find("/./") != std::string_view::npos) {
        return false;
    }
    return true;
}

/// Formats a single private precache manifest entry `<replace?1:0>:<orig>:<ncl>:<crc32>:<size>`.
inline std::string FormatPrivatePrecacheLine(
    bool replace,
    std::string_view origPath,
    std::string_view nclPath,
    uint32_t crc32,
    uint64_t fileSize) {
    std::string out;
    out.reserve(origPath.size() + nclPath.size() + 32);
    out.push_back(replace ? '1' : '0');
    out.push_back(':');
    out.append(origPath);
    out.push_back(':');
    out.append(nclPath);
    out.push_back(':');
    out.append(FormatCrc32Hex(crc32));
    out.push_back(':');
    out.append(std::to_string(fileSize));
    return out;
}

// ============================================================================
// Bridge Lifecycle & Private Precache API
// ============================================================================

void Init(IRehldsHookchains* hookchains, const RehldsFuncs_t* funcs);
void Shutdown(IRehldsHookchains* hookchains);
void OnServerActivate();
void OnServerDeactivate();
void OnClientPutInServer(int playerId);
void OnClientDisconnect(int playerId);

bool RegisterPrivateAsset(
    const std::string& cstrikeDir,
    const std::string& origPath,
    const std::string& nclPath,
    bool replace);

} // namespace reze::nextclient

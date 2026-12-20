#include "js_bindings/internal.h"
#include "crypto_sha256.h"

#include <fcntl.h>
#include <sys/random.h>
#include <sys/stat.h>
#include <unistd.h>

#include <cerrno>

namespace reze::plugin_bridge {
void GetEdictStats(int& outActive, int& outMax);
} // namespace reze::plugin_bridge

namespace reze::vm_internal {

JSValue Server_getVersion(JSContext* ctx, JSValueConst /*tv*/) { return JS_NewString(ctx, kNativeVersion); }
JSValue Server_getMapName(JSContext* ctx, JSValueConst /*tv*/) { return JS_NewString(ctx, engine::GetMapName().c_str()); }
JSValue Server_getCstrikeDir(JSContext* ctx, JSValueConst /*tv*/) { return JS_NewString(ctx, engine::GetCstrikeDir().c_str()); }
JSValue Server_getScriptsDir(JSContext* ctx, JSValueConst /*tv*/) { return JS_NewString(ctx, engine::GetNativeScriptsDir().c_str()); }
JSValue Server_getGameTime(JSContext* ctx, JSValueConst /*tv*/) { return JS_NewFloat64(ctx, engine::GetGameTime()); }
JSValue Server_getRealTime(JSContext* ctx, JSValueConst /*tv*/) { return JS_NewFloat64(ctx, engine::GetRealTime()); }
JSValue Server_getMaxPlayers(JSContext* ctx, JSValueConst /*tv*/) { return JS_NewInt32(ctx, engine::GetMaxPlayers()); }
JSValue Server_getGameStarted(JSContext* ctx, JSValueConst /*tv*/) { return JS_NewBool(ctx, engine::IsGameStarted()); }
JSValue Server_getFreezePeriod(JSContext* ctx, JSValueConst /*tv*/) { return JS_NewBool(ctx, engine::IsFreezePeriod()); }
JSValue Server_getRoundElapsed(JSContext* ctx, JSValueConst /*tv*/) { return JS_NewFloat64(ctx, engine::GetRoundElapsed()); }

JSValue Server_getApiVersions(JSContext* ctx, JSValueConst /*tv*/) {
    int rMaj = 0, rMin = 0, gMaj = 0, gMin = 0;
    engine::GetApiVersions(rMaj, rMin, gMaj, gMin);
    JSValue obj = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, obj, "rehldsMajor", JS_NewInt32(ctx, rMaj));
    JS_SetPropertyStr(ctx, obj, "rehldsMinor", JS_NewInt32(ctx, rMin));
    JS_SetPropertyStr(ctx, obj, "regameMajor", JS_NewInt32(ctx, gMaj));
    JS_SetPropertyStr(ctx, obj, "regameMinor", JS_NewInt32(ctx, gMin));
    return obj;
}

JSValue MakeVmStatsObject(JSContext* ctx) {
    const vm::VmStats st = vm::GetStats();
    JSMemoryUsage mem{};
    JS_ComputeMemoryUsage(JS_GetRuntime(ctx), &mem);
    int edictCount = 0;
    int maxEdicts = 0;
    plugin_bridge::GetEdictStats(edictCount, maxEdicts);

    JSValue obj = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, obj, "initialized", JS_NewBool(ctx, st.initialized));
    JS_SetPropertyStr(ctx, obj, "reloadCount", JS_NewUint32(ctx, st.reloadCount));
    JS_SetPropertyStr(ctx, obj, "eventsDispatched", JS_NewFloat64(ctx, static_cast<double>(st.eventsDispatched)));
    JS_SetPropertyStr(ctx, obj, "exceptionsCaught", JS_NewFloat64(ctx, static_cast<double>(st.exceptionsCaught)));
    JS_SetPropertyStr(ctx, obj, "watchdogTrips", JS_NewFloat64(ctx, static_cast<double>(st.watchdogTrips)));
    JS_SetPropertyStr(ctx, obj, "watchdogScale", JS_NewFloat64(ctx, js_host::GetWatchdogScale()));
    JS_SetPropertyStr(ctx, obj, "lastReloadMs", JS_NewFloat64(ctx, st.lastReloadMs));
    JS_SetPropertyStr(ctx, obj, "peakEventMs", JS_NewFloat64(ctx, st.peakEventMs));
    JS_SetPropertyStr(ctx, obj, "activeTimers", JS_NewUint32(ctx, static_cast<uint32_t>(st.activeTimers)));
    JS_SetPropertyStr(ctx, obj, "edictCount", JS_NewInt32(ctx, edictCount));
    JS_SetPropertyStr(ctx, obj, "maxEdicts", JS_NewInt32(ctx, maxEdicts));
    JS_SetPropertyStr(ctx, obj, "scriptsDir", JS_NewString(ctx, st.scriptsDir.c_str()));
    JS_SetPropertyStr(ctx, obj, "lastError", JS_NewString(ctx, st.lastError.c_str()));
    JS_SetPropertyStr(ctx, obj, "memoryUsedBytes", JS_NewFloat64(ctx, static_cast<double>(mem.memory_used_size)));
    JS_SetPropertyStr(ctx, obj, "mallocSize", JS_NewFloat64(ctx, static_cast<double>(mem.malloc_size)));
    JS_SetPropertyStr(ctx, obj, "qjsVersion", JS_NewString(ctx, JS_GetVersion()));
    return obj;
}

JSValue Server_vmStats(JSContext* ctx, JSValueConst /*tv*/, int /*argc*/, JSValueConst* /*argv*/) {
    return MakeVmStatsObject(ctx);
}

JSValue Server_print(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    std::string msg = argc >= 1 ? ToStdString(ctx, argv[0]) : "";
    if (msg.empty() || msg.back() != '\n') msg.push_back('\n');
    js_host::EmitJsOutput(ctx, js_host::JsOutputKind::ServerPrint, msg);
    return JS_UNDEFINED;
}

JSValue Server_command(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    if (IsReloadCandidate(ctx)) {
        return RejectReloadCandidateMutation(ctx, "server.command");
    }
    const std::string cmd = argc >= 1 ? ToStdString(ctx, argv[0]) : "";
    engine::ServerCommand(cmd.c_str());
    return JS_UNDEFINED;
}

JSValue Server_changeMap(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    if (IsReloadCandidate(ctx)) {
        return RejectReloadCandidateMutation(ctx, "server.changeMap");
    }
    if (argc >= 1) {
        const std::string map = ToStdString(ctx, argv[0]);
        std::string landmark;
        const char* lm = nullptr;
        if (argc >= 2) {
            landmark = ToStdString(ctx, argv[1]);
            lm = landmark.c_str();
        }
        engine::ChangeLevel(map.c_str(), lm);
    }
    return JS_UNDEFINED;
}

JSValue Server_log(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    std::string msg = argc >= 1 ? ToStdString(ctx, argv[0]) : "";
    if (msg.empty() || msg.back() != '\n') msg.push_back('\n');
    js_host::EmitJsOutput(ctx, js_host::JsOutputKind::LogInfo, msg);
    return JS_UNDEFINED;
}

JSValue Server_error(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    std::string msg = argc >= 1 ? ToStdString(ctx, argv[0]) : "";
    if (msg.empty() || msg.back() != '\n') msg.push_back('\n');
    js_host::EmitJsOutput(ctx, js_host::JsOutputKind::LogError, msg);
    return JS_UNDEFINED;
}

JSValue Server_getCvarFloat(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    const std::string name = argc >= 1 ? ToStdString(ctx, argv[0]) : "";
    return JS_NewFloat64(ctx, engine::GetCvarFloat(name.c_str()));
}

JSValue Server_getCvarString(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    const std::string name = argc >= 1 ? ToStdString(ctx, argv[0]) : "";
    return JS_NewString(ctx, engine::GetCvarString(name.c_str()).c_str());
}

JSValue Server_setCvarFloat(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    if (argc >= 2) {
        const std::string name = ToStdString(ctx, argv[0]);
        RecordCvarMutation(name);
        engine::SetCvarFloat(name.c_str(), static_cast<float>(ToDouble(ctx, argv[1], 0.0)));
    }
    return JS_UNDEFINED;
}

JSValue Server_setCvarString(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    if (argc >= 2) {
        const std::string name = ToStdString(ctx, argv[0]);
        const std::string val = ToStdString(ctx, argv[1]);
        RecordCvarMutation(name);
        engine::SetCvarString(name.c_str(), val.c_str());
    }
    return JS_UNDEFINED;
}

JSValue Server_endRound(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    if (IsReloadCandidate(ctx)) {
        return RejectReloadCandidateMutation(ctx, "server.endRound");
    }
    const int rawStatus = argc >= 1 ? ToInt32(ctx, argv[0], 0) : 0;
    // WinStatus valid range: None=0 .. Draw=3
    if (rawStatus < 0 || rawStatus > 3) return JS_FALSE;
    const auto status = static_cast<WinStatus>(rawStatus);
    const int scen = argc >= 2 ? ToInt32(ctx, argv[1], 0) : 0;
    const float delay = static_cast<float>(argc >= 3 ? ToDouble(ctx, argv[2], 5.0) : 5.0);
    const std::string msg = argc >= 4 ? ToStdString(ctx, argv[3]) : "";
    const std::string snd = argc >= 5 ? ToStdString(ctx, argv[4]) : "";
    return JS_NewBool(ctx, engine::EndRound(status, scen, delay, msg.c_str(), snd.c_str()));
}

JSValue Server_precacheModel(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    const std::string path = argc >= 1 ? ToStdString(ctx, argv[0]) : "";
    return JS_NewInt32(ctx, engine::PrecacheModel(path.c_str()));
}

JSValue Server_precacheSound(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    const std::string path = argc >= 1 ? ToStdString(ctx, argv[0]) : "";
    return JS_NewInt32(ctx, engine::PrecacheSound(path.c_str()));
}

JSValue Server_precacheGeneric(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    const std::string path = argc >= 1 ? ToStdString(ctx, argv[0]) : "";
    return JS_NewInt32(ctx, engine::PrecacheGeneric(path.c_str()));
}

JSValue Server_isPrecacheOpen(JSContext* ctx, JSValueConst /*tv*/, int /*argc*/, JSValueConst* /*argv*/) {
    return JS_NewBool(ctx, engine::IsPrecacheOpen());
}

JSValue Server_precacheStats(JSContext* ctx, JSValueConst /*tv*/, int /*argc*/, JSValueConst* /*argv*/) {
    const engine::PrecacheStats st = engine::GetPrecacheStats();
    JSValue obj = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, obj, "open", JS_NewBool(ctx, st.open));
    JS_SetPropertyStr(ctx, obj, "models", JS_NewInt32(ctx, st.models));
    JS_SetPropertyStr(ctx, obj, "sounds", JS_NewInt32(ctx, st.sounds));
    JS_SetPropertyStr(ctx, obj, "generic", JS_NewInt32(ctx, st.generic));
    JS_SetPropertyStr(ctx, obj, "maxModels", JS_NewInt32(ctx, st.maxModels));
    JS_SetPropertyStr(ctx, obj, "maxSounds", JS_NewInt32(ctx, st.maxSounds));
    JS_SetPropertyStr(ctx, obj, "maxGeneric", JS_NewInt32(ctx, st.maxGeneric));
    JS_SetPropertyStr(ctx, obj, "lateBlocked", JS_NewUint32(ctx, st.lateBlocked));
    JS_SetPropertyStr(ctx, obj, "engineModels", JS_NewInt32(ctx, st.engineModels));
    JS_SetPropertyStr(ctx, obj, "engineSounds", JS_NewInt32(ctx, st.engineSounds));
    JS_SetPropertyStr(ctx, obj, "engineGeneric", JS_NewInt32(ctx, st.engineGeneric));
    JS_SetPropertyStr(ctx, obj, "unprecacherEnabled", JS_NewBool(ctx, st.unprecacherEnabled));
    JS_SetPropertyStr(ctx, obj, "unprecacherRules", JS_NewInt32(ctx, st.unprecacherRules));
    JS_SetPropertyStr(ctx, obj, "blockedModels", JS_NewUint32(ctx, st.blockedModels));
    JS_SetPropertyStr(ctx, obj, "blockedSounds", JS_NewUint32(ctx, st.blockedSounds));
    JS_SetPropertyStr(ctx, obj, "blockedGeneric", JS_NewUint32(ctx, st.blockedGeneric));
    JS_SetPropertyStr(ctx, obj, "replacedModels", JS_NewUint32(ctx, st.replacedModels));
    JS_SetPropertyStr(ctx, obj, "replacedSounds", JS_NewUint32(ctx, st.replacedSounds));
    JS_SetPropertyStr(ctx, obj, "replacedGeneric", JS_NewUint32(ctx, st.replacedGeneric));
    return obj;
}

JSValue Server_reloadPrecacheRules(JSContext* ctx, JSValueConst /*tv*/, int /*argc*/, JSValueConst* /*argv*/) {
    return JS_NewBool(ctx, engine::ReloadPrecacheRules());
}

JSValue Server_stripperStats(JSContext* ctx, JSValueConst /*tv*/, int /*argc*/, JSValueConst* /*argv*/) {
    const engine::StripperStats st = engine::GetStripperStats();
    JSValue obj = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, obj, "enabled", JS_NewBool(ctx, st.enabled));
    JS_SetPropertyStr(ctx, obj, "patched", JS_NewBool(ctx, st.patched));
    JS_SetPropertyStr(ctx, obj, "mapName", JS_NewString(ctx, st.mapName.c_str()));
    JS_SetPropertyStr(ctx, obj, "filterRules", JS_NewInt32(ctx, st.filterRules));
    JS_SetPropertyStr(ctx, obj, "modifyRules", JS_NewInt32(ctx, st.modifyRules));
    JS_SetPropertyStr(ctx, obj, "addRules", JS_NewInt32(ctx, st.addRules));
    JS_SetPropertyStr(ctx, obj, "filteredCount", JS_NewUint32(ctx, st.filteredCount));
    JS_SetPropertyStr(ctx, obj, "modifiedCount", JS_NewUint32(ctx, st.modifiedCount));
    JS_SetPropertyStr(ctx, obj, "addedCount", JS_NewUint32(ctx, st.addedCount));
    return obj;
}

JSValue Server_reloadStripperRules(JSContext* ctx, JSValueConst /*tv*/, int /*argc*/, JSValueConst* /*argv*/) {
    return JS_NewBool(ctx, engine::ReloadStripperRules());
}

JSValue Server_radiusDamage(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    Vec3 origin{};
    if (argc < 6 || !ReadVec3Object(ctx, argv[0], origin)) return JS_UNDEFINED;
    engine::ExecuteRadiusDamage(origin,
                                ToInt32(ctx, argv[1], 0),
                                ToInt32(ctx, argv[2], 0),
                                static_cast<float>(ToDouble(ctx, argv[3], 0.0)),
                                static_cast<float>(ToDouble(ctx, argv[4], 0.0)),
                                ToInt32(ctx, argv[5], 0));
    return JS_UNDEFINED;
}

JSValue Server_readFile(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    if (argc < 1) return JS_NULL;
    std::filesystem::path full;
    if (!ResolveSafeRelativePath(ToStdString(ctx, argv[0]), full)) return JS_NULL;
    std::ifstream f(full, std::ios::binary);
    if (!f.is_open()) return JS_NULL;
    std::ostringstream ss;
    ss << f.rdbuf();
    const std::string content = ss.str();
    return JS_NewStringLen(ctx, content.c_str(), content.size());
}

namespace {

JSValue WriteFileImpl(JSContext* ctx, int argc, JSValueConst* argv, bool keepBackup) {
    if (argc < 2) return JS_FALSE;
    std::filesystem::path full;
    if (!ResolveSafeWritePath(ToStdString(ctx, argv[0]), full)) return JS_FALSE;
    std::error_code ec;
    if (std::filesystem::is_symlink(full, ec)) return JS_FALSE;
    if (std::filesystem::is_directory(full, ec)) return JS_FALSE;
    if (!full.parent_path().empty()) {
        std::filesystem::create_directories(full.parent_path(), ec);
    }

    const std::string content = ToStdString(ctx, argv[1]);
    const std::string tmpPath = full.string() + ".tmp";

    const int fd = ::open(tmpPath.c_str(), O_WRONLY | O_CREAT | O_TRUNC | O_NOFOLLOW, 0600);
    if (fd < 0) return JS_FALSE;
    ::chmod(tmpPath.c_str(), 0600);

    const char* data = content.data();
    size_t remaining = content.size();
    bool writeOk = true;
    while (remaining > 0) {
        const ssize_t n = ::write(fd, data, remaining);
        if (n < 0) {
            if (errno == EINTR) continue;
            writeOk = false;
            break;
        }
        if (n == 0) {
            writeOk = false;
            break;
        }
        data += n;
        remaining -= static_cast<size_t>(n);
    }
    // Only keepBackup == true callers (profiles, auth, bans) pay for durable
    // file + directory fsync; routine/ephemeral writes skip both fsync calls.
    if (keepBackup && ::fsync(fd) != 0) writeOk = false;
    if (::close(fd) != 0) writeOk = false;
    if (!writeOk) {
        std::error_code uec;
        std::filesystem::remove(tmpPath, uec);
        return JS_FALSE;
    }

    if (keepBackup) {
        std::error_code bec;
        const std::filesystem::path backupPath = full.string() + ".bak";
        // Refuse to write through a symlinked .bak: copy_file would follow the
        // link and clobber its target. Hard stat errors are refused too. A
        // .bak that does not exist yet (ENOENT/ENOTDIR) is fine — there is
        // nothing to write through — but libstdc++ still sets ec for missing
        // paths, so ec must be compared, not just truth-tested.
        const std::filesystem::file_status bakStatus =
            std::filesystem::symlink_status(backupPath, bec);
        const bool bakMissing = bec == std::errc::no_such_file_or_directory ||
                                bec == std::errc::not_a_directory;
        if (bakStatus.type() == std::filesystem::file_type::symlink ||
            (bec && !bakMissing)) {
            std::error_code uec;
            std::filesystem::remove(tmpPath, uec);
            return JS_FALSE;
        }
        std::error_code fec;
        if (std::filesystem::is_regular_file(full, fec) &&
            std::filesystem::file_size(full, fec) > 0) {
            RecordFileMutation(backupPath);
            std::filesystem::copy_file(full, backupPath,
                                       std::filesystem::copy_options::overwrite_existing, fec);
            if (fec) {
                std::error_code uec;
                std::filesystem::remove(tmpPath, uec);
                return JS_FALSE;
            }
            ::chmod(backupPath.c_str(), 0600);
        }
    }

    // Snapshot pre-write contents immediately before rename (not before temp
    // write / backup checks) so failed preconditions avoid needless file
    // reads while reload-transaction rollback remains exact.
    RecordFileMutation(full);
    std::error_code rec;
    std::filesystem::rename(tmpPath, full, rec);
    if (rec) {
        std::error_code uec;
        std::filesystem::remove(tmpPath, uec);
        return JS_FALSE;
    }

    if (keepBackup) {
#ifdef O_DIRECTORY
        const int dfd = ::open(full.parent_path().c_str(), O_RDONLY | O_DIRECTORY);
#else
        const int dfd = ::open(full.parent_path().c_str(), O_RDONLY);
#endif
        if (dfd >= 0) {
            ::fsync(dfd);
            ::close(dfd);
        }
    }
    return JS_TRUE;
}

} // namespace

JSValue Server_writeFile(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    return WriteFileImpl(ctx, argc, argv, false);
}

JSValue Server_fileExists(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    if (argc < 1) return JS_FALSE;
    std::filesystem::path full;
    if (!ResolveSafeRelativePath(ToStdString(ctx, argv[0]), full)) return JS_FALSE;
    std::error_code ec;
    return JS_NewBool(ctx, std::filesystem::exists(full, ec));
}

// ============================================================================
// Pure C++20 SHA-256 + salted iterated password hashing (shared crypto_sha256.h)
// ============================================================================

using reze::crypto::Sha256Digest;
using reze::crypto::Sha256Raw;
using reze::crypto::Sha256State;
using reze::crypto::Sha256Transform;

std::string ToLowerHex(const uint8_t* data, size_t len) {
    static constexpr char kHex[] = "0123456789abcdef";
    std::string out(len * 2u, '\0');
    for (size_t i = 0; i < len; ++i) {
        out[i * 2u] = kHex[(data[i] >> 4u) & 0x0Fu];
        out[i * 2u + 1u] = kHex[data[i] & 0x0Fu];
    }
    return out;
}

std::string Sha256Hex(const std::string& input) {
    const std::array<uint8_t, 32> digest = Sha256Raw(input);
    return ToLowerHex(digest.data(), digest.size());
}

std::string HashPasswordHex(const std::string& password, const std::string& salt, int iterations) {
    if (iterations < 1) iterations = 1;
    if (iterations > 20000) iterations = 20000;
    std::array<uint8_t, 32> digest = Sha256Raw(salt + ":" + password);
    for (int i = 1; i < iterations; ++i) {
        std::string round;
        round.reserve(digest.size() + salt.size() + password.size());
        round.append(reinterpret_cast<const char*>(digest.data()), digest.size());
        round.append(salt);
        round.append(password);
        digest = Sha256Raw(round);
    }
    return ToLowerHex(digest.data(), digest.size());
}

// Specialized single-block SHA-256 compression for a 32-byte digest message
// following a 64-byte HMAC ipad/opad block (total length = 96 bytes = 768 bits).
// Operates directly on big-endian 32-bit state words to eliminate per-round
// byte serialization, tail zero-fill/copy, and unpacking inside PBKDF2 loops.
inline void Sha256TransformBlock32(Sha256State& h, const Sha256State& msgWords) {
    static constexpr uint32_t k[64] = {
        0x428a2f98u, 0x71374491u, 0xb5c0fbcfu, 0xe9b5dba5u, 0x3956c25bu, 0x59f111f1u, 0x923f82a4u, 0xab1c5ed5u,
        0xd807aa98u, 0x12835b01u, 0x243185beu, 0x550c7dc3u, 0x72be5d74u, 0x80deb1feu, 0x9bdc06a7u, 0xc19bf174u,
        0xe49b69c1u, 0xefbe4786u, 0x0fc19dc6u, 0x240ca1ccu, 0x2de92c6fu, 0x4a7484aau, 0x5cb0a9dcu, 0x76f988dau,
        0x983e5152u, 0xa831c66du, 0xb00327c8u, 0xbf597fc7u, 0xc6e00bf3u, 0xd5a79147u, 0x06ca6351u, 0x14292967u,
        0x27b70a85u, 0x2e1b2138u, 0x4d2c6dfcu, 0x53380d13u, 0x650a7354u, 0x766a0abbu, 0x81c2c92eu, 0x92722c85u,
        0xa2bfe8a1u, 0xa81a664bu, 0xc24b8b70u, 0xc76c51a3u, 0xd192e819u, 0xd6990624u, 0xf40e3585u, 0x106aa070u,
        0x19a4c116u, 0x1e376c08u, 0x2748774cu, 0x34b0bcb5u, 0x391c0cb3u, 0x4ed8aa4au, 0x5b9cca4fu, 0x682e6ff3u,
        0x748f82eeu, 0x78a5636fu, 0x84c87814u, 0x8cc70208u, 0x90befffau, 0xa4506cebu, 0xbef9a3f7u, 0xc67178f2u,
    };
    uint32_t w[64];
    for (int i = 0; i < 8; ++i) w[i] = msgWords[i];
    w[8] = 0x80000000u;
    w[9] = w[10] = w[11] = w[12] = w[13] = w[14] = 0u;
    w[15] = 768u;
    for (int i = 16; i < 64; ++i) {
        const uint32_t s0 = reze::crypto::Sha256Rotr(w[i - 15], 7u) ^ reze::crypto::Sha256Rotr(w[i - 15], 18u) ^ (w[i - 15] >> 3u);
        const uint32_t s1 = reze::crypto::Sha256Rotr(w[i - 2], 17u) ^ reze::crypto::Sha256Rotr(w[i - 2], 19u) ^ (w[i - 2] >> 10u);
        w[i] = w[i - 16] + s0 + w[i - 7] + s1;
    }
    uint32_t a = h[0], b = h[1], c = h[2], d = h[3];
    uint32_t e = h[4], f = h[5], g = h[6], hh = h[7];
    for (int i = 0; i < 64; ++i) {
        const uint32_t s1 = reze::crypto::Sha256Rotr(e, 6u) ^ reze::crypto::Sha256Rotr(e, 11u) ^ reze::crypto::Sha256Rotr(e, 25u);
        const uint32_t ch = (e & f) ^ (~e & g);
        const uint32_t t1 = hh + s1 + ch + k[i] + w[i];
        const uint32_t s0 = reze::crypto::Sha256Rotr(a, 2u) ^ reze::crypto::Sha256Rotr(a, 13u) ^ reze::crypto::Sha256Rotr(a, 22u);
        const uint32_t maj = (a & b) ^ (a & c) ^ (b & c);
        const uint32_t t2 = s0 + maj;
        hh = g; g = f; f = e; e = d + t1;
        d = c; c = b; b = a; a = t1 + t2;
    }
    h[0] += a; h[1] += b; h[2] += c; h[3] += d;
    h[4] += e; h[5] += f; h[6] += g; h[7] += hh;
}

Sha256State Sha256StateAfterPrefix(
    const Sha256State& prefix,
    const uint8_t* data,
    size_t length,
    size_t prefixLength = 64
) {
    Sha256State state = prefix;
    const size_t totalLength = length;
    while (length >= 64) {
        Sha256Transform(state, data);
        data += 64;
        length -= 64;
    }

    std::array<uint8_t, 64> tail{};
    std::copy_n(data, length, tail.begin());
    tail[length] = 0x80;
    const uint64_t bitLength = static_cast<uint64_t>(prefixLength + totalLength) * 8;
    if (length < 56) {
        for (int i = 0; i < 8; ++i) {
            tail[63 - i] = static_cast<uint8_t>(bitLength >> (i * 8));
        }
        Sha256Transform(state, tail.data());
    } else {
        Sha256Transform(state, tail.data());
        tail.fill(0);
        for (int i = 0; i < 8; ++i) {
            tail[63 - i] = static_cast<uint8_t>(bitLength >> (i * 8));
        }
        Sha256Transform(state, tail.data());
    }
    return state;
}

struct HmacSha256Context {
    Sha256State inner;
    Sha256State outer;
};

HmacSha256Context MakeHmacSha256Context(const std::string& key) {
    std::array<uint8_t, 64> keyBlock{};
    if (key.size() > keyBlock.size()) {
        const auto keyDigest = Sha256Raw(key);
        std::copy(keyDigest.begin(), keyDigest.end(), keyBlock.begin());
    } else {
        std::copy(key.begin(), key.end(), keyBlock.begin());
    }

    std::array<uint8_t, 64> innerKey{};
    std::array<uint8_t, 64> outerKey{};
    for (size_t i = 0; i < keyBlock.size(); ++i) {
        innerKey[i] = keyBlock[i] ^ 0x36;
        outerKey[i] = keyBlock[i] ^ 0x5c;
    }
    HmacSha256Context ctx{
        reze::crypto::kSha256InitialState,
        reze::crypto::kSha256InitialState,
    };
    Sha256Transform(ctx.inner, innerKey.data());
    Sha256Transform(ctx.outer, outerKey.data());
    return ctx;
}

std::string HashPasswordPbkdf2Hex(const std::string& password, const std::string& salt, int iterations) {
    if (iterations < 1) iterations = 1;
    if (iterations > 1000000) iterations = 1000000;

    std::array<uint8_t, 128> initialStack{};
    std::string initialHeap;
    const uint8_t* initialPtr = nullptr;
    const size_t initialLen = salt.size() + 4u;
    if (initialLen <= initialStack.size()) {
        std::memcpy(initialStack.data(), salt.data(), salt.size());
        initialStack[salt.size() + 3u] = 1u;
        initialPtr = initialStack.data();
    } else {
        initialHeap.reserve(initialLen);
        initialHeap.append(salt);
        initialHeap.append("\0\0\0\1", 4);
        initialPtr = reinterpret_cast<const uint8_t*>(initialHeap.data());
    }

    const HmacSha256Context hmac = MakeHmacSha256Context(password);
    Sha256State inner = Sha256StateAfterPrefix(hmac.inner, initialPtr, initialLen);
    Sha256State u = hmac.outer;
    Sha256TransformBlock32(u, inner);

    Sha256State result = u;
    for (int i = 1; i < iterations; ++i) {
        inner = hmac.inner;
        Sha256TransformBlock32(inner, u);
        u = hmac.outer;
        Sha256TransformBlock32(u, inner);
        for (size_t j = 0; j < 8u; ++j) result[j] ^= u[j];
    }
    const auto digest = Sha256Digest(result);
    return ToLowerHex(digest.data(), digest.size());
}

// ============================================================================
// Atomic data-file writes, directory listing, deletion, hashing
// ============================================================================

JSValue Server_writeFileAtomic(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    // A missing or explicit `undefined` 3rd arg keeps the backup: plain
    // JS_ToBool would coerce undefined to false, inverting the default.
    const bool keepBackup = argc < 3 ? true : ToBool(ctx, argv[2], true);
    return WriteFileImpl(ctx, argc, argv, keepBackup);
}

JSValue Server_listDir(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    JSValue arr = JS_NewArray(ctx);
    if (argc < 1) return arr;
    const std::string rel = ToStdString(ctx, argv[0]);
    std::filesystem::path full;
    if (!ResolveSafeListPath(rel, full)) {
        return arr;
    }
    std::error_code ec;
    if (!std::filesystem::is_directory(full, ec)) return arr;
    std::vector<std::string> names;
    std::filesystem::directory_iterator it(full, ec);
    const std::filesystem::directory_iterator endIt;
    while (!ec && it != endIt) {
        names.push_back(it->path().filename().string());
        it.increment(ec);
    }
    std::sort(names.begin(), names.end());
    for (size_t i = 0; i < names.size(); ++i) {
        JS_SetPropertyUint32(ctx, arr, static_cast<uint32_t>(i), JS_NewString(ctx, names[i].c_str()));
    }
    return arr;
}

JSValue Server_deleteFile(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    if (argc < 1) return JS_FALSE;
    std::filesystem::path full;
    if (!ResolveSafeWritePath(ToStdString(ctx, argv[0]), full)) return JS_FALSE;
    std::error_code ec;
    if (!std::filesystem::exists(full, ec) || std::filesystem::is_directory(full, ec)) return JS_FALSE;
    RecordFileMutation(full);
    const bool removed = std::filesystem::remove(full, ec);
    return JS_NewBool(ctx, removed);
}

JSValue Server_sha256(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    const std::string text = argc >= 1 ? ToStdString(ctx, argv[0]) : "";
    return JS_NewString(ctx, Sha256Hex(text).c_str());
}

JSValue Server_hashPassword(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    const std::string password = argc >= 1 ? ToStdString(ctx, argv[0]) : "";
    const std::string salt = argc >= 2 ? ToStdString(ctx, argv[1]) : "";
    const int iterations = argc >= 3 ? ToInt32(ctx, argv[2], 2000) : 2000;
    return JS_NewString(ctx, HashPasswordHex(password, salt, iterations).c_str());
}

JSValue Server_hashPasswordPbkdf2(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    const std::string password = argc >= 1 ? ToStdString(ctx, argv[0]) : "";
    const std::string salt = argc >= 2 ? ToStdString(ctx, argv[1]) : "";
    const int iterations = argc >= 3 ? ToInt32(ctx, argv[2], 200000) : 200000;
    return JS_NewString(ctx, HashPasswordPbkdf2Hex(password, salt, iterations).c_str());
}

JSValue Server_hashPasswordPbkdf2Async(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    std::string password = argc >= 1 ? ToStdString(ctx, argv[0]) : "";
    std::string salt = argc >= 2 ? ToStdString(ctx, argv[1]) : "";
    const int iterations = argc >= 3 ? ToInt32(ctx, argv[2], 200000) : 200000;
    return js_host::pbkdf2::EnqueueAsync(ctx, std::move(password), std::move(salt), iterations);
}

JSValue Server_randomHex(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    int bytes = argc >= 1 ? ToInt32(ctx, argv[0], 16) : 16;
    if (bytes < 1) bytes = 1;
    if (bytes > 64) bytes = 64;
    std::array<uint8_t, 64> buf{};

    // 1) getrandom(2): kernel CSPRNG.
    int filled = 0;
    while (filled < bytes) {
        const ssize_t n = ::getrandom(buf.data() + filled, static_cast<size_t>(bytes - filled), 0);
        if (n < 0) {
            if (errno == EINTR) continue;
            break;  // ENOSYS (old kernel) or other error -> /dev/urandom fallback
        }
        if (n == 0) break;
        filled += static_cast<int>(n);
    }

    // 2) /dev/urandom fallback (e.g. getrandom ENOSYS).
    if (filled < bytes) {
        const int fd = ::open("/dev/urandom", O_RDONLY);
        if (fd >= 0) {
            filled = 0;
            while (filled < bytes) {
                const ssize_t n = ::read(fd, buf.data() + filled, static_cast<size_t>(bytes - filled));
                if (n < 0) {
                    if (errno == EINTR) continue;
                    break;
                }
                if (n == 0) break;
                filled += static_cast<int>(n);
            }
            ::close(fd);
        }
    }

    // 3) Last resort: std::random_device mix so we never return empty/zeroed bytes.
    if (filled < bytes) {
        std::random_device rd;
        filled = 0;
        while (filled < bytes) {
            const unsigned int word = rd();
            const size_t chunk = std::min(sizeof(word), static_cast<size_t>(bytes - filled));
            std::memcpy(buf.data() + filled, &word, chunk);
            filled += static_cast<int>(chunk);
        }
    }

    return JS_NewString(ctx, ToLowerHex(buf.data(), static_cast<size_t>(bytes)).c_str());
}

JSValue Server_registerNextClientAsset(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    if (IsReloadCandidate(ctx)) {
        return RejectReloadCandidateMutation(ctx, "server.registerNextClientAsset");
    }
    if (argc < 2) return JS_FALSE;
    const std::string origPath = ToStdString(ctx, argv[0]);
    const std::string nclPath = ToStdString(ctx, argv[1]);
    const bool replace = argc >= 3 ? ToBool(ctx, argv[2], false) : false;
    return JS_NewBool(ctx, engine::RegisterNextClientAsset(origPath.c_str(), nclPath.c_str(), replace));
}

JSValue Server_nextClientStats(JSContext* ctx, JSValueConst /*tv*/, int /*argc*/, JSValueConst* /*argv*/) {
    const engine::NextClientStats st = engine::GetNextClientStats();
    JSValue obj = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, obj, "activeClients", JS_NewInt32(ctx, st.activeClients));
    JS_SetPropertyStr(ctx, obj, "sandboxCvarMsgId", JS_NewInt32(ctx, st.sandboxCvarMsgId));
    JS_SetPropertyStr(ctx, obj, "hudSpriteMsgId", JS_NewInt32(ctx, st.hudSpriteMsgId));
    JS_SetPropertyStr(ctx, obj, "privateAssets", JS_NewInt32(ctx, st.privateAssets));
    return obj;
}

} // namespace reze::vm_internal

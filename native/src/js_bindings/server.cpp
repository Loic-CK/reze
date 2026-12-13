#include "js_bindings/internal.h"

#include <fcntl.h>
#include <sys/random.h>
#include <sys/stat.h>
#include <unistd.h>

#include <cerrno>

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
    RecordFileMutation(full);
    std::filesystem::create_directories(full.parent_path(), ec);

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
// Pure C++20 SHA-256 + salted iterated password hashing (no external crypto)
// ============================================================================

using Sha256State = std::array<uint32_t, 8>;

uint32_t Sha256Rotr(uint32_t x, uint32_t n) {
    return (x >> n) | (x << (32 - n));
}

void Sha256Transform(Sha256State& h, const uint8_t* block) {
    static constexpr std::array<uint32_t, 64> k{
        0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
        0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
        0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
        0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
        0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
        0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
        0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
        0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
    };
    uint32_t w[64];
    for (int i = 0; i < 16; ++i) {
        const size_t base = static_cast<size_t>(i) * 4;
        w[i] = (static_cast<uint32_t>(block[base + 0]) << 24) |
               (static_cast<uint32_t>(block[base + 1]) << 16) |
               (static_cast<uint32_t>(block[base + 2]) << 8) |
               static_cast<uint32_t>(block[base + 3]);
    }
    for (int i = 16; i < 64; ++i) {
        const uint32_t s0 = Sha256Rotr(w[i - 15], 7) ^ Sha256Rotr(w[i - 15], 18) ^ (w[i - 15] >> 3);
        const uint32_t s1 = Sha256Rotr(w[i - 2], 17) ^ Sha256Rotr(w[i - 2], 19) ^ (w[i - 2] >> 10);
        w[i] = w[i - 16] + s0 + w[i - 7] + s1;
    }
    uint32_t a = h[0], b = h[1], c = h[2], d = h[3];
    uint32_t e = h[4], f = h[5], g = h[6], hh = h[7];
    for (int i = 0; i < 64; ++i) {
        const uint32_t s1 = Sha256Rotr(e, 6) ^ Sha256Rotr(e, 11) ^ Sha256Rotr(e, 25);
        const uint32_t ch = (e & f) ^ (~e & g);
        const uint32_t t1 = hh + s1 + ch + k[i] + w[i];
        const uint32_t s0 = Sha256Rotr(a, 2) ^ Sha256Rotr(a, 13) ^ Sha256Rotr(a, 22);
        const uint32_t maj = (a & b) ^ (a & c) ^ (b & c);
        const uint32_t t2 = s0 + maj;
        hh = g; g = f; f = e; e = d + t1;
        d = c; c = b; b = a; a = t1 + t2;
    }
    h[0] += a; h[1] += b; h[2] += c; h[3] += d;
    h[4] += e; h[5] += f; h[6] += g; h[7] += hh;
}

std::array<uint8_t, 32> Sha256Digest(const Sha256State& h) {
    std::array<uint8_t, 32> out{};
    for (int i = 0; i < 8; ++i) {
        const size_t base = static_cast<size_t>(i) * 4;
        out[base + 0] = static_cast<uint8_t>(h[i] >> 24);
        out[base + 1] = static_cast<uint8_t>(h[i] >> 16);
        out[base + 2] = static_cast<uint8_t>(h[i] >> 8);
        out[base + 3] = static_cast<uint8_t>(h[i]);
    }
    return out;
}

std::array<uint8_t, 32> Sha256Raw(const std::string& input) {
    Sha256State h{0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
                  0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19};

    std::vector<uint8_t> msg(input.begin(), input.end());
    const uint64_t bitLen = static_cast<uint64_t>(input.size()) * 8ULL;
    msg.push_back(0x80);
    while (msg.size() % 64 != 56) msg.push_back(0x00);
    for (int i = 7; i >= 0; --i) {
        msg.push_back(static_cast<uint8_t>((bitLen >> (i * 8)) & 0xFFULL));
    }

    for (size_t off = 0; off < msg.size(); off += 64) {
        Sha256Transform(h, msg.data() + off);
    }
    return Sha256Digest(h);
}

std::string ToLowerHex(const uint8_t* data, size_t len) {
    std::ostringstream ss;
    ss << std::hex << std::setfill('0');
    for (size_t i = 0; i < len; ++i) {
        ss << std::setw(2) << static_cast<unsigned int>(data[i]);
    }
    return ss.str();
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

std::array<uint8_t, 32> Sha256AfterPrefix(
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
    return Sha256Digest(state);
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
        {0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
         0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19},
        {0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
         0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19},
    };
    Sha256Transform(ctx.inner, innerKey.data());
    Sha256Transform(ctx.outer, outerKey.data());
    return ctx;
}

std::array<uint8_t, 32> HmacSha256Raw(
    const HmacSha256Context& ctx,
    const uint8_t* data,
    size_t length
) {
    const auto innerDigest = Sha256AfterPrefix(ctx.inner, data, length);
    return Sha256AfterPrefix(ctx.outer, innerDigest.data(), innerDigest.size());
}

std::string HashPasswordPbkdf2Hex(const std::string& password, const std::string& salt, int iterations) {
    if (iterations < 1) iterations = 1;
    if (iterations > 1000000) iterations = 1000000;

    std::string initial(salt);
    initial.append("\0\0\0\1", 4);
    const auto hmac = MakeHmacSha256Context(password);
    auto u = HmacSha256Raw(
        hmac,
        reinterpret_cast<const uint8_t*>(initial.data()),
        initial.size()
    );
    std::array<uint8_t, 32> result = u;
    for (int i = 1; i < iterations; ++i) {
        u = HmacSha256Raw(hmac, u.data(), u.size());
        for (size_t j = 0; j < result.size(); ++j) result[j] ^= u[j];
    }
    return ToLowerHex(result.data(), result.size());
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

#include "js/host_internal.h"

#include <algorithm>
#include <array>
#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <ctime>
#include <fstream>
#include <filesystem>
#include <initializer_list>
#include <iterator>
#include <optional>
#include <string>
#include <string_view>
#include <unordered_map>
#include <vector>

namespace reze::vm_internal {

namespace {

std::unordered_map<std::string, std::string> g_hotState;
bool g_reloadTransactionActive = false;
std::unordered_map<std::string, std::string> g_hotStateSnapshot;
std::unordered_map<std::string, std::string> g_cvarSnapshot;
struct FileSnapshot {
    bool existed = false;
    std::vector<char> contents;
};
std::unordered_map<std::string, FileSnapshot> g_fileSnapshot;
struct PlayerPolicySnapshot {
    HideMode hideMode = HideMode::Off;
    float hideRadius = 0.0f;
    uint32_t hideMask = 0;
    int semiclipTeam = 0;
};
struct NativePolicySnapshot {
    SemiclipMode semiclipMode = SemiclipMode::Off;
    bool fastBhop = false;
    float bhopMaxSpeed = 450.0f;
    bool noJumpSlowdown = false;
    bool doubleJump = false;
    float doubleJumpBoostZ = 275.0f;
    uint32_t doubleJumpAllowedMask = 0xFFFFFFFFu;
    int doubleJumpMaxAirJumps = 1;
    std::array<PlayerPolicySnapshot, kMaxPlayers + 1> players{};
};
std::optional<NativePolicySnapshot> g_nativePolicySnapshot;

} // namespace

std::string StateGetJson(const std::string& key, bool& outFound) {
    const auto it = g_hotState.find(key);
    if (it == g_hotState.end()) {
        outFound = false;
        return {};
    }
    outFound = true;
    return it->second;
}

void StateSetJson(const std::string& key, const std::string& jsonStr) {
    g_hotState[key] = jsonStr;
}

bool StateDelete(const std::string& key) {
    return g_hotState.erase(key) > 0;
}

bool StateHas(const std::string& key) {
    return g_hotState.contains(key);
}

void StateClear() {
    g_hotState.clear();
}

bool IsReloadCandidate(JSContext* ctx) {
    auto* state = js_host::GetCtxState(ctx);
    return state && js_host::ActiveContextState() &&
           state != js_host::ActiveContextState();
}

JSValue RejectReloadCandidateMutation(JSContext* ctx, const char* operation) {
    std::string message = operation ? operation : "native mutation";
    message += " is not permitted during reload preparation";
    return JS_ThrowTypeError(ctx, "%s", message.c_str());
}

bool IsReloadCandidateForeignEntity(JSContext* ctx, int entityId) {
    auto* state = js_host::GetCtxState(ctx);
    return IsReloadCandidate(ctx) &&
           (!state || !state->ownedEntities.contains(entityId));
}

bool IsReloadTransactionActive() {
    return g_reloadTransactionActive;
}

void BeginReloadTransaction() {
    DrainFileWriter();
    g_reloadTransactionActive = true;
    g_hotStateSnapshot = g_hotState;
    g_cvarSnapshot.clear();
    g_fileSnapshot.clear();
    NativePolicySnapshot snapshot{};
    snapshot.semiclipMode = engine::GetSemiclipMode();
    snapshot.fastBhop = engine::IsFastBhopEnabled();
    snapshot.bhopMaxSpeed = engine::GetBhopMaxSpeed();
    snapshot.noJumpSlowdown = engine::IsNoJumpSlowdown();
    snapshot.doubleJump = engine::IsDoubleJumpEnabled();
    snapshot.doubleJumpBoostZ = engine::GetDoubleJumpBoostZ();
    snapshot.doubleJumpAllowedMask = engine::GetDoubleJumpAllowedMask();
    snapshot.doubleJumpMaxAirJumps = engine::GetDoubleJumpMaxAirJumps();
    for (int id = 1; id <= kMaxPlayers; ++id) {
        snapshot.players[id].hideMode =
            engine::GetPlayerHideMode(id, &snapshot.players[id].hideRadius);
        snapshot.players[id].hideMask = engine::GetPlayerHideMask(id);
        snapshot.players[id].semiclipTeam = engine::GetSemiclipTeam(id);
    }
    g_nativePolicySnapshot = snapshot;
}

void CommitReloadTransaction() {
    g_reloadTransactionActive = false;
    g_hotStateSnapshot.clear();
    g_cvarSnapshot.clear();
    g_fileSnapshot.clear();
    g_nativePolicySnapshot.reset();
}

void RollbackReloadTransaction() {
    if (!g_reloadTransactionActive) return;

    g_hotState = std::move(g_hotStateSnapshot);
    for (const auto& [name, value] : g_cvarSnapshot) {
        engine::SetCvarString(name.c_str(), value.c_str());
    }
    for (const auto& [name, snapshot] : g_fileSnapshot) {
        const std::filesystem::path path(name);
        std::error_code ec;
        if (!snapshot.existed) {
            std::filesystem::remove(path, ec);
            continue;
        }
        std::ofstream out(path, std::ios::binary | std::ios::trunc);
        if (out.is_open()) {
            out.write(snapshot.contents.data(), static_cast<std::streamsize>(snapshot.contents.size()));
            out.close();
        }
        if (!out) {
            js_host::EmitJsOutput(
                nullptr, js_host::JsOutputKind::LogError,
                "[ReZE-JS ERROR] Failed to restore reload-transaction file: " + path.string());
        }
    }
    if (g_nativePolicySnapshot) {
        const auto& snapshot = *g_nativePolicySnapshot;
        engine::SetSemiclipMode(snapshot.semiclipMode);
        engine::SetFastBhopEnabled(snapshot.fastBhop, snapshot.bhopMaxSpeed);
        engine::SetNoJumpSlowdown(snapshot.noJumpSlowdown);
        engine::SetDoubleJumpPolicy(
            snapshot.doubleJump,
            snapshot.doubleJumpBoostZ,
            snapshot.doubleJumpAllowedMask,
            snapshot.doubleJumpMaxAirJumps
        );
        for (int id = 1; id <= kMaxPlayers; ++id) {
            const auto& player = snapshot.players[id];
            engine::SetSemiclipTeam(id, player.semiclipTeam);
            engine::SetPlayerHideMode(id, player.hideMode, player.hideRadius);
            engine::SetPlayerHideMask(id, player.hideMask);
        }
        g_nativePolicySnapshot.reset();
    }
    g_reloadTransactionActive = false;
    g_cvarSnapshot.clear();
    g_hotStateSnapshot.clear();
    g_fileSnapshot.clear();
}

void RecordCvarMutation(const std::string& name) {
    if (!g_reloadTransactionActive || name.empty() ||
        g_cvarSnapshot.contains(name)) {
        return;
    }
    g_cvarSnapshot.emplace(name, engine::GetCvarString(name.c_str()));
}

void RecordFileMutation(const std::filesystem::path& path) {
    if (!g_reloadTransactionActive) return;
    const std::string key = path.lexically_normal().string();
    if (g_fileSnapshot.contains(key)) return;

    FileSnapshot snapshot{};
    std::ifstream in(path, std::ios::binary);
    if (in.is_open()) {
        snapshot.existed = true;
        snapshot.contents.assign(std::istreambuf_iterator<char>(in),
                                 std::istreambuf_iterator<char>());
    }
    g_fileSnapshot.emplace(key, std::move(snapshot));
}

void OwnEntity(JSContext* ctx, int entityId) {
    auto* state = js_host::GetCtxState(ctx);
    if (state && entityId > 0) {
        state->ownedEntities.insert(entityId);
    }
}

void ReleaseOwnedEntity(JSContext* ctx, int entityId) {
    auto* state = js_host::GetCtxState(ctx);
    if (state) {
        state->ownedEntities.erase(entityId);
    }
}

} // namespace reze::vm_internal

namespace reze::js_host {

namespace {

enum class LogLevel {
    Debug = 0,
    Info = 1,
    Warn = 2,
    Error = 3,
};

struct LogConfig {
    bool json = false;
    LogLevel minLevel = LogLevel::Info;
};

LogConfig ReadLogConfig() {
    LogConfig cfg{};
    if (const char* fmt = std::getenv("REZE_LOG_FORMAT")) {
        if (ToLowerStr(fmt) == "json") {
            cfg.json = true;
        }
    }
    if (const char* lvl = std::getenv("REZE_LOG_LEVEL")) {
        const std::string lower = ToLowerStr(lvl);
        if (lower == "debug") {
            cfg.minLevel = LogLevel::Debug;
        } else if (lower == "warn" || lower == "warning") {
            cfg.minLevel = LogLevel::Warn;
        } else if (lower == "error") {
            cfg.minLevel = LogLevel::Error;
        } else if (lower == "info") {
            cfg.minLevel = LogLevel::Info;
        }
    }
    return cfg;
}

const LogConfig& GetLogConfig() {
    static const LogConfig kConfig = ReadLogConfig();
    return kConfig;
}

const char* LogLevelName(LogLevel level) {
    switch (level) {
        case LogLevel::Debug: return "debug";
        case LogLevel::Info: return "info";
        case LogLevel::Warn: return "warn";
        case LogLevel::Error: return "error";
    }
    return "info";
}

bool StartsWithAny(std::string_view lower, std::initializer_list<std::string_view> prefixes) {
    for (const std::string_view prefix : prefixes) {
        if (lower.starts_with(prefix)) return true;
    }
    return false;
}

LogLevel ClassifyLogLevel(JsOutputKind kind, const std::string& message) {
    if (kind == JsOutputKind::LogError) {
        return LogLevel::Error;
    }
    const std::string lower = ToLowerStr(message.substr(0, std::min<size_t>(message.size(), 24)));
    if (StartsWithAny(lower, {"[debug]", "[reze debug]", "[reze-js debug]", "debug:"})) {
        return LogLevel::Debug;
    }
    if (StartsWithAny(lower, {"[warn]", "[reze warn]", "[reze-js warn]", "warn:"})) {
        return LogLevel::Warn;
    }
    return LogLevel::Info;
}

std::string FormatUtcTimestamp() {
    using namespace std::chrono;
    const auto now = system_clock::now();
    long long ms = duration_cast<milliseconds>(now.time_since_epoch()).count() % 1000;
    if (ms < 0) ms += 1000;
    const std::time_t secs = system_clock::to_time_t(now);
    std::tm utc{};
    gmtime_r(&secs, &utc);
    char buf[80];
    std::snprintf(buf, sizeof(buf), "%04d-%02d-%02dT%02d:%02d:%02d.%03lldZ",
                  utc.tm_year + 1900, utc.tm_mon + 1, utc.tm_mday,
                  utc.tm_hour, utc.tm_min, utc.tm_sec, ms);
    return std::string(buf);
}

std::string FormatJsonLogLine(LogLevel level, const std::string& message) {
    size_t end = message.size();
    while (end > 0 && (message[end - 1] == '\n' || message[end - 1] == '\r')) {
        --end;
    }
    const std::string trimmed = (end == message.size()) ? message : message.substr(0, end);
    return "{\"ts\":\"" + FormatUtcTimestamp() +
           "\",\"level\":\"" + LogLevelName(level) +
           "\",\"msg\":\"" + vm_internal::EscapeJsonKey(trimmed) + "\"}";
}

void DispatchJsOutput(JsOutputKind kind, const std::string& message) {
    const LogConfig& cfg = GetLogConfig();
    const LogLevel level = ClassifyLogLevel(kind, message);
    if (static_cast<int>(level) < static_cast<int>(cfg.minLevel)) {
        return;
    }

    if (cfg.json) {
        const std::string line = FormatJsonLogLine(level, message);
        switch (kind) {
            case JsOutputKind::ServerPrint:
                engine::ServerPrint((line + "\n").c_str());
                break;
            case JsOutputKind::LogInfo:
                engine::LogInfo(line.c_str());
                break;
            case JsOutputKind::LogError:
                engine::LogError(line.c_str());
                break;
        }
        return;
    }

    switch (kind) {
        case JsOutputKind::ServerPrint:
            engine::ServerPrint(message.c_str());
            break;
        case JsOutputKind::LogInfo:
            engine::LogInfo(message.c_str());
            break;
        case JsOutputKind::LogError:
            engine::LogError(message.c_str());
            break;
    }
}

} // namespace

void EmitJsOutput(JSContext* ctx, JsOutputKind kind, const std::string& message) {
    auto* state = ctx ? GetCtxState(ctx) : nullptr;
    if (state && state != ActiveContextState()) {
        state->pendingOutput.push_back(PendingJsOutput{kind, message});
        return;
    }

    DispatchJsOutput(kind, message);
}

void FlushJsOutput(VmContextState* state) {
    if (!state) return;
    for (const auto& output : state->pendingOutput) {
        DispatchJsOutput(output.kind, output.message);
    }
    state->pendingOutput.clear();
}

} // namespace reze::js_host

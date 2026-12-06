#include "js/host_internal.h"

#include <array>
#include <fstream>
#include <filesystem>
#include <iterator>
#include <optional>
#include <string>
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

void BeginReloadTransaction() {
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
            engine::LogError(("[ReZE-JS ERROR] Failed to restore reload-transaction file: " +
                              path.string() + "\n").c_str());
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

void EmitJsOutput(JSContext* ctx, JsOutputKind kind, const std::string& message) {
    auto* state = GetCtxState(ctx);
    if (state && state != ActiveContextState()) {
        state->pendingOutput.push_back(PendingJsOutput{kind, message});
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

void FlushJsOutput(VmContextState* state) {
    if (!state) return;
    for (const auto& output : state->pendingOutput) {
        switch (output.kind) {
            case JsOutputKind::ServerPrint:
                engine::ServerPrint(output.message.c_str());
                break;
            case JsOutputKind::LogInfo:
                engine::LogInfo(output.message.c_str());
                break;
            case JsOutputKind::LogError:
                engine::LogError(output.message.c_str());
                break;
        }
    }
    state->pendingOutput.clear();
}

} // namespace reze::js_host

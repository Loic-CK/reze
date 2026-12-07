#include "bots/yapb_backend.h"

#include "bots/yapb_module.h"

#include <dlfcn.h>

#include <array>
#include <string>
#include <utility>

namespace reze::yapb {
namespace {

using GetBotApiFn = bot::IBotModule* (*)(int);

void* g_handle = nullptr;
bot::IBotModule* g_api = nullptr;
std::string g_version;

bool ValidEntity(int entity) {
    return entity >= 1 && entity <= kMaxPlayers;
}

} // namespace

bool Load(const std::string& cstrikeDir) {
    Shutdown();

    const std::string path = cstrikeDir + "/addons/yapb/bin/yapb.so";
    g_handle = dlopen(path.c_str(), RTLD_NOW | RTLD_NOLOAD);
    if (!g_handle) return false;

    dlerror();
    void* symbol = dlsym(g_handle, "GetBotAPI");
    if (dlerror() || !symbol) {
        Shutdown();
        return false;
    }

    GetBotApiFn getApi;
    static_assert(sizeof(getApi) == sizeof(symbol));
    __builtin_memcpy(&getApi, &symbol, sizeof(getApi));
    g_api = getApi(bot::kBotModuleVersion);
    if (!g_api || g_api->GetApiVersion() != bot::kBotModuleVersion) {
        Shutdown();
        return false;
    }

    g_version = g_api->GetBotVersion() ? g_api->GetBotVersion() : "";
    return true;
}

void Shutdown() {
    g_api = nullptr;
    g_version.clear();
    if (g_handle) {
        dlclose(g_handle);
        g_handle = nullptr;
    }
}

bool Available() {
    return g_api != nullptr;
}

std::string Version() {
    return g_version;
}

std::vector<int> List() {
    std::vector<int> entities;
    if (!g_api) return entities;
    for (int entity = 1; entity <= kMaxPlayers; ++entity) {
        if (g_api->IsBot(entity)) entities.push_back(entity);
    }
    return entities;
}

bool IsBot(int entity) {
    return g_api && ValidEntity(entity) && g_api->IsBot(entity);
}

bool GetState(int entity, BotState& state) {
    if (!IsBot(entity)) {
        state = {};
        return false;
    }

    state.available = true;
    state.alive = g_api->IsBotAlive(entity);
    if (float* origin = g_api->GetBotOrigin(entity)) {
        state.origin = {origin[0], origin[1], origin[2]};
    }
    state.node = g_api->GetCurrentNodeId(entity);
    state.goal = g_api->GetBotGoal(entity);
    state.task = g_api->GetBotTask(entity);
    state.taskData = g_api->GetBotTaskData(entity);
    state.difficulty = g_api->GetBotDifficulty(entity);
    state.personality = g_api->GetBotPersonality(entity);
    state.enemy = g_api->GetBotEnemy(entity);
    state.weapon = g_api->GetBotWeapon(entity);
    state.clip = g_api->GetBotAmmoInClip(entity);
    state.pathLength = g_api->GetBotPathLength(entity);
    state.stuck = g_api->IsBotStuck(entity);
    state.camping = g_api->IsBotCamping(entity);
    state.moving = g_api->IsBotMovement(entity);
    state.enemyReachable = g_api->IsBotEnemyReachable(entity);
    state.stuckTime = g_api->GetBotStuckTime(entity);
    return true;
}

bool AddBot(bool queue) {
    if (!g_api) return false;
    if (!queue) return SetQuota(GetQuota() + 1);
    return g_api->AddBot("", -1, -1, 0);
}

bool Kick(int entity, bool silent, bool reduceQuota) {
    return IsBot(entity) && g_api->KickBot(entity, silent, reduceQuota);
}

bool SetQuota(int count) {
    return g_api && count >= 0 && count <= kMaxPlayers && g_api->SetQuota(count);
}

int GetQuota() {
    return g_api ? g_api->GetQuota() : 0;
}

bool SetGoal(int entity, const Vec3& goal) {
    if (!IsBot(entity)) return false;
    float origin[3] = {goal.x, goal.y, goal.z};
    g_api->SetBotGoalOrigin(entity, origin);
    return true;
}

bool SetGoalNode(int entity, int node) {
    if (!IsBot(entity) || !g_api->HasGraph() || !g_api->IsNodeValid(node)) return false;
    g_api->SetBotGoal(entity, node);
    return true;
}

bool SetMovement(int entity, bool move) {
    if (!IsBot(entity)) return false;
    g_api->SetBotMovement(entity, move);
    return true;
}

bool SetLookAt(int entity, const Vec3* origin) {
    if (!IsBot(entity)) return false;
    float target[3] = {
        origin ? origin->x : 0.0f,
        origin ? origin->y : 0.0f,
        origin ? origin->z : 0.0f,
    };
    g_api->SetBotLookAt(entity, target);
    return true;
}

int GetPathNode(int entity, int offset) {
    if (!IsBot(entity) || offset < 0) return -1;
    return g_api->GetBotPathNode(entity, offset);
}

bool SetDifficulty(int entity, int difficulty) {
    return IsBot(entity) && g_api->SetBotDifficulty(entity, difficulty);
}

bool SetPersonality(int entity, int personality) {
    return IsBot(entity) && g_api->SetBotPersonality(entity, personality);
}

bool HasGraph() {
    return g_api && g_api->HasGraph();
}

int GetNodeCount() {
    return g_api ? g_api->GetNodeCount() : 0;
}

int FindNearestNode(const Vec3& origin, float maxDistance) {
    if (!g_api || !g_api->HasGraph()) return -1;
    float pos[3] = {origin.x, origin.y, origin.z};
    return maxDistance > 0.0f ? g_api->FindNearestNode(pos, maxDistance) : g_api->GetNearestNode(pos);
}

bool GetNodeOrigin(int node, Vec3& out) {
    if (!g_api || !g_api->HasGraph() || !g_api->IsNodeValid(node)) return false;
    float* origin = g_api->GetNodeOrigin(node);
    if (!origin) return false;
    out = {origin[0], origin[1], origin[2]};
    return true;
}

int GetNodeFlags(int node) {
    if (!g_api || !g_api->HasGraph() || !g_api->IsNodeValid(node)) return 0;
    return g_api->GetNodeFlags(node);
}

bool IsNodeReachable(int srcNode, int destNode) {
    if (!g_api || !g_api->HasGraph() || !g_api->IsNodeValid(srcNode) || !g_api->IsNodeValid(destNode)) {
        return false;
    }
    return g_api->IsNodeReachable(srcNode, destNode);
}

float GetNodeDistance(int srcNode, int destNode) {
    if (!g_api || !g_api->HasGraph() || !g_api->IsNodeValid(srcNode) || !g_api->IsNodeValid(destNode)) {
        return -1.0f;
    }
    return g_api->GetNodeDistance(srcNode, destNode);
}

bool SetChatMode(int entity, const std::string& mode) {
    if (!IsBot(entity)) return false;
    bot::IBotChatAPI* chat = g_api->GetChatAPI();
    if (!chat) return false;
    bot::BotChatMode parsed = bot::BotChatMode::Invalid;
    if (mode == "auto") parsed = bot::BotChatMode::Auto;
    else if (mode == "manual") parsed = bot::BotChatMode::Manual;
    else if (mode == "off") parsed = bot::BotChatMode::Off;
    else return false;
    return chat->SetBotChatMode(entity, parsed);
}

std::string GetChatMode(int entity) {
    if (!IsBot(entity)) return "invalid";
    bot::IBotChatAPI* chat = g_api->GetChatAPI();
    if (!chat) return "invalid";
    switch (chat->GetBotChatMode(entity)) {
        case bot::BotChatMode::Auto:
            return "auto";
        case bot::BotChatMode::Manual:
            return "manual";
        case bot::BotChatMode::Off:
            return "off";
        default:
            return "invalid";
    }
}

bool SendChat(int entity, const std::string& message, bool teamOnly, bool force) {
    if (!IsBot(entity) || message.empty()) return false;
    bot::IBotChatAPI* chat = g_api->GetChatAPI();
    if (!chat) return false;
    return chat->SendBotChat(entity, message.c_str(), teamOnly, force);
}

} // namespace reze::yapb

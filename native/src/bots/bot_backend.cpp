#include "bots/bot_backend.h"
#include "bridge/native_bots.h"

namespace reze::bots_backend {
namespace {
Backend current = Backend::Yapb;
}

bool IsNativeActive() { return current == Backend::Native; }
std::string BackendName() { return IsNativeActive() ? "native" : "yapb"; }

bool SetBackend(const std::string& name) {
    if (name != "native" && name != "yapb") return false;
    const auto next = name == "native" ? Backend::Native : Backend::Yapb;
    if (current == next) return true;
    const auto previous = current;
    current = next; // Disconnect callbacks must not enqueue replacements on the old backend.
    if (previous == Backend::Native) {
        native_bots::SetQuota(0);
        native_bots::DropAll();
    } else if (yapb::Available()) {
        yapb::SetQuota(0);
    }
    return true;
}

void SetNativeConfig(int difficulty, int personality, int fps, const std::string& prefix) {
    native_bots::SetConfig(difficulty, personality, fps, prefix);
}

bool Available() {
    return IsNativeActive() ? native_bots::Available() : yapb::Available();
}

std::string Version() {
    return IsNativeActive() ? native_bots::Version() : yapb::Version();
}

std::vector<int> List() {
    return IsNativeActive() ? native_bots::List() : yapb::List();
}

bool IsBot(int entity) {
    return yapb::IsBot(entity) || native_bots::IsBot(entity);
}

bool GetState(int entity, yapb::BotState& state) {
    return IsNativeActive() ? native_bots::GetState(entity, state) : yapb::GetState(entity, state);
}

bool AddBot(bool queue) {
    return IsNativeActive() ? native_bots::AddBot(queue) : yapb::AddBot(queue);
}

bool Kick(int entity, bool silent, bool reduceQuota) {
    return IsNativeActive() ? native_bots::Kick(entity, silent, reduceQuota) : yapb::Kick(entity, silent, reduceQuota);
}

bool SetQuota(int count) {
    return IsNativeActive() ? native_bots::SetQuota(count) : yapb::SetQuota(count);
}

int GetQuota() {
    return IsNativeActive() ? native_bots::GetQuota() : yapb::GetQuota();
}

bool SetGoal(int entity, const Vec3& goal) {
    return IsNativeActive() ? native_bots::SetGoal(entity, goal) : yapb::SetGoal(entity, goal);
}

bool SetGoalNode(int entity, int node) {
    return IsNativeActive() ? native_bots::SetGoalNode(entity, node) : yapb::SetGoalNode(entity, node);
}

bool SetMovement(int entity, bool move) {
    return IsNativeActive() ? native_bots::SetMovement(entity, move) : yapb::SetMovement(entity, move);
}

bool SetLookAt(int entity, const Vec3* origin) {
    return IsNativeActive() ? native_bots::SetLookAt(entity, origin) : yapb::SetLookAt(entity, origin);
}

int GetPathNode(int entity, int offset) {
    return IsNativeActive() ? -1 : yapb::GetPathNode(entity, offset);
}

bool SetDifficulty(int entity, int difficulty) {
    return IsNativeActive() ? native_bots::SetDifficulty(entity, difficulty) : yapb::SetDifficulty(entity, difficulty);
}

bool SetPersonality(int entity, int personality) {
    return IsNativeActive() ? native_bots::SetPersonality(entity, personality) : yapb::SetPersonality(entity, personality);
}

bool HasGraph() {
    return IsNativeActive() ? bot_brain::GetStatus().navLoaded : yapb::HasGraph();
}

int GetNodeCount() {
    return IsNativeActive() ? bot_brain::GetStatus().polyCount : yapb::GetNodeCount();
}

int FindNearestNode(const Vec3& origin, float maxDistance) {
    return IsNativeActive() ? bot_brain::FindNearestNavPoly(origin, maxDistance) : yapb::FindNearestNode(origin, maxDistance);
}

bool GetNodeOrigin(int node, Vec3& out) {
    return IsNativeActive() ? bot_brain::GetNavPolyOrigin(node, out) : yapb::GetNodeOrigin(node, out);
}

int GetNodeFlags(int node) {
    return IsNativeActive() ? 0 : yapb::GetNodeFlags(node);
}

bool IsNodeReachable(int srcNode, int destNode) {
    if (!IsNativeActive()) return yapb::IsNodeReachable(srcNode, destNode);
    const int count = GetNodeCount();
    return HasGraph() && srcNode >= 0 && destNode >= 0 && srcNode < count && destNode < count;
}

float GetNodeDistance(int srcNode, int destNode) {
    if (!IsNativeActive()) return yapb::GetNodeDistance(srcNode, destNode);
    Vec3 a, b;
    return GetNodeOrigin(srcNode, a) && GetNodeOrigin(destNode, b) ? a.distTo(b) : -1.0f;
}

bool SetChatMode(int entity, const std::string& mode) {
    return IsNativeActive() ? native_bots::SetChatMode(entity, mode) : yapb::SetChatMode(entity, mode);
}

std::string GetChatMode(int entity) {
    return IsNativeActive() ? native_bots::GetChatMode(entity) : yapb::GetChatMode(entity);
}

bool SendChat(int entity, const std::string& message, bool teamOnly, bool force) {
    return IsNativeActive() ? native_bots::SendChat(entity, message, teamOnly, force) : yapb::SendChat(entity, message, teamOnly, force);
}

} // namespace reze::bots_backend

#pragma once

#include "engine_api.h"

#include <string>
#include <vector>

namespace reze::yapb {

struct BotState {
    bool available = false;
    bool alive = false;
    Vec3 origin{};
    int node = -1;
    int goal = -1;
    int task = 0;
    int taskData = -1;
    int difficulty = -1;
    int personality = -1;
    int enemy = 0;
    int weapon = 0;
    int clip = 0;
    int pathLength = 0;
    bool stuck = false;
    bool camping = false;
    bool moving = true;
    bool enemyReachable = false;
    float stuckTime = 0.0f;
};

bool Load(const std::string& cstrikeDir);
void Shutdown();
bool Available();
std::string Version();
std::vector<int> List();
bool IsBot(int entity);
bool GetState(int entity, BotState& state);
bool AddBot(bool queue);
bool Kick(int entity, bool silent = false, bool reduceQuota = true);
bool SetQuota(int count);
int GetQuota();
bool SetGoal(int entity, const Vec3& goal);
bool SetGoalNode(int entity, int node);
bool SetMovement(int entity, bool move);
bool SetLookAt(int entity, const Vec3* origin);
int GetPathNode(int entity, int offset);
bool SetDifficulty(int entity, int difficulty);
bool SetPersonality(int entity, int personality);
bool HasGraph();
int GetNodeCount();
int FindNearestNode(const Vec3& origin, float maxDistance = 0.0f);
bool GetNodeOrigin(int node, Vec3& out);
int GetNodeFlags(int node);
bool IsNodeReachable(int srcNode, int destNode);
float GetNodeDistance(int srcNode, int destNode);
bool SetChatMode(int entity, const std::string& mode);
std::string GetChatMode(int entity);
bool SendChat(int entity, const std::string& message, bool teamOnly = false, bool force = false);

} // namespace reze::yapb

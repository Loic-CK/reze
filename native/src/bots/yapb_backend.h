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
bool Kick(int entity);
bool SetQuota(int count);
int GetQuota();
bool SetGoal(int entity, const Vec3& goal);
bool SetDifficulty(int entity, int difficulty);
bool SetPersonality(int entity, int personality);

} // namespace reze::yapb

#pragma once

#include "engine_api.h"

#include <array>
#include <condition_variable>
#include <deque>
#include <mutex>
#include <string>
#include <thread>
#include <unordered_map>
#include <vector>

namespace reze::bot_telemetry::detail {

constexpr size_t kSamples = 1024;
constexpr double kSurvivalSeconds = 6.0;
constexpr int kOnGround = 1 << 9;
constexpr int kFrozen = 1 << 12;
constexpr int kDucking = 1 << 14;
constexpr size_t kMaxFileBytes = 400000;

struct Sample {
    Vec3 pos{};
    double time = 0;
    int stage = 0;
    bool zombie = false;
    bot_nav::NavEdgeKind kind = bot_nav::NavEdgeKind::Walk;
};

struct Slot {
    std::array<Sample, kSamples> samples{};
    size_t head = 0;
    size_t count = 0;
    float trust = 1;
    bool revoked = false;
    Sample last{};
    bool hasLast = false;
    Vec3 observed{};
    double observedAt = -1;
    bool onGround = true;
    bool zombie = false;
    bool airborne = false;
    double takeoffAt = 0;
    int airJumps = 0;
};

struct Node {
    Vec3 pos{};
    Vec3 aim{};
    int stage = 0;
    bool zombie = false;
    float defend = 0;
    float grenade = 0;
    float denial = 0;
    float grief = 0;
    float hazard = 0;
};

struct Edge {
    uint32_t from = 0;
    uint32_t to = 0;
    bot_nav::NavEdgeKind kind = bot_nav::NavEdgeKind::Walk;
    float weight = 0;
    uint32_t rounds = 0;
    uint32_t lastRound = 0;
};

struct Graph {
    std::vector<Node> nodes;
    std::vector<Edge> edges;
    uint32_t round = 0;
};

struct Key {
    int x;
    int y;
    int z;
    int stage;
    bool zombie;

    bool operator==(const Key&) const = default;
};

struct KeyHash {
    size_t operator()(const Key& key) const {
        size_t hash = 2166136261u;
        for (int value : {key.x, key.y, key.z, key.stage, int(key.zombie)})
            hash = (hash ^ static_cast<uint32_t>(value)) * 16777619u;
        return hash;
    }
};

struct Job {
    bool load = false;
    uint64_t session = 0;
    uint64_t epoch = 0;
    std::string path;
    std::string bspPath;
    Graph graph;
};

struct Result {
    bool load = false;
    uint64_t session = 0;
    Graph graph;
    std::string error;
    bool writable = true;
};

struct WorkerPool {
    std::mutex mutex;
    std::condition_variable wake;
    std::deque<Job> jobs;
    std::deque<Result> results;
    std::unordered_map<std::string, uint64_t> epochs;
    bool stopping = false;
    std::thread worker;

    void stopAndJoin();
    ~WorkerPool();
};

struct State {
    Config config{};
    Stats stats{};
    Graph graph{};
    std::array<Slot, kMaxPlayers + 1> slots{};
    std::unordered_map<Key, uint32_t, KeyHash> nodes;
    std::unordered_map<uint64_t, size_t> edges;
    int stage = 0;
    bool active = false;
    bool dirty = false;
    bool navDirty = false;
    bool writable = true;
    double nextSave = 0;
    uint64_t session = 0;
    std::string path;
    std::string bspPath;
    WorkerPool pool{};
};

// Single owner of all mutable telemetry, graph, index, and worker state.
extern State g_state;

bool Finite(const Vec3& position);
void Reindex();
void Compact();
void ClearPending(Slot& slot);
uint64_t Fingerprint(const std::string& path);
std::vector<unsigned char> Encode(const Graph& graph, uint64_t fingerprint);
Graph Decode(const std::vector<unsigned char>& bytes, uint64_t fingerprint);
void Worker();

} // namespace reze::bot_telemetry::detail

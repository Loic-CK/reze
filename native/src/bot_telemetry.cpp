#include "engine_api.h"

#include <algorithm>
#include <array>
#include <cerrno>
#include <condition_variable>
#include <cstdio>
#include <cstring>
#include <deque>
#include <filesystem>
#include <fstream>
#include <limits>
#include <mutex>
#include <stdexcept>
#include <thread>
#include <unordered_map>
#include <utility>
#include <unistd.h>

namespace reze::bot_telemetry {
namespace {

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
    size_t head = 0, count = 0;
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
    Vec3 pos{}, aim{};
    int stage = 0;
    bool zombie = false;
    float defend = 0, grenade = 0, denial = 0, grief = 0, hazard = 0;
};

struct Edge {
    uint32_t from = 0, to = 0;
    bot_nav::NavEdgeKind kind = bot_nav::NavEdgeKind::Walk;
    float weight = 0;
    uint32_t rounds = 0, lastRound = 0;
};

struct Graph {
    std::vector<Node> nodes;
    std::vector<Edge> edges;
    uint32_t round = 0;
};

struct Key {
    int x, y, z, stage;
    bool zombie;
    bool operator==(const Key&) const = default;
};

struct KeyHash {
    size_t operator()(const Key& k) const {
        size_t h = 2166136261u;
        for (int v : {k.x, k.y, k.z, k.stage, int(k.zombie)})
            h = (h ^ static_cast<uint32_t>(v)) * 16777619u;
        return h;
    }
};

struct Job {
    bool load = false;
    uint64_t session = 0, epoch = 0;
    std::string path, bspPath;
    Graph graph;
};

struct Result {
    bool load = false;
    uint64_t session = 0;
    Graph graph;
    std::string error;
    bool writable = true;
};

Config g_config{};
Stats g_stats{};
Graph g_graph{};
std::array<Slot, kMaxPlayers + 1> g_slots{};
std::unordered_map<Key, uint32_t, KeyHash> g_nodes;
std::unordered_map<uint64_t, size_t> g_edges;
int g_stage = 0;
bool g_active = false, g_dirty = false, g_navDirty = false, g_writable = true;
double g_nextSave = 0;
uint64_t g_session = 0;
std::string g_path, g_bspPath;
struct WorkerPool {
    std::mutex mutex;
    std::condition_variable wake;
    std::deque<Job> jobs;
    std::deque<Result> results;
    std::unordered_map<std::string, uint64_t> epochs;
    bool stopping = false;
    std::thread worker;

    void stopAndJoin() {
        {
            std::lock_guard lock(mutex);
            stopping = true;
            wake.notify_one();
        }
        if (worker.joinable()) {
            worker.join();
        }
    }

    ~WorkerPool() {
        stopAndJoin();
    }
};

WorkerPool g_pool{};

bool Finite(const Vec3& p) {
    return std::isfinite(p.x) && std::isfinite(p.y) && std::isfinite(p.z) &&
           std::fabs(p.x) < 131072 && std::fabs(p.y) < 131072 && std::fabs(p.z) < 131072;
}

Key NodeKey(const Vec3& p, int stage, bool zombie) {
    return {int(std::floor(p.x / 64)), int(std::floor(p.y / 64)),
            int(std::floor(p.z / 32)), stage, zombie};
}

uint64_t EdgeKey(uint32_t from, uint32_t to, bot_nav::NavEdgeKind kind) {
    return (uint64_t(from) << 32) | (uint64_t(to) << 8) | uint32_t(kind);
}

void Reindex() {
    g_nodes.clear();
    g_edges.clear();
    for (uint32_t i = 0; i < g_graph.nodes.size(); ++i) {
        const auto& n = g_graph.nodes[i];
        g_nodes.emplace(NodeKey(n.pos, n.stage, n.zombie), i);
    }
    for (size_t i = 0; i < g_graph.edges.size(); ++i) {
        const auto& e = g_graph.edges[i];
        g_edges.emplace(EdgeKey(e.from, e.to, e.kind), i);
    }
}

void Compact() {
    const auto oldNodes = g_graph.nodes.size(), oldEdges = g_graph.edges.size();
    std::erase_if(g_graph.edges, [](const Edge& e) {
        const auto age = g_graph.round - e.lastRound;
        return e.weight < 0.25f || age > 32 || (e.rounds < 2 && age > 8);
    });
    std::vector<bool> keep(g_graph.nodes.size(), false);
    for (const auto& e : g_graph.edges) keep[e.from] = keep[e.to] = true;
    std::vector<uint32_t> indices(g_graph.nodes.size());
    size_t next = 0;
    for (size_t i = 0; i < g_graph.nodes.size(); ++i) {
        const auto& n = g_graph.nodes[i];
        if (!keep[i] && std::max({n.defend, n.grenade, n.denial, n.grief, n.hazard}) < 0.25f) continue;
        indices[i] = uint32_t(next);
        g_graph.nodes[next++] = n;
    }
    g_graph.nodes.resize(next);
    for (auto& e : g_graph.edges) { e.from = indices[e.from]; e.to = indices[e.to]; }
    Reindex();
    if (oldNodes != next || oldEdges != g_graph.edges.size()) g_dirty = g_navDirty = true;
}

int GetNode(const Vec3& pos, int stage, bool zombie) {
    const auto key = NodeKey(pos, stage, zombie);
    const auto it = g_nodes.find(key);
    if (it != g_nodes.end()) return int(it->second);
    if (g_graph.nodes.size() >= size_t(g_config.maxNodes)) {
        ++g_stats.capacityDrops;
        return -1;
    }
    const auto id = uint32_t(g_graph.nodes.size());
    g_graph.nodes.push_back(Node{pos, {}, stage, zombie});
    g_nodes.emplace(key, id);
    return int(id);
}

void ClearPending(Slot& slot) {
    g_stats.rejected += slot.count;
    slot.head = slot.count = 0;
    slot.hasLast = false;
    slot.observedAt = -1;
    slot.airborne = false;
    slot.airJumps = 0;
}

bool Eligible(int id) {
    return id >= 1 && id <= kMaxPlayers && engine::IsPlayerConnected(id) &&
           !engine::IsPlayerBot(id) && !engine::IsPlayerHltv(id) && engine::IsPlayerAlive(id) &&
           (engine::GetPlayerTeam(id) == CsTeam::CT || engine::GetPlayerTeam(id) == CsTeam::Terrorist) &&
           !(engine::GetPlayerFlags(id) & kFrozen) && !engine::IsFreezePeriod() &&
           (engine::GetPlayerMoveType(id) == 3 || engine::GetPlayerMoveType(id) == 5) &&
           engine::GetPlayerMaxSpeed(id) > 1;
}

void Merge(const Sample& a, const Sample& b, float trust) {
    if (a.stage != b.stage || a.zombie != b.zombie || b.pos.distTo(a.pos) > 512) return;
    const int from = GetNode(a.pos, a.stage, a.zombie);
    const int to = GetNode(b.pos, b.stage, b.zombie);
    if (from < 0 || to < 0 || from == to) return;
    const auto key = EdgeKey(uint32_t(from), uint32_t(to), b.kind);
    auto it = g_edges.find(key);
    if (it == g_edges.end()) {
        if (g_graph.edges.size() >= size_t(g_config.maxEdges)) {
            ++g_stats.capacityDrops;
            return;
        }
        it = g_edges.emplace(key, g_graph.edges.size()).first;
        g_graph.edges.push_back(Edge{uint32_t(from), uint32_t(to), b.kind});
    }
    auto& e = g_graph.edges[it->second];
    // Repeated laps in one round cannot promote a route or overwhelm other players.
    if (e.lastRound != g_graph.round) {
        e.lastRound = g_graph.round;
        e.rounds = std::min(65535u, e.rounds + 1);
        e.weight = std::min(100.0f, e.weight + trust);
        g_dirty = g_navDirty = true;
    }
    ++g_stats.accepted;
}

void Mature(Slot& slot, double now) {
    for (int work = 0; work < 8 && slot.count > 0; ++work) {
        const auto& s = slot.samples[slot.head];
        if (now - s.time < kSurvivalSeconds) break;
        if (slot.hasLast) Merge(slot.last, s, slot.trust);
        slot.last = s;
        slot.hasLast = true;
        slot.head = (slot.head + 1) % kSamples;
        --slot.count;
    }
}

void Append(Slot& slot, const Sample& s) {
    if (slot.count == kSamples) {
        ClearPending(slot);
        ++g_stats.capacityDrops;
    }
    slot.samples[(slot.head + slot.count) % kSamples] = s;
    ++slot.count;
}

uint64_t Hash(const unsigned char* bytes, size_t size, uint64_t h = 14695981039346656037ull) {
    for (size_t i = 0; i < size; ++i) h = (h ^ bytes[i]) * 1099511628211ull;
    return h;
}

uint64_t Fingerprint(const std::string& path) {
    std::ifstream f(path, std::ios::binary);
    if (!f) throw std::runtime_error("cannot read map fingerprint: " + path);
    std::array<unsigned char, 65536> buf{};
    uint64_t hash = 14695981039346656037ull;
    size_t total = 0;
    while (f) {
        f.read(reinterpret_cast<char*>(buf.data()), buf.size());
        const auto n = size_t(f.gcount());
        total += n;
        if (total > 512 * 1024 * 1024) throw std::runtime_error("BSP exceeds fingerprint size limit");
        hash = Hash(buf.data(), n, hash);
    }
    if (!f.eof()) throw std::runtime_error("BSP fingerprint read failed");
    return hash;
}

void Put32(std::vector<unsigned char>& bytes, uint32_t v) {
    for (int i = 0; i < 4; ++i) bytes.push_back(static_cast<unsigned char>(v >> (8 * i)));
}

void Put64(std::vector<unsigned char>& bytes, uint64_t v) {
    Put32(bytes, uint32_t(v));
    Put32(bytes, uint32_t(v >> 32));
}

void PutFloat(std::vector<unsigned char>& bytes, float f) {
    uint32_t bits;
    static_assert(sizeof(bits) == sizeof(f));
    std::memcpy(&bits, &f, sizeof(bits));
    Put32(bytes, bits);
}
void PutVec(std::vector<unsigned char>& bytes, const Vec3& v) {
    PutFloat(bytes, v.x); PutFloat(bytes, v.y); PutFloat(bytes, v.z);
}

struct Reader {
    const std::vector<unsigned char>& bytes;
    size_t at = 0;
    uint32_t u32() {
        if (at + 4 > bytes.size()) throw std::runtime_error("truncated bot graph");
        uint32_t v = 0;
        for (int i = 0; i < 4; ++i) v |= uint32_t(bytes[at++]) << (8 * i);
        return v;
    }
    uint64_t u64() { const uint64_t lo = u32(); return lo | (uint64_t(u32()) << 32); }
    float number() {
        const auto bits = u32();
        float v;
        std::memcpy(&v, &bits, sizeof(v));
        if (!std::isfinite(v)) throw std::runtime_error("non-finite bot graph value");
        return v;
    }
    Vec3 vec() {
        const float x = number(), y = number(), z = number();
        Vec3 v{x, y, z};
        if (!Finite(v)) throw std::runtime_error("out-of-range bot graph coordinate");
        return v;
    }
    float weight() {
        const float v = number();
        if (v < 0 || v > 100) throw std::runtime_error("out-of-range bot graph weight");
        return v;
    }
};

std::vector<unsigned char> Encode(const Graph& graph, uint64_t fingerprint) {
    std::vector<unsigned char> out;
    out.reserve(40 + graph.nodes.size() * 52 + graph.edges.size() * 24);
    Put32(out, 0x314E5A52); // RZN1, little endian, no compiler struct padding.
    Put32(out, 1);
    Put64(out, fingerprint);
    Put32(out, uint32_t(graph.nodes.size()));
    Put32(out, uint32_t(graph.edges.size()));
    Put32(out, graph.round);
    for (const auto& n : graph.nodes) {
        PutVec(out, n.pos); PutVec(out, n.aim);
        Put32(out, uint32_t(n.stage)); Put32(out, n.zombie ? 1 : 0);
        for (float v : {n.defend, n.grenade, n.denial, n.grief, n.hazard}) PutFloat(out, v);
    }
    for (const auto& e : graph.edges) {
        Put32(out, e.from); Put32(out, e.to); Put32(out, uint32_t(e.kind));
        PutFloat(out, e.weight); Put32(out, e.rounds); Put32(out, e.lastRound);
    }
    Put64(out, Hash(out.data(), out.size()));
    return out;
}

Graph Decode(const std::vector<unsigned char>& bytes, uint64_t fingerprint) {
    if (bytes.size() < 36 || bytes.size() > kMaxFileBytes) throw std::runtime_error("invalid bot graph size");
    Reader r{bytes};
    if (r.u32() != 0x314E5A52 || r.u32() != 1) throw std::runtime_error("unsupported bot graph format");
    if (r.u64() != fingerprint) throw std::runtime_error("BSP changed; cached bot graph rejected");
    const uint32_t nodes = r.u32(), edges = r.u32();
    if (nodes > 2500 || edges > 8000 || bytes.size() != 36 + size_t(nodes) * 52 + size_t(edges) * 24)
        throw std::runtime_error("invalid bot graph counts");
    Graph graph;
    graph.round = r.u32();
    if (graph.round >= std::numeric_limits<uint32_t>::max() - 100000)
        throw std::runtime_error("invalid bot graph round serial");
    for (uint32_t i = 0; i < nodes; ++i) {
        Node n;
        n.pos = r.vec(); n.aim = r.vec();
        const auto stage = r.u32(), zombie = r.u32();
        if (stage > 4096 || zombie > 1) throw std::runtime_error("invalid bot graph stage/team");
        n.stage = int(stage); n.zombie = zombie != 0;
        n.defend = r.weight(); n.grenade = r.weight(); n.denial = r.weight();
        n.grief = r.weight(); n.hazard = r.weight();
        graph.nodes.push_back(n);
    }
    for (uint32_t i = 0; i < edges; ++i) {
        Edge e;
        e.from = r.u32(); e.to = r.u32();
        const auto kind = r.u32();
        e.weight = r.weight(); e.rounds = r.u32(); e.lastRound = r.u32();
        if (e.from >= nodes || e.to >= nodes || e.from == e.to ||
            kind > uint32_t(bot_nav::NavEdgeKind::Swim) || e.rounds > 65535 || e.lastRound > graph.round)
            throw std::runtime_error("invalid bot graph edge");
        const auto& a = graph.nodes[e.from];
        const auto& b = graph.nodes[e.to];
        if (a.stage != b.stage || a.zombie != b.zombie || a.pos.distTo(b.pos) > 512)
            throw std::runtime_error("invalid bot graph connection");
        e.kind = static_cast<bot_nav::NavEdgeKind>(kind);
        graph.edges.push_back(e);
    }
    if (r.u64() != Hash(bytes.data(), bytes.size() - 8)) throw std::runtime_error("bot graph checksum mismatch");
    return graph;
}

void Worker() {
    // Every filesystem operation, including reads and directory creation, stays here.
    std::unordered_map<std::string, uint64_t> fingerprints;
    for (;;) {
        Job job;
        {
            std::unique_lock lock(g_pool.mutex);
            g_pool.wake.wait(lock, [] { return g_pool.stopping || !g_pool.jobs.empty(); });
            if (g_pool.jobs.empty() && g_pool.stopping) return;
            job = std::move(g_pool.jobs.front());
            g_pool.jobs.pop_front();
        }
        Result result{job.load, job.session, {}, {}};
        bool invalidData = false;
        try {
            if (job.load || !fingerprints.contains(job.bspPath)) fingerprints[job.bspPath] = Fingerprint(job.bspPath);
            const auto fingerprint = fingerprints.at(job.bspPath);
            if (job.load) {
                if (std::filesystem::exists(job.path)) {
                    const auto size = std::filesystem::file_size(job.path);
                    if (size > kMaxFileBytes) {
                        invalidData = true;
                        throw std::runtime_error("oversized bot graph rejected");
                    }
                    std::ifstream f(job.path, std::ios::binary);
                    std::vector<unsigned char> bytes(static_cast<size_t>(size));
                    f.read(reinterpret_cast<char*>(bytes.data()), static_cast<std::streamsize>(bytes.size()));
                    if (!f) throw std::runtime_error("bot graph read failed");
                    invalidData = true;
                    result.graph = Decode(bytes, fingerprint);
                    invalidData = false;
                }
            } else {
                std::filesystem::create_directories(std::filesystem::path(job.path).parent_path());
                const auto bytes = Encode(job.graph, fingerprint);
                const std::string tmp = job.path + ".tmp";
                FILE* f = std::fopen(tmp.c_str(), "wb");
                if (!f) throw std::runtime_error("cannot create bot graph checkpoint: " + std::string(std::strerror(errno)));
                const bool written = std::fwrite(bytes.data(), 1, bytes.size(), f) == bytes.size();
                const bool flushed = std::fflush(f) == 0 && ::fsync(::fileno(f)) == 0;
                const bool closed = std::fclose(f) == 0;
                if (!written || !flushed || !closed) {
                    std::filesystem::remove(tmp);
                    throw std::runtime_error("bot graph checkpoint write failed");
                }
                // A reset invalidates even a save already in flight, before its rename.
                std::lock_guard lock(g_pool.mutex);
                if (g_pool.epochs[job.path] == job.epoch) std::filesystem::rename(tmp, job.path);
                else std::filesystem::remove(tmp);
            }
        } catch (const std::exception& e) {
            result.error = e.what();
            if (job.load && invalidData) {
                std::error_code ec;
                const std::string rejected = job.path + ".rejected";
                if (std::filesystem::exists(rejected, ec)) {
                    result.writable = false;
                    result.error += "; existing quarantine retained; persistence disabled";
                } else if (!ec) {
                    std::filesystem::rename(job.path, rejected, ec);
                }
                if (ec) {
                    result.writable = false;
                    result.error += "; quarantine failed: " + ec.message();
                }
            } else if (job.load) {
                result.writable = false;
                result.error += "; original graph retained; persistence disabled";
            }
        }
        {
            std::lock_guard lock(g_pool.mutex);
            g_pool.results.push_back(std::move(result));
        }
    }
}

void Queue(bool load) {
    if (g_path.empty() || (!load && !g_writable)) return;
    std::lock_guard lock(g_pool.mutex);
    if (!g_pool.worker.joinable()) {
        g_pool.stopping = false;
        g_pool.worker = std::thread(Worker);
    }
    if (!load) {
        // Coalesce checkpoints, but never discard another map's final checkpoint.
        for (auto& job : g_pool.jobs) {
            if (!job.load && job.path == g_path && job.epoch == g_pool.epochs[g_path]) {
                job.graph = g_graph;
                g_dirty = false;
                return;
            }
        }
    }
    if (g_pool.jobs.size() >= 8) {
        g_stats.lastError = "bot graph I/O queue full; checkpoint not queued";
        engine::LogError(g_stats.lastError.c_str());
        return;
    }
    g_pool.jobs.push_back(Job{load, g_session, g_pool.epochs[g_path], g_path, g_bspPath, load ? Graph{} : g_graph});
    if (!load) g_dirty = false;
    g_pool.wake.notify_one();
}

void Publish() {
    std::vector<bot_nav::LearnedRoute> routes;
    if (g_config.enabled && g_config.influenceNav) {
        routes.reserve(g_graph.edges.size());
        for (const auto& e : g_graph.edges) {
            if (e.rounds < 2 || e.weight < 1) continue;
            const auto& a = g_graph.nodes[e.from];
            const auto& b = g_graph.nodes[e.to];
            routes.push_back({a.pos, b.pos, a.stage, a.zombie, e.kind, e.weight,
                              std::max(a.hazard, b.hazard) + std::max(a.grief, b.grief), int(e.rounds)});
        }
    }
    bot_nav::SetLearnedRoutes(routes);
    g_navDirty = false;
}

} // namespace

bool Configure(const Config& config) {
    if (config.maxNodes < 1 || config.maxNodes > 2500 || config.maxEdges < 1 || config.maxEdges > 8000 ||
        !std::isfinite(config.sessionDecay) || config.sessionDecay <= 0 || config.sessionDecay > 1) return false;
    g_config = config;
    if (g_graph.nodes.size() > size_t(config.maxNodes)) g_graph.nodes.resize(size_t(config.maxNodes));
    std::erase_if(g_graph.edges, [](const Edge& e) {
        return e.from >= g_graph.nodes.size() || e.to >= g_graph.nodes.size();
    });
    if (g_graph.edges.size() > size_t(config.maxEdges)) g_graph.edges.resize(size_t(config.maxEdges));
    Reindex();
    if (!g_config.enabled) for (auto& s : g_slots) ClearPending(s);
    Publish();
    return true;
}

void OnMapStart() {
    ++g_session;
    g_graph = {};
    g_stats = {};
    g_nodes.clear(); g_edges.clear();
    for (auto& s : g_slots) ClearPending(s);
    g_active = false; g_stage = 0; g_dirty = false; g_navDirty = true;
    g_nextSave = 0;
    g_writable = true;
    const auto map = engine::GetMapName();
    if (map.empty() || map.find_first_not_of("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-") != std::string::npos) {
        g_path.clear();
        g_stats.lastError = "unsafe map name; bot graph persistence disabled";
        engine::LogError(g_stats.lastError.c_str());
        return;
    }
    g_path = engine::GetCstrikeDir() + "/addons/reze/data/bot_maps/" + map + ".rzn";
    g_bspPath = engine::GetCstrikeDir() + "/maps/" + map + ".bsp";
    Queue(true);
}

void OnMapEnd() {
    g_active = false;
    for (auto& s : g_slots) ClearPending(s);
    if (g_dirty && g_stats.loaded) Queue(false);
    g_dirty = false;
}

void Shutdown() {
    OnMapEnd();
    g_pool.stopAndJoin();
    Pump(engine::GetGameTime());
}

void SetContext(int stage, bool active) {
    stage = std::clamp(stage, 0, 4096);
    if (stage != g_stage || !active)
        for (auto& s : g_slots) ClearPending(s);
    g_stage = stage;
    g_active = active;
}

void BeginRound() {
    for (auto& s : g_slots) ClearPending(s);
    ++g_graph.round;
    Compact();
    if (g_navDirty) Publish();
    if (g_dirty && g_stats.loaded) Queue(false);
}

bool SetPlayerTrust(int id, float weight, bool rehabilitate) {
    if (id < 1 || id > kMaxPlayers || !std::isfinite(weight) || weight < 0 || weight > 2.5f ||
        !engine::IsPlayerConnected(id) || engine::IsPlayerBot(id) || engine::IsPlayerHltv(id)) return false;
    auto& s = g_slots[id];
    if (rehabilitate) s.revoked = false;
    if (s.revoked) weight = 0;
    if (weight < s.trust) ClearPending(s);
    s.trust = weight;
    return true;
}

void ForgetPlayer(int id) {
    if (id < 1 || id > kMaxPlayers) return;
    ClearPending(g_slots[id]);
    g_slots[id].trust = 1;
    g_slots[id].revoked = false;
}

void InvalidatePlayer(int id) {
    if (id >= 1 && id <= kMaxPlayers) ClearPending(g_slots[id]);
}

void Capture(int id, double now) {
    if (id < 1 || id > kMaxPlayers || !g_config.enabled || !g_active || !g_stats.loaded) return;
    auto& s = g_slots[id];
    if (!Eligible(id) || s.trust == 0 || !std::isfinite(now)) { ClearPending(s); return; }
    const auto pos = engine::GetPlayerOrigin(id);
    const auto vel = engine::GetPlayerVelocity(id);
    const bool zombie = engine::GetPlayerTeam(id) == CsTeam::Terrorist;
    const int flags = engine::GetPlayerFlags(id);
    const bool ground = (flags & kOnGround) != 0;
    const int moveType = engine::GetPlayerMoveType(id), water = engine::GetPlayerWaterLevel(id);
    const int groundEntity = engine::GetPlayerGroundEntity(id);
    if (ground && groundEntity > kMaxPlayers && engine::GetEntityVelocity(groundEntity).length() > 1) {
        ClearPending(s);
        return;
    }
    if (!Finite(pos) || !Finite(vel) || vel.length() > 1200) { ClearPending(s); return; }
    if (s.observedAt >= 0) {
        const double dt = now - s.observedAt;
        if (dt < 0 || dt > 1 || zombie != s.zombie ||
            pos.distTo(s.observed) > std::max(96.0, std::max(double(engine::GetPlayerMaxSpeed(id)), double(vel.length())) * dt * 1.5)) {
            ClearPending(s);
        } else if (dt < 0.05) {
            return;
        }
    }
    Mature(s, now);
    bot_nav::NavEdgeKind kind = bot_nav::NavEdgeKind::Walk;
    if (moveType == 5) kind = bot_nav::NavEdgeKind::Ladder;
    else if (water >= 2) kind = bot_nav::NavEdgeKind::Swim;
    else if (flags & kDucking) kind = bot_nav::NavEdgeKind::Crouch;

    if (!ground && moveType != 5 && water < 2) {
        if (s.observedAt >= 0 && s.onGround) {
            Append(s, Sample{s.observed, now, g_stage, zombie, bot_nav::NavEdgeKind::Walk});
            s.airborne = true; s.takeoffAt = now; s.airJumps = 0;
        }
        s.airJumps = std::max(s.airJumps, engine::GetPlayerAirJumpsUsed(id));
    } else {
        bool capture = s.count == 0 && !s.hasLast;
        if (s.airborne) {
            if (now - s.takeoffAt > 4) ClearPending(s);
            kind = s.airJumps > 0 ? bot_nav::NavEdgeKind::DoubleJump : bot_nav::NavEdgeKind::Jump;
            capture = true;
            s.airborne = false;
        }
        const Sample* prev = s.count ? &s.samples[(s.head + s.count - 1) % kSamples] : s.hasLast ? &s.last : nullptr;
        if (prev && (prev->pos.distTo(pos) >= 64 || prev->kind != kind || prev->stage != g_stage)) capture = true;
        if (capture) Append(s, Sample{pos, now, g_stage, zombie, kind});
    }
    s.observed = pos; s.observedAt = now; s.onGround = ground; s.zombie = zombie;
}

void RecordOutcome(int id, Outcome kind, const Vec3& position, const Vec3& aim, bool success) {
    if (!g_config.enabled || !g_active || !g_stats.loaded || !Eligible(id) ||
        !Finite(position) || !Finite(aim) || g_slots[id].trust == 0) return;
    const bool zombie = engine::GetPlayerTeam(id) == CsTeam::Terrorist;
    const int index = GetNode(position, g_stage, zombie);
    if (index < 0) return;
    auto& n = g_graph.nodes[size_t(index)];
    const float w = g_slots[id].trust;
    if (kind == Outcome::Hazard) n.hazard = std::min(100.0f, n.hazard + w);
    else if (!success && kind == Outcome::Denial) {
        n.grief = std::min(100.0f, n.grief + w);
        g_slots[id].trust = 0;
        g_slots[id].revoked = true;
        ClearPending(g_slots[id]);
    } else if (success) {
        float* weight = kind == Outcome::Defend ? &n.defend : kind == Outcome::Grenade ? &n.grenade : &n.denial;
        *weight = std::min(100.0f, *weight + w);
        if (kind == Outcome::Grenade || n.grenade == 0) n.aim = aim;
    }
    g_dirty = g_navDirty = true;
}

TacticalHint GetTacticalHint(const Vec3& origin, int stage, bool zombie) {
    TacticalHint hint;
    if (!g_config.enabled || !g_config.influenceNav || !Finite(origin)) return hint;
    float best = 0;
    for (const auto& n : g_graph.nodes) {
        if (n.stage != stage || n.zombie != zombie ||
            n.grief >= std::max(1.0f, n.denial * 0.5f) || n.hazard > 1) continue;
        const float distance = n.pos.distTo(origin);
        if (distance > 800) continue;
        const float score = (n.defend + n.grenade + n.denial) / (1 + distance / 128);
        if (score <= best) continue;
        best = score;
        hint = {true, n.pos, n.aim, n.defend, n.grenade, n.denial, n.grief};
    }
    return hint;
}

void Pump(double now) {
    std::deque<Result> results;
    bool stopping = false;
    {
        std::lock_guard lock(g_pool.mutex);
        results.swap(g_pool.results);
        stopping = g_pool.stopping;
    }
    for (auto& r : results) {
        if (!r.error.empty()) {
            engine::LogError(("[ReZE Bots Learning] " + r.error).c_str());
            if (r.session == g_session) g_stats.lastError = r.error;
        }
        if (r.session != g_session) continue;
        if (r.load) {
            const auto round = g_graph.round;
            g_graph = std::move(r.graph);
            g_writable = r.writable;
            g_graph.round += round + 1;
            for (auto& n : g_graph.nodes) {
                n.defend *= g_config.sessionDecay; n.grenade *= g_config.sessionDecay;
                n.denial *= g_config.sessionDecay; n.grief *= g_config.sessionDecay; n.hazard *= g_config.sessionDecay;
            }
            for (auto& e : g_graph.edges) e.weight *= g_config.sessionDecay;
            Compact();
            Configure(g_config);
            g_stats.loaded = true;
        } else if (r.error.empty()) {
            ++g_stats.saved;
        } else {
            g_dirty = true;
        }
    }
    if (!stopping && now >= g_nextSave && g_dirty && g_stats.loaded) { Queue(false); g_nextSave = now + 60; }
}

void ResetMapGraph() {
    {
        std::lock_guard lock(g_pool.mutex);
        ++g_pool.epochs[g_path];
        ++g_session;
        std::erase_if(g_pool.jobs, [](const Job& job) { return job.path == g_path; });
    }
    g_graph = {};
    g_graph.round = 1;
    g_nodes.clear(); g_edges.clear();
    for (auto& s : g_slots) ClearPending(s);
    g_stats.loaded = true;
    g_writable = true;
    g_dirty = g_navDirty = true;
    Queue(false);
    Publish();
}

Stats GetStats() {
    auto stats = g_stats;
    stats.enabled = g_config.enabled;
    stats.nodes = int(g_graph.nodes.size()); stats.edges = int(g_graph.edges.size());
    for (const auto& s : g_slots) stats.pending += int(s.count);
    return stats;
}

} // namespace reze::bot_telemetry

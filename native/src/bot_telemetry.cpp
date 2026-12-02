#include "bots/bot_telemetry_internal.h"

#include <algorithm>
#include <cerrno>
#include <cmath>
#include <cstdio>
#include <cstring>
#include <deque>
#include <filesystem>
#include <fstream>
#include <mutex>
#include <stdexcept>
#include <unordered_map>
#include <utility>
#include <unistd.h>

namespace reze::bot_telemetry::detail {

State g_state{};

void WorkerPool::stopAndJoin() {
    {
        std::lock_guard lock(mutex);
        stopping = true;
        wake.notify_one();
    }
    if (worker.joinable()) worker.join();
}

WorkerPool::~WorkerPool() {
    stopAndJoin();
}

} // namespace reze::bot_telemetry::detail

namespace reze::bot_telemetry {
namespace {

void Queue(bool load) {
    auto& state = detail::g_state;
    if (state.path.empty() || (!load && !state.writable)) return;
    std::lock_guard lock(state.pool.mutex);
    if (!state.pool.worker.joinable()) {
        state.pool.stopping = false;
        state.pool.worker = std::thread(detail::Worker);
    }
    if (!load) {
        // Coalesce checkpoints, but never discard another map's final checkpoint.
        for (auto& job : state.pool.jobs) {
            if (!job.load && job.path == state.path &&
                job.epoch == state.pool.epochs[state.path]) {
                job.graph = state.graph;
                state.dirty = false;
                return;
            }
        }
    }
    if (state.pool.jobs.size() >= 8) {
        state.stats.lastError = "bot graph I/O queue full; checkpoint not queued";
        engine::LogError(state.stats.lastError.c_str());
        return;
    }
    state.pool.jobs.push_back(detail::Job{
        load,
        state.session,
        state.pool.epochs[state.path],
        state.path,
        state.bspPath,
        load ? detail::Graph{} : state.graph,
    });
    if (!load) state.dirty = false;
    state.pool.wake.notify_one();
}

void Publish() {
    auto& state = detail::g_state;
    std::vector<bot_nav::LearnedRoute> routes;
    if (state.config.enabled && state.config.influenceNav) {
        routes.reserve(state.graph.edges.size());
        for (const auto& edge : state.graph.edges) {
            if (edge.rounds < 2 || edge.weight < 1) continue;
            const auto& from = state.graph.nodes[edge.from];
            const auto& to = state.graph.nodes[edge.to];
            routes.push_back({
                from.pos,
                to.pos,
                from.stage,
                from.zombie,
                edge.kind,
                edge.weight,
                std::max(from.hazard, to.hazard) + std::max(from.grief, to.grief),
                int(edge.rounds),
            });
        }
        constexpr size_t kMaxPublishedRoutes = 256;
        if (routes.size() > kMaxPublishedRoutes) {
            const auto middle = routes.begin() + static_cast<std::ptrdiff_t>(kMaxPublishedRoutes);
            std::nth_element(routes.begin(), middle, routes.end(),
                             [](const bot_nav::LearnedRoute& a, const bot_nav::LearnedRoute& b) {
                                 if (a.weight != b.weight) return a.weight > b.weight;
                                 if (a.rounds != b.rounds) return a.rounds > b.rounds;
                                 return a.hazard < b.hazard;
                             });
            routes.resize(kMaxPublishedRoutes);
        }
    }
    bot_nav::SetLearnedRoutes(routes);
    state.navDirty = false;
}

} // namespace

bool Configure(const Config& config) {
    auto& state = detail::g_state;
    if (config.maxNodes < 1 || config.maxNodes > 2500 || config.maxEdges < 1 ||
        config.maxEdges > 8000 || !std::isfinite(config.sessionDecay) ||
        config.sessionDecay <= 0 || config.sessionDecay > 1)
        return false;
    state.config = config;
    if (state.graph.nodes.size() > size_t(config.maxNodes))
        state.graph.nodes.resize(size_t(config.maxNodes));
    std::erase_if(state.graph.edges, [](const detail::Edge& edge) {
        return edge.from >= detail::g_state.graph.nodes.size() ||
               edge.to >= detail::g_state.graph.nodes.size();
    });
    if (state.graph.edges.size() > size_t(config.maxEdges))
        state.graph.edges.resize(size_t(config.maxEdges));
    detail::Reindex();
    if (!state.config.enabled)
        for (auto& slot : state.slots) detail::ClearPending(slot);
    Publish();
    return true;
}

void OnMapStart() {
    auto& state = detail::g_state;
    ++state.session;
    state.graph = {};
    state.stats = {};
    state.nodes.clear();
    state.edges.clear();
    for (auto& slot : state.slots) detail::ClearPending(slot);
    state.active = false;
    state.stage = 0;
    state.dirty = false;
    state.navDirty = true;
    state.nextSave = 0;
    state.writable = true;
    const auto map = engine::GetMapName();
    if (map.empty() ||
        map.find_first_not_of(
            "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-") !=
            std::string::npos) {
        state.path.clear();
        state.stats.lastError = "unsafe map name; bot graph persistence disabled";
        engine::LogError(state.stats.lastError.c_str());
        return;
    }
    state.path = engine::GetCstrikeDir() + "/addons/reze/data/bot_maps/" + map + ".rzn";
    state.bspPath = engine::GetCstrikeDir() + "/maps/" + map + ".bsp";
    Queue(true);
}

void OnMapEnd() {
    auto& state = detail::g_state;
    state.active = false;
    for (auto& slot : state.slots) detail::ClearPending(slot);
    if (state.dirty && state.stats.loaded) Queue(false);
    state.dirty = false;
}

void Shutdown() {
    OnMapEnd();
    detail::g_state.pool.stopAndJoin();
    Pump(engine::GetGameTime());
}

void SetContext(int stage, bool active) {
    auto& state = detail::g_state;
    stage = std::clamp(stage, 0, 4096);
    if (stage != state.stage || !active)
        for (auto& slot : state.slots) detail::ClearPending(slot);
    state.stage = stage;
    state.active = active;
}

void BeginRound() {
    auto& state = detail::g_state;
    for (auto& slot : state.slots) detail::ClearPending(slot);
    ++state.graph.round;
    detail::Compact();
    if (state.navDirty) Publish();
    if (state.dirty && state.stats.loaded) Queue(false);
}

void Pump(double now) {
    auto& state = detail::g_state;
    std::deque<detail::Result> results;
    bool stopping = false;
    {
        std::lock_guard lock(state.pool.mutex);
        results.swap(state.pool.results);
        stopping = state.pool.stopping;
    }
    for (auto& result : results) {
        if (!result.error.empty()) {
            engine::LogError(("[ReZE Bots Learning] " + result.error).c_str());
            if (result.session == state.session) state.stats.lastError = result.error;
        }
        if (result.session != state.session) continue;
        if (result.load) {
            const auto round = state.graph.round;
            state.graph = std::move(result.graph);
            state.writable = result.writable;
            state.graph.round += round + 1;
            for (auto& node : state.graph.nodes) {
                node.defend *= state.config.sessionDecay;
                node.grenade *= state.config.sessionDecay;
                node.denial *= state.config.sessionDecay;
                node.grief *= state.config.sessionDecay;
                node.hazard *= state.config.sessionDecay;
            }
            for (auto& edge : state.graph.edges) edge.weight *= state.config.sessionDecay;
            detail::Compact();
            Configure(state.config);
            state.stats.loaded = true;
        } else if (result.error.empty()) {
            ++state.stats.saved;
        } else {
            state.dirty = true;
        }
    }
    if (!stopping && now >= state.nextSave && state.dirty && state.stats.loaded) {
        Queue(false);
        state.nextSave = now + 60;
    }
}

void ResetMapGraph() {
    auto& state = detail::g_state;
    {
        std::lock_guard lock(state.pool.mutex);
        ++state.pool.epochs[state.path];
        ++state.session;
        std::erase_if(state.pool.jobs, [](const detail::Job& job) {
            return job.path == detail::g_state.path;
        });
    }
    state.graph = {};
    state.graph.round = 1;
    state.nodes.clear();
    state.edges.clear();
    for (auto& slot : state.slots) detail::ClearPending(slot);
    state.stats.loaded = true;
    state.writable = true;
    state.dirty = state.navDirty = true;
    Queue(false);
    Publish();
}

Stats GetStats() {
    const auto& state = detail::g_state;
    auto stats = state.stats;
    stats.enabled = state.config.enabled;
    stats.nodes = int(state.graph.nodes.size());
    stats.edges = int(state.graph.edges.size());
    for (const auto& slot : state.slots) stats.pending += int(slot.count);
    return stats;
}

} // namespace reze::bot_telemetry

#ifndef REZE_BOT_SPLIT_BUILD
#include "bots/bot_telemetry_learning.cpp"
#include "bots/bot_telemetry_persistence.cpp"
#endif

namespace reze::bot_telemetry::detail {

void Worker() {
    // Every filesystem operation, including reads and directory creation, stays here.
    std::unordered_map<std::string, uint64_t> fingerprints;
    for (;;) {
        Job job;
        {
            std::unique_lock lock(g_state.pool.mutex);
            g_state.pool.wake.wait(lock, [] {
                return g_state.pool.stopping || !g_state.pool.jobs.empty();
            });
            if (g_state.pool.jobs.empty() && g_state.pool.stopping) return;
            job = std::move(g_state.pool.jobs.front());
            g_state.pool.jobs.pop_front();
        }
        Result result{job.load, job.session, {}, {}};
        bool invalidData = false;
        try {
            if (job.load || !fingerprints.contains(job.bspPath))
                fingerprints[job.bspPath] = Fingerprint(job.bspPath);
            const auto fingerprint = fingerprints.at(job.bspPath);
            if (job.load) {
                if (std::filesystem::exists(job.path)) {
                    const auto size = std::filesystem::file_size(job.path);
                    if (size > kMaxFileBytes) {
                        invalidData = true;
                        throw std::runtime_error("oversized bot graph rejected");
                    }
                    std::ifstream file(job.path, std::ios::binary);
                    std::vector<unsigned char> bytes(static_cast<size_t>(size));
                    file.read(reinterpret_cast<char*>(bytes.data()),
                              static_cast<std::streamsize>(bytes.size()));
                    if (!file) throw std::runtime_error("bot graph read failed");
                    invalidData = true;
                    result.graph = Decode(bytes, fingerprint);
                    invalidData = false;
                }
            } else {
                std::filesystem::create_directories(
                    std::filesystem::path(job.path).parent_path());
                const auto bytes = Encode(job.graph, fingerprint);
                const std::string temporary = job.path + ".tmp";
                FILE* file = std::fopen(temporary.c_str(), "wb");
                if (!file)
                    throw std::runtime_error(
                        "cannot create bot graph checkpoint: " + std::string(std::strerror(errno)));
                const bool written = std::fwrite(bytes.data(), 1, bytes.size(), file) == bytes.size();
                const bool flushed = std::fflush(file) == 0 && ::fsync(::fileno(file)) == 0;
                const bool closed = std::fclose(file) == 0;
                if (!written || !flushed || !closed) {
                    std::filesystem::remove(temporary);
                    throw std::runtime_error("bot graph checkpoint write failed");
                }
                // A reset invalidates even a save already in flight, before its rename.
                std::lock_guard lock(g_state.pool.mutex);
                if (g_state.pool.epochs[job.path] == job.epoch)
                    std::filesystem::rename(temporary, job.path);
                else
                    std::filesystem::remove(temporary);
            }
        } catch (const std::exception& error) {
            result.error = error.what();
            if (job.load && invalidData) {
                std::error_code errorCode;
                const std::string rejected = job.path + ".rejected";
                if (std::filesystem::exists(rejected, errorCode)) {
                    result.writable = false;
                    result.error += "; existing quarantine retained; persistence disabled";
                } else if (!errorCode) {
                    std::filesystem::rename(job.path, rejected, errorCode);
                }
                if (errorCode) {
                    result.writable = false;
                    result.error += "; quarantine failed: " + errorCode.message();
                }
            } else if (job.load) {
                result.writable = false;
                result.error += "; original graph retained; persistence disabled";
            }
        }
        {
            std::lock_guard lock(g_state.pool.mutex);
            g_state.pool.results.push_back(std::move(result));
        }
    }
}

} // namespace reze::bot_telemetry::detail

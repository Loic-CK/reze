#include "bots/bot_telemetry_internal.h"

#include <algorithm>
#include <cmath>

namespace reze::bot_telemetry {
namespace detail {
namespace {

Key NodeKey(const Vec3& position, int stage, bool zombie) {
    return {
        int(std::floor(position.x / 64)),
        int(std::floor(position.y / 64)),
        int(std::floor(position.z / 32)),
        stage,
        zombie,
    };
}

uint64_t EdgeKey(uint32_t from, uint32_t to, bot_nav::NavEdgeKind kind) {
    return (uint64_t(from) << 32) | (uint64_t(to) << 8) | uint32_t(kind);
}

int GetNode(const Vec3& position, int stage, bool zombie) {
    const auto key = NodeKey(position, stage, zombie);
    const auto it = g_state.nodes.find(key);
    if (it != g_state.nodes.end()) return int(it->second);
    if (g_state.graph.nodes.size() >= size_t(g_state.config.maxNodes)) {
        ++g_state.stats.capacityDrops;
        return -1;
    }
    const auto id = uint32_t(g_state.graph.nodes.size());
    g_state.graph.nodes.push_back(Node{position, {}, stage, zombie});
    g_state.nodes.emplace(key, id);
    return int(id);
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
    auto it = g_state.edges.find(key);
    if (it == g_state.edges.end()) {
        if (g_state.graph.edges.size() >= size_t(g_state.config.maxEdges)) {
            ++g_state.stats.capacityDrops;
            return;
        }
        it = g_state.edges.emplace(key, g_state.graph.edges.size()).first;
        g_state.graph.edges.push_back(Edge{uint32_t(from), uint32_t(to), b.kind});
    }
    auto& edge = g_state.graph.edges[it->second];
    // Repeated laps in one round cannot promote a route or overwhelm other players.
    if (edge.lastRound != g_state.graph.round) {
        edge.lastRound = g_state.graph.round;
        edge.rounds = std::min(65535u, edge.rounds + 1);
        edge.weight = std::min(100.0f, edge.weight + trust);
        g_state.dirty = g_state.navDirty = true;
    }
    ++g_state.stats.accepted;
}

void Mature(Slot& slot, double now) {
    for (int work = 0; work < 8 && slot.count > 0; ++work) {
        const auto& sample = slot.samples[slot.head];
        if (now - sample.time < kSurvivalSeconds) break;
        if (slot.hasLast) Merge(slot.last, sample, slot.trust);
        slot.last = sample;
        slot.hasLast = true;
        slot.head = (slot.head + 1) % kSamples;
        --slot.count;
    }
}

void Append(Slot& slot, const Sample& sample) {
    if (slot.count == kSamples) {
        ClearPending(slot);
        ++g_state.stats.capacityDrops;
    }
    slot.samples[(slot.head + slot.count) % kSamples] = sample;
    ++slot.count;
}

} // namespace

bool Finite(const Vec3& point) {
    return std::isfinite(point.x) && std::isfinite(point.y) && std::isfinite(point.z) &&
           std::fabs(point.x) < 131072 && std::fabs(point.y) < 131072 &&
           std::fabs(point.z) < 131072;
}

void Reindex() {
    g_state.nodes.clear();
    g_state.edges.clear();
    for (uint32_t i = 0; i < g_state.graph.nodes.size(); ++i) {
        const auto& node = g_state.graph.nodes[i];
        g_state.nodes.emplace(NodeKey(node.pos, node.stage, node.zombie), i);
    }
    for (size_t i = 0; i < g_state.graph.edges.size(); ++i) {
        const auto& edge = g_state.graph.edges[i];
        g_state.edges.emplace(EdgeKey(edge.from, edge.to, edge.kind), i);
    }
}

void Compact() {
    const auto oldNodes = g_state.graph.nodes.size();
    const auto oldEdges = g_state.graph.edges.size();
    std::erase_if(g_state.graph.edges, [](const Edge& edge) {
        const auto age = g_state.graph.round - edge.lastRound;
        return edge.weight < 0.25f || age > 32 || (edge.rounds < 2 && age > 8);
    });
    std::vector<bool> keep(g_state.graph.nodes.size(), false);
    for (const auto& edge : g_state.graph.edges) keep[edge.from] = keep[edge.to] = true;
    std::vector<uint32_t> indices(g_state.graph.nodes.size());
    size_t next = 0;
    for (size_t i = 0; i < g_state.graph.nodes.size(); ++i) {
        const auto& node = g_state.graph.nodes[i];
        if (!keep[i] &&
            std::max({node.defend, node.grenade, node.denial, node.grief, node.hazard}) < 0.25f)
            continue;
        indices[i] = uint32_t(next);
        g_state.graph.nodes[next++] = node;
    }
    g_state.graph.nodes.resize(next);
    for (auto& edge : g_state.graph.edges) {
        edge.from = indices[edge.from];
        edge.to = indices[edge.to];
    }
    Reindex();
    if (oldNodes != next || oldEdges != g_state.graph.edges.size())
        g_state.dirty = g_state.navDirty = true;
}

void ClearPending(Slot& slot) {
    g_state.stats.rejected += slot.count;
    slot.head = slot.count = 0;
    slot.hasLast = false;
    slot.observedAt = -1;
    slot.airborne = false;
    slot.airJumps = 0;
}

} // namespace detail

bool SetPlayerTrust(int id, float weight, bool rehabilitate) {
    if (id < 1 || id > kMaxPlayers || !std::isfinite(weight) || weight < 0 || weight > 2.5f ||
        !engine::IsPlayerConnected(id) || engine::IsPlayerBot(id) || engine::IsPlayerHltv(id))
        return false;
    auto& slot = detail::g_state.slots[id];
    if (rehabilitate) slot.revoked = false;
    if (slot.revoked) weight = 0;
    if (weight < slot.trust) detail::ClearPending(slot);
    slot.trust = weight;
    return true;
}

void ForgetPlayer(int id) {
    if (id < 1 || id > kMaxPlayers) return;
    auto& slot = detail::g_state.slots[id];
    detail::ClearPending(slot);
    slot.trust = 1;
    slot.revoked = false;
}

void InvalidatePlayer(int id) {
    if (id >= 1 && id <= kMaxPlayers) detail::ClearPending(detail::g_state.slots[id]);
}

void Capture(int id, double now) {
    auto& state = detail::g_state;
    if (id < 1 || id > kMaxPlayers || !state.config.enabled || !state.active || !state.stats.loaded)
        return;
    auto& slot = state.slots[id];
    if (!detail::Eligible(id) || slot.trust == 0 || !std::isfinite(now)) {
        detail::ClearPending(slot);
        return;
    }
    const auto position = engine::GetPlayerOrigin(id);
    const auto velocity = engine::GetPlayerVelocity(id);
    const bool zombie = engine::GetPlayerTeam(id) == CsTeam::Terrorist;
    const int flags = engine::GetPlayerFlags(id);
    const bool ground = (flags & detail::kOnGround) != 0;
    const int moveType = engine::GetPlayerMoveType(id);
    const int water = engine::GetPlayerWaterLevel(id);
    const int groundEntity = engine::GetPlayerGroundEntity(id);
    if (ground && groundEntity > kMaxPlayers &&
        engine::GetEntityVelocity(groundEntity).length() > 1) {
        detail::ClearPending(slot);
        return;
    }
    if (!detail::Finite(position) || !detail::Finite(velocity) || velocity.length() > 1200) {
        detail::ClearPending(slot);
        return;
    }
    if (slot.observedAt >= 0) {
        const double dt = now - slot.observedAt;
        if (dt < 0 || dt > 1 || zombie != slot.zombie ||
            position.distTo(slot.observed) >
                std::max(96.0, std::max(double(engine::GetPlayerMaxSpeed(id)),
                                         double(velocity.length())) *
                                   dt * 1.5)) {
            detail::ClearPending(slot);
        } else if (dt < 0.05) {
            return;
        }
    }
    detail::Mature(slot, now);
    bot_nav::NavEdgeKind kind = bot_nav::NavEdgeKind::Walk;
    if (moveType == 5)
        kind = bot_nav::NavEdgeKind::Ladder;
    else if (water >= 2)
        kind = bot_nav::NavEdgeKind::Swim;
    else if (flags & detail::kDucking)
        kind = bot_nav::NavEdgeKind::Crouch;

    if (!ground && moveType != 5 && water < 2) {
        if (slot.observedAt >= 0 && slot.onGround) {
            detail::Append(slot, detail::Sample{
                                     slot.observed, now, state.stage, zombie,
                                     bot_nav::NavEdgeKind::Walk,
                                 });
            slot.airborne = true;
            slot.takeoffAt = now;
            slot.airJumps = 0;
        }
        slot.airJumps = std::max(slot.airJumps, engine::GetPlayerAirJumpsUsed(id));
    } else {
        bool capture = slot.count == 0 && !slot.hasLast;
        if (slot.airborne) {
            if (now - slot.takeoffAt > 4) detail::ClearPending(slot);
            kind = slot.airJumps > 0 ? bot_nav::NavEdgeKind::DoubleJump
                                     : bot_nav::NavEdgeKind::Jump;
            capture = true;
            slot.airborne = false;
        }
        const detail::Sample* previous =
            slot.count
                ? &slot.samples[(slot.head + slot.count - 1) % detail::kSamples]
                : slot.hasLast ? &slot.last : nullptr;
        if (previous &&
            (previous->pos.distTo(position) >= 64 || previous->kind != kind ||
             previous->stage != state.stage))
            capture = true;
        if (capture)
            detail::Append(slot, detail::Sample{position, now, state.stage, zombie, kind});
    }
    slot.observed = position;
    slot.observedAt = now;
    slot.onGround = ground;
    slot.zombie = zombie;
}

void RecordOutcome(int id, Outcome kind, const Vec3& position, const Vec3& aim, bool success) {
    auto& state = detail::g_state;
    if (!state.config.enabled || !state.active || !state.stats.loaded || !detail::Eligible(id) ||
        !detail::Finite(position) || !detail::Finite(aim) || state.slots[id].trust == 0)
        return;
    const bool zombie = engine::GetPlayerTeam(id) == CsTeam::Terrorist;
    const int index = detail::GetNode(position, state.stage, zombie);
    if (index < 0) return;
    auto& node = state.graph.nodes[size_t(index)];
    auto& slot = state.slots[id];
    const float weight = slot.trust;
    if (kind == Outcome::Hazard) {
        node.hazard = std::min(100.0f, node.hazard + weight);
    } else if (!success && kind == Outcome::Denial) {
        node.grief = std::min(100.0f, node.grief + weight);
        slot.trust = 0;
        slot.revoked = true;
        detail::ClearPending(slot);
    } else if (success) {
        float* target = kind == Outcome::Defend
                            ? &node.defend
                            : kind == Outcome::Grenade ? &node.grenade : &node.denial;
        *target = std::min(100.0f, *target + weight);
        if (kind == Outcome::Grenade || node.grenade == 0) node.aim = aim;
    }
    state.dirty = state.navDirty = true;
}

TacticalHint GetTacticalHint(const Vec3& origin, int stage, bool zombie) {
    const auto& state = detail::g_state;
    TacticalHint hint;
    if (!state.config.enabled || !state.config.influenceNav || !detail::Finite(origin)) return hint;
    float best = 0;
    for (const auto& node : state.graph.nodes) {
        if (node.stage != stage || node.zombie != zombie ||
            node.grief >= std::max(1.0f, node.denial * 0.5f) || node.hazard > 1)
            continue;
        const float distance = node.pos.distTo(origin);
        if (distance > 800) continue;
        const float score =
            (node.defend + node.grenade + node.denial) / (1 + distance / 128);
        if (score <= best) continue;
        best = score;
        hint = {
            true,
            node.pos,
            node.aim,
            node.defend,
            node.grenade,
            node.denial,
            node.grief,
        };
    }
    return hint;
}

} // namespace reze::bot_telemetry

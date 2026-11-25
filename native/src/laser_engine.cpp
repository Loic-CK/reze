// ReZE Native v2 — 60 Hz Swept Laser Engine (pure C++20, zero SDK headers)
//
// This translation unit deliberately includes ONLY "engine_api.h" and standard
// C++20 headers: it never touches HLSDK / ReHLDS / ReGameDLL / Metamod /
// QuickJS, so the swept-segment collision hot path compiles with zero macro
// pollution and can be unit-tested in isolation. All engine interaction goes
// through the frozen `reze::engine` / `reze::events` contract.

#include "engine_api.h"

#include <algorithm>
#include <array>
#include <cmath>
#include <cstdint>
#include <string>
#include <vector>

namespace reze::lasers {

namespace {

constexpr int kMaxActiveLasers = 16;
constexpr int kFlDucking = (1 << 14);

// Canonical 1-based player slot bitmask: slot id (1..32) maps to bit (id - 1),
// so slot 32 is bit 31 — never 1u << 32 (UB) and never 1u << id.
inline uint32_t PlayerBit(int id) {
    return (id >= 1 && id <= kMaxPlayers) ? (1u << static_cast<uint32_t>(id - 1)) : 0u;
}

struct ActiveLaser {
    LaserBeamSpec spec{};
    int id = 0;
    float elapsedSec = 0.0f;
    double lastRenderTime = -1.0;
    Vec3 prevA{};
    Vec3 prevB{};
    Vec3 curA{};
    Vec3 curB{};
    uint32_t hitMask = 0u;
    std::array<double, kMaxPlayers + 1> nextHitTime{};
};

struct HitEvent {
    int laserId = 0;
    std::string tag;
    int playerId = 0;
    Vec3 hitPos{};
    Vec3 velocity{};
    bool ducking = false;
};

std::vector<ActiveLaser> g_lasers;
int g_nextLaserId = 0;
double g_lastTickTime = 0.0;

// Slab-method segment vs AABB test. Returns true and the entry parameter
// (0..1 along the segment) when the segment intersects the box.
bool SegmentIntersectsAABB(const Vec3& a, const Vec3& b, const Vec3& mins, const Vec3& maxs, float& outT) {
    const Vec3 d = b - a;
    const float* p = &a.x;
    const float* dir = &d.x;
    const float* mn = &mins.x;
    const float* mx = &maxs.x;
    float tMin = 0.0f;
    float tMax = 1.0f;
    for (int i = 0; i < 3; ++i) {
        if (std::fabs(dir[i]) < 1e-8f) {
            if (p[i] < mn[i] || p[i] > mx[i]) return false;
        } else {
            float t1 = (mn[i] - p[i]) / dir[i];
            float t2 = (mx[i] - p[i]) / dir[i];
            if (t1 > t2) std::swap(t1, t2);
            if (t1 > tMin) tMin = t1;
            if (t2 < tMax) tMax = t2;
            if (tMin > tMax) return false;
        }
    }
    outT = tMin;
    return true;
}

} // namespace

int Spawn(const LaserBeamSpec& spec) {
    if (static_cast<int>(g_lasers.size()) >= kMaxActiveLasers) return 0;

    ActiveLaser laser{};
    laser.spec = spec;
    laser.spec.durationSec = std::max(laser.spec.durationSec, 0.05f);
    laser.spec.telegraphSec = std::max(laser.spec.telegraphSec, 0.0f);
    laser.spec.radius = std::clamp(laser.spec.radius, 0.0f, 128.0f);
    laser.spec.width = std::clamp(laser.spec.width, 1, 255);
    laser.spec.brightness = std::clamp(laser.spec.brightness, 0, 255);

    // Positive monotonic id (>= 1); wrap before signed overflow.
    g_nextLaserId = (g_nextLaserId >= 0x7FFFFFF0) ? 1 : g_nextLaserId + 1;
    laser.id = g_nextLaserId;

    laser.curA = laser.spec.startA;
    laser.curB = laser.spec.startB;
    laser.prevA = laser.spec.startA;
    laser.prevB = laser.spec.startB;
    laser.elapsedSec = 0.0f;
    laser.lastRenderTime = -1.0;

    g_lasers.push_back(std::move(laser));
    return g_lasers.back().id;
}

bool Remove(int laserId) {
    for (auto it = g_lasers.begin(); it != g_lasers.end(); ++it) {
        if (it->id == laserId) {
            g_lasers.erase(it);
            return true;
        }
    }
    return false;
}

void ClearAll() {
    g_lasers.clear();
}

int Count() {
    return static_cast<int>(g_lasers.size());
}

std::vector<LaserBeamInfo> List() {
    std::vector<LaserBeamInfo> out;
    out.reserve(g_lasers.size());
    for (const auto& l : g_lasers) {
        LaserBeamInfo info{};
        info.id = l.id;
        info.tag = l.spec.tag;
        info.startA = l.spec.startA;
        info.startB = l.spec.startB;
        info.curA = l.curA;
        info.curB = l.curB;
        info.velocity = l.spec.velocity;
        info.elapsedSec = l.elapsedSec;
        info.telegraphSec = l.spec.telegraphSec;
        info.durationSec = l.spec.durationSec;
        info.active = true;
        info.color = l.spec.color;
        out.push_back(std::move(info));
    }
    return out;
}

void Tick(double gameTime) {
    // Throttle to ~66 Hz max: ignore calls that arrive < 15 ms after the last
    // accepted tick, and resync if game time ever runs backwards (map change).
    if (g_lastTickTime > 0.0 && gameTime < g_lastTickTime) {
        g_lastTickTime = gameTime;
    }
    if (g_lastTickTime > 0.0 && (gameTime - g_lastTickTime) < 0.015) return;

    const float dt = (g_lastTickTime > 0.0)
                         ? std::clamp(static_cast<float>(gameTime - g_lastTickTime), 0.0f, 0.05f)
                         : 0.016f;
    g_lastTickTime = gameTime;

    if (g_lasers.empty()) return;

    std::vector<HitEvent> hits;
    const int maxPlayers = std::min(engine::GetMaxPlayers(), kMaxPlayers);

    for (auto& laser : g_lasers) {
        const LaserBeamSpec& spec = laser.spec;
        laser.elapsedSec += dt;

        if (laser.elapsedSec < spec.telegraphSec) {
            // Telegraph phase: hold the beam at its start, render a dim/narrow
            // warning beam every 0.10 s, no collision check yet.
            laser.curA = spec.startA;
            laser.curB = spec.startB;
            if (spec.spriteIndex > 0 &&
                (laser.lastRenderTime < 0.0 || gameTime - laser.lastRenderTime >= 0.10)) {
                engine::SendBeamPoints(laser.curA, laser.curB, spec.spriteIndex, 2,
                                       std::max(4, spec.width / 3), spec.noise, spec.color,
                                       std::max(80, spec.brightness / 2), 20);
                laser.lastRenderTime = gameTime;
            }
            continue;
        }

        if (laser.elapsedSec < spec.telegraphSec + spec.durationSec) {
            // Sweep phase: translate the whole beam segment by velocity * t.
            const float sweepElapsed = laser.elapsedSec - spec.telegraphSec;
            laser.prevA = laser.curA;
            laser.prevB = laser.curB;
            laser.curA = spec.startA + spec.velocity * sweepElapsed;
            laser.curB = spec.startB + spec.velocity * sweepElapsed;

            if (spec.spriteIndex > 0 &&
                (laser.lastRenderTime < 0.0 || gameTime - laser.lastRenderTime >= 0.10)) {
                engine::SendBeamPoints(laser.curA, laser.curB, spec.spriteIndex, 2,
                                       spec.width, spec.noise, spec.color, spec.brightness, 20);
                laser.lastRenderTime = gameTime;
            }

            // Swept segment-vs-AABB collision (zero tunneling): sample the beam
            // cross-section along the swept path at <= 8 unit intervals.
            const float moveDist = (laser.curA - laser.prevA).length();
            const int steps = std::clamp(static_cast<int>(std::ceil(moveDist / 8.0f)), 1, 16);

            for (int id = 1; id <= maxPlayers; ++id) {
                if (!engine::IsPlayerConnected(id) || !engine::IsPlayerAlive(id)) continue;

                const CsTeam team = engine::GetPlayerTeam(id);
                const uint32_t teamBit = (team == CsTeam::CT) ? 1u : (team == CsTeam::Terrorist ? 2u : 0u);
                if ((spec.teamMask & teamBit) == 0u) continue;

                const uint32_t bit = PlayerBit(id);
                if (spec.hitCooldownSec <= 0.0f) {
                    if ((laser.hitMask & bit) != 0u) continue;
                } else {
                    if (gameTime < laser.nextHitTime[id]) continue;
                }

                const Vec3 origin = engine::GetPlayerOrigin(id);
                const bool ducking = ((engine::GetPlayerFlags(id) & kFlDucking) != 0);
                const float halfZ = ducking ? 18.0f : 36.0f;
                const float r = spec.radius;
                const Vec3 mins{origin.x - 16.0f - r, origin.y - 16.0f - r, origin.z - halfZ - r};
                const Vec3 maxs{origin.x + 16.0f + r, origin.y + 16.0f + r, origin.z + halfZ + r};

                // alpha = (s + 1) / steps, so t = 1.0 is always sampled,
                // including the single-step case (steps == 1 -> alpha = 1.0).
                for (int s = 0; s < steps; ++s) {
                    const float alpha = static_cast<float>(s + 1) / static_cast<float>(steps);
                    const Vec3 segA = laser.prevA + (laser.curA - laser.prevA) * alpha;
                    const Vec3 segB = laser.prevB + (laser.curB - laser.prevB) * alpha;
                    float hitT = 0.0f;
                    if (SegmentIntersectsAABB(segA, segB, mins, maxs, hitT)) {
                        const Vec3 hitPos = segA + (segB - segA) * hitT;
                        laser.hitMask |= bit;
                        laser.nextHitTime[id] = gameTime + spec.hitCooldownSec;
                        HitEvent ev{};
                        ev.laserId = laser.id;
                        ev.tag = spec.tag;
                        ev.playerId = id;
                        ev.hitPos = hitPos;
                        ev.velocity = spec.velocity;
                        ev.ducking = ducking;
                        hits.push_back(std::move(ev));
                        break; // at most one hit per player per tick
                    }
                }
            }
        }
    }

    // Remove expired lasers (telegraph + sweep fully elapsed).
    std::erase_if(g_lasers, [](const ActiveLaser& l) {
        return l.elapsedSec >= l.spec.telegraphSec + l.spec.durationSec;
    });

    // Fire hit events only AFTER all mutation/iteration over g_lasers is done,
    // so JS callbacks may safely call lasers.remove() / lasers.clear().
    for (const auto& h : hits) {
        events::OnLaserHit(h.laserId, h.tag.c_str(), h.playerId, h.hitPos, h.velocity, h.ducking);
    }
}

void OnPlayerDisconnect(int playerId) {
    if (playerId < 1 || playerId > kMaxPlayers) return;
    const uint32_t bit = PlayerBit(playerId);
    for (auto& laser : g_lasers) {
        laser.hitMask &= ~bit;
        laser.nextHitTime[playerId] = 0.0;
    }
}

} // namespace reze::lasers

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
    // Anchored TE_BEAMENTS endcap entities (info_target + MOVETYPE_NOCLIP) and
    // one-shot visual phase flags. entA2/entB2 are the optional double rail.
    int entA = kInvalidEntity, entB = kInvalidEntity;
    int entA2 = kInvalidEntity, entB2 = kInvalidEntity;
    bool useAnchoredBeams = false;
    bool telegraphEmitted = false;
    bool sweepStarted = false;
    double lastDlightTime = -1.0;
    double lastSparkTime = -1.0;
    int sparkParity = 0;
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

// Kills any TE_BEAMENTS still attached to the laser's endcap anchors and
// removes the anchor entities themselves, then resets the anchor state.
void DestroyLaserVisuals(ActiveLaser& l) {
    for (int e : {l.entA, l.entB, l.entA2, l.entB2}) {
        if (e > 0) {
            engine::SendKillBeam(e);
            if (engine::IsValidEntity(e)) engine::RemoveEntity(e);
        }
    }
    l.entA = kInvalidEntity;
    l.entB = kInvalidEntity;
    l.entA2 = kInvalidEntity;
    l.entB2 = kInvalidEntity;
    l.useAnchoredBeams = false;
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
    laser.spec.endcapScale = std::clamp(laser.spec.endcapScale, 0.05f, 3.0f);
    laser.spec.coreWidth = std::clamp(laser.spec.coreWidth, 1, 255);
    laser.spec.crackleWidth = std::clamp(laser.spec.crackleWidth, 1, 255);
    laser.spec.crackleNoise = std::clamp(laser.spec.crackleNoise, 0, 255);
    laser.spec.dlightRadius = std::clamp(laser.spec.dlightRadius, 4, 60);
    laser.spec.doubleRailOffsetZ = std::clamp(laser.spec.doubleRailOffsetZ, -128.0f, 128.0f);

    // Positive monotonic id (>= 1); wrap before signed overflow.
    g_nextLaserId = (g_nextLaserId >= 0x7FFFFFF0) ? 1 : g_nextLaserId + 1;
    laser.id = g_nextLaserId;

    laser.curA = laser.spec.startA;
    laser.curB = laser.spec.startB;
    laser.prevA = laser.spec.startA;
    laser.prevB = laser.spec.startB;
    laser.elapsedSec = 0.0f;
    laser.lastRenderTime = -1.0;

    // Anchored TE_BEAMENTS endcaps: only when a beam sprite and a precached
    // endcap model are both available. During the charge-up telegraph the
    // endcaps render dimmer and smaller; ignition restores full glow.
    if (laser.spec.spriteIndex > 0 && !laser.spec.endcapModel.empty()) {
        const float initScale = laser.spec.telegraphSec > 0.0f ? laser.spec.endcapScale * 0.65f
                                                               : laser.spec.endcapScale;
        const int initAmt = laser.spec.telegraphSec > 0.0f ? 170 : 255;
        laser.entA = engine::CreateBeamAnchor(laser.spec.startA, laser.spec.endcapModel.c_str(),
                                              laser.spec.color, initScale, initAmt);
        laser.entB = engine::CreateBeamAnchor(laser.spec.startB, laser.spec.endcapModel.c_str(),
                                              laser.spec.color, initScale, initAmt);
        if (laser.entA > 0 && laser.entB > 0) {
            laser.useAnchoredBeams = true;
            if (std::fabs(laser.spec.doubleRailOffsetZ) >= 1.0f) {
                const Vec3 dz{0.0f, 0.0f, laser.spec.doubleRailOffsetZ};
                laser.entA2 = engine::CreateBeamAnchor(laser.spec.startA + dz, laser.spec.endcapModel.c_str(),
                                                       laser.spec.color, initScale * 0.8f, initAmt);
                laser.entB2 = engine::CreateBeamAnchor(laser.spec.startB + dz, laser.spec.endcapModel.c_str(),
                                                       laser.spec.color, initScale * 0.8f, initAmt);
                if (laser.entA2 <= 0 || laser.entB2 <= 0) {
                    // Double rail needs both anchors; drop a partial pair.
                    for (int e : {laser.entA2, laser.entB2}) {
                        if (e > 0) {
                            engine::SendKillBeam(e);
                            if (engine::IsValidEntity(e)) engine::RemoveEntity(e);
                        }
                    }
                    laser.entA2 = kInvalidEntity;
                    laser.entB2 = kInvalidEntity;
                }
            }
        } else {
            // Clean up a partial pair and fall back to TE_BEAMPOINTS.
            DestroyLaserVisuals(laser);
        }
    }

    g_lasers.push_back(std::move(laser));
    return g_lasers.back().id;
}

bool Remove(int laserId) {
    for (auto it = g_lasers.begin(); it != g_lasers.end(); ++it) {
        if (it->id == laserId) {
            DestroyLaserVisuals(*it);
            g_lasers.erase(it);
            return true;
        }
    }
    return false;
}

void ClearAll() {
    for (auto& l : g_lasers) {
        DestroyLaserVisuals(l);
    }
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
            if (!laser.telegraphEmitted) {
                // One-shot charge-up visuals: narrow TE_BEAMENTS between the
                // anchors, TE_BEAMCYLINDER shockwave rings, static TE_DLIGHTs.
                laser.telegraphEmitted = true;
                if (laser.useAnchoredBeams) {
                    const int teleLife = std::clamp(static_cast<int>(std::ceil(spec.telegraphSec * 10.0f)) + 1, 2, 250);
                    const int teleWidth = std::max(3, spec.width / 5);
                    const int teleBright = std::max(100, (spec.brightness * 2) / 3);
                    engine::SendBeamEnts(laser.entA, laser.entB, spec.spriteIndex, teleLife, teleWidth, 4,
                                         spec.color, teleBright, 25);
                    if (laser.entA2 > 0 && laser.entB2 > 0) {
                        engine::SendBeamEnts(laser.entA2, laser.entB2, spec.spriteIndex, teleLife, teleWidth, 4,
                                             spec.color, teleBright, 25);
                    }
                }
                if (spec.shockwaveSpriteIndex > 0) {
                    engine::SendBeamCylinder(spec.startA, 48.0f, spec.shockwaveSpriteIndex, 0, 10, 5, 12, 0,
                                             spec.color, 200, 20);
                    engine::SendBeamCylinder(spec.startB, 48.0f, spec.shockwaveSpriteIndex, 0, 10, 5, 12, 0,
                                             spec.color, 200, 20);
                }
                if (spec.enableDlight) {
                    const uint8_t dlRad = static_cast<uint8_t>(std::max(10, spec.dlightRadius - 4));
                    engine::SendDLight(spec.startA, dlRad, spec.color, 6, 18);
                    engine::SendDLight(spec.startB, dlRad, spec.color, 6, 18);
                }
            }
            if (!laser.useAnchoredBeams && spec.spriteIndex > 0 &&
                (laser.lastRenderTime < 0.0 || gameTime - laser.lastRenderTime >= 0.10)) {
                const int teleWidth = std::max(4, spec.width / 3);
                const int teleBright = std::max(80, spec.brightness / 2);
                engine::SendBeamPoints(laser.curA, laser.curB, spec.spriteIndex, 2,
                                       teleWidth, spec.noise, spec.color, teleBright, 20);
                if (std::fabs(spec.doubleRailOffsetZ) >= 1.0f) {
                    const Vec3 dz{0.0f, 0.0f, spec.doubleRailOffsetZ};
                    engine::SendBeamPoints(laser.curA + dz, laser.curB + dz, spec.spriteIndex, 2,
                                           teleWidth, spec.noise, spec.color, teleBright, 20);
                }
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

            if (!laser.sweepStarted) {
                // Ignition snap: kill the telegraph beams, re-seat the anchors
                // at the current sweep position with drift velocity so the
                // engine moves them smoothly, then emit long-life anchored
                // multi-layer beams (halo + white-hot core + crackle).
                laser.sweepStarted = true;
                const int lifeTenths = std::clamp(static_cast<int>(std::ceil((spec.durationSec + 0.2f) * 10.0f)), 2, 250);
                if (laser.useAnchoredBeams) {
                    for (int e : {laser.entA, laser.entB, laser.entA2, laser.entB2}) {
                        if (e > 0) engine::SendKillBeam(e);
                    }
                    engine::UpdateBeamAnchor(laser.entA, laser.curA, spec.velocity, spec.endcapScale, 255, spec.color);
                    engine::UpdateBeamAnchor(laser.entB, laser.curB, spec.velocity, spec.endcapScale, 255, spec.color);
                    engine::SendBeamEnts(laser.entA, laser.entB, spec.spriteIndex, lifeTenths, spec.width, spec.noise,
                                         spec.color, spec.brightness, 30);
                    if (spec.coreSpriteIndex > 0) {
                        engine::SendBeamEnts(laser.entA, laser.entB, spec.coreSpriteIndex, lifeTenths, spec.coreWidth, 0,
                                             ColorRgb{255, 255, 255}, 255, 10);
                    }
                    if (spec.crackleSpriteIndex > 0) {
                        ColorRgb crackleColor{static_cast<uint8_t>(std::min(255, spec.color.r + 60)),
                                              static_cast<uint8_t>(std::min(255, spec.color.g + 60)),
                                              static_cast<uint8_t>(std::min(255, spec.color.b + 60))};
                        engine::SendBeamEnts(laser.entA, laser.entB, spec.crackleSpriteIndex, lifeTenths, spec.crackleWidth,
                                             spec.crackleNoise, crackleColor, 230, 45);
                    }
                    if (laser.entA2 > 0 && laser.entB2 > 0) {
                        const Vec3 dz{0.0f, 0.0f, spec.doubleRailOffsetZ};
                        engine::UpdateBeamAnchor(laser.entA2, laser.curA + dz, spec.velocity, spec.endcapScale * 0.8f, 220, spec.color);
                        engine::UpdateBeamAnchor(laser.entB2, laser.curB + dz, spec.velocity, spec.endcapScale * 0.8f, 220, spec.color);
                        engine::SendBeamEnts(laser.entA2, laser.entB2, spec.spriteIndex, lifeTenths,
                                             std::max(12, (spec.width * 2) / 3), spec.noise, spec.color,
                                             std::max(140, spec.brightness - 30), 30);
                        if (spec.coreSpriteIndex > 0) {
                            engine::SendBeamEnts(laser.entA2, laser.entB2, spec.coreSpriteIndex, lifeTenths,
                                                 std::max(4, spec.coreWidth - 2), 0, ColorRgb{255, 255, 255}, 240, 10);
                        }
                    }
                }
                // Ignition flash at the beam midpoint, regardless of anchor mode.
                const Vec3 mid = (laser.curA + laser.curB) * 0.5f;
                if (spec.enableDlight) {
                    engine::SendDLight(mid, static_cast<uint8_t>(std::min(45, spec.dlightRadius + 10)), spec.color, 3, 40);
                }
                if (spec.enableSparks) {
                    engine::SendSparks(laser.curA);
                    engine::SendSparks(laser.curB);
                }
            }

            if (!laser.useAnchoredBeams && spec.spriteIndex > 0 &&
                (laser.lastRenderTime < 0.0 || gameTime - laser.lastRenderTime >= 0.10)) {
                engine::SendBeamPoints(laser.curA, laser.curB, spec.spriteIndex, 2,
                                       spec.width, spec.noise, spec.color, spec.brightness, 20);
                if (spec.coreSpriteIndex > 0) {
                    engine::SendBeamPoints(laser.curA, laser.curB, spec.coreSpriteIndex, 2,
                                           spec.coreWidth, 0, ColorRgb{255, 255, 255}, 255, 10);
                }
                if (std::fabs(spec.doubleRailOffsetZ) >= 1.0f) {
                    const Vec3 dz{0.0f, 0.0f, spec.doubleRailOffsetZ};
                    engine::SendBeamPoints(laser.curA + dz, laser.curB + dz, spec.spriteIndex, 2,
                                           spec.width, spec.noise, spec.color, spec.brightness, 20);
                }
                laser.lastRenderTime = gameTime;
            }

            // Moving dynamic light that tracks the beam midpoint (~10 Hz).
            if (spec.enableDlight && (laser.lastDlightTime < 0.0 || gameTime - laser.lastDlightTime >= 0.10)) {
                engine::SendDLight((laser.curA + laser.curB) * 0.5f, static_cast<uint8_t>(spec.dlightRadius),
                                   spec.color, 2, 25);
                laser.lastDlightTime = gameTime;
            }

            // Moving sparks at both beam ends (~5.5 Hz); "low" lasers also
            // skim the floor along the beam at a cycling fractional position.
            if (spec.enableSparks && (laser.lastSparkTime < 0.0 || gameTime - laser.lastSparkTime >= 0.18)) {
                engine::SendSparks(laser.curA);
                engine::SendSparks(laser.curB);
                if (spec.tag == "low") {
                    const float frac = (laser.sparkParity % 3 == 0) ? 0.25f
                                      : ((laser.sparkParity % 3 == 1) ? 0.50f : 0.75f);
                    const Vec3 floorPt = laser.curA + (laser.curB - laser.curA) * frac - Vec3{0.0f, 0.0f, 14.0f};
                    engine::SendSparks(floorPt);
                }
                ++laser.sparkParity;
                laser.lastSparkTime = gameTime;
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

    // Remove expired lasers (telegraph + sweep fully elapsed), tearing down
    // their anchored beam visuals first.
    std::erase_if(g_lasers, [](ActiveLaser& l) {
        if (l.elapsedSec >= l.spec.telegraphSec + l.spec.durationSec) {
            DestroyLaserVisuals(l);
            return true;
        }
        return false;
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

// ReZE Native — Live World State Tracker for Autonomous Bots (pure C++20)
//
// Includes ONLY "engine_api.h" and C++20 stdlib headers. Tracks live HLDS
// entity state (doors, breakables, vehicles, teleports, buttons) at 10 Hz
// so the dynamic A* nav-graph and precondition solver see real map state.

#include "engine_api.h"

#include <algorithm>
#include <cctype>
#include <initializer_list>
#include <string>
#include <utility>
#include <vector>

namespace reze::bot_world {

namespace {

constexpr int kEfNoDraw = 128;
constexpr int kToggleAtTop = 0;
constexpr int kToggleAtBottom = 1;
constexpr int kToggleGoingUp = 2;
constexpr int kToggleGoingDown = 3;

constexpr float kMinimumBoundsLengthSq = 1.0f;
constexpr float kMovingVelocityLengthSq = 4.0f;
constexpr float kCandidateMatchRadius = 256.0f;
constexpr float kBreakableTraceEndOffset = 260.0f;
constexpr float kBreakableTraceLength = 256.0f;
constexpr float kBreakableDenialDrop = 128.0f;
constexpr float kDoorOpenDistance = 32.0f;
constexpr float kStartOpenDoorClosedTolerance = 16.0f;
constexpr float kVehicleMovingSpeed = 5.0f;
constexpr float kVehicleDepartureDistance = 64.0f;
constexpr float kVehicleDestinationTolerance = 180.0f;
constexpr float kButtonCooldownSlack = 0.05f;

// This is the sole owner of the live snapshot. Lifecycle callbacks, polling,
// and consumers are engine-thread-confined; GetSnapshot() lends a read-only
// view that callers must not retain across polling or lifecycle mutation.
WorldSnapshot g_snapshot{};

using reze::util::ToLower;

Vec3 BoxCenter(const Vec3& lo, const Vec3& hi) {
    return (lo + hi) * 0.5f;
}

void UpdateVehicleDerivedBounds(WorldVehicle& v) {
    v.safeDeckWorldMin = v.liveOrigin + v.safeDeckMins;
    v.safeDeckWorldMax = v.liveOrigin + v.safeDeckMaxs;
    v.boardPoint = Vec3{
        (v.safeDeckWorldMin.x + v.safeDeckWorldMax.x) * 0.5f,
        (v.safeDeckWorldMin.y + v.safeDeckWorldMax.y) * 0.5f,
        v.safeDeckWorldMin.z + 36.0f
    };
}

struct LiveEntCandidate {
    int entId = 0;
    std::string model;
    std::string targetnameLower;
    Vec3 center{};
    bool claimed = false;
};

std::vector<LiveEntCandidate> CollectCandidates(
    std::initializer_list<const char*> classnames) {
    std::vector<LiveEntCandidate> out;
    for (const char* cls : classnames) {
        for (int ent : engine::FindEntitiesByClass(cls)) {
            if (!engine::IsValidEntity(ent)) continue;
            LiveEntCandidate c{};
            c.entId = ent;
            c.model = engine::GetEntityModel(ent);
            c.targetnameLower = ToLower(engine::GetEntityTargetname(ent));
            const Vec3 absMin = engine::GetEntityAbsMin(ent);
            const Vec3 absMax = engine::GetEntityAbsMax(ent);
            const Vec3 orig = engine::GetEntityOrigin(ent);
            c.center = ((absMax - absMin).lengthSq() > kMinimumBoundsLengthSq)
                ? BoxCenter(absMin, absMax)
                : orig;
            out.push_back(std::move(c));
        }
    }
    return out;
}

int MatchCandidate(std::vector<LiveEntCandidate>& cands,
                   const std::string& model,
                   const std::string& targetname,
                   const Vec3& refPos) {
    if (!model.empty()) {
        for (auto& c : cands) {
            if (!c.claimed && c.model == model) {
                c.claimed = true;
                return c.entId;
            }
        }
    }

    const std::string tnLower = ToLower(targetname);
    int bestIdx = -1;
    float bestDist = 1e9f;
    for (size_t i = 0; i < cands.size(); ++i) {
        auto& c = cands[i];
        if (c.claimed) continue;
        if (!tnLower.empty() && c.targetnameLower != tnLower) continue;
        const float d = c.center.distTo(refPos);
        if (d < bestDist && (!tnLower.empty() || d <= kCandidateMatchRadius)) {
            bestDist = d;
            bestIdx = static_cast<int>(i);
        }
    }
    if (bestIdx >= 0) {
        cands[static_cast<size_t>(bestIdx)].claimed = true;
        return cands[static_cast<size_t>(bestIdx)].entId;
    }
    return 0;
}

void LinkSnapshotEntities(WorldSnapshot& snap) {
    auto doorCands = CollectCandidates({"func_door", "func_door_rotating", "func_wall_toggle"});
    for (auto& d : snap.doors) {
        if (d.entId > 0 && engine::IsValidEntity(d.entId)) continue;
        d.entId = MatchCandidate(doorCands, d.model, d.targetname, d.initialCenter);
    }

    auto brkCands = CollectCandidates({"func_breakable"});
    for (auto& b : snap.breakables) {
        if (b.entId > 0 && engine::IsValidEntity(b.entId)) continue;
        b.entId = MatchCandidate(brkCands, b.model, b.targetname, b.center);
    }

    auto vehCands = CollectCandidates({"func_tracktrain", "func_train", "func_plat", "func_platrot"});
    for (auto& v : snap.vehicles) {
        if (v.entId > 0 && engine::IsValidEntity(v.entId)) continue;
        v.entId = MatchCandidate(vehCands, v.model, v.targetname, v.boardingOrigin);
        v.valid = (v.entId > 0);
    }

    auto tpCands = CollectCandidates({"trigger_teleport"});
    for (auto& tp : snap.teleports) {
        if (tp.entId > 0 && engine::IsValidEntity(tp.entId)) continue;
        tp.entId = MatchCandidate(tpCands, "", tp.targetname, tp.triggerOrigin);
    }

    auto btnCands = CollectCandidates({"func_button", "func_rot_button", "trigger_once", "trigger_multiple"});
    for (auto& btn : snap.buttons) {
        if (btn.entId > 0 && engine::IsValidEntity(btn.entId)) continue;
        btn.entId = MatchCandidate(btnCands, "", btn.targetname, btn.position);
    }
}

void RefineBreakablesWithTraces(WorldSnapshot& snap) {
    for (auto& b : snap.breakables) {
        if (b.kind != BspBreakableKind::Obstacle) continue;
        const Vec3 size = b.absMax - b.absMin;
        if (size.z > 80.0f || std::max(size.x, size.y) < 72.0f) continue;

        const Vec3 start{b.center.x, b.center.y, b.absMin.z - 4.0f};
        const Vec3 end{b.center.x, b.center.y, b.absMin.z - kBreakableTraceEndOffset};
        const auto tr = engine::TraceLine(start, end, b.entId, true);
        const float drop = tr.fraction * kBreakableTraceLength;
        if (!tr.startSolid && drop > kBreakableDenialDrop) {
            b.kind = BspBreakableKind::DenialBridge;
        }
    }
}

void RefreshDoors(WorldSnapshot& snap) {
    for (auto& d : snap.doors) {
        if (d.entId <= 0 || !engine::IsValidEntity(d.entId)) {
            d.isOpen = true;
            d.isBlocking = false;
            d.isMoving = false;
            continue;
        }

        d.solid = engine::GetEntitySolid(d.entId);
        const int effects = engine::GetEntityEffects(d.entId);
        d.absMin = engine::GetEntityAbsMin(d.entId);
        d.absMax = engine::GetEntityAbsMax(d.entId);
        if ((d.absMax - d.absMin).lengthSq() > kMinimumBoundsLengthSq) {
            d.center = BoxCenter(d.absMin, d.absMax);
        }
        d.velocity = engine::GetEntityVelocity(d.entId);
        d.toggleState = engine::GetEntityToggleState(d.entId);

        const bool nonSolid = (d.solid == 0) ||
                              ((effects & kEfNoDraw) != 0) ||
                              d.passable;
        const float displaced = d.center.distTo(d.initialCenter);
        d.isMoving = (d.velocity.lengthSq() > kMovingVelocityLengthSq) ||
                     (d.toggleState == kToggleGoingUp) ||
                     (d.toggleState == kToggleGoingDown);

        if (nonSolid) {
            d.isOpen = true;
        } else if (!d.startOpen) {
            d.isOpen = (d.toggleState == kToggleAtTop) ||
                       (displaced >= kDoorOpenDistance);
        } else {
            // startOpen doors start at TS_AT_BOTTOM (open) and move to
            // TS_AT_TOP (closed).
            d.isOpen = (d.toggleState == kToggleAtBottom) ||
                       (displaced < kStartOpenDoorClosedTolerance &&
                        d.toggleState != kToggleAtTop &&
                        !d.isMoving);
        }
        d.isBlocking = !d.isOpen && !d.passable;
    }
}

void RefreshBreakables(WorldSnapshot& snap) {
    for (auto& b : snap.breakables) {
        if (b.entId <= 0 || !engine::IsValidEntity(b.entId)) {
            b.isBroken = true;
            b.isBlocking = false;
            b.health = 0.0f;
            b.solid = 0;
            continue;
        }

        b.solid = engine::GetEntitySolid(b.entId);
        const int effects = engine::GetEntityEffects(b.entId);
        b.health = engine::GetEntityHealth(b.entId);
        const int takeDmg = engine::GetEntityTakeDamage(b.entId);
        b.absMin = engine::GetEntityAbsMin(b.entId);
        b.absMax = engine::GetEntityAbsMax(b.entId);
        if ((b.absMax - b.absMin).lengthSq() > kMinimumBoundsLengthSq) {
            b.center = BoxCenter(b.absMin, b.absMax);
        }

        b.isBroken = (b.solid == 0) ||
                     ((effects & kEfNoDraw) != 0) ||
                     (!b.triggerOnly && (b.health <= 0.0f || takeDmg == 0));
        b.isBlocking = !b.isBroken;
    }
}

void RefreshVehicles(WorldSnapshot& snap) {
    for (auto& v : snap.vehicles) {
        if (v.entId <= 0 || !engine::IsValidEntity(v.entId)) {
            v.valid = false;
            v.isMoving = false;
            continue;
        }

        v.valid = true;
        v.absMin = engine::GetEntityAbsMin(v.entId);
        v.absMax = engine::GetEntityAbsMax(v.entId);
        const Vec3 rawOrigin = engine::GetEntityOrigin(v.entId);
        v.liveOrigin = (rawOrigin.lengthSq() > kMinimumBoundsLengthSq)
            ? rawOrigin
            : BoxCenter(v.absMin, v.absMax);
        v.velocity = engine::GetEntityVelocity(v.entId);
        v.speed = v.velocity.length();
        v.isMoving = v.speed > kVehicleMovingSpeed;
        if (v.isMoving ||
            v.liveOrigin.distTo(v.boardingOrigin) > kVehicleDepartureDistance) {
            v.hasDeparted = true;
        }

        if (!v.waypoints.empty()) {
            float bestWpDist = 1e9f;
            int bestIdx = 0;
            for (size_t i = 0; i < v.waypoints.size(); ++i) {
                const float d = v.liveOrigin.distTo(v.waypoints[i].origin);
                if (d < bestWpDist) {
                    bestWpDist = d;
                    bestIdx = static_cast<int>(i);
                }
            }
            v.nearestWaypointIdx = bestIdx;
        }

        v.atStop = v.hasDeparted && !v.isMoving;
        v.reachedDestination =
            v.hasDeparted &&
            !v.isMoving &&
            v.liveOrigin.distTo(v.finalDestination) < kVehicleDestinationTolerance;
        UpdateVehicleDerivedBounds(v);
    }
}

void RefreshTeleports(WorldSnapshot& snap) {
    for (auto& tp : snap.teleports) {
        if (tp.entId <= 0 || !engine::IsValidEntity(tp.entId)) {
            tp.isActive = false;
            continue;
        }

        const int solid = engine::GetEntitySolid(tp.entId);
        const int effects = engine::GetEntityEffects(tp.entId);
        tp.absMin = engine::GetEntityAbsMin(tp.entId);
        tp.absMax = engine::GetEntityAbsMax(tp.entId);
        tp.isActive = tp.hasDestination &&
                      solid != 0 &&
                      (effects & kEfNoDraw) == 0;
    }
}

void RefreshButtons(WorldSnapshot& snap) {
    for (auto& btn : snap.buttons) {
        if (btn.entId <= 0 || !engine::IsValidEntity(btn.entId)) {
            btn.isUsable = false;
            btn.onCooldown = true;
            continue;
        }

        const int solid = engine::GetEntitySolid(btn.entId);
        const int toggleState = engine::GetEntityToggleState(btn.entId);
        const float ltime = engine::GetEntityLTime(btn.entId);
        const float nextThink = engine::GetEntityNextThink(btn.entId);
        btn.absMin = engine::GetEntityAbsMin(btn.entId);
        btn.absMax = engine::GetEntityAbsMax(btn.entId);
        btn.onCooldown = (toggleState == kToggleAtTop) ||
                         (toggleState == kToggleGoingUp) ||
                         (toggleState == kToggleGoingDown) ||
                         (nextThink > ltime + kButtonCooldownSlack &&
                          toggleState != kToggleAtBottom);
        btn.isUsable = (solid != 0) && !btn.onCooldown;
    }
}

} // namespace

WorldSnapshot BuildInitialFromBsp(const BspMapData& bspData) {
    WorldSnapshot snap{};
    snap.mapName = bspData.mapName;
    snap.valid = bspData.valid;

    snap.doors.reserve(bspData.causal.doors.size());
    for (const auto& d : bspData.causal.doors) {
        WorldDoor wd{};
        wd.bspIndex = d.bspIndex;
        wd.classname = d.classname;
        wd.targetname = d.targetname;
        wd.model = d.model;
        wd.initialCenter = d.centroid;
        wd.center = d.centroid;
        wd.absMin = d.mins;
        wd.absMax = d.maxs;
        wd.solid = d.passable ? 0 : 4;
        wd.toggleState = d.startOpen ? kToggleAtTop : kToggleAtBottom;
        wd.startOpen = d.startOpen;
        wd.toggleable = d.toggleable;
        wd.useOnly = d.useOnly;
        wd.passable = d.passable;
        wd.isOpen = d.startOpen || d.passable;
        wd.isBlocking = !wd.isOpen;
        wd.activators = d.activators;
        snap.doors.push_back(std::move(wd));
    }

    snap.breakables.reserve(bspData.causal.breakables.size());
    for (const auto& b : bspData.causal.breakables) {
        WorldBreakable wb{};
        wb.bspIndex = b.bspIndex;
        wb.targetname = b.targetname;
        wb.model = b.model;
        wb.center = b.centroid;
        wb.absMin = b.mins;
        wb.absMax = b.maxs;
        wb.health = b.health;
        wb.maxHealth = b.health;
        wb.solid = 4;
        wb.triggerOnly = b.triggerOnly;
        wb.kind = b.kind;
        wb.isBroken = false;
        wb.isBlocking = true;
        wb.activators = b.activators;
        snap.breakables.push_back(std::move(wb));
    }

    snap.vehicles.reserve(bspData.causal.vehicles.size());
    for (const auto& v : bspData.causal.vehicles) {
        WorldVehicle wv{};
        wv.bspIndex = v.bspIndex;
        wv.classname = v.classname;
        wv.targetname = v.targetname;
        wv.model = v.model;
        wv.boardingOrigin = v.boardingOrigin;
        wv.finalDestination = v.finalDestination;
        wv.liveOrigin = v.boardingOrigin;
        wv.absMin = v.boardingOrigin + v.mins;
        wv.absMax = v.boardingOrigin + v.maxs;
        wv.safeDeckMins = v.safeDeckMins;
        wv.safeDeckMaxs = v.safeDeckMaxs;
        wv.speed = v.speed;
        wv.totalTravelDist = v.totalTravelDist;
        wv.isEscapeVehicle = v.isEscapeVehicle;
        wv.valid = true;
        wv.waypoints = v.waypoints;
        wv.activators = v.activators;
        UpdateVehicleDerivedBounds(wv);
        snap.vehicles.push_back(std::move(wv));
    }

    snap.teleports.reserve(bspData.causal.teleports.size());
    for (const auto& t : bspData.causal.teleports) {
        WorldTeleport wt{};
        wt.triggerBspIndex = t.triggerBspIndex;
        wt.targetname = t.targetname;
        wt.destName = t.destName;
        wt.triggerOrigin = t.triggerOrigin;
        wt.absMin = t.triggerMins;
        wt.absMax = t.triggerMaxs;
        wt.destOrigin = t.destOrigin;
        wt.destAngles = t.destAngles;
        wt.hasDestination = t.hasDestination;
        wt.isActive = t.hasDestination && !t.startsDisabled;
        wt.activators = t.activators;
        snap.teleports.push_back(std::move(wt));
    }

    snap.buttons.reserve(bspData.causal.buttons.size());
    for (const auto& btn : bspData.causal.buttons) {
        WorldButton wb{};
        wb.bspIndex = btn.bspIndex;
        wb.classname = btn.classname;
        wb.targetname = btn.targetname;
        wb.target = btn.target;
        wb.position = btn.position;
        wb.absMin = btn.mins;
        wb.absMax = btn.maxs;
        wb.method = btn.method;
        wb.waitSec = btn.waitSec;
        wb.delaySec = btn.delaySec;
        wb.onCooldown = false;
        wb.isUsable = true;
        wb.targetBspIndices = btn.targetBspIndices;
        snap.buttons.push_back(std::move(wb));
    }

    return snap;
}

void OnMapStart() {
    g_snapshot = BuildInitialFromBsp(bsp::GetCurrent());
    if (!g_snapshot.valid) return;
    LinkSnapshotEntities(g_snapshot);
    RefineBreakablesWithTraces(g_snapshot);
    Poll(engine::GetGameTime());
}

void OnRoundStart() {
    if (!g_snapshot.valid) {
        g_snapshot = BuildInitialFromBsp(bsp::GetCurrent());
    }
    if (!g_snapshot.valid) return;

    for (auto& v : g_snapshot.vehicles) {
        v.hasDeparted = false;
        v.atStop = false;
        v.reachedDestination = false;
        v.nearestWaypointIdx = 0;
    }
    LinkSnapshotEntities(g_snapshot);
    Poll(engine::GetGameTime());
}

void OnMapEnd() {
    g_snapshot = WorldSnapshot{};
}

void OnBreakableKilled(int entId) {
    if (entId <= 0) return;
    for (auto& b : g_snapshot.breakables) {
        if (b.entId != entId) continue;
        b.isBroken = true;
        b.isBlocking = false;
        b.health = 0.0f;
        b.solid = 0;
        return;
    }
}

void Poll(double gameTime) {
    if (!g_snapshot.valid) return;
    g_snapshot.pollTime = gameTime;
    RefreshDoors(g_snapshot);
    RefreshBreakables(g_snapshot);
    RefreshVehicles(g_snapshot);
    RefreshTeleports(g_snapshot);
    RefreshButtons(g_snapshot);
}

const WorldSnapshot& GetSnapshot() {
    return g_snapshot;
}

} // namespace reze::bot_world

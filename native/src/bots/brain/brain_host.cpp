#include "engine_api.h"
#include "demo_recorder.h"
#include "ghost_io.h"
#include "iaus.h"
#include "influence.h"
#include "nav_flow.h"
#include "nav_io.h"
#include "smart_objects.h"
#include "steering.h"
#include "trace_capture.h"

#include <algorithm>
#include <array>
#include <chrono>
#include <cmath>
#include <limits>
#include <memory>
#include <string_view>
#include <vector>

namespace reze::bot_brain {
namespace {

constexpr int kDucking = 1 << 14, kOnGround = 1 << 9;
constexpr double kSlowInterval = 0.125;
constexpr int kZombieTeam = static_cast<int>(CsTeam::Terrorist);

struct MotorState {
    ActionPrimitive lastAction = ActionPrimitive::Run;
    BotDecisionState decision{};
    uint16_t corridor[kCorridorCap]{};
    size_t len = 0;
    uint16_t destination = kInvalidPoly;
    double nextSearch = 0;
    Vec3 progressPos{};
    double progressTime = -1;
    float stuckSec = 0;
    float lastZombieDelta = 10000.f;
    bool controlled = false, jumpNeedsCrouch = false, searched = false;
    Vec3 landing{};
    double landingUntil = -1;
    int team = 0;
    TraceMotor trace{};
};

struct HostState {
    std::string cstrikeDir, mapName;
    GhostGraphData ghost;
    bool ghostLoaded = false;
    IausProfile profile{};
    NavMeshData nav;
    NavMeshFlowSoA flow;
    std::array<float, kMaxPolys> stuckPenalty{};
    NavInfluenceSoA influence;
    SmartObjectRegistry reg;
    uint16_t goals[kMaxPolys]{}, route[kMaxPolys]{};
    size_t goalCount = 0;
    MotorState motors[kMaxPlayers + 1]{};
    BotAgentView agents[kMaxPlayers]{};
    size_t count = 0;
    double lastTick = -1, lastSlowTick = -1, lastTickUs = 0;
    int bucket = 0;
    uint32_t tickCount = 0;
    std::unique_ptr<TraceBatch> batch;
    uint8_t controlled = 0;
};

std::unique_ptr<HostState> host;
bool enabled = true, hold = false;
bool g_DisableCombatOverride = false, g_BypassDoorsOverride = false;

IausProfile persistentProfile{};

void SelectGoals(HostState& h, const BspMapData& map) {
    std::vector<Vec3> spawns;
    for (const auto& e : map.entities) {
        if (e.classname == "info_player_start" || e.classname == "info_player_counterterrorist"
            || e.classname == "info_player_deathmatch") spawns.push_back(e.origin);
    }
    std::vector<uint16_t> preferred;
    for (const auto& obj : map.objectives) {
        if (!obj.isEscape) continue;
        auto p = LocatePoly(h.nav, obj.position);
        if (p < h.nav.polyCount) preferred.push_back(p);
    }
    if (preferred.empty())
        for (const auto& vehicle : h.nav.vehicles) preferred.push_back(vehicle.dockWorldPoly);
    h.goalCount = SelectReachableGoals(h.nav, spawns.data(), spawns.size(),
                                       preferred.data(), preferred.size(), h.goals, kMaxPolys);
}

// BSP lump indices are provisional. Match brush models to live edicts on the cold path.
void BindObjects(SmartObjectRegistry& reg, const BspMapData& map) {
    for (int i = 0; i < reg.objectCount; ++i) {
        auto& obj = reg.objects[i];
        if (obj.activityTag != PressTrigger && obj.activityTag != ShootBarrier) continue;
        // Clear provisional BSP index so unmatched entities cannot collide with live edicts.
        obj.entityId = -1;
        for (const auto& e : map.entities) {
            if (e.bspIndex != obj.bspIndex || e.model.empty()) continue;
            for (int id : engine::FindEntitiesByClass(e.classname.c_str())) {
                if (engine::GetEntityModel(id) == e.model) {
                    obj.entityId = id;
                    break;
                }
            }
            break;
        }
    }
}

void ClearMotor(HostState& h, int id) {
    auto& m = h.motors[id];
    if (m.controlled) --h.controlled;
    ReleaseBotSlots(h.reg, static_cast<int8_t>(id));
    m = {};
    engine::SetBotMotorCommand(id, nullptr);
}

void ResetMotors() {
    engine::ClearAllBotMotorCommands();
    if (!host) return;
    auto& h = *host;
    for (int id = 1; id <= kMaxPlayers; ++id) {
        ReleaseBotSlots(h.reg, static_cast<int8_t>(id));
        h.motors[id] = {};
    }
    h.count = 0;
    h.controlled = 0;
    h.bucket = 0;
    h.lastTick = h.lastSlowTick = -1;
    h.lastTickUs = 0;
}

void ResetRound() {
    ResetMotors();
    if (!host) return;
    auto& h = *host;
    h.stuckPenalty.fill(0.f);
    InitFlowState(h.nav, h.flow);
    // Door synthesis needs upstream distances before it introduces dynamic costs.
    RebuildFlowField(h.nav, h.flow, h.goals, h.goalCount);
    const auto& map = bsp::GetCurrent();
    SynthesizeSmartObjects(map.causal, h.nav, h.flow, h.reg);
    BindObjects(h.reg, map);
    if (h.ghostLoaded) ApplyGhostToNavAndInfluence(h.ghost, h.nav, h.influence, h.reg, &h.flow);
    if (g_BypassDoorsOverride) {
        constexpr uint16_t blocked = BlockedDoor | BlockedBreakable;
        for (uint16_t p = 0; p < h.nav.polyCount; ++p) {
            if (!(h.flow.polyFlags[p] & blocked)) continue;
            SetPolyFlags(h.flow, p, static_cast<uint16_t>(h.flow.polyFlags[p] & ~blocked));
            SetPolyDynamicCost(h.flow, p, 0);
        }
    }
    RebuildFlowField(h.nav, h.flow, h.goals, h.goalCount);
}

float CenterHeight(int flags) {
    return (flags & kDucking) ? kCrouchHeight / 2 : kStandHeight / 2;
}

Vec3 Feet(int id, int flags) {
    return engine::GetPlayerOrigin(id) - Vec3{0, 0, CenterHeight(flags)};
}

bool Alive(int id) {
    return engine::IsPlayerConnected(id) && engine::IsPlayerAlive(id);
}

void SyncStuckPenalty(HostState& h, uint16_t p) {
    // Active barriers own dynamicCost until their release clears it.
    if (h.flow.polyFlags[p] & (BlockedDoor | BlockedBreakable)) return;
    const float cost = h.stuckPenalty[p];
    if (cost == 0 || cost > h.flow.dynamicCost[p] || h.flow.dynamicCost[p] - cost >= 10.f)
        SetPolyDynamicCost(h.flow, p, cost);
}

void Think(HostState& h, float dt) {
    for (uint16_t p = 0; p < h.nav.polyCount; ++p) {
        auto& cost = h.stuckPenalty[p];
        if (cost <= 0) continue;
        cost = std::max(0.f, cost - dt * h.profile.stuckDecayPerSec);
        SyncStuckPenalty(h, p);
    }
    BotTacticalContext contexts[kMaxPlayers]{};
    BotDecisionState states[kMaxPlayers]{};
    h.count = 0;
    for (int id = 1; id <= kMaxPlayers; ++id) {
        if (!Alive(id)) continue;
        const Vec3 pos = Feet(id, engine::GetPlayerFlags(id));
        const Vec3 vel = engine::GetPlayerVelocity(id);
        if (!FinitePosition(pos) || !FinitePosition(vel)) continue;
        const auto p = LocatePoly(h.nav, pos, 96.f);
        const int team = static_cast<int>(engine::GetPlayerTeam(id));
        const size_t i = h.count++;
        h.agents[i] = {id, pos, vel, p, team};
        // Negative IDs supply chase targets without bidding for slots.
        auto& ctx = contexts[i];
        ctx = {engine::IsPlayerBot(id) ? id : -1, team == kZombieTeam, pos, vel, p};
        ctx.flowDist = p < h.nav.polyCount ? h.flow.flowDist[p] : std::numeric_limits<float>::infinity();
        if (ctx.id < 0) continue;
        auto& m = h.motors[id];
        if (m.team != team) ClearMotor(h, id);
        m.team = team;
        states[i] = m.decision;
    }
    for (size_t i = 0; i < h.count; ++i) {
        auto& ctx = contexts[i];
        if (ctx.id < 0) continue;
        for (size_t j = 0; !ctx.isZombie && j < h.count; ++j)
            if (contexts[j].isZombie)
                ctx.nearestZombieFlowDelta = std::min(ctx.nearestZombieFlowDelta,
                                                       contexts[j].flowDist - ctx.flowDist);
        h.motors[ctx.id].lastZombieDelta = ctx.nearestZombieFlowDelta;
    }
    UpdateCongestion(h.nav, h.flow, h.agents, h.count);
    TickSmartZones(h.reg, h.flow, dt);
    UpdateInfluenceMaps(h.nav, h.flow, h.agents, h.count, kZombieTeam, h.influence);
    bool hasZone = false;
    float zoneMin = std::numeric_limits<float>::infinity();
    float zoneMax = -std::numeric_limits<float>::infinity();
    for (int i = 0; i < h.reg.zoneCount; ++i) {
        const auto& z = h.reg.zones[i];
        if (z.active && !z.released) {
            hasZone = true;
            zoneMin = std::min(zoneMin, z.flowMin);
            zoneMax = std::max(zoneMax, z.flowMax);
        }
    }
    if (hasZone) {
        ComputeHoldDesirability(h.nav, h.flow, zoneMin, zoneMax, h.influence);
    }
    RunSlotAuction(h.nav, h.flow, h.influence, h.reg, contexts, h.count, dt, states, &h.profile);
    for (size_t i = 0; i < h.count; ++i)
        if (contexts[i].id > 0) h.motors[contexts[i].id].decision = states[i];
}

Vec3 Plan(HostState& h, MotorState& m, Vec3 pos, uint16_t p, double now) {
    const auto& d = m.decision;
    const bool directed = d.activeAction != BotActionId::RetreatFlow && d.goalPoly < h.nav.polyCount;
    const auto goal = directed ? d.goalPoly : h.goals[0];
    const Vec3 target = directed ? d.goalPos : h.nav.polys[goal].center;
    auto* path = m.corridor;
    m.len = AdvanceCorridor(h.nav, path, m.len, pos);
    if (!m.len || path[0] != p || goal != m.destination) {
        m.len = 0;
        m.nextSearch = 0;
        m.destination = goal;
    }
    const bool stuck = m.stuckSec >= 1.2f;
    if (m.len && m.searched && now < m.nextSearch) {
        const auto tail = path[m.len-1];
        if (tail == goal) return target;
        if (m.len > 1) return h.nav.polys[tail].center;
    }
    m.searched = false;
    path[0] = p;
    m.len = 1;
    while (m.len <= 16 && (!directed || path[m.len-1] != goal)) {
        const auto next = h.flow.nextPoly[path[m.len-1]];
        if (next >= h.nav.polyCount || next == path[m.len-1]) break;
        path[m.len++] = next;
    }
    const auto tail = path[m.len-1];
    if ((stuck || (directed ? tail != goal : m.len == 1 && !h.flow.isGoal[p])) && now >= m.nextSearch) {
        m.nextSearch = now + .5;
        const auto len = FindPathCrossingPoint(h.nav, h.flow, pos, h.nav.polys[goal].center,
                                               Passable, h.route, kMaxPolys);
        if (len) {
            m.searched = true;
            m.len = std::min<size_t>(len, kCorridorCap);
            std::copy_n(h.route, m.len, path);
            return len == m.len ? target : h.nav.polys[path[m.len-1]].center;
        }
    }
    return directed && tail == goal ? target : h.nav.polys[tail].center;
}

Vec3 Steer(HostState& h, MotorState& m, const BotAgentView& bot, double now, bool inAir, bool& jump) {
    if (h.batch) {
        m.trace.lastSteerDivDeg = m.trace.lastMaxDanger = m.trace.lastPeakInterest = 0;
        m.trace.lastUnmasked = 0;
    }
    if (bot.polyRef >= h.nav.polyCount) return {};
    Vec3 target = Plan(h, m, bot.pos, bot.polyRef, now);
    size_t len = m.len;
    // A funnel ends at the first discontinuity. Steer to takeoff, then across the gap.
    for (size_t i = 1; i < len; ++i) {
        const auto a = m.corridor[i-1], b = m.corridor[i];
        const auto& poly = h.nav.polys[a];
        if (std::find(poly.neighbors, poly.neighbors + poly.vertCount, b) != poly.neighbors + poly.vertCount)
            continue;
        len = i;
        for (const auto& link : h.nav.offMeshLinks) {
            const bool forward = link.startPoly == a && link.endPoly == b;
            if (!forward && !(link.bidirectional && link.startPoly == b && link.endPoly == a)) continue;
            target = forward ? link.start : link.end;
            const auto dest = forward ? link.end : link.start;
            const auto type = static_cast<OffMeshType>(link.type);
            if (i == 1 && (type == OffMeshType::Jump || type == OffMeshType::CrouchJump)) {
                const bool inWater = poly.area == uint8_t(PolyArea::Water);
                const float triggerRad = std::max(kPlayerRadius * 1.5f, link.radius + 8.f);
                const float range = (bot.pos - target).length2D();
                const bool waterExit = inWater && dest.z >= bot.pos.z - kStepHeight && range <= 48.f;
                if ((!inAir || inWater) && (bot.pos.distTo(target) <= triggerRad || waterExit)) {
                    jump = true;
                    m.jumpNeedsCrouch = type == OffMeshType::CrouchJump;
                    m.landing = dest;
                    const float drop = std::max(0.f, bot.pos.z - dest.z);
                    m.landingUntil = now + std::clamp(.75f + std::sqrt(2.f * drop / kDefaultGravity), 1.f, 3.5f);
                }
                // Only a committed transition may approach through the border mask.
                if (range <= std::max(kPlayerRadius * 3.5f, link.radius + 32.f)) {
                    Vec3 dir = (jump ? dest : target) - bot.pos;
                    dir.z = 0;
                    return dir.normalized();
                }
            } else if (i == 1 && bot.pos.distTo(target) <= std::max(kPlayerRadius, link.radius)) {
                target = dest;
            }
            break;
        }
    }
    FunnelResult funnel;
    if (!ComputeFunnelTarget(h.nav, m.corridor, len, bot.pos, target, kPlayerRadius, funnel)) return {};
    SteeringOutput steer;
    float interest[kSteeringSectors], danger[kSteeringSectors];
    const auto sc = engine::GetSemiclipMode();
    const bool ignoreAllies = sc == SemiclipMode::AllTeammates ||
                              (sc == SemiclipMode::HumansOnly && bot.team != kZombieTeam);
    EvaluateContextSteering(h.nav, bot.polyRef, bot.pos, bot.vel, funnel.tangent, funnel.inBeamMode,
                            h.agents, h.count, bot.id, interest, danger, steer, h.batch != nullptr, ignoreAllies,
                            h.profile.steerDangerHorizon);
    if (h.batch) {
        m.trace.lastSteerDivDeg = steer.steerDivDeg;
        m.trace.lastMaxDanger = steer.maxDanger;
        m.trace.lastPeakInterest = steer.peakInterest;
        m.trace.lastUnmasked = steer.unmaskedSectors;
    }
    return funnel.reachedGoal ? Vec3{} : steer.direction;
}

void TryWarp(const HostState& h, const BotAgentView& bot, int flags) {
    const auto center = engine::GetPlayerOrigin(bot.id);
    float best = std::numeric_limits<float>::infinity();
    uint16_t dest = kInvalidPoly;
    for (int id = 1; id <= kMaxPlayers; ++id) {
        if (id == bot.id || !Alive(id)) continue;
        const auto origin = engine::GetPlayerOrigin(id);
        if (!engine::IsPlayerBot(id)) {
            const auto eye = origin + engine::GetPlayerViewOfs(id);
            const Vec3 offset{0, 0, CenterHeight(flags) - 2};
            for (const auto point : {center, center + offset, center - offset}) {
                const auto tr = engine::TraceLine(eye, point, id, true);
                if (!(tr.fraction < 1) || tr.hitEnt == bot.id || tr.startSolid || tr.allSolid) return;
            }
        }
        if (static_cast<int>(engine::GetPlayerTeam(id)) != bot.team) continue;
        const auto p = LocatePoly(h.nav, Feet(id, engine::GetPlayerFlags(id)));
        const float d = (center - origin).lengthSq();
        if (p < h.nav.polyCount && d < best && (h.flow.polyFlags[p] & Passable) &&
            !(h.flow.polyFlags[p] & (LethalHazard | BlockedDoor | BlockedBreakable))) {
            dest = p;
            best = d;
        }
    }
    if (dest < h.nav.polyCount) {
        const auto goal = h.nav.polys[dest].center + Vec3{0, 0, CenterHeight(flags)};
        const Vec3 offset{0, 0, CenterHeight(flags) - 2};
        for (int id = 1; id <= kMaxPlayers; ++id) {
            if (id == bot.id || !Alive(id) || engine::IsPlayerBot(id)) continue;
            const auto eye = engine::GetPlayerOrigin(id) + engine::GetPlayerViewOfs(id);
            for (const auto point : {goal, goal + offset, goal - offset}) {
                const auto tr = engine::TraceLine(eye, point, id, true);
                if (!(tr.fraction < 1) || tr.startSolid || tr.allSolid) return;
            }
        }
        if (engine::IsHullVacant(goal, (flags & kDucking) != 0, bot.id)) engine::SetPlayerOrigin(bot.id, goal);
    }
}

void Drive(HostState& h, int id, double now, const LaserObstacle* obstacles, size_t count) {
    auto& m = h.motors[id];
    if (!Alive(id) || !engine::IsPlayerBot(id)) {
        if (m.controlled || m.team) ClearMotor(h, id);
        return;
    }
    const int flags = engine::GetPlayerFlags(id);
    const auto pos = Feet(id, flags);
    const auto vel = engine::GetPlayerVelocity(id);
    const int team = static_cast<int>(engine::GetPlayerTeam(id));
    if (!FinitePosition(pos) || !FinitePosition(vel) || team != m.team) {
        ClearMotor(h, id);
        return;
    }
    const BotAgentView bot{id, pos, vel, LocatePoly(h.nav, pos, 96.f), team};
    const bool inAir = !(flags & kOnGround);
    const float rawSpeed = engine::GetPlayerMaxSpeed(id);
    const float speed = std::isfinite(rawSpeed) ? std::max(0.f, rawSpeed) : 0.f;
    engine::BotMotorCommand cmd;
    cmd.active = true;
    if (g_DisableCombatOverride) cmd.allowCombatAim = false;
    const float suppress = h.profile.combatSprintSuppress;
    if (team != kZombieTeam && m.decision.activeAction == BotActionId::RetreatFlow &&
        suppress > 0.f && m.lastZombieDelta > 128.f + (1.f - suppress) * 900.f)
        cmd.allowCombatAim = false;
    cmd.expiresAt = now + .15;
    if (!inAir) m.jumpNeedsCrouch = false;
    const bool midAirJump = inAir && now < m.landingUntil;
    Vec3 dir{};
    if (midAirJump) {
        if (h.batch) {
            m.trace.lastSteerDivDeg = m.trace.lastMaxDanger = m.trace.lastPeakInterest = 0;
            m.trace.lastUnmasked = 0;
        }
        dir = m.landing - pos;
        dir.z = 0;
        dir = dir.normalized();
    } else {
        dir = Steer(h, m, bot, now, inAir, cmd.jump);
    }
    // A swimmer can rise beyond LocatePoly's floor tolerance during a bank exit.
    auto source = bot.polyRef;
    if (source >= h.nav.polyCount && now < m.landingUntil && m.len &&
        IsPointInPoly2D(h.nav, m.corridor[0], pos.x, pos.y)) source = m.corridor[0];
    if (source < h.nav.polyCount && h.nav.polys[source].area == uint8_t(PolyArea::Water)) {
        const float nextZ = now < m.landingUntil ? m.landing.z :
                            (m.len > 1 ? h.nav.polys[m.corridor[1]].center.z : pos.z);
        if (nextZ > pos.z + 8.f) cmd.jump = true;
    }
    if (!midAirJump) {
        if (cmd.jump && now < m.landingUntil) {
            dir = m.landing - pos;
            dir.z = 0;
            dir = dir.normalized();
        } else if (!inAir) m.landingUntil = -1;
    }
    const auto laser = EvaluateLaserAvoidance(pos, vel, obstacles, count, kDefaultGravity, h.profile.laserHorizonSec);
    if (laser.action == LaserAction::EvadeLateral) dir = laser.evadeDir;
    if (laser.action == LaserAction::CrouchJump && laser.tJumpMin <= .05f && laser.tJumpMax >= -.05f) {
        cmd.jump = true;
        m.jumpNeedsCrouch = true;
    }
    bool approachingLow = false;
    if (m.len > 1 && m.corridor[1] < h.nav.polyCount && (h.nav.polys[m.corridor[1]].flags & CrouchOnly)) {
        const auto nextPoly = m.corridor[1];
        if (bot.polyRef >= h.nav.polyCount) {
            approachingLow = midAirJump;
        } else {
            Vec3 left{}, right{}; float width = 0.f;
            if (GetSharedPortal(h.nav, bot.polyRef, nextPoly, left, right, width)) {
                Vec3 edge = right - left; edge.z = 0;
                const float t = std::clamp((pos - left).dot(edge) / std::max(edge.lengthSq(), 1e-8f), 0.f, 1.f);
                approachingLow = (pos - left - edge * t).length2D() <= kPlayerRadius * 4.f;
            } else {
                approachingLow = (pos - h.nav.polys[nextPoly].center).length2D() <= kPlayerRadius * 4.f;
            }
        }
    }
    const bool lowPassage = (bot.polyRef < h.nav.polyCount && (h.nav.polys[bot.polyRef].flags & CrouchOnly)) ||
        approachingLow;
    cmd.crouch = lowPassage || laser.action == LaserAction::CrouchSafe || (inAir && m.jumpNeedsCrouch);
    cmd.wishVelocity = dir * speed;
    const auto& d = m.decision;
    if (d.assignedObjectIdx >= 0 && d.assignedObjectIdx < h.reg.objectCount &&
        (d.activeAction == BotActionId::PressTrigger || d.activeAction == BotActionId::ShootBarrier)) {
        const auto& obj = h.reg.objects[d.assignedObjectIdx];
        if ((obj.flags & Active) && FinitePosition(obj.pos)) {
            cmd.hasAimPos = true;
            cmd.allowCombatAim = false;
            cmd.aimPos = obj.pos;
            const auto dist = engine::GetPlayerOrigin(id).distTo(obj.pos);
            cmd.use = d.activeAction == BotActionId::PressTrigger && dist <= 128;
            cmd.fire = d.activeAction == BotActionId::ShootBarrier && dist <= 900;
        }
    }
    if (h.ghostLoaded && m.len > 1 && bot.polyRef < h.nav.polyCount) {
        float confidence = 0;
        const auto hint = QueryGhostEdgeAction(h.ghost, bot.polyRef, m.corridor[1], m.lastAction, &confidence);
        if (confidence >= .65f) {
            m.lastAction = hint;
            if (hint == ActionPrimitive::Use && !cmd.fire) cmd.use = true;
            if (!inAir && laser.action == LaserAction::None) {
                if (hint == ActionPrimitive::Jump || hint == ActionPrimitive::CrouchJump) cmd.jump = true;
                if (hint == ActionPrimitive::CrouchJump) m.jumpNeedsCrouch = true;
            }
        }
    }
    // A bot outside the baked mesh can still use YaPB to get back on it.
    if (bot.polyRef >= h.nav.polyCount && now >= m.landingUntil && !cmd.hasAimPos &&
        !cmd.jump && !cmd.crouch && laser.action != LaserAction::EvadeLateral) {
        if (m.controlled) ClearMotor(h, id);
        return;
    }
    const float previousStuck = m.stuckSec;
    const float moveScale = ((flags & kDucking) || cmd.crouch) ? 0.333f : 1.f;
    const float progressThresh = std::clamp(cmd.wishVelocity.length2D() * moveScale * 0.2f, 12.f, 32.f);
    if (midAirJump || cmd.wishVelocity.length2D() <= 80) {
        m.progressTime = -1;
        m.stuckSec = 0;
    } else if (m.progressTime < 0 || (pos - m.progressPos).length2D() >= progressThresh) {
        m.progressPos = pos;
        m.progressTime = now;
        m.stuckSec = 0;
    } else {
        m.stuckSec = static_cast<float>(now - m.progressTime);
    }
    if (previousStuck < 1.2f && m.stuckSec >= 1.2f) {
        m.nextSearch = now;
        auto penalize = [&](uint16_t p) {
            if (p >= h.nav.polyCount) return;
            auto& cost = h.stuckPenalty[p];
            cost = std::clamp(cost + 200.f, 0.f, 600.f);
            SyncStuckPenalty(h, p);
        };
        penalize(bot.polyRef);
        if (m.len > 1) penalize(m.corridor[1]);
    }
    if (m.stuckSec >= 4) {
        TryWarp(h, bot, flags);
        m.stuckSec = 0;
        m.progressTime = -1;
        m.len = 0;
    } else if (m.stuckSec >= .4f) {
        cmd.wishVelocity = Vec3{-dir.y, dir.x, 0} * speed;
        cmd.jump = cmd.crouch = true;
    }
    const bool accepted = engine::SetBotMotorCommand(id, &cmd);
    if (accepted && !m.controlled) ++h.controlled;
    if (!accepted && m.controlled) --h.controlled;
    m.controlled = accepted;
    if (h.batch) {
        const float dist = bot.polyRef < h.nav.polyCount ? h.flow.flowDist[bot.polyRef] :
            std::numeric_limits<float>::infinity();
        h.batch->Capture(m.trace, h.tickCount, now, bot, d, m.stuckSec, dist, !inAir, cmd.wishVelocity, laser);
    }
}

void RecordEntity(int ent, DemoEventType type, std::string_view name) {
    if (!host || !demo_recorder::IsRecording()) return;
    // A killed brush may already have lost its live bounds.
    for (int i = 0; i < host->reg.objectCount; ++i) {
        const auto& obj = host->reg.objects[i];
        if (ent <= 0 || obj.entityId != ent) continue;
        demo_recorder::RecordEvent(engine::GetGameTime(), type, ent, obj.linkedPoly, obj.pos,
                                   name.empty() ? std::string_view(obj.targetname) : name);
        return;
    }
    const auto pos = (engine::GetEntityAbsMin(ent) + engine::GetEntityAbsMax(ent)) * .5f;
    demo_recorder::RecordEvent(engine::GetGameTime(), type, ent, LocatePoly(host->nav, pos), pos, name);
}
} // namespace

void OnMapStart(const std::string& cstrikeDir, const std::string& mapName) {
    OnMapEnd();
    if (!demo_recorder::IsSafeMapName(mapName)) return;
    auto h = std::make_unique<HostState>();
    if (!LoadNavMeshFile(cstrikeDir + "/addons/reze/nav/" + mapName + ".rezenav", h->nav) ||
        !h->nav.polyCount) return;
    h->cstrikeDir = cstrikeDir;
    h->mapName = mapName;
    h->profile = persistentProfile;
    h->ghostLoaded = LoadGhostFile(cstrikeDir + "/addons/reze/nav/" + mapName + ".rezeghost", h->ghost) &&
                     (!h->ghost.bspChecksum || h->ghost.bspChecksum == h->nav.bspChecksum);
    SelectGoals(*h, bsp::GetCurrent());
    BuildStaticInfluence(h->nav, h->influence);
    // Include discovered links in the incoming edge index built by InitFlowState.
    if (h->ghostLoaded) ApplyGhostToNavAndInfluence(h->ghost, h->nav, h->influence, h->reg, &h->flow);
    host = std::move(h);
    ResetRound();
    const auto s = GetStatus();
    engine::LogInfo(("[ReZE Brain] loaded " + mapName + ".rezenav polys=" + std::to_string(s.polyCount) +
        " links=" + std::to_string(s.offMeshCount) + " objs=" + std::to_string(s.objectCount) +
        " zones=" + std::to_string(s.zoneCount) + " vehicles=" + std::to_string(s.vehicleCount) +
        (s.ghostLoaded ? " ghost=1(nodes=" + std::to_string(s.ghostNodes) +
         ",links=" + std::to_string(s.ghostLinks) + ",causals=" +
         std::to_string(host->ghost.causalCount) + ")" : "")).c_str());
}

void OnMapEnd() {
    trace_ring::Stop();
    g_DisableCombatOverride = false;
    g_BypassDoorsOverride = false;
    demo_recorder::Reset();
    engine::ClearAllBotMotorCommands();
    host.reset();
    hold = false;
}

void OnRoundStartPre() { ResetRound(); }
void OnRoundStart() { ResetRound(); }

void OnPlayerDisconnect(int id) {
    if (id < 1 || id > kMaxPlayers) return;
    if (host) ClearMotor(*host, id);
    else engine::SetBotMotorCommand(id, nullptr);
}

void OnEntityUse(int ent, const char* targetname) {
    RecordEntity(ent, DemoEventType::EntityUse, targetname ? targetname : "");
    if (host && enabled) OnTriggerActivated(host->reg, host->flow, ent, targetname ? targetname : "");
}

void OnEntityBreakableDamage(int ent, float remainingHp) {
    if (host && enabled) OnBreakableDamaged(host->reg, host->flow, ent, remainingHp);
}

void OnEntityBreakableKilled(int ent) {
    RecordEntity(ent, DemoEventType::BreakableKilled, "");
    if (host && enabled) OnBreakableKilled(host->reg, host->flow, ent);
}

void SetEnabled(bool value) {
    if (enabled && !value) ResetMotors();
    enabled = value;
}

void SetHold(bool value) {
    if (!hold && value) ResetMotors();
    hold = value;
}

bool StartTrace(uint32_t seed) {
    if (!host || trace_ring::IsActive()) return false;
    auto batch = std::make_unique<TraceBatch>();
    auto& h = *host;
    if (!trace_ring::Start(h.cstrikeDir, h.mapName, h.nav.bspChecksum, seed)) return false;
    h.batch = std::move(batch);
    h.tickCount = 0;
    for (auto& m : h.motors) {
        m.trace = {};
        m.trace.prevAction = m.decision.activeAction;
        m.trace.prevStuck = m.stuckSec >= .4f;
    }
    return true;
}

bool StopTrace(std::string* path, uint64_t* written, uint64_t* dropped) {
    if (host) host->batch.reset();
    return trace_ring::Stop(path, written, dropped);
}

TraceStatus GetTraceStatus() {
    auto s = trace_ring::GetStats();
    return {s.active, s.written, s.dropped, std::move(s.path)};
}

void SetTestOverrides(bool disableCombat, bool bypassDoors) {
    const bool doorsChanged = g_BypassDoorsOverride != bypassDoors;
    g_DisableCombatOverride = disableCombat;
    g_BypassDoorsOverride = bypassDoors;
    if (doorsChanged && host) ResetRound();
}

bool IsCombatDisabled() { return g_DisableCombatOverride; }

bool StartRecording(int playerId) {
    return host && demo_recorder::Start(host->cstrikeDir, host->mapName, host->nav.bspChecksum, playerId);
}

bool StopRecording(bool save, std::string* path, uint32_t* samples) {
    return demo_recorder::Stop(save, path, samples);
}

bool SetProfile(const BrainProfile& p) {
    struct Field { float value, min, max; };
    const Field fields[] = {
        {p.retreatBias, .1f, 4}, {p.defendBias, .1f, 4}, {p.triggerBias, .1f, 4},
        {p.barrierBias, .1f, 4}, {p.vehicleBias, .1f, 4}, {p.commitBonus, .1f, 4},
        {p.congestionWeight, .1f, 4}, {p.bailoutMarginSec, 0, 4}, {p.cooldownExponent, 1, 12},
        {p.triggerRadius, 400, 4000}, {p.steerDangerHorizon, .4f, 3.5f}, {p.laserHorizonSec, .5f, 3.5f},
        {p.stuckDecayPerSec, 5, 200}, {p.combatSprintSuppress, 0, 1}
    };
    for (const auto& [value, min, max] : fields)
        if (!std::isfinite(value) || value < min || value > max) return false;
    persistentProfile = {p.retreatBias, p.defendBias, p.triggerBias, p.barrierBias, p.vehicleBias,
                         p.commitBonus, p.congestionWeight, p.bailoutMarginSec, p.cooldownExponent,
                         p.triggerRadius, p.steerDangerHorizon, p.laserHorizonSec, p.stuckDecayPerSec,
                         p.combatSprintSuppress};
    if (host) host->profile = persistentProfile;
    return true;
}

int FindNearestNavPoly(const Vec3& origin, float maxDistance) {
    if (!host || !std::isfinite(origin.x) || !std::isfinite(origin.y) || !std::isfinite(origin.z)) return -1;
    const int poly = LocatePoly(host->nav, origin);
    Vec3 center;
    if (!GetNavPolyOrigin(poly, center) || (maxDistance > 0 && origin.distTo(center) > maxDistance)) return -1;
    return poly;
}

bool GetNavPolyOrigin(int poly, Vec3& out) {
    if (!host || poly < 0 || poly >= host->nav.polyCount) return false;
    out = host->nav.polys[poly].center;
    return true;
}

BrainStatus GetStatus() {
    if (!host) return {enabled};
    const auto& n = host->nav;
    BrainStatus status{enabled, enabled && !hold, true, n.polyCount, n.offMeshCount, host->reg.objectCount,
            host->reg.zoneCount, n.vehicleCount, host->controlled, host->lastTickUs};
    if (host->ghostLoaded) {
        status.ghostLoaded = true;
        status.ghostNodes = host->ghost.nodeCount;
        status.ghostLinks = host->ghost.linkCount;
    }
    status.recording = demo_recorder::IsRecording();
    status.recordedSamples = demo_recorder::SampleCount();
    return status;
}

void Tick(double now) {
    if (!host || !std::isfinite(now)) return;
    if (demo_recorder::IsRecording()) demo_recorder::Sample(now, &host->nav);
    if (!enabled || hold) return;
    auto& h = *host;
    if (now < h.lastSlowTick || now < h.lastTick) ResetMotors();
    const auto start = std::chrono::steady_clock::now();
    h.lastTick = now;
    if (h.batch) ++h.tickCount;
    UpdateFlowIncremental(h.nav, h.flow, kDirtyBudgetPerTick);
    if (h.lastSlowTick < 0 || now - h.lastSlowTick >= kSlowInterval) {
        Think(h, h.lastSlowTick < 0 ? 0.f : static_cast<float>(now - h.lastSlowTick));
        h.lastSlowTick = now;
    }
    lasers::ActiveLaserSnapshot snapshots[16];
    LaserObstacle obstacles[16];
    const auto count = lasers::CopyActiveSnapshots(snapshots, std::size(snapshots));
    for (size_t i = 0; i < count; ++i) {
        const auto& l = snapshots[i];
        obstacles[i] = {l.start, l.end, l.velocity, l.radius, l.halfHeight};
    }
    for (int i = 1; i <= TraceBatch::kBucketSize; ++i)
        Drive(h, h.bucket * TraceBatch::kBucketSize + i, now, obstacles, count);
    h.bucket = (h.bucket + 1) % 8;
    h.lastTickUs = std::chrono::duration<double, std::micro>(std::chrono::steady_clock::now() - start).count();
    if (h.batch) h.batch->Flush(h.tickCount, h.lastTickUs);
}

} // namespace reze::bot_brain

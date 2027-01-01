#include "engine_api.h"
#include "breakable_probe.h"
#include "demo_recorder.h"
#include "ghost_io.h"
#include "iaus.h"
#include "influence.h"
#include "nav_flow.h"
#include "nav_io.h"
#include "smart_objects.h"
#include "steering.h"
#include "trace_capture.h"
#include "traversal_fsm.h"

#include <algorithm>
#include <array>
#include <bit>
#include <chrono>
#include <cctype>
#include <cmath>
#include <limits>
#include <memory>
#include <string_view>
#include <vector>

namespace reze::bot_brain {
namespace {

constexpr int kInWater = 1 << 4, kDucking = 1 << 14, kOnGround = 1 << 9;
constexpr double kSlowInterval = 0.125;
constexpr int kZombieTeam = static_cast<int>(CsTeam::Terrorist);

struct MotorState {
    ActionPrimitive lastAction = ActionPrimitive::Run;
    BotDecisionState decision{};
    uint16_t corridor[kCorridorCap]{};
    uint16_t corridorLinks[kCorridorCap]{};
    TraversalState traversal{};
    Vec3 prevSteerDir{};
    int8_t unstuckSide = 1;
    double lastUnstuckFlip = -1, lastDriveTime = -1;
    uint32_t motorSeq = 0;
    size_t len = 0;
    uint16_t destination = kInvalidPoly;
    double nextSearch = 0;
    Vec3 progressPos{};
    double progressTime = -1;
    StuckAnchor stuckAnchor{};
    uint16_t failedLinkId = kInvalidLink; double failedLinkUntil = -1.0;
    float stuckSec = 0;
    float lastZombieDelta = 10000.f;
    bool controlled = false, jumpNeedsCrouch = false, searched = false;
    int team = 0;
    TraceMotor trace{};
    TraceAssignment assignment{};

    MotorState() { ClearPath(); }
    void ClearPath() { len = 0; std::fill_n(corridorLinks, kCorridorCap, kInvalidLink); }
};

struct HostState {
    std::string cstrikeDir, mapName;
    GhostGraphData ghost;
    bool ghostLoaded = false;
    IausProfile profile{};
    NavMeshData nav;
    uint32_t navHash = 0;
    NavMeshFlowSoA flow;
    std::array<float, kMaxPolys> stuckPenalty{};
    NavInfluenceSoA influence;
    SmartObjectRegistry reg;
    uint16_t goals[kMaxPolys]{}, route[kMaxPolys]{}, routeLinks[kMaxPolys]{};
    size_t goalCount = 0;
    MotorState motors[kMaxPlayers + 1]{};
    BotAgentView agents[kMaxPlayers]{};
    size_t count = 0;
    double lastTick = -1, lastSlowTick = -1, lastTickUs = 0;
    int bucket = 0;
    double traceStartTime = -1.0;
    uint32_t lastTraceTickMs = 0;
    std::unique_ptr<TraceBatch> batch;
    uint32_t controlledMask = 0;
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

uint32_t TraceTickMs(HostState& h, double now) {
    const double start = h.traceStartTime >= 0.0 ? h.traceStartTime : now;
    const auto ms = std::clamp((now - start) * 1000.0, 0.0, double(UINT32_MAX));
    h.lastTraceTickMs = std::max(h.lastTraceTickMs, static_cast<uint32_t>(std::llround(ms)));
    return h.lastTraceTickMs;
}

void ClearMotor(HostState& h, int id, int team = 0) {
    auto& m = h.motors[id];
    if (h.batch && m.team != 0 && m.team != team && team == kZombieTeam)
        h.batch->InfectionOrDeath(TraceTickMs(h, engine::GetGameTime()), id, true);
    h.controlledMask &= ~(1u << (id - 1));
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
    h.controlledMask = 0;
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
        constexpr uint16_t blocked = BlockedDoor | BlockedBreakable | PendingBridge;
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

void Penalize(HostState& h, uint16_t p, float amount) {
    if (p >= h.nav.polyCount) return;
    h.stuckPenalty[p] = std::min(h.stuckPenalty[p] + amount, 600.f);
    SyncStuckPenalty(h, p);
}

uint32_t ReleasedZoneMask(const HostState& h) {
    static_assert(kMaxSmartZones <= 32);
    if (!demo_recorder::IsRecording()) return 0;
    uint32_t mask = 0;
    for (int i = 0; i < h.reg.zoneCount; ++i)
        if (h.reg.zones[i].released) mask |= 1u << i;
    return mask;
}

void EmitReleasedZones(const HostState& h, uint32_t prevReleasedMask) {
    if (!demo_recorder::IsRecording()) return;
    for (int i = 0; i < h.reg.zoneCount; ++i) {
        const auto& z = h.reg.zones[i];
        if (!z.released || (prevReleasedMask & (1u << i)) || z.doorPoly >= h.nav.polyCount) continue;
        demo_recorder::RecordEvent(engine::GetGameTime(), DemoEventType::DoorUnblocked, 0,
                                   z.doorPoly, h.nav.polys[z.doorPoly].center, {});
    }
}

void RecordEntity(int ent, DemoEventType type, std::string_view name);

// Publish one laser snapshot to the motor bucket even between tactical auctions.
size_t Think(HostState& h, double now, LaserObstacle (&obs)[16], bool& ranSlowThink) {
    ranSlowThink = false;
    lasers::ActiveLaserSnapshot snaps[16];
    const auto lCount = lasers::CopyActiveSnapshots(snaps, std::size(snaps));
    for (size_t i = 0; i < lCount; ++i) {
        const auto& l = snaps[i];
        obs[i] = {l.start, l.end, l.velocity, l.radius, l.halfHeight};
    }
    if (h.lastSlowTick >= 0 && now - h.lastSlowTick < kSlowInterval) return lCount;
    ranSlowThink = true;
    const float dt = h.lastSlowTick < 0 ? 0.f : static_cast<float>(now - h.lastSlowTick);
    h.lastSlowTick = now;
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
        ctx = {engine::IsPlayerBot(id) ? id : -1, team == kZombieTeam, false, pos, vel, p};
        ctx.flowDist = p < h.nav.polyCount ? h.flow.flowDist[p] : std::numeric_limits<float>::infinity();
        if (ctx.id < 0) continue;
        const float hp = engine::GetPlayerHealth(id);
        const float maxHp = std::max(1.f, engine::GetPlayerMaxHealth(id));
        ctx.healthFrac = std::isfinite(hp) ? std::clamp(hp / maxHp, 0.f, 1.f) : 1.f;
        ctx.isFrozen = engine::GetPlayerMaxSpeed(id) <= 10.f;
        const auto ld = EvaluateLaserAvoidance(pos, vel, obs, lCount, kDefaultGravity, h.profile.laserHorizonSec);
        if (ld.action == LaserAction::CrouchSafe) ctx.nearestLaserThreat = .5f;
        else if (ld.action != LaserAction::None && ld.action != LaserAction::StandSafe)
            ctx.nearestLaserThreat = std::clamp(1.f - ld.tEnter / std::max(.1f, h.profile.laserHorizonSec), .25f, 1.f);
        auto& m = h.motors[id];
        if (m.team != team) ClearMotor(h, id, team);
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
    const auto prevReleasedMask = ReleasedZoneMask(h);
    for (int i = 0; i < h.reg.objectCount; ++i) {
        const auto& obj = h.reg.objects[i];
        if (obj.activityTag != ShootBarrier || !(obj.flags & Active) || obj.entityId <= 0) continue;
        const float hp = engine::GetEntityHealth(obj.entityId);
        const int solid = engine::GetEntitySolid(obj.entityId);
        if (hp <= 0.f || solid == 0) {
            if (h.batch) h.batch->StageTriggerFired(TraceTickMs(h, now), obj.entityId, true);
            RecordEntity(obj.entityId, DemoEventType::BreakableKilled, "");
            OnBreakableKilled(h.reg, h.flow, obj.entityId);
            EmitReleasedZones(h, prevReleasedMask);
        } else if (hp < obj.health) {
            OnBreakableDamaged(h.reg, h.flow, obj.entityId, hp);
        }
    }
    TickSmartZones(h.reg, h.flow, dt);
    EmitReleasedZones(h, prevReleasedMask);
    UpdateInfluenceMaps(h.nav, h.flow, h.agents, h.count, kZombieTeam, h.influence);
    bool hasZone = false;
    float zoneMin = std::numeric_limits<float>::infinity();
    float zoneMax = -std::numeric_limits<float>::infinity();
    for (int i = 0; i < h.reg.zoneCount; ++i) {
        const auto& z = h.reg.zones[i];
        if (z.active && !z.released) {
            hasZone = true;
            const float base = z.doorPoly < h.nav.polyCount && std::isfinite(h.flow.flowDist[z.doorPoly])
                ? h.flow.flowDist[z.doorPoly] : z.flowMin;
            zoneMin = std::min(zoneMin, base); zoneMax = std::max(zoneMax, base + std::max(0.f, z.flowMax - z.flowMin));
        }
    }
    if (hasZone) {
        ComputeHoldDesirability(h.nav, h.flow, zoneMin, zoneMax, h.influence);
    }
    RunSlotAuction(h.nav, h.flow, h.influence, h.reg, contexts, h.count, dt, states, &h.profile);
    for (size_t i = 0; i < h.count; ++i) {
        if (contexts[i].id <= 0) continue;
        auto& m = h.motors[contexts[i].id];
        m.decision = states[i];
        m.assignment.Assign(m.decision.assignedObjectIdx, h.lastTick);
    }
    return lCount;
}

Vec3 Plan(HostState& h, MotorState& m, Vec3 pos, uint16_t p, double now, bool& astarBudget) {
    const auto& d = m.decision;
    const bool directed = d.activeAction != BotActionId::RetreatFlow && d.goalPoly < h.nav.polyCount;
    const bool detour = d.activeAction == BotActionId::RetreatFlow &&
        ShouldUseRetreatDetour(h.nav, h.flow.polyFlags.data(), p, h.flow.nextPoly[p], d.goalPoly);
    const auto goal = directed ? d.goalPoly : h.goals[0];
    const Vec3 target = directed ? d.goalPos : h.nav.polys[goal].center;
    auto* path = m.corridor;
    m.len = AdvanceCorridor(h.nav, path, m.len, pos, m.corridorLinks);
    if (!m.len || path[0] != p || goal != m.destination) {
        m.ClearPath();
        m.nextSearch = 0;
        m.destination = goal;
    }
    const bool stuck = m.stuckSec >= 1.2f;
    if (!detour && m.len && m.searched && (now < m.nextSearch || !astarBudget)) {
        const auto tail = path[m.len-1];
        if (tail == goal) return target;
        if (m.len > 1) return h.nav.polys[tail].center;
    }
    m.searched = false;
    path[0] = p;
    m.len = 1;
    if (detour) {
        // IAUS picked a safe neighbor instead of the flow's blocked first edge.
        m.corridorLinks[0] = kInvalidLink;
        path[m.len++] = d.goalPoly;
    }
    bool stoppedAtSpan = false;
    while (m.len <= 16 && (!directed || path[m.len-1] != goal)) {
        const auto next = h.flow.nextPoly[path[m.len-1]];
        if (next >= h.nav.polyCount || next == path[m.len-1] || (detour && next == p)) break;
        if (IsLockedZoneSpan(h.reg, next) && !IsLockedZoneSpan(h.reg, p)) { stoppedAtSpan = true; break; }
        m.corridorLinks[m.len-1] = h.flow.nextLink[path[m.len-1]];
        path[m.len++] = next;
    }
    m.corridorLinks[m.len-1] = kInvalidLink;
    const auto tail = path[m.len-1];
    const bool flowAdvancing = IsFlowAdvancingToTarget(
        m.len, h.flow.isGoal[goal] != 0, d.activeAction == BotActionId::ChaseOrFlank,
        h.flow.flowDist[p], h.flow.flowDist[tail], h.flow.flowDist[goal]);
    const bool incomplete = directed ? (tail != goal && !flowAdvancing)
                                     : (m.len == 1 && !h.flow.isGoal[p]);
    if (!detour && (stuck || incomplete) && now >= m.nextSearch && astarBudget && !(stoppedAtSpan && !directed)) {
        astarBudget = false;
        // A* writes a link for every polygon, even when the motor keeps just a prefix.
        auto* links = h.nav.polyCount <= kCorridorCap ? m.corridorLinks : h.routeLinks;
        const auto len = FindPathCrossingPoint(h.nav, h.flow, pos, h.nav.polys[goal].center,
                                               Passable, h.route, h.nav.polyCount, 1.05f, links);
        m.nextSearch = now + (len ? 1.0 : 1.5);
        if (len) {
            m.searched = true;
            m.len = std::min<size_t>(len, kCorridorCap);
            std::copy_n(h.route, m.len, path);
            if (links != m.corridorLinks) std::copy_n(links, m.len-1, m.corridorLinks);
            m.corridorLinks[m.len-1] = kInvalidLink;
            return len == m.len ? target : h.nav.polys[path[m.len-1]].center;
        }
    }
    return directed && tail == goal ? target : h.nav.polys[tail].center;
}

Vec3 Steer(HostState& h, MotorState& m, const BotAgentView& bot, Vec3 target, bool& reachedGoal) {
    size_t len = m.len;
    for (size_t i = 1; i < len; ++i) {
        const auto a = m.corridor[i-1], b = m.corridor[i], id = m.corridorLinks[i-1];
        const auto& p = h.nav.polys[a];
        if (id == kInvalidLink && std::find(p.neighbors, p.neighbors+p.vertCount, b) != p.neighbors+p.vertCount)
            continue;
        const auto link = CorridorLink(h.nav, a, b, id);
        if (!link.valid) return {};
        len = i;
        target = i == 1 && bot.pos.distTo(link.start) <= std::max(kPlayerRadius, link.radius)
                 ? link.end : link.start;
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
                            h.profile.steerDangerHorizon, m.prevSteerDir, m.corridor, len);
    if (steer.direction.lengthSq() > 0) m.prevSteerDir = steer.direction;
    reachedGoal = funnel.reachedGoal;
    if (h.batch) {
        m.trace.lastSteerDivDeg = steer.steerDivDeg;
        m.trace.lastMaxDanger = steer.maxDanger;
        m.trace.lastPeakInterest = steer.peakInterest;
        m.trace.lastUnmasked = steer.unmaskedSectors;
    }
    return funnel.reachedGoal ? Vec3{} : steer.direction;
}

bool TryWarp(const HostState& h, const BotAgentView& bot, int flags) {
    const auto center = engine::GetPlayerOrigin(bot.id);
    const Vec3 offset{0, 0, CenterHeight(flags) - 2};
    const auto hiddenFromHumans = [&](Vec3 pt, bool ignoreBotHit) {
        for (int hid = 1; hid <= kMaxPlayers; ++hid) {
            if (hid == bot.id || !Alive(hid) || engine::IsPlayerBot(hid)) continue;
            const auto eye = engine::GetPlayerOrigin(hid) + engine::GetPlayerViewOfs(hid);
            for (const auto p : {pt, pt + offset, pt - offset}) {
                const auto tr = engine::TraceLine(eye, p, hid, true);
                if (!(tr.fraction < 1) || (ignoreBotHit && tr.hitEnt == bot.id) || tr.startSolid || tr.allSolid)
                    return false;
            }
        }
        return true;
    };
    if (!hiddenFromHumans(center, true)) return false;
    float best = std::numeric_limits<float>::infinity();
    Vec3 bestGoal{};
    bool found = false;
    const auto tryPoly = [&](uint16_t cp, float d) {
        if (cp >= h.nav.polyCount || d >= best || !(h.flow.polyFlags[cp] & Passable) ||
            (h.flow.polyFlags[cp] & (LethalHazard | BlockedDoor | BlockedBreakable))) return false;
        const auto goal = h.nav.polys[cp].center + Vec3{0, 0, CenterHeight(flags)};
        if (!engine::IsHullVacant(goal, (flags & kDucking) != 0, bot.id) || !hiddenFromHumans(goal, false))
            return false;
        best = d; bestGoal = goal; found = true;
        return true;
    };
    for (int id = 1; id <= kMaxPlayers; ++id) {
        if (id == bot.id || !Alive(id) || static_cast<int>(engine::GetPlayerTeam(id)) != bot.team) continue;
        const auto origin = engine::GetPlayerOrigin(id);
        const auto p = LocatePoly(h.nav, Feet(id, engine::GetPlayerFlags(id)));
        const float d = (center - origin).lengthSq();
        if (p >= h.nav.polyCount || d >= best || tryPoly(p, d)) continue;
        const auto& poly = h.nav.polys[p];
        for (int e = 0; e < poly.vertCount; ++e) {
            if (tryPoly(poly.neighbors[e], d)) break;
        }
    }
    if (!found) return false;
    engine::SetPlayerOrigin(bot.id, bestGoal);
    return true;
}

void Drive(HostState& h, int id, double now, const LaserObstacle* obstacles, size_t count, bool& astarBudget) {
    auto& m = h.motors[id];
    const bool alive = Alive(id);
    if (!alive || !engine::IsPlayerBot(id)) {
        if (h.batch && !alive && m.controlled) h.batch->InfectionOrDeath(TraceTickMs(h, now), id, false);
        if (m.controlled || m.team) ClearMotor(h, id);
        return;
    }
    const int flags = engine::GetPlayerFlags(id);
    const auto pos = Feet(id, flags);
    const auto vel = engine::GetPlayerVelocity(id);
    const int team = static_cast<int>(engine::GetPlayerTeam(id));
    if (!FinitePosition(pos) || !FinitePosition(vel) || team != m.team) {
        ClearMotor(h, id, team);
        return;
    }
    const float dt = m.lastDriveTime < 0 ? 0.f : float(std::clamp(now - m.lastDriveTime, 0., .1));
    m.lastDriveTime = now;
    engine::BotMotorAck ack;
    const bool confirmed = engine::GetBotMotorAck(id, ack) && ack.timestamp != 0;
    const bool inAir = confirmed ? !ack.onGround : !(flags & kOnGround);
    const bool onLadder = engine::GetEntityMoveType(id) == 5;
    const bool rawInWater = (confirmed && ack.waterLevel >= 1) || (flags & kInWater);
    const auto support = LocatePoly(h.nav, pos, rawInWater ? 512.f : 96.f);
    const bool polyWater = support < h.nav.polyCount && h.nav.polys[support].area == uint8_t(PolyArea::Water);
    const bool inWater = (confirmed && ack.waterLevel >= 2) || (flags & kInWater) ||
                         (polyWater && (!confirmed || ack.waterLevel >= 1));
    const bool submerged = confirmed && ack.waterLevel >= 3;
    BotAgentView bot{id, pos, vel, support, team};
    auto& traversal = m.traversal;
    if (inAir && support == kInvalidPoly) {
        if (traversal.active)
            bot.polyRef = (pos-traversal.end).length2D() < (pos-traversal.start).length2D()
                          ? traversal.endPoly : traversal.startPoly;
        else if (vel.z < -100.f) bot.polyRef = LocatePoly(h.nav, pos, 768.f);
    }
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
    if (h.batch) {
        m.trace.lastSteerDivDeg = m.trace.lastMaxDanger = m.trace.lastPeakInterest = 0;
        m.trace.lastUnmasked = 0;
    }
    bool reachedGoal = false;
    if (!traversal.active && bot.polyRef < h.nav.polyCount) {
        const Vec3 target = Plan(h, m, pos, bot.polyRef, now, astarBudget);
        const auto up = FindUpcomingTraversalLink(h.nav, m.corridor, m.corridorLinks, m.len, pos);
        if (CanStartOffMeshLink(up.type, support, onLadder, inAir, inWater, up.endPoly < h.nav.polyCount && (h.flow.polyFlags[up.endPoly] & PendingBridge) != 0) && up.InRange(pos) && !IsLinkOnCooldown(up.linkId, m.failedLinkId, now, m.failedLinkUntil))
            StartTraversal(traversal, up, inWater);
        else {
            cmd.wishVelocity = Steer(h, m, bot, target, reachedGoal) * speed;
            cmd.jump = inWater && (submerged || (m.len > 1 && h.nav.polys[m.corridor[1]].center.z > pos.z + 8.f));
        }
    }
    if (traversal.active) {
        const auto start = traversal.startPoly, end = traversal.endPoly, linkId = traversal.linkId;
        // A projected airborne poly is useful for tracking but cannot certify support.
        const auto step = StepTraversalFsm(traversal, {pos, vel, support, !inAir, inWater,
                                                       speed, dt, m.motorSeq + 1, onLadder, submerged});
        if (step.hasSeq) m.motorSeq = step.seq;
        cmd.seq = traversal.armSeq;
        cmd.wishVelocity = step.wishVelocity;
        cmd.jump = step.jump;
        cmd.crouch = step.crouch;
        if (step.hasAimPos) {
            cmd.hasAimPos = true;
            cmd.allowCombatAim = false;
            cmd.aimPos = step.aimPos;
        }
        if (step.failed) {
            Penalize(h, start, 150);
            Penalize(h, end, 150);
            m.failedLinkId = linkId; m.failedLinkUntil = now + 1.5;
            m.nextSearch = now;
        }
        if (step.failed || step.succeeded) {
            if (h.batch) h.batch->LinkTraverse(TraceTickMs(h, now), bot, linkId, step.failed);
            m.ClearPath();
        }
    }
    const auto laser = EvaluateLaserAvoidance(pos, vel, obstacles, count, kDefaultGravity, h.profile.laserHorizonSec);
    if (laser.action == LaserAction::EvadeLateral) cmd.wishVelocity = laser.evadeDir * speed;
    if (laser.action == LaserAction::CrouchJump && laser.tJumpMin <= .05f && laser.tJumpMax >= -.05f) {
        cmd.jump = true;
        m.jumpNeedsCrouch = true;
    }
    bool approachingLow = false;
    if (m.len > 1 && m.corridor[1] < h.nav.polyCount && (h.nav.polys[m.corridor[1]].flags & CrouchOnly)) {
        const auto nextPoly = m.corridor[1];
        if (bot.polyRef >= h.nav.polyCount) {
            approachingLow = traversal.active && inAir;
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
    const bool standingRunup = traversal.active && !traversal.needsCrouch && !inAir &&
                               traversal.type != OffMeshType::Ladder;
    const bool lowPassage = !ShouldReleaseCrouchForUpwardJump(traversal.active, traversal.type, inAir, traversal.start.z, traversal.end.z) &&
        ((bot.polyRef < h.nav.polyCount && (h.nav.polys[bot.polyRef].flags & CrouchOnly)) ||
         (approachingLow && !standingRunup));
    cmd.crouch |= lowPassage || laser.action == LaserAction::CrouchSafe || (inAir && m.jumpNeedsCrouch);
    const bool ladderActive = traversal.active && traversal.type == OffMeshType::Ladder;
    bool shootingLadderHatch = false;
    if (ladderActive && traversal.end.z > traversal.start.z &&
        pos.z < traversal.end.z - 24.f && vel.z < 20.f) {
        Vec3 hatchAim{};
        if (ProbeLadderBlockingBreakable(id, cmd.wishVelocity, hatchAim)) {
            if (HasLowerIdOverlappingTeammate(id, team, pos)) {
                cmd.hasAimPos = true; cmd.allowCombatAim = false;
                ComputeLadderHatchYield(pos, traversal.start, traversal.end, onLadder, speed, cmd.aimPos, cmd.wishVelocity);
                cmd.fire = false;
                shootingLadderHatch = true;
                traversal.totalTimeSec = std::max(0.f, traversal.totalTimeSec - dt * 0.9f);
            } else {
                cmd.hasAimPos = true; cmd.allowCombatAim = false; cmd.aimPos = hatchAim;
                cmd.fire = shootingLadderHatch = true;
                traversal.totalTimeSec = std::max(0.f, traversal.totalTimeSec - dt * 0.75f);
            }
        }
    }
    const auto& d = m.decision;
    bool touchOnly = false;
    bool holdingForUse = false;
    if (!ladderActive && d.assignedObjectIdx >= 0 && d.assignedObjectIdx < h.reg.objectCount &&
        (d.activeAction == BotActionId::PressTrigger || d.activeAction == BotActionId::ShootBarrier)) {
        const auto& obj = h.reg.objects[d.assignedObjectIdx];
        if ((obj.flags & Active) && FinitePosition(obj.pos)) {
            touchOnly = (obj.flags & RequiresTouch) && !(obj.flags & (RequiresUse | RequiresShoot));
            if (touchOnly) {
                if (!traversal.active && laser.action != LaserAction::EvadeLateral &&
                    (obj.pos - pos).length2D() <= 96.f) {
                    Vec3 toward = obj.pos - pos;
                    toward.z = 0;
                    cmd.wishVelocity = toward.normalized() * speed;
                }
            } else {
                cmd.hasAimPos = true;
                cmd.allowCombatAim = false;
                cmd.aimPos = obj.pos;
                const auto origin = engine::GetPlayerOrigin(id);
                const auto dist = origin.distTo(obj.pos);
                const bool shoot = (obj.flags & RequiresShoot) || d.activeAction == BotActionId::ShootBarrier;
                const bool use = (obj.flags & RequiresUse) ||
                                 (!(obj.flags & RequiresTouch) && d.activeAction == BotActionId::PressTrigger);
                if (shoot && dist <= 900) {
                    const auto eye = origin + engine::GetPlayerViewOfs(id);
                    const auto tr = engine::TraceLine(eye, obj.pos, id, true);
                    cmd.fire = !tr.startSolid && !tr.allSolid &&
                               (obj.entityId >= 0 ? tr.hitEnt == obj.entityId : tr.fraction >= .99f);
                }
                cmd.use = use && dist <= 72 && (static_cast<int>(h.lastTick * 20.0) & 1) == 0;
                if (!traversal.active && laser.action == LaserAction::None && ShouldHoldForUseTrigger(use, dist, m.stuckSec)) {
                    holdingForUse = true;
                    cmd.wishVelocity = UseTriggerStandoffWish(pos, obj.pos, vel, dist, speed);
                    cmd.jump = false;
                }
            }
        } else if (ShouldHoldAfterUseTrigger((obj.flags & Completed) && (obj.flags & RequiresUse),
                                             FinitePosition(obj.pos), traversal.active, laser.action == LaserAction::None)) {
            holdingForUse = true; cmd.wishVelocity = UseTriggerStandoffWish(pos, obj.pos, vel, 0.f, speed); cmd.jump = false;
        }
    }
    if (!ladderActive && h.ghostLoaded && m.len > 1 && bot.polyRef < h.nav.polyCount) {
        float confidence = 0;
        const auto hint = QueryGhostEdgeAction(h.ghost, bot.polyRef, m.corridor[1], m.lastAction, &confidence);
        if (confidence >= .65f) {
            m.lastAction = hint;
            if (hint == ActionPrimitive::Use && !touchOnly && !cmd.hasAimPos) cmd.use = true;
            if (!traversal.active && !inAir && laser.action == LaserAction::None) {
                if (hint == ActionPrimitive::Jump || hint == ActionPrimitive::CrouchJump) cmd.jump = true;
                if (hint == ActionPrimitive::CrouchJump) m.jumpNeedsCrouch = true;
            }
        }
    }
    // A bot outside the baked mesh can still recover onto a nearby passable poly, or yield to YaPB.
    if (bot.polyRef >= h.nav.polyCount && !traversal.active && !holdingForUse &&
        laser.action != LaserAction::EvadeLateral) {
        const auto rec = LocateNearestRecoverPoly(h.nav, h.flow.polyFlags.data(), pos);
        if (rec < h.nav.polyCount) {
            if (!cmd.jump && cmd.wishVelocity.length2D() <= 10.f) {
                Vec3 toward = h.nav.polys[rec].center - pos;
                toward.z = 0;
                cmd.wishVelocity = (toward.lengthSq() > 1e-4f ? toward.normalized() : Vec3{}) * speed;
                if (!inAir && h.nav.polys[rec].center.z > pos.z + kStepHeight) cmd.jump = cmd.crouch = true;
            }
        } else if (!cmd.hasAimPos && !cmd.jump && !cmd.crouch) {
            if (m.controlled) ClearMotor(h, id);
            return;
        }
    }
    if (!traversal.active && laser.action == LaserAction::None &&
        ((d.activeAction == BotActionId::BoardVehicle &&
          ((FinitePosition(d.goalPos) && (d.goalPos - pos).length2D() <= 64.f) ||
           (bot.polyRef < h.nav.polyCount && h.flow.isGoal[bot.polyRef]))) ||
         (d.activeAction == BotActionId::RetreatFlow && bot.polyRef < h.nav.polyCount && h.flow.isGoal[bot.polyRef]))) {
        cmd.wishVelocity = {};
        cmd.jump = false; if (h.batch) m.trace.lastSteerDivDeg = 0;
        reachedGoal = true;
    }
    Vec3 yieldWish{};
    const bool yieldingForTrigger = !traversal.active && laser.action != LaserAction::EvadeLateral &&
        UseTriggerYieldWish(h.reg, d.activeAction, pos, vel, cmd.wishVelocity, speed, yieldWish);
    const bool waitingForBridge = !traversal.active && laser.action != LaserAction::EvadeLateral &&
        ApproachingPendingBridge(h.nav, h.flow.polyFlags.data(), bot.polyRef, m.corridor, m.len, pos, cmd.wishVelocity, vel);
    const bool holdingForShot = !traversal.active && laser.action == LaserAction::None && d.activeAction == BotActionId::ShootBarrier && cmd.fire;
    if (waitingForBridge || holdingForShot || yieldingForTrigger) {
        cmd.wishVelocity = SelectHoldWish(holdingForShot, yieldingForTrigger, yieldWish, vel, speed);
        cmd.jump = false; if (h.batch) m.trace.lastSteerDivDeg = 0;
        m.stuckSec = 0;
        m.progressTime = now; ResetStuckAnchor(m.stuckAnchor);
    }
    const float previousStuck = m.stuckSec;
    const bool resetAnchor = speed <= 10.f || traversal.phase == TraversalPhase::AirControl || traversal.phase == TraversalPhase::ConfirmTakeoff || shootingLadderHatch || ((d.activeAction == BotActionId::DefendChoke || reachedGoal) && cmd.wishVelocity.length2D() <= 80);
    const bool resetProgress = resetAnchor || (traversal.phase == TraversalPhase::LadderClimb && std::abs(vel.z) >= 20.f) || (inAir && std::abs(vel.z) >= 20.f && m.stuckSec < .4f);
    const bool allowAnchorEscalate = !holdingForUse && !waitingForBridge && !holdingForShot && !yieldingForTrigger && !traversal.active;
    const float curFlow = bot.polyRef < h.nav.polyCount ? h.flow.flowDist[bot.polyRef] : std::numeric_limits<float>::infinity();
    UpdateStuckProgress(pos, now, StuckProgressThreshold(cmd.wishVelocity.length2D(), (flags & kDucking) || cmd.crouch, m.stuckSec, lowPassage), resetProgress, resetAnchor, allowAnchorEscalate, m.progressPos, m.progressTime, m.stuckSec, m.stuckAnchor, curFlow, d.activeAction == BotActionId::RetreatFlow);
    if (previousStuck < 1.2f && m.stuckSec >= 1.2f) {
        m.nextSearch = now;
        Penalize(h, bot.polyRef, 200);
        if (m.len > 1) Penalize(h, m.corridor[1], 200);
    }
    if (m.stuckSec < .4f) m.lastUnstuckFlip = -1;
    // Rate-limit visibility traces and retries after a refused warp to the side-change cadence.
    const bool offMesh = bot.polyRef >= h.nav.polyCount;
    const bool wantWarp = ShouldTryWarp(m.stuckSec, offMesh, inAir, inWater, vel);
    if (wantWarp && (!ShouldTryWarp(previousStuck, offMesh, inAir, inWater, vel) || now - m.lastUnstuckFlip >= .6)) {
        m.ClearPath();
        if (TryWarp(h, bot, flags)) {
            traversal = {};
            m.stuckSec = 0;
            m.progressTime = m.lastUnstuckFlip = -1; ResetStuckAnchor(m.stuckAnchor);
        } else {
            m.unstuckSide = -m.unstuckSide;
            m.lastUnstuckFlip = m.nextSearch = now;
            Penalize(h, bot.polyRef, 200);
        }
    }
    bool shootingBlockingBreakable = false;
    if (!ladderActive && !cmd.fire && m.stuckSec >= .2f && cmd.wishVelocity.length2D() > 10.f) {
        Vec3 blockAim{};
        if (ProbeStuckBreakable(id, cmd.wishVelocity, lowPassage, blockAim)) {
            cmd.hasAimPos = true; cmd.allowCombatAim = false; cmd.aimPos = blockAim;
            cmd.fire = shootingBlockingBreakable = true;
        }
    }
    if (!holdingForUse && ShouldApplyStuckRecovery(m.stuckSec, vel, cmd.wishVelocity) && !(shootingBlockingBreakable && m.stuckSec < 2.5f) && !ShouldSuppressTraversalStuckRecovery(traversal.active, traversal.phase == TraversalPhase::AirControl || traversal.phase == TraversalPhase::ConfirmTakeoff, traversal.totalTimeSec)) {
        const bool preserveHeading = ShouldPreserveRecoveryHeading(h.nav, bot.polyRef, m.stuckSec, cmd.wishVelocity.length2D());
        if (!preserveHeading)
            cmd.wishVelocity = RecoveryDirection(h.nav, bot, cmd.wishVelocity.normalized(), m.stuckSec,
                                                 now, m.unstuckSide, m.lastUnstuckFlip) * speed;
        ApplyStuckJumpCrouch(inWater, inAir, cmd.jump, cmd.crouch, (!preserveHeading && HasDropoffBorder(h.nav, bot.polyRef)) || ladderActive);
    }
    const bool accepted = engine::SetBotMotorCommand(id, &cmd);
    const uint32_t bit = 1u << (id - 1);
    if (accepted) h.controlledMask |= bit;
    else h.controlledMask &= ~bit;
    m.controlled = accepted;
    if (h.batch) {
        const float dist = bot.polyRef < h.nav.polyCount ? h.flow.flowDist[bot.polyRef] :
            std::numeric_limits<float>::infinity();
        const auto idx = d.assignedObjectIdx;
        const bool interactive = d.activeAction == BotActionId::PressTrigger ||
                                 d.activeAction == BotActionId::ShootBarrier;
        if (interactive && idx >= 0 && idx < h.reg.objectCount && (h.reg.objects[idx].flags & Active))
            h.batch->SoInteract(TraceTickMs(h, now), bot, m.assignment, now,
                accepted && (cmd.use || cmd.fire || (touchOnly && pos.distTo(h.reg.objects[idx].pos) <= 64.f)),
                pos.distTo(h.reg.objects[idx].pos), speed <= 10.f,
                CorridorPathDist(h.nav, m.corridor, m.len, pos, d.goalPoly, h.reg.objects[idx].pos));
        h.batch->Capture(m.trace, TraceTickMs(h, now), now, bot, d, m.stuckSec, dist, !inAir, cmd.wishVelocity,
                         laser, traversal.active ? traversal.linkId : kInvalidLink, &ack, inWater);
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
    h->navHash = ComputeNavHash(h->nav);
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
    ResetMotors();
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

static bool MatchName(const SmartObject& o, std::string_view name) {
    if (name.empty() || name.size() >= sizeof(o.targetname) || o.targetname[name.size()]) return false;
    for (size_t i = 0; i < name.size(); ++i)
        if (!o.targetname[i] || std::tolower(static_cast<unsigned char>(name[i])) !=
            std::tolower(static_cast<unsigned char>(o.targetname[i]))) return false;
    return true;
}

void OnEntityTouch(int ent, const char* targetname) {
    if (!host || !enabled) return;
    const std::string_view name = targetname ? targetname : "";
    for (int i = 0; i < host->reg.objectCount; ++i) {
        const auto& obj = host->reg.objects[i];
        if (obj.activityTag != PressTrigger || !(obj.flags & Active) || !(obj.flags & RequiresTouch)) continue;
        const bool matched = obj.entityId >= 0 ? ent == obj.entityId : MatchName(obj, name);
        if (!matched) continue;
        if (host->batch) host->batch->StageTriggerFired(TraceTickMs(*host, engine::GetGameTime()), ent, false);
        RecordEntity(ent, DemoEventType::EntityUse, name);
        const auto prevReleasedMask = ReleasedZoneMask(*host);
        OnTriggerActivated(host->reg, host->flow, ent, obj.entityId >= 0 ? "" : name);
        EmitReleasedZones(*host, prevReleasedMask);
        return;
    }
}

void OnEntityUse(int ent, const char* targetname) {
    if (host && host->batch) host->batch->StageTriggerFired(TraceTickMs(*host, engine::GetGameTime()), ent, false);
    RecordEntity(ent, DemoEventType::EntityUse, targetname ? targetname : "");
    if (!host || !enabled) return;
    const auto prevReleasedMask = ReleasedZoneMask(*host);
    OnTriggerActivated(host->reg, host->flow, ent, targetname ? targetname : "");
    EmitReleasedZones(*host, prevReleasedMask);
}

void OnEntityBreakableDamage(int ent, float remainingHp) {
    if (!host || !enabled) return;
    // Lethal damage can release the zone before the killed callback arrives.
    const auto prevReleasedMask = ReleasedZoneMask(*host);
    OnBreakableDamaged(host->reg, host->flow, ent, remainingHp);
    EmitReleasedZones(*host, prevReleasedMask);
}

void OnEntityBreakableKilled(int ent) {
    if (host && host->batch) host->batch->StageTriggerFired(TraceTickMs(*host, engine::GetGameTime()), ent, true);
    RecordEntity(ent, DemoEventType::BreakableKilled, "");
    if (!host || !enabled) return;
    const auto prevReleasedMask = ReleasedZoneMask(*host);
    OnBreakableKilled(host->reg, host->flow, ent);
    EmitReleasedZones(*host, prevReleasedMask);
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
    if (!trace_ring::Start(h.cstrikeDir, h.mapName, h.nav.bspChecksum, seed, nullptr, h.navHash)) return false;
    h.batch = std::move(batch);
    h.traceStartTime = engine::GetGameTime();
    h.lastTraceTickMs = 0;
    for (auto& m : h.motors) {
        m.trace = {};
        m.assignment = {};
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
            host->reg.zoneCount, n.vehicleCount, static_cast<uint8_t>(std::popcount(host->controlledMask)),
            host->controlledMask, host->lastTickUs};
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
    UpdateFlowIncremental(h.nav, h.flow, kDirtyBudgetPerTick);
    LaserObstacle obstacles[16];
    bool ranSlowThink = false;
    const auto count = Think(h, now, obstacles, ranSlowThink);
    bool astarBudget = !ranSlowThink;
    for (int i = 1; i <= TraceBatch::kBucketSize; ++i)
        Drive(h, h.bucket * TraceBatch::kBucketSize + i, now, obstacles, count, astarBudget);
    h.bucket = (h.bucket + 1) % 8;
    h.lastTickUs = std::chrono::duration<double, std::micro>(std::chrono::steady_clock::now() - start).count();
    if (h.batch) h.batch->Flush(TraceTickMs(h, now), h.lastTickUs);
}

} // namespace reze::bot_brain

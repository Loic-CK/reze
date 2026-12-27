#include "iaus.h"
#include "smart_objects.h"

#include <algorithm>
#include <limits>

namespace reze::bot_brain {

float EvaluateCurve(const ResponseCurve& curve, float x) {
    const auto [type,m,k,c,b] = curve;
    if (!std::isfinite(x) || !std::isfinite(m) || !std::isfinite(k) ||
        !std::isfinite(c) || !std::isfinite(b)) return 0;
    const double d = double(x) - c;
    double y = 0;
    switch (type) {
    case CurveType::Linear: y = m*d + b; break;
    case CurveType::Polynomial:
        if (d <= 0 && k < 0) return 0;
        y = m * std::pow(std::max(0., d), k) + b;
        break;
    case CurveType::Logistic: y = k / (1 + std::exp(-m*d)) + b; break;
    case CurveType::Logit: {
        if (k == 0) return 0;
        const double u = std::clamp(d/k + .5, .0001, .9999);
        y = m * std::log(u/(1-u)) + b;
        break;
    }
    }
    return std::isnan(y) ? 0.f : static_cast<float>(std::clamp(y, 0., 1.));
}

float CombineConsiderations(const float* scores, size_t count) {
    if (!scores || !count) return 0;
    const float mu = 1.f - 1.f / static_cast<float>(count);
    float product = 1;
    for (size_t i = 0; i < count; ++i) {
        if (!(scores[i] > 0) || !std::isfinite(scores[i])) return 0;
        const float s = std::min(scores[i], 1.f);
        product *= s + (1-s) * mu * s;
    }
    return std::clamp(product, 0.f, 1.f);
}

float ComputeRetreatMargin(float holdRemainingSec, float travelToDoorSec, float zombieFlowBuffer,
                           float zombieSpeed) {
    if (!std::isfinite(holdRemainingSec) || !std::isfinite(travelToDoorSec) ||
        !std::isfinite(zombieFlowBuffer) || !std::isfinite(zombieSpeed)) return 0;
    return FiniteOrZero(std::min(holdRemainingSec - travelToDoorSec,
                                 zombieFlowBuffer / std::max(zombieSpeed, 1.f)));
}

namespace {
using Action = BotActionId;
constexpr float kCooldown = .5f, kCommit = 2.f;

bool IsObjectIgnored(const BotDecisionState& state, int idx) {
    for (int k = 0; k < BotDecisionState::kMaxIgnoredObjects; ++k)
        if (state.ignoredObjectIdx[k] == idx && state.ignoredObjectTimerSec[k] > 0.f) return true;
    return false;
}

void IgnoreObject(BotDecisionState& state, int idx, float sec) {
    if (idx < 0 || idx > 127) return;
    int slot = -1, shortest = 0;
    for (int k = 0; k < BotDecisionState::kMaxIgnoredObjects; ++k) {
        if (state.ignoredObjectIdx[k] == idx) {
            slot = k;
            break;
        }
        if (slot < 0 && (state.ignoredObjectIdx[k] < 0 || state.ignoredObjectTimerSec[k] <= 0.f))
            slot = k;
        if (state.ignoredObjectTimerSec[k] < state.ignoredObjectTimerSec[shortest]) shortest = k;
    }
    if (slot < 0) slot = shortest;
    state.ignoredObjectIdx[slot] = static_cast<int8_t>(idx);
    state.ignoredObjectTimerSec[slot] = sec;
}

bool TracksProgress(Action action) {
    return action == Action::PressTrigger || action == Action::ShootBarrier;
}

struct Bid {
    Action action = Action::RetreatFlow;
    int object = -1;
    float score = 0;
    uint16_t poly = kInvalidPoly;
    Vec3 pos{};
};

bool Usable(const SmartObject& o) {
    if ((o.activityTag == PressTrigger || o.activityTag == ShootBarrier) && o.bspIndex >= 0 && o.entityId < 0)
        return false;
    return (o.flags & Active) && !(o.flags & Completed) && FinitePosition(o.pos) &&
           (!(o.requiredRoleMask & Zombie) || (o.requiredRoleMask & Human));
}

bool Safe(const NavMeshData& nav, const NavMeshFlowSoA& flow, uint16_t p) {
    return p < nav.polyCount && FinitePosition(nav.polys[p].center) &&
           !(flow.polyFlags[p] & (LethalHazard | BlockedDoor | BlockedBreakable));
}

Bid Retreat(const NavMeshData& nav, const NavMeshFlowSoA& flow, const BotTacticalContext& bot) {
    auto p = bot.polyRef;
    if (p >= nav.polyCount) return {Action::RetreatFlow, -1, 1, kInvalidPoly,
                                    FinitePosition(bot.pos) ? bot.pos : Vec3{}};
    const auto next = flow.nextPoly[p];
    if (flow.isGoal[p] && Safe(nav,flow,p) && bot.nearestLaserThreat <= .8f)
        return {Action::RetreatFlow, -1, 1, p, nav.polys[p].center};
    if (Safe(nav, flow, next) && next != p) p = next;
    else {
        const auto& poly = nav.polys[p];
        float best = std::numeric_limits<float>::max();
        for (int e = 0; e < poly.vertCount; ++e) {
            const auto q = poly.neighbors[e];
            if (Safe(nav,flow,q) && std::isfinite(flow.flowDist[q]) && flow.flowDist[q] < best) {
                best = flow.flowDist[q];
                p = q;
            }
        }
    }
    return {Action::RetreatFlow, -1, 1, p, FinitePosition(nav.polys[p].center) ? nav.polys[p].center : Vec3{}};
}

Bid Chase(const NavMeshData& nav, const NavMeshFlowSoA& flow, const BotTacticalContext& bot,
          const BotTacticalContext* bots, size_t count, float weight) {
    Bid bid = Retreat(nav,flow,bot);
    bid.action = Action::ChaseOrFlank;
    float lowest = std::numeric_limits<float>::max();
    for (size_t i = 0; i < count; ++i) {
        const auto& human = bots[i];
        if (human.isZombie || human.polyRef >= nav.polyCount || !FinitePosition(human.pos) ||
            !std::isfinite(human.flowDist) || human.flowDist >= lowest) continue;
        lowest = human.flowDist;
        bid.poly = human.polyRef;
        bid.pos = human.pos;
    }
    if (bot.polyRef >= nav.polyCount || bot.polyRef == bid.poly) return bid;
    const auto& poly = nav.polys[bot.polyRef];
    auto main = flow.nextPoly[bot.polyRef];
    for (int e = 0; e < poly.vertCount; ++e)
        if (poly.neighbors[e] == bid.poly) main = bid.poly;
    if (main >= nav.polyCount) return bid;
    const float jam = FiniteOrZero(flow.congestion[main]);
    if (jam < 25.f) return bid;
    const Vec3 target = bid.pos;
    float best = std::numeric_limits<float>::max();
    for (int e = 0; e < poly.vertCount; ++e) {
        const auto q = poly.neighbors[e];
        if (!Safe(nav,flow,q) || !(flow.congestion[q] < jam) || !std::isfinite(flow.congestion[q])) continue;
        const float cost = nav.polys[q].center.distTo(target) + weight * flow.congestion[q];
        if (cost < best) {
            best = cost;
            bid.poly = q;
            bid.pos = nav.polys[q].center;
        }
    }
    return bid;
}

struct Hold {
    const SmartZone* zone = nullptr;
    uint16_t goal = kInvalidPoly;
    float quality = 0;
};
using Holds = std::array<Hold, kMaxSmartObjects>;

float LiveDoorFlow(const NavMeshData& nav, const NavMeshFlowSoA& flow, const SmartZone& z) {
    if (z.doorPoly < nav.polyCount && std::isfinite(flow.flowDist[z.doorPoly]))
        return flow.flowDist[z.doorPoly];
    return z.flowMin;
}

Holds PlanHolds(const NavMeshData& nav, const NavMeshFlowSoA& flow, const NavInfluenceSoA& inf,
                const SmartObjectRegistry& reg) {
    Holds holds{};
    for (int i = 0; i < reg.zoneCount && i < kMaxSmartZones; ++i) {
        const auto& z = reg.zones[i];
        const int idx = z.defendObjectIdx;
        if (!z.active || z.released || idx < 0 || idx >= reg.objectCount || idx >= kMaxSmartObjects ||
            z.doorPoly >= nav.polyCount || !Usable(reg.objects[idx])) continue;
        auto& hold = holds[idx];
        hold.zone = &z;
        hold.goal = reg.objects[idx].linkedPoly;
        const float baseFlow = LiveDoorFlow(nav, flow, z);
        const float span = std::max(0.f, z.flowMax - z.flowMin);
        const bool avoidLever = z.primaryObjectIdx >= 0 && z.primaryObjectIdx < reg.objectCount &&
                                reg.objects[z.primaryObjectIdx].activityTag == PressTrigger &&
                                FinitePosition(reg.objects[z.primaryObjectIdx].pos);
        const Vec3 leverPos = avoidLever ? reg.objects[z.primaryObjectIdx].pos : Vec3{};
        for (uint16_t p = 0; p < nav.polyCount; ++p) {
            if (!(flow.flowDist[p] >= baseFlow && flow.flowDist[p] <= baseFlow + span) ||
                !Safe(nav, flow, p)) continue;
            if (avoidLever && nav.polys[p].center.distTo(leverPos) < 72.f) continue;
            const float quality = FiniteOrZero(inf.holdDesirability[p]);
            if (quality > hold.quality) {
                hold.quality = quality;
                hold.goal = p;
            }
        }
    }
    return holds;
}

bool Current(const BotDecisionState& state, const Bid& bid) {
    return state.activeAction == bid.action && state.assignedObjectIdx == bid.object;
}

float Transition(const BotDecisionState& state, Action action, float cooldownExponent) {
    const float remaining = state.cooldown[static_cast<size_t>(action)];
    const float exponent = std::isfinite(cooldownExponent) ? std::max(1.f, cooldownExponent) : 5.f;
    return EvaluateCurve({CurveType::Polynomial,1,exponent}, 1 - remaining/kCooldown);
}

// Prefer targets near the current corridor centerline.
float LineProximity(const NavMeshData& nav, const NavMeshFlowSoA& flow,
                    const BotTacticalContext& bot, Vec3 target) {
    if (bot.polyRef >= nav.polyCount) return 1;
    const auto next = flow.nextPoly[bot.polyRef];
    if (next >= nav.polyCount) return 1;
    const Vec3 direction = (nav.polys[next].center - bot.pos).normalized();
    const Vec3 delta = target - bot.pos;
    const float lateral = (delta - direction * std::max(0.f, delta.dot(direction))).length();
    return EvaluateCurve({CurveType::Linear,-1.f/2400,1,0,1}, lateral);
}

Bid HumanBid(const NavMeshData& nav, const NavMeshFlowSoA& flow, const SmartObjectRegistry& reg,
             const Holds& holds, const BotTacticalContext& bot, BotDecisionState& state,
             const IausProfile& profile) {
    Bid best;
    uint8_t vetoedCons = 0;
    auto score = [&](float a, float b) {
        if (a <= 0) vetoedCons = 1;
        else if (b <= 0) vetoedCons = 2;
        const float inputs[]{a, b};
        return CombineConsiderations(inputs, 2);
    };
    float rank = 0, secondRank = 0;
    auto runner = [&](const Bid& bid, float priority) {
        if (priority <= secondRank) return;
        secondRank = priority;
        state.runnerUpAction = bid.action;
        state.runnerUpScore = bid.score;
    };
    const float radius = std::isfinite(profile.triggerRadius) && profile.triggerRadius > 0.f
        ? std::max(1.f, profile.triggerRadius) : 2000.f;
    const float bailout = std::isfinite(profile.bailoutMarginSec) && profile.bailoutMarginSec >= 0.f
        ? profile.bailoutMarginSec : .6f;
    const float hp = std::clamp(FiniteOrZero(bot.healthFrac), 0.f, 1.f);
    float urgency = .12f;
    const float runtime = EvaluateCurve({CurveType::Polynomial,-1,6,0,1},
                                        std::min(state.commitTimerSec / kCommit, 1.f));
    const float bonus = 1.f + (std::max(1.f, profile.commitBonus) - 1.f) * runtime;
    const bool timedOut = TracksProgress(state.activeAction) && state.objectStallSec >= 8.f;
    if (timedOut) {
        IgnoreObject(state, state.assignedObjectIdx, 12.f);
        state.cooldown[static_cast<size_t>(state.activeAction)] = kCooldown;
        state.objectBestDist = std::numeric_limits<float>::infinity();
        state.objectStallSec = 0.f;
    }
    auto consider = [&](Bid bid) {
        const bool current = !timedOut && Current(state, bid);
        if (!current && bid.action != Action::RetreatFlow && bid.score > 0) {
            bid.score *= Transition(state, bid.action, profile.cooldownExponent);
            if (bid.score <= 0) vetoedCons = 3; // Cooldown after both utility inputs.
        }
        if (bid.score <= 0) return;
        if (bid.object >= 0 && FindClaimableSlot(reg.objects[bid.object], static_cast<int8_t>(bot.id),
                                                 bid.score, true) < 0) return;
        const float priority = bid.score * (current ? bonus : 1.f);
        if (priority > rank || (priority == rank && current && rank > 0)) {
            runner(best, rank);
            rank = priority;
            best = bid;
            state.hysteresisActive = current && bonus > 1.f;
        } else runner(bid, priority);
    };

    for (int i = 0; i < reg.objectCount && i < kMaxSmartObjects; ++i) {
        if (IsObjectIgnored(state, i)) continue;
        const auto& o = reg.objects[i];
        if (!Usable(o) || o.linkedPoly >= nav.polyCount) continue;
        const float distance = bot.pos.distTo(o.pos);
        const float proximity = EvaluateCurve({CurveType::Linear,-1.f / radius,1,0,1}, distance);
        if (o.activityTag != DefendChoke && proximity <= 0) continue;
        Bid bid{Action::PressTrigger, i, 0, o.linkedPoly, o.pos};
        if (o.activityTag == ShootBarrier || o.activityTag == PressTrigger) {
            bool behindLockedZone = false;
            for (int zi = 0; zi < reg.zoneCount && zi < kMaxSmartZones; ++zi) {
                const auto& z = reg.zones[zi];
                if (z.released || z.doorPoly >= nav.polyCount || z.primaryObjectIdx == i) continue;
                const bool onLockedDoor = (flow.polyFlags[o.linkedPoly] & BlockedDoor) != 0;
                const float doorFlow = LiveDoorFlow(nav, flow, z);
                const bool downstream = std::isfinite(bot.flowDist) && std::isfinite(flow.flowDist[o.linkedPoly]) &&
                                        std::isfinite(doorFlow) &&
                                        bot.flowDist >= doorFlow &&
                                        flow.flowDist[o.linkedPoly] < doorFlow - 16.f;
                if (onLockedDoor || downstream) {
                    behindLockedZone = true;
                    break;
                }
            }
            if (behindLockedZone) continue;
        }
        switch (o.activityTag) {
        case PressTrigger:
            bid.score = std::max(0.f, profile.triggerBias) *
                        score(proximity, std::max(.25f, LineProximity(nav, flow, bot, o.pos)));
            break;
        case ShootBarrier: {
            if (FiniteOrZero(o.health) <= 0) continue;
            bool isZoneKey = false;
            for (int zi = 0; zi < reg.zoneCount && zi < kMaxSmartZones; ++zi) {
                if (!reg.zones[zi].released && reg.zones[zi].primaryObjectIdx == i) {
                    isZoneKey = true;
                    break;
                }
            }
            if (!isZoneKey) {
                const bool upstream = std::isfinite(bot.flowDist) && std::isfinite(flow.flowDist[o.linkedPoly]) &&
                                      flow.flowDist[o.linkedPoly] > bot.flowDist + 96.f;
                const bool otherFloor = std::abs(o.pos.z - bot.pos.z) > 192.f && distance > 300.f;
                if (upstream || otherFloor) continue;
            }
            bid.action = Action::ShootBarrier;
            bid.score = std::max(0.f, profile.barrierBias) * score(proximity, LineProximity(nav,flow,bot,o.pos));
            break;
        }
        case BoardVehicle:
            if (!(o.flags & VehicleBoardingOpen)) continue;
            bid.action = Action::BoardVehicle;
            bid.score = std::max(0.f, profile.vehicleBias) * score(proximity, 1);
            break;
        case DefendChoke: {
            const auto& h = holds[i];
            if (!h.zone || h.goal >= nav.polyCount) continue;
            const float travel = bot.pos.distTo(nav.polys[h.zone->doorPoly].center) / kDefaultRunSpeed;
            const float margin = ComputeRetreatMargin(std::min(o.holdRemainingSec, h.zone->syncTimeRemainingSec),
                                                       travel, bot.nearestZombieFlowDelta);
            urgency = std::max(urgency, EvaluateCurve({CurveType::Logistic,-6,1,bailout,0}, margin));
            if (margin <= 0) {
                vetoedCons = 1;
                continue;
            }
            bid.action = Action::DefendChoke;
            bid.poly = h.goal;
            bid.pos = nav.polys[h.goal].center;
            bid.score = std::max(0.f, profile.defendBias) * score(EvaluateCurve({CurveType::Logistic,6,1,bailout,0}, margin),
                              .85f + .15f * h.quality);
            if (hp < .35f) {
                urgency = std::max(urgency, .85f * (1.f - hp / .35f));
                bid.score *= std::max(.2f, hp / .35f);
            }
            break;
        }
        default: continue;
        }
        consider(bid);
    }
    auto retreat = Retreat(nav, flow, bot);
    retreat.score = std::max(0.f, profile.retreatBias) * score(rank > 0 ? urgency : 1.f, 1);
    if (urgency > .8f) {
        runner(best, rank);
        state.hysteresisActive = false;
        best = retreat;
    } else {
        consider(retreat);
        if (rank <= 0) best = retreat;
    }
    if (best.score <= 0) state.zeroConsId = vetoedCons ? vetoedCons : 1;
    else state.zeroConsId = best.action == Action::RetreatFlow ? vetoedCons : 0;
    return best;
}

void Assign(const NavMeshData& nav, SmartObjectRegistry& reg, int8_t id, const Bid& bid,
            BotDecisionState& state, const Vec3& pos) {
    if (!TracksProgress(bid.action) || !Current(state,bid)) {
        state.objectBestDist = TracksProgress(bid.action) && bid.object >= 0 && bid.object < reg.objectCount
            ? pos.distTo(reg.objects[bid.object].pos) : std::numeric_limits<float>::infinity();
        state.objectStallSec = 0.f;
    }
    if (!Current(state,bid)) {
        const auto old = static_cast<size_t>(state.activeAction);
        if (old < kMaxActions && state.activeAction != bid.action) state.cooldown[old] = kCooldown;
        state.commitTimerSec = 0;
        if (state.assignedObjectIdx >= 0) ReleaseBotSlots(reg,id);
    }
    state.activeAction = bid.action;
    state.assignedObjectIdx = static_cast<int8_t>(bid.object);
    state.assignedSlot = bid.object < 0 ? -1 :
        static_cast<int8_t>(ClaimSlot(reg, bid.object, id, bid.score, true));
    state.actionScore = bid.score;
    state.goalPoly = bid.poly;
    state.goalPos = FinitePosition(bid.pos) ? bid.pos : Vec3{};
    const int s = state.assignedSlot;
    if (s < 0) return;
    const auto& o = reg.objects[bid.object];
    if (o.slotPoly[s] >= nav.polyCount || !FinitePosition(o.slotPos[s])) return;
    if (bid.action == Action::DefendChoke && bid.poly != o.linkedPoly) {
        // Keep the better hold and spread its occupants within that polygon.
        state.goalPos = RadialSlotPosition(nav, bid.poly, s, o.maxSlots);
    } else {
        state.goalPoly = o.slotPoly[s];
        state.goalPos = o.slotPos[s];
    }
}

} // namespace

void RunSlotAuction(const NavMeshData& nav, const NavMeshFlowSoA& flow, const NavInfluenceSoA& inf,
                    SmartObjectRegistry& reg, const BotTacticalContext* bots, size_t botCount,
                    float dtSec, BotDecisionState* states, const IausProfile* profile) {
    const auto tuning = profile ? *profile : IausProfile{};
    if (!bots || !states) return;
    const auto count = std::min<size_t>(botCount, kMaxBots);
    const auto holds = PlanHolds(nav, flow, inf, reg);
    const float dt = std::max(0.f, FiniteOrZero(dtSec));
    for (size_t i = 0; i < count; ++i) {
        const auto& bot = bots[i];
        auto& state = states[i];
        state.runnerUpAction = Action::RetreatFlow;
        state.runnerUpScore = 0;
        state.zeroConsId = 0;
        state.hysteresisActive = false;
        for (float& cd : state.cooldown) cd = std::max(0.f, FiniteOrZero(cd)-dt);
        for (int k = 0; k < BotDecisionState::kMaxIgnoredObjects; ++k) {
            state.ignoredObjectTimerSec[k] -= dt;
            if (state.ignoredObjectTimerSec[k] <= 0.f) {
                state.ignoredObjectTimerSec[k] = 0.f;
                state.ignoredObjectIdx[k] = -1;
            }
        }
        if (!bot.isFrozen && TracksProgress(state.activeAction) && state.assignedObjectIdx >= 0 &&
            state.assignedObjectIdx < reg.objectCount) {
            const float curDist = bot.pos.distTo(reg.objects[state.assignedObjectIdx].pos);
            if (std::isfinite(curDist) && curDist > 128.f && curDist < state.objectBestDist - 32.f) {
                state.objectBestDist = curDist;
                state.objectStallSec = 0.f;
            } else {
                state.objectStallSec += dt;
            }
        }
        state.commitTimerSec = std::clamp(FiniteOrZero(state.commitTimerSec)+dt, 0.f, 10.f);
        const bool valid = bot.id >= 0 && bot.id <= std::numeric_limits<int8_t>::max();
        Bid bid;
        if (!valid || !FinitePosition(bot.pos) || !std::isfinite(bot.nearestLaserThreat) ||
            bot.nearestLaserThreat > .8f) {
            bid = Retreat(nav, flow, bot);
            bid.score = std::max(0.f, tuning.retreatBias);
        } else if (bot.isZombie) bid = Chase(nav, flow, bot, bots, count, tuning.congestionWeight);
        else bid = HumanBid(nav, flow, reg, holds, bot, state, tuning);
        Assign(nav, reg, valid ? static_cast<int8_t>(bot.id) : int8_t{-1}, bid, state, bot.pos);
    }
    // A later bid may have displaced an earlier winner.
    for (size_t i = 0; i < count; ++i) {
        auto& s = states[i];
        if (s.assignedObjectIdx < 0) continue;
        const auto& o = reg.objects[s.assignedObjectIdx];
        if (s.assignedSlot < 0 || o.slotOwner[s.assignedSlot] != bots[i].id) {
            s.runnerUpAction = s.activeAction;
            s.runnerUpScore = s.actionScore;
            s.hysteresisActive = false;
            Assign(nav, reg, static_cast<int8_t>(bots[i].id), Retreat(nav, flow, bots[i]), s, bots[i].pos);
            s.actionScore = std::max(0.f, tuning.retreatBias);
        }
    }
}

} // namespace reze::bot_brain

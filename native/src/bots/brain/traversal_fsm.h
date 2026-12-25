#pragma once

#include "steering.h"

#include <algorithm>
#include <cmath>

namespace reze::bot_brain {

enum class TraversalPhase { Idle, Align, BuildSpeed, ArmJump, ConfirmTakeoff, AirControl, ConfirmSupport, LadderClimb };

struct TraversalState {
    TraversalPhase phase = TraversalPhase::Idle;
    uint16_t linkId = kInvalidLink;
    uint16_t startPoly = kInvalidPoly, endPoly = kInvalidPoly;
    Vec3 start{}, end{};
    OffMeshType type = OffMeshType::Jump;
    bool needsCrouch = false, active = false, inWaterExit = false;
    float requiredSpeed = kDefaultRunSpeed;
    float stateTimeSec = 0.f, totalTimeSec = 0.f;
    int takeoffAttempts = 0;
    uint32_t armSeq = 0;
};

struct TraversalStepInput {
    Vec3 pos{}, vel{};
    uint16_t curPoly = kInvalidPoly;
    bool onGround = true, inWater = false;
    float maxSpeed = kDefaultRunSpeed, dt = 0.f;
    uint32_t nextSeq = 0;
    bool onLadder = false;
};

struct TraversalStepOutput {
    Vec3 wishVelocity{};
    bool active = false, jump = false, crouch = false, hasSeq = false, succeeded = false, failed = false;
    uint32_t seq = 0;
    bool hasAimPos = false;
    Vec3 aimPos{};
};

struct UpcomingLink {
    uint16_t linkId = kInvalidLink;
    uint16_t startPoly = kInvalidPoly, endPoly = kInvalidPoly;
    Vec3 start{}, end{};
    OffMeshType type = OffMeshType::Jump;
    float radius = kPlayerRadius, takeoffSpeed = kDefaultRunSpeed;
    bool valid = false;

    bool InRange(Vec3 pos) const {
        if (!valid || (pos-start).length2D() > std::max(kPlayerRadius*3.5f, radius+32.f)) return false;
        return type != OffMeshType::Ladder || std::abs(pos.z - start.z) <= 64.f;
    }
};

constexpr UpcomingLink OrientLink(const OffMeshLink& link, uint16_t id, uint16_t a, uint16_t b) {
    const bool forward = link.startPoly == a && link.endPoly == b;
    if (!forward && !(link.bidirectional && link.startPoly == b && link.endPoly == a)) return {};
    return {id, a, b, forward ? link.start : link.end, forward ? link.end : link.start,
            static_cast<OffMeshType>(link.type), link.radius, link.takeoffSpeed, true};
}

inline UpcomingLink CorridorLink(const NavMeshData& nav, uint16_t a, uint16_t b, uint16_t id,
                                 bool jumpsOnly = false, bool includeLadders = false) {
    const auto& links = nav.offMeshLinks;
    auto match = [&](uint16_t i) -> UpcomingLink {
        auto up = OrientLink(links[i], i, a, b);
        if (jumpsOnly) {
            const bool isJump = up.type == OffMeshType::Jump || up.type == OffMeshType::CrouchJump;
            const bool isLadder = includeLadders && up.type == OffMeshType::Ladder;
            if (!isJump && !isLadder) return {};
        }
        return up;
    };
    if (id != kInvalidLink) return id < links.size() ? match(id) : UpcomingLink{};
    for (size_t i = 0; i < links.size(); ++i) {
        if (links[i].startPoly != a && links[i].endPoly != a) continue;
        if (auto up = match(static_cast<uint16_t>(i)); up.valid) return up;
    }
    return {};
}

inline UpcomingLink FindUpcomingJumpLink(const NavMeshData& nav, const uint16_t* corridor,
                                         const uint16_t* corridorLinks, size_t len, const Vec3& pos) {
    if (!corridor || len < 2) return {};
    auto jump = [&](size_t i) {
        return CorridorLink(nav, corridor[i], corridor[i+1], corridorLinks ? corridorLinks[i] : kInvalidLink, true);
    };
    auto up = jump(0);
    if (len > 2 && !up.InRange(pos)) {
        auto next = jump(1);
        if (next.InRange(pos)) return next;
    }
    return up;
}

inline UpcomingLink FindUpcomingTraversalLink(const NavMeshData& nav, const uint16_t* corridor,
                                              const uint16_t* corridorLinks, size_t len, const Vec3& pos) {
    if (!corridor || len < 2) return {};
    auto link = [&](size_t i) {
        return CorridorLink(nav, corridor[i], corridor[i+1],
                            corridorLinks ? corridorLinks[i] : kInvalidLink, true, true);
    };
    auto up = link(0);
    if (len > 2 && !up.InRange(pos)) {
        auto next = link(1);
        if (next.InRange(pos)) return next;
    }
    return up;
}

constexpr void StartTraversal(TraversalState& s, const UpcomingLink& link, bool inWater) {
    s = {};
    s.active = true;
    if (link.type == OffMeshType::Ladder) {
        s.phase = TraversalPhase::LadderClimb;
        s.needsCrouch = false;
    } else {
        s.phase = inWater ? TraversalPhase::BuildSpeed : TraversalPhase::Align;
        s.needsCrouch = link.type == OffMeshType::CrouchJump;
    }
    s.linkId = link.linkId;
    s.startPoly = link.startPoly;
    s.endPoly = link.endPoly;
    s.start = link.start;
    s.end = link.end;
    s.type = link.type;
    s.inWaterExit = inWater;
    s.requiredSpeed = link.takeoffSpeed;
}

inline TraversalStepOutput StepTraversalFsm(TraversalState& s, const TraversalStepInput& in) {
    using enum TraversalPhase;
    if (!s.active) return {};
    auto enter = [&](TraversalPhase phase) { s.phase = phase; s.stateTimeSec = 0; };
    auto finish = [&](bool success) {
        s = {};
        return TraversalStepOutput{.succeeded = success, .failed = !success};
    };
    const float dt = std::clamp(in.dt, 0.f, .1f);
    s.stateTimeSec += dt;
    s.totalTimeSec += dt;
    const float maxTotalTime = s.type == OffMeshType::Ladder
        ? std::clamp(std::abs(s.end.z - s.start.z) / 90.f + 4.f, 5.f, 12.f)
        : 5.f;
    if (s.totalTimeSec > maxTotalTime) return finish(false);

    auto xy = [](Vec3 v) { return Vec3{v.x, v.y, 0}; };
    const Vec3 delta = xy(s.start - in.pos);
    Vec3 dir = xy(s.end - s.start).normalized();
    if (!dir.lengthSq()) dir = delta.normalized();
    TraversalStepOutput out{.wishVelocity = dir * in.maxSpeed, .active = true};
    switch (s.phase) {
    case Idle: return {};
    case Align:
        if (!s.inWaterExit && delta.dot(dir) > 12.f && std::abs(delta.x*dir.y - delta.y*dir.x) > 14.f && s.stateTimeSec < .4f) {
            out.wishVelocity = (delta - dir*24.f).normalized() * in.maxSpeed;
            break;
        }
        enter(BuildSpeed);
        if (delta.length() > 12.f) out.wishVelocity = delta.normalized() * in.maxSpeed;
        break;
    case BuildSpeed: {
        const float range = delta.length();
        const float trigger = s.inWaterExit ? 48.f : std::max(kPlayerRadius*1.5f, 24.f);
        if (range > 12.f) out.wishVelocity = delta.normalized() * in.maxSpeed;
        out.jump = s.inWaterExit && s.end.z > in.pos.z + 8.f;
        if (s.stateTimeSec >= .85f || (range <= trigger &&
            (s.inWaterExit || in.vel.length2D() >= .7f*s.requiredSpeed || s.stateTimeSec >= .35f)))
            enter(ArmJump);
        break;
    }
    case ArmJump:
        out.jump = out.hasSeq = true;
        out.seq = s.armSeq = in.nextSeq;
        out.crouch = s.needsCrouch;
        enter(ConfirmTakeoff);
        break;
    case ConfirmTakeoff:
        out.crouch = s.needsCrouch;
        if (!in.onGround || in.vel.z > 80.f || (s.inWaterExit && in.pos.z > s.start.z + 8.f)) {
            enter(AirControl);
        } else {
            out.jump = true;
            if (s.stateTimeSec > .22f) {
                if (++s.takeoffAttempts > 3) return finish(false);
                enter(ArmJump);
            }
        }
        break;
    case AirControl: {
        if (s.inWaterExit || in.inWater || (s.end.z > s.start.z + 4.f && in.pos.z < s.end.z + 8.f)) {
            const Vec3 toEnd = xy(s.end - in.pos);
            out.wishVelocity = (toEnd.lengthSq() > 1e-4f ? toEnd.normalized() : dir) * in.maxSpeed;
        } else {
            out.wishVelocity = ComputeAirControlWishVelocity(in.pos, in.vel, s.end, in.maxSpeed);
        }
        out.crouch = s.needsCrouch || (s.inWaterExit && in.pos.z >= s.end.z - kStepHeight);
        out.jump = s.inWaterExit && in.pos.z < s.end.z + 8.f;
        const float drop = std::max(0.f, s.start.z - s.end.z);
        const float timeout = std::clamp(.75f + std::sqrt(2.f*drop/kDefaultGravity), 1.2f, 3.8f);
        if ((in.onGround && s.stateTimeSec >= .06f) || s.stateTimeSec >= timeout) enter(ConfirmSupport);
        break;
    }
    case ConfirmSupport:
        return finish(in.curPoly == s.endPoly ||
                      ((in.pos - s.end).length2D() <= 48.f && std::abs(in.pos.z - s.end.z) <= 24.f));
    case LadderClimb: {
        const bool climbingUp = s.end.z > s.start.z;
        if ((in.curPoly == s.endPoly && std::abs(in.pos.z - s.end.z) <= 32.f) ||
            ((in.pos - s.end).length2D() <= 36.f && std::abs(in.pos.z - s.end.z) <= 24.f)) {
            return finish(true);
        }
        const bool approaching = !in.onLadder && std::abs(in.pos.z - s.end.z) > 24.f &&
                                 (in.pos - s.start).length2D() > 20.f;
        const Vec3 steerVec = xy(approaching ? s.start - in.pos : s.end - in.pos);
        out.wishVelocity = (steerVec.lengthSq() > 1e-4f ? steerVec.normalized() : dir) * in.maxSpeed;
        if (climbingUp && in.pos.z < s.end.z - 12.f) {
            out.aimPos = {s.end.x, s.end.y, in.pos.z + 180.f};
        } else if (!climbingUp && in.pos.z > s.end.z + 12.f) {
            out.aimPos = {s.end.x, s.end.y, in.pos.z - 180.f};
        } else {
            out.aimPos = {s.end.x, s.end.y, s.end.z + 16.f};
        }
        out.hasAimPos = true;
        out.jump = false;
        out.crouch = false;
        break;
    }
    }
    return out;
}

// Pick the inward tangent once, then try the opposite side every 600 ms.
inline Vec3 RecoveryDirection(const NavMeshData& nav, const BotAgentView& bot, Vec3 dir, float stuckSec,
                              double now, int8_t& side, double& lastFlip) {
    Vec3 tangent{-dir.y, dir.x, 0};
    const NavPoly* poly = bot.polyRef < nav.polyCount ? &nav.polys[bot.polyRef] : nullptr;
    Vec3 inward = poly ? poly->center - bot.pos : Vec3{};
    inward.z = 0;
    if (!tangent.lengthSq()) tangent = inward.lengthSq() ? inward.normalized() : Vec3{1,0,0};
    if (lastFlip < 0) {
        float nearest = kPlayerRadius * 2;
        for (int i = 0; poly && dir.lengthSq() && i < poly->vertCount; ++i) {
            if (poly->neighbors[i] < nav.polyCount) continue;
            const auto start = nav.verts[poly->verts[i]];
            const auto edge = nav.verts[poly->verts[(i+1)%poly->vertCount]] - start;
            Vec3 normal = Vec3{-edge.y, edge.x, 0}.normalized();
            const float gap = std::abs(normal.dot(bot.pos - start));
            if (gap >= nearest || !normal.lengthSq() || std::abs(normal.dot(tangent)) < .01f) continue;
            nearest = gap;
            inward = normal.dot(poly->center-start) < 0 ? normal * -1.f : normal;
        }
        side = tangent.dot(inward) < 0 ? -1 : 1;
        lastFlip = now;
    } else if (now - lastFlip >= .6) {
        side = -side;
        lastFlip = now;
    }
    tangent = tangent * side;
    return stuckSec < 1.4f ? tangent : (dir * -.45f + tangent * .89f).normalized();
}

} // namespace reze::bot_brain

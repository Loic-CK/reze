#pragma once

#include "steering.h"

#include <algorithm>
#include <cmath>
#include <type_traits>

namespace reze::bot_brain {

enum class TraversalPhase { Idle, Align, BuildSpeed, ArmJump, ConfirmTakeoff, AirControl, ConfirmSupport, LadderClimb };

struct TraversalState {
    TraversalPhase phase = TraversalPhase::Idle;
    uint16_t linkId = kInvalidLink;
    uint16_t startPoly = kInvalidPoly, endPoly = kInvalidPoly;
    Vec3 start{}, end{};
    OffMeshType type = OffMeshType::Jump;
    bool needsCrouch = false, active = false, inWaterExit = false, crouchStart = false, crouchEnd = false, waterLanding = false;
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
    bool submerged = false;
    float airAccel = 100.f;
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
    bool crouchStart = false;
    bool crouchEnd = false;
    bool waterLanding = false;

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
        if (a < nav.polyCount) up.crouchStart = (nav.polys[a].flags & CrouchOnly) != 0;
        if (b < nav.polyCount) {
            up.crouchEnd = (nav.polys[b].flags & CrouchOnly) != 0;
            up.waterLanding = nav.polys[b].area == uint8_t(PolyArea::Water);
        }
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
        if (next.InRange(pos) && std::abs(pos.z - next.start.z) <= kStepHeight) return next;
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
        if (next.InRange(pos) && std::abs(pos.z - next.start.z) <= kStepHeight) return next;
    }
    return up;
}

constexpr void StartTraversal(TraversalState& s, const UpcomingLink& link, bool inWater) {
    s = {};
    s.active = true;
    const bool waterExit = inWater && link.end.z > link.start.z + 8.f;
    if (link.type == OffMeshType::Ladder) {
        s.phase = TraversalPhase::LadderClimb;
        s.needsCrouch = false;
    } else {
        s.phase = waterExit ? TraversalPhase::BuildSpeed : TraversalPhase::Align;
        s.needsCrouch = link.type == OffMeshType::CrouchJump;
    }
    s.linkId = link.linkId;
    s.startPoly = link.startPoly;
    s.endPoly = link.endPoly;
    s.start = link.start;
    s.end = link.end;
    s.type = link.type;
    s.inWaterExit = waterExit;
    s.crouchStart = link.crouchStart;
    s.crouchEnd = link.crouchEnd;
    s.waterLanding = link.waterLanding;
    s.requiredSpeed = link.takeoffSpeed;
}

constexpr TraversalStepOutput StepTraversalFsm(TraversalState& s, const TraversalStepInput& in) {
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
    auto cabs = [](float v) { return v < 0.f ? -v : v; };
    auto csqrt = [](float x) {
        if (!std::is_constant_evaluated()) return std::sqrt(x);
        if (x <= 0.f) return 0.f;
        float g = x > 1.f ? x : 1.f;
        for (int i = 0; i < 16; ++i) g = 0.5f * (g + x / g);
        return g;
    };
    auto xy = [](Vec3 v) { return Vec3{v.x, v.y, 0}; };
    auto dot = [](Vec3 a, Vec3 b) { return a.x * b.x + a.y * b.y + a.z * b.z; };
    auto lenSq = [](Vec3 v) { return v.x * v.x + v.y * v.y + v.z * v.z; };
    auto len2D = [&](Vec3 v) { return csqrt(v.x * v.x + v.y * v.y); };
    auto norm = [&](Vec3 v) {
        const float l = csqrt(lenSq(v));
        return l > 1e-6f ? Vec3{v.x / l, v.y / l, v.z / l} : Vec3{};
    };
    const float maxTotalTime = s.type == OffMeshType::Ladder
        ? std::clamp(cabs(s.end.z - s.start.z) / 90.f + 4.f, 5.f, 12.f)
        : 5.f;
    const bool climbingLadder = s.type == OffMeshType::Ladder && in.onLadder &&
        ((s.end.z > s.start.z && in.vel.z >= 40.f) || (s.end.z < s.start.z && in.vel.z <= -40.f));
    const bool ladderReachedTop = s.type == OffMeshType::Ladder && s.phase == LadderClimb &&
        (s.end.z > s.start.z ? (in.pos.z >= s.end.z - 2.f && in.pos.z <= s.end.z + 48.f)
                             : (cabs(in.pos.z - s.end.z) <= 24.f)) &&
        (s.end.z <= s.start.z || !in.onLadder || in.onGround || len2D(in.pos - s.end) <= 8.f) &&
        (in.curPoly == s.endPoly || len2D(in.pos - s.end) <= 36.f);
    if (ladderReachedTop) return finish(true);
    if (s.totalTimeSec > (climbingLadder ? maxTotalTime * 2.f : maxTotalTime)) return finish(false);

    const Vec3 delta = xy(s.start - in.pos);
    Vec3 dir = norm(xy(s.end - s.start));
    if (!lenSq(dir)) dir = norm(delta);
    TraversalStepOutput out{.wishVelocity = dir * in.maxSpeed, .active = true};
    if (s.phase != ConfirmSupport && in.inWater && !s.inWaterExit && s.type != OffMeshType::Ladder && s.end.z <= s.start.z + 8.f) {
        if (in.curPoly == s.endPoly || len2D(in.pos - s.end) <= 36.f) return finish(true);
        const Vec3 toEnd = xy(s.end - in.pos);
        out.wishVelocity = (lenSq(toEnd) > 1e-4f ? norm(toEnd) : dir) * in.maxSpeed;
        out.jump = in.submerged;
        return out;
    }
    const bool longJump = !s.inWaterExit && s.type != OffMeshType::Ladder &&
                          len2D(s.end - s.start) >= 112.f && s.end.z >= s.start.z - 64.f;
    const bool lowVentEntry = s.crouchEnd && !s.inWaterExit && !longJump && s.type != OffMeshType::Ladder &&
                              s.end.z > s.start.z + kStepHeight && s.end.z <= s.start.z + 36.f;
    if (!s.inWaterExit && s.type != OffMeshType::Ladder &&
        (s.phase == Align || s.phase == BuildSpeed) &&
        in.onGround && in.pos.z < s.start.z - 48.f) {
        const bool landed = in.curPoly == s.endPoly ||
            (len2D(in.pos - s.end) <= 48.f && cabs(in.pos.z - s.end.z) <= 24.f);
        return finish(landed);
    }
    const bool upwardTakeoff = s.end.z > s.start.z + kStepHeight && !s.inWaterExit;
    const bool tookOff = upwardTakeoff
        ? (in.vel.z > 40.f)
        : (!in.onGround || in.vel.z > 80.f || (s.inWaterExit && in.pos.z > s.start.z + 8.f));
    if ((s.phase == BuildSpeed || s.phase == ArmJump || s.phase == ConfirmTakeoff) &&
        in.onGround && !in.inWater && in.curPoly != kInvalidPoly && in.curPoly != s.startPoly &&
        (in.curPoly == s.endPoly ||
         (upwardTakeoff && in.pos.z >= s.end.z - 4.f && in.pos.z <= s.end.z + 24.f &&
          dot(xy(in.pos - s.end), dir) >= -12.f && len2D(in.pos - s.end) <= 96.f)))
        return finish(true);
    switch (s.phase) {
    case Idle: return {};
    case Align: {
        const Vec3 alignDir = norm(delta - dir * 24.f);
        const bool badFastAlign = dot(xy(in.vel), dir) > 120.f && dot(alignDir, dir) < 0.5f;
        if (!s.inWaterExit && len2D(s.end - s.start) >= 44.f && dot(delta, dir) > 12.f &&
            cabs(delta.x*dir.y - delta.y*dir.x) > 14.f &&
            s.stateTimeSec < .4f && !badFastAlign) {
            out.wishVelocity = alignDir * in.maxSpeed;
            if (lowVentEntry) out.crouch = true;
            break;
        }
        enter(BuildSpeed);
        [[fallthrough]];
    }
    case BuildSpeed: {
        if (lowVentEntry) out.crouch = true;
        const float along = dot(delta, dir);
        const float range = len2D(delta);
        const bool upwardJump = s.end.z > s.start.z + kStepHeight;
        const bool stepDrop = !s.inWaterExit && !s.waterLanding && s.type != OffMeshType::Ladder &&
                              s.end.z <= s.start.z - 96.f && len2D(s.end - s.start) <= 64.f;
        if (!s.inWaterExit && !in.onGround &&
            (!upwardJump || in.vel.z >= 0.f || (along <= 0.f && along >= -16.f && in.pos.z <= s.start.z - 2.f && in.vel.z < -20.f)) &&
            ((stepDrop && along <= 16.f && range <= 64.f) || (along <= 12.f && range <= 48.f) ||
             (upwardJump && in.vel.z >= 40.f && in.pos.z > s.start.z + 8.f && along <= 36.f && range <= 56.f))) {
            enter(AirControl);
            break;
        }
        const bool tightUpCrouch = s.crouchStart && !s.inWaterExit && !longJump && s.needsCrouch &&
                                   s.end.z > s.start.z + kStepHeight;
        const float span = len2D(s.end - s.start);
        const float effectiveSpan = span + 2.f * std::max(0.f, s.end.z - s.start.z);
        const bool maxRangeJump = longJump && effectiveSpan >= 185.f && s.end.z >= s.start.z - 16.f;
        const float fwdVel = dot(xy(in.vel), dir);
        const float latOff = cabs(delta.x * dir.y - delta.y * dir.x);
        const float signedLatErr = (in.pos.x - s.end.x) * (-dir.y) + (in.pos.y - s.end.y) * dir.x;
        const float signedLatVel = in.vel.x * (-dir.y) + in.vel.y * dir.x;
        const float latVel = cabs(signedLatVel);
        const bool divergingLat = signedLatErr * signedLatVel > 0.f && latVel > .25f * fwdVel;
        const bool overshootingLat = in.onGround && upwardJump && !longJump && !s.inWaterExit &&
                                     latVel > 160.f && latVel > 2.f * std::max(0.f, fwdVel);
        const bool needTakeoffHeight = upwardJump && !s.inWaterExit && in.onGround &&
                                       in.pos.z < s.start.z - 12.f &&
                                       ((range > 12.f && (along > 4.f || along < -12.f)) ||
                                        s.end.z - in.pos.z > 64.f);
        if (needTakeoffHeight && s.totalTimeSec < 1.2f) s.stateTimeSec = 0.f;
        const float trigger = s.inWaterExit ? 48.f : (maxRangeJump ? 12.f : (longJump ? 30.f : (tightUpCrouch ? 12.f : std::max(kPlayerRadius * 1.5f, 24.f))));
        const float minWait = longJump ? .65f : .35f;
        const float steerCut = longJump ? 24.f : (tightUpCrouch ? 4.f : 8.f);
        if ((along > steerCut || needTakeoffHeight || (!s.inWaterExit && upwardJump && latOff > 20.f)) && range > 12.f) out.wishVelocity = norm(delta) * in.maxSpeed;
        else if (along <= steerCut) {
            const Vec3 toEnd = xy(s.end - in.pos);
            const Vec3 toEndDir = lenSq(toEnd) > 1e-4f ? norm(toEnd) : dir;
            out.wishVelocity = (s.inWaterExit && dot(toEndDir, dir) < 0.7f ? dir : toEndDir) * in.maxSpeed;
        }
        if (overshootingLat && s.stateTimeSec < .45f) {
            const Vec3 brakeVec{delta.x * 4.f - in.vel.x, delta.y * 4.f - in.vel.y, 0.f};
            if (lenSq(brakeVec) > 1e-4f) out.wishVelocity = norm(brakeVec) * in.maxSpeed;
        }
        out.jump = s.inWaterExit && s.end.z > in.pos.z + 8.f &&
                   (in.submerged || along <= 28.f || s.start.z > in.pos.z + 16.f);
        const float dropLead = (s.end.z < s.start.z - 16.f && fwdVel >= .85f * s.requiredSpeed) ? 0.10f : 0.08f;
        const bool wideFlatGap = longJump && effectiveSpan >= 168.f && s.end.z >= s.start.z - 16.f;
        const float emergencyFrac = wideFlatGap ? .62f : (along <= -2.f ? .30f : .35f);
        const bool edgeCross = !s.inWaterExit && span >= 112.f && range <= 40.f &&
            ((!divergingLat && along <= (maxRangeJump ? std::max(10.f, fwdVel * 0.075f) : std::max(14.f, fwdVel * dropLead)) && fwdVel >= .62f * s.requiredSpeed) ||
             (along <= 6.f && fwdVel >= emergencyFrac * s.requiredSpeed));
        const bool tightReady = tightUpCrouch && range <= trigger && along <= 5.f &&
                                ((fwdVel >= 60.f && latVel <= .55f * fwdVel) ||
                                 (s.stateTimeSec >= .25f && fwdVel >= 0.f && latVel <= 60.f));
        const float upLipAlong = span >= 44.f ? std::max(1.f, std::min(12.f, fwdVel * 0.08f)) : 1.f;
        const bool badDiverge = upwardJump && divergingLat &&
                                ((latOff > 6.f && latVel > 100.f) ||
                                 (span < 44.f && s.end.z >= s.start.z + 32.f && latVel > (latOff > 10.f ? 35.f : 60.f)));
        const bool alignedTakeoff = (upwardJump ? (along <= upLipAlong && !divergingLat && !overshootingLat) : along <= 6.f) ||
                                    (!overshootingLat && !badDiverge && latVel <= .55f * fwdVel);
        const bool highWideUp = span >= 60.f && upwardJump;
        const bool highShortUp = span >= 36.f && s.end.z >= s.start.z + 48.f;
        const bool lipSpeedReady = highWideUp ? fwdVel >= 110.f
            : (span >= 44.f ? fwdVel >= 60.f : (fwdVel >= 40.f || (s.stateTimeSec >= .12f && !highShortUp && (fwdVel >= 25.f || (span <= 36.f && latOff <= 12.f)) && (!lowVentEntry || fwdVel >= 10.f))));
        const bool lipEdgeUrgent = s.stateTimeSec >= .08f && !badDiverge &&
                                   along <= std::max(4.f, fwdVel * 0.09f) &&
                                   latOff <= (divergingLat ? 16.f : 20.f) && fwdVel >= 75.f &&
                                   latVel <= (upwardJump ? std::min(150.f, (!divergingLat && along <= 0.f) ? fwdVel * 1.25f : fwdVel) : fwdVel);
        const bool lipUp = !s.inWaterExit && !longJump && !tightUpCrouch &&
                           s.end.z > s.start.z + kStepHeight &&
                           along <= std::max(10.f, fwdVel * 0.11f) && range <= 24.f &&
                           ((lipSpeedReady && alignedTakeoff) || lipEdgeUrgent);
        const bool lipFlat = !s.inWaterExit && !longJump && !tightUpCrouch && !upwardJump && !stepDrop &&
                             along <= std::max(6.f, fwdVel * 0.08f) && range <= 32.f && fwdVel >= 80.f && !divergingLat;
        const bool wallBlockedUp = upwardJump && !longJump && !s.inWaterExit && !tightUpCrouch &&
            span <= 36.f && along <= 12.f && range <= 28.f && fwdVel >= -5.f && fwdVel <= 15.f &&
            latVel <= 25.f && s.stateTimeSec >= .25f;
        const bool waterExitReady = s.inWaterExit &&
            (along <= 16.f || (along <= 28.f && fwdVel >= 40.f && latVel <= .75f * fwdVel) ||
             (s.stateTimeSec >= .35f && along <= 32.f));
        const bool timeoutJump = (s.stateTimeSec >= .85f && range <= 20.f && fwdVel >= 0.f) || s.stateTimeSec >= 1.6f;
        const bool minWaitSpeedOk = (upwardJump && !s.inWaterExit && (span >= 44.f || highShortUp))
            ? (fwdVel >= (span >= 44.f ? 60.f : 40.f) && latVel <= std::max(60.f, .75f * fwdVel))
            : (fwdVel >= 0.f && latVel <= std::max(80.f, 1.5f * fwdVel));
        const bool minWaitReady = s.stateTimeSec >= minWait && !divergingLat && minWaitSpeedOk;
        const bool ventWaitDuck = lowVentEntry && s.totalTimeSec < .55f;
        if (timeoutJump || (!stepDrop && !needTakeoffHeight && !ventWaitDuck && (edgeCross || tightReady || lipUp || lipFlat || wallBlockedUp || (!tightUpCrouch && range <= trigger &&
            (waterExitReady || (fwdVel >= (longJump ? .9f : .7f) * s.requiredSpeed && alignedTakeoff) || minWaitReady))))) {
            enter(ArmJump);
            out.jump = out.hasSeq = true;
            out.seq = s.armSeq = in.nextSeq;
            out.crouch = s.needsCrouch;
        }
        break;
    }
    case ArmJump:
        out.crouch = s.needsCrouch;
        if (tookOff) {
            out.jump = s.inWaterExit && in.pos.z < s.end.z + 8.f;
            enter(AirControl);
        } else {
            out.jump = true;
            if (!s.armSeq || s.takeoffAttempts > 0) {
                out.hasSeq = true;
                out.seq = s.armSeq = in.nextSeq;
            }
            enter(ConfirmTakeoff);
        }
        break;
    case ConfirmTakeoff:
        out.crouch = s.needsCrouch;
        if (tookOff) {
            enter(AirControl);
        } else {
            out.jump = s.stateTimeSec < .11f;
            if (s.stateTimeSec > .22f) {
                if (++s.takeoffAttempts > 3) return finish(false);
                enter(ArmJump);
            }
        }
        break;
    case AirControl: {
        if (in.inWater && !s.inWaterExit && in.curPoly == s.endPoly && s.end.z <= in.pos.z + 16.f) return finish(true);
        const float pastEnd = dot(xy(in.pos - s.end), dir);
        const bool overUpwardLedge = s.end.z > s.start.z + 4.f && !s.inWaterExit && !in.inWater &&
            in.curPoly == s.endPoly && pastEnd >= 0.f;
        if (overUpwardLedge) {
            const Vec3 v2 = xy(in.vel);
            const float vAlong = dot(v2, dir);
            const Vec3 vLat = v2 - dir * vAlong;
            const float brakeGain = in.vel.z < 0.f ? 0.35f : 0.12f;
            const float brakeCap = (in.vel.z < 0.f && vAlong > 140.f) ? in.maxSpeed : 30.f;
            if (pastEnd > 8.f && vAlong > 20.f) out.wishVelocity = norm(v2) * (-std::min(in.maxSpeed, std::min(brakeCap, (vAlong - 15.f) * brakeGain)));
            else if (pastEnd > 16.f && in.vel.z < 0.f && vAlong > 10.f) out.wishVelocity = norm(v2) * (-std::min(in.maxSpeed, vAlong * brakeGain));
            else if (pastEnd <= 8.f && vAlong < -5.f) out.wishVelocity = dir * in.maxSpeed;
            else if (pastEnd > 8.f && lenSq(vLat) > 1225.f) out.wishVelocity = norm(vLat) * (-std::min(in.maxSpeed, std::min(25.f, (len2D(vLat) - 25.f) * 0.12f)));
            else out.wishVelocity = {};
        } else if (s.inWaterExit || in.inWater ||
                   (s.end.z > s.start.z + 4.f && in.pos.z < s.end.z + 96.f && dot(xy(s.end - in.pos), dir) > 0.f)) {
            const Vec3 toEnd = xy(s.end - in.pos);
            const Vec3 toEndDir = lenSq(toEnd) > 1e-4f ? norm(toEnd) : dir;
            if (s.inWaterExit || in.inWater) {
                out.wishVelocity = (s.inWaterExit && dot(toEndDir, dir) < 0.7f ? dir : toEndDir) * in.maxSpeed;
            } else {
                const Vec3 v2 = xy(in.vel);
                const float vSpd = len2D(v2);
                Vec3 steerDir = toEndDir;
                if (len2D(s.end - s.start) >= 48.f && len2D(toEnd) > 20.f && vSpd > 30.f && dot(v2, toEndDir) > 25.f) {
                    const Vec3 vDir{v2.x / vSpd, v2.y / vSpd, 0.f};
                    const float cross = vDir.x * toEndDir.y - vDir.y * toEndDir.x;
                    if (cabs(cross) > 0.08f)
                        steerDir = cross > 0.f ? Vec3{-vDir.y, vDir.x, 0.f} : Vec3{vDir.y, -vDir.x, 0.f};
                }
                out.wishVelocity = steerDir * in.maxSpeed;
            }
        } else if (!std::is_constant_evaluated()) {
            out.wishVelocity = ComputeAirControlWishVelocity(in.pos, in.vel, s.end, in.maxSpeed, kDefaultGravity, in.airAccel);
        } else {
            out.wishVelocity = {};
        }
        out.crouch = s.needsCrouch
                     || (s.end.z > s.start.z + kStepHeight && in.pos.z < s.end.z + (in.vel.z <= 0.f ? 24.f : 8.f))
                     || (s.inWaterExit && in.pos.z >= s.end.z - kStepHeight)
                     || (longJump && !in.onGround && in.vel.z < 120.f);
        out.jump = s.inWaterExit && in.pos.z < s.end.z + 8.f;
        const bool onDropTopLip = in.onGround && !in.inWater && !s.inWaterExit &&
                                  s.end.z <= s.start.z - 48.f && in.pos.z >= s.start.z - 8.f &&
                                  dot(xy(s.end - in.pos), dir) > 8.f && dot(xy(in.vel), dir) > 20.f &&
                                  s.stateTimeSec < 1.0f;
        if (onDropTopLip) {
            const Vec3 toEnd = xy(s.end - in.pos);
            out.wishVelocity = (lenSq(toEnd) > 1e-4f ? norm(toEnd) : dir) * in.maxSpeed;
        }
        const float drop = std::max(0.f, s.start.z - s.end.z);
        const float minTimeout = s.inWaterExit ? 1.8f : 1.2f;
        const float timeout = std::clamp(.75f + csqrt(2.f * drop / kDefaultGravity), minTimeout, 3.8f);
        const bool slopeStalled = !in.onGround && !in.inWater && s.stateTimeSec >= .55f &&
                                  in.vel.z < -1.f && in.vel.z > -20.f && len2D(in.vel) < 15.f;
        const bool activeFreeFall = !in.onGround && !in.inWater &&
                                    in.pos.z > s.end.z + 16.f && in.vel.z <= -100.f;
        const float effectiveTimeout = activeFreeFall ? std::min(4.5f, timeout * 2.f) : timeout;
        if ((in.onGround && !onDropTopLip && s.stateTimeSec >= .06f) || slopeStalled || s.stateTimeSec >= effectiveTimeout) enter(ConfirmSupport);
        break;
    }
    case ConfirmSupport: {
        const bool zOk = (!longJump && s.end.z > s.start.z + kStepHeight)
            ? (in.pos.z >= s.end.z - kStepHeight && in.pos.z <= s.end.z + 24.f)
            : (cabs(in.pos.z - s.end.z) <= (longJump ? 32.f : 24.f) ||
               (in.inWater && !s.inWaterExit && s.end.z <= in.pos.z + 16.f));
        const float landLatErr = cabs((in.pos.x - s.end.x) * (-dir.y) + (in.pos.y - s.end.y) * dir.x);
        const bool climbedStartOverlap = s.end.z > s.start.z + kStepHeight &&
            in.pos.z >= s.end.z - 8.f && in.pos.z <= s.end.z + 24.f &&
            (len2D(in.pos - s.end) <= 32.f ||
             (in.pos.z >= s.end.z - 4.f && dot(xy(in.pos - s.start), dir) >= 0.f &&
              dot(xy(s.end - in.pos), dir) >= 0.f && landLatErr <= 32.f &&
              len2D(s.end - s.start) <= 80.f));
        const float acceptRadius = (in.inWater && !s.inWaterExit) ? 72.f : (longJump ? 64.f : 48.f);
        return finish(in.curPoly == s.endPoly || climbedStartOverlap ||
                      (in.curPoly != s.startPoly && len2D(in.pos - s.end) <= acceptRadius && zOk));
    }
    case LadderClimb: {
        const bool climbingUp = s.end.z > s.start.z;
        const bool reachedHeight = climbingUp
            ? (in.pos.z >= s.end.z - 2.f && in.pos.z <= s.end.z + 48.f)
            : (cabs(in.pos.z - s.end.z) <= 24.f);
        const bool offTopOrClose = !climbingUp || !in.onLadder || in.onGround || len2D(in.pos - s.end) <= 8.f;
        if (reachedHeight && offTopOrClose && (in.curPoly == s.endPoly || len2D(in.pos - s.end) <= 36.f)) {
            return finish(true);
        }
        const float approachTol = (!in.inWater && len2D(s.end - s.start) >= 12.f) ? 10.f : 20.f;
        const bool approaching = !in.onLadder && cabs(in.pos.z - s.end.z) > 24.f &&
                                 len2D(in.pos - s.start) > approachTol;
        const bool shaftClimb = in.onLadder &&
            ((climbingUp && in.pos.z < s.end.z - 4.f) || (!climbingUp && in.pos.z > s.end.z + 12.f));
        const Vec3 toEnd = xy(s.end - in.pos);
        Vec3 moveDir = dir;
        float moveSpeed = in.maxSpeed;
        if (approaching) {
            const Vec3 toStart = xy(s.start - in.pos);
            moveDir = lenSq(toStart) > 1e-4f ? norm(toStart) : dir;
            moveSpeed = std::clamp(len2D(toStart) * 3.f, std::min(90.f, in.maxSpeed), in.maxSpeed);
        } else if (shaftClimb) {
            const float lat = toEnd.x * (-dir.y) + toEnd.y * dir.x;
            const float corr = cabs(lat) > 14.f ? lat * 0.25f : 0.f;
            const Vec3 blended = len2D(toEnd) > 24.f
                ? toEnd
                : (dir * 24.f + Vec3{-dir.y * corr, dir.x * corr, 0.f});
            moveDir = lenSq(blended) > 1e-4f ? norm(blended) : dir;
        } else {
            moveDir = lenSq(toEnd) > 1e-4f ? norm(toEnd) : dir;
        }
        out.wishVelocity = moveDir * moveSpeed;
        const bool closeToLadder = len2D(in.pos - s.end) <= 28.f;
        if (!in.onLadder && !closeToLadder) {
            out.aimPos = {s.end.x, s.end.y, in.pos.z + 53.f};
        } else if (shaftClimb) {
            out.aimPos = {in.pos.x + moveDir.x * 64.f, in.pos.y + moveDir.y * 64.f,
                          in.pos.z + (climbingUp ? 180.f : -180.f)};
        } else if (climbingUp && in.pos.z < s.end.z + 2.f) {
            out.aimPos = {s.end.x, s.end.y, in.pos.z + 180.f};
        } else if (!climbingUp && in.pos.z > s.end.z + 12.f) {
            out.aimPos = {s.end.x, s.end.y, in.pos.z - 180.f};
        } else {
            out.aimPos = {s.end.x, s.end.y, s.end.z + 53.f};
        }
        out.hasAimPos = true;
        out.jump = !in.onLadder && in.inWater && climbingUp &&
                   (in.submerged || (!closeToLadder && s.start.z > in.pos.z + 16.f) || s.start.z > in.pos.z + 64.f);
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
    Vec3 out = stuckSec < 1.0f ? tangent
        : (stuckSec < 1.8f ? (dir * -.6f + tangent * .8f).normalized()
                           : (dir * -.85f + tangent * .52f).normalized());
    out.z = 0.f;
    for (int i = 0; poly && i < poly->vertCount; ++i) {
        if (poly->neighbors[i] != kBorderDropoff) continue;
        const Vec3 start = nav.verts[poly->verts[i]];
        Vec3 edge = nav.verts[poly->verts[(i + 1) % poly->vertCount]] - start;
        edge.z = 0.f;
        const float len = edge.length();
        if (len < 1e-6f) continue;
        const Vec3 alongDir = edge * (1.f / len);
        Vec3 inw{-alongDir.y, alongDir.x, 0.f};
        if (inw.dot(poly->center - start) < 0.f) inw = inw * -1.f;
        const uint16_t prevNb = poly->neighbors[(i + poly->vertCount - 1) % poly->vertCount];
        const uint16_t nextNb = poly->neighbors[(i + 1) % poly->vertCount];
        const float padStart = prevNb < nav.polyCount ? 0.f : kPlayerRadius;
        const float padEnd = nextNb < nav.polyCount ? 0.f : kPlayerRadius;
        const float sPos = alongDir.dot(bot.pos - start);
        const float gap = inw.dot(bot.pos - start);
        if (sPos >= -padStart && sPos <= len + padEnd && gap < kPlayerRadius * 2.f && out.dot(inw) < 0.f) {
            out = out - inw * out.dot(inw);
            if (out.lengthSq() < 1e-4f) out = inw;
        }
    }
    out.z = 0.f;
    return out.lengthSq() > 1e-6f ? out.normalized() : Vec3{};
}

} // namespace reze::bot_brain

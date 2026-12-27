#pragma once

#include "steering.h"
#include "tactical_types.h"
#include "trace_ring.h"

#include <cmath>
#include <limits>
#include <numbers>

namespace reze::bot_brain {

struct TraceMotor {
    BotActionId prevAction = BotActionId::RetreatFlow;
    float lastSteerDivDeg = 0, lastMaxDanger = 0, lastPeakInterest = 0, lastMoveYaw = 0;
    uint8_t lastUnmasked = 0;
    bool prevStuck = false;
    double nextSample = -1;
};

struct TraceAssignment {
    int8_t lastSoIdx = -1;
    double soAssignTime = 0;
    float bestDist = std::numeric_limits<float>::infinity();
    float bestPathDist = std::numeric_limits<float>::infinity();
    bool soEmittedInteract = false, soEmittedTimeout = false;

    void Assign(int8_t idx, double now) {
        if (idx != lastSoIdx) *this = {idx, now};
    }
};

// One motor bucket per tick. Stamp samples after Drive so CPU time matches the record tick.
struct TraceBatch {
    static constexpr int kBucketSize = 4;
    BotStateFrame64 frames[kBucketSize];
    size_t count = 0;

    static int16_t Velocity(float v) {
        return static_cast<int16_t>(std::round(std::clamp(v, -32768.f, 32767.f)));
    }

    static BotEventRecord64 Event(uint32_t tick, TraceEventType type, int botId, uint32_t entity, Vec3 pos = {}) {
        BotEventRecord64 e{};
        e.tick = tick;
        e.botId = static_cast<uint8_t>(botId);
        e.eventType = static_cast<uint8_t>(type);
        e.entityOrLinkId = entity;
        e.pos[0] = pos.x;
        e.pos[1] = pos.y;
        e.pos[2] = pos.z;
        return e;
    }

    void LinkTraverse(uint32_t tick, const BotAgentView& bot, uint16_t linkId, bool failed) {
        auto e = Event(tick, TraceEventType::LinkTraverse, bot.id, linkId, bot.pos);
        e.flags = e.detail0 = failed;
        trace_ring::PushEvent(e);
    }

    void SoInteract(uint32_t tick, const BotAgentView& bot, TraceAssignment& so, double now, bool issued,
                    float distToObj = 0.f, bool frozen = false,
                    float pathDist = std::numeric_limits<float>::infinity()) {
        if (so.lastSoIdx < 0) return;
        if (frozen) {
            so.soAssignTime = now;
            return;
        }
        const bool interact = issued && !so.soEmittedInteract;
        if (std::isfinite(distToObj)) {
            if (!std::isfinite(so.bestDist)) so.bestDist = distToObj;
            else if (distToObj > 128.f && distToObj < so.bestDist - 32.f) {
                so.bestDist = distToObj;
                so.soAssignTime = now;
            }
        }
        if (std::isfinite(pathDist)) {
            if (!std::isfinite(so.bestPathDist)) so.bestPathDist = pathDist;
            else if (distToObj > 128.f && pathDist < so.bestPathDist - 32.f) {
                so.bestPathDist = pathDist;
                so.soAssignTime = now;
            }
        }
        const double limit = so.soEmittedInteract ? 12.0 : 6.0;
        const bool timeout = !so.soEmittedTimeout && now - so.soAssignTime > limit;
        if (!interact && !timeout) return;
        auto e = Event(tick, TraceEventType::SoInteract, bot.id, static_cast<uint32_t>(so.lastSoIdx), bot.pos);
        if (interact) {
            trace_ring::PushEvent(e);
            so.soEmittedInteract = true;
        }
        if (timeout) {
            e.flags = e.detail0 = 1;
            trace_ring::PushEvent(e);
            so.soEmittedTimeout = true;
        }
    }

    void StageTriggerFired(uint32_t tick, int ent, bool breakableKilled) {
        auto e = Event(tick, TraceEventType::StageTriggerFired, 0, static_cast<uint32_t>(ent));
        e.detail0 = breakableKilled;
        trace_ring::PushEvent(e);
    }

    void InfectionOrDeath(uint32_t tick, int botId, bool infected) {
        auto e = Event(tick, TraceEventType::InfectionOrDeath, botId, 0);
        e.detail0 = infected;
        trace_ring::PushEvent(e);
    }

    void Capture(TraceMotor& m, uint32_t tick, double now, const BotAgentView& bot,
                 const BotDecisionState& d, float stuckSec, float flowDist, bool onGround,
                 const Vec3& move, const LaserDecision& laser, uint16_t activeLinkId = kInvalidLink,
                 const engine::BotMotorAck* ack = nullptr, bool inWater = false) {
        const auto id = static_cast<uint8_t>(bot.id);
        const bool stuck = stuckSec >= .4f;
        auto emit = [&](TraceEventType type, uint16_t detail, uint32_t entity = 0) {
            auto e = Event(tick, type, id, entity, bot.pos);
            e.actionOld = static_cast<uint8_t>(m.prevAction);
            e.actionNew = static_cast<uint8_t>(d.activeAction);
            e.score0Q16 = QuantizeU16(d.actionScore, 4);
            e.score1Q16 = QuantizeU16(d.runnerUpScore, 4);
            e.detail0 = detail;
            trace_ring::PushEvent(e);
        };
        if (m.prevAction != d.activeAction) emit(TraceEventType::IausSwitch, d.zeroConsId);
        if (m.prevStuck != stuck) emit(TraceEventType::StuckTransition, stuck);
        if (laser.action != LaserAction::None)
            emit(TraceEventType::LaserDodge, static_cast<uint16_t>(laser.action), static_cast<uint32_t>(laser.laserIdx));
        m.prevStuck = stuck;
        m.prevAction = d.activeAction;

        // Preserve the phase across bucket jitter, skipping missed intervals.
        if (m.nextSample < 0) m.nextSample = now + (id - 1) * (.05 / kMaxPlayers);
        if (now < m.nextSample) return;
        m.nextSample += .05;
        if (m.nextSample <= now) m.nextSample = now + .05;
        if (bot.polyRef != kInvalidPoly && !std::isfinite(flowDist))
            emit(TraceEventType::FlowDisconnect, bot.polyRef);

        auto& f = frames[count++];
        f = BotStateFrame64{};
        f.tick = tick;
        f.botId = id;
        f.teamFlags = static_cast<uint8_t>(bot.team | (onGround ? 0x80 : 0));
        f.pos[0] = bot.pos.x;
        f.pos[1] = bot.pos.y;
        f.pos[2] = bot.pos.z;
        f.vel[0] = Velocity(bot.vel.x);
        f.vel[1] = Velocity(bot.vel.y);
        f.vel[2] = Velocity(bot.vel.z);
        f.flowDist = flowDist;
        f.navPolyId = bot.polyRef;
        f.targetSoId = static_cast<uint16_t>(d.assignedObjectIdx);
        f.activeLinkId = activeLinkId;
        const bool confirmed = ack && ack->timestamp != 0;
        f.groundEntId = confirmed && ack->groundEnt >= 0 ? static_cast<uint16_t>(ack->groundEnt) : UINT16_MAX;
        f.colrPct = confirmed ? ack->colrPct : 0;
        f.combatTargetId = confirmed ? ack->combatTargetId : 0;
        f.reserved[0] = confirmed ? ack->msec : 0;
        constexpr unsigned kInJump = 1u << 1;
        f.reserved[1] = static_cast<uint8_t>(
            (ack && (ack->requestedButtons & kInJump) ? 1 : 0) |
            (ack && (ack->consumedButtons & kInJump) ? 2 : 0) |
            (ack && (ack->oldButtons & kInJump) ? 4 : 0) | (inWater ? 8 : 0));
        f.viewYawQ = QuantizeAngleDegQ(std::remainder(engine::GetPlayerViewAngles(id).y, 360.f));
        if (move.x || move.y) m.lastMoveYaw = std::atan2(move.y, move.x) * (180.f / std::numbers::pi_v<float>);
        f.moveYawQ = QuantizeAngleDegQ(m.lastMoveYaw);
        f.iausWinId = static_cast<uint8_t>(d.activeAction);
        f.iausRunupId = static_cast<uint8_t>(d.runnerUpAction);
        // Profile biases span [0.1,4], steering interest spans [0,1.25].
        f.winScoreQ16 = QuantizeU16(d.actionScore, 4);
        f.runupScoreQ16 = QuantizeU16(d.runnerUpScore, 4);
        f.zeroConsId = d.zeroConsId;
        f.holdStateFlags = static_cast<uint8_t>(d.hysteresisActive | (d.activeAction == BotActionId::DefendChoke ? 2 : 0));
        f.steerDivDegQ8 = static_cast<uint16_t>(std::round(m.lastSteerDivDeg * 256.f));
        f.stallMs = QuantizeU16(stuckSec * 1000, 65535);
        f.dangerMaxQ8 = static_cast<uint8_t>(QuantizeU16(m.lastMaxDanger, 1) >> 8);
        f.interestMaxQ8 = static_cast<uint8_t>(QuantizeU16(m.lastPeakInterest, 1.25f) >> 8);
        f.unmaskedSectors = m.lastUnmasked;
    }

    void Flush(uint32_t tick, double us) {
        const auto cpu = QuantizeU16(static_cast<float>(us), 65535);
        for (size_t i = 0; i < count; ++i) {
            frames[i].tickCpuUs = cpu;
            trace_ring::PushState(frames[i]);
        }
        count = 0;
        if (us > 700) {
            BotEventRecord64 e{};
            e.tick = tick;
            e.eventType = static_cast<uint8_t>(TraceEventType::TickBudgetSpike);
            e.detail0 = cpu;
            trace_ring::PushEvent(e);
        }
    }
};

} // namespace reze::bot_brain

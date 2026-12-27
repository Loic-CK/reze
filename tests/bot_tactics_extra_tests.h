#pragma once

#include "bots/brain/trace_capture.h"

namespace reze::bot_brain::trace_ring {
inline bool PushEvent(const BotEventRecord64&) noexcept { return true; }
inline bool PushState(const BotStateFrame64&) noexcept { return true; }
} // namespace reze::bot_brain::trace_ring

inline void SoInteractPathDistProgressAroundUTurn() {
    TraceBatch batch;
    BotAgentView bot{};
    bot.id = 1;
    TraceAssignment so{};
    so.Assign(0, 0.0);

    // U-turn: Euclidean distToObj grows 700 -> 1200 -> 800 while pathDist shrinks monotonically.
    batch.SoInteract(0, bot, so, 0.0, false, 700.f, false, 1500.f);
    batch.SoInteract(3000, bot, so, 3.0, false, 1200.f, false, 1200.f);
    batch.SoInteract(6000, bot, so, 6.0, false, 1200.f, false, 900.f);
    batch.SoInteract(9000, bot, so, 9.0, false, 800.f, false, 600.f);
    CHECK(!so.soEmittedTimeout);

    // Once pathDist stalls for > 6s, SoInteract times out.
    batch.SoInteract(15100, bot, so, 15.1, false, 800.f, false, 600.f);
    CHECK(so.soEmittedTimeout);

    // Within 128u, shrinking pathDist does NOT reset the timeout timer.
    so.Assign(1, 0.0);
    batch.SoInteract(0, bot, so, 0.0, false, 100.f, false, 500.f);
    batch.SoInteract(3000, bot, so, 3.0, false, 100.f, false, 400.f);
    CHECK(!so.soEmittedTimeout);
    batch.SoInteract(6100, bot, so, 6.1, false, 100.f, false, 300.f);
    CHECK(so.soEmittedTimeout);
}

inline void NonKeyBarrierIgnoresUpstreamAndOtherFloor() {
    auto n = Grid(6, 1, 100.f, 100.f);
    NavMeshFlowSoA f;
    InitFlowState(n, f);
    uint16_t goal = 5;
    RebuildFlowField(n, f, &goal, 1);

    BspCausalGraph graph;
    auto& b = graph.breakables.emplace_back();
    b.bspIndex = 90;
    b.health = 100.f;
    b.centroid = n.polys[4].center;
    b.mins = {426.f, 26.f, 0.f};
    b.maxs = {474.f, 74.f, 48.f};

    SmartObjectRegistry r;
    NavInfluenceSoA inf;
    SynthesizeSmartObjects(graph, n, f, r);
    CHECK(r.zoneCount == 0);

    int barrierIdx = -1;
    for (int i = 0; i < r.objectCount; ++i) {
        if (r.objects[i].activityTag == ShootBarrier) barrierIdx = i;
    }
    CHECK(barrierIdx >= 0);
    auto& barrier = r.objects[barrierIdx];
    CHECK(barrier.linkedPoly == 4);

    BotTacticalContext bot{};
    bot.id = 1;
    bot.polyRef = 2;
    bot.pos = n.polys[2].center;
    bot.healthFrac = 1.f;
    bot.nearestZombieFlowDelta = 10000.f;

    // 1. Non-zone-key ShootBarrier upstream of bot (same Z) is ignored.
    bot.flowDist = 1000.f;
    f.flowDist[2] = 1000.f;
    f.flowDist[4] = bot.flowDist + 300.f;
    barrier.pos.z = bot.pos.z;
    BotDecisionState state1{};
    RunSlotAuction(n, f, inf, r, &bot, 1, 0.f, &state1);
    CHECK(state1.activeAction == BotActionId::RetreatFlow);

    // 2. When bot is upstream of that barrier (same Z), it IS targeted.
    bot.flowDist = f.flowDist[4] + 300.f;
    f.flowDist[2] = bot.flowDist;
    BotDecisionState state2{};
    RunSlotAuction(n, f, inf, r, &bot, 1, 0.f, &state2);
    CHECK(state2.activeAction == BotActionId::ShootBarrier);

    // 3. Non-zone-key ShootBarrier on another floor (dZ=400u, dist>300u) is ignored.
    barrier.pos.z = bot.pos.z + 400.f;
    CHECK(bot.pos.distTo(barrier.pos) > 300.f);
    BotDecisionState state3{};
    RunSlotAuction(n, f, inf, r, &bot, 1, 0.f, &state3);
    CHECK(state3.activeAction == BotActionId::RetreatFlow);

    // 4. SmartZone-key ShootBarrier is STILL targeted even if upstream.
    barrier.pos.z = bot.pos.z;
    bot.flowDist = 1000.f;
    f.flowDist[2] = 1000.f;
    f.flowDist[4] = bot.flowDist + 300.f;
    r.zoneCount = 1;
    r.zones[0] = SmartZone{};
    r.zones[0].released = false;
    r.zones[0].primaryObjectIdx = static_cast<int8_t>(barrierIdx);
    r.zones[0].doorPoly = kInvalidPoly;
    BotDecisionState state4{};
    RunSlotAuction(n, f, inf, r, &bot, 1, 0.f, &state4);
    CHECK(state4.activeAction == BotActionId::ShootBarrier);
}

inline void RunExtraBotTacticsTests() {
    NonKeyBarrierIgnoresUpstreamAndOtherFloor();
    SoInteractPathDistProgressAroundUTurn();
}

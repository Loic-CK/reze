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

inline void PendingBridgeMarksClearsAndHolds() {
    auto n = Grid(6, 1, 100.f, 100.f);
    NavMeshFlowSoA f;
    InitFlowState(n, f);
    uint16_t goal = 5;
    RebuildFlowField(n, f, &goal, 1);

    BspCausalGraph graph;
    auto& d = graph.doors.emplace_back();
    d.bspIndex = 70;
    d.targetname = "drawbridge";
    d.centroid = n.polys[3].center;
    d.mins = {300.f, 0.f, 0.f};
    d.maxs = {400.f, 100.f, 32.f};
    d.hasOpenSpan = true;
    d.openMins = {190.f, 0.f, -16.f};
    d.openMaxs = {310.f, 100.f, 32.f};
    d.openDurationSec = 2.f;

    auto& act = d.activators.emplace_back();
    act.method = BspActivationMethod::Use;
    act.activatorBspIndex = 71;
    act.activatorTargetname = "bridge_btn";
    act.activatorPos = n.polys[1].center;
    act.totalDelaySec = 1.f;

    SmartObjectRegistry r;
    SynthesizeSmartObjects(graph, n, f, r);
    CHECK(r.zoneCount == 1);
    CHECK((f.polyFlags[2] & PendingBridge) != 0);
    CHECK((f.polyFlags[2] & BlockedDoor) != 0);
    CHECK((f.polyFlags[1] & PendingBridge) == 0);

    const uint16_t corridor[2] = {1, 2};
    const Vec3 nearPortal = {180.f, 50.f, 0.f};
    CHECK(ApproachingPendingBridge(n, f.polyFlags.data(), 1, corridor, 2, nearPortal, {250.f, 0.f, 0.f}));
    CHECK(!ApproachingPendingBridge(n, f.polyFlags.data(), 1, corridor, 2, nearPortal, {-250.f, 0.f, 0.f}));
    CHECK(!ApproachingPendingBridge(n, f.polyFlags.data(), 1, corridor, 2, {120.f, 50.f, 0.f}, {250.f, 0.f, 0.f}));

    OnTriggerActivated(r, f, -1, "bridge_btn");
    CHECK(r.zones[0].active);
    CHECK((f.polyFlags[2] & PendingBridge) != 0);
    OnTriggerActivated(r, f, -1, "drawbridge");
    TickSmartZones(r, f, 4.f);
    CHECK(r.zones[0].released);
    CHECK((f.polyFlags[2] & (BlockedDoor | PendingBridge)) == 0);
    CHECK(!ApproachingPendingBridge(n, f.polyFlags.data(), 1, corridor, 2, nearPortal, {250.f, 0.f, 0.f}));
}

inline void ApproachingPendingBridgeMultiHopNarrowPier() {
    auto n = Grid(4, 1, 16.f, 100.f);
    NavMeshFlowSoA f;
    InitFlowState(n, f);
    f.polyFlags[3] |= PendingBridge;

    const uint16_t corridor[4] = {0, 1, 2, 3};
    // Shared portal (p2, p3) lies at x = 48.f.
    const Vec3 nearPortal = {18.f, 50.f, 0.f}; // 30u from (p2, p3) portal
    CHECK(ApproachingPendingBridge(n, f.polyFlags.data(), 0, corridor, 4, nearPortal, {250.f, 0.f, 0.f}));
    CHECK(!ApproachingPendingBridge(n, f.polyFlags.data(), 0, corridor, 4, nearPortal, {-250.f, 0.f, 0.f}));
    CHECK(!ApproachingPendingBridge(n, f.polyFlags.data(), 0, corridor, 4, {-1.f, 50.f, 0.f}, {250.f, 0.f, 0.f}));
}

inline void ApproachingPendingBridgeSpeedAndNeighborHold() {
    // 1. High-speed approach on a 5-hop corridor.
    auto n5 = Grid(6, 1, 20.f, 100.f);
    NavMeshFlowSoA f5;
    InitFlowState(n5, f5);
    f5.polyFlags[5] |= PendingBridge;
    const uint16_t corridor5[6] = {0, 1, 2, 3, 4, 5};
    // Shared portal (p4, p5) lies at x = 100.f; pos at x = 20.f gives dist = 80u
    // (<= 88u at vel={250,0,0}, > 48u at vel={0,0,0}).
    const Vec3 fastPos = {20.f, 50.f, 0.f};
    CHECK(ApproachingPendingBridge(n5, f5.polyFlags.data(), 0, corridor5, 6, fastPos, {250.f, 0.f, 0.f}, {250.f, 0.f, 0.f}));
    CHECK(!ApproachingPendingBridge(n5, f5.polyFlags.data(), 0, corridor5, 6, fastPos, {250.f, 0.f, 0.f}, {0.f, 0.f, 0.f}));

    // 2. Direct neighbor PendingBridge not present in corridor.
    auto n2 = Grid(2, 1, 100.f, 100.f);
    NavMeshFlowSoA f2;
    InitFlowState(n2, f2);
    f2.polyFlags[1] |= PendingBridge;
    const uint16_t corridor1[1] = {0};
    // Shared portal (p0, p1) lies at x = 100.f; pos at x = 80.f gives dist = 20u.
    const Vec3 nearNeighbor = {80.f, 50.f, 0.f};
    CHECK(ApproachingPendingBridge(n2, f2.polyFlags.data(), 0, corridor1, 1, nearNeighbor, {0.f, 0.f, 0.f}, {120.f, 0.f, 0.f}));
    CHECK(!ApproachingPendingBridge(n2, f2.polyFlags.data(), 0, corridor1, 1, nearNeighbor, {-250.f, 0.f, 0.f}, {-120.f, 0.f, 0.f}));
    // pos at x = 40.f gives dist = 60u (> 56u non-corridor cap at vel={250,0,0}).
    const Vec3 farNeighbor = {40.f, 50.f, 0.f};
    CHECK(!ApproachingPendingBridge(n2, f2.polyFlags.data(), 0, corridor1, 1, farNeighbor, {250.f, 0.f, 0.f}, {250.f, 0.f, 0.f}));
}

inline void PendingBridgeGraceCountsRealTimeAndRearmsUnopenedTrigger() {
    auto makeScene = [](NavMeshData& n, NavMeshFlowSoA& f, SmartObjectRegistry& r) {
        n = Grid(6, 1, 100.f, 100.f);
        InitFlowState(n, f);
        uint16_t goal = 5;
        RebuildFlowField(n, f, &goal, 1);

        BspCausalGraph graph;
        auto& d = graph.doors.emplace_back();
        d.bspIndex = 80;
        d.targetname = "drawbridge";
        d.centroid = n.polys[3].center;
        d.mins = {300.f, 0.f, 0.f};
        d.maxs = {400.f, 100.f, 32.f};
        d.hasOpenSpan = true;
        d.openMins = {190.f, 0.f, -16.f};
        d.openMaxs = {310.f, 100.f, 32.f};
        d.openDurationSec = 2.f;

        auto& act = d.activators.emplace_back();
        act.method = BspActivationMethod::Use;
        act.activatorBspIndex = 81;
        act.activatorTargetname = "bridge_btn";
        act.activatorPos = n.polys[1].center;
        act.totalDelaySec = 1.f;

        SynthesizeSmartObjects(graph, n, f, r);
        CHECK(r.zoneCount == 1 && r.zones[0].blockedPolyCount > 0);
    };

    // (a) Real-time 6s grace countdown in 0.1f ticks, (b) re-arm state, (c) re-activate + door trigger releases.
    NavMeshData n;
    NavMeshFlowSoA f;
    SmartObjectRegistry r;
    makeScene(n, f, r);
    auto& z = r.zones[0];
    const uint16_t spanPoly = z.blockedPolys[0];
    auto& primary = r.objects[z.primaryObjectIdx];
    CHECK((f.polyFlags[spanPoly] & PendingBridge) != 0);

    OnTriggerActivated(r, f, -1, "bridge_btn");
    CHECK(z.active && !z.released && !z.doorTriggered);
    CHECK(Near(z.doorWaitGraceSec, 6.f));
    CHECK((primary.flags & Completed) != 0 && (primary.flags & Active) == 0);

    // Drain syncTimeRemainingSec (3.0s) in 0.1f ticks; stop at 2.9s to measure grace cleanly.
    for (int i = 0; i < 29; ++i) TickSmartZones(r, f, 0.1f);
    CHECK(z.active && Near(z.doorWaitGraceSec, 6.f));

    // At 5.5s of grace elapsed (56 ticks of 0.1f from sync=0.1f), still locked and active.
    for (int i = 0; i < 55; ++i) TickSmartZones(r, f, 0.1f);
    CHECK(z.active && !z.released && z.rearmCount == 0);
    CHECK(z.doorWaitGraceSec > 0.f);
    CHECK((f.polyFlags[spanPoly] & PendingBridge) != 0);

    // By 6.1s of grace, zone re-arms without releasing PendingBridge.
    for (int i = 0; i < 7; ++i) TickSmartZones(r, f, 0.1f);
    CHECK(!z.active && !z.released && z.rearmCount == 1);
    CHECK((primary.flags & Active) != 0 && (primary.flags & Completed) == 0);
    CHECK((f.polyFlags[spanPoly] & PendingBridge) != 0);
    CHECK(Near(z.syncTimeRemainingSec, 0.f) && Near(z.doorWaitGraceSec, 0.f));

    // Re-activating primary and firing the door trigger clears PendingBridge after openDurationSec.
    OnTriggerActivated(r, f, -1, "bridge_btn");
    CHECK(z.active && !z.doorTriggered);
    OnTriggerActivated(r, f, -1, "drawbridge");
    CHECK(z.doorTriggered);
    TickSmartZones(r, f, 3.1f);
    CHECK(z.released && z.rearmCount == 0);
    CHECK((f.polyFlags[spanPoly] & (BlockedDoor | PendingBridge)) == 0);

    // (d) Failsafe: after 2 re-arms with no doorTriggered, expiring grace releases PendingBridge.
    NavMeshData n2;
    NavMeshFlowSoA f2;
    SmartObjectRegistry r2;
    makeScene(n2, f2, r2);
    auto& z2 = r2.zones[0];
    const uint16_t spanPoly2 = z2.blockedPolys[0];

    for (int attempt = 1; attempt <= 2; ++attempt) {
        OnTriggerActivated(r2, f2, -1, "bridge_btn");
        CHECK(z2.active && !z2.released);
        for (int i = 0; i < 30; ++i) TickSmartZones(r2, f2, 0.1f);
        for (int i = 0; i < 61; ++i) TickSmartZones(r2, f2, 0.1f);
        CHECK(!z2.active && !z2.released && z2.rearmCount == attempt);
        CHECK((f2.polyFlags[spanPoly2] & PendingBridge) != 0);
    }

    // 3rd attempt expires grace -> bounded failsafe releases PendingBridge.
    OnTriggerActivated(r2, f2, -1, "bridge_btn");
    for (int i = 0; i < 30; ++i) TickSmartZones(r2, f2, 0.1f);
    for (int i = 0; i < 61; ++i) TickSmartZones(r2, f2, 0.1f);
    CHECK(!z2.active && z2.released && z2.rearmCount == 0);
    CHECK((f2.polyFlags[spanPoly2] & (BlockedDoor | PendingBridge)) == 0);
}

inline void UseTriggerStandoffHoldsInsideUseRangeUntilTimeout() {
    CHECK(ShouldHoldForUseTrigger(true, 60.f, 0.f));
    CHECK(!ShouldHoldForUseTrigger(true, 70.f, 0.f));
    CHECK(!ShouldHoldForUseTrigger(true, 60.f, 0.85f));
    CHECK(!ShouldHoldForUseTrigger(false, 40.f, 0.f));
    CHECK(ShouldHoldAfterUseTrigger(true, true, false, true));
    CHECK(!ShouldHoldAfterUseTrigger(false, true, false, true));
    CHECK(!ShouldHoldAfterUseTrigger(true, true, true, true));
    CHECK(!ShouldHoldAfterUseTrigger(true, true, false, false));

    const Vec3 stepAway = UseTriggerStandoffWish({840.f, -617.f, 1693.f}, {882.f, -617.f, 1705.f}, {}, 45.f, 250.f);
    CHECK(stepAway.x < -100.f);
    const Vec3 brake = UseTriggerStandoffWish({822.f, -617.f, 1693.f}, {882.f, -617.f, 1705.f}, {180.f, 0.f, 0.f}, 60.f, 250.f);
    CHECK(brake.x < -200.f);
    const Vec3 hold = UseTriggerStandoffWish({822.f, -617.f, 1693.f}, {882.f, -617.f, 1705.f}, {10.f, 0.f, 0.f}, 60.f, 250.f);
    CHECK(hold.lengthSq() == 0.f);
    const Vec3 stepAwayElevated = UseTriggerStandoffWish({892.5f, -665.f, 1739.9f}, {882.f, -613.f, 1705.f}, {}, 63.5f, 250.f);
    CHECK(stepAwayElevated.y < -100.f);
}

inline void StuckEscapeThresholdStopBrakeAndSafeFlowDetour() {
    const float crouchBase = StuckProgressThreshold(250.f, true, 0.f, false);
    CHECK(crouchBase >= 16.f && crouchBase <= 17.f);
    CHECK(Near(StuckProgressThreshold(250.f, true, 0.5f, false), 48.f));
    CHECK(Near(StuckProgressThreshold(250.f, true, 0.5f, true), 32.f));

    CHECK(StopBrakeWish({50.f, 0.f, 0.f}, 250.f).lengthSq() == 0.f);
    const Vec3 brake = StopBrakeWish({120.f, 0.f, 0.f}, 250.f);
    CHECK(Near(brake.x, -250.f) && Near(brake.y, 0.f) && Near(brake.z, 0.f));

    auto g = Grid(2, 2, 100.f, 100.f);
    NavMeshFlowSoA gf;
    InitFlowState(g, gf);
    // poly 0 has neighbors 1 and 2 in a 2x2 grid.
    gf.polyFlags[1] = Passable;
    CHECK(!ShouldUseRetreatDetour(g, gf.polyFlags.data(), 0, 1, 2));
    gf.polyFlags[1] = BlockedDoor;
    CHECK(ShouldUseRetreatDetour(g, gf.polyFlags.data(), 0, 1, 2));
    gf.polyFlags[1] = LethalHazard;
    CHECK(ShouldUseRetreatDetour(g, gf.polyFlags.data(), 0, 1, 2));
}

inline void UnnamedTouchOpenDoorDoesNotPermanentlyBlockFlow() {
    auto runCase = [](const char* classname, const char* targetname, bool useOnly) {
        auto n = Grid(4, 1, 100.f, 100.f);
        NavMeshFlowSoA f;
        InitFlowState(n, f);
        uint16_t goal = 3;
        RebuildFlowField(n, f, &goal, 1);

        BspCausalGraph graph;
        auto& d = graph.doors.emplace_back();
        d.bspIndex = 95;
        d.classname = classname;
        d.targetname = targetname;
        d.useOnly = useOnly;
        d.centroid = n.polys[2].center;
        d.mins = {200.f, 0.f, 0.f};
        d.maxs = {300.f, 100.f, 64.f};

        SmartObjectRegistry r;
        SynthesizeSmartObjects(graph, n, f, r);
        return f;
    };

    // a) Unnamed func_door_rotating (useOnly=false, no activators) -> not blocked, no dynamic cost.
    const auto a = runCase("func_door_rotating", "", false);
    CHECK((a.polyFlags[2] & BlockedDoor) == 0);
    CHECK(Near(a.dynamicCost[2], 0.f));

    // b) Unnamed func_door (useOnly=false, no activators) -> not blocked.
    const auto b = runCase("func_door", "", false);
    CHECK((b.polyFlags[2] & BlockedDoor) == 0);

    // c) Unnamed func_door_rotating with useOnly=true -> STILL blocked.
    const auto c = runCase("func_door_rotating", "", true);
    CHECK((c.polyFlags[2] & BlockedDoor) != 0);

    // d) Named func_door_rotating (targetname="gate") -> STILL blocked.
    const auto d = runCase("func_door_rotating", "gate", false);
    CHECK((d.polyFlags[2] & BlockedDoor) != 0);

    // e) Unnamed func_wall_toggle -> STILL blocked.
    const auto e = runCase("func_wall_toggle", "", false);
    CHECK((e.polyFlags[2] & BlockedDoor) != 0);
}

inline void ZombieChaseIgnoresTrivialResidualCongestion() {
    auto n = Grid(4, 2);
    NavMeshFlowSoA f;
    InitFlowState(n, f);
    uint16_t goal = 3;
    RebuildFlowField(n, f, &goal, 1);

    SmartObjectRegistry r;
    NavInfluenceSoA inf;
    BotTacticalContext bots[2]{};
    bots[0].isZombie = true;
    bots[0].id = 1;
    bots[0].polyRef = 0;
    bots[0].pos = n.polys[0].center;
    bots[0].flowDist = f.flowDist[0];

    bots[1].isZombie = false;
    bots[1].id = 2;
    bots[1].polyRef = 3;
    bots[1].pos = n.polys[3].center;
    bots[1].flowDist = 0.f;

    f.congestion[1] = 1.f;
    BotDecisionState s[2]{};
    RunSlotAuction(n, f, inf, r, bots, 2, 0.f, s);
    CHECK(s[0].activeAction == BotActionId::ChaseOrFlank && s[0].goalPoly == 3);

    f.congestion[1] = 100.f;
    BotDecisionState s2[2]{};
    RunSlotAuction(n, f, inf, r, bots, 2, 0.f, s2);
    CHECK(s2[0].activeAction == BotActionId::ChaseOrFlank && s2[0].goalPoly != 3 && s2[0].goalPoly != 1);
}

inline void NonTriggerBotYieldsOutsideActiveUseTriggerArc() {
    SmartObjectRegistry r{};
    r.objectCount = 1;
    r.zoneCount = 1;
    auto& o = r.objects[0];
    o.activityTag = PressTrigger;
    o.flags = Active | RequiresUse;
    o.pos = {100.f, 0.f, 0.f};
    o.claimedMask = 0;
    auto& z = r.zones[0];
    z.primaryObjectIdx = 0;
    z.active = false;
    z.released = false;
    z.doorTriggered = false;

    Vec3 out{};
    constexpr float kSpeed = 250.f;
    // 1. Unclaimed inactive trigger -> false.
    CHECK(!UseTriggerYieldWish(r, BotActionId::RetreatFlow, {50.f, 0.f, 0.f}, {200.f, 0.f, 0.f}, {250.f, 0.f, 0.f}, kSpeed, out));

    // 2. Claimed RequiresUse trigger:
    // stationary inside 68u (50u) steps away; already moving away evacuates unobstructed.
    o.claimedMask = 1;
    CHECK(UseTriggerYieldWish(r, BotActionId::RetreatFlow, {50.f, 0.f, 0.f}, {0.f, 0.f, 0.f}, {0.f, 0.f, 0.f}, kSpeed, out));
    CHECK(out.x < -100.f);
    CHECK(!UseTriggerYieldWish(r, BotActionId::RetreatFlow, {50.f, 0.f, 0.f}, {0.f, 0.f, 0.f}, {-250.f, 0.f, 0.f}, kSpeed, out));
    CHECK(!UseTriggerYieldWish(r, BotActionId::RetreatFlow, {50.f, 0.f, 0.f}, {50.f, 0.f, 0.f}, {-250.f, 0.f, 0.f}, kSpeed, out));

    // 3. Assigned PressTrigger bot inside 68u -> false.
    CHECK(!UseTriggerYieldWish(r, BotActionId::PressTrigger, {60.f, 0.f, 0.f}, {200.f, 0.f, 0.f}, {250.f, 0.f, 0.f}, kSpeed, out));

    // 4. Outer ring (75u) on claimed trigger: heading/coasting in brakes; stationary/away does not.
    const Vec3 brakeCoast = StopBrakeWish({100.f, 0.f, 0.f}, kSpeed);
    const Vec3 brakeStill = StopBrakeWish({0.f, 0.f, 0.f}, kSpeed);
    CHECK(UseTriggerYieldWish(r, BotActionId::RetreatFlow, {25.f, 0.f, 0.f}, {0.f, 0.f, 0.f}, {250.f, 0.f, 0.f}, kSpeed, out));
    CHECK(std::abs(out.x - brakeStill.x) < 1e-4f && std::abs(out.y - brakeStill.y) < 1e-4f && std::abs(out.z - brakeStill.z) < 1e-4f);
    CHECK(UseTriggerYieldWish(r, BotActionId::RetreatFlow, {25.f, 0.f, 0.f}, {100.f, 0.f, 0.f}, {0.f, 0.f, 0.f}, kSpeed, out));
    CHECK(std::abs(out.x - brakeCoast.x) < 1e-4f && std::abs(out.y - brakeCoast.y) < 1e-4f && std::abs(out.z - brakeCoast.z) < 1e-4f);
    CHECK(!UseTriggerYieldWish(r, BotActionId::RetreatFlow, {25.f, 0.f, 0.f}, {0.f, 0.f, 0.f}, {0.f, 0.f, 0.f}, kSpeed, out));
    CHECK(!UseTriggerYieldWish(r, BotActionId::RetreatFlow, {25.f, 0.f, 0.f}, {-200.f, 0.f, 0.f}, {-250.f, 0.f, 0.f}, kSpeed, out));

    // 5. Active swinging zone (claimedMask=0): inner ring steps away; d2==0 falls back to StopBrakeWish.
    o.claimedMask = 0;
    z.active = true;
    z.doorTriggered = false;
    CHECK(UseTriggerYieldWish(r, BotActionId::RetreatFlow, {50.f, 0.f, 0.f}, {0.f, 0.f, 0.f}, {250.f, 0.f, 0.f}, kSpeed, out));
    CHECK(out.x < -100.f);
    CHECK(UseTriggerYieldWish(r, BotActionId::RetreatFlow, {100.f, 0.f, 0.f}, {100.f, 0.f, 0.f}, {0.f, 0.f, 0.f}, kSpeed, out));
    CHECK(std::abs(out.x - brakeCoast.x) < 1e-4f && std::abs(out.y - brakeCoast.y) < 1e-4f && std::abs(out.z - brakeCoast.z) < 1e-4f);
    CHECK(!UseTriggerYieldWish(r, BotActionId::RetreatFlow, {50.f, 0.f, 0.f}, {0.f, 0.f, 0.f}, {-250.f, 0.f, 0.f}, kSpeed, out));

    // 6. Once doorTriggered=true -> false.
    z.doorTriggered = true;
    CHECK(!UseTriggerYieldWish(r, BotActionId::RetreatFlow, {50.f, 0.f, 0.f}, {200.f, 0.f, 0.f}, {250.f, 0.f, 0.f}, kSpeed, out));

    // 7. Rotating-activator sweep clearance (hinge differs from closed centroid).
    z.released = false;
    z.doorTriggered = false;
    z.active = false;
    o.flags = Active | RequiresUse;
    o.claimedMask = 1;
    o.pos = {125.f, 0.f, 0.f};
    o.sweepOrigin = {100.f, 0.f, 0.f};
    o.sweepClearRadius = 98.f;
    // Stationary bot at {45,0,0} (80u from centroid, 55u from hinge) actively steps away.
    out = {};
    CHECK(UseTriggerYieldWish(r, BotActionId::RetreatFlow, {45.f, 0.f, 0.f}, {0.f, 0.f, 0.f}, {0.f, 0.f, 0.f}, kSpeed, out));
    CHECK(out.x < -100.f);
    // Outer ring bot at {-5,0,0} (105u from hinge, in 98..114u): heading in brakes; stationary does not.
    out = {};
    CHECK(UseTriggerYieldWish(r, BotActionId::RetreatFlow, {-5.f, 0.f, 0.f}, {0.f, 0.f, 0.f}, {250.f, 0.f, 0.f}, kSpeed, out));
    CHECK(std::abs(out.x - brakeStill.x) < 1e-4f && std::abs(out.y - brakeStill.y) < 1e-4f && std::abs(out.z - brakeStill.z) < 1e-4f);
    CHECK(!UseTriggerYieldWish(r, BotActionId::RetreatFlow, {-5.f, 0.f, 0.f}, {0.f, 0.f, 0.f}, {0.f, 0.f, 0.f}, kSpeed, out));
}

inline void DrawbridgeOpenSpanSourceSnapsOutsideAndDoorPolyClears() {
    auto n = Grid(6, 1, 100.f, 100.f);
    NavMeshFlowSoA f;
    InitFlowState(n, f);
    uint16_t goal = 5;
    RebuildFlowField(n, f, &goal, 1);

    BspCausalGraph graph;
    auto& d = graph.doors.emplace_back();
    d.bspIndex = 91;
    d.classname = "func_door_rotating";
    d.targetname = "drawbridge2";
    d.centroid = n.polys[2].center;
    d.mins = {200.f, 0.f, 0.f};
    d.maxs = {300.f, 100.f, 32.f};
    d.hasOpenSpan = true;
    d.openMins = {190.f, 0.f, -16.f};
    d.openMaxs = {410.f, 100.f, 32.f};
    d.openDurationSec = 2.f;

    auto& act = d.activators.emplace_back();
    act.method = BspActivationMethod::Use;
    act.activatorBspIndex = 92;
    act.activatorTargetname = "bridge_lever";
    act.activatorPos = {220.f, 50.f, 16.f};
    act.totalDelaySec = 1.f;

    SmartObjectRegistry r;
    SynthesizeSmartObjects(graph, n, f, r);
    CHECK(r.zoneCount == 1);
    const auto& z = r.zones[0];
    CHECK(z.doorPoly == 2);
    CHECK((f.polyFlags[z.doorPoly] & (BlockedDoor | PendingBridge)) == (BlockedDoor | PendingBridge));
    CHECK(r.objects[z.primaryObjectIdx].linkedPoly == 1);
    CHECK((f.polyFlags[1] & (BlockedDoor | PendingBridge)) == 0);

    OnTriggerActivated(r, f, -1, "bridge_lever");
    OnTriggerActivated(r, f, -1, "drawbridge2");
    TickSmartZones(r, f, 4.f);
    CHECK(z.released);
    CHECK((f.polyFlags[z.doorPoly] & (BlockedDoor | PendingBridge)) == 0);
}

inline void TouchOpenDrawbridgeSynthesizesTouchTriggerOutsideSpan() {
    auto n = Grid(6, 1, 100.f, 100.f);
    NavMeshFlowSoA f;
    InitFlowState(n, f);
    uint16_t goal = 5;
    RebuildFlowField(n, f, &goal, 1);

    BspCausalGraph graph;
    auto& d = graph.doors.emplace_back();
    d.bspIndex = 96;
    d.classname = "func_door_rotating";
    d.targetname = "";
    d.centroid = n.polys[1].center;
    d.mins = {100.f, 0.f, 0.f};
    d.maxs = {200.f, 100.f, 32.f};
    d.hasOpenSpan = true;
    d.openMins = {190.f, 0.f, -16.f};
    d.openMaxs = {410.f, 100.f, 32.f};
    d.openDurationSec = 2.f;

    auto& act = d.activators.emplace_back();
    act.activatorBspIndex = d.bspIndex;
    act.activatorClassname = d.classname;
    act.activatorTargetname = "";
    act.activatorPos = {d.centroid.x, d.centroid.y, d.mins.z + 32.f};
    act.method = BspActivationMethod::Touch;
    act.totalDelaySec = 0.f;
    act.depth = 1;

    SmartObjectRegistry r;
    SynthesizeSmartObjects(graph, n, f, r);
    CHECK(r.zoneCount == 1);
    const auto& z = r.zones[0];
    const auto& trig = r.objects[z.primaryObjectIdx];
    CHECK(z.doorPoly == 2);
    CHECK(trig.linkedPoly == 1);
    CHECK(z.doorPoly != trig.linkedPoly);
    CHECK((f.polyFlags[z.doorPoly] & (BlockedDoor | PendingBridge)) == (BlockedDoor | PendingBridge));
    CHECK(z.blockedPolyCount > 0);
    for (uint8_t i = 0; i < z.blockedPolyCount; ++i) {
        CHECK((f.polyFlags[z.blockedPolys[i]] & (BlockedDoor | PendingBridge)) == (BlockedDoor | PendingBridge));
    }
    CHECK((f.polyFlags[trig.linkedPoly] & (BlockedDoor | PendingBridge)) == 0);
    CHECK(trig.activityTag == PressTrigger);
    CHECK((trig.flags & RequiresTouch) != 0);
    CHECK((trig.flags & RequiresUse) == 0);

    OnTriggerActivated(r, f, d.bspIndex, "");
    CHECK(z.active && z.doorTriggered);
    TickSmartZones(r, f, 2.5f);
    CHECK(z.released);
    CHECK((f.polyFlags[z.doorPoly] & (BlockedDoor | PendingBridge)) == 0);
    for (uint8_t i = 0; i < z.blockedPolyCount; ++i) {
        CHECK((f.polyFlags[z.blockedPolys[i]] & (BlockedDoor | PendingBridge)) == 0);
    }
}

inline void VerticalDrawbridgeLocateBaseAndSelfDoorEdictTrigger() {
    auto n = Grid(6, 1, 100.f, 100.f);
    NavMeshFlowSoA f;
    InitFlowState(n, f);
    uint16_t goal = 5;
    RebuildFlowField(n, f, &goal, 1);

    BspCausalGraph graph;
    auto& d = graph.doors.emplace_back();
    d.bspIndex = 40;
    d.classname = "func_door_rotating";
    d.targetname = "";
    d.centroid = {250.f, 50.f, 296.f};
    d.mins = {200.f, 0.f, -23.f};
    d.maxs = {300.f, 100.f, 570.f};
    d.hasOpenSpan = true;
    d.openMins = {200.f, 0.f, -23.f};
    d.openMaxs = {300.f, 100.f, 32.f};
    d.openDurationSec = 2.f;

    auto& act = d.activators.emplace_back();
    act.activatorBspIndex = 40;
    act.activatorClassname = d.classname;
    act.activatorTargetname = "";
    act.activatorPos = {d.centroid.x, d.centroid.y, d.mins.z + 32.f};
    act.method = BspActivationMethod::Touch;
    act.totalDelaySec = 0.f;
    act.depth = 1;

    SmartObjectRegistry r;
    SynthesizeSmartObjects(graph, n, f, r);
    CHECK(r.zoneCount == 1);
    const auto& z = r.zones[0];
    CHECK(z.doorPoly != kInvalidPoly);
    CHECK((f.polyFlags[z.doorPoly] & (BlockedDoor | PendingBridge)) == (BlockedDoor | PendingBridge));

    // Simulate BindObjects: live edict ID bound on PressTrigger, provisional bspIndex kept on DefendChoke.
    r.objects[z.primaryObjectIdx].entityId = 140;
    CHECK(r.objects[z.defendObjectIdx].entityId == 40);

    OnTriggerActivated(r, f, 140, "");
    CHECK(z.active && z.doorTriggered && Near(z.doorWaitGraceSec, 0.f));
    TickSmartZones(r, f, 2.5f);
    CHECK(z.released);
    CHECK((f.polyFlags[z.doorPoly] & (BlockedDoor | PendingBridge)) == 0);
}

inline void RunExtraBotTacticsTests() {
    NonKeyBarrierIgnoresUpstreamAndOtherFloor();
    SoInteractPathDistProgressAroundUTurn();
    PendingBridgeMarksClearsAndHolds();
    ApproachingPendingBridgeMultiHopNarrowPier();
    ApproachingPendingBridgeSpeedAndNeighborHold();
    PendingBridgeGraceCountsRealTimeAndRearmsUnopenedTrigger();
    UseTriggerStandoffHoldsInsideUseRangeUntilTimeout();
    StuckEscapeThresholdStopBrakeAndSafeFlowDetour();
    UnnamedTouchOpenDoorDoesNotPermanentlyBlockFlow();
    ZombieChaseIgnoresTrivialResidualCongestion();
    NonTriggerBotYieldsOutsideActiveUseTriggerArc();
    DrawbridgeOpenSpanSourceSnapsOutsideAndDoorPolyClears();
    TouchOpenDrawbridgeSynthesizesTouchTriggerOutsideSpan();
    VerticalDrawbridgeLocateBaseAndSelfDoorEdictTrigger();
}

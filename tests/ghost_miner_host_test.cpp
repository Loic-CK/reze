#include "bots/brain/ghost_io.h"
#include "bots/brain/ghost_miner.h"
#include "bots/brain/nav_flow.h"
#include "bots/brain/nav_io.h"
#include "bots/brain/smart_objects.h"

#include <algorithm>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <filesystem>
#include <limits>
#include <random>

namespace {
using namespace reze::bot_brain;
namespace fs = std::filesystem;
using Bytes = std::vector<uint8_t>;

#define CHECK(expr) do { if (!(expr)) { std::fprintf(stderr, "%d: %s\n", __LINE__, #expr); std::exit(1); } } while (0)

DemoSample Sample(uint16_t p, float x, float y = 0, float z = 0, uint16_t buttons = 0,
                  uint8_t flags = FlagOnGround) {
    DemoSample s;
    s.polyRef = p;
    s.feetPos = {x, y, z};
    s.buttons = buttons;
    s.flags = flags;
    return s;
}

DemoRecording Demo(std::initializer_list<DemoSample> samples) {
    DemoRecording d;
    d.samples = samples;
    std::strcpy(d.mapName, "ze_test");
    for (size_t i = 0; i < d.samples.size(); ++i) d.samples[i].timeSec = float(i);
    return d;
}

void Pair(DemoRecording& d, float delay) {
    DemoEvent use, door;
    use.type = uint8_t(DemoEventType::EntityUse);
    use.timeSec = 1;
    use.entityId = -42;
    std::strcpy(use.targetname, "lever");
    door.type = uint8_t(DemoEventType::DoorUnblocked);
    door.polyRef = 5;
    door.timeSec = 1+delay;
    d.events = {use, door};
}

void Reject(Bytes bytes, auto decode, size_t count, size_t point, size_t poly, size_t name) {
    CHECK(!decode(nullptr, bytes.size()));
    for (size_t n = 0; n < bytes.size(); ++n) CHECK(!decode(bytes.data(), n));
    auto corrupt = [&](size_t at, std::initializer_list<uint8_t> values) {
        auto copy = bytes;
        CHECK(at+values.size() <= copy.size());
        std::copy(values.begin(), values.end(), copy.data()+at);
        CHECK(!decode(copy.data(), copy.size()));
    };
    corrupt(0, {0});
    corrupt(4, {2});
    corrupt(count, {255,255});
    corrupt(point, {0,0,192,127}); // quiet NaN
    corrupt(poly, {0,16});
    auto bad = bytes;
    std::fill_n(bad.data()+name, 64, 'x');
    CHECK(!decode(bad.data(), bad.size()));
    bytes.push_back(0);
    CHECK(!decode(bytes.data(), bytes.size()));
}

void Files(const fs::path& path, const auto& value, auto save, auto load, auto serialize, size_t cap) {
    auto copy = value;
    std::string err;
    CHECK(save(path, value, &err));
    CHECK(load(path, copy, &err));
    Bytes a, b;
    CHECK(serialize(value, a, &err) && serialize(copy, b, &err) && a == b);
    auto alias = path.string()+".link";
    fs::create_symlink(path, alias);
    CHECK(!load(alias, copy, &err));
    CHECK(!save(alias, value, &err));
    fs::create_symlink(path, path.string()+".tmp");
    CHECK(!save(path, value, &err));
    CHECK(load(path, copy, &err));
    fs::resize_file(path, cap+1);
    CHECK(!load(path, copy, &err));
    CHECK(!load(path.parent_path(), copy, &err));
}

void Formats() {
    auto d = Demo({Sample(1, 1, 2, 3, BtnAttack)});
    Pair(d, 3);
    Bytes bytes;
    CHECK(SerializeDemo(d, bytes));
    CHECK(!std::memcmp(bytes.data(), "RZDM", 4));
    DemoRecording copy;
    CHECK(DeserializeDemo(bytes.data(), bytes.size(), copy));
    CHECK(copy.events[0].entityId == -42 && copy.samples[0].feetPos.z == 3);
    Reject(bytes, [&](const uint8_t* p, size_t n) { return DeserializeDemo(p, n, copy); }, 76, 84, 120, 12);
    CHECK(copy.samples.size() == 1);
    d.samples[0].yawDeg = std::numeric_limits<float>::infinity();
    CHECK(!SerializeDemo(d, bytes));
    d.samples[0].yawDeg = 0;

    GhostGraphData g, loaded;
    CHECK(g.polyToNode[0] == kInvalidPoly);
    g.nodeCount = 2;
    g.nodes[0].polyRef = g.nodes[1].polyRef = 1;
    g.nodes[0].holdAffinity = 2;
    g.nodes[1].utility = 1;
    g.nodes[0].edgeCount = 1;
    g.edgeCount = g.linkCount = g.causalCount = 1;
    g.edges[0].toNode = 1;
    g.discoveredLinks[0].startPoly = 1;
    g.discoveredLinks[0].endPoly = 2;
    g.causals[0].doorPoly = 2;
    CHECK(SerializeGhost(g, bytes));
    CHECK(!std::memcmp(bytes.data(), "RZGH", 4));
    CHECK(DeserializeGhost(bytes.data(), bytes.size(), loaded));
    CHECK(loaded.polyToNode[1] == 1 && loaded.polyHoldAffinity[1] == 1);
    constexpr size_t edge = 20+2*25, link = edge+13, causal = link+42;
    Reject(bytes, [&](const uint8_t* p, size_t n) { return DeserializeGhost(p, n, loaded); }, 12, 20, 32, causal);
    for (size_t at : {size_t(42), edge, edge+2, link+24, link+26, causal+78}) {
        auto bad = bytes;
        bad[at] = bad[at+1] = 255;
        if (at == causal+78) bad[at+3] = 191; // negative delay
        CHECK(!DeserializeGhost(bad.data(), bad.size(), loaded));
    }
    CHECK(loaded.nodeCount == 2);
    g.nodes[0].holdAffinity = 1;
    const auto dir = fs::temp_directory_path()/("reze-ghost-"+std::to_string(std::random_device{}()));
    CHECK(fs::create_directory(dir));
    Files(dir/"a.rezedemo", d, SaveDemoFile, LoadDemoFile, SerializeDemo, kMaxDemoFileBytes);
    Files(dir/"b.rezeghost", g, SaveGhostFile, LoadGhostFile, SerializeGhost, kMaxGhostFileBytes);
    fs::remove_all(dir);
}

void Paths(NavMeshData& nav) {
    auto path = Demo({Sample(0,0), Sample(1,80), Sample(2,160), Sample(3,160,100),
                      Sample(4,160,200)});
    DemoRecording demos[]{path, path};
    demos[1].samples[0].feetPos.x = 2;
    GhostGraphData g;
    MineStats stats;
    CHECK(MineGhostGraph(nav, demos, 2, {}, g, &stats));
    CHECK(stats.simplifiedPts == 6 && stats.inputSamples == 10);
    CHECK(g.nodeCount == 3 && g.edgeCount == 2 && g.nodes[1].polyRef == 2);
    CHECK(g.edges[0].traversals == 2);
    CHECK(g.nodes[2].utility == 1 && g.nodes[1].utility > g.nodes[0].utility);
    CHECK(g.nodes[0].utility > 0);
    DemoEvent win;
    win.type = uint8_t(DemoEventType::RoundWin);
    win.polyRef = 1;
    path.events.push_back(win);
    CHECK(MineGhostGraph(nav, &path, 1, {}, g));
    CHECK(g.polyToNode[1] < g.nodeCount && g.nodes[g.polyToNode[1]].utility == 1);
    path.bspChecksum = 99;
    CHECK(!MineGhostGraph(nav, &path, 1, {}, g));
}

void Junction(NavMeshData& nav) {
    DemoRecording demos[]{
        Demo({Sample(0,0,0,0,BtnJump), Sample(1,0,150)}),
        Demo({Sample(0,0,0,0,BtnDuck), Sample(2,0,-150)})
    };
    GhostGraphData g;
    CHECK(MineGhostGraph(nav, demos, 2, {}, g));
    using enum ActionPrimitive;
    float confidence = 0;
    CHECK(QueryGhostEdgeAction(g, 0, 1, Crouch, &confidence) == Jump && confidence == 1);
    CHECK(QueryGhostEdgeAction(g, 0, 2, Jump) == Crouch);
    CHECK(QueryGhostEdgeAction(g, 1, 0, Jump, &confidence) == Run && confidence == 0);
    CHECK(QueryGhostEdgeAction(g, kInvalidPoly, 0, Run) == Run);
    auto& e = g.edges[0];
    e.actionProbQ8[uint8_t(Jump)] = 130;
    e.actionProbQ8[uint8_t(Crouch)] = 125;
    CHECK(QueryGhostEdgeAction(g, 0, 1, Crouch, &confidence) == Crouch);
    CHECK(confidence > .56f && confidence < .58f);
}

void Evidence(NavMeshData& nav) {
    auto flight = Demo({Sample(0,0), Sample(kInvalidPoly,80,0,50,0,0), Sample(1,160),
                        Sample(1,180), Sample(kInvalidPoly,240,0,60,BtnDuck,0), Sample(2,300),
                        Sample(3,300,0,128,0,FlagOnLadder), Sample(4,700),
                        Sample(4,710,0,0,BtnAttack), Sample(4,710)});
    flight.samples[0].vel.x = 213;
    DemoRecording demos[]{flight, flight, flight};
    Pair(demos[0], 40);
    Pair(demos[1], 2);
    Pair(demos[2], 7);
    GhostGraphData g;
    MineStats stats;
    CHECK(MineGhostGraph(nav, demos, 3, {}, g, &stats));
    CHECK(stats.discoveredLinks == 4 && g.linkCount == 4);
    CHECK(g.discoveredLinks[0].type == uint8_t(OffMeshType::Jump));
    CHECK(g.discoveredLinks[0].takeoffSpeed == 213 && g.discoveredLinks[0].endPoly == 1);
    CHECK(g.discoveredLinks[1].type == uint8_t(OffMeshType::CrouchJump));
    CHECK(g.discoveredLinks[2].type == uint8_t(OffMeshType::Ladder) && g.discoveredLinks[2].bidirectional);
    CHECK(g.discoveredLinks[3].type == uint8_t(OffMeshType::Teleport));
    CHECK(g.polyHoldAffinity[4] > .5f && stats.holdPolys == 1);
    CHECK(g.causalCount == 1 && g.causals[0].observations == 3 && g.causals[0].observedDelaySec == 7);

    NavInfluenceSoA inf;
    inf.holdAffinity[0] = .75f;
    SmartObjectRegistry reg;
    for (int i = 0; i < 2; ++i) {
        ApplyGhostToNavAndInfluence(g, nav, inf, reg);
        CHECK(inf.holdAffinity[4] > .5f && inf.holdAffinity[0] == .75f);
        CHECK(nav.offMeshCount == 4 && nav.offMeshLinks.size() == 4);
        CHECK(reg.objectCount == 1 && reg.zoneCount == 1);
        CHECK(reg.objects[0].activityTag == PressTrigger && (reg.objects[0].flags & Active));
        CHECK(reg.objects[0].causalTargetPoly == 5 && reg.objects[0].triggerDelaySec == 7);
        CHECK(reg.zones[0].primaryObjectIdx == 0 && reg.zones[0].doorPoly == 5);
    }
    NavMeshFlowSoA flow;
    OnTriggerActivated(reg, flow, -1, "lever");
    CHECK(reg.zones[0].active && reg.zones[0].syncTimeRemainingSec == 7);
    TickSmartZones(reg, flow, 8);
    CHECK(reg.zones[0].released);
    reg = {};
    reg.zoneCount = kMaxSmartZones;
    ApplyGhostToNavAndInfluence(g, nav, inf, reg);
    CHECK(reg.objectCount == 0);

    nav.polys[0].vertCount = 1;
    nav.polys[0].neighbors[0] = 1;
    MineConfig cfg;
    cfg.maxCausalWindowSec = 10;
    CHECK(MineGhostGraph(nav, demos, 3, cfg, g));
    CHECK(g.linkCount == 3 && g.causals[0].observations == 2 && g.causals[0].observedDelaySec == 4.5f);
}

void GhostBias() {
    NavMeshData nav;
    nav.polyCount = 2;
    nav.polys.resize(2);
    nav.polys[0].flags = nav.polys[1].flags = Passable;
    nav.polys[0].vertCount = 1;
    nav.polys[0].neighbors[0] = 1;
    nav.polys[1].center.x = 80;
    NavMeshFlowSoA flow;
    InitFlowState(nav, flow);
    const uint16_t goal = 1;
    flow.dynamicCost[0] = 10;
    auto distance = [&] {
        RebuildFlowField(nav, flow, &goal, 1);
        return flow.flowDist[0];
    };
    const float baseline = distance();
    CHECK(flow.ghostBias[0] == 1 && baseline == 90);
    GhostGraphData g;
    NavInfluenceSoA inf;
    SmartObjectRegistry reg;
    g.nodeCount = 3;
    g.nodes[0].polyRef = g.nodes[1].polyRef = 0;
    g.nodes[0].utility = .5f;
    g.nodes[1].utility = .25f;
    g.nodes[2].polyRef = 1;
    g.nodes[2].utility = std::numeric_limits<float>::infinity();
    ApplyGhostToNavAndInfluence(g, nav, inf, reg, &flow);
    CHECK(flow.ghostBias[0] == .875f && flow.ghostBias[1] == 1);
    CHECK(distance() == baseline - 10);
    g.nodes[0].utility = 999.f;
    ApplyGhostToNavAndInfluence(g, nav, inf, reg, &flow);
    CHECK(flow.ghostBias[0] == .75f && distance() == 70);
    flow.ghostBias[0] = -1;
    CHECK(distance() == 70);
    flow.ghostBias[0] = std::numeric_limits<float>::quiet_NaN();
    CHECK(distance() == baseline);
    InitFlowState(nav, flow);
    CHECK(flow.ghostBias[0] == 1);
}

void Capacity() {
    NavMeshData nav;
    nav.polyCount = kMaxGhostNodes+2;
    nav.polys.resize(nav.polyCount);
    std::vector<DemoRecording> demos;
    for (uint16_t i = 1; i < nav.polyCount; ++i)
        demos.push_back(Demo({Sample(0,0), Sample(i,500)}));
    GhostGraphData g;
    CHECK(MineGhostGraph(nav, demos.data(), demos.size(), {}, g));
    CHECK(g.nodeCount == kMaxGhostNodes && g.nodes[0].edgeCount == UINT8_MAX);
    CHECK(g.edgeCount == UINT8_MAX && g.linkCount == kMaxGhostLinks);
    Bytes bytes;
    CHECK(SerializeGhost(g, bytes));

    DemoRecording route;
    for (uint16_t i = 0; i <= 100; ++i)
        route.samples.push_back(Sample(i, 100.f*i, 0, (i%2)*100.f));
    CHECK(MineGhostGraph(nav, &route, 1, {}, g));
    CHECK(g.nodeCount == 101 && g.edgeCount == 100);
    CHECK(std::abs(g.nodes[0].utility-std::pow(.95f, 100)) < 1e-6);
}
} // namespace

int main() {
    NavMeshData nav;
    nav.polyCount = 6;
    nav.polys.resize(nav.polyCount);
    nav.bspChecksum = 123;
    Formats();
    Paths(nav);
    Junction(nav);
    Evidence(nav);
    GhostBias();
    Capacity();
    std::puts("ALL PASS");
}

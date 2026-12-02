#include "engine_api.h"
#include "bots/bot_telemetry_internal.h"

#include <cassert>
#include <chrono>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <limits>
#include <thread>

namespace {
std::string root;
double now = 0;
bool bot = false, alive = true, hltv = false, frozen = false;
int moveType = 3, flags = 1 << 9, airJumps = 0, groundEntity = 0;
int publishCalls = 0;
reze::CsTeam team = reze::CsTeam::CT;
reze::Vec3 position{}, velocity{};
std::vector<reze::bot_nav::LearnedRoute> published;
}

namespace reze::engine {
std::string GetMapName() { return "learning_fixture"; }
std::string GetCstrikeDir() { return root; }
double GetGameTime() { return now; }
bool IsPlayerConnected(int id) { return id == 1; }
bool IsPlayerBot(int) { return bot; }
bool IsPlayerHltv(int) { return hltv; }
bool IsPlayerAlive(int) { return alive; }
bool IsFreezePeriod() { return frozen; }
CsTeam GetPlayerTeam(int) { return team; }
int GetPlayerFlags(int) { return flags; }
int GetPlayerMoveType(int) { return moveType; }
int GetPlayerButtons(int) { return 0; }
int GetPlayerAirJumpsUsed(int) { return airJumps; }
int GetPlayerGroundEntity(int) { return groundEntity; }
Vec3 GetEntityVelocity(int) { return {100, 0, 0}; }
float GetPlayerMaxSpeed(int) { return 250; }
Vec3 GetPlayerOrigin(int) { return position; }
Vec3 GetPlayerVelocity(int) { return velocity; }
int GetPlayerWaterLevel(int) { return 0; }
void LogError(const char* text) { std::cout << text << '\n'; }
}

namespace reze::bot_nav {
void SetLearnedRoutes(const std::vector<LearnedRoute>& routes) { published = routes; ++publishCalls; }
}

void AwaitLoad() {
    for (int i = 0; i < 2000; ++i) {
        reze::bot_telemetry::Pump(now);
        if (reze::bot_telemetry::GetStats().loaded) return;
        std::this_thread::sleep_for(std::chrono::milliseconds(1));
    }
    assert(false && "asynchronous graph load timed out");
}

void CaptureFor(int ticks, bool walk) {
    for (int i = 0; i < ticks; ++i) {
        now += 0.1;
        if (walk && i < 15) position.x += 24;
        velocity = walk && i < 15 ? reze::Vec3{240, 0, 0} : reze::Vec3{};
        reze::bot_telemetry::Capture(1, now);
        reze::bot_telemetry::Pump(now);
    }
}

int main(int argc, char** argv) {
    using namespace reze::bot_telemetry;
    assert(argc == 2);
    root = argv[1];
    std::filesystem::create_directories(root + "/maps");
    std::ofstream(root + "/maps/learning_fixture.bsp") << "synthetic geometry fingerprint";
    OnMapStart();
    AwaitLoad();
    SetContext(1, true);
    BeginRound();
    bot = true;
    CaptureFor(90, true);
    assert(GetStats().nodes == 0 && published.empty());
    bot = false; hltv = true;
    CaptureFor(90, true);
    assert(GetStats().nodes == 0);
    hltv = false; moveType = 8; // noclip
    CaptureFor(90, true);
    assert(GetStats().nodes == 0);
    moveType = 3; frozen = true;
    CaptureFor(90, true);
    assert(GetStats().nodes == 0);
    frozen = false;
    groundEntity = 40;
    CaptureFor(90, true);
    assert(GetStats().nodes == 0);
    groundEntity = 0;
    assert(!SetPlayerTrust(1, std::numeric_limits<float>::quiet_NaN()));
    assert(!SetPlayerTrust(1, 3));
    assert(SetPlayerTrust(1, 0));
    CaptureFor(90, true);
    assert(GetStats().nodes == 0);
    assert(SetPlayerTrust(1, 2));
    BeginRound();
    position = {};
    CaptureFor(15, true);
    assert(GetStats().nodes == 0 && GetStats().pending > 0);
    alive = false;
    CaptureFor(1, false);
    assert(GetStats().pending == 0 && GetStats().nodes == 0);
    alive = true;
    BeginRound();
    position = {};
    CaptureFor(15, true);
    team = reze::CsTeam::Terrorist;
    CaptureFor(1, false);
    assert(GetStats().pending <= 1 && GetStats().nodes == 0);
    team = reze::CsTeam::CT;
    BeginRound();
    position = {};
    CaptureFor(15, true);
    position.x += 4096; // admin teleport, not a learned walk connection
    CaptureFor(80, false);
    assert(GetStats().edges == 0);

    BeginRound();
    position = {};
    const auto publishes = publishCalls;
    CaptureFor(90, true);
    assert(GetStats().edges >= 3);
    assert(published.empty() && publishCalls == publishes);
    const auto edges = GetStats().edges;
    InvalidatePlayer(1);
    position = {};
    CaptureFor(90, true);
    assert(published.empty() && publishCalls == publishes);
    BeginRound();
    position = {};
    CaptureFor(90, true);
    assert(published.empty());
    BeginRound();
    assert(GetStats().edges == edges && published.front().rounds == 2);
    assert(published.front().weight == 4);
    RecordOutcome(1, Outcome::Grenade, position, {512, 0, 36}, true);
    auto hint = GetTacticalHint(position, 1, false);
    assert(hint.valid && hint.grenadeWeight == 2);
    assert(!GetTacticalHint(position, 2, false).valid);
    assert(!GetTacticalHint(position, 1, true).valid);
    RecordOutcome(1, Outcome::Denial, position, {}, false);
    assert(!GetTacticalHint(position, 1, false).valid);
    assert(SetPlayerTrust(1, 2)); // automatic trust cannot undo revocation
    BeginRound();
    CaptureFor(90, true);
    assert(GetStats().edges == edges); // griefer's trust was revoked
    Shutdown();

    OnMapStart();
    AwaitLoad();
    assert(GetStats().edges == edges);
    now += 2; Pump(now);
    assert(!published.empty() && published.front().rounds == 2);
    assert(published.front().weight < 4); // decay exactly once on map load
    Config disabled{};
    disabled.influenceNav = false;
    assert(Configure(disabled));
    now += 2; Pump(now);
    assert(published.empty() && GetStats().edges == edges);
    disabled.influenceNav = true;
    assert(Configure(disabled));
    ResetMapGraph();
    assert(GetStats().edges == 0 && published.empty());
    Shutdown();
    OnMapStart();
    AwaitLoad();
    assert(GetStats().edges == 0);
    Shutdown();

    const std::string path = root + "/addons/reze/data/bot_maps/learning_fixture.rzn";
    std::ofstream(root + "/maps/learning_fixture.bsp", std::ios::trunc) << "changed map geometry";
    OnMapStart();
    AwaitLoad();
    assert(GetStats().edges == 0 && GetStats().lastError.find("BSP changed") != std::string::npos);
    assert(std::filesystem::exists(path + ".rejected"));
    Shutdown();
    std::filesystem::remove(path + ".rejected");

    std::ofstream(path, std::ios::binary | std::ios::trunc) << "bad graph";
    OnMapStart();
    AwaitLoad();
    assert(GetStats().edges == 0 && !GetStats().lastError.empty());
    assert(std::filesystem::exists(path + ".rejected"));
    Shutdown();
    std::filesystem::remove(path + ".rejected");

    // Repeated one-round noise ages out, reclaiming capacity for later stages.
    OnMapStart(); AwaitLoad(); ResetMapGraph(); SetContext(1, true);
    assert(SetPlayerTrust(1, 2, true));
    Config small{};
    small.maxNodes = 5; small.maxEdges = 5;
    assert(Configure(small));
    BeginRound(); position = {}; CaptureFor(90, true);
    assert(GetStats().nodes > 0);
    for (int i = 0; i < 9; ++i) BeginRound();
    assert(GetStats().nodes == 0 && GetStats().edges == 0);
    assert(Configure(Config{}));

    // Only actual air-jump execution changes the traversal kind.
    for (bool doubleJump : {false, true}) {
        ResetMapGraph();
        for (int round = 0; round < 2; ++round) {
            BeginRound(); position = {}; CaptureFor(1, false);
            flags = 0; airJumps = 0;
            position = {24, 0, 24}; CaptureFor(1, false);
            airJumps = doubleJump ? 1 : 0;
            position = {48, 0, 32}; CaptureFor(1, false);
            flags = 1 << 9; airJumps = 0;
            position = {96, 0, 0}; CaptureFor(90, false);
        }
        BeginRound();
        assert(!published.empty());
        assert(published.front().kind == (doubleJump ? reze::bot_nav::NavEdgeKind::DoubleJump : reze::bot_nav::NavEdgeKind::Jump));
    }
    Shutdown();

    // An I/O failure must retain the original graph, without a misleading quarantine.
    std::filesystem::remove(root + "/maps/learning_fixture.bsp");
    const auto originalSize = std::filesystem::file_size(path);
    OnMapStart(); AwaitLoad(); SetContext(1, true); BeginRound();
    position = {}; CaptureFor(90, true); Shutdown();
    assert(std::filesystem::exists(path));
    assert(std::filesystem::file_size(path) == originalSize);
    assert(!std::filesystem::exists(path + ".rejected"));

    ResetMapGraph();
    auto& graph = reze::bot_telemetry::detail::g_state.graph;
    graph = {};
    graph.round = 2;
    for (int i = 0; i < 301; ++i) {
        graph.nodes.push_back({
            {static_cast<float>(i * 64), 0, 36}, {}, 1, false,
            0, 0, 0, 0, 0
        });
    }
    for (int i = 0; i < 300; ++i) {
        graph.edges.push_back({
            static_cast<uint32_t>(i),
            static_cast<uint32_t>(i + 1),
            reze::bot_nav::NavEdgeKind::Walk,
            2.0f,
            2,
            2,
        });
    }
    reze::bot_telemetry::detail::Reindex();
    assert(Configure(Config{}));
    assert(published.size() == 256);
    std::cout << "PASS: real-only capture, survival, movement types, bounded publication, revocation, compaction and safe persistence\n";
}

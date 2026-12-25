#include "bots/brain/trace_capture.h"

#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <filesystem>
#include <fstream>
#include <sys/wait.h>
#include <thread>
#include <unistd.h>

namespace reze::engine {
Vec3 GetPlayerViewAngles(int) { return {0, 270, 0}; }
}

namespace {
using namespace reze::bot_brain;
using namespace trace_ring;
namespace fs = std::filesystem;
#define CHECK(expr) do { if (!(expr)) { std::fprintf(stderr, "%d: %s\n", __LINE__, #expr); std::abort(); } } while (0)

static_assert(sizeof(BotTraceFileHeader) == 88);
static_assert(sizeof(BotStateFrame64) == 64 && alignof(BotStateFrame64) == 64);
static_assert(sizeof(BotEventRecord64) == 64 && alignof(BotEventRecord64) == 64);
static_assert(offsetof(BotStateFrame64, recordKind) == 59 && offsetof(BotEventRecord64, recordKind) == 59);

void TestRing() {
    SpscRing<uint32_t, 4> ring;
    uint32_t item = 0;
    for (uint32_t base = 0; base < 400; base += 4) {
        CHECK(!ring.TryPop(item));
        for (uint32_t i = 0; i < 4; ++i) CHECK(ring.TryPush(base + i));
        CHECK(!ring.TryPush(99));
        for (uint32_t i = 0; i < 4; ++i) CHECK(ring.TryPop(item) && item == base + i);
    }
}

void Stress() {
    SpscRing<BotStateFrame64, 256> ring;
    constexpr uint32_t count = 100000;
    const auto start = std::chrono::steady_clock::now();
    std::thread consumer([&] {
        BotStateFrame64 frame{};
        for (uint32_t i = 0; i < count; ++i) {
            while (!ring.TryPop(frame)) std::this_thread::yield();
            CHECK(frame.tick == i && frame.reserved[3] == static_cast<uint8_t>(i));
        }
    });
    BotStateFrame64 frame{};
    for (uint32_t i = 0; i < count; ++i) {
        frame.tick = i;
        frame.reserved[3] = static_cast<uint8_t>(i);
        while (!ring.TryPush(frame)) std::this_thread::yield();
    }
    consumer.join();
    CHECK(!ring.TryPop(frame));
    const auto elapsed = std::chrono::steady_clock::now() - start;
    std::printf("SPSC %u transfers %.2f ns/op\n", count, std::chrono::duration<double, std::nano>(elapsed).count()/count);
}

void TestFile(const fs::path& dir) {
    const auto file = (dir / "mixed.rezetrace").string();
    BotStateFrame64 frame{};
    frame.pos[2] = 3.5f;
    BotEventRecord64 event{};
    event.eventType = static_cast<uint8_t>(TraceEventType::IausSwitch);
    CHECK(!PushState(frame) && !Stop());
    CHECK(StartFile(file, "ze_test", 123, 42, nullptr, 0x89abcdefu));
    CHECK(IsActive() && GetStats().path == file && !StartFile(file, "ze_test", 1, 0));
    for (uint32_t i = 0; i < 1000; ++i) {
        frame.tick = event.tick = i;
        CHECK(PushState(frame) && PushEvent(event));
    }
    uint64_t written = 0, dropped = 1;
    std::string path;
    CHECK(Stop(&path, &written, &dropped));
    CHECK(path == file && written == 2000 && !dropped && !IsActive());
    std::ifstream input(file, std::ios::binary);
    BotTraceFileHeader header{};
    CHECK(input.read(reinterpret_cast<char*>(&header), sizeof(header)));
    CHECK(!std::memcmp(header.magic, "RZTR", 4) && header.version == 1 && header.recordSize == 64);
    CHECK(header.bspChecksum == 123 && header.seed == 42 && !std::strcmp(header.mapName, "ze_test"));
    CHECK(header.navHash == 0x89abcdefu);
    char bytes[64];
    for (uint32_t i = 0; i < 1000; ++i) {
        frame.tick = event.tick = i;
        CHECK(input.read(bytes, 64) && bytes[59] == 1 && !std::memcmp(bytes, &frame, 64));
        CHECK(input.read(bytes, 64) && bytes[59] == 2 && !std::memcmp(bytes, &event, 64));
    }
    CHECK(input.peek() == EOF);
    const auto link = dir / "link";
    fs::create_symlink(file, link);
    CHECK(!StartFile(link.string(), "ze_test", 1, 0));
    CHECK(fs::file_size(file) == 88 + 2000 * 64);
    CHECK(!Start(dir.string(), "../bad", 0));
    fs::create_directory_symlink(dir, dir / "addons");
    CHECK(!Start(dir.string(), "ze_test", 0));
    fs::remove(dir / "addons");
    CHECK(Start(dir.string(), "ze_test", 0) && Stop(&path));
    CHECK(fs::path(path).parent_path() == dir / "addons/reze/traces");
    std::ifstream legacy(path, std::ios::binary);
    CHECK(legacy.read(reinterpret_cast<char*>(&header), sizeof(header)) && header.navHash == 0);
}

void TestCapture(const fs::path& dir) {
    const auto file = (dir / "capture.rezetrace").string();
    CHECK(StartFile(file, "ze_test", 0, 0));
    TraceBatch batch;
    TraceMotor motor;
    motor.lastSteerDivDeg = 45;
    motor.lastMaxDanger = 1;
    motor.lastUnmasked = 7;
    BotDecisionState decision;
    decision.activeAction = BotActionId::PressTrigger;
    decision.actionScore = 1;
    decision.runnerUpScore = .5f;
    decision.zeroConsId = 2;
    const BotAgentView bot{1, {12,0,0}, {0,100,0}, 3, 2};
    reze::engine::BotMotorAck ack{.requestedButtons=2, .consumedButtons=4, .oldButtons=2, .msec=16,
                                  .groundEnt=103, .timestamp=1, .combatTargetId=8, .colrPct=73};
    for (uint32_t tick = 0; tick <= 50; ++tick) {
        LaserDecision laser;
        if (!tick) laser.action = LaserAction::CrouchJump;
        if (!tick)
            batch.Capture(motor, tick, 0, bot, decision, .5f, INFINITY, true, bot.vel, laser, 5, &ack, true);
        else
            batch.Capture(motor, tick, tick / 1000., bot, decision, .5f, INFINITY, true, bot.vel, laser);
        batch.Flush(tick, tick ? 25 : 701);
    }
    CHECK(Stop());
    std::ifstream input(file, std::ios::binary);
    input.seekg(88);
    auto event = [&](TraceEventType type) {
        BotEventRecord64 e{};
        CHECK(input.read(reinterpret_cast<char*>(&e), sizeof(e)));
        CHECK(e.recordKind == 2 && e.eventType == static_cast<uint8_t>(type));
        return e;
    };
    auto sample = [&] {
        BotStateFrame64 f{};
        CHECK(input.read(reinterpret_cast<char*>(&f), sizeof(f)));
        CHECK(f.recordKind == 1 && f.viewYawQ == -9000 && f.moveYawQ == 9000);
        CHECK(f.steerDivDegQ8 == 45 * 256 && f.dangerMaxQ8 == 255 && f.unmaskedSectors == 7);
        CHECK(f.winScoreQ16 > f.runupScoreQ16 && f.zeroConsId == 2 && f.stallMs == 500);
        return f;
    };
    CHECK(event(TraceEventType::IausSwitch).actionNew == static_cast<uint8_t>(decision.activeAction));
    CHECK(event(TraceEventType::StuckTransition).detail0 == 1);
    CHECK(event(TraceEventType::LaserDodge).botId == 1);
    CHECK(event(TraceEventType::FlowDisconnect).detail0 == 3);
    const auto moving = sample();
    CHECK(moving.tickCpuUs == 701 && moving.activeLinkId == 5 && moving.groundEntId == 103);
    CHECK(moving.combatTargetId == 8 && moving.colrPct == 73);
    CHECK(moving.reserved[0] == 16 && moving.reserved[1] == 0b1101);
    CHECK(event(TraceEventType::TickBudgetSpike).detail0 == 701);
    CHECK(event(TraceEventType::FlowDisconnect).tick == 50);
    const auto missing = sample();
    CHECK(missing.tick == 50 && input.peek() == EOF);
    CHECK(missing.groundEntId == UINT16_MAX && missing.activeLinkId == kInvalidLink);
    CHECK(!missing.combatTargetId && !missing.colrPct && !missing.reserved[0] && !missing.reserved[1]);

    ack.timestamp = 0;
    ack.requestedButtons = ack.oldButtons = 0;
    ack.consumedButtons = 2;
    batch.Capture(motor, 101, .101, bot, decision, .5f, 0, true, bot.vel, {}, 0, &ack);
    const auto& unconfirmed = batch.frames[0];
    CHECK(batch.count == 1 && unconfirmed.activeLinkId == 0 && unconfirmed.groundEntId == UINT16_MAX);
    CHECK(!unconfirmed.colrPct && !unconfirmed.combatTargetId && !unconfirmed.reserved[0]);
    CHECK(unconfirmed.reserved[1] == 0b0010);
}

void TestLiveEvents(const fs::path& dir) {
    const auto file = (dir / "events.rezetrace").string();
    CHECK(StartFile(file, "ze_test", 0, 0));
    TraceBatch batch;
    const BotAgentView bot{3, {12,0,0}};
    batch.LinkTraverse(1, bot, 0, false);
    batch.LinkTraverse(2, bot, 17, true);
    TraceAssignment so;
    so.Assign(4, 1);
    batch.SoInteract(3, bot, so, 1.5, true);
    so.Assign(4, 6);
    batch.SoInteract(4, bot, so, 7.01, true); // Post-interact timeout is 12s; no timeout yet.
    batch.SoInteract(5, bot, so, 13.01, true);
    batch.SoInteract(6, bot, so, 14, true);
    so.Assign(-1, 15);
    batch.SoInteract(7, bot, so, 15, true);
    so.Assign(4, 16);
    batch.SoInteract(8, bot, so, 16, true);
    so.Assign(0, 17);
    batch.SoInteract(9, bot, so, 24, false); // Pre-interact timeout (6s) even if never in range.
    batch.StageTriggerFired(10, 90, false);
    batch.StageTriggerFired(11, 91, true);
    batch.InfectionOrDeath(12, bot.id, true);
    batch.InfectionOrDeath(13, bot.id, false);
    CHECK(Stop());

    std::ifstream input(file, std::ios::binary);
    input.seekg(sizeof(BotTraceFileHeader));
    auto expect = [&](uint32_t tick, TraceEventType type, uint32_t entity, uint16_t detail) {
        BotEventRecord64 e{};
        CHECK(input.read(reinterpret_cast<char*>(&e), sizeof(e)));
        CHECK(e.recordKind == 2 && e.tick == tick && e.eventType == static_cast<uint8_t>(type));
        CHECK(e.entityOrLinkId == entity && e.detail0 == detail);
        CHECK(e.botId == (type == TraceEventType::StageTriggerFired ? 0 : bot.id));
        if (type == TraceEventType::SoInteract || type == TraceEventType::LinkTraverse)
            CHECK(e.flags == detail && e.pos[0] == bot.pos.x);
    };
    expect(1, TraceEventType::LinkTraverse, 0, 0);
    expect(2, TraceEventType::LinkTraverse, 17, 1);
    expect(3, TraceEventType::SoInteract, 4, 0);
    expect(5, TraceEventType::SoInteract, 4, 1);
    expect(8, TraceEventType::SoInteract, 4, 0);
    expect(9, TraceEventType::SoInteract, 0, 1);
    expect(10, TraceEventType::StageTriggerFired, 90, 0);
    expect(11, TraceEventType::StageTriggerFired, 91, 1);
    expect(12, TraceEventType::InfectionOrDeath, 0, 1);
    expect(13, TraceEventType::InfectionOrDeath, 0, 0);
    CHECK(input.peek() == EOF);
}

void TestExit(const fs::path& dir) {
    const auto file = (dir / "exit.rezetrace").string();
    const auto child = fork();
    CHECK(child >= 0);
    if (!child) {
        CHECK(StartFile(file, "ze_exit", 0, 0) && PushEvent({}));
        std::exit(0); // Static teardown must flush even without Stop.
    }
    int status = 0;
    CHECK(waitpid(child, &status, 0) == child && WIFEXITED(status) && WEXITSTATUS(status) == 0);
    CHECK(fs::file_size(file) == 88 + 64);
}
} // namespace

int main() {
    char dir[] = "/tmp/reze-trace-XXXXXX";
    CHECK(mkdtemp(dir));
    TestRing();
    TestFile(dir);
    TestCapture(dir);
    TestLiveEvents(dir);
    TestExit(dir);
    Stress();
    fs::remove_all(dir);
    std::puts("ALL PASS");
}

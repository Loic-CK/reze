#pragma once

#include <algorithm>
#include <cmath>
#include <cstddef>
#include <cstdint>

namespace reze::bot_brain {

struct BotTraceFileHeader {
    char magic[4]{'R','Z','T','R'};
    uint32_t version = 1, bspChecksum = 0, seed = 0, recordSize = 64;
    uint32_t navHash = 0;
    char mapName[64]{};
};
static_assert(sizeof(BotTraceFileHeader) == 88);
static_assert(offsetof(BotTraceFileHeader, navHash) == 20);

enum class TraceRecordKind : uint8_t { StateFrame = 1, Event = 2 };
enum class TraceEventType : uint8_t {
    IausSwitch = 1, SoInteract, LinkTraverse, StuckTransition, FlowDisconnect,
    LaserDodge, StageTriggerFired, InfectionOrDeath, TickBudgetSpike
};

struct alignas(64) BotStateFrame64 {
    uint32_t tick = 0;
    float pos[3]{};
    float flowDist = 0.f;
    int16_t vel[3]{};
    int16_t viewYawQ = 0, moveYawQ = 0;
    uint16_t navPolyId = 0, targetSoId = 0;
    uint16_t winScoreQ16 = 0, runupScoreQ16 = 0;
    uint16_t steerDivDegQ8 = 0, stallMs = 0;
    uint16_t groundEntId = 0, activeLinkId = 0;
    uint16_t tickCpuUs = 0;
    uint8_t botId = 0, teamFlags = 0, iausWinId = 0, iausRunupId = 0;
    uint8_t colrPct = 0, dangerMaxQ8 = 0, interestMaxQ8 = 0, unmaskedSectors = 0;
    uint8_t zeroConsId = 0, holdStateFlags = 0, combatTargetId = 0;
    uint8_t recordKind = static_cast<uint8_t>(TraceRecordKind::StateFrame);
    // reserved[0] = pmMsec, reserved[1] = pmFlags
    // bit0=jumpRequested, bit1=jumpConsumed, bit2=oldJump, bit3=inWater.
    uint8_t reserved[4]{};
};
static_assert(sizeof(BotStateFrame64) == 64 && alignof(BotStateFrame64) == 64);
static_assert(offsetof(BotStateFrame64, recordKind) == 59);

struct alignas(64) BotEventRecord64 {
    uint32_t tick = 0, entityOrLinkId = 0;
    float pos[3]{};
    uint32_t aux0 = 0, aux1 = 0;
    uint16_t score0Q16 = 0, score1Q16 = 0, flags = 0, detail0 = 0;
    uint8_t botId = 0, eventType = 0, actionOld = 0, actionNew = 0;
    uint8_t consQ8[4]{};
    uint8_t pad[15]{};
    uint8_t recordKind = static_cast<uint8_t>(TraceRecordKind::Event);
    uint8_t reserved[4]{};
};
static_assert(sizeof(BotEventRecord64) == 64 && alignof(BotEventRecord64) == 64);
static_assert(offsetof(BotEventRecord64, recordKind) == 59);

inline uint16_t QuantizeU16(float x, float maxVal) {
    if (!(x > 0) || !(maxVal > 0)) return 0;
    return static_cast<uint16_t>(std::round(std::min(x / maxVal, 1.f) * 65535.f));
}

inline int16_t QuantizeAngleDegQ(float deg) {
    if (!std::isfinite(deg)) return 0;
    return static_cast<int16_t>(std::round(std::clamp(deg, -180.f, 180.f) * 100.f));
}

} // namespace reze::bot_brain

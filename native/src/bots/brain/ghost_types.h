#pragma once

#include "tactical_types.h"
#include <array>
#include <cstdint>
#include <vector>

namespace reze::bot_brain {

inline constexpr int kMaxGhostNodes = 512, kMaxGhostEdges = 1536, kMaxGhostLinks = 128;
inline constexpr int kMaxGhostCausals = 64, kMaxActionPrimitives = 8;
inline constexpr int kMaxDemoSamples = 24000, kMaxDemoEvents = 512;
inline constexpr size_t kMaxDemoFileBytes = 32u * 1024u * 1024u;
inline constexpr size_t kMaxGhostFileBytes = 4u * 1024u * 1024u;

enum class ActionPrimitive : uint8_t {
    Run = 0, Jump, CrouchJump, Crouch, Use, FireHold, LadderClimb, Swim
};
enum DemoButtonBits : uint16_t {
    BtnJump = 1u << 0, BtnDuck = 1u << 1, BtnUse = 1u << 2, BtnAttack = 1u << 3,
    BtnForward = 1u << 4, BtnBack = 1u << 5, BtnLeft = 1u << 6, BtnRight = 1u << 7
};
enum DemoFlagBits : uint8_t {
    FlagOnGround = 1u << 0, FlagInWater = 1u << 1, FlagOnLadder = 1u << 2
};
enum class DemoEventType : uint8_t {
    EntityUse = 1, BreakableKilled, DoorUnblocked, Teleport, RoundWin
};

struct DemoSample {
    float timeSec = 0;
    Vec3 feetPos{}, vel{};
    float yawDeg = 0, pitchDeg = 0;
    uint16_t polyRef = kInvalidPoly, buttons = 0;
    uint8_t team = 0, flags = 0;
};

struct DemoEvent {
    float timeSec = 0;
    uint8_t type = 0;
    int32_t entityId = -1;
    uint16_t polyRef = kInvalidPoly;
    Vec3 pos{};
    char targetname[64]{};
};

struct DemoRecording {
    uint32_t version = 1, bspChecksum = 0;
    char mapName[64]{};
    std::vector<DemoSample> samples;
    std::vector<DemoEvent> events;
};

struct GhostNode {
    Vec3 pos{};
    uint16_t polyRef = kInvalidPoly;
    float holdAffinity = 0, utility = 0;
    uint16_t firstEdge = 0;
    uint8_t edgeCount = 0;
};

struct GhostEdge {
    uint16_t toNode = 0;
    uint8_t bestAction = 0;
    uint8_t actionProbQ8[kMaxActionPrimitives]{};
    uint16_t traversals = 0;
};

struct GhostCausalLink {
    char targetname[64]{};
    Vec3 activatorPos{};
    uint16_t doorPoly = kInvalidPoly;
    float observedDelaySec = 0;
    uint16_t observations = 0;
};

struct GhostGraphData {
    uint32_t version = 1, bspChecksum = 0;
    uint16_t nodeCount = 0, edgeCount = 0, linkCount = 0, causalCount = 0;
    std::array<GhostNode, kMaxGhostNodes> nodes{};
    std::array<GhostEdge, kMaxGhostEdges> edges{};
    std::array<OffMeshLink, kMaxGhostLinks> discoveredLinks{};
    std::array<GhostCausalLink, kMaxGhostCausals> causals{};
    std::array<float, kMaxPolys> polyHoldAffinity{};
    std::array<uint16_t, kMaxPolys> polyToNode = [] {
        std::array<uint16_t, kMaxPolys> index{};
        index.fill(kInvalidPoly);
        return index;
    }();
};

} // namespace reze::bot_brain

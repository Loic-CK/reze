#pragma once

#include "engine_api.h"

#include <array>
#include <cstddef>
#include <cstdint>
#include <vector>

namespace reze::bot_brain {

inline constexpr float kPlayerRadius = 16, kStandHeight = 72, kCrouchHeight = 36;
inline constexpr float kStepHeight = 18, kDuckLift = 18, kDefaultGravity = 800;
inline constexpr float kDefaultRunSpeed = 250, kGoldSrcJumpApex = 45, kBeamWidthThreshold = 48;
inline constexpr int kMaxPolys = 4096, kMaxVerts = 16384, kMaxVertsPerPoly = 6;
inline constexpr int kMaxOffMeshLinks = 1024, kMaxVehicles = 16;
inline constexpr int kMaxVehiclePolys = 64, kMaxVehicleVerts = 256;
inline constexpr int kMaxBots = 32, kSteeringSectors = 16, kCorridorCap = 32;
inline constexpr int kDirtyBudgetPerTick = 128, kSpatialGridDim = 64;
inline constexpr int kSpatialGridCells = kSpatialGridDim * kSpatialGridDim;
inline constexpr int kSpatialGridMaxEntries = 16384;
inline constexpr uint16_t kInvalidPoly = 0xffff, kBorderWall = 0xffff, kBorderDropoff = 0xfffe;
inline constexpr uint16_t kInvalidLink = 0xffff;

enum class PolyArea : uint8_t {
    Walkable = 0, Beam, Water, Hazard, Door, Breakable, VehicleDeck
};
enum PolyFlags : uint16_t {
    Passable = 1u << 0, BlockedDoor = 1u << 1, BlockedBreakable = 1u << 2,
    LethalHazard = 1u << 3, BeamEdge = 1u << 4, PortalConditional = 1u << 5,
    CrouchOnly = 1u << 6, PendingBridge = 1u << 7
};
enum class OffMeshType : uint8_t { Jump = 0, CrouchJump, Ladder, Teleport, VehicleBoard };
enum class LaserAction : uint8_t { None = 0, StandSafe, CrouchSafe, CrouchJump, EvadeLateral };

struct NavPoly {
    uint16_t verts[kMaxVertsPerPoly]{};
    uint16_t neighbors[kMaxVertsPerPoly]{};
    float portalWidth[kMaxVertsPerPoly]{};
    Vec3 center{};
    float minClearance = 0;
    uint16_t flags = 0;
    uint8_t vertCount = 0, area = 0;
};

struct OffMeshLink {
    Vec3 start{}, end{};
    uint16_t startPoly = kInvalidPoly, endPoly = kInvalidPoly;
    float radius = kPlayerRadius, takeoffSpeed = kDefaultRunSpeed;
    uint16_t flags = 0;
    uint8_t type = 0, bidirectional = 0;
    int16_t vehicleIdx = -1;
};

struct VehicleNavMesh {
    int32_t bspModelIndex = -1;
    uint16_t polyCount = 0, vertCount = 0;
    Vec3 localMins{}, localMaxs{}, dockWorldPos{};
    uint16_t dockWorldPoly = kInvalidPoly, deckLocalPoly = kInvalidPoly;
    std::array<NavPoly, kMaxVehiclePolys> polys{};
    std::array<Vec3, kMaxVehicleVerts> verts{};
};

struct NavSpatialGrid {
    Vec3 mins{}, maxs{};
    float invCellX = 0, invCellY = 0;
    uint32_t entryCount = 0;
    std::array<uint32_t, kSpatialGridCells> cellStart{};
    std::array<uint16_t, kSpatialGridCells> cellCount{};
    std::array<uint16_t, kSpatialGridMaxEntries> entries{};
};

struct NavMeshData {
    uint32_t version = 1, bspChecksum = 0;
    uint16_t polyCount = 0, vertCount = 0, offMeshCount = 0;
    uint8_t vehicleCount = 0;
    Vec3 worldMins{}, worldMaxs{};
    std::vector<NavPoly> polys;
    std::vector<Vec3> verts;
    std::vector<OffMeshLink> offMeshLinks;
    std::vector<VehicleNavMesh> vehicles;
    NavSpatialGrid spatialGrid{};

    NavMeshData() {
        polys.reserve(kMaxPolys);
        verts.reserve(kMaxVerts);
    }
};

struct AStarScratch {
    std::array<float, kMaxPolys> gScore{}, fScore{};
    std::array<uint16_t, kMaxPolys> parent{}, openList{}, openPos{};
    // Mirror the original unordered frontier's swap-with-last order for equal scores.
    std::array<uint16_t, kMaxPolys> tieSlot{}, slotNode{};
    std::array<uint32_t, kMaxPolys> closedGen{}, openGen{};
    std::array<Vec3, kMaxPolys> entryPoint{};
    uint16_t openCount = 0;
    uint32_t generation = 0;
};

struct NavMeshFlowSoA {
    std::array<float, kMaxPolys> flowDist{}, dynamicCost{}, congestion{}, aggDensity{};
    std::array<float, kMaxPolys> ghostBias{};
    std::array<uint16_t, kMaxPolys> nextPoly{}, polyFlags{}, dirtyQueue{};
    std::array<uint8_t, kMaxPolys> isGoal{};
    std::array<Vec3, kMaxPolys> aggVel{};
    std::array<uint32_t, kMaxPolys> queuedGen{};
    uint32_t dirtyGen = 1;
    uint16_t dirtyHead = 0, dirtyTail = 0, dirtyCount = 0;
    AStarScratch astar{};

    // Reverse adjacency also covers one-way edges. No borrowed mesh pointers.
    struct Incoming { uint16_t from, link, next; };
    std::array<uint16_t, kMaxPolys> firstIncoming{};
    std::array<Incoming, kMaxPolys * kMaxVertsPerPoly + 2 * kMaxOffMeshLinks> incoming{};
    // Forward off-mesh adjacency (including bidirectional reverse edges) for O(deg) A* expansion.
    struct OutLink { uint16_t to, link, next; };
    std::array<uint16_t, kMaxPolys> firstOutLink{};
    std::array<OutLink, 2 * kMaxOffMeshLinks> outLinks{};
    uint16_t outLinkCount = 0;
    uint16_t polyCount = 0;
    std::array<uint16_t, kMaxPolys> nextLink{};
};

struct BotMotorOutput {
    Vec3 wishVelocity{};
    bool jump = false, crouch = false, use = false;
};

// A rigidly translating segment, with optional extra vertical thickness.
struct LaserObstacle {
    Vec3 start{}, end{}, velocity{};
    float radius = 0, halfHeight = 0;
};

struct VehicleFrame {
    Vec3 origin{}, angles{}; // pitch, yaw, roll in degrees
    Vec3 linearVelocity{}, angularVelocity{}; // world XYZ angular velocity in radians/s
};

struct BotAgentView {
    int id = -1;
    Vec3 pos{}, vel{};
    uint16_t polyRef = kInvalidPoly;
    int team = 0;
};

struct BotCrowdSoA {
    float posX[kMaxBots]{}, posY[kMaxBots]{}, posZ[kMaxBots]{};
    float velX[kMaxBots]{}, velY[kMaxBots]{}, velZ[kMaxBots]{};
    uint16_t polyRef[kMaxBots]{}, corridor[kMaxBots][kCorridorCap]{};
    uint8_t corridorLen[kMaxBots]{}, activeAction[kMaxBots]{};
    int16_t platformId[kMaxBots]{};
    uint16_t stuckTicks[kMaxBots]{};
    float interest[kMaxBots][kSteeringSectors]{}, danger[kMaxBots][kSteeringSectors]{};
    float actionCommitTimer[kMaxBots]{}, actionCooldown[kMaxBots][6]{};
};

} // namespace reze::bot_brain

#pragma once

#include "nav_types.h"

#include <cstdint>
#include <vector>

namespace reze::bot_brain {

enum class PlayerHull : uint8_t { Stand = 1, Crouch = 3 };

constexpr int32_t kContentsEmpty = -1, kContentsSolid = -2, kContentsWater = -3,
                  kContentsSlime = -4, kContentsLava = -5, kContentsSky = -6;

struct BspClipPlane {
    Vec3 normal{};
    float dist = 0.f;
    int32_t type = 0;
};

struct BspClipNode {
    int32_t planenum = 0;
    int16_t children[2]{};
};
static_assert(sizeof(BspClipNode) == 8);

struct BspHullModel {
    int32_t modelIndex = 0;
    Vec3 mins{}, maxs{}, origin{};
    int32_t headnode[4]{};
    bool solid = true;
    bool water = false;
};

struct BspCollisionData {
    std::vector<BspClipPlane> planes;
    std::vector<BspClipNode> clipnodes;
    std::vector<BspHullModel> solidModels;
    std::vector<BspHullModel> waterModels;
    bool hasClipnodes = false;
};

struct HullTraceResult {
    float fraction = 1.f;
    Vec3 endPos{}, normal{};
    bool startSolid = false;
    bool allSolid = false;
};

int32_t PointContentsHull(const BspCollisionData& col, Vec3 feetPos, PlayerHull hull);
bool IsFeetVacant(const BspCollisionData& col, Vec3 feetPos, PlayerHull hull, float zEps = 0.125f);
HullTraceResult TraceHullSegment(const BspCollisionData& col, Vec3 startFeet, Vec3 endFeet,
                                 PlayerHull hull, float zEps = 0.125f);
bool TraceWalkableSupport(const BspCollisionData& col, Vec3 xy, float zStart, float zEnd,
                          PlayerHull hull, float& outFloorZ, Vec3& outNormal, float minSlopeCos = 0.7f);
bool CheckSweptJumpArc(const BspCollisionData& col, Vec3 startFeet, Vec3 endFeet, bool needsCrouch,
                       float airTimeSec, float gravity = kDefaultGravity, bool swimExit = false);

} // namespace reze::bot_brain

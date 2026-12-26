#pragma once

#include "bsp_collision.h"
#include <string>

namespace reze::bot_brain {

enum class SurfaceKind : uint8_t { Solid, Clip, Water, Sky, NonSolid };

struct BspTriangle {
    Vec3 a{}, b{}, c{}, normal{};
    SurfaceKind kind = SurfaceKind::Solid;
};

struct BspSubModel {
    int32_t modelIndex = 0;
    Vec3 mins{}, maxs{}, origin{};
    std::vector<BspTriangle> triangles;
};

struct BspEntityVolume {
    std::string classname, targetname;
    int32_t modelIndex = -1;
    Vec3 origin{}, mins{}, maxs{};
    std::string target{};
};

struct BspGeometry {
    std::string mapName;
    uint32_t checksum = 0;
    Vec3 worldMins{}, worldMaxs{};
    std::vector<BspTriangle> worldTriangles;
    std::vector<BspSubModel> subModels;
    std::vector<Vec3> spawnPoints;
    std::vector<BspEntityVolume> ladders, vehicles;
    std::vector<BspEntityVolume> objectives;
    std::vector<BspEntityVolume> teleports, teleportTargets;
    std::vector<BspEntityVolume> lethalHazards;
    BspCollisionData collision;
};

bool LoadBspGeometry(const std::string& bspPath, BspGeometry& out, std::string* err = nullptr);

} // namespace reze::bot_brain

#pragma once

#include "nav_baker.h"
#include <algorithm>
#include <cmath>

namespace reze::bot_brain::baker {

constexpr int kCells = 262144, kFar = 65535;
enum Direction { South, East, North, West };
constexpr int dx[] = {0, 1, 0, -1}, dy[] = {-1, 0, 1, 0};

struct Span {
    float low, z;
    bool walk, water;
    bool crouchOnly = false;
    Span* next[4]{};
    bool wall[4]{};
    int distWall = kFar, distDrop = kFar, region = -1;
    float waterTop = -1e9f;
    float surfLow = 0;
    PolyArea area = PolyArea::Walkable;
};

using Column = std::vector<Span>;
struct Barrier { int x, y, dir; float low, high; };
struct Grid {
    Vec3 origin;
    float size;
    int width, height;
    std::vector<Column> columns;
    std::vector<Barrier> barriers;

    const Column& at(int x, int y) const { return columns[size_t(y*width+x)]; }
    Column& at(int x, int y) { return columns[size_t(y*width+x)]; }
    bool inside(int x, int y) const { return x >= 0 && x < width && y >= 0 && y < height; }
    float X(int x) const { return origin.x+float(x)*size; }
    float Y(int y) const { return origin.y+float(y)*size; }
    int cell(float v, float base, int dim) const {
        return int(std::clamp(std::floor((v-base)/size), -1.f, float(dim)));
    }
};

bool Blocks(const Column& col, float bottom, float top);
void Links(const BspGeometry& geom, Grid& grid, const BakeConfig& cfg, NavMeshData& nav, BakeStats& stats);
bool BakeSurface(const std::vector<BspTriangle>& triangles, Vec3 mins, Vec3 maxs,
                 const BakeConfig& cfg, const BspGeometry* world, NavMeshData& nav, BakeStats& stats);
void Vehicles(const BspGeometry& geom, const BakeConfig& cfg, NavMeshData& nav);

} // namespace reze::bot_brain::baker

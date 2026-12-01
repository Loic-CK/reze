#pragma once

#include "../engine_api.h"

#include <algorithm>
#include <cmath>
#include <cstdint>

namespace reze::lasers::detail {

// Canonical 1-based player slot bitmask: slot id (1..32) maps to bit (id - 1),
// so slot 32 is bit 31 — never 1u << 32 (UB) and never 1u << id.
inline uint32_t PlayerBit(int id) {
    return (id >= 1 && id <= kMaxPlayers) ? (1u << static_cast<uint32_t>(id - 1)) : 0u;
}

// Slab-method segment vs AABB test. Returns true and the entry parameter
// (0..1 along the segment) when the segment intersects the box.
inline bool SegmentIntersectsAABB(const Vec3& a, const Vec3& b, const Vec3& mins, const Vec3& maxs, float& outT) {
    const Vec3 d = b - a;
    const float* p = &a.x;
    const float* dir = &d.x;
    const float* mn = &mins.x;
    const float* mx = &maxs.x;
    float tMin = 0.0f;
    float tMax = 1.0f;
    for (int i = 0; i < 3; ++i) {
        if (std::fabs(dir[i]) < 1e-8f) {
            if (p[i] < mn[i] || p[i] > mx[i]) return false;
        } else {
            float t1 = (mn[i] - p[i]) / dir[i];
            float t2 = (mx[i] - p[i]) / dir[i];
            if (t1 > t2) std::swap(t1, t2);
            if (t1 > tMin) tMin = t1;
            if (t2 < tMax) tMax = t2;
            if (tMin > tMax) return false;
        }
    }
    outT = tMin;
    return true;
}

} // namespace reze::lasers::detail

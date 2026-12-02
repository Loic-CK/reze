#pragma once

#include "../engine_api.h"

#include <algorithm>
#include <cmath>
#include <cstdint>

namespace reze::lasers::detail {

using reze::util::PlayerBit;

inline bool SegmentIntersectsAABB(const Vec3& a, const Vec3& b, const Vec3& mins, const Vec3& maxs, float& outT) {
    return reze::util::SegmentIntersectsAabb(a, b, mins, maxs, 0.0f, &outT);
}

} // namespace reze::lasers::detail

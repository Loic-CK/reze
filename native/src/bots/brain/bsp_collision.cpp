#include "bsp_collision.h"

#include <algorithm>
#include <cmath>

namespace reze::bot_brain {
namespace {

constexpr int kMaxDepth = 256;
constexpr float kDistEpsilon = 0.03125f;

bool Finite(Vec3 v) {
    return std::isfinite(v.x) && std::isfinite(v.y) && std::isfinite(v.z);
}

bool ValidHull(PlayerHull hull) {
    return hull == PlayerHull::Stand || hull == PlayerHull::Crouch;
}

float CenterHeight(PlayerHull hull) {
    return hull == PlayerHull::Crouch ? kCrouchHeight * 0.5f : kStandHeight * 0.5f;
}

bool Overlaps(const BspHullModel& model, Vec3 a, Vec3 b) {
    // Both endpoints are hull centers in model space; pad Z past Stand half-height (36u).
    constexpr float padXY = 32.f;
    constexpr float padZ = kStandHeight * 0.5f + 1.f;
    return std::max(a.x, b.x) >= model.mins.x - padXY && std::min(a.x, b.x) <= model.maxs.x + padXY
        && std::max(a.y, b.y) >= model.mins.y - padXY && std::min(a.y, b.y) <= model.maxs.y + padXY
        && std::max(a.z, b.z) >= model.mins.z - padZ && std::min(a.z, b.z) <= model.maxs.z + padZ;
}

float Distance(const BspClipPlane& plane, Vec3 p) {
    if (plane.type == 0 && plane.normal.x == 1.f) return p.x - plane.dist;
    if (plane.type == 1 && plane.normal.y == 1.f) return p.y - plane.dist;
    if (plane.type == 2 && plane.normal.z == 1.f) return p.z - plane.dist;
    return plane.normal.dot(p) - plane.dist;
}

struct Hull {
    const BspCollisionData& col;
    int32_t root;
    bool brush;

    const BspClipPlane* Plane(int32_t index) const {
        if (size_t(index) >= col.clipnodes.size()) return nullptr;
        const auto n = size_t(col.clipnodes[size_t(index)].planenum);
        return n < col.planes.size() ? &col.planes[n] : nullptr;
    }

    bool Back(const BspClipNode& node, float d) const {
        // Tangency to an exterior brush face is vacant on either side of the
        // brush. In particular a hull may slide along its minimum X/Y face.
        return d < 0.f || (brush && d == 0.f && node.children[1] == kContentsEmpty);
    }

    int32_t Contents(int32_t index, Vec3 p, int depth = 0) const {
        while (index >= 0) {
            const auto* plane = Plane(index);
            if (!plane || depth++ >= kMaxDepth) return kContentsSolid;
            const auto& node = col.clipnodes[size_t(index)];
            const float d = Distance(*plane, p);
            if (!std::isfinite(d)) return kContentsSolid;
            index = node.children[Back(node, d)];
        }
        return index;
    }
};

// SV_RecursiveHullCheck visits the near segment first. A split is a contact
// only if the far subtree is solid at the epsilon-biased crossing.
struct Sweep {
    Hull hull;
    HullTraceResult hit{};
    // Also bound total work for corrupt graphs with shared/cyclic subtrees.
    int budget = 65536;

    bool Check(int32_t index, Vec3 a, Vec3 b, float from, float to, int depth = 0) {
        if (index < 0) {
            if (index == kContentsSolid) hit.startSolid = true;
            else hit.allSolid = false;
            return true;
        }
        const auto* plane = hull.Plane(index);
        const float d1 = plane ? Distance(*plane, a) : 0.f;
        const float d2 = plane ? Distance(*plane, b) : 0.f;
        if (!plane || depth >= kMaxDepth || --budget < 0
            || !std::isfinite(d1) || !std::isfinite(d2)) {
            hit = {0.f, {}, {}, true, true};
            return false;
        }
        const auto& node = hull.col.clipnodes[size_t(index)];
        const bool back = hull.Back(node, d1);
        const auto nearNode = node.children[back], farNode = node.children[!back];
        if (back == hull.Back(node, d2))
            return Check(nearNode, a, b, from, to, depth+1);

        const float bias = back ? kDistEpsilon : -kDistEpsilon;
        const float t = std::clamp((d1 + bias) / (d1 - d2), 0.f, 1.f);
        const float fraction = from + (to - from) * t;
        const Vec3 mid = a + (b - a) * t;
        if (!Check(nearNode, a, mid, from, fraction, depth+1)) return false;
        if (hull.Contents(farNode, mid, depth+1) != kContentsSolid)
            return Check(farNode, mid, b, fraction, to, depth+1);

        if (!hit.allSolid) {
            hit.fraction = fraction;
            hit.normal = plane->normal.normalized() * (back ? -1.f : 1.f);
        }
        return false;
    }
};

bool ClearStep(const BspCollisionData& col, const HullTraceResult& hit, Vec3 end, PlayerHull hull) {
    if (hit.startSolid || hit.normal.z < 0.7f || hit.endPos.z + kStepHeight < end.z) return false;
    Vec3 raised = hit.endPos;
    raised.z += kStepHeight;
    auto clear = [](const HullTraceResult& trace) {
        return !trace.startSolid && trace.fraction >= 1.f - 1e-4f;
    };
    return clear(TraceHullSegment(col, hit.endPos, raised, hull))
        && clear(TraceHullSegment(col, raised, end, hull));
}

} // namespace

int32_t PointContentsHull(const BspCollisionData& col, Vec3 feetPos, PlayerHull hull) {
    if (!col.hasClipnodes) return kContentsEmpty;
    if (!ValidHull(hull) || !Finite(feetPos) || col.solidModels.empty()) return kContentsSolid;
    const Vec3 center = feetPos + Vec3{0, 0, CenterHeight(hull)};
    auto query = [&](const BspHullModel& model, bool brush) {
        const Vec3 p = center - model.origin;
        if (brush && !Overlaps(model, p, p)) return kContentsEmpty;
        const Hull tree{col, model.headnode[size_t(hull)], brush};
        return tree.Contents(tree.root, p);
    };
    int32_t contents = kContentsEmpty;
    for (const auto& model : col.solidModels) {
        const auto leaf = query(model, &model != &col.solidModels.front());
        if (leaf == kContentsSolid) return leaf;
        if (contents == kContentsEmpty) contents = leaf;
    }
    if (contents == kContentsEmpty) {
        for (const auto& model : col.waterModels) {
            const auto leaf = query(model, true);
            if (leaf == kContentsSolid || leaf == kContentsWater) return kContentsWater;
        }
    }
    return contents;
}

bool IsFeetVacant(const BspCollisionData& col, Vec3 feetPos, PlayerHull hull, float zEps) {
    feetPos.z += zEps;
    return PointContentsHull(col, feetPos, hull) != kContentsSolid;
}

HullTraceResult TraceHullSegment(const BspCollisionData& col, Vec3 startFeet, Vec3 endFeet,
                                 PlayerHull hull, float zEps) {
    HullTraceResult result;
    result.endPos = endFeet;
    if (!col.hasClipnodes) return result;
    if (!ValidHull(hull) || col.solidModels.empty() || !Finite(startFeet) || !Finite(endFeet)
        || !std::isfinite(zEps))
        return {0.f, startFeet, {}, true, true};

    const Vec3 offset{0, 0, CenterHeight(hull) + zEps};
    for (const auto& model : col.solidModels) {
        const bool brush = &model != &col.solidModels.front();
        const Vec3 a = startFeet + offset - model.origin, b = endFeet + offset - model.origin;
        if (brush && !Overlaps(model, a, b)) continue;
        Sweep sweep{{col, model.headnode[size_t(hull)], brush}};
        auto& hit = sweep.hit;
        hit.allSolid = true;
        sweep.Check(sweep.hull.root, a, b, 0.f, 1.f);
        if (hit.allSolid) hit.fraction = 0.f;
        result.startSolid |= hit.startSolid;
        result.allSolid |= hit.allSolid;
        if (hit.fraction < result.fraction) {
            result.fraction = hit.fraction;
            result.normal = hit.normal;
        }
    }
    if (result.fraction < 1.f)
        result.endPos = startFeet + (endFeet - startFeet) * result.fraction;
    return result;
}

bool TraceWalkableSupport(const BspCollisionData& col, Vec3 xy, float zStart, float zEnd,
                          PlayerHull hull, float& outFloorZ, Vec3& outNormal, float minSlopeCos) {
    // Measure the actual floor without the clearance bias used for horizontal travel.
    const auto hit = TraceHullSegment(col, {xy.x, xy.y, zStart}, {xy.x, xy.y, zEnd}, hull, 0.f);
    if (hit.startSolid || hit.fraction >= 1.f || !(hit.normal.z >= minSlopeCos)) return false;
    outFloorZ = hit.endPos.z;
    outNormal = hit.normal;
    return true;
}

bool CheckSweptJumpArc(const BspCollisionData& col, Vec3 startFeet, Vec3 endFeet, bool needsCrouch,
                       float airTimeSec, float gravity, bool swimExit) {
    if (!col.hasClipnodes) return true;
    if (!Finite(startFeet) || !Finite(endFeet) || !std::isfinite(airTimeSec) || airTimeSec <= 0.f
        || !std::isfinite(gravity) || gravity <= 0.f) return false;
    const auto hull = needsCrouch ? PlayerHull::Crouch : PlayerHull::Stand;
    if (!IsFeetVacant(col, endFeet, hull)) return false;
    if (!swimExit && !IsFeetVacant(col, startFeet, PlayerHull::Stand)
        && !(needsCrouch && IsFeetVacant(col, startFeet, hull))) return false;

    const Vec3 delta = endFeet - startFeet;
    const float distance = delta.length();
    const float apex = kGoldSrcJumpApex + (needsCrouch ? kDuckLift : 0.f);
    const float limit = std::sqrt(2.f * gravity * apex);
    const float required = delta.z / airTimeSec + 0.5f * gravity * airTimeSec;
    if (!std::isfinite(distance) || !std::isfinite(limit) || !std::isfinite(required)) return false;
    const float speed = std::min(required, limit);
    const int count = int(std::clamp(std::ceil(distance / 8.f), 12.f, 48.f));
    Vec3 previous = startFeet;
    for (int i = 1; i <= count; ++i) {
        const float f = float(i) / float(count);
        const float t = f * airTimeSec;
        Vec3 next = startFeet + delta * f;
        next.z = startFeet.z + t * (speed - 0.5f * gravity * t);
        const auto hit = TraceHullSegment(col, previous, next, hull);
        if (hit.startSolid || hit.fraction < 1.f) {
            if (ClearStep(col, hit, endFeet, hull)) return true;
            if (delta.z > kStepHeight && delta.z <= apex + kDistEpsilon && delta.length2D() <= 64.f) {
                for (float pz : {std::min(startFeet.z + apex, endFeet.z + 1.f), endFeet.z}) {
                    const Vec3 up{startFeet.x, startFeet.y, pz};
                    const Vec3 over{endFeet.x, endFeet.y, pz};
                    const auto rise = TraceHullSegment(col, startFeet, up, hull);
                    const auto cross = TraceHullSegment(col, up, over, hull);
                    const auto land = TraceHullSegment(col, over, endFeet, hull);
                    if (!rise.startSolid && rise.fraction >= 1.f - 1e-4f
                        && !cross.startSolid && cross.fraction >= 1.f - 1e-4f
                        && !land.startSolid && land.fraction >= 1.f - 1e-4f) return true;
                }
            }
            return false;
        }
        previous = next;
    }
    // A capped launch may finish below the requested ledge. Only a verified
    // walkable contact above can bridge that deficit.
    return previous.z + kDistEpsilon >= endFeet.z;
}

} // namespace reze::bot_brain

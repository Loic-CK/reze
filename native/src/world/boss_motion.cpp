// ReZE Native boss arena and motion internals.

#include "boss_motor_internal.h"

#include <algorithm>
#include <array>
#include <cmath>

namespace reze::boss_motor::detail {

Vec3 Normalize2D(const Vec3& v) {
    const float len = std::sqrt(v.x * v.x + v.y * v.y);
    if (len <= 1e-6f) return {1.0f, 0.0f, 0.0f};
    return {v.x / len, v.y / len, 0.0f};
}

float HullBaseOffsetZ(const BossMotorConfig& cfg) {
    // Ground bosses (origin near feet, minsZ >= -4) need the human_hull center
    // raised by max(0, 36 + minsZ) + 8u clearance so the -36u hull bottom sits
    // cleanly above the floor and mild slopes without startSolid.
    return (cfg.hoverZ <= 0.0f) ? (std::max(0.0f, 36.0f + cfg.minsZ) + 8.0f) : 0.0f;
}

namespace {

bool WallOverlapsBossZ(const BossArenaWall& w, const BossMotorConfig& cfg, float originZ) {
    const float bossMinZ = originZ + cfg.minsZ;
    const float bossMaxZ = originZ + std::max(cfg.minsZ + 32.0f, cfg.maxsZ);
    return bossMaxZ > (w.minZ + 2.0f) && bossMinZ < (w.maxZ - 2.0f);
}

Vec3 ClosestPointOnSeg2D(float px, float py, float ax, float ay, float bx, float by) {
    const float abx = bx - ax;
    const float aby = by - ay;
    const float ab2 = abx * abx + aby * aby;
    if (ab2 <= 1e-6f) return {ax, ay, 0.0f};
    const float t = std::clamp(((px - ax) * abx + (py - ay) * aby) / ab2, 0.0f, 1.0f);
    return {ax + abx * t, ay + aby * t, 0.0f};
}

bool RayCircleHit2D(float ox, float oy, float dx, float dy, float cx, float cy, float R,
                    float& bestT, Vec3& bestNorm) {
    const float a = dx * dx + dy * dy;
    if (a <= 1e-8f) return false;
    const float fx = ox - cx;
    const float fy = oy - cy;
    const float b = 2.0f * (fx * dx + fy * dy);
    const float c = fx * fx + fy * fy - R * R;
    if (c <= 0.0f) {
        if (b < 0.0f && 0.0f < bestT) {
            bestT = 0.0f;
            bestNorm = Normalize2D({fx, fy, 0.0f});
            return true;
        }
        return false;
    }
    const float disc = b * b - 4.0f * a * c;
    if (disc < 0.0f) return false;
    const float t = (-b - std::sqrt(disc)) / (2.0f * a);
    if (t >= 0.0f && t < bestT) {
        bestT = t;
        bestNorm = Normalize2D({ox + dx * t - cx, oy + dy * t - cy, 0.0f});
        return true;
    }
    return false;
}

} // namespace

bool SweptCircleVsArenaWalls(const BossMotorConfig& cfg, float originZ, const Vec3& origin,
                             const Vec3& delta, float radius, float& outFrac, Vec3& outNormal) {
    outFrac = 1.0f;
    outNormal = {0.0f, 0.0f, 0.0f};
    float minOverlapDot = 0.0f; // deepest inward overlap among walls already touching at t = 0
    if (cfg.walls.empty() || delta.length2D() <= 1e-6f) return false;

    for (const BossArenaWall& w : cfg.walls) {
        if (!WallOverlapsBossZ(w, cfg, originZ)) continue;
        const float R = radius + std::max(2.0f, w.halfThickness);
        const float abx = w.bx - w.ax;
        const float aby = w.by - w.ay;
        const float segLen = std::sqrt(abx * abx + aby * aby);
        if (segLen <= 1e-3f) {
            RayCircleHit2D(origin.x, origin.y, delta.x, delta.y, w.ax, w.ay, R, outFrac, outNormal);
            continue;
        }
        const float ux = abx / segLen;
        const float uy = aby / segLen;
        const float vx = -uy;
        const float vy = ux;

        // If already overlapping this capsule, block only inward motion.
        const Vec3 closest = ClosestPointOnSeg2D(origin.x, origin.y, w.ax, w.ay, w.bx, w.by);
        const float px = origin.x - closest.x;
        const float py = origin.y - closest.y;
        const float dist2 = px * px + py * py;
        if (dist2 < R * R) {
            const Vec3 pushNorm = (dist2 > 1e-6f)
                ? Vec3{px / std::sqrt(dist2), py / std::sqrt(dist2), 0.0f}
                : Vec3{vx, vy, 0.0f};
            // Never return early: a corner touches two walls at once, so keep
            // scanning every remaining wall and remember the deepest inward
            // overlap instead of stopping at the first touching wall.
            const float vn = delta.x * pushNorm.x + delta.y * pushNorm.y;
            if (vn < 0.0f && vn < minOverlapDot) {
                minOverlapDot = vn;
                outFrac = 0.0f;
                outNormal = pushNorm;
            }
            continue;
        }

        // Parallel side slabs of the thick wall segment.
        const float d0 = (origin.x - w.ax) * vx + (origin.y - w.ay) * vy;
        const float dv = delta.x * vx + delta.y * vy;
        if (std::fabs(dv) > 1e-6f) {
            const float targetD = (dv < 0.0f) ? R : -R;
            const float t = (targetD - d0) / dv;
            if (t >= 0.0f && t < outFrac) {
                const float hx = origin.x + delta.x * t - w.ax;
                const float hy = origin.y + delta.y * t - w.ay;
                const float s = hx * ux + hy * uy;
                if (s >= 0.0f && s <= segLen) {
                    const float sign = (targetD > 0.0f) ? 1.0f : -1.0f;
                    outFrac = t;
                    outNormal = {vx * sign, vy * sign, 0.0f};
                }
            }
        }

        // Rounded endcaps at segment endpoints.
        RayCircleHit2D(origin.x, origin.y, delta.x, delta.y, w.ax, w.ay, R, outFrac, outNormal);
        RayCircleHit2D(origin.x, origin.y, delta.x, delta.y, w.bx, w.by, R, outFrac, outNormal);
    }
    return outFrac < 1.0f;
}

void DepenetrateArenaWalls(Boss& b, Vec3& origin, Vec3& velXY, bool& hitWall, Vec3& hitNormal) {
    if (b.cfg.walls.empty()) return;
    const float baseZ = origin.z + HullBaseOffsetZ(b.cfg);
    for (int pass = 0; pass < 6; ++pass) {
        bool anyPush = false;
        for (size_t i = 0; i < b.cfg.walls.size(); ++i) {
            const BossArenaWall& w = b.cfg.walls[i];
            if (!WallOverlapsBossZ(w, b.cfg, origin.z)) continue;
            const float abx = w.bx - w.ax;
            const float aby = w.by - w.ay;
            const float segLen = std::sqrt(abx * abx + aby * aby);
            const Vec3 c = ClosestPointOnSeg2D(origin.x, origin.y, w.ax, w.ay, w.bx, w.by);
            const float dx = origin.x - c.x;
            const float dy = origin.y - c.y;
            const float dist = std::sqrt(dx * dx + dy * dy);
            const float minDist = b.cfg.bodyRadius + std::max(2.0f, w.halfThickness);
            // Projection scalar of the origin onto the wall's infinite line,
            // deliberately UNCLAMPED: s in [0, segLen] means the perpendicular
            // foot lies on the finite segment (face push), while s < 0 or
            // s > segLen means the origin is past an endpoint (corner-cap push,
            // which additionally requires dist < minDist). Clamping here would
            // both kill the cap branch and let distant walls trigger face pushes.
            const float s = (segLen > 1e-3f)
                                ? ((origin.x - w.ax) * abx + (origin.y - w.ay) * aby) / segLen
                                : 0.0f;

            Vec3 n{};
            float push = 0.0f;
            bool doPush = false;
            if (i < b.wallInwardSign.size() && b.wallInwardSign[i] != 0.0f && segLen > 1e-3f) {
                // Arena-inward normal recorded at spawn: pushing outward would
                // put the boss inside the wall, so always push inward instead.
                const Vec3 inwardN{-aby / segLen * b.wallInwardSign[i],
                                   abx / segLen * b.wallInwardSign[i], 0.0f};
                const float signedD = (origin.x - w.ax) * inwardN.x + (origin.y - w.ay) * inwardN.y;
                if (s >= 0.0f && s <= segLen && signedD < minDist && signedD > -minDist * 1.5f) {
                    // Along the wall face: straight inward push.
                    n = inwardN;
                    push = (minDist - signedD) + 0.5f;
                    doPush = true;
                } else if ((s < 0.0f || s > segLen) && dist < minDist) {
                    // Past a wall endpoint (corner cap): radial push from the
                    // cap, biased inward if the radial would point outward.
                    n = (dist > 1e-4f) ? Vec3{dx / dist, dy / dist, 0.0f} : inwardN;
                    if (n.x * inwardN.x + n.y * inwardN.y < 0.1f) {
                        n = inwardN;
                    }
                    push = (minDist - dist) + 0.5f;
                    doPush = true;
                }
            } else if (dist < minDist) {
                // Fallback (no inward sign recorded): closest-point push.
                if (dist > 1e-4f) {
                    n = {dx / dist, dy / dist, 0.0f};
                } else {
                    n = (segLen > 1e-3f) ? Vec3{-aby / segLen, abx / segLen, 0.0f}
                                         : Vec3{1.0f, 0.0f, 0.0f};
                }
                push = (minDist - dist) + 0.5f;
                doPush = true;
            }
            if (!doPush) continue;

            // Validate the push with a hull trace; if the trace is stuck,
            // apply the raw push anyway so placed walls stay sacred.
            const Vec3 probeStart{origin.x, origin.y, baseZ};
            const auto tr = engine::TraceHull(probeStart, probeStart + n * push, 1, b.entId, true);
            float applied = push;
            if (!tr.startSolid && !tr.allSolid) {
                applied = (tr.fraction >= 1.0f) ? push : tr.fraction * push;
            }
            origin.x += n.x * applied;
            origin.y += n.y * applied;
            const float vn = velXY.x * n.x + velXY.y * n.y;
            if (vn < 0.0f) {
                velXY.x -= n.x * vn;
                velXY.y -= n.y * vn;
            }
            hitWall = true;
            hitNormal = n;
            anyPush = true;
        }
        if (!anyPush) break;
    }
}

bool UnstickBSPHull(int entId, const Vec3& start, Vec3& outStart) {
    // First test a gentle upward lift (e.g. uneven floor/slope seam).
    {
        const Vec3 cand{start.x, start.y, start.z + 8.0f};
        const auto tr = engine::TraceHull(cand, cand, 1, entId, true);
        if (!tr.startSolid && !tr.allSolid) {
            outStart = cand;
            return true;
        }
    }
    static constexpr float kRadii[] = {4.0f, 8.0f, 16.0f, 24.0f};
    for (float rad : kRadii) {
        for (int i = 0; i < 8; ++i) {
            const float ang = static_cast<float>(i) * (kPi * 0.25f);
            const Vec3 cand{start.x + std::cos(ang) * rad, start.y + std::sin(ang) * rad, start.z};
            const auto tr = engine::TraceHull(cand, cand, 1, entId, true);
            if (!tr.startSolid && !tr.allSolid) {
                outStart = cand;
                return true;
            }
        }
    }
    return false;
}

// Whisker danger for one horizontal direction: solid wall ahead + placed arena
// walls + leash + ledge/pit (for ground bosses that may not drop).
namespace {

float WhiskerDanger(const Boss& b, const Vec3& dir, float whiskerDist) {
    const BossMotorConfig& cfg = b.cfg;
    const BossMotorCommand& cmd = b.cmd;
    const float baseZ = b.state.origin.z + HullBaseOffsetZ(cfg) + cfg.stepHeight;
    const Vec3 probeStart{b.state.origin.x, b.state.origin.y, baseZ};
    float danger = 0.0f;

    const auto tr = engine::TraceHull(probeStart, probeStart + dir * whiskerDist, 1, b.entId, true);
    if (tr.fraction < 1.0f) {
        if (std::fabs(tr.planeNormal.z) < 0.6f) {
            danger += 2.0f * (1.0f - tr.fraction) + 0.5f; // hard wall right ahead
        } else {
            danger += 0.3f; // non-horizontal obstruction (ceiling etc.)
        }
    }

    float wallFrac = 1.0f;
    Vec3 wallNorm{};
    if (SweptCircleVsArenaWalls(cfg, b.state.origin.z, b.state.origin, dir * whiskerDist,
                                cfg.bodyRadius + 2.0f, wallFrac, wallNorm)) {
        danger += 2.0f * (1.0f - wallFrac) + 0.6f;
    }

    if (cmd.leashRadius > 0.0f) {
        const Vec3 p = b.state.origin + dir * whiskerDist;
        const float dx = p.x - cmd.leashCenter.x;
        const float dy = p.y - cmd.leashCenter.y;
        const float d = std::sqrt(dx * dx + dy * dy);
        if (d > cmd.leashRadius) {
            danger += 2.0f * (d - cmd.leashRadius) / std::max(1.0f, cmd.leashRadius);
        }
    }

    if (!cmd.allowDrop && cfg.hoverZ <= 0.0f) {
        const Vec3 ledgeStart = probeStart + dir * (cfg.bodyRadius + 36.0f);
        const float dropDist = cfg.stepHeight + cfg.maxSafeDrop + 48.0f;
        const auto trd = engine::TraceHull(ledgeStart, ledgeStart + Vec3{0.0f, 0.0f, -dropDist}, 1, b.entId, true);
        if (!trd.startSolid && !trd.allSolid && trd.fraction < 1.0f) {
            // human_hull endPos is the hull CENTER: floor surface = center - 36.
            const float groundBelow = trd.endPos.z - 36.0f;
            const float drop = b.state.floorZ - groundBelow;
            if (drop > cfg.maxSafeDrop) {
                danger += 3.0f; // unsafe ledge drop
            }
        } else if (trd.fraction >= 1.0f) {
            danger += 3.0f; // open void — no ground found at all
        }
        // startSolid on a slightly raised bump is NOT penalized.
    }
    return danger;
}

} // namespace

// 12-direction context steering, evaluated at ~12 Hz per boss (or immediately
// on mode/goal change). Picks the highest interest-minus-danger ray, with a
// committed left/right tangent bypass when stuck in a corner.
void EvaluateSteering(Boss& b, double gameTime) {
    const BossMotorConfig& cfg = b.cfg;
    const BossMotorCommand& cmd = b.cmd;
    const Vec3 goalDir = Normalize2D(cmd.goal - b.state.origin);
    const float whiskerDist = std::max(72.0f, cfg.bodyRadius + 44.0f);

    if (b.state.stuckTime <= 0.8f && WhiskerDanger(b, goalDir, whiskerDist) < 0.1f) {
        b.steerDir = goalDir;
        b.bypassSign = 0;
        b.lastSteerTime = gameTime;
        b.steerDue = false;
        return;
    }

    float bestScore = -1e9f;
    int bestIdx = -1;
    bool anyForwardClear = false;
    std::array<float, kSteerRays> dangers{};

    for (int i = 0; i < kSteerRays; ++i) {
        const float ang = static_cast<float>(i) * 30.0f * kDeg2Rad;
        const Vec3 dir{std::cos(ang), std::sin(ang), 0.0f};
        float interest = std::clamp(dir.x * goalDir.x + dir.y * goalDir.y, 0.0f, 1.0f);
        interest += 0.18f * std::clamp(b.steerDir.x * dir.x + b.steerDir.y * dir.y, 0.0f, 1.0f);
        const float danger = WhiskerDanger(b, dir, whiskerDist);
        dangers[i] = danger;
        const float score = interest - danger;
        if (score > bestScore) {
            bestScore = score;
            bestIdx = i;
        }
        if (dir.x * goalDir.x + dir.y * goalDir.y > 0.7f && danger < 0.5f) {
            anyForwardClear = true;
        }
    }

    const Vec3 arenaRef = (cmd.leashRadius > 0.0f) ? cmd.leashCenter : b.spawnOrigin;
    const Vec3 toCenter = Normalize2D(arenaRef - b.state.origin);

    if (b.state.stuckTime > 0.8f) {
        // Deep stuck: abandon wall-grinding along goalDir and take the
        // lowest-danger ray among all 12, with a mild attraction back toward
        // the arena center as the tie-breaker.
        int pick = -1;
        float pickScore = 1e9f;
        for (int i = 0; i < kSteerRays; ++i) {
            const float ang = static_cast<float>(i) * 30.0f * kDeg2Rad;
            const Vec3 dir{std::cos(ang), std::sin(ang), 0.0f};
            const float score = dangers[i] - 0.35f * (dir.x * toCenter.x + dir.y * toCenter.y);
            if (score < pickScore) {
                pickScore = score;
                pick = i;
            }
        }
        if (pick >= 0) {
            const float ang = static_cast<float>(pick) * 30.0f * kDeg2Rad;
            b.steerDir = {std::cos(ang), std::sin(ang), 0.0f};
        }
    } else if (!anyForwardClear) {
        if (bestIdx >= 0 && dangers[bestIdx] < 0.5f) {
            // The best ray is nearly danger-free: keep it instead of bypassing.
            const float ang = static_cast<float>(bestIdx) * 30.0f * kDeg2Rad;
            b.steerDir = {std::cos(ang), std::sin(ang), 0.0f};
            b.bypassSign = 0;
        } else {
            // Commit to the best left/right tangent bypass side for ~0.75 s.
            const Vec3 left{-goalDir.y, goalDir.x, 0.0f};
            const Vec3 right{goalDir.y, -goalDir.x, 0.0f};
            const float dangerL = WhiskerDanger(b, left, whiskerDist);
            const float dangerR = WhiskerDanger(b, right, whiskerDist);
            if (b.bypassSign == 0 || gameTime >= b.bypassUntil) {
                b.bypassSign = (dangerL <= dangerR) ? 1 : -1;
                b.bypassUntil = gameTime + kBypassHoldSec;
            }
            const Vec3 tangent = (b.bypassSign > 0) ? Vec3{-goalDir.y, goalDir.x, 0.0f}
                                                     : Vec3{goalDir.y, -goalDir.x, 0.0f};
            if (std::min(dangerL, dangerR) < 1.5f) {
                b.steerDir = b.state.wallBlocked
                                 ? tangent
                                 : Normalize2D(goalDir * 0.15f + tangent * 0.85f);
            } else {
                // Both tangents are dangerous: take the lowest-danger ray.
                int pick = -1;
                float pickDanger = 1e9f;
                for (int i = 0; i < kSteerRays; ++i) {
                    if (dangers[i] < pickDanger) {
                        pickDanger = dangers[i];
                        pick = i;
                    }
                }
                if (pick >= 0) {
                    const float ang = static_cast<float>(pick) * 30.0f * kDeg2Rad;
                    b.steerDir = {std::cos(ang), std::sin(ang), 0.0f};
                }
            }
        }
    } else {
        b.bypassSign = 0;
        if (bestIdx >= 0) {
            const float ang = static_cast<float>(bestIdx) * 30.0f * kDeg2Rad;
            b.steerDir = {std::cos(ang), std::sin(ang), 0.0f};
        }
    }

    b.lastSteerTime = gameTime;
    b.steerDue = false;
}

// 60 Hz iterative 2D multi-plane slide move (up to 4 planes) with step-up.
// Each iteration traces the remaining move against BSP hulls and placed arena
// walls, stops just before the earliest hit, clips the velocity onto that
// plane, and continues with the remaining time — so obtuse (~150 deg) ring
// corners glide seamlessly onto the next wall while sharp (<= 90 deg) corners
// halt without clipping. Returns the new XY position (Z stays at st.origin.z)
// and rewrites b.state.velocity XY with the post-slide velocity.
Vec3 SweptHorizontalMove(Boss& b, const Vec3& velXY, float dt) {
    const BossMotorConfig& cfg = b.cfg;
    BossMotorState& st = b.state;
    const float startZ = st.origin.z + HullBaseOffsetZ(cfg);
    Vec3 curPos{st.origin.x, st.origin.y, startZ};
    Vec3 curVel{velXY.x, velXY.y, 0.0f};
    float timeLeft = dt;
    std::array<Vec3, 4> planes{};
    int numPlanes = 0;

    st.wallBlocked = false;
    for (int iter = 0; iter < 4 && timeLeft > 1e-5f; ++iter) {
        const Vec3 move{curVel.x * timeLeft, curVel.y * timeLeft, 0.0f};
        const float moveLen = move.length2D();
        if (moveLen <= 1e-4f) break;
        const Vec3 moveDir{move.x / moveLen, move.y / moveLen, 0.0f};

        auto tr = engine::TraceHull(curPos, curPos + move, 1, b.entId, true);
        if (tr.startSolid || tr.allSolid) {
            Vec3 unstuck{};
            if (UnstickBSPHull(b.entId, curPos, unstuck)) {
                curPos = unstuck;
                tr = engine::TraceHull(curPos, curPos + move, 1, b.entId, true);
            }
            if (tr.startSolid || tr.allSolid) {
                // Hull still grazing a brush corner: fall back to a point trace.
                tr = engine::TraceLine(curPos, curPos + move, b.entId, true);
            }
        }

        float wallFrac = 1.0f;
        Vec3 wallNorm{};
        const bool arenaBlocked =
            SweptCircleVsArenaWalls(cfg, st.origin.z, curPos, move, cfg.bodyRadius, wallFrac, wallNorm);
        const bool bspBlocked = (tr.fraction < 1.0f && std::fabs(tr.planeNormal.z) < 0.6f);

        if (!bspBlocked && !arenaBlocked) {
            const Vec3 end = (tr.fraction >= 1.0f) ? curPos + move : tr.endPos;
            curPos.x = end.x;
            curPos.y = end.y;
            break;
        }

        // Step-up only on the first iteration, only for BSP obstacles, and only
        // when no placed arena wall blocks earlier.
        if (iter == 0 && bspBlocked && (!arenaBlocked || tr.fraction <= wallFrac)) {
            const Vec3 upStart = curPos + Vec3{0.0f, 0.0f, cfg.stepHeight};
            const auto trUp = engine::TraceHull(upStart, upStart + move, 1, b.entId, true);
            const bool upBlocked = (trUp.fraction < 1.0f && std::fabs(trUp.planeNormal.z) < 0.6f);
            if (!upBlocked) {
                const Vec3 raisedEnd = (trUp.fraction >= 1.0f) ? upStart + move : trUp.endPos;
                float upWallFrac = 1.0f;
                Vec3 upWallNorm{};
                const bool upArenaBlocked = SweptCircleVsArenaWalls(cfg, st.origin.z + cfg.stepHeight, upStart, move,
                                                                    cfg.bodyRadius, upWallFrac, upWallNorm);
                if (!upArenaBlocked) {
                    const auto trDown = engine::TraceHull(raisedEnd, raisedEnd + Vec3{0.0f, 0.0f, -(cfg.stepHeight + 8.0f)}, 1, b.entId, true);
                    const float progOrig = tr.fraction * moveLen;
                    const float progStep = trUp.fraction * moveLen;
                    if (!trDown.startSolid && !trDown.allSolid && trDown.fraction < 1.0f && trDown.planeNormal.z >= 0.6f &&
                        progStep > progOrig + 1.0f) {
                        b.state.velocity.x = curVel.x;
                        b.state.velocity.y = curVel.y;
                        return {trDown.endPos.x, trDown.endPos.y, st.origin.z};
                    }
                }
            }
        }

        // Earliest hit among BSP and placed arena walls.
        const bool useArena = arenaBlocked && (!bspBlocked || wallFrac <= tr.fraction);
        const float hitFrac = useArena ? wallFrac : tr.fraction;
        const Vec3 hitNormal = useArena ? wallNorm : tr.planeNormal;

        // Advance to just before the hit (0.25u skin backoff), keeping Z.
        const float advLen = std::max(0.0f, hitFrac * moveLen - 0.25f);
        curPos.x += moveDir.x * advLen;
        curPos.y += moveDir.y * advLen;
        timeLeft *= std::max(0.0f, 1.0f - hitFrac);

        st.wallBlocked = true;
        st.wallNormal = hitNormal;

        // Record a unique normalized plane normal.
        Vec3 hn{hitNormal.x, hitNormal.y, 0.0f};
        const float hnLen = hn.length2D();
        if (hnLen > 1e-6f) {
            hn = {hn.x / hnLen, hn.y / hnLen, 0.0f};
            bool dup = false;
            for (int j = 0; j < numPlanes; ++j) {
                if (hn.x * planes[j].x + hn.y * planes[j].y >= 0.99f) {
                    dup = true;
                    break;
                }
            }
            if (!dup && numPlanes < 4) planes[numPlanes++] = hn;
        }

        // Clip the velocity against the hit plane (slide, preserve momentum).
        const float vn = curVel.x * hitNormal.x + curVel.y * hitNormal.y;
        if (vn < 0.0f) {
            curVel.x -= hitNormal.x * vn;
            curVel.y -= hitNormal.y * vn;
        }

        // If the clipped velocity still points back into any recorded plane,
        // the corner is fully blocked in 2D (two non-parallel planes exhaust
        // both horizontal degrees of freedom): stop without clipping.
        bool intoEarlierPlane = false;
        for (int j = 0; j < numPlanes; ++j) {
            if (curVel.x * planes[j].x + curVel.y * planes[j].y < -1e-3f) {
                intoEarlierPlane = true;
                break;
            }
        }
        if (intoEarlierPlane) {
            curVel = {0.0f, 0.0f, 0.0f};
            break;
        }
    }

    b.state.velocity.x = curVel.x;
    b.state.velocity.y = curVel.y;
    return {curPos.x, curPos.y, st.origin.z};
}

} // namespace reze::boss_motor::detail

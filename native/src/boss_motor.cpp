// ReZE Native — 60 Hz Native Boss Motor (pure C++20, zero SDK headers)
//
// This translation unit includes the private boss-motion interface and standard
// C++20 headers: it never touches HLSDK / ReHLDS / ReGameDLL / Metamod /
// QuickJS, mirroring `laser_engine.cpp`. All engine interaction goes through
// the frozen `reze::engine` contract: 12-direction context steering with
// whisker hull traces, swept TraceHull horizontal moves with step-up and
// wall-slide, ground/hover tracking, locomotion animation blending, and
// soft-body player separation.

#include "world/boss_motor_internal.h"

#include <algorithm>
#include <cmath>
#include <unordered_map>

namespace reze::boss_motor {

namespace {

using detail::Boss;
using detail::DepenetrateArenaWalls;
using detail::EvaluateSteering;
using detail::HullBaseOffsetZ;
using detail::Normalize2D;
using detail::SweptCircleVsArenaWalls;
using detail::SweptHorizontalMove;
using detail::UnstickBSPHull;
using detail::kDeg2Rad;
using detail::kRad2Deg;
using detail::kSteerIntervalSec;

constexpr float kGravity = 800.0f;

std::unordered_map<int, Boss> g_bosses;
double g_lastTickTime = 0.0;

float WrapDeg(float deg) {
    // O(1) wrap into [-180, 180]: the previous while-loops could spin forever
    // on +/-Inf or huge floats and hang HLDS.
    if (!std::isfinite(deg)) return 0.0f;
    return std::remainderf(deg, 360.0f);
}

// --- Untrusted-input sanitization (JS-supplied configs/commands) ---

bool FiniteVec(const Vec3& v) {
    return std::isfinite(v.x) && std::isfinite(v.y) && std::isfinite(v.z);
}

// Reject non-finite floats outright: NaN/Inf would poison every downstream
// comparison, trace, and clamp. Negative rates/radii would make std::clamp
// receive lo > hi (UB) or drive runaway negative acceleration, so clamp them.
bool SanitizeConfig(BossMotorConfig& cfg) {
    const float scalars[] = {cfg.bodyRadius, cfg.minsZ, cfg.maxsZ, cfg.hoverZ, cfg.hoverBobAmp,
                             cfg.hoverBobFreq, cfg.initialFloorZ, cfg.stepHeight, cfg.maxSafeDrop,
                             cfg.accel, cfg.decel, cfg.turnRateDeg, cfg.nominalWalkSpeed,
                             cfg.nominalRunSpeed};
    for (const float f : scalars) {
        if (!std::isfinite(f)) return false;
    }
    cfg.bodyRadius = std::max(0.0f, cfg.bodyRadius);
    cfg.accel = std::max(0.0f, cfg.accel);
    cfg.decel = std::max(0.0f, cfg.decel);
    cfg.turnRateDeg = std::max(0.0f, cfg.turnRateDeg);
    for (BossArenaWall& w : cfg.walls) {
        if (!std::isfinite(w.ax) || !std::isfinite(w.ay) || !std::isfinite(w.bx) ||
            !std::isfinite(w.by) || !std::isfinite(w.minZ) || !std::isfinite(w.maxZ) ||
            !std::isfinite(w.halfThickness)) {
            return false;
        }
        w.halfThickness = std::max(0.0f, w.halfThickness);
    }
    return true;
}

bool SanitizeCommand(BossMotorCommand& cmd) {
    if (!FiniteVec(cmd.goal) || !FiniteVec(cmd.dashDir) || !FiniteVec(cmd.leashCenter) ||
        (cmd.hasFacePos && !FiniteVec(cmd.facePos))) {
        return false;
    }
    if (!std::isfinite(cmd.desiredSpeed) || !std::isfinite(cmd.maxTurnRateDeg) ||
        !std::isfinite(cmd.leashRadius)) {
        return false;
    }
    cmd.desiredSpeed = std::max(0.0f, cmd.desiredSpeed);
    cmd.maxTurnRateDeg = std::max(0.0f, cmd.maxTurnRateDeg);
    cmd.leashRadius = std::max(0.0f, cmd.leashRadius);
    return true;
}

// Shortest-path angular approach: move `from` toward `to` by at most maxDelta.
float ApproachAngleDeg(float from, float to, float maxDelta) {
    const float d = WrapDeg(to - from);
    return from + std::clamp(d, -maxDelta, maxDelta);
}

// Move a 2D vector toward `target` by at most rate*dt (per-axis approach).
void ApproachVec2(Vec3& v, const Vec3& target, float rate, float dt) {
    if (!std::isfinite(rate) || rate < 0.0f) rate = 0.0f;
    if (!std::isfinite(dt) || dt < 0.0f) dt = 0.0f;
    if (!std::isfinite(v.x)) v.x = 0.0f;
    if (!std::isfinite(v.y)) v.y = 0.0f;
    if (!std::isfinite(target.x) || !std::isfinite(target.y)) return;
    const Vec3 diff = target - v;
    const float len = std::sqrt(diff.x * diff.x + diff.y * diff.y);
    if (len <= 1e-6f) return;
    const float step = std::min(len, rate * dt);
    v.x += (diff.x / len) * step;
    v.y += (diff.y / len) * step;
}

Vec3 ForwardFromYaw(float yawDeg) {
    const float r = yawDeg * kDeg2Rad;
    return {std::cos(r), std::sin(r), 0.0f};
}

void ProcessBoss(Boss& b, double gameTime, float dt) {
    const int entId = b.entId;
    const BossMotorConfig& cfg = b.cfg;
    BossMotorCommand& cmd = b.cmd;
    BossMotorState& st = b.state;

    // Defense in depth: Register/SetCommand reject non-finite fields, but a
    // poisoned command must never reach the integrator — NaN would propagate
    // into origins, velocities, and engine traces.
    if (!std::isfinite(cmd.desiredSpeed) || !std::isfinite(cmd.maxTurnRateDeg) ||
        !std::isfinite(cmd.leashRadius) || !FiniteVec(cmd.goal) || !FiniteVec(cmd.dashDir) ||
        !FiniteVec(cmd.leashCenter) || (cmd.hasFacePos && !FiniteVec(cmd.facePos)) ||
        !std::isfinite(cfg.bodyRadius) || !std::isfinite(cfg.accel) || !std::isfinite(cfg.decel) ||
        !std::isfinite(cfg.turnRateDeg)) {
        return;
    }

    // Read the live entity state; keep the internal yaw synced (snap on large
    // external rotations, e.g. spawn or JS-driven SetEntityAngles).
    st.origin = engine::GetEntityOrigin(entId);
    const float entYaw = engine::GetEntityAngles(entId).y;
    if (std::fabs(WrapDeg(entYaw - st.yaw)) > 90.0f) {
        st.yaw = entYaw;
        const float r = entYaw * kDeg2Rad;
        b.steerDir = {std::cos(r), std::sin(r), 0.0f};
    }

    // --- Mode transitions ---
    if (cmd.mode != b.prevMode) {
        if (cmd.mode == MoveMode::Dash) {
            st.wallHit = false; // clear on command transition to Dash
        }
        b.steerDue = true; // re-evaluate steering immediately on mode change
        b.prevMode = cmd.mode;
    }

    // --- 12-direction context steering (~12 Hz or on change) ---
    if (cmd.mode == MoveMode::Move && (b.steerDue || gameTime - b.lastSteerTime >= kSteerIntervalSec)) {
        EvaluateSteering(b, gameTime);
    }
    if (cmd.mode != MoveMode::Move) {
        b.bypassSign = 0;
    }

    // --- 60 Hz velocity & yaw integration ---
    Vec3 velXY{st.velocity.x, st.velocity.y, 0.0f};
    float yawTarget = st.yaw;
    const bool nearGoal = (cmd.goal - st.origin).length2D() < std::max(cfg.bodyRadius * 2.0f, 64.0f);

    if (cmd.mode == MoveMode::Move) {
        const Vec3 curForward = ForwardFromYaw(st.yaw);
        const float align = std::clamp(curForward.x * b.steerDir.x + curForward.y * b.steerDir.y, -1.0f, 1.0f);
        const float turnFactor = std::clamp(align * 0.35f + 0.65f, 0.60f, 1.0f);
        const Vec3 desired = b.steerDir * (cmd.desiredSpeed * turnFactor);
        const float curSpeed = velXY.length2D();
        const float desSpeed = desired.length2D();
        const float rate = (desSpeed > curSpeed) ? cfg.accel : cfg.decel;
        ApproachVec2(velXY, desired, rate, dt);
        if (cmd.hasFacePos && nearGoal) {
            yawTarget = std::atan2(cmd.facePos.y - st.origin.y, cmd.facePos.x - st.origin.x) * kRad2Deg;
        } else {
            yawTarget = std::atan2(b.steerDir.y, b.steerDir.x) * kRad2Deg;
        }
    } else if (cmd.mode == MoveMode::Idle || cmd.mode == MoveMode::Hold) {
        ApproachVec2(velXY, Vec3{0.0f, 0.0f, 0.0f}, cfg.decel, dt);
        if (cmd.hasFacePos) {
            yawTarget = std::atan2(cmd.facePos.y - st.origin.y, cmd.facePos.x - st.origin.x) * kRad2Deg;
        }
    } else if (cmd.mode == MoveMode::Dash) {
        const Vec3 dashDir = Normalize2D(cmd.dashDir);
        velXY = dashDir * cmd.desiredSpeed; // instant lock onto dashDir
        yawTarget = std::atan2(dashDir.y, dashDir.x) * kRad2Deg;
        st.yaw = yawTarget; // dash snaps yaw immediately
    }

    const float maxTurn = std::min(cmd.maxTurnRateDeg, cfg.turnRateDeg) * dt;
    if (cmd.mode != MoveMode::Dash) {
        st.yaw = ApproachAngleDeg(st.yaw, yawTarget, maxTurn);
    }

    // --- 60 Hz swept horizontal move (step-up & wall-slide) ---
    Vec3 newOrigin;
    if (cmd.mode == MoveMode::Dash) {
        const Vec3 dashDir = Normalize2D(velXY.length2D() > 1e-4f ? velXY : cmd.dashDir);
        const float startZ = st.origin.z + HullBaseOffsetZ(cfg);
        Vec3 start{st.origin.x, st.origin.y, startZ};
        const Vec3 delta{velXY.x * dt, velXY.y * dt, 0.0f};
        const float stepLen = delta.length2D();
        const float bodyExtent = std::max(0.0f, cfg.bodyRadius - 16.0f);
        const float probeLen = stepLen + bodyExtent;

        const auto tr = engine::TraceHull(start, start + dashDir * probeLen, 1, entId, true);
        if (tr.startSolid || tr.allSolid) {
            Vec3 unstuck{};
            if (UnstickBSPHull(entId, start, unstuck)) {
                start = unstuck;
            }
            st.wallHit = true;
            st.wallBlocked = true;
            st.wallNormal = {-dashDir.x, -dashDir.y, 0.0f};
            velXY = {0.0f, 0.0f, 0.0f};
            newOrigin = {start.x, start.y, st.origin.z};
        } else {
            float allowedLen = stepLen;
            bool hit = false;
            Vec3 hitNormal{};

            if (tr.fraction < 1.0f && std::fabs(tr.planeNormal.z) < 0.6f) {
                const float usable = tr.fraction * probeLen - bodyExtent - 1.5f;
                if (usable <= stepLen) {
                    allowedLen = std::max(0.0f, usable);
                    hit = true;
                    hitNormal = tr.planeNormal;
                }
            }

            float wallFrac = 1.0f;
            Vec3 wallNorm{};
            if (SweptCircleVsArenaWalls(cfg, st.origin.z, start, delta, cfg.bodyRadius, wallFrac, wallNorm)) {
                const float wallLen = std::max(0.0f, wallFrac * stepLen - 1.0f);
                if (!hit || wallLen <= allowedLen) {
                    allowedLen = wallLen;
                    hit = true;
                    hitNormal = wallNorm;
                }
            }

            if (hit) {
                st.wallHit = true;
                st.wallBlocked = true;
                st.wallNormal = hitNormal;
                velXY = {0.0f, 0.0f, 0.0f};
                const Vec3 impact{start.x + dashDir.x * allowedLen, start.y + dashDir.y * allowedLen, start.z};
                newOrigin = {impact.x, impact.y, st.origin.z};
                // Small validated backoff along the hit normal (allowedLen > 0
                // or <= 0) so a dash never ends flush in contact with a wall.
                const Vec3 backoffTarget{impact.x + hitNormal.x * 2.0f, impact.y + hitNormal.y * 2.0f, impact.z};
                const auto tb = engine::TraceHull(impact, backoffTarget, 1, entId, true);
                if (!tb.startSolid && !tb.allSolid && tb.fraction > 0.0f) {
                    newOrigin.x = tb.endPos.x;
                    newOrigin.y = tb.endPos.y;
                }
            } else {
                newOrigin = {start.x + delta.x, start.y + delta.y, st.origin.z};
            }
        }
    } else {
        newOrigin = SweptHorizontalMove(b, velXY, dt);
        velXY = {st.velocity.x, st.velocity.y, 0.0f}; // wall-slide may have rewritten it
    }

    // --- Leash clamp (Move/Dash only — never warp an Idle or Hold boss) ---
    if ((cmd.mode == MoveMode::Move || cmd.mode == MoveMode::Dash) && cmd.leashRadius > 0.0f) {
        const float dx = newOrigin.x - cmd.leashCenter.x;
        const float dy = newOrigin.y - cmd.leashCenter.y;
        const float d = std::sqrt(dx * dx + dy * dy);
        if (d > cmd.leashRadius && d > 1e-3f) {
            // remove the outward radial velocity component
            const Vec3 out{dx / d, dy / d, 0.0f};
            const float outV = velXY.x * out.x + velXY.y * out.y;
            if (outV > 0.0f) {
                velXY.x -= out.x * outV;
                velXY.y -= out.y * outV;
            }
            if (d <= cmd.leashRadius + 48.0f) {
                // near the boundary: gently clamp onto the leash circle
                const float s = cmd.leashRadius / d;
                newOrigin.x = cmd.leashCenter.x + dx * s;
                newOrigin.y = cmd.leashCenter.y + dy * s;
            } else {
                // far outside: NEVER teleport across the map — nudge inward by
                // at most maxPull per tick
                const float maxPull = std::max(120.0f, cmd.desiredSpeed) * dt;
                const float pull = std::min(d - cmd.leashRadius, maxPull);
                newOrigin.x -= out.x * pull;
                newOrigin.y -= out.y * pull;
            }
        }
    }

    // --- Hard placed-wall depenetration invariant ---
    bool depenHit = false;
    Vec3 depenNorm{};
    DepenetrateArenaWalls(b, newOrigin, velXY, depenHit, depenNorm);
    if (depenHit) {
        st.wallBlocked = true;
        st.wallNormal = depenNorm;
        if (cmd.mode == MoveMode::Dash) {
            st.wallHit = true;
            velXY = {0.0f, 0.0f, 0.0f};
        }
    }

    // --- Emergency stuck nudge back toward the arena center ---
    if (st.stuckTime > 1.8f && cmd.mode == MoveMode::Move) {
        const Vec3 arenaRef = (cmd.leashRadius > 0.0f) ? cmd.leashCenter : b.spawnOrigin;
        const Vec3 toArena = arenaRef - newOrigin;
        const float toArenaLen = toArena.length2D();
        if (toArenaLen > 1e-3f) {
            const Vec3 nudgeDir{toArena.x / toArenaLen, toArena.y / toArenaLen, 0.0f};
            const Vec3 nudgeStart{newOrigin.x, newOrigin.y, newOrigin.z + HullBaseOffsetZ(cfg)};
            const auto trN = engine::TraceHull(nudgeStart, nudgeStart + nudgeDir * 24.0f, 1, entId, true);
            if (!trN.startSolid && !trN.allSolid && trN.fraction * 24.0f >= 4.0f) {
                newOrigin.x = trN.endPos.x;
                newOrigin.y = trN.endPos.y;
                DepenetrateArenaWalls(b, newOrigin, velXY, depenHit, depenNorm);
                if (depenHit) {
                    st.wallBlocked = true;
                    st.wallNormal = depenNorm;
                }
                st.stuckTime = 0.6f;
            }
        }
    }

    // --- Stuck tracking ---
    const float disp = (newOrigin - st.origin).length2D();
    if (cmd.mode == MoveMode::Move && cmd.desiredSpeed > 20.0f) {
        if (disp < cmd.desiredSpeed * dt * 0.25f) {
            st.stuckTime += dt;
        } else {
            st.stuckTime = std::max(0.0f, st.stuckTime - dt * 2.0f);
        }
    } else {
        st.stuckTime = std::max(0.0f, st.stuckTime - dt * 2.0f);
    }

    // --- Ground tracking / hover Z ---
    auto probeFloorZ = [&]() -> float {
        const float probeTopOffset = std::max(0.0f, 36.0f + cfg.minsZ) + cfg.stepHeight + 8.0f;
        const Vec3 probeStart{newOrigin.x, newOrigin.y, newOrigin.z + probeTopOffset};
        const float probeDist = probeTopOffset + 512.0f;
        auto trf = engine::TraceHull(probeStart, probeStart + Vec3{0.0f, 0.0f, -probeDist}, 1, entId, true);
        if (!trf.startSolid && !trf.allSolid && trf.fraction < 1.0f) {
            return trf.endPos.z - 36.0f; // human_hull endPos is CENTER; floor = center - 36
        }
        if (trf.startSolid || trf.allSolid) {
            const Vec3 lineStart{newOrigin.x, newOrigin.y, newOrigin.z + cfg.stepHeight + 16.0f};
            const auto tl = engine::TraceLine(lineStart, lineStart + Vec3{0.0f, 0.0f, -512.0f}, entId, true);
            if (!tl.startSolid && !tl.allSolid && tl.fraction < 1.0f) return tl.endPos.z;
        }
        return st.floorZ;
    };

    float velZ = st.velocity.z;
    if (cfg.hoverZ > 0.0f) {
        const float floorZ = probeFloorZ();
        st.floorZ = floorZ;
        float targetZ = floorZ + cfg.hoverZ +
                        std::sin(static_cast<float>(gameTime) * cfg.hoverBobFreq) * cfg.hoverBobAmp;
        // Ceiling check so a hovering boss never clips into ceilings.
        const Vec3 ceilStart{newOrigin.x, newOrigin.y, targetZ + cfg.maxsZ};
        const auto trc = engine::TraceHull(ceilStart, ceilStart + Vec3{0.0f, 0.0f, 64.0f}, 1, entId, true);
        if (trc.fraction < 1.0f) {
            targetZ = std::min(targetZ, trc.endPos.z - cfg.maxsZ - 1.0f);
        }
        newOrigin.z += std::clamp(targetZ - newOrigin.z, -400.0f * dt, 400.0f * dt);
        velZ = 0.0f;
        st.onGround = false;
    } else {
        st.floorZ = probeFloorZ();
        const float floorTarget = st.floorZ + 2.0f;
        if (std::fabs(newOrigin.z - floorTarget) <= cfg.stepHeight + 8.0f) {
            // Snap/smooth onto the floor.
            newOrigin.z += (floorTarget - newOrigin.z) * std::min(1.0f, 20.0f * dt);
            velZ = 0.0f;
            st.onGround = true;
        } else {
            velZ -= kGravity * dt;
            newOrigin.z += velZ * dt;
            st.onGround = false;
            if (newOrigin.z <= floorTarget) {
                newOrigin.z = floorTarget;
                velZ = 0.0f;
                st.onGround = true;
            }
        }
    }

    // --- Apply to the entity ---
    st.velocity = {velXY.x, velXY.y, velZ};
    st.speed2D = std::sqrt(velXY.x * velXY.x + velXY.y * velXY.y);
    st.origin = newOrigin;
    engine::SetEntityOrigin(entId, newOrigin);
    engine::SetEntityVelocity(entId, st.velocity);
    engine::SetEntityAngles(entId, {0.0f, st.yaw, 0.0f});

    // --- Locomotion animation blending ---
    if (!cmd.animLocked) {
        if (st.speed2D < 12.0f) {
            engine::SetEntityAnim(entId, cfg.seqIdle, 1.0f, false);
        } else if (cmd.preferRun || st.speed2D > cfg.nominalWalkSpeed * 1.15f) {
            engine::SetEntityAnim(entId, cfg.seqRun,
                                  std::clamp(st.speed2D / std::max(1.0f, cfg.nominalRunSpeed), 0.75f, 1.50f),
                                  false);
        } else {
            engine::SetEntityAnim(entId, cfg.seqWalk,
                                  std::clamp(st.speed2D / std::max(1.0f, cfg.nominalWalkSpeed), 0.55f, 1.45f),
                                  false);
        }
    }

    // --- 60 Hz soft-body player separation ---
    if (cfg.separationEnabled) {
        const int maxPlayers = std::min(engine::GetMaxPlayers(), kMaxPlayers);
        const float zLo = newOrigin.z + cfg.minsZ - 36.0f;
        const float zHi = newOrigin.z + cfg.maxsZ + 36.0f;
        const float minSep = cfg.bodyRadius + 18.0f;
        for (int id = 1; id <= maxPlayers; ++id) {
            if (!engine::IsPlayerValid(id) || !engine::IsPlayerConnected(id) || !engine::IsPlayerAlive(id)) continue;
            if (engine::GetPlayerMoveType(id) != 3) continue; // MOVETYPE_WALK only (skip noclip)
            const Vec3 po = engine::GetPlayerOrigin(id);
            if (po.z < zLo || po.z > zHi) continue;
            const float dx = po.x - newOrigin.x;
            const float dy = po.y - newOrigin.y;
            const float d = std::sqrt(dx * dx + dy * dy);
            if (d >= minSep) continue;
            Vec3 away;
            if (d > 1e-3f) {
                away = {dx / d, dy / d, 0.0f};
            } else {
                // degenerate: perpendicular to boss facing, fallback +X
                const float r = st.yaw * kDeg2Rad;
                away = {-std::sin(r), std::cos(r), 0.0f};
                if (away.length2D() <= 1e-3f) away = {1.0f, 0.0f, 0.0f};
            }
            const float pen = (minSep - d) / minSep;
            const float desiredOut = 140.0f + 220.0f * pen;
            Vec3 pv = engine::GetPlayerVelocity(id);
            const float curOut = pv.x * away.x + pv.y * away.y;
            if (curOut < desiredOut) {
                pv.x += away.x * (desiredOut - curOut);
                pv.y += away.y * (desiredOut - curOut);
                const float sp = std::sqrt(pv.x * pv.x + pv.y * pv.y);
                if (sp > 420.0f) {
                    const float s = 420.0f / sp;
                    pv.x *= s;
                    pv.y *= s;
                }
                engine::SetPlayerVelocity(id, pv); // pv.z untouched
            }
        }
    }
}

} // namespace

bool Register(int entId, const BossMotorConfig& config) {
    if (entId <= 0) return false;
    BossMotorConfig cfg = config;
    if (!SanitizeConfig(cfg)) return false;
    Boss b{};
    b.entId = entId;
    b.cfg = std::move(cfg);
    b.state.active = true;
    b.state.origin = engine::GetEntityOrigin(entId);
    // Leash disabled by default: center on the spawn origin, radius 0, so a
    // boss can never be clamped toward world (0,0,0).
    b.cmd.leashCenter = b.state.origin;
    b.cmd.leashRadius = 0.0f;
    const float yaw = engine::GetEntityAngles(entId).y;
    b.state.yaw = yaw;
    const float r = yaw * kDeg2Rad;
    b.steerDir = {std::cos(r), std::sin(r), 0.0f};
    b.state.floorZ = b.cfg.initialFloorZ; // 0.0f is a valid floor Z — take it literally
    b.state.onGround = true;
    // Arena inward orientation per placed wall: sign of the spawn origin's
    // offset along the wall normal, recorded only when the spawn point is
    // clearly on one side (farther than the boss body can overlap).
    b.spawnOrigin = b.state.origin;
    b.wallInwardSign.assign(b.cfg.walls.size(), 0.0f);
    for (size_t i = 0; i < b.cfg.walls.size(); ++i) {
        const BossArenaWall& w = b.cfg.walls[i];
        const float abx = w.bx - w.ax;
        const float aby = w.by - w.ay;
        const float segLen = std::sqrt(abx * abx + aby * aby);
        if (segLen > 1e-3f) {
            const float vx = -aby / segLen;
            const float vy = abx / segLen;
            const float signedD0 = (b.spawnOrigin.x - w.ax) * vx + (b.spawnOrigin.y - w.ay) * vy;
            if (std::fabs(signedD0) > b.cfg.bodyRadius + std::max(2.0f, w.halfThickness)) {
                b.wallInwardSign[i] = (signedD0 > 0.0f) ? 1.0f : -1.0f;
            }
        }
    }
    g_bosses[entId] = std::move(b);
    return true;
}

void Unregister(int entId) {
    g_bosses.erase(entId);
}

void ClearAll() {
    g_bosses.clear();
}

bool SetCommand(int entId, const BossMotorCommand& cmd) {
    const auto it = g_bosses.find(entId);
    if (it == g_bosses.end()) return false;
    BossMotorCommand safe = cmd;
    if (!SanitizeCommand(safe)) return false;
    Boss& b = it->second;
    // Force an immediate steering re-evaluation on mode or goal change.
    if (safe.mode != b.cmd.mode || safe.goal.distTo(b.cmd.goal) > 1e-3f) {
        b.steerDue = true;
    }
    b.cmd = std::move(safe);
    return true;
}

bool GetState(int entId, BossMotorState& outState) {
    const auto it = g_bosses.find(entId);
    if (it == g_bosses.end()) return false;
    outState = it->second.state;
    return true;
}

void ApplySpawnSeparation(int entId, float radius, float pushSpeed) {
    if (!engine::IsValidEntity(entId)) return;
    // Untrusted JS floats: reject NaN/Inf and clamp negative rates/radii so a
    // bad call can never pull players toward the boss or corrupt velocities.
    if (!std::isfinite(radius) || !std::isfinite(pushSpeed)) return;
    radius = std::max(0.0f, radius);
    pushSpeed = std::max(0.0f, pushSpeed);
    const Vec3 origin = engine::GetEntityOrigin(entId);
    const int maxPlayers = std::min(engine::GetMaxPlayers(), kMaxPlayers);
    for (int id = 1; id <= maxPlayers; ++id) {
        if (!engine::IsPlayerValid(id) || !engine::IsPlayerConnected(id) || !engine::IsPlayerAlive(id)) continue;
        const Vec3 po = engine::GetPlayerOrigin(id);
        const float dx = po.x - origin.x;
        const float dy = po.y - origin.y;
        const float d = std::sqrt(dx * dx + dy * dy);
        if (d >= radius) continue;
        Vec3 away = (d > 1e-3f) ? Vec3{dx / d, dy / d, 0.0f} : Vec3{1.0f, 0.0f, 0.0f};
        Vec3 pv = engine::GetPlayerVelocity(id);
        pv.x += away.x * pushSpeed;
        pv.y += away.y * pushSpeed;
        const float sp = std::sqrt(pv.x * pv.x + pv.y * pv.y);
        if (sp > 420.0f) {
            const float s = 420.0f / sp;
            pv.x *= s;
            pv.y *= s;
        }
        engine::SetPlayerVelocity(id, pv);
    }
}

void Tick(double gameTime) {
    // Throttle to ~60 Hz max: ignore calls < 15 ms after the last accepted
    // tick, and resync if game time ever runs backwards (map change).
    if (g_lastTickTime > 0.0 && gameTime < g_lastTickTime) {
        g_lastTickTime = gameTime;
    }
    if (g_lastTickTime > 0.0 && (gameTime - g_lastTickTime) < 0.015) return;

    const float dt = (g_lastTickTime > 0.0)
                         ? std::clamp(static_cast<float>(gameTime - g_lastTickTime), 0.0f, 0.05f)
                         : 0.016f;
    g_lastTickTime = gameTime;

    if (g_bosses.empty()) return;

    // Prune invalid / non-boss entities.
    for (auto it = g_bosses.begin(); it != g_bosses.end();) {
        const int entId = it->first;
        if (!engine::IsValidEntity(entId) || !engine::IsBossEntity(entId)) {
            it = g_bosses.erase(it);
        } else {
            ++it;
        }
    }
    if (g_bosses.empty()) return;

    for (auto& kv : g_bosses) {
        ProcessBoss(kv.second, gameTime, dt);
    }
}

} // namespace reze::boss_motor

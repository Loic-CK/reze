// ReZE Native — 60 Hz Native Boss Motor (pure C++20, zero SDK headers)
//
// This translation unit deliberately includes ONLY "engine_api.h" and standard
// C++20 headers: it never touches HLSDK / ReHLDS / ReGameDLL / Metamod /
// QuickJS, mirroring `laser_engine.cpp`. All engine interaction goes through
// the frozen `reze::engine` contract: 12-direction context steering with
// whisker hull traces, swept TraceHull horizontal moves with step-up and
// wall-slide, ground/hover tracking, locomotion animation blending, and
// soft-body player separation.

#include "engine_api.h"

#include <algorithm>
#include <array>
#include <cmath>
#include <cstdint>
#include <unordered_map>
#include <vector>

namespace reze::boss_motor {

namespace {

constexpr float kPi = 3.14159265358979323846f;
constexpr float kDeg2Rad = kPi / 180.0f;
constexpr float kRad2Deg = 180.0f / kPi;
constexpr int kSteerRays = 12;
constexpr float kSteerIntervalSec = 0.08f;   // ~12 Hz context steering
constexpr float kBypassHoldSec = 0.75f;      // tangent bypass commit window
constexpr float kGravity = 800.0f;

struct Boss {
    int entId = 0;
    BossMotorConfig cfg{};
    BossMotorCommand cmd{};
    BossMotorState state{};
    Vec3 steerDir{1.0f, 0.0f, 0.0f};
    double lastSteerTime = -1.0;
    bool steerDue = true; // force immediate evaluation on first tick / command change
    int bypassSign = 0;
    double bypassUntil = 0.0;
    MoveMode prevMode = MoveMode::Idle;
};

std::unordered_map<int, Boss> g_bosses;
double g_lastTickTime = 0.0;

Vec3 Normalize2D(const Vec3& v) {
    const float len = std::sqrt(v.x * v.x + v.y * v.y);
    if (len <= 1e-6f) return {1.0f, 0.0f, 0.0f};
    return {v.x / len, v.y / len, 0.0f};
}

float WrapDeg(float deg) {
    while (deg > 180.0f) deg -= 360.0f;
    while (deg < -180.0f) deg += 360.0f;
    return deg;
}

// Shortest-path angular approach: move `from` toward `to` by at most maxDelta.
float ApproachAngleDeg(float from, float to, float maxDelta) {
    const float d = WrapDeg(to - from);
    return from + std::clamp(d, -maxDelta, maxDelta);
}

// Move a 2D vector toward `target` by at most rate*dt (per-axis approach).
void ApproachVec2(Vec3& v, const Vec3& target, float rate, float dt) {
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

float HullBaseOffsetZ(const BossMotorConfig& cfg) {
    // Ground bosses (origin near feet, minsZ >= -4) need the human_hull center
    // raised by max(0, 36 + minsZ) + 8u clearance so the -36u hull bottom sits
    // cleanly above the floor and mild slopes without startSolid.
    return (cfg.hoverZ <= 0.0f) ? (std::max(0.0f, 36.0f + cfg.minsZ) + 8.0f) : 0.0f;
}

// Whisker danger for one horizontal direction: solid wall ahead + leash +
// ledge/pit (for ground bosses that may not drop).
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

// 12-direction context steering, evaluated at ~12 Hz per boss (or immediately
// on mode/goal change). Picks the highest interest-minus-danger ray, with a
// committed left/right tangent bypass when stuck in a corner.
void EvaluateSteering(Boss& b, double gameTime) {
    const BossMotorConfig& cfg = b.cfg;
    const BossMotorCommand& cmd = b.cmd;
    const Vec3 goalDir = Normalize2D(cmd.goal - b.state.origin);
    const float whiskerDist = std::max(72.0f, cfg.bodyRadius + 44.0f);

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

    if (!anyForwardClear || b.state.stuckTime > 0.6f) {
        // Commit to the best left/right tangent bypass side for ~0.75 s.
        if (b.bypassSign == 0 || gameTime >= b.bypassUntil) {
            const Vec3 left{-goalDir.y, goalDir.x, 0.0f};
            const Vec3 right{goalDir.y, -goalDir.x, 0.0f};
            const float dangerL = WhiskerDanger(b, left, whiskerDist);
            const float dangerR = WhiskerDanger(b, right, whiskerDist);
            b.bypassSign = (dangerL <= dangerR) ? 1 : -1;
            b.bypassUntil = gameTime + kBypassHoldSec;
        }
        const Vec3 tangent = (b.bypassSign > 0) ? Vec3{-goalDir.y, goalDir.x, 0.0f}
                                                 : Vec3{goalDir.y, -goalDir.x, 0.0f};
        b.steerDir = Normalize2D(goalDir * 0.35f + tangent * 0.65f);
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

// 60 Hz swept TraceHull horizontal move with step-up and 2D wall-slide.
// Returns the new XY position; updates `velXY` (wall-slide projection) and
// the wall flags in `state`.
Vec3 SweptHorizontalMove(Boss& b, const Vec3& velXY, float dt) {
    const BossMotorConfig& cfg = b.cfg;
    BossMotorState& st = b.state;
    const float startZ = st.origin.z + HullBaseOffsetZ(cfg);
    const Vec3 start{st.origin.x, st.origin.y, startZ};
    const Vec3 delta{velXY.x * dt, velXY.y * dt, 0.0f};

    st.wallBlocked = false;
    auto tr = engine::TraceHull(start, start + delta, 1, b.entId, true);
    if (tr.startSolid || tr.allSolid) {
        // Hull grazing a brush corner while embedded: fall back to a point
        // trace so the boss doesn't freeze at fraction = 0.
        tr = engine::TraceLine(start, start + delta, b.entId, true);
    }
    const bool blocked = (tr.fraction < 1.0f && std::fabs(tr.planeNormal.z) < 0.6f);
    if (!blocked) {
        const Vec3 end = (tr.fraction >= 1.0f) ? start + delta : tr.endPos;
        return {end.x, end.y, st.origin.z};
    }

    // Step-up: trace up by stepHeight, sweep the remaining delta at the raised
    // Z, then trace back down onto walkable floor.
    const Vec3 upStart = start + Vec3{0.0f, 0.0f, cfg.stepHeight};
    const auto trUp = engine::TraceHull(upStart, upStart + delta, 1, b.entId, true);
    const bool upBlocked = (trUp.fraction < 1.0f && std::fabs(trUp.planeNormal.z) < 0.6f);
    if (!upBlocked) {
        const Vec3 raisedEnd = (trUp.fraction >= 1.0f) ? upStart + delta : trUp.endPos;
        const auto trDown = engine::TraceHull(raisedEnd, raisedEnd + Vec3{0.0f, 0.0f, -(cfg.stepHeight + 8.0f)}, 1, b.entId, true);
        const float progOrig = tr.fraction * delta.length2D();
        const float progStep = trUp.fraction * delta.length2D();
        if (!trDown.startSolid && !trDown.allSolid && trDown.fraction < 1.0f && trDown.planeNormal.z >= 0.6f &&
            progStep > progOrig + 1.0f) {
            return {trDown.endPos.x, trDown.endPos.y, st.origin.z};
        }
    }

    // 2D wall-slide: project the remaining delta along the wall tangent.
    st.wallBlocked = true;
    st.wallNormal = tr.planeNormal;
    const Vec3 n = tr.planeNormal;
    Vec3 slide = delta - n * delta.dot(n);
    slide.z = 0.0f;
    const auto tr2 = engine::TraceHull(start, start + slide, 1, b.entId, true);
    Vec3 end;
    if (tr2.fraction >= 1.0f) {
        end = start + slide;
    } else if (std::fabs(tr2.planeNormal.z) < 0.6f) {
        end = tr2.endPos;
        st.wallNormal = tr2.planeNormal;
        Vec3 slide2 = slide - tr2.planeNormal * slide.dot(tr2.planeNormal);
        slide2.z = 0.0f;
        const auto tr3 = engine::TraceHull(start, start + slide2, 1, b.entId, true);
        end = (tr3.fraction >= 1.0f) ? start + slide2 : tr3.endPos;
    } else {
        end = tr.endPos;
    }
    // Slide the velocity along the wall too, so momentum is preserved.
    Vec3 v2{velXY.x, velXY.y, 0.0f};
    v2 = v2 - n * v2.dot(n);
    b.state.velocity.x = v2.x;
    b.state.velocity.y = v2.y;
    return {end.x, end.y, st.origin.z};
}

void ProcessBoss(Boss& b, double gameTime, float dt) {
    const int entId = b.entId;
    const BossMotorConfig& cfg = b.cfg;
    BossMotorCommand& cmd = b.cmd;
    BossMotorState& st = b.state;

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
        const float turnFactor = std::clamp(align * 0.5f + 0.5f, 0.25f, 1.0f);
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
        const float startZ = st.origin.z + HullBaseOffsetZ(cfg);
        const Vec3 start{st.origin.x, st.origin.y, startZ};
        const Vec3 delta{velXY.x * dt, velXY.y * dt, 0.0f};
        const auto tr = engine::TraceHull(start, start + delta, 1, entId, true);
        if (!tr.startSolid && !tr.allSolid && tr.fraction < 0.99f && std::fabs(tr.planeNormal.z) < 0.6f) {
            st.wallHit = true;
            velXY = {0.0f, 0.0f, 0.0f};
            newOrigin = {tr.endPos.x, tr.endPos.y, st.origin.z};
        } else {
            const Vec3 end = (tr.fraction >= 1.0f) ? start + delta : tr.endPos;
            newOrigin = {end.x, end.y, st.origin.z};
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
    float velZ = st.velocity.z;
    if (cfg.hoverZ > 0.0f) {
        const float probeTopOffset = std::max(0.0f, 36.0f + cfg.minsZ) + cfg.stepHeight + 8.0f;
        const Vec3 probeStart{newOrigin.x, newOrigin.y, newOrigin.z + probeTopOffset};
        const float probeDist = probeTopOffset + 512.0f;
        auto trf = engine::TraceHull(probeStart, probeStart + Vec3{0.0f, 0.0f, -probeDist}, 1, entId, true);
        float floorZ = st.floorZ;
        if (!trf.startSolid && !trf.allSolid && trf.fraction < 1.0f) {
            floorZ = trf.endPos.z - 36.0f; // human_hull endPos is the CENTER; floor surface = center - 36
        } else if (trf.startSolid || trf.allSolid) {
            // Point-trace fallback from just above the boss feet (no -36 offset).
            const Vec3 lineStart{newOrigin.x, newOrigin.y, newOrigin.z + cfg.stepHeight + 16.0f};
            const auto tl = engine::TraceLine(lineStart, lineStart + Vec3{0.0f, 0.0f, -512.0f}, entId, true);
            if (!tl.startSolid && !tl.allSolid && tl.fraction < 1.0f) floorZ = tl.endPos.z;
        }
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
        // Ground boss: probe the floor from above the current Z down past 512.
        const float probeTopOffset = std::max(0.0f, 36.0f + cfg.minsZ) + cfg.stepHeight + 8.0f;
        const Vec3 probeStart{newOrigin.x, newOrigin.y, newOrigin.z + probeTopOffset};
        const float probeDist = probeTopOffset + 512.0f;
        auto trf = engine::TraceHull(probeStart, probeStart + Vec3{0.0f, 0.0f, -probeDist}, 1, entId, true);
        if (!trf.startSolid && !trf.allSolid && trf.fraction < 1.0f) {
            st.floorZ = trf.endPos.z - 36.0f; // human_hull endPos is the CENTER; floor surface = center - 36
        } else if (trf.startSolid || trf.allSolid) {
            // Point-trace fallback from just above the boss feet (no -36 offset).
            const Vec3 lineStart{newOrigin.x, newOrigin.y, newOrigin.z + cfg.stepHeight + 16.0f};
            const auto tl = engine::TraceLine(lineStart, lineStart + Vec3{0.0f, 0.0f, -512.0f}, entId, true);
            if (!tl.startSolid && !tl.allSolid && tl.fraction < 1.0f) st.floorZ = tl.endPos.z;
        }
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
    Boss b{};
    b.entId = entId;
    b.cfg = config;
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
    b.state.floorZ = config.initialFloorZ; // 0.0f is a valid floor Z — take it literally
    b.state.onGround = true;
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
    Boss& b = it->second;
    // Force an immediate steering re-evaluation on mode or goal change.
    if (cmd.mode != b.cmd.mode || cmd.goal.distTo(b.cmd.goal) > 1e-3f) {
        b.steerDue = true;
    }
    b.cmd = cmd;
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

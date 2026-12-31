#include "steering.h"
#include "nav_io.h"

#include <algorithm>
#include <cmath>
#include <limits>
#include <numbers>

namespace reze::bot_brain {
namespace {
constexpr float kPi = std::numbers::pi_v<float>;
constexpr float kSector = 2*kPi/kSteeringSectors;
constexpr float kHorizon = 1.5f;
constexpr float kLookAhead = kDefaultRunSpeed * 0.14f;
constexpr float a = 0.92387953f, b = 0.38268343f, c = 0.70710678f;
constexpr Vec3 kDirs[kSteeringSectors] = {
    {1,0,0},{a,b,0},{c,c,0},{b,a,0},{0,1,0},{-b,a,0},{-c,c,0},{-a,b,0},
    {-1,0,0},{-a,-b,0},{-c,-c,0},{-b,-a,0},{0,-1,0},{b,-a,0},{c,-c,0},{a,-b,0}
};

Vec3 XY(Vec3 v) { return {v.x,v.y,0}; }
float Cross(Vec3 u, Vec3 v) { return u.x*v.y - u.y*v.x; }
float Area(Vec3 p, Vec3 q, Vec3 r) { return Cross(q-p,r-p); }
Vec3 Perp(Vec3 v) { return {-v.y,v.x,0}; }

bool Drop(const NavPoly& p) {
    return std::find(p.neighbors,p.neighbors+p.vertCount,kBorderDropoff) != p.neighbors+p.vertCount;
}

void MaskBorders(const NavMeshData& n, const NavPoly& p, Vec3 pos, float* danger) {
    for (int e = 0; e < p.vertCount; ++e) {
        auto border = p.neighbors[e];
        if (border != kBorderWall && border != kBorderDropoff) continue;
        Vec3 start = n.verts[p.verts[e]];
        Vec3 edge = XY(n.verts[p.verts[(e+1)%p.vertCount]]-start);
        float len = edge.length();
        if (len < 1e-6f) continue;
        Vec3 along = edge*(1/len);
        Vec3 inward = Perp(along);
        if (inward.dot(p.center-start) < 0) inward = inward*(-1);
        float gap = inward.dot(pos-start);
        float buffer = border == kBorderDropoff ? kPlayerRadius : 4.f;
        const auto prevNb = p.neighbors[(e + p.vertCount - 1) % p.vertCount];
        const auto nextNb = p.neighbors[(e + 1) % p.vertCount];
        const float padStart = prevNb < n.polyCount ? 0.f : buffer;
        const float padEnd = nextNb < n.polyCount ? 0.f : buffer;
        for (int i = 0; i < kSteeringSectors; ++i) {
            float approach = -inward.dot(kDirs[i]);
            if (approach <= 0 || gap - kLookAhead*approach > buffer) continue;
            float t = std::max(0.f,(gap-buffer)/approach);
            float s = along.dot(pos + kDirs[i]*t - start);
            if (s >= -padStart && s <= len+padEnd) danger[i] = 1;
        }
    }
}

void AvoidAgent(Vec3 pos, Vec3 vel, const BotAgentView& other, float* danger, float horizon) {
    if (std::abs(other.pos.z-pos.z) >= kStandHeight) return;
    Vec3 w = XY(other.pos-pos), v = XY(vel-other.vel);
    float aa = v.dot(v), bb = w.dot(v), cc = w.dot(w)-4*kPlayerRadius*kPlayerRadius;
    float tau = 0;
    if (cc > 0) {
        float disc = bb*bb-aa*cc;
        if (aa < 1e-6f || bb <= 0 || disc < 0) return;
        tau = cc/(bb+std::sqrt(disc)); // equivalent smaller root without cancellation
        if (tau > horizon) return;
    }
    Vec3 axis = (w-v*tau).normalized();
    if (axis.lengthSq() == 0) axis = v.normalized();
    for (int i = 0; i < kSteeringSectors; ++i) {
        float cone = std::max(0.f,axis.dot(kDirs[i]));
        danger[i] = std::max(danger[i],cone*(1-tau/horizon));
    }
}
} // namespace

bool ComputeFunnelTarget(const NavMeshData& n, const uint16_t* path, size_t len,
                         const Vec3& pos, const Vec3& goal, float radius, FunnelResult& out) {
    out = {};
    if (!path || !len || path[0] >= n.polyCount || radius < 0) return false;
    const auto& current = n.polys[path[0]];
    Vec3 left = pos, right = pos, axisEnd = goal;
    bool corner = false;
    out.target = goal;
    out.minPortalWidth = std::numeric_limits<float>::infinity();
    // Only the first corner is needed. Keep scanning for width and validity after it.
    for (size_t i = 1; i <= len; ++i) {
        Vec3 l = goal, r = goal;
        if (i < len) {
            float width;
            if (!GetSharedPortal(n,path[i-1],path[i],l,r,width)) return false;
            const auto& prev = n.polys[path[i-1]];
            const auto& next = n.polys[path[i]];
            if (Area(prev.center,next.center,l) < Area(prev.center,next.center,r)) std::swap(l,r);
            if (i == 1) axisEnd = (l+r)*0.5f;
            out.minPortalWidth = std::min(out.minPortalWidth,width);
            if (width < kBeamWidthThreshold || Drop(prev) || Drop(next)) {
                Vec3 inset = (r-l)*(width > 0 ? std::min(0.5f,radius/width) : 0.5f);
                l = l+inset;
                r = r-inset;
            }
        }
        if (corner) continue;
        if (Area(pos,right,r) >= 0) {
            if ((right-pos).length2D() < 1e-5f || Area(pos,left,r) <= 0) right = r;
            else {
                out.target = left;
                corner = true;
                continue;
            }
        }
        if (Area(pos,left,l) <= 0) {
            if ((left-pos).length2D() < 1e-5f || Area(pos,right,l) >= 0) left = l;
            else {
                out.target = right;
                corner = true;
            }
        }
    }
    out.inBeamMode = (current.flags & BeamEdge) || current.area == uint8_t(PolyArea::Beam);
    out.reachedGoal = len == 1 && pos.distTo(goal) <= std::max(radius,1.f);
    out.tangent = XY(out.target-pos).normalized();
    if (out.inBeamMode) {
        Vec3 axis = XY(axisEnd-current.center).normalized();
        out.crossTrackError = Cross(axis,pos-current.center);
        float phi = -std::atan(4.f*out.crossTrackError/kDefaultRunSpeed);
        out.tangent = out.tangent*std::cos(phi) + Perp(out.tangent)*std::sin(phi);
    }
    return true;
}

float FitParabolicPeakAngle(const float (&scores)[kSteeringSectors], int best, float& angle) {
    best = (best%kSteeringSectors + kSteeringSectors)%kSteeringSectors;
    float prev = scores[(best+kSteeringSectors-1)%kSteeringSectors];
    float next = scores[(best+1)%kSteeringSectors];
    float curvature = 2*scores[best]-prev-next;
    float delta = curvature > 1e-6f ? std::clamp((next-prev)/(2*curvature),-0.5f,0.5f) : 0;
    angle = (float(best)+delta)*kSector;
    return delta;
}

bool FiniteVec(Vec3 v) {
    return std::isfinite(v.x) && std::isfinite(v.y) && std::isfinite(v.z);
}

bool EvaluateContextSteering(const NavMeshData& n, uint16_t p, const Vec3& pos,
                             const Vec3& vel, const Vec3& target, bool beamMode,
                             const BotAgentView* bots, size_t count, int self,
                             float (&interest)[kSteeringSectors], float (&danger)[kSteeringSectors],
                             SteeringOutput& out, bool diagnostics, bool ignoreSameTeam, float dangerHorizonSec,
                             Vec3 prevDir, const uint16_t* corridor, size_t corridorLen) {
    out = {};
    if (p >= n.polyCount || (!bots && count) || !FiniteVec(pos) || !FiniteVec(vel) || !FiniteVec(target))
        return false;
    Vec3 g = XY(target).normalized(), v = XY(vel).normalized();
    const bool hasPrev = FiniteVec(prevDir) && XY(prevDir).lengthSq() > 1e-6f;
    if (hasPrev) prevDir = XY(prevDir).normalized();
    const bool sharpDropTurn = Drop(n.polys[p]) && v.lengthSq() > 1e-6f && g.dot(v) < 0.6f;
    for (int i = 0; i < kSteeringSectors; ++i) {
        interest[i] = std::max(0.f,g.dot(kDirs[i]));
        if (!sharpDropTurn) {
            interest[i] += 0.25f*std::max(0.f,v.dot(kDirs[i]));
            if (hasPrev) interest[i] += 0.15f*std::max(0.f,prevDir.dot(kDirs[i]));
        }
        danger[i] = 0;
    }
    MaskBorders(n,n.polys[p],pos,danger);
    if (corridor && corridorLen > 1) {
        const auto next = corridor[1];
        if (next < n.polyCount && next != p) MaskBorders(n,n.polys[next],pos,danger);
        if (corridorLen > 2) {
            const auto third = corridor[2];
            if (third < n.polyCount && third != p && third != next
                && pos.distTo(n.polys[third].center) <= kLookAhead*2.f)
                MaskBorders(n,n.polys[third],pos,danger);
        }
    }
    bool borderBlocksForward = g.lengthSq() > 0.f;
    for (int i = 0; i < kSteeringSectors && borderBlocksForward; ++i) {
        if (g.dot(kDirs[i]) >= -0.05f && danger[i] < 0.999f) borderBlocksForward = false;
    }
    const float horizon = std::isfinite(dangerHorizonSec) && dangerHorizonSec > 0.f ? dangerHorizonSec : kHorizon;
    const BotAgentView* me = nullptr;
    if (beamMode || ignoreSameTeam) {
        for (size_t j = 0; j < count && !me; ++j)
            if (bots[j].id == self) me = &bots[j];
    }
    for (size_t j = 0; j < count; ++j) {
        if (!FiniteVec(bots[j].pos) || !FiniteVec(bots[j].vel)) continue;
        if (bots[j].id == self || ((beamMode || ignoreSameTeam) && (!me || me->team == bots[j].team))) continue;
        AvoidAgent(pos,vel,bots[j],danger,horizon);
    }
    out.minDanger = *std::min_element(danger,danger+kSteeringSectors);
    out.allBlocked = out.minDanger >= 0.999f;
    auto safe = [&](int i) { return danger[i] <= out.minDanger+0.001f; };
    int best = -1;
    for (int i = 0; i < kSteeringSectors; ++i) {
        if (diagnostics) {
            out.maxDanger = std::max(out.maxDanger, danger[i]);
            if (danger[i] >= .99f || !safe(i)) --out.unmaskedSectors;
        }
        if (!safe(i)) interest[i] = 0;
        else if (best < 0 || interest[i] > interest[best]) best = i;
    }
    out.bestSector = best;
    out.peakInterest = interest[best];
    out.angleRad = float(best)*kSector;
    if (safe((best+kSteeringSectors-1)%kSteeringSectors) && safe((best+1)%kSteeringSectors))
        FitParabolicPeakAngle(interest,best,out.angleRad);
    const bool borderForcedReverse = !out.allBlocked && borderBlocksForward && g.dot(kDirs[best]) < -0.05f;
    if (!out.allBlocked && !borderForcedReverse) out.direction = {std::cos(out.angleRad),std::sin(out.angleRad),0};
    else if (g.lengthSq() > 0) {
        Vec3 fb = g;
        const auto& poly = n.polys[p];
        for (int e = 0; e < poly.vertCount; ++e) {
            if (poly.neighbors[e] != kBorderDropoff) continue;
            Vec3 start = n.verts[poly.verts[e]];
            Vec3 edge = XY(n.verts[poly.verts[(e+1)%poly.vertCount]] - start);
            float len = edge.length();
            if (len < 1e-6f) continue;
            Vec3 along = edge * (1.f / len);
            Vec3 inward = Perp(along);
            if (inward.dot(poly.center - start) < 0) inward = inward * -1.f;
            const auto prevNb = poly.neighbors[(e + poly.vertCount - 1) % poly.vertCount];
            const auto nextNb = poly.neighbors[(e + 1) % poly.vertCount];
            const float padStart = prevNb < n.polyCount ? 0.f : kPlayerRadius;
            const float padEnd = nextNb < n.polyCount ? 0.f : kPlayerRadius;
            const float s = along.dot(pos - start);
            if (s >= -padStart && s <= len + padEnd &&
                inward.dot(pos - start) < kPlayerRadius && inward.dot(fb) < 0)
                fb = fb - inward * inward.dot(fb);
        }
        out.direction = fb.lengthSq() > 1e-6f ? fb.normalized() : g;
    }
    if (out.direction.lengthSq() > 0 && XY(vel).length() > 60.f && n.polys[p].area != uint8_t(PolyArea::Water)) {
        Vec3 brakeDir = out.direction;
        bool braked = false;
        auto brakePoly = [&](const NavPoly& poly) {
            if (poly.area == uint8_t(PolyArea::Water)) return;
            for (int e = 0; e < poly.vertCount; ++e) {
                if (poly.neighbors[e] != kBorderDropoff) continue;
                Vec3 start = n.verts[poly.verts[e]];
                Vec3 edge = XY(n.verts[poly.verts[(e+1)%poly.vertCount]] - start);
                float len = edge.length();
                if (len < 1e-6f) continue;
                Vec3 along = edge * (1.f / len);
                Vec3 inward = Perp(along);
                if (inward.dot(poly.center - start) < 0) inward = inward * -1.f;
                const float gap = inward.dot(pos - start);
                const float outwardSpeed = -inward.dot(XY(vel));
                const float s = along.dot(pos - start);
                const auto prevNb = poly.neighbors[(e + poly.vertCount - 1) % poly.vertCount];
                const auto nextNb = poly.neighbors[(e + 1) % poly.vertCount];
                const float padStart = prevNb < n.polyCount ? 0.f : kPlayerRadius;
                const float padEnd = nextNb < n.polyCount ? 0.f : kPlayerRadius;
                const float brakeDist = 24.f + std::clamp((outwardSpeed - 200.f) * 0.25f, 0.f, 24.f);
                const bool highSpeedEdge = gap < brakeDist && outwardSpeed > 80.f;
                const bool tightDriftEdge = gap < 8.f && outwardSpeed > 10.f;
                const bool pastEdge = gap < 2.f;
                const float tHit = (highSpeedEdge && gap > 0.f) ? std::min(0.25f, gap / outwardSpeed) : 0.f;
                const float sPred = along.dot((pos + XY(vel) * tHit) - start);
                const bool onSpan = (s >= -padStart && s <= len + padEnd) ||
                                    (highSpeedEdge && sPred >= -padStart && sPred <= len + padEnd);
                if ((highSpeedEdge || tightDriftEdge || pastEdge) && onSpan) {
                    const float push = pastEdge ? std::max(1.2f, outwardSpeed / 100.f)
                                                : std::clamp(outwardSpeed / 120.f, 0.5f, 2.0f);
                    brakeDir = brakeDir + inward * push;
                    braked = true;
                }
            }
        };
        uint16_t checked[32]{};
        int checkedCount = 0;
        auto tryBrake = [&](uint16_t id) {
            if (id >= n.polyCount) return;
            for (int i = 0; i < checkedCount; ++i)
                if (checked[i] == id) return;
            if (checkedCount >= 32) return;
            checked[checkedCount++] = id;
            brakePoly(n.polys[id]);
        };
        tryBrake(p);
        if (corridor && corridorLen > 1 && corridor[1] < n.polyCount)
            tryBrake(corridor[1]);
        if (corridor && corridorLen > 2 && corridor[2] < n.polyCount
            && pos.distTo(n.polys[corridor[2]].center) <= kLookAhead * 2.f)
            tryBrake(corridor[2]);
        const Vec3 velXY = XY(vel);
        auto tryBrakeNeighbors = [&](uint16_t baseId) {
            const auto& base = n.polys[baseId];
            for (int e = 0; e < base.vertCount; ++e) {
                const uint16_t nb = base.neighbors[e];
                if (nb < n.polyCount && XY(n.polys[nb].center - pos).dot(velXY) > 0.f)
                    tryBrake(nb);
            }
        };
        tryBrakeNeighbors(p);
        if (corridor && corridorLen > 1 && corridor[1] < n.polyCount
            && pos.distTo(n.polys[corridor[1]].center) <= kLookAhead)
            tryBrakeNeighbors(corridor[1]);
        if (braked && brakeDir.lengthSq() > 1e-6f) out.direction = brakeDir.normalized();
    }
    if (diagnostics && !out.allBlocked && g.lengthSq() > 0)
        out.steerDivDeg = std::acos(std::clamp(g.dot(out.direction), -1.f, 1.f)) * (180.f/kPi);
    return true;
}

Vec3 ComputeAirControlWishVelocity(const Vec3& pos, const Vec3& vel, const Vec3& landing,
                                   float maxSpeed, float gravity, float airAccel) {
    if (!FiniteVec(pos) || !FiniteVec(vel) || !FiniteVec(landing) || !std::isfinite(maxSpeed)
        || !std::isfinite(gravity) || !std::isfinite(airAccel)
        || maxSpeed <= 0 || gravity <= 0 || airAccel <= 0) return {};

    const Vec3 d = XY(landing-pos);
    const float dist = d.length();
    if (!std::isfinite(dist)) return {};
    // High above a lower landing ledge and still short of it: steer onto the platform
    // instead of reverse-braking over the void.
    if (dist > 12.f && pos.z > landing.z + 48.f && d.dot(XY(vel)) > 0.f) {
        const Vec3 dDir = d * (1.f / dist);
        const Vec3 v2 = XY(vel);
        const float vSpd = v2.length();
        if (vSpd > 30.f && v2.dot(dDir) > 25.f) {
            const Vec3 vDir = v2 * (1.f / vSpd);
            const float cross = vDir.x * dDir.y - vDir.y * dDir.x;
            if (std::abs(cross) > 0.08f) {
                // GoldSrc PM_AirAccelerate caps air wishspeed at 30 u/s; steering
                // orthogonal to vel keeps dot(vel, wishdir) == 0 for full air-strafe
                // turning without braking forward speed over the void.
                const Vec3 perp = cross > 0.f ? Vec3{-vDir.y, vDir.x, 0.f} : Vec3{vDir.y, -vDir.x, 0.f};
                return perp * maxSpeed;
            }
        }
        return dDir * maxSpeed;
    }
    // High above a deep drop and still rising/clearing the takeoff lip: coast past the edge
    // instead of reverse-braking back onto the cliff.
    if (pos.z > landing.z + 128.f && vel.z > -100.f && d.dot(XY(vel)) <= 0.f)
        return {};
    // Already over the landing target while falling fast: coast straight down instead of
    // issuing full reverse braking that can eject the bot off a wall-backed narrow ledge.
    if (dist <= 20.f && pos.z > landing.z + 8.f && vel.z < -250.f) return {};
    Vec3 vDes{};
    float tRem = 0.f;
    if (dist > 8.f) {
        const float drop = std::max(0.f,pos.z-landing.z);
        const float disc = std::max(0.f,vel.z*vel.z + 2.f*gravity*drop);
        tRem = std::clamp((vel.z+std::sqrt(disc))/std::max(1.f,gravity),0.08f,1.5f);
        float reqSpd = std::min(maxSpeed,dist/tRem);
        if (dist < 24.f) reqSpd = std::min(reqSpd,maxSpeed*(dist/24.f));
        vDes = d*(reqSpd/dist);
    }
    // Inside the landing radius, brake any remaining horizontal drift.
    Vec3 vErr = vDes-XY(vel);
    if (dist > 12.f && pos.z > landing.z + 8.f && vel.z < -220.f && d.dot(XY(vel)) > 0.f) {
        const Vec3 dDir = d * (1.f / dist);
        const float predOvershoot = XY(vel).dot(dDir) * tRem - dist;
        const float alongErr = vErr.dot(dDir);
        if (alongErr < 0.f && predOvershoot <= 16.f) vErr = vErr - dDir * alongErr;
    }
    const Vec3 v2 = XY(vel);
    const float v2LenSq = v2.lengthSq();
    const float errLen = vErr.length();
    if (v2LenSq > 900.f && errLen >= 8.f && v2.dot(vErr) >= 25.f * errLen) {
        const Vec3 vDir = v2 * (1.f / std::sqrt(v2LenSq));
        const Vec3 vPerp = vErr - vDir * vErr.dot(vDir);
        if (vPerp.lengthSq() >= 64.f) vErr = vPerp;
    }
    const float error = vErr.length();
    if (!std::isfinite(error) || error < 8.f) return {};
    const float wishSpeed = (dist <= 8.f && airAccel > 20.f)
        ? std::min(maxSpeed, std::min(30.f, error * (12.f / airAccel)))
        : std::min(maxSpeed, error * 2.f);
    return vErr.normalized() * wishSpeed;
}

JumpPlan EvaluateJumpKinematics(const Vec3& from, const Vec3& to, float gravity,
                                float speed, float boost) {
    JumpPlan plan;
    if (!FiniteVec(from) || !FiniteVec(to) || !std::isfinite(gravity) || !std::isfinite(speed)
        || !std::isfinite(boost) || gravity <= 0 || speed < 0) return plan;
    plan.deltaZ = to.z-from.z;
    plan.horizontalDist = (to-from).length2D();
    float initial = std::sqrt(2*gravity*kGoldSrcJumpApex);
    // Edge-to-edge gap: each hull may overhang its supporting edge by one radius.
    float travel = std::max(0.f,plan.horizontalDist-2*kPlayerRadius);
    for (bool twice : {false,true}) {
        if (twice && !(boost > 0)) continue;
        float apex = kGoldSrcJumpApex + (twice ? boost*boost/(2*gravity) : 0);
        float rise = (initial + (twice ? boost : 0))/gravity;
        for (bool duck : {false,true}) {
            float drop = apex + (duck ? kDuckLift : 0) - plan.deltaZ;
            if (drop < 0) continue;
            float time = rise + std::sqrt(2*drop/gravity);
            if (travel > speed*time) continue;
            plan.feasible = true;
            plan.needsCrouch = duck;
            plan.needsDoubleJump = twice;
            plan.airTimeSec = time;
            plan.requiredHorizSpeed = travel/time;
            return plan;
        }
    }
    return plan;
}

namespace {
// Columns of Rz(yaw) Ry(pitch) Rx(roll).
struct Basis {
    Vec3 x,y,z;
    explicit Basis(Vec3 degrees) {
        Vec3 r = degrees*(kPi/180);
        float cp = std::cos(r.x), sp = std::sin(r.x);
        float cy = std::cos(r.y), sy = std::sin(r.y);
        float cr = std::cos(r.z), sr = std::sin(r.z);
        x = {cy*cp,sy*cp,-sp};
        y = {cy*sp*sr-sy*cr,sy*sp*sr+cy*cr,cp*sr};
        z = {cy*sp*cr+sy*sr,sy*sp*cr-cy*sr,cp*cr};
    }
    Vec3 rotate(Vec3 v) const { return x*v.x+y*v.y+z*v.z; }
};
} // namespace

Vec3 WorldToVehicleLocal(const Vec3& world, const VehicleFrame& frame) {
    Basis basis(frame.angles);
    Vec3 p = world-frame.origin;
    return {basis.x.dot(p),basis.y.dot(p),basis.z.dot(p)};
}

Vec3 VehicleLocalToWorld(const Vec3& local, const VehicleFrame& frame) {
    return frame.origin+Basis(frame.angles).rotate(local);
}

Vec3 ComputePlatformInheritedVelocity(const Vec3& world, const Vec3& localVel, const VehicleFrame& frame) {
    Vec3 w = frame.angularVelocity, r = world-frame.origin;
    Vec3 tangent{w.y*r.z-w.z*r.y,w.z*r.x-w.x*r.z,w.x*r.y-w.y*r.x};
    return frame.linearVelocity + tangent + Basis(frame.angles).rotate(localVel);
}

bool IsBoardingPortalOpen(const Vec3& dock, const Vec3& deck, const VehicleFrame& frame,
                          float maxDist, float maxSpeed) {
    return dock.distTo(deck) <= maxDist && ComputePlatformInheritedVelocity(deck,{},frame).length() <= maxSpeed;
}

namespace {
// Intersect the relative XY trajectory with a segment expanded by the hull.
// The rectangle and the two circular caps form one convex time interval.
bool Sweep(Vec3 pos, Vec3 vel, const LaserObstacle& laser, float horizon, float& enter, float& exit) {
    Vec3 p = XY(pos-laser.start), v = XY(vel-laser.velocity);
    Vec3 edge = XY(laser.end-laser.start);
    float radius = kPlayerRadius + laser.radius;
    enter = std::numeric_limits<float>::infinity();
    exit = 0;
    auto merge = [&](float lo, float hi) {
        if (hi < 0 || hi < lo) return;
        enter = std::min(enter,std::max(0.f,lo));
        exit = std::max(exit,hi);
    };
    float speedSq = v.lengthSq();
    for (Vec3 w : {p,p-edge}) {
        float offset = w.lengthSq()-radius*radius;
        if (speedSq < 1e-8f) {
            if (offset <= 0) merge(0,std::numeric_limits<float>::infinity());
            continue;
        }
        float dot = w.dot(v), disc = dot*dot-speedSq*offset;
        if (disc < 0) continue;
        float root = std::sqrt(disc);
        merge((-dot-root)/speedSq,(-dot+root)/speedSq);
    }
    if (edge.lengthSq() > 1e-8f) {
        Vec3 axis = edge.normalized();
        float lo = 0, hi = std::numeric_limits<float>::infinity();
        auto clip = [&](Vec3 dir, float low, float high) {
            float x = p.dot(dir), speed = v.dot(dir);
            if (std::abs(speed) < 1e-7f) return x >= low && x <= high;
            float t0 = (low-x)/speed, t1 = (high-x)/speed;
            lo = std::max(lo,std::min(t0,t1));
            hi = std::min(hi,std::max(t0,t1));
            return lo <= hi;
        };
        if (clip(axis,0,edge.length()) && clip(Perp(axis),-radius,radius)) merge(lo,hi);
    }
    // Preserve full dwell for a moving obstacle entering near the horizon.
    if (!std::isfinite(exit)) exit = horizon;
    return enter <= horizon;
}
} // namespace

LaserDecision EvaluateLaserAvoidance(const Vec3& pos, const Vec3& vel,
                                     const LaserObstacle* lasers, size_t count,
                                     float gravity, float horizon) {
    LaserDecision best;
    if (!lasers || !FiniteVec(pos) || !FiniteVec(vel) || !std::isfinite(gravity)
        || !std::isfinite(horizon) || gravity <= 0 || horizon <= 0) return best;
    for (size_t i = 0; i < count; ++i) {
        const auto& l = lasers[i];
        if (!FiniteVec(l.start) || !FiniteVec(l.end) || !FiniteVec(l.velocity)
            || !std::isfinite(l.radius) || !std::isfinite(l.halfHeight)) continue;
        LaserDecision d;
        if (!Sweep(pos,vel,l,horizon,d.tEnter,d.tExit)) continue;
        d.laserIdx = static_cast<int>(i);
        float vz = l.velocity.z-vel.z;
        float z0 = vz*d.tEnter-pos.z, z1 = vz*d.tExit-pos.z;
        float extent = l.radius+l.halfHeight;
        float bottom = std::min(l.start.z,l.end.z)+std::min(z0,z1)-extent;
        float top = std::max(l.start.z,l.end.z)+std::max(z0,z1)+extent;
        if (bottom > kStandHeight || top < 0) d.action = LaserAction::StandSafe;
        else if (bottom > kCrouchHeight) d.action = LaserAction::CrouchSafe;
        else {
            d.action = LaserAction::EvadeLateral;
            float drop = kGoldSrcJumpApex+kDuckLift-top;
            if (drop > 0) {
                float rise = std::sqrt(2*kGoldSrcJumpApex/gravity);
                float half = std::sqrt(2*drop/gravity);
                float first = std::max(0.f,rise-half), last = rise+half;
                d.tJumpMin = std::max(0.f,d.tExit-last);
                d.tJumpMax = d.tEnter-first;
                if (d.tJumpMax > d.tJumpMin) d.action = LaserAction::CrouchJump;
            }
            if (d.action == LaserAction::EvadeLateral) {
                Vec3 lateral = Perp(XY(vel-l.velocity)).normalized();
                if (lateral.lengthSq() == 0) lateral = XY(l.end-l.start).normalized();
                if (lateral.lengthSq() == 0) lateral = {1,0,0};
                d.evadeDir = lateral.dot(pos-(l.start+l.end)*0.5f) < 0 ? lateral*(-1) : lateral;
            }
        }
        // A harmless overhead beam must not hide a later collision.
        if (best.laserIdx < 0 || (best.action == LaserAction::StandSafe && d.action != best.action)
            || ((best.action == LaserAction::StandSafe) == (d.action == LaserAction::StandSafe)
                && d.tEnter < best.tEnter)) best = d;
    }
    return best;
}

} // namespace reze::bot_brain

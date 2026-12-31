#pragma once

#include "nav_types.h"

namespace reze::bot_brain {

struct FunnelResult {
    Vec3 target{}, tangent{};
    float crossTrackError = 0, minPortalWidth = 0;
    bool inBeamMode = false, reachedGoal = false;
};

bool ComputeFunnelTarget(const NavMeshData& nav, const uint16_t* corridor, size_t corridorLen,
                         const Vec3& pos, const Vec3& goalPos, float agentRadius, FunnelResult& out);

struct SteeringOutput {
    Vec3 direction{};
    float angleRad = 0, minDanger = 0, peakInterest = 0;
    int bestSector = 0;
    bool allBlocked = false;
    float maxDanger = 0, steerDivDeg = 0;
    uint8_t unmaskedSectors = kSteeringSectors;
};

// Returns the fractional sector offset from bestIdx.
float FitParabolicPeakAngle(const float (&scores)[kSteeringSectors], int bestIdx, float& outAngleRad);
// Include self in neighbors for mixed teams. Otherwise assume a friendly crowd.
bool EvaluateContextSteering(const NavMeshData& nav, uint16_t curPoly, const Vec3& pos,
                             const Vec3& vel, const Vec3& targetDir, bool beamMode,
                             const BotAgentView* neighbors, size_t neighborCount, int selfId,
                             float (&interest)[kSteeringSectors], float (&danger)[kSteeringSectors],
                             SteeringOutput& out, bool diagnostics = false, bool ignoreSameTeam = false,
                             float dangerHorizonSec = 1.5f, Vec3 prevDir = {},
                             const uint16_t* corridor = nullptr, size_t corridorLen = 0);

Vec3 ComputeAirControlWishVelocity(const Vec3& pos, const Vec3& vel, const Vec3& landing,
                                   float maxSpeed, float gravity = kDefaultGravity,
                                   float airAccel = 10.f);

struct JumpPlan {
    bool feasible = false, needsCrouch = false, needsDoubleJump = false;
    float horizontalDist = 0, deltaZ = 0, airTimeSec = 0, requiredHorizSpeed = 0;
};

JumpPlan EvaluateJumpKinematics(const Vec3& from, const Vec3& to, float gravity = kDefaultGravity,
                                float runSpeed = kDefaultRunSpeed, float doubleJumpBoostZ = 0);
Vec3 WorldToVehicleLocal(const Vec3& worldPos, const VehicleFrame& frame);
Vec3 VehicleLocalToWorld(const Vec3& localPos, const VehicleFrame& frame);
Vec3 ComputePlatformInheritedVelocity(const Vec3& worldPos, const Vec3& localVel, const VehicleFrame& frame);
bool IsBoardingPortalOpen(const Vec3& dockWorldPos, const Vec3& deckWorldPos, const VehicleFrame& frame,
                          float maxDist = 48, float maxRelSpeed = 80);

struct LaserDecision {
    LaserAction action = LaserAction::None;
    int laserIdx = -1;
    float tEnter = 0, tExit = 0, tJumpMin = 0, tJumpMax = 0;
    Vec3 evadeDir{};
};

// botPos.z is feet height. Times are seconds relative to the current frame.
LaserDecision EvaluateLaserAvoidance(const Vec3& botPos, const Vec3& botVel,
                                     const LaserObstacle* lasers, size_t laserCount,
                                     float gravity = kDefaultGravity, float horizonSec = 1.5f);

} // namespace reze::bot_brain

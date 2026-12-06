#include "bridge/regame_internal.h"

using namespace reze::regame_bridge;

namespace reze::engine {

// --- Native C++ Movement / Physics Policies ---

void SetFastBhopEnabled(bool enabled, float maxSpeed) {
    g_FastBhopEnabled = enabled;
    if (maxSpeed > 0.0f) g_BhopMaxSpeed = maxSpeed;
}

bool IsFastBhopEnabled() {
    return g_FastBhopEnabled;
}

float GetBhopMaxSpeed() {
    return g_BhopMaxSpeed;
}

void SetNoJumpSlowdown(bool enabled) {
    g_NoJumpSlowdown = enabled;
}

bool IsNoJumpSlowdown() {
    return g_NoJumpSlowdown;
}

int GetPlayerAirJumpsUsed(int id) {
    return id >= 1 && id <= MaxClientsSafe() ? g_AirJumpsUsed[id] : 0;
}

void SetDoubleJumpPolicy(bool enabled, float boostZ, uint32_t allowedPlayerMask, int maxAirJumps) {
    g_DoubleJumpEnabled = enabled;
    g_DoubleJumpBoostZ = boostZ;
    g_DoubleJumpAllowedMask = allowedPlayerMask;
    g_DoubleJumpMaxAir = maxAirJumps >= 0 ? maxAirJumps : 1;
}

bool IsDoubleJumpEnabled() {
    return g_DoubleJumpEnabled;
}

float GetDoubleJumpBoostZ() {
    return g_DoubleJumpBoostZ;
}

uint32_t GetDoubleJumpAllowedMask() {
    return g_DoubleJumpAllowedMask;
}

int GetDoubleJumpMaxAirJumps() {
    return g_DoubleJumpMaxAir;
}

} // namespace reze::engine

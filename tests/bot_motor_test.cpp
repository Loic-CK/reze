#include <cassert>
#include <cstring>
#include <iostream>
#include <limits>
#include "../native/src/bot_engine.cpp"

using namespace reze;
using namespace reze::bots;
namespace {
double timeNow = 1;
bool connected = true, alive = true, hidden = false, selectionSucceeds = false;
bool floorAhead = true;
bool narrowBridge = false;
bool waterExitRight = false;
Vec3 origin{0, 0, 36}, velocity{}, target{500, 0, 48}, entityOrigin{0, 0, 0};
int weapon = 19, flags = 1 << 9, clip = 30, moveType = 3, waterLevel = 0;
uint16_t lastButtons = 0;
Vec3 angles{};
float lastForward = 0, lastSide = 0, lastUp = 0;
int selected = 0;
}
namespace reze::engine {
double GetGameTime() { return timeNow; }
int GetMaxPlayers() { return 32; }
int CreateFakeClient(const char*, CsTeam, bool) { connected = alive = true; return 1; }
bool KickClient(int, const char*) { connected = false; return true; }
bool IsPlayerConnected(int) { return connected; }
bool IsPlayerAlive(int) { return alive; }
Vec3 GetPlayerOrigin(int id) { return id == 1 ? origin : target; }
Vec3 GetPlayerVelocity(int) { return velocity; }
Vec3 GetPlayerViewOfs(int) { return {0, 0, 28}; }
Vec3 GetPlayerViewAngles(int) { return angles; }
int GetPlayerFlags(int) { return flags; }
int GetPlayerMoveType(int) { return moveType; }
int GetPlayerWaterLevel(int) { return waterLevel; }
int GetPlayerGroundEntity(int) { return 0; }
int GetPlayerActiveWeaponId(int) { return weapon; }
int GetPlayerActiveWeaponEnt(int) { return 40; }
float GetPlayerMaxSpeed(int) { return 250; }
int GetWeaponMaxClip(int) { return 30; }
int GetWeaponClip(int) { return clip; }
bool TryUnstuckPlayer(int) { return true; }
bool IsValidEntity(int id) { return id == 40 || id == 60; }
Vec3 GetEntityOrigin(int) { return entityOrigin; }
Vec3 GetEntityMins(int) { return {-50, -50, 0}; }
Vec3 GetEntityMaxs(int) { return {50, 50, 40}; }
Vec3 GetEntityAbsMin(int) { return entityOrigin + Vec3{-50, -50, 0}; }
Vec3 GetEntityAbsMax(int) { return entityOrigin + Vec3{50, 50, 40}; }
int GetWeaponIdByName(const char* name) {
    if (!std::strcmp(name, "weapon_knife")) return 29;
    if (!std::strcmp(name, "weapon_hegrenade")) return 4;
    if (!std::strcmp(name, "weapon_flashbang")) return 25;
    if (!std::strcmp(name, "weapon_smokegrenade")) return 9;
    if (!std::strcmp(name, "weapon_p228")) return 1;
    return 19;
}
bool SelectPlayerItem(int, const char* name) {
    selected = GetWeaponIdByName(name);
    if (selectionSucceeds) weapon = selected;
    return selectionSucceeds;
}
std::string GetPlayerSlotWeaponName(int, int slot) { return slot == 2 ? "weapon_p228" : "weapon_p90"; }
TraceLineResult TraceLine(const Vec3&, const Vec3& end, int, bool) {
    TraceLineResult tr;
    tr.fraction = hidden ? 0.25f : 1;
    tr.endPos = end;
    return tr;
}
TraceLineResult TraceHull(const Vec3& a, const Vec3& b, int hull, int, bool) {
    TraceLineResult tr;
    tr.fraction = 1;
    tr.endPos = b;
    const float floor = hull == 3 ? 18 : 36;
    if (narrowBridge && b.z < a.z && std::fabs(b.y) > 4.0f) {
        return tr;
    }
    if (waterExitRight && b.z > a.z + 160.0f) {
        tr.fraction = std::fabs(a.y - 82.0f) < 32.0f ? 1.0f : 0.25f;
        tr.endPos = a + (b - a) * tr.fraction;
    }
    if (b.z < a.z && b.z < floor && (floorAhead || a.length2D() < 20)) {
        tr.fraction = 0.5f;
        tr.endPos.z = floor;
        tr.planeNormal.z = 1;
    }
    return tr;
}
void RunPlayerMove(int, const Vec3& view, float forward, float side, float up, uint16_t buttons, uint8_t, uint8_t) {
    lastButtons = buttons;
    angles = view;
    lastForward = forward;
    lastSide = side;
    lastUp = up;
}
}

namespace {
BotProfileConfig profile() {
    BotProfileConfig p;
    p.aimNoiseDeg = 0;
    p.reactionSec = 0.2f;
    p.burstPauseSec = 0;
    return p;
}
void reset() {
    OnMapEnd();
    timeNow += 5;
    origin = {0, 0, 36};
    velocity = {};
    target = {500, 0, 48};
    entityOrigin = {};
    angles = {};
    flags = 1 << 9;
    moveType = 3;
    waterLevel = 0;
    clip = 30;
    weapon = 19;
    lastButtons = 0;
    hidden = selectionSucceeds = false;
    floorAhead = true;
    narrowBridge = false;
    waterExitRight = false;
    assert(Create("test", CsTeam::CT, profile(), true) == 1);
    Tick(timeNow);
}
void advance(double seconds) {
    for (int i = 0; i < static_cast<int>(std::ceil(seconds * 60)); ++i) {
        timeNow += 1.0 / 60;
        Tick(timeNow);
    }
}
BotCommand combat() {
    BotCommand cmd;
    cmd.mode = BotMoveMode::Hold;
    cmd.targetEnt = 2;
    cmd.fire = true;
    return cmd;
}
void lifecycleAndValidation() {
    reset();
    auto cmd = combat();
    assert(SetCommand(1, cmd));
    advance(0.35);
    assert(lastButtons & 1);
    advance(1.3);
    assert(!(lastButtons & 1));
    BotState state;
    GetState(1, state);
    assert(state.commandExpired);
    assert(SetCommand(1, cmd));
    advance(0.35);
    assert(lastButtons & 1);
    alive = false;
    advance(0.05);
    alive = true;
    advance(0.35);
    assert(!(lastButtons & 1));
    assert(SetCommand(1, cmd));
    advance(0.35);
    OnPlayerSpawn(1);
    advance(0.35);
    assert(!(lastButtons & 1));
    cmd.aimTarget.x = std::numeric_limits<float>::infinity();
    assert(!SetCommand(1, cmd));
    advance(0.05);
    assert(!(lastButtons & 1));
    auto bad = profile();
    bad.aimNoiseDeg = std::numeric_limits<float>::quiet_NaN();
    assert(!SetProfile(1, bad));
    OnPlayerDisconnect(1);
    assert(!IsManaged(1) && !SetCommand(1, combat()));
}
void visibilityAndReaction() {
    reset();
    assert(SetCommand(1, combat()));
    advance(0.10);
    assert(!(lastButtons & 1));
    advance(0.25);
    assert(lastButtons & 1);
    hidden = true;
    target = {0, 500, 48};
    advance(0.2);
    assert(!(lastButtons & 1));
    assert(std::fabs(angles.y) < 2); // No tracking the hidden target's new live origin.
    advance(0.65);
    assert(g_slots[1].lastVisiblePoint.lengthSq() == 0);
    hidden = false;
    target = {500, 0, 48};
    assert(SetCommand(1, combat()));
    advance(0.10);
    assert(!(lastButtons & 1));
    advance(0.3);
    assert(lastButtons & 1);

    reset();
    auto p = profile();
    p.reactionSec = 0;
    p.maxTurnRateDeg = 60;
    assert(SetProfile(1, p));
    target = {1000, 176, 48};
    assert(SetCommand(1, combat()));
    advance(0.1);
    assert(!(lastButtons & 1)); // 10-degree rifle tolerance is inappropriate at long range.
    reset();
    assert(SetProfile(1, p));
    target = {60, 10, 48};
    assert(SetCommand(1, combat()));
    advance(0.1);
    assert(lastButtons & 1);

    reset();
    BotCommand brush;
    brush.mode = BotMoveMode::Hold;
    brush.targetEnt = 40;
    brush.hasAimTarget = true;
    brush.aimTarget = {500, 0, 48};
    brush.fire = true;
    entityOrigin = {};
    auto fast = profile();
    fast.reactionSec = 0;
    assert(SetProfile(1, fast));
    assert(SetCommand(1, brush));
    advance(0.4);
    assert(lastButtons & 1);
    assert(std::fabs(angles.y) < 2.0f);
}
void weaponsAndRelease() {
    reset();
    BotCommand cmd = combat();
    cmd.weaponPref = BotWeaponPref::Grenade;
    cmd.grenadeClass = "weapon_hegrenade";
    assert(SetCommand(1, cmd));
    advance(0.4);
    assert(selected == 4 && !(lastButtons & 1));
    weapon = 9; // Wrong grenade must not be thrown.
    advance(0.1);
    assert(!(lastButtons & 1));
    weapon = 4;
    advance(0.1);
    assert(lastButtons & 1);
    cmd.fire = false;
    assert(SetCommand(1, cmd));
    advance(0.05);
    assert(!(lastButtons & 1));
    target = {40, 0, 48};
    weapon = 29;
    cmd = combat();
    cmd.weaponPref = BotWeaponPref::Knife;
    cmd.altFire = true;
    assert(SetCommand(1, cmd));
    advance(0.35);
    assert((lastButtons & (1 << 11)) && !(lastButtons & 1));
    weapon = 1;
    clip = 0;
    cmd.fire = cmd.altFire = false;
    assert(SetCommand(1, cmd));
    advance(0.05);
    assert(!(lastButtons & (1 << 13))); // Materia P228 isn't firearm auto-reload.
}
void jumpsAndVehicles() {
    reset();
    BotCommand cmd;
    cmd.jump = true;
    assert(SetCommand(1, cmd));
    advance(0.03);
    assert(lastButtons & (1 << 1));
    advance(0.2);
    assert(!(lastButtons & (1 << 1))); // Grounded held command doesn't continuously retrigger.
    flags = 0;
    velocity.z = 0;
    advance(0.1);
    assert(!(lastButtons & (1 << 1))); // No double jump without command permission.
    reset();
    cmd.doubleJump = true;
    assert(SetCommand(1, cmd));
    advance(0.03);
    flags = 0;
    velocity.z = 0;
    advance(0.02);
    assert(!(lastButtons & (1 << 1)));
    advance(0.02);
    assert(lastButtons & (1 << 1));
    reset();
    auto p = profile();
    p.allowDoubleJump = false;
    assert(SetProfile(1, p));
    assert(SetCommand(1, cmd));
    advance(0.03);
    flags = 0;
    advance(0.2);
    assert(!(lastButtons & (1 << 1)));
    reset();
    cmd = {};
    cmd.mode = BotMoveMode::RideEntity;
    cmd.rideEnt = 60;
    cmd.hasMoveGoal = true;
    cmd.moveGoal = origin;
    assert(SetCommand(1, cmd));
    advance(0.05);
    assert(lastForward == 0 && lastSide == 0);
    entityOrigin.x = 100;
    advance(0.05);
    assert(std::hypot(lastForward, lastSide) > 100);
    reset();
    moveType = 5;
    cmd = {};
    cmd.mode = BotMoveMode::ClimbLadder;
    cmd.hasMoveGoal = true;
    cmd.moveGoal = origin + Vec3{0, 0, 150};
    assert(SetCommand(1, cmd));
    advance(0.1);
    assert(lastForward > 0 && angles.x < 0);
    moveType = 3;
    waterLevel = 3;
    cmd.mode = BotMoveMode::Swim;
    assert(SetCommand(1, cmd));
    advance(0.1);
    assert(lastUp > 0);
}

void unsafeSteeringStops() {
    reset();
    floorAhead = false;
    BotCommand cmd;
    cmd.mode = BotMoveMode::RunTo;
    cmd.hasMoveGoal = true;
    cmd.moveGoal = {500, 0, 36};
    assert(SetCommand(1, cmd));
    advance(0.2);
    assert(lastForward == 0 && lastSide == 0);
}

void unsafeLowerGoalStops() {
    reset();
    floorAhead = false;
    BotCommand cmd;
    cmd.mode = BotMoveMode::RunTo;
    cmd.hasMoveGoal = true;
    cmd.moveGoal = {500, 0, -100};
    assert(SetCommand(1, cmd));
    advance(0.2);
    assert(lastForward == 0 && lastSide == 0);
}

void narrowBridgeSteeringRecenters() {
    reset();
    narrowBridge = true;
    BotCommand cmd;
    cmd.mode = BotMoveMode::RunTo;
    cmd.hasMoveGoal = true;
    cmd.moveGoal = {500, 140, 36};
    assert(SetCommand(1, cmd));
    advance(0.2);
    assert(lastSide != 0);
}
void narrowTraversalUsesSafeMotorInput() {
    reset();
    BotCommand normal;
    normal.mode = BotMoveMode::RunTo;
    normal.hasMoveGoal = true;
    normal.moveGoal = {500, 0, 36};
    assert(SetCommand(1, normal));
    advance(0.2);
    const float normalSpeed = std::hypot(lastForward, lastSide);
    assert(normalSpeed > 300.0f);
    assert(!(lastButtons & (1 << 2)));

    reset();
    BotCommand narrow = normal;
    narrow.narrowTraversal = true;
    assert(SetCommand(1, narrow));
    advance(0.2);
    assert(!(lastButtons & (1 << 2)));
    assert(std::hypot(lastForward, lastSide) < normalSpeed * 0.90f);
}
void submergedExitSearchSteersSideways() {
    reset();
    waterLevel = 3;
    waterExitRight = true;
    BotCommand cmd;
    cmd.mode = BotMoveMode::Swim;
    cmd.hasMoveGoal = true;
    cmd.moveGoal = {500, 0, 300};
    assert(SetCommand(1, cmd));
    advance(1.5);
    assert(std::fabs(lastSide) > 40.0f);
    assert(lastUp > 0.0f);
}
}
int main() {
    lifecycleAndValidation();
    visibilityAndReaction();
    weaponsAndRelease();
    jumpsAndVehicles();
    unsafeSteeringStops();
    unsafeLowerGoalStops();
    narrowBridgeSteeringRecenters();
    narrowTraversalUsesSafeMotorInput();
    submergedExitSearchSteersSideways();
    std::cout << "motor: TTL/lifecycle, finite input, LOS/reaction, weapon/release, jump/ride, ledge/narrow safety passed\n";
}

#pragma once

/**
 * ReZE Native — Frozen Internal C++20 Engine <-> Scripting VM Contract
 *
 * Design rules:
 * - Zero HLSDK / Metamod / QuickJS headers included here so `reapi_bridge.cpp`,
 *   `js_host.cpp`, `js_bindings.cpp`, and `bsp_parser.cpp` compile in parallel
 *   with zero macro pollution (`min`/`max`/`byte`/`BOOL`/`Vector`) and zero
 *   interface mismatch.
 * - All player indices are 1-based CS 1.6 slots (`1 .. kMaxPlayers`), `0` means
 *   world / broadcast / none unless documented otherwise.
 */

#include <algorithm>
#include <cctype>
#include <cmath>
#include <cstddef>
#include <cstdint>
#include <string>
#include <string_view>
#include <unordered_map>
#include <vector>

namespace reze {

constexpr int kMaxPlayers = 32;
constexpr int kInvalidEntity = -1;
#ifndef REZE_VERSION
#define REZE_VERSION "0.9.1"
#endif
constexpr const char* kNativeVersion = REZE_VERSION;

// ============================================================================
// Core Math & Engine Enums
// ============================================================================

struct Vec3 {
    float x = 0.0f;
    float y = 0.0f;
    float z = 0.0f;

    constexpr Vec3() = default;
    constexpr Vec3(float x_, float y_, float z_) : x(x_), y(y_), z(z_) {}

    constexpr Vec3 operator+(const Vec3& o) const { return {x + o.x, y + o.y, z + o.z}; }
    constexpr Vec3 operator-(const Vec3& o) const { return {x - o.x, y - o.y, z - o.z}; }
    constexpr Vec3 operator*(float s) const { return {x * s, y * s, z * s}; }

    float dot(const Vec3& o) const { return x * o.x + y * o.y + z * o.z; }
    float lengthSq() const { return x * x + y * y + z * z; }
    float length() const { return std::sqrt(lengthSq()); }
    float length2D() const { return std::sqrt(x * x + y * y); }
    float distTo(const Vec3& o) const { return (*this - o).length(); }

    Vec3 normalized() const {
        const float len = length();
        if (len <= 1e-6f) return {};
        return {x / len, y / len, z / len};
    }
};

namespace util {

inline std::string ToLower(std::string_view s) {
    std::string out;
    out.reserve(s.size());
    for (unsigned char c : s) {
        out.push_back(static_cast<char>(std::tolower(c)));
    }
    return out;
}

inline uint32_t PlayerBit(int id) {
    return (id >= 1 && id <= kMaxPlayers) ? (1u << static_cast<uint32_t>(id - 1)) : 0u;
}

inline bool SegmentIntersectsAabb(const Vec3& a, const Vec3& b, const Vec3& bMin, const Vec3& bMax,
                                  float margin = 0.0f, float* outT = nullptr) {
    const Vec3 lo{bMin.x - margin, bMin.y - margin, bMin.z - margin};
    const Vec3 hi{bMax.x + margin, bMax.y + margin, bMax.z + margin};
    const Vec3 d = b - a;
    float tMin = 0.0f;
    float tMax = 1.0f;
    const float aArr[3] = {a.x, a.y, a.z};
    const float dArr[3] = {d.x, d.y, d.z};
    const float loArr[3] = {lo.x, lo.y, lo.z};
    const float hiArr[3] = {hi.x, hi.y, hi.z};
    for (int i = 0; i < 3; ++i) {
        if (std::fabs(dArr[i]) < 1e-8f) {
            if (aArr[i] < loArr[i] || aArr[i] > hiArr[i]) return false;
        } else {
            const float invD = 1.0f / dArr[i];
            float t1 = (loArr[i] - aArr[i]) * invD;
            float t2 = (hiArr[i] - aArr[i]) * invD;
            if (t1 > t2) std::swap(t1, t2);
            tMin = std::max(tMin, t1);
            tMax = std::min(tMax, t2);
            if (tMin > tMax) return false;
        }
    }
    if (outT) *outT = tMin;
    return true;
}

} // namespace util

enum class HookResult : int {
    Continue = 0,
    Handled = 1,
    Supercede = 2
};

enum class CsTeam : int {
    Unassigned = 0,
    Terrorist = 1,
    CT = 2,
    Spectator = 3
};

enum class ArmorType : int {
    None = 0,
    Kevlar = 1,
    VestHelm = 2
};

enum class GiveType : int {
    Append = 0,
    Replace = 1,
    DropAndReplace = 2
};

enum class WinStatus : int {
    None = 0,
    CTs = 1,
    Terrorists = 2,
    Draw = 3
};

enum class GrenadeSlot : int {
    HE = 0,
    Flash = 1,
    Smoke = 2
};

enum class SemiclipMode : int {
    Off = 0,
    HumansOnly = 1,
    AllTeammates = 2
};

enum class HideMode : int {
    Off = 0,
    Teammates = 1,
    Distance = 2
};

// ============================================================================
// HUD, Visuals & Menu Parameter Structs
// ============================================================================

struct ColorRgb {
    uint8_t r = 255;
    uint8_t g = 255;
    uint8_t b = 255;
};

struct HudParams {
    uint8_t r = 255;
    uint8_t g = 255;
    uint8_t b = 255;
    float x = -1.0f;
    float y = 0.35f;
    int effects = 0;
    float fxTime = 0.0f;
    float holdTime = 2.0f;
    float fadeIn = 0.05f;
    float fadeOut = 0.1f;
    int channel = -1; // -1 = auto, 1..4 = fixed GoldSrc HUD channel
};

struct DhudParams {
    uint8_t r = 255;
    uint8_t g = 255;
    uint8_t b = 255;
    float x = -1.0f;
    float y = 0.25f;
    int effects = 0;
    float fxTime = 0.0f;
    float holdTime = 2.5f;
    float fadeIn = 0.05f;
    float fadeOut = 0.15f;
};

struct ScreenFadeParams {
    float durationSec = 0.5f;
    float holdSec = 0.2f;
    int flags = 0; // FFADE_IN=0, FFADE_OUT=1, FFADE_MODULATE=2, FFADE_STAYOUT=4
    uint8_t r = 0;
    uint8_t g = 0;
    uint8_t b = 0;
    uint8_t alpha = 128;
};

// --- Lighting, ScreenShake & Swept Laser Beams (implemented by `reapi_bridge.cpp` / `laser_engine.cpp`) ---

struct ScreenShakeParams {
    float amplitude = 4.0f;
    float durationSec = 1.0f;
    float frequency = 40.0f;
};

struct LaserBeamSpec {
    Vec3 startA{};
    Vec3 startB{};
    Vec3 velocity{};
    float durationSec = 2.5f;
    float telegraphSec = 0.75f;
    float radius = 6.0f;
    int spriteIndex = 0;
    int width = 18;
    int noise = 0;
    ColorRgb color{255, 60, 40};
    int brightness = 240;
    uint32_t teamMask = 0x3u; // bit 0 = CT/Human, bit 1 = Terrorist/Zombie
    float hitCooldownSec = 0.0f; // <= 0 => hit each player at most once per laser
    std::string tag;
    // --- Anchored TE_BEAMENTS visuals & multi-layer blade dressing ---
    std::string endcapModel;          // precached sprite model for MOVETYPE_NOCLIP endcap anchors
    float endcapScale = 0.45f;        // endcap sprite scale
    int coreSpriteIndex = 0;          // > 0 => white-hot core TE_BEAMENTS layer on top of the halo
    int coreWidth = 7;
    int crackleSpriteIndex = 0;       // > 0 => electric crackle overlay layer
    int crackleWidth = 10;
    int crackleNoise = 12;
    int shockwaveSpriteIndex = 0;     // > 0 => TE_BEAMCYLINDER charge-up telegraph at both ends
    bool enableDlight = false;        // moving TE_DLIGHT that follows the beam midpoint
    int dlightRadius = 20;
    bool enableSparks = false;        // moving TE_SPARKS at both beam ends
    float doubleRailOffsetZ = 0.0f;   // |z| >= 1 => second parallel beam rail offset by z
};

struct LaserBeamInfo {
    int id = 0;
    std::string tag;
    Vec3 startA{};
    Vec3 startB{};
    Vec3 curA{};
    Vec3 curB{};
    Vec3 velocity{};
    float elapsedSec = 0.0f;
    float telegraphSec = 0.0f;
    float durationSec = 0.0f;
    bool active = false;
    ColorRgb color{};
};

struct MenuItemSpec {
    std::string id;
    std::string label;
    bool enabled = true;
};

struct MenuSpec {
    std::string title;
    std::vector<MenuItemSpec> items;
    int timeoutSec = 30;
    bool exitOption = true;
};

// ============================================================================
// GoldSrc BSP v30 Entity-Graph Structs (implemented by `bsp_parser.cpp`)
// ============================================================================

struct BspTargetLink {
    std::string target;
    float delaySec = 0.0f;
};

struct BspEntityInfo {
    int bspIndex = -1;
    std::string classname;
    std::string targetname;
    std::string target;
    std::string message;
    std::string model; // e.g. "*14" for brush models
    int spawnflags = 0;
    float wait = 0.0f;
    float delay = 0.0f;
    float health = 0.0f;
    Vec3 origin{};
    Vec3 mins{};
    Vec3 maxs{};
    Vec3 centroid{}; // Resolved world-space center (origin + brush bbox center)
    bool hasBrushBounds = false;
    std::vector<BspTargetLink> outputs;
    std::vector<int> reverseActivators;
    std::unordered_map<std::string, std::string> props;
};

enum class BspActivationMethod : int {
    Use = 0,
    Shoot = 1,
    Touch = 2,
    Trigger = 3
};

enum class BspBreakableKind : int {
    Obstacle = 0,
    DenialBridge = 1,
    Boss = 2
};

struct BspModelBounds {
    Vec3 mins{};
    Vec3 maxs{};
    Vec3 origin{};
};

struct BspActivatorLink {
    int activatorBspIndex = -1;
    std::string activatorClassname;
    std::string activatorTargetname;
    Vec3 activatorPos{};
    BspActivationMethod method = BspActivationMethod::Use;
    float totalDelaySec = 0.0f;
    float waitSec = 0.0f;
    int depth = 1;
};

struct BspDoorInfo {
    int bspIndex = -1;
    std::string classname;
    std::string targetname;
    std::string model;
    Vec3 centroid{};
    Vec3 mins{};
    Vec3 maxs{};
    bool startOpen = false;
    bool toggleable = false;
    bool useOnly = false;
    bool passable = false;
    float waitSec = 0.0f;
    std::vector<BspActivatorLink> activators;
};

struct BspBreakableInfo {
    int bspIndex = -1;
    std::string targetname;
    std::string model;
    Vec3 centroid{};
    Vec3 mins{};
    Vec3 maxs{};
    float health = 0.0f;
    bool triggerOnly = false;
    BspBreakableKind kind = BspBreakableKind::Obstacle;
    std::vector<BspActivatorLink> activators;
};

struct BspVehicleWaypoint {
    int bspIndex = -1;
    std::string targetname;
    Vec3 origin{};
    float speed = 0.0f;
    std::string fireTarget;
    bool isStop = false;
};

struct BspVehicleInfo {
    int bspIndex = -1;
    std::string classname;
    std::string targetname;
    std::string model;
    Vec3 boardingOrigin{};
    Vec3 finalDestination{};
    Vec3 mins{};
    Vec3 maxs{};
    Vec3 safeDeckMins{};
    Vec3 safeDeckMaxs{};
    float speed = 0.0f;
    float totalTravelDist = 0.0f;
    bool isEscapeVehicle = false;
    std::vector<BspVehicleWaypoint> waypoints;
    std::vector<BspActivatorLink> activators;
};

struct BspTeleportInfo {
    int triggerBspIndex = -1;
    std::string targetname;
    std::string destName;
    std::string model;
    Vec3 triggerOrigin{};
    Vec3 triggerMins{};
    Vec3 triggerMaxs{};
    Vec3 destOrigin{};
    Vec3 destAngles{};
    bool hasDestination = false;
    bool startsDisabled = false;
    std::vector<BspActivatorLink> activators;
};

struct BspButtonInfo {
    int bspIndex = -1;
    std::string classname;
    std::string targetname;
    std::string target;
    std::string model;
    Vec3 position{};
    Vec3 mins{};
    Vec3 maxs{};
    BspActivationMethod method = BspActivationMethod::Use;
    float waitSec = 0.0f;
    float delaySec = 0.0f;
    std::vector<int> targetBspIndices;
};

struct BspCausalGraph {
    std::vector<BspDoorInfo> doors;
    std::vector<BspBreakableInfo> breakables;
    std::vector<BspVehicleInfo> vehicles;
    std::vector<BspTeleportInfo> teleports;
    std::vector<BspButtonInfo> buttons;
};

struct BspObjectiveInfo {
    int bspIndex = -1;
    std::string classname;
    std::string targetname;
    std::string label;
    Vec3 position{};
    float defendSeconds = 0.0f;
    bool isEscape = false;
    int order = 0;
};

struct BspMapData {
    std::string mapName;
    std::string bspPath;
    bool valid = false;
    int bspVersion = 0;
    double parseTimeMs = 0.0;
    std::vector<BspEntityInfo> entities;
    std::vector<BspObjectiveInfo> objectives;
    BspCausalGraph causal;
};

namespace bsp {

/// Parses a GoldSrc BSP v30 file's LUMP_ENTITIES + LUMP_MODELS into a graph.
BspMapData ParseFile(const std::string& bspPath, const std::string& mapName);

/// Parses raw entity lump text + optional model bounds (used for synthetic tests).
BspMapData ParseEntityText(const std::string& entityText,
                           const std::vector<BspModelBounds>& modelBounds,
                           const std::string& mapName);

/// Loads and caches the active map's BSP data (called on map start).
const BspMapData& LoadForCurrentMap(const std::string& cstrikeDir, const std::string& mapName);

/// Clears cached BSP data (called on map end / detach).
void Clear();

/// Returns the currently loaded map's parsed BSP graph.
const BspMapData& GetCurrent();

} // namespace bsp

// ============================================================================
// VM Host Lifecycle (implemented by `js_host.cpp`, called by `meta_entry.cpp`)
// ============================================================================

namespace vm {

struct VmStats {
    bool initialized = false;
    uint32_t reloadCount = 0;
    uint64_t eventsDispatched = 0;
    uint64_t exceptionsCaught = 0;
    uint64_t watchdogTrips = 0;
    double lastReloadMs = 0.0;
    double peakEventMs = 0.0;
    size_t activeTimers = 0;
    std::string scriptsDir;
    std::string lastError;
};

bool Init(const std::string& scriptsDir);
void Shutdown();

/// Atomically loads candidate JSContext; rolls back seamlessly on any error.
bool Reload(std::string* outError = nullptr);

/// Pumps frame-driven JS timers and 10Hz / 1Hz ticks (called from SV_Frame).
void PumpFrame(double gameTime);

/// Runs QuickJS cycle collector safely during round end / map transitions.
void RunIdleGC();

/// Returns current VM diagnostics for `reze_native_status`.
VmStats GetStats();

// --- Per-frame / per-event profiler (implemented by `js_host.cpp`,
// pumped from `MM_StartFrame` in `plugin.cpp`) ---

/// Marks the start of a new HLDS server frame; finalizes the previous frame's
/// wall/JS/laser telemetry into the rolling perf window.
void BeginFrame();

/// Records native StartFrame work attributable to this frame (`startFrameMs`
/// covers 10Hz/1Hz ticks + PumpFrame, `lasersMs` covers the laser engine).
void EndStartFrame(double startFrameMs, double lasersMs);

/// Clears all profiler state (frame window, per-event stats, `reze.perf` probes).
void ResetPerf();

/// Prints a human-readable summary plus chunked `REZE_PERF_*` JSON markers
/// to the server console (tag sanitized to `[a-zA-Z0-9_-]`, default "manual").
void DumpPerfReport(const char* tag = nullptr);

} // namespace vm

// ============================================================================
// Engine -> Script Event Dispatch (implemented by `js_host.cpp`,
// invoked by `reapi_bridge.cpp` / `meta_entry.cpp`)
// ============================================================================

namespace events {

// Lifecycle & Scheduler
void OnMapStart(const char* mapName);
void OnMapEnd();
void OnFrameTick10Hz(double gameTime);
void OnFrameTick1Hz(double gameTime);

// Round Rules
void OnRoundStartPre(bool completeReset);
void OnRoundStart(bool completeReset);
HookResult OnRoundEnd(WinStatus status, int scenarioEvent, float& ioDelay);
HookResult OnCheckWinConditions();

// Player Lifecycle
HookResult OnPlayerConnect(int playerId, const char* name, const char* ip);
void OnPlayerPutInServer(int playerId);
void OnPlayerDisconnect(int playerId, const char* reason);
void OnPlayerSpawn(int playerId);
void OnPlayerKilled(int victim, int attacker, int inflictor, int gibMode, bool headshot);
HookResult OnPlayerCanRespawn(int playerId, bool& outCanRespawn);

// Movement & Combat
HookResult OnPlayerResetMaxSpeed(int playerId, float& ioMaxSpeed);
HookResult OnPlayerTraceAttack(int victim, int attacker, float& ioDamage, Vec3& ioDir, int hitgroup, int damageBits);
HookResult OnPlayerTakeDamage(int victim, int inflictor, int attacker, float& ioDamage, int damageBits, int hitgroup);
HookResult OnPlayerTakeDamageImpulse(int victim, int attacker, float& ioKnockbackForce, float& ioVelModifier);
HookResult OnPlayerJumpPre(int playerId, Vec3& ioVelocity, int flags, int oldButtons);
void OnPlayerJumpPost(int playerId, const Vec3& velocity, int flags);

// Weapons & Grenades
HookResult OnWeaponDeploy(int playerId, int weaponEnt, int weaponId, std::string& ioViewModel, std::string& ioWeaponModel);
void OnWeaponReload(int playerId, int weaponEnt, int weaponId);
HookResult OnGrenadeThrow(int playerId, int grenadeEnt, GrenadeSlot slot, float& ioFuseTime);
HookResult OnGrenadeExplode(int ownerId, int grenadeEnt, GrenadeSlot slot, const Vec3& origin);

// Commands, Menus & Buy/Team Restrictions
HookResult OnClientCommand(int playerId, const char* cmd, const char* args);
HookResult OnShowVguiMenu(int playerId, int menuId);
HookResult OnChooseTeam(int playerId, int& ioSlot);
HookResult OnHasRestrictItem(int playerId, int itemId, int restType, bool& outRestricted);
HookResult OnCanHavePlayerItem(int playerId, int itemId, bool& outCanHave);
HookResult OnPlayerBlind(int playerId, float untilTime, float holdTime, float fadeTime, int alpha);
void OnMenuResponse(int playerId, int menuId, int itemIndex, const char* itemId);
void OnMenuClosed(int playerId, int menuId);
bool OnServerCommand(const char* cmd, const std::vector<std::string>& args);

// Map Entities & Triggers
HookResult OnEntityUse(int ent, int caller, int activator, int useType, float value);
HookResult OnEntityTouch(int ent, int other);
HookResult OnEntityBreakableDamage(int ent, int inflictor, int attacker, float& ioDamage, int damageBits);
void OnEntityBreakableKilled(int ent, int attacker);
HookResult OnBossDamage(int ent, int inflictor, int attacker, float& ioDamage, int damageBits);
void OnGameText(int ent, int activator, const char* targetname, const char* message, float holdTime);

// Swept Laser Engine
void OnLaserHit(int laserId, const char* tag, int playerId, const Vec3& hitPos, const Vec3& velocity, bool ducking);

} // namespace events

// ============================================================================
// Script -> Engine Primitives (implemented by `reapi_bridge.cpp`,
// invoked by `js_bindings.cpp` / `js_host.cpp`)
// ============================================================================

namespace engine {

// --- Server, Time, Cvars & Diagnostics ---
std::string GetMapName();
std::string GetCstrikeDir();
std::string GetNativeScriptsDir();
double GetGameTime();
double GetRealTime();
int GetMaxPlayers();
bool IsGameStarted();
bool IsFreezePeriod();
float GetRoundElapsed();
void GetApiVersions(int& rehldsMajor, int& rehldsMinor, int& regameMajor, int& regameMinor);

void ServerPrint(const char* msg);
void ServerCommand(const char* cmd);
// Direct engine level change (g_engfuncs.pfnChangeLevel) — pfnServerCommand
// rejects "map"/"changelevel" with "bad server command" when issued from a
// plugin, while the dedicated API is what the console `map` command uses.
void ChangeLevel(const char* map, const char* landmark = nullptr);
void LogInfo(const char* msg);
void LogError(const char* msg);

float GetCvarFloat(const char* name);
std::string GetCvarString(const char* name);
void SetCvarFloat(const char* name, float value);
void SetCvarString(const char* name, const char* value);
void RegisterServerCommand(const char* cmdName);

bool EndRound(WinStatus status, int scenarioEvent, float delay, const char* message = "", const char* sound = "");

// --- Player Queries & Mutators ---
bool IsPlayerValid(int id);
bool IsPlayerConnected(int id);
bool IsPlayerAlive(int id);
bool IsPlayerBot(int id);
bool IsPlayerHltv(int id);

std::string GetPlayerName(int id);
std::string GetPlayerAuthId(int id);
std::string GetPlayerIp(int id);
int GetPlayerUserId(int id);
std::string GetPlayerInfoKey(int id, const char* key);

CsTeam GetPlayerTeam(int id);
bool SetPlayerTeam(int id, CsTeam team, bool sendTeamInfo = true, bool checkWinConditions = false);
bool RespawnPlayer(int id);
bool IsPlayerJoined(int id);
bool ForceJoinPlayerTeam(int id, CsTeam team, bool respawnIfAllowed = false);
bool KillPlayer(int id, bool silent = true);

float GetPlayerHealth(int id);
void SetPlayerHealth(int id, float hp);
float GetPlayerMaxHealth(int id);
void SetPlayerMaxHealth(int id, float maxHp);

int GetPlayerArmor(int id, ArmorType* outType = nullptr);
void SetPlayerArmor(int id, int armor, ArmorType type);

float GetPlayerFrags(int id);
void SetPlayerFrags(int id, float frags);
int GetPlayerDeaths(int id);
void SetPlayerDeaths(int id, int deaths);

int GetPlayerAccount(int id);
void SetPlayerAccount(int id, int amount, bool trackChange = false);

Vec3 GetPlayerOrigin(int id);
void SetPlayerOrigin(int id, const Vec3& origin);
Vec3 GetPlayerVelocity(int id);
void SetPlayerVelocity(int id, const Vec3& velocity);
Vec3 GetPlayerViewAngles(int id);
void SetPlayerViewAngles(int id, const Vec3& angles);
Vec3 GetPlayerViewOfs(int id);

int GetPlayerFlags(int id);
void SetPlayerFlags(int id, int flags);
int GetPlayerMoveType(int id);
int GetPlayerButtons(int id);
int GetPlayerOldButtons(int id);

float GetPlayerMaxSpeed(int id);
void SetPlayerMaxSpeed(int id, float maxSpeed);
void ResetPlayerMaxSpeed(int id);
float GetPlayerGravity(int id);
void SetPlayerGravity(int id, float gravity);
float GetPlayerNextAttack(int id);
void SetPlayerNextAttack(int id, float time);
void SetPlayerFixangle(int id, int fixangle);
int GetPlayerFov(int id);
void SetPlayerFov(int id, int fov);

void SetPlayerRendering(int id, int renderFx, ColorRgb color, int renderMode, int renderAmt);
void SetPlayerNightVision(int id, bool hasNvg, bool enabled);
int GetPlayerActiveWeaponId(int id);
int GetPlayerActiveWeaponEnt(int id);
void ClientCommand(int id, const char* cmd);

void ExecuteRadiusDamage(const Vec3& origin, int inflictor, int attacker, float damage, float radius, int damageBits);
void ApplyPlayerKnockback(int victim, int attacker, const Vec3& deltaVel, float maxSpeed = 900.0f, float maxZ = 450.0f);

// --- Weapons, Grenades & Ammo ---
int GiveItem(int id, const char* classname, GiveType type = GiveType::Append);
bool RemoveAllItems(int id, bool removeSuit = false);
bool RemoveItemByName(int id, const char* classname);
bool RemoveItemsBySlot(int id, int slot, bool removeAmmo = true);
int DropItem(int id, const char* classname);
bool HasItemByName(int id, const char* classname);
int GetWeaponBpAmmo(int id, int weaponId);
void SetWeaponBpAmmo(int id, int weaponId, int amount);
int GetWeaponClip(int weaponEnt);
void SetWeaponClip(int weaponEnt, int clip);
int GetWeaponMaxBpAmmo(int weaponId);
int GetWeaponMaxClip(int weaponId); // WI_GUN_CLIP_SIZE
int GetWeaponIdByName(const char* classname);
void SetPlayerViewModel(int id, const char* vmodel);
void SetPlayerWeaponModel(int id, const char* pmodel);

// --- Models, Sounds & Precaching ---
int PrecacheModel(const char* path);
int PrecacheSound(const char* path);
bool SetPlayerModel(int id, const char* modelName, bool updateIndex = false);
bool ResetPlayerModel(int id, bool updateIndex = false);
bool EmitSound(int ent, int recipient, int channel, const char* sample, float vol = 1.0f, float attn = 0.8f, int flags = 0, int pitch = 100);
bool EmitSoundAt(const Vec3& origin, const char* sample, float vol = 1.0f, float attn = 0.8f, int flags = 0, int pitch = 100);
void SendAudio(int recipient, const char* sample, int pitch = 100);

// --- HUD, DHUD, Chat, Menus, BarTime2, Scenario, ScreenFade & TempEntities ---
void SendChat(int target, const char* text);
void SendCenterText(int target, const char* text);
void SendConsolePrint(int target, const char* text);
void SendHudMessage(int target, const HudParams& params, const char* text);
void SendDhudMessage(int target, const DhudParams& params, const char* text);
void SendBarTime2(int target, int durationSec, float startPercent = 0.0f);
void SendScenarioIcon(int target, bool active, const char* sprite, int alpha = 255, int flashRate = 0, int flashDelay = 0);
void SendStatusIcon(int target, int status, const char* sprite, int r = 255, int g = 255, int b = 255);
void SendMoney(int target, int amount, bool flash = false);
void SendScreenFade(int target, const ScreenFadeParams& params);
void SendStatusText(int target, int line, const char* text);
void SendDeathMessage(int killer, int victim, bool headshot, const char* weaponName);

// --- CS 1.6 Radar Protocol (unreliable UserMsgs; bots/HLTV skipped) ---
// CT clients render HostagePos/HostageK hostage markers, T clients render
// BombDrop/BombPickup bomb markers. `target` 0 = broadcast to all humans.
void SendRadarHostagePos(int target, int flag, int slotId, const Vec3& origin);
void SendRadarHostageKill(int target, int slotId);
void SendRadarBombDrop(int target, const Vec3& origin, bool planted = false);
void SendRadarBombPickup(int target);

// --- Lighting Styles & ScreenShake ---
void SetLightStyle(int style, const char* pattern);
void SetPlayerLightStyle(int playerId, int style, const char* pattern);
void ResetLightStyle();
void SendScreenShake(int target, const ScreenShakeParams& params);

int ShowPlayerMenu(int target, const MenuSpec& spec);
void ClosePlayerMenu(int target);
// Shows the CS 1.6 MOTD window to one human player: optional ServerName title
// plus a MOTD body chunked to <= 175 bytes per message (1536 bytes max total).
// Returns false for disconnected players, bots and HLTV.
bool ShowPlayerMotd(int target, const char* title, const char* content);

void SendBeamCylinder(const Vec3& origin, float radius, int spriteIndex, int startFrame, int frameRate,
                      int lifeTenths, int width, int noise, ColorRgb color, int brightness, int speed);
void SendBeamFollow(int ent, int spriteIndex, int lifeTenths, int width, ColorRgb color, int brightness);
void SendBeamPoints(const Vec3& start, const Vec3& end, int spriteIndex, int lifeTenths, int width,
                    int noise, ColorRgb color, int brightness, int speed);
// Per-player private TE_BEAMPOINTS: `target` 0 = broadcast, otherwise the
// beam is sent MSG_ONE_UNRELIABLE to that single player (bots/HLTV skipped).
void SendBeamPointsTo(int target, const Vec3& start, const Vec3& end, int spriteIndex,
                      int lifeTenths, int width, int noise, ColorRgb color, int brightness, int speed);
// TE_BEAMENTS between two entities: the beam tracks the entities every client
// frame, giving smooth 100+ FPS motion when the anchors move (MOVETYPE_NOCLIP).
void SendBeamEnts(int startEnt, int endEnt, int spriteIndex, int lifeTenths, int width,
                  int noise, ColorRgb color, int brightness, int speed);
void SendKillBeam(int ent);
// Glowing sprite endcap anchors (info_target + MOVETYPE_NOCLIP) for TE_BEAMENTS.
// `spriteModel` must have been precached via PrecacheModel on this map.
int CreateBeamAnchor(const Vec3& origin, const char* spriteModel, ColorRgb color, float scale, int renderAmt);
void UpdateBeamAnchor(int ent, const Vec3& origin, const Vec3& velocity, float scale, int renderAmt, ColorRgb color);
int CreateWorldSprite(const char* modelPath, const Vec3& origin, float scale, int renderMode, int renderAmt, ColorRgb color, float frame = 0.0f);
void UpdateWorldSprite(int ent, const Vec3& origin, float frame, float scale, int renderAmt, ColorRgb color, bool visible);
void SendDLight(const Vec3& origin, uint8_t radius, ColorRgb color, uint8_t lifeTenths, uint8_t decayRate);
void SendTempSprite(const Vec3& origin, int spriteIndex, uint8_t scaleTenths, uint8_t brightness);
void SendSparks(const Vec3& origin);

// --- Entities & Spatial / Unstuck ---
bool IsValidEntity(int ent);
std::string GetEntityClassname(int ent);
std::string GetEntityTargetname(int ent);
std::string GetEntityTarget(int ent);
std::string GetEntityMessage(int ent);
Vec3 GetEntityOrigin(int ent);
void SetEntityOrigin(int ent, const Vec3& origin);
Vec3 GetEntityVelocity(int ent);
void SetEntityVelocity(int ent, const Vec3& velocity);
Vec3 GetEntityMins(int ent);
Vec3 GetEntityMaxs(int ent);
void SetEntityBounds(int ent, const Vec3& mins, const Vec3& maxs);
float GetEntityHealth(int ent);
void SetEntityHealth(int ent, float hp);
float GetEntityMaxHealth(int ent);
void SetEntityMaxHealth(int ent, float maxHp);
int GetEntityOwner(int ent);
void SetEntityOwner(int ent, int owner);
int GetEntitySolid(int ent);
void SetEntitySolid(int ent, int solid);
int GetEntityMoveType(int ent);
void SetEntityMoveType(int ent, int movetype);
int GetEntityIntUser(int ent, int slot); // slot: 1..4 -> iuser1..4
void SetEntityIntUser(int ent, int slot, int value);
void SetEntityNextThink(int ent, float gameTime);
void SetEntityRendering(int ent, int renderFx, ColorRgb color, int renderMode, int renderAmt);
float GetEntityDmgtime(int ent);
void SetEntityDmgtime(int ent, float time);
std::string GetEntityModel(int ent);
Vec3 GetEntityAbsMin(int ent);
Vec3 GetEntityAbsMax(int ent);
int GetEntitySpawnFlags(int ent);
int GetEntityEffects(int ent);
int GetEntityToggleState(int ent);
float GetEntityNextThink(int ent);
float GetEntityLTime(int ent);
int GetEntityTakeDamage(int ent);

int CreateEntity(const char* classname);
int CreateTriggerBox(const Vec3& mins, const Vec3& maxs, const char* targetname);
void RemoveEntity(int ent);
int CreateSolidBox(const Vec3& mins, const Vec3& maxs, const char* modelPath, const char* targetname);
bool UseEntity(int ent, int activator = 0);
int FireTargets(const char* targetname, int activator = 0);

// --- Entity Angles / Animation & Shootable Boss Entities ---
Vec3 GetEntityAngles(int ent);
void SetEntityAngles(int ent, const Vec3& angles);
void SetEntityAnim(int ent, int sequence, float framerate = 1.0f, bool forceRestart = false);
int CreateBossEntity(const Vec3& origin, const char* modelPath, const Vec3& mins, const Vec3& maxs,
                     int sequence, float framerate, float scale, ColorRgb color, int renderFx, int renderAmt);
void DestroyBossEntity(int ent);
bool IsBossEntity(int ent);
std::vector<int> FindEntitiesByClass(const char* classname);
std::vector<int> FindEntitiesInSphere(const Vec3& origin, float radius);

bool IsHullVacant(const Vec3& origin, bool ducked, int ignoreEnt = 0);
bool TryUnstuckPlayer(int playerId);

struct TraceLineResult {
    Vec3 endPos{};
    Vec3 planeNormal{};
    float fraction = 1.0f;
    int hitEnt = -1;
    bool allSolid = false;
    bool startSolid = false;
};

TraceLineResult TraceLine(const Vec3& start, const Vec3& end, int ignoreEnt = 0, bool ignoreMonsters = false);
TraceLineResult TraceHull(const Vec3& start, const Vec3& end, int hullType = 1, int ignoreEnt = 0, bool ignoreMonsters = false);

// --- Native C++ O(1) Hot-Path Subsystems ---

/// O(1) ReHLDS SV_AllowPhysent Semiclip
void SetSemiclipMode(SemiclipMode mode);
SemiclipMode GetSemiclipMode();
void SetSemiclipTeam(int playerId, int logicalTeam); // 0=none, 1=human, 2=zombie

/// O(1) Metamod pfnAddToFullPack Network `/hide` (bit i = hide player slot i)
void SetPlayerHideMode(int playerId, HideMode mode, float radius = 0.0f);
HideMode GetPlayerHideMode(int playerId, float* outRadius = nullptr);
void SetPlayerHideMask(int hostId, uint32_t mask);
uint32_t GetPlayerHideMask(int hostId);
void RefreshHideMasks();

/// Native C++ Movement / Physics Policies
void SetFastBhopEnabled(bool enabled, float maxSpeed = 450.0f);
bool IsFastBhopEnabled();
float GetBhopMaxSpeed();
void SetNoJumpSlowdown(bool enabled);
bool IsNoJumpSlowdown();
void SetDoubleJumpPolicy(bool enabled, float boostZ = 275.0f, uint32_t allowedPlayerMask = 0xFFFFFFFFu, int maxAirJumps = 1);
int GetPlayerAirJumpsUsed(int id);

// --- Fake Clients & Native Bot Engine Primitives ---
int CreateFakeClient(const char* name, CsTeam team, bool respawnIfAllowed = false);
bool KickClient(int id, const char* reason = "Removed");
void RunPlayerMove(int id, const Vec3& viewAngles, float forwardMove, float sideMove, float upMove,
                   uint16_t buttons, uint8_t impulse, uint8_t msec);
bool SelectPlayerItem(int id, const char* classname);
std::string GetPlayerSlotWeaponName(int id, int slot); // 1=primary, 2=secondary, 3=knife, 4=grenade
int GetPlayerWaterLevel(int id);
int GetPlayerGroundEntity(int id);
int GetPointContents(const Vec3& point);

} // namespace engine

// ============================================================================
// 60 Hz Swept Laser Engine (implemented by `laser_engine.cpp`,
// pumped every server frame from `plugin.cpp` MM_StartFrame)
// ============================================================================

namespace lasers {

int Spawn(const LaserBeamSpec& spec);
bool Remove(int laserId);
void ClearAll();
int Count();
std::vector<LaserBeamInfo> List();
void Tick(double gameTime);
void OnPlayerDisconnect(int playerId);

} // namespace lasers

// ============================================================================
// 3D World-Space Boss UI Pool (implemented by `world_ui.cpp`,
// pumped every server frame from `plugin_callbacks.cpp` MM_StartFrame)
// ============================================================================

namespace world_ui {

struct WorldUiStats {
    int activeBars = 0;
    int activePopups = 0;
    bool hpSpriteReady = false;
    bool dmgSpriteReady = false;
};

bool Precache();
bool SetBossBar(int bossEntId, const Vec3& origin, float ratio, float zOffset = 110.0f, float scale = 0.45f);
void RemoveBossBar(int bossEntId);
void RecordBossDamage(int bossEntId, const Vec3& origin, float damage, bool critical = false);
void SetPlayerEnabled(int playerId, bool enabled);
bool IsPlayerEnabled(int playerId);
void OnPlayerDisconnect(int playerId);
void Tick(double gameTime);
void ClearAll();
bool ShouldHideForHost(int entIdx, int hostId);
bool GetDigitBillboardOffset(int entIdx, float& outRightOffset);
WorldUiStats GetStats();

} // namespace world_ui

// ============================================================================
// 60 Hz Native Boss Motor (implemented by `boss_motor.cpp`,
// pumped every server frame from `plugin.cpp` MM_StartFrame)
// ============================================================================

namespace boss_motor {

struct BossArenaWall {
    float ax = 0.0f;
    float ay = 0.0f;
    float bx = 0.0f;
    float by = 0.0f;
    float minZ = -8192.0f;
    float maxZ = 8192.0f;
    float halfThickness = 14.0f;
};

struct BossMotorConfig {
    float bodyRadius = 36.0f;
    float minsZ = 0.0f;
    float maxsZ = 96.0f;
    float hoverZ = 0.0f;
    float hoverBobAmp = 0.0f;
    float hoverBobFreq = 2.0f;
    float initialFloorZ = 0.0f;
    float stepHeight = 26.0f;
    float maxSafeDrop = 96.0f;
    float accel = 720.0f;
    float decel = 900.0f;
    float turnRateDeg = 260.0f;
    float nominalWalkSpeed = 135.0f;
    float nominalRunSpeed = 230.0f;
    int seqIdle = 0;
    int seqWalk = 1;
    int seqRun = 2;
    bool separationEnabled = true;
    std::vector<BossArenaWall> walls;
};

enum class MoveMode : int {
    Idle = 0,
    Move = 1,
    Hold = 2,
    Dash = 3,
};

struct BossMotorCommand {
    MoveMode mode = MoveMode::Idle;
    Vec3 goal{};
    Vec3 facePos{};
    bool hasFacePos = false;
    Vec3 dashDir{};
    float desiredSpeed = 175.0f;
    float maxTurnRateDeg = 260.0f;
    Vec3 leashCenter{};
    float leashRadius = 0.0f; // disabled unless a leashCenter is explicitly provided
    bool animLocked = false;
    bool allowDrop = false;
    bool preferRun = false;
};

struct BossMotorState {
    bool active = false;
    Vec3 origin{};
    Vec3 velocity{};
    float speed2D = 0.0f;
    float yaw = 0.0f;
    float floorZ = 0.0f;
    bool onGround = true;
    bool wallBlocked = false;
    bool wallHit = false;
    Vec3 wallNormal{};
    float stuckTime = 0.0f;
};

bool Register(int entId, const BossMotorConfig& config);
void Unregister(int entId);
void ClearAll();
bool SetCommand(int entId, const BossMotorCommand& cmd);
bool GetState(int entId, BossMotorState& outState);
void ApplySpawnSeparation(int entId, float radius, float pushSpeed);
void Tick(double gameTime);

} // namespace boss_motor

// ============================================================================
// 60 Hz Native Bot Engine (implemented by `bot_engine.cpp`,
// pumped every server frame from `plugin.cpp` MM_StartFrame)
// ============================================================================

namespace bot_telemetry {

struct Config {
    bool enabled = true;
    bool influenceNav = true;
    int maxNodes = 2500;
    int maxEdges = 8000;
    float sessionDecay = 0.985f;
};

enum class Outcome { Defend, Grenade, Denial, Hazard };

struct TacticalHint {
    bool valid = false;
    Vec3 position{};
    Vec3 aim{};
    float defendWeight = 0.0f;
    float grenadeWeight = 0.0f;
    float denialWeight = 0.0f;
    float griefPenalty = 0.0f;
};

struct Stats {
    bool enabled = false;
    bool loaded = false;
    int nodes = 0;
    int edges = 0;
    int pending = 0;
    uint64_t accepted = 0;
    uint64_t rejected = 0;
    uint64_t capacityDrops = 0;
    uint64_t saved = 0;
    std::string lastError;
};

bool Configure(const Config& config);
void OnMapStart();
void OnMapEnd();
void Shutdown();
void SetContext(int stage, bool active);
void BeginRound();
bool SetPlayerTrust(int playerId, float weight, bool rehabilitate = false);
void InvalidatePlayer(int playerId);
void ForgetPlayer(int playerId);
// Called after movement, never from a worker. Eligibility is checked natively.
void Capture(int playerId, double gameTime);
void RecordOutcome(int playerId, Outcome kind, const Vec3& position, const Vec3& aim, bool success);
TacticalHint GetTacticalHint(const Vec3& origin, int stage, bool isZombie);
void Pump(double gameTime);
void ResetMapGraph();
Stats GetStats();

} // namespace bot_telemetry

namespace bots {

enum class BotMoveMode : int {
    Idle = 0,
    RunTo = 1,
    BackpedalShoot = 2,
    Hold = 3,
    ClimbLadder = 4,
    Swim = 5,
    CrouchVent = 6,
    RideEntity = 7,
};

enum class BotWeaponPref : int {
    Auto = 0,
    Primary = 1,
    Secondary = 2,
    Knife = 3,
    Grenade = 4,
};

struct BotProfileConfig {
    float maxTurnRateDeg = 320.0f;
    float aimSmoothness = 12.0f;
    float aimNoiseDeg = 1.4f;
    float reactionSec = 0.20f;
    float burstDurationSec = 0.55f;
    float burstPauseSec = 0.14f;
    bool allowDoubleJump = true;
    bool allowCrouchOnKb = true;
    bool allowKnifeSprint = true;
};

struct BotCommand {
    BotMoveMode mode = BotMoveMode::Idle;
    Vec3 moveGoal{};
    bool hasMoveGoal = false;
    Vec3 aimTarget{};
    bool hasAimTarget = false;
    int targetEnt = 0;
    int rideEnt = 0;
    bool fire = false;
    bool altFire = false;
    bool crouch = false;
    bool jump = false;
    bool doubleJump = false;
    bool use = false;
    bool reload = false;
    bool narrowTraversal = false;
    bool sprintKnifeAllowed = true;
    bool crouchOnKnockback = false;
    BotWeaponPref weaponPref = BotWeaponPref::Auto;
    std::string grenadeClass;
};

struct BotState {
    bool managed = false;
    bool alive = false;
    BotMoveMode activeMode = BotMoveMode::Idle;
    Vec3 origin{};
    Vec3 velocity{};
    Vec3 viewAngles{};
    float speed2D = 0.0f;
    float stuckTime = 0.0f;
    int activeWeaponId = 0;
    int groundEntity = 0;
    bool onGround = false;
    bool onLadder = false;
    bool inWater = false;
    bool crouching = false;
    bool firing = false;
    bool commandExpired = true;
    bool targetVisible = false;
    bool aimingOnTarget = false;
    float aimErrorDeg = 180.0f;
};

int Create(const std::string& name, CsTeam team, const BotProfileConfig& profile, bool respawnIfAllowed = false);
bool Kick(int playerId, const char* reason = "Removed");
void KickAll(const char* reason = "Cleanup");
bool IsManaged(int playerId);
std::vector<int> ListManaged();
int CountManaged();
bool SetProfile(int playerId, const BotProfileConfig& profile);
bool SetCommand(int playerId, const BotCommand& cmd);
bool GetState(int playerId, BotState& outState);
void OnPlayerDisconnect(int playerId);
void OnPlayerSpawn(int playerId);
void OnMapEnd();
void Tick(double gameTime);

} // namespace bots

// ============================================================================
// Live World State Tracker (implemented by `bot_world.cpp`,
// polled at 10 Hz from `plugin.cpp` MM_StartFrame)
// ============================================================================

namespace bot_world {

struct WorldDoor {
    int bspIndex = -1;
    int entId = 0;
    std::string classname;
    std::string targetname;
    std::string model;
    Vec3 initialCenter{};
    Vec3 center{};
    Vec3 absMin{};
    Vec3 absMax{};
    Vec3 velocity{};
    int solid = 0;
    int toggleState = -1;
    bool startOpen = false;
    bool toggleable = false;
    bool useOnly = false;
    bool passable = false;
    bool isOpen = false;
    bool isBlocking = false;
    bool isMoving = false;
    std::vector<BspActivatorLink> activators;
};

struct WorldBreakable {
    int bspIndex = -1;
    int entId = 0;
    std::string targetname;
    std::string model;
    Vec3 center{};
    Vec3 absMin{};
    Vec3 absMax{};
    float health = 0.0f;
    float maxHealth = 0.0f;
    int solid = 0;
    bool triggerOnly = false;
    BspBreakableKind kind = BspBreakableKind::Obstacle;
    bool isBroken = false;
    bool isBlocking = false;
    std::vector<BspActivatorLink> activators;
};

struct WorldVehicle {
    int bspIndex = -1;
    int entId = 0;
    std::string classname;
    std::string targetname;
    std::string model;
    Vec3 boardingOrigin{};
    Vec3 finalDestination{};
    Vec3 liveOrigin{};
    Vec3 velocity{};
    Vec3 absMin{};
    Vec3 absMax{};
    Vec3 safeDeckMins{};
    Vec3 safeDeckMaxs{};
    Vec3 safeDeckWorldMin{};
    Vec3 safeDeckWorldMax{};
    Vec3 boardPoint{};
    float speed = 0.0f;
    float totalTravelDist = 0.0f;
    bool isEscapeVehicle = false;
    bool valid = false;
    bool isMoving = false;
    bool hasDeparted = false;
    bool atStop = false;
    bool reachedDestination = false;
    int nearestWaypointIdx = 0;
    std::vector<BspVehicleWaypoint> waypoints;
    std::vector<BspActivatorLink> activators;
};

struct WorldTeleport {
    int triggerBspIndex = -1;
    int entId = 0;
    std::string targetname;
    std::string destName;
    Vec3 triggerOrigin{};
    Vec3 absMin{};
    Vec3 absMax{};
    Vec3 destOrigin{};
    Vec3 destAngles{};
    bool hasDestination = false;
    bool isActive = false;
    std::vector<BspActivatorLink> activators;
};

struct WorldButton {
    int bspIndex = -1;
    int entId = 0;
    std::string classname;
    std::string targetname;
    std::string target;
    Vec3 position{};
    Vec3 absMin{};
    Vec3 absMax{};
    BspActivationMethod method = BspActivationMethod::Use;
    float waitSec = 0.0f;
    float delaySec = 0.0f;
    bool onCooldown = false;
    bool isUsable = false;
    std::vector<int> targetBspIndices;
};

struct WorldSnapshot {
    std::string mapName;
    double pollTime = 0.0;
    bool valid = false;
    std::vector<WorldDoor> doors;
    std::vector<WorldBreakable> breakables;
    std::vector<WorldVehicle> vehicles;
    std::vector<WorldTeleport> teleports;
    std::vector<WorldButton> buttons;
};

void OnMapStart();
void OnRoundStart();
void OnMapEnd();
void OnBreakableKilled(int entId);
void Poll(double gameTime);
const WorldSnapshot& GetSnapshot();
WorldSnapshot BuildInitialFromBsp(const BspMapData& bspData);

} // namespace bot_world

// ============================================================================
// Stage-Keyed Tactical Nav-Graph & GOAP-Lite Precondition Solver
// (implemented by `bot_nav.cpp`)
// ============================================================================

namespace bot_nav {

enum class NavActionKind : int {
    MoveTo = 0,
    Break = 1,
    Press = 2,
    Board = 3,
    Ride = 4,
    Teleport = 5,
    WaitOpen = 6,
};

enum class NavEdgeKind : int {
    Walk = 0,
    Jump = 1,
    DoubleJump = 2,
    Crouch = 3,
    Ladder = 4,
    Swim = 5,
    Door = 6,
    Breakable = 7,
    Vehicle = 8,
    Teleport = 9,
};

struct NavQueryOptions {
    int stage = 0;
    bool isZombie = false;
    bool preferFlank = false;
    bool preferWaterEdges = false;
    bool allowTeleports = true;
    bool allowVehicles = true;
    bool allowDoubleJump = true;
    float botDps = 160.0f;
    int maxSubGoalDepth = 3;
    int currentGroundEnt = 0;
};

struct NavSubGoal {
    NavActionKind action = NavActionKind::MoveTo;
    int entId = 0;
    int bspIndex = -1;
    Vec3 position{};
    BspActivationMethod activationMethod = BspActivationMethod::Use;
    float estimatedCost = 0.0f;
    std::string label;
};

struct NavPlanResult {
    bool valid = false;
    bool partial = false;
    float totalCost = 0.0f;
    std::vector<Vec3> waypoints;
    // Incoming movement for each waypoint (the first is the approach from the query origin).
    std::vector<NavEdgeKind> waypointKinds;
    std::vector<bool> waypointNarrow;
    std::vector<NavSubGoal> subGoals;
};

struct LearnedRoute {
    Vec3 from{}, to{};
    int stage = 0;
    bool isZombie = false;
    NavEdgeKind kind = NavEdgeKind::Walk;
    float weight = 0.0f;
    float hazard = 0.0f;
    int rounds = 0;
};

// Main-thread, map-local replacement; at most 8000 anonymous evidence records.
void SetLearnedRoutes(const std::vector<LearnedRoute>& routes);

struct NavProgressionTarget {
    std::string kind; // "button" | "breakable" | "vehicle" | "objective"
    int bspIndex = -1;
    int entId = 0;
    Vec3 position{};
    float walkDistFromSpawn = 0.0f;
    bool isEscape = false;
    std::string label;
};

struct NavGraphStats {
    std::string mapName;
    int nodeCount = 0;
    int edgeCount = 0;
    int gridNodes = 0;
    int spawnReachableNodes = 0;
    Vec3 reachMin{};
    Vec3 reachMax{};
    int doorEdges = 0;
    int breakableEdges = 0;
    int vehicleEdges = 0;
    int teleportEdges = 0;
    int ladderEdges = 0;
};

void BuildFromMap();
void Clear();
NavPlanResult PlanPath(const Vec3& from, const Vec3& to, const NavQueryOptions& opts = {});
NavGraphStats GetStats();
std::vector<NavProgressionTarget> GetProgressionTargets();
Vec3 PickRoamTarget(const Vec3& from);
NavPlanResult PlanSyntheticPath(const BspMapData& bspData,
                                const bot_world::WorldSnapshot& world,
                                const Vec3& from,
                                const Vec3& to,
                                const NavQueryOptions& opts = {});

} // namespace bot_nav
} // namespace reze

// ============================================================================
// Internal Bridge (implemented by `reapi_bridge.cpp` / `plugin.cpp`)
// ============================================================================

// HLSDK edict forward declaration at GLOBAL scope (both SDKs typedef
// `struct edict_s edict_t` at global scope; repeating the same typedef is
// legal C++). This header stays SDK-header-free.
struct edict_s;
typedef struct edict_s edict_t;

namespace reze {
namespace internal {

// --- CBaseEntity::Use vtable hook ---
// ReGameDLL's DispatchUse / CBasePlayer::PlayerUse / FireTargets call
// CBaseEntity::Use(...) through the entity's C++ vtable, bypassing
// DLL_FUNCTIONS::pfnUse (MM_Use). Patching the vtable slot makes the JS
// `entity_use` event fire on every use path (player +USE, FireTargets,
// UseEntity) exactly once.
void InstallEntityUseHooks();
void UninstallEntityUseHooks();
bool IsUseVtableHooked(edict_t* ent);

} // namespace internal
} // namespace reze

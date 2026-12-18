#include "bridge/plugin_internal.h"

#include <cstdlib>
#include <cmath>
#include <cstdio>
#include <cstring>
#include <vector>

// Globals expected by train_unblock.cpp via bridge/plugin_internal.h
enginefuncs_t g_engfuncs{};
globalvars_t g_MockGlobals{};
globalvars_t* gpGlobals = &g_MockGlobals;
meta_globals_t* gpMetaGlobals = nullptr;
gamedll_funcs_t* gpGamedllFuncs = nullptr;
mutil_funcs_t* gpMetaUtilFuncs = nullptr;
plugin_info_t Plugin_info{};

namespace {

#define REZE_CHECK(expr)                                                     \
    do {                                                                     \
        if (!(expr)) {                                                       \
            std::fprintf(stderr, "REZE_CHECK failed: %s (%s:%d)\n",          \
                         #expr, __FILE__, __LINE__);                         \
            std::abort();                                                    \
        }                                                                    \
    } while (0)

constexpr int kMaxTestEdicts = 64;
edict_t g_Edicts[kMaxTestEdicts]{};
char g_StringPool[4096]{};
int g_StrTrackTrain = 0;
int g_StrFuncTrain = 0;

struct WallObstacle {
    float minX, maxX, minY, maxY, minZ, maxZ;
};

std::vector<WallObstacle> g_SolidObstacles;
edict_t* g_DeckTrain = nullptr;
bool g_DeckExists = false;
float g_DeckFloorZ = -56.0f;
bool g_SemiclipAllTeammates = true;
int g_PlayerLogicalTeam[33]{};
int g_TryUnstuckCalls = 0;
int g_LastTryUnstuckId = 0;
int g_SetOriginCalls = 0;

int RegisterString(const char* s, int offset) {
    std::strcpy(g_StringPool + offset, s);
    return offset;
}

int MockIndexOfEdict(const edict_t* pent) {
    if (!pent) return 0;
    const std::ptrdiff_t idx = pent - g_Edicts;
    if (idx < 0 || idx >= kMaxTestEdicts) return 0;
    return static_cast<int>(idx);
}

edict_t* MockPEntityOfEntIndex(int iEntIndex) {
    if (iEntIndex < 0 || iEntIndex >= kMaxTestEdicts) return nullptr;
    return &g_Edicts[iEntIndex];
}

void MockAlertMessage(ALERT_TYPE, const char*, ...) {}

bool PointBoxHitsSolid(float x, float y, float z, float hx, float hy, float hz) {
    for (const auto& w : g_SolidObstacles) {
        if (x + hx > w.minX && x - hx < w.maxX &&
            y + hy > w.minY && y - hy < w.maxY &&
            z + hz > w.minZ && z - hz < w.maxZ) {
            return true;
        }
    }
    return false;
}

void MockTraceHull(const float* v1, const float* v2, int fNoMonsters, int hullNumber,
                   edict_t* pentToSkip, TraceResult* ptr) {
    *ptr = {};
    const float halfZ = (hullNumber == 3) ? 18.0f : 36.0f;
    const bool samePoint =
        std::fabs(v1[0] - v2[0]) < 0.01f &&
        std::fabs(v1[1] - v2[1]) < 0.01f &&
        std::fabs(v1[2] - v2[2]) < 0.01f;

    if (samePoint) {
        bool hit = PointBoxHitsSolid(v1[0], v1[1], v1[2], 16.0f, 16.0f, halfZ);
        if (!hit && fNoMonsters == 0) {
            const int skipIdx = MockIndexOfEdict(pentToSkip);
            for (int k = 1; k <= gpGlobals->maxClients; ++k) {
                if (k == skipIdx) continue;
                const edict_t* pl = &g_Edicts[k];
                if (pl->free || pl->v.deadflag != DEAD_NO || pl->v.health <= 0.0f) continue;
                if (v1[0] + 16.0f > pl->v.absmin.x && v1[0] - 16.0f < pl->v.absmax.x &&
                    v1[1] + 16.0f > pl->v.absmin.y && v1[1] - 16.0f < pl->v.absmax.y &&
                    v1[2] + halfZ > pl->v.absmin.z && v1[2] - halfZ < pl->v.absmax.z) {
                    hit = true;
                    break;
                }
            }
        }
        ptr->fStartSolid = hit ? 1 : 0;
        ptr->fAllSolid = hit ? 1 : 0;
        ptr->fInOpen = hit ? 0 : 1;
        ptr->flFraction = hit ? 0.0f : 1.0f;
        return;
    }

    // Downward floor check against g_DeckTrain
    ptr->flFraction = 1.0f;
    ptr->fInOpen = 1;
    if (g_DeckExists && g_DeckTrain && v2[2] < v1[2]) {
        const float feetStart = v1[2] - halfZ;
        const float feetEnd = v2[2] - halfZ;
        const bool withinTrainXY =
            v1[0] + 16.0f > g_DeckTrain->v.absmin.x && v1[0] - 16.0f < g_DeckTrain->v.absmax.x &&
            v1[1] + 16.0f > g_DeckTrain->v.absmin.y && v1[1] - 16.0f < g_DeckTrain->v.absmax.y;
        if (withinTrainXY && feetStart >= g_DeckFloorZ - 1.0f && feetEnd <= g_DeckFloorZ) {
            const float span = v1[2] - v2[2];
            const float frac = (span > 0.001f) ? std::max(0.0f, (feetStart - g_DeckFloorZ) / span) : 0.0f;
            ptr->flFraction = std::min(1.0f, frac);
            ptr->pHit = g_DeckTrain;
        }
    }
}

void MockTraceLine(const float* v1, const float* v2, int, edict_t*, TraceResult* ptr) {
    *ptr = {};
    ptr->flFraction = 1.0f;
    ptr->fInOpen = 1;
    if (g_DeckExists && g_DeckTrain && v2[2] < v1[2]) {
        const bool withinXY =
            v1[0] >= g_DeckTrain->v.absmin.x && v1[0] <= g_DeckTrain->v.absmax.x &&
            v1[1] >= g_DeckTrain->v.absmin.y && v1[1] <= g_DeckTrain->v.absmax.y;
        if (withinXY && v1[2] >= g_DeckFloorZ && v2[2] <= g_DeckFloorZ) {
            const float span = v1[2] - v2[2];
            ptr->flFraction = (span > 0.001f) ? (v1[2] - g_DeckFloorZ) / span : 0.0f;
            ptr->pHit = g_DeckTrain;
        }
    }
}

void MockSetOrigin(edict_t* e, const float* rgflOrigin) {
    ++g_SetOriginCalls;
    e->v.origin.x = rgflOrigin[0];
    e->v.origin.y = rgflOrigin[1];
    e->v.origin.z = rgflOrigin[2];
    const float halfZ = (e->v.flags & FL_DUCKING) ? 18.0f : 36.0f;
    e->v.absmin = Vector(rgflOrigin[0] - 16.0f, rgflOrigin[1] - 16.0f, rgflOrigin[2] - halfZ);
    e->v.absmax = Vector(rgflOrigin[0] + 16.0f, rgflOrigin[1] + 16.0f, rgflOrigin[2] + halfZ);
}

void ResetWorld() {
    for (auto& e : g_Edicts) {
        e = {};
    }
    for (int i = 0; i < kMaxTestEdicts; ++i) {
        g_Edicts[i].free = 0;
    }
    g_SolidObstacles.clear();
    g_DeckTrain = &g_Edicts[20];
    g_DeckExists = true;
    g_DeckFloorZ = -56.0f;
    g_SemiclipAllTeammates = true;
    std::memset(g_PlayerLogicalTeam, 0, sizeof(g_PlayerLogicalTeam));
    g_TryUnstuckCalls = 0;
    g_LastTryUnstuckId = 0;
    g_SetOriginCalls = 0;
    g_MockGlobals.time = 10.0f;
    g_MockGlobals.maxClients = 8;
    reze::plugin_bridge::ResetTrainUnblockState();
}

void InitPlayer(int idx, float x, float y, float z, int team, edict_t* groundTrain) {
    edict_t* p = &g_Edicts[idx];
    p->free = 0;
    p->v.deadflag = DEAD_NO;
    p->v.health = 100.0f;
    p->v.solid = SOLID_SLIDEBOX;
    p->v.origin = Vector(x, y, z);
    p->v.absmin = Vector(x - 16.0f, y - 16.0f, z - 36.0f);
    p->v.absmax = Vector(x + 16.0f, y + 16.0f, z + 36.0f);
    p->v.flags = groundTrain ? FL_ONGROUND : 0;
    p->v.groundentity = groundTrain;
    g_PlayerLogicalTeam[idx] = team;
}

void InitHeliTrain(float x, float y, float z) {
    edict_t* t = g_DeckTrain;
    t->free = 0;
    t->v.classname = g_StrTrackTrain;
    t->v.dmg = 0.0f;
    t->v.origin = Vector(x, y, z);
    t->v.absmin = Vector(x - 200.0f, y - 80.0f, z - 104.0f);
    t->v.absmax = Vector(x + 200.0f, y + 80.0f, z + 104.0f);
    g_DeckFloorZ = z - 56.0f;
}

void TestOnTrainHorizontalNudgePreservesOnGround() {
    ResetWorld();
    InitHeliTrain(0.0f, 0.0f, 0.0f);
    // Wall along y = -60..-80 (bot at y = -58 is clipping the -Y wall and needs +Y inward nudge)
    g_SolidObstacles.push_back({-200.0f, 200.0f, -80.0f, -44.0f, -104.0f, 104.0f});
    InitPlayer(1, 0.0f, -58.0f, -20.0f, 1, g_DeckTrain);
    // Outward velocity pushing into wall (-Y)
    g_Edicts[1].v.velocity = Vector(10.0f, -120.0f, 0.0f);

    // First contact at t=10.00 -> damps outward velocity immediately without clearing FL_ONGROUND
    REZE_CHECK(reze::plugin_bridge::HandleTrainBlocked(g_DeckTrain, &g_Edicts[1]));
    reze::plugin_bridge::FlushPendingTrainUnblocks();
    REZE_CHECK((g_Edicts[1].v.flags & FL_ONGROUND) != 0);
    REZE_CHECK(g_Edicts[1].v.groundentity == g_DeckTrain);
    REZE_CHECK(g_Edicts[1].v.velocity.y >= -0.01f);

    // Sustained block at t=10.05 -> nudges horizontally inward (+Y) with dz=0 and keeps FL_ONGROUND
    g_MockGlobals.time = 10.05f;
    REZE_CHECK(reze::plugin_bridge::HandleTrainBlocked(g_DeckTrain, &g_Edicts[1]));
    // Same-frame second pfnBlocked must not clobber the pending relocation
    REZE_CHECK(reze::plugin_bridge::HandleTrainBlocked(g_DeckTrain, &g_Edicts[1]));
    reze::plugin_bridge::FlushPendingTrainUnblocks();

    REZE_CHECK(g_SetOriginCalls == 1);
    REZE_CHECK(g_Edicts[1].v.origin.y > -58.0f);
    REZE_CHECK(std::fabs(g_Edicts[1].v.origin.z - (-20.0f)) < 0.01f);
    REZE_CHECK((g_Edicts[1].v.flags & FL_ONGROUND) != 0);
    REZE_CHECK(g_Edicts[1].v.groundentity == g_DeckTrain);
    REZE_CHECK(g_TryUnstuckCalls == 0);
}

void TestSemiclippedTeammatesDoNotBlockCabinNudge() {
    ResetWorld();
    InitHeliTrain(0.0f, 0.0f, 0.0f);
    // Teammates 2 and 3 stand right along the inward path (semiclip active!)
    InitPlayer(1, -120.0f, 0.0f, -20.0f, 1, g_DeckTrain);
    InitPlayer(2, -108.0f, 0.0f, -20.0f, 1, g_DeckTrain);
    InitPlayer(3, -100.0f, 0.0f, -20.0f, 1, g_DeckTrain);
    // Wall behind player 1 at x < -120
    g_SolidObstacles.push_back({-200.0f, -120.0f, -80.0f, 80.0f, -104.0f, 104.0f});

    g_MockGlobals.time = 10.00f;
    REZE_CHECK(reze::plugin_bridge::HandleTrainBlocked(g_DeckTrain, &g_Edicts[1]));
    g_MockGlobals.time = 10.05f;
    REZE_CHECK(reze::plugin_bridge::HandleTrainBlocked(g_DeckTrain, &g_Edicts[1]));
    reze::plugin_bridge::FlushPendingTrainUnblocks();

    REZE_CHECK(g_SetOriginCalls == 1);
    REZE_CHECK(g_Edicts[1].v.origin.x > -120.0f);
    REZE_CHECK((g_Edicts[1].v.flags & FL_ONGROUND) != 0);
    REZE_CHECK(g_Edicts[1].v.groundentity == g_DeckTrain);
}

void TestNonSemiclippedEnemyBlocksFirstSpotAndPicksAlternate() {
    ResetWorld();
    InitHeliTrain(0.0f, 0.0f, 0.0f);
    InitPlayer(1, -120.0f, 0.0f, -20.0f, 1, g_DeckTrain);
    // Enemy zombie (team 2) blocks direct +X inward 12u spot (-108, 0)
    InitPlayer(2, -104.0f, 0.0f, -20.0f, 2, g_DeckTrain);

    g_MockGlobals.time = 10.00f;
    REZE_CHECK(reze::plugin_bridge::HandleTrainBlocked(g_DeckTrain, &g_Edicts[1]));
    g_MockGlobals.time = 10.05f;
    REZE_CHECK(reze::plugin_bridge::HandleTrainBlocked(g_DeckTrain, &g_Edicts[1]));
    reze::plugin_bridge::FlushPendingTrainUnblocks();

    REZE_CHECK(g_SetOriginCalls == 1);
    // Must not overlap zombie at (-104, 0)
    const bool overlapsZombie =
        std::fabs(g_Edicts[1].v.origin.x - (-104.0f)) < 32.0f &&
        std::fabs(g_Edicts[1].v.origin.y - 0.0f) < 32.0f;
    REZE_CHECK(!overlapsZombie);
    REZE_CHECK((g_Edicts[1].v.flags & FL_ONGROUND) != 0);
    REZE_CHECK(g_Edicts[1].v.groundentity == g_DeckTrain);
}

void TestAirbornePlayerInsideCabinNudgesInwardNotEjected() {
    ResetWorld();
    InitHeliTrain(0.0f, 0.0f, 0.0f);
    // Player stepped/jumped slightly off floor inside cabin -> onTrain is false, but inside cabin!
    InitPlayer(1, 0.0f, -52.0f, -12.0f, 1, nullptr);
    g_SolidObstacles.push_back({-200.0f, 200.0f, -80.0f, -44.0f, -104.0f, 104.0f});

    g_MockGlobals.time = 10.00f;
    REZE_CHECK(reze::plugin_bridge::HandleTrainBlocked(g_DeckTrain, &g_Edicts[1]));
    g_MockGlobals.time = 10.06f;
    REZE_CHECK(reze::plugin_bridge::HandleTrainBlocked(g_DeckTrain, &g_Edicts[1]));
    reze::plugin_bridge::FlushPendingTrainUnblocks();

    // Must nudge inward (+Y), NOT blast outward (-Y) at 260 u/s
    REZE_CHECK(g_Edicts[1].v.origin.y > -52.0f);
    REZE_CHECK(g_Edicts[1].v.velocity.y >= 0.0f);
}

void TestExternalPlayerStillPushedOutward() {
    ResetWorld();
    InitHeliTrain(0.0f, 0.0f, 0.0f);
    // Player outside the helicopter hull (underneath/beside at y=-120)
    InitPlayer(1, 0.0f, -120.0f, -20.0f, 1, nullptr);

    g_MockGlobals.time = 10.00f;
    REZE_CHECK(!reze::plugin_bridge::HandleTrainBlocked(g_DeckTrain, &g_Edicts[1]));
    g_MockGlobals.time = 10.06f;
    REZE_CHECK(reze::plugin_bridge::HandleTrainBlocked(g_DeckTrain, &g_Edicts[1]));
    reze::plugin_bridge::FlushPendingTrainUnblocks();
    // Pushed outward (-Y)
    REZE_CHECK(g_Edicts[1].v.velocity.y < -200.0f);
}

void TestOnTrainOutsideTrainBoxTriggersUnstuck() {
    ResetWorld();
    InitHeliTrain(0.0f, 0.0f, 0.0f);
    InitPlayer(1, 500.0f, 500.0f, 0.0f, 1, g_DeckTrain);

    REZE_CHECK(reze::plugin_bridge::HandleTrainBlocked(g_DeckTrain, &g_Edicts[1]));
    reze::plugin_bridge::FlushPendingTrainUnblocks();
    REZE_CHECK((g_Edicts[1].v.flags & FL_ONGROUND) == 0);
    REZE_CHECK(g_Edicts[1].v.groundentity == nullptr);
    REZE_CHECK(g_TryUnstuckCalls == 1 && g_LastTryUnstuckId == 1);
}

} // namespace

namespace reze::plugin_bridge {

int GetEdictIndexSafe(const edict_t* ent) {
    return MockIndexOfEdict(ent);
}

bool ShouldSemiclipPlayers(const edict_t* ent, const edict_t* viewer) {
    if (!g_SemiclipAllTeammates || !ent || !viewer || ent == viewer) return false;
    const int a = MockIndexOfEdict(ent);
    const int b = MockIndexOfEdict(viewer);
    if (a < 1 || a > 32 || b < 1 || b > 32) return false;
    return g_PlayerLogicalTeam[a] != 0 && g_PlayerLogicalTeam[a] == g_PlayerLogicalTeam[b];
}

} // namespace reze::plugin_bridge

namespace reze::engine {

bool IsHullVacant(const Vec3& origin, bool ducked, int ignoreEnt) {
    TraceResult tr{};
    float pos[3] = {origin.x, origin.y, origin.z};
    MockTraceHull(pos, pos, 0, ducked ? 3 : 1, MockPEntityOfEntIndex(ignoreEnt), &tr);
    return (!tr.fStartSolid && !tr.fAllSolid && tr.fInOpen);
}

bool TryUnstuckPlayer(int playerId) {
    ++g_TryUnstuckCalls;
    g_LastTryUnstuckId = playerId;
    return true;
}

} // namespace reze::engine

int main() {
    g_MockGlobals.pStringBase = g_StringPool;
    g_StrTrackTrain = RegisterString("func_tracktrain", 1);
    g_StrFuncTrain = RegisterString("func_train", 32);

    g_engfuncs.pfnIndexOfEdict = &MockIndexOfEdict;
    g_engfuncs.pfnPEntityOfEntIndex = &MockPEntityOfEntIndex;
    g_engfuncs.pfnAlertMessage = &MockAlertMessage;
    g_engfuncs.pfnTraceHull = &MockTraceHull;
    g_engfuncs.pfnTraceLine = &MockTraceLine;
    g_engfuncs.pfnSetOrigin = &MockSetOrigin;

    TestOnTrainHorizontalNudgePreservesOnGround();
    TestSemiclippedTeammatesDoNotBlockCabinNudge();
    TestNonSemiclippedEnemyBlocksFirstSpotAndPicksAlternate();
    TestAirbornePlayerInsideCabinNudgesInwardNotEjected();
    TestExternalPlayerStillPushedOutward();
    TestOnTrainOutsideTrainBoxTriggersUnstuck();

    std::printf("ALL PASS\n");
    return 0;
}

#include "bridge/regame_internal.h"

using namespace reze::regame_bridge;

namespace reze::engine {

// --- Entities & Spatial / Unstuck ---

int GetPointContents(const Vec3& point) {
    if (!g_engfuncs.pfnPointContents) return 0;
    const float pos[3] = {point.x, point.y, point.z};
    return g_engfuncs.pfnPointContents(pos);
}

bool IsValidEntity(int ent) {
    return EdictOf(ent) != nullptr;
}

std::string GetEntityClassname(int ent) {
    edict_t* e = EdictOf(ent);
    if (!e || e->v.classname.IsNull()) return "";
    const char* s = STRING(e->v.classname);
    return s ? std::string(s) : std::string();
}

std::string GetEntityTargetname(int ent) {
    edict_t* e = EdictOf(ent);
    if (!e || e->v.targetname.IsNull()) return "";
    const char* s = STRING(e->v.targetname);
    return s ? std::string(s) : std::string();
}

std::string GetEntityTarget(int ent) {
    edict_t* e = EdictOf(ent);
    if (!e || e->v.target.IsNull()) return "";
    const char* s = STRING(e->v.target);
    return s ? std::string(s) : std::string();
}

std::string GetEntityMessage(int ent) {
    edict_t* e = EdictOf(ent);
    if (!e || e->v.message.IsNull()) return "";
    const char* s = STRING(e->v.message);
    return s ? std::string(s) : std::string();
}

Vec3 GetEntityOrigin(int ent) {
    edict_t* e = EdictOf(ent);
    return e ? ToVec3(e->v.origin) : Vec3{};
}

void SetEntityOrigin(int ent, const Vec3& origin) {
    if (edict_t* e = EdictOf(ent)) {
        e->v.origin = FromVec3(origin);
        if (g_engfuncs.pfnSetOrigin) {
            float pos[3] = {origin.x, origin.y, origin.z};
            g_engfuncs.pfnSetOrigin(e, pos);
        }
    }
}

Vec3 GetEntityVelocity(int ent) {
    edict_t* e = EdictOf(ent);
    return e ? ToVec3(e->v.velocity) : Vec3{};
}

void SetEntityVelocity(int ent, const Vec3& velocity) {
    if (edict_t* e = EdictOf(ent)) {
        e->v.velocity = FromVec3(velocity);
    }
}

Vec3 GetEntityMins(int ent) {
    edict_t* e = EdictOf(ent);
    return e ? ToVec3(e->v.mins) : Vec3{};
}

Vec3 GetEntityMaxs(int ent) {
    edict_t* e = EdictOf(ent);
    return e ? ToVec3(e->v.maxs) : Vec3{};
}

void SetEntityBounds(int ent, const Vec3& mins, const Vec3& maxs) {
    if (edict_t* e = EdictOf(ent)) {
        if (g_engfuncs.pfnSetSize) {
            float lo[3] = {mins.x, mins.y, mins.z};
            float hi[3] = {maxs.x, maxs.y, maxs.z};
            g_engfuncs.pfnSetSize(e, lo, hi);
        } else {
            e->v.mins = FromVec3(mins);
            e->v.maxs = FromVec3(maxs);
        }
    }
}

float GetEntityHealth(int ent) {
    edict_t* e = EdictOf(ent);
    return e ? e->v.health : 0.0f;
}

void SetEntityHealth(int ent, float hp) {
    if (edict_t* e = EdictOf(ent)) e->v.health = hp;
}

float GetEntityMaxHealth(int ent) {
    edict_t* e = EdictOf(ent);
    return e ? e->v.max_health : 0.0f;
}

void SetEntityMaxHealth(int ent, float maxHp) {
    if (edict_t* e = EdictOf(ent)) e->v.max_health = maxHp;
}

int GetEntityOwner(int ent) {
    edict_t* e = EdictOf(ent);
    return (e && e->v.owner) ? IndexOf(e->v.owner) : 0;
}

void SetEntityOwner(int ent, int owner) {
    if (edict_t* e = EdictOf(ent)) {
        e->v.owner = (owner > 0) ? EdictOf(owner) : nullptr;
    }
}

int GetEntitySolid(int ent) {
    edict_t* e = EdictOf(ent);
    return e ? e->v.solid : 0;
}

void SetEntitySolid(int ent, int solid) {
    if (edict_t* e = EdictOf(ent)) e->v.solid = solid;
}

int GetEntityMoveType(int ent) {
    edict_t* e = EdictOf(ent);
    return e ? e->v.movetype : 0;
}

void SetEntityMoveType(int ent, int movetype) {
    if (edict_t* e = EdictOf(ent)) e->v.movetype = movetype;
}

int GetEntityIntUser(int ent, int slot) {
    edict_t* e = EdictOf(ent);
    if (!e) return 0;
    switch (slot) {
        case 1: return e->v.iuser1;
        case 2: return e->v.iuser2;
        case 3: return e->v.iuser3;
        case 4: return e->v.iuser4;
        default: return 0;
    }
}

void SetEntityIntUser(int ent, int slot, int value) {
    edict_t* e = EdictOf(ent);
    if (!e) return;
    switch (slot) {
        case 1: e->v.iuser1 = value; break;
        case 2: e->v.iuser2 = value; break;
        case 3: e->v.iuser3 = value; break;
        case 4: e->v.iuser4 = value; break;
        default: break;
    }
}

void SetEntityNextThink(int ent, float gameTime) {
    if (edict_t* e = EdictOf(ent)) e->v.nextthink = gameTime;
}

void SetEntityRendering(int ent, int renderFx, ColorRgb color, int renderMode, int renderAmt) {
    if (edict_t* e = EdictOf(ent)) {
        e->v.renderfx = renderFx;
        e->v.rendermode = renderMode;
        e->v.renderamt = static_cast<float>(renderAmt);
        e->v.rendercolor = Vector(static_cast<float>(color.r), static_cast<float>(color.g), static_cast<float>(color.b));
    }
}

float GetEntityDmgtime(int ent) {
    edict_t* e = EdictOf(ent);
    return e ? e->v.dmgtime : 0.0f;
}

void SetEntityDmgtime(int ent, float time) {
    if (edict_t* e = EdictOf(ent)) e->v.dmgtime = time;
}

std::string GetEntityModel(int ent) {
    edict_t* e = EdictOf(ent);
    if (!e || e->v.model.IsNull()) return "";
    const char* s = STRING(e->v.model);
    return s ? std::string(s) : std::string();
}

Vec3 GetEntityAbsMin(int ent) {
    edict_t* e = EdictOf(ent);
    return e ? ToVec3(e->v.absmin) : Vec3{};
}

Vec3 GetEntityAbsMax(int ent) {
    edict_t* e = EdictOf(ent);
    return e ? ToVec3(e->v.absmax) : Vec3{};
}

int GetEntitySpawnFlags(int ent) {
    edict_t* e = EdictOf(ent);
    return e ? e->v.spawnflags : 0;
}

int GetEntityEffects(int ent) {
    edict_t* e = EdictOf(ent);
    return e ? e->v.effects : 0;
}

int GetEntityToggleState(int ent) {
    CBaseEntity* pEnt = GetBaseEntitySafe(ent);
    return pEnt ? pEnt->GetToggleState() : -1;
}

float GetEntityNextThink(int ent) {
    edict_t* e = EdictOf(ent);
    return e ? e->v.nextthink : 0.0f;
}

float GetEntityLTime(int ent) {
    edict_t* e = EdictOf(ent);
    return e ? e->v.ltime : 0.0f;
}

int GetEntityTakeDamage(int ent) {
    edict_t* e = EdictOf(ent);
    return e ? static_cast<int>(e->v.takedamage) : 0;
}

int GetEntityBody(int ent) {
    edict_t* e = EdictOf(ent);
    return e ? e->v.body : 0;
}

void SetEntityBody(int ent, int body) {
    if (edict_t* e = EdictOf(ent)) e->v.body = body;
}

int GetEntitySkin(int ent) {
    edict_t* e = EdictOf(ent);
    return e ? e->v.skin : 0;
}

void SetEntitySkin(int ent, int skin) {
    if (edict_t* e = EdictOf(ent)) e->v.skin = skin;
}

int CreateEntity(const char* classname) {
    if (!classname || !classname[0] || !g_engfuncs.pfnAllocString) return kInvalidEntity;
    const string_t cls = g_engfuncs.pfnAllocString(classname);
    edict_t* e = nullptr;
    if (g_ReGameFuncs && g_ReGameFuncs->CREATE_NAMED_ENTITY2) {
        e = g_ReGameFuncs->CREATE_NAMED_ENTITY2(cls);
    } else if (g_engfuncs.pfnCreateNamedEntity) {
        e = g_engfuncs.pfnCreateNamedEntity(cls);
    }
    return e ? IndexOf(e) : kInvalidEntity;
}

int CreateTriggerBox(const Vec3& mins, const Vec3& maxs, const char* targetname) {
    const int ent = CreateEntity("info_target");
    if (ent <= 0) return kInvalidEntity;
    edict_t* e = EdictOf(ent);
    if (!e) return kInvalidEntity;

    if (targetname && targetname[0] && g_engfuncs.pfnAllocString) {
        e->v.targetname = g_engfuncs.pfnAllocString(targetname);
    }
    const Vec3 center = (mins + maxs) * 0.5f;
    const Vec3 half = (maxs - mins) * 0.5f;
    const Vec3 relMin{-std::fabs(half.x), -std::fabs(half.y), -std::fabs(half.z)};
    const Vec3 relMax{std::fabs(half.x), std::fabs(half.y), std::fabs(half.z)};

    e->v.solid = SOLID_TRIGGER;
    e->v.movetype = MOVETYPE_NONE;
    // Bounds first: pfnSetOrigin -> SV_LinkEdict must see real mins/maxs,
    // otherwise the trigger links with 0x0x0 world bounds.
    SetEntityBounds(ent, relMin, relMax);
    SetEntityOrigin(ent, center);
    return ent;
}

void RemoveEntity(int ent) {
    // Never remove worldspawn (0) or player edicts (1..maxClients).
    if (ent <= MaxClientsSafe()) return;
    // A native boss edict must leave the boss motor registry with it.
    if (g_NativeBossEnts.erase(ent) > 0) {
        reze::boss_motor::Unregister(ent);
    }
    if (CBaseEntity* pEnt = GetBaseEntitySafe(ent)) {
        if (g_ReGameFuncs && g_ReGameFuncs->UTIL_Remove) {
            g_ReGameFuncs->UTIL_Remove(pEnt);
            return;
        }
    }
    if (edict_t* e = EdictOf(ent)) {
        if (g_engfuncs.pfnRemoveEntity) {
            g_engfuncs.pfnRemoveEntity(e);
        }
    }
}

int CreateSolidBox(const Vec3& mins, const Vec3& maxs, const char* modelPath, const char* targetname) {
    if (!g_BridgeServerActive) return kInvalidEntity;
    const int ent = CreateEntity("info_target");
    if (ent <= 0) return kInvalidEntity;
    edict_t* e = EdictOf(ent);
    if (!e) return kInvalidEntity;

    if (targetname && targetname[0] && g_engfuncs.pfnAllocString) {
        e->v.targetname = g_engfuncs.pfnAllocString(targetname);
    }
    // Never pfnSetModel on a model that was not precached on this map.
    // pfnSetModel retains the string pointer, so it must be engine-pooled.
    if (modelPath && modelPath[0] && g_PrecachedModels.find(modelPath) != g_PrecachedModels.end() &&
        g_engfuncs.pfnSetModel) {
        g_engfuncs.pfnSetModel(e, InternEngineString(modelPath));
        // Invisible to stock clients: they still get SOLID_BBOX + mins/maxs
        // prediction, without an ugly cube sprite covering the wall/floor.
        e->v.rendermode = kRenderTransAlpha;
        e->v.renderfx = kRenderFxNone;
        e->v.renderamt = 0.0f;
    }
    const Vec3 center = (mins + maxs) * 0.5f;
    const Vec3 half = (maxs - mins) * 0.5f;
    const Vec3 relMin{-std::fabs(half.x), -std::fabs(half.y), -std::fabs(half.z)};
    const Vec3 relMax{std::fabs(half.x), std::fabs(half.y), std::fabs(half.z)};
    e->v.solid = SOLID_BBOX;
    e->v.movetype = MOVETYPE_NONE;
    e->v.takedamage = DAMAGE_NO;
    // Bounds first so pfnSetOrigin -> SV_LinkEdict links real world bounds.
    SetEntityBounds(ent, relMin, relMax);
    SetEntityOrigin(ent, center);
    return ent;
}

// Entities whose Use vtable is NOT hooked (e.g. info_target spawned by
// createTriggerBox) never reach Hook_CBaseEntity_Use, so UseEntity/FireTargets
// fire the JS events directly here before delegating to pfnUse. Hooked
// vtables already go through DispatchUse -> Hook_CBaseEntity_Use, which fires
// OnEntityUse exactly once and honors Supercede — firing again here would
// double-fire the event.
static void DispatchUseWithJsHook(edict_t* eUsed, edict_t* eAct) {
    if (!eUsed || eUsed->free) return;
    if (!reze::internal::IsUseVtableHooked(eUsed)) {
        const int entIdx = IndexOf(eUsed);
        const int actIdx = eAct ? IndexOf(eAct) : 0;
        if (!eUsed->v.classname.IsNull() && std::strcmp(STRING(eUsed->v.classname), "game_text") == 0) {
            const char* tname = (!eUsed->v.targetname.IsNull()) ? STRING(eUsed->v.targetname) : "";
            const char* msg = (!eUsed->v.message.IsNull()) ? STRING(eUsed->v.message) : "";
            reze::events::OnGameText(entIdx, actIdx, tname, msg, 4.0f);
        }
        const auto res = reze::events::OnEntityUse(entIdx, actIdx, actIdx, 2 /* USE_TOGGLE */, 0.0f);
        if (res == reze::HookResult::Supercede) {
            return; // JS cancelled the use — do NOT call pfnUse
        }
    }
    gpGamedllFuncs->dllapi_table->pfnUse(eUsed, eAct);
}

bool UseEntity(int ent, int activator) {
    if (!g_BridgeServerActive || !gpGamedllFuncs || !gpGamedllFuncs->dllapi_table ||
        !gpGamedllFuncs->dllapi_table->pfnUse) {
        return false;
    }
    edict_t* eUsed = EdictOf(ent);
    if (!eUsed) return false;
    edict_t* eAct = (activator > 0) ? EdictOf(activator) : EdictOf(0);
    if (!eAct) eAct = eUsed;
    DispatchUseWithJsHook(eUsed, eAct);
    return true;
}

int FireTargets(const char* targetname, int activator) {
    if (!g_BridgeServerActive || !targetname || !targetname[0] || !g_engfuncs.pfnFindEntityByString ||
        !gpGamedllFuncs || !gpGamedllFuncs->dllapi_table || !gpGamedllFuncs->dllapi_table->pfnUse) {
        return 0;
    }
    edict_t* eAct = (activator > 0) ? EdictOf(activator) : EdictOf(0);
    edict_t* cur = nullptr;
    int fired = 0;
    while (fired < 64) {
        cur = g_engfuncs.pfnFindEntityByString(cur, "targetname", targetname);
        if (!cur || cur->free || IndexOf(cur) <= 0) break;
        DispatchUseWithJsHook(cur, eAct ? eAct : cur);
        ++fired;
    }
    return fired;
}

// --- Entity Angles / Animation & Shootable Boss Entities ---

Vec3 GetEntityAngles(int ent) {
    edict_t* e = EdictOf(ent);
    return e ? ToVec3(e->v.angles) : Vec3{};
}

void SetEntityAngles(int ent, const Vec3& angles) {
    if (edict_t* e = EdictOf(ent)) e->v.angles = FromVec3(angles);
}

void SetEntityAnim(int ent, int sequence, float framerate, bool forceRestart) {
    edict_t* e = EdictOf(ent);
    if (!e || e->free) return;
    const int seq = std::max(0, sequence);
    if (forceRestart || e->v.sequence != seq) {
        e->v.sequence = seq;
        e->v.frame = 0.0f;
        e->v.animtime = gpGlobals ? gpGlobals->time : 0.0f;
    }
    e->v.framerate = framerate;
}

int CreateBossEntity(const Vec3& origin, const char* modelPath, const Vec3& mins, const Vec3& maxs,
                     int sequence, float framerate, float scale, ColorRgb color, int renderFx, int renderAmt) {
    if (!g_BridgeServerActive || !modelPath || !modelPath[0]) return kInvalidEntity;
    // Never pfnSetModel on a model that was not precached on this map.
    if (g_PrecachedModels.find(modelPath) == g_PrecachedModels.end()) return kInvalidEntity;
    const int ent = CreateEntity("info_target");
    if (ent <= 0) return kInvalidEntity;
    edict_t* e = EdictOf(ent);
    if (!e) return kInvalidEntity;
    e->v.solid = SOLID_BBOX;
    // MOVETYPE_NONE: GoldSrc SV_Physics must never double-integrate velocity;
    // the 60 Hz boss motor drives motion via SetEntityOrigin + e->v.velocity.
    e->v.movetype = MOVETYPE_NONE;
    e->v.takedamage = DAMAGE_YES;
    e->v.health = kNativeBossHealthBuffer;
    e->v.max_health = kNativeBossHealthBuffer;
    e->v.deadflag = DEAD_NO;
    // pfnSetModel retains the string pointer: hand it an engine-pooled copy.
    if (g_engfuncs.pfnSetModel) g_engfuncs.pfnSetModel(e, InternEngineString(modelPath));
    e->v.scale = std::clamp(scale, 0.1f, 8.0f);
    e->v.rendermode = kRenderNormal;
    e->v.renderfx = renderFx;
    e->v.renderamt = static_cast<float>(std::clamp(renderAmt, 0, 255));
    e->v.rendercolor = Vector(static_cast<float>(color.r), static_cast<float>(color.g), static_cast<float>(color.b));
    e->v.sequence = std::max(0, sequence);
    e->v.frame = 0.0f;
    e->v.framerate = framerate;
    e->v.animtime = gpGlobals ? gpGlobals->time : 0.0f;
    // Bounds before origin: pfnSetOrigin -> SV_LinkEdict must see the real
    // mins/maxs, otherwise the boss links with a 0x0x0 world-space box.
    SetEntityBounds(ent, mins, maxs);
    SetEntityOrigin(ent, origin);
    g_NativeBossEnts.insert(ent);
    return ent;
}

void DestroyBossEntity(int ent) {
    reze::boss_motor::Unregister(ent);
    g_NativeBossEnts.erase(ent);
    RemoveEntity(ent);
}

bool IsBossEntity(int ent) {
    return g_NativeBossEnts.find(ent) != g_NativeBossEnts.end();
}

int CreateBeamAnchor(const Vec3& origin, const char* spriteModel, ColorRgb color, float scale, int renderAmt) {
    if (!g_BridgeServerActive) return kInvalidEntity;
    if (!spriteModel || !spriteModel[0]) return kInvalidEntity;
    // Never pfnSetModel on a model that was not precached on this map.
    if (g_PrecachedModels.find(spriteModel) == g_PrecachedModels.end()) return kInvalidEntity;
    const int ent = CreateEntity("info_target");
    if (ent <= 0) return kInvalidEntity;
    edict_t* e = EdictOf(ent);
    if (!e) return kInvalidEntity;
    e->v.solid = SOLID_NOT;
    e->v.movetype = MOVETYPE_NOCLIP;
    e->v.takedamage = DAMAGE_NO;
    // pfnSetModel retains the string pointer: hand it an engine-pooled copy.
    if (g_engfuncs.pfnSetModel) g_engfuncs.pfnSetModel(e, InternEngineString(spriteModel));
    e->v.scale = std::clamp(scale, 0.05f, 4.0f);
    e->v.rendermode = kRenderTransAdd;
    e->v.renderfx = kRenderFxNone;
    e->v.renderamt = static_cast<float>(std::clamp(renderAmt, 0, 255));
    e->v.rendercolor = Vector(static_cast<float>(color.r), static_cast<float>(color.g), static_cast<float>(color.b));
    e->v.velocity = Vector(0.0f, 0.0f, 0.0f);
    // Bounds before origin: pfnSetOrigin -> SV_LinkEdict must see the real
    // mins/maxs, otherwise the anchor links with a 0x0x0 world-space box.
    SetEntityBounds(ent, Vec3{-2.0f, -2.0f, -2.0f}, Vec3{2.0f, 2.0f, 2.0f});
    SetEntityOrigin(ent, origin);
    return ent;
}

void UpdateBeamAnchor(int ent, const Vec3& origin, const Vec3& velocity, float scale, int renderAmt, ColorRgb color) {
    if (!g_BridgeServerActive) return;
    edict_t* e = EdictOf(ent);
    if (!e) return;
    SetEntityOrigin(ent, origin);
    e->v.velocity = FromVec3(velocity);
    e->v.scale = std::clamp(scale, 0.05f, 4.0f);
    e->v.renderamt = static_cast<float>(std::clamp(renderAmt, 0, 255));
    e->v.rendercolor = Vector(static_cast<float>(color.r), static_cast<float>(color.g), static_cast<float>(color.b));
}

int CreateWorldSprite(const char* modelPath, const Vec3& origin, float scale, int renderMode, int renderAmt, ColorRgb color, float frame) {
    if (!g_BridgeServerActive || !modelPath || !modelPath[0]) return kInvalidEntity;
    if (g_PrecachedModels.find(modelPath) == g_PrecachedModels.end()) return kInvalidEntity;
    const int ent = CreateEntity("info_target");
    if (ent <= 0) return kInvalidEntity;
    edict_t* e = EdictOf(ent);
    if (!e) return kInvalidEntity;
    e->v.solid = SOLID_NOT;
    e->v.movetype = MOVETYPE_NOCLIP;
    e->v.takedamage = DAMAGE_NO;
    // pfnSetModel retains the string pointer: hand it an engine-pooled copy.
    if (g_engfuncs.pfnSetModel) g_engfuncs.pfnSetModel(e, InternEngineString(modelPath));
    e->v.scale = std::clamp(scale, 0.05f, 4.0f);
    e->v.rendermode = renderMode;
    e->v.renderfx = kRenderFxNone;
    e->v.renderamt = static_cast<float>(std::clamp(renderAmt, 0, 255));
    e->v.rendercolor = Vector(static_cast<float>(color.r), static_cast<float>(color.g), static_cast<float>(color.b));
    e->v.frame = frame;
    e->v.framerate = 0.0f;
    e->v.effects = 0;
    SetEntityBounds(ent, Vec3{-8.0f, -8.0f, -8.0f}, Vec3{8.0f, 8.0f, 8.0f});
    SetEntityOrigin(ent, origin);
    return ent;
}

void UpdateWorldSprite(int ent, const Vec3& origin, float frame, float scale, int renderAmt, ColorRgb color, bool visible) {
    if (!g_BridgeServerActive) return;
    edict_t* e = EdictOf(ent);
    if (!e) return;
    SetEntityOrigin(ent, origin);
    e->v.frame = frame;
    e->v.scale = std::clamp(scale, 0.05f, 4.0f);
    e->v.renderamt = static_cast<float>(std::clamp(renderAmt, 0, 255));
    e->v.rendercolor = Vector(static_cast<float>(color.r), static_cast<float>(color.g), static_cast<float>(color.b));
    if (visible) {
        e->v.effects &= ~EF_NODRAW;
    } else {
        e->v.effects |= EF_NODRAW;
    }
}

std::vector<int> FindEntitiesByClass(const char* classname) {
    std::vector<int> result;
    if (!classname || !classname[0] || !g_engfuncs.pfnFindEntityByString) return result;
    edict_t* cur = nullptr;
    while (true) {
        cur = g_engfuncs.pfnFindEntityByString(cur, "classname", classname);
        if (!cur || cur->free) break;
        const int idx = IndexOf(cur);
        if (idx <= 0) break;
        result.push_back(idx);
    }
    return result;
}

std::vector<int> FindEntitiesInSphere(const Vec3& origin, float radius) {
    std::vector<int> result;
    if (!g_engfuncs.pfnFindEntityInSphere) return result;
    float pos[3] = {origin.x, origin.y, origin.z};
    edict_t* cur = nullptr;
    while (true) {
        cur = g_engfuncs.pfnFindEntityInSphere(cur, pos, radius);
        if (!cur || cur->free) break;
        const int idx = IndexOf(cur);
        if (idx <= 0) break;
        result.push_back(idx);
    }
    return result;
}

bool IsHullVacant(const Vec3& origin, bool ducked, int ignoreEnt) {
    if (!g_engfuncs.pfnTraceHull) return false;
    TraceResult tr{};
    float pos[3] = {origin.x, origin.y, origin.z};
    edict_t* pIgnore = (ignoreEnt > 0) ? EdictOf(ignoreEnt) : nullptr;
    g_engfuncs.pfnTraceHull(pos, pos, 0, ducked ? head_hull : human_hull, pIgnore, &tr);
    return (!tr.fStartSolid && !tr.fAllSolid && tr.fInOpen);
}

TraceLineResult TraceLine(const Vec3& start, const Vec3& end, int ignoreEnt, bool ignoreMonsters) {
    TraceLineResult out{};
    out.endPos = end;
    if (!g_engfuncs.pfnTraceLine) return out;
    edict_t* pIgnore = (ignoreEnt > 0) ? EdictOf(ignoreEnt) : nullptr;
    TraceResult tr{};
    float v1[3] = {start.x, start.y, start.z};
    float v2[3] = {end.x, end.y, end.z};
    g_engfuncs.pfnTraceLine(v1, v2, ignoreMonsters ? 1 : 0, pIgnore, &tr);
    out.endPos = ToVec3(tr.vecEndPos);
    out.planeNormal = ToVec3(tr.vecPlaneNormal);
    out.fraction = tr.flFraction;
    out.hitEnt = tr.pHit ? IndexOf(tr.pHit) : -1;
    out.allSolid = tr.fAllSolid != 0;
    out.startSolid = tr.fStartSolid != 0;
    return out;
}

TraceLineResult TraceHull(const Vec3& start, const Vec3& end, int hullType, int ignoreEnt, bool ignoreMonsters) {
    TraceLineResult out{};
    out.endPos = end;
    if (!g_engfuncs.pfnTraceHull) return out;
    edict_t* pIgnore = (ignoreEnt > 0) ? EdictOf(ignoreEnt) : nullptr;
    int hull = human_hull; // 1 = human hull (default)
    switch (hullType) {
        case 0: hull = point_hull; break;
        case 2: hull = large_hull; break;
        case 3: hull = head_hull; break;
        case 1:
        default: hull = human_hull; break;
    }
    TraceResult tr{};
    float v1[3] = {start.x, start.y, start.z};
    float v2[3] = {end.x, end.y, end.z};
    g_engfuncs.pfnTraceHull(v1, v2, ignoreMonsters ? 1 : 0, hull, pIgnore, &tr);
    out.endPos = ToVec3(tr.vecEndPos);
    out.planeNormal = ToVec3(tr.vecPlaneNormal);
    out.fraction = tr.flFraction;
    out.hitEnt = tr.pHit ? IndexOf(tr.pHit) : -1;
    out.allSolid = tr.fAllSolid != 0;
    out.startSolid = tr.fStartSolid != 0;
    return out;
}

bool TryUnstuckPlayer(int playerId) {
    if (!IsPlayerAlive(playerId)) return false;
    edict_t* e = EdictOf(playerId);
    if (!e) return false;

    const Vec3 base = ToVec3(e->v.origin);
    const bool ducked = (e->v.flags & FL_DUCKING) != 0;
    if (IsHullVacant(base, ducked, playerId)) {
        return true;
    }

    static constexpr float kRadii[] = {32.0f, 64.0f, 96.0f};
    static constexpr float kZOffsets[] = {0.0f, 36.0f, -36.0f, 72.0f};
    for (float dz : kZOffsets) {
        for (float r : kRadii) {
            for (int deg = 0; deg < 360; deg += 45) {
                const float rad = static_cast<float>(deg) * (3.14159265f / 180.0f);
                const Vec3 cand{base.x + std::cos(rad) * r, base.y + std::sin(rad) * r, base.z + dz};
                if (IsHullVacant(cand, ducked, playerId)) {
                    SetPlayerOrigin(playerId, cand);
                    SetPlayerVelocity(playerId, {});
                    return true;
                }
            }
        }
    }
    return false;
}


} // namespace reze::engine

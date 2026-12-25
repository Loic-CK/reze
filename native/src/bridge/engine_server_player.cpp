#include "bridge/regame_internal.h"
#include "bots/bot_backend.h"

using namespace reze::regame_bridge;

namespace reze::engine {

// --- Server, Time, Cvars & Diagnostics ---

std::string GetMapName() {
    if (!gpGlobals || gpGlobals->mapname.IsNull()) return "";
    const char* s = STRING(gpGlobals->mapname);
    return s ? std::string(s) : std::string();
}

double GetGameTime() {
    return gpGlobals ? static_cast<double>(gpGlobals->time) : 0.0;
}

double GetRealTime() {
    return reze::internal::RehldsGetRealTime();
}

int GetMaxPlayers() {
    return MaxClientsSafe();
}

bool IsGameStarted() {
    auto* gr = GetGameRulesSafe();
    return gr ? gr->IsGameStarted() : false;
}

bool IsFreezePeriod() {
    auto* gr = GetGameRulesSafe();
    return gr ? (gr->m_bFreezePeriod != FALSE) : false;
}

float GetRoundElapsed() {
    auto* gr = GetGameRulesSafe();
    if (!gr || !gpGlobals) return 0.0f;
    const float elapsed = gpGlobals->time - gr->m_fRoundStartTime;
    return (elapsed > 0.0f) ? elapsed : 0.0f;
}

void GetApiVersions(int& rehldsMajor, int& rehldsMinor, int& regameMajor, int& regameMinor) {
    reze::internal::GetRehldsApiVersion(rehldsMajor, rehldsMinor);
    reze::internal::GetReGameApiVersion(regameMajor, regameMinor);
}

void ServerPrint(const char* msg) {
    if (msg && g_engfuncs.pfnServerPrint) {
        g_engfuncs.pfnServerPrint(msg);
    }
}

void ServerCommand(const char* cmd) {
    if (!cmd || !cmd[0] || !g_engfuncs.pfnServerCommand) return;
    // GoldSrc/ReHLDS PF_server_command_I validates ValidStuffText(str), which
    // rejects commands lacking a trailing '\n' with "Error, bad server command".
    std::string line(cmd);
    if (line.back() != '\n') line.push_back('\n');
    g_engfuncs.pfnServerCommand(line.c_str());
}

void ChangeLevel(const char* map, const char* landmark) {
    if (!map || !map[0] || !g_engfuncs.pfnChangeLevel) return;
    g_engfuncs.pfnChangeLevel(map, (landmark && landmark[0]) ? landmark : nullptr);
}

void LogInfo(const char* msg) {
    if (!msg) return;
    if (gpMetaUtilFuncs && gpMetaUtilFuncs->pfnLogMessage) {
        LOG_MESSAGE(PLID, "%s", msg);
    } else if (g_engfuncs.pfnServerPrint) {
        g_engfuncs.pfnServerPrint(msg);
        g_engfuncs.pfnServerPrint("\n");
    }
}

void LogError(const char* msg) {
    if (!msg) return;
    if (gpMetaUtilFuncs && gpMetaUtilFuncs->pfnLogError) {
        LOG_ERROR(PLID, "%s", msg);
    } else if (g_engfuncs.pfnServerPrint) {
        g_engfuncs.pfnServerPrint(msg);
        g_engfuncs.pfnServerPrint("\n");
    }
}

float GetCvarFloat(const char* name) {
    if (!name || !g_engfuncs.pfnCVarGetFloat) return 0.0f;
    return g_engfuncs.pfnCVarGetFloat(name);
}

std::string GetCvarString(const char* name) {
    if (!name || !g_engfuncs.pfnCVarGetString) return "";
    const char* s = g_engfuncs.pfnCVarGetString(name);
    return s ? std::string(s) : std::string();
}

void SetCvarFloat(const char* name, float value) {
    if (name && g_engfuncs.pfnCVarSetFloat) {
        g_engfuncs.pfnCVarSetFloat(name, value);
    }
}

void SetCvarString(const char* name, const char* value) {
    if (name && value && g_engfuncs.pfnCVarSetString) {
        g_engfuncs.pfnCVarSetString(name, value);
    }
}

bool EndRound(WinStatus status, int scenarioEvent, float delay, const char* message, const char* sound) {
    auto* gr = GetGameRulesSafe();
    if (!gr) return false;

    float effectiveDelay = delay;
    if (reze::events::OnRoundEnd(status, scenarioEvent, effectiveDelay) == reze::HookResult::Supercede) {
        return false;
    }
    if (message && message[0]) {
        SendCenterText(0, message);
    }
    if (sound && sound[0]) {
        SendAudio(0, sound, 100);
    }
    {
        ScopedFlag guard(g_inScriptEndRound);
        gr->TerminateRound(effectiveDelay, static_cast<int>(status));
    }
    reze::vm::RunIdleGC();
    return true;
}

// --- Player Queries & Mutators ---

bool IsPlayerValid(int id) {
    return id >= 1 && id <= MaxClientsSafe();
}

bool IsPlayerConnected(int id) {
    if (!IsPlayerValid(id)) return false;
    edict_t* e = EdictOf(id);
    if (!e || !e->pvPrivateData) return false;
    if (e->v.netname.IsNull()) return false;
    const char* name = STRING(e->v.netname);
    return name && name[0] != '\0';
}

bool IsPlayerAlive(int id) {
    if (!IsPlayerConnected(id)) return false;
    edict_t* e = EdictOf(id);
    return e && e->v.deadflag == DEAD_NO && e->v.health > 0.0f;
}

bool IsPlayerBot(int id) {
    if (!IsPlayerValid(id)) return false;
    edict_t* e = EdictOf(id);
    if (!e) return false;
    if ((e->v.flags & FL_FAKECLIENT) != 0) {
        g_PlayerIsBot[id] = true;
        return true;
    }
    if (g_PlayerIsBot[id] || reze::bots_backend::IsBot(id)) {
        g_PlayerIsBot[id] = true;
        return true;
    }
    if (g_engfuncs.pfnGetPlayerAuthId) {
        const char* auth = g_engfuncs.pfnGetPlayerAuthId(e);
        if (auth && std::strcmp(auth, "BOT") == 0) {
            g_PlayerIsBot[id] = true;
            return true;
        }
    }
    return false;
}

bool IsPlayerHltv(int id) {
    edict_t* e = IsPlayerValid(id) ? EdictOf(id) : nullptr;
    return e && ((e->v.flags & FL_PROXY) != 0);
}

std::string GetPlayerName(int id) {
    edict_t* e = IsPlayerValid(id) ? EdictOf(id) : nullptr;
    if (!e || e->v.netname.IsNull()) return "";
    const char* s = STRING(e->v.netname);
    return s ? std::string(s) : std::string();
}

std::string GetPlayerAuthId(int id) {
    edict_t* e = IsPlayerValid(id) ? EdictOf(id) : nullptr;
    if (!e || !g_engfuncs.pfnGetPlayerAuthId) return "";
    const char* s = g_engfuncs.pfnGetPlayerAuthId(e);
    return s ? std::string(s) : std::string();
}

std::string GetPlayerIp(int id) {
    if (!IsPlayerValid(id)) return "";
    return reze::internal::RehldsGetPlayerIp(id);
}

int GetPlayerUserId(int id) {
    edict_t* e = IsPlayerValid(id) ? EdictOf(id) : nullptr;
    if (!e || !g_engfuncs.pfnGetPlayerUserId) return 0;
    return g_engfuncs.pfnGetPlayerUserId(e);
}

std::string GetPlayerInfoKey(int id, const char* key) {
    if (!key || !key[0] || !IsPlayerValid(id)) return "";
    edict_t* e = EdictOf(id);
    if (!e || !g_engfuncs.pfnGetInfoKeyBuffer || !g_engfuncs.pfnInfoKeyValue) return "";
    char* info = g_engfuncs.pfnGetInfoKeyBuffer(e);
    if (!info) return "";
    const char* val = g_engfuncs.pfnInfoKeyValue(info, const_cast<char*>(key));
    return val ? std::string(val) : std::string();
}

CsTeam GetPlayerTeam(int id) {
    CBasePlayer* pl = GetBasePlayerSafe(id);
    if (!pl) return CsTeam::Unassigned;
    return static_cast<CsTeam>(pl->m_iTeam);
}

bool SetPlayerTeam(int id, CsTeam team, bool sendTeamInfo, bool checkWinConditions) {
    CBasePlayer* pl = GetBasePlayerSafe(id);
    if (!pl) return false;
    pl->m_iTeam = static_cast<TeamName>(team);
    if (sendTeamInfo) {
        if (auto* cs = pl->CSPlayer()) {
            // TeamChangeUpdate emits TeamInfo through cs.so's Metamod-hooked
            // g_engfuncs so sibling plugins (YaPB) observe team changes and
            // refresh ZM/human classification, instead of bypassing Metamod.
            cs->TeamChangeUpdate();
        } else {
            if (!g_MsgIds.teamInfo) g_MsgIds.teamInfo = ResolveUserMsg("TeamInfo");
            if (g_MsgIds.teamInfo) {
                const char* teamStr = "UNASSIGNED";
                switch (team) {
                    case CsTeam::Terrorist: teamStr = "TERRORIST"; break;
                    case CsTeam::CT:        teamStr = "CT"; break;
                    case CsTeam::Spectator: teamStr = "SPECTATOR"; break;
                    default:                teamStr = "UNASSIGNED"; break;
                }
                if (BeginMsgToTarget(0, g_MsgIds.teamInfo, true)) {
                    g_engfuncs.pfnWriteByte(id);
                    g_engfuncs.pfnWriteString(teamStr);
                    g_engfuncs.pfnMessageEnd();
                }
            }
        }
    }
    if (checkWinConditions) {
        if (auto* gr = GetGameRulesSafe()) {
            gr->CheckWinConditions();
        }
    }
    return true;
}

bool RespawnPlayer(int id) {
    CBasePlayer* pl = GetBasePlayerSafe(id);
    if (!pl) return false;
    pl->RoundRespawn();
    return true;
}

bool IsPlayerJoined(int id) {
    CBasePlayer* pl = GetBasePlayerSafe(id);
    return pl && pl->m_iJoiningState == JOINED;
}

bool ForceJoinPlayerTeam(int id, CsTeam team, bool respawnIfAllowed) {
    CBasePlayer* pl = GetBasePlayerSafe(id);
    if (!pl) return false;
    pl->m_iJoiningState = JOINED;
    pl->m_iMenu = Menu_OFF;
    pl->m_bTeamChanged = false;
    pl->m_iTeam = static_cast<TeamName>(team);
    AssignVariedDefaultModel(pl, id);
    SetPlayerTeam(id, team, true, false);
    if (respawnIfAllowed && (team == CsTeam::CT || team == CsTeam::Terrorist) &&
        !IsPlayerAlive(id)) {
        pl->RoundRespawn();
    }
    return true;
}

bool KillPlayer(int id, bool silent) {
    CBasePlayer* pl = GetBasePlayerSafe(id);
    if (!pl || !pl->pev || !IsPlayerAlive(id)) return false;
    const float prevFrags = pl->pev->frags;
    const int prevDeaths = pl->m_iDeaths;
    pl->Killed(pl->pev, GIB_NEVER);
    if (silent) {
        pl->pev->frags = prevFrags;
        pl->m_iDeaths = prevDeaths;
    }
    return true;
}

float GetPlayerHealth(int id) {
    edict_t* e = IsPlayerValid(id) ? EdictOf(id) : nullptr;
    return e ? e->v.health : 0.0f;
}

void SetPlayerHealth(int id, float hp) {
    if (edict_t* e = IsPlayerValid(id) ? EdictOf(id) : nullptr) {
        e->v.health = hp;
    }
}

float GetPlayerMaxHealth(int id) {
    edict_t* e = IsPlayerValid(id) ? EdictOf(id) : nullptr;
    return e ? e->v.max_health : 0.0f;
}

void SetPlayerMaxHealth(int id, float maxHp) {
    if (edict_t* e = IsPlayerValid(id) ? EdictOf(id) : nullptr) {
        e->v.max_health = maxHp;
    }
}

int GetPlayerArmor(int id, ArmorType* outType) {
    CBasePlayer* pl = GetBasePlayerSafe(id);
    if (!pl || !pl->pev) {
        if (outType) *outType = ArmorType::None;
        return 0;
    }
    if (outType) *outType = static_cast<ArmorType>(pl->m_iKevlar);
    return static_cast<int>(pl->pev->armorvalue);
}

void SetPlayerArmor(int id, int armor, ArmorType type) {
    CBasePlayer* pl = GetBasePlayerSafe(id);
    if (!pl || !pl->pev) return;
    pl->pev->armorvalue = static_cast<float>(std::max(0, armor));
    pl->m_iKevlar = static_cast<::ArmorType>(type);
    if (!g_MsgIds.armorType) g_MsgIds.armorType = ResolveUserMsg("ArmorType");
    if (BeginMsgToTarget(id, g_MsgIds.armorType, true)) {
        g_engfuncs.pfnWriteByte(type == ArmorType::VestHelm ? 1 : 0);
        g_engfuncs.pfnMessageEnd();
    }
}

float GetPlayerFrags(int id) {
    edict_t* e = IsPlayerValid(id) ? EdictOf(id) : nullptr;
    return e ? e->v.frags : 0.0f;
}

void SetPlayerFrags(int id, float frags) {
    if (edict_t* e = IsPlayerValid(id) ? EdictOf(id) : nullptr) {
        e->v.frags = frags;
    }
}

int GetPlayerDeaths(int id) {
    CBasePlayer* pl = GetBasePlayerSafe(id);
    return pl ? pl->m_iDeaths : 0;
}

void SetPlayerDeaths(int id, int deaths) {
    if (CBasePlayer* pl = GetBasePlayerSafe(id)) {
        pl->m_iDeaths = deaths;
    }
}

int GetPlayerAccount(int id) {
    CBasePlayer* pl = GetBasePlayerSafe(id);
    return pl ? pl->m_iAccount : 0;
}

void SetPlayerAccount(int id, int amount, bool trackChange) {
    CBasePlayer* pl = GetBasePlayerSafe(id);
    if (!pl) return;
    if (auto* cs = pl->CSPlayer()) {
        cs->AddAccount(amount - pl->m_iAccount, RT_NONE, trackChange);
    } else {
        pl->m_iAccount = amount;
    }
}

Vec3 GetPlayerOrigin(int id) {
    edict_t* e = IsPlayerValid(id) ? EdictOf(id) : nullptr;
    return e ? ToVec3(e->v.origin) : Vec3{};
}

void SetPlayerOrigin(int id, const Vec3& origin) {
    if (edict_t* e = IsPlayerValid(id) ? EdictOf(id) : nullptr) {
        e->v.origin = FromVec3(origin);
        if (g_engfuncs.pfnSetOrigin) {
            float pos[3] = {origin.x, origin.y, origin.z};
            g_engfuncs.pfnSetOrigin(e, pos);
        }
    }
}

Vec3 GetPlayerVelocity(int id) {
    edict_t* e = IsPlayerValid(id) ? EdictOf(id) : nullptr;
    return e ? ToVec3(e->v.velocity) : Vec3{};
}

void SetPlayerVelocity(int id, const Vec3& velocity) {
    if (edict_t* e = IsPlayerValid(id) ? EdictOf(id) : nullptr) {
        e->v.velocity = FromVec3(velocity);
    }
}

Vec3 GetPlayerViewAngles(int id) {
    edict_t* e = IsPlayerValid(id) ? EdictOf(id) : nullptr;
    return e ? ToVec3(e->v.v_angle) : Vec3{};
}

void SetPlayerViewAngles(int id, const Vec3& angles) {
    if (edict_t* e = IsPlayerValid(id) ? EdictOf(id) : nullptr) {
        e->v.angles = FromVec3(angles);
        e->v.v_angle = FromVec3(angles);
        e->v.fixangle = 1;
    }
}

Vec3 GetPlayerViewOfs(int id) {
    edict_t* e = IsPlayerValid(id) ? EdictOf(id) : nullptr;
    return e ? ToVec3(e->v.view_ofs) : Vec3{};
}

int GetPlayerFlags(int id) {
    edict_t* e = IsPlayerValid(id) ? EdictOf(id) : nullptr;
    return e ? e->v.flags : 0;
}

int GetPlayerMoveType(int id) {
    edict_t* e = IsPlayerValid(id) ? EdictOf(id) : nullptr;
    return e ? e->v.movetype : 0;
}

void SetPlayerFlags(int id, int flags) {
    if (edict_t* e = IsPlayerValid(id) ? EdictOf(id) : nullptr) {
        e->v.flags = flags;
    }
}

int GetPlayerButtons(int id) {
    edict_t* e = IsPlayerValid(id) ? EdictOf(id) : nullptr;
    return e ? e->v.button : 0;
}

int GetPlayerOldButtons(int id) {
    edict_t* e = IsPlayerValid(id) ? EdictOf(id) : nullptr;
    return e ? e->v.oldbuttons : 0;
}

float GetPlayerMaxSpeed(int id) {
    edict_t* e = IsPlayerValid(id) ? EdictOf(id) : nullptr;
    return e ? e->v.maxspeed : 0.0f;
}

void SetPlayerMaxSpeed(int id, float maxSpeed) {
    if (edict_t* e = IsPlayerValid(id) ? EdictOf(id) : nullptr) {
        e->v.maxspeed = maxSpeed;
    }
}

void ResetPlayerMaxSpeed(int id) {
    if (CBasePlayer* pl = GetBasePlayerSafe(id)) {
        pl->ResetMaxSpeed();
    }
}

float GetPlayerGravity(int id) {
    edict_t* e = IsPlayerValid(id) ? EdictOf(id) : nullptr;
    return e ? e->v.gravity : 1.0f;
}

void SetPlayerGravity(int id, float gravity) {
    if (edict_t* e = IsPlayerValid(id) ? EdictOf(id) : nullptr) {
        e->v.gravity = gravity;
    }
}

float GetPlayerNextAttack(int id) {
    CBasePlayer* pl = GetBasePlayerSafe(id);
    return pl ? pl->m_flNextAttack : 0.0f;
}

void SetPlayerNextAttack(int id, float time) {
    if (CBasePlayer* pl = GetBasePlayerSafe(id)) {
        pl->m_flNextAttack = time;
    }
}

void SetPlayerFixangle(int id, int fixangle) {
    if (edict_t* e = IsPlayerValid(id) ? EdictOf(id) : nullptr) {
        e->v.fixangle = static_cast<float>(fixangle);
    }
}

int GetPlayerFov(int id) {
    CBasePlayer* pl = GetBasePlayerSafe(id);
    return pl ? pl->m_iFOV : 90;
}

void SetPlayerFov(int id, int fov) {
    if (CBasePlayer* pl = GetBasePlayerSafe(id)) {
        pl->m_iFOV = fov;
        if (pl->pev) pl->pev->fov = static_cast<float>(fov);
    }
}

void SetPlayerRendering(int id, int renderFx, ColorRgb color, int renderMode, int renderAmt) {
    if (edict_t* e = IsPlayerValid(id) ? EdictOf(id) : nullptr) {
        e->v.renderfx = renderFx;
        e->v.rendercolor = Vector(color.r, color.g, color.b);
        e->v.rendermode = renderMode;
        e->v.renderamt = static_cast<float>(renderAmt);
    }
}

void SetPlayerNightVision(int id, bool hasNvg, bool enabled) {
    if (CBasePlayer* pl = GetBasePlayerSafe(id)) {
        pl->m_bHasNightVision = hasNvg;
        pl->m_bNightVisionOn = enabled;
    }
}

int GetPlayerActiveWeaponId(int id) {
    CBasePlayer* pl = GetBasePlayerSafe(id);
    if (!pl || !pl->m_pActiveItem) return 0;
    return pl->m_pActiveItem->m_iId;
}

int GetPlayerActiveWeaponEnt(int id) {
    CBasePlayer* pl = GetBasePlayerSafe(id);
    if (!pl || !pl->m_pActiveItem) return kInvalidEntity;
    return IndexOfEnt(pl->m_pActiveItem);
}

void ClientCommand(int id, const char* cmd) {
    if (!cmd || !g_engfuncs.pfnClientCommand) return;
    edict_t* e = IsPlayerValid(id) ? EdictOf(id) : nullptr;
    if (e) {
        g_engfuncs.pfnClientCommand(e, "%s\n", cmd);
    }
}

static std::array<BotMotorAck, kMaxPlayers + 1> g_BotMotorAcks{};

void RecordBotMotorAck(int id, const BotMotorAck& ack) {
    if (id < 1 || id > kMaxPlayers) return;
    g_BotMotorAcks[id] = ack;
}

bool GetBotMotorAck(int id, BotMotorAck& out) {
    if (id < 1 || id > kMaxPlayers) return false;
    out = g_BotMotorAcks[id];
    return out.msec != 0; // Every PM step consumes at least 1 ms, even without a command.
}

bool SetBotMotorCommand(int id, const BotMotorCommand* cmd) {
    if (id < 1 || id > kMaxPlayers) return false;
    auto& slot = g_BotMotorCommands[id];
    if (!cmd || !cmd->active) {
        slot = {};
        g_BotMotorAcks[id] = {};
        return true;
    }
    if (id > MaxClientsSafe() || !IsPlayerConnected(id) || !IsPlayerBot(id) || !IsPlayerAlive(id)) {
        slot = {};
        g_BotMotorAcks[id] = {};
        return false;
    }
    slot = *cmd;
    return true;
}

bool GetBotMotorCommand(int id, BotMotorCommand& out) {
    if (id < 1 || id > MaxClientsSafe() || id > kMaxPlayers) return false;
    const auto& slot = g_BotMotorCommands[id];
    if (!slot.active || (gpGlobals && gpGlobals->time > slot.expiresAt)) return false;
    out = slot;
    return true;
}

void ClearAllBotMotorCommands() {
    g_BotMotorCommands.fill({});
    g_BotMotorAcks.fill({});
}

void ClearAllBotCombatOverrides() {
    g_BotCombatOverrides.fill({});
}

static bool IsNonFirearmWeapon(int weaponId) {
    return weaponId == WEAPON_KNIFE || weaponId == WEAPON_HEGRENADE ||
           weaponId == WEAPON_FLASHBANG || weaponId == WEAPON_SMOKEGRENADE || weaponId == WEAPON_C4;
}

bool SetBotCombatOverride(int id, const BotCombatOverride* spec) {
    if (id < 1 || id > MaxClientsSafe()) return false;
    if (!spec || !spec->active) {
        g_BotCombatOverrides[id] = {};
        return true;
    }
    if (!IsPlayerBot(id) || !IsPlayerConnected(id) || !IsPlayerAlive(id)) {
        g_BotCombatOverrides[id] = {};
        return false;
    }
    g_BotCombatOverrides[id] = *spec;
    g_BotCombatOverrides[id].active = true;

    if (spec->fire) {
        CBasePlayer* pl = GetBasePlayerSafe(id);
        if (pl && pl->CSPlayer()) {
            CBasePlayerWeapon* active =
                pl->m_pActiveItem ? static_cast<CBasePlayerWeapon*>(pl->m_pActiveItem) : nullptr;
            if (!active || IsNonFirearmWeapon(active->m_iId)) {
                CBasePlayerItem* pick = pl->m_rgpPlayerItems[PRIMARY_WEAPON_SLOT]
                                            ? pl->m_rgpPlayerItems[PRIMARY_WEAPON_SLOT]
                                            : pl->m_rgpPlayerItems[PISTOL_SLOT];
                if (pick) {
                    pl->CSPlayer()->SwitchWeapon(pick);
                }
            }
        }
    }
    return true;
}

void ExecuteRadiusDamage(const Vec3& origin, int inflictor, int attacker, float damage, float radius, int damageBits) {
    if (!g_ReGameFuncs || !g_ReGameFuncs->RadiusDamage) return;
    edict_t* eInf = (inflictor > 0) ? EdictOf(inflictor) : EdictOf(0);
    edict_t* eAtk = (attacker > 0) ? EdictOf(attacker) : eInf;
    if (!eInf || !eAtk) return;
    const auto snap = SnapshotBreakablesNear(origin, radius);
    g_ReGameFuncs->RadiusDamage(FromVec3(origin), &eInf->v, &eAtk->v, damage, radius, 0, damageBits);
    EmitExplosionBreakableEvents(snap, inflictor, attacker, damageBits);
}

void ApplyPlayerKnockback(int victim, int attacker, const Vec3& deltaVel, float maxSpeed, float maxZ) {
    (void)attacker;
    edict_t* e = IsPlayerValid(victim) ? EdictOf(victim) : nullptr;
    if (!e) return;
    Vec3 vel = ToVec3(e->v.velocity) + deltaVel;
    if (maxZ > 0.0f) {
        if (vel.z > maxZ) vel.z = maxZ;
        if (vel.z < -maxZ) vel.z = -maxZ;
    }
    const float len = vel.length();
    if (maxSpeed > 0.0f && len > maxSpeed) {
        vel = vel * (maxSpeed / len);
    }
    e->v.velocity = FromVec3(vel);
}


} // namespace reze::engine

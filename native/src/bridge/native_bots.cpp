#include "bridge/plugin_internal.h"
#include "bridge/native_bots.h"
#include "bots/bot_backend.h"
#include "bots/brain/combat.h"

#include <in_buttons.h>
#include <numbers>
#include <strings.h>

namespace reze::native_bots {
namespace {
using namespace plugin_bridge;
using namespace bot_brain;

struct NativeBotSlot {
    bool owned = false;
    bool movementEnabled = true;
    bool hasGoal = false;
    Vec3 goal{};
    int goalNode = -1;
    bool hasLookAt = false;
    Vec3 lookAt{};
    int difficulty = 3;
    int personality = 1;
    int chatMode = 1;
    float accumSec = 0;
    bool lastJumpButton = false;
    bool lastAttackButton = false;
    bool lastUseButton = false;
    double nextWeaponSwitchTime = 0.0;
    Vec3 lastOrigin{};
    double lastMoveTime = -1;
    float stuckTime = 0;
    CombatState combat{};
    float colrEma = 0.f;
};

std::array<NativeBotSlot, kMaxPlayers + 1> slots{};
int g_Quota = 0, g_ThinkFps = 60, g_Difficulty = 3, g_Personality = 1;
int g_PumpCursor = 1;
double g_LastTickTime = -1, nextQuotaCheck = 0;
char g_NamePrefix[13]{};
unsigned rosterIndex = 0;

int MaxClients() {
    return gpGlobals ? std::clamp(gpGlobals->maxClients, 0, kMaxPlayers) : 0;
}

int Count() {
    return static_cast<int>(std::count_if(slots.begin(), slots.end(), [](const auto& s) { return s.owned; }));
}

struct BotName {
    char text[32]{};
    const char* c_str() const { return text; }
};

BotName BuildUniqueBotName() {
    static constexpr const char* roster[] = {
        "Alpha", "Bravo", "Charlie", "Delta", "Echo", "Foxtrot", "Golf", "Hotel", "India",
        "Juliet", "Kilo", "Lima", "Mike", "November", "Oscar", "Papa", "Quebec", "Romeo",
        "Sierra", "Tango", "Uniform", "Victor", "Whiskey", "Xray", "Yankee", "Zulu"
    };
    BotName name;
    for (unsigned attempt = 0; attempt <= kMaxPlayers; ++attempt) {
        const auto* base = roster[rosterIndex++ % std::size(roster)];
        if (attempt < std::size(roster)) std::snprintf(name.text, sizeof name.text, "%s%s", g_NamePrefix, base);
        else std::snprintf(name.text, sizeof name.text, "%s%s%u", g_NamePrefix, base, attempt);
        bool taken = false;
        for (int i = 1; i <= MaxClients(); ++i) {
            const auto* e = g_engfuncs.pfnPEntityOfEntIndex(i);
            if (e && !e->free && e->v.netname && !strcasecmp(STRING(e->v.netname), name.text)) {
                taken = true;
                break;
            }
        }
        if (!taken) break;
    }
    return name;
}

void DropClientById(int id) {
    if (g_RehldsFuncs && g_RehldsFuncs->DropClient && g_RehldsSvs) {
        if (auto* cl = g_RehldsSvs->GetClient(id - 1)) {
            g_RehldsFuncs->DropClient(cl, false, "%s", "");
            return;
        }
    }
    const int uid = engine::GetPlayerUserId(id);
    if (uid > 0) {
        char command[32];
        std::snprintf(command, sizeof command, "kick #%d", uid);
        engine::ServerCommand(command);
    }
}

bool SpawnOneNativeBot() {
    if (!Available() || !bots_backend::IsNativeActive() || Count() >= MaxClients() - 1) return false;
    const auto name = BuildUniqueBotName();
    edict_t* ent = g_engfuncs.pfnCreateFakeClient(name.c_str());
    if (!ent) return false;
    const int id = GetEdictIndexSafe(ent);
    if (id < 1 || id > MaxClients()) return false;
    if (ent->pvPrivateData && g_engfuncs.pfnFreeEntPrivateData) g_engfuncs.pfnFreeEntPrivateData(ent);
    if (!CALL_GAME_ENTITY(PLID, "player", &ent->v)) {
        DropClientById(id);
        return false;
    }
    if (auto* info = g_engfuncs.pfnGetInfoKeyBuffer(ent)) {
        static constexpr const char* keys[][2] = {
            {"*bot", "1"}, {"model", "gordon"}, {"rate", "3500"}, {"cl_updaterate", "20"},
            {"cl_lw", "1"}, {"cl_lc", "1"}, {"_vgui_menus", "0"}, {"_ah", "0"},
            {"bottomcolor", "6"}, {"topcolor", "30"}
        };
        for (const auto& [key, val] : keys) g_engfuncs.pfnSetClientKeyValue(id, info, key, val);
    }
    char reject[128]{};
    if (!MDLL_ClientConnect(ent, name.c_str(), "127.0.0.1", reject)) {
        DropClientById(id);
        return false;
    }
    auto& slot = slots[id];
    slot = {};
    slot.owned = true;
    slot.difficulty = g_Difficulty;
    slot.personality = g_Personality;
    slot.combat.currentYaw = ent->v.v_angle.y;
    MDLL_ClientPutInServer(ent);
    ent->v.flags |= FL_FAKECLIENT;
    engine::ForceJoinPlayerTeam(id, CsTeam::CT, true);
    return slot.owned;
}

// Mirror dlls/weapontype.h here to keep ReGameDLL out of this ReHLDS translation unit.
enum WeaponId {
    P228 = 1, Scout = 3, HeGrenade = 4, Xm1014 = 5, C4 = 6, Smoke = 9, Elite = 10, FiveSeven = 11,
    Sg550 = 13, Usp = 16, Glock18 = 17, Awp = 18, M3 = 21, G3sg1 = 24, Flash = 25, Deagle = 26,
    Knife = 29
};

CombatWeaponInfo Weapon(int id) {
    CombatWeaponInfo w;
    w.weaponId = engine::GetPlayerActiveWeaponId(id);
    const int ent = engine::GetPlayerActiveWeaponEnt(id);
    if (ent > 0) w.clip = engine::GetWeaponClip(ent);
    switch (w.weaponId) {
        case Knife: w.isMelee = true; break;
        case Glock18: case Usp: case P228: case Deagle: case Elite: case FiveSeven: w.isPistol = true; break;
        case M3: case Xm1014: w.isShotgun = true; break;
        case Scout: case Awp: case G3sg1: case Sg550: w.isSniper = true; break;
        case HeGrenade: case C4: case Flash: case Smoke: w.isGriefWeapon = true; break;
    }
    return w;
}

struct Nearby {
    CombatTarget enemies[kMaxPlayers]{};
    CombatAlly allies[kMaxPlayers]{};
    int enemyCount = 0, allyCount = 0;
};

void Scan(int id, CsTeam team, const Vec3& eye, Nearby& near) {
    for (int i = 1; i <= MaxClients(); ++i) {
        if (i == id || !engine::IsPlayerAlive(i)) continue;
        const auto other = engine::GetPlayerTeam(i);
        if (other != CsTeam::CT && other != CsTeam::Terrorist) continue;
        const auto pos = engine::GetPlayerOrigin(i);
        const auto head = pos + engine::GetPlayerViewOfs(i);
        if ((head - eye).lengthSq() > 2200.f * 2200.f) continue;
        if (other == team) {
            near.allies[near.allyCount++] = {i, pos, !engine::IsPlayerBot(i)};
        } else {
            near.enemies[near.enemyCount++] = {i, head, engine::GetPlayerVelocity(i),
                                                static_cast<uint8_t>(other), !engine::IsPlayerBot(i)};
        }
    }
    const int limit = std::min(6, near.enemyCount);
    std::partial_sort(near.enemies, near.enemies + limit, near.enemies + near.enemyCount,
        [&](const auto& a, const auto& b) { return (a.eyePos - eye).lengthSq() < (b.eyePos - eye).lengthSq(); });
    for (int i = 0; i < near.enemyCount; ++i) {
        auto& enemy = near.enemies[i];
        if (enemy.team == static_cast<int>(CsTeam::Terrorist)) {
            const auto pos = engine::GetPlayerOrigin(enemy.entityId);
            for (int j = 0; j < near.allyCount; ++j) {
                const auto& ally = near.allies[j];
                if (ally.isHuman)
                    enemy.threatToHuman = std::max(enemy.threatToHuman, 1.f - pos.distTo(ally.origin) / 320.f);
            }
        }
        if (i >= limit) continue;
        const auto res = engine::TraceLine(eye, enemy.eyePos, id, true);
        enemy.visible = res.fraction >= .99f || res.hitEnt == enemy.entityId;
    }
}

void Pump(int id, NativeBotSlot& slot, double now) {
    auto* ent = g_engfuncs.pfnPEntityOfEntIndex(id);
    if (!ent || ent->free || !(ent->v.flags & FL_FAKECLIENT) || !g_engfuncs.pfnRunPlayerMove) return;
    const long msecLong = std::clamp(static_cast<long>(std::floor(slot.accumSec * 1000.f)), 1L, 50L);
    const auto msec = static_cast<byte>(msecLong);
    const float dt = static_cast<float>(msecLong) * 0.001f;
    slot.accumSec = std::clamp(slot.accumSec - dt, 0.f, 0.05f);
    float angles[] = {ent->v.v_angle.x, ent->v.v_angle.y, 0};
    if (!engine::IsPlayerAlive(id)) {
        slot.lastJumpButton = slot.lastAttackButton = slot.lastUseButton = false;
        slot.nextWeaponSwitchTime = 0.0;
        engine::SetBotMotorCommand(id, nullptr);
        slot.lastMoveTime = -1;
        slot.stuckTime = 0;
        slot.combat = {};
        slot.colrEma = 0.f;
        slot.combat.currentYaw = angles[1];
        g_engfuncs.pfnRunPlayerMove(ent, angles, 0, 0, 0, 0, 0, msec);
        return;
    }

    const Vec3 pos = engine::GetPlayerOrigin(id), eye = pos + engine::GetPlayerViewOfs(id);
    const auto team = engine::GetPlayerTeam(id);
    const bool zombie = team == CsTeam::Terrorist;
    engine::BotMotorCommand mc{};
    const bool hasMc = engine::GetBotMotorCommand(id, mc);
    Nearby near;
    const bool disabled = bot_brain::IsCombatDisabled();
    if (!disabled) Scan(id, team, eye, near);
    Vec3 wish{};
    if (hasMc) wish = mc.wishVelocity;
    else if (slot.hasGoal) wish = (slot.goal - pos).normalized() * engine::GetPlayerMaxSpeed(id);
    else if (zombie && near.enemyCount) wish = (near.enemies[0].eyePos - eye).normalized() * engine::GetPlayerMaxSpeed(id);
    if (!slot.movementEnabled) wish = {};
    if (slot.lastMoveTime < 0 || wish.length2D() < 1 || (pos - slot.lastOrigin).length2D() >= 4) {
        slot.lastMoveTime = now;
        slot.lastOrigin = pos;
    }
    slot.stuckTime = static_cast<float>(now - slot.lastMoveTime);

    constexpr float rad = std::numbers::pi_v<float> / 180.f;
    const auto w = Weapon(id);
    CombatDecision decision{};
    if (disabled) {
        auto& view = slot.combat;
        if (wish.length2D() > 0)
            view.currentYaw = ApproachAngleDeg(view.currentYaw, std::atan2(wish.y, wish.x) / rad, 300.f * dt);
        view.currentPitch = ApproachAngleDeg(view.currentPitch, 0.f, 180.f * dt);
        angles[0] = view.currentPitch;
        angles[1] = view.currentYaw;
    } else {
        decision = EvaluateCombat(eye, wish, zombie, slot.difficulty, w, near.enemies,
            near.enemyCount, near.allies, near.allyCount, dt, now, id, slot.combat);
        angles[0] = decision.aimPitch;
        angles[1] = decision.aimYaw;
    }
    const bool aimOverride = (hasMc && mc.hasAimPos) || slot.hasLookAt;
    const bool combatAllowed = !aimOverride && (!hasMc || mc.allowCombatAim);
    if (aimOverride) {
        const auto delta = (hasMc && mc.hasAimPos ? mc.aimPos : slot.lookAt) - eye;
        angles[0] = slot.combat.currentPitch = std::clamp(-std::atan2(delta.z, delta.length2D()) / rad, -89.f, 89.f);
        angles[1] = slot.combat.currentYaw = std::atan2(delta.y, delta.x) / rad;
    }
    const float c = std::cos(angles[1] * rad), s = std::sin(angles[1] * rad);
    const float forward = wish.x * c + wish.y * s, side = wish.x * s - wish.y * c;
    unsigned short buttons = 0;
    if (forward > .01f) buttons |= IN_FORWARD;
    if (forward < -.01f) buttons |= IN_BACK;
    if (side > .01f) buttons |= IN_MOVERIGHT;
    if (side < -.01f) buttons |= IN_MOVELEFT;
    if (hasMc && mc.jump) buttons |= IN_JUMP;
    if (hasMc && mc.crouch) buttons |= IN_DUCK;
    if (hasMc && mc.use) buttons |= IN_USE;
    if ((hasMc && mc.fire) || (combatAllowed && decision.fire)) buttons |= IN_ATTACK;
    if (combatAllowed && decision.altFire) buttons |= IN_ATTACK2;
    if (combatAllowed && decision.reload) buttons |= IN_RELOAD;
    const unsigned short requestedButtons = buttons;
    const auto oldButtons = static_cast<uint16_t>(ent->v.oldbuttons);
    if (hasMc && mc.fire) {
        const int bpAmmo = (!w.isMelee && !w.isGriefWeapon) ? engine::GetWeaponBpAmmo(id, w.weaponId) : 0;
        if (w.isGriefWeapon || (!w.isMelee && w.clip == 0 && bpAmmo <= 0) ||
            (w.isMelee && mc.hasAimPos && (mc.aimPos - eye).length() > 64.f)) {
            buttons &= ~IN_ATTACK;
            if (now >= slot.nextWeaponSwitchTime) {
                engine::SelectBestFirearm(id);
                slot.nextWeaponSwitchTime = now + 0.5;
            }
        } else if (!w.isMelee && w.clip == 0) {
            buttons |= IN_RELOAD;
            buttons &= ~IN_ATTACK;
        } else if ((w.isPistol || w.isShotgun || w.isSniper) &&
                   ((oldButtons & IN_ATTACK) || slot.lastAttackButton)) {
            buttons &= ~IN_ATTACK;
        }
    }
    if ((buttons & IN_USE) && ((oldButtons & IN_USE) || slot.lastUseButton)) buttons &= ~IN_USE;
    // PM_Jump needs a release on land, while swimming uses held jump.
    if ((buttons & IN_JUMP) && (ent->v.flags & FL_ONGROUND) && ent->v.waterlevel < 2 &&
        ((oldButtons & IN_JUMP) || slot.lastJumpButton)) {
        buttons &= ~IN_JUMP;
    }
    slot.lastJumpButton = (buttons & IN_JUMP) != 0;
    slot.lastAttackButton = (buttons & IN_ATTACK) != 0;
    slot.lastUseButton = (buttons & IN_USE) != 0;
    angles[0] = std::clamp(angles[0], -89.f, 89.f);
    angles[1] = std::remainder(angles[1], 360.f);
    ent->v.v_angle.x = angles[0];
    ent->v.v_angle.y = angles[1];
    ent->v.v_angle.z = 0.0f;
    ent->v.angles.x = -angles[0] / 3.0f;
    ent->v.angles.y = angles[1];
    ent->v.angles.z = 0.0f;
    g_engfuncs.pfnRunPlayerMove(ent, angles, forward, side, wish.z, buttons, 0, msec);
    if (!slot.owned) return; // A movement callback may have disconnected the bot.

    engine::BotMotorAck ack{};
    const bool combatActive = !disabled && combatAllowed && (decision.fire || slot.combat.targetId > 0);
    slot.colrEma = slot.colrEma * 0.92f + (combatActive ? 0.08f : 0.f);
    ack.combatTargetId = static_cast<uint8_t>(std::clamp(slot.combat.targetId, 0, 255));
    ack.colrPct = static_cast<uint8_t>(std::round(std::clamp(slot.colrEma, 0.f, 1.f) * 100.f));
    ack.lastSeq = hasMc ? mc.seq : 0;
    ack.requestedButtons = requestedButtons;
    ack.consumedButtons = buttons;
    ack.oldButtons = oldButtons;
    ack.msec = msec;
    ack.waterLevel = static_cast<uint8_t>(std::clamp(ent->v.waterlevel, 0, 255));
    ack.groundEnt = ent->v.groundentity ? static_cast<int16_t>(GetEdictIndexSafe(ent->v.groundentity)) : int16_t{-1};
    ack.onGround = (ent->v.flags & FL_ONGROUND) != 0;
    ack.postVel = {ent->v.velocity.x, ent->v.velocity.y, ent->v.velocity.z};
    ack.timestamp = now;
    engine::RecordBotMotorAck(id, ack);
}
} // namespace

void OnMapStart() {
    slots.fill({});
    g_Quota = 0;
    g_LastTickTime = -1;
    nextQuotaCheck = 0;
    g_PumpCursor = 1;
}

void OnMapEnd() {
    g_Quota = 0;
    DropAll();
}

void OnClientDisconnect(int id) {
    if (IsBot(id)) slots[id] = {};
}

void Tick(double now) {
    if (!g_ServerActive || !gpGlobals || !bots_backend::IsNativeActive() || !std::isfinite(now)) return;
    static bool inTick = false;
    if (inTick) return;
    inTick = true;
    struct Reset { ~Reset() { inTick = false; } } reset;
    if (g_LastTickTime < 0 || now < g_LastTickTime) {
        nextQuotaCheck = g_LastTickTime = now;
        for (auto& slot : slots) {
            slot.accumSec = 0;
            slot.lastMoveTime = -1;
        }
    }
    const float dt = static_cast<float>(std::clamp(now - g_LastTickTime, 0., .1));
    g_LastTickTime = now;
    const int max = MaxClients();
    if (now >= nextQuotaCheck) {
        nextQuotaCheck = now + .25;
        const int count = Count();
        if (count < g_Quota) SpawnOneNativeBot();
        else if (count > g_Quota) {
            for (int id = max; id > 0; --id) if (Kick(id, true, false)) break;
        }
        for (int id = 1; id <= max; ++id) {
            if (IsBot(id) && (engine::GetPlayerTeam(id) == CsTeam::Unassigned || !engine::IsPlayerJoined(id)))
                engine::ForceJoinPlayerTeam(id, CsTeam::CT, false);
        }
    }
    const float interval = 1.f / std::clamp(g_ThinkFps, 10, 90);
    for (auto& slot : slots) if (slot.owned) slot.accumSec += dt;
    int calls = 0;
    for (int n = 0; n < max && calls < 6; ++n) {
        const int id = g_PumpCursor;
        g_PumpCursor = id >= max ? 1 : id + 1;
        auto& slot = slots[id];
        if (!slot.owned || slot.accumSec < interval) continue;
        Pump(id, slot, now);
        ++calls;
    }
}

bool Available() {
    return g_ServerActive && gpGlobals && g_engfuncs.pfnCreateFakeClient && g_engfuncs.pfnRunPlayerMove &&
        g_engfuncs.pfnPEntityOfEntIndex && g_engfuncs.pfnGetInfoKeyBuffer && g_engfuncs.pfnSetClientKeyValue &&
        gpGamedllFuncs && gpGamedllFuncs->dllapi_table && MDLL_ClientConnect && MDLL_ClientPutInServer &&
        gpMetaUtilFuncs && gpMetaUtilFuncs->pfnCallGameEntity;
}

std::string Version() { return "ReZE Native"; }
bool IsBot(int id) { return id >= 1 && id <= kMaxPlayers && slots[id].owned; }
int GetQuota() { return g_Quota; }

std::vector<int> List() {
    std::vector<int> ids;
    ids.reserve(Count());
    for (int i = 1; i <= kMaxPlayers; ++i) if (IsBot(i)) ids.push_back(i);
    return ids;
}

bool SetQuota(int count) {
    g_Quota = std::clamp(count, 0, std::max(0, MaxClients() - 1));
    return true;
}

bool AddBot(bool queue) {
    if (!Available() || !bots_backend::IsNativeActive()) return false;
    if (queue) return SetQuota(g_Quota + 1);
    if (!SpawnOneNativeBot()) return false;
    return SetQuota(std::max(g_Quota, Count()));
}

bool Kick(int id, bool, bool reduceQuota) {
    if (!IsBot(id)) return false;
    if (reduceQuota && g_Quota > 0) --g_Quota;
    slots[id] = {}; // DropClient may synchronously dispatch disconnect handlers.
    DropClientById(id);
    return true;
}

void DropAll() {
    for (int id = 1; id <= kMaxPlayers; ++id) Kick(id, true, false);
}

bool GetState(int id, yapb::BotState& state) {
    if (!IsBot(id)) return false;
    const auto& slot = slots[id];
    state = {};
    state.available = true;
    state.alive = engine::IsPlayerAlive(id);
    state.origin = engine::GetPlayerOrigin(id);
    state.node = bot_brain::FindNearestNavPoly(state.origin);
    state.goal = slot.goalNode;
    state.difficulty = slot.difficulty;
    state.personality = slot.personality;
    state.enemy = slot.combat.targetId;
    const auto weapon = Weapon(id);
    state.weapon = weapon.weaponId;
    state.clip = weapon.clip;
    state.stuck = slot.stuckTime >= 2.f;
    state.moving = slot.movementEnabled;
    state.stuckTime = slot.stuckTime;
    return true;
}

bool SetGoal(int id, const Vec3& goal) {
    if (!IsBot(id)) return false;
    slots[id].goal = goal;
    slots[id].goalNode = bot_brain::FindNearestNavPoly(goal);
    slots[id].hasGoal = true;
    return true;
}

bool SetGoalNode(int id, int node) {
    if (!IsBot(id) || !bot_brain::GetNavPolyOrigin(node, slots[id].goal)) return false;
    slots[id].goalNode = node;
    slots[id].hasGoal = true;
    return true;
}

bool SetMovement(int id, bool move) {
    if (!IsBot(id)) return false;
    slots[id].movementEnabled = move;
    return true;
}

bool SetLookAt(int id, const Vec3* origin) {
    if (!IsBot(id)) return false;
    slots[id].hasLookAt = origin != nullptr;
    if (origin) slots[id].lookAt = *origin;
    return true;
}

bool SetDifficulty(int id, int difficulty) {
    if (!IsBot(id) || difficulty < 0 || difficulty > 4) return false;
    slots[id].difficulty = difficulty;
    return true;
}

bool SetPersonality(int id, int personality) {
    if (!IsBot(id) || personality < 0 || personality > 2) return false;
    slots[id].personality = personality;
    return true;
}

void SetConfig(int difficulty, int personality, int fps, const std::string& prefix) {
    g_Difficulty = std::clamp(difficulty, 0, 4);
    g_Personality = personality >= 0 && personality <= 2 ? personality : 1;
    g_ThinkFps = std::clamp(fps, 10, 90);
    size_t n = 0;
    for (char c : prefix) {
        if (n == sizeof g_NamePrefix - 1) break;
        if ((c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') ||
            (c && std::strchr(" _[]-.", c))) g_NamePrefix[n++] = c;
    }
    g_NamePrefix[n] = 0;
}

bool SetChatMode(int id, const std::string& mode) {
    if (!IsBot(id)) return false;
    if (mode == "off") slots[id].chatMode = 0;
    else if (mode == "manual") slots[id].chatMode = 1;
    else if (mode == "auto") slots[id].chatMode = 2;
    else return false;
    return true;
}

std::string GetChatMode(int id) {
    static constexpr const char* modes[] = {"off", "manual", "auto"};
    return IsBot(id) ? modes[slots[id].chatMode] : "off";
}

bool SendChat(int id, const std::string& message, bool teamOnly, bool force) {
    if (!IsBot(id) || (!force && !slots[id].chatMode) || message.size() > 150 ||
        message.find_first_not_of(' ') == std::string::npos) return false;
    for (unsigned char c : message) if (c < 32 || c == 127) return false;
    const auto text = engine::GetPlayerName(id) + " : " + message;
    if (!teamOnly) engine::SendChat(0, text.c_str());
    else for (int i = 1; i <= MaxClients(); ++i) {
        if (engine::IsPlayerConnected(i) && engine::GetPlayerTeam(i) == engine::GetPlayerTeam(id))
            engine::SendChat(i, text.c_str());
    }
    return true;
}
} // namespace reze::native_bots

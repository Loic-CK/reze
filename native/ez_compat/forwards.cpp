#include "bridge_internal.h"

#include <algorithm>
#include <array>
#include <cstring>

namespace reze::ez_amxx {

namespace {

struct ForwardHandles {
    int gameStartedPre = -1;
    int gameStarted = -1;
    int userHumanizedPre = -1;
    int userHumanized = -1;
    int userInfectedPre = -1;
    int userInfected = -1;
    int userInfectedEx = -1;
    int userSpawnPost = -1;
    int userKilledPost = -1;
    int userLastHuman = -1;
    int userLastZombie = -1;
    int userAuthorized = -1;
    int userNameChanged = -1;
    int userDisconnected = -1;
    int roundEnd = -1;
    int frostFreezeStart = -1;
    int frostFreezeEnd = -1;
    int fireBurnStart = -1;
    int fireBurnEnd = -1;
    int resZombieSound = -1;
    int zombieAppear = -1;
    int zombieRelease = -1;
    int grenadeExploded = -1;
    int takeKnockback = -1;
    int selectItemPre = -1;
    int selectItemPost = -1;
    int selectHClassPre = -1;
    int selectHClassPost = -1;
    int selectZClassPre = -1;
    int selectZClassPost = -1;
    int gamemodeChosenPre = -1;
    int gamemodeChosen = -1;
    // Classic ZE 1.x forwards (zombie_escape.inc)
    int legacyFirePre = -1;
    int legacyFrostPre = -1;
    int legacyFrostUnfreeze = -1;
    int legacyPlayerDisconnect = -1;
    int syncXVarsSp = -1;
};

ForwardHandles g_fwds{};

bool CanExec(int handle) {
    return handle >= 0 && g_amxx.executeForward != nullptr;
}

// --- Callback implementations invoked by reze_mm_i386.so ---

int Cb_GameStartedPre() {
    return CanExec(g_fwds.gameStartedPre) ? g_amxx.executeForward(g_fwds.gameStartedPre) : kZeContinue;
}

void Cb_GameStarted() {
    if (CanExec(g_fwds.gameStarted)) g_amxx.executeForward(g_fwds.gameStarted);
}

int Cb_UserHumanizedPre(int id) {
    return CanExec(g_fwds.userHumanizedPre) ? g_amxx.executeForward(g_fwds.userHumanizedPre, id) : kZeContinue;
}

void Cb_UserHumanized(int id) {
    if (CanExec(g_fwds.userHumanized)) g_amxx.executeForward(g_fwds.userHumanized, id);
}

int Cb_UserInfectedPre(int victim, int infector, float damage) {
    return CanExec(g_fwds.userInfectedPre)
               ? g_amxx.executeForward(g_fwds.userInfectedPre, victim, infector, static_cast<double>(damage))
               : kZeContinue;
}

void Cb_UserInfected(int victim, int infector) {
    if (CanExec(g_fwds.userInfected)) g_amxx.executeForward(g_fwds.userInfected, victim, infector);
}

void Cb_UserInfectedEx(int victim, int infector, int headshot) {
    if (CanExec(g_fwds.userInfectedEx)) g_amxx.executeForward(g_fwds.userInfectedEx, victim, infector, headshot ? 1 : 0);
}

void Cb_UserSpawnPost(int id) {
    if (CanExec(g_fwds.userSpawnPost)) g_amxx.executeForward(g_fwds.userSpawnPost, id);
}

void Cb_UserKilledPost(int victim, int attacker, int gibs) {
    if (CanExec(g_fwds.userKilledPost)) g_amxx.executeForward(g_fwds.userKilledPost, victim, attacker, gibs);
}

void Cb_UserLastHuman(int id) {
    if (CanExec(g_fwds.userLastHuman)) g_amxx.executeForward(g_fwds.userLastHuman, id);
}

void Cb_UserLastZombie(int id) {
    if (CanExec(g_fwds.userLastZombie)) g_amxx.executeForward(g_fwds.userLastZombie, id);
}

void Cb_UserAuthorized(int id, const char* authid, int clientType, int unauthorized, float authTime) {
    if (CanExec(g_fwds.userAuthorized)) {
        g_amxx.executeForward(g_fwds.userAuthorized, id, authid ? authid : "", clientType,
                              unauthorized ? 1 : 0, static_cast<double>(authTime));
    }
}

void Cb_UserNameChanged(int id, const char* newName, const char* oldName) {
    if (CanExec(g_fwds.userNameChanged)) {
        g_amxx.executeForward(g_fwds.userNameChanged, id, newName ? newName : "", oldName ? oldName : "");
    }
}

int Cb_UserDisconnected(int id) {
    const int r1 = CanExec(g_fwds.userDisconnected) ? g_amxx.executeForward(g_fwds.userDisconnected, id) : kZeContinue;
    const int r2 = CanExec(g_fwds.legacyPlayerDisconnect) ? g_amxx.executeForward(g_fwds.legacyPlayerDisconnect, id) : kZeContinue;
    return std::max(r1, r2);
}

void Cb_RoundEnd(int winTeam) {
    if (CanExec(g_fwds.roundEnd)) g_amxx.executeForward(g_fwds.roundEnd, winTeam);
}

int Cb_FrostFreezeStart(int id) {
    const int r1 = CanExec(g_fwds.frostFreezeStart) ? g_amxx.executeForward(g_fwds.frostFreezeStart, id) : kZeContinue;
    const int r2 = CanExec(g_fwds.legacyFrostPre) ? g_amxx.executeForward(g_fwds.legacyFrostPre, id) : kZeContinue;
    return std::max(r1, r2);
}

int Cb_FrostFreezeEnd(int id) {
    const int r1 = CanExec(g_fwds.frostFreezeEnd) ? g_amxx.executeForward(g_fwds.frostFreezeEnd, id) : kZeContinue;
    if (CanExec(g_fwds.legacyFrostUnfreeze)) {
        g_amxx.executeForward(g_fwds.legacyFrostUnfreeze, id);
    }
    return r1;
}

int Cb_FireBurnStart(int id) {
    const int r1 = CanExec(g_fwds.fireBurnStart) ? g_amxx.executeForward(g_fwds.fireBurnStart, id) : kZeContinue;
    const int r2 = CanExec(g_fwds.legacyFirePre) ? g_amxx.executeForward(g_fwds.legacyFirePre, id) : kZeContinue;
    return std::max(r1, r2);
}

int Cb_FireBurnEnd(int id) {
    return CanExec(g_fwds.fireBurnEnd) ? g_amxx.executeForward(g_fwds.fireBurnEnd, id) : kZeContinue;
}

int Cb_ResZombieSound(int id, int sndType, char* soundBuf, int soundBufLen) {
    if (!CanExec(g_fwds.resZombieSound) || !g_amxx.prepareCharArrayA || !soundBuf || soundBufLen <= 0) {
        return kZeContinue;
    }
    const cell arr = g_amxx.prepareCharArrayA(soundBuf, static_cast<unsigned int>(soundBufLen), true);
    return g_amxx.executeForward(g_fwds.resZombieSound, id, sndType, arr);
}

void Cb_ZombieAppear(const int* zombies, int count) {
    if (!CanExec(g_fwds.zombieAppear) || !g_amxx.prepareCellArray) return;
    std::array<cell, kRezeEzMaxPlayers> buf{};
    const int n = std::clamp(count, 0, kRezeEzMaxPlayers);
    for (int i = 0; i < n; ++i) {
        buf[static_cast<size_t>(i)] = zombies ? static_cast<cell>(zombies[i]) : 0;
    }
    const cell arr = g_amxx.prepareCellArray(buf.data(), static_cast<unsigned int>(std::max(1, n)));
    g_amxx.executeForward(g_fwds.zombieAppear, arr, n);
}

void Cb_ZombieRelease() {
    if (CanExec(g_fwds.zombieRelease)) g_amxx.executeForward(g_fwds.zombieRelease);
}

void Cb_GrenadeExploded(int ent, int nadeType, const float origin[3]) {
    if (!CanExec(g_fwds.grenadeExploded) || !g_amxx.prepareCellArray) return;
    cell vec[3] = {
        FloatToCell(origin ? origin[0] : 0.0f),
        FloatToCell(origin ? origin[1] : 0.0f),
        FloatToCell(origin ? origin[2] : 0.0f),
    };
    const cell arr = g_amxx.prepareCellArray(vec, 3);
    g_amxx.executeForward(g_fwds.grenadeExploded, ent, nadeType, arr);
}

int Cb_TakeKnockback(int victim, int attacker, float speed[3]) {
    if (!CanExec(g_fwds.takeKnockback) || !g_amxx.prepareCellArrayA || !speed) return kZeContinue;
    cell vec[3] = {FloatToCell(speed[0]), FloatToCell(speed[1]), FloatToCell(speed[2])};
    const cell arr = g_amxx.prepareCellArrayA(vec, 3, true);
    const int ret = g_amxx.executeForward(g_fwds.takeKnockback, victim, attacker, arr);
    speed[0] = CellToFloat(vec[0]);
    speed[1] = CellToFloat(vec[1]);
    speed[2] = CellToFloat(vec[2]);
    return ret;
}

int Cb_SelectItemPre(int id, int itemId, int ignoreCost, int inMenu) {
    return CanExec(g_fwds.selectItemPre)
               ? g_amxx.executeForward(g_fwds.selectItemPre, id, itemId, ignoreCost ? 1 : 0, inMenu ? 1 : 0)
               : kZeItemAvailable;
}

void Cb_SelectItemPost(int id, int itemId, int ignoreCost) {
    if (CanExec(g_fwds.selectItemPost)) {
        g_amxx.executeForward(g_fwds.selectItemPost, id, itemId, ignoreCost ? 1 : 0);
    }
}

int Cb_SelectHClassPre(int id, int classId, int humanized, int inMenu, const RezeEzHumanClassRecord* rec) {
    if (!CanExec(g_fwds.selectHClassPre) || !rec) return kZeClassAvailable;
    return g_amxx.executeForward(
        g_fwds.selectHClassPre, id, classId, humanized ? 1 : 0, inMenu ? 1 : 0,
        rec->name, rec->desc, rec->model,
        static_cast<double>(rec->health), static_cast<double>(rec->armor),
        rec->speedFactor ? 1 : 0, static_cast<double>(rec->speed),
        static_cast<double>(rec->gravity), rec->level);
}

void Cb_SelectHClassPost(int id, int classId, int humanized, const RezeEzHumanClassRecord* rec) {
    if (!CanExec(g_fwds.selectHClassPost) || !rec) return;
    g_amxx.executeForward(
        g_fwds.selectHClassPost, id, classId, humanized ? 1 : 0,
        rec->name, rec->desc, rec->model,
        static_cast<double>(rec->health), static_cast<double>(rec->armor),
        rec->speedFactor ? 1 : 0, static_cast<double>(rec->speed),
        static_cast<double>(rec->gravity), rec->level);
}

int Cb_SelectZClassPre(int id, int classId, int infected, int inMenu, const RezeEzZombieClassRecord* rec) {
    if (!CanExec(g_fwds.selectZClassPre) || !rec) return kZeClassAvailable;
    return g_amxx.executeForward(
        g_fwds.selectZClassPre, id, classId, infected ? 1 : 0, inMenu ? 1 : 0,
        rec->name, rec->desc, rec->model, rec->melee,
        static_cast<double>(rec->health), static_cast<double>(rec->speed),
        static_cast<double>(rec->gravity), static_cast<double>(rec->knockback), rec->level);
}

void Cb_SelectZClassPost(int id, int classId, int infected, const RezeEzZombieClassRecord* rec) {
    if (!CanExec(g_fwds.selectZClassPost) || !rec) return;
    g_amxx.executeForward(
        g_fwds.selectZClassPost, id, classId, infected ? 1 : 0,
        rec->name, rec->desc, rec->model, rec->melee,
        static_cast<double>(rec->health), static_cast<double>(rec->speed),
        static_cast<double>(rec->gravity), static_cast<double>(rec->knockback), rec->level);
}

int Cb_GamemodeChosenPre(int gameId, int target, int skipCheck) {
    return CanExec(g_fwds.gamemodeChosenPre)
               ? g_amxx.executeForward(g_fwds.gamemodeChosenPre, gameId, target, skipCheck ? 1 : 0)
               : kZeContinue;
}

void Cb_GamemodeChosen(int gameId, int target) {
    if (CanExec(g_fwds.gamemodeChosen)) {
        g_amxx.executeForward(g_fwds.gamemodeChosen, gameId, target);
    }
}

void Cb_SyncXVars(const RezeEzXVars* xv) {
    if (!xv || !CanExec(g_fwds.syncXVarsSp)) return;
    g_amxx.executeForward(
        g_fwds.syncXVarsSp,
        xv->roundNum, xv->roundTime, xv->fixSpawn, xv->gameStarted,
        xv->gameChosen, xv->respawnAsZombie, xv->updateAvailable,
        xv->blockInfectEff, xv->sky3dEnt, xv->freezeZombie,
        xv->weaponsDisabled, xv->maxItems, xv->itemsDisabled, xv->numGames);
}

} // namespace

void RegisterAllForwards() {
    if (!g_amxx.registerForward) return;
    auto reg = g_amxx.registerForward;

    g_fwds.gameStartedPre = reg("ze_game_started_pre", ET_CONTINUE, FP_DONE);
    g_fwds.gameStarted = reg("ze_game_started", ET_IGNORE, FP_DONE);
    g_fwds.userHumanizedPre = reg("ze_user_humanized_pre", ET_CONTINUE, FP_CELL, FP_DONE);
    g_fwds.userHumanized = reg("ze_user_humanized", ET_IGNORE, FP_CELL, FP_DONE);
    g_fwds.userInfectedPre = reg("ze_user_infected_pre", ET_CONTINUE, FP_CELL, FP_CELL, FP_FLOAT, FP_DONE);
    g_fwds.userInfected = reg("ze_user_infected", ET_IGNORE, FP_CELL, FP_CELL, FP_DONE);
    g_fwds.userInfectedEx = reg("ze_user_infected_ex", ET_IGNORE, FP_CELL, FP_CELL, FP_CELL, FP_DONE);
    g_fwds.userSpawnPost = reg("ze_user_spawn_post", ET_IGNORE, FP_CELL, FP_DONE);
    g_fwds.userKilledPost = reg("ze_user_killed_post", ET_IGNORE, FP_CELL, FP_CELL, FP_CELL, FP_DONE);
    g_fwds.userLastHuman = reg("ze_user_last_human", ET_IGNORE, FP_CELL, FP_DONE);
    g_fwds.userLastZombie = reg("ze_user_last_zombie", ET_IGNORE, FP_CELL, FP_DONE);
    g_fwds.userAuthorized = reg("ze_user_authorized", ET_IGNORE, FP_CELL, FP_STRING, FP_CELL, FP_CELL, FP_FLOAT, FP_DONE);
    g_fwds.userNameChanged = reg("ze_user_namechanged", ET_IGNORE, FP_CELL, FP_STRING, FP_STRING, FP_DONE);
    g_fwds.userDisconnected = reg("ze_user_disconnected", ET_CONTINUE, FP_CELL, FP_DONE);
    g_fwds.roundEnd = reg("ze_roundend", ET_IGNORE, FP_CELL, FP_DONE);

    g_fwds.frostFreezeStart = reg("ze_frost_freeze_start", ET_CONTINUE, FP_CELL, FP_DONE);
    g_fwds.frostFreezeEnd = reg("ze_frost_freeze_end", ET_CONTINUE, FP_CELL, FP_DONE);
    g_fwds.fireBurnStart = reg("ze_fire_burn_start", ET_CONTINUE, FP_CELL, FP_DONE);
    g_fwds.fireBurnEnd = reg("ze_fire_burn_end", ET_CONTINUE, FP_CELL, FP_DONE);
    g_fwds.resZombieSound = reg("ze_res_fw_zombie_sound", ET_CONTINUE, FP_CELL, FP_CELL, FP_ARRAY, FP_DONE);
    g_fwds.zombieAppear = reg("ze_zombie_appear", ET_IGNORE, FP_ARRAY, FP_CELL, FP_DONE);
    g_fwds.zombieRelease = reg("ze_zombie_release", ET_IGNORE, FP_DONE);
    g_fwds.grenadeExploded = reg("ze_grenade_exploded", ET_IGNORE, FP_CELL, FP_CELL, FP_ARRAY, FP_DONE);
    g_fwds.takeKnockback = reg("ze_take_knockback", ET_CONTINUE, FP_CELL, FP_CELL, FP_ARRAY, FP_DONE);

    g_fwds.selectItemPre = reg("ze_select_item_pre", ET_CONTINUE, FP_CELL, FP_CELL, FP_CELL, FP_CELL, FP_DONE);
    g_fwds.selectItemPost = reg("ze_select_item_post", ET_IGNORE, FP_CELL, FP_CELL, FP_CELL, FP_DONE);

    g_fwds.selectHClassPre = reg("ze_select_hclass_pre", ET_CONTINUE,
        FP_CELL, FP_CELL, FP_CELL, FP_CELL, FP_STRING, FP_STRING, FP_STRING,
        FP_FLOAT, FP_FLOAT, FP_CELL, FP_FLOAT, FP_FLOAT, FP_CELL, FP_DONE);
    g_fwds.selectHClassPost = reg("ze_select_hclass_post", ET_IGNORE,
        FP_CELL, FP_CELL, FP_CELL, FP_STRING, FP_STRING, FP_STRING,
        FP_FLOAT, FP_FLOAT, FP_CELL, FP_FLOAT, FP_FLOAT, FP_CELL, FP_DONE);

    g_fwds.selectZClassPre = reg("ze_select_zclass_pre", ET_CONTINUE,
        FP_CELL, FP_CELL, FP_CELL, FP_CELL, FP_STRING, FP_STRING, FP_STRING, FP_STRING,
        FP_FLOAT, FP_FLOAT, FP_FLOAT, FP_FLOAT, FP_CELL, FP_DONE);
    g_fwds.selectZClassPost = reg("ze_select_zclass_post", ET_IGNORE,
        FP_CELL, FP_CELL, FP_CELL, FP_STRING, FP_STRING, FP_STRING, FP_STRING,
        FP_FLOAT, FP_FLOAT, FP_FLOAT, FP_FLOAT, FP_CELL, FP_DONE);

    g_fwds.gamemodeChosenPre = reg("ze_gamemode_chosen_pre", ET_CONTINUE, FP_CELL, FP_CELL, FP_CELL, FP_DONE);
    g_fwds.gamemodeChosen = reg("ze_gamemode_chosen", ET_IGNORE, FP_CELL, FP_CELL, FP_DONE);

    g_fwds.legacyFirePre = reg("ze_fire_pre", ET_CONTINUE, FP_CELL, FP_DONE);
    g_fwds.legacyFrostPre = reg("ze_frost_pre", ET_CONTINUE, FP_CELL, FP_DONE);
    g_fwds.legacyFrostUnfreeze = reg("ze_frost_unfreeze", ET_IGNORE, FP_CELL, FP_DONE);
    g_fwds.legacyPlayerDisconnect = reg("ze_player_disconnect", ET_CONTINUE, FP_CELL, FP_DONE);
}

void ClearAllForwards() {
    g_fwds = ForwardHandles{};
}

void BindXVarSyncForward() {
    UnbindXVarSyncForward();
    if (!g_amxx.findAmxScriptByName || !g_amxx.getAmxScript || !g_amxx.registerSpForwardByName) return;
    int scriptIdx = g_amxx.findAmxScriptByName("reze_ez_xvars.amxx");
    if (scriptIdx < 0) scriptIdx = g_amxx.findAmxScriptByName("reze_ez_xvars");
    if (scriptIdx < 0) return;
    AMX* amx = g_amxx.getAmxScript(scriptIdx);
    if (!amx) return;
    g_fwds.syncXVarsSp = g_amxx.registerSpForwardByName(
        amx, "_reze_ez_sync_xvars",
        FP_CELL, FP_CELL, FP_CELL, FP_CELL, FP_CELL, FP_CELL, FP_CELL,
        FP_CELL, FP_CELL, FP_CELL, FP_CELL, FP_CELL, FP_CELL, FP_CELL, FP_DONE);
}

void UnbindXVarSyncForward() {
    if (g_fwds.syncXVarsSp >= 0 && g_amxx.unregisterSpForward) {
        g_amxx.unregisterSpForward(g_fwds.syncXVarsSp);
    }
    g_fwds.syncXVarsSp = -1;
}

void FillBridgeCallbacks(RezeEzBridgeCallbacks& out) {
    out = RezeEzBridgeCallbacks{};
    out.abiVersion = kRezeEzCompatAbiVersion;
    out.fwd_game_started_pre = &Cb_GameStartedPre;
    out.fwd_game_started = &Cb_GameStarted;
    out.fwd_user_humanized_pre = &Cb_UserHumanizedPre;
    out.fwd_user_humanized = &Cb_UserHumanized;
    out.fwd_user_infected_pre = &Cb_UserInfectedPre;
    out.fwd_user_infected = &Cb_UserInfected;
    out.fwd_user_infected_ex = &Cb_UserInfectedEx;
    out.fwd_user_spawn_post = &Cb_UserSpawnPost;
    out.fwd_user_killed_post = &Cb_UserKilledPost;
    out.fwd_user_last_human = &Cb_UserLastHuman;
    out.fwd_user_last_zombie = &Cb_UserLastZombie;
    out.fwd_user_authorized = &Cb_UserAuthorized;
    out.fwd_user_namechanged = &Cb_UserNameChanged;
    out.fwd_user_disconnected = &Cb_UserDisconnected;
    out.fwd_roundend = &Cb_RoundEnd;
    out.fwd_frost_freeze_start = &Cb_FrostFreezeStart;
    out.fwd_frost_freeze_end = &Cb_FrostFreezeEnd;
    out.fwd_fire_burn_start = &Cb_FireBurnStart;
    out.fwd_fire_burn_end = &Cb_FireBurnEnd;
    out.fwd_res_zombie_sound = &Cb_ResZombieSound;
    out.fwd_zombie_appear = &Cb_ZombieAppear;
    out.fwd_zombie_release = &Cb_ZombieRelease;
    out.fwd_grenade_exploded = &Cb_GrenadeExploded;
    out.fwd_take_knockback = &Cb_TakeKnockback;
    out.fwd_select_item_pre = &Cb_SelectItemPre;
    out.fwd_select_item_post = &Cb_SelectItemPost;
    out.fwd_select_hclass_pre = &Cb_SelectHClassPre;
    out.fwd_select_hclass_post = &Cb_SelectHClassPost;
    out.fwd_select_zclass_pre = &Cb_SelectZClassPre;
    out.fwd_select_zclass_post = &Cb_SelectZClassPost;
    out.fwd_gamemode_chosen_pre = &Cb_GamemodeChosenPre;
    out.fwd_gamemode_chosen = &Cb_GamemodeChosen;
    out.sync_xvars = &Cb_SyncXVars;
}

} // namespace reze::ez_amxx

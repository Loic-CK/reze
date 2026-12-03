#pragma once

#include <cstdint>

// ============================================================================
// ReZE Native <-> Escapers-Zone AMX Mod X Compatibility ABI (v1)
//
// Shared pure-C binary interface between:
//   - Host:   reze_mm_i386.so        (exports `Reze_GetEzCompatHost`)
//   - Bridge: reze_ez_amxx_i386.so   (AMX Mod X module loaded in coexistence)
//
// All calls run synchronously on the HLDS main thread inside the same process.
// ============================================================================

constexpr int kRezeEzCompatAbiVersion = 1;
constexpr int kRezeEzMaxPlayers = 32;
constexpr int kRezeEzMaxWeapons = 32;
constexpr int kRezeEzMaxItems = 128;
constexpr int kRezeEzMaxClasses = 128;
constexpr int kRezeEzMaxGamemodes = 64;
constexpr int kRezeEzMaxNameLen = 64;
constexpr int kRezeEzMaxDescLen = 128;
constexpr int kRezeEzMaxPathLen = 128;

// Escapers-Zone return/status constants (matching ze_core_const.inc / ze_class_const.inc / ze_gamemodes_const.inc)
constexpr int kZeContinue = 0;
constexpr int kZeStop = 1;
constexpr int kZeBreak = 2;

constexpr int kZeTeamUna = 0;
constexpr int kZeTeamZombie = 1;
constexpr int kZeTeamHuman = 2;
constexpr int kZeTeamSpectator = 3;

constexpr int kZeItemWrong = -1;
constexpr int kZeItemAvailable = 0;
constexpr int kZeItemUnavailable = 1;
constexpr int kZeItemDontShow = 2;

constexpr int kZeClassInvalid = -1;
constexpr int kZeClassAvailable = 0;
constexpr int kZeClassUnavailable = 1;
constexpr int kZeClassDontShow = 2;

constexpr int kZeGameInvalid = -1;
constexpr int kZeGameContinue = 0;
constexpr int kZeGameIgnore = 1;

constexpr int kZeMenuTextItem = 0;
constexpr int kZeMenuTextHClass = 1;
constexpr int kZeMenuTextZClass = 2;

struct RezeEzItemRecord {
    char name[kRezeEzMaxNameLen];
    int cost;
    int limit;
    int level;
    int globalLimit;
    int vipFlags;
};

struct RezeEzHumanClassRecord {
    char name[kRezeEzMaxNameLen];
    char desc[kRezeEzMaxDescLen];
    char model[kRezeEzMaxNameLen];
    float health;
    float armor;
    int speedFactor;
    float speed;
    float gravity;
    int level;
};

struct RezeEzZombieClassRecord {
    char name[kRezeEzMaxNameLen];
    char desc[kRezeEzMaxDescLen];
    char model[kRezeEzMaxNameLen];
    char melee[kRezeEzMaxPathLen];
    float health;
    float speed;
    float gravity;
    float knockback;
    int level;
};

struct RezeEzXVars {
    int roundNum;
    int roundTime;
    int fixSpawn;
    int gameStarted;
    int gameChosen;
    int respawnAsZombie;
    int updateAvailable;
    int blockInfectEff;
    int sky3dEnt;
    int freezeZombie;
    int weaponsDisabled;
    int maxItems;
    int itemsDisabled;
    int numGames;
};

// Callbacks provided by reze_ez_amxx_i386.so -> called synchronously by reze_mm_i386.so
struct RezeEzBridgeCallbacks {
    int abiVersion;

    // Core forwards
    int (*fwd_game_started_pre)();
    void (*fwd_game_started)();
    int (*fwd_user_humanized_pre)(int id);
    void (*fwd_user_humanized)(int id);
    int (*fwd_user_infected_pre)(int victim, int infector, float damage);
    void (*fwd_user_infected)(int victim, int infector);
    void (*fwd_user_infected_ex)(int victim, int infector, int headshot);
    void (*fwd_user_spawn_post)(int id);
    void (*fwd_user_killed_post)(int victim, int attacker, int gibs);
    void (*fwd_user_last_human)(int id);
    void (*fwd_user_last_zombie)(int id);
    void (*fwd_user_authorized)(int id, const char* authid, int clientType, int unauthorized, float authTime);
    void (*fwd_user_namechanged)(int id, const char* newName, const char* oldName);
    int (*fwd_user_disconnected)(int id);
    void (*fwd_roundend)(int winTeam);

    // Status / Grenade / Combat / Sound forwards
    int (*fwd_frost_freeze_start)(int id);
    int (*fwd_frost_freeze_end)(int id);
    int (*fwd_fire_burn_start)(int id);
    int (*fwd_fire_burn_end)(int id);
    int (*fwd_res_zombie_sound)(int id, int sndType, char* soundBuf, int soundBufLen);
    void (*fwd_zombie_appear)(const int* zombies, int count);
    void (*fwd_zombie_release)();
    void (*fwd_grenade_exploded)(int ent, int nadeType, const float origin[3]);
    int (*fwd_take_knockback)(int victim, int attacker, float speed[3]);

    // Items / Classes / Gamemodes forwards
    int (*fwd_select_item_pre)(int id, int itemId, int ignoreCost, int inMenu);
    void (*fwd_select_item_post)(int id, int itemId, int ignoreCost);

    int (*fwd_select_hclass_pre)(int id, int classId, int humanized, int inMenu,
                                 const RezeEzHumanClassRecord* rec);
    void (*fwd_select_hclass_post)(int id, int classId, int humanized,
                                   const RezeEzHumanClassRecord* rec);

    int (*fwd_select_zclass_pre)(int id, int classId, int infected, int inMenu,
                                 const RezeEzZombieClassRecord* rec);
    void (*fwd_select_zclass_post)(int id, int classId, int infected,
                                   const RezeEzZombieClassRecord* rec);

    int (*fwd_gamemode_chosen_pre)(int gameId, int target, int skipCheck);
    void (*fwd_gamemode_chosen)(int gameId, int target);

    // XVar mirror sync into optional reze_ez_xvars.amxx pubvars
    void (*sync_xvars)(const RezeEzXVars* xvars);
};

// Host API exported by reze_mm_i386.so -> called synchronously by reze_ez_amxx_i386.so
struct RezeEzCompatHostApi {
    int abiVersion;

    // Lifecycle
    int (*attach_bridge)(const RezeEzBridgeCallbacks* cbs);
    void (*detach_bridge)();
    void (*on_amxx_plugins_loaded)();
    void (*on_amxx_plugins_unloaded)();

    // Generic synchronous JSON-free typed action bridge for live game-state operations
    // op: e.g. "is_zombie", "set_human", "set_zombie", "get_coins", "set_coins", ...
    int (*call_int)(const char* op, int p1, int p2, int p3, float f1, const char* s1);
    float (*call_float)(const char* op, int p1, int p2, float f1, const char* s1);
    int (*call_string)(const char* op, int p1, int p2, const char* s1, char* outBuf, int outLen);

    // Canonical registry operations (safe before QuickJS boots during plugin_precache)
    int (*item_register)(const char* name, int cost, int limit, int level, int glimit);
    int (*item_is_valid)(int itemId);
    int (*item_get_index)(const char* name);
    int (*item_get_info)(int itemId, RezeEzItemRecord* outRec);
    int (*item_set_name)(int itemId, const char* name);
    int (*item_set_field)(int itemId, int field, int value); // 0=cost,1=limit,2=level,3=glimit,4=vipFlags
    int (*item_get_purchases)(int playerId);
    int (*item_set_purchases)(int playerId, int value, int add);

    int (*hclass_register)(const RezeEzHumanClassRecord* rec);
    int (*hclass_is_valid)(int classId);
    int (*hclass_get_index)(const char* name);
    int (*hclass_get_info)(int classId, RezeEzHumanClassRecord* outRec);
    int (*hclass_set_str)(int classId, int field, const char* val); // 0=name,1=desc
    int (*hclass_set_num)(int classId, int field, float val);       // 0=hp,1=armor,2=sf,3=spd,4=grav,5=lvl

    int (*zclass_register)(const RezeEzZombieClassRecord* rec);
    int (*zclass_is_valid)(int classId);
    int (*zclass_get_index)(const char* name);
    int (*zclass_get_info)(int classId, RezeEzZombieClassRecord* outRec);
    int (*zclass_set_str)(int classId, int field, const char* val); // 0=name,1=desc
    int (*zclass_set_num)(int classId, int field, float val);       // 0=hp,1=spd,2=grav,3=kb,4=lvl

    int (*gamemode_register)(const char* name);
    int (*gamemode_is_valid)(int gameId);
    int (*gamemode_get_index)(const char* name);
    int (*gamemode_get_name)(int gameId, char* outBuf, int outLen);
    int (*gamemode_get_count)();
    int (*gamemode_set_default)(int gameId);
    int (*gamemode_get_current)();
    int (*gamemode_get_next)();
    int (*gamemode_set_next)(int gameId);

    // Menu additional text accumulator (used inside ze_select_*_pre during menu build)
    int (*menu_add_text)(int kind, const char* text);

    // Weapon view/world models API (applied natively in DefaultDeploy)
    int (*weapon_model_set)(int playerId, int weaponId, int isWorldModel, const char* model);
    int (*weapon_model_remove)(int playerId, int weaponId, int isWorldModel);

    // Ambience registry
    int (*ambience_register)(const char* modeName, const char* soundPath, int lengthSec);
    int (*ambience_play_by_handle)(int handle, int loop);
    int (*ambience_play_by_name)(const char* modeName, int loop);
};

using RezeGetEzCompatHostFn = const RezeEzCompatHostApi* (*)(int abiVersion);

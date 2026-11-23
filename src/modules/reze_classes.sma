/**
 * ReZE Classes, Composable Stat Modifiers & Batched Model Queue
 *
 * Pure ReAPI 5.29 + AMX Mod X 1.10 (zero fakemeta/cstrike/fun/hamsandwich).
 * Implements all natives and forwards declared in src/include/reze_classes.inc.
 */

#include <amxmodx>
#include <amxmisc>
#include <json>
#include <reapi>
#include <reze_const>
#include <reze_core>
#include <reze_config>

#pragma semicolon 1

#define PLUGIN_NAME     "ReZE Classes & Stat Modifiers"
#define PLUGIN_VERSION  REZE_VERSION_STR
#define PLUGIN_AUTHOR   "ReZE Team"

#define STAT_EPSILON    0.0001
#define MAX_BATCH_CAP   8
#define DEFAULT_BATCH   3

/**
 * Class definition stored in g_aClasses
 */
enum _:ClassData
{
	Class_Key[REZE_MAX_KEY_LEN],
	Class_Name[REZE_MAX_NAME_LEN],
	Class_Desc[REZE_MAX_DESC_LEN],
	RezeTeam:Class_Team,
	RezeRole:Class_Role,
	Float:Class_Health,
	Float:Class_Armor,
	Float:Class_Speed,
	Float:Class_Gravity,
	Float:Class_KnockbackRes,
	Float:Class_DamageMult,
	Class_Model[REZE_MAX_MODEL_LEN],
	Class_ClawVModel[REZE_MAX_PATH_LEN],
	Class_ClawPModel[REZE_MAX_PATH_LEN],
	Class_Flags
};

/**
 * Composable stat modifier slot (fixed pool per player, zero runtime heap allocs)
 */
enum _:StatModSlot
{
	bool:Mod_Active,
	RezeStatType:Mod_Stat,
	Mod_SourceKey[REZE_MAX_KEY_LEN],
	RezeModOp:Mod_Op,
	Float:Mod_Value,
	Float:Mod_ExpireTime,
	Mod_Priority
};

/**
 * Batched model switch queue slot per player (SVC_BAD prevention)
 */
enum _:ModelQueueSlot
{
	bool:MQ_Pending,
	bool:MQ_Reset,
	bool:MQ_UpdateIndex,
	MQ_Model[REZE_MAX_MODEL_LEN]
};

// Class registry
new Array:g_aClasses;
new Trie:g_tClassKeyMap;
new Trie:g_tPrecachedModels;
new bool:g_bPrecaching = false;

// Player class state
new g_iPlayerClass[MAX_PLAYERS + 1];
new g_iPlayerNextClass[MAX_PLAYERS + 1][RezeTeam];
new bool:g_bClassSwitchedThisRound[MAX_PLAYERS + 1];

// Composable stat modifier pools & cached effective stats (O(1) read)
new g_eModifiers[MAX_PLAYERS + 1][REZE_MAX_MODIFIERS][StatModSlot];
new g_iPlayerModCount[MAX_PLAYERS + 1];
new Float:g_flEffectiveStat[MAX_PLAYERS + 1][(_:REZE_STAT_COUNT) + 0];

// Batched model queue state
new g_eModelQueue[MAX_PLAYERS + 1][ModelQueueSlot];
new g_iModelQueueCursor = 1;
new g_iModelBatchPerTick = DEFAULT_BATCH;

// Human-only double-jump & manual fast-bhop config + per-player movement state
new bool:g_bHumanDoubleJump = true;
new Float:g_flDoubleJumpVel = 285.0;
new g_iDoubleJumpMaxAir = 1;
new g_iAirJumps[MAX_PLAYERS + 1];

new g_iAirAccelerate = 100;
new bool:g_bFastBhop = true;
new bool:g_bNoJumpSlowdown = true;
new Float:g_flBhopMaxSpeed = 450.0;
new bool:g_bDidGroundJump[MAX_PLAYERS + 1];
new Float:g_vecPreJumpVel[MAX_PLAYERS + 1][2];

new g_pCvarAirAccelerate;
new g_pCvarMaxSpeed;
new g_pCvarAutoBhop;
new g_pCvarEnableBhop;

// Menu context per player
new RezeTeam:g_iMenuTeam[MAX_PLAYERS + 1];

// Forwards
new g_fwClassSelectPre;
new g_fwClassApplied;
new g_fwStatChanged;
new g_fwModifierExpired;

// Stock CS 1.6 player models guaranteed to exist on vanilla installations
new const g_szStockModels[][] =
{
	"urban",
	"gsg9",
	"sas",
	"gign",
	"spetsnaz",
	"terror",
	"leet",
	"arctic",
	"guerilla",
	"militia",
	"vip"
};

/**
 * ============================================================================
 * Plugin Lifecycle & Registration
 * ============================================================================
 */

public plugin_natives()
{
	register_library(REZE_LIB_CLASSES);

	// Class Registry & Player Class API
	register_native("reze_class_register",      "Native_ClassRegister");
	register_native("reze_class_find",          "Native_ClassFind");
	register_native("reze_class_get_count",     "Native_ClassGetCount");
	register_native("reze_class_get_key",       "Native_ClassGetKey");
	register_native("reze_class_get_name",      "Native_ClassGetName");
	register_native("reze_class_get_desc",      "Native_ClassGetDesc");
	register_native("reze_class_get_team",      "Native_ClassGetTeam");
	register_native("reze_class_get_role",      "Native_ClassGetRole");
	register_native("reze_class_get_base_stat", "Native_ClassGetBaseStat");
	register_native("reze_class_get_player",    "Native_ClassGetPlayer");
	register_native("reze_class_get_next",      "Native_ClassGetNext");
	register_native("reze_class_set_player",    "Native_ClassSetPlayer");
	register_native("reze_class_set_next",      "Native_ClassSetNext");
	register_native("reze_class_apply",         "Native_ClassApply");

	// Safe Batched Model Queue
	register_native("reze_model_queue_set",     "Native_ModelQueueSet");
	register_native("reze_model_queue_reset",   "Native_ModelQueueReset");

	// Composable Stat Modifiers / Buffs API
	register_native("reze_stat_add_modifier",    "Native_StatAddModifier");
	register_native("reze_stat_remove_modifier", "Native_StatRemoveModifier");
	register_native("reze_stat_clear_source",    "Native_StatClearSource");
	register_native("reze_stat_clear_all",       "Native_StatClearAll");
	register_native("reze_stat_has_modifier",    "Native_StatHasModifier");
	register_native("reze_stat_get_effective",   "Native_StatGetEffective");
	register_native("reze_stat_recompute",       "Native_StatRecompute");

	EnsureStorageInitialized();
}

public plugin_precache()
{
	EnsureStorageInitialized();
	g_bPrecaching = true;

	LoadClassesFromJson(false);
	EnsureFallbackClasses();
}

public plugin_init()
{
	register_plugin(PLUGIN_NAME, PLUGIN_VERSION, PLUGIN_AUTHOR);
	g_bPrecaching = false;

	// Create public forwards
	g_fwClassSelectPre  = CreateMultiForward("reze_fw_class_select_pre",  ET_CONTINUE, FP_CELL, FP_CELL);
	g_fwClassApplied    = CreateMultiForward("reze_fw_class_applied",     ET_IGNORE,   FP_CELL, FP_CELL);
	g_fwStatChanged     = CreateMultiForward("reze_fw_stat_changed",      ET_IGNORE,   FP_CELL, FP_CELL, FP_FLOAT);
	g_fwModifierExpired = CreateMultiForward("reze_fw_modifier_expired",  ET_IGNORE,   FP_CELL, FP_CELL, FP_STRING);

	// ReAPI hooks
	RegisterHookChain(RG_CBasePlayer_ResetMaxSpeed,       "HC_ResetMaxSpeed_Post",       true);
	RegisterHookChain(RG_CBasePlayerWeapon_DefaultDeploy, "HC_WeaponDefaultDeploy_Post", true);
	RegisterHookChain(RG_CSGameRules_CanHavePlayerItem,   "HC_CanHavePlayerItem_Pre",    false);
	RegisterHookChain(RG_CBasePlayer_HasRestrictItem,     "HC_HasRestrictItem_Pre",      false);
	RegisterHookChain(RG_PM_Jump,                         "HC_PM_Jump_Pre",              false);
	RegisterHookChain(RG_PM_Jump,                         "HC_PM_Jump_Post",             true);

	// Cache engine/ReGameDLL movement cvar pointers
	g_pCvarAirAccelerate = get_cvar_pointer("sv_airaccelerate");
	g_pCvarMaxSpeed      = get_cvar_pointer("sv_maxspeed");
	g_pCvarAutoBhop      = get_cvar_pointer("sv_autobunnyhopping");
	g_pCvarEnableBhop    = get_cvar_pointer("sv_enablebunnyhopping");

	// Chat & console class menus
	register_clcmd("say /class",       "Cmd_ClassMenu");
	register_clcmd("say_team /class",  "Cmd_ClassMenu");
	register_clcmd("say /zclass",      "Cmd_ZombieClassMenu");
	register_clcmd("say_team /zclass", "Cmd_ZombieClassMenu");
	register_clcmd("say /hclass",      "Cmd_HumanClassMenu");
	register_clcmd("say_team /hclass", "Cmd_HumanClassMenu");
	register_clcmd("reze_class",       "Cmd_ClassMenu");
	register_clcmd("reze_zclass",      "Cmd_ZombieClassMenu");
	register_clcmd("reze_hclass",      "Cmd_HumanClassMenu");

	// Initialize player state arrays
	for (new i = 1; i <= MAX_PLAYERS; i++)
	{
		ResetPlayerState(i, true);
	}

	RefreshConfigSettings();
}

public plugin_cfg()
{
	RefreshConfigSettings();
}

public plugin_end()
{
	if (g_aClasses != Invalid_Array)
	{
		ArrayDestroy(g_aClasses);
		g_aClasses = Invalid_Array;
	}
	if (g_tClassKeyMap != Invalid_Trie)
	{
		TrieDestroy(g_tClassKeyMap);
		g_tClassKeyMap = Invalid_Trie;
	}
	if (g_tPrecachedModels != Invalid_Trie)
	{
		TrieDestroy(g_tPrecachedModels);
		g_tPrecachedModels = Invalid_Trie;
	}
}

public client_putinserver(id)
{
	ResetPlayerState(id, true);
}

public client_disconnected(id)
{
	ResetPlayerState(id, true);
}

/**
 * ============================================================================
 * ReZE Core & Config Forwards
 * ============================================================================
 */

public reze_fw_config_reloaded(revision)
{
	#pragma unused revision

	RefreshConfigSettings();
	LoadClassesFromJson(true);
	EnsureFallbackClasses();

	// Recompute effective stats for all connected alive players
	for (new i = 1; i <= MaxClients; i++)
	{
		if (is_user_connected(i))
		{
			RecomputeAllStats(i, true);
		}
	}
}

public reze_fw_round_start(round_num)
{
	#pragma unused round_num

	ApplyMovementCvars();

	for (new i = 1; i <= MaxClients; i++)
	{
		g_iAirJumps[i] = 0;
		g_bClassSwitchedThisRound[i] = false;
		if (is_user_connected(i))
		{
			ClearAllModifiersInternal(i, false);
		}
	}
}

public reze_fw_player_spawn_post(id, RezeTeam:team)
{
	if (!reze_is_valid_player(id) || !is_user_alive(id))
	{
		return;
	}

	g_iAirJumps[id] = 0;
	new RezeRole:role = reze_get_player_role(id);
	AssignAndApplyClassForRole(id, team, role);
}

public reze_fw_infect_post(victim, attacker, RezeInfectReason:reason)
{
	#pragma unused attacker, reason

	if (!reze_is_valid_player(victim) || !is_user_alive(victim))
	{
		return;
	}

	g_iAirJumps[victim] = 0;

	// Clear stale human buffs/debuffs before assigning zombie class
	ClearAllModifiersInternal(victim, false);

	new RezeRole:role = reze_get_player_role(victim);
	AssignAndApplyClassForRole(victim, REZE_TEAM_ZOMBIE, role);
}

public reze_fw_humanize_post(id, RezeHumanReason:reason)
{
	#pragma unused reason

	if (!reze_is_valid_player(id) || !is_user_alive(id))
	{
		return;
	}

	g_iAirJumps[id] = 0;

	// Clear stale zombie buffs/debuffs before assigning human class
	ClearAllModifiersInternal(id, false);

	new RezeRole:role = reze_get_player_role(id);
	AssignAndApplyClassForRole(id, REZE_TEAM_HUMAN, role);
}

public reze_fw_tick_10hz(Float:gametime)
{
	// Re-apply movement cvars if server.cfg (mapchangecfgfile) executed after plugin_cfg()
	if (g_pCvarMaxSpeed && get_pcvar_num(g_pCvarMaxSpeed) != 900)
	{
		ApplyMovementCvars();
	}

	DrainModelQueue();
	ExpireTimedModifiers(gametime);
	ResetLandedAirJumps();
}

/**
 * ============================================================================
 * ReAPI Hooks
 * ============================================================================
 */

public HC_ResetMaxSpeed_Post(const id)
{
	if (!reze_is_valid_player(id) || !is_user_alive(id))
	{
		return HC_CONTINUE;
	}

	if (get_member_game(m_bFreezePeriod))
	{
		return HC_CONTINUE;
	}

	new Float:flSpeed = GetEffectiveStat(id, REZE_STAT_SPEED);
	// GoldSrc treats maxspeed <= 0.0 as unbounded; clamp to 1.0 to freeze movement cleanly
	set_entvar(id, var_maxspeed, (flSpeed > 0.0) ? flSpeed : 1.0);
	set_entvar(id, var_gravity, GetEffectiveStat(id, REZE_STAT_GRAVITY));
	return HC_CONTINUE;
}

public HC_WeaponDefaultDeploy_Post(const this, szViewModel[], szWeaponModel[], iAnim, szAnimExt[], skiplocal)
{
	#pragma unused szViewModel, szWeaponModel, iAnim, szAnimExt, skiplocal

	if (is_nullent(this))
	{
		return HC_CONTINUE;
	}

	new id = get_member(this, m_pPlayer);
	if (!reze_is_valid_player(id) || !is_user_alive(id))
	{
		return HC_CONTINUE;
	}

	// Re-enforce effective class/modifier gravity so weapon switches never reset var_gravity to 1.0
	set_entvar(id, var_gravity, GetEffectiveStat(id, REZE_STAT_GRAVITY));

	new WeaponIdType:wpnId = get_member(this, m_iId);
	if (wpnId == WEAPON_KNIFE && reze_is_zombie(id))
	{
		ApplyZombieClawModels(id);
	}

	return HC_CONTINUE;
}

public HC_CanHavePlayerItem_Pre(const index, const item)
{
	if (!reze_is_valid_player(index) || is_nullent(item))
	{
		return HC_CONTINUE;
	}

	if (!reze_is_zombie(index))
	{
		return HC_CONTINUE;
	}

	new WeaponIdType:wpnId = get_member(item, m_iId);
	if (IsZombieAllowedWeapon(wpnId))
	{
		return HC_CONTINUE;
	}

	SetHookChainReturn(ATYPE_INTEGER, 0);
	return HC_SUPERCEDE;
}

public HC_HasRestrictItem_Pre(const id, ItemID:item, ItemRestType:type)
{
	#pragma unused type

	if (!reze_is_valid_player(id) || !reze_is_zombie(id))
	{
		return HC_CONTINUE;
	}

	if (IsZombieAllowedItem(item))
	{
		return HC_CONTINUE;
	}

	SetHookChainReturn(ATYPE_BOOL, true);
	return HC_SUPERCEDE;
}

public HC_PM_Jump_Pre(const id)
{
	if (!reze_is_valid_player(id))
	{
		return HC_CONTINUE;
	}

	g_bDidGroundJump[id] = false;

	if (!is_user_alive(id) || get_pmove(pm_dead) || get_pmove(pm_movetype) != MOVETYPE_WALK || get_pmove(pm_waterlevel) >= 2)
	{
		return HC_CONTINUE;
	}

	// Respect Countdown Hold (15s->10s) and Frost/First-Zombie freeze
	if ((get_pmove(pm_flags) & FL_FROZEN) || (get_entvar(id, var_flags) & FL_FROZEN) || Float:get_entvar(id, var_maxspeed) <= 2.0)
	{
		return HC_CONTINUE;
	}

	new iOldButtons = get_pmove(pm_oldbuttons);

	// Ground jump: reset air-jump counter, clear stamina slowdown, and capture pre-jump horizontal momentum
	if (get_pmove(pm_onground) != -1)
	{
		g_iAirJumps[id] = 0;

		// Manual bhop only: only act on a fresh +jump press (holding jump does not auto-jump)
		if (!(iOldButtons & IN_JUMP))
		{
			if (g_bNoJumpSlowdown)
			{
				set_pmove(pm_fuser2, 0.0);
			}

			if (g_bFastBhop || g_bNoJumpSlowdown)
			{
				new Float:vecPre[3];
				get_pmove(pm_velocity, vecPre);
				g_vecPreJumpVel[id][0] = vecPre[0];
				g_vecPreJumpVel[id][1] = vecPre[1];
				g_bDidGroundJump[id] = true;
			}
		}

		return HC_CONTINUE;
	}

	// Mid-air Double Jump: strictly Humans ONLY — zombies never double-jump
	if (!g_bHumanDoubleJump || g_iDoubleJumpMaxAir <= 0 || !reze_is_human(id))
	{
		return HC_CONTINUE;
	}

	// Trigger only on a fresh +jump press in mid-air
	if (iOldButtons & IN_JUMP)
	{
		return HC_CONTINUE;
	}

	if (g_iAirJumps[id] >= g_iDoubleJumpMaxAir)
	{
		return HC_CONTINUE;
	}

	new Float:vecVel[3];
	get_pmove(pm_velocity, vecVel);
	vecVel[2] = g_flDoubleJumpVel;
	set_pmove(pm_velocity, vecVel);
	set_pmove(pm_flFallVelocity, 0.0);
	set_pmove(pm_oldbuttons, iOldButtons | IN_JUMP);

	g_iAirJumps[id]++;
	return HC_SUPERCEDE;
}

public HC_PM_Jump_Post(const id)
{
	if (!reze_is_valid_player(id) || !g_bDidGroundJump[id])
	{
		return HC_CONTINUE;
	}

	g_bDidGroundJump[id] = false;

	// Only adjust if the ground jump actually took off (pm_onground became -1)
	if (get_pmove(pm_onground) != -1)
	{
		return HC_CONTINUE;
	}

	// Eliminate post-jump landing stamina penalty (PM_Jump writes fuser2 = 1315.789)
	if (g_bNoJumpSlowdown)
	{
		set_pmove(pm_fuser2, 0.0);
	}

	if (g_bFastBhop)
	{
		new Float:vecVel[3];
		get_pmove(pm_velocity, vecVel);

		new Float:flPreX  = g_vecPreJumpVel[id][0];
		new Float:flPreY  = g_vecPreJumpVel[id][1];
		new Float:flPre2D = floatsqroot(flPreX * flPreX + flPreY * flPreY);
		new Float:flCur2D = floatsqroot(vecVel[0] * vecVel[0] + vecVel[1] * vecVel[1]);

		// Restore horizontal momentum if PM_PreventMegaBunnyJumping clamped it
		if (flPre2D > flCur2D)
		{
			vecVel[0] = flPreX;
			vecVel[1] = flPreY;
			flCur2D   = flPre2D;
		}

		// Soft horizontal bhop speed cap (never clamping below player's effective running speed)
		if (g_flBhopMaxSpeed > 0.0)
		{
			new Float:flCap = floatmax(g_flBhopMaxSpeed, GetEffectiveStat(id, REZE_STAT_SPEED));
			if (flCur2D > flCap && flCur2D > 0.001)
			{
				new Float:flScale = flCap / flCur2D;
				vecVel[0] *= flScale;
				vecVel[1] *= flScale;
			}
		}

		set_pmove(pm_velocity, vecVel);
	}

	return HC_CONTINUE;
}

stock ResetLandedAirJumps()
{
	for (new id = 1; id <= MaxClients; id++)
	{
		if (g_iAirJumps[id] <= 0)
		{
			continue;
		}

		if (!is_user_alive(id) || (get_entvar(id, var_flags) & FL_ONGROUND))
		{
			g_iAirJumps[id] = 0;
		}
	}
}

/**
 * ============================================================================
 * Storage, Config & JSON Class Loading
 * ============================================================================
 */

stock EnsureStorageInitialized()
{
	if (g_aClasses == Invalid_Array)
	{
		g_aClasses = ArrayCreate(ClassData, 16);
	}
	if (g_tClassKeyMap == Invalid_Trie)
	{
		g_tClassKeyMap = TrieCreate();
	}
	if (g_tPrecachedModels == Invalid_Trie)
	{
		g_tPrecachedModels = TrieCreate();
	}
}

stock RefreshConfigSettings()
{
	if (reze_has_module(REZE_LIB_CONFIG))
	{
		g_iModelBatchPerTick = clamp(reze_cfg_get_int("classes.model_batch_per_tick", DEFAULT_BATCH), 1, MAX_BATCH_CAP);
		g_bHumanDoubleJump   = reze_cfg_get_bool("movement.human_double_jump", true);
		g_flDoubleJumpVel    = floatclamp(reze_cfg_get_float("movement.double_jump_velocity", 285.0), 100.0, 800.0);
		g_iDoubleJumpMaxAir  = clamp(reze_cfg_get_int("movement.double_jump_max_air", 1), 0, 10);
		g_iAirAccelerate     = clamp(reze_cfg_get_int("movement.air_accelerate", 100), 10, 1000);
		g_bFastBhop          = reze_cfg_get_bool("movement.fast_bhop", true);
		g_bNoJumpSlowdown    = reze_cfg_get_bool("movement.no_jump_slowdown", true);
		g_flBhopMaxSpeed     = floatmax(0.0, reze_cfg_get_float("movement.bhop_max_speed", 450.0));
	}
	else
	{
		g_iModelBatchPerTick = DEFAULT_BATCH;
		g_bHumanDoubleJump   = true;
		g_flDoubleJumpVel    = 285.0;
		g_iDoubleJumpMaxAir  = 1;
		g_iAirAccelerate     = 100;
		g_bFastBhop          = true;
		g_bNoJumpSlowdown    = true;
		g_flBhopMaxSpeed     = 450.0;
	}

	ApplyMovementCvars();
}

stock ApplyMovementCvars()
{
	if (g_pCvarAirAccelerate)
	{
		set_pcvar_num(g_pCvarAirAccelerate, g_iAirAccelerate);
	}
	if (g_pCvarMaxSpeed)
	{
		set_pcvar_num(g_pCvarMaxSpeed, 900);
	}
	// Strictly manual bhop: never enable sv_autobunnyhopping
	if (g_pCvarAutoBhop)
	{
		set_pcvar_num(g_pCvarAutoBhop, 0);
	}
	if (g_pCvarEnableBhop)
	{
		set_pcvar_num(g_pCvarEnableBhop, g_bFastBhop ? 1 : 0);
	}
}

stock LoadClassesFromJson(bool:is_reload)
{
	new szConfigDir[REZE_MAX_PATH_LEN];
	new szFilePath[REZE_MAX_PATH_LEN * 2];
	get_configsdir(szConfigDir, charsmax(szConfigDir));
	formatex(szFilePath, charsmax(szFilePath), "%s/reze/classes.json", szConfigDir);

	if (!file_exists(szFilePath))
	{
		if (!is_reload)
		{
			log_amx("[ReZE Classes] '%s' not found; using built-in stock-model fallback classes.", szFilePath);
		}
		return;
	}

	new JSON:jRoot = json_parse(szFilePath, true, true);
	if (jRoot == Invalid_JSON)
	{
		log_amx("[ReZE Classes] ERROR: Failed to parse '%s'; falling back to defaults.", szFilePath);
		return;
	}

	if (json_is_array(jRoot))
	{
		ParseClassArray(jRoot, REZE_TEAM_NONE, REZE_ROLE_NONE);
	}
	else if (json_is_object(jRoot))
	{
		if (json_object_has_value(jRoot, "classes", JSONArray))
		{
			new JSON:jArr = json_object_get_value(jRoot, "classes");
			if (jArr != Invalid_JSON)
			{
				ParseClassArray(jArr, REZE_TEAM_NONE, REZE_ROLE_NONE);
				json_free(jArr);
			}
		}

		ParseOptionalSection(jRoot, "humans",        REZE_TEAM_HUMAN,  REZE_ROLE_HUMAN);
		ParseOptionalSection(jRoot, "heroes",        REZE_TEAM_HUMAN,  REZE_ROLE_HERO);
		ParseOptionalSection(jRoot, "zombies",       REZE_TEAM_ZOMBIE, REZE_ROLE_ZOMBIE);
		ParseOptionalSection(jRoot, "first_zombies", REZE_TEAM_ZOMBIE, REZE_ROLE_FIRST_ZOMBIE);
		ParseOptionalSection(jRoot, "bosses",        REZE_TEAM_ZOMBIE, REZE_ROLE_BOSS);
	}

	json_free(jRoot);
}

stock ParseOptionalSection(const JSON:jRoot, const section[], RezeTeam:defTeam, RezeRole:defRole)
{
	if (!json_object_has_value(jRoot, section, JSONArray))
	{
		return;
	}

	new JSON:jArr = json_object_get_value(jRoot, section);
	if (jArr != Invalid_JSON)
	{
		ParseClassArray(jArr, defTeam, defRole);
		json_free(jArr);
	}
}

stock ParseClassArray(const JSON:jArr, RezeTeam:defTeam, RezeRole:defRole)
{
	new count = json_array_get_count(jArr);
	for (new i = 0; i < count; i++)
	{
		new JSON:jObj = json_array_get_value(jArr, i);
		if (jObj == Invalid_JSON)
		{
			continue;
		}

		if (json_is_object(jObj))
		{
			ParseSingleClassObject(jObj, defTeam, defRole);
		}

		json_free(jObj);
	}
}

stock ParseSingleClassObject(const JSON:jObj, RezeTeam:defTeam, RezeRole:defRole)
{
	new szKey[REZE_MAX_KEY_LEN];
	if (!JsonGetStringAny(jObj, szKey, charsmax(szKey), "key", "id"))
	{
		return;
	}

	new szName[REZE_MAX_NAME_LEN];
	if (!JsonGetStringAny(jObj, szName, charsmax(szName), "name", "display_name"))
	{
		copy(szName, charsmax(szName), szKey);
	}

	new szDesc[REZE_MAX_DESC_LEN];
	JsonGetStringAny(jObj, szDesc, charsmax(szDesc), "desc", "description");

	new RezeTeam:team = ParseTeamField(jObj, defTeam);
	new RezeRole:role = ParseRoleField(jObj, defRole, team);
	if (team == REZE_TEAM_NONE)
	{
		team = (role == REZE_ROLE_HUMAN || role == REZE_ROLE_HERO) ? REZE_TEAM_HUMAN : REZE_TEAM_ZOMBIE;
	}
	if (role == REZE_ROLE_NONE)
	{
		role = (team == REZE_TEAM_HUMAN) ? REZE_ROLE_HUMAN : REZE_ROLE_ZOMBIE;
	}

	new Float:flDefHp = (team == REZE_TEAM_HUMAN) ? 100.0 : 20000.0;
	new Float:flDefArmor = 0.0;
	new Float:flDefGrav = (team == REZE_TEAM_HUMAN) ? 1.0 : 0.62;
	new Float:flHealth = JsonGetFloatAny(jObj, flDefHp, "health", "hp", "max_health");
	new Float:flArmor  = JsonGetFloatAny(jObj, flDefArmor, "armor", "kevlar", "");
	new Float:flSpeed  = JsonGetFloatAny(jObj, 250.0, "speed", "maxspeed", "");
	new Float:flGrav   = JsonGetFloatAny(jObj, flDefGrav, "gravity", "grav", "");
	new Float:flKbRes  = JsonGetFloatAny(jObj, 1.0, "knockback_res", "knockback_resist", "knockback");
	new Float:flDmg    = JsonGetFloatAny(jObj, 1.0, "damage_mult", "damage", "damage_dealt");

	new szModel[REZE_MAX_MODEL_LEN];
	JsonGetStringAny(jObj, szModel, charsmax(szModel), "model", "player_model");

	new szVModel[REZE_MAX_PATH_LEN];
	JsonGetStringAny(jObj, szVModel, charsmax(szVModel), "claw_vmodel", "viewmodel");
	if (szVModel[0] == EOS)
	{
		JsonGetStringAny(jObj, szVModel, charsmax(szVModel), "v_model", "vmodel");
	}
	if (szVModel[0] == EOS)
	{
		JsonGetStringAny(jObj, szVModel, charsmax(szVModel), "claw_model", "");
	}

	new szPModel[REZE_MAX_PATH_LEN];
	JsonGetStringAny(jObj, szPModel, charsmax(szPModel), "claw_pmodel", "weaponmodel");
	if (szPModel[0] == EOS)
	{
		JsonGetStringAny(jObj, szPModel, charsmax(szPModel), "p_model", "pmodel");
	}

	new iFlags = 0;
	if (json_object_has_value(jObj, "flags", JSONString))
	{
		new szFlags[32];
		json_object_get_string(jObj, "flags", szFlags, charsmax(szFlags));
		if (szFlags[0] != EOS)
		{
			iFlags = read_flags(szFlags);
		}
	}
	else if (json_object_has_value(jObj, "flags", JSONNumber))
	{
		iFlags = json_object_get_number(jObj, "flags");
	}

	RegisterClassInternal(
		szKey, szName, szDesc, team, role,
		flHealth, flArmor, flSpeed, flGrav, flKbRes, flDmg,
		szModel, szVModel, szPModel, iFlags
	);
}

stock RezeTeam:ParseTeamField(const JSON:jObj, RezeTeam:fallback)
{
	if (json_object_has_value(jObj, "team", JSONString))
	{
		new szTeam[24];
		json_object_get_string(jObj, "team", szTeam, charsmax(szTeam));
		if (equali(szTeam, "human") || equali(szTeam, "humans") || equali(szTeam, "ct"))
		{
			return REZE_TEAM_HUMAN;
		}
		if (equali(szTeam, "zombie") || equali(szTeam, "zombies") || equali(szTeam, "zm") || equali(szTeam, "t"))
		{
			return REZE_TEAM_ZOMBIE;
		}
	}
	else if (json_object_has_value(jObj, "team", JSONNumber))
	{
		new val = json_object_get_number(jObj, "team");
		if (val == _:REZE_TEAM_HUMAN)
		{
			return REZE_TEAM_HUMAN;
		}
		if (val == _:REZE_TEAM_ZOMBIE)
		{
			return REZE_TEAM_ZOMBIE;
		}
	}
	return fallback;
}

stock RezeRole:ParseRoleField(const JSON:jObj, RezeRole:fallback, RezeTeam:team)
{
	if (json_object_has_value(jObj, "role", JSONString))
	{
		new szRole[32];
		json_object_get_string(jObj, "role", szRole, charsmax(szRole));
		if (equali(szRole, "human") || equali(szRole, "survivor"))
		{
			return REZE_ROLE_HUMAN;
		}
		if (equali(szRole, "zombie") || equali(szRole, "normal"))
		{
			return REZE_ROLE_ZOMBIE;
		}
		if (equali(szRole, "first_zombie") || equali(szRole, "first") || equali(szRole, "mother"))
		{
			return REZE_ROLE_FIRST_ZOMBIE;
		}
		if (equali(szRole, "boss") || equali(szRole, "nemesis"))
		{
			return REZE_ROLE_BOSS;
		}
		if (equali(szRole, "hero"))
		{
			return REZE_ROLE_HERO;
		}
	}
	else if (json_object_has_value(jObj, "role", JSONNumber))
	{
		new val = json_object_get_number(jObj, "role");
		if (val >= _:REZE_ROLE_HUMAN && val <= _:REZE_ROLE_HERO)
		{
			return RezeRole:val;
		}
	}

	if (fallback != REZE_ROLE_NONE)
	{
		return fallback;
	}
	return (team == REZE_TEAM_HUMAN) ? REZE_ROLE_HUMAN : REZE_ROLE_ZOMBIE;
}

stock bool:JsonGetStringAny(const JSON:jObj, out[], maxlen, const key1[], const key2[])
{
	out[0] = EOS;
	if (key1[0] != EOS && json_object_has_value(jObj, key1, JSONString))
	{
		json_object_get_string(jObj, key1, out, maxlen);
		return (out[0] != EOS);
	}
	if (key2[0] != EOS && json_object_has_value(jObj, key2, JSONString))
	{
		json_object_get_string(jObj, key2, out, maxlen);
		return (out[0] != EOS);
	}
	return false;
}

stock Float:JsonGetFloatAny(const JSON:jObj, Float:defVal, const key1[], const key2[], const key3[])
{
	if (key1[0] != EOS && json_object_has_value(jObj, key1, JSONNumber))
	{
		return json_object_get_real(jObj, key1);
	}
	if (key2[0] != EOS && json_object_has_value(jObj, key2, JSONNumber))
	{
		return json_object_get_real(jObj, key2);
	}
	if (key3[0] != EOS && json_object_has_value(jObj, key3, JSONNumber))
	{
		return json_object_get_real(jObj, key3);
	}
	return defVal;
}

stock EnsureFallbackClasses()
{
	if (FindFirstClassForRole(REZE_TEAM_HUMAN, REZE_ROLE_HUMAN) == REZE_INVALID_ID)
	{
		RegisterClassInternal(
			"hm_standard", "Survivor", "Balanced human escapee",
			REZE_TEAM_HUMAN, REZE_ROLE_HUMAN,
			100.0, 0.0, 250.0, 1.0, 1.0, 1.0,
			"gign", "", "", 0
		);
		RegisterClassInternal(
			"hm_scout", "Runner", "Higher mobility escapee",
			REZE_TEAM_HUMAN, REZE_ROLE_HUMAN,
			90.0, 0.0, 265.0, 0.95, 1.0, 0.95,
			"sas", "", "", 0
		);
	}

	if (FindFirstClassForRole(REZE_TEAM_ZOMBIE, REZE_ROLE_ZOMBIE) == REZE_INVALID_ID)
	{
		RegisterClassInternal(
			"zm_classic", "Classic Zombie", "Balanced speed and high jump",
			REZE_TEAM_ZOMBIE, REZE_ROLE_ZOMBIE,
			20000.0, 0.0, 255.0, 0.62, 1.0, 1.0,
			"terror", "", "", 0
		);
		RegisterClassInternal(
			"zm_fast", "Stalker Zombie", "Fast sprinter with higher jump and knockback taken",
			REZE_TEAM_ZOMBIE, REZE_ROLE_ZOMBIE,
			20000.0, 0.0, 280.0, 0.58, 1.25, 0.9,
			"leet", "", "", 0
		);
		RegisterClassInternal(
			"zm_tank", "Heavy Zombie", "Strong knockback resistance and high vitality",
			REZE_TEAM_ZOMBIE, REZE_ROLE_ZOMBIE,
			20000.0, 0.0, 235.0, 0.68, 0.65, 1.15,
			"guerilla", "", "", 0
		);
	}

	if (FindFirstClassForRole(REZE_TEAM_ZOMBIE, REZE_ROLE_FIRST_ZOMBIE) == REZE_INVALID_ID)
	{
		RegisterClassInternal(
			"zm_first", "Mother Zombie", "Origin infected with high vitality and jump",
			REZE_TEAM_ZOMBIE, REZE_ROLE_FIRST_ZOMBIE,
			20000.0, 0.0, 265.0, 0.60, 0.75, 1.1,
			"arctic", "", "", 0
		);
	}

	if (FindFirstClassForRole(REZE_TEAM_ZOMBIE, REZE_ROLE_BOSS) == REZE_INVALID_ID)
	{
		RegisterClassInternal(
			"zm_boss", "Nemesis", "Unstoppable apex boss zombie",
			REZE_TEAM_ZOMBIE, REZE_ROLE_BOSS,
			20000.0, 0.0, 275.0, 0.60, 0.45, 2.0,
			"arctic", "", "", 0
		);
	}
}

/**
 * ============================================================================
 * Class Registration, Validation & Precache Safety
 * ============================================================================
 */

stock RegisterClassInternal(
	const key[],
	const name[],
	const desc[],
	RezeTeam:team,
	RezeRole:role,
	Float:health,
	Float:armor,
	Float:speed,
	Float:gravity,
	Float:knockback_res,
	Float:damage_mult,
	const model[],
	const claw_vmodel[],
	const claw_pmodel[],
	flags
)
{
	if (key[0] == EOS || (team != REZE_TEAM_HUMAN && team != REZE_TEAM_ZOMBIE))
	{
		return REZE_INVALID_ID;
	}

	EnsureStorageInitialized();

	new eClass[ClassData];
	copy(eClass[Class_Key], charsmax(eClass[Class_Key]), key);
	copy(eClass[Class_Name], charsmax(eClass[Class_Name]), (name[0] != EOS) ? name : key);
	copy(eClass[Class_Desc], charsmax(eClass[Class_Desc]), desc);
	eClass[Class_Team]         = team;
	eClass[Class_Role]         = (role != REZE_ROLE_NONE) ? role : ((team == REZE_TEAM_HUMAN) ? REZE_ROLE_HUMAN : REZE_ROLE_ZOMBIE);
	eClass[Class_Health]       = floatmax(1.0, health);
	eClass[Class_Armor]        = floatmax(0.0, armor);
	eClass[Class_Speed]        = floatclamp(speed, 1.0, 900.0);
	eClass[Class_Gravity]      = floatclamp(gravity, 0.05, 4.0);
	eClass[Class_KnockbackRes] = floatclamp(knockback_res, 0.0, 10.0);
	eClass[Class_DamageMult]   = floatclamp(damage_mult, 0.0, 10.0);
	eClass[Class_Flags]        = flags;

	ValidateAndPrecachePlayerModel(model, eClass[Class_Model], charsmax(eClass[Class_Model]));
	ValidateAndPrecacheWeaponModel(claw_vmodel, eClass[Class_ClawVModel], charsmax(eClass[Class_ClawVModel]));
	ValidateAndPrecacheWeaponModel(claw_pmodel, eClass[Class_ClawPModel], charsmax(eClass[Class_ClawPModel]));

	new existingId;
	if (TrieGetCell(g_tClassKeyMap, key, existingId))
	{
		// Preserve existing precached models if reload happened post-precache and new model was rejected
		if (!g_bPrecaching)
		{
			new eOld[ClassData];
			ArrayGetArray(g_aClasses, existingId, eOld);
			if (eClass[Class_Model][0] == EOS && eOld[Class_Model][0] != EOS)
			{
				copy(eClass[Class_Model], charsmax(eClass[Class_Model]), eOld[Class_Model]);
			}
			if (eClass[Class_ClawVModel][0] == EOS && eOld[Class_ClawVModel][0] != EOS)
			{
				copy(eClass[Class_ClawVModel], charsmax(eClass[Class_ClawVModel]), eOld[Class_ClawVModel]);
			}
			if (eClass[Class_ClawPModel][0] == EOS && eOld[Class_ClawPModel][0] != EOS)
			{
				copy(eClass[Class_ClawPModel], charsmax(eClass[Class_ClawPModel]), eOld[Class_ClawPModel]);
			}
		}
		ArraySetArray(g_aClasses, existingId, eClass);
		return existingId;
	}

	new newId = ArraySize(g_aClasses);
	ArrayPushArray(g_aClasses, eClass);
	TrieSetCell(g_tClassKeyMap, key, newId);
	return newId;
}

stock bool:IsStockPlayerModel(const model[])
{
	for (new i = 0; i < sizeof(g_szStockModels); i++)
	{
		if (equali(model, g_szStockModels[i]))
		{
			return true;
		}
	}
	return false;
}

stock ValidateAndPrecachePlayerModel(const model[], out[], maxlen)
{
	out[0] = EOS;
	if (model[0] == EOS)
	{
		return;
	}

	if (IsStockPlayerModel(model))
	{
		copy(out, maxlen, model);
		return;
	}

	new szPath[REZE_MAX_PATH_LEN];
	formatex(szPath, charsmax(szPath), "models/player/%s/%s.mdl", model, model);

	if (TrieKeyExists(g_tPrecachedModels, szPath))
	{
		copy(out, maxlen, model);
		return;
	}

	if (!file_exists(szPath, true))
	{
		log_amx("[ReZE Classes] WARNING: Player model '%s' not found on disk; skipping to prevent Host_Error.", szPath);
		return;
	}

	if (!g_bPrecaching)
	{
		log_amx("[ReZE Classes] WARNING: Custom player model '%s' cannot be precached after map start; skipping.", szPath);
		return;
	}

	precache_model(szPath);
	TrieSetCell(g_tPrecachedModels, szPath, 1);

	// Precache external texture model (<model>T.mdl / <model>t.mdl) if present on disk
	new szPathT[REZE_MAX_PATH_LEN];
	formatex(szPathT, charsmax(szPathT), "models/player/%s/%sT.mdl", model, model);
	if (file_exists(szPathT, true) && !TrieKeyExists(g_tPrecachedModels, szPathT))
	{
		precache_model(szPathT);
		TrieSetCell(g_tPrecachedModels, szPathT, 1);
	}
	else
	{
		formatex(szPathT, charsmax(szPathT), "models/player/%s/%st.mdl", model, model);
		if (file_exists(szPathT, true) && !TrieKeyExists(g_tPrecachedModels, szPathT))
		{
			precache_model(szPathT);
			TrieSetCell(g_tPrecachedModels, szPathT, 1);
		}
	}

	copy(out, maxlen, model);
}

stock ValidateAndPrecacheWeaponModel(const modelPath[], out[], maxlen)
{
	out[0] = EOS;
	if (modelPath[0] == EOS)
	{
		return;
	}

	if (equali(modelPath, "models/v_knife.mdl") || equali(modelPath, "models/p_knife.mdl"))
	{
		copy(out, maxlen, modelPath);
		return;
	}

	if (TrieKeyExists(g_tPrecachedModels, modelPath))
	{
		copy(out, maxlen, modelPath);
		return;
	}

	if (!file_exists(modelPath, true))
	{
		log_amx("[ReZE Classes] WARNING: Weapon model '%s' not found on disk; skipping to prevent Host_Error.", modelPath);
		return;
	}

	if (!g_bPrecaching)
	{
		log_amx("[ReZE Classes] WARNING: Custom weapon model '%s' cannot be precached after map start; skipping.", modelPath);
		return;
	}

	precache_model(modelPath);
	TrieSetCell(g_tPrecachedModels, modelPath, 1);
	copy(out, maxlen, modelPath);
}

stock bool:IsValidClassId(class_id)
{
	return (g_aClasses != Invalid_Array && class_id >= 0 && class_id < ArraySize(g_aClasses));
}

stock FindFirstClassForRole(RezeTeam:team, RezeRole:role)
{
	if (g_aClasses == Invalid_Array)
	{
		return REZE_INVALID_ID;
	}

	new count = ArraySize(g_aClasses);
	new eClass[ClassData];
	for (new i = 0; i < count; i++)
	{
		ArrayGetArray(g_aClasses, i, eClass);
		if (eClass[Class_Team] == team && eClass[Class_Role] == role && eClass[Class_Flags] == 0)
		{
			return i;
		}
	}

	// Second pass ignoring flags if all classes for role have flags
	for (new i = 0; i < count; i++)
	{
		ArrayGetArray(g_aClasses, i, eClass);
		if (eClass[Class_Team] == team && eClass[Class_Role] == role)
		{
			return i;
		}
	}

	return REZE_INVALID_ID;
}

stock ResolveClassForPlayer(id, RezeTeam:team, RezeRole:role)
{
	// Special roles (Boss, First Zombie, Hero) take dedicated role classes when available
	if (role == REZE_ROLE_BOSS || role == REZE_ROLE_FIRST_ZOMBIE || role == REZE_ROLE_HERO)
	{
		new roleClass = FindFirstClassForRole(team, role);
		if (roleClass != REZE_INVALID_ID)
		{
			return roleClass;
		}
	}

	// Standard roles check player's chosen preference first
	new prefId = g_iPlayerNextClass[id][team];
	if (IsValidClassId(prefId))
	{
		new eClass[ClassData];
		ArrayGetArray(g_aClasses, prefId, eClass);
		if (eClass[Class_Team] == team && CanPlayerUseClass(id, eClass[Class_Flags]))
		{
			return prefId;
		}
	}

	new RezeRole:baseRole = (team == REZE_TEAM_HUMAN) ? REZE_ROLE_HUMAN : REZE_ROLE_ZOMBIE;
	new defId = FindFirstClassForRole(team, baseRole);
	if (defId != REZE_INVALID_ID)
	{
		return defId;
	}

	// Ultimate fallback: any class on the requested team
	new count = ArraySize(g_aClasses);
	new eClass[ClassData];
	for (new i = 0; i < count; i++)
	{
		ArrayGetArray(g_aClasses, i, eClass);
		if (eClass[Class_Team] == team)
		{
			return i;
		}
	}

	return REZE_INVALID_ID;
}

stock bool:CanPlayerUseClass(id, flags)
{
	if (flags == 0)
	{
		return true;
	}
	return ((get_user_flags(id) & flags) == flags);
}

stock AssignAndApplyClassForRole(id, RezeTeam:team, RezeRole:role)
{
	if (team != REZE_TEAM_HUMAN && team != REZE_TEAM_ZOMBIE)
	{
		return;
	}

	new classId = ResolveClassForPlayer(id, team, role);
	if (classId == REZE_INVALID_ID)
	{
		RecomputeAllStats(id, true);
		return;
	}

	g_iPlayerClass[id] = classId;
	ApplyPlayerClass(id);
}

stock bool:ApplyPlayerClass(id, bool:preserveHpRatio = false)
{
	if (!reze_is_valid_player(id) || !is_user_connected(id))
	{
		return false;
	}

	new classId = g_iPlayerClass[id];
	if (!IsValidClassId(classId))
	{
		RecomputeAllStats(id, true);
		return false;
	}

	new Float:flHpRatio = 1.0;
	if (preserveHpRatio && is_user_alive(id))
	{
		new Float:flCurHp = Float:get_entvar(id, var_health);
		new Float:flOldMaxHp = Float:get_entvar(id, var_max_health);
		if (flOldMaxHp <= 0.0)
		{
			flOldMaxHp = GetEffectiveStat(id, REZE_STAT_MAX_HEALTH);
		}
		if (flOldMaxHp > 0.0)
		{
			flHpRatio = floatclamp(flCurHp / flOldMaxHp, 0.01, 1.0);
		}
	}

	new eClass[ClassData];
	ArrayGetArray(g_aClasses, classId, eClass);

	// Recompute effective stats first (combining class base stats + any active modifiers)
	RecomputeAllStats(id, true);

	if (is_user_alive(id))
	{
		new Float:flMaxHp = GetEffectiveStat(id, REZE_STAT_MAX_HEALTH);
		set_entvar(id, var_max_health, flMaxHp);
		if (preserveHpRatio)
		{
			new Float:flNewHp = floatclamp(floatround(flHpRatio * flMaxHp, floatround_round) * 1.0, 1.0, flMaxHp);
			set_entvar(id, var_health, flNewHp);
		}
		else
		{
			set_entvar(id, var_health, flMaxHp);
		}

		new iArmor = floatround(eClass[Class_Armor]);
		if (iArmor > 0)
		{
			rg_set_user_armor(id, iArmor, ARMOR_VESTHELM);
		}
		else if (!preserveHpRatio || eClass[Class_Team] == REZE_TEAM_ZOMBIE)
		{
			rg_set_user_armor(id, 0, ARMOR_NONE);
		}

		// Apply gravity & maxspeed via ReAPI
		set_entvar(id, var_gravity, GetEffectiveStat(id, REZE_STAT_GRAVITY));
		rg_reset_maxspeed(id);

		// Enqueue player model through throttled batch queue (prevents SVC_BAD; update_index=false avoids SET_MODEL spike)
		if (eClass[Class_Model][0] != EOS)
		{
			EnqueueModelSet(id, eClass[Class_Model], false);
		}
		else
		{
			EnqueueModelReset(id, false);
		}

		// Update zombie claw models immediately if currently holding knife
		if (eClass[Class_Team] == REZE_TEAM_ZOMBIE)
		{
			new activeItem = get_member(id, m_pActiveItem);
			if (!is_nullent(activeItem) && WeaponIdType:get_member(activeItem, m_iId) == WEAPON_KNIFE)
			{
				ApplyZombieClawModels(id);
			}
		}
	}

	new ret;
	ExecuteForward(g_fwClassApplied, ret, id, classId);
	return true;
}

stock ApplyZombieClawModels(id)
{
	new classId = g_iPlayerClass[id];
	if (!IsValidClassId(classId))
	{
		return;
	}

	new eClass[ClassData];
	ArrayGetArray(g_aClasses, classId, eClass);

	if (eClass[Class_ClawVModel][0] != EOS)
	{
		set_entvar(id, var_viewmodel, eClass[Class_ClawVModel]);
		set_entvar(id, var_weaponmodel, eClass[Class_ClawPModel]);
	}
	else if (eClass[Class_ClawPModel][0] != EOS)
	{
		set_entvar(id, var_weaponmodel, eClass[Class_ClawPModel]);
	}
}

/**
 * ============================================================================
 * Safe Batched Model Switch Queue (SVC_BAD Prevention)
 * ============================================================================
 */

stock EnqueueModelSet(id, const model[], bool:update_index)
{
	if (!reze_is_valid_player(id) || !is_user_connected(id))
	{
		return;
	}

	if (model[0] == EOS)
	{
		EnqueueModelReset(id, update_index);
		return;
	}

	g_eModelQueue[id][MQ_Pending]     = true;
	g_eModelQueue[id][MQ_Reset]       = false;
	g_eModelQueue[id][MQ_UpdateIndex] = update_index;
	copy(g_eModelQueue[id][MQ_Model], charsmax(g_eModelQueue[][MQ_Model]), model);
}

stock EnqueueModelReset(id, bool:update_index)
{
	if (!reze_is_valid_player(id) || !is_user_connected(id))
	{
		return;
	}

	g_eModelQueue[id][MQ_Pending]     = true;
	g_eModelQueue[id][MQ_Reset]       = true;
	g_eModelQueue[id][MQ_UpdateIndex] = update_index;
	g_eModelQueue[id][MQ_Model][0]    = EOS;
}

stock DrainModelQueue()
{
	if (MaxClients <= 0)
	{
		return;
	}

	new processed = 0;
	new checked = 0;
	new id = g_iModelQueueCursor;

	if (id < 1 || id > MaxClients)
	{
		id = 1;
	}

	while (checked < MaxClients && processed < g_iModelBatchPerTick)
	{
		if (g_eModelQueue[id][MQ_Pending])
		{
			g_eModelQueue[id][MQ_Pending] = false;

			if (is_user_connected(id))
			{
				if (g_eModelQueue[id][MQ_Reset])
				{
					rg_reset_user_model(id, g_eModelQueue[id][MQ_UpdateIndex]);
				}
				else if (g_eModelQueue[id][MQ_Model][0] != EOS)
				{
					rg_set_user_model(id, g_eModelQueue[id][MQ_Model], g_eModelQueue[id][MQ_UpdateIndex]);
				}
				processed++;
			}
		}

		id++;
		if (id > MaxClients)
		{
			id = 1;
		}
		checked++;
	}

	g_iModelQueueCursor = id;
}

/**
 * ============================================================================
 * Composable Stat Modifiers / Buffs Engine
 * ============================================================================
 */

stock Float:GetEffectiveStat(id, RezeStatType:stat)
{
	return g_flEffectiveStat[id][_:stat];
}

stock Float:GetDefaultBaseStat(RezeStatType:stat)
{
	switch (stat)
	{
		case REZE_STAT_SPEED:           return 250.0;
		case REZE_STAT_GRAVITY:         return 1.0;
		case REZE_STAT_KNOCKBACK_TAKEN: return 1.0;
		case REZE_STAT_KNOCKBACK_DEALT: return 1.0;
		case REZE_STAT_DAMAGE_DEALT:    return 1.0;
		case REZE_STAT_DAMAGE_TAKEN:    return 1.0;
		case REZE_STAT_MAX_HEALTH:      return 100.0;
	}
	return 1.0;
}

stock Float:GetClassBaseStat(class_id, RezeStatType:stat)
{
	if (!IsValidClassId(class_id))
	{
		return GetDefaultBaseStat(stat);
	}

	new eClass[ClassData];
	ArrayGetArray(g_aClasses, class_id, eClass);

	switch (stat)
	{
		case REZE_STAT_SPEED:           return eClass[Class_Speed];
		case REZE_STAT_GRAVITY:         return eClass[Class_Gravity];
		case REZE_STAT_KNOCKBACK_TAKEN: return eClass[Class_KnockbackRes];
		case REZE_STAT_KNOCKBACK_DEALT: return 1.0;
		case REZE_STAT_DAMAGE_DEALT:    return eClass[Class_DamageMult];
		case REZE_STAT_DAMAGE_TAKEN:    return 1.0;
		case REZE_STAT_MAX_HEALTH:      return eClass[Class_Health];
	}

	return 1.0;
}

stock Float:ClampStatValue(RezeStatType:stat, Float:val)
{
	switch (stat)
	{
		case REZE_STAT_SPEED:           return floatclamp(val, 0.0, 900.0);
		case REZE_STAT_GRAVITY:         return floatclamp(val, 0.05, 4.0);
		case REZE_STAT_KNOCKBACK_TAKEN: return floatclamp(val, 0.0, 10.0);
		case REZE_STAT_KNOCKBACK_DEALT: return floatclamp(val, 0.0, 10.0);
		case REZE_STAT_DAMAGE_DEALT:    return floatclamp(val, 0.0, 10.0);
		case REZE_STAT_DAMAGE_TAKEN:    return floatclamp(val, 0.0, 10.0);
		case REZE_STAT_MAX_HEALTH:      return floatclamp(val, 1.0, 1000000.0);
	}
	return val;
}

stock RecomputeSingleStat(id, RezeStatType:stat, bool:notify)
{
	new Float:flBase = GetClassBaseStat(g_iPlayerClass[id], stat);
	new Float:flEff = flBase;

	if (g_iPlayerModCount[id] > 0)
	{
		new bool:bHasOverride = false;
		new iBestPriority = -2147483647;
		new Float:flOverrideVal = 0.0;
		new Float:flAddSum = 0.0;
		new Float:flMulProd = 1.0;

		for (new i = 0; i < REZE_MAX_MODIFIERS; i++)
		{
			if (!g_eModifiers[id][i][Mod_Active] || g_eModifiers[id][i][Mod_Stat] != stat)
			{
				continue;
			}

			switch (g_eModifiers[id][i][Mod_Op])
			{
				case REZE_MOD_ADD:
				{
					flAddSum += g_eModifiers[id][i][Mod_Value];
				}
				case REZE_MOD_MUL:
				{
					flMulProd *= g_eModifiers[id][i][Mod_Value];
				}
				case REZE_MOD_OVERRIDE:
				{
					if (!bHasOverride || g_eModifiers[id][i][Mod_Priority] >= iBestPriority)
					{
						bHasOverride = true;
						iBestPriority = g_eModifiers[id][i][Mod_Priority];
						flOverrideVal = g_eModifiers[id][i][Mod_Value];
					}
				}
			}
		}

		if (bHasOverride)
		{
			flEff = flOverrideVal;
		}
		else
		{
			flEff = (flBase + flAddSum) * flMulProd;
		}
	}

	flEff = ClampStatValue(stat, flEff);

	new Float:flPrev = g_flEffectiveStat[id][_:stat];
	g_flEffectiveStat[id][_:stat] = flEff;

	if (is_user_alive(id))
	{
		PushStatToEngine(id, stat, flEff);
	}

	if (notify && floatabs(flEff - flPrev) > STAT_EPSILON)
	{
		new ret;
		ExecuteForward(g_fwStatChanged, ret, id, stat, flEff);
	}
}

stock RecomputeAllStats(id, bool:notify)
{
	for (new RezeStatType:s = REZE_STAT_SPEED; s < REZE_STAT_COUNT; s++)
	{
		RecomputeSingleStat(id, s, notify);
	}
}

stock PushStatToEngine(id, RezeStatType:stat, Float:val)
{
	switch (stat)
	{
		case REZE_STAT_SPEED:
		{
			rg_reset_maxspeed(id);
		}
		case REZE_STAT_GRAVITY:
		{
			set_entvar(id, var_gravity, val);
		}
		case REZE_STAT_MAX_HEALTH:
		{
			set_entvar(id, var_max_health, val);
		}
	}
}

stock ClearAllModifiersInternal(id, bool:notify)
{
	if (g_iPlayerModCount[id] > 0)
	{
		for (new i = 0; i < REZE_MAX_MODIFIERS; i++)
		{
			g_eModifiers[id][i][Mod_Active] = false;
			g_eModifiers[id][i][Mod_SourceKey][0] = EOS;
		}
		g_iPlayerModCount[id] = 0;
	}

	RecomputeAllStats(id, notify);
}

stock ExpireTimedModifiers(Float:gametime)
{
	for (new id = 1; id <= MaxClients; id++)
	{
		if (g_iPlayerModCount[id] <= 0)
		{
			continue;
		}

		if (!is_user_connected(id))
		{
			ClearAllModifiersInternal(id, false);
			continue;
		}

		new dirtyMask = 0;
		new expiredCount = 0;
		new RezeStatType:expiredStats[REZE_MAX_MODIFIERS];
		new szExpiredKeys[REZE_MAX_MODIFIERS][REZE_MAX_KEY_LEN];

		for (new i = 0; i < REZE_MAX_MODIFIERS; i++)
		{
			if (!g_eModifiers[id][i][Mod_Active])
			{
				continue;
			}

			new Float:flExp = g_eModifiers[id][i][Mod_ExpireTime];
			if (flExp > 0.0 && gametime >= flExp)
			{
				new RezeStatType:st = g_eModifiers[id][i][Mod_Stat];
				expiredStats[expiredCount] = st;
				copy(szExpiredKeys[expiredCount], charsmax(szExpiredKeys[]), g_eModifiers[id][i][Mod_SourceKey]);
				expiredCount++;

				g_eModifiers[id][i][Mod_Active] = false;
				g_eModifiers[id][i][Mod_SourceKey][0] = EOS;
				g_iPlayerModCount[id]--;
				dirtyMask |= (1 << _:st);
			}
		}

		if (dirtyMask != 0)
		{
			for (new RezeStatType:s = REZE_STAT_SPEED; s < REZE_STAT_COUNT; s++)
			{
				if (dirtyMask & (1 << _:s))
				{
					RecomputeSingleStat(id, s, true);
				}
			}

			new ret;
			for (new k = 0; k < expiredCount; k++)
			{
				ExecuteForward(g_fwModifierExpired, ret, id, expiredStats[k], szExpiredKeys[k]);
			}
		}
	}
}

stock ResetPlayerState(id, bool:resetPrefs)
{
	g_iPlayerClass[id] = REZE_INVALID_ID;
	g_iAirJumps[id] = 0;
	g_bClassSwitchedThisRound[id] = false;
	if (resetPrefs)
	{
		g_iPlayerNextClass[id][REZE_TEAM_NONE]   = REZE_INVALID_ID;
		g_iPlayerNextClass[id][REZE_TEAM_HUMAN]  = REZE_INVALID_ID;
		g_iPlayerNextClass[id][REZE_TEAM_ZOMBIE] = REZE_INVALID_ID;
	}

	g_eModelQueue[id][MQ_Pending]  = false;
	g_eModelQueue[id][MQ_Reset]    = false;
	g_eModelQueue[id][MQ_Model][0] = EOS;

	for (new i = 0; i < REZE_MAX_MODIFIERS; i++)
	{
		g_eModifiers[id][i][Mod_Active] = false;
		g_eModifiers[id][i][Mod_SourceKey][0] = EOS;
	}
	g_iPlayerModCount[id] = 0;

	for (new RezeStatType:s = REZE_STAT_SPEED; s < REZE_STAT_COUNT; s++)
	{
		g_flEffectiveStat[id][_:s] = GetDefaultBaseStat(s);
	}
}

stock bool:IsZombieAllowedWeapon(WeaponIdType:wpnId)
{
	switch (wpnId)
	{
		case WEAPON_KNIFE, WEAPON_HEGRENADE, WEAPON_FLASHBANG, WEAPON_SMOKEGRENADE:
		{
			return true;
		}
	}
	return false;
}

stock bool:IsZombieAllowedItem(ItemID:item)
{
	switch (item)
	{
		case ITEM_KNIFE, ITEM_HEGRENADE, ITEM_FLASHBANG, ITEM_SMOKEGRENADE, ITEM_NVG:
		{
			return true;
		}
	}
	return false;
}

/**
 * ============================================================================
 * Player Class Selection Menus (/class, /zclass, /hclass)
 * ============================================================================
 */

public Cmd_ClassMenu(id)
{
	if (!is_user_connected(id))
	{
		return PLUGIN_HANDLED;
	}

	new RezeTeam:team = reze_get_player_team(id);
	if (team == REZE_TEAM_ZOMBIE)
	{
		OpenClassMenu(id, REZE_TEAM_ZOMBIE);
	}
	else
	{
		OpenClassMenu(id, REZE_TEAM_HUMAN);
	}
	return PLUGIN_HANDLED;
}

public Cmd_ZombieClassMenu(id)
{
	if (!is_user_connected(id))
	{
		return PLUGIN_HANDLED;
	}

	OpenClassMenu(id, REZE_TEAM_ZOMBIE);
	return PLUGIN_HANDLED;
}

public Cmd_HumanClassMenu(id)
{
	if (!is_user_connected(id))
	{
		return PLUGIN_HANDLED;
	}

	OpenClassMenu(id, REZE_TEAM_HUMAN);
	return PLUGIN_HANDLED;
}

stock OpenClassMenu(id, RezeTeam:team)
{
	g_iMenuTeam[id] = team;

	new szTitle[64];
	formatex(szTitle, charsmax(szTitle), "\y[ReZE]\w %s Classes", (team == REZE_TEAM_ZOMBIE) ? "Zombie" : "Human");

	new menu = menu_create(szTitle, "Menu_ClassSelect_Handler");
	new cb   = menu_makecallback("Menu_ClassSelect_Callback");

	new RezeRole:targetRole = (team == REZE_TEAM_HUMAN) ? REZE_ROLE_HUMAN : REZE_ROLE_ZOMBIE;
	new count = ArraySize(g_aClasses);
	new added = 0;
	new eClass[ClassData];
	new szItem[160], szInfo[12];

	for (new i = 0; i < count; i++)
	{
		ArrayGetArray(g_aClasses, i, eClass);
		if (eClass[Class_Team] != team || eClass[Class_Role] != targetRole)
		{
			continue;
		}

		new bool:bSelected = (g_iPlayerNextClass[id][team] == i);
		new bool:bCurrent  = (g_iPlayerClass[id] == i);
		new bool:bAllowed  = CanPlayerUseClass(id, eClass[Class_Flags]);

		if (!bAllowed)
		{
			formatex(szItem, charsmax(szItem), "\d%s [Restricted]\w", eClass[Class_Name]);
		}
		else if (bCurrent)
		{
			formatex(szItem, charsmax(szItem), "%s \y[Active]\w \d(HP:%.0f SPD:%.0f)\w",
				eClass[Class_Name], eClass[Class_Health], eClass[Class_Speed]);
		}
		else if (bSelected)
		{
			formatex(szItem, charsmax(szItem), "%s \g[Next]\w \d(HP:%.0f SPD:%.0f)\w",
				eClass[Class_Name], eClass[Class_Health], eClass[Class_Speed]);
		}
		else
		{
			formatex(szItem, charsmax(szItem), "%s \d(HP:%.0f SPD:%.0f KB:%.2f)\w",
				eClass[Class_Name], eClass[Class_Health], eClass[Class_Speed], eClass[Class_KnockbackRes]);
		}

		num_to_str(i, szInfo, charsmax(szInfo));
		menu_additem(menu, szItem, szInfo, 0, cb);
		added++;
	}

	if (added == 0)
	{
		menu_destroy(menu);
		client_print_color(id, print_team_default, "^4[ReZE]^1 No selectable classes available for this team.");
		return;
	}

	menu_setprop(menu, MPROP_EXIT, MEXIT_ALL);
	menu_display(id, menu, 0);
}

public Menu_ClassSelect_Callback(id, menu, item)
{
	new szInfo[12], access, cb;
	menu_item_getinfo(menu, item, access, szInfo, charsmax(szInfo), _, _, cb);

	new classId = str_to_num(szInfo);
	if (!IsValidClassId(classId))
	{
		return ITEM_DISABLED;
	}

	new eClass[ClassData];
	ArrayGetArray(g_aClasses, classId, eClass);
	return CanPlayerUseClass(id, eClass[Class_Flags]) ? ITEM_ENABLED : ITEM_DISABLED;
}

public Menu_ClassSelect_Handler(id, menu, item)
{
	if (item == MENU_EXIT || !is_user_connected(id))
	{
		menu_destroy(menu);
		return PLUGIN_HANDLED;
	}

	new szInfo[12], access, cb;
	menu_item_getinfo(menu, item, access, szInfo, charsmax(szInfo), _, _, cb);
	menu_destroy(menu);

	new classId = str_to_num(szInfo);
	if (!IsValidClassId(classId))
	{
		return PLUGIN_HANDLED;
	}

	new eClass[ClassData];
	ArrayGetArray(g_aClasses, classId, eClass);
	if (!CanPlayerUseClass(id, eClass[Class_Flags]))
	{
		client_print_color(id, print_team_default, "^4[ReZE]^1 You do not have permission to use ^3%s^1.", eClass[Class_Name]);
		return PLUGIN_HANDLED;
	}

	new ret;
	ExecuteForward(g_fwClassSelectPre, ret, id, classId);
	if (ret >= REZE_SUPERCEDE)
	{
		return PLUGIN_HANDLED;
	}

	new RezeTeam:team = eClass[Class_Team];
	g_iPlayerNextClass[id][team] = classId;

	new bool:bSameTeam = ((team == REZE_TEAM_ZOMBIE && reze_is_zombie(id)) || (team == REZE_TEAM_HUMAN && reze_is_human(id)));

	if (is_user_alive(id) && bSameTeam && reze_get_player_role(id) != REZE_ROLE_BOSS)
	{
		if (g_iPlayerClass[id] == classId)
		{
			client_print_color(id, print_team_default, "^4[ReZE]^1 You are already playing as ^3%s^1.", eClass[Class_Name]);
		}
		else if (!g_bClassSwitchedThisRound[id])
		{
			g_bClassSwitchedThisRound[id] = true;
			g_iPlayerClass[id] = classId;
			ApplyPlayerClass(id, true);
			client_print_color(id, print_team_default, "^4[ReZE]^1 Switched to ^3%s^1 immediately! (Instant switch used for this round)", eClass[Class_Name]);
		}
		else
		{
			client_print_color(id, print_team_default, "^4[ReZE]^1 Instant class switch already used this round — ^3%s^1 will apply next round.", eClass[Class_Name]);
		}
	}
	else
	{
		client_print_color(id, print_team_default, "^4[ReZE]^1 Selected ^3%s^1. It will apply on your next %s spawn.",
			eClass[Class_Name], (team == REZE_TEAM_ZOMBIE) ? "zombie" : "human");
	}

	return PLUGIN_HANDLED;
}

/**
 * ============================================================================
 * Native Implementations (100% matching src/include/reze_classes.inc)
 * ============================================================================
 */

public Native_ClassRegister(plugin_id, num_params)
{
	#pragma unused plugin_id, num_params

	new szKey[REZE_MAX_KEY_LEN], szName[REZE_MAX_NAME_LEN], szDesc[REZE_MAX_DESC_LEN];
	new szModel[REZE_MAX_MODEL_LEN], szVModel[REZE_MAX_PATH_LEN], szPModel[REZE_MAX_PATH_LEN];

	get_string(1, szKey, charsmax(szKey));
	get_string(2, szName, charsmax(szName));
	get_string(3, szDesc, charsmax(szDesc));

	new RezeTeam:team  = RezeTeam:get_param(4);
	new RezeRole:role  = RezeRole:get_param(5);
	new Float:flHealth = get_param_f(6);
	new Float:flArmor  = get_param_f(7);
	new Float:flSpeed  = get_param_f(8);
	new Float:flGrav   = get_param_f(9);
	new Float:flKbRes  = get_param_f(10);
	new Float:flDmg    = get_param_f(11);

	get_string(12, szModel, charsmax(szModel));
	get_string(13, szVModel, charsmax(szVModel));
	get_string(14, szPModel, charsmax(szPModel));
	new iFlags = get_param(15);

	return RegisterClassInternal(
		szKey, szName, szDesc, team, role,
		flHealth, flArmor, flSpeed, flGrav, flKbRes, flDmg,
		szModel, szVModel, szPModel, iFlags
	);
}

public Native_ClassFind(plugin_id, num_params)
{
	#pragma unused plugin_id, num_params

	if (g_tClassKeyMap == Invalid_Trie)
	{
		return REZE_INVALID_ID;
	}

	new szKey[REZE_MAX_KEY_LEN];
	get_string(1, szKey, charsmax(szKey));

	new classId;
	if (TrieGetCell(g_tClassKeyMap, szKey, classId))
	{
		return classId;
	}
	return REZE_INVALID_ID;
}

public Native_ClassGetCount(plugin_id, num_params)
{
	#pragma unused plugin_id, num_params

	if (g_aClasses == Invalid_Array)
	{
		return 0;
	}

	new RezeTeam:team = RezeTeam:get_param(1);
	new total = ArraySize(g_aClasses);
	if (team == REZE_TEAM_NONE)
	{
		return total;
	}

	new matched = 0;
	new eClass[ClassData];
	for (new i = 0; i < total; i++)
	{
		ArrayGetArray(g_aClasses, i, eClass);
		if (eClass[Class_Team] == team)
		{
			matched++;
		}
	}
	return matched;
}

public bool:Native_ClassGetKey(plugin_id, num_params)
{
	#pragma unused plugin_id, num_params

	new classId = get_param(1);
	if (!IsValidClassId(classId))
	{
		return false;
	}

	new eClass[ClassData];
	ArrayGetArray(g_aClasses, classId, eClass);
	set_string(2, eClass[Class_Key], get_param(3));
	return true;
}

public bool:Native_ClassGetName(plugin_id, num_params)
{
	#pragma unused plugin_id, num_params

	new classId = get_param(1);
	if (!IsValidClassId(classId))
	{
		return false;
	}

	new eClass[ClassData];
	ArrayGetArray(g_aClasses, classId, eClass);
	set_string(2, eClass[Class_Name], get_param(3));
	return true;
}

public bool:Native_ClassGetDesc(plugin_id, num_params)
{
	#pragma unused plugin_id, num_params

	new classId = get_param(1);
	if (!IsValidClassId(classId))
	{
		return false;
	}

	new eClass[ClassData];
	ArrayGetArray(g_aClasses, classId, eClass);
	set_string(2, eClass[Class_Desc], get_param(3));
	return true;
}

public RezeTeam:Native_ClassGetTeam(plugin_id, num_params)
{
	#pragma unused plugin_id, num_params

	new classId = get_param(1);
	if (!IsValidClassId(classId))
	{
		return REZE_TEAM_NONE;
	}

	new eClass[ClassData];
	ArrayGetArray(g_aClasses, classId, eClass);
	return eClass[Class_Team];
}

public RezeRole:Native_ClassGetRole(plugin_id, num_params)
{
	#pragma unused plugin_id, num_params

	new classId = get_param(1);
	if (!IsValidClassId(classId))
	{
		return REZE_ROLE_NONE;
	}

	new eClass[ClassData];
	ArrayGetArray(g_aClasses, classId, eClass);
	return eClass[Class_Role];
}

public Float:Native_ClassGetBaseStat(plugin_id, num_params)
{
	#pragma unused plugin_id, num_params

	new classId = get_param(1);
	new RezeStatType:stat = RezeStatType:get_param(2);
	if (!IsValidClassId(classId) || _:stat < 0 || _:stat >= _:REZE_STAT_COUNT)
	{
		return 0.0;
	}

	return GetClassBaseStat(classId, stat);
}

public Native_ClassGetPlayer(plugin_id, num_params)
{
	#pragma unused plugin_id, num_params

	new id = get_param(1);
	if (!reze_is_valid_player(id))
	{
		return REZE_INVALID_ID;
	}

	return g_iPlayerClass[id];
}

public Native_ClassGetNext(plugin_id, num_params)
{
	#pragma unused plugin_id, num_params

	new id = get_param(1);
	new RezeTeam:team = RezeTeam:get_param(2);
	if (!reze_is_valid_player(id) || (team != REZE_TEAM_HUMAN && team != REZE_TEAM_ZOMBIE))
	{
		return REZE_INVALID_ID;
	}

	return g_iPlayerNextClass[id][team];
}

public bool:Native_ClassSetPlayer(plugin_id, num_params)
{
	#pragma unused plugin_id, num_params

	new id = get_param(1);
	new classId = get_param(2);
	new bool:bApplyNow = bool:get_param(3);

	if (!reze_is_valid_player(id) || !is_user_connected(id) || !IsValidClassId(classId))
	{
		return false;
	}

	new ret;
	ExecuteForward(g_fwClassSelectPre, ret, id, classId);
	if (ret >= REZE_SUPERCEDE)
	{
		return false;
	}

	g_iPlayerClass[id] = classId;
	if (bApplyNow)
	{
		ApplyPlayerClass(id);
	}
	else
	{
		RecomputeAllStats(id, true);
	}

	return true;
}

public bool:Native_ClassSetNext(plugin_id, num_params)
{
	#pragma unused plugin_id, num_params

	new id = get_param(1);
	new RezeTeam:team = RezeTeam:get_param(2);
	new classId = get_param(3);

	if (!reze_is_valid_player(id) || (team != REZE_TEAM_HUMAN && team != REZE_TEAM_ZOMBIE) || !IsValidClassId(classId))
	{
		return false;
	}

	new eClass[ClassData];
	ArrayGetArray(g_aClasses, classId, eClass);
	if (eClass[Class_Team] != team)
	{
		return false;
	}

	new ret;
	ExecuteForward(g_fwClassSelectPre, ret, id, classId);
	if (ret >= REZE_SUPERCEDE)
	{
		return false;
	}

	g_iPlayerNextClass[id][team] = classId;
	return true;
}

public bool:Native_ClassApply(plugin_id, num_params)
{
	#pragma unused plugin_id, num_params

	new id = get_param(1);
	return ApplyPlayerClass(id);
}

public Native_ModelQueueSet(plugin_id, num_params)
{
	#pragma unused plugin_id, num_params

	new id = get_param(1);
	new szModel[REZE_MAX_MODEL_LEN];
	get_string(2, szModel, charsmax(szModel));
	new bool:bUpdateIndex = bool:get_param(3);

	EnqueueModelSet(id, szModel, bUpdateIndex);
	return 1;
}

public Native_ModelQueueReset(plugin_id, num_params)
{
	#pragma unused plugin_id, num_params

	new id = get_param(1);
	new bool:bUpdateIndex = bool:get_param(2);

	EnqueueModelReset(id, bUpdateIndex);
	return 1;
}

public bool:Native_StatAddModifier(plugin_id, num_params)
{
	#pragma unused plugin_id, num_params

	new id = get_param(1);
	new RezeStatType:stat = RezeStatType:get_param(2);
	new szSource[REZE_MAX_KEY_LEN];
	get_string(3, szSource, charsmax(szSource));
	new RezeModOp:op = RezeModOp:get_param(4);
	new Float:flValue = get_param_f(5);
	new Float:flDuration = get_param_f(6);
	new iPriority = get_param(7);

	if (!reze_is_valid_player(id)
		|| _:stat < 0 || _:stat >= _:REZE_STAT_COUNT
		|| szSource[0] == EOS
		|| (op != REZE_MOD_ADD && op != REZE_MOD_MUL && op != REZE_MOD_OVERRIDE))
	{
		return false;
	}

	// Update existing matching (stat, source_key) or allocate free slot
	new slot = -1;
	new freeSlot = -1;
	for (new i = 0; i < REZE_MAX_MODIFIERS; i++)
	{
		if (g_eModifiers[id][i][Mod_Active])
		{
			if (g_eModifiers[id][i][Mod_Stat] == stat && equal(g_eModifiers[id][i][Mod_SourceKey], szSource))
			{
				slot = i;
				break;
			}
		}
		else if (freeSlot == -1)
		{
			freeSlot = i;
		}
	}

	if (slot == -1)
	{
		if (freeSlot == -1)
		{
			log_amx("[ReZE Classes] WARNING: Modifier pool full (%d) on player %d when adding '%s'.", REZE_MAX_MODIFIERS, id, szSource);
			return false;
		}
		slot = freeSlot;
		g_iPlayerModCount[id]++;
	}

	g_eModifiers[id][slot][Mod_Active]     = true;
	g_eModifiers[id][slot][Mod_Stat]       = stat;
	copy(g_eModifiers[id][slot][Mod_SourceKey], charsmax(g_eModifiers[][][Mod_SourceKey]), szSource);
	g_eModifiers[id][slot][Mod_Op]         = op;
	g_eModifiers[id][slot][Mod_Value]      = flValue;
	g_eModifiers[id][slot][Mod_ExpireTime] = (flDuration > 0.0) ? (get_gametime() + flDuration) : 0.0;
	g_eModifiers[id][slot][Mod_Priority]   = iPriority;

	RecomputeSingleStat(id, stat, true);
	return true;
}

public bool:Native_StatRemoveModifier(plugin_id, num_params)
{
	#pragma unused plugin_id, num_params

	new id = get_param(1);
	new RezeStatType:stat = RezeStatType:get_param(2);
	new szSource[REZE_MAX_KEY_LEN];
	get_string(3, szSource, charsmax(szSource));

	if (!reze_is_valid_player(id) || _:stat < 0 || _:stat >= _:REZE_STAT_COUNT || szSource[0] == EOS)
	{
		return false;
	}

	if (g_iPlayerModCount[id] <= 0)
	{
		return false;
	}

	for (new i = 0; i < REZE_MAX_MODIFIERS; i++)
	{
		if (g_eModifiers[id][i][Mod_Active]
			&& g_eModifiers[id][i][Mod_Stat] == stat
			&& equal(g_eModifiers[id][i][Mod_SourceKey], szSource))
		{
			g_eModifiers[id][i][Mod_Active] = false;
			g_eModifiers[id][i][Mod_SourceKey][0] = EOS;
			g_iPlayerModCount[id]--;
			RecomputeSingleStat(id, stat, true);
			return true;
		}
	}

	return false;
}

public Native_StatClearSource(plugin_id, num_params)
{
	#pragma unused plugin_id, num_params

	new id = get_param(1);
	new szSource[REZE_MAX_KEY_LEN];
	get_string(2, szSource, charsmax(szSource));

	if (!reze_is_valid_player(id) || szSource[0] == EOS || g_iPlayerModCount[id] <= 0)
	{
		return 0;
	}

	new removed = 0;
	new dirtyMask = 0;

	for (new i = 0; i < REZE_MAX_MODIFIERS; i++)
	{
		if (g_eModifiers[id][i][Mod_Active] && equal(g_eModifiers[id][i][Mod_SourceKey], szSource))
		{
			dirtyMask |= (1 << _:g_eModifiers[id][i][Mod_Stat]);
			g_eModifiers[id][i][Mod_Active] = false;
			g_eModifiers[id][i][Mod_SourceKey][0] = EOS;
			g_iPlayerModCount[id]--;
			removed++;
		}
	}

	if (dirtyMask != 0)
	{
		for (new RezeStatType:s = REZE_STAT_SPEED; s < REZE_STAT_COUNT; s++)
		{
			if (dirtyMask & (1 << _:s))
			{
				RecomputeSingleStat(id, s, true);
			}
		}
	}

	return removed;
}

public Native_StatClearAll(plugin_id, num_params)
{
	#pragma unused plugin_id, num_params

	new id = get_param(1);
	if (!reze_is_valid_player(id))
	{
		return 0;
	}

	ClearAllModifiersInternal(id, true);
	return 1;
}

public bool:Native_StatHasModifier(plugin_id, num_params)
{
	#pragma unused plugin_id, num_params

	new id = get_param(1);
	new RezeStatType:stat = RezeStatType:get_param(2);
	new szSource[REZE_MAX_KEY_LEN];
	get_string(3, szSource, charsmax(szSource));

	if (!reze_is_valid_player(id) || _:stat < 0 || _:stat >= _:REZE_STAT_COUNT || szSource[0] == EOS || g_iPlayerModCount[id] <= 0)
	{
		return false;
	}

	for (new i = 0; i < REZE_MAX_MODIFIERS; i++)
	{
		if (g_eModifiers[id][i][Mod_Active]
			&& g_eModifiers[id][i][Mod_Stat] == stat
			&& equal(g_eModifiers[id][i][Mod_SourceKey], szSource))
		{
			return true;
		}
	}

	return false;
}

public Float:Native_StatGetEffective(plugin_id, num_params)
{
	#pragma unused plugin_id, num_params

	new id = get_param(1);
	new RezeStatType:stat = RezeStatType:get_param(2);
	if (!reze_is_valid_player(id) || _:stat < 0 || _:stat >= _:REZE_STAT_COUNT)
	{
		return 0.0;
	}

	return g_flEffectiveStat[id][_:stat];
}

public Native_StatRecompute(plugin_id, num_params)
{
	#pragma unused plugin_id, num_params

	new id = get_param(1);
	if (!reze_is_valid_player(id))
	{
		return 0;
	}

	RecomputeAllStats(id, true);
	return 1;
}

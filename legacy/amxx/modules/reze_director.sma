#include <amxmodx>
#include <amxmisc>
#include <reapi>
#include <hamsandwich>
#include <engine>
#include <json>
#include <reze_const>
#include <reze_core>
#include <reze_config>
#include <reze_director>
#include <reze_economy>

#pragma semicolon 1

/**
 * ============================================================================
 * ReZE Map Director, Semiclip & QoL Module (`reze_director.sma`)
 *
 * - Zero-AddToFullPack Semiclip via ReHLDS `RH_SV_AllowPhysent` (O(1) array check)
 * - Map Intelligence: func_button / trigger_once / trigger_multiple / game_text
 * - Auto-Extractor for defend countdown seconds from `game_text`
 * - Dynamic Boss HP Scaling & Boss Bar tracking (`func_breakable` & player bosses)
 * - Stage Tracker & Dynamic Escape Trigger Zones
 * - QoL: `/unstuck` (trace_hull spiral), Late-Join Auto-Zombie, 1Hz AFK monitor
 * ============================================================================
 */

#define PLUGIN_NAME     "ReZE Director"
#define PLUGIN_AUTHOR   "ReZE Team"

#define MAX_BOSSES              16
#define MAX_TRIGGER_RULES       64
#define MAX_DEFEND_LABEL_LEN    64
#define MAX_STAGE_NAME_LEN      64
#define MAX_BOSS_NAME_LEN       64
#define MAX_TARGETNAME_LEN      64
#define MAX_MSG_LEN             192
#define UNSTUCK_MAX_RING        5

enum SemiclipMode
{
	SEMICLIP_OFF = 0,
	SEMICLIP_HUMANS,
	SEMICLIP_ALL
};

enum AfkAction
{
	AFK_ACTION_ZOMBIE = 0,
	AFK_ACTION_SPEC
};

enum _:BossData
{
	bool:BOSS_ACTIVE,
	bool:BOSS_SCALED,
	bool:BOSS_IS_PLAYER,
	BOSS_ENT,
	BOSS_NAME[MAX_BOSS_NAME_LEN],
	Float:BOSS_BASE_HP,
	Float:BOSS_HP_PER_HUMAN,
	Float:BOSS_MAX_HP,
	Float:BOSS_CUR_HP,
	Float:BOSS_LAST_HIT
};

enum _:TriggerRuleData
{
	RULE_TARGETNAME[MAX_TARGETNAME_LEN],
	RULE_LABEL[MAX_DEFEND_LABEL_LEN],
	Float:RULE_DEFEND_SECS,
	RULE_STAGE,
	RULE_STAGE_NAME[MAX_STAGE_NAME_LEN],
	bool:RULE_IS_ESCAPE,
	bool:RULE_ONCE_PER_ROUND,
	Float:RULE_COOLDOWN,
	RULE_REWARD
};

enum _:MapBossRuleData
{
	MB_TARGETNAME[MAX_TARGETNAME_LEN],
	MB_NAME[MAX_BOSS_NAME_LEN],
	Float:MB_BASE_HP,
	Float:MB_HP_PER_HUMAN
};

// Cached O(1) player state for RH_SV_AllowPhysent hot path
new RezeTeam:g_iTeamCache[MAX_PLAYERS + 1];
new bool:g_bAliveCache[MAX_PLAYERS + 1];

// Semiclip state & hook handle
new HookChain:g_hAllowPhysent;
new bool:g_bSemiclipEnabled = true;
new SemiclipMode:g_iSemiclipMode = SEMICLIP_ALL;

// Defend timer state
new bool:g_bDefendActive;
new Float:g_flDefendEndTime;
new g_szDefendLabel[MAX_DEFEND_LABEL_LEN];

// Stage state (persists across rounds)
new g_iStage = 1;
new g_szStageName[MAX_STAGE_NAME_LEN] = "Stage 1";

// Leader state
new g_iLeader;

// Escape state
new bool:g_bEscapeTriggeredThisRound;
new Array:g_aEscapeZones;

// Trigger rules & anti-spam cooldowns
new g_eTriggerRules[MAX_TRIGGER_RULES][TriggerRuleData];
new g_iTriggerRuleCount;
new Trie:g_tEntCooldown;
new Trie:g_tEntFiredRound;
new Float:g_flLastGameTextTime;
new g_szLastGameText[MAX_MSG_LEN];

// Map boss rules & live boss slots
new Array:g_aMapBossRules;
new g_eBosses[MAX_BOSSES][BossData];
new g_iActiveBossSlot = REZE_INVALID_ID;

// QoL: Unstuck
new Float:g_flUnstuckNext[MAX_PLAYERS + 1];
new Float:g_flUnstuckCooldown = 5.0;
new bool:g_bUnstuckEnabled = true;

// QoL: Late-Join Auto-Zombie (pending queue drained in 10Hz tick)
new bool:g_bLateJoinEnabled = true;
new Float:g_flLateJoinGrace = 10.0;
new Float:g_flLateJoinPending[MAX_PLAYERS + 1];

// QoL: 1Hz AFK Monitor
new bool:g_bAfkEnabled = true;
new bool:g_bAfkIgnoreBots = true;
new Float:g_flAfkSeconds = 45.0;
new Float:g_flAfkWarnSeconds = 10.0;
new AfkAction:g_iAfkAction = AFK_ACTION_ZOMBIE;
new Float:g_flAfkTime[MAX_PLAYERS + 1];
new Float:g_vecLastOrigin[MAX_PLAYERS + 1][3];
new Float:g_vecLastAngles[MAX_PLAYERS + 1][3];
new bool:g_bAfkHasSample[MAX_PLAYERS + 1];

// Director general cached config
new bool:g_bAnnounceButtons = true;
new bool:g_bAnnounceTriggerOnce = true;
new bool:g_bAutoExtractGameText = true;
new Float:g_flDefaultTriggerCooldown = 5.0;
new g_szDefaultDefendLabel[MAX_DEFEND_LABEL_LEN] = "DEFEND";

// Forward handles
new g_fwDefendStart;
new g_fwDefendEnd;
new g_fwTriggerActivated;
new g_fwStageChanged;
new g_fwBossSpawn;
new g_fwBossKilled;
new g_fwEscapeTriggered;
new g_fwLeaderChanged;

// Spiral search directions for /unstuck (unit vectors on XY plane + vertical offsets)
new const Float:g_flSpiralDirs[8][2] =
{
	{  1.0,  0.0 },
	{ -1.0,  0.0 },
	{  0.0,  1.0 },
	{  0.0, -1.0 },
	{  0.7071,  0.7071 },
	{ -0.7071,  0.7071 },
	{  0.7071, -0.7071 },
	{ -0.7071, -0.7071 }
};

new const Float:g_flSpiralZOffsets[5] = { 0.0, 18.0, 36.0, -18.0, 54.0 };

public plugin_natives()
{
	register_library(REZE_LIB_DIRECTOR);
	set_native_filter("Native_Filter");

	register_native("reze_director_start_defend", "Native_StartDefend");
	register_native("reze_director_stop_defend", "Native_StopDefend");
	register_native("reze_director_is_defending", "Native_IsDefending");
	register_native("reze_director_get_defend_left", "Native_GetDefendLeft");
	register_native("reze_director_get_defend_label", "Native_GetDefendLabel");
	register_native("reze_director_announce_trigger", "Native_AnnounceTrigger");

	register_native("reze_director_get_stage", "Native_GetStage");
	register_native("reze_director_set_stage", "Native_SetStage");
	register_native("reze_director_get_stage_name", "Native_GetStageName");

	register_native("reze_director_register_boss", "Native_RegisterBoss");
	register_native("reze_director_clear_boss", "Native_ClearBoss");
	register_native("reze_director_get_active_boss", "Native_GetActiveBoss");

	register_native("reze_director_create_escape_zone", "Native_CreateEscapeZone");
	register_native("reze_director_trigger_escape", "Native_TriggerEscape");

	register_native("reze_director_get_leader", "Native_GetLeader");
	register_native("reze_director_set_leader", "Native_SetLeader");

	register_native("reze_director_unstuck_player", "Native_UnstuckPlayer");

	register_native("reze_director_get_semiclip", "Native_GetSemiclip");
	register_native("reze_director_set_semiclip", "Native_SetSemiclip");

	register_native("reze_director_get_afk_time", "Native_GetAfkTime");
}

public Native_Filter(const szName[], iIndex, iTrap)
{
	if (!iTrap && equal(szName, "reze_econ_", 10))
	{
		return PLUGIN_HANDLED;
	}
	return PLUGIN_CONTINUE;
}

public plugin_init()
{
	register_plugin(PLUGIN_NAME, REZE_VERSION_STR, PLUGIN_AUTHOR);

	g_aEscapeZones = ArrayCreate(1);
	g_aMapBossRules = ArrayCreate(MapBossRuleData);
	g_tEntCooldown = TrieCreate();
	g_tEntFiredRound = TrieCreate();

	// Forwards
	g_fwDefendStart = CreateMultiForward("reze_fw_defend_start", ET_IGNORE, FP_FLOAT, FP_STRING, FP_CELL);
	g_fwDefendEnd = CreateMultiForward("reze_fw_defend_end", ET_IGNORE, FP_STRING);
	g_fwTriggerActivated = CreateMultiForward("reze_fw_trigger_activated", ET_IGNORE, FP_CELL, FP_CELL, FP_STRING, FP_STRING);
	g_fwStageChanged = CreateMultiForward("reze_fw_stage_changed", ET_IGNORE, FP_CELL, FP_CELL, FP_STRING);
	g_fwBossSpawn = CreateMultiForward("reze_fw_boss_spawn", ET_IGNORE, FP_CELL, FP_STRING, FP_FLOAT);
	g_fwBossKilled = CreateMultiForward("reze_fw_boss_killed", ET_IGNORE, FP_CELL, FP_CELL, FP_STRING);
	g_fwEscapeTriggered = CreateMultiForward("reze_fw_escape_triggered", ET_CONTINUE, FP_CELL);
	g_fwLeaderChanged = CreateMultiForward("reze_fw_leader_changed", ET_IGNORE, FP_CELL, FP_CELL);

	// ReHLDS zero-AddToFullPack semiclip hook
	g_hAllowPhysent = RegisterHookChain(RH_SV_AllowPhysent, "RH_SV_AllowPhysent_Pre", 0);

	// ReGameDLL player hooks for cache sync, late-join, and player boss death
	RegisterHookChain(RG_CBasePlayer_Killed, "RG_Player_Killed_Post", 1);
	RegisterHookChain(RG_CBasePlayer_GetIntoGame, "RG_Player_GetIntoGame_Post", 1);
	RegisterHookChain(RG_HandleMenu_ChooseAppearance, "RG_ChooseAppearance_Post", 1);

	// Minimal HamSandwich hooks for non-player map entities not wrapped by ReAPI
	RegisterHam(Ham_Use, "func_button", "Ham_ButtonUse_Post", 1);
	RegisterHam(Ham_Use, "game_text", "Ham_GameTextUse_Post", 1);
	RegisterHam(Ham_Touch, "trigger_once", "Ham_TriggerTouch_Post", 1);
	RegisterHam(Ham_Touch, "trigger_multiple", "Ham_TriggerTouch_Post", 1);
	RegisterHam(Ham_TakeDamage, "func_breakable", "Ham_BreakableDamage_Post", 1);
	RegisterHam(Ham_Killed, "func_breakable", "Ham_BreakableKilled_Post", 1);

	// Commands
	register_clcmd("say /unstuck", "Cmd_Unstuck");
	register_clcmd("say !unstuck", "Cmd_Unstuck");
	register_clcmd("say_team /unstuck", "Cmd_Unstuck");
	register_clcmd("say /stuck", "Cmd_Unstuck");
	register_clcmd("reze_unstuck", "Cmd_Unstuck");
	register_clcmd("unstuck", "Cmd_Unstuck");

	LoadDirectorConfig();
}

public plugin_end()
{
	ClearEscapeZones();

	if (g_aEscapeZones != Invalid_Array)
		ArrayDestroy(g_aEscapeZones);
	if (g_aMapBossRules != Invalid_Array)
		ArrayDestroy(g_aMapBossRules);
	if (g_tEntCooldown != Invalid_Trie)
		TrieDestroy(g_tEntCooldown);
	if (g_tEntFiredRound != Invalid_Trie)
		TrieDestroy(g_tEntFiredRound);
}

/**
 * ============================================================================
 * Configuration Loading & Hot-Reload
 * ============================================================================
 */
public reze_fw_config_reloaded(iRevision)
{
	#pragma unused iRevision
	LoadDirectorConfig();
}

LoadDirectorConfig()
{
	if (!reze_has_module(REZE_LIB_CONFIG))
	{
		ApplySemiclipHookState();
		return;
	}

	// Semiclip
	g_bSemiclipEnabled = reze_cfg_get_bool("director.semiclip.enabled", true);
	new szMode[16];
	reze_cfg_get_string("director.semiclip.mode", szMode, charsmax(szMode), "all");
	if (equali(szMode, "off") || equali(szMode, "none"))
	{
		g_iSemiclipMode = SEMICLIP_OFF;
		g_bSemiclipEnabled = false;
	}
	else if (equali(szMode, "humans") || reze_cfg_get_bool("director.semiclip.humans_only", false))
	{
		g_iSemiclipMode = SEMICLIP_HUMANS;
	}
	else
	{
		g_iSemiclipMode = SEMICLIP_ALL;
	}
	ApplySemiclipHookState();

	// Map intelligence (supports both nested `director.triggers.*` and flat fallback keys)
	if (reze_cfg_has("director.triggers.announce_buttons"))
		g_bAnnounceButtons = reze_cfg_get_bool("director.triggers.announce_buttons", true);
	else
		g_bAnnounceButtons = reze_cfg_get_bool("director.announce_buttons", true);

	if (reze_cfg_has("director.triggers.announce_triggers"))
		g_bAnnounceTriggerOnce = reze_cfg_get_bool("director.triggers.announce_triggers", true);
	else
		g_bAnnounceTriggerOnce = reze_cfg_get_bool("director.announce_triggers", true);

	if (reze_cfg_has("director.triggers.auto_parse_game_text"))
		g_bAutoExtractGameText = reze_cfg_get_bool("director.triggers.auto_parse_game_text", true);
	else
		g_bAutoExtractGameText = reze_cfg_get_bool("director.auto_defend_extract", true);

	if (reze_cfg_has("director.triggers.button_cooldown"))
		g_flDefaultTriggerCooldown = reze_cfg_get_float("director.triggers.button_cooldown", 5.0);
	else
		g_flDefaultTriggerCooldown = reze_cfg_get_float("director.trigger_cooldown", 5.0);

	reze_cfg_get_string("director.defend.default_label", g_szDefaultDefendLabel, charsmax(g_szDefaultDefendLabel), "DEFEND");

	// Unstuck
	g_bUnstuckEnabled = reze_cfg_get_bool("director.unstuck.enabled", true);
	g_flUnstuckCooldown = reze_cfg_get_float("director.unstuck.cooldown", 5.0);

	// Late join
	g_bLateJoinEnabled = reze_cfg_get_bool("director.late_join.enabled", true);
	g_flLateJoinGrace = reze_cfg_get_float("director.late_join.grace_seconds", 10.0);

	// AFK
	g_bAfkEnabled = reze_cfg_get_bool("director.afk.enabled", true);
	g_bAfkIgnoreBots = reze_cfg_get_bool("director.afk.ignore_bots", true);
	g_flAfkSeconds = reze_cfg_get_float("director.afk.seconds", 45.0);
	if (g_flAfkSeconds <= 0.0)
	{
		g_flAfkSeconds = reze_cfg_get_float("director.afk_seconds", 45.0);
	}
	g_flAfkWarnSeconds = reze_cfg_get_float("director.afk.warn_seconds", 10.0);

	new szAfkAction[16];
	reze_cfg_get_string("director.afk.action", szAfkAction, charsmax(szAfkAction), "zombie");
	g_iAfkAction = equali(szAfkAction, "spec") ? AFK_ACTION_SPEC : AFK_ACTION_ZOMBIE;

	// Parse per-map JSON rules: triggers, bosses, escape_zones
	LoadTriggerRulesFromConfig();
	LoadMapBossRulesFromConfig();
	LoadEscapeZonesFromConfig();
}

ApplySemiclipHookState()
{
	if (!g_hAllowPhysent)
		return;

	if (g_bSemiclipEnabled && g_iSemiclipMode != SEMICLIP_OFF)
		EnableHookChain(g_hAllowPhysent);
	else
		DisableHookChain(g_hAllowPhysent);
}

LoadTriggerRulesFromConfig()
{
	g_iTriggerRuleCount = 0;

	new JSON:jArr = reze_cfg_get_json("director.triggers.rules");
	if (jArr == Invalid_JSON)
	{
		jArr = reze_cfg_get_json("director.triggers");
	}
	if (jArr == Invalid_JSON)
		return;

	if (json_is_array(jArr))
	{
		new iCount = json_array_get_count(jArr);
		for (new i = 0; i < iCount && g_iTriggerRuleCount < MAX_TRIGGER_RULES; i++)
		{
			new JSON:jItem = json_array_get_value(jArr, i);
			if (json_is_object(jItem))
			{
				new idx = g_iTriggerRuleCount;
				g_eTriggerRules[idx][RULE_TARGETNAME][0] = EOS;
				g_eTriggerRules[idx][RULE_LABEL][0] = EOS;
				g_eTriggerRules[idx][RULE_DEFEND_SECS] = 0.0;
				g_eTriggerRules[idx][RULE_STAGE] = 0;
				g_eTriggerRules[idx][RULE_STAGE_NAME][0] = EOS;
				g_eTriggerRules[idx][RULE_IS_ESCAPE] = false;
				g_eTriggerRules[idx][RULE_ONCE_PER_ROUND] = false;
				g_eTriggerRules[idx][RULE_COOLDOWN] = g_flDefaultTriggerCooldown;
				g_eTriggerRules[idx][RULE_REWARD] = 0;

				if (json_object_has_value(jItem, "targetname", JSONString))
					json_object_get_string(jItem, "targetname", g_eTriggerRules[idx][RULE_TARGETNAME], MAX_TARGETNAME_LEN - 1);

				if (json_object_has_value(jItem, "label", JSONString))
					json_object_get_string(jItem, "label", g_eTriggerRules[idx][RULE_LABEL], MAX_DEFEND_LABEL_LEN - 1);
				else if (json_object_has_value(jItem, "message", JSONString))
					json_object_get_string(jItem, "message", g_eTriggerRules[idx][RULE_LABEL], MAX_DEFEND_LABEL_LEN - 1);

				if (json_object_has_value(jItem, "defend", JSONNumber))
					g_eTriggerRules[idx][RULE_DEFEND_SECS] = json_object_get_real(jItem, "defend");
				else if (json_object_has_value(jItem, "defend_seconds", JSONNumber))
					g_eTriggerRules[idx][RULE_DEFEND_SECS] = json_object_get_real(jItem, "defend_seconds");

				if (json_object_has_value(jItem, "stage", JSONNumber))
					g_eTriggerRules[idx][RULE_STAGE] = json_object_get_number(jItem, "stage");

				if (json_object_has_value(jItem, "stage_name", JSONString))
					json_object_get_string(jItem, "stage_name", g_eTriggerRules[idx][RULE_STAGE_NAME], MAX_STAGE_NAME_LEN - 1);

				if (json_object_has_value(jItem, "escape", JSONBoolean))
					g_eTriggerRules[idx][RULE_IS_ESCAPE] = json_object_get_bool(jItem, "escape");
				else if (json_object_has_value(jItem, "is_escape", JSONBoolean))
					g_eTriggerRules[idx][RULE_IS_ESCAPE] = json_object_get_bool(jItem, "is_escape");

				if (json_object_has_value(jItem, "once_per_round", JSONBoolean))
					g_eTriggerRules[idx][RULE_ONCE_PER_ROUND] = json_object_get_bool(jItem, "once_per_round");

				if (json_object_has_value(jItem, "cooldown", JSONNumber))
					g_eTriggerRules[idx][RULE_COOLDOWN] = json_object_get_real(jItem, "cooldown");

				if (json_object_has_value(jItem, "reward", JSONNumber))
					g_eTriggerRules[idx][RULE_REWARD] = json_object_get_number(jItem, "reward");

				if (g_eTriggerRules[idx][RULE_TARGETNAME][0] != EOS)
				{
					g_iTriggerRuleCount++;
				}
			}
			if (jItem != Invalid_JSON)
				json_free(jItem);
		}
	}

	json_free(jArr);
}

LoadMapBossRulesFromConfig()
{
	ArrayClear(g_aMapBossRules);

	new JSON:jArr = reze_cfg_get_json("director.bosses");
	if (jArr == Invalid_JSON)
		return;

	if (json_is_array(jArr))
	{
		new iCount = json_array_get_count(jArr);
		new eRule[MapBossRuleData];

		for (new i = 0; i < iCount; i++)
		{
			new JSON:jItem = json_array_get_value(jArr, i);
			if (json_is_object(jItem))
			{
				eRule[MB_TARGETNAME][0] = EOS;
				copy(eRule[MB_NAME], MAX_BOSS_NAME_LEN - 1, "Boss");
				eRule[MB_BASE_HP] = 5000.0;
				eRule[MB_HP_PER_HUMAN] = 500.0;

				if (json_object_has_value(jItem, "targetname", JSONString))
					json_object_get_string(jItem, "targetname", eRule[MB_TARGETNAME], MAX_TARGETNAME_LEN - 1);

				if (json_object_has_value(jItem, "name", JSONString))
					json_object_get_string(jItem, "name", eRule[MB_NAME], MAX_BOSS_NAME_LEN - 1);

				if (json_object_has_value(jItem, "base_hp", JSONNumber))
					eRule[MB_BASE_HP] = json_object_get_real(jItem, "base_hp");

				if (json_object_has_value(jItem, "hp_per_human", JSONNumber))
					eRule[MB_HP_PER_HUMAN] = json_object_get_real(jItem, "hp_per_human");

				if (eRule[MB_TARGETNAME][0] != EOS)
					ArrayPushArray(g_aMapBossRules, eRule);
			}
			if (jItem != Invalid_JSON)
				json_free(jItem);
		}
	}

	json_free(jArr);
}

LoadEscapeZonesFromConfig()
{
	ClearEscapeZones();

	new JSON:jArr = reze_cfg_get_json("director.escape_zones");
	if (jArr == Invalid_JSON)
		return;

	if (json_is_array(jArr))
	{
		new iCount = json_array_get_count(jArr);
		for (new i = 0; i < iCount; i++)
		{
			new JSON:jZone = json_array_get_value(jArr, i);
			if (json_is_object(jZone))
			{
				new Float:vecMins[3], Float:vecMaxs[3];
				new szLabel[MAX_DEFEND_LABEL_LEN] = "ESCAPE";

				new bool:bValid = ReadJsonVec3(jZone, "mins", vecMins) && ReadJsonVec3(jZone, "maxs", vecMaxs);
				if (json_object_has_value(jZone, "label", JSONString))
					json_object_get_string(jZone, "label", szLabel, charsmax(szLabel));

				if (bValid)
					CreateEscapeZoneInternal(vecMins, vecMaxs, szLabel);
			}
			if (jZone != Invalid_JSON)
				json_free(jZone);
		}
	}

	json_free(jArr);
}

bool:ReadJsonVec3(JSON:jObj, const szKey[], Float:vecOut[3])
{
	if (!json_object_has_value(jObj, szKey, JSONArray))
		return false;

	new JSON:jVec = json_object_get_value(jObj, szKey);
	if (jVec == Invalid_JSON)
		return false;

	new bool:bOk = false;
	if (json_is_array(jVec) && json_array_get_count(jVec) >= 3)
	{
		vecOut[0] = json_array_get_real(jVec, 0);
		vecOut[1] = json_array_get_real(jVec, 1);
		vecOut[2] = json_array_get_real(jVec, 2);
		bOk = true;
	}
	json_free(jVec);
	return bOk;
}

/**
 * ============================================================================
 * Core Lifecycle & Cache Synchronization
 * ============================================================================
 */
public client_disconnected(id)
{
	g_iTeamCache[id] = REZE_TEAM_NONE;
	g_bAliveCache[id] = false;
	g_flUnstuckNext[id] = 0.0;
	g_flLateJoinPending[id] = 0.0;
	g_flAfkTime[id] = 0.0;
	g_bAfkHasSample[id] = false;

	if (g_iLeader == id)
	{
		SetLeaderInternal(0);
	}

	ClearBossEntity(id);
}

public reze_fw_round_start(iRoundNum)
{
	#pragma unused iRoundNum

	g_bEscapeTriggeredThisRound = false;
	StopDefendInternal(false);

	TrieClear(g_tEntCooldown);
	TrieClear(g_tEntFiredRound);
	g_flLastGameTextTime = 0.0;
	g_szLastGameText[0] = EOS;

	// Clear old bosses and bind map-configured breakable bosses for this round
	ClearAllBosses();
	BindMapBossEntities();

	// Reset per-player round QoL state
	for (new i = 1; i <= MaxClients; i++)
	{
		g_flAfkTime[i] = 0.0;
		g_bAfkHasSample[i] = false;
		g_flLateJoinPending[i] = 0.0;
	}

	// Clear leader if disconnected or dead/non-human
	if (g_iLeader && (!is_user_connected(g_iLeader) || !reze_is_human(g_iLeader)))
	{
		SetLeaderInternal(0);
	}
}

public reze_fw_round_end(RezeWinReason:iReason, iModeId)
{
	#pragma unused iReason, iModeId
	StopDefendInternal(false);
}

public reze_fw_player_spawn_post(id, RezeTeam:iTeam)
{
	if (!reze_is_valid_player(id))
		return;

	g_iTeamCache[id] = iTeam;
	g_bAliveCache[id] = bool:is_user_alive(id);
	g_flAfkTime[id] = 0.0;
	g_bAfkHasSample[id] = false;
	g_flLateJoinPending[id] = 0.0;
}

public reze_fw_infect_post(iVictim, iAttacker, RezeInfectReason:iReason)
{
	#pragma unused iAttacker, iReason
	if (!reze_is_valid_player(iVictim))
		return;

	g_iTeamCache[iVictim] = REZE_TEAM_ZOMBIE;
	g_bAliveCache[iVictim] = bool:is_user_alive(iVictim);
	g_flAfkTime[iVictim] = 0.0;

	if (g_iLeader == iVictim)
	{
		SetLeaderInternal(0);
	}
}

public reze_fw_humanize_post(id, RezeHumanReason:iReason)
{
	#pragma unused iReason
	if (!reze_is_valid_player(id))
		return;

	g_iTeamCache[id] = REZE_TEAM_HUMAN;
	g_bAliveCache[id] = bool:is_user_alive(id);
	g_flAfkTime[id] = 0.0;
}

public RG_Player_Killed_Post(const iVictim, iAttacker, iGib)
{
	#pragma unused iGib
	if (!reze_is_valid_player(iVictim))
		return;

	g_bAliveCache[iVictim] = false;
	g_flAfkTime[iVictim] = 0.0;
	g_bAfkHasSample[iVictim] = false;

	if (g_iLeader == iVictim)
	{
		SetLeaderInternal(0);
	}

	// If a tracked player boss died, fire boss killed forward
	new iSlot = FindBossSlotByEnt(iVictim);
	if (iSlot != REZE_INVALID_ID)
	{
		HandleBossDefeated(iSlot, reze_is_valid_player(iAttacker) ? iAttacker : 0);
	}
}

/**
 * ============================================================================
 * Zero-AddToFullPack Semiclip (`RH_SV_AllowPhysent` PRE)
 * ============================================================================
 */
public RH_SV_AllowPhysent_Pre(const iEntity, const iClient)
{
	if (!g_bSemiclipEnabled)
		return HC_CONTINUE;

	if (iEntity < 1 || iEntity > MaxClients || iClient < 1 || iClient > MaxClients || iEntity == iClient)
		return HC_CONTINUE;

	if (!g_bAliveCache[iEntity] || !g_bAliveCache[iClient])
		return HC_CONTINUE;

	new RezeTeam:iClientTeam = g_iTeamCache[iClient];
	if (iClientTeam == REZE_TEAM_NONE || iClientTeam != g_iTeamCache[iEntity])
		return HC_CONTINUE;

	if (g_iSemiclipMode == SEMICLIP_HUMANS && iClientTeam != REZE_TEAM_HUMAN)
		return HC_CONTINUE;

	SetHookChainReturn(ATYPE_BOOL, false);
	return HC_SUPERCEDE;
}

/**
 * ============================================================================
 * Consolidated 10 Hz & 1 Hz Ticks
 * ============================================================================
 */
public reze_fw_tick_10hz(Float:flGameTime)
{
	// Defend timer completion check
	if (g_bDefendActive && flGameTime >= g_flDefendEndTime)
	{
		StopDefendInternal(true);
	}

	// Drain pending late-join zombie respawns
	if (g_bLateJoinEnabled && reze_get_game_state() == REZE_STATE_ACTIVE)
	{
		for (new i = 1; i <= MaxClients; i++)
		{
			if (g_flLateJoinPending[i] > 0.0 && flGameTime >= g_flLateJoinPending[i])
			{
				g_flLateJoinPending[i] = 0.0;
				ProcessLateJoinRespawn(i);
			}
		}
	}
}

public reze_fw_tick_1hz(Float:flGameTime)
{
	#pragma unused flGameTime

	// Validate active boss entity liveness
	if (g_iActiveBossSlot != REZE_INVALID_ID)
	{
		new iEnt = g_eBosses[g_iActiveBossSlot][BOSS_ENT];
		if (g_eBosses[g_iActiveBossSlot][BOSS_IS_PLAYER])
		{
			if (!is_user_alive(iEnt))
				ClearBossSlot(g_iActiveBossSlot);
		}
		else if (is_nullent(iEnt) || Float:get_entvar(iEnt, var_health) <= 0.0)
		{
			ClearBossSlot(g_iActiveBossSlot);
		}
	}

	// 1Hz AFK monitor (humans during ACTIVE state only)
	if (!g_bAfkEnabled || g_flAfkSeconds <= 0.0)
		return;

	if (reze_get_game_state() != REZE_STATE_ACTIVE)
		return;

	new iPlayers[MAX_PLAYERS], iNum;
	get_players_ex(iPlayers, iNum, g_bAfkIgnoreBots ? (GetPlayers_ExcludeDead | GetPlayers_ExcludeBots | GetPlayers_ExcludeHLTV) : (GetPlayers_ExcludeDead | GetPlayers_ExcludeHLTV));

	new Float:vecOrigin[3], Float:vecAngles[3];
	for (new i = 0; i < iNum; i++)
	{
		new id = iPlayers[i];
		if (g_iTeamCache[id] != REZE_TEAM_HUMAN)
		{
			g_flAfkTime[id] = 0.0;
			continue;
		}

		get_entvar(id, var_origin, vecOrigin);
		get_entvar(id, var_v_angle, vecAngles);

		if (!g_bAfkHasSample[id])
		{
			g_vecLastOrigin[id] = vecOrigin;
			g_vecLastAngles[id] = vecAngles;
			g_bAfkHasSample[id] = true;
			g_flAfkTime[id] = 0.0;
			continue;
		}

		new Float:flMoveSq =
			(vecOrigin[0] - g_vecLastOrigin[id][0]) * (vecOrigin[0] - g_vecLastOrigin[id][0]) +
			(vecOrigin[1] - g_vecLastOrigin[id][1]) * (vecOrigin[1] - g_vecLastOrigin[id][1]) +
			(vecOrigin[2] - g_vecLastOrigin[id][2]) * (vecOrigin[2] - g_vecLastOrigin[id][2]);

		new Float:flAngDiff =
			floatabs(vecAngles[0] - g_vecLastAngles[id][0]) +
			floatabs(vecAngles[1] - g_vecLastAngles[id][1]);

		if (flMoveSq > 4.0 || flAngDiff > 0.5)
		{
			g_vecLastOrigin[id] = vecOrigin;
			g_vecLastAngles[id] = vecAngles;
			g_flAfkTime[id] = 0.0;
			continue;
		}

		g_flAfkTime[id] += 1.0;

		new Float:flRemaining = g_flAfkSeconds - g_flAfkTime[id];
		if (g_flAfkWarnSeconds > 0.0 && flRemaining > 0.0 && floatabs(flRemaining - g_flAfkWarnSeconds) < 0.5)
		{
			client_print_color(id, print_team_red, "^4[ReZE]^1 Move now! AFK penalty in ^3%.0f^1 seconds.", flRemaining);
		}

		if (g_flAfkTime[id] >= g_flAfkSeconds)
		{
			g_flAfkTime[id] = 0.0;
			g_bAfkHasSample[id] = false;

			if (g_iAfkAction == AFK_ACTION_SPEC)
			{
				user_silentkill(id);
				rg_set_user_team(id, TEAM_SPECTATOR, MODEL_UNASSIGNED, true, false);
				client_print_color(0, print_team_grey, "^4[ReZE]^1 ^3%n^1 was moved to Spectators for being AFK.", id);
			}
			else
			{
				if (reze_infect_player(id, 0, REZE_INFECT_AFK))
				{
					client_print_color(0, print_team_red, "^4[ReZE]^1 ^3%n^1 was infected for being AFK.", id);
				}
			}
		}
	}
}

/**
 * ============================================================================
 * Late-Join Auto-Zombie
 * ============================================================================
 */
public RG_Player_GetIntoGame_Post(const id)
{
	ScheduleLateJoinCheck(id);
}

public RG_ChooseAppearance_Post(const id, const iSlot)
{
	#pragma unused iSlot
	ScheduleLateJoinCheck(id);
}

ScheduleLateJoinCheck(id)
{
	if (!g_bLateJoinEnabled || !reze_is_valid_player(id) || !is_user_connected(id))
		return;

	if (reze_get_game_state() != REZE_STATE_ACTIVE)
		return;

	if (is_user_alive(id))
		return;

	if (reze_get_round_elapsed() <= g_flLateJoinGrace)
		return;

	g_flLateJoinPending[id] = get_gametime() + 0.3;
}

ProcessLateJoinRespawn(id)
{
	if (!is_user_connected(id) || is_user_alive(id))
		return;

	if (reze_get_game_state() != REZE_STATE_ACTIVE)
		return;

	new TeamName:iCsTeam = get_member(id, m_iTeam);
	if (iCsTeam != TEAM_TERRORIST && iCsTeam != TEAM_CT)
		return;

	if (reze_respawn_player(id, REZE_TEAM_ZOMBIE))
	{
		if (reze_is_human(id))
		{
			reze_infect_player(id, 0, REZE_INFECT_LATE_JOIN, true);
		}
		if (!is_user_bot(id))
		{
			client_print_color(id, print_team_red, "^4[ReZE]^1 Round already in progress — spawned as ^3Zombie^1.");
		}
	}
}

/**
 * ============================================================================
 * Map Entity Intelligence (Minimal HamSandwich Hooks)
 * ============================================================================
 */
public Ham_ButtonUse_Post(iEnt, iCaller, iActivator, iUseType, Float:flValue)
{
	#pragma unused iCaller, iUseType, flValue

	if (is_nullent(iEnt))
		return HAM_IGNORED;

	new id = reze_is_valid_player(iActivator) ? iActivator : 0;
	if (!id || !g_bAliveCache[id])
		return HAM_IGNORED;

	HandleMapTriggerEntity(iEnt, id, true);
	return HAM_IGNORED;
}

public Ham_TriggerTouch_Post(iEnt, iOther)
{
	if (is_nullent(iEnt) || !reze_is_valid_player(iOther))
		return HAM_IGNORED;

	if (!g_bAliveCache[iOther] || g_iTeamCache[iOther] != REZE_TEAM_HUMAN)
		return HAM_IGNORED;

	new bool:bIsTriggerOnce = bool:FClassnameIs(iEnt, "trigger_once");
	HandleMapTriggerEntity(iEnt, iOther, bIsTriggerOnce && g_bAnnounceTriggerOnce);
	return HAM_IGNORED;
}

HandleMapTriggerEntity(iEnt, iActivator, bool:bAllowGenericAnnounce)
{
	new szTargetName[MAX_TARGETNAME_LEN];
	get_entvar(iEnt, var_targetname, szTargetName, charsmax(szTargetName));
	if (szTargetName[0] == EOS)
	{
		get_entvar(iEnt, var_target, szTargetName, charsmax(szTargetName));
	}

	new iRuleIdx = FindTriggerRule(szTargetName);

	// Ignore unconfigured generic triggers if not allowed to announce
	if (iRuleIdx == REZE_INVALID_ID)
	{
		if (!bAllowGenericAnnounce || !g_bAnnounceButtons || szTargetName[0] == EOS)
			return;
	}

	new szEntKey[16];
	num_to_str(iEnt, szEntKey, charsmax(szEntKey));

	// Once-per-round guard
	if (iRuleIdx != REZE_INVALID_ID && g_eTriggerRules[iRuleIdx][RULE_ONCE_PER_ROUND])
	{
		if (TrieKeyExists(g_tEntFiredRound, szEntKey))
			return;
	}

	// Per-entity cooldown guard
	new Float:flNow = get_gametime();
	new Float:flNextAllowed = 0.0;
	if (TrieGetCell(g_tEntCooldown, szEntKey, flNextAllowed) && flNow < flNextAllowed)
		return;

	new Float:flCooldown = (iRuleIdx != REZE_INVALID_ID) ? g_eTriggerRules[iRuleIdx][RULE_COOLDOWN] : g_flDefaultTriggerCooldown;
	TrieSetCell(g_tEntCooldown, szEntKey, flNow + floatmax(0.5, flCooldown));

	if (iRuleIdx != REZE_INVALID_ID && g_eTriggerRules[iRuleIdx][RULE_ONCE_PER_ROUND])
	{
		TrieSetCell(g_tEntFiredRound, szEntKey, 1);
	}

	new szLabel[MAX_DEFEND_LABEL_LEN];
	if (iRuleIdx != REZE_INVALID_ID && g_eTriggerRules[iRuleIdx][RULE_LABEL][0] != EOS)
	{
		copy(szLabel, charsmax(szLabel), g_eTriggerRules[iRuleIdx][RULE_LABEL]);
	}
	else if (szTargetName[0] != EOS)
	{
		copy(szLabel, charsmax(szLabel), szTargetName);
	}
	else
	{
		copy(szLabel, charsmax(szLabel), "Trigger");
	}

	// Broadcast callout
	client_print_color(0, print_team_blue, "^4[ReZE]^1 ^3%n^1 triggered ^4%s^1!", iActivator, szLabel);

	// Emit trigger forward (reze_economy listens for standard trigger credit reward)
	new iRet;
	ExecuteForward(g_fwTriggerActivated, iRet, iEnt, iActivator, szTargetName, szLabel);

	// Apply configured rule actions
	if (iRuleIdx != REZE_INVALID_ID)
	{
		if (g_eTriggerRules[iRuleIdx][RULE_DEFEND_SECS] > 0.0)
		{
			StartDefendInternal(g_eTriggerRules[iRuleIdx][RULE_DEFEND_SECS], szLabel, iActivator);
		}

		if (g_eTriggerRules[iRuleIdx][RULE_STAGE] > 0)
		{
			SetStageInternal(g_eTriggerRules[iRuleIdx][RULE_STAGE], g_eTriggerRules[iRuleIdx][RULE_STAGE_NAME]);
		}

		if (g_eTriggerRules[iRuleIdx][RULE_REWARD] > 0 && reze_has_module(REZE_LIB_ECONOMY))
		{
			reze_econ_add_credits(iActivator, g_eTriggerRules[iRuleIdx][RULE_REWARD], REZE_CREDIT_TRIGGER, true);
		}

		if (g_eTriggerRules[iRuleIdx][RULE_IS_ESCAPE])
		{
			TriggerEscapeInternal(iActivator);
		}
	}
}

FindTriggerRule(const szTargetName[])
{
	if (szTargetName[0] == EOS)
		return REZE_INVALID_ID;

	for (new i = 0; i < g_iTriggerRuleCount; i++)
	{
		if (equali(g_eTriggerRules[i][RULE_TARGETNAME], szTargetName))
			return i;
	}
	return REZE_INVALID_ID;
}

/**
 * Auto-Extractor for `game_text` defend countdowns (zero regex, linear O(N) scan)
 */
public Ham_GameTextUse_Post(iEnt, iCaller, iActivator, iUseType, Float:flValue)
{
	#pragma unused iCaller, iUseType, flValue

	if (!g_bAutoExtractGameText || is_nullent(iEnt))
		return HAM_IGNORED;

	new szMsg[MAX_MSG_LEN];
	get_entvar(iEnt, var_message, szMsg, charsmax(szMsg));
	trim(szMsg);
	if (szMsg[0] == EOS)
		return HAM_IGNORED;

	// Deduplicate rapid repeated game_text fires
	new Float:flNow = get_gametime();
	if (flNow - g_flLastGameTextTime < 1.5 && equal(szMsg, g_szLastGameText))
		return HAM_IGNORED;

	g_flLastGameTextTime = flNow;
	copy(g_szLastGameText, charsmax(g_szLastGameText), szMsg);

	new szTargetName[MAX_TARGETNAME_LEN];
	get_entvar(iEnt, var_targetname, szTargetName, charsmax(szTargetName));

	new id = reze_is_valid_player(iActivator) ? iActivator : 0;

	// Emit trigger forward for addons/HUD observers
	new iRet;
	ExecuteForward(g_fwTriggerActivated, iRet, iEnt, id, szTargetName, szMsg);

	// Check explicit rule match first
	new iRuleIdx = FindTriggerRule(szTargetName);
	if (iRuleIdx != REZE_INVALID_ID)
	{
		if (g_eTriggerRules[iRuleIdx][RULE_DEFEND_SECS] > 0.0)
		{
			new szRuleLabel[MAX_DEFEND_LABEL_LEN];
			if (g_eTriggerRules[iRuleIdx][RULE_LABEL][0] != EOS)
				copy(szRuleLabel, charsmax(szRuleLabel), g_eTriggerRules[iRuleIdx][RULE_LABEL]);
			else
				copy(szRuleLabel, charsmax(szRuleLabel), szMsg);
			StartDefendInternal(g_eTriggerRules[iRuleIdx][RULE_DEFEND_SECS], szRuleLabel, id);
		}
		if (g_eTriggerRules[iRuleIdx][RULE_STAGE] > 0)
		{
			SetStageInternal(g_eTriggerRules[iRuleIdx][RULE_STAGE], g_eTriggerRules[iRuleIdx][RULE_STAGE_NAME]);
		}
		if (g_eTriggerRules[iRuleIdx][RULE_IS_ESCAPE])
		{
			TriggerEscapeInternal(id);
		}
		return HAM_IGNORED;
	}

	// Automatic countdown extraction from message text
	new Float:flSecs = ExtractDefendSeconds(szMsg);
	if (flSecs >= 2.0 && flSecs <= 300.0)
	{
		new szCleanLabel[MAX_DEFEND_LABEL_LEN];
		SanitizeDefendLabel(szMsg, szCleanLabel, charsmax(szCleanLabel));
		StartDefendInternal(flSecs, szCleanLabel, id);
	}

	return HAM_IGNORED;
}

Float:ExtractDefendSeconds(const szMsg[])
{
	new szLower[MAX_MSG_LEN];
	copy(szLower, charsmax(szLower), szMsg);
	strtolower(szLower);

	new iLen = strlen(szLower);
	new bool:bHasContextWord =
		(contain(szLower, "hold") != -1 ||
		 contain(szLower, "defend") != -1 ||
		 contain(szLower, "open") != -1 ||
		 contain(szLower, "depart") != -1 ||
		 contain(szLower, "leav") != -1 ||
		 contain(szLower, "wait") != -1 ||
		 contain(szLower, "door") != -1 ||
		 contain(szLower, "gate") != -1 ||
		 contain(szLower, "lift") != -1 ||
		 contain(szLower, "elev") != -1 ||
		 contain(szLower, "heli") != -1 ||
		 contain(szLower, "boat") != -1 ||
		 contain(szLower, "train") != -1 ||
		 contain(szLower, "nuke") != -1 ||
		 contain(szLower, "bridge") != -1 ||
		 contain(szLower, "tele") != -1 ||
		 contain(szLower, "resist") != -1 ||
		 contain(szLower, "survive") != -1 ||
		 contain(szLower, "clear") != -1 ||
		 contain(szLower, "break") != -1 ||
		 contain(szLower, "activat") != -1);

	new iPos = 0;
	while (iPos < iLen)
	{
		if (!isdigit(szLower[iPos]))
		{
			iPos++;
			continue;
		}

		// Parse integer token
		new iNumStart = iPos;
		new iVal = 0;
		while (iPos < iLen && isdigit(szLower[iPos]))
		{
			iVal = iVal * 10 + (szLower[iPos] - '0');
			iPos++;
		}

		if (iVal < 2 || iVal > 300)
			continue;

		// Skip whitespace between number and unit
		new iAfter = iPos;
		while (iAfter < iLen && (szLower[iAfter] == ' ' || szLower[iAfter] == '^t'))
			iAfter++;

		// Reject explicit non-time units like "hp", "dmg", "%"
		if (iAfter < iLen)
		{
			if (szLower[iAfter] == '%' ||
				(szLower[iAfter] == 'h' && iAfter + 1 < iLen && szLower[iAfter + 1] == 'p'))
			{
				continue;
			}
		}

		// Check explicit seconds suffix: "s", "sec", "secs", "second", "seconds"
		new bool:bHasSecUnit = false;
		if (iAfter < iLen && szLower[iAfter] == 's')
		{
			new iNext = iAfter + 1;
			if (iNext >= iLen || !isalpha(szLower[iNext]))
			{
				// Bare "s" (e.g. "15s" or "15 s")
				bHasSecUnit = true;
			}
			else if (equal(szLower[iAfter], "sec", 3))
			{
				// "sec", "secs", "second", "seconds"
				bHasSecUnit = true;
			}
		}

		if (bHasSecUnit)
		{
			return float(iVal);
		}

		// If no explicit unit, only accept when defend/hold context exists AND not preceded by "stage"/"level"/"act"/"part"
		if (bHasContextWord && !IsPrecededByStageWord(szLower, iNumStart))
		{
			return float(iVal);
		}
	}

	return 0.0;
}

bool:IsPrecededByStageWord(const szLower[], iNumStart)
{
	new iEnd = iNumStart - 1;
	while (iEnd >= 0 && (szLower[iEnd] == ' ' || szLower[iEnd] == ':' || szLower[iEnd] == '#' || szLower[iEnd] == '-'))
		iEnd--;

	if (iEnd < 0)
		return false;

	new iStart = iEnd;
	while (iStart > 0 && isalpha(szLower[iStart - 1]))
		iStart--;

	new szWord[16];
	new iCopyLen = min(iEnd - iStart + 1, charsmax(szWord));
	copy(szWord, iCopyLen, szLower[iStart]);

	return (equal(szWord, "stage") || equal(szWord, "level") || equal(szWord, "lvl") || equal(szWord, "act") || equal(szWord, "part") || equal(szWord, "round") || equal(szWord, "phase"));
}

SanitizeDefendLabel(const szIn[], szOut[], iMaxLen)
{
	new j = 0;
	new iLen = strlen(szIn);
	for (new i = 0; i < iLen && j < iMaxLen; i++)
	{
		new c = szIn[i];
		if (c == '^r' || c == '^n' || c == '^t')
			c = ' ';
		if (c == ' ' && (j == 0 || szOut[j - 1] == ' '))
			continue;
		szOut[j++] = c;
	}
	szOut[j] = EOS;
	trim(szOut);
	if (szOut[0] == EOS)
	{
		copy(szOut, iMaxLen, "DEFEND");
	}
}

/**
 * ============================================================================
 * Dynamic Boss Tracking (`func_breakable` & Player Bosses)
 * ============================================================================
 */
BindMapBossEntities()
{
	new iRuleCount = ArraySize(g_aMapBossRules);
	if (iRuleCount <= 0)
		return;

	new eRule[MapBossRuleData];
	new szTargetName[MAX_TARGETNAME_LEN];

	new iEnt = MaxClients;
	while ((iEnt = rg_find_ent_by_class(iEnt, "func_breakable")) > 0)
	{
		get_entvar(iEnt, var_targetname, szTargetName, charsmax(szTargetName));
		if (szTargetName[0] == EOS)
			continue;

		for (new i = 0; i < iRuleCount; i++)
		{
			ArrayGetArray(g_aMapBossRules, i, eRule);
			if (equali(szTargetName, eRule[MB_TARGETNAME]))
			{
				RegisterBossInternal(iEnt, eRule[MB_NAME], eRule[MB_BASE_HP], eRule[MB_HP_PER_HUMAN], false);
				break;
			}
		}
	}
}

public Ham_BreakableDamage_Post(iEnt, iInflictor, iAttacker, Float:flDamage, iDamageBits)
{
	#pragma unused iInflictor, iAttacker, flDamage, iDamageBits

	new iSlot = FindBossSlotByEnt(iEnt);
	if (iSlot == REZE_INVALID_ID)
		return HAM_IGNORED;

	// First damage activates & scales HP dynamically by current alive human count
	if (!g_eBosses[iSlot][BOSS_SCALED])
	{
		ActivateAndScaleBoss(iSlot);
	}

	new Float:flHp = Float:get_entvar(iEnt, var_health);
	g_eBosses[iSlot][BOSS_CUR_HP] = floatmax(0.0, flHp);
	g_eBosses[iSlot][BOSS_LAST_HIT] = get_gametime();
	g_iActiveBossSlot = iSlot;

	return HAM_IGNORED;
}

public Ham_BreakableKilled_Post(iEnt, iAttacker, iShouldGib)
{
	#pragma unused iShouldGib

	new iSlot = FindBossSlotByEnt(iEnt);
	if (iSlot == REZE_INVALID_ID)
		return HAM_IGNORED;

	HandleBossDefeated(iSlot, reze_is_valid_player(iAttacker) ? iAttacker : 0);
	return HAM_IGNORED;
}

bool:RegisterBossInternal(iEnt, const szName[], Float:flBaseHp, Float:flHpPerHuman, bool:bActivateNow)
{
	new bool:bIsPlayer = reze_is_valid_player(iEnt);
	if (bIsPlayer)
	{
		if (!is_user_connected(iEnt))
			return false;
	}
	else if (is_nullent(iEnt))
	{
		return false;
	}

	new iSlot = FindBossSlotByEnt(iEnt);
	if (iSlot == REZE_INVALID_ID)
	{
		for (new i = 0; i < MAX_BOSSES; i++)
		{
			if (!g_eBosses[i][BOSS_ACTIVE])
			{
				iSlot = i;
				break;
			}
		}
	}

	if (iSlot == REZE_INVALID_ID)
		return false;

	g_eBosses[iSlot][BOSS_ACTIVE] = true;
	g_eBosses[iSlot][BOSS_SCALED] = false;
	g_eBosses[iSlot][BOSS_IS_PLAYER] = bIsPlayer;
	g_eBosses[iSlot][BOSS_ENT] = iEnt;
	if (szName[0] != EOS)
		copy(g_eBosses[iSlot][BOSS_NAME], MAX_BOSS_NAME_LEN - 1, szName);
	else
		copy(g_eBosses[iSlot][BOSS_NAME], MAX_BOSS_NAME_LEN - 1, "Boss");
	g_eBosses[iSlot][BOSS_BASE_HP] = floatmax(1.0, flBaseHp);
	g_eBosses[iSlot][BOSS_HP_PER_HUMAN] = floatmax(0.0, flHpPerHuman);
	g_eBosses[iSlot][BOSS_MAX_HP] = g_eBosses[iSlot][BOSS_BASE_HP];
	g_eBosses[iSlot][BOSS_CUR_HP] = g_eBosses[iSlot][BOSS_BASE_HP];
	g_eBosses[iSlot][BOSS_LAST_HIT] = get_gametime();

	if (bActivateNow)
	{
		ActivateAndScaleBoss(iSlot);
	}

	return true;
}

ActivateAndScaleBoss(iSlot)
{
	new iEnt = g_eBosses[iSlot][BOSS_ENT];
	new iHumans = max(1, reze_get_alive_humans());
	new Float:flScaledHp = g_eBosses[iSlot][BOSS_BASE_HP] + float(iHumans) * g_eBosses[iSlot][BOSS_HP_PER_HUMAN];

	g_eBosses[iSlot][BOSS_SCALED] = true;
	g_eBosses[iSlot][BOSS_MAX_HP] = flScaledHp;
	g_eBosses[iSlot][BOSS_CUR_HP] = flScaledHp;
	g_iActiveBossSlot = iSlot;

	if (g_eBosses[iSlot][BOSS_IS_PLAYER] ? (is_user_alive(iEnt) != 0) : !is_nullent(iEnt))
	{
		set_entvar(iEnt, var_max_health, flScaledHp);
		set_entvar(iEnt, var_health, flScaledHp);
	}

	new iRet;
	ExecuteForward(g_fwBossSpawn, iRet, iEnt, g_eBosses[iSlot][BOSS_NAME], flScaledHp);
}

HandleBossDefeated(iSlot, iKiller)
{
	new iEnt = g_eBosses[iSlot][BOSS_ENT];
	new szName[MAX_BOSS_NAME_LEN];
	copy(szName, charsmax(szName), g_eBosses[iSlot][BOSS_NAME]);

	ClearBossSlot(iSlot);

	if (reze_is_valid_player(iKiller))
	{
		client_print_color(0, print_team_blue, "^4[ReZE]^1 Boss ^3%s^1 was defeated by ^4%n^1!", szName, iKiller);
	}
	else
	{
		client_print_color(0, print_team_blue, "^4[ReZE]^1 Boss ^3%s^1 has been defeated!", szName);
	}

	new iRet;
	ExecuteForward(g_fwBossKilled, iRet, iEnt, iKiller, szName);
}

FindBossSlotByEnt(iEnt)
{
	if (iEnt <= 0)
		return REZE_INVALID_ID;

	for (new i = 0; i < MAX_BOSSES; i++)
	{
		if (g_eBosses[i][BOSS_ACTIVE] && g_eBosses[i][BOSS_ENT] == iEnt)
			return i;
	}
	return REZE_INVALID_ID;
}

ClearBossSlot(iSlot)
{
	g_eBosses[iSlot][BOSS_ACTIVE] = false;
	g_eBosses[iSlot][BOSS_SCALED] = false;
	g_eBosses[iSlot][BOSS_ENT] = 0;
	g_eBosses[iSlot][BOSS_NAME][0] = EOS;
	g_eBosses[iSlot][BOSS_CUR_HP] = 0.0;
	g_eBosses[iSlot][BOSS_MAX_HP] = 0.0;

	if (g_iActiveBossSlot == iSlot)
	{
		g_iActiveBossSlot = REZE_INVALID_ID;
		// Promote another scaled active boss if present
		for (new i = 0; i < MAX_BOSSES; i++)
		{
			if (g_eBosses[i][BOSS_ACTIVE] && g_eBosses[i][BOSS_SCALED])
			{
				g_iActiveBossSlot = i;
				break;
			}
		}
	}
}

ClearBossEntity(iEnt)
{
	new iSlot = FindBossSlotByEnt(iEnt);
	if (iSlot != REZE_INVALID_ID)
		ClearBossSlot(iSlot);
}

ClearAllBosses()
{
	for (new i = 0; i < MAX_BOSSES; i++)
	{
		g_eBosses[i][BOSS_ACTIVE] = false;
		g_eBosses[i][BOSS_SCALED] = false;
		g_eBosses[i][BOSS_ENT] = 0;
	}
	g_iActiveBossSlot = REZE_INVALID_ID;
}

/**
 * ============================================================================
 * Dynamic Escape Trigger Zones
 * ============================================================================
 */
CreateEscapeZoneInternal(const Float:vecMins[3], const Float:vecMaxs[3], const szLabel[])
{
	new iEnt = rg_create_entity("info_target");
	if (is_nullent(iEnt))
		return REZE_INVALID_ID;

	new Float:vecRealMins[3], Float:vecRealMaxs[3], Float:vecOrigin[3];
	new Float:vecRelMins[3], Float:vecRelMaxs[3];

	for (new i = 0; i < 3; i++)
	{
		vecRealMins[i] = floatmin(vecMins[i], vecMaxs[i]);
		vecRealMaxs[i] = floatmax(vecMins[i], vecMaxs[i]);
		vecOrigin[i] = (vecRealMins[i] + vecRealMaxs[i]) * 0.5;
		vecRelMins[i] = vecRealMins[i] - vecOrigin[i];
		vecRelMaxs[i] = vecRealMaxs[i] - vecOrigin[i];
	}

	set_entvar(iEnt, var_classname, "reze_escape_zone");
	if (szLabel[0] != EOS)
		set_entvar(iEnt, var_targetname, szLabel);
	else
		set_entvar(iEnt, var_targetname, "ESCAPE");
	set_entvar(iEnt, var_movetype, MOVETYPE_NONE);
	set_entvar(iEnt, var_solid, SOLID_TRIGGER);
	set_entvar(iEnt, var_effects, EF_NODRAW);
	set_entvar(iEnt, var_origin, vecOrigin);

	DispatchSpawn(iEnt);
	entity_set_size(iEnt, vecRelMins, vecRelMaxs);
	SetTouch(iEnt, "EscapeZone_Touch");

	ArrayPushCell(g_aEscapeZones, iEnt);
	return iEnt;
}

ClearEscapeZones()
{
	if (g_aEscapeZones == Invalid_Array)
		return;

	new iCount = ArraySize(g_aEscapeZones);
	for (new i = 0; i < iCount; i++)
	{
		new iEnt = ArrayGetCell(g_aEscapeZones, i);
		if (!is_nullent(iEnt))
		{
			SetTouch(iEnt, "");
			rg_remove_entity(iEnt);
		}
	}
	ArrayClear(g_aEscapeZones);
}

public EscapeZone_Touch(const iEnt, const iOther)
{
	#pragma unused iEnt

	if (g_bEscapeTriggeredThisRound)
		return;

	if (reze_get_game_state() != REZE_STATE_ACTIVE)
		return;

	if (!reze_is_valid_player(iOther) || !g_bAliveCache[iOther] || g_iTeamCache[iOther] != REZE_TEAM_HUMAN)
		return;

	TriggerEscapeInternal(iOther);
}

bool:TriggerEscapeInternal(iActivator)
{
	if (g_bEscapeTriggeredThisRound)
		return false;

	g_bEscapeTriggeredThisRound = true;

	if (reze_is_valid_player(iActivator) && is_user_connected(iActivator))
	{
		client_print_color(0, print_team_blue, "^4[ReZE]^1 ^3%n^1 reached the escape zone — ^4Humans Escaped^1!", iActivator);
	}
	else
	{
		client_print_color(0, print_team_blue, "^4[ReZE]^1 Escape complete — ^4Humans Escaped^1!");
	}

	new iRet;
	ExecuteForward(g_fwEscapeTriggered, iRet, iActivator);

	if (iRet < REZE_SUPERCEDE)
	{
		reze_end_round(REZE_WIN_HUMANS_ESCAPED);
	}

	return true;
}

/**
 * ============================================================================
 * Defend Timer, Stage & Leader Internal Helpers
 * ============================================================================
 */
StartDefendInternal(Float:flDuration, const szLabel[], iActivator)
{
	if (flDuration <= 0.0)
		return;

	g_bDefendActive = true;
	g_flDefendEndTime = get_gametime() + flDuration;
	if (szLabel[0] != EOS)
		copy(g_szDefendLabel, charsmax(g_szDefendLabel), szLabel);
	else
		copy(g_szDefendLabel, charsmax(g_szDefendLabel), g_szDefaultDefendLabel);

	new iRet;
	ExecuteForward(g_fwDefendStart, iRet, flDuration, g_szDefendLabel, iActivator);
}

StopDefendInternal(bool:bCompleted)
{
	if (!g_bDefendActive)
		return;

	new szLabel[MAX_DEFEND_LABEL_LEN];
	copy(szLabel, charsmax(szLabel), g_szDefendLabel);

	g_bDefendActive = false;
	g_flDefendEndTime = 0.0;
	g_szDefendLabel[0] = EOS;

	if (bCompleted)
	{
		new iRet;
		ExecuteForward(g_fwDefendEnd, iRet, szLabel);
	}
}

SetStageInternal(iNewStage, const szName[])
{
	new iClamped = max(1, iNewStage);
	new iOldStage = g_iStage;
	g_iStage = iClamped;

	if (szName[0] != EOS)
	{
		copy(g_szStageName, charsmax(g_szStageName), szName);
	}
	else
	{
		formatex(g_szStageName, charsmax(g_szStageName), "Stage %d", iClamped);
	}

	if (iOldStage != iClamped)
	{
		new iRet;
		ExecuteForward(g_fwStageChanged, iRet, iOldStage, iClamped, g_szStageName);
	}
}

bool:SetLeaderInternal(id)
{
	if (id != 0)
	{
		if (!reze_is_valid_player(id) || !is_user_connected(id) || !is_user_alive(id) || !reze_is_human(id))
			return false;
	}

	new iOldLeader = g_iLeader;
	if (iOldLeader == id)
		return true;

	g_iLeader = id;

	new iRet;
	ExecuteForward(g_fwLeaderChanged, iRet, iOldLeader, id);
	return true;
}

/**
 * ============================================================================
 * QoL: `/unstuck` Spiral Hull Search
 * ============================================================================
 */
public Cmd_Unstuck(id)
{
	if (!g_bUnstuckEnabled)
	{
		client_print_color(id, print_team_default, "^4[ReZE]^1 Unstuck is currently disabled.");
		return PLUGIN_HANDLED;
	}

	if (!is_user_alive(id))
	{
		client_print_color(id, print_team_default, "^4[ReZE]^1 You must be alive to use /unstuck.");
		return PLUGIN_HANDLED;
	}

	new Float:flNow = get_gametime();
	if (flNow < g_flUnstuckNext[id])
	{
		client_print_color(id, print_team_default, "^4[ReZE]^1 Please wait ^3%.1f^1s before using /unstuck again.", g_flUnstuckNext[id] - flNow);
		return PLUGIN_HANDLED;
	}

	if (UnstuckPlayerInternal(id))
	{
		g_flUnstuckNext[id] = flNow + g_flUnstuckCooldown;
		client_print_color(id, print_team_blue, "^4[ReZE]^1 You have been unstuck!");
	}
	else
	{
		client_print_color(id, print_team_red, "^4[ReZE]^1 Could not find a free spot nearby.");
	}

	return PLUGIN_HANDLED;
}

bool:UnstuckPlayerInternal(id)
{
	if (!reze_is_valid_player(id) || !is_user_alive(id))
		return false;

	new Float:vecOrigin[3];
	get_entvar(id, var_origin, vecOrigin);

	new iHull = (get_entvar(id, var_flags) & FL_DUCKING) ? HULL_HEAD : HULL_HUMAN;

	// If current position is already completely open, check standing hull too
	if (trace_hull(vecOrigin, iHull, id) == 0 && (iHull == HULL_HUMAN || trace_hull(vecOrigin, HULL_HUMAN, id) == 0))
	{
		// Still nudge slightly upward if requested via native; if free, return true
		return true;
	}

	new Float:vecTry[3];

	// First try vertical lifts directly above current position
	for (new z = 1; z < sizeof(g_flSpiralZOffsets); z++)
	{
		vecTry[0] = vecOrigin[0];
		vecTry[1] = vecOrigin[1];
		vecTry[2] = vecOrigin[2] + g_flSpiralZOffsets[z];

		if (trace_hull(vecTry, iHull, id) == 0)
		{
			TeleportUnstuck(id, vecTry);
			return true;
		}
	}

	// Spiral radial search (32..160 units in 32-unit rings)
	for (new iRing = 1; iRing <= UNSTUCK_MAX_RING; iRing++)
	{
		new Float:flRadius = float(iRing) * 32.0;

		for (new z = 0; z < sizeof(g_flSpiralZOffsets); z++)
		{
			vecTry[2] = vecOrigin[2] + g_flSpiralZOffsets[z];

			for (new d = 0; d < sizeof(g_flSpiralDirs); d++)
			{
				vecTry[0] = vecOrigin[0] + g_flSpiralDirs[d][0] * flRadius;
				vecTry[1] = vecOrigin[1] + g_flSpiralDirs[d][1] * flRadius;

				if (trace_hull(vecTry, iHull, id) == 0)
				{
					TeleportUnstuck(id, vecTry);
					return true;
				}
			}
		}
	}

	return false;
}

TeleportUnstuck(id, const Float:vecPos[3])
{
	set_entvar(id, var_velocity, Float:{ 0.0, 0.0, 0.0 });
	set_entvar(id, var_origin, vecPos);
}

/**
 * ============================================================================
 * Public SDK Natives (`src/include/reze_director.inc`)
 * ============================================================================
 */
public Native_StartDefend(iPlugin, iParams)
{
	#pragma unused iPlugin, iParams
	new Float:flDuration = get_param_f(1);
	new szLabel[MAX_DEFEND_LABEL_LEN];
	get_string(2, szLabel, charsmax(szLabel));
	new iActivator = get_param(3);

	StartDefendInternal(flDuration, szLabel, iActivator);
	return 1;
}

public Native_StopDefend(iPlugin, iParams)
{
	#pragma unused iPlugin, iParams
	StopDefendInternal(false);
	return 1;
}

public bool:Native_IsDefending(iPlugin, iParams)
{
	#pragma unused iPlugin, iParams
	return (g_bDefendActive && g_flDefendEndTime > get_gametime());
}

public Float:Native_GetDefendLeft(iPlugin, iParams)
{
	#pragma unused iPlugin, iParams
	if (!g_bDefendActive)
		return 0.0;

	new Float:flLeft = g_flDefendEndTime - get_gametime();
	return (flLeft > 0.0) ? flLeft : 0.0;
}

public Native_GetDefendLabel(iPlugin, iParams)
{
	#pragma unused iPlugin, iParams
	new iMaxLen = get_param(2);
	if (iMaxLen <= 0)
		return 0;

	return set_string(1, g_bDefendActive ? g_szDefendLabel : "", iMaxLen);
}

public Native_AnnounceTrigger(iPlugin, iParams)
{
	#pragma unused iPlugin, iParams
	new iActivator = get_param(1);
	new szText[MAX_MSG_LEN];
	get_string(2, szText, charsmax(szText));
	new Float:flDefendSecs = get_param_f(3);

	if (reze_is_valid_player(iActivator) && is_user_connected(iActivator))
	{
		client_print_color(0, print_team_blue, "^4[ReZE]^1 ^3%n^1: ^4%s^1", iActivator, szText);
	}
	else
	{
		client_print_color(0, print_team_blue, "^4[ReZE]^1 ^4%s^1", szText);
	}

	if (flDefendSecs > 0.0)
	{
		new szLabel[MAX_DEFEND_LABEL_LEN];
		SanitizeDefendLabel(szText, szLabel, charsmax(szLabel));
		StartDefendInternal(flDefendSecs, szLabel, iActivator);
	}

	new iRet;
	ExecuteForward(g_fwTriggerActivated, iRet, 0, iActivator, "", szText);
	return 1;
}

public Native_GetStage(iPlugin, iParams)
{
	#pragma unused iPlugin, iParams
	return g_iStage;
}

public Native_SetStage(iPlugin, iParams)
{
	#pragma unused iPlugin, iParams
	new iStage = get_param(1);
	new szName[MAX_STAGE_NAME_LEN];
	get_string(2, szName, charsmax(szName));

	SetStageInternal(iStage, szName);
	return 1;
}

public Native_GetStageName(iPlugin, iParams)
{
	#pragma unused iPlugin, iParams
	new iMaxLen = get_param(2);
	if (iMaxLen <= 0)
		return 0;

	return set_string(1, g_szStageName, iMaxLen);
}

public bool:Native_RegisterBoss(iPlugin, iParams)
{
	#pragma unused iPlugin, iParams
	new iEnt = get_param(1);
	new szName[MAX_BOSS_NAME_LEN];
	get_string(2, szName, charsmax(szName));
	new Float:flBaseHp = get_param_f(3);
	new Float:flHpPerHuman = get_param_f(4);

	return RegisterBossInternal(iEnt, szName, flBaseHp, flHpPerHuman, true);
}

public Native_ClearBoss(iPlugin, iParams)
{
	#pragma unused iPlugin, iParams
	new iEnt = get_param(1);
	if (iEnt == 0)
		ClearAllBosses();
	else
		ClearBossEntity(iEnt);
	return 1;
}

public Native_GetActiveBoss(iPlugin, iParams)
{
	#pragma unused iPlugin, iParams
	if (g_iActiveBossSlot == REZE_INVALID_ID || !g_eBosses[g_iActiveBossSlot][BOSS_ACTIVE])
	{
		set_float_byref(1, 0.0);
		set_float_byref(2, 0.0);
		new iMaxLen = get_param(4);
		if (iMaxLen > 0)
			set_string(3, "", iMaxLen);
		return 0;
	}

	new iEnt = g_eBosses[g_iActiveBossSlot][BOSS_ENT];
	new bool:bValid = g_eBosses[g_iActiveBossSlot][BOSS_IS_PLAYER] ? (is_user_alive(iEnt) != 0) : !is_nullent(iEnt);
	if (!bValid)
	{
		ClearBossSlot(g_iActiveBossSlot);
		set_float_byref(1, 0.0);
		set_float_byref(2, 0.0);
		new iMaxLen = get_param(4);
		if (iMaxLen > 0)
			set_string(3, "", iMaxLen);
		return 0;
	}

	new Float:flHp = floatmax(0.0, Float:get_entvar(iEnt, var_health));
	g_eBosses[g_iActiveBossSlot][BOSS_CUR_HP] = flHp;

	set_float_byref(1, flHp);
	set_float_byref(2, g_eBosses[g_iActiveBossSlot][BOSS_MAX_HP]);

	new iMaxLen = get_param(4);
	if (iMaxLen > 0)
	{
		set_string(3, g_eBosses[g_iActiveBossSlot][BOSS_NAME], iMaxLen);
	}

	return iEnt;
}

public Native_CreateEscapeZone(iPlugin, iParams)
{
	#pragma unused iPlugin, iParams
	new Float:vecMins[3], Float:vecMaxs[3];
	get_array_f(1, vecMins, 3);
	get_array_f(2, vecMaxs, 3);

	new szLabel[MAX_DEFEND_LABEL_LEN];
	get_string(3, szLabel, charsmax(szLabel));

	return CreateEscapeZoneInternal(vecMins, vecMaxs, szLabel);
}

public bool:Native_TriggerEscape(iPlugin, iParams)
{
	#pragma unused iPlugin, iParams
	new iActivator = get_param(1);
	return TriggerEscapeInternal(iActivator);
}

public Native_GetLeader(iPlugin, iParams)
{
	#pragma unused iPlugin, iParams
	if (g_iLeader && (!is_user_connected(g_iLeader) || !is_user_alive(g_iLeader)))
	{
		SetLeaderInternal(0);
	}
	return g_iLeader;
}

public bool:Native_SetLeader(iPlugin, iParams)
{
	#pragma unused iPlugin, iParams
	return SetLeaderInternal(get_param(1));
}

public bool:Native_UnstuckPlayer(iPlugin, iParams)
{
	#pragma unused iPlugin, iParams
	return UnstuckPlayerInternal(get_param(1));
}

public bool:Native_GetSemiclip(iPlugin, iParams)
{
	#pragma unused iPlugin, iParams
	return (g_bSemiclipEnabled && g_iSemiclipMode != SEMICLIP_OFF);
}

public Native_SetSemiclip(iPlugin, iParams)
{
	#pragma unused iPlugin, iParams
	g_bSemiclipEnabled = bool:get_param(1);
	if (g_bSemiclipEnabled && g_iSemiclipMode == SEMICLIP_OFF)
	{
		g_iSemiclipMode = SEMICLIP_ALL;
	}
	ApplySemiclipHookState();
	return 1;
}

public Float:Native_GetAfkTime(iPlugin, iParams)
{
	#pragma unused iPlugin, iParams
	new id = get_param(1);
	if (!reze_is_valid_player(id))
		return 0.0;
	return g_flAfkTime[id];
}

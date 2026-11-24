#include <amxmodx>
#include <amxmisc>
#include <reapi>
#include <reze_const>
#include <reze_config>

#define PLUGIN_NAME     "ReZE Core"
#define PLUGIN_AUTHOR   "ReZE Team"

#define TASK_CORE_TICK  1001
#define MAX_PERF_TOKENS 32
#define MAX_PERF_LABEL  48
#define MAX_SOUND_LEN   96
#define MAX_MAP_SPAWNS  64

#define REZE_BIT(%1)         (1 << ((%1) & 31))
#define IS_BIT(%1,%2)        (((%1) & REZE_BIT(%2)) != 0)
#define SET_BIT(%1,%2)       ((%1) |= REZE_BIT(%2))
#define CLR_BIT(%1,%2)       ((%1) &= ~REZE_BIT(%2))

/* ============================================================================
 * Data Structures
 * ============================================================================ */

enum _:ModeData
{
	MODE_KEY[REZE_MAX_KEY_LEN],
	MODE_NAME[REZE_MAX_NAME_LEN],
	MODE_MIN_PLAYERS,
	MODE_WEIGHT,
	bool:MODE_ALLOW_RESPAWN,
	bool:MODE_ALLOW_SHOP
};

enum _:PerfStatData
{
	PERF_LABEL[MAX_PERF_LABEL],
	PERF_COUNT,
	Float:PERF_TOTAL_MS,
	Float:PERF_AVG_MS,
	Float:PERF_MAX_MS,
	Float:PERF_LAST_MS
};

enum _:PerfTokenData
{
	bool:TOKEN_ACTIVE,
	TOKEN_LABEL[MAX_PERF_LABEL],
	Float:TOKEN_START_TIME
};

enum FirstZmSpawnMode
{
	FIRSTZM_SPAWN_TELEPORT = 0,
	FIRSTZM_SPAWN_IN_PLACE_FREEZE
};

/* ============================================================================
 * Cached Configuration
 * ============================================================================ */

static g_iMinPlayers = 2;
static Float:g_flWarmupSeconds = 10.0;
static Float:g_flCountdownSeconds = 15.0;
static g_iFreezeUntilSeconds = 10;
static Float:g_flRoundEndDelay = 5.0;
static Float:g_flFirstZombieRatio = 0.20;
static g_iFirstZombieMin = 1;
static g_iFirstZombieMax = 5;
static Float:g_flDefaultHumanHp = 100.0;
static g_iDefaultHumanArmor = 0;
static Float:g_flDefaultZombieHp = 20000.0;
static Float:g_flDefaultFirstZombieHp = 20000.0;
static bool:g_bZombieRespawnEnabled = true;
static Float:g_flZombieRespawnDelay = 3.0;
static bool:g_bDeadHumanRespawnAsZombie = true;
static bool:g_bCountdownSounds = true;
static bool:g_bAutoJoinTeam = true;
static bool:g_bBlockTeamChange = true;
static bool:g_bDisableCsBuyzone = true;
static FirstZmSpawnMode:g_eFirstZmSpawnMode = FIRSTZM_SPAWN_TELEPORT;
static Float:g_flFirstZmFreezeSeconds = 3.0;

static g_pCvarAutoJoin = 0;
static g_pCvarHumansJoinTeam = 0;
static g_pCvarLimitTeams = 0;
static g_pCvarAutoTeamBalance = 0;
static g_pCvarBuyTime = 0;

static g_szSoundInfect[MAX_SOUND_LEN] = "fvox/biohazard_detected.wav";
static g_szSoundHumanize[MAX_SOUND_LEN] = "items/kevlar.wav";
static g_szSoundCountdown[MAX_SOUND_LEN] = "buttons/blip1.wav";
static g_szSoundEscapeWin[MAX_SOUND_LEN] = "radio/ctwin.wav";
static g_szSoundZombieWin[MAX_SOUND_LEN] = "fvox/warning.wav";

/* ============================================================================
 * Game State & Player Store
 * ============================================================================ */

static RezeGameState:g_eGameState = REZE_STATE_WAITING;
static g_iRoundNumber = 0;
static Float:g_flRoundStartTime = 0.0;
static Float:g_flStateEndTime = 0.0;
static g_iLastCountdownSec = -1;
static g_iLastWarmupSec = -1;
static bool:g_bWarmupDone = false;
static bool:g_bRoundEnded = false;
static bool:g_bEndingByCore = false;
static bool:g_bCountdownFrozen = false;
static g_iTickCounter = 0;

static g_iConnectedBits = 0;
static g_iAliveBits = 0;
static g_iFrozenByCoreBits = 0;
static g_iAliveHumans = 0;
static g_iAliveZombies = 0;
static g_iActivePlayers = 0;

static RezeTeam:g_PlayerTeam[MAX_PLAYERS + 1];
static RezeRole:g_PlayerRole[MAX_PLAYERS + 1];
static RezeTeam:g_PendingRespawnTeam[MAX_PLAYERS + 1];
static Float:g_flInfectTime[MAX_PLAYERS + 1];
static Float:g_flRespawnAt[MAX_PLAYERS + 1];
static g_iLastFirstZmRound[MAX_PLAYERS + 1];
static bool:g_bPendingAutoJoin[MAX_PLAYERS + 1];
static bool:g_bAutoJoining[MAX_PLAYERS + 1];
static Float:g_flFirstZmFreezeUntil[MAX_PLAYERS + 1];
static bool:g_bHasRoundSpawn[MAX_PLAYERS + 1];
static Float:g_vecRoundSpawnOrigin[MAX_PLAYERS + 1][3];
static Float:g_vecRoundSpawnAngles[MAX_PLAYERS + 1][3];

static Float:g_vecMapSpawnOrigin[MAX_MAP_SPAWNS][3];
static Float:g_vecMapSpawnAngles[MAX_MAP_SPAWNS][3];
static g_iMapSpawnCount = 0;
static g_iNextSpawnCursor = 0;

/* ============================================================================
 * Round Mode Registry
 * ============================================================================ */

static Array:g_aModes = Invalid_Array;
static Trie:g_tModeMap = Invalid_Trie;
static g_iCurrentMode = REZE_INVALID_ID;
static g_iNextMode = REZE_INVALID_ID;

/* ============================================================================
 * Micro-Profiler (`reze_perf`)
 * ============================================================================ */

static Array:g_aPerfStats = Invalid_Array;
static Trie:g_tPerfMap = Invalid_Trie;
static g_PerfTokens[MAX_PERF_TOKENS][PerfTokenData];

/* ============================================================================
 * Multi-Forward Handles
 * ============================================================================ */

static g_fwdStateChanged = INVALID_HANDLE;
static g_fwdRoundStart = INVALID_HANDLE;
static g_fwdCountdownTick = INVALID_HANDLE;
static g_fwdModeSelectPre = INVALID_HANDLE;
static g_fwdModeStart = INVALID_HANDLE;
static g_fwdRoundEnd = INVALID_HANDLE;
static g_fwdInfectPre = INVALID_HANDLE;
static g_fwdInfectPost = INVALID_HANDLE;
static g_fwdHumanizePre = INVALID_HANDLE;
static g_fwdHumanizePost = INVALID_HANDLE;
static g_fwdPlayerSpawnPost = INVALID_HANDLE;
static g_fwdTick10Hz = INVALID_HANDLE;
static g_fwdTick1Hz = INVALID_HANDLE;

/* ============================================================================
 * Lifecycle
 * ============================================================================ */

public plugin_natives()
{
	register_library(REZE_LIB_CORE);

	// Game State & Round Queries
	register_native("reze_get_game_state",          "Native_GetGameState");
	register_native("reze_get_round_number",        "Native_GetRoundNumber");
	register_native("reze_get_state_time_left",     "Native_GetStateTimeLeft");
	register_native("reze_get_round_elapsed",       "Native_GetRoundElapsed");
	register_native("reze_get_alive_humans",        "Native_GetAliveHumans");
	register_native("reze_get_alive_zombies",       "Native_GetAliveZombies");
	register_native("reze_get_total_active_players","Native_GetTotalActivePlayers");
	register_native("reze_end_round",               "Native_EndRound");

	// Player State & Role API
	register_native("reze_get_player_team",         "Native_GetPlayerTeam");
	register_native("reze_get_player_role",         "Native_GetPlayerRole");
	register_native("reze_is_human",                "Native_IsHuman");
	register_native("reze_is_zombie",               "Native_IsZombie");
	register_native("reze_is_first_zombie",         "Native_IsFirstZombie");
	register_native("reze_is_boss",                 "Native_IsBoss");
	register_native("reze_is_hero",                 "Native_IsHero");
	register_native("reze_infect_player",           "Native_InfectPlayer");
	register_native("reze_humanize_player",         "Native_HumanizePlayer");
	register_native("reze_set_player_role",         "Native_SetPlayerRole");
	register_native("reze_respawn_player",          "Native_RespawnPlayer");

	// Round Mode Registry
	register_native("reze_register_mode",           "Native_RegisterMode");
	register_native("reze_find_mode",               "Native_FindMode");
	register_native("reze_get_mode_count",          "Native_GetModeCount");
	register_native("reze_get_current_mode",        "Native_GetCurrentMode");
	register_native("reze_get_next_mode",           "Native_GetNextMode");
	register_native("reze_set_next_mode",           "Native_SetNextMode");
	register_native("reze_get_mode_key",            "Native_GetModeKey");
	register_native("reze_get_mode_name",           "Native_GetModeName");
	register_native("reze_is_mode_respawn_allowed", "Native_IsModeRespawnAllowed");
	register_native("reze_is_mode_shop_allowed",    "Native_IsModeShopAllowed");

	// Micro-Profiler
	register_native("reze_perf_begin",              "Native_PerfBegin");
	register_native("reze_perf_end",                "Native_PerfEnd");
	register_native("reze_perf_get_avg_ms",         "Native_PerfGetAvgMs");
	register_native("reze_perf_get_max_ms",         "Native_PerfGetMaxMs");
}

public plugin_precache()
{
	LoadConfig();

	SafePrecacheSound(g_szSoundInfect);
	SafePrecacheSound(g_szSoundHumanize);
	SafePrecacheSound(g_szSoundCountdown);
	SafePrecacheSound(g_szSoundEscapeWin);
	SafePrecacheSound(g_szSoundZombieWin);
}

public plugin_init()
{
	register_plugin(PLUGIN_NAME, REZE_VERSION_STR, PLUGIN_AUTHOR);
	register_dictionary("reze.txt");

	g_aModes = ArrayCreate(ModeData, 8);
	g_tModeMap = TrieCreate();

	g_aPerfStats = ArrayCreate(PerfStatData, 16);
	g_tPerfMap = TrieCreate();

	// Create Core Forwards
	g_fwdStateChanged   = CreateMultiForward("reze_fw_state_changed",    ET_IGNORE,   FP_CELL, FP_CELL);
	g_fwdRoundStart     = CreateMultiForward("reze_fw_round_start",      ET_IGNORE,   FP_CELL);
	g_fwdCountdownTick  = CreateMultiForward("reze_fw_countdown_tick",   ET_IGNORE,   FP_CELL);
	g_fwdModeSelectPre  = CreateMultiForward("reze_fw_mode_select_pre",  ET_CONTINUE, FP_CELL);
	g_fwdModeStart      = CreateMultiForward("reze_fw_mode_start",       ET_IGNORE,   FP_CELL);
	g_fwdRoundEnd       = CreateMultiForward("reze_fw_round_end",        ET_IGNORE,   FP_CELL, FP_CELL);
	g_fwdInfectPre      = CreateMultiForward("reze_fw_infect_pre",       ET_CONTINUE, FP_CELL, FP_CELL, FP_CELL);
	g_fwdInfectPost     = CreateMultiForward("reze_fw_infect_post",      ET_IGNORE,   FP_CELL, FP_CELL, FP_CELL);
	g_fwdHumanizePre    = CreateMultiForward("reze_fw_humanize_pre",     ET_CONTINUE, FP_CELL, FP_CELL);
	g_fwdHumanizePost   = CreateMultiForward("reze_fw_humanize_post",    ET_IGNORE,   FP_CELL, FP_CELL);
	g_fwdPlayerSpawnPost= CreateMultiForward("reze_fw_player_spawn_post",ET_IGNORE,   FP_CELL, FP_CELL);
	g_fwdTick10Hz       = CreateMultiForward("reze_fw_tick_10hz",        ET_IGNORE,   FP_FLOAT);
	g_fwdTick1Hz        = CreateMultiForward("reze_fw_tick_1hz",         ET_IGNORE,   FP_FLOAT);

	// ReGameDLL Hooks
	RegisterHookChain(RG_CSGameRules_RestartRound,       "RG_RestartRound_Post",       true);
	RegisterHookChain(RG_CSGameRules_CheckWinConditions, "RG_CheckWinConditions_Pre",  false);
	RegisterHookChain(RG_RoundEnd,                       "RG_RoundEnd_Pre",            false);
	RegisterHookChain(RG_CSGameRules_FPlayerCanRespawn,  "RG_FPlayerCanRespawn_Pre",   false);
	RegisterHookChain(RG_CBasePlayer_Spawn,              "RG_PlayerSpawn_Post",        true);
	RegisterHookChain(RG_CBasePlayer_Killed,             "RG_PlayerKilled_Post",       true);
	RegisterHookChain(RG_CBasePlayer_ResetMaxSpeed,      "RG_ResetMaxSpeed_Post",      true);
	RegisterHookChain(RG_CBasePlayerWeapon_DefaultDeploy,"RG_WeaponDefaultDeploy_Post",true);
	RegisterHookChain(RG_CBasePlayer_HasRestrictItem,    "RG_HasRestrictItem_Pre",     false);
	RegisterHookChain(RG_ShowVGUIMenu,                   "RG_ShowVGUIMenu_Pre",        false);
	RegisterHookChain(RG_HandleMenu_ChooseTeam,          "RG_HandleMenu_ChooseTeam_Pre", false);

	// Cache ReGameDLL cvar pointers for auto-join, team lock & CS buyzone enforcement
	g_pCvarAutoJoin        = get_cvar_pointer("mp_auto_join_team");
	g_pCvarHumansJoinTeam  = get_cvar_pointer("humans_join_team");
	g_pCvarLimitTeams      = get_cvar_pointer("mp_limitteams");
	g_pCvarAutoTeamBalance = get_cvar_pointer("mp_autoteambalance");
	g_pCvarBuyTime         = get_cvar_pointer("mp_buytime");

	// Team-switch & CS buyzone blocking client commands
	register_clcmd("chooseteam", "ClCmd_ChooseTeam");
	register_clcmd("jointeam",   "ClCmd_JoinTeam");
	register_clcmd("joinclass",  "ClCmd_JoinClass");
	register_clcmd("buy",        "ClCmd_BlockCsBuy");
	register_clcmd("buyequip",   "ClCmd_BlockCsBuy");
	register_clcmd("autobuy",    "ClCmd_BlockCsBuy");
	register_clcmd("rebuy",      "ClCmd_BlockCsBuy");
	register_clcmd("vest",       "ClCmd_BlockCsBuy");
	register_clcmd("vesthelm",   "ClCmd_BlockCsBuy");
	register_clcmd("cl_autobuy", "ClCmd_BlockCsBuy");
	register_clcmd("cl_rebuy",   "ClCmd_BlockCsBuy");

	// Profiler console command
	register_concmd("reze_perf", "ConCmd_Perf", ADMIN_RCON, "[reset] - Display or reset ReZE micro-profiler telemetry");

	// Unified 10Hz / 1Hz Scheduler (single repeating task for the entire engine)
	set_task_ex(0.1, "Task_CoreTick", TASK_CORE_TICK, .flags = SetTask_Repeat);

	server_print("[ReZE Core] Initialized ReZE Engine v%s (API %d).", REZE_VERSION_STR, REZE_API_VERSION);
}

public plugin_cfg()
{
	ApplyTeamJoinCvars();
	CacheMapSpawnPoints();
}

public plugin_end()
{
	remove_task(TASK_CORE_TICK);

	if (g_aModes != Invalid_Array)      ArrayDestroy(g_aModes);
	if (g_tModeMap != Invalid_Trie)     TrieDestroy(g_tModeMap);
	if (g_aPerfStats != Invalid_Array)  ArrayDestroy(g_aPerfStats);
	if (g_tPerfMap != Invalid_Trie)     TrieDestroy(g_tPerfMap);

	DestroyForwardSafe(g_fwdStateChanged);
	DestroyForwardSafe(g_fwdRoundStart);
	DestroyForwardSafe(g_fwdCountdownTick);
	DestroyForwardSafe(g_fwdModeSelectPre);
	DestroyForwardSafe(g_fwdModeStart);
	DestroyForwardSafe(g_fwdRoundEnd);
	DestroyForwardSafe(g_fwdInfectPre);
	DestroyForwardSafe(g_fwdInfectPost);
	DestroyForwardSafe(g_fwdHumanizePre);
	DestroyForwardSafe(g_fwdHumanizePost);
	DestroyForwardSafe(g_fwdPlayerSpawnPost);
	DestroyForwardSafe(g_fwdTick10Hz);
	DestroyForwardSafe(g_fwdTick1Hz);
}

public reze_fw_config_reloaded(revision)
{
	LoadConfig();
	ApplyTeamJoinCvars();
}

/* ============================================================================
 * Client Connection Lifecycle
 * ============================================================================ */

public client_putinserver(id)
{
	SET_BIT(g_iConnectedBits, id);
	CLR_BIT(g_iAliveBits, id);
	CLR_BIT(g_iFrozenByCoreBits, id);
	g_PlayerTeam[id] = REZE_TEAM_NONE;
	g_PlayerRole[id] = REZE_ROLE_NONE;
	g_PendingRespawnTeam[id] = REZE_TEAM_NONE;
	g_flInfectTime[id] = 0.0;
	g_flRespawnAt[id] = 0.0;
	g_iLastFirstZmRound[id] = 0;
	g_bPendingAutoJoin[id] = false;
	g_bAutoJoining[id] = false;
	g_flFirstZmFreezeUntil[id] = 0.0;
	g_bHasRoundSpawn[id] = false;
}

public client_disconnected(id)
{
	new bool:bWasHuman = (g_PlayerTeam[id] == REZE_TEAM_HUMAN);
	new bool:bWasZombie = (g_PlayerTeam[id] == REZE_TEAM_ZOMBIE);

	CLR_BIT(g_iConnectedBits, id);
	CLR_BIT(g_iAliveBits, id);
	CLR_BIT(g_iFrozenByCoreBits, id);
	g_PlayerTeam[id] = REZE_TEAM_NONE;
	g_PlayerRole[id] = REZE_ROLE_NONE;
	g_PendingRespawnTeam[id] = REZE_TEAM_NONE;
	g_flInfectTime[id] = 0.0;
	g_flRespawnAt[id] = 0.0;
	g_iLastFirstZmRound[id] = 0;
	g_bPendingAutoJoin[id] = false;
	g_bAutoJoining[id] = false;
	g_flFirstZmFreezeUntil[id] = 0.0;
	g_bHasRoundSpawn[id] = false;

	RecalcPlayerCounts();

	if (g_eGameState == REZE_STATE_ACTIVE && !g_bRoundEnded)
	{
		if (bWasHuman && g_iAliveHumans == 0 && g_iActivePlayers > 0)
		{
			EndRoundInternal(REZE_WIN_ZOMBIES_INFECTED_ALL, g_flRoundEndDelay);
		}
		else if (bWasZombie && g_iAliveZombies == 0 && !IsCurrentModeRespawnAllowed() && g_iAliveHumans > 0)
		{
			EndRoundInternal(REZE_WIN_HUMANS_ELIMINATED_ZM, g_flRoundEndDelay);
		}
	}
	else if (g_iActivePlayers < g_iMinPlayers && g_eGameState != REZE_STATE_WAITING)
	{
		SetGameState(REZE_STATE_WAITING);
		g_flStateEndTime = 0.0;
	}
}

/* ============================================================================
 * ReGameDLL Hooks
 * ============================================================================ */

public RG_RestartRound_Post()
{
	new bool:bCompleteReset = bool:get_member_game(m_bCompleteReset);
	if (bCompleteReset || g_iRoundNumber <= 0)
	{
		g_iRoundNumber = 1;
	}
	else
	{
		g_iRoundNumber++;
	}

	g_bRoundEnded = false;
	g_bEndingByCore = false;
	g_bCountdownFrozen = false;
	g_iNextSpawnCursor = 0;
	ClearAllFirstZmFreezes();
	UnfreezeAllPlayers();
	ReleaseCountdownHoldAll();
	g_iCurrentMode = REZE_INVALID_ID;
	g_iLastCountdownSec = -1;
	g_iLastWarmupSec = -1;
	g_flRoundStartTime = get_gametime();

	// Reset per-round player states before spawns complete
	for (new id = 1; id <= MaxClients; id++)
	{
		g_flRespawnAt[id] = 0.0;
		g_PendingRespawnTeam[id] = REZE_TEAM_NONE;
		g_flInfectTime[id] = 0.0;
		g_bHasRoundSpawn[id] = false;

		if (IS_BIT(g_iConnectedBits, id) && is_user_connected(id))
		{
			new iTeam = get_user_team(id);
			if (iTeam == 1 || iTeam == 2)
			{
				g_PlayerTeam[id] = REZE_TEAM_HUMAN;
				g_PlayerRole[id] = REZE_ROLE_HUMAN;
				if (iTeam != 2)
				{
					rg_set_user_team(id, TEAM_CT, MODEL_UNASSIGNED, true, false);
				}
			}
			else
			{
				g_PlayerTeam[id] = REZE_TEAM_NONE;
				g_PlayerRole[id] = REZE_ROLE_NONE;
			}
		}
	}

	RecalcPlayerCounts();

	if (g_iActivePlayers < g_iMinPlayers)
	{
		g_flStateEndTime = 0.0;
		SetGameState(REZE_STATE_WAITING);
	}
	else if (!g_bWarmupDone && g_flWarmupSeconds > 0.0)
	{
		g_flStateEndTime = g_flRoundStartTime + g_flWarmupSeconds;
		g_iLastWarmupSec = -1;
		SetGameState(REZE_STATE_WARMUP);
		client_print_color(0, print_team_default, "%L %L",
			LANG_PLAYER, "REZE_PREFIX",
			LANG_PLAYER, "REZE_WARMUP_START",
			floatround(g_flWarmupSeconds, floatround_ceil));
	}
	else
	{
		g_bWarmupDone = true;
		g_flStateEndTime = g_flRoundStartTime + g_flCountdownSeconds;
		SetGameState(REZE_STATE_COUNTDOWN);

		if (g_iFreezeUntilSeconds > 0 && floatround(g_flCountdownSeconds, floatround_ceil) > g_iFreezeUntilSeconds)
		{
			g_bCountdownFrozen = true;
			ApplyCountdownHoldAll();
		}
	}

	new iRet;
	ExecuteForward(g_fwdRoundStart, iRet, g_iRoundNumber);

	return HC_CONTINUE;
}

public RG_CheckWinConditions_Pre()
{
	// Allow initial Game Commencing before the match has started, and allow core-driven round ends
	if (g_bEndingByCore || !bool:get_member_game(m_bGameStarted))
	{
		return HC_CONTINUE;
	}

	return HC_SUPERCEDE;
}

public RG_RoundEnd_Pre(WinStatus:status, ScenarioEventEndRound:event, Float:tmDelay)
{
	if (g_bEndingByCore)
	{
		return HC_CONTINUE;
	}

	if (event == ROUND_GAME_COMMENCE || event == ROUND_GAME_RESTART)
	{
		if (event == ROUND_GAME_RESTART)
		{
			g_bWarmupDone = false;
		}
		if (g_iRoundNumber > 0 && !g_bRoundEnded)
		{
			g_bRoundEnded = true;
			SetGameState(REZE_STATE_ROUND_END);
			new iRet;
			ExecuteForward(g_fwdRoundEnd, iRet, _:REZE_WIN_DRAW, g_iCurrentMode);
		}
		return HC_CONTINUE;
	}

	// Round timer expired
	if (IsRoundExpireEvent(event))
	{
		if (g_eGameState == REZE_STATE_ACTIVE && !g_bRoundEnded)
		{
			new RezeWinReason:eReason = (g_iAliveHumans > 0) ? REZE_WIN_HUMANS_SURVIVED : REZE_WIN_ZOMBIES_INFECTED_ALL;
			g_bRoundEnded = true;
			SetGameState(REZE_STATE_ROUND_END);

			new WinStatus:eNewWin = (eReason == REZE_WIN_HUMANS_SURVIVED) ? WINSTATUS_CTS : WINSTATUS_TERRORISTS;
			SetHookChainArg(1, ATYPE_INTEGER, _:eNewWin);
			SetHookChainArg(3, ATYPE_FLOAT, g_flRoundEndDelay);

			PlayWinAudio(eReason);

			new iRet;
			ExecuteForward(g_fwdRoundEnd, iRet, _:eReason, g_iCurrentMode);
			return HC_CONTINUE;
		}

		// Suppress timer expiry during waiting/warmup/countdown
		if (g_eGameState == REZE_STATE_WAITING || g_eGameState == REZE_STATE_WARMUP || g_eGameState == REZE_STATE_COUNTDOWN)
		{
			SetHookChainReturn(ATYPE_BOOL, false);
			return HC_SUPERCEDE;
		}
	}

	// Any other map-driven round termination
	if (!g_bRoundEnded && g_eGameState == REZE_STATE_ACTIVE)
	{
		new RezeWinReason:eReason = REZE_WIN_DRAW;
		if (status == WINSTATUS_CTS)
		{
			eReason = REZE_WIN_HUMANS_ESCAPED;
		}
		else if (status == WINSTATUS_TERRORISTS)
		{
			eReason = REZE_WIN_ZOMBIES_INFECTED_ALL;
		}

		g_bRoundEnded = true;
		SetGameState(REZE_STATE_ROUND_END);

		new iRet;
		ExecuteForward(g_fwdRoundEnd, iRet, _:eReason, g_iCurrentMode);
	}

	return HC_CONTINUE;
}

public RG_FPlayerCanRespawn_Pre(const id)
{
	if (!reze_is_valid_player(id))
	{
		return HC_CONTINUE;
	}

	if (g_eGameState == REZE_STATE_WAITING || g_eGameState == REZE_STATE_WARMUP || g_eGameState == REZE_STATE_COUNTDOWN)
	{
		SetHookChainReturn(ATYPE_INTEGER, 1);
		return HC_SUPERCEDE;
	}

	if (g_eGameState == REZE_STATE_ACTIVE)
	{
		if (g_PendingRespawnTeam[id] != REZE_TEAM_NONE || (g_PlayerTeam[id] == REZE_TEAM_ZOMBIE && IsCurrentModeRespawnAllowed()))
		{
			SetHookChainReturn(ATYPE_INTEGER, 1);
			return HC_SUPERCEDE;
		}
	}

	return HC_CONTINUE;
}

public RG_PlayerSpawn_Post(const id)
{
	if (!reze_is_valid_player(id) || !is_user_alive(id))
	{
		return HC_CONTINUE;
	}

	new TeamName:csTeam = get_member(id, m_iTeam);
	if (csTeam != TEAM_CT && csTeam != TEAM_TERRORIST)
	{
		// Skip pre-team-selection initial connect spawn so CS/YaPB team joining completes cleanly
		return HC_CONTINUE;
	}

	SET_BIT(g_iConnectedBits, id);
	SET_BIT(g_iAliveBits, id);
	g_flRespawnAt[id] = 0.0;

	new RezeTeam:eTargetTeam = REZE_TEAM_HUMAN;
	if (g_PendingRespawnTeam[id] != REZE_TEAM_NONE)
	{
		eTargetTeam = g_PendingRespawnTeam[id];
		g_PendingRespawnTeam[id] = REZE_TEAM_NONE;
	}
	else if (g_eGameState == REZE_STATE_ACTIVE && g_PlayerTeam[id] == REZE_TEAM_ZOMBIE)
	{
		eTargetTeam = REZE_TEAM_ZOMBIE;
	}

	g_PlayerTeam[id] = eTargetTeam;
	if (eTargetTeam == REZE_TEAM_ZOMBIE)
	{
		if (g_PlayerRole[id] != REZE_ROLE_FIRST_ZOMBIE && g_PlayerRole[id] != REZE_ROLE_BOSS)
		{
			g_PlayerRole[id] = REZE_ROLE_ZOMBIE;
		}

		if (csTeam != TEAM_TERRORIST)
		{
			rg_set_user_team(id, TEAM_TERRORIST, MODEL_UNASSIGNED, true, false);
		}

		ApplyZombieEquipment(id, g_PlayerRole[id] == REZE_ROLE_FIRST_ZOMBIE);
	}
	else
	{
		if (g_PlayerRole[id] != REZE_ROLE_HERO)
		{
			g_PlayerRole[id] = REZE_ROLE_HUMAN;
		}

		if (csTeam != TEAM_CT)
		{
			rg_set_user_team(id, TEAM_CT, MODEL_UNASSIGNED, true, false);
		}

		ApplyHumanDefaults(id);

		// Record the player's own round-start spawn origin & angles so First-Zombie
		// teleport_spawn returns them to their exact personal spawn point.
		if (!g_bHasRoundSpawn[id] || g_eGameState != REZE_STATE_ACTIVE)
		{
			get_entvar(id, var_origin, g_vecRoundSpawnOrigin[id]);
			get_entvar(id, var_angles, g_vecRoundSpawnAngles[id]);
			g_bHasRoundSpawn[id] = true;
		}
	}

	if (IS_BIT(g_iFrozenByCoreBits, id))
	{
		UnfreezePlayer(id);
	}

	RecalcPlayerCounts();

	new iRet;
	ExecuteForward(g_fwdPlayerSpawnPost, iRet, id, _:g_PlayerTeam[id]);

	if (g_eGameState == REZE_STATE_COUNTDOWN && g_bCountdownFrozen)
	{
		ApplyCountdownHoldPlayer(id, true);
	}

	return HC_CONTINUE;
}

public RG_PlayerKilled_Post(const victim, pevAttacker, iGib)
{
	if (!reze_is_valid_player(victim))
	{
		return HC_CONTINUE;
	}

	CLR_BIT(g_iAliveBits, victim);
	if (g_flFirstZmFreezeUntil[victim] > 0.0)
	{
		g_flFirstZmFreezeUntil[victim] = 0.0;
		UnfreezePlayer(victim);
	}
	RecalcPlayerCounts();

	new Float:flNow = get_gametime();

	if (g_eGameState == REZE_STATE_WAITING || g_eGameState == REZE_STATE_WARMUP)
	{
		g_PendingRespawnTeam[victim] = REZE_TEAM_HUMAN;
		g_flRespawnAt[victim] = flNow + 2.0;
		return HC_CONTINUE;
	}

	if (g_eGameState == REZE_STATE_ACTIVE && !g_bRoundEnded)
	{
		if (g_PlayerTeam[victim] == REZE_TEAM_ZOMBIE)
		{
			if (IsCurrentModeRespawnAllowed())
			{
				g_PendingRespawnTeam[victim] = REZE_TEAM_ZOMBIE;
				g_flRespawnAt[victim] = flNow + g_flZombieRespawnDelay;
			}
			else if (g_iAliveZombies == 0)
			{
				EndRoundInternal(REZE_WIN_HUMANS_ELIMINATED_ZM, g_flRoundEndDelay);
			}
		}
		else if (g_PlayerTeam[victim] == REZE_TEAM_HUMAN)
		{
			if (g_iAliveHumans == 0)
			{
				EndRoundInternal(REZE_WIN_ZOMBIES_INFECTED_ALL, g_flRoundEndDelay);
			}
			else if (g_bDeadHumanRespawnAsZombie && IsCurrentModeRespawnAllowed())
			{
				g_PlayerTeam[victim] = REZE_TEAM_ZOMBIE;
				g_PlayerRole[victim] = REZE_ROLE_ZOMBIE;
				g_PendingRespawnTeam[victim] = REZE_TEAM_ZOMBIE;
				g_flRespawnAt[victim] = flNow + g_flZombieRespawnDelay;
			}
		}
	}

	return HC_CONTINUE;
}

/* ============================================================================
 * Unified 10Hz / 1Hz Scheduler
 * ============================================================================ */

public Task_CoreTick()
{
	new Float:flNow = get_gametime();
	new iTok10 = PerfBeginInternal("core.tick_10hz");

	// Process queued respawns, first-zombie unfreeze timers & fallback auto-joins
	for (new id = 1; id <= MaxClients; id++)
	{
		if (g_flFirstZmFreezeUntil[id] > 0.0 && flNow >= g_flFirstZmFreezeUntil[id])
		{
			g_flFirstZmFreezeUntil[id] = 0.0;
			UnfreezePlayer(id);
			if (IS_BIT(g_iConnectedBits, id) && is_user_alive(id))
			{
				client_print_color(id, print_team_default, "%L %L", id, "REZE_PREFIX", id, "REZE_FIRST_ZOMBIE_UNFROZEN");
			}
		}

		if (g_bPendingAutoJoin[id])
		{
			g_bPendingAutoJoin[id] = false;
			if (IS_BIT(g_iConnectedBits, id) && is_user_connected(id) && !is_user_bot(id))
			{
				new iTeam = get_user_team(id);
				if (iTeam != 1 && iTeam != 2)
				{
					g_bAutoJoining[id] = true;
					rg_join_team(id, TEAM_CT);
					g_bAutoJoining[id] = false;
				}
			}
		}

		if (g_flRespawnAt[id] > 0.0 && flNow >= g_flRespawnAt[id])
		{
			g_flRespawnAt[id] = 0.0;
			if (IS_BIT(g_iConnectedBits, id) && is_user_connected(id) && !is_user_alive(id))
			{
				new iTeam = get_user_team(id);
				if (iTeam == 1 || iTeam == 2)
				{
					new RezeTeam:eTarget = (g_PendingRespawnTeam[id] != REZE_TEAM_NONE) ? g_PendingRespawnTeam[id] : REZE_TEAM_ZOMBIE;
					RespawnPlayerInternal(id, eTarget);
				}
			}
		}
	}

	new iRet;
	ExecuteForward(g_fwdTick10Hz, iRet, flNow);

	// Re-enforce countdown hold (maxspeed=1.0 + weapon attack lock) after 10Hz listeners
	if (g_eGameState == REZE_STATE_COUNTDOWN && g_bCountdownFrozen)
	{
		for (new id = 1; id <= MaxClients; id++)
		{
			if (IS_BIT(g_iConnectedBits, id) && is_user_alive(id))
			{
				ApplyCountdownHoldPlayer(id, false);
			}
		}
	}

	PerfEndInternal(iTok10);

	g_iTickCounter++;
	if (g_iTickCounter >= 10)
	{
		g_iTickCounter = 0;
		new iTok1 = PerfBeginInternal("core.tick_1hz");

		UpdateStateMachine1Hz(flNow);
		ExecuteForward(g_fwdTick1Hz, iRet, flNow);

		PerfEndInternal(iTok1);
	}
}

static UpdateStateMachine1Hz(Float:flNow)
{
	RecalcPlayerCounts();

	switch (g_eGameState)
	{
		case REZE_STATE_WAITING:
		{
			if (g_iActivePlayers >= g_iMinPlayers)
			{
				if (!g_bWarmupDone && g_flWarmupSeconds > 0.0)
				{
					g_flStateEndTime = flNow + g_flWarmupSeconds;
					g_iLastWarmupSec = -1;
					SetGameState(REZE_STATE_WARMUP);
					client_print_color(0, print_team_default, "%L %L",
						LANG_PLAYER, "REZE_PREFIX",
						LANG_PLAYER, "REZE_WARMUP_START",
						floatround(g_flWarmupSeconds, floatround_ceil));
				}
				else
				{
					g_bWarmupDone = true;
					ScheduleDeferredRoundStart();
				}
			}
		}
		case REZE_STATE_WARMUP:
		{
			if (g_iActivePlayers < g_iMinPlayers)
			{
				g_flStateEndTime = 0.0;
				SetGameState(REZE_STATE_WAITING);
			}
			else if (flNow >= g_flStateEndTime)
			{
				g_bWarmupDone = true;
				g_flStateEndTime = 0.0;
				client_print_color(0, print_team_default, "%L %L",
					LANG_PLAYER, "REZE_PREFIX",
					LANG_PLAYER, "REZE_WARMUP_RESTARTING");
				ScheduleDeferredRoundStart();
			}
			else
			{
				new iWarmupLeft = floatround(g_flStateEndTime - flNow, floatround_ceil);
				if (iWarmupLeft > 0 && iWarmupLeft != g_iLastWarmupSec)
				{
					g_iLastWarmupSec = iWarmupLeft;
					if (iWarmupLeft <= 5)
					{
						client_print_color(0, print_team_default, "%L %L",
							LANG_PLAYER, "REZE_PREFIX",
							LANG_PLAYER, "REZE_WARMUP_COUNTDOWN",
							iWarmupLeft);
					}
				}
			}
		}
		case REZE_STATE_COUNTDOWN:
		{
			if (g_iActivePlayers < g_iMinPlayers)
			{
				g_flStateEndTime = 0.0;
				SetGameState(REZE_STATE_WAITING);
				return;
			}

			new iSecsLeft = floatround(g_flStateEndTime - flNow, floatround_ceil);
			if (g_bCountdownFrozen)
			{
				if (iSecsLeft <= g_iFreezeUntilSeconds)
				{
					g_bCountdownFrozen = false;
					ReleaseCountdownHoldAll();
					client_print_color(0, print_team_default, "%L %L",
						LANG_PLAYER, "REZE_PREFIX",
						LANG_PLAYER, "REZE_COUNTDOWN_RELEASE",
						max(0, iSecsLeft));
				}
				else
				{
					ApplyCountdownHoldAll();
				}
			}

			if (iSecsLeft > 0)
			{
				if (iSecsLeft != g_iLastCountdownSec)
				{
					g_iLastCountdownSec = iSecsLeft;
					if (g_bCountdownSounds && iSecsLeft <= 10 && g_szSoundCountdown[0] != EOS)
					{
						rg_send_audio(0, g_szSoundCountdown, PITCH_NORM);
					}

					new iRet;
					ExecuteForward(g_fwdCountdownTick, iRet, iSecsLeft);
				}
			}
			else
			{
				BeginActiveRound();
			}
		}
	}
}

static ScheduleDeferredRoundStart()
{
	// Defer RestartRound to the next engine frame via rg_round_end(0.1) so
	// synchronous C++ RestartRound() work never runs inside Task_CoreTick().
	g_bEndingByCore = true;
	SetGameState(REZE_STATE_ROUND_END);
	rg_round_end(0.1, WINSTATUS_DRAW, ROUND_GAME_COMMENCE, "", "", false);
	g_bEndingByCore = false;
}

static BeginActiveRound()
{
	g_flStateEndTime = 0.0;
	g_iLastCountdownSec = 0;

	SetGameState(REZE_STATE_ACTIVE);

	// Select and fire pluggable round mode
	new iMode = SelectRoundMode();
	g_iCurrentMode = iMode;

	if (iMode != REZE_INVALID_ID)
	{
		new iRet;
		ExecuteForward(g_fwdModeStart, iRet, iMode);
	}

	// Built-in Classic First-Zombie fallback if no mode addon claimed/infected anyone
	RecalcPlayerCounts();
	if (g_iAliveZombies == 0 && g_iAliveHumans >= g_iMinPlayers && !g_bRoundEnded)
	{
		SelectClassicFirstZombies();
	}
}

static SelectRoundMode()
{
	new iTotalModes = ArraySize(g_aModes);
	if (iTotalModes <= 0)
	{
		return REZE_INVALID_ID;
	}

	// Check forced next mode first
	if (g_iNextMode >= 0 && g_iNextMode < iTotalModes)
	{
		new iForced = g_iNextMode;
		g_iNextMode = REZE_INVALID_ID;

		new iRet;
		ExecuteForward(g_fwdModeSelectPre, iRet, iForced);
		if (iRet < REZE_SUPERCEDE)
		{
			return iForced;
		}
	}

	// Build candidate list (respecting min_players and weight > 0)
	new iCandidates[64];
	new iWeights[64];
	new iCandCount = 0;
	new iWeightSum = 0;
	new eMode[ModeData];

	for (new i = 0; i < iTotalModes && iCandCount < sizeof(iCandidates); i++)
	{
		ArrayGetArray(g_aModes, i, eMode);
		if (eMode[MODE_WEIGHT] <= 0)
		{
			continue;
		}
		if (g_iActivePlayers < eMode[MODE_MIN_PLAYERS])
		{
			continue;
		}

		iCandidates[iCandCount] = i;
		iWeights[iCandCount] = eMode[MODE_WEIGHT];
		iWeightSum += eMode[MODE_WEIGHT];
		iCandCount++;
	}

	while (iCandCount > 0 && iWeightSum > 0)
	{
		new iRoll = random_num(1, iWeightSum);
		new iAccum = 0;
		new iPickIdx = 0;

		for (new i = 0; i < iCandCount; i++)
		{
			iAccum += iWeights[i];
			if (iRoll <= iAccum)
			{
				iPickIdx = i;
				break;
			}
		}

		new iChosen = iCandidates[iPickIdx];
		new iRet;
		ExecuteForward(g_fwdModeSelectPre, iRet, iChosen);
		if (iRet < REZE_SUPERCEDE)
		{
			return iChosen;
		}

		// Vetoed: remove from pool and retry
		iWeightSum -= iWeights[iPickIdx];
		iCandCount--;
		iCandidates[iPickIdx] = iCandidates[iCandCount];
		iWeights[iPickIdx] = iWeights[iCandCount];
	}

	return REZE_INVALID_ID;
}

static SelectClassicFirstZombies()
{
	new iFreshPool[MAX_PLAYERS];
	new iFreshCount = 0;
	new iFallbackPool[MAX_PLAYERS];
	new iFallbackCount = 0;

	for (new id = 1; id <= MaxClients; id++)
	{
		if (!IS_BIT(g_iAliveBits, id) || g_PlayerTeam[id] != REZE_TEAM_HUMAN)
		{
			continue;
		}

		if (g_iLastFirstZmRound[id] > 0 && g_iLastFirstZmRound[id] == g_iRoundNumber - 1)
		{
			iFallbackPool[iFallbackCount++] = id;
		}
		else
		{
			iFreshPool[iFreshCount++] = id;
		}
	}

	new iTotalAlive = iFreshCount + iFallbackCount;
	if (iTotalAlive <= 1)
	{
		return;
	}

	new iTargetCount = floatround(float(iTotalAlive) * g_flFirstZombieRatio, floatround_round);
	iTargetCount = clamp(iTargetCount, g_iFirstZombieMin, min(g_iFirstZombieMax, iTotalAlive - 1));

	new iInfected = 0;
	while (iInfected < iTargetCount && iFreshCount > 0)
	{
		new iIdx = random_num(0, iFreshCount - 1);
		new id = iFreshPool[iIdx];
		iFreshPool[iIdx] = iFreshPool[--iFreshCount];

		if (InfectPlayerInternal(id, 0, REZE_INFECT_FIRST_ZOMBIE, false))
		{
			iInfected++;
		}
	}

	while (iInfected < iTargetCount && iFallbackCount > 0)
	{
		new iIdx = random_num(0, iFallbackCount - 1);
		new id = iFallbackPool[iIdx];
		iFallbackPool[iIdx] = iFallbackPool[--iFallbackCount];

		if (InfectPlayerInternal(id, 0, REZE_INFECT_FIRST_ZOMBIE, false))
		{
			iInfected++;
		}
	}
}

/* ============================================================================
 * Core Operations (Infection, Humanization, Respawn, Round End)
 * ============================================================================ */

static bool:InfectPlayerInternal(victim, attacker, RezeInfectReason:reason, bool:silent)
{
	if (!reze_is_valid_player(victim) || !IS_BIT(g_iConnectedBits, victim) || !is_user_alive(victim))
	{
		return false;
	}

	if (g_PlayerTeam[victim] == REZE_TEAM_ZOMBIE)
	{
		return false;
	}

	// Block infection from a First Zombie currently locked in in_place_freeze mode
	if (reze_is_valid_player(attacker) && g_flFirstZmFreezeUntil[attacker] > get_gametime())
	{
		return false;
	}

	new iRet;
	ExecuteForward(g_fwdInfectPre, iRet, victim, attacker, _:reason);
	if (iRet >= REZE_SUPERCEDE)
	{
		return false;
	}

	g_PlayerTeam[victim] = REZE_TEAM_ZOMBIE;
	g_PlayerRole[victim] = (reason == REZE_INFECT_FIRST_ZOMBIE) ? REZE_ROLE_FIRST_ZOMBIE : REZE_ROLE_ZOMBIE;
	g_flInfectTime[victim] = get_gametime();

	if (reason == REZE_INFECT_FIRST_ZOMBIE)
	{
		g_iLastFirstZmRound[victim] = g_iRoundNumber;
	}

	if (TeamName:get_member(victim, m_iTeam) != TEAM_TERRORIST)
	{
		rg_set_user_team(victim, TEAM_TERRORIST, MODEL_UNASSIGNED, true, false);
	}

	ApplyZombieEquipment(victim, reason == REZE_INFECT_FIRST_ZOMBIE);

	if (reason == REZE_INFECT_FIRST_ZOMBIE)
	{
		ApplyFirstZombieSpawnMode(victim, silent);
	}

	// Credit attacker & send infection death notice
	if (reze_is_valid_player(attacker) && IS_BIT(g_iConnectedBits, attacker) && attacker != victim)
	{
		new Float:flFrags = Float:get_entvar(attacker, var_frags);
		set_entvar(attacker, var_frags, flFrags + 1.0);

		if (!silent)
		{
			rg_send_death_message(attacker, victim, 0, 0, "infection", DeathMessageFlags:0, KillRarity:0);
		}
	}

	if (!silent && g_szSoundInfect[0] != EOS)
	{
		rh_emit_sound2(victim, 0, CHAN_VOICE, g_szSoundInfect, VOL_NORM, ATTN_NORM, 0, PITCH_NORM);
	}

	RecalcPlayerCounts();

	ExecuteForward(g_fwdInfectPost, iRet, victim, attacker, _:reason);

	if (g_eGameState == REZE_STATE_ACTIVE && !g_bRoundEnded && g_iAliveHumans == 0)
	{
		EndRoundInternal(REZE_WIN_ZOMBIES_INFECTED_ALL, g_flRoundEndDelay);
	}

	return true;
}

static bool:HumanizePlayerInternal(id, RezeHumanReason:reason, bool:silent)
{
	if (!reze_is_valid_player(id) || !IS_BIT(g_iConnectedBits, id) || !is_user_alive(id))
	{
		return false;
	}

	if (g_PlayerTeam[id] == REZE_TEAM_HUMAN)
	{
		return false;
	}

	new iRet;
	ExecuteForward(g_fwdHumanizePre, iRet, id, _:reason);
	if (iRet >= REZE_SUPERCEDE)
	{
		return false;
	}

	g_PlayerTeam[id] = REZE_TEAM_HUMAN;
	g_PlayerRole[id] = REZE_ROLE_HUMAN;
	g_flInfectTime[id] = 0.0;
	if (g_flFirstZmFreezeUntil[id] > 0.0)
	{
		g_flFirstZmFreezeUntil[id] = 0.0;
		UnfreezePlayer(id);
	}

	if (TeamName:get_member(id, m_iTeam) != TEAM_CT)
	{
		rg_set_user_team(id, TEAM_CT, MODEL_UNASSIGNED, true, false);
	}

	ApplyHumanDefaults(id);

	if (!silent && g_szSoundHumanize[0] != EOS)
	{
		rh_emit_sound2(id, 0, CHAN_ITEM, g_szSoundHumanize, VOL_NORM, ATTN_NORM, 0, PITCH_NORM);
	}

	RecalcPlayerCounts();

	ExecuteForward(g_fwdHumanizePost, iRet, id, _:reason);

	if (g_eGameState == REZE_STATE_ACTIVE && !g_bRoundEnded && g_iAliveZombies == 0 && !IsCurrentModeRespawnAllowed())
	{
		EndRoundInternal(REZE_WIN_HUMANS_ELIMINATED_ZM, g_flRoundEndDelay);
	}

	return true;
}

static bool:RespawnPlayerInternal(id, RezeTeam:team)
{
	if (!reze_is_valid_player(id) || !IS_BIT(g_iConnectedBits, id) || !is_user_connected(id))
	{
		return false;
	}

	new iTeam = get_user_team(id);
	if (iTeam != 1 && iTeam != 2)
	{
		return false;
	}

	if (team == REZE_TEAM_NONE)
	{
		team = REZE_TEAM_ZOMBIE;
	}

	g_PendingRespawnTeam[id] = team;
	g_PlayerTeam[id] = team;
	g_PlayerRole[id] = (team == REZE_TEAM_ZOMBIE) ? REZE_ROLE_ZOMBIE : REZE_ROLE_HUMAN;

	new TeamName:targetCs = (team == REZE_TEAM_ZOMBIE) ? TEAM_TERRORIST : TEAM_CT;
	if ((iTeam == 1 && targetCs != TEAM_TERRORIST) || (iTeam == 2 && targetCs != TEAM_CT))
	{
		rg_set_user_team(id, targetCs, MODEL_UNASSIGNED, true, false);
	}

	rg_round_respawn(id);
	return true;
}

static bool:EndRoundInternal(RezeWinReason:reason, Float:delay)
{
	if (g_bRoundEnded)
	{
		return false;
	}

	g_bRoundEnded = true;
	g_bEndingByCore = true;
	g_flStateEndTime = 0.0;
	ClearAllFirstZmFreezes();

	SetGameState(REZE_STATE_ROUND_END);

	new WinStatus:eWin = WINSTATUS_DRAW;
	new ScenarioEventEndRound:eEvent = ROUND_END_DRAW;
	new szMessage[64] = "#Round_Draw";

	switch (reason)
	{
		case REZE_WIN_HUMANS_ESCAPED:
		{
			eWin = WINSTATUS_CTS;
			eEvent = ROUND_CTS_WIN;
			copy(szMessage, charsmax(szMessage), "Humans Escaped!");
		}
		case REZE_WIN_HUMANS_SURVIVED:
		{
			eWin = WINSTATUS_CTS;
			eEvent = ROUND_CTS_WIN;
			copy(szMessage, charsmax(szMessage), "Humans Survived!");
		}
		case REZE_WIN_HUMANS_ELIMINATED_ZM:
		{
			eWin = WINSTATUS_CTS;
			eEvent = ROUND_CTS_WIN;
			copy(szMessage, charsmax(szMessage), "All Zombies Eliminated!");
		}
		case REZE_WIN_ZOMBIES_INFECTED_ALL:
		{
			eWin = WINSTATUS_TERRORISTS;
			eEvent = ROUND_TERRORISTS_WIN;
			copy(szMessage, charsmax(szMessage), "Zombies Infected All Humans!");
		}
		default:
		{
			eWin = WINSTATUS_DRAW;
			eEvent = ROUND_END_DRAW;
			copy(szMessage, charsmax(szMessage), "Round Draw!");
		}
	}

	PlayWinAudio(reason);

	new iRet;
	ExecuteForward(g_fwdRoundEnd, iRet, _:reason, g_iCurrentMode);

	rg_round_end(delay, eWin, eEvent, szMessage, "", false);
	g_bEndingByCore = false;

	return true;
}

static ApplyZombieEquipment(id, bool:bFirstZombie)
{
	rg_remove_all_items(id, false);
	rg_give_item(id, "weapon_knife");
	rg_set_user_armor(id, 0, ARMOR_NONE);

	new Float:flHp = bFirstZombie ? g_flDefaultFirstZombieHp : g_flDefaultZombieHp;
	set_entvar(id, var_health, flHp);
	set_entvar(id, var_max_health, flHp);
}

static ApplyHumanDefaults(id)
{
	set_entvar(id, var_health, g_flDefaultHumanHp);
	set_entvar(id, var_max_health, g_flDefaultHumanHp);

	if (g_bDisableCsBuyzone)
	{
		set_member(id, m_iAccount, 0);
	}

	if (g_iDefaultHumanArmor > 0)
	{
		rg_set_user_armor(id, g_iDefaultHumanArmor, ARMOR_VESTHELM);
	}
	else
	{
		rg_set_user_armor(id, 0, ARMOR_NONE);
	}

	if (!rg_has_item_by_name(id, "weapon_knife"))
	{
		rg_give_item(id, "weapon_knife");
	}
}

static CacheMapSpawnPoints()
{
	g_iMapSpawnCount = 0;
	g_iNextSpawnCursor = 0;

	CollectSpawnsByClass("info_player_start");
	CollectSpawnsByClass("info_player_deathmatch");

	server_print("[ReZE Core] Cached %d map spawn point(s) for First-Zombie spawning.", g_iMapSpawnCount);
}

static CollectSpawnsByClass(const szClass[])
{
	new iEnt = -1;
	while ((iEnt = rg_find_ent_by_class(iEnt, szClass)) > 0 && g_iMapSpawnCount < MAX_MAP_SPAWNS)
	{
		get_entvar(iEnt, var_origin, g_vecMapSpawnOrigin[g_iMapSpawnCount]);
		get_entvar(iEnt, var_angles, g_vecMapSpawnAngles[g_iMapSpawnCount]);
		g_iMapSpawnCount++;
	}
}

static ApplyFirstZombieSpawnMode(id, bool:silent)
{
	if (g_eFirstZmSpawnMode == FIRSTZM_SPAWN_TELEPORT)
	{
		new Float:vecOrigin[3];
		new Float:vecAngles[3];
		new bool:bHasDest = false;

		if (g_bHasRoundSpawn[id])
		{
			vecOrigin = g_vecRoundSpawnOrigin[id];
			vecAngles = g_vecRoundSpawnAngles[id];
			bHasDest = true;
		}
		else if (g_iMapSpawnCount > 0)
		{
			new iIdx = g_iNextSpawnCursor % g_iMapSpawnCount;
			g_iNextSpawnCursor++;
			vecOrigin = g_vecMapSpawnOrigin[iIdx];
			vecAngles = g_vecMapSpawnAngles[iIdx];
			bHasDest = true;
		}

		if (bHasDest)
		{
			new iFlags = get_entvar(id, var_flags);
			if (iFlags & FL_DUCKING)
			{
				set_entvar(id, var_flags, iFlags & ~FL_DUCKING);
			}

			set_entvar(id, var_origin, vecOrigin);
			set_entvar(id, var_angles, vecAngles);
			set_entvar(id, var_fixangle, 1);
			set_entvar(id, var_velocity, Float:{0.0, 0.0, 0.0});

			if (!silent)
			{
				client_print_color(id, print_team_default, "%L %L", id, "REZE_PREFIX", id, "REZE_FIRST_ZOMBIE_TELEPORTED");
			}
		}
	}
	else if (g_eFirstZmSpawnMode == FIRSTZM_SPAWN_IN_PLACE_FREEZE)
	{
		if (g_flFirstZmFreezeSeconds > 0.0)
		{
			g_flFirstZmFreezeUntil[id] = get_gametime() + g_flFirstZmFreezeSeconds;
			FreezePlayer(id);

			if (!silent)
			{
				client_print_color(id, print_team_default, "%L %L",
					id, "REZE_PREFIX",
					id, "REZE_FIRST_ZOMBIE_FROZEN",
					g_flFirstZmFreezeSeconds);
			}
		}
	}
}

static ClearAllFirstZmFreezes()
{
	for (new id = 1; id <= MaxClients; id++)
	{
		if (g_flFirstZmFreezeUntil[id] > 0.0)
		{
			g_flFirstZmFreezeUntil[id] = 0.0;
			UnfreezePlayer(id);
		}
	}
}

static PlayWinAudio(RezeWinReason:reason)
{
	switch (reason)
	{
		case REZE_WIN_HUMANS_ESCAPED, REZE_WIN_HUMANS_SURVIVED, REZE_WIN_HUMANS_ELIMINATED_ZM:
		{
			if (g_szSoundEscapeWin[0] != EOS)
			{
				rg_send_audio(0, g_szSoundEscapeWin, PITCH_NORM);
			}
		}
		case REZE_WIN_ZOMBIES_INFECTED_ALL:
		{
			if (g_szSoundZombieWin[0] != EOS)
			{
				rg_send_audio(0, g_szSoundZombieWin, PITCH_NORM);
			}
		}
	}
}

static SetGameState(RezeGameState:newState)
{
	if (g_eGameState == newState)
	{
		return;
	}

	new RezeGameState:oldState = g_eGameState;
	g_eGameState = newState;

	if (oldState == REZE_STATE_COUNTDOWN && newState != REZE_STATE_COUNTDOWN && g_bCountdownFrozen)
	{
		g_bCountdownFrozen = false;
		ReleaseCountdownHoldAll();
	}

	new iRet;
	ExecuteForward(g_fwdStateChanged, iRet, _:oldState, _:newState);
}

public RG_ResetMaxSpeed_Post(const id)
{
	if (g_eGameState == REZE_STATE_COUNTDOWN && g_bCountdownFrozen && reze_is_valid_player(id) && is_user_alive(id))
	{
		set_entvar(id, var_maxspeed, 1.0);
		return HC_BREAK;
	}

	return HC_CONTINUE;
}

public RG_WeaponDefaultDeploy_Post(const ent, szViewModel[], szWeaponModel[], iAnim, szAnimExt[], skiplocal)
{
	#pragma unused szViewModel, szWeaponModel, iAnim, szAnimExt, skiplocal

	if (g_eGameState != REZE_STATE_COUNTDOWN || !g_bCountdownFrozen || is_nullent(ent))
	{
		return HC_CONTINUE;
	}

	new id = get_member(ent, m_pPlayer);
	if (reze_is_valid_player(id) && is_user_alive(id))
	{
		ApplyCountdownHoldPlayer(id, false);
	}

	return HC_CONTINUE;
}

static ApplyCountdownHoldPlayer(id, bool:bZeroHorizontalVel)
{
	if (!reze_is_valid_player(id) || !is_user_alive(id))
	{
		return;
	}

	if (bZeroHorizontalVel)
	{
		new Float:vecVel[3];
		get_entvar(id, var_velocity, vecVel);
		vecVel[0] = 0.0;
		vecVel[1] = 0.0;
		set_entvar(id, var_velocity, vecVel);
	}

	set_entvar(id, var_maxspeed, 1.0);
	set_member(id, m_flNextAttack, 1.5);
}

static ApplyCountdownHoldAll()
{
	for (new id = 1; id <= MaxClients; id++)
	{
		if (IS_BIT(g_iConnectedBits, id) && is_user_alive(id))
		{
			ApplyCountdownHoldPlayer(id, true);
		}
	}
}

static ReleaseCountdownHoldAll()
{
	for (new id = 1; id <= MaxClients; id++)
	{
		if (IS_BIT(g_iConnectedBits, id) && is_user_alive(id))
		{
			set_member(id, m_flNextAttack, 0.0);
			rg_reset_maxspeed(id);
		}
	}
}

static FreezePlayer(id)
{
	if (!reze_is_valid_player(id) || !is_user_alive(id))
	{
		return;
	}

	new iFlags = get_entvar(id, var_flags);
	if (!(iFlags & FL_FROZEN))
	{
		set_entvar(id, var_flags, iFlags | FL_FROZEN);
	}
	set_entvar(id, var_velocity, Float:{0.0, 0.0, 0.0});
	SET_BIT(g_iFrozenByCoreBits, id);
}

static UnfreezePlayer(id)
{
	if (!reze_is_valid_player(id))
	{
		return;
	}

	if (IS_BIT(g_iFrozenByCoreBits, id))
	{
		CLR_BIT(g_iFrozenByCoreBits, id);
		if (is_user_connected(id))
		{
			new iFlags = get_entvar(id, var_flags);
			if (iFlags & FL_FROZEN)
			{
				set_entvar(id, var_flags, iFlags & ~FL_FROZEN);
			}
		}
	}
}

static UnfreezeAllPlayers()
{
	for (new id = 1; id <= MaxClients; id++)
	{
		if (IS_BIT(g_iFrozenByCoreBits, id))
		{
			UnfreezePlayer(id);
		}
	}
}

static RecalcPlayerCounts()
{
	new iHumans = 0;
	new iZombies = 0;
	new iActive = 0;

	for (new id = 1; id <= MaxClients; id++)
	{
		if (!IS_BIT(g_iConnectedBits, id) || !is_user_connected(id))
		{
			continue;
		}

		// Use get_user_team() to avoid ReAPI get_member_s RTE 10 on bots before CBasePlayer init
		new iTeam = get_user_team(id);
		if (iTeam == 1 || iTeam == 2)
		{
			iActive++;
		}

		if (is_user_alive(id))
		{
			SET_BIT(g_iAliveBits, id);
			if (g_PlayerTeam[id] == REZE_TEAM_HUMAN)
			{
				iHumans++;
			}
			else if (g_PlayerTeam[id] == REZE_TEAM_ZOMBIE)
			{
				iZombies++;
			}
		}
		else
		{
			CLR_BIT(g_iAliveBits, id);
		}
	}

	g_iAliveHumans = iHumans;
	g_iAliveZombies = iZombies;
	g_iActivePlayers = iActive;
}

static bool:IsCurrentModeRespawnAllowed()
{
	if (!g_bZombieRespawnEnabled)
	{
		return false;
	}

	if (g_iCurrentMode != REZE_INVALID_ID && g_iCurrentMode < ArraySize(g_aModes))
	{
		new eMode[ModeData];
		ArrayGetArray(g_aModes, g_iCurrentMode, eMode);
		return eMode[MODE_ALLOW_RESPAWN];
	}

	return true;
}

/* ============================================================================
 * Micro-Profiler (`reze_perf`)
 * ============================================================================ */

static PerfBeginInternal(const szLabel[])
{
	for (new i = 0; i < MAX_PERF_TOKENS; i++)
	{
		if (!g_PerfTokens[i][TOKEN_ACTIVE])
		{
			g_PerfTokens[i][TOKEN_ACTIVE] = true;
			copy(g_PerfTokens[i][TOKEN_LABEL], MAX_PERF_LABEL - 1, szLabel);
			g_PerfTokens[i][TOKEN_START_TIME] = _:rh_get_realtime();
			return i + 1;
		}
	}

	return 0;
}

static PerfEndInternal(iToken)
{
	new iSlot = iToken - 1;
	if (iSlot < 0 || iSlot >= MAX_PERF_TOKENS || !g_PerfTokens[iSlot][TOKEN_ACTIVE])
	{
		return;
	}

	new Float:flElapsedMs = (rh_get_realtime() - Float:g_PerfTokens[iSlot][TOKEN_START_TIME]) * 1000.0;
	if (flElapsedMs < 0.0)
	{
		flElapsedMs = 0.0;
	}

	g_PerfTokens[iSlot][TOKEN_ACTIVE] = false;

	if (g_tPerfMap == Invalid_Trie || g_aPerfStats == Invalid_Array)
	{
		return;
	}

	new iStatIdx;
	new eStat[PerfStatData];

	if (TrieGetCell(g_tPerfMap, g_PerfTokens[iSlot][TOKEN_LABEL], iStatIdx))
	{
		ArrayGetArray(g_aPerfStats, iStatIdx, eStat);
		eStat[PERF_COUNT]++;
		eStat[PERF_TOTAL_MS] += flElapsedMs;
		eStat[PERF_AVG_MS] = eStat[PERF_TOTAL_MS] / float(eStat[PERF_COUNT]);
		eStat[PERF_LAST_MS] = flElapsedMs;
		if (flElapsedMs > eStat[PERF_MAX_MS])
		{
			eStat[PERF_MAX_MS] = flElapsedMs;
		}
		ArraySetArray(g_aPerfStats, iStatIdx, eStat);
	}
	else
	{
		copy(eStat[PERF_LABEL], MAX_PERF_LABEL - 1, g_PerfTokens[iSlot][TOKEN_LABEL]);
		eStat[PERF_COUNT] = 1;
		eStat[PERF_TOTAL_MS] = flElapsedMs;
		eStat[PERF_AVG_MS] = flElapsedMs;
		eStat[PERF_MAX_MS] = flElapsedMs;
		eStat[PERF_LAST_MS] = flElapsedMs;

		iStatIdx = ArrayPushArray(g_aPerfStats, eStat);
		TrieSetCell(g_tPerfMap, eStat[PERF_LABEL], iStatIdx);
	}
}

public ConCmd_Perf(id, level, cid)
{
	if (id != 0 && !cmd_access(id, level, cid, 1))
	{
		return PLUGIN_HANDLED;
	}

	new szArg[16];
	read_argv(1, szArg, charsmax(szArg));
	if (equali(szArg, "reset"))
	{
		ArrayClear(g_aPerfStats);
		TrieClear(g_tPerfMap);
		console_print(id, "[ReZE Perf] Profiler counters reset.");
		return PLUGIN_HANDLED;
	}

	new iCount = ArraySize(g_aPerfStats);
	console_print(id, "=== ReZE Micro-Profiler (%d metric(s)) ===", iCount);
	console_print(id, "%-32s %8s %9s %9s %9s", "Label", "Calls", "Avg(ms)", "Max(ms)", "Last(ms)");

	new eStat[PerfStatData];
	for (new i = 0; i < iCount; i++)
	{
		ArrayGetArray(g_aPerfStats, i, eStat);
		console_print(id, "%-32s %8d %9.4f %9.4f %9.4f",
			eStat[PERF_LABEL],
			eStat[PERF_COUNT],
			eStat[PERF_AVG_MS],
			eStat[PERF_MAX_MS],
			eStat[PERF_LAST_MS]);
	}

	return PLUGIN_HANDLED;
}

/* ============================================================================
 * Native Implementations
 * ============================================================================ */

// native RezeGameState:reze_get_game_state();
public RezeGameState:Native_GetGameState(plugin, params)
{
	return g_eGameState;
}

// native reze_get_round_number();
public Native_GetRoundNumber(plugin, params)
{
	return g_iRoundNumber;
}

// native Float:reze_get_state_time_left();
public Float:Native_GetStateTimeLeft(plugin, params)
{
	if (g_flStateEndTime <= 0.0)
	{
		return 0.0;
	}

	new Float:flLeft = g_flStateEndTime - get_gametime();
	return (flLeft > 0.0) ? flLeft : 0.0;
}

// native Float:reze_get_round_elapsed();
public Float:Native_GetRoundElapsed(plugin, params)
{
	if (g_flRoundStartTime <= 0.0)
	{
		return 0.0;
	}

	new Float:flElapsed = get_gametime() - g_flRoundStartTime;
	return (flElapsed > 0.0) ? flElapsed : 0.0;
}

// native reze_get_alive_humans();
public Native_GetAliveHumans(plugin, params)
{
	return g_iAliveHumans;
}

// native reze_get_alive_zombies();
public Native_GetAliveZombies(plugin, params)
{
	return g_iAliveZombies;
}

// native reze_get_total_active_players();
public Native_GetTotalActivePlayers(plugin, params)
{
	return g_iActivePlayers;
}

// native bool:reze_end_round(RezeWinReason:reason, Float:delay = 5.0);
public bool:Native_EndRound(plugin, params)
{
	new RezeWinReason:eReason = RezeWinReason:get_param(1);
	new Float:flDelay = get_param_f(2);
	if (flDelay < 0.0)
	{
		flDelay = g_flRoundEndDelay;
	}

	return EndRoundInternal(eReason, flDelay);
}

// native RezeTeam:reze_get_player_team(id);
public RezeTeam:Native_GetPlayerTeam(plugin, params)
{
	new id = get_param(1);
	if (!reze_is_valid_player(id))
	{
		return REZE_TEAM_NONE;
	}
	return g_PlayerTeam[id];
}

// native RezeRole:reze_get_player_role(id);
public RezeRole:Native_GetPlayerRole(plugin, params)
{
	new id = get_param(1);
	if (!reze_is_valid_player(id))
	{
		return REZE_ROLE_NONE;
	}
	return g_PlayerRole[id];
}

// native bool:reze_is_human(id);
public bool:Native_IsHuman(plugin, params)
{
	new id = get_param(1);
	return (reze_is_valid_player(id) && g_PlayerTeam[id] == REZE_TEAM_HUMAN);
}

// native bool:reze_is_zombie(id);
public bool:Native_IsZombie(plugin, params)
{
	new id = get_param(1);
	return (reze_is_valid_player(id) && g_PlayerTeam[id] == REZE_TEAM_ZOMBIE);
}

// native bool:reze_is_first_zombie(id);
public bool:Native_IsFirstZombie(plugin, params)
{
	new id = get_param(1);
	return (reze_is_valid_player(id) && g_PlayerRole[id] == REZE_ROLE_FIRST_ZOMBIE);
}

// native bool:reze_is_boss(id);
public bool:Native_IsBoss(plugin, params)
{
	new id = get_param(1);
	return (reze_is_valid_player(id) && g_PlayerRole[id] == REZE_ROLE_BOSS);
}

// native bool:reze_is_hero(id);
public bool:Native_IsHero(plugin, params)
{
	new id = get_param(1);
	return (reze_is_valid_player(id) && g_PlayerRole[id] == REZE_ROLE_HERO);
}

// native bool:reze_infect_player(victim, attacker = 0, RezeInfectReason:reason = REZE_INFECT_API, bool:silent = false);
public bool:Native_InfectPlayer(plugin, params)
{
	new victim = get_param(1);
	new attacker = get_param(2);
	new RezeInfectReason:eReason = RezeInfectReason:get_param(3);
	new bool:bSilent = bool:get_param(4);

	return InfectPlayerInternal(victim, attacker, eReason, bSilent);
}

// native bool:reze_humanize_player(id, RezeHumanReason:reason = REZE_HUMAN_API, bool:silent = false);
public bool:Native_HumanizePlayer(plugin, params)
{
	new id = get_param(1);
	new RezeHumanReason:eReason = RezeHumanReason:get_param(2);
	new bool:bSilent = bool:get_param(3);

	return HumanizePlayerInternal(id, eReason, bSilent);
}

// native bool:reze_set_player_role(id, RezeRole:role);
public bool:Native_SetPlayerRole(plugin, params)
{
	new id = get_param(1);
	if (!reze_is_valid_player(id) || !IS_BIT(g_iConnectedBits, id))
	{
		return false;
	}

	new RezeRole:eRole = RezeRole:get_param(2);
	g_PlayerRole[id] = eRole;

	// Keep logical team consistent with role
	switch (eRole)
	{
		case REZE_ROLE_HUMAN, REZE_ROLE_HERO:
		{
			g_PlayerTeam[id] = REZE_TEAM_HUMAN;
		}
		case REZE_ROLE_ZOMBIE, REZE_ROLE_FIRST_ZOMBIE, REZE_ROLE_BOSS:
		{
			g_PlayerTeam[id] = REZE_TEAM_ZOMBIE;
		}
		case REZE_ROLE_NONE:
		{
			g_PlayerTeam[id] = REZE_TEAM_NONE;
		}
	}

	RecalcPlayerCounts();
	return true;
}

// native bool:reze_respawn_player(id, RezeTeam:team = REZE_TEAM_ZOMBIE);
public bool:Native_RespawnPlayer(plugin, params)
{
	new id = get_param(1);
	new RezeTeam:eTeam = RezeTeam:get_param(2);
	return RespawnPlayerInternal(id, eTeam);
}

// native reze_register_mode(const key[], const name[], min_players = 2, weight = 100, bool:allow_respawn = true, bool:allow_shop = true);
public Native_RegisterMode(plugin, params)
{
	new eMode[ModeData];
	get_string(1, eMode[MODE_KEY], REZE_MAX_KEY_LEN - 1);
	get_string(2, eMode[MODE_NAME], REZE_MAX_NAME_LEN - 1);
	strtolower(eMode[MODE_KEY]);

	if (eMode[MODE_KEY][0] == EOS)
	{
		return REZE_INVALID_ID;
	}

	eMode[MODE_MIN_PLAYERS] = max(1, get_param(3));
	eMode[MODE_WEIGHT] = max(0, get_param(4));
	eMode[MODE_ALLOW_RESPAWN] = bool:get_param(5);
	eMode[MODE_ALLOW_SHOP] = bool:get_param(6);

	new iExisting;
	if (TrieGetCell(g_tModeMap, eMode[MODE_KEY], iExisting))
	{
		ArraySetArray(g_aModes, iExisting, eMode);
		return iExisting;
	}

	new iId = ArrayPushArray(g_aModes, eMode);
	TrieSetCell(g_tModeMap, eMode[MODE_KEY], iId);
	return iId;
}

// native reze_find_mode(const key[]);
public Native_FindMode(plugin, params)
{
	new szKey[REZE_MAX_KEY_LEN];
	get_string(1, szKey, charsmax(szKey));
	strtolower(szKey);

	new iId;
	if (TrieGetCell(g_tModeMap, szKey, iId))
	{
		return iId;
	}

	return REZE_INVALID_ID;
}

// native reze_get_mode_count();
public Native_GetModeCount(plugin, params)
{
	return ArraySize(g_aModes);
}

// native reze_get_current_mode();
public Native_GetCurrentMode(plugin, params)
{
	return g_iCurrentMode;
}

// native reze_get_next_mode();
public Native_GetNextMode(plugin, params)
{
	return g_iNextMode;
}

// native bool:reze_set_next_mode(mode_id);
public bool:Native_SetNextMode(plugin, params)
{
	new iModeId = get_param(1);
	if (iModeId == REZE_INVALID_ID)
	{
		g_iNextMode = REZE_INVALID_ID;
		return true;
	}

	if (iModeId < 0 || iModeId >= ArraySize(g_aModes))
	{
		return false;
	}

	g_iNextMode = iModeId;
	return true;
}

// native bool:reze_get_mode_key(mode_id, output[], maxlen);
public bool:Native_GetModeKey(plugin, params)
{
	new iModeId = get_param(1);
	if (iModeId < 0 || iModeId >= ArraySize(g_aModes))
	{
		return false;
	}

	new eMode[ModeData];
	ArrayGetArray(g_aModes, iModeId, eMode);
	set_string(2, eMode[MODE_KEY], get_param(3));
	return true;
}

// native bool:reze_get_mode_name(mode_id, output[], maxlen);
public bool:Native_GetModeName(plugin, params)
{
	new iModeId = get_param(1);
	if (iModeId < 0 || iModeId >= ArraySize(g_aModes))
	{
		return false;
	}

	new eMode[ModeData];
	ArrayGetArray(g_aModes, iModeId, eMode);
	set_string(2, eMode[MODE_NAME], get_param(3));
	return true;
}

// native bool:reze_is_mode_respawn_allowed(mode_id);
public bool:Native_IsModeRespawnAllowed(plugin, params)
{
	new iModeId = get_param(1);
	if (iModeId < 0 || iModeId >= ArraySize(g_aModes))
	{
		return g_bZombieRespawnEnabled;
	}

	new eMode[ModeData];
	ArrayGetArray(g_aModes, iModeId, eMode);
	return (g_bZombieRespawnEnabled && eMode[MODE_ALLOW_RESPAWN]);
}

// native bool:reze_is_mode_shop_allowed(mode_id);
public bool:Native_IsModeShopAllowed(plugin, params)
{
	new iModeId = get_param(1);
	if (iModeId < 0 || iModeId >= ArraySize(g_aModes))
	{
		return true;
	}

	new eMode[ModeData];
	ArrayGetArray(g_aModes, iModeId, eMode);
	return eMode[MODE_ALLOW_SHOP];
}

// native reze_perf_begin(const label[]);
public Native_PerfBegin(plugin, params)
{
	new szLabel[MAX_PERF_LABEL];
	get_string(1, szLabel, charsmax(szLabel));
	if (szLabel[0] == EOS)
	{
		return 0;
	}

	return PerfBeginInternal(szLabel);
}

// native reze_perf_end(token);
public Native_PerfEnd(plugin, params)
{
	PerfEndInternal(get_param(1));
	return 1;
}

// native Float:reze_perf_get_avg_ms(const label[]);
public Float:Native_PerfGetAvgMs(plugin, params)
{
	new szLabel[MAX_PERF_LABEL];
	get_string(1, szLabel, charsmax(szLabel));

	new iIdx;
	if (!TrieGetCell(g_tPerfMap, szLabel, iIdx))
	{
		return 0.0;
	}

	new eStat[PerfStatData];
	ArrayGetArray(g_aPerfStats, iIdx, eStat);
	return eStat[PERF_AVG_MS];
}

// native Float:reze_perf_get_max_ms(const label[]);
public Float:Native_PerfGetMaxMs(plugin, params)
{
	new szLabel[MAX_PERF_LABEL];
	get_string(1, szLabel, charsmax(szLabel));

	new iIdx;
	if (!TrieGetCell(g_tPerfMap, szLabel, iIdx))
	{
		return 0.0;
	}

	new eStat[PerfStatData];
	ArrayGetArray(g_aPerfStats, iIdx, eStat);
	return eStat[PERF_MAX_MS];
}

/* ============================================================================
 * Helpers & Config Loading
 * ============================================================================ */

static LoadConfig()
{
	if (!reze_has_module(REZE_LIB_CONFIG))
	{
		return;
	}

	g_iMinPlayers              = max(1, reze_cfg_get_int("core.min_players", 2));
	g_flWarmupSeconds          = floatmax(0.0, reze_cfg_get_float("core.warmup_seconds", 10.0));
	new Float:flCoreCountdown  = reze_cfg_get_float("core.countdown_seconds", 15.0);
	g_flCountdownSeconds       = floatmax(1.0, reze_cfg_get_float("round.countdown_seconds", flCoreCountdown));
	g_iFreezeUntilSeconds      = max(0, reze_cfg_get_int("round.freeze_until_seconds", reze_cfg_get_int("core.freeze_until_seconds", 10)));
	g_flRoundEndDelay          = floatmax(1.0, reze_cfg_get_float("core.round_end_delay", 5.0));
	g_flFirstZombieRatio       = floatclamp(reze_cfg_get_float("core.first_zombie_ratio", 0.20), 0.05, 0.80);
	g_iFirstZombieMin          = max(1, reze_cfg_get_int("core.first_zombie_min", 1));
	g_iFirstZombieMax          = max(g_iFirstZombieMin, reze_cfg_get_int("core.first_zombie_max", 5));

	g_flDefaultHumanHp         = floatmax(1.0, reze_cfg_get_float("core.default_human_hp", 100.0));
	g_iDefaultHumanArmor       = max(0, reze_cfg_get_int("core.default_human_armor", 0));
	g_flDefaultZombieHp        = floatmax(100.0, reze_cfg_get_float("core.default_zombie_hp", 20000.0));
	g_flDefaultFirstZombieHp   = floatmax(100.0, reze_cfg_get_float("core.default_first_zombie_hp", 20000.0));

	g_bZombieRespawnEnabled     = reze_cfg_get_bool("core.zombie_respawn.enabled", true);
	g_flZombieRespawnDelay      = floatmax(0.5, reze_cfg_get_float("core.zombie_respawn.delay", 3.0));
	g_bDeadHumanRespawnAsZombie = reze_cfg_get_bool("core.zombie_respawn.infect_dead_humans", true);
	g_bCountdownSounds          = reze_cfg_get_bool("core.countdown_sounds", true);
	g_bAutoJoinTeam             = reze_cfg_get_bool("core.auto_join_team", true);
	g_bBlockTeamChange          = reze_cfg_get_bool("core.block_team_change", true);
	g_bDisableCsBuyzone         = reze_cfg_get_bool("core.disable_cs_buyzone", true);

	new szSpawnMode[32];
	reze_cfg_get_string("infection.first_zombie_spawn_mode", szSpawnMode, charsmax(szSpawnMode), "teleport_spawn");
	g_eFirstZmSpawnMode = equali(szSpawnMode, "in_place_freeze") ? FIRSTZM_SPAWN_IN_PLACE_FREEZE : FIRSTZM_SPAWN_TELEPORT;
	g_flFirstZmFreezeSeconds = floatmax(0.0, reze_cfg_get_float("infection.first_zombie_freeze_seconds", 3.0));

	reze_cfg_get_string("core.sounds.infect",         g_szSoundInfect,    charsmax(g_szSoundInfect),    "fvox/biohazard_detected.wav");
	reze_cfg_get_string("core.sounds.humanize",       g_szSoundHumanize,  charsmax(g_szSoundHumanize),  "items/kevlar.wav");
	reze_cfg_get_string("core.sounds.countdown_blip", g_szSoundCountdown, charsmax(g_szSoundCountdown), "buttons/blip1.wav");
	reze_cfg_get_string("core.sounds.escape_win",     g_szSoundEscapeWin, charsmax(g_szSoundEscapeWin), "radio/ctwin.wav");
	reze_cfg_get_string("core.sounds.zombie_win",     g_szSoundZombieWin, charsmax(g_szSoundZombieWin), "fvox/warning.wav");
}

static ApplyTeamJoinCvars()
{
	if (g_bAutoJoinTeam)
	{
		if (g_pCvarAutoJoin)        set_pcvar_num(g_pCvarAutoJoin, 1);
		if (g_pCvarHumansJoinTeam)  set_pcvar_string(g_pCvarHumansJoinTeam, "CT");
		if (g_pCvarLimitTeams)      set_pcvar_num(g_pCvarLimitTeams, 0);
		if (g_pCvarAutoTeamBalance) set_pcvar_num(g_pCvarAutoTeamBalance, 0);
	}
	else
	{
		if (g_pCvarAutoJoin)        set_pcvar_num(g_pCvarAutoJoin, 0);
		if (g_pCvarHumansJoinTeam)  set_pcvar_string(g_pCvarHumansJoinTeam, "any");
	}

	if (g_bDisableCsBuyzone && g_pCvarBuyTime)
	{
		set_pcvar_float(g_pCvarBuyTime, 0.0);
	}
}

/* ============================================================================
 * Auto-Join, Team-Switch Lock & CS Buyzone Guard Hooks / Commands
 * ============================================================================ */

public RG_HasRestrictItem_Pre(const id, ItemID:item, ItemRestType:type)
{
	#pragma unused id, item

	if (g_bDisableCsBuyzone && type == ITEM_TYPE_BUYING)
	{
		SetHookChainReturn(ATYPE_BOOL, true);
		return HC_SUPERCEDE;
	}

	return HC_CONTINUE;
}

public RG_ShowVGUIMenu_Pre(const id, VGUIMenu:menuType, const bitsSlots, szOldMenu[])
{
	#pragma unused bitsSlots, szOldMenu

	if (!reze_is_valid_player(id))
	{
		return HC_CONTINUE;
	}

	if (g_bDisableCsBuyzone && VGUI_Menu_Buy <= menuType <= VGUI_Menu_Buy_Item)
	{
		set_member(id, m_iMenu, Menu_OFF);
		return HC_SUPERCEDE;
	}

	if (is_user_bot(id) || g_bAutoJoining[id])
	{
		return HC_CONTINUE;
	}

	if (menuType != VGUI_Menu_Team && menuType != VGUI_Menu_Class_T && menuType != VGUI_Menu_Class_CT)
	{
		return HC_CONTINUE;
	}

	new TeamName:csTeam = get_member(id, m_iTeam);
	if (csTeam == TEAM_CT || csTeam == TEAM_TERRORIST)
	{
		if (g_bBlockTeamChange)
		{
			set_member(id, m_iMenu, Menu_OFF);
			return HC_SUPERCEDE;
		}
		return HC_CONTINUE;
	}

	if (g_bAutoJoinTeam)
	{
		set_member(id, m_iMenu, Menu_OFF);
		g_bPendingAutoJoin[id] = true;
		return HC_SUPERCEDE;
	}

	return HC_CONTINUE;
}

public RG_HandleMenu_ChooseTeam_Pre(const id, const MenuChooseTeam:slot)
{
	if (!reze_is_valid_player(id) || is_user_bot(id) || g_bAutoJoining[id])
	{
		return HC_CONTINUE;
	}

	new TeamName:csTeam = get_member(id, m_iTeam);
	if (csTeam == TEAM_CT || csTeam == TEAM_TERRORIST)
	{
		if (g_bBlockTeamChange)
		{
			SetHookChainReturn(ATYPE_INTEGER, 0);
			return HC_SUPERCEDE;
		}
		return HC_CONTINUE;
	}

	if (g_bAutoJoinTeam && slot != MenuChoose_CT)
	{
		SetHookChainArg(2, ATYPE_INTEGER, _:MenuChoose_CT);
	}

	return HC_CONTINUE;
}

public ClCmd_ChooseTeam(id)
{
	if (!reze_is_valid_player(id) || is_user_bot(id))
	{
		return PLUGIN_CONTINUE;
	}

	new iTeam = get_user_team(id);
	if (iTeam == 1 || iTeam == 2)
	{
		if (g_bBlockTeamChange)
		{
			amxclient_cmd(id, "reze_menu");
			return PLUGIN_HANDLED;
		}
		return PLUGIN_CONTINUE;
	}

	if (g_bAutoJoinTeam)
	{
		g_bPendingAutoJoin[id] = true;
		return PLUGIN_HANDLED;
	}

	return PLUGIN_CONTINUE;
}

public ClCmd_JoinTeam(id)
{
	if (!reze_is_valid_player(id) || is_user_bot(id))
	{
		return PLUGIN_CONTINUE;
	}

	new iTeam = get_user_team(id);
	if ((iTeam == 1 || iTeam == 2) && g_bBlockTeamChange)
	{
		return PLUGIN_HANDLED;
	}

	return PLUGIN_CONTINUE;
}

public ClCmd_JoinClass(id)
{
	if (!reze_is_valid_player(id) || is_user_bot(id))
	{
		return PLUGIN_CONTINUE;
	}

	new iTeam = get_user_team(id);
	if ((iTeam == 1 || iTeam == 2) && g_bBlockTeamChange)
	{
		return PLUGIN_HANDLED;
	}

	return PLUGIN_CONTINUE;
}

public ClCmd_BlockCsBuy(id)
{
	#pragma unused id
	return g_bDisableCsBuyzone ? PLUGIN_HANDLED : PLUGIN_CONTINUE;
}

static SafePrecacheSound(const szSound[])
{
	if (szSound[0] == EOS)
	{
		return;
	}

	precache_sound(szSound);
}

static DestroyForwardSafe(&fwd)
{
	if (fwd != INVALID_HANDLE)
	{
		DestroyForward(fwd);
		fwd = INVALID_HANDLE;
	}
}

#include <amxmodx>
#include <amxmisc>
#include <reapi>
#include <nvault>
#include <reze_const>
#include <reze_core>
#include <reze_config>
#include <reze_economy>

#pragma semicolon 1

/**
 * ============================================================================
 * ReZE Unified Credits Economy & Pluggable Storage (`reze_economy.sma`)
 *
 * - Unified ZE Credits currency with automatic configurable rewards:
 *   damage milestones, infections, kills, assists, escapes, survival, triggers
 * - Default zero-setup nVault persistence keyed safely by SteamID
 * - Bot-safe (in-memory credits, never pollutes nVault)
 * - Pluggable storage forwards (`reze_fw_econ_load_pre`, `reze_fw_econ_save_pre`)
 *   allowing external SQLx/MySQL/SQLite addons to replace nVault cleanly
 * ============================================================================
 */

#define PLUGIN_NAME     "ReZE Economy"
#define PLUGIN_AUTHOR   "ReZE Team"

#define MAX_AUTHID_LEN      36
#define MAX_CURRENCY_LEN    32
#define MAX_VAULT_NAME_LEN  32

// Per-player economy & progression state
new g_iCredits[MAX_PLAYERS + 1];
new g_iXp[MAX_PLAYERS + 1];
new g_iLevel[MAX_PLAYERS + 1];
new bool:g_bLoaded[MAX_PLAYERS + 1];
new bool:g_bDirty[MAX_PLAYERS + 1];
new bool:g_bIsBot[MAX_PLAYERS + 1];
new g_szAuthId[MAX_PLAYERS + 1][MAX_AUTHID_LEN];
new Float:g_flDamagePool[MAX_PLAYERS + 1];
new Float:g_flXpDamagePool[MAX_PLAYERS + 1];
new Float:g_flLastTriggerReward[MAX_PLAYERS + 1];

// Storage handle
new g_hVault = INVALID_HANDLE;
new g_szVaultName[MAX_VAULT_NAME_LEN] = "reze_economy";

// Cached config settings
new g_szCurrencyName[MAX_CURRENCY_LEN] = "Ammo Points";
new g_iStartingCredits = 25;
new g_iMaxCredits = 100000;
new bool:g_bSaveEnabled = true;
new bool:g_bNotifyRewards = true;
new Float:g_flDamageThreshold = 500.0;

new g_iRewardDamage = 2;
new g_iRewardInfect = 5;
new g_iRewardKill = 8;
new g_iRewardAssist = 3;
new g_iRewardEscape = 15;
new g_iRewardSurvive = 10;
new g_iRewardTrigger = 5;
new g_iRewardBossKill = 25;

// Cached XP & Level config settings
new Float:g_flXpDamageThreshold = 250.0;
new g_iXpRewardDamage = 5;
new g_iXpRewardInfect = 15;
new g_iXpRewardKill = 20;
new g_iXpRewardEscape = 30;
new g_iXpRewardSurvive = 15;
new g_iXpRewardTrigger = 10;
new g_iXpRewardBossKill = 40;
new g_iBaseLevelXp = 100;
new g_iLevelXpStep = 100;

// Forward handles
new g_fwCreditsChangePre;
new g_fwCreditsChanged;
new g_fwEconLoadPre;
new g_fwEconSavePre;
new g_fwEconLevelUp;

public plugin_natives()
{
	register_library(REZE_LIB_ECONOMY);

	register_native("reze_econ_get_credits", "Native_GetCredits");
	register_native("reze_econ_set_credits", "Native_SetCredits");
	register_native("reze_econ_add_credits", "Native_AddCredits");
	register_native("reze_econ_can_afford", "Native_CanAfford");
	register_native("reze_econ_take_credits", "Native_TakeCredits");
	register_native("reze_econ_is_loaded", "Native_IsLoaded");
	register_native("reze_econ_save_player", "Native_SavePlayer");
	register_native("reze_econ_save_all", "Native_SaveAll");
	register_native("reze_econ_get_currency_name", "Native_GetCurrencyName");

	register_native("reze_econ_get_xp", "Native_GetXp");
	register_native("reze_econ_get_level", "Native_GetLevel");
	register_native("reze_econ_get_next_level_xp", "Native_GetNextLevelXp");
	register_native("reze_econ_add_xp", "Native_AddXp");
}

public plugin_init()
{
	register_plugin(PLUGIN_NAME, REZE_VERSION_STR, PLUGIN_AUTHOR);

	g_fwCreditsChangePre = CreateMultiForward("reze_fw_credits_change_pre", ET_CONTINUE, FP_CELL, FP_VAL_BYREF, FP_CELL);
	g_fwCreditsChanged = CreateMultiForward("reze_fw_credits_changed", ET_IGNORE, FP_CELL, FP_CELL, FP_CELL, FP_CELL);
	g_fwEconLoadPre = CreateMultiForward("reze_fw_econ_load_pre", ET_CONTINUE, FP_CELL, FP_STRING);
	g_fwEconSavePre = CreateMultiForward("reze_fw_econ_save_pre", ET_CONTINUE, FP_CELL, FP_STRING, FP_CELL);
	g_fwEconLevelUp = CreateMultiForward("reze_fw_econ_level_up", ET_IGNORE, FP_CELL, FP_CELL, FP_CELL);

	RegisterHookChain(RG_CBasePlayer_Killed, "RG_Player_Killed_Post", 1);

	register_clcmd("say /credits", "Cmd_Credits");
	register_clcmd("say_team /credits", "Cmd_Credits");
	register_clcmd("say !credits", "Cmd_Credits");
	register_clcmd("say /ammo", "Cmd_Credits");
	register_clcmd("say /ap", "Cmd_Credits");
	register_clcmd("say /xp", "Cmd_Credits");
	register_clcmd("say /level", "Cmd_Credits");
	register_clcmd("say /lvl", "Cmd_Credits");
	register_clcmd("say /money", "Cmd_Credits");
	register_clcmd("say /bal", "Cmd_Credits");
	register_clcmd("reze_credits", "Cmd_Credits");

	LoadEconomyConfig();
	OpenVaultHandle();
}

public plugin_end()
{
	SaveAllPlayersInternal(false);

	if (g_hVault != INVALID_HANDLE)
	{
		nvault_close(g_hVault);
		g_hVault = INVALID_HANDLE;
	}
}

/**
 * ============================================================================
 * Configuration & Storage Handle Management
 * ============================================================================
 */
public reze_fw_config_reloaded(iRevision)
{
	#pragma unused iRevision
	LoadEconomyConfig();
}

LoadEconomyConfig()
{
	if (!reze_has_module(REZE_LIB_CONFIG))
		return;

	reze_cfg_get_string("economy.currency_name", g_szCurrencyName, charsmax(g_szCurrencyName), "Ammo Points");
	reze_cfg_get_string("economy.vault_name", g_szVaultName, charsmax(g_szVaultName), "reze_economy");

	g_iStartingCredits = max(0, reze_cfg_get_int("economy.starting_credits", 25));
	g_iMaxCredits = max(0, reze_cfg_get_int("economy.max_credits", 100000));
	g_bSaveEnabled = reze_cfg_get_bool("economy.save_enabled", true);
	g_bNotifyRewards = reze_cfg_get_bool("economy.notify_rewards", true);
	if (reze_cfg_has("economy.rewards.damage_threshold"))
		g_flDamageThreshold = floatmax(0.0, reze_cfg_get_float("economy.rewards.damage_threshold", 500.0));
	else
		g_flDamageThreshold = floatmax(0.0, reze_cfg_get_float("economy.damage_threshold", 500.0));

	if (reze_cfg_has("economy.rewards.damage_credits"))
		g_iRewardDamage = max(0, reze_cfg_get_int("economy.rewards.damage_credits", 2));
	else
		g_iRewardDamage = max(0, reze_cfg_get_int("economy.rewards.damage", 2));
	g_iRewardInfect = max(0, reze_cfg_get_int("economy.rewards.infect", 5));
	g_iRewardKill = max(0, reze_cfg_get_int("economy.rewards.kill", 8));
	g_iRewardAssist = max(0, reze_cfg_get_int("economy.rewards.assist", 3));
	g_iRewardEscape = max(0, reze_cfg_get_int("economy.rewards.escape", 15));
	g_iRewardSurvive = max(0, reze_cfg_get_int("economy.rewards.survive", 10));
	g_iRewardTrigger = max(0, reze_cfg_get_int("economy.rewards.trigger", 5));
	g_iRewardBossKill = max(0, reze_cfg_get_int("economy.rewards.boss_kill", 25));

	// XP & Level progression config
	g_flXpDamageThreshold = floatmax(0.0, reze_cfg_get_float("economy.xp.damage_threshold", 250.0));
	g_iXpRewardDamage = max(0, reze_cfg_get_int("economy.xp.damage_xp", 5));
	g_iXpRewardInfect = max(0, reze_cfg_get_int("economy.xp.infect", 15));
	g_iXpRewardKill = max(0, reze_cfg_get_int("economy.xp.kill", 20));
	g_iXpRewardEscape = max(0, reze_cfg_get_int("economy.xp.escape", 30));
	g_iXpRewardSurvive = max(0, reze_cfg_get_int("economy.xp.survive", 15));
	g_iXpRewardTrigger = max(0, reze_cfg_get_int("economy.xp.trigger", 10));
	g_iXpRewardBossKill = max(0, reze_cfg_get_int("economy.xp.boss_kill", 40));
	g_iBaseLevelXp = max(10, reze_cfg_get_int("economy.xp.base_level_xp", 100));
	g_iLevelXpStep = max(0, reze_cfg_get_int("economy.xp.level_xp_step", 100));

	for (new i = 1; i <= MaxClients; i++)
	{
		if (g_bLoaded[i])
		{
			g_iLevel[i] = CalcLevelFromXp(g_iXp[i]);
		}
	}
}

OpenVaultHandle()
{
	if (g_hVault != INVALID_HANDLE)
	{
		nvault_close(g_hVault);
		g_hVault = INVALID_HANDLE;
	}

	if (!g_bSaveEnabled || g_szVaultName[0] == EOS)
		return;

	g_hVault = nvault_open(g_szVaultName);
	if (g_hVault == INVALID_HANDLE)
	{
		log_amx("[ReZE Economy] WARNING: Failed to open nVault '%s'; running in-memory only.", g_szVaultName);
	}
}

/**
 * ============================================================================
 * Client Lifecycle & Persistence
 * ============================================================================
 */
public client_connect(id)
{
	ResetPlayerSlot(id);
}

public client_putinserver(id)
{
	if (is_user_bot(id) || is_user_hltv(id))
	{
		g_bIsBot[id] = true;
		g_iCredits[id] = g_iStartingCredits;
		g_iXp[id] = 0;
		g_iLevel[id] = 1;
		g_bLoaded[id] = true;
		g_bDirty[id] = false;
		g_szAuthId[id][0] = EOS;
		return;
	}

	// Fallback if client_authorized fired before putinserver without valid authid
	if (!g_bLoaded[id])
	{
		LoadPlayerCredits(id);
	}
}

public client_authorized(id, const szAuthId[])
{
	if (is_user_bot(id) || is_user_hltv(id))
	{
		g_bIsBot[id] = true;
		g_iCredits[id] = g_iStartingCredits;
		g_iXp[id] = 0;
		g_iLevel[id] = 1;
		g_bLoaded[id] = true;
		return;
	}

	copy(g_szAuthId[id], charsmax(g_szAuthId[]), szAuthId);
	LoadPlayerCredits(id);
}

public client_disconnected(id)
{
	if (g_bLoaded[id] && !g_bIsBot[id] && g_bDirty[id])
	{
		SavePlayerInternal(id);
	}
	ResetPlayerSlot(id);
}

ResetPlayerSlot(id)
{
	g_iCredits[id] = 0;
	g_iXp[id] = 0;
	g_iLevel[id] = 1;
	g_bLoaded[id] = false;
	g_bDirty[id] = false;
	g_bIsBot[id] = false;
	g_szAuthId[id][0] = EOS;
	g_flDamagePool[id] = 0.0;
	g_flXpDamagePool[id] = 0.0;
	g_flLastTriggerReward[id] = 0.0;
}

bool:IsValidPersistAuthId(const szAuthId[])
{
	if (szAuthId[0] == EOS)
		return false;

	if (equali(szAuthId, "STEAM_ID_PENDING") ||
		equali(szAuthId, "STEAM_ID_LAN") ||
		equali(szAuthId, "VALVE_ID_PENDING") ||
		equali(szAuthId, "BOT") ||
		equali(szAuthId, "HLTV"))
	{
		return false;
	}

	return true;
}

LoadPlayerCredits(id)
{
	if (g_bIsBot[id])
		return;

	if (g_szAuthId[id][0] == EOS)
	{
		get_user_authid(id, g_szAuthId[id], charsmax(g_szAuthId[]));
	}

	if (!IsValidPersistAuthId(g_szAuthId[id]))
	{
		// Assign starting balance in memory if authid is LAN/pending
		g_iCredits[id] = g_iStartingCredits;
		g_iXp[id] = 0;
		g_iLevel[id] = 1;
		g_bLoaded[id] = true;
		g_bDirty[id] = false;
		return;
	}

	// Give pluggable external storage addons (MySQL/SQLite) first chance to handle loading
	new iRet;
	ExecuteForward(g_fwEconLoadPre, iRet, id, g_szAuthId[id]);
	if (iRet >= REZE_SUPERCEDE)
	{
		return;
	}

	new iAmount = g_iStartingCredits;
	new iXp = 0;
	if (g_bSaveEnabled && g_hVault != INVALID_HANDLE)
	{
		new szVal[48], iTimestamp;
		if (nvault_lookup(g_hVault, g_szAuthId[id], szVal, charsmax(szVal), iTimestamp))
		{
			new szCred[24], szXp[24];
			strtok2(szVal, szCred, charsmax(szCred), szXp, charsmax(szXp), ' ', 1);
			iAmount = ClampCredits(str_to_num(szCred));
			if (szXp[0] != EOS)
			{
				iXp = max(0, str_to_num(szXp));
			}
		}
	}

	g_iCredits[id] = iAmount;
	g_iXp[id] = iXp;
	g_iLevel[id] = CalcLevelFromXp(iXp);
	g_bLoaded[id] = true;
	g_bDirty[id] = false;
}

bool:SavePlayerInternal(id)
{
	if (!reze_is_valid_player(id) || !g_bLoaded[id] || g_bIsBot[id])
		return false;

	if (!IsValidPersistAuthId(g_szAuthId[id]))
		return false;

	new iRet;
	ExecuteForward(g_fwEconSavePre, iRet, id, g_szAuthId[id], g_iCredits[id]);
	if (iRet >= REZE_SUPERCEDE)
	{
		g_bDirty[id] = false;
		return true;
	}

	if (!g_bSaveEnabled || g_hVault == INVALID_HANDLE)
		return false;

	new szVal[48];
	formatex(szVal, charsmax(szVal), "%d %d", g_iCredits[id], g_iXp[id]);
	nvault_set(g_hVault, g_szAuthId[id], szVal);
	g_bDirty[id] = false;
	return true;
}

bool:SaveAllPlayersInternal(bool:bDirtyOnly)
{
	new bool:bAny = false;
	for (new i = 1; i <= MaxClients; i++)
	{
		if (!is_user_connected(i) || g_bIsBot[i] || !g_bLoaded[i])
			continue;

		if (bDirtyOnly && !g_bDirty[i])
			continue;

		if (SavePlayerInternal(i))
			bAny = true;
	}
	return bAny;
}

/**
 * ============================================================================
 * Automatic ZE Reward Listeners
 * ============================================================================
 */
public reze_fw_round_start(iRoundNum)
{
	#pragma unused iRoundNum
	for (new i = 1; i <= MaxClients; i++)
	{
		g_flDamagePool[i] = 0.0;
		g_flXpDamagePool[i] = 0.0;
		g_flLastTriggerReward[i] = 0.0;
	}
}

public reze_fw_damage_dealt(iVictim, iAttacker, WeaponIdType:iWeaponId, Float:flDamage, iHitGroup, iDamageBits)
{
	#pragma unused iVictim, iWeaponId, iHitGroup, iDamageBits

	if (!reze_is_valid_player(iAttacker) || flDamage <= 0.0)
		return;

	if (g_iRewardDamage > 0 && g_flDamageThreshold > 0.0)
	{
		g_flDamagePool[iAttacker] += flDamage;
		if (g_flDamagePool[iAttacker] >= g_flDamageThreshold)
		{
			new iSteps = floatround(g_flDamagePool[iAttacker] / g_flDamageThreshold, floatround_floor);
			if (iSteps > 0)
			{
				g_flDamagePool[iAttacker] -= float(iSteps) * g_flDamageThreshold;
				AddCreditsInternal(iAttacker, iSteps * g_iRewardDamage, REZE_CREDIT_DAMAGE, false);
			}
		}
	}

	if (g_iXpRewardDamage > 0 && g_flXpDamageThreshold > 0.0)
	{
		g_flXpDamagePool[iAttacker] += flDamage;
		if (g_flXpDamagePool[iAttacker] >= g_flXpDamageThreshold)
		{
			new iXpSteps = floatround(g_flXpDamagePool[iAttacker] / g_flXpDamageThreshold, floatround_floor);
			if (iXpSteps > 0)
			{
				g_flXpDamagePool[iAttacker] -= float(iXpSteps) * g_flXpDamageThreshold;
				AddXpInternal(iAttacker, iXpSteps * g_iXpRewardDamage, "damage");
			}
		}
	}
}

public reze_fw_infect_post(iVictim, iAttacker, RezeInfectReason:iReason)
{
	if (iReason != REZE_INFECT_CLAW && iReason != REZE_INFECT_GRENADE)
		return;

	if (!reze_is_valid_player(iAttacker) || iAttacker == iVictim)
		return;

	if (g_iRewardInfect > 0)
	{
		AddCreditsInternal(iAttacker, g_iRewardInfect, REZE_CREDIT_INFECT, g_bNotifyRewards);
	}
	if (g_iXpRewardInfect > 0)
	{
		AddXpInternal(iAttacker, g_iXpRewardInfect, "infect");
	}
}

public RG_Player_Killed_Post(const iVictim, iAttacker, iGib)
{
	#pragma unused iGib

	if (reze_get_game_state() != REZE_STATE_ACTIVE)
		return;

	if (!reze_is_valid_player(iAttacker) || iAttacker == iVictim || !is_user_connected(iAttacker))
		return;

	new RezeTeam:iAttTeam = reze_get_player_team(iAttacker);
	new RezeTeam:iVicTeam = reze_get_player_team(iVictim);
	if (iAttTeam == REZE_TEAM_NONE || iAttTeam == iVicTeam)
		return;

	if (g_iRewardKill > 0)
	{
		AddCreditsInternal(iAttacker, g_iRewardKill, REZE_CREDIT_KILL, g_bNotifyRewards);
	}
	if (g_iXpRewardKill > 0)
	{
		AddXpInternal(iAttacker, g_iXpRewardKill, "kill");
	}
}

public reze_fw_assist(iAssister, iKiller, iVictim, Float:flDamageDealt)
{
	#pragma unused iKiller, iVictim, flDamageDealt

	if (g_iRewardAssist <= 0 || !reze_is_valid_player(iAssister))
		return;

	AddCreditsInternal(iAssister, g_iRewardAssist, REZE_CREDIT_ASSIST, g_bNotifyRewards);
}

public reze_fw_trigger_activated(iEnt, iActivator, const szTargetName[], const szMessage[])
{
	#pragma unused szTargetName, szMessage

	if ((g_iRewardTrigger <= 0 && g_iXpRewardTrigger <= 0) || iEnt <= 0)
		return;

	if (!reze_is_valid_player(iActivator) || !is_user_alive(iActivator))
		return;

	// Throttle per-player trigger credit burst (e.g. overlapping map triggers)
	new Float:flNow = get_gametime();
	if (flNow - g_flLastTriggerReward[iActivator] < 2.0)
		return;

	g_flLastTriggerReward[iActivator] = flNow;
	if (g_iRewardTrigger > 0)
	{
		AddCreditsInternal(iActivator, g_iRewardTrigger, REZE_CREDIT_TRIGGER, g_bNotifyRewards);
	}
	if (g_iXpRewardTrigger > 0)
	{
		AddXpInternal(iActivator, g_iXpRewardTrigger, "trigger");
	}
}

public reze_fw_boss_killed(iEnt, iKiller, const szName[])
{
	#pragma unused iEnt, szName

	if (!reze_is_valid_player(iKiller))
		return;

	if (g_iRewardBossKill > 0)
	{
		AddCreditsInternal(iKiller, g_iRewardBossKill, REZE_CREDIT_KILL, g_bNotifyRewards);
	}
	if (g_iXpRewardBossKill > 0)
	{
		AddXpInternal(iKiller, g_iXpRewardBossKill, "boss_kill");
	}
}

public reze_fw_round_end(RezeWinReason:iReason, iModeId)
{
	#pragma unused iModeId

	if (iReason == REZE_WIN_HUMANS_ESCAPED)
	{
		RewardAliveHumans(g_iRewardEscape, g_iXpRewardEscape, REZE_CREDIT_ESCAPE, "escape");
	}
	else if (iReason == REZE_WIN_HUMANS_SURVIVED)
	{
		RewardAliveHumans(g_iRewardSurvive, g_iXpRewardSurvive, REZE_CREDIT_SURVIVE, "survive");
	}

	// Flush dirty balances at round end
	SaveAllPlayersInternal(true);
}

RewardAliveHumans(iAmount, iXpAmount, RezeCreditReason:iReason, const szXpReason[])
{
	if (iAmount <= 0 && iXpAmount <= 0)
		return;

	new iPlayers[MAX_PLAYERS], iNum;
	get_players_ex(iPlayers, iNum, GetPlayers_ExcludeDead | GetPlayers_ExcludeHLTV);

	for (new i = 0; i < iNum; i++)
	{
		new id = iPlayers[i];
		if (reze_is_human(id))
		{
			if (iAmount > 0)
			{
				AddCreditsInternal(id, iAmount, iReason, g_bNotifyRewards);
			}
			if (iXpAmount > 0)
			{
				AddXpInternal(id, iXpAmount, szXpReason);
			}
		}
	}
}

/**
 * ============================================================================
 * Chat Commands
 * ============================================================================
 */
public Cmd_Credits(id)
{
	if (!is_user_connected(id))
		return PLUGIN_HANDLED;

	new iLvl = max(1, g_iLevel[id]);
	new iNextXp = GetLevelThresholdXp(iLvl + 1);
	client_print_color(id, print_team_blue, "^4[ReZE]^1 %s: ^4%d^1 | Level ^4%d^1 (XP: ^4%d^1/^4%d^1).", g_szCurrencyName, g_iCredits[id], iLvl, g_iXp[id], iNextXp);
	return PLUGIN_HANDLED;
}

/**
 * ============================================================================
 * Core Transaction Helpers
 * ============================================================================
 */
ClampCredits(iAmount)
{
	if (iAmount < 0)
		return 0;

	if (g_iMaxCredits > 0 && iAmount > g_iMaxCredits)
		return g_iMaxCredits;

	return iAmount;
}

bool:SetCreditsInternal(id, iAmount, RezeCreditReason:iReason)
{
	if (!reze_is_valid_player(id) || !is_user_connected(id))
		return false;

	new iOld = g_iCredits[id];
	new iNew = ClampCredits(iAmount);

	g_iCredits[id] = iNew;
	g_bLoaded[id] = true;

	if (iNew != iOld)
	{
		g_bDirty[id] = true;
		new iRet;
		ExecuteForward(g_fwCreditsChanged, iRet, id, iOld, iNew, iReason);
	}

	return true;
}

AddCreditsInternal(id, iDelta, RezeCreditReason:iReason, bool:bNotify)
{
	if (!reze_is_valid_player(id) || !is_user_connected(id))
		return 0;

	new iModDelta = iDelta;
	new iRet;
	ExecuteForward(g_fwCreditsChangePre, iRet, id, iModDelta, iReason);

	if (iRet >= REZE_SUPERCEDE || iModDelta == 0)
		return g_iCredits[id];

	new iOld = g_iCredits[id];
	new iNew = ClampCredits(iOld + iModDelta);

	if (iNew != iOld)
	{
		g_iCredits[id] = iNew;
		g_bDirty[id] = true;
		ExecuteForward(g_fwCreditsChanged, iRet, id, iOld, iNew, iReason);
	}

	if (bNotify && !g_bIsBot[id] && iModDelta != 0)
	{
		new szReason[24];
		GetCreditReasonLabel(iReason, szReason, charsmax(szReason));
		if (iModDelta > 0)
		{
			client_print_color(id, print_team_blue, "^4[ReZE]^1 ^4+%d^1 %s (%s) | Balance: ^4%d^1", iModDelta, g_szCurrencyName, szReason, g_iCredits[id]);
		}
		else
		{
			client_print_color(id, print_team_red, "^4[ReZE]^1 ^3%d^1 %s (%s) | Balance: ^4%d^1", iModDelta, g_szCurrencyName, szReason, g_iCredits[id]);
		}
	}

	return g_iCredits[id];
}

bool:TakeCreditsInternal(id, iCost, RezeCreditReason:iReason)
{
	if (!reze_is_valid_player(id) || !is_user_connected(id))
		return false;

	if (iCost < 0)
		return false;

	if (iCost == 0)
		return true;

	if (g_iCredits[id] < iCost)
		return false;

	new iDelta = -iCost;
	new iRet;
	ExecuteForward(g_fwCreditsChangePre, iRet, id, iDelta, iReason);

	if (iRet >= REZE_SUPERCEDE)
		return false;

	if (g_iCredits[id] + iDelta < 0)
		return false;

	new iOld = g_iCredits[id];
	new iNew = ClampCredits(iOld + iDelta);

	if (iNew != iOld)
	{
		g_iCredits[id] = iNew;
		g_bDirty[id] = true;
		ExecuteForward(g_fwCreditsChanged, iRet, id, iOld, iNew, iReason);
	}

	return true;
}

GetCreditReasonLabel(RezeCreditReason:iReason, szOut[], iMaxLen)
{
	switch (iReason)
	{
		case REZE_CREDIT_DAMAGE:    copy(szOut, iMaxLen, "Damage");
		case REZE_CREDIT_INFECT:    copy(szOut, iMaxLen, "Infection");
		case REZE_CREDIT_KILL:      copy(szOut, iMaxLen, "Kill");
		case REZE_CREDIT_ASSIST:    copy(szOut, iMaxLen, "Assist");
		case REZE_CREDIT_ESCAPE:    copy(szOut, iMaxLen, "Escape");
		case REZE_CREDIT_TRIGGER:   copy(szOut, iMaxLen, "Trigger");
		case REZE_CREDIT_SURVIVE:   copy(szOut, iMaxLen, "Survival");
		case REZE_CREDIT_PURCHASE:  copy(szOut, iMaxLen, "Purchase");
		case REZE_CREDIT_ADMIN:     copy(szOut, iMaxLen, "Admin");
		default:                    copy(szOut, iMaxLen, "Bonus");
	}
}

/**
 * ============================================================================
 * Public SDK Natives (`src/include/reze_economy.inc`)
 * ============================================================================
 */
public Native_GetCredits(iPlugin, iParams)
{
	#pragma unused iPlugin, iParams
	new id = get_param(1);
	if (!reze_is_valid_player(id) || !is_user_connected(id))
		return 0;

	return g_iCredits[id];
}

public bool:Native_SetCredits(iPlugin, iParams)
{
	#pragma unused iPlugin, iParams
	new id = get_param(1);
	new iAmount = get_param(2);
	new RezeCreditReason:iReason = RezeCreditReason:get_param(3);

	return SetCreditsInternal(id, iAmount, iReason);
}

public Native_AddCredits(iPlugin, iParams)
{
	#pragma unused iPlugin, iParams
	new id = get_param(1);
	new iDelta = get_param(2);
	new RezeCreditReason:iReason = RezeCreditReason:get_param(3);
	new bool:bNotify = bool:get_param(4);

	return AddCreditsInternal(id, iDelta, iReason, bNotify);
}

public bool:Native_CanAfford(iPlugin, iParams)
{
	#pragma unused iPlugin, iParams
	new id = get_param(1);
	new iCost = get_param(2);

	if (!reze_is_valid_player(id) || !is_user_connected(id) || iCost < 0)
		return false;

	return (g_iCredits[id] >= iCost);
}

public bool:Native_TakeCredits(iPlugin, iParams)
{
	#pragma unused iPlugin, iParams
	new id = get_param(1);
	new iCost = get_param(2);
	new RezeCreditReason:iReason = RezeCreditReason:get_param(3);

	return TakeCreditsInternal(id, iCost, iReason);
}

public bool:Native_IsLoaded(iPlugin, iParams)
{
	#pragma unused iPlugin, iParams
	new id = get_param(1);
	if (!reze_is_valid_player(id) || !is_user_connected(id))
		return false;

	return g_bLoaded[id];
}

public bool:Native_SavePlayer(iPlugin, iParams)
{
	#pragma unused iPlugin, iParams
	return SavePlayerInternal(get_param(1));
}

public bool:Native_SaveAll(iPlugin, iParams)
{
	#pragma unused iPlugin, iParams
	return SaveAllPlayersInternal(false);
}

public Native_GetCurrencyName(iPlugin, iParams)
{
	#pragma unused iPlugin, iParams
	new iMaxLen = get_param(2);
	if (iMaxLen <= 0)
		return 0;

	return set_string(1, g_szCurrencyName, iMaxLen);
}

/**
 * ============================================================================
 * XP & Level Progression Helpers & Natives
 * ============================================================================
 */
GetLevelThresholdXp(iTargetLevel)
{
	if (iTargetLevel <= 1)
		return 0;

	new iN = iTargetLevel - 1;
	return (iN * g_iBaseLevelXp) + ((iN * (iN - 1)) / 2) * g_iLevelXpStep;
}

CalcLevelFromXp(iXp)
{
	if (iXp <= 0)
		return 1;

	new iLvl = 1;
	while (iLvl < 1000 && iXp >= GetLevelThresholdXp(iLvl + 1))
	{
		iLvl++;
	}
	return iLvl;
}

AddXpInternal(id, iDelta, const szReason[])
{
	#pragma unused szReason
	if (!reze_is_valid_player(id) || !is_user_connected(id))
		return 0;

	if (iDelta == 0)
		return g_iXp[id];

	new iOldXp = g_iXp[id];
	new iNewXp = max(0, iOldXp + iDelta);
	if (iNewXp == iOldXp)
		return iOldXp;

	new iOldLevel = max(1, g_iLevel[id]);
	new iNewLevel = CalcLevelFromXp(iNewXp);

	g_iXp[id] = iNewXp;
	g_iLevel[id] = iNewLevel;
	g_bDirty[id] = true;

	if (iNewLevel > iOldLevel)
	{
		new iRet;
		ExecuteForward(g_fwEconLevelUp, iRet, id, iNewLevel, iOldLevel);
		client_print_color(0, print_team_blue, "^4[ReZE]^1 ^3%n^1 reached ^4Level %d^1!", id, iNewLevel);
	}

	return g_iXp[id];
}

public Native_GetXp(iPlugin, iParams)
{
	#pragma unused iPlugin, iParams
	new id = get_param(1);
	if (!reze_is_valid_player(id) || !is_user_connected(id))
		return 0;

	return g_iXp[id];
}

public Native_GetLevel(iPlugin, iParams)
{
	#pragma unused iPlugin, iParams
	new id = get_param(1);
	if (!reze_is_valid_player(id) || !is_user_connected(id))
		return 1;

	return max(1, g_iLevel[id]);
}

public Native_GetNextLevelXp(iPlugin, iParams)
{
	#pragma unused iPlugin, iParams
	new id = get_param(1);
	if (!reze_is_valid_player(id) || !is_user_connected(id))
		return GetLevelThresholdXp(2);

	new iCurLevel = max(1, g_iLevel[id]);
	return GetLevelThresholdXp(iCurLevel + 1);
}

public Native_AddXp(iPlugin, iParams)
{
	#pragma unused iPlugin, iParams
	new id = get_param(1);
	new iAmount = get_param(2);
	new szReason[32];
	get_string(3, szReason, charsmax(szReason));

	return AddXpInternal(id, iAmount, szReason);
}

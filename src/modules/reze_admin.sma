#include <amxmodx>
#include <amxmisc>
#include <reapi>
#include <reze>

#pragma semicolon 1

#define PLUGIN_NAME     "ReZE Admin"
#define PLUGIN_AUTHOR   "ReZE Team"

enum AdminMenuAction
{
	ADMIN_ACT_NONE = 0,
	ADMIN_ACT_INFECT,
	ADMIN_ACT_HUMAN,
	ADMIN_ACT_RESPAWN_HUMAN,
	ADMIN_ACT_RESPAWN_ZOMBIE,
	ADMIN_ACT_LEADER
};

static const g_szDumpClasses[][] =
{
	"func_button",
	"trigger_once",
	"trigger_multiple",
	"game_text",
	"func_breakable"
};

new g_iAdminFlag = ADMIN_SLAY;
new g_iConfigFlag = ADMIN_CFG;
new AdminMenuAction:g_iPendingAction[MAX_PLAYERS + 1];

new bool:g_bHasConfig;
new bool:g_bHasClasses;
new bool:g_bHasDirector;
new bool:g_bHasEconomy;
new bool:g_bHasShop;

public plugin_init()
{
	register_plugin(PLUGIN_NAME, REZE_VERSION_STR, PLUGIN_AUTHOR);

	// Admin Menu triggers
	register_clcmd("say /zeadmin", "Cmd_AdminMenu");
	register_clcmd("say !zeadmin", "Cmd_AdminMenu");
	register_clcmd("say_team /zeadmin", "Cmd_AdminMenu");
	register_concmd("reze_admin", "Cmd_AdminMenu", ADMIN_SLAY, "- Open the ReZE Admin Menu");

	// Core admin & server console commands
	register_concmd("reze_infect", "Cmd_Infect", ADMIN_SLAY, "<target> - Infect a human player");
	register_concmd("reze_human", "Cmd_Humanize", ADMIN_SLAY, "<target> - Humanize a zombie player");
	register_concmd("reze_respawn", "Cmd_Respawn", ADMIN_SLAY, "<target> [human|zombie] - Respawn a player");
	register_concmd("reze_mode", "Cmd_Mode", ADMIN_SLAY, "[mode_id|key|name|clear] - List or force next round mode");
	register_concmd("reze_reload", "Cmd_Reload", ADMIN_CFG, "- Hot-reload cascading ReZE JSON configs");
	register_concmd("reze_status", "Cmd_Status", ADMIN_SLAY, "- Print ReZE engine diagnostics");
	register_concmd("reze_entdump", "Cmd_EntDump", ADMIN_CFG, "[filter] - Dump map trigger/button/text/breakable entities for map JSON authoring");
}

public plugin_cfg()
{
	RefreshModules();
	LoadConfig();
}

public client_disconnected(id)
{
	g_iPendingAction[id] = ADMIN_ACT_NONE;
}

RefreshModules()
{
	g_bHasConfig = reze_has_module(REZE_LIB_CONFIG);
	g_bHasClasses = reze_has_module(REZE_LIB_CLASSES);
	g_bHasDirector = reze_has_module(REZE_LIB_DIRECTOR);
	g_bHasEconomy = reze_has_module(REZE_LIB_ECONOMY);
	g_bHasShop = reze_has_module(REZE_LIB_SHOP);
}

LoadConfig()
{
	if (!g_bHasConfig)
	{
		return;
	}

	new szFlag[16];
	reze_cfg_get_string("admin.flag", szFlag, charsmax(szFlag), "e");
	if (szFlag[0])
	{
		g_iAdminFlag = read_flags(szFlag);
	}

	reze_cfg_get_string("admin.config_flag", szFlag, charsmax(szFlag), "h");
	if (szFlag[0])
	{
		g_iConfigFlag = read_flags(szFlag);
	}
}

public reze_fw_config_reloaded(revision)
{
	#pragma unused revision
	RefreshModules();
	LoadConfig();
}

bool:HasAdminAccess(id, iRequiredFlag)
{
	if (id == 0)
	{
		return true;
	}
	return bool:(get_user_flags(id) & iRequiredFlag);
}

GetActorName(id, output[], maxlen)
{
	if (id == 0)
	{
		copy(output, maxlen, "SERVER");
	}
	else
	{
		get_user_name(id, output, maxlen);
	}
}

// ============================================================================
// Console Commands
// ============================================================================

public Cmd_Infect(id, level, cid)
{
	#pragma unused level, cid
	if (!HasAdminAccess(id, g_iAdminFlag))
	{
		console_print(id, "[ReZE] You do not have access to this command.");
		return PLUGIN_HANDLED;
	}

	if (read_argc() < 2)
	{
		console_print(id, "Usage: reze_infect <name|#userid>");
		return PLUGIN_HANDLED;
	}

	new szArg[64];
	read_argv(1, szArg, charsmax(szArg));

	new iTarget = cmd_target(id, szArg, CMDTARGET_ALLOW_SELF | CMDTARGET_ONLY_ALIVE);
	if (!iTarget)
	{
		return PLUGIN_HANDLED;
	}

	if (reze_is_zombie(iTarget))
	{
		console_print(id, "[ReZE] Target is already a zombie.");
		return PLUGIN_HANDLED;
	}

	if (reze_infect_player(iTarget, 0, REZE_INFECT_ADMIN, false))
	{
		new szAdmin[MAX_NAME_LENGTH], szTarget[MAX_NAME_LENGTH];
		GetActorName(id, szAdmin, charsmax(szAdmin));
		get_user_name(iTarget, szTarget, charsmax(szTarget));
		client_print_color(0, print_team_red, "^4[ReZE]^1 Admin ^3%s^1 infected ^3%s^1.", szAdmin, szTarget);
		console_print(id, "[ReZE] Infected %s.", szTarget);
	}
	else
	{
		console_print(id, "[ReZE] Infection was blocked or invalid.");
	}

	return PLUGIN_HANDLED;
}

public Cmd_Humanize(id, level, cid)
{
	#pragma unused level, cid
	if (!HasAdminAccess(id, g_iAdminFlag))
	{
		console_print(id, "[ReZE] You do not have access to this command.");
		return PLUGIN_HANDLED;
	}

	if (read_argc() < 2)
	{
		console_print(id, "Usage: reze_human <name|#userid>");
		return PLUGIN_HANDLED;
	}

	new szArg[64];
	read_argv(1, szArg, charsmax(szArg));

	new iTarget = cmd_target(id, szArg, CMDTARGET_ALLOW_SELF | CMDTARGET_ONLY_ALIVE);
	if (!iTarget)
	{
		return PLUGIN_HANDLED;
	}

	if (reze_is_human(iTarget))
	{
		console_print(id, "[ReZE] Target is already a human.");
		return PLUGIN_HANDLED;
	}

	if (reze_humanize_player(iTarget, REZE_HUMAN_ADMIN, false))
	{
		new szAdmin[MAX_NAME_LENGTH], szTarget[MAX_NAME_LENGTH];
		GetActorName(id, szAdmin, charsmax(szAdmin));
		get_user_name(iTarget, szTarget, charsmax(szTarget));
		client_print_color(0, print_team_blue, "^4[ReZE]^1 Admin ^3%s^1 humanized ^3%s^1.", szAdmin, szTarget);
		console_print(id, "[ReZE] Humanized %s.", szTarget);
	}
	else
	{
		console_print(id, "[ReZE] Humanization was blocked or invalid.");
	}

	return PLUGIN_HANDLED;
}

public Cmd_Respawn(id, level, cid)
{
	#pragma unused level, cid
	if (!HasAdminAccess(id, g_iAdminFlag))
	{
		console_print(id, "[ReZE] You do not have access to this command.");
		return PLUGIN_HANDLED;
	}

	if (read_argc() < 2)
	{
		console_print(id, "Usage: reze_respawn <name|#userid> [human|zombie]");
		return PLUGIN_HANDLED;
	}

	new szArg[64], szTeam[16];
	read_argv(1, szArg, charsmax(szArg));
	if (read_argc() >= 3)
	{
		read_argv(2, szTeam, charsmax(szTeam));
	}

	new iTarget = cmd_target(id, szArg, CMDTARGET_ALLOW_SELF);
	if (!iTarget)
	{
		return PLUGIN_HANDLED;
	}

	new RezeTeam:iTeam = REZE_TEAM_ZOMBIE;
	if (szTeam[0])
	{
		if (equali(szTeam, "human") || equali(szTeam, "h") || equali(szTeam, "ct"))
		{
			iTeam = REZE_TEAM_HUMAN;
		}
		else if (equali(szTeam, "zombie") || equali(szTeam, "z") || equali(szTeam, "t"))
		{
			iTeam = REZE_TEAM_ZOMBIE;
		}
	}
	else if (reze_get_game_state() == REZE_STATE_COUNTDOWN || reze_get_game_state() == REZE_STATE_WARMUP)
	{
		iTeam = REZE_TEAM_HUMAN;
	}

	if (reze_respawn_player(iTarget, iTeam))
	{
		new szAdmin[MAX_NAME_LENGTH], szTarget[MAX_NAME_LENGTH];
		GetActorName(id, szAdmin, charsmax(szAdmin));
		get_user_name(iTarget, szTarget, charsmax(szTarget));
		client_print_color(
			0, print_team_default,
			"^4[ReZE]^1 Admin ^3%s^1 respawned ^3%s^1 as ^4%s^1.",
			szAdmin, szTarget, (iTeam == REZE_TEAM_HUMAN) ? "Human" : "Zombie"
		);
		console_print(id, "[ReZE] Respawned %s as %s.", szTarget, (iTeam == REZE_TEAM_HUMAN) ? "Human" : "Zombie");
	}
	else
	{
		console_print(id, "[ReZE] Failed to respawn target.");
	}

	return PLUGIN_HANDLED;
}

public Cmd_Mode(id, level, cid)
{
	#pragma unused level, cid
	if (!HasAdminAccess(id, g_iAdminFlag))
	{
		console_print(id, "[ReZE] You do not have access to this command.");
		return PLUGIN_HANDLED;
	}

	new iCount = reze_get_mode_count();
	if (read_argc() < 2)
	{
		new iCurrent = reze_get_current_mode();
		new iNext = reze_get_next_mode();
		console_print(id, "=== ReZE Round Modes (%d registered) ===", iCount);
		new szKey[REZE_MAX_KEY_LEN], szName[REZE_MAX_NAME_LEN];
		for (new i = 0; i < iCount; i++)
		{
			reze_get_mode_key(i, szKey, charsmax(szKey));
			reze_get_mode_name(i, szName, charsmax(szName));
			console_print(
				id, "  [%d] %-16s  %s%s%s",
				i, szKey, szName,
				(i == iCurrent) ? " (ACTIVE)" : "",
				(i == iNext) ? " (NEXT)" : ""
			);
		}
		console_print(id, "Usage: reze_mode <mode_id|key|name|clear>");
		return PLUGIN_HANDLED;
	}

	new szArg[REZE_MAX_NAME_LEN];
	read_argv(1, szArg, charsmax(szArg));

	if (equali(szArg, "clear") || equali(szArg, "auto") || equali(szArg, "none"))
	{
		reze_set_next_mode(REZE_INVALID_ID);
		console_print(id, "[ReZE] Cleared forced next round mode (back to automatic selection).");
		return PLUGIN_HANDLED;
	}

	new iModeId = ResolveModeArg(szArg);
	if (iModeId == REZE_INVALID_ID)
	{
		console_print(id, "[ReZE] Unknown round mode '%s'. Run 'reze_mode' with no args to list modes.", szArg);
		return PLUGIN_HANDLED;
	}

	if (reze_set_next_mode(iModeId))
	{
		new szName[REZE_MAX_NAME_LEN], szAdmin[MAX_NAME_LENGTH];
		reze_get_mode_name(iModeId, szName, charsmax(szName));
		GetActorName(id, szAdmin, charsmax(szAdmin));
		client_print_color(0, print_team_default, "^4[ReZE]^1 Admin ^3%s^1 queued next round mode: ^4%s^1.", szAdmin, szName);
		console_print(id, "[ReZE] Queued next round mode: [%d] %s.", iModeId, szName);
	}
	else
	{
		console_print(id, "[ReZE] Failed to queue round mode %d.", iModeId);
	}

	return PLUGIN_HANDLED;
}

ResolveModeArg(const arg[])
{
	new iCount = reze_get_mode_count();
	if (iCount <= 0)
	{
		return REZE_INVALID_ID;
	}

	// Numeric ID match
	if (is_str_num(arg))
	{
		new iNum = str_to_num(arg);
		if (0 <= iNum < iCount)
		{
			return iNum;
		}
	}

	// Exact key lookup
	new iFound = reze_find_mode(arg);
	if (iFound != REZE_INVALID_ID)
	{
		return iFound;
	}

	// Case-insensitive key or substring name match
	new szKey[REZE_MAX_KEY_LEN], szName[REZE_MAX_NAME_LEN];
	for (new i = 0; i < iCount; i++)
	{
		reze_get_mode_key(i, szKey, charsmax(szKey));
		reze_get_mode_name(i, szName, charsmax(szName));
		if (equali(szKey, arg) || equali(szName, arg) || containi(szName, arg) != -1)
		{
			return i;
		}
	}

	return REZE_INVALID_ID;
}

public Cmd_Reload(id, level, cid)
{
	#pragma unused level, cid
	if (!HasAdminAccess(id, g_iConfigFlag))
	{
		console_print(id, "[ReZE] You do not have access to this command.");
		return PLUGIN_HANDLED;
	}

	if (!reze_has_module(REZE_LIB_CONFIG))
	{
		console_print(id, "[ReZE] Config module is not loaded.");
		return PLUGIN_HANDLED;
	}

	new bool:bOk = reze_cfg_reload();
	new iRev = reze_cfg_get_revision();
	if (bOk)
	{
		new szAdmin[MAX_NAME_LENGTH];
		GetActorName(id, szAdmin, charsmax(szAdmin));
		console_print(id, "[ReZE] Config hot-reloaded successfully (revision %d).", iRev);
		client_print_color(0, print_team_default, "^4[ReZE]^1 Config hot-reloaded by ^3%s^1 (rev ^4#%d^1).", szAdmin, iRev);
	}
	else
	{
		console_print(id, "[ReZE] Config reload completed with errors (revision %d). Check server log.", iRev);
	}

	return PLUGIN_HANDLED;
}

public Cmd_Status(id, level, cid)
{
	#pragma unused level, cid
	if (!HasAdminAccess(id, g_iAdminFlag))
	{
		console_print(id, "[ReZE] You do not have access to this command.");
		return PLUGIN_HANDLED;
	}

	RefreshModules();

	new szMap[64], szState[32], szCurMode[REZE_MAX_NAME_LEN], szNextMode[REZE_MAX_NAME_LEN];
	rh_get_mapname(szMap, charsmax(szMap));

	new RezeGameState:iState = reze_get_game_state();
	GetStateName(iState, szState, charsmax(szState));

	new iCurMode = reze_get_current_mode();
	if (iCurMode == REZE_INVALID_ID || !reze_get_mode_name(iCurMode, szCurMode, charsmax(szCurMode)))
	{
		copy(szCurMode, charsmax(szCurMode), "None");
	}

	new iNextMode = reze_get_next_mode();
	if (iNextMode == REZE_INVALID_ID || !reze_get_mode_name(iNextMode, szNextMode, charsmax(szNextMode)))
	{
		copy(szNextMode, charsmax(szNextMode), "Auto");
	}

	new iRev = g_bHasConfig ? reze_cfg_get_revision() : 0;

	console_print(id, "================ ReZE Engine Status ================");
	console_print(id, "Version      : %s (API %d) | Map: %s | Config Rev: #%d", REZE_VERSION_STR, REZE_API_VERSION, szMap, iRev);
	console_print(id, "State        : %s | Round: #%d | Elapsed: %.1fs | StateLeft: %.1fs", szState, reze_get_round_number(), reze_get_round_elapsed(), reze_get_state_time_left());
	console_print(id, "Round Mode   : %s (id=%d) | Next: %s", szCurMode, iCurMode, szNextMode);
	console_print(id, "Players      : Active=%d | Alive Humans=%d | Alive Zombies=%d", reze_get_total_active_players(), reze_get_alive_humans(), reze_get_alive_zombies());

	if (g_bHasDirector)
	{
		new szStage[REZE_MAX_NAME_LEN], szDefLabel[REZE_MAX_NAME_LEN], szLeader[MAX_NAME_LENGTH];
		reze_director_get_stage_name(szStage, charsmax(szStage));
		new iLeader = reze_director_get_leader();
		if (reze_is_valid_player(iLeader) && is_user_connected(iLeader))
		{
			get_user_name(iLeader, szLeader, charsmax(szLeader));
		}
		else
		{
			copy(szLeader, charsmax(szLeader), "None");
		}

		console_print(
			id, "Director     : Stage=%d (%s) | Semiclip=%s | Leader=%s",
			reze_director_get_stage(),
			szStage[0] ? szStage : "default",
			reze_director_get_semiclip() ? "ON" : "OFF",
			szLeader
		);

		if (reze_director_is_defending())
		{
			reze_director_get_defend_label(szDefLabel, charsmax(szDefLabel));
			console_print(id, "Defend Timer : ACTIVE [%s] %.1fs left", szDefLabel, reze_director_get_defend_left());
		}
		else
		{
			console_print(id, "Defend Timer : Inactive");
		}

		new Float:flBossHp, Float:flBossMax, szBossName[REZE_MAX_NAME_LEN];
		new iBossEnt = reze_director_get_active_boss(flBossHp, flBossMax, szBossName, charsmax(szBossName));
		if (iBossEnt > 0)
		{
			console_print(id, "Active Boss  : %s (ent=%d) %.0f / %.0f HP", szBossName, iBossEnt, flBossHp, flBossMax);
		}
		else
		{
			console_print(id, "Active Boss  : None");
		}
	}

	new iClassesTotal = g_bHasClasses ? reze_class_get_count(REZE_TEAM_NONE) : 0;
	new iClassesH = g_bHasClasses ? reze_class_get_count(REZE_TEAM_HUMAN) : 0;
	new iClassesZ = g_bHasClasses ? reze_class_get_count(REZE_TEAM_ZOMBIE) : 0;
	new iShopItems = g_bHasShop ? reze_shop_get_item_count() : 0;
	console_print(id, "Registries   : Modes=%d | Classes=%d (H:%d Z:%d) | ShopItems=%d", reze_get_mode_count(), iClassesTotal, iClassesH, iClassesZ, iShopItems);

	// Per-player live snapshot with effective composed stats (modifiers visible!)
	new players[MAX_PLAYERS], iCount;
	get_players_ex(players, iCount, GetPlayers_ExcludeHLTV);
	if (iCount > 0)
	{
		console_print(id, "---- Connected Players (%d) ----", iCount);
		new p, szName[MAX_NAME_LENGTH], szClass[REZE_MAX_NAME_LEN];
		for (new i = 0; i < iCount; i++)
		{
			p = players[i];
			get_user_name(p, szName, charsmax(szName));

			copy(szClass, charsmax(szClass), "-");
			if (g_bHasClasses)
			{
				new iCid = reze_class_get_player(p);
				if (iCid != REZE_INVALID_ID)
				{
					reze_class_get_name(iCid, szClass, charsmax(szClass));
				}
			}

			new Float:flSpd = g_bHasClasses ? reze_stat_get_effective(p, REZE_STAT_SPEED) : 0.0;
			new Float:flGrav = g_bHasClasses ? reze_stat_get_effective(p, REZE_STAT_GRAVITY) : 1.0;
			new Float:flKb = g_bHasClasses ? reze_stat_get_effective(p, REZE_STAT_KNOCKBACK_TAKEN) : 1.0;
			new iCred = g_bHasEconomy ? reze_econ_get_credits(p) : 0;

			console_print(
				id, "  #%-2d %-18s [%s/%s] Class:%-14s HP:%-4d Spd:%.0f Grav:%.2f KB:%.2f Cr:%d",
				get_user_userid(p), szName,
				reze_is_zombie(p) ? "ZM" : (reze_is_human(p) ? "HM" : "SP"),
				is_user_alive(p) ? "A" : "D",
				szClass,
				is_user_alive(p) ? get_user_health(p) : 0,
				flSpd, flGrav, flKb, iCred
			);
		}
	}

	console_print(id, "====================================================");
	return PLUGIN_HANDLED;
}

public Cmd_EntDump(id, level, cid)
{
	#pragma unused level, cid
	if (!HasAdminAccess(id, g_iConfigFlag))
	{
		console_print(id, "[ReZE] You do not have access to this command.");
		return PLUGIN_HANDLED;
	}

	new szFilter[64];
	if (read_argc() >= 2)
	{
		read_argv(1, szFilter, charsmax(szFilter));
	}

	new szMap[64];
	rh_get_mapname(szMap, charsmax(szMap));

	console_print(id, "=== ReZE Entity Dump: %s (filter: '%s') ===", szMap, szFilter[0] ? szFilter : "all ZE entities");
	console_print(id, "%-5s %-18s %-22s %-18s %-24s %s", "ENT", "CLASSNAME", "TARGETNAME", "TARGET", "ORIGIN (x, y, z)", "EXTRA");

	new iTotal = 0;

	// If filter matches a specific classname not in our default list, scan it directly
	new bool:bMatchedDefault = false;
	for (new c = 0; c < sizeof(g_szDumpClasses); c++)
	{
		if (!szFilter[0] || containi(g_szDumpClasses[c], szFilter) != -1)
		{
			bMatchedDefault = true;
			iTotal += DumpEntitiesOfClass(id, g_szDumpClasses[c], "");
		}
	}

	if (!bMatchedDefault && szFilter[0])
	{
		// First try as an exact classname
		new iDirect = DumpEntitiesOfClass(id, szFilter, "");
		if (iDirect > 0)
		{
			iTotal += iDirect;
		}
		else
		{
			// Otherwise filter our default ZE classes by targetname/message substring
			for (new c = 0; c < sizeof(g_szDumpClasses); c++)
			{
				iTotal += DumpEntitiesOfClass(id, g_szDumpClasses[c], szFilter);
			}
		}
	}

	console_print(id, "=== Total matching entities: %d ===", iTotal);
	console_print(id, "Tip: Use targetnames & origins in configs/reze/maps/%s.json under ^"director.triggers^" / ^"director.bosses^".", szMap);
	return PLUGIN_HANDLED;
}

DumpEntitiesOfClass(id, const szClass[], const szSubFilter[])
{
	new iEnt = NULLENT;
	new iFound = 0;
	new szTargetName[64], szTarget[64], szMsg[96], szExtra[128];
	new Float:vecOrigin[3], Float:vecMin[3], Float:vecMax[3];

	while ((iEnt = rg_find_ent_by_class(iEnt, szClass)) > 0)
	{
		get_entvar(iEnt, var_targetname, szTargetName, charsmax(szTargetName));
		get_entvar(iEnt, var_target, szTarget, charsmax(szTarget));
		get_entvar(iEnt, var_message, szMsg, charsmax(szMsg));

		if (szSubFilter[0]
			&& containi(szTargetName, szSubFilter) == -1
			&& containi(szTarget, szSubFilter) == -1
			&& containi(szMsg, szSubFilter) == -1)
		{
			continue;
		}

		// Brush entities often have var_origin = {0,0,0}; compute bbox center as real world origin
		get_entvar(iEnt, var_origin, vecOrigin);
		if (vecOrigin[0] == 0.0 && vecOrigin[1] == 0.0 && vecOrigin[2] == 0.0)
		{
			get_entvar(iEnt, var_absmin, vecMin);
			get_entvar(iEnt, var_absmax, vecMax);
			vecOrigin[0] = (vecMin[0] + vecMax[0]) * 0.5;
			vecOrigin[1] = (vecMin[1] + vecMax[1]) * 0.5;
			vecOrigin[2] = (vecMin[2] + vecMax[2]) * 0.5;
		}

		szExtra[0] = EOS;
		if (equal(szClass, "game_text") && szMsg[0])
		{
			formatex(szExtra, charsmax(szExtra), "msg=^"%s^"", szMsg);
		}
		else if (equal(szClass, "func_breakable"))
		{
			new Float:flHp = get_entvar(iEnt, var_health);
			formatex(szExtra, charsmax(szExtra), "hp=%.0f", flHp);
		}

		console_print(
			id, "%-5d %-18s %-22s %-18s (%6.0f, %6.0f, %6.0f)  %s",
			iEnt,
			szClass,
			szTargetName[0] ? szTargetName : "-",
			szTarget[0] ? szTarget : "-",
			vecOrigin[0], vecOrigin[1], vecOrigin[2],
			szExtra
		);
		iFound++;
	}

	return iFound;
}

GetStateName(RezeGameState:gameState, output[], maxlen)
{
	switch (gameState)
	{
		case REZE_STATE_WAITING: copy(output, maxlen, "WAITING");
		case REZE_STATE_WARMUP: copy(output, maxlen, "WARMUP");
		case REZE_STATE_COUNTDOWN: copy(output, maxlen, "COUNTDOWN");
		case REZE_STATE_ACTIVE: copy(output, maxlen, "ACTIVE");
		case REZE_STATE_ROUND_END: copy(output, maxlen, "ROUND_END");
		default: copy(output, maxlen, "UNKNOWN");
	}
}

// ============================================================================
// Paginated Admin Menu (/zeadmin, reze_admin)
// ============================================================================

public Cmd_AdminMenu(id)
{
	if (id == 0)
	{
		console_print(0, "[ReZE] Admin menu is in-game only. Use reze_status / reze_mode / reze_infect / reze_reload / reze_entdump.");
		return PLUGIN_HANDLED;
	}

	if (!HasAdminAccess(id, g_iAdminFlag))
	{
		client_print_color(id, print_team_default, "^4[ReZE]^1 You do not have permission to open the Admin Menu.");
		return PLUGIN_HANDLED;
	}

	OpenMainAdminMenu(id);
	return PLUGIN_HANDLED;
}

OpenMainAdminMenu(id)
{
	RefreshModules();

	new hMenu = menu_create("\yReZE Admin Menu", "Menu_MainHandler");
	menu_additem(hMenu, "Infect Player", "infect");
	menu_additem(hMenu, "Humanize Player", "human");
	menu_additem(hMenu, "Respawn as Human", "respawn_h");
	menu_additem(hMenu, "Respawn as Zombie", "respawn_z");
	menu_additem(hMenu, "Force Next Round Mode", "mode");

	if (g_bHasDirector)
	{
		menu_additem(hMenu, "Assign Team Leader", "leader");
		new szSemi[48];
		formatex(szSemi, charsmax(szSemi), "Toggle Semiclip: %s", reze_director_get_semiclip() ? "\yON" : "\rOFF");
		menu_additem(hMenu, szSemi, "semiclip");
	}

	menu_additem(hMenu, "End Round (Force Win)", "endround");
	menu_additem(hMenu, "Hot-Reload Configs", "reload");
	menu_additem(hMenu, "Print Engine Status (Console)", "status");

	menu_display(id, hMenu);
}

public Menu_MainHandler(id, hMenu, item)
{
	if (item == MENU_EXIT || !is_user_connected(id))
	{
		menu_destroy(hMenu);
		return PLUGIN_HANDLED;
	}

	new szInfo[24], iAccess, iCallback;
	menu_item_getinfo(hMenu, item, iAccess, szInfo, charsmax(szInfo), _, _, iCallback);
	menu_destroy(hMenu);

	if (equal(szInfo, "infect"))
	{
		OpenPlayerPicker(id, ADMIN_ACT_INFECT, "\ySelect Human to Infect");
	}
	else if (equal(szInfo, "human"))
	{
		OpenPlayerPicker(id, ADMIN_ACT_HUMAN, "\ySelect Zombie to Humanize");
	}
	else if (equal(szInfo, "respawn_h"))
	{
		OpenPlayerPicker(id, ADMIN_ACT_RESPAWN_HUMAN, "\ySelect Player to Respawn (Human)");
	}
	else if (equal(szInfo, "respawn_z"))
	{
		OpenPlayerPicker(id, ADMIN_ACT_RESPAWN_ZOMBIE, "\ySelect Player to Respawn (Zombie)");
	}
	else if (equal(szInfo, "leader"))
	{
		OpenPlayerPicker(id, ADMIN_ACT_LEADER, "\ySelect New Team Leader");
	}
	else if (equal(szInfo, "mode"))
	{
		OpenModePicker(id);
	}
	else if (equal(szInfo, "semiclip"))
	{
		if (g_bHasDirector)
		{
			new bool:bNew = !reze_director_get_semiclip();
			reze_director_set_semiclip(bNew);
			client_print_color(0, print_team_default, "^4[ReZE]^1 Admin toggled Semiclip: ^3%s^1.", bNew ? "ON" : "OFF");
		}
		OpenMainAdminMenu(id);
	}
	else if (equal(szInfo, "endround"))
	{
		OpenEndRoundMenu(id);
	}
	else if (equal(szInfo, "reload"))
	{
		Cmd_Reload(id, 0, 0);
		OpenMainAdminMenu(id);
	}
	else if (equal(szInfo, "status"))
	{
		Cmd_Status(id, 0, 0);
		client_print_color(id, print_team_default, "^4[ReZE]^1 Diagnostics printed to your console.");
		OpenMainAdminMenu(id);
	}

	return PLUGIN_HANDLED;
}

OpenPlayerPicker(id, AdminMenuAction:action, const title[])
{
	g_iPendingAction[id] = action;
	new hMenu = menu_create(title, "Menu_PlayerPickerHandler");

	if (action == ADMIN_ACT_LEADER)
	{
		menu_additem(hMenu, "\rClear Current Leader", "0");
	}

	new players[MAX_PLAYERS], iCount;
	get_players_ex(players, iCount, GetPlayers_ExcludeHLTV);

	new p, szName[MAX_NAME_LENGTH], szLabel[96], szUid[16], iAdded = 0;
	for (new i = 0; i < iCount; i++)
	{
		p = players[i];
		if ((action == ADMIN_ACT_INFECT || action == ADMIN_ACT_LEADER) && (!is_user_alive(p) || !reze_is_human(p)))
		{
			continue;
		}
		if (action == ADMIN_ACT_HUMAN && (!is_user_alive(p) || !reze_is_zombie(p)))
		{
			continue;
		}

		get_user_name(p, szName, charsmax(szName));
		formatex(
			szLabel, charsmax(szLabel), "%s \d[%s]",
			szName,
			is_user_alive(p) ? (reze_is_zombie(p) ? "ZM" : "HM") : "DEAD"
		);
		num_to_str(get_user_userid(p), szUid, charsmax(szUid));
		menu_additem(hMenu, szLabel, szUid);
		iAdded++;
	}

	if (iAdded == 0 && action != ADMIN_ACT_LEADER)
	{
		menu_destroy(hMenu);
		client_print_color(id, print_team_default, "^4[ReZE]^1 No eligible players found.");
		OpenMainAdminMenu(id);
		return;
	}

	menu_display(id, hMenu);
}

public Menu_PlayerPickerHandler(id, hMenu, item)
{
	if (item == MENU_EXIT || !is_user_connected(id))
	{
		menu_destroy(hMenu);
		return PLUGIN_HANDLED;
	}

	new szInfo[16], iAccess, iCallback;
	menu_item_getinfo(hMenu, item, iAccess, szInfo, charsmax(szInfo), _, _, iCallback);
	menu_destroy(hMenu);

	new AdminMenuAction:action = g_iPendingAction[id];
	g_iPendingAction[id] = ADMIN_ACT_NONE;

	new iUid = str_to_num(szInfo);
	if (action == ADMIN_ACT_LEADER && iUid == 0)
	{
		if (g_bHasDirector)
		{
			reze_director_set_leader(0);
			client_print_color(0, print_team_default, "^4[ReZE]^1 Admin cleared the current Team Leader.");
		}
		OpenMainAdminMenu(id);
		return PLUGIN_HANDLED;
	}

	new iTarget = find_player("k", iUid);
	if (!reze_is_valid_player(iTarget) || !is_user_connected(iTarget))
	{
		client_print_color(id, print_team_default, "^4[ReZE]^1 Selected player is no longer connected.");
		OpenMainAdminMenu(id);
		return PLUGIN_HANDLED;
	}

	new szAdmin[MAX_NAME_LENGTH], szTarget[MAX_NAME_LENGTH];
	get_user_name(id, szAdmin, charsmax(szAdmin));
	get_user_name(iTarget, szTarget, charsmax(szTarget));

	switch (action)
	{
		case ADMIN_ACT_INFECT:
		{
			if (reze_infect_player(iTarget, 0, REZE_INFECT_ADMIN, false))
			{
				client_print_color(0, print_team_red, "^4[ReZE]^1 Admin ^3%s^1 infected ^3%s^1.", szAdmin, szTarget);
			}
		}
		case ADMIN_ACT_HUMAN:
		{
			if (reze_humanize_player(iTarget, REZE_HUMAN_ADMIN, false))
			{
				client_print_color(0, print_team_blue, "^4[ReZE]^1 Admin ^3%s^1 humanized ^3%s^1.", szAdmin, szTarget);
			}
		}
		case ADMIN_ACT_RESPAWN_HUMAN:
		{
			if (reze_respawn_player(iTarget, REZE_TEAM_HUMAN))
			{
				client_print_color(0, print_team_blue, "^4[ReZE]^1 Admin ^3%s^1 respawned ^3%s^1 as Human.", szAdmin, szTarget);
			}
		}
		case ADMIN_ACT_RESPAWN_ZOMBIE:
		{
			if (reze_respawn_player(iTarget, REZE_TEAM_ZOMBIE))
			{
				client_print_color(0, print_team_red, "^4[ReZE]^1 Admin ^3%s^1 respawned ^3%s^1 as Zombie.", szAdmin, szTarget);
			}
		}
		case ADMIN_ACT_LEADER:
		{
			if (g_bHasDirector && reze_director_set_leader(iTarget))
			{
				client_print_color(0, print_team_blue, "^4[ReZE]^1 Admin ^3%s^1 assigned ^4%s^1 as Team Leader!", szAdmin, szTarget);
			}
		}
	}

	OpenMainAdminMenu(id);
	return PLUGIN_HANDLED;
}

OpenModePicker(id)
{
	new hMenu = menu_create("\yForce Next Round Mode", "Menu_ModePickerHandler");
	menu_additem(hMenu, "\yAutomatic Selection (Clear Forced)", "-1");

	new iCount = reze_get_mode_count();
	new iNext = reze_get_next_mode();
	new szName[REZE_MAX_NAME_LEN], szLabel[96], szId[12];
	for (new i = 0; i < iCount; i++)
	{
		reze_get_mode_name(i, szName, charsmax(szName));
		formatex(szLabel, charsmax(szLabel), "%s%s", szName, (i == iNext) ? " \y[QUEUED]" : "");
		num_to_str(i, szId, charsmax(szId));
		menu_additem(hMenu, szLabel, szId);
	}

	menu_display(id, hMenu);
}

public Menu_ModePickerHandler(id, hMenu, item)
{
	if (item == MENU_EXIT || !is_user_connected(id))
	{
		menu_destroy(hMenu);
		return PLUGIN_HANDLED;
	}

	new szInfo[12], iAccess, iCallback;
	menu_item_getinfo(hMenu, item, iAccess, szInfo, charsmax(szInfo), _, _, iCallback);
	menu_destroy(hMenu);

	new iModeId = str_to_num(szInfo);
	if (iModeId == REZE_INVALID_ID)
	{
		reze_set_next_mode(REZE_INVALID_ID);
		client_print_color(id, print_team_default, "^4[ReZE]^1 Cleared forced next round mode.");
	}
	else if (reze_set_next_mode(iModeId))
	{
		new szName[REZE_MAX_NAME_LEN], szAdmin[MAX_NAME_LENGTH];
		reze_get_mode_name(iModeId, szName, charsmax(szName));
		get_user_name(id, szAdmin, charsmax(szAdmin));
		client_print_color(0, print_team_default, "^4[ReZE]^1 Admin ^3%s^1 queued next round mode: ^4%s^1.", szAdmin, szName);
	}

	OpenMainAdminMenu(id);
	return PLUGIN_HANDLED;
}

OpenEndRoundMenu(id)
{
	new hMenu = menu_create("\yForce Round End", "Menu_EndRoundHandler");
	menu_additem(hMenu, "Humans Escaped", "escape");
	menu_additem(hMenu, "Zombies Infected All", "zombies");
	menu_additem(hMenu, "Round Draw", "draw");
	menu_display(id, hMenu);
}

public Menu_EndRoundHandler(id, hMenu, item)
{
	if (item == MENU_EXIT || !is_user_connected(id))
	{
		menu_destroy(hMenu);
		return PLUGIN_HANDLED;
	}

	new szInfo[16], iAccess, iCallback;
	menu_item_getinfo(hMenu, item, iAccess, szInfo, charsmax(szInfo), _, _, iCallback);
	menu_destroy(hMenu);

	if (equal(szInfo, "escape"))
	{
		reze_end_round(REZE_WIN_HUMANS_ESCAPED);
	}
	else if (equal(szInfo, "zombies"))
	{
		reze_end_round(REZE_WIN_ZOMBIES_INFECTED_ALL);
	}
	else
	{
		reze_end_round(REZE_WIN_DRAW);
	}

	return PLUGIN_HANDLED;
}

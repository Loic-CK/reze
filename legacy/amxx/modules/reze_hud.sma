#include <amxmodx>
#include <amxmisc>
#include <reapi>
#include <vector>
#include <reze>

#pragma semicolon 1

#define PLUGIN_NAME     "ReZE HUD"
#define PLUGIN_AUTHOR   "ReZE Team"

#define HUD_BAR_SEGMENTS    14
#define HUD_XP_BAR_SEGMENTS 10
#define HUD_THROTTLE_INFECT 1.5

enum RezeHudStyle
{
	HUD_STYLE_FULL = 0,
	HUD_STYLE_COMPACT
};

// Cached configuration (refreshed on reze_fw_config_reloaded)
new bool:g_bHudEnabled = true;
new g_iRefreshHz = 2;
new bool:g_bShowDhud = true;
new bool:g_bShowDefendBar = true;
new bool:g_bShowBossBar = true;
new g_iFreezeUntilSeconds = 10;

// Sync HUD channels (single consolidated tick, zero set_task storms)
new g_iSyncStatus;
new g_iSyncDefend;
new g_iSyncBoss;
new g_hSyncSpeed;

// Per-player preferences
new bool:g_bPlayerHudOn[MAX_PLAYERS + 1];
new bool:g_bSpeedometer[MAX_PLAYERS + 1];
new RezeHudStyle:g_iPlayerHudStyle[MAX_PLAYERS + 1];

// Cached dynamic state for smooth bars & throttled banners
new g_iTick10HzCounter;
new Float:g_flDefendTotal;
new Float:g_flLastInfectBanner;
new g_iLastWarmupDhudSec = -1;
new bool:g_bShownWarmupRestarting;
new g_szCurrency[REZE_MAX_KEY_LEN] = "Ammo Points";

// Module availability cache
new bool:g_bHasClasses;
new bool:g_bHasDirector;
new bool:g_bHasEconomy;
new bool:g_bHasConfig;

public plugin_natives()
{
	register_library(REZE_LIB_HUD);
}

public plugin_init()
{
	register_plugin(PLUGIN_NAME, REZE_VERSION_STR, PLUGIN_AUTHOR);

	g_iSyncStatus = CreateHudSyncObj();
	g_iSyncDefend = CreateHudSyncObj();
	g_iSyncBoss = CreateHudSyncObj();
	g_hSyncSpeed = CreateHudSyncObj();

	register_clcmd("say /hud", "Cmd_ToggleHud");
	register_clcmd("say !hud", "Cmd_ToggleHud");
	register_clcmd("say_team /hud", "Cmd_ToggleHud");
	register_clcmd("reze_hud", "Cmd_ToggleHud");

	register_clcmd("say /hudmode", "Cmd_ToggleHudMode");
	register_clcmd("say !hudmode", "Cmd_ToggleHudMode");
	register_clcmd("say_team /hudmode", "Cmd_ToggleHudMode");
	register_clcmd("reze_hudmode", "Cmd_ToggleHudMode");

	register_clcmd("say /speed", "Cmd_ToggleSpeedometer");
	register_clcmd("say !speed", "Cmd_ToggleSpeedometer");
	register_clcmd("say_team /speed", "Cmd_ToggleSpeedometer");
	register_clcmd("say /speedometer", "Cmd_ToggleSpeedometer");
	register_clcmd("say !speedometer", "Cmd_ToggleSpeedometer");
	register_clcmd("reze_speed", "Cmd_ToggleSpeedometer");

	register_clcmd("say /hudmenu", "Cmd_HudMenu");
	register_clcmd("say !hudmenu", "Cmd_HudMenu");
	register_clcmd("say_team /hudmenu", "Cmd_HudMenu");
	register_clcmd("reze_hudmenu", "Cmd_HudMenu");

	for (new i = 1; i <= MAX_PLAYERS; i++)
	{
		g_bPlayerHudOn[i] = true;
		g_bSpeedometer[i] = true;
	}
}

public plugin_cfg()
{
	RefreshModuleAvailability();
	LoadConfig();
}

public client_putinserver(id)
{
	g_bPlayerHudOn[id] = true;
	g_bSpeedometer[id] = true;
	g_iPlayerHudStyle[id] = HUD_STYLE_FULL;
}

public client_disconnected(id)
{
	g_bPlayerHudOn[id] = false;
	g_bSpeedometer[id] = false;
	g_iPlayerHudStyle[id] = HUD_STYLE_FULL;
}

RefreshModuleAvailability()
{
	g_bHasClasses = reze_has_module(REZE_LIB_CLASSES);
	g_bHasDirector = reze_has_module(REZE_LIB_DIRECTOR);
	g_bHasEconomy = reze_has_module(REZE_LIB_ECONOMY);
	g_bHasConfig = reze_has_module(REZE_LIB_CONFIG);
}

LoadConfig()
{
	if (g_bHasConfig)
	{
		g_bHudEnabled = reze_cfg_get_bool("hud.enabled", true);
		g_iRefreshHz = clamp(reze_cfg_get_int("hud.refresh_hz", 2), 1, 2);
		g_bShowDhud = reze_cfg_get_bool("hud.show_dhud", true);
		g_bShowDefendBar = reze_cfg_get_bool("hud.show_defend_bar", true);
		g_bShowBossBar = reze_cfg_get_bool("hud.show_boss_bar", true);
		g_iFreezeUntilSeconds = reze_cfg_get_int("round.freeze_until_seconds", reze_cfg_get_int("core.freeze_until_seconds", 10));
	}

	if (g_bHasEconomy)
	{
		reze_econ_get_currency_name(g_szCurrency, charsmax(g_szCurrency));
		if (!g_szCurrency[0])
		{
			copy(g_szCurrency, charsmax(g_szCurrency), "Ammo Points");
		}
	}
}

public reze_fw_econ_level_up(id, new_level, old_level)
{
	#pragma unused old_level
	if (!g_bHudEnabled || !g_bShowDhud)
	{
		return;
	}

	if (!reze_is_valid_player(id) || !is_user_connected(id) || is_user_bot(id))
	{
		return;
	}

	set_dhudmessage(255, 215, 40, -1.0, 0.28, 0, 0.0, 3.2, 0.08, 0.4);
	show_dhudmessage(id, "LEVEL UP!^nYou reached Level %d!", new_level);
}

public reze_fw_config_reloaded(revision)
{
	#pragma unused revision
	RefreshModuleAvailability();
	LoadConfig();
}

public reze_fw_state_changed(RezeGameState:old_state, RezeGameState:new_state)
{
	if (old_state == REZE_STATE_WARMUP && new_state != REZE_STATE_WARMUP && !g_bShownWarmupRestarting && g_bHudEnabled && g_bShowDhud)
	{
		g_bShownWarmupRestarting = true;
		set_dhudmessage(80, 255, 130, -1.0, 0.24, 0, 0.0, 2.0, 0.05, 0.3);
		show_dhudmessage(0, "WARMUP COMPLETE^nRestarting round...");
	}

	if (new_state == REZE_STATE_WARMUP)
	{
		g_iLastWarmupDhudSec = -1;
		g_bShownWarmupRestarting = false;
	}
}

public reze_fw_round_start(round_num)
{
	#pragma unused round_num
	g_flDefendTotal = 0.0;
	g_flLastInfectBanner = 0.0;
	g_iLastWarmupDhudSec = -1;
	g_bShownWarmupRestarting = false;
}

public reze_fw_countdown_tick(seconds_left)
{
	if (!g_bHudEnabled || !g_bShowDhud)
	{
		return;
	}

	if (g_iFreezeUntilSeconds > 0 && seconds_left > g_iFreezeUntilSeconds)
	{
		new iMoveIn = seconds_left - g_iFreezeUntilSeconds;
		set_dhudmessage(80, 210, 255, -1.0, 0.24, 0, 0.0, 1.0, 0.05, 0.15);
		show_dhudmessage(0, "GET READY — MOVE IN %ds^nINFECTION IN %ds", iMoveIn, seconds_left);
		return;
	}

	if (g_iFreezeUntilSeconds > 0 && seconds_left == g_iFreezeUntilSeconds)
	{
		set_dhudmessage(80, 255, 120, -1.0, 0.24, 0, 0.0, 1.05, 0.05, 0.15);
		show_dhudmessage(0, "GO! RUN!^nINFECTION IN %d...", seconds_left);
		return;
	}

	new r = 80, g = 220, b = 120;
	if (seconds_left <= 3)
	{
		r = 255; g = 60; b = 60;
	}
	else if (seconds_left <= 6)
	{
		r = 255; g = 200; b = 50;
	}

	set_dhudmessage(r, g, b, -1.0, 0.24, 0, 0.0, 1.0, 0.05, 0.15);
	show_dhudmessage(0, "INFECTION IN %d...", seconds_left);
}

public reze_fw_mode_start(mode_id)
{
	if (!g_bHudEnabled || !g_bShowDhud)
	{
		return;
	}

	new szMode[REZE_MAX_NAME_LEN];
	if (!reze_get_mode_name(mode_id, szMode, charsmax(szMode)))
	{
		copy(szMode, charsmax(szMode), "Zombie Escape");
	}

	set_dhudmessage(255, 80, 40, -1.0, 0.22, 0, 0.0, 3.5, 0.1, 0.5);
	show_dhudmessage(0, "[ %s ]^nZOMBIES HAVE BEEN RELEASED!", szMode);
}

public reze_fw_infect_post(victim, attacker, RezeInfectReason:reason)
{
	if (!g_bHudEnabled || !g_bShowDhud)
	{
		return;
	}

	new szVictim[MAX_NAME_LENGTH];
	get_user_name(victim, szVictim, charsmax(szVictim));

	if (reason == REZE_INFECT_FIRST_ZOMBIE)
	{
		new Float:flNow = get_gametime();
		if (flNow - g_flLastInfectBanner >= HUD_THROTTLE_INFECT)
		{
			g_flLastInfectBanner = flNow;
			set_dhudmessage(220, 40, 40, -1.0, 0.30, 0, 0.0, 2.5, 0.1, 0.4);
			show_dhudmessage(0, "%s IS THE FIRST ZOMBIE!", szVictim);
		}
		return;
	}

	if (reze_is_valid_player(attacker) && is_user_connected(attacker) && attacker != victim)
	{
		new szAttacker[MAX_NAME_LENGTH];
		get_user_name(attacker, szAttacker, charsmax(szAttacker));

		if (!is_user_bot(victim))
		{
			set_dhudmessage(230, 40, 40, -1.0, 0.32, 0, 0.0, 2.0, 0.05, 0.3);
			show_dhudmessage(victim, "INFECTED BY %s!", szAttacker);
		}
		if (!is_user_bot(attacker))
		{
			set_dhudmessage(80, 255, 80, -1.0, 0.32, 0, 0.0, 1.5, 0.05, 0.25);
			show_dhudmessage(attacker, "YOU INFECTED %s!", szVictim);
		}
	}
}

public reze_fw_defend_start(Float:duration, const label[], activator)
{
	#pragma unused activator
	g_flDefendTotal = (duration > 0.0) ? duration : 1.0;

	if (!g_bHudEnabled || !g_bShowDhud)
	{
		return;
	}

	set_dhudmessage(255, 210, 40, -1.0, 0.16, 0, 0.0, 2.5, 0.1, 0.4);
	show_dhudmessage(0, ">> %s (%ds) <<", label, floatround(duration, floatround_ceil));
}

public reze_fw_defend_end(const label[])
{
	g_flDefendTotal = 0.0;

	if (!g_bHudEnabled || !g_bShowDhud)
	{
		return;
	}

	set_dhudmessage(80, 255, 120, -1.0, 0.16, 0, 0.0, 2.5, 0.1, 0.4);
	show_dhudmessage(0, "%s COMPLETE — FALL BACK!", label);
}

public reze_fw_boss_spawn(ent, const name[], Float:max_hp)
{
	#pragma unused ent
	if (!g_bHudEnabled || !g_bShowDhud)
	{
		return;
	}

	set_dhudmessage(255, 50, 90, -1.0, 0.20, 0, 0.0, 3.5, 0.1, 0.5);
	show_dhudmessage(0, "BOSS APPEARED: %s (%.0f HP)", name, max_hp);
}

public reze_fw_boss_killed(ent, killer, const name[])
{
	#pragma unused ent
	if (!g_bHudEnabled || !g_bShowDhud)
	{
		return;
	}

	if (reze_is_valid_player(killer) && is_user_connected(killer))
	{
		new szKiller[MAX_NAME_LENGTH];
		get_user_name(killer, szKiller, charsmax(szKiller));
		set_dhudmessage(90, 255, 130, -1.0, 0.20, 0, 0.0, 3.5, 0.1, 0.5);
		show_dhudmessage(0, "BOSS DEFEATED: %s (slain by %s)", name, szKiller);
	}
	else
	{
		set_dhudmessage(90, 255, 130, -1.0, 0.20, 0, 0.0, 3.5, 0.1, 0.5);
		show_dhudmessage(0, "BOSS DEFEATED: %s!", name);
	}
}

public reze_fw_escape_triggered(activator)
{
	if (!g_bHudEnabled || !g_bShowDhud)
	{
		return REZE_CONTINUE;
	}

	if (reze_is_valid_player(activator) && is_user_connected(activator))
	{
		new szName[MAX_NAME_LENGTH];
		get_user_name(activator, szName, charsmax(szName));
		set_dhudmessage(60, 200, 255, -1.0, 0.24, 0, 0.0, 3.5, 0.1, 0.5);
		show_dhudmessage(0, "ESCAPE TRIGGERED BY %s!", szName);
	}
	else
	{
		set_dhudmessage(60, 200, 255, -1.0, 0.24, 0, 0.0, 3.5, 0.1, 0.5);
		show_dhudmessage(0, "HUMANS HAVE ESCAPED!");
	}

	return REZE_CONTINUE;
}

public reze_fw_round_end(RezeWinReason:reason, mode_id)
{
	#pragma unused mode_id
	g_flDefendTotal = 0.0;

	if (!g_bHudEnabled || !g_bShowDhud)
	{
		return;
	}

	switch (reason)
	{
		case REZE_WIN_HUMANS_ESCAPED:
		{
			set_dhudmessage(60, 210, 255, -1.0, 0.26, 0, 0.0, 4.5, 0.1, 0.6);
			show_dhudmessage(0, "HUMANS ESCAPED!");
		}
		case REZE_WIN_HUMANS_SURVIVED:
		{
			set_dhudmessage(80, 230, 160, -1.0, 0.26, 0, 0.0, 4.5, 0.1, 0.6);
			show_dhudmessage(0, "HUMANS SURVIVED THE HORDE!");
		}
		case REZE_WIN_HUMANS_ELIMINATED_ZM:
		{
			set_dhudmessage(80, 220, 255, -1.0, 0.26, 0, 0.0, 4.5, 0.1, 0.6);
			show_dhudmessage(0, "ALL ZOMBIES ELIMINATED!");
		}
		case REZE_WIN_ZOMBIES_INFECTED_ALL:
		{
			set_dhudmessage(255, 50, 50, -1.0, 0.26, 0, 0.0, 4.5, 0.1, 0.6);
			show_dhudmessage(0, "ZOMBIES TOOK OVER THE WORLD!");
		}
		default:
		{
			set_dhudmessage(200, 200, 200, -1.0, 0.26, 0, 0.0, 3.5, 0.1, 0.5);
			show_dhudmessage(0, "ROUND DRAW");
		}
	}
}

/**
 * Consolidated 2 Hz / 1 Hz HUD tick driven directly by reze_core's master 10 Hz clock.
 */
public reze_fw_tick_10hz(Float:gametime)
{
	#pragma unused gametime
	if (!g_bHudEnabled)
	{
		return;
	}

	RenderSpeedometers();

	g_iTick10HzCounter++;
	new iStride = (g_iRefreshHz >= 2) ? 5 : 10;
	if (g_iTick10HzCounter < iStride)
	{
		return;
	}
	g_iTick10HzCounter = 0;

	RenderAllHuds();
}

RenderSpeedometers()
{
	new players[MAX_PLAYERS], iCount;
	get_players_ex(players, iCount, GetPlayers_ExcludeBots | GetPlayers_ExcludeHLTV);
	if (iCount <= 0)
	{
		return;
	}

	new id, iTarget;
	new Float:vecVel[3];
	new iSpeed, sr, sg, sb;

	for (new i = 0; i < iCount; i++)
	{
		id = players[i];
		if (!g_bPlayerHudOn[id] || !g_bSpeedometer[id])
		{
			continue;
		}

		iTarget = id;
		if (!is_user_alive(id))
		{
			new iSpec = get_entvar(id, var_iuser2);
			if (reze_is_valid_player(iSpec) && is_user_alive(iSpec))
			{
				iTarget = iSpec;
			}
			else
			{
				continue;
			}
		}

		get_entvar(iTarget, var_velocity, vecVel);
		vecVel[2] = 0.0;
		iSpeed = floatround(vector_length(vecVel));

		if (iSpeed >= 420)
		{
			sr = 255; sg = 215; sb = 50;
		}
		else if (iSpeed >= 340)
		{
			sr = 80; sg = 255; sb = 110;
		}
		else if (iSpeed >= 260)
		{
			sr = 80; sg = 220; sb = 255;
		}
		else
		{
			sr = 230; sg = 230; sb = 230;
		}

		set_hudmessage(sr, sg, sb, -1.0, 0.78, 0, 0.0, 0.16, 0.0, 0.04);
		ShowSyncHudMsg(id, g_hSyncSpeed, "%d u/s", iSpeed);
	}
}

RenderAllHuds()
{
	new players[MAX_PLAYERS], iCount;
	get_players_ex(players, iCount, GetPlayers_ExcludeBots | GetPlayers_ExcludeHLTV);
	if (iCount <= 0)
	{
		return;
	}

	new Float:flHoldTime = (g_iRefreshHz >= 2) ? 0.65 : 1.15;

	// Fetch round-wide data ONCE per tick (O(1) per player!)
	new RezeGameState:iState = reze_get_game_state();
	new iHumans = reze_get_alive_humans();
	new iZombies = reze_get_alive_zombies();
	new iModeId = reze_get_current_mode();
	new szModeName[REZE_MAX_NAME_LEN];

	if (iState == REZE_STATE_WARMUP)
	{
		new iWarmupSec = floatround(reze_get_state_time_left(), floatround_ceil);
		if (iWarmupSec > 0)
		{
			formatex(szModeName, charsmax(szModeName), "Warmup (Restart in %ds)", iWarmupSec);
			if (g_bShowDhud && iWarmupSec != g_iLastWarmupDhudSec)
			{
				g_iLastWarmupDhudSec = iWarmupSec;
				new wr = (iWarmupSec <= 3) ? 80 : 255;
				new wg = (iWarmupSec <= 3) ? 255 : 200;
				new wb = (iWarmupSec <= 3) ? 130 : 50;
				set_dhudmessage(wr, wg, wb, -1.0, 0.24, 0, 0.0, 1.05, 0.05, 0.15);
				show_dhudmessage(0, "WARMUP — Game restarting in %d %s...", iWarmupSec, (iWarmupSec == 1) ? "second" : "seconds");
			}
		}
		else
		{
			copy(szModeName, charsmax(szModeName), "Warmup (Restarting...)");
			if (g_bShowDhud && g_iLastWarmupDhudSec > 0 && !g_bShownWarmupRestarting)
			{
				g_bShownWarmupRestarting = true;
				set_dhudmessage(80, 255, 130, -1.0, 0.24, 0, 0.0, 2.0, 0.05, 0.3);
				show_dhudmessage(0, "WARMUP COMPLETE^nRestarting round...");
			}
		}
	}
	else if (iModeId != REZE_INVALID_ID && reze_get_mode_name(iModeId, szModeName, charsmax(szModeName)))
	{
		// szModeName populated
	}
	else
	{
		GetGameStateLabel(iState, szModeName, charsmax(szModeName));
	}

	// Director globals (fetched once per tick)
	new iLeader = 0;
	new szLeaderName[MAX_NAME_LENGTH];
	new bool:bDefending = false;
	new Float:flDefendLeft = 0.0;
	new szDefendLabel[REZE_MAX_NAME_LEN];
	new szDefendMsg[160];

	new iBossEnt = 0;
	new Float:flBossHp = 0.0, Float:flBossMaxHp = 0.0;
	new szBossName[REZE_MAX_NAME_LEN];
	new szBossMsg[160];

	new iStage = 1;
	new szStageName[REZE_MAX_NAME_LEN];

	if (g_bHasDirector)
	{
		iLeader = reze_director_get_leader();
		if (reze_is_valid_player(iLeader) && is_user_connected(iLeader))
		{
			get_user_name(iLeader, szLeaderName, charsmax(szLeaderName));
		}
		else
		{
			iLeader = 0;
		}

		iStage = reze_director_get_stage();
		reze_director_get_stage_name(szStageName, charsmax(szStageName));

		if (g_bShowDefendBar && reze_director_is_defending())
		{
			flDefendLeft = reze_director_get_defend_left();
			if (flDefendLeft > 0.0)
			{
				bDefending = true;
				reze_director_get_defend_label(szDefendLabel, charsmax(szDefendLabel));
				if (!szDefendLabel[0])
				{
					copy(szDefendLabel, charsmax(szDefendLabel), "DEFEND");
				}
				if (g_flDefendTotal < flDefendLeft)
				{
					g_flDefendTotal = flDefendLeft;
				}

				new szBar[HUD_BAR_SEGMENTS + 1];
				new Float:flRatio = (g_flDefendTotal > 0.0) ? floatclamp(flDefendLeft / g_flDefendTotal, 0.0, 1.0) : 0.0;
				BuildProgressBar(szBar, charsmax(szBar), flRatio);
				formatex(szDefendMsg, charsmax(szDefendMsg), "[ %s: %ds ]^n[%s]", szDefendLabel, floatround(flDefendLeft, floatround_ceil), szBar);
			}
		}

		if (g_bShowBossBar)
		{
			iBossEnt = reze_director_get_active_boss(flBossHp, flBossMaxHp, szBossName, charsmax(szBossName));
			if (iBossEnt > 0 && flBossHp > 0.0 && flBossMaxHp > 0.0)
			{
				new szBossBar[HUD_BAR_SEGMENTS + 1];
				new Float:flBossRatio = floatclamp(flBossHp / flBossMaxHp, 0.0, 1.0);
				BuildProgressBar(szBossBar, charsmax(szBossBar), flBossRatio);
				formatex(
					szBossMsg, charsmax(szBossMsg),
					"[ BOSS: %s | %.0f / %.0f (%d%%) ]^n[%s]",
					szBossName[0] ? szBossName : "Boss",
					flBossHp, flBossMaxHp, floatround(flBossRatio * 100.0),
					szBossBar
				);
			}
			else
			{
				iBossEnt = 0;
			}
		}
	}

	new id, iTarget, bool:bSpectating;
	new szClass[REZE_MAX_NAME_LEN];
	new szRoleTag[24];
	new szTargetName[MAX_NAME_LENGTH];
	new szXpBar[HUD_XP_BAR_SEGMENTS + 1];
	new szHudText[320];
	new iHp, iArmor, iCredits, iLevel, iXp, iNextXp;
	new r, g, b;

	for (new i = 0; i < iCount; i++)
	{
		id = players[i];
		if (!g_bPlayerHudOn[id])
		{
			continue;
		}

		// Render shared Defend Timer bar
		if (bDefending)
		{
			if (flDefendLeft <= 5.0)
			{
				set_hudmessage(255, 80, 50, -1.0, 0.08, 0, 0.0, flHoldTime, 0.0, 0.05);
			}
			else
			{
				set_hudmessage(255, 220, 60, -1.0, 0.08, 0, 0.0, flHoldTime, 0.0, 0.05);
			}
			ShowSyncHudMsg(id, g_iSyncDefend, "%s", szDefendMsg);
		}

		// Render shared Boss HP bar
		if (iBossEnt > 0)
		{
			set_hudmessage(255, 60, 100, -1.0, bDefending ? 0.15 : 0.08, 0, 0.0, flHoldTime, 0.0, 0.05);
			ShowSyncHudMsg(id, g_iSyncBoss, "%s", szBossMsg);
		}

		// Determine HUD subject (self if alive, spectated player if dead)
		bSpectating = false;
		iTarget = id;

		if (!is_user_alive(id))
		{
			new iSpec = get_entvar(id, var_iuser2);
			if (reze_is_valid_player(iSpec) && is_user_alive(iSpec))
			{
				iTarget = iSpec;
				bSpectating = true;
			}
			else
			{
				// Free spectator summary (still displays player's own Level, XP & Ammo Points)
				iCredits = g_bHasEconomy ? reze_econ_get_credits(id) : 0;
				iLevel = g_bHasEconomy ? max(1, reze_econ_get_level(id)) : 1;
				iXp = g_bHasEconomy ? reze_econ_get_xp(id) : 0;
				iNextXp = g_bHasEconomy ? max(1, reze_econ_get_next_level_xp(id)) : 100;
				BuildSegmentedBar(szXpBar, charsmax(szXpBar), HUD_XP_BAR_SEGMENTS, floatclamp(float(iXp) / float(iNextXp), 0.0, 1.0));

				set_hudmessage(190, 210, 230, 0.02, 0.80, 0, 0.0, flHoldTime, 0.0, 0.05);
				ShowSyncHudMsg(
					id, g_iSyncStatus,
					"ReZE | %s^n%s: %d  |  Level %d  |  XP: %d/%d [%s]^nHumans: %d  |  Zombies: %d%s%s",
					szModeName,
					g_szCurrency, iCredits, iLevel, iXp, iNextXp, szXpBar,
					iHumans, iZombies,
					(iLeader > 0) ? "  |  Leader: " : "",
					(iLeader > 0) ? szLeaderName : ""
				);
				continue;
			}
		}

		ResolveClassName(iTarget, szClass, charsmax(szClass));
		ResolveRoleBadge(iTarget, szRoleTag, charsmax(szRoleTag));
		iHp = get_user_health(iTarget);
		iArmor = get_user_armor(iTarget);
		iCredits = g_bHasEconomy ? reze_econ_get_credits(iTarget) : 0;
		iLevel = g_bHasEconomy ? max(1, reze_econ_get_level(iTarget)) : 1;
		iXp = g_bHasEconomy ? reze_econ_get_xp(iTarget) : 0;
		iNextXp = g_bHasEconomy ? max(1, reze_econ_get_next_level_xp(iTarget)) : 100;
		BuildSegmentedBar(szXpBar, charsmax(szXpBar), HUD_XP_BAR_SEGMENTS, floatclamp(float(iXp) / float(iNextXp), 0.0, 1.0));

		if (reze_is_zombie(iTarget))
		{
			r = 255; g = 90; b = 70;
		}
		else if (iTarget == iLeader)
		{
			r = 255; g = 215; b = 60;
		}
		else
		{
			r = 90; g = 200; b = 255;
		}

		if (g_iPlayerHudStyle[id] == HUD_STYLE_COMPACT)
		{
			if (bSpectating)
			{
				get_user_name(iTarget, szTargetName, charsmax(szTargetName));
				formatex(
					szHudText, charsmax(szHudText),
					"[SPEC: %s%s] [%s] %s | HP:%d AP:%d | %s:%d | Lv.%d (%d/%d) | H:%d Z:%d",
					szTargetName, (iTarget == iLeader) ? " [LEADER]" : "",
					szRoleTag, szClass, iHp, iArmor, g_szCurrency, iCredits, iLevel, iXp, iNextXp, iHumans, iZombies
				);
			}
			else
			{
				formatex(
					szHudText, charsmax(szHudText),
					"%s[%s] %s | HP:%d AP:%d | %s:%d | Lv.%d (%d/%d) | H:%d Z:%d | %s",
					(iTarget == iLeader) ? "[LEADER] " : "",
					szRoleTag, szClass, iHp, iArmor, g_szCurrency, iCredits, iLevel, iXp, iNextXp, iHumans, iZombies, szModeName
				);
			}

			set_hudmessage(r, g, b, 0.02, 0.90, 0, 0.0, flHoldTime, 0.0, 0.05);
			ShowSyncHudMsg(id, g_iSyncStatus, "%s", szHudText);
		}
		else
		{
			new iLen = 0;
			if (bSpectating)
			{
				get_user_name(iTarget, szTargetName, charsmax(szTargetName));
				iLen += formatex(
					szHudText[iLen], charsmax(szHudText) - iLen,
					"Spectating: %s%s^n",
					szTargetName, (iTarget == iLeader) ? " [LEADER]" : ""
				);
			}
			else if (iTarget == iLeader)
			{
				iLen += formatex(szHudText[iLen], charsmax(szHudText) - iLen, "[ TEAM LEADER ]^n");
			}

			iLen += formatex(
				szHudText[iLen], charsmax(szHudText) - iLen,
				"[%s] %s  |  HP: %d  |  AP: %d^n%s: %d  |  Level %d  |  XP: %d/%d [%s]^nHumans: %d vs Zombies: %d  |  %s",
				szRoleTag, szClass, iHp, iArmor,
				g_szCurrency, iCredits, iLevel, iXp, iNextXp, szXpBar,
				iHumans, iZombies,
				szModeName
			);

			if (szStageName[0])
			{
				iLen += formatex(szHudText[iLen], charsmax(szHudText) - iLen, "  |  Stage %d: %s", iStage, szStageName);
			}
			else if (iStage > 1)
			{
				iLen += formatex(szHudText[iLen], charsmax(szHudText) - iLen, "  |  Stage %d", iStage);
			}

			if (iLeader > 0 && iTarget != iLeader)
			{
				formatex(szHudText[iLen], charsmax(szHudText) - iLen, "^nLeader: %s", szLeaderName);
			}

			set_hudmessage(r, g, b, 0.02, 0.78, 0, 0.0, flHoldTime, 0.0, 0.05);
			ShowSyncHudMsg(id, g_iSyncStatus, "%s", szHudText);
		}
	}
}

ResolveRoleBadge(id, output[], maxlen)
{
	switch (reze_get_player_role(id))
	{
		case REZE_ROLE_BOSS: copy(output, maxlen, "BOSS");
		case REZE_ROLE_FIRST_ZOMBIE: copy(output, maxlen, "FIRST ZM");
		case REZE_ROLE_ZOMBIE: copy(output, maxlen, "ZOMBIE");
		case REZE_ROLE_HERO: copy(output, maxlen, "HERO");
		case REZE_ROLE_HUMAN: copy(output, maxlen, "HUMAN");
		default: copy(output, maxlen, reze_is_zombie(id) ? "ZOMBIE" : "HUMAN");
	}
}

ResolveClassName(id, output[], maxlen)
{
	if (g_bHasClasses)
	{
		new iClassId = reze_class_get_player(id);
		if (iClassId != REZE_INVALID_ID && reze_class_get_name(iClassId, output, maxlen) && output[0])
		{
			return;
		}
	}

	switch (reze_get_player_role(id))
	{
		case REZE_ROLE_BOSS: copy(output, maxlen, "Boss Zombie");
		case REZE_ROLE_FIRST_ZOMBIE: copy(output, maxlen, "First Zombie");
		case REZE_ROLE_ZOMBIE: copy(output, maxlen, "Zombie");
		case REZE_ROLE_HERO: copy(output, maxlen, "Hero");
		case REZE_ROLE_HUMAN: copy(output, maxlen, "Human");
		default: copy(output, maxlen, reze_is_zombie(id) ? "Zombie" : "Human");
	}
}

GetGameStateLabel(RezeGameState:gameState, output[], maxlen)
{
	switch (gameState)
	{
		case REZE_STATE_WAITING: copy(output, maxlen, "Waiting for Players");
		case REZE_STATE_WARMUP: copy(output, maxlen, "Warmup");
		case REZE_STATE_COUNTDOWN: copy(output, maxlen, "Infection Countdown");
		case REZE_STATE_ACTIVE: copy(output, maxlen, "Escape Active");
		case REZE_STATE_ROUND_END: copy(output, maxlen, "Round End");
		default: copy(output, maxlen, "ReZE");
	}
}

BuildProgressBar(output[], maxlen, Float:ratio)
{
	BuildSegmentedBar(output, maxlen, HUD_BAR_SEGMENTS, ratio);
}

BuildSegmentedBar(output[], maxlen, segments, Float:ratio)
{
	new iTotal = min(segments, maxlen);
	new iFilled = clamp(floatround(ratio * float(iTotal)), 0, iTotal);
	for (new i = 0; i < iTotal; i++)
	{
		output[i] = (i < iFilled) ? '#' : '-';
	}
	output[iTotal] = EOS;
}

public Cmd_ToggleHud(id)
{
	if (!is_user_connected(id))
	{
		return PLUGIN_HANDLED;
	}

	g_bPlayerHudOn[id] = !g_bPlayerHudOn[id];
	if (!g_bPlayerHudOn[id])
	{
		ClearSyncHud(id, g_iSyncStatus);
		ClearSyncHud(id, g_iSyncDefend);
		ClearSyncHud(id, g_iSyncBoss);
		ClearSyncHud(id, g_hSyncSpeed);
	}

	client_print_color(
		id, print_team_default,
		"^4[ReZE]^1 HUD is now ^3%s^1. Type ^4/hudmode^1 to switch Full/Compact.",
		g_bPlayerHudOn[id] ? "ON" : "OFF"
	);
	return PLUGIN_HANDLED;
}

public Cmd_ToggleSpeedometer(id)
{
	if (!is_user_connected(id))
	{
		return PLUGIN_HANDLED;
	}

	g_bSpeedometer[id] = !g_bSpeedometer[id];
	if (!g_bSpeedometer[id])
	{
		ClearSyncHud(id, g_hSyncSpeed);
	}

	client_print_color(
		id, print_team_default,
		"^4[ReZE]^1 Bhop Speedometer is now ^3%s^1.",
		g_bSpeedometer[id] ? "ON" : "OFF"
	);
	return PLUGIN_HANDLED;
}

public Cmd_ToggleHudMode(id)
{
	if (!is_user_connected(id))
	{
		return PLUGIN_HANDLED;
	}

	g_iPlayerHudStyle[id] = (g_iPlayerHudStyle[id] == HUD_STYLE_FULL) ? HUD_STYLE_COMPACT : HUD_STYLE_FULL;
	if (!g_bPlayerHudOn[id])
	{
		g_bPlayerHudOn[id] = true;
	}

	client_print_color(
		id, print_team_default,
		"^4[ReZE]^1 HUD style set to ^3%s^1.",
		(g_iPlayerHudStyle[id] == HUD_STYLE_COMPACT) ? "Compact" : "Full"
	);
	return PLUGIN_HANDLED;
}

public Cmd_HudMenu(id)
{
	if (!is_user_connected(id))
	{
		return PLUGIN_HANDLED;
	}

	new hMenu = menu_create("\yReZE HUD Preferences", "Menu_HudHandler");
	new szItem[64];

	formatex(szItem, charsmax(szItem), "Status HUD: %s", g_bPlayerHudOn[id] ? "\yEnabled" : "\rDisabled");
	menu_additem(hMenu, szItem, "toggle");

	formatex(szItem, charsmax(szItem), "Layout Mode: \y%s", (g_iPlayerHudStyle[id] == HUD_STYLE_COMPACT) ? "Compact" : "Full");
	menu_additem(hMenu, szItem, "style");

	formatex(szItem, charsmax(szItem), "Bhop Speedometer: %s", g_bSpeedometer[id] ? "\yEnabled" : "\rDisabled");
	menu_additem(hMenu, szItem, "speed");

	menu_display(id, hMenu);
	return PLUGIN_HANDLED;
}

public Menu_HudHandler(id, hMenu, item)
{
	if (item == MENU_EXIT || !is_user_connected(id))
	{
		menu_destroy(hMenu);
		return PLUGIN_HANDLED;
	}

	new szInfo[16], iAccess, iCallback;
	menu_item_getinfo(hMenu, item, iAccess, szInfo, charsmax(szInfo), _, _, iCallback);
	menu_destroy(hMenu);

	if (equal(szInfo, "toggle"))
	{
		Cmd_ToggleHud(id);
	}
	else if (equal(szInfo, "style"))
	{
		Cmd_ToggleHudMode(id);
	}
	else if (equal(szInfo, "speed"))
	{
		Cmd_ToggleSpeedometer(id);
	}

	Cmd_HudMenu(id);
	return PLUGIN_HANDLED;
}

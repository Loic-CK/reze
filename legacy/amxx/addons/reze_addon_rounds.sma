#include <amxmodx>
#include <amxmisc>
#include <reapi>
#include <vector>
#include <reze>

#pragma semicolon 1

#define PLUGIN_NAME     "ReZE Addon: Round Modes"
#define PLUGIN_AUTHOR   "ReZE Team"

#define MOD_KEY_NEMESIS     "mode_nemesis"
#define MOD_KEY_LOWGRAV     "mode_lowgrav"

// Registered Mode IDs
new g_iModeClassic = REZE_INVALID_ID;
new g_iModeMulti = REZE_INVALID_ID;
new g_iModeNemesis = REZE_INVALID_ID;
new g_iModeLowGrav = REZE_INVALID_ID;

// Cached mode config
new bool:g_bSpecialModesEnabled = false;
new Float:g_flClassicRatio = 0.15;
new g_iClassicMin = 1;
new g_iClassicMax = 5;

new Float:g_flMultiRatio = 0.32;
new g_iMultiMin = 2;
new g_iMultiMax = 10;

new Float:g_flNemesisBaseHp = 3500.0;
new Float:g_flNemesisHpPerHuman = 650.0;
new Float:g_flNemesisSpeedMul = 1.22;
new Float:g_flNemesisGravityMul = 0.82;
new Float:g_flNemesisKbMul = 0.55;

new Float:g_flLowGravScale = 0.55;
new Float:g_flLowGravSpeedMul = 1.08;

// Runtime state
new g_iActiveMode = REZE_INVALID_ID;
new g_iNemesisId = 0;
new g_iLastFirstRound[MAX_PLAYERS + 1];

new bool:g_bHasConfig;
new bool:g_bHasClasses;
new bool:g_bHasDirector;

public plugin_init()
{
	register_plugin(PLUGIN_NAME, REZE_VERSION_STR, PLUGIN_AUTHOR);

	// Register Classic Escape active by default; special modes start with weight 0
	// until enabled via "modes.special_enabled": true in core.json.
	g_iModeClassic = reze_register_mode("classic", "Classic Escape", 2, 100, true, true);
	g_iModeMulti = reze_register_mode("multi", "Multi-Infection", 4, 0, true, true);
	g_iModeNemesis = reze_register_mode("nemesis", "Nemesis Chase", 3, 0, false, true);
	g_iModeLowGrav = reze_register_mode("lowgrav", "Low-Gravity Escape", 2, 0, true, true);

	RegisterHookChain(RG_CBasePlayer_TakeDamage, "HC_PlayerTakeDamage_Pre", .post = false);
	RegisterHookChain(RG_CBasePlayer_Killed, "HC_PlayerKilled_Post", .post = true);
}

public plugin_cfg()
{
	RefreshModules();
	LoadConfig();
}

public client_disconnected(id)
{
	g_iLastFirstRound[id] = 0;
	if (id == g_iNemesisId)
	{
		ClearNemesis(id);
	}
}

RefreshModules()
{
	g_bHasConfig = reze_has_module(REZE_LIB_CONFIG);
	g_bHasClasses = reze_has_module(REZE_LIB_CLASSES);
	g_bHasDirector = reze_has_module(REZE_LIB_DIRECTOR);
}

LoadConfig()
{
	if (!g_bHasConfig)
	{
		g_bSpecialModesEnabled = false;
		SyncSpecialModeWeights();
		return;
	}

	g_bSpecialModesEnabled = reze_cfg_get_bool("modes.special_enabled", false);
	SyncSpecialModeWeights();

	g_flClassicRatio = reze_cfg_get_float("modes.classic.first_zombie_ratio", 0.15);
	g_iClassicMin = max(1, reze_cfg_get_int("modes.classic.min_first", 1));
	g_iClassicMax = max(g_iClassicMin, reze_cfg_get_int("modes.classic.max_first", 5));

	g_flMultiRatio = reze_cfg_get_float("modes.multi.first_zombie_ratio", 0.32);
	g_iMultiMin = max(2, reze_cfg_get_int("modes.multi.min_first", 2));
	g_iMultiMax = max(g_iMultiMin, reze_cfg_get_int("modes.multi.max_first", 10));

	g_flNemesisBaseHp = reze_cfg_get_float("modes.nemesis.base_hp", 3500.0);
	g_flNemesisHpPerHuman = reze_cfg_get_float("modes.nemesis.hp_per_human", 650.0);
	g_flNemesisSpeedMul = reze_cfg_get_float("modes.nemesis.speed_mul", 1.22);
	g_flNemesisGravityMul = reze_cfg_get_float("modes.nemesis.gravity_mul", 0.82);
	g_flNemesisKbMul = reze_cfg_get_float("modes.nemesis.kb_mul", 0.55);

	g_flLowGravScale = reze_cfg_get_float("modes.lowgrav.gravity_scale", 0.55);
	g_flLowGravSpeedMul = reze_cfg_get_float("modes.lowgrav.speed_mul", 1.08);
}

SyncSpecialModeWeights()
{
	// Re-registering by key updates weights in-place inside reze_core.
	// Weight 0 disables automatic/random selection while preserving manual admin testing & hot-reload toggling.
	g_iModeMulti = reze_register_mode("multi", "Multi-Infection", 4, g_bSpecialModesEnabled ? 35 : 0, true, true);
	g_iModeNemesis = reze_register_mode("nemesis", "Nemesis Chase", 3, g_bSpecialModesEnabled ? 20 : 0, false, true);
	g_iModeLowGrav = reze_register_mode("lowgrav", "Low-Gravity Escape", 2, g_bSpecialModesEnabled ? 25 : 0, true, true);
}

public reze_fw_config_reloaded(revision)
{
	#pragma unused revision
	RefreshModules();
	LoadConfig();
}

public reze_fw_round_start(round_num)
{
	#pragma unused round_num
	CleanupRoundEffects();
}

public reze_fw_round_end(RezeWinReason:reason, mode_id)
{
	#pragma unused reason, mode_id
	CleanupRoundEffects();
}

CleanupRoundEffects()
{
	if (g_iNemesisId > 0)
	{
		ClearNemesis(g_iNemesisId);
	}

	if (g_bHasClasses && g_iActiveMode == g_iModeLowGrav)
	{
		for (new i = 1; i <= MaxClients; i++)
		{
			if (is_user_connected(i))
			{
				reze_stat_clear_source(i, MOD_KEY_LOWGRAV);
			}
		}
	}

	g_iActiveMode = REZE_INVALID_ID;
}

public reze_fw_mode_start(mode_id)
{
	g_iActiveMode = mode_id;

	if (mode_id == g_iModeClassic)
	{
		StartClassicMode();
	}
	else if (mode_id == g_iModeMulti)
	{
		StartMultiInfectionMode();
	}
	else if (mode_id == g_iModeNemesis)
	{
		StartNemesisMode();
	}
	else if (mode_id == g_iModeLowGrav)
	{
		StartLowGravityMode();
	}
}

public reze_fw_player_spawn_post(id, RezeTeam:team)
{
	#pragma unused team
	if (g_iActiveMode == g_iModeLowGrav && g_bHasClasses && is_user_alive(id))
	{
		ApplyLowGravModifiers(id);
	}
}

public reze_fw_infect_post(victim, attacker, RezeInfectReason:reason)
{
	#pragma unused attacker, reason
	if (g_iActiveMode == g_iModeLowGrav && g_bHasClasses && is_user_alive(victim))
	{
		ApplyLowGravModifiers(victim);
	}
}

/**
 * Nemesis Chase: intercept claw infection so Nemesis kills humans outright on hit.
 */
public reze_fw_infect_pre(victim, attacker, RezeInfectReason:reason)
{
	#pragma unused victim
	if (g_iActiveMode == g_iModeNemesis && g_iNemesisId > 0 && attacker == g_iNemesisId && reason == REZE_INFECT_CLAW)
	{
		return REZE_SUPERCEDE;
	}
	return REZE_CONTINUE;
}

/**
 * Nemesis Chase: amplify Nemesis melee hits to instant lethal damage (kill-on-hit).
 */
public HC_PlayerTakeDamage_Pre(const victim, pevInflictor, pevAttacker, Float:flDamage, bitsDamageType)
{
	#pragma unused pevInflictor, flDamage, bitsDamageType
	if (g_iActiveMode != g_iModeNemesis || g_iNemesisId <= 0)
	{
		return HC_CONTINUE;
	}

	if (pevAttacker != g_iNemesisId || victim == g_iNemesisId)
	{
		return HC_CONTINUE;
	}

	if (!reze_is_valid_player(victim) || !reze_is_human(victim))
	{
		return HC_CONTINUE;
	}

	// Massive lethal strike (bypasses infection since reze_fw_infect_pre supercedes it)
	SetHookChainArg(4, ATYPE_FLOAT, 9999.0);
	return HC_CONTINUE;
}

public HC_PlayerKilled_Post(const victim, pevAttacker, iGib)
{
	#pragma unused pevAttacker, iGib
	if (victim == g_iNemesisId)
	{
		ClearNemesis(victim);
	}
}

// ============================================================================
// Mode 1: Classic Escape
// ============================================================================

StartClassicMode()
{
	new players[MAX_PLAYERS], iCount;
	CollectAliveHumans(players, iCount);
	if (iCount <= 0)
	{
		return;
	}

	new iWant = clamp(floatround(float(iCount) * g_flClassicRatio, floatround_round), g_iClassicMin, g_iClassicMax);
	if (iWant >= iCount)
	{
		iWant = max(1, iCount - 1);
	}

	new iRound = reze_get_round_number();
	new chosen[MAX_PLAYERS], iPicked = SelectFreshCandidates(players, iCount, iWant, iRound, chosen);

	for (new i = 0; i < iPicked; i++)
	{
		new p = chosen[i];
		g_iLastFirstRound[p] = iRound;
		reze_infect_player(p, 0, REZE_INFECT_FIRST_ZOMBIE, false);
	}

	client_print_color(0, print_team_red, "^4[ReZE]^1 Mode: ^3Classic Escape^1 — ^4%d^1 First Zombie(s) unleashed!", iPicked);
}

// ============================================================================
// Mode 2: Multi-Infection (spread spawns maximizing pairwise distance)
// ============================================================================

StartMultiInfectionMode()
{
	new players[MAX_PLAYERS], iCount;
	CollectAliveHumans(players, iCount);
	if (iCount <= 0)
	{
		return;
	}

	new iWant = clamp(floatround(float(iCount) * g_flMultiRatio, floatround_ceil), g_iMultiMin, g_iMultiMax);
	if (iWant >= iCount)
	{
		iWant = max(1, iCount - 1);
	}

	new Float:vecOrigins[MAX_PLAYERS][3];
	for (new i = 0; i < iCount; i++)
	{
		get_entvar(players[i], var_origin, vecOrigins[i]);
	}

	new bool:bUsed[MAX_PLAYERS];
	new chosenIdx[MAX_PLAYERS];
	new iPicked = 0;
	new iRound = reze_get_round_number();

	// Pick first zombie preferring someone who was not a first zombie last round
	new iFirstIdx = random(iCount);
	for (new tries = 0; tries < iCount; tries++)
	{
		new iTry = (iFirstIdx + tries) % iCount;
		if (g_iLastFirstRound[players[iTry]] < iRound - 1)
		{
			iFirstIdx = iTry;
			break;
		}
	}

	bUsed[iFirstIdx] = true;
	chosenIdx[iPicked++] = iFirstIdx;

	// Farthest-point sampling to spread zombies across the map
	while (iPicked < iWant)
	{
		new iBestIdx = -1;
		new Float:flBestMinDist = -1.0;

		for (new i = 0; i < iCount; i++)
		{
			if (bUsed[i])
			{
				continue;
			}

			new Float:flMinDist = 999999.0;
			for (new j = 0; j < iPicked; j++)
			{
				new Float:flDist = get_distance_f(vecOrigins[i], vecOrigins[chosenIdx[j]]);
				if (flDist < flMinDist)
				{
					flMinDist = flDist;
				}
			}

			if (flMinDist > flBestMinDist)
			{
				flBestMinDist = flMinDist;
				iBestIdx = i;
			}
		}

		if (iBestIdx == -1)
		{
			break;
		}

		bUsed[iBestIdx] = true;
		chosenIdx[iPicked++] = iBestIdx;
	}

	for (new i = 0; i < iPicked; i++)
	{
		new p = players[chosenIdx[i]];
		g_iLastFirstRound[p] = iRound;
		reze_infect_player(p, 0, REZE_INFECT_FIRST_ZOMBIE, false);
	}

	client_print_color(0, print_team_red, "^4[ReZE]^1 Mode: ^3Multi-Infection^1 — ^4%d^1 zombies erupted across the map!", iPicked);
}

// ============================================================================
// Mode 3: Nemesis Chase (1 Boss Zombie with stat modifiers + kill-on-hit)
// ============================================================================

StartNemesisMode()
{
	new players[MAX_PLAYERS], iCount;
	CollectAliveHumans(players, iCount);
	if (iCount <= 0)
	{
		return;
	}

	new iRound = reze_get_round_number();
	new chosen[1];
	if (SelectFreshCandidates(players, iCount, 1, iRound, chosen) <= 0)
	{
		return;
	}

	new iNem = chosen[0];
	g_iLastFirstRound[iNem] = iRound;

	if (!reze_infect_player(iNem, 0, REZE_INFECT_FIRST_ZOMBIE, true))
	{
		return;
	}

	g_iNemesisId = iNem;
	reze_set_player_role(iNem, REZE_ROLE_BOSS);

	new iAliveHumans = max(1, reze_get_alive_humans());
	new Float:flTargetHp = g_flNemesisBaseHp + float(iAliveHumans) * g_flNemesisHpPerHuman;

	if (g_bHasClasses)
	{
		reze_stat_add_modifier(iNem, REZE_STAT_MAX_HEALTH, MOD_KEY_NEMESIS, REZE_MOD_OVERRIDE, flTargetHp, 0.0, 100);
		reze_stat_add_modifier(iNem, REZE_STAT_SPEED, MOD_KEY_NEMESIS, REZE_MOD_MUL, g_flNemesisSpeedMul, 0.0, 50);
		reze_stat_add_modifier(iNem, REZE_STAT_GRAVITY, MOD_KEY_NEMESIS, REZE_MOD_MUL, g_flNemesisGravityMul, 0.0, 50);
		reze_stat_add_modifier(iNem, REZE_STAT_KNOCKBACK_TAKEN, MOD_KEY_NEMESIS, REZE_MOD_MUL, g_flNemesisKbMul, 0.0, 50);
	}

	set_entvar(iNem, var_max_health, flTargetHp);
	set_entvar(iNem, var_health, flTargetHp);

	// Red boss aura glow
	set_entvar(iNem, var_renderfx, kRenderFxGlowShell);
	set_entvar(iNem, var_rendermode, kRenderNormal);
	set_entvar(iNem, var_rendercolor, Float:{255.0, 25.0, 25.0});
	set_entvar(iNem, var_renderamt, 28.0);

	new szName[MAX_NAME_LENGTH];
	get_user_name(iNem, szName, charsmax(szName));

	if (g_bHasDirector)
	{
		new szBossTitle[REZE_MAX_NAME_LEN];
		formatex(szBossTitle, charsmax(szBossTitle), "Nemesis (%s)", szName);
		reze_director_register_boss(iNem, szBossTitle, g_flNemesisBaseHp, g_flNemesisHpPerHuman);
	}

	client_print_color(
		0, print_team_red,
		"^4[ReZE]^1 Mode: ^3Nemesis Chase^1 — ^3%s^1 is the ^4NEMESIS^1 (%.0f HP, instant kill-on-hit)!",
		szName, flTargetHp
	);
}

ClearNemesis(id)
{
	if (g_bHasDirector)
	{
		reze_director_clear_boss(id);
	}

	if (reze_is_valid_player(id) && is_user_connected(id))
	{
		if (g_bHasClasses)
		{
			reze_stat_clear_source(id, MOD_KEY_NEMESIS);
		}
		set_entvar(id, var_renderfx, kRenderFxNone);
		set_entvar(id, var_rendermode, kRenderNormal);
		set_entvar(id, var_renderamt, 0.0);
	}

	g_iNemesisId = 0;
}

// ============================================================================
// Mode 4: Low-Gravity Escape (global composable stat modifiers)
// ============================================================================

StartLowGravityMode()
{
	new players[MAX_PLAYERS], iCount;
	CollectAliveHumans(players, iCount);
	if (iCount <= 0)
	{
		return;
	}

	// Apply low gravity + speed boost to all alive humans first
	if (g_bHasClasses)
	{
		for (new i = 0; i < iCount; i++)
		{
			ApplyLowGravModifiers(players[i]);
		}
	}

	// Standard scaled first zombies (who also receive low-grav via reze_fw_infect_post)
	new iWant = clamp(floatround(float(iCount) * g_flClassicRatio, floatround_round), g_iClassicMin, g_iClassicMax);
	if (iWant >= iCount)
	{
		iWant = max(1, iCount - 1);
	}

	new iRound = reze_get_round_number();
	new chosen[MAX_PLAYERS], iPicked = SelectFreshCandidates(players, iCount, iWant, iRound, chosen);
	for (new i = 0; i < iPicked; i++)
	{
		new p = chosen[i];
		g_iLastFirstRound[p] = iRound;
		reze_infect_player(p, 0, REZE_INFECT_FIRST_ZOMBIE, false);
	}

	client_print_color(
		0, print_team_blue,
		"^4[ReZE]^1 Mode: ^3Low-Gravity Escape^1 — Gravity set to ^4%.0f%%^1 with ^4%d^1 First Zombie(s)!",
		g_flLowGravScale * 100.0, iPicked
	);
}

ApplyLowGravModifiers(id)
{
	reze_stat_add_modifier(id, REZE_STAT_GRAVITY, MOD_KEY_LOWGRAV, REZE_MOD_MUL, g_flLowGravScale, 0.0, 20);
	reze_stat_add_modifier(id, REZE_STAT_SPEED, MOD_KEY_LOWGRAV, REZE_MOD_MUL, g_flLowGravSpeedMul, 0.0, 20);
}

// ============================================================================
// Helpers
// ============================================================================

CollectAliveHumans(outPlayers[MAX_PLAYERS], &outCount)
{
	new allPlayers[MAX_PLAYERS], iAll;
	get_players_ex(allPlayers, iAll, GetPlayers_ExcludeDead | GetPlayers_ExcludeHLTV);
	outCount = 0;

	for (new i = 0; i < iAll; i++)
	{
		new p = allPlayers[i];
		if (reze_is_human(p))
		{
			outPlayers[outCount++] = p;
		}
	}
}

/**
 * Selects `want` players randomly while strongly preferring players who were NOT
 * chosen as First Zombie in the previous round.
 */
SelectFreshCandidates(const pool[MAX_PLAYERS], poolCount, want, currentRound, chosen[])
{
	new fresh[MAX_PLAYERS], iFresh = 0;
	new repeat[MAX_PLAYERS], iRepeat = 0;

	for (new i = 0; i < poolCount; i++)
	{
		new p = pool[i];
		if (g_iLastFirstRound[p] > 0 && g_iLastFirstRound[p] >= currentRound - 1)
		{
			repeat[iRepeat++] = p;
		}
		else
		{
			fresh[iFresh++] = p;
		}
	}

	ShuffleArray(fresh, iFresh);
	ShuffleArray(repeat, iRepeat);

	new iPicked = 0;
	for (new i = 0; i < iFresh && iPicked < want; i++)
	{
		chosen[iPicked++] = fresh[i];
	}
	for (new i = 0; i < iRepeat && iPicked < want; i++)
	{
		chosen[iPicked++] = repeat[i];
	}

	return iPicked;
}

ShuffleArray(arr[], count)
{
	for (new i = count - 1; i > 0; i--)
	{
		new j = random(i + 1);
		new tmp = arr[i];
		arr[i] = arr[j];
		arr[j] = tmp;
	}
}

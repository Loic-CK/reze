#include <amxmodx>
#include <amxmisc>
#include <reapi>
#include <vector>
#include <reze>

#pragma semicolon 1

#define PLUGIN_NAME     "ReZE Addon: Custom Grenades"
#define PLUGIN_AUTHOR   "ReZE Team"

#define MOD_KEY_NAPALM_SLOW "napalm_burn"
#define MOD_KEY_FROST       "frost_nade"
#define FLARE_CLASSNAME     "reze_flare_light"

// Stock CS 1.6 / HL1 assets ONLY (guaranteed present on stock servers)
static const SPR_SHOCKWAVE[]    = "sprites/shockwave.spr";
static const SPR_EXPLOSION[]    = "sprites/xfireball3.spr";
static const SPR_FIRE[]         = "sprites/fire.spr";

static const SND_NAPALM[]       = "ambience/flameburst1.wav";
static const SND_FROST[]        = "debris/bustglass1.wav";
static const SND_INFECT[]       = "debris/beamstart5.wav";
static const SND_FLARE[]        = "buttons/blip1.wav";

// Precached sprite indices
new g_sprShockwave;
new g_sprExplosion;
new g_sprFire;
new g_msgScreenFade;

// Registered grenade & shop IDs
new g_iGrenadeNapalm = REZE_INVALID_ID;
new g_iGrenadeFrost = REZE_INVALID_ID;
new g_iGrenadeFlare = REZE_INVALID_ID;
new g_iGrenadeInfect = REZE_INVALID_ID;
new g_iGrenadeJumpBomb = REZE_INVALID_ID;

new g_iShopInfectBomb = REZE_INVALID_ID;
new g_iShopJumpBomb = REZE_INVALID_ID;
new g_iShopNapalmPack = REZE_INVALID_ID;
new g_iShopFrostPack = REZE_INVALID_ID;

// Cached config values
new bool:g_bGiveOnSpawn = false;
new bool:g_bZombieFreeJumpBomb = true;
new Float:g_flNapalmRadius = 240.0;
new Float:g_flNapalmDuration = 5.0;
new Float:g_flNapalmDps = 20.0;
new Float:g_flNapalmSlowMul = 0.80;

new Float:g_flFrostRadius = 240.0;
new Float:g_flFrostDuration = 3.0;
new Float:g_flFrostSpeed = 0.0;

new Float:g_flFlareDuration = 30.0;
new g_iFlareRadius = 42;

new Float:g_flInfectRadius = 220.0;

new Float:g_flJumpBombRadius = 240.0;
new Float:g_flJumpBombUpVel = 410.0;
new Float:g_flJumpBombPushVel = 480.0;

// Burn DoT state per player (processed cleanly in 1 Hz tick)
new g_iBurnTicksLeft[MAX_PLAYERS + 1];
new g_iBurnAttacker[MAX_PLAYERS + 1];
new bool:g_bPlayerFrozen[MAX_PLAYERS + 1];

new bool:g_bHasConfig;
new bool:g_bHasClasses;
new bool:g_bHasCombat;
new bool:g_bHasShop;

public plugin_precache()
{
	g_sprShockwave = precache_model(SPR_SHOCKWAVE);
	g_sprExplosion = precache_model(SPR_EXPLOSION);
	g_sprFire = precache_model(SPR_FIRE);

	precache_sound(SND_NAPALM);
	precache_sound(SND_FROST);
	precache_sound(SND_INFECT);
	precache_sound(SND_FLARE);
}

public plugin_init()
{
	register_plugin(PLUGIN_NAME, REZE_VERSION_STR, PLUGIN_AUTHOR);

	g_msgScreenFade = get_user_msgid("ScreenFade");

	register_clcmd("say /jb", "Cmd_BuyJumpBomb");
	register_clcmd("say !jb", "Cmd_BuyJumpBomb");
	register_clcmd("say_team /jb", "Cmd_BuyJumpBomb");
	register_clcmd("say /jumpbomb", "Cmd_BuyJumpBomb");
	register_clcmd("say !jumpbomb", "Cmd_BuyJumpBomb");

	RegisterHookChain(RG_CBasePlayer_Killed, "HC_PlayerKilled_Post", .post = true);
}

public plugin_cfg()
{
	RefreshModules();
	LoadConfig();
	RegisterCustomGrenades();
	RegisterShopItems();
}

public client_disconnected(id)
{
	ClearPlayerStatus(id, false);
}

RefreshModules()
{
	g_bHasConfig = reze_has_module(REZE_LIB_CONFIG);
	g_bHasClasses = reze_has_module(REZE_LIB_CLASSES);
	g_bHasCombat = reze_has_module(REZE_LIB_COMBAT);
	g_bHasShop = reze_has_module(REZE_LIB_SHOP);
}

LoadConfig()
{
	if (!g_bHasConfig)
	{
		return;
	}

	g_bGiveOnSpawn = reze_cfg_get_bool("grenades.give_on_spawn", false);
	g_bZombieFreeJumpBomb = reze_cfg_get_bool("grenades.zombie_free_jumpbomb", true);

	g_flNapalmRadius = reze_cfg_get_float("grenades.napalm.radius", 240.0);
	g_flNapalmDuration = reze_cfg_get_float("grenades.napalm.duration", 5.0);
	g_flNapalmDps = reze_cfg_get_float("grenades.napalm.dps", 20.0);
	g_flNapalmSlowMul = reze_cfg_get_float("grenades.napalm.slow_mul", 0.80);

	g_flFrostRadius = reze_cfg_get_float("grenades.frost.radius", 240.0);
	g_flFrostDuration = reze_cfg_get_float("grenades.frost.duration", 3.0);
	g_flFrostSpeed = reze_cfg_get_float("grenades.frost.speed", 0.0);

	g_flFlareDuration = reze_cfg_get_float("grenades.flare.duration", 30.0);
	g_iFlareRadius = clamp(reze_cfg_get_int("grenades.flare.radius", 42), 10, 80);

	g_flInfectRadius = reze_cfg_get_float("grenades.infect_bomb.radius", 220.0);

	g_flJumpBombRadius = reze_cfg_get_float("grenades.jumpbomb.radius", 240.0);
	g_flJumpBombUpVel = reze_cfg_get_float("grenades.jumpbomb.up_vel", 410.0);
	g_flJumpBombPushVel = reze_cfg_get_float("grenades.jumpbomb.push_vel", 480.0);
}

RegisterCustomGrenades()
{
	if (!g_bHasCombat)
	{
		return;
	}

	if (g_iGrenadeNapalm == REZE_INVALID_ID)
	{
		g_iGrenadeNapalm = reze_grenade_register("napalm", "Napalm Grenade", REZE_GRENADE_HE, {255, 90, 0}, {255, 80, 0}, -1.0, false);
	}
	if (g_iGrenadeFrost == REZE_INVALID_ID)
	{
		g_iGrenadeFrost = reze_grenade_register("frost", "Frost Grenade", REZE_GRENADE_FLASH, {60, 180, 255}, {60, 180, 255}, -1.0, false);
	}
	if (g_iGrenadeFlare == REZE_INVALID_ID)
	{
		g_iGrenadeFlare = reze_grenade_register("flare", "Flare Light", REZE_GRENADE_SMOKE, {200, 255, 255}, {200, 255, 255}, 1.5, true);
	}
	if (g_iGrenadeInfect == REZE_INVALID_ID)
	{
		g_iGrenadeInfect = reze_grenade_register("infect_bomb", "Infection Bomb", REZE_GRENADE_HE, {40, 255, 40}, {40, 255, 40}, -1.0, false);
	}
	if (g_iGrenadeJumpBomb == REZE_INVALID_ID)
	{
		g_iGrenadeJumpBomb = reze_grenade_register("jumpbomb", "Jump Bomb", REZE_GRENADE_SMOKE, {40, 255, 190}, {40, 255, 190}, 1.5, true);
	}
}

RegisterShopItems()
{
	if (!g_bHasShop || !g_bHasCombat)
	{
		return;
	}

	if (g_iShopJumpBomb == REZE_INVALID_ID && g_iGrenadeJumpBomb != REZE_INVALID_ID)
	{
		g_iShopJumpBomb = reze_shop_register_item(
			"jump_bomb", "Jump Bomb", "Impact impulse grenade that launches zombies!",
			10, RezeShopTeamMask:(REZE_SHOP_TEAM_ANY_ZOMBIE), REZE_SHOP_WEAPON, 8.0, 3
		);
	}
	if (g_iShopInfectBomb == REZE_INVALID_ID && g_iGrenadeInfect != REZE_INVALID_ID)
	{
		g_iShopInfectBomb = reze_shop_register_item(
			"infect_bomb", "Infection Bomb", "Infects all humans in blast radius",
			30, RezeShopTeamMask:(REZE_SHOP_TEAM_ANY_ZOMBIE), REZE_SHOP_WEAPON, 25.0, 1, 0, 3
		);
	}
	if (g_iShopNapalmPack == REZE_INVALID_ID && g_iGrenadeNapalm != REZE_INVALID_ID)
	{
		g_iShopNapalmPack = reze_shop_register_item(
			"napalm_grenade", "Napalm Grenade", "Ignites & slows zombies on detonation",
			10, REZE_SHOP_TEAM_HUMAN, REZE_SHOP_WEAPON, 10.0, 3
		);
	}
	if (g_iShopFrostPack == REZE_INVALID_ID && g_iGrenadeFrost != REZE_INVALID_ID)
	{
		g_iShopFrostPack = reze_shop_register_item(
			"frost_grenade", "Frost Grenade", "Freezes zombies in an icy blast",
			12, REZE_SHOP_TEAM_HUMAN, REZE_SHOP_WEAPON, 10.0, 3
		);
	}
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
	for (new i = 1; i <= MaxClients; i++)
	{
		ClearPlayerStatus(i, bool:is_user_connected(i));
	}
	RemoveAllFlares();
}

public reze_fw_player_spawn_post(id, RezeTeam:team)
{
	ClearPlayerStatus(id, true);

	if (!g_bHasCombat || !is_user_alive(id))
	{
		return;
	}

	if (team == REZE_TEAM_HUMAN)
	{
		BindHumanGrenadeSlots(id);

		// By default, Fire & Freezing nades are granted right after choosing guns in reze_addon_weapons.
		if (g_bGiveOnSpawn)
		{
			if (g_iGrenadeNapalm != REZE_INVALID_ID)
			{
				reze_grenade_give(id, g_iGrenadeNapalm, 1);
				rg_set_user_bpammo(id, WEAPON_HEGRENADE, 1);
			}
			if (g_iGrenadeFrost != REZE_INVALID_ID)
			{
				reze_grenade_give(id, g_iGrenadeFrost, 1);
				rg_set_user_bpammo(id, WEAPON_FLASHBANG, 1);
			}
		}
	}
	else if (team == REZE_TEAM_ZOMBIE)
	{
		GrantZombieFreeJumpBomb(id);
	}
}

public reze_fw_infect_post(victim, attacker, RezeInfectReason:reason)
{
	#pragma unused attacker, reason
	ClearPlayerStatus(victim, true);
	GrantZombieFreeJumpBomb(victim);
}

GrantZombieFreeJumpBomb(id)
{
	if (!g_bZombieFreeJumpBomb || !g_bHasCombat || g_iGrenadeJumpBomb == REZE_INVALID_ID)
	{
		return;
	}
	if (!reze_is_valid_player(id) || !is_user_alive(id) || !reze_is_zombie(id))
	{
		return;
	}

	reze_grenade_set_player_type(id, REZE_GRENADE_SMOKE, g_iGrenadeJumpBomb);
	rg_give_item(id, "weapon_smokegrenade", GT_APPEND);
	rg_set_user_bpammo(id, WEAPON_SMOKEGRENADE, 1);
}

public reze_fw_humanize_post(id, RezeHumanReason:reason)
{
	#pragma unused reason
	ClearPlayerStatus(id, true);
	if (g_bHasCombat && is_user_alive(id))
	{
		BindHumanGrenadeSlots(id);
	}
}

BindHumanGrenadeSlots(id)
{
	if (g_iGrenadeNapalm != REZE_INVALID_ID)
	{
		reze_grenade_set_player_type(id, REZE_GRENADE_HE, g_iGrenadeNapalm);
	}
	if (g_iGrenadeFrost != REZE_INVALID_ID)
	{
		reze_grenade_set_player_type(id, REZE_GRENADE_FLASH, g_iGrenadeFrost);
	}
	if (g_iGrenadeFlare != REZE_INVALID_ID)
	{
		reze_grenade_set_player_type(id, REZE_GRENADE_SMOKE, g_iGrenadeFlare);
	}
}

public HC_PlayerKilled_Post(const victim, pevAttacker, iGib)
{
	#pragma unused pevAttacker, iGib
	ClearPlayerStatus(victim, true);
}

public reze_fw_modifier_expired(id, RezeStatType:stat, const source_key[])
{
	#pragma unused stat
	if (!reze_is_valid_player(id))
	{
		return;
	}

	if (equal(source_key, MOD_KEY_FROST) && g_bPlayerFrozen[id])
	{
		g_bPlayerFrozen[id] = false;
		if (is_user_connected(id))
		{
			ResetPlayerGlow(id);
			if (is_user_alive(id))
			{
				rh_emit_sound2(id, 0, CHAN_BODY, SND_FROST, 0.6, ATTN_NORM);
			}
		}
	}
}

public reze_fw_shop_buy_post(id, item_id, cost)
{
	#pragma unused cost
	if (!g_bHasCombat || !is_user_alive(id))
	{
		return;
	}

	if (item_id == g_iShopJumpBomb && g_iGrenadeJumpBomb != REZE_INVALID_ID)
	{
		reze_grenade_set_player_type(id, REZE_GRENADE_SMOKE, g_iGrenadeJumpBomb);
		reze_grenade_give(id, g_iGrenadeJumpBomb, 1);
		client_print_color(id, print_team_red, "^4[ReZE]^1 You received a ^3Jump Bomb^1! Throw it at your feet or teammates to launch!");
	}
	else if (item_id == g_iShopInfectBomb && g_iGrenadeInfect != REZE_INVALID_ID)
	{
		reze_grenade_give(id, g_iGrenadeInfect, 1);
		client_print_color(id, print_team_red, "^4[ReZE]^1 You received an ^3Infection Bomb^1! Throw it at humans.");
	}
	else if (item_id == g_iShopNapalmPack && g_iGrenadeNapalm != REZE_INVALID_ID)
	{
		reze_grenade_give(id, g_iGrenadeNapalm, 1);
		client_print_color(id, print_team_default, "^4[ReZE]^1 You received a ^4Napalm Grenade^1!");
	}
	else if (item_id == g_iShopFrostPack && g_iGrenadeFrost != REZE_INVALID_ID)
	{
		reze_grenade_give(id, g_iGrenadeFrost, 1);
		client_print_color(id, print_team_blue, "^4[ReZE]^1 You received a ^3Frost Grenade^1!");
	}
}

public Cmd_BuyJumpBomb(id)
{
	if (!is_user_connected(id) || !g_bHasShop || g_iShopJumpBomb == REZE_INVALID_ID)
	{
		return PLUGIN_HANDLED;
	}
	reze_shop_buy_item(id, g_iShopJumpBomb, false);
	return PLUGIN_HANDLED;
}

public reze_fw_grenade_explode(owner, ent, grenade_id, const Float:origin[3])
{
	#pragma unused ent
	if (grenade_id == g_iGrenadeNapalm)
	{
		ExplodeNapalm(owner, origin);
		return REZE_SUPERCEDE;
	}
	if (grenade_id == g_iGrenadeFrost)
	{
		ExplodeFrost(owner, origin);
		return REZE_SUPERCEDE;
	}
	if (grenade_id == g_iGrenadeFlare)
	{
		ExplodeFlare(owner, origin);
		return REZE_SUPERCEDE;
	}
	if (grenade_id == g_iGrenadeInfect)
	{
		ExplodeInfectBomb(owner, origin);
		return REZE_SUPERCEDE;
	}
	if (grenade_id == g_iGrenadeJumpBomb)
	{
		ExplodeJumpBomb(owner, origin);
		return REZE_SUPERCEDE;
	}

	return REZE_CONTINUE;
}

// ============================================================================
// 1. Napalm Grenade (Ignite Burn DoT + Slow Modifier)
// ============================================================================

ExplodeNapalm(owner, const Float:origin[3])
{
	Fx_BeamCylinder(origin, g_flNapalmRadius, 255, 110, 20, 210);
	Fx_Sprite(origin, g_sprExplosion, 26, 220);
	Fx_Dlight(origin, 28, 255, 100, 20, 12, 20);
	PlayWorldSound(origin, SND_NAPALM);

	new players[MAX_PLAYERS], iCount;
	get_players_ex(players, iCount, GetPlayers_ExcludeDead | GetPlayers_ExcludeHLTV);

	new iBurnSecs = max(1, floatround(g_flNapalmDuration));
	new Float:vecPos[3];

	for (new i = 0; i < iCount; i++)
	{
		new p = players[i];
		if (!reze_is_zombie(p))
		{
			continue;
		}

		get_entvar(p, var_origin, vecPos);
		if (get_distance_f(origin, vecPos) > g_flNapalmRadius)
		{
			continue;
		}

		g_iBurnTicksLeft[p] = iBurnSecs;
		g_iBurnAttacker[p] = reze_is_valid_player(owner) ? owner : 0;

		if (g_bHasClasses)
		{
			reze_stat_add_modifier(p, REZE_STAT_SPEED, MOD_KEY_NAPALM_SLOW, REZE_MOD_MUL, g_flNapalmSlowMul, g_flNapalmDuration, 10);
		}
	}
}

public reze_fw_tick_1hz(Float:gametime)
{
	#pragma unused gametime
	new Float:vecOrigin[3];

	for (new id = 1; id <= MaxClients; id++)
	{
		if (g_iBurnTicksLeft[id] <= 0)
		{
			continue;
		}

		if (!is_user_alive(id) || !reze_is_zombie(id))
		{
			g_iBurnTicksLeft[id] = 0;
			g_iBurnAttacker[id] = 0;
			continue;
		}

		g_iBurnTicksLeft[id]--;

		get_entvar(id, var_origin, vecOrigin);
		vecOrigin[2] += 18.0;
		Fx_Sprite(vecOrigin, g_sprFire, 8, 190);

		new Float:flHp = get_entvar(id, var_health);
		if (flHp > g_flNapalmDps)
		{
			set_entvar(id, var_health, flHp - g_flNapalmDps);
		}
		else
		{
			new iAttacker = (reze_is_valid_player(g_iBurnAttacker[id]) && is_user_connected(g_iBurnAttacker[id])) ? g_iBurnAttacker[id] : id;
			g_iBurnTicksLeft[id] = 0;
			g_iBurnAttacker[id] = 0;

			// Trigger lethal burn damage cleanly via ReAPI
			rg_dmg_radius(vecOrigin, iAttacker, iAttacker, g_flNapalmDps * 2.5, 16.0, 0, DMG_BURN);
			if (is_user_alive(id))
			{
				user_kill(id, 1);
			}
		}
	}
}

// ============================================================================
// 2. Frost Grenade (Composable Stat Freeze/Slow + Blue ScreenFade & Ring)
// ============================================================================

ExplodeFrost(owner, const Float:origin[3])
{
	#pragma unused owner
	Fx_BeamCylinder(origin, g_flFrostRadius, 70, 190, 255, 220);
	Fx_Dlight(origin, 26, 60, 180, 255, 14, 18);
	PlayWorldSound(origin, SND_FROST);

	new players[MAX_PLAYERS], iCount;
	get_players_ex(players, iCount, GetPlayers_ExcludeDead | GetPlayers_ExcludeHLTV);

	new Float:vecPos[3];
	for (new i = 0; i < iCount; i++)
	{
		new p = players[i];
		if (!reze_is_zombie(p))
		{
			continue;
		}

		get_entvar(p, var_origin, vecPos);
		if (get_distance_f(origin, vecPos) > g_flFrostRadius)
		{
			continue;
		}

		g_bPlayerFrozen[p] = true;

		if (g_bHasClasses)
		{
			if (g_flFrostSpeed <= 1.0)
			{
				// Complete freeze using high-priority REZE_MOD_OVERRIDE
				reze_stat_add_modifier(p, REZE_STAT_SPEED, MOD_KEY_FROST, REZE_MOD_OVERRIDE, 1.0, g_flFrostDuration, 100);
			}
			else
			{
				reze_stat_add_modifier(p, REZE_STAT_SPEED, MOD_KEY_FROST, REZE_MOD_OVERRIDE, g_flFrostSpeed, g_flFrostDuration, 100);
			}
		}

		// Stop horizontal momentum cleanly
		new Float:vecVel[3];
		get_entvar(p, var_velocity, vecVel);
		vecVel[0] *= 0.1;
		vecVel[1] *= 0.1;
		set_entvar(p, var_velocity, vecVel);

		// Icy blue glow shell + screen fade
		set_entvar(p, var_renderfx, kRenderFxGlowShell);
		set_entvar(p, var_rendermode, kRenderNormal);
		set_entvar(p, var_rendercolor, Float:{60.0, 190.0, 255.0});
		set_entvar(p, var_renderamt, 24.0);

		if (!is_user_bot(p))
		{
			SendScreenFade(p, g_flFrostDuration, 0.5, 40, 160, 255, 110);
		}
	}
}

// ============================================================================
// 3. Flare Grenade (Persistent Dynamic Light Entity via ReAPI SetThink)
// ============================================================================

ExplodeFlare(owner, const Float:origin[3])
{
	PlayWorldSound(origin, SND_FLARE);

	new iEnt = rg_create_entity("info_target");
	if (is_nullent(iEnt))
	{
		return;
	}

	new Float:vecPos[3];
	vecPos[0] = origin[0];
	vecPos[1] = origin[1];
	vecPos[2] = origin[2] + 8.0;

	set_entvar(iEnt, var_classname, FLARE_CLASSNAME);
	set_entvar(iEnt, var_origin, vecPos);
	set_entvar(iEnt, var_solid, SOLID_NOT);
	set_entvar(iEnt, var_movetype, MOVETYPE_NONE);
	set_entvar(iEnt, var_owner, reze_is_valid_player(owner) ? owner : 0);
	set_entvar(iEnt, var_fuser1, get_gametime() + g_flFlareDuration);

	SetThink(iEnt, "Think_FlareLight");
	set_entvar(iEnt, var_nextthink, get_gametime() + 0.05);
}

public Think_FlareLight(ent)
{
	if (is_nullent(ent))
	{
		return;
	}

	new Float:flNow = get_gametime();
	new Float:flExpire = get_entvar(ent, var_fuser1);
	if (flNow >= flExpire)
	{
		rg_remove_entity(ent);
		return;
	}

	new Float:vecPos[3];
	get_entvar(ent, var_origin, vecPos);
	Fx_Dlight(vecPos, g_iFlareRadius, 210, 245, 255, 8, 4);

	set_entvar(ent, var_nextthink, flNow + 0.5);
}

RemoveAllFlares()
{
	new iEnt = NULLENT;
	while ((iEnt = rg_find_ent_by_class(iEnt, FLARE_CLASSNAME)) > 0)
	{
		rg_remove_entity(iEnt);
	}
}

// ============================================================================
// 4. Infection Bomb (Zombie Shop Item -> AoE Infect Radius)
// ============================================================================

ExplodeInfectBomb(owner, const Float:origin[3])
{
	Fx_BeamCylinder(origin, g_flInfectRadius, 50, 255, 60, 230);
	Fx_Dlight(origin, 30, 40, 255, 40, 14, 18);
	PlayWorldSound(origin, SND_INFECT);

	new players[MAX_PLAYERS], iCount;
	get_players_ex(players, iCount, GetPlayers_ExcludeDead | GetPlayers_ExcludeHLTV);

	new iAttacker = (reze_is_valid_player(owner) && is_user_connected(owner)) ? owner : 0;
	new Float:vecPos[3];
	new iInfected = 0;

	for (new i = 0; i < iCount; i++)
	{
		new p = players[i];
		if (!reze_is_human(p))
		{
			continue;
		}
		if (g_bHasCombat && reze_combat_has_infect_grace(p))
		{
			continue;
		}

		get_entvar(p, var_origin, vecPos);
		if (get_distance_f(origin, vecPos) > g_flInfectRadius)
		{
			continue;
		}

		if (reze_infect_player(p, iAttacker, REZE_INFECT_GRENADE, false))
		{
			iInfected++;
		}
	}

	if (iInfected > 0 && iAttacker > 0 && !is_user_bot(iAttacker))
	{
		client_print_color(iAttacker, print_team_red, "^4[ReZE]^1 Your Infection Bomb infected ^3%d^1 human(s)!", iInfected);
	}
}

// ============================================================================
// 5. Zombie Jump Bomb (Impact Impulse Launcher for Zombies)
// ============================================================================

ExplodeJumpBomb(owner, const Float:origin[3])
{
	#pragma unused owner
	Fx_BeamCylinder(origin, g_flJumpBombRadius, 40, 255, 190, 235);
	Fx_Dlight(origin, 26, 40, 255, 190, 10, 20);
	PlayWorldSound(origin, SND_INFECT);

	new players[MAX_PLAYERS], iCount;
	get_players_ex(players, iCount, GetPlayers_ExcludeDead | GetPlayers_ExcludeHLTV);

	new Float:vecPos[3], Float:vecVel[3], Float:vecDir[3], Float:vecAngles[3];
	for (new i = 0; i < iCount; i++)
	{
		new p = players[i];
		if (!reze_is_zombie(p))
		{
			continue;
		}
		if (get_entvar(p, var_flags) & FL_FROZEN)
		{
			continue;
		}

		get_entvar(p, var_origin, vecPos);
		new Float:flDist = get_distance_f(origin, vecPos);
		if (flDist > g_flJumpBombRadius)
		{
			continue;
		}

		vecDir[0] = vecPos[0] - origin[0];
		vecDir[1] = vecPos[1] - origin[1];
		vecDir[2] = 0.0;
		new Float:flHorizLen = vector_length(vecDir);

		if (flHorizLen < 12.0)
		{
			// Thrown directly at feet: push along player's horizontal look direction
			get_entvar(p, var_v_angle, vecAngles);
			vecAngles[0] = 0.0;
			vecAngles[2] = 0.0;
			angle_vector(vecAngles, ANGLEVECTOR_FORWARD, vecDir);
		}
		else
		{
			vecDir[0] /= flHorizLen;
			vecDir[1] /= flHorizLen;
		}

		new Float:flScale = 1.0 - 0.30 * floatclamp(flDist / g_flJumpBombRadius, 0.0, 1.0);
		new Float:flBoost = g_flJumpBombPushVel * flScale;

		get_entvar(p, var_velocity, vecVel);
		vecVel[0] += vecDir[0] * flBoost;
		vecVel[1] += vecDir[1] * flBoost;

		// Safely clamp horizontal speed to prevent extreme wall clipping
		new Float:vecHoriz[3];
		vecHoriz[0] = vecVel[0];
		vecHoriz[1] = vecVel[1];
		vecHoriz[2] = 0.0;
		new Float:flNewHoriz = vector_length(vecHoriz);
		if (flNewHoriz > 680.0)
		{
			vecVel[0] = (vecVel[0] / flNewHoriz) * 680.0;
			vecVel[1] = (vecVel[1] / flNewHoriz) * 680.0;
		}

		vecVel[2] = floatmax(vecVel[2], 0.0) + g_flJumpBombUpVel * flScale;
		set_entvar(p, var_velocity, vecVel);
	}
}

// ============================================================================
// Helpers & Visual Effects (Stock TempEnts)
// ============================================================================

ClearPlayerStatus(id, bool:bConnected)
{
	g_iBurnTicksLeft[id] = 0;
	g_iBurnAttacker[id] = 0;

	if (g_bPlayerFrozen[id])
	{
		g_bPlayerFrozen[id] = false;
		if (bConnected)
		{
			ResetPlayerGlow(id);
		}
	}

	if (bConnected && g_bHasClasses)
	{
		reze_stat_clear_source(id, MOD_KEY_NAPALM_SLOW);
		reze_stat_clear_source(id, MOD_KEY_FROST);
	}
}

ResetPlayerGlow(id)
{
	set_entvar(id, var_renderfx, kRenderFxNone);
	set_entvar(id, var_rendermode, kRenderNormal);
	set_entvar(id, var_renderamt, 0.0);
}

Fx_BeamCylinder(const Float:origin[3], Float:radius, r, g, b, brightness)
{
	message_begin_f(MSG_PVS, SVC_TEMPENTITY, origin);
	write_byte(TE_BEAMCYLINDER);
	write_coord_f(origin[0]);
	write_coord_f(origin[1]);
	write_coord_f(origin[2]);
	write_coord_f(origin[0]);
	write_coord_f(origin[1]);
	write_coord_f(origin[2] + radius);
	write_short(g_sprShockwave);
	write_byte(0);
	write_byte(0);
	write_byte(5);
	write_byte(24);
	write_byte(0);
	write_byte(r);
	write_byte(g);
	write_byte(b);
	write_byte(brightness);
	write_byte(0);
	message_end();
}

Fx_Sprite(const Float:origin[3], sprite, scale, brightness)
{
	message_begin_f(MSG_PVS, SVC_TEMPENTITY, origin);
	write_byte(TE_SPRITE);
	write_coord_f(origin[0]);
	write_coord_f(origin[1]);
	write_coord_f(origin[2]);
	write_short(sprite);
	write_byte(scale);
	write_byte(brightness);
	message_end();
}

Fx_Dlight(const Float:origin[3], radius, r, g, b, life, decay)
{
	message_begin_f(MSG_PVS, SVC_TEMPENTITY, origin);
	write_byte(TE_DLIGHT);
	write_coord_f(origin[0]);
	write_coord_f(origin[1]);
	write_coord_f(origin[2]);
	write_byte(radius);
	write_byte(r);
	write_byte(g);
	write_byte(b);
	write_byte(life);
	write_byte(decay);
	message_end();
}

PlayWorldSound(const Float:origin[3], const sample[])
{
	rh_emit_sound2(0, 0, CHAN_WEAPON, sample, VOL_NORM, ATTN_NORM, 0, PITCH_NORM, 0, origin);
}

SendScreenFade(id, Float:holdSecs, Float:fadeSecs, r, g, b, alpha)
{
	new iDuration = clamp(floatround(fadeSecs * 4096.0), 0, 65535);
	new iHold = clamp(floatround(holdSecs * 4096.0), 0, 65535);

	message_begin(MSG_ONE_UNRELIABLE, g_msgScreenFade, _, id);
	write_short(iDuration);
	write_short(iHold);
	write_short(0x0000);
	write_byte(r);
	write_byte(g);
	write_byte(b);
	write_byte(alpha);
	message_end();
}

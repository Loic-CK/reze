#include <amxmodx>
#include <amxmisc>
#include <reapi>
#include <vector>
#include <reze>

#pragma semicolon 1

#define PLUGIN_NAME     "ReZE Addon: Extra Items & Skills"
#define PLUGIN_AUTHOR   "ReZE Team"

#define MOD_KEY_ADRENALINE  "item_adrenaline"
#define MOD_KEY_KB_BOOST    "item_kb_boost"
#define MOD_KEY_LOW_GRAV    "item_low_grav"
#define MOD_KEY_MADNESS     "item_madness"

// Stock Half-Life / CS 1.6 sounds ONLY
static const SND_PICKUP[]   = "items/gunpickup2.wav";
static const SND_POWERUP[]  = "buttons/bell1.wav";
static const SND_MADNESS[]  = "ambience/flameburst1.wav";
static const SND_LEAP[]     = "debris/beamstart5.wav";

// Registered shop item IDs
new g_iItemAntiArmor = REZE_INVALID_ID;
new g_iItemAdrenaline = REZE_INVALID_ID;
new g_iItemNadePack = REZE_INVALID_ID;
new g_iItemKbBoost = REZE_INVALID_ID;
new g_iItemLowGrav = REZE_INVALID_ID;

new g_iItemMadness = REZE_INVALID_ID;
new g_iItemHpSurge = REZE_INVALID_ID;
new g_iSkillZmLeap = REZE_INVALID_ID;

new g_msgScreenFade;
new bool:g_bMadnessActive[MAX_PLAYERS + 1];

new bool:g_bHasShop;
new bool:g_bHasClasses;
new bool:g_bHasCombat;

public plugin_precache()
{
	precache_sound(SND_PICKUP);
	precache_sound(SND_POWERUP);
	precache_sound(SND_MADNESS);
	precache_sound(SND_LEAP);
}

public plugin_init()
{
	register_plugin(PLUGIN_NAME, REZE_VERSION_STR, PLUGIN_AUTHOR);

	g_msgScreenFade = get_user_msgid("ScreenFade");

	// Quick-buy chat aliases
	register_clcmd("say /armor", "Cmd_BuyArmor");
	register_clcmd("say !armor", "Cmd_BuyArmor");
	register_clcmd("say /adren", "Cmd_BuyAdrenaline");
	register_clcmd("say !adren", "Cmd_BuyAdrenaline");
	register_clcmd("say /nades", "Cmd_BuyNadePack");
	register_clcmd("say !nades", "Cmd_BuyNadePack");
	register_clcmd("say /power", "Cmd_BuyKbBoost");
	register_clcmd("say !power", "Cmd_BuyKbBoost");
	register_clcmd("say /grav", "Cmd_BuyLowGrav");
	register_clcmd("say !grav", "Cmd_BuyLowGrav");
	register_clcmd("say /madness", "Cmd_BuyMadness");
	register_clcmd("say !madness", "Cmd_BuyMadness");
	register_clcmd("say /heal", "Cmd_BuyHpSurge");
	register_clcmd("say !heal", "Cmd_BuyHpSurge");
	register_clcmd("say /leap", "Cmd_UseLeap");
	register_clcmd("say !leap", "Cmd_UseLeap");
	register_clcmd("reze_leap", "Cmd_UseLeap");

	RegisterHookChain(RG_CBasePlayer_Killed, "HC_PlayerKilled_Post", .post = true);
}

public plugin_cfg()
{
	RefreshModules();
	RegisterItemsAndSkills();
}

public client_disconnected(id)
{
	g_bMadnessActive[id] = false;
}

RefreshModules()
{
	g_bHasShop = reze_has_module(REZE_LIB_SHOP);
	g_bHasClasses = reze_has_module(REZE_LIB_CLASSES);
	g_bHasCombat = reze_has_module(REZE_LIB_COMBAT);
}

public reze_fw_config_reloaded(revision)
{
	#pragma unused revision
	RefreshModules();
}

RegisterItemsAndSkills()
{
	if (!g_bHasShop)
	{
		return;
	}

	// Human Extra Items
	if (g_iItemAntiArmor == REZE_INVALID_ID)
	{
		g_iItemAntiArmor = reze_shop_register_item(
			"anti_armor", "Anti-Infection Armor", "+100 Kevlar shield against zombie claws",
			15, REZE_SHOP_TEAM_HUMAN, REZE_SHOP_UTILITY, 0.0, 2
		);
	}
	if (g_iItemAdrenaline == REZE_INVALID_ID)
	{
		g_iItemAdrenaline = reze_shop_register_item(
			"adrenaline", "Adrenaline Shot", "+25% speed & low gravity for 10s",
			18, REZE_SHOP_TEAM_HUMAN, REZE_SHOP_ITEM, 20.0, 2
		);
	}
	if (g_iItemNadePack == REZE_INVALID_ID)
	{
		g_iItemNadePack = reze_shop_register_item(
			"nade_pack", "Fire & Frost Nade Pack", "Refills 1 Fire Nade + 1 Frost Nade",
			12, REZE_SHOP_TEAM_HUMAN, REZE_SHOP_WEAPON, 15.0, 2
		);
	}
	if (g_iItemKbBoost == REZE_INVALID_ID)
	{
		g_iItemKbBoost = reze_shop_register_item(
			"kb_boost", "High-Power Rounds", "+50% knockback & +35% damage for 15s",
			25, REZE_SHOP_TEAM_HUMAN, REZE_SHOP_WEAPON, 25.0, 1
		);
	}
	if (g_iItemLowGrav == REZE_INVALID_ID)
	{
		g_iItemLowGrav = reze_shop_register_item(
			"low_grav", "Low-Gravity Boots", "55% gravity for high jumps (15s)",
			15, REZE_SHOP_TEAM_HUMAN, REZE_SHOP_UTILITY, 20.0, 2
		);
	}

	// Zombie Extra Items & Active Skill
	if (g_iItemMadness == REZE_INVALID_ID)
	{
		g_iItemMadness = reze_shop_register_item(
			"madness", "Zombie Madness", "85% knockback resist & +20% speed for 6s",
			25, RezeShopTeamMask:(REZE_SHOP_TEAM_ANY_ZOMBIE), REZE_SHOP_ITEM, 25.0, 1
		);
	}
	if (g_iItemHpSurge == REZE_INVALID_ID)
	{
		g_iItemHpSurge = reze_shop_register_item(
			"hp_surge", "HP Surge (+4000 HP)", "Restores +4000 Zombie HP up to max HP",
			15, RezeShopTeamMask:(REZE_SHOP_TEAM_ANY_ZOMBIE), REZE_SHOP_UTILITY, 15.0, 2
		);
	}
	if (g_iSkillZmLeap == REZE_INVALID_ID)
	{
		g_iSkillZmLeap = reze_shop_register_item(
			"zm_leap", "Zombie Leap", "Active Skill: Propels you forward & upward",
			0, RezeShopTeamMask:(REZE_SHOP_TEAM_ANY_ZOMBIE), REZE_SHOP_SKILL, 12.0, 0
		);
	}
}

public reze_fw_round_start(round_num)
{
	#pragma unused round_num
	for (new i = 1; i <= MaxClients; i++)
	{
		ClearPlayerEffects(i, bool:is_user_connected(i));
	}
}

public reze_fw_player_spawn_post(id, RezeTeam:team)
{
	#pragma unused team
	ClearPlayerEffects(id, true);
}

public reze_fw_infect_post(victim, attacker, RezeInfectReason:reason)
{
	#pragma unused attacker, reason
	ClearPlayerEffects(victim, true);
}

public reze_fw_humanize_post(id, RezeHumanReason:reason)
{
	#pragma unused reason
	ClearPlayerEffects(id, true);
}

public HC_PlayerKilled_Post(const victim, pevAttacker, iGib)
{
	#pragma unused pevAttacker, iGib
	ClearPlayerEffects(victim, true);
}

public reze_fw_modifier_expired(id, RezeStatType:stat, const source_key[])
{
	#pragma unused stat
	if (!reze_is_valid_player(id))
	{
		return;
	}

	if (equal(source_key, MOD_KEY_MADNESS) && g_bMadnessActive[id])
	{
		g_bMadnessActive[id] = false;
		if (is_user_connected(id))
		{
			ResetGlow(id);
			if (is_user_alive(id) && !is_user_bot(id))
			{
				client_print_color(id, print_team_red, "^4[ReZE]^1 Your ^3Zombie Madness^1 has worn off.");
			}
		}
	}
}

// ============================================================================
// Shop Pre/Post Activation Forwards
// ============================================================================

public reze_fw_shop_buy_pre(id, item_id, &cost)
{
	#pragma unused cost
	if (!is_user_alive(id))
	{
		return REZE_SUPERCEDE;
	}

	if (item_id == g_iItemAntiArmor)
	{
		if (get_user_armor(id) >= 100)
		{
			client_print_color(id, print_team_default, "^4[ReZE]^1 You already have full Anti-Infection Armor (100 AP).");
			return REZE_SUPERCEDE;
		}
	}
	else if (item_id == g_iItemHpSurge)
	{
		new Float:flCurHp = get_entvar(id, var_health);
		new Float:flMaxHp = floatmax(Float:get_entvar(id, var_max_health), 20000.0);
		if (flCurHp >= flMaxHp)
		{
			client_print_color(id, print_team_red, "^4[ReZE]^1 You are already at full health (%.0f HP)!", flCurHp);
			return REZE_SUPERCEDE;
		}
	}
	else if (item_id == g_iSkillZmLeap)
	{
		if (get_entvar(id, var_flags) & FL_FROZEN)
		{
			client_print_color(id, print_team_red, "^4[ReZE]^1 You cannot use Zombie Leap while frozen!");
			return REZE_SUPERCEDE;
		}
	}

	return REZE_CONTINUE;
}

public reze_fw_shop_buy_post(id, item_id, cost)
{
	#pragma unused cost
	if (!is_user_alive(id))
	{
		return;
	}

	if (item_id == g_iItemAntiArmor)
	{
		rg_set_user_armor(id, 100, ARMOR_VESTHELM);
		rh_emit_sound2(id, 0, CHAN_ITEM, SND_PICKUP, VOL_NORM, ATTN_NORM);
		client_print_color(id, print_team_blue, "^4[ReZE]^1 Equipped ^3+100 Anti-Infection Armor^1!");
	}
	else if (item_id == g_iItemAdrenaline)
	{
		if (g_bHasClasses)
		{
			reze_stat_add_modifier(id, REZE_STAT_SPEED, MOD_KEY_ADRENALINE, REZE_MOD_MUL, 1.25, 10.0, 25);
			reze_stat_add_modifier(id, REZE_STAT_GRAVITY, MOD_KEY_ADRENALINE, REZE_MOD_MUL, 0.80, 10.0, 25);
		}
		rh_emit_sound2(id, 0, CHAN_ITEM, SND_POWERUP, VOL_NORM, ATTN_NORM);
		if (!is_user_bot(id))
		{
			SendScreenFade(id, 1.0, 0.4, 60, 240, 110, 65);
		}
		client_print_color(id, print_team_blue, "^4[ReZE]^1 ^3Adrenaline Shot^1 active for ^410s^1 (+25%% speed & low gravity)!");
	}
	else if (item_id == g_iItemNadePack)
	{
		if (g_bHasCombat)
		{
			new iNapalm = reze_grenade_find("napalm");
			if (iNapalm != REZE_INVALID_ID)
			{
				reze_grenade_set_player_type(id, REZE_GRENADE_HE, iNapalm);
			}
			new iFrost = reze_grenade_find("frost");
			if (iFrost != REZE_INVALID_ID)
			{
				reze_grenade_set_player_type(id, REZE_GRENADE_FLASH, iFrost);
			}
		}
		rg_give_item(id, "weapon_hegrenade", GT_APPEND);
		rg_set_user_bpammo(id, WEAPON_HEGRENADE, 1);
		rg_give_item(id, "weapon_flashbang", GT_APPEND);
		rg_set_user_bpammo(id, WEAPON_FLASHBANG, 1);

		rh_emit_sound2(id, 0, CHAN_ITEM, SND_PICKUP, VOL_NORM, ATTN_NORM);
		client_print_color(id, print_team_blue, "^4[ReZE]^1 Refilled ^31 Fire Nade^1 + ^31 Frost Nade^1!");
	}
	else if (item_id == g_iItemKbBoost)
	{
		if (g_bHasClasses)
		{
			reze_stat_add_modifier(id, REZE_STAT_KNOCKBACK_DEALT, MOD_KEY_KB_BOOST, REZE_MOD_MUL, 1.50, 15.0, 25);
			reze_stat_add_modifier(id, REZE_STAT_DAMAGE_DEALT, MOD_KEY_KB_BOOST, REZE_MOD_MUL, 1.35, 15.0, 25);
		}
		rh_emit_sound2(id, 0, CHAN_ITEM, SND_POWERUP, VOL_NORM, ATTN_NORM);
		client_print_color(id, print_team_blue, "^4[ReZE]^1 ^3High-Power Rounds^1 active for ^415s^1 (+50%% knockback & +35%% damage)!");
	}
	else if (item_id == g_iItemLowGrav)
	{
		if (g_bHasClasses)
		{
			reze_stat_add_modifier(id, REZE_STAT_GRAVITY, MOD_KEY_LOW_GRAV, REZE_MOD_MUL, 0.55, 15.0, 30);
		}
		rh_emit_sound2(id, 0, CHAN_ITEM, SND_POWERUP, VOL_NORM, ATTN_NORM);
		client_print_color(id, print_team_blue, "^4[ReZE]^1 ^3Low-Gravity Boots^1 active for ^415s^1 (55%% gravity)!");
	}
	else if (item_id == g_iItemMadness)
	{
		g_bMadnessActive[id] = true;
		if (g_bHasClasses)
		{
			reze_stat_add_modifier(id, REZE_STAT_KNOCKBACK_TAKEN, MOD_KEY_MADNESS, REZE_MOD_MUL, 0.15, 6.0, 60);
			reze_stat_add_modifier(id, REZE_STAT_SPEED, MOD_KEY_MADNESS, REZE_MOD_MUL, 1.20, 6.0, 60);
		}

		set_entvar(id, var_renderfx, kRenderFxGlowShell);
		set_entvar(id, var_rendermode, kRenderNormal);
		set_entvar(id, var_rendercolor, Float:{255.0, 30.0, 30.0});
		set_entvar(id, var_renderamt, 28.0);

		rh_emit_sound2(id, 0, CHAN_VOICE, SND_MADNESS, VOL_NORM, ATTN_NORM);
		if (!is_user_bot(id))
		{
			SendScreenFade(id, 5.5, 0.5, 255, 30, 30, 85);
		}
		client_print_color(id, print_team_red, "^4[ReZE]^1 ^3ZOMBIE MADNESS^1 unleashed for ^46s^1 (85%% knockback resist & +20%% speed)!");
	}
	else if (item_id == g_iItemHpSurge)
	{
		new Float:flCurHp = get_entvar(id, var_health);
		new Float:flMaxHp = floatmax(Float:get_entvar(id, var_max_health), 20000.0);
		new Float:flNewHp = floatmin(flCurHp + 4000.0, flMaxHp);
		set_entvar(id, var_health, flNewHp);

		rh_emit_sound2(id, 0, CHAN_ITEM, SND_POWERUP, VOL_NORM, ATTN_NORM);
		client_print_color(id, print_team_red, "^4[ReZE]^1 ^3HP Surge^1 restored your health to ^4%.0f HP^1!", flNewHp);
	}
	else if (item_id == g_iSkillZmLeap)
	{
		new Float:vecAngles[3], Float:vecFwd[3], Float:vecVel[3];
		get_entvar(id, var_v_angle, vecAngles);
		vecAngles[0] = floatclamp(vecAngles[0], -35.0, 15.0);
		vecAngles[2] = 0.0;
		angle_vector(vecAngles, ANGLEVECTOR_FORWARD, vecFwd);

		get_entvar(id, var_velocity, vecVel);
		vecVel[0] = vecFwd[0] * 540.0;
		vecVel[1] = vecFwd[1] * 540.0;
		vecVel[2] = floatmax(vecVel[2], 0.0) + 310.0;
		set_entvar(id, var_velocity, vecVel);

		rh_emit_sound2(id, 0, CHAN_BODY, SND_LEAP, 0.85, ATTN_NORM);
		client_print_color(id, print_team_red, "^4[ReZE]^1 Activated ^3Zombie Leap^1!");
	}
}

// ============================================================================
// Chat Quick-Buy Shortcuts
// ============================================================================

public Cmd_BuyArmor(id)      { return TryQuickBuy(id, g_iItemAntiArmor); }
public Cmd_BuyAdrenaline(id) { return TryQuickBuy(id, g_iItemAdrenaline); }
public Cmd_BuyNadePack(id)   { return TryQuickBuy(id, g_iItemNadePack); }
public Cmd_BuyKbBoost(id)    { return TryQuickBuy(id, g_iItemKbBoost); }
public Cmd_BuyLowGrav(id)    { return TryQuickBuy(id, g_iItemLowGrav); }
public Cmd_BuyMadness(id)    { return TryQuickBuy(id, g_iItemMadness); }
public Cmd_BuyHpSurge(id)    { return TryQuickBuy(id, g_iItemHpSurge); }
public Cmd_UseLeap(id)       { return TryQuickBuy(id, g_iSkillZmLeap); }

TryQuickBuy(id, item_id)
{
	if (!is_user_connected(id) || !g_bHasShop || item_id == REZE_INVALID_ID)
	{
		return PLUGIN_HANDLED;
	}
	reze_shop_buy_item(id, item_id, false);
	return PLUGIN_HANDLED;
}

// ============================================================================
// Cleanup & Helpers
// ============================================================================

ClearPlayerEffects(id, bool:bConnected)
{
	if (g_bMadnessActive[id])
	{
		g_bMadnessActive[id] = false;
		if (bConnected)
		{
			ResetGlow(id);
		}
	}

	if (bConnected && g_bHasClasses)
	{
		reze_stat_clear_source(id, MOD_KEY_ADRENALINE);
		reze_stat_clear_source(id, MOD_KEY_KB_BOOST);
		reze_stat_clear_source(id, MOD_KEY_LOW_GRAV);
		reze_stat_clear_source(id, MOD_KEY_MADNESS);
	}
}

ResetGlow(id)
{
	set_entvar(id, var_renderfx, kRenderFxNone);
	set_entvar(id, var_rendermode, kRenderNormal);
	set_entvar(id, var_renderamt, 0.0);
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

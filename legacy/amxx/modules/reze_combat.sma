/**
 * ReZE Combat Engine: Knockback v2, Infection, Damage/Assists & Custom Grenades
 *
 * Pure ReAPI 5.29 + AMX Mod X 1.10 (zero fakemeta/cstrike/fun/hamsandwich).
 * Implements all natives and forwards declared in src/include/reze_combat.inc.
 */

#include <amxmodx>
#include <amxmisc>
#include <json>
#include <reapi>
#include <reze_const>
#include <reze_core>
#include <reze_config>
#include <reze_classes>

#pragma semicolon 1

#define PLUGIN_NAME     "ReZE Combat Engine"
#define PLUGIN_VERSION  REZE_VERSION_STR
#define PLUGIN_AUTHOR   "ReZE Team"

#define TRAIL_SPRITE    "sprites/laserbeam.spr"
#define ARMOR_HIT_SOUND "player/bhit_kevlar-1.wav"

/**
 * Custom Grenade Registry Entry
 */
enum _:GrenadeDef
{
	Gren_Key[REZE_MAX_KEY_LEN],
	Gren_Name[REZE_MAX_NAME_LEN],
	RezeGrenadeSlot:Gren_Slot,
	Gren_TrailRGB[3],
	Gren_GlowRGB[3],
	Float:Gren_FuseTime,
	bool:Gren_DetonateOnImpact
};

// Cached Knockback v2 configuration
new bool:g_bKbEnabled         = true;
new Float:g_flKbBaseScale     = 140.0;
new Float:g_flKbRefDamage     = 25.0;
new Float:g_flKbDuckMult      = 0.75;
new Float:g_flKbAirMult       = 1.20;
new Float:g_flKbFalloffMin    = 200.0;
new Float:g_flKbFalloffMax    = 1400.0;
new Float:g_flKbFalloffMinMul = 0.35;
new Float:g_flKbZBoost        = 18.0;
new Float:g_flKbMaxVelocity   = 900.0;
new Float:g_flKbMaxZVel       = 420.0;
new Float:g_flPainShockMult   = 0.85;

new Float:g_flHitgroupMult[9] =
{
	1.00, // HITGROUP_GENERIC
	1.35, // HITGROUP_HEAD
	1.00, // HITGROUP_CHEST
	1.00, // HITGROUP_STOMACH
	0.85, // HITGROUP_LEFTARM
	0.85, // HITGROUP_RIGHTARM
	0.75, // HITGROUP_LEFTLEG
	0.75, // HITGROUP_RIGHTLEG
	0.50  // HITGROUP_SHIELD
};

// Per-weapon knockback multipliers indexed by WeaponIdType (0..31)
new Float:g_flWeaponKB[MAX_WEAPONS];

// Cached Infection & Combat configuration
new bool:g_bBlockFriendlyFire  = true;
new bool:g_bBlockPreActiveDmg  = true;
new bool:g_bArmorProtects      = true;
new Float:g_flArmorDrainMult   = 1.0;
new g_iArmorDrainFixed         = 0;
new bool:g_bBossKillsHuman     = true;
new bool:g_bLastHumanKill      = false;
new Float:g_flSpawnGrace       = 0.0;
new Float:g_flHumanizeGrace    = 3.0;
new Float:g_flAssistMinRatio   = 0.15;
new bool:g_bBlockHumanFlash    = true;

// Per-player trace cache for exact directional bullet knockback
new Float:g_vecLastTraceDir[MAX_PLAYERS + 1][3];
new Float:g_flLastTraceTime[MAX_PLAYERS + 1];
new g_iLastTraceAttacker[MAX_PLAYERS + 1];

// Per-round damage & assist tracking
new Float:g_flRoundDamage[MAX_PLAYERS + 1];
new Float:g_flDamageTo[MAX_PLAYERS + 1][MAX_PLAYERS + 1];

// Anti-re-infection grace expiry timestamps
new Float:g_flInfectGraceUntil[MAX_PLAYERS + 1];

// Custom Grenade registry & per-player slot assignments
new Array:g_aGrenades;
new Trie:g_tGrenadeKeyMap;
new g_iPlayerGrenade[MAX_PLAYERS + 1][RezeGrenadeSlot];
new g_iTrailSprite;
new bool:g_bHasArmorSound = false;

// Forwards
new g_fwKnockbackPre;
new g_fwDamageDealt;
new g_fwAssist;
new g_fwGrenadeThrow;
new g_fwGrenadeExplode;

/**
 * ============================================================================
 * Plugin Lifecycle & Registration
 * ============================================================================
 */

public plugin_natives()
{
	register_library(REZE_LIB_COMBAT);

	// Knockback v2, Infection & Damage Tracking API
	register_native("reze_combat_get_weapon_kb",    "Native_GetWeaponKB");
	register_native("reze_combat_set_weapon_kb",    "Native_SetWeaponKB");
	register_native("reze_combat_apply_knockback",  "Native_ApplyKnockback");
	register_native("reze_combat_get_round_damage", "Native_GetRoundDamage");
	register_native("reze_combat_get_damage_to",    "Native_GetDamageTo");
	register_native("reze_combat_get_top_damager",  "Native_GetTopDamager");
	register_native("reze_combat_get_assister",     "Native_GetAssister");
	register_native("reze_combat_has_infect_grace", "Native_HasInfectGrace");
	register_native("reze_combat_set_infect_grace", "Native_SetInfectGrace");

	// Pluggable Custom Grenade Registry
	register_native("reze_grenade_register",        "Native_GrenadeRegister");
	register_native("reze_grenade_find",            "Native_GrenadeFind");
	register_native("reze_grenade_give",            "Native_GrenadeGive");
	register_native("reze_grenade_get_player_type", "Native_GrenadeGetPlayerType");
	register_native("reze_grenade_set_player_type", "Native_GrenadeSetPlayerType");
	register_native("reze_grenade_get_entity_type", "Native_GrenadeGetEntityType");

	EnsureStorageInitialized();
}

public plugin_precache()
{
	EnsureStorageInitialized();
	g_iTrailSprite = precache_model(TRAIL_SPRITE);

	if (file_exists("sound/player/bhit_kevlar-1.wav", true))
	{
		precache_sound(ARMOR_HIT_SOUND);
		g_bHasArmorSound = true;
	}
}

public plugin_init()
{
	register_plugin(PLUGIN_NAME, PLUGIN_VERSION, PLUGIN_AUTHOR);

	// Public forwards
	g_fwKnockbackPre   = CreateMultiForward("reze_fw_knockback_pre",   ET_CONTINUE, FP_CELL, FP_CELL, FP_CELL, FP_CELL, FP_VAL_BYREF);
	g_fwDamageDealt    = CreateMultiForward("reze_fw_damage_dealt",    ET_IGNORE,   FP_CELL, FP_CELL, FP_CELL, FP_FLOAT, FP_CELL, FP_CELL);
	g_fwAssist         = CreateMultiForward("reze_fw_assist",          ET_IGNORE,   FP_CELL, FP_CELL, FP_CELL, FP_FLOAT);
	g_fwGrenadeThrow   = CreateMultiForward("reze_fw_grenade_throw",   ET_IGNORE,   FP_CELL, FP_CELL, FP_CELL, FP_CELL);
	g_fwGrenadeExplode = CreateMultiForward("reze_fw_grenade_explode", ET_CONTINUE, FP_CELL, FP_CELL, FP_CELL, FP_ARRAY);

	// Combat & Knockback v2 ReAPI hooks
	RegisterHookChain(RG_CBasePlayer_TraceAttack,       "HC_TraceAttack_Pre",       false);
	RegisterHookChain(RG_CBasePlayer_TakeDamage,        "HC_TakeDamage_Pre",        false);
	RegisterHookChain(RG_CBasePlayer_TakeDamage,        "HC_TakeDamage_Post",       true);
	RegisterHookChain(RG_CBasePlayer_TakeDamageImpulse, "HC_TakeDamageImpulse_Pre", false);
	RegisterHookChain(RG_CBasePlayer_Killed,            "HC_PlayerKilled_Post",     true);
	RegisterHookChain(RG_CBasePlayer_Blind,             "HC_PlayerBlind_Pre",       false);

	// Custom Grenade ReAPI hooks
	RegisterHookChain(RG_ThrowHeGrenade,                "HC_ThrowHeGrenade_Post",   true);
	RegisterHookChain(RG_ThrowFlashbang,                "HC_ThrowFlashbang_Post",   true);
	RegisterHookChain(RG_ThrowSmokeGrenade,             "HC_ThrowSmoke_Post",       true);
	RegisterHookChain(RG_CGrenade_ExplodeHeGrenade,     "HC_ExplodeHe_Pre",         false);
	RegisterHookChain(RG_CGrenade_ExplodeFlashbang,     "HC_ExplodeFlash_Pre",      false);
	RegisterHookChain(RG_CGrenade_ExplodeSmokeGrenade,  "HC_ExplodeSmoke_Pre",      false);

	// Initialize state & load configuration
	for (new i = 1; i <= MAX_PLAYERS; i++)
	{
		ResetPlayerCombatState(i);
	}

	InitDefaultWeaponKB();
	LoadCombatConfig();
}

public plugin_end()
{
	if (g_aGrenades != Invalid_Array)
	{
		ArrayDestroy(g_aGrenades);
		g_aGrenades = Invalid_Array;
	}
	if (g_tGrenadeKeyMap != Invalid_Trie)
	{
		TrieDestroy(g_tGrenadeKeyMap);
		g_tGrenadeKeyMap = Invalid_Trie;
	}
}

public client_putinserver(id)
{
	ResetPlayerCombatState(id);
}

public client_disconnected(id)
{
	ResetPlayerCombatState(id);
	for (new i = 1; i <= MAX_PLAYERS; i++)
	{
		g_flDamageTo[i][id] = 0.0;
	}
}

/**
 * ============================================================================
 * ReZE Core & Config Forwards
 * ============================================================================
 */

public reze_fw_config_reloaded(revision)
{
	#pragma unused revision
	LoadCombatConfig();
}

public reze_fw_round_start(round_num)
{
	#pragma unused round_num

	for (new i = 1; i <= MAX_PLAYERS; i++)
	{
		// Preserve custom grenade slot bindings applied during CBasePlayer::Spawn inside RestartRound
		ResetPlayerCombatState(i, false);
	}
}

public reze_fw_player_spawn_post(id, RezeTeam:team)
{
	if (!reze_is_valid_player(id))
	{
		return;
	}

	if (team == REZE_TEAM_HUMAN && g_flSpawnGrace > 0.0)
	{
		g_flInfectGraceUntil[id] = get_gametime() + g_flSpawnGrace;
	}
	else if (team == REZE_TEAM_ZOMBIE)
	{
		g_flInfectGraceUntil[id] = 0.0;
	}
}

public reze_fw_infect_pre(victim, attacker, RezeInfectReason:reason)
{
	if (!reze_is_valid_player(victim))
	{
		return REZE_CONTINUE;
	}

	if (reason == REZE_INFECT_CLAW && reze_is_valid_player(attacker) && (get_entvar(attacker, var_flags) & FL_FROZEN))
	{
		return REZE_SUPERCEDE;
	}

	if ((reason == REZE_INFECT_CLAW || reason == REZE_INFECT_GRENADE) && g_flInfectGraceUntil[victim] > get_gametime())
	{
		return REZE_SUPERCEDE;
	}

	return REZE_CONTINUE;
}

public reze_fw_infect_post(victim, attacker, RezeInfectReason:reason)
{
	#pragma unused reason

	if (!reze_is_valid_player(victim))
	{
		return;
	}

	// Emit infection assist if another attacker contributed significant damage
	if (reze_is_valid_player(attacker) && attacker != victim)
	{
		new assister = FindAssister(victim, attacker, g_flAssistMinRatio);
		if (assister > 0)
		{
			new ret;
			ExecuteForward(g_fwAssist, ret, assister, attacker, victim, g_flDamageTo[assister][victim]);
		}
	}

	// Clear damage dealt to newly infected player & clear human grenade slot bindings
	for (new i = 1; i <= MAX_PLAYERS; i++)
	{
		g_flDamageTo[i][victim] = 0.0;
	}
	g_flInfectGraceUntil[victim] = 0.0;
	ClearPlayerGrenades(victim);
}

public reze_fw_humanize_post(id, RezeHumanReason:reason)
{
	if (!reze_is_valid_player(id))
	{
		return;
	}

	if (reason == REZE_HUMAN_SPAWN)
	{
		if (g_flSpawnGrace > 0.0)
		{
			g_flInfectGraceUntil[id] = get_gametime() + g_flSpawnGrace;
		}
	}
	else if (g_flHumanizeGrace > 0.0)
	{
		g_flInfectGraceUntil[id] = get_gametime() + g_flHumanizeGrace;
	}

	for (new i = 1; i <= MAX_PLAYERS; i++)
	{
		g_flDamageTo[i][id] = 0.0;
	}

	if (reason != REZE_HUMAN_SPAWN)
	{
		ClearPlayerGrenades(id);
	}
}

/**
 * ============================================================================
 * Combat, Knockback v2 & Infection ReAPI Hooks
 * ============================================================================
 */

public HC_TraceAttack_Pre(const victim, attacker, Float:flDamage, Float:vecDir[3], tracehandle, bitsDamageType)
{
	#pragma unused flDamage, tracehandle, bitsDamageType

	if (reze_is_valid_player(victim) && reze_is_valid_player(attacker))
	{
		g_vecLastTraceDir[victim][0] = vecDir[0];
		g_vecLastTraceDir[victim][1] = vecDir[1];
		g_vecLastTraceDir[victim][2] = vecDir[2];
		g_flLastTraceTime[victim]    = get_gametime();
		g_iLastTraceAttacker[victim] = attacker;
	}

	return HC_CONTINUE;
}

public HC_TakeDamage_Pre(const victim, inflictor, attacker, Float:flDamage, bitsDamageType)
{
	if (!reze_is_valid_player(victim) || !is_user_alive(victim))
	{
		return HC_CONTINUE;
	}

	if (!reze_is_valid_player(attacker) || attacker == victim)
	{
		return HC_CONTINUE;
	}

	// Suppress PvP damage prior to active infection round
	if (g_bBlockPreActiveDmg)
	{
		new RezeGameState:gameState = reze_get_game_state();
		if (gameState == REZE_STATE_WAITING || gameState == REZE_STATE_WARMUP || gameState == REZE_STATE_COUNTDOWN)
		{
			SetHookChainReturn(ATYPE_INTEGER, 0);
			return HC_SUPERCEDE;
		}
	}

	new RezeTeam:victimTeam   = reze_get_player_team(victim);
	new RezeTeam:attackerTeam = reze_get_player_team(attacker);

	// Suppress same-team friendly fire
	if (g_bBlockFriendlyFire && victimTeam != REZE_TEAM_NONE && victimTeam == attackerTeam)
	{
		SetHookChainReturn(ATYPE_INTEGER, 0);
		return HC_SUPERCEDE;
	}

	// Zombie -> Human melee / infection handling
	if (attackerTeam == REZE_TEAM_ZOMBIE && victimTeam == REZE_TEAM_HUMAN)
	{
		// Frozen zombies (e.g. First-Zombie in_place_freeze or Frost Grenade) cannot damage or infect humans
		if (get_entvar(attacker, var_flags) & FL_FROZEN)
		{
			SetHookChainReturn(ATYPE_INTEGER, 0);
			return HC_SUPERCEDE;
		}

		new Float:flScaledDmg = ScaleCombatDamage(attacker, victim, flDamage);

		// Nemesis / Boss kills humans instead of infecting when configured
		if (g_bBossKillsHuman && reze_is_boss(attacker))
		{
			SetHookChainArg(4, ATYPE_FLOAT, flScaledDmg);
			return HC_CONTINUE;
		}

		// Optional last-human lethal kill mode
		if (g_bLastHumanKill && reze_get_alive_humans() <= 1)
		{
			SetHookChainArg(4, ATYPE_FLOAT, flScaledDmg);
			return HC_CONTINUE;
		}

		// Anti-re-infection grace window
		if (g_flInfectGraceUntil[victim] > get_gametime())
		{
			SetHookChainReturn(ATYPE_INTEGER, 0);
			return HC_SUPERCEDE;
		}

		// Armor-breaks-first shield mode (only when victim genuinely has armor > 0; 0 armor = instant 1-slash infection)
		if (g_bArmorProtects)
		{
			new ArmorType:armorType;
			new iArmor = rg_get_user_armor(victim, armorType);
			if (iArmor > 0 && Float:get_entvar(victim, var_armorvalue) > 0.0)
			{
				new iDrain = (g_iArmorDrainFixed > 0)
					? g_iArmorDrainFixed
					: max(15, floatround(flScaledDmg * g_flArmorDrainMult));

				new iNewArmor = max(0, iArmor - iDrain);
				rg_set_user_armor(victim, iNewArmor, (iNewArmor > 0) ? armorType : ARMOR_NONE);

				EmitArmorShieldEffect(victim);

				// Record armor damage contribution for infection assists
				g_flRoundDamage[attacker] += float(iArmor - iNewArmor);
				g_flDamageTo[attacker][victim] += float(iArmor - iNewArmor);

				SetHookChainReturn(ATYPE_INTEGER, 0);
				return HC_SUPERCEDE;
			}
		}

		// Trigger infection and suppress raw claw damage
		reze_infect_player(victim, attacker, REZE_INFECT_CLAW);
		SetHookChainReturn(ATYPE_INTEGER, 0);
		return HC_SUPERCEDE;
	}

	// Human -> Zombie damage scaling via composable stat modifiers
	if (attackerTeam == REZE_TEAM_HUMAN && victimTeam == REZE_TEAM_ZOMBIE)
	{
		new Float:flScaled = ScaleCombatDamage(attacker, victim, flDamage);
		SetHookChainArg(4, ATYPE_FLOAT, flScaled);
		return HC_CONTINUE;
	}

	#pragma unused inflictor, bitsDamageType
	return HC_CONTINUE;
}

public HC_TakeDamage_Post(const victim, inflictor, attacker, Float:flDamage, bitsDamageType)
{
	if (GetHookChainReturn(ATYPE_INTEGER) == 0 || flDamage <= 0.0)
	{
		return HC_CONTINUE;
	}

	if (!reze_is_valid_player(victim) || !reze_is_valid_player(attacker) || attacker == victim)
	{
		return HC_CONTINUE;
	}

	new RezeTeam:victimTeam   = reze_get_player_team(victim);
	new RezeTeam:attackerTeam = reze_get_player_team(attacker);
	if (victimTeam == REZE_TEAM_NONE || attackerTeam == REZE_TEAM_NONE || victimTeam == attackerTeam)
	{
		return HC_CONTINUE;
	}

	new WeaponIdType:weaponId = ResolveAttackWeapon(attacker, inflictor, bitsDamageType);
	new hitgroup = get_member(victim, m_LastHitGroup);

	// Track per-round damage & per-victim damage for assists
	g_flRoundDamage[attacker] += flDamage;
	g_flDamageTo[attacker][victim] += flDamage;

	new ret;
	ExecuteForward(g_fwDamageDealt, ret, victim, attacker, weaponId, flDamage, hitgroup, bitsDamageType);

	// Knockback v2 for Human -> Zombie hits
	if (g_bKbEnabled && attackerTeam == REZE_TEAM_HUMAN && victimTeam == REZE_TEAM_ZOMBIE && is_user_alive(victim))
	{
		ProcessKnockbackV2(victim, attacker, weaponId, flDamage, hitgroup);
	}

	return HC_CONTINUE;
}

public HC_TakeDamageImpulse_Pre(const victim, attacker, Float:flKnockbackForce, Float:flVelModifier)
{
	#pragma unused flKnockbackForce, flVelModifier

	if (!reze_is_valid_player(victim) || !reze_is_valid_player(attacker))
	{
		return HC_CONTINUE;
	}

	if (reze_is_zombie(victim) && reze_is_human(attacker))
	{
		// Control vanilla CS pain shock cleanly and disable conflicting vanilla impulse when KB v2 is active
		if (g_bKbEnabled)
		{
			SetHookChainArg(3, ATYPE_FLOAT, 0.0);
		}
		SetHookChainArg(4, ATYPE_FLOAT, g_flPainShockMult);
	}

	return HC_CONTINUE;
}

public HC_PlayerKilled_Post(const victim, attacker, iGib)
{
	#pragma unused iGib

	if (!reze_is_valid_player(victim))
	{
		return HC_CONTINUE;
	}

	new assister = FindAssister(victim, attacker, g_flAssistMinRatio);
	if (assister > 0)
	{
		new ret;
		ExecuteForward(g_fwAssist, ret, assister, attacker, victim, g_flDamageTo[assister][victim]);
	}

	for (new i = 1; i <= MAX_PLAYERS; i++)
	{
		g_flDamageTo[i][victim] = 0.0;
	}

	return HC_CONTINUE;
}

public HC_PlayerBlind_Pre(const id, Float:flUntilTime, Float:flHoldTime, Float:flFadeTime, iAlpha)
{
	#pragma unused flUntilTime, flHoldTime, flFadeTime, iAlpha

	if (g_bBlockHumanFlash && reze_is_valid_player(id) && reze_is_human(id))
	{
		return HC_SUPERCEDE;
	}

	return HC_CONTINUE;
}

/**
 * ============================================================================
 * Knockback v2 Calculation & Safe Velocity Application
 * ============================================================================
 */

stock ProcessKnockbackV2(victim, attacker, WeaponIdType:weaponId, Float:flDamage, hitgroup)
{
	new iWpn = _:weaponId;
	new Float:flWpnKb = (iWpn >= 0 && iWpn < MAX_WEAPONS) ? g_flWeaponKB[iWpn] : 1.0;
	if (flWpnKb <= 0.0)
	{
		return;
	}

	new Float:flHitMult = (hitgroup >= 0 && hitgroup < sizeof(g_flHitgroupMult)) ? g_flHitgroupMult[hitgroup] : 1.0;

	new iFlags = get_entvar(victim, var_flags);
	new Float:flStanceMult = (iFlags & FL_DUCKING) ? g_flKbDuckMult : 1.0;
	new Float:flAirMult    = !(iFlags & FL_ONGROUND) ? g_flKbAirMult : 1.0;

	new Float:vecAttOrigin[3], Float:vecVicOrigin[3];
	get_entvar(attacker, var_origin, vecAttOrigin);
	get_entvar(victim,   var_origin, vecVicOrigin);

	new Float:flDist = ComputeDistance3D(vecAttOrigin, vecVicOrigin);
	new Float:flDistMult = ComputeDistanceFalloff(flDist);

	new Float:flKbDealt = GetSafeStat(attacker, REZE_STAT_KNOCKBACK_DEALT, 1.0);
	new Float:flKbTaken = GetSafeStat(victim,   REZE_STAT_KNOCKBACK_TAKEN, 1.0);

	new Float:flRefDmg = (g_flKbRefDamage > 0.001) ? g_flKbRefDamage : 25.0;
	new Float:flForce  = g_flKbBaseScale * flWpnKb * (flDamage / flRefDmg) * flHitMult * flStanceMult * flAirMult * flDistMult * flKbDealt * flKbTaken;

	// Allow addons to scale or cancel knockback via pre-forward
	new ret;
	ExecuteForward(g_fwKnockbackPre, ret, victim, attacker, weaponId, hitgroup, flForce);
	if (ret >= REZE_SUPERCEDE || flForce <= 0.0)
	{
		return;
	}

	new Float:vecDir[3];
	if (g_iLastTraceAttacker[victim] == attacker && (get_gametime() - g_flLastTraceTime[victim]) <= 0.05)
	{
		vecDir[0] = g_vecLastTraceDir[victim][0];
		vecDir[1] = g_vecLastTraceDir[victim][1];
		vecDir[2] = g_vecLastTraceDir[victim][2];
	}
	else
	{
		vecDir[0] = vecVicOrigin[0] - vecAttOrigin[0];
		vecDir[1] = vecVicOrigin[1] - vecAttOrigin[1];
		vecDir[2] = vecVicOrigin[2] - vecAttOrigin[2];
	}

	new Float:flZBoost = (iFlags & FL_ONGROUND) ? g_flKbZBoost : 0.0;
	ApplyKnockbackImpulse(victim, flForce, vecDir, flZBoost);
}

stock ApplyKnockbackImpulse(victim, Float:flForce, const Float:vecDir[3], Float:flZBoost)
{
	if (!reze_is_valid_player(victim) || !is_user_alive(victim) || flForce <= 0.0)
	{
		return;
	}

	new Float:vecNorm[3];
	new Float:flLen = floatsqroot(vecDir[0] * vecDir[0] + vecDir[1] * vecDir[1] + vecDir[2] * vecDir[2]);
	if (flLen > 0.0001)
	{
		vecNorm[0] = vecDir[0] / flLen;
		vecNorm[1] = vecDir[1] / flLen;
		vecNorm[2] = vecDir[2] / flLen;
	}
	else
	{
		return;
	}

	new Float:vecVel[3];
	get_entvar(victim, var_velocity, vecVel);

	vecVel[0] += vecNorm[0] * flForce;
	vecVel[1] += vecNorm[1] * flForce;
	vecVel[2] += vecNorm[2] * flForce + flZBoost;

	// Anti-stuck / ceiling-slam Z clamp and overall speed cap
	vecVel[2] = floatclamp(vecVel[2], -g_flKbMaxZVel, g_flKbMaxZVel);

	new Float:flSpeed = floatsqroot(vecVel[0] * vecVel[0] + vecVel[1] * vecVel[1] + vecVel[2] * vecVel[2]);
	if (flSpeed > g_flKbMaxVelocity && flSpeed > 0.0001)
	{
		new Float:flScale = g_flKbMaxVelocity / flSpeed;
		vecVel[0] *= flScale;
		vecVel[1] *= flScale;
		vecVel[2] *= flScale;
	}

	set_entvar(victim, var_velocity, vecVel);
}

stock Float:ComputeDistance3D(const Float:a[3], const Float:b[3])
{
	new Float:dx = a[0] - b[0];
	new Float:dy = a[1] - b[1];
	new Float:dz = a[2] - b[2];
	return floatsqroot(dx * dx + dy * dy + dz * dz);
}

stock Float:ComputeDistanceFalloff(Float:flDist)
{
	if (flDist <= g_flKbFalloffMin || g_flKbFalloffMax <= g_flKbFalloffMin)
	{
		return 1.0;
	}
	if (flDist >= g_flKbFalloffMax)
	{
		return g_flKbFalloffMinMul;
	}

	new Float:t = (flDist - g_flKbFalloffMin) / (g_flKbFalloffMax - g_flKbFalloffMin);
	return 1.0 + (g_flKbFalloffMinMul - 1.0) * t;
}

stock Float:ScaleCombatDamage(attacker, victim, Float:flDamage)
{
	new Float:flDealt = GetSafeStat(attacker, REZE_STAT_DAMAGE_DEALT, 1.0);
	new Float:flTaken = GetSafeStat(victim,   REZE_STAT_DAMAGE_TAKEN, 1.0);
	return floatmax(0.0, flDamage * flDealt * flTaken);
}

stock Float:GetSafeStat(id, RezeStatType:stat, Float:fallback)
{
	if (reze_has_module(REZE_LIB_CLASSES))
	{
		return reze_stat_get_effective(id, stat);
	}
	return fallback;
}

stock WeaponIdType:ResolveAttackWeapon(attacker, inflictor, bitsDamageType)
{
	if (inflictor == attacker)
	{
		new activeItem = get_member(attacker, m_pActiveItem);
		if (!is_nullent(activeItem))
		{
			return WeaponIdType:get_member(activeItem, m_iId);
		}
		return WEAPON_NONE;
	}

	if (bitsDamageType & (DMG_GRENADE | DMG_BLAST))
	{
		return WEAPON_HEGRENADE;
	}

	return WEAPON_NONE;
}

stock EmitArmorShieldEffect(victim)
{
	new Float:vecOrigin[3];
	get_entvar(victim, var_origin, vecOrigin);

	message_begin_f(MSG_PVS, SVC_TEMPENTITY, vecOrigin);
	write_byte(TE_SPARKS);
	write_coord_f(vecOrigin[0]);
	write_coord_f(vecOrigin[1]);
	write_coord_f(vecOrigin[2]);
	message_end();

	if (g_bHasArmorSound)
	{
		rh_emit_sound2(victim, 0, CHAN_BODY, ARMOR_HIT_SOUND, VOL_NORM, ATTN_NORM);
	}
}

stock FindAssister(victim, killer, Float:min_ratio)
{
	if (!reze_is_valid_player(victim))
	{
		return 0;
	}

	new Float:flMaxHp = GetSafeStat(victim, REZE_STAT_MAX_HEALTH, 0.0);
	if (flMaxHp <= 0.0)
	{
		flMaxHp = Float:get_entvar(victim, var_max_health);
	}
	if (flMaxHp <= 0.0)
	{
		flMaxHp = 100.0;
	}

	new Float:flThreshold = flMaxHp * floatmax(0.0, min_ratio);
	new bestId = 0;
	new Float:flBestDmg = 0.0;

	for (new i = 1; i <= MaxClients; i++)
	{
		if (i == killer || i == victim || !is_user_connected(i))
		{
			continue;
		}

		new Float:flDmg = g_flDamageTo[i][victim];
		if (flDmg > flBestDmg && flDmg >= flThreshold)
		{
			flBestDmg = flDmg;
			bestId = i;
		}
	}

	return bestId;
}

/**
 * ============================================================================
 * Pluggable Custom Grenade Framework
 * ============================================================================
 */

public HC_ThrowHeGrenade_Post(const index, Float:vecStart[3], Float:vecVelocity[3], Float:time, const team, const usEvent)
{
	#pragma unused vecStart, vecVelocity, time, team, usEvent

	new ent = GetHookChainReturn(ATYPE_INTEGER);
	HandleGrenadeThrown(index, ent, REZE_GRENADE_HE);
	return HC_CONTINUE;
}

public HC_ThrowFlashbang_Post(const index, Float:vecStart[3], Float:vecVelocity[3], Float:time)
{
	#pragma unused vecStart, vecVelocity, time

	new ent = GetHookChainReturn(ATYPE_INTEGER);
	HandleGrenadeThrown(index, ent, REZE_GRENADE_FLASH);
	return HC_CONTINUE;
}

public HC_ThrowSmoke_Post(const index, Float:vecStart[3], Float:vecVelocity[3], Float:time, const usEvent)
{
	#pragma unused vecStart, vecVelocity, time, usEvent

	new ent = GetHookChainReturn(ATYPE_INTEGER);
	HandleGrenadeThrown(index, ent, REZE_GRENADE_SMOKE);
	return HC_CONTINUE;
}

stock HandleGrenadeThrown(id, ent, RezeGrenadeSlot:slot)
{
	if (!reze_is_valid_player(id) || is_nullent(ent))
	{
		return;
	}

	new gid = g_iPlayerGrenade[id][slot];
	if (!IsValidGrenadeId(gid))
	{
		return;
	}

	// Tag grenade entity with 1-based ID in var_iuser4
	set_entvar(ent, var_iuser4, gid + 1);

	new eGren[GrenadeDef];
	ArrayGetArray(g_aGrenades, gid, eGren);

	// Optional glow shell
	if (eGren[Gren_GlowRGB][0] != 0 || eGren[Gren_GlowRGB][1] != 0 || eGren[Gren_GlowRGB][2] != 0)
	{
		new Float:vecGlow[3];
		vecGlow[0] = float(eGren[Gren_GlowRGB][0]);
		vecGlow[1] = float(eGren[Gren_GlowRGB][1]);
		vecGlow[2] = float(eGren[Gren_GlowRGB][2]);
		set_entvar(ent, var_renderfx, kRenderFxGlowShell);
		set_entvar(ent, var_rendermode, kRenderNormal);
		set_entvar(ent, var_renderamt, 16.0);
		set_entvar(ent, var_rendercolor, vecGlow);
	}

	// Optional beam trail
	if (eGren[Gren_TrailRGB][0] != 0 || eGren[Gren_TrailRGB][1] != 0 || eGren[Gren_TrailRGB][2] != 0)
	{
		message_begin(MSG_BROADCAST, SVC_TEMPENTITY);
		write_byte(TE_BEAMFOLLOW);
		write_short(ent);
		write_short(g_iTrailSprite);
		write_byte(10); // life (1.0s)
		write_byte(6);  // width
		write_byte(clamp(eGren[Gren_TrailRGB][0], 0, 255));
		write_byte(clamp(eGren[Gren_TrailRGB][1], 0, 255));
		write_byte(clamp(eGren[Gren_TrailRGB][2], 0, 255));
		write_byte(200); // brightness
		message_end();
	}

	// Optional custom fuse time
	if (eGren[Gren_FuseTime] >= 0.0)
	{
		set_entvar(ent, var_dmgtime, get_gametime() + eGren[Gren_FuseTime]);
	}

	// Optional impact detonation
	if (eGren[Gren_DetonateOnImpact])
	{
		SetTouch(ent, "Grenade_ImpactTouch");
	}

	new ret;
	ExecuteForward(g_fwGrenadeThrow, ret, id, ent, gid, slot);
}

public Grenade_ImpactTouch(const ent, const other)
{
	if (is_nullent(ent))
	{
		return;
	}

	if (other == get_entvar(ent, var_owner))
	{
		return;
	}

	SetTouch(ent, "");
	new Float:flNow = get_gametime();
	set_entvar(ent, var_dmgtime, flNow);
	set_entvar(ent, var_nextthink, flNow + 0.001);
}

public HC_ExplodeHe_Pre(const this, tracehandle, const bitsDamageType)
{
	#pragma unused tracehandle, bitsDamageType
	return HandleGrenadeExplode(this);
}

public HC_ExplodeFlash_Pre(const this, tracehandle, const bitsDamageType)
{
	#pragma unused tracehandle, bitsDamageType
	return HandleGrenadeExplode(this);
}

public HC_ExplodeSmoke_Pre(const this)
{
	return HandleGrenadeExplode(this);
}

stock HandleGrenadeExplode(ent)
{
	new gid = GetEntityGrenadeId(ent);
	if (gid == REZE_INVALID_ID)
	{
		return HC_CONTINUE;
	}

	new owner = get_entvar(ent, var_owner);
	new Float:vecOrigin[3];
	get_entvar(ent, var_origin, vecOrigin);

	new ret;
	ExecuteForward(g_fwGrenadeExplode, ret, owner, ent, gid, PrepareArray(_:vecOrigin, 3, 0));

	if (ret >= REZE_SUPERCEDE)
	{
		set_entvar(ent, var_iuser4, 0);
		rg_remove_entity(ent);
		return HC_SUPERCEDE;
	}

	return HC_CONTINUE;
}

stock GetEntityGrenadeId(ent)
{
	if (is_nullent(ent))
	{
		return REZE_INVALID_ID;
	}

	new tag = get_entvar(ent, var_iuser4);
	if (tag <= 0)
	{
		return REZE_INVALID_ID;
	}

	new gid = tag - 1;
	return IsValidGrenadeId(gid) ? gid : REZE_INVALID_ID;
}

stock bool:IsValidGrenadeId(gid)
{
	return (g_aGrenades != Invalid_Array && gid >= 0 && gid < ArraySize(g_aGrenades));
}

stock ClearPlayerGrenades(id)
{
	for (new RezeGrenadeSlot:s = REZE_GRENADE_HE; s < REZE_GRENADE_SLOT_COUNT; s++)
	{
		g_iPlayerGrenade[id][s] = REZE_INVALID_ID;
	}
}

/**
 * ============================================================================
 * Configuration & Weapon Knockback Defaults
 * ============================================================================
 */

stock EnsureStorageInitialized()
{
	if (g_aGrenades == Invalid_Array)
	{
		g_aGrenades = ArrayCreate(GrenadeDef, 8);
	}
	if (g_tGrenadeKeyMap == Invalid_Trie)
	{
		g_tGrenadeKeyMap = TrieCreate();
	}
}

stock ResetPlayerCombatState(id, bool:clearGrenades = true)
{
	g_vecLastTraceDir[id][0] = 0.0;
	g_vecLastTraceDir[id][1] = 0.0;
	g_vecLastTraceDir[id][2] = 0.0;
	g_flLastTraceTime[id]    = 0.0;
	g_iLastTraceAttacker[id] = 0;

	g_flRoundDamage[id]      = 0.0;
	g_flInfectGraceUntil[id] = 0.0;

	for (new j = 1; j <= MAX_PLAYERS; j++)
	{
		g_flDamageTo[id][j] = 0.0;
	}

	if (clearGrenades)
	{
		ClearPlayerGrenades(id);
	}
}

stock InitDefaultWeaponKB()
{
	for (new i = 0; i < MAX_WEAPONS; i++)
	{
		g_flWeaponKB[i] = 1.0;
	}

	// Pistols
	g_flWeaponKB[_:WEAPON_GLOCK18]      = 1.00;
	g_flWeaponKB[_:WEAPON_USP]          = 1.05;
	g_flWeaponKB[_:WEAPON_P228]         = 1.05;
	g_flWeaponKB[_:WEAPON_FIVESEVEN]    = 1.05;
	g_flWeaponKB[_:WEAPON_ELITE]        = 1.15;
	g_flWeaponKB[_:WEAPON_DEAGLE]       = 1.65;

	// Shotguns
	g_flWeaponKB[_:WEAPON_M3]           = 2.40;
	g_flWeaponKB[_:WEAPON_XM1014]       = 2.10;

	// SMGs
	g_flWeaponKB[_:WEAPON_TMP]          = 1.15;
	g_flWeaponKB[_:WEAPON_MAC10]        = 1.15;
	g_flWeaponKB[_:WEAPON_MP5N]         = 1.25;
	g_flWeaponKB[_:WEAPON_UMP45]        = 1.30;
	g_flWeaponKB[_:WEAPON_P90]          = 1.35;

	// Rifles
	g_flWeaponKB[_:WEAPON_GALIL]        = 1.30;
	g_flWeaponKB[_:WEAPON_FAMAS]        = 1.30;
	g_flWeaponKB[_:WEAPON_M4A1]         = 1.40;
	g_flWeaponKB[_:WEAPON_AK47]         = 1.45;
	g_flWeaponKB[_:WEAPON_AUG]          = 1.40;
	g_flWeaponKB[_:WEAPON_SG552]        = 1.40;

	// Snipers & MG
	g_flWeaponKB[_:WEAPON_SCOUT]        = 1.80;
	g_flWeaponKB[_:WEAPON_AWP]          = 2.25;
	g_flWeaponKB[_:WEAPON_G3SG1]        = 1.55;
	g_flWeaponKB[_:WEAPON_SG550]        = 1.55;
	g_flWeaponKB[_:WEAPON_M249]         = 1.45;

	// Utility / Melee
	g_flWeaponKB[_:WEAPON_KNIFE]        = 0.60;
	g_flWeaponKB[_:WEAPON_HEGRENADE]    = 2.00;
}

stock LoadCombatConfig()
{
	if (reze_has_module(REZE_LIB_CONFIG))
	{
		// Knockback v2 settings
		g_bKbEnabled         = reze_cfg_get_bool("combat.knockback.enabled", true);
		g_flKbBaseScale      = reze_cfg_get_float("combat.knockback.base_scale", 140.0);
		g_flKbRefDamage      = floatmax(1.0, reze_cfg_get_float("combat.knockback.reference_damage", 25.0));
		g_flKbDuckMult       = reze_cfg_get_float("combat.knockback.duck_mult", 0.75);
		g_flKbAirMult        = reze_cfg_get_float("combat.knockback.airborne_mult", 1.20);
		g_flKbFalloffMin     = reze_cfg_get_float("combat.knockback.falloff_min_dist", 200.0);
		g_flKbFalloffMax     = reze_cfg_get_float("combat.knockback.falloff_max_dist", 1400.0);
		g_flKbFalloffMinMul  = floatclamp(reze_cfg_get_float("combat.knockback.falloff_min_mult", 0.35), 0.0, 2.0);
		g_flKbZBoost         = reze_cfg_get_float("combat.knockback.z_boost", 18.0);
		g_flKbMaxVelocity    = floatmax(100.0, reze_cfg_get_float("combat.knockback.max_velocity", 900.0));
		g_flKbMaxZVel        = floatmax(100.0, reze_cfg_get_float("combat.knockback.max_z_velocity", 420.0));
		g_flPainShockMult    = floatclamp(reze_cfg_get_float("combat.knockback.pain_shock", 0.85), 0.1, 1.0);

		g_flHitgroupMult[_:HITGROUP_GENERIC]  = reze_cfg_get_float("combat.knockback.hitgroup.generic",  1.00);
		g_flHitgroupMult[_:HITGROUP_HEAD]     = reze_cfg_get_float("combat.knockback.hitgroup.head",     1.35);
		g_flHitgroupMult[_:HITGROUP_CHEST]    = reze_cfg_get_float("combat.knockback.hitgroup.chest",    1.00);
		g_flHitgroupMult[_:HITGROUP_STOMACH]  = reze_cfg_get_float("combat.knockback.hitgroup.stomach",  1.00);
		new Float:flArm = reze_cfg_get_float("combat.knockback.hitgroup.arms", 0.85);
		new Float:flLeg = reze_cfg_get_float("combat.knockback.hitgroup.legs", 0.75);
		g_flHitgroupMult[_:HITGROUP_LEFTARM]  = flArm;
		g_flHitgroupMult[_:HITGROUP_RIGHTARM] = flArm;
		g_flHitgroupMult[_:HITGROUP_LEFTLEG]  = flLeg;
		g_flHitgroupMult[_:HITGROUP_RIGHTLEG] = flLeg;

		// Infection & damage settings
		g_bBlockFriendlyFire = reze_cfg_get_bool("combat.block_friendly_fire", true);
		g_bBlockPreActiveDmg = reze_cfg_get_bool("combat.block_pre_active_damage", true);
		g_bArmorProtects     = reze_cfg_get_bool("combat.infection.armor_protects", true);
		g_flArmorDrainMult   = floatmax(0.0, reze_cfg_get_float("combat.infection.armor_drain_mult", 1.0));
		g_iArmorDrainFixed   = max(0, reze_cfg_get_int("combat.infection.armor_drain_per_hit", 0));
		g_bBossKillsHuman    = reze_cfg_get_bool("combat.infection.boss_kills_human", true);
		g_bLastHumanKill     = reze_cfg_get_bool("combat.infection.last_human_kill", false);
		g_flSpawnGrace       = floatmax(0.0, reze_cfg_get_float("combat.infection.spawn_grace", 0.0));
		g_flHumanizeGrace    = floatmax(0.0, reze_cfg_get_float("combat.infection.humanize_grace", 3.0));
		g_flAssistMinRatio   = floatclamp(reze_cfg_get_float("combat.assist.min_ratio", 0.15), 0.01, 1.0);
		g_bBlockHumanFlash   = reze_cfg_get_bool("combat.grenades.block_human_flash", true);

		// Optional per-weapon knockback overrides in core/map JSON
		new JSON:jWpnKb = reze_cfg_get_json("combat.knockback.weapons");
		if (jWpnKb != Invalid_JSON)
		{
			if (json_is_object(jWpnKb))
			{
				ParseWeaponKbMap(jWpnKb);
			}
			json_free(jWpnKb);
		}
	}

	LoadWeaponKbFromWeaponsJson();
}

stock LoadWeaponKbFromWeaponsJson()
{
	new szConfigDir[REZE_MAX_PATH_LEN];
	new szFilePath[REZE_MAX_PATH_LEN * 2];
	get_configsdir(szConfigDir, charsmax(szConfigDir));
	formatex(szFilePath, charsmax(szFilePath), "%s/reze/weapons.json", szConfigDir);

	if (!file_exists(szFilePath))
	{
		return;
	}

	new JSON:jRoot = json_parse(szFilePath, true, true);
	if (jRoot == Invalid_JSON)
	{
		return;
	}

	if (json_is_object(jRoot))
	{
		// Support {"knockback": {"weapon_m4a1": 1.4, ...}} (and legacy alias "knockback_powers")
		if (json_object_has_value(jRoot, "knockback", JSONObject))
		{
			new JSON:jKb = json_object_get_value(jRoot, "knockback");
			if (jKb != Invalid_JSON)
			{
				ParseWeaponKbMap(jKb);
				json_free(jKb);
			}
		}
		else if (json_object_has_value(jRoot, "knockback_powers", JSONObject))
		{
			new JSON:jKb = json_object_get_value(jRoot, "knockback_powers");
			if (jKb != Invalid_JSON)
			{
				ParseWeaponKbMap(jKb);
				json_free(jKb);
			}
		}

		// Support {"primary": [{"weapon": "weapon_m4a1", "knockback": 1.4}, ...], "secondary": [...]}
		ParseWeaponArraySection(jRoot, "primary");
		ParseWeaponArraySection(jRoot, "secondary");
		ParseWeaponArraySection(jRoot, "primaries");
		ParseWeaponArraySection(jRoot, "secondaries");
		ParseWeaponArraySection(jRoot, "weapons");
	}

	json_free(jRoot);
}

stock ParseWeaponKbMap(const JSON:jObj)
{
	new count = json_object_get_count(jObj);
	new szKey[32];
	for (new i = 0; i < count; i++)
	{
		json_object_get_name(jObj, i, szKey, charsmax(szKey));
		if (json_object_has_value(jObj, szKey, JSONNumber))
		{
			new WeaponIdType:wpnId = ResolveWeaponIdByName(szKey);
			if (_:wpnId > 0 && _:wpnId < MAX_WEAPONS)
			{
				g_flWeaponKB[_:wpnId] = floatmax(0.0, json_object_get_real(jObj, szKey));
			}
		}
	}
}

stock ParseWeaponArraySection(const JSON:jRoot, const section[])
{
	if (!json_object_has_value(jRoot, section, JSONArray))
	{
		return;
	}

	new JSON:jArr = json_object_get_value(jRoot, section);
	if (jArr == Invalid_JSON)
	{
		return;
	}

	new count = json_array_get_count(jArr);
	new szWpn[32];
	for (new i = 0; i < count; i++)
	{
		new JSON:jItem = json_array_get_value(jArr, i);
		if (jItem == Invalid_JSON)
		{
			continue;
		}

		if (json_is_object(jItem))
		{
			szWpn[0] = EOS;
			if (json_object_has_value(jItem, "weapon", JSONString))
			{
				json_object_get_string(jItem, "weapon", szWpn, charsmax(szWpn));
			}
			else if (json_object_has_value(jItem, "classname", JSONString))
			{
				json_object_get_string(jItem, "classname", szWpn, charsmax(szWpn));
			}

			if (szWpn[0] != EOS && json_object_has_value(jItem, "knockback", JSONNumber))
			{
				new WeaponIdType:wpnId = ResolveWeaponIdByName(szWpn);
				if (_:wpnId > 0 && _:wpnId < MAX_WEAPONS)
				{
					g_flWeaponKB[_:wpnId] = floatmax(0.0, json_object_get_real(jItem, "knockback"));
				}
			}
		}

		json_free(jItem);
	}

	json_free(jArr);
}

stock WeaponIdType:ResolveWeaponIdByName(const name[])
{
	new szFull[40];
	if (containi(name, "weapon_") == 0)
	{
		copy(szFull, charsmax(szFull), name);
	}
	else
	{
		formatex(szFull, charsmax(szFull), "weapon_%s", name);
	}

	strtolower(szFull);
	return WeaponIdType:get_weaponid(szFull);
}

/**
 * ============================================================================
 * Native Implementations (100% matching src/include/reze_combat.inc)
 * ============================================================================
 */

public Float:Native_GetWeaponKB(plugin_id, num_params)
{
	#pragma unused plugin_id, num_params

	new WeaponIdType:wpnId = WeaponIdType:get_param(1);
	if (_:wpnId < 0 || _:wpnId >= MAX_WEAPONS)
	{
		return 1.0;
	}

	return g_flWeaponKB[_:wpnId];
}

public bool:Native_SetWeaponKB(plugin_id, num_params)
{
	#pragma unused plugin_id, num_params

	new WeaponIdType:wpnId = WeaponIdType:get_param(1);
	new Float:flPower = get_param_f(2);
	if (_:wpnId < 0 || _:wpnId >= MAX_WEAPONS || flPower < 0.0)
	{
		return false;
	}

	g_flWeaponKB[_:wpnId] = flPower;
	return true;
}

public Native_ApplyKnockback(plugin_id, num_params)
{
	#pragma unused plugin_id, num_params

	new victim = get_param(1);
	// attacker param (2) reserved for future hooks/attribution
	new Float:flForce = get_param_f(3);
	new Float:vecDir[3];
	get_array_f(4, vecDir, 3);
	new Float:flZBoost = get_param_f(5);

	ApplyKnockbackImpulse(victim, flForce, vecDir, flZBoost);
	return 1;
}

public Float:Native_GetRoundDamage(plugin_id, num_params)
{
	#pragma unused plugin_id, num_params

	new id = get_param(1);
	if (!reze_is_valid_player(id))
	{
		return 0.0;
	}

	return g_flRoundDamage[id];
}

public Float:Native_GetDamageTo(plugin_id, num_params)
{
	#pragma unused plugin_id, num_params

	new attacker = get_param(1);
	new victim   = get_param(2);
	if (!reze_is_valid_player(attacker) || !reze_is_valid_player(victim))
	{
		return 0.0;
	}

	return g_flDamageTo[attacker][victim];
}

public Native_GetTopDamager(plugin_id, num_params)
{
	#pragma unused plugin_id

	new bestId = 0;
	new Float:flBest = 0.0;

	for (new i = 1; i <= MaxClients; i++)
	{
		if (is_user_connected(i) && g_flRoundDamage[i] > flBest)
		{
			flBest = g_flRoundDamage[i];
			bestId = i;
		}
	}

	if (num_params >= 1)
	{
		set_float_byref(1, flBest);
	}

	return bestId;
}

public Native_GetAssister(plugin_id, num_params)
{
	#pragma unused plugin_id, num_params

	new victim = get_param(1);
	new killer = get_param(2);
	new Float:flMinRatio = get_param_f(3);

	return FindAssister(victim, killer, flMinRatio);
}

public bool:Native_HasInfectGrace(plugin_id, num_params)
{
	#pragma unused plugin_id, num_params

	new id = get_param(1);
	if (!reze_is_valid_player(id))
	{
		return false;
	}

	return (g_flInfectGraceUntil[id] > get_gametime());
}

public Native_SetInfectGrace(plugin_id, num_params)
{
	#pragma unused plugin_id, num_params

	new id = get_param(1);
	new Float:flDuration = get_param_f(2);
	if (!reze_is_valid_player(id))
	{
		return 0;
	}

	g_flInfectGraceUntil[id] = (flDuration > 0.0) ? (get_gametime() + flDuration) : 0.0;
	return 1;
}

public Native_GrenadeRegister(plugin_id, num_params)
{
	#pragma unused plugin_id, num_params

	EnsureStorageInitialized();

	new szKey[REZE_MAX_KEY_LEN], szName[REZE_MAX_NAME_LEN];
	get_string(1, szKey, charsmax(szKey));
	get_string(2, szName, charsmax(szName));
	new RezeGrenadeSlot:slot = RezeGrenadeSlot:get_param(3);

	if (szKey[0] == EOS || _:slot < 0 || _:slot >= _:REZE_GRENADE_SLOT_COUNT)
	{
		return REZE_INVALID_ID;
	}

	new eGren[GrenadeDef];
	copy(eGren[Gren_Key], charsmax(eGren[Gren_Key]), szKey);
	copy(eGren[Gren_Name], charsmax(eGren[Gren_Name]), (szName[0] != EOS) ? szName : szKey);
	eGren[Gren_Slot] = slot;
	get_array(4, eGren[Gren_TrailRGB], 3);
	get_array(5, eGren[Gren_GlowRGB], 3);
	eGren[Gren_FuseTime]         = get_param_f(6);
	eGren[Gren_DetonateOnImpact] = bool:get_param(7);

	new existingId;
	if (TrieGetCell(g_tGrenadeKeyMap, szKey, existingId))
	{
		ArraySetArray(g_aGrenades, existingId, eGren);
		return existingId;
	}

	new newId = ArraySize(g_aGrenades);
	ArrayPushArray(g_aGrenades, eGren);
	TrieSetCell(g_tGrenadeKeyMap, szKey, newId);
	return newId;
}

public Native_GrenadeFind(plugin_id, num_params)
{
	#pragma unused plugin_id, num_params

	if (g_tGrenadeKeyMap == Invalid_Trie)
	{
		return REZE_INVALID_ID;
	}

	new szKey[REZE_MAX_KEY_LEN];
	get_string(1, szKey, charsmax(szKey));

	new gid;
	if (TrieGetCell(g_tGrenadeKeyMap, szKey, gid))
	{
		return gid;
	}
	return REZE_INVALID_ID;
}

public bool:Native_GrenadeGive(plugin_id, num_params)
{
	#pragma unused plugin_id, num_params

	new id    = get_param(1);
	new gid   = get_param(2);
	new count = get_param(3);

	if (!reze_is_valid_player(id) || !is_user_alive(id) || !IsValidGrenadeId(gid) || count <= 0)
	{
		return false;
	}

	new eGren[GrenadeDef];
	ArrayGetArray(g_aGrenades, gid, eGren);

	new RezeGrenadeSlot:slot = eGren[Gren_Slot];
	g_iPlayerGrenade[id][slot] = gid;

	new szWeapon[24];
	new WeaponIdType:wpnId;
	switch (slot)
	{
		case REZE_GRENADE_HE:
		{
			copy(szWeapon, charsmax(szWeapon), "weapon_hegrenade");
			wpnId = WEAPON_HEGRENADE;
		}
		case REZE_GRENADE_FLASH:
		{
			copy(szWeapon, charsmax(szWeapon), "weapon_flashbang");
			wpnId = WEAPON_FLASHBANG;
		}
		case REZE_GRENADE_SMOKE:
		{
			copy(szWeapon, charsmax(szWeapon), "weapon_smokegrenade");
			wpnId = WEAPON_SMOKEGRENADE;
		}
		default:
		{
			return false;
		}
	}

	new iCurAmmo = rg_get_user_bpammo(id, wpnId);
	if (!rg_has_item_by_name(id, szWeapon))
	{
		rg_give_item(id, szWeapon, GT_APPEND);
	}
	rg_set_user_bpammo(id, wpnId, iCurAmmo + count);
	return true;
}

public Native_GrenadeGetPlayerType(plugin_id, num_params)
{
	#pragma unused plugin_id, num_params

	new id = get_param(1);
	new RezeGrenadeSlot:slot = RezeGrenadeSlot:get_param(2);

	if (!reze_is_valid_player(id) || _:slot < 0 || _:slot >= _:REZE_GRENADE_SLOT_COUNT)
	{
		return REZE_INVALID_ID;
	}

	return g_iPlayerGrenade[id][slot];
}

public bool:Native_GrenadeSetPlayerType(plugin_id, num_params)
{
	#pragma unused plugin_id, num_params

	new id = get_param(1);
	new RezeGrenadeSlot:slot = RezeGrenadeSlot:get_param(2);
	new gid = get_param(3);

	if (!reze_is_valid_player(id) || _:slot < 0 || _:slot >= _:REZE_GRENADE_SLOT_COUNT)
	{
		return false;
	}

	if (gid != REZE_INVALID_ID)
	{
		if (!IsValidGrenadeId(gid))
		{
			return false;
		}

		new eGren[GrenadeDef];
		ArrayGetArray(g_aGrenades, gid, eGren);
		if (eGren[Gren_Slot] != slot)
		{
			return false;
		}
	}

	g_iPlayerGrenade[id][slot] = gid;
	return true;
}

public Native_GrenadeGetEntityType(plugin_id, num_params)
{
	#pragma unused plugin_id, num_params

	new ent = get_param(1);
	return GetEntityGrenadeId(ent);
}

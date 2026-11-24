#include <amxmodx>
#include <amxmisc>
#include <json>
#include <reapi>
#include <reze>

#pragma semicolon 1

#define PLUGIN_NAME     "ReZE Addon: Weapons Loadout"
#define PLUGIN_AUTHOR   "ReZE Team"

#define MAX_PRIMARY_WEAPONS     24
#define MAX_SECONDARY_WEAPONS   12

enum WeaponPreset
{
	WP_NAME[32],
	WP_CLASS[32],
	WeaponIdType:WP_ID,
	WP_BPAMMO
};

// Loaded weapon presets (from configs/reze/weapons.json with safe fallback defaults)
new g_PrimaryList[MAX_PRIMARY_WEAPONS][WeaponPreset];
new g_iPrimaryCount;

new g_SecondaryList[MAX_SECONDARY_WEAPONS][WeaponPreset];
new g_iSecondaryCount;

// Config toggles
new bool:g_bInfiniteClip = false;
new bool:g_bInfiniteBpAmmo = true;
new bool:g_bAutoOpenOnSpawn = true;
new bool:g_bOneEquipPerRound = true;

// Per-player loadout preferences
new g_iSavedPrimary[MAX_PLAYERS + 1];
new g_iSavedSecondary[MAX_PLAYERS + 1];
new g_iPendingPrimary[MAX_PLAYERS + 1];
new bool:g_bHasSavedLoadout[MAX_PLAYERS + 1];
new bool:g_bAutoRebuy[MAX_PLAYERS + 1];
new bool:g_bEquippedThisRound[MAX_PLAYERS + 1];

new bool:g_bHasConfig;

public plugin_init()
{
	register_plugin(PLUGIN_NAME, REZE_VERSION_STR, PLUGIN_AUTHOR);

	register_clcmd("say /guns", "Cmd_GunsMenu");
	register_clcmd("say !guns", "Cmd_GunsMenu");
	register_clcmd("say_team /guns", "Cmd_GunsMenu");
	register_clcmd("reze_guns", "Cmd_GunsMenu");

	// Infinite clip ammo (bottomless magazine) on active firearm fire via CurWeapon event
	register_event("CurWeapon", "Ev_CurWeapon", "be", "1=1");

	// Infinite backpack ammo via ReAPI reload hooks (zero polling/ammo loops!)
	RegisterHookChain(RG_CBasePlayerWeapon_DefaultReload, "HC_WeaponReload_Post", .post = true);
	RegisterHookChain(RG_CBasePlayerWeapon_DefaultShotgunReload, "HC_ShotgunReload_Post", .post = true);

	for (new i = 1; i <= MAX_PLAYERS; i++)
	{
		ResetPlayerLoadoutState(i);
	}
}

public plugin_cfg()
{
	g_bHasConfig = reze_has_module(REZE_LIB_CONFIG);
	LoadConfig();
	LoadWeaponsJson();
}

public client_putinserver(id)
{
	ResetPlayerLoadoutState(id);
}

public client_disconnected(id)
{
	ResetPlayerLoadoutState(id);
}

ResetPlayerLoadoutState(id)
{
	g_iSavedPrimary[id] = -1;
	g_iSavedSecondary[id] = -1;
	g_iPendingPrimary[id] = -1;
	g_bHasSavedLoadout[id] = false;
	g_bAutoRebuy[id] = false;
	g_bEquippedThisRound[id] = false;
}

LoadConfig()
{
	if (!g_bHasConfig)
	{
		return;
	}

	g_bInfiniteClip = reze_cfg_get_bool("weapons.infinite_clip", false);
	g_bInfiniteBpAmmo = reze_cfg_get_bool("weapons.infinite_bpammo", true);
	g_bAutoOpenOnSpawn = reze_cfg_get_bool("weapons.auto_open_menu", true);
	g_bOneEquipPerRound = reze_cfg_get_bool("weapons.one_equip_per_round", true);
}

/**
 * Cross-plugin query used by ReZE Main Menu ("Buy Guns" item callback).
 * Returns 1 iff `id` is an alive Human who has not chosen guns yet this round.
 */
public RezeWeapons_CanChoose(id)
{
	if (!reze_is_valid_player(id) || !is_user_alive(id) || !reze_is_human(id))
	{
		return 0;
	}
	if (g_bOneEquipPerRound && g_bEquippedThisRound[id])
	{
		return 0;
	}
	return 1;
}

public reze_fw_config_reloaded(revision)
{
	#pragma unused revision
	g_bHasConfig = reze_has_module(REZE_LIB_CONFIG);
	LoadConfig();
	LoadWeaponsJson();
}

public reze_fw_round_start(round_num)
{
	#pragma unused round_num
	for (new i = 1; i <= MaxClients; i++)
	{
		g_bEquippedThisRound[i] = false;
	}
}

public reze_fw_player_spawn_post(id, RezeTeam:team)
{
	g_bEquippedThisRound[id] = false;

	if (team != REZE_TEAM_HUMAN || !is_user_alive(id))
	{
		return;
	}

	// Clear any leftover grenades from the previous round until the player chooses guns
	rg_remove_items_by_slot(id, GRENADE_SLOT, true);

	if (g_iPrimaryCount <= 0 || g_iSecondaryCount <= 0)
	{
		return;
	}

	// Bots automatically receive a clean human loadout
	if (is_user_bot(id))
	{
		EquipLoadout(id, random(g_iPrimaryCount), random(g_iSecondaryCount));
		return;
	}

	if (g_bAutoRebuy[id] && HasValidSavedLoadout(id))
	{
		new iPri = g_iSavedPrimary[id];
		new iSec = g_iSavedSecondary[id];
		EquipLoadout(id, iPri, iSec);
		client_print_color(
			id, print_team_blue,
			"^4[ReZE]^1 Auto-Rebuy equipped ^3%s^1 + ^3%s^1. Type ^4/guns^1 to change.",
			g_PrimaryList[iPri][WP_NAME], g_SecondaryList[iSec][WP_NAME]
		);
		return;
	}

	if (g_bAutoOpenOnSpawn)
	{
		OpenPrimaryMenu(id);
	}
}

public reze_fw_humanize_post(id, RezeHumanReason:reason)
{
	if (reason == REZE_HUMAN_SPAWN || !is_user_alive(id))
	{
		return;
	}

	g_bEquippedThisRound[id] = false;
	if (!is_user_bot(id) && g_iPrimaryCount > 0)
	{
		OpenPrimaryMenu(id);
	}
}

// ============================================================================
// Infinite Clip & Backpack Ammo (Event-Driven, Zero Polling/Loops!)
// ============================================================================

public Ev_CurWeapon(id)
{
	if (!g_bInfiniteClip && !g_bInfiniteBpAmmo)
	{
		return;
	}

	if (!reze_is_valid_player(id) || !is_user_alive(id) || !reze_is_human(id))
	{
		return;
	}

	new WeaponIdType:iWid = WeaponIdType:read_data(2);
	if (!IsFirearmWeaponId(iWid))
	{
		return;
	}

	if (g_bInfiniteClip)
	{
		new iClip = read_data(3);
		new iMaxClip = rg_get_weapon_info(iWid, WI_GUN_CLIP_SIZE);
		if (iMaxClip > 0 && iClip < iMaxClip)
		{
			new iActiveEnt = get_member(id, m_pActiveItem);
			if (!is_nullent(iActiveEnt) && WeaponIdType:get_member(iActiveEnt, m_iId) == iWid)
			{
				set_member(iActiveEnt, m_Weapon_iClip, iMaxClip);
			}
		}
	}

	if (g_bInfiniteBpAmmo)
	{
		new iMaxRounds = rg_get_weapon_info(iWid, WI_MAX_ROUNDS);
		if (iMaxRounds <= 0)
		{
			iMaxRounds = 200;
		}
		if (rg_get_user_bpammo(id, iWid) < iMaxRounds)
		{
			rg_set_user_bpammo(id, iWid, iMaxRounds);
		}
	}
}

public HC_WeaponReload_Post(const ent, iClipSize, iAnim, Float:fDelay)
{
	#pragma unused iClipSize, iAnim, fDelay
	if (!g_bInfiniteBpAmmo || is_nullent(ent))
	{
		return HC_CONTINUE;
	}

	RefillWeaponBpAmmo(ent);
	return HC_CONTINUE;
}

public HC_ShotgunReload_Post(const ent, iAnim, iStartAnim, Float:fDelay, Float:fStartDelay, const pszReloadSound1[], const pszReloadSound2[])
{
	#pragma unused iAnim, iStartAnim, fDelay, fStartDelay, pszReloadSound1, pszReloadSound2
	if (!g_bInfiniteBpAmmo || is_nullent(ent))
	{
		return HC_CONTINUE;
	}

	RefillWeaponBpAmmo(ent);
	return HC_CONTINUE;
}

RefillWeaponBpAmmo(const ent)
{
	new id = get_member(ent, m_pPlayer);
	if (!reze_is_valid_player(id) || !is_user_alive(id) || !reze_is_human(id))
	{
		return;
	}

	new WeaponIdType:iWid = WeaponIdType:get_member(ent, m_iId);
	if (!IsFirearmWeaponId(iWid))
	{
		return;
	}

	new iMaxRounds = rg_get_weapon_info(iWid, WI_MAX_ROUNDS);
	if (iMaxRounds <= 0)
	{
		iMaxRounds = 200;
	}

	rg_set_user_bpammo(id, iWid, iMaxRounds);
}

bool:IsFirearmWeaponId(WeaponIdType:iWid)
{
	if (iWid <= WEAPON_NONE || iWid == WEAPON_KNIFE || iWid == WEAPON_HEGRENADE || iWid == WEAPON_FLASHBANG || iWid == WEAPON_SMOKEGRENADE || iWid == WEAPON_C4)
	{
		return false;
	}
	return true;
}

bool:HasValidSavedLoadout(id)
{
	return (g_bHasSavedLoadout[id]
		&& 0 <= g_iSavedPrimary[id] < g_iPrimaryCount
		&& 0 <= g_iSavedSecondary[id] < g_iSecondaryCount);
}

// ============================================================================
// Loadout Menu (/guns)
// ============================================================================

public Cmd_GunsMenu(id)
{
	if (!is_user_connected(id))
	{
		return PLUGIN_HANDLED;
	}

	if (!is_user_alive(id) || !reze_is_human(id))
	{
		client_print_color(id, print_team_default, "^4[ReZE]^1 Only alive Humans can open the Weapon Loadout menu.");
		return PLUGIN_HANDLED;
	}

	// Always allow toggling Auto-Rebuy even if already equipped this round
	if (g_bOneEquipPerRound && g_bEquippedThisRound[id])
	{
		if (HasValidSavedLoadout(id))
		{
			g_bAutoRebuy[id] = !g_bAutoRebuy[id];
			client_print_color(
				id, print_team_default,
				"^4[ReZE]^1 You already equipped weapons this round. Auto-Rebuy toggled ^3%s^1 for next spawn.",
				g_bAutoRebuy[id] ? "ON" : "OFF"
			);
		}
		else
		{
			client_print_color(id, print_team_default, "^4[ReZE]^1 You already equipped weapons this round.");
		}
		return PLUGIN_HANDLED;
	}

	OpenPrimaryMenu(id);
	return PLUGIN_HANDLED;
}

OpenPrimaryMenu(id)
{
	new hMenu = menu_create("\yReZE Weapon Loadout \w- Primary", "Menu_PrimaryHandler");

	new szItem[64], szIdx[12];
	if (HasValidSavedLoadout(id))
	{
		new iSavedP = g_iSavedPrimary[id];
		new iSavedS = g_iSavedSecondary[id];
		formatex(szItem, charsmax(szItem), "\yPrevious: %s + %s", g_PrimaryList[iSavedP][WP_NAME], g_SecondaryList[iSavedS][WP_NAME]);
		menu_additem(hMenu, szItem, "prev");

		formatex(szItem, charsmax(szItem), "Auto-Rebuy on Spawn: %s^n", g_bAutoRebuy[id] ? "\yON" : "\rOFF");
		menu_additem(hMenu, szItem, "toggle_rebuy");
	}

	for (new i = 0; i < g_iPrimaryCount; i++)
	{
		num_to_str(i, szIdx, charsmax(szIdx));
		menu_additem(hMenu, g_PrimaryList[i][WP_NAME], szIdx);
	}

	menu_display(id, hMenu);
}

public Menu_PrimaryHandler(id, hMenu, item)
{
	if (item == MENU_EXIT || !is_user_connected(id))
	{
		menu_destroy(hMenu);
		return PLUGIN_HANDLED;
	}

	new szInfo[16], iAccess, iCallback;
	menu_item_getinfo(hMenu, item, iAccess, szInfo, charsmax(szInfo), _, _, iCallback);
	menu_destroy(hMenu);

	if (!is_user_alive(id) || !reze_is_human(id))
	{
		return PLUGIN_HANDLED;
	}

	if (equal(szInfo, "toggle_rebuy"))
	{
		if (HasValidSavedLoadout(id))
		{
			g_bAutoRebuy[id] = !g_bAutoRebuy[id];
			client_print_color(id, print_team_default, "^4[ReZE]^1 Auto-Rebuy is now ^3%s^1.", g_bAutoRebuy[id] ? "ON" : "OFF");
		}
		OpenPrimaryMenu(id);
		return PLUGIN_HANDLED;
	}

	if (equal(szInfo, "prev"))
	{
		if (HasValidSavedLoadout(id))
		{
			EquipLoadout(id, g_iSavedPrimary[id], g_iSavedSecondary[id]);
		}
		else
		{
			OpenPrimaryMenu(id);
		}
		return PLUGIN_HANDLED;
	}

	new iChoice = str_to_num(szInfo);
	if (0 <= iChoice < g_iPrimaryCount)
	{
		g_iPendingPrimary[id] = iChoice;
		OpenSecondaryMenu(id);
	}

	return PLUGIN_HANDLED;
}

OpenSecondaryMenu(id)
{
	new hMenu = menu_create("\yReZE Weapon Loadout \w- Secondary", "Menu_SecondaryHandler");

	new szIdx[12];
	for (new i = 0; i < g_iSecondaryCount; i++)
	{
		num_to_str(i, szIdx, charsmax(szIdx));
		menu_additem(hMenu, g_SecondaryList[i][WP_NAME], szIdx);
	}

	menu_display(id, hMenu);
}

public Menu_SecondaryHandler(id, hMenu, item)
{
	if (item == MENU_EXIT || !is_user_connected(id))
	{
		menu_destroy(hMenu);
		return PLUGIN_HANDLED;
	}

	new szInfo[16], iAccess, iCallback;
	menu_item_getinfo(hMenu, item, iAccess, szInfo, charsmax(szInfo), _, _, iCallback);
	menu_destroy(hMenu);

	if (!is_user_alive(id) || !reze_is_human(id))
	{
		return PLUGIN_HANDLED;
	}

	new iSec = str_to_num(szInfo);
	new iPri = g_iPendingPrimary[id];
	if (0 <= iPri < g_iPrimaryCount && 0 <= iSec < g_iSecondaryCount)
	{
		g_iSavedPrimary[id] = iPri;
		g_iSavedSecondary[id] = iSec;
		g_bHasSavedLoadout[id] = true;
		EquipLoadout(id, iPri, iSec);
	}

	return PLUGIN_HANDLED;
}

EquipLoadout(id, primaryIdx, secondaryIdx)
{
	if (!is_user_alive(id) || !reze_is_human(id))
	{
		return;
	}

	if (0 <= primaryIdx < g_iPrimaryCount)
	{
		rg_remove_items_by_slot(id, PRIMARY_WEAPON_SLOT);
		rg_give_item(id, g_PrimaryList[primaryIdx][WP_CLASS], GT_REPLACE);
		if (g_PrimaryList[primaryIdx][WP_ID] > WEAPON_NONE)
		{
			rg_set_user_bpammo(id, g_PrimaryList[primaryIdx][WP_ID], g_PrimaryList[primaryIdx][WP_BPAMMO]);
		}
	}

	if (0 <= secondaryIdx < g_iSecondaryCount)
	{
		rg_remove_items_by_slot(id, PISTOL_SLOT);
		rg_give_item(id, g_SecondaryList[secondaryIdx][WP_CLASS], GT_REPLACE);
		if (g_SecondaryList[secondaryIdx][WP_ID] > WEAPON_NONE)
		{
			rg_set_user_bpammo(id, g_SecondaryList[secondaryIdx][WP_ID], g_SecondaryList[secondaryIdx][WP_BPAMMO]);
		}
	}

	// Bind and grant EXACTLY 1 Fire Nade (Napalm HE) + EXACTLY 1 Freezing Nade (Frost Flashbang).
	// Critical: use GT_APPEND (NOT GT_REPLACE!) because HE and Flashbang share GRENADE_SLOT (slot 4),
	// so GT_REPLACE on weapon_flashbang would strip weapon_hegrenade!
	rg_remove_items_by_slot(id, GRENADE_SLOT, true);
	if (reze_has_module(REZE_LIB_COMBAT))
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

	g_bEquippedThisRound[id] = true;
}

// ============================================================================
// JSON Weapon Loader (configs/reze/weapons.json + Safe Fallback Defaults)
// ============================================================================

LoadWeaponsJson()
{
	g_iPrimaryCount = 0;
	g_iSecondaryCount = 0;

	new szPath[REZE_MAX_PATH_LEN];
	get_configsdir(szPath, charsmax(szPath));
	add(szPath, charsmax(szPath), "/reze/weapons.json");

	if (file_exists(szPath))
	{
		new JSON:hRoot = json_parse(szPath, true, true);
		if (json_is_object(hRoot))
		{
			ParseWeaponArray(hRoot, "primary", true);
			ParseWeaponArray(hRoot, "secondary", false);

			// Also tolerate nested "loadout.primary" / "loadout.secondary" schema
			if (g_iPrimaryCount == 0 && json_object_has_value(hRoot, "loadout", JSONObject))
			{
				new JSON:hLoadout = json_object_get_value(hRoot, "loadout");
				if (json_is_object(hLoadout))
				{
					ParseWeaponArray(hLoadout, "primary", true);
					ParseWeaponArray(hLoadout, "secondary", false);
				}
				json_free(hLoadout);
			}
		}
		if (hRoot != Invalid_JSON)
		{
			json_free(hRoot);
		}
	}

	if (g_iPrimaryCount == 0)
	{
		AddDefaultPrimary("M4A1 Carbine", "weapon_m4a1", 200);
		AddDefaultPrimary("AK-47", "weapon_ak47", 200);
		AddDefaultPrimary("P90", "weapon_p90", 200);
		AddDefaultPrimary("MP5 Navy", "weapon_mp5navy", 200);
		AddDefaultPrimary("M249 Para", "weapon_m249", 200);
		AddDefaultPrimary("XM1014 Auto-Shotgun", "weapon_xm1014", 64);
		AddDefaultPrimary("FAMAS", "weapon_famas", 200);
		AddDefaultPrimary("Galil", "weapon_galil", 200);
		AddDefaultPrimary("AUG", "weapon_aug", 200);
		AddDefaultPrimary("SG-552", "weapon_sg552", 200);
		AddDefaultPrimary("AWP", "weapon_awp", 60);
	}

	if (g_iSecondaryCount == 0)
	{
		AddDefaultSecondary("Desert Eagle", "weapon_deagle", 70);
		AddDefaultSecondary("USP .45", "weapon_usp", 100);
		AddDefaultSecondary("Glock-18", "weapon_glock18", 120);
		AddDefaultSecondary("Dual Elites", "weapon_elite", 120);
		AddDefaultSecondary("Five-SeveN", "weapon_fiveseven", 100);
	}
}

ParseWeaponArray(JSON:hObj, const key[], bool:bPrimary)
{
	if (!json_object_has_value(hObj, key, JSONArray))
	{
		return;
	}

	new JSON:hArr = json_object_get_value(hObj, key);
	if (!json_is_array(hArr))
	{
		if (hArr != Invalid_JSON)
		{
			json_free(hArr);
		}
		return;
	}

	new iLen = json_array_get_count(hArr);
	new szClass[32], szName[32], iBpAmmo;

	for (new i = 0; i < iLen; i++)
	{
		new JSON:hEntry = json_array_get_value(hArr, i);
		if (json_is_object(hEntry))
		{
			szClass[0] = EOS;
			szName[0] = EOS;
			iBpAmmo = 0;

			if (json_object_has_value(hEntry, "classname", JSONString))
			{
				json_object_get_string(hEntry, "classname", szClass, charsmax(szClass));
			}
			else if (json_object_has_value(hEntry, "weapon", JSONString))
			{
				json_object_get_string(hEntry, "weapon", szClass, charsmax(szClass));
			}
			else if (json_object_has_value(hEntry, "entity", JSONString))
			{
				json_object_get_string(hEntry, "entity", szClass, charsmax(szClass));
			}

			if (json_object_has_value(hEntry, "name", JSONString))
			{
				json_object_get_string(hEntry, "name", szName, charsmax(szName));
			}
			else
			{
				copy(szName, charsmax(szName), szClass);
			}

			if (json_object_has_value(hEntry, "bpammo", JSONNumber))
			{
				iBpAmmo = json_object_get_number(hEntry, "bpammo");
			}

			if (szClass[0])
			{
				if (bPrimary)
				{
					AddDefaultPrimary(szName, szClass, iBpAmmo);
				}
				else
				{
					AddDefaultSecondary(szName, szClass, iBpAmmo);
				}
			}
		}
		if (hEntry != Invalid_JSON)
		{
			json_free(hEntry);
		}
	}

	json_free(hArr);
}

AddDefaultPrimary(const name[], const classname[], bpammo)
{
	if (g_iPrimaryCount >= MAX_PRIMARY_WEAPONS)
	{
		return;
	}

	new WeaponIdType:iWid = WeaponIdType:rg_get_weapon_info(classname, WI_ID);
	if (iWid <= WEAPON_NONE)
	{
		return;
	}

	new iAmmo = (bpammo > 0) ? bpammo : rg_get_weapon_info(iWid, WI_MAX_ROUNDS);
	if (iAmmo <= 0)
	{
		iAmmo = 200;
	}

	copy(g_PrimaryList[g_iPrimaryCount][WP_NAME], 31, name);
	copy(g_PrimaryList[g_iPrimaryCount][WP_CLASS], 31, classname);
	g_PrimaryList[g_iPrimaryCount][WP_ID] = iWid;
	g_PrimaryList[g_iPrimaryCount][WP_BPAMMO] = iAmmo;
	g_iPrimaryCount++;
}

AddDefaultSecondary(const name[], const classname[], bpammo)
{
	if (g_iSecondaryCount >= MAX_SECONDARY_WEAPONS)
	{
		return;
	}

	new WeaponIdType:iWid = WeaponIdType:rg_get_weapon_info(classname, WI_ID);
	if (iWid <= WEAPON_NONE)
	{
		return;
	}

	new iAmmo = (bpammo > 0) ? bpammo : rg_get_weapon_info(iWid, WI_MAX_ROUNDS);
	if (iAmmo <= 0)
	{
		iAmmo = 100;
	}

	copy(g_SecondaryList[g_iSecondaryCount][WP_NAME], 31, name);
	copy(g_SecondaryList[g_iSecondaryCount][WP_CLASS], 31, classname);
	g_SecondaryList[g_iSecondaryCount][WP_ID] = iWid;
	g_SecondaryList[g_iSecondaryCount][WP_BPAMMO] = iAmmo;
	g_iSecondaryCount++;
}

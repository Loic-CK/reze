#include <amxmodx>
#include <amxmisc>
#include <json>
#include <reze_const>
#include <reze_core>
#include <reze_config>
#include <reze_economy>
#include <reze_shop>

#pragma semicolon 1

/**
 * ============================================================================
 * ReZE Modular Extra Items & Active Skills Shop (`reze_shop.sma`)
 *
 * - Unified registry for Extra Items, Active Skills, Special Weapons & Utilities
 * - JSON overrides from `configs/reze/items.json`, `configs/reze/shop.json`,
 *   and cascading map overrides (`shop.items` / `items`)
 * - Team/Role masks, per-player & global round/map purchase caps, cooldowns,
 *   admin flag gating, and atomic credit transactions
 * - Paginated AMXX newmenus (`/shop`, `/ze`, `/skills`, `/zshop`) +
 *   quick-buy chat aliases (`/buy <key>`, `/<alias>`, `/skill`)
 * ============================================================================
 */

#define PLUGIN_NAME     "ReZE Shop"
#define PLUGIN_AUTHOR   "ReZE Team"

#define MAX_SHOP_ITEMS  64
#define MAX_ALIAS_LEN   32

enum _:ShopItemData
{
	ITEM_KEY[REZE_MAX_KEY_LEN],
	ITEM_NAME[REZE_MAX_NAME_LEN],
	ITEM_DESC[REZE_MAX_DESC_LEN],
	ITEM_ALIAS[MAX_ALIAS_LEN],

	// Defaults from registration
	ITEM_DEF_COST,
	Float:ITEM_DEF_COOLDOWN,
	ITEM_DEF_LIMIT_ROUND,
	ITEM_DEF_LIMIT_MAP,
	ITEM_DEF_LIMIT_GLOBAL,

	// Effective values (after JSON overrides / runtime natives)
	ITEM_COST,
	RezeShopTeamMask:ITEM_TEAM_MASK,
	RezeShopCategory:ITEM_CATEGORY,
	Float:ITEM_COOLDOWN,
	ITEM_LIMIT_ROUND,
	ITEM_LIMIT_MAP,
	ITEM_LIMIT_GLOBAL,
	ITEM_ADMIN_FLAGS,
	bool:SHOP_ITEM_ENABLED
};

enum _:ShopOverrideData
{
	bool:OV_HAS_COST,
	OV_COST,
	bool:OV_HAS_COOLDOWN,
	Float:OV_COOLDOWN,
	bool:OV_HAS_LIMIT_ROUND,
	OV_LIMIT_ROUND,
	bool:OV_HAS_LIMIT_MAP,
	OV_LIMIT_MAP,
	bool:OV_HAS_LIMIT_GLOBAL,
	OV_LIMIT_GLOBAL,
	bool:OV_HAS_ENABLED,
	bool:OV_ENABLED,
	bool:OV_HAS_ALIAS,
	OV_ALIAS[MAX_ALIAS_LEN],
	bool:OV_HAS_NAME,
	OV_NAME[REZE_MAX_NAME_LEN],
	bool:OV_HAS_DESC,
	OV_DESC[REZE_MAX_DESC_LEN]
};

// Item registry
new g_eItems[MAX_SHOP_ITEMS][ShopItemData];
new g_iItemCount;
new Trie:g_tItemByKey;
new Trie:g_tItemByAlias;
new Trie:g_tOverrides;

// O(1) purchase & cooldown tracking
new Float:g_flNextUseTime[MAX_PLAYERS + 1][MAX_SHOP_ITEMS];
new g_iPlayerRoundBuys[MAX_PLAYERS + 1][MAX_SHOP_ITEMS];
new g_iPlayerMapBuys[MAX_PLAYERS + 1][MAX_SHOP_ITEMS];
new g_iGlobalRoundBuys[MAX_SHOP_ITEMS];

// Cached config
new bool:g_bShopEnabled = true;
new bool:g_bAllowCountdown = true;
new bool:g_bAllowActive = true;
new g_iAdminFlag = ADMIN_SLAY;
new g_cbMainMenu;

// Forward handles
new g_fwBuyPre;
new g_fwBuyPost;

public plugin_natives()
{
	register_library(REZE_LIB_SHOP);
	set_native_filter("Native_Filter");

	register_native("reze_shop_register_item", "Native_RegisterItem");
	register_native("reze_shop_find_item", "Native_FindItem");
	register_native("reze_shop_get_item_count", "Native_GetItemCount");
	register_native("reze_shop_get_item_key", "Native_GetItemKey");
	register_native("reze_shop_get_item_name", "Native_GetItemName");
	register_native("reze_shop_get_item_cost", "Native_GetItemCost");
	register_native("reze_shop_set_item_cost", "Native_SetItemCost");
	register_native("reze_shop_set_item_enabled", "Native_SetItemEnabled");
	register_native("reze_shop_is_item_enabled", "Native_IsItemEnabled");
	register_native("reze_shop_get_cooldown_left", "Native_GetCooldownLeft");
	register_native("reze_shop_get_player_purchases", "Native_GetPlayerPurchases");
	register_native("reze_shop_buy_item", "Native_BuyItem");
	register_native("reze_shop_open_menu", "Native_OpenMenu");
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

	g_tItemByKey = TrieCreate();
	g_tItemByAlias = TrieCreate();
	g_tOverrides = TrieCreate();

	g_fwBuyPre = CreateMultiForward("reze_fw_shop_buy_pre", ET_CONTINUE, FP_CELL, FP_CELL, FP_VAL_BYREF);
	g_fwBuyPost = CreateMultiForward("reze_fw_shop_buy_post", ET_IGNORE, FP_CELL, FP_CELL, FP_CELL);

	g_cbMainMenu = menu_makecallback("Menu_MainCallback");

	// Console & menu commands
	register_clcmd("reze_menu", "Cmd_MainMenu");
	register_clcmd("reze_shop", "Cmd_Shop");
	register_clcmd("reze_skills", "Cmd_Skills");
	register_clcmd("reze_skill", "Cmd_SkillQuick");
	register_clcmd("say", "Cmd_Say");
	register_clcmd("say_team", "Cmd_Say");

	LoadShopConfigAndOverrides();
}

public plugin_end()
{
	if (g_tItemByKey != Invalid_Trie)
		TrieDestroy(g_tItemByKey);
	if (g_tItemByAlias != Invalid_Trie)
		TrieDestroy(g_tItemByAlias);
	if (g_tOverrides != Invalid_Trie)
		TrieDestroy(g_tOverrides);
}

/**
 * ============================================================================
 * Lifecycle & Config Hot-Reload
 * ============================================================================
 */
public reze_fw_config_reloaded(iRevision)
{
	#pragma unused iRevision
	LoadShopConfigAndOverrides();
}

public reze_fw_round_start(iRoundNum)
{
	#pragma unused iRoundNum

	for (new iItem = 0; iItem < g_iItemCount; iItem++)
	{
		g_iGlobalRoundBuys[iItem] = 0;
		for (new id = 1; id <= MaxClients; id++)
		{
			g_iPlayerRoundBuys[id][iItem] = 0;
		}
	}
}

public client_disconnected(id)
{
	for (new iItem = 0; iItem < g_iItemCount; iItem++)
	{
		g_flNextUseTime[id][iItem] = 0.0;
		g_iPlayerRoundBuys[id][iItem] = 0;
		g_iPlayerMapBuys[id][iItem] = 0;
	}
}

/**
 * ============================================================================
 * JSON Configuration & Override Loading (`items.json` / `shop.json` / Map Overrides)
 * ============================================================================
 */
LoadShopConfigAndOverrides()
{
	if (reze_has_module(REZE_LIB_CONFIG))
	{
		g_bShopEnabled = reze_cfg_get_bool("shop.enabled", true);
		g_bAllowCountdown = reze_cfg_get_bool("shop.allow_during_countdown", true);
		g_bAllowActive = reze_cfg_get_bool("shop.allow_during_active", true);

		new szFlag[16];
		if (reze_cfg_has("admin.flag"))
			reze_cfg_get_string("admin.flag", szFlag, charsmax(szFlag), "e");
		else
			reze_cfg_get_string("admin.flag_general", szFlag, charsmax(szFlag), "e");
		new iParsedFlags = read_flags(szFlag);
		g_iAdminFlag = (iParsedFlags != 0) ? iParsedFlags : ADMIN_SLAY;
	}

	TrieClear(g_tOverrides);

	// 1. Standalone configs/reze/items.json & configs/reze/shop.json
	new szConfigDir[128], szPath[REZE_MAX_PATH_LEN];
	get_configsdir(szConfigDir, charsmax(szConfigDir));

	formatex(szPath, charsmax(szPath), "%s/reze/items.json", szConfigDir);
	ParseOverridesFromFile(szPath);

	formatex(szPath, charsmax(szPath), "%s/reze/shop.json", szConfigDir);
	ParseOverridesFromFile(szPath);

	// 2. Cascading core.json / map-specific overrides (`shop.items`, `shop.overrides`, `items`)
	if (reze_has_module(REZE_LIB_CONFIG))
	{
		new JSON:jCfgItems = reze_cfg_get_json("shop.items");
		if (jCfgItems != Invalid_JSON)
		{
			ParseOverridesFromContainer(jCfgItems);
			json_free(jCfgItems);
		}

		new JSON:jCfgOverrides = reze_cfg_get_json("shop.overrides");
		if (jCfgOverrides != Invalid_JSON)
		{
			ParseOverridesFromContainer(jCfgOverrides);
			json_free(jCfgOverrides);
		}

		new JSON:jMapItems = reze_cfg_get_json("items");
		if (jMapItems != Invalid_JSON)
		{
			ParseOverridesFromContainer(jMapItems);
			json_free(jMapItems);
		}
	}

	// Reapply overrides to all already-registered items
	RebuildAliasIndex();
	for (new i = 0; i < g_iItemCount; i++)
	{
		ResetItemToDefaults(i);
		ApplyOverrideToItem(i);
	}
	RebuildAliasIndex();
}

ParseOverridesFromFile(const szPath[])
{
	if (!file_exists(szPath))
		return;

	new JSON:jRoot = json_parse(szPath, true, true);
	if (jRoot == Invalid_JSON)
	{
		log_amx("[ReZE Shop] WARNING: Failed to parse JSON override file: %s", szPath);
		return;
	}

	ParseOverridesFromContainer(jRoot);
	json_free(jRoot);
}

ParseOverridesFromContainer(JSON:jRoot)
{
	if (json_is_object(jRoot) && json_object_has_value(jRoot, "overrides"))
	{
		new JSON:jOverrides = json_object_get_value(jRoot, "overrides");
		if (jOverrides != Invalid_JSON)
		{
			ParseOverridesFromJson(jOverrides);
			json_free(jOverrides);
		}
	}
	else if (json_is_object(jRoot) && json_object_has_value(jRoot, "items"))
	{
		new JSON:jItems = json_object_get_value(jRoot, "items");
		if (jItems != Invalid_JSON)
		{
			ParseOverridesFromJson(jItems);
			json_free(jItems);
		}
	}
	else
	{
		ParseOverridesFromJson(jRoot);
	}
}

ParseOverridesFromJson(JSON:jContainer)
{
	if (json_is_object(jContainer))
	{
		new iCount = json_object_get_count(jContainer);
		new szKey[REZE_MAX_KEY_LEN];

		for (new i = 0; i < iCount; i++)
		{
			json_object_get_name(jContainer, i, szKey, charsmax(szKey));
			new JSON:jEntry = json_object_get_value_at(jContainer, i);
			if (json_is_object(jEntry))
			{
				StoreOverrideEntry(szKey, jEntry);
			}
			if (jEntry != Invalid_JSON)
				json_free(jEntry);
		}
	}
	else if (json_is_array(jContainer))
	{
		new iCount = json_array_get_count(jContainer);
		new szKey[REZE_MAX_KEY_LEN];

		for (new i = 0; i < iCount; i++)
		{
			new JSON:jEntry = json_array_get_value(jContainer, i);
			if (json_is_object(jEntry) && json_object_has_value(jEntry, "key", JSONString))
			{
				json_object_get_string(jEntry, "key", szKey, charsmax(szKey));
				StoreOverrideEntry(szKey, jEntry);
			}
			if (jEntry != Invalid_JSON)
				json_free(jEntry);
		}
	}
}

StoreOverrideEntry(const szRawKey[], JSON:jObj)
{
	new szKey[REZE_MAX_KEY_LEN];
	copy(szKey, charsmax(szKey), szRawKey);
	trim(szKey);
	strtolower(szKey);
	if (szKey[0] == EOS)
		return;

	new eOv[ShopOverrideData];
	if (!TrieGetArray(g_tOverrides, szKey, eOv, sizeof(eOv)))
	{
		eOv[OV_HAS_COST] = false;
		eOv[OV_HAS_COOLDOWN] = false;
		eOv[OV_HAS_LIMIT_ROUND] = false;
		eOv[OV_HAS_LIMIT_MAP] = false;
		eOv[OV_HAS_LIMIT_GLOBAL] = false;
		eOv[OV_HAS_ENABLED] = false;
		eOv[OV_HAS_ALIAS] = false;
		eOv[OV_HAS_NAME] = false;
		eOv[OV_HAS_DESC] = false;
	}

	if (json_object_has_value(jObj, "cost", JSONNumber))
	{
		eOv[OV_HAS_COST] = true;
		eOv[OV_COST] = max(0, json_object_get_number(jObj, "cost"));
	}
	else if (json_object_has_value(jObj, "price", JSONNumber))
	{
		eOv[OV_HAS_COST] = true;
		eOv[OV_COST] = max(0, json_object_get_number(jObj, "price"));
	}

	if (json_object_has_value(jObj, "cooldown", JSONNumber))
	{
		eOv[OV_HAS_COOLDOWN] = true;
		eOv[OV_COOLDOWN] = floatmax(0.0, json_object_get_real(jObj, "cooldown"));
	}

	if (json_object_has_value(jObj, "limit_per_round", JSONNumber))
	{
		eOv[OV_HAS_LIMIT_ROUND] = true;
		eOv[OV_LIMIT_ROUND] = max(0, json_object_get_number(jObj, "limit_per_round"));
	}

	if (json_object_has_value(jObj, "limit_per_map", JSONNumber))
	{
		eOv[OV_HAS_LIMIT_MAP] = true;
		eOv[OV_LIMIT_MAP] = max(0, json_object_get_number(jObj, "limit_per_map"));
	}

	if (json_object_has_value(jObj, "limit_global_round", JSONNumber))
	{
		eOv[OV_HAS_LIMIT_GLOBAL] = true;
		eOv[OV_LIMIT_GLOBAL] = max(0, json_object_get_number(jObj, "limit_global_round"));
	}

	if (json_object_has_value(jObj, "enabled", JSONBoolean))
	{
		eOv[OV_HAS_ENABLED] = true;
		eOv[OV_ENABLED] = json_object_get_bool(jObj, "enabled");
	}

	if (json_object_has_value(jObj, "alias", JSONString))
	{
		eOv[OV_HAS_ALIAS] = true;
		json_object_get_string(jObj, "alias", eOv[OV_ALIAS], MAX_ALIAS_LEN - 1);
		trim(eOv[OV_ALIAS]);
		strtolower(eOv[OV_ALIAS]);
	}

	if (json_object_has_value(jObj, "name", JSONString))
	{
		eOv[OV_HAS_NAME] = true;
		json_object_get_string(jObj, "name", eOv[OV_NAME], REZE_MAX_NAME_LEN - 1);
	}

	if (json_object_has_value(jObj, "desc", JSONString))
	{
		eOv[OV_HAS_DESC] = true;
		json_object_get_string(jObj, "desc", eOv[OV_DESC], REZE_MAX_DESC_LEN - 1);
	}

	TrieSetArray(g_tOverrides, szKey, eOv, sizeof(eOv));
}

ResetItemToDefaults(iItem)
{
	g_eItems[iItem][ITEM_COST] = g_eItems[iItem][ITEM_DEF_COST];
	g_eItems[iItem][ITEM_COOLDOWN] = g_eItems[iItem][ITEM_DEF_COOLDOWN];
	g_eItems[iItem][ITEM_LIMIT_ROUND] = g_eItems[iItem][ITEM_DEF_LIMIT_ROUND];
	g_eItems[iItem][ITEM_LIMIT_MAP] = g_eItems[iItem][ITEM_DEF_LIMIT_MAP];
	g_eItems[iItem][ITEM_LIMIT_GLOBAL] = g_eItems[iItem][ITEM_DEF_LIMIT_GLOBAL];
	g_eItems[iItem][SHOP_ITEM_ENABLED] = true;
	g_eItems[iItem][ITEM_ALIAS][0] = EOS;
}

ApplyOverrideToItem(iItem)
{
	new eOv[ShopOverrideData];
	if (!TrieGetArray(g_tOverrides, g_eItems[iItem][ITEM_KEY], eOv, sizeof(eOv)))
		return;

	if (eOv[OV_HAS_COST])
		g_eItems[iItem][ITEM_COST] = eOv[OV_COST];
	if (eOv[OV_HAS_COOLDOWN])
		g_eItems[iItem][ITEM_COOLDOWN] = eOv[OV_COOLDOWN];
	if (eOv[OV_HAS_LIMIT_ROUND])
		g_eItems[iItem][ITEM_LIMIT_ROUND] = eOv[OV_LIMIT_ROUND];
	if (eOv[OV_HAS_LIMIT_MAP])
		g_eItems[iItem][ITEM_LIMIT_MAP] = eOv[OV_LIMIT_MAP];
	if (eOv[OV_HAS_LIMIT_GLOBAL])
		g_eItems[iItem][ITEM_LIMIT_GLOBAL] = eOv[OV_LIMIT_GLOBAL];
	if (eOv[OV_HAS_ENABLED])
		g_eItems[iItem][SHOP_ITEM_ENABLED] = eOv[OV_ENABLED];
	if (eOv[OV_HAS_ALIAS])
		copy(g_eItems[iItem][ITEM_ALIAS], MAX_ALIAS_LEN - 1, eOv[OV_ALIAS]);
	if (eOv[OV_HAS_NAME])
		copy(g_eItems[iItem][ITEM_NAME], REZE_MAX_NAME_LEN - 1, eOv[OV_NAME]);
	if (eOv[OV_HAS_DESC])
		copy(g_eItems[iItem][ITEM_DESC], REZE_MAX_DESC_LEN - 1, eOv[OV_DESC]);
}

RebuildAliasIndex()
{
	TrieClear(g_tItemByAlias);
	for (new i = 0; i < g_iItemCount; i++)
	{
		if (g_eItems[i][ITEM_ALIAS][0] != EOS)
		{
			TrieSetCell(g_tItemByAlias, g_eItems[i][ITEM_ALIAS], i);
		}
	}
}

/**
 * ============================================================================
 * Chat & Console Commands (`reze_menu`, `/ze`, `/menu`, `/shop`, `/skills`, `/skill`, `/buy <key>`)
 * ============================================================================
 */
public Cmd_MainMenu(id)
{
	OpenMainMenuInternal(id);
	return PLUGIN_HANDLED;
}

public Cmd_Shop(id)
{
	OpenShopMenuInternal(id, REZE_SHOP_CAT_ALL);
	return PLUGIN_HANDLED;
}

public Cmd_Skills(id)
{
	OpenShopMenuInternal(id, REZE_SHOP_SKILL);
	return PLUGIN_HANDLED;
}

public Cmd_SkillQuick(id)
{
	ActivateQuickSkill(id);
	return PLUGIN_HANDLED;
}

public Cmd_Say(id)
{
	if (!is_user_connected(id))
		return PLUGIN_CONTINUE;

	new szMsg[128];
	read_args(szMsg, charsmax(szMsg));
	remove_quotes(szMsg);
	trim(szMsg);

	if (szMsg[0] != '/' && szMsg[0] != '!')
		return PLUGIN_CONTINUE;

	new szCmd[32], szArg[64];
	strtok2(szMsg[1], szCmd, charsmax(szCmd), szArg, charsmax(szArg), ' ', 1);
	strtolower(szCmd);
	trim(szArg);
	strtolower(szArg);

	// Unified ReZE Main Menu (`/ze`, `/menu`, `/main`)
	if (equal(szCmd, "ze") || equal(szCmd, "menu") || equal(szCmd, "main"))
	{
		OpenMainMenuInternal(id);
		return PLUGIN_HANDLED;
	}

	// Extra Items Shop (`/shop`, `/zshop`, `/items`)
	if (equal(szCmd, "shop") || equal(szCmd, "zshop") || equal(szCmd, "items"))
	{
		OpenShopMenuInternal(id, REZE_SHOP_CAT_ALL);
		return PLUGIN_HANDLED;
	}

	// Skills menu or quick-activate
	if (equal(szCmd, "skills"))
	{
		OpenShopMenuInternal(id, REZE_SHOP_SKILL);
		return PLUGIN_HANDLED;
	}

	if (equal(szCmd, "skill"))
	{
		if (szArg[0] != EOS)
		{
			new iSkillItem = FindItemByKeyOrAlias(szArg);
			if (iSkillItem != REZE_INVALID_ID)
			{
				BuyItemInternal(id, iSkillItem, false, true);
				return PLUGIN_HANDLED;
			}
		}
		ActivateQuickSkill(id);
		return PLUGIN_HANDLED;
	}

	// Quick-buy: `/buy <key>` or `/buy` (opens shop)
	if (equal(szCmd, "buy"))
	{
		if (szArg[0] == EOS)
		{
			OpenShopMenuInternal(id, REZE_SHOP_CAT_ALL);
			return PLUGIN_HANDLED;
		}

		new iItem = FindItemByKeyOrAlias(szArg);
		if (iItem != REZE_INVALID_ID)
		{
			BuyItemInternal(id, iItem, false, true);
		}
		else
		{
			client_print_color(id, print_team_red, "^4[ReZE]^1 Unknown shop item: ^3%s^1. Type ^4/shop^1 to browse.", szArg);
		}
		return PLUGIN_HANDLED;
	}

	// Direct chat alias shortcut (e.g. `/<item_key>` or `/<alias>`)
	if (szArg[0] == EOS)
	{
		new iDirect = FindItemByKeyOrAlias(szCmd);
		if (iDirect != REZE_INVALID_ID)
		{
			BuyItemInternal(id, iDirect, false, true);
			return PLUGIN_HANDLED;
		}
	}

	return PLUGIN_CONTINUE;
}

FindItemByKeyOrAlias(const szQuery[])
{
	new szLower[REZE_MAX_KEY_LEN];
	copy(szLower, charsmax(szLower), szQuery);
	strtolower(szLower);

	new iItem;
	if (TrieGetCell(g_tItemByKey, szLower, iItem))
		return iItem;

	if (TrieGetCell(g_tItemByAlias, szLower, iItem))
		return iItem;

	return REZE_INVALID_ID;
}

ActivateQuickSkill(id)
{
	if (!is_user_alive(id))
	{
		client_print_color(id, print_team_default, "^4[ReZE]^1 You must be alive to use active skills.");
		return;
	}

	new RezeShopTeamMask:iPlayerMask = GetPlayerTeamMask(id);
	new iFoundCount = 0;
	new iSingleSkill = REZE_INVALID_ID;

	for (new i = 0; i < g_iItemCount; i++)
	{
		if (!g_eItems[i][SHOP_ITEM_ENABLED] || g_eItems[i][ITEM_CATEGORY] != REZE_SHOP_SKILL)
			continue;

		if ((g_eItems[i][ITEM_TEAM_MASK] & iPlayerMask) == REZE_SHOP_TEAM_NONE)
			continue;

		iFoundCount++;
		iSingleSkill = i;
	}

	if (iFoundCount == 0)
	{
		client_print_color(id, print_team_default, "^4[ReZE]^1 No active skills available for your team.");
	}
	else if (iFoundCount == 1)
	{
		BuyItemInternal(id, iSingleSkill, false, true);
	}
	else
	{
		OpenShopMenuInternal(id, REZE_SHOP_SKILL);
	}
}

/**
 * ============================================================================
 * Unified ReZE Main Menu (`M` / `reze_menu` / `/ze` / `/menu`)
 * ============================================================================
 */
bool:CanPlayerChooseGuns(id)
{
	if (!is_user_alive(id) || !reze_is_human(id))
		return false;

	if (callfunc_begin("RezeWeapons_CanChoose", "reze_addon_weapons.amxx") == 1)
	{
		callfunc_push_int(id);
		return (callfunc_end() == 1);
	}

	return false;
}

bool:OpenMainMenuInternal(id)
{
	if (!reze_is_valid_player(id) || !is_user_connected(id) || is_user_bot(id))
		return false;

	new szCurrency[32] = "Ammo Points";
	new iBalance = 0;
	new iLevel = 1;
	new iXp = 0;
	new iNextXp = 100;

	if (reze_has_module(REZE_LIB_ECONOMY))
	{
		reze_econ_get_currency_name(szCurrency, charsmax(szCurrency));
		iBalance = reze_econ_get_credits(id);
		iLevel = reze_econ_get_level(id);
		iXp = reze_econ_get_xp(id);
		iNextXp = reze_econ_get_next_level_xp(id);
	}

	new szTitle[160];
	formatex(szTitle, charsmax(szTitle), "\yReZE Main Menu^n\wLevel \y%d \d(XP: %d/%d) \w| \y%d %s", iLevel, iXp, iNextXp, iBalance, szCurrency);

	new hMenu = menu_create(szTitle, "Menu_MainHandler");

	new szGunsItem[64];
	if (!is_user_alive(id))
	{
		copy(szGunsItem, charsmax(szGunsItem), "Buy Guns \d(Dead)");
	}
	else if (!reze_is_human(id))
	{
		copy(szGunsItem, charsmax(szGunsItem), "Buy Guns \d(Humans Only)");
	}
	else if (CanPlayerChooseGuns(id))
	{
		copy(szGunsItem, charsmax(szGunsItem), "\wBuy Guns");
	}
	else
	{
		copy(szGunsItem, charsmax(szGunsItem), "Buy Guns \d(Already Chosen)");
	}

	menu_additem(hMenu, szGunsItem, "1", 0, g_cbMainMenu);
	menu_additem(hMenu, "\wExtra Items", "2", 0, g_cbMainMenu);
	menu_additem(hMenu, "\wActive Skills", "3", 0, g_cbMainMenu);
	menu_additem(hMenu, "\wZombie Class", "4", 0, g_cbMainMenu);
	menu_additem(hMenu, "\wHuman Class", "5", 0, g_cbMainMenu);
	menu_additem(hMenu, "\wUnstuck", "6", 0, g_cbMainMenu);
	menu_additem(hMenu, "\wHUD Settings", "7", 0, g_cbMainMenu);

	if ((get_user_flags(id) & g_iAdminFlag) != 0)
	{
		menu_additem(hMenu, "\yAdmin Menu", "8", 0, g_cbMainMenu);
	}

	menu_setprop(hMenu, MPROP_EXIT, MEXIT_ALL);
	menu_display(id, hMenu, 0);
	return true;
}

public Menu_MainCallback(id, hMenu, iMenuItem)
{
	new szInfo[8], iAccess, iCallback;
	menu_item_getinfo(hMenu, iMenuItem, iAccess, szInfo, charsmax(szInfo), "", 0, iCallback);

	new iChoice = str_to_num(szInfo);
	if (iChoice == 1)
	{
		return CanPlayerChooseGuns(id) ? ITEM_ENABLED : ITEM_DISABLED;
	}

	return ITEM_ENABLED;
}

public Menu_MainHandler(id, hMenu, iMenuItem)
{
	if (iMenuItem == MENU_EXIT || !is_user_connected(id))
	{
		menu_destroy(hMenu);
		return PLUGIN_HANDLED;
	}

	new szInfo[8], iAccess, iCallback;
	menu_item_getinfo(hMenu, iMenuItem, iAccess, szInfo, charsmax(szInfo), "", 0, iCallback);
	menu_destroy(hMenu);

	switch (str_to_num(szInfo))
	{
		case 1:
		{
			if (CanPlayerChooseGuns(id))
			{
				amxclient_cmd(id, "reze_guns");
			}
		}
		case 2: OpenShopMenuInternal(id, REZE_SHOP_CAT_ALL);
		case 3: OpenShopMenuInternal(id, REZE_SHOP_SKILL);
		case 4: amxclient_cmd(id, "reze_zclass");
		case 5: amxclient_cmd(id, "reze_hclass");
		case 6: amxclient_cmd(id, "reze_unstuck");
		case 7: amxclient_cmd(id, "reze_hudmenu");
		case 8: amxclient_cmd(id, "reze_admin");
	}

	return PLUGIN_HANDLED;
}

/**
 * ============================================================================
 * Paginated Shop & Skills Menu
 * ============================================================================
 */
bool:OpenShopMenuInternal(id, RezeShopCategory:iCategory)
{
	if (!reze_is_valid_player(id) || !is_user_connected(id) || is_user_bot(id))
		return false;

	if (!g_bShopEnabled)
	{
		client_print_color(id, print_team_red, "^4[ReZE]^1 The shop is currently disabled.");
		return false;
	}

	if (!is_user_alive(id))
	{
		client_print_color(id, print_team_default, "^4[ReZE]^1 You must be alive to open the shop.");
		return false;
	}

	new szCurrency[32] = "Credits";
	new iBalance = 0;
	if (reze_has_module(REZE_LIB_ECONOMY))
	{
		reze_econ_get_currency_name(szCurrency, charsmax(szCurrency));
		iBalance = reze_econ_get_credits(id);
	}

	new szTitle[128];
	if (iCategory == REZE_SHOP_SKILL)
		formatex(szTitle, charsmax(szTitle), "\yReZE Active Skills \w| \y%d %s", iBalance, szCurrency);
	else
		formatex(szTitle, charsmax(szTitle), "\yReZE Shop \w| \y%d %s", iBalance, szCurrency);

	new hMenu = menu_create(szTitle, "Menu_ShopHandler");
	new RezeShopTeamMask:iPlayerMask = GetPlayerTeamMask(id);
	new Float:flNow = get_gametime();
	new iAdded = 0;

	new szLine[192], szInfo[12], szStatus[48];
	for (new i = 0; i < g_iItemCount; i++)
	{
		if (!g_eItems[i][SHOP_ITEM_ENABLED])
			continue;

		if (iCategory != REZE_SHOP_CAT_ALL && g_eItems[i][ITEM_CATEGORY] != iCategory)
			continue;

		if ((g_eItems[i][ITEM_TEAM_MASK] & iPlayerMask) == REZE_SHOP_TEAM_NONE)
			continue;

		szStatus[0] = EOS;
		new bool:bAvailable = true;

		if (g_eItems[i][ITEM_ADMIN_FLAGS] != 0 && (get_user_flags(id) & g_eItems[i][ITEM_ADMIN_FLAGS]) != g_eItems[i][ITEM_ADMIN_FLAGS])
		{
			copy(szStatus, charsmax(szStatus), "\r[VIP]");
			bAvailable = false;
		}
		else if (g_eItems[i][ITEM_LIMIT_GLOBAL] > 0 && g_iGlobalRoundBuys[i] >= g_eItems[i][ITEM_LIMIT_GLOBAL])
		{
			copy(szStatus, charsmax(szStatus), "\d[SOLD OUT]");
			bAvailable = false;
		}
		else if (g_eItems[i][ITEM_LIMIT_ROUND] > 0 && g_iPlayerRoundBuys[id][i] >= g_eItems[i][ITEM_LIMIT_ROUND])
		{
			copy(szStatus, charsmax(szStatus), "\d[ROUND MAX]");
			bAvailable = false;
		}
		else if (g_eItems[i][ITEM_LIMIT_MAP] > 0 && g_iPlayerMapBuys[id][i] >= g_eItems[i][ITEM_LIMIT_MAP])
		{
			copy(szStatus, charsmax(szStatus), "\d[MAP MAX]");
			bAvailable = false;
		}
		else if (g_flNextUseTime[id][i] > flNow)
		{
			formatex(szStatus, charsmax(szStatus), "\r[%.0fs]", g_flNextUseTime[id][i] - flNow);
			bAvailable = false;
		}
		else if (g_eItems[i][ITEM_COST] > 0 && iBalance < g_eItems[i][ITEM_COST])
		{
			formatex(szStatus, charsmax(szStatus), "\r[%d %s]", g_eItems[i][ITEM_COST], szCurrency);
			bAvailable = false;
		}
		else if (g_eItems[i][ITEM_COST] > 0)
		{
			formatex(szStatus, charsmax(szStatus), "\y[%d %s]", g_eItems[i][ITEM_COST], szCurrency);
		}
		else
		{
			copy(szStatus, charsmax(szStatus), "\y[FREE]");
		}

		if (g_eItems[i][ITEM_DESC][0] != EOS)
		{
			formatex(szLine, charsmax(szLine), "%s%s %s \d- %s",
				bAvailable ? "\w" : "\d",
				g_eItems[i][ITEM_NAME],
				szStatus,
				g_eItems[i][ITEM_DESC]
			);
		}
		else
		{
			formatex(szLine, charsmax(szLine), "%s%s %s",
				bAvailable ? "\w" : "\d",
				g_eItems[i][ITEM_NAME],
				szStatus
			);
		}

		num_to_str(i, szInfo, charsmax(szInfo));
		menu_additem(hMenu, szLine, szInfo);
		iAdded++;
	}

	if (iAdded == 0)
	{
		menu_destroy(hMenu);
		client_print_color(id, print_team_default, "^4[ReZE]^1 No items available for your team right now.");
		return false;
	}

	menu_setprop(hMenu, MPROP_EXIT, MEXIT_ALL);
	menu_display(id, hMenu, 0);
	return true;
}

public Menu_ShopHandler(id, hMenu, iMenuItem)
{
	if (iMenuItem == MENU_EXIT || !is_user_connected(id))
	{
		menu_destroy(hMenu);
		return PLUGIN_HANDLED;
	}

	new szInfo[12], iAccess, iCallback;
	menu_item_getinfo(hMenu, iMenuItem, iAccess, szInfo, charsmax(szInfo), "", 0, iCallback);
	menu_destroy(hMenu);

	new iItemId = str_to_num(szInfo);
	BuyItemInternal(id, iItemId, false, true);
	return PLUGIN_HANDLED;
}

/**
 * ============================================================================
 * Purchase / Skill Activation Engine
 * ============================================================================
 */
RezeShopTeamMask:GetPlayerTeamMask(id)
{
	new RezeTeam:iTeam = reze_get_player_team(id);
	if (iTeam == REZE_TEAM_HUMAN)
		return REZE_SHOP_TEAM_HUMAN;

	if (iTeam == REZE_TEAM_ZOMBIE)
	{
		new RezeRole:iRole = reze_get_player_role(id);
		if (iRole == REZE_ROLE_BOSS)
			return REZE_SHOP_TEAM_BOSS;
		if (iRole == REZE_ROLE_FIRST_ZOMBIE)
			return REZE_SHOP_TEAM_FIRST_ZM;
		return REZE_SHOP_TEAM_ZOMBIE;
	}

	return REZE_SHOP_TEAM_NONE;
}

bool:BuyItemInternal(id, iItemId, bool:bFree, bool:bVerbose)
{
	if (!reze_is_valid_player(id) || !is_user_connected(id) || !is_user_alive(id))
		return false;

	if (iItemId < 0 || iItemId >= g_iItemCount)
		return false;

	if (!g_bShopEnabled || !g_eItems[iItemId][SHOP_ITEM_ENABLED])
	{
		if (bVerbose)
			client_print_color(id, print_team_red, "^4[ReZE]^1 That item is currently unavailable.");
		return false;
	}

	// Validate game state
	new RezeGameState:iState = reze_get_game_state();
	if (!bFree)
	{
		if (iState == REZE_STATE_ROUND_END || iState == REZE_STATE_WAITING)
		{
			if (bVerbose)
				client_print_color(id, print_team_red, "^4[ReZE]^1 Shop purchases are closed right now.");
			return false;
		}
		if (iState == REZE_STATE_COUNTDOWN && !g_bAllowCountdown)
		{
			if (bVerbose)
				client_print_color(id, print_team_red, "^4[ReZE]^1 Wait until the round begins to buy items.");
			return false;
		}
		if (iState == REZE_STATE_ACTIVE && !g_bAllowActive)
		{
			if (bVerbose)
				client_print_color(id, print_team_red, "^4[ReZE]^1 Shop is closed once infection begins.");
			return false;
		}

		new iMode = reze_get_current_mode();
		if (iMode != REZE_INVALID_ID && !reze_is_mode_shop_allowed(iMode))
		{
			if (bVerbose)
				client_print_color(id, print_team_red, "^4[ReZE]^1 Shop is disabled during this round mode.");
			return false;
		}
	}

	// Team/role check
	new RezeShopTeamMask:iPlayerMask = GetPlayerTeamMask(id);
	if ((g_eItems[iItemId][ITEM_TEAM_MASK] & iPlayerMask) == REZE_SHOP_TEAM_NONE)
	{
		if (bVerbose)
			client_print_color(id, print_team_red, "^4[ReZE]^1 ^3%s^1 is not available for your team/role.", g_eItems[iItemId][ITEM_NAME]);
		return false;
	}

	// Admin flags check
	new iReqFlags = g_eItems[iItemId][ITEM_ADMIN_FLAGS];
	if (iReqFlags != 0 && (get_user_flags(id) & iReqFlags) != iReqFlags)
	{
		if (bVerbose)
			client_print_color(id, print_team_red, "^4[ReZE]^1 You do not have access to ^3%s^1.", g_eItems[iItemId][ITEM_NAME]);
		return false;
	}

	// Limits
	if (g_eItems[iItemId][ITEM_LIMIT_GLOBAL] > 0 && g_iGlobalRoundBuys[iItemId] >= g_eItems[iItemId][ITEM_LIMIT_GLOBAL])
	{
		if (bVerbose)
			client_print_color(id, print_team_red, "^4[ReZE]^1 Global round limit reached for ^3%s^1.", g_eItems[iItemId][ITEM_NAME]);
		return false;
	}

	if (g_eItems[iItemId][ITEM_LIMIT_ROUND] > 0 && g_iPlayerRoundBuys[id][iItemId] >= g_eItems[iItemId][ITEM_LIMIT_ROUND])
	{
		if (bVerbose)
			client_print_color(id, print_team_red, "^4[ReZE]^1 You reached the round limit (%d) for ^3%s^1.", g_eItems[iItemId][ITEM_LIMIT_ROUND], g_eItems[iItemId][ITEM_NAME]);
		return false;
	}

	if (g_eItems[iItemId][ITEM_LIMIT_MAP] > 0 && g_iPlayerMapBuys[id][iItemId] >= g_eItems[iItemId][ITEM_LIMIT_MAP])
	{
		if (bVerbose)
			client_print_color(id, print_team_red, "^4[ReZE]^1 You reached the map limit (%d) for ^3%s^1.", g_eItems[iItemId][ITEM_LIMIT_MAP], g_eItems[iItemId][ITEM_NAME]);
		return false;
	}

	// Cooldown
	new Float:flNow = get_gametime();
	if (g_flNextUseTime[id][iItemId] > flNow)
	{
		if (bVerbose)
			client_print_color(id, print_team_red, "^4[ReZE]^1 ^3%s^1 is on cooldown (^4%.1f^1s left).", g_eItems[iItemId][ITEM_NAME], g_flNextUseTime[id][iItemId] - flNow);
		return false;
	}

	// Pre-purchase forward (addons can adjust cost or supercede)
	new iCost = bFree ? 0 : g_eItems[iItemId][ITEM_COST];
	new iRet;
	ExecuteForward(g_fwBuyPre, iRet, id, iItemId, iCost);

	if (iRet >= REZE_SUPERCEDE)
		return false;

	if (iCost < 0)
		iCost = 0;

	// Atomic economy check & deduction
	if (!bFree && iCost > 0 && reze_has_module(REZE_LIB_ECONOMY))
	{
		if (!reze_econ_can_afford(id, iCost) || !reze_econ_take_credits(id, iCost, REZE_CREDIT_PURCHASE))
		{
			if (bVerbose)
			{
				new szCurrency[32] = "Credits";
				reze_econ_get_currency_name(szCurrency, charsmax(szCurrency));
				client_print_color(id, print_team_red, "^4[ReZE]^1 Not enough %s! Need ^3%d^1 (have ^4%d^1).", szCurrency, iCost, reze_econ_get_credits(id));
			}
			return false;
		}
	}

	// Commit limits & cooldown
	g_iPlayerRoundBuys[id][iItemId]++;
	g_iPlayerMapBuys[id][iItemId]++;
	g_iGlobalRoundBuys[iItemId]++;

	if (g_eItems[iItemId][ITEM_COOLDOWN] > 0.0)
	{
		g_flNextUseTime[id][iItemId] = flNow + g_eItems[iItemId][ITEM_COOLDOWN];
	}

	// Post-purchase forward (owner addon delivers item or activates skill)
	ExecuteForward(g_fwBuyPost, iRet, id, iItemId, iCost);
	return true;
}

/**
 * ============================================================================
 * Public SDK Natives (`src/include/reze_shop.inc`)
 * ============================================================================
 */
public Native_RegisterItem(iPlugin, iParams)
{
	#pragma unused iPlugin, iParams

	new szKey[REZE_MAX_KEY_LEN];
	get_string(1, szKey, charsmax(szKey));
	trim(szKey);
	strtolower(szKey);

	if (szKey[0] == EOS)
		return REZE_INVALID_ID;

	new iItemId = REZE_INVALID_ID;
	if (!TrieGetCell(g_tItemByKey, szKey, iItemId))
	{
		if (g_iItemCount >= MAX_SHOP_ITEMS)
		{
			log_amx("[ReZE Shop] ERROR: MAX_SHOP_ITEMS (%d) reached; cannot register '%s'.", MAX_SHOP_ITEMS, szKey);
			return REZE_INVALID_ID;
		}
		iItemId = g_iItemCount++;
		copy(g_eItems[iItemId][ITEM_KEY], REZE_MAX_KEY_LEN - 1, szKey);
		TrieSetCell(g_tItemByKey, szKey, iItemId);
	}

	get_string(2, g_eItems[iItemId][ITEM_NAME], REZE_MAX_NAME_LEN - 1);
	get_string(3, g_eItems[iItemId][ITEM_DESC], REZE_MAX_DESC_LEN - 1);

	g_eItems[iItemId][ITEM_DEF_COST] = max(0, get_param(4));
	g_eItems[iItemId][ITEM_TEAM_MASK] = RezeShopTeamMask:get_param(5);
	g_eItems[iItemId][ITEM_CATEGORY] = RezeShopCategory:get_param(6);
	g_eItems[iItemId][ITEM_DEF_COOLDOWN] = floatmax(0.0, get_param_f(7));
	g_eItems[iItemId][ITEM_DEF_LIMIT_ROUND] = max(0, get_param(8));
	g_eItems[iItemId][ITEM_DEF_LIMIT_MAP] = max(0, get_param(9));
	g_eItems[iItemId][ITEM_DEF_LIMIT_GLOBAL] = max(0, get_param(10));
	g_eItems[iItemId][ITEM_ADMIN_FLAGS] = get_param(11);

	ResetItemToDefaults(iItemId);
	ApplyOverrideToItem(iItemId);

	if (g_eItems[iItemId][ITEM_ALIAS][0] != EOS)
	{
		TrieSetCell(g_tItemByAlias, g_eItems[iItemId][ITEM_ALIAS], iItemId);
	}

	return iItemId;
}

public Native_FindItem(iPlugin, iParams)
{
	#pragma unused iPlugin, iParams
	new szKey[REZE_MAX_KEY_LEN];
	get_string(1, szKey, charsmax(szKey));
	trim(szKey);
	strtolower(szKey);

	new iItemId;
	if (TrieGetCell(g_tItemByKey, szKey, iItemId))
		return iItemId;

	return REZE_INVALID_ID;
}

public Native_GetItemCount(iPlugin, iParams)
{
	#pragma unused iPlugin, iParams
	return g_iItemCount;
}

public bool:Native_GetItemKey(iPlugin, iParams)
{
	#pragma unused iPlugin, iParams
	new iItemId = get_param(1);
	if (iItemId < 0 || iItemId >= g_iItemCount)
		return false;

	new iMaxLen = get_param(3);
	if (iMaxLen > 0)
		set_string(2, g_eItems[iItemId][ITEM_KEY], iMaxLen);

	return true;
}

public bool:Native_GetItemName(iPlugin, iParams)
{
	#pragma unused iPlugin, iParams
	new iItemId = get_param(1);
	if (iItemId < 0 || iItemId >= g_iItemCount)
		return false;

	new iMaxLen = get_param(3);
	if (iMaxLen > 0)
		set_string(2, g_eItems[iItemId][ITEM_NAME], iMaxLen);

	return true;
}

public Native_GetItemCost(iPlugin, iParams)
{
	#pragma unused iPlugin, iParams
	new iItemId = get_param(1);
	if (iItemId < 0 || iItemId >= g_iItemCount)
		return 0;

	return g_eItems[iItemId][ITEM_COST];
}

public bool:Native_SetItemCost(iPlugin, iParams)
{
	#pragma unused iPlugin, iParams
	new iItemId = get_param(1);
	if (iItemId < 0 || iItemId >= g_iItemCount)
		return false;

	g_eItems[iItemId][ITEM_COST] = max(0, get_param(2));
	return true;
}

public bool:Native_SetItemEnabled(iPlugin, iParams)
{
	#pragma unused iPlugin, iParams
	new iItemId = get_param(1);
	if (iItemId < 0 || iItemId >= g_iItemCount)
		return false;

	g_eItems[iItemId][SHOP_ITEM_ENABLED] = bool:get_param(2);
	return true;
}

public bool:Native_IsItemEnabled(iPlugin, iParams)
{
	#pragma unused iPlugin, iParams
	new iItemId = get_param(1);
	if (iItemId < 0 || iItemId >= g_iItemCount)
		return false;

	return g_eItems[iItemId][SHOP_ITEM_ENABLED];
}

public Float:Native_GetCooldownLeft(iPlugin, iParams)
{
	#pragma unused iPlugin, iParams
	new id = get_param(1);
	new iItemId = get_param(2);

	if (!reze_is_valid_player(id) || iItemId < 0 || iItemId >= g_iItemCount)
		return 0.0;

	new Float:flLeft = g_flNextUseTime[id][iItemId] - get_gametime();
	return (flLeft > 0.0) ? flLeft : 0.0;
}

public Native_GetPlayerPurchases(iPlugin, iParams)
{
	#pragma unused iPlugin, iParams
	new id = get_param(1);
	new iItemId = get_param(2);
	new bool:bPerMap = bool:get_param(3);

	if (!reze_is_valid_player(id) || iItemId < 0 || iItemId >= g_iItemCount)
		return 0;

	return bPerMap ? g_iPlayerMapBuys[id][iItemId] : g_iPlayerRoundBuys[id][iItemId];
}

public bool:Native_BuyItem(iPlugin, iParams)
{
	#pragma unused iPlugin, iParams
	new id = get_param(1);
	new iItemId = get_param(2);
	new bool:bFree = bool:get_param(3);

	return BuyItemInternal(id, iItemId, bFree, true);
}

public bool:Native_OpenMenu(iPlugin, iParams)
{
	#pragma unused iPlugin, iParams
	new id = get_param(1);
	new RezeShopCategory:iCategory = RezeShopCategory:get_param(2);

	return OpenShopMenuInternal(id, iCategory);
}

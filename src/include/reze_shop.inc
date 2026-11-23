#if defined _reze_shop_included
	#endinput
#endif
#define _reze_shop_included

#include <reze_const>

/**
 * ============================================================================
 * Modular Extra Items & Active Skills Shop API
 * ============================================================================
 */

/**
 * Registers an Extra Item or Active Skill into the unified ReZE Shop.
 * Prices, cooldowns, limits, and enabled flags can be overridden in shop.json
 * by matching `key`.
 *
 * @param key                   Unique lowercase identifier (e.g. "antidote", "napalm_pack")
 * @param name                  Display name
 * @param desc                  Short description shown in menu/chat
 * @param cost                  Default credit cost
 * @param team_mask             Allowed RezeShopTeamMask bitflags
 * @param category              RezeShopCategory
 * @param cooldown              Per-player cooldown in seconds (0.0 = none)
 * @param limit_per_round       Per-player purchase cap per round (0 = unlimited)
 * @param limit_per_map         Per-player purchase cap per map (0 = unlimited)
 * @param limit_global_round    Server-wide purchase cap per round (0 = unlimited)
 * @param admin_flags           Required AMXX flags (0 = open to all)
 * @return                      Registered item ID (>= 0), or REZE_INVALID_ID
 */
native reze_shop_register_item(
	const key[],
	const name[],
	const desc[],
	cost,
	RezeShopTeamMask:team_mask = REZE_SHOP_TEAM_HUMAN,
	RezeShopCategory:category = REZE_SHOP_ITEM,
	Float:cooldown = 0.0,
	limit_per_round = 0,
	limit_per_map = 0,
	limit_global_round = 0,
	admin_flags = 0
);

/**
 * Looks up a shop item ID by key. Returns REZE_INVALID_ID if not found.
 */
native reze_shop_find_item(const key[]);

/**
 * Returns total registered shop items.
 */
native reze_shop_get_item_count();

/**
 * Retrieves shop item metadata.
 */
native bool:reze_shop_get_item_key(item_id, output[], maxlen);
native bool:reze_shop_get_item_name(item_id, output[], maxlen);
native reze_shop_get_item_cost(item_id);

/**
 * Dynamically adjusts item cost or enabled state at runtime.
 */
native bool:reze_shop_set_item_cost(item_id, new_cost);
native bool:reze_shop_set_item_enabled(item_id, bool:enabled);
native bool:reze_shop_is_item_enabled(item_id);

/**
 * Returns remaining cooldown seconds for `id` on `item_id` (0.0 if ready).
 */
native Float:reze_shop_get_cooldown_left(id, item_id);

/**
 * Returns how many times `id` purchased `item_id` this round (or this map if `per_map` is true).
 */
native reze_shop_get_player_purchases(id, item_id, bool:per_map = false);

/**
 * Attempts to purchase/activate `item_id` for `id`, validating team, state,
 * limits, cooldowns, flags, and credits (unless `free` is true).
 *
 * @return              true if purchase succeeded
 */
native bool:reze_shop_buy_item(id, item_id, bool:free = false);

/**
 * Opens the unified ReZE Shop menu for `id` (optionally filtered to a category).
 */
native bool:reze_shop_open_menu(id, RezeShopCategory:category = REZE_SHOP_CAT_ALL);

/**
 * ============================================================================
 * Shop Forwards
 * ============================================================================
 */

/**
 * Fired before a shop purchase completes.
 * Listeners may adjust `cost` by reference (e.g. discounts) or return
 * REZE_SUPERCEDE to reject the purchase.
 */
forward reze_fw_shop_buy_pre(id, item_id, &cost);

/**
 * Fired after a shop purchase succeeds and credits have been deducted.
 * Item/skill addons execute their item delivery or skill activation here.
 */
forward reze_fw_shop_buy_post(id, item_id, cost);

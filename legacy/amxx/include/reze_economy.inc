#if defined _reze_economy_included
	#endinput
#endif
#define _reze_economy_included

#include <reze_const>

/**
 * ============================================================================
 * ZE Credits Economy & Pluggable Storage API
 * ============================================================================
 */

/**
 * Returns the player's current credit balance.
 */
native reze_econ_get_credits(id);

/**
 * Sets the player's credit balance directly (clamped to >= 0).
 */
native bool:reze_econ_set_credits(id, amount, RezeCreditReason:reason = REZE_CREDIT_API);

/**
 * Adds (or subtracts if negative) credits to/from `id`.
 * Runs reze_fw_credits_change_pre (cancellable/modifiable) and reze_fw_credits_changed.
 *
 * @param id            Player index
 * @param delta         Credit delta (positive or negative)
 * @param reason        Transaction reason
 * @param notify        If true, displays a brief reward notification to the player
 * @return              Player's updated balance
 */
native reze_econ_add_credits(id, delta, RezeCreditReason:reason = REZE_CREDIT_API, bool:notify = false);

/**
 * Returns true if `id` has at least `cost` credits.
 */
native bool:reze_econ_can_afford(id, cost);

/**
 * Atomically deducts `cost` credits if the player can afford it.
 *
 * @return              true if deducted, false if insufficient balance or blocked
 */
native bool:reze_econ_take_credits(id, cost, RezeCreditReason:reason = REZE_CREDIT_PURCHASE);

/**
 * Returns true if the player's persisted balance has finished loading.
 */
native bool:reze_econ_is_loaded(id);

/**
 * Saves a player's current balance via the active storage backend (nVault or custom).
 */
native bool:reze_econ_save_player(id);

/**
 * Saves all connected loaded players' balances immediately.
 */
native bool:reze_econ_save_all();

/**
 * Copies the configured display name of the currency (e.g. "Ammo Points" / "Credits") into `output`.
 */
native reze_econ_get_currency_name(output[], maxlen);

/**
 * ============================================================================
 * XP & Level Progression API
 * ============================================================================
 */

/**
 * Returns the player's current cumulative XP.
 */
native reze_econ_get_xp(id);

/**
 * Returns the player's current progression level (>= 1).
 */
native reze_econ_get_level(id);

/**
 * Returns the cumulative XP threshold required to reach the player's next level.
 */
native reze_econ_get_next_level_xp(id);

/**
 * Adds (or subtracts if negative) XP to `id`, recalculating their level and
 * firing reze_fw_econ_level_up() if one or more levels were gained.
 *
 * @param id            Player index
 * @param amount        XP delta to add
 * @param reason        Optional short reason label (e.g. "infect", "escape")
 * @return              Player's updated cumulative XP
 */
native reze_econ_add_xp(id, amount, const reason[] = "");

/**
 * ============================================================================
 * Economy, Progression & Storage Forwards
 * ============================================================================
 */

/**
 * Fired when a player gains one or more progression levels.
 */
forward reze_fw_econ_level_up(id, new_level, old_level);

/**
 * Fired before credits are added/removed via reze_econ_add_credits().
 * Listeners may scale `delta` by reference (e.g. VIP multiplier) or return
 * REZE_SUPERCEDE to cancel the transaction.
 */
forward reze_fw_credits_change_pre(id, &delta, RezeCreditReason:reason);

/**
 * Fired after a player's credit balance changes.
 */
forward reze_fw_credits_changed(id, old_amount, new_amount, RezeCreditReason:reason);

/**
 * Fired when reze_economy requests a player's saved credits on join.
 * External storage plugins (e.g. SQLx/MySQL) should return REZE_SUPERCEDE
 * to suppress built-in nVault loading and call reze_econ_set_credits() once fetched.
 */
forward reze_fw_econ_load_pre(id, const authid[]);

/**
 * Fired when reze_economy requests saving a player's credits.
 * External storage plugins should return REZE_SUPERCEDE to suppress nVault saving.
 */
forward reze_fw_econ_save_pre(id, const authid[], credits);

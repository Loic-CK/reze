#if defined _reze_classes_included
	#endinput
#endif
#define _reze_classes_included

#include <reze_const>

/**
 * ============================================================================
 * Class Registry & Player Class API
 * ============================================================================
 */

/**
 * Registers a Human, Zombie, First-Zombie, Boss, or Hero class.
 * Data-driven classes from classes.json are registered through this same pipeline.
 *
 * @param key           Unique lowercase key (e.g. "zm_fast", "hm_scout")
 * @param name          Display name
 * @param desc          Short description shown in class selection menu
 * @param team          REZE_TEAM_HUMAN or REZE_TEAM_ZOMBIE
 * @param role          Role this class targets (e.g. REZE_ROLE_ZOMBIE, REZE_ROLE_FIRST_ZOMBIE)
 * @param health        Base max health
 * @param armor         Base starting armor
 * @param speed         Base maxspeed (units/sec, e.g. 250.0)
 * @param gravity       Base gravity scale (1.0 = normal)
 * @param knockback_res Base incoming knockback multiplier (1.0 = normal, 0.7 = 30% resist)
 * @param damage_mult   Base outgoing damage multiplier (1.0 = normal)
 * @param model         Player model short name for rg_set_user_model (empty = default)
 * @param claw_vmodel   View model path for zombie claws/knife (empty = default)
 * @param claw_pmodel   Weapon model path for zombie claws/knife (empty = default)
 * @param flags         Required AMXX admin flags (0 = available to everyone)
 * @return              Class ID (>= 0), or REZE_INVALID_ID on error
 */
native reze_class_register(
	const key[],
	const name[],
	const desc[],
	RezeTeam:team,
	RezeRole:role,
	Float:health,
	Float:armor,
	Float:speed,
	Float:gravity,
	Float:knockback_res,
	Float:damage_mult,
	const model[] = "",
	const claw_vmodel[] = "",
	const claw_pmodel[] = "",
	flags = 0
);

/**
 * Looks up a registered class ID by key. Returns REZE_INVALID_ID if not found.
 */
native reze_class_find(const key[]);

/**
 * Returns total registered classes (pass REZE_TEAM_NONE for all teams).
 */
native reze_class_get_count(RezeTeam:team = REZE_TEAM_NONE);

/**
 * Retrieves class metadata.
 */
native bool:reze_class_get_key(class_id, output[], maxlen);
native bool:reze_class_get_name(class_id, output[], maxlen);
native bool:reze_class_get_desc(class_id, output[], maxlen);
native RezeTeam:reze_class_get_team(class_id);
native RezeRole:reze_class_get_role(class_id);
native Float:reze_class_get_base_stat(class_id, RezeStatType:stat);

/**
 * Returns the player's currently active class ID, or REZE_INVALID_ID.
 */
native reze_class_get_player(id);

/**
 * Returns the player's preferred next class ID for the given team.
 */
native reze_class_get_next(id, RezeTeam:team);

/**
 * Sets the player's active class (runs reze_fw_class_select_pre).
 *
 * @param id            Player index
 * @param class_id      Registered class ID
 * @param apply_now     If true, immediately reapplies HP/stats/model
 * @return              true on success
 */
native bool:reze_class_set_player(id, class_id, bool:apply_now = true);

/**
 * Stores the player's chosen class for future spawns/infections on `team`.
 */
native bool:reze_class_set_next(id, RezeTeam:team, class_id);

/**
 * Reapplies the player's active class (base stats, effective modifiers, models).
 */
native bool:reze_class_apply(id);

/**
 * ============================================================================
 * Safe Batched Model Queue (SVC_BAD Prevention)
 * ============================================================================
 */

/**
 * Enqueues a throttled rg_set_user_model() update so mass team/class changes
 * never saturate client reliable buffers.
 */
native reze_model_queue_set(id, const model[], bool:update_index = true);

/**
 * Enqueues a throttled rg_reset_user_model() reset.
 */
native reze_model_queue_reset(id, bool:update_index = true);

/**
 * ============================================================================
 * Composable Stat Modifiers / Buffs API
 *
 * Addons NEVER overwrite raw maxspeed/gravity directly. Instead, register a
 * keyed modifier (e.g. source_key = "frost_nade", "adrenaline", "rage").
 * Re-adding the same (id, stat, source_key) updates value & refreshes timer.
 * ============================================================================
 */

/**
 * Adds or updates a stat modifier on a player.
 *
 * @param id            Player index
 * @param stat          Target RezeStatType
 * @param source_key    Unique source tag owned by caller (e.g. "frost_nade")
 * @param op            REZE_MOD_ADD, REZE_MOD_MUL, or REZE_MOD_OVERRIDE
 * @param value         Modifier value
 * @param duration      Lifetime in seconds (<= 0.0 = persistent until removed/reset)
 * @param priority      Tie-breaker for REZE_MOD_OVERRIDE (higher wins)
 * @return              true on success
 */
native bool:reze_stat_add_modifier(
	id,
	RezeStatType:stat,
	const source_key[],
	RezeModOp:op,
	Float:value,
	Float:duration = 0.0,
	priority = 0
);

/**
 * Removes a single stat modifier matching (id, stat, source_key).
 */
native bool:reze_stat_remove_modifier(id, RezeStatType:stat, const source_key[]);

/**
 * Removes all modifiers across all stats belonging to `source_key`.
 * Returns number of removed modifiers.
 */
native reze_stat_clear_source(id, const source_key[]);

/**
 * Clears all active stat modifiers on a player and recomputes base stats.
 */
native reze_stat_clear_all(id);

/**
 * Checks whether a modifier matching (id, stat, source_key) is currently active.
 */
native bool:reze_stat_has_modifier(id, RezeStatType:stat, const source_key[]);

/**
 * Returns the cached effective value for `stat` on `id` in O(1).
 */
native Float:reze_stat_get_effective(id, RezeStatType:stat);

/**
 * Forces immediate recomputation and pushes speed/gravity to ReGameDLL.
 */
native reze_stat_recompute(id);

/**
 * ============================================================================
 * Class & Stat Forwards
 * ============================================================================
 */

/**
 * Fired before a player switches to `class_id`.
 * Return REZE_SUPERCEDE to reject the selection.
 */
forward reze_fw_class_select_pre(id, class_id);

/**
 * Fired after a player's class stats and models have been applied.
 */
forward reze_fw_class_applied(id, class_id);

/**
 * Fired whenever a player's effective stat value changes.
 */
forward reze_fw_stat_changed(id, RezeStatType:stat, Float:new_value);

/**
 * Fired when a timed stat modifier expires automatically.
 */
forward reze_fw_modifier_expired(id, RezeStatType:stat, const source_key[]);

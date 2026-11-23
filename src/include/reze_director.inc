#if defined _reze_director_included
	#endinput
#endif
#define _reze_director_included

#include <reze_const>

/**
 * ============================================================================
 * ZE Map Intelligence, Defend Timers & Trigger Callouts
 * ============================================================================
 */

/**
 * Starts (or replaces) the active synced HUD defend countdown timer.
 *
 * @param duration      Defend duration in seconds
 * @param label         HUD label (e.g. "DEFEND GATE", "HELICOPTER DEPARTING")
 * @param activator     Player who triggered the event (0 for map/system)
 */
native reze_director_start_defend(Float:duration, const label[] = "DEFEND", activator = 0);

/**
 * Stops the currently active defend timer immediately.
 */
native reze_director_stop_defend();

/**
 * Returns true if a defend timer is currently counting down.
 */
native bool:reze_director_is_defending();

/**
 * Returns remaining seconds on the active defend timer (0.0 if inactive).
 */
native Float:reze_director_get_defend_left();

/**
 * Copies the active defend timer label into `output`.
 */
native reze_director_get_defend_label(output[], maxlen);

/**
 * Broadcasts a formatted trigger callout (and optionally starts a defend timer).
 */
native reze_director_announce_trigger(activator, const text[], Float:defend_secs = 0.0);

/**
 * ============================================================================
 * Stage & Dynamic Boss Tracking
 * ============================================================================
 */

/**
 * Returns the current map stage index (1-indexed, defaults to 1).
 */
native reze_director_get_stage();

/**
 * Sets the current map stage index and optional display name.
 */
native reze_director_set_stage(stage, const name[] = "");

/**
 * Copies the current map stage display name into `output`.
 */
native reze_director_get_stage_name(output[], maxlen);

/**
 * Registers a map entity (e.g. func_breakable boss) or boss player for HUD
 * boss-bar tracking and dynamic alive-human HP scaling.
 *
 * @param ent           Entity index (func_breakable or player)
 * @param name          Boss display name
 * @param base_hp       Base HP
 * @param hp_per_human  Additional HP added per alive human at activation
 * @return              true on success
 */
native bool:reze_director_register_boss(ent, const name[], Float:base_hp, Float:hp_per_human = 0.0);

/**
 * Unregisters a boss entity (pass 0 to clear all tracked bosses).
 */
native reze_director_clear_boss(ent = 0);

/**
 * Queries the currently active boss for HUD rendering.
 *
 * @return              Boss entity index, or 0 if no active boss
 */
native reze_director_get_active_boss(&Float:hp = 0.0, &Float:max_hp = 0.0, name[] = "", maxlen = 0);

/**
 * ============================================================================
 * Escape Zones & Win Triggers
 * ============================================================================
 */

/**
 * Creates a dynamic box trigger zone that completes the escape when touched by a human.
 *
 * @return              Created entity index, or REZE_INVALID_ID on failure
 */
native reze_director_create_escape_zone(const Float:mins[3], const Float:maxs[3], const label[] = "ESCAPE");

/**
 * Programmatically triggers a human escape victory (awards escape credits and ends round).
 */
native bool:reze_director_trigger_escape(activator = 0);

/**
 * ============================================================================
 * Leader, Semiclip, Unstuck & AFK API
 * ============================================================================
 */

/**
 * Returns the current human leader player index, or 0 if none.
 */
native reze_director_get_leader();

/**
 * Assigns (or clears with 0) the current human leader.
 */
native bool:reze_director_set_leader(id);

/**
 * Attempts to safely unstuck `id` using hull-tested radial offsets.
 *
 * @return              true if the player was moved to a valid free position
 */
native bool:reze_director_unstuck_player(id);

/**
 * Gets or sets ReHLDS RH_SV_AllowPhysent teammate semiclip state.
 */
native bool:reze_director_get_semiclip();
native reze_director_set_semiclip(bool:enabled);

/**
 * Returns how many seconds `id` has been stationary/AFK.
 */
native Float:reze_director_get_afk_time(id);

/**
 * ============================================================================
 * Director Forwards
 * ============================================================================
 */

/**
 * Fired when a defend timer begins.
 */
forward reze_fw_defend_start(Float:duration, const label[], activator);

/**
 * Fired when a defend timer reaches zero or is completed.
 */
forward reze_fw_defend_end(const label[]);

/**
 * Fired when a map trigger/button/game_text event is detected by the Director.
 */
forward reze_fw_trigger_activated(ent, activator, const targetname[], const message[]);

/**
 * Fired when the map stage changes.
 */
forward reze_fw_stage_changed(old_stage, new_stage, const stage_name[]);

/**
 * Fired when a tracked boss becomes active.
 */
forward reze_fw_boss_spawn(ent, const name[], Float:max_hp);

/**
 * Fired when a tracked boss is defeated.
 */
forward reze_fw_boss_killed(ent, killer, const name[]);

/**
 * Fired when the human escape condition is triggered.
 * Return REZE_SUPERCEDE to handle victory transition manually.
 */
forward reze_fw_escape_triggered(activator);

/**
 * Fired when the designated human leader changes.
 */
forward reze_fw_leader_changed(old_leader, new_leader);

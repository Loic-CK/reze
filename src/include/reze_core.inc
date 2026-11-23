#if defined _reze_core_included
	#endinput
#endif
#define _reze_core_included

#include <reze_const>

#if !defined REZE_NO_AUTOREQ
	#pragma reqlib reze_core
#endif

/**
 * ============================================================================
 * Game State & Round Queries
 * ============================================================================
 */

/**
 * Returns the current ReZE match state.
 */
native RezeGameState:reze_get_game_state();

/**
 * Returns the current round counter since map start (1-indexed after first start).
 */
native reze_get_round_number();

/**
 * Returns seconds remaining in the current state (e.g. warmup or countdown),
 * or 0.0 if the state has no fixed countdown timer.
 */
native Float:reze_get_state_time_left();

/**
 * Returns elapsed seconds since the current round began.
 */
native Float:reze_get_round_elapsed();

/**
 * Returns the number of alive humans (cached O(1)).
 */
native reze_get_alive_humans();

/**
 * Returns the number of alive zombies (cached O(1)).
 */
native reze_get_alive_zombies();

/**
 * Returns the number of active (non-spectator) connected players.
 */
native reze_get_total_active_players();

/**
 * Forces the current round to end with a ReZE win reason.
 *
 * @param reason        Win reason (maps to CS WinStatus + ReZE announcements)
 * @param delay         Seconds before next round starts
 * @return              true if round end was triggered, false if already ending
 */
native bool:reze_end_round(RezeWinReason:reason, Float:delay = 5.0);

/**
 * ============================================================================
 * Player State & Role API
 * ============================================================================
 */

/**
 * Returns the player's logical ReZE team.
 */
native RezeTeam:reze_get_player_team(id);

/**
 * Returns the player's fine-grained ReZE role.
 */
native RezeRole:reze_get_player_role(id);

/**
 * Convenience predicates (O(1) state-array lookups).
 */
native bool:reze_is_human(id);
native bool:reze_is_zombie(id);
native bool:reze_is_first_zombie(id);
native bool:reze_is_boss(id);
native bool:reze_is_hero(id);

/**
 * Infects a human player, running reze_fw_infect_pre (cancellable) and
 * reze_fw_infect_post, updating CS team/score/model/class safely.
 *
 * @param victim        Player index to infect
 * @param attacker      Attacker player index (0 for environment/system)
 * @param reason        Infection cause
 * @param silent        If true, suppresses default infection broadcast/sound
 * @return              true if player was infected, false if blocked/invalid
 */
native bool:reze_infect_player(victim, attacker = 0, RezeInfectReason:reason = REZE_INFECT_API, bool:silent = false);

/**
 * Converts a zombie (or unassigned) player into a human, running
 * reze_fw_humanize_pre (cancellable) and reze_fw_humanize_post.
 *
 * @param id            Player index
 * @param reason        Humanization cause
 * @param silent        If true, suppresses default broadcast/sound
 * @return              true if humanized, false if blocked/invalid
 */
native bool:reze_humanize_player(id, RezeHumanReason:reason = REZE_HUMAN_API, bool:silent = false);

/**
 * Updates a player's specialized role (e.g. REZE_ROLE_BOSS or REZE_ROLE_HERO)
 * within their current team.
 *
 * @param id            Player index
 * @param role          New RezeRole
 * @return              true on success
 */
native bool:reze_set_player_role(id, RezeRole:role);

/**
 * Respawns a player cleanly via ReAPI rg_round_respawn and assigns their ReZE team.
 *
 * @param id            Player index
 * @param team          Target team on respawn (default: REZE_TEAM_ZOMBIE)
 * @return              true if respawned
 */
native bool:reze_respawn_player(id, RezeTeam:team = REZE_TEAM_ZOMBIE);

/**
 * ============================================================================
 * Round Mode Registry
 * ============================================================================
 */

/**
 * Registers a pluggable round mode (e.g. "classic", "multi", "nemesis", "swarm").
 *
 * @param key           Unique lowercase identifier (e.g. "nemesis")
 * @param name          Display name (or LANG key)
 * @param min_players   Minimum active players required to roll this mode
 * @param weight        Selection weight (0 = manual/admin-only, never auto-rolled)
 * @param allow_respawn Whether zombie respawning is allowed in this mode
 * @param allow_shop    Whether shop purchases are allowed in this mode
 * @return              Registered mode ID (>= 0), or REZE_INVALID_ID on failure
 */
native reze_register_mode(const key[], const name[], min_players = 2, weight = 100, bool:allow_respawn = true, bool:allow_shop = true);

/**
 * Looks up a round mode ID by key. Returns REZE_INVALID_ID if not found.
 */
native reze_find_mode(const key[]);

/**
 * Returns the total number of registered round modes.
 */
native reze_get_mode_count();

/**
 * Returns the active mode ID for the current round (or REZE_INVALID_ID).
 */
native reze_get_current_mode();

/**
 * Returns the forced next-round mode ID, or REZE_INVALID_ID if automatic.
 */
native reze_get_next_mode();

/**
 * Forces a specific round mode for the next round (pass REZE_INVALID_ID to clear).
 */
native bool:reze_set_next_mode(mode_id);

/**
 * Retrieves metadata for a registered round mode.
 */
native bool:reze_get_mode_key(mode_id, output[], maxlen);
native bool:reze_get_mode_name(mode_id, output[], maxlen);
native bool:reze_is_mode_respawn_allowed(mode_id);
native bool:reze_is_mode_shop_allowed(mode_id);

/**
 * ============================================================================
 * Built-In Micro-Profiler (`reze_perf`)
 * ============================================================================
 */

/**
 * Begins a timed profiler sample for `label`. Returns a sample token.
 */
native reze_perf_begin(const label[]);

/**
 * Ends a timed profiler sample and records elapsed milliseconds.
 */
native reze_perf_end(token);

/**
 * Returns rolling average execution time in ms for `label`.
 */
native Float:reze_perf_get_avg_ms(const label[]);

/**
 * Returns peak execution time in ms for `label`.
 */
native Float:reze_perf_get_max_ms(const label[]);

/**
 * ============================================================================
 * Core Forwards
 * ============================================================================
 */

/**
 * Fired when the ReZE state machine transitions between states.
 */
forward reze_fw_state_changed(RezeGameState:old_state, RezeGameState:new_state);

/**
 * Fired at the beginning of a new round (after map cleanup / player spawn setup).
 */
forward reze_fw_round_start(round_num);

/**
 * Fired once per second during REZE_STATE_COUNTDOWN.
 */
forward reze_fw_countdown_tick(seconds_left);

/**
 * Fired before a round mode is chosen/started.
 * Return REZE_SUPERCEDE to veto this candidate mode.
 */
forward reze_fw_mode_select_pre(mode_id);

/**
 * Fired when the countdown ends and the selected round mode begins.
 * Mode addons perform their mode-specific zombie/boss/hero selection here.
 */
forward reze_fw_mode_start(mode_id);

/**
 * Fired when a round ends.
 */
forward reze_fw_round_end(RezeWinReason:reason, mode_id);

/**
 * Fired before a player is infected.
 * Return REZE_SUPERCEDE to block the infection (e.g. immunity, shield, custom rule).
 */
forward reze_fw_infect_pre(victim, attacker, RezeInfectReason:reason);

/**
 * Fired after a player has been infected.
 */
forward reze_fw_infect_post(victim, attacker, RezeInfectReason:reason);

/**
 * Fired before a player is humanized.
 * Return REZE_SUPERCEDE to block humanization.
 */
forward reze_fw_humanize_pre(id, RezeHumanReason:reason);

/**
 * Fired after a player has been humanized.
 */
forward reze_fw_humanize_post(id, RezeHumanReason:reason);

/**
 * Fired after a player spawns and ReZE has initialized their team state.
 */
forward reze_fw_player_spawn_post(id, RezeTeam:team);

/**
 * Consolidated 10 Hz (0.1s) core scheduler tick.
 * Use instead of creating dozens of per-plugin set_task() timers.
 */
forward reze_fw_tick_10hz(Float:gametime);

/**
 * Consolidated 1 Hz (1.0s) core scheduler tick.
 * Ideal for HUD refreshes, cooldown checks, AFK checks, and countdowns.
 */
forward reze_fw_tick_1hz(Float:gametime);

#if defined _reze_combat_included
	#endinput
#endif
#define _reze_combat_included

#include <cssdk_const>
#include <reze_const>

/**
 * ============================================================================
 * Knockback v2, Infection & Damage Tracking API
 * ============================================================================
 */

/**
 * Gets the configured base knockback power for a CS weapon ID.
 */
native Float:reze_combat_get_weapon_kb(WeaponIdType:weapon_id);

/**
 * Overrides the base knockback power for a CS weapon ID at runtime.
 */
native bool:reze_combat_set_weapon_kb(WeaponIdType:weapon_id, Float:power);

/**
 * Applies a ReZE-scaled knockback impulse vector to `victim`.
 *
 * @param victim        Target player index
 * @param attacker      Attacker index (0 if environmental/grenade)
 * @param force         Scalar impulse magnitude (units/sec)
 * @param dir           Normalized direction vector
 * @param z_boost       Optional upward lift velocity
 */
native reze_combat_apply_knockback(victim, attacker, Float:force, const Float:dir[3], Float:z_boost = 0.0);

/**
 * Returns total damage dealt by `id` during the current round.
 */
native Float:reze_combat_get_round_damage(id);

/**
 * Returns total damage dealt by `attacker` to `victim` during the current round.
 */
native Float:reze_combat_get_damage_to(attacker, victim);

/**
 * Returns the player index of the round's top damager (0 if none).
 */
native reze_combat_get_top_damager(&Float:out_damage = 0.0);

/**
 * Returns the primary assister for `victim` (excluding `killer`) who dealt at
 * least `min_ratio` of victim's max health, or 0 if none.
 */
native reze_combat_get_assister(victim, killer, Float:min_ratio = 0.15);

/**
 * Returns true if `id` currently has anti-re-infection grace immunity.
 */
native bool:reze_combat_has_infect_grace(id);

/**
 * Grants anti-re-infection grace immunity to `id` for `duration` seconds.
 */
native reze_combat_set_infect_grace(id, Float:duration);

/**
 * ============================================================================
 * Pluggable Custom Grenade Registry
 * ============================================================================
 */

/**
 * Registers a custom grenade type bound to a base CS grenade slot.
 *
 * @param key                   Unique lowercase identifier (e.g. "napalm", "frost", "flare", "infect")
 * @param name                  Display name
 * @param slot                  Base CS grenade slot (REZE_GRENADE_HE/FLASH/SMOKE)
 * @param trail_rgb             RGB trail color ({0,0,0} disables trail)
 * @param glow_rgb              RGB entity glow shell ({0,0,0} disables glow)
 * @param fuse_time             Custom fuse duration in seconds (< 0.0 = default CS fuse)
 * @param detonate_on_impact    If true, detonates on first solid contact
 * @return                      Registered grenade ID (>= 0), or REZE_INVALID_ID
 */
native reze_grenade_register(
	const key[],
	const name[],
	RezeGrenadeSlot:slot,
	const trail_rgb[3] = {255, 255, 255},
	const glow_rgb[3] = {0, 0, 0},
	Float:fuse_time = -1.0,
	bool:detonate_on_impact = false
);

/**
 * Looks up a registered custom grenade ID by key. Returns REZE_INVALID_ID if not found.
 */
native reze_grenade_find(const key[]);

/**
 * Gives `count` custom grenade(s) of `grenade_id` to `id` and binds their slot.
 */
native bool:reze_grenade_give(id, grenade_id, count = 1);

/**
 * Gets the custom grenade ID currently assigned to `id`'s `slot` (or REZE_INVALID_ID).
 */
native reze_grenade_get_player_type(id, RezeGrenadeSlot:slot);

/**
 * Assigns a custom grenade ID to `id`'s `slot` (pass REZE_INVALID_ID for vanilla).
 */
native bool:reze_grenade_set_player_type(id, RezeGrenadeSlot:slot, grenade_id);

/**
 * Returns the custom grenade ID attached to a live thrown grenade entity,
 * or REZE_INVALID_ID for a vanilla grenade.
 */
native reze_grenade_get_entity_type(ent);

/**
 * ============================================================================
 * Combat Forwards
 * ============================================================================
 */

/**
 * Fired before knockback velocity is applied to a victim.
 * Listeners may scale `force` by reference or return REZE_SUPERCEDE to cancel knockback.
 */
forward reze_fw_knockback_pre(victim, attacker, WeaponIdType:weapon_id, hitgroup, &Float:force);

/**
 * Fired after valid combat damage is dealt between opposing teams.
 */
forward reze_fw_damage_dealt(victim, attacker, WeaponIdType:weapon_id, Float:damage, hitgroup, bits_dmg_type);

/**
 * Fired when a player earns a kill or infection assist.
 */
forward reze_fw_assist(assister, killer, victim, Float:damage_dealt);

/**
 * Fired when a player throws a registered custom grenade.
 */
forward reze_fw_grenade_throw(id, ent, grenade_id, RezeGrenadeSlot:slot);

/**
 * Fired when a registered custom grenade detonates.
 * Return REZE_SUPERCEDE to suppress the default CS explosion/flash/smoke behavior.
 */
forward reze_fw_grenade_explode(owner, ent, grenade_id, const Float:origin[3]);

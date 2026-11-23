#if defined _reze_config_included
	#endinput
#endif
#define _reze_config_included

#include <json>
#include <reze_const>

/**
 * ============================================================================
 * Cascading JSON Configuration API
 *
 * Resolution order (later layers deep-merge over earlier layers):
 *   1. configs/reze/core.json
 *   2. configs/reze/maps/prefixes/<prefix>.json   (e.g. ze.json for ze_*)
 *   3. configs/reze/maps/<mapname>.json           (e.g. ze_jurassicpark.json)
 *
 * All path lookups use dot notation (e.g. "combat.knockback.base_scale").
 * ============================================================================
 */

/**
 * Checks whether a dot-notation key exists in the merged configuration.
 */
native bool:reze_cfg_has(const path[]);

/**
 * Reads an integer value at `path`, returning `default_val` if absent or wrong type.
 */
native reze_cfg_get_int(const path[], default_val = 0);

/**
 * Reads a float value at `path`, returning `default_val` if absent or wrong type.
 */
native Float:reze_cfg_get_float(const path[], Float:default_val = 0.0);

/**
 * Reads a boolean value at `path`, returning `default_val` if absent or wrong type.
 */
native bool:reze_cfg_get_bool(const path[], bool:default_val = false);

/**
 * Reads a string value at `path` into `output`, copying `default_val` if absent.
 *
 * @return              Number of characters written to `output`
 */
native reze_cfg_get_string(const path[], output[], maxlen, const default_val[] = "");

/**
 * Returns a deep copy of the JSON subtree (object or array) at `path`.
 *
 * @note                The caller MUST free the returned handle with json_free()!
 * @return              JSON handle, or Invalid_JSON if `path` does not exist
 */
native JSON:reze_cfg_get_json(const path[]);

/**
 * Re-parses and deep-merges all config layers from disk, incrementing the
 * revision counter and firing reze_fw_config_reloaded().
 *
 * @return              true if core.json parsed cleanly
 */
native bool:reze_cfg_reload();

/**
 * Returns the monotonically increasing config revision number.
 */
native reze_cfg_get_revision();

/**
 * ============================================================================
 * Configuration Forwards
 * ============================================================================
 */

/**
 * Fired after the cascading JSON configuration is loaded or live-reloaded.
 * Modules should refresh their cached hot-path config values here.
 */
forward reze_fw_config_reloaded(revision);

#if defined _reze_const_included
	#endinput
#endif
#define _reze_const_included

#include <amxmodx>

/**
 * ReZE Engine Version
 */
#define REZE_VERSION_MAJOR      1
#define REZE_VERSION_MINOR      0
#define REZE_VERSION_PATCH      0
#define REZE_VERSION_STR        "1.0.0"
#define REZE_API_VERSION        100

/**
 * Module Library Names (registered via register_library() in plugin_natives())
 */
#define REZE_LIB_CORE           "reze_core"
#define REZE_LIB_CONFIG         "reze_config"
#define REZE_LIB_CLASSES        "reze_classes"
#define REZE_LIB_COMBAT         "reze_combat"
#define REZE_LIB_DIRECTOR       "reze_director"
#define REZE_LIB_ECONOMY        "reze_economy"
#define REZE_LIB_SHOP           "reze_shop"
#define REZE_LIB_HUD            "reze_hud"

/**
 * Common Limits & Sentinel Values
 */
#define REZE_INVALID_ID         -1
#define REZE_MAX_KEY_LEN        32
#define REZE_MAX_NAME_LEN       64
#define REZE_MAX_DESC_LEN       128
#define REZE_MAX_MODEL_LEN      64
#define REZE_MAX_PATH_LEN       128
#define REZE_MAX_MODIFIERS      32

/**
 * Forward Return Codes
 *
 * Pre-forwards are created with ET_CONTINUE so every listener executes and the
 * highest return value wins:
 *   REZE_SUPERCEDE (2) > REZE_HANDLED (1) > REZE_CONTINUE (0)
 */
#define REZE_CONTINUE           0
#define REZE_HANDLED            1
#define REZE_SUPERCEDE          2

/**
 * Core Round / Match State Machine
 */
enum RezeGameState
{
	REZE_STATE_WAITING = 0,     // Waiting for minimum players
	REZE_STATE_WARMUP,          // Map warmup / initial settle
	REZE_STATE_COUNTDOWN,       // Pre-infection countdown (humans running / positioning)
	REZE_STATE_ACTIVE,          // Zombies released, live escape round
	REZE_STATE_ROUND_END        // Round ended, transitioning to next round
};

/**
 * Logical ReZE Team (independent of CS engine team quirks)
 */
enum RezeTeam
{
	REZE_TEAM_NONE = 0,         // Unassigned / spectator
	REZE_TEAM_HUMAN,            // Counter-Terrorist
	REZE_TEAM_ZOMBIE            // Terrorist
};

/**
 * Fine-Grained Player Role
 */
enum RezeRole
{
	REZE_ROLE_NONE = 0,
	REZE_ROLE_HUMAN,            // Standard escaping human
	REZE_ROLE_ZOMBIE,           // Standard infected zombie
	REZE_ROLE_FIRST_ZOMBIE,     // Mother / First zombie selected at round start
	REZE_ROLE_BOSS,             // Special boss zombie (e.g. Nemesis)
	REZE_ROLE_HERO              // Special human (e.g. Survivor / Hero)
};

/**
 * Round Win Reasons
 */
enum RezeWinReason
{
	REZE_WIN_NONE = 0,
	REZE_WIN_HUMANS_ESCAPED,        // Humans triggered escape win zone / nuke
	REZE_WIN_HUMANS_SURVIVED,       // Round timer expired with humans alive
	REZE_WIN_HUMANS_ELIMINATED_ZM,  // All zombies eliminated (when respawn disabled)
	REZE_WIN_ZOMBIES_INFECTED_ALL,  // All humans infected or killed
	REZE_WIN_DRAW                   // Round draw / admin restart
};

/**
 * Infection Causes
 */
enum RezeInfectReason
{
	REZE_INFECT_CLAW = 0,       // Zombie melee claw attack
	REZE_INFECT_FIRST_ZOMBIE,   // Round-start infection countdown selection
	REZE_INFECT_GRENADE,        // Infection grenade detonation
	REZE_INFECT_LATE_JOIN,      // Late-joining player spawned as zombie
	REZE_INFECT_AFK,            // AFK human auto-converted to zombie
	REZE_INFECT_ADMIN,          // Admin console/menu command
	REZE_INFECT_API             // Addon / third-party native call
};

/**
 * Humanization Causes
 */
enum RezeHumanReason
{
	REZE_HUMAN_SPAWN = 0,       // Normal round-start human spawn
	REZE_HUMAN_ANTIDOTE,        // Antidote shop item / skill
	REZE_HUMAN_ADMIN,           // Admin console/menu command
	REZE_HUMAN_API              // Addon / third-party native call
};

/**
 * Composable Player Stat Types
 */
enum RezeStatType
{
	REZE_STAT_SPEED = 0,            // Max movement speed (units/sec)
	REZE_STAT_GRAVITY,              // Gravity scale (1.0 = normal sv_gravity)
	REZE_STAT_KNOCKBACK_TAKEN,      // Incoming knockback multiplier (1.0 = base)
	REZE_STAT_KNOCKBACK_DEALT,      // Outgoing knockback multiplier (1.0 = base)
	REZE_STAT_DAMAGE_DEALT,         // Outgoing damage multiplier (1.0 = base)
	REZE_STAT_DAMAGE_TAKEN,         // Incoming damage multiplier (1.0 = base)
	REZE_STAT_MAX_HEALTH,           // Max health (base HP + additive / mult)
	REZE_STAT_COUNT
};

/**
 * Composable Stat Modifier Operations
 *
 * Evaluation order:
 *   1. If any REZE_MOD_OVERRIDE modifiers exist, highest-priority override wins.
 *   2. Otherwise: (base + sum(REZE_MOD_ADD)) * product(REZE_MOD_MUL).
 */
enum RezeModOp
{
	REZE_MOD_ADD = 0,           // Flat additive delta
	REZE_MOD_MUL,               // Multiplicative factor
	REZE_MOD_OVERRIDE           // Absolute override (highest priority wins)
};

/**
 * Base CS Grenade Slot Carrying a Custom ReZE Grenade
 */
enum RezeGrenadeSlot
{
	REZE_GRENADE_HE = 0,        // weapon_hegrenade
	REZE_GRENADE_FLASH,         // weapon_flashbang
	REZE_GRENADE_SMOKE,         // weapon_smokegrenade
	REZE_GRENADE_SLOT_COUNT
};

/**
 * Shop Item Categories
 */
enum RezeShopCategory
{
	REZE_SHOP_CAT_ALL = -1,     // Filter sentinel for opening full menu
	REZE_SHOP_ITEM = 0,         // Instant / consumable extra item
	REZE_SHOP_SKILL,            // Active cooldown-based skill
	REZE_SHOP_WEAPON,           // Special weapon or grenade
	REZE_SHOP_UTILITY           // Armor, antidote, movement utility
};

/**
 * Shop Team/Role Availability Bitmask
 */
enum RezeShopTeamMask (<<= 1)
{
	REZE_SHOP_TEAM_NONE = 0,
	REZE_SHOP_TEAM_HUMAN = 1,
	REZE_SHOP_TEAM_ZOMBIE,
	REZE_SHOP_TEAM_FIRST_ZM,
	REZE_SHOP_TEAM_BOSS
};

#define REZE_SHOP_TEAM_ANY_ZOMBIE (REZE_SHOP_TEAM_ZOMBIE | REZE_SHOP_TEAM_FIRST_ZM | REZE_SHOP_TEAM_BOSS)
#define REZE_SHOP_TEAM_ALL        (REZE_SHOP_TEAM_HUMAN | REZE_SHOP_TEAM_ANY_ZOMBIE)

/**
 * Credit Transaction Reasons
 */
enum RezeCreditReason
{
	REZE_CREDIT_DAMAGE = 0,
	REZE_CREDIT_INFECT,
	REZE_CREDIT_KILL,
	REZE_CREDIT_ASSIST,
	REZE_CREDIT_ESCAPE,
	REZE_CREDIT_TRIGGER,
	REZE_CREDIT_SURVIVE,
	REZE_CREDIT_PURCHASE,
	REZE_CREDIT_ADMIN,
	REZE_CREDIT_API
};

/**
 * Inline utility helpers
 */
stock bool:reze_is_valid_player(const id)
{
	return (1 <= id <= MaxClients);
}

stock bool:reze_has_module(const lib[])
{
	return bool:LibraryExists(lib, LibType_Library);
}

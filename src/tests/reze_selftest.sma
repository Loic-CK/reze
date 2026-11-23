/**
 * ReZE Automated In-Server Integration Self-Test Suite
 *
 * Registers server console commands:
 *   reze_selftest_all
 *   reze_selftest_core
 *   reze_selftest_classes
 *   reze_selftest_combat
 *   reze_selftest_director
 *   reze_selftest_economy
 *   reze_selftest_reload
 *
 * Emits deterministic markers consumed by tests/run_server_test.sh:
 *   [REZE_TEST] PASS: <case>
 *   [REZE_TEST] FAIL: <case> (<reason>)
 *   [REZE_TEST] DONE: <suite>
 */

#include <amxmodx>
#include <json>
#include <reapi>

#define REZE_NO_AUTOREQ
#include <reze>

#define PLUGIN_NAME     "ReZE Self-Test Suite"
#define PLUGIN_VERSION  REZE_VERSION_STR
#define PLUGIN_AUTHOR   "ReZE QA"

#define TASK_MOD_EXPIRY 88421

// Observed forward counters / flags
new g_iTick10HzCount;
new g_iTick1HzCount;
new g_iStateChangeCount;
new g_iConfigReloadCount;
new g_iLastConfigRevision;

new bool:g_bVetoNextInfect;
new bool:g_bSawInfectPost;
new g_iLastInfectedVictim;
new bool:g_bSawHumanizePost;
new g_iLastHumanizedId;

new bool:g_bSawDamageDealt;
new bool:g_bSawDefendStart;
new bool:g_bSawStageChanged;
new bool:g_bSawBossSpawn;
new bool:g_bSawLeaderChanged;
new bool:g_bSawCreditsChanged;
new bool:g_bSawLevelUp;
new g_iLastLevelUpNew;
new g_iLastLevelUpOld;
new bool:g_bVetoNextShopBuy;
new bool:g_bSawShopBuyPost;

new bool:g_bSawTimedModExpired;
new g_iTimedExpiryBot;
new Float:g_flTimedExpiryBaseSpeed;
new bool:g_bAllSuitePendingExpiry;

// Cached IDs registered by selftest (avoid duplicate registration on repeated runs)
new g_iTestModeId = REZE_INVALID_ID;
new g_iTestClassId = REZE_INVALID_ID;
new g_iTestGrenadeId = REZE_INVALID_ID;
new g_iTestSkillId = REZE_INVALID_ID;
new g_iTestLimitedItemId = REZE_INVALID_ID;

public plugin_natives()
{
	set_native_filter("NativeFilter");
}

public NativeFilter(const name[], index, trap)
{
	#pragma unused index
	if (!trap && strncmp(name, "reze_", 5) == 0)
	{
		return PLUGIN_HANDLED;
	}
	return PLUGIN_CONTINUE;
}

public plugin_init()
{
	register_plugin(PLUGIN_NAME, PLUGIN_VERSION, PLUGIN_AUTHOR);

	register_srvcmd("reze_selftest_all",      "SrvCmd_TestAll");
	register_srvcmd("reze_selftest_core",     "SrvCmd_TestCore");
	register_srvcmd("reze_selftest_classes",  "SrvCmd_TestClasses");
	register_srvcmd("reze_selftest_combat",   "SrvCmd_TestCombat");
	register_srvcmd("reze_selftest_director", "SrvCmd_TestDirector");
	register_srvcmd("reze_selftest_economy",  "SrvCmd_TestEconomy");
	register_srvcmd("reze_selftest_reload",   "SrvCmd_TestReload");
}

public plugin_end()
{
	remove_task(TASK_MOD_EXPIRY);
}

// ============================================================================
// Assertion & Player Helpers
// ============================================================================

stock TestPass(const name[])
{
	server_print("[REZE_TEST] PASS: %s", name);
}

stock TestFail(const name[], const fmt[], any:...)
{
	new reason[192];
	vformat(reason, charsmax(reason), fmt, 3);
	server_print("[REZE_TEST] FAIL: %s (%s)", name, reason);
}

stock bool:FloatNear(Float:a, Float:b, Float:eps = 0.05)
{
	return (floatabs(a - b) <= eps);
}

stock CollectAlivePlayers(out_ids[32], &count, RezeTeam:filter_team = REZE_TEAM_NONE)
{
	count = 0;
	new players[32], num;
	get_players(players, num, "ah");

	for (new i = 0; i < num; i++)
	{
		new id = players[i];
		if (filter_team != REZE_TEAM_NONE)
		{
			if (!reze_has_module(REZE_LIB_CORE) || reze_get_player_team(id) != filter_team)
			{
				continue;
			}
		}
		out_ids[count++] = id;
	}
}

/**
 * Ensures at least `min_humans` alive players are currently on REZE_TEAM_HUMAN
 * so infection/combat/shop tests have deterministic subjects without emptying
 * the human team.
 */
stock bool:EnsureAliveHumans(out_ids[32], &count, min_humans = 2)
{
	count = 0;
	if (!reze_has_module(REZE_LIB_CORE))
	{
		return false;
	}

	CollectAlivePlayers(out_ids, count, REZE_TEAM_HUMAN);
	if (count >= min_humans)
	{
		return true;
	}

	new all_alive[32], all_num;
	CollectAlivePlayers(all_alive, all_num, REZE_TEAM_NONE);
	for (new i = 0; i < all_num && count < min_humans; i++)
	{
		new id = all_alive[i];
		if (!reze_is_human(id))
		{
			reze_humanize_player(id, REZE_HUMAN_API, true);
		}
	}

	CollectAlivePlayers(out_ids, count, REZE_TEAM_HUMAN);
	return (count >= min_humans);
}

// ============================================================================
// Observed ReZE Forwards
// ============================================================================

public reze_fw_tick_10hz(Float:gametime)
{
	#pragma unused gametime
	g_iTick10HzCount++;
}

public reze_fw_tick_1hz(Float:gametime)
{
	#pragma unused gametime
	g_iTick1HzCount++;
}

public reze_fw_state_changed(RezeGameState:old_state, RezeGameState:new_state)
{
	#pragma unused old_state
	g_iStateChangeCount++;
	if (new_state == REZE_STATE_ACTIVE)
	{
		server_print("[REZE_TEST] STATE: ACTIVE (round=%d)", reze_get_round_number());
	}
}

public reze_fw_config_reloaded(revision)
{
	g_iConfigReloadCount++;
	g_iLastConfigRevision = revision;
}

public reze_fw_infect_pre(victim, attacker, RezeInfectReason:reason)
{
	#pragma unused victim, attacker, reason
	if (g_bVetoNextInfect)
	{
		g_bVetoNextInfect = false;
		return REZE_SUPERCEDE;
	}
	return REZE_CONTINUE;
}

public reze_fw_infect_post(victim, attacker, RezeInfectReason:reason)
{
	#pragma unused attacker, reason
	g_bSawInfectPost = true;
	g_iLastInfectedVictim = victim;
}

public reze_fw_humanize_post(id, RezeHumanReason:reason)
{
	#pragma unused reason
	g_bSawHumanizePost = true;
	g_iLastHumanizedId = id;
}

public reze_fw_modifier_expired(id, RezeStatType:stat, const source_key[])
{
	if (id == g_iTimedExpiryBot && stat == REZE_STAT_SPEED && equal(source_key, "st_timed"))
	{
		g_bSawTimedModExpired = true;
	}
}

public reze_fw_damage_dealt(victim, attacker, WeaponIdType:weapon_id, Float:damage, hitgroup, bits_dmg_type)
{
	#pragma unused victim, attacker, weapon_id, hitgroup, bits_dmg_type
	if (damage > 0.0)
	{
		g_bSawDamageDealt = true;
	}
}

public reze_fw_defend_start(Float:duration, const label[], activator)
{
	#pragma unused duration, activator
	if (equal(label, "SELFTEST GATE"))
	{
		g_bSawDefendStart = true;
	}
}

public reze_fw_stage_changed(old_stage, new_stage, const stage_name[])
{
	#pragma unused old_stage, new_stage, stage_name
	g_bSawStageChanged = true;
}

public reze_fw_boss_spawn(ent, const name[], Float:max_hp)
{
	#pragma unused ent, max_hp
	if (equal(name, "Selftest Tyrant"))
	{
		g_bSawBossSpawn = true;
	}
}

public reze_fw_leader_changed(old_leader, new_leader)
{
	#pragma unused old_leader, new_leader
	g_bSawLeaderChanged = true;
}

public reze_fw_credits_changed(id, old_amount, new_amount, RezeCreditReason:reason)
{
	#pragma unused id, old_amount, new_amount, reason
	g_bSawCreditsChanged = true;
}

public reze_fw_econ_level_up(id, new_level, old_level)
{
	#pragma unused id
	g_bSawLevelUp = true;
	g_iLastLevelUpNew = new_level;
	g_iLastLevelUpOld = old_level;
}

public reze_fw_shop_buy_pre(id, item_id, &cost)
{
	#pragma unused id, item_id, cost
	if (g_bVetoNextShopBuy)
	{
		g_bVetoNextShopBuy = false;
		return REZE_SUPERCEDE;
	}
	return REZE_CONTINUE;
}

public reze_fw_shop_buy_post(id, item_id, cost)
{
	#pragma unused id, item_id, cost
	g_bSawShopBuyPost = true;
}

// ============================================================================
// Suite 1: Config & Hot-Reload (`reze_selftest_reload`)
// ============================================================================

public SrvCmd_TestReload()
{
	RunSuite_Reload();
	server_print("[REZE_TEST] DONE: reload");
	return PLUGIN_HANDLED;
}

RunSuite_Reload()
{
	if (!reze_has_module(REZE_LIB_CONFIG))
	{
		TestFail("config_library_loaded", "library %s not registered", REZE_LIB_CONFIG);
		return;
	}
	TestPass("config_library_loaded");

	// Check base config JSON lookups & fallback defaults
	new rev_before = reze_cfg_get_revision();
	if (rev_before >= 1)
	{
		TestPass("config_initial_revision");
	}
	else
	{
		TestFail("config_initial_revision", "expected revision >= 1, got %d", rev_before);
	}

	new bool:has_core = reze_cfg_has("core");
	new def_int = reze_cfg_get_int("selftest.nonexistent.int", 4242);
	new Float:def_flt = reze_cfg_get_float("selftest.nonexistent.float", 3.25);
	new bool:def_bool = reze_cfg_get_bool("selftest.nonexistent.bool", true);
	new def_str[32], fzm_mode[32];
	reze_cfg_get_string("selftest.nonexistent.str", def_str, charsmax(def_str), "fallback_ok");
	reze_cfg_get_string("infection.first_zombie_spawn_mode", fzm_mode, charsmax(fzm_mode), "");
	new bool:inf_clip = reze_cfg_get_bool("weapons.infinite_clip", true);
	new bool:inf_bpammo = reze_cfg_get_bool("weapons.infinite_bpammo", false);
	new hm_armor_cfg = reze_cfg_get_int("core.default_human_armor", -1);

	if (has_core && def_int == 4242 && FloatNear(def_flt, 3.25) && def_bool && equal(def_str, "fallback_ok")
		&& (equal(fzm_mode, "teleport_spawn") || equal(fzm_mode, "in_place_freeze"))
		&& !inf_clip && inf_bpammo && hm_armor_cfg == 0)
	{
		TestPass("config_json_lookups_and_defaults");
	}
	else
	{
		TestFail("config_json_lookups_and_defaults", "has_core=%d int=%d flt=%.2f bool=%d str=%s fzm=%s clip=%d bp=%d arm=%d",
			has_core, def_int, def_flt, def_bool, def_str, fzm_mode, inf_clip, inf_bpammo, hm_armor_cfg);
	}

	// Verify reze_cfg_get_json deep copy + safe json_free
	new JSON:jCore = reze_cfg_get_json("core");
	if (jCore != Invalid_JSON)
	{
		json_free(jCore);
		TestPass("config_get_json_deepcopy");
	}
	else
	{
		TestFail("config_get_json_deepcopy", "reze_cfg_get_json(^"core^") returned Invalid_JSON");
	}

	// Live hot-reload test
	new fw_before = g_iConfigReloadCount;
	new bool:reloaded = reze_cfg_reload();
	new rev_after = reze_cfg_get_revision();

	if (reloaded && rev_after > rev_before && g_iConfigReloadCount > fw_before && g_iLastConfigRevision == rev_after)
	{
		TestPass("config_hot_reload_forward");
	}
	else
	{
		TestFail("config_hot_reload_forward", "ok=%d rev %d->%d fw %d->%d last_fw_rev=%d",
			reloaded, rev_before, rev_after, fw_before, g_iConfigReloadCount, g_iLastConfigRevision);
	}
}

// ============================================================================
// Suite 2: Core State Machine, Modes, Infection/Humanize & Profiler
// ============================================================================

public SrvCmd_TestCore()
{
	RunSuite_Core();
	server_print("[REZE_TEST] DONE: core");
	return PLUGIN_HANDLED;
}

RunSuite_Core()
{
	if (!reze_has_module(REZE_LIB_CORE))
	{
		TestFail("core_library_loaded", "library %s not registered", REZE_LIB_CORE);
		return;
	}
	TestPass("core_library_loaded");

	// Consolidated scheduler ticks
	if (g_iTick10HzCount > 0 && g_iTick1HzCount > 0)
	{
		TestPass("core_scheduler_ticks");
	}
	else
	{
		TestFail("core_scheduler_ticks", "10hz=%d 1hz=%d", g_iTick10HzCount, g_iTick1HzCount);
	}

	// Game state & active player counts
	new RezeGameState:game_state = reze_get_game_state();
	new active = reze_get_total_active_players();
	if (game_state >= REZE_STATE_WAITING && game_state <= REZE_STATE_ROUND_END && active >= 2)
	{
		TestPass("core_state_and_active_players");
	}
	else
	{
		TestFail("core_state_and_active_players", "state=%d active=%d state_changes=%d",
			_:game_state, active, g_iStateChangeCount);
	}

	// Round Mode registry
	if (g_iTestModeId == REZE_INVALID_ID)
	{
		g_iTestModeId = reze_register_mode("selftest_mode", "SelfTest Mode", 2, 0, true, false);
	}
	new found_mode = reze_find_mode("selftest_mode");
	new mode_key[REZE_MAX_KEY_LEN], mode_name[REZE_MAX_NAME_LEN];
	new bool:got_key = reze_get_mode_key(g_iTestModeId, mode_key, charsmax(mode_key));
	new bool:got_name = reze_get_mode_name(g_iTestModeId, mode_name, charsmax(mode_name));
	new bool:allow_respawn = reze_is_mode_respawn_allowed(g_iTestModeId);
	new bool:allow_shop = reze_is_mode_shop_allowed(g_iTestModeId);
	new mode_count = reze_get_mode_count();

	new bool:set_next_ok = reze_set_next_mode(g_iTestModeId);
	new next_id = reze_get_next_mode();
	reze_set_next_mode(REZE_INVALID_ID);
	new cleared_next = reze_get_next_mode();

	if (g_iTestModeId != REZE_INVALID_ID && found_mode == g_iTestModeId && mode_count >= 1
		&& got_key && equal(mode_key, "selftest_mode")
		&& got_name && equal(mode_name, "SelfTest Mode")
		&& allow_respawn && !allow_shop
		&& set_next_ok && next_id == g_iTestModeId && cleared_next == REZE_INVALID_ID)
	{
		TestPass("core_mode_registry");
	}
	else
	{
		TestFail("core_mode_registry", "id=%d found=%d cnt=%d key=%s name=%s resp=%d shop=%d next=%d clr=%d",
			g_iTestModeId, found_mode, mode_count, mode_key, mode_name, allow_respawn, allow_shop, next_id, cleared_next);
	}

	// Live bot Infection & Humanize cycle (requires >= 2 alive humans so team never empties)
	new humans[32], hcount;
	if (!EnsureAliveHumans(humans, hcount, 2))
	{
		TestFail("core_infect_humanize_subjects", "need >= 2 alive humans, found %d", hcount);
	}
	else
	{
		new bool:all_zero_armor = true;
		new Float:bad_armor = 0.0;
		for (new i = 0; i < hcount; i++)
		{
			new Float:a = Float:get_entvar(humans[i], var_armorvalue);
			if (!FloatNear(a, 0.0))
			{
				all_zero_armor = false;
				bad_armor = a;
				break;
			}
		}
		if (all_zero_armor)
		{
			TestPass("core_spawned_humans_zero_armor");
		}
		else
		{
			TestFail("core_spawned_humans_zero_armor", "spawned human had armor=%.1f (expected 0.0)", bad_armor);
		}

		// Verify equipped human bots have 1 Fire (HE) + 1 Frost (Flashbang), never 2 flashes or 0 HE
		if (reze_has_module(REZE_LIB_COMBAT))
		{
			new napalm_id = reze_grenade_find("napalm");
			new frost_id  = reze_grenade_find("frost");
			new bool:found_exact_1_1 = false;
			new bool:no_double_flash = true;
			new sample_he = -1, sample_fl = -1, sample_he_t = -1, sample_fl_t = -1;

			for (new i = 0; i < hcount; i++)
			{
				new hid = humans[i];
				new he_cnt = rg_get_user_bpammo(hid, WEAPON_HEGRENADE);
				new fl_cnt = rg_get_user_bpammo(hid, WEAPON_FLASHBANG);
				new he_t   = reze_grenade_get_player_type(hid, REZE_GRENADE_HE);
				new fl_t   = reze_grenade_get_player_type(hid, REZE_GRENADE_FLASH);
				sample_he = he_cnt;
				sample_fl = fl_cnt;
				sample_he_t = he_t;
				sample_fl_t = fl_t;

				if (fl_cnt > 1 || he_cnt > 1)
				{
					no_double_flash = false;
				}
				if (he_cnt == 1 && fl_cnt == 1 && he_t == napalm_id && fl_t == frost_id)
				{
					found_exact_1_1 = true;
				}
			}

			if (napalm_id != REZE_INVALID_ID && frost_id != REZE_INVALID_ID && found_exact_1_1 && no_double_flash)
			{
				TestPass("weapons_human_1_fire_1_frost_loadout");
			}
			else
			{
				TestFail("weapons_human_1_fire_1_frost_loadout", "he=%d(t=%d/%d) fl=%d(t=%d/%d) exact=%d no2=%d",
					sample_he, sample_he_t, napalm_id, sample_fl, sample_fl_t, frost_id, found_exact_1_1, no_double_flash);
			}
		}

		new victim = humans[0];
		new attacker = humans[1];

		// 1. Pre-forward REZE_SUPERCEDE veto
		g_bVetoNextInfect = true;
		new bool:vetoed_res = reze_infect_player(victim, attacker, REZE_INFECT_API, true);
		g_bVetoNextInfect = false;
		if (!vetoed_res && reze_is_human(victim) && !reze_is_zombie(victim))
		{
			TestPass("core_infect_pre_veto");
		}
		else
		{
			TestFail("core_infect_pre_veto", "res=%d is_hm=%d is_zm=%d",
				vetoed_res, reze_is_human(victim), reze_is_zombie(victim));
		}

		// 2. Infect bot -> verify zombie flags, CS team, 20k HP, high-jump gravity, post forward
		g_bSawInfectPost = false;
		g_iLastInfectedVictim = 0;
		new bool:inf_ok = reze_infect_player(victim, attacker, REZE_INFECT_API, true);
		new TeamName:cs_team_zm = TeamName:get_member(victim, m_iTeam);
		new Float:zm_hp = Float:get_entvar(victim, var_health);
		new Float:zm_grav = Float:get_entvar(victim, var_gravity);
		new bool:not_frozen = ((get_entvar(victim, var_flags) & FL_FROZEN) == 0);

		if (inf_ok && reze_is_zombie(victim) && !reze_is_human(victim)
			&& reze_get_player_team(victim) == REZE_TEAM_ZOMBIE
			&& cs_team_zm == TEAM_TERRORIST && zm_hp >= 19000.0
			&& zm_grav > 0.1 && zm_grav <= 0.75 && not_frozen
			&& g_bSawInfectPost && g_iLastInfectedVictim == victim)
		{
			TestPass("core_infect_cycle");
		}
		else
		{
			TestFail("core_infect_cycle", "ok=%d zm=%d hm=%d team=%d csteam=%d hp=%.1f grav=%.2f unfrz=%d post=%d",
				inf_ok, reze_is_zombie(victim), reze_is_human(victim),
				_:reze_get_player_team(victim), _:cs_team_zm, zm_hp, zm_grav, not_frozen, g_bSawInfectPost);
		}

		// Verify Zombie Claw Arms viewmodel (models/reze/v_claw_*.mdl) & free Jump Bomb on infected zombie
		if (reze_has_module(REZE_LIB_COMBAT))
		{
			// Giving the free Jump Bomb (weapon_smokegrenade) triggers CS _cl_autowepswitch 1 on bots;
			// switch back to weapon_knife to verify the deployed zombie claw viewmodel.
			engclient_cmd(victim, "weapon_knife");
			new szVm[REZE_MAX_MODEL_LEN];
			get_entvar(victim, var_viewmodel, szVm, charsmax(szVm));
			new jb_gid = reze_grenade_find("jumpbomb");
			new zm_smoke_gid = reze_grenade_get_player_type(victim, REZE_GRENADE_SMOKE);
			new zm_smoke_cnt = rg_get_user_bpammo(victim, WEAPON_SMOKEGRENADE);

			if (containi(szVm, "models/reze/v_claw_") != -1 && jb_gid != REZE_INVALID_ID
				&& zm_smoke_gid == jb_gid && zm_smoke_cnt == 1)
			{
				TestPass("zombie_claw_viewmodel_and_free_jumpbomb");
			}
			else
			{
				TestFail("zombie_claw_viewmodel_and_free_jumpbomb", "vm=%s jb=%d/%d cnt=%d",
					szVm, zm_smoke_gid, jb_gid, zm_smoke_cnt);
			}
		}

		// 3. Humanize bot -> verify human flags, CS team, 0 armor, post forward
		g_bSawHumanizePost = false;
		g_iLastHumanizedId = 0;
		new bool:hum_ok = reze_humanize_player(victim, REZE_HUMAN_API, true);
		new TeamName:cs_team_hm = TeamName:get_member(victim, m_iTeam);
		new Float:hm_armor = Float:get_entvar(victim, var_armorvalue);

		if (hum_ok && reze_is_human(victim) && !reze_is_zombie(victim)
			&& reze_get_player_team(victim) == REZE_TEAM_HUMAN
			&& cs_team_hm == TEAM_CT && FloatNear(hm_armor, 0.0)
			&& g_bSawHumanizePost && g_iLastHumanizedId == victim)
		{
			TestPass("core_humanize_cycle");
		}
		else
		{
			TestFail("core_humanize_cycle", "ok=%d hm=%d zm=%d team=%d csteam=%d armor=%.1f post=%d",
				hum_ok, reze_is_human(victim), reze_is_zombie(victim),
				_:reze_get_player_team(victim), _:cs_team_hm, hm_armor, g_bSawHumanizePost);
		}

		// 4. Role setter
		new bool:role_ok = reze_set_player_role(victim, REZE_ROLE_HERO);
		new bool:is_hero = reze_is_hero(victim);
		reze_set_player_role(victim, REZE_ROLE_HUMAN);
		if (role_ok && is_hero && !reze_is_hero(victim))
		{
			TestPass("core_role_transition");
		}
		else
		{
			TestFail("core_role_transition", "role_ok=%d is_hero=%d after_reset=%d",
				role_ok, is_hero, reze_is_hero(victim));
		}
	}

	// Micro-profiler API
	new token = reze_perf_begin("selftest_probe");
	new acc = 0;
	for (new i = 0; i < 64; i++)
	{
		acc += i;
	}
	reze_perf_end(token);
	new Float:avg_ms = reze_perf_get_avg_ms("selftest_probe");
	new Float:max_ms = reze_perf_get_max_ms("selftest_probe");
	if (acc > 0 && avg_ms >= 0.0 && max_ms >= avg_ms)
	{
		TestPass("core_profiler_api");
	}
	else
	{
		TestFail("core_profiler_api", "avg=%.4f max=%.4f", avg_ms, max_ms);
	}
}

// ============================================================================
// Suite 3: Classes & Composable Stat Modifiers (`reze_selftest_classes`)
// ============================================================================

public SrvCmd_TestClasses()
{
	g_bAllSuitePendingExpiry = false;
	if (!RunSuite_Classes())
	{
		server_print("[REZE_TEST] DONE: classes");
	}
	return PLUGIN_HANDLED;
}

/**
 * Returns true if an async expiry verification task was scheduled.
 */
bool:RunSuite_Classes()
{
	if (!reze_has_module(REZE_LIB_CLASSES))
	{
		TestFail("classes_library_loaded", "library %s not registered", REZE_LIB_CLASSES);
		return false;
	}
	TestPass("classes_library_loaded");

	// Register test human class with deterministic base stats
	if (g_iTestClassId == REZE_INVALID_ID)
	{
		g_iTestClassId = reze_class_register(
			"selftest_hm", "SelfTest Human", "Deterministic test class",
			REZE_TEAM_HUMAN, REZE_ROLE_HUMAN,
			150.0, 25.0, 250.0, 1.0, 1.0, 1.0
		);
	}

	new found_cid = reze_class_find("selftest_hm");
	new total_classes = reze_class_get_count();
	new Float:base_spd = reze_class_get_base_stat(g_iTestClassId, REZE_STAT_SPEED);
	new ckey[REZE_MAX_KEY_LEN];
	reze_class_get_key(g_iTestClassId, ckey, charsmax(ckey));

	if (g_iTestClassId != REZE_INVALID_ID && found_cid == g_iTestClassId && total_classes >= 1
		&& equal(ckey, "selftest_hm") && reze_class_get_team(g_iTestClassId) == REZE_TEAM_HUMAN
		&& FloatNear(base_spd, 250.0))
	{
		TestPass("classes_registry_and_lookup");
	}
	else
	{
		TestFail("classes_registry_and_lookup", "cid=%d found=%d total=%d key=%s spd=%.1f",
			g_iTestClassId, found_cid, total_classes, ckey, base_spd);
		return false;
	}

	new humans[32], hcount;
	if (!EnsureAliveHumans(humans, hcount, 1))
	{
		TestFail("classes_test_subject", "no alive human bot available");
		return false;
	}
	new bot = humans[0];

	// Assign class and clear modifiers
	new bool:set_ok = reze_class_set_player(bot, g_iTestClassId, true);
	reze_stat_clear_all(bot);
	new Float:eff_base = reze_stat_get_effective(bot, REZE_STAT_SPEED);

	if (set_ok && reze_class_get_player(bot) == g_iTestClassId && FloatNear(eff_base, 250.0))
	{
		TestPass("classes_assign_and_base_stat");
	}
	else
	{
		TestFail("classes_assign_and_base_stat", "set_ok=%d cur=%d eff=%.2f",
			set_ok, reze_class_get_player(bot), eff_base);
		return false;
	}

	// ADD + MUL stacking: (250 + 50) * 1.2 = 360.0
	reze_stat_add_modifier(bot, REZE_STAT_SPEED, "st_add", REZE_MOD_ADD, 50.0, 0.0, 0);
	new Float:eff_add = reze_stat_get_effective(bot, REZE_STAT_SPEED);
	reze_stat_add_modifier(bot, REZE_STAT_SPEED, "st_mul", REZE_MOD_MUL, 1.2, 0.0, 0);
	new Float:eff_add_mul = reze_stat_get_effective(bot, REZE_STAT_SPEED);
	new bool:has_add = reze_stat_has_modifier(bot, REZE_STAT_SPEED, "st_add");

	if (FloatNear(eff_add, 300.0) && FloatNear(eff_add_mul, 360.0) && has_add)
	{
		TestPass("stat_modifier_add_mul_stack");
	}
	else
	{
		TestFail("stat_modifier_add_mul_stack", "after_add=%.2f (exp 300) after_mul=%.2f (exp 360) has=%d",
			eff_add, eff_add_mul, has_add);
	}

	// OVERRIDE priority: priority 10 (180.0) beats priority 5 (100.0)
	reze_stat_add_modifier(bot, REZE_STAT_SPEED, "st_ov_low", REZE_MOD_OVERRIDE, 100.0, 0.0, 5);
	new Float:eff_ov_low = reze_stat_get_effective(bot, REZE_STAT_SPEED);
	reze_stat_add_modifier(bot, REZE_STAT_SPEED, "st_ov_high", REZE_MOD_OVERRIDE, 180.0, 0.0, 10);
	new Float:eff_ov_high = reze_stat_get_effective(bot, REZE_STAT_SPEED);

	if (FloatNear(eff_ov_low, 100.0) && FloatNear(eff_ov_high, 180.0))
	{
		TestPass("stat_modifier_override_priority");
	}
	else
	{
		TestFail("stat_modifier_override_priority", "low=%.2f (exp 100) high=%.2f (exp 180)",
			eff_ov_low, eff_ov_high);
	}

	// Step-by-step removal restores exact intermediate & base values
	reze_stat_remove_modifier(bot, REZE_STAT_SPEED, "st_ov_high");
	new Float:eff_after_rm_high = reze_stat_get_effective(bot, REZE_STAT_SPEED);
	reze_stat_remove_modifier(bot, REZE_STAT_SPEED, "st_ov_low");
	new Float:eff_after_rm_low = reze_stat_get_effective(bot, REZE_STAT_SPEED);
	new cleared_cnt = reze_stat_clear_source(bot, "st_add");
	new Float:eff_after_clr_add = reze_stat_get_effective(bot, REZE_STAT_SPEED);
	reze_stat_remove_modifier(bot, REZE_STAT_SPEED, "st_mul");
	new Float:eff_restored = reze_stat_get_effective(bot, REZE_STAT_SPEED);

	if (FloatNear(eff_after_rm_high, 100.0) && FloatNear(eff_after_rm_low, 360.0)
		&& cleared_cnt == 1 && FloatNear(eff_after_clr_add, 300.0)
		&& FloatNear(eff_restored, 250.0))
	{
		TestPass("stat_modifier_removal_restores_base");
	}
	else
	{
		TestFail("stat_modifier_removal_restores_base", "rmH=%.2f rmL=%.2f clr=%d afterAdd=%.2f rest=%.2f",
			eff_after_rm_high, eff_after_rm_low, cleared_cnt, eff_after_clr_add, eff_restored);
	}

	// Timed expiry check: apply 0.4s MUL 1.5 (375.0), verify expiry restores 250.0 at +0.7s
	g_bSawTimedModExpired = false;
	g_iTimedExpiryBot = bot;
	g_flTimedExpiryBaseSpeed = 250.0;
	reze_stat_add_modifier(bot, REZE_STAT_SPEED, "st_timed", REZE_MOD_MUL, 1.5, 0.4, 0);
	new Float:eff_timed = reze_stat_get_effective(bot, REZE_STAT_SPEED);

	if (FloatNear(eff_timed, 375.0))
	{
		TestPass("stat_modifier_timed_applied");
	}
	else
	{
		TestFail("stat_modifier_timed_applied", "eff=%.2f (exp 375.0)", eff_timed);
	}

	remove_task(TASK_MOD_EXPIRY);
	set_task(0.7, "Task_VerifyModifierExpiry", TASK_MOD_EXPIRY);
	return true;
}

public Task_VerifyModifierExpiry()
{
	new bot = g_iTimedExpiryBot;
	if (!is_user_connected(bot))
	{
		TestFail("stat_modifier_expiry_restores_base", "bot %d disconnected before expiry check", bot);
	}
	else
	{
		new bool:still_has = reze_stat_has_modifier(bot, REZE_STAT_SPEED, "st_timed");
		new Float:eff_after = reze_stat_get_effective(bot, REZE_STAT_SPEED);

		if (!still_has && FloatNear(eff_after, g_flTimedExpiryBaseSpeed) && g_bSawTimedModExpired)
		{
			TestPass("stat_modifier_expiry_restores_base");
		}
		else
		{
			TestFail("stat_modifier_expiry_restores_base", "has=%d eff=%.2f (exp %.2f) fw_expired=%d",
				still_has, eff_after, g_flTimedExpiryBaseSpeed, g_bSawTimedModExpired);
		}
	}

	if (g_bAllSuitePendingExpiry)
	{
		g_bAllSuitePendingExpiry = false;
		server_print("[REZE_TEST] DONE: all");
	}
	else
	{
		server_print("[REZE_TEST] DONE: classes");
	}
}

// ============================================================================
// Suite 4: Combat — Knockback v2, Grace, Damage & Assists, Grenades
// ============================================================================

public SrvCmd_TestCombat()
{
	RunSuite_Combat();
	server_print("[REZE_TEST] DONE: combat");
	return PLUGIN_HANDLED;
}

RunSuite_Combat()
{
	if (!reze_has_module(REZE_LIB_COMBAT))
	{
		TestFail("combat_library_loaded", "library %s not registered", REZE_LIB_COMBAT);
		return;
	}
	TestPass("combat_library_loaded");

	// Weapon KB get/set
	new Float:orig_kb = reze_combat_get_weapon_kb(WEAPON_M4A1);
	new bool:set_kb_ok = reze_combat_set_weapon_kb(WEAPON_M4A1, 3.75);
	new Float:new_kb = reze_combat_get_weapon_kb(WEAPON_M4A1);
	reze_combat_set_weapon_kb(WEAPON_M4A1, orig_kb);

	if (set_kb_ok && FloatNear(new_kb, 3.75))
	{
		TestPass("combat_weapon_kb_get_set");
	}
	else
	{
		TestFail("combat_weapon_kb_get_set", "ok=%d new_kb=%.2f orig=%.2f", set_kb_ok, new_kb, orig_kb);
	}

	// Custom grenade registry
	if (g_iTestGrenadeId == REZE_INVALID_ID)
	{
		g_iTestGrenadeId = reze_grenade_register("selftest_nade", "SelfTest Nade", REZE_GRENADE_SMOKE);
	}
	new found_gid = reze_grenade_find("selftest_nade");
	if (g_iTestGrenadeId != REZE_INVALID_ID && found_gid == g_iTestGrenadeId)
	{
		TestPass("combat_grenade_registry");
	}
	else
	{
		TestFail("combat_grenade_registry", "gid=%d found=%d", g_iTestGrenadeId, found_gid);
	}

	// Live bot combat tests require >= 3 alive humans (hm1, hm2, and zm target)
	new humans[32], hcount;
	if (!EnsureAliveHumans(humans, hcount, 3))
	{
		TestFail("combat_test_subjects", "need >= 3 alive humans, found %d", hcount);
		return;
	}

	new hm1 = humans[0];
	new hm2 = humans[1];
	new zm  = humans[2];

	// Player grenade slot assignment
	new bool:bind_ok = reze_grenade_set_player_type(hm1, REZE_GRENADE_SMOKE, g_iTestGrenadeId);
	new bound_gid = reze_grenade_get_player_type(hm1, REZE_GRENADE_SMOKE);
	reze_grenade_set_player_type(hm1, REZE_GRENADE_SMOKE, REZE_INVALID_ID);
	if (bind_ok && bound_gid == g_iTestGrenadeId)
	{
		TestPass("combat_grenade_player_slot");
	}
	else
	{
		TestFail("combat_grenade_player_slot", "bind_ok=%d bound=%d", bind_ok, bound_gid);
	}

	// Anti-re-infection grace
	reze_combat_set_infect_grace(hm1, 2.5);
	if (reze_combat_has_infect_grace(hm1))
	{
		TestPass("combat_infect_grace");
	}
	else
	{
		TestFail("combat_infect_grace", "expected grace active on id=%d", hm1);
	}

	// Temporarily infect `zm` so we have real Human -> Zombie combat
	if (!reze_infect_player(zm, 0, REZE_INFECT_API, true))
	{
		TestFail("combat_setup_zombie", "failed to infect subject bot %d", zm);
		return;
	}

	// Knockback v2 direct impulse application
	new Float:vel_before[3], Float:vel_after[3];
	get_entvar(zm, var_velocity, vel_before);
	reze_combat_apply_knockback(zm, hm1, 350.0, Float:{1.0, 0.0, 0.0}, 120.0);
	get_entvar(zm, var_velocity, vel_after);

	if ((vel_after[0] - vel_before[0]) > 50.0 && (vel_after[2] - vel_before[2]) > 20.0)
	{
		TestPass("combat_knockback_apply");
	}
	else
	{
		TestFail("combat_knockback_apply", "dX=%.1f dZ=%.1f",
			vel_after[0] - vel_before[0], vel_after[2] - vel_before[2]);
	}

	// Real Human -> Zombie damage & assist tracking via ReAPI rg_dmg_radius
	new Float:zm_max_hp = reze_has_module(REZE_LIB_CLASSES) ? reze_stat_get_effective(zm, REZE_STAT_MAX_HEALTH) : 1000.0;
	if (zm_max_hp < 1000.0)
	{
		zm_max_hp = 1000.0;
	}
	set_entvar(zm, var_max_health, zm_max_hp);
	set_entvar(zm, var_health, zm_max_hp);

	new Float:zm_origin[3];
	get_entvar(zm, var_origin, zm_origin);

	new Float:dmg1_before = reze_combat_get_damage_to(hm1, zm);
	new Float:dmg2_before = reze_combat_get_damage_to(hm2, zm);
	g_bSawDamageDealt = false;

	rg_dmg_radius(zm_origin, hm1, hm1, zm_max_hp * 0.15, 24.0, 0, DMG_BULLET);
	rg_dmg_radius(zm_origin, hm2, hm2, zm_max_hp * 0.25, 24.0, 0, DMG_BULLET);

	new Float:dmg1_after = reze_combat_get_damage_to(hm1, zm);
	new Float:dmg2_after = reze_combat_get_damage_to(hm2, zm);
	new Float:rnd_dmg1 = reze_combat_get_round_damage(hm1);
	new Float:top_dmg = 0.0;
	new top_id = reze_combat_get_top_damager(top_dmg);
	new assister = reze_combat_get_assister(zm, hm1, 0.10);

	if ((dmg1_after - dmg1_before) > 0.0 && (dmg2_after - dmg2_before) > 0.0
		&& rnd_dmg1 > 0.0 && top_id > 0 && top_dmg > 0.0 && g_bSawDamageDealt)
	{
		TestPass("combat_damage_tracking_and_forward");
	}
	else
	{
		TestFail("combat_damage_tracking_and_forward", "d1=%.1f d2=%.1f rnd1=%.1f top=%d(%.1f) fw=%d",
			dmg1_after - dmg1_before, dmg2_after - dmg2_before, rnd_dmg1, top_id, top_dmg, g_bSawDamageDealt);
	}

	if (assister == hm2)
	{
		TestPass("combat_assist_resolution");
	}
	else
	{
		TestFail("combat_assist_resolution", "expected assister=%d, got %d (dmg2=%.1f)", hm2, assister, dmg2_after);
	}

	// Restore test zombie back to human
	reze_humanize_player(zm, REZE_HUMAN_API, true);
}

// ============================================================================
// Suite 5: Director — Defend, Stage, Boss Bar, Unstuck, Semiclip, Leader, Zone
// ============================================================================

public SrvCmd_TestDirector()
{
	RunSuite_Director();
	server_print("[REZE_TEST] DONE: director");
	return PLUGIN_HANDLED;
}

RunSuite_Director()
{
	if (!reze_has_module(REZE_LIB_DIRECTOR))
	{
		TestFail("director_library_loaded", "library %s not registered", REZE_LIB_DIRECTOR);
		return;
	}
	TestPass("director_library_loaded");

	new humans[32], hcount;
	EnsureAliveHumans(humans, hcount, 1);
	new bot = (hcount > 0) ? humans[0] : 0;

	// Defend timer start / query / stop
	g_bSawDefendStart = false;
	reze_director_start_defend(12.0, "SELFTEST GATE", bot);
	new bool:is_def = reze_director_is_defending();
	new Float:def_left = reze_director_get_defend_left();
	new def_label[REZE_MAX_NAME_LEN];
	reze_director_get_defend_label(def_label, charsmax(def_label));
	reze_director_stop_defend();
	new bool:is_def_after = reze_director_is_defending();
	new Float:def_left_after = reze_director_get_defend_left();

	if (is_def && def_left > 10.0 && equal(def_label, "SELFTEST GATE") && g_bSawDefendStart
		&& !is_def_after && def_left_after <= 0.05)
	{
		TestPass("director_defend_timer_api");
	}
	else
	{
		TestFail("director_defend_timer_api", "def=%d left=%.2f lbl=%s fw=%d after=%d leftAfter=%.2f",
			is_def, def_left, def_label, g_bSawDefendStart, is_def_after, def_left_after);
	}

	// Stage get / set
	new orig_stage = reze_director_get_stage();
	g_bSawStageChanged = false;
	reze_director_set_stage(2, "Stage Two Test");
	new cur_stage = reze_director_get_stage();
	new stage_name[REZE_MAX_NAME_LEN];
	reze_director_get_stage_name(stage_name, charsmax(stage_name));
	reze_director_set_stage(orig_stage, "");

	if (cur_stage == 2 && equal(stage_name, "Stage Two Test") && g_bSawStageChanged)
	{
		TestPass("director_stage_api");
	}
	else
	{
		TestFail("director_stage_api", "stage=%d name=%s fw=%d", cur_stage, stage_name, g_bSawStageChanged);
	}

	// Boss bar register / query / clear
	new boss_ent = rg_create_entity("info_target");
	if (is_nullent(boss_ent))
	{
		TestFail("director_boss_bar_api", "failed to create dummy info_target");
	}
	else
	{
		set_entvar(boss_ent, var_health, 5000.0);
		set_entvar(boss_ent, var_max_health, 5000.0);
		g_bSawBossSpawn = false;

		new bool:reg_ok = reze_director_register_boss(boss_ent, "Selftest Tyrant", 5000.0, 250.0);
		new Float:b_hp = 0.0, Float:b_max = 0.0;
		new b_name[REZE_MAX_NAME_LEN];
		new active_boss = reze_director_get_active_boss(b_hp, b_max, b_name, charsmax(b_name));

		reze_director_clear_boss(boss_ent);
		new after_boss = reze_director_get_active_boss();
		rg_remove_entity(boss_ent);

		if (reg_ok && active_boss == boss_ent && b_max >= 5000.0
			&& equal(b_name, "Selftest Tyrant") && g_bSawBossSpawn && after_boss == 0)
		{
			TestPass("director_boss_bar_api");
		}
		else
		{
			TestFail("director_boss_bar_api", "reg=%d ent=%d/%d hp=%.1f/%.1f name=%s fw=%d after=%d",
				reg_ok, active_boss, boss_ent, b_hp, b_max, b_name, g_bSawBossSpawn, after_boss);
		}
	}

	// Semiclip toggle
	new bool:orig_sc = reze_director_get_semiclip();
	reze_director_set_semiclip(!orig_sc);
	new bool:toggled_sc = reze_director_get_semiclip();
	reze_director_set_semiclip(orig_sc);
	new bool:restored_sc = reze_director_get_semiclip();

	if (toggled_sc == !orig_sc && restored_sc == orig_sc)
	{
		TestPass("director_semiclip_toggle");
	}
	else
	{
		TestFail("director_semiclip_toggle", "orig=%d toggled=%d restored=%d", orig_sc, toggled_sc, restored_sc);
	}

	// Dynamic escape zone creation (placed safely below map so bots cannot trigger it)
	new zone_ent = reze_director_create_escape_zone(
		Float:{-100.0, -100.0, -5000.0},
		Float:{100.0, 100.0, -4900.0},
		"SELFTEST_ESC"
	);
	if (zone_ent != REZE_INVALID_ID && is_entity(zone_ent))
	{
		rg_remove_entity(zone_ent);
		TestPass("director_escape_zone_create");
	}
	else
	{
		TestFail("director_escape_zone_create", "returned ent=%d", zone_ent);
	}

	// Player-dependent director APIs: Unstuck, Leader, AFK query
	if (bot > 0)
	{
		new bool:unstuck_ok = reze_director_unstuck_player(bot);
		if (unstuck_ok)
		{
			TestPass("director_unstuck_api");
		}
		else
		{
			TestFail("director_unstuck_api", "reze_director_unstuck_player(%d) returned false", bot);
		}

		g_bSawLeaderChanged = false;
		new bool:ldr_ok = reze_director_set_leader(bot);
		new cur_ldr = reze_director_get_leader();
		reze_director_set_leader(0);
		new clr_ldr = reze_director_get_leader();
		if (ldr_ok && cur_ldr == bot && g_bSawLeaderChanged && clr_ldr == 0)
		{
			TestPass("director_leader_api");
		}
		else
		{
			TestFail("director_leader_api", "ok=%d cur=%d fw=%d clr=%d", ldr_ok, cur_ldr, g_bSawLeaderChanged, clr_ldr);
		}

		new Float:afk_t = reze_director_get_afk_time(bot);
		if (afk_t >= 0.0)
		{
			TestPass("director_afk_query");
		}
		else
		{
			TestFail("director_afk_query", "afk_time=%.2f", afk_t);
		}
	}
	else
	{
		TestFail("director_bot_subject", "no alive bot available for unstuck/leader/afk tests");
	}
}

// ============================================================================
// Suite 6: Economy & Shop (`reze_selftest_economy`)
// ============================================================================

public SrvCmd_TestEconomy()
{
	RunSuite_Economy();
	server_print("[REZE_TEST] DONE: economy");
	return PLUGIN_HANDLED;
}

RunSuite_Economy()
{
	if (!reze_has_module(REZE_LIB_ECONOMY))
	{
		TestFail("economy_library_loaded", "library %s not registered", REZE_LIB_ECONOMY);
		return;
	}
	TestPass("economy_library_loaded");

	new curr_name[REZE_MAX_NAME_LEN];
	reze_econ_get_currency_name(curr_name, charsmax(curr_name));
	if (curr_name[0] != EOS)
	{
		TestPass("economy_currency_name");
	}
	else
	{
		TestFail("economy_currency_name", "empty currency name");
	}

	new humans[32], hcount;
	if (!EnsureAliveHumans(humans, hcount, 1))
	{
		TestFail("economy_test_subject", "no alive human bot available");
		return;
	}
	new bot = humans[0];

	// Credits CRUD: set, add, can_afford, take (valid + insufficient)
	g_bSawCreditsChanged = false;
	new bool:set_c_ok = reze_econ_set_credits(bot, 100, REZE_CREDIT_ADMIN);
	new bal1 = reze_econ_get_credits(bot);
	new bal2 = reze_econ_add_credits(bot, 50, REZE_CREDIT_API, false);
	new bool:can150 = reze_econ_can_afford(bot, 150);
	new bool:can151 = reze_econ_can_afford(bot, 151);
	new bool:take40 = reze_econ_take_credits(bot, 40, REZE_CREDIT_PURCHASE);
	new bal3 = reze_econ_get_credits(bot);
	new bool:take999 = reze_econ_take_credits(bot, 999, REZE_CREDIT_PURCHASE);
	new bal4 = reze_econ_get_credits(bot);

	if (set_c_ok && bal1 == 100 && bal2 == 150 && can150 && !can151
		&& take40 && bal3 == 110 && !take999 && bal4 == 110 && g_bSawCreditsChanged)
	{
		TestPass("economy_credits_crud");
	}
	else
	{
		TestFail("economy_credits_crud", "set=%d b1=%d b2=%d can=%d/%d t40=%d b3=%d t999=%d b4=%d fw=%d",
			set_c_ok, bal1, bal2, can150, can151, take40, bal3, take999, bal4, g_bSawCreditsChanged);
	}

	// XP & Level Progression API + reze_fw_econ_level_up forward
	new xp0 = reze_econ_get_xp(bot);
	new lvl0 = reze_econ_get_level(bot);
	new next_xp0 = reze_econ_get_next_level_xp(bot);
	new xp_delta = (next_xp0 > xp0) ? ((next_xp0 - xp0) + 15) : 150;
	g_bSawLevelUp = false;
	g_iLastLevelUpNew = 0;
	g_iLastLevelUpOld = 0;
	new xp1 = reze_econ_add_xp(bot, xp_delta, "selftest");
	new lvl1 = reze_econ_get_level(bot);
	new next_xp1 = reze_econ_get_next_level_xp(bot);

	if (lvl0 >= 1 && next_xp0 > xp0 && xp1 == (xp0 + xp_delta)
		&& lvl1 > lvl0 && next_xp1 > next_xp0
		&& g_bSawLevelUp && g_iLastLevelUpNew == lvl1 && g_iLastLevelUpOld == lvl0)
	{
		TestPass("economy_xp_and_level_progression");
	}
	else
	{
		TestFail("economy_xp_and_level_progression", "xp=%d->%d lvl=%d->%d next=%d->%d fw=%d(%d->%d)",
			xp0, xp1, lvl0, lvl1, next_xp0, next_xp1, g_bSawLevelUp, g_iLastLevelUpOld, g_iLastLevelUpNew);
	}

	// Shop module tests
	if (!reze_has_module(REZE_LIB_SHOP))
	{
		TestFail("shop_library_loaded", "library %s not registered", REZE_LIB_SHOP);
		return;
	}
	TestPass("shop_library_loaded");

	// Verify Special Items Pack (reze_addon_items) & Zombie Jump Bomb shop item are registered
	if (reze_shop_find_item("anti_armor") != REZE_INVALID_ID
		&& reze_shop_find_item("adrenaline") != REZE_INVALID_ID
		&& reze_shop_find_item("nade_pack") != REZE_INVALID_ID
		&& reze_shop_find_item("kb_boost") != REZE_INVALID_ID
		&& reze_shop_find_item("low_grav") != REZE_INVALID_ID
		&& reze_shop_find_item("madness") != REZE_INVALID_ID
		&& reze_shop_find_item("hp_surge") != REZE_INVALID_ID
		&& reze_shop_find_item("zm_leap") != REZE_INVALID_ID
		&& reze_shop_find_item("jump_bomb") != REZE_INVALID_ID)
	{
		TestPass("shop_special_items_and_jumpbomb_registered");
	}
	else
	{
		TestFail("shop_special_items_and_jumpbomb_registered", "one or more special items/skills missing from shop registry");
	}

	if (g_iTestSkillId == REZE_INVALID_ID)
	{
		g_iTestSkillId = reze_shop_register_item(
			"selftest_skill", "SelfTest Skill", "Cooldown & buy verification skill",
			25, REZE_SHOP_TEAM_HUMAN, REZE_SHOP_SKILL, 15.0, 2, 5, 0, 0
		);
	}
	if (g_iTestLimitedItemId == REZE_INVALID_ID)
	{
		g_iTestLimitedItemId = reze_shop_register_item(
			"selftest_limited", "SelfTest Limited", "Round limit verification item",
			10, REZE_SHOP_TEAM_HUMAN, REZE_SHOP_ITEM, 0.0, 1, 0, 0, 0
		);
	}

	new found_skill = reze_shop_find_item("selftest_skill");
	new orig_cost = reze_shop_get_item_cost(g_iTestSkillId);
	reze_shop_set_item_cost(g_iTestSkillId, 30);
	new updated_cost = reze_shop_get_item_cost(g_iTestSkillId);
	reze_shop_set_item_cost(g_iTestSkillId, orig_cost);

	reze_shop_set_item_enabled(g_iTestSkillId, false);
	new bool:disabled_ok = !reze_shop_is_item_enabled(g_iTestSkillId);
	reze_shop_set_item_enabled(g_iTestSkillId, true);
	new bool:enabled_ok = reze_shop_is_item_enabled(g_iTestSkillId);

	if (g_iTestSkillId != REZE_INVALID_ID && found_skill == g_iTestSkillId
		&& orig_cost == 25 && updated_cost == 30 && disabled_ok && enabled_ok)
	{
		TestPass("shop_register_and_dynamic_config");
	}
	else
	{
		TestFail("shop_register_and_dynamic_config", "id=%d found=%d cost=%d->%d en=%d/%d",
			g_iTestSkillId, found_skill, orig_cost, updated_cost, disabled_ok, enabled_ok);
		return;
	}

	// Pre-buy veto test
	g_bVetoNextShopBuy = true;
	new bool:veto_buy = reze_shop_buy_item(bot, g_iTestSkillId, false);
	g_bVetoNextShopBuy = false;
	if (!veto_buy && reze_econ_get_credits(bot) == 110)
	{
		TestPass("shop_buy_pre_veto");
	}
	else
	{
		TestFail("shop_buy_pre_veto", "veto_buy=%d bal=%d", veto_buy, reze_econ_get_credits(bot));
	}

	// Successful buy -> deducts 25 (bal=85), increments count, starts cooldown, blocks immediate rebuy
	g_bSawShopBuyPost = false;
	new bool:buy1 = reze_shop_buy_item(bot, g_iTestSkillId, false);
	new bal_after_buy = reze_econ_get_credits(bot);
	new buys_cnt = reze_shop_get_player_purchases(bot, g_iTestSkillId, false);
	new Float:cd_left = reze_shop_get_cooldown_left(bot, g_iTestSkillId);
	new bool:buy2_cd = reze_shop_buy_item(bot, g_iTestSkillId, false);

	if (buy1 && bal_after_buy == 85 && buys_cnt >= 1 && cd_left > 0.0 && g_bSawShopBuyPost
		&& !buy2_cd && reze_econ_get_credits(bot) == 85)
	{
		TestPass("shop_buy_and_cooldown_enforced");
	}
	else
	{
		TestFail("shop_buy_and_cooldown_enforced", "buy1=%d bal=%d cnt=%d cd=%.1f post=%d buy2=%d",
			buy1, bal_after_buy, buys_cnt, cd_left, g_bSawShopBuyPost, buy2_cd);
	}

	// Round limit test (limit_per_round = 1, cooldown = 0.0)
	new bool:lim1 = reze_shop_buy_item(bot, g_iTestLimitedItemId, false);
	new bool:lim2 = reze_shop_buy_item(bot, g_iTestLimitedItemId, false);
	if (lim1 && !lim2 && reze_econ_get_credits(bot) == 75)
	{
		TestPass("shop_round_limit_enforced");
	}
	else
	{
		TestFail("shop_round_limit_enforced", "lim1=%d lim2=%d bal=%d", lim1, lim2, reze_econ_get_credits(bot));
	}
}

// ============================================================================
// Master Command: `reze_selftest_all`
// ============================================================================

public SrvCmd_TestAll()
{
	server_print("[REZE_TEST] START: all");
	RunSuite_Reload();
	RunSuite_Core();
	RunSuite_Combat();
	RunSuite_Director();
	RunSuite_Economy();

	g_bAllSuitePendingExpiry = true;
	if (!RunSuite_Classes())
	{
		g_bAllSuitePendingExpiry = false;
		server_print("[REZE_TEST] DONE: all");
	}
	return PLUGIN_HANDLED;
}

#include <amxmodx>
#include <amxmisc>
#include <reapi>
#include <reze>

#pragma semicolon 1

#define PLUGIN_NAME     "ReZE Addon: Team Leader"
#define PLUGIN_AUTHOR   "ReZE Team"

#define MARKER_DURATION     12.0
#define MARKER_COOLDOWN     3.0

// Stock Half-Life / CS 1.6 sprites & sounds only
static const SPR_SHOCKWAVE[]    = "sprites/shockwave.spr";
static const SPR_LASERBEAM[]    = "sprites/laserbeam.spr";
static const SPR_GLOW[]         = "sprites/glow01.spr";
static const SND_PING[]         = "buttons/bell1.wav";
static const SND_CALLOUT[]      = "buttons/button9.wav";

enum MarkerType
{
	MARK_DEFEND = 0,
	MARK_FALLBACK,
	MARK_FOLLOW
};

static const g_szMarkerLabels[MarkerType][] =
{
	"DEFEND HERE",
	"FALL BACK",
	"FOLLOW LEADER"
};

static const g_iMarkerColors[MarkerType][3] =
{
	{255, 200, 40},     // Defend: Gold
	{255, 70, 50},      // Fall Back: Red
	{60, 210, 255}      // Follow: Cyan
};

// Precached sprites
new g_sprShockwave;
new g_sprLaser;
new g_sprGlow;

// Leader state
new g_iLeader = 0;
new bool:g_bBeaconEnabled = true;
new bool:g_bGlowEnabled = true;
new g_iVoteTarget[MAX_PLAYERS + 1];

// Active world marker ping
new bool:g_bMarkerActive;
new Float:g_vecMarkerPos[3];
new Float:g_flMarkerExpire;
new Float:g_flLastMarkerTime;
new MarkerType:g_iMarkerType = MARK_DEFEND;

// Defend countdown callout tracking
new g_iLastDefendCalloutSec = -1;

// Config
new Float:g_flVoteRatio = 0.40;
new g_iAdminFlag = ADMIN_SLAY;

new bool:g_bHasConfig;
new bool:g_bHasDirector;

public plugin_precache()
{
	g_sprShockwave = precache_model(SPR_SHOCKWAVE);
	g_sprLaser = precache_model(SPR_LASERBEAM);
	g_sprGlow = precache_model(SPR_GLOW);

	precache_sound(SND_PING);
	precache_sound(SND_CALLOUT);
}

public plugin_init()
{
	register_plugin(PLUGIN_NAME, REZE_VERSION_STR, PLUGIN_AUTHOR);

	// Leader menu / info commands
	register_clcmd("say /leader", "Cmd_Leader");
	register_clcmd("say !leader", "Cmd_Leader");
	register_clcmd("say_team /leader", "Cmd_Leader");
	register_clcmd("reze_leader", "Cmd_Leader");

	// Vote leader commands
	register_clcmd("say /voteleader", "Cmd_VoteLeader");
	register_clcmd("say !voteleader", "Cmd_VoteLeader");
	register_clcmd("say /vl", "Cmd_VoteLeader");
	register_clcmd("say !vl", "Cmd_VoteLeader");
	register_clcmd("reze_voteleader", "Cmd_VoteLeader");

	// Marker ping commands
	register_clcmd("say /mark", "Cmd_Mark");
	register_clcmd("say !mark", "Cmd_Mark");
	register_clcmd("say_team /mark", "Cmd_Mark");
	register_clcmd("reze_mark", "Cmd_Mark");

	// Radio shortcuts for the Leader (places contextual markers automatically)
	register_clcmd("holdpos", "Cmd_RadioHold");
	register_clcmd("fallback", "Cmd_RadioFallback");
	register_clcmd("followme", "Cmd_RadioFollow");

	// Admin assign command
	register_concmd("reze_setleader", "Cmd_AdminSetLeader", ADMIN_SLAY, "<target|clear> - Assign or clear Human Team Leader");
}

public plugin_cfg()
{
	RefreshModules();
	LoadConfig();
}

public client_disconnected(id)
{
	g_iVoteTarget[id] = 0;

	// Clear votes cast FOR the disconnecting player
	for (new i = 1; i <= MaxClients; i++)
	{
		if (g_iVoteTarget[i] == id)
		{
			g_iVoteTarget[i] = 0;
		}
	}

	if (id == g_iLeader)
	{
		ClearLeader(true);
	}
}

RefreshModules()
{
	g_bHasConfig = reze_has_module(REZE_LIB_CONFIG);
	g_bHasDirector = reze_has_module(REZE_LIB_DIRECTOR);
}

LoadConfig()
{
	if (!g_bHasConfig)
	{
		return;
	}

	g_flVoteRatio = floatclamp(reze_cfg_get_float("leader.vote_ratio", 0.40), 0.10, 1.0);
	new szFlag[16];
	reze_cfg_get_string("admin.flag", szFlag, charsmax(szFlag), "e");
	if (szFlag[0])
	{
		g_iAdminFlag = read_flags(szFlag);
	}
}

public reze_fw_config_reloaded(revision)
{
	#pragma unused revision
	RefreshModules();
	LoadConfig();
}

public reze_fw_round_start(round_num)
{
	#pragma unused round_num
	ResetVotes();
	g_bMarkerActive = false;
	g_iLastDefendCalloutSec = -1;

	// Keep existing leader if still connected and human; otherwise clear
	if (g_iLeader > 0)
	{
		if (!is_user_connected(g_iLeader) || !reze_is_human(g_iLeader))
		{
			ClearLeader(false);
		}
		else if (g_bGlowEnabled && is_user_alive(g_iLeader))
		{
			ApplyLeaderGlow(g_iLeader);
		}
	}
}

public reze_fw_player_spawn_post(id, RezeTeam:team)
{
	if (id == g_iLeader && team == REZE_TEAM_HUMAN && g_bGlowEnabled && is_user_alive(id))
	{
		ApplyLeaderGlow(id);
	}
}

public reze_fw_infect_post(victim, attacker, RezeInfectReason:reason)
{
	#pragma unused attacker, reason
	if (victim == g_iLeader)
	{
		new szName[MAX_NAME_LENGTH];
		get_user_name(victim, szName, charsmax(szName));
		client_print_color(0, print_team_red, "^4[ReZE]^1 Team Leader ^3%s^1 was infected! Type ^4/voteleader^1 to elect a new leader.", szName);
		ClearLeader(false);
	}
}

public reze_fw_leader_changed(old_leader, new_leader)
{
	if (reze_is_valid_player(old_leader) && is_user_connected(old_leader))
	{
		RemoveLeaderGlow(old_leader);
	}

	g_iLeader = new_leader;

	if (reze_is_valid_player(new_leader) && is_user_connected(new_leader))
	{
		g_bBeaconEnabled = true;
		g_bGlowEnabled = true;
		if (is_user_alive(new_leader))
		{
			ApplyLeaderGlow(new_leader);
		}
		ResetVotes();

		new szName[MAX_NAME_LENGTH];
		get_user_name(new_leader, szName, charsmax(szName));
		client_print_color(
			0, print_team_blue,
			"^4[ReZE]^1 ^3%s^1 is now the ^4Team Leader^1! (Leader commands: ^4/leader^1, ^4/mark^1)",
			szName
		);
	}
}

public reze_fw_defend_start(Float:duration, const label[], activator)
{
	#pragma unused activator
	g_iLastDefendCalloutSec = -1;

	if (g_iLeader > 0 && is_user_connected(g_iLeader))
	{
		new szName[MAX_NAME_LENGTH];
		get_user_name(g_iLeader, szName, charsmax(szName));
		client_print_color(
			0, print_team_blue,
			"^4[LEADER %s]^1 Hold the line: ^3%s^1 (^4%ds^1)!",
			szName, label, floatround(duration, floatround_ceil)
		);
	}
}

public reze_fw_defend_end(const label[])
{
	g_iLastDefendCalloutSec = -1;

	if (g_iLeader > 0 && is_user_connected(g_iLeader))
	{
		new szName[MAX_NAME_LENGTH];
		get_user_name(g_iLeader, szName, charsmax(szName));
		client_print_color(
			0, print_team_blue,
			"^4[LEADER %s]^1 ^3%s^1 complete — ^4FALL BACK NOW!^1",
			szName, label
		);
	}
}

/**
 * Consolidated 1 Hz tick: renders Leader beacon, active world marker, and defend countdown callouts.
 */
public reze_fw_tick_1hz(Float:gametime)
{
	// Sync with Director in case another module updated leader
	if (g_bHasDirector)
	{
		new iDirLeader = reze_director_get_leader();
		if (iDirLeader != g_iLeader)
		{
			g_iLeader = iDirLeader;
		}
	}

	// 1. Render Leader Beacon ring
	if (g_iLeader > 0 && g_bBeaconEnabled && is_user_alive(g_iLeader) && reze_is_human(g_iLeader))
	{
		new Float:vecPos[3];
		get_entvar(g_iLeader, var_origin, vecPos);
		vecPos[2] -= 28.0;
		Fx_Ring(vecPos, 72.0, 255, 215, 40, 210);
	}

	// 2. Render Active World Marker Ping
	if (g_bMarkerActive)
	{
		if (gametime >= g_flMarkerExpire)
		{
			g_bMarkerActive = false;
		}
		else
		{
			new r = g_iMarkerColors[g_iMarkerType][0];
			new g = g_iMarkerColors[g_iMarkerType][1];
			new b = g_iMarkerColors[g_iMarkerType][2];

			Fx_Ring(g_vecMarkerPos, 95.0, r, g, b, 230);

			new Float:vecTop[3];
			vecTop[0] = g_vecMarkerPos[0];
			vecTop[1] = g_vecMarkerPos[1];
			vecTop[2] = g_vecMarkerPos[2] + 140.0;
			Fx_VerticalBeam(g_vecMarkerPos, vecTop, r, g, b);
			Fx_GlowSprite(vecTop, 10, 220);
		}
	}

	// 3. Defend countdown milestone chat callouts (10s / 5s)
	if (g_bHasDirector && g_iLeader > 0 && is_user_alive(g_iLeader) && reze_director_is_defending())
	{
		new iSecLeft = floatround(reze_director_get_defend_left(), floatround_ceil);
		if ((iSecLeft == 10 || iSecLeft == 5) && iSecLeft != g_iLastDefendCalloutSec)
		{
			g_iLastDefendCalloutSec = iSecLeft;
			new szLabel[REZE_MAX_NAME_LEN], szLeader[MAX_NAME_LENGTH];
			reze_director_get_defend_label(szLabel, charsmax(szLabel));
			get_user_name(g_iLeader, szLeader, charsmax(szLeader));
			client_print_color(
				0, print_team_blue,
				"^4[LEADER %s]^1 ^3%s^1: ^4%d seconds^1 remaining — prepare to move!",
				szLeader, szLabel[0] ? szLabel : "DEFEND", iSecLeft
			);
		}
	}
}

// ============================================================================
// Commands: /leader, /voteleader, /mark, radio hooks, reze_setleader
// ============================================================================

public Cmd_Leader(id)
{
	if (!is_user_connected(id))
	{
		return PLUGIN_HANDLED;
	}

	if (id == g_iLeader && is_user_alive(id) && reze_is_human(id))
	{
		OpenLeaderMenu(id);
		return PLUGIN_HANDLED;
	}

	if (g_iLeader > 0 && is_user_connected(g_iLeader))
	{
		new szName[MAX_NAME_LENGTH];
		get_user_name(g_iLeader, szName, charsmax(szName));
		client_print_color(id, print_team_blue, "^4[ReZE]^1 Current Team Leader: ^3%s^1. Type ^4/voteleader^1 to nominate a new leader.", szName);
	}
	else
	{
		client_print_color(id, print_team_default, "^4[ReZE]^1 No Team Leader assigned. Type ^4/voteleader^1 to elect one!");
	}

	return PLUGIN_HANDLED;
}

public Cmd_VoteLeader(id)
{
	if (!is_user_connected(id))
	{
		return PLUGIN_HANDLED;
	}

	if (!reze_is_human(id))
	{
		client_print_color(id, print_team_default, "^4[ReZE]^1 Only Humans can vote for a Team Leader.");
		return PLUGIN_HANDLED;
	}

	new players[MAX_PLAYERS], iCount;
	get_players_ex(players, iCount, GetPlayers_ExcludeDead | GetPlayers_ExcludeHLTV);

	new hMenu = menu_create("\yVote for Human Team Leader", "Menu_VoteLeaderHandler");
	new iAdded = 0, p, szName[MAX_NAME_LENGTH], szLabel[96], szUid[16];

	for (new i = 0; i < iCount; i++)
	{
		p = players[i];
		if (!reze_is_human(p))
		{
			continue;
		}

		get_user_name(p, szName, charsmax(szName));
		new iVotes = CountVotesFor(p);
		formatex(szLabel, charsmax(szLabel), "%s \d(%d votes)%s", szName, iVotes, (p == g_iLeader) ? " \y[CURRENT]" : "");
		num_to_str(get_user_userid(p), szUid, charsmax(szUid));
		menu_additem(hMenu, szLabel, szUid);
		iAdded++;
	}

	if (iAdded == 0)
	{
		menu_destroy(hMenu);
		client_print_color(id, print_team_default, "^4[ReZE]^1 No eligible humans to vote for.");
		return PLUGIN_HANDLED;
	}

	menu_display(id, hMenu);
	return PLUGIN_HANDLED;
}

public Menu_VoteLeaderHandler(id, hMenu, item)
{
	if (item == MENU_EXIT || !is_user_connected(id))
	{
		menu_destroy(hMenu);
		return PLUGIN_HANDLED;
	}

	new szInfo[16], iAccess, iCallback;
	menu_item_getinfo(hMenu, item, iAccess, szInfo, charsmax(szInfo), _, _, iCallback);
	menu_destroy(hMenu);

	new iTarget = find_player("k", str_to_num(szInfo));
	if (!reze_is_valid_player(iTarget) || !is_user_alive(iTarget) || !reze_is_human(iTarget))
	{
		client_print_color(id, print_team_default, "^4[ReZE]^1 That player is no longer eligible.");
		return PLUGIN_HANDLED;
	}

	g_iVoteTarget[id] = iTarget;

	new iVotes = CountVotesFor(iTarget);
	new iHumans = max(1, reze_get_alive_humans());
	new iNeeded = (iHumans <= 2) ? 1 : max(2, floatround(float(iHumans) * g_flVoteRatio, floatround_ceil));

	new szVoter[MAX_NAME_LENGTH], szTarget[MAX_NAME_LENGTH];
	get_user_name(id, szVoter, charsmax(szVoter));
	get_user_name(iTarget, szTarget, charsmax(szTarget));

	client_print_color(
		0, print_team_blue,
		"^4[ReZE]^1 ^3%s^1 voted for ^3%s^1 as Team Leader (^4%d/%d^1).",
		szVoter, szTarget, iVotes, iNeeded
	);

	if (iVotes >= iNeeded)
	{
		AssignLeader(iTarget);
	}

	return PLUGIN_HANDLED;
}

public Cmd_Mark(id)
{
	if (!is_user_connected(id) || id != g_iLeader || !is_user_alive(id) || !reze_is_human(id))
	{
		client_print_color(id, print_team_default, "^4[ReZE]^1 Only the alive Team Leader can place markers.");
		return PLUGIN_HANDLED;
	}

	PlaceMarkerAtAim(id, MARK_DEFEND);
	return PLUGIN_HANDLED;
}

public Cmd_RadioHold(id)
{
	if (id == g_iLeader && is_user_alive(id) && reze_is_human(id))
	{
		PlaceMarkerAtAim(id, MARK_DEFEND);
	}
	return PLUGIN_CONTINUE;
}

public Cmd_RadioFallback(id)
{
	if (id == g_iLeader && is_user_alive(id) && reze_is_human(id))
	{
		PlaceMarkerAtAim(id, MARK_FALLBACK);
	}
	return PLUGIN_CONTINUE;
}

public Cmd_RadioFollow(id)
{
	if (id == g_iLeader && is_user_alive(id) && reze_is_human(id))
	{
		PlaceMarkerAtOrigin(id, MARK_FOLLOW);
	}
	return PLUGIN_CONTINUE;
}

public Cmd_AdminSetLeader(id, level, cid)
{
	#pragma unused level, cid
	if (id != 0 && !(get_user_flags(id) & g_iAdminFlag))
	{
		console_print(id, "[ReZE] You do not have access to this command.");
		return PLUGIN_HANDLED;
	}

	if (read_argc() < 2)
	{
		console_print(id, "Usage: reze_setleader <name|#userid|clear>");
		return PLUGIN_HANDLED;
	}

	new szArg[64];
	read_argv(1, szArg, charsmax(szArg));

	if (equali(szArg, "clear") || equali(szArg, "none") || equal(szArg, "0"))
	{
		ClearLeader(true);
		console_print(id, "[ReZE] Team Leader cleared.");
		return PLUGIN_HANDLED;
	}

	new iTarget = cmd_target(id, szArg, CMDTARGET_ALLOW_SELF | CMDTARGET_ONLY_ALIVE);
	if (!iTarget)
	{
		return PLUGIN_HANDLED;
	}

	if (!reze_is_human(iTarget))
	{
		console_print(id, "[ReZE] Target must be an alive Human.");
		return PLUGIN_HANDLED;
	}

	AssignLeader(iTarget);
	console_print(id, "[ReZE] Assigned Team Leader.");
	return PLUGIN_HANDLED;
}

// ============================================================================
// Leader Command Menu (/leader)
// ============================================================================

OpenLeaderMenu(id)
{
	new hMenu = menu_create("\yReZE Team Leader Controls", "Menu_LeaderHandler");
	new szItem[64];

	formatex(szItem, charsmax(szItem), "Beacon Ring: %s", g_bBeaconEnabled ? "\yON" : "\rOFF");
	menu_additem(hMenu, szItem, "beacon");

	formatex(szItem, charsmax(szItem), "Gold Glow Shell: %s", g_bGlowEnabled ? "\yON" : "\rOFF");
	menu_additem(hMenu, szItem, "glow");

	menu_additem(hMenu, "Ping Marker: \yDEFEND HERE \d(at aim)", "mark_defend");
	menu_additem(hMenu, "Ping Marker: \rFALL BACK \d(at aim)", "mark_fallback");
	menu_additem(hMenu, "Ping Marker: \wFOLLOW ME \d(at self)", "mark_follow");

	if (g_bHasDirector)
	{
		menu_additem(hMenu, "Callout: Defend 15s", "defend_15");
		menu_additem(hMenu, "Callout: Defend 25s", "defend_25");
	}

	menu_additem(hMenu, "\rResign as Leader", "resign");
	menu_display(id, hMenu);
}

public Menu_LeaderHandler(id, hMenu, item)
{
	if (item == MENU_EXIT || !is_user_connected(id))
	{
		menu_destroy(hMenu);
		return PLUGIN_HANDLED;
	}

	new szInfo[24], iAccess, iCallback;
	menu_item_getinfo(hMenu, item, iAccess, szInfo, charsmax(szInfo), _, _, iCallback);
	menu_destroy(hMenu);

	if (id != g_iLeader || !is_user_alive(id) || !reze_is_human(id))
	{
		return PLUGIN_HANDLED;
	}

	if (equal(szInfo, "beacon"))
	{
		g_bBeaconEnabled = !g_bBeaconEnabled;
		client_print_color(id, print_team_blue, "^4[ReZE]^1 Leader beacon ring is now ^3%s^1.", g_bBeaconEnabled ? "ON" : "OFF");
		OpenLeaderMenu(id);
	}
	else if (equal(szInfo, "glow"))
	{
		g_bGlowEnabled = !g_bGlowEnabled;
		if (g_bGlowEnabled)
		{
			ApplyLeaderGlow(id);
		}
		else
		{
			RemoveLeaderGlow(id);
		}
		client_print_color(id, print_team_blue, "^4[ReZE]^1 Leader glow shell is now ^3%s^1.", g_bGlowEnabled ? "ON" : "OFF");
		OpenLeaderMenu(id);
	}
	else if (equal(szInfo, "mark_defend"))
	{
		PlaceMarkerAtAim(id, MARK_DEFEND);
		OpenLeaderMenu(id);
	}
	else if (equal(szInfo, "mark_fallback"))
	{
		PlaceMarkerAtAim(id, MARK_FALLBACK);
		OpenLeaderMenu(id);
	}
	else if (equal(szInfo, "mark_follow"))
	{
		PlaceMarkerAtOrigin(id, MARK_FOLLOW);
		OpenLeaderMenu(id);
	}
	else if (equal(szInfo, "defend_15"))
	{
		if (g_bHasDirector)
		{
			reze_director_start_defend(15.0, "LEADER DEFEND", id);
		}
		OpenLeaderMenu(id);
	}
	else if (equal(szInfo, "defend_25"))
	{
		if (g_bHasDirector)
		{
			reze_director_start_defend(25.0, "LEADER DEFEND", id);
		}
		OpenLeaderMenu(id);
	}
	else if (equal(szInfo, "resign"))
	{
		ClearLeader(true);
	}

	return PLUGIN_HANDLED;
}

// ============================================================================
// Marker & Leader Helpers
// ============================================================================

PlaceMarkerAtAim(id, MarkerType:type)
{
	new Float:flNow = get_gametime();
	if (flNow - g_flLastMarkerTime < MARKER_COOLDOWN)
	{
		client_print_color(id, print_team_default, "^4[ReZE]^1 Please wait a moment before placing another marker.");
		return;
	}

	new iAim[3];
	get_user_origin(id, iAim, Origin_AimEndEyes);

	new Float:vecAim[3];
	vecAim[0] = float(iAim[0]);
	vecAim[1] = float(iAim[1]);
	vecAim[2] = float(iAim[2]) + 8.0;

	ActivateMarker(id, vecAim, type);
}

PlaceMarkerAtOrigin(id, MarkerType:type)
{
	new Float:flNow = get_gametime();
	if (flNow - g_flLastMarkerTime < MARKER_COOLDOWN)
	{
		return;
	}

	new Float:vecPos[3];
	get_entvar(id, var_origin, vecPos);
	vecPos[2] -= 20.0;

	ActivateMarker(id, vecPos, type);
}

ActivateMarker(id, const Float:pos[3], MarkerType:type)
{
	new Float:flNow = get_gametime();
	g_flLastMarkerTime = flNow;
	g_bMarkerActive = true;
	g_iMarkerType = type;
	g_flMarkerExpire = flNow + MARKER_DURATION;
	g_vecMarkerPos[0] = pos[0];
	g_vecMarkerPos[1] = pos[1];
	g_vecMarkerPos[2] = pos[2];

	new r = g_iMarkerColors[type][0];
	new g = g_iMarkerColors[type][1];
	new b = g_iMarkerColors[type][2];

	Fx_Ring(pos, 110.0, r, g, b, 250);
	rh_emit_sound2(0, 0, CHAN_ITEM, SND_PING, 0.85, ATTN_NORM, 0, PITCH_NORM, 0, pos);

	new szLeader[MAX_NAME_LENGTH];
	get_user_name(id, szLeader, charsmax(szLeader));

	// Notify all humans with chat + crisp DHUD banner
	new players[MAX_PLAYERS], iCount;
	get_players_ex(players, iCount, GetPlayers_ExcludeBots | GetPlayers_ExcludeHLTV);

	set_dhudmessage(r, g, b, -1.0, 0.28, 0, 0.0, 2.5, 0.05, 0.35);
	for (new i = 0; i < iCount; i++)
	{
		new p = players[i];
		if (!reze_is_human(p))
		{
			continue;
		}
		show_dhudmessage(p, "[ LEADER: %s ]", g_szMarkerLabels[type]);
		client_print_color(p, print_team_blue, "^4[LEADER %s]^1 >> ^3%s^1 <<", szLeader, g_szMarkerLabels[type]);
	}
}

AssignLeader(target)
{
	if (g_bHasDirector)
	{
		reze_director_set_leader(target);
	}
	else
	{
		reze_fw_leader_changed(g_iLeader, target);
	}
}

ClearLeader(bool:announce)
{
	new iOld = g_iLeader;
	if (g_bHasDirector)
	{
		reze_director_set_leader(0);
	}
	else
	{
		if (reze_is_valid_player(iOld) && is_user_connected(iOld))
		{
			RemoveLeaderGlow(iOld);
		}
		g_iLeader = 0;
	}

	g_bMarkerActive = false;

	if (announce && iOld > 0)
	{
		client_print_color(0, print_team_default, "^4[ReZE]^1 Team Leader slot is now open. Type ^4/voteleader^1 to elect a new leader.");
	}
}

ApplyLeaderGlow(id)
{
	set_entvar(id, var_renderfx, kRenderFxGlowShell);
	set_entvar(id, var_rendermode, kRenderNormal);
	set_entvar(id, var_rendercolor, Float:{255.0, 210.0, 40.0});
	set_entvar(id, var_renderamt, 20.0);
}

RemoveLeaderGlow(id)
{
	set_entvar(id, var_renderfx, kRenderFxNone);
	set_entvar(id, var_rendermode, kRenderNormal);
	set_entvar(id, var_renderamt, 0.0);
}

CountVotesFor(target)
{
	new iVotes = 0;
	for (new i = 1; i <= MaxClients; i++)
	{
		if (g_iVoteTarget[i] == target && is_user_connected(i) && reze_is_human(i))
		{
			iVotes++;
		}
	}
	return iVotes;
}

ResetVotes()
{
	for (new i = 1; i <= MaxClients; i++)
	{
		g_iVoteTarget[i] = 0;
	}
}

Fx_Ring(const Float:origin[3], Float:radius, r, g, b, brightness)
{
	message_begin_f(MSG_PVS, SVC_TEMPENTITY, origin);
	write_byte(TE_BEAMCYLINDER);
	write_coord_f(origin[0]);
	write_coord_f(origin[1]);
	write_coord_f(origin[2]);
	write_coord_f(origin[0]);
	write_coord_f(origin[1]);
	write_coord_f(origin[2] + radius);
	write_short(g_sprShockwave);
	write_byte(0);
	write_byte(0);
	write_byte(9);
	write_byte(14);
	write_byte(0);
	write_byte(r);
	write_byte(g);
	write_byte(b);
	write_byte(brightness);
	write_byte(0);
	message_end();
}

Fx_VerticalBeam(const Float:startPos[3], const Float:endPos[3], r, g, b)
{
	message_begin_f(MSG_PVS, SVC_TEMPENTITY, startPos);
	write_byte(TE_BEAMPOINTS);
	write_coord_f(startPos[0]);
	write_coord_f(startPos[1]);
	write_coord_f(startPos[2]);
	write_coord_f(endPos[0]);
	write_coord_f(endPos[1]);
	write_coord_f(endPos[2]);
	write_short(g_sprLaser);
	write_byte(0);
	write_byte(0);
	write_byte(10);
	write_byte(16);
	write_byte(0);
	write_byte(r);
	write_byte(g);
	write_byte(b);
	write_byte(210);
	write_byte(0);
	message_end();
}

Fx_GlowSprite(const Float:origin[3], scale, brightness)
{
	message_begin_f(MSG_PVS, SVC_TEMPENTITY, origin);
	write_byte(TE_GLOWSPRITE);
	write_coord_f(origin[0]);
	write_coord_f(origin[1]);
	write_coord_f(origin[2]);
	write_short(g_sprGlow);
	write_byte(10);
	write_byte(scale);
	write_byte(brightness);
	message_end();
}

"""Discord interaction payloads and embed builders for the ReZE bot (pure stdlib).

User-controlled text passes through ``sanitize_discord_text`` and payloads
carry restrictive ``allowed_mentions`` so embeds never mass-ping.
"""

from __future__ import annotations

import re

EPHEMERAL_FLAG = 64
CALLBACK_CHANNEL_MESSAGE = 4
CALLBACK_DEFERRED_CHANNEL_MESSAGE = 5
CALLBACK_AUTOCOMPLETE = 8
CALLBACK_MODAL = 9

CUSTOM_ID_OPEN_MODAL = "reze:link_open_modal"
CUSTOM_ID_MODAL_SUBMIT = "reze:link_modal_submit"
CUSTOM_ID_STATUS_REFRESH = "reze:status:refresh"
CUSTOM_ID_STATUS_TOGGLE_POP = "reze:status:toggle_pop_role"

PREFIX_RPT_CLAIM = "reze:rpt:claim:"
PREFIX_RPT_KICK = "reze:rpt:kick:"
PREFIX_RPT_HWIDBAN = "reze:rpt:hwidban:"
PREFIX_RPT_DISMISS = "reze:rpt:dismiss:"
PREFIX_RPT_MODAL_KICK = "reze:rptmodal:kick:"
PREFIX_RPT_MODAL_HWIDBAN = "reze:rptmodal:hwidban:"

COLOR_ONLINE = 0x2ECC71
COLOR_OFFLINE = 0x95A5A6
COLOR_INFO = 0x3498DB
COLOR_REPORT = 0xE74C3C
COLOR_CLAIMED = 0xF39C12

_MARKDOWN_META_RE = re.compile(r"([\\*_`~|\[\]()])")
_MASS_PING_RE = re.compile(r"@(everyone|here)", re.IGNORECASE)
_MENTION_RE = re.compile(r"<@(!?&?\d+)>")


def sanitize_discord_text(text: str, max_len: int = 64) -> str:
    """Escape Discord markdown and neutralize mass/mention pings in ``text``."""
    cleaned = str(text or "").replace("\r", " ").replace("\n", " ").strip()[:max_len]
    cleaned = _MARKDOWN_META_RE.sub(r"\\\1", cleaned)
    cleaned = _MASS_PING_RE.sub("@\u200b\\1", cleaned)
    return _MENTION_RE.sub("<@\u200b\\1>", cleaned)


def _truncate(text: str, limit: int) -> str:
    text = str(text or "")
    return text if len(text) <= limit else text[: limit - 1].rstrip() + "…"


def _field(name, value, inline=False):
    f = {"name": name, "value": value}
    if inline:
        f["inline"] = True
    return f


def ephemeral_reply(content: str) -> dict:
    return {"type": CALLBACK_CHANNEL_MESSAGE, "data": {
        "content": content, "flags": EPHEMERAL_FLAG, "allowed_mentions": {"parse": []}}}


def embed_reply(embed: dict, ephemeral: bool = False, components: list | None = None, content: str = "") -> dict:
    data: dict = {"embeds": [embed], "allowed_mentions": {"parse": []}}
    if ephemeral:
        data["flags"] = EPHEMERAL_FLAG
    if components:
        data["components"] = components
    if content:
        data["content"] = content
    return {"type": CALLBACK_CHANNEL_MESSAGE, "data": data}


def deferred_reply(ephemeral: bool = True) -> dict:
    return {"type": CALLBACK_DEFERRED_CHANNEL_MESSAGE, "data": {"flags": EPHEMERAL_FLAG} if ephemeral else {}}


def autocomplete_reply(choices: list[tuple[str, str]]) -> dict:
    safe = [{"name": _truncate(str(n), 100), "value": _truncate(str(v), 100)} for n, v in (choices or [])[:25]]
    return {"type": CALLBACK_AUTOCOMPLETE, "data": {"choices": safe}}


def verify_panel_message_body() -> dict:
    """Message body for the Link CS 1.6 Account panel."""
    return {
        "embeds": [{
            "title": "Link Your CS 1.6 Account",
            "description": (
                "1. Join the CS 1.6 Zombie Escape server and type `/linkdiscord` in chat.\n"
                "2. Click **Link CS 1.6 Account** below (or run `/link <code>`).\n"
                "3. Paste your code to activate **Free-VIP** immediately!"
            ),
            "color": COLOR_INFO,
        }],
        "components": [{"type": 1, "components": [
            {"type": 2, "style": 1, "custom_id": CUSTOM_ID_OPEN_MODAL, "label": "Link CS 1.6 Account"},
        ]}],
        "allowed_mentions": {"parse": []},
    }


def _status_players_line(data: dict, max_players: int = 8) -> str:
    players = data.get("players")
    if not isinstance(players, list):
        return ""
    names = []
    for player in players:
        if not isinstance(player, dict) or player.get("bot"):
            continue
        name = sanitize_discord_text(player.get("name") or f"#{player.get('id', '?')}", max_len=32)
        if name:
            names.append(name)
        if len(names) >= max_players:
            break
    return _truncate(", ".join(names), 1024)


def build_status_panel_body(server_state_result: dict, state, config) -> dict:
    """Message body for the persistent server status panel."""
    online = bool((server_state_result or {}).get("online"))
    data = (server_state_result or {}).get("data") or {}
    if not isinstance(data, dict):
        data = {}

    embed: dict = {
        "title": "ReZE Server Status",
        "color": COLOR_ONLINE if online else COLOR_OFFLINE,
        "fields": [_field("Status", "**ONLINE**" if online else "**OFFLINE**", inline=True)],
    }
    server_name = str(data.get("serverName") or "").strip()
    if server_name:
        embed["fields"].append(_field("Server", _truncate(sanitize_discord_text(server_name, 64), 256)))
    if online:
        map_name = str(data.get("mapName") or "").strip() or "unknown"
        next_map = str(data.get("nextMap") or "").strip()
        round_num = data.get("round")
        state_name = str(data.get("state") or "").strip() or "UNKNOWN"
        human_count = int(data.get("humanCount") or 0)
        max_players = int(data.get("maxPlayers") or 0)
        bot_count = int(data.get("botCount") or 0)
        embed["fields"] += [
            _field("Map", sanitize_discord_text(map_name, 64), inline=True),
            _field("Next Map", sanitize_discord_text(next_map, 64) if next_map else "-", inline=True),
            _field("Round / State", f"R{round_num if round_num is not None else '?'} • {sanitize_discord_text(state_name, 32)}", inline=True),
            _field("Real Humans vs YaPB Bots", f"{human_count}/{max_players} ({bot_count} bots)", inline=True),
        ]
        happy = data.get("happyHour")
        if isinstance(happy, dict) and happy.get("active"):
            label = sanitize_discord_text(happy.get("label") or "Happy Hour", 64)
            flags = str(happy.get("freeVipFlags") or "").strip()
            hh_text = f"{label} • x{happy.get('xpMult') or 1} XP • x{happy.get('apMult') or 1} AP"
            if flags:
                hh_text += f" • Free-VIP `{sanitize_discord_text(flags, 32)}`"
            embed["fields"].append(_field("Happy Hour", _truncate(hh_text, 256)))
        players_line = _status_players_line(data)
        if players_line:
            embed["fields"].append(_field("Online Players", players_line))
        address = state.get_server_address(getattr(config, "server_address", ""))
        if address:
            embed["fields"].append(_field("Connect", f"```connect {sanitize_discord_text(address, 120)}```"))
    else:
        embed["fields"].append(_field("Detail", "HLDS snapshot is stale or missing; the server may be offline or restarting."))

    components = [{"type": 1, "components": [
        {"type": 2, "style": 2, "custom_id": CUSTOM_ID_STATUS_REFRESH, "label": "Refresh"},
        {"type": 2, "style": 1, "custom_id": CUSTOM_ID_STATUS_TOGGLE_POP, "label": "Ping Me When Active"},
    ]}]
    return {"embeds": [embed], "components": components, "allowed_mentions": {"parse": []}}


def _report_history_line(history) -> str:
    if not isinstance(history, list):
        return ""
    lines = []
    for entry in history[-8:]:
        if isinstance(entry, dict):
            etype = str(entry.get("type") or entry.get("event") or "").strip()
            lbl = sanitize_discord_text(entry.get("label") or entry.get("text") or "object", 48)
            t = entry.get("timeSec")
            rnd = entry.get("round")
            eid = entry.get("entityId")
            if etype == "trigger":
                prefix = f"[{float(t):.1f}s R{rnd}] " if t is not None and rnd is not None else ""
                text = f"{prefix}trigger: {lbl}"
            elif etype == "breakable_killed":
                prefix = f"[{float(t):.1f}s R{rnd}] " if t is not None and rnd is not None else ""
                text = f"{prefix}broke #{eid}: {lbl}"
            elif etype == "breakable_damage":
                prefix = f"[{float(t):.1f}s R{rnd}] " if t is not None and rnd is not None else ""
                dmg = int(round(float(entry.get("damage") or 0)))
                text = f"{prefix}dmg #{eid} ({dmg}): {lbl}"
            else:
                text = sanitize_discord_text(entry.get("text") or etype or "", 120)
        else:
            text = sanitize_discord_text(str(entry or ""), 120)
        if text:
            lines.append(text)
    return _truncate("\n".join(lines), 1024)


def _report_button(label: str, prefix: str, report_id: str, style: int, disabled: bool = False) -> dict:
    button = {"type": 2, "style": style, "label": label, "custom_id": f"{prefix}{report_id}"}
    if disabled:
        button["disabled"] = True
    return button


def build_report_message_body(event_dict: dict, report_record: dict, repeat_count: int = 1) -> dict:
    """Message body for an anti-grief player report with moderation buttons."""
    event = event_dict if isinstance(event_dict, dict) else {}
    record = report_record if isinstance(report_record, dict) else {}
    report_id = str(record.get("reportId") or "")
    status = str(record.get("status") or "open")

    suspect = sanitize_discord_text(record.get("suspectName") or "Unknown", 64)
    reporter = sanitize_discord_text(record.get("reporterName") or "console", 64)
    map_name = sanitize_discord_text(record.get("mapName") or event.get("mapName") or "unknown", 64)
    round_num = record.get("round")
    if round_num is None:
        round_num = "?"

    if status == "claimed":
        color = COLOR_CLAIMED
    elif status == "resolved":
        color = COLOR_ONLINE
    elif status == "dismissed":
        color = COLOR_OFFLINE
    else:
        color = COLOR_REPORT

    auth_id = sanitize_discord_text(record.get("suspectAuthId") or "unknown", 64)
    id_summary = f"`{auth_id}`"
    if record.get("suspectHwid"):
        id_summary += f"\nHWID `{sanitize_discord_text(record.get('suspectHwid'), 64)}`"
    if record.get("suspectVerified"):
        id_summary += "\nNextClient verified"

    embed: dict = {
        "title": "Anti-Grief Player Report",
        "description": f"**{suspect}** reported by **{reporter}**",
        "color": color,
        "fields": [
            _field("Suspect", f"{suspect} (#{record.get('suspectSlot', '?')})", inline=True),
            _field("Reporter", reporter, inline=True),
            _field("Map / Round", f"{map_name} • R{round_num}", inline=True),
            _field("AuthID / HWID", _truncate(id_summary, 1024) or "-"),
            _field("Reason", _truncate(sanitize_discord_text(record.get("reason") or "-", 200), 1024)),
            _field("Repeat Offender", f"{repeat_count} report(s) in 7d", inline=True),
        ],
    }
    history_line = _report_history_line(record.get("history"))
    if history_line:
        embed["fields"].append(_field("Recent Triggers / Breakables", history_line))
    timestamp = str(event.get("timestamp") or "").strip()
    if timestamp:
        embed["timestamp"] = timestamp

    all_disabled = status in ("resolved", "dismissed")
    claimed = status == "claimed"
    buttons = [
        _report_button("Claimed" if claimed else "Claim", PREFIX_RPT_CLAIM, report_id, 1, disabled=claimed or all_disabled),
        _report_button("Kick", PREFIX_RPT_KICK, report_id, 3, disabled=all_disabled),
        _report_button("HWID Ban", PREFIX_RPT_HWIDBAN, report_id, 3, disabled=all_disabled),
        _report_button("Dismiss", PREFIX_RPT_DISMISS, report_id, 2, disabled=all_disabled),
    ]
    claimed_by = str(record.get("claimedBy") or "")
    resolved_by = str(record.get("resolvedBy") or "")
    if claimed and claimed_by:
        embed["footer"] = {"text": _truncate(f"Claimed by <@{claimed_by}>", 2048)}
    elif status == "resolved":
        action = sanitize_discord_text(record.get("resolutionAction") or "resolved", 64)
        embed["footer"] = {"text": _truncate(f"Resolved ({action}) by @{resolved_by}", 2048)}
    elif status == "dismissed":
        embed["footer"] = {"text": _truncate(f"Dismissed by @{resolved_by}", 2048)}

    return {"embeds": [embed], "components": [{"type": 1, "components": buttons}], "allowed_mentions": {"parse": []}}


def _fmt_playtime(seconds) -> str:
    try:
        total = int(seconds or 0)
    except (TypeError, ValueError):
        total = 0
    hours, rem = divmod(total, 3600)
    return f"{hours}h{rem // 60:02d}m"


def build_stats_embed(profile_data: dict) -> dict:
    """Embed for a player profile stats lookup."""
    p = profile_data if isinstance(profile_data, dict) else {}
    econ = p.get("economy") if isinstance(p.get("economy"), dict) else {}
    career = p.get("career") if isinstance(p.get("career"), dict) else {}
    combat = p.get("combat") if isinstance(p.get("combat"), dict) else {}
    prog = p.get("progression") if isinstance(p.get("progression"), dict) else {}
    link = p.get("discord") if isinstance(p.get("discord"), dict) else {}
    name = sanitize_discord_text(p.get("lastName") or p.get("playerName") or p.get("name") or "Player", 64)

    quests_text = "-"
    qobj = p.get("quests")
    if isinstance(qobj, dict):
        if isinstance(qobj.get("daily"), list) or isinstance(qobj.get("weekly"), list):
            daily = qobj.get("daily") or []
            weekly = qobj.get("weekly") or []
            d_done = sum(1 for q in daily if isinstance(q, dict) and q.get("completed"))
            w_done = sum(1 for q in weekly if isinstance(q, dict) and q.get("completed"))
            parts = []
            if daily:
                parts.append(f"Daily {d_done}/{len(daily)}")
            if weekly:
                parts.append(f"Weekly {w_done}/{len(weekly)}")
            if parts:
                quests_text = ", ".join(parts)
        else:
            parts = []
            if qobj.get("completed") is not None:
                parts.append(f"{qobj['completed']} completed")
            if isinstance(qobj.get("active"), list) and qobj["active"]:
                parts.append(f"{len(qobj['active'])} active")
            if parts:
                quests_text = ", ".join(parts)

    ranks = p.get("ranks")
    ranks_text = "-"
    if isinstance(ranks, dict):
        rank_parts = [f"{k}: #{v}" for k, v in ranks.items() if v is not None]
        if rank_parts:
            ranks_text = _truncate(", ".join(rank_parts), 256)
    elif isinstance(ranks, list) and ranks:
        ranks_text = _truncate(", ".join(sanitize_discord_text(r.get("name") if isinstance(r, dict) else r, 32) for r in ranks[:6]), 256)

    linked_id = str(link.get("discordId") or p.get("linkedDiscordId") or "").strip()
    is_linked = bool(link.get("linked") or linked_id)
    discord_value = f"Yes (<@{linked_id}>)" if is_linked and linked_id else ("Yes" if is_linked else "No")
    vip_flags = str(link.get("freeVipFlags") or p.get("freeVipFlags") or "").strip()
    role_flags = str(p.get("roleFlags") or "").strip()
    combined_flags = "".join(dict.fromkeys(vip_flags + role_flags)) or "-"

    fields = [
        _field("Level", str(econ.get("level", p.get("level", 1))), True),
        _field("XP", str(econ.get("xp", p.get("xp", 0))), True),
        _field("Credits", str(econ.get("credits", p.get("credits", 0))), True),
        _field("Playtime", _fmt_playtime(p.get("playtimeSec", p.get("playtime"))), True),
        _field("Escapes", str(career.get("escapes", prog.get("escapes", p.get("escapes", 0)))), True),
        _field("Boss Kills", str(career.get("bossKills", combat.get("bossKills", p.get("bossKills", 0)))), True),
        _field("Infects", str(career.get("infects", combat.get("infects", p.get("infects", 0)))), True),
        _field("Damage", str(career.get("totalDamage", combat.get("damage", p.get("damage", 0)))), True),
        _field("Discord Linked", discord_value, True),
        _field("Free-VIP Flags", sanitize_discord_text(combined_flags, 32), True),
        _field("Quests", quests_text, True),
        _field("Ranks", ranks_text),
    ]
    return {"title": f"Stats — {name}", "color": COLOR_INFO, "fields": fields}


def build_leaderboard_embed(metric: str, entries: list[dict]) -> dict:
    """Embed for a leaderboard query."""
    raw_metric = str(metric or "level").strip()
    safe_metric = sanitize_discord_text(raw_metric, 64)
    key_map = {"bosses": "bossKills", "damage": "totalDamage"}
    metric_key = key_map.get(raw_metric.lower(), raw_metric)
    lines = []
    for idx, entry in enumerate(entries or []):
        if not isinstance(entry, dict):
            continue
        name = sanitize_discord_text(entry.get("name") or entry.get("playerName") or "?", 48)
        val = entry.get(metric_key)
        if val is None:
            val = entry.get("value", entry.get("score", "?"))
        lines.append(f"`{idx + 1}.` **{name}** — {val}")
        if len(lines) >= 15:
            break
    description = "\n".join(lines) if lines else "No entries yet."
    return {
        "title": f"Leaderboard — {safe_metric}",
        "description": _truncate(description, 4096),
        "color": COLOR_INFO,
    }


def build_rpg_embed(rpg_data: dict) -> dict:
    """Embed for an RPG class-tree summary."""
    r = rpg_data if isinstance(rpg_data, dict) else {}
    nodes = r.get("nodes") if isinstance(r.get("nodes"), dict) else {}
    human_nodes = r.get("humanAllocated") if isinstance(r.get("humanAllocated"), list) else (nodes.get("human") if isinstance(nodes.get("human"), list) else [])
    zombie_nodes = r.get("zombieAllocated") if isinstance(r.get("zombieAllocated"), list) else (nodes.get("zombie") if isinstance(nodes.get("zombie"), list) else [])
    feats_count = r.get("featsUnlockedCount")
    if feats_count is None:
        feats_count = len(r.get("feats")) if isinstance(r.get("feats"), list) else 0
    raw_url = str(r.get("webUrl") or "").strip()
    safe_url = ""
    if raw_url.startswith(("http://", "https://")) and not any(c.isspace() or c in "<>" for c in raw_url):
        safe_url = raw_url

    def _node_text(items) -> str:
        ids = [sanitize_discord_text(i, 32) for i in items[:12]]
        text = ", ".join(ids) if ids else "-"
        if len(items) > 12:
            text += f" (+{len(items) - 12} more)"
        return _truncate(text, 256)

    title_name = sanitize_discord_text(r.get("lastName") or "", 48)
    embed = {
        "title": f"RPG Profile — {title_name}" if title_name else "RPG Profile",
        "color": COLOR_INFO,
        "fields": [
            _field("Level", str(r.get("level", 1)), True),
            _field("Credits", str(r.get("credits", 0)), True),
            _field("Online", "Yes" if r.get("online") else "No", True),
            _field("Human Nodes", f"{len(human_nodes)} allocated: {_node_text(human_nodes)}"),
            _field("Zombie Nodes", f"{len(zombie_nodes)} allocated: {_node_text(zombie_nodes)}"),
            _field("Feats", str(feats_count), True),
        ],
    }
    if safe_url:
        embed["description"] = f"[Open RPG Skill Tree]({safe_url}) *(ephemeral personal link)*"
    return embed


def build_lookup_embed(query: str, matches: list[dict]) -> dict:
    """Embed for a staff dossier lookup."""
    safe_query = sanitize_discord_text(query or "", 64)
    fields = []
    for match in (matches or [])[:5]:
        if not isinstance(match, dict):
            continue
        display_name = sanitize_discord_text(match.get("lastName") or match.get("name") or "?", 64)
        online_txt = "Yes" if match.get("online") else "No"
        if match.get("slot") is not None:
            online_txt += f" (slot {match.get('slot')})"
        lines = [
            f"Profile: `{sanitize_discord_text(match.get('profileId') or '?', 48)}`",
            f"Name: {display_name}",
            f"Online: {online_txt}",
        ]
        auth_ids = match.get("authIds") if isinstance(match.get("authIds"), list) else []
        if auth_ids:
            lines.append("AuthIDs: " + ", ".join(f"`{sanitize_discord_text(a, 48)}`" for a in auth_ids[:4]))
        discord_id = str(match.get("linkedDiscordId") or match.get("discordId") or "").strip()
        if discord_id:
            lines.append(f"Discord: <@{discord_id}>")
        nc = match.get("nextClient") if isinstance(match.get("nextClient"), dict) else {}
        verified = match.get("verified") if "verified" in match else nc.get("verified")
        hwid = str(match.get("hwid") or nc.get("hwid") or "").strip()
        if verified is not None or hwid:
            nc_txt = f"NextClient: verified={bool(verified)}"
            if hwid:
                nc_txt += f" HWID `{sanitize_discord_text(hwid, 64)}`"
            lines.append(nc_txt)
        if match.get("hwidBanned"):
            reason_txt = sanitize_discord_text(match.get("hwidBanReason") or "", 64)
            lines.append(f"HWID banned: Yes ({reason_txt})" if reason_txt else "HWID banned: Yes")
        lines.append(f"Level {match.get('level', '?')} • {match.get('escapes', 0)} escapes")
        fields.append(_field(display_name or sanitize_discord_text(str(match.get("profileId") or "Match"), 64), _truncate("\n".join(lines), 1024)))
    return {
        "title": f"Lookup — {safe_query}",
        "description": f"{len(fields)} match(es)" if fields else "No matches found.",
        "color": COLOR_INFO,
        "fields": fields,
    }


def build_modlog_embed(action: str, actor_id: str, target: str, reason: str, result_text: str) -> dict:
    """Embed for a moderation action log entry."""
    return {
        "title": f"Mod Action — {sanitize_discord_text(action or 'action', 64)}",
        "color": COLOR_CLAIMED,
        "fields": [
            _field("Actor", f"<@{actor_id}>" if actor_id else "-", True),
            _field("Target", _truncate(sanitize_discord_text(target or "-", 200), 1024), True),
            _field("Reason", _truncate(sanitize_discord_text(reason or "-", 200), 1024)),
            _field("Result", _truncate(sanitize_discord_text(result_text or "-", 200), 1024)),
        ],
    }


def build_setup_status_embed(config, state, server_state_result: dict) -> dict:
    """Embed summarising guild bindings and HLDS snapshot health."""
    channels = state.get_channels()
    roles = state.get_roles()

    def _line(value, mention):
        return mention.format(value) if value else "not set"

    category_id = state.get_category_id()
    threshold, cooldown = state.get_pop_alert_config()
    address = state.get_server_address(getattr(config, "server_address", ""))
    res = server_state_result if isinstance(server_state_result, dict) else {}
    online = bool(res.get("online"))
    snapshot_text = "online" if online else ("stale" if res.get("stale") else "offline")
    verified_value = _line(roles.get("verified"), "<@&{}>")
    if not roles.get("verified") and getattr(config, "verified_role_id", ""):
        verified_value += f" (configured: <@&{config.verified_role_id}>)"

    fields = [
        _field("Category", _line(category_id, "<#{}>")),
        _field("Status Channel", _line(channels.get("status"), "<#{}>"), True), _field("Feed Channel", _line(channels.get("feed"), "<#{}>"), True),
        _field("Reports Channel", _line(channels.get("reports"), "<#{}>"), True), _field("Modlog Channel", _line(channels.get("modlog"), "<#{}>"), True),
        _field("Verify Channel", _line(channels.get("verify"), "<#{}>"), True), _field("Staff Role", _line(roles.get("staff"), "<@&{}>"), True),
        _field("Verified Role", verified_value, True), _field("Pop Alert Role", _line(roles.get("pop_alert"), "<@&{}>"), True),
        _field("Server Address", _truncate(sanitize_discord_text(address or "not set", 120), 256)),
        _field("Pop Alert Threshold", f"{threshold} humans (cooldown {cooldown}s)", True), _field("HLDS Snapshot", snapshot_text, True),
    ]
    return {
        "title": "ReZE Discord Bot — Setup Status",
        "color": COLOR_ONLINE if online else COLOR_OFFLINE,
        "fields": fields,
    }

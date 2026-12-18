"""Community-facing handlers: /server, /status-panel, /notify, /stats, /leaderboard, /rpg, status buttons.

Pure stdlib. Handlers that perform slow HLDS RPC or Discord REST calls return
the deferred contract ``(deferred_reply(ephemeral=...), followup_fn)`` where
``followup_fn()`` returns a message payload dict (the ``data`` object used by
``edit_original_response``). Fast handlers return a normal interaction
callback dict.
"""

from config import resolve_server_state_path
from discord_api import DiscordApiError
from formatters import (
    CUSTOM_ID_STATUS_REFRESH,
    CUSTOM_ID_STATUS_TOGGLE_POP,
    autocomplete_reply,
    build_leaderboard_embed,
    build_rpg_embed,
    build_stats_embed,
    build_status_panel_body,
    deferred_reply,
    ephemeral_reply,
)
from state import read_server_state

PERM_ADMINISTRATOR = 0x8
PERM_MANAGE_GUILD = 0x20
CALLBACK_CHANNEL_MESSAGE = 4
MAX_AUTOCOMPLETE_CHOICES = 25


def _status_embed_only(body: dict) -> dict:
    """Clean ad-hoc status payload: embeds only, no panel buttons."""
    return {"type": CALLBACK_CHANNEL_MESSAGE, "data": {
        "embeds": body.get("embeds") or [], "allowed_mentions": {"parse": []}}}


def autocomplete_maps(query: str, config) -> dict:
    """Autocomplete map names from the HLDS snapshot's availableMaps list."""
    srv = read_server_state(resolve_server_state_path(config))
    data = srv.get("data") if isinstance(srv.get("data"), dict) else {}
    maps = data.get("availableMaps")
    if not isinstance(maps, list):
        return autocomplete_reply([])
    names = sorted({str(m).strip() for m in maps if isinstance(m, str) and str(m).strip()})
    q = str(query or "").strip().lower()
    if q:
        prefix = [m for m in names if m.lower().startswith(q)]
        substring = [m for m in names if q in m.lower() and m not in prefix]
        matches = prefix + substring
    else:
        matches = names
    return autocomplete_reply([(m, m) for m in matches[:MAX_AUTOCOMPLETE_CHOICES]])


def handle_server_command(config, state, bridge):
    """``/server`` — ad-hoc status embed; defers to a live RPC only when the snapshot is stale."""
    srv = read_server_state(resolve_server_state_path(config))
    if srv.get("online") or bridge is None:
        return _status_embed_only(build_status_panel_body(srv, state, config))

    def _run():
        res = bridge.get_server_status(timeout_sec=2.0)
        if res.get("ok"):
            live = {"online": True, "stale": False, "data": res.get("state") or {}}
            body = build_status_panel_body(live, state, config)
        else:
            body = build_status_panel_body(srv, state, config)
        return {"embeds": body.get("embeds") or [], "allowed_mentions": {"parse": []}}

    return deferred_reply(ephemeral=False), _run


def _member_perms(interaction: dict) -> int:
    member = interaction.get("member") if isinstance(interaction.get("member"), dict) else {}
    try:
        return int(member.get("permissions") or 0)
    except (TypeError, ValueError):
        return 0


def handle_status_panel_command(interaction, config, state, api):
    """``/status-panel`` — post the persistent live status panel in the current channel."""
    if (_member_perms(interaction) & (PERM_ADMINISTRATOR | PERM_MANAGE_GUILD)) == 0:
        return ephemeral_reply("You need Manage Server permission to post the status panel.")
    channel_id = str(interaction.get("channel_id") or "").strip()
    if not channel_id:
        return ephemeral_reply("Missing channel ID.")

    def _post():
        srv = read_server_state(resolve_server_state_path(config))
        body = build_status_panel_body(srv, state, config)
        resp = api.create_message(channel_id, body)
        state.set_status_panel(channel_id, str(resp.get("id") or ""))
        return {"content": f"Posted live status panel in <#{channel_id}>.", "allowed_mentions": {"parse": []}}

    return deferred_reply(ephemeral=True), _post


def handle_notify_command(discord_id: str, subcmd: str, options: dict, state):
    """``/notify`` — manage map and happy-hour ping subscriptions (state-only, fast)."""
    sub = str(subcmd or "").strip().lower()
    opts = options or {}

    if sub == "map":
        map_name = str(opts.get("map") or "").strip()
        _ok, status = state.add_map_subscription(discord_id, map_name)
        if status == "added":
            return ephemeral_reply(f"Subscribed to map notifications for **{map_name}**.")
        if status == "already_subscribed":
            return ephemeral_reply(f"You are already subscribed to **{map_name}**.")
        if status == "limit_reached":
            return ephemeral_reply(
                "Map notification limit reached (10). Unsubscribe with `/notify unmap` first."
            )
        return ephemeral_reply("Invalid map name.")

    if sub == "unmap":
        map_name = str(opts.get("map") or "").strip()
        if state.remove_map_subscription(discord_id, map_name):
            return ephemeral_reply(f"Removed map notification for **{map_name}**.")
        return ephemeral_reply(f"You were not subscribed to **{map_name}**.")

    if sub == "happyhour":
        subscribed = state.toggle_happy_hour_subscription(discord_id)
        if subscribed:
            return ephemeral_reply("You will now be pinged when Happy Hour starts.")
        return ephemeral_reply("Happy Hour pings disabled.")

    if sub == "list":
        subs = state.get_user_subscriptions(discord_id)
        maps = subs.get("maps") or []
        lines = [
            "Maps: " + (", ".join(f"`{m}`" for m in maps) if maps else "none"),
            "Happy Hour: " + ("on" if subs.get("happy_hour") else "off"),
        ]
        return ephemeral_reply("\n".join(lines))

    if sub == "clear":
        removed = state.clear_user_subscriptions(discord_id)
        if removed:
            return ephemeral_reply(f"Cleared {removed} notification subscription(s).")
        return ephemeral_reply("You had no active subscriptions.")

    return ephemeral_reply(f"Unknown `/notify` subcommand: `{sub or '?'}`.")


def handle_stats_command(caller_id: str, options: dict, bridge):
    """``/stats`` — profile stats lookup via HLDS RPC (deferred, public)."""
    target_id = str((options or {}).get("user") or caller_id).strip()

    def _run():
        res = bridge.get_profile_stats(discord_id=target_id)
        if res.get("ok"):
            return {"embeds": [build_stats_embed(res.get("profile") or {})], "allowed_mentions": {"parse": []}}
        reason = str(res.get("reason") or "unknown")
        return {"content": f"Could not load stats (`{reason}`). The server may be offline.",
                "allowed_mentions": {"parse": []}}

    return deferred_reply(ephemeral=False), _run


def handle_leaderboard_command(options: dict, bridge):
    """``/leaderboard`` — top-10 leaderboard via HLDS RPC (deferred, public)."""
    metric = str((options or {}).get("metric") or "level").strip().lower()

    def _run():
        res = bridge.get_leaderboard(metric=metric, limit=10)
        if res.get("ok"):
            return {"embeds": [build_leaderboard_embed(res.get("metric") or metric, res.get("entries") or [])],
                    "allowed_mentions": {"parse": []}}
        reason = str(res.get("reason") or "unknown")
        return {"content": f"Could not load leaderboard (`{reason}`). The server may be offline.",
                "allowed_mentions": {"parse": []}}

    return deferred_reply(ephemeral=False), _run


def handle_rpg_command(caller_id: str, bridge):
    """``/rpg`` — personal RPG class-tree summary via HLDS RPC (deferred, ephemeral)."""

    def _run():
        res = bridge.get_rpg_info(caller_id)
        if res.get("ok"):
            return {"embeds": [build_rpg_embed(res)], "allowed_mentions": {"parse": []}}
        reason = str(res.get("reason") or "unknown")
        return {"content": f"Could not load your RPG profile (`{reason}`). Link your account first; the server may also be offline.",
                "allowed_mentions": {"parse": []}}

    return deferred_reply(ephemeral=True), _run


def handle_status_button(custom_id: str, interaction: dict, discord_id: str, config, state, api):
    """Status panel buttons: refresh the panel, or toggle the pop-alert role."""
    if custom_id == CUSTOM_ID_STATUS_REFRESH:
        def _run():
            srv = read_server_state(resolve_server_state_path(config))
            ch_id, msg_id = state.get_status_panel()
            if not ch_id or not msg_id:
                ch_id = str(interaction.get("channel_id") or "").strip()
                msg = interaction.get("message") if isinstance(interaction.get("message"), dict) else {}
                msg_id = str(msg.get("id") or "").strip()
            if not ch_id or not msg_id:
                return {"content": "No status panel is bound yet. Run `/setup auto` or `/status-panel` first.",
                        "allowed_mentions": {"parse": []}}
            try:
                api.edit_message(ch_id, msg_id, build_status_panel_body(srv, state, config))
            except DiscordApiError as exc:
                return {"content": f"Could not refresh the status panel: {exc}", "allowed_mentions": {"parse": []}}
            return {"content": "Status panel refreshed.", "allowed_mentions": {"parse": []}}

        return deferred_reply(ephemeral=True), _run

    if custom_id == CUSTOM_ID_STATUS_TOGGLE_POP:
        pop_role = state.get_role("pop_alert") or getattr(config, "pop_alert_role_id", "")
        if not pop_role:
            return ephemeral_reply("No population alert role is configured on this server.")
        member = interaction.get("member") if isinstance(interaction.get("member"), dict) else {}
        member_roles = {str(r) for r in (member.get("roles") or [])}

        def _run():
            try:
                if pop_role in member_roles:
                    api.remove_member_role(config.guild_id, discord_id, pop_role)
                    return {"content": f"Removed population alert role <@&{pop_role}>.",
                            "allowed_mentions": {"parse": []}}
                api.add_member_role(config.guild_id, discord_id, pop_role)
                return {"content": f"Added population alert role <@&{pop_role}>. You will be pinged when the server pops.",
                        "allowed_mentions": {"parse": []}}
            except DiscordApiError as exc:
                return {"content": f"Could not update the pop alert role: {exc}", "allowed_mentions": {"parse": []}}

        return deferred_reply(ephemeral=True), _run

    return ephemeral_reply("Unsupported button interaction.")

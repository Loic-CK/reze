"""Discord slash commands, panels, buttons/modals, and member event handlers."""

from __future__ import annotations

import logging
import threading
import time

from bridge import DiscordLinkBridge
from config import BotConfig, SNOWFLAKE_RE, redact_bot_token, resolve_state_path, role_flag_dict
from discord_api import DiscordApiError, DiscordRestClient
from formatters import (
    CALLBACK_CHANNEL_MESSAGE, CALLBACK_MODAL, CUSTOM_ID_MODAL_SUBMIT, CUSTOM_ID_OPEN_MODAL,
    CUSTOM_ID_STATUS_REFRESH, CUSTOM_ID_STATUS_TOGGLE_POP, EPHEMERAL_FLAG, PREFIX_RPT_CLAIM,
    PREFIX_RPT_DISMISS, PREFIX_RPT_HWIDBAN, PREFIX_RPT_KICK, PREFIX_RPT_MODAL_HWIDBAN,
    PREFIX_RPT_MODAL_KICK, autocomplete_reply, ephemeral_reply, sanitize_discord_text,
    verify_panel_message_body,
)
from handlers_community import (
    autocomplete_maps, handle_leaderboard_command, handle_notify_command, handle_rpg_command,
    handle_server_command, handle_stats_command, handle_status_button, handle_status_panel_command,
)
from handlers_staff import (
    autocomplete_online_players, handle_mod_command, handle_report_button, handle_report_modal_submit,
)
from setup_cmd import handle_setup_command
from state import BotState

INTERACTION_PING = 1
INTERACTION_APPLICATION_COMMAND = 2
INTERACTION_MESSAGE_COMPONENT = 3
INTERACTION_APPLICATION_COMMAND_AUTOCOMPLETE = 4
INTERACTION_MODAL_SUBMIT = 5

PERM_ADMINISTRATOR = 0x8
PERM_MANAGE_GUILD = 0x20


def _opt(type_, name, desc, **kw):
    d = {"type": type_, "name": name, "description": desc}
    d.update(kw)
    return d


def _sub(name, desc, options=None):
    return {"type": 1, "name": name, "description": desc, "options": options or []}


def _cmd(name, desc, options=None, perms=None):
    d = {"type": 1, "name": name, "description": desc}
    if options:
        d["options"] = options
    if perms:
        d["default_member_permissions"] = perms
    return d


_LEADERBOARD_CHOICES = [
    {"name": "Level", "value": "level"}, {"name": "Escapes", "value": "escapes"},
    {"name": "Damage", "value": "damage"}, {"name": "Bosses", "value": "bosses"},
    {"name": "Infects", "value": "infects"}, {"name": "XP", "value": "xp"},
]

GUILD_COMMANDS = [
    _cmd("link", "Link your CS 1.6 account with your in-game /linkdiscord code",
         [_opt(3, "code", "Verification code from /linkdiscord in CS 1.6", required=True, min_length=6, max_length=32)]),
    _cmd("unlink", "Unlink your Discord account from your CS 1.6 profile"),
    _cmd("linkstatus", "Check your CS 1.6 Discord link and Free-VIP status"),
    _cmd("verify-panel", "Post a persistent Link CS 1.6 Account button in this channel", perms="32"),
    _cmd("setup", "Configure channels, roles, and panels", perms="8", options=[
        _sub("auto", "Auto-create the category, channels, and panels", [
            _opt(3, "category_name", "Category name for bot channels"), _opt(8, "staff_role", "Staff role"),
            _opt(8, "verified_role", "Verified role"), _opt(8, "pop_alert_role", "Pop alert role"),
            _opt(3, "server_address", "Server connect address"),
            _opt(4, "pop_threshold", "Humans needed to trigger a pop alert", min_value=1, max_value=32)]),
        _sub("channels", "Bind existing channels and roles", [
            _opt(7, "status_channel", "Status panel channel", channel_types=[0, 5]),
            _opt(7, "feed_channel", "Feed channel"), _opt(7, "reports_channel", "Reports channel"),
            _opt(7, "modlog_channel", "Modlog channel"), _opt(7, "verify_channel", "Verify channel"),
            _opt(8, "staff_role", "Staff role"), _opt(8, "verified_role", "Verified role"),
            _opt(8, "pop_alert_role", "Pop alert role"), _opt(3, "server_address", "Server address"),
            _opt(4, "pop_threshold", "Pop alert threshold", min_value=1, max_value=32),
            _opt(5, "post_panels", "Repost status/verify panels")]),
        _sub("status", "Show current setup bindings"),
        _sub("reset", "Reset channel/role/panel bindings"),
    ]),
    _cmd("status-panel", "Post the persistent live status panel in this channel", perms="32"),
    _cmd("server", "Show current server status"),
    _cmd("notify", "Manage map / happy-hour notifications", options=[
        _sub("map", "Subscribe to map-start notifications", [_opt(3, "map", "Map name", required=True, autocomplete=True)]),
        _sub("unmap", "Unsubscribe from map notifications", [_opt(3, "map", "Map name", required=True, autocomplete=True)]),
        _sub("happyhour", "Toggle Happy Hour pings"),
        _sub("list", "List your notification subscriptions"),
        _sub("clear", "Clear all your notification subscriptions"),
    ]),
    _cmd("stats", "Show CS 1.6 profile stats", [_opt(6, "user", "User to look up (defaults to you)")]),
    _cmd("leaderboard", "Show a leaderboard", [_opt(3, "metric", "Leaderboard metric", choices=_LEADERBOARD_CHOICES)]),
    _cmd("rpg", "Show your RPG class tree summary"),
    _cmd("mod", "Staff moderation commands", perms="32", options=[
        _sub("kick", "Kick a player", [_opt(3, "target", "Player name or #slot", required=True, autocomplete=True), _opt(3, "reason", "Reason")]),
        _sub("ban-hwid", "HWID-ban a player", [_opt(3, "target", "Player/#slot or 64-hex HWID", required=True, autocomplete=True), _opt(3, "reason", "Reason")]),
        _sub("unban-hwid", "Unban a HWID", [_opt(3, "hwid", "64-hex HWID", required=True)]),
        _sub("map", "Change the current map", [_opt(3, "map", "Map name", required=True, autocomplete=True)]),
        _sub("announce", "Announce a message server-wide", [_opt(3, "message", "Message", required=True)]),
        _sub("lookup", "Look up a player dossier", [_opt(3, "query", "Name / authid / HWID", required=True, autocomplete=True)]),
    ]),
]

_REASON_MESSAGES = {
    "invalid_code": "That verification code does not look valid. Type `/linkdiscord` in-game to generate a new code and try again.",
    "invalid_or_expired_code": "That verification code is invalid or expired. Type `/linkdiscord` in-game for a fresh code.",
    "discord_already_linked": "This Discord account is already linked to another CS 1.6 profile. Use `/unlink` first if you want to switch accounts.",
    "link_disabled": "Discord account linking is currently disabled on the CS 1.6 server.",
    "server_offline": "The CS 1.6 server did not respond in time (it may be offline or changing map). Please wait a few seconds and try again.",
    "queue_full": "The server link queue is busy right now. Please wait a few seconds and try again.",
    "profile_not_found": "Your CS 1.6 profile could not be loaded on the server.",
}


def _verify_panel_reply() -> dict:
    return {"type": CALLBACK_CHANNEL_MESSAGE, "data": verify_panel_message_body()}


def _open_link_modal_reply() -> dict:
    return {"type": CALLBACK_MODAL, "data": {
        "custom_id": CUSTOM_ID_MODAL_SUBMIT, "title": "Link CS 1.6 Account",
        "components": [{"type": 1, "components": [{
            "type": 4, "custom_id": "code", "style": 1, "label": "In-Game /linkdiscord Code",
            "placeholder": "e.g. A1B2C3D4", "required": True, "min_length": 6, "max_length": 32,
        }]}],
    }}


def _extract_user_id(interaction: dict) -> str:
    member = interaction.get("member")
    if isinstance(member, dict) and isinstance(member.get("user"), dict):
        uid = str(member["user"].get("id") or "").strip()
        if SNOWFLAKE_RE.match(uid):
            return uid
    user = interaction.get("user")
    if isinstance(user, dict):
        uid = str(user.get("id") or "").strip()
        if SNOWFLAKE_RE.match(uid):
            return uid
    return ""


def _extract_command_option(data: dict, name: str) -> str:
    for opt in data.get("options") or []:
        if isinstance(opt, dict) and opt.get("name") == name:
            return str(opt.get("value") or "").strip()
    return ""


def _extract_modal_field(data: dict, custom_id: str) -> str:
    for row in data.get("components") or []:
        if not isinstance(row, dict):
            continue
        for comp in row.get("components") or []:
            if isinstance(comp, dict) and comp.get("custom_id") == custom_id:
                return str(comp.get("value") or "").strip()
    return ""


def _extract_subcommand(data: dict) -> tuple[str, dict]:
    options = data.get("options") or []
    for opt in options:
        if isinstance(opt, dict) and opt.get("type") == 1:
            subs = opt.get("options") or []
            return str(opt.get("name") or ""), {o["name"]: o.get("value") for o in subs if isinstance(o, dict) and "name" in o}
    return "", {o["name"]: o.get("value") for o in options if isinstance(o, dict) and "name" in o}


def _extract_focused_option(data: dict) -> tuple[str, str, str]:
    for opt in data.get("options") or []:
        if not isinstance(opt, dict):
            continue
        if opt.get("type") == 1:
            for sub in opt.get("options") or []:
                if isinstance(sub, dict) and sub.get("focused") is True:
                    return str(opt.get("name") or ""), str(sub.get("name") or ""), str(sub.get("value") or "")
        if opt.get("focused") is True:
            return "", str(opt.get("name") or ""), str(opt.get("value") or "")
    return "", "", ""


class InteractionRouter:
    """Routes Discord interactions and guild member events to HLDS."""

    def __init__(
        self,
        config: BotConfig,
        bridge: DiscordLinkBridge,
        api: DiscordRestClient,
        logger=None,
        rate_limit_max_calls: int = 5,
        rate_limit_window_sec: float = 30.0,
        state: BotState | None = None,
        application_id: str = "",
        bot_user_id: str = "",
    ):
        self.config = config
        self.bridge = bridge
        self.api = api
        self.logger = logger or logging.getLogger("reze-discord-bot")
        self.rate_limit_max_calls = max(1, int(rate_limit_max_calls))
        self.rate_limit_window_sec = max(0.5, float(rate_limit_window_sec))
        self._rate_lock = threading.Lock()
        self._rate_hits: dict[str, list[float]] = {}
        self.state = state or BotState(resolve_state_path(config), guild_id=config.guild_id)
        self.application_id = application_id
        self.bot_user_id = bot_user_id

    def _warn(self, iid: str, exc: Exception) -> None:
        self.logger.warning("Interaction %s failed: %s", iid, redact_bot_token(str(exc), self.config.bot_token))

    def _allow_user_request(self, discord_id: str) -> bool:
        now = time.monotonic()
        cutoff = now - self.rate_limit_window_sec
        with self._rate_lock:
            if len(self._rate_hits) > 1024:
                stale = [uid for uid, ts in self._rate_hits.items() if not ts or ts[-1] <= cutoff]
                for uid in stale:
                    del self._rate_hits[uid]
            hits = [t for t in self._rate_hits.get(discord_id, []) if t > cutoff]
            if len(hits) >= self.rate_limit_max_calls:
                self._rate_hits[discord_id] = hits
                return False
            hits.append(now)
            self._rate_hits[discord_id] = hits
            return True

    def _effective_verified_role(self) -> str:
        return self.config.verified_role_id or self.state.get_role("verified")

    def _confirm_and_format(self, raw_code: str, discord_id: str) -> dict:
        code = str(raw_code or "").strip().upper()
        if not code:
            return ephemeral_reply(_REASON_MESSAGES["invalid_code"])
        res = self.bridge.confirm_link(code, discord_id)
        if res.get("ok"):
            player_name = sanitize_discord_text(res.get("playerName") or res.get("profileId") or "Player")
            vip_flags = sanitize_discord_text(res.get("freeVipFlags") or "-", max_len=32)
            role_id = self._effective_verified_role()
            role_note = ""
            if role_id:
                try:
                    self.api.add_member_role(self.config.guild_id, discord_id, role_id)
                except DiscordApiError as exc:
                    self.logger.warning("Failed to assign verified role %s to %s: %s", role_id, discord_id, redact_bot_token(str(exc), self.config.bot_token))
                    role_note = " (verified role sync failed; contact staff if needed)"
            return ephemeral_reply(
                f"Linked to CS 1.6 profile **{player_name}**! Free-VIP (`{vip_flags}`) is now active.{role_note}"
            )
        reason = str(res.get("reason") or "unknown")
        return ephemeral_reply(_REASON_MESSAGES.get(reason, f"Could not link account (`{reason}`)."))

    def _unlink_and_format(self, discord_id: str) -> dict:
        res = self.bridge.unlink_discord(discord_id, wait_response=True)
        if res.get("ok"):
            role_id = self._effective_verified_role()
            if role_id:
                try:
                    self.api.remove_member_role(self.config.guild_id, discord_id, role_id)
                except DiscordApiError as exc:
                    self.logger.warning("Failed to remove verified role %s from %s: %s", role_id, discord_id, redact_bot_token(str(exc), self.config.bot_token))
            return ephemeral_reply("Your Discord account has been unlinked and linked Free-VIP was removed.")
        reason = str(res.get("reason") or "unknown")
        if reason in ("profile_not_found", "not_linked"):
            return ephemeral_reply("Your Discord account is not currently linked to any CS 1.6 profile.")
        if reason in _REASON_MESSAGES:
            return ephemeral_reply(_REASON_MESSAGES[reason])
        return ephemeral_reply(f"Could not unlink account (`{reason}`).")

    def _status_and_format(self, discord_id: str) -> dict:
        res = self.bridge.get_status(discord_id)
        if not res.get("ok"):
            reason = str(res.get("reason") or "unknown")
            return ephemeral_reply(_REASON_MESSAGES.get(reason, f"Status lookup failed (`{reason}`)."))
        if not res.get("linked"):
            return ephemeral_reply("Not linked yet. Join the CS 1.6 server, type `/linkdiscord`, then run `/link <code>`.")
        player_name = sanitize_discord_text(res.get("playerName") or res.get("profileId") or "Player")
        profile_id = sanitize_discord_text(res.get("profileId") or "")
        flags = sanitize_discord_text(res.get("freeVipFlags") or "-", max_len=32)
        return ephemeral_reply(f"Linked to **{player_name}** (`{profile_id}`) — Active Free-VIP flags: `{flags}`.")

    def handle_interaction(self, interaction: dict) -> dict | None:
        if not isinstance(interaction, dict):
            return None
        if interaction.get("type") == INTERACTION_PING:
            return {"type": 1}
        guild_id = str(interaction.get("guild_id") or "").strip()
        if guild_id != self.config.guild_id:
            return ephemeral_reply("This bot only accepts links inside its configured Discord server.")
        discord_id = _extract_user_id(interaction)
        if not discord_id:
            return ephemeral_reply("Could not identify your Discord user ID.")
        itype = interaction.get("type")
        data = interaction.get("data") if isinstance(interaction.get("data"), dict) else {}

        if itype == INTERACTION_APPLICATION_COMMAND_AUTOCOMPLETE:
            sub, opt_name, query = _extract_focused_option(data)
            name = str(data.get("name") or "").strip().lower()
            if opt_name == "map" and name in ("notify", "mod"):
                return autocomplete_maps(query, self.config)
            if name == "mod" and sub in ("kick", "ban-hwid", "lookup") and opt_name in ("target", "query"):
                return autocomplete_online_players(query, self.config)
            return autocomplete_reply([])

        if itype == INTERACTION_APPLICATION_COMMAND:
            name = str(data.get("name") or "").strip().lower()
            if name in ("link", "unlink", "linkstatus", "stats", "leaderboard", "rpg", "notify") \
                    and not self._allow_user_request(discord_id):
                return ephemeral_reply("Too many requests. Please wait a few seconds and try again.")
            if name == "link":
                return self._confirm_and_format(_extract_command_option(data, "code"), discord_id)
            if name == "unlink":
                return self._unlink_and_format(discord_id)
            if name == "linkstatus":
                return self._status_and_format(discord_id)
            if name == "verify-panel":
                member = interaction.get("member") if isinstance(interaction.get("member"), dict) else {}
                perms_raw = member.get("permissions")
                if perms_raw is not None:
                    try:
                        perms_val = int(perms_raw)
                    except (ValueError, TypeError):
                        perms_val = 0
                    if (perms_val & (PERM_MANAGE_GUILD | PERM_ADMINISTRATOR)) == 0:
                        return ephemeral_reply("You need Manage Server permission to post the verify panel.")
                return _verify_panel_reply()
            if name == "setup":
                sub, opts = _extract_subcommand(data)
                return handle_setup_command(interaction, sub, opts, self.config, self.state, self.api, self.bot_user_id, self.logger)
            if name == "status-panel":
                return handle_status_panel_command(interaction, self.config, self.state, self.api)
            if name == "server":
                return handle_server_command(self.config, self.state, self.bridge)
            if name == "notify":
                sub, opts = _extract_subcommand(data)
                return handle_notify_command(discord_id, sub, opts, self.state)
            if name == "stats":
                _, opts = _extract_subcommand(data)
                return handle_stats_command(discord_id, opts, self.bridge)
            if name == "leaderboard":
                _, opts = _extract_subcommand(data)
                return handle_leaderboard_command(opts, self.bridge)
            if name == "rpg":
                return handle_rpg_command(discord_id, self.bridge)
            if name == "mod":
                sub, opts = _extract_subcommand(data)
                return handle_mod_command(interaction, sub, opts, discord_id, self.config, self.state, self.bridge, self.api, self.logger)
            return ephemeral_reply(f"Unknown command: `{name}`.")

        if itype == INTERACTION_MESSAGE_COMPONENT:
            custom_id = str(data.get("custom_id") or "")
            if custom_id == CUSTOM_ID_OPEN_MODAL:
                return _open_link_modal_reply()
            if custom_id in (CUSTOM_ID_STATUS_REFRESH, CUSTOM_ID_STATUS_TOGGLE_POP):
                return handle_status_button(custom_id, interaction, discord_id, self.config, self.state, self.api)
            if custom_id.startswith("reze:rpt:"):
                return handle_report_button(custom_id, interaction, discord_id, self.config, self.state, self.api, self.logger)
            return ephemeral_reply("Unsupported button interaction.")

        if itype == INTERACTION_MODAL_SUBMIT:
            custom_id = str(data.get("custom_id") or "")
            if custom_id == CUSTOM_ID_MODAL_SUBMIT:
                if not self._allow_user_request(discord_id):
                    return ephemeral_reply("Too many requests. Please wait a few seconds and try again.")
                return self._confirm_and_format(_extract_modal_field(data, "code"), discord_id)
            if custom_id.startswith("reze:rptmodal:"):
                return handle_report_modal_submit(custom_id, _extract_modal_field(data, "reason"), interaction, discord_id, self.config, self.state, self.bridge, self.api, self.logger)
            return ephemeral_reply("Unsupported modal submission.")
        return None

    def dispatch_and_respond(self, interaction: dict) -> None:
        res = self.handle_interaction(interaction)
        if res is None:
            return
        iid = str(interaction.get("id") or "").strip()
        itoken = str(interaction.get("token") or "").strip()
        if not iid or not itoken:
            return
        if isinstance(res, tuple) and len(res) == 2 and callable(res[1]):
            deferred_payload, followup_fn = res
            try:
                self.api.respond_interaction(iid, itoken, deferred_payload)
            except DiscordApiError as exc:
                self._warn(iid, exc)
                return
            try:
                final_payload = followup_fn()
            except Exception as exc:
                self._warn(iid, exc)
                final_payload = {"content": "An internal error occurred while processing this request.", "allowed_mentions": {"parse": []}}
            app_id = self.application_id or str(interaction.get("application_id") or "").strip()
            if app_id:
                try:
                    self.api.edit_original_response(app_id, itoken, final_payload)
                except DiscordApiError as exc:
                    self._warn(iid, exc)
            return
        try:
            self.api.respond_interaction(iid, itoken, res)
        except DiscordApiError as exc:
            self._warn(iid, exc)

    def handle_member_remove(self, event_data: dict) -> None:
        if not self.config.auto_unlink_on_leave or not isinstance(event_data, dict):
            return
        if str(event_data.get("guild_id") or "").strip() != self.config.guild_id:
            return
        user = event_data.get("user")
        if not isinstance(user, dict):
            return
        uid = str(user.get("id") or "").strip()
        if not SNOWFLAKE_RE.match(uid):
            return
        try:
            self.bridge.unlink_discord(uid, wait_response=False)
            self.logger.info("Queued auto-unlink for departed Discord user %s", uid)
        except OSError as exc:
            self.logger.warning("Failed to queue auto-unlink for %s: %s", uid, exc)

    def handle_member_update(self, event_data: dict) -> None:
        if not isinstance(event_data, dict):
            return
        if str(event_data.get("guild_id") or "").strip() != self.config.guild_id:
            return
        user = event_data.get("user")
        if not isinstance(user, dict):
            return
        uid = str(user.get("id") or "").strip()
        if not SNOWFLAKE_RE.match(uid):
            return
        role_map = role_flag_dict(self.config)
        if not role_map:
            return
        roles = event_data.get("roles") or []
        flags = "".join(dict.fromkeys(ch for rid in roles for ch in (role_map.get(str(rid)) or "")))
        try:
            self.bridge.sync_role_flags(uid, flags, wait_response=False)
        except OSError as exc:
            self.logger.warning("Failed to queue role-flag sync for %s: %s", uid, exc)

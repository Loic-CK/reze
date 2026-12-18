"""``/setup`` command: guild binding bootstrap, status, reset, and channel management.

Pure stdlib. Slow Discord REST follow-ups use the deferred contract
``(deferred_reply(ephemeral=...), followup_fn)`` where ``followup_fn()`` returns
a message payload dict for ``edit_original_response``.
"""

from config import SNOWFLAKE_RE, resolve_server_state_path
from discord_api import DiscordApiError
from formatters import (
    COLOR_INFO,
    COLOR_ONLINE,
    build_setup_status_embed,
    build_status_panel_body,
    deferred_reply,
    embed_reply,
    ephemeral_reply,
    verify_panel_message_body,
)
from state import read_server_state

PERM_ADMINISTRATOR = 0x8
VIEW_CHANNEL = 0x400
SEND_MESSAGES = 0x800
EMBED_LINKS = 0x4000
READ_MESSAGE_HISTORY = 0x10000

BOT_CHANNEL_ALLOW = str(VIEW_CHANNEL | SEND_MESSAGES | EMBED_LINKS | READ_MESSAGE_HISTORY)
PUBLIC_READONLY_ALLOW = str(VIEW_CHANNEL | READ_MESSAGE_HISTORY)
PUBLIC_READONLY_DENY = str(SEND_MESSAGES)
PRIVATE_DENY_ALL = str(VIEW_CHANNEL)

DEFAULT_CATEGORY_NAME = "ReZE Zombie Escape"
MAX_CATEGORY_NAME_LEN = 64
MAX_SERVER_ADDRESS_LEN = 128

CHANNEL_SPECS = (
    ("status", "server-status", "public"),
    ("feed", "server-feed", "public"),
    ("verify", "verify", "public"),
    ("reports", "staff-reports", "private"),
    ("modlog", "mod-log", "private"),
)
ROLE_SPECS = (
    ("staff", "ReZE Staff", 0xE74C3C),
    ("verified", "ReZE Verified", 0x3498DB),
    ("pop_alert", "ZE Pop Alerts", 0x2ECC71),
)
_CONFIG_ROLE_ATTRS = {
    "staff": "staff_role_id",
    "verified": "verified_role_id",
    "pop_alert": "pop_alert_role_id",
}
_CHANNEL_OPTION_NAMES = {
    "status": "status_channel",
    "feed": "feed_channel",
    "reports": "reports_channel",
    "modlog": "modlog_channel",
    "verify": "verify_channel",
}
_ROLE_OPTION_NAMES = (
    ("staff_role", "staff"),
    ("verified_role", "verified"),
    ("pop_alert_role", "pop_alert"),
)


def has_administrator_perm(interaction: dict) -> bool:
    """True only for Administrator (0x8); Manage Guild (0x20) alone must NOT pass."""
    member = interaction.get("member") if isinstance(interaction.get("member"), dict) else {}
    try:
        perms = int(member.get("permissions") or 0)
    except (TypeError, ValueError):
        return False
    return (perms & PERM_ADMINISTRATOR) != 0


def _opt(options: dict, name: str) -> str:
    return str((options or {}).get(name) or "").strip()


def _error_payload(message: str) -> dict:
    return {"content": message, "allowed_mentions": {"parse": []}}


def _save_common_options(options: dict, state) -> str:
    """Persist roles/address/threshold from options; return an error message or ''."""
    role_updates = {}
    for opt_name, role_key in _ROLE_OPTION_NAMES:
        value = _opt(options, opt_name)
        if value:
            if not SNOWFLAKE_RE.match(value):
                return f"Invalid snowflake for `{opt_name}`: `{value}`."
            role_updates[role_key] = value
    if role_updates:
        state.set_roles(role_updates)
    address = _opt(options, "server_address")
    if address:
        if len(address) > MAX_SERVER_ADDRESS_LEN:
            return "Server address is too long (max 128 chars)."
        state.set_server_address(address)
    raw = (options or {}).get("pop_threshold")
    if raw is not None and str(raw).strip() != "":
        try:
            threshold = int(raw)
        except (TypeError, ValueError):
            threshold = 0
        if threshold < 1:
            return "Invalid `pop_threshold` (expected an integer >= 1)."
        state.set_pop_alert_config(threshold=threshold)
    return ""


def _public_overwrites(guild_id: str, bot_user_id: str) -> list[dict]:
    overwrites = [{"id": str(guild_id), "type": 0, "allow": PUBLIC_READONLY_ALLOW, "deny": PUBLIC_READONLY_DENY}]
    if bot_user_id:
        overwrites.append({"id": str(bot_user_id), "type": 1, "allow": BOT_CHANNEL_ALLOW, "deny": "0"})
    return overwrites


def _private_overwrites(guild_id: str, bot_user_id: str, staff_role_id: str) -> list[dict]:
    overwrites = [{"id": str(guild_id), "type": 0, "allow": "0", "deny": PRIVATE_DENY_ALL}]
    if bot_user_id:
        overwrites.append({"id": str(bot_user_id), "type": 1, "allow": BOT_CHANNEL_ALLOW, "deny": "0"})
    if staff_role_id:
        overwrites.append({"id": str(staff_role_id), "type": 0, "allow": BOT_CHANNEL_ALLOW, "deny": "0"})
    return overwrites


def _ch_type(ch: dict) -> int:
    try:
        return int(ch.get("type") or 0)
    except (TypeError, ValueError):
        return -1


def _find_category(existing: list[dict], category_name: str, saved_id: str) -> str:
    if saved_id:
        for ch in existing:
            if isinstance(ch, dict) and str(ch.get("id") or "") == saved_id and _ch_type(ch) == 4:
                return saved_id
    lowered = category_name.strip().lower()
    for ch in existing:
        if isinstance(ch, dict) and _ch_type(ch) == 4 and str(ch.get("name") or "").strip().lower() == lowered:
            return str(ch.get("id") or "")
    return ""


def _find_existing_text_channel(existing: list[dict], name: str, category_id: str) -> str:
    fallback = ""
    lowered = name.strip().lower()
    for ch in existing:
        if not isinstance(ch, dict) or _ch_type(ch) != 0:
            continue
        if str(ch.get("name") or "").strip().lower() != lowered:
            continue
        ch_id = str(ch.get("id") or "")
        if category_id and str(ch.get("parent_id") or "") == category_id:
            return ch_id
        if not fallback:
            fallback = ch_id
    return fallback


def _ensure_guild_roles(guild_id: str, config, state, api, warnings: list[str], logger=None):
    """Idempotently bind or create ReZE Staff, Verified, and Pop Alerts roles."""
    created_roles: list[tuple[str, str]] = []
    reused_roles: list[tuple[str, str]] = []
    bound: dict[str, str] = {}
    try:
        existing_roles = api.get_guild_roles(guild_id)
    except DiscordApiError as exc:
        warnings.append(f"roles: {exc}")
        for role_key, _name, _color in ROLE_SPECS:
            fallback = state.get_role(role_key) or getattr(config, _CONFIG_ROLE_ATTRS[role_key], "")
            if fallback:
                bound[role_key] = fallback
        return bound, created_roles, reused_roles

    by_id = {str(r.get("id") or ""): r for r in existing_roles if isinstance(r, dict)}
    by_name = {
        str(r.get("name") or "").strip().lower(): str(r.get("id") or "")
        for r in existing_roles
        if isinstance(r, dict) and str(r.get("name") or "").strip()
    }
    for role_key, default_name, color in ROLE_SPECS:
        saved_id = state.get_role(role_key) or getattr(config, _CONFIG_ROLE_ATTRS[role_key], "")
        if saved_id and saved_id in by_id:
            bound[role_key] = saved_id
            reused_roles.append((default_name, saved_id))
            continue
        matched_id = by_name.get(default_name.lower(), "")
        if matched_id:
            bound[role_key] = matched_id
            reused_roles.append((default_name, matched_id))
            continue
        try:
            created_role = api.create_guild_role(
                guild_id, {"name": default_name, "color": color, "mentionable": False}
            )
            rid = str(created_role.get("id") or "")
        except DiscordApiError as exc:
            warnings.append(f"role {default_name}: {exc}")
            if logger:
                logger.warning("setup auto: role create failed for %s: %s", default_name, exc)
            continue
        if not rid:
            warnings.append(f"role {default_name}: API returned no role id")
            continue
        bound[role_key] = rid
        created_roles.append((default_name, rid))
    if bound:
        state.set_roles(bound)
    return bound, created_roles, reused_roles


def _sync_private_staff_perm(api, ch_id: str, staff_role_id: str, warnings: list[str], label: str) -> None:
    if not ch_id or not staff_role_id or not hasattr(api, "put_channel_permission"):
        return
    try:
        api.put_channel_permission(ch_id, staff_role_id, {"type": 0, "allow": BOT_CHANNEL_ALLOW, "deny": "0"})
    except DiscordApiError as exc:
        warnings.append(f"{label} permissions: {exc}")


def _summary_embed(category_id, created, reused, created_roles, reused_roles, warnings, panel_notes) -> dict:
    lines = [f"Category: <#{category_id}>"] if category_id else []
    lines += [f"Created <#{ch_id}> (`{name}`)" for name, ch_id in created]
    lines += [f"Reused <#{ch_id}> (`{name}`)" for name, ch_id in reused]
    role_lines = [f"Created <@&{rid}> (`{name}`)" for name, rid in created_roles]
    role_lines += [f"Reused <@&{rid}> (`{name}`)" for name, rid in reused_roles]
    fields = []
    if lines:
        fields.append({"name": "Channels", "value": "\n".join(lines)[:1024]})
    if role_lines:
        fields.append({"name": "Roles", "value": "\n".join(role_lines)[:1024]})
    if panel_notes:
        fields.append({"name": "Panels", "value": "\n".join(panel_notes)[:1024]})
    if warnings:
        fields.append({"name": "Warnings", "value": "\n".join(warnings)[:1024]})
    return {
        "title": "ReZE Setup Complete",
        "color": COLOR_ONLINE if not warnings else COLOR_INFO,
        "description": "Guild bindings are ready. Use `/setup status` to review at any time.",
        "fields": fields,
    }


def _run_auto(options: dict, config, state, api, bot_user_id: str, logger=None) -> dict:
    guild_id = str(config.guild_id)
    category_name = (_opt(options, "category_name") or DEFAULT_CATEGORY_NAME)[:MAX_CATEGORY_NAME_LEN]

    err = _save_common_options(options, state)
    if err:
        return _error_payload(err)

    try:
        existing = api.get_guild_channels(guild_id)
    except DiscordApiError as exc:
        return _error_payload(f"Could not list guild channels: {exc}")
    existing_by_id = {str(ch.get("id") or ""): ch for ch in existing if isinstance(ch, dict)}

    category_id = _find_category(existing, category_name, state.get_category_id())
    if not category_id:
        try:
            created_cat = api.create_guild_channel(guild_id, {"name": category_name, "type": 4})
            category_id = str(created_cat.get("id") or "")
        except DiscordApiError as exc:
            if exc.status == 403:
                return _error_payload(
                    "I don't have permission to create a category (403 Forbidden). "
                    "Grant the bot **Manage Channels** and try again."
                )
            return _error_payload(f"Failed to create category `{category_name}`: {exc}")
        if not category_id:
            return _error_payload(f"Failed to create category `{category_name}`: API returned no channel id.")
    if category_id != state.get_category_id():
        state.set_category_id(category_id)

    warnings: list[str] = []
    bound_roles, created_roles, reused_roles = _ensure_guild_roles(guild_id, config, state, api, warnings, logger)
    staff_role_id = bound_roles.get("staff") or state.get_role("staff") or getattr(config, "staff_role_id", "")
    prev_channels = state.get_channels()
    bound: dict[str, str] = {}
    created: list[tuple[str, str]] = []
    reused: list[tuple[str, str]] = []

    for key, default_name, vis in CHANNEL_SPECS:
        if vis == "public":
            overwrites = _public_overwrites(guild_id, bot_user_id)
        else:
            overwrites = _private_overwrites(guild_id, bot_user_id, staff_role_id)
        saved_id = state.get_channel(key)
        if saved_id and saved_id in existing_by_id:
            bound[key] = saved_id
            reused.append((default_name, saved_id))
            if vis == "private":
                _sync_private_staff_perm(api, saved_id, staff_role_id, warnings, default_name)
            continue
        candidate = _find_existing_text_channel(existing, default_name, category_id)
        if candidate:
            bound[key] = candidate
            reused.append((default_name, candidate))
            if vis == "private":
                _sync_private_staff_perm(api, candidate, staff_role_id, warnings, default_name)
            continue
        payload = {"name": default_name, "type": 0, "permission_overwrites": overwrites}
        if category_id:
            payload["parent_id"] = category_id
        try:
            created_ch = api.create_guild_channel(guild_id, payload)
            ch_id = str(created_ch.get("id") or "")
        except DiscordApiError as exc:
            warnings.append(f"{default_name}: {exc}")
            if logger:
                logger.warning("setup auto: channel create failed for %s: %s", default_name, exc)
            continue
        if not ch_id:
            warnings.append(f"{default_name}: API returned no channel id")
            continue
        bound[key] = ch_id
        created.append((default_name, ch_id))

    state.set_channels(bound)

    srv = read_server_state(resolve_server_state_path(config))
    panel_notes: list[str] = []
    status_ch = bound.get("status") or ""
    if status_ch and not state.get_status_panel()[1]:
        try:
            resp = api.create_message(status_ch, build_status_panel_body(srv, state, config))
            state.set_status_panel(status_ch, str(resp.get("id") or ""))
            panel_notes.append(f"Status panel posted in <#{status_ch}>.")
        except DiscordApiError as exc:
            warnings.append(f"status panel: {exc}")
    verify_ch = bound.get("verify") or ""
    created_ids = {ch_id for _name, ch_id in created}
    if verify_ch and (verify_ch in created_ids or prev_channels.get("verify") != verify_ch):
        try:
            api.create_message(verify_ch, verify_panel_message_body())
            panel_notes.append(f"Verify panel posted in <#{verify_ch}>.")
        except DiscordApiError as exc:
            warnings.append(f"verify panel: {exc}")

    return {
        "embeds": [_summary_embed(category_id, created, reused, created_roles, reused_roles, warnings, panel_notes)],
        "allowed_mentions": {"parse": []},
    }


def _run_channels(options: dict, config, state, api, logger=None) -> dict:
    channel_updates: dict[str, str] = {}
    for key, opt_name in _CHANNEL_OPTION_NAMES.items():
        value = _opt(options, opt_name)
        if value:
            if not SNOWFLAKE_RE.match(value):
                return _error_payload(f"Invalid channel snowflake for `{opt_name}`: `{value}`.")
            channel_updates[key] = value

    err = _save_common_options(options, state)
    if err:
        return _error_payload(err)
    if channel_updates:
        state.set_channels(channel_updates)

    notes: list[str] = []
    staff_role_id = _opt(options, "staff_role") or state.get_role("staff")
    if _opt(options, "staff_role") and staff_role_id:
        for key, label in (("reports", "staff-reports"), ("modlog", "mod-log")):
            _sync_private_staff_perm(api, channel_updates.get(key) or state.get_channel(key), staff_role_id, notes, label)

    post_panels = (options or {}).get("post_panels")
    post_panels = True if post_panels is None else bool(post_panels)

    srv = read_server_state(resolve_server_state_path(config))
    if post_panels:
        if "status_channel" in (options or {}):
            status_ch = channel_updates.get("status") or state.get_channel("status")
            if status_ch:
                try:
                    resp = api.create_message(status_ch, build_status_panel_body(srv, state, config))
                    state.set_status_panel(status_ch, str(resp.get("id") or ""))
                    notes.append(f"Status panel posted in <#{status_ch}>.")
                except DiscordApiError as exc:
                    notes.append(f"Status panel post failed: {exc}")
        if "verify_channel" in (options or {}):
            verify_ch = channel_updates.get("verify") or state.get_channel("verify")
            if verify_ch:
                try:
                    api.create_message(verify_ch, verify_panel_message_body())
                    notes.append(f"Verify panel posted in <#{verify_ch}>.")
                except DiscordApiError as exc:
                    notes.append(f"Verify panel post failed: {exc}")

    embed = dict(build_setup_status_embed(config, state, srv))
    if notes:
        embed["footer"] = {"text": " ".join(notes)[:2048]}
    return {"embeds": [embed], "allowed_mentions": {"parse": []}}


def handle_setup_command(interaction, subcmd: str, options: dict, config, state, api, bot_user_id: str = "", logger=None):
    """Route a ``/setup`` subcommand; slow paths return (deferred_reply, followup_fn)."""
    if not has_administrator_perm(interaction):
        return ephemeral_reply("Only Discord server Administrators can run `/setup`.")
    sub = str(subcmd or "").strip().lower()
    if sub == "status":
        srv = read_server_state(resolve_server_state_path(config))
        return embed_reply(build_setup_status_embed(config, state, srv), ephemeral=True)
    if sub == "reset":
        state.reset_bindings()
        return ephemeral_reply(
            "Bot channel, role, and panel bindings have been reset. "
            "(Discord channels were not deleted; subscriptions/reports preserved.)"
        )
    if sub == "auto":
        opts = options or {}
        return deferred_reply(ephemeral=True), lambda: _run_auto(opts, config, state, api, bot_user_id, logger)
    if sub == "channels":
        opts = options or {}
        return deferred_reply(ephemeral=True), lambda: _run_channels(opts, config, state, api, logger)
    return ephemeral_reply(f"Unknown `/setup` subcommand: `{sub or '?'}`.")

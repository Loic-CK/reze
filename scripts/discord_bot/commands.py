"""Discord slash commands, verify-panel button/modal, and member-leave handlers."""

import logging

from bridge import DiscordLinkBridge
from config import BotConfig, SNOWFLAKE_RE, redact_bot_token
from discord_api import DiscordApiError, DiscordRestClient

EPHEMERAL_FLAG = 64
INTERACTION_PING = 1
INTERACTION_APPLICATION_COMMAND = 2
INTERACTION_MESSAGE_COMPONENT = 3
INTERACTION_MODAL_SUBMIT = 5

CALLBACK_CHANNEL_MESSAGE = 4
CALLBACK_MODAL = 9

CUSTOM_ID_OPEN_MODAL = "reze:link_open_modal"
CUSTOM_ID_MODAL_SUBMIT = "reze:link_modal_submit"
PERM_ADMINISTRATOR = 0x8
PERM_MANAGE_GUILD = 0x20

GUILD_COMMANDS = [
    {
        "type": 1,
        "name": "link",
        "description": "Link your CS 1.6 account with your in-game /linkdiscord code",
        "options": [
            {
                "type": 3,
                "name": "code",
                "description": "Verification code shown after typing /linkdiscord in CS 1.6",
                "required": True,
                "min_length": 6,
                "max_length": 32,
            }
        ],
    },
    {
        "type": 1,
        "name": "unlink",
        "description": "Unlink your Discord account from your CS 1.6 profile",
    },
    {
        "type": 1,
        "name": "linkstatus",
        "description": "Check your CS 1.6 Discord link and Free-VIP status",
    },
    {
        "type": 1,
        "name": "verify-panel",
        "description": "Post a persistent Link CS 1.6 Account button in this channel",
        "default_member_permissions": "32",
    },
]

_REASON_MESSAGES = {
    "invalid_code": (
        "That verification code does not look valid. Type `/linkdiscord` in-game "
        "to generate a new code and try again."
    ),
    "invalid_or_expired_code": (
        "That verification code is invalid or expired. Type `/linkdiscord` in-game "
        "for a fresh code."
    ),
    "discord_already_linked": (
        "This Discord account is already linked to another CS 1.6 profile. "
        "Use `/unlink` first if you want to switch accounts."
    ),
    "link_disabled": "Discord account linking is currently disabled on the CS 1.6 server.",
    "server_offline": (
        "The CS 1.6 server did not respond in time (it may be offline or changing map). "
        "Please wait a few seconds and try again."
    ),
    "profile_not_found": "Your CS 1.6 profile could not be loaded on the server.",
}


def _ephemeral_reply(content: str) -> dict:
    return {
        "type": CALLBACK_CHANNEL_MESSAGE,
        "data": {
            "content": content,
            "flags": EPHEMERAL_FLAG,
            "allowed_mentions": {"parse": []},
        },
    }


def _verify_panel_reply() -> dict:
    return {
        "type": CALLBACK_CHANNEL_MESSAGE,
        "data": {
            "allowed_mentions": {"parse": []},
            "embeds": [
                {
                    "title": "Link Your CS 1.6 Account",
                    "description": (
                        "1. Join the CS 1.6 Zombie Escape server and type `/linkdiscord` in chat.\n"
                        "2. Click **Link CS 1.6 Account** below (or run `/link <code>`).\n"
                        "3. Paste your code to activate **Free-VIP** immediately!"
                    ),
                    "color": 0x3498DB,
                }
            ],
            "components": [
                {
                    "type": 1,
                    "components": [
                        {
                            "type": 2,
                            "style": 1,
                            "custom_id": CUSTOM_ID_OPEN_MODAL,
                            "label": "Link CS 1.6 Account",
                        }
                    ],
                }
            ],
        },
    }


def _open_link_modal_reply() -> dict:
    return {
        "type": CALLBACK_MODAL,
        "data": {
            "custom_id": CUSTOM_ID_MODAL_SUBMIT,
            "title": "Link CS 1.6 Account",
            "components": [
                {
                    "type": 1,
                    "components": [
                        {
                            "type": 4,
                            "custom_id": "code",
                            "style": 1,
                            "label": "In-Game /linkdiscord Code",
                            "placeholder": "e.g. A1B2C3D4",
                            "required": True,
                            "min_length": 6,
                            "max_length": 32,
                        }
                    ],
                }
            ],
        },
    }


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


class InteractionRouter:
    """Routes Discord interactions and guild member-leave events to HLDS."""

    def __init__(
        self,
        config: BotConfig,
        bridge: DiscordLinkBridge,
        api: DiscordRestClient,
        logger=None,
    ):
        self.config = config
        self.bridge = bridge
        self.api = api
        self.logger = logger or logging.getLogger("reze-discord-bot")

    def _confirm_and_format(self, raw_code: str, discord_id: str) -> dict:
        code = str(raw_code or "").strip().upper()
        if not code:
            return _ephemeral_reply(_REASON_MESSAGES["invalid_code"])

        res = self.bridge.confirm_link(code, discord_id)
        if res.get("ok"):
            player_name = str(res.get("playerName") or res.get("profileId") or "Player")
            vip_flags = str(res.get("freeVipFlags") or "-")
            role_note = ""
            if self.config.verified_role_id:
                try:
                    self.api.add_member_role(
                        self.config.guild_id, discord_id, self.config.verified_role_id
                    )
                except DiscordApiError as exc:
                    self.logger.warning(
                        "Failed to assign verified role %s to %s: %s",
                        self.config.verified_role_id,
                        discord_id,
                        redact_bot_token(str(exc), self.config.bot_token),
                    )
                    role_note = " (verified role sync failed; contact staff if needed)"
            return _ephemeral_reply(
                f"Linked to CS 1.6 profile **{player_name}**! "
                f"Free-VIP (`{vip_flags}`) is now active.{role_note}"
            )

        reason = str(res.get("reason") or "unknown")
        msg = _REASON_MESSAGES.get(reason, f"Could not link account (`{reason}`).")
        return _ephemeral_reply(msg)

    def _unlink_and_format(self, discord_id: str) -> dict:
        res = self.bridge.unlink_discord(discord_id, wait_response=True)
        if res.get("ok"):
            if self.config.verified_role_id:
                try:
                    self.api.remove_member_role(
                        self.config.guild_id, discord_id, self.config.verified_role_id
                    )
                except DiscordApiError as exc:
                    self.logger.warning(
                        "Failed to remove verified role %s from %s: %s",
                        self.config.verified_role_id,
                        discord_id,
                        redact_bot_token(str(exc), self.config.bot_token),
                    )
            return _ephemeral_reply(
                "Your Discord account has been unlinked and linked Free-VIP was removed."
            )
        reason = str(res.get("reason") or "unknown")
        if reason in ("profile_not_found", "not_linked"):
            return _ephemeral_reply("Your Discord account is not currently linked to any CS 1.6 profile.")
        if reason in _REASON_MESSAGES:
            return _ephemeral_reply(_REASON_MESSAGES[reason])
        return _ephemeral_reply(f"Could not unlink account (`{reason}`).")

    def _status_and_format(self, discord_id: str) -> dict:
        res = self.bridge.get_status(discord_id)
        if not res.get("ok"):
            reason = str(res.get("reason") or "unknown")
            return _ephemeral_reply(_REASON_MESSAGES.get(reason, f"Status lookup failed (`{reason}`)."))
        if not res.get("linked"):
            return _ephemeral_reply(
                "Not linked yet. Join the CS 1.6 server, type `/linkdiscord`, then run `/link <code>`."
            )
        player_name = str(res.get("playerName") or res.get("profileId") or "Player")
        flags = str(res.get("freeVipFlags") or "-")
        return _ephemeral_reply(
            f"Linked to **{player_name}** (`{res.get('profileId')}`) — Active Free-VIP flags: `{flags}`."
        )

    def handle_interaction(self, interaction: dict) -> dict | None:
        if not isinstance(interaction, dict):
            return None
        if interaction.get("type") == INTERACTION_PING:
            return {"type": 1}

        guild_id = str(interaction.get("guild_id") or "").strip()
        if guild_id != self.config.guild_id:
            return _ephemeral_reply("This bot only accepts links inside its configured Discord server.")

        discord_id = _extract_user_id(interaction)
        if not discord_id:
            return _ephemeral_reply("Could not identify your Discord user ID.")

        itype = interaction.get("type")
        data = interaction.get("data") if isinstance(interaction.get("data"), dict) else {}

        if itype == INTERACTION_APPLICATION_COMMAND:
            name = str(data.get("name") or "").strip().lower()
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
                        return _ephemeral_reply("You need Manage Server permission to post the verify panel.")
                return _verify_panel_reply()
            return _ephemeral_reply(f"Unknown command: `{name}`.")

        if itype == INTERACTION_MESSAGE_COMPONENT:
            if data.get("custom_id") == CUSTOM_ID_OPEN_MODAL:
                return _open_link_modal_reply()
            return _ephemeral_reply("Unsupported button interaction.")

        if itype == INTERACTION_MODAL_SUBMIT:
            if data.get("custom_id") == CUSTOM_ID_MODAL_SUBMIT:
                code = _extract_modal_field(data, "code")
                return self._confirm_and_format(code, discord_id)
            return _ephemeral_reply("Unsupported modal submission.")

        return None

    def dispatch_and_respond(self, interaction: dict) -> None:
        reply = self.handle_interaction(interaction)
        if reply is None:
            return
        iid = str(interaction.get("id") or "").strip()
        itoken = str(interaction.get("token") or "").strip()
        if not iid or not itoken:
            return
        try:
            self.api.respond_interaction(iid, itoken, reply)
        except DiscordApiError as exc:
            self.logger.warning(
                "Failed to respond to interaction %s: %s",
                iid,
                redact_bot_token(str(exc), self.config.bot_token),
            )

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

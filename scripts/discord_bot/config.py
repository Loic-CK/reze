"""Configuration and secret handling for the ReZE Discord companion bot."""

from dataclasses import dataclass
import json
import os
import re
import sys
from typing import Mapping, Optional
import urllib.parse

_SCRIPTS_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
_FASTDL_DIR = os.path.join(_SCRIPTS_DIR, "fastdl")
if _FASTDL_DIR not in sys.path:
    sys.path.insert(0, _FASTDL_DIR)

from fastdl_config import _secure_dir, resolve_default_cstrike_dir  # noqa: E402

SNOWFLAKE_RE = re.compile(r"^\d{17,22}$")
DEFAULT_API_BASE = "https://discord.com/api/v10"
ALLOWED_DISCORD_API_HOSTS = frozenset({
    "discord.com",
    "discordapp.com",
    "ptb.discord.com",
    "canary.discord.com",
})
_LOCALHOST_HOSTS = frozenset({"localhost", "127.0.0.1", "::1"})
_BOT_AUTH_RE = re.compile(r"(Bot\s+)[^\s\"']+")
_INTERACTION_TOKEN_RE = re.compile(r"(/interactions/\d+/)[^\s/\"']+")
_TRUTHY = frozenset({"1", "true", "yes", "on"})
_FALSY = frozenset({"0", "false", "no", "off", ""})


class ConfigError(ValueError):
    """Raised when required Discord bot configuration is missing or invalid."""


@dataclass(frozen=True)
class BotConfig:
    cstrike_dir: str
    bot_dir: str
    inbox_dir: str
    pending_path: str
    bot_token: str
    guild_id: str
    verified_role_id: str = ""
    auto_unlink_on_leave: bool = False
    api_base: str = DEFAULT_API_BASE


def redact_bot_token(text, token: str = "") -> str:
    """Redact bot authorization and interaction tokens from log or exception messages."""
    if text is None:
        return ""
    out = str(text)
    if token:
        out = out.replace(token, "REDACTED")
    out = _BOT_AUTH_RE.sub(r"\1REDACTED", out)
    return _INTERACTION_TOKEN_RE.sub(r"\1REDACTED", out)


def validate_gateway_url(url: str, allow_localhost: bool = False) -> bool:
    """Validate that ``url`` is an HTTPS/WSS Discord Gateway URL."""
    if not isinstance(url, str):
        return False
    candidate = url.strip()
    if not candidate or any(ord(ch) < 32 or ch.isspace() for ch in candidate):
        return False
    try:
        parsed = urllib.parse.urlsplit(candidate)
    except ValueError:
        return False
    if parsed.username or parsed.password or parsed.fragment or not parsed.netloc:
        return False

    scheme = (parsed.scheme or "").lower()
    host = (parsed.hostname or "").lower()
    if allow_localhost and host in _LOCALHOST_HOSTS and scheme in ("ws", "wss"):
        return True
    if scheme != "wss":
        return False
    if parsed.port not in (None, 443):
        return False
    return (
        host == "discord.gg"
        or host.endswith(".discord.gg")
        or host in ALLOWED_DISCORD_API_HOSTS
    )


def validate_api_base(url: str) -> bool:
    """Validate that ``url`` is an HTTPS Discord API URL or localhost test endpoint."""
    if not isinstance(url, str):
        return False
    candidate = url.strip()
    if not candidate or any(ord(ch) < 32 or ch.isspace() for ch in candidate):
        return False
    try:
        parsed = urllib.parse.urlsplit(candidate)
    except ValueError:
        return False
    if parsed.username or parsed.password or parsed.query or parsed.fragment or not parsed.netloc:
        return False

    scheme = (parsed.scheme or "").lower()
    host = (parsed.hostname or "").lower()
    if host in _LOCALHOST_HOSTS and scheme in ("http", "https"):
        return True
    if scheme != "https" or host not in ALLOWED_DISCORD_API_HOSTS:
        return False
    if parsed.port not in (None, 443):
        return False
    return parsed.path.startswith("/api/") or parsed.path == "/api"


def _parse_bool(raw, default: bool = False) -> bool:
    if raw is None:
        return default
    if isinstance(raw, bool):
        return raw
    text = str(raw).strip().lower()
    if text in _TRUTHY:
        return True
    if text in _FALSY:
        return False
    return default


def _read_secret_file(secret_path: str) -> dict:
    if not os.path.exists(secret_path):
        return {}
    if os.path.islink(secret_path):
        raise ConfigError(f"Refusing symlink secret file: {secret_path}")
    if not os.path.isfile(secret_path):
        raise ConfigError(f"Secret path is not a regular file: {secret_path}")
    try:
        mode = os.stat(secret_path).st_mode
        if (mode & 0o077) != 0:
            os.chmod(secret_path, 0o600)
    except OSError:
        pass
    try:
        with open(secret_path, "r", encoding="utf-8") as fh:
            data = json.load(fh)
    except (OSError, ValueError) as exc:
        raise ConfigError(f"Failed to parse {secret_path}: {exc}") from exc
    if not isinstance(data, dict):
        raise ConfigError(f"Expected JSON object in {secret_path}")
    return data


def load_bot_config(
    cstrike_dir: Optional[str] = None,
    env: Optional[Mapping[str, str]] = None,
) -> BotConfig:
    """Resolve and validate Discord bot configuration from secret JSON and env vars."""
    env_map = os.environ if env is None else env
    resolved_cstrike = os.path.realpath(cstrike_dir or resolve_default_cstrike_dir())
    if not os.path.isdir(resolved_cstrike):
        raise ConfigError(f"cstrike directory does not exist: {resolved_cstrike}")

    data_root = os.path.join(resolved_cstrike, "addons", "reze", "data")
    bot_dir = os.path.join(data_root, "discord_bot")
    inbox_dir = os.path.join(data_root, "discord_links_inbox")
    pending_path = os.path.join(data_root, "discord_links_pending.json")
    os.makedirs(bot_dir, mode=0o700, exist_ok=True)
    os.makedirs(inbox_dir, mode=0o700, exist_ok=True)
    _secure_dir(bot_dir)
    _secure_dir(inbox_dir)

    secret_path = os.path.join(bot_dir, "bot.secret.json")
    secret = _read_secret_file(secret_path)

    raw_token = str(
        env_map.get("REZE_DISCORD_BOT_TOKEN")
        or secret.get("bot_token")
        or ""
    ).strip()
    if raw_token.lower().startswith("bot "):
        raw_token = raw_token[4:].strip()
    if not raw_token or any(ord(ch) < 32 or ch.isspace() for ch in raw_token):
        raise ConfigError(
            "Missing Discord bot_token. Set REZE_DISCORD_BOT_TOKEN or create "
            f"{secret_path} with bot_token and guild_id."
        )

    guild_id = str(
        env_map.get("REZE_DISCORD_GUILD_ID")
        or secret.get("guild_id")
        or ""
    ).strip()
    if not SNOWFLAKE_RE.match(guild_id):
        raise ConfigError(
            "Invalid or missing guild_id (expected a 17-22 digit Discord server ID)."
        )

    verified_role_id = str(
        env_map.get("REZE_DISCORD_VERIFIED_ROLE_ID")
        if env_map.get("REZE_DISCORD_VERIFIED_ROLE_ID") is not None
        else secret.get("verified_role_id") or ""
    ).strip()
    if verified_role_id and not SNOWFLAKE_RE.match(verified_role_id):
        raise ConfigError(
            "Invalid verified_role_id (expected empty or a 17-22 digit Discord role ID)."
        )

    if env_map.get("REZE_DISCORD_AUTO_UNLINK_ON_LEAVE") is not None:
        auto_unlink = _parse_bool(env_map.get("REZE_DISCORD_AUTO_UNLINK_ON_LEAVE"), False)
    else:
        auto_unlink = _parse_bool(secret.get("auto_unlink_on_leave"), False)

    api_base = str(
        env_map.get("REZE_DISCORD_API_BASE")
        or secret.get("api_base")
        or DEFAULT_API_BASE
    ).strip().rstrip("/")
    if not validate_api_base(api_base):
        raise ConfigError(f"Invalid REZE_DISCORD_API_BASE URL: {api_base!r}")

    return BotConfig(
        cstrike_dir=resolved_cstrike,
        bot_dir=bot_dir,
        inbox_dir=inbox_dir,
        pending_path=pending_path,
        bot_token=raw_token,
        guild_id=guild_id,
        verified_role_id=verified_role_id,
        auto_unlink_on_leave=auto_unlink,
        api_base=api_base,
    )

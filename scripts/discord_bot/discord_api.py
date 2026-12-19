"""Zero-dependency Discord REST v10 API client using Python stdlib."""

import json
import time
import urllib.error
import urllib.request

from config import DEFAULT_API_BASE, redact_bot_token

USER_AGENT = "DiscordBot (https://gitlab.com/reze-cs/reze, 1.0)"
MAX_RETRY_AFTER_SEC = 10.0


class DiscordApiError(RuntimeError):
    """Raised when a Discord REST API request fails."""

    def __init__(self, status: int, message: str):
        self.status = int(status)
        super().__init__(message)


class DiscordRestClient:
    """Minimal synchronous client for Discord Gateway discovery and interactions."""

    def __init__(
        self,
        bot_token: str,
        api_base: str = DEFAULT_API_BASE,
        timeout: float = 10.0,
    ):
        self.bot_token = str(bot_token or "").strip()
        self.api_base = str(api_base or DEFAULT_API_BASE).rstrip("/")
        self.timeout = float(timeout)

    def _request(self, method: str, path: str, body=None, _retried: bool = False):
        url = f"{self.api_base}{path}"
        data = None
        headers = {
            "Authorization": f"Bot {self.bot_token}",
            "User-Agent": USER_AGENT,
        }
        if body is not None:
            data = json.dumps(body).encode("utf-8")
            headers["Content-Type"] = "application/json"

        req = urllib.request.Request(url, data=data, headers=headers, method=method)
        try:
            with urllib.request.urlopen(req, timeout=self.timeout) as resp:
                raw = resp.read()
                if not raw:
                    return {}
                return json.loads(raw.decode("utf-8"))
        except urllib.error.HTTPError as exc:
            err_body = ""
            try:
                err_body = exc.read().decode("utf-8", errors="replace")
            except OSError:
                pass
            if exc.code == 429 and not _retried:
                retry_after = 1.0
                try:
                    parsed = json.loads(err_body)
                    retry_after = float(parsed.get("retry_after", 1.0))
                except (ValueError, TypeError):
                    pass
                time.sleep(max(0.05, min(MAX_RETRY_AFTER_SEC, retry_after)))
                return self._request(method, path, body=body, _retried=True)
            safe_msg = redact_bot_token(
                f"Discord HTTP {exc.code} on {method} {path}: {err_body[:300]}",
                self.bot_token,
            )
            raise DiscordApiError(exc.code, safe_msg) from None
        except urllib.error.URLError as exc:
            safe_msg = redact_bot_token(
                f"Discord connection error on {method} {path}: {exc.reason}",
                self.bot_token,
            )
            raise DiscordApiError(0, safe_msg) from None
        except (OSError, ValueError) as exc:
            safe_msg = redact_bot_token(
                f"Discord request error on {method} {path}: {exc}",
                self.bot_token,
            )
            raise DiscordApiError(0, safe_msg) from None

    def get_gateway_bot(self) -> dict:
        return self._request("GET", "/gateway/bot")

    def sync_guild_commands(
        self,
        application_id: str,
        guild_id: str,
        commands: list[dict],
    ) -> list:
        res = self._request(
            "PUT",
            f"/applications/{application_id}/guilds/{guild_id}/commands",
            body=commands,
        )
        return res if isinstance(res, list) else []

    def respond_interaction(
        self,
        interaction_id: str,
        interaction_token: str,
        payload: dict,
    ) -> None:
        self._request(
            "POST",
            f"/interactions/{interaction_id}/{interaction_token}/callback",
            body=payload,
        )

    def add_member_role(self, guild_id: str, user_id: str, role_id: str) -> bool:
        self._request("PUT", f"/guilds/{guild_id}/members/{user_id}/roles/{role_id}")
        return True

    def remove_member_role(self, guild_id: str, user_id: str, role_id: str) -> bool:
        self._request("DELETE", f"/guilds/{guild_id}/members/{user_id}/roles/{role_id}")
        return True

    def edit_original_response(
        self, application_id: str, interaction_token: str, payload: dict
    ) -> dict:
        return self._request(
            "PATCH",
            f"/webhooks/{application_id}/{interaction_token}/messages/@original",
            body=payload,
        )

    def create_followup_message(
        self, application_id: str, interaction_token: str, payload: dict
    ) -> dict:
        return self._request(
            "POST",
            f"/webhooks/{application_id}/{interaction_token}",
            body=payload,
        )

    def create_message(self, channel_id: str, payload: dict) -> dict:
        return self._request("POST", f"/channels/{channel_id}/messages", body=payload)

    def edit_message(self, channel_id: str, message_id: str, payload: dict) -> dict:
        return self._request(
            "PATCH", f"/channels/{channel_id}/messages/{message_id}", body=payload
        )

    def get_guild_channels(self, guild_id: str) -> list[dict]:
        res = self._request("GET", f"/guilds/{guild_id}/channels")
        return res if isinstance(res, list) else []

    def create_guild_channel(self, guild_id: str, payload: dict) -> dict:
        return self._request("POST", f"/guilds/{guild_id}/channels", body=payload)

    def get_guild_roles(self, guild_id: str) -> list[dict]:
        res = self._request("GET", f"/guilds/{guild_id}/roles")
        return res if isinstance(res, list) else []

    def create_guild_role(self, guild_id: str, payload: dict) -> dict:
        return self._request("POST", f"/guilds/{guild_id}/roles", body=payload)

    def get_guild_member(self, guild_id: str, user_id: str) -> dict:
        return self._request("GET", f"/guilds/{guild_id}/members/{user_id}")

    def create_dm_channel(self, user_id: str) -> dict:
        return self._request(
            "POST", "/users/@me/channels", body={"recipient_id": str(user_id)}
        )

    def put_channel_permission(
        self, channel_id: str, overwrite_id: str, payload: dict
    ) -> None:
        self._request(
            "PUT",
            f"/channels/{channel_id}/permissions/{overwrite_id}",
            body=payload,
        )

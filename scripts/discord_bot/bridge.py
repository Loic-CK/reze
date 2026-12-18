"""Atomic file-inbox RPC bridge between Discord companion bot and HLDS QuickJS."""

from __future__ import annotations

import json
import os
import secrets
import sys
import time

_SCRIPTS_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
_FASTDL_DIR = os.path.join(_SCRIPTS_DIR, "fastdl")
if _FASTDL_DIR not in sys.path:
    sys.path.insert(0, _FASTDL_DIR)

from fastdl_config import _secure_dir  # noqa: E402

DEFAULT_MAX_PENDING_REQUESTS = 64


class DiscordLinkBridge:
    """Sends atomic request JSON files to ``discord_links_inbox/`` and awaits replies."""

    def __init__(
        self,
        cstrike_dir: str,
        timeout_sec: float = 2.4,
        poll_interval_sec: float = 0.05,
        max_pending_requests: int = DEFAULT_MAX_PENDING_REQUESTS,
    ):
        self.cstrike_dir = os.path.realpath(cstrike_dir)
        self.inbox_dir = os.path.join(
            self.cstrike_dir, "addons", "reze", "data", "discord_links_inbox"
        )
        self.timeout_sec = max(0.1, float(timeout_sec))
        self.poll_interval_sec = max(0.005, float(poll_interval_sec))
        self.max_pending_requests = max(1, int(max_pending_requests))

    def _ensure_inbox_dir(self) -> None:
        os.makedirs(self.inbox_dir, mode=0o700, exist_ok=True)
        _secure_dir(self.inbox_dir)

    def submit_request(
        self,
        payload: dict,
        wait_response: bool = True,
        timeout_sec: float | None = None,
    ) -> dict:
        self._ensure_inbox_dir()
        pending_count = sum(
            1
            for name in os.listdir(self.inbox_dir)
            if name.startswith("req_") and name.endswith(".json")
        )
        if pending_count >= self.max_pending_requests:
            return {"ok": False, "reason": "queue_full"}

        req_id = secrets.token_hex(12)
        body = dict(payload or {})
        if not wait_response:
            body["noReply"] = True

        tmp_path = os.path.join(self.inbox_dir, f".tmp_{os.getpid()}_{req_id}")
        req_path = os.path.join(self.inbox_dir, f"req_{req_id}.json")
        res_path = os.path.join(self.inbox_dir, f"res_{req_id}.json")

        fd = os.open(tmp_path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as fh:
                fh.write(json.dumps(body))
        except Exception:
            try:
                os.unlink(tmp_path)
            except OSError:
                pass
            raise
        os.replace(tmp_path, req_path)

        if not wait_response:
            return {"ok": True, "queued": True}

        deadline = time.monotonic() + (
            float(timeout_sec) if timeout_sec is not None else self.timeout_sec
        )
        while time.monotonic() < deadline:
            if os.path.isfile(res_path):
                try:
                    with open(res_path, "r", encoding="utf-8") as fh:
                        parsed = json.load(fh)
                    try:
                        os.unlink(res_path)
                    except OSError:
                        pass
                    if isinstance(parsed, dict):
                        return parsed
                    return {"ok": False, "reason": "bad_response"}
                except (OSError, ValueError):
                    pass
            time.sleep(self.poll_interval_sec)

        try:
            if os.path.exists(req_path):
                os.unlink(req_path)
        except OSError:
            pass
        return {"ok": False, "reason": "server_offline"}

    def confirm_link(self, code: str, discord_id: str) -> dict:
        return self.submit_request({
            "action": "confirm",
            "code": str(code or "").strip().upper(),
            "discordId": str(discord_id or "").strip(),
        })

    def unlink_discord(self, discord_id: str, wait_response: bool = True) -> dict:
        return self.submit_request(
            {
                "action": "unlink",
                "discordId": str(discord_id or "").strip(),
            },
            wait_response=wait_response,
        )

    def get_status(self, discord_id: str) -> dict:
        return self.submit_request({
            "action": "status",
            "discordId": str(discord_id or "").strip(),
        })

    def get_server_status(self, timeout_sec: float = 2.0) -> dict:
        return self.submit_request({"action": "server_status"}, timeout_sec=timeout_sec)

    def get_profile_stats(
        self, discord_id: str = "", query: str = "", timeout_sec: float = 4.0
    ) -> dict:
        return self.submit_request(
            {"action": "profile_stats", "discordId": str(discord_id or "").strip(),
             "query": str(query or "").strip()},
            timeout_sec=timeout_sec,
        )

    def get_leaderboard(
        self, metric: str = "level", limit: int = 10, timeout_sec: float = 4.0
    ) -> dict:
        return self.submit_request(
            {"action": "leaderboard", "metric": str(metric or "level").strip() or "level",
             "limit": max(1, min(100, int(limit)))},
            timeout_sec=timeout_sec,
        )

    def get_rpg_info(self, discord_id: str, timeout_sec: float = 4.0) -> dict:
        return self.submit_request(
            {"action": "rpg_info", "discordId": str(discord_id or "").strip()},
            timeout_sec=timeout_sec,
        )

    def mod_kick(self, target: str, reason: str, actor: str, timeout_sec: float = 4.0) -> dict:
        return self.submit_request(
            {"action": "mod_kick", "target": str(target or "").strip(),
             "reason": str(reason or "").strip(), "actor": str(actor or "").strip()},
            timeout_sec=timeout_sec,
        )

    def mod_ban_hwid(
        self, target: str = "", hwid: str = "", reason: str = "",
        actor: str = "", timeout_sec: float = 4.0,
    ) -> dict:
        return self.submit_request(
            {"action": "mod_ban_hwid", "target": str(target or "").strip(),
             "hwid": str(hwid or "").strip(), "reason": str(reason or "").strip(),
             "actor": str(actor or "").strip()},
            timeout_sec=timeout_sec,
        )

    def mod_unban_hwid(self, hwid: str, actor: str, timeout_sec: float = 4.0) -> dict:
        return self.submit_request(
            {"action": "mod_unban_hwid", "hwid": str(hwid or "").strip(),
             "actor": str(actor or "").strip()},
            timeout_sec=timeout_sec,
        )

    def mod_map(self, map_name: str, actor: str, timeout_sec: float = 4.0) -> dict:
        return self.submit_request(
            {"action": "mod_map", "map": str(map_name or "").strip(),
             "actor": str(actor or "").strip()},
            timeout_sec=timeout_sec,
        )

    def mod_announce(self, message: str, actor: str, timeout_sec: float = 4.0) -> dict:
        return self.submit_request(
            {"action": "mod_announce", "message": str(message or ""),
             "actor": str(actor or "").strip()},
            timeout_sec=timeout_sec,
        )

    def mod_lookup(self, query: str, timeout_sec: float = 4.0) -> dict:
        return self.submit_request(
            {"action": "mod_lookup", "query": str(query or "").strip()},
            timeout_sec=timeout_sec,
        )

    def sync_role_flags(
        self, discord_id: str, flags: str, wait_response: bool = False
    ) -> dict:
        return self.submit_request(
            {"action": "role_sync", "discordId": str(discord_id or "").strip(),
             "flags": str(flags or "").strip()},
            wait_response=wait_response,
        )

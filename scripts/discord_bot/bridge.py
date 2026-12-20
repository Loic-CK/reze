"""Atomic file-inbox RPC bridge between Discord companion bot and HLDS QuickJS."""

from __future__ import annotations

import errno
import json
import os
import secrets
import stat
import sys
import time

_SCRIPTS_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
_FASTDL_DIR = os.path.join(_SCRIPTS_DIR, "fastdl")
if _FASTDL_DIR not in sys.path:
    sys.path.insert(0, _FASTDL_DIR)

from fastdl_config import _secure_dir  # noqa: E402

DEFAULT_MAX_PENDING_REQUESTS = 64
DEFAULT_MAX_RESPONSE_BYTES = 256 * 1024
DEFAULT_STALE_RESPONSE_TTL_SEC = 60.0
MAX_BAD_RESPONSE_RETRIES = 3


def _fsync_dir(path: str) -> None:
    try:
        dfd = os.open(path, os.O_RDONLY)
    except OSError:
        return
    try:
        os.fsync(dfd)
    except OSError:
        pass
    finally:
        os.close(dfd)


class DiscordLinkBridge:
    """Sends atomic request JSON files to ``discord_links_inbox/`` and awaits replies."""

    def __init__(
        self,
        cstrike_dir: str,
        timeout_sec: float = 2.4,
        poll_interval_sec: float = 0.05,
        max_pending_requests: int = DEFAULT_MAX_PENDING_REQUESTS,
        max_response_bytes: int = DEFAULT_MAX_RESPONSE_BYTES,
        stale_response_ttl_sec: float = DEFAULT_STALE_RESPONSE_TTL_SEC,
    ):
        self.cstrike_dir = os.path.realpath(cstrike_dir)
        self.inbox_dir = os.path.join(
            self.cstrike_dir, "addons", "reze", "data", "discord_links_inbox"
        )
        self.timeout_sec = max(0.1, float(timeout_sec))
        self.poll_interval_sec = max(0.005, float(poll_interval_sec))
        self.max_pending_requests = max(1, int(max_pending_requests))
        self.max_response_bytes = max(1024, int(max_response_bytes))
        self.stale_response_ttl_sec = max(0.0, float(stale_response_ttl_sec))

    def _ensure_inbox_dir(self) -> None:
        os.makedirs(self.inbox_dir, mode=0o700, exist_ok=True)
        _secure_dir(self.inbox_dir)

    def _sweep_and_count_queue(self) -> int:
        now = time.time()
        pending_count = 0
        for name in os.listdir(self.inbox_dir):
            if name.startswith("req_") and name.endswith(".json"):
                pending_count += 1
            elif name.startswith("res_") and name.endswith(".json"):
                res_path = os.path.join(self.inbox_dir, name)
                try:
                    st = os.lstat(res_path)
                except OSError:
                    continue
                if (now - st.st_mtime) >= self.stale_response_ttl_sec:
                    try:
                        os.unlink(res_path)
                    except OSError:
                        pending_count += 1
                else:
                    pending_count += 1
        return pending_count

    def _read_response(self, res_path: str) -> tuple[str, dict | None]:
        """Return (status, payload) where status is 'missing', 'ok', 'retry', or 'bad'."""
        try:
            st = os.lstat(res_path)
        except FileNotFoundError:
            return "missing", None
        except OSError:
            return "retry", None
        if stat.S_ISLNK(st.st_mode) or not stat.S_ISREG(st.st_mode):
            return "bad", None
        if st.st_size > self.max_response_bytes:
            return "bad", None

        flags = os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0)
        try:
            rfd = os.open(res_path, flags)
        except FileNotFoundError:
            return "missing", None
        except OSError as exc:
            if exc.errno == errno.ELOOP:
                return "bad", None
            return "retry", None

        try:
            with os.fdopen(rfd, "rb") as fh:
                fst = os.fstat(fh.fileno())
                if not stat.S_ISREG(fst.st_mode):
                    return "bad", None
                raw = fh.read(self.max_response_bytes + 1)
        except OSError:
            return "retry", None

        if len(raw) > self.max_response_bytes:
            return "bad", None
        try:
            parsed = json.loads(raw.decode("utf-8"))
        except (UnicodeDecodeError, ValueError):
            return "retry", None
        if not isinstance(parsed, dict):
            return "bad", None
        return "ok", parsed

    @staticmethod
    def _safe_unlink(path: str) -> None:
        try:
            os.unlink(path)
        except OSError:
            pass

    def submit_request(
        self,
        payload: dict,
        wait_response: bool = True,
        timeout_sec: float | None = None,
    ) -> dict:
        self._ensure_inbox_dir()
        if self._sweep_and_count_queue() >= self.max_pending_requests:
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
                fh.flush()
                os.fsync(fh.fileno())
        except Exception:
            self._safe_unlink(tmp_path)
            raise
        os.replace(tmp_path, req_path)
        _fsync_dir(self.inbox_dir)

        if not wait_response:
            return {"ok": True, "queued": True}

        deadline = time.monotonic() + (
            float(timeout_sec) if timeout_sec is not None else self.timeout_sec
        )
        bad_attempts = 0
        while time.monotonic() < deadline:
            status, parsed = self._read_response(res_path)
            if status == "ok":
                self._safe_unlink(res_path)
                return parsed  # type: ignore[return-value]
            if status == "bad":
                self._safe_unlink(res_path)
                self._safe_unlink(req_path)
                return {"ok": False, "reason": "bad_response"}
            if status == "retry":
                bad_attempts += 1
                if (
                    bad_attempts >= MAX_BAD_RESPONSE_RETRIES
                    or (time.monotonic() + self.poll_interval_sec) >= deadline
                ):
                    self._safe_unlink(res_path)
                    self._safe_unlink(req_path)
                    return {"ok": False, "reason": "bad_response"}
            time.sleep(self.poll_interval_sec)

        if os.path.exists(req_path):
            self._safe_unlink(req_path)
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

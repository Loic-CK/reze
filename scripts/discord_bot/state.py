"""Persistent bot state and HLDS server-state snapshot reading for the Discord bot."""

from __future__ import annotations

import copy
import json
import os
import threading
import time

DEFAULT_POP_THRESHOLD = 10
DEFAULT_POP_COOLDOWN_SEC = 3600
MAX_MAP_SUBS_PER_USER = 10

MAX_STATE_FILE_BYTES = 512 * 1024
MAX_REPORTS_KEPT = 200
OFFENDER_HISTORY_MAX_AGE_SEC = 30 * 86400

_CHANNEL_KEYS = ("status", "feed", "reports", "modlog", "verify")
_ROLE_KEYS = ("staff", "verified", "pop_alert")


def _empty_state(guild_id: str = "") -> dict:
    return {
        "schema_version": 1,
        "guild_id": guild_id,
        "category_id": "",
        "channels": {key: "" for key in _CHANNEL_KEYS},
        "roles": {key: "" for key in _ROLE_KEYS},
        "status_panel": {"channel_id": "", "message_id": ""},
        "server_address": "",
        "pop_alert_threshold": DEFAULT_POP_THRESHOLD,
        "pop_alert_cooldown_sec": DEFAULT_POP_COOLDOWN_SEC,
        "last_pop_alert_at": 0,
        "last_map_ping_at": {},
        "last_happy_hour_ping_at": 0,
        "subscriptions": {"maps": {}, "happy_hour": []},
        "reports": {},
        "offender_history": {},
    }


def _normalize_state(data, guild_id: str) -> dict:
    state = _empty_state(guild_id)
    if not isinstance(data, dict):
        return state
    if isinstance(data.get("schema_version"), int):
        state["schema_version"] = data["schema_version"]
    if isinstance(data.get("guild_id"), str) and data["guild_id"]:
        state["guild_id"] = data["guild_id"]
    if isinstance(data.get("category_id"), str):
        state["category_id"] = data["category_id"]
    channels = data.get("channels")
    if isinstance(channels, dict):
        for key in _CHANNEL_KEYS:
            if isinstance(channels.get(key), str):
                state["channels"][key] = channels[key]
    roles = data.get("roles")
    if isinstance(roles, dict):
        for key in _ROLE_KEYS:
            if isinstance(roles.get(key), str):
                state["roles"][key] = roles[key]
    panel = data.get("status_panel")
    if isinstance(panel, dict):
        for key in ("channel_id", "message_id"):
            if isinstance(panel.get(key), str):
                state["status_panel"][key] = panel[key]
    if isinstance(data.get("server_address"), str):
        state["server_address"] = data["server_address"]
    for key, default in (("pop_alert_threshold", DEFAULT_POP_THRESHOLD),
                         ("pop_alert_cooldown_sec", DEFAULT_POP_COOLDOWN_SEC)):
        value = data.get(key)
        if isinstance(value, int) and not isinstance(value, bool) and value >= 0:
            state[key] = value
    if isinstance(data.get("last_pop_alert_at"), (int, float)):
        state["last_pop_alert_at"] = float(data["last_pop_alert_at"])
    for key in ("last_map_ping_at", "offender_history"):
        value = data.get(key)
        if isinstance(value, dict):
            state[key] = {str(k): v for k, v in value.items()}
    if isinstance(data.get("last_happy_hour_ping_at"), (int, float)):
        state["last_happy_hour_ping_at"] = float(data["last_happy_hour_ping_at"])
    subs = data.get("subscriptions")
    if isinstance(subs, dict):
        maps = subs.get("maps")
        if isinstance(maps, dict):
            state["subscriptions"]["maps"] = {
                str(uid): sorted({str(m).lower() for m in ml if isinstance(m, str)})
                for uid, ml in maps.items() if isinstance(ml, list)
            }
        happy = subs.get("happy_hour")
        if isinstance(happy, list):
            state["subscriptions"]["happy_hour"] = sorted({str(u) for u in happy if isinstance(u, str)})
    reports = data.get("reports")
    if isinstance(reports, dict):
        state["reports"] = {str(k): v for k, v in reports.items() if isinstance(v, dict)}
    return state


def read_server_state(
    path: str, stale_after_sec: float = 45.0, now: float | None = None
) -> dict:
    """Read the HLDS server presence snapshot; missing/corrupt files read as offline."""
    empty = {"online": False, "stale": True, "data": {}}
    try:
        if os.path.islink(path) or not os.path.isfile(path):
            return empty
        if os.path.getsize(path) > MAX_STATE_FILE_BYTES:
            return empty
        with open(path, "r", encoding="utf-8") as fh:
            parsed = json.load(fh)
    except (OSError, ValueError):
        return empty
    if not isinstance(parsed, dict):
        return empty
    now_ts = time.time() if now is None else float(now)
    try:
        updated_at = float(parsed.get("updatedAt") or 0.0)
    except (TypeError, ValueError):
        updated_at = 0.0
    stale = (now_ts - updated_at) > stale_after_sec
    return {"online": not stale, "stale": stale, "data": parsed}


def _now(now: float | None) -> float:
    return time.time() if now is None else float(now)


class BotState:
    """Thread-safe JSON-backed state store for the Discord companion bot."""

    def __init__(self, state_path: str, guild_id: str = ""):
        self.state_path = os.path.abspath(state_path)
        self._lock = threading.RLock()
        if os.path.islink(self.state_path):
            raise ValueError(f"Refusing symlink state file: {self.state_path}")
        self._data = _empty_state(guild_id)
        if os.path.isfile(self.state_path):
            try:
                with open(self.state_path, "r", encoding="utf-8") as fh:
                    parsed = json.load(fh)
                self._data = _normalize_state(parsed, guild_id)
            except (OSError, ValueError):
                pass

    def _save_locked(self) -> None:
        parent = os.path.dirname(self.state_path)
        if parent:
            os.makedirs(parent, mode=0o700, exist_ok=True)
            try:
                os.chmod(parent, 0o700)
            except OSError:
                pass
        tmp_path = f"{self.state_path}.tmp.{os.getpid()}"
        fd = os.open(tmp_path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as fh:
                json.dump(self._data, fh)
            os.replace(tmp_path, self.state_path)
        except Exception:
            try:
                os.unlink(tmp_path)
            except OSError:
                pass
            raise

    def snapshot(self) -> dict:
        with self._lock:
            return copy.deepcopy(self._data)

    def get_channel(self, key: str) -> str:
        with self._lock:
            return self._data["channels"].get(key, "")

    def get_channels(self) -> dict[str, str]:
        with self._lock:
            return dict(self._data["channels"])

    def set_channels(self, mapping: dict[str, str]) -> None:
        with self._lock:
            for key, value in dict(mapping or {}).items():
                if key in self._data["channels"]:
                    self._data["channels"][key] = str(value or "")
            self._save_locked()

    def has_any_notification_channel(self) -> bool:
        with self._lock:
            chans = self._data["channels"]
            return any(chans.get(key) for key in ("feed", "reports", "modlog"))

    def get_role(self, key: str) -> str:
        with self._lock:
            return self._data["roles"].get(key, "")

    def get_roles(self) -> dict[str, str]:
        with self._lock:
            return dict(self._data["roles"])

    def set_roles(self, mapping: dict[str, str]) -> None:
        with self._lock:
            for key, value in dict(mapping or {}).items():
                if key in self._data["roles"]:
                    self._data["roles"][key] = str(value or "")
            self._save_locked()

    def get_category_id(self) -> str:
        with self._lock:
            return self._data["category_id"]

    def set_category_id(self, category_id: str) -> None:
        with self._lock:
            self._data["category_id"] = str(category_id or "")
            self._save_locked()

    def get_status_panel(self) -> tuple[str, str]:
        with self._lock:
            panel = self._data["status_panel"]
            return panel.get("channel_id", ""), panel.get("message_id", "")

    def set_status_panel(self, channel_id: str, message_id: str) -> None:
        with self._lock:
            self._data["status_panel"] = {
                "channel_id": str(channel_id or ""),
                "message_id": str(message_id or ""),
            }
            self._save_locked()

    def clear_status_panel(self) -> None:
        with self._lock:
            self._data["status_panel"] = {"channel_id": "", "message_id": ""}
            self._save_locked()

    def get_server_address(self, fallback: str = "") -> str:
        with self._lock:
            return self._data["server_address"] or str(fallback or "")

    def set_server_address(self, address: str) -> None:
        with self._lock:
            self._data["server_address"] = str(address or "")
            self._save_locked()

    def get_pop_alert_config(self) -> tuple[int, int]:
        with self._lock:
            return (
                int(self._data["pop_alert_threshold"]),
                int(self._data["pop_alert_cooldown_sec"]),
            )

    def set_pop_alert_config(
        self, threshold: int | None = None, cooldown_sec: int | None = None
    ) -> None:
        with self._lock:
            if threshold is not None:
                self._data["pop_alert_threshold"] = max(1, int(threshold))
            if cooldown_sec is not None:
                self._data["pop_alert_cooldown_sec"] = max(0, int(cooldown_sec))
            self._save_locked()

    def should_send_pop_alert(
        self, human_count: int, was_above: bool, now: float | None = None
    ) -> bool:
        with self._lock:
            now_ts = time.time() if now is None else float(now)
            if human_count < int(self._data["pop_alert_threshold"]) or was_above:
                return False
            cooldown = int(self._data["pop_alert_cooldown_sec"])
            return (now_ts - float(self._data["last_pop_alert_at"])) >= cooldown

    def mark_pop_alert_sent(self, now: float | None = None) -> None:
        with self._lock:
            now_ts = time.time() if now is None else float(now)
            self._data["last_pop_alert_at"] = now_ts
            self._save_locked()

    def add_map_subscription(self, user_id: str, map_name: str) -> tuple[bool, str]:
        with self._lock:
            user = str(user_id or "")
            key = str(map_name or "").strip().lower()
            if not user or not key:
                return (False, "invalid")
            maps = self._data["subscriptions"]["maps"].setdefault(user, [])
            if key in maps:
                return (False, "already_subscribed")
            if len(maps) >= MAX_MAP_SUBS_PER_USER:
                return (False, "limit_reached")
            maps.append(key)
            maps.sort()
            self._save_locked()
            return (True, "added")

    def remove_map_subscription(self, user_id: str, map_name: str) -> bool:
        with self._lock:
            user = str(user_id or "")
            key = str(map_name or "").strip().lower()
            maps = self._data["subscriptions"]["maps"].get(user, [])
            if key not in maps:
                return False
            maps.remove(key)
            if not maps:
                self._data["subscriptions"]["maps"].pop(user, None)
            self._save_locked()
            return True

    def get_user_subscriptions(self, user_id: str) -> dict:
        with self._lock:
            user = str(user_id or "")
            return {
                "maps": list(self._data["subscriptions"]["maps"].get(user, [])),
                "happy_hour": user in self._data["subscriptions"]["happy_hour"],
            }

    def clear_user_subscriptions(self, user_id: str) -> int:
        with self._lock:
            user = str(user_id or "")
            removed = len(self._data["subscriptions"]["maps"].pop(user, []))
            happy = self._data["subscriptions"]["happy_hour"]
            if user in happy:
                happy.remove(user)
                removed += 1
            if removed:
                self._save_locked()
            return removed

    def toggle_happy_hour_subscription(self, user_id: str) -> bool:
        with self._lock:
            user = str(user_id or "")
            happy = self._data["subscriptions"]["happy_hour"]
            if user in happy:
                happy.remove(user)
                subscribed = False
            else:
                happy.append(user)
                happy.sort()
                subscribed = True
            self._save_locked()
            return subscribed

    def get_map_subscribers(
        self, map_name: str, cooldown_sec: int = 600, now: float | None = None
    ) -> list[str]:
        with self._lock:
            key = str(map_name or "").strip().lower()
            subs = [uid for uid, maps in self._data["subscriptions"]["maps"].items() if key in maps]
            if not subs:
                return []
            now_ts = time.time() if now is None else float(now)
            last_at = float(self._data["last_map_ping_at"].get(key, 0.0) or 0.0)
            if (now_ts - last_at) < cooldown_sec:
                return []
            self._data["last_map_ping_at"][key] = now_ts
            self._save_locked()
            return sorted(subs)

    def get_happy_hour_subscribers(
        self, cooldown_sec: int = 1800, now: float | None = None
    ) -> list[str]:
        with self._lock:
            subs = list(self._data["subscriptions"]["happy_hour"])
            if not subs:
                return []
            now_ts = time.time() if now is None else float(now)
            last_at = float(self._data["last_happy_hour_ping_at"] or 0.0)
            if (now_ts - last_at) < cooldown_sec:
                return []
            self._data["last_happy_hour_ping_at"] = now_ts
            self._save_locked()
            return sorted(subs)

    def save_report(self, report_id: str, record: dict) -> None:
        with self._lock:
            reports = self._data["reports"]
            reports[str(report_id)] = dict(record or {})
            if len(reports) > MAX_REPORTS_KEPT:
                def _created(rid):
                    return str(reports[rid].get("createdAt") or "") if isinstance(reports[rid], dict) else ""
                resolved = sorted(
                    (rid for rid, rec in reports.items()
                     if isinstance(rec, dict) and rec.get("status") in ("resolved", "dismissed")),
                    key=_created,
                )
                for rid in resolved[: len(reports) - MAX_REPORTS_KEPT]:
                    reports.pop(rid, None)
                while len(reports) > MAX_REPORTS_KEPT:
                    reports.pop(min(reports, key=_created), None)
            self._save_locked()

    def get_report(self, report_id: str) -> dict | None:
        with self._lock:
            record = self._data["reports"].get(str(report_id))
            return copy.deepcopy(record) if isinstance(record, dict) else None

    def update_report(self, report_id: str, **updates) -> dict | None:
        with self._lock:
            record = self._data["reports"].get(str(report_id))
            if not isinstance(record, dict):
                return None
            record.update(updates)
            self._save_locked()
            return copy.deepcopy(record)

    def record_offender_hit(
        self, keys: list[str], now: float | None = None, window_sec: int = 7 * 86400
    ) -> int:
        with self._lock:
            now_ts = time.time() if now is None else float(now)
            history = self._data["offender_history"]
            cutoff = now_ts - OFFENDER_HISTORY_MAX_AGE_SEC
            max_count = 0
            for raw_key in keys or []:
                key = str(raw_key or "").strip()
                if not key:
                    continue
                stamps = [float(ts) for ts in history.get(key, [])
                          if isinstance(ts, (int, float)) and float(ts) >= cutoff]
                stamps.append(now_ts)
                history[key] = stamps
                max_count = max(max_count, sum(1 for ts in stamps if now_ts - ts <= window_sec))
            self._save_locked()
            return max_count

    def reset_bindings(self) -> None:
        with self._lock:
            self._data["category_id"] = ""
            self._data["channels"] = {key: "" for key in _CHANNEL_KEYS}
            self._data["roles"] = {key: "" for key in _ROLE_KEYS}
            self._data["status_panel"] = {"channel_id": "", "message_id": ""}
            self._data["server_address"] = ""
            self._save_locked()

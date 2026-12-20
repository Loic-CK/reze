"""Background daemon workers for the ReZE Discord companion bot (pure stdlib).

``StatusSyncWorker`` mirrors the HLDS server-state snapshot into the bot
presence and the persistent status panel, and fires population alerts.
``OutboxWorker`` drains the HLDS webhook-bridge outbox directory, delivering
each event JSON to the configured Discord channels with atomic claims,
retries, and a dead-letter quarantine.
"""

from __future__ import annotations

import json
import logging
import os
import secrets
import sys
import threading
import time

_SCRIPTS_LIB_DIR = os.path.normpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "lib"))
if _SCRIPTS_LIB_DIR not in sys.path:
    sys.path.insert(0, _SCRIPTS_LIB_DIR)

from config import resolve_outbox_dir, resolve_server_state_path
from discord_api import DiscordApiError
from formatters import build_report_message_body, build_status_panel_body, sanitize_discord_text
from ipc_stats import count_dead_letter_files  # noqa: E402
from state import BotState, read_server_state

MAX_OUTBOX_FILE_BYTES = 64 * 1024
MAX_DEAD_LETTER_FILES = 200
MAX_RETRIES = 3
DEAD_LETTER_WARN_INTERVAL_SEC = 300.0

_DEFAULT_LOGGER = logging.getLogger("reze.discord.workers")


def write_heartbeat_file(
    path: str,
    *,
    gateway_connected: bool,
    dead_letter_count: int,
    now: float | None = None,
) -> bool:
    """Atomically write an owner-only (0600) bot heartbeat JSON snapshot."""
    if not path:
        return False
    ts = time.time() if now is None else float(now)
    payload = {
        "updatedAt": round(ts, 3),
        "gatewayConnected": bool(gateway_connected),
        "deadLetterCount": max(0, int(dead_letter_count)),
    }
    parent = os.path.dirname(os.path.abspath(path))
    tmp_path = f"{path}.tmp.{os.getpid()}.{threading.get_ident()}"
    try:
        if parent:
            os.makedirs(parent, mode=0o700, exist_ok=True)
        fd = os.open(tmp_path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            json.dump(payload, fh)
            fh.write("\n")
        os.chmod(tmp_path, 0o600)
        os.replace(tmp_path, path)
        return True
    except OSError:
        try:
            os.unlink(tmp_path)
        except OSError:
            pass
        return False


def _safe(value, fallback: str, limit: int) -> str:
    text = str(value or fallback).strip()
    return (text or fallback)[:limit]


class _LoopWorker:
    """Shared daemon-thread start/stop plumbing for polling workers."""

    def __init__(self, logger, poll_interval: float):
        self.logger = logger or _DEFAULT_LOGGER
        self.poll_interval = max(0.05, float(poll_interval))
        self._stop = threading.Event()
        self._thread: threading.Thread | None = None

    def _run_loop(self, fn) -> None:
        while not self._stop.is_set():
            try:
                fn()
            except Exception as exc:  # never let the worker thread die
                self.logger.warning("worker iteration failed: %s", exc)
            self._stop.wait(self.poll_interval)

    def start(self, target) -> None:
        if self._thread is not None and self._thread.is_alive():
            return
        self._stop.clear()
        self._thread = threading.Thread(target=target, name=self._thread_name, daemon=True)
        self._thread.start()

    def stop(self, timeout: float = 2.0) -> None:
        self._stop.set()
        if self._thread is not None:
            self._thread.join(timeout=timeout)
            self._thread = None


class StatusSyncWorker(_LoopWorker):
    """Syncs HLDS server state to bot presence and the Discord status panel."""

    def __init__(self, config, state: BotState, api, presence_callback=None, logger=None, poll_interval: float = 30.0):
        super().__init__(logger, poll_interval)
        self._thread_name = "reze-status-sync"
        self.config = config
        self.state = state
        self.api = api
        self.presence_callback = presence_callback
        self._last_presence: tuple[str, str] | None = None
        self._was_above_threshold = False

    @staticmethod
    def _presence(res: dict) -> tuple[str, str]:
        if not res.get("online"):
            return "Server Offline", "idle"
        data = res.get("data") or {}
        map_name = str(data.get("mapName") or "").strip() or "unknown"
        text = f"{map_name} • {int(data.get('humanCount') or 0)}/{int(data.get('maxPlayers') or 0)}"
        bot_count = int(data.get("botCount") or 0)
        if bot_count > 0:
            text += f" ({bot_count} bots)"
        return text, "online"

    def _push_presence(self, res: dict) -> None:
        text, status = self._presence(res)
        if self._last_presence == (text, status):
            return
        self._last_presence = (text, status)
        if callable(self.presence_callback):
            try:
                self.presence_callback(text, status)
            except Exception as exc:
                self.logger.warning("presence callback failed: %s", exc)

    def _sync_panel(self, res: dict) -> None:
        channel_id, message_id = self.state.get_status_panel()
        if not channel_id or not message_id:
            return
        try:
            self.api.edit_message(channel_id, message_id, build_status_panel_body(res, self.state, self.config))
        except DiscordApiError as exc:
            if exc.status == 404:
                self.logger.warning("status panel message 404; clearing panel binding")
                self.state.clear_status_panel()
            else:
                self.logger.warning("status panel edit failed: %s", exc)
        except Exception as exc:
            self.logger.warning("status panel edit failed: %s", exc)

    def _maybe_pop_alert(self, res: dict, now: float | None) -> None:
        if not res.get("online"):
            return
        feed_ch = self.state.get_channel("feed")
        if not feed_ch:
            return
        data = res.get("data") or {}
        human_count = int(data.get("humanCount") or 0)
        threshold, _cooldown = self.state.get_pop_alert_config()
        if self.state.should_send_pop_alert(human_count, self._was_above_threshold, now=now):
            pop_role = self.state.get_role("pop_alert") or getattr(self.config, "pop_alert_role_id", "")
            embed = {
                "title": "Server is popping!",
                "description": f"{human_count}/{int(data.get('maxPlayers') or 0)} real humans online on **{sanitize_discord_text(data.get('mapName') or 'unknown', 64)}**.",
                "color": 0x2ECC71,
            }
            payload: dict = {"embeds": [embed], "allowed_mentions": {"parse": []}}
            if pop_role:
                payload["content"] = f"<@&{pop_role}>"
                payload["allowed_mentions"] = {"roles": [pop_role]}
            try:
                self.api.create_message(feed_ch, payload)
                self.state.mark_pop_alert_sent(now=now)
            except DiscordApiError as exc:
                self.logger.warning("pop alert post failed: %s", exc)
        self._was_above_threshold = human_count >= threshold

    def sync_once(self, now: float | None = None) -> bool:
        """Run one sync iteration; returns True on success."""
        res = read_server_state(resolve_server_state_path(self.config), now=now)
        self._push_presence(res)
        self._sync_panel(res)
        self._maybe_pop_alert(res, now)
        return True

    def start(self) -> None:
        super().start(lambda: self._run_loop(self.sync_once))


class OutboxWorker(_LoopWorker):
    """Drains the HLDS webhook-bridge outbox into Discord channel messages."""

    def __init__(
        self,
        config,
        state: BotState,
        api,
        logger=None,
        poll_interval: float = 2.0,
        heartbeat_callback=None,
        dead_letter_warn_interval: float = DEAD_LETTER_WARN_INTERVAL_SEC,
    ):
        super().__init__(logger, poll_interval)
        self._thread_name = "reze-outbox-worker"
        self.config = config
        self.state = state
        self.api = api
        self.sent_count = 0
        self.heartbeat_callback = heartbeat_callback
        self._dead_letter_warn_interval = max(0.0, float(dead_letter_warn_interval))
        self._last_dead_letter_count = 0
        self._last_dead_letter_warn_at: float | None = None

    # -- dead-letter quarantine -------------------------------------------

    @staticmethod
    def _dead_letter_dir(outbox_dir: str) -> str:
        return os.path.join(os.path.dirname(outbox_dir), "dead_letter")

    def _check_dead_letter_growth(self, dl_dir: str, now: float | None = None) -> int:
        count = count_dead_letter_files(dl_dir)
        ts = time.time() if now is None else float(now)
        if count > 0 and count > self._last_dead_letter_count:
            if (
                self._last_dead_letter_warn_at is None
                or (ts - self._last_dead_letter_warn_at) >= self._dead_letter_warn_interval
            ):
                self.logger.warning(
                    "dead_letter queue grew (%d -> %d files) in %s",
                    self._last_dead_letter_count,
                    count,
                    dl_dir,
                )
                self._last_dead_letter_warn_at = ts
        self._last_dead_letter_count = count
        return count

    def _move_to_dead_letter(self, src_path: str, outbox_dir: str, orig_name: str = "") -> None:
        dl_dir = self._dead_letter_dir(outbox_dir)
        base_name = os.path.basename(orig_name) if orig_name else os.path.basename(src_path)
        try:
            os.makedirs(dl_dir, exist_ok=True)
            dst = os.path.join(dl_dir, base_name)
            if os.path.exists(dst):
                dst = os.path.join(dl_dir, f"{os.getpid()}.{time.time_ns()}.{base_name}")
            os.replace(src_path, dst)
            self._prune_dead_letter(dl_dir)
            self._check_dead_letter_growth(dl_dir)
        except OSError as exc:
            self.logger.error(
                "dead-letter move failed for %s: %s; retaining file for retry/operator inspection",
                src_path,
                exc,
            )

    def _prune_dead_letter(self, dl_dir: str) -> None:
        evicted = 0
        try:
            names = [n for n in os.listdir(dl_dir) if os.path.isfile(os.path.join(dl_dir, n))]
            names.sort(key=lambda n: os.path.getmtime(os.path.join(dl_dir, n)))
            while len(names) > MAX_DEAD_LETTER_FILES:
                os.unlink(os.path.join(dl_dir, names.pop(0)))
                evicted += 1
        except OSError as exc:
            self.logger.warning("dead-letter prune failed in %s: %s", dl_dir, exc)
        if evicted > 0:
            self.logger.warning(
                "dead_letter queue exceeded cap (%d); evicted %d oldest file(s) from %s",
                MAX_DEAD_LETTER_FILES,
                evicted,
                dl_dir,
            )

    # -- routing ------------------------------------------------------------

    def _target_channel(self, event_type: str) -> str:
        if event_type == "player_report":
            return self.state.get_channel("reports") or self.state.get_channel("modlog") or self.state.get_channel("feed")
        if event_type == "admin_alert":
            return self.state.get_channel("modlog") or self.state.get_channel("reports") or self.state.get_channel("feed")
        return self.state.get_channel("feed")

    def _generic_body(self, event: dict, event_type: str) -> dict:
        try:
            color = int(event.get("color") or 0x3498DB)
        except (TypeError, ValueError):
            color = 0x3498DB
        embed: dict = {
            "title": _safe(event.get("title"), f"ReZE: {event_type}", 256),
            "color": color,
        }
        description = str(event.get("description") or "").strip()
        if description:
            embed["description"] = description[:4096]
        fields = event.get("fields")
        if isinstance(fields, list) and fields:
            embed["fields"] = [f for f in fields if isinstance(f, dict)][:25]
        footer = event.get("footer")
        if isinstance(footer, dict) and footer.get("text"):
            embed["footer"] = {"text": str(footer["text"])[:2048]}
        timestamp = str(event.get("timestamp") or "").strip()
        if timestamp:
            embed["timestamp"] = timestamp
        return {"embeds": [embed], "allowed_mentions": {"parse": []}}

    def _prepare_report(self, event: dict, now: float | None):
        meta = event.get("reportMeta")
        if not isinstance(meta, dict):
            meta = {}
        report_id = str(meta.get("reportId") or "").strip() or secrets.token_hex(6)
        repeat_count = self.state.record_offender_hit(
            [meta.get("suspectHwid"), meta.get("suspectAuthId"), meta.get("suspectName")], now=now
        )
        history = meta.get("history") if isinstance(meta.get("history"), list) else []
        record = {
            "reportId": report_id,
            "suspectName": str(meta.get("suspectName") or ""),
            "suspectSlot": meta.get("suspectSlot"),
            "suspectAuthId": str(meta.get("suspectAuthId") or ""),
            "suspectVerified": bool(meta.get("suspectVerified")),
            "suspectHwid": str(meta.get("suspectHwid") or ""),
            "reporterName": str(meta.get("reporterName") or ""),
            "mapName": str(meta.get("mapName") or event.get("mapName") or ""),
            "round": meta.get("round"),
            "reason": str(meta.get("reason") or ""),
            "status": "open",
            "claimedBy": "",
            "resolvedBy": "",
            "resolutionAction": "",
            "resolutionReason": "",
            "history": history,
            "repeatCount": repeat_count,
            "createdAt": str(event.get("timestamp") or ""),
        }
        self.state.save_report(report_id, record)
        return report_id, record, repeat_count

    # -- per-file processing -------------------------------------------------

    def _deliver(self, target: str, body: dict) -> dict:
        """POST with bounded retries; returns the response dict."""
        attempts = 0
        while True:
            try:
                return self.api.create_message(target, body)
            except DiscordApiError as exc:
                status = exc.status
                if 400 <= status < 500 and status not in (408, 429):
                    raise  # permanent client error: dead-letter immediately
                attempts += 1
                if attempts > MAX_RETRIES:
                    raise
                self.logger.warning("transient API error %s; retry %d/%d", status, attempts, MAX_RETRIES)
                self._stop.wait(min(2.0 * attempts, 8.0))

    def _notify_subscribers(self, event: dict, event_type: str, now: float | None) -> None:
        feed_ch = self.state.get_channel("feed")
        if not feed_ch:
            return
        try:
            if event_type == "map_start":
                subs = self.state.get_map_subscribers(str(event.get("mapName") or ""), now=now)
                if subs:
                    map_name = sanitize_discord_text(event.get("mapName") or "", 64)
                    self.api.create_message(feed_ch, {
                        "content": f"Map **{map_name}** just started! " + " ".join(f"<@{u}>" for u in subs),
                        "allowed_mentions": {"users": subs},
                    })
            elif event_type == "happy_hour":
                subs = self.state.get_happy_hour_subscribers(now=now)
                if subs:
                    self.api.create_message(feed_ch, {
                        "content": "**Happy Hour** is active! " + " ".join(f"<@{u}>" for u in subs),
                        "allowed_mentions": {"users": subs},
                    })
        except DiscordApiError as exc:
            self.logger.warning("subscriber ping failed: %s", exc)

    def _process_file(self, outbox_dir: str, file_path: str, now: float | None) -> bool:
        orig_name = os.path.basename(file_path)
        inflight_path = os.path.join(outbox_dir, f".inflight.{os.getpid()}.{id(self)}.{orig_name}")
        try:
            os.replace(file_path, inflight_path)  # atomic claim; fails if another worker took it
        except OSError:
            return False

        try:
            with open(inflight_path, "rb") as fh:
                raw = fh.read(MAX_OUTBOX_FILE_BYTES + 1)
            if len(raw) > MAX_OUTBOX_FILE_BYTES:
                raise ValueError("file exceeds MAX_OUTBOX_FILE_BYTES")
            event = json.loads(raw.decode("utf-8"))
            if not isinstance(event, dict):
                raise ValueError("outbox event is not a JSON object")
        except (OSError, ValueError) as exc:
            self.logger.warning("invalid outbox file %s: %s; dead-lettering", file_path, exc)
            self._move_to_dead_letter(inflight_path, outbox_dir, orig_name)
            return False

        event_type = str(event.get("eventType") or "").strip().lower()
        target = self._target_channel(event_type)
        if not target:
            try:
                os.replace(inflight_path, file_path)  # restore so the event is not lost
            except OSError:
                pass
            return False

        report_id = ""
        if event_type == "player_report":
            report_id, record, repeat_count = self._prepare_report(event, now)
            body = build_report_message_body(event, record, repeat_count)
        else:
            body = self._generic_body(event, event_type)

        try:
            resp = self._deliver(target, body)
        except DiscordApiError as exc:
            self.logger.warning("delivery of %s failed permanently (status=%s); dead-lettering", file_path, exc.status)
            self._move_to_dead_letter(inflight_path, outbox_dir, orig_name)
            return False

        try:
            os.unlink(inflight_path)
        except OSError:
            pass
        self.sent_count += 1
        if report_id:
            self.state.update_report(report_id, channelId=target, messageId=str(resp.get("id") or ""))
        self._notify_subscribers(event, event_type, now)
        return True

    def poll_once(self, now: float | None = None) -> int:
        """Process all claimable outbox files once; returns number delivered."""
        outbox_dir = resolve_outbox_dir(self.config)
        dl_count = self._check_dead_letter_growth(self._dead_letter_dir(outbox_dir), now=now)
        if callable(self.heartbeat_callback):
            try:
                self.heartbeat_callback(dl_count)
            except Exception as exc:
                self.logger.warning("heartbeat callback failed: %s", exc)
        if not self.state.has_any_notification_channel():
            return 0
        if not os.path.isdir(outbox_dir):
            return 0
        try:
            names = sorted(os.listdir(outbox_dir))
        except OSError as exc:
            self.logger.warning("cannot list outbox dir %s: %s", outbox_dir, exc)
            return 0
        sent = 0
        for name in names:
            if self._stop.is_set():
                break
            if not name.endswith(".json") or name.startswith("."):
                continue
            file_path = os.path.join(outbox_dir, name)
            if os.path.islink(file_path) or not os.path.isfile(file_path):
                continue
            if self._process_file(outbox_dir, file_path, now=now):
                sent += 1
        return sent

    def start(self) -> None:
        super().start(lambda: self._run_loop(self.poll_once))

"""Discord Gateway runner and CLI entrypoint for the ReZE companion bot."""

from __future__ import annotations

import argparse
from concurrent.futures import ThreadPoolExecutor
import json
import logging
import os
import random
import signal
import sys
import threading
import time
import urllib.parse

_SCRIPTS_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
_FASTDL_DIR = os.path.join(_SCRIPTS_DIR, "fastdl")
if _FASTDL_DIR not in sys.path:
    sys.path.insert(0, _FASTDL_DIR)

from fastdl_process import (  # noqa: E402
    _SecureRotatingFileHandler,
    _write_pid_file,
    daemonize,
)

from bridge import DiscordLinkBridge  # noqa: E402
from commands import GUILD_COMMANDS, InteractionRouter  # noqa: E402
from config import (  # noqa: E402
    ConfigError,
    load_bot_config,
    redact_bot_token,
    resolve_outbox_dir,
    resolve_state_path,
    validate_gateway_url,
)
from discord_api import DiscordApiError, DiscordRestClient  # noqa: E402
from state import BotState  # noqa: E402
from workers import (  # noqa: E402
    OutboxWorker,
    StatusSyncWorker,
    count_dead_letter_files,
    write_heartbeat_file,
)
from ws_client import StdlibWebSocket, WebSocketClosed, WebSocketError  # noqa: E402

_LOG = logging.getLogger("reze-discord-bot")

OP_DISPATCH = 0
OP_HEARTBEAT = 1
OP_IDENTIFY = 2
OP_RESUME = 6
OP_RECONNECT = 7
OP_INVALID_SESSION = 9
OP_HELLO = 10
OP_HEARTBEAT_ACK = 11

INTENT_GUILDS = 1
INTENT_GUILD_MEMBERS = 1 << 1

FATAL_CLOSE_AUTH_FAILED = 4004
CLOSE_DISALLOWED_INTENTS = 4014


def configure_bot_logging(log_file: str) -> None:
    """Configure owner-only (0600) rotating logging for the Discord bot."""
    if not _LOG.handlers:
        if log_file:
            log_path = os.path.abspath(log_file)
            log_dir = os.path.dirname(log_path)
            if log_dir:
                os.makedirs(log_dir, exist_ok=True)
            handler = _SecureRotatingFileHandler(
                log_path, maxBytes=5 * 1024 * 1024, backupCount=3
            )
            try:
                os.chmod(log_path, 0o600)
            except OSError:
                pass
        else:
            handler = logging.StreamHandler(sys.stderr)
        handler.setFormatter(logging.Formatter("%(asctime)s [%(levelname)s] %(message)s"))
        _LOG.addHandler(handler)
    _LOG.setLevel(logging.INFO)
    _LOG.propagate = False


class DiscordBotRunner:
    """Persistent outbound Gateway session dispatching interactions to HLDS."""

    def __init__(
        self,
        config,
        api: DiscordRestClient | None = None,
        bridge: DiscordLinkBridge | None = None,
        router: InteractionRouter | None = None,
        ws_factory=None,
        logger=None,
        state: BotState | None = None,
        enable_workers: bool = True,
    ):
        self.config = config
        self.api = api or DiscordRestClient(config.bot_token, api_base=config.api_base)
        self.bridge = bridge or DiscordLinkBridge(config.cstrike_dir)
        self.logger = logger or _LOG
        self.state = state or BotState(resolve_state_path(config), guild_id=config.guild_id)
        self.router = router or InteractionRouter(config, self.bridge, self.api, logger=self.logger, state=self.state)
        self.ws_factory = ws_factory or (lambda: StdlibWebSocket())

        self.stop_event = threading.Event()
        self.seq = None
        self.session_id = ""
        self.resume_gateway_url = ""
        self.application_id = ""
        self.bot_user_id = ""
        self.commands_synced = False
        self._last_command_sync_at = 0.0
        self._command_sync_lock = threading.Lock()
        self.intents = INTENT_GUILDS | (
            INTENT_GUILD_MEMBERS if (config.auto_unlink_on_leave or config.role_flag_map) else 0
        )
        self._active_ws = None
        self._heartbeat_ack = True
        self._ws_send_lock = threading.Lock()
        self.enable_workers = bool(enable_workers)
        self._ready_at = 0.0
        self._workers_started = False
        self._gateway_connected = False
        self._heartbeat_lock = threading.Lock()
        self._last_worker_heartbeat_at = 0.0
        bot_dir = getattr(config, "bot_dir", "")
        self.heartbeat_path = os.path.join(bot_dir, "heartbeat.json") if bot_dir else ""
        self.status_worker = StatusSyncWorker(
            self.config, self.state, self.api, presence_callback=self.update_presence, logger=self.logger
        )
        self.outbox_worker = OutboxWorker(
            self.config,
            self.state,
            self.api,
            logger=self.logger,
            heartbeat_callback=self._on_worker_heartbeat,
        )

    def _dead_letter_dir(self) -> str:
        return os.path.join(os.path.dirname(resolve_outbox_dir(self.config)), "dead_letter")

    def write_heartbeat(
        self,
        gateway_connected: bool | None = None,
        dead_letter_count: int | None = None,
    ) -> bool:
        with self._heartbeat_lock:
            if gateway_connected is not None:
                self._gateway_connected = bool(gateway_connected)
            connected = self._gateway_connected
        if not self.heartbeat_path:
            return False
        dl_count = (
            count_dead_letter_files(self._dead_letter_dir())
            if dead_letter_count is None
            else dead_letter_count
        )
        return write_heartbeat_file(
            self.heartbeat_path,
            gateway_connected=connected,
            dead_letter_count=dl_count,
        )

    def _on_worker_heartbeat(self, dead_letter_count: int) -> None:
        now = time.monotonic()
        if (now - self._last_worker_heartbeat_at) < 10.0:
            return
        self._last_worker_heartbeat_at = now
        self.write_heartbeat(dead_letter_count=dead_letter_count)

    def _ws_send_json(self, ws, payload: dict) -> None:
        with self._ws_send_lock:
            ws.send_json(payload)

    def update_presence(self, activity_text: str, status: str = "online") -> None:
        ws = self._active_ws
        if ws is None or not self.session_id:
            return
        if time.monotonic() - self._ready_at < 0.5:
            return
        try:
            self._ws_send_json(ws, {
                "op": 3,
                "d": {
                    "since": None,
                    "activities": [{"name": str(activity_text)[:128], "type": 3}],
                    "status": status,
                    "afk": False,
                },
            })
        except (OSError, WebSocketError):
            pass

    def _start_workers_once(self) -> None:
        if self._workers_started or not self.enable_workers:
            return
        self._workers_started = True
        self._ready_at = time.monotonic()
        self.outbox_worker.start()
        self.status_worker.start()

    def stop(self) -> None:
        self.stop_event.set()
        ws = self._active_ws
        if ws is not None:
            try:
                ws.close()
            except OSError:
                pass

    def _allow_localhost_gateway(self) -> bool:
        try:
            host = (urllib.parse.urlsplit(self.config.api_base).hostname or "").lower()
        except ValueError:
            host = ""
        return host in ("localhost", "127.0.0.1", "::1")

    def _gateway_url(self) -> str:
        if self.resume_gateway_url and self.session_id:
            base = self.resume_gateway_url
        else:
            info = self.api.get_gateway_bot()
            base = str(info.get("url") or "wss://gateway.discord.gg")
        if "?" in base:
            url = f"{base}&v=10&encoding=json"
        else:
            url = f"{base.rstrip('/')}/?v=10&encoding=json"
        if not validate_gateway_url(url, allow_localhost=self._allow_localhost_gateway()):
            self.resume_gateway_url = ""
            raise WebSocketError(f"Refusing untrusted Discord Gateway URL: {url!r}")
        return url

    def _sync_commands_once(self, force: bool = False) -> None:
        with self._command_sync_lock:
            if not self.application_id:
                return
            if not force and self.commands_synced:
                return
            if force and self.commands_synced and (time.monotonic() - self._last_command_sync_at) < 15.0:
                return
            try:
                synced = self.api.sync_guild_commands(
                    self.application_id, self.config.guild_id, GUILD_COMMANDS
                )
                self.commands_synced = True
                self._last_command_sync_at = time.monotonic()
                self.logger.info(
                    "Synced %d guild slash commands for guild %s",
                    len(synced) if isinstance(synced, list) and synced else len(GUILD_COMMANDS),
                    self.config.guild_id,
                )
            except DiscordApiError as exc:
                self.logger.warning(
                    "Guild slash command sync failed: %s",
                    redact_bot_token(str(exc), self.config.bot_token),
                )

    def _send_identify_or_resume(self, ws) -> None:
        if self.session_id and self.seq is not None:
            self._ws_send_json(ws, {
                "op": OP_RESUME,
                "d": {
                    "token": self.config.bot_token,
                    "session_id": self.session_id,
                    "seq": self.seq,
                },
            })
            return
        self._ws_send_json(ws, {
            "op": OP_IDENTIFY,
            "d": {
                "token": self.config.bot_token,
                "intents": self.intents,
                "properties": {
                    "os": sys.platform,
                    "browser": "reze-discord-bot",
                    "device": "reze-discord-bot",
                },
            },
        })

    def _handle_dispatch(self, event_name: str, data: dict, executor: ThreadPoolExecutor) -> None:
        if event_name == "READY":
            self.session_id = str(data.get("session_id") or "")
            self.resume_gateway_url = str(data.get("resume_gateway_url") or "")
            app = data.get("application") if isinstance(data.get("application"), dict) else {}
            user = data.get("user") if isinstance(data.get("user"), dict) else {}
            self.application_id = str(app.get("id") or user.get("id") or "")
            self.bot_user_id = str(user.get("id") or "")
            router = self.router
            if router is not None:
                if hasattr(router, "application_id"):
                    router.application_id = self.application_id
                if hasattr(router, "bot_user_id"):
                    router.bot_user_id = self.bot_user_id
            self._sync_commands_once()
            self._start_workers_once()
            self.write_heartbeat(gateway_connected=True)
        elif event_name == "GUILD_DELETE":
            if str(data.get("id") or "").strip() == self.config.guild_id and not data.get("unavailable"):
                with self._command_sync_lock:
                    self.commands_synced = False
                    self._last_command_sync_at = 0.0
        elif event_name == "GUILD_CREATE":
            if str(data.get("id") or "").strip() == self.config.guild_id and self.application_id:
                executor.submit(self._sync_commands_once, True)
        elif event_name == "INTERACTION_CREATE":
            def _run():
                try:
                    self.router.dispatch_and_respond(data)
                except Exception as exc:
                    self.logger.error(
                        "Unhandled error processing interaction: %s",
                        redact_bot_token(str(exc), self.config.bot_token),
                    )
            executor.submit(_run)
        elif event_name == "GUILD_MEMBER_UPDATE":
            executor.submit(self.router.handle_member_update, data)
        elif event_name == "GUILD_MEMBER_REMOVE":
            executor.submit(self.router.handle_member_remove, data)

    def run_once(self, executor: ThreadPoolExecutor) -> None:
        url = self._gateway_url()
        ws = self.ws_factory()
        self._active_ws = ws
        hb_stop = threading.Event()
        hb_thread = None

        try:
            ws.connect(url, timeout=15.0)
            hello_raw = ws.recv_text(timeout=15.0)
            if not hello_raw:
                raise WebSocketError("Did not receive Discord Gateway HELLO")
            hello = json.loads(hello_raw)
            if hello.get("op") != OP_HELLO:
                raise WebSocketError(f"Expected OP 10 HELLO, got op={hello.get('op')}")

            interval_ms = int((hello.get("d") or {}).get("heartbeat_interval", 41250))
            interval_sec = max(0.05, interval_ms / 1000.0)
            self._heartbeat_ack = True

            def _heartbeat_loop():
                first_wait = min(interval_sec, max(0.02, interval_sec * random.uniform(0.1, 0.5)))
                if hb_stop.wait(first_wait):
                    return
                while not hb_stop.is_set() and not self.stop_event.is_set():
                    if not self._heartbeat_ack:
                        self.logger.warning("Discord Gateway heartbeat ACK missed; reconnecting")
                        ws.close()
                        return
                    self._heartbeat_ack = False
                    try:
                        self._ws_send_json(ws, {"op": OP_HEARTBEAT, "d": self.seq})
                        self.write_heartbeat(gateway_connected=True)
                    except OSError:
                        return
                    if hb_stop.wait(interval_sec):
                        return

            hb_thread = threading.Thread(target=_heartbeat_loop, daemon=True)
            hb_thread.start()
            self._send_identify_or_resume(ws)

            while not self.stop_event.is_set():
                raw = ws.recv_text(timeout=max(0.5, min(2.0, interval_sec * 2)))
                if raw is None:
                    continue
                frame = json.loads(raw)
                op = frame.get("op")
                s = frame.get("s")
                if s is not None:
                    self.seq = s

                if op == OP_DISPATCH:
                    self._handle_dispatch(
                        str(frame.get("t") or ""),
                        frame.get("d") if isinstance(frame.get("d"), dict) else {},
                        executor,
                    )
                elif op == OP_HEARTBEAT_ACK:
                    self._heartbeat_ack = True
                    self.write_heartbeat(gateway_connected=True)
                elif op == OP_HEARTBEAT:
                    self._ws_send_json(ws, {"op": OP_HEARTBEAT, "d": self.seq})
                elif op == OP_RECONNECT:
                    self.logger.info("Discord requested Gateway reconnect")
                    break
                elif op == OP_INVALID_SESSION:
                    resumable = bool(frame.get("d"))
                    if not resumable:
                        self.session_id = ""
                        self.seq = None
                    break
        finally:
            hb_stop.set()
            if hb_thread is not None:
                hb_thread.join(timeout=1.0)
            ws.close()
            self._active_ws = None
            self.write_heartbeat(gateway_connected=False)

    def run_forever(self, max_sessions: int | None = None) -> int:
        backoff = 1.0
        sessions = 0
        try:
            with ThreadPoolExecutor(max_workers=4, thread_name_prefix="reze-discord") as executor:
                while not self.stop_event.is_set():
                    if max_sessions is not None and sessions >= max_sessions:
                        return 0
                    sessions += 1
                    try:
                        self.run_once(executor)
                        backoff = 1.0
                    except WebSocketClosed as exc:
                        if exc.code == FATAL_CLOSE_AUTH_FAILED:
                            self.logger.error("Discord rejected bot token (close 4004); exiting.")
                            return 1
                        if exc.code == CLOSE_DISALLOWED_INTENTS and (self.intents & INTENT_GUILD_MEMBERS):
                            self.logger.warning(
                                "Discord disallowed Server Members intent (close 4014). "
                                "Falling back to guild-only intents (auto_unlink_on_leave disabled); "
                                "enable Server Members Intent in the Discord Developer Portal to use it."
                            )
                            self.intents = INTENT_GUILDS
                            self.session_id = ""
                            self.seq = None
                            continue
                        self.session_id = ""
                        self.seq = None
                        if self.stop_event.is_set():
                            break
                        self.logger.warning("Gateway closed (%s): %s", exc.code, exc.reason)
                    except (WebSocketError, DiscordApiError, OSError, ValueError) as exc:
                        if self.stop_event.is_set():
                            break
                        self.logger.warning(
                            "Discord Gateway error: %s",
                            redact_bot_token(str(exc), self.config.bot_token),
                        )
                    if not self.stop_event.is_set() and (max_sessions is None or sessions < max_sessions):
                        self.stop_event.wait(backoff)
                        backoff = min(60.0, backoff * 2.0)
        finally:
            self.status_worker.stop()
            self.outbox_worker.stop()
        return 0


def parse_args(argv=None):
    parser = argparse.ArgumentParser(
        description="ReZE zero-dependency Discord companion bot."
    )
    parser.add_argument("--cstrike-dir", default=None, help="Path to hlds/cstrike")
    parser.add_argument("--daemon", action="store_true", help="Fork to background")
    parser.add_argument("--pid-file", default=None, help="Write daemon PID file")
    parser.add_argument("--log-file", default=None, help="Write owner-only log file")
    parser.add_argument(
        "--check-config",
        action="store_true",
        help="Validate bot configuration/secrets and exit without connecting",
    )
    return parser.parse_args(argv)


def main(argv=None) -> int:
    args = parse_args(argv)
    try:
        config = load_bot_config(cstrike_dir=args.cstrike_dir)
    except ConfigError as exc:
        print(f"[discord-bot] ERROR: {exc}", file=sys.stderr)
        return 2

    if args.check_config:
        return 0

    if args.daemon:
        daemonize(args.pid_file, args.log_file)
    elif args.pid_file:
        _write_pid_file(args.pid_file, os.getpid())

    configure_bot_logging(args.log_file)
    runner = DiscordBotRunner(config)

    def _on_signal(_signum, _frame):
        runner.stop()

    signal.signal(signal.SIGTERM, _on_signal)
    signal.signal(signal.SIGINT, _on_signal)

    _LOG.info(
        "Starting ReZE Discord companion bot for guild %s (auto_unlink_on_leave=%s)",
        config.guild_id,
        config.auto_unlink_on_leave,
    )
    return runner.run_forever()

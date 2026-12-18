# ADR 0003: Use Atomic File-Based IPC Bridges Between HLDS and Sidecars

- **Status:** Accepted
- **Date:** 2026-12-18

## Context

ReZE operates two Python companion sidecars alongside HLDS:
1. **FastDL sidecar (`scripts/fastdl/`):** Serves read-only `/cstrike/` assets, `/rpg` web UI, `/healthz`, `/readyz`, loopback-only `/metrics`, and optional webhook delivery.
2. **Discord companion bot (`scripts/discord_bot/`):** Posts `#server-feed` / `#staff-reports` / `#mod-log` events, updates live server status panels, redeems `/linkdiscord` codes, and executes staff `/mod` commands.

Traditional socket/HTTP/RCON IPC would force HLDS or the sidecars to expose extra listening ports, distribute `rcon_password` across processes, add blocking network calls on the `1000 Hz` GoldSrc game thread, and introduce external auth/TLS configuration for local loopback traffic.

## Decision

Use **atomic file-based outbox/inbox/snapshot IPC** inside `hlds/cstrike/addons/reze/data/`, requiring zero inbound ports and zero RCON credential sharing:

- **Event outbox (`webhook_bridge/outbox/` → `dead_letter/`):** HLDS writes bounded JSON event files (`MAX_OUTBOX_FILE_BYTES = 64 KiB`). Either the Discord bot `OutboxWorker` (`scripts/discord_bot/workers.py`) or FastDL webhook worker (`scripts/fastdl/fastdl_webhooks.py`) processes them, retries transient failures up to `MAX_RETRIES = 3` (honoring `Retry-After` capped at `60s`), and quarantines permanent/malformed/oversized failures in `dead_letter/` (capped at `MAX_DEAD_LETTER_FILES = 200`, oldest pruned first).
- **Command/link RPC inbox (`discord_links_inbox/`):** Sidecars write `.tmp_<pid>_<id>` files with mode `0600`, atomically rename via `os.replace` to `req_<id>.json` (capped at `DEFAULT_MAX_PENDING_REQUESTS = 64`), and poll for `res_<id>.json` replies (or `noReply: true` fire-and-forget). See [`scripts/discord_bot/bridge.py`](../../scripts/discord_bot/bridge.py).
- **Status snapshots (`discord_server_state.json` & bot heartbeat):** HLDS publishes server state snapshots read by FastDL `/readyz` and `/metrics` and by the Discord bot. The bot writes an owner-only `0600` heartbeat JSON atomically (`tmp` + `chmod 0600` + `os.replace`) checked by `./scripts/discord-bot.sh status`.
- **Filesystem hardening:** Bridge directories use `0700` permissions; C++ writers in [`native/src/js/storage.cpp`](../../native/src/js/storage.cpp) and [`native/src/js_bindings/server.cpp`](../../native/src/js_bindings/server.cpp) open `.tmp` files with `O_WRONLY | O_CREAT | O_TRUNC | O_NOFOLLOW` and mode `0600`; FastDL serves files with `O_NOFOLLOW` and rejects symlinks.

## Consequences

- **Positive:** Zero RCON password exposure, no extra local TCP/UDP listeners, non-blocking HLDS execution, crash-safe atomic visibility via rename, built-in dead-letter quarantine for inspect-and-replay debugging ([dead-letter-spike.md](../runbooks/dead-letter-spike.md)), and zero third-party IPC dependencies.
- **Negative / Trade-offs:** Polling adds modest RPC latency (`50 ms` default poll interval in `DiscordLinkBridge`, `2.4 s` timeout), and sidecars must share the same filesystem mount/namespace as `hlds/cstrike/addons/reze/data/`.
- **Operational requirement:** Keep `data/` directories owner-only (`0700`/`0600`), monitor `reze_discord_dead_letter_count` and heartbeat freshness, and never symlink files inside bridge directories.

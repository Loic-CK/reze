# Runbook: Discord Dead-Letter Spike / Stale Bot Heartbeat

Use this runbook when `scripts/discord-bot.sh status` reports a stale heartbeat or non-zero `dead_letter/` count, `reze_discord_dead_letter_count` rises on FastDL `/metrics`, or `#server-feed` / `#staff-reports` / `#mod-log` stop receiving events.

> [!WARNING]
> **Secret redaction:** Never paste or log raw `REZE_DISCORD_BOT_TOKEN`, `REZE_DISCORD_WEBHOOK_URL`, `bot.secret.json`, or `webhook.secret.json` values. Webhook URLs contain secret tokens — redact `/api/webhooks/<id>/<token>` to `/api/webhooks/<id>/REDACTED` before sharing any diagnostic snippet.

## 1. Check Bot Status, Heartbeat, and Dead-Letter Count

```bash
./scripts/discord-bot.sh status
```

Phase 4 extends `status` to report:
- Daemon PID state (`RUNNING` / `STOPPED`)
- Heartbeat file freshness (stale warning if age exceeds `120s`, backed by an owner-only `0600` heartbeat JSON containing `updatedAt`, `gatewayConnected`, and `deadLetterCount`)
- Current `dead_letter/` file count

Check FastDL webhook/outbox counters if FastDL is running:

```bash
curl -fsS --max-time 2 http://127.0.0.1:8080/metrics | grep -E '^reze_discord_'
```

Inspect logs (both rotate internally at **5 MiB × 3 backups**, mode `0600`):

```bash
tail -n 100 hlds/cstrike/addons/reze/data/discord_bot/bot.log
tail -n 100 hlds/cstrike/addons/reze/data/fastdl/fastdl.log
```

## 2. Inspect `dead_letter/` Safely

Both the companion bot `OutboxWorker` (`scripts/discord_bot/workers.py`) and the FastDL webhook worker (`scripts/fastdl/fastdl_webhooks.py`) share the same bridge layout under `hlds/cstrike/addons/reze/data/webhook_bridge/`:
- `outbox/` — pending event JSON files (cap `64 KiB` each)
- `dead_letter/` — quarantined events after permanent failures or exhausting `MAX_RETRIES` (`3`; directory capped at `MAX_DEAD_LETTER_FILES = 200`, oldest pruned first)

List quarantined files and check counts without dumping secrets:

```bash
BRIDGE=hlds/cstrike/addons/reze/data/webhook_bridge
ls -lt "$BRIDGE/dead_letter" | head -n 30
find "$BRIDGE/dead_letter" -maxdepth 1 -type f | wc -l
```

Inspect event metadata (`type` / keys / size) on a sample file:

```bash
python3 - <<'PY' "$BRIDGE/dead_letter/<event.json>"
import json, sys
data = json.load(open(sys.argv[1], encoding="utf-8"))
print("keys:", sorted(data.keys()), "type:", data.get("type") or data.get("event"))
PY
```

## 3. Common Root Causes

- **Discord HTTP `429` rate limits:** Outbox bursts hit Discord per-channel or webhook limits (`Retry-After`, clamped up to `60s` in `fastdl_webhooks.py`). Verify no addon loop or reload storm is spamming `admin_alert` or feed events.
- **Invalid/revoked webhook URL or deleted channel:** Look for `Permanent Discord webhook HTTP 404/401/403` in `fastdl.log` or API errors in `bot.log`.
  - For bot mode, verify `/setup status` bindings in Discord and confirm the bot still has **View Channel**, **Send Messages**, **Embed Links**, and **Read Message History**.
  - For webhook-only mode, verify `REZE_DISCORD_WEBHOOK_URL` or `webhook.secret.json` points to an active HTTPS Discord webhook.
- **Auth / Gateway disconnect (`4004` / `4014`):** `bot.log` reports fatal close code `4004` (invalid token) or `4014` (missing **Server Members Intent** when `auto_unlink_on_leave` or `role_flag_map` is enabled). Fix the token/intent in the Discord Developer Portal or `bot.secret.json`, then restart `./scripts/discord-bot.sh restart`.
- **Malformed or oversized outbox JSON (`> 64 KiB`):** Logged explicitly as malformed/oversized or non-object before quarantine; fix the producer script before replaying.
- **Stale heartbeat with running PID:** Restart with `./scripts/discord-bot.sh restart` and monitor `bot.log` for Gateway reconnect/heartbeat ACK messages.

## 4. Replay or Prune `dead_letter/`

Fix the underlying delivery failure **before** replaying, and test with a single file first:

```bash
BRIDGE=hlds/cstrike/addons/reze/data/webhook_bridge

# Replay one valid event atomically back into outbox/
mv "$BRIDGE/dead_letter/<event.json>" "$BRIDGE/outbox/<event.json>"

# Wait a few seconds and confirm outbox drains and dead_letter/ does not grow
ls -la "$BRIDGE/outbox" "$BRIDGE/dead_letter" | head -n 40
```

To prune expired or known-bad files after confirming they are not needed:

```bash
# Inspect first; delete only files older than 7 days
find "$BRIDGE/dead_letter" -maxdepth 1 -type f -mtime +7 -print
find "$BRIDGE/dead_letter" -maxdepth 1 -type f -mtime +7 -delete
```

## 5. Verify Recovery

- `./scripts/discord-bot.sh status` reports `RUNNING`, fresh heartbeat (`< 120s`), and stable/zero `dead_letter/` count.
- Confirm `reze_discord_outbox_pending` drains to `0` and `reze_discord_dead_letter_count` stops increasing.
- Remember to test config changes with `python3 scripts/discord_bot.py --check-config` before restarting if credentials or paths changed.

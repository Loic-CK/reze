# Runbook: FastDL Outage or Degraded Readiness

Use this runbook when clients fall back to slow in-game downloads, `/rpg` or `/api/rpg/*` returns errors, `reze-healthcheck` fails on FastDL, or `/readyz` returns `503`.

## 1. Check Status, Health, Readiness, and Metrics

```bash
./scripts/fastdl.sh status

# Liveness (returns plain text "ok" when HTTP server answers)
curl -fsS --max-time 2 http://127.0.0.1:8080/healthz

# Readiness (snapshot-age-aware; returns 503 JSON when an existing snapshot is stale)
curl -sS -i --max-time 2 http://127.0.0.1:8080/readyz

# Prometheus metrics (loopback-only; non-loopback clients receive HTTP 403)
curl -fsS --max-time 2 http://127.0.0.1:8080/metrics
```

If FastDL fell back off `8080`, check the recorded port file first:

```bash
cat hlds/cstrike/addons/reze/data/fastdl/fastdl.port
```

Substitute that port in the `curl` commands above. Key `/metrics` series exposed by FastDL:
- `reze_fastdl_up`
- `reze_hlds_snapshot_age_seconds`
- `reze_hlds_players` / `reze_hlds_max_players`
- `reze_discord_dead_letter_count` / `reze_discord_outbox_pending`

## 2. Inspect Runtime Files and Logs

FastDL stores owner-only runtime state under `hlds/cstrike/addons/reze/data/fastdl/` (mode `0700` dir, `0600` files):
- `fastdl.pid` — daemon PID (verified against `fastdl.py` cmdline)
- `fastdl.sha256` — hash of `fastdl.py`, `scripts/fastdl/*.py`, bind, port, and public URL
- `fastdl.port` — active listening port (used by `start.sh` and `fastdl.sh`)
- `fastdl.log` — internally rotated at **5 MiB × 3 backups** (`0600`)

```bash
tail -n 100 hlds/cstrike/addons/reze/data/fastdl/fastdl.log
```

## 3. Diagnose Common Causes

| Cause | Signal | Resolution |
| --- | --- | --- |
| Daemon stopped or crashed | `fastdl.sh status` prints `STOPPED` or `DEGRADED`; `/healthz` fails | Inspect `fastdl.log`, fix the error, run `./scripts/fastdl.sh restart`. |
| Port conflict / fallback | `WARNING: default port 8080 is already in use... using fallback port <N>` | Stop the conflicting service or set explicit `FASTDL_PORT=<free-port>`. Note: `fastdl.sh` only auto-falls back (ports `+1..+20`) when `FASTDL_PORT`, `FASTDL_PUBLIC_URL`, and `FASTDL_URL` are unset. |
| Stale or missing HLDS snapshot | `/healthz` returns `ok`, `/readyz` returns `503` (`snapshot_stale` or `snapshot_absent`), `reze_hlds_snapshot_age_seconds` climbs | HLDS is stopped, hung, or not updating `addons/reze/data/discord_server_state.json`. Check HLDS with [crash-loop.md](crash-loop.md). (Set `FASTDL_REQUIRE_SNAPSHOT=0` only for standalone static-only FastDL deployments without HLDS.) |
| `sv_downloadurl` mismatch | Clients download slowly even though FastDL is healthy | Verify `start.sh` warning output and `hlds/cstrike/server.cfg` — an explicit `sv_downloadurl` (or leftover placeholder `YOUR_PUBLIC_IP_OR_HOSTNAME`) overrides auto-detection. Remember legacy CS 1.6 clients require plain `http://` for `sv_downloadurl`. |
| `/rpg` refuses connection | Public HTTP request to `/rpg` or `/api/rpg/*` denied | Expected when accessed over plaintext HTTP on non-loopback. Front FastDL with a trusted TLS reverse proxy forwarding `X-Forwarded-Proto: https` and `Host`, and configure `FASTDL_PUBLIC_URL` + `FASTDL_TRUSTED_PROXIES`. |
| Missing `curl` | `fastdl.sh start` exits with `'curl' is required for the /healthz check` | Install `curl` on the host/image and rerun `./scripts/fastdl.sh start`. |
| Rate limiting / busy (`429`) | Clients or API callers receive HTTP `429` | Check `FASTDL_MAX_CONNECTIONS_PER_IP` (default `8`) and `FASTDL_MAX_CONNECTIONS` (default `32`). |

## 4. Recover and Verify

1. Restart the sidecar cleanly (never kills HLDS):
   ```bash
   ./scripts/fastdl.sh restart
   ```
   If `fastdl.py` or `FASTDL_BIND`/`FASTDL_PORT`/`FASTDL_PUBLIC_URL` changed, `fastdl.sh start` detects the hash mismatch and restarts the stale daemon automatically.
2. Confirm recovery:
   - `./scripts/fastdl.sh status` exits `0` (`RUNNING`).
   - `/healthz` returns `ok` and `/readyz` returns `200`.
   - `curl -fsS -I http://127.0.0.1:<port>/cstrike/maps/` or a known `.bsp` asset succeeds.
3. If `start.sh` launched HLDS while FastDL was down, `sv_downloadurl` may be unset until the next HLDS restart or explicit `sv_downloadurl` console update.

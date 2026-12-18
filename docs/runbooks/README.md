# ReZE Operational Runbooks

Concise incident-response runbooks for running a ReZE HLDS server and its sidecars. General setup, Docker commands, hardening baselines, and rollback details live in [../OPERATIONS.md](../OPERATIONS.md).

> [!IMPORTANT]
> Never bind, kill, restart, or run automated test scenarios against live port `27015`. Use isolated port `27099` for automated tests and verification. Never print, paste, or commit secrets (`rcon_password`, Discord bot tokens, webhook URLs, or Cloudflare tokens).

## Quick Triage Matrix

| Symptom / Alert | First Check | Runbook |
| --- | --- | --- |
| HLDS exits repeatedly, container restarts, or `reze-healthcheck` fails | Container logs / `systemctl status` / `DEBUG=1` | [crash-loop.md](crash-loop.md) |
| FastDL `/healthz` fails, `/readyz` returns `503`, `/rpg` unreachable, or slow client downloads | `./scripts/fastdl.sh status` and `curl -sS http://127.0.0.1:8080/readyz` | [fastdl-outage.md](fastdl-outage.md) |
| Discord bot stale heartbeat, missing `#server-feed` / `#staff-reports` posts, or growing `dead_letter/` | `./scripts/discord-bot.sh status` | [dead-letter-spike.md](dead-letter-spike.md) |
| Disk growth from HLDS logs, backup verification, or data-loss recovery | `du -sh hlds/cstrike/logs` and `scripts/backup.sh verify` | [logrotate-and-backup.md](logrotate-and-backup.md) |

For config/profile schema evolution and pre-migration rules, see [../SCHEMA_MIGRATIONS.md](../SCHEMA_MIGRATIONS.md).

## Blameless Postmortem Template

Copy this template into an internal issue or incident note after resolving a player-facing outage or data-integrity event. Redact IPs, tokens, webhook URLs, and player PII before sharing.

```markdown
# Postmortem: <Short Incident Title>

- **Date (UTC):** YYYY-MM-DD
- **Duration:** <start UTC> – <end UTC> (<duration>)
- **Severity / Impact:** <players affected, degraded features, data loss (yes/no)>
- **Runbook used:** <link or "none">

## Summary
One paragraph explaining what broke, how it was detected, and how service was restored.

## Timeline (UTC)
- `HH:MM` — Detection (alert, player report, or operator check)
- `HH:MM` — Triage step and key finding
- `HH:MM` — Mitigation applied (rollback, restart, config fix)
- `HH:MM` — Service verified healthy

## Contributing Factors
- What allowed the issue to happen? (Systemic/process causes, not blame.)
- What slowed detection or recovery?

## What Went Well
- Signals, backups, or runbook steps that worked as expected.

## Action Items
- [ ] <Preventive fix or test> — Owner: <role/handle> — Target: <date>
- [ ] <Monitoring/alert or runbook update> — Owner: <role/handle> — Target: <date>
```

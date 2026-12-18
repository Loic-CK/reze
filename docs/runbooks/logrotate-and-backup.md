# Runbook: Log Rotation & Backup / Restore

Use this runbook to prevent HLDS logs from filling disk and to run repeatable backups, integrity checks, and restore drills with `scripts/backup.sh`.

## 1. Log Rotation Policy

**Already rotated internally (do NOT add `logrotate` rules for these):**
- FastDL: `hlds/cstrike/addons/reze/data/fastdl/fastdl.log` (`0600`, **5 MiB × 3 backups** via `_SecureRotatingFileHandler`).
- Discord bot: `hlds/cstrike/addons/reze/data/discord_bot/bot.log` (`0600`, **5 MiB × 3 backups** via `_SecureRotatingFileHandler`).

**Needs host `logrotate` (not rotated by HLDS):**
- `hlds/cstrike/logs/*.log` (engine logs when `log on` is enabled)
- `hlds/cstrike/qconsole.log` (when running HLDS with `-condebug`)
- `hlds/debug.log` (only generated when `DEBUG=1` is set; leave `DEBUG=0` in unattended production)

Install `/etc/logrotate.d/reze-hlds` (replace `/path/to/reze` and `<user> <group>` with your deployment path and service account):

```logrotate
/path/to/reze/hlds/cstrike/qconsole.log
/path/to/reze/hlds/debug.log {
    daily
    rotate 7
    maxsize 50M
    missingok
    notifempty
    compress
    delaycompress
    copytruncate
    create 0600 <user> <group>
}

/path/to/reze/hlds/cstrike/logs/*.log {
    daily
    rotate 14
    maxsize 50M
    missingok
    notifempty
    compress
    delaycompress
    copytruncate
    create 0600 <user> <group>
}
```

`copytruncate` avoids restarting HLDS while the file descriptor remains open. Test safely without modifying files:

```bash
sudo logrotate -d /etc/logrotate.d/reze-hlds
```

## 2. Backups with `scripts/backup.sh`

`scripts/backup.sh` (added in Phase 4) produces owner-only (`umask 077`, `0600`) atomic `tar.gz` + `.sha256` archives containing operator/persistent state (skipping missing optional paths cleanly):
- `addons/reze/data` (player profiles, Discord state, runtime/bridge data)
- `addons/reze/configs/users.ini`
- `addons/reze/configs/*.local.json` and `addons/reze/configs/maps/*.local.json`
- `addons/reze/configs/custom` and `addons/reze/scripts/custom`
- `server.cfg` and `addons/metamod/plugins.ini`

CLI usage:

```bash
# Create an archive + .sha256 sidecar and retain the latest 14 backups
./scripts/backup.sh backup \
  --source /path/to/reze/hlds/cstrike \
  --out /var/backups/reze \
  --keep 14

# Verify checksum and tar member safety (rejects .., absolute paths, symlinks/hardlinks/devices)
./scripts/backup.sh verify /var/backups/reze/<archive.tar.gz>

# Restore into a target cstrike directory (--yes required to overwrite non-empty existing files)
./scripts/backup.sh restore /var/backups/reze/<archive.tar.gz> \
  --dest /path/to/restore/cstrike \
  --yes
```

> [!IMPORTANT]
> Store archives off-host as well (encrypted remote object storage or backup server), and keep backup directories mode `0700` — archives include `server.cfg` (`rcon_password`), `users.ini`, and `*.secret.json`.

### Automated Schedule (cron or systemd timer)

**Cron example** (daily at 04:15 UTC):

```cron
15 4 * * * /path/to/reze/scripts/backup.sh backup --source /path/to/reze/hlds/cstrike --out /var/backups/reze --keep 14 >> /var/log/reze-backup.log 2>&1
```

**Systemd timer example:**

```ini
# /etc/systemd/system/reze-backup.service
[Unit]
Description=ReZE HLDS persistent state backup

[Service]
Type=oneshot
ExecStart=/path/to/reze/scripts/backup.sh backup --source /path/to/reze/hlds/cstrike --out /var/backups/reze --keep 14
```

```ini
# /etc/systemd/system/reze-backup.timer
[Unit]
Description=Daily ReZE HLDS backup

[Timer]
OnCalendar=*-*-* 04:15:00
Persistent=true

[Install]
WantedBy=timers.target
```

Enable with `sudo systemctl enable --now reze-backup.timer`.

## 3. Restore Drill Checklist

Run a restore drill into a **disposable directory** before major upgrades, migrations, or at least once per quarter (never overwrite a live `27015` server during a drill):

1. Pick the latest archive and verify it:
   ```bash
   ./scripts/backup.sh verify /var/backups/reze/<archive.tar.gz>
   ```
2. Restore into a fresh temporary directory:
   ```bash
   TMP_RESTORE="$(mktemp -d)"
   ./scripts/backup.sh restore /var/backups/reze/<archive.tar.gz> --dest "$TMP_RESTORE/cstrike"
   ```
3. Check restored contents and permissions:
   - `server.cfg`, `addons/reze/configs/users.ini`, and any `*.secret.json` have mode `0600`.
   - `addons/reze/data/profiles/_index.json` and sample profile JSON files parse cleanly with `python3 -m json.tool`.
   - Custom configs/plugins (`*.local.json`, `configs/custom/`, `scripts/custom/`) and `addons/metamod/plugins.ini` are present.
4. Remove the temporary directory cleanly (`rm -rf "$TMP_RESTORE"`) and log the drill date and result.
5. For profile-migration rollbacks specifically, also check `addons/reze/data/profiles_backups/pre_migrate_<YYYYMMDD_HHMMSS>/` (see [../SCHEMA_MIGRATIONS.md](../SCHEMA_MIGRATIONS.md)).

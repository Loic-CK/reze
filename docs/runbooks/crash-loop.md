# Runbook: HLDS / Container Crash Loop

Use this runbook when `hlds_linux` exits repeatedly under `systemd`, a production Docker container restarts or reports `unhealthy`, or players report sudden disconnects and map-change crashes.

> [!CAUTION]
> Do **not** run automated test harnesses or ad-hoc probes against live port `27015`. Reproduce and verify fixes on isolated port `27099` (`FASTDL=0 ./tests/run_server_test.sh ...`).

## 1. Confirm Scope and Preserve Evidence

- **Systemd / bare-metal host:**
  ```bash
  systemctl status reze --no-pager
  journalctl -u reze -n 150 --no-pager
  coredumpctl list hlds_linux 2>/dev/null || true
  ```
  *(Replace `reze` with your actual unit name; `start.sh` ships a recommended template unit.)*
- **Docker production container:**
  ```bash
  docker inspect --format '{{.State.Status}} restarts={{.RestartCount}} health={{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}' <container>
  docker logs --tail 150 <container>
  ```
- **Console/file logs:** Check `hlds/debug.log` (only produced when started with `DEBUG=1`, which adds `-debug` to `hlds_run`), `hlds/cstrike/logs/*.log`, and `hlds/cstrike/qconsole.log` if present. Remember `start.sh` passes `-norestart` so crash loops are driven by the external supervisor (`systemd` `Restart=always` or Docker `--restart unless-stopped`), not `hlds_run`.

## 2. Quick Triage Checks

1. **Verify live engine/plugin state (if the server stays up briefly):**
   Run via server console or RCON:
   ```text
   meta list
   reze_status
   reze_native_status
   reze_js_lifecycle
   reze_js_perf_dump
   ```
   Look for missing/errored Metamod plugins (`reze_mm_i386.so`, `yapb.so`, optional `amxmodx_mm_i386.so`), rising watchdog trips or JS exceptions, or edict counts approaching `maxEdicts` (GoldSrc map/entity exhaustion).
2. **Identify the trigger:**
   - **Immediate exit on boot:** Missing map `.bsp`, port already bound (`-strictportbind`), corrupted `addons/reze/dlls/reze_mm_i386.so`, or ABI/32-bit library issue (`libc6:i386`, `libstdc++6:i386`). Note: `start.sh` warns and falls back to `de_dust2` when `$MAP.bsp` is missing.
   - **Crash on map change or round load:** Bad `configs/reze/*.json` override, custom JS plugin exception, or precache limit overflow (`512` GoldSrc limit — inspect with `reze_precache_status`).
   - **Crash after C++ / `VERSION` upgrade:** Confirm `./start.sh` was restarted cleanly (hot-reload only covers JS/JSON).
   - **Crash in ARM Docker:** Native Linux `x86_64` (`linux/amd64`) is required; Steam's 32-bit `steamclient.so` crashes under emulation.
3. **Collect a native stack trace (only when needed):**
   - Prefer `coredumpctl gdb hlds_linux` if host coredumps are enabled.
   - Alternatively, stage a reproducer with `DEBUG=1` (enables `-debug` and writes an unrotated `hlds/debug.log`) on a non-live port or isolated host, capture the backtrace, then unset `DEBUG=1` for unattended production.

### Structured Logging & Native Crash Handler

ReZE Native provides environment-controlled diagnostics for crash triage:

| Env var | Values / Default | Purpose |
| --- | --- | --- |
| `REZE_LOG_FORMAT` | `json` (default: plain text) | Switches plugin logs to structured JSON lines for log aggregators |
| `REZE_LOG_LEVEL` | `debug`, `info`, `warn`, `error` | Filters log verbosity during incident reproduction |
| `REZE_CRASH_HANDLER` | `0` to disable (default: enabled) | Disables the built-in signal context dumper when running under `gdb` or custom crash tooling |

When enabled, the signal context dumper intercepts `SIGSEGV`, `SIGABRT`, `SIGBUS`, and `SIGFPE`, writing async-signal-safe fault context (`signal`, `map`, `last_event`, and `backtrace` frames) to `crash.log` and `stderr` before restoring the prior action and re-raising.

**Symbolicating frames (`RelWithDebInfo`):** Default `./scripts/build-native.sh` builds `build/native/reze_mm_i386.so` with debug symbols (`CMAKE_BUILD_TYPE=RelWithDebInfo`). Resolve offset addresses from `crash.log` or a core dump:

```bash
addr2line -e build/native/reze_mm_i386.so -f -C <addr>
# Or inspect interactively with a core file:
gdb -batch -ex 'bt full' hlds/hlds_linux <core>
```

## 3. Mitigate / Roll Back

1. **JS/JSON-only regression:** Revert the offending config/custom script change and run `reze_js_reload` / `reze_reload` (or restart once if the server cannot stay up).
2. **Binary or release regression:** Follow **Binary & Release Rollback** in [../OPERATIONS.md](../OPERATIONS.md#binary--release-rollback):
   - **Docker:** Stop/remove the container and recreate it pinned to the previous tag (`registry.gitlab.com/reze-cs/reze/server:vX.Y.Z-beta.N`) reusing `-v reze-data:/data`.
   - **Bare-metal / tarball:** Restore the previous `reze-native-vX.Y.Z.tar.gz`, working `addons/metamod/plugins.ini`, and `addons/reze/configs/`, then restart `./start.sh`.
3. **Corrupted player data or post-migration crash:** Restore from `addons/reze/data/profiles_backups/pre_migrate_<timestamp>/` or verify/restore an archive via [logrotate-and-backup.md](logrotate-and-backup.md).

## 4. Verify Recovery

- On **isolated port `27099`**, run the core scenarios before promoting a fix:
  ```bash
  FASTDL=0 ./tests/run_server_test.sh tests/reze_native_standalone.scenario
  FASTDL=0 ./tests/run_server_test.sh tests/reze_native_jurassicpark4.scenario
  FASTDL=0 ./tests/run_server_test.sh tests/reze_native_phase_a.scenario
  ```
- On the live server (once restored), confirm `meta list`, `reze_status`, and `reze_native_status` stay healthy across a map change and restart count remains flat.
- Record findings using the postmortem template in [README.md](README.md#blameless-postmortem-template).

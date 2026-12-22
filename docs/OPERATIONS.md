# ReZE Server Operations Manual

Reference for installing, running, containerizing, configuring, and testing a ReZE HLDS server. Repository rules, SemVer, and the build-deploy loop live in [../AGENTS.md](../AGENTS.md) and [GITOPS.md](GITOPS.md).

---

## 1. Host Setup & Launchers

### Fresh-machine setup (`./scripts/install.sh`)

`./scripts/install.sh` (backed by `scripts/install_assets.py`) provisions a Linux host (`apt`, `dnf`, `pacman`):

1. **System packages:** 32-bit runtime (`libc6:i386`, `libstdc++6:i386`), extractors (`p7zip-full`, `unar`, `libarchive-tools`), and `g++-multilib` + `cmake` + `ninja-build` for source builds.
2. **SteamCMD + Base HLDS:** Installs SteamCMD under `steamcmd/` and fetches AppID `90` (`-beta steam_legacy`). Skips if HLDS already exists (`--update-hlds`, `--skip-steamcmd`).
3. **Engine stack (SHA-256 verified):** Installs ReHLDS, ReGameDLL_CS, Metamod-R, YaPB (default; `--no-yapb` opts out without purging), and optional AMX Mod X + ReAPI (`--no-amxx`). Adds `reze_native_standalone` to YaPB's `ZMDetectCvar`.
4. **ReZE Native:** Builds from source (`--from-source`, default `--mode auto`) or fetches a verified GitLab Release binary (`--prebuilt`), deploys via `scripts/deploy.sh --clean`, and writes `liblist.gam`, `plugins.ini` (merged and deduplicated), `server.cfg` (`0600` with generated `rcon_password` and `sv_downloadurl` left commented so `start.sh` auto-detects the host IP unless `--public-ip` is passed), and `users.ini` (`--admin-steamid`). Existing `server.cfg`, `users.ini`, `yapb.cfg`, and custom Metamod/AMXX entries are preserved (`--force-configs` regenerates managed configs only).
5. **Assets & maps:** Installs `reze_zm_{classic,fast,tank,mother,nemesis}` models, `models/reze/v_claw_{classic,fast,mother}.mdl`, `ze_jurassicpark4`, `ze_parkour_fabi`, and `ze_potc_fabi` (validating `.mdl` `IDST` v10 and `.bsp` v30), bundled Escapers-Zone extra items when AMXX is enabled, and YaPB graphs (commit `43cc56c584e7678ad7e62c0d13e1697b26474397`, SHA-256 `c6cc16c9e062fe286faf52b7289b7f65f913f31a96494597f49c81047cca17df`, credit **Ark | Mysticpawn**, CC BY-SA 4.0).
6. **Verify & start:** Runs port-`27099` smoke check (`--full-tests` runs all 3 core scenarios; `--no-verify` skips) and launches `./start.sh` if `--start` is set.

Porting assets offline:

```bash
./scripts/install.sh --pack-assets              # -> build/reze-assets-1.0.0.tar.gz (+ .sha256)
./scripts/install.sh --publish-assets           # upload to GitLab Generic Packages (uses GITLAB_TOKEN)
./scripts/install.sh --assets-archive /path/to/reze-assets-1.0.0.tar.gz --start
```

**Ubuntu/WSL archive note:** If `zombified_leet.rar` fails with `unar: Attempted to read more data than was available`, install `libarchive-tools` (`bsdtar`) and rerun `install.sh`.

### Component versions

| Component | Version | Notes |
| --- | --- | --- |
| Base HLDS | AppID `90` (`-beta steam_legacy`) | Pre-25th-Anniversary `libsteam_api.so`. `./update.sh` runs SteamCMD `validate` and reminds you to re-layer ReHLDS/ReGameDLL if overwritten. |
| ReHLDS | `3.15.0.896` | `hlds/engine_i486.so`, `hlds/hlds_linux` |
| ReGameDLL_CS | `5.30.0.814` | `hlds/cstrike/dlls/cs.so` |
| Metamod-R | `1.3.0.149` | `hlds/cstrike/addons/metamod/metamod_i386.so` |
| YaPB | `4.8.1439` (`6d025bbeb5...`) | `hlds/cstrike/addons/yapb/bin/yapb.so` |
| AMX Mod X / ReAPI | `1.10.0-git5488` / `5.29.0.358` | Optional (`hlds/cstrike/addons/amxmodx/`) |

**YaPB primary mirror:** Upstream YaPB publishes `4.8.x` builds under the mutable GitHub `continuous` tag (which deletes older tarballs when new builds land), so the installer downloads `yapb-4.8.1439-linux.tar.xz` directly from the immutable GitLab Generic Package mirror `DEFAULT_YAPB_MIRROR_URL` (`https://gitlab.com/api/v4/projects/89494150/packages/generic/yapb/4.8.1439/yapb-4.8.1439-linux.tar.xz`), or tries `REZE_YAPB_MIRROR_URL` first when set, verifying SHA-256 `6d025bbeb5e714c17a92c8f8c4e088a8904da674a9e0a98acd82d977503f77ba` on every source. To seed or verify the GitLab Generic Package mirror when bumping YaPB (using a token with `api` scope):

```bash
curl -fsSI "https://gitlab.com/api/v4/projects/89494150/packages/generic/yapb/4.8.1439/yapb-4.8.1439-linux.tar.xz"   # verify mirror is seeded
sha256sum yapb-4.8.1439-linux.tar.xz   # must match 6d025bbeb5e714c17a92c8f8c4e088a8904da674a9e0a98acd82d977503f77ba
curl --fail --header "PRIVATE-TOKEN: $GITLAB_TOKEN" \
  --upload-file yapb-4.8.1439-linux.tar.xz \
  "https://gitlab.com/api/v4/projects/89494150/packages/generic/yapb/4.8.1439/yapb-4.8.1439-linux.tar.xz"
```

**AMX Mod X mirror fallback:** `amxx_base` and `amxx_cstrike` (`1.10.0-git5488`) automatically fall back to GitLab Generic Packages when `www.amxmodx.org/amxxdrop/1.10/` is unavailable, with SHA-256 verification on every source. To check or seed both mirrors once (using a token with `api` scope):

```bash
curl -fsSI "https://gitlab.com/api/v4/projects/89494150/packages/generic/amxmodx/1.10.0-git5488/amxmodx-1.10.0-git5488-base-linux.tar.gz"
sha256sum amxmodx-1.10.0-git5488-base-linux.tar.gz     # must match b537f5c5972294afcd5b022e5ffc44627738dfb029ad1b2eab5dc482c8812391
sha256sum amxmodx-1.10.0-git5488-cstrike-linux.tar.gz  # must match 8a8078da42220587c264c3bde03a76218edd70fcb62b52647256f5b5047c95ec
for f in amxmodx-1.10.0-git5488-base-linux.tar.gz amxmodx-1.10.0-git5488-cstrike-linux.tar.gz; do
  curl --fail --header "PRIVATE-TOKEN: $GITLAB_TOKEN" --upload-file "$f" \
    "https://gitlab.com/api/v4/projects/89494150/packages/generic/amxmodx/1.10.0-git5488/$f"
done
```

### Live server launcher (`./start.sh`)

Starts the FastDL sidecar (when `FASTDL=1`), sets `LD_LIBRARY_PATH` for `steamclient.so`, and executes `hlds_run -game cstrike -strictportbind -norestart -pingboost 3`; `-debug` is opt-in via `DEBUG=1` (not default). Extra CLI args forward to `hlds_run`.

| Env var | Default | Effect |
| --- | --- | --- |
| `PORT` / `IP` | `27015` / `0.0.0.0` | `-port` / `+ip` |
| `MAP` / `MAXPLAYERS` / `TICRATE` | `ze_jurassicpark4` / `32` / `1000` | `+map` / `+maxplayers` / `+sys_ticrate` |
| `FASTDL` | `1` | `1` starts `scripts/fastdl.sh start` before HLDS |
| `FASTDL_BIND` | `0.0.0.0` | Serves read-only allowlisted `/cstrike/` assets on all interfaces; `/rpg` and `/api/rpg/*` refuse non-loopback plaintext HTTP unless fronted by a trusted TLS reverse proxy. Set `127.0.0.1` for local-only. |
| `FASTDL_MAX_CONNECTIONS_PER_IP` | `8` | Per-IP concurrent connection cap for untrusted peers (clamped to `FASTDL_MAX_CONNECTIONS`, default `32`) |
| `FASTDL_PUBLIC_URL` | empty | Public `https://` origin for the `/rpg` web UI |
| `FASTDL_TRUSTED_PROXIES` | loopback CIDRs | Comma-separated proxy IPs/CIDRs trusted for `X-Forwarded-Proto` / `Host` |
| `DISCORD_BOT` | `auto` | `auto` starts `scripts/discord-bot.sh start` when bot credentials exist (`1` forces, `0` disables) |

**RCON & live-port safety:** Set a unique `rcon_password` in `hlds/cstrike/server.cfg` (never commit or document real secrets). Never bind, kill, or restart live port `27015` from automation; tests run on `27099`.

---

## 2. Docker Operations

### Production release image (`registry.gitlab.com/reze-cs/reze/server`)

Tags: `vX.Y.Z` (moves `:latest`), `vX.Y.Z-beta.N` (moves `:beta`), `vX.Y.Z-rc.N` (moves `:rc`). Requires native Linux `x86_64` Docker (`linux/amd64`); ARM emulation crashes in Steam's 32-bit `steamclient.so`.

```bash
docker volume create reze-data
docker run -d --name reze --restart unless-stopped --platform linux/amd64 \
  -p 27015:27099/udp -p 27015:27099/tcp \
  -v reze-data:/data \
  registry.gitlab.com/reze-cs/reze/server:beta
```

- First boot fetches HLDS AppID `90` into `/data` via SteamCMD. Image upgrades keep `/data` owner configs intact.
- Common env overrides: `-e MAP=de_dust2 -e PORT=27016 -e MAXPLAYERS=24 -e TICRATE=1000` (changing `-e PORT` also requires updating the matching `-p` host mapping), `-e REZE_UPDATE_HLDS=1`, `-e FASTDL=1 -e FASTDL_URL=http://reze.example/cstrike/ -e FASTDL_PORT=8080 -p 8080:8080/tcp` — legacy CS 1.6 clients require a plain-`http://` `sv_downloadurl`.
- **RPG web UI TLS rule:** `/rpg` and `/api/rpg/*` refuse public plaintext HTTP. Front FastDL with an HTTPS reverse proxy passing `X-Forwarded-Proto: https` and `Host`, and set `rpg.web.base_url` + `FASTDL_PUBLIC_URL` to that `https://` origin.
- **Reference Compose & systemd templates:**
  - [`deploy/compose.yaml`](../deploy/compose.yaml): hardened Compose stack defaulting to `:beta`, non-live port `27099`, `FASTDL=0`, `--cap-drop ALL`, `no-new-privileges:true`, and `reze-healthcheck`. Pair with the optional `fastdl` profile and copy [`deploy/Caddyfile.example`](../deploy/Caddyfile.example) to `./Caddyfile` for automatic TLS in front of `/rpg` and `/api/rpg/*`. Note that Docker's `restart: unless-stopped` only restarts containers whose PID 1 exits — it does **not** restart a container whose healthcheck becomes `unhealthy` — so pair it with external monitoring/auto-healing or bare-metal systemd companion units for independent sidecar supervision.
  - [`deploy/reze.service`](../deploy/reze.service): hardened bare-metal `systemd` unit (`User=reze`, `ProtectSystem=strict`, `PrivateTmp=true`, `NoNewPrivileges=true`) defaulting to non-live port `27099`, `FASTDL=0`, and `DISCORD_BOT=0`. Override `PORT`, `MAP`, and FastDL settings via `sudo systemctl edit reze` (or `/etc/reze/reze.env`).
  - [`deploy/reze-fastdl.service`](../deploy/reze-fastdl.service) and [`deploy/reze-discord.service`](../deploy/reze-discord.service): hardened companion `systemd` units (`BindsTo=reze.service`, `PartOf=reze.service`, `Restart=on-failure`, `ReadWritePaths=/opt/reze/hlds/cstrike/addons/reze/data`) running `fastdl.py` and `discord_bot.py` in the foreground (no `--daemon`) so sidecar crashes restart independently without restarting HLDS. Keep `FASTDL=0` and `DISCORD_BOT=0` in `reze.service` when enabling them to avoid split-brain duplicate processes.

### Linux development container

`./scripts/docker.sh` runs on native `x86_64` Docker (Debian Bullseye, `glibc 2.31`), streaming staged/tracked Git sources (pass `--include-untracked` to include untracked files) into an isolated named volume without touching the host `hlds/`:

```bash
./scripts/docker.sh image
./scripts/docker.sh doctor              # compiles and runs a tiny i386 ELF
./scripts/docker.sh build               # C++ build only
./scripts/docker.sh provision           # SteamCMD + stack + assets (--assets-archive, --with-yapb)
./scripts/docker.sh test                # build/deploy + all 3 port-27099 scenarios
./scripts/docker.sh verify              # provision + build/deploy + GitOps + all 3 scenarios
./scripts/docker.sh server --game-port 27123 [--fastdl-url https://... --fastdl-port 8080]
./scripts/docker.sh logs --follow
./scripts/docker.sh stop
```

- Containers run unprivileged with `--cap-drop ALL` and no host mounts (`server` is the only command that publishes ports and refuses `27015`). Export logs from `/workspace/state/logs` in the printed volume via `docker run --rm ... tar`.
- **SteamCMD 404 repair:** Legacy `client-download.steampowered.com` 404 errors are repaired automatically from Valve's HTTPS manifest; logs sit in `/workspace/state/build/installer-cache/steamcmd-output.log`.
- **Apple Silicon:** Use `./scripts/mac-dev.sh` instead; see [APPLE_SILICON.md](APPLE_SILICON.md).

---

## 3. Metamod-R Load Modes & Verification

`scripts/deploy.sh` never overwrites `hlds/cstrike/addons/metamod/plugins.ini`. Choose one template from `configs/`:

- **Coexistence (`configs/plugins-metamod-coexistence.ini`):** Loads `reze_mm_i386.so` **first** (so it wins `amx_map` and defaults `reze_native_standalone` to `"1"`), then `amxmodx_mm_i386.so` for third-party `.amxx` plugins.
- **Standalone (`configs/plugins-metamod-native.ini`):** Pure zero-AMXX (`reze_mm_i386.so` only). Fresh `install.sh` runs also append and deduplicate `yapb.so`.
- **`reze_native_standalone`:** `"1"` (default) boots full ReZE Native; set `"0"` only for Phase A AMXX coexistence.

Console checks: `meta list`, `reze_status`, `reze_native_status`, `reze_js_lifecycle`. After C++ or `VERSION` changes, restart `./start.sh`; JS/JSON changes hot-reload via `reze_js_reload` / `reze_reload`.

### Binary & Release Rollback

- **Docker:** Stop and remove the running container, then recreate it with a pinned previous release tag (`registry.gitlab.com/reze-cs/reze/server:vX.Y.Z-beta.N`) reusing `-v reze-data:/data` so maps, configs, and player profiles stay intact.
- **Tarball / bare-metal:** Before upgrading, keep the previous `reze-native-vX.Y.Z.tar.gz` alongside a backup of working `hlds/cstrike/addons/metamod/plugins.ini` and `hlds/cstrike/addons/reze/configs/`. To roll back, extract the previous tarball into `hlds/cstrike/`, restore any modified config files, restart `./start.sh`, and verify with `meta list` and `reze_status`. (For migrated player-data rollbacks, restore from `profiles_backups/pre_migrate_<timestamp>/`.)

---

## 4. Server Cvars & Load Order

Load order: `game_init.cfg` → `game.cfg` → `server.cfg`. Key `hlds/cstrike/server.cfg` settings (generated by `scripts/install/_config.py`):

```ini
sys_ticrate 1000
fps_max 1000
sv_maxrate 100000
sv_maxupdaterate 102
sv_maxcmdrate 102
sv_filterban 1
sv_voicecodec voice_silk
mp_timelimit 0
mp_freezetime 0
mp_buytime -1
mp_startmoney 16000
log on
mapchangecfgfile "server.cfg"
rcon_password "<your-rcon-password>"
```

For `configs/reze/*.json` layers and overrides, see [MODDING_GUIDE.md](MODDING_GUIDE.md).

---

## 5. Production Hardening (2026)

Operating a public 32-slot CS 1.6 Zombie Escape server requires three baseline protections beyond default HLDS tuning:

### ReUnion + ReVoice bidirectional voice (Opus ↔ Speex)

Most public CS 1.6 lobbies mix Steam (`protocol 48`, Opus/Silk voice) and Non-Steam (`protocol 47/48`, legacy Speex voice) players. Installing **ReUnion** alone lets Non-Steam clients connect, but teammates on opposite codecs cannot hear escape countdowns or defend-spot callouts.

- Install **ReUnion** and **ReVoice** externally into `hlds/cstrike/addons/` (proprietary/third-party binaries are never bundled in Git) and load them below `reze_mm_i386.so` in `hlds/cstrike/addons/metamod/plugins.ini`:
  ```ini
  linux addons/reze/dlls/reze_mm_i386.so
  linux addons/reunion/reunion_mm_i386.so
  linux addons/revoice/revoice_mm_i386.so
  ; linux addons/amxmodx/dlls/amxmodx_mm_i386.so   ; optional legacy/third-party .amxx
  linux addons/yapb/bin/yapb.so
  ```
- Keep `sv_voiceenable 1`, `sv_voicecodec voice_silk`, and `sv_voicequality 5` in `hlds/cstrike/server.cfg`.
- **Migrating an existing `reunion.cfg`:** Preserve `SteamIdHashSalt` verbatim, match `cid_*` modes (`cid_NoSteam47`, `cid_NoSteam48`, `cid_RevEmu`), verify `IDClientsLimit`, and review how `nextclient.json` `hwid_bans_enabled` interacts with ReUnion IDs — see the [`reunion.cfg` Migration Checklist](MIGRATION_AMXX.md#reunioncfg-migration-checklist).
- **Bidirectional voice verification:**
  1. Run `meta list` in server console and confirm `ReZE Native`, `ReUnion`, and `ReVoice` all report `RUN`.
  2. Join with one Steam client and one Non-Steam client and confirm voice works in **both** directions (Steam → Non-Steam and Non-Steam → Steam) before announcing the server publicly.

### Always-on GoldSrc DDoS scrubbing (L3/L4/L7 A2S)

Competitive CS 1.6 ZE servers are frequent targets for L3/L4 UDP floods and L7 GoldSrc `A2S_INFO` / `A2S_PLAYER` / connection-challenge floods that can disconnect a 32-slot lobby in under 60 seconds.

- Host behind an **always-on, game-aware GoldSrc UDP mitigation provider** (for example OVH Game, Path.net, Cosmic Guard, or an equivalent stateful A2S-caching scrubber). Generic web/TCP-only VPS firewalls cannot absorb GoldSrc UDP or A2S amplification floods without dropping legitimate players.
- Keep the ReHLDS anti-flood baseline enabled in `server.cfg` (synced between `configs/server.cfg.example` and `scripts/install/_config.py`):
  - `sv_filterban 1` (enforces `listip.cfg` IP bans immediately at the engine filter layer)
  - `sv_rehlds_maxclients_from_single_ip 10`
  - `sv_rehlds_movecmd_max_rate 400` and `sv_rehlds_stringcmd_max_rate 400`
  - `sv_rehlds_send_mapcycle 0` and `sv_allowupload 0`
- Keep `rcon_password` unique (`chmod 0600`), restrict FastDL `/rpg` and `/api/rpg/*` behind a trusted HTTPS reverse proxy, and never bind raw admin/test ports on public interfaces without firewall rules.

### IP stability

- **Do not rotate or migrate your server's public IPv4 address casually.** CS 1.6 Favorites, History, and community server-browser trackers pin servers by `IP:port` (not DNS hostnames); changing IPs immediately collapses returning-player concurrency.
- Provision a long-lived static IPv4 (or GRE/Anycast-protected game IP) from day one, and stage all upgrades and plugin tests on isolated port `27099` before touching live port `27015`.

### Discord Companion Bot, Anti-Grief `/report` & `/linkdiscord` Free-VIP

When `retention.discord.enabled` is `true`, ReZE provides a zero-dependency Discord integration (no exposed RCON password, inbound HTTPS port, or pip packages):

- **Setup & Permissions (`scripts/discord-bot.sh`):**
  1. Configure `REZE_DISCORD_BOT_TOKEN` + `REZE_DISCORD_GUILD_ID`, or `hlds/cstrike/addons/reze/data/discord_bot/bot.secret.json` (with optional `verified_role_id`, `auto_unlink_on_leave`, `server_address`, `staff_role_id`, `pop_alert_role_id`, and `role_flag_map`; the scalar fields also accept matching `REZE_DISCORD_*` env vars: `REZE_DISCORD_VERIFIED_ROLE_ID`, `REZE_DISCORD_AUTO_UNLINK_ON_LEAVE`, `REZE_DISCORD_SERVER_ADDRESS`, `REZE_DISCORD_STAFF_ROLE_ID`, `REZE_DISCORD_POP_ALERT_ROLE_ID`), then start via `./scripts/discord-bot.sh start` (`./start.sh` auto-starts it when credentials exist unless `DISCORD_BOT=0`).
  2. Required Discord bot permissions: **Manage Channels**, **Manage Roles**, **View Channel**, **Send Messages**, **Embed Links**, and **Read Message History** (plus **Server Members Intent** in the Discord Developer Portal if using `auto_unlink_on_leave` or `role_flag_map`).
  3. On Discord, a server **Administrator** runs `/setup auto` once to idempotently create the category, `#server-status`, `#server-feed`, `#verify`, `#staff-reports` (staff-private), and `#mod-log` (staff-private), plus `ReZE Staff`, `ReZE Verified`, and `ZE Pop Alerts` roles (unless supplied), configure permissions, and post initial Status and Verify panels. Alternatively, run `/setup channels` to bind existing channel IDs, `/setup status` to inspect bindings, or `/setup reset` to clear saved bindings.
  4. Once bot channels are bound, the bot's `OutboxWorker` routes `addons/reze/data/webhook_bridge/outbox/` events (`map_start`, `escape_win`, `boss_kill`, `happy_hour` -> `#server-feed`; `player_report` -> `#staff-reports`; `admin_alert` -> `#mod-log`) directly; `REZE_DISCORD_WEBHOOK_URL` on the FastDL sidecar is optional and only needed for webhook-only deployments.
- **Anti-Grief `/report` & Triage:** In-game `/report <player> <reason>` (and `reze_report`) captures each player's recent `trigger_activated` and `func_breakable` damage/kill ring buffer (`retention.discord.report`), attaches suspect `AuthID` + NextClient `verified`/`hwid`, and posts an interactive triage embed in `#staff-reports` with 7-day repeat-offender count and staff buttons (**Claim**, **Kick**, **HWID Ban**, **Dismiss**) audited to `#mod-log`.
- **Live Status, Pings & RPG/Stats:**
  - Dynamic bot presence (`<map> • <humans>/<max> (<bots> bots)`) and auto-updating `#server-status` panel (`Refresh` + `Ping Me When Active` buttons, plus `/status-panel` and `/server`).
  - `/notify` (`map`, `unmap`, `happyhour`, `list`, `clear`) for opt-in map and Happy Hour pings, plus one-shot population threshold alerts when real humans cross the configured threshold.
  - `/stats [user]`, `/leaderboard [metric]`, and ephemeral `/rpg` (with personal RPG web skill-tree link when online).
- **Account Linking & Scoped Moderation:**
  - In-game `/linkdiscord` generates a cryptographic one-time code (`addons/reze/data/discord_links_pending.json`) redeemed via `/link <code>` or the `#verify` panel button (`/unlink`, `/linkstatus`), granting safe non-admin Free-VIP flags (`retention.discord.link.free_vip_flags`, default `"t"`), optional Discord-role flag sync (`role_flag_map`), and RCON fallback (`reze_discord_confirm_link`, `reze_discord_link_status`, `reze_discord_unlink`).
  - Staff-only `/mod` subcommands (`kick`, `ban-hwid`, `unban-hwid`, `map`, `announce`, `lookup`) execute over the local atomic inbox (`addons/reze/data/discord_links_inbox/`) with live autocomplete and `#mod-log` auditing.

### Transparent YaPB Seeding & Server Tracker Parity

External CS 1.6 server monitors (`CSBorka`, `AACGUARD`, `GameTracker`, `tsarvar`) actively filter or delist servers suspected of fake-player spoofing (hidden bots, fake ping values, or inflated `>32` slot counts). ReZE keeps YaPB dead-hour seeding 100% transparent by default in `configs/reze/bots.json` (`bots.seeding`):

- **Seeding presets (`bots.seeding.preset`):**
  - `"transparent_dead_hour"` *(default)*: fills dead-hour lobbies up to `bots.target_total` (default `15`) so solo joiners have immediate teammates/zombies while accurately reporting `A2S_INFO` `Bots` counts.
  - `"human_triggered"`: sets `yb_join_after_player "1"` and keeps YaPB quota at `0` until at least one real human player connects, then fills up to `bots.target_total`.
  - `"off"`: disables automatic seeding (`desiredQuota = 0`) unless an operator applies a manual override via `reze_bot_quota <count>` (`-1` clears).
- **Optional seeding controls:** `bots.seeding.join_after_player` (forces `yb_join_after_player "1"` even under `"transparent_dead_hour"`) and `bots.seeding.name_prefix` (syncs `yb_name_prefix`, preserving whitespace such as `"[BOT] "`).
- **Visible `BOT` scoreboard tags & forbidden fake ping:** By default (`transparent_bot_tag: true`, `forbid_fake_ping: true`), ReZE and `scripts/install/_dependencies.py` (`yapb.cfg`) enforce `yb_show_latency "1"` (shows `BOT` in the scoreboard) and `yb_show_avatars "0"`. Setting `yb_show_latency "2"` (fake bot pings) is strictly rejected whenever `forbid_fake_ping` is `true` so monitors never flag the server for ping spoofing.
- **<=32-slot monitor hygiene:** Keep `MAXPLAYERS=32` (`+maxplayers 32`); ReZE caps bot quota to `min(31, maxPlayers - realPlayers - 1)` so at least one human join slot remains open and `A2S_INFO` `MaxPlayers` never exceeds GoldSrc's 32-slot limit.
- **Live check:** Run `reze_bot_status` in the server console and verify `seeding=<preset> transparent=1 latency=1 join_after=<0|1>`.

---

## 6. Automated Test Harness (`tests/run_server_test.sh`)

Runs HLDS on isolated port `27099` (`--port`, `--map`, `--timeout`, `--perf-ms`, `--keep-logs`, `--cmd`) and fails on any `[REZE_NATIVE_TEST] FAIL` or uncaught `[ReZE-JS ERROR]`:

```bash
FASTDL=0 ./tests/run_server_test.sh tests/<scenario>.scenario
```

| Directive | Purpose |
| --- | --- |
| `MAP <map>` / `TIMEOUT <sec>` | Startup map (default `de_dust2`) and overall timeout (default 60 s) |
| `PERFLOG_MAX_MS <ms>` | Fail on perflog spikes >= `<ms>` (default `1.0`, `0` = warn only) |
| `EMULATION_TIME_SCALE <k>` | Scale sleeps/waits when `REZE_JS_WATCHDOG_SCALE > 1` |
| `LOAD_METAMOD <so>` / `METAMOD_REPLACE` | Load test plugins via temporary `plugins-reze-test-*.ini` |
| `WAIT_FOR <regex> [sec]` / `SLEEP <sec>` / `CMD <cmd>` | Synchronization and console input |
| `EXPECT <regex>` / `EXPECT_NOT <regex>` | Output regex assertions |
| `EXPECT_NATIVE_PASS <regex>` / `REQUIRE_NATIVE_PASS_COUNT <n>` | Match `[REZE_NATIVE_TEST] PASS:` markers |
| `ALLOW_PERFLOG <regex>` / `ALLOW_JS_ERROR <regex>` | Whitelist expected diagnostic lines |

| Scenario | Coverage |
| --- | --- |
| `reze_native_standalone.scenario` | Full standalone suite (`de_dust2`, `METAMOD_REPLACE`, ReZE + YaPB) |
| `reze_native_jurassicpark4.scenario` | `ze_jurassicpark4` entities, `reze_bsp_dump`, `reze_standalone_selftest`, `reze_js_reload`, `reze_native_status` |
| `reze_native_phase_a.scenario` | Native + YaPB Metamod replacement stack (`METAMOD_REPLACE`, zero AMXX) with `PERFLOG_MAX_MS 1.0` |
| `reze_pre_rc_soak.scenario` | Pre-RC 32-slot `ze_*` multi-map soak (`reze_mm_i386.so` + `amxmodx_mm_i386.so`/`reze_ez_amxx_i386.so` + `yapb.so`, live `reze_js_reload`, `reze_precache_status`) |
| `reze_yapb_bots.scenario` | YaPB ownership, quota, and reload contract |
| `reze_yapb_ze.scenario` | 8-bot `ze_jurassicpark4` traversal and stuck smoke test |
| `reze_without_yapb.scenario` | No-YaPB boot and unavailable-backend fallback |

### Pre-RC 32-Slot Stress Soak Baseline (native `x86_64`)

Validate sustained 32-slot Zombie Escape coexistence (`reze_mm_i386.so` + `amxmodx_mm_i386.so` with `reze_ez_amxx_i386.so` + `yapb.so`) across `ze_jurassicpark4` → `ze_parkour_fabi` → `ze_potc_fabi` → `ze_jurassicpark4` on isolated port `27099`:

```bash
./tests/run_stress_test.sh --scenario tests/reze_pre_rc_soak.scenario --fail-on-budget
# Or run the harness + analyzer directly:
FASTDL=0 ./tests/run_server_test.sh --log-dir /tmp/reze-pre-rc-soak tests/reze_pre_rc_soak.scenario
python3 tests/analyze_stress.py --fail-on-budget --log /tmp/reze-pre-rc-soak/stdout.log
```

Verified native `x86_64` Linux baseline (`34/34` scenario assertions passing, `0` JS errors, `0` AMXX runtime errors, `0` watchdog trips, `0` perflog spikes `>= 1.0 ms`):

| Metric / Map | Observed Baseline | Budget / Limit |
| --- | --- | --- |
| Worst active JS frame time | `0.058 ms` avg / `2.594 ms` p99 (`post_reload`); `0.03 ms` avg / `0.56–0.64 ms` p99 (31-bot combat/mayhem) | `<= 0.50 ms` avg / `<= 3.00 ms` p99 |
| Engine FPS & OS footprint | `668.9–935.3 FPS`; `hlds_linux` `15.6%` avg CPU (`111.0%` max), `128.5 MB` avg RSS (`135.0 MB` max) | `1000` `sys_ticrate` |
| `ze_jurassicpark4` precache | `models=206/512`, `sounds=326/512`, `generic=5/512` (stable after reloads & return) | `< 512` GoldSrc cap |
| `ze_parkour_fabi` precache | `models=203/512`, `sounds=326/512`, `generic=4/512` | `< 512` GoldSrc cap |
| `ze_potc_fabi` precache | `models=224/512`, `sounds=325/512`, `generic=5/512` | `< 512` GoldSrc cap |

FastDL + `/rpg` web UI unit suite (no HLDS required):

```bash
python3 -m unittest discover -s tests -p "test_*.py"
```

---

## 7. Monitoring, Alerting, Backup & Runbooks

### Monitoring, Alerting & SLOs

- **Container health:** Production images install `/usr/local/bin/reze-healthcheck` (`scripts/docker/healthcheck.py`), verifying `hlds_linux` liveness, GoldSrc `A2S_INFO` UDP reply on `127.0.0.1:<port>`, and FastDL `/healthz` when enabled.
- **FastDL observability endpoints** (port `8080`, or recorded in `addons/reze/data/fastdl/fastdl.port`):
  - `GET /healthz` — liveness check (`ok`, header `X-ReZE-Service: fastdl`)
  - `GET /readyz` — snapshot-age-aware readiness (`200` when fresh; `503` JSON when `discord_server_state.json` is stale, invalid, or absent — opt out with `FASTDL_REQUIRE_SNAPSHOT=0` for standalone static-only FastDL)
  - `GET /metrics` — **loopback-only** (`403` for non-loopback clients) Prometheus exposition (`reze_fastdl_up`, `reze_hlds_snapshot_age_seconds`, `reze_hlds_players`, `reze_hlds_max_players`, `reze_discord_dead_letter_count`, `reze_discord_outbox_pending`)
- **Discord bot & runtime alerts:** `./scripts/discord-bot.sh status` reports PID state, heartbeat freshness (stale warning past `120s`), and `dead_letter/` count. `discord_bridge.js` emits throttled `admin_alert` outbox events on `watchdogTrips` increments and `exceptionsCaught` spikes.
- **Native diagnostics:** `reze_native_status`, `REZE_PERF_SUMMARY`, and `reze.server.vmStats()` expose live edict counts alongside JS frame budgets.
- **Recommended operational targets (SLOs):**

| Surface | Target | Primary Signal |
| --- | --- | --- |
| HLDS A2S availability | No unplanned restarts; healthy `reze-healthcheck` | Docker health / `systemd` restart count |
| JS frame time | `<= 0.50 ms` avg / `<= 3.00 ms` p99 (see Section 6 baseline) | `reze_js_perf_dump` / `REZE_PERF_SUMMARY` |
| FastDL readiness | `/healthz` = `ok`, `/readyz` = `200` | `reze_fastdl_up`, `reze_hlds_snapshot_age_seconds` |
| Discord bot & outbox | Heartbeat `< 120s`, `dead_letter/` = `0` | `./scripts/discord-bot.sh status`, `reze_discord_dead_letter_count` |

### Backup & Restore

Use `scripts/backup.sh` for owner-only (`0600`) atomic `tar.gz` + `.sha256` backups of persistent operator state (`addons/reze/data`, `users.ini`, `*.local.json`, `configs/custom`, `scripts/custom`, `server.cfg`, and `addons/metamod/plugins.ini`):

```bash
./scripts/backup.sh backup --source hlds/cstrike --out /var/backups/reze --keep 14
./scripts/backup.sh verify /var/backups/reze/<archive.tar.gz>
./scripts/backup.sh restore /var/backups/reze/<archive.tar.gz> --dest /path/to/cstrike --yes
```

Host `logrotate` snippets, cron/`systemd` timer scheduling, and quarterly restore-drill steps live in [runbooks/logrotate-and-backup.md](runbooks/logrotate-and-backup.md).

### Runbooks & Schema Policy

- **Runbooks index & blameless postmortem template:** [runbooks/README.md](runbooks/README.md)
  - [HLDS / container crash loop](runbooks/crash-loop.md)
  - [FastDL outage / degraded readiness](runbooks/fastdl-outage.md)
  - [Discord dead-letter spike / stale heartbeat](runbooks/dead-letter-spike.md)
  - [Log rotation & backup / restore](runbooks/logrotate-and-backup.md)
- **Schema & migration policy:** [SCHEMA_MIGRATIONS.md](SCHEMA_MIGRATIONS.md)

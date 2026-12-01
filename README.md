# ReZE

[![Pipeline Status](https://gitlab.com/LoicCK/reze/badges/main/pipeline.svg)](https://gitlab.com/LoicCK/reze/-/pipelines)
[![Latest Release](https://gitlab.com/LoicCK/reze/-/badges/release.svg)](https://gitlab.com/LoicCK/reze/-/releases)

A Zombie Escape engine for **ReHLDS CS 1.6** servers. Runs from one Metamod-R plugin (`reze_mm_i386.so`) and hot-reloadable configs/scripts—no load-order juggling across 25 `.amxx` files.

## What You Get

- **3D In-Game Editors (`/bossedit`, `/laseredit`, `/materiaedit`)** — Fly around any map to place moving shootable bosses, telegraphed abilities, patrol routes, temporary walls & floors, escape-timer holds, start/exit teleports, 60 Hz laser gauntlets, and pickupable Materia items (EntWatch HUD + minimap icons) saved as JSON with zero Hammer work.
- **Smooth 32-Player Performance** — Semiclip, teammate `/hide`, 60 Hz laser collision, and BSP parsing run in C++ instead of Pawn frame hooks.
- **Instant Live Reloads** — Edit classes, knockback, weapons, or shop items in JSON and apply mid-round via `reze_reload` (or reload JS logic safely via `reze_js_reload`).
- **Full ZE Kit Included** — Customizable zombie classes (`classes.json`; humans have no class menu), custom knockback, Napalm/Frost/Flare/Infect/Jump grenades, Ammo Points & XP, Extra Items shop, Vote-Leader (`/vl`), minimap `/ping`, Escalation mode, and Bhop speedometer.
- **Auto Map Profiling** — Detects buttons, breakables, and defend timers automatically when loading any `ze_` map.
- **Zero-AMXX or Parallel AMXX** — Runs completely standalone, or side-by-side with AMX Mod X so your existing admin/VIP/rank `.amxx` plugins keep working.

## Compared to Other CS 1.6 ZE Plugins

| | **ReZE** | **ReAPI AMXX ZE** (`raheem-cs`) [1] | **Classic Dias ZE** |
| :--- | :--- | :--- | :--- |
| **Plugin Stack** | 1 Metamod `.so` + JS [2] | AMXX + ReAPI + 20+ `.amxx` files [1] | Legacy HLDS + Orpheu |
| **Semiclip & `/hide`** | Built-in C++ (`SV_AllowPhysent`) | Separate plugins (`AddToFullPack` cost) [3] | Separate plugins |
| **Bosses & Lasers** | Live `/bossedit` & `/laseredit` | Hammer entities / custom `.sma` | Hammer entities / `.sma` |
| **Live Reload** | Mid-round JSON & JS reload | `.ini`/Cvars; recompile `.sma` for code | Edit & recompile `.sma` |
| **Scripting** | ES2023 JS + watchdog (25 ms per callback / 80 ms per event) [2] | Pawn (`Array`/`Trie`, native calls) [4] | Pawn + Orpheu |
| **Storage & Addons** | File storage; optional parallel AMXX | MySQL coins + AlliedModders addons [1] | Legacy addons |

## Quick Install

### Option A — One-Command Fresh Server Setup (New Machine / Rapid Testing)

Installs 32-bit OS dependencies (`apt`/`dnf`/`pacman`), SteamCMD AppID `90` (`steam_legacy`), ReHLDS, ReGameDLL_CS, Metamod-R, optional AMX Mod X + ReAPI, ReZE Native (including bots), custom zombie/claw models, and `ze_jurassicpark4`, configures `server.cfg`/`plugins.ini`/`users.ini`, verifies boot on isolated port `27099`, and optionally starts the server:

```bash
git clone https://gitlab.com/LoicCK/reze.git && cd reze
./scripts/install.sh --start
```

Or bootstrap directly on a fresh Linux box:

```bash
curl -fsSL https://gitlab.com/LoicCK/reze/-/raw/main/scripts/install.sh | bash -s -- --start
```

Useful flags:

- `--prebuilt` — download the verified GitLab Release `reze_mm_i386.so` instead of compiling C++ locally
- `--no-amxx` — pure zero-AMXX standalone stack
- `--with-yapb` — explicitly install optional YaPB with idle quota; native bots need no external bot plugin or waypoint downloads. Existing plugin/config files survive unless `--force-configs` is also supplied.
- `--admin-steamid STEAM_0:X:Y` — pre-register yourself as full admin in `addons/reze/configs/users.ini`
- `--pack-assets` / `--assets-archive <file.tar.gz>` — bundle your exact local models/maps to move quickly between PCs

On Ubuntu/WSL, if an older installer fails on `zombified_leet.rar` with
`unar: Attempted to read more data than was available`, install libarchive's
extractor with `sudo apt-get update && sudo apt-get install -y libarchive-tools`,
update ReZE, and rerun the same install command. The installer prefers `bsdtar`;
the checksum-verified archive can be reused without deleting its cache.

### Option B — Manual Release Tarball (Existing ReHLDS Server)

1. Download `reze-native-vX.Y.Z.tar.gz` from [GitLab Releases](https://gitlab.com/LoicCK/reze/-/releases) and extract it into `hlds/cstrike/`.
2. Add `reze_mm_i386.so` **first** in `hlds/cstrike/addons/metamod/plugins.ini`:

   ```ini
   linux addons/reze/dlls/reze_mm_i386.so
   ; linux addons/amxmodx/dlls/amxmodx_mm_i386.so  ; uncomment to keep existing .amxx plugins
   ; linux addons/yapb/bin/yapb.so  ; only if you explicitly installed optional YaPB
   ```

   (or copy a tracked template from the extracted tarball: `cp configs/plugins-metamod-native.ini addons/metamod/plugins.ini`, run from `hlds/cstrike/`).
3. Set up zero-AMXX admins: `cp configs/users.ini.example hlds/cstrike/addons/reze/configs/users.ini` and add your admins (this file survives `deploy.sh --clean`). See also `configs/server.cfg.example` for a recommended `server.cfg` (`sv_downloadurl` pointing at the FastDL sidecar, `reze_native_standalone "1"`, `reze_enable_selftests "0"`).
4. Start the FastDL sidecar (static downloads + `/rpg` web UI) from the extracted layout, then the game server:

   ```bash
   cd hlds/cstrike && ./scripts/fastdl.sh start    # serves on FASTDL_PORT, default 8080
   ./start.sh                                       # from the repo root; or hlds_run directly
   ```

5. Edit settings in `hlds/cstrike/addons/reze/configs/*.json` and run `reze_reload` in console to apply changes live (JS changes: `reze_js_reload`).

### Reproducible Linux build and server containers (x86_64)

Docker Desktop/Engine on an x86_64 engine and Python 3 are required. The pinned Linux
`amd64` images include an i386 toolchain/runtime and a persistent ReHLDS server
runtime. Everything is copied into a dedicated named volume, without mounting your
live server or copying Git credentials:

```bash
./scripts/docker.sh image
./scripts/docker.sh doctor
./scripts/docker.sh verify       # provision assets, build/deploy, GitOps check, all 3 HLDS scenarios

./scripts/docker.sh server --game-port 27123
./scripts/docker.sh logs --follow
./scripts/docker.sh stop
```

Stage new source files before running (no commit needed), or pass `--include-untracked`
before the command. Later iterations can use `./scripts/docker.sh test`; custom scenarios
are accepted as `./scripts/docker.sh test tests/example.scenario`. See
[container operations](docs/OPERATIONS.md#linux-development-container) for local asset
bundles, logs, optional YaPB, and volume lifecycle.

The production command deliberately requires a native x86_64 Docker context. Apple
Silicon and other ARM emulation currently cannot reliably initialize ReHLDS/Steam's
32-bit filesystem interface; the CLI exits with that diagnosis instead of entering a
restart loop. On any Intel/AMD Windows, macOS, or Linux Docker host, the same commands
provision and run the server.

For the verified Docker/Rosetta/QEMU limitations and an explicitly unverified
experimental x86_64 Colima workflow, see
[Apple Silicon container notes](docs/APPLE_SILICON.md).

### One-command release image

The GitLab release pipeline also publishes a registry image for server owners who do
not want to clone or build ReZE. A disposable try-out needs only one command:

```bash
docker run -d --name reze --restart unless-stopped --platform linux/amd64 \
  -p 27015:27099/udp -p 27015:27099/tcp \
  registry.gitlab.com/loicck/reze/server:latest
docker logs -f reze
```

Players connect to the conventional host port `27015`; HLDS keeps using the
container's isolated `27099` port internally. Container restarts retain `/data`.
For a permanent server, add `docker volume create reze-data` and
`-v reze-data:/data` so data is also retained when the container is removed and
recreated for an image update.

The image already contains the tagged ReZE release, ReHLDS, ReGameDLL, Metamod-R,
FastDL, maps, and models in native standalone mode. On its first start only, it downloads Valve
HLDS AppID 90 from SteamCMD into the persistent `/data` volume. This network download
cannot legally be redistributed inside the image, and is skipped on later starts.
Pulling a newer `:latest` updates managed code/binaries while preserving owner-edited
server, plugin, and ReZE configuration. `:latest` and `:edge` both follow the latest
tested `main` build; published SemVer tags remain immutable for pinned deployments.

## Commands

All commands are typed in chat (`say`/`say_team`, `/` or `!` prefix) or the server console/RCON.

- **Players:** `M` / `/ze` / `/menu` / `/main` (Main Menu) · `/shop` `/zshop` `/items`, `/skills`, `/skill <key>`, `/buy <key>` · `/class`, `/zclass` · `/guns` `/weapons` · `/credits` `/money` `/bal`, `/ap` `/ammo`, `/xp`, `/level` `/lvl` · `/hud` `/hudmenu` `/hudmode` `/prefs`, `/speed` `/speedometer` · `/register`, `/login`, `/changepass`, `/profile`, `/top` · `/rpg` `/rpgmenu` `/tree` `/feats` `/bonuses` `/stats` · `/rtv`, `/nominate <map>` `/nom`, `/mapvote` · `/vl` `/voteleader` `/leader`, `/lmenu`, `/mark` · `/ping` `/radar` · `/hide`, `/unstuck` `/stuck`, `/spec`, `/join` `/play`, `/help` `/commands`
- **Materia & editors (admin):** carried as a second pistol — `2` + Left-Click (or `E`) to cast (`/cast`, `/use`), `G` to throw (`/dropmateria`) · `/entwatch` `/ew` · `/bossedit`, `/laseredit`, `/materiaedit`, `/zones`, `/boss`, `/lasers`, `/materia` · `/escalation` `/campaign` · `/zeadmin`
- **Console/RCON:** `reze_reload` (JSON), `reze_js_reload` / `reze_scripts_reload` (JS hot-reload), `reze_status`, `reze_native_status`, `reze_js_perf_dump`, `reze_js_perf_reset`, `reze_bsp_dump`, `reze_map_profile`, `reze_entdump`, `reze_escalation`, `reze_mode`, `reze_infect`, `reze_human`, `reze_respawn`, `reze_endround`, `reze_restart`, `reze_map`/`amx_map`, `reze_givexp`, `reze_giveap`, `reze_setlevel`, `reze_slay`, `reze_noclip`, `reze_god`, `reze_tp`, `reze_semiclip`, `reze_admin`, `reze_boss_*`, `reze_laser_*`, `reze_materia_*`, `reze_zone_export`/`reze_laser_export`/`reze_boss_export`/`reze_materia_export`, `reze_setleader`, `reze_rpg`/`reze_tree`, `reze_rpg_respec`, `reze_rpg_unlockfeat`, `reze_radar_status`, `reze_maps`, `reze_profile_*`, `reze_perf`

## Docs

- [Server Setup & Operations](docs/OPERATIONS.md) — Launcher options (`./start.sh`), SteamCMD, C++ build, cvars, and test harness
- [GitOps & Releases](docs/GITOPS.md) — SemVer `VERSION`, CI pipelines, and repo structure
- [Native Architecture](docs/NATIVE_ARCHITECTURE.md) — C++20 Metamod host & QuickJS-ng bridge
- [Modding Guide](docs/MODDING_GUIDE.md) — Customizing classes, weapons, shop items, and addons
- [Developer Handoff](docs/MISTRAL_HANDOFF.md) — Full `reze` JS SDK reference and gotchas

## Sources

1. `raheem-cs/Zombie-Escape` (`plugins-zombie_escape.ini`, MySQL coins, ReAPI modular AMXX addons) — https://github.com/raheem-cs/Zombie-Escape · https://github.com/s1lentq/reapi
2. Native HLDS/Metamod/QuickJS-ng stack — https://github.com/rehlds/ReHLDS · https://github.com/s1lentq/ReGameDLL_CS · https://github.com/theAsmodai/metamod-r · https://github.com/quickjs-ng/quickjs
3. Native Metamod semiclip removing `AddToFullPack` — https://github.com/s1lentq/resemiclip
4. AMX Mod X Pawn scripting framework — https://github.com/alliedmodders/amxmodx

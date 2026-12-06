<div align="center">

<a href="https://reze.lolocloud.xyz">
  <img src="docs/assets/banner.svg" alt="ReZE — Zombie Escape Engine for CS 1.6 ReHLDS" width="100%" />
</a>

<br />

[![Pipeline Status](https://gitlab.com/LoicCK/reze/badges/main/pipeline.svg)](https://gitlab.com/LoicCK/reze/-/pipelines)
[![Latest Release](https://gitlab.com/LoicCK/reze/-/badges/release.svg)](https://gitlab.com/LoicCK/reze/-/releases)
[![License: MIT](https://img.shields.io/badge/License-MIT-F59E0B?style=flat-square&labelColor=121418)](LICENSE)
[![Platform](https://img.shields.io/badge/Platform-Linux%20x86__64%20%2F%20i386-34D399?style=flat-square&labelColor=121418)](#quick-start)
[![Stack](https://img.shields.io/badge/Stack-ReHLDS%20%C2%B7%20C%2B%2B20%20%C2%B7%20QuickJS--ng-F4F4F5?style=flat-square&labelColor=121418)](#architecture)

<p>
  <strong>A modern Zombie Escape engine for CS 1.6 ReHLDS servers.</strong><br />
  Replace 25 fragile core <code>.amxx</code> files with one Metamod-R plugin (<code>reze_mm_i386.so</code>),<br />
  in-game 3D map editors, installer-managed YaPB bots, zero-restart live reloads —<br />
  <strong>and drop-in compatibility with Escapers-Zone ZE 1.x &amp; Rebuild 1.x Extra Items and Gameplay plugins.</strong>
</p>

<p>
  <a href="https://reze.lolocloud.xyz"><strong>Website</strong></a> ·
  <a href="https://gitlab.com/LoicCK/reze/-/releases">Releases</a> ·
  <a href="#quick-start">Quick Start</a> ·
  <a href="#why-reze">Features</a> ·
  <a href="#architecture">Architecture</a> ·
  <a href="#essential-commands">Commands</a> ·
  <a href="#documentation">Docs</a> ·
  <a href="CHANGELOG.md">Changelog</a>
</p>

</div>

---

## Why ReZE?

| Capability | What You Get |
| :--- | :--- |
| **3D In-Game Editors** | Fly around any live map with `/bossedit`, `/laseredit`, and `/materiaedit` to place shootable bosses, telegraphed abilities, patrol paths, temporary walls, escape timers, 60 Hz laser gauntlets, and pickupable Materia — saved per map as JSON with zero Hammer work. |
| **32-Player Native Speed** | Semiclip (`SV_AllowPhysent`), teammate `/hide`, 60 Hz swept laser collision, and BSP parsing run natively in C++20 instead of Pawn frame hooks. |
| **Zero-Restart Live Tuning** | Edit zombie classes, knockback, weapons, or shop items in JSON and apply mid-round via `reze_reload` — or atomically hot-swap JS modules with automatic rollback via `reze_js_reload`. |
| **Full ZE Kit + `/rpg` Web UI** | Ships complete out of the box: customizable zombie classes (`classes.json`), custom knockback, 5 grenades (Napalm, Frost, Flare, Infect, Jump), 7 Materia + EntWatch HUD, Ammo Points & XP, Vote-Leader (`/vl`), minimap `/ping`, Escalation mode, Bhop speedometer, and a persistent RPG Skill Tree served via the FastDL `/rpg` web UI. |
| **Managed YaPB Bots** | Fresh installs ship pinned YaPB 4.8.1432; ReZE controls quota and owner-configured ZE stage goals through `reze_bot_quota` and the native adapter. |
| **Auto Map Profiling** | Automatically detects buttons, breakables, and defend timers whenever any `ze_` map loads. |
| **Escapers-Zone Drop-In Compatibility** | Keep your existing **Extra Items** (custom weapons, VIP guns, gadgets) and **Extra Gameplay** plugins (classes, gamemodes, rewards, effects) from **both Classic ZE 1.x and ZE Rebuild 1.x at the same time** via `reze_ez_amxx_i386.so` — items appear straight in ReZE's `/shop`, share Ammo Points & XP/Levels, and use native weapon model hooks with zero `.sma` rewrites. See the [Escapers-Zone Compatibility Guide](docs/ESCAPERS_ZONE_COMPAT.md). |
| **Standalone or Parallel AMXX** | Run 100% zero-AMXX standalone for maximum lean speed, or keep AMX Mod X loaded alongside ReZE for Escapers-Zone plugins plus your existing VIP, ban, admin, and rank `.amxx` plugins. |

---

## Quick Start

### Option 1 — Docker Release Image (Fastest)

Run a pre-assembled, standalone ReZE server (ReHLDS, ReGameDLL, Metamod-R, FastDL, maps, and models included) in one command on any native **Linux `x86_64`** Docker host:

```bash
docker volume create reze-data
docker run -d --name reze --restart unless-stopped --platform linux/amd64 \
  -p 27015:27099/udp -p 27015:27099/tcp \
  -v reze-data:/data \
  registry.gitlab.com/loicck/reze/server:beta
docker logs -f reze
```

> Players connect on standard port `27015` (mapped to the container's isolated `27099`). On first boot only, the container downloads Valve HLDS AppID `90` via SteamCMD into `/data`; subsequent restarts skip the download. ReZE is currently on the `3.0.0` beta line: `:beta` moves only to beta builds, while `:latest` remains stable-only. Pin the full prerelease tag (for example, `:v3.0.0-beta.1`) for reproducible playtesting.

For a disposable test instance that follows the newest published `:beta`
image, use the updater instead of typing `pull`, `rm`, and `run` every time:

```bash
./scripts/update-test-server.sh --tag beta
./scripts/update-test-server.sh --tag beta --map ze_jurassicpark4 --maxplayers 16
./scripts/update-test-server.sh --tag v3.0.0-beta.1
docker logs -f reze-test
```

It replaces only the `reze-test` container and keeps `reze-test-data:/data`
between updates. The default host port is isolated `27099`; port `27015` is
explicitly refused. Use `--name`, `--port`, `--volume`, `--env-file`, or
`--image` for another test instance, and `--dry-run` to preview the commands.

### Option 2 — Native Linux Fresh Server (`install.sh`)

Provisions 32-bit OS packages (`apt`/`dnf`/`pacman`), SteamCMD AppID `90` (`steam_legacy`), ReHLDS, ReGameDLL_CS, Metamod-R, ReZE Native, custom models, and the `ze_jurassicpark4`, `ze_parkour_fabi`, and `ze_potc_fabi` maps, verifies boot on isolated port `27099`, and starts the server:

```bash
git clone --branch v3.0.0-beta.1 --depth 1 https://gitlab.com/LoicCK/reze.git reze
cd reze
./scripts/install.sh --start
```

Always execute `install.sh` from an immutable release tag; piping mutable
`main`-branch content directly into a shell is intentionally unsupported.

| Common Flag | Effect |
| :--- | :--- |
| `--prebuilt` | Download the verified GitLab Release `reze_mm_i386.so` instead of compiling C++ locally |
| `--no-amxx` | Pure zero-AMXX standalone stack |
| `--with-yapb` | Install YaPB (accepted explicitly; enabled by default) |
| `--no-yapb` | Skip YaPB installation without removing an existing install |
| `--admin-steamid STEAM_0:X:Y` | Pre-register yourself as full admin in `addons/reze/configs/users.ini` |
| `--pack-assets` / `--assets-archive <file>` | Bundle or restore local models and maps when moving between machines |

See [Fresh-machine setup](docs/OPERATIONS.md#fresh-machine-setup-scriptsinstallsh) for full installer options and Ubuntu/WSL archive troubleshooting.

<details>
<summary><strong>Option 3 — Manual Release Tarball (Existing ReHLDS Server)</strong></summary>

<br />

1. Download `reze-native-vX.Y.Z.tar.gz` from [GitLab Releases](https://gitlab.com/LoicCK/reze/-/releases) and extract it into `hlds/cstrike/`.
2. Load `reze_mm_i386.so` **first** in `hlds/cstrike/addons/metamod/plugins.ini` (or copy `configs/plugins-metamod-native.ini` from `hlds/cstrike/`):

   ```ini
   linux addons/reze/dlls/reze_mm_i386.so
   ; linux addons/amxmodx/dlls/amxmodx_mm_i386.so  ; uncomment to keep existing .amxx plugins
   linux addons/yapb/bin/yapb.so                    ; default installer-managed bot plugin
   ```

3. Configure zero-AMXX admins (persists across `deploy.sh --clean`) and check `configs/server.cfg.example`:

   ```bash
   cp configs/users.ini.example hlds/cstrike/addons/reze/configs/users.ini
   ```

4. Start the FastDL sidecar (static downloads + `/rpg` web UI) and the game server:

   ```bash
   cd hlds/cstrike && ./scripts/fastdl.sh start    # serves on FASTDL_PORT (default 8080)
   ./start.sh                                       # from repo root, or hlds_run directly
   ```

5. Tune `hlds/cstrike/addons/reze/configs/*.json` and run `reze_reload` in console to apply live (`reze_js_reload` for JS edits).

</details>

<details>
<summary><strong>Apple Silicon Developer Workflow — Fast Local Build, Test & Server</strong></summary>

<br />

Docker Desktop can compile ReZE, but cannot reliably run its 32-bit Steam/HLDS
runtime. On Apple Silicon, use the repository wrapper to combine:

1. an ARM64-native i686 cross-compiler in Docker Desktop;
2. a persistent accelerated x86_64 Lima/Hybrid-Hypervisor VM for HLDS.

```bash
./scripts/mac-dev.sh setup
./scripts/mac-dev.sh test
./scripts/mac-dev.sh server
./scripts/mac-dev.sh logs --follow
./scripts/mac-dev.sh shutdown
```

`setup` pins and builds the experimental Hybrid Hypervisor under
`~/.cache/reze/`, creates `reze-x86-hybrid`, and provisions Steam/HLDS once.
Subsequent `test` calls cross-compile only changed C++ and transfer a
source-fingerprinted `.so` into the persistent x86 Docker volume. The wrapper
never changes the active global Docker context.

This path is for functional development. Final release/performance verification
still runs on native Linux x86_64. See [Apple Silicon notes](docs/APPLE_SILICON.md)
and [container operations](docs/OPERATIONS.md#apple-silicon-development).

</details>

<details>
<summary><strong>Developer Workflow — Reproducible Linux Build & Test Containers (<code>./scripts/docker.sh</code>)</strong></summary>

<br />

Requires Docker on a native **x86_64** engine and Python 3. Runs inside an isolated named volume without touching your live server or copying Git credentials:

```bash
./scripts/docker.sh image
./scripts/docker.sh doctor
./scripts/docker.sh verify                       # provision, build, GitOps check, all 3 HLDS scenarios

./scripts/docker.sh server --game-port 27123
./scripts/docker.sh logs --follow
./scripts/docker.sh stop
```

Stage new files before running (no commit needed) or pass `--include-untracked`
before the subcommand. See [Linux development container](docs/OPERATIONS.md#linux-development-container)
for asset bundles and volume management, and [Apple Silicon notes](docs/APPLE_SILICON.md)
for ARM/Rosetta limits and the accelerated local workflow.

</details>

---

## Architecture

```mermaid
flowchart LR
    HLDS["ReHLDS + ReGameDLL_CS · Metamod-R"] --> Native["reze_mm_i386.so (C++20): Semiclip · Lasers · BSP · YaPB Adapter"]
    HLDS --> YaPB["yapb.so 4.8.1432: Navigation · Combat · Bot Motor"]
    Native <--> YaPB
    Native <--> VM["QuickJS-ng (ES2023): Gameplay · 3D Editors · RPG"]
    EZ["Escapers-Zone .amxx (ZE 1.x & Rebuild 1.x)"] <--> EZBridge["reze_ez_amxx_i386.so (Optional AMXX Bridge)"]
    EZBridge <--> Native
    JSON["configs/reze/*.json (reze_reload)"] --> VM
    FastDL["FastDL Sidecar (Assets + /rpg UI)"] <--> VM
```

Hot-path physics, semiclip, swept laser hit detection, and BSP parsing stay in **C++20**. Pinned YaPB 4.8.1432 owns bot creation, navigation, movement, combat, and stuck recovery; ReZE exposes a thin native adapter for quota/status and owner-configured ZE goals, while game modes, classes, shop items, RPG progression, and 3D editors run in a watchdog-guarded **QuickJS-ng** VM (`25 ms` per callback / `80 ms` per event) with atomic mid-round hot-reload. When AMX Mod X is loaded in parallel, the optional `reze_ez_amxx_i386.so` module exposes **185+ Escapers-Zone natives, 36 forwards, 21 libraries, and 14 XVars** synchronously over a same-process C ABI — with zero overhead when AMXX is not loaded. See [Native Architecture](docs/NATIVE_ARCHITECTURE.md) and [Escapers-Zone Compatibility](docs/ESCAPERS_ZONE_COMPAT.md).

---

## Compared to Other CS 1.6 ZE Plugins

| | **ReZE** | **ReAPI AMXX ZE** (`raheem-cs`) | **Classic Dias ZE** |
| :--- | :--- | :--- | :--- |
| **Plugin Stack** | ReZE + YaPB Metamod `.so` files + ES2023 JS | AMXX + ReAPI + 20+ `.amxx` files | Legacy HLDS + Orpheu |
| **Semiclip & `/hide`** | Built-in C++ (`SV_AllowPhysent`) | Separate plugins (`AddToFullPack` cost) | Separate plugins |
| **Bosses & Lasers** | Live `/bossedit` & `/laseredit` | Hammer entities / custom `.sma` | Hammer entities / `.sma` |
| **Live Reload** | Mid-round JSON & atomic JS reload | `.ini`/cvars; recompile `.sma` for code | Edit & recompile `.sma` |
| **Scripting** | ES2023 JS + watchdog | Pawn (`Array`/`Trie`, native calls) | Pawn + Orpheu |
| **Escapers-Zone Plugins** | **Both** Classic ZE 1.x & Rebuild 1.x `.amxx` simultaneously (`reze_ez_amxx_i386.so`) | Classic ZE 1.x or Rebuild 1.x only (incompatible APIs) | Legacy addons only |
| **Bots & Addons** | Default YaPB bots + optional parallel AMXX | External bots (YaPB) + MySQL/AMXX addons | Legacy addons |

<details>
<summary>References & Sources</summary>

1. `raheem-cs/Zombie-Escape` (`plugins-zombie_escape.ini`, MySQL coins, ReAPI modular AMXX addons) — https://github.com/raheem-cs/Zombie-Escape · https://github.com/s1lentq/reapi
2. Native HLDS/Metamod/QuickJS-ng stack — https://github.com/rehlds/ReHLDS · https://github.com/s1lentq/ReGameDLL_CS · https://github.com/theAsmodai/metamod-r · https://github.com/quickjs-ng/quickjs
3. Native Metamod semiclip removing `AddToFullPack` — https://github.com/s1lentq/resemiclip
4. AMX Mod X Pawn scripting framework — https://github.com/alliedmodders/amxmodx

</details>

---

## Essential Commands

Chat commands work in `say` / `say_team` with `/` or `!` prefix.

| Scope | Commands | Purpose |
| :--- | :--- | :--- |
| **Menus & Loadout** | `M` · `/ze` · `/class` · `/guns` · `/shop` | Main menu, zombie classes, human weapons, Extra Items |
| **RPG & Economy** | `/rpg` · `/tree` · `/ap` · `/xp` · `/profile` · `/top` | RPG skill web, Ammo Points, XP, accounts & leaderboard |
| **Team & Map Flow** | `/vl` · `/mark` · `/ping` · `/rtv` · `/nominate` | Vote-Leader, leader markers, minimap ping, map voting |
| **Player QoL** | `/hide` · `/hud` · `/speed` · `/unstuck` · `/help` | Teammate visibility, HUD prefs, Bhop speedometer |
| **Materia** | `2` + Click (or `E`) · `G` · `/entwatch` | Cast equipped Materia, throw/drop Materia, EntWatch HUD |
| **3D Editors (Admin)** | `/bossedit` · `/laseredit` · `/materiaedit` · `/zones` · `/zeadmin` | Live in-game boss, laser, Materia, zone & admin studios |
| **Live Reload (RCON)** | `reze_reload` · `reze_js_reload` | Hot-reload JSON configs or atomically swap JS mid-round |
| **Diagnostics (RCON)** | `reze_status` · `reze_native_status` · `reze_js_lifecycle` · `reze_map_profile` · `reze_js_perf_dump` | Engine health, module lifecycle, BSP profile, and JS micro-profiler snapshots |

See the complete player, editor, and RCON command list in [Command Reference](docs/MODDING_GUIDE.md#5-command-reference).

---

## Documentation

| Guide | What's Inside |
| :--- | :--- |
| [Server Setup & Operations](docs/OPERATIONS.md) | `./scripts/install.sh`, `./start.sh`, Docker workflows, SteamCMD, C++ build, cvars, and test harness |
| [Escapers-Zone Compatibility](docs/ESCAPERS_ZONE_COMPAT.md) | Run Classic ZE 1.x & ZE Rebuild 1.x Extra Items & Extra Gameplay `.amxx` plugins natively on ReZE |
| [Modding & Config Guide](docs/MODDING_GUIDE.md) | Cascading JSON configs, onboarding `ze_` maps, custom classes/weapons/addons, and full command reference |
| [Modder API Reference](docs/REZE_API.md) | Generated QuickJS namespaces, methods, events, player/entity interfaces, mutability, and machine-readable JSON manifest |
| [Native Architecture](docs/NATIVE_ARCHITECTURE.md) | C++20 Metamod-R host, ReHLDS/ReGameDLL hooks, QuickJS-ng bridge, BSP parser, and 60 Hz subsystems |
| [Bot Architecture Audit](docs/BOT_RESEARCH_2026.md) | Current bot implementation diagnosis, 2026 alternatives, and the recommended YaPB hybrid spike |
| [GitOps & Releases](docs/GITOPS.md) | SemVer `VERSION`, `./scripts/deploy.sh`, CI pipelines, and repository layout |
| [Apple Silicon Notes](docs/APPLE_SILICON.md) | Verified Docker/Rosetta/QEMU boundaries and native x86_64 validation workflow |
| [Changelog](CHANGELOG.md) | Release history and notable changes |

---

<div align="center">
  <sub>Released under the <a href="LICENSE">MIT License</a> · Built for the CS 1.6 Zombie Escape community.</sub>
</div>

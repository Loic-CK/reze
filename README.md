<div align="center">

<a href="https://reze.lolocloud.xyz">
  <img src="docs/assets/banner.svg" alt="ReZE — Zombie Escape Engine for CS 1.6 ReHLDS" width="100%" />
</a>

<br />

[![Pipeline Status](https://gitlab.com/LoicCK/reze/badges/main/pipeline.svg)](https://gitlab.com/LoicCK/reze/-/pipelines)
[![Latest Release](https://gitlab.com/LoicCK/reze/-/badges/release.svg)](https://gitlab.com/LoicCK/reze/-/releases)
[![Channel: Active Beta](https://img.shields.io/badge/Channel-Active%20Beta%20(%3Abeta)-F59E0B?style=flat-square&labelColor=121418)](#quick-start)
[![License: MIT](https://img.shields.io/badge/License-MIT-F59E0B?style=flat-square&labelColor=121418)](LICENSE)
[![Platform](https://img.shields.io/badge/Platform-Linux%20x86__64%20%2F%20i386-34D399?style=flat-square&labelColor=121418)](#quick-start)
[![Stack](https://img.shields.io/badge/Stack-ReHLDS%20%C2%B7%20C%2B%2B20%20%C2%B7%20QuickJS--ng-F4F4F5?style=flat-square&labelColor=121418)](#architecture)

<h3>Zombie Escape your players won't leave.</h3>

<p>
  Replace 25 fragile core <code>.amxx</code> files with one native Metamod-R engine (<code>reze_mm_i386.so</code>).<br />
  Build bosses, 60 Hz lasers, Materia, and a 104-node RPG Skill Tree live in-game —<br />
  <strong>with managed YaPB bots, zero-restart reloads, and drop-in Escapers-Zone ZE 1.x &amp; Rebuild 1.x AMXX compatibility.</strong>
</p>

<p>
  <a href="https://reze.lolocloud.xyz"><strong>Website</strong></a> ·
  <a href="https://gitlab.com/LoicCK/reze/-/releases"><strong>Releases</strong></a> ·
  <a href="#quick-start">Quick Start</a> ·
  <a href="#why-switch">Why Switch</a> ·
  <a href="#features">Features</a> ·
  <a href="#rpg-skill-tree">RPG Skill Tree</a> ·
  <a href="#architecture">Architecture</a> ·
  <a href="#essential-commands">Commands</a> ·
  <a href="#documentation">Docs</a> ·
  <a href="CHANGELOG.md">Changelog</a>
</p>

<p>
  <sub>Linux x86_64 dedicated server for CS 1.6 ReHLDS · Open-source (MIT) · Active beta on the <code>:beta</code> Docker channel.</sub>
</p>

</div>

---

## Why Switch

<p align="center">
  <img src="docs/assets/banner-switch.svg" alt="Why Server Owners Switch — Run a Zombie Escape server without the headaches" width="100%" />
</p>

- **One native plugin, not 25+ `.amxx` files** — Replace fragile Pawn load orders with `reze_mm_i386.so`, standalone or alongside AMX Mod X.
- **Smooth 32-player holds** — C++20 `SV_AllowPhysent` semiclip, packet-level `/hide`, and managed YaPB bots keep server FPS rock-solid.
- **Zero Hammer work** — Fly around any live map to place moving bosses, 60 Hz laser gauntlets, and Materia crystals in-game.
- **Zero-restart live tuning** — Edit readable JSON configs (`reze_reload`) or swap ES2023 gameplay modules (`reze_js_reload`) mid-round with zero kicks.
- **Run both Escapers-Zone eras together** — Keep Classic ZE 1.x and ZE Rebuild 1.x Extra Items &amp; Gameplay `.amxx` plugins running simultaneously via `reze_ez_amxx_i386.so`.

<details>
<summary><strong>Compare ReZE vs. ReAPI AMXX (raheem-cs) &amp; Classic Dias ZE</strong></summary>

<br />

| Capability | **ReZE Native** | **ReAPI AMXX** (`raheem-cs`) | **Classic Dias ZE** |
| :--- | :--- | :--- | :--- |
| **Install Footprint** | `1` native `.so` + readable JSON configs | 20–25+ `.amxx` plugins + ReAPI includes | 15–20+ legacy `.amxx` scripts |
| **32-Slot Semiclip &amp; `/hide`** | C++20 `SV_AllowPhysent` &amp; packet-level `AddToFullPack` | AMXX hookchains / Pawn per-frame loops | Heavy FakeMeta / entity think spikes |
| **Bosses, Lasers &amp; Materia** | Built-in 60 Hz native engines + 3D in-game studios | Separate third-party plugins &amp; `.ini` coords | Hardcoded map triggers or Hammer edits |
| **Config &amp; Balance Tuning** | Cascading JSON + live `reze_reload` (zero restart) | Edit `.cfg`/`.sma` + recompile + map change | Recompile `.sma` + full server restart |
| **Escapers-Zone Plugins** | Drop-in ZE 1.x &amp; Rebuild 1.x bridge (185+ natives) | Single API generation only | Legacy ZE 1.x only |
| **Managed Bots** | Pinned YaPB 4.8.1432 + ZE goal adapter | Manual third-party bot setup | Manual PODBot / YaPB wiring |
| **Player Progression** | Built-in 104-node RPG Skill Tree + 18 Feats + `/rpg` UI | External XP/level plugins &amp; custom DB | External addons |
| **New `ze_*` Map Setup** | ~0.25 ms BSP v30 auto-profiler + per-map JSON | Manual map config &amp; button timing files | Manual config files per map |

**References &amp; Sources:**
1. `raheem-cs/Zombie-Escape` (`plugins-zombie_escape.ini`, MySQL coins, ReAPI modular AMXX addons) — https://github.com/raheem-cs/Zombie-Escape · https://github.com/s1lentq/reapi
2. Native HLDS/Metamod/QuickJS-ng stack — https://github.com/rehlds/ReHLDS · https://github.com/s1lentq/ReGameDLL_CS · https://github.com/theAsmodai/metamod-r · https://github.com/quickjs-ng/quickjs
3. Native Metamod semiclip removing `AddToFullPack` — https://github.com/s1lentq/resemiclip
4. AMX Mod X Pawn scripting framework — https://github.com/alliedmodders/amxmodx

</details>

---

## Features

<p align="center">
  <img src="docs/assets/banner-features.svg" alt="Everything you need to keep 32 slots full" width="100%" />
</p>

- **Customize Any Map Without Hammer** — Fly straight into your live server with `/bossedit`, `/laseredit`, and `/materiaedit` to place shootable bosses with 3D HP bars &amp; rising damage popups, 60 Hz swept laser gauntlets, and Materia pickups — saved per map in clean JSON.
- **Lag-Free 32-Player Holds &amp; Managed Bots** — Native C++ teammate semiclip, packet-level `/hide`, fast-bhop, double-jump, and swept laser hits pair with pinned YaPB 4.8.1432 bots configured for ZE escapes and automatic `reze_bot_quota`.
- **Complete ZE Kit Out of the Box** — 5 customizable Zombie classes (`classes.json`), 5 custom grenades, 7 Materia with HUD Channel 3 EntWatch, 4-channel Hybrid HUD, Vote-Leader (`/vl`), minimap `/ping`, `/rtv` map voting, Escalation mode, and a 104-node RPG Skill Tree.
- **Keep Your Escapers-Zone &amp; AMXX Plugins** — Run 100% standalone with zero AMXX, or load AMX Mod X alongside ReZE: `reze_ez_amxx_i386.so` exposes **185+ EZ natives, 36 forwards, 21 libraries, and 14 XVars** to run Classic ZE 1.x and Rebuild 1.x plugins together with zero `.sma` rewrites. See [Escapers-Zone Compatibility](docs/ESCAPERS_ZONE_COMPAT.md).

<details>
<summary><strong>Browse Included Studios, Bosses, Materia, Zombie Classes &amp; Grenades</strong></summary>

<br />

- **3D In-Game Studios**
  - `/bossedit` — Moving shootable bosses, 3D floating HP bars &amp; damage popups, patrol routes, temporary walls, telegraphed AoE abilities, automatic HP scaling per alive human, enrage at &le;35% HP.
  - `/laseredit` — Drop emitter + endpoint corridors for Low, High, Diagonal &amp; Stagger waves with 0.75s warning telegraphs and non-lethal preview mode.
  - `/materiaedit` — Place pickupable elemental Materia crystals with Slot 2 pistol controls, Channel 3 EntWatch HUD, and minimap radar icons.
- **4 Boss Presets**
  - **Gargantua** (`models/garg.mdl`) — `6,000 + 700/human` HP · `225 u/s` · Radial Shockwave Slam, Swept Boss Laser, Bull-Rush Charge (+ Enrage &le;35% HP).
  - **Xen Overlord** (`models/controller.mdl`) — `4,500 + 600/human` HP · `225 u/s` · Hovering (56u), Gravity Pull/Push Vortex, Homing Plasma Orbs, Swept Boss Laser.
  - **Alien Ravager** (`models/agrunt.mdl`) — `4,000 + 550/human` HP · `250 u/s` · Fast rusher, Bull-Rush Charge, Homing Plasma Orbs, Radial Shockwave Slam.
  - **Gonarch Matriarch** (`models/big_mom.mdl`) — `8,000 + 850/human` HP · `205 u/s` · High-HP siege tank, Radial Shockwave Slam, Shock Push/Pull Vortex, Homing Plasma Orbs.
- **7 Elemental Materia** *(Slot 2 · Cast `2` + Click or `E` · Drop `G`)*
  - **Heal** (`55s` CD · `260u` · `5s`) — Restores human HP/armor and grants a brief speed boost in a pulsing emerald aura.
  - **Wind** (`50s` CD · `340u` · Instant) — Unleashes a high-impulse radial gale blast pushing pursuing zombies away.
  - **Gravity** (`60s` CD · `260u` · `5s`) — Pulls and slows infected inside a singularity vortex projected ahead of the carrier.
  - **Earth Wall** (`65s` CD · `160u` · `7s`) — Erects a temporary physical barricade wall blocking zombie rush lanes.
  - **Frost** (`55s` CD · `280u` · `4s`) — Flash-freezes infected inside the zone with cryo shockwave rings.
  - **Fire** (`50s` CD · `260u` · `4s`) — Detonates an incendiary blast followed by burn waves that shred zombie push momentum.
  - **Ammo** (`55s` CD · `240u` · `7s`) — Continuously replenishes magazine &amp; reserve ammo for nearby holding humans.
- **5 Zombie Strains** *(`20,000` base HP default in `classes.json`)*
  - **Classic** (`zm_classic`) — `260` speed · `0.62x` gravity · `1.0x` KB res · `1.0x` DMG.
  - **Fast** (`zm_fast`) — `290` speed · `0.58x` gravity · `1.15x` KB res · `1.0x` DMG.
  - **Tank** (`zm_heavy`) — `235` speed · `0.68x` gravity · `0.65x` KB res · `1.15x` DMG.
  - **Mother Zombie** (`zm_mother`, First Zombie) — `270` speed · `0.60x` gravity · `0.80x` KB res · `1.1x` DMG.
  - **Nemesis** (`zm_nemesis`, Boss Role) — `285` speed · `0.60x` gravity · `0.45x` KB res · `2.5x` DMG.
- **5 Custom Grenades**
  - **Napalm** (Human · HE) — `240u` radius · `20 DPS` for `5s` · `0.80x` slow.
  - **Frost** (Human · Flash) — `240u` radius · `3s` full freeze shockwave.
  - **Flare** (Human · Smoke) — `30s` duration · `42u` dynamic light core.
  - **Infection Bomb** (Zombie · HE Shop) — `220u` AoE blast · `25 AP` · `2/map` limit.
  - **Jump Bomb** (Zombie · Smoke / `/jb`) — `240u` radius · `410 up_vel` · `480 push_vel` (1x free on infection).

</details>

Browse interactive catalogs and generate `plugins.ini` + `core.json` presets on **[reze.lolocloud.xyz/features](https://reze.lolocloud.xyz/features)** and the **[Server Configurator](https://reze.lolocloud.xyz/features#config-builder)**.

---

## RPG Skill Tree

<p align="center">
  <img src="docs/assets/banner-rpg.svg" alt="A 104-node RPG Skill Tree built right into CS 1.6" width="100%" />
</p>

Players earn Skill Points from round escapes, boss kills, laser dodges, and infections — unlocking dual Human &amp; Zombie skill webs via `/rpg` or the companion FastDL `/rpg` web UI.

- **Human Keystones** *(Sectors: Firepower · Vanguard · Acrobat · Arcanist)*
  - **Boss Slayer** (`firepower` · Feat: *Gargantua Slayer*) — +25% boss damage, +10% Materia cooldown reduction.
  - **Fortress** (`vanguard` · Feat: *Undying*) — +15 max HP, +25 spawn armor, -6 move speed.
  - **Air Mastery** (`acrobat` · Feat: *Laser Dancer*) — -8% gravity (lighter), +5 move speed.
- **Zombie Keystones** *(Sectors: Juggernaut · Colossus · Apex · Plague)*
  - **Blood Rush** (`juggernaut` · Feat: *Patient Zero*) — On human infect: +40 move speed and -20% knockback taken for 3.5s.
  - **Titan Anchor** (`colossus` · Feat: *Plague Incarnate*) — -10% knockback taken, +10% max HP, -5 move speed.
  - **Plague Lord** (`plague` · Feat: *Epidemic*) — On human infect: heal nearby zombies within 220u for +150 HP.

Simulate levels 1–50, shortest-path SP costs, and shareable builds in the **[104-Node Interactive Skill Planner](https://reze.lolocloud.xyz/features#rpg-skill-tree)**, or customize node caps in `configs/reze/rpg.json` via the [Modding &amp; Config Guide](docs/MODDING_GUIDE.md).

---

## Quick Start

<p align="center">
  <img src="docs/assets/banner-quickstart.svg" alt="Quick Start — Live on your server in minutes" width="100%" />
</p>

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

For a disposable test instance following `:beta` on isolated port `27099` (`27015` is explicitly refused), use `./scripts/update-test-server.sh`:

```bash
./scripts/update-test-server.sh --tag beta
./scripts/update-test-server.sh --tag beta --map ze_jurassicpark4 --maxplayers 16
./scripts/update-test-server.sh --tag v3.0.0-beta.1
docker logs -f reze-test
```

### Option 2 — Native Linux VPS Script (`install.sh`)

Provisions 32-bit OS packages (`apt`/`dnf`/`pacman`), SteamCMD AppID `90` (`steam_legacy`), ReHLDS, ReGameDLL_CS, Metamod-R, ReZE Native, YaPB, custom models, and the `ze_jurassicpark4`, `ze_parkour_fabi`, and `ze_potc_fabi` maps, verifies boot on isolated port `27099`, and starts the server:

```bash
git clone --branch v3.0.0-beta.1 --depth 1 https://gitlab.com/LoicCK/reze.git reze
cd reze
./scripts/install.sh --start
```

Always execute `install.sh` from an immutable release tag; piping mutable `main`-branch content directly into a shell is intentionally unsupported.

- **Common flags:** `--prebuilt` (fetch GitLab Release `reze_mm_i386.so` instead of local C++ build) · `--no-amxx` (pure standalone) · `--with-yapb` / `--no-yapb` (YaPB enabled by default) · `--admin-steamid STEAM_0:X:Y` (write `addons/reze/configs/users.ini`) · `--pack-assets` / `--assets-archive <file>` (bundle/restore local models &amp; maps).
- See [Fresh-machine setup](docs/OPERATIONS.md#fresh-machine-setup-scriptsinstallsh) for full installer options and Ubuntu/WSL archive troubleshooting.

### After Install — Connect &amp; Become Admin

1. **Open VPS firewall:** `sudo ufw allow 27015/udp && sudo ufw allow 27015/tcp`
2. **Join in CS 1.6 console (`~`):** `connect <YOUR_SERVER_IP>:27015`
3. **Admin &amp; bot quota:** Type `status` in CS 1.6 console for `STEAM_0:X:Y`, add it to `addons/reze/configs/users.ini`, and tune `reze_bot_quota` in `server.cfg`.

<details>
<summary><strong>Option 3 — Manual Release Tarball (Existing ReHLDS Server)</strong></summary>

<br />

1. Download `reze-native-vX.Y.Z.tar.gz` from [GitLab Releases](https://gitlab.com/LoicCK/reze/-/releases) and extract it into `hlds/cstrike/`.
2. Load `reze_mm_i386.so` **first** in `hlds/cstrike/addons/metamod/plugins.ini` (or copy `configs/plugins-metamod-native.ini` from `hlds/cstrike/`):

   ```ini
   linux addons/reze/dlls/reze_mm_i386.so
   ; if using ReUnion (47/48), keep above AMXX:
   ; linux addons/reunion/reunion_mm_i386.so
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

5. Verify `meta list` and `reze_status` in server console, tune `hlds/cstrike/addons/reze/configs/*.json`, and run `reze_reload` to apply live (`reze_js_reload` for JS edits).

</details>

<details>
<summary><strong>Apple Silicon Developer Workflow — Fast Local Build, Test &amp; Server</strong></summary>

<br />

Docker Desktop can compile ReZE, but cannot reliably run its 32-bit Steam/HLDS runtime. On Apple Silicon, use the repository wrapper to combine:

1. an ARM64-native i686 cross-compiler in Docker Desktop;
2. a persistent accelerated x86_64 Lima/Hybrid-Hypervisor VM for HLDS.

```bash
./scripts/mac-dev.sh setup
./scripts/mac-dev.sh test
./scripts/mac-dev.sh server
./scripts/mac-dev.sh logs --follow
./scripts/mac-dev.sh shutdown
```

`setup` pins and builds the experimental Hybrid Hypervisor under `~/.cache/reze/`, creates `reze-x86-hybrid`, and provisions Steam/HLDS once. Subsequent `test` calls cross-compile only changed C++ and transfer a source-fingerprinted `.so` into the persistent x86 Docker volume. The wrapper never changes the active global Docker context.

This path is for functional development. Final release/performance verification still runs on native Linux x86_64. See [Apple Silicon notes](docs/APPLE_SILICON.md) and [container operations](docs/OPERATIONS.md#apple-silicon-development).

</details>

<details>
<summary><strong>Developer Workflow — Reproducible Linux Build &amp; Test Containers (<code>./scripts/docker.sh</code>)</strong></summary>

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

Stage new files before running (no commit needed) or pass `--include-untracked` before the subcommand. See [Linux development container](docs/OPERATIONS.md#linux-development-container) for asset bundles and volume management, and [Apple Silicon notes](docs/APPLE_SILICON.md) for ARM/Rosetta limits and the accelerated local workflow.

</details>

---

## Architecture

<p align="center">
  <img src="docs/assets/banner-architecture.svg" alt="System Architecture — C++ owns the hot loop, JavaScript owns the rules" width="100%" />
</p>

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

- **Native C++20 Hot Paths (`-m32 -O2` · Nanosecond Cost):** `SV_AllowPhysent` O(1) team semiclip bitmask, `MM_AddToFullPack` packet-level `/hide` &amp; 3D boss UI culling, `PM_Jump` fast-bhop (`fuser2 = 0`) &amp; double jump, `MM_StartFrame` 60 Hz swept lasers &amp; boss motor, GoldSrc BSP v30 DAG auto-profiler (`~0.25 ms`), and YaPB `IBotModule` 3.6 + same-process C ABI AMXX host (`185+` natives, `36` forwards, `21` libraries, `14` XVars).
- **Embedded QuickJS-ng VM (`libqjs.a` · Microsecond Cost):** Atomic `VmHost` hot-reload (`< 2 ms` swap + error rollback), `25 ms` per-callback / `80 ms` per-event watchdog, typed `reze.d.ts` ES2023 event bus, persistent `reze.state` KV store, plus `modules/*` and `addons/*` (Director, Shop, Hybrid HUD, MapProfile, Bosses, Lasers, Materia, Bots, EZ Compat, RPG).

See [Native Architecture](docs/NATIVE_ARCHITECTURE.md), [Escapers-Zone Compatibility](docs/ESCAPERS_ZONE_COMPAT.md), and [reze.lolocloud.xyz/architecture](https://reze.lolocloud.xyz/architecture).

---

## Essential Commands

<p align="center">
  <img src="docs/assets/banner-commands.svg" alt="Essential Commands — Player, 3D Studio and RCON commands" width="100%" />
</p>

- **Menus &amp; Loadout:** `M` · `/ze` · `/class` · `/guns` · `/shop` — Main menu, zombie/human classes (`/zclass`, `/hclass`), weapons, Extra Items &amp; skills.
- **RPG &amp; Economy:** `/rpg` · `/tree` · `/feats` · `/ap` · `/xp` · `/profile` · `/top` — 104-node RPG Skill Tree, Career Feats, Ammo Points, XP, accounts &amp; leaderboard.
- **Team &amp; Map Flow:** `/vl` · `/mark` · `/ping` · `/rtv` · `/nominate` — Vote-Leader, leader world markers, minimap callout ping, map voting.
- **Player QoL:** `/hide` · `/hud` · `/hudmenu` · `/speed` · `/unstuck` · `/help` — Packet-level teammate `/hide`, HUD presets, Bhop speedometer, hull unstuck.
- **Materia:** `2` + Click (or `E`) · `/use` · `/cast` · `G` · `/dropmateria` · `/entwatch` — Cast carried Materia, throw/drop pickup, toggle Channel 3 EntWatch HUD.
- **3D Editors (Admin):** `/bossedit` · `/laseredit` · `/materiaedit` · `/zones` · `/zeadmin` — Live in-game boss, laser, Materia, zone &amp; admin studios.
- **Live Reload (RCON):** `reze_reload` · `reze_js_reload` — Hot-reload cascading JSON configs or atomically swap ES2023 JS mid-round.
- **Diagnostics &amp; Bots (RCON):** `reze_status` · `reze_native_status` · `reze_bot_quota` · `reze_bot_status` · `reze_js_lifecycle` · `reze_map_profile` · `reze_js_perf_dump` — Engine health, YaPB quota, module lifecycle, BSP profile, and micro-profiler snapshots.

See the complete list in [Command Reference](docs/MODDING_GUIDE.md#5-command-reference) and the searchable [Command Explorer](https://reze.lolocloud.xyz/features#commands).

---

## Documentation

- [Server Setup &amp; Operations](docs/OPERATIONS.md) — `./scripts/install.sh`, `./start.sh`, Docker workflows, SteamCMD, C++ build, cvars, and test harness
- [Escapers-Zone Compatibility](docs/ESCAPERS_ZONE_COMPAT.md) — Run Classic ZE 1.x &amp; ZE Rebuild 1.x Extra Items &amp; Extra Gameplay `.amxx` plugins natively on ReZE
- [Modding &amp; Config Guide](docs/MODDING_GUIDE.md) — Cascading JSON configs, onboarding `ze_` maps, custom classes/weapons/addons, and full command reference
- [Modder API Reference](docs/REZE_API.md) — Generated QuickJS namespaces, methods, events, player/entity interfaces, and `docs/reze-api.json`
- [Native Architecture](docs/NATIVE_ARCHITECTURE.md) — C++20 Metamod-R host, ReHLDS/ReGameDLL hooks, QuickJS-ng bridge, BSP parser, and 60 Hz subsystems
- [Bot Architecture Audit](docs/BOT_RESEARCH_2026.md) — Bot architecture diagnosis, alternatives, and the pinned YaPB adapter design
- [GitOps &amp; Releases](docs/GITOPS.md) — SemVer `VERSION`, `./scripts/deploy.sh`, CI pipelines, and repository layout
- [GCP Cloud Build CI/CD](docs/GCP_CI.md) — Cloud Build verification and release pipeline architecture
- [Apple Silicon Notes](docs/APPLE_SILICON.md) — Verified Docker/Rosetta/QEMU boundaries and native `x86_64` validation workflow
- [Changelog](CHANGELOG.md) — Release history and notable changes
- **Interactive Web Guides &amp; Tools:** [First-Time Server Guide](https://reze.lolocloud.xyz/docs/first-server) · [AMXX Migration Guide](https://reze.lolocloud.xyz/docs/migration-amxx) · [Config Generator](https://reze.lolocloud.xyz/features#config-builder) · [104-Node RPG Planner](https://reze.lolocloud.xyz/features#rpg-skill-tree)

---

<div align="center">
  <sub>Released under the <a href="LICENSE">MIT License</a> · Built for the CS 1.6 Zombie Escape community · <a href="https://reze.lolocloud.xyz">reze.lolocloud.xyz</a> · <a href="https://gitlab.com/LoicCK/reze/-/issues">Report Issues</a></sub>
</div>

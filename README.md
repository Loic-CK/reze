<div align="center">

<a href="https://reze.lolocloud.xyz">
  <img src="docs/assets/banner.svg" alt="ReZE — Zombie Escape Engine for CS 1.6 ReHLDS" width="100%" />
</a>

<br />

[![CI](https://github.com/Loic-CK/reze/actions/workflows/ci.yml/badge.svg)](https://github.com/Loic-CK/reze/actions/workflows/ci.yml)
[![Latest Release](https://img.shields.io/github/v/release/Loic-CK/reze?include_prereleases&style=flat-square&labelColor=11152F)](https://github.com/Loic-CK/reze/releases)
[![Channel: Active Beta](https://img.shields.io/badge/Channel-Active%20Beta%20(%3Abeta)-FF208B?style=flat-square&labelColor=11152F)](#quick-start)
[![License: MIT](https://img.shields.io/badge/License-MIT-C7FF38?style=flat-square&labelColor=11152F)](LICENSE)
[![Platform](https://img.shields.io/badge/Platform-Linux%20x86__64%20%2F%20i386-27CCE5?style=flat-square&labelColor=11152F)](#quick-start)

<h3>Auditable MIT Zombie Escape engine for CS 1.6 ReHLDS — the modern successor to EOL Rebuild v1.3.</h3>

<p>
  Not AMXX. Not a closed-source paid <code>.amxx</code> pack. One open-source C++20 Metamod-R engine (<code>reze_mm_i386.so</code>) + QuickJS-ng ES2023 modules.<br />
  Built for 32/32 holds, live 3D boss/laser/Materia studios, a 104-node RPG Skill Tree, built-in retention (YaPB dead-hour seeding, Free-VIP Happy Hours, zero-dependency Discord companion bot &amp; webhooks), and zero-restart JS modding.
</p>

<p>
  <a href="https://reze.lolocloud.xyz"><strong>Explore Docs, Config Builder &amp; RPG Planner at reze.lolocloud.xyz →</strong></a>
</p>

<p>
  <a href="#quick-start">Quick Start</a> ·
  <a href="#why-reze">Why ReZE</a> ·
  <a href="#architecture">Architecture</a> ·
  <a href="#essential-commands">Commands</a> ·
  <a href="#documentation">Docs</a> ·
  <a href="docs/ROADMAP.md">Roadmap</a> ·
  <a href="https://github.com/Loic-CK/reze/releases">Releases</a> ·
  <a href="CHANGELOG.md">Changelog</a>
</p>

</div>

> **Start on the web:** [reze.lolocloud.xyz](https://reze.lolocloud.xyz) hosts the [First-Time Server Guide](https://reze.lolocloud.xyz/docs/first-server), [Interactive Feature Catalog](https://reze.lolocloud.xyz/features), [Server Configurator](https://reze.lolocloud.xyz/features#config-builder), [104-Node RPG Planner](https://reze.lolocloud.xyz/features#rpg-skill-tree), and [Command Explorer](https://reze.lolocloud.xyz/features#commands).

---

## Quick Start

### Docker (`linux/amd64` host)

```bash
docker volume create reze-data
docker run -d --name reze --restart unless-stopped --platform linux/amd64 \
  -p 27015:27099/udp -p 27015:27099/tcp \
  -v reze-data:/data \
  ghcr.io/loic-ck/reze/server:beta
docker logs -f reze
```

First boot downloads Valve HLDS AppID `90` via SteamCMD into `/data`. `:beta` tracks the active `3.0.0` beta channel (and `:rc` tracks release candidates once published; `:latest` is stable-only); pin a release tag (e.g. `:v3.0.0-beta.4`) for reproducible servers. For an isolated test container on port `27099`, run `./scripts/update-test-server.sh --tag beta`.

### Native Linux VPS (`install.sh`)

Clone the repo and run `install.sh` to install 32-bit OS libs, SteamCMD AppID `90`, ReHLDS, ReGameDLL_CS, Metamod-R, ReZE Native, YaPB, models, and starter ZE maps:

```bash
git clone --branch v3.0.0-beta.4 --depth 1 https://github.com/Loic-CK/reze.git reze
cd reze
./scripts/install.sh --start
```

Common flags: `--prebuilt`, `--no-amxx`, `--no-yapb`, `--admin-steamid STEAM_0:X:Y`, `--assets-archive <file>`. See [Server Setup & Operations](docs/OPERATIONS.md#fresh-machine-setup-scriptsinstallsh) for full options.

### Connect & Admin

1. Open firewall ports: `sudo ufw allow 27015/udp && sudo ufw allow 27015/tcp`
2. Join in CS 1.6 console: `connect <YOUR_SERVER_IP>:27015`
3. Run `status` in console for your `STEAM_0:X:Y`, add it to `addons/reze/configs/users.ini`, and set bot quota in `addons/reze/configs/bots.local.json` (`{"target_total": 15}`) or temporarily via RCON `reze_bot_quota`.

<details>
<summary>Manual tarball install (existing ReHLDS server)</summary>

1. Extract `reze-native-vX.Y.Z.tar.gz` from [GitHub Releases](https://github.com/Loic-CK/reze/releases) into `hlds/cstrike/` (ships `addons/reze/`, `configs/`, and `scripts/fastdl.sh` — no `start.sh`; that lives only in a Git checkout).
2. Load `reze_mm_i386.so` first in `hlds/cstrike/addons/metamod/plugins.ini`:
   ```ini
   linux addons/reze/dlls/reze_mm_i386.so
   ; linux addons/amxmodx/dlls/amxmodx_mm_i386.so  ; optional third-party .amxx
   linux addons/yapb/bin/yapb.so
   ```
3. Copy `configs/users.ini.example` to `hlds/cstrike/addons/reze/configs/users.ini`.
4. Start FastDL and HLDS: run `./scripts/fastdl.sh start` from `hlds/cstrike/`, then start the server through your existing `hlds_run` script or control panel — a release tarball layers onto an existing server and ships no `start.sh`. (A Git checkout instead runs `./start.sh` from the repository root.)

</details>

For contributor container workflows, see [Linux Dev Container](docs/OPERATIONS.md#linux-development-container) and [Apple Silicon Notes](docs/APPLE_SILICON.md).

<details>
<summary>Quick Start Summary: Espanol (ES) / Portugues (PT) / Turkce (TR)</summary>

- **Espanol (ES):** Clona el repo y ejecuta `./scripts/install.sh --lang es --start` en Linux VPS, o despliega el contenedor Docker `ghcr.io/loic-ck/reze/server:beta` con `-e REZE_LANG=es`. Para cambiarlo despues sin perder ajustes al actualizar, usa `addons/reze/configs/core.local.json` (`"i18n": { "default_lang": "es" }`) y los jugadores pueden cambiar su idioma en partida con `/lang` (`en`, `es`, `pt`, `tr`, `ro`, `fr`).
- **Portugues (PT):** Clone o repositorio e execute `./scripts/install.sh --lang pt --start` em uma VPS Linux, ou rode o container Docker `ghcr.io/loic-ck/reze/server:beta` com `-e REZE_LANG=pt`. Para alterar depois de forma segura em atualizacoes, use `addons/reze/configs/core.local.json` (`"i18n": { "default_lang": "pt" }`); cada jogador pode trocar seu idioma no jogo via `/lang` (`en`, `es`, `pt`, `tr`, `ro`, `fr`).
- **Turkce (TR):** Depoyu klonlayip Linux VPS uzerinde `./scripts/install.sh --lang tr --start` komutunu calistirin veya `ghcr.io/loic-ck/reze/server:beta` Docker imajini `-e REZE_LANG=tr` ile kullanin. Guncellemelerde korunmasi icin varsayilan dili `addons/reze/configs/core.local.json` dosyasinda (`"i18n": { "default_lang": "tr" }`) ayarlayin; oyuncular oyun icinde `/lang` ile kendi dillerini (`en`, `es`, `pt`, `tr`, `ro`, `fr`) secebilir.

</details>

---

## Why ReZE

- **Auditable MIT successor to EOL Rebuild v1.3:** Zombie Escape Rebuild v1.3 hit End-of-Life on Jan 31, 2026—skip closed-source `$40` `.amxx` black boxes and backdoor risk with one inspectable, actively maintained MIT C++20 Metamod-R engine (`reze_mm_i386.so`) and zero Pawn core.
- **32-slot performance & built-in player retention:** C++20 `SV_AllowPhysent` semiclip, packet-level `/hide`, map-agnostic YaPB `4.8.1439` dead-hour seeding (`target_total`), Free-VIP Happy Hours + Daily/Weekly Quests, a 104-node RPG Skill Tree, and a zero-dependency Discord companion bot (live status panel, `/setup`, `/linkdiscord` Free-VIP, `/report` triage, map pings, `/mod`) keep lobbies active around the clock.
- **In-game 3D studios:** Place bosses, 60 Hz swept lasers, and Materia crystals live with `/bossedit`, `/laseredit`, and `/materiaedit` — no Hammer compiles.
- **Zero-restart ES2023 modding:** Reload JSON configs (`reze_reload`) or swap ES2023 gameplay modules (`reze_js_reload`) mid-round with TypeScript types (`reze.d.ts`).

> **Migrating off EOL Rebuild v1.3 or legacy AMXX?** ReZE runs 100% standalone, ships the optional [`reze_ez_amxx_i386.so`](docs/ESCAPERS_ZONE_COMPAT.md) bridge (185+ Escapers-Zone ZE 1.x & Rebuild 1.x natives) so you can keep existing `.amxx` extra items while retiring legacy core plugins, and includes an offline zero-wipe profile importer ([`scripts/migrate_ez_profiles.py`](scripts/migrate_ez_profiles.py)) for AMXX nVault, SQLite, MySQL dumps, and CSV. See the [AMXX Migration Guide](docs/MIGRATION_AMXX.md).

Browse bosses, Materia, classes, grenades, and interactive tools on **[reze.lolocloud.xyz/features](https://reze.lolocloud.xyz/features)**.

---

## Architecture

```mermaid
flowchart LR
    HLDS["ReHLDS + ReGameDLL_CS · Metamod-R"] --> Native["reze_mm_i386.so (C++20): Semiclip · Lasers · BSP · YaPB Adapter"]
    HLDS --> YaPB["yapb.so 4.8.1439: Navigation · Combat · Bot Motor"]
    Native <--> YaPB
    Native <--> VM["QuickJS-ng (ES2023): Gameplay · 3D Editors · RPG"]
    EZ["Optional Legacy .amxx (EZ 1.x / Rebuild)"] <--> EZBridge["reze_ez_amxx_i386.so (Optional Migration Bridge)"]
    EZBridge <--> Native
    JSON["configs/reze/*.json (reze_reload)"] --> VM
    FastDL["FastDL Sidecar (Assets + /rpg UI)"] <--> VM
```

- **C++20 hot paths (`-m32 -O2`):** `SV_AllowPhysent` semiclip, `MM_AddToFullPack` `/hide` culling, `PM_Jump` bhop/double-jump, 60 Hz bosses & lasers, ~0.25 ms BSP v30 parser, and YaPB `IBotModule` + AMXX C ABI host.
- **QuickJS-ng VM (ES2023):** Fast atomic `reze_js_reload` with rollback, `25 ms` / `80 ms` watchdogs, persistent `reze.state` & JSON-backed `reze.storage`, and modular addons.

See [Native Architecture](docs/NATIVE_ARCHITECTURE.md) and [reze.lolocloud.xyz/architecture](https://reze.lolocloud.xyz/architecture).

---

## Essential Commands

- **Menus & Loadout:** `M` · `/ze` · `/class` · `/guns` · `/shop`
- **RPG & Economy:** `/rpg` · `/tree` · `/feats` · `/ap` · `/xp` · `/profile` · `/top`
- **Team & Map Flow:** `/vl` · `/mark` · `/ping` · `/rtv` · `/nominate`
- **QoL & Materia:** `/hide` · `/hud` · `/speed` · `/unstuck` · `2` + Click / `E` (`/cast`) · `G` (`/dropmateria`) · `/entwatch`
- **3D Editors (Admin):** `/bossedit` · `/laseredit` · `/materiaedit` · `/zones` · `/zeadmin`
- **RCON:** `reze_reload` · `reze_js_reload` · `reze_status` · `reze_native_status` · `reze_bot_quota` · `reze_map_profile`

Full list in [Command Reference](docs/MODDING_GUIDE.md#command-reference) and the [Command Explorer](https://reze.lolocloud.xyz/features#commands).

---

## Documentation

- **Web Portal & Tools:** [reze.lolocloud.xyz](https://reze.lolocloud.xyz) · [Config Builder](https://reze.lolocloud.xyz/features#config-builder) · [RPG Planner](https://reze.lolocloud.xyz/features#rpg-skill-tree) · [Command Explorer](https://reze.lolocloud.xyz/features#commands)
- [First-Time Server Guide](docs/FIRST_SERVER.md) — Step-by-step VPS, Docker, port `27015`, admin, bots, and FastDL walkthrough
- [Server Setup & Operations](docs/OPERATIONS.md) — `install.sh`, `start.sh`, Docker, SteamCMD, cvars, and port-`27099` test harness
- [Modding & Config Guide](docs/MODDING_GUIDE.md) — Cascading JSON configs, map onboarding, `"reze/sdk"`, and command reference
- [Modding Cookbook](docs/MODDING_COOKBOOK.md) — Ten copy-paste ES2023 recipes for `native/scripts/custom/`
- [Modder API Reference](docs/REZE_API.md) — Generated QuickJS namespaces, events, and types (`docs/reze-api.json`)
- [Native Architecture](docs/NATIVE_ARCHITECTURE.md) — C++20 Metamod-R host, hooks, QuickJS-ng VM, BSP parser, and 60 Hz subsystems
- [AMXX Migration Guide](docs/MIGRATION_AMXX.md) — SFTP/Pterodactyl drop-in, ReUnion 47/48, zero-wipe profile migration (nVault/SQLite/MySQL/CSV), admin flags, knockback, and 512 precache tips
- [Optional Legacy EZ AMXX Bridge](docs/ESCAPERS_ZONE_COMPAT.md) — Optional migration bridge for Classic ZE 1.x & Rebuild 1.x `.amxx` plugins
- [Roadmap](docs/ROADMAP.md) — SemVer milestones (`v3.0.0-rc.1` → `v3.0.0` GA → `v3.2.0`), synced to GitHub & [reze.lolocloud.xyz/roadmap](https://reze.lolocloud.xyz/roadmap)
- [GitOps & Releases](docs/GITOPS.md) — Repository boundary, SemVer `VERSION`, hooks, build/deploy loop, and releases
- [GitHub Actions CI/CD](docs/GITHUB_CI.md) — Verification, GHCR publishing, and release pipelines
- [Apple Silicon Notes](docs/APPLE_SILICON.md) — Lima Hybrid Hypervisor workflow and native `x86_64` authority boundary

<div align="center">
  <sub>MIT License · <a href="https://reze.lolocloud.xyz">reze.lolocloud.xyz</a> · <a href="https://github.com/Loic-CK/reze/issues">Issues</a></sub>
</div>

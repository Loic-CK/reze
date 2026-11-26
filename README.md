# ReZE — Next-Generation CS 1.6 Zombie Escape Engine

[![Pipeline Status](https://gitlab.com/LoicCK/reze/badges/main/pipeline.svg)](https://gitlab.com/LoicCK/reze/-/pipelines)
[![Latest Release](https://gitlab.com/LoicCK/reze/-/badges/release.svg)](https://gitlab.com/LoicCK/reze/-/releases)

ReZE is a drop-in Zombie Escape engine for ReHLDS Counter-Strike 1.6 servers, built around one high-performance Metamod-R plugin (`reze_mm_i386.so`) and hot-reloadable configuration & gameplay scripts. It is designed so server owners spend their time tuning gameplay and creating events — not wrestling with 25 conflicting `.amxx` plugins.

[Features](#why-server-owners-choose-reze) · [How ReZE Compares](#how-reze-compares-to-other-cs-16-ze-plugins-100-sourced-comparison) · [Quick Install](#quick-install-3-steps) · [In-Game Commands](#in-game-commands-at-a-glance) · [Documentation](#documentation-index) · [Sources](#sources--references)

## Why Server Owners Choose ReZE

- **Live 3D In-Game Editors (`/bossedit` & `/laseredit`)** — Fly around any map in noclip to build moving, shootable boss fights: telegraphed abilities, enrage phases, patrol waypoints, energy gates, temporary solid walls & floors, held escape timers, human/zombie start teleports, and safe post-boss human exit teleports — plus multi-pattern 60 Hz laser gauntlets. Everything saves per map in JSON; no Hammer recompiles or server restarts required.
- **Built for 32-Player Smoothness** — Teammate pass-through (semiclip), teammate distance/toggle `/hide`, 60 Hz laser hit detection, and automatic BSP map profiling all run natively in C++ inside Metamod-R instead of slow Pawn per-frame forwards.
- **Instant Config Changes Without Restarts** — Edit human/zombie classes (Runner, Defender, Acrobat, Classic/Fast/Tank/Mother zombies), weapons, knockback, shop items, and per-map overrides in clean JSON files (`addons/reze/configs/*.json`) and apply them live mid-round with `reze_reload` (or hot-reload JS scripts cleanly with `reze_js_reload`).
- **Full Gameplay Suite Out of the Box** — Automatic BSP defend-timer callouts, optional multi-stage Escalation Campaigns, minimap tactical pings (`/ping`) & zombie blood-scent tracking, Vote-Leader (`/vl`), custom grenades (Napalm, Frost, Flare, Infect Bomb, Zombie Jump Bomb), Ammo Points & persistent XP/Levels, Extra Items shop, and a 4-tier Bhop speedometer HUD.
- **Standalone or Keep Your Existing `.amxx` Plugins** — Runs 100% standalone with zero AMX Mod X required, OR runs alongside AMX Mod X so you keep your third-party admin, VIP, or rank `.amxx` plugins intact.

## How ReZE Compares to Other CS 1.6 ZE Plugins (100% Sourced Comparison)

| | **ReZE (Native + ES2023 JS)** | **Modern ReAPI AMXX ZE (e.g. `raheem-cs/Zombie-Escape`)** | **Classic Dias AMXX ZE (Orpheu era)** |
| --- | --- | --- | --- |
| **Plugin Setup & Maintenance** | 1 Metamod-R plugin (`reze_mm_i386.so`) + modular ES2023 scripts — no load-order fragility | AMX Mod X + ReAPI + 20+ compiled `.amxx` sub-plugins with strict `plugins-zombie_escape.ini` ordering (`ze_core`, `amx_settings_api`, `cs_weap_models_api`, …) | Legacy HLDS + Orpheu signature hooks |
| **Semiclip & `/hide` Teammates** | Built-in native C++ (`SV_AllowPhysent` semiclip + bitmask `/hide`) | Separate third-party plugins required — classic Pawn plugins hook `FM_AddToFullPack`, causing heavy CPU overhead on 32-player servers (the exact reason `s1lentq/resemiclip` moved semiclip to C++ Metamod and removed `AddToFullPack`) | Same Pawn `AddToFullPack` per-frame overhead |
| **Bosses & Final-Hold Lasers** | Built-in live 3D in-game editors (`/bossedit`, `/laseredit`) for any map: moving shootable bosses, temporary barriers/floors, escape-timer hold, team/exit teleports, 60 Hz swept lasers | Map-baked Hammer brush entities or custom per-map `.sma` plugins | Map-baked Hammer brush entities or custom per-map `.sma` plugins |
| **Configuration & Hot-Reload** | Cascading JSON (`configs/reze/`) + mid-round `reze_reload` / `< 2 ms` rollback-safe `reze_js_reload` | `.ini`/`.cfg` files plus Pawn `.sma` edits, manual `.amxx` recompilation, and map changes/restarts for code tweaks | `.cfg` files plus `.sma` edits, manual recompilation and restarts |
| **Scripting & Safeguards** | Modern ES2023 JS (QuickJS-ng) + TypeScript SDK (`reze.d.ts`) + automatic 5 ms runaway-loop watchdog | Pawn: scalar cells, dynamic `Array`/`Trie` handles, cross-plugin native call overhead, single-threaded script execution | Pawn: scalar cells, dynamic `Array`/`Trie` handles, cross-plugin native call overhead, single-threaded script execution |
| **Ecosystem & Trade-offs (Honest & Fair)** | Local file storage (`reze.storage`); run AMX Mod X alongside ReZE to keep third-party `.amxx` plugins | Mature AlliedModders sub-plugin ecosystem and built-in MySQL coin database support | Older AlliedModders ecosystem built on Orpheu signatures |

## Quick Install (3 Steps)

1. **Download the release** — Grab `reze-native-vX.Y.Z.tar.gz` (and verify with `SHA256SUMS.txt` if desired) from [GitLab Releases](https://gitlab.com/LoicCK/reze/-/releases) and extract it into `hlds/cstrike/`.
2. **Register the plugin in Metamod** — Add `linux addons/reze/dlls/reze_mm_i386.so` **first** in `hlds/cstrike/addons/metamod/plugins.ini`:

   Pure Native (zero AMXX, 2 lines):
   ```ini
   linux addons/reze/dlls/reze_mm_i386.so
   linux addons/yapb/bin/yapb.so
   ```

   Parallel AMXX (keep your third-party `.amxx` plugins, 3 lines):
   ```ini
   linux addons/reze/dlls/reze_mm_i386.so
   linux addons/amxmodx/dlls/amxmodx_mm_i386.so
   linux addons/yapb/bin/yapb.so
   ```

3. **Start & tune live** — Start your server, customize `addons/reze/configs/*.json`, and run `reze_reload` in the server console to apply edits live mid-round.

> For launcher options (`./start.sh`), SteamCMD setup, C++ building, and the test suites, see [docs/OPERATIONS.md](docs/OPERATIONS.md).

## In-Game Commands at a Glance

- **Players**: `M` (Main Menu), `/class` (`/hclass`, `/zclass`), `/shop` (`/zshop`), `/guns` (`/weapons`), `/hide`, `/unstuck` (`/stuck`), `/hud` (`/speed`, `/hudmenu`), `/vl` (`/leader`), `/ping`, `/credits` (`/xp`, `/level`).
- **Admins / Map Setup**: `/zeadmin`, `/bossedit` (3D Boss Arena Studio), `/laseredit` (3D Laser Gauntlet Studio) — plus server/RCON commands `reze_reload`, `reze_js_reload`, `reze_status`, `reze_escalation`.

## Documentation Index

| Doc | What it covers |
| --- | --- |
| [docs/OPERATIONS.md](docs/OPERATIONS.md) | Server runtime, Metamod modes, full component versions, build loop, cvars, and test harness |
| [docs/GITOPS.md](docs/GITOPS.md) | Versioning (`VERSION` SemVer `X.Y.Z`), GitLab CI/Releases workflow, and repository hygiene |
| [docs/NATIVE_ARCHITECTURE.md](docs/NATIVE_ARCHITECTURE.md) | C++20 Metamod host & QuickJS-ng script bridge internals |
| [docs/MODDING_GUIDE.md](docs/MODDING_GUIDE.md) | Creating classes, items, modes, and extending ReZE |
| [docs/MISTRAL_HANDOFF.md](docs/MISTRAL_HANDOFF.md) | Developer & AI contributor SDK reference |

## Sources & References

- `https://github.com/raheem-cs/Zombie-Escape`
- `https://github.com/s1lentq/reapi`
- `https://github.com/s1lentq/resemiclip`
- `https://github.com/rehlds/ReHLDS`
- `https://github.com/s1lentq/ReGameDLL_CS`
- `https://github.com/theAsmodai/metamod-r`
- `https://github.com/quickjs-ng/quickjs`
- `https://github.com/alliedmodders/amxmodx`

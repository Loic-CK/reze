# ReZE

[![Pipeline Status](https://gitlab.com/LoicCK/reze/badges/main/pipeline.svg)](https://gitlab.com/LoicCK/reze/-/pipelines)
[![Latest Release](https://gitlab.com/LoicCK/reze/-/badges/release.svg)](https://gitlab.com/LoicCK/reze/-/releases)

A Zombie Escape engine for **ReHLDS CS 1.6** servers. Runs from one Metamod-R plugin (`reze_mm_i386.so`) and hot-reloadable configs/scripts—no load-order juggling across 25 `.amxx` files.

## What You Get

- **3D In-Game Editors (`/bossedit`, `/laseredit`, `/materiaedit`)** — Fly around any map to place moving shootable bosses, telegraphed abilities, patrol routes, temporary walls & floors, escape-timer holds, start/exit teleports, 60 Hz laser gauntlets, and pickupable Materia items (EntWatch HUD + minimap icons) saved as JSON with zero Hammer work.
- **Smooth 32-Player Performance** — Semiclip, teammate `/hide`, 60 Hz laser collision, and BSP parsing run in C++ instead of Pawn frame hooks.
- **Instant Live Reloads** — Edit classes, knockback, weapons, or shop items in JSON and apply mid-round via `reze_reload` (or reload JS logic safely via `reze_js_reload`).
- **Full ZE Kit Included** — Human/zombie classes, custom knockback, Napalm/Frost/Flare/Infect/Jump grenades, Ammo Points & XP, Extra Items shop, Vote-Leader (`/vl`), minimap `/ping`, Escalation mode, and Bhop speedometer.
- **Auto Map Profiling** — Detects buttons, breakables, and defend timers automatically when loading any `ze_` map.
- **Zero-AMXX or Parallel AMXX** — Runs completely standalone, or side-by-side with AMX Mod X so your existing admin/VIP/rank `.amxx` plugins keep working.

## Compared to Other CS 1.6 ZE Plugins

| | **ReZE** | **ReAPI AMXX ZE** (`raheem-cs`) [1] | **Classic Dias ZE** |
| :--- | :--- | :--- | :--- |
| **Plugin Stack** | 1 Metamod `.so` + JS [2] | AMXX + ReAPI + 20+ `.amxx` files [1] | Legacy HLDS + Orpheu |
| **Semiclip & `/hide`** | Built-in C++ (`SV_AllowPhysent`) | Separate plugins (`AddToFullPack` cost) [3] | Separate plugins |
| **Bosses & Lasers** | Live `/bossedit` & `/laseredit` | Hammer entities / custom `.sma` | Hammer entities / `.sma` |
| **Live Reload** | Mid-round JSON & JS reload | `.ini`/Cvars; recompile `.sma` for code | Edit & recompile `.sma` |
| **Scripting** | ES2023 JS + 5 ms watchdog [2] | Pawn (`Array`/`Trie`, native calls) [4] | Pawn + Orpheu |
| **Storage & Addons** | File storage; optional parallel AMXX | MySQL coins + AlliedModders addons [1] | Legacy addons |

## Quick Install

1. Download `reze-native-vX.Y.Z.tar.gz` from [GitLab Releases](https://gitlab.com/LoicCK/reze/-/releases) and extract it into `hlds/cstrike/`.
2. Add `reze_mm_i386.so` **first** in `hlds/cstrike/addons/metamod/plugins.ini`:

   ```ini
   linux addons/reze/dlls/reze_mm_i386.so
   ; linux addons/amxmodx/dlls/amxmodx_mm_i386.so  ; uncomment to keep existing .amxx plugins
   linux addons/yapb/bin/yapb.so
   ```

3. Start the server, edit settings in `hlds/cstrike/addons/reze/configs/*.json`, and run `reze_reload` in console to apply changes live.

## Commands

- **Players:** `M` (Main Menu), `/class`, `/shop`, `/guns`, `/hide`, `/unstuck`, `/hud`, `/speed`, `/vl`, `/ping`, `/use`, `/dropmateria`, `/entwatch`, `/credits`, `/xp`, `/rpg` (Skill Tree), `/profile`, `/top`, `/register`, `/login`
- **Materia:** carried as a second pistol — `2` + Left-Click (or `E`) to cast, `G` to throw
- **Admins:** `/zeadmin`, `/bossedit`, `/laseredit`, `/materiaedit` · **Console/RCON:** `reze_reload`, `reze_js_reload`, `reze_status`, `reze_escalation`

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

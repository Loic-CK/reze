# ReZE — CS 1.6 Zombie Escape Engine (Native v2 in production)

A Zombie Escape game server for Counter-Strike 1.6, running on a modernized stack:
**ReHLDS + ReGameDLL_CS + Metamod-R + ReZE Native v2** (C++20 Metamod plugin hosting a
QuickJS-ng ES2023 script engine). The original AMXX plugin (`legacy/amxx/**/*.sma`) is fully ported
to native v2 and the live server now runs **100% standalone native — zero AMXX**
(cutover commit `b1fe39a`, 2026-11-24).

## Production runtime

- **Live server**: `./start.sh` → `hlds/hlds_run -game cstrike -strictportbind -norestart -pingboost 3 -debug +port 27015 +maxplayers 32 +sys_ticrate 1000 +map ze_jurassicpark4`
  - Env overrides: `PORT` (default `27015`), `MAP` (default `ze_jurassicpark4`), `MAXPLAYERS`, `TICRATE`, `IP`, `FASTDL` (`1` = also start the fastdl web server).
  - Console: `rcon_password "devrcon"` in `hlds/cstrike/server.cfg`.
- **Loaded Metamod plugins** (`hlds/cstrike/addons/metamod/plugins.ini`) — **parallel mode**:
  ```ini
  linux addons/reze/dlls/reze_mm_i386.so      # ReZE Native v2 engine (FIRST)
  linux addons/amxmodx/dlls/amxmodx_mm_i386.so # AMX Mod X for third-party .amxx plugins
  linux addons/yapb/bin/yapb.so               # bots
  ```
  ReZE Native always boots its **full standalone stack** (`reze_mm_i386.so` registers the
  `reze_native_standalone` cvar defaulting to `"1"` at plugin attach — even when AMXX is present;
  set it to `"0"` only for legacy Phase A coexistence). AMX Mod X runs in parallel purely to
  serve server owners' own `.amxx` plugins (add them to `addons/amxmodx/configs/plugins.ini`); the
  legacy ReZE `.amxx` manifest `configs/plugins-reze.ini` stays fully commented out ("RETIRED") so
  the old engine never double-runs. Tracked templates: `configs/plugins-metamod-coexistence.ini`
  (production, above) and `configs/plugins-metamod-native.ini` (pure zero-AMXX: reze + yapb only).
  **Rollback to AMXX-only**: `plugins-amxx-legacy.ini` + uncomment `configs/plugins-reze.ini`,
  `./scripts/deploy.sh --clean`, restart.
- **Safety rule for automation**: never bind/kill port `27015` in scripts or tests — all
  automated tests run isolated on port **27099** (`FASTDL=0 ./tests/run_server_test.sh …`).
- Verify the running engine in-game/console: `meta list` (`ReZE Native RUN — reze_mm_i386.so v2.0.0`,
  `2 plugins, 2 running`), `reze_status`, `reze_native_status`.

## Architecture & versions

- **Server root**: `hlds/` (gitignored runtime — **never edit directly**; edit tracked source and run `./scripts/deploy.sh --clean`).
- **Base HLDS**: SteamCMD AppID `90`, branch `-beta steam_legacy` (ReHLDS requires the pre-25th-Anniversary
  `libsteam_api.so`). `./update.sh` runs SteamCMD (`app_update 90 -beta steam_legacy validate`) and prints a
  reminder to re-extract the ReHLDS (`engine_i486.so`, `hlds_linux`, …) and ReGameDLL_CS (`cs.so`) binaries if
  SteamCMD overwrote them — it does **not** re-apply them automatically.
- **Engine**: ReHLDS `3.15.0.896` (`hlds/engine_i486.so`, `hlds/hlds_linux`)
- **Game DLL**: ReGameDLL_CS `5.30.0.814` (`hlds/cstrike/dlls/cs.so`)
- **Metamod**: Metamod-R `1.3.0.149` (`hlds/cstrike/addons/metamod/metamod_i386.so`, hooked via `liblist.gam`)
- **ReZE Native v2** (production engine): `native/src/*.cpp` → `build/native/reze_mm_i386.so`
  - C++20 Metamod-R plugin on ReHLDS `IRehldsApi` 3.15 + ReGameDLL `IReGameApi` 5.30 (28 hookchains
    in `InitReGameHooks`, `native/src/reapi_bridge.cpp`:
    round lifecycle, player spawn/kill/damage/movement `PM_*`, grenade throw/explode, VGUI/team menus,
    `CanHavePlayerItem`, `PlayerBlind`, `RoundEnd` delay…), native BSP v30 entity-graph parser
    (~0.25 ms), O(1) semiclip & `/hide` masks, fast-bhop/double-jump policy, and a statically linked
    **QuickJS-ng 0.18.0** VM with atomic mid-round hot-reload (`reze_js_reload`) and a 5 ms per-callback watchdog.
  - Game logic lives in hot-reloadable ES2023 JS: `native/scripts/` (`main.js`, `core/`, `modules/`,
    `addons/`, `tests/`, `types/reze.d.ts` — the single source of truth for the `reze` API).
    - `modules/mapprofile.js` — zero-config BSP map profiler: at `map_start` it builds a `MapProfile`
      from `reze.bsp.getMapData()` (cached in `reze.state`, persisted to the `reze.storage` `"maps"`
      namespace) and exposes it via the `reze_map_profile [rebuild] [json]` console command.
    - `modules/stagehud.js` — stage-flow HUD: amber defend countdown bar plus a 1 Hz stage line /
      `NEXT:` hint / stage-change banner that are **opt-in per map** (only when the map JSON defines
      `stage`/`stage_name` rules — the BSP profile never assigns stages); via `reze.hud.dhud`;
      configured by the `stage_hud` block in `configs/reze/core.json`.
    - `modules/los.js` — software line-of-sight via `reze.entities.isHullVacant` segment sampling
      (`isEnabled`/`eyeOf`/`hasLOS`/`losInfo`; no VIS lump, works on any map; `los` block in
      `configs/reze/core.json`).
    - `zm_stalker` Stalker Zombie class (`configs/reze/classes.json`) + `zm_esp` ESP Sense skill in
      `addons/items.js` (`/esp` or the G gun-drop key, 0 AP, 20 s CD, 6 s duration, Stalker-only):
      **per-viewer through-wall glow** of all humans via the C++ `reze.esp` bindings — `kRenderGlow`
      (rendermode 3) patched onto the packed `entity_state_s` render fields in
      `MM_AddToFullPack_Post` (`g_DllFuncTablePost.pfnAddToFullPack`, which runs *after* `cs.so`
      overwrites render fields) using `1u << (id - 1)` 32-slot bitmasks (slots 1..32); only the
      intended viewer's packet copy is rewritten — bots never trigger `AddToFullPack`, only real
      clients receive packet entity state — plus an `ESP <n>s` countdown dhud.
- **Bots**: YaPB `4.4.957` (`yb add` / `yb quota <n>`; starts idle with `yb_quota 0`).
- **Legacy AMXX stack** (kept for reference/coexistence, not loaded in production):
  AMX Mod X `1.10.0-git5488` + ReAPI `5.29.0.358` under `hlds/cstrike/addons/amxmodx/`;
  original ReZE sources in `legacy/amxx/**/*.sma`, buildable with `./scripts/build.sh`; generic `.sma`
  starter workflow in `plugins/` + `./compile.sh`.

## Repo layout

```text
├── native/
│   ├── CMakeLists.txt
│   ├── src/            # C++20 engine: plugin.cpp, reapi_bridge.cpp, js_host.cpp, js_bindings.cpp, bsp_parser.cpp, engine_api.h
│   └── scripts/        # ES2023 JS game logic (hot-reloadable — no C++ rebuild needed)
│       ├── main.js  core/  modules/  addons/  tests/  types/reze.d.ts
├── legacy/amxx/        # legacy AMXX ReZE sources (reference / rollback; builds via ./scripts/build.sh)
├── configs/
│   ├── plugins-metamod-native.ini   # production Metamod template (reze_mm + yapb)
│   ├── plugins-reze.ini             # AMXX ReZE manifest — RETIRED (all commented)
│   └── reze/                        # cascading JSON game configs: core, classes, weapons, items, maps/
├── scripts/            # build.sh, build-native.sh, deploy.sh, gitops-check.sh, fastdl.py/sh, fetch-sdk.sh
├── tests/              # run_server_test.sh + *.scenario
├── docs/               # NATIVE_ARCHITECTURE.md, MISTRAL_HANDOFF.md (dev loop + gotchas), ARCHITECTURE.md (legacy AMXX), GITOPS.md, MODDING_GUIDE.md
├── start.sh            # live server launcher (port 27015)
└── hlds/               # runtime server — gitignored, managed only via deploy.sh
```

## Development loop

```bash
# 1. Edit JS game logic in native/scripts/ — syntax-check (ES module mode)
node --input-type=module --check < native/scripts/modules/shop.js

# 2. If you touched C++ in native/src/, rebuild the 32-bit plugin
./scripts/build-native.sh            # CMake -m32 -> build/native/reze_mm_i386.so

# 3. Deploy source+configs+binaries into hlds/cstrike/addons/{reze,amxmodx}/
#    (--build-native rebuilds reze_mm_i386.so; syncs addons/reze/{dlls,scripts,configs}/ —
#     AMXX is NOT required — plus addons/amxmodx/ when present)
./scripts/deploy.sh --build-native --clean

# 4. GitOps hygiene (no tracked binaries, JSON validity, shell syntax, JS ES-module syntax,
#    Python AST, manifest cross-check, Pawn + Native v2 C++20 builds)
./scripts/gitops-check.sh            # also runs automatically as .githooks/pre-commit

# 5. Verify on the isolated test port 27099 (never 27015)
FASTDL=0 ./tests/run_server_test.sh tests/reze_native_standalone.scenario   # 67+ native PASS (9 Phase A + 58 standalone parity), zero AMXX
FASTDL=0 ./tests/run_server_test.sh tests/reze_native_jurassicpark4.scenario
FASTDL=0 ./tests/run_server_test.sh tests/reze_native_phase_a.scenario

# 6. On a running server, hot-reload JS mid-round:  reze_js_reload
```

Commits: Conventional Commits on `main` (`feat(native): …`, `fix(native): …`, `chore(deploy): …`),
always suffixed with `Generated by Mistral Vibe.` / `Co-Authored-By: Mistral Vibe <vibe@mistral.ai>`.
Never commit binaries (`hlds/`, `sdk/`, `build/`, `*.so`, `*.amxx` are gitignored).

## Configuration

- **Game config**: cascading JSON in `configs/reze/` (`core.json`, `classes.json`, `weapons.json`,
  `items.json`, per-map `maps/*.json` + `maps/prefixes/`), hot-reloadable in-game via `reze_reload`.
- **Server cvars** (`hlds/cstrike/server.cfg`): `sys_ticrate 1000`, `fps_max 1000`, `sv_maxrate 100000`,
  `sv_maxupdaterate/cmdrate 102`, `sv_voicecodec voice_silk`, `mp_timelimit 0`, `mp_freezetime 0`,
  `mp_buytime -1`, `mp_startmoney 16000`, `log on`, `mapchangecfgfile "server.cfg"`.
- **Load order**: `game_init.cfg` → `game.cfg` (ReGameDLL defaults) → `server.cfg`.

## Tests

`tests/run_server_test.sh` boots an isolated HLDS on port 27099 from the production `plugins.ini`
(or a temporary `plugins-reze-test-*.ini` with `METAMOD_REPLACE` / `LOAD_METAMOD` for zero-AMXX or
coexistence runs) and drives it with scenario directives (`MAP`, `CMD`, `WAIT_FOR`, `EXPECT`,
`EXPECT_NATIVE_PASS`, `REQUIRE_NATIVE_PASS_COUNT`, `CMD quit`). Scenarios:

- `reze_native_standalone.scenario` — full standalone parity suite (selftests print `[REZE_NATIVE_TEST] PASS: …`)
- `reze_native_jurassicpark4.scenario`, `reze_native_phase_a.scenario` — map/cvar/entity + Phase A checks
- `reze_full.scenario`, `reze_jurassicpark4.scenario`, `reze_oilrig.scenario`, `smoke.scenario` — legacy AMXX-side runs

## Docs index

- `docs/MISTRAL_HANDOFF.md` — **start here for AI agents**: current state, dev loop, `reze` SDK gotchas, cutover record
- `docs/NATIVE_ARCHITECTURE.md` — native v2 architecture & migration plan from AMXX
- `docs/ARCHITECTURE.md` / `docs/MODDING_GUIDE.md` — legacy AMXX engine architecture & plugin guide
- `docs/GITOPS.md` — deploy layout, git hygiene rules, what is tracked vs gitignored

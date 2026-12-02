# ReZE Native — Engineering Handoff Guide for AI Coding Agents

> **Purpose**: Self-contained technical handoff for continuing development of **ReZE Native** (`reze_mm_i386.so` + QuickJS-ng ES2023 scripts) in this repository. Read `AGENTS.md` first for the mandatory GitOps/SemVer/push rules. The single source of truth for the JS API is `native/scripts/types/reze.d.ts`.

---

## 1. Current State of ReZE Native

ReZE Native is a **standalone zero-AMXX game engine** (AMX Mod X may still be loaded in parallel for third-party plugins only).

### 1.1 Native C++20 Metamod-R engine (`native/src/` → `build/native/reze_mm_i386.so`)
- **Stack**: ReHLDS `3.15.0.896` (`IRehldsApi` v`3.15`) + ReGameDLL_CS `5.30.0.814` (`IReGameApi` v`5.30`) + Metamod-R `1.3.0.149` + QuickJS-ng (pure C, statically linked; links only `libc`/`libm`).
- **Source files**: `plugin.cpp` (Metamod entry, server commands, tick pump), `reapi_bridge.cpp` (ReHLDS/ReGameDLL hookchains & primitives), `js_host.cpp` (QuickJS VM, atomic reload, watchdog), `js_bindings.cpp` (`"reze"` ES-module bindings), `bsp_parser.cpp` (GoldSrc BSP v30 parser), `boss_motor.cpp` + `laser_engine.cpp` + `bot_*.cpp` (native 60 Hz actors & bots), `engine_api.h`, and modular subdirectories `bots/`, `bridge/`, `js/`, `js_bindings/`, `world/`.
- **C++ hot paths**: `SV_AllowPhysent` O(1) semiclip, network-level `/hide` via `pfnAddToFullPack` PRE bitmask, BSP parser (~0.25 ms), 60 Hz boss motor / laser engine, fast-bhop & double-jump physics.
- **Server commands registered in C++** (`plugin.cpp`): `reze_js_reload` (alias `reze_scripts_reload`), `reze_native_status`, `reze_js_perf_dump`, `reze_js_perf_reset`. JS registers more via `reze.registerCommand` (`reze_bsp_dump`, `reze_map_profile`, admin commands, …).
- **Watchdog** (`js_host.cpp`): any single JS callback is interrupted after **25 ms** (`kCallbackWatchdogSec = 0.025`); one event's aggregate dispatch across all listeners is capped at **80 ms** (`kEventDispatchWatchdogSec = 0.080`); full module-graph init on reload gets **250 ms** (`kReloadWatchdogSec = 0.250`).
- **Hot reload**: `reze_js_reload` boots a candidate `JSContext`, fires `before_reload` on the OLD context before evaluating the candidate, atomically swaps on success (rollback keeps the old context on any error), then clears process-global `boss_motor`/`laser_engine` registries so stale C++ actors cannot fire into the fresh context; JS modules re-register on eval/`after_reload`.

### 1.2 ES2023 JS engine (`native/scripts/`)
All modules are auto-wired in `native/scripts/main.js` (STANDALONE by default via the `reze_native_standalone` cvar, default `"1"`):

- **Core**: `core/config.js` (cascading JSON + `reze_reload`), `core/engine.js` (round state machine, infection, modes)
- **Modules**: `classes.js`, `combat.js`, `director.js`, `economy.js`, `profiles.js`, `shop.js`, `hud.js`, `admin.js`, `los.js`, `mapprofile.js`, `stagehud.js`, `zone_editor.js`
- **Addons**: `rounds.js`, `grenades.js`, `weapons.js`, `items.js`, `leader.js`, `bots.js`, `lasers.js`, `bosses/` (`boss_ai.js`, `boss_abilities.js`, `boss_objectives.js`, …), `materia.js` + `materia/` + `materia_effects/` (**shipped**), `escalation/`, `radar_pings/`, `rpg/`, `mapvote.js`
- **Tests**: `tests/native_selftest.js`, `tests/standalone_selftest.js`, `tests/stress_driver.js` — gated behind the `reze_enable_selftests` cvar (default `"0"`), loaded via dynamic `import()` in `main.js`; excluded from release tarballs.

### 1.3 Production setup
`hlds/cstrike/addons/metamod/plugins.ini` — tracked templates `configs/plugins-metamod-native.ini` (pure zero-AMXX: ReZE Native only; native bots are built-in) and `configs/plugins-metamod-coexistence.ini` (ReZE Native first + optional third-party AMX Mod X). Deploy from the repo root with `cp configs/plugins-metamod-native.ini hlds/cstrike/addons/metamod/plugins.ini` plus `./scripts/deploy.sh --clean`, then `./start.sh`.

---

## 2. Repo Layout & Development Loop

```text
<repo root>/
├── VERSION                 # SemVer X.Y.Z single source of truth
├── AGENTS.md               # mandatory rules (GitOps, SemVer, push)
├── native/
│   ├── CMakeLists.txt
│   ├── src/                # C++20 Metamod plugin -> build/native/reze_mm_i386.so
│   └── scripts/            # ES2023 JS game logic (hot-reloadable)
│       ├── types/reze.d.ts # single source of truth for the "reze" API
│       ├── main.js  core/  modules/  addons/  tests/
├── configs/reze/           # cascading JSON configs (core, classes, weapons, items, rpg, bots, maps/)
├── scripts/                # build-native.sh, deploy.sh, gitops-check.sh, install.sh, docker.sh, fastdl.py/sh, fetch-sdk.sh
├── tests/                  # run_server_test.sh + *.scenario + python/C++ unit tests
├── docs/                   # OPERATIONS.md, GITOPS.md, NATIVE_ARCHITECTURE.md, BOT_ARCHITECTURE.md, MODDING_GUIDE.md, MISTRAL_HANDOFF.md
└── hlds/                   # runtime server (gitignored — NEVER edit directly; use deploy.sh)
```

### Standard edit → check → deploy → verify loop
```bash
# 1. Syntax-check any modified JS module (ES module mode)
node --input-type=module --check < native/scripts/addons/my_addon.js

# 2. If you touched C++ under native/src/ (or VERSION), rebuild the 32-bit plugin
./scripts/build-native.sh

# 3. Deploy scripts/configs/binaries to hlds/cstrike/addons/reze/
./scripts/deploy.sh --build-native --clean   # after C++ or VERSION changes
./scripts/deploy.sh --clean                  # after JS/JSON-only changes

# 4. GitOps hygiene gate (no tracked binaries, SemVer VERSION, JSON, shell, JS, Python)
./scripts/gitops-check.sh                    # or --skip-build

# 5. Live verification on the isolated test port 27099 (NEVER touch port 27015!)
FASTDL=0 ./tests/run_server_test.sh tests/reze_native_standalone.scenario
FASTDL=0 ./tests/run_server_test.sh tests/reze_native_jurassicpark4.scenario
FASTDL=0 ./tests/run_server_test.sh tests/reze_native_phase_a.scenario

# 6. Commit (Conventional Commits, never --no-verify). Release: bump VERSION, tag vX.Y.Z, push.

# 7. On a running server, hot-reload mid-round: reze_js_reload (JS) / reze_reload (JSON)
```

> **CRITICAL SAFETY RULE**: Never kill, restart, or bind the live server port `27015`. All automated tests run on isolated port `27099` via `tests/run_server_test.sh` with `FASTDL=0`.

---

## 3. QuickJS-ng `"reze"` SDK — Critical Gotchas

Always read `native/scripts/types/reze.d.ts` before writing JS. Import with `import * as reze from "reze";`.

1. **No `node:*` imports**: only ES2023 built-ins + `"reze"` + relative ES modules. Use `reze.server.readFile/writeFile/fileExists` (restricted to `addons/reze/data/`) and `reze.storage`.
2. **Watchdog**: 25 ms per callback / 80 ms per event. Never run heavy loops or disk writes inside `player_take_damage` or `tick_10hz`; cache config in `cfg.onReload()` and flush disk writes on round end / disconnect.
3. **GoldSrc bitmasks**: `FL_ONGROUND = 512`, `FL_FROZEN = 4096`, `FL_DUCKING = 16384`, `IN_USE = 32`, `IN_JUMP = 2`, `WEAPON_KNIFE = 29`, `WEAPON_HEGRENADE = 4`, `WEAPON_SMOKEGRENADE = 9`, `WEAPON_FLASHBANG = 25`.
4. **Slot-4 grenades need `GiveType.Append`**: `GiveType.Replace` for a flashbang deletes an existing HE in CS 1.6's shared slot 4 — always `player.giveItem("weapon_...", reze.GiveType.Append)`.
5. **Model swaps**: always `player.setModel(name, false)` (never `true`) to avoid `SVC_BAD`; batch mass changes via `classes.enqueueModelSet()`.
6. **Stock asset safety**: check `reze.server.fileExists()` before `precacheModel`/`precacheSound` on custom paths; fall back to stock sprites/sounds.
7. **Guard `player.bot`** on human-only UI/team hooks (canceling `joinclass` traps YaPB bots permanently); never send HUD/menus to bots.
8. **Hot-reload persistence**: module-level `let` resets on `reze_js_reload` — use `reze.state` and `before_reload`/`after_reload`.
9. **Persisted data**: key `reze.storage` by `player.authId`, skip bots, keep payloads small.
10. **Deploy before testing**: the harness boots the DEPLOYED copy under `hlds/` — run `./scripts/deploy.sh --clean` after editing tracked `native/scripts/` or `configs/`.
11. **Scenario PASS lines are ERE**: keep self-test case names `[A-Za-z0-9_]+` (regex specials broke matching once).
12. **Selftests are opt-in**: scenarios that invoke selftest/stress commands must run `set reze_enable_selftests 1` + `reze_js_reload` first (default is `"0"`).

---

## 4. Roadmap Status

- **Materia engine — SHIPPED**: `native/scripts/addons/materia.js` + `materia_effects.js` (pickupable items, `/materiaedit`, EntWatch HUD). No further work needed there.
- **UDP telemetry / web radar — REMOVED in v1.0.0**: the `reze.telemetry` export and the `fastdl.py` `/radar` SSE stream are gone; do not re-add them. The FastDL sidecar (`scripts/fastdl.py/sh`) now serves static `/cstrike/` downloads, `/healthz`, and the `/rpg` web UI only.
- **Native Bot Engine — SHIPPED**: `native/src/bot_*.cpp`, `native/src/bots/`, `native/scripts/addons/bots.js`, and `configs/reze/bots.json`.
- **Open ideas** (not implemented): BSP auto-objective 3D waypoints, speedrun timers/ghost playback, adaptive balancer, legacy ZP config importer (`scripts/migrate.py`). Implement one at a time, wiring each addon in `native/scripts/main.js`.

---

## 5. Checklist Before Committing

1. Every edited/new `.js` file passes `node --input-type=module --check < file.js`.
2. `./scripts/deploy.sh --build-native --clean` succeeds when C++ changed; `--clean` for JS/JSON.
3. `./scripts/gitops-check.sh` passes 100%.
4. All port-`27099` scenarios pass with 0 `[REZE_NATIVE_TEST] FAIL` and 0 uncaught `[ReZE-JS ERROR]` (see each scenario's `REQUIRE_NATIVE_PASS_COUNT`).
5. Conventional Commits; on a SemVer bump also update `VERSION`, tag `vX.Y.Z`, and push per `AGENTS.md` / `docs/GITOPS.md`.

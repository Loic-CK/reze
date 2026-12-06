# ReZE Native (`reze_mm_i386.so`) — C++ Metamod-R & Embedded Scripting Architecture

**Target Stack**: ReHLDS `3.15.0.896` (`IRehldsApi` v`3.15`) + ReGameDLL_CS `5.30.0.814` (`IReGameApi` v`5.30`, ABI-compatible with `5.3+`) + Metamod-R `1.3.0.149` + Linux 32-bit x86 (`-m32`, `ELF 32-bit LSB shared object, Intel 80386`)  
**Embedded Scripting Runtime**: **QuickJS-ng** (ES2023 JavaScript + checked-in TypeScript `reze.d.ts`, statically linked pure C11)  
**Coexistence**: Runs alongside pinned `yapb.so` 4.8.1432 for bot ownership and optional `amxmodx_mm_i386.so` for third-party Pawn plugins.

---

## 1. Scripting Runtime Selection: Why QuickJS-ng Wins Over Lua 5.4

Both **QuickJS-ng** and **Lua 5.4** are pure C, MIT-licensed, and statically linkable into a 32-bit `reze_mm_i386.so` with zero external `.so` dependencies. **QuickJS-ng** is the decisive choice for ReZE Native:

| Criterion | **QuickJS-ng (Selected)** | Lua 5.4 |
|---|---|---|
| **Language & Typing** | Full **ES2023** (`class`, `Map`, `Set`, destructuring, ES Modules `import`/`export`, `async`/`await`) + first-class **TypeScript `.d.ts`** autocomplete & optional `tsc --noEmit` static checking | Lua 5.4 (1-based arrays, tables for everything, no native classes/enums, external LuaLS annotations) |
| **Native JSON Support** | Built-in `JSON.parse()` / `JSON.stringify()` — maps 1:1 onto ReZE's existing `configs/reze/*.json` files with zero C glue | Requires a third-party C JSON library + Lua table conversion |
| **Async / Timers / Events** | Native `Promise` + `async`/`await` — multi-stage defend sequences, countdowns, and Materia cooldowns read linearly without callback pyramids | Coroutines require manual scheduler boilerplate |
| **Static `-m32` Footprint** | ~400–500 KB static `.a` compiled with `gcc -m32 -O2 -fPIC`; zero external `.so` deps | ~220 KB static `.a`; zero external `.so` deps |
| **Live Hot-Reload** | Fresh `JSContext` boots in `< 0.5 ms` → **atomic context swap** with automatic rollback on syntax/init error | Fast state recreation, slightly more manual module cache management |
| **GC Predictability** | **Reference-counted** immediate reclamation + cycle collector (`JS_RunGC`) triggered **only** on round end / idle frames (zero mid-fight GC pauses!) | Incremental/generational mark-sweep GC |
| **Hot-Path Speed** | Event handlers run in ~5–30 µs (10–30x faster than AMXX cross-plugin forwards); per-frame / per-packet hot paths run **100% in C++ (`-O2`)** | Comparable ~5–20 µs for event handlers |
| **Modder Ecosystem** | Universal JS/TS familiarity across web + game devs; shares exact types with the `/rpg` web UI | Smaller niche among CS 1.6 / modern modders |

### Architectural Rule: C++ Owns the Hot Loop, JS Owns the Game Rules
Per-frame (`1000 Hz`) and per-packet (`32 × 32` client entity packing) paths **never cross into the JS VM**:
- **Native C++ (`-O2`, nanosecond cost)**: `SV_AllowPhysent` semiclip, `/hide` packet culling in `MM_AddToFullPack` (PRE, `g_DllFuncTable`), `PM_*` bhop/double-jump/velocity policy, `.bsp` lump parsing, and the 60 Hz `boss_motor` / `laser_engine` actors. (Note: `AddToFullPack` is only invoked for real/HLTV clients — YaPB bots never receive client packet snapshots.)
- **QuickJS-ng Scripts (`native/scripts/`, microsecond cost)**: Round state machine, class definitions, shop/economy/XP, Materia rules, Boss behaviors, map triggers, HUD layouts, and admin/chat commands — declaratively configuring the C++ subsystems.

---

## 2. Verified ReHLDS & ReGameDLL C++ Interfaces

Verified directly against `sdk/rehlds/engine/` and `sdk/regamedll/dlls/`:

### 2.1 Interface Versions & Safe Acquisition
| Engine / DLL | Exported Factory | Interface Macro & String | Verified SDK Version | Runtime Server Version |
|---|---|---|---|---|
| **ReHLDS** (`engine_i486.so`) | `CreateInterface` via `dlopen("engine_i486.so", RTLD_NOW \| RTLD_NOLOAD)` | `VREHLDS_HLDS_API_VERSION` = `"VREHLDS_HLDS_API_VERSION001"` | Major `3`, Minor `15` (`sdk/rehlds/engine/rehlds_api.h:40-41,456`) | `3.15.0.896` |
| **ReHLDS MessageMgr** | `g_RehldsApi->GetMessageManager()` | `IMessageManager` | Major `2`, Minor `0` (`sdk/rehlds/engine/IMessageManager.h:284-285`) | `2.0` |
| **ReGameDLL** (`cs.so`) | `CreateInterface` via `dlopen(..., RTLD_NOW \| RTLD_NOLOAD)` on `gpGamedllFuncs` module (`dladdr`) | `VRE_GAMEDLL_API_VERSION` = `"VRE_GAMEDLL_API_VERSION001"` | Major `5`, Minor `3` baseline (`sdk/regamedll/dlls/regamedll_api.h:38-39,490`) | `5.30.0.814` |

> **ABI Compatibility Note on `sdk/regamedll/`**: ReGameDLL strictly appends new hookchains and virtual methods to the end of `IReGameHookchains` / `IReGameApi` (see `sdk/rehlds/public/interface.h:9-11`). Checking `api->GetMajorVersion() == 5 && api->GetMinorVersion() >= REGAMEDLL_API_VERSION_MINOR` works cleanly against live `cs.so` (`5.30 >= 5.3`) for all vtable slots in use (`CBasePlayer_Spawn`, `TraceAttack`, `TakeDamage`, `Killed`, `ResetMaxSpeed`, `PM_Move`, `PM_AirMove`, `RoundEnd`, `CSGameRules_*`, `GetGameRules()`, `GetFuncs()`, `GetPlayerMove()`).

### 2.2 Key C++ Hookchains & Native Interfaces Used
- **ReHLDS (`IRehldsHookchains`)**:
  - `SV_AllowPhysent` (`IHookChain<bool, edict_t*, edict_t*>`) — O(1) native semiclip (`g_TeamCache[ent] == g_TeamCache[client]`).
  - `SV_Frame` (`IVoidHookChain<>`) — deterministic script timer pump.
  - `SV_ActivateServer` / `SV_DropClient` / `ClientConnected` — server/client lifecycle tracking.
  - `IMessageManager` (`registerHook(msg_id, handler, priority)`) — zero-overhead interception/rewriting of `TextMsg`, `StatusIcon`, `BarTime2`, `Scenario`, `DeathMsg`, `ScoreAttrib`.
  - `RehldsFuncs_t`: `GetRealTime()`, `SV_EmitSound2()`, `SV_UpdateUserInfo()`, `DropClient()`, `GetHostFrameTime()`.
- **Metamod-R (`DLL_FUNCTIONS` & `NEW_DLL_FUNCTIONS`)**:
  - `pfnServerActivate` (POST) — runs `.bsp` Entity-Graph parser once per map load (`< 1 ms`) and notifies JS `map_start`.
  - `pfnServerDeactivate` — tears down per-map state.
  - `pfnAddToFullPack` (PRE, `g_DllFuncTable`) — **Network-level `/hide`**! Native C++ `MM_AddToFullPack` returning `0` on a flat `uint32_t g_HideMask[33]` bitmask before packing `entity_state_s` achieves true network packet culling at ~15 ns/call with zero Pawn bridge overhead. The PRE pass runs *before* `cs.so` overwrites render fields.
  - `pfnClientCommand` / `pfnClientPutInServer` / `pfnClientDisconnect` — chat/console commands & client lifecycle.
  - `pfnUse` / `pfnTouch` (optional PRE/POST or entity-key filter) — native map trigger/button/`game_text` capture without needing `hamsandwich`!
- **ReGameDLL (`IReGameHookchains`, `CCSPlayer`, `CHalfLifeMultiplay`)**:
  - `CSGameRules_RestartRound`, `CSGameRules_CheckWinConditions`, `RoundEnd`, `CSGameRules_CanHavePlayerItem`.
  - `CBasePlayer_Spawn`, `CBasePlayer_TraceAttack`, `CBasePlayer_TakeDamage`, `CBasePlayer_Killed`, `CBasePlayer_ResetMaxSpeed`, `CBasePlayer_GetIntoGame`, `CBasePlayer_HasRestrictItem`.
  - `PM_Move`, `PM_AirMove` — native C++ fast-bhop (`pm->fuser2 = 0.0f`), double-jump, and air-control physics.
  - `CBasePlayer::CSPlayer()` (`CCSPlayer*`) — direct zero-wrapper access to `SetNewPlayerModel`, `GiveNamedItem`, `RemoveAllItems`, `SetProgressBarTime2`, `JoinTeam`, `ReloadWeapons`, `AddAccount`.

---

## 3. Native C++ Engine Architecture (`native/`)

```mermaid
flowchart TB
    MM["Metamod-R 1.3.0.149\n(reze_mm_i386.so)"]
    API["Engine Bridge\nIRehldsApi 3.15 + IReGameApi 5.30\nDLL_FUNCTIONS + IMessageManager"]

    subgraph CPP["Native C++ Subsystems (Hot Paths — Zero VM Overhead)"]
        BSP["BSP Entity-Graph Parser\n(LUMP_ENTITIES -> target DAG)"]
        HIDE["Network /hide Culler\n(pfnAddToFullPack bitmask)"]
        SEMI["O(1) Semiclip\n(SV_AllowPhysent)"]
        PHYS["Physics & Knockback\n(PM_Move / TakeDamage)"]
        BOSS["60 Hz Boss Motor & Laser Engine\n(boss_motor.cpp / laser_engine.cpp)"]
    end

    subgraph VM["Embedded QuickJS-ng Host (Static libqjs.a, ES2023)"]
        HOST["VmHost (Atomic Hot-Reload + Watchdog)"]
        BUS["Cancellable Event Bus + Frame Timers"]
        BIND["Typed C++ Bindings (reze.* + reze.d.ts)"]
        JS["native/scripts/*.js\n(Core, Classes, Shop, Director, MapProfile, Materia, Modes)"]
    end

    MM --> API
    API --> CPP
    API --> HOST
    HOST --> BUS --> JS
    JS <--> BIND <--> CPP
```

### 3.1 Repository Layout (`native/`)
```text
native/
├── CMakeLists.txt                # 32-bit (-m32) C++20 build -> build/native/reze_mm_i386.so
│                                 # (statically links QuickJS-ng from sdk/quickjs-ng/)
├── src/
│   ├── engine_api.h              # Frozen internal C++20 contract (engine bridge API)
│   ├── plugin.cpp                # Metamod-R entry: GiveFnptrsToDll, Meta_Query/Attach/Detach,
│   │                             #   GetEntityAPI2/_Post, GetNewDLLFunctions; MM_StartFrame tick pump;
│   │                             #   MM_AddToFullPack (PRE /hide)
│   ├── reapi_bridge.cpp          # ReHLDS 3.15 + ReGameDLL 5.30 hookchains (28 in InitReGameHooks) & primitives
│   ├── js_host.cpp               # QuickJS-ng VM host: atomic hot-reload, exception barrier, watchdog, event dispatch
│   ├── js_bindings.cpp           # "reze" ES module bindings
│   ├── bsp_parser.cpp            # GoldSrc BSP v30 entity-graph & brush centroid parser
│   ├── boss_motor.cpp            # Native 60 Hz boss movement motor (process-global registry)
│   ├── laser_engine.cpp          # Native 60 Hz swept laser collision engine (process-global registry)
│   ├── bots/                     # Pinned YaPB IBotModule 3.6 adapter and vendored API header
│   ├── bridge/                   # Metamod-R, ReHLDS, and ReGameDLL hookchain translation units
│   ├── js/                       # QuickJS VM lifecycle, timers, storage, profiler, events
│   ├── js_bindings/              # "reze" ES-module native binding groups
│   └── world/                    # BSP lump/entity parsers and swept laser collision helpers
└── scripts/                      # ES2023 JavaScript (hot-reloadable — NO C++ rebuild needed!)
    ├── main.js                   # Entrypoint & module initialization order
    ├── core/                     # config.js, engine.js, utils.js, constants.js (+ sub-modules)
    ├── modules/                  # classes, combat, director, economy, profiles, hud,
    │                             # admin, los, mapprofile, stagehud, zone_editor
    ├── addons/                   # rounds, grenades, weapons, items, leader, YaPB director, bosses,
    │                             # lasers, materia, escalation, radar_pings, rpg, mapvote
    ├── tests/                    # native_selftest.js, standalone_selftest.js, stress_driver.js
    └── types/                    # reze.d.ts (single source of truth)
```
QuickJS-ng headers/sources are **not** vendored under `native/` — they live under **`sdk/quickjs-ng/`**
(gitignored, fetched by `scripts/fetch-sdk.sh`; CMake picks them up via `REZE_SDK_DIR` / `REZE_SDK_ROOT`).

### 3.2 Metamod-R Entry & Clean Detach Discipline
`plugin.cpp` exports the exact C symbols required by Metamod-R (`extern "C" __attribute__((visibility("default")))`):
- `GiveFnptrsToDll(enginefuncs_t *pengfuncsFromEngine, globalvars_t *pGlobals)`
- `Meta_Query(const char *interfaceVersion, plugin_info_t **plinfo, mutil_funcs_t *pMetaUtilFuncs)`
- `Meta_Attach(PLUG_LOADTIME now, META_FUNCTIONS *pFunctionTable, meta_globals_t *pMGlobals, gamedll_funcs_t *pGamedllFuncs)` — acquires `IRehldsApi` & `IReGameApi`, registers hookchains, boots `VmHost`, registers the C++ server commands `reze_js_reload` (alias `reze_scripts_reload`), `reze_native_status`, `reze_js_perf_dump`, `reze_js_perf_reset` (`native/src/plugin.cpp`); JS additionally registers `reze_bsp_dump`, `reze_map_profile`, and `reze_js_lifecycle` via `reze.registerCommand` in `main.js`.
- `Meta_Detach(PLUG_LOADTIME now, PL_UNLOAD_REASON reason)` — **strictly unregisters every ReHLDS/ReGameDLL hookchain and `IMessageManager` hook** and frees the QuickJS `JSContext` & `JSRuntime` cleanly (safe across `meta unload` and server `quit`). Note that `Plugin_info.unloadable` is **`PT_NEVER`**: HLDS `pfnAddServerCommand` has no unregister, so command callbacks would dangle after the `.so` is unloaded — the plugin must never actually be unloaded, but the hook unregistration above is still done rigorously.
- `GetEntityAPI2`, `GetEntityAPI2_Post`, `GetEngineFunctions`, `GetEngineFunctions_Post`, `GetNewDLLFunctions` (zero unused hooks registered — `nullptr` slots incur zero Metamod dispatch cost!).

### 3.3 QuickJS-ng VM Host: Safety, Watchdog & Atomic Mid-Round Hot-Reload
1. **Crash-Proof Exception Barrier**: Every C++ → JS entry (`CallEvent`, `RunTimer`, `EvalModule`) checks `JS_IsException(val)`. On error, it extracts `message` + `stack`, logs `[ReZE-JS ERROR] ...` to HLDS console & log, frees the exception, and returns a safe default — **a JS bug can never crash HLDS**.
2. **Runaway-Loop Watchdog**: `JS_SetInterruptHandler(rt, InterruptCb, &deadline)` aborts any single JS callback exceeding **25 ms** (`kCallbackWatchdogSec = 0.025`) and caps the aggregate dispatch of one event at **80 ms** across all listeners (`kEventDispatchWatchdogSec = 0.080`), using `RehldsFuncs->GetRealTime()`, throwing an internal timeout error instead of hanging the server!
3. **True Mid-Round Atomic Hot-Reload (`reze_js_reload`, alias `reze_scripts_reload`)**:
   - Persistent round/player state lives either in native C++ structs (team/role/hide/timers) or in `reze.state` (a lightweight C++ key-value JSON store surviving reloads).
   - On `reze_js_reload`:
     1. Fire `prepare_reload` on the active context so save-only state and
        storage snapshots are available to the replacement.
     2. Spin up a **candidate `JSContext`** with a fresh module loader
        (`reze.import` / ES `import`) and staged context-owned entities/output.
     3. Evaluate `native/scripts/main.js` and its imports against staged
        event/timer registries while hot state, storage, files, cvars, and
        native movement/semiclip policies are transactionally journaled.
     4. If **any** syntax or init exception occurs → restore those journals,
        remove candidate-owned entities, discard candidate output, print the
        full stacktrace, and **keep the previous live context running
        uninterrupted**.
     5. If clean → fire `before_reload` on the old context for teardown,
        atomically swap `activeCtx = candidateCtx`, destroy the old context,
        run `JS_RunGC(rt)`, flush candidate output, and fire `after_reload`.
4. **Typed JavaScript / TypeScript API (`reze.*`)**:
   ```ts
   // Preview of native/scripts/types/reze.d.ts
   export interface RezeEvent { cancel(): void; readonly cancelled: boolean; }
   export interface TakeDamageEvent extends RezeEvent {
     victim: Player; attacker: Player | null; inflictor: Entity | null;
     damage: number; damageBits: number; hitgroup: number;
   }
   export declare const reze: {
     on(event: "round_start", fn: () => void): () => void;
     on(event: "player_spawn", fn: (p: Player) => void): () => void;
     on(event: "take_damage", fn: (ev: TakeDamageEvent) => void): () => void;
     on(event: "trigger_activated", fn: (ev: TriggerEvent) => void): () => void;
     setTimeout(fn: () => void, ms: number): number;
     setInterval(fn: () => void, ms: number): number;
     clearTimer(id: number): void;
     players: { all(): Player[]; alive(): Player[]; byId(id: number): Player | null };
     hud: {
       chat(target: number, text: string): void;
       hud(target: number, opts: HudOpts, text: string): void;
       dhud(target: number, opts: DhudOpts, text: string): void;
       barTime2(target: number, durationSec: number, startPct?: number): void;
       scenarioIcon(target: number, active: boolean, sprite: string, alpha?: number): void;
       statusIcon(target: number, status: number, sprite: string, r?: number, g?: number, b?: number): void;
       money(target: number, amount: number, flash?: boolean): void;
       statusText(target: number, line: number, text: string): void;
     };
     worldUi: {
       precache(): boolean;
       setBossBar(bossEntId: number, origin: Vec3, ratio: number, zOffset?: number, scale?: number): boolean;
       removeBossBar(bossEntId: number): void;
       recordBossDamage(bossEntId: number, origin: Vec3, damage: number, critical?: boolean): void;
       setPlayerEnabled(playerId: number, enabled: boolean): void;
       isPlayerEnabled(playerId: number): boolean;
       clear(): void;
       stats(): WorldUiStats;
     };
     hide: { setMode(playerId: number, mode: "off" | "teammates" | "distance", radius?: number): void };
     semiclip: { setEnabled(enabled: boolean, humansOnly?: boolean): void };
     esp: { setViewers(mask: number): void; setTargets(mask: number): void;
            configure(viewers: number, targets: number, r: number, g: number, b: number, amt: number, rendermode: number): void;
            clear(): void };
     bsp: { getObjectives(): BspObjective[]; getGraph(): BspNode[] };
     config: { get<T>(dotPath: string, fallback: T): T; reload(): number };
     state: { get<T>(key: string): T | undefined; set(key: string, val: unknown): void };
   };
   ```

### 3.4 JS Modules & Zero-Config Map Profiler Data Flow (`modules/mapprofile.js`)
`native/scripts/main.js` boots the ES2023 modules in `native/scripts/` (`core/config.js`,
`core/engine.js`, `modules/classes.js`, `modules/combat.js`, `modules/director.js`,
`modules/economy.js`, `modules/shop.js`, `modules/hud.js`, `modules/admin.js`,
`modules/mapprofile.js`, `modules/stagehud.js`, `modules/los.js`). The main
entrypoint declares these modules in the `core/lifecycle.js` registry so
dependency order and reload snapshot/restore behavior are explicit. The map
profiler turns the C++ BSP parse into zero-config game rules; its contract is
defined by the exports in `modules/mapprofile.js`:

```text
map_start event
  → modules/mapprofile.js initMapProfiler() → profileCurrentMap()
      buildProfile() over reze.bsp.getMapData() (BSP v30 entity graph, ~0.25 ms)
      → cache in reze.state "mapprofile" + persist reze.storage "maps"/<map>
  → modules/director.js map_start handler → loadDirectorConfig() fallback merge
      toTriggerRules()/toBossRules() fill gaps per targetname — map JSON always wins;
      toEscapeZones() only when configs/reze/maps/<map>.json defines no escape_zones
  → handleMapTrigger() matches button/trigger activations by targetname
```

`main.js` registers the `reze_map_profile [rebuild] [json]` console command and
`admin.js` prints the profile balance line in the status output.

Hybrid HUD & Stage Flow (`modules/hud.js` + `modules/stagehud.js`):
`modules/hud.js` owns a zero-overlap 4-channel HUD layout (Ch. 1 Player Status, Ch. 2 Unified Top Objective Bar, Ch. 3 EntWatch, Ch. 4 opt-in Speedometer), a single priority-preempted DHUD banner slot (`SURVIVAL > OBJECTIVE > ROUND > CALLOUT`), native CS 1.6 widgets (`Money` synced to Ammo Points, `StatusIcon` tactical badges, `BarTime2` defend/Materia arbiter, auto-clearing `StatusText` toasts), and 3 presets (`Standard`, `Minimal`, `Off`). `modules/stagehud.js` publishes `stage_changed` banners through `hud.showBanner()` when the map JSON defines stages (`director.getStageFlow()`, never the BSP profile). Arena bosses pair with `reze.worldUi` for a floating 3D HP bar (`reze_boss_hp.spr`) and 0.25s-aggregated 3D damage popups (`reze_dmg_digits.spr`).

Software LOS (`modules/los.js`):
`los.eyeOf()` / `los.hasLOS()` / `losInfo()` — segment sampling over
`reze.entities.isHullVacant` → consumed by gameplay modules (config `los` block in `core.json`).

---

## 4. Native C++ Engine Superpowers (Unlocked Beyond Pawn)

### 4.1 Native GoldSrc `.bsp` Entity-Graph Parser (`native/src/bsp_parser.cpp`)
- On `pfnServerActivate`, reads `hlds/cstrike/maps/<mapname>.bsp` header (validates GoldSrc BSP v30 magic `0x1e000000`) and parses **Lump 0 (`LUMP_ENTITIES`)** directly in C++ (`< 1 ms` for a 4–10 MB ZE map!).
- Also extracts brush model `*N` bounding boxes from **Lump 14 (`LUMP_MODELS`)** so every `func_button`, `trigger_once`, `trigger_multiple`, `func_door`, `func_breakable`, and `func_tracktrain` has an exact **3D world-space centroid** (even when the entity has `origin (0,0,0)` as most GoldSrc brush entities do!).
- Builds a directed dependency graph (`targetname` → `target` / `multi_manager` keys with delay values → `game_text` messages / `func_door` opens / `trigger_hurt` nuke):
  - **Auto-extracts defend durations** from `multi_manager` key-delay pairs (e.g., `"gate_door" "25"` = exact 25.0s hold even when the map has NO `game_text`!).
  - Exposes ordered 3D objective waypoints to JS for live **3D Waypoint Sprites** & **Objective Distance HUD** on *any* ZE map with zero manual config!

### 4.2 True Network-Level `/hide` (`MM_AddToFullPack` PRE in `plugin.cpp`)
- Modes per client: `OFF`, `TEAMMATES` (hide all teammates), `DISTANCE <units>` (hide teammates within e.g. 256u).
- Maintains a flat `uint32_t g_HideMask[33]` (updated on team change / command) + optional squared-distance check inside `pfnAddToFullPack` (PRE):
  - If `host` is a real client (`1..32`), `ent` is another player (`1..32`, `ent != host`), and `(g_HideMask[host] & (1u << ent))` is set (and within hide radius if distance mode) → **return `0` immediately (`MRES_SUPERCEDE`)**!
  - Hidden teammates are **never serialized into `entity_state_s` or sent over the wire**, cutting entity delta bandwidth by up to 60% and eliminating client FPS drops during 32-player holds!

### 4.3 Native O(1) Semiclip & High-Tick Physics (`SV_AllowPhysent` / `PM_*` in `plugin.cpp` + `reapi_bridge.cpp`)
- `IRehldsHookchains::SV_AllowPhysent`: 3-instruction check on `g_TeamCache[ent] == g_TeamCache[client]`.
- `PM_Move` / `PM_AirMove`: native C++ bhop `pm->fuser2 = 0.0f`, double-jump impulse, and directional knockback math running at full 1000 FPS with zero JS overhead.

### 4.4 Native 60 Hz Boss Motor & Laser Engine (`boss_motor.cpp` / `laser_engine.cpp`)
- Both engines run as pure C++20 at the server tick rate — zero JS per-frame cost — and keep process-global registries.
- On `reze_js_reload` the VM host fires `before_reload` on the old context, atomically swaps in the candidate context, then calls `boss_motor::ClearAll()` / `lasers::ClearAll()` so instances holding callbacks into the destroyed context cannot fire into the fresh one; `addons/bosses.js` / `addons/lasers.js` re-register their actors on eval / `after_reload`.

---

## 5. Coexistence with AMX Mod X

### 5.1 Metamod-R Registration (`hlds/cstrike/addons/metamod/plugins.ini`)
```ini
; Metamod-R plugins configuration
linux addons/reze/dlls/reze_mm_i386.so
linux addons/amxmodx/dlls/amxmodx_mm_i386.so
```
- **Zero Collisions During Coexistence**:
  - ReZE Native registers its own server commands (`reze_js_reload`, `reze_native_status`, `reze_js_perf_dump`, `reze_js_perf_reset`, plus JS-side `reze_bsp_dump`, `reze_map_profile`, …) while AMXX plugins remain active; `reze_native_standalone "1"` (default) boots the full native stack regardless.
  - All ReHLDS/ReGameDLL hooks chain cleanly via `chain->callNext(...)` at `HC_PRIORITY_DEFAULT`, so ReAPI and AMXX plugins observe every hook unchanged.
  - The legacy AMXX ReZE module stack no longer exists — AMX Mod X is loaded only for server owners' own third-party `.amxx` plugins.

---

## 6. Build, Deployment & Verification Integration

- `scripts/build-native.sh`: runs CMake `-m32` build into
  `build/native/reze_mm_i386.so`, reading stable or beta/RC SemVer from
  `VERSION`, and validates `file` reports
  `ELF 32-bit LSB shared object, Intel 80386` (CI additionally verifies
  `<= GLIBC_2.31` via `readelf -V`).
- `scripts/deploy.sh` (AMXX-optional; `--build-native` rebuilds first): deploys `reze_mm_i386.so` → `hlds/cstrike/addons/reze/dlls/`, `native/scripts/` → `hlds/cstrike/addons/reze/scripts/`, and `configs/reze/` → `hlds/cstrike/addons/reze/configs/` (plus the AMXX tree when `addons/amxmodx/` is present).
- `.gitignore`: ignores `/hlds/`, `/sdk/`, `/steamcmd/`, `/build/`, and binary outputs (`*.so`, `*.o`, `*.a`, `*.amxx`, …) while tracking `native/CMakeLists.txt`, `native/src/`, `native/scripts/`, `configs/`, and `scripts/` (QuickJS-ng sources are fetched into the gitignored `sdk/quickjs-ng/` by `scripts/fetch-sdk.sh`).
- `tests/run_server_test.sh`: verifies `meta list` shows `ReZE Native` in `RUN` state, `reze_native_status`, `reze_bsp_dump`, `reze_js_reload` (both valid reload and intentional syntax-error rollback!), and clean `quit` with zero crashes or leaks.

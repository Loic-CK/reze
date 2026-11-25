# ReZE Native v2 (`reze_mm_i386.so`) — C++ Metamod-R & Embedded Scripting Architecture

**Target Stack**: ReHLDS `3.15.0.896` (`IRehldsApi` v`3.15`) + ReGameDLL_CS `5.30.0.814` (`IReGameApi` v`5.30`, ABI-compatible with `5.3+`) + Metamod-R `1.3.0.149` + Linux 32-bit x86 (`-m32`, `ELF 32-bit LSB shared object, Intel 80386`)  
**Embedded Scripting Runtime**: **QuickJS-ng** (ES2023 JavaScript + checked-in TypeScript `reze.d.ts`, statically linked pure C11)  
**Coexistence**: Runs cleanly alongside `amxmodx_mm_i386.so` and `yapb.so` for zero-downtime incremental migration.

---

## 1. Scripting Runtime Selection: Why QuickJS-ng Wins Over Lua 5.4

Both **QuickJS-ng** and **Lua 5.4** are pure C, MIT-licensed, and statically linkable into a 32-bit `reze_mm_i386.so` with zero external `.so` dependencies. **QuickJS-ng** is the decisive choice for ReZE Native v2:

| Criterion | **QuickJS-ng (Selected)** | Lua 5.4 |
|---|---|---|
| **Language & Typing** | Full **ES2023** (`class`, `Map`, `Set`, destructuring, ES Modules `import`/`export`, `async`/`await`) + first-class **TypeScript `.d.ts`** autocomplete & optional `tsc --noEmit` static checking | Lua 5.4 (1-based arrays, tables for everything, no native classes/enums, external LuaLS annotations) |
| **Native JSON Support** | Built-in `JSON.parse()` / `JSON.stringify()` — maps 1:1 onto ReZE's existing `configs/reze/*.json` files with zero C glue | Requires a third-party C JSON library + Lua table conversion |
| **Async / Timers / Events** | Native `Promise` + `async`/`await` — multi-stage defend sequences, countdowns, and Materia cooldowns read linearly without callback pyramids | Coroutines require manual scheduler boilerplate |
| **Static `-m32` Footprint** | ~400–500 KB static `.a` compiled with `gcc -m32 -O2 -fPIC`; zero external `.so` deps | ~220 KB static `.a`; zero external `.so` deps |
| **Live Hot-Reload** | Fresh `JSContext` boots in `< 0.5 ms` → **atomic context swap** with automatic rollback on syntax/init error | Fast state recreation, slightly more manual module cache management |
| **GC Predictability** | **Reference-counted** immediate reclamation + cycle collector (`JS_RunGC`) triggered **only** on round end / idle frames (zero mid-fight GC pauses!) | Incremental/generational mark-sweep GC |
| **Hot-Path Speed** | Event handlers run in ~5–30 µs (10–30x faster than AMXX cross-plugin forwards); per-frame / per-packet hot paths run **100% in C++ (`-O2`)** | Comparable ~5–20 µs for event handlers |
| **Modder Ecosystem** | Universal JS/TS familiarity across web + game devs; shares exact types with the Web Radar UI | Smaller niche among CS 1.6 / modern modders |

### Architectural Rule: C++ Owns the Hot Loop, JS Owns the Game Rules
Per-frame (`1000 Hz`) and per-packet (`32 × 32` client entity packing) paths **never cross into the JS VM**:
- **Native C++ (`-O2`, nanosecond cost)**: `SV_AllowPhysent` semiclip, per-viewer through-wall ESP glow patched onto the packed `entity_state_s` in `MM_AddToFullPack_Post` (`g_DllFuncTablePost.pfnAddToFullPack`, running *after* `cs.so`, using `1u << (id - 1)` 32-slot bitmasks, slots 1..32) (`reze.esp`), `/hide` packet culling in `MM_AddToFullPack` (PRE, `g_DllFuncTable`), `PM_*` bhop/double-jump/velocity policy, `.bsp` lump parsing, and non-blocking UDP telemetry. (Note: `AddToFullPack` is only invoked for real/HLTV clients — YaPB bots never receive client packet snapshots.)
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

> **ABI Compatibility Note on `sdk/regamedll/`**: ReGameDLL strictly appends new hookchains and virtual methods to the end of `IReGameHookchains` / `IReGameApi` (see `sdk/rehlds/public/interface.h:9-11`). Checking `api->GetMajorVersion() == 5 && api->GetMinorVersion() >= REGAMEDLL_API_VERSION_MINOR` works cleanly against live `cs.so` (`5.30 >= 5.3`) for all core vtable slots (`CBasePlayer_Spawn`, `TraceAttack`, `TakeDamage`, `Killed`, `ResetMaxSpeed`, `PM_Move`, `PM_AirMove`, `RoundEnd`, `CSGameRules_*`, `GetGameRules()`, `GetFuncs()`, `GetPlayerMove()`). Before Phase B ports grenades or `TakeDamageImpulse`, refresh `sdk/regamedll/` headers to `5.30` so newer tail-end hookchains (`PM_Jump`, `ThrowHeGrenade`, `CGrenade_Explode*`, `CBasePlayer_TakeDamageImpulse`) are directly typed in C++.

### 2.2 Key C++ Hookchains & Native Interfaces Used
- **ReHLDS (`IRehldsHookchains`)**:
  - `SV_AllowPhysent` (`IHookChain<bool, edict_t*, edict_t*>`) — O(1) native semiclip (`g_TeamCache[ent] == g_TeamCache[client]`).
  - `SV_CreatePacketEntities` (`IHookChain<int, sv_delta_s, IGameClient*, packet_entities_s*, sizebuf_s*>`) — virtual entity injection (3D World-Record ghost players, per-client Materia markers without consuming real server edicts!).
  - `SV_Frame` (`IVoidHookChain<>`) — deterministic script timer pump & throttled `10 Hz` UDP telemetry emitter.
  - `SV_ActivateServer` / `SV_DropClient` / `ClientConnected` — server/client lifecycle tracking.
  - `IMessageManager` (`registerHook(msg_id, handler, priority)`) — zero-overhead interception/rewriting of `TextMsg`, `StatusIcon`, `BarTime2`, `Scenario`, `DeathMsg`, `ScoreAttrib`.
  - `RehldsFuncs_t`: `GetRealTime()`, `SV_EmitSound2()`, `SV_UpdateUserInfo()`, `DropClient()`, `GetHostFrameTime()`.
- **Metamod-R (`DLL_FUNCTIONS` & `NEW_DLL_FUNCTIONS`)**:
  - `pfnServerActivate` (POST) — runs `.bsp` Entity-Graph parser once per map load (`< 1 ms`) and notifies JS `map_start`.
  - `pfnServerDeactivate` — tears down per-map state and flushes telemetry/stats.
  - `pfnAddToFullPack` (PRE, `g_DllFuncTable`) — **Network-level `/hide`**! Native C++ `MM_AddToFullPack` returning `0` on a flat `uint32_t g_HideMask[33]` bitmask before packing `entity_state_s` achieves true network packet culling at ~15 ns/call with zero Pawn bridge overhead. The PRE pass runs *before* `cs.so` overwrites render fields.
  - `pfnAddToFullPack` (POST, `g_DllFuncTablePost`) — **per-viewer ESP glow**: `MM_AddToFullPack_Post` runs *after* `cs.so` and patches `kRenderGlow` (rendermode 3) + color on the packed `entity_state_s` only for hosts/targets whose `1u << (id - 1)` bit is set (slots 1..32) — only real/HLTV clients receive packet snapshots, so bots are never affected.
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
        GHOST["Virtual Entity / Ghost Injector\n(SV_CreatePacketEntities)"]
        TEL["Non-Blocking UDP Telemetry\n(127.0.0.1:27098 -> fastdl.py)"]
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
│   │                             #   MM_AddToFullPack (PRE /hide) + MM_AddToFullPack_Post (POST ESP)
│   ├── reapi_bridge.cpp          # ReHLDS 3.15 + ReGameDLL 5.30 hookchains (28 in InitReGameHooks) & primitives
│   ├── js_host.cpp               # QuickJS-ng VM host: atomic hot-reload, exception barrier, 5 ms watchdog, event dispatch
│   ├── js_bindings.cpp           # "reze" ES module bindings
│   └── bsp_parser.cpp            # GoldSrc BSP v30 entity-graph & brush centroid parser
└── scripts/                      # ES2023 JavaScript (hot-reloadable — NO C++ rebuild needed!)
    ├── main.js                   # Entrypoint & module initialization order
    ├── core/                     # config.js, engine.js
    ├── modules/                  # classes.js, combat.js, director.js, economy.js, shop.js, hud.js,
    │                             # admin.js, los.js, mapprofile.js, stagehud.js
    ├── addons/                   # rounds.js, grenades.js, weapons.js, items.js, leader.js
    ├── tests/                    # native_selftest.js, standalone_selftest.js
    └── types/                    # reze.d.ts (single source of truth), mapprofile.d.ts
```
QuickJS-ng headers/sources are **not** vendored under `native/` — they live under **`sdk/quickjs-ng/`**
(gitignored, fetched by `scripts/fetch-sdk.sh`; CMake picks them up via `REZE_SDK_DIR` / `REZE_SDK_ROOT`).

### 3.2 Metamod-R Entry & Clean Detach Discipline
`plugin.cpp` exports the exact C symbols required by Metamod-R (`extern "C" __attribute__((visibility("default")))`):
- `GiveFnptrsToDll(enginefuncs_t *pengfuncsFromEngine, globalvars_t *pGlobals)`
- `Meta_Query(const char *interfaceVersion, plugin_info_t **plinfo, mutil_funcs_t *pMetaUtilFuncs)`
- `Meta_Attach(PLUG_LOADTIME now, META_FUNCTIONS *pFunctionTable, meta_globals_t *pMGlobals, gamedll_funcs_t *pGamedllFuncs)` — acquires `IRehldsApi` & `IReGameApi`, registers hookchains, boots `VmHost`, registers server commands (`reze_native_status`, `reze_scripts_reload`, `reze_bsp_dump`, `reze_hide_debug`).
- `Meta_Detach(PLUG_LOADTIME now, PL_UNLOAD_REASON reason)` — **strictly unregisters every ReHLDS/ReGameDLL hookchain and `IMessageManager` hook**, closes the UDP socket, and frees the QuickJS `JSContext` & `JSRuntime` cleanly (safe across `meta unload` and server `quit`). Note that `Plugin_info.unloadable` is **`PT_NEVER`**: HLDS `pfnAddServerCommand` has no unregister, so command callbacks would dangle after the `.so` is unloaded — the plugin must never actually be unloaded, but the hook unregistration above is still done rigorously.
- `GetEntityAPI2`, `GetEntityAPI2_Post`, `GetEngineFunctions`, `GetEngineFunctions_Post`, `GetNewDLLFunctions` (zero unused hooks registered — `nullptr` slots incur zero Metamod dispatch cost!).

### 3.3 QuickJS-ng VM Host: Safety, Watchdog & Atomic Mid-Round Hot-Reload
1. **Crash-Proof Exception Barrier**: Every C++ → JS entry (`CallEvent`, `RunTimer`, `EvalModule`) checks `JS_IsException(val)`. On error, it extracts `message` + `stack`, logs `[ReZE-JS ERROR] ...` to HLDS console & log, frees the exception, and returns a safe default — **a JS bug can never crash HLDS**.
2. **Runaway-Loop Watchdog**: `JS_SetInterruptHandler(rt, InterruptCb, &deadline)` aborts any single JS invocation exceeding `5.0 ms` (configurable) using `RehldsFuncs->GetRealTime()`, throwing an internal timeout error instead of hanging the server!
3. **True Mid-Round Atomic Hot-Reload (`reze_scripts_reload`)**:
   - Persistent round/player state lives either in native C++ structs (team/role/hide/timers) or in `reze.state` (a lightweight C++ key-value JSON store surviving reloads).
   - On `reze_scripts_reload`:
     1. Spin up a **candidate `JSContext`** (in `< 0.5 ms`) with fresh module loader (`reze.import` / ES `import`).
     2. Evaluate `native/scripts/main.js` and its imports against a staged event/timer registry.
     3. If **any** syntax or init exception occurs → destroy candidate context, print full stacktrace, and **keep the previous live context running uninterrupted!**
     4. If clean → fire `before_reload` on old context, atomically swap `activeCtx = candidateCtx`, destroy old context, run `JS_RunGC(rt)`, and fire `after_reload`!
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
       send(target: number, opts: HudOpts, text: string): void;
       dhud(target: number, opts: DhudOpts, text: string): void;
       barTime2(target: number, durationSec: number, startPct: number): void;
       scenario(target: number, active: boolean, sprite: string, alpha?: number): void;
     };
     hide: { setMode(playerId: number, mode: "off" | "teammates" | "distance", radius?: number): void };
     semiclip: { setEnabled(enabled: boolean, humansOnly?: boolean): void };
     esp: { setViewers(mask: number): void; setTargets(mask: number): void;
            configure(viewers: number, targets: number, r: number, g: number, b: number, amt: number, rendermode: number): void;
            clear(): void };
     bsp: { getObjectives(): BspObjective[]; getGraph(): BspNode[] };
     config: { get<T>(dotPath: string, fallback: T): T; reload(): number };
     state: { get<T>(key: string): T | undefined; set(key: string, val: unknown): void };
     telemetry: { emit(topic: string, payload: Record<string, unknown>): void };
   };
   ```

### 3.4 JS Modules & Zero-Config Map Profiler Data Flow (`modules/mapprofile.js`)
`native/scripts/main.js` boots the ES2023 modules in `native/scripts/` (`core/config.js`,
`core/engine.js`, `modules/classes.js`, `modules/combat.js`, `modules/director.js`,
`modules/economy.js`, `modules/shop.js`, `modules/hud.js`, `modules/admin.js`,
`modules/mapprofile.js`, `modules/stagehud.js`, `modules/los.js`). The map profiler turns the C++ BSP parse into zero-config game
rules — the `MapProfile` schema lives in **`native/scripts/types/mapprofile.d.ts`**:

```text
map_start event
  → modules/mapprofile.js initMapProfiler() handler (mapprofile.js:366) → profileCurrentMap() (:289)
      buildProfile() over reze.bsp.getMapData() (BSP v30 entity graph, ~0.25 ms)
      → cache in reze.state "mapprofile" + persist reze.storage "maps"/<map> (namespace :32)
  → modules/director.js map_start handler (director.js:826) → loadDirectorConfig() (:83) fallback merge
      toTriggerRules()/toBossRules() fill gaps per targetname — map JSON always wins (:150-182);
      toEscapeZones() only when configs/reze/maps/<map>.json defines no escape_zones (:233-238)
  → handleMapTrigger() (director.js:374) matches button/trigger activations by targetname
```

`main.js` registers the `reze_map_profile [rebuild] [json]` console command (`main.js:382`) and
`admin.js` prints the profile balance line in the status output (`admin.js:602`).

Stage-flow HUD (`modules/stagehud.js`, init after `hud.initHud()` in `main.js`):
`stage_changed` / `defend_start` / `defend_end` events + `tick_1hz` → `stagehud.js` render tick →
`reze.hud.dhud` broadcasts (defend countdown bar always; stage line + `NEXT:` hint + stage-change
banner only when the map JSON defines stages — `director.getStageFlow()`, never the BSP profile).

Software LOS (`modules/los.js`):
`los.eyeOf()` / `los.hasLOS()` / `losInfo()` — segment sampling over
`reze.entities.isHullVacant` → consumed by gameplay modules (config `los` block in `core.json`).

Stalker ESP Sense (`addons/items.js` + C++ `reze.esp`):
`tick_10hz` → `items.js renderEsp()` (masks refreshed at 5 Hz) →
`reze.esp.configure(viewersMask, humanMask, 255, 40, 40, 170, 3)` → `MM_AddToFullPack_Post`
(`g_DllFuncTablePost.pfnAddToFullPack`, POST — runs *after* `cs.so` overwrites render fields)
patches kRenderGlow (rendermode 3, no depth test) + red onto the **packed `entity_state_s`** of
all alive humans (target mask), but only in the packet copy of hosts whose viewer bit is set —
`1u << (id - 1)` 32-slot bitmasks (slots 1..32) — so the live edicts shared by all other viewers
are never mutated (the old edict-wide `ApplyEspEdictGlow`/`MM_StartFrame` path was removed);
a small `ESP <n>s` countdown dhud (channel 2) remains, and `reze.esp.clear()` runs when no
Stalker is active. `AddToFullPack` is only called for real/HLTV clients — YaPB bots never
receive client packet snapshots.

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
- **Per-viewer ESP glow** (`reze.esp`, `plugin.cpp`): `MM_AddToFullPack_Post` (`g_DllFuncTablePost.pfnAddToFullPack`, POST — runs after `cs.so`) sets a red `kRenderGlow` shell (rendermode `3` = no depth test) on the **packed `entity_state_s`** of players whose bit is in `g_EspTargetMask`, but only in the packet copy of hosts whose bit is in `g_EspViewerMask` — visible **through walls** for the intended viewers only, while the live edicts are never mutated. Masks use `1u << (id - 1)` (slots 1..32, so slot 32 = bit 31 — never `1u << 32`). `AddToFullPack` fires only for real/HLTV clients (bots never receive packet snapshots). The PRE hook `MM_AddToFullPack` (`g_DllFuncTable`) is reserved for the `/hide` culling above.

### 4.3 Native O(1) Semiclip & High-Tick Physics (`SV_AllowPhysent` / `PM_*` in `plugin.cpp` + `reapi_bridge.cpp`)
- `IRehldsHookchains::SV_AllowPhysent`: 3-instruction check on `g_TeamCache[ent] == g_TeamCache[client]` (disabled automatically during Phase A while AMXX `reze_director` owns semiclip, toggled cleanly via `core.json` `"native.semiclip": true` in Phase B).
- `PM_Move` / `PM_AirMove`: native C++ bhop `pm->fuser2 = 0.0f`, double-jump impulse, and directional knockback math running at full 1000 FPS with zero Pawn overhead.

### 4.4 Non-Blocking UDP Telemetry → `scripts/fastdl.py` Live 2D Web Radar (`reze.telemetry` bindings)
- Opens a single `AF_INET`, `SOCK_DGRAM`, `O_NONBLOCK` socket targeting `127.0.0.1:27098` (configurable).
- At `10 Hz` inside `SV_Frame`, packs a `< 1.4 KB` JSON/compact telemetry frame (`map`, `state`, `round`, `defend`, `boss`, `players: [{id, name, team, role, hp, x, y, yaw, alive}]`, `objectives`) and calls `sendto()`. If no listener is running or kernel buffer is full (`EAGAIN`/`ECONNREFUSED`), drops silently in `< 5 µs` — **zero blocking, zero threads in HLDS**.
- `scripts/fastdl.py` runs a tiny background UDP receiver thread storing the latest snapshot in memory and serves `/radar` (HTML5 Canvas 2D map overview + live player dots/cones, boss HP bar, defend timer) via Server-Sent Events (`/api/telemetry/stream`)!

---

## 5. Coexistence & Incremental Migration Plan

### 5.1 Metamod-R Registration (`hlds/cstrike/addons/metamod/plugins.ini`)
```ini
; Metamod-R plugins configuration
linux addons/reze/dlls/reze_mm_i386.so
linux addons/amxmodx/dlls/amxmodx_mm_i386.so
linux addons/yapb/bin/yapb.so
```
- **Zero Collisions During Coexistence**:
  - Native v2 registers its own command prefix (`reze_native_status`, `reze_scripts_reload`, `reze_bsp_dump`, `reze_hide`) while AMXX modules remain active.
  - All ReHLDS/ReGameDLL hooks chain cleanly via `chain->callNext(...)` at `HC_PRIORITY_DEFAULT`, so ReAPI 5.29 and AMXX plugins observe every hook unchanged.
  - Ownership flags in `configs/reze/core.json` (`"native": { "enabled": true, "own_semiclip": false, "own_hide": true, "own_bsp_graph": true, "telemetry_port": 27098 }`) guarantee no subsystem is ever double-handled by both C++ and AMXX!

### 5.2 Phased Roadmap

#### Phase A — Bootstrap, VM Host & Coexistence Proof (Zero Disruption)
1. Build `native/` with CMake (`-m32`, `-O2`, `-fPIC`) + vendored **QuickJS-ng** → `build/native/reze_mm_i386.so`, deployed via `scripts/deploy.sh` to `hlds/cstrike/addons/reze/dlls/reze_mm_i386.so`.
2. Wire Metamod-R entry, `IRehldsApi 3.15` + `IReGameApi 5.30` acquisition, `VmHost` (with atomic `reze_scripts_reload` + error rollback + 5 ms watchdog), and `native/scripts/types/reze.d.ts`.
3. Ship **2 immediate C++ superpowers** running cleanly alongside all 14 existing AMXX plugins:
   - **Native `.bsp` Entity-Graph Parser** (`reze_bsp_dump` showing parsed buttons, doors, `multi_manager` defend delays, and 3D centroids on `ze_jurassicpark4`!).
   - **Network-Level `/hide`** (`say /hide`, `reze_hide`, `pfnAddToFullPack` bitmask culling).
4. Verify via `tests/run_server_test.sh` (new `tests/reze_native.scenario` + existing `tests/reze_jurassicpark4.scenario` & `tests/reze_full.scenario` all 100% green, 0 crashes, 0 AMXX errors, 0 perf spikes!).

#### Phase B — Incremental Module-by-Module Port (Zero Downtime)
Port AMXX `.sma` modules into `native/scripts/modules/*.js` in strict dependency order, disabling each `.amxx` in `configs/plugins-reze.ini` one at a time and re-running the test suite after each step:
1. `reze_config.amxx` → `scripts/modules/config.js` (native `JSON.parse` cascade + hot-reload)
2. `reze_director.amxx` → C++ `semiclip` + `bsp_graph` + `scripts/modules/director.js`
3. `reze_hud.amxx` & `reze_admin.amxx` → `scripts/modules/hud.js` & `admin.js`
4. `reze_economy.amxx` & `reze_shop.amxx` → `scripts/modules/economy.js` (SQLite/JSON persistence) & `shop.js`
5. `reze_classes.amxx` & `reze_combat.amxx` → C++ `physics` + `scripts/modules/classes.js` & `combat.js`
6. `reze_core.amxx` + Showcase Addons → `scripts/core/engine.js`, `addons/rounds.js`, `addons/grenades.js`, `addons/weapons.js`, `addons/leader.js`
7. Retire `configs/plugins-reze.ini` (AMXX remains optional for third-party admin plugins, or can be unloaded completely for a pure native server!).

#### Phase C — CS2-Level ZE Features
1. **BSP Auto-Objective 3D Waypoints**: Dynamic 3D beacons & HUD distance markers to the next unpressed `func_button` / extraction point using `bsp_graph`.
2. **Materia Engine (`scripts/modules/materia.js`)**: Pickupable map items (Heal, Push, Wind, Frost, Gravity, Ammo) with parented glowing sprites, owner HUD cooldown bars (`BarTime2` / `Scenario`), and C++ radius physics.
3. **Live 2D Web Radar**: `reze.telemetry` → `scripts/fastdl.py` (`/radar` live HTML5 Canvas + map overview overlay).
4. **3D World-Record Ghost Playback**: Compact binary tick recorder (`origin`, `angles`, `sequence`, `gaitsequence` at `30 Hz` for fastest escape run) rendered to players via virtual entity injection in `SV_CreatePacketEntities` without touching server edict limits!

---

## 6. Build, Deployment & Verification Integration

- `scripts/build-native.sh` (invoked optionally by `scripts/build.sh --native`): runs CMake `-m32` build into `build/native/reze_mm_i386.so`, validates `file` reports `ELF 32-bit LSB shared object, Intel 80386`, and verifies zero undefined non-glibc/engine symbols (`ldd` / `nm -u`).
- `scripts/deploy.sh` (AMXX-optional; `--build-native` rebuilds first): deploys `reze_mm_i386.so` → `hlds/cstrike/addons/reze/dlls/`, `native/scripts/` → `hlds/cstrike/addons/reze/scripts/`, and `configs/reze/` → `hlds/cstrike/addons/reze/configs/` (plus the AMXX tree when `addons/amxmodx/` is present).
- `.gitignore`: ignores `build/`, `native/build/`, `sdk/`, `hlds/`, `*.o`, `*.a`, `*.so` while tracking `native/CMakeLists.txt`, `native/src/`, `native/scripts/`, `configs/`, and `scripts/` (QuickJS-ng sources are fetched into the gitignored `sdk/quickjs-ng/` by `scripts/fetch-sdk.sh`).
- `tests/run_server_test.sh`: verifies `meta list` shows `ReZE Native` in `RUN` state, `reze_native_status`, `reze_bsp_dump`, `reze_scripts_reload` (both valid reload and intentional syntax-error rollback!), and clean `quit` with zero crashes or leaks.

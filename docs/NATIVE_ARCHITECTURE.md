# ReZE Native Architecture (`reze_mm_i386.so`)

C++20 Metamod-R plugin (`-m32`, Intel 80386 ELF) targeting **ReHLDS `3.15.0.896`** (`IRehldsApi` 3.15), **ReGameDLL_CS `5.30.0.814`** (`IReGameApi` 5.30), and **Metamod-R `1.3.0.149`**. Runs alongside `yapb.so` `4.8.1439` (`IBotModule` 3.6) and optional `amxmodx_mm_i386.so`.

**Core rule:** C++ owns per-frame (`1000 Hz`) and per-packet (`32 × 32`) hot loops; statically linked **QuickJS-ng** (ES2023) owns gameplay rules, round state, configs, and addons. QuickJS-ng was chosen over Lua for native `JSON.parse`, `async`/`await`, reference-counted GC (cycle collection deferred to round end/idle), and shared `.d.ts` tooling.

---

## 1. Engine Interfaces & Hookchains

| Target | Acquisition | Version |
| --- | --- | --- |
| ReHLDS (`engine_i486.so`) | `CreateInterface` (`VREHLDS_HLDS_API_VERSION001`) | `3.15` |
| ReGameDLL (`cs.so`) | `CreateInterface` (`VRE_GAMEDLL_API_VERSION001`) | `5.3`+ (`5.30.0.814` runtime; vtable append-only ABI) |

- **ReHLDS (`IRehldsHookchains`):** `SV_AllowPhysent` (O(1) semiclip) and `Mod_LoadBrushModel` (per-map BSP entity strip) in `bridge/plugin_host_state.cpp`; `HandleNetCommand`, `SV_SendServerinfo`, `ClientConnected`, and `SV_DropClient` (NextClient handshake/opcode gate) in `bridge/nextclient.cpp`.
- **Metamod-R (`DLL_FUNCTIONS`, `bridge/plugin_callbacks.cpp`):** `MM_StartFrame` (per-frame JS pump), `pfnServerActivate` POST (BSP parse + `map_start`), `pfnServerDeactivate`, `pfnAddToFullPack` PRE (`g_DllFuncTable`, `/hide` culling before `cs.so`), `pfnClientCommand`, `pfnClientPutInServer`, `pfnClientDisconnect`, `pfnUse`, `pfnTouch`.
- **ReGameDLL (`IReGameHookchains`, 30 hooks in `bridge/regame_lifecycle.cpp` → `InitReGameHooks`):** `CSGameRules_{RestartRound,CheckWinConditions,CanHavePlayerItem,FPlayerCanRespawn}`, `RoundEnd`, `CBasePlayer_{Spawn,TraceAttack,TakeDamage,TakeDamageImpulse,Killed,ResetMaxSpeed,HasRestrictItem,Blind}`, `CBasePlayerWeapon_{DefaultDeploy,DefaultReload,DefaultShotgunReload,SendWeaponAnim}`, `{Clear,Add,Apply}MultiDamage`, `Throw*`/`CGrenade_Explode*`, `ShowVGUIMenu`, `HandleMenu_ChooseTeam`, `PM_Move`, `PM_Jump`. Hook handlers live in `bridge/regame_hooks.cpp`.
- **Runtime `CBaseEntity::Use` vtable patch (`bridge/regame_support.cpp` + `bridge/regame_lifecycle.cpp`):** Metamod's `pfnUse` does not intercept direct C++ `CBaseEntity::Use` calls (`+USE` / `FireTargets`). On `OnBridgeMapStart()`, `InstallEntityUseHooks()` walks interactive/trigger classes (`func_button`, `func_rot_button`, `momentary_rot_button`, `button_target`, `game_text`, `multi_manager`, `trigger_relay`, `trigger_once`, `trigger_multiple`, `trigger_changetarget`), deduplicates by vtable pointer (`g_HookedUseVtables`), resolves the slot via Itanium C++ ABI pointer-to-virtual-member layout `{ ptr, adj }` (`(ptr - 1) / sizeof(void*)` when low bit is set, fallback slot `46` / `0xb8` verified on i386 `cs.so`), snapshots the original page protection from `/proc/self/maps` (`PageProtectionOf` / `SavePageProtections`, fallback `PROT_READ | PROT_EXEC`), spans two pages if `&vt[slot]` straddles a boundary, temporarily `mprotect`s to `PROT_READ | PROT_WRITE`, installs `Hook_CBaseEntity_Use`, and immediately restores the saved protections (`RestorePageProtections`). `UninstallEntityUseHooks()` restores original slots on `ShutdownReGameHooks()`. ABI assumptions: Linux `/proc/self/maps`, POSIX `mprotect`, and i386 Itanium C++ ABI single-vtable pointer at `*pvPrivateData` with `this` as the first stack argument.
- **Clean detach (`plugin.cpp` + `bridge/plugin_exports.cpp`):** `plugin.cpp` holds only the required engine globals and `Plugin_info` (`unloadable = PT_NEVER`, since HLDS `pfnAddServerCommand` cannot unregister). `Meta_Detach` in `bridge/plugin_exports.cpp` still shuts down the QuickJS runtime, YaPB adapter, and BSP cache and unregisters all ReHLDS/ReGameDLL hookchains (including restoring patched `Use` vtables). Unused Metamod function slots remain `nullptr`.

---

## 2. Subsystem Topology & Layout

```mermaid
flowchart TB
    MM["Metamod-R 1.3.0.149 (reze_mm_i386.so)"]
    API["Engine Bridge: IRehldsApi 3.15 + IReGameApi 5.30"]

    subgraph CPP["Native C++ Subsystems (Hot Paths)"]
        BSP["BSP v30 Parser (LUMP_ENTITIES + LUMP_MODELS)"]
        HIDE["/hide Packet Culler (pfnAddToFullPack bitmask)"]
        SEMI["O(1) Semiclip (SV_AllowPhysent)"]
        PHYS["Physics & Knockback (PM_Move / TakeDamage)"]
        BOSS["60 Hz Boss Motor & Swept Laser Engine"]
    end

    subgraph VM["Embedded QuickJS-ng Host (Static libqjs.a, ES2023)"]
        HOST["VmHost (Atomic Hot-Reload + Watchdog)"]
        BUS["Cancellable Event Bus + Frame Timers"]
        BIND["reze.* Bindings (docs/REZE_API.md)"]
        JS["native/scripts/*.js"]
    end

    MM --> API --> CPP
    API --> HOST --> BUS --> JS
    JS <--> BIND <--> CPP
```

```text
native/
├── CMakeLists.txt           # -m32 C++20 build -> build/native/reze_mm_i386.so (+ ez compat)
├── src/
│   ├── engine_api.h         # Frozen internal C++20 contract
│   ├── ez_compat_abi.h      # Same-process C ABI for reze_ez_amxx_i386.so
│   ├── plugin.cpp           # Engine globals + Plugin_info (Meta_* exports in bridge/plugin_exports.cpp)
│   ├── reapi_bridge.cpp     # 6-line g_vecZero stub for ReGameDLL inline headers
│   ├── crypto_sha256.h      # Header-only streaming FIPS 180-4 SHA-256
│   ├── js_host.cpp / js/    # VmHost: hot-reload, watchdog, timers, storage, profiler, events
│   ├── js_bindings.cpp / js_bindings/  # "reze" ES module bindings
│   ├── bsp_parser.cpp / world/         # GoldSrc BSP v30 & swept laser collision helpers
│   ├── boss_motor.cpp / laser_engine.cpp / world_ui.cpp
│   ├── bots/                # Pinned YaPB IBotModule 3.6 adapter
│   └── bridge/              # Metamod-R (plugin_*), ReGameDLL hooks (regame_*), engine primitives (engine_*), NextClient (nextclient*)
└── scripts/                 # main.js, core/, modules/, addons/, custom/, sdk/, tests/, types/
```

External SDKs (`sdk/quickjs-ng/`, ReHLDS, ReGameDLL, Metamod-R) are fetched by `scripts/fetch-sdk.sh`. For the complete `"reze"` JS API surface, see [REZE_API.md](REZE_API.md) and [`native/scripts/types/reze.d.ts`](../native/scripts/types/reze.d.ts).

---

## 3. QuickJS-ng VM Host & Module Flow

- **Exception barrier:** Every C++ → JS call checks `JS_IsException`, logs `[ReZE-JS ERROR]` with stack trace, and returns a safe default — JS errors never crash HLDS.
- **Watchdog:** `JS_SetInterruptHandler` aborts any callback > **25 ms** (`kCallbackWatchdogSec`) or event dispatch > **80 ms** (`kEventDispatchWatchdogSec`), with a 500 ms init/reload budget (`kReloadWatchdogSec = 0.500`).
- **Atomic mid-round hot-reload (`reze_js_reload` / `reze_scripts_reload`):**
  1. Fires `prepare_reload` on the active context.
  2. Boots a candidate `JSContext` with staged entities/output while journaling `reze.state`, `reze.storage`, files, cvars, and movement/semiclip policies.
  3. On any error: rolls back journals, discards candidate entities/output, prints the stack trace, and keeps the live context running.
  4. On success: fires `before_reload`, swaps `activeCtx` atomically (fast JS hot-reload), clears live process-global C++ boss/laser actors so stale callbacks cannot fire (they remain absent until the next trigger or round start), runs `JS_RunGC`, flushes output, and fires `after_reload`.
- **Module lifecycle (`main.js` + `core/lifecycle.js`):** Explicit dependency order and snapshot/restore across `core/*`, `modules/*` (`classes`, `combat`, `director`, `economy`, `profiles`, `shop`, `hud`, `admin`, `mapprofile`, `stagehud`, `zone_editor` — `los` is opt-in and selftest-only), `addons/*`, and auto-discovered `custom/*`.
- **Map profiler (`modules/mapprofile.js`):** `map_start` parses `reze.bsp.getMapData()` (~0.25 ms), caches `MapProfile` in `reze.state` and `reze.storage` (`"maps"`), and fills gaps in `director.js` (hand-written `configs/reze/maps/<map>.json` always wins).
- **Hybrid HUD & World UI (`modules/hud.js`, `modules/stagehud.js`, `reze.worldUi`):** 4-channel HUD (Ch. 1 Status, Ch. 2 Objective Bar, Ch. 3 EntWatch, Ch. 4 Speedometer), priority-preempted DHUD banner, native `Money`/`StatusIcon`/`BarTime2`/`StatusText`, and 3D boss HP bars (`reze_boss_hp.spr`) + damage popups (`reze_dmg_digits.spr`).
- **Software LOS (`modules/los.js`):** `eyeOf()` / `hasLOS()` / `losInfo()` segment sampling via `reze.entities.isHullVacant` (works without VIS lumps).

---

## 4. Native C++ Hot-Path Subsystems

- **BSP v30 Entity-Graph Parser (`bsp_parser.cpp`):** Reads `Lump 0` (`LUMP_ENTITIES`) and `Lump 14` (`LUMP_MODELS`) on `pfnServerActivate` (`< 1 ms`), computes brush centroids, and builds a `targetname → target / multi_manager` DAG to extract defend durations and 3D waypoints.
- **Network-Level `/hide` (`MM_AddToFullPack` PRE):** Checks `uint32_t g_HideMask[33]` (and optional squared distance) and returns `0` (`MRES_SUPERCEDE`), skipping `entity_state_s` serialization for hidden teammates (~15 ns/call).
- **O(1) Semiclip & Movement (`SV_AllowPhysent` / `PM_*`):** 3-instruction team bitmask check (`g_TeamCache[ent] == g_TeamCache[client]`), fast-bhop (`pm->fuser2 = 0.0f`), double-jump, and knockback math at 1000 FPS.
- **60 Hz Boss Motor & Laser Engine (`boss_motor.cpp`, `laser_engine.cpp`):** Process-global C++20 tick actors driving swept hull movement and swept laser hitboxes with zero per-frame JS overhead.

For operations, build/deploy, and AMXX bridge details, see [OPERATIONS.md](OPERATIONS.md), [GITOPS.md](GITOPS.md), and [ESCAPERS_ZONE_COMPAT.md](ESCAPERS_ZONE_COMPAT.md).

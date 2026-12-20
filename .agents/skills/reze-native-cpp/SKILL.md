---
name: reze-native-cpp
description: >-
  ReZE Native C++20, Metamod-R, ReHLDS/ReGameDLL, QuickJS-ng, and crypto invariants.
  Activate when editing native/src/, native/ez_compat/, or native/CMakeLists.txt.
---

# ReZE Native C++ Invariants

Read this skill before modifying anything under `native/`.

## 1. 1000 Hz Main-Thread Law
- **Never** run blocking disk I/O (`::fsync`, directory fsync, large synchronous reads) or expensive CPU loops (PBKDF2, RSA key generation) directly on the HLDS game thread.
- Offload non-forced disk persistence via the coalescing background writer in [storage.cpp](../../../native/src/js/storage.cpp).
- Offload password hashing via the async worker in [pbkdf2_worker.cpp](../../../native/src/js/pbkdf2_worker.cpp) (`reze.server.hashPasswordPbkdf2Async`).
- Reuse `TransparentStringHash` + single-pass `DispatchResolved` in `js/events.cpp` and cached per-context prototypes in `js/dispatch.cpp` to avoid per-event heap churn.

## 2. `PT_NEVER` Exit & QuickJS Lifetime Safety
- `Plugin_info.unloadable` is `PT_NEVER`: HLDS exits without calling `Meta_Detach()`. Any `std::thread` owned by a global struct **must** use RAII teardown (`thread` declared last + `~State() noexcept` stopping and joining cleanly — never log to `engine::LogError` inside a static destructor).
- Tie async promises and cached `JSValue` handles to `(VmContextState*, generation)`. Cancel/free all unresolved handles in `DestroyContextState` **before** `JS_FreeContext(ctx)`.
- Drain live `g_active` jobs before booting a reload candidate; on candidate failure drain only `candidate->ctx` jobs via `JS_GetPendingJobContext`. Commit reload transactions immediately after the irreversible swap.

## 3. Header Isolation, ABI & Reproducibility
- ReHLDS and ReGameDLL headers collide (`hookchains.h`) — keep them isolated per translation unit per `native/CMakeLists.txt`.
- Keep hot-path engine modules (`boss_motor.cpp`, `laser_engine.cpp`, `world_ui.cpp`) free of SDK headers by targeting frozen [engine_api.h](../../../native/src/engine_api.h).
- **Never** use `__DATE__` or `__TIME__` (breaks reproducible builds).
- Documented ABI fragility: `bridge/regame_support.cpp` patches `CBaseEntity::Use` via `/proc/self/maps` + `mprotect` (Itanium ABI slot 46 on i386 `cs.so`). Document any new ABI assumption in [NATIVE_ARCHITECTURE.md](../../../docs/NATIVE_ARCHITECTURE.md).
- Keep crypto changes backed by standalone vectors (`tests/test_crypto_sha256.py`, `tests/test_nextclient.py`).

## 4. Golden Exemplars
- Background worker + `PT_NEVER` RAII: `native/src/js/pbkdf2_worker.cpp`, `native/src/js/storage.cpp`
- Zero-SDK-header math module: `native/src/laser_engine.cpp`
- Signal-safe crash handler (`sigaltstack` + `SA_ONSTACK`): `native/src/bridge/crash_handler.cpp`
- Shared internals: `native/src/js/host_internal.h`, `native/src/world/bsp_parser_internal.h`, `native/src/bridge/{plugin,regame}_internal.h`

## 5. Validation
- `./scripts/deploy.sh --build-native --clean`
- `./scripts/gitops-check.sh`
- `python3 -m unittest discover -s tests -p "test_*.py"`
- All 3 isolated port-`27099` scenarios (+ `reze_native_hot_reload.scenario` when touching `js_host.cpp` / `pbkdf2_worker.cpp` / `storage.cpp`).
- Remind the maintainer that `./start.sh` must be restarted once to load the updated `reze_mm_i386.so`.

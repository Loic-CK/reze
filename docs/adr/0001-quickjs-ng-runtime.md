# ADR 0001: Embed QuickJS-ng (ES2023) for Gameplay Scripting

- **Status:** Accepted
- **Date:** 2026-12-18

## Context

ReZE runs as a 32-bit Intel 80386 (`-m32`) C++20 Metamod-R plugin (`reze_mm_i386.so`) inside GoldSrc / ReHLDS (`1000 Hz` `sys_ticrate`, up to `32` players, strict `GLIBC <= 2.31` compatibility). Gameplay rules, Zombie Escape round directors, RPG progression, configs, and community addons need a safe, hot-reloadable scripting layer that does not sacrifice native C++ hot-path frame times.

Candidates considered:
- **AMX Mod X / Pawn only:** Legacy ecosystem standard, but lacks native JSON, structured objects/modules, `async`/`await`, TypeScript declarations, and safe mid-round atomic hot-reload.
- **V8 / Node.js:** Huge binary and memory footprint, JIT/W^X friction, heavy build times, and weak/dropped maintenance for 32-bit `i386` Linux embeddings.
- **Lua / LuaJIT:** Small and fast, but lacks native `JSON.parse`, ES module ergonomics, `async`/`await`, and `.d.ts` IDE tooling shared with modern modders.

## Decision

Statically link **QuickJS-ng** (pinned in [`scripts/fetch-sdk.sh`](../../scripts/fetch-sdk.sh) as `libqjs` / `quickjs_ng` static library in [`native/CMakeLists.txt`](../../native/CMakeLists.txt)) inside `reze_mm_i386.so`, while keeping per-frame (`1000 Hz`) and per-packet (`32 × 32`) hot loops in C++20 (see [NATIVE_ARCHITECTURE.md](../NATIVE_ARCHITECTURE.md)).

Key runtime properties:
- **32-bit & minimal footprint:** Four C sources (`dtoa.c`, `libregexp.c`, `libunicode.c`, `quickjs.c`) compiled with `-m32` and zero external shared-library dependencies; deterministic reference-counted GC with cycle collection deferred to round end/idle.
- **Sandboxed execution & watchdog:** Every C++ → JS call runs behind a `JS_IsException` barrier so script errors never crash HLDS. `JS_SetInterruptHandler` enforces `25 ms` per callback (`kCallbackWatchdogSec`), `80 ms` per event dispatch (`kEventDispatchWatchdogSec`), and `500 ms` for init/reload (`kReloadWatchdogSec`).
- **Atomic hot-reload:** `reze_js_reload` boots a candidate `JSContext` with journaled state/storage/cvars, rolls back cleanly on any error, and swaps contexts atomically (`< 2 ms`) while clearing C++ boss/laser callback registries.
- **Licensing:** QuickJS-ng is **MIT-licensed**; `scripts/fetch-sdk.sh` explicitly fails if `sdk/quickjs-ng/LICENSE` is missing so release tarballs always carry the license text.

## Consequences

- **Positive:** Modern ES2023 scripting, native `JSON.parse`, shared [`native/scripts/types/reze.d.ts`](../../native/scripts/types/reze.d.ts) types, zero extra runtime `.so` dependencies, fast clean builds, and sub-millisecond gameplay scripting budgets alongside C++ hot paths.
- **Negative / Trade-offs:** No JIT compiler, so tight numerical or per-packet loops must stay in C++ (`bsp_parser.cpp`, `boss_motor.cpp`, `laser_engine.cpp`, `SV_AllowPhysent`, `MM_AddToFullPack`).
- **Operational requirement:** Native C++ changes require restarting `./start.sh`, whereas JS/JSON changes hot-reload via `reze_js_reload` / `reze_reload`.

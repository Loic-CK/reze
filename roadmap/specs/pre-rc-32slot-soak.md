# Spec: Pre-RC 32-Slot Stress Soak & Legacy EZ Bridge Polish (`pre-rc-32slot-soak`)

- **Milestone:** `v3.0.0-beta.4`
- **Horizon:** `present-proof`
- **Area:** `native`
- **Playtest Required:** Yes (staging 32-slot `ze_*` rotation with EZ bridge + live hot-reload check)

---

## 1. Goal & Market Signal

Before freezing `v3.0.0-rc.1`, ReZE must prove sustained native `x86_64` stability under realistic 32-slot Zombie Escape production conditions: multi-map `ze_*` rotation (`ze_jurassicpark4` → `ze_parkour_fabi` → `ze_potc_fabi` → `ze_jurassicpark4`), full parallel AMX Mod X + Escapers-Zone compatibility bridge (`reze_mm_i386.so` + `amxmodx_mm_i386.so` + `reze_ez_amxx_i386.so` + `yapb.so`), repeated live `reze_js_reload` under load, and strict 512 GoldSrc precache headroom.

Catching any edict leaks, AMXX/EZ forward edge cases, reload state drift, or precache bloat now ensures `v3.0.0-rc.1` enters feature freeze cleanly.

## 2. Non-Goals

- Do **not** introduce new gameplay features, new config domains, or speculative abstractions.
- Do **not** touch live port `27015` or bump `VERSION` during the soak.
- Only modify C++/JS/EZ-bridge source if the soak uncovers a concrete bug or edge case, pairing every fix with a regression test.

## 3. Affected Files & Config/Schema Impact

- `tests/reze_pre_rc_soak.scenario` (new isolated port-`27099` scenario):
  - Boots parallel `reze_mm_i386.so` + `amxmodx_mm_i386.so` (`reze_ez_amxx_i386.so`) + `yapb.so` up to 31 bots (32-slot capacity) across `ze_jurassicpark4`, `ze_parkour_fabi`, `ze_potc_fabi`, and back to `ze_jurassicpark4`.
  - Exercises combat/mayhem storm load, live `reze_js_reload` mid-round, `reze_precache_status` 512-slot budget verification, and `REZE_PERF_BEGIN`/`REZE_PERF_END` telemetry checked via `tests/analyze_stress.py --fail-on-budget`.
- `native/ez_compat/` & `native/src/bridge/ez_compat_host.cpp` (only targeted fixes if the soak exposes AMXX/EZ bridge or hot-reload edge cases).
- `tests/test_ez_compat.py` / `tests/ez_compat_host_test.cpp`: regression tests covering any edge case identified during the soak.
- `docs/OPERATIONS.md`: document the pre-RC 32-slot soak command and verified native `x86_64` telemetry + precache headroom baseline.

## 4. Implementation Plan

1. Author `tests/reze_pre_rc_soak.scenario` covering 32-slot YaPB load, multi-map `ze_*` transitions, AMXX + `reze_ez_amxx_i386.so` coexistence, `reze_precache_status` audit, and live `reze_js_reload` profiling.
2. Run `tests/reze_pre_rc_soak.scenario` alongside `reze_stress_32p.scenario`, `reze_native_multimap.scenario`, and `reze_native_hot_reload.scenario` on native `x86_64` Linux, and inspect frame/JS/edict metrics via `tests/analyze_stress.py --fail-on-budget`.
3. Fix any edge cases uncovered in `native/ez_compat/`, `native/src/`, or `native/scripts/`, adding targeted regression tests in `tests/`.
4. Document the verified soak baseline in `docs/OPERATIONS.md` and record notable fixes/changes under `CHANGELOG.md` `## [Unreleased]`.

## 5. Automated Verification (`AGENTS.md §3`)

- `./scripts/deploy.sh --build-native --clean`
- `./scripts/gitops-check.sh`
- `python3 -m unittest discover -s tests -p "test_*.py"`
- `FASTDL=0 ./tests/run_server_test.sh tests/reze_pre_rc_soak.scenario` + `python3 tests/analyze_stress.py --fail-on-budget <log>`
- `FASTDL=0 ./tests/run_server_test.sh tests/reze_stress_32p.scenario`
- `FASTDL=0 ./tests/run_server_test.sh tests/reze_native_multimap.scenario`
- `FASTDL=0 ./tests/run_server_test.sh tests/reze_native_hot_reload.scenario`
- `FASTDL=0 ./tests/run_server_test.sh tests/reze_native_standalone.scenario`
- `FASTDL=0 ./tests/run_server_test.sh tests/reze_native_jurassicpark4.scenario`
- `FASTDL=0 ./tests/run_server_test.sh tests/reze_native_phase_a.scenario`

## 6. Human Playtest Gate

- Join a staging port-`27099` 32-slot `ze_*` rotation running `reze_mm_i386.so` + `amxmodx_mm_i386.so` (`reze_ez_amxx_i386.so`) + `yapb.so`, play through at least one map transition (`ze_jurassicpark4` → `ze_parkour_fabi`), run `reze_js_reload` mid-round without disconnects or broken HUD/extra items, and confirm `reze_precache_status` stays comfortably below 512.

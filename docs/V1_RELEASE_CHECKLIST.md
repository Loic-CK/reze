# ReZE v1.0.0 Release Readiness Checklist

> **Baseline audited:** `0.10.3` · **Target:** `1.0.0` · **Policy:** Zero new features — freeze, harden, document, and verify only.
>
> **Status (v1.0.0):** all items resolved and verified. RC `v0.11.0` + final `v1.0.0` cut after green runs on isolated port `27099`: `reze_native_standalone` 73/73, `reze_native_jurassicpark4` 27/27, `reze_native_phase_a` 24/24, `reze_native_multimap` 22/22, `reze_native_hot_reload` 17/17, 32-bot stress 14/14 (0 `[ReZE-JS ERROR]`, 0 watchdog trips, flat RSS, JS budgets ok), `python3 -m unittest` 48/48, `./scripts/gitops-check.sh` ALL CHECKS PASSED. The live FastDL↔HLDS RPG bridge scenario is explicitly triaged in `tests/run_server_test.sh` (harness has no HTTP-client directive). Local builds use the host glibc; the `<= GLIBC_2.31` guarantee is enforced by the CI `build-native-i386` job on `debian:bullseye-slim` + the `package-smoke` readelf assertion.

Under [ReZE's SemVer policy](../AGENTS.md#2-versioning--naming-policy-semver-xyz), tagging `v1.0.0` freezes the `reze` JS SDK (`native/scripts/types/reze.d.ts`), the JSON config schemas (`configs/reze/*.json`), the standalone release tarball layout, and unattended 32-player server stability. Every item below must be resolved or explicitly triaged before cutting `v1.0.0`.

---

## 1. Release Blockers (P0)

- [x] **Fix `fastdl.py` / `fastdl.sh` path resolution inside extracted release tarballs**
  - **Locations:** `.gitlab-ci.yml:50-61,104-107`, `scripts/fastdl.py:107-135,550-552`, `scripts/fastdl.sh:4-65`
  - **Root cause:** Release notes instruct admins to extract `reze-native-vX.Y.Z.tar.gz` into `hlds/cstrike/` and run `./scripts/fastdl.sh start`. That places `fastdl.py` at `hlds/cstrike/scripts/fastdl.py`, so `resolve_default_cstrike_dir()` computes `root_dir = hlds/cstrike` and probes `hlds/cstrike/hlds/cstrike`, failing immediately with `ERROR: cstrike directory not found`.
  - **Fix:** Teach `resolve_default_cstrike_dir()` to detect when `root_dir` itself is `cstrike/` (e.g., `addons/reze` exists directly under `root_dir`), allow `CSTRIKE_DIR` override in `scripts/fastdl.sh`, fix relative instructions in `configs/plugins-metamod-native.ini:2` and `configs/plugins-metamod-coexistence.ini:2`, keep the extracted tarball layout tidy, and handle `SHA256SUMS.txt` cleanly when only the `.tar.gz` is downloaded (`--ignore-missing` or separate checksums).

- [x] **Lower `reze_mm_i386.so` glibc baseline in CI (`<= GLIBC_2.31`)**
  - **Locations:** `.gitlab-ci.yml:34`, `native/CMakeLists.txt:98-122`
  - **Root cause:** Building on `debian:bookworm-slim` links against glibc 2.36 symbols (`arc4random@GLIBC_2.36`, `dlopen@GLIBC_2.34`, `_dl_find_object@GLIBC_2.35`, `hypot@GLIBC_2.35`), preventing `reze_mm_i386.so` from loading on Ubuntu 20.04/22.04, Debian 11, Rocky/AlmaLinux 8–9, and older Docker/Pterodactyl HLDS images.
  - **Fix:** Switch `build-native-i386` image to `debian:bullseye-slim` (or `ubuntu:20.04`) and add a CI verification step asserting `readelf -V build/native/reze_mm_i386.so` contains no `GLIBC_*` symbol version newer than `2.31`.

- [x] **Exclude `native/scripts/tests/*` from production bundles and runtime boot**
  - **Locations:** `.gitlab-ci.yml:52`, `native/scripts/main.js:40-42,575,604-605`, `native/scripts/tests/{native_selftest.js,standalone_selftest.js,stress_driver.js}`, `native/src/js_host.cpp:2297`
  - **Root cause:** `.gitlab-ci.yml` copies all of `native/scripts/` (including 4,914 LOC of test/stress scripts and `.d.ts` files) into the release tarball, while `main.js` statically imports and registers destructive test/stress commands (`reze_standalone_selftest`, `reze_stress_storm`) unconditionally on every production server.
  - **Fix:** Exclude `tests/` and `types/` from the production tarball stage, and gate test/stress loading in `main.js` behind an explicit opt-in cvar (e.g., `reze_enable_selftests "1"`) using dynamic `import()`.

- [x] **Freeze clean config schemas and protect local configs during `deploy.sh --clean`**
  - **Locations:** `configs/reze/core.json:5-6,32-35,75,185`, `configs/reze/classes.json:3`, `native/scripts/core/engine.js:289-292`, `native/scripts/modules/hud.js:127`, `native/scripts/core/config.js:15-18`, `scripts/deploy.sh:130-153,200-204`, `native/scripts/modules/admin.js:129-130`
  - **Root cause:**
    - `core.json` has shadowed duplicate keys (`core.countdown_seconds` / `core.freeze_until_seconds` vs `round.countdown_seconds` / `round.freeze_until_seconds`), where `engine.js` and `hud.js` prefer `round.*`, silently ignoring edits to `core.*`.
    - Legacy AMXX leftovers remain (`economy.vault_name`, `classes.default_human` despite `"humans": []`, dual config dir loading in `core/config.js`).
    - `scripts/deploy.sh --clean` runs `rsync --delete` on `addons/reze/configs/`, wiping untracked `addons/reze/configs/users.ini` and server-specific map overrides.
  - **Fix:** Consolidate duplicate keys to one canonical path before `1.0.0` freeze, prune or clearly mark legacy keys, and exclude `users.ini` (and local overrides) from `--clean` deletion in `scripts/deploy.sh`.

- [x] **Add missing v1.0.0 repository and release artifacts**
  - **Locations:** repo root, `.gitlab-ci.yml:50-61,97-118`, `configs/`, `scripts/fetch-sdk.sh:149`
  - **Fix:**
    - Add a root `LICENSE` file and bundle both `LICENSE` and QuickJS-ng's MIT `LICENSE` (`sdk/quickjs-ng/LICENSE`) in the release tarball (verify license compatibility for ReHLDS/ReGameDLL/Metamod-R headers).
    - Add `CHANGELOG.md` and wire versioned release notes instead of generic boilerplate in `.gitlab-ci.yml`.
    - Add `configs/users.ini.example` and `configs/server.cfg.example`, bundle them in the release tarball, and document zero-AMXX admin setup (`addons/reze/configs/users.ini`).

---

## 2. Stability, Security & Correctness Hardening (P1)

### C++ Native Runtime (`native/src/`, `native/CMakeLists.txt`)

- [x] **Fix `vm::Reload()` hook ordering and reconcile C++ transient actors on hot-reload**
  - **Location:** `native/src/js_host.cpp:1517-1586`
  - **Fix:** Dispatch `before_reload` or coordinate state cleanly before candidate initialization, and clear or deterministically re-sync active 60 Hz `boss_motor` / `laser_engine` instances on `reze_js_reload` so orphaned C++ callbacks cannot fire into a fresh JS context that no longer tracks them.
- [x] **Restore `PROT_READ` after vtable patching**
  - **Location:** `native/src/reapi_bridge.cpp:1229,1294`
  - **Fix:** Restore `PROT_READ` immediately after patching/restoring the `CBaseEntity::Use` vtable slot instead of leaving ReGameDLL vtable pages permanently `PROT_READ | PROT_WRITE`.
- [x] **Enable binary hardening flags and strip release `.so`**
  - **Location:** `native/CMakeLists.txt:98-115`, `.gitlab-ci.yml:48-61`
  - **Fix:** Add `-fstack-protector-strong`, `-D_FORTIFY_SOURCE=2` (for Release builds), and `-Wl,-z,relro,-Wl,-z,now` (full RELRO); strip `reze_mm_i386.so` for release tarballs (optionally archiving split debug info in CI).
- [x] **Audit and prune dead/undocumented ABI before `reze.d.ts` freeze**
  - **Locations:** `native/src/reapi_bridge.cpp:3351`, `native/src/js_bindings.cpp`, `native/scripts/types/reze.d.ts`
  - **Fix:** Remove or gate dead code such as the unused UDP telemetry socket (`g_TelAddr`) and verify 100% signature/export parity between `js_bindings.cpp` and `reze.d.ts`.

### FastDL Sidecar & `/rpg` Web UI (`scripts/fastdl.*`, `scripts/web/`, `native/scripts/addons/rpg.js`)

- [x] **Bound FastDL concurrency and add HTTP rate limiting + security headers**
  - **Locations:** `scripts/fastdl.py:178-188,264-303,314-348`
  - **Fix:**
    - Replace unbounded `ThreadingMixIn` thread spawning with a bounded worker pool/connection cap.
    - Add per-IP / per-session rate limiting on `/api/rpg/action` so one client cannot exhaust all 16 `action_semaphore` slots.
    - Add `Referrer-Policy: no-referrer` (prevents leaking `?t=<token>`), `X-Content-Type-Options: nosniff`, and enforce `Content-Type: application/json` + same-origin check on `POST /api/rpg/action`.
- [x] **Correct misleading `/rpg` auth notice and fix NAT/CDN `web_base_url` routing**
  - **Locations:** `scripts/web/rpg_tree.html:120`, `scripts/fastdl.py:197-223`, `native/scripts/addons/rpg.js:1283-1298`, `configs/reze/rpg.json:11-14`
  - **Fix:** Fix the inaccurate copy claiming passwords never reach the `/rpg` page; document HTTPS reverse-proxy setup and `rpg.json` `web.base_url` for NAT/WAN deployments; prevent external static `sv_downloadurl` CDNs from hijacking `/rpg` URLs to a 404.
- [x] **Eliminate predictable `/tmp` PID/log paths and unbounded log growth**
  - **Locations:** `scripts/fastdl.sh:9-11,38,67-76`, `scripts/fastdl.py:502-530`
  - **Fix:** Move default PID/hash/log paths out of shared `/tmp/reze-fastdl.*` into a per-instance runtime/data directory with `0600`/`0700` permissions, add log rotation (`RotatingFileHandler`), verify `curl` availability, and add a short `/healthz` retry loop in `fastdl.sh`.
- [x] **Fix `/rpg` Web UI & CEF1 bugs**
  - **Locations:** `scripts/web/rpg_tree.js:193-204,1293,1335-1359,1708-1730,1799-1801`, `scripts/web/rpg_tree.css:76,84,91,447,468,475`
  - **Fix:**
    - Fix off-by-one hop display (`rpg_tree.js:1293`: `path.length - 1` instead of `path.length`).
    - Add `position: relative` fallback before `position: sticky` on `.topbar` so `.rivet` corners stay anchored in CEF1; add `-webkit-transform` on `.toast` and `.pw-toggle`; add a `px` fallback for `.canvas-stage { height: 62vh; }`.
    - Fix dead selector `table.lb tbody tr:hover td` (JS appends `<tr>` directly to `<table>`).
    - Guard inspector Allocate/Refund/Respec buttons on `UI[key].busy`, clear respec `armT` across re-renders, and add an `xhr.timeout` in `api()` so `busy` cannot get stuck.
    - Polish minor double-spacing (`gap` + margins), duplicate `showTab()` click on `.tab-badge`, and unconditional `window` `mouseup` SVG mutations.

### Launcher & Update Scripts (`start.sh`, `update.sh`)

- [x] **Harden `start.sh` and `update.sh` for unattended production use**
  - **Locations:** `start.sh:7,14-16,25,27`, `update.sh:10-15`
  - **Fix:**
    - Do not default `start.sh` to custom map `ze_jurassicpark4` without checking if the `.bsp` exists (fall back to a stock map if absent).
    - Make `-debug` opt-in via env var (avoid unrotated `debug.log` / gdb overhead in prod), do not abort HLDS launch if `fastdl.sh start` fails under `set -euo pipefail`, and document a `systemd` supervision unit when using `-norestart`.
    - Guard `update.sh` (`steamcmd` presence check + prominent warning/confirmation that `validate` overwrites ReHLDS, ReGameDLL, and `liblist.gam`).

---

## 3. Documentation Scrub (P1/P2)

- [x] **Rewrite `docs/MODDING_GUIDE.md`** — Remove obsolete AMXX 1.10 / Pawn `#include <reze>` recipes and deleted paths (`legacy/amxx/`, `./scripts/build.sh`, `reze_config.amxx`); rewrite around JSON configs and QuickJS ES2023 addons (`reze.d.ts`).
- [x] **Retire `docs/ARCHITECTURE.md`** — Remove the obsolete 100%-AMXX architecture doc or replace it with a short redirect to `docs/NATIVE_ARCHITECTURE.md`.
- [x] **Clean up `docs/NATIVE_ARCHITECTURE.md`** — Remove unimplemented claims (`SV_CreatePacketEntities` virtual ghost injection, FastDL UDP telemetry & `/radar` SSE, `reze_hide_debug`, `native.own_semiclip`), include `boss_motor.cpp` and `laser_engine.cpp`, update test/command names (`reze_js_reload`), and replace Phase A/B/C future framing.
- [x] **Prune or unlink `docs/MISTRAL_HANDOFF.md`** — Remove leaked local path (`/home/loicck/Dev/CS-Server`) and stale already-shipped Materia roadmap, or unlink it from `README.md`.
- [x] **Align `README.md`, `docs/OPERATIONS.md`, and `docs/GITOPS.md`** — Fix `"Human/zombie classes"` (zombie classes only), `"5 ms watchdog"` (actual is 25 ms per callback / 80 ms per event), list all shipped player/RCON commands (`/rtv`, `/nominate`, `/spec`, `/join`, `/help`, etc.), add Quick Install steps for `users.ini` / FastDL / `server.cfg`, and resolve the `docs/OPERATIONS.md:272-275` SemVer rule contradiction with `AGENTS.md` and `docs/GITOPS.md`.

---

## 4. Verification, CI & QA Gate (P1)

- [x] **Fix broken tuple assertions in `tests/test_config_and_sdk_contract.py`**
  - **Locations:** `tests/test_config_and_sdk_contract.py:371-372,408-409`
  - **Fix:** Separate `self.assertIsInstance(val, int)` from `self.assertNotIsInstance(val, bool)` and `self.assertGreaterEqual(val, 0)` (currently evaluated as a 2-tuple that silently ignores the boolean/range checks).
- [x] **Tighten CI checks in `.gitlab-ci.yml`**
  - Install `shellcheck` in `gitops-hygiene` so `scripts/gitops-check.sh` runs static shell lint in CI.
  - Add a cross-file JS ES-module import/export graph validator (beyond single-file `node --check`).
  - Trigger packaging/smoke checks on `VERSION`, `native/scripts/**`, `configs/**`, and `scripts/{fastdl.*,web/*}` changes (not only C++ changes).
  - Add a **CI tarball fresh-install smoke test**: extract `reze-native-*.tar.gz` into a temp `hlds/cstrike/`, verify checksums, start `fastdl.py` from the extracted dir and hit `/healthz` + `/rpg`, verify `native/scripts/tests/` is absent, and assert `reze_mm_i386.so` max glibc `<= 2.31`.
- [x] **Close HLDS integration & soak test gaps (isolated port `27099`)**
  - Add a **multi-mapchange scenario** (3+ consecutive `changelevel` / `reze_map` transitions verifying `ServerDeactivate` -> `ServerActivate`, BSP re-parse, zero dangling timers/entities/vtable issues).
  - Add a **hot-reload robustness test** covering intentional syntax-error rollback, 10x repeated `reze_js_reload`, and mid-round reload with active bosses/lasers.
  - Add a **live FastDL <-> HLDS RPG bridge test** exercising real `web_base_url.txt` + `req_*.json` / `res_*.json` + `/rpg` against a running HLDS server.
  - Raise `REQUIRE_NATIVE_PASS_COUNT` in `tests/reze_native_standalone.scenario:67` and `tests/reze_native_jurassicpark4.scenario:85` to match actual test counts.
  - Run `tests/run_stress_test.sh` (30-bot benchmark) plus an extended multi-round/multi-map soak test with zero `[ReZE-JS ERROR]`, zero watchdog trips, and flat memory/edict counts.
- [x] **Minor repo hygiene:** Add `native/cmake-build-*/` and `/native/build/` to `.gitignore`.

---

## 5. Rollout Sequence to `v1.0.0`

1. **Phase 1 — Freeze & Packaging:** Fix tarball `fastdl.py` resolution, CI glibc baseline (`<= 2.31`), `.so` hardening/stripping, exclude `tests/` from prod, add `LICENSE` / `CHANGELOG.md` / `users.ini.example` / `server.cfg.example`, protect `users.ini` in `deploy.sh --clean`.
2. **Phase 2 — Contract & Hardening:** Consolidate shadowed/legacy config keys, fix `reze_js_reload` ordering & C++ cleanup, restore `PROT_READ` on vtables, harden `fastdl.py`/`fastdl.sh` & fix `rpg_tree.{js,css}` bugs, harden `start.sh`/`update.sh`.
3. **Phase 3 — Docs & CI QA:** Rewrite/retire stale AMXX docs, align `README.md` / `OPERATIONS.md` / `NATIVE_ARCHITECTURE.md`, fix `test_config_and_sdk_contract.py`, enable `shellcheck` + JS import validation + CI tarball smoke test.
4. **Phase 4 — RC & Soak (`v0.11.0` -> `v1.0.0`):** Cut a release-candidate tag (`v0.11.0`), run all isolated port-`27099` scenarios + multi-mapchange + hot-reload rollback + live FastDL bridge + 30-bot stress + extended soak + real playtest. Once green, bump `VERSION` to `1.0.0` and tag `v1.0.0`.

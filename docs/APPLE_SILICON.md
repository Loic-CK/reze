# Apple Silicon (macOS arm64) Development Workflow

Docker Desktop on Apple Silicon cannot run 32-bit HLDS/Steam binaries. Use `scripts/mac-dev.sh` for functional development, and native Linux `x86_64` for release and performance validation.

---

## 1. Compatibility Summary

| Path | Status | Reason |
| --- | --- | --- |
| `./scripts/mac-dev.sh` (Lima `x86_64` + Hybrid Hypervisor) | **Supported (functional dev)** | Full `x86_64` guest kernel with `ia32` support; ARM64 cross-compiles C++ cleanly. |
| Docker Desktop (Apple VZ + Rosetta or Docker VMM) | **Unsupported at runtime** | Rosetta translates `ELF64` (`x86_64`) only; `ELF32` (`i386`) falls back to `qemu-i386` and crashes in `steamclient.so`. |
| Plain QEMU TCG (Colima/Lima/UTM) | **Too slow** | Emulation latency trips 25/80/500 ms watchdogs. |
| Native Linux `x86_64` (host, Docker, or GitHub Actions) | **Authoritative** | Required for timing budgets, performance checks, and releases. |

### Why Docker Desktop fails

Even with Rosetta enabled, `binfmt_misc` routes `i386` binaries (`hlds_linux`, `engine_i486.so`, `steamclient.so`) to `/usr/bin/qemu-i386`, which segfaults in `SteamGameServer_Init()` (`SteamAPI_IsSteamRunning() failed`). Upstream reports: [ReHLDS #1166](https://github.com/rehlds/ReHLDS/issues/1166), [ReHLDS #1130](https://github.com/rehlds/ReHLDS/issues/1130), [docker/roadmap#688](https://github.com/docker/roadmap/issues/688). `scripts/docker.py` (`docker_platform()`) rejects non-`x86_64` hosts for `server`.

---

## 2. Local Workflow (`scripts/mac-dev.sh`)

```bash
./scripts/mac-dev.sh setup            # one-time: install Hybrid Hypervisor (~/.cache/reze/hybrid) + VM + HLDS
./scripts/mac-dev.sh test             # ARM64 cross-compile + deploy + all HLDS scenarios
./scripts/mac-dev.sh test tests/reze_native_phase_a.scenario
./scripts/mac-dev.sh server           # start persistent dev server on port 27123
./scripts/mac-dev.sh logs --follow
./scripts/mac-dev.sh shutdown
```

- **Split build/runtime:** `reze-cross:bullseye` compiles `reze_mm_i386.so` using `i686-linux-gnu` on ARM64; only the `.so` and a Git source-tree fingerprint transfer into the `reze-x86-hybrid` VM volume (no host mounts; global Docker context is never changed).
- **Staging:** Stage new files or set `REZE_MAC_INCLUDE_UNTRACKED=1` before running `test`. Set `REZE_BUILD_JOBS` to tune cross-build parallelism.
- **Emulated watchdog scaling:** `mac-dev.sh` sets `REZE_JS_WATCHDOG_SCALE=16` locally and pins HLDS to one guest vCPU. Correctness assertions, JS errors, and watchdog trips still fail the run; timing budgets are non-authoritative.
- **Release gate:** Hybrid Hypervisor is experimental and source-built. Always run `./scripts/docker.sh --include-untracked verify` on native Linux `x86_64` ([OPERATIONS.md](OPERATIONS.md#linux-development-container)) before certifying a release.

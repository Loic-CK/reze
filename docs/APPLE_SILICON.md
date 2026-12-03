# Running the ReZE Docker Stack on Apple Silicon (macOS arm64)

This document separates two requirements: **functional local development** and
**authoritative release validation**. Docker Desktop remains unable to run the i386
Steam/HLDS runtime because i386 ELF binaries go to qemu-user while Rosetta handles
only x86_64. A full x86_64 system VM avoids that boundary.

ReZE now provides a verified experimental functional workflow on Apple M-series:
`scripts/mac-dev.sh` cross-compiles the i386 plugin on ARM64 Docker, then deploys it
to an accelerated x86_64 Lima VM. The VM ran Steam/HLDS/ReGameDLL and all Phase A
native assertions. Strict performance/release gates still require native Linux
x86_64 because translated timing is not authoritative.

Scope: facts verified on Docker Desktop 4.101.0 (released 2026-11-30, Engine 29.10.1,
Apple VZ backend) on an Apple M4 / macOS 27.2.1, against ReHLDS `master` (commit
`8305936`, latest release 3.15.0.896). Items that were **not** verified are labelled
`UNVERIFIED`.

Related repo docs: [OPERATIONS.md](OPERATIONS.md) (Linux dev container and production
image), [../README.md](../README.md) (x86_64 container sections), [GITOPS.md](GITOPS.md).

---

## 1. Verdict

| Question | Answer |
|---|---|
| Functional local path for i386 ReHLDS/ReGameDLL? | **Lima x86_64 with Hybrid Hypervisor**, managed by `scripts/mac-dev.sh` (experimental). |
| Does Rosetta (Docker Desktop's "Use Rosetta" toggle) help? | **No.** Rosetta for Linux only translates x86_64 (ELF64). i386 (ELF32) is handed to QEMU user-mode. |
| Does Docker VMM help? | **No.** It does not support Rosetta at all (amd64 slower still). |
| Upstream workaround for the SIGSEGV? | **None.** Same crash is open upstream (ReHLDS #1166) with no maintainer response. |
| Authoritative release/performance path? | Native Linux x86_64 Docker daemon, remote runner, or CI. |
| Plain Colima/Lima QEMU TCG? | Compatible in principle, but measured too slow for ReZE's 25/80/500 ms watchdogs. |
| Lima Hybrid Hypervisor? | Verified for functional development; source-built and experimental. |

---

## 2. Why it fails (local evidence)

`./scripts/docker.sh build|deploy|doctor` succeed on Apple Silicon because the doctor
probe only compiles and runs a trivial i386 ELF. The failure happens later, when HLDS
loads Steam's 32-bit `steamclient.so`.

Verified on this machine with Rosetta active (a 64-bit and a 32-bit process in the same
`--platform linux/amd64` container; the VM's `binfmt_misc` and process list were read
through a privileged `--pid=host` + `nsenter` probe, read-only):

```text
# /proc/cpuinfo inside a linux/amd64 container
model name : VirtualApple @ 2.50GHz          -> x86_64 code is running under Rosetta

# binfmt_misc handlers inside the Docker Desktop VM
rosetta / rosetta-wrapper : magic 7f454c46 02 01 01 ... 02 00 3e 00   (ELFCLASS64, EM_X86_64)
                            interpreter /run/rosetta/rosetta
i386                      : magic 7f454c46 01 01 01 ... 02 00 03 00   (ELFCLASS32, EM_386)
                            interpreter /usr/bin/qemu-i386

# VM-side `ps` while a 64-bit and a 32-bit sleeper ran in one container
/run/rosetta/rosetta ./p64        <- x86_64: Rosetta
/usr/bin/qemu-i386   ./p32        <- i386:   QEMU user-mode
```

So even with Rosetta on, `hlds_linux`, `engine_i486.so`, `libsteam_api.so` and
`steamclient.so` all execute under `qemu-i386`. Observed crash log of the repo's server
image on this Mac (container in a restart loop): SteamCMD AppID 90 install OK -> HLDS
starts under `/usr/bin/qemu-i386 ./hlds_linux ... -port 27099` -> Metamod-R 1.3.0.149 and
ReGameDLL 5.30.0.814-dev load -> `[S_API FAIL] SteamAPI_Init() failed;
SteamAPI_IsSteamRunning() failed.` -> `qemu: uncaught target signal 11 (Segmentation
fault) - core dumped`.

Note: the failure is at/just after Steam initialisation, not literally in the HLDS
filesystem module. Both the README wording ("32-bit filesystem interface") and the
Steam-init crash are consistent with the same root cause (see Box86 report, section 4).

Repo facts that already encode this limitation:
`scripts/docker.py` `docker_platform()` rejects a non-x86_64 `docker info` Architecture
for the `server` command only; `tests/test_docker.py` asserts that rejection; Docker
Desktop reports `Architecture: aarch64`, so `server` is refused but `doctor`/`build`/
`verify`/`test` are not guarded and fail late at runtime.

---

## 3. Docker Desktop / Rosetta / VMM (primary sources)

* **Rosetta toggle**: Settings -> General -> *Use Rosetta for x86_64/amd64 emulation on
  Apple Silicon*. Only available with the **Apple Virtualization framework** VMM. Default:
  disabled in the settings table. Docker states that the **Docker VMM** (GA in 4.101.0;
  Settings -> General -> Virtual Machine Manager, installer flag `--backend=docker-vmm`)
  "does not currently support Rosetta", so amd64 emulation there is slow.
  - <https://docs.docker.com/desktop/settings-and-maintenance/settings/>
  - <https://docs.docker.com/desktop/features/vmm/>
  - <https://docs.docker.com/desktop/setup/install/mac-install/> (Rosetta 2 recommended,
    no longer strictly required; Apple Virtualization framework is the default)
  - <https://docs.docker.com/desktop/release-notes/>
* **Rosetta is x86_64-only.** Apple's docs register Rosetta with the x86_64 ELF64 magic
  only and describe it as running Intel *Linux apps inside an arm64 Linux VM*; the
  Virtualization framework does not install Intel Linux distros on Apple Silicon.
  - <https://developer.apple.com/documentation/virtualization/running-intel-binaries-in-linux-vms-with-rosetta>
* **Docker will not add i386 under Rosetta.** `docker/roadmap#688` (closed 2025-05-09):
  "we won't be implementing" it; most workloads are 64-bit, the effort is substantial,
  recommends migrating i386 workloads to 64-bit; true i386 support in Rosetta would need
  work from Apple.
  - <https://github.com/docker/roadmap/issues/688>
* Settings file (for reference only): `~/Library/Group Containers/group.com.docker/settings-store.json`.
  The exact JSON key for the Rosetta toggle was not verified (absent on this machine
  although Rosetta was active); use the UI.

Conclusion: no Docker Desktop backend or toggle yields a non-QEMU i386 path.

---

## 4. Upstream ReHLDS / Valve

All below were read from GitHub directly.

* **rehlds/ReHLDS#1166** (open, 2026-04-07, no comments): "SegFault when running HLDS
  server in Docker in QEMU mode" (arm64 Synology NAS, Debian 12 image, ReHLDS 3.14.0.857,
  Metamod-R 1.3.0.149, ReGameDLL 5.28). Segfault right after `SteamAPI_IsSteamRunning()
  failed`; backtrace ends in `steamclient.so` <- `libsteam_api.so SteamGameServer_Init` <-
  `CSteam3Server::Activate()` <- `SV_ActivateServer_internal` <- `Host_Map`. Same failure
  mode as ReZE. No workaround or maintainer reply.
  <https://github.com/rehlds/ReHLDS/issues/1166>
* **rehlds/ReHLDS#1130** (open): Raspberry Pi 5 + Box86 (a custom emulator) -> `Can not
  retrive filesystem interface version 'VFileSystem009'.` This is the "32-bit filesystem
  interface" wording used in the ReZE docs; it also reproduces without Docker.
  <https://github.com/rehlds/ReHLDS/issues/1130>
* **rehlds/ReHLDS#1153** (open, "Native ARM64 Linux Builds?") unanswered;
  **#1095** (closed, "arm64 support"): a commenter notes that mod binaries and Valve
  blobs are x86-only, so non-x86 builds would have nothing to run.
  <https://github.com/rehlds/ReHLDS/issues/1153>, <https://github.com/rehlds/ReHLDS/issues/1095>
* **No "skip Steam" switch exists.** `rehlds/engine/sv_steam3.cpp` (`Activate()`, lines
  244-311) calls `SteamGameServer_Init` unconditionally (line 300) and aborts with
  `Sys_Error("Unable to initialize Steam.")` on failure (line 301). `sv_lan` and
  `-insecure` only change the auth mode (lines 275-284); `-nomaster` only affects the
  master-server step (line 310). So the Steam client library cannot be bypassed.
  <https://github.com/rehlds/ReHLDS/blob/8305936010ccd038af7665a17527df5c53965f58/rehlds/engine/sv_steam3.cpp>
* ReHLDS README states only CPU requirements (SSE, SSE2, SSE3) and that it replaces the
  engine of Valve's HLDS from SteamCMD (app 90). It has no arm64/Apple statement.
  <https://github.com/rehlds/ReHLDS/blob/master/README.md>
* Valve SteamCMD wiki (<https://developer.valvesoftware.com/wiki/SteamCMD>) sits behind a
  bot challenge (Anubis) and could not be fetched. `UNVERIFIED`: any official Valve
  statement on arm64 SteamCMD/`steamclient.so`. Nothing was found elsewhere either; the
  32-bit `steamclient.so` is a closed binary, so a fix would have to come from Valve.

---

## 5. Alternative virtualization (x86_64 VM instead of qemu-user)

In a **full x86_64 system VM** the guest has a real x86_64 kernel with native ia32
support, so `qemu-i386` user-mode is never involved. On Apple Silicon that VM is itself
CPU-emulated (QEMU TCG); the hypervisor/VZ fast path only exists for same-architecture
guests.

* **Colima** (QEMU backend; `--arch` is fixed at creation; `--vm-type vz --vz-rosetta`
  is Rosetta again = x86_64 only):
  <https://github.com/abiosoft/colima>

  ```bash
  # Separate profile; --activate=false keeps your current Docker context untouched
  colima start --profile reze-x86 --arch x86_64 --vm-type qemu \
      --cpu 4 --memory 8 --disk 60 --activate=false
  docker --context colima-reze-x86 info --format '{{.Architecture}}'   # expect x86_64

  # Then use the repo's normal flow, selecting the context via the env var
  DOCKER_CONTEXT=colima-reze-x86 ./scripts/docker.sh doctor
  DOCKER_CONTEXT=colima-reze-x86 ./scripts/docker.sh verify

  colima stop --profile reze-x86 && colima delete --profile reze-x86   # cleanup
  ```

  Because `docker info` reports `x86_64`, the existing `docker_platform()` check accepts
  it with no code change. Not truly native: expect "extremely slow" runs (Lima's wording).
* **Lima** multi-arch: `--vm-type=qemu --arch=x86_64` is "System emulation ... Slow, but
  compatible"; its user-mode/Rosetta modes are "less compatible". There is also an
  experimental **Hybrid Hypervisor** (patched QEMU, macOS 15+).
  <https://lima-vm.io/docs/config/multi-arch/>, <https://github.com/lima-vm/lima-hybrid-hypervisor>
* **UTM** x86_64 guests on Apple Silicon use QEMU emulation; UTM warns that x86 (strong
  memory model) on ARM (weak) multicore is not guaranteed correct ("Force multicore",
  default 1 core). <https://docs.getutm.app/settings-qemu/system/>
* **Podman machine**: `podman machine init` offers no architecture option and "only
  images provided by podman will be supported", i.e. arm64 guests on Apple Silicon.
  Podman issue podman-container-tools/podman#28181 reports Rosetta binfmt silently
  falling back to QEMU user-mode. `UNVERIFIED` beyond that.
  <https://docs.podman.io/en/latest/markdown/podman-machine-init.1.html>

### Verified accelerated local workflow

`scripts/mac-dev.sh` installs a pinned build of
[lima-hybrid-hypervisor](https://github.com/lima-vm/lima-hybrid-hypervisor) under
`~/.cache/reze/hybrid`. It creates an x86_64 `reze-x86-hybrid` Lima profile without
host mounts and uses only scoped Docker contexts.

```bash
./scripts/mac-dev.sh setup
./scripts/mac-dev.sh test
./scripts/mac-dev.sh server
./scripts/mac-dev.sh logs --follow
./scripts/mac-dev.sh shutdown
```

The C++ plugin is compiled in an ARM64 Docker container with Debian's
`i686-linux-gnu` cross toolchain. The wrapper streams only
`reze_mm_i386.so` plus a Git source-tree fingerprint into the x86 VM's separate
Docker volume. A prebuilt test refuses to run if that fingerprint differs from the
current source snapshot.

On the Apple M4 test host, a full cross-build took about 22 seconds and a warm
no-op `phase_a` loop took about 23-29 seconds. HLDS booted, Steam connected, all
nine required native assertions passed, and a persistent TCP+UDP server was
published on port `27123`. The wrapper sets a local-only 16x watchdog scale and pins HLDS to one guest vCPU
because translated callbacks occasionally exceed the production 25 ms deadline.
Bot planning adapts to the measured callback cost: scaled runtimes start with one
bot per 10 Hz planner pass and only increase the batch while callback time stays
low. Async self-tests use a longer result window, but still require the same event,
state transition, or collision. Default performance-threshold warnings do not
override explicit scenario/CLI thresholds.

Hybrid Hypervisor is experimental, source-built, and not upstream QEMU. Keep the
profile isolated, pin the commit through `scripts/mac-dev.sh`, and do not use this
guest to certify timing, performance, or release readiness.

Other emulators (Box86/Box64/FEX, exagear) are custom emulators; upstream reports show
them failing on ReHLDS (#1130), and they are out of scope.

---

## 6. Recommendation

1. **Use `scripts/mac-dev.sh` for daily functional development on Apple Silicon.**
2. **Use Docker Desktop's ARM cross-compiler path for C++ builds.** It avoids Rosetta.
3. **Keep the development watchdog scale local.** Production and native x86_64
   validation retain the 25 ms / 80 ms / 500 ms limits and strict timing budgets.
4. **Keep native Linux x86_64 as the release/performance authority.**

## 7. Sources

* <https://docs.docker.com/desktop/settings-and-maintenance/settings/>
* <https://docs.docker.com/desktop/features/vmm/>
* <https://docs.docker.com/desktop/setup/install/mac-install/>
* <https://docs.docker.com/desktop/release-notes/>
* <https://github.com/docker/roadmap/issues/688>
* <https://developer.apple.com/documentation/virtualization/running-intel-binaries-in-linux-vms-with-rosetta>
* <https://github.com/abiosoft/colima>
* <https://lima-vm.io/docs/config/multi-arch/> and <https://github.com/lima-vm/lima-hybrid-hypervisor>
* <https://docs.getutm.app/settings-qemu/system/>
* <https://docs.podman.io/en/latest/markdown/podman-machine-init.1.html>
* <https://github.com/rehlds/ReHLDS/issues/1166>, `/1153`, `/1130`, `/1095`
* <https://github.com/rehlds/ReHLDS/blob/8305936010ccd038af7665a17527df5c53965f58/rehlds/engine/sv_steam3.cpp>
* Local: `scripts/docker.py` (`docker_platform`), `scripts/docker/entrypoint.sh` (i386
  probe), `scripts/docker/Dockerfile` (bundled `qemu-i386`), `tests/test_docker.py`,
  `docs/OPERATIONS.md`, `README.md`.

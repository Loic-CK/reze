# Running the ReZE Docker Stack on Apple Silicon (macOS arm64)

Research note, not an operations contract. It answers one question: **is there an
existing, supported way to run the ReZE container verification / server stack on an
Apple Silicon Mac?** Short answer: **no. Native x86_64 remains required.** There is no
Docker Desktop setting, Apple virtualization mode, or upstream ReHLDS/SteamCMD
workaround that makes the 32-bit (i386) Steam/ReHLDS runtime work on an arm64 host.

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
| Supported Apple-Silicon path for i386 ReHLDS/ReGameDLL? | None documented by Docker, Apple, ReHLDS or Valve. |
| Does Rosetta (Docker Desktop's "Use Rosetta" toggle) help? | **No.** Rosetta for Linux only translates x86_64 (ELF64). i386 (ELF32) is handed to QEMU user-mode. |
| Does Docker VMM help? | **No.** It does not support Rosetta at all (amd64 slower still). |
| Upstream workaround for the SIGSEGV? | **None.** Same crash is open upstream (ReHLDS #1166) with no maintainer response. |
| Safe automated macOS path? | **No.** Use a native x86_64 Docker daemon (Linux/Intel/AMD host, remote x86_64 Docker context, or CI runner). |
| Optional experiment? | Full x86_64 **system** VM (Colima/Lima/UTM, QEMU TCG) exposed as an x86_64 Docker context. `UNVERIFIED` for Steam/HLDS, very slow, not recommended for CI. |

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

`UNVERIFIED` (deliberately not installed here, since it changes the user's Docker
contexts): whether SteamCMD + `steamclient.so` + HLDS (`+sys_ticrate 1000`) actually run
correctly and fast enough inside a TCG x86_64 VM. Treat it as an experiment, not a
supported path.

Other emulators (Box86/Box64/FEX, exagear) are custom emulators; upstream reports show
them failing on ReHLDS (#1130), and they are out of scope.

---

## 6. Recommendation

1. **Keep native x86_64 as the only supported verification/server target.** Official
   verification: a Linux x86_64 host or Docker daemon (also a remote x86_64 Docker
   context, a cloud VM, or CI runner). Nothing in Docker Desktop, Apple's
   Virtualization framework or upstream changes that.
2. **Narrowest repo change: documentation.** Add a short Apple-Silicon note to
   `docs/OPERATIONS.md` / `README.md` pointing here, stating that Rosetta/Docker VMM do
   not help because i386 always goes through `qemu-i386`. Docs-only: no `VERSION` bump or
   tag per `AGENTS.md`; run `./scripts/gitops-check.sh --skip-build`.
3. **Optional follow-up (code, coordinator's decision, not applied):** make the late
   failure early. `docker.py`'s `doctor` (and ideally `verify`/`test`) could read
   `docker info` Architecture and, when it is `aarch64`/`arm64`, print: "i386 binaries
   run under QEMU user-mode even with Rosetta; ReHLDS/Steam will SIGSEGV; use an
   x86_64 Docker context." A hard fail for `verify`/`test` with an explicit opt-out env
   var for experiments mirrors what `server` already does. The in-container i386 gcc
   probe cannot detect this, because a trivial ELF32 runs fine under qemu-i386.
4. **Do not build** a custom emulator, shim for `steamclient.so`, or Docker VM wrapper.
   A wrapper that automatically spins up a Colima x86_64 VM would be unverified, slow,
   and would mutate user Docker contexts; at most document the manual commands above.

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

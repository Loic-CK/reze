# ReZE Technical Operations Manual

This document is the complete technical reference for running, building, configuring, and
testing the **ReZE** Zombie Escape engine (Counter-Strike 1.6): ReHLDS + ReGameDLL_CS +
Metamod-R + **ReZE Native** (`reze_mm_i386.so`, a C++20 Metamod plugin hosting a QuickJS-ng
ES2023 script engine). It collects all runtime, build, configuration, and test-harness
knowledge so `README.md` can stay server-owner-focused.

Project rules and the mandatory release workflow are defined in [../AGENTS.md](../AGENTS.md)
and [GITOPS.md](GITOPS.md) — this manual cross-references them but does not replace them.

---

## 1. Fresh Host Bootstrapper (`./scripts/install.sh`) & Production Launcher (`./start.sh`)

### Fresh-machine setup (`./scripts/install.sh`)

`./scripts/install.sh` (backed by `scripts/install_assets.py`) provisions a complete ReZE server from scratch on a new Linux machine (`apt`, `dnf`, or `pacman`) or re-layers engine binaries after a SteamCMD `validate`:

1. **System packages**: installs 32-bit runtime libraries (`libc6:i386`, `libstdc++6:i386`), `p7zip-full` + `unar` + `libarchive-tools` (with RAR extractor fallback), and `g++-multilib` + `cmake` + `ninja-build` when building from source.
2. **SteamCMD + Base HLDS**: installs SteamCMD under `steamcmd/` and fetches AppID `90` (`-beta steam_legacy`, pre-25th-Anniversary `libsteam_api.so`). Skipped automatically if base HLDS is already present (override with `--update-hlds` or `--skip-steamcmd`).
3. **Engine stack (SHA-256 verified)**: layers ReHLDS `3.15.0.896`, ReGameDLL_CS `5.30.0.814`, Metamod-R `1.3.0.149`, YaPB `4.8.1432` (source `ba0859654e4e5b35b07873f61373858a4bd28909`), and optional AMX Mod X `1.10.0-git5488` + ReAPI `5.29.0.358` (disable with `--no-amxx`). Fresh installs enable YaPB by default; `--with-yapb` remains accepted and `--no-yapb` skips provisioning without removing an existing YaPB install or registration. ReZE adds `reze_native_standalone` to YaPB's `ZMDetectCvar` list so YaPB uses its infected-team behavior.
4. **ReZE Native**: compiles `reze_mm_i386.so` and the optional Escapers-Zone AMXX compatibility bridge (`reze_ez_amxx_i386.so`, see [ESCAPERS_ZONE_COMPAT.md](ESCAPERS_ZONE_COMPAT.md)) from source (`--from-source`, or default `--mode auto` when multilib C++ is available) or downloads the SHA-256 verified GitLab Release binary (`--prebuilt`), deploys via `scripts/deploy.sh --clean` (automatically enabling `reze_ez` and compiling `reze_ez_xvars.amxx` when AMXX is present), and configures `liblist.gam`, `plugins.ini`, `server.cfg` (`0600` with generated `rcon_password` and auto-detected LAN IP for `sv_downloadurl`), and `addons/reze/configs/users.ini` (`--admin-steamid`). Existing `server.cfg`, `users.ini`, `yapb.cfg`, and AMXX configs are preserved; Metamod entries are merged and deduplicated while unrelated plugin entries survive `--force-configs`.
5. **Custom models, ZE maps & Escapers-Zone extra items**: installs `reze_zm_{classic,fast,tank,mother,nemesis}` player models, `models/reze/v_claw_{classic,fast,mother}.mdl`, and the `ze_jurassicpark4`, `ze_parkour_fabi`, and `ze_potc_fabi` map assets (from `--assets-archive`, published GitLab `reze-assets` package, or SHA-256 verified upstream mirrors), plus bundled Escapers-Zone extra item assets & plugins when AMX Mod X is enabled (`install-ez-items` / included in `--pack-assets`). Installed ZE maps are synchronized into `mapcycle.txt`. YaPB graph downloads use immutable commit `43cc56c584e7678ad7e62c0d13e1697b26474397`, SHA-256 `c6cc16c9e062fe286faf52b7289b7f65f913f31a96494597f49c81047cca17df`, and credit **Ark | Mysticpawn**, CC BY-SA 4.0. Validates every `.mdl` (`IDST` v10) and `.bsp` (v30).
6. **Port-`27099` smoke check & boot**: verifies `ReZE Native RUN` on isolated port `27099` (`--full-tests` runs all 3 core scenarios; `--no-verify` skips) and boots `./start.sh` if `--start` is passed.

Porting local assets between machines:

```bash
# On source PC: bundle local custom models, maps, sounds, and YaPB graphs
./scripts/install.sh --pack-assets                 # -> build/reze-assets-1.0.0.tar.gz (+ .sha256)
./scripts/install.sh --publish-assets              # optional upload to GitLab Generic Packages (uses GITLAB_TOKEN)

# On new PC: install using the exact local bundle
./scripts/install.sh --assets-archive /path/to/reze-assets-1.0.0.tar.gz --start
```

Existing `addons/metamod/plugins.ini` is merged safely: the installer adds one YaPB entry,
deduplicates it on reruns, and preserves operator-owned plugin entries. `--force-configs`
regenerates managed server configuration but still preserves custom Metamod/AMXX entries
and `yapb.cfg`. `--no-yapb` skips this installation step and never purges an existing
installation; a fresh install uses the chosen template plus YaPB by default.

**Ubuntu/WSL archive extraction note:** If an older installer fails on `zombified_leet.rar`
with `unar: Attempted to read more data than was available`, install libarchive's extractor
with `sudo apt-get update && sudo apt-get install -y libarchive-tools`, update ReZE, and
rerun the same install command. The installer prefers `bsdtar`; the checksum-verified archive
can be reused without deleting its cache.

### Apple Silicon development

`scripts/mac-dev.sh` is the supported functional-development loop for Apple
Silicon. It never switches the active global Docker context.

```bash
./scripts/mac-dev.sh setup      # one-time Hybrid Hypervisor + VM + HLDS provision
./scripts/mac-dev.sh test       # ARM cross-build, import, all HLDS scenarios
./scripts/mac-dev.sh test tests/reze_native_phase_a.scenario
./scripts/mac-dev.sh server     # isolated persistent server on 27123
./scripts/mac-dev.sh logs --follow
./scripts/mac-dev.sh shutdown
```

The build and runtime are deliberately separate:

* Docker Desktop runs an ARM64 `reze-cross:bullseye` image with Debian's
  `i686-linux-gnu` GCC/G++ toolchain. It produces an i386 ELF without executing
  or emulating it.
* Lima runs a persistent x86_64 guest accelerated by the pinned experimental
  Hybrid Hypervisor. Its Docker daemon executes ReHLDS, Steam, and the ReZE
  binary with a real ia32-capable guest kernel.
* The wrapper streams only `reze_mm_i386.so` and `reze-source-tree.txt` between
  the two Docker volumes. `test --no-native-build` fails rather than accepting a
  binary whose recorded Git tree differs from the current source snapshot.
* Emulated tests use `REZE_JS_WATCHDOG_SCALE=16`; normal production and native
  x86_64 tests keep scale `1`. This changes wall-time safety margins only and
  does not rewrite profiler milliseconds or certify timing.
* The emulated test runner pins HLDS to one guest vCPU. Bot planners start at
  one bot per 10 Hz callback and adapt their batch upward only while measured
  callback time remains low. Timing-only assertions use an emulation grace
  window; correctness assertions, crashes, JS errors, and watchdog trips still
  fail the run.
* Default `amx_perflog` timing budgets become diagnostic in scaled runtimes.
  CLI and scenario-level `PERFLOG_MAX_MS` values remain authoritative. Every
  scenario runs once; failures are never retried or suppressed.

The VM has no host directory mounts. SteamCMD, maps, SDKs, build products, and logs
persist inside its Docker volume. `shutdown` stops the VM; rerunning `start`,
`test`, or `server` restarts it.

This path is for edit/build/run feedback. Native Linux x86_64 remains mandatory
for release and performance claims. Full details and current limitations are in
[Apple Silicon notes](APPLE_SILICON.md).

### Linux development container

`scripts/docker.sh` uses Docker Desktop/Engine, Python 3, and the current Git checkout.
The image is pinned to Debian Bullseye's manifest digest, retaining the release CI's
glibc 2.31 baseline, with `gcc/g++-multilib`, i386 runtime libraries, CMake/Ninja, Git,
rsync, Python, Node, shellcheck, libarchive and harness utilities. Debian packages come
from its archive; SDK commits and engine artifact checksums remain pinned by the existing
installer/fetcher. SteamCMD and public custom-asset downloads still need network access.

```bash
./scripts/docker.sh image
./scripts/docker.sh doctor                # actually compiles AND executes an i386 ELF
./scripts/docker.sh build                 # native build only; no SteamCMD/assets
./scripts/docker.sh provision             # anonymous SteamCMD, engine stack, AMXX, maps/models
./scripts/docker.sh test                  # rebuild/deploy + all 3 required port-27099 scenarios
./scripts/docker.sh verify                # provision + build/deploy + GitOps + all 3 scenarios
./scripts/docker.sh server --game-port 27123
./scripts/docker.sh logs --follow
./scripts/docker.sh stop

# Local asset bundles are copied into the volume, never mounted from the host:
./scripts/docker.sh provision --assets-archive ./reze-assets-1.0.0.tar.gz
./scripts/docker.sh provision             # includes YaPB by default; configs preserved
./scripts/docker.sh provision --no-yapb   # explicit opt-out; existing YaPB is not purged
./scripts/docker.sh test tests/reze_native_jurassicpark4.scenario
./scripts/docker.sh --jobs 4 build
```

Every run uses `--platform linux/amd64`. Build/test commands can be emulated to validate
compilation, but the persistent server requires a **native x86_64 Docker daemon**.
Apple Silicon and ARM emulation are rejected because the Steam/ReHLDS i386 filesystem
module does not reliably initialize there. Select a native Linux x86_64 Docker context.
`doctor` still verifies that the development backend can compile and execute a tiny i386
ELF; this does not override the Steam runtime requirement.
See [Apple Silicon container notes](APPLE_SILICON.md) for the verified Rosetta/QEMU
boundary and the experimental full-system x86_64 VM option.

`server` first refuses to mutate state while the named server container is running, then
provisions/installs ReHLDS + ReGameDLL + AMXX, builds/deploys ReZE and launches a detached
container with a restart policy. Both the UDP and TCP portions of `--game-port` are
published. Port `27015` is rejected to avoid colliding with the repository's live-host
workflow. Existing state, game files and logs persist in the named volume.

FastDL is opt-in to avoid advertising a container-private address:

```bash
./scripts/docker.sh server --game-port 27123 \
  --fastdl-url https://reze.example.net/cstrike/ --fastdl-port 8080
```

The URL must be externally reachable and point through the host/firewall to the published
FastDL port. Docker logs include HLDS output; `logs --follow` and `stop` address the same
stable container name. Stop it before `server` prepares a new source snapshot.

The RPG web UI is separate from static FastDL downloads: it binds loopback by default
and refuses public plaintext HTTP. For WAN/NAT access, place the sidecar behind a TLS
reverse proxy, set `rpg.web.base_url` to its `https://` origin, and set
`FASTDL_PUBLIC_URL` to the same origin. The proxy must send
`X-Forwarded-Proto: https` and preserve the public `Host` header. Do not expose
the unencrypted FastDL listener directly; static `sv_downloadurl` files do not carry
RPG account credentials but the `/rpg` and `/api/rpg/*` routes do.

SteamCMD troubleshooting:

- Valve's original 2017 bootstrap tarball can fail before login with
  `http error 404 (client-download.steampowered.com/client/steam_cmd_linux)`.
  The installer detects that specific legacy-CDN failure and repairs SteamCMD
  using Valve's HTTPS update manifest and SHA-256-verified official packages.
  No third-party game redistributions or disabled TLS verification are used.
- Current SteamCMD includes a 64-bit client. The installer prefers it on x86_64
  when available, avoiding the i386 Steam API crash seen under Apple Silicon QEMU.
  This does **not** change HLDS or the ReZE plugin from i386. An explicit
  `STEAM_PLATFORM` setting is preserved.
- Installer console output is retained at
  `/workspace/state/build/installer-cache/steamcmd-output.log`; bootstrap diagnostics
  are under `/workspace/state/home/Steam/logs/{bootstrap_log.txt,stderr.txt}`.
  A successful tiny i386 `doctor` probe does not prove every i386 Steam client
  binary is compatible with a given emulator.

The image build context is **only** `scripts/docker/`; no source, runtime, credentials,
or Steam assets are baked into the image. Each command streams a fresh source snapshot into
a **named volume**, recreates an isolated Git index for hygiene checks, and uses the existing
install/build/deploy/test scripts there. Current working contents of Git-indexed files are
included (not just HEAD); stage newly created sources, or explicitly pass `--include-untracked`
to include nonignored files in the source directories. Review those files before opting in.
Deleted source files disappear on the next run. Host `.git`, environment secrets, SDK,
build, SteamCMD and HLDS directories are never copied or mounted.

The default volume name is a hash of the checkout path and is printed on each run.
Override with `--volume reze-my-test` to keep an independent cache/runtime. Containers run
as an unprivileged user with all capabilities dropped, no Docker socket, no host network
or published ports; the `server` command is the explicit exception and publishes only the
requested game/FastDL ports. Tests explicitly set `FASTDL=0` and port `27099`. Concurrent commands
sharing a volume fail instead of racing over source/runtime state. Provisioning never
starts a persistent server, and missing scenario maps fail instead of using stock-map fallback.

Downloads, SDKs, build output and logs persist under `/workspace/state/` in the volume:
`build/native/reze_mm_i386.so`, `hlds/`, `steamcmd/`, `sdk/`, and `logs/<scenario>/`.
To export test evidence (replace the volume name with the printed value):

```bash
docker run --rm --platform linux/amd64 --network none --cap-drop ALL \
  --security-opt no-new-privileges \
  --mount type=volume,source=reze-my-test,target=/workspace,readonly \
  --entrypoint tar reze-dev:bullseye -C /workspace/state/logs -cf - . > ./reze-test-logs.tar
```

### Published release image

Each GitLab stable or prerelease SemVer tag runs `publish-server-image` after the
release bundle passes its package smoke test. It publishes the immutable tag and
the matching moving channel:

```text
stable: registry.gitlab.com/loicck/reze/server:vX.Y.Z            -> :latest
beta:   registry.gitlab.com/loicck/reze/server:vX.Y.Z-beta.N     -> :beta
rc:     registry.gitlab.com/loicck/reze/server:vX.Y.Z-rc.N       -> :rc
```

Channel tags move only after the corresponding release-tag build passes package
smoke. Prereleases never advance `:latest`; immutable full tags are recommended
for production and reproducible playtesting.

Start it without cloning the repository:

```bash
docker run -d --name reze --restart unless-stopped --platform linux/amd64 \
  -p 27015:27099/udp -p 27015:27099/tcp \
  registry.gitlab.com/loicck/reze/server:latest
```

No volume setup is required for a try-out. `/data` remains in the container's writable
layer across stops/restarts, but is removed with the container. For production or
in-place image upgrades, create `reze-data` and add `-v reze-data:/data`:

```bash
docker volume create reze-data
docker run -d --name reze --restart unless-stopped --platform linux/amd64 \
  -p 27015:27099/udp -p 27015:27099/tcp \
  -v reze-data:/data \
  registry.gitlab.com/loicck/reze/server:latest
```

First startup needs outbound HTTPS and can take several minutes while SteamCMD downloads
HLDS AppID 90. ReZE, ReHLDS, ReGameDLL, Metamod-R, custom models and maps are
already bundled in native standalone mode. Valve's game files are intentionally not copied into a registry image;
they are fetched anonymously by the server owner on first launch.

Common options:

```bash
# Public FastDL (the URL must be externally reachable through your reverse proxy/firewall)
-e FASTDL=1 -e FASTDL_URL=https://reze.example/cstrike/ -e FASTDL_PORT=8080 \
  -p 8080:8080/tcp

# Revalidate the persisted base HLDS installation with SteamCMD
-e REZE_UPDATE_HLDS=1

# Supply a different map/port/capacity
-e MAP=de_dust2 -e PORT=27016 -e MAXPLAYERS=24 -e TICRATE=1000
```

Do not use an ARM-emulated Docker daemon. The image is `linux/amd64`; Steam's 32-bit
filesystem interface is not stable under ARM userspace emulation. Docker's healthcheck
tracks `hlds_linux`, while `docker logs -f reze` shows provisioning and server output.
Pull a newer image and recreate the container to update; the `/data` volume is retained,
and managed binaries/scripts/assets update while existing owner-edited configs remain.

Do not remove a volume until its logs and any desired data are saved. Explicit cleanup is
`docker volume rm reze-my-test` after all its commands finish; this destroys only that
container's installation/cache. Container validation does not deploy a binary to the host
or restart the live server. It is a development/test environment, not a production service.

### Live server launcher (`./start.sh`)

`./start.sh` is the live server launcher. It optionally starts the fastdl web server, exports
`LD_LIBRARY_PATH` so `steamclient.so` is discoverable by `hlds_linux`, `cd`s into `hlds/`, and
`exec`s the HLDS binary:

```bash
./hlds_run \
    -game cstrike \
    -strictportbind \
    -norestart \
    -pingboost 3 \
    -debug \
    +ip "$IP" \
    -port "$PORT" \
    +maxplayers "$MAXPLAYERS" \
    +sys_ticrate "$TICRATE" \
    +map "$MAP" \
    "$@"
```

### Environment overrides

| Env var | Default | Effect |
| --- | --- | --- |
| `PORT` | `27015` | UDP port passed via `-port` |
| `MAP` | `ze_jurassicpark4` | Startup map passed via `+map` |
| `MAXPLAYERS` | `32` | Passed via `+maxplayers` |
| `TICRATE` | `1000` | Passed via `+sys_ticrate` |
| `IP` | `0.0.0.0` | Passed via `+ip` |
| `FASTDL` | `1` | `1` = also start the fastdl web server (`scripts/fastdl.sh start`) before the game server |
| `FASTDL_BIND` | `127.0.0.1` | Listener address; keep loopback unless traffic is restricted to a trusted TLS reverse proxy |
| `FASTDL_PUBLIC_URL` | empty | Public HTTPS origin for the RPG web UI; requires a same-origin TLS reverse proxy |
| `FASTDL_TRUSTED_PROXIES` | loopback CIDRs | Comma-separated proxy IP/CIDR list allowed to set HTTPS forwarding headers |

Extra arguments are forwarded to `hlds_run` via `"$@"`.

### RCON

The RCON password is set via `rcon_password "<your-rcon-password>"` in `hlds/cstrike/server.cfg`.
Operators must set a unique secret there — never commit or document a real value
(the old hardcoded default is revoked and must not be used).

### Automation safety rule

**Never bind, kill, or restart the live server port `27015`** in scripts, commands, or tests.
All automated HLDS tests must run on the isolated port **`27099`**
(`FASTDL=0 ./tests/run_server_test.sh …`, see Section 7).

---

## 2. Metamod-R Load Modes

Metamod-R (`metamod_i386.so`, hooked via `liblist.gam`) loads plugins from
`hlds/cstrike/addons/metamod/plugins.ini`. Two tracked templates ship in `configs/`:

### Parallel coexistence mode — `configs/plugins-metamod-coexistence.ini` (production)

```ini
linux addons/reze/dlls/reze_mm_i386.so       # ReZE Native engine (FIRST)
linux addons/amxmodx/dlls/amxmodx_mm_i386.so # optional AMX Mod X for third-party .amxx plugins
```

- `reze_mm_i386.so` is listed **first on purpose**: at plugin attach it registers the
  `reze_native_standalone` cvar defaulting to `"1"` (even when AMXX is present), so the full
  native stack boots by default — `start.sh` does **not** pass `+reze_native_standalone 1` —
  and it wins the `amx_map` server-command registration.
- AMX Mod X runs in parallel purely to serve server owners' own third-party `.amxx` plugins
  (add them to `addons/amxmodx/configs/plugins.ini`).

### Pure zero-AMXX standalone mode — `configs/plugins-metamod-native.ini`

```ini
linux addons/reze/dlls/reze_mm_i386.so
```

Deploy either template with, e.g.:
`cp configs/plugins-metamod-coexistence.ini hlds/cstrike/addons/metamod/plugins.ini`
(`scripts/deploy.sh` never modifies `plugins.ini` automatically).
Fresh installer runs dynamically add and deduplicate
`linux addons/yapb/bin/yapb.so`. The static templates intentionally remain conditional.

### `reze_native_standalone` cvar behavior

- Registered in `native/src/plugin.cpp` with default `"1"`.
- `native/scripts/main.js` boots the **full native standalone stack by default**
  (`STANDALONE`: zero AMXX, or `reze_native_standalone 1`).
- Set `reze_native_standalone "0"` **only** for Phase A coexistence (`COEXISTENCE`: AMXX
  detected AND `reze_native_standalone 0`).

### Console verification commands

- `meta list` — must show `ReZE Native RUN — reze_mm_i386.so` with a version matching `VERSION`
- `reze_status` — ReZE Native engine status (config, entities, reload state)
- `reze_native_status` — native standalone engine status
- `reze_js_lifecycle` — dependency order and snapshot/restore state for JS modules

---

## 3. Engine Stack, Component Versions & SemVer

### SemVer versioning

- Root [`../VERSION`](../VERSION) is the **single source of truth**, accepting
  `X.Y.Z`, `X.Y.Z-beta.N`, or `X.Y.Z-rc.N`, without a `v` prefix.
- `native/CMakeLists.txt` reads `VERSION` at configure time, validates
  that grammar, and injects `REZE_VERSION` into `reze_mm_i386.so` — exposed via
  `reze.server.version` and `meta list`. Numeric identifiers with leading zeroes
  are rejected.
- Releases are cut intentionally in batches (when explicitly requested) as annotated Git tags:
  `git tag -a v3.0.0-beta.1 -m "Release v3.0.0-beta.1"` (or a stable/RC
  equivalent), while routine commits accumulate under
  [`../CHANGELOG.md`](../CHANGELOG.md) `## [Unreleased]`.
- Naming policy: refer to the engine as **ReZE** or **ReZE Native** — no legacy major-version
  branding; versions are tracked through the exact `VERSION` value.

### Server root boundary

- `hlds/` is the gitignored live server root (HLDS/ReHLDS binaries, maps, logs, vaults) —
  **never edit files inside `hlds/` (or `build/`, `sdk/`, `steamcmd/`) directly**.
- Reconcile `hlds/` exclusively via `./scripts/deploy.sh`:
  - after C++ edits (`native/CMakeLists.txt`, `native/src/*`) or `VERSION` bumps:
    `./scripts/deploy.sh --build-native --clean`
  - after JS/JSON config edits only (no `VERSION` bump): `./scripts/deploy.sh --clean`

### Component versions

| Component | Version | Location / notes |
| --- | --- | --- |
| Base HLDS | SteamCMD AppID `90`, branch `-beta steam_legacy` | `./update.sh` runs `steamcmd/steamcmd.sh +force_install_dir hlds +login anonymous +app_set_config 90 mod cstrike +app_update 90 -beta steam_legacy validate +quit`. ReHLDS requires the pre-25th-Anniversary `libsteam_api.so`. SteamCMD `validate` may overwrite ReHLDS/ReGameDLL binaries — `./update.sh` prints a reminder to re-extract `engine_i486.so`, `hlds_linux`, … and `cs.so`; it does **not** re-apply them automatically. |
| ReHLDS (engine) | `3.15.0.896` | `hlds/engine_i486.so`, `hlds/hlds_linux` |
| ReGameDLL_CS | `5.30.0.814` | `hlds/cstrike/dlls/cs.so` |
| Metamod-R | `1.3.0.149` | `hlds/cstrike/addons/metamod/metamod_i386.so`, hooked via `liblist.gam` |
| YaPB (bots) | `4.8.1432` | Default install (`--no-yapb` opts out); source commit `ba0859654e4e5b35b07873f61373858a4bd28909`; `hlds/cstrike/addons/yapb/bin/yapb.so` |
| AMX Mod X (optional) | `1.10.0-git5488` | `hlds/cstrike/addons/amxmodx/` for third-party `.amxx` plugins |
| ReAPI (optional) | `5.29.0.358` | ships with the AMX Mod X addon |

### ReZE Native (production engine)

`native/src/*.cpp` → `build/native/reze_mm_i386.so` (32-bit, built by `./scripts/build-native.sh`):

- Source files: `plugin.cpp`, `reapi_bridge.cpp`, `js_host.cpp`, `js_bindings.cpp`,
  `bsp_parser.cpp`, `boss_motor.cpp`, `laser_engine.cpp`, `engine_api.h`.
- C++20 Metamod-R plugin on ReHLDS `IRehldsApi` 3.15 + ReGameDLL `IReGameApi` 5.30.
- **28 ReGameDLL hookchains** registered in `InitReGameHooks` (`native/src/reapi_bridge.cpp`):
  round lifecycle, player spawn/kill/damage/movement `PM_*`, grenade throw/explode,
  VGUI/team menus, `CanHavePlayerItem`, `PlayerBlind`, `RoundEnd` delay, and more.
- Native **BSP v30 entity-graph parser** (`bsp_parser.cpp`) — ~0.25 ms parse, with the measured
  `parseTimeMs` recorded in the map data.
- **O(1) semiclip & `/hide`**: `SV_AllowPhysent` hook (`plugin.cpp`) plus a
  `pfnAddToFullPack` override maintaining per-player bitmasks.
- **60 Hz swept laser engine** (`laser_engine.cpp`, pure C++20, zero SDK headers).
- Fast-bhop / double-jump physics policy.
- Statically linked **QuickJS-ng** VM with **atomic mid-round hot-reload** (`reze_js_reload`,
  candidate context swapped in atomically, < 2 ms) and a **watchdog** of **25 ms per JS
  callback / 80 ms per event dispatch** (`kCallbackWatchdogSec = 0.025`,
  `kEventDispatchWatchdogSec = 0.080` in `js_host.cpp`; 250 ms budget for full module-graph init).

### Hot-reloadable ES2023 game logic

All game logic lives in JS under `native/scripts/` — no C++ rebuild needed to change it:

```text
native/scripts/
├── main.js          # boot: STANDALONE (default) vs COEXISTENCE (Phase A)
├── core/
├── modules/         # admin.js, classes.js, combat.js, director.js, economy.js, hud.js,
│                    # los.js, mapprofile.js, shop.js, stagehud.js, zone_editor.js
├── addons/
├── tests/
└── types/           # reze.d.ts (single source of truth for the `reze` API)
```

Notable modules:

- `modules/mapprofile.js` — zero-config BSP map profiler: at `map_start` it builds a
  `MapProfile` from `reze.bsp.getMapData()` (cached in `reze.state`, persisted to the
  `reze.storage` `"maps"` namespace) and exposes it via the `reze_map_profile [rebuild] [json]`
  console command.
- `modules/stagehud.js` — stage-flow HUD: amber defend countdown bar plus a 1 Hz stage line /
  `NEXT:` hint / stage-change banner that are **opt-in per map** (only when the map JSON defines
  `stage`/`stage_name` rules — the BSP profile never assigns stages); via `reze.hud.dhud`;
  configured by the `stage_hud` block in `configs/reze/core.json`.
- `modules/los.js` — software line-of-sight via `reze.entities.isHullVacant` segment sampling
  (`isEnabled`/`eyeOf`/`hasLOS`/`losInfo`; no VIS lump, works on any map; `los` block in
  `configs/reze/core.json`).
- `modules/zone_editor.js` — in-game zone editor.

---

## 4. Repository Layout

```text
├── VERSION                     # Stable or beta/rc SemVer source of truth
├── AGENTS.md                   # Project & GitOps rules (SemVer, checks, mandatory push)
├── README.md                   # Server-owner-facing overview
├── .gitlab-ci.yml              # Disables GitLab shared-runner pipelines (CI runs on GCP Cloud Build)
├── cloudbuild*.yaml            # GCP Cloud Build pipelines (branch CI, stable/prerelease, CI images)
├── .githooks/                  # Shared pre-commit hook (core.hooksPath = .githooks)
├── .gitignore                  # hlds/, build/, sdk/, steamcmd/, *.so, *.amxx, …
├── native/
│   ├── CMakeLists.txt          # Reads VERSION, injects REZE_VERSION into reze_mm_i386.so
│   ├── src/                    # C++20 engine: plugin.cpp, reapi_bridge.cpp, js_host.cpp,
│   │                           # js_bindings.cpp, bsp_parser.cpp, boss_motor.cpp, laser_engine.cpp, engine_api.h
│   └── scripts/                # ES2023 JS game logic (hot-reloadable — no C++ rebuild needed)
│       ├── main.js  core/  modules/  addons/  tests/  types/reze.d.ts
├── configs/
│   ├── plugins-metamod-coexistence.ini   # production parallel mode (reze + amxmodx)
│   ├── plugins-metamod-native.ini        # pure zero-AMXX standalone (reze)
│   └── reze/                   # cascading JSON game configs: core, classes, weapons, items, maps/
├── scripts/                    # build-native.sh, deploy.sh, gitops-check.sh, fastdl.py/sh, fetch-sdk.sh
├── tests/                      # run_server_test.sh + *.scenario
├── docs/                       # OPERATIONS.md (this file), GITOPS.md, NATIVE_ARCHITECTURE.md,
│                               # MODDING_GUIDE.md
├── start.sh                    # live server launcher (port 27015)
├── update.sh                   # base HLDS update via SteamCMD (AppID 90, steam_legacy)
└── hlds/                       # runtime server — gitignored, managed only via deploy.sh
```

Tracked-vs-ignored boundary: `hlds/`, `build/`, `sdk/`, `steamcmd/`, `*.so`, `*.amxx`,
`*.bsp`, `*.wad`, `*.mdl`, `*.log`, `*.vault` are gitignored runtime/artifact state — never
commit them and never edit them directly.

---

## 5. Developer Loop & GitOps Checklist

Mandatory loop per [../AGENTS.md](../AGENTS.md) and [GITOPS.md](GITOPS.md) — never leave
completed, verified work uncommitted or unpushed:

```bash
# 1. Edit JS game logic in native/scripts/ — syntax-check (ES module mode)
node --input-type=module --check < native/scripts/modules/shop.js

# 2. If you touched C++ in native/src/ (or bumped VERSION), rebuild the 32-bit plugin
./scripts/build-native.sh            # CMake -m32 -> build/native/reze_mm_i386.so
#    flags: (default) | --clean | --release

# 3. Deploy scripts+configs+binaries into hlds/cstrike/addons/reze/
./scripts/deploy.sh --build-native --clean   # after C++ or VERSION changes
./scripts/deploy.sh --clean                  # after JS/JSON-only changes
#    also: ./scripts/deploy.sh --dry-run --clean   (preview without modifying hlds/)

# 4. GitOps hygiene gate (also runs automatically as .githooks/pre-commit)
./scripts/gitops-check.sh            # full audit: no tracked binaries/forbidden paths, valid SemVer
                                     # VERSION, JSON validity, bash -n/shellcheck, ES-module JS syntax,
                                     # Python AST, clean native C++20 build
#    flags: --skip-build | --staged ; pre-commit runs: gitops-check.sh --staged --skip-build
#    (plus build-native.sh when native/ or VERSION are staged)

# 5. Verify on the isolated test port 27099 (NEVER 27015)
FASTDL=0 ./tests/run_server_test.sh tests/reze_native_standalone.scenario
FASTDL=0 ./tests/run_server_test.sh tests/reze_native_jurassicpark4.scenario
FASTDL=0 ./tests/run_server_test.sh tests/reze_native_phase_a.scenario
#    pass criteria: 0 "[REZE_NATIVE_TEST] FAIL" and 0 uncaught "[ReZE-JS ERROR]" exceptions

# 6. Commit (Conventional Commits, never --no-verify), push (tag only on explicit release)
git add -- <only the task's intended tracked files>
git commit -m "<type>(<scope>): <imperative summary>"   # feat(native): …, fix(bosses): …, chore(release): …
git push origin main                                    # routine verified commits
# Only when explicitly cutting a batched release:
# git tag -a v3.0.0-beta.1 -m "Release v3.0.0-beta.1"
# git push origin main --follow-tags                    # origin = git@gitlab.com:LoicCK/reze.git

# 7. On a running server, hot-reload JS/JSON mid-round (no restart)
#    console: reze_js_reload   (native JS modules)   /   reze_reload   (JSON configs)
```

Rules:

- **Batched, user-triggered releases only**: Do **NOT** bump `VERSION` or cut release tags
  on routine commits. Accumulate notable changes under `CHANGELOG.md` `## [Unreleased]` and
  push to `main`. Cut a release (MAJOR `X+1.0.0`, MINOR `X.Y+1.0`, or PATCH `X.Y.Z+1`) only
  when explicitly requested by the maintainer: promote `[Unreleased]` in `CHANGELOG.md`, bump
  `VERSION`, redeploy with `--build-native --clean`, re-run the gate and tests, commit
  `chore(release): v<version>`, tag the same value, and push `--follow-tags` — matching
  [../AGENTS.md](../AGENTS.md) §2 and [GITOPS.md](GITOPS.md) §2.
- Conventional Commits on `main`; types `feat fix perf refactor test docs chore build ci`.
- Never stage `hlds/`, `build/`, `sdk/`, `*.so`, `*.amxx`, or unrelated untracked files.
- Never `--no-verify` (`.githooks/pre-commit` must run; `core.hooksPath` is `.githooks`).
- Never force-push `main`, never push temporary worker branches.
- GCP Cloud Build CI (`cloudbuild.yaml`, `cloudbuild.release.yaml`, `cloudbuild.ci-builder.yaml`;
  setup in [GCP_CI.md](GCP_CI.md)): runs on the Always Free `e2-standard-2` pool with pre-baked
  `ci-lint:bookworm` / `ci-native:bullseye` images, skips duplicate branch builds on tagged
  release pushes and skips native builds on docs/CI-only commits, builds cached production server
  images (`server:<tag>` plus `:latest`, `:beta`, or `:rc`), and publishes Generic Packages and Releases back to
  GitLab. GitLab shared runners are disabled in `.gitlab-ci.yml` (`when: never`).
- Runtime reload guidance: after C++ changes (or an explicit release `VERSION` bump), the
  server must be restarted once (`./start.sh`) to load the updated `reze_mm_i386.so`;
  JS/JSON-only changes hot-reload live via `reze_js_reload` / `reze_reload` with no
  `./start.sh` restart required.

---

## 6. Server Cvars & Config Load Order

### Game config cascade — `configs/reze/`

Cascading JSON configs, hot-reloadable in-game via `reze_reload`:

```text
configs/reze/
├── core.json        # engine core blocks incl. "stage_hud" and "los"
├── classes.json
├── weapons.json
├── items.json
└── maps/
    ├── *.json       # per-map overrides (e.g. as_oilrig.json)
    └── prefixes/    # map-prefix rules (e.g. ze_.json)
```

### Server cvars (`hlds/cstrike/server.cfg`)

```text
sys_ticrate 1000
fps_max 1000
sv_maxrate 100000
sv_maxupdaterate 102
sv_maxcmdrate 102
sv_voicecodec voice_silk
mp_timelimit 0
mp_freezetime 0
mp_buytime -1
mp_startmoney 16000
log on
mapchangecfgfile "server.cfg"
rcon_password "<your-rcon-password>"
```

(`rcon_password` is redacted here on purpose: each operator must set a unique
secret in `hlds/cstrike/server.cfg` — do not reuse or publish a real password.)

(`sv_maxupdaterate/cmdrate 102` in `README.md` shorthand: max client update and command rates
are both 102.)

### Load order

```text
game_init.cfg  →  game.cfg (ReGameDLL defaults)  →  server.cfg
```

---

## 7. Automated HLDS Test Harness (`tests/run_server_test.sh`)

The harness boots `./start.sh` on an **isolated port** (default `27099`, env `PORT`, flag
`--port`; default map `de_dust2` unless the scenario says otherwise; default timeout 60 s),
captures server stdout + log deltas, executes a scenario, and evaluates assertions. Run it
with `FASTDL=0` so no web server is started:

```bash
FASTDL=0 ./tests/run_server_test.sh tests/<scenario>.scenario
```

**Safety:** the harness never touches port `27015` — always verify on `27099`.

### Scenario directives

| Directive | Meaning |
| --- | --- |
| `MAP <mapname>` | Map to load |
| `TIMEOUT <seconds>` | Overall test timeout |
| `PERFLOG_MAX_MS <float>` | Fail on perflog spikes >= `<ms>` (0 = warn only; default 1.0) |
| `EMULATION_TIME_SCALE <factor>` | Multiply sleeps, wait limits, and timeout only while `REZE_JS_WATCHDOG_SCALE > 1` |
| `LOAD_PLUGIN <plugin.amxx [debug]>` | Temporarily load an extra AMXX plugin via `plugins-reze-test.ini` |
| `LOAD_METAMOD <[linux] addons/.../plugin.so>` | Temporarily load a Metamod plugin via `+localinfo mm_pluginsfile` |
| `METAMOD_REPLACE` | Load ONLY the `LOAD_METAMOD` plugins (standalone / zero-AMXX); production `plugins.ini` is untouched (uses a temporary `plugins-reze-test-*.ini`) |
| `WAIT_FOR <ere_regex> [timeout_sec]` | Wait until output matches the ERE |
| `SLEEP <seconds>` | Pause |
| `CMD <console command>` | Send a console command (e.g. `CMD quit`) |
| `EXPECT <ere_regex>` | Assert output matches |
| `EXPECT_NOT <ere_regex>` | Assert output does not match |
| `EXPECT_PASS <ere_regex>` | Matches `[REZE_TEST] PASS:.*<regex>` |
| `REQUIRE_PASS_COUNT <n>` | Require at least `<n>` `[REZE_TEST] PASS:` lines |
| `EXPECT_NATIVE_PASS <ere_regex>` | Matches `[REZE_NATIVE_TEST] PASS:.*<regex>` |
| `REQUIRE_NATIVE_PASS_COUNT <n>` | Require at least `<n>` `[REZE_NATIVE_TEST] PASS:` lines |
| `ALLOW_PERFLOG <ere_regex>` | Ignore matching perflog lines |
| `ALLOW_JS_ERROR <ere_regex>` | Ignore matching `[ReZE-JS ERROR]` lines |

CLI flags mirror the directives: `--port`, `--map`, `--timeout`, `--perf-ms`, `--log-dir`,
`--keep-logs`, `--load-plugin`, `--load-metamod`, `--metamod-replace`, `--cmd` (repeatable),
`-v/--verbose`, `-h/--help`.

### Pass criteria

A scenario passes with **0 `[REZE_NATIVE_TEST] FAIL`** markers and **0 uncaught
`[ReZE-JS ERROR]`** exceptions.

### Scenarios

| Scenario | Purpose |
| --- | --- |
| `tests/reze_native_standalone.scenario` | Full standalone parity suite (`de_dust2`, `METAMOD_REPLACE` + ReZE + YaPB; selftests print `[REZE_NATIVE_TEST] PASS: …`) |
| `tests/reze_native_jurassicpark4.scenario` | `ze_jurassicpark4` map/cvar/entity checks, `reze_bsp_dump`, `reze_standalone_selftest`, `reze_js_reload`, `reze_native_status` |
| `tests/reze_native_phase_a.scenario` | Phase A coexistence checks (AMXX + `reze_native_standalone 0`) |
| `tests/reze_yapb_bots.scenario` | YaPB ownership, quota, population, and ReZE hot-reload contract |
| `tests/reze_yapb_ze.scenario` | Eight-bot `ze_jurassicpark4` traversal, movement, stuck, and ownership smoke test |
| `tests/reze_without_yapb.scenario` | Explicit no-YaPB boot and unavailable-backend fallback |

### FastDL web UI unit tests (`tests/test_rpg_web_ui.py`)

A pure-Python `unittest` suite (no HLDS needed) that spins up `scripts/fastdl.py`
on an ephemeral 127.0.0.1 port against a temporary fake `cstrike/` and covers the
`/healthz`, `/cstrike/...` allowlist (including symlink-escape 403s), `/rpg` SPA,
and `/api/rpg/state` + `/api/rpg/action` endpoints — including token redaction in
access logs and `0600` permissions on bridge `req_*.json` files:

```bash
python3 -m unittest discover -s tests -p "test_rpg_web_ui.py" -v
```

---

## Docs index

- `docs/OPERATIONS.md` — this technical operations manual (runtime, build, config, tests)
- `docs/GITOPS.md` — deploy layout, SemVer policy, GitLab CI, git hygiene rules
- `docs/NATIVE_ARCHITECTURE.md` — ReZE Native architecture & C++/JS bridge overview
- `docs/MODDING_GUIDE.md` — JSON config cascade & QuickJS ES2023 addon guide
- [../AGENTS.md](../AGENTS.md) — mandatory project rules (GitOps, SemVer, push policy)

# ReZE GitOps & Infrastructure Guide

This document defines the source-of-truth repository structure, SemVer versioning, branching/commit conventions, CI pipeline, and declarative build/deploy/verification workflow for **ReZE** (CS 1.6 Zombie Escape engine). The **production stack is ReZE Native** — ReHLDS + ReGameDLL_CS + Metamod-R + `reze_mm_i386.so` (C++20 Metamod plugin hosting a QuickJS-ng ES2023 VM) — running standalone or with AMX Mod X 1.10 in parallel for third-party `.amxx` plugins.

---

## 1. Source of Truth vs. Runtime Server

ReZE enforces a strict boundary between **Git-tracked source code** and the **untracked live HLDS runtime**:

| Tracked in Git (Declarative Desired State) | Ignored in Git (Ephemeral / Runtime State) |
| --- | --- |
| `VERSION` — Single source of truth for SemVer `X.Y.Z` | `hlds/` — Live HLDS/ReHLDS/AMXX binaries, maps, logs, vaults |
| `AGENTS.md` — Mandatory project rules (GitOps, SemVer `X.Y.Z`, push policy) | `steamcmd/` — SteamCMD installation |
| `.gitlab-ci.yml` — GitLab free-tier CI (hygiene lint, i386 build, Secret Detection) | `sdk/` — External SDK headers incl. `sdk/quickjs-ng/` (fetched by `scripts/fetch-sdk.sh`) |
| `native/CMakeLists.txt`, `native/src/` — Native C++20 engine (`plugin.cpp`, `reapi_bridge.cpp`, `js_host.cpp`, `js_bindings.cpp`, `bsp_parser.cpp`, `boss_motor.cpp`, `laser_engine.cpp`, `engine_api.h`) | `build/` — Compiled artifacts (`build/native/reze_mm_i386.so`) |
| `native/scripts/` — Hot-reloadable ES2023 game logic (`main.js`, `core/`, `modules/`, `addons/`, `tests/`, `types/reze.d.ts`) | `*.amxx`, `*.so`, `*.bsp`, `*.wad`, `*.mdl`, `*.log`, `*.vault` |
| `configs/reze/` — Cascading JSON game configs (`core.json`, `classes.json`, `weapons.json`, `items.json`, `maps/`, `maps/prefixes/`) | |
| `configs/plugins-metamod-coexistence.ini`, `configs/plugins-metamod-native.ini` — Metamod-R plugin templates | |
| `scripts/` — GitOps build, deploy, and validation scripts (`build-native.sh`, `deploy.sh`, `gitops-check.sh`, `fastdl.*`, `fetch-sdk.sh`) | |
| `tests/` — Automated HLDS test harness & scenarios (`run_server_test.sh` + `*.scenario`) | |
| `.githooks/` — Shared Git pre-commit guardrails | |
| `docs/`, `README.md`, `start.sh`, `update.sh` | |

**Rule:** Never edit files directly inside `hlds/cstrike/addons/{reze,amxmodx}/`. Edit the tracked source in Git, build, and reconcile `hlds/` with `./scripts/deploy.sh`.

---

## 2. SemVer Versioning (`X.Y.Z`), Branching & Push Workflow

### SemVer `X.Y.Z`
- Root `VERSION` holds the release version in strict `MAJOR.MINOR.PATCH` format, starting from baseline `0.0.1`.
- `native/CMakeLists.txt` reads `VERSION`, validates `^[0-9]+\.[0-9]+\.[0-9]+$`, and defines `REZE_VERSION` for `reze::kNativeVersion` (`reze.server.version` and `meta list`).
- **Agent-owned autonomous bumps**: On shippable runtime/code/config/script tasks (`native/`, `configs/`, `scripts/`, `start.sh`), the agent autonomously bumps `MAJOR` (`X+1.0.0`), `MINOR` (`X.Y+1.0`), or `PATCH` (`X.Y.Z+1`), updates `VERSION`, rebuilds `reze_mm_i386.so`, and creates the annotated tag `git tag -a vX.Y.Z -m "Release vX.Y.Z"`. Docs-only, CI-only, and rule-only commits (`README.md`, `docs/**`, `AGENTS.md`, `.gitlab-ci.yml`) do **not** bump `VERSION` or create release tags.

### Branch Strategy & Remote Push
- **Remote `origin`**: `git@gitlab.com:LoicCK/reze.git`.
- **`main`**: Always green, buildable with zero warnings, and passing `scripts/gitops-check.sh` and port-`27099` HLDS tests.
- **Mandatory push**: Every completed, verified commit (and any `vX.Y.Z` release tag) on `main` must be pushed via `git push origin main --follow-tags`. Never force-push `main`.
- **Short-lived feature branches**: Create a branch from `main` for larger work (`feat/<scope>`, `fix/<scope>`, `refactor/<scope>`, `docs/<scope>`, `test/<scope>`, `chore/<scope>`).

### Conventional Commits
All commits MUST follow [Conventional Commits](https://www.conventionalcommits.org/):

```text
<type>(<scope>): <imperative summary>
```

- **Types**: `feat`, `fix`, `perf`, `refactor`, `test`, `docs`, `chore`, `build`, `ci`
- **Recommended scopes**: `core`, `config`, `classes`, `combat`, `director`, `economy`, `shop`, `hud`, `admin`, `addons`, `bosses`, `lasers`, `zones`, `native`, `ci`, `release`, `gitops`, `tests`, `docs`

### Local Git Hooks
Enable the repository's shared pre-commit hook (already configured):

```bash
git config core.hooksPath .githooks
```

`.githooks/pre-commit` runs `scripts/gitops-check.sh --staged --skip-build` (blocks binaries/forbidden paths, validates `VERSION` SemVer `X.Y.Z`, `configs/**/*.json`, shell syntax via `bash -n` + shellcheck, ES-module JS syntax under `native/scripts/`, and Python `ast.parse`), and runs `scripts/build-native.sh` when `native/CMakeLists.txt`, `native/src/**/*.{cpp,cc,c,h,hpp}`, or `VERSION` are staged.

---

## 3. Declarative Build → Check → Deploy → Verify → Push Loop

### Step 1: Build (`scripts/build-native.sh`)
Compiles `native/src/*.cpp` + static QuickJS-ng into `build/native/reze_mm_i386.so`:

```bash
./scripts/build-native.sh              # Configure & build RelWithDebInfo into build/native/
./scripts/build-native.sh --clean      # Clean build/native/ first
./scripts/build-native.sh --release    # Configure CMAKE_BUILD_TYPE=Release
```

On macOS/Apple Silicon, use the repository wrapper for functional development:

```bash
./scripts/mac-dev.sh setup
./scripts/mac-dev.sh test
./scripts/mac-dev.sh server
./scripts/mac-dev.sh shutdown
```

`mac-dev.sh` cross-compiles in an ARM64 Docker container, verifies a Git source-tree
fingerprint, transfers the i386 `.so` into an isolated accelerated x86_64 Lima
Docker volume, and runs the repository-owned tests/server without changing the
global Docker context. Stage new sources or set `REZE_MAC_INCLUDE_UNTRACKED=1`.
`REZE_BUILD_JOBS` controls cross-build parallelism.

The accelerated guest is not authoritative for release timing. Before certifying a
release, run `./scripts/docker.sh --include-untracked verify` on a native x86_64
Linux Docker host. These container workflows copy Git-indexed source into dedicated
named volumes; they never mount or deploy to the host runtime by default and publish
ports only through the explicit server command. See
[Apple Silicon development](OPERATIONS.md#apple-silicon-development) and
[container operations](OPERATIONS.md#linux-development-container).

### Step 2: Hygiene & Static Checks (`scripts/gitops-check.sh`)
Validates repository invariants before deploying, committing, or pushing:

```bash
./scripts/gitops-check.sh              # Full audit: binaries, SemVer VERSION, JSON, bash -n/shellcheck, JS, Python, native C++20 build
./scripts/gitops-check.sh --skip-build # Skip native compilation step
./scripts/gitops-check.sh --staged     # Audit staged changes only
```

### Step 3: Declarative Deploy (`scripts/deploy.sh`)
Reconciles `hlds/cstrike/addons/{reze,amxmodx}/` from Git + `build/`:

```bash
./scripts/deploy.sh --build-native --clean # Build native + reconcile addons/reze/ & prune stale artifacts
./scripts/deploy.sh --clean                # Reconcile JS/JSON changes & prune stale artifacts
./scripts/deploy.sh --dry-run --clean      # Preview exact changes without modifying hlds/
```

### Step 4: Automated Server Verification (Isolated Port `27099`)
After deploying, verify on live isolated ReHLDS instances using `tests/run_server_test.sh`:

```bash
FASTDL=0 ./tests/run_server_test.sh tests/reze_native_standalone.scenario
FASTDL=0 ./tests/run_server_test.sh tests/reze_native_jurassicpark4.scenario
FASTDL=0 ./tests/run_server_test.sh tests/reze_native_phase_a.scenario
```

Verify zero `[REZE_NATIVE_TEST] FAIL` markers and zero uncaught `[ReZE-JS ERROR]` exceptions.

### Step 5: GitLab CI & Releases (`.gitlab-ci.yml`)
`.gitlab-ci.yml` runs on GitLab free tier (`interruptible: true`, `workflow` dedup):
1. `lint` (`gitops-hygiene`): runs `./scripts/gitops-check.sh --skip-build`.
2. `build` (`build-native-i386`): fetches SDKs (cached by `scripts/fetch-sdk.sh`), builds `build/native/reze_mm_i386.so`, and packages `reze-native-<ref>.tar.gz` + `SHA256SUMS.txt`; on `vX.Y.Z` tags it also uploads them to the project's Generic Package Registry. Heavy build, smoke-test, and image-publication jobs run for tags or production input changes (`VERSION`, `native/`, runtime `configs/`, `start.sh`, and production build/install/Docker/Web/FastDL scripts). Docs-only and CI-only commits skip the native build, package smoke test, and image publication cleanly.
3. `secret-detection` (`secret_detection`): includes GitLab's `Security/Secret-Detection.gitlab-ci.yml` template.
4. `release` (`release-gitlab`): runs automatically on `vX.Y.Z` tags via `registry.gitlab.com/gitlab-org/cli:latest` and publishes the release + asset download links under GitLab's **Deploy → Releases** tab.

---

## 4. Rollback & Drift Recovery

Because `hlds/` ReZE artifacts are derived from Git:

```bash
# Revert to a known-good commit or tag
git checkout v0.0.1

# Rebuild cleanly and reconcile runtime state
./scripts/deploy.sh --build-native --clean
```

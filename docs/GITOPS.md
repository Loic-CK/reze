# ReZE GitOps & Infrastructure Guide

This document defines the source-of-truth repository structure, SemVer versioning, branching/commit conventions, CI pipeline, and declarative build/deploy/verification workflow for **ReZE** (CS 1.6 Zombie Escape engine). The **production stack is ReZE Native** — ReHLDS + ReGameDLL_CS + Metamod-R + `reze_mm_i386.so` (C++20 Metamod plugin hosting a QuickJS-ng ES2023 VM) — running standalone or with AMX Mod X 1.10 in parallel for third-party `.amxx` plugins.

---

## 1. Source of Truth vs. Runtime Server

ReZE enforces a strict boundary between **Git-tracked source code** and the **untracked live HLDS runtime**:

| Tracked in Git (Declarative Desired State) | Ignored in Git (Ephemeral / Runtime State) |
| --- | --- |
| `VERSION` — Single source of truth for stable or prerelease SemVer | `hlds/` — Live HLDS/ReHLDS/AMXX binaries, maps, logs, vaults |
| `AGENTS.md` — Mandatory project rules (GitOps, SemVer `X.Y.Z`, push policy) | `steamcmd/` — SteamCMD installation |
| `cloudbuild*.yaml`, `.gitlab-ci.yml` — GCP Cloud Build CI/CD (`cloudbuild.yaml`, `cloudbuild.release.yaml`, `cloudbuild.ci-builder.yaml`); GitLab shared runners disabled | `sdk/` — External SDK headers incl. `sdk/quickjs-ng/` (fetched by `scripts/fetch-sdk.sh`) |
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

## 2. SemVer Versioning, Branching & Push Workflow

### Stable and prerelease SemVer

- Root `VERSION` holds strict `X.Y.Z`, `X.Y.Z-beta.N`, or `X.Y.Z-rc.N`;
  numeric identifiers cannot contain leading zeroes.
- `native/CMakeLists.txt` validates this grammar and defines `REZE_VERSION` for
  `reze::kNativeVersion` (`reze.server.version` and `meta list`).
- Stable tags update `server:latest`. Beta and RC tags update only `server:beta`
  or `server:rc`; they never advance `:latest`.
- **Batched, explicit releases**: Routine runtime, config, script, docs, and CI commits push to `main` without bumping `VERSION` or cutting a release tag; notable changes accumulate under `## [Unreleased]` in `CHANGELOG.md`. Releases (`CHANGELOG.md` promotion, `VERSION` bump, `reze_mm_i386.so` rebuild, and annotated tag `git tag -a vX.Y.Z -m "Release vX.Y.Z"`) are cut intentionally in batches (weekly, milestone, or urgent hotfix) when explicitly requested by the maintainer.
- **Release prompt cadence**: The coding agent should ask after roughly four
  substantial user-visible or operational commits, or after one cross-cutting
  milestone, whether the maintainer wants a release. Ordinary commits must never
  create, bump, tag, or publish one automatically.
- **Release delivery**: Stable, beta, and RC tags all publish through
  `cloudbuild.release.yaml` via the `reze-release-tag` trigger; branch CI
  (`cloudbuild.yaml`) remains secretless verification only.

### Branch Strategy & Remote Push
- **Remote `origin`**: `git@gitlab.com:LoicCK/reze.git`.
- **`main`**: Always green, buildable with zero warnings, and passing `scripts/gitops-check.sh` and port-`27099` HLDS tests.
- **Mandatory push**: Every completed, verified routine commit on `main` must be pushed via `git push origin main`. Explicit `vX.Y.Z` release cuts push both branch and tag via `git push origin main --follow-tags`. Never force-push `main`.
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

`.githooks/pre-commit` automatically regenerates and stages `docs/reze-api.json`
and `docs/REZE_API.md` via `scripts/generate_reze_api.py` whenever ReZE QuickJS
API inputs (or those generated docs) are staged, failing fast if unstaged or
untracked edits exist in those API inputs so generated docs never mix
uncommitted changes. It then runs `scripts/gitops-check.sh --staged --skip-build`
(blocks binaries/forbidden paths, validates stable/beta/RC `VERSION`,
`configs/**/*.json`, shell syntax via `bash -n` + shellcheck, ES-module JS
syntax under `native/scripts/`, and Python `ast.parse`), and runs
`scripts/build-native.sh` when `native/CMakeLists.txt`,
`native/src/**/*.{cpp,cc,c,h,hpp}`, or `VERSION` are staged.
`.githooks/pre-push` rejects invalid or lightweight release tags and requires a
`VERSION` change to be pushed with the matching annotated tag. Tags are never
created by the hook.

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

### Step 5: GCP Cloud Build CI & GitLab Releases (`cloudbuild*.yaml`)
CI runs on **Google Cloud Build** (Always Free `e2-standard-2` pool, 2,500 build-minutes/month; GitLab shared runners are disabled in `.gitlab-ci.yml` via `workflow: rules: - when: never`). See [GCP_CI.md](GCP_CI.md) for setup:
1. **Branch / MR CI (`cloudbuild.yaml`)**: uses pre-baked `ci-lint:bookworm`
   and `ci-native:bullseye` images (with pre-fetched `/opt/reze-sdk`) to run
   `gitops-check.sh --skip-build` + `unittest` in parallel with
   `scripts/ci/build-and-package.sh` + `scripts/ci/package-smoke.sh` (zero
   secrets required). Skips native builds on docs/CI-only commits while still
   running hygiene and unit checks.
2. **Release CI (`cloudbuild.release.yaml`, on stable/beta/rc tags)**: runs
   hygiene, i386 glibc-2.31 build, asset download
   (`reze-assets-1.0.0.tar.gz`), and tarball smoke test; uploads release
   artifacts to GitLab's Generic Package Registry; builds and pushes the
   immutable `server:<tag>` plus the matching channel (`:latest`, `:beta`, or
   `:rc`); and creates/updates the GitLab Release under **Deploy → Releases**.
3. **CI builder image refresh (`cloudbuild.ci-builder.yaml`)**: rebuilds `ci-lint:bookworm` and `ci-native:bullseye` only when `scripts/docker/ci-builder.Dockerfile` or `scripts/fetch-sdk.sh` changes.

---

## 4. Rollback & Drift Recovery

Because `hlds/` ReZE artifacts are derived from Git:

```bash
# Revert to a known-good commit or tag
git checkout v0.0.1

# Rebuild cleanly and reconcile runtime state
./scripts/deploy.sh --build-native --clean
```

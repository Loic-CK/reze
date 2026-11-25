# ReZE GitOps & Infrastructure Guide

This document defines the source-of-truth repository structure, branching/commit conventions, and declarative build/deploy/verification workflow for **ReZE** (CS 1.6 Zombie Escape engine). The **primary production stack is ReZE Native v2** — ReHLDS + ReGameDLL_CS + Metamod-R + `reze_mm_i386.so` (C++20 Metamod plugin hosting a QuickJS-ng ES2023 VM) — running 100% standalone (zero AMXX) or with AMX Mod X 1.10 + ReAPI 5.29 in parallel for third-party `.amxx` plugins. The **legacy AMXX build/rollback path** (`legacy/amxx/**/*.sma`) is kept and documented in section 3.5/4.

---

## 1. Source of Truth vs. Runtime Server

ReZE enforces a strict boundary between **Git-tracked source code** and the **untracked live HLDS runtime**:

| Tracked in Git (Declarative Desired State) | Ignored in Git (Ephemeral / Runtime State) |
| --- | --- |
| `native/CMakeLists.txt`, `native/src/` — Native v2 C++20 engine (`plugin.cpp`, `reapi_bridge.cpp`, `js_host.cpp`, `js_bindings.cpp`, `bsp_parser.cpp`, `engine_api.h`) | `hlds/` — Live HLDS/ReHLDS/AMXX binaries, maps, logs, vaults |
| `native/scripts/` — Hot-reloadable ES2023 game logic (`main.js`, `core/`, `modules/`, `addons/`, `tests/`, `types/reze.d.ts`) | `steamcmd/` — SteamCMD installation |
| `configs/reze/` — Cascading JSON game configs (`core.json`, `classes.json`, `weapons.json`, `items.json`, `maps/`, `maps/prefixes/`) | `sdk/` — External SDK headers incl. `sdk/quickjs-ng/` (fetched by `scripts/fetch-sdk.sh`) |
| `configs/plugins-metamod-coexistence.ini`, `configs/plugins-metamod-native.ini` — Metamod-R plugin templates (production parallel / zero-AMXX) | `build/` — Compiled artifacts (`build/plugins/*.amxx`, `build/native/reze_mm_i386.so`) |
| `configs/plugins-reze.ini` — Legacy AMXX ReZE manifest (RETIRED, all commented) | `*.amxx`, `*.so`, `*.bsp`, `*.wad`, `*.mdl`, `*.log`, `*.vault` |
| `legacy/amxx/include/`, `legacy/amxx/{core,modules,addons,tests}/` — Legacy Pawn sources (`.sma`/`.inc`, rollback only) | |
| `data/lang/` — Multilingual dictionaries (`reze.txt`) | |
| `scripts/` — GitOps build, deploy, and validation scripts (`build.sh`, `build-native.sh`, `deploy.sh`, `gitops-check.sh`, `fastdl.*`, `fetch-sdk.sh`) | |
| `tests/` — Automated HLDS test harness & scenarios (`run_server_test.sh` + `*.scenario`) | |
| `.githooks/` — Shared Git pre-commit guardrails | |
| `docs/`, `README.md`, `compile.sh`, `start.sh`, `update.sh` | |

**Rule:** Never edit files directly inside `hlds/cstrike/addons/{reze,amxmodx}/`. Edit the tracked source in Git, build, and reconcile `hlds/` with `./scripts/deploy.sh`.

---

## 2. Branching & Commit Workflow

### Branch Strategy
- **`main`**: Always green, buildable with zero warnings, and passing `scripts/gitops-check.sh` and server tests.
- **Short-lived feature branches**: Create a branch from `main` for every cohesive change:
  - `feat/<scope>` — New engine module, feature, or showcase addon (e.g., `feat/core-state-machine`, `feat/combat-knockback`)
  - `fix/<scope>` — Bug fix or regression patch (e.g., `fix/classes-model-throttle`)
  - `refactor/<scope>` — Internal restructuring without behavior change
  - `docs/<scope>` — Architecture, SDK, or operational docs
  - `test/<scope>` — Self-tests, scenario scripts, harness improvements
  - `chore/<scope>` — Tooling, GitOps scripts, config hygiene
- **Parallel development with worktrees**:
  ```bash
  git worktree add ../CS-Server-feat-combat -b feat/combat main
  ```
  Each worktree shares the repository history cleanly; merge back to `main` via fast-forward or squash/merge commit once verified.

### Conventional Commits
All commits MUST follow [Conventional Commits](https://www.conventionalcommits.org/):

```text
<type>(<scope>): <imperative summary>
```

- **Types**: `feat`, `fix`, `perf`, `refactor`, `test`, `docs`, `chore`, `build`, `ci`
- **Recommended scopes**: `core`, `config`, `classes`, `combat`, `director`, `economy`, `shop`, `hud`, `admin`, `addons`, `sdk`, `gitops`, `tests`, `docs`
- **Examples**:
  - `chore(gitops): initialize repo skeleton, build/deploy scripts, and guardrails`
  - `feat(sdk): add ReZE public headers and architecture specification`
  - `feat(core): implement state machine, forwards, and unified scheduler`
  - `perf(director): replace AddToFullPack semiclip with ReAPI solid flags`

### Local Git Hooks
Enable the repository's shared pre-commit hook (already configured on initialization):

```bash
git config core.hooksPath .githooks
```

`.githooks/pre-commit` runs `scripts/gitops-check.sh --staged --skip-build` (blocks binaries/forbidden paths, validates `configs/**/*.json`, shell syntax via `bash -n` + shellcheck, ES-module JS syntax under `native/scripts/`, Python `ast.parse`, and the `configs/plugins-reze.ini` manifest cross-check), and additionally runs `scripts/build.sh` when `legacy/amxx/**/*.sma|.inc` files are staged and `scripts/build-native.sh` when `native/CMakeLists.txt` or `native/src/**/*.{cpp,h}` files are staged.

---

## 3. Declarative Build → Check → Deploy → Verify Loop

### Step 1: Build (`scripts/build.sh`)
Compiles all `.sma` files under `legacy/amxx/` with `-i legacy/amxx/include` and `-i hlds/cstrike/addons/amxmodx/scripting/include` into `build/plugins/`:

```bash
./scripts/build.sh                     # Compile all legacy/amxx/**/*.sma (-d2, fail on warnings/errors)
./scripts/build.sh --clean             # Clean build/plugins/ first
./scripts/build.sh reze_core           # Compile a single plugin by name or path
./scripts/build.sh --release           # Compile with -d1
```

- Automatically sets `LD_LIBRARY_PATH` so `amxxpc` finds `amxxpc32.so`.
- Fails on **both compiler errors and warnings** (zero-warning policy) and removes failed output binaries.
- Detects duplicate plugin basenames across `legacy/amxx/` subdirectories.

### Step 2: Hygiene & Static Checks (`scripts/gitops-check.sh`)
Validates repository invariants before deploying or committing:

```bash
./scripts/gitops-check.sh              # Full audit: binaries, JSON, bash -n/shellcheck, manifest, build
./scripts/gitops-check.sh --skip-build # Skip compilation step
./scripts/gitops-check.sh --staged     # Audit staged changes only
```

### Step 3: Declarative Deploy (`scripts/deploy.sh`)
Reconciles `hlds/cstrike/addons/amxmodx/` from Git + `build/`:

```bash
./scripts/deploy.sh --build --clean    # Build + reconcile + prune stale reze_* artifacts
./scripts/deploy.sh --dry-run --clean  # Preview exact changes without touching hlds/
```

What `scripts/deploy.sh` reconciles:
1. `build/plugins/reze_*.amxx` → `hlds/cstrike/addons/amxmodx/plugins/`
2. `configs/reze/` → `hlds/cstrike/addons/amxmodx/configs/reze/` (excluding `.gitkeep`)
3. `configs/plugins-reze.ini` → `hlds/cstrike/addons/amxmodx/configs/plugins-reze.ini`
   - AMX Mod X 1.10 automatically discovers and loads `configs/plugins-*.ini` after `plugins.ini`.
   - Base `hlds/cstrike/addons/amxmodx/configs/plugins.ini` is **never modified** by ReZE deployment.
   - Before deploying `plugins-reze.ini`, `deploy.sh` verifies every enabled `reze_*.amxx` exists in `build/plugins/`.
4. `data/lang/reze.txt` (and `reze_*.txt`) → `hlds/cstrike/addons/amxmodx/data/lang/`
5. With `--clean`, removes stale `reze_*` plugins, deleted `configs/reze/` files, and obsolete `reze*.txt` lang files without touching stock AMXX files.

### Step 4: Automated Server Verification
After deploying, verify on a live non-interactive ReHLDS test instance using the QA harness:

```bash
./tests/run_server_test.sh tests/smoke.scenario
```

Verify zero AMXX runtime errors, zero `bad load` plugins, and no `amx_perflog_ms` spikes above budget (`< 1.0 ms`).

---

## 4. Rollback & Drift Recovery

Because `hlds/` ReZE artifacts are purely derived from Git:

```bash
# Revert to a known-good commit or tag
git checkout <commit-or-branch>

# Rebuild cleanly and reconcile runtime state (removes any artifacts from the rolled-back commit)
./scripts/build.sh --clean
./scripts/deploy.sh --clean
```

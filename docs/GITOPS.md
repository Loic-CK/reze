# ReZE GitOps & Infrastructure Guide

This document defines the source-of-truth repository structure, branching/commit conventions, and declarative build/deploy/verification workflow for **ReZE** (CS 1.6 Zombie Escape engine on ReHLDS + ReGameDLL + AMX Mod X 1.10 + ReAPI 5.29).

---

## 1. Source of Truth vs. Runtime Server

ReZE enforces a strict boundary between **Git-tracked source code** and the **untracked live HLDS runtime**:

| Tracked in Git (Declarative Desired State) | Ignored in Git (Ephemeral / Runtime State) |
| --- | --- |
| `legacy/amxx/include/` — Public ReZE SDK headers (`.inc`) | `hlds/` — Live HLDS/ReHLDS/AMXX binaries, maps, logs, vaults |
| `legacy/amxx/core/`, `legacy/amxx/modules/`, `legacy/amxx/addons/`, `legacy/amxx/tests/` — Pawn plugins (`.sma`) | `steamcmd/` — SteamCMD installation |
| `configs/reze/` — Cascading JSON configs (`core.json`, `maps/prefixes/`, `maps/`) | `sdk/` — External HLSDK/CSSDK reference headers |
| `configs/plugins-reze.ini` — Declarative ReZE plugin load order | `build/` — Compiled `.amxx` artifacts |
| `data/lang/` — Multilingual dictionaries (`reze.txt`) | `*.amxx`, `*.so`, `*.bsp`, `*.wad`, `*.mdl`, `*.log`, `*.vault` |
| `scripts/` — GitOps build, deploy, and validation scripts | |
| `tests/` — Automated HLDS test harness & scenarios | |
| `.githooks/` — Shared Git pre-commit guardrails | |
| `docs/`, `README.md`, `compile.sh`, `start.sh`, `update.sh` | |

**Rule:** Never edit files directly inside `hlds/cstrike/addons/amxmodx/` for ReZE. Edit the tracked source in Git, build into `build/plugins/`, and reconcile `hlds/` with `./scripts/deploy.sh`.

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

`.githooks/pre-commit` automatically blocks committing binaries/forbidden paths, validates `configs/**/*.json`, checks shell syntax (`bash -n`), and runs `scripts/build.sh` whenever `legacy/amxx/**/*.sma` or `legacy/amxx/**/*.inc` files are staged.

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

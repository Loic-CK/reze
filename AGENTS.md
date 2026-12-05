# ReZE Project Rules — Mandatory GitOps, SemVer & Push Workflow

Every agent and contributor operating in this repository MUST follow the ReZE GitOps workflow defined in [docs/GITOPS.md](docs/GITOPS.md) and [README.md](README.md).

## 1. Source of Truth vs. Runtime Boundary

- **NEVER edit files inside `hlds/`, `build/`, `sdk/`, or `steamcmd/` directly.** Those directories are gitignored runtime/artifact/vendor state.
- **ONLY edit Git-tracked sources:** `native/`, `configs/`, `scripts/`, `tests/`, `docs/`, `VERSION`, `AGENTS.md`, `README.md`, `start.sh`, `update.sh`, `.gitlab-ci.yml`, `cloudbuild*.yaml`, `.githooks/`.
- Reconcile `hlds/` exclusively via `./scripts/deploy.sh`:
  - After C++ edits (`native/CMakeLists.txt`, `native/src/*`) or `VERSION` bumps: `./scripts/deploy.sh --build-native --clean`
  - After JS or JSON config edits only (if `VERSION` did not bump): `./scripts/deploy.sh --clean`

## 2. Versioning & Naming Policy (SemVer `X.Y.Z`)

- **Strict `X.Y.Z` SemVer (`MAJOR.MINOR.PATCH`) starting from `0.0.1`**:
  - Root [`VERSION`](VERSION) is the single source of truth (no `v` prefix, no pre-release suffix on `main`). `native/CMakeLists.txt` reads `VERSION` at configure time and injects `REZE_VERSION` into `reze_mm_i386.so` (`reze.server.version` and `meta list`).
- **Batched, User-Triggered Releases Only**:
  - **Routine commits (all code, gameplay, config, script, test, docs, and CI tasks)**: Do **NOT** bump `VERSION`, do **NOT** cut a `vX.Y.Z` tag, and do **NOT** rebuild `reze_mm_i386.so` unless `native/CMakeLists.txt` or `native/src/*` changed. Record notable changes under `## [Unreleased]` in [`CHANGELOG.md`](CHANGELOG.md) and push directly to `main`.
  - **Explicit release cuts (only when requested by the user — e.g., weekly, milestone, or urgent hotfix)**: Choose the SemVer bump based on all accumulated `## [Unreleased]` changes since the previous tag:
    - **MAJOR (`X+1.0.0` — Version / Breaking Release)**: Breaking changes to the `reze` JS SDK (`native/scripts/types/reze.d.ts`), config schemas (`configs/reze/*.json`), or native ABI, or an explicit stability milestone.
    - **MINOR (`X.Y+1.0` — Release / Feature)**: Backward-compatible new features, addons, gameplay systems, editor/boss/zone capabilities, or engine primitives (`feat(...)`).
    - **PATCH (`X.Y.Z+1` — Patch)**: Bug fixes, security fixes, balance/tuning adjustments, performance improvements, or internal refactors (`fix(...)`, `perf(...)`, `refactor(...)`).
- **Mandatory Release Steps (Only When Explicitly Cutting a Release)**:
  1. Promote `## [Unreleased]` entries in [`CHANGELOG.md`](CHANGELOG.md) into a dated `## [X.Y.Z] - YYYY-MM-DD` section (leaving an empty `## [Unreleased]` heading above it). Never tag a release while `VERSION` lacks a matching user-readable `CHANGELOG.md` section.
  2. Update [`VERSION`](VERSION) to the new `X.Y.Z`.
  3. Rebuild & deploy with `./scripts/deploy.sh --build-native --clean` so `reze_mm_i386.so` embeds the new `REZE_VERSION`.
  4. Run `./scripts/gitops-check.sh`, unit tests (`python3 -m unittest discover -s tests -p "test_*.py"`), and all 3 isolated port-`27099` HLDS tests.
  5. Commit the release (`chore(release): vX.Y.Z`, never `--no-verify`).
  6. Create an annotated Git tag `git tag -a vX.Y.Z -m "Release vX.Y.Z"`.
  7. Push branch and tag to `origin` via `git push origin main --follow-tags`.
- **Naming policy**: Refer to the engine consistently as **ReZE** or **ReZE Native** — never use `"v2"` branding; track versions strictly via `X.Y.Z`.
- **Mandatory changelog coverage**: Every regular task that changes runtime behavior, gameplay, config, native/JS APIs, scripts, packaging, build/test infrastructure, developer tooling, or user-visible documentation MUST update [`CHANGELOG.md`](CHANGELOG.md) before it is committed. Add the entry under `## [Unreleased]` using `Added`, `Changed`, `Fixed`, `Performance`, `Security`, or `Documentation`; explicit release cuts promote `## [Unreleased]` into `## [X.Y.Z] - YYYY-MM-DD`. Pure typo/rule-only/CI-only edits may be exempt, but agents must state the exemption explicitly in the final handoff.
- Do not rely on `git log` or GitLab release generation to compensate for a missing changelog entry. A release may not be tagged while `VERSION` lacks a corresponding user-readable `CHANGELOG.md` section; inspect and update the changelog as part of every release cut.

## 3. AI Context Budget & Large-File Refactoring

- **Keep hand-authored implementation and test files small.** Target **500-700 lines per file**. A file must not exceed **1,000 lines** unless it is an explicitly listed exception below.
- **No line-count-driven slicing.** Split by cohesive responsibility (API, state, lifecycle, validation, rendering, persistence, tests), preserve existing entrypoints with a small facade, and keep public exports/import paths unchanged.
- Before editing an existing file, check its line count. When a touched file is over **700 lines**, the task must either split it or document in the final handoff why a split is unsafe for that change. A touched file over **1,000 lines** must be split in the same change; do not keep growing it.
- New code must go into focused sibling files rather than extending an already large facade. Prefer one owned subsystem per sub-agent and give concurrent agents non-overlapping file sets.
- Do not hide oversized code in generated bundles, textual `#include` fragments, or barrel facades that merely move the context cost to another file. Extract modules must be independently readable and, where applicable, independently compilable/importable.
- These data/contract files are intentionally exempt from the executable/test-file ceiling; keep their schemas/APIs stable unless the task explicitly requires a breaking change:
  - `configs/reze/rpg.json`
  - `native/scripts/types/reze.d.ts`
  - `native/src/engine_api.h`
- A new exemption requires a short justification in this section of `AGENTS.md`. Never add a blanket exception for an entire directory.
- For refactor-only tasks, use the existing public entrypoint as a compatibility facade and verify export parity, import resolution, behavior-sensitive tests, and the normal GitOps gates before accepting the split.

## 4. macOS Local Development and Native x86_64 Validation

- On Apple Silicon, use `./scripts/mac-dev.sh` for the functional local loop:
  `setup` once, then `test`, `server`, `logs --follow`, `stop`, and `shutdown`.
  It uses an ARM64 i386 cross-compiler for fast local builds and transfers only
  a source-fingerprinted `.so` into an isolated accelerated x86_64 Lima VM.
- `scripts/mac-dev.sh` must never switch the global Docker context. It may use
  scoped `DOCKER_CONTEXT` only, and must reject an existing context/profile that
  does not point to the expected isolated Lima socket or has host mounts.
- Apple Silicon Docker/Rosetta remains valid for compilation and static checks,
  but the default Docker Desktop i386 path executes through QEMU user-mode and is
  **not authoritative for HLDS runtime validation**.
- The accelerated Lima path is functional development, not performance
  certification. It uses an explicit watchdog scale, pins HLDS to one guest
  vCPU, and may apply `EMULATION_TIME_SCALE` only to wall-clock scheduling.
  Correctness assertions remain mandatory; watchdog trips, JS errors, and
  crashes still fail. Default performance warnings must not override explicit
  scenario/CLI limits. Failures must not be retried, suppressed, or reported as
  native.
- For the required HLDS scenarios from macOS, use an explicitly provided x86_64 Linux SSH runner. Configure a dedicated passwordless SSH key (never store or paste its private key); route Cloudflare Access hosts with:

  ```bash
  ssh -i ~/.ssh/reze_copilot_agent -o IdentitiesOnly=yes \
    -o 'ProxyCommand=cloudflared access ssh --hostname %h' \
    <user>@<host>
  ```

- Treat the remote checkout as user-owned. Transfer the verified source to a separate disposable checkout (archive/rsync), initialize/stage it only as needed by the repository Docker scripts, and do not reset, clean, branch-switch, commit, tag, or push the user's existing checkout.
- When creating a transfer archive on macOS, always suppress AppleDouble
  metadata: use `git ls-files -z | COPYFILE_DISABLE=1 tar --disable-copyfile
  --null -T - -czf <archive>` (or rsync with `._*` excluded). Before staging or
  running checks on the remote checkout, verify with `find . -name '._*' -print`
  and remove every AppleDouble file found; never initialize or commit one of
  these `._*` sidecars because it will be detected as binary tracked content.
- Run the repository-owned Linux path on the x86_64 host (`./scripts/docker.sh image` once, then `./scripts/docker.sh --include-untracked verify`, or the three documented isolated port-`27099` scenarios). Never use or publish live host port `27015`.
- The `mac-dev` Lima/Hybrid Hypervisor guest is the repository-supported local
  functional workflow, but native x86_64 execution is still required to declare
  performance results or the three release HLDS scenarios authoritative.
- If SSH/runner access is unavailable, stop and preserve the worktree/checkpoint; report runtime validation as blocked rather than claiming a passing release.

## 5. Mandatory Build -> Check -> Deploy -> Verify -> Push Loop

**Never leave completed, verified work uncommitted or unpushed.**

- **For routine runtime/code/config/script tasks (no release cut)**:
  1. Update [`CHANGELOG.md`](CHANGELOG.md) under `## [Unreleased]` (do **NOT** bump `VERSION` or create a `vX.Y.Z` tag).
  2. Audit `git diff` for dead code, duplication, and unused imports (Section 8), syntax check JS (`node --input-type=module --check < <file.js>`), deploy (`./scripts/deploy.sh --build-native --clean` if `native/CMakeLists.txt` or `native/src/*` changed, otherwise `./scripts/deploy.sh --clean`), run `./scripts/gitops-check.sh` (or `./scripts/gitops-check.sh --skip-build` if no C++ changed), and run unit tests (`python3 -m unittest discover -s tests -p "test_*.py"`).
  3. Run all 3 isolated HLDS tests on port `27099`:
     - `FASTDL=0 ./tests/run_server_test.sh tests/reze_native_standalone.scenario`
     - `FASTDL=0 ./tests/run_server_test.sh tests/reze_native_jurassicpark4.scenario`
     - `FASTDL=0 ./tests/run_server_test.sh tests/reze_native_phase_a.scenario`
  4. Stage intended files, commit (Conventional Commits, never `--no-verify`), and push `git push origin main`.
- **For explicit release cuts (only when requested by the user)**:
  - Follow the Mandatory Release Steps in Section 2 (`CHANGELOG.md` promotion, `VERSION` bump, `./scripts/deploy.sh --build-native --clean`, `./scripts/gitops-check.sh`, unit tests, all 3 isolated port-`27099` HLDS tests, `chore(release): vX.Y.Z` commit, `git tag -a vX.Y.Z -m "Release vX.Y.Z"`, `git push origin main --follow-tags`).
- **For docs-only / CI-only / rule-only tasks**:
  1. Run `./scripts/gitops-check.sh --skip-build`.
  2. Stage intended files, commit (Conventional Commits, never `--no-verify`), and push `git push origin main` (no `VERSION` bump or release tag).

## 6. Git Identity

- **All commits and tags in this repository MUST use the identity `ReZE Dev <reze-dev@localhost>`** — never a personal or work identity.
- Configure it repository-locally (never `--global`) before committing:

  ```bash
  git config user.name "ReZE Dev"
  git config user.email "reze-dev@localhost"
  ```

- Verify with `git var GIT_AUTHOR_IDENT` and `git var GIT_COMMITTER_IDENT` before committing. If an unpushed commit used a different identity, fix it with `git commit --amend --no-edit --reset-author`; never rewrite already-pushed history.

## 7. Safety & Operations Guardrails

- **Never bind, kill, or restart live server port `27015`** in scripts, commands, or tests. Automated HLDS tests must only use isolated port `27099`.
- **Runtime Reload Guidance**:
  - Whenever `native/src/*` C++ files changed (or `VERSION` was bumped during an explicit release cut), explicitly inform the user that `./start.sh` must be restarted once to load the updated `reze_mm_i386.so`.
  - Whenever only JS/JSON changed (no `VERSION` bump), note that JS/JSON changes hot-reload live immediately via `reze_js_reload` / `reze_reload` with no `./start.sh` restart required.

## 8. Code Hygiene, Deduplication & Dead-Code Prevention

- **Reuse canonical shared modules — never copy-paste helpers or constants:**
  - **JavaScript**: Import shared utilities from `native/scripts/core/utils.js` and engine constants (`FL_*`, `CSW_*`, `IN_*`, `RENDER_FX_*`, etc.) from `native/scripts/core/constants.js`. **NEVER** redefine GoldSrc bitmasks, weapon IDs, or common vector/arg/HUD/player helpers locally inside modules or addons.
  - **C++**: Place shared cross-subsystem helpers in `reze::util::*` (`native/src/engine_api.h`), VM internals in `native/src/js/host_internal.h`, BSP helpers in `native/src/world/bsp_parser_internal.h`, and bridge internals in `native/src/bridge/{plugin,regame}_internal.h`.
  - **Shell & Docker**: Source `scripts/lib/paths.sh` (`resolve_hlds_root`, `resolve_sdk_root`) rather than duplicating path discovery. Generate `server.cfg` exclusively via `scripts/install/_config.py` (`install_assets.py configure-cstrike`) — never maintain divergent config templates across installers and Docker images.
  - **Web UI CSS**: Keep component and theme overrides in `scripts/web/rpg/*.css`; do not duplicate them in `scripts/web/rpg_tree.css`.
  - When non-trivial logic is needed in 2+ places, extract it into a shared helper in the same change instead of duplicating it.
- **Zero dead code, unused imports, or orphaned leftovers:**
  - Delete unused `import` / `#include` statements, unreachable branches, unused functions/variables, empty placeholder files, and unimplemented stubs in the same commit. Do not leave commented-out code or speculative helpers "for later."
  - When refactoring, replacing, or removing a subsystem, remove superseded files, legacy AMXX/YaPB/pre-refactor shims, pass-through wrappers, and unused Dockerfile stages in the same change unless an explicit external contract requires backward compatibility.
- **Config key discipline (`configs/reze/*.json`):**
  - Every config key MUST have an active runtime reader (or an explicit `_doc_*` / `_legacy` annotation).
  - Each setting must live at **one** canonical config path — never add keys that are silently shadowed by another JSON file or section.
- **Test, lint & documentation parity:**
  - New or updated HLDS scenarios must target the default zero-AMXX standalone stack (`reze_mm_i386.so` + native `reze_bot_quota` bots) unless explicitly testing AMXX coexistence.
  - Ensure any newly added subdirectories under `scripts/`, `native/scripts/`, or `tests/` are checked by `./scripts/gitops-check.sh`.
  - Update affected `docs/` in the same change when moving/removing files or subsystems; avoid brittle hard-coded line numbers in docs, and remove retired checklists or redirect stubs instead of leaving them stale.
- **Mandatory pre-commit self-audit:** Before committing, inspect `git diff` specifically for duplicated helpers/constants, unused imports/variables, shadowed/unread config keys, leftover shims, and stale doc references.

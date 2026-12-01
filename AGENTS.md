# ReZE Project Rules — Mandatory GitOps, SemVer & Push Workflow

Every agent and contributor operating in this repository MUST follow the ReZE GitOps workflow defined in [docs/GITOPS.md](docs/GITOPS.md) and [README.md](README.md).

## 1. Source of Truth vs. Runtime Boundary

- **NEVER edit files inside `hlds/`, `build/`, `sdk/`, or `steamcmd/` directly.** Those directories are gitignored runtime/artifact/vendor state.
- **ONLY edit Git-tracked sources:** `native/`, `configs/`, `scripts/`, `tests/`, `docs/`, `VERSION`, `AGENTS.md`, `README.md`, `start.sh`, `update.sh`, `.gitlab-ci.yml`, `.githooks/`.
- Reconcile `hlds/` exclusively via `./scripts/deploy.sh`:
  - After C++ edits (`native/CMakeLists.txt`, `native/src/*`) or `VERSION` bumps: `./scripts/deploy.sh --build-native --clean`
  - After JS or JSON config edits only (if `VERSION` did not bump): `./scripts/deploy.sh --clean`

## 2. Versioning & Naming Policy (SemVer `X.Y.Z`)

- **Strict `X.Y.Z` SemVer (`MAJOR.MINOR.PATCH`) starting from `0.0.1`**:
  - Root [`VERSION`](VERSION) is the single source of truth (no `v` prefix, no pre-release suffix on `main`). `native/CMakeLists.txt` reads `VERSION` at configure time and injects `REZE_VERSION` into `reze_mm_i386.so` (`reze.server.version` and `meta list`).
- **When to Bump vs. Skip Bump**:
  - **Shippable runtime/product changes (`native/`, `configs/`, `scripts/`, `start.sh`)**: The agent **MUST autonomously decide** and apply the SemVer bump in [`VERSION`](VERSION) before committing and pushing:
    - **MAJOR (`X+1.0.0` — Version / Breaking Release)**: Breaking changes to the `reze` JS SDK (`native/scripts/types/reze.d.ts`), config schemas (`configs/reze/*.json`), or native ABI, or an explicit `1.0.0` stability milestone.
    - **MINOR (`X.Y+1.0` — Release / Feature)**: Backward-compatible new features, addons, gameplay systems, editor/boss/zone capabilities, or engine primitives (`feat(...)`).
    - **PATCH (`X.Y.Z+1` — Patch)**: Bug fixes, balance/tuning adjustments, performance improvements, or internal refactors (`fix(...)`, `perf(...)`, `refactor(...)`).
  - **Docs-only / CI-only / rule-only changes (`README.md`, `docs/**`, `AGENTS.md`, `.gitlab-ci.yml`)**: Do **NOT** bump `VERSION`, do **NOT** rebuild `reze_mm_i386.so`, and do **NOT** cut a new `vX.Y.Z` release tag — keep GitLab Releases clean and skip heavy CI C++ builds.
- **Mandatory Release Steps Whenever `VERSION` Bumps**:
  1. Update [`VERSION`](VERSION) to the new `X.Y.Z`.
  2. Rebuild & deploy with `./scripts/deploy.sh --build-native --clean` so `reze_mm_i386.so` embeds the new `REZE_VERSION`.
  3. Run `./scripts/gitops-check.sh` and required isolated port-`27099` HLDS tests.
  4. Commit the task changes together with `VERSION` (Conventional Commits, never `--no-verify`).
  5. Create an annotated Git tag `git tag -a vX.Y.Z -m "Release vX.Y.Z"`.
  6. Push branch and tag to `origin` via `git push origin main --follow-tags`.
- **Naming policy**: Refer to the engine consistently as **ReZE** or **ReZE Native** — never use `"v2"` branding; track versions strictly via `X.Y.Z`.
- **Mandatory changelog coverage**: Every task that changes runtime behavior, gameplay, config, native/JS APIs, scripts, packaging, build/test infrastructure, developer tooling, or user-visible documentation MUST update [`CHANGELOG.md`](CHANGELOG.md) before it is committed. Add the entry under `Unreleased` using `Added`, `Changed`, `Fixed`, `Performance`, `Security`, or `Documentation`; move/rename entries into the release section when `VERSION` is bumped. Pure typo/rule-only/CI-only edits may be exempt, but agents must state the exemption explicitly in the final handoff.
- Do not rely on `git log` or GitLab release generation to compensate for a missing changelog entry. A release may not be tagged while `VERSION` lacks a corresponding user-readable `CHANGELOG.md` section; inspect and update the changelog as part of every version bump.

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

## 4. macOS Validation Through Native x86_64 Linux

- Apple Silicon Docker/Rosetta is valid for compilation and static checks, but **is not authoritative for HLDS runtime validation**. i386 Steam/ReHLDS binaries execute through QEMU user-mode and can fail or miss timing bugs that do not reproduce on native x86_64.
- For the required HLDS scenarios from macOS, use an explicitly provided x86_64 Linux SSH runner. Configure a dedicated passwordless SSH key (never store or paste its private key); route Cloudflare Access hosts with:

  ```bash
  ssh -i ~/.ssh/reze_copilot_agent -o IdentitiesOnly=yes \
    -o 'ProxyCommand=cloudflared access ssh --hostname %h' \
    <user>@<host>
  ```

- Treat the remote checkout as user-owned. Transfer the verified source to a separate disposable checkout (archive/rsync), initialize/stage it only as needed by the repository Docker scripts, and do not reset, clean, branch-switch, commit, tag, or push the user's existing checkout.
- Run the repository-owned Linux path on the x86_64 host (`./scripts/docker.sh image` once, then `./scripts/docker.sh --include-untracked verify`, or the three documented isolated port-`27099` scenarios). Never use or publish live host port `27015`.
- A Colima/Lima full-system x86_64 VM is only an experimental fallback: document QEMU timing skew and do not use it as the final authority. Native x86_64 execution is required to declare the three HLDS scenarios passed.
- If SSH/runner access is unavailable, stop and preserve the worktree/checkpoint; report runtime validation as blocked rather than claiming a passing release.

## 5. Mandatory Build -> Check -> Deploy -> Verify -> Tag -> Push Loop

**Never leave completed, verified work uncommitted or unpushed.**

- **For shippable runtime/code/config/script tasks**:
  1. Bump `VERSION` (`X.Y.Z`) autonomously per Section 2.
  2. Syntax check JS (`node --input-type=module --check < <file.js>`), deploy (`./scripts/deploy.sh --build-native --clean`), and run `./scripts/gitops-check.sh`.
  3. Run all 3 isolated HLDS tests on port `27099`:
     - `FASTDL=0 ./tests/run_server_test.sh tests/reze_native_standalone.scenario`
     - `FASTDL=0 ./tests/run_server_test.sh tests/reze_native_jurassicpark4.scenario`
     - `FASTDL=0 ./tests/run_server_test.sh tests/reze_native_phase_a.scenario`
  4. Stage intended files, commit (Conventional Commits, never `--no-verify`), tag `vX.Y.Z`, and push `git push origin main --follow-tags`.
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
  - Whenever `native/src/*` C++ files changed, explicitly inform the user that `./start.sh` must be restarted once to load the updated `reze_mm_i386.so`.
  - Whenever only JS/JSON changed alongside a `VERSION` bump, note that JS/JSON changes hot-reload live immediately via `reze_js_reload` / `reze_reload`, while restarting `./start.sh` loads the updated `VERSION` string in `reze_mm_i386.so`.

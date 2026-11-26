# ReZE Project Rules — Mandatory GitOps, SemVer & Push Workflow

Every agent and contributor operating in this repository MUST follow the ReZE GitOps workflow defined in [docs/GITOPS.md](docs/GITOPS.md) and [README.md](README.md).

## 1. Source of Truth vs. Runtime Boundary

- **NEVER edit files inside `hlds/`, `build/`, `sdk/`, or `steamcmd/` directly.** Those directories are gitignored runtime/artifact/vendor state.
- **ONLY edit Git-tracked sources:** `native/`, `configs/`, `scripts/`, `tests/`, `docs/`, `data/`, `VERSION`, `AGENTS.md`, `README.md`, `compile.sh`, `start.sh`, `update.sh`, `.gitlab-ci.yml`, `.githooks/`.
- Reconcile `hlds/` exclusively via `./scripts/deploy.sh`:
  - After C++ edits (`native/CMakeLists.txt`, `native/src/*`) or `VERSION` bumps: `./scripts/deploy.sh --build-native --clean`
  - After JS or JSON config edits only (if `VERSION` did not bump): `./scripts/deploy.sh --clean`

## 2. Versioning & Naming Policy (SemVer `X.Y.Z`)

- **Strict `X.Y.Z` SemVer (`MAJOR.MINOR.PATCH`) starting from `0.0.1`**:
  - Root [`VERSION`](VERSION) is the single source of truth (no `v` prefix, no pre-release suffix on `main`). `native/CMakeLists.txt` reads `VERSION` at configure time and injects `REZE_VERSION` into `reze_mm_i386.so` (`reze.server.version` and `meta list`).
- **Mandatory Agent-Owned Version Decisions**:
  - On **every completed task**, before committing and pushing, the agent **MUST autonomously decide** and apply the appropriate SemVer bump in [`VERSION`](VERSION) without waiting to be asked:
    - **MAJOR (`X+1.0.0` — Version / Breaking Release)**: Breaking changes to the `reze` JS SDK (`native/scripts/types/reze.d.ts`), config schemas (`configs/reze/*.json`), or native ABI, or an explicit `1.0.0` stability milestone.
    - **MINOR (`X.Y+1.0` — Release / Feature)**: Backward-compatible new features, addons, gameplay systems, editor/boss/zone capabilities, or engine primitives (`feat(...)`).
    - **PATCH (`X.Y.Z+1` — Patch)**: Bug fixes, balance/tuning adjustments, performance improvements, internal refactors, tests, CI, or documentation updates (`fix(...)`, `perf(...)`, `refactor(...)`, `test(...)`, `ci(...)`, `docs(...)`, `chore(...)`).
  - **Mandatory Release Steps on Every Bump**:
    1. Update [`VERSION`](VERSION) to the new `X.Y.Z`.
    2. Rebuild & deploy with `./scripts/deploy.sh --build-native --clean` so `reze_mm_i386.so` embeds the new `REZE_VERSION`.
    3. Run `./scripts/gitops-check.sh` and required isolated HLDS tests.
    4. Commit the task changes together with the updated `VERSION` (Conventional Commits, never `--no-verify`).
    5. Create an annotated Git tag `git tag -a vX.Y.Z -m "Release vX.Y.Z"`.
    6. Push branch and tag to `origin` via `git push origin main --follow-tags`.
- **Naming policy**: Refer to the engine consistently as **ReZE** or **ReZE Native** — never use `"v2"` branding; track versions strictly via `X.Y.Z`.

## 3. Mandatory Build -> Check -> Deploy -> Verify -> Tag -> Push Loop

**Never leave completed, verified work uncommitted or unpushed.** Before finishing any code, config, test, CI, or documentation task:

1. **Bump `VERSION` (`X.Y.Z`)** autonomously per Section 2.
2. **Syntax & Build & Deploy**:
   - JS changes: `node --input-type=module --check < <file.js>`
   - Deploy cleanly: `./scripts/deploy.sh --build-native --clean` (always rebuild native when C++ or `VERSION` changes).
3. **GitOps Hygiene Gate**:
   - Run `./scripts/gitops-check.sh` — must pass 100% (no tracked binaries/forbidden extensions, valid SemVer `VERSION`, valid JSON, valid shell syntax, valid ES-module JS syntax, valid Python AST, clean native C++20 build).
4. **Isolated Live HLDS Verification (Port `27099`)**:
   - When engine, JS gameplay, or config behavior changed (including native `VERSION` rebuilds), run:
     - `FASTDL=0 ./tests/run_server_test.sh tests/reze_native_standalone.scenario`
     - `FASTDL=0 ./tests/run_server_test.sh tests/reze_native_jurassicpark4.scenario`
     - `FASTDL=0 ./tests/run_server_test.sh tests/reze_native_phase_a.scenario`
   - All scenarios must pass with 0 `[REZE_NATIVE_TEST] FAIL` and 0 uncaught `[ReZE-JS ERROR]` exceptions.
5. **Stage, Commit & Tag Locally (Conventional Commits)**:
   - Stage **only** the task's intended tracked files (`git add -- <files>`). Never stage `hlds/`, `build/`, `sdk/`, `*.so`, `*.amxx`, or unrelated untracked files.
   - Commit locally using **Conventional Commits**: `<type>(<scope>): <imperative summary>` (e.g., `feat(bosses): ...`, `fix(classes): ...`, `chore(release): ...`).
   - **Never pass `--no-verify`** — always let `.githooks/pre-commit` run (`core.hooksPath` is `.githooks`).
   - Tag the release: `git tag -a vX.Y.Z -m "Release vX.Y.Z"`.
6. **Mandatory Remote Push (`origin`)**:
   - After local checks and tests pass and changes are committed + tagged on `main`, **push to `origin`** (`git@gitlab.com:LoicCK/reze.git`) via `git push origin main --follow-tags`.
   - **Never force-push (`--force` / `-f`)** to `main`, and never push temporary worker branches.

## 4. Safety & Operations Guardrails

- **Never bind, kill, or restart live server port `27015`** in scripts, commands, or tests. Automated HLDS tests must only use isolated port `27099`.
- **Runtime Reload Guidance**:
  - Whenever `native/src/*` C++ files changed, explicitly inform the user that `./start.sh` must be restarted once to load the updated `reze_mm_i386.so`.
  - Whenever only JS/JSON changed alongside a `VERSION` bump, note that JS/JSON changes hot-reload live immediately via `reze_js_reload` / `reze_reload`, while restarting `./start.sh` loads the updated `VERSION` string in `reze_mm_i386.so`.

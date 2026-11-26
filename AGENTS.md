# ReZE Project Rules — Mandatory GitOps, SemVer & Push Workflow

Every agent and contributor operating in this repository MUST follow the ReZE GitOps workflow defined in [docs/GITOPS.md](docs/GITOPS.md) and [README.md](README.md).

## 1. Source of Truth vs. Runtime Boundary

- **NEVER edit files inside `hlds/`, `build/`, `sdk/`, or `steamcmd/` directly.** Those directories are gitignored runtime/artifact/vendor state.
- **ONLY edit Git-tracked sources:** `native/`, `configs/`, `scripts/`, `tests/`, `docs/`, `data/`, `VERSION`, `AGENTS.md`, `README.md`, `compile.sh`, `start.sh`, `update.sh`, `.gitlab-ci.yml`, `.githooks/`.
- Reconcile `hlds/` exclusively via `./scripts/deploy.sh`:
  - After C++ edits (`native/CMakeLists.txt`, `native/src/*`) or `VERSION` bumps: `./scripts/deploy.sh --build-native --clean`
  - After JS or JSON config edits only: `./scripts/deploy.sh --clean`

## 2. Versioning & Naming Policy (SemVer `X.Y.Z`)

- **Strict `X.Y.Z` SemVer (`MAJOR.MINOR.PATCH`)**:
  - Root [`VERSION`](VERSION) is the single source of truth (no `v` prefix, no pre-release suffix on `main`). `native/CMakeLists.txt` reads `VERSION` at configure time and injects `REZE_VERSION` into `reze_mm_i386.so` (`reze.server.version` and `meta list`).
  - **Bump rules**:
    - `MAJOR` (`X+1.0.0`): breaking JS SDK, config schema, or native ABI changes.
    - `MINOR` (`X.Y+1.0`): backward-compatible features, addons, boss/zone tools, or engine primitives.
    - `PATCH` (`X.Y.Z+1`): bug fixes, performance improvements, docs/CI updates, or internal refactors.
  - When bumping `VERSION`, rebuild with `./scripts/deploy.sh --build-native --clean`, commit the updated `VERSION`, create an annotated tag `git tag -a vX.Y.Z -m "Release vX.Y.Z"`, and push with `--follow-tags`.
- **Naming policy**: Refer to the engine consistently as **ReZE** or **ReZE Native** — never use `"v2"` branding; track versions strictly via `X.Y.Z`.

## 3. Mandatory Build -> Check -> Deploy -> Verify -> Commit -> Push Loop

**Never leave completed, verified work uncommitted or unpushed.** Before finishing any code, config, test, CI, or documentation task:

1. **Syntax & Build & Deploy**:
   - JS changes: `node --input-type=module --check < <file.js>`
   - Deploy cleanly: `./scripts/deploy.sh --build-native --clean` (if C++ or `VERSION` changed) or `./scripts/deploy.sh --clean`.
2. **GitOps Hygiene Gate**:
   - Run `./scripts/gitops-check.sh` — must pass 100% (no tracked binaries/forbidden extensions, valid SemVer `VERSION`, valid JSON, valid shell syntax, valid ES-module JS syntax, valid Python AST, clean native C++20 build).
3. **Isolated Live HLDS Verification (Port `27099`)**:
   - When engine, JS gameplay, or config behavior changed, run:
     - `FASTDL=0 ./tests/run_server_test.sh tests/reze_native_standalone.scenario`
     - `FASTDL=0 ./tests/run_server_test.sh tests/reze_native_jurassicpark4.scenario`
     - `FASTDL=0 ./tests/run_server_test.sh tests/reze_native_phase_a.scenario`
   - All scenarios must pass with 0 `[REZE_NATIVE_TEST] FAIL` and 0 uncaught `[ReZE-JS ERROR]` exceptions.
4. **Stage & Commit Locally (Conventional Commits)**:
   - Stage **only** the task's intended tracked files (`git add -- <files>`). Never stage `hlds/`, `build/`, `sdk/`, `*.so`, `*.amxx`, or unrelated untracked files.
   - Commit locally using **Conventional Commits**: `<type>(<scope>): <imperative summary>` (e.g., `feat(bosses): ...`, `fix(classes): ...`, `chore(release): ...`).
   - **Never pass `--no-verify`** — always let `.githooks/pre-commit` run (`core.hooksPath` is `.githooks`).
5. **Mandatory Remote Push (`origin`)**:
   - After local checks and tests pass and changes are committed on `main`, **push to `origin`** (`git@gitlab.com:LoicCK/reze.git`) via `git push origin main --follow-tags`.
   - **Never force-push (`--force` / `-f`)** to `main`, and never push temporary worker branches.

## 4. Safety & Operations Guardrails

- **Never bind, kill, or restart live server port `27015`** in scripts, commands, or tests. Automated HLDS tests must only use isolated port `27099`.
- **Runtime Reload Guidance**: Whenever `native/src/*` C++ changes or `VERSION` bumps are deployed, explicitly inform the user that `./start.sh` must be restarted once to load the updated `reze_mm_i386.so` (whereas JS/JSON-only edits hot-reload live via `reze_js_reload` / `reze_reload`).

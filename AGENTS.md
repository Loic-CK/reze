# ReZE Project Rules — Mandatory GitOps Workflow

Every agent and contributor operating in this repository MUST follow the ReZE GitOps workflow defined in [docs/GITOPS.md](docs/GITOPS.md) and [README.md](README.md).

## 1. Source of Truth vs. Runtime Boundary

- **NEVER edit files inside `hlds/`, `build/`, `sdk/`, or `steamcmd/` directly.** Those directories are gitignored runtime/artifact/vendor state.
- **ONLY edit Git-tracked sources:** `native/`, `configs/`, `scripts/`, `tests/`, `docs/`, `data/`, `legacy/`, `README.md`, `compile.sh`, `start.sh`, `update.sh`, `.githooks/`.
- Reconcile `hlds/` exclusively via `./scripts/deploy.sh`:
  - After C++ edits (`native/CMakeLists.txt` or `native/src/*`): `./scripts/deploy.sh --build-native --clean`
  - After JS or JSON config edits only: `./scripts/deploy.sh --clean`

## 2. Mandatory Build -> Check -> Deploy -> Verify -> Commit Loop

**Never leave completed, verified work uncommitted in the working tree.** Before finishing any code, config, test, or documentation task:

1. **Syntax & Build & Deploy**:
   - JS changes: `node --input-type=module --check < <file.js>`
   - Deploy cleanly: `./scripts/deploy.sh --build-native --clean` (if C++ changed) or `./scripts/deploy.sh --clean`.
2. **GitOps Hygiene Gate**:
   - Run `./scripts/gitops-check.sh` — must pass 100% (no tracked binaries/forbidden extensions, valid JSON, valid shell syntax, valid ES-module JS syntax, valid Python AST, zero-warning builds).
3. **Isolated Live HLDS Verification (Port `27099`)**:
   - When engine, JS gameplay, or config behavior changed, run:
     - `FASTDL=0 ./tests/run_server_test.sh tests/reze_native_standalone.scenario`
     - `FASTDL=0 ./tests/run_server_test.sh tests/reze_native_jurassicpark4.scenario`
     - `FASTDL=0 ./tests/run_server_test.sh tests/reze_native_phase_a.scenario`
   - All scenarios must pass with 0 `[REZE_NATIVE_TEST] FAIL` and 0 uncaught `[ReZE-JS ERROR]` exceptions.
4. **Stage & Commit Locally (Conventional Commits)**:
   - Stage **only** the task's intended tracked files (`git add -- <files>`). Never stage `hlds/`, `build/`, `sdk/`, `*.so`, `*.amxx`, or unrelated untracked files.
   - Commit locally using **Conventional Commits**: `<type>(<scope>): <imperative summary>` (e.g., `feat(native,addons): ...`, `fix(classes): ...`, `chore(gitops): ...`).
   - **Never pass `--no-verify`** — always let `.githooks/pre-commit` run (`core.hooksPath` is `.githooks`).

## 3. Safety & Operations Guardrails

- **Never push** to any remote unless the user explicitly asks.
- **Never bind, kill, or restart live server port `27015`** in scripts, commands, or tests. Automated HLDS tests must only use isolated port `27099`.
- **Runtime Reload Guidance**: Whenever `native/src/*` C++ changes are deployed, explicitly inform the user that `./start.sh` must be restarted once to load the updated `reze_mm_i386.so` (whereas JS/JSON-only edits hot-reload live via `reze_js_reload` / `reze_reload`).

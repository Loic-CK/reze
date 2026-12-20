# ReZE GitOps & Release Workflow

Canonical reference for repository layout, SemVer versioning, Git hooks, CI/CD routing, and the build-deploy-verify loop.

---

## 1. Source of Truth vs. Runtime State

Never edit files inside `hlds/`, `build/`, `sdk/`, or `steamcmd/` directly. Reconcile runtime state exclusively through `./scripts/deploy.sh`.

| Tracked in Git | Ignored Runtime / Build State |
| --- | --- |
| `VERSION`, `CHANGELOG.md`, `AGENTS.md`, `README.md`, `docs/`, `roadmap/`, `.gitlab/`, `.github/`, `.agents/` | `hlds/` — live HLDS/ReHLDS/AMXX binaries, maps, logs, vaults |
| `native/CMakeLists.txt`, `native/src/` (`*.cpp`, `*.h`, `bots/`, `bridge/`, `js/`, `js_bindings/`, `world/`), `native/ez_compat/` | `build/` — compiled artifacts (`build/native/reze_mm_i386.so`, `reze_ez_amxx_i386.so`) |
| `native/scripts/` (`main.js`, `core/`, `modules/`, `addons/`, `custom/`, `sdk/`, `tests/`, `types/`) | `sdk/` — external SDK headers (`scripts/fetch-sdk.sh`) |
| `configs/` (`reze/`, `schemas/`, `amxx/`, `plugins-metamod-*.ini`, `*.example`) | `steamcmd/` — SteamCMD installation |
| `scripts/`, `tests/`, `.githooks/`, `cloudbuild*.yaml`, `.gitlab-ci.yml`, `start.sh`, `update.sh` | `*.amxx`, `*.so`, `*.bsp`, `*.wad`, `*.mdl`, `*.log`, `*.vault` |

---

## 2. SemVer, Releases & Branching

- **Version source:** Root `VERSION` accepts `X.Y.Z`, `X.Y.Z-beta.N`, or `X.Y.Z-rc.N` (no `v` prefix or leading zeroes). `native/CMakeLists.txt` injects `REZE_VERSION` at configure time.
- **Channels:** Stable tags (`vX.Y.Z`) advance `server:latest`; beta/RC tags (`vX.Y.Z-beta.N`, `vX.Y.Z-rc.N`) advance only `:beta` or `:rc`.
- **Routine commits:** Accumulate user-visible changes under `CHANGELOG.md` `## [Unreleased]` and push to `main` without bumping `VERSION` or tagging. Ask the maintainer about cutting a release after ~4 substantial commits or one cross-cutting milestone.
- **Explicit release cut:**
  1. Promote `## [Unreleased]` in `CHANGELOG.md` to a dated `[<version>] - YYYY-MM-DD` section.
  2. Update `VERSION` to `<version>`.
  3. Run `./scripts/deploy.sh --build-native --clean`, `./scripts/gitops-check.sh`, `python3 -m unittest discover -s tests -p "test_*.py"`, and all 3 port-`27099` scenarios on native Linux `x86_64`.
  4. Commit `chore(release): v<version>`, tag `git tag -a v<version> -m "Release v<version>"`, and push `git push origin main --follow-tags`.
- **Branching & commits:** Remote `origin` is `https://gitlab.com/reze-cs/reze.git`. Keep `main` green and never force-push. Feature roadmap items branch from `main` as `feat/<id>` and land via GitLab Merge Request (`glab mr create` with `Closes #<iid>`) after Cloud Build verification and maintainer review/playtest; small docs, chore, and roadmap-metadata updates may land directly on `main`. Use [Conventional Commits](https://www.conventionalcommits.org/): `<type>(<scope>): <imperative summary>` (`feat`, `fix`, `perf`, `refactor`, `test`, `docs`, `chore`, `build`, `ci`).
- **Roadmap sync:** Canonical roadmap definitions live in `roadmap/roadmap.json` (validated by `roadmap/roadmap.schema.json`) with Just-in-Time AI execution specs in `roadmap/specs/<id>.md`. Regenerate `docs/ROADMAP.md` via `python3 -B scripts/generate_roadmap.py` and sync one-way to GitLab Milestones, scoped labels, and `managed::roadmap` Issues via `python3 -B scripts/sync_roadmap_gitlab.py --dry-run` (then `--apply --write-ids`). Community bugs and feature requests enter via `.gitlab/issue_templates/` without `managed::roadmap` and are never modified by the sync CLI.

### Git Hooks

Enable shared hooks with `git config core.hooksPath .githooks`:

- `.githooks/pre-commit`: regenerates and stages `docs/reze-api.json` + `docs/REZE_API.md` when API inputs are staged, regenerates and stages `docs/ROADMAP.md` when `roadmap/` inputs are staged (failing if unstaged inputs exist), runs `scripts/gitops-check.sh --staged --skip-build`, runs optional staged `gitleaks` secret scanning when installed (preferring `gitleaks git --staged`), and runs `scripts/build-native.sh` when `native/CMakeLists.txt`, `native/src/**`, `native/ez_compat/**`, or `VERSION` are staged.
- `.githooks/commit-msg`: enforces Conventional Commits (`feat`, `fix`, `docs`, `style`, `refactor`, `perf`, `test`, `build`, `ci`, `chore`, `revert`).
- `.githooks/pre-push`: rejects invalid or lightweight tags and requires a `VERSION` change to ship with its matching annotated tag.

---

## 3. Build → Check → Deploy → Verify → Push Loop

```bash
# 1. Build 32-bit plugin (only when native/src/, native/CMakeLists.txt, or VERSION change)
./scripts/build-native.sh              # RelWithDebInfo -> build/native/reze_mm_i386.so
./scripts/build-native.sh --clean      # clean rebuild (--release for CMAKE_BUILD_TYPE=Release)

# 2. Static & hygiene checks
./scripts/gitops-check.sh              # add --skip-build for JS/JSON/docs-only; --staged for staged files
python3 -m unittest discover -s tests -p "test_*.py"

# 3. Reconcile hlds/cstrike/addons/{reze,amxmodx}/
./scripts/deploy.sh --build-native --clean   # after C++ or VERSION changes
./scripts/deploy.sh --clean                  # after JS/JSON changes (--dry-run to preview)

# 4. Verify on isolated port 27099 (NEVER 27015) — require 0 FAIL and 0 [ReZE-JS ERROR]
FASTDL=0 ./tests/run_server_test.sh tests/reze_native_standalone.scenario
FASTDL=0 ./tests/run_server_test.sh tests/reze_native_jurassicpark4.scenario
FASTDL=0 ./tests/run_server_test.sh tests/reze_native_phase_a.scenario

# 5. Commit & push (never --no-verify)
git add -- <intended files>
git commit -m "<type>(<scope>): <imperative summary>"
git push origin main
```

- **Containers & macOS:** Use `./scripts/docker.sh verify` on native Linux `x86_64` ([OPERATIONS.md](OPERATIONS.md#linux-development-container)). Non-macOS VS Code contributors can open the reproducible Bullseye `glibc 2.31` container via [`.devcontainer/devcontainer.json`](../.devcontainer/devcontainer.json). On Apple Silicon, use `./scripts/mac-dev.sh` for functional dev only ([APPLE_SILICON.md](APPLE_SILICON.md)).
- **CI/CD & automation:** Branch verification (`cloudbuild.yaml`) and tag releases (`cloudbuild.release.yaml`) run on Google Cloud Build; GitLab shared runners are disabled in `.gitlab-ci.yml`. See [GCP_CI.md](GCP_CI.md). For full nightly E2E sweeps, optional coverage reports, and automated dependency updates, see [`scripts/run-nightly-e2e.sh`](../scripts/run-nightly-e2e.sh), [`scripts/run-coverage.sh`](../scripts/run-coverage.sh), and [`renovate.json`](../renovate.json).
- **Architecture & governance:** Significant design decisions are recorded in [docs/adr/](adr/README.md). Artifact, log, and backup retention policies live in [RETENTION.md](RETENTION.md).
- **GitHub read-only mirror:** GitLab push-mirrors `main` and protected `v*` release tags to `https://github.com/Loic-CK/reze` via SSH deploy key (Issues/Wiki/Projects disabled on GitHub; all issues and MRs remain on GitLab). When a `v*` tag lands on GitHub, `.github/workflows/mirror-release.yml` waits for GitLab's Generic Packages, verifies `SHA256SUMS.txt`, and publishes the matching GitHub Release automatically using built-in `GITHUB_TOKEN`.

---

## 4. Rollback

```bash
git checkout <known-good-tag-or-commit>
./scripts/deploy.sh --build-native --clean
```

---

## 5. Agent Harness & Ratchet Policy

ReZE enforces code quality through deterministic guardrails instead of monolithic prompts or multi-agent swarms:

1. **Lean routing + progressive disclosure:** Root `AGENTS.md` stays strictly `<= 3,500` bytes (enforced by `scripts/check_agent_docs.py`). Domain rules live in `.agents/skills/*/SKILL.md` (`reze-native-cpp`, `reze-js-addon`, `reze-ops-security`, `reze-diff-critic`, `reze-roadmap`) and load only when relevant. Root `CLAUDE.md` imports `@AGENTS.md` directly so Claude Code, OpenCode, Antigravity, and Codex share one source of truth.
2. **Edit-time sensors (`PostToolUse` / `PreToolUse`):** `.agents/hooks.json` (Antigravity) and `.claude/settings.json` (Claude Code) invoke `scripts/agent-post-edit-check.sh` on every edit (single-file syntax, hygiene, architecture invariants, `ruff`, `ast-grep`) and `scripts/agent-pre-cmd-guard.sh` before shell commands (blocking `--no-verify` on git mutations and ops targeting live port `27015`).
3. **Architecture fitness functions (`scripts/check_arch_invariants.py` + `.ast-grep/`):** Step `5g` of `scripts/gitops-check.sh` enforces 0-token invariants with actionable fix hints (`cpp-no-nondeterministic-macros`, `cpp-hot-path-blocking`, `py-fastdl-safe-io`, `js-lifecycle-symmetry`, `js-no-new-raw-client-command`, `ci-release-artifact-liveness`). Use `GITOPS_STRICT_LINT=1` to promote installed advisory linters (`ruff`, `mypy`, `yamllint`, `shfmt`, `hadolint`) to hard failures.
4. **1 Bug = 1 Regression Test + 1 Deterministic Rule:** Never append prose warnings to `AGENTS.md` when a test or AST rule can enforce the invariant.
5. **Shrinking allowlists only:** Legacy ceilings in `scripts/check_arch_invariants.py` (`10` raw `client_command` addon files → `0`; `18` `stackLifecycle` modules missing `cleanup` → `0`; `economy` asymmetry → `0`) only move downward. When touching a watch-zone file (701–1000 lines), split it when safely possible.
6. **1-Shot Diff Critic over Swarms:** For routine MRs and features, run one fresh read-only diff review using `.agents/skills/reze-diff-critic/SKILL.md` (`just diff-review`) instead of a multi-agent swarm. Reserve swarms for rare repo-wide audits or large cross-cutting migrations.

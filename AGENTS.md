# ReZE Agent Rules

Lean routing table for all coding agents (Claude Code, OpenCode, Antigravity, Codex). Detailed rules load on demand from the skills and docs below.

## Hard Stops

- Edit repository-owned files only; never edit `hlds/`, `build/`, `sdk/`, or `steamcmd/` directly (reconcile via `./scripts/deploy.sh`).
- **Never** bind, inspect, kill, restart, or touch live port **`27015`**. Isolated tests use port **`27099`** only.
- Never print, log, or commit secrets/tokens/keys. Never use `--no-verify`. Never force-push.
- Local commit identity: `ReZE Dev <reze-dev@localhost>` (Conventional Commits).
- Routine work never bumps `VERSION` or creates tags. Update [CHANGELOG.md](CHANGELOG.md) under `## [Unreleased]` for notable changes. Call the engine **ReZE** or **ReZE Native** (never `"v2"`).
- Preserve unrelated working-tree changes. Do not cut a release or merge MRs without explicit maintainer approval.

## Pre-Edit 4-Question Micro-Contract

Before any non-trivial edit, answer briefly:
1. **Thread / latency:** Does this touch the 1000 Hz tick loop or block I/O?
2. **Lifecycle / reload:** What state must survive `reze_js_reload`, crash, or `PT_NEVER` exit?
3. **Trust boundary:** What untrusted input (player, HTTP, file, symlink, IPC) reaches this?
4. **Golden exemplar:** Which single existing file's pattern am I matching?

## Validation Loops

| Change Scope | Required Checks |
| --- | --- |
| Docs / CI / rules only | `./scripts/gitops-check.sh --skip-build` |
| JS / JSON / Python | `./scripts/deploy.sh --clean`, `./scripts/gitops-check.sh --skip-build`, `python3 -m unittest discover -s tests -p "test_*.py"` |
| C++ / `CMakeLists.txt` / `VERSION` | `./scripts/deploy.sh --build-native --clean`, `./scripts/gitops-check.sh`, unit tests |
| Before runtime commit / release | Above + all 3 port-`27099` scenarios: `FASTDL=0 ./tests/run_server_test.sh tests/reze_native_{standalone,jurassicpark4,phase_a}.scenario` |

- After C++/`VERSION` changes, remind the maintainer to restart `./start.sh` once. JS/JSON hot-reloads via `reze_js_reload` and `reze_reload`.

## Routing Table (Read On Demand)

- C++ / QuickJS-ng / crypto (`native/`): [reze-native-cpp](.agents/skills/reze-native-cpp/SKILL.md)
- JS modules / addons / SDK (`native/scripts/`): [reze-js-addon](.agents/skills/reze-js-addon/SKILL.md)
- FastDL / IPC / CI / deploy / SSH (`scripts/`, `deploy/`): [reze-ops-security](.agents/skills/reze-ops-security/SKILL.md)
- Fresh-context MR/diff review (instead of swarms): [reze-diff-critic](.agents/skills/reze-diff-critic/SKILL.md)
- Roadmap JiT spec workflow: [reze-roadmap](.agents/skills/reze-roadmap/SKILL.md)
- Build, deploy, release, branching, ratchet policy: [docs/GITOPS.md](docs/GITOPS.md)
- Server & runtime operations: [docs/OPERATIONS.md](docs/OPERATIONS.md)
- macOS `mac-dev` boundary vs x86_64 release authority: [docs/APPLE_SILICON.md](docs/APPLE_SILICON.md)

## Code Hygiene & Ratchet

- Reuse canonical helpers (`core/utils.js`, `core/constants.js`, `engine_api.h`, `scripts/lib/paths.sh`, `fastdl_security.py`).
- Target 500–700 lines per hand-authored file; hard ceiling 1,000 (exceptions: `configs/reze/rpg.json`, `native/scripts/types/reze.d.ts`, `native/src/engine_api.h`).
- Deterministic invariants live in `scripts/check_arch_invariants.py` and `.ast-grep/`; never add prose warnings to `AGENTS.md` when a test or AST check can enforce them.
- **1 Bug = 1 Regression Test + 1 Deterministic Rule.**

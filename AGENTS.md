# ReZE Agent Rules

Lean routing table for Claude Code, OpenCode, Antigravity, and Codex. Load domain rules on demand from the skills below.

## Hard Stops

- Edit repo files only; never edit `hlds/`, `build/`, `sdk/`, or `steamcmd/` directly (reconcile via `./scripts/deploy.sh`).
- **Never** bind, inspect, kill, restart, or touch live port **`27015`**. Isolated tests use port **`27099`** only.
- Never leak/commit secrets. Never use `--no-verify`. Never force-push.
- Local commit identity: `ReZE Dev <reze-dev@localhost>` (Conventional Commits).
- Routine work never bumps `VERSION` or tags. Update [CHANGELOG.md](CHANGELOG.md) under `## [Unreleased]` for notable changes. Call the engine **ReZE** / **ReZE Native** (never `"v2"`).
- Preserve unrelated edits. Do not release or merge MRs without maintainer approval.

## Pre-Edit 4-Question Micro-Contract

Before non-trivial edits, answer briefly:
1. **Thread / latency:** Touches the 1000 Hz tick loop or blocks I/O?
2. **Lifecycle / reload:** State surviving `reze_js_reload`, crash, or `PT_NEVER` exit?
3. **Trust boundary:** Untrusted input (player, HTTP, file, symlink, IPC)?
4. **Golden exemplar:** Single existing file pattern I am matching?

## Automatic Finish Loop (No User Prompt Needed)

- **Bug fixes (Ratchet):** Always add 1 regression test. For structural bug classes, add/tighten a rule in `scripts/check_arch_invariants.py` or `.ast-grep/` — never prose in `AGENTS.md`.
- **Non-trivial edits (>1 file or runtime/security/CI code):** Before committing or reporting done, **automatically** run a 1-shot fresh read-only `git diff` review per [reze-diff-critic](.agents/skills/reze-diff-critic/SKILL.md) and fix `P0`/`P1` findings. Do not ask the user to invoke review commands.

## Validation Loops

| Scope | Checks |
| --- | --- |
| Docs / CI / rules | `./scripts/gitops-check.sh --skip-build` |
| JS / JSON / Python | `./scripts/deploy.sh --clean`, `./scripts/gitops-check.sh --skip-build`, `python3 -m unittest discover -s tests -p "test_*.py"` |
| C++ / `CMakeLists.txt` / `VERSION` | `./scripts/deploy.sh --build-native --clean`, `./scripts/gitops-check.sh`, unit tests |
| Runtime commit / release | Above + `FASTDL=0 ./tests/run_server_test.sh tests/reze_native_{standalone,jurassicpark4,phase_a}.scenario` |

After C++/`VERSION` changes, remind the maintainer to restart `./start.sh` once. JS/JSON hot-reloads via `reze_js_reload` / `reze_reload`.

## Routing Table (Read On Demand)

- C++ / QuickJS-ng / crypto (`native/`): [reze-native-cpp](.agents/skills/reze-native-cpp/SKILL.md)
- JS addons / lifecycle / SDK (`native/scripts/`): [reze-js-addon](.agents/skills/reze-js-addon/SKILL.md)
- FastDL / IPC / CI / deploy / SSH (`scripts/`, `deploy/`): [reze-ops-security](.agents/skills/reze-ops-security/SKILL.md)
- Auto 1-shot diff review: [reze-diff-critic](.agents/skills/reze-diff-critic/SKILL.md)
- Roadmap JiT spec workflow: [reze-roadmap](.agents/skills/reze-roadmap/SKILL.md)
- GitOps / release / ratchet policy: [docs/GITOPS.md](docs/GITOPS.md)
- Ops / sidecars / backups: [docs/OPERATIONS.md](docs/OPERATIONS.md)
- macOS `mac-dev` boundary: [docs/APPLE_SILICON.md](docs/APPLE_SILICON.md)

## Hygiene

- Reuse canonical helpers (`core/utils.js`, `core/constants.js`, `engine_api.h`, `scripts/lib/paths.sh`, `fastdl_security.py`).
- Target 500–700 lines/file; hard ceiling 1,000 (exceptions: `rpg.json`, `reze.d.ts`, `engine_api.h`).

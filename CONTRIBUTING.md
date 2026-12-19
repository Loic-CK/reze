# Contributing to ReZE

Thank you for contributing to ReZE. Development, issues, and merge requests live on **GitLab**: <https://gitlab.com/reze-cs/reze>. The GitHub repository is a read-only mirror.

For authoritative rules and full workflows, always refer to:

- [`AGENTS.md`](AGENTS.md) — authority, versioning, validation loops, safety boundaries, and code hygiene.
- [`docs/GITOPS.md`](docs/GITOPS.md) — repository layout, SemVer/release flow, Git hooks, CI/CD, and rollback.

## Local Setup

1. Enable shared repository Git hooks:

   ```bash
   git config core.hooksPath .githooks
   ```

   This enables [`.githooks/pre-commit`](.githooks/pre-commit) (regenerates API/roadmap docs when inputs are staged, runs `scripts/gitops-check.sh --staged --skip-build`, and builds native code when C++/`VERSION` inputs are staged), [`.githooks/commit-msg`](.githooks/commit-msg) (enforces Conventional Commits), and [`.githooks/pre-push`](.githooks/pre-push) (validates release tags).
2. Follow [Conventional Commits](https://www.conventionalcommits.org/): `<type>(<scope>): <imperative summary>` (`feat`, `fix`, `docs`, `style`, `refactor`, `perf`, `test`, `build`, `ci`, `chore`, `revert`).
3. Do not use `--no-verify` and do not force-push.
4. Never edit `hlds/`, `build/`, `sdk/`, or `steamcmd/` directly; reconcile runtime state with `./scripts/deploy.sh`.

## Code Conventions & Hygiene

- Formatting defaults are defined in [`.editorconfig`](.editorconfig) (UTF-8, LF, final newline, 2-space JS/JSON/YAML/CSS/HTML, 4-space C++/Python/Shell/CMake).
- Reuse canonical modules listed in [`AGENTS.md`](AGENTS.md) §6 rather than duplicating helpers or constants.
- Target **500–700 lines** per hand-authored implementation or test file; do not exceed **1,000 lines** (checked by `scripts/check_repo_hygiene.py`).
- Every `configs/reze/*.json` key must have an active reader or an explicit `_doc_*` / `_legacy` annotation.

## Validation

Run the smallest applicable loop from [`AGENTS.md`](AGENTS.md) §3 (or use the [`justfile`](justfile) shorthand if `just` is installed):

- **Docs, CI, or rules only:** `./scripts/gitops-check.sh --skip-build` (`just check`)
- **JS / JSON changes:** syntax-check changed ES modules, `./scripts/deploy.sh --clean`, `./scripts/gitops-check.sh --skip-build`, and `python3 -m unittest discover -s tests -p "test_*.py"`
- **C++ / native build changes:** `./scripts/deploy.sh --build-native --clean`, `./scripts/gitops-check.sh`, and unit tests
- **Runtime / code commits:** run all three isolated scenarios on port **`27099`** (never touch live port `27015`): `just scenarios`

## Submitting Changes

1. Branch from `main` (e.g., `feat/<id>`, `fix/<topic>`, `chore/<topic>`).
2. Update [`CHANGELOG.md`](CHANGELOG.md) under `## [Unreleased]` for notable user-visible, runtime, config, API, tooling, or doc changes. Do **not** bump `VERSION` or create tags during routine work.
3. Open a Merge Request on GitLab using [`.gitlab/merge_request_templates/default.md`](.gitlab/merge_request_templates/default.md), linking `Closes #<iid>` for tracked issues.
4. For roadmap work, see [`docs/ROADMAP.md`](docs/ROADMAP.md) and [`roadmap/roadmap.json`](roadmap/roadmap.json).

## Security

Do not report security vulnerabilities in public issues or merge requests. Follow [`SECURITY.md`](SECURITY.md).

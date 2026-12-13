# ReZE Agent Rules

These rules apply to every agent and contributor. Keep `AGENTS.md` concise:
details that already have a canonical home belong in the linked documentation.

## 1. Authority and Scope

- Follow this file first. For detailed procedures, use:
  - [`docs/GITOPS.md`](docs/GITOPS.md) for build, deployment, release, CI,
    branching, and push workflows.
  - [`docs/APPLE_SILICON.md`](docs/APPLE_SILICON.md) for the local accelerated
    macOS path and the native x86_64 authority boundary.
  - [`docs/OPERATIONS.md`](docs/OPERATIONS.md) for server and runtime operations.
- Make changes only in repository-owned source and project documents, including
  new files that will become tracked. Never edit `hlds/`, `build/`, `sdk/`, or
  `steamcmd/` directly; reconcile runtime state through `./scripts/deploy.sh`.
- Do not overwrite, revert, commit, or stage unrelated working-tree changes.
  Preserve user-owned runtime and checkout state.

## 2. Versioning and Releases

- Root [`VERSION`](VERSION) is the only version source. Valid values are
  `X.Y.Z`, `X.Y.Z-beta.N`, or `X.Y.Z-rc.N`, without a `v` prefix or leading
  zeroes. Release tags are the exact value prefixed with `v`.
- ReZE is still in **beta**. The historical `1.x` and `2.x` tags were published
  too early and do not establish production stability. Do not infer RC or
  stable readiness from a prior major version.
- Routine work must not bump `VERSION` or create a tag. Update
  [`CHANGELOG.md`](CHANGELOG.md) under `## [Unreleased]` for notable runtime,
  config, API, script, packaging, infrastructure, tooling, or user-visible
  documentation changes. Pure rule-only or typo-only edits are exempt, but state
  the exemption in the handoff.
- Ordinary commits never trigger or create a release. After roughly four
  substantial user-visible or operational commits, or one cross-cutting
  milestone, ask the maintainer whether to cut the active beta; do not bump,
  tag, or publish a release unless they explicitly approve it.
- Cut a release only when the maintainer explicitly requests it:
  - A beta cut advances the active prerelease, normally
    `X.Y.Z-beta.N` to `X.Y.Z-beta.N+1`.
  - Enter RC only when the line is feature-complete, the native x86_64 scenarios
    pass, and the maintainer explicitly accepts the transition.
  - Promote stable only from an accepted RC after explicit maintainer/playtest
    approval, passing native x86_64 scenarios, and no release blocker.
  - Do not move a published version backward. If an explicit request does not
    fit the current beta/RC transition, stop and ask rather than invent a bump.
- Every beta, RC, or stable cut must promote `## [Unreleased]` into a matching
  dated changelog section, update `VERSION`, rebuild the native binary, pass all
  checks below on native x86_64, commit, tag exactly, and push branch plus tag.
  Follow the command sequence in `docs/GITOPS.md`.
- A request to commit or push does not authorize a version bump or tag unless
  the maintainer explicitly requests a release cut. Published full-version tags
  and container images are immutable; never delete, replace, or retag them.
  If the requested version already exists, stop and select the next version only
  with maintainer approval.
- `CHANGELOG.md` is the maintained release-notes source. `git log` may help audit
  a release, but must not substitute for the matching user-written changelog
  section.
- Stable releases advance `:latest`. Beta and RC releases advance only `:beta`
  or `:rc`; prereleases must never advance `:latest`.
- Call the engine **ReZE** or **ReZE Native**, never `"v2"` or another
  major-version brand.

## 3. Required Validation

Use the smallest applicable loop:

- **Docs, CI, or rule-only:** `./scripts/gitops-check.sh --skip-build`.
- **JS/JSON changes:** syntax-check changed ES modules, deploy with
  `./scripts/deploy.sh --clean`, run `./scripts/gitops-check.sh --skip-build`,
  and run unit tests:
  `python3 -m unittest discover -s tests -p "test_*.py"`.
- **C++ or native build changes:** deploy with
  `./scripts/deploy.sh --build-native --clean`, then run the full
  `./scripts/gitops-check.sh` and unit tests. Treat any change below
  `native/src/`, plus `native/CMakeLists.txt` or an explicit `VERSION` bump, as
  native-impacting.
- Before a runtime/code commit or any release, run all three isolated scenarios
  on port `27099`:
  - `FASTDL=0 ./tests/run_server_test.sh tests/reze_native_standalone.scenario`
  - `FASTDL=0 ./tests/run_server_test.sh tests/reze_native_jurassicpark4.scenario`
  - `FASTDL=0 ./tests/run_server_test.sh tests/reze_native_phase_a.scenario`
- Release validation must run on native x86_64 Linux. The accelerated
  `mac-dev` Lima path is for functional development and cannot certify release
  timing, performance, or readiness.
- Inspect `git diff` before committing for duplicated helpers, unused code or
  imports, unread config keys, stale docs, and accidental generated/runtime files.

## 4. Commits and Identity

- Never use `--no-verify`. Use Conventional Commits as documented in
  `docs/GITOPS.md`.
- Configure and verify the repository-local identity before every commit or
  tag:
  `ReZE Dev <reze-dev@localhost>`.
- Never rewrite already-pushed history. Fix a wrong identity in an unpushed
  commit with a non-interactive amend and `--reset-author`.
- Routine feature roadmap items use a feature branch and GitLab Merge Request
  (`feat/<id>` → `glab mr create` referencing `Closes #<iid>`), with Cloud Build
  verification and maintainer squash-merge. Small docs, chore, or roadmap
  metadata tweaks may commit and push directly to `main` with
  `git push origin main`. Releases use `git push origin main --follow-tags`.
  Do not force-push. An explicit instruction not to push, to defer a push, or
  to review before publishing overrides the routine push default.
- Roadmap governance: canonical roadmap state lives in `roadmap/roadmap.json`
  with Just-in-Time AI execution specs in `roadmap/specs/<id>.md` (required for
  `spec-ready`, `in-progress`, and `needs-playtest` items; capped per milestone
  via `max_items`). Regenerate `docs/ROADMAP.md` with
  `python3 -B scripts/generate_roadmap.py` and sync to GitLab via
  `python3 -B scripts/sync_roadmap_gitlab.py --dry-run` / `--apply --write-ids`.
  When the user asks to "continue working on the roadmap" (or similar), follow
  `.agents/skills/reze-roadmap/SKILL.md` and run
  `python3 -B scripts/generate_roadmap.py --next`.
- After C++ or `VERSION` changes, tell the maintainer that `./start.sh` must be
  restarted once to load the updated plugin. JS/JSON-only changes hot-reload
  through `reze_js_reload` and `reze_reload`.

## 5. Safety and Remote Validation

- Never bind, inspect, kill, restart, or republish the live server on port
  `27015`. Automated tests use isolated port `27099`; development publication
  must use another explicit non-live port.
- Never expose, print, log, copy, or commit private keys, access tokens, or
  Cloudflare service-token values. Read required secrets from the maintainer's
  local Keychain only. If access cannot be established, stop and report the
  validation as blocked.
- For remote SSH validation, read the local gitignored `AGENTS.local.md` (if
  present) for maintainer-specific SSH host, user, key path, and Keychain
  service names. Otherwise use the maintainer's locally configured SSH host
  alias with non-interactive authentication (`BatchMode=yes`), loading any
  required tunnel or access tokens from the local Keychain rather than tracked
  files, command logs, environment files, or session artifacts. Never commit
  `AGENTS.local.md` or any personal usernames, SSH hostnames, key paths, or
  token identifiers to repository files.
- For remote x86_64 validation, use a separate disposable checkout. Never
  reset, clean, switch branches, commit, tag, or push in the maintainer's
  existing remote checkout.
- Suppress macOS AppleDouble metadata in transfer archives. Before remote
  staging or checks, detect and remove `._*` sidecars from the disposable
  checkout only.
- If the native x86_64 runner is unavailable, do not describe release scenarios
  as passing or native.

## 6. Code Hygiene and File Size

- Reuse canonical modules instead of duplicating helpers:
  - JS utilities: `native/scripts/core/utils.js`.
  - JS engine constants: `native/scripts/core/constants.js`.
  - C++ shared utilities and internals: `native/src/engine_api.h`,
    `native/src/js/host_internal.h`, `native/src/world/bsp_parser_internal.h`,
    and `native/src/bridge/{plugin,regame}_internal.h`.
  - Shell paths: `scripts/lib/paths.sh`.
  - `server.cfg`: generate only through `scripts/install/_config.py` via the
    installer/configuration flow.
  - RPG CSS: component/theme overrides belong in `scripts/web/rpg/*.css`, not
    duplicated in `scripts/web/rpg_tree.css`.
- Delete superseded shims, unreachable branches, unused imports/includes,
  empty placeholders, and dead wrappers introduced or made obsolete by the
  change. Do not leave speculative code for future work.
- Every `configs/reze/*.json` key must have an active reader or an explicit
  `_doc_*` / `_legacy` annotation, and each setting must have one canonical
  location.
- Target 500-700 lines per hand-authored implementation or test file. Split a
  touched file above 1,000 lines; above 700 lines, split it when safely
  possible or document why not in the handoff. Split by cohesive responsibility,
  preserving public entrypoints and behavior. Existing exceptions are only:
  `configs/reze/rpg.json`, `native/scripts/types/reze.d.ts`, and
  `native/src/engine_api.h`.
- New subdirectories under `scripts/`, `native/scripts/`, or `tests/` must be
  covered by `scripts/gitops-check.sh`. Keep docs and tests aligned with moved
  or removed subsystems, and avoid brittle hard-coded line references.

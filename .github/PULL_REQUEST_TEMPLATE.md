## Summary
<!-- Concise description of what changed and why. -->

Closes #<issue>

## Change Type
- [ ] `feat` (new feature)
- [ ] `fix` (bug fix)
- [ ] `perf` (performance improvement)
- [ ] `refactor` (no behavior change)
- [ ] `test` (tests/scenarios)
- [ ] `docs` (documentation)
- [ ] `chore` / `build` / `ci` (tooling, build, or pipeline)

## Validation (`AGENTS.md` §3)
Check the loop(s) run for this PR:
- [ ] **Docs / CI / rules only:** `./scripts/gitops-check.sh --skip-build`
- [ ] **JS / JSON changes:** syntax-checked changed ES modules, `./scripts/deploy.sh --clean`, `./scripts/gitops-check.sh --skip-build`, `python3 -m unittest discover -s tests -p "test_*.py"`
- [ ] **C++ / native changes:** `./scripts/deploy.sh --build-native --clean`, `./scripts/gitops-check.sh`, `python3 -m unittest discover -s tests -p "test_*.py"`
- [ ] **Isolated port `27099` scenarios** (0 FAIL, 0 `[ReZE-JS ERROR]`):
  - [ ] `FASTDL=0 ./tests/run_server_test.sh tests/reze_native_standalone.scenario`
  - [ ] `FASTDL=0 ./tests/run_server_test.sh tests/reze_native_jurassicpark4.scenario`
  - [ ] `FASTDL=0 ./tests/run_server_test.sh tests/reze_native_phase_a.scenario`
- [ ] Confirmed live port `27015` was never bound, inspected, killed, or restarted.

## Checklist
- [ ] `CHANGELOG.md` updated under `## [Unreleased]` (or exempted as pure rule/typo edit).
- [ ] `VERSION` untouched and no tag created (unless this is an explicit release cut).
- [ ] No secrets, tokens, runtime state (`hlds/`, `build/`, `sdk/`, `steamcmd/`), or unrelated edits included.
- [ ] Touched files respect the 500–700 line target / 1,000-line ceiling (`AGENTS.md` §6).

## Deployment / Rollback Note
- **JS/JSON-only changes:** hot-reload via `reze_js_reload` and `reze_reload`.
- **C++ / `VERSION` changes:** restart `./start.sh` once to load the updated plugin.
- **Rollback:** revert this PR or follow `docs/GITOPS.md` §4.

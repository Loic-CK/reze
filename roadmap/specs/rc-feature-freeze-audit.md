# Spec: `v3.0.0-rc.1` Feature Freeze, Docker `:beta`-to-`:rc` Upgrade Test & RC Release Cut (`rc-feature-freeze-audit`)

- **Milestone:** `v3.0.0-rc.1`
- **Horizon:** `present-proof`
- **Area:** `ops`
- **Playtest Required:** No (automated checks + maintainer RC freeze/cut sign-off)

---

## 1. Goal & Market Signal

Much of the original RC certification engineering is already merged on `main`: `scripts/ci/check-glibc.sh` (≤ `GLIBC_2.31`), `native-abi-contract`, `scripts/ci/package-smoke.sh`, SBOM/Trivy/SonarQube gates, and the 8-persona clean-install audit fixes (`reze` `!15`/`!16`, `reze-website` `!9`/`!10`).

Rather than duplicating already-certified CI and audit work, this spec narrows `rc-feature-freeze-audit` strictly to the **3 remaining gates** required to enter Release Candidate:

1. Formal `3.0.0` feature freeze and explicit maintainer approval for the `beta` → `rc` transition (`AGENTS.md` §2).
2. Live volume-preserving Docker upgrade verification from `v3.0.0-beta.4` (`:beta`) to `:rc` (confirming `server.cfg`, `users.ini`, `*.local.json`, and player profiles survive intact) plus a release tarball drop-in check.
3. Cutting `v3.0.0-rc.1` through `cloudbuild.release.yaml` to publish `:rc` and the certified release tarball cleanly (without advancing `:latest`).

## 2. Non-Goals

- Do **not** introduce new gameplay features, new config domains, or speculative refactors (`v3.1.0` / `v3.2.0` work waits until post-GA).
- Do **not** re-run or rebuild already-certified CI/audit tooling unless a regression appears.
- Do **not** bind, inspect, kill, restart, or touch live port `27015`.
- Do **not** advance `:latest` (prereleases advance `:rc` only).

## 3. Affected Files & Verification Targets

- `VERSION` (`3.0.0-beta.4` → `3.0.0-rc.1` **only** upon explicit maintainer release-cut approval).
- `CHANGELOG.md` (promote `## [Unreleased]` into dated `## [3.0.0-rc.1]` section at release cut).
- `cloudbuild.release.yaml` (existing release pipeline publishing `:rc`, tarball, glibc/ABI/SBOM/Trivy checks).
- `deploy/compose.yaml` & `scripts/ci/package-smoke.sh` (verification targets; edit only if an upgrade defect surfaces).
- Disposable Docker volume/container on an isolated non-live port (e.g. `27115`) for the `:beta` → `:rc` upgrade smoke test.

## 4. Implementation Plan

1. **Feature freeze & approval:** Confirm `v3.0.0` scope is frozen and obtain explicit maintainer sign-off to move from `3.0.0-beta.4` to `3.0.0-rc.1` (`AGENTS.md` §2).
2. **Docker `:beta` → `:rc` upgrade & tarball drop-in check:**
   - Seed a disposable Docker volume on port `27115` using `registry.gitlab.com/reze-cs/reze/server:v3.0.0-beta.4` with custom `server.cfg` (`0600`), `users.ini`, `core.local.json`, `bots.local.json`, `rpg.local.json` (`node_overrides`), and synthetic player profile JSON.
   - Recreate the container against the candidate RC image (`:rc` or local release build) mounting the same volume.
   - Confirm startup summary log (`[ReZE] Config: lang=... admins=... bots_target=... overlays=...`), preserved `server.cfg` (`0600`) / `users.ini` / `*.local.json` / profile contents, and clean `A2S_INFO` readiness; remove the disposable container and volume afterwards.
   - Verify tarball extraction onto a clean staged `hlds/cstrike/` tree matches `scripts/ci/package-smoke.sh`.
3. **Cut `v3.0.0-rc.1`:**
   - Rebuild the native `x86_64` binary, pass every check in §5, promote `CHANGELOG.md` `## [Unreleased]` → `## [3.0.0-rc.1]`, update `VERSION` to `3.0.0-rc.1`, commit, tag `v3.0.0-rc.1`, and push `main --follow-tags`.
   - Confirm `cloudbuild.release.yaml` succeeds end-to-end, publishes `registry.gitlab.com/reze-cs/reze/server:rc` (leaving `:latest` unchanged), and uploads the release tarball.

## 5. Automated Verification (`AGENTS.md §3`)

- `./scripts/deploy.sh --build-native --clean`
- `./scripts/gitops-check.sh`
- `python3 -m unittest discover -s tests -p "test_*.py"`
- `FASTDL=0 ./tests/run_server_test.sh tests/reze_native_standalone.scenario`
- `FASTDL=0 ./tests/run_server_test.sh tests/reze_native_jurassicpark4.scenario`
- `FASTDL=0 ./tests/run_server_test.sh tests/reze_native_phase_a.scenario`
- Isolated Docker `:beta` → `:rc` volume upgrade check on port `27115` (with cleanup afterwards).

## 6. Human Playtest Gate

- Explicit maintainer approval of the `3.0.0` feature freeze and `v3.0.0-rc.1` tag cut, plus confirmation that `cloudbuild.release.yaml` published `:rc` and the release tarball cleanly (unlocking `rc-community-playtest` `#9`).

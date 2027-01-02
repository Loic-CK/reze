# GitHub Actions CI/CD & GHCR

ReZE runs 100% of CI/CD, security scanning, governance, and supply-chain
provenance on **GitHub** (free and unlimited on public repositories),
publishing container images to **GHCR** (`ghcr.io/loic-ck/reze/*`) and
releases/mirrors to **GitHub Releases** using the built-in `GITHUB_TOKEN`
(zero long-lived PAT rotation).

---

## 1. Workflows, Composite Action & Helper Scripts

| Component | Trigger | Purpose |
| --- | --- | --- |
| [`.github/actions/run-in-ci-image/action.yml`](../.github/actions/run-in-ci-image/action.yml) | Called by workflows | Local composite action wrapping `scripts/ci/ensure-ci-image.sh` + `docker run` with `safe.directory` setup |
| [`.github/workflows/ci.yml`](../.github/workflows/ci.yml) | Push to `main` & PRs targeting `main` | Secretless (`contents: read`): `hygiene-and-tests`, `check-changes`, and PR `dependency-review` start in parallel at `t=0`; `build-and-verify-native` uses job-level `if:` so docs/CI-only diffs boot zero runner VMs while still satisfying the `Protect main` Ruleset |
| [`.github/workflows/release.yml`](../.github/workflows/release.yml) | Push tags `v*` | Three-job least-privilege release pipeline (root `contents: read`): `verify-and-build` (`contents: read`, `security-events: write`) runs SemVer/annotated-tag/changelog gates, hygiene/tests, i386 glibc-2.31 build, ABI & smoke tests, pinned `assets-v1.0.0` download, image build/boot-smoke, Trivy fail-closed scan + SARIF upload, Syft CycloneDX SBOM, and artifact staging; `publish-image` (`environment: release`) verifies SHA-256, pushes GHCR tags, and attests image build provenance; `publish-release` (`environment: release`) verifies checksums, publishes the GitHub Release with all 6 assets, and attests artifact provenance + CycloneDX SBOM |
| [`.github/workflows/ci-builder.yml`](../.github/workflows/ci-builder.yml) | Changes to `ci-builder.Dockerfile`, `fetch-sdk.sh`, or `scripts/lib/paths.sh` on `main` (or manual) | Rebuilds & pushes JRE-free `ghcr.io/loic-ck/reze/ci-lint:trixie` and `ci-native:bullseye` with pre-baked `/opt/reze-sdk` |
| [`.github/workflows/website-sync.yml`](../.github/workflows/website-sync.yml) | Changes to `README.md`, `CHANGELOG.md`, `docs/**`, `rpg.json`, `reze-sdk.d.ts`, or `roadmap.json` on `main` (or manual) | Scoped to `environment: website-sync`; fires the Cloudflare Workers Deploy Hook (`CF_WEBSITE_DEPLOY_HOOK` secret) to rebuild `reze.lolocloud.xyz` |
| [`.github/workflows/nightly-e2e.yml`](../.github/workflows/nightly-e2e.yml) | Weekly cron & manual (`workflow_dispatch`) | Self-hosted Linux `x86_64` runner full HLDS `.scenario` E2E, FastDL bridge, and 32-slot stress sweep, posting `stress.md` to `$GITHUB_STEP_SUMMARY` |

Helper scripts in `scripts/ci/`:
- `images.sh` — single source of truth for digest-pinned `ci-lint` and `ci-native` builder image refs.
- `ensure-ci-image.sh` — pulls (or locally bootstraps) builder images in parallel and exports refs via `$GITHUB_ENV`.
- `check-release-line.sh` — verifies `VERSION` has a matching annotated GitHub release tag.
- `check-glibc.sh` — verifies an ELF binary references only `GLIBC_*` symbol versions ≤ 2.31 (Debian 11 / Ubuntu 20.04+ HLDS hosts).
- `should-skip-branch-build.sh` — skips native C++ job on docs/CI-only diffs using local `git diff`, `GITHUB_EVENT_BEFORE`, `GITHUB_BASE_REF`, or the GitHub Compare API (failing open on uncertainty).
- `build-and-package.sh` — builds i386 `.so` on Bullseye (asserts `GLIBC_* <= 2.31`) and stages `build/release/`.
- `package-smoke.sh` — checks `SHA256SUMS.txt`, extracts tarball, tests FastDL `/healthz` + `/rpg`, and re-checks `GLIBC_*`.
- `release-github.sh` — validates/extracts `CHANGELOG.md`, verifies annotated SemVer tags, downloads & verifies `reze-assets-1.0.0.tar.gz` from `assets-v1.0.0`, checks release immutability, renders release notes, creates the GitHub Release, and uploads all 6 artifacts via GitHub REST API.
- `trigger-website-sync.sh` — sends an authenticated-by-URL `POST` to `CF_WEBSITE_DEPLOY_HOOK` without logging the secret.

---

## 2. Native GitHub Security & Governance

- **CodeQL Default Setup:** Scans `actions`, `c-cpp`, `javascript-typescript`, and `python` directly into the **Security → Code scanning** tab (replacing SonarQube Cloud).
- **Secret Scanning & Push Protection:** Native GitHub Secret Scanning with Push Protection, non-provider patterns, and validity checks blocks leaked credentials before push without burning CI runner minutes. Local `.githooks/pre-commit` keeps optional Gitleaks scanning for pre-push defense-in-depth.
- **Dependency Review & Dependabot:** `ci.yml` runs `actions/dependency-review-action` on PRs (`fail-on-severity: high`), paired with monthly grouped Dependabot PRs in [`.github/dependabot.yml`](../.github/dependabot.yml).
- **Trivy SARIF Upload:** `release.yml` scans the built server image fail-closed on fixable `CRITICAL`/`HIGH` CVEs and uploads SARIF results to **Security → Code scanning**.
- **Repository Rulesets:**
  - `Protect main` (`~DEFAULT_BRANCH`): blocks deletions/force-pushes, requires conversation resolution, and requires `Release line & path check`, `Hygiene & unit tests`, and `Native i386 build, ABI & smoke` (skipped on docs-only PRs, which satisfies Rulesets).
  - `Protect release tags` (`refs/tags/v*`): blocks deletion, updates, and non-fast-forward pushes on SemVer tags.
- **Environments & Auto-Merge:** `release` is restricted to `v*` tags; `website-sync` is restricted to `main`. Auto-merge is enabled for green PRs.
- **Actions SHA-Pinning Enforcement:** Repository Actions policy enforces `sha_pinning_required: true`, backing up the 40-character commit SHA pinning enforced in unit tests.
- **Artifact Attestations (Sigstore):** Release builds publish cryptographic build provenance for the GHCR image, `reze-native-<tag>.tar.gz`, and `reze_mm_i386.so`, plus a CycloneDX SBOM attestation bound to the pushed GHCR image digest. Verify any downloaded release with:
  ```bash
  gh attestation verify reze-native-vX.Y.Z.tar.gz --repo Loic-CK/reze
  gh attestation verify oci://ghcr.io/loic-ck/reze/server:vX.Y.Z --repo Loic-CK/reze
  ```

---

## 3. Immutable Binary Mirrors (Non-SemVer Releases)

Two non-SemVer prereleases (`--latest=false`) hold pinned external bundles
without triggering `.github/workflows/release.yml` (`tags: ['v*']`):

- **`assets-v1.0.0`:** `reze-assets-1.0.0.tar.gz` and `reze-assets-1.0.0.tar.gz.sha256`
- **`vendor-mirrors`:** `yapb-4.8.1439-linux.tar.xz`, `amxmodx-1.10.0-git5488-base-linux.tar.gz`, `amxmodx-1.10.0-git5488-cstrike-linux.tar.gz`

Every download verifies its SHA-256 digest pinned in `scripts/install_assets.py`.

---

## 4. Repository Secrets & GHCR Visibility

| Name | Type | Used By | Purpose |
| --- | --- | --- | --- |
| `GITHUB_TOKEN` | Built-in | `release.yml`, `ci-builder.yml` | Push GHCR images, publish GitHub Releases, and attest provenance/SBOM (no PAT needed) |
| `CF_WEBSITE_DEPLOY_HOOK` | Secret | `website-sync.yml` | Cloudflare Workers Builds Deploy Hook URL (optional; skipped until set) |

Ensure the three GHCR packages (`ci-lint`, `ci-native`, `server`) under
`ghcr.io/loic-ck/reze/*` are set to **Public** so `ci.yml` and server operators
can pull without authentication.

---

## 5. Maintenance Notes

- **Automated dependency updates (Dependabot):** Monthly grouped PRs cover GitHub Actions, `scripts/docker/*Dockerfile` (ignoring major `debian`/`node` bumps to preserve `bullseye-slim` `GLIBC <= 2.31` and `trixie-slim`), and `deploy/compose.yaml` (ignoring self-published `ghcr.io/loic-ck/reze/server`). Pinned SDK commits (`scripts/fetch-sdk.sh`), server stack artifacts (`scripts/install_assets.py`), and inline scanner/SBOM images (`trivy`, `syft`) are updated manually with SHA-256 verification.
- **GitHub Actions 60-day cron pause:** Check **Actions → Nightly E2E & Stress → Enable workflow** if inactive for 60 days.
- **Why HLDS `.scenario` tests run on self-hosted runner only:** Valve HLDS AppID `90` cannot be redistributed inside CI images; full `.scenario` E2E sweeps run on the self-hosted `x86_64` runner via `nightly-e2e.yml`.

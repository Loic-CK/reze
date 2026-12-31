# GitHub Actions CI/CD & GHCR

ReZE runs all CI/CD on **GitHub Actions** (free and unlimited on public
repositories) and publishes container images to **GHCR**
(`ghcr.io/loic-ck/reze/*`) and releases/mirrors to **GitHub Releases** using
the built-in `GITHUB_TOKEN` (zero long-lived PAT rotation).

---

## 1. Workflows & Helper Scripts

| Workflow | Trigger | Purpose |
| --- | --- | --- |
| [`.github/workflows/ci.yml`](../.github/workflows/ci.yml) | Push to `main` & PRs targeting `main` | Secretless verification: `gitleaks` secret scan, `check-release-line.sh`, `should-skip-branch-build.sh` (skips native steps on docs/CI-only diffs), `gitops-check.sh --skip-build`, parallel unit tests, i386 glibc-2.31 build (`ccache` via `actions/cache`), `native-sdk-tests`, `native-abi-contract`, and tarball smoke test |
| [`.github/workflows/release.yml`](../.github/workflows/release.yml) | Push tags `v*` | Three-job least-privilege release pipeline (workflow root `contents: read`): `verify-and-build` (`contents: read`) runs fail-closed SemVer + annotated tag + non-empty `CHANGELOG.md` + release-absent gates, full hygiene/tests, i386 glibc-2.31 build, `package-smoke.sh`, `native-abi-contract`, pinned `assets-v1.0.0` download, GHCR image build/boot-smoke/Trivy/Syft SBOM, and artifact export; `publish-image` (`packages: write`) verifies the image archive SHA-256, loads, and pushes `server:<tag>` + `:latest`/`:beta`/`:rc`; `publish-release` (`contents: write`) verifies the release bundle checksums and publishes the GitHub Release with all 6 assets attached |
| [`.github/workflows/ci-builder.yml`](../.github/workflows/ci-builder.yml) | Changes to `ci-builder.Dockerfile`, `fetch-sdk.sh`, or `scripts/lib/paths.sh` on `main` (or manual) | Rebuilds & pushes `ghcr.io/loic-ck/reze/ci-lint:trixie` and `ci-native:bullseye` with pre-baked `/opt/reze-sdk` |
| [`.github/workflows/sonar.yml`](../.github/workflows/sonar.yml) | Push to `main` matching code/config/tests/Sonar config (or manual) | OIDC secretless (`id-token: write`) SonarQube Cloud scan (`compile_commands.json` + Python/JS coverage); see [`docs/SONARQUBE.md`](SONARQUBE.md) |
| [`.github/workflows/website-sync.yml`](../.github/workflows/website-sync.yml) | Changes to `README.md`, `CHANGELOG.md`, `docs/**`, `rpg.json`, `reze-sdk.d.ts`, or `roadmap.json` on `main` (or manual) | Fires the Cloudflare Workers Deploy Hook (`CF_WEBSITE_DEPLOY_HOOK` secret) to rebuild `reze.lolocloud.xyz` |
| [`.github/workflows/nightly-e2e.yml`](../.github/workflows/nightly-e2e.yml) | Weekly cron & manual (`workflow_dispatch`) | Self-hosted Linux `x86_64` runner full HLDS `.scenario` E2E, FastDL bridge, and 32-slot stress sweep |

Helper scripts in `scripts/ci/`:
- `check-release-line.sh` — verifies `VERSION` has a matching annotated GitHub release tag.
- `check-glibc.sh` — verifies an ELF binary references only `GLIBC_*` symbol versions ≤ 2.31 (Debian 11 / Ubuntu 20.04+ HLDS hosts).
- `should-skip-branch-build.sh` — skips native C++ steps on docs/CI-only diffs using local `git diff`, `GITHUB_EVENT_BEFORE`, `GITHUB_BASE_REF`, or the GitHub Compare API (failing open on uncertainty).
- `build-and-package.sh` — builds i386 `.so` on Bullseye (asserts `GLIBC_* <= 2.31`) and stages `build/release/`.
- `package-smoke.sh` — checks `SHA256SUMS.txt`, extracts tarball, tests FastDL `/healthz` + `/rpg`, and re-checks `GLIBC_*`.
- `release-github.sh` — validates/extracts `CHANGELOG.md`, verifies annotated SemVer tags, downloads & verifies `reze-assets-1.0.0.tar.gz` from `assets-v1.0.0`, checks release immutability, renders release notes, creates the GitHub Release, and uploads all 6 artifacts via GitHub REST API.
- `trigger-website-sync.sh` — sends an authenticated-by-URL `POST` to `CF_WEBSITE_DEPLOY_HOOK` without logging the secret.

---

## 2. Immutable Binary Mirrors (Non-SemVer Releases)

Two non-SemVer prereleases (`--latest=false`) replace legacy GitLab Generic
Packages without triggering `.github/workflows/release.yml` (`tags: ['v*']`):

- **`assets-v1.0.0`:** `reze-assets-1.0.0.tar.gz` and `reze-assets-1.0.0.tar.gz.sha256`
- **`vendor-mirrors`:** `yapb-4.8.1439-linux.tar.xz`, `amxmodx-1.10.0-git5488-base-linux.tar.gz`, `amxmodx-1.10.0-git5488-cstrike-linux.tar.gz`

Every download verifies its SHA-256 digest pinned in `scripts/install_assets.py`.

---

## 3. Repository Secrets, Variables & Protections

| Name | Type | Used By | Purpose |
| --- | --- | --- | --- |
| `GITHUB_TOKEN` | Built-in | `release.yml`, `ci-builder.yml` | Push GHCR images & publish GitHub Releases (no PAT needed) |
| `CF_WEBSITE_DEPLOY_HOOK` | Secret | `website-sync.yml` | Cloudflare Workers Builds Deploy Hook URL (optional; skipped until set) |

`sonar.yml` authenticates via GitHub OIDC (`SonarSource/sonarqube-auth-action`,
`id-token: write`) and requires zero stored SonarQube secrets or variables.

Ensure the three GHCR packages (`ci-lint`, `ci-native`, `server`) under
`ghcr.io/loic-ck/reze/*` are set to **Public** so `ci.yml` and server operators
can pull without authentication.

---

## 4. Security, Caching & Maintenance

- **Secretless PRs:** `ci.yml` declares `permissions: contents: read` and
  never accesses secrets, making it safe for external contributor PRs.
- **Full-SHA action pinning:** Every third-party GitHub Action is pinned to a
  40-character commit SHA.
- **Rapid-push cancellation:** `ci.yml` sets `cancel-in-progress: true` for
  pull requests and `false` for `main` / releases.
- **Automated dependency updates (GitHub Dependabot):** Native Dependabot
  reads [`.github/dependabot.yml`](../.github/dependabot.yml) monthly and opens
  grouped PRs for GitHub Actions, `scripts/docker/*Dockerfile` (ignoring major
  `debian` and `node` bumps to preserve the `bullseye-slim` `GLIBC <= 2.31` and
  `trixie-slim` baselines), and `deploy/compose.yaml` (ignoring the
  parameterized self-published `ghcr.io/loic-ck/reze/server` image). Pinned SDK
  commits (`scripts/fetch-sdk.sh`), server stack artifacts
  (`scripts/install_assets.py`), and inline workflow scanner/SBOM images
  (`gitleaks`, `trivy`, `syft`) are updated manually with SHA-256 verification.
- **GitHub Actions 60-day cron pause:** GitHub disables scheduled workflows
  after 60 days without commits. Check **Actions → Nightly E2E & Stress →
  Enable workflow** if inactive.
- **Why HLDS `.scenario` tests run on self-hosted runner only:** Valve HLDS
  AppID `90` cannot be redistributed inside CI images; full `.scenario` E2E
  sweeps run on the self-hosted `x86_64` runner via `nightly-e2e.yml`.

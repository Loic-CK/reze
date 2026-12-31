# ADR 0005: Migrate CI/CD, Container Registry, and Releases to GitHub Actions & GHCR

- **Status:** Accepted
- **Date:** 2026-12-31

## Context

[ADR 0002](0002-cloud-build-always-free-ci.md) moved CI/CD off GitLab shared
runners onto Google Cloud Build (2nd gen) to avoid GitLab's 400 min/month free
tier limit. That architecture worked well, but required maintaining a separate
GCP project, Secret Manager tokens (`gitlab-ci-token` annual rotation), custom
GCS `ccache` archive scripts, a GitLab→GitHub push mirror, and a second
workflow (`.github/workflows/mirror-release.yml`) to mirror releases onto GitHub.

With the repository consolidating on GitHub (`Loic-CK/reze`, public) under the
maintainer's GitHub Education Pro plan:
- Public repositories receive unlimited free GitHub Actions minutes and free
  public GHCR storage (`ghcr.io/loic-ck/reze/*`).
- Built-in `GITHUB_TOKEN` authenticates GHCR pushes and GitHub Release uploads
  with zero long-lived PAT rotation.
- Native `concurrency`, `actions/cache`, and Private Vulnerability Reporting
  eliminate custom GCP glue scripts.

## Decision

Migrate canonical source control, issues, roadmap sync, CI/CD, container
registry, and binary releases to **GitHub** (`https://github.com/Loic-CK/reze`):

- **Workflows (`.github/workflows/`):** Replace `cloudbuild*.yaml` with
  `ci.yml` (secretless PR/push verification), `release.yml` (tag-triggered
  GHCR + Trivy + Syft SBOM + GitHub Release), `ci-builder.yml` (pre-baked
  `ci-lint:trixie` and `ci-native:bullseye` images on GHCR), `sonar.yml`
  (`main`-only SonarCloud), and `website-sync.yml` (Cloudflare Deploy Hook),
  alongside the existing self-hosted `nightly-e2e.yml`. See
  [`docs/GITHUB_CI.md`](../GITHUB_CI.md).
- **Immutable binary mirrors:** Host `reze-assets-1.0.0.tar.gz` and pinned
  YaPB/AMX Mod X tarballs on dedicated non-SemVer GitHub Release tags
  (`assets-v1.0.0` and `vendor-mirrors`, `--latest=false`) verified against the
  SHA-256 digests in `scripts/install_assets.py`.
- **Roadmap sync:** Replace `scripts/sync_roadmap_gitlab.py` with
  `scripts/sync_roadmap_github.py` (`gh api`).

## Consequences

- **Positive:** Single platform for code, issues, PRs, CI/CD, container images,
  SBOMs, and releases; zero PAT rotation; native PR cancellation and `ccache`
  caching via `actions/cache`; retires GCP Cloud Build triggers, Secret Manager
  tokens, GCS cache scripts, and the GitLab push mirror.
- **Negative / Trade-offs:** GitHub has no separate Generic Package Registry,
  so immutable asset/vendor mirrors live on non-SemVer prerelease tags. Older
  installers pinned to GitLab project `89494150` rely on GitLab staying
  readable during a deprecation grace window.

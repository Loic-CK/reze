# ADR 0002: Use GCP Cloud Build 2nd-Gen Always Free CI with Pre-Baked Images

- **Status:** Superseded by [0005](0005-github-actions-ghcr-ci.md)
- **Date:** 2026-12-18

## Context

ReZE builds a 32-bit `i386` C++20 Metamod-R plugin requiring `GLIBC <= 2.31` compatibility (Debian 11 Bullseye), runs Python/Shell/JS hygiene checks, validates ABI contracts and SDK unit tests, packages release tarballs, pushes container images to `registry.gitlab.com/reze-cs/reze`, and triggers the `reze-website` Cloudflare Workers rebuild on documentation changes.

GitLab shared runners impose tight free-tier minute quotas (and credit-card verification requirements) that can interrupt routine MRs and multi-target builds. Re-installing `g++-multilib`, `cmake`, and fetching pinned SDKs on every job would also waste minutes and introduce external network flakiness.

## Decision

Run CI/CD on **Google Cloud Build (2nd gen)** within the **Always Free** quota (`e2-standard-2`, **2,500 build-minutes/month**) and disable GitLab shared runners in [`.gitlab-ci.yml`](../../.gitlab-ci.yml) (`workflow: rules: - when: never`). Details live in [GCP_CI.md](../GCP_CI.md).

Implementation choices:
- **Pre-baked CI images ([`cloudbuild.ci-builder.yaml`](../../cloudbuild.ci-builder.yaml)):** Build and cache two dedicated images in GitLab Container Registry: `ci-lint:trixie` and `ci-native:bullseye` (with pre-baked `/opt/reze-sdk`, `g++ -m32`, and `python3`). Rebuilt only when `ci-builder.Dockerfile`, `scripts/fetch-sdk.sh`, or `scripts/lib/paths.sh` changes on `main`.
- **Pipeline split:**
  - [`cloudbuild.yaml`](../../cloudbuild.yaml) — secretless PR/MR and `main` verification (skips native steps on docs/CI-only diffs via `scripts/ci/should-skip-branch-build.sh`, failing open on shallow push clones).
  - [`cloudbuild.release.yaml`](../../cloudbuild.release.yaml) — tag-triggered (`vX.Y.Z`, `-beta.N`, `-rc.N`) release build, `GLIBC <= 2.31` gate, Generic Package upload, image push, and GitLab Release.
  - [`cloudbuild.website-sync.yaml`](../../cloudbuild.website-sync.yaml) — filtered docs-only webhook trigger to Cloudflare Workers.
- **Always Free guardrails:** Default machine pool only (no `options.machineType`), `options.logging: CLOUD_LOGGING_ONLY` (no GCS log buckets), images stored in GitLab Registry (no GCP Artifact Registry costs), and minimal Secret Manager entries (`gitlab-ci-token`, optional `cf-website-deploy-hook`).

## Consequences

- **Positive:** Predictable zero-cost CI under 2,500 min/month, fast startup without repeated `apt-get` or SDK fetches, clean separation between secretless MR builds and release builds, and least-privilege defaults (external contributor MRs require `/gcbrun`).
- **Negative / Trade-offs:** Cloud Build 2nd-gen triggers lack a built-in "cancel previous build on new push" toggle, so rapid pushes must be cancelled manually or with an optional elevated-permission step (intentionally omitted from secretless `cloudbuild.yaml`).
- **Operational requirement:** Maintain a `$1` GCP billing budget alert and watch Cloudflare Workers Free build-minutes (3,000/month). GitHub Actions is used only for read-only mirror release publishing (`.github/workflows/mirror-release.yml`) and optional self-hosted nightly E2E.

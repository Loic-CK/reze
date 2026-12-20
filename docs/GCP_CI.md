# GCP Cloud Build CI/CD

ReZE runs CI/CD on **Google Cloud Build** (2,500 Always Free build-minutes/month on `e2-standard-2`) and publishes packages, container images, and releases to `gitlab.com/reze-cs/reze`. GitLab shared runners are disabled in [`.gitlab-ci.yml`](../.gitlab-ci.yml) (`workflow: rules: - when: never`).

---

## 1. Pipelines & Helper Scripts

| Config | Trigger | Purpose |
| --- | --- | --- |
| [`cloudbuild.yaml`](../cloudbuild.yaml) | Push to `^main$` (`reze-ci-main`) & MRs targeting `^main$` (`reze-ci-mr`, `/gcbrun` required for external contributors) | Secretless verification: `secret-scan` (`gitleaks`), `gitops-check.sh --skip-build`, `unittest`, i386 build, `native-abi-contract` (`REZE_REQUIRE_NATIVE_BINARIES=1`), `native-sdk-tests` (`REZE_REQUIRE_SDK_TESTS=1` C++ `train_unblock_host_test.cpp`), tarball smoke test (skips native steps on docs/CI-only diffs) |
| [`cloudbuild.release.yaml`](../cloudbuild.release.yaml) | `vX.Y.Z`, `-beta.N`, `-rc.N` tags (`reze-release-tag`) | Wave-1 `check-changelog` + full check + i386 glibc-2.31 build + `native-abi-contract` gate + asset fetch + GitLab Generic Package upload + container boot smoke test + Trivy scan + Syft CycloneDX SBOM + `.sha256` generation + `server:<tag>` & channel (`:latest`/`:beta`/`:rc`) push + `upload-sbom` (`reze-server-sbom` Generic Package) + GitLab Release (linking packages, SBOM, and checksums) |
| [`cloudbuild.ci-builder.yaml`](../cloudbuild.ci-builder.yaml) | Changes to `ci-builder.Dockerfile`, `fetch-sdk.sh`, or `scripts/lib/paths.sh` on `main` (`reze-ci-images`) | Rebuilds `ci-lint:bookworm` (with `python3-yaml`) and `ci-native:bullseye` with pre-baked `/opt/reze-sdk` |
| [`cloudbuild.website-sync.yaml`](../cloudbuild.website-sync.yaml) | Changes to `README.md`, `docs/**`, `CHANGELOG.md`, `rpg.json`, or `reze.d.ts` on `main` (`reze-website-sync`) | Fires the Cloudflare Workers Deploy Hook (`cf-website-deploy-hook`) to rebuild `reze.lolocloud.xyz` |
| [`cloudbuild.sonar.yaml`](../cloudbuild.sonar.yaml) | Push to `^main$` matching `native/**`, `scripts/**`, `configs/reze/**`, `tests/**`, or Sonar config (`reze-sonar-main`, optional) | Secret-isolated SonarQube Cloud scan (exports `compile_commands.json` + pinned `sonar-scanner-cli`); see [`docs/SONARQUBE.md`](SONARQUBE.md) |

Helper scripts in `scripts/ci/`:
- `check-release-line.sh` — verifies `VERSION` has a matching release tag.
- `check-glibc.sh` — verifies an ELF binary references only `GLIBC_*` symbol versions ≤ 2.31 (Debian 11 / Ubuntu 20.04+ HLDS hosts); used by `build-and-package.sh` for both shipped `.so` files.
- `should-skip-branch-build.sh` — skips native C++ steps on docs/CI-only changes using: (1) explicit `PREV_SHA`/`BEFORE_SHA` (local diff or GitLab compare API), (2) `BASE_BRANCH` from Cloud Build's `$_BASE_BRANCH` on `reze-ci-mr` (local `git merge-base` or GitLab 3-dot `compare?straight=false`), or (3) local `HEAD~1`. On shallow `reze-ci-main` push clones (where 2nd-gen GitLab push triggers expose no `BEFORE_SHA`), it intentionally fails open so multi-commit pushes ending in docs never skip native builds. Callers that guarantee single-commit pushes and provide `origin` fetch credentials may opt into deepening `HEAD~1` via `REZE_CI_ALLOW_SHALLOW_PARENT_DIFF=1` (failing open if the parent commit cannot be fetched).
- `build-and-package.sh` — builds i386 `.so` on Bullseye (asserts `GLIBC_* <= 2.31`) and stages `build/release/`.
- `package-smoke.sh` — checks `SHA256SUMS.txt`, extracts tarball, tests FastDL `/healthz` + `/rpg`, and re-checks `GLIBC_*`.
- `release-gitlab.sh` — validates and extracts `CHANGELOG.md` sections (`check-changelog`, `extract-changelog`, reused by `.github/workflows/mirror-release.yml`), verifies annotated tags, fetches `reze-assets-1.0.0.tar.gz`, uploads Generic Packages (`upload-packages` for `reze-native` and `upload-sbom` for `reze-server-sbom`, each with filtered and paginated immutability checks), renders release notes, and publishes the GitLab Release with package and SBOM asset links.
- `trigger-website-sync.sh` — sends an authenticated-by-URL `POST` to `CF_WEBSITE_DEPLOY_HOOK` without logging the secret.

---

## 2. One-Time Setup

*(Replace `glpat-REPLACE_ME` and `YOUR_GCP_PROJECT_ID` below with your own GitLab token and GCP project ID before running.)*

1. **Create a GitLab Project Access Token** (`reze-cs/reze` → **Settings → Access Tokens**): `Maintainer` role, scopes `api`, `read_registry`, `write_registry`. Save locally with `chmod 600` (never commit):
   ```bash
   umask 077 && printf '%s' 'glpat-REPLACE_ME' > /tmp/reze-gitlab-token
   ```
2. **Connect GitLab.com in Cloud Build (2nd gen)** (`us-central1` host connection `gitlab` → link `reze-cs/reze` as `reze`).
3. **Provision triggers and builder images** with `scripts/gcp-ci-setup.sh`:
   ```bash
   ./scripts/gcp-ci-setup.sh \
     --project YOUR_GCP_PROJECT_ID --region us-central1 \
     --connection gitlab --repo reze \
     --gitlab-token-file /tmp/reze-gitlab-token --dry-run

   # Apply, then remove the local token file:
   ./scripts/gcp-ci-setup.sh \
     --project YOUR_GCP_PROJECT_ID --region us-central1 \
     --connection gitlab --repo reze \
     --gitlab-token-file /tmp/reze-gitlab-token
   rm -f /tmp/reze-gitlab-token
   ```
   Rerun this command to reconcile triggers in place whenever configs or the token change.
4. **Enable automatic `reze-website` sync (optional):** Create a Deploy Hook in Cloudflare (**Workers & Pages → `reze-website` → Settings → Builds → Deploy Hooks**), save the URL to a `chmod 600` temp file, and run:
   ```bash
   ./scripts/gcp-ci-setup.sh \
     --project YOUR_GCP_PROJECT_ID --region us-central1 \
     --connection gitlab --repo reze \
     --website-hook-file /tmp/reze-cf-hook --skip-image-build
   rm -f /tmp/reze-cf-hook
   ```

---

## 3. Always Free Guardrails & FinOps Monitoring

- **Default pool only:** Omit `options.machineType` (stays on `e2-standard-2`, 2,500 Always Free min/month).
- **No GCS log buckets:** All configs set `options.logging: CLOUD_LOGGING_ONLY`.
- **No GCP Artifact Registry storage:** Images store in `registry.gitlab.com/reze-cs/reze`.
- **Minimal Secret Manager:** Active secrets (`gitlab-ci-token` and optional `cf-website-deploy-hook`) stay within the Always Free tier (6 active versions / 10,000 accesses/month).
- **Cloud Build budget & quota monitoring:** Check monthly usage under **Cloud Console → Cloud Build → History** and **Billing → Reports**, and configure a `$1` billing budget alert (50% / 90% / 100% thresholds) so any overrun past the 2,500 Always Free min/month triggers an immediate email alert.
- **Cloudflare Workers build limits (`cloudbuild.website-sync.yaml`):** Workers Free includes **3,000 build-minutes/month** (1 concurrent build, 20-min timeout). The `reze-website-sync` trigger restricts fires via `includedFiles` so non-docs commits do not trigger rebuilds; monitor usage in **Cloudflare Dashboard → Workers & Pages → `reze-website` → Builds**.

### Rapid-Push Cancellation

Cloud Build 2nd-gen triggers do **not** offer a built-in "cancel previous build on new push" toggle. Two options apply:
- **Manual / CLI cancellation:** Run `gcloud builds list --ongoing --region=us-central1 --project=YOUR_GCP_PROJECT_ID` and `gcloud builds cancel <BUILD_ID>`.
- **Optional self-cancellation step (API):** Teams may prepend a `gcloud` step filtering `substitutions.TRIGGER_NAME` and `substitutions.BRANCH_NAME` (excluding the current `BUILD_ID`) and calling `gcloud builds cancel`. This requires granting the build service account `roles/cloudbuild.builds.editor`, so it is intentionally **not** enabled in secretless `cloudbuild.yaml` to preserve least privilege for external MRs.

### Token Rotation (1-Year `gitlab-ci-token`)

Rotate the GitLab Project Access Token (`api`, `read_registry`, `write_registry`) at **~11 months** before expiry (`reze-release-tag` and `reze-ci-images` depend on it):
1. Create a replacement token in GitLab (`reze-cs/reze` → **Settings → Access Tokens**) and save it with `umask 077` to `/tmp/reze-gitlab-token`.
2. Add the new Secret Manager version without rebuilding images or modifying triggers:
   ```bash
   ./scripts/gcp-ci-setup.sh \
     --project YOUR_GCP_PROJECT_ID --region us-central1 \
     --skip-image-build --skip-triggers \
     --gitlab-token-file /tmp/reze-gitlab-token
   rm -f /tmp/reze-gitlab-token
   ```
3. Verify the next `reze-ci-images` or `reze-release-tag` build succeeds using the new version.
4. Revoke the old token in GitLab and disable the previous Secret Manager version (`gcloud secrets versions disable <OLD_VERSION> --secret=gitlab-ci-token --project=YOUR_GCP_PROJECT_ID`) to stay within the 6 active versions Always Free cap.

### Automated Dependency Updates (Mend-Hosted Renovate App)

ReZE keeps GitLab shared runners disabled ([`.gitlab-ci.yml`](../.gitlab-ci.yml)) and uses the **Mend-hosted Renovate GitLab.com OAuth app**, consuming **0 Cloud Build minutes** and **0 GitLab CI minutes**. It reads [`renovate.json`](../renovate.json), which schedules grouped CI/container/scanner updates **monthly** (`prHourlyLimit: 1`, `prConcurrentLimit: 2`), locks `bullseye-slim` (`GLIBC <= 2.31`) and `bookworm-slim` base lines, and requires `dependencyDashboardApproval: true` before opening MRs for manual-SHA SDK/stack bumps (`scripts/fetch-sdk.sh`, `scripts/install_assets.py`).

### Builder Image Pinning (`_CI_LINT_IMAGE_REF` / `_CI_NATIVE_IMAGE_REF`)

[`cloudbuild.yaml`](../cloudbuild.yaml) pins `_CI_LINT_IMAGE_REF` (`ci-lint:bookworm@sha256:...`) and `_CI_NATIVE_IMAGE_REF` (`ci-native:bullseye@sha256:...`) to immutable manifest digests published by `reze-ci-images` ([`cloudbuild.ci-builder.yaml`](../cloudbuild.ci-builder.yaml)). To refresh the pinned digests after `reze-ci-images` pushes new images:

1. Inspect the published manifest digests:
   ```bash
   docker buildx imagetools inspect registry.gitlab.com/reze-cs/reze/ci-lint:bookworm
   docker buildx imagetools inspect registry.gitlab.com/reze-cs/reze/ci-native:bullseye
   ```
2. Update `_CI_LINT_IMAGE_REF='ci-lint:bookworm@sha256:<digest>'` and `_CI_NATIVE_IMAGE_REF='ci-native:bullseye@sha256:<digest>'` in `cloudbuild.yaml` and commit (or override on the Cloud Build trigger for a one-off test).

### Why Full HLDS E2E Scenarios Do Not Run in Cloud Build

Cloud Build intentionally runs only unit tests, `native-abi-contract`, `native-sdk-tests`, and FastDL `package-smoke` — **not** the full `tests/*.scenario` HLDS suites. Valve's HLDS AppID 90 cannot be redistributed inside CI builder images, and downloading + booting HLDS anonymously via SteamCMD on every MR would exceed the 2,500 Always Free min/month budget and degrade PR latency. Full `.scenario` E2E, FastDL bridge, and 32-slot stress checks run on the self-hosted x86_64 runner via [`scripts/run-nightly-e2e.sh`](../scripts/run-nightly-e2e.sh) (triggered by [`.github/workflows/nightly-e2e.yml`](../.github/workflows/nightly-e2e.yml)).

### GitHub Actions 60-Day Cron Pause

GitHub automatically disables scheduled workflows after **60 days without repository commits**. If the read-only GitHub mirror goes quiet, check **Actions → Nightly E2E & Stress → Enable workflow** (or trigger `workflow_dispatch` manually) for [`.github/workflows/nightly-e2e.yml`](../.github/workflows/nightly-e2e.yml). Tag-triggered `.github/workflows/mirror-release.yml` is unaffected.

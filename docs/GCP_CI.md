# ReZE CI on Google Cloud Build (Always Free Tier)

ReZE runs CI/CD on **Google Cloud Build** (2,500 Always Free build-minutes/month on the default `e2-standard-2` pool) while continuing to publish release packages, container images, and GitLab Releases back to `gitlab.com/LoicCK/reze`.

GitLab shared-runner pipelines are explicitly disabled in [`.gitlab-ci.yml`](../.gitlab-ci.yml) (`workflow: rules: - when: never`) so zero GitLab compute minutes are consumed.

---

## 1. Pipeline Architecture & Optimizations

| Config | Trigger | Purpose | Key Optimizations |
| --- | --- | --- | --- |
| [`cloudbuild.yaml`](../cloudbuild.yaml) | Push to `^main$` (and MRs) | Hygiene, unit tests, i386 build, tarball smoke; publishes only an exact beta/RC tag on `HEAD` | The existing main trigger provides prerelease publication without depending on a separately reconciled tag filter; ordinary later commits do not republish an ancestor tag |
| [`cloudbuild.release.yaml`](../cloudbuild.release.yaml) | Stable SemVer tag | Full verification, Generic Package upload, immutable image, `:latest`, GitLab Release | Tag-triggered stable path; it remains capable of an explicitly manual prerelease build |
| [`cloudbuild.ci-builder.yaml`](../cloudbuild.ci-builder.yaml) | Push to `^main$` touching `scripts/docker/ci-builder.Dockerfile` or `scripts/fetch-sdk.sh` | Rebuilds `ci-lint:bookworm` and `ci-native:bullseye` images | Eliminates repeated `apt-get install` and GitHub SDK clones (`/opt/reze-sdk` pre-baked) from every build |

### Modular Helper Scripts (`scripts/ci/`)

- `scripts/ci/check-release-line.sh`: verifies that the current `VERSION` has a
  matching annotated/local or GitLab tag, so a missing release tag fails branch
  CI instead of silently producing no release build.
- `scripts/ci/should-skip-branch-build.sh`: skips native builds for docs-only
  commits and writes `.ci-release-tag` only when the current beta/RC `VERSION`
  tag points exactly at the build commit. This marker enables the conditional
  release waves in the main pipeline.
- `scripts/ci/build-and-package.sh`: reuses `/opt/reze-sdk` when `scripts/fetch-sdk.sh` hash matches, builds 32-bit `reze_mm_i386.so` on Debian Bullseye (glibc 2.31), checks `GLIBC_* <= 2.31`, and stages `build/release/`.
- `scripts/ci/package-smoke.sh`: validates `SHA256SUMS.txt`, extracts tarball into a fresh `hlds/cstrike/` layout, checks FastDL `/healthz` + `/rpg`, and re-asserts `GLIBC_* <= 2.31`.
- `scripts/ci/release-gitlab.sh`: downloads `reze-assets-1.0.0.tar.gz`, uploads Generic Package artifacts, renders `CHANGELOG.md` notes, and creates/updates the GitLab Release via REST API v4.

Prerelease tags such as `v3.0.0-beta.1` publish `server:v3.0.0-beta.1` and
advance `server:beta`; they never advance `server:latest`. Stable `vX.Y.Z` tags
continue to publish the immutable tag and advance `:latest`.

---

## 2. One-Time Setup (~5 Minutes)

### Step 1: Create a GitLab Project Access Token

In GitLab (`LoicCK/reze` -> **Settings -> Access Tokens -> Add new token**):

- **Name**: `gcp-cloud-build`
- **Role**: `Maintainer` (required to create/update Releases and push to Container/Package Registry)
- **Scopes**: `api`, `read_registry`, `write_registry`

Save the token temporarily to a local `chmod 600` file (never commit it):

```bash
umask 077
printf '%s' 'glpat-REPLACE_ME' > /tmp/reze-gitlab-token
```

### Step 2: Link GitLab.com in Cloud Build (2nd Gen)

In Google Cloud Console (**Cloud Build -> Repositories -> 2nd gen**):

1. Click **Create host connection** -> select **GitLab.com**, choose region `us-central1`, name it `gitlab` (or your preferred connection name), and authorize GitLab OAuth.
2. Click **Link repositories** on the `gitlab` connection -> select `LoicCK/reze` (linked repository name: `reze`).

### Step 3: Run `scripts/gcp-ci-setup.sh`

Preview commands first with `--dry-run`, then execute:

```bash
./scripts/gcp-ci-setup.sh \
  --project YOUR_GCP_PROJECT_ID \
  --region us-central1 \
  --connection gitlab \
  --repo reze \
  --gitlab-token-file /tmp/reze-gitlab-token \
  --dry-run

# Apply once satisfied:
./scripts/gcp-ci-setup.sh \
  --project YOUR_GCP_PROJECT_ID \
  --region us-central1 \
  --connection gitlab \
  --repo reze \
  --gitlab-token-file /tmp/reze-gitlab-token

rm -f /tmp/reze-gitlab-token
```

What this does:

1. Enables `cloudbuild.googleapis.com` and `secretmanager.googleapis.com`.
2. Creates the Secret Manager secret `gitlab-ci-token` and grants `roles/secretmanager.secretAccessor` to the Cloud Build service account.
3. Builds and pushes `registry.gitlab.com/loicck/reze/ci-lint:bookworm` and `registry.gitlab.com/loicck/reze/ci-native:bullseye`.
4. Creates the three Cloud Build triggers (`reze-ci-main`, `reze-release-tag`, `reze-ci-images`).

Whenever the release-tag regex, build config, or token secret changes, rerun this
command to reconcile the existing triggers in place. Reconciliation also
re-enables managed triggers that were previously disabled. Verify the final
`reze-release-tag` event filter accepts stable `vX.Y.Z` tags. Beta and RC tags
are published by the continuously active main trigger when the annotated tag
points exactly at the pushed commit, so an unreconciled prerelease tag filter
cannot suppress them.

---

## 3. Staying 100% Within GCP Always Free Limits

- **Cloud Build compute**: All three `cloudbuild*.yaml` files omit `options.machineType`, using the default **`e2-standard-2`** pool (**2,500 free build-minutes/month**, billed per second). Do **not** set `E2_HIGHCPU_8` or `E2_HIGHCPU_32` unless you want paid builds.
- **No GCS logs bucket**: All configs set `options.logging: CLOUD_LOGGING_ONLY` (Cloud Logging includes 50 GiB/month Always Free ingestion) so no Cloud Storage buckets are created or billed.
- **No GCP Artifact Registry storage**: All container images (`ci-lint`, `ci-native`, `server`) are stored in GitLab's Container Registry (`registry.gitlab.com/loicck/reze`).
- **Secret Manager**: 1 active secret version (`gitlab-ci-token`) stays well within Secret Manager's Always Free tier (6 active versions & 10,000 access operations/month).
- **Recommended budget alert**: Set a $1/month GCP Billing Budget alert in Cloud Console so you are notified immediately if anything ever approaches a free-tier boundary.

# GCP Cloud Build CI/CD

ReZE runs CI/CD on **Google Cloud Build** (2,500 Always Free build-minutes/month on `e2-standard-2`) and publishes packages, container images, and releases to `gitlab.com/LoicCK/reze`. GitLab shared runners are disabled in [`.gitlab-ci.yml`](../.gitlab-ci.yml) (`workflow: rules: - when: never`).

---

## 1. Pipelines & Helper Scripts

| Config | Trigger | Purpose |
| --- | --- | --- |
| [`cloudbuild.yaml`](../cloudbuild.yaml) | Push to `^main$` | Secretless verification: `gitops-check.sh --skip-build`, `unittest`, i386 build, tarball smoke test (skips native build on docs/CI-only commits) |
| [`cloudbuild.release.yaml`](../cloudbuild.release.yaml) | `vX.Y.Z`, `-beta.N`, `-rc.N` tags | Full check + i386 glibc-2.31 build + asset fetch + GitLab Generic Package upload + `server:<tag>` & channel (`:latest`/`:beta`/`:rc`) push + GitLab Release |
| [`cloudbuild.ci-builder.yaml`](../cloudbuild.ci-builder.yaml) | Changes to `ci-builder.Dockerfile` or `fetch-sdk.sh` on `main` | Rebuilds `ci-lint:bookworm` and `ci-native:bullseye` with pre-baked `/opt/reze-sdk` |
| [`cloudbuild.website-sync.yaml`](../cloudbuild.website-sync.yaml) | Changes to `README.md`, `docs/**`, `CHANGELOG.md`, `rpg.json`, or `reze.d.ts` on `main` | Fires the Cloudflare Workers Deploy Hook (`cf-website-deploy-hook`) to rebuild `reze.lolocloud.xyz` |

Helper scripts in `scripts/ci/`:
- `check-release-line.sh` — verifies `VERSION` has a matching release tag.
- `check-glibc.sh` — verifies an ELF binary references only `GLIBC_*` symbol versions ≤ 2.31 (Debian 11 / Ubuntu 20.04+ HLDS hosts); used by `build-and-package.sh` for both shipped `.so` files.
- `should-skip-branch-build.sh` — skips native C++ builds on docs/CI-only commits.
- `build-and-package.sh` — builds i386 `.so` on Bullseye (asserts `GLIBC_* <= 2.31`) and stages `build/release/`.
- `package-smoke.sh` — checks `SHA256SUMS.txt`, extracts tarball, tests FastDL `/healthz` + `/rpg`, and re-checks `GLIBC_*`.
- `release-gitlab.sh` — fetches `reze-assets-1.0.0.tar.gz`, uploads Generic Packages, renders `CHANGELOG.md` notes, and publishes the GitLab Release.
- `trigger-website-sync.sh` — sends an authenticated-by-URL `POST` to `CF_WEBSITE_DEPLOY_HOOK` without logging the secret.

---

## 2. One-Time Setup

*(Replace `glpat-REPLACE_ME` and `YOUR_GCP_PROJECT_ID` below with your own GitLab token and GCP project ID before running.)*

1. **Create a GitLab Project Access Token** (`LoicCK/reze` → **Settings → Access Tokens**): `Maintainer` role, scopes `api`, `read_registry`, `write_registry`. Save locally with `chmod 600` (never commit):
   ```bash
   umask 077 && printf '%s' 'glpat-REPLACE_ME' > /tmp/reze-gitlab-token
   ```
2. **Connect GitLab.com in Cloud Build (2nd gen)** (`us-central1` host connection `gitlab` → link `LoicCK/reze` as `reze`).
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

## 3. Always Free Guardrails

- **Default pool only:** Omit `options.machineType` (stays on `e2-standard-2`, 2,500 free min/month).
- **No GCS log buckets:** All configs set `options.logging: CLOUD_LOGGING_ONLY`.
- **No GCP Artifact Registry storage:** Images store in `registry.gitlab.com/loicck/reze`.
- **Minimal Secret Manager:** Active secrets (`gitlab-ci-token` and optional `cf-website-deploy-hook`) stay within the Always Free tier (6 active versions / 10,000 accesses/month). Set a `$1` GCP billing budget alert.

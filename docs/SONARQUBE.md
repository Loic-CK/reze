# SonarQube Cloud Setup

ReZE uses **SonarQube Cloud** (free and unlimited for public MIT open-source
repositories, including C/C++ analysis) via a **separate `main`-only Cloud
Build pipeline** ([`cloudbuild.sonar.yaml`](../cloudbuild.sonar.yaml)). Keeping
SonarQube out of [`cloudbuild.yaml`](../cloudbuild.yaml) preserves secretless
execution for external Merge Request triggers.

## 1. Create the Project in SonarQube Cloud

1. Go to [sonarcloud.io](https://sonarcloud.io) and sign in with your **GitLab**
   account.
2. Create or select an organization linked to `gitlab.com/reze-cs`.
3. Import the `reze-cs/reze` repository.
4. Set the **Analysis Method** to **With other CI** (do *not* enable Automatic
   Analysis — C++20 requires CI-based analysis with `compile_commands.json`).
5. Record:
   - **Organization key** (`<ORG>`)
   - **Project key** (`<PROJECT_KEY>`)
6. Under **Administration → Analysis Method / Security**, generate a project
   token (`SONAR_TOKEN`) and save it temporarily to a `0600` file outside the
   repository (never commit it).

## 2. Register the Cloud Build Trigger (`reze-sonar-main`)

Store the token in Secret Manager and create/update the `reze-sonar-main`
trigger on `^main$`:

```bash
./scripts/gcp-ci-setup.sh \
  --project YOUR_GCP_PROJECT_ID \
  --skip-image-build \
  --enable-sonar \
  --sonar-org <ORG> \
  --sonar-project-key <PROJECT_KEY> \
  --sonar-token-file /path/to/sonar-token.txt
```

Delete the temporary token file right after the command succeeds. To preview
commands without mutating GCP, pass `--dry-run`.

Subsequent runs without `--sonar-token-file` reuse the existing
`sonar-token` Secret Manager secret (override with `--sonar-secret NAME`).

## 3. Running a Scan Locally

First generate `build/native/compile_commands.json`:

```bash
./scripts/build-native.sh
```

Then run the pinned scanner container (never echo or commit `SONAR_TOKEN`):

```bash
docker run --rm \
  -e SONAR_TOKEN="$SONAR_TOKEN" \
  -v "$PWD:/usr/src" \
  sonarsource/sonar-scanner-cli:12.5.0.4351_8.5.0@sha256:8bb84373f00346f9a579adb7ccb2999f8cd050ab7167fa9ae08a16069de03c84 \
  -Dsonar.organization=<ORG> \
  -Dsonar.projectKey=<PROJECT_KEY>
```

## 4. C++20 (`i386`) Notes

- [`scripts/build-native.sh`](../scripts/build-native.sh) passes
  `-DCMAKE_EXPORT_COMPILE_COMMANDS=ON`, producing
  `build/native/compile_commands.json` referenced by
  [`sonar-project.properties`](../sonar-project.properties).
- [`cloudbuild.sonar.yaml`](../cloudbuild.sonar.yaml) runs Python and JS
  coverage via [`scripts/run-coverage.sh`](../scripts/run-coverage.sh)
  (`--ci --out build/coverage`), producing
  `build/coverage/python-coverage.xml` (Cobertura XML) and
  `build/coverage/lcov.info` (Node `--test` LCOV across `tests/*_test.mjs`).
  Both paths are wired in
  [`sonar-project.properties`](../sonar-project.properties); non-instrumented
  shell, Dockerfile, and CI helper paths are listed in
  `sonar.coverage.exclusions`.
- `ci-lint:bookworm` ([`scripts/docker/ci-builder.Dockerfile`](../scripts/docker/ci-builder.Dockerfile))
  pre-bakes `default-jre-headless` and `python3-coverage` so `run-coverage` and
  `sonar-scan` avoid runtime `apt-get` installs once `reze-ci-images` rebuilds
  and publishes the updated image. The conditional `apt-get install` blocks in
  [`cloudbuild.sonar.yaml`](../cloudbuild.sonar.yaml) are compatibility
  fallbacks for older published `ci-lint:bookworm` tags only; `ci-lint` keeps
  these packages minimal (headless JRE only, no full JDK) to stay fast on
  Always Free `e2-standard-2` workers.
- `check-sonar-config` creates `/workspace/.sonar-scanner` with least-privilege
  ownership (`chown 1000:1000` and `chmod 0755`, matching the uid 1000 runtime
  user of `sonarsource/sonar-scanner-cli`) instead of world-writable `0777`.
- [`cloudbuild.sonar.yaml`](../cloudbuild.sonar.yaml) stages the pinned
  `sonarsource/sonar-scanner-cli` binaries into `/workspace/.sonar-scanner` and
  runs them inside `ci-lint:bookworm`.
  Because `ci-lint:bookworm` already bundles `g++-multilib`, `gcc-multilib`,
  Node 22, Python 3, and `git` — and `export-compile-commands` ensures
  `/workspace/sdk` exists — CFamily probes `/usr/bin/c++ -m32` and
  `/usr/bin/cc -m32` natively without needing a custom scanner image.
- In parallel with coverage and CMake, the token-free `fetch-history` step
  unshallows Cloud Build's shallow clone (falling back to `_GIT_REPO_URL` when
  needed) so SonarQube receives full Git SCM blame and auto-assignment history.
- Keep `_SONAR_WAIT_GATE` set to `'false'` until:
  1. All open MAJOR/CRITICAL/BLOCKER new-code security issues are fixed or
     formally reviewed (`new_security_rating == A`).
  2. Python and JS coverage reports import cleanly in SonarCloud (`new_coverage`
     reflects real test coverage rather than a synthetic `0.0%`).
  3. Three consecutive `main` runs of `reze-sonar-main` complete green with a
     passing Quality Gate and the maintainer approves enabling blocking mode.
  Once those exit criteria pass, enable blocking Quality Gate waits by setting
  `_SONAR_WAIT_GATE: 'true'` in `cloudbuild.sonar.yaml` (or overriding the
  trigger substitution `_SONAR_WAIT_GATE=true`).

## 5. Verify C++ incremental analysis

Run `./scripts/ci/sonar-cache-stats.sh PROJECT_ID` with Cloud Logging read access.
It labels each result with its build ID in newest-first log order. Compare the
`Analysis cache` hits across builds with similar C++ inputs. The symbolic
execution summary counts targets separately. A cold scan or a shared header
change can reduce reuse, so hit rates are diagnostic only. Missing summaries
return a nonzero status and do not imply zero hits.

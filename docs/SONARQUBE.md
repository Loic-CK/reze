# SonarQube Cloud Setup

ReZE uses **SonarQube Cloud** (free and unlimited for public MIT open-source
repositories, including C/C++ analysis) via a **separate `main`-only GitHub
Actions workflow** ([`.github/workflows/sonar.yml`](../.github/workflows/sonar.yml)).
Keeping SonarQube out of [`.github/workflows/ci.yml`](../.github/workflows/ci.yml)
preserves secretless execution for external Pull Request builds.

## 1. Create the Project in SonarQube Cloud

1. Go to [sonarcloud.io](https://sonarcloud.io) and sign in with your **GitHub**
   account.
2. Create or select an organization linked to `Loic-CK`.
3. Import the `Loic-CK/reze` repository.
4. Set the **Analysis Method** to **With GitHub Actions** (do *not* enable
   Automatic Analysis — C++20 requires CI-based analysis with
   `compile_commands.json`).
5. Under **Administration → Analysis Method**, leave **Automatic Analysis**
   **OFF** (C++20 requires CI-based analysis with `compile_commands.json`) and
   enable **Secretless analysis for GitHub Actions** (OIDC).

## 2. OIDC Secretless Authentication (Zero Stored Secrets)

[`.github/workflows/sonar.yml`](../.github/workflows/sonar.yml) runs only on
`main` pushes and manual `workflow_dispatch` (never on external PRs). It grants
`id-token: write` and invokes `SonarSource/sonarqube-auth-action` (pinned to a
40-character SHA with `export-env: 'false'`) immediately before scanning to:

- Mint a short-lived (30-minute), project-scoped `SONAR_TOKEN` via GitHub OIDC.
- Retrieve `organization` and `project-key` dynamically from the bound project.

No static `SONAR_TOKEN`, `SONAR_ORG`, or `SONAR_PROJECT_KEY` GitHub secrets or
repository variables are required.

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
- [`.github/workflows/sonar.yml`](../.github/workflows/sonar.yml) runs Python
  and JS coverage via [`scripts/run-coverage.sh`](../scripts/run-coverage.sh)
  (`--ci --out build/coverage`), producing
  `build/coverage/python-coverage.xml` (Cobertura XML) and
  `build/coverage/lcov.info` (Node `--test` LCOV across `tests/*_test.mjs`).
  Both paths are wired in
  [`sonar-project.properties`](../sonar-project.properties); non-instrumented
  shell, Dockerfile, and CI helper paths are listed in
  `sonar.coverage.exclusions`.
- `ci-lint:trixie` ([`scripts/docker/ci-builder.Dockerfile`](../scripts/docker/ci-builder.Dockerfile))
  pre-bakes `default-jre-headless`, `python3-coverage`, and the digest-pinned
  SonarScanner CLI so `sonar.yml` avoids runtime downloads once `ci-builder.yml`
  publishes the image to GHCR.
- Checkout runs with `fetch-depth: 0` so SonarQube receives full Git SCM blame
  and auto-assignment history.
- Keep `SONAR_WAIT_GATE` set to `'false'` in `.github/workflows/sonar.yml` until:
  1. All open MAJOR/CRITICAL/BLOCKER new-code security issues are fixed or
     formally reviewed (`new_security_rating == A`).
  2. Python and JS coverage reports import cleanly in SonarCloud (`new_coverage`
     reflects real test coverage rather than a synthetic `0.0%`).
  3. Three consecutive `main` runs complete green with a passing Quality Gate
     and the maintainer approves enabling blocking mode.

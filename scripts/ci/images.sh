#!/usr/bin/env bash
# Canonical digest-pinned CI builder images published to GHCR by ci-builder.yml.
# Sourced by scripts/ci/ensure-ci-image.sh (and checked by tests/test_github_ci.py).

# shellcheck disable=SC2034
CI_LINT_IMAGE="${CI_LINT_IMAGE:-ghcr.io/loic-ck/reze/ci-lint:trixie@sha256:82189e0d9b33ff3c4b1ba3f7d5ce50c6ea0db8f553e8e7fdc81f2c936e9b0529}"
# shellcheck disable=SC2034
CI_NATIVE_IMAGE="${CI_NATIVE_IMAGE:-ghcr.io/loic-ck/reze/ci-native:bullseye@sha256:e30b982d91326099496053c236905d908a028872f01e4a9ba059b5c359421355}"

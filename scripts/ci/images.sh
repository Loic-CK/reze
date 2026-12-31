#!/usr/bin/env bash
# Canonical digest-pinned CI builder images published to GHCR by ci-builder.yml.
# Sourced by scripts/ci/ensure-ci-image.sh (and checked by tests/test_github_ci.py).

# shellcheck disable=SC2034
CI_LINT_IMAGE="${CI_LINT_IMAGE:-ghcr.io/loic-ck/reze/ci-lint:trixie@sha256:27bcdfbaf4270c1cf44fe9093672bf277eeec31c6918ecf4a5c8cee55a55b624}"
# shellcheck disable=SC2034
CI_NATIVE_IMAGE="${CI_NATIVE_IMAGE:-ghcr.io/loic-ck/reze/ci-native:bullseye@sha256:fffa22cd4a9a872bc99705b2b131d15488d0f5cae60933a522fd42fdb6d9d108}"

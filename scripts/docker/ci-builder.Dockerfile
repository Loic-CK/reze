# syntax=docker/dockerfile:1
#
# Pre-baked CI images for GitHub Actions (published to GHCR).
# Eliminates repeated apt-get installs and GitHub SDK clones on every build.
#
# Targets:
#   - ci-lint   (node:24-trixie-slim): gitops-check, Python/Node/C++ unit tests, package smoke
#   - ci-native (debian:bullseye-slim):  glibc 2.31 32-bit i386 C++20 native builds + pre-fetched SDKs

FROM sonarsource/sonar-scanner-cli:12.5.0.4351_8.5.0@sha256:8bb84373f00346f9a579adb7ccb2999f8cd050ab7167fa9ae08a16069de03c84 AS scanner

FROM node:24-trixie-slim@sha256:fc3d17e5f2086c620cceb5410af6a7b1e44e6e3079865fbd991101784c896fe6 AS ci-lint

ENV DEBIAN_FRONTEND=noninteractive

RUN apt-get update -qq \
    && apt-get install -y -qq --no-install-recommends \
        bash \
        binutils \
        ca-certificates \
        curl \
        default-jre-headless \
        g++-multilib \
        git \
        python3 \
        python3-coverage \
        python3-yaml \
        shellcheck \
    && rm -rf /var/lib/apt/lists/*

COPY --from=scanner /opt/sonar-scanner/bin/ /opt/sonar-scanner/bin/
COPY --from=scanner /opt/sonar-scanner/conf/ /opt/sonar-scanner/conf/
COPY --from=scanner /opt/sonar-scanner/lib/ /opt/sonar-scanner/lib/
RUN /opt/sonar-scanner/bin/sonar-scanner --version

FROM debian:bullseye-slim@sha256:e5b6442dd2e9684cf5e87d8338b5968f3b348636fc0be6d7850a381e3731a2bd AS ci-native

# Debian 11 (bullseye) ships a glibc 2.31 toolchain, ensuring reze_mm_i386.so
# never links against GLIBC_* symbols newer than 2.31. Bullseye reached
# end-of-LTS, so packages are served from archive.debian.org.
ENV DEBIAN_FRONTEND=noninteractive \
    REZE_PREBAKED_SDK_DIR=/opt/reze-sdk

RUN for f in /etc/apt/sources.list /etc/apt/sources.list.d/*.list /etc/apt/sources.list.d/*.sources; do \
        if [ -f "$f" ]; then \
            sed -i 's|deb\.debian\.org|archive.debian.org|g; s|security\.debian\.org|archive.debian.org|g' "$f"; \
        fi; \
    done \
    && apt-get -o Acquire::Check-Valid-Until=false update -qq \
    && apt-get install -y -qq --no-install-recommends \
        binutils \
        ca-certificates \
        ccache \
        cmake \
        curl \
        file \
        g++-multilib \
        gcc-multilib \
        git \
        ninja-build \
        python3 \
        rsync \
    && rm -rf /var/lib/apt/lists/*

# Pre-fetch the pinned upstream SDKs (metamod-r, quickjs-ng, regamedll, rehlds)
# and record the combined sha256 of scripts/fetch-sdk.sh and scripts/lib/paths.sh
# so CI reuses /opt/reze-sdk instantly whenever neither file has changed.
SHELL ["/bin/bash", "-o", "pipefail", "-c"]

COPY scripts/fetch-sdk.sh /tmp/reze-sdk-fetch/scripts/fetch-sdk.sh
COPY scripts/lib/paths.sh /tmp/reze-sdk-fetch/scripts/lib/paths.sh
RUN chmod +x /tmp/reze-sdk-fetch/scripts/fetch-sdk.sh \
    && REZE_SDK_ROOT=/opt/reze-sdk /tmp/reze-sdk-fetch/scripts/fetch-sdk.sh \
    && sha256sum /tmp/reze-sdk-fetch/scripts/fetch-sdk.sh /tmp/reze-sdk-fetch/scripts/lib/paths.sh | awk '{print $1}' | sha256sum | awk '{print $1}' > /opt/reze-sdk/.fetch-sdk.sha256 \
    && rm -rf /tmp/reze-sdk-fetch

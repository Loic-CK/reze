# syntax=docker/dockerfile:1
#
# Pre-baked CI images for GCP Cloud Build (Always Free e2-standard-2 workers).
# Eliminates repeated apt-get installs and GitHub SDK clones on every build.
#
# Targets:
#   - ci-lint   (node:22-bookworm-slim): gitops-check, Python/Node/C++ unit tests, package smoke
#   - ci-native (debian:bullseye-slim):  glibc 2.31 32-bit i386 C++20 native builds + pre-fetched SDKs

FROM node:22-bookworm-slim@sha256:bb1bfa8eeb0ecbb463fc52f1b689d147b73f53cc57ab6cf0d22eb27504e27070 AS ci-lint

ENV DEBIAN_FRONTEND=noninteractive

ADD --checksum=sha256:e356a5219f234da64b8589947e3a6f1ed9fc0906358c8d354d804bf3c0ff2f12 \
    https://curl.se/ca/cacert.pem /etc/ssl/certs/ca-certificates.crt

RUN chmod 0644 /etc/ssl/certs/ca-certificates.crt \
    && apt-get update -qq \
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


FROM debian:bullseye-slim@sha256:e5b6442dd2e9684cf5e87d8338b5968f3b348636fc0be6d7850a381e3731a2bd AS ci-native

# Debian 11 (bullseye) ships a glibc 2.31 toolchain, ensuring reze_mm_i386.so
# never links against GLIBC_* symbols newer than 2.31. Bullseye reached
# end-of-LTS, so packages are served from archive.debian.org.
ENV DEBIAN_FRONTEND=noninteractive \
    REZE_PREBAKED_SDK_DIR=/opt/reze-sdk

ADD --checksum=sha256:e356a5219f234da64b8589947e3a6f1ed9fc0906358c8d354d804bf3c0ff2f12 \
    https://curl.se/ca/cacert.pem /etc/ssl/certs/ca-certificates.crt

RUN chmod 0644 /etc/ssl/certs/ca-certificates.crt \
    && for f in /etc/apt/sources.list /etc/apt/sources.list.d/*.list /etc/apt/sources.list.d/*.sources; do \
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
COPY scripts/fetch-sdk.sh /tmp/reze-sdk-fetch/scripts/fetch-sdk.sh
COPY scripts/lib/paths.sh /tmp/reze-sdk-fetch/scripts/lib/paths.sh
RUN chmod +x /tmp/reze-sdk-fetch/scripts/fetch-sdk.sh \
    && REZE_SDK_ROOT=/opt/reze-sdk /tmp/reze-sdk-fetch/scripts/fetch-sdk.sh \
    && sha256sum /tmp/reze-sdk-fetch/scripts/fetch-sdk.sh /tmp/reze-sdk-fetch/scripts/lib/paths.sh | awk '{print $1}' | sha256sum | awk '{print $1}' > /opt/reze-sdk/.fetch-sdk.sha256 \
    && rm -rf /tmp/reze-sdk-fetch

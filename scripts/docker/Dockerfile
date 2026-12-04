# Same glibc 2.31 baseline as the release CI. SDK revisions/checksums stay in the
# existing fetch-sdk.sh and install_assets.py, not duplicated in the image.
FROM node:22-bullseye-slim@sha256:5736e7ef1f3f2109be7ef8aea0cbdf931804aee9a18c6760507b8ded078b25a9 AS node

FROM debian:bullseye-slim@sha256:e5b6442dd2e9684cf5e87d8338b5968f3b348636fc0be6d7850a381e3731a2bd AS dev

ADD --checksum=sha256:e356a5219f234da64b8589947e3a6f1ed9fc0906358c8d354d804bf3c0ff2f12 \
    https://curl.se/ca/cacert.pem /etc/ssl/certs/ca-certificates.crt

RUN chmod 0644 /etc/ssl/certs/ca-certificates.crt \
    && sed -i 's|http://deb\.debian\.org|https://archive.debian.org|g; s|http://security\.debian\.org|https://archive.debian.org|g' /etc/apt/sources.list \
    && dpkg --add-architecture i386 \
    && apt-get -o Acquire::Check-Valid-Until=false update -qq \
    && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends \
        g++-multilib gcc-multilib cmake ninja-build binutils \
        libc6:i386 libstdc++6:i386 libgcc-s1:i386 \
        ca-certificates curl git rsync file python3 shellcheck \
        tar xz-utils unzip p7zip-full unar libarchive-tools procps iproute2 util-linux gdb \
    && rm -rf /var/lib/apt/lists/* \
    && useradd --uid 1000 --create-home reze \
    && mkdir -p /workspace \
    && chown reze:reze /workspace

COPY entrypoint.sh /usr/local/bin/reze-container
COPY --from=node /usr/local/bin/node /usr/local/bin/node
RUN chmod 755 /usr/local/bin/reze-container
USER reze
WORKDIR /workspace
ENV HOME=/workspace/state/home \
    TMPDIR=/workspace/state/scratch \
    REZE_HLDS_ROOT=/workspace/state \
    REZE_SDK_ROOT=/workspace/state/sdk \
    REZE_BUILD_TYPE=RelWithDebInfo \
    FASTDL=0 \
    PORT=27099 \
    PYTHONDONTWRITEBYTECODE=1
ENTRYPOINT ["/usr/local/bin/reze-container"]
CMD ["doctor"]

# ARM64-native cross compiler for the i386 Metamod-R ABI. The output is never
# executed in this image; it is exported to an x86_64 development daemon.
FROM debian:bullseye-slim@sha256:e5b6442dd2e9684cf5e87d8338b5968f3b348636fc0be6d7850a381e3731a2bd AS cross

ADD --checksum=sha256:e356a5219f234da64b8589947e3a6f1ed9fc0906358c8d354d804bf3c0ff2f12 \
    https://curl.se/ca/cacert.pem /etc/ssl/certs/ca-certificates.crt

RUN chmod 0644 /etc/ssl/certs/ca-certificates.crt \
    && sed -i 's|http://deb\.debian\.org|https://archive.debian.org|g; s|http://security\.debian\.org|https://archive.debian.org|g' /etc/apt/sources.list \
    && apt-get -o Acquire::Check-Valid-Until=false update -qq \
    && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends \
        g++-i686-linux-gnu gcc-i686-linux-gnu libc6-dev-i386-cross \
        cmake ninja-build binutils ca-certificates curl git rsync file python3 shellcheck \
        tar xz-utils unzip \
    && rm -rf /var/lib/apt/lists/* \
    && useradd --uid 1000 --create-home reze \
    && mkdir -p /workspace \
    && chown reze:reze /workspace

COPY entrypoint.sh /usr/local/bin/reze-container
COPY --from=node /usr/local/bin/node /usr/local/bin/node
RUN chmod 755 /usr/local/bin/reze-container
USER reze
WORKDIR /workspace
ENV HOME=/workspace/state/home \
    TMPDIR=/workspace/state/scratch \
    REZE_HLDS_ROOT=/workspace/state \
    REZE_SDK_ROOT=/workspace/state/sdk \
    REZE_BUILD_TYPE=Release \
    CC=i686-linux-gnu-gcc \
    CXX=i686-linux-gnu-g++ \
    FASTDL=0 \
    PORT=27099 \
    PYTHONDONTWRITEBYTECODE=1
ENTRYPOINT ["/usr/local/bin/reze-container"]
CMD ["cross-build"]

# Network-facing runtime. ReHLDS and Steam are i386 and run natively on an
# x86_64 Docker engine. ARM emulation is rejected because Steam's filesystem
# module currently exits during interface initialization.
FROM debian:bullseye-slim@sha256:e5b6442dd2e9684cf5e87d8338b5968f3b348636fc0be6d7850a381e3731a2bd AS server-base

ADD --checksum=sha256:e356a5219f234da64b8589947e3a6f1ed9fc0906358c8d354d804bf3c0ff2f12 \
    https://curl.se/ca/cacert.pem /etc/ssl/certs/ca-certificates.crt

RUN chmod 0644 /etc/ssl/certs/ca-certificates.crt \
    && sed -i 's|http://deb\.debian\.org|https://archive.debian.org|g; s|http://security\.debian\.org|https://archive.debian.org|g' /etc/apt/sources.list \
    && dpkg --add-architecture i386 \
    && apt-get -o Acquire::Check-Valid-Until=false update -qq \
    && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends \
        bash ca-certificates curl libc6:i386 libgcc-s1:i386 libstdc++6:i386 \
        python3 procps iproute2 util-linux \
    && rm -rf /var/lib/apt/lists/* \
    && useradd --uid 1000 --create-home reze \
    && mkdir -p /workspace/state /workspace/source \
    && chown -R reze:reze /workspace

COPY server-entrypoint.sh /usr/local/bin/reze-server
RUN chmod 755 /usr/local/bin/reze-server

FROM server-base AS server-amd64
USER reze
WORKDIR /workspace
ENV HOME=/workspace/state/home \
    TMPDIR=/workspace/state/scratch \
    REZE_HLDS_ROOT=/workspace/state \
    PYTHONDONTWRITEBYTECODE=1
ENTRYPOINT ["/usr/local/bin/reze-server"]

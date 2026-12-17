# syntax=docker/dockerfile:1

FROM debian:bullseye-slim@sha256:e5b6442dd2e9684cf5e87d8338b5968f3b348636fc0be6d7850a381e3731a2bd

ARG REZE_TAG=unknown
LABEL org.opencontainers.image.title="ReZE dedicated server" \
      org.opencontainers.image.description="Portable x86_64 ReHLDS/ReZE server; Valve HLDS files bootstrap anonymously on first run" \
      org.opencontainers.image.version="${REZE_TAG}" \
      org.opencontainers.image.source="https://gitlab.com/LoicCK/reze"

ADD --checksum=sha256:e356a5219f234da64b8589947e3a6f1ed9fc0906358c8d354d804bf3c0ff2f12 \
    https://curl.se/ca/cacert.pem /etc/ssl/certs/ca-certificates.crt

RUN chmod 0644 /etc/ssl/certs/ca-certificates.crt \
    && sed -i 's|http://deb\.debian\.org|https://archive.debian.org|g; s|http://security\.debian\.org|https://archive.debian.org|g' /etc/apt/sources.list \
    && dpkg --add-architecture i386 \
    && apt-get -o Acquire::Check-Valid-Until=false update -qq \
    && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends \
        bash ca-certificates curl libc6:i386 libgcc-s1:i386 libstdc++6:i386 \
        p7zip-full unar libarchive-tools python3 rsync procps iproute2 util-linux \
    && rm -rf /var/lib/apt/lists/* \
    && useradd --uid 1000 --create-home reze \
    && mkdir -p /data /opt/reze/scripts /opt/reze/configs \
        /opt/reze-seed/hlds/cstrike /tmp/reze-release \
    && chown -R reze:reze /data /opt/reze /opt/reze-seed

# Stable layer: install-stack + reze-assets rarely change between releases, so
# placing them before VERSION and reze-native.tar.gz lets BuildKit reuse this
# layer across releases via --cache-from.
COPY --chown=reze:reze scripts/install_assets.py /opt/reze/scripts/
COPY --chown=reze:reze scripts/install/ /opt/reze/scripts/install/
COPY --chown=reze:reze build/docker/reze-assets.tar.gz /tmp/reze-assets/reze-assets.tar.gz

RUN python3 /opt/reze/scripts/install_assets.py install-stack \
        --hlds-dir /opt/reze-seed/hlds --cache-dir /opt/reze-seed/cache --no-amxx \
    && python3 /opt/reze/scripts/install_assets.py install-assets \
        --cstrike-dir /opt/reze-seed/hlds/cstrike --cache-dir /opt/reze-seed/cache \
        --assets-archive /tmp/reze-assets/reze-assets.tar.gz \
    && rm -rf /tmp/reze-assets /opt/reze-seed/cache

# Volatile release layer: changes on every ReZE release (fast ~2s rebuild).
COPY --chown=reze:reze start.sh VERSION /opt/reze/
COPY --chown=reze:reze scripts/fastdl.py scripts/fastdl.sh scripts/discord_bot.py scripts/discord-bot.sh /opt/reze/scripts/
COPY --chown=reze:reze scripts/lib/ /opt/reze/scripts/lib/
COPY --chown=reze:reze scripts/fastdl/ /opt/reze/scripts/fastdl/
COPY --chown=reze:reze scripts/discord_bot/ /opt/reze/scripts/discord_bot/
COPY --chown=reze:reze scripts/web/ /opt/reze/scripts/web/
COPY --chown=reze:reze configs/plugins-metamod-native.ini configs/plugins-metamod-coexistence.ini \
     configs/users.ini.example configs/server.cfg.example /opt/reze/configs/
COPY --chown=reze:reze scripts/docker/production-entrypoint.sh /usr/local/bin/reze-entrypoint
COPY --chown=reze:reze build/docker/reze-native.tar.gz /tmp/reze-release/reze-native.tar.gz

RUN chmod 755 /usr/local/bin/reze-entrypoint /opt/reze/start.sh /opt/reze/scripts/fastdl.sh /opt/reze/scripts/discord-bot.sh \
    && tar -xzf /tmp/reze-release/reze-native.tar.gz -C /opt/reze-seed/hlds/cstrike \
    && python3 /opt/reze/scripts/install_assets.py configure-cstrike \
        --repo-root /opt/reze --hlds-dir /opt/reze-seed/hlds --no-amxx --public-ip 127.0.0.1 \
    && rm -f /opt/reze-seed/hlds/cstrike/server.cfg \
    && rm -rf /tmp/reze-release

ENV HOME=/data/home \
    TMPDIR=/data/tmp \
    REZE_HLDS_ROOT=/data \
    REZE_SEED_DIR=/opt/reze-seed \
    FASTDL=0 \
    PORT=27099 \
    PYTHONDONTWRITEBYTECODE=1

USER reze
WORKDIR /data
EXPOSE 27099/udp 27099/tcp 8080/tcp
HEALTHCHECK --interval=30s --timeout=5s --start-period=15m --retries=3 \
    CMD pgrep -x hlds_linux >/dev/null || exit 1
ENTRYPOINT ["/usr/local/bin/reze-entrypoint"]

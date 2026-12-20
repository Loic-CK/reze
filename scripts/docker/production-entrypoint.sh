#!/usr/bin/env bash
set -euo pipefail

DATA_DIR="${REZE_DATA_DIR:-/data}"
SEED_DIR="${REZE_SEED_DIR:-/opt/reze-seed}"
HLDS_DIR="$DATA_DIR/hlds"
CSTRIKE_DIR="$HLDS_DIR/cstrike"
STEAMCMD_DIR="$DATA_DIR/steamcmd"
CACHE_DIR="$DATA_DIR/cache"
VERSION="$(tr -d ' \t\r\n' < /opt/reze/VERSION)"
MARKER="$DATA_DIR/.reze-seeded-version"

export HOME="$DATA_DIR/home"
export TMPDIR="$DATA_DIR/tmp"
export REZE_HLDS_ROOT="$DATA_DIR"
mkdir -p "$HOME" "$TMPDIR" "$CACHE_DIR" "$STEAMCMD_DIR" "$HLDS_DIR"

# NOTE: FASTDL_TRUSTED_PROXIES is intentionally not auto-derived from the
# container bridge gateway. Trusting the gateway would let any container on
# the bridge network spoof X-Forwarded-* headers. Operators running a real
# reverse proxy must set FASTDL_TRUSTED_PROXIES explicitly; otherwise the
# server keeps its loopback-only default.

base_hlds_present() {
    [[ -x "$HLDS_DIR/hlds_run" ]] \
        && [[ -f "$HLDS_DIR/libsteam_api.so" ]] \
        && [[ -f "$HLDS_DIR/valve/halflife.wad" ]] \
        && [[ -f "$CSTRIKE_DIR/cstrike.wad" ]] \
        && [[ -f "$CSTRIKE_DIR/maps/de_dust2.bsp" ]]
}

run_steamcmd() {
    local platform="${STEAM_PLATFORM:-}"
    if [[ -z "$platform" && -x "$STEAMCMD_DIR/linux64/steamcmd" ]]; then
        platform=linux64
    fi
    if [[ -n "$platform" ]]; then
        STEAM_PLATFORM="$platform" "$STEAMCMD_DIR/steamcmd.sh" "$@"
    else
        "$STEAMCMD_DIR/steamcmd.sh" "$@"
    fi
}

install_hlds() {
    if base_hlds_present && [[ "${REZE_UPDATE_HLDS:-0}" != "1" ]]; then
        echo "[reze-image] Reusing persisted HLDS AppID 90 installation."
        return
    fi
    if [[ ! -x "$STEAMCMD_DIR/steamcmd.sh" ]]; then
        echo "[reze-image] Installing SteamCMD from Valve's SHA-256 manifest."
        python3 /opt/reze/scripts/install_assets.py install-steamcmd \
            --steamcmd-dir "$STEAMCMD_DIR" \
            --cache-dir "$CACHE_DIR"
    fi

    local attempt=1 repaired=0 ok=0
    while (( attempt <= 5 )); do
        echo "[reze-image] SteamCMD AppID 90 attempt ${attempt}/5..."
        if run_steamcmd \
            +force_install_dir "$HLDS_DIR" \
            +login anonymous \
            +app_set_config 90 mod cstrike \
            +app_update 90 -beta steam_legacy validate \
            +quit 2>&1 | tee "$CACHE_DIR/steamcmd-output.log"; then
            if base_hlds_present; then ok=1; break; fi
        fi
        if (( repaired == 0 )) \
            && tail -20 "$HOME/Steam/logs/bootstrap_log.txt" 2>/dev/null \
                | grep -q 'http error 404 (client-download.steampowered.com/client/steam_cmd_linux)'; then
            echo "[reze-image] Repairing obsolete SteamCMD bootstrap from Valve's HTTPS CDN."
            python3 /opt/reze/scripts/install_assets.py install-steamcmd \
                --steamcmd-dir "$STEAMCMD_DIR" --cache-dir "$CACHE_DIR"
            repaired=1
        fi
        sleep 3
        ((attempt += 1))
    done
    if (( ok != 1 )); then
        echo "[reze-image] ERROR: SteamCMD could not install HLDS AppID 90." >&2
        echo "[reze-image] Diagnostics: $CACHE_DIR/steamcmd-output.log and $HOME/Steam/logs/" >&2
        return 1
    fi
}

seed_reze() {
    local previous="" needs_marker_update=0
    [[ -r "$MARKER" ]] && previous="$(tr -d ' \t\r\n' < "$MARKER")"
    if [[ "$previous" != "$VERSION" || "${REZE_UPDATE_HLDS:-0}" == "1" ]]; then
        echo "[reze-image] Applying bundled ReZE ${VERSION} server stack."
        if [[ -z "$previous" ]]; then
            rsync -a "$SEED_DIR/hlds/" "$HLDS_DIR/"
        else
            # Update managed binaries/code/assets while preserving owner-edited
            # server, plugin and player-admin configuration. Tracked ReZE
            # configs ARE refreshed from the image (so upgraded volumes pick up
            # new managed config files); only user-local files survive, using
            # the same protection set as scripts/deploy.sh: users.ini,
            # *.local.json overlays, maps/*.local.json, and custom/ trees.
            rsync -a \
                --exclude="/cstrike/server.cfg" \
                --exclude="/cstrike/addons/metamod/plugins.ini" \
                --exclude="/cstrike/addons/reze/configs/users.ini" \
                --exclude="/cstrike/addons/reze/configs/*.local.json" \
                --exclude="/cstrike/addons/reze/configs/maps/*.local.json" \
                --exclude="/cstrike/addons/reze/configs/custom/" \
                --exclude="/cstrike/addons/reze/scripts/custom/" \
                "$SEED_DIR/hlds/" "$HLDS_DIR/"
            # Reconcile managed JS modules and configs with --delete so retired
            # files from previous ReZE versions do not linger across upgrades;
            # owner-edited scripts/custom/ and deploy.sh-protected config paths
            # (users.ini, *.local.json, maps/*.local.json, custom/) survive.
            rsync -a --delete \
                --exclude="/custom/**" \
                --filter="protect /custom/**" \
                "$SEED_DIR/hlds/cstrike/addons/reze/scripts/" \
                "$HLDS_DIR/cstrike/addons/reze/scripts/"
            rsync -a --delete \
                --exclude="users.ini" \
                --exclude="/*.local.json" \
                --exclude="/maps/*.local.json" \
                --exclude="/custom/***" \
                --filter="protect users.ini" \
                --filter="protect /*.local.json" \
                --filter="protect /maps/*.local.json" \
                --filter="protect /custom/***" \
                "$SEED_DIR/hlds/cstrike/addons/reze/configs/" \
                "$HLDS_DIR/cstrike/addons/reze/configs/"
        fi
        needs_marker_update=1
    fi

    # On a fresh volume, Valve's SteamCMD ships a stock server.cfg without
    # ReZE settings or rcon_password. Remove only that stock file so
    # configure-cstrike generates ReZE's 0600 server.cfg with a random
    # rcon_password, while preserving any operator-premounted custom config.
    local generated_server_cfg=0
    if [[ -z "$previous" && -f "$CSTRIKE_DIR/server.cfg" ]] \
        && ! grep -qiE 'reze|rcon_password' "$CSTRIKE_DIR/server.cfg"; then
        rm -f "$CSTRIKE_DIR/server.cfg"
        generated_server_cfg=1
    elif [[ -z "$previous" && ! -e "$CSTRIKE_DIR/server.cfg" ]]; then
        generated_server_cfg=1
    fi

    # Existing volumes preserve owner config, but upgrades must still merge
    # required managed plugin entries. In particular, pre-YaPB volumes may
    # already have plugins.ini without yapb.so.
    local cfg_args=(--repo-root /opt/reze --hlds-dir "$HLDS_DIR" --no-amxx)
    if [[ -n "${REZE_LANG:-}" ]]; then
        cfg_args+=(--lang "$REZE_LANG")
    fi
    python3 /opt/reze/scripts/install_assets.py configure-cstrike "${cfg_args[@]}"
    if (( generated_server_cfg == 1 )) && [[ -f "$CSTRIKE_DIR/server.cfg" ]]; then
        echo "[reze-image] Generated server.cfg with random rcon_password (inspect via: docker exec <container> grep '^rcon_password' /data/hlds/cstrike/server.cfg)."
    fi
    if [[ -f "$HLDS_DIR/steamclient.so" && ! -e "$HOME/.steam/sdk32/steamclient.so" ]]; then
        mkdir -p "$HOME/.steam/sdk32"
        ln -s "$HLDS_DIR/steamclient.so" "$HOME/.steam/sdk32/steamclient.so"
    fi
    # Record the seeded version atomically and only after configure-cstrike
    # succeeds so a failed upgrade retries cleanly on the next container boot.
    if (( needs_marker_update == 1 )); then
        local marker_tmp
        marker_tmp="$(mktemp "${MARKER}.tmp.XXXXXX")"
        printf '%s\n' "$VERSION" > "$marker_tmp"
        chmod 0644 "$marker_tmp"
        mv -f "$marker_tmp" "$MARKER"
    fi
}

install_hlds
seed_reze
echo "[reze-image] ReZE ${VERSION} ready. Data is persisted under $DATA_DIR."
exec /opt/reze/start.sh "$@"

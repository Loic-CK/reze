#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

STEAMCMD="$ROOT_DIR/steamcmd/steamcmd.sh"
if [[ ! -f "$STEAMCMD" ]]; then
    echo "[update] ERROR: SteamCMD launcher not found: $STEAMCMD" >&2
    echo "[update]        Install SteamCMD into $ROOT_DIR/steamcmd/ first, e.g.:" >&2
    echo "[update]          mkdir -p \"$ROOT_DIR/steamcmd\" && curl -sqL 'https://steamcdn-a.akamaihd.net/client/installer/steamcmd_linux.tar.gz' | tar -xz -C \"$ROOT_DIR/steamcmd\"" >&2
    exit 1
fi

echo "Updating base HLDS via SteamCMD..."
echo
echo "WARNING: '+app_update 90 validate' overwrites the stock HLDS binaries AND any"
echo "         locally installed ReHLDS (hlds_linux, engine_i486.so, ...) and"
echo "         ReGameDLL_CS (cstrike/dlls/cs.so), and resets cstrike/liblist.gam."
echo "         Run './scripts/install.sh --skip-steamcmd --no-deps' afterwards to"
echo "         re-layer ReHLDS, ReGameDLL_CS, Metamod-R, liblist.gam, and ReZE Native."
echo
# Interactive confirmation; set UPDATE_ASSUME_YES=1 for unattended/cron runs.
if [[ "${UPDATE_ASSUME_YES:-0}" != "1" ]]; then
    answer=""
    read -r -p "[update] Proceed with SteamCMD update + validate? [y/N] " answer || true
    case "$answer" in
        [yY]|[yY][eE][sS]) ;;
        *)
            echo "[update] Aborted."
            exit 0
            ;;
    esac
fi

"$STEAMCMD" \
    +force_install_dir "$ROOT_DIR/hlds" \
    +login anonymous \
    +app_set_config 90 mod cstrike \
    +app_update 90 -beta steam_legacy validate \
    +quit

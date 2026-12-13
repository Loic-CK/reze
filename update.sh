#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# shellcheck source=scripts/lib/paths.sh
source "$ROOT_DIR/scripts/lib/paths.sh"
HLDS_ROOT="$(resolve_hlds_root)"

STEAMCMD="$ROOT_DIR/steamcmd/steamcmd.sh"
if [[ ! -f "$STEAMCMD" ]]; then
    echo "[update] ERROR: SteamCMD launcher not found: $STEAMCMD" >&2
    echo "[update]        Install SteamCMD with the SHA-256 manifest verifier:" >&2
    echo "[update]          python3 \"$ROOT_DIR/scripts/install_assets.py\" install-steamcmd --steamcmd-dir \"$ROOT_DIR/steamcmd\" --cache-dir \"$ROOT_DIR/build/cache\"" >&2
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

# Prefer the linux64 SteamCMD client when present (matches scripts/install.sh:
# the current client ships both architectures; i386 can crash under QEMU).
STEAM_PLATFORM_ENV=()
if [[ "$(uname -m)" == "x86_64" && -x "$ROOT_DIR/steamcmd/linux64/steamcmd" ]]; then
    STEAM_PLATFORM_ENV=(STEAM_PLATFORM=linux64)
fi

"${STEAM_PLATFORM_ENV[@]}" "$STEAMCMD" \
    +force_install_dir "$HLDS_ROOT/hlds" \
    +login anonymous \
    +app_set_config 90 mod cstrike \
    +app_update 90 -beta steam_legacy validate \
    +quit

#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

echo "Updating base HLDS via SteamCMD..."
echo "Note: ReHLDS and ReGameDLL_CS binaries may be overwritten by SteamCMD validate."
echo "      Re-extract ReHLDS (engine_i486.so, hlds_linux, etc.) and ReGameDLL_CS (cs.so) afterwards if needed."

"$ROOT_DIR/steamcmd/steamcmd.sh" \
    +force_install_dir "$ROOT_DIR/hlds" \
    +login anonymous \
    +app_set_config 90 mod cstrike \
    +app_update 90 -beta steam_legacy validate \
    +quit

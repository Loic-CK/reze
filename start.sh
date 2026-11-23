#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
HLDS_DIR="$ROOT_DIR/hlds"

MAP="${MAP:-ze_jurassicpark4}"
PORT="${PORT:-27015}"
MAXPLAYERS="${MAXPLAYERS:-32}"
TICRATE="${TICRATE:-1000}"
IP="${IP:-0.0.0.0}"
FASTDL="${FASTDL:-1}"

if [[ "$FASTDL" == "1" && -x "$ROOT_DIR/scripts/fastdl.sh" ]]; then
    "$ROOT_DIR/scripts/fastdl.sh" start
fi

# Ensure steamclient.so is discoverable by hlds_linux
export LD_LIBRARY_PATH="$HLDS_DIR:${LD_LIBRARY_PATH:-}"

cd "$HLDS_DIR"
exec ./hlds_run \
    -game cstrike \
    -strictportbind \
    -norestart \
    -pingboost 3 \
    -debug \
    +ip "$IP" \
    -port "$PORT" \
    +maxplayers "$MAXPLAYERS" \
    +sys_ticrate "$TICRATE" \
    +map "$MAP" \
    "$@"

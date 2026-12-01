#!/usr/bin/env bash
set -euo pipefail

mkdir -p "$HOME" "$TMPDIR"

if [[ ! -x /workspace/source/start.sh ]]; then
    echo "[docker] ERROR: source is not prepared; run ./scripts/docker.sh server from the checkout." >&2
    exit 1
fi
if [[ ! -d "$REZE_HLDS_ROOT/hlds" ]]; then
    echo "[docker] ERROR: HLDS is not provisioned in the persistent volume." >&2
    exit 1
fi

exec /workspace/source/start.sh "$@"

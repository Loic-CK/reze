#!/usr/bin/env bash
set -euo pipefail

if ! command -v python3 >/dev/null 2>&1; then
    echo "[docker] ERROR: Python 3 is required to run the container tooling." >&2
    exit 1
fi
exec python3 "$(dirname "${BASH_SOURCE[0]}")/docker.py" "$@"

#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SCRIPTING_DIR="$ROOT_DIR/hlds/cstrike/addons/amxmodx/scripting"
AMXXPC="$SCRIPTING_DIR/amxxpc"
INC_DIR="$SCRIPTING_DIR/include"
SRC_DIR="$ROOT_DIR/plugins"
OUT_DIR="$ROOT_DIR/hlds/cstrike/addons/amxmodx/plugins"

if [[ ! -x "$AMXXPC" ]]; then
    echo "Error: amxxpc compiler not found or not executable at $AMXXPC" >&2
    exit 1
fi

export LD_LIBRARY_PATH="$SCRIPTING_DIR:${LD_LIBRARY_PATH:-}"
mkdir -p "$OUT_DIR"

compile_one() {
    local sma="$1"
    local name
    name="$(basename "${sma%.sma}")"
    echo "==> Compiling $name.sma ..."
    "$AMXXPC" "$sma" -i"$INC_DIR" -o"$OUT_DIR/$name.amxx" -d2
}

if [[ $# -gt 0 ]]; then
    for target in "$@"; do
        if [[ -f "$target" ]]; then
            compile_one "$target"
        elif [[ -f "$SRC_DIR/$target" ]]; then
            compile_one "$SRC_DIR/$target"
        elif [[ -f "$SRC_DIR/${target%.sma}.sma" ]]; then
            compile_one "$SRC_DIR/${target%.sma}.sma"
        else
            echo "Error: Plugin source not found: $target" >&2
            exit 1
        fi
    done
else
    shopt -s nullglob
    files=("$SRC_DIR"/*.sma)
    if [[ ${#files[@]} -eq 0 ]]; then
        echo "No .sma files found in $SRC_DIR"
        exit 0
    fi
    for sma in "${files[@]}"; do
        compile_one "$sma"
    done
fi

echo "Done! Compiled plugins are in: $OUT_DIR"

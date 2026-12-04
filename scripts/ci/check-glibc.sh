#!/usr/bin/env bash
set -euo pipefail

# Verify an ELF binary only references GLIBC_* symbol versions <= MAX_GLIBC
# (default 2.31, matching Debian 11 / Ubuntu 20.04+ / AlmaLinux 8-9 HLDS hosts).
BINARY="${1:-build/native/reze_mm_i386.so}"
MAX_ALLOWED="${2:-2.31}"

if [[ ! -f "$BINARY" ]]; then
    echo "[check-glibc] ERROR: Binary not found: $BINARY" >&2
    exit 1
fi

MAX_GLIBC="$(readelf -V "$BINARY" | grep -o 'GLIBC_[0-9.]*' | sort -uV | tail -1 | cut -d_ -f2- || true)"
echo "[check-glibc] ${BINARY} max GLIBC symbol version: ${MAX_GLIBC:-none}"

if [[ -z "$MAX_GLIBC" ]]; then
    echo "[check-glibc] ERROR: no GLIBC_* symbol versions found in $BINARY (unexpected)" >&2
    exit 1
fi

# Compare with sort -V (NOT numerically: 2.4 < 2.31).
if [[ "$(printf '%s\n%s\n' "$MAX_GLIBC" "$MAX_ALLOWED" | sort -V | tail -1)" == "$MAX_ALLOWED" ]]; then
    echo "[check-glibc] OK: max GLIBC_${MAX_GLIBC} <= ${MAX_ALLOWED}"
else
    echo "[check-glibc] ERROR: ${BINARY} requires GLIBC_${MAX_GLIBC} > ${MAX_ALLOWED} (toolchain too new)" >&2
    exit 1
fi

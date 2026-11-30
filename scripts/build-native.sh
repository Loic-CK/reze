#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
NATIVE_SRC_DIR="$ROOT_DIR/native"
BUILD_DIR="$ROOT_DIR/build/native"
BUILD_TYPE="RelWithDebInfo"
CLEAN=0

resolve_sdk_root() {
    if [[ -n "${REZE_SDK_ROOT:-}" && -d "${REZE_SDK_ROOT}" ]]; then
        realpath "$REZE_SDK_ROOT"
        return 0
    fi
    if [[ -d "$ROOT_DIR/sdk" ]]; then
        printf '%s\n' "$ROOT_DIR/sdk"
        return 0
    fi
    local git_common main_root
    if git_common="$(git -C "$ROOT_DIR" rev-parse --git-common-dir 2>/dev/null)"; then
        if [[ "$git_common" = /* ]]; then
            main_root="$(cd "$git_common/.." && pwd)"
        else
            main_root="$(cd "$ROOT_DIR/$git_common/.." && pwd)"
        fi
        if [[ -d "$main_root/sdk" ]]; then
            printf '%s\n' "$main_root/sdk"
            return 0
        fi
    fi
    printf '%s\n' "$ROOT_DIR/sdk"
}

usage() {
    cat <<'EOF'
Usage: scripts/build-native.sh [OPTIONS]

Builds the 32-bit C++20 Metamod-R plugin + QuickJS-ng runtime (reze_mm_i386.so)
using CMake + Ninja into build/native/.

Options:
  --clean     Remove build/native/ before configuring and building
  --debug     Configure CMAKE_BUILD_TYPE=Debug
  --release   Configure CMAKE_BUILD_TYPE=Release
  -h, --help  Show this help message
EOF
}

while [[ $# -gt 0 ]]; do
    case "$1" in
        --clean)
            CLEAN=1
            shift
            ;;
        --debug)
            BUILD_TYPE="Debug"
            shift
            ;;
        --release)
            BUILD_TYPE="Release"
            shift
            ;;
        -h|--help)
            usage
            exit 0
            ;;
        *)
            echo "[build-native] ERROR: Unknown option: $1" >&2
            usage >&2
            exit 2
            ;;
    esac
done

if [[ ! -f "$NATIVE_SRC_DIR/CMakeLists.txt" ]]; then
    echo "[build-native] ERROR: $NATIVE_SRC_DIR/CMakeLists.txt not found." >&2
    exit 1
fi

SDK_DIR="$(resolve_sdk_root)"
if [[ ! -f "$SDK_DIR/quickjs-ng/quickjs.c" || ! -f "$SDK_DIR/metamod-r/meta_api.h" || ! -f "$SDK_DIR/regamedll/public/regamedll/regamedll_api.h" || ( ! -f "$SDK_DIR/rehlds/public/rehlds/rehlds_api.h" && ! -f "$SDK_DIR/rehlds/engine/rehlds_api.h" ) ]]; then
    echo "[build-native] ERROR: Missing SDK headers under $SDK_DIR. Run ./scripts/fetch-sdk.sh first." >&2
    exit 1
fi

if [[ "$CLEAN" -eq 1 ]]; then
    echo "[build-native] Cleaning $BUILD_DIR ..."
    rm -rf "$BUILD_DIR"
fi

GENERATOR_ARGS=()
if command -v ninja >/dev/null 2>&1; then
    GENERATOR_ARGS=(-G Ninja)
fi

echo "==> Configuring ReZE Native ($BUILD_TYPE, SDK=$SDK_DIR)..."
cmake -S "$NATIVE_SRC_DIR" -B "$BUILD_DIR" \
    "${GENERATOR_ARGS[@]}" \
    -DCMAKE_BUILD_TYPE="$BUILD_TYPE" \
    -DREZE_SDK_DIR="$SDK_DIR"

echo "==> Building reze_mm_i386.so..."
PARALLEL_ARGS=(--parallel)
if [[ -n "${REZE_BUILD_JOBS:-}" ]]; then
    if [[ ! "$REZE_BUILD_JOBS" =~ ^[1-9][0-9]*$ ]]; then
        echo "[build-native] ERROR: REZE_BUILD_JOBS must be a positive integer." >&2
        exit 2
    fi
    PARALLEL_ARGS+=("$REZE_BUILD_JOBS")
fi
cmake --build "$BUILD_DIR" "${PARALLEL_ARGS[@]}"

OUT_SO="$BUILD_DIR/reze_mm_i386.so"
if [[ ! -f "$OUT_SO" ]]; then
    echo "[build-native] ERROR: Expected output binary missing: $OUT_SO" >&2
    exit 1
fi

FILE_INFO="$(file "$OUT_SO")"
echo "[build-native] Built: $FILE_INFO"
if ! grep -Eq 'ELF 32-bit LSB shared object.*(80386|i386)' <<< "$FILE_INFO"; then
    echo "[build-native] ERROR: Output is not a 32-bit i386 ELF shared object!" >&2
    exit 1
fi
ls -lh "$OUT_SO"

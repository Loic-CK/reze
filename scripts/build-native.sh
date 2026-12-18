#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
NATIVE_SRC_DIR="$ROOT_DIR/native"
BUILD_DIR="$ROOT_DIR/build/native"
BUILD_TYPE="${REZE_BUILD_TYPE:-RelWithDebInfo}"
CLEAN=0

# shellcheck source=scripts/lib/paths.sh
source "$ROOT_DIR/scripts/lib/paths.sh"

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

case "$BUILD_TYPE" in
    Debug|Release|RelWithDebInfo) ;;
    *)
        echo "[build-native] ERROR: REZE_BUILD_TYPE must be Debug, Release, or RelWithDebInfo." >&2
        exit 2
        ;;
esac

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

CMAKE_EXTRA_ARGS=()
if [[ "${REZE_CCACHE:-1}" == "0" ]]; then
    echo "[build-native] [INFO] ccache disabled (REZE_CCACHE=0)"
elif command -v ccache >/dev/null 2>&1; then
    CMAKE_EXTRA_ARGS+=(
        -DCMAKE_C_COMPILER_LAUNCHER=ccache
        -DCMAKE_CXX_COMPILER_LAUNCHER=ccache
    )
    echo "[build-native] [INFO] ccache enabled ($(command -v ccache))"
else
    echo "[build-native] [INFO] ccache disabled (not found in PATH)"
fi

if [[ -n "${SOURCE_DATE_EPOCH:-}" ]]; then
    export SOURCE_DATE_EPOCH
fi

echo "==> Configuring ReZE Native ($BUILD_TYPE, SDK=$SDK_DIR)..."
if command -v ninja >/dev/null 2>&1; then
    cmake -S "$NATIVE_SRC_DIR" -B "$BUILD_DIR" -G Ninja \
        -DCMAKE_BUILD_TYPE="$BUILD_TYPE" \
        -DREZE_SDK_DIR="$SDK_DIR" \
        "${CMAKE_EXTRA_ARGS[@]+"${CMAKE_EXTRA_ARGS[@]}"}"
else
    cmake -S "$NATIVE_SRC_DIR" -B "$BUILD_DIR" \
        -DCMAKE_BUILD_TYPE="$BUILD_TYPE" \
        -DREZE_SDK_DIR="$SDK_DIR" \
        "${CMAKE_EXTRA_ARGS[@]+"${CMAKE_EXTRA_ARGS[@]}"}"
fi

echo "==> Building reze_mm_i386.so and reze_ez_amxx_i386.so..."
PARALLEL_ARGS=(--parallel)
if [[ -n "${REZE_BUILD_JOBS:-}" ]]; then
    if [[ ! "$REZE_BUILD_JOBS" =~ ^[1-9][0-9]*$ ]]; then
        echo "[build-native] ERROR: REZE_BUILD_JOBS must be a positive integer." >&2
        exit 2
    fi
    PARALLEL_ARGS+=("$REZE_BUILD_JOBS")
fi
cmake --build "$BUILD_DIR" "${PARALLEL_ARGS[@]}"

for OUT_SO in "$BUILD_DIR/reze_mm_i386.so" "$BUILD_DIR/reze_ez_amxx_i386.so"; do
    if [[ ! -f "$OUT_SO" ]]; then
        echo "[build-native] ERROR: Expected output binary missing: $OUT_SO" >&2
        exit 1
    fi

    FILE_INFO="$(file "$OUT_SO")"
    echo "[build-native] Built: $FILE_INFO"
    if ! grep -Eq 'ELF 32-bit LSB shared object.*(80386|i386)' <<< "$FILE_INFO"; then
        echo "[build-native] ERROR: Output is not a 32-bit i386 ELF shared object: $OUT_SO" >&2
        exit 1
    fi
    ls -lh "$OUT_SO"
done
